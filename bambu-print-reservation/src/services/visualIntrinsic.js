/**
 * v172 无参照板面判定（本征特征法）（2026-12-08 曼波裁决「不要自动重采基准，选用更高级的
 * 视觉方法」）：基准比对范式（当前帧 vs 一张历史照片）天生追着光照跑，本模块做**不依赖基准
 * 的本征判定**——「空板/有件」从床面画面自身可证。
 *
 * 核心思路：床面是几何+材质已知的矩形板（PEI 颗粒均匀纹理），空板=床面核心区大面积低梯度；
 * 有件=局部凸起（强梯度聚集/亮度行内离群）。参考系全部取【本帧自身】——块 vs 本帧同行/核心
 * 区统计，曝光/时间变化被相对化吸收（±40 亮度平移实测判定不变）。
 *
 * 三通道（24x10 块网格，ROI=画面 30%-96% 高 × 10%-90% 宽，核心区 gx4-17 剔除机舱风扇列
 * /送丝管列——A5P 实测右列风扇恒 12-27%、左列管路恒 18-30% 会污染整帧统计）：
 *   ①梯度通道：块 Sobel 边缘密度>15（hot15）/>20（hot20）计数 + 相邻聚集数 adj
 *     （件=块状强梯度且相邻聚集；板后沿反光=孤立单块）——主判据（结构信号跨光照稳定）
 *   ②色域通道：块 |R-G|+|R-B| 行内中位离群——A5P 系有信号但空板帧送丝管阴影线同样离群
 *     （实测空板 6-11 vs 带件 26-40 重叠，X1C 单色件无信号）→ 只提取不参与判定（记录旁证）
 *   ③亮度通道：块亮度中位行内离群 ±45（高光斑/深色件）——X1C 白件主信号（hotM 35 vs 空板 3-4）
 *
 * 判定矩阵（v172 实案回放定标，见交付报告数值表）：
 *   occupied：hotE20≥3 或（hotE15≥6 且 adjE≥3）或 hotM≥10
 *   empty：hotE20≤1 且 hotE15≤3 且 hotM≤6
 *   unsure：其余（灰区——落回 analyzeBedPlateV2 既有基准差分链）
 *
 * 素材回放定标（v161a 方法论，2026-12-08 三机实案帧）：
 *   空板系（A5P 空板/低位/ext/latest×2/暗帧）hotE20≤1、hotE15≤3、hotM≤4
 *   带件系（A5P 带件×2/X1C 白件/C5P/合成亮暗件）hotE20≥5、adjE≥4、hotM≥13
 *   亮度平移 ±40 空板帧判定不变（相对化设计免疫曝光漂移——A5P 相机整体偏蓝实测同样免疫）
 *   随机噪点 ±12 帧落 unsure（E20=2 边界）——fail-closed 合理
 *
 * 返回形状对齐既有 verdict：{empty: boolean|null, features, note, cautious, lowBed, confidence}
 *   empty=true 板空 / false 有件 / null 灰区（调用方走既有链）；cautious/lowBed 语义沿用
 *   （本征判定不设 lowBed——低位板帧核心区仍覆盖床面可见部分，A5P 低位空板实测可判空；
 *   若构图极端失败 Jimp 抛错则调用方 catch 落基准链）。
 */
const Jimp = require('jimp');

// 网格与 ROI 常量（v172 定标：A5P/X1C/C5P 三机实案帧回放）
const GX = 24, GY = 10; // 块网格（640 宽 → 块约 24x33px，件轮廓 60x80px 可占 2-4 块）
const CORE_GX_MIN = 4, CORE_GX_MAX = 17; // 核心区列（剔除左列送丝管 gx0-3 与右列风扇 gx18-23）

/** 中位数（块统计参考系专用） */
function _medOf(arr) {
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] || 0;
}

/**
 * 块网格特征提取：每块 {edge（Sobel>120 像素占比%）, chroma（|R-G|+|R-B| 均值）, med（亮度中位）}
 * @returns {{blocks: Array<{gx,gy,edge,chroma,med}>, W, H}}
 */
async function _extractBlocks(jpegPath) {
  const img = await Jimp.read(jpegPath);
  if (img.bitmap.width > 640) img.resize(640, Jimp.AUTO);
  const W = img.bitmap.width, H = img.bitmap.height, data = img.bitmap.data;
  const gray = new Float32Array(W * H);
  for (let i = 0, p = 0; p < W * H; i += 4, p++) gray[p] = (data[i] + data[i + 1] + data[i + 2]) / 3;
  // ROI：画面 30%-96% 高 × 10%-90% 宽（六机俯视视角板带；上 30% 是打印头/舱顶，底部留 4%
  // 容忍板前缘反光行；A5P 低位板床面在画面下 1/4，96% 下界保证覆盖）
  const y0 = Math.floor(H * 0.30), y1 = Math.floor(H * 0.96);
  const x0 = Math.floor(W * 0.10), x1 = Math.floor(W * 0.90);
  const blocks = [];
  for (let gy = 0; gy < GY; gy++) {
    for (let gx = 0; gx < GX; gx++) {
      const bx0 = x0 + Math.floor((x1 - x0) * gx / GX);
      const bx1 = x0 + Math.floor((x1 - x0) * (gx + 1) / GX);
      const by0 = y0 + Math.floor((y1 - y0) * gy / GY);
      const by1 = y0 + Math.floor((y1 - y0) * (gy + 1) / GY);
      let edgePix = 0, edgeN = 0, chromaSum = 0, n = 0;
      const vals = [];
      for (let y = by0; y < by1; y++) {
        for (let x = bx0; x < bx1; x++) {
          const p = y * W + x;
          vals.push(gray[p]);
          const i4 = p * 4;
          chromaSum += Math.abs(data[i4] - data[i4 + 1]) + Math.abs(data[i4] - data[i4 + 2]);
          n++;
          if (y > 0 && y < H - 1 && x > 0 && x < W - 1) {
            // Sobel 3x3 梯度（与 extractFeatures/blockAnomalyDiff 同核同阈）
            const gxv = -gray[p - W - 1] - 2 * gray[p - 1] - gray[p + W - 1] + gray[p - W + 1] + 2 * gray[p + 1] + gray[p + W + 1];
            const gyv = -gray[p - W - 1] - 2 * gray[p - W] - gray[p - W + 1] + gray[p + W - 1] + 2 * gray[p + W] + gray[p + W + 1];
            if (Math.sqrt(gxv * gxv + gyv * gyv) > 120) edgePix++;
            edgeN++;
          }
        }
      }
      vals.sort((a, b) => a - b);
      blocks.push({
        gx, gy,
        edge: +((100 * edgePix) / (edgeN || 1)).toFixed(2),
        chroma: +(chromaSum / (n || 1)).toFixed(1),
        med: vals[Math.floor(vals.length / 2)] || 0,
      });
    }
  }
  return { blocks, W, H };
}

/**
 * 本征判定主入口（v172）：床面画面自身可证的空板/有件判定。
 * @param {string} jpegPath 当前帧 JPEG 路径
 * @param {object} [opts] 预留（当前无开关——阈值全 env 可调）
 * @returns {Promise<{empty:boolean|null, features:object, note:string, cautious:boolean, lowBed:null, confidence:number}>}
 *   empty=true 板空（本征证据：核心区无强梯度无聚集）/ false 板上有件 / null 灰区转既有链
 */
async function analyzeBedIntrinsic(jpegPath, opts = null) {
  const { blocks } = await _extractBlocks(jpegPath);
  // 结构存在性守卫：全 ROI 块 edge 90 分位 <3 = 画面完全无纹理（相机被挡/纯色帧）——
  // 板面 PEI 颗粒+光照渐变在真机帧必有低水平梯度（实测 p90 4.9-24+），纯零=画面无效，
  // 本征证据不成立 → 灰区落回既有链（fail-closed；暗帧拒收守卫仍在采集侧）。
  const allEdges = blocks.map((b) => b.edge).sort((a, b) => a - b);
  const p90Edge = allEdges[Math.floor(allEdges.length * 0.9)] || 0;
  if (p90Edge < Number(process.env.VISUAL_INTRINSIC_MIN_TEXTURE || 3)) {
    return {
      empty: null,
      features: { p90Edge: +p90Edge.toFixed(2), coreBlocks: 0 },
      note: `本征灰区（画面无有效纹理（edge p90=${p90Edge.toFixed(2)}<3）——相机被挡或纯色帧，本征证据不成立，落回基准差分链）`,
      cautious: false,
      lowBed: null,
      confidence: 0.2,
    };
  }
  // 核心区（剔除两列机舱结构——A5P 风扇/送丝管恒热会淹没件信号）
  const core = blocks.filter((b) => b.gx >= CORE_GX_MIN && b.gx <= CORE_GX_MAX);
  // ① 梯度通道：绝对块阈值（120 Sobel 梯度密度口径下，空板核心区干净块的 edge≤12，
  // 件轮廓块 20-46；15/20 两档 + 相邻聚集——空板噪声块孤立散点，件块连片）
  const hotE15 = core.filter((b) => b.edge > Number(process.env.VISUAL_INTRINSIC_EDGE_MED || 15));
  const hotE20 = core.filter((b) => b.edge > Number(process.env.VISUAL_INTRINSIC_EDGE_STRONG || 20));
  const hotSet = new Set(hotE15.map((b) => b.gx + ',' + b.gy));
  let adjE = 0;
  for (const b of hotE15) {
    if (hotSet.has((b.gx + 1) + ',' + b.gy) || hotSet.has(b.gx + ',' + (b.gy + 1))) adjE++;
  }
  // ② 色域通道：行内中位离群（只记录不判——A5P 空板送丝管阴影线同样离群，X1C 单色件无信号）
  let hotC = 0;
  for (let gy = 0; gy < GY; gy++) {
    const row = core.filter((b) => b.gy === gy);
    const mc = _medOf(row.map((b) => b.chroma));
    for (const b of row) if (Math.abs(b.chroma - mc) > 25) hotC++;
  }
  // ③ 亮度通道：行内中位离群 ±45（高光斑/深色件显影；整行光照漂移被行内中位吸收）
  let hotM = 0;
  for (let gy = 0; gy < GY; gy++) {
    const row = core.filter((b) => b.gy === gy);
    const mm = _medOf(row.map((b) => b.med));
    for (const b of row) if (Math.abs(b.med - mm) > Number(process.env.VISUAL_INTRINSIC_MED_DELTA || 45)) hotM++;
  }
  // 判定矩阵（回放定标：空板系 E20≤1/E15≤3/M≤4；带件系 E20≥5/adjE≥4/M≥13）
  const occStrong = Number(process.env.VISUAL_INTRINSIC_OCC_STRONG || 3);
  const occCluster = Number(process.env.VISUAL_INTRINSIC_OCC_CLUSTER || 6);
  const occAdj = Number(process.env.VISUAL_INTRINSIC_OCC_ADJ || 3);
  const occMed = Number(process.env.VISUAL_INTRINSIC_OCC_MED || 10);
  const empStrong = Number(process.env.VISUAL_INTRINSIC_EMP_STRONG || 1);
  const empMed15 = Number(process.env.VISUAL_INTRINSIC_EMP_EDGE || 3);
  const empMed = Number(process.env.VISUAL_INTRINSIC_EMP_MED || 6);
  const occupiedHit = hotE20.length >= occStrong
    || (hotE15.length >= occCluster && adjE >= occAdj)
    || hotM >= occMed;
  const emptyOk = hotE20.length <= empStrong && hotE15.length <= empMed15 && hotM <= empMed;
  const features = {
    hotE15: hotE15.length, hotE20: hotE20.length, adjE, hotC, hotM,
    hotE15List: hotE15.map((b) => `${b.gx},${b.gy}e${b.edge}`),
    coreBlocks: core.length,
  };
  const stats = `本征 E15=${hotE15.length}/E20=${hotE20.length}/adj=${adjE}/亮块=${hotM}/色块=${hotC}`;
  if (occupiedHit) {
    const why = hotE20.length >= occStrong ? `强梯度块 ${hotE20.length}≥${occStrong}`
      : hotM >= occMed ? `亮度离群块 ${hotM}≥${occMed}`
      : `梯度聚集（E15 ${hotE15.length} 且相邻 ${adjE}）`;
    return {
      empty: false,
      features,
      note: `本征判定：板面有件（${why}——${stats}）`,
      cautious: false,
      lowBed: null,
      confidence: +(0.8 + Math.min(0.15, (hotE20.length + hotM) / 200)).toFixed(2),
    };
  }
  if (emptyOk) {
    // cautious=true：本征判空走既有「二连确认」防线（自动轮询天然做二连，单帧不直摘）
    // ——v133「无基准不放行」安全底线在本征范式下的等价物：证据明确但首次落地，
    // 消费方（acceptance）对 cautious 判空要求复核，不降低闸门安全性。
    return {
      empty: true,
      features,
      note: `本征判定：板面干净（核心区无强梯度无聚集——${stats}）`,
      cautious: true,
      lowBed: null,
      confidence: 0.82,
    };
  }
  return {
    empty: null,
    features,
    note: `本征灰区（${stats}——证据不足以本征定夺，落回基准差分链）`,
    cautious: false,
    lowBed: null,
    confidence: 0.4,
  };
}

module.exports = { analyzeBedIntrinsic };
// 内部导出（单测锚用——块提取与判定矩阵拆开测）
module.exports._internals = { _extractBlocks, _medOf, GX, GY, CORE_GX_MIN, CORE_GX_MAX };
