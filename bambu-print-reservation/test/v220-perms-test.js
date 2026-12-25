/**
 * v220 权限架构测试（曼波令「账号权限架构隔离：分组管理打印机并给指定人员开放
 * 某组或某台打印机的分发、观察、更改设置等权限」）：
 *   permStore：组 CRUD / 授权 CRUD / resolvePrinterPerms 并集与继承 / visiblePrinterIds 过滤
 *   permGuard.checkPrinterPerm：admin 恒通 / 受控机判定 / 机名解析 / 非受控放行
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

// 隔离：manager 0 台 + perms 文件走临时
process.env.PLAZA_BITABLE_TABLE_ID = '';
process.env.PRINTER_HOSTS = '';
process.env.PERM_GROUPS_FILE = path.join(os.tmpdir(), 'v220-perms-' + Date.now() + '.json');

const permStore = require('../src/services/permStore');
const { checkPrinterPerm } = require('../src/routes/permGuard');

const checks = [];
function check(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => { checks.push(`✓ ${name}`); })
    .catch((e) => { checks.push(`✗ ${name} — ${e.message}`); });
}

const user = (n, r) => ({ username: n, role: r || 'member', displayName: n });

(async () => {
  await check('组 CRUD：建/改/删 + printerIds 去重', () => {
    permStore.setGroup({ name: '教室区', printerIds: [1, 2, 2] });
    let gs = permStore.groups();
    assert.strictEqual(gs.length, 1);
    assert.deepStrictEqual(gs[0].printerIds, [1, 2], '去重');
    const g = permStore.setGroup({ id: gs[0].id, name: '教室区B', printerIds: [1, 3] });
    assert.strictEqual(g.name, '教室区B');
    permStore.deleteGroup(gs[0].id);
    assert.strictEqual(permStore.groups().length, 0);
  });

  await check('授权 CRUD：定位增改删 + perms 白名单过滤', () => {
    permStore.setGroup({ id: 'gX', name: '组X', printerIds: [7] });
    permStore.setGrant({ username: '甲', target: 'group:gX', perms: ['observe', 'bogus', 'dispatch'] });
    const g = permStore.grants().find((x) => x.username === '甲');
    assert.deepStrictEqual(g.perms, ['observe', 'dispatch'], '非法 perm 被滤');
    permStore.setGrant({ username: '甲', target: 'group:gX', perms: ['observe'] });
    assert.deepStrictEqual(permStore.grants().find((x) => x.username === '甲').perms, ['observe']);
    permStore.setGrant({ username: '甲', target: 'group:gX', perms: [] }); // 空=删
    assert.ok(!permStore.grants().some((x) => x.username === '甲'), '空 perms=删授权');
  });

  await check('resolvePrinterPerms：admin 恒全通 / 组并集 / 无记录=null（不可见）', () => {
    permStore.setGroup({ id: 'gA', name: '组A', printerIds: [11, 12] });
    permStore.setGrant({ username: '乙', target: 'group:gA', perms: ['observe', 'dispatch'] });
    permStore.setGrant({ username: '乙', target: 'printer:12', perms: ['settings'] });
    const admin = { username: 'boss', role: 'admin' };
    assert.deepStrictEqual(permStore.resolvePrinterPerms(admin, 11), permStore.KINDS, 'admin 全通');
    // 机 11（组授权）：observe+dispatch；机 12（直指+组）：三合一并集
    assert.deepStrictEqual(permStore.resolvePrinterPerms(user('乙'), 11), ['observe', 'dispatch']);
    assert.deepStrictEqual(permStore.resolvePrinterPerms(user('乙'), 12).includes('settings'), true, '直指授权并入');
    // v216 安全语义：受控机+无记录=拒绝（空数组，不可见不可动）；非受控机=null 放行
    assert.deepStrictEqual(permStore.resolvePrinterPerms(user('丙'), 11), [], '受控机无授权=拒绝');
    assert.strictEqual(permStore.resolvePrinterPerms(user('乙'), 99), null, '非受控机=null 放行');
  });

  await check('checkPrinterPerm：admin/api-token 恒放行 / 受控判定 / 机名解析', () => {
    permStore.setGroup({ id: 'gB', name: '组B', printerIds: [21] });
    permStore.setGrant({ username: '丙', target: 'printer:21', perms: ['observe'] });
    const admin = { username: 'boss', role: 'admin' };
    assert.strictEqual(checkPrinterPerm(admin, 21, 'settings'), null, 'admin 恒通');
    assert.strictEqual(checkPrinterPerm({ username: 'api-token', role: 'admin' }, 21, 'settings'), null, 'api-token 恒通');
    assert.strictEqual(checkPrinterPerm(user('丙'), 21, 'observe'), null, 'observe ✓');
    assert.notStrictEqual(checkPrinterPerm(user('丙'), 21, 'dispatch'), null, '无 dispatch=拒');
    assert.strictEqual(checkPrinterPerm(user('丁'), 21, 'observe'), '权限不足：该打印机需要「观察」权限', '无记录=不可见拒');
    // 机名解析：H2D 若未受控=放行（现状）
    assert.strictEqual(checkPrinterPerm(user('丙'), 'H2D', 'settings'), null, '非受控机名=放行');
  });

  await check('visiblePrinterIds：无 grants=null（全可见）/ 有 grants=受控机按人过滤', () => {
    // 重建：组B(机21 授权给 丙) + 机 99 非受控
    permStore.setGrant({ username: '丙', target: 'printer:21', perms: ['observe'] });
    const vis = permStore.visiblePrinterIds(user('丙'), [21, 99, 55]);
    assert.ok(vis.has(21) && vis.has(99), '授权机+非受控机可见');
    const vis2 = permStore.visiblePrinterIds(user('丁'), [21, 99, 55]);
    assert.ok(!vis2.has(21), '丁无授权：受控机不可见');
    assert.ok(vis2.has(99), '非受控机可见');
    const visAdmin = permStore.visiblePrinterIds(user('boss', 'admin'), [21]);
    assert.strictEqual(visAdmin, null, 'admin 全可见');
  });

  try { fs.unlinkSync(process.env.PERM_GROUPS_FILE); } catch { }

  console.log(`\nv220 权限架构: ${checks.filter((c) => c.startsWith('✓')).length} 通过 / ${checks.filter((c) => c.startsWith('✗')).length} 失败 —`);
  for (const c of checks) console.log('  ' + c);
  if (checks.some((c) => c.startsWith('✗'))) process.exit(1);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
