'use strict';
/* v236 残板闸身份区分（曼波「还在把上一单误认为机端直打，说明文件来源识别和区分管理还没做好」）
   病根：系统预约单取消/失败收尾 `_gateResidueAfterStop` 一律用 `external-<file>` 当闸键 →
   状态机/前端把系统单残板闸当「机端直打」提示「上一单是机端直打件」。
   修：系统单（有 task.recordId）残板闸用 recordId 本身当闸键（走持闸/待取件语义）；
   external- 前缀只留给真正无系统单的机端直打 `_settleExternal`；系统单残板闸不写直打历史。 */
process.env.PLAZA_BITABLE_TABLE_ID = '';
process.env.PRINTER_HOSTS = '';
process.env.PRINTER_ACCESS_CODES = '';
process.env.PRINTER_SERIALS = '';
process.env.PRINTER_NAMES = '';
process.env.PRINTER_MODELS = '';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { installExternal } = require('../src/services/dispatch/external');

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + '  ← ' + e.message); }
};

console.log('— v236 残板闸身份区分（系统单 recordId vs 机端直打 external-） —');

function mkSelf(captured) {
  const proto = {};
  installExternal(proto, {});
  const self = {
    _gateSet: (pid, hold) => { captured.gate = hold; },
    _logExternalJob: (name, file, ev) => { captured.logs.push(ev); },
    _snapWithLight: () => Promise.resolve({ ok: false, error: 'stub' }),
    _lastBaseSnaps: new Map(),
  };
  return { proto, self };
}

t('系统预约单（有 recordId）取消/失败残板闸键 = recordId（不再是 external-）', () => {
  const captured = { gate: null, logs: [] };
  const { proto, self } = mkSelf(captured);
  proto._gateResidueAfterStop.call(self, { id: 2, name: 'X1C' }, { recordId: 'R20261229-011', fileName: 'DIBAN_PETG_34m22s.gcode.3mf' }, '人工取消');
  assert.strictEqual(captured.gate, 'R20261229-011', '闸键必须是单号本身');
  assert.ok(!String(captured.gate).startsWith('external-'), '不得再用 external- 前缀');
  assert.strictEqual(captured.logs.length, 0, '系统单残板闸不写机端直打历史');
});

t('无 recordId 的失败残板路径仍回退 external-（防御性兜底保留）', () => {
  const captured = { gate: null, logs: [] };
  const { proto, self } = mkSelf(captured);
  proto._gateResidueAfterStop.call(self, { id: 2, name: 'X1C' }, { fileName: 'foo.3mf' }, '未知');
  assert.ok(String(captured.gate).startsWith('external-'), '无记录单号时保留 external- 兜底');
  assert.strictEqual(captured.logs.length, 1, '兜底路径才记直打历史');
});

t('静态锚：_settleExternal 的机端直打闸仍用 external-；humanTerminateTask/failTask 传系统 task', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/services/dispatch/external.js'), 'utf8');
  const settleAt = src.indexOf('proto._settleExternal');
  assert.ok(settleAt > 0, '_settleExternal 在位');
  assert.ok(src.slice(settleAt, settleAt + 1200).includes('const holdId = `external-${fileShort}-'), '_settleExternal 保留 external- 直打闸');
  const settle = fs.readFileSync(path.join(__dirname, '../src/services/dispatch/settle.js'), 'utf8');
  assert.ok(settle.includes('this._gateResidueAfterStop(printer, task, gateReason);'), 'humanTerminateTask 走残板闸（task 带 recordId）');
  assert.ok(settle.includes("this._gateResidueAfterStop(printer, task, `失败："), 'failTask 走残板闸（task 带 recordId）');
});

t('静态锚：下发前预登记 printing（回执超时窗口内 jobEvent start 不再误判机端直打）+ 自愈清 externalBusy', () => {
  const disp = fs.readFileSync(path.join(__dirname, '../src/services/dispatcher.js'), 'utf8');
  const startAt = disp.indexOf('await printerManager.startProjectOnPrinter(');
  assert.ok(startAt > 0, 'startProjectOnPrinter 调用在位');
  const preSeg = disp.slice(startAt - 800, startAt);
  assert.ok(preSeg.includes('this.printing.set(printer.id, task);'), '下发前预登记 printing（v236）');
  const catchAt = disp.indexOf('已在分发窗口内被撤销');
  assert.ok(catchAt > 0, 'catch 分支锚');
  const catchSeg = disp.slice(catchAt, catchAt + 1500);
  assert.ok(catchSeg.includes('if (this.printing.get(printer.id) === task)'), '失败回滚摘预登记 printing');
  assert.ok(disp.includes('this.externalBusy.delete(printer.id); // v236'), '成功开打清残留外部占用');
  const match = fs.readFileSync(path.join(__dirname, '../src/services/dispatch/matching.js'), 'utf8');
  assert.ok(match.includes('this.externalBusy.delete(hit.id);'), '回执丢失自愈认领清误登记的 externalBusy');
});

console.log(`\n— v236 残板闸身份区分：${pass} 通过 / ${fail} 失败 —`);
process.exit(fail ? 1 : 0);
