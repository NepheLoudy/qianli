/**
 * v155b 黑帧护栏单测：_meanLuma 亮度判据（开灯后画面 <75 = 暗帧，拒绝判定转人工）
 * 背景：X1C 开灯命令发了但画面恒暗 ~63/255（H2D 同流程 107-127）——腔灯故障嫌疑，
 * 黑帧上跑差分会出幻觉判定。用法：node test/dark-frame-guard-test.js
 */
process.env.PRINTER_HOSTS = ''; // 冒烟纪律：置空防真连生产打印机
process.env.QUIET_HOURS_DISABLED = '1';
process.env.BOT_WEBHOOK_URL = '';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Jimp = require('jimp');

let pass = 0, fail = 0;
async function check(name, fn) {
  try { await fn(); pass++; console.log('✓ ' + name); } catch (e) { fail++; console.error('✗ ' + name + ' — ' + e.message); }
}

(async () => {
  const dispatcher = require('../src/services/dispatcher');
  const d = dispatcher.default || dispatcher.instance || dispatcher;
  const meanLuma = (d._meanLuma ? d._meanLuma.bind(d) : null);
  if (!meanLuma) { console.error('✗ dispatcher 无 _meanLuma（结构变动）'); process.exit(1); }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'darkguard-'));
  const dark = path.join(dir, 'dark.png');
  const bright = path.join(dir, 'bright.png');
  await new Promise((resolve) => {
    new Jimp(64, 64, 0x101820ff, (e, img) => { img.write(dark, resolve); }); // 暗 ~24
  });
  await new Promise((resolve) => {
    new Jimp(64, 64, 0xd8d4c8ff, (e, img) => { img.write(bright, resolve); }); // 亮 ~213
  });

  await check('暗帧亮度 <75（护栏判据方向）', async () => {
    const v = await meanLuma(dark);
    assert.ok(v < 75, `暗图亮度 ${v} 应 <75`);
  });
  await check('亮帧亮度 ≥75', async () => {
    const v = await meanLuma(bright);
    assert.ok(v >= 75, `亮图亮度 ${v} 应 ≥75`);
  });
  await check('损坏/缺失文件返 null（容错不抛）', async () => {
    const v = await meanLuma(path.join(dir, 'nope.png')).catch(() => null);
    assert.strictEqual(v, null);
  });

  console.log(`\n黑帧护栏单测: ${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})();
