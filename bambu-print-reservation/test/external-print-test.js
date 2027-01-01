// v131 外部占用感知单测（2026-11-22 曼波令「机端再次打印系统没认到，放行新件会出大事」）：
// 机端「再次打印」/Studio 直打不在系统 printing 池——此前 jobEvent 全分支静默，
// 直打完成回空闲后队列单直打下发=撞板。本测试锚死：①start 登记占位 ②finish 收尾置闸
// ③失败/中断同样置闸 ④选机层排除外部占用机 ⑤假 FAILED 空转探测（H2D 11-22 实案）
const os = require('os');
const path = require('path');
const __testTmp = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'bambu-test-v185-')); // v185：mkdtemp 目录隔离替代 pid 命名（Windows pid 回绕复用曾致 push 闸撞残留状态）
process.env.RESERVATIONS_STORE_FILE = path.join(__testTmp, 'res');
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
// 阻断真机连接（2026-10-16 二踩教训：manager require 即连生产）
process.env.PRINTER_HOSTS = '';
process.env.PRINTER_ACCESS_CODES = '';
process.env.PRINTER_SERIALS = '';
process.env.PRINTER_NAMES = '';
process.env.PRINTER_MODELS = '';

const assert = require('assert');
const fs = require('fs');

let pass = 0;
let fail = 0;
const checks = [];
function check(name, fn) { checks.push([name, fn]); }

async function main() {
  const dispatcher = require('../src/services/dispatcher');
  const manager = require('../src/printer/manager');

  // 测试桩：快照/视觉模块替换（避免 ffmpeg 真连）；基准照路径真实文件
  const confirmFile = path.join(__testTmp, 'base');
  fs.writeFileSync(confirmFile, Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
  const snapCache = require.resolve('../src/services/cameraSnapshots');
  require(snapCache);
  require.cache[snapCache].exports.snapshot = async () => ({ ok: true, path: confirmFile });
  const veCache = require.resolve('../src/services/visualEvidence');
  require(veCache);
  require.cache[veCache].exports = { hasBaseline: () => false, compareWithBaseline: async () => ({ empty: null, diffPct: 0, note: 'stub' }), saveBaseline: () => {} };

  const emitJobEvent = (payload) => manager.listeners
    .filter((l) => l.event === 'jobEvent')
    .forEach((l) => l.callback(payload)); // manager.listeners = [{event, callback}]（非 EventEmitter）
  const cleanup = () => {
    dispatcher.externalBusy.delete(9);
    dispatcher.receiptHold.delete(9);
    dispatcher.receiptHoldAt.delete(9);
    dispatcher.printing.delete(9);
  };

  const printer = { id: 9, name: 'H2D-EXT', model: 'H2D', autoDispatch: true, status: '空闲', gcodeState: 'IDLE' };

  checks.push(['start 事件无系统任务 → 登记外部占用（plaza 播报）', async () => {
    cleanup();
    dispatcher.bindPrinterEvents();
    // 模拟机端直打开始：manager emit jobEvent（printer 对象带 subtaskName）
    emitJobEvent({
      printer: { ...printer, subtaskName: '颠簸_PETG_22h47m.gcode.3mf' },
      event: 'start', prevState: 'IDLE', rawStatus: null,
    });
    const ext = dispatcher.externalBusy.get(9);
    assert.ok(ext, '外部占用已登记');
    assert.ok(String(ext.file).includes('颠簸'), '文件名随档');
  }]);

  checks.push(['选机层：外部占用机不进空闲候选（matchPrinter 排除）', async () => {
    cleanup();
    dispatcher.externalBusy.set(9, { at: Date.now(), file: 'x.3mf', event: 'start' });
    const hit = dispatcher.matchPrinter({ ...{ recordId: 'R-EXT-1', fileName: 'part.step', materialType: 'PLA', quantity: 1 }, fileName: 'part.step' }, [printer]);
    assert.strictEqual(hit, null, '外部占用机不可直打（撞板防护）');
    dispatcher.externalBusy.delete(9);
  }]);

  checks.push(['finish 事件无系统任务但有外部占用 → 置取件闸+播报（板上件防撞板核心）', async () => {
    cleanup();
    dispatcher.externalBusy.set(9, { at: Date.now(), file: '颠簸.3mf', event: 'start' });
    emitJobEvent({
      printer: { ...printer, subtaskName: '颠簸.3mf' },
      event: 'finish', prevState: 'RUNNING', rawStatus: null,
    });
    assert.ok(!dispatcher.externalBusy.has(9), '占用标记清');
    const rid = dispatcher.receiptHold.get(9);
    assert.ok(rid, '闸挂');
    assert.ok(String(rid).startsWith('external-'), '闸 id external- 前缀（TTL 自动放行语义，非 manual-）');
    assert.ok(dispatcher.receiptHoldAt.has(9), 'TTL 计时源随档');
    await new Promise((r) => setTimeout(r, 60)); // 基准照 setImmediate 异步拍
    assert.ok(dispatcher._lastBaseSnaps.get(9) === confirmFile, '板上件基准照已拍');
    // 清理闸进入下一条
    dispatcher.receiptHold.delete(9);
    dispatcher.receiptHoldAt.delete(9);
  }]);

  checks.push(['failed/idle 事件外部占用 → 同样置闸（残留件/半成品 fail-safe）', async () => {
    cleanup();
    dispatcher.externalBusy.set(9, { at: Date.now(), file: '半成品.3mf', event: 'start' });
    emitJobEvent({
      printer: { ...printer, subtaskName: '半成品.3mf' }, event: 'failed', prevState: 'RUNNING', rawStatus: null,
    });
    assert.ok(String(dispatcher.receiptHold.get(9) || '').startsWith('external-'), '异常结束也置闸');
    dispatcher.receiptHold.delete(9);
    dispatcher.receiptHoldAt.delete(9);
    dispatcher.externalBusy.set(9, { at: Date.now(), file: '中断.3mf', event: 'start' });
    emitJobEvent({
      printer: { ...printer, subtaskName: '中断.3mf' }, event: 'idle', prevState: 'RUNNING', rawStatus: null,
    });
    assert.ok(String(dispatcher.receiptHold.get(9) || '').startsWith('external-'), '中断回空闲也置闸');
    dispatcher.receiptHold.delete(9);
    dispatcher.receiptHoldAt.delete(9);
  }]);

  checks.push(['对账自愈：机端在打但系统无单 → 补登记 externalBusy（重启/漏报兜底）', async () => {
    cleanup();
    // stub manager.getApiStates 返回一台「打印中」机（无 activeTask、系统无单）
    const origStates = manager.getApiStates;
    manager.getApiStates = () => [{ id: 9, name: 'H2D-EXT', model: 'H2D', autoDispatch: true, status: '打印中', subtaskName: '直打中.3mf', gcodeState: 'RUNNING', stateStale: false }];
    try {
      dispatcher._sweepExternal();
      const ext = dispatcher.externalBusy.get(9);
      assert.ok(ext, '对账补登记');
      assert.strictEqual(ext.event, 'reconciled', 'reconciled 来源标记');
      assert.ok(String(ext.file).includes('直打中'), '文件名随档');
    } finally {
      manager.getApiStates = origStates;
      dispatcher.externalBusy.delete(9);
    }
  }]);

  checks.push(['假 FAILED 空转探测：FAILED 粘滞+温度证据空闲 → 置板面保险闸（H2D 11-22 实案）', async () => {
    cleanup();
    const origStates = manager.getApiStates;
    manager.getApiStates = () => [{
      id: 9, name: 'H2D-EXT', model: 'H2D', autoDispatch: true, status: '故障', gcodeState: 'FAILED', stateStale: false,
      subtaskName: '', nozzleTemp: 30, nozzleTargetTemp: 0, bedTargetTemp: 0, progress: 0,
    }];
    try {
      dispatcher._sweepExternal();
      assert.ok(String(dispatcher.receiptHold.get(9) || '').startsWith('external-'), '保险闸已挂（打破 v119 排队死锁）');
      assert.strictEqual(dispatcher.externalBusy.get(9)?.event, 'failed-stuck', '空转标记防重复置闸');
      // 再跑一轮：闸已在+标记在 → 不重复置新闸
      const ridBefore = dispatcher.receiptHold.get(9);
      dispatcher._sweepExternal();
      assert.strictEqual(dispatcher.receiptHold.get(9), ridBefore, '同一闸不重复挂');
      // 真故障（percent>0 有打印活动）不命中
      dispatcher.receiptHold.delete(9);
      dispatcher.receiptHoldAt.delete(9);
      manager.getApiStates = () => [{
        id: 9, name: 'H2D-EXT', model: 'H2D', autoDispatch: true, status: '故障', gcodeState: 'FAILED', stateStale: false,
        nozzleTemp: 220, nozzleTargetTemp: 220, bedTargetTemp: 60, progress: 37,
      }];
      dispatcher.externalBusy.delete(9);
      dispatcher._sweepExternal();
      assert.ok(!dispatcher.receiptHold.has(9), '真故障（温度活跃/进度>0）不误清——保持 v119 人工处理语义');
    } finally {
      manager.getApiStates = origStates;
      dispatcher.receiptHold.delete(9);
      dispatcher.receiptHoldAt.delete(9);
      dispatcher.externalBusy.delete(9);
    }
  }]);

  checks.push(['failed-stuck 生命周期：状态解除→标记洗掉；闸摘→标记同步清（核查 P1 锚）', async () => {
    cleanup();
    const origStates = manager.getApiStates;
    const stuck = () => [{
      id: 9, name: 'H2D-EXT', model: 'H2D', autoDispatch: true, status: '故障', gcodeState: 'FAILED', stateStale: false,
      nozzleTemp: 30, nozzleTargetTemp: 0, bedTargetTemp: 0, progress: 0,
    }];
    manager.getApiStates = stuck;
    try {
      dispatcher._sweepExternal();
      assert.strictEqual(dispatcher.externalBusy.get(9)?.event, 'failed-stuck', '标记已挂');
      // ① 状态解除（断电重启恢复，status 回空闲）→ sweep 洗标记
      manager.getApiStates = () => [{ id: 9, name: 'H2D-EXT', model: 'H2D', autoDispatch: true, status: '空闲', gcodeState: 'IDLE', stateStale: false }];
      dispatcher._sweepExternal();
      assert.ok(!dispatcher.externalBusy.has(9), '状态解除后标记洗掉（机器恢复对选机可见）');
      // ② 标记在+闸摘（运维 releaseHold）→ 摘闸路径同步清标记
      cleanup(); // ①置的闸保持语义由人工/TTL 收尾，这里清掉才能复现 stuck 置闸
      manager.getApiStates = stuck;
      dispatcher._sweepExternal();
      assert.strictEqual(dispatcher.externalBusy.get(9)?.event, 'failed-stuck');
      dispatcher.releaseHold(9);
      assert.ok(!dispatcher.externalBusy.has(9), '运维清闸同步洗 failed-stuck 标记');
    } finally {
      manager.getApiStates = origStates;
      cleanup();
    }
  }]);

  checks.push(['v139 带灯快照：开灯→拍照→关灯时序+busy 保护（灯常闭）', async () => {
    cleanup();
    // 灯控桩记录调用序列
    const lightCalls = [];
    const origLight = manager.lightControlOnPrinter;
    manager.lightControlOnPrinter = async (pid, on, lamp) => { lightCalls.push({ pid, on, lamp }); };
    try {
      manager.getApiStates = () => [{ id: 9, name: 'H2D-EXT', model: 'H2D', brand: 'bambu', autoDispatch: true, status: '空闲', lights: { chamber: 0 } }];
      await dispatcher._snapWithLight(9, 'H2D-EXT', 'lighttest');
      // 时序：开灯(true) → 拍照 → 关灯(false)
      assert.ok(lightCalls.length >= 2, `灯控调用 ${lightCalls.length} 次`);
      assert.strictEqual(lightCalls[0].on, true, '先开灯');
      assert.strictEqual(lightCalls[lightCalls.length - 1].on, false, '后关灯');
      // busy 保护：拍照期间 sweep 不碰灯（v240：原断言 `... && false` 恒真=占位——改为真断言）。断言紧跟巡检
      // **同步**做（灯控在 sweep 内同步发起，桩同步记录）——不隔 await，前面用例遗留的异步灯控不会混进计数
      dispatcher._visualLightBusy.add(9);
      dispatcher._manualLightOn.set(9, Date.now() - 40 * 60 * 1000); // 即使人工灯已超时，busy 期间也不得动灯
      const callsBefore = lightCalls.length;
      dispatcher.sweepChamberLights(Date.now());
      assert.strictEqual(lightCalls.length, callsBefore, `busy 期间灯巡检不得调用灯控（被调 ${lightCalls.length - callsBefore} 次）`);
      assert.ok(dispatcher._manualLightOn.has(9), 'busy 期间人工灯记录不被巡检消费');
      dispatcher._visualLightBusy.delete(9);
      dispatcher._manualLightOn.delete(9);
      // 人工开灯 30min → 自动关
      manager.getApiStates = () => [{ id: 9, name: 'H2D-EXT', model: 'H2D', brand: 'bambu', autoDispatch: true, status: '空闲', lights: { chamber: 2 } }];
      const t0 = Date.now() - 31 * 60 * 1000;
      dispatcher._manualLightOn.set(9, t0);
      dispatcher.sweepChamberLights(Date.now());
      await new Promise((r) => setTimeout(r, 50));
      assert.ok(lightCalls.some((c) => c.on === false), '超 30 分钟人工灯被自动关闭');
      assert.ok(!dispatcher._manualLightOn.has(9), '关闭后记录清');
    } finally {
      manager.lightControlOnPrinter = origLight;
      dispatcher._visualLightBusy.delete(9);
      dispatcher._manualLightOn.delete(9);
    }
  }]);

  checks.push(['v139 灯巡检不打架：视觉 busy 期间不关人工灯（30min 计时也不启动）', async () => {
    cleanup();
    const origLight = manager.lightControlOnPrinter;
    const lightCalls = [];
    manager.lightControlOnPrinter = async (pid, on, lamp) => { lightCalls.push(on); };
    try {
      manager.getApiStates = () => [{ id: 9, name: 'H2D-EXT', model: 'H2D', brand: 'bambu', autoDispatch: true, status: '空闲', lights: { chamber: 2 } }];
      dispatcher._visualLightBusy.add(9); // 视觉拍照中
      dispatcher._manualLightOn.set(9, Date.now() - 40 * 60 * 1000); // 假装超时
      dispatcher.sweepChamberLights(Date.now());
      await new Promise((r) => setTimeout(r, 30));
      assert.strictEqual(lightCalls.length, 0, `busy 期间灯控被调 ${lightCalls.length} 次`);
      assert.ok(dispatcher._manualLightOn.has(9), 'busy 期间记录不被消费');
    } finally {
      manager.lightControlOnPrinter = origLight;
      dispatcher._visualLightBusy.delete(9);
      dispatcher._manualLightOn.delete(9);
    }
  }]);

  checks.push(['有系统任务时外部逻辑不干扰（task 优先，占位不误登记）', async () => {
    cleanup();
    const task = { recordId: 'R-EXT-2', applicationNo: 'R-EXT-2', fileName: 't.3mf' };
    dispatcher.printing.set(9, task);
    emitJobEvent({
      printer: { ...printer, subtaskName: 't.3mf' }, event: 'start', prevState: 'IDLE', rawStatus: null,
    });
    assert.ok(!dispatcher.externalBusy.has(9), '系统任务 start 不登记外部占用');
    assert.ok(!dispatcher.receiptHold.has(9), '不误置闸');
    dispatcher.printing.delete(9);
  }]);

  for (const [name, fn] of checks) {
    try { await fn(); console.log(`✓ ${name}`); pass++; }
    catch (err) { console.error(`✗ ${name}\n  ${err.message}`); fail++; }
  }
  console.log(`\n外部占用感知单测: ${pass} 通过 / ${fail} 失败`);
  if (fail) process.exit(1);
}
main().catch((err) => { console.error(err); process.exit(1); });
