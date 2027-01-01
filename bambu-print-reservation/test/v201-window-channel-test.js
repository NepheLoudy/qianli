'use strict';
/* v201 逐机板位窗口通道——回放验证
   关键断言：C5P 事故帧（老基准+床板错位+白件在场）必须被窗口通道拦下；
   而同机正常空板帧不得被拦（否则误判有件=单卡死）。 */
const path = require('path');
const fs = require('fs');
process.env.PRINTER_HOSTS = '';
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const REPLAY = path.join(__dirname, 'fixtures', 'replay');
process.env.PRINTER_SNAPSHOTS_DIR = REPLAY;

const ve = require('../src/services/visualEvidence');
const bp = require('../src/services/bedProfile');
const vw = require('../src/services/visualWindow');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra ? '  ← ' + extra : '')); }
};

// 逐机阈值（生产定标：2026-12-21 六机 150 帧实测）
//   闪铸C5P：唯一在生产数据上可分的一台 —— 125 判空帧 dEdge max 2.5，
//             004 事故帧 dEdge 3.72 → 阈值 3.0（保守：再高就漏事故帧）
//   H2D/X1C：夹具上可分，但生产实测不可分（H2D 判空 dEdge max 5.38 > 判有件 p05 0.04；
//             X1C 判空 dBright 17.23 > 判有件 p05 0.19）→ 生产不标定，夹具档只作回归锚。
const CALIB = {
  闪铸C5P: { occEdge: 3.0 },
  H2D: { occDark: 3.0, occChroma: 2.0 }, // 夹具档回归锚（生产未标定）
  X1C: { occDark: 8.0, occEdge: 1.2, occChroma: 8.0 }, // 夹具档回归锚（生产未标定）
};

(async () => {
  // 1) 给每机写档案（含 calib）
  // ⚠ 用完必须还原：档案是按机名单文件，写了不还原会污染后续帧的配对与回放矩阵
  //   （夹具档的生产口径只有 C5P 标定；本测试临时给 H2D/X1C 加 calib 作回归锚）。
  const backups = new Map();
  for (const m of Object.keys(CALIB)) {
    const p = path.join(REPLAY, m, 'bed-profile.json');
    if (fs.existsSync(p)) backups.set(p, fs.readFileSync(p, 'utf8'));
  }
  const restore = () => {
    for (const [p, content] of backups) {
      try { fs.writeFileSync(p, content); } catch { /* 忽略 */ }
    }
  };
  for (const [m, calib] of Object.entries(CALIB)) {
    const base = path.join(REPLAY, m, 'standard-empty.jpg');
    if (!fs.existsSync(base)) { console.log(`${m}: 无基准照，跳过`); continue; }
    const bed = await ve.bedGeometry(base);
    ok(`${m} 档案几何可提取`, Boolean(bed));
    if (bed) bp.writeBedProfile(m, bed, { source: 'replay-test', calib });
  }

  // 2) 逐帧跑窗口通道
  const cases = [
    ['闪铸C5P', 'c5p-004-occupied-whitebracket.jpg', 'production-old-standard-empty.jpg', true, '★事故帧：白件在场+老基准床板错位'],
    ['闪铸C5P', 'c5p-residue-empty.jpg', null, false, '残痕空板（应不拦）'],
    ['闪铸C5P', 'c5p-external-occupied.jpg', null, false, '残痕帧（应不拦）'],
    ['H2D', 'h2d-occupied.jpg', null, true, 'H2D 真带件（应拦）'],
    ['H2D', 'h2d-residue-empty.jpg', null, false, 'H2D 残痕空板（应不拦）'],
    ['H2D', 'inspect-glasslight-1797149171656.jpg', null, false, 'H2D 玻璃透光空板（应不拦）'],
    ['X1C', 'x1c-a5p-live-occupied.jpg', null, true, 'X1C 真带件（应拦）'],
    ['X1C', 'x1c-chamber-empty.jpg', null, false, 'X1C 舱灯空板（应不拦）'],
    ['X1C', 'x1c-backglow-empty.jpg', null, false, 'X1C 背光空板（应不拦）'],
  ];
  console.log('\n— 窗口通道逐帧判定 —');
  let missingCases = 0; // v240：夹具全缺时此前 0/0 静默通过——现在零用例即失败
  for (const [m, file, altBase, shouldHit, label] of cases) {
    const fp = path.join(REPLAY, m, file);
    if (!fs.existsSync(fp)) { console.log(`  缺帧 ${m}/${file}`); missingCases++; continue; }
    // 替代基准（事故形态需要老基准）
    const defaultBase = path.join(REPLAY, m, 'standard-empty.jpg');
    const tmp = path.join(REPLAY, m, '.bak');
    let restore = false;
    if (altBase && fs.existsSync(path.join(REPLAY, m, altBase))) {
      fs.copyFileSync(defaultBase, tmp);
      fs.copyFileSync(path.join(REPLAY, m, altBase), defaultBase);
      restore = true;
    }
    let r = null;
    try { r = await ve.windowOccupiedEvidence(m, fp); } catch (e) { r = { hit: false, err: e.message }; }
    if (restore) { try { fs.copyFileSync(tmp, defaultBase); fs.unlinkSync(tmp); } catch { /* 忽略 */ } }
    const detail = r && r.delta ? JSON.stringify(r.delta) : (r && r.err ? r.err : '');
    ok(`${label} → ${shouldHit ? '应命中' : '不应命中'}`, Boolean(r && r.hit) === shouldHit, `hit=${r && r.hit} ch=${r && r.channel} ${detail}`);
  }

  // 3) 未标定的机 → 通道不启用（不改变既有判定）
  const r = await ve.windowOccupiedEvidence('闪铸A5P', path.join(REPLAY, '闪铸A5P', 'a5p-live-occupied.jpg'));
  ok('未标定机（A5P）窗口通道不启用', r && r.hit === false, JSON.stringify(r));

  // 4) 纯函数：窗口换算与判定
  const prof = bp.readBedProfile('H2D');
  const nwin = vw.normalizedWindow(prof);
  ok('normalizedWindow 产出合法窗口', Boolean(nwin) && nwin.x1 > nwin.x0 && nwin.y1 > nwin.y0, JSON.stringify(nwin));
  const pw = vw.pixelWindow(nwin, 640, 480);
  ok('pixelWindow 换算到像素', Boolean(pw) && pw.w > 0 && pw.h > 0, JSON.stringify(pw));
  ok('judgeWindowOccupied 低于阈值不命中',
    vw.judgeWindowOccupied({ dDark: 1.0, dEdge: 0.5, dChroma: 0.9 }, { occDark: 3 }).hit === false);
  ok('judgeWindowOccupied 超阈值命中',
    vw.judgeWindowOccupied({ dDark: 5.0, dEdge: 0.5, dChroma: 0.9 }, { occDark: 3 }).hit === true);

  // v240 审查修复（架构工位 P1 恒绿用例）：夹具全缺时此前 0/0 静默通过——现在零用例即失败
  if (cases.length - missingCases <= 0) {
    console.log('  ✗ 窗口通道零用例执行（夹具帧全缺）');
    fail++;
  }
  restore(); // 还原夹具档案（不污染后续回放矩阵）
  console.log(`\n— v201 逐机板位窗口通道：${pass} 通过 / ${fail} 失败 —`);
  process.exit(fail ? 1 : 0);
})();
