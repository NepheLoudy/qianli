'use strict';
/* v240 审查修复批·安全/存档锚（架构工位 + UI 工位 P0/P1 结算）
   S1 机级权限闸挂序：requireUser 先于 requirePrinterPermAuto（此前 req.user 恒 undefined → 受控机全员 404）
   S2 畸形路径 id 一律 404（/api/printers/1.5/pause 曾绕过机级权限真打到 id=1 的机器——01-01 生产实锤）
   S3 凭证不出 DTO：getApiStates/toPublicDto 剥 accessCode+serial；WS 画面中继补 observe
   S4 permStore 损坏语义：隔离保留现场 + 非 admin fail-closed + admin 重写恢复；原子写
   S5 specialSlotsStore 原子写 + 损坏隔离可见；POST special-slots 畸形 body 400
   S6 paramModel 默认路径出部署目录；/api/health 匿名不回 stores 明细
   ⚠ 本测试只 require auth/permGuard/permStore/specialSlotsStore/paramModelStore（不连打印机）；
     路由组 printers.js 真身要拉起 printerManager，闸语义用「同款挂法」的迷你 app 做 HTTP 级验证 + 源码锚。 */
process.env.PLAZA_BITABLE_TABLE_ID = '';
process.env.PRINTER_HOSTS = '';
process.env.REGISTER_INVITE_CODE = '';
process.env.API_TOKEN = 'v240-test-token';
const os = require('os');
const fs = require('fs');
const path = require('path');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'v240-sec-'));
process.env.AUTH_STORE_FILE = path.join(TMP, 'auth.json');
process.env.PERM_GROUPS_FILE = path.join(TMP, 'data', 'perm-groups.json');
process.env.PRINTER_SPECIAL_SLOTS_FILE = path.join(TMP, 'data', 'special-slots.json');
process.env.PRINTER_SNAPSHOTS_DIR = path.join(TMP, 'data');
delete process.env.PARAM_MODEL_FILE;

const assert = require('assert');
const express = require('express');
const http = require('http');

let pass = 0, fail = 0;
const tasks = [];
const t = (name, fn) => tasks.push([name, fn]);
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

console.log('— v240 审查修复批·安全/存档锚 —');

// ---------- 迷你 app：复刻 printers.js 的 :id 子树挂法 ----------
const { requireUser } = require('../src/auth');
const { requirePrinterPermAuto } = require('../src/routes/permGuard');
const permStore = require('../src/services/permStore');
const authStore = require('../src/services/authStore');

let pauseHit = 0; // 畸形 id 探测若落到 handler，这里 +1（本测试绝不连打印机：handler 只计数）
const app = express();
app.use(express.json());
app.use('/api/printers/:id', requireUser(), requirePrinterPermAuto());
app.get('/api/printers/:id/probe', requireUser(), (req, res) => res.json({ ok: true, id: parseInt(req.params.id, 10) }));
app.post('/api/printers/:id/pause', requireUser('reviewer', 'admin'), (req, res) => { pauseHit++; res.json({ paused: parseInt(req.params.id, 10) }); });

let server, BASE;
function jget(p, headers, method = 'GET') {
  return fetch(BASE + p, { method, headers: Object.assign({ 'Content-Type': 'application/json' }, headers || {}), body: method === 'GET' ? undefined : '{}' })
    .then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
}

t('S1 闸挂序源码锚：printers.js 的 :id 子树 requireUser() 先于 requirePrinterPermAuto，且 special-slots 已下移到闸后', () => {
  const src = read('src/routes/printers.js');
  const gate = src.indexOf("router.use('/:id', requireUser(), requirePrinterPermAuto())");
  assert.ok(gate >= 0, '闸挂法含 requireUser()');
  assert.ok(!src.includes("router.use('/:id', requirePrinterPermAuto())"), '旧挂法（无 requireUser）已退役');
  const ss = src.indexOf("router.get('/:id/special-slots'");
  assert.ok(ss > gate, 'special-slots 在闸之后注册');
});
t('S1 HTTP：受控机——匿名 401（不是 404）/ admin 令牌 200 / 有 observe 的成员 200 / 无授权成员 404', async () => {
  permStore.setGroup({ id: 'gP', name: '捐助机', printerIds: [6] });
  permStore.setGrant({ username: 'alice', target: 'group:gP', perms: ['observe'] });
  permStore.setGrant({ username: 'bob', target: 'group:gP', perms: ['observe', 'settings'] });
  permStore.setGrant({ username: 'rev', target: 'group:gP', perms: ['observe'] }); // reviewer：机级只有 observe
  permStore.setGrant({ username: 'bobrev', target: 'group:gP', perms: ['observe', 'settings'] }); // reviewer：机级齐
  const r = await jget('/api/printers/6/probe');
  assert.strictEqual(r.status, 401, '匿名先撞登录闸（原挂法这里会 404）');
  const a = await jget('/api/printers/6/probe', { 'X-API-Token': 'v240-test-token' });
  assert.strictEqual(a.status, 200, 'admin 令牌可达受控机（原挂法 admin 也 404）');
  assert.strictEqual(a.body.id, 6);
  const alice = await jget('/api/printers/6/probe', { Cookie: 'bambu_session=' + TOKENS.alice });
  assert.strictEqual(alice.status, 200, 'observe 成员可读');
  const carol = await jget('/api/printers/6/probe', { Cookie: 'bambu_session=' + TOKENS.carol });
  assert.strictEqual(carol.status, 404, '无授权成员 404（不泄露存在性）');
});
t('S1 HTTP：受控机写操作按机级 settings 判——reviewer 只有 observe → 403；有 settings → 放行到角色闸', async () => {
  const rev = await jget('/api/printers/6/pause', { Cookie: 'bambu_session=' + TOKENS.rev }, 'POST');
  assert.strictEqual(rev.status, 403, '机级 settings 缺失=403');
  assert.strictEqual(pauseHit, 0, '未落到 handler');
  const bob = await jget('/api/printers/6/pause', { Cookie: 'bambu_session=' + TOKENS.bob }, 'POST');
  assert.strictEqual(bob.status, 403, '有 settings 但角色是 member → 角色闸 403');
  const bobRev = await jget('/api/printers/6/pause', { Cookie: 'bambu_session=' + TOKENS.bobrev }, 'POST');
  assert.strictEqual(bobRev.status, 200, 'settings+reviewer 放行');
  assert.strictEqual(pauseHit, 1);
});
t('S2 畸形路径 id：1.5 / 1abc / 06x 一律 404，不落到 handler（含 admin 令牌）', async () => {
  const before = pauseHit;
  for (const id of ['1.5', '1abc', '06x', '1e0', ' 1']) {
    const r = await jget(`/api/printers/${encodeURIComponent(id)}/pause`, { 'X-API-Token': 'v240-test-token' }, 'POST');
    assert.strictEqual(r.status, 404, `id=${JSON.stringify(id)} 应 404，实际 ${r.status}`);
    const g = await jget(`/api/printers/${encodeURIComponent(id)}/probe`, { 'X-API-Token': 'v240-test-token' });
    assert.strictEqual(g.status, 404, `GET id=${JSON.stringify(id)} 应 404`);
  }
  assert.strictEqual(pauseHit, before, '畸形 id 全被闸拦，handler 零执行');
  const ok = await jget('/api/printers/06/probe', { 'X-API-Token': 'v240-test-token' });
  assert.strictEqual(ok.status, 200, '规范数字串（含前导 0）仍放行');
});
t('S3 凭证不出 DTO：getApiStates 剥 accessCode/serial；/available 与 GET /:id 过 toPublicDto；visual-chain 拍照读原始对象', () => {
  const mgr = read('src/printer/manager.js');
  const seg = mgr.slice(mgr.indexOf('getApiStates() {'), mgr.indexOf('getApiStates() {') + 2500);
  assert.ok(seg.includes('accessCode: _secretAccessCode, serial: _secretSerial, ...publicFields'), 'getApiStates 解构剥凭证');
  assert.ok(seg.includes('...publicFields,'), 'DTO 由剥后字段拼');
  assert.ok(mgr.includes('module.exports.toPublicDto = toPublicDto;'), 'toPublicDto 已导出');
  const pr = read('src/routes/printers.js');
  assert.ok(pr.includes('res.json(printers.map(printerManager.toPublicDto))'), '/available 出口剥凭证');
  assert.ok(pr.includes('res.json(printerManager.toPublicDto(printer))'), 'GET /:id 出口剥凭证');
  assert.ok(!/res\.json\(printers\);/.test(pr), '不再原样回 getAvailablePrinters');
  const vc = read('src/services/dispatch/visual-chain.js');
  assert.ok(vc.includes('accessCode: fleetRaw.accessCode'), '补光拍照认证字段改读原始对象（DTO 已无凭证）');
  assert.ok(!vc.includes('accessCode: fleet.accessCode'), '不再从 DTO 取 accessCode');
});
t('S3 WS 画面中继补 observe：upgrade 内 checkPrinterPerm(user, p.id, "observe")', () => {
  const idx = read('src/index.js');
  const i = idx.indexOf('function handleCameraUpgradeInner');
  const seg = idx.slice(i, idx.indexOf('wssCamera.handleUpgrade', i));
  assert.ok(seg.includes("checkPrinterPerm(user, p.id, 'observe')"), 'observe 校验在 handleUpgrade 之前');
});
t('S4 permStore 损坏：隔离保留现场 + 非 admin fail-closed + admin 恒通 + 重写恢复', async () => {
  assert.strictEqual(permStore.isCorrupt(), null, '起点健康');
  fs.writeFileSync(permStore.FILE, '{ "groups": [ { "id": "gP"'); // 半截 JSON
  // 直接改缓存看不见的路径：写盘后缓存按 mtime 失配重读
  const res = permStore.resolvePrinterPerms({ username: 'carol', role: 'member' }, 6);
  assert.deepStrictEqual(res, [], '损坏态非 admin=受控无授权（拒）');
  assert.deepStrictEqual(permStore.resolvePrinterPerms({ username: 'alice', role: 'member' }, 6), [], '原 observe 成员同样拒');
  assert.deepStrictEqual(permStore.resolvePrinterPerms({ username: 'boss', role: 'admin' }, 6), permStore.KINDS, 'admin 恒通');
  assert.deepStrictEqual([...permStore.visiblePrinterIds({ username: 'carol', role: 'member' }, [1, 6])], [], '机队全不可见');
  const c = permStore.isCorrupt();
  assert.ok(c && typeof c.quarantined === 'string', '损坏态可见');
  assert.ok(!fs.existsSync(permStore.FILE), '原文件已改名（不再被下次 save 覆盖）');
  assert.ok(fs.existsSync(c.quarantined), '隔离文件保留现场');
  const carol = await jget('/api/printers/6/probe', { Cookie: 'bambu_session=' + TOKENS.carol });
  assert.strictEqual(carol.status, 404, 'HTTP 层 fail-closed');
  permStore.setGroup({ id: 'gNew', name: '重建', printerIds: [] }); // admin 经面板重写
  assert.strictEqual(permStore.isCorrupt(), null, '重写后恢复');
  const carol2 = await jget('/api/printers/6/probe', { Cookie: 'bambu_session=' + TOKENS.carol });
  assert.strictEqual(carol2.status, 200, '恢复后非受控机回到现状放行');
});
t('S4/S5 原子写：save 后目录无 .tmp 残留；文件可解析', () => {
  const dir = path.dirname(permStore.FILE);
  assert.ok(!fs.readdirSync(dir).some((f) => f.endsWith('.tmp')), 'perm 无 .tmp 残留');
  const ss = require('../src/services/specialSlotsStore');
  ss.set('H2D', ['A1', 'A1', ' B2 ']);
  assert.deepStrictEqual(ss.get('H2D'), ['A1', 'B2'], '去重去空格');
  assert.ok(!fs.readdirSync(dir).some((f) => f.endsWith('.tmp')), 'special 无 .tmp 残留');
  assert.strictEqual(ss.isSpecial('H2D', 'A1'), true);
});
t('S5 specialSlotsStore 损坏：隔离 + isCorrupt 可见 + 按空清单；重新 set 即恢复', () => {
  const ss = require('../src/services/specialSlotsStore');
  fs.writeFileSync(process.env.PRINTER_SPECIAL_SLOTS_FILE, 'not json [[[');
  assert.deepStrictEqual(ss.get('H2D'), [], '损坏期空清单');
  const c = ss.isCorrupt();
  assert.ok(c && fs.existsSync(c.quarantined), '隔离文件在');
  assert.strictEqual(ss.isCorrupt() !== null, true);
  ss.set('H2D', ['A1']);
  assert.strictEqual(ss.isCorrupt(), null, '重写后恢复');
  assert.deepStrictEqual(ss.get('H2D'), ['A1']);
});
t('S5 POST special-slots 畸形 body 400（源码锚）', () => {
  const pr = read('src/routes/printers.js');
  const i = pr.indexOf("router.post('/:id/special-slots'");
  const seg = pr.slice(i, i + 1200);
  assert.ok(seg.includes('if (!Array.isArray(slots) || slots.some((s) => typeof s !== \'string\' || !s.trim()))'), '数组+非空字符串校验在位');
  assert.ok(seg.includes("return res.status(400).json({ error: 'slots 必须是槽位名字符串数组（清空请传 []）' })"), '400 文案在位');
});
t('S6 paramModel 默认路径落数据区（不再在部署目录内）', () => {
  const pm = require('../src/services/paramModelStore');
  assert.strictEqual(pm.FILE, path.join(TMP, 'data', 'param-model.json'), '默认路径=数据区 param-model.json');
  assert.ok(!pm.FILE.startsWith(path.join(__dirname, '..')), '不在仓库/部署目录内');
});
t('S6 /api/health 匿名不回 stores 明细（源码锚）', () => {
  const idx = read('src/index.js');
  const i = idx.indexOf("app.get('/api/health'");
  const seg = idx.slice(i, idx.indexOf('res.json(body);', i));
  assert.ok(seg.includes('if (viewer) body.stores = {'), 'stores 仅登录可见');
  assert.ok(seg.includes('permCorrupt: require(\'./services/permStore\').isCorrupt()'), '权限档损坏态随 stores 透出');
  assert.ok(seg.includes('specialSlotsCorrupt'), '特种槽损坏态随 stores 透出');
});

// ---------- 启动 ----------
let TOKENS = {};
(async () => {
  authStore.register({ username: 'rootacc', password: 'pw-root-123456', displayName: 'ROOT' }); // 首位=admin（占位，不可降权）
  for (const [u, role] of [['alice', 'member'], ['bob', 'member'], ['carol', 'member'], ['rev', 'reviewer'], ['bobrev', 'reviewer']]) {
    const usr = authStore.register({ username: u, password: 'pw-' + u + '-123456', displayName: u.toUpperCase() });
    if (role !== usr.role) authStore.setRole(usr.id, role);
    TOKENS[u] = authStore.createSession(usr.id);
  }
  await new Promise((resolve) => { server = http.createServer(app).listen(0, '127.0.0.1', resolve); });
  BASE = 'http://127.0.0.1:' + server.address().port;
  for (const [name, fn] of tasks) {
    try { await fn(); pass++; console.log('  ✓ ' + name); }
    catch (e) { fail++; console.log('  ✗ ' + name + '  ← ' + e.message); }
  }
  server.close();
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* 临时目录清理失败不影响结论 */ }
  console.log(`\n— v240 审查修复批·安全/存档锚：${pass} 通过 / ${fail} 失败 —`);
  process.exit(fail ? 1 : 0);
})();
