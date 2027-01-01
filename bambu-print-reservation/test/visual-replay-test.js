/**
 * 视觉判定回归帧库回放器（v180 轮 1 · 曼波令「结构发散落地并迭代 ≥5 轮」）
 *
 * 对 labels.json 全量帧跑当前判定链（analyzeBedPlateV2），输出 per-帧 verdict vs
 * expect 矩阵——FAIL 行=待修复项（轮次目标），PASS 行=回归锚。任何判定链改动
 * 必须全帧库回放：新实案帧从 FAIL 修到 PASS 且既有 PASS 行零回归。
 *
 * 判定依赖：差分通道需要基准帧——PRINTER_SNAPSHOTS_DIR 指向本目录（每机
 * standard-empty.jpg 已入库），本征通道无基准依赖。
 *
 * 模式：默认记录模式（FAIL 只记录不失败——基线矩阵用途）；--strict 时 FAIL 即退出 1
 * （轮 5 验收用：全 PASS 才算过）。
 * 用法：node test/visual-replay-test.js [--strict]
 */
process.env.PRINTER_HOSTS = ''; // 冒烟纪律：防真连打印机（v62 教训）
const path = require('path');
const fs = require('fs');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') }); // v180 轮1 教训：profile 参数（行/列裁剪等）在生产 .env——不加载则回放矩阵失真（X1C 舱灯帧全帧判有件实锤）
const REPLAY_DIR = path.join(__dirname, 'fixtures', 'replay');
process.env.PRINTER_SNAPSHOTS_DIR = REPLAY_DIR; // 基准帧注入（baselinePath 命中 replay/<机>/standard-empty.jpg）

const ve = require('../src/services/visualEvidence');
const labels = JSON.parse(fs.readFileSync(path.join(REPLAY_DIR, 'labels.json'), 'utf8'));
const strict = process.argv.includes('--strict');

const rows = [];
(async () => {
  for (const [key, meta] of Object.entries(labels)) {
    if (key.startsWith('_')) continue; // _meta 跳过
    const [printerName, frame] = [key.slice(0, key.indexOf('/')), key.slice(key.indexOf('/') + 1)];
    const fp = path.join(REPLAY_DIR, printerName, frame);
    if (!fs.existsSync(fp)) { rows.push({ key, verdict: 'MISSING', expect: meta.expect, pass: false }); continue; }
    // v199：单帧可指定替代基准（labels 的 baseline 字段）——事故形态需要「老基准+板位错位」
    // 才复现（本地夹具基准是几何对齐的，照它配对时 004 与残痕不可分、强暗块=0）。
    // 例：004 实拍的 baseline 指向 production-old（2026-12-03 采的老基准照）。
    // ⚠ 必须**用完即还原**：基准是按机名单文件，替换会污染后续帧的配对（顺序依赖）。
    const defaultBase = path.join(REPLAY_DIR, printerName, 'standard-empty.jpg');
    const defaultBaseTmp = path.join(REPLAY_DIR, printerName, '.standard-empty.default.bak');
    let restoreBase = false;
    if (meta.baseline) {
      const alt = path.join(REPLAY_DIR, printerName, meta.baseline);
      if (fs.existsSync(alt) && fs.existsSync(defaultBase)) {
        try {
          fs.copyFileSync(defaultBase, defaultBaseTmp);
          fs.copyFileSync(alt, defaultBase);
          restoreBase = true;
        } catch { /* 复制失败则沿用默认基准 */ }
      }
    }
    let v = null, err = null;
    try { v = await ve.analyzeBedPlate(printerName, fp); } catch (e) { err = e; }
    if (restoreBase) { try { fs.copyFileSync(defaultBaseTmp, defaultBase); fs.unlinkSync(defaultBaseTmp); } catch { /* 还原失败不阻塞 */ } }
    const verdict = v ? (v.empty === true ? 'empty' : v.empty === false ? 'occupied' : 'gray')
      : (err ? 'error' : 'null');
    const accepted = meta.expectAny ? meta.expectAny.includes(verdict) : verdict === meta.expect;
    const pass = accepted;
    rows.push({
      key, verdict, expect: meta.expect, pass,
      cautious: v ? !!v.cautious : null,
      note: (v && v.note || err && err.message || '').slice(0, 70),
      scene: meta.scene,
    });
  }
  // ---------- 矩阵输出 ----------
  const passN = rows.filter((r) => r.pass).length;
  console.log('=== 视觉判定回归帧库回放矩阵（轮 1 基线）===');
  for (const r of rows) {
    const mark = r.pass ? 'PASS' : 'FAIL';
    console.log(`${mark}  ${r.key}  判=${r.verdict}${r.cautious ? '+cautious' : ''} 期望=${r.expect}  [${r.scene}] ${r.pass ? '' : '← ' + (r.verdict === 'MISSING' ? '帧缺失' : r.note)}`);
  }
  console.log(`\n矩阵：${passN}/${rows.length} PASS，${rows.length - passN} FAIL（FAIL 行=轮次修复目标）`);
  const byMachine = {};
  for (const r of rows) {
    const m = r.key.slice(0, r.key.indexOf('/'));
    byMachine[m] = byMachine[m] || { p: 0, f: 0 };
    byMachine[m][r.pass ? 'p' : 'f']++;
  }
  console.log('分机：' + Object.entries(byMachine).map(([m, s]) => `${m} ${s.p}✓/${s.f}✗`).join(' · '));
  // v240 审查修复（架构工位 P1「恒绿用例」）：棘轮闸——默认模式此前 FAIL 恒 exit 0，矩阵退化成打印报告。
  // 现已知 FAIL 白名单（v219 视觉判据迭代批的修复目标）内的行照旧不拦；白名单外出现任何新 FAIL
  // （含帧缺失）→ exit 1；白名单键一旦修好会提示删除（防白名单腐化）。--strict 仍=任何 FAIL 即红。
  const KNOWN_FAIL = new Set([
    'X1C/x1c-accept-occupied.jpg',          // 板深处件（X1C 视角物理盲区）：本征判空——v180 定标/v219 目标
    'A1mini/base-complete-occupied-TPU.jpg', // 曝光态漂移（基准中位 114 vs 当前 53）——v161a/v159c 同族
  ]);
  const knownFails = rows.filter((r) => !r.pass && KNOWN_FAIL.has(r.key));
  const newFails = rows.filter((r) => !r.pass && !KNOWN_FAIL.has(r.key));
  if (knownFails.length) console.log(`已知 FAIL（白名单，待 v219 迭代批）：${knownFails.map((r) => r.key).join('，')}`);
  const fixed = [...KNOWN_FAIL].filter((k) => rows.some((r) => r.key === k && r.pass));
  if (fixed.length) console.log(`提示：以下白名单键已 PASS，请从 KNOWN_FAIL 删除：${fixed.join('，')}`);
  if (newFails.length) { console.log(`\n⚠ 回归：出现白名单外的新 FAIL ×${newFails.length}`); process.exit(1); }
  if (strict && rows.some((r) => !r.pass)) { console.log('\n--strict：存在 FAIL'); process.exit(1); }
  process.exit(0);
})();
