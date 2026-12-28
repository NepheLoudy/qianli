'use strict';
/* v232 H2D 板位对齐检测假阳性暂停不熔断（曼波「可以」）
   2026-12-29 H2D R20261229-006 实案：开打后 124s 机端 pause，progress=0，HMS 83918988
   （0x0500-808C Build plate offset / AI 板位对齐检测假阳性——板放正也会刹停，屏幕点
   「忽略并继续」即可恢复）；旧逻辑把「start 5min 内 progress=0 的暂停」一律当文件级
   失败，早期失败熔断自动取消系统单 → 用户看到单子莫名消失。
   修：0500-808C 入码表（HMS_HEX + DEC_CODES）带 recoverablePause:true；dispatcher paused
   分支识别可恢复暂停 → 不熔断、保持 PAUSE 等人点继续。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ec = require('../src/services/errorCodes');

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + '  ← ' + e.message); }
};

console.log('— v232 H2D 板位对齐检测假阳性暂停不熔断 —');

t('describeHmsDecimal(83918988) 命中 0500-808C 且带 recoverablePause', () => {
  const d = ec.describeHmsDecimal(83918988);
  assert.ok(d, '应命中');
  assert.strictEqual(d.phase, 'during');
  assert.strictEqual(d.recoverablePause, true);
  assert.ok(/板偏移|对齐/.test(d.desc), 'desc 说明板位对齐检测: ' + d.desc);
  assert.ok(/忽略并继续|继续/.test(d.action), 'action 指引屏幕点继续: ' + d.action);
});

t('describeHms(0x0500, 0x808C) 大写查表命中（hex 字母大小写归一）', () => {
  const d = ec.describeHms(0x0500, 0x808C);
  assert.ok(d && d.recoverablePause === true);
  const upper = ec.describeHms(0x0300, 0x400A);
  assert.ok(upper && upper.desc.includes('振动校准'), '已有大写字母键 0300-400A 现在也能命中');
});

t('describe(83918988) 位图直查命中 + 带 recoverablePause', () => {
  const d = ec.describe(83918988);
  assert.ok(d && d.recoverablePause === true);
});

t('静态锚：dispatcher paused 分支可恢复暂停不触发早期失败熔断', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/services/dispatcher.js'), 'utf8');
  assert.ok(src.includes('const recoverablePause = Boolean('), 'recoverablePause 判定在位');
  assert.ok(src.includes('Number(hmsVal) === 83918988'), '按十进制码识别 83918988');
  assert.ok(src.includes('if (recoverablePause) {'), '可恢复暂停先分支');
  assert.ok(/else if \(progress === 0 && withinEarly\)/.test(src), '其余 progress=0 暂停才走早期失败熔断');
  assert.ok(src.includes('不触发早期失败熔断'), '日志说明');
});

console.log(`\n— v232 H2D 板位对齐检测假阳性暂停不熔断：${pass} 通过 / ${fail} 失败 —`);
process.exit(fail ? 1 : 0);
