'use strict';
/* v241 审查修复批·权限口径收口（D 域审查 N1/N2/N3 结算）
   N1 审批指定机权限闸：approve 的 dispatch.assignedPrinter 过 checkPrinterPerm（此前复刻有闸、审批无闸——
      reviewer 可借审批把单派到无授权受控机）
   N2 /api/dispatch/pipeline 机队可见性过滤（走 filterFleetForUser 单一口径）
   N3 filterFleetForUser 从死代码转正：dispatch.js 真实调用（printers.js 内联两套口径并存防漂移）
   ⚠ 本测试只 require authStore/permStore/permGuard（不 require reservations/dispatch 路由真身——
     会拉起 reservationService/dispatcher 连生产打印机）；路由接线用源码锚。 */
process.env.PLAZA_BITABLE_TABLE_ID = '';
// 受控机必须是 config.printers 登记机（checkPrinterPerm 按名解析走 .env 清单）——登记一台「受控V」
process.env.PRINTER_HOSTS = '192.168.2.241';
process.env.PRINTER_NAMES = '受控V';
process.env.PRINTER_SERIALS = 'SER-V241-TEST';
process.env.PRINTER_ACCESS_CODES = '24212421';
process.env.PRINTER_MODELS = 'X1C';
process.env.API_TOKEN = 'v241-test-token';
const os = require('os');
const fs = require('fs');
const path = require('path');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'v241-perm-'));
process.env.AUTH_STORE_FILE = path.join(TMP, 'auth.json');
process.env.PERM_GROUPS_FILE = path.join(TMP, 'data', 'perm-groups.json');

const assert = require('assert');
const { checkPrinterPerm, filterFleetForUser } = require('../src/routes/permGuard');
const permStore = require('../src/services/permStore');
const authStore = require('../src/services/authStore');

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log(`✓ ${name}`); }
  catch (err) { fail++; console.error(`✗ ${name} — ${err.message}`); }
};
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

console.log('— v241 审查修复批·权限口径收口 —');

// 受控机组态：gV 组绑 1 号机（config.printers 序号+1），alice 有 dispatch、bob 仅 observe、carol 无授权
permStore.setGroup({ id: 'gV', name: '受控机V', printerIds: [1] });
authStore.register({ username: 'root241', password: 'pw-root-123456', displayName: 'ROOT' });
const mkUser = (username, role) => ({ username, role, id: 'u-' + username });
const FLEET = [
  { id: 1, name: '受控V' }, { id: 2, name: 'X1C' }, { id: 3, name: 'H2D' },
];

t('N1 行为：受控机无「分发」授权的 reviewer 审批指定机被拒（admin/api-token 恒过）', () => {
  permStore.setGrant({ username: 'alice', target: 'group:gV', perms: ['observe', 'dispatch'] });
  permStore.setGrant({ username: 'bob', target: 'group:gV', perms: ['observe'] });
  const denyBob = checkPrinterPerm(mkUser('bob', 'reviewer'), '受控V', 'dispatch');
  assert.ok(typeof denyBob === 'string' && denyBob.includes('分发'), 'bob（仅 observe）指定受控机 → 拒绝文案带「分发」');
  const denyCarol = checkPrinterPerm(mkUser('carol', 'reviewer'), '受控V', 'dispatch');
  assert.ok(typeof denyCarol === 'string', 'carol（无任何授权）指定受控机 → 拒绝');
  assert.strictEqual(checkPrinterPerm(mkUser('alice', 'reviewer'), '受控V', 'dispatch'), null, 'alice（有 dispatch）放行');
  assert.strictEqual(checkPrinterPerm(mkUser('admin0', 'admin'), '受控V', 'dispatch'), null, 'admin 恒过');
  assert.strictEqual(checkPrinterPerm({ username: 'api-token', role: 'member' }, '受控V', 'dispatch'), null, 'api-token 恒过');
});
t('N1 行为：未登记机/非受控机放行（现状语义不变）；未指定机（undefined）放行', () => {
  assert.strictEqual(checkPrinterPerm(mkUser('bob', 'reviewer'), 'H2D', 'dispatch'), null, '非受控机放行');
  assert.strictEqual(checkPrinterPerm(mkUser('bob', 'reviewer'), undefined, 'dispatch'), null, '审批未指定机 → 不经机闸');
  assert.strictEqual(checkPrinterPerm(mkUser('bob', 'reviewer'), '不存在机', 'dispatch'), null, '未登记机无受控概念');
});
t('N1 静态锚：reservations.js approve 在服务层调用前挂 checkPrinterPerm(dispatch)', () => {
  const src = read('src/routes/reservations.js');
  const at = src.indexOf("router.post('/:id/approve'");
  assert.ok(at >= 0, 'approve 路由存在');
  const seg = src.slice(at, at + 900);
  const gateAt = seg.indexOf("checkPrinterPerm(req.user, (dispatch || {}).assignedPrinter, 'dispatch')");
  assert.ok(gateAt > 0, '闸在位（对 dispatch.assignedPrinter）');
  const callAt = seg.indexOf('approveReservation(req.params.id');
  assert.ok(callAt > gateAt, '闸先于服务层调用（先拒后派）');
});
t('N2/N3 行为：filterFleetForUser（observe 口径）——无授权用户看不到受控机，admin/api-token 原样', () => {
  const visForCarol = filterFleetForUser(mkUser('carol', 'reviewer'), FLEET);
  assert.deepStrictEqual(visForCarol.map((p) => p.id), [2, 3], 'carol（无授权）看不到受控V');
  const visForBob = filterFleetForUser(mkUser('bob', 'reviewer'), FLEET);
  assert.strictEqual(visForBob.length, 3, 'bob（有 observe）看得到受控V——过滤口径是 observe 非 dispatch');
  assert.strictEqual(filterFleetForUser(mkUser('admin0', 'admin'), FLEET).length, 3, 'admin 全可见');
  assert.strictEqual(filterFleetForUser({ username: 'api-token', role: 'member' }, FLEET).length, 3, 'api-token 全可见');
});
t('N2 静态锚：dispatch.js pipeline 走 filterFleetForUser 且 queue/printing/holds/givenUp 均过滤', () => {
  const src = read('src/routes/dispatch.js');
  const at = src.indexOf("router.get('/pipeline'");
  assert.ok(at >= 0, 'pipeline 路由存在');
  const seg = src.slice(at, at + 1800);
  assert.ok(seg.includes('filterFleetForUser(req.user'), '机队走 filterFleetForUser（N3 死代码转正）');
  assert.ok(seg.includes('getQueueSnapshot().filter(inFleetByName)'), 'queue 按可见机名过滤');
  assert.ok(seg.includes('getPrintingSnapshot().filter(inFleetByName)'), 'printing 按可见机名过滤');
  assert.ok(seg.includes('listReceiptHold().filter(inFleetById)'), 'holds 按可见 printerId 过滤');
  assert.ok(seg.includes('listGivenUp().filter(inFleetByName)'), 'givenUp 按可见机名过滤');
});

process.exit(fail > 0 ? 1 : 0);
