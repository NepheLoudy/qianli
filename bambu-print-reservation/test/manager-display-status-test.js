// v114 派生显示态活体验证（2026-12-02 v158b P1 修复回归锚）：
// manager.js 的 require('./dispatcher') 路径错曾让 📦 坞标（v59）与「等取件」黄标（v114）
// 两代功能上线即死——MODULE_NOT_FOUND 被 catch 静默吞，单测锚不到。
// P1-1 修复（require('../services/dispatcher')）后本测试做运行时活体验证。
// 独立文件原因：ops-test 内 async case 有 getApiStates 覆写窗口（时序交错会假失败）。
process.env.PRINTER_HOSTS = '';
process.env.QUIET_HOURS_DISABLED = '1';
process.env.BOT_WEBHOOK_URL = '';
const assert = require('assert');

let pass = 0, fail = 0;
async function check(name, fn) {
  try { await fn(); pass++; console.log('✓ ' + name); } catch (e) { fail++; console.error('✗ ' + name + ' — ' + e.message); }
}

(async () => {
  const dispatcher = require('../src/services/dispatcher');
  const manager = require('../src/printer/manager');

  await check('持闸已完成机：displayStatus=等取件 + receiptHold 透出（v114 语义）', async () => {
    const pid = 951;
    manager.printerStates[pid] = { id: pid, name: '锚机951', model: 'X1C', brand: 'bambu', autoDispatch: false, status: '未连接' };
    manager.updateState(pid, { status: '已完成', print: {} });
    dispatcher.receiptHold.set(pid, 'R-DISP-1');
    dispatcher.receiptHoldAt.set(pid, Date.now());
    try {
      const st = manager.getApiStates().find((p) => p.id === pid);
      assert.ok(st, '951 未进 getApiStates');
      assert.strictEqual(st.displayStatus, '等取件', `黄标失效：${st.displayStatus}`);
      assert.ok(st.receiptHold && st.receiptHold.recordId === 'R-DISP-1', 'receiptHold 未透出');
    } finally {
      dispatcher.receiptHold.delete(pid);
      dispatcher.receiptHoldAt.delete(pid);
      delete manager.printerStates[pid];
    }
  });

  await check('未持闸空闲机：displayStatus 回落原始状态（不误标）', async () => {
    const pid = 952;
    manager.printerStates[pid] = { id: pid, name: '锚机952', model: 'P1S', brand: 'bambu', autoDispatch: false, status: '未连接' };
    manager.updateState(pid, { status: '空闲', print: {} });
    try {
      const st = manager.getApiStates().find((p) => p.id === pid);
      assert.strictEqual(st.displayStatus, '空闲', `无闸误标：${st.displayStatus}`);
      assert.strictEqual(st.receiptHold, null, '无闸不应有 receiptHold');
    } finally {
      delete manager.printerStates[pid];
    }
  });

  await check('manual- 闸同样透出（运维置闸 UI 可见）', async () => {
    const pid = 953;
    manager.printerStates[pid] = { id: pid, name: '锚机953', model: 'X1C', brand: 'bambu', autoDispatch: false, status: '未连接' };
    manager.updateState(pid, { status: '空闲', print: {} });
    dispatcher.receiptHold.set(pid, 'manual-953');
    try {
      const st = manager.getApiStates().find((p) => p.id === pid);
      assert.strictEqual(st.displayStatus, '等取件', 'manual 闸也黄标');
      assert.ok(st.receiptHold && String(st.receiptHold.recordId).startsWith('manual-'), 'manual 闸透出');
    } finally {
      dispatcher.receiptHold.delete(pid);
      delete manager.printerStates[pid];
    }
  });

  console.log(`\nv114 派生显示态单测: ${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})();
