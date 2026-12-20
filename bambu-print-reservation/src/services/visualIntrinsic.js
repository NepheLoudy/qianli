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
 *   ③亮度通道：块亮度中位**行内亮侧离群** +45（件受舱灯照射变亮）——v172a 起唯一判有件通道
 *
 * v172a 修订（2026-12-09 凌晨 C5P/H2D 双假阳性实案——件取走后残胶痕/划痕把闸卡死，
 * 曼波现场确认「板上是空的」推翻视觉结论）：
 *   病根两条：
 *   ①M 通道原双向离群（|med-mm|>45）——C5P/H2D 相机视野的 ROI 上部混进舱外背景
 *     （暗墙/格栅/亮窗），背景对比把暗侧离群块炸到 38-45，全记成「有件」证据；
 *   ②边缘通道对残痕/划痕天然失明——胶痕磨损的边缘强度与真件同量级（H2D 残痕帧
 *     E20=43 ≈ 带件帧 41），残件取走后边缘通道永远「有件」。
 *   修订：
 *   亮度通道只认**亮侧离群**（残痕是平面痕迹不改变块亮度中位；背景暗块全在暗侧被
 *     废弃）——回放定标真带件帧 brightM 9-31，空板/残痕帧 brightM 0-4，分离彻底；
 *   edge 通道从「判有件」降级为「判空旁证」（E20≤2 才允许判空——A5P 系真件 E20≥5
 *     仍有效；H2D/C5P 残痕帧 E20≥8 全落灰区转基准差分链兜底，不再假判有件）。
 *
 * 判定矩阵（v172a 定标，见 test/visual-intrinsic-test.js）：
 *   occupied：brightM≥8（亮侧亮度离群单判据）
 *   empty：brightM≤4 且 hotE20≤2 且 hotE15≤6
 *   unsure：其余（灰区——落回 analyzeBedPlateV2 既有基准差分链）
 *
 * 素材回放定标（v161a 方法论 + v172a 四帧新增：H2D 真带件/H2D 残痕空板/C5P 残痕空板
 * ×2——C5P 原「带件」帧经曼波现场确认实为残痕空板，重新归档为空板系）：
 *   空板系（A5P×6/暗帧）brightM≤4、hotE20≤1；残痕系（H2D/C5P）brightM≤4 但 E20≥8 落灰区
 *   带件系（A5P/X1C×2/H2D）brightM≥9
 *   亮度平移 ±40 空板帧判定不变（相对化设计免疫曝光漂移——A5P 相机整体偏蓝实测同样免疫）
 *   随机噪点 ±12 帧落 unsure——fail-closed 合理
 *   合成件帧（整行均匀图案，非真实件形态）落灰区→基准差分链兜底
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
 * 本征判定主入口（v172/v172a）：床面画面自身可证的空板/有件判定。
 * @param {string} jpegPath 当前帧 JPEG 路径
 * @param {object} [opts] {printerName}——v172a 行裁剪用（C5P/H2D 相机固定，ROI 上部
 *   混进舱外背景，按机型裁掉背景行；不传=全域 0-9）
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
  // v172a 行裁剪（per-printer）：相机固定 → ROI 上部背景行位置固定。C5P gy0-2 舱外
  // 背景（亮窗+暗舱壁）、H2D gy0-3 散热栅格+玻璃门外房间——背景对比会把亮度/暗块
  // 统计全部污染（本次假阳性事故病根①）。env 可调 VISUAL_INTRINSIC_ROWS_<printer>=min-max
  // （printerName 非字母数字字符剔除：闪铸C5P→C5P/闪铸A5P→A5P/A1mini→A1MINI）。
  let gyMin = 0;
  let gyMax = GY - 1;
  let gxMin = CORE_GX_MIN;
  let gxMax = CORE_GX_MAX;
  if (opts && opts.printerName) {
    const pkey = String(opts.printerName).toUpperCase().replace(/[^A-Z0-9]/g, '');
    const rowsSpec = process.env['VISUAL_INTRINSIC_ROWS_' + pkey];
    if (rowsSpec && /^\d+-\d+$/.test(rowsSpec)) {
      const [a, b] = rowsSpec.split('-').map(Number);
      gyMin = Math.max(0, Math.min(GY - 1, a));
      gyMax = Math.max(gyMin, Math.min(GY - 1, b));
    }
    // v174（X1C R20261210-008 卡 20h 实案 2026-12-11）：per-printer 列裁剪——X1C 相机
    // 视野右侧 gx14-17 是背板贴纸反光带（静态亮区，帧间像素差 0.2-0.8% 实锤），行内
    // 中位+45 亮侧离群恒 9-10 块把空板误判「有件」（08:04~15:00 五帧同位亮区）。
    // 列裁剪 4-13：空板 hotM 9→0 判空；真带件（回放 hot 全在 gx4-9 左列）不受影响。
    // 真件落右列的残余风险由差分链兜底（本征灰区/判空转差分既有防线）。
    const colsSpec = process.env['VISUAL_INTRINSIC_COLS_' + pkey];
    if (colsSpec && /^\d+-\d+$/.test(colsSpec)) {
      const [a, b] = colsSpec.split('-').map(Number);
      gxMin = Math.max(CORE_GX_MIN, Math.min(GX - 1, a));
      gxMax = Math.min(CORE_GX_MAX, Math.max(gxMin, Math.min(GX - 1, b)));
    }
  }
  // 核心区（剔除两列机舱结构——A5P 风扇/送丝管恒热会淹没件信号）+ 行/列裁剪
  const core = blocks.filter((b) => b.gx >= gxMin && b.gx <= gxMax && b.gy >= gyMin && b.gy <= gyMax);
  // ① 梯度通道：绝对块阈值（120 Sobel 梯度密度口径下，空板核心区干净块的 edge≤12，
  // 件轮廓块 20-46；15/20 两档——v172a 起只作判空旁证与残痕灰区证据，不再判有件）
  const hotE15 = core.filter((b) => b.edge > Number(process.env.VISUAL_INTRINSIC_EDGE_MED || 15));
  const hotE20 = core.filter((b) => b.edge > Number(process.env.VISUAL_INTRINSIC_EDGE_STRONG || 20));
  // ② 色域通道：行内中位离群（只记录不判——A5P 空板送丝管阴影线同样离群，X1C 单色件无信号）
  let hotC = 0;
  for (let gy = gyMin; gy <= gyMax; gy++) {
    const row = core.filter((b) => b.gy === gy);
    if (!row.length) continue;
    const mc = _medOf(row.map((b) => b.chroma));
    for (const b of row) if (Math.abs(b.chroma - mc) > 25) hotC++;
  }
  // ③ 亮度通道：**亮侧**行内中位离群 +45（v172a：暗侧废弃——板面光照梯度天然产生
  // 行内暗块（前亮后暗渐变），背景暗块与黑件在暗侧物理不可分；件受舱灯照射变亮=
  // 唯一跨光照稳定的真件信号（回放定标：真带件帧 brightM 9-31，空板/残痕帧 0-4）；
  // 整行光照漂移仍被行内中位吸收）
  let hotM = 0;
  for (let gy = gyMin; gy <= gyMax; gy++) {
    const row = core.filter((b) => b.gy === gy);
    if (!row.length) continue;
    const mm = _medOf(row.map((b) => b.med));
    for (const b of row) if (b.med - mm > Number(process.env.VISUAL_INTRINSIC_MED_DELTA || 45)) hotM++;
  }
  // v172a 判空守卫：行内暗块占比≥40% 的行存在 → 疑似大暗件/深色件压行——判空拒绝
  // （深色件在亮侧无信号会被误判空放行=撞板事故；拦下落灰区走基准差分链兜底）。
  // 回放定标：黑大件合成帧 43-50% 被拦；A5P/X1C/H2D 空板与带件帧峰值 7-36% 不受影响。
  // 已知盲区留档：黑【中小】件（2-4 块，行占比 14-29%）暗行守卫抓不到且亮侧无信号
  // ——防线=cautious 二连+有基准差分链（pixelDiff 巨大必拦）+发单验收；绝对亮度门槛
  // （med<60）在低曝光帧不稳（A5P -40 实测机舱暗结构 3-4 块误命中）故不采用。
  let darkRowHit = false;
  for (let gy = gyMin; gy <= gyMax; gy++) {
    const row = core.filter((b) => b.gy === gy);
    if (!row.length) continue;
    const mm = _medOf(row.map((b) => b.med));
    const darks = row.filter((b) => mm - b.med > Number(process.env.VISUAL_INTRINSIC_MED_DELTA || 45)).length;
    if (darks / row.length >= Number(process.env.VISUAL_INTRINSIC_DARK_ROW || 0.4)) { darkRowHit = true; break; }
  }
  // 判定矩阵（v172a 回放定标：带件系 brightM 9-31；空板系 brightM≤4 且 E20≤2 且 E15≤6
  // （A5P 系 E20≤1 全过）；残痕系 brightM≤4 但 E20≥6-8→灰区转基准差分链兜底）
  const occBright = Number(process.env.VISUAL_INTRINSIC_OCC_BRIGHT || 8);
  const empMed = Number(process.env.VISUAL_INTRINSIC_EMP_MED || 4);
  const empStrong = Number(process.env.VISUAL_INTRINSIC_EMP_STRONG || 2);
  const empMed15 = Number(process.env.VISUAL_INTRINSIC_EMP_EDGE || 6);
  const occupiedHit = hotM >= occBright;
  const emptyOk = !darkRowHit && hotM <= empMed && hotE20.length <= empStrong && hotE15.length <= empMed15;
  const features = {
    hotE15: hotE15.length, hotE20: hotE20.length, hotC, hotM,
    hotE15List: hotE15.map((b) => `${b.gx},${b.gy}e${b.edge}`),
    coreBlocks: core.length, gyRange: `${gyMin}-${gyMax}`, darkRowHit,
  };
  const stats = `本征 E15=${hotE15.length}/E20=${hotE20.length}/亮块=${hotM}/色块=${hotC}${darkRowHit ? '/暗行守卫命中' : ''}`;
  if (occupiedHit) {
    const why = `亮度离群块 ${hotM}≥${occBright}`;
    return {
      empty: false,
      features,
      note: `本征判定：板面有件（${why}——${stats}）`,
      cautious: false,
      lowBed: null,
      confidence: +(0.8 + Math.min(0.15, hotM / 150)).toFixed(2),
    };
  }
  if (emptyOk) {
    // v172c（P1S 实案 2026-12-09 曼波裁决「板面绝对干净不可能有白块」）：per-printer
    // 判空信任开关——VISUAL_INTRINSIC_EMPTY_TRUST_<printer>=0 的机器本征判空降级灰区
    // （转基准差分链）。适用：暗板+暗件机型（P1S 低机位+PEI 深板+PETG-CF 黑件）——
    // 亮侧判据抓不到暗件，本征「无亮块」≠「无件」，判空必须走差分（黑件 pixelDiff 巨大必拦）。
    // 有件判定不受影响（亮块≥8 只在真亮件时触发，误判有件=卡闸 fail-closed 安全侧）。
    const trustKey = 'VISUAL_INTRINSIC_EMPTY_TRUST_' + String(opts && opts.printerName || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const emptyTrusted = Number(process.env[trustKey] ?? 1) !== 0;
    if (!emptyTrusted) {
      return {
        empty: null,
        features,
        note: `本征灰区（${stats}——该机判空不信任本征（暗板暗件机型），转基准差分链）`,
        cautious: false,
        lowBed: null,
        confidence: 0.3,
      };
    }
    // cautious=true：本征判空走既有「二连确认」防线（自动轮询天然做二连，单帧不直摘）
    // ——v133「无基准不放行」安全底线在本征范式下的等价物：证据明确但首次落地，
    // 消费方（acceptance）对 cautious 判空要求复核，不降低闸门安全性。
    // v198（12-21 A5P 001 实案）：**标注 cautious 来源**（cautiousSource='intrinsic'）——
    // cautious 有两个语义完全不同的来源：
    //   ①本征判空附带（本处）：板面状态**已可信**（核心区无强梯度/无聚集/无暗件压行
    //     + 亮块离群检测），cautious 只是「首次落地需复核」的仪式性标记；
    //   ②像素漂移附带（acceptance.js 的 diffPct>15）：「判空但像素大变」= 结论**不可信**
    //     （板位漂移/门位/光照），**必须**二连。
    // 消费方（待核链 sweepVisualPending）此前把两者一视同仁地都要求二连 → 本征可信结论
    // 被拖成 60 分钟（30min×2 轮）才摘闸，单据无限期卡死（001 实案：板面实拍干净、
    // 本征稳定判空，却因 cautious 恒附带来回二连）。
    // 修：来源显式化，消费方对 intrinsic 来源走「一轮即摘」（保守性由本征自身保证：
    // 它判空的前提就是核心区无聚集无暗件压行，且亮块离群 ≥8 已能抓出大部分真件）。
    return {
      empty: true,
      features,
      note: `本征判定：板面干净（核心区无强梯度无聚集无暗件压行——${stats}）`,
      cautious: true,
      cautiousSource: 'intrinsic', // v198：来源标记（消费方据此区分仪式性 cautious 与漂移 cautious）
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
