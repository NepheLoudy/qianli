/**
 * 视觉取件自动判定（2026-11-22 v127 曼波令「视觉抓包自行判断：抓到的画面跟标准的
 * 无件版面对比走自动化链路」）：
 *   基准照（空板 standard-empty.jpg，per-printer）vs 当前照 → 自动判定「件还在/板已空」
 *   → 全自动走闸门（空=摘闸放行，件在=闸保持+DM 提醒）——人工按钮降级为覆盖/兜底。
 *
 * 判定算法（无 ML，纯图像处理，Jimp）：
 *   ①尺寸归一（以基准照为准缩放当前照）②亮度补偿（平均亮度差校正，抗灯光波动）
 *   ③灰度像素差分 → 差异占比 diffPct ④分级判定：
 *     diffPct ≤ emptyMax（默认 1.5%）= 板空（残影/噪点级差异）
 *     diffPct ≥ occupiedMin（默认 4%）= 板上有件（件占了板面）
 *     之间 = uncertain（照明剧变/相机被动过/参数不适）→ 保守判「无法自动判定」转人工
 * ⑤自校准：判定「板空」且 diffPct > 0.2% 时更新基准照（吸收灯光/相机微漂移）
 * 基准照管理：观察台「📸 采集空板基准」按钮（admin）+ 判定板空自动更新。
 */
const fs = require('fs');
const path = require('path');
const Jimp = require('jimp');

const BASELINE_SUFFIX = 'standard-empty';

function baselinePath(printerName) {
  return path.join(
    process.env.PRINTER_SNAPSHOTS_DIR || 'C:/home/qianli/bambu-data/snapshots',
    String(printerName || '').trim(),
    `${BASELINE_SUFFIX}.jpg`,
  );
}

function hasBaseline(printerName) {
  return fs.existsSync(baselinePath(printerName));
}

/** 采集/更新空板基准照（观察台按钮 + 判定板空自校准共用） */
function saveBaseline(printerName, jpegBuffer) {
  const file = baselinePath(printerName);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, jpegBuffer);
  return file;
}

function readBaseline(printerName) {
  const file = baselinePath(printerName);
  try { return fs.readFileSync(file); } catch { return null; }
}

// ===== v221 基准拍摄协议（provenance）=====
// 基准可比性取决于「与验收同 Z（同拍摄协议）」，不是拍了多久（曼波 12-26 doctrine：
// 「基准问题不应该是时间维度问题，z 轴不同应当依靠 Z 轴调整来保证一致性」）。
// 协议键=该机升板计划：定高机 `cal:<dir>/<步长>/<步数>`，非定高机 `first-shot`（首拍原位）。
// 档位文件与基准同目录（standard-empty.provenance.json），不进图不进样本。
function baselineProvenancePath(printerName) {
  return baselinePath(printerName).replace(/\.jpg$/, '.provenance.json');
}
/** 升板计划 → 协议键（纯函数；plan 形状同 dispatch/lift-config resolveLiftPlan 返回值） */
function liftPlanKey(plan) {
  if (!plan || plan.calibrated !== true) return 'first-shot';
  return `cal:${Number(plan.dir)}/${Number(plan.stepMm)}/${Number(plan.steps)}`;
}
function readBaselineProvenance(printerName) {
  try {
    const d = JSON.parse(fs.readFileSync(baselineProvenancePath(printerName), 'utf-8'));
    return d && typeof d === 'object' && d.plan ? d : null;
  } catch { return null; }
}
function writeBaselineProvenance(printerName, info = {}) {
  const file = baselineProvenancePath(printerName);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const mtime = (() => { try { return fs.statSync(baselinePath(printerName)).mtimeMs; } catch { return null; } })();
  fs.writeFileSync(file, JSON.stringify({
    plan: info.plan || 'unknown', planDesc: info.planDesc || null, calibrated: info.calibrated === true,
    frame: info.frame || null, source: info.source || null,
    baselineMtime: mtime, savedAt: new Date().toISOString(),
  }, null, 2));
  return file;
}
/** 基准拍摄协议与当前升板计划是否不一致（无 provenance 的历史基准一律视为不一致） */
function baselineProvenanceStale(printerName, plan) {
  const prov = readBaselineProvenance(printerName);
  if (!prov) return true;
  return prov.plan !== liftPlanKey(plan);
}

/**
 * 核心判定：当前照 vs 空板基准照。
 * @returns {{empty:boolean|null, diffPct:number, brightnessShift:number, note:string}}
 *   empty=true=板已空；false=板上有件；null=无法自动判定（转人工）
 */
async function compareWithBaseline(printerName, currentJpegPath) {
  const base = await Jimp.read(baselinePath(printerName));
  const cur = await Jimp.read(currentJpegPath);
  // 尺寸归一：当前照缩放到基准尺寸（相机固定时无操作；裁切/分辨率变化时兜底）
  if (cur.bitmap.width !== base.bitmap.width || cur.bitmap.height !== base.bitmap.height) {
    cur.resize(base.bitmap.width, base.bitmap.height);
  }
  const W = base.bitmap.width, H = base.bitmap.height;
  const bd = base.bitmap.data, cd = cur.bitmap.data;
  // ① 亮度补偿：全图平均灰度差（抗灯光开关/日间夜间的整体亮度漂移）
  let baseSum = 0, curSum = 0, n = 0;
  for (let i = 0; i < bd.length; i += 4 * 97) { // 4 像素抽 1 采样
    baseSum += (bd[i] + bd[i + 1] + bd[i + 2]) / 3;
    curSum += (cd[i] + cd[i + 1] + cd[i + 2]) / 3;
    n++;
  }
  const brightnessShift = n ? (curSum - baseSum) / n : 0;
  // ② 差分：亮度补偿后逐像素灰度差 > 容差（25/255）记为差异像素
  const TOL = 25;
  let diff = 0, total = 0;
  for (let i = 0; i < bd.length; i += 4) {
    const bg = (bd[i] + bd[i + 1] + bd[i + 2]) / 3 + brightnessShift;
    const cg = (cd[i] + cd[i + 1] + cd[i + 2]) / 3;
    if (Math.abs(bg - cg) > TOL) diff++;
    total++;
  }
  const diffPct = +((diff / total) * 100).toFixed(2);
  // ③ 分级判定
  const emptyMax = Number(process.env.VISUAL_EMPTY_MAX_PCT || 1.5);
  const occupiedMin = Number(process.env.VISUAL_OCCUPIED_MIN_PCT || 4);
  if (diffPct <= emptyMax) {
    return { empty: true, diffPct, brightnessShift: +brightnessShift.toFixed(1), note: `差异 ${diffPct}% ≤ 空板阈值 ${emptyMax}%（残影级）` };
  }
  // v173（P1S R20261210-003 夜间卡闸实案 2026-12-10，曼波裁决「P1S 里什么都没有」）：
  // **光照态剧变守卫**——brightnessShift（全图均值差）超 ±35 = 两帧不同光照态（开门取件/
  // 日夜翻转/灯开关），亮度补偿只抗「整体平移」抗不了「局部反差重构」：门开了画面右半被
  // 舱外光照亮、门关上恢复暗——同块位像素差爆炸但板面本体零变化（实案 pixelDiff 54% 判
  // 「有件」，实板全空）。此态下像素 fallback 恒不可信：判有件降级灰区（转人工/等下一轮），
  // 判空照常（空侧证据不受光照剧变污染）。本征判定（无参照）不受此守卫影响。
  // 阈值 env 可调；实案回放定标：开门取件帧 vs 关门帧 brightnessShift +55.6。
  const LIGHT_SHIFT_LIMIT = Number(process.env.VISUAL_LIGHT_SHIFT_LIMIT || 35);
  if (diffPct >= occupiedMin && Math.abs(brightnessShift) > LIGHT_SHIFT_LIMIT) {
    return {
      empty: null,
      diffPct,
      brightnessShift: +brightnessShift.toFixed(1),
      lightShiftSuspect: true, // 消费方（acceptance 灰区升级链）可见的光照剧变标记
      note: `差异 ${diffPct}% ≥ 有件阈值但全图亮度漂移 ${brightnessShift.toFixed(1)} 超光照剧变线 ±${LIGHT_SHIFT_LIMIT}——两帧不同光照态，像素差不可信（v173 光照态剧变守卫），降级灰区转人工/等下一轮`,
    };
  }
  if (diffPct >= occupiedMin) {
    return { empty: false, diffPct, brightnessShift: +brightnessShift.toFixed(1), note: `差异 ${diffPct}% ≥ 有件阈值 ${occupiedMin}%（板面被占据）` };
  }
  return { empty: null, diffPct, brightnessShift: +brightnessShift.toFixed(1), note: `差异 ${diffPct}% 处于灰区（${emptyMax}~${occupiedMin}%）——照明剧变或部分遮挡，转人工判定` };
}

/**
 * v132 多特征拟合空板判定（2026-11-23 曼波令「板子的高度是不固定的，要做多特征拟合识别干净板面」）：
 * 板高度不固定（H2D/X1C 热床 Z 轴位置随任务变化，相机视角下板面在画面中的位置/占比都会变），
 * 单靠「与固定空板基准全图 diff」在板位变化时全图错位误判。
 *
 * 特征向量（板面候选带=画面下 55%，六机俯视视角板面总在下半，板位变化只影响带内位置）：
 *   F1 边缘密度 edgeDensity：Sobel 梯度>120 的像素占比——空板=低（均质 PEI），有件=高（件轮廓）
 *   F2 纹理异质性 textureVar：16×16 块亮度 std 均值——空板=低，有件=高
 *   F3 亮块占比 brightBlob：亮度>板面基色(带内中位数)+40 的像素占比——白色/浅色件=高
 *   F4 基准差异 baselineDiff：与空板基准照 diff（有基准才参与；板位错位时会虚高→只作旁证）
 *   F5 色域离散 chromaSpread：候选带内 |R-G|+|R-B| 均值——单色板面=低，彩色件=高
 * 拟合判定（规则起步，样本积累后可升级 kNN/logistic——样本 JSONL 带特征落盘）：
 *   empty：F1<5 且 F3<2 且 F2<10 且（F4=null 或 ≤1.5）
 *   occupied：F1≥10 或 F3≥5 或（F4≠null 且 ≥4）
 *   其余=uncertain（转人工——fail-closed，绝不冒险放行）
 */
/**
 * v200 板面区域定位（独立实现——legacy 判定链与基准差分链共用）
 *
 * 抽出理由：板位档案（bedProfile）要比对「本帧板面在画面里的几何」，而几何只有这里
 * 算得出；差分链此前只跑 extractFeatures（固定梯形带），拿不到板位。同一帧两处各自
 * 定位会口径漂移（档案比的是什么就不可信）→ 单一实现。
 *
 * @param {string} jpegPath
 * @param {boolean} wideBlock 放宽窗（lowBed 软复审用：板面只露底边时严格判据定位不到）
 * @returns {Promise<null|object>} null=定位失败（画面无足够均质区域）
 */
async function locatePlateRegion(jpegPath, wideBlock = false) {
  const img = await Jimp.read(jpegPath);
  if (img.bitmap.width > 640) img.resize(640, Jimp.AUTO);
  const W = img.bitmap.width;
  const H = img.bitmap.height;
  const data = img.bitmap.data;
  const gray = new Float32Array(W * H);
  for (let i = 0, p = 0; p < W * H; i += 4, p++) {
    gray[p] = (data[i] + data[i + 1] + data[i + 2]) / 3;
  }
  // 板面 ROI 定位（v132 校准迭代：矩形候选带会糊进机舱外背景——H2D/X1C 玻璃门后是
  // 实验室，料盘/线缆贡献大量假边缘假亮块，两张真机照实证特征区分度反转）。
  // 算法：32×32 块级分析 → 板面块=低纹理(std<25)+亮度不离群 → 最大 4 邻接连通域 → bbox
  const BS = 32;
  const cols = Math.floor(W / BS);
  const rows = Math.floor(H / BS);
  const blockStd = new Float32Array(cols * rows);
  const blockMean = new Float32Array(cols * rows);
  const blockWarm = new Float32Array(cols * rows); // R-B 暖色差（H2D 金色 PEI 实测 ~31 vs 机舱 ~0-3）
  const allMeans = [];
  for (let br = 0; br < rows; br++) {
    for (let bc = 0; bc < cols; bc++) {
      let sum = 0, sum2 = 0, warmSum = 0, n = 0;
      for (let y = br * BS; y < (br + 1) * BS; y++) {
        for (let x = bc * BS; x < (bc + 1) * BS; x++) {
          const i4 = (y * W + x) * 4;
          const g = gray[y * W + x];
          sum += g; sum2 += g * g; n++;
          warmSum += data[i4] - data[i4 + 2]; // R-B
        }
      }
      const mean = sum / n;
      blockMean[br * cols + bc] = mean;
      blockStd[br * cols + bc] = Math.sqrt(Math.max(0, sum2 / n - mean * mean));
      blockWarm[br * cols + bc] = warmSum / n;
      allMeans.push(mean);
    }
  }
  allMeans.sort((a, b) => a - b);
  const globalMedian = allMeans[Math.floor(allMeans.length / 2)] || 0;
  // 板面块判据（v132 校准迭代 3）：均质前提 + 双通道（亮度窗口 OR 暖色）——
  // X1C 深色 PEI 无暖差靠亮度窗口；H2D 金色 PEI 被暗背景拉偏中位后由暖色通道救回。
  // 位置先验（迭代 4）：板面只在画面下 70%（六机俯视视角，Bambu 头部/送料管/舱顶在上
  // 30%——H2D 实照管路区暖色+高边缘曾混入板面群拉爆 edge 特征）→ 上 30% 行直接出局
  const minRow = wideBlock ? 0 : Math.floor(rows * 0.3);
  const isPlateBlock = (br, bc) => {
    if (br < minRow) return false;
    const idx = br * cols + bc;
    return blockStd[idx] < (wideBlock ? 40 : 25)
      && (Math.abs(blockMean[idx] - globalMedian) < (wideBlock ? 110 : 70) || blockWarm[idx] > (wideBlock ? 6 : 12));
  };
  // 连通域评分选优（4 邻接 BFS）：v132 校准迭代 2——最大连通域会选到「画面边缘的大块
  // 均质暗区」（机舱内壁/上舱壁），压过居中的板面。板面位置先验=画面中下部（六机俯视
  // 视角实证+板高度变化只在带内）：评分 = 面积 × (1 - 0.6×中心距画面中心归一化距离)
  const visited = new Uint8Array(cols * rows);
  let bestRegion = null;
  let bestScore = -1;
  for (let br = 0; br < rows; br++) {
    for (let bc = 0; bc < cols; bc++) {
      if (visited[br * cols + bc] || !isPlateBlock(br, bc)) continue;
      const queue = [[br, bc]];
      visited[br * cols + bc] = 1;
      let minR = br, maxR = br, minC = bc, maxC = bc, size = 0, sumR = 0, sumC = 0;
      while (queue.length) {
        const [r, c] = queue.pop();
        size++;
        sumR += r; sumC += c;
        if (r < minR) minR = r;
        if (r > maxR) maxR = r;
        if (c < minC) minC = c;
        if (c > maxC) maxC = c;
        for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
          const nr = r + dr, nc = c + dc;
          if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) continue;
          if (visited[nr * cols + nc] || !isPlateBlock(nr, nc)) continue;
          visited[nr * cols + nc] = 1;
          queue.push([nr, nc]);
        }
      }
      const ctrR = sumR / size, ctrC = sumC / size;
      const distRatio = Math.min(1, Math.sqrt(
        ((ctrC - (cols - 1) / 2) / ((cols - 1) / 2)) ** 2
        + ((ctrR - (rows - 1) / 2) / ((rows - 1) / 2)) ** 2,
      ));
      const score = size * (1 - 0.6 * distRatio);
      if (score > bestScore) { bestScore = score; bestRegion = { size, minR, maxR, minC, maxC }; }
    }
  }
  if (!bestRegion || bestRegion.size < 4) return null;
  const roiFrac = bestRegion.size / (cols * rows);
  // ROI（块 bbox 放宽半块边距，换算像素）
  const roiX0 = Math.max(0, bestRegion.minC * BS - BS / 2);
  const roiX1 = Math.min(W - 1, (bestRegion.maxC + 1) * BS + BS / 2);
  const roiY0 = Math.max(0, bestRegion.minR * BS - BS / 2);
  const roiY1 = Math.min(H - 1, (bestRegion.maxR + 1) * BS + BS / 2);
  // 板面基色（ROI 内亮度中位数）——采样口径与重构前逐字一致（不动判定结果）
  const roiGrays = [];
  for (let y = Math.floor(roiX0); y <= roiY1; y++) {
    for (let x = Math.floor(roiX0); x <= roiX1; x++) roiGrays.push(gray[y * W + x]);
  }
  roiGrays.sort((a, b) => a - b);
  const plateMedian = roiGrays[Math.floor(roiGrays.length / 2)] || 0;
  return {
    W, H, data, gray, BS, cols, rows, bestRegion, roiFrac, plateMedian,
    roi: { x: Math.floor(roiX0), y: Math.floor(roiY0), w: Math.floor(roiX1 - roiX0), h: Math.floor(roiY1 - roiY0) },
    // v200 板位几何（块网格坐标）——板位档案与板位一致性判据的原料
    bedPos: {
      cols, rows,
      minR: bestRegion.minR, maxR: bestRegion.maxR,
      minC: bestRegion.minC, maxC: bestRegion.maxC,
      blocks: (bestRegion.maxR - bestRegion.minR + 1) * (bestRegion.maxC - bestRegion.minC + 1),
      size: bestRegion.size,
    },
  };
}

/** 板面占比下限（低位板判据）——逐机可覆盖（VISUAL_LOWBED_ROI_<机名>） */
function lowBedLimitFor(printerName) {
  const key = 'VISUAL_LOWBED_ROI_' + String(printerName || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return Number(process.env[key] || process.env.VISUAL_LOWBED_ROI || 0.30);
}

async function analyzeBedPlate(printerName, jpegPath, opts = null) {
  // v170 lowBed 软复审（曼波令「板子姿态问题继续迭代解决」）：opts.wideBlock=true 时
  // 放宽板面块判据（std<40、亮度窗 ±110、无位置先验）——lowBed 帧板面只露底边时，
  // 严格判据定位不到够大的连通域直接 fail-closed；放宽窗能把「露出的板面+其上的大件」
  // 收进 ROI 出一次尽力判定（明确判空/判有件才采信，仍灰区维持 lowBed 原判）。
  // 只给闪铸系 lowBed 复审链调用（acceptance._lowBedSoftRetry）——主判定矩阵不透传。
  const wideBlock = Boolean(opts && opts.wideBlock);
  const loc = await locatePlateRegion(jpegPath, wideBlock);
  if (!loc) {
    // 板面定位失败（极端视角/相机被挡）——fail-closed 转人工
    return { empty: null, features: { roi: null, lowBed: true }, note: '板面定位失败（画面无足够均质区域，疑似板子降到低位看不到板面）——转人工判定', lowBed: true };
  }
  const { W, H, data, gray, bestRegion, roiFrac, plateMedian, roi, cols, rows } = loc;
  const roiX0 = roi.x, roiY0 = roi.y, roiX1 = roi.x + roi.w, roiY1 = roi.y + roi.h;
  // v137（曼波令「每个机器的升板阈值都不够，要看到板子全底面」）：12% 时板面只露一条
  // 边就「够用」了——判定质量没保障（P1S 露 25%、H2D 全底面 80%+，同一阈值没意义）。
  // 30% = 板面必须接近画面主体才可信，否则 lowBed 抬 Z 复审取最完全帧。逐机精调走
  // VISUAL_LOWBED_ROI_<机名>（大写无空格）环境变量覆盖。
  // v221：逐机 lowBed 阈值对「无基准差分的定位调用」也生效——调用方为跳过基准差分传
  // printerName=null 时，经 opts.lowBedPrinter 透传真实机名取逐机阈值（此前 null 一路落到
  // 通用 0.30：H2D 配的 0.12 在 V2 两条路径全部失效——满高定高帧被误判「板面不可见」
  // → 重复升板 + 换中间帧判定，判定帧高度在 -80/-120 间游移，12-25/26 H2D 实案）。
  const lowBed = roiFrac < lowBedLimitFor((opts && opts.lowBedPrinter) || printerName);
  // 特征（只在 ROI 内算）
  let edgePix = 0, roiPix = 0, brightPix = 0, darkPix = 0;
  let chromaSum = 0;
  const y0 = Math.max(1, Math.floor(roiY0)), y1 = Math.min(H - 2, Math.floor(roiY1));
  const x0 = Math.max(1, Math.floor(roiX0)), x1 = Math.min(W - 2, Math.floor(roiX1));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const p = y * W + x;
      const gx = -gray[p - W - 1] - 2 * gray[p - 1] - gray[p + W - 1]
        + gray[p - W + 1] + 2 * gray[p + 1] + gray[p + W + 1];
      const gy = -gray[p - W - 1] - 2 * gray[p - W] - gray[p - W + 1]
        + gray[p + W - 1] + 2 * gray[p + W] + gray[p + W + 1];
      if (Math.sqrt(gx * gx + gy * gy) > 120) edgePix++;
      if (gray[p] > plateMedian + 45) brightPix++;
      if (gray[p] < plateMedian - 45) darkPix++; // 深色件（黑 PLA）同样显影
      const i4 = p * 4;
      chromaSum += Math.abs(data[i4] - data[i4 + 1]) + Math.abs(data[i4] - data[i4 + 2]);
      roiPix++;
    }
  }
  const edgeDensity = +((100 * edgePix) / roiPix).toFixed(2);
  const brightBlob = +((100 * brightPix) / roiPix).toFixed(2);
  const darkBlob = +((100 * darkPix) / roiPix).toFixed(2);
  const chromaSpread = +(chromaSum / roiPix).toFixed(1);
  // F2 块级纹理异质性（ROI 内 16×16 块 std 均值）
  let stdSum = 0, blockN = 0;
  const T = 16;
  for (let by = Math.floor(roiY0); by + T <= roiY1; by += T) {
    for (let bx = Math.floor(roiX0); bx + T <= roiX1; bx += T) {
      let sum = 0, sum2 = 0, n = 0;
      for (let y = by; y < by + T; y++) {
        for (let x = bx; x < bx + T; x++) {
          const g = gray[y * W + x];
          sum += g; sum2 += g * g; n++;
        }
      }
      const mean = sum / n;
      stdSum += Math.sqrt(Math.max(0, sum2 / n - mean * mean));
      blockN++;
    }
  }
  const textureVar = +(stdSum / (blockN || 1)).toFixed(1);
  // F4 基准差异（有基准才参与；板位错位会虚高→只作旁证）
  let baselineDiff = null;
  if (printerName && hasBaseline(printerName)) {
    try { baselineDiff = (await compareWithBaseline(printerName, jpegPath)).diffPct; } catch { baselineDiff = null; }
  }
  // 拟合判定（阈值经两张真机照校准迭代：H2D 空板板位低 / X1C 双白件板位高）
  const emptyMaxEdge = Number(process.env.VISUAL_F_EDGE_EMPTY || 4);
  const occMinEdge = Number(process.env.VISUAL_F_EDGE_OCCUPIED || 8);
  const emptyMaxBlob = Number(process.env.VISUAL_F_BLOB_EMPTY || 6);
  const occMinBlob = Number(process.env.VISUAL_F_BLOB_OCCUPIED || 15);
  const emptyMaxTexture = Number(process.env.VISUAL_F_TEXTURE_EMPTY || 12);
  let empty = null;
  const anomalyBlob = Math.max(brightBlob, darkBlob); // 亮块/暗块取大——黑白件都算「异物」
  const emptyOk = edgeDensity < emptyMaxEdge
    && anomalyBlob < emptyMaxBlob
    && textureVar < emptyMaxTexture
    && (baselineDiff == null || baselineDiff <= Number(process.env.VISUAL_EMPTY_MAX_PCT || 1.5));
  const occupiedHit = edgeDensity >= occMinEdge
    || anomalyBlob >= occMinBlob
    || (baselineDiff != null && baselineDiff >= Number(process.env.VISUAL_OCCUPIED_MIN_PCT || 4));
  if (emptyOk) empty = true;
  else if (occupiedHit) empty = false;
  const features = {
    edgeDensity, textureVar, brightBlob, darkBlob, chromaSpread, baselineDiff,
    plateMedian: +plateMedian.toFixed(0), roi: { x: Math.floor(roiX0), y: Math.floor(roiY0), w: Math.floor(roiX1 - roiX0), h: Math.floor(roiY1 - roiY0) },
    // v200 板位几何（块网格坐标）——板位档案与板位一致性判据的原料（曼波 12-21
    // 「所有机子的定制板位是你应该做的」）：板面连通区在 32×32 块网格上的包围盒 + 块数。
    // 判定链此前用与板位无关的固定网格做块级差分 → 板一动（位移/翘起/掉轨）就拿错格子比
    // （闪铸C5P 12-03 基准照板在左前方斜着、实拍在正下方平着 → 48.68% 像素差来自板位移
    //  而非件事件 → 残痕规则误读 → 白件在场判空放行，撞板级）。
    bedPos: {
      cols, rows,
      minR: bestRegion.minR, maxR: bestRegion.maxR,
      minC: bestRegion.minC, maxC: bestRegion.maxC,
      blocks: (bestRegion.maxR - bestRegion.minR + 1) * (bestRegion.maxC - bestRegion.minC + 1),
      size: bestRegion.size,
    },
  };
  // v170 软复审护栏：放宽窗判定只在「明确结论」时采信——仍灰区时维持 fail-closed
  // （调用方 _lowBedSoftRetry 按此语义消费），note 标注软复审来源可区分
  if (wideBlock && empty === null) {
    return { empty: null, features, note: `软复审仍灰区（放宽窗 ROI ${Math.round((bestRegion.size / (cols * rows)) * 100)}%；边缘 ${edgeDensity}%/异物块 ${anomalyBlob}%/纹理 ${textureVar}）——小件不可判，转人工`, lowBed: true };
  }
  const note = empty === true
    ? `干净板面（ROI ${Math.round((bestRegion.size / (cols * rows)) * 100)}% 画面；边缘 ${edgeDensity}%/异物块 ${anomalyBlob}%/纹理 ${textureVar}${baselineDiff != null ? `/基准差 ${baselineDiff}%` : ''}${wideBlock ? '；软复审放宽窗' : ''}）`
    : empty === false
      ? `板面有件（${edgeDensity >= occMinEdge ? `边缘 ${edgeDensity}%≥${occMinEdge}%` : anomalyBlob >= occMinBlob ? `异物块 ${anomalyBlob}%≥${occMinBlob}%` : `基准差 ${baselineDiff}%`}${wideBlock ? '；软复审放宽窗' : ''}）`
      : `灰区（边缘 ${edgeDensity}%/异物块 ${anomalyBlob}%/纹理 ${textureVar}${baselineDiff != null ? `/基准差 ${baselineDiff}%` : ''}）——转人工`;
  // v170 软复审：放宽窗判空必须 cautious（露底边帧视野不全，绝不能当干净判空直摘）
  const cautiousOut = wideBlock && empty === true ? true : undefined;
  return { empty, features, note, lowBed, ...(cautiousOut ? { cautious: true } : {}) };
}

/** v172 本征接管用：基准超龄旁证（轻量探测——只取 aged 标记，不触发特征缓存计算） */
function base2Aged(printerName) {
  if (!printerName || !hasBaseline(printerName)) return false;
  try {
    const mtime = fs.statSync(baselinePath(printerName)).mtimeMs;
    const MAX_AGE_MS = Number(process.env.VISUAL_BASELINE_MAX_AGE_MS ?? 72 * 60 * 60 * 1000);
    return MAX_AGE_MS > 0 && Date.now() - mtime > MAX_AGE_MS;
  } catch { return false; }
}

/**
 * v133 特征基线差分判定（2026-11-23 曼波令「识别与放行还是有迟滞和不准确性，迭代拍照拟合」）：
 * 六机真机校准实证——绝对阈值在真机板面全军覆没（H2D 金粉 PEI 颗粒板 edge 13.6%、
 * A1mini 开放机背景混入 edge 10.3%，全部超绝对空板线误判有件；X1C 有件照反而特征温和）。
 * 真正可分的信号是「同机差分」：板还是那块板、光还是那套光——基准照里的贴纸/胶痕/反光/纹理
 * 在当前照里同样存在，特征差≈0=板空；件出现则边缘/异物块骤增。板高度变化只改带内板占比，
 * 特征漂移远小于像素 diff（全图错位即爆炸）。
 *
 * 判定编排在 analyzeBedPlate（外部接口不变）：
 *   ①有干净基准 → 特征差分判定（主路径）
 *   ②无基准/基准可疑 → 全画幅 occupied 否决器（v132 几何规则：强有件证据=判有件）
 *     + 否则灰区转人工（fail-closed——绝不无基准放行）
 * 基准健康防线：基准照自身经几何否决器判「有件」→ baselineSuspicious 标记 → 差分拒绝
 * （防「有件时误采基准」污染后续全部判定）。
 */

/** 固定梯形带 ROI 特征提取（统一坐标保证同机两照可比；六机俯视视角板带 42%-98%） */
async function extractFeatures(jpegPath) {
  const img = await Jimp.read(jpegPath);
  if (img.bitmap.width > 640) img.resize(640, Jimp.AUTO);
  const W = img.bitmap.width;
  const H = img.bitmap.height;
  const data = img.bitmap.data;
  const gray = new Float32Array(W * H);
  for (let i = 0, p = 0; p < W * H; i += 4, p++) {
    gray[p] = (data[i] + data[i + 1] + data[i + 2]) / 3;
  }
  const yTop = Math.floor(H * 0.42);
  const yBot = Math.min(H - 2, Math.floor(H * 0.98));
  const grayBand = [];
  for (let y = yTop; y <= yBot; y++) {
    for (let x = 0; x < W; x++) grayBand.push(gray[y * W + x]);
  }
  grayBand.sort((a, b) => a - b);
  const bandMedian = grayBand[Math.floor(grayBand.length / 2)] || 0;
  let edgePix = 0, pix = 0, brightPix = 0, darkPix = 0;
  let chromaSum = 0;
  for (let y = Math.max(1, yTop); y <= yBot; y++) {
    // 梯形：顶部取横向 20%-80%，底部取 2%-98%（近大远小，六机板面几何实证）
    const t = (y - yTop) / Math.max(1, yBot - yTop);
    const xL = Math.max(1, Math.floor(W * (0.2 - 0.18 * t)));
    const xR = Math.min(W - 2, Math.ceil(W * (0.8 + 0.18 * t)));
    for (let x = xL; x <= xR; x++) {
      const p = y * W + x;
      const gx = -gray[p - W - 1] - 2 * gray[p - 1] - gray[p + W - 1]
        + gray[p - W + 1] + 2 * gray[p + 1] + gray[p + W + 1];
      const gy = -gray[p - W - 1] - 2 * gray[p - W] - gray[p - W + 1]
        + gray[p + W - 1] + 2 * gray[p + W] + gray[p + W + 1];
      if (Math.sqrt(gx * gx + gy * gy) > 120) edgePix++;
      if (gray[p] > bandMedian + 45) brightPix++;
      if (gray[p] < bandMedian - 45) darkPix++;
      const i4 = p * 4;
      chromaSum += Math.abs(data[i4] - data[i4 + 1]) + Math.abs(data[i4] - data[i4 + 2]);
      pix++;
    }
  }
  let stdSum = 0, blockN = 0;
  const T = 16;
  for (let by = yTop; by + T <= yBot; by += T) {
    for (let bx = Math.floor(W * 0.1); bx + T <= W * 0.9; bx += T) {
      let sum = 0, sum2 = 0, n = 0;
      for (let y = by; y < by + T; y++) {
        for (let x = bx; x < bx + T; x++) {
          const g = gray[y * W + x];
          sum += g; sum2 += g * g; n++;
        }
      }
      const mean = sum / n;
      stdSum += Math.sqrt(Math.max(0, sum2 / n - mean * mean));
      blockN++;
    }
  }
  return {
    edge: +((100 * edgePix) / pix).toFixed(2),
    bright: +((100 * brightPix) / pix).toFixed(2),
    dark: +((100 * darkPix) / pix).toFixed(2),
    texture: +(stdSum / (blockN || 1)).toFixed(1),
    chroma: +(chromaSum / pix).toFixed(1),
    median: +bandMedian.toFixed(0),
  };
}

/** 基准照特征（mtime 缓存——基准更新自动重算；基准可疑标记随缓存） */
const _featCache = new Map(); // printerName → {mtime, feats, suspicious, aged}
async function baselineFeatures(printerName) {
  if (!printerName || !hasBaseline(printerName)) return null;
  const file = baselinePath(printerName);
  let mtime = 0;
  try { mtime = fs.statSync(file).mtimeMs; } catch { return null; }
  // v171b 基准老化检测：mtime 距今超 VISUAL_BASELINE_MAX_AGE_MS（默认 72h，0=禁用）→
  // aged:true。只提示不卡闸（五层抗时变补丁照常工作，判定矩阵不变）；aged+判空时
  // analyzeBedPlateV2 的 note 带超龄提示，候选基准自动重采闭环在摘闸分支自然触发。
  // 缓存命中也必须重算——时间流逝不改 mtime，aged 若吃缓存会在 72h 整点跨过时不翻面。
  const MAX_AGE_MS = Number(process.env.VISUAL_BASELINE_MAX_AGE_MS ?? 72 * 60 * 60 * 1000);
  const aged = MAX_AGE_MS > 0 && Date.now() - mtime > MAX_AGE_MS;
  const hit = _featCache.get(printerName);
  if (hit && hit.mtime === mtime) {
    hit.aged = aged;
    return hit;
  }
  let feats = null;
  try { feats = await extractFeatures(file); } catch { feats = null; }
  // 基准健康：v133b 实证几何否决器不能做基准体检——真空板高纹理（H2D 金粉颗粒 edge
  // 13.6%）与有件（X1C brightBlob 26%）在特征上不可分，自动体检误伤 4/5 真空板。
  // 基准质量靠操作防线：admin 采基准按钮提示「确认板面干净再采」+ 审批台展示照片；
  // 件在基准里=差分恒 0 恒判空的风险由采基准流程承担（X1C 2026-11-23 脏基准已人工隔离实案）
  const entry = { mtime, feats, suspicious: false, aged };
  _featCache.set(printerName, entry);
  return entry;
}

/** 全画幅 occupied 否决器强证据判据（v133b 校准——复用 legacy 判定会在真机
 * 空板误报 4/5：H2D 金粉板 edge 13.6%、A1mini 背景 edge 10.3% 都过 occMinEdge 8；
 * 否决器专属阈值 edge≥15/blob≥25 时 X1C 真有件（blob 26.6%）仍命中、真空板全不误伤） */
function strongOccupiedEvidence(legacyResult) {
  if (!legacyResult || legacyResult.empty !== false || !legacyResult.features) return false;
  const vetoEdge = Number(process.env.VISUAL_VETO_EDGE || 15);
  const vetoBlob = Number(process.env.VISUAL_VETO_BLOB || 25);
  const f = legacyResult.features;
  return (f.edgeDensity >= vetoEdge && f.brightBlob >= vetoBlob * 0.6)
    || f.brightBlob >= vetoBlob
    || f.darkBlob >= vetoBlob;
}

// 原 v132 几何实现重命名保留（否决器+无基准回退用）
const analyzeBedPlateLegacy = analyzeBedPlate;

/**
 * 主判定入口（接口不变）：有干净基准走差分；无基准/可疑走否决器+灰区。
 * 差分阈值（pp=百分点）：occupied: edge ≥ base+4 或 blob ≥ base+6 或像素 diff ≥ 4%；
 * empty: edge ≤ base+2.5 且 blob ≤ base+3 且像素 diff ≤ 1.5（或 null）；其余灰区。
 *
 * v158b P0 修复（全量审查实锤）：lowBed 信号在 V2 出口全灭——v133 包装 V2 起三出口
 * 不带 lowBed，dispatcher 四代「lowBed→抬 Z」协议（v137/v153/v155f/v156b）在判定链
 * 全灭：_snapBestView 抬 Z 死代码、确认/外部放行/验收三链低位板复审恒不触发（升板
 * 协议四代迭代全部空转，测试断言写得太松没抓到）。修复=全部出口补 lowBed：
 *   ①无基准路径：legacy 本来就在跑（否决器证据）——lowBed 顺手透传；
 *   ②有基准路径：补一次 legacy(null) 块级定位（printerName=null 跳过基准差分，
 *     只算 ROI 占比）——lowBed 与差分判定解耦，调用方（_snapBestView/_recheckWithLift）
 *     拿真实信号驱动抬 Z。
 */
async function analyzeBedPlateV2(printerName, jpegPath, opts = null) {
  const wideBlock = Boolean(opts && opts.wideBlock); // v170：软复审放宽窗透传 legacy 定位窗
  // v172 本征判定接管（曼波裁决「不要自动重采基准，选用更高级的视觉方法」）：顶部先跑
  // 无参照本征判定——明确结论（empty true/false）直接返回（note 带「本征判定」标记）；
  // 灰区/异常落回下方既有基准差分链（基准从主判据降级为灰区旁证，aged 基准不再阻塞判定）。
  // opts.skipIntrinsic=true 供单测/回放显式跳过（生产链不传）。
  if (!opts || !opts.skipIntrinsic) {
    try {
      // v172a：printerName 透传本征链——per-printer 行裁剪（C5P gy3-9/H2D gy4-9，
      // 相机固定背景行剔除；env VISUAL_INTRINSIC_ROWS_<printer> 配置）
      const intrinsic = await require('./visualIntrinsic').analyzeBedIntrinsic(jpegPath, { printerName });
      if (intrinsic.empty !== null) {
        // 基准超龄旁证提示（aged 只提示不卡闸——本征结论已是主判据）
        const agedTip = base2Aged(printerName)
          ? '；基准已超龄（本征判定不依赖基准）' : '';
        // v172 lowBed 门态护栏（v137/v158b 升板协议语义沿用）：本征明确结论必须带 lowBed
        // 信号（轻量几何定位，与判定解耦——同差分链 v158b 设计）；板面 ROI 占比过小
        // （低位板）时：判空降级灰区+cautious（视野不全绝不直摘，升板复审后再判）；
        // 判有件保持拦截（不放行）但 lowBed 透传驱动升板复审取更完全帧。
        let lowBed = null;
        let intrinsicBedPos = null;
        try {
          const legacyLoc = await analyzeBedPlateLegacy(null, jpegPath, { ...(opts || {}), lowBedPrinter: printerName }); // v221：逐机 lowBed 阈值透传
          lowBed = legacyLoc.lowBed ?? null;
          intrinsicBedPos = (legacyLoc.features && legacyLoc.features.bedPos) || null;
        } catch { lowBed = null; }
        // v202（12-21 曼波「你确定吗」追问实锤）：板面不可见时本征**不得下「有件」结论**。
        // H2D 实测：近 149 帧 97% 判有件，其中 53% 发生在 lowBed=true（板面根本不在画面），
        // 本征行裁剪看到的是机舱风道格栅/AMS 高光 → 假「有件」→ 前置单无限挂「等板面
        // 清空」。「有件」从「保守方向」（拦住=卡闸可容忍）变质成「恒定误报」时，
        // 与其让人每单被卡，不如把「板面不可见」如实报告为板面不可见（走 bedUnseen/
        // 升板复审链），不冒充「件在板上」。
        // 判空方向不受影响（lowBed+判空本来就降级灰区）。
        if (lowBed === true && intrinsic.empty === false) {
          return {
            ...intrinsic, empty: null, cautious: false, lowBed,
            note: `板面不可见（ROI 占比过小）——本征「有件」结论不采信（视野里是机舱结构非板面），升板复审后再判（${intrinsic.note}${agedTip}）`,
          };
        }
        // v200 板位一致性闸（本征路径）：本征判定不看基准，但板位档案是「板在哪」的
        // 客观约束——板偏离档案（掉轨/翘起/重装）时本征看的可能根本不是板面那块区域
        // → 判空不可信 → 转灰区（绝不因构图不可比而放行）。
        // ⚠ 单向不变量：闸只封锁「判空」，**不封锁「判有件」**——件在板上是强信号，
        // 把它降级成灰区=确定性信息丢失（下游「件还在板上」DM 会退成 reviewer 灰区链）。
        const intrinsicBedGate = bedPosGate(printerName, intrinsicBedPos);
        if (intrinsicBedGate.blocksEmpty && intrinsic.empty === true) {
          console.warn(`[视觉] ${printerName || '?'} 本征路径板位闸：${intrinsicBedGate.note}`);
          // v221：被板位闸封锁的判空带 veto——下游灰区/cautious 连判链不得再放行
          // （原实现只把 empty 打成 null，本征帧 hotM=0/E20≤2 恰好满足灰区链的
          // intrinsicGrayEmpty 稳定空侧判据 → 连判 2 轮照样摘闸 = 板位闸被架空）。
          return {
            ...intrinsic, empty: null, cautious: false, lowBed, veto: 'bed-gate',
            note: `本征判定被板位闸拦截：${intrinsicBedGate.note}——构图不可比，转人工/重新标定板位`,
          };
        }
        if (lowBed === true && intrinsic.empty === true) {
          return { ...intrinsic, empty: null, cautious: true, lowBed, note: `本征判定：板面干净但板位过低（ROI 占比过小）——升板复审后再判，本帧不直摘（${intrinsic.note}${agedTip}）` };
        }
        // v230 P0（12-29 X1C 压件事故：R001 长件打完床降到相机视野下方 → 本征核心区扫到
        // 空舱壁 E15=0「板面干净」+ locatePlateRegion 把大面积白色舱壁误当热床（roiFrac 0.44，
        // lowBed=false）→ cautious 二连放行 → R003 压着板上的件开打）：
        // **本征判空必须与基准差分互证**——本征说空而差分明确「有件/板面异常/否决」时，
        // 不采信本征判空（本征不依赖基准≠构图不可比时也能信；板面不在画面时本征看到的
        // 只是空背景）。差分冲突/否决 → veto='diff-conflict' 闸保持；差分灰区 → 转灰区。
        // 只对本征「判空」方向互证（判有件保持原样 fail-closed）。
        if (intrinsic.empty === true && hasBaseline(printerName)) {
          let diffV = null;
          try { diffV = await analyzeBedPlateV2(printerName, jpegPath, { ...(opts || {}), skipIntrinsic: true }); } catch { diffV = null; }
          if (diffV && diffV.veto) {
            return {
              ...intrinsic, ...diffV, lowBed: false, cautious: false,
              veto: diffV.veto,
              note: `本征判空与基准差分冲突（差分：${String(diffV.note || '').slice(0, 120)}）——不采信本征判空，闸保持待人工/重验`,
            };
          }
          // v242（B 域审查 P1-4 收口）：窗口通道命中即强否决——本征早退路径不跑窗口通道，
          // 互证跑的 analyzeBedPlateV2(skipIntrinsic) 里窗口通道命中（features.window 非空）
          // 而全帧通道弱（dEdge<1.5 且 |dChroma|<25 → occupied 不达标）时，旧互证只看
          // veto/diffV.empty===false+structural 双门槛 → 本征判空放行。窗口 hit=该机标定
          // 窗口内有实体变化证据，与本征结论冲突取强否决（未标定机 window 恒 null 零影响）
          if (intrinsic.empty === true && diffV && !diffV.veto
            && diffV.features && diffV.features.window) {
            return {
              ...intrinsic, ...diffV, lowBed: false, cautious: false,
              veto: 'window-hit',
              note: `本征判空与窗口通道命中冲突（窗口 ${diffV.features.window.channel} Δ=${diffV.features.window.delta}）——不采信本征判空，闸保持待人工/重验`,
            };
          }
          // 差分「占用」结论是否强到足以推翻本征判空：必须是**正结构信号 + 构图大变**
          // （v230 回放定标：X1C 床降出画面帧 边缘+2.08/亮+17.7/像素36% 命中；
          //  A5P 旧基准色域+14.9/边缘-1.98 的光照软化型伪占用 不命中——避免误伤老基准机器）
          if (diffV && diffV.empty === false) {
            const f = diffV.features || {};
            const structural = Number(f.dEdge) >= 1.5 || Number(f.dBright) >= 8
              || Number(f.dDark) >= 8 || Math.abs(Number(f.dChroma) || 0) >= 25;
            const compMismatch = f.pixelDiff == null || Number(f.pixelDiff) > 15;
            if (structural && compMismatch) {
              return {
                ...intrinsic, ...diffV, lowBed: true, cautious: false,
                veto: diffV.veto || 'diff-conflict',
                // v231（曼波 12-29「向下动肯定是没问题的，因为是在远离喷嘴」）：带 lowBed:true
                // 让验收链走既有 _recheckWithLift——按机型升板计划向远离喷嘴方向步进（X1C
                // fallback = G1 Z+40 = 喷嘴远离床面，安全），每步重拍重判；板面出来就按
                // 正常判定（空放行/有件拦），出不来仍 lowBed → bedUnseen 闸保持转人工。
              note: `本征判空与基准差分冲突（差分：${String(diffV.note || '').slice(0, 120)}）——疑似板面不在画面，转升板复审后再判`,
            };
          }
          // v242（B 域审查 P1-1 收口）：差分灰区时本征判空降级灰区——黑中小件（2-4 块、
          // 行占比 14-29%）躲过暗行守卫且亮侧无信号 → 本征判空，而差分灰区=证据不足；
          // 单帧直放（cautiousSource intrinsic 一轮即摘）会在黑中小件形态放行到有件板上。
          // 灰区链闸保持走既有二连/升级，不采信单侧判空（v230 互证的灰区形态补全）
          if (intrinsic.empty === true && diffV && diffV.empty === null && !diffV.veto
            && !(diffV.features && diffV.features.window)) {
            return {
              ...intrinsic, ...diffV, lowBed: false, cautious: true,
              empty: null,
              note: `本征判空与基准差分灰区不一致——证据不足，降级灰区转二连/人工（不采信单侧判空）`,
            };
          }
        }
        }
        return { ...intrinsic, ...(lowBed != null ? { lowBed } : {}), note: intrinsic.note + agedTip };
      }
    } catch { /* 本征链异常不阻塞——落回既有链 */ }
  }
  const base = await baselineFeatures(printerName);
  // v171b：aged 超龄不进本路径（aged 不是缺失——超龄基准照常参与差分判定，五层抗时变
  // 补丁兼容所有时间与曝光；aged 只走 note 提示 + 摘闸分支的候选重采闭环，无「无干净
  // 基准」接管语义，也不额外卡闸）
  if (!base || !base.feats || base.suspicious) {
    // 无干净基准：几何否决器兜底（强有件证据判有件），否则灰区——绝不无基准放行。
    // （差分路径不跑否决器：几何规则在真机空板误报率高——六机校准 5/6 误判，
    //  会把差分修复的空板案例全部毁掉；差分本身已是主判据）
    const legacy = await analyzeBedPlateLegacy(printerName, jpegPath, opts).catch(() => null);
    if (strongOccupiedEvidence(legacy)) return legacy; // legacy 结果自带 lowBed
    const why = !base ? '无空板基准照' : base.suspicious ? '基准照可疑（疑似有件时误采）' : '基准特征提取失败';
    return {
      empty: null,
      features: { baseline: base ? base.feats : null },
      note: `${why}——转人工判定（采基准请在审批台板面确认后操作）`,
      lowBed: legacy ? legacy.lowBed ?? null : null, // v158b：低位板信号透传（升板复审入口）
    };
  }
  let cur;
  try { cur = await extractFeatures(jpegPath); } catch (err) {
    let lowBedOnFail = null;
    try { lowBedOnFail = (await analyzeBedPlateLegacy(null, jpegPath, { lowBedPrinter: printerName })).lowBed ?? null; } catch { lowBedOnFail = null; }
    return { empty: null, features: {}, note: `特征提取失败：${err.message}——转人工判定`, lowBed: lowBedOnFail };
  }
  // v158b：低位板定位（与差分判定解耦）——legacy(null) 只跑块级 ROI 定位取 lowBed；
  // v170：软复审（wideBlock）时透传放宽窗——lowBed 帧露底边时定位窗不塌方
  // v200：同一次定位顺带取板位几何（features.bedPos）——板位档案比对用，
  // 免得同一帧跑两遍定位（两处结果口径必须一致才有可比性）
  let lowBed = null;
  let curBedPos = null;
  try {
    // v200：一次定位同时取 lowBed 与板位几何（legacy(null) 的语义等价物）
    const loc = await locatePlateRegion(jpegPath, wideBlock);
    if (loc) {
      curBedPos = loc.bedPos;
      lowBed = loc.roiFrac < lowBedLimitFor(printerName); // v221：逐机阈值（原 null 落通用 0.30）
    } else {
      // 定位失败 = 画面无足够均质区域（相机被挡/极端视角）——legacy 在这一步返回
      // lowBed:true（把「看不到板面」映射成「疑似低位板 → 触发升板复审取更完全帧」的
      // fail-safe）。v200 抽函数后此处若不显式置 true，lowBed 会掉成 null →
      // 下游升板复审链不再触发（既有 fail-safe 丢失）。保持 legacy 语义。
      lowBed = true;
    }
  } catch { lowBed = null; }
  let pixelDiff = null;
  if (hasBaseline(printerName)) {
    try { pixelDiff = (await compareWithBaseline(printerName, jpegPath)).diffPct; } catch { pixelDiff = null; }
  }
  // v159e 亮度归一化（H2D 12-03 实案：基准夜间采 median 113 vs 白天帧 95 差 18——
  // 昼夜循环下基准每天过时，v159c 曝光漂移防线每天都会把闸卡成转人工死循环）。
  // 正解：特征差分前把 cur 特征按 median 比例归一到基准亮度（median 比例缩放，
  // 与 compareWithBaseline 的 brightnessShift 补偿同思想）——曝光差异被吸收，件出现
  // 造成的【相对结构变化】保留。缩放只作用于亮度敏感通道（bright/dark/median），
  // edge 是结构信号不缩放。缩放后中位差归零，防线只在【归一化后仍超限】的极端态
  // （灯控故障/相机异常）才触发转人工。
  const medianRatio = base.feats.median > 0 ? (base.feats.median / cur.median) : 1;
  const curNorm = medianRatio >= 0.7 && medianRatio <= 1.4
    ? {
        ...cur,
        bright: +(cur.bright * medianRatio).toFixed(2),
        dark: +(cur.dark * medianRatio).toFixed(2),
        median: +(cur.median * medianRatio).toFixed(0),
      }
    : cur; // 比例超 [0.7,1.4] = 不是简单亮度差（灯控/相机异常），不做归一化交给防线
  const dEdge = +(cur.edge - base.feats.edge).toFixed(2);
  // v170r（曼波 014 实案「热床被拿走去清理，系统却自动放行开打了」）：色域离散通道接入
  // 判定矩阵——chroma（|R-G|+|R-B| 带内均值）此前只提取不消费。实案回放：无热床帧
  // 92.7 vs 基准 51.5（dChroma +41.2/+80%，裸金属底座反光杂乱）；有件帧 58.1（+6.6/+13%）；
  // 空板正常帧 ±2 内。它是「板还在不在」的最强分离信号（件=同色系遮挡，板没了=整个
  // 板面色域换掉）。occupy 线 25 / empty 线 8（env 可调）：超 occupy 线=板面色域剧变
  // → 判「板面异常」非「有件」（文案区分，处置都是不放行）；empty 线内=色域一致。
  const dChroma = +(cur.chroma - base.feats.chroma).toFixed(1);
  const chromaOcc = Number(process.env.VISUAL_D_CHROMA_OCC || 25);
  const chromaEmp = Number(process.env.VISUAL_D_CHROMA_EMPTY || 8);
  // 亮暗拆独立通道（v133d 校准）：max(bright,dark) 会让「基准的暗背景」与「当前的亮件」
  // 互相抵消（合成图实证 dBlob +2.52 漏检 24% 白件）——分通道差分互不淹没
  // v159g（曼波令「曝光问题能不能通过迭代视觉方案解决，效果太差了」——H2D 12-03 实案链：
  // 全帧 bright/dark 占比特征被昼夜环境光改写 → v159f 弃用后只剩 edge 单通道，判定变弱）：
  // **块级自适应阈值**——把全帧「单一中位±45」换成板面 ROI 内 4x4 分块、每块独立中位
  // 算亮暗占比。局部光照差异（昼夜渐变/灯光偏侧/反光斑）被块级自适应吸收；件出现的块内
  // bright 骤增依然锐利。判定统计量从「占比差」换「超阈块计数」（|dBright|>10 或 |dDark|>10
  // 的块数，阈值 env 可调）——实验实证（H2D 三帧真机照）：有件 6 超阈块 vs 空板 2 块，可分。
  const blockDiff = await blockAnomalyDiff(base.feats, printerName, jpegPath, medianRatio);
  const dBright = +(curNorm.bright - base.feats.bright).toFixed(2);
  const dDark = +(curNorm.dark - base.feats.dark).toFixed(2);
  const dAnomaly = +Math.max(dBright, dDark).toFixed(2);
  const occEdge = Number(process.env.VISUAL_D_EDGE_OCC || 4);
  const occBlob = Number(process.env.VISUAL_D_BLOB_OCC || 6);
  const empEdge = Number(process.env.VISUAL_D_EDGE_EMPTY || 2.5);
  const empBlob = Number(process.env.VISUAL_D_BLOB_EMPTY || 3);
  // v159g 块级通道阈值：超阈块计数 ≥3 判有件信号；≤1 判空信号；2=灰（env 可调）
  const blockOcc = Number(process.env.VISUAL_BLOCK_OCC || 3);
  const blockEmp = Number(process.env.VISUAL_BLOCK_EMP || 1);
  let empty = null;
  // v159c 曝光态漂移防线（H2D 12-02 14:36 实案）：median 差超阈=两帧不同曝光态。
  // v159e 起防线对【归一化后】的 median 差判定——正常亮度差（昼夜/灯光微变）被
  // 归一化吸收后不触发；只有归一化无效（比例超界未缩放）或缩放后仍超限的极端态才转人工。
  // ⚠ lowBed 不受此防线影响（几何构图信号与亮度无关）。
  const dMedian = +(curNorm.median - base.feats.median).toFixed(1);
  const expShiftLimit = Number(process.env.VISUAL_EXP_SHIFT || 15);
  if (!lowBed && Math.abs(dMedian) > expShiftLimit) {
    const features = { cur, base: base.feats, dEdge, dBright, dDark, pixelDiff, dMedian, normalized: medianRatio !== 1 };
    _logFeatures(printerName, features, null);
    // v170 软复审：曝光漂移出口仍灰区语义——放宽窗灰区一样 fail-closed（与 _lowBedSoftRetry 护栏①对齐）
    if (wideBlock) {
      return { empty: null, features, cautious: false, lowBed, note: `软复审仍灰区（曝光态漂移未决：归一化后 median 差 ${dMedian} 超 ${expShiftLimit}）——小件不可判，转人工`, lowBed: true };
    }
    return {
      empty: null,
      features,
      cautious: false,
      lowBed,
      note: `曝光态漂移（基准中位 ${base.feats.median} vs 当前 ${cur.median}，归一化后差 ${dMedian} 仍超 ${expShiftLimit}）——非简单亮度差，特征差分不可信，转人工/重采`,
    };
  }
  // v159f（H2D 12-03 08:00 实案）：median 归一化对 bright/dark【比例特征】无效——
  // 它们是「超阈像素占比」，亮度≠对比度线性缩放；且 H2D 梯形带（42-98%H）混入背景，
  // 昼夜环境光直接改写 bright/dark（白天背景高光像素大量入带，归一化后仍 dBright+12）。
  // v159g 起全帧 bright/dark 判定权移交块级超阈块计数（blockDiff）；全帧值仅记录不再参与判定。
  // edge 通道保留全帧判定（结构信号，跨光照稳定）。
  const medianAligned = Math.abs(cur.median - base.feats.median) <= 8;
  const dEdgeEff = dEdge;
  const dBrightEff = medianAligned ? dBright : 0;
  const dDarkEff = medianAligned ? dDark : 0;
  // v133c 校准（合成图+真机双验证）：像素 diff 在板高度变化下全图错位爆炸（板低位→高位
  // 实测 23.7%），**拿掉触发权**——特征差分是唯一主判据（板还是那块板，特征统计稳定）。
  // v134 曼波令「视觉主动放行是主力，程序自己处理」：判空但像素大变（>8%）=板位漂移
  // 或盲区异物——降级为「保守放行」：empty=true 但标 cautious，调用方首拍后需要二连
  // 确认（自动轮询天然做二连），不做仅凭此帧的摘闸。日志保留。
  // v159g 判定矩阵（构图一致性门控版）：
  // v160 修正（X1C 实案迭代）：bright/dark 通道【保留但阈值自适应】——
  // 块间漂移（driftB/driftD，光照变化的幅度度量）按比例放大 occ/emp 阈值：
  // 光照稳定（漂移<3）=原阈值；光照变化大（漂移 20+）=阈值×(1+漂移/10)，
  // 件信号（幅度远超光照底噪）仍可命中，光照误报被吸收。
  // 块级 hotBlocks 计数不再直接参与 occupied（跨光照误报源头），仅作 cautious warn。
  const compositionStable = pixelDiff != null && pixelDiff <= 15;
  // v170r 交叉守卫（014 有件帧回放实锤）：构图不稳（pixelDiff>15%）+ 块级离群爆发
  // （hotBlocks ≥ 2×blockOcc）= 板面真实结构性变化（回放：两六角件帧 hotBlocks 12 vs
  // occ=3，2×线也远超；光照帧 hotBlocks 通常 ≤4 且 drift 同源可证）。v160 把块级从
  // occupy 拿掉是防「跨光照误报」——光照场景有 drift 证据且 hotBlocks 少；构图大变+
  // 离群爆发是另一种形态，restore 块级的 occupy 权（仅限本交叉场景，光照稳定路径不变）。
  const structuralBurst = !compositionStable && blockDiff.hotBlocks >= 2 * blockOcc;
  // v172a（C5P/H2D 残痕假阳性双实案 2026-12-09）：burst 命中且色域稳定（|dChroma|<
  // chromaEmp 空板线）=板面本体还在（014 板没了帧 dChroma +41 剧变 vs 残痕帧 +0.7）——
  // 构图大变+块级离群是【件取走后的反光重构图】（件占位反光消失+门眩光移动），不是
  // 板面本体变化。降级 cautious 判空走二连放行链（不放=闸卡死复现）；色域剧变仍按
  // 板面异常转人工（014 语义保留）。occupiedHit 的 structuralBurst 分支同步收窄。
  const chromaStable = Math.abs(dChroma) < chromaEmp;
  const structuralBurstReal = structuralBurst && !chromaStable; // 板没了/换板（014 语义）
  // v199 强暗块判据（2026-12-21 C5P R20261220-004 撞板未遂实案）：hot 块的 dB 残差 ≤ -15
  // = 该块板面高光被强遮挡/几何改变（白色哑光件压住金属板高光，或床板位移让块内容错位）。
  // 残痕重构的物理方向只会【变亮】（件占位反光重现）——全部可测空板帧强暗块实测为 0：
  // 本地 H2D/C5P 残痕+玻璃透光帧负块幅度最大仅 -2.9（H2D 残痕 6 负块全是 -1.4 量级的
  // dD 通道 hot 块），生产残痕帧负块 ≤2 个；004 生产配对实测强暗 7 块（dB -29.89~-17.98）。
  // 门槛=3：生产残痕最大负块数（2）+1，004 裕度 2.3 倍；env 可调。
  // ⚠ 方向【计数占比】不是判据（A1mini 橙件生产实测：负块 7/13 占多数但全是 -9 量级阴影环，
  // 件本体是强正块 dB +42~+90——亮色件走色域剧变通道 dChroma -19.7 兜底，与强暗块判据互补：
  // 强暗覆盖「白件/板位漂移」形态，色域覆盖「亮彩件」形态）。
  const strongNegLevel = Number(process.env.VISUAL_STRONG_NEG_LEVEL || -15);
  const strongNegMin = Number(process.env.VISUAL_STRONG_NEG_MIN || 3);
  const strongNeg = blockDiff.available
    ? blockDiff.blocks.filter((b) => b.hot && b.dB <= strongNegLevel).length : 0;
  const shadeBurst = structuralBurst && chromaStable && strongNeg >= strongNegMin; // v199：遮挡/位移形态
  const residueRecompose = structuralBurst && chromaStable && !shadeBurst; // 残痕重构图（v172a 语义，v199 收窄）
  const blockWarn = compositionStable && blockDiff.hotBlocks >= blockOcc; // 仅警示
  const adaptB = 1 + Math.min(2, Math.abs(blockDiff.driftB || 0) / 10);
  const adaptD = 1 + Math.min(2, Math.abs(blockDiff.driftD || 0) / 10);
  const occBlobEff = occBlob * (medianAligned ? 1 : 1) * adaptB;
  const empBlobEff = empBlob * (medianAligned ? 1 : 1) * adaptB;
  const dDarkBlobEff = occBlob * adaptD;
  const dDarkEmpEff = empBlob * adaptD;
  const occupiedHit = dEdgeEff >= occEdge || dBrightEff >= occBlobEff || dDarkEff >= dDarkBlobEff
    || Math.abs(dChroma) >= chromaOcc // v170r：色域剧变=板面本体变了（板没了/换板），结构性 occupy
    || structuralBurstReal // v170r+v172a：构图大变+离群爆发且色域剧变=板面本体变化（014 有件帧实锤）
    || shadeBurst; // v199：burst+色域稳定+强暗块≥3=板面被遮挡或板位漂移（004 撞板形态）——绝不判空放行

  // ===== v201 逐机板位定制差分（补充的有件证据，保守方向）=====
  // 动机（曼波 12-21「所有机子的定制板位是你应该做的」）：既有特征提取用**六机共用**的
  // 固定梯形带——但每台机的板在画面里的位置/倾角/占比都不同，带里混着机舱/背景/料架/
  // 玻璃门 → 特征量到的是环境不是板面。本通道把比较搬到**该机自己的板面窗口**里
  // （窗口来自该机板位档案，与基准照同帧同源），逐机阈值另标。
  // 方向纪律：只作为**有件证据**补充（拦住不放行 = 保守方向）；绝不用它放行。
  // ⚠ 阈值逐机标定（VISUAL_WINDOW_CALIB_<机名> 或档案 calib 段），未标定的机不启用。
  const windowVerdict = await windowOccupiedEvidence(printerName, jpegPath);
  if (windowVerdict.hit) {
    console.warn(`[视觉] ${printerName || '?'} 板位窗口通道判有件：${windowVerdict.note}`);
  }
  const occupiedByWindow = windowVerdict.hit;
  const occupiedHitFinal = occupiedHit || occupiedByWindow;
  const emptyOk = dEdgeEff <= empEdge && dBrightEff <= empBlobEff && dDarkEff <= dDarkEmpEff
    && Math.abs(dChroma) <= chromaEmp; // v170r：色域一致才算真空板侧
  let cautious = false;
  // v221（12-26 曼波「视觉模块还是坏的」复查实锤）：**否决标记**——「判空被某道防线明确
  // 封锁」与「判不出来（灰区）」必须可区分。此前否决只把 empty 打成 null，下游把否决帧
  // 当普通灰区：灰区/cautious 连判链 2 轮「特征稳定在空板侧」就摘闸（12-26 09:22 H2D
  // 空板实案：细网格否决命中 12 块 → 灰区 → 连判放行），防线形同虚设。带 veto 的帧
  // 调用方一律不放行（连判计数归零 + 升级叫人）。取值：'bed-gate' 板位不可比 / 'fine-object'
  // 细网格物体证据。
  let veto = null;

  // ===== v200 板位一致性闸（曼波 12-21「所有机子的定制板位是你应该做的」）=====
  // 板位是**每台机自己的属性**，且板会自己动（C5P 床板在画面左前方↔正下方之间位移过；
  // A1mini 床板翘起）。判定链此前用与板位无关的固定网格做块级差分 → 板一动就拿错格子比：
  // 48.68% 的像素差主要来自**板位移**而非件事件 → 残痕规则把位移误读成「件已取走」→
  // **白件在场被判空放行**（撞板级，闪铸C5P R20261219-004 实案）。
  // 本闸：当前帧板位 vs 该机板位档案 → 偏离超阈值 = **构图不可比**（板位未知）→
  //   **不得判空**。处置取「保守但不卡死」：转灰区（empty=null → 转人工），
  //   而非直接判有件（误报有件=真空板被判有件=单无限卡死）。
  // 板位档案缺失（未标定）时：不阻断判空，但**强制 cautious**（二连确认）且 note 点明
  // 「板位未标定，判空不可信」——既不放行无证据的判空，也不让未标定的机全部卡死。
  const bedGate = bedPosGate(printerName, curBedPos);

  if (occupiedHitFinal) {
    // v180 轮2（曼波令「继续修视觉模块，一投生产就坏」——H2D 2026-12-13 玻璃透光实案，
    // 回放矩阵轮1基线 FAIL 行）：环境重构型假有件降级——整帧系统性差异（回放逐行带
    // 分析：透光帧 vs 216h 老基准全帧 50-70% 均匀差异=曝光/环境整体重构，非局部透光区）
    // +色域稳定（|dChroma|<chromaEmp 板面本体色未变——真件实证色域剧变 P1S -10/A1mini
    // +10.6）+非结构性 burst（structuralBurstReal 已排除）→「有件」证据不可信，降级
    // **cautious 判空**（走二连确认链+每轮重验+残件闸，绝不直摘）。撞板守卫：低色差真件
    // 由二连期间的块级/色块复验+有件复验兜底；误降级的最坏结局=cautious 二连慢一拍，
    // 不是撞板（判定不对称原则：误判空需过二连，误有件卡闸）。
    // v201：窗口通道命中**不得**被本降级吞掉——它测的是该机自己板面窗口内的实体变化，
    // 与「整帧环境重构」互斥；被吞=004 撞板形态复活。
    // v216（12-24 H2D 白环打在件上 P0 实案）：降级**只在窗口通道已标定的机器上放行**——
    // 「无物体证据」必须来自一个真实存在且本轮真正跑过的检测器；未标定机上
    // occupiedByWindow 恒 false 是「没有检测器」，不是「检测到无物体」。白色/无色差
    // 物体（白环：色域稳定+无暗块+边缘钝+亮块聚集）与本降级的「整帧重构」特征完全
    // 同构——H2D 六条件全中判空→件上打件。未标定机的此类帧转 occupied（闸保持+
    // 滞留升级叫人）；恢复自动化=给该机标定窗口通道（VISUAL_WINDOW_CALIB_<机>）。
    const envReconstruct = windowVerdict.calibrated === true
      && Math.abs(dChroma) < chromaEmp
      && pixelDiff != null && pixelDiff > 30
      && !structuralBurstReal
      && !shadeBurst // v199：强暗块≥3=局部遮挡/位移证据，与「整帧系统性重构」解读互斥——004 撞板形态不得经此降级判空
      && !occupiedByWindow // v201：窗口通道命中=板面窗口内有实体变化，不得降级放行
      && dDarkEff < dDarkBlobEff; // 暗通道未独立超线（深色件 pixelDiff 大+色域可能稳定——暗件场景绝不降级）
    if (envReconstruct) {
      empty = true;
      cautious = true;
      console.warn(`[视觉] ${printerName || '?'} 环境重构型假有件降级：像素 ${pixelDiff}% 整帧重构（曝光/透光/光照）+色域稳定（dChroma ${dChroma}——板面本体在）——降级 cautious 判空走二连（真件由色域剧变通道兜底）`);
    } else {
      empty = false;
    }
  } else if (emptyOk) {
    empty = true;
    // v159b/v159g：两类场景必 cautious——①构图大变（pixelDiff>15%，块级已弃用，
    // edge 单通道可信度下降）②块级 warn（光照/反光的局部异常信号，人工二连把关）
    if (!compositionStable || blockWarn) {
      cautious = true;
      console.warn(`[视觉] ${printerName || '?'} 判空但${!compositionStable ? `构图大变（像素 ${pixelDiff}%）` : `块级 warn（${blockDiff.hotBlocks} 块超阈，光照/反光疑似）`}——cautious（二连确认要求）`);
    }
  } else {
    // v161a 灰区细分（C5P 12-06 实案 evt_101：R20261205-002 闸被灰区死循环挂 2h——
    // edge 稳定（-2.62~-2.75 板真空）而 dBright +4.84~+6.25（房灯/开门亮通道整体抬高），
    // stableEmpty 三项判据过不了 → 灰区转人工 → 人工链无人接 → 静默死等 TTL；
    // v159e 同族第三踩）。光照型灰区识别（实案 18 样本回放定阈值）：
    // **edge 在空板侧（结构信号无异物）+ dDark 不超（暗通道没动，实案 -0.49~+0.10）
    // + dBright 超限 + 块级中位漂移可证全局光照（driftB 或 driftD ≥3：实案 driftD
    // 5.78~8.35 稳定超线；driftB 仅 0.76~2.73 不稳——漂移可能在任一通道显影）**。
    // drift 语义=v160 漂移修正：件的信号是【离群块】，全部块同向漂移是【光照】——
    // 中位漂移大=光照底噪大，此时 dBright 全帧超限大概率是同源光照而非板面异物。
    // → 判空+cautious，走既有 cautious 二连放行链（自动轮询天然做二连），基准不自校准。
    // 真有件会被 occupiedHit（edge≥4 或块级离群或色域剧变 v170r）拦住，不会进本分支。
    const driftEvidence = Math.max(Math.abs(blockDiff.driftB || 0), Math.abs(blockDiff.driftD || 0)) >= Number(process.env.VISUAL_LIGHT_DRIFT || 3);
    const edgeCleanSide = dEdgeEff <= empEdge; // 空板侧（含负向=光照软化，v160f.1 口径）
    const darkCleanSide = dDarkEff <= empBlobEff;
    // v170r：色域剧变守卫——chroma 是板面本体信号，光照不会改变板面色域（回放：无板帧
    // +41 vs 光照灰区实案 ±6 内）。超线一律不降级，转人工。
    const chromaCleanSide = Math.abs(dChroma) <= chromaEmp;
    if (edgeCleanSide && darkCleanSide && chromaCleanSide && dBrightEff > empBlobEff && driftEvidence) {
      empty = true;
      cautious = true;
      console.warn(`[视觉] ${printerName || '?'} 光照型灰区降级判空：edge 空板侧（${dEdgeEff}）+ 亮通道抬升（+${dBrightEff}）与块级全局漂移同源（driftB ${blockDiff.driftB}/driftD ${blockDiff.driftD}）——判光照非异物，cautious 二连放行（基准不自校准）`);
    }
    // v172a 残痕重构图降级：burst 命中但色域稳定（板还在）+ edge/dark 空板侧——构图大变
    // 是件取走后的反光重构（残痕帧 pixelDiff 37%/hotBlocks 12 实锤：件占位反光消失+门眩光）。
    // 判空+cautious 二连（自动轮询天然做二连）；漂移证据不作硬性要求（关灯重构帧
    // driftD 15.23 有，纯眩光移动帧可能没有——edge/dark/chroma 三通道干净已足证无件）。
    // v199 收窄：shadeBurst（强暗块≥3）帧不走本分支——反光重构只会变亮，强暗=遮挡/位移
    // （004 撞板形态：床板位移被 v172a 误读成残痕放行）。强暗帧 occupiedHit 已先拦截，
    // 此处是语义闭环（residueRecompose 定义已排除 shadeBurst）。
    // v201：窗口通道命中 → 本降级**不适用**（004 撞板形态的原始路径就是这条：
    // 残痕规则把「床板位移导致的构图大变」误读成「件取走后的反光重构」→ 判空放行 →
    // 白件在场 → 下一单压在件上。窗口通道在**该机自己的板面窗口**里看到实体变化
    // （004 实测窗口 dEdge 3.72 vs 该机判空组最大 1.72），正是这条降级看不见的东西）。
    if (empty === null && residueRecompose && edgeCleanSide && darkCleanSide && !occupiedByWindow) {
      empty = true;
      cautious = true;
      console.warn(`[视觉] ${printerName || '?'} 残痕重构图降级判空：构图大变（像素 ${pixelDiff}%）+块级离群爆发（${blockDiff.hotBlocks} 块）但色域稳定（dChroma ${dChroma}——板面本体在）+edge/dark 空板侧——判件取走后反光重构非板面变化，cautious 二连放行（基准不自校准）`);
    }
  }
  // v200 板位闸生效：构图不可比（板位偏离档案/几何不可得）→ 判空被封锁。
  // 处置=转灰区（转人工）而非判有件——误判有件=真空板被判有件=单无限卡死；
  // 判有件信号与板位无关，不受此闸影响（闸只拦「放行」方向）。
  if (bedGate.blocksEmpty && empty === true) {
    console.warn(`[视觉] ${printerName || '?'} 板位闸封锁判空：${bedGate.note}`);
    empty = null;
    cautious = false;
    veto = 'bed-gate'; // v221：板位闸封锁的判空不得经连判链放行
  }
  // v218 细网格亮物体否决（曼波 P0 白环实案判定层根治）：判空/灰区结论先过 16×12
  // 细网格物体扫描——紧凑正亮簇（Δ≥30 聚 ≤35% 格面积）= 物体证据 → 判空封锁转人工。
  // 仅在结论为空/灰区时跑（occupiedHit 无需复扫）；基准文件缺失时跳过（V2 模式上游已 fail-closed）。
  if ((empty === true || empty === null) && !occupiedHitFinal) {
    try {
      const fine = await fineObjectScan(printerName, jpegPath);
      if (fine && fine.hit) {
        // v242-T3（热块板内/板缘判别器，v218b「板位移不可分辨恒转人工」的升级）：hot 外接框
        // 与板位档案窗口求交——交占比高=板上物体（维持 veto 转人工）；贴板缘/出板=板位移
        // 形态 → veto 换 plate-shift + lowBed:true 走既有升板复审链（v230/v231 语义：沿升板
        // 计划步进重判，板面出来按正常判定全守卫把关，仍不放行任何未过守卫的帧）。无档案
        // （plateOverlap=null）维持原 veto 行为。安全方向：重判不是放行——升板帧同样要过
        // 细网格/板位/diff-conflict 全部守卫
        const overlapTh = Number(process.env.VISUAL_FINE_OBJ_PLATE_OVERLAP || 0.6);
        const onPlate = fine.plateOverlap == null || fine.plateOverlap >= overlapTh;
        console.warn(`[视觉] ${printerName || '?'} 细网格亮物体否决判空：${fine.note}${onPlate ? '' : '——亮簇贴板缘/出板=板位移形态，转升板复审'}`);
        empty = null; // 转人工（保守——白环 P0 的判定层根治）
        cautious = false;
        veto = onPlate ? 'fine-object' : 'fine-object-plate-shift'; // v221：物体证据否决不得经连判链放行
        if (!onPlate) lowBed = true; // 位移形态走升板复审（v231 同款语义）
      }
    } catch (err) {
      console.warn(`[视觉] ${printerName || '?'} 细网格扫描异常（不阻塞判定链）: ${err.message}`);
    }
  }
  const features = { cur, curNorm, base: base.feats, dEdge, dBright, dDark, dChroma, pixelDiff, blockDiff, strongNeg, bedPos: curBedPos, bedGate: bedGate.reason, window: windowVerdict.hit ? { channel: windowVerdict.channel, value: windowVerdict.value, delta: windowVerdict.delta } : null }; // v199：强暗块计数随特征落样本（JSONL 可审计）；v201：窗口通道判定随特征落样本
  const dTxt = `边缘${dEdge >= 0 ? '+' : ''}${dEdge}/超阈块${blockDiff.hotBlocks}（亮${dBright >= 0 ? '+' : ''}${dBright}/暗${dDark >= 0 ? '+' : ''}${dDark} 旧通道仅记录）/色域${dChroma >= 0 ? '+' : ''}${dChroma}`;
  // v161a：光照型灰区降级标记随返回值——note/调用方轨迹/样本 label 都能区分「干净判空」与「光照降级判空」
  const lightGrayDowngraded = empty === true && cautious && !(emptyOk);
  // v171b 基准超龄提示（不卡闸——判定逻辑不变）：aged+干净判空（非 cautious）时 note 带
  // 超龄信息——确认/复查摘闸分支据此走候选→复核→commit 自动重采闭环（不接管判定）
  const agedTip = base.aged && empty === true && !cautious
    ? `；基准已超龄 ${Math.max(1, Math.round((Date.now() - base.mtime) / 86400000))} 天——候选基准复核通过后将自动重采`
    : '';
  const note = empty === true
    ? (lightGrayDowngraded
      ? `板空（光照型灰区降级：${dTxt}${pixelDiff != null ? `/像素 ${pixelDiff}%` : ''}——edge 空板侧+亮通道与全局漂移同源，判光照非异物）`
      : `板空（差分 ${dTxt}${pixelDiff != null ? `/像素 ${pixelDiff}%` : ''}——与空板基准一致${agedTip}）`)
    : empty === false
      ? `板面异常（差分 ${dTxt}${pixelDiff != null ? `/像素 ${pixelDiff}%` : ''}——${Math.abs(dChroma) >= chromaOcc ? `色域剧变±${chromaOcc}：板面本体变了（板被拿走/换板）` : shadeBurst ? `强暗块 ${strongNeg}（dB≤${strongNegLevel}）：板面高光被遮挡（件在场或板位漂移）——非反光重构，不放行（v199）` : '超出空板基准'}）`
      : `灰区（差分 ${dTxt}）——转人工`;
  const noteFinal = bedGate.note ? `${note}｜板位：${bedGate.note}` : note;
  // 样本积累（真拟合数据集：特征+差分+判定落 JSONL，人工复核 label 后可训练）
  _logFeatures(printerName, features, empty);
  // v170 软复审：放宽窗判空必须 cautious（露底边帧视野不全，绝不能当干净判空直摘）——
  // V2 差分路径与 legacy 主矩阵同规（护栏②在 _lowBedSoftRetry 侧校验）
  if (wideBlock && empty === true) cautious = true;
  const noteOut = veto ? `${noteFinal}｜否决：${veto}` : noteFinal;
  const vetoFields = veto ? { veto } : {};
  return { empty, features, note: noteOut, cautious, lowBed, lightGrayDowngraded, ...vetoFields }; // v158b：lowBed 补齐（升板协议判定链恢复）；v161a：光照降级标记；v221：否决标记随帧
}

/**
 * v159g 块级异常差分（板面 ROI 内 4x4 分块）：
 * 阈值参考 = 基准同块的中位（跨帧阈值）——块内中位自适应会「自噬」（大件占满块时
 * 块中位被件同化，件相对块中位不再是异常——12-03 回放实证），必须用基准同块中位
 * 作固定参考：cur 块内像素相对 base 块中位 ±45 的偏离计数，逐块差分。
 * 返回超阈块计数与明细（调试可见）。
 */
const _blockCache = new Map(); // printerName → {mtime, blocks}
async function blockAnomalyDiff(baseFeats, printerName, jpegPath, medianRatio = 1) {
  const Jimp = require('jimp');
  const GX = 4, GY = 4, ANOM = Number(process.env.VISUAL_BLOCK_ANOM || 10);
  const blockOf = async (file) => {
    const img = await Jimp.read(file);
    if (img.bitmap.width > 640) img.resize(640, Jimp.AUTO);
    const W = img.bitmap.width, H = img.bitmap.height, data = img.bitmap.data;
    const gray = new Float32Array(W * H);
    for (let i = 0, p = 0; p < W * H; i += 4, p++) gray[p] = (data[i] + data[i + 1] + data[i + 2]) / 3;
    const yTop = Math.floor(H * 0.42), yBot = Math.min(H - 2, Math.floor(H * 0.98));
    const bright = new Float32Array(GX * GY), dark = new Float32Array(GX * GY), medians = new Float32Array(GX * GY);
    const yRange = yBot - yTop;
    for (let gy = 0; gy < GY; gy++) {
      const y0 = yTop + Math.floor(yRange * gy / GY), y1 = yTop + Math.floor(yRange * (gy + 1) / GY);
      for (let gx = 0; gx < GX; gx++) {
        const x0 = Math.floor(W * (0.15 + 0.7 * gx / GX)), x1 = Math.floor(W * (0.15 + 0.7 * (gx + 1) / GX));
        const vals = [];
        for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) vals.push(gray[y * W + x]);
        vals.sort((a, b) => a - b);
        const med = vals[Math.floor(vals.length / 2)] || 0;
        medians[gy * GX + gx] = med;
        if (arguments[2] !== 'mediansOnly') {
          let b = 0, d = 0, n = 0;
          for (const g of vals) { if (g > med + 45) b++; if (g < med - 45) d++; n++; }
          bright[gy * GX + gx] = n ? (100 * b) / n : 0;
          dark[gy * GX + gx] = n ? (100 * d) / n : 0;
        }
      }
    }
    return { bright: Array.from(bright), dark: Array.from(dark), medians: Array.from(medians) };
  };
  // 基准照块特征（mtime 缓存——基准更新自动重算）；基准只取块中位作阈值参考
  const baseFile = baselinePath(printerName);
  let baseBlocks = null;
  if (printerName && fs.existsSync(baseFile)) {
    let mtime = 0;
    try { mtime = fs.statSync(baseFile).mtimeMs; } catch { mtime = 0; }
    const hit = _blockCache.get(printerName);
    if (hit && hit.mtime === mtime) baseBlocks = hit.blocks;
    else {
      try {
        const img = await Jimp.read(baseFile);
        if (img.bitmap.width > 640) img.resize(640, Jimp.AUTO);
        const W = img.bitmap.width, H = img.bitmap.height, data = img.bitmap.data;
        const gray = new Float32Array(W * H);
        for (let i = 0, p = 0; p < W * H; i += 4, p++) gray[p] = (data[i] + data[i + 1] + data[i + 2]) / 3;
        const yTop = Math.floor(H * 0.42), yBot = Math.min(H - 2, Math.floor(H * 0.98));
        const medians = new Float32Array(GX * GY);
        const yRange = yBot - yTop;
        for (let gy = 0; gy < GY; gy++) {
          const y0 = yTop + Math.floor(yRange * gy / GY), y1 = yTop + Math.floor(yRange * (gy + 1) / GY);
          for (let gx = 0; gx < GX; gx++) {
            const x0 = Math.floor(W * (0.15 + 0.7 * gx / GX)), x1 = Math.floor(W * (0.15 + 0.7 * (gx + 1) / GX));
            const vals = [];
            for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) vals.push(gray[y * W + x]);
            vals.sort((a, b) => a - b);
            medians[gy * GX + gx] = vals[Math.floor(vals.length / 2)] || 0;
          }
        }
        baseBlocks = { medians: Array.from(medians) };
        _blockCache.set(printerName, { mtime, blocks: baseBlocks });
      } catch { baseBlocks = null; }
    }
  }
  if (!baseBlocks) return { hotBlocks: 0, blocks: [], available: false };
  // 当前帧：按基准同块中位 ±45 计偏离占比（跨帧阈值，防自噬）
  const img = await Jimp.read(jpegPath);
  if (img.bitmap.width > 640) img.resize(640, Jimp.AUTO);
  const W = img.bitmap.width, H = img.bitmap.height, data = img.bitmap.data;
  const gray = new Float32Array(W * H);
  for (let i = 0, p = 0; p < W * H; i += 4, p++) gray[p] = (data[i] + data[i + 1] + data[i + 2]) / 3;
  const yTop = Math.floor(H * 0.42), yBot = Math.min(H - 2, Math.floor(H * 0.98));
  const yRange = yBot - yTop;
  const blocks = [];
  for (let gy = 0; gy < GY; gy++) {
    const y0 = yTop + Math.floor(yRange * gy / GY), y1 = yTop + Math.floor(yRange * (gy + 1) / GY);
    for (let gx = 0; gx < GX; gx++) {
      const i = gy * GX + gx;
      // 跨帧阈值参考 = base 同块中位 × 整帧亮度比（v159e 归一化思想下沉到块级：
      // 先吸收整帧亮度差，块级参考才可比；比例超界时 medianRatio=1 不缩放）
      const refMed = (baseBlocks.medians[i] || 0) * medianRatio;
      const x0 = Math.floor(W * (0.15 + 0.7 * gx / GX)), x1 = Math.floor(W * (0.15 + 0.7 * (gx + 1) / GX));
      let b = 0, d = 0, n = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const g = gray[y * W + x];
        if (g > refMed + 45) b++;
        else if (g < refMed - 45) d++;
        n++;
      }
      const dB = n ? +((100 * b) / n).toFixed(2) : 0;
      const dD = n ? +((100 * d) / n).toFixed(2) : 0;
      blocks.push({ i, dB, dD, hot: false });
    }
  }
  // v160 X1C 实案修正（曼波实拍：板空但 4 块 dDark +20~44 判有件）：**先去全局漂移**
  // ——光照变化让全部块同向暴涨（median 差仅 3 但低尾分布变化剧烈，median 门控失效），
  // 件的信号是【离群块】（只有件所在块暴涨）。修正：每块减去 16 块的中位漂移，
  // 残差才是异物信号；|残差| > ANOM 才计 hot。
  const dAll = blocks.map((b) => [b.dB, b.dD]);
  const medOf = (arr) => { const s = [...arr].sort((a, b) => a - b); return s[Math.floor(s.length / 2)] || 0; };
  const driftB = medOf(dAll.map((x) => x[0]));
  const driftD = medOf(dAll.map((x) => x[1]));
  let hotBlocks = 0;
  for (const b of blocks) {
    b.dB = +(b.dB - driftB).toFixed(2);
    b.dD = +(b.dD - driftD).toFixed(2);
    b.hot = Math.abs(b.dB) > ANOM || Math.abs(b.dD) > ANOM;
    if (b.hot) hotBlocks++;
  }
  return { hotBlocks, blocks, available: true, driftB: +driftB.toFixed(2), driftD: +driftD.toFixed(2) };
}

/** 特征样本落盘（v133 拟合数据集，JSONL per printer） */
function _logFeatures(printerName, features, empty) {  try {
    const dir = process.env.VISUAL_SAMPLES_DIR || path.join(process.env.PRINTER_SNAPSHOTS_DIR || 'C:/home/qianli/bambu-data/snapshots', '_samples');
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, `${printerName}.features.jsonl`), JSON.stringify({
      ts: new Date().toISOString(),
      ...features,
      verdict: empty === true ? 'empty' : empty === false ? 'occupied' : 'uncertain',
    }) + '\n');
  } catch { /* 不阻塞主流程 */ }
}

/**
 * v200 板位一致性闸（曼波 12-21「所有机子的定制板位是你应该做的」）
 *
 * 背景（三起事故的共同根）：判定链用**与板位无关的固定网格**在画面上做块级差分，
 * 而每台机的板在画面里的位置/倾角/占比都不同，且**板会自己动**（掉轨/翘起/重装）。
 * 闪铸C5P 12-03 基准照里床板在画面**左前方斜着**、12-19/12-20 实拍在**正下方平着**
 * → 48.68% 像素差主要来自**床板位移**而非件事件 → v172a 残痕规则把位移误读成
 * 「件已取走」→ **白件在场被判空放行**（撞板级）。
 *
 * 本闸的语义（保守方向单向）：
 *   - 有档案 + 板位可比 + 偏离在容差内 → 不干预判定；
 *   - 有档案 + 板位偏离超容差 → **判空被封锁**（构图不可比 = 比的东西不是那块板）；
 *   - 无档案 → 只在 note 点明「板位未标定」，**不改变判定**（档案缺失是基础设施状态，
 *     不是「板动了」的证据——一律封锁会让未标定的机全部卡死）。
 *
 * @param {string} printerName
 * @param {object|null} curBedPos 当前帧板位几何（features.bedPos）
 * @returns {{blocksEmpty:boolean, note:string, reason:string}}
 */
function bedPosGate(printerName, curBedPos) {
  const mod = require('./bedProfile');
  const profile = mod.readBedProfile(printerName);
  if (!profile) {
    return { blocksEmpty: false, reason: 'no-profile', note: '该机板位未标定（无 bed-profile.json）——判空结论缺板位佐证' };
  }
  if (!mod.gateEnabled(printerName)) {
    // 该机未开闸：容差未按该机实测 Z 行程标定前不开闸（板面几何随床身 Z 高度变，
    // 容差失准会把「床在高位」误判成「板位漂移」→ 判空全封锁 → 单卡死）
    return { blocksEmpty: false, reason: 'gate-off', note: '' };
  }
  if (!curBedPos) {
    // 板面定位失败 → 拿不到板位几何 → 不可比。本帧若判空会落「定位失败但判空」的
    // 自相矛盾态，封锁判空（判有件不受影响——有件信号与板位无关）。
    return { blocksEmpty: true, reason: 'no-bedpos', note: '板位几何不可得（板面定位失败）——构图不可比，判空被封锁' };
  }
  const cmp = mod.compareBedPosition(profile, curBedPos, printerName);
  if (!cmp.ok) {
    return { blocksEmpty: true, reason: cmp.reason, note: cmp.detail || `板位与档案不可比（${cmp.reason}）` };
  }
  return { blocksEmpty: false, reason: 'match', note: cmp.detail || '板位与档案一致' };
}

/**
 * v201 逐机板位定制差分——补充的有件证据（保守方向：只拦不放）
 *
 * 逐机阈值来源（优先级）：档案 calib 段 → env VISUAL_WINDOW_CALIB_<机名>（JSON）。
 * 未标定的机 → 本通道不启用（返回 hit:false），不改变既有判定。
 *
 * ⚠ 阈值必须按该机**判空样本的最大偏差**留足余量后再抬到「判有件样本的最小偏差」之上
 *   —— 2026-12-21 六机实测：这条通道只在 H2D/X1C/C5P 上可分（A5P 不可分：判空组
 *   最大偏差 4.01 已越过判有件组最小 0.31），A1mini/P1S 样本不足。
 */
/**
 * v218（12-24 白环压件 P0 判定层根治，曼波令「细网格物体检测」）：16×12 细网格
 * 亮物体扫描——4×4 粗网格把「白环正亮簇 + 环境负漂移」平均成零（实案 Δ+28~+82
 * 的板心亮簇被粗网格均值吸收 → 判空 → 件上打件）。本扫描在细网格上找
 * 「紧凑正亮簇」：Δ≥阈值 的块聚在 ≤35% 格面积的外接框里 = 物体证据。
 * 标定（12-24 白环帧 vs 12-02 真空板实算）：Δ≥+30 共 12 块，外接框 14.6% 格面积。
 * @returns {{hit:boolean, blocks:number, coverage:number, note:string}|null} null=基准文件缺失（不判定）
 */
async function fineObjectScan(printerName, jpegPath) {
  const file = baselinePath(printerName);
  let baseExists = false;
  try { baseExists = fs.existsSync(file); } catch { baseExists = false; }
  if (!baseExists) return null;
  const T = Number(process.env.VISUAL_FINE_OBJ_DELTA || 30); // 亮块 Δ 阈值
  const MIN_BLOCKS = Number(process.env.VISUAL_FINE_OBJ_MINBLOCKS || 6);
  const MAX_COVER = Number(process.env.VISUAL_FINE_OBJ_MAXCOVER || 0.35);
  const GXf = 16, GYf = 12;
  const img = await Jimp.read(jpegPath);
  if (img.bitmap.width > 640) img.resize(640, Jimp.AUTO);
  const base = await Jimp.read(file);
  if (base.bitmap.width > 640) base.resize(640, Jimp.AUTO);
  const grays = [img, base].map((im) => {
    const W = im.bitmap.width, H = im.bitmap.height, data = im.bitmap.data;
    const g = new Float32Array(W * H);
    for (let i = 0, p = 0; p < W * H; i += 4, p++) g[p] = (data[i] + data[i + 1] + data[i + 2]) / 3;
    return { W, H, g };
  });
  const [cur, ref] = grays;
  const yTop = Math.floor(cur.H * 0.42), yBot = Math.min(cur.H - 2, Math.floor(cur.H * 0.98));
  const yRange = yBot - yTop;
  const x0F = Math.floor(cur.W * 0.15), x1F = Math.floor(cur.W * 0.85);
  const xRange = x1F - x0F;
  const hot = [];
  for (let gy = 0; gy < GYf; gy++) {
    const cy0 = yTop + Math.floor(yRange * gy / GYf), cy1 = yTop + Math.floor(yRange * (gy + 1) / GYf);
    for (let gx = 0; gx < GXf; gx++) {
      const cx0 = x0F + Math.floor(xRange * gx / GXf), cx1 = x0F + Math.floor(xRange * (gx + 1) / GXf);
      // 同位基准块（两图同尺寸——resolve 阶段已统一 640 宽）
      const by0 = Math.floor(ref.H * 0.42) + Math.floor((ref.H * 0.56) * gy / GYf);
      const by1 = Math.floor(ref.H * 0.42) + Math.floor((ref.H * 0.56) * (gy + 1) / GYf);
      const bx0 = Math.floor(ref.W * 0.15) + Math.floor((ref.W * 0.7) * gx / GXf);
      const bx1 = Math.floor(ref.W * 0.15) + Math.floor((ref.W * 0.7) * (gx + 1) / GXf);
      let cs = 0, cn = 0, bs = 0, bn = 0;
      for (let y = cy0; y < cy1; y++) for (let x = cx0; x < cx1; x++) { cs += cur.g[y * cur.W + x]; cn++; }
      for (let y = by0; y < by1; y++) for (let x = bx0; x < bx1; x++) { bs += ref.g[y * ref.W + x]; bn++; }
      const delta = (cn && bn) ? (cs / cn - bs / bn) : 0;
      if (delta >= T) hot.push({ gx, gy });
    }
  }
  if (hot.length < MIN_BLOCKS) {
    return { hit: false, blocks: hot.length, coverage: 0, note: `细网格亮块 ${hot.length}/${MIN_BLOCKS}（阈值 Δ≥${T}）——无物体簇` };
  }
  const rows = hot.map((b) => b.gy);
  const cols = hot.map((b) => b.gx);
  const bbox = (Math.max(...rows) - Math.min(...rows) + 1) * (Math.max(...cols) - Math.min(...cols) + 1);
  const coverage = +(bbox / (GXf * GYf)).toFixed(2);
  const hit = coverage <= MAX_COVER;
  // v242-T3（热块板内/板缘判别器）：hot 外接框换算像素坐标，与板位档案窗口（bed-profile
  // bed 段 → normalizedWindow → pixelWindow，不依赖 calib——窗口几何所有建档机都有）求交：
  // plateOverlap=框∩板面积/框面积。高=物体在板上（维持 veto）；低=亮簇贴板缘/出板=板位移
  // 形态（消费端转 lowBed 升板复审，替代 v218b 恒转人工）。无档案/窗口退化 → null=维持现行为
  let bboxPx = null, plateOverlap = null;
  try {
    const gx0p = x0F + Math.floor(xRange * Math.min(...cols) / GXf);
    const gx1p = x0F + Math.ceil(xRange * (Math.max(...cols) + 1) / GXf);
    const gy0p = yTop + Math.floor(yRange * Math.min(...rows) / GYf);
    const gy1p = yTop + Math.ceil(yRange * (Math.max(...rows) + 1) / GYf);
    bboxPx = { x: gx0p, y: gy0p, w: gx1p - gx0p, h: gy1p - gy0p };
    const bp = require('./bedProfile').readBedProfile(printerName);
    const nwin = require('./visualWindow').normalizedWindow(bp);
    const win = nwin ? require('./visualWindow').pixelWindow(nwin, cur.W, cur.H) : null;
    if (win) {
      const ix = Math.max(bboxPx.x, win.x), iy = Math.max(bboxPx.y, win.y);
      const ix1 = Math.min(bboxPx.x + bboxPx.w, win.x + win.w), iy1 = Math.min(bboxPx.y + bboxPx.h, win.y + win.h);
      const inter = Math.max(0, ix1 - ix) * Math.max(0, iy1 - iy);
      plateOverlap = +(inter / Math.max(1, bboxPx.w * bboxPx.h)).toFixed(2);
    }
  } catch { /* 档案缺失/解码异常 → plateOverlap 保持 null，消费端走原 veto 行为 */ }
  return {
    hit,
    blocks: hot.length,
    coverage,
    plateOverlap,
    note: `细网格亮簇 ${hot.length} 块（Δ≥${T}，外接框覆盖 ${(coverage * 100).toFixed(0)}%${plateOverlap != null ? `，板内占比 ${(plateOverlap * 100).toFixed(0)}%` : ''}）${hit ? '——紧凑亮簇=物体证据' : '（弥散=光照形态，不判物体）'}`,
  };
}

async function windowOccupiedEvidence(printerName, jpegPath) {
  // v216：calibrated 随判定暴露——「窗口通道有没有标定」本身是判定语义的一部分：
  // 未标定的机器上 occupiedByWindow 恒 false（检测器不存在≠没检测到物体），
  // envReconstruct 等依赖「无物体证据」的降级在未标定机上不得放行（12-24 H2D 白环
  // 打在件上 P0 实案：白环无色差/无暗块/边缘钝，envReconstruct 六条件全中判空——
  // 若有窗口检测器就能拦；C5P 标定过所以同形态被拦）。
  const none = { hit: false, channel: null, value: 0, note: '', calibrated: false };
  if (!printerName || !hasBaseline(printerName)) return none;
  let calib = null;
  try {
    const bp = require('./bedProfile');
    const profile = bp.readBedProfile(printerName);
    if (profile && profile.calib) calib = profile.calib;
    const envKey = 'VISUAL_WINDOW_CALIB_' + String(printerName).toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (process.env[envKey]) {
      try { calib = { ...(calib || {}), ...JSON.parse(process.env[envKey]) }; } catch { /* 解析失败用档案 */ }
    }
  } catch { return none; }
  if (!calib || !(calib.occDark || calib.occEdge || calib.occChroma)) return none;
  const calibrated = true;
  try {
    const vw = require('./visualWindow');
    const bp = require('./bedProfile');
    const profile = bp.readBedProfile(printerName);
    if (!profile) return none;
    const nwin = vw.normalizedWindow(profile);
    if (!nwin) return none;
    const baseFeats = await windowBaseFeatures(printerName, nwin);
    if (!baseFeats) return none;
    const cur = await decodeGray(jpegPath);
    if (!cur) return none;
    const win = vw.pixelWindow(nwin, cur.W, cur.H);
    if (!win) return none;
    const curFeats = vw.featuresInWindow(cur, win);
    const delta = vw.windowDelta(baseFeats, curFeats);
    if (!delta) return none;
    const j = vw.judgeWindowOccupied(delta, calib);
    return {
      hit: j.hit,
      channel: j.channel,
      value: j.value,
      delta,
      calibrated: true,
      note: j.hit
        ? `窗口 ${j.channel} 偏差 ${j.value} ≥ 阈值 ${calib[`occ${j.channel.charAt(0).toUpperCase()}${j.channel.slice(1)}`]}（该机板面窗口内）`
        : '',
    };
  } catch (err) {
    console.warn(`[视觉] ${printerName} 板位窗口通道异常：${err.message}`);
    return none;
  }
}

/** 基准照窗口特征（mtime 缓存——基准更新自动重算） */
const _winFeatCache = new Map(); // printerName → {mtime, feats}
async function windowBaseFeatures(printerName, nwin) {
  const file = baselinePath(printerName);
  let mtime = 0;
  try { mtime = fs.statSync(file).mtimeMs; } catch { return null; }
  const hit = _winFeatCache.get(printerName);
  if (hit && hit.mtime === mtime) return hit.feats;
  const img = await decodeGray(file);
  if (!img) return null;
  const vw = require('./visualWindow');
  const win = vw.pixelWindow(nwin, img.W, img.H);
  if (!win) return null;
  const feats = vw.featuresInWindow(img, win);
  _winFeatCache.set(printerName, { mtime, feats });
  return feats;
}

/** 解码 JPEG → 灰度图 + 像素数据（窗口特征提取用） */
async function decodeGray(jpegPath) {
  try {
    const img = await Jimp.read(jpegPath);
    if (img.bitmap.width > 640) img.resize(640, Jimp.AUTO);
    const W = img.bitmap.width, H = img.bitmap.height, data = img.bitmap.data;
    const g = new Float32Array(W * H);
    for (let i = 0, p = 0; p < W * H; i += 4, p++) g[p] = (data[i] + data[i + 1] + data[i + 2]) / 3;
    return { g, W, H, data };
  } catch { return null; }
}

// v240（2027-01-01 曼波「管理系统 ui 继续设计和迭代」）：最近一次板面判定留痕（进程内存态，服务重启即清）。
// 01-01 X1C 被细网格误拦 7.5h 的根因（基准拍摄协议 vs 验收协议不一致）此前只能 SSH 翻日志看帧才知道；
// 观察台「🔬 视觉诊断」面板经 getLastVerdict 直接读：判定时间/结论/帧/否决说明或错误。
// 只包导出口 analyzeBedPlate（判定链与路由都走它），内部直调 analyzeBedPlateV2 的既有路径不受影响。
const LAST_VERDICT = new Map(); // printerName → { at, frame, empty?, note?, error? }
function withLastVerdict(fn) {
  return async function (printerName, jpegPath, ...rest) {
    const frame = String(jpegPath || '');
    try {
      const verdict = await fn.call(this, printerName, jpegPath, ...rest);
      LAST_VERDICT.set(String(printerName), { at: Date.now(), frame, empty: verdict ? verdict.empty : null, note: String((verdict && verdict.note) || ''), detail: pickVerdictDetail(verdict) });
      return verdict;
    } catch (err) {
      LAST_VERDICT.set(String(printerName), { at: Date.now(), frame, error: String((err && err.message) || err) });
      throw err;
    }
  };
}
/** 判定结果里适合面板直读的原始字段（只取标量，不带块矩阵/大对象） */
function pickVerdictDetail(verdict) {
  const out = {};
  if (!verdict || typeof verdict !== 'object') return out;
  for (const k of ['cautious', 'lowBed', 'veto', 'reason', 'verdict', 'by', 'diffPct', 'pixelDiff', 'planDesc', 'softVerdict']) {
    const v = verdict[k];
    if (v !== undefined && (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' || v === null)) out[k] = v;
  }
  return out;
}
function getLastVerdict(printerName) {
  const v = LAST_VERDICT.get(String(printerName));
  return v ? Object.assign({ sinceMin: Math.max(0, Math.round((Date.now() - v.at) / 60000)) }, v) : null;
}

module.exports = {
  compareWithBaseline, analyzeBedPlate: withLastVerdict(analyzeBedPlateV2), extractFeatures, baselineFeatures,
  saveBaseline, readBaseline, hasBaseline, baselinePath, BASELINE_SUFFIX,
  bedPosGate, locatePlateRegion, windowOccupiedEvidence, fineObjectScan,
  // v221：基准拍摄协议（provenance）
  baselineProvenancePath, readBaselineProvenance, writeBaselineProvenance, liftPlanKey, baselineProvenanceStale,
  // v240：最近一次判定留痕（观察台视觉诊断面板读口）
  getLastVerdict,
  /** v200：取某帧的板位几何（板位档案采集/标定用） */
  async bedGeometry(jpegPath, opts = null) {
    try {
      const loc = await locatePlateRegion(jpegPath, Boolean(opts && opts.wideBlock));
      return loc ? loc.bedPos : null;
    } catch { return null; }
  },
};
// v159b：内部函数导出（单测锚用——CommonJS 内部直调不吃 module.exports 换桩，
// cautious 双向判据的单元回放走 _internals.cautionCheck）
module.exports._internals = {
  cautionCheck: (pixelDiff, dEdge) => pixelDiff != null && pixelDiff > 15 && Math.abs(dEdge) > 1.5,
  // v159c：曝光态漂移判据（median 差超限=两帧不同曝光态，特征差分不可信）
  expShiftCheck: (curMedian, baseMedian, limit = Number(process.env.VISUAL_EXP_SHIFT || 15)) => Math.abs(curMedian - baseMedian) > limit,
  // v199：强暗块判据纯函数（单测边界用例直调——blocks 为 blockDiff.blocks 同构数组）
  shadeBurstCheck: (blocks, opts = null) => {
    const strongNegLevel = Number((opts && opts.level) ?? process.env.VISUAL_STRONG_NEG_LEVEL ?? -15);
    const strongNegMin = Number((opts && opts.min) ?? process.env.VISUAL_STRONG_NEG_MIN ?? 3);
    const burst = opts ? opts.burst !== false : true;
    const chromaStable = opts ? opts.chromaStable !== false : true;
    const strongNeg = (blocks || []).filter((b) => b && b.hot && b.dB <= strongNegLevel).length;
    return { strongNeg, shadeBurst: burst && chromaStable && strongNeg >= strongNegMin };
  },
};
