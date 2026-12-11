'use strict';

/** v171 视觉基准自标定批单测（消灭「光照漂了就人肉 force 重采」循环）：
 *  L1（v171a）统一重采守卫六判据逐条 + 像素 fallback 路径不重采断言；
 *  L2（v171b）基准老化检测（伪造旧 mtime → aged:true / fresh → 无 aged）+
 *  候选→复核 commit/丢弃双路径（10min 复核窗、三前置、红帧丢弃=误采兜底）。
 *  实案背景：X1C 基准 12-02 采（6 天前）→ 昼夜光照漂移 → 复查链 5.78% 假件卡闸 →
 *  人工 force 重采才解。守卫收口+候选复核闭环后基准随取件确认自然刷新。
 *  冒烟纪律：PRINTER_HOSTS 置空防真连；ve/相机/机队全走测试桩（receipt-gate 模式）。 */

const os = require('os');
const path = require('path');
process.env.RESERVATIONS_STORE_FILE = path.join(os.tmpdir(), `bambu-test-bl-res-${process.pid}.json`);
process.env.RESERVATIONS_UPLOAD_DIR = path.join(os.tmpdir(), `bambu-test-bl-up-${process.pid}`);
process.env.DISPATCH_STATE_FILE = path.join(os.tmpdir(), `bambu-test-bl-ds-${process.pid}.json`);
process.env.QUIET_BACKLOG_FILE = path.join(os.tmpdir(), `bambu-test-bl-qb-${process.pid}.json`);
process.env.QUIET_HOURS_DISABLED = '1';
process.env.BOT_WEBHOOK_URL = '';
process.env.AUTH_STORE_FILE = path.join(os.tmpdir(), `bambu-test-bl-auth-${process.pid}.json`);
process.env.PROCESS_RULES_FILE = path.join(os.tmpdir(), `bambu-test-bl-rules-${process.pid}.json`);
process.env.RULE_SUGGESTIONS_FILE = path.join(os.tmpdir(), `bambu-test-bl-sug-${process.pid}.json`);
process.env.TRAINING_SAMPLES_FILE = path.join(os.tmpdir(), `bambu-test-bl-train-${process.pid}.json`);
process.env.TRAINING_FILES_DIR = path.join(os.tmpdir(), `bambu-test-bl-trainfiles-${process.pid}`);
// 阻断真机连接（2026-10-16 二踩教训：manager require 即连生产）
process.env.PRINTER_HOSTS = '';
process.env.PRINTER_ACCESS_CODES = '';
process.env.PRINTER_SERIALS = '';
process.env.PRINTER_NAMES = '';
process.env.PRINTER_MODELS = '';
// 基准照目录指向临时区（真实 visualEvidence 单测段用；先设再 require）
const SNAP_DIR = path.join(os.tmpdir(), `bambu-test-bl-snaps-${process.pid}`);
process.env.PRINTER_SNAPSHOTS_DIR = SNAP_DIR;

const assert = require('assert');
const fs = require('fs');
const Jimp = require('jimp');

let pass = 0, fail = 0;
const checks = [];
function check(name, fn) { checks.push([name, fn]); }
async function waitUntil(pred, what, timeoutMs = 4000) {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > timeoutMs) throw new Error(`等待超时：${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

async function main() {
  // ============ L2.1 age 检测（真实 visualEvidence——本段后再换桩） ============
  const realVE = require('../src/services/visualEvidence');

  check('L2.1 age：fresh 基准（mtime 刚写）→ 无 aged', async () => {
    const name = 'AGE-FRESH';
    const dir = path.join(SNAP_DIR, name);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'standard-empty.jpg');
    await new Promise((resolve) => { new Jimp(64, 64, 0xa0a0a0ff, (e, img) => img.write(file, resolve)); });
    const feats = await realVE.baselineFeatures(name);
    assert.ok(feats && feats.feats, '特征提取成功');
    assert.ok(!feats.aged, `fresh 基准不应 aged（mtime=${new Date(feats.mtime).toISOString()}）`);
  });

  check('L2.1 age：伪造 5 天前 mtime → aged:true', async () => {
    const name = 'AGE-OLD';
    const dir = path.join(SNAP_DIR, name);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'standard-empty.jpg');
    await new Promise((resolve) => { new Jimp(64, 64, 0xa0a0a0ff, (e, img) => img.write(file, resolve)); });
    const old = new Date(Date.now() - 5 * 86400000);
    fs.utimesSync(file, old, old); // 伪造旧 mtime（默认 72h 阈 → 5 天超龄）
    const feats = await realVE.baselineFeatures(name);
    assert.strictEqual(feats.aged, true, '5 天旧基准应 aged:true');
  });

  check('L2.1 age：缓存命中也翻面——同 mtime 第二次调用 aged 随时间生效', async () => {
    const name = 'AGE-CACHE';
    const dir = path.join(SNAP_DIR, name);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'standard-empty.jpg');
    await new Promise((resolve) => { new Jimp(64, 64, 0xa0a0a0ff, (e, img) => img.write(file, resolve)); });
    const fresh = await realVE.baselineFeatures(name);
    assert.ok(!fresh.aged, '首查 fresh');
    const old = new Date(Date.now() - 5 * 86400000);
    fs.utimesSync(file, old, old); // mtime 变了 → 缓存失效重算
    const aged1 = await realVE.baselineFeatures(name);
    assert.strictEqual(aged1.aged, true, 'mtime 更新后重算 aged');
    const aged2 = await realVE.baselineFeatures(name); // 同 mtime → 命中缓存，aged 必须仍真
    assert.strictEqual(aged2.aged, true, '缓存命中不吞 aged（时间流逝不改 mtime）');
  });

  check('L2.1 age：VISUAL_BASELINE_MAX_AGE_MS=0 禁用（旧基准也不 aged）', async () => {
    const name = 'AGE-DISABLE';
    const dir = path.join(SNAP_DIR, name);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'standard-empty.jpg');
    await new Promise((resolve) => { new Jimp(64, 64, 0xa0a0a0ff, (e, img) => img.write(file, resolve)); });
    const old = new Date(Date.now() - 5 * 86400000);
    fs.utimesSync(file, old, old);
    process.env.VISUAL_BASELINE_MAX_AGE_MS = '0';
    try {
      const feats = await realVE.baselineFeatures(name);
      assert.ok(!feats.aged, '0=禁用：不检龄');
    } finally { delete process.env.VISUAL_BASELINE_MAX_AGE_MS; }
  });

  check('L2.2 note：aged+干净判空 → note 带基准超龄提示；fresh → 无提示', async () => {
    // 同一帧作基准与当前照（全差分归零 → 干净判空，判定矩阵不涉 mtime）
    const name = 'AGE-NOTE';
    const dir = path.join(SNAP_DIR, name);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'standard-empty.jpg');
    const cur = path.join(dir, 'cur.jpg');
    await new Promise((resolve) => { new Jimp(64, 64, 0xa0a0a0ff, (e, img) => { img.write(file, resolve); img.write(cur, () => {}); }); });
    const fresh = await realVE.analyzeBedPlate(name, cur);
    assert.strictEqual(fresh.empty, true, '同帧差分应判空');
    assert.ok(!fresh.cautious, '同帧差分应非 cautious');
    assert.ok(!String(fresh.note).includes('超龄'), `fresh note 不带超龄（${fresh.note}）`);
    const old = new Date(Date.now() - 5 * 86400000);
    fs.utimesSync(file, old, old);
    const aged = await realVE.analyzeBedPlate(name, cur);
    assert.strictEqual(aged.empty, true, '超龄不卡闸——判定逻辑不变，照常判空');
    assert.ok(String(aged.note).includes('超龄'), `aged note 带超龄提示（${aged.note}）`);
  });

  // ============ 换桩：ve/相机/机队（receipt-gate 模式） ============
  const dispatcher = require('../src/services/dispatcher');
  const d = dispatcher.default || dispatcher.instance || dispatcher;
  const pm = require('../src/printer/manager');

  // 真实可读帧（守卫 _meanLuma 真跑 Jimp——亮帧 ≥60）
  const snapFile = path.join(os.tmpdir(), `bambu-test-bl-snap-${process.pid}.jpg`);
  await new Promise((resolve) => { new Jimp(64, 64, 0xd8d4c8ff, (e, img) => img.write(snapFile, resolve)); });
  const freshFile = path.join(os.tmpdir(), `bambu-test-bl-fresh-${process.pid}.jpg`);
  fs.writeFileSync(freshFile, Buffer.from('FRESH-JPEG-BYTES')); // 复核 commit 帧内容（断言 commit 用的是复核现拍帧）

  let veVerdict = null;
  const saveCalls = [];
  const veStub = {
    hasBaseline: () => true,
    analyzeBedPlate: async () => veVerdict,
    compareWithBaseline: async () => ({ empty: true, diffPct: 0.5, note: '板空（像素 0.5%）' }),
    saveBaseline: (n, buf) => { saveCalls.push({ n, buf: buf && buf.toString() }); return path.join(SNAP_DIR, String(n), 'standard-empty.jpg'); },
    baselinePath: (n) => path.join(SNAP_DIR, String(n), 'standard-empty.jpg'),
  };
  const veCache = require.resolve('../src/services/visualEvidence');
  require(veCache);
  require.cache[veCache].exports = veStub;

  const snapCalls = [];
  let snapResult = { ok: false, error: 'stub 默认失败' };
  const snapCache = require.resolve('../src/services/cameraSnapshots');
  require(snapCache);
  require.cache[snapCache].exports.snapshot = async (printer, tag) => { snapCalls.push(tag); return snapResult; };

  const FLEET = [{ id: 9, name: 'X1C-V171', brand: 'flashforge', model: 'AD5M Pro', gcodeState: 'IDLE', doorOpen: false }];
  let fleetStates = FLEET;
  pm.getApiStates = () => fleetStates;
  // v179 闪铸灯控护栏接入后：flashforge 也走 _snapWithLight 灯控+luma 护栏段——
  // 灯控桩成功（否则 lit=false + 亮帧 70 < 无基准 darkLimit 75 → 黑帧拒判，下游全偏）
  pm.lightControlOnPrinter = async () => {};
  pm.getClient = () => null;
  d._meanLuma = async () => 88; // 亮帧（≥60 且 > 无基准 darkLimit 75——护栏双界内安全区）

  const cleanVerdict = { empty: true, cautious: false, lowBed: false, lightGrayDowngraded: false, note: '板空（差分——与空板基准一致）' };

  // ============ L1（v171a）统一守卫六判据逐条 ============
  console.log('\n— L1 统一重采守卫六判据 —');

  check('L1 守卫：干净判空帧全过 → ok', async () => {
    veVerdict = cleanVerdict;
    const g = await d._guardBaselineCapture('X1C-V171', snapFile, cleanVerdict, { printerId: 9 });
    assert.strictEqual(g.ok, true, `应过（reason=${g.reason}）`);
  });

  check('L1 守卫①：暗帧拒（luma 42 < 60）——force 亦不可跳', async () => {
    const saved = d._meanLuma;
    d._meanLuma = async () => 42;
    try {
      const g = await d._guardBaselineCapture('X1C-V171', snapFile, cleanVerdict, { printerId: 9 });
      assert.strictEqual(g.ok, false, '暗帧应拒');
      assert.ok(g.reason.includes('暗帧'), `reason=${g.reason}`);
      const gf = await d._guardBaselineCapture('X1C-V171', snapFile, cleanVerdict, { printerId: 9, forced: true });
      assert.strictEqual(gf.ok, false, '暗帧绝对拒收——force 不可跳');
    } finally { d._meanLuma = saved; }
  });

  check('L1 守卫①：帧不可读（亮度不可测）→ 拒', async () => {
    const saved = d._meanLuma;
    d._meanLuma = async () => { throw new Error('bad frame'); };
    try {
      const g = await d._guardBaselineCapture('X1C-V171', snapFile, cleanVerdict, { printerId: 9 });
      assert.strictEqual(g.ok, false, '帧不可读应拒');
    } finally { d._meanLuma = saved; }
  });

  check('L1 守卫②：带件拒（empty===false）——force 亦不可跳（带件板 luma 再高也不能进）', async () => {
    veVerdict = { empty: false, note: '板面异常' };
    const g = await d._guardBaselineCapture('X1C-V171', snapFile, veVerdict, { printerId: 9 });
    assert.strictEqual(g.ok, false, '带件应拒');
    assert.ok(g.reason.includes('带件'), `reason=${g.reason}`);
    const gf = await d._guardBaselineCapture('X1C-V171', snapFile, veVerdict, { printerId: 9, forced: true });
    assert.strictEqual(gf.ok, false, '带件绝对拒收——force 不可跳');
  });

  check('L1 守卫④：cautious 拒（单帧可信度不足）', async () => {
    const v = { ...cleanVerdict, cautious: true, note: '板空（构图大变）' };
    const g = await d._guardBaselineCapture('X1C-V171', snapFile, v, { printerId: 9 });
    assert.strictEqual(g.ok, false, 'cautious 应拒');
    assert.ok(g.reason.includes('cautious'), `reason=${g.reason}`);
  });

  check('L1 守卫③：光照降级判空拒（lightGrayDowngraded——reason 与 cautious 区分）', async () => {
    const v = { ...cleanVerdict, cautious: true, lightGrayDowngraded: true, note: '板空（光照型灰区降级）' };
    const g = await d._guardBaselineCapture('X1C-V171', snapFile, v, { printerId: 9 });
    assert.strictEqual(g.ok, false, '降级帧应拒');
    assert.ok(g.reason.includes('lightGrayDowngraded'), `reason=${g.reason}`);
  });

  check('L1 守卫⑤：lowBed 拒（盲区件看不见）', async () => {
    const v = { ...cleanVerdict, lowBed: true };
    const g = await d._guardBaselineCapture('X1C-V171', snapFile, v, { printerId: 9 });
    assert.strictEqual(g.ok, false, 'lowBed 应拒');
    assert.ok(g.reason.includes('lowBed'), `reason=${g.reason}`);
  });

  check('L1 守卫⑥：门开拒（doorOpen 探针）；null 视为通过（闪铸无门传感器）', async () => {
    fleetStates = [{ ...FLEET[0], doorOpen: true }];
    const gOpen = await d._guardBaselineCapture('X1C-V171', snapFile, cleanVerdict, { printerId: 9 });
    assert.strictEqual(gOpen.ok, false, '门开应拒');
    assert.ok(gOpen.reason.includes('舱门'), `reason=${gOpen.reason}`);
    fleetStates = [{ ...FLEET[0], doorOpen: null }];
    const gNull = await d._guardBaselineCapture('X1C-V171', snapFile, cleanVerdict, { printerId: 9 });
    assert.strictEqual(gNull.ok, true, 'doorOpen=null（无传感器）视为通过');
    fleetStates = FLEET;
  });

  check('L1 守卫⑦：取件闸在挂拒——闸清后放行', async () => {
    d.receiptHold.set(9, 'R-GUARD-1');
    try {
      const g = await d._guardBaselineCapture('X1C-V171', snapFile, cleanVerdict, { printerId: 9 });
      assert.strictEqual(g.ok, false, '闸在挂应拒');
      assert.ok(g.reason.includes('取件闸'), `reason=${g.reason}`);
    } finally { d.receiptHold.delete(9); }
    const gFree = await d._guardBaselineCapture('X1C-V171', snapFile, cleanVerdict, { printerId: 9 });
    assert.strictEqual(gFree.ok, true, '无闸应过');
  });

  check('L1 守卫：灰区拒（有基准 fail-closed）；首采（firstBaseline）灰区放行', async () => {
    veVerdict = { empty: null, note: '灰区' };
    const g = await d._guardBaselineCapture('X1C-V171', snapFile, veVerdict, { printerId: 9 });
    assert.strictEqual(g.ok, false, '有基准灰区应拒');
    assert.ok(g.reason.includes('灰区'), `reason=${g.reason}`);
    const gFirst = await d._guardBaselineCapture('X1C-V171', snapFile, veVerdict, { printerId: 9, firstBaseline: true });
    assert.strictEqual(gFirst.ok, true, '首采灰区是预期态（V2 无基准只回强有件否决）');
  });

  check('L1 守卫：判定链异常拒（自动口 fail-closed）；force 口放行（软判据跳过语义保留）', async () => {
    const thrower = { ...veStub, analyzeBedPlate: async () => { throw new Error('判定链炸了'); } };
    require.cache[veCache].exports = thrower;
    const g = await d._guardBaselineCapture('X1C-V171', snapFile, null, { printerId: 9 });
    assert.strictEqual(g.ok, false, '判定链异常应拒（fail-closed）');
    assert.ok(g.reason.includes('判定链异常'), `reason=${g.reason}`);
    const gf = await d._guardBaselineCapture('X1C-V171', snapFile, null, { printerId: 9, forced: true });
    assert.strictEqual(gf.ok, true, 'force 口判定链异常放行（现场人工兜底语义保留）');
    require.cache[veCache].exports = veStub;
  });

  check('L1 守卫：force 口软判据跳过（cautious 帧可强采，暗帧/带件除外）', async () => {
    const v = { ...cleanVerdict, cautious: true };
    const g = await d._guardBaselineCapture('X1C-V171', snapFile, v, { printerId: 9, forced: true });
    assert.strictEqual(g.ok, true, 'force 跳过 cautious（保留既有强采语义）');
    d.receiptHold.set(9, 'R-GUARD-2');
    try {
      const gGate = await d._guardBaselineCapture('X1C-V171', snapFile, cleanVerdict, { printerId: 9, forced: true });
      assert.strictEqual(gGate.ok, true, 'force 跳过闸态软判据');
    } finally { d.receiptHold.delete(9); }
  });

  // ============ L1.3 fallback 路径不重采（端到端 acknowledgeReceipt） ============
  console.log('\n— L1.3 像素 fallback 判空：摘闸照旧、一律不重采 —');

  check('fallback 判空：摘闸放行语义保持，但 saveBaseline/候选都不发生', async () => {
    d.receiptHold.set(9, 'R-FB-1');
    snapResult = { ok: true, path: snapFile };
    veVerdict = null; // 桩 analyzeBedPlate 返 null → 走像素 fallback
    const saveBefore = saveCalls.length;
    const ack = await d.acknowledgeReceipt('R-FB-1');
    assert.strictEqual(ack.queueResumed, true, 'fallback 判空摘闸放行（回执确认场景语义保持）');
    assert.strictEqual(d.receiptHold.has(9), false, '闸已摘');
    assert.strictEqual(saveCalls.length, saveBefore, 'fallback 判空绝不 saveBaseline');
    assert.strictEqual(d._baselineCandidate, null, 'fallback 判空不登记候选基准');
  });

  check('差分判空（非 fallback）：过守卫登记候选——不再直接 saveBaseline', async () => {
    d.receiptHold.set(9, 'R-OK-1');
    snapResult = { ok: true, path: snapFile };
    veVerdict = cleanVerdict;
    const saveBefore = saveCalls.length;
    const ack = await d.acknowledgeReceipt('R-OK-1');
    assert.strictEqual(ack.queueResumed, true, '差分判空摘闸放行');
    assert.strictEqual(saveCalls.length, saveBefore, '判空不再直接 saveBaseline（单帧不当基准）');
    assert.ok(d._baselineCandidate, '判空过守卫 → 登记候选基准');
    assert.strictEqual(d._baselineCandidate.path, snapFile, '候选=判定同源帧');
    assert.strictEqual(d._baselineCandidate.printerId, 9, '候选带机 id');
    d._baselineCandidate = null; // 清理供后续用例
  });

  // ============ L2.3/L2.4 候选→复核 commit/丢弃双路径 ============
  console.log('\n— L2.4 候选基准复核器：commit/丢弃双路径 —');

  const CAND_DUE = () => ({ printerId: 9, printerName: 'X1C-V171', path: snapFile, capturedAt: Date.now() - 11 * 60 * 1000 });
  let snapBestCalls = 0;

  check('复核窗未到（capturedAt 刚登记）→ 不拍不判，候选保留', async () => {
    d._baselineCandidate = { ...CAND_DUE(), capturedAt: Date.now() };
    d._snapBestView = async () => { snapBestCalls++; return { ok: true, path: freshFile }; };
    await d.sweepBaselineCandidate();
    assert.strictEqual(snapBestCalls, 0, '复核窗（10min）未到不得现拍');
    assert.ok(d._baselineCandidate, '候选保留');
    d._baselineCandidate = null;
  });

  check('复核前置不满足：打印中（RUNNING）→ 候选保留', async () => {
    d._baselineCandidate = CAND_DUE();
    fleetStates = [{ ...FLEET[0], gcodeState: 'RUNNING' }];
    await d.sweepBaselineCandidate();
    assert.strictEqual(snapBestCalls, 0, '非静止不得现拍');
    assert.ok(d._baselineCandidate, '暂态前置——候选保留');
    fleetStates = FLEET;
    d._baselineCandidate = null;
  });

  check('复核前置不满足：取件闸在挂 → 候选保留', async () => {
    d._baselineCandidate = CAND_DUE();
    d.receiptHold.set(9, 'R-HOLD-1');
    try {
      await d.sweepBaselineCandidate();
      assert.strictEqual(snapBestCalls, 0, '闸在挂不得现拍（板面状态未清）');
      assert.ok(d._baselineCandidate, '候选保留');
    } finally { d.receiptHold.delete(9); }
    d._baselineCandidate = null;
  });

  check('复核前置不满足：门开 → 候选保留', async () => {
    d._baselineCandidate = CAND_DUE();
    fleetStates = [{ ...FLEET[0], doorOpen: true }];
    await d.sweepBaselineCandidate();
    assert.strictEqual(snapBestCalls, 0, '门开不得现拍');
    assert.ok(d._baselineCandidate, '候选保留');
    fleetStates = FLEET;
    d._baselineCandidate = null;
  });

  check('复核拍照失败（复核链自身故障）→ 不烧候选，保留下一轮再核', async () => {
    d._baselineCandidate = CAND_DUE();
    d._snapBestView = async () => ({ ok: false, error: 'stub 拍照失败' });
    const saveBefore = saveCalls.length;
    await d.sweepBaselineCandidate();
    assert.ok(d._baselineCandidate, '拍照失败=暂态，候选保留');
    assert.strictEqual(saveCalls.length, saveBefore, '不 commit');
    d._baselineCandidate = null;
  });

  check('复核绿：现拍帧判空过守卫 → commit 入库（复核帧=入库素材）+ 候选清空', async () => {
    d._baselineCandidate = CAND_DUE();
    d._snapBestView = async () => { snapBestCalls++; return { ok: true, path: freshFile }; };
    veVerdict = cleanVerdict;
    const saveBefore = saveCalls.length;
    await d.sweepBaselineCandidate();
    assert.ok(snapBestCalls > 0, '复核窗到期必须现拍一帧');
    assert.strictEqual(saveCalls.length, saveBefore + 1, '复核绿 → saveBaseline commit 一次');
    assert.strictEqual(saveCalls[saveCalls.length - 1].n, 'X1C-V171', 'commit 到候选机');
    assert.strictEqual(saveCalls[saveCalls.length - 1].buf, 'FRESH-JPEG-BYTES', '入库素材=复核现拍帧（不是候选旧帧）');
    assert.strictEqual(d._baselineCandidate, null, 'commit 后候选清空');
  });

  check('复核红：现拍帧判有件 → 丢弃候选（带件板 10 分钟后仍带件=误采兜底）', async () => {
    d._baselineCandidate = CAND_DUE();
    d._snapBestView = async () => ({ ok: true, path: freshFile });
    veVerdict = { empty: false, note: '板面异常（差分——超出空板基准）' };
    const saveBefore = saveCalls.length;
    await d.sweepBaselineCandidate();
    assert.strictEqual(saveCalls.length, saveBefore, '复核红绝不 commit');
    assert.strictEqual(d._baselineCandidate, null, '复核红 → 丢弃候选');
  });

  check('复核灰：现拍帧灰区/判定不可用 → 丢弃候选+留痕', async () => {
    d._baselineCandidate = CAND_DUE();
    veVerdict = { empty: null, note: '灰区' };
    await d.sweepBaselineCandidate();
    assert.strictEqual(d._baselineCandidate, null, '灰帧 → 丢弃候选（单帧可信度不足）');
    d._baselineCandidate = null;
  });

  check('L2.3 摘闸分支钩子：复查轮（sweepVisualPending）判空过守卫 → 登记候选', async () => {
    d.receiptHold.set(9, 'R-SW-1');
    d.visualPending.set('R-SW-1', {
      printerId: 9, printerName: 'X1C-V171',
      at: Date.now() - 40 * 60 * 1000, remindCount: 1,
      lastRemindAt: Date.now() - 10 * 60 * 1000, lastRecheckAt: Date.now() - 31 * 60 * 1000,
    });
    const recheckFile = path.join(os.tmpdir(), `bambu-test-bl-recheck-${process.pid}.jpg`);
    fs.writeFileSync(recheckFile, Buffer.from('RECHECK-FRAME'));
    d._snapBestView = async () => ({ ok: true, path: recheckFile });
    veVerdict = cleanVerdict;
    const saveBefore = saveCalls.length;
    d.sweepVisualPending();
    await waitUntil(() => d._baselineCandidate && d._baselineCandidate.path === recheckFile, '复查判空候选登记');
    assert.strictEqual(d.receiptHold.has(9), false, '复查判空摘闸放行照旧');
    assert.strictEqual(saveCalls.length, saveBefore, '复查判空不再直接 saveBaseline');
    d.visualPending.delete('R-SW-1');
    d._baselineCandidate = null;
  });

  check('L2.3 摘闸分支钩子：复查轮判空来自像素判定（V2 灰区退回）→ 摘闸照旧、不作候选', async () => {
    d.receiptHold.set(9, 'R-SW-2');
    d.visualPending.set('R-SW-2', {
      printerId: 9, printerName: 'X1C-V171',
      at: Date.now() - 40 * 60 * 1000, remindCount: 0,
      lastRemindAt: Date.now() - 10 * 60 * 1000, lastRecheckAt: Date.now() - 31 * 60 * 1000,
    });
    d._snapBestView = async () => ({ ok: true, path: snapFile });
    veVerdict = { empty: null, note: '灰区（V2 退回）' }; // V2 灰区不顶掉像素判定 → 像素判空摘闸
    const saveBefore = saveCalls.length;
    d.sweepVisualPending();
    await waitUntil(() => d.receiptHold.has(9) === false, '像素判空摘闸');
    await new Promise((r) => setTimeout(r, 120)); // 摘闸分支同步跑完再断言候选
    assert.strictEqual(d.receiptHold.has(9), false, '像素判空摘闸放行（既有语义保持）');
    assert.strictEqual(saveCalls.length, saveBefore, '像素判定不 saveBaseline');
    assert.strictEqual(d._baselineCandidate, null, '像素判定不登记候选');
    d.visualPending.delete('R-SW-2');
  });

  check('statePayload 随档：候选进 payload（内存+落盘双向）', async () => {
    d._baselineCandidate = CAND_DUE();
    const payload = JSON.parse(JSON.stringify(d.statePayload()));
    assert.strictEqual(payload.baselineCandidate.printerId, 9, 'payload 含候选');
    assert.strictEqual(payload.baselineCandidate.path, snapFile, '候选帧路径随档');
    d._baselineCandidate = null;
  });

  // ============ 源码锚（接线/收口防漂移） ============
  console.log('\n— 源码锚（接线收口钉死） —');
  const read = (p) => fs.readFileSync(path.join(__dirname, p), 'utf8');
  const accSrc = read('../src/services/dispatch/acceptance.js') + read('../src/services/dispatch/visual-chain.js'); // v176 二拆：视觉链方法允许在新域文件
  const veSrc = read('../src/services/visualEvidence.js');
  const dispSrc = read('../src/services/dispatcher.js');
  const printersSrc = read('../src/routes/printers.js');

  check('源码锚：acceptance 四方法在位 + 直采收口（saveBaseline 只在 _commitBaseline 本体）', () => {
    assert.ok(accSrc.includes('proto._guardBaselineCapture = async function'), '守卫方法');
    assert.ok(accSrc.includes('proto._commitBaseline = function'), '入库统一口（v171c 扩展位）');
    assert.ok(accSrc.includes('proto._setBaselineCandidate = function'), '候选登记');
    assert.ok(accSrc.includes('proto.sweepBaselineCandidate = async function'), '候选复核器');
    // 收口判据：确认/复查两摘闸分支的 saveBaseline 直调必须绝迹（按方法段切片）；
    // 唯一调用只许在 _commitBaseline 本体（v171c 多域扩展开口）
    const confirmSeg = accSrc.slice(accSrc.indexOf('proto.acknowledgeReceipt'), accSrc.indexOf('proto.resolveVisual'));
    const sweepSeg = accSrc.slice(accSrc.indexOf('proto.sweepVisualPending'), accSrc.indexOf('proto.holdQueue'));
    assert.ok(!confirmSeg.includes('saveBaseline('), '确认链不得直采（候选复核制接管）');
    assert.ok(!sweepSeg.includes('saveBaseline('), '复查链不得直采（候选复核制接管）');
    const commitSeg = accSrc.slice(accSrc.indexOf('proto._commitBaseline'), accSrc.indexOf('proto._setBaselineCandidate'));
    assert.ok(commitSeg.includes('ve.saveBaseline('), '入库口本体保留唯一 saveBaseline 调用');
  });

  check('源码锚：绝对判据文案（暗帧/带件 force 亦不可跳）+ 软判据 force 跳过语义', () => {
    assert.ok(accSrc.includes('带件板 luma 再高也不能进基准库'), '带件绝对拒文案');
    assert.ok(accSrc.includes('暗帧绝对拒收'), '暗帧绝对拒注释');
    assert.ok(accSrc.includes('软判据跳过'), 'force 软判据跳过');
  });

  check('源码锚：两摘闸分支都不直接 saveBaseline（候选钩子+像素来源标记）', () => {
    assert.ok((accSrc.match(/不作基准候选/g) || []).length >= 2, '确认+复查两分支的像素来源拒入文案');
    assert.ok(accSrc.includes('pixelFallback'), '确认链像素来源标记');
    assert.ok(accSrc.includes('pixelVerdict'), '复查链像素来源标记');
    assert.ok(accSrc.includes('VISUAL_BASELINE_CANDIDATE_MS'), '复核窗 env');
  });

  check('源码锚：visualEvidence 老化检测 + aged 不接管「无干净基准」路径', () => {
    assert.ok(veSrc.includes('VISUAL_BASELINE_MAX_AGE_MS'), '老化 env');
    assert.ok(veSrc.includes('基准已超龄'), 'note 超龄提示');
    assert.ok(veSrc.includes('aged 超龄不进本路径'), 'aged≠缺失（无干净基准路径不接管）');
  });

  check('源码锚：dispatcher 候选字段随档 + receiptTtlTimer 接线', () => {
    assert.ok(dispSrc.includes('baselineCandidate: this._baselineCandidate || null'), 'statePayload 候选字段');
    assert.ok(dispSrc.includes('data.baselineCandidate && typeof data.baselineCandidate === \'object\''), 'restoreState 恢复');
    assert.ok(dispSrc.includes('this.sweepBaselineCandidate().catch'), 'receiptTtlTimer 接线');
  });

  check('源码锚：printers 人工口走守卫+统一入库口，暗帧拒收绝对化', () => {
    assert.ok(printersSrc.includes('dispatcher._guardBaselineCapture(fleet.name, r.path'), '人工口统一守卫');
    assert.ok(printersSrc.includes('dispatcher._commitBaseline(fleet.name, r.path)'), '人工口统一入库口（v171c）');
    assert.ok(!printersSrc.includes('darkBaseline && !forced'), '暗帧拒收不再被 force 跳过（绝对化）');
    assert.ok(printersSrc.includes('暗帧拒收不可跳'), '绝对化注释在位');
  });

  for (const [name, fn] of checks) {
    try { await fn(); pass++; console.log(`✓ ${name}`); }
    catch (err) { fail++; console.error(`✗ ${name}\n    ${err.message}`); process.exitCode = 1; }
  }
  console.log(`\nv171 基准自标定批: ${pass} 通过 / ${fail} 失败`);
  if (fail) process.exit(1);
}
main().catch((err) => { console.error(err); process.exit(1); });
