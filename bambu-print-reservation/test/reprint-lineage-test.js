/**
 * 复刻（reprint）血缘标记单测（2026-11-04 任务卡 B：审批台全量单据管理批）
 * 用法：node test/reprint-lineage-test.js
 * 隔离照 test/local-reservation-test.js：所有 env 必须在 require 之前设置（模块
 * 顶层读 env）；本文件**只 require reservation.js**——它对 dispatcher/manager 全是
 * 惰性 require，reprint 链路只碰 store/fs/processRules，不拉起打印机连接。
 * QUIET_HOURS_DISABLED=1 防止凌晨跑测试触发静默积压落盘。
 */
const os = require('os');
const path = require('path');
const __testTmp = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'bambu-test-v185-')); // v185：mkdtemp 目录隔离替代 pid 命名（Windows pid 回绕复用曾致 push 闸撞残留状态）
process.env.PROCESS_RULES_FILE = path.join(__testTmp, 'rules');
process.env.RESERVATIONS_STORE_FILE = path.join(__testTmp, 'res');
process.env.RESERVATIONS_UPLOAD_DIR = path.join(__testTmp, 'up');
process.env.QUIET_BACKLOG_FILE = path.join(__testTmp, 'quiet');
process.env.QUIET_HOURS_DISABLED = '1';

const assert = require('assert');
const fs = require('fs');
const store = require('../src/services/reservationStore');
const reservationService = require('../src/services/reservation');

let failures = 0;
let passed = 0;
const pending = [];
// 同步用例立即判；async 用例进 pending，末尾 Promise.all 收齐再总结——
// 异步 rejection 必须计为失败，不得变成 unhandledRejection 假绿
function check(name, fn) {
  try {
    const r = fn();
    if (r && typeof r.then === 'function') {
      pending.push(
        r.then(
          () => { passed++; console.log(`✓ ${name}`); },
          (err) => { failures++; console.error(`✗ ${name} — ${err.message}`); }
        )
      );
    } else {
      passed++;
      console.log(`✓ ${name}`);
    }
  } catch (err) {
    failures++;
    console.error(`✗ ${name} — ${err.message}`);
  }
}

/** 组装一份合法提交（3mf 直通，无需规则定档），返回记录 */
function submit(overrides = {}) {
  return store.create({
    applicant: '血缘测试员',
    fileName: 'lineage.3mf',
    filePath: 'unused',
    fileSize: 1024,
    materialType: 'PETG',
    color: '黑色',
    selection: {},
    processParams: null,
    appliedRules: [],
    ...overrides,
  });
}

/** 造一条已完成源单（带真实临时源文件，复刻要复制它） */
function completedSource(fileName, selection = {}) {
  const srcFile = path.join(__testTmp, `lineage-src-${Date.now()}-${Math.round(Math.random() * 1e6)}${path.extname(fileName)}`);
  fs.writeFileSync(srcFile, 'fake-content');
  const rec = submit({ fileName, filePath: srcFile, selection });
  for (const s of ['已通过', '排队中', '打印中', '已完成']) store.updateStatus(rec.id, s, 't');
  return { rec, srcFile };
}

// ---------- 服务层终态门槛（2026-11-05 P2 审查：reprintReservation 自带校验） ----------

check('reprint 服务层:非终态单直调被拒（REPRINT_ALLOWED_STATUSES 不再只在路由层）', async () => {
  // 造一份带真实源文件的非终态单（打印中）——fileCleaned 闸不先触发，专测状态门槛
  const srcFile = path.join(__testTmp, 'live');
  fs.writeFileSync(srcFile, 'fake-content');
  const live = submit({ fileName: 'live.3mf', filePath: srcFile });
  for (const s of ['已通过', '排队中', '打印中']) store.updateStatus(live.id, s, 't');
  await assert.rejects(
    () => reservationService.reprintReservation(live.id, { id: 'u-x', displayName: 'X' }, {}),
    (err) => /打印中.*只有已完成\/已取消的单才能复刻/.test(err.message),
    `应抛可读终态错误（实际应含状态名与白名单）`
  );
  // 待审批单同样拒绝（未走任何流转）
  const pending = submit({ fileName: 'pend.3mf', filePath: srcFile });
  await assert.rejects(
    () => reservationService.reprintReservation(pending.id, { id: 'u-x', displayName: 'X' }, {}),
    (err) => /待审批/.test(err.message),
    '待审批单也应被服务层终态门槛拦截'
  );
  // 已取消是合法终态：能正常复刻
  const cancelled = submit({ fileName: 'canc.3mf', filePath: srcFile });
  for (const s of ['已通过', '已取消']) store.updateStatus(cancelled.id, s, 't');
  const copy = await reservationService.reprintReservation(cancelled.id, { id: 'u-x', displayName: 'X' }, {});
  assert.ok(copy && copy.id !== cancelled.id, '已取消单应可复刻');
  for (const f of [copy.filePath, srcFile]) { try { fs.unlinkSync(f); } catch { /* 收尾 */ } }
});

check('reprint 服务层:状态白名单与路由层共用同一常量（config.reprintAllowedStatuses）', () => {
  const config = require('../src/config');
  assert.deepEqual([...config.reprintAllowedStatuses].sort(), ['已取消', '已完成'], 'config 常量=已完成/已取消');
  // D 线拆分（2026-12-05 G 工位）：reprint 路由随 reservations 组迁入 routes/reservations.js
  const indexSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'routes', 'reservations.js'), 'utf8');
  assert.ok(indexSrc.includes('config.reprintAllowedStatuses'), '路由层应引用 config 常量（不再字面量两份）');
  const svcSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'reservation.js'), 'utf8');
  assert.ok(svcSrc.includes('config.reprintAllowedStatuses'), '服务层应引用 config 常量（同一清单）');
});

check('reprint 血缘:新单 sourceRecordId === 源单 id,文件独立副本', async () => {
  const { rec, srcFile } = completedSource('origin.3mf');
  const copy = await reservationService.reprintReservation(rec.id, { id: 'u-x', displayName: '复刻人' }, {});
  assert.equal(copy.sourceRecordId, rec.id, '新单应携带 sourceRecordId（store 侧透传或返回值兜底）');
  assert.notEqual(copy.id, rec.id, '复刻应生成新单号');
  assert.notEqual(copy.filePath, srcFile, '复刻单应持有独立文件副本');
  assert.ok(fs.existsSync(copy.filePath), '文件副本应存在');
  assert.equal(copy.applicant, '复刻人', '发起人=当前登录者');
  // 持久化层断言（verifier P1-3，2026-11-04）：真持久化只认 store.get——若 store.create
  // 白名单（sourceRecordId 透传）未来被误删，返回值兜底会掩盖持久化缺失，此断言守住回归点
  assert.equal(store.get(copy.id).sourceRecordId, rec.id, '复刻单存储内应持久化 sourceRecordId（create 白名单透传）');
  // 返回值是浅拷贝副本——改它不得写回存储（缓存污染防护）
  copy.sourceRecordId = 'tampered';
  assert.notEqual(store.get(copy.id).sourceRecordId, 'tampered', '改返回值不应影响存储内记录');
  try { fs.unlinkSync(copy.filePath); } catch { /* 收尾 */ }
  try { fs.unlinkSync(srcFile); } catch { /* 收尾 */ }
});

check('reprint 血缘:血缘指向语义（复刻单的复刻仍指向其源单）', async () => {
  // 链式复刻：B 复刻自 A → B.sourceRecordId=A；C 复刻自 B → C.sourceRecordId=B
  // 血缘语义=「复刻自哪单」，指向直接源（不做祖先追溯）
  const { rec: a, srcFile: srcA } = completedSource('chain-a.3mf');
  const b = await reservationService.reprintReservation(a.id, { id: 'u-x', displayName: 'B' }, {});
  // B 是新单（待审批）——服务层终态门槛落地后（2026-11-05 P2 批），C 要复刻 B
  // 需先把 B 推到终态：链式血缘验证的语义不变（C 指向直接源 B）
  for (const s of ['已通过', '排队中', '打印中', '已完成']) store.updateStatus(b.id, s, 't');
  const c = await reservationService.reprintReservation(b.id, { id: 'u-x', displayName: 'C' }, {});
  assert.equal(b.sourceRecordId, a.id, 'B 的血缘应指向 A');
  assert.equal(c.sourceRecordId, b.id, 'C 的血缘应指向 B（直接源，非祖先）');
  for (const f of [b.filePath, c.filePath, srcA]) {
    try { fs.unlinkSync(f); } catch { /* 收尾 */ }
  }
});

check('reprint 血缘:源单 history 轨迹（appendHistory 若落地则含「被复刻」note）', async () => {
  const { rec, srcFile } = completedSource('history.3mf');
  const before = store.get(rec.id).history.length;
  const copy = await reservationService.reprintReservation(rec.id, { id: 'u-x', displayName: '复刻人' }, {});
  const srcAfter = store.get(rec.id);
  // store.appendHistory 合并落地（补丁②）前：reservation.js 侧已防御式调用，store 未
  // 支持时静默跳过——本用例在「落地后」断言 note 落档，「落地前」只断言不炸不丢
  if (typeof store.appendHistory === 'function') {
    assert.ok(srcAfter.history.length > before, '源单 history 应追加一条');
    const last = srcAfter.history[srcAfter.history.length - 1];
    assert.ok(
      /被复刻为新单/.test(last.note) && last.note.includes(copy.id),
      `末条轨迹应为「被复刻为新单 ${copy.id}」，实际: ${last.note}`
    );
    assert.equal(last.from, srcAfter.status, 'from=源单当前状态');
    assert.equal(last.to, srcAfter.status, 'to=源单当前状态（状态不变）');
  } else {
    assert.equal(srcAfter.history.length, before, 'store 未支持 appendHistory 时源单轨迹不动（静默跳过）');
    console.log('  （store.appendHistory 未落地——按补丁②合并后本用例升级为全断言）');
  }
  try { fs.unlinkSync(copy.filePath); } catch { /* 收尾 */ }
  try { fs.unlinkSync(srcFile); } catch { /* 收尾 */ }
});

check('reprint 血缘:分字段隔离——源单自身不带 sourceRecordId', async () => {
  // 普通提交的单（含被复刻过的源单）存储内不带 sourceRecordId：血缘只写新单，
  // 防 store 侧补丁①前「返回值兜底」被误当持久化（真持久化只认 store.get）
  const { rec, srcFile } = completedSource('iso.3mf');
  const copy = await reservationService.reprintReservation(rec.id, { id: 'u-x', displayName: '复刻人' }, {});
  assert.equal(store.get(rec.id).sourceRecordId ?? null, null, '源单存储内不应带 sourceRecordId');
  try { fs.unlinkSync(copy.filePath); } catch { /* 收尾 */ }
  try { fs.unlinkSync(srcFile); } catch { /* 收尾 */ }
});

check('reprint 血缘:v170g 特种槽位随复刻携带（prefTray/prefTrays 不丢——曼波实案 011→007-001 AMS 0 特种指定丢失被普通槽打）', async () => {
  const srcFile = path.join(__testTmp, 'special');
  fs.writeFileSync(srcFile, 'fake-content');
  const rec = submit({
    fileName: 'special.3mf',
    filePath: srcFile,
    prefTray: { slot: 'AMS 0' },
    prefTrays: [{ slot: 'AMS 0' }, null],
  });
  for (const s of ['已通过', '排队中', '打印中', '已完成']) store.updateStatus(rec.id, s, 't');
  const copy = await reservationService.reprintReservation(rec.id, { id: 'u-x', displayName: '复刻人' }, {});
  // 持久化层断言（同血缘 P1-3 口径）：返回值兜底不能掩盖 create 白名单缺失
  const persisted = store.get(copy.id);
  assert.deepStrictEqual(persisted.prefTray, { slot: 'AMS 0' }, '复刻单应持久化源单 prefTray（特种槽指定）');
  assert.deepStrictEqual(persisted.prefTrays, [{ slot: 'AMS 0' }, null], '复刻单应持久化源单 prefTrays（多耗材逐条指定，null=该条自动）');
  // overrides 显式覆盖仍优先（pick 语义）
  const copy2 = await reservationService.reprintReservation(rec.id, { id: 'u-x', displayName: '复刻人' }, { prefTray: { slot: 'AMS 1' } });
  assert.deepStrictEqual(store.get(copy2.id).prefTray, { slot: 'AMS 1' }, 'overrides 显式指定优先于源单携带');
  for (const f of [copy.filePath, copy2.filePath, srcFile]) {
    try { fs.unlinkSync(f); } catch { /* 收尾 */ }
  }
});

// ---------- 收尾：异步用例全部落定后清理与总结 ----------
// appendHistory 契约预演必须串行在全部用例落定之后跑：它 monkey-patch 共享 store
// 单例，与并发在飞的其它 async 用例互踩（其它用例的 reprint 恢复执行时也会调到
// 补丁方法，calls 被污染）——等 Promise.all 收齐再打补丁，跑完即还原
Promise.all(pending).then(() => {
  check('reprint 血缘:appendHistory 契约预演（monkey-patch 模拟 store 补丁②落地形态）', async () => {
    // reservation.js 对 store.appendHistory 防御式探测——本用例模拟合并补丁②落地后
    // store 提供的方法形态，验证调用侧契约（id + note 含新单号）正确
    const calls = [];
    store.appendHistory = (id, note) => {
      calls.push({ id, note });
      const records = store.list();
      const record = records.find((r) => r.id === id);
      if (!record) throw new Error(`预约不存在: ${id}`);
      const at = new Date().toISOString();
      record.history.push({ at, from: record.status, to: record.status, note });
      record.updatedAt = at;
      return record;
    };
    try {
      const { rec, srcFile } = completedSource('patched.3mf');
      const copy = await reservationService.reprintReservation(rec.id, { id: 'u-x', displayName: '复刻人' }, {});
      assert.equal(calls.length, 1, '复刻成功应恰好调用一次 appendHistory');
      assert.equal(calls[0].id, rec.id, '应记在源单上');
      assert.ok(calls[0].note.includes(copy.id), `note 应含新单号（实际: ${calls[0].note}）`);
      const srcAfter = store.get(rec.id);
      const last = srcAfter.history[srcAfter.history.length - 1];
      assert.ok(/被复刻为新单/.test(last.note), '源单末条轨迹应含「被复刻」note');
      assert.equal(last.from, '已完成', 'from=源单当前状态');
      assert.equal(last.to, '已完成', 'to=源单当前状态（状态不变）');
      try { fs.unlinkSync(copy.filePath); } catch { /* 收尾 */ }
      try { fs.unlinkSync(srcFile); } catch { /* 收尾 */ }
    } finally {
      delete store.appendHistory; // 还原
    }
  });

  check('reprint 血缘:REPRINT_ALLOWED_STATUSES 端点权限契约（与前端显隐对齐，v91 cross-check B3）', () => {
    // 状态白名单权威在 config.reprintAllowedStatuses（2026-11-05 P2 上收：路由/服务
    // 两层共用同一常量，不再字面量两份）——锚死它与前端 canReprint（approve.html
    // 已完成/已取消）显隐口径不漂移
    const allowed = require('../src/config').reprintAllowedStatuses;
    assert.ok(Array.isArray(allowed) && allowed.length, 'config 应声明 reprintAllowedStatuses 常量');
    assert.deepEqual([...allowed].sort(), ['已取消', '已完成'], '后端可复刻状态=已完成/已取消（与前端显隐一致）');
    const indexSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'routes', 'reservations.js'), 'utf8');
    assert.ok(indexSrc.includes('REPRINT_ALLOWED_STATUSES = config.reprintAllowedStatuses'), '路由层常量应引自 config（单一事实来源）');
    assert.ok(indexSrc.includes('assertCanManage(req.user, srcRecord)'), 'reprint 路由应挂 assertCanManage（本人||reviewer）');
  });

  check('reprint 血缘:复刻链路接入自动分发（与提交链同款语义，v91 续曼波反馈）', () => {
    // 静态契约锚：reprint 路由在 config.dispatch.autoDispatch 开启时必须走
    // approveReservation(…, { auto: true })——v88 P0 教训：漏传 auto 会触发切片闸
    // 「仅对模型直投有效」静默回退人工；且人工模式分支才 notifyReviewers（自动模式不催审批人）
    // D 线拆分（2026-12-05 G 工位）：reprint 路由随 reservations 组迁入 routes/reservations.js
    const indexSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'routes', 'reservations.js'), 'utf8');
    const routeIdx = indexSrc.indexOf("router.post('/:id/reprint'");
    assert.ok(routeIdx > 0, 'reprint 路由应存在');
    const cancelIdx = indexSrc.indexOf("router.post('/:id/cancel'");
    assert.ok(cancelIdx > routeIdx, '锚文本存在且在 reprint 之后：cancel 路由（防 -1 让 routeBody 截断失真）');
    const routeBody = indexSrc.slice(routeIdx, cancelIdx);
    assert.ok(/config\.dispatch\.autoDispatch/.test(routeBody), 'reprint 路由应判 autoDispatch 开关');
    // v186 锚更新：载荷对象在 auto:true 之外新增 assignedPrinter（曼波裁决「若填了则遵从」），
    // 锚语义不变——auto:true 必须在场（v88 P0 切片闸豁免信号），不再要求载荷只有这一个键
    assert.ok(/approveReservation\([\s\S]*?\{\s*auto:\s*true,/.test(routeBody), '自动通过必须传 { auto: true, … }（切片闸豁免+机型学习信号，v88 P0）');
    assert.ok(routeBody.includes("assignedPrinter: String(reservation.assignedPrinter || '').trim() || undefined"), 'v186：复刻链须透传申请人指定机（若填了则遵从）');
    assert.ok(/setImmediate/.test(routeBody), '自动通过应 setImmediate 异步执行（响应不被审批链阻塞）');
    // notifyReviewers 合法出现位：①自动失败兜底（2026-11-05 起收敛进
    // handleAutoDispatchFailure 公共函数，提交链/复刻链共用）②else 人工分支；
    // 非法位：紧跟 reprintReservation 的无条件 fire-and-forget（自动模式下催审批人=打扰）
    const afterReprint = routeBody.indexOf('reprintReservation');
    const firstNotify = routeBody.indexOf('notifyReviewers');
    assert.ok(firstNotify > afterReprint + routeBody.slice(afterReprint).indexOf('if (config.dispatch.autoDispatch)'), 'reprintReservation 之后应先判 autoDispatch 分支，不再无条件 notifyReviewers');
    assert.ok(/\.catch\(\(err\)\s*=>\s*handleAutoDispatchFailure\(/.test(routeBody), '自动通过失败应走 handleAutoDispatchFailure 公共兜底（含 notifyReviewers + 申请人 DM 回执）');
    assert.ok(/\} else \{\s*reservationService\.notifyReviewers\(reservation\)/.test(routeBody), '人工模式分支才直接 notifyReviewers');
    // 兜底函数本身必须同时通知审批人与申请人（曼波令「没法打要给提交人飞书回执」）
    // （handleAutoDispatchFailure 已随 D 线拆分抽到 routes/shared.js——提交链/复刻链共用）
    const sharedSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'routes', 'shared.js'), 'utf8');
    const fnIdx = sharedSrc.indexOf('function handleAutoDispatchFailure(');
    assert.ok(fnIdx > 0, 'handleAutoDispatchFailure 应定义在 routes/shared.js');
    const fnBody = sharedSrc.slice(fnIdx, sharedSrc.length);
    assert.ok(/notifyReviewers/.test(fnBody), '兜底函数应通知审批人（人工接力）');
    assert.ok(/notifyApplicantDm\(/.test(fnBody), '兜底函数应私信申请人回执（没法打要让提交人知道）');
    assert.ok(/autoPickFail/.test(fnBody), '兜底函数应消费结构化选机失败原因（noSameModel/noCandidate）');
  });
  return Promise.all(pending);
}).then(() => {
  for (const f of [process.env.RESERVATIONS_STORE_FILE, process.env.QUIET_BACKLOG_FILE]) {
    try { fs.unlinkSync(f); } catch { /* 无则跳过 */ }
  }
  console.log(failures === 0 ? `\n全部通过（${passed} 项）` : `\n${failures} 项失败`);
  process.exit(failures === 0 ? 0 : 1);
});
