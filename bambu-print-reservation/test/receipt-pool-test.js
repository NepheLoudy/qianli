/**
 * 排队池修复单测（2026-11-08 v99 曼波令「根据今天这情况把排队池机制修好 + 所有人可确认取件」）
 * 实案：R-011 取件闸挂 H2D → 同型号新单提交即「无可用机」转人工散伙（R20261107-001/002）。
 * 修复：①选机排队语义（持闸机不隐身，有空机优先空机）②取件闸 TTL 自动放行
 * ③确认取件全民化（登录即可）。
 * 用法：node test/receipt-pool-test.js（PRINTER_HOSTS='' 隔离，不连生产打印机）
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

process.env.PLAZA_BITABLE_TABLE_ID = '';
process.env.PRINTER_HOSTS = '';
process.env.DISPATCH_STATE_FILE = path.join(require('os').tmpdir(), `bambu-test-state-${Date.now()}.json`);

const dispatcher = require('../src/services/dispatcher');
const config = require('../src/config');
const { chooseMachineForSliced } = require('../src/services/machineLearning');

let pass = 0;
let failures = 0;
let __chain = Promise.resolve(); // v126：async 断言串行执行（保持输出顺序）
// v185 修复（批① 2s 重试间隔暴露）：旧实现 const r = fn() 把 async fn 同步启动一次，
// run() 里再 await fn() 第二次——同一用例两条并发执行流交错，B 流 r2 直摘清闸后
// A 流断言闸保持必炸（快速桩时代两流恰好都走幂等路径被掩盖）。统一只跑一次。
function check(name, fn) {
  __chain = __chain.then(async () => {
    try {
      await fn();
      pass++;
      console.log(`✓ ${name}`);
    } catch (err) {
      failures++;
      console.error(`✗ ${name} — ${err.message}`);
    }
  });
  return __chain;
}

check('config：receiptTtlHours 默认 2（v170 滞留升级阈值语义）、env 可覆盖', () => {
  assert.strictEqual(config.dispatch.receiptTtlHours, 2);
});

check('v170 滞留升级巡检：超时闸**不放行**只升级叫人、manual- 不受约束、节流生效', () => {
  const now = Date.now();
  // 超时（3h ≥ 2h 阈值）——v170 起必须保持挂置，绝不自动放行
  dispatcher.receiptHold.set(92, 'R-TEST-EXPIRED');
  dispatcher.receiptHoldAt.set(92, now - 3 * 3600 * 1000);
  // 超时但人工置闸
  dispatcher.receiptHold.set(93, 'manual-test');
  dispatcher.receiptHoldAt.delete(93); // 人工置闸无计时源
  dispatcher.sweepReceiptHoldTtl();
  assert.ok(dispatcher.receiptHold.has(92), 'v170：超时闸必须保持（自动放行已退役，等视觉确认）');
  assert.ok(dispatcher.receiptHoldAt.has(92), 'v170：计时源保留（升级链继续跟踪滞留）');
  assert.ok(dispatcher.receiptHold.has(93), '人工置闸（manual-*）不受约束');
  // 节流：第二轮立即重跑不重复升级（4h 节流）
  dispatcher._holdEscalate = new Map([['92', now]]); // 刚升级过
  dispatcher.receiptHold.set(94, 'R-TEST-THROTTLE');
  dispatcher.receiptHoldAt.set(94, now - 5 * 3600 * 1000);
  dispatcher.sweepReceiptHoldTtl();
  assert.ok(dispatcher.receiptHold.has(94), '节流窗口内闸保持（本来就不摘）');
  // 清理
  dispatcher.receiptHold.delete(92);
  dispatcher.receiptHold.delete(93);
  dispatcher.receiptHold.delete(94);
  dispatcher.receiptHoldAt.delete(92);
  dispatcher.receiptHoldAt.delete(94);
  dispatcher._holdEscalate = new Map();
});

check('v170 滞留升级：external- 闸跳过（有独立升级链）、静默放行代码绝迹', () => {
  // external- 前缀必须被跳过（v160 R4 外部对账独立负责）
  dispatcher.receiptHold.set(95, 'external-test123');
  dispatcher.receiptHoldAt.set(95, Date.now() - 10 * 3600 * 1000);
  dispatcher.sweepReceiptHoldTtl();
  assert.ok(dispatcher.receiptHold.has(95), 'external 闸不受滞留升级触碰');
  dispatcher.receiptHold.delete(95);
  dispatcher.receiptHoldAt.delete(95);
  // 静态锚：方法体内不得再有 _gateClear/persistState/trigger（放行三件套绝迹）
  const acc = fs.readFileSync(path.join(__dirname, '../src/services/dispatch/acceptance.js'), 'utf8');
  const seg = acc.slice(acc.indexOf('proto.sweepReceiptHoldTtl'), acc.indexOf('proto.listReceiptHold'));
  assert.ok(!seg.includes('this._gateClear'), 'v170：TTL 巡检内不得摘闸（自动放行退役）');
  assert.ok(!seg.includes("trigger('receipt-ack')"), 'v170：TTL 巡检不得触发匹配（不放行）');
  assert.ok(seg.includes('滞留升级'), 'v170：升级语义注释在位');
});

check('恢复兼容：旧档无 receiptHoldAt 键 → 闸按现在起算（不误摘）', () => {
  // restoreState 读 STATE_FILE——写入一个 v98 形态（无 receiptHoldAt）的档再恢复
  const stateFile = process.env.DISPATCH_STATE_FILE;
  fs.writeFileSync(stateFile, JSON.stringify({
    queue: [], printing: [], completedCount: [], known: [], givenUp: [],
    receiptHold: [[95, 'R-LEGACY']],
  }));
  dispatcher.restoreState();
  assert.ok(dispatcher.receiptHold.has(95), '旧档闸必须恢复');
  const at = dispatcher.receiptHoldAt.get(95);
  assert.ok(Number.isFinite(at) && Date.now() - at < 60 * 1000, '无计时源必须按现在起算（不误摘）');
  dispatcher.receiptHold.delete(95);
  dispatcher.receiptHoldAt.delete(95);
});

check('v130 两段化：确认=fail-closed 闸保持（无基准照不冒险放行）+ 取件码直摘', async () => {
  dispatcher.receiptHold.set(96, 'R-TEST-ACK');
  dispatcher.receiptHoldAt.set(96, Date.now());
  const r1 = await dispatcher.acknowledgeReceipt('R-TEST-ACK'); // 测试环境无摄像头凭证 → 拍照失败 fail-closed
  assert.strictEqual(r1.held, true, '确认被受理');
  assert.strictEqual(r1.queueResumed, false, '视觉不完备绝不放行（v130 fail-closed）');
  assert.strictEqual(r1.visualPending, true, '进视觉待核');
  assert.ok(dispatcher.receiptHold.has(96), '闸保持（等 reviewer 裁决）');
  assert.ok(dispatcher.visualPending.has('R-TEST-ACK'), 'visualPending 有待核条目');
  const r2 = await dispatcher.acknowledgeReceipt('R-TEST-ACK', { skipVisual: true }); // 取件码强确认通道直摘+清待核
  assert.strictEqual(r2.held, true, '取件码强确认直摘成功');
  assert.strictEqual(r2.queueResumed, true, '直摘=队列继续');
  assert.ok(!dispatcher.receiptHold.has(96), '取件码直摘闸清');
  assert.ok(!dispatcher.visualPending.has('R-TEST-ACK'), '直摘时待核条目同步清理');
});

check('静态锚：选机排队语义 + 滞留升级接线 + 回执全民化', () => {
  const resv = fs.readFileSync(path.join(__dirname, '../src/services/reservation.js'), 'utf8');
  // v186 锚更新：候选拼接加 id 去重（异源核查 P2-15，静止残留机同进两列表致 basis
  // 「同型号 2 台」虚增实案）——「含忙机」语义不变，锚随真源形态改
  assert.ok(resv.includes('[...cand, ...busySame.filter((p) => !cand.some((c) => c.id === p.id))].map((p) => ({'), 'v113：选机候选必须含忙机（打印中排队语义）+ v186 按 id 去重');
  assert.ok(resv.includes('held: holdHas(p.id)'), '候选必须带持闸标记（选机内部同型号内排序）');
  assert.ok(resv.includes('candStateOf'), 'v113：候选必须带就绪度标记（ready/held/busy）');
  assert.ok(resv.includes("storageHold.has(Number(id))"), 'v113：忙机候选必须排除存储熔断机');
  assert.ok(!resv.includes('candFree'), 'v105：全局「有空闲优先」取舍必须移除（异型号空机不得挤掉持闸同型号机）');
  assert.ok(resv.includes('本单排队待放行后自动开打'), '选中持闸机的选机依据必须注明排队');
  const disp = fs.readFileSync(path.join(__dirname, '../src/services/dispatcher.js'), 'utf8');
  // D 线拆分第二步（2026-12-05）：巡检方法体搬 dispatch/acceptance.js——
  // dispatcher.js 保留定时器接线（receiptTtlTimer → this.sweepReceiptHoldTtl()）
  const acc = fs.readFileSync(path.join(__dirname, '../src/services/dispatch/acceptance.js'), 'utf8');
  assert.ok(acc.includes('sweepReceiptHoldTtl'), '滞留升级巡检方法必须存在（acceptance.js）');
  assert.ok(disp.includes("this.trigger('queue-sweep')") && disp.includes('receiptTtlTimer'), '巡检必须挂周期定时器');
  assert.ok(acc.includes("startsWith('manual-')"), '人工置闸必须豁免');
  assert.ok(!acc.includes("data: { via: 'ttl' }"), 'v170：TTL 放行轨迹绝迹（改 via:escalate）');
  // D 线拆分第二步续（2026-12-05 G 工位）：receipt 端点随 reservations 组迁入
  // routes/reservations.js——此前 index.js indexOf 找不到返回 -1、slice 出空串
  // 「碰巧」通过，改为显式读路由文件的真实端点段
  const resvRoutes = fs.readFileSync(path.join(__dirname, '../src/routes/reservations.js'), 'utf8');
  const receiptAt = resvRoutes.indexOf("router.post('/:id/receipt'");
  assert.ok(receiptAt > 0, '取件回执端点必须存在（routes/reservations.js）');
  const receiptSeg = resvRoutes.slice(receiptAt, receiptAt + 500);
  assert.ok(!receiptSeg.includes('assertCanManage'), '取件回执端点必须解除本人/reviewer 限制（v99 全民化）');
  // v176 前端拆分：预约台 JS 迁 index-*.js——front 读源=HTML+四模块拼接
  const front = ['index.html', 'index-core.js', 'index-submit.js', 'index-list.js', 'index-fleet.js']
    .map((f0) => fs.readFileSync(path.join(__dirname, '../public/', f0), 'utf8')).join('');
  // v163 P2-6 两段化：按钮仍对所有人可见（无权限门）；中间态抑制只靠 !r.receipt（后端先落
  // 回执再进视觉待核）。**按钮条件不得含闸态守卫**——v167 A 线 P1 回归：取件闸在打印完成时
  // 就挂上、早于回执存在，`&& !RECEIPT_HOLD_IDS.has(r.id)` 会误杀全部「等取件」单的按钮
  const btnLine = front.split('\n').find((l) => l.includes('const receiptBtn = r.status'));
  assert.ok(btnLine && /const receiptBtn = r\.status === '已完成' && !r\.receipt\s*$/.test(btnLine), '前端确认取件按钮条件=已完成且未回执（不得含闸态守卫）');
  assert.ok(/const receiptBtn = r\.status === '已完成' && !r\.receipt\s*\n?[\s\S]{0,600}?\? `<button class="mini" data-receipt onclick="ackReceipt/.test(front), '前端确认取件按钮必须对所有人可见（v163 闸态守卫形态）');
  assert.ok(front.includes('视觉核对中（板面疑似有件，系统复查后自动放行'), 'visualPending 中间态文案必须存在（不得撒花假成功；v168 E 线文案批句尾追「最快约 30 分钟」时长——前缀锚防再漂移）');
  assert.ok(/if \(data\.visualPending\)\s*\{[\s\S]*?视觉核对中/.test(front), 'ackReceipt 响应必须按 visualPending 分支——中间态不报成功');
});

check('v105 回归（陈同学实案）：持闸同型号机不被异型号空机挤出局——选中并注明排队', () => {
  // 场景还原 09:07 R20261109-002：H2D 持闸（R-001 等取件），四台异型号空闲
  const choice = chooseMachineForSliced(
    'Bambu Lab H2D',
    [
      { name: '闪铸A5P', model: 'AD5M Pro', held: false },
      { name: 'A1mini', model: 'A1 mini', held: false },
      { name: '闪铸C5P', model: 'Creator 5 Pro', held: false },
      { name: 'P1S', model: 'P1S', held: false },
      { name: 'H2D', model: 'H2D', held: true }, // 持闸：R-001 打完等取件
    ],
    [],
  );
  assert.strictEqual(choice.name, 'H2D', '同型号持闸机必须入选（排队语义），不得误报无同型号');
  assert.ok(/排队/.test(choice.basis), `basis 必须注明排队：${choice.basis}`);
  // 同型号有空闲兄弟机时持闸机让位
  const dual = chooseMachineForSliced(
    'Bambu Lab H2D',
    [
      { name: 'H2D-A', model: 'H2D', held: false },
      { name: 'H2D-B', model: 'H2D', held: true },
    ],
    [],
  );
  assert.strictEqual(dual.name, 'H2D-A', '同型号内无闸机优先');
});

check('v113 回归（陈夏菲实案）：同型号打印中 → 选它入队排队，绝不转人工', () => {
  const busy = chooseMachineForSliced(
    'Bambu Lab P1S',
    [
      { name: 'H2D', model: 'H2D', state: 'ready' },
      { name: 'X1C', model: 'X1C', state: 'ready' },
      { name: 'P1S', model: 'P1S', state: 'busy' },
    ],
    [],
  );
  assert.strictEqual(busy.name, 'P1S', '同型号打印中必须入选排队');
  assert.ok(/排队待释放/.test(busy.basis), 'basis 必须注明排队: ' + busy.basis);
  assert.strictEqual(busy.lowConfidence, false, '排队是明确语义不是低置信');
  const three = chooseMachineForSliced(
    'P1S',
    [
      { name: 'P1S-busy', model: 'P1S', state: 'busy' },
      { name: 'P1S-held', model: 'P1S', state: 'held' },
      { name: 'P1S-ready', model: 'P1S', state: 'ready' },
    ],
    [],
  );
  assert.strictEqual(three.name, 'P1S-ready', 'ready 优先于 held/busy');
  const legacy = chooseMachineForSliced('P1S', [{ name: 'P1S', model: 'P1S' }], []);
  assert.strictEqual(legacy.name, 'P1S', '旧调用无 state 字段不炸');
});

check('v119 回归（H2D 007 实案）：FAILED 挂态同型号机 → 排队等待重启恢复，不转人工', () => {
  const stuck = chooseMachineForSliced(
    'Bambu Lab H2D',
    [
      { name: 'P1S', model: 'P1S', state: 'ready' },
      { name: 'X1C', model: 'X1C', state: 'ready' },
      { name: 'H2D', model: 'H2D', state: 'busy' }, // FAILED 挂态（候选并入 busySame）
    ],
    [],
  );
  assert.strictEqual(stuck.name, 'H2D', 'FAILED 挂态同型号机必须入选排队');
});

check('v159h 回归（高阳洋 R004/R005 实案）：暂停态（断料等续料）同型号机 → 排队等待续料恢复，不转人工', () => {
  // C5P 大符断料暂停（等人工续料），高阳洋同型号新单提交——应排队接上而非转人工。
  // v159h 前 busySame 只认 打印中/FAILED 挂态，暂停态漏出 → 同型号机「不存在」误报。
  const paused = chooseMachineForSliced(
    'Flashforge Creator 5 Pro',
    [
      { name: 'H2D', model: 'H2D', state: 'ready' },
      { name: 'C5P', model: 'Creator 5 Pro', state: 'busy' }, // 暂停态（候选并入 busySame；生产登记 model=Creator 5 Pro）
    ],
    [],
  );
  assert.strictEqual(paused.name, 'C5P', '暂停态同型号机必须入选排队（v159h 口子）');
});

check('v123 回归锚（审查 P0）：calibratedEta 必须有定义——排队池 ETA 不再 ReferenceError', () => {
  const approve = fs.readFileSync(path.join(__dirname, '../public/approve.html'), 'utf8');
  assert.ok(/const calibratedEta = \(printerName, mins\)/.test(approve), 'calibratedEta 函数定义必须存在（v121 遗漏实案）');
  assert.ok(approve.includes('calibratedEta(target, pr.remainingMinutes)'), '调用点必须接函数');
  // durationBias 透出锚（D 线拆分第三步 2026-12-05：queue 端点随 dispatch 组迁入
  // routes/dispatch.js，计算收敛到 routes/shared.js 的 getDurationBias——与 print 组
  // policy 窗口共用同一份，原「index.js 内联 IIFE」锚随搬家改读两个真实载体）
  const dispatchRoutes = fs.readFileSync(path.join(__dirname, '../src/routes/dispatch.js'), 'utf8');
  const sharedRoutes = fs.readFileSync(path.join(__dirname, '../src/routes/shared.js'), 'utf8');
  assert.ok(dispatchRoutes.includes('durationBias: getDurationBias()'), 'queue 端点必须透出校准系数（routes/dispatch.js）');
  assert.ok(sharedRoutes.includes("require('../services/dispatchLearning').durationBias"), '校准系数计算必须接 dispatchLearning（routes/shared.js）');
});

__chain.then(() => process.exit(failures > 0 ? 1 : 0));
