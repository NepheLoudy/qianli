'use strict';

/**
 * v195 升板方向/幅度可配置化测试（H2D 12-21 生产实测标定驱动）：
 *   ① resolveLiftPlan 纯函数——H2D 默认负方向（−40×3 共 120mm）、其余机型历史正方向
 *      （+40×2）、env 逐机覆盖（VISUAL_LIFT_DIR/MM/STEPS_<机名>）。
 *   ② 单一真源静态锚——两处抬升逻辑（_snapBestView/_recheckWithLift）共用同一配置，
 *      不许再出现第二份 [40, 40] 常量。
 *   ③ 归位对称（行为）——抬 N 步回 N 步、方向取反、总位移归零；中途失败重试只回
 *      剩余量（绝不超回）；moveAxis 单发 ≤100mm 上限不被击穿（3 步 120mm 分步回滚）。
 *   ④ 巡检抬板门禁三分支（canLiftForInspect）——闸机可抬 / 在打机不可抬 /
 *      manual- 运维闸不可抬。
 * 用法：node test/h2d-lift-config-test.js（纯逻辑不连真机；升板节拍含 2.5s/步等待，
 * 全程约 15s）
 */

const os = require('os');
const fs = require('fs');
const path = require('path');
const __testTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bambu-test-v195-lift-'));
// 测试环境隔离（同 h2d-stuck-fix-test 纪律：阻断真机连接与真实数据文件）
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

const assert = require('assert');

let passed = 0, failed = 0;
const cases = [];
// 全部用例串行执行（同 h2d-stuck-fix-test：模块级补丁在用例间共享，并发会串台）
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
const { installVisualChain } = require('../src/services/dispatch/visual-chain');
const { resolveLiftPlan, canLiftForInspect } = require('../src/services/dispatch/lift-config');
const visualEvidence = require('../src/services/visualEvidence');

// ============================================================
// ① resolveLiftPlan 纯函数：H2D 默认负向 / 其余机型历史正方向 / env 覆盖
// ============================================================
console.log('— ① 升板配置纯函数（按机型生效 + env 覆盖） —');

t('H2D 生产默认：负方向 40mm×3（−40/步，共 120mm 覆盖实测入画点）', () => {
  const p = resolveLiftPlan({ id: 1, name: 'H2D', model: 'H2D', brand: 'bambu' });
  assert.strictEqual(p.dir, 1, 'dir=1（负方向＝H2D 12-21 实证方向）');
  assert.strictEqual(p.stepMm, 40, '步长 40');
  assert.strictEqual(p.steps, 3, '3 步共 120mm——实测 −120 床面完整入画');
  assert.strictEqual(p.movePerStep, -40, '每步实际下发 G1 Z-40（负方向）');
  assert.ok(p.desc.includes('负方向'), '日志描述标明负方向');
});

t('其余机型历史默认不变：正方向 40mm×2（P1S/A1mini 既有行为；X1C 已改负方向见下）', () => {
  for (const printer of [
    { name: 'P1S', model: 'P1S' },
    { name: 'A1mini', model: 'A1 mini' },
  ]) {
    const p = resolveLiftPlan(printer);
    assert.strictEqual(p.dir, -1, `${printer.name} dir=-1（历史正方向）`);
    assert.strictEqual(p.movePerStep, 40, `${printer.name} 每步 G1 Z+40`);
    assert.strictEqual(p.steps, 2, `${printer.name} 2 步`);
  }
});

t('X1C 生产默认（v240）：负方向 40mm×1 定高（calibrated=true）——完件后床沉底起点确定，固定 −40 一步无条件抬', () => {
  const p = resolveLiftPlan({ name: 'X1C', model: 'X1 Carbon' });
  assert.strictEqual(p.dir, 1, 'dir=1 负方向');
  assert.strictEqual(p.movePerStep, -40, '每步 G1 Z-40');
  assert.strictEqual(p.steps, 1, '1 步（12-29/01-01 实测一步即完整入画；基准与验收同协议）');
  assert.strictEqual(p.calibrated, true, 'v240：X1C 启用定高拍摄（旧 first-shot 基准=校准后高位帧，与完件后升板帧不同 Z 致细网格误否决）');
});

t('机名归一命中 H2D 内置标定（改名带空格/中文仍按大写剔非字母数字口径）', () => {
  const p = resolveLiftPlan({ name: 'H2D 激光', model: 'H2D' });
  assert.strictEqual(p.movePerStep, -40, '机名归一后仍命中负方向默认');
  const p2 = resolveLiftPlan({ name: '随便叫', model: 'Bambu H2D' });
  assert.strictEqual(p2.movePerStep, -40, 'model 含 H2D 也命中（机名改名时 model 兜底）');
});

t('env 逐机覆盖生效（生产回退通道）：H2D 可翻回正方向、步长步数可调', () => {
  process.env.VISUAL_LIFT_DIR_H2D = '-1';
  try {
    assert.strictEqual(resolveLiftPlan({ name: 'H2D', model: 'H2D' }).movePerStep, 40,
      'VISUAL_LIFT_DIR_H2D=-1 → 翻回历史正方向（如需覆盖可设 env 的承诺成立）');
  } finally { delete process.env.VISUAL_LIFT_DIR_H2D; }
  process.env.VISUAL_LIFT_MM_X1C = '30';
  process.env.VISUAL_LIFT_STEPS_X1C = '3';
  try {
    const p = resolveLiftPlan({ name: 'X1C', model: 'X1 Carbon' });
    assert.strictEqual(p.stepMm, 30, 'VISUAL_LIFT_MM_<机名> 生效');
    assert.strictEqual(p.steps, 3, 'VISUAL_LIFT_STEPS_<机名> 生效');
    assert.strictEqual(p.movePerStep, -30, '方向保持负（X1C 标定 dir=1）步长由 env 改 30');
  } finally {
    delete process.env.VISUAL_LIFT_MM_X1C;
    delete process.env.VISUAL_LIFT_STEPS_X1C;
  }
});

t('非法 env 值不采信（步长 >100 会被 moveAxis 单发上限拒绝、步数越界）', () => {
  process.env.VISUAL_LIFT_MM_H2D = '200';
  process.env.VISUAL_LIFT_STEPS_H2D = '0';
  try {
    const p = resolveLiftPlan({ name: 'H2D', model: 'H2D' });
    assert.strictEqual(p.stepMm, 40, '步长 200 忽略（≤100 才采信）');
    assert.strictEqual(p.steps, 3, '步数 0 忽略（≥1 才采信）');
  } finally {
    delete process.env.VISUAL_LIFT_MM_H2D;
    delete process.env.VISUAL_LIFT_STEPS_H2D;
  }
});

// ============================================================
// ② 单一真源静态锚：两处抬升逻辑共用同一配置，无第二份常量
// ============================================================
console.log('— ② 单一真源静态锚 —');

t('源码锚：_snapBestView 与 _recheckWithLift 都走 resolveLiftPlan，零份独立常量', () => {
  const vc = fs.readFileSync('src/services/dispatch/visual-chain.js', 'utf8');
  const lc = fs.readFileSync('src/services/dispatch/lift-config.js', 'utf8');
  assert.strictEqual((vc.match(/resolveLiftPlan\(printer\)/g) || []).length, 2,
    '恰好两处抬升逻辑各取一次配置（_snapBestView + _recheckWithLift）');
  assert.ok(!vc.includes('[40, 40]'), '旧「[40, 40]」硬编码常量必须清除');
  assert.ok(!vc.includes('for (const step of'), '旧步长循环形态不得残留');
  assert.ok(vc.includes("require('./lift-config')"), '配置经 lift-config 单一真源引入');
  // H2D 标定值只许出现在 lift-config.js（业务代码不散常量）
  assert.ok(lc.includes('{ match: /H2D/i, dir: 1, mm: 40, steps: 3, fixedHeight: true }'), 'H2D 内置标定在配置真源');
  assert.ok(lc.includes('{ match: /X1C/i, dir: 1, mm: 40, steps: 1, fixedHeight: true }'), 'X1C 负方向定高标定在配置真源（v233b 方向 + v240 定高）');
  assert.ok(!vc.includes('steps: 3'), 'visual-chain 不得再出现步数常量');
});

t('源码锚：负方向兼容——归位判定与 lifted 契约改 !==0（锚 >0 会让负向归位永不触发）', () => {
  const vc = fs.readFileSync('src/services/dispatch/visual-chain.js', 'utf8');
  assert.ok(!vc.includes('liftedMm > 0'), '「liftedMm > 0」旧锚必须清除（负方向 liftedMm<0）');
  assert.ok((vc.match(/liftedMm !== 0/g) || []).length >= 3, '归位触发×2 + lifted 契约全改 !==0');
  assert.ok(vc.includes('lifted: liftedMm !== 0'), 'lifted 布尔契约同步（bedUnseen 消费口径不变）');
});

// ============================================================
// ③ 归位对称（行为）：抬 N 步回 N 步、方向取反、总位移归零
// ============================================================
console.log('— ③ 归位对称行为（假 dispatcher，不连真机） —');

/**
 * 搭最小假 dispatcher 驱动升板链。moveRecorder 收集全部 moveAxis 调用；
 * verdictSeq 控制 analyzeBedPlate 逐次返回（首拍/每步判定）。
 */
function makeLiftFixture({ printerState, verdictSeq, failOnMoveIdx }) {
  const fake = {};
  installVisualChain(fake, {});
  const moves = []; // { axis, distance }——含升板与归位全部下发
  let veCall = 0;
  let moveCall = 0;
  printerManager.getPrinterState = () => printerState;
  printerManager.getApiStates = () => [printerState];
  printerManager.moveAxisOnPrinter = async (id, axis, distance) => {
    const idx = moveCall++;
    if (failOnMoveIdx != null && idx === failOnMoveIdx) throw new Error('模拟网络抖动');
    moves.push({ axis, distance }); // 只记录成功位移——失败的调用视同没动成（与归位「剩余量」语义一致）
    return { ok: true };
  };
  // 判定打桩：按序吐 verdict（第 1 次=首拍/复核帧，其后=每步升板帧）
  visualEvidence.analyzeBedPlate = async () => {
    const v = verdictSeq[Math.min(veCall++, verdictSeq.length - 1)];
    return { empty: v.empty != null ? v.empty : null, lowBed: !!v.lowBed, note: v.note || '-', features: v.features || null };
  };
  // 拍照打桩（跳过灯控/曝光等待——本测试只验机械位移协议）
  fake._snapWithLight = async (pid, name, tag) => ({ ok: true, path: `fake-${tag}.jpg` });
  return { fake, moves };
}

t('H2D 全程 lowBed：负方向 3 步（−40×3）后按步回滚（+40×3），总位移归零', async () => {
  const { fake, moves } = makeLiftFixture({
    printerState: { id: 1, name: 'H2D', model: 'H2D', brand: 'bambu', gcodeState: 'IDLE' },
    verdictSeq: [{ lowBed: true, note: '板面占比过小' }], // 每帧都 lowBed——走满 3 步
  });
  const re = await fake._recheckWithLift('H2D', 1, 't', { lowBed: true, note: '首拍 lowBed' }, false);
  // 升板段：3 步全负方向（H2D 12-21 实测方向）
  assert.deepStrictEqual(moves.slice(0, 3).map((m) => m.distance), [-40, -40, -40],
    '升板 = G1 Z-40 ×3（负方向标定）');
  // 归位段：抬 3 步回 3 步、方向取反、每步 ≤100mm（moveAxis 单发上限）
  assert.deepStrictEqual(moves.slice(3).map((m) => m.distance), [40, 40, 40],
    '归位 = +40 ×3 分步回滚（120mm 单发会被 moveAxis 上限拒绝）');
  assert.strictEqual(moves.reduce((s, m) => s + m.distance, 0), 0, '总位移必须精确归零（不留 Z 偏移）');
  assert.ok(moves.every((m) => Math.abs(m.distance) <= 100), '单发不超 moveAxis 100mm 上限');
  // bedUnseen 契约（v194 缺陷②消费口径在负方向下同样成立）
  assert.strictEqual(re.lifted, true, 'lifted=true（抬过 Z）');
  assert.strictEqual(re.liftedMm, -120, 'liftedMm 带符号累计（负方向）');
  assert.strictEqual(re.snapPath, null, '全程无可见帧 → snapPath=null（板面不可见契约）');
});

t('X1C 第一步即可见：负方向 −40 一步后回滚 +40（v233b 方向修正）', async () => {
  const { fake, moves } = makeLiftFixture({
    printerState: { id: 2, name: 'X1C', model: 'X1 Carbon', brand: 'bambu', gcodeState: 'IDLE' },
    // preVerdict 已带首拍判定（跳过首拍）——verdictSeq[0] 即第 1 步升板帧的判定：可见，提前收口
    verdictSeq: [
      { lowBed: false, empty: false, note: '升板后板面可见' },
    ],
  });
  const re = await fake._recheckWithLift('X1C', 2, 't', { lowBed: true, note: '首拍 lowBed' }, false);
  assert.deepStrictEqual(moves.map((m) => m.distance), [-40, 40], '升板 −40 一步，归位 +40 对称');
  assert.strictEqual(moves.reduce((s, m) => s + m.distance, 0), 0, '总位移归零');
  assert.strictEqual(re.lifted, true, 'lifted=true');
  assert.strictEqual(re.liftedMm, -40, '负方向累计 -40');
  assert.ok(re.snapPath, '可见帧路径返回（判定与帧同源契约）');
});

t('_snapBestView 定高拍摄（v217b）：标定机无条件抬满标定高度在满高拍——高度恒定帧才可比', async () => {
  const { fake, moves } = makeLiftFixture({
    printerState: { id: 1, name: 'H2D', model: 'H2D', brand: 'bambu', gcodeState: 'IDLE' },
    verdictSeq: [
      { lowBed: true, note: '首拍 lowBed' },
      { lowBed: false, empty: true, note: '升板一步后床面入画' }, // 旧语义此处收口（-80/-120 混用根源）
      { lowBed: false, empty: true, note: '满高帧' }, // v217b：继续抬满，最终帧=满高
    ],
  });
  const snap = await fake._snapBestView(1, 'H2D', 'best');
  assert.ok(snap.ok, '取图成功');
  assert.deepStrictEqual(moves.map((m) => m.distance), [-40, -40, -40, 40, 40, 40],
    'v217b 定高：无条件抬满 3 步（-120），归位对称 +40×3——高度恒定=帧可比');
  assert.strictEqual(moves.reduce((s, m) => s + m.distance, 0), 0, '总位移归零');
});

t('归位中途失败：重试只回剩余量，绝不超回（分步保进度）', async () => {
  // 升板 3 步后，归位第 2 分步失败一次——重试必须从剩余 −80 继续回，不得重发全量
  const { fake, moves } = makeLiftFixture({
    printerState: { id: 1, name: 'H2D', model: 'H2D', brand: 'bambu', gcodeState: 'IDLE' },
    verdictSeq: [{ lowBed: true, note: '全程 lowBed' }],
    failOnMoveIdx: 4, // 0-2 升板；3=归位第 1 步（成功）；4=归位第 2 步（失败一次）
  });
  const re = await fake._recheckWithLift('H2D', 1, 't', { lowBed: true, note: '首拍 lowBed' }, false);
  assert.strictEqual(re.liftedMm, -120, '升板 3 步累计 −120');
  // 升板 −40×3；归位第 1 步 +40（成功）、第 2 步抛错（未动成，不记录）→ 重试从剩余
  // −80 续回 +40+40——全程只回了 3 步的量，无超回
  assert.deepStrictEqual(moves.map((m) => m.distance), [-40, -40, -40, 40, 40, 40],
    '失败后重试从剩余量续回（-120+40 后失败 → 重试 +40+40 归零），无超回');
  assert.strictEqual(moves.reduce((s, m) => s + m.distance, 0), 0,
    '全部成功位移总和归零');
});

// ============================================================
// ④ 巡检抬板门禁三分支：闸机可抬 / 在打机不可抬 / manual- 闸不可抬
// ============================================================
console.log('— ④ 巡检抬板门禁三分支（v195 修订） —');

t('闸机（板面待确认）允许抬板复查：单据闸 / external 闸 / recover- 闸', () => {
  assert.strictEqual(canLiftForInspect({ brand: 'bambu', jogOk: true, gate: 'external-mxvo40o2' }), true,
    'external 直打闸（003 实案形态）可抬——验收复查正是确认手段');
  assert.strictEqual(canLiftForInspect({ brand: 'bambu', jogOk: true, gate: 'R20261221-001' }), true, '单据取件闸可抬');
  assert.strictEqual(canLiftForInspect({ brand: 'bambu', jogOk: true, gate: 'recover-9' }), true, '恢复闸可抬');
  assert.strictEqual(canLiftForInspect({ brand: 'bambu', jogOk: true, gate: null }), true, '无闸照旧可抬');
});

t('在打机不可抬（撞板风险绝不放宽）——jogOk=false 覆盖打印中/暂停/准备中', () => {
  assert.strictEqual(canLiftForInspect({ brand: 'bambu', jogOk: false, gate: null }), false, '打印中（PRINTING）拒');
  assert.strictEqual(canLiftForInspect({ brand: 'bambu', jogOk: false, gate: 'external-x' }), false, '挂闸但在打仍拒');
});

t('manual- 运维闸不可抬（运维意图优先）+ 非拓竹系无 Z 通道拒', () => {
  assert.strictEqual(canLiftForInspect({ brand: 'bambu', jogOk: true, gate: 'manual-ops' }), false, '人工压闸拒');
  assert.strictEqual(canLiftForInspect({ brand: 'flashforge', jogOk: true, gate: null }), false, '闪铸无 Z 通道拒（12-03 实测 G1 被吞）');
});

t('源码锚：巡检端点门禁走 canLiftForInspect（三分支收编纯函数）', () => {
  const pr = fs.readFileSync('src/routes/printers.js', 'utf8');
  const seg = pr.slice(pr.indexOf("router.get('/:id/visual-inspect'"), pr.indexOf('visual-inspect') + 5000);
  assert.ok(seg.includes('canLiftForInspect'), '端点消费 lift-config 纯函数');
  assert.ok(seg.includes('gate: dispatcher.receiptHold.get'), '闸键透传（manual- 判定在纯函数内）');
  assert.ok(!seg.includes('!dispatcher.receiptHold.has'), '旧「挂闸机一刀切不抬」必须退役');
  assert.ok(seg.includes('WORKING.includes(fleet.status)'), '在打机整体拒绝保持');
});

// ============================================================
runAll();
