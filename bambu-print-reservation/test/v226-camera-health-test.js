'use strict';
/* v226 相机通道健康度 + 取件闸自愈单测（曼波 12-28「让 c5p 以后也别再有这种问题了」）
   实案：C5P 相机 8080 半死反复发作（12-24~12-28 多日）：发单验收拍照 20s 超时一轮接一轮
   （12-27 一天 16 轮），闸摘不掉、卡单；没有人话状态/升级（observer 看不到），只有现场
   断电重启能恢复；重启后系统也不主动复验（队列空时 hold 永久挂着）。
   修：①cameraHealth 记录拍照成败（snapshot 唯一出口）→ 连续失败≥3 判 dead；
       ②/api/printers 透出 cameraHealth → 状态页「📷 相机无响应 · 需现场断电重启」徽标；
       ③验收拍照失败分支 dead 时：退避 30min + 轨迹/DM 说清「断电重启」；
       ④printerConnect 回线事件（重启/脱网恢复）→ 清退避并触发一次复验自愈。 */
process.env.PRINTER_HOSTS = '';
process.env.PRINTER_ACCESS_CODES = '';
process.env.PRINTER_SERIALS = '';
process.env.PRINTER_NAMES = '';
process.env.PRINTER_MODELS = '';
process.env.PRINTER_SNAPSHOTS_DIR = require('os').tmpdir() + '/v226-nosnap';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ch = require('../src/services/cameraHealth');

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + '  ← ' + e.message); }
};

console.log('— v226 相机通道健康度 + 取件闸自愈 —');

t('reportFail 阈值：1/2 轮不判死，第 3 轮 dead（becameDead 只翻一次）', () => {
  ch._reset();
  let r = ch.reportFail('闪铸C5P', '抽帧超时 20s');
  assert.strictEqual(r.dead, false); assert.strictEqual(r.fails, 1); assert.strictEqual(r.becameDead, false);
  r = ch.reportFail('闪铸C5P', '抽帧超时 20s');
  assert.strictEqual(r.dead, false); assert.strictEqual(r.fails, 2);
  r = ch.reportFail('闪铸C5P', 'connect ETIMEDOUT 192.168.2.226:8080');
  assert.strictEqual(r.dead, true); assert.strictEqual(r.fails, 3); assert.strictEqual(r.becameDead, true);
  assert.ok(r.since > 0, 'since=首判 dead 时刻');
  const since1 = r.since;
  r = ch.reportFail('闪铸C5P', '抽帧超时 20s');
  assert.strictEqual(r.dead, true); assert.strictEqual(r.becameDead, false, '已 dead 不再翻 becameDead');
  assert.strictEqual(r.since, since1, 'since 不被后续失败刷新');
  assert.strictEqual(ch.isDead('闪铸C5P'), true);
});

t('reportOk 自愈：清零失败计数、摘 dead、recovered 只翻一次', () => {
  ch._reset();
  ch.reportFail('闪铸C5P', 'e1'); ch.reportFail('闪铸C5P', 'e2'); ch.reportFail('闪铸C5P', 'e3');
  assert.strictEqual(ch.isDead('闪铸C5P'), true);
  const r1 = ch.reportOk('闪铸C5P');
  assert.strictEqual(r1.recovered, true, 'dead→ok 翻转');
  assert.strictEqual(ch.isDead('闪铸C5P'), false);
  const h = ch.get('闪铸C5P');
  assert.strictEqual(h.fails, 0); assert.strictEqual(h.dead, false); assert.strictEqual(h.since, null);
  assert.strictEqual(h.lastError, null); assert.ok(h.lastOkAt > 0);
  const r2 = ch.reportOk('闪铸C5P');
  assert.strictEqual(r2.recovered, false, '连续 ok 不重复报恢复');
});

t('多机隔离 + 空名安全 + 成功穿插清零（非连续不判死）', () => {
  ch._reset();
  ch.reportFail('闪铸C5P', 'e'); ch.reportFail('闪铸C5P', 'e');
  ch.reportOk('闪铸C5P');
  ch.reportFail('闪铸C5P', 'e'); ch.reportFail('闪铸C5P', 'e');
  assert.strictEqual(ch.isDead('闪铸C5P'), false, '中间成功过 = 不连续，不能判死');
  ch.reportFail('闪铸C5P', 'e');
  assert.strictEqual(ch.isDead('闪铸C5P'), true);
  assert.strictEqual(ch.isDead('H2D'), false, '别的机不受影响');
  assert.strictEqual(ch.get('不存在的机'), null);
  assert.deepStrictEqual(ch.reportFail('', 'x'), { dead: false, fails: 0, becameDead: false, since: null });
  assert.deepStrictEqual(ch.reportOk(''), { recovered: false });
  ch._reset();
});

t('静态锚：snapshot 唯一出口报健康度（成功 OK / 失败 fail）', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/services/cameraSnapshots.js'), 'utf8');
  assert.ok(src.includes("require('./cameraHealth').reportOk(name)"), '成功拍照上报 reportOk');
  assert.ok(src.includes("require('./cameraHealth').reportFail(name, err.message)"), '失败拍照上报 reportFail');
});

t('静态锚：manager 透出 cameraHealth + 发 printerConnect 回线事件', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/printer/manager.js'), 'utf8');
  assert.ok(src.includes("require('../services/cameraHealth').get(p.name)"), 'getApiStates 透出 cameraHealth');
  assert.ok(/notifyListeners\('printerConnect'/.test(src), 'handleConnect 发 printerConnect');
});

t('静态锚：验收失败分支 dead 退避 30min + 断电重启话术 + 轨迹词表内 type', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/services/dispatch/acceptance.js'), 'utf8');
  assert.ok(src.includes("require('../cameraHealth').isDead(printerName)"), '验收分支读 cameraHealth');
  assert.ok(src.includes('VISUAL_CAMDEAD_RETRY_MS'), 'dead 退避可配');
  assert.ok(src.includes('需现场断电重启'), 'DM/轨迹须明说断电重启');
  assert.ok(src.includes("verdict: 'camera-dead'"), '轨迹 data verdict=camera-dead');
  assert.ok(src.includes("{ type: 'visual-round', data: { verdict: 'camera-dead' } }"), 'type 用受控词表 visual-round');
  const store = require('../src/services/reservationStore');
  const types = (store.HISTORY_EVENT_TYPES || (store.default && store.default.HISTORY_EVENT_TYPES) || []);
  if (types.length) assert.ok(types.includes('visual-round'), 'visual-round 在词表内');
});

t('静态锚：dispatcher 回线事件触发复验（清退避 + 节流 + manual 闸不碰）', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/services/dispatcher.js'), 'utf8');
  assert.ok(src.includes("printerManager.on('printerConnect'"), '监听 printerConnect');
  const i = src.indexOf("printerManager.on('printerConnect'");
  const block = src.slice(i, i + 1600);
  assert.ok(block.includes('acceptRetryBlockUntil = 0'), '回线清退避');
  assert.ok(block.includes('lastAcceptFor = null'), '回线清 lastAcceptFor 去重键');
  assert.ok(block.includes('_acceptanceOnDispatch'), '回线触发发单级验收');
  assert.ok(block.includes("startsWith('manual-')"), 'manual- 运维闸不碰');
  assert.ok(block.includes('VISUAL_CONNECT_ACCEPT_MS'), '回线触发节流可配');
});

t('静态锚：状态页相机无响应徽标', () => {
  const html = fs.readFileSync(path.join(__dirname, '../public/status.html'), 'utf8');
  assert.ok(html.includes('p.cameraHealth && p.cameraHealth.dead'), '卡片消费 cameraHealth.dead');
  assert.ok(html.includes('相机无响应 · 需现场断电重启'), '徽标文案');
});

console.log(`\n— v226 相机通道健康度 + 取件闸自愈：${pass} 通过 / ${fail} 失败 —`);
process.exit(fail ? 1 : 0);
