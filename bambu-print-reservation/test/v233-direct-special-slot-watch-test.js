'use strict';
/* v233 机端直打前 3 分钟特种槽误用监听（曼波令「对有 ams 的机器遇到机器端直接发的打印任务，
   在打印前 3 分钟要监听一下是否误用了特种槽耗材，遇到就熔断（前几分钟一般是准备工作）」）
   实现：机端直打开打 → 前 3 分钟每 3s 读原始报文 print.mapping（ams_mapping/ams_mapping2 兜底）
   → 映射槽位名（AMS N / 外挂料盘·左…）→ 与特种槽隔离清单比对 → 命中即 stopPrintOnPrinter
   熔断 + plaza/DM/直打历史留痕。纯函数 directSpecialSlotHit 可单测。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { directSpecialSlotHit } = require('../src/services/dispatch/pure');

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + '  ← ' + e.message); }
};

const fleet = {
  name: 'H2D',
  ams: [
    { slot: 'AMS 0', trayId: 0, external: false, type: 'PETG' },
    { slot: 'AMS 1', trayId: 1, external: false, type: 'PETG' },
    { slot: 'AMS 2', trayId: 2, external: false, type: 'PLA' },
    { slot: '外挂料盘·左', amsId: 254, trayId: 0, external: true, type: 'PETG-CF' },
  ],
};

console.log('— v233 机端直打前 3 分钟特种槽误用监听 —');

t('mapping [0] + 特种槽 AMS 0 → 命中', () => {
  const r = directSpecialSlotHit({ mapping: [0] }, fleet, ['AMS 0']);
  assert.strictEqual(r.hit, true);
  assert.deepStrictEqual(r.matched, ['AMS 0']);
  assert.deepStrictEqual(r.ids, [0]);
});

t('mapping [2] + 特种槽 AMS 0 → 不命中（用的普通槽）', () => {
  const r = directSpecialSlotHit({ mapping: [2] }, fleet, ['AMS 0']);
  assert.strictEqual(r.hit, false);
  assert.deepStrictEqual(r.slotNames, ['AMS 2']);
});

t('外挂虚拟位 254 映射到外挂槽名并命中特种清单', () => {
  const r = directSpecialSlotHit({ mapping: [254] }, fleet, ['外挂料盘·左']);
  assert.strictEqual(r.hit, true);
  assert.deepStrictEqual(r.matched, ['外挂料盘·左']);
});

t('无特种槽清单 / 空 mapping / 非数组 mapping 安全不命中', () => {
  assert.strictEqual(directSpecialSlotHit({ mapping: [0] }, fleet, []).hit, false);
  assert.strictEqual(directSpecialSlotHit({ mapping: [] }, fleet, ['AMS 0']).hit, false);
  assert.strictEqual(directSpecialSlotHit({ mapping: null }, fleet, ['AMS 0']).hit, false);
  assert.strictEqual(directSpecialSlotHit(null, fleet, ['AMS 0']).hit, false);
});

t('ams_mapping 兜底 + 字符串数字 + 未知槽位回退 AMS N 命名', () => {
  const r = directSpecialSlotHit({ ams_mapping: ['0'] }, { ams: [] }, ['AMS 0']);
  assert.strictEqual(r.hit, true);
  assert.deepStrictEqual(r.matched, ['AMS 0']);
});

t('静态锚：dispatcher 监听方法/熔断/3 分钟窗口 + 直打开打&对账补登记双接线', () => {
  const disp = fs.readFileSync(path.join(__dirname, '../src/services/dispatcher.js'), 'utf8');
  assert.ok(disp.includes('_startDirectSpecialWatch(printer) {'), '启动监听方法在位');
  assert.ok(disp.includes('_fuseDirectSpecial(pid, printer, file, res) {'), '熔断方法在位');
  assert.ok(disp.includes("DIRECT_SPECIAL_WATCH_MS || 3 * 60 * 1000"), '窗口默认 3 分钟');
  assert.ok(disp.includes("printerManager.stopPrintOnPrinter(key)"), '熔断调停机指令');
  assert.ok(disp.includes('if (!isCalibrationPrint(file)) this._startDirectSpecialWatch(printer);'), 'jobEvent start 直打分支接线（校准件排除）');
  assert.ok(disp.includes("notifyReviewersDm(`⛔ 机端直打熔断："), '熔断 DM reviewer');
  const ext = fs.readFileSync(path.join(__dirname, '../src/services/dispatch/external.js'), 'utf8');
  assert.ok(ext.includes("this._startDirectSpecialWatch(st)"), '对账补登记直打也挂监听');
});

t('静态锚：定高多帧择优（H2D 按基准差分最小帧选判定帧）', () => {
  const vc = fs.readFileSync(path.join(__dirname, '../src/services/dispatch/visual-chain.js'), 'utf8');
  assert.ok(vc.includes('定高多帧择优'), '多帧择优日志锚');
  assert.ok(vc.includes('const candidates = [];'), '候选帧收集');
  assert.ok(vc.includes('compareWithBaseline(printerName, c.path)'), '按基准差分选帧');
});

console.log(`\n— v233 机端直打前 3 分钟特种槽误用监听：${pass} 通过 / ${fail} 失败 —`);
process.exit(fail ? 1 : 0);
