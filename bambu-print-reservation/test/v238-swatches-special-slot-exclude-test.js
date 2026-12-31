'use strict';
/* v238 提单色板特种槽隔离（曼波「特种耗材隔离在颜色分发域还是没修好」+ 截图实证：
   色板混入特种隔离槽的色——申请人点了特种色，服务端匹配层 candidateTrays 已排除特种槽
   （v124/v185b），实际分发按色距落到普通槽 = 用户意图与分发结果错位）。
   修：renderColorSwatches 与候选池同口径——①特种隔离槽（p.specialSlots）不进色板；
   ②幽灵外挂位（external && externalPresent===false / extAttached===null）同剔；
   ③已选色恰是被剔除槽的色 → 清空并提示重选（色板锁定态下只能来自旧色板）。 */
process.env.PLAZA_BITABLE_TABLE_ID = '';
process.env.PRINTER_HOSTS = '';
process.env.PRINTER_ACCESS_CODES = '';
process.env.PRINTER_SERIALS = '';
process.env.PRINTER_NAMES = '';
process.env.PRINTER_MODELS = '';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + '  ← ' + e.message); }
};

console.log('— v238 提单色板特种槽隔离 —');

const src = fs.readFileSync(path.join(__dirname, '../public/index-submit.js'), 'utf8');

/** 渲染 harness：最小 DOM + window.__printers 注入，回读色板 DOM 与 input 状态 */
function renderWith(printers, currentColor) {
  const elements = {};
  const mkEl = (id) => {
    const el = {
      id, value: currentColor || '', readOnly: false, style: {}, innerHTML: '', textContent: '',
      dataset: {},
    };
    elements[id] = el;
    return el;
  };
  const sandbox = {
    window: { __printers: printers },
    $: (id) => elements[id] || (elements[id] = mkEl(id)),
    document: { getElementById: (id) => elements[id] || (elements[id] = mkEl(id)), querySelector: () => null },
    fetch: async () => { throw new Error('no network in test'); },
    console,
    setTimeout, clearTimeout, setInterval, clearInterval,
    esc: (s) => String(s),
    nearestColorName: () => '',
    colorHintCheck: () => {},
    // 其余全局（renderSpecialTraySelect 等被同文件引用）给空实现兜底
    SLICED_PROBE: { allowedPrinters: [{ name: 'H2D' }] },
    slicedFilaments: () => [],
  };
  sandbox.window.document = sandbox.document;
  // 只抽 renderColorSwatches 及其直接依赖成函数作用域执行（整文件 require 会拉 DOM 全家桶）
  const start = src.indexOf('function renderColorSwatches');
  assert.ok(start > 0, 'renderColorSwatches 在位');
  const end = src.indexOf('\nfunction ', start + 10);
  const body = src.slice(start, end);
  // pickSlicedColor/updateSlicedColorName 由 renderColorSwatches 间接引用的只用 update
  const updateStart = src.indexOf('function updateSlicedColorName');
  const updateBody = updateStart > 0 ? src.slice(updateStart, src.indexOf('\n}', updateStart) + 2) : '';
  const fn = new vm.Script(body + '\n' + updateBody + '\nrenderColorSwatches();', { filename: 'swatches.js' });
  const ctx = vm.createContext(sandbox);
  fn.runInContext(ctx);
  return { box: elements.colorSwatchBox, input: elements.color, hint: elements.slicedColorName, sandbox };
}

t('特种隔离槽不进色板（同机普通槽照常；specialSlots 来自 /api/printers 契约字段）', () => {
  const printers = [{
    name: 'H2D', autoDispatch: true, specialSlots: ['AMS 0'],
    ams: [
      { slot: 'AMS 0', type: 'PETG-GFG60', colorHex: 'BEBEBE', external: false }, // 特种隔离（占位料名）
      { slot: 'AMS 1', type: 'PETG', colorHex: 'FFF144', external: false },
      { slot: 'AMS 2', type: 'PETG', colorHex: 'F82D29', external: false },
    ],
  }];
  const { box, input } = renderWith(printers, '');
  assert.strictEqual(input.readOnly, true, '色板出现后输入锁定');
  assert.ok(box.innerHTML.includes('FFF144'), '普通槽色在板');
  assert.ok(box.innerHTML.includes('F82D29'), '普通槽色在板');
  assert.ok(!box.innerHTML.includes('BEBEBE'), '特种槽色不进板');
});

t('幽灵外挂位不进色板（externalPresent=false 登记残留 / extAttached=null 无挤出机指向）', () => {
  const printers = [{
    name: 'H2D', autoDispatch: true, specialSlots: [],
    ams: [
      { slot: 'AMS 1', type: 'PLA', colorHex: 'FFFFFF', external: false },
      { slot: '外挂料盘·左', type: 'PETG-CF', colorHex: '1B1B1B', external: true, externalPresent: false },
      { slot: '外挂料盘·右', type: 'PLA', colorHex: 'DEF578', external: true, extAttached: null },
    ],
  }];
  const { box } = renderWith(printers, '');
  assert.ok(box.innerHTML.includes('FFFFFF'), 'AMS 槽色在板');
  assert.ok(!box.innerHTML.includes('1B1B1B'), '幽灵外挂（盘未实装）不进板');
  assert.ok(!box.innerHTML.includes('DEF578'), '幽灵外挂（无挤出机指向）不进板');
});

t('已选色恰是被剔除特种槽的色 → 清空已选 + 提示重选（防「选了特种色分到普通槽」）', () => {
  const printers = [{
    name: 'H2D', autoDispatch: true, specialSlots: ['AMS 0'],
    ams: [
      { slot: 'AMS 0', type: 'PETG-GFG60', colorHex: 'BEBEBE', external: false },
      { slot: 'AMS 1', type: 'PETG', colorHex: 'FFF144', external: false },
    ],
  }];
  const { input, hint } = renderWith(printers, '#BEBEBE');
  assert.strictEqual(input.value, '', '特种槽已选色被清空');
  assert.ok(/特种隔离|不可用/.test(hint.textContent), '提示重选：' + hint.textContent);
});

t('普通槽已选色不受影响（正常路径零行为变更）', () => {
  const printers = [{
    name: 'H2D', autoDispatch: true, specialSlots: ['AMS 0'],
    ams: [
      { slot: 'AMS 0', type: 'PETG-GFG60', colorHex: 'BEBEBE', external: false },
      { slot: 'AMS 1', type: 'PETG', colorHex: 'FFF144', external: false },
    ],
  }];
  const { input, hint } = renderWith(printers, '#FFF144');
  assert.strictEqual(input.value, '#FFF144', '普通色保持');
  assert.ok(!/特种隔离/.test(hint.textContent), '无误伤提示');
});

t('静态锚：剔除口径注释与 blockedHexes 在位；服务端匹配层 candidateTrays 特种排除未被回退', () => {
  const seg = src.slice(src.indexOf('function renderColorSwatches'));
  assert.ok(seg.includes('candidateTrays 同口径'), '口径注释在位');
  assert.ok(seg.includes('specialSlots.includes(t.slot)'), '特种槽剔除在位');
  assert.ok(seg.includes('externalPresent === false'), '幽灵外挂剔除在位');
  const pure = fs.readFileSync(path.join(__dirname, '../src/services/dispatch/pure.js'), 'utf8');
  assert.ok(pure.includes('!specialSlots.includes(t.slot)'), '匹配层特种隔离仍生效（未回退）');
});

console.log(`\n— v238 提单色板特种槽隔离：${pass} 通过 / ${fail} 失败 —`);
process.exit(fail ? 1 : 0);
