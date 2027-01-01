'use strict';
/* v240 审查修复批·分发链锚（分发工位 P1×2 + P2 同族）
   T1 恢复：v236 预登记窗口内落盘（同任务同时在 printing 与 inFlight）→ 以 printing 为准，不回队（防重启双份/双打）
   T2 回执丢失认领：补齐「开打成功才写」的字段（自动切片件关续件 remaining=0 + 供料映射重建打标）
   T3 回执丢失认领：文件名精确匹配（去扩展名相等）——短名直打不得认领含该子串的无关队列单
   T4 维护模式下对账照跑（认领不是派单）
   T5 acknowledgeReceipt 按绑定 printerId 摘该机的闸（同 recordId 两道闸）
   T6 dequeue 同时摘 recover-<recordId> 恢复闸；holdQueue 换闸清旧单取件码
   T7 静态锚：验收 finally 不复活已删 watch 状态；巡检续件分支清 activeTask；取件码只在真摘闸时清机
   T8 自源暂停：开打 5 分钟内 progress=0 的手动暂停不走早期失败熔断（01-01 暂停事故暴露：还会被播成「机端自动暂停」） */
process.env.PLAZA_BITABLE_TABLE_ID = '';
process.env.PRINTER_HOSTS = '';
process.env.PRINTER_ACCESS_CODES = '';
process.env.PRINTER_SERIALS = '';
process.env.PRINTER_NAMES = '';
process.env.PRINTER_MODELS = '';
process.env.QUIET_HOURS_DISABLED = '1';
process.env.VISUAL_ARCHIVE_ENABLED = '0';
const os = require('os');
const fs = require('fs');
const path = require('path');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'v240-dispatch-'));
process.env.DISPATCH_STATE_FILE = path.join(TMP, 'state.json');
process.env.QUIET_BACKLOG_FILE = path.join(TMP, 'quiet.json');
process.env.PRINTER_SNAPSHOTS_DIR = path.join(TMP, 'snap');
process.env.BOT_WEBHOOK_URL = '';
process.env.PRINTER_ALERT_WEBHOOK_URL = ''; // 对照用例会走 sendFailureReport——绝不打真实报错群

const assert = require('assert');
const DISPATCHER_PATH = require.resolve('../src/services/dispatcher');
const dispatcher = require('../src/services/dispatcher');
const printerManager = require('../src/printer/manager');

let pass = 0, fail = 0;
const tasks = [];
const t = (name, fn) => tasks.push([name, fn]);
const freshDispatcher = () => { delete require.cache[DISPATCHER_PATH]; return require('../src/services/dispatcher'); };
console.log('— v240 审查修复批·分发链锚 —');

const origGetApiStates = printerManager.getApiStates;
const origUpdateState = printerManager.updateState;
const origAvailable = printerManager.getAvailablePrinters;
const cleanup = [];

t('T1 恢复：同任务同时在 printing 与 inFlight → 不回队、不动 known；其它 inFlight 照常回队', () => {
  const before = freshDispatcher();
  before.restoreState();
  before.known = new Set(['rA', 'rB', 'rC']);
  before.queue = [{ recordId: 'rA', applicationNo: 'A' }, { recordId: 'rC', applicationNo: 'C' }];
  before.printing = new Map([[1, { recordId: 'rA', applicationNo: 'A', fileName: 'a.3mf', startedAt: 1 }]]);
  before.inFlight = [{ recordId: 'rA', applicationNo: 'A' }, { recordId: 'rB', applicationNo: 'B' }];
  before.flushState();
  const d = freshDispatcher();
  d.restoreState();
  const ids = d.queue.map((x) => x.recordId);
  assert.ok(!ids.includes('rA'), '预登记窗口内落盘的任务不得回队：' + JSON.stringify(ids));
  assert.ok(ids.includes('rB') && ids.includes('rC'), '其它 inFlight/队列单照常恢复：' + JSON.stringify(ids));
  assert.strictEqual(d.printing.get(1).recordId, 'rA', 'printing 保留');
  assert.ok(d.known.has('rA'), 'printing 中的任务 known 不被解除（防重复入队）');
  assert.ok(!d.known.has('rB'), '回队的 inFlight 任务 known 拦截解除');
});

t('T2 认领补字段：自动切片件（.step 本地任务）认领后 remaining=0 + amsMapping2 重建打标', () => {
  const d = dispatcher;
  d.queue = [{ recordId: 'rStep', applicationNo: 'S1', fileName: 'bracket.step', remaining: 2, fileSource: 'local', materialType: 'PLA', color: '' }];
  d.printing = new Map();
  d.externalBusy = new Map();
  printerManager.getApiStates = () => [{ id: 5, name: 'X1C', status: '打印中', subtaskName: 'bracket.step', brand: 'bambu', ams: [{ slot: 'A1', type: 'PLA', colorHex: '#FFFFFF' }] }];
  printerManager.updateState = () => {};
  const healed = d.reconcileLostAck();
  assert.strictEqual(healed, true, '应认领');
  const task = d.printing.get(5);
  assert.ok(task && task.recordId === 'rStep', '认领进 printing');
  assert.strictEqual(task.remaining, 0, '自动切片件盘内多件一次成型——续件关闭');
  assert.ok(Array.isArray(task.amsMapping2), '供料映射已重建');
  assert.strictEqual(task.amsMapping2Reconstructed, 'lost-ack-adopted', '重建打标');
  assert.strictEqual(d.queue.length, 0, '已移出队列');
});
t('T2b 认领补字段：已切好的 .gcode.3mf 多份单 remaining 保持（不误关续件）', () => {
  const d = dispatcher;
  d.queue = [{ recordId: 'rG', applicationNo: 'G1', fileName: 'part.gcode.3mf', remaining: 1, fileSource: 'local' }];
  d.printing = new Map();
  printerManager.getApiStates = () => [{ id: 6, name: 'P1S', status: '打印中', subtaskName: 'part.gcode.3mf', brand: 'bambu', ams: [] }];
  assert.strictEqual(d.reconcileLostAck(), true);
  assert.strictEqual(d.printing.get(6).remaining, 1, '切片件份数语义不变');
  assert.ok(!('amsMapping2Reconstructed' in d.printing.get(6)) || d.printing.get(6).amsMapping2Reconstructed === 'lost-ack-adopted');
});
t('T3 精确匹配：机端直打短名「cube」不得认领队列里的「my cube.3mf」；同名不同扩展名可认领', () => {
  const d = dispatcher;
  d.printing = new Map();
  d.queue = [
    { recordId: 'rCube', applicationNo: 'C1', fileName: 'my cube.3mf', remaining: 0, fileSource: 'local' },
    { recordId: 'rPart', applicationNo: 'C2', fileName: 'bracket', remaining: 0, fileSource: 'local' },
  ];
  printerManager.getApiStates = () => [
    { id: 7, name: 'A1mini', status: '打印中', subtaskName: 'cube', brand: 'bambu', ams: [] },
    { id: 8, name: 'H2D', status: '打印中', subtaskName: 'bracket.3mf', brand: 'bambu', ams: [] },
  ];
  d.reconcileLostAck();
  assert.ok(d.queue.some((x) => x.recordId === 'rCube'), '子串匹配不得认领：my cube.3mf 仍在队列');
  assert.ok(!d.queue.some((x) => x.recordId === 'rPart'), '去扩展名相等可认领：bracket ≈ bracket.3mf');
  assert.ok(d.printing.get(8) && d.printing.get(8).recordId === 'rPart');
  assert.ok(!d.printing.get(7), 'A1mini 不得被认领');
});
t('T4 维护模式下对账照跑：迟到的开打被认领，不会被当成机端直打', () => {
  const d = dispatcher;
  d.printing = new Map();
  d.externalBusy = new Map();
  d.queue = [{ recordId: 'rM', applicationNo: 'M1', fileName: 'maint.3mf', remaining: 0, fileSource: 'local' }];
  printerManager.getApiStates = () => [{ id: 9, name: 'H2D', status: '打印中', subtaskName: 'maint.3mf', brand: 'bambu', ams: [] }];
  printerManager.getAvailablePrinters = () => [];
  d.maintenanceMode = true;
  try {
    d.match('v240-test');
    assert.ok(d.printing.get(9) && d.printing.get(9).recordId === 'rM', '维护模式下仍应认领');
    assert.strictEqual(d.queue.length, 0);
  } finally { d.maintenanceMode = false; }
});
t('T5 acknowledgeReceipt(opts.printerId)：同 recordId 两道闸时摘绑定机那道', async () => {
  const d = dispatcher;
  d.receiptHold = new Map([[2, 'rDual'], [3, 'rDual']]);
  d.receiptHoldAt = new Map([[2, Date.now()], [3, Date.now()]]);
  d.visualPending = new Map();
  d.pickupCodes = new Map();
  const ack = await d.acknowledgeReceipt('rDual', { skipVisual: true, printerId: 3 });
  assert.strictEqual(ack.held, true);
  assert.strictEqual(Number(ack.printerId), 3, '摘的是 printer 3 的闸');
  assert.strictEqual(d.receiptHold.get(2), 'rDual', 'printer 2 的闸保留');
  assert.ok(!d.receiptHold.has(3));
  const ack2 = await d.acknowledgeReceipt('rDual', { skipVisual: true });
  assert.strictEqual(Number(ack2.printerId), 2, '不绑机时退回第一道');
});
t('T6 dequeue 摘 recover-<recordId> 恢复闸；holdQueue 换闸清旧单取件码', () => {
  const d = dispatcher;
  d.queue = []; d.inFlight = []; d.printing = new Map(); d.givenUp = new Map();
  d.receiptHold = new Map([[4, 'recover-rRecover']]);
  d.receiptHoldAt = new Map([[4, 1]]);
  d.visualPending = new Map(); d.pickupCodes = new Map(); d.externalBusy = new Map();
  d.dequeue('rRecover');
  assert.ok(!d.receiptHold.has(4), '恢复闸随取消摘除');
  // holdQueue
  d.receiptHold = new Map([[4, 'rOld']]); d.receiptHoldAt = new Map();
  d.pickupCodes = new Map([['CODE1', { recordId: 'rOld', printerId: 4 }], ['CODE2', { recordId: 'rOther', printerId: 1 }]]);
  d.holdQueue(4, 'rNew');
  assert.ok(!d.pickupCodes.has('CODE1'), '旧单取件码被清');
  assert.ok(d.pickupCodes.has('CODE2'), '无关单的码不动');
  assert.strictEqual(d.receiptHold.get(4), 'rNew');
});
t('T7 静态锚：finally 不复活已删 watch 状态 / 续件分支清 activeTask / 取件码只在真摘闸时清机', () => {
  const acc = fs.readFileSync(path.join(__dirname, '../src/services/dispatch/acceptance.js'), 'utf8');
  assert.ok(acc.includes('if (this._externalWatchState.has(pid)) this._externalWatchState.set(pid, st);'), 'finally 条件回写');
  assert.ok(acc.includes('if (ack.held) {'), '取件码清机受 ack.held 门控');
  assert.ok(acc.includes("else cleaned = { skipped: '无闸可摘（迟到码/闸已换）——不清机' };"), '不清机时如实标注');
  assert.ok(acc.includes('skipVisual: true, printerId: entry.printerId'), '取件码路径带绑定 printerId');
  const settle = fs.readFileSync(path.join(__dirname, '../src/services/dispatch/settle.js'), 'utf8');
  const i = settle.indexOf('v165：续打单同样等取件回执');
  assert.ok(settle.slice(i, i + 900).includes("printerManager.updateState(printerId, { activeTask: null });"), '巡检续件分支清 activeTask');
  const match = fs.readFileSync(path.join(__dirname, '../src/services/dispatch/matching.js'), 'utf8');
  assert.ok(match.indexOf('if (this.reconcileLostAck()) dispatched = true;') < match.indexOf('if (this.maintenanceMode) {'), '对账在维护模式判断之前');
});

t('T8 自源暂停：progress=0 的手动暂停不熔断、任务留池；无自源标记的同条件暂停走熔断（对照）', () => {
  const d = dispatcher;
  let terminated = 0;
  d.stopWithRetry = () => {};
  d.humanTerminateTask = async () => { terminated++; };
  const mkPrinter = () => ({ id: 11, name: 'H2D-V240', status: '暂停', gcodeState: 'PAUSE', hms: [], progress: 0, failReason: '', printError: '' });
  // ① 自源：manager 记标记（等价 pausePrintOnPrinter 成功后的 selfPauseAt）
  const task = { recordId: 'rPause', applicationNo: 'P1', fileName: 'p.3mf', startedAt: Date.now() - 60 * 1000 };
  d.printing = new Map([[11, task]]);
  d.bindPrinterEvents(); // 事件绑定在 start() 里——测试直接绑（监听 jobEvent）
  printerManager.selfPauseAt = new Map([[11, { at: Date.now(), by: '能天使', via: 'status-page' }]]);
  printerManager.notifyListeners('jobEvent', { printer: mkPrinter(), event: 'paused', prevState: 'RUNNING', gcodeState: 'PAUSE', rawStatus: {} });
  assert.strictEqual(terminated, 0, '手动暂停不得触发早期失败熔断');
  assert.ok(!task.humanStopRequested, '不得打人因停机标记');
  assert.strictEqual(d.printing.get(11), task, '任务留在打印池（暂停可恢复）');
  assert.ok(!printerManager.selfPauseAt.has(11), '标记消费即清');
  // ② 对照：无自源标记 + 同条件（start 后 1 分钟 progress=0）→ 熔断
  const task2 = { recordId: 'rPause2', applicationNo: 'P2', fileName: 'q.3mf', startedAt: Date.now() - 60 * 1000 };
  d.printing = new Map([[11, task2]]);
  printerManager.notifyListeners('jobEvent', { printer: mkPrinter(), event: 'paused', prevState: 'RUNNING', gcodeState: 'PAUSE', rawStatus: {} });
  assert.strictEqual(terminated, 1, '对照：无自源标记的早期 progress=0 暂停走熔断');
});

(async () => {
  for (const [name, fn] of tasks) {
    try { await fn(); pass++; console.log('  ✓ ' + name); }
    catch (e) { fail++; console.log('  ✗ ' + name + '  ← ' + e.message); }
  }
  printerManager.getApiStates = origGetApiStates;
  printerManager.updateState = origUpdateState;
  printerManager.getAvailablePrinters = origAvailable;
  for (const fn of cleanup) { try { fn(); } catch { /* 清理尽力而为 */ } }
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* 临时目录清理失败不影响结论 */ }
  console.log(`\n— v240 审查修复批·分发链锚：${pass} 通过 / ${fail} 失败 —`);
  process.exit(fail ? 1 : 0);
})();
