/**
 * v155i 报错码断料族单测：HMS 0200-000X 族（131073/131074/131078 实锤）人话翻译
 * 背景：H2D 断料暂停实案——暂停群播只发裸码 HMS 131073，无人知道该续料。
 * describeHmsDecimal 按高/低 16 位拆键 + wiki 形态别名双收录。
 * 用法：node test/error-codes-hms-test.js
 */
const assert = require('assert');
const ec = require('../src/services/errorCodes');

let pass = 0, fail = 0;
function check(name, fn) { try { fn(); pass++; console.log('✓ ' + name); } catch (e) { fail++; console.error('✗ ' + name + ' — ' + e.message); } }

check('131073（0x00020001）→ 耗材用尽/续料恢复（曼波现场核对实锤）', () => {
  const d = ec.describeHmsDecimal(131073);
  assert.ok(d, '应命中');
  assert.strictEqual(d.phase, 'during');
  assert.ok(d.desc.includes('耗材用尽'), 'desc 应含耗材用尽: ' + d.desc);
  assert.ok(d.action.includes('续料'), 'action 应含续料: ' + d.action);
  assert.ok(d.action.includes('恢复'), 'action 应含恢复');
});

check('131074 / 131078（0x00020002/0006）同族命中', () => {
  assert.ok(ec.describeHmsDecimal(131074).desc.includes('耗材用尽'));
  assert.ok(ec.describeHmsDecimal(131078).desc.includes('耗材用尽') || ec.describeHmsDecimal(131078).desc.includes('料盘'));
});

check('wiki 展示形态别名（0200-0001）同样命中', () => {
  assert.ok(ec.describeHms(0x0200, 0x0001).desc.includes('耗材用尽'));
  assert.ok(ec.describeHms(0x0200, 0x0006).desc.includes('料盘'));
});

check('describeHms 拆分直查：attr=2,code=1 命中', () => {
  assert.ok(ec.describeHms(2, 1).desc.includes('耗材用尽'));
});

check('原表回归：0300-8015 断料条目不丢', () => {
  assert.ok(ec.describeHms(0x0300, 0x8015).desc.includes('断料'));
});

check('未知码返 null（不编造）', () => {
  assert.strictEqual(ec.describeHmsDecimal(999999999), null);
  assert.strictEqual(ec.describeHmsDecimal(0), null);
  assert.strictEqual(ec.describeHmsDecimal(-5), null);
});

console.log(`\n报错码断料族单测: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
