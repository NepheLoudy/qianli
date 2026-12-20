/**
 * v200 各机板位档案（bed profile）——曼波 12-21 裁决「所有机子的定制板位是你应该做的」
 *
 * 为什么需要（2026-12-19~21 三起事故的共同根）：
 *   判定链用**与板位无关的固定网格**在画面上做块级差分，但每台机的板在画面里的位置/倾角/
 *   占比都不同，且**板会自己动**：
 *   - 闪铸C5P：12-03 采的空板基准照里床板在画面**左前方斜着**，12-19/12-20 实拍在**正下方平着**
 *     → 48.68% 的像素差主要来自**床板位移**而非件事件 → v172a 残痕规则（构图大变+块级离群
 *     爆发+色域稳定 → 判「件已取走」）把位移误读成件事件 → **白件在场被判空放行**（撞板级）。
 *   - A1mini：床板**翘起**（右侧抬起，板面大部分在画面外）→ lowBed=true → 判定困难。
 *   - 六机基准照**全部超龄 12~21 天**，而超龄只写 note 不拦放行（v171b「aged 不是缺失」）。
 *   - 生产实测「同机同基准、不同帧判定相反」：C5P（true/true/false）、P1S（false/false/true）。
 *
 * 本模块的契约：
 *   ①**板位档案** = 每台机「空板基准」时板面在画面里的几何（32×32 块网格下的板面连通区
 *     包围盒 + 占比 + 块数）——落盘在快照目录旁 `bed-profile.json`（机器可读、可随基准重采
 *     一起更新；**不是 env**：env 放不下多参数几何、且改 env 要重启）。
 *   ②**板位一致性判据**：当前帧的板位几何 vs 档案 → 偏离超阈值 → **不得判空**（构图不可比
 *     = 板位未知 → 保守：转人工/判有件，绝不判空放行）。
 *   ③**档案缺失时**：不默认「板位没变」就放行判空，但也不能一律判有件（那会让未标定的机
 *     全部卡死）。取中间：档案缺失 → **只 note 点明「板位未标定，判空缺板位佐证」，
 *     不改变判定**（与既有 cautious 链一致，不新增卡死面）。
 *
 *   ⚠ 2026-12-21 实测修正（见记忆 bed-position-bbox-fingerprint-not-viable）：
 *     「档案缺失 → 强制 cautious」这条**已撤销**，原因见下。
 *
 * 2026-12-21 实测对「bbox 指纹判漂移」的否决（决定了本模块的形态）：
 *   六机各 8~60 帧实测，**同机合法漂移 ≥ 事故漂移**：H2D 中心 4.0 块/尺寸比 1.89、
 *   A1mini 3.0 块/3.00、C5P 判空帧 49 张最大 3.5 块/2.75；而 C5P 事故形态（老基准
 *   12-03 vs 实拍 12-20）= 4 块垂直错位——落在合法包络里 → 单一阈值闸必然误伤正常帧
 *   （把正常判空全封锁 → 单卡死）。真因不是阈值没调好，而是**板面区域检测本身内容依赖**：
 *   件在板上→那块不均匀→不属于板面区→bbox 缩小；板翘起→可见板面变少→bbox 缩小。
 *   指纹随「板上有什么」变，不随「板在哪」变。
 *   → 因此：闸**默认关**（VISUAL_BEDPOS_GATE_<机名>=1 才开），且开闸条件是
 *     「该机实测合法漂移 < 阈值 < 事故漂移」——逐机阈值必须落在实测包络的空隙里。
 *
 * 几何量的选择与定标依据：
 *   - 板面定位（`visualEvidence.js` 的 `locatePlateRegion` 路径）本来就在 32×32 块网格上算
 *     连通区包围盒（minR/maxR/minC/maxC + size）→ **同一套坐标，无需新算法**。
 *   - 判据用**归一化包围盒**（除以块网格宽高）与**占比**：与分辨率/机位无关。
 *   - 默认阈值（中心偏移 ≤ 2 块 + 尺寸比 ≤ 1.35）只是**占位**——实测证明它既漏事故形态、
 *     也压不住合法漂移（见上）。真正生效的阈值必须逐机标定（VISUAL_BEDPOS_TOL_BLOCKS_<机名>
 *     / VISUAL_BEDPOS_TOL_SIZE_<机名>），且只在合法包络与事故漂移之间有空隙时才开闸。
 */

const fs = require('fs');
const path = require('path');

const PROFILE_SUFFIX = 'bed-profile';
const PROFILE_VERSION = 'v1';

// 板位一致性阈值（env 可调；逐机可覆盖——板位是每台机自己的属性）
const CENTER_TOL_BLOCKS = Number(process.env.VISUAL_BEDPOS_TOL_BLOCKS || 2);   // 包围盒中心偏移容差（块）
const SIZE_TOL_RATIO = Number(process.env.VISUAL_BEDPOS_TOL_SIZE || 1.35);     // 宽/高比容差

/** 逐机覆盖键（机名大写去非字母数字——「闪铸A5P」→A5P，与既有 VISUAL_LOWBED_ROI_* 同约定） */
function _printerEnvKey(printerName, suffix) {
  const k = String(printerName || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return k ? `${suffix}_${k}` : suffix;
}

/** 某机当前生效的容差（逐机 env 覆盖优先） */
function tolerancesFor(printerName) {
  const center = Number(process.env[_printerEnvKey(printerName, 'VISUAL_BEDPOS_TOL_BLOCKS')]
    || CENTER_TOL_BLOCKS);
  const size = Number(process.env[_printerEnvKey(printerName, 'VISUAL_BEDPOS_TOL_SIZE')]
    || SIZE_TOL_RATIO);
  return { center, size };
}

/**
 * 该机的板位闸是否启用（逐机开关，默认**关**）
 *
 * 为什么默认关：板面几何在画面里的位置**随床身 Z 高度变**（相机固定在机舱，抬板=板面
 * 变大/上移）——容差必须按该机实测的 Z 行程分布标定，否则会把「床在高位」误判成
 * 「板位漂移」→ 判空全被封锁 → 单永远卡闸。标定流程：采集该机多帧（含不同 Z 高度）
 * 的板位分布 → 定容差 → 显式开闸（VISUAL_BEDPOS_GATE_<机名>=1）。
 */
function gateEnabled(printerName) {
  const key = _printerEnvKey(printerName, 'VISUAL_BEDPOS_GATE');
  const v = process.env[key];
  if (v === undefined || v === null || v === '') return false;
  return v === '1' || v === 'true' || v === true;
}

/** 板位档案路径（与基准照同目录） */
function bedProfilePath(printerName) {
  return path.join(
    process.env.PRINTER_SNAPSHOTS_DIR || 'C:/home/qianli/bambu-data/snapshots',
    String(printerName || '').trim(),
    `${PROFILE_SUFFIX}.json`,
  );
}

function hasBedProfile(printerName) {
  try { return fs.existsSync(bedProfilePath(printerName)); } catch { return false; }
}

function readBedProfile(printerName) {
  try {
    const raw = JSON.parse(fs.readFileSync(bedProfilePath(printerName), 'utf8'));
    if (!raw || raw.version !== PROFILE_VERSION || !raw.bed) return null;
    return raw;
  } catch { return null; }
}

/**
 * 写板位档案（采集空板基准时同步写——「基准照 + 板位档案」必须同源同帧）
 * @param {string} printerName
 * @param {object} bed 板面几何 {cols,rows,minR,maxR,minC,maxC,blocks,size}（块网格坐标）
 * @param {object} [extra] 附加段（source/note/calib…）——calib 段 = 该机窗口通道阈值
 */
function writeBedProfile(printerName, bed, extra = {}) {
  if (!printerName || !bed || !bed.cols || !bed.rows) return null;
  const profile = {
    version: PROFILE_VERSION,
    savedAt: new Date().toISOString(),
    printer: String(printerName).trim(),
    bed: {
      cols: bed.cols, rows: bed.rows,
      minR: bed.minR, maxR: bed.maxR, minC: bed.minC, maxC: bed.maxC,
      blocks: bed.blocks != null ? bed.blocks : (bed.maxR - bed.minR + 1) * (bed.maxC - bed.minC + 1),
      size: bed.size != null ? bed.size : 0,
      // 归一化中心与尺寸（与分辨率/网格块数无关，便于跨帧比较）
      cx: +(((bed.minC + bed.maxC) / 2) / bed.cols).toFixed(4),
      cy: +(((bed.minR + bed.maxR) / 2) / bed.rows).toFixed(4),
      w: +((bed.maxC - bed.minC + 1) / bed.cols).toFixed(4),
      h: +((bed.maxR - bed.minR + 1) / bed.rows).toFixed(4),
    },
    ...extra,
  };
  // calib 段 = v201 窗口通道的逐机阈值（未标定则无此段 → 该机窗口通道不启用）
  if (profile.calib && typeof profile.calib === 'object') {
    const c = profile.calib;
    profile.calib = {
      occDark: c.occDark != null ? Number(c.occDark) : undefined,
      occEdge: c.occEdge != null ? Number(c.occEdge) : undefined,
      occChroma: c.occChroma != null ? Number(c.occChroma) : undefined,
      note: c.note || '',
    };
    // undefined 字段在 JSON 里会消失——正好（未标定的通道不启用）
  }
  const file = bedProfilePath(printerName);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(profile, null, 2));
    return profile;
  } catch { return null; }
}

/**
 * 板位一致性比对：当前帧板位几何 vs 档案
 * @param {object} profile 档案（readBedProfile 读出）
 * @param {object} bed 当前帧板位几何 {cols,rows,minR,maxR,minC,maxC,blocks,size}
 * @param {string} [printerName] 逐机容差覆盖
 * @returns {{ok:boolean, reason:string, drift:number|null, profile:object|null}}
 *   ok=false → 板位不可比（不得据此判空放行）
 */
function compareBedPosition(profile, bed, printerName = null) {
  if (!profile || !profile.bed || !bed || !bed.cols || !bed.rows) {
    return { ok: false, reason: 'no-profile', drift: null, profile: profile || null };
  }
  const pb = profile.bed;
  // 网格尺寸不同（分辨率/裁切变了）→ 板位不可比
  if (pb.cols !== bed.cols || pb.rows !== bed.rows) {
    return { ok: false, reason: 'grid-mismatch', drift: null, profile };
  }
  const tol = tolerancesFor(printerName);
  const cx = (bed.minC + bed.maxC) / 2 / bed.cols;
  const cy = (bed.minR + bed.maxR) / 2 / bed.rows;
  const w = (bed.maxC - bed.minC + 1) / bed.cols;
  const h = (bed.maxR - bed.minR + 1) / bed.rows;
  // 中心偏移（块数单位）：x/y 各按块数算，再取较大者
  const dxBlocks = Math.abs(cx - pb.cx) * bed.cols;
  const dyBlocks = Math.abs(cy - pb.cy) * bed.rows;
  const centerDrift = Math.max(dxBlocks, dyBlocks);
  // 尺寸比：宽高各自比，取较大者
  const sizeRatio = Math.max(
    pb.w > 0 ? w / pb.w : 1,
    pb.w > 0 ? pb.w / w : 1,
    pb.h > 0 ? h / pb.h : 1,
    pb.h > 0 ? pb.h / h : 1,
  );
  const centerOk = centerDrift <= tol.center;
  const sizeOk = sizeRatio <= tol.size;
  const drift = +centerDrift.toFixed(2);
  if (!centerOk || !sizeOk) {
    return {
      ok: false,
      reason: !centerOk ? 'center-drift' : 'size-drift',
      drift,
      profile,
      detail: `板位偏离档案：中心偏移 ${drift} 块（容差 ${tol.center}）、尺寸比 ${sizeRatio.toFixed(2)}（容差 ${tol.size}）`,
    };
  }
  return { ok: true, reason: 'match', drift, profile, detail: `板位与档案一致（中心偏移 ${drift} 块、尺寸比 ${sizeRatio.toFixed(2)}）` };
}

module.exports = {
  PROFILE_VERSION,
  CENTER_TOL_BLOCKS,
  SIZE_TOL_RATIO,
  tolerancesFor,
  gateEnabled,
  bedProfilePath,
  hasBedProfile,
  readBedProfile,
  writeBedProfile,
  compareBedPosition,
};
