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
  if (diffPct >= occupiedMin) {
    return { empty: false, diffPct, brightnessShift: +brightnessShift.toFixed(1), note: `差异 ${diffPct}% ≥ 有件阈值 ${occupiedMin}%（板面被占据）` };
  }
  return { empty: null, diffPct, brightnessShift: +brightnessShift.toFixed(1), note: `差异 ${diffPct}% 处于灰区（${emptyMax}~${occupiedMin}%）——照明剧变或部分遮挡，转人工判定` };
}

module.exports = { compareWithBaseline, saveBaseline, readBaseline, hasBaseline, baselinePath, BASELINE_SUFFIX };
