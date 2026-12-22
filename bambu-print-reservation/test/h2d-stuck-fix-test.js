'use strict';

/**
 * v194 修复批测试（H2D 卡住曼波 003 单三缺陷，12-20 实案）：
 *   缺陷① 持闸候补选错机——matching.js holdEntry 必须优先任务目标机
 *        （assignedPrinter / 本单自身恢复闸），目标机不可收尾才退回全队搜索。
 *   v204（12-23）：指定机单据不得回退全队验别人板（002 实案轨迹混入 A1mini 判定）——目标机没挂闸/挂闸不可收尾时保持排队，由目标机自己的轮次触发。
 *   缺陷② 相机看不到板面 → 抬 Z 无效 → 误报「板面有件」死循环——acceptance 三处
 *        消费点（发单验收/确认链/external 放行）识别「lifted 且无可见帧」转「板面
 *        不可见 → 人工」：闸保持（不放行），但绝不把「看不见」当「有件」误报。
 *   缺陷③ 机队「关联正常但不可达」巡检——fleetReachability.js：N 轮失败+复核全败
 *        才判不可达；在打的机不出踢建议；默认关闭；只出可执行命令块不自动踢。
 * 用法：node test/h2d-stuck-fix-test.js
 */

const os = require('os');
const fs = require('fs');
const path = require('path');
const __testTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bambu-test-v194-h2dfix-'));
// 测试环境隔离（同 ops-test 纪律：阻断真机连接与真实数据文件）
process.env.RESERVATIONS_STORE_FILE = path.join(__testTmp, 'res');
process.env.PRINTER_HOSTS = '';
process.env.PRINTER_ACCESS_CODES = 't1,t2';
process.env.PRINTER_SERIALS = 'S1,S2';
process.env.PRINTER_NAMES = 'H2D,A1mini';
process.env.PRINTER_MODELS = 'H2D,A1 mini';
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

const assert = require('assert');

let passed = 0, failed = 0;
const cases = [];
// 全部用例串行执行：async 用例会挂起让位，模块级补丁（printerManager/visualEvidence/
// process.env）在用例间共享——并发推进会互相串台（首跑实测踩过：巡检共享态互相污染）
function t(name, fn) { cases.push({ name, fn }); }

async function runAll() {
  for (const { name, fn } of cases) {
    try {
      const r = fn();
      if (r && typeof r.then === 'function') await r;
      passed++; console.log(`  ✓ ${name}`);
    } catch (err) { failed++; console.error(`  ✗ ${name}\n    ${err.message}`); process.exitCode = 1; }
  }
  console.log(`\n${passed} 通过, ${failed} 失败`);
  process.exit(failed > 0 ? 1 : 0);
}

const printerManager = require('../src/printer/manager');
const { installMatching } = require('../src/services/dispatch/matching');
const { installAcceptance } = require('../src/services/dispatch/acceptance');
const reachability = require('../src/services/fleetReachability');
const visualEvidence = require('../src/services/visualEvidence');

// ============================================================
// 缺陷①：持闸候补优先目标机
// ============================================================
console.log('— 缺陷①：holdEntry 优先任务目标机（003 指定 H2D 实案回放） —');

/** 搭最小假 dispatcher（只驱动 match() 的 holdEntry 路径） */
function makeMatchFixture({ queue, gates, fleet, registry, probeCapture }) {
  const fake = {};
  installMatching(fake, {
    announce: () => {},
    storeSafe: (fn) => { try { fn(); } catch { /* 测试桩 */ } },
    rgbToHex: (rgb) => rgb,
    notifyReviewersDm: () => {},
  });
  fake.queue = queue;
  fake.receiptHold = new Map(gates);
  fake.printing = new Map();
  fake.dispatching = new Set();
  fake.storageHold = new Map();
  fake.externalBusy = new Map();
  fake.givenUp = new Map();
  fake.reconcileLostAck = () => false;
  fake.matchPrinter = () => null; // 强制走 !result 的持闸候补分支
  fake.findAnyMatch = () => null;
  fake.notifyMaterialMissing = () => {};
  fake.dispatch = async () => {};
  fake.trigger = () => {};
  fake._acceptanceOnDispatch = (pid, rid) => {
    (probeCapture || (probeCapture = [])).push([String(pid), rid]);
    return Promise.resolve();
  };
  printerManager.getAvailablePrinters = () => registry;
  printerManager.getApiStates = () => fleet;
  printerManager.getAllPrinterStates = () => registry;
  return fake;
}

// 实案拓扑：A1mini(id=4) FAILED 残留态持闸（可收尾，Map 遍历序在前）、
// H2D(id=1) external 直打闸（空闲可收尾）——旧代码 find() 会先命中 A1mini
const FLEET_003 = [
  { id: 1, name: 'H2D', status: '空闲', gcodeState: 'IDLE', stateStale: false },
  { id: 4, name: 'A1mini', status: '故障', gcodeState: 'FAILED', activeTask: null, progress: 0, nozzleTemp: 30, nozzleTargetTemp: 0, stateStale: false },
];
const REGISTRY_003 = [
  { id: 1, name: 'H2D', model: 'H2D', autoDispatch: true, status: '空闲' },
  { id: 4, name: 'A1mini', model: 'A1 mini', autoDispatch: true, status: '故障' },
];

t('指定单：闸候补必须验目标机 H2D，不许被遍历序在前的 A1mini 抢走', async () => {
  const capture = [];
  const fake = makeMatchFixture({
    queue: [{ recordId: 'R20261220-003', fileName: 'demo.stl', assignedPrinter: 'H2D' }],
    // Map 插入序：A1mini 在前（旧代码 find() 第一个命中它=实案病灶）
    gates: [[4, 'R-旧单'], [1, 'external-mxvo40o2']],
    fleet: FLEET_003,
    registry: REGISTRY_003,
    probeCapture: capture,
  });
  await fake.match('test');
  assert.deepStrictEqual(capture, [['1', 'R20261220-003']], '验收必须触发在目标机 H2D（id=1）——实案里旧代码跑去验 A1mini');
});

t('v204 指定机没挂闸：不得回退全队验别人板（002 混入 A1mini 判定实案）', async () => {
  const capture = [];
  const fake = makeMatchFixture({
    queue: [{ recordId: 'R20261220-003', fileName: 'demo.stl', assignedPrinter: 'H2D' }],
    gates: [[4, 'R-旧单']], // 只有 A1mini 挂闸
    fleet: FLEET_003,
    registry: REGISTRY_003,
    probeCapture: capture,
  });
  await fake.match('test');
  assert.deepStrictEqual(capture, [], '指定机无闸 → 不触发任何验收（等目标机自己的轮次），绝不验 A1mini 的板');
});

t('v204 指定机挂闸但不可收尾（打印中）：同样不得回退全队验别人板', async () => {
  const capture = [];
  const fake = makeMatchFixture({
    queue: [{ recordId: 'R20261220-003', fileName: 'demo.stl', assignedPrinter: 'H2D' }],
    gates: [[1, 'external-x'], [4, 'R-旧单']],
    fleet: [
      { id: 1, name: 'H2D', status: '打印中', gcodeState: 'PRINTING', stateStale: false },
      FLEET_003[1],
    ],
    registry: REGISTRY_003,
    probeCapture: capture,
  });
  await fake.match('test');
  assert.deepStrictEqual(capture, [], 'H2D 在打不可收尾 → 保持排队，绝不回退命中 A1mini（v204）');
});

t('无指定单：本单自身恢复闸所在机优先（recover- 闸 rid=recordId）', async () => {
  const capture = [];
  const fake = makeMatchFixture({
    queue: [{ recordId: 'R-recover-9', fileName: 'demo.stl' }], // 无 assignedPrinter
    gates: [[4, 'R-recover-9'], [2, 'external-other']], // 本单恢复闸挂 A1mini（遍历序在前）
    fleet: [
      { id: 2, name: 'X1C', status: '空闲', gcodeState: 'IDLE', stateStale: false },
      FLEET_003[1],
    ],
    registry: REGISTRY_003,
    probeCapture: capture,
  });
  await fake.match('test');
  assert.deepStrictEqual(capture, [['4', 'R-recover-9']], '恢复闸目标机=闸 rid 匹配本单的那台（A1mini），不是遍历第一个可收尾机');
});

t('无指定且无自身闸：全队搜索第一个可收尾持闸机（旧行为原样）', async () => {
  const capture = [];
  const fake = makeMatchFixture({
    queue: [{ recordId: 'R-auto-1', fileName: 'demo.stl' }],
    gates: [[4, 'R-旧单'], [2, 'external-other']],
    fleet: [
      { id: 2, name: 'X1C', status: '空闲', gcodeState: 'IDLE', stateStale: false },
      FLEET_003[1],
    ],
    registry: REGISTRY_003,
    probeCapture: capture,
  });
  await fake.match('test');
  assert.deepStrictEqual(capture, [['4', 'R-auto-1']], '兜底路径命中遍历序第一个可收尾闸（A1mini 在 Map 前）');
});

t('manual- 运维闸永不触发自动验收（目标机/兜底两侧都排除）', async () => {
  const capture = [];
  const fake = makeMatchFixture({
    queue: [{ recordId: 'R20261220-003', fileName: 'demo.stl', assignedPrinter: 'H2D' }],
    gates: [[1, 'manual-ops']],
    fleet: FLEET_003,
    registry: REGISTRY_003,
    probeCapture: capture,
  });
  await fake.match('test');
  assert.deepStrictEqual(capture, [], 'manual- 闸不可自动收尾——零触发');
});

t('源码锚：目标机优先查找在位（v194 标记 + 两源解析）', () => {
  const src = fs.readFileSync('src/services/dispatch/matching.js', 'utf8');
  assert.ok(src.includes('v194（H2D 003 卡单实案 12-20，缺陷①）'), 'v194 标记');
  assert.ok(src.includes('const targetEntry'), '目标机解析');
  assert.ok(src.includes("p.name === task.assignedPrinter"), 'assignedPrinter 源');
  assert.ok(src.includes("String(hrid) === String(task.recordId)"), '恢复闸 rid 源');
  assert.ok(src.includes("[...this.receiptHold.entries()].find(holdAcceptable)"), '全队兜底保留');
});

// ============================================================
// 缺陷②：板面不可见 ≠ 板面有件（抬 Z 无效检测）
// ============================================================
console.log('— 缺陷②：抬 Z 无效（板面不可见）不误报有件 —');

t('判据回放：lifted 且无可见帧=抬 Z 无效；lifted 且有帧=正常；未抬=原路径', () => {
  const unseen = (re) => Boolean(re && re.lifted && !re.snapPath);
  assert.strictEqual(unseen({ lifted: true, liftedMm: 80, snapPath: null }), true, '抬 80mm 板面仍不可见（003 实案形态）→ unseen');
  assert.strictEqual(unseen({ lifted: true, liftedMm: 80, snapPath: null, verdict: { empty: false } }), true, '即便原判定是「有件」也不采信（看不见的画面不可判）');
  assert.strictEqual(unseen({ lifted: true, liftedMm: 40, snapPath: '/tmp/lifted.jpg' }), false, '抬 Z 后板面可见=正常复审路径');
  assert.strictEqual(unseen({ lifted: false, snapPath: null }), false, '没抬成 Z（非拓竹/不可动机械）=既有路径，不属本缺陷');
  assert.strictEqual(unseen(null), false, '无复审结果=既有路径');
});

/** 搭最小假 dispatcher 驱动 _acceptanceOnDispatch（外部直打闸=003 实案形态） */
function makeAcceptFixture({ recheckResult, snapCounter }) {
  const fake = {};
  const dmCapture = [];
  installAcceptance(fake, {
    storeSafe: (fn) => { try { fn(); } catch { /* 测试桩 */ } },
    notifyUserDm: (uid, text) => { dmCapture.push({ uid, text }); },
    isUnslicedFile: () => false,
    PICKUP_CODE_TTL_MS: 24 * 3600 * 1000,
  });
  fake.receiptHold = new Map([[1, 'external-mxvo40o2']]);
  fake.receiptHoldAt = new Map();
  fake.visualPending = new Map();
  fake.printing = new Map();
  fake.dispatching = new Set();
  fake.storageHold = new Map();
  fake.externalBusy = new Map();
  fake._externalWatchState = new Map();
  fake.persistState = () => {};
  fake.trigger = () => {};
  fake._gateClear = () => { throw new Error('unseen 路径绝不许摘闸'); };
  fake.releaseHold = () => { throw new Error('unseen 路径绝不许放行'); };
  fake._snapBestView = async () => {
    if (snapCounter) snapCounter.count++;
    return { ok: true, path: 'fake-snap.jpg' };
  };
  fake._recheckWithLift = async () => recheckResult;
  // 视觉判定打桩：返回「lowBed + 有件」的不可信判定（H2D 无热床画面下的旧链路产物）
  visualEvidence.analyzeBedPlate = async () => ({ empty: false, lowBed: true, note: '板面有件（画面里根本没有热床——不可信）' });
  visualEvidence.hasBaseline = () => true;
  printerManager.getApiStates = () => [{ id: 1, name: 'H2D', status: '空闲', gcodeState: 'IDLE', stateStale: false, doorOpen: null }];
  return { fake, dmCapture };
}

t('发单验收：抬 Z 无效 → 闸保持（不放行）+ 不进有件分支 + 重验节流拉长', async () => {
  const { fake } = makeAcceptFixture({
    recheckResult: { verdict: { empty: false, lowBed: true, note: '板面有件（不可信）' }, lifted: true, liftedMm: 80, snapPath: null },
  });
  await fake._acceptanceOnDispatch(1, 'R20261220-003');
  assert.strictEqual(fake.receiptHold.get(1), 'external-mxvo40o2', '板面不可见=状态未知，闸必须保持（不许当空板放行）');
  const st = fake._externalWatchState.get(1);
  assert.ok(st, 'watch 状态在');
  assert.ok(st.acceptRetryBlockUntil > Date.now(), '重验节流已拉长（省 Z 轴空转）');
  assert.strictEqual(st.occupiedStreakAt, null, '不得进「有件滞留」周期（那是有件话术）');
  assert.strictEqual(st.grayStreak, 0, '灰区连判计数清零');
  assert.ok(st.lastUnseenDmAt, '升级 DM 节流锚已记（12h 内不重发）');
});

t('对照：抬 Z 后板面可见且判有件 → 原有件分支照旧（闸保持+滞留锚）', async () => {
  const { fake } = makeAcceptFixture({
    recheckResult: { verdict: { empty: false, lowBed: false, note: '板面有件（抬 Z 后可见帧判定）' }, lifted: true, liftedMm: 40, snapPath: '/tmp/lifted.jpg' },
  });
  await fake._acceptanceOnDispatch(1, 'R20261220-003');
  assert.strictEqual(fake.receiptHold.get(1), 'external-mxvo40o2', '真有件照旧闸保持');
  const st = fake._externalWatchState.get(1);
  assert.ok(st.occupiedStreakAt, '有件滞留锚照常打点（v180 行为不变）');
  assert.strictEqual(st.lastUnseenDmAt, undefined, '不进 unseen 升级');
});

t('VISUAL_ACCEPT_SKIP_<机名>=1：自动验收直接跳过（不拍照不抬 Z）', async () => {
  const snapCounter = { count: 0 };
  const { fake } = makeAcceptFixture({
    recheckResult: { verdict: null, lifted: false },
    snapCounter,
  });
  process.env.VISUAL_ACCEPT_SKIP_H2D = '1';
  try {
    await fake._acceptanceOnDispatch(1, 'R20261220-003');
  } finally {
    delete process.env.VISUAL_ACCEPT_SKIP_H2D;
  }
  assert.strictEqual(snapCounter.count, 0, '排除开关生效：不开灯不拍照不抬 Z');
  assert.strictEqual(fake.receiptHold.get(1), 'external-mxvo40o2', '闸保持等人工');
});

t('源码锚：三处消费点都有「抬 Z 无效」防线 + 排除开关', () => {
  const src = fs.readFileSync('src/services/dispatch/acceptance.js', 'utf8');
  const hits = src.split('re.lifted && !re.snapPath').length - 1;
  assert.ok(hits >= 3, `三处消费点（发单验收/确认链/external 放行）都要有 unseen 防线，实际 ${hits} 处`);
  assert.ok(src.includes('VISUAL_ACCEPT_SKIP_'), 'per-printer 排除开关');
  assert.ok(src.includes('板面不可见'), '人话文案（板面不可见）');
  assert.ok(src.includes('绝不无证据放行') || src.includes('不许当空板'), '安全边界注释（不许看不见就放行）');
  assert.ok(!src.includes('看不见就当空板'), '不许出现「看不见当空板放行」语义');
});

// ============================================================
// 缺陷③：机队「关联正常但不可达」巡检
// ============================================================
console.log('— 缺陷③：fleetReachability 巡检（默认关 / 明确不可达才建议 / 跳过打印中） —');

function makeSweepDeps({ probeResult, fleet, dispatcher = null }) {
  const emits = [];
  const logs = [];
  // 每用例独立状态 Map（async 用例并发推进，共享模块态会互相串台）
  const deps = {
    probe: async () => probeResult,
    fleet: fleet || [{ id: 5, name: 'H2D', host: '192.168.2.116', brand: 'bambu', status: '空闲', stateStale: false }],
    now: (() => { let t = 1e12; return () => (t += 60000); })(),
    sleep: async () => {},
    emit: (txt) => emits.push(txt),
    logEvent: (evt) => logs.push(evt),
    dispatcher,
    state: new Map(),
    threshold: 3,
    confirmProbes: 2,
  };
  return { deps, emits, logs };
}

t('连续 3 轮失败+复核全败 → 判明确不可达并出踢站点命令块（不自动执行）', async () => {
  const { deps, emits, logs } = makeSweepDeps({ probeResult: false });
  await reachability.runSweepRound(deps); // 第 1 轮失败
  await reachability.runSweepRound(deps); // 第 2 轮失败
  await reachability.runSweepRound(deps); // 第 3 轮失败 → 复核 2 连败 → 判定+建议
  const block = emits.join('\n');
  assert.ok(block.includes('del_client'), '建议块必须含 ubus del_client 命令（运维在 4A 执行）');
  assert.ok(block.includes('192.168.2.116'), '命令块带目标机 IP');
  assert.ok(block.includes('ip neigh show 192.168.2.116'), '无已知 MAC 时给 ip neigh 现查步骤');
  assert.ok(logs.some((l) => l.event === 'probe-fail'), '逐轮失败留审计');
  assert.ok(logs.some((l) => l.event === 'declared-unreachable'), '判定事件留审计');
  assert.ok(logs.some((l) => l.event === 'kick-suggested'), '建议事件留审计（谁被建议踢、为什么）');
  assert.ok(logs.every((l) => !l.event || l.printer === 'H2D'), '日志记录机名');
  // 建议只出现一次：持续失败期间默认 1h 才重发
  const before = emits.length;
  await reachability.runSweepRound(deps);
  assert.strictEqual(emits.length, before, '仍不可达但未到重发间隔——不刷屏');
});

t('踢后恢复 → 下一轮复测记 recovered（审计闭环：谁被踢、何时恢复）', async () => {
  const { deps, emits, logs } = makeSweepDeps({ probeResult: false });
  for (let i = 0; i < 3; i++) await reachability.runSweepRound(deps); // 判定+建议
  deps.probe = async () => true; // 运维踢完，站点重连成功
  await reachability.runSweepRound(deps);
  assert.ok(logs.some((l) => l.event === 'recovered'), '恢复事件留审计');
  assert.ok(emits.join('\n').includes('已恢复可达'), '恢复播报（控制台）');
});

t('复核有成功（瞬时抖动）→ 不判不可达、不出建议', async () => {
  const { deps, emits, logs } = makeSweepDeps({ probeResult: false });
  for (let i = 0; i < 2; i++) await reachability.runSweepRound(deps); // 第 1、2 轮失败
  // 第 3 轮主探测仍败（凑满阈值），但复核 2 连里有成功 → 瞬时抖动，不判不可达
  // （probe 是第 3 轮才重挂的，plan 序列从本轮主探测起算）
  const plan = [false, true, false];
  let call = 0;
  deps.probe = async () => plan[call++] ?? false;
  await reachability.runSweepRound(deps);
  assert.ok(!logs.some((l) => l.event === 'declared-unreachable'), '复核通过不判不可达');
  assert.strictEqual(emits.length, 0, '不出任何建议');
  assert.ok(logs.some((l) => l.event === 'confirm-flaky'), '抖动事件留审计');
});

t('正在打印的机器：探测照记，但绝不出踢站点建议（硬护栏）', async () => {
  const { deps, emits, logs } = makeSweepDeps({
    probeResult: false,
    fleet: [{ id: 5, name: 'H2D', host: '192.168.2.116', brand: 'bambu', status: '打印中', stateStale: false }],
  });
  for (let i = 0; i < 3; i++) await reachability.runSweepRound(deps);
  const block = emits.join('\n');
  assert.ok(block.includes('正在打印'), '在打机只提示不出命令');
  assert.ok(!block.includes('del_client'), '在打机绝不给踢命令（会断连接打断打印）');
  assert.ok(logs.some((l) => l.event === 'kick-skipped-printing'), '跳过原因留审计');
});

t('引擎在打（printing/externalBusy）同样跳过建议（fleet 状态之外的双保险）', async () => {
  const dispatcherStub = {
    printing: new Map([[5, { recordId: 'R-x' }]]),
    externalBusy: new Map(),
  };
  const { deps, emits } = makeSweepDeps({ probeResult: false, dispatcher: dispatcherStub });
  for (let i = 0; i < 3; i++) await reachability.runSweepRound(deps);
  assert.ok(!emits.join('\n').includes('del_client'), '引擎在打照样不出踢命令');
});

t('报文停滞（stateStale）的建议文案与「单播黑洞」分措辞', async () => {
  const { deps, emits, logs } = makeSweepDeps({
    probeResult: false,
    fleet: [{ id: 5, name: 'H2D', host: '192.168.2.116', brand: 'bambu', status: '故障', stateStale: true }],
  });
  for (let i = 0; i < 3; i++) await reachability.runSweepRound(deps);
  const block = emits.join('\n');
  assert.ok(block.includes('整机失联'), '报文也停滞=整机失联措辞（踢站点大概率无效）');
  assert.ok(logs.some((l) => l.event === 'declared-unreachable' && l.stateFresh === false), '判定日志区分 stateFresh');
});

t('端口分派：拓竹探 8883（MQTT）、闪铸探 8899（控制口）', () => {
  assert.strictEqual(reachability.probePortFor({ brand: 'bambu' }), 8883);
  assert.strictEqual(reachability.probePortFor({ brand: 'flashforge' }), 8899);
  assert.strictEqual(reachability.probePortFor({}), 8883, '未知品牌按拓竹口径');
});

t('总开关默认关闭：不设 env 不起定时器；开启后可停', () => {
  delete process.env.FLEET_REACHABILITY_SWEEP;
  assert.strictEqual(reachability.startFleetReachabilitySweep(), false, '默认必须关闭（曼波决定何时开）');
  process.env.FLEET_REACHABILITY_SWEEP = '1';
  let started = false;
  try {
    started = reachability.startFleetReachabilitySweep();
    assert.strictEqual(started, true, '显式开启后启动');
  } finally {
    reachability.stopFleetReachabilitySweep();
    delete process.env.FLEET_REACHABILITY_SWEEP;
  }
});

t('已知 MAC（env FLEET_MAC_<机名>）直接嵌入命令', () => {
  process.env.FLEET_MAC_H2D = '9c:9d:07:14:e0:40';
  try {
    const txt = reachability.kickSuggestion(
      { name: 'H2D', host: '192.168.2.116', brand: 'bambu' },
      { rounds: 3, confirmFails: 2, stateFresh: true },
    );
    assert.ok(txt.includes('"addr":"9c:9d:07:14:e0:40"'), '已知 MAC 直接嵌入 del_client');
    assert.ok(!txt.includes('ip neigh'), '已知 MAC 不再需要现查步骤');
  } finally {
    delete process.env.FLEET_MAC_H2D;
  }
});

t('接线锚：index.js 启动序列挂了巡检（默认关）', () => {
  const src = fs.readFileSync('src/index.js', 'utf8');
  assert.ok(src.includes("require('./services/fleetReachability').startFleetReachabilitySweep()"), 'index.js 接线');
});

// ============================================================
runAll();

