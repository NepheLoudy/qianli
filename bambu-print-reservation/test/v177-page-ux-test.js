/**
 * v177 页面 UX 批测试：②①过滤搜索 / ②②页内取件码 / ②③单据详情深链
 * 后端行为：acceptance.getPickupCodeFor 抽段 eval 真跑（一单一码/过期清理/查无返回 null）
 * 后端口径：routes/reservations.js 静态锚——withPickupCodes 只挂本人/reviewer 口径，
 *   且 GET /api/dispatch/queue（全员可读）绝不透码（码=一次性 skipVisual 直摘强凭证）
 * 前端锚：index-list.js 三档过滤、搜索防抖、取件码行内、详情弹层+深链
 * 用法：node test/stub-test-v177-page-ux.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

let pass = 0, failures = 0;
function check(name, fn) { try { fn(); pass++; console.log(`✓ ${name}`); } catch (err) { failures++; console.error(`✗ ${name} — ${err.message}`); } }

// ---------- ① getPickupCodeFor 行为（抽段真跑，不 require dispatcher——防真连打印机） ----------
const acc = fs.readFileSync(path.join(__dirname, '../src/services/dispatch/acceptance.js'), 'utf8');
const segStart = acc.indexOf('proto.getPickupCodeFor = function');
assert.ok(segStart > 0, 'acceptance.js 必须定义 proto.getPickupCodeFor');
const segEnd = acc.indexOf('\n  /**', segStart); // 下一方法 JSDoc 头
assert.ok(segEnd > segStart, 'getPickupCodeFor 段必须以注释块收尾（抽段锚）');
const makeGet = new Function('PICKUP_CODE_TTL_MS', `const proto = {};\n${acc.slice(segStart, segEnd)}\nreturn proto.getPickupCodeFor;`);
const getPickupCodeFor = makeGet(24 * 3600 * 1000);

check('getPickupCodeFor：一单一码反查（返回 code+expiresAt）', () => {
  const d = { pickupCodes: new Map() };
  const now = Date.now();
  d.pickupCodes.set('111111', { recordId: 'R001', printerId: 'p1', expiresAt: now + 1000 });
  d.pickupCodes.set('222222', { recordId: 'R002', printerId: 'p2', expiresAt: now + 1000 });
  const pk = getPickupCodeFor.call(d, 'R001');
  assert.strictEqual(pk.code, '111111');
  assert.ok(pk.expiresAt > now, 'expiresAt 透出');
});
check('getPickupCodeFor：过期码顺路清理且查无', () => {
  const d = { pickupCodes: new Map() };
  d.pickupCodes.set('333333', { recordId: 'R003', printerId: 'p1', expiresAt: Date.now() - 1 });
  assert.strictEqual(getPickupCodeFor.call(d, 'R003'), null, '过期即查无');
  assert.strictEqual(d.pickupCodes.size, 0, '过期码顺路删除（与 issuePickupCode 同款清扫）');
});
check('getPickupCodeFor：查无（已消费/无此单）返回 null', () => {
  const d = { pickupCodes: new Map() };
  assert.strictEqual(getPickupCodeFor.call(d, 'R404'), null);
});

// ---------- ② 路由透出口径静态锚 ----------
const routes = fs.readFileSync(path.join(__dirname, '../src/routes/reservations.js'), 'utf8');
check('withPickupCodes 权限口径：本人∨reviewer/admin 才透码', () => {
  assert.ok(routes.includes("['reviewer', 'admin'].includes(req.user.role)"), 'reviewer/admin 白名单口径');
  assert.ok(routes.includes('r.submittedBy === req.user.id'), '本人口径（submittedBy 比对）');
  assert.ok(routes.includes('dispatcher.getPickupCodeFor(r.id)'), '走 dispatcher 反查（单一实现）');
});
check('列表 GET / 两分支与 :id 详情端点都过 withPickupCodes', () => {
  const listBranch = routes.indexOf('router.get(\'/\'');
  const idBranch = routes.indexOf('router.get(\'/:id\'');
  assert.ok(routes.slice(listBranch).includes('withPickupCodes(records.map(slimReservation), req)'), '分页形态透码');
  assert.ok(routes.slice(listBranch).includes('withPickupCodes(reservations.map(slimReservation), req)'), '数组形态透码');
  // v178：:id 详情改走 slimReservationDetail 裁剪（剥服务器路径）——透码口径不变
  assert.ok(routes.slice(idBranch, idBranch + 600).includes('withPickupCodes([slimReservationDetail(reservation)], req)[0]'), ':id 详情透码');
});
check('码绝不进 /api/dispatch/queue（全员可读端点）', () => {
  const dq = fs.readFileSync(path.join(__dirname, '../src/routes/dispatch.js'), 'utf8');
  assert.ok(!dq.includes('pickupCode'), 'dispatch/queue 端点不得出现 pickupCode 字段');
});
check('acceptance 注释口径：路由层可见性纪律留痕', () => {
  assert.ok(acc.includes('只对申请人本人与 reviewer/admin 透出'), 'getPickupCodeFor 注释带调用纪律');
});

// ---------- ③ 前端锚（index-list.js / index.html） ----------
const listJs = fs.readFileSync(path.join(__dirname, '../public/index-list.js'), 'utf8');
const indexHtml = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
check('②① 三档过滤：onlyPending ∧ onlyMine ∧ 关键字', () => {
  assert.ok(indexHtml.includes('id="onlyMine"'), '「只看我的」控件存在');
  assert.ok(indexHtml.includes('id="listSearch"'), '搜索框存在');
  assert.ok(listJs.includes("$('onlyMine')?.checked && !(ME && r.submittedBy === ME.id)"), '只看我的=本人单');
  assert.ok(listJs.includes('const hay ='), '关键字 haystack 拼接存在');
  assert.ok(listJs.includes('onListSearchInput'), '搜索防抖入口存在');
  assert.ok(listJs.includes('__listSearchTimer = setTimeout(loadList, 250)'), '防抖 250ms');
});
check('②② 等取件行内展示取件码（有字段才渲染——可见性由后端管）', () => {
  assert.ok(listJs.includes('r.pickupCode ? ` · 取件码 <b>${esc(r.pickupCode)}</b>'), '行内取件码渲染');
  assert.ok(listJs.includes('/print-pickup ${esc(r.pickupCode)}'), '带飞书回复用法指路');
});
check('②③ 详情弹层+深链：openRecordDetail/maybeOpenDeepLink/boot 接线', () => {
  assert.ok(listJs.includes('async function openRecordDetail('), '详情弹层函数');
  assert.ok(listJs.includes("new URLSearchParams(location.search).get('id')"), '深链 ?id= 解析');
  assert.ok(listJs.includes('history.replaceState'), '打开即清参（防 15s 轮询重复弹）');
  assert.ok(listJs.includes("class=\"recLink\""), '单号可点击（recLink）');
  const fleet = fs.readFileSync(path.join(__dirname, '../public/index-fleet.js'), 'utf8');
  assert.ok(fleet.includes('maybeOpenDeepLink()'), 'boot 序挂深链入口');
});
check('详情弹层走 :id 全量端点（列表 DTO 截 history，详情必须全量）', () => {
  assert.ok(listJs.includes("/api/reservations/${encodeURIComponent(id)}"), '详情拉 :id 端点');
});

console.log(`\n${pass} 项通过，${failures} 项失败`);
process.exit(failures ? 1 : 0);
