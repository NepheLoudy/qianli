/**
 * v201 逐机板位定制差分（per-machine windowed feature diff）
 *
 * 为什么要做（曼波 12-21「所有机子的定制板位是你应该做的」）：
 *   判定链的特征提取用**六机共用**的固定梯形带（画面 42%-98% 高 × x 15%-85%）——
 *   但每台机的板在画面里的位置/倾角/占比都不同（H2D 板位低且靠底、C5P 板在左下、
 *   X1C 满幅、A1mini 板翘起）。梯形带对谁都不准：带里混着机舱/背景/料架/玻璃门，
 *   特征量到的是**环境**不是板面 → 判空判有件都在赌环境。
 *
 * 本模块的做法（不是「检测板位漂移」，而是「让比较发生在该机自己的板面上」）：
 *   ①**窗口**：该机板位档案里的板面矩形（块网格 → 归一化帧坐标，分辨率无关）。
 *      基准照与当前帧用**同一窗口** → 比的是同一块物理板面区域。
 *   ②**窗口内特征**：edge/bright/dark/texture/chroma，口径与既有 extractFeatures 一致
 *      （阈值 120 梯度、±45 亮度、色域 |R-G|+|R-B|）→ 可与既有特征直接对照。
 *   ③**逐机阈值**：每台机各一组（存进档案的 calib 段）——因为六机的板面材质/反光/
 *      底色完全不同，全局阈值必然对某些机失准。
 *   ④**方向**：只作为**补充的有件证据**（判有件方向 = 保守方向：拦住不放行）。
 *      绝不用它来放行——放行方向的错误 = 撞板。
 *
 * 为什么「板位漂移检测」那条路被否决（2026-12-21 实测，见记忆
 * bed-position-bbox-fingerprint-not-viable）：同机合法漂移 ≥ 事故漂移
 * （H2D 4.0块/1.89、A1mini 3.0块/3.00、C5P 判空帧最大 3.5块/2.75；C5P 事故形态
 * = 4 块垂直错位）→ 单一阈值闸必然误伤正常帧（正常判空被全封锁 → 单卡死）。
 * 真因：板面区域检测本身内容依赖（件在板上→那块不均匀→bbox 缩小）。
 * 本模块绕开这一点：窗口是**固定的像素矩形**，不随「板上有什么」变。
 */

const fs = require('fs');
const path = require('path');

/** 板位档案 → 归一化窗口（帧宽高比例，0-1；分辨率无关） */
function normalizedWindow(profile) {
  if (!profile || !profile.bed) return null;
  const b = profile.bed;
  if (!b.cols || !b.rows) return null;
  const half = 0.5; // 半块边距（与 locatePlateRegion 的 ROI 口径一致）
  const x0 = Math.max(0, (b.minC - half) / b.cols);
  const x1 = Math.min(1, (b.maxC + 1 + half) / b.cols);
  const y0 = Math.max(0, (b.minR - half) / b.rows);
  const y1 = Math.min(1, (b.maxR + 1 + half) / b.rows);
  if (x1 - x0 < 0.05 || y1 - y0 < 0.05) return null;
  return { x0, x1, y0, y1 };
}

/** 归一化窗口 → 像素矩形（按图像实际尺寸换算） */
function pixelWindow(nwin, imgW, imgH) {
  if (!nwin) return null;
  const x = Math.max(0, Math.floor(nwin.x0 * imgW));
  const y = Math.max(0, Math.floor(nwin.y0 * imgH));
  const x1 = Math.min(imgW - 1, Math.floor(nwin.x1 * imgW));
  const y1 = Math.min(imgH - 1, Math.floor(nwin.y1 * imgH));
  const w = x1 - x, h = y1 - y;
  if (w < 16 || h < 16) return null;
  return { x, y, w, h };
}

/**
 * 窗口内特征提取（口径对齐 extractFeatures：Sobel 120 梯度 / ±45 亮度 / 16×16 块 std /
 * 色域 |R-G|+|R-B|）——返回与 extractFeatures 同形状的特征向量。
 * @param {{g:Float32Array,W:number,H:number,data:Buffer}} img 已解码的灰度图
 * @param {{x:number,y:number,w:number,h:number}} win 像素窗口
 */
function featuresInWindow(img, win) {
  const { g, W, H, data } = img;
  const x0 = Math.max(1, win.x), x1 = Math.min(W - 2, win.x + win.w);
  const y0 = Math.max(1, win.y), y1 = Math.min(H - 2, win.y + win.h);
  if (x1 <= x0 || y1 <= y0) return null;
  const vals = [];
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) vals.push(g[y * W + x]);
  }
  if (!vals.length) return null;
  vals.sort((a, b) => a - b);
  const med = vals[Math.floor(vals.length / 2)] || 0;
  let edge = 0, bright = 0, dark = 0, chroma = 0, n = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const p = y * W + x;
      const gx = -g[p - W - 1] - 2 * g[p - 1] - g[p + W - 1]
        + g[p - W + 1] + 2 * g[p + 1] + g[p + W + 1];
      const gy = -g[p - W - 1] - 2 * g[p - W] - g[p - W + 1]
        + g[p + W - 1] + 2 * g[p + W] + g[p + W + 1];
      if (Math.sqrt(gx * gx + gy * gy) > 120) edge++;
      if (g[p] > med + 45) bright++;
      if (g[p] < med - 45) dark++;
      const i4 = p * 4;
      chroma += Math.abs(data[i4] - data[i4 + 1]) + Math.abs(data[i4] - data[i4 + 2]);
      n++;
    }
  }
  let stdSum = 0, bn = 0;
  const T = 16;
  for (let by = y0; by + T <= y1; by += T) {
    for (let bx = x0; bx + T <= x1; bx += T) {
      let s = 0, s2 = 0, m = 0;
      for (let y = by; y < by + T; y++) {
        for (let x = bx; x < bx + T; x++) { const v = g[y * W + x]; s += v; s2 += v * v; m++; }
      }
      const mean = s / m;
      stdSum += Math.sqrt(Math.max(0, s2 / m - mean * mean)); bn++;
    }
  }
  return {
    edge: +((100 * edge) / n).toFixed(2),
    bright: +((100 * bright) / n).toFixed(2),
    dark: +((100 * dark) / n).toFixed(2),
    texture: +(stdSum / (bn || 1)).toFixed(1),
    chroma: +(chroma / n).toFixed(1),
    median: +med.toFixed(0),
  };
}

/** 窗口差分 → 各通道绝对差 */
function windowDelta(baseFeats, curFeats) {
  if (!baseFeats || !curFeats) return null;
  return {
    dEdge: +(curFeats.edge - baseFeats.edge).toFixed(2),
    dBright: +(curFeats.bright - baseFeats.bright).toFixed(2),
    dDark: +(curFeats.dark - baseFeats.dark).toFixed(2),
    dTexture: +(curFeats.texture - baseFeats.texture).toFixed(1),
    dChroma: +(curFeats.chroma - baseFeats.chroma).toFixed(1),
  };
}

/**
 * 逐机阈值命中判定（保守方向：只回答「像不像有件」，不回答「像不像空板」）
 * @param {object} delta windowDelta 结果
 * @param {object} calib 该机标定 {occDark,occEdge,occChroma,occBright?}（绝对值阈值）
 * @returns {{hit:boolean, channel:string|null, value:number}}
 */
function judgeWindowOccupied(delta, calib) {
  if (!delta || !calib) return { hit: false, channel: null, value: 0 };
  const checks = [
    ['dark', Math.abs(delta.dDark), calib.occDark],
    ['edge', Math.abs(delta.dEdge), calib.occEdge],
    ['chroma', Math.abs(delta.dChroma), calib.occChroma],
  ];
  for (const [name, val, thr] of checks) {
    if (thr != null && Number.isFinite(thr) && val >= thr) return { hit: true, channel: name, value: val };
  }
  return { hit: false, channel: null, value: 0 };
}

module.exports = {
  normalizedWindow, pixelWindow, featuresInWindow, windowDelta, judgeWindowOccupied,
};
