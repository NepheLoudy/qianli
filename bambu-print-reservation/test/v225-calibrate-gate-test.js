'use strict';
/* v225 全量校准前置判据修复单测（曼波 12-27「现在这些交互按钮又坏了，现在显示这个，也一并修复了」）
   实案：状态页「全量校准」按钮弹 409「全机校准需要 AMS 内有料……当前 AMS 槽位为空」，
   但 H2D/X1C 的 AMS 明明满着料。
   根因：v196 预检读 `st.raw.ams.trays`（printerStates[id] 上从无 raw 字段——raw 只在
   client.getState()），st.raw 恒 undefined → trays 恒 {} → amsEmpty 恒 true → full 被
   409 死锁。修复：改读归一化 st.ams（= client.getAmsTrays()，v223 已剔幽灵外挂位），
   判据 amsHasFilament = 存在非外挂且料型非空的槽。 */
process.env.PRINTER_HOSTS = '';
process.env.PRINTER_ACCESS_CODES = '';
process.env.PRINTER_SERIALS = '';
process.env.PRINTER_NAMES = '';
process.env.PRINTER_MODELS = '';
process.env.PRINTER_SNAPSHOTS_DIR = require('os').tmpdir() + '/v225-nosnap';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Client = require('../src/printer/client.js');
const { amsHasFilament } = Client;

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + '  ← ' + e.message); }
};

function mkClient(state) {
  const c = new Client({ host: '1.2.3.4', serial: 'S', accessCode: 'C' });
  c.state = state;
  c.client = { getFullState: () => c.state };
  return c;
}

console.log('— v225 全量校准 AMS 前置判据 —');

t('amsHasFilament 导出且签名可用', () => {
  assert.strictEqual(typeof amsHasFilament, 'function', 'client.js 须导出 amsHasFilament');
});

t('真机形态：H2D 归一化 ams（AMS0-3 有料 + 外挂）→ 有料放行', () => {
  const c = mkClient({
    raw: { print: { vir_slot: [{ id: '254', tray_type: 'PETG-CF', cols: ['161616'] }] } },
    ams: {
      trays: {
        '0': { id: 0, type: 'PETG', colorHex: 'C1C1C1' },
        '1': { id: 1, type: 'PETG', colorHex: 'FFF144' },
        '2': { id: 2, type: 'PLA', colorHex: 'F72323' },
        '3': { id: 3, type: 'PETG', colorHex: '161616' },
      },
      trayNow: 255, existBits: '1',
    },
  });
  const st = { ams: c.getAmsTrays() };
  assert.strictEqual(amsHasFilament(st), true, 'H2D AMS 满料不得再判空');
});

t('X1C 形态：AMS 至少一槽有料 → 放行', () => {
  const c = mkClient({
    raw: { print: {} },
    ams: {
      trays: { '1': { id: 1, type: 'PLA', colorHex: 'C1C1C1' }, '2': { id: 2, type: 'PETG', colorHex: 'F72323' } },
      trayNow: 255, existBits: '1',
    },
  });
  assert.strictEqual(amsHasFilament({ ams: c.getAmsTrays() }), true);
});

t('P1S 实案形态：AMS 槽全空（existBits 0 / trays {}）→ 判空拦截（v196 原意保留）', () => {
  const c = mkClient({ raw: { print: {} }, ams: { trays: {}, trayNow: 254, existBits: '0' } });
  const st = { ams: c.getAmsTrays() };
  assert.strictEqual(amsHasFilament(st), false);
});

t('AMS 装槽但无料（type 空）→ 判空；只有外挂料架有料 → 仍判空（外挂不参与供料标定）', () => {
  const c1 = mkClient({
    raw: { print: {} },
    ams: { trays: { '0': { id: 0, type: '', colorHex: '' } }, trayNow: 255, existBits: '1' },
  });
  assert.strictEqual(amsHasFilament({ ams: c1.getAmsTrays() }), false, '空槽不算有料');
  const c2 = mkClient({
    raw: { print: {} },
    ams: { trays: {}, trayNow: 254, existBits: '0' },
    vtTray: { type: 'PLA', colorHex: 'FF0000' },
  });
  const trays = c2.getAmsTrays();
  assert.ok(trays.some((x) => x.external && x.type), '外挂条目在场');
  assert.strictEqual(amsHasFilament({ ams: trays }), false, '仅外挂有料不满足 full 的 AMS 条件');
});

t('异常输入（null / 无 ams / 非数组）→ false（不抛）', () => {
  assert.strictEqual(amsHasFilament(null), false);
  assert.strictEqual(amsHasFilament({}), false);
  assert.strictEqual(amsHasFilament({ ams: 'oops' }), false);
});

t('静态锚：校准端点改读归一化 st.ams，退役 st.raw 误读', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/routes/printers.js'), 'utf8');
  const i = src.indexOf("router.post('/:id/calibrate'");
  assert.ok(i >= 0, '校准端点必须在位');
  const block = src.slice(i, i + 3200);
  assert.ok(block.includes('amsHasFilament(st)'), '预检须走 amsHasFilament(st)');
  const code = block.replace(/\/\/[^\n]*/g, ''); // 注释可提旧代码，防的是活代码
  assert.ok(!/st\.raw/.test(code), '不得再读不存在的 st.raw（v196 死锁根因）');
  assert.ok(/amsEmpty/.test(block) && /if \(amsEmpty\)/.test(block), '空判据保留，非空放行');
  const cli = fs.readFileSync(path.join(__dirname, '../src/printer/client.js'), 'utf8');
  assert.ok(cli.includes('function amsHasFilament(state)'), 'helper 定义在位');
  assert.ok(cli.includes('module.exports.amsHasFilament = amsHasFilament;'), 'helper 已导出');
});

console.log(`\n— v225 全量校准 AMS 前置判据：${pass} 通过 / ${fail} 失败 —`);
process.exit(fail ? 1 : 0);
