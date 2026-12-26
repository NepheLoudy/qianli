/**
 * AMS 特种槽位隔离单测（2026-11-20 v124 曼波令）
 * 语义：特种槽（AMS 未录入特种料、机端料型占位）从自动分发全链路排除——
 * ①buildAmsMapping 自动映射不选 ②amsCoversColors 多色判定不认 ③precheck 料位初审不判；
 * 唯一入口=提单「特种耗材开关」手动指定（prefTray 随单走审批/分发「指定即权威」通道）。
 * 用法：node test/special-slots-test.js（环境隔离不连生产）
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');

process.env.PLAZA_BITABLE_TABLE_ID = '';
process.env.PRINTER_HOSTS = '';
process.env.DISPATCH_STATE_FILE = path.join(os.tmpdir(), `bambu-test-ss-${Date.now()}.json`);
process.env.PRINTER_SPECIAL_SLOTS_FILE = path.join(os.tmpdir(), `bambu-test-ss-store-${Date.now()}.json`);

const specialSlotsStore = require('../src/services/specialSlotsStore');
const { buildAmsMapping } = require('../src/services/dispatcher');

let pass = 0;
let failures = 0;
function check(name, fn) {
  try {
    fn();
    pass++;
    console.log(`✓ ${name}`);
  } catch (err) {
    failures++;
    console.error(`✗ ${name} — ${err.message}`);
  }
}

check('store：set 全量覆盖/去重/get/isSpecial/all 基本语义', () => {
  const r = specialSlotsStore.set('H2D', ['AMS 0·槽3', 'AMS 0·槽3', '']);
  assert.deepStrictEqual(r.specialSlots, ['AMS 0·槽3'], '重复与空串去重');
  assert.deepStrictEqual(specialSlotsStore.get('H2D'), ['AMS 0·槽3']);
  assert.ok(specialSlotsStore.isSpecial('H2D', 'AMS 0·槽3'));
  assert.ok(!specialSlotsStore.isSpecial('H2D', 'AMS 0·槽1'));
  assert.ok(!specialSlotsStore.isSpecial('X1C', 'AMS 0·槽3'), '按机隔离不串机');
  assert.ok(specialSlotsStore.all()['H2D']);
  specialSlotsStore.set('H2D', []);
  assert.deepStrictEqual(specialSlotsStore.get('H2D'), [], '空清单=清空（delete 键）');
  assert.throws(() => specialSlotsStore.set('', ['x']), /printerName/);
});

check('分发自动映射：特种槽被排除——普通槽照选', () => {
  specialSlotsStore.set('H2D', ['AMS 0·槽2']);
  const fm = buildAmsMapping(
    { color: '', materialExclude: [] },
    { name: 'H2D', ams: [
      { slot: 'AMS 0·槽1', type: 'PETG', colorHex: 'FF0000', amsId: 0, trayId: 1 },
      { slot: 'AMS 0·槽2', type: 'PETG', colorHex: '00FF00', amsId: 0, trayId: 2 }, // 特种隔离槽（显示绿 PETG 实为特种料）
      { slot: 'AMS 0·槽3', type: 'PETG', colorHex: '0000FF', amsId: 0, trayId: 3 },
    ] },
    { filaments: [{ type: 'PETG', colorHex: '00FF00' }] }, // 内嵌色恰好=隔离槽显示色（旧逻辑会选中它=废料）
  );
  assert.notStrictEqual(fm.amsMapping2[0].slot_id, 2, '必须跳过隔离槽（同色特种槽不得被自动选中）');
  assert.ok([1, 3].includes(fm.amsMapping2[0].slot_id), '在剩余普通槽中取最近色');
  specialSlotsStore.set('H2D', []);
});

check('v142 全部槽不可用（隔离/无料/外挂）→ 抛错拒收（v161b：不瞎回落也不滞留）', () => {
  specialSlotsStore.set('H2D', ['AMS 0·槽1', 'AMS 0·槽2']);
  // v161b 语义升级：材料维度无可用槽=确定性拒收（rejection→取消收尾），
  // 旧文案「转人工核对」随曼波令「不要人工，直接拒收」退役
  assert.throws(() => buildAmsMapping(
    { color: '', materialExclude: [] },
    { name: 'H2D', ams: [
      { slot: 'AMS 0·槽1', type: 'PETG', colorHex: 'FF0000', amsId: 0, trayId: 1 },
      { slot: 'AMS 0·槽2', type: 'PETG', colorHex: '00FF00', amsId: 0, trayId: 2 },
    ] },
    { filaments: [{ type: 'PETG', colorHex: '00FF00' }] },
  ), /料位不匹配（无同材料有料槽/, '全隔离不再瞎回落默认槽（可能空槽/跨材料/左喷嘴外挂）——拒收不滞留');
  specialSlotsStore.set('H2D', []);
  // v142 外挂盘排除：左喷嘴外挂（external:true amsId 254）绝不进自动映射——
  // 林心怡实案（PLA 黑件色距最近命中外挂左盘→左喷嘴→外挂无料卡死）
  // **v182 语义反转（曼波裁决 2026-12-15「外挂正常匹配+喷嘴隔离」）**：外挂盘与 AMS
  // 同池，色 exact 命中外挂=正确行为（当年事故根源=外挂无料的占位条目；现防线=type
  // 非空才进候选+断料 HMS 兜底）；H2D 双喷嘴机端按 ams_id 分料道天然喷嘴隔离
  const fm = buildAmsMapping(
    { color: '', materialExclude: [] },
    { name: 'H2D', nozzles: [{}, {}], ams: [
      { slot: 'AMS 0·槽2', type: 'PLA', colorHex: 'C12E1F', amsId: 0, trayId: 2, remain: 74 },
      { slot: '外挂料盘·左', type: 'PLA', colorHex: '161616', external: true, amsId: 254, trayId: 0, remain: null },
    ] },
    { filaments: [{ type: 'PLA', colorHex: '161616' }] },
  );
  assert.deepStrictEqual(fm.amsMapping2, [{ ams_id: 254, slot_id: 0 }], '黑色件色 exact 命中外挂左盘（v182 外挂正常匹配）');
  // v182 单喷嘴互斥：X1C 型（nozzles<2）外挂占着料道时 AMS 槽临时排除（料道二选一）
  // v222c：「占着料道」=外挂料在挤出机（机器报 tray_now 落外挂位 → extLoaded），登记条目不算
  const fmSingle = buildAmsMapping(
    { color: '', materialExclude: [] },
    { name: 'X1C', nozzles: [{}], ams: [
      { slot: 'AMS 0·槽1', type: 'PETG', colorHex: 'C1C1C1', amsId: 0, trayId: 1 },
      { slot: '外挂料盘·右', type: 'PETG-CF', colorHex: '161616', external: true, amsId: 255, trayId: 0, extLoaded: true },
    ] },
    { filaments: [{ type: 'PETG-CF', colorHex: '161616' }] },
  );
  assert.deepStrictEqual(fmSingle.amsMapping2, [{ ams_id: 255, slot_id: 0 }], '单喷嘴外挂态→PETG-CF 命中外挂（AMS 排除）');
  // v222c：无装载（两路都不在挤出机）= AMS 态——外挂登记条目不进池，CF 单拒收而不是白跑
  assert.throws(() => buildAmsMapping(
    { color: '', materialExclude: [] },
    { name: 'X1C', nozzles: [{}], ams: [
      { slot: 'AMS 0·槽1', type: 'PETG', colorHex: 'C1C1C1', amsId: 0, trayId: 1 },
      { slot: '外挂料盘·右', type: 'PETG-CF', colorHex: '161616', external: true, amsId: 255, trayId: 0 },
    ] },
    { filaments: [{ type: 'PETG-CF', colorHex: '161616' }] },
  ), /PETG-CF/, '单喷嘴 AMS 态→外挂登记条目不进池，PETG-CF 拒收（绝不混池）');
  // v143c 曼波纠正：remain=-1/0 是「未知」不是「空」——X1C AMS 2/3 PETG remain=-1
  // 实际有料被余量护栏错误排除 → 004 误进放弃池。余量字段不参与槽位排除
  const fm2 = buildAmsMapping(
    { color: '', materialExclude: [] },
    { name: 'X1C', ams: [
      { slot: 'AMS 0·槽0', type: 'HIPS', colorHex: 'C1C1C1', amsId: 0, trayId: 0, remain: -1 },
      { slot: 'AMS 0·槽2', type: 'PETG', colorHex: 'C1C1C1', amsId: 0, trayId: 2, remain: -1 },
    ] },
    { filaments: [{ type: 'PETG', colorHex: 'C1C1C1' }] },
  );
  assert.deepStrictEqual(fm2.amsMapping2, [{ ams_id: 0, slot_id: 2 }], 'remain=-1（未知）槽照常参与映射——PETG 件落 PETG 槽');
});

check('静态锚：隔离三处接线（自动映射/多色判定/初审）+ 提单 prefTray 全链 + 观察台/预约台 UI', () => {
  const disp = fs.readFileSync(path.join(__dirname, '../src/services/dispatcher.js'), 'utf8');
  // D 线拆分第三步（2026-12-05）：多色判定/选机隔离随选机域搬 dispatch/matching.js——
  // 隔离 require 锚随方法迁移改读新文件（内联 require 相对路径 +1 层）
  const mch = fs.readFileSync(path.join(__dirname, '../src/services/dispatch/matching.js'), 'utf8');
  // v185b 口径统一：选机域（amsCoversColors/findTray）候选池改走 pure.candidateTrays 单一
  // 真源——隔离 require 随真源收编进 pure.js，本锚改验 matching.js 引用真源函数
  assert.ok(mch.includes('candidateTrays('), '选机域必须走 candidateTrays 真源（隔离+互斥一并生效）');
  // D 线拆分（2026-12-05）：buildLocalTask/autoMapEntry 抽到 dispatch/pure.js——
  // prefTray 透传与自动映射隔离锚随函数搬家；dispatcher.js 保留多色判定接线
  const pure = fs.readFileSync(path.join(__dirname, '../src/services/dispatch/pure.js'), 'utf8');
  assert.ok(pure.includes('prefTray: reservation.prefTray || null'), 'buildLocalTask 必须透传提单预存槽（pure.js）');
  assert.ok(pure.includes("require('../specialSlotsStore')"), '自动映射特种隔离必须接线（pure.js）');
  const resv = fs.readFileSync(path.join(__dirname, '../src/services/reservation.js'), 'utf8');
  assert.ok(resv.includes('traySource = reservation.prefTray'), 'approve 链必须读单据预存（审批显式可覆盖）');
  // v185c：初审料池改走 pure.candidateTrays 单一真源——特种槽隔离（v124）收编进真源，
  // 本锚改验 reservation.js 引用真源（隔离语义由 pure 侧用例覆盖）
  assert.ok(resv.includes('candidateTrays(st)'), '初审料位覆盖必须走 candidateTrays 真源（含特种槽隔离）');
  // D 线拆分（2026-12-05 G 工位）：special-slots 端点随 printers 路由组迁入 routes/printers.js
  const printersRoutes = fs.readFileSync(path.join(__dirname, '../src/routes/printers.js'), 'utf8');
  assert.ok(printersRoutes.includes("router.get('/:id/special-slots'"), '设置/查询端点必须存在（routes/printers.js）');
  assert.ok(printersRoutes.includes("router.post('/:id/special-slots'"), '覆盖端点必须存在（routes/printers.js）');
  // 提单 prefTray 锚（D 线第二步）：提交口随 reservations 组迁入 routes/reservations.js
  const resvRoutes = fs.readFileSync(path.join(__dirname, '../src/routes/reservations.js'), 'utf8');
  assert.ok(resvRoutes.includes('prefTrayField'), '提交口必须接收 prefTray（routes/reservations.js）');
  const mgr = fs.readFileSync(path.join(__dirname, '../src/printer/manager.js'), 'utf8');
  assert.ok(mgr.includes('specialSlots'), 'getApiStates 必须透出隔离清单');
  const front = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
  const st = fs.readFileSync(path.join(__dirname, '../public/status.html'), 'utf8');
  if (!front.includes('specialTrayToggle') && !front.includes('specialTrayPanel')) console.log('  ⧗ 预约台特种开关待前端工位落地（软等待）');
  if (!st.includes('special-slots')) console.log('  ⧗ 观察台隔离开关待前端工位落地（软等待）');
});

process.exit(failures > 0 ? 1 : 0);
