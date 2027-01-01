'use strict';

/**
 * v221 视觉 Z 一致性 + 否决防线回归（12-26 曼波「基准问题不应该是时间维度问题，z 轴不同
 * 应当依靠 Z 轴调整来保证一致性」/「视觉模块还是坏的，继续修」）：
 *   ① 判定帧高度游移根因——lowBed 逐机阈值在 V2 路径失效（printerName=null 落通用 0.30，
 *      H2D 配的 0.12 不生效 → 满高定高帧被误判「板面不可见」→ 重复升板换中间帧判定）
 *   ② 否决标记 veto——细网格/板位闸封锁判空的帧不得被当普通灰区进连判链；确认链不走
 *      像素 fallback（12-26 09:22 H2D 空板实案：细网格否决 12 块 → 灰区 → 连判放行）
 *   ③ 真图回放（生产实拍帧入库 test/fixtures/replay/v221/）——同高基准下空板干净判空、
 *      白环被细网格否决、起点残留（+40mm）的空板对同高基准判有件（Z 不一致反例存档）
 *   ④ Z 残留账本——归位失败记账，下次拍摄前补归位；补不上取消拍摄（不在未知 Z 上拍）
 *   ⑤ 基准 provenance 协议键 + 源码锚（死链修复/维护模式落档/外挂登记收窄/清账钩子）
 * 用法：node test/v221-visual-z-consistency-test.js（真模块真图，不连真机）
 */

const os = require('os');
const fs = require('fs');
const path = require('path');
const __testTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bambu-test-v221-'));
process.env.RESERVATIONS_STORE_FILE = path.join(__testTmp, 'res');
process.env.PRINTER_HOSTS = '';
process.env.PRINTER_ACCESS_CODES = 't1,t2';
process.env.PRINTER_SERIALS = 'S1,S2';
process.env.PRINTER_NAMES = 'H2D,X1C';
process.env.PRINTER_MODELS = 'H2D,X1 Carbon';
process.env.RESERVATIONS_UPLOAD_DIR = path.join(__testTmp, 'up');
process.env.DISPATCH_STATE_FILE = path.join(__testTmp, 'ds');
process.env.QUIET_BACKLOG_FILE = path.join(__testTmp, 'qb');
process.env.QUIET_HOURS_DISABLED = '1';
process.env.BOT_WEBHOOK_URL = '';
process.env.AUTH_STORE_FILE = path.join(__testTmp, 'auth');
process.env.PROCESS_RULES_FILE = path.join(__testTmp, 'rules');
process.env.RULE_SUGGESTIONS_FILE = path.join(__testTmp, 'sug');
process.env.TRAINING_SAMPLES_FILE = path.join(__testTmp, 'train');
process.env.TRAINING_FILES_DIR = path.join(__testTmp, 'trainfiles');
// 视觉数据面隔离：基准/样本全部落临时目录（不碰 C:/home/qianli 生产快照）
process.env.PRINTER_SNAPSHOTS_DIR = path.join(__testTmp, 'snapshots');
process.env.VISUAL_SAMPLES_DIR = path.join(__testTmp, 'samples');
process.env.VISUAL_LOWBED_ROI_H2D = '0.12'; // 生产口径
process.env.VISUAL_INTRINSIC_ROWS_H2D = '4-9'; // 生产口径

const assert = require('assert');
const Jimp = require('jimp');

let passed = 0, failed = 0;
const cases = [];
function t(name, fn) { cases.push({ name, fn }); }
async function runAll() {
  for (const { name, fn } of cases) {
    try {
      const r = fn();
      if (r && typeof r.then === 'function') await r;
      passed++; console.log(`  ✓ ${name}`);
    } catch (err) { failed++; console.error(`  ✗ ${name}\n    ${err.stack || err.message}`); process.exitCode = 1; }
  }
  console.log(`\n${passed} 通过, ${failed} 失败`);
  process.exit(failed > 0 ? 1 : 0);
}

const printerManager = require('../src/printer/manager');
const visualEvidence = require('../src/services/visualEvidence');
const { installVisualChain } = require('../src/services/dispatch/visual-chain');
const { installAcceptance } = require('../src/services/dispatch/acceptance');
const { resolveLiftPlan } = require('../src/services/dispatch/lift-config');

const V221 = path.join(__dirname, 'fixtures', 'replay', 'v221');
const H2D = path.join(__dirname, 'fixtures', 'replay', 'H2D');
const W = 640, H = 412; // cols=20 rows=12 的 32px 块网格

/** 合成图：背景高纹理（非板面块），行 7-10 × 列 4-15 共 48 块均质灰=板面（roiFrac=48/240=0.20） */
async function writeSynth(file, paint) {
  const img = await new Jimp(W, H);
  const d = img.bitmap.data;
  let seed = 7;
  const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const inPlate = (x, y) => y >= 224 && y < 352 && x >= 128 && x < 512;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const g = inPlate(x, y) ? 120 : (rnd() < 0.5 ? 40 : 200);
      const p = (y * W + x) * 4;
      d[p] = g; d[p + 1] = g; d[p + 2] = g; d[p + 3] = 255;
    }
  }
  if (paint) paint(d, inPlate);
  await img.quality(92).writeAsync(file);
  return file;
}
function setBase(printerName, file, mtimeIso) {
  const dir = path.join(process.env.PRINTER_SNAPSHOTS_DIR, printerName);
  fs.mkdirSync(dir, { recursive: true });
  const dst = path.join(dir, 'standard-empty.jpg');
  fs.copyFileSync(file, dst);
  const m = new Date(mtimeIso);
  fs.utimesSync(dst, m, m); // 改 mtime=让基准特征缓存失效重算（_featCache 按 mtime 命中）
}

// ============================================================
console.log('— ① lowBed 逐机阈值在 V2 路径生效 —');
const synthA = path.join(__testTmp, 'synth-a.jpg');
t('板面占比 0.20：H2D 阈值 0.12 → 非 lowBed（此前 null 落通用 0.30 → 误判板面不可见）', async () => {
  await writeSynth(synthA);
  setBase('H2D', synthA, '2026-12-26T09:00:00+08:00');
  const v = await visualEvidence.analyzeBedPlate('H2D', synthA);
  assert.strictEqual(v.lowBed, false, `H2D 配 0.12 时板面占比 0.20 不应 lowBed（实得 ${v.lowBed}，note=${v.note}）`);
  assert.strictEqual(v.empty, true, '与自身基准差分=判空');
});
t('同一帧阈值改 0.30 → lowBed=true（证明逐机阈值确实被读取，不是恒 false）', async () => {
  process.env.VISUAL_LOWBED_ROI_H2D = '0.30';
  try {
    const v = await visualEvidence.analyzeBedPlate('H2D', synthA);
    assert.strictEqual(v.lowBed, true, '阈值 0.30 > 板面占比 0.20 → lowBed');
  } finally { process.env.VISUAL_LOWBED_ROI_H2D = '0.12'; }
});
t('源码锚：本征路径/特征失败路径的 legacy(null) 定位调用均透传 lowBedPrinter', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'visualEvidence.js'), 'utf8');
  const hits = src.match(/analyzeBedPlateLegacy\(null, jpegPath, \{[\s\S]{0,40}?lowBedPrinter: printerName/g) || [];
  assert.ok(hits.length >= 2, `期望 ≥2 处带 lowBedPrinter 的 legacy(null) 调用，实得 ${hits.length}`);
  assert.ok(!/lowBedLimitFor\(null\)/.test(src), '不得再有 lowBedLimitFor(null)（通用阈值吞掉逐机配置）');
});

// ============================================================
console.log('— ② 否决标记 veto：细网格物体证据不得被当普通灰区 —');
t('真模块：差分判空但细网格检出紧凑亮簇 → empty=null 且 veto=fine-object', async () => {
  // 细网格 16×12 覆盖 y 42%-98%（640×412 → y 173-403，块 19px 高）× x 15%-85%（x 96-544，块 28px 宽）
  // 在板面区内画 gy=4,5 × gx=5,6,7 共 6 块，每块 40% 像素 +80：块均值 Δ=+32≥30，像素占比仅 ~1%
  const synthB = path.join(__testTmp, 'synth-b.jpg');
  await writeSynth(synthB, (d) => {
    for (const gy of [4, 5]) for (const gx of [5, 6, 7]) {
      for (let y = 173 + gy * 19; y < 173 + (gy + 1) * 19; y++) {
        for (let x = 96 + gx * 28; x < 96 + (gx + 1) * 28; x++) {
          if ((x + y) % 5 < 2) { const p = (y * W + x) * 4; d[p] = 200; d[p + 1] = 200; d[p + 2] = 200; }
        }
      }
    }
  });
  setBase('H2D', synthA, '2026-12-26T09:05:00+08:00');
  const fine = await visualEvidence.fineObjectScan('H2D', synthB);
  assert.strictEqual(fine.hit, true, `合成亮簇应被细网格命中（实得 ${JSON.stringify(fine)}）`);
  const v = await visualEvidence.analyzeBedPlate('H2D', synthB);
  assert.notStrictEqual(v.empty, true, '否决帧不得判空');
  assert.strictEqual(v.veto, 'fine-object', `应带 veto=fine-object（实得 ${JSON.stringify({ empty: v.empty, veto: v.veto, note: v.note })}）`);
});
t('验收链：veto 帧不摘闸、连判计数归零、计入 vetoCount', async () => {
  const printerState = { id: 1, name: 'H2D', model: 'H2D', brand: 'bambu', gcodeState: 'FINISH' };
  printerManager.getPrinterState = () => printerState;
  printerManager.getApiStates = () => [printerState];
  const helpers = { storeSafe: (fn) => { try { fn(); } catch { /* 测试无单据 */ } }, notifyUserDm: () => {} };
  const fake = {};
  installVisualChain(fake, helpers);
  installAcceptance(fake, helpers);
  fake.receiptHold = new Map([[1, 'external-veto-x']]);
  fake._externalWatchState = new Map();
  fake._snapBestView = async () => ({ ok: true, path: 'veto-frame.jpg' });
  const orig = visualEvidence.analyzeBedPlate;
  visualEvidence.analyzeBedPlate = async () => ({ empty: null, veto: 'fine-object', note: '板面有疑似物体（细网格）' });
  const origWarn = console.warn; console.warn = () => {};
  try {
    await fake._acceptanceOnDispatch(1, 'R-VETO');
  } finally { console.warn = origWarn; visualEvidence.analyzeBedPlate = orig; }
  const st = fake._externalWatchState.get(1);
  assert.strictEqual(fake.receiptHold.get(1), 'external-veto-x', '闸必须保持（否决帧不放行）');
  assert.strictEqual(st.grayStreak, 0, '连判计数归零');
  assert.strictEqual(st.vetoCount, 1, '否决轮次计数');
  assert.strictEqual(st.running, false, 'running 复位（下轮可重入）');
});
t('源码锚：确认链 veto 帧不走像素 fallback；验收链 veto 守卫先于连判三分支', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'dispatch', 'acceptance.js'), 'utf8');
  assert.ok(src.includes('verdict.empty === null && !verdict.veto'), '确认链像素 fallback 前置 !verdict.veto');
  const guardAt = src.indexOf('if (verdict.veto) {');
  const cautiousAt = src.indexOf('if (verdict.empty === true && verdict.cautious) {');
  const grayAt = src.indexOf('st.grayStreak = (verdict.note && verdict.note.includes(\'灰区\'))');
  assert.ok(guardAt > 0 && guardAt < cautiousAt && guardAt < grayAt, `veto 守卫须在连判分支之前（guard=${guardAt} cautious=${cautiousAt} gray=${grayAt}）`);
  assert.ok(src.includes("await this._snapBestView(printerId, printerName, `confirm-${recordId}`)"), '确认链取图统一走 _snapBestView（定高机同高）');
});

// ============================================================
console.log('— ③ 真图回放：生产实拍帧（同高基准） —');
const LIFT_A = path.join(V221, 'h2d-empty-lift120-a.jpg');
const LIFT_B = path.join(V221, 'h2d-empty-lift120-b.jpg');
const RESID = path.join(V221, 'h2d-empty-residual-plus40.jpg');
t('空板·定高满高 a 对同高基准 b：判空、无 veto、细网格 0 块', async () => {
  setBase('H2D', LIFT_B, '2026-12-26T09:22:05+08:00');
  const v = await visualEvidence.analyzeBedPlate('H2D', LIFT_A);
  const fine = await visualEvidence.fineObjectScan('H2D', LIFT_A);
  assert.strictEqual(fine.hit, false, `同高空板细网格不应命中（实得 ${JSON.stringify(fine)}）`);
  assert.strictEqual(v.empty, true, `同高空板应判空（实得 empty=${v.empty} lowBed=${v.lowBed} veto=${v.veto} note=${v.note}）`);
  assert.strictEqual(v.veto, undefined);
  assert.strictEqual(v.lowBed, false, 'H2D 阈值 0.12 下定高满高帧不再被误判板面不可见');
});
t('白环在场（12-24 P0 实拍帧）对同高基准：不放行且带 veto', async () => {
  const ring = path.join(H2D, 'accept-white-ring-1240.jpg');
  assert.ok(fs.existsSync(ring), '回放库白环帧存在');
  const v = await visualEvidence.analyzeBedPlate('H2D', ring);
  assert.notStrictEqual(v.empty, true, '白环帧不得判空');
  assert.strictEqual(v.veto, 'fine-object', `白环由细网格否决（实得 empty=${v.empty} veto=${v.veto}）`);
});
t('反例存档：起点残留 +40mm 的空板对同高基准判有件——Z 不一致时差分不可信', async () => {
  const v = await visualEvidence.analyzeBedPlate('H2D', RESID);
  assert.strictEqual(v.empty, false, `残留场景空板被差分判有件（实得 empty=${v.empty}）——文档化：修 Z 而不是调判定阈值`);
});

// ============================================================
console.log('— ④ Z 残留账本 —');
function makeFixture({ failReturnMoves = 0 } = {}) {
  const fake = {};
  installVisualChain(fake, { storeSafe: (fn) => { try { fn(); } catch { /* n/a */ } }, notifyUserDm: () => {} });
  const printerState = { id: 1, name: 'H2D', model: 'H2D', brand: 'bambu', gcodeState: 'FINISH' };
  printerManager.getPrinterState = () => printerState;
  printerManager.getApiStates = () => [printerState];
  const moves = [];
  let snaps = 0;
  let failed = 0;
  fake.persistState = () => {};
  printerManager.moveAxisOnPrinter = async (id, axis, distance) => {
    if (distance > 0 && failed < failReturnMoves) { failed++; throw new Error('模拟归位链路抖动'); }
    moves.push({ axis, distance });
    return { ok: true };
  };
  fake._snapWithLight = async (pid, name, tag) => { snaps++; return { ok: true, path: `fake-${tag}.jpg` }; };
  return { fake, moves, snapCount: () => snaps };
}
const h2dPlan = () => resolveLiftPlan({ id: 1, name: 'H2D', model: 'H2D', brand: 'bambu' });
t('归位成功 → 无残留；归位两次都失败 → 记账剩余偏移', async () => {
  const ok = makeFixture();
  assert.strictEqual(await ok.fake._returnLiftZ(1, 'H2D', -120, h2dPlan(), { brand: 'bambu' }), true);
  assert.strictEqual(ok.fake._zResidualOf(1), 0, '归位成功清账');
  const bad = makeFixture({ failReturnMoves: 2 });
  const origWarn = console.warn; console.warn = () => {};
  let r = null;
  try { r = await bad.fake._returnLiftZ(1, 'H2D', -120, h2dPlan(), { brand: 'bambu' }); } finally { console.warn = origWarn; }
  assert.strictEqual(r, false);
  assert.strictEqual(bad.fake._zResidualOf(1), -120, `两次归位全败 → 账记 -120（实得 ${bad.fake._zResidualOf(1)}）`);
});
t('下次拍摄前补归位：链路恢复 → 账清零起点恢复；仍失败 → 取消拍摄不拍照', async () => {
  const f = makeFixture({ failReturnMoves: 2 });
  const origWarn = console.warn; console.warn = () => {};
  try {
    await f.fake._returnLiftZ(1, 'H2D', -120, h2dPlan(), { brand: 'bambu' });
  } finally { console.warn = origWarn; }
  assert.strictEqual(f.fake._zResidualOf(1), -120);
  const still = makeFixture({ failReturnMoves: 99 });
  still.fake._zResidualSet(1, -120);
  const warn2 = console.warn; console.warn = () => {};
  let snap = null;
  try { snap = await still.fake._snapBestView(1, 'H2D', 'accept'); } finally { console.warn = warn2; }
  assert.strictEqual(snap.ok, false, '补归位失败 → 拍照取消');
  assert.strictEqual(still.snapCount(), 0, '未在未知 Z 上拍照');
  assert.strictEqual(still.fake._zResidualOf(1), -120, '账保留（下次再试）');
  // 链路恢复：补归位成功后正常走定高拍摄
  const healed = makeFixture();
  healed.fake._zResidualSet(1, -120);
  const s2 = await healed.fake._snapBestView(1, 'H2D', 'accept');
  assert.strictEqual(s2.ok, true);
  assert.strictEqual(healed.fake._zResidualOf(1), 0, '补归位后账清零');
  const retMoves = healed.moves.filter((m) => m.distance > 0).length;
  assert.strictEqual(retMoves, 6, `补归位 3 步 + 定高拍摄后归位 3 步（实得 ${retMoves}）`);
});

// ============================================================
console.log('— ⑤ 基准 provenance + 源码锚 —');
t('liftPlanKey：定高机 cal:<dir>/<步长>/<步数>（H2D/X1C 均定高，v240）；stale 判定', () => {
  assert.strictEqual(visualEvidence.liftPlanKey(resolveLiftPlan({ name: 'H2D', model: 'H2D' })), 'cal:1/40/3');
  assert.strictEqual(visualEvidence.liftPlanKey(resolveLiftPlan({ name: 'X1C', model: 'X1 Carbon' })), 'cal:1/40/1', 'v240：X1C 改定高（−40 一步）');
  // v240 回放 01-01 实案：生产 X1C 老基准的 provenance 是 first-shot（12-29 校准后高位首拍）
  // → 新定高计划下判「协议不一致」→ _rebaselineIfAged 在板空窗口自动重采（升板位基准）
  visualEvidence.writeBaselineProvenance('X1C', { plan: 'first-shot', planDesc: '原位首拍（非定高机）', calibrated: false, frame: 'rebaseline-x.jpg', source: 'test' });
  assert.strictEqual(visualEvidence.baselineProvenanceStale('X1C', resolveLiftPlan({ name: 'X1C', model: 'X1 Carbon' })), true, '旧 first-shot 基准 ≠ 新定高协议=不一致→触发重采');
  assert.strictEqual(visualEvidence.baselineProvenanceStale('H2D', resolveLiftPlan({ name: 'H2D' })), true, '无 provenance=协议不一致');
  visualEvidence.writeBaselineProvenance('H2D', { plan: 'cal:1/40/3', planDesc: 'x', calibrated: true, frame: 'f.jpg', source: 'test' });
  assert.strictEqual(visualEvidence.baselineProvenanceStale('H2D', resolveLiftPlan({ name: 'H2D' })), false, '协议一致=可比');
  assert.strictEqual(visualEvidence.baselineProvenanceStale('H2D', resolveLiftPlan({ name: 'X1C', model: 'X1 Carbon' })), true, 'H2D 基准(cal:1/40/3) ≠ X1C 计划(cal:1/40/1)=不一致');
});
t('源码锚：录像索引死链修复 / 维护模式落档 / 外挂登记收窄 / 任务变迁清 Z 账', () => {
  const d = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'dispatcher.js'), 'utf8');
  assert.ok(d.includes("require('./visualRecorder').recordEvent("), 'dispatcher.js 录像索引 require 路径修正（src/services/ 下）');
  assert.ok(!d.includes("require('./services/visualRecorder')"), '死链不得残留');
  assert.ok(d.includes('const usedExt = !tStart'), '开打清外挂登记收窄为本单走外挂');
  assert.ok(d.includes('this._zResidual.delete(Number(printer.id))'), 'jobEvent 任务变迁清 Z 残留账');
  assert.ok(d.includes('maintenanceMode: this.maintenanceMode === true') && d.includes("typeof data.maintenanceMode === 'boolean'"), '维护模式随档');
  assert.ok(d.includes('zResidual:') && d.includes('data.zResidual'), 'Z 残留账本随档');
  const r = fs.readFileSync(path.join(__dirname, '..', 'src', 'routes', 'dispatch.js'), 'utf8');
  assert.ok(r.includes('dispatcher.persistState()'), '维护端点切换后落档');
  const vc = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'dispatch', 'visual-chain.js'), 'utf8');
  assert.ok(vc.includes('ve.baselineProvenanceStale(printerName, resolveLiftPlan(fleetNow))'), '重采触发含协议维度');
  assert.ok(vc.includes("analyzeBedIntrinsic(snapPath, { printerName })"), '基准入库守卫本征按机型行裁剪');
});

runAll();
