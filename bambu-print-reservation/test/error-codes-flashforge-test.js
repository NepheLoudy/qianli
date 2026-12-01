/**
 * v155q 闪铸 errorCode 码表单测：E0163 断料暂停实锤 + 段级 fallback 不编造语义
 * 背景：C5P /detail 原始报文 status:pause + errorCode:"E0163"，曼波现场确认「耗材断料
 * 机器报错」——此前暂停播报只读拓竹 HMS，闪铸永远「HMS 未知」。
 * 用法：node test/error-codes-flashforge-test.js
 */
const assert = require('assert');
const ec = require('../src/services/errorCodes');

let pass = 0, fail = 0;
function check(name, fn) { try { fn(); pass++; console.log('✓ ' + name); } catch (e) { fail++; console.error('✗ ' + name + ' — ' + e.message); } }

check('E0163 → 耗材用尽/断料暂停 + 续料恢复动作（C5P 实锤条目）', () => {
  const d = ec.describeFlashforge('E0163');
  assert.ok(d, '应命中');
  assert.strictEqual(d.phase, 'during');
  assert.ok(d.desc.includes('断料'), 'desc: ' + d.desc);
  assert.ok(d.action.includes('续料'), 'action: ' + d.action);
  assert.ok(d.action.includes('恢复'), 'action 应含恢复');
});

check('未实锤 E01xx → 段级 fallback（断料/卡料/堵料族），不编造精确语义', () => {
  const d = ec.describeFlashforge('E0142');
  assert.ok(d, '应给段级描述');
  assert.ok(d.desc.includes('进料/挤出'), d.desc);
  assert.ok(d.desc.includes('E0142'), '段级描述应带原码供核对');
});

check('未实锤 E02xx → 运动/温度段级 fallback', () => {
  const d = ec.describeFlashforge('E0205');
  assert.ok(d && d.desc.includes('运动/温度'), d && d.desc);
});

check('大小写归一 + 空串/乱码返 null', () => {
  assert.ok(ec.describeFlashforge('e0163'), '小写应命中');
  assert.strictEqual(ec.describeFlashforge(''), null);
  assert.strictEqual(ec.describeFlashforge(null), null);
  assert.strictEqual(ec.describeFlashforge('X9999'), null);
});

check('原表回归：E0100/E0109 既有条目不丢，describe() 通道仍通', () => {
  assert.ok(ec.describeFlashforge('E0100').desc.includes('料站'));
  assert.ok(ec.describeFlashforge('E0109').desc.includes('计米器'));
  assert.ok(ec.describe('E0100'), 'describe 通道应仍能查到闪铸码');
});

console.log(`\n闪铸错误码单测: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
