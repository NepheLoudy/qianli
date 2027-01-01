'use strict';
/* v227 Creator 5 系列相机流对齐手册单测（曼波 12-28「我是彻底断电，相机模块我觉得是你代码问题，从手册里看下」）
   手册（Parallel-7/flashforge-api-docs → Creator-5-Series wiki + endpoints_creator5_1.9.2）：
   Creator 5/5 Pro 的 8080 MJPEG 流常开、API 无法开关；streamCtrl_cmd 全系 no-op。
   而 v194 起的 MJPEG 代理按 5M 系经验（A5P 需 open 才出流）写：每会话冷启发 open、teardown 发 close
   ——对 Creator 5 系列本不该发（若 1.9.9 固件把 streamCtrl 兑现了，teardown 的 close 就是把流关死）。
   修：isCreator5Model 判定 → Creator 5 系列 startStream/stopStream 置 null（直连 8080）；5M 系保留。 */
process.env.PRINTER_HOSTS = '';
process.env.PRINTER_ACCESS_CODES = '';
process.env.PRINTER_SERIALS = '';
process.env.PRINTER_NAMES = '';
process.env.PRINTER_MODELS = '';
process.env.PRINTER_SNAPSHOTS_DIR = require('os').tmpdir() + '/v227-nosnap';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const FF = require('../src/printer/flashforge.js');
const { isCreator5Model } = FF;

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + '  ← ' + e.message); }
};

console.log('— v227 Creator 5 系列相机流对齐手册 —');

t('isCreator5Model：Creator 5 / Creator 5 Pro 命中，5M 系与其它不命中', () => {
  assert.strictEqual(isCreator5Model('Creator 5 Pro'), true);
  assert.strictEqual(isCreator5Model('Creator 5'), true);
  assert.strictEqual(isCreator5Model('creator 5 pro'), true, '大小写不敏感');
  assert.strictEqual(isCreator5Model('Creator 5 Pro '), true, '尾空格容错（^ 锚仍命中）');
  assert.strictEqual(isCreator5Model('AD5M Pro'), false, 'A5P 5M 系保留 open/close 语义');
  assert.strictEqual(isCreator5Model('Adventurer 5M Pro'), false);
  assert.strictEqual(isCreator5Model('Creator 3 Pro'), false, '老 Creator 不误伤');
  assert.strictEqual(isCreator5Model(''), false);
  assert.strictEqual(isCreator5Model(null), false);
  assert.strictEqual(isCreator5Model(undefined), false);
  assert.strictEqual(FF.isCreator5Model, isCreator5Model, '模块导出同一函数');
});

t('静态锚：MJPEG 代理按机型跳过 streamCtrl（Creator 5 不发 open/close）', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/routes/printers.js'), 'utf8');
  assert.ok(src.includes('FlashforgeClient.isCreator5Model(p.model)'), 'subscribeMjpeg 用 isCreator5Model 判定');
  const i = src.indexOf('const skipStreamCtrl = FlashforgeClient.isCreator5Model(p.model);');
  assert.ok(i >= 0, 'skipStreamCtrl 判定在位');
  const seg = src.slice(i, i + 900);
  assert.ok(/startStream:\s*!skipStreamCtrl && client/.test(seg), 'startStream 受 skipStreamCtrl 门控');
  assert.ok(/stopStream:\s*!skipStreamCtrl && client/.test(seg), 'stopStream 受 skipStreamCtrl 门控');
  assert.ok(seg.includes('createMjpegHub'), '仍在同一 hub 创建块内');
});

t('静态锚：flashforge.js 定义并导出 isCreator5Model + 手册口径注释', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/printer/flashforge.js'), 'utf8');
  assert.ok(src.includes('function isCreator5Model(model)'), '函数定义在位');
  assert.ok(src.includes('module.exports.isCreator5Model = isCreator5Model;'), '已导出');
  assert.ok(/streamCtrl_cmd.*no-op|no-op.*streamCtrl_cmd/.test(src), '注释写明手册结论（no-op）');
});

t('静态锚：PRINTER-LAN-API 手册勘正（旧「与 5M 同构需 open」口径退役）', () => {
  const md = fs.readFileSync(path.join(__dirname, '../PRINTER-LAN-API.md'), 'utf8');
  // v240 锚随 v239 文档重写更新：条文改为「停发 streamCtrl open/close」（去掉加粗符取稳定子串，避免再被排版改动打漂）
  assert.ok(md.includes('停发 streamCtrl open/close'), '勘正条文在位（v227 起 Creator 5 系列停发 streamCtrl）');
  assert.ok(md.includes('1.9.9 实测推翻此口径'), 'v239 勘误在位：1.9.9 上 close 被兑现（不再写「全系 no-op」）');
  assert.ok(!md.includes('与 5M 系同构——需 `streamCtrl_cmd open` 开流'), '旧的「同构需 open」断言已删');
});

console.log(`\n— v227 Creator 5 系列相机流对齐手册：${pass} 通过 / ${fail} 失败 —`);
process.exit(fail ? 1 : 0);
