'use strict';
/* v237 临时取件闸自动放行兜底（曼波「c5p已经重启，如果还是用不了先临时上个自动放行保证工期吧」）
   相机不可用期间保工期：env HOLD_AUTO_RELEASE_MS_<机名归一>（如 HOLD_AUTO_RELEASE_MS_C5P=300000）
   设置正数后，该机任意非 manual- 取件闸（含 external- 残板闸）挂置超阈值即自动摘闸放行，
   plaza+单据历史留痕；manual- 人工闸不受影响；相机恢复后删 env 即回纯视觉确认。 */
process.env.PLAZA_BITABLE_TABLE_ID = '';
process.env.PRINTER_HOSTS = '';
process.env.PRINTER_ACCESS_CODES = '';
process.env.PRINTER_SERIALS = '';
process.env.PRINTER_NAMES = '';
process.env.PRINTER_MODELS = '';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { installAcceptance } = require('../src/services/dispatch/acceptance');

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + '  ← ' + e.message); }
};

console.log('— v237 临时取件闸自动放行兜底 —');

t('静态锚：sweepReceiptHoldTtl 含 HOLD_AUTO_RELEASE_MS_<机名> 兜底分支（manual 豁免/history/plaza；v242-T6 recheck 块入窗后扩窗）', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/services/dispatch/acceptance.js'), 'utf8');
  const i = src.indexOf('proto.sweepReceiptHoldTtl');
  assert.ok(i > 0);
  const seg = src.slice(i, i + 4200);
  assert.ok(seg.includes("HOLD_AUTO_RELEASE_MS_"), 'env 键在位');
  assert.ok(seg.includes('临时自动放行'), '留痕文案在位');
  assert.ok(seg.includes("data: { via: 'temp-auto-release' }"), '单据历史 via=temp-auto-release');
  assert.ok(seg.includes('if (String(rid).startsWith(\'manual-\')) continue;'), 'manual- 闸豁免保留');
  assert.ok(seg.indexOf("HOLD_AUTO_RELEASE_MS_") < seg.indexOf("if (String(rid).startsWith('external-')) continue;"), 'external 闸也能被临时兜底放行（顺序在 external skip 之前）');
});

t('行为：相机 dead 时超阈值自动 releaseHold 且写 plaza/历史；manual 闸不动；未超阈值不动', () => {
  const proto = {};
  installAcceptance(proto, { storeSafe: (fn) => { try { fn(); } catch { /* ignore */ } }, notifyUserDm: () => {} });
  const released = [];
  const plazaEv = [];
  const self = {
    receiptHold: new Map([[5, 'R20261229-005'], [1, 'R20261229-008'], [2, 'manual-x']]),
    receiptHoldAt: new Map([[5, Date.now() - 600000], [1, Date.now() - 60000], [2, Date.now() - 999999]]),
    releaseHold: (pid) => { released.push(pid); self.receiptHold.delete(Number(pid)); self.receiptHoldAt.delete(Number(pid)); return { recordId: 'x' }; },
    _holdEscalate: new Map(),
  };
  // stub modules via env & fake printerManager? sweep reads printerManager.getApiStates
  const pm = require('../src/printer/manager');
  const orig = pm.getApiStates;
  pm.getApiStates = () => [
    { id: 5, name: '闪铸C5P' },
    { id: 1, name: 'H2D' },
    { id: 2, name: 'X1C' },
  ];
  // v241（B 域审查 P0-B）：兜底武装条件加 cameraHealth.isDead——相机 dead 才盲摘（v237 语境=C5P 相机半死保工期）
  const cam = require('../src/services/cameraHealth');
  const origIsDead = cam.isDead;
  cam.isDead = (name) => String(name).includes('C5P');
  const plaza = require('../src/services/plaza');
  const origPlaza = plaza.append;
  plaza.append = (e) => { plazaEv.push(e); };
  process.env.HOLD_AUTO_RELEASE_MS_C5P = '300000';
  try {
    proto.sweepReceiptHoldTtl.call(self);
  } finally {
    pm.getApiStates = orig;
    cam.isDead = origIsDead;
    plaza.append = origPlaza;
    delete process.env.HOLD_AUTO_RELEASE_MS_C5P;
  }
  assert.deepStrictEqual(released, [5], '仅相机 dead 的 C5P 超阈值被放行');
  assert.ok(self.receiptHold.has(1), 'H2D 未超阈值/未配置/相机健康不动');
  assert.ok(self.receiptHold.has(2), 'manual 闸永不被动');
  assert.ok(plazaEv.some((e) => e.event === '临时自动放行'), 'plaza 留痕');
});

t('v241 新语义：相机健康（未 dead）时兜底不盲摘——验收判「有件」挂的闸不被 5 分钟放掉', () => {
  const proto = {};
  installAcceptance(proto, { storeSafe: (fn) => { try { fn(); } catch { /* ignore */ } }, notifyUserDm: () => {} });
  const released = [];
  const self = {
    receiptHold: new Map([[5, 'R20270103-001']]),
    receiptHoldAt: new Map([[5, Date.now() - 600000]]),
    releaseHold: (pid) => { released.push(pid); return { recordId: 'x' }; },
    _holdEscalate: new Map(),
  };
  const pm = require('../src/printer/manager');
  const orig = pm.getApiStates;
  pm.getApiStates = () => [{ id: 5, name: '闪铸C5P' }];
  const cam = require('../src/services/cameraHealth');
  const origIsDead = cam.isDead;
  cam.isDead = () => false; // 相机健康
  process.env.HOLD_AUTO_RELEASE_MS_C5P = '300000';
  try {
    proto.sweepReceiptHoldTtl.call(self);
  } finally {
    pm.getApiStates = orig;
    cam.isDead = origIsDead;
    delete process.env.HOLD_AUTO_RELEASE_MS_C5P;
  }
  assert.deepStrictEqual(released, [], '相机健康时兜底不放行（视觉链自会摘闸）');
});

console.log(`\n— v237 临时取件闸自动放行兜底：${pass} 通过 / ${fail} 失败 —`);
process.exit(fail ? 1 : 0);
