'use strict';
/* v228 系统校准件不计机端直打（曼波 12-28「我指的是之前每打一单就给我提示上一单是机端直打件，
   现在这个区分和识别对应都有问题」）
   病根：全量校准会打印 auto_cali_for_user_param.gcode——旧逻辑按「无在册单在打」一律判机端直打：
   ①jobEvent start 登记 externalBusy + plaza「机端直打」；②finish 走 _settleExternal 挂
   external-auto_cali_for_user_param-… 取件闸（还覆盖原单据闸，如 H2D R005），之后每单排队都提示
   「上一单是机端直打件」。
   修：isCalibrationPrint(file) 统一判定；start 不登记、settle 不收尾挂闸（直接清登记）、
   heal/sweep 清 legacy 校准登记与 external-auto_cali 残留闸、sweep 补登记跳过校准件；
   state-machine 对 external-auto_cali 残留闸单独文案。 */
process.env.PRINTER_HOSTS = '';
process.env.PRINTER_ACCESS_CODES = '';
process.env.PRINTER_SERIALS = '';
process.env.PRINTER_NAMES = '';
process.env.PRINTER_MODELS = '';
process.env.PRINTER_SNAPSHOTS_DIR = require('os').tmpdir() + '/v228-nosnap';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { isCalibrationPrint } = require('../src/services/dispatch/pure');
const { installExternal } = require('../src/services/dispatch/external');

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + '  ← ' + e.message); }
};

console.log('— v228 系统校准件不计机端直打 —');

t('isCalibrationPrint：auto_cali_for_user_param 命中（大小写/后缀/空白容错），其它不命中', () => {
  assert.strictEqual(isCalibrationPrint('auto_cali_for_user_param.gcode'), true);
  assert.strictEqual(isCalibrationPrint('auto_cali_for_user_param'), true);
  assert.strictEqual(isCalibrationPrint('  AUTO_CALI_FOR_USER_PARAM.GCODE  '), true);
  assert.strictEqual(isCalibrationPrint('auto_cali_for_user_param.gcode.3mf'), true);
  assert.strictEqual(isCalibrationPrint('auto_cali.gcode'), false, '精确锚定校准件全名，不泛化 auto_cali 前缀');
  assert.strictEqual(isCalibrationPrint('my-auto_cali_for_user_param.gcode'), false, '必须文件头锚定');
  assert.strictEqual(isCalibrationPrint('飞镖.gcode'), false);
  assert.strictEqual(isCalibrationPrint(''), false);
  assert.strictEqual(isCalibrationPrint(null), false);
  assert.strictEqual(isCalibrationPrint(undefined), false);
});

t('_settleExternal：校准件收尾不挂闸、不写直打历史、不播报（只清 externalBusy）', () => {
  const proto = {};
  installExternal(proto, {});
  const calls = { gateSet: 0, log: 0, snap: 0 };
  const self = {
    externalBusy: new Map([[7, { at: 1, file: 'auto_cali_for_user_param.gcode', event: 'start' }]]),
    _gateSet: () => { calls.gateSet++; },
    _logExternalJob: () => { calls.log++; },
    _snapWithLight: () => { calls.snap++; return Promise.resolve({ ok: false }); },
    _lastBaseSnaps: new Map(),
  };
  proto._settleExternal.call(self, { id: 7, name: 'H2D', brand: 'bambu' },
    { at: Date.now(), file: 'auto_cali_for_user_param.gcode', event: 'start' }, '完成');
  assert.strictEqual(self.externalBusy.has(7), false, 'externalBusy 登记已清');
  assert.strictEqual(calls.gateSet, 0, '不得挂 external 取件闸');
  assert.strictEqual(calls.log, 0, '不得写机端直打历史');
  assert.strictEqual(calls.snap, 0, '不得拍残板基准照');
});

t('_settleExternal：普通机端直打件路径不变（仍挂闸+记历史）', () => {
  const proto = {};
  installExternal(proto, {});
  const calls = { gateSet: 0, log: 0 };
  const realSetImmediate = global.setImmediate;
  global.setImmediate = () => {};
  try {
    const self = {
      externalBusy: new Map([[7, { at: 1, file: 'foo.gcode', event: 'start' }]]),
      _gateSet: () => { calls.gateSet++; },
      _logExternalJob: () => { calls.log++; },
      _snapWithLight: () => Promise.resolve({ ok: true, path: 'x' }),
      _lastBaseSnaps: new Map(),
      trigger: () => {},
    };
    proto._settleExternal.call(self, { id: 7, name: 'H2D', brand: 'bambu' },
      { at: Date.now(), file: 'foo.gcode', event: 'start' }, '完成');
    assert.strictEqual(calls.gateSet, 1, '普通直打仍挂闸');
    assert.strictEqual(calls.log, 1, '普通直打仍写历史');
  } finally { global.setImmediate = realSetImmediate; }
});

t('_healExternalBusy：校准件登记直接清掉（不按中断收尾挂闸）', () => {
  const proto = {};
  installExternal(proto, {});
  let settled = 0;
  const self = {
    externalBusy: new Map([[7, { at: 0, file: 'auto_cali_for_user_param.gcode', event: 'reconciled' }]]),
    _settleExternal: () => { settled++; },
  };
  const r = proto._healExternalBusy.call(self, { name: 'H2D', stateStale: false }, 7, '空闲', 999999999);
  assert.strictEqual(r, true, '已处理');
  assert.strictEqual(self.externalBusy.has(7), false, '登记清掉');
  assert.strictEqual(settled, 0, '不走直打收尾');
});

t('静态锚：dispatcher start 分支校准件不登记 externalBusy / 不播报机端直打', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/services/dispatcher.js'), 'utf8');
  const i = src.indexOf('if (isCalibrationPrint(file))');
  assert.ok(i > 0, 'start 分支有校准件特判');
  const seg = src.slice(i, i + 500);
  assert.ok(seg.includes('系统校准打印'), '有系统校准打印日志');
  assert.ok(/else if \(this\.receiptHold\.has\(printer\.id\)\)/.test(seg), '非校准件走原持闸分支');
  assert.ok(src.includes('isCalibrationPrint,'), '从 pure 解构引入');
});

t('静态锚：sweep 清理 legacy external-auto_cali 闸 + 跳过校准件补登记', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/services/dispatch/external.js'), 'utf8');
  assert.ok(src.includes("const { isCalibrationPrint } = require('./pure');"), 'external.js 引入 isCalibrationPrint');
  assert.ok(/\/\^external-auto_cali\/i\.test\(String\(caliHold\)\)/.test(src), 'legacy external-auto_cali 闸匹配');
  assert.ok(src.includes('if (caliBusy && isCalibrationPrint(caliBusy.file)) this.externalBusy.delete(pid);'), 'legacy 校准登记清理');
  assert.ok(src.includes('if (isCalibrationPrint(st.subtaskName)) continue;'), '打印中对账跳过校准件补登记');
});

t('静态锚：state-machine heldExternal 对校准件残留闸单独文案（不再称机端直打）', () => {
  const src = fs.readFileSync(path.join(__dirname, '../public/state-machine.js'), 'utf8');
  assert.ok(src.includes('/^external-auto_cali/i.test(ridE)'), 'legacy 校准闸文案特判在位');
  assert.ok(src.includes('上一单是系统校准打印件'), '校准件专属提示文案在位');
  assert.ok(src.includes('上一单是机端直打件'), '普通直打提示保留');
});

console.log(`\n— v228 系统校准件不计机端直打：${pass} 通过 / ${fail} 失败 —`);
process.exit(fail ? 1 : 0);
