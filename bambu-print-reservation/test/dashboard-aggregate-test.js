/**
 * 数据看板聚合单测（v177 ③1 批次）
 * 从 public/dashboard.js 抽 AGG-BEGIN→AGG-END 纯函数段（new Function，参照 history-render-test
 * 模式）跑行为断言——不 require 后端、不连打印机，纯 Node。另附页面/导航静态锚。
 * 口径钉死（防漂移）：
 *  ① 失败判定：受控 type∈{fail,early-fail,reject-material,storage-hold}；旧数据关键词兜底；
 *     「人工取消/已被人工」是人的决定，绝不计机端失败
 *  ② 排队等待：入队→首条「打印中」轨迹；无入队按提交起算；负值（时钟乱序）跳过
 *  ③ 材料聚合只数已完成单（打完的才谈消耗）
 * 用法：node test/dashboard-aggregate-test.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '../public/dashboard.js'), 'utf8');
const a = src.indexOf('// ==== AGG-BEGIN');
const b = src.indexOf('// ==== AGG-END');
assert.ok(a > 0 && b > a, 'dashboard.js AGG 区块标记必须存在（测试抽段依赖）');
const AGG = new Function(src.slice(a, b) + '\nreturn { dashIsFailEntry, dashFailEntries, dashFailLabel, dashFailBreakdown, dashStatusCounts, dashSuccessRate, dashWaitMinutes, dashWaitBuckets, dashWeekTrend, dashMaterial, dashPrinter, dashKpis, dashFmtHours };')();

let pass = 0, failures = 0;
function check(name, fn) { try { fn(); pass++; console.log(`✓ ${name}`); } catch (err) { failures++; console.error(`✗ ${name} — ${err.message}`); } }

// ---------- ① 失败判定口径 ----------
check('type 四类命中：fail/early-fail/reject-material/storage-hold', () => {
  for (const t of ['fail', 'early-fail', 'reject-material', 'storage-hold']) {
    assert.ok(AGG.dashIsFailEntry({ type: t, note: 'x' }), `type=${t} 必须判失败`);
  }
  assert.ok(!AGG.dashIsFailEntry({ type: 'cancel', note: '用户取消' }), 'cancel 不算机端失败');
  assert.ok(!AGG.dashIsFailEntry({ type: 'visual-round', note: '视觉复核' }), '视觉类不算失败');
});
check('旧数据无 type 关键词兜底：「打印失败重排」判失败', () => {
  assert.ok(AGG.dashIsFailEntry({ note: '打印失败重排：断料' }));
  assert.ok(AGG.dashIsFailEntry({ note: '旧版拒收：材料不匹配' }));
});
check('人因终止绝不判失败（热修42/47/49 语义）', () => {
  assert.ok(!AGG.dashIsFailEntry({ note: '已被人工取消（打印机屏幕或控制台）——系统不自动重发' }));
  assert.ok(!AGG.dashIsFailEntry({ note: '人工取消' }));
  // type 与人工取消文案同时出现时 type 优先（settle.js failTask 才落 type，人工终止不落）——防御性确认
  assert.ok(AGG.dashIsFailEntry({ type: 'fail', note: '已被人工取消' }), '带 fail type 的条目仍是失败（真源是 type）');
});

// ---------- ② 失败原因归类 ----------
check('dashFailLabel 关键词归类', () => {
  assert.strictEqual(AGG.dashFailLabel('打印失败重排：HMS 断料（料已耗尽）'), '断料/缺料');
  assert.strictEqual(AGG.dashFailLabel('切片口径与机器不符'), '喷嘴口径不匹配');
  assert.strictEqual(AGG.dashFailLabel('553 Could not create file（存储）'), '存储掉卡/熔断');
  assert.strictEqual(AGG.dashFailLabel('材料不匹配——拒收'), '材料不匹配拒收');
  assert.strictEqual(AGG.dashFailLabel('早期失败熔断：progress=0 报错'), '文件级失败（切片/文件问题）');
});
check('dashFailBreakdown 按单去重（一单同类多次失败只计一次）+ 降序 + cap 截断', () => {
  const records = [
    { history: [{ type: 'fail', note: '断料' }, { type: 'fail', note: '断料（第二次重试又断）' }] }, // 同单同类两次
    { history: [{ type: 'fail', note: '喷嘴口径不匹配' }] },
    { history: [{ type: 'fail', note: '口径不符' }] },
    { history: [{ note: '已被人工取消' }] }, // 不计
  ];
  const rows = AGG.dashFailBreakdown(records, 1);
  // 口径：喷嘴口径×2（两单）> 断料×1（同单去重）→ 降序 top=口径，cap=1 → top1+其他
  assert.strictEqual(rows[0].label, '喷嘴口径不匹配');
  assert.strictEqual(rows[0].n, 2);
  assert.strictEqual(rows.length, 2, 'cap=1 → 截断为 top1+其他');
  assert.strictEqual(rows[1].label, '其他');
  assert.strictEqual(rows[1].n, 1, '断料 1 单归「其他」（去重后）');
});

// ---------- ③ 排队等待 ----------
check('dashWaitMinutes：入队→打印中；无入队轨迹回退 createdAt', () => {
  const base = '2026-12-10T04:00:00Z'; // 北京 12:00
  const r1 = {
    createdAt: base,
    history: [
      { at: base, to: '待审批', note: '提交预约' },
      { at: '2026-12-10T04:30:00Z', to: '排队中', note: '已进入打印队列' },
      { at: '2026-12-10T05:00:00Z', to: '打印中', note: '开始打印 → X1C' },
    ],
  };
  assert.strictEqual(AGG.dashWaitMinutes(r1), 30, '入队 04:30 → 开打 05:00 = 30m（提交 04:00 不计）');
  const r2 = { createdAt: base, history: [{ at: '2026-12-10T05:00:00Z', to: '打印中', note: '巡检补完成开始打印' }] };
  assert.strictEqual(AGG.dashWaitMinutes(r2), 60, '无入队轨迹按提交起算（04:00→05:00）');
});
check('dashWaitMinutes：失败重排的 queue 轨迹不作入队起点；没开过打返回 null', () => {
  const r = {
    createdAt: '2026-12-10T04:00:00Z',
    history: [
      { at: '2026-12-10T04:30:00Z', to: '排队中', note: '打印失败重排：断料', type: 'fail' },
    ],
  };
  assert.strictEqual(AGG.dashWaitMinutes(r), null, '从未开打（无「打印中」轨迹）→ null');
});
check('dashWaitBuckets 桶形与中位数', () => {
  const mk = (min) => ({ createdAt: '2026-12-10T00:00:00Z', history: [{ at: '2026-12-10T00:00:00Z', to: '排队中', note: '已进入打印队列' }, { at: new Date(new Date('2026-12-10T00:00:00Z').getTime() + min * 60000).toISOString(), to: '打印中', note: '开始打印' }] });
  const recs = [mk(10), mk(20), mk(60), mk(300), mk(1500)];
  const out = AGG.dashWaitBuckets(recs);
  assert.deepStrictEqual(out.buckets.map((b) => b.n), [2, 1, 1, 0, 1]);
  assert.strictEqual(out.median, 60);
  assert.strictEqual(out.samples, 5);
});

// ---------- ④ 成功率 / 状态 ----------
check('dashSuccessRate 终态口径', () => {
  const recs = [
    { status: '已完成' }, { status: '已完成' }, { status: '已取消' }, { status: '已驳回' },
    { status: '排队中' }, { status: '打印中' }, // 非终态不进分母
  ];
  const s = AGG.dashSuccessRate(recs);
  assert.strictEqual(s.done, 2); assert.strictEqual(s.terminal, 4);
  assert.strictEqual(s.rate, 50);
});

// ---------- ⑤ 材料聚合（只数已完成） ----------
check('dashMaterial 只数已完成单 + estMinutes 合计', () => {
  const recs = [
    { status: '已完成', materialType: 'PETG', estMinutes: 90 },
    { status: '已完成', materialType: 'PETG', estMinutes: 30 },
    { status: '打印中', materialType: 'PETG', estMinutes: 999 }, // 在打不计
    { status: '已完成', materialType: '', estMinutes: 0 }, // 空材料归「未标注」
  ];
  const rows = AGG.dashMaterial(recs);
  assert.strictEqual(rows.length, 2);
  assert.strictEqual(rows[0].material, 'PETG');
  assert.strictEqual(rows[0].orders, 2);
  assert.strictEqual(rows[0].estMinutes, 120);
});

// ---------- ⑥ 周趋势（本地日历周，周一起点） ----------
check('dashWeekTrend：12 周输出、本周单计数', () => {
  const now = new Date();
  const recs = [{ createdAt: new Date().toISOString(), status: '已完成' }, { createdAt: new Date().toISOString(), status: '排队中' }];
  const weeks = AGG.dashWeekTrend(recs, 12);
  assert.strictEqual(weeks.length, 12);
  assert.strictEqual(weeks[weeks.length - 1].total, 2, '本周桶吃满两条');
  assert.strictEqual(weeks[weeks.length - 1].done, 1);
  assert.ok(/^\d{1,2}\/\d{1,2}$/.test(weeks[0].label), 'label 形如 M/D');
});

// ---------- ⑦ KPI ----------
check('dashKpis 总览字段', () => {
  const recs = [
    { createdAt: new Date().toISOString(), status: '已完成', history: [{ type: 'receipt-ack', note: '取件回执' }] },
    { createdAt: new Date().toISOString(), status: '排队中', history: [{ type: 'fail', note: '打印失败重排：断料' }] },
  ];
  const k = AGG.dashKpis(recs);
  assert.strictEqual(k.total, 2);
  assert.strictEqual(k.done, 1);
  assert.strictEqual(k.failRecords, 1, '失败按单计');
  assert.strictEqual(k.last7, 2, '近 7 天');
  assert.strictEqual(k.hasFailData, true, '有 type 数据');
});

// ---------- ⑧ 静态锚：页面结构与导航 ----------
check('dashboard.html 存在且接线 viz/common/dashboard 三脚本', () => {
  const html = fs.readFileSync(path.join(__dirname, '../public/dashboard.html'), 'utf8');
  for (const s of ['/common.js', '/viz.js', '/dashboard.js']) assert.ok(html.includes(s), `dashboard.html 必须引用 ${s}`);
  assert.ok(html.includes('id="kpiStrip"') && html.includes('id="weekCols"'), 'KPI 条与周趋势容器必须存在');
});
check('六页 nav 全部含数据看板入口', () => {
  for (const f of ['index.html', 'approve.html', 'status.html', 'train.html', 'guide.html', 'dashboard.html']) {
    const html = fs.readFileSync(path.join(__dirname, '../public', f), 'utf8');
    assert.ok(html.includes('href="/dashboard.html"'), `${f} nav 缺数据看板链接`);
  }
});

console.log(`\n${pass} 项通过，${failures} 项失败`);
process.exit(failures ? 1 : 0);
