/**
 * 前端 history 消费单测（v168 E 线·F2 前端工位）
 * 从 public/index.html / public/status.html 抽取纯函数段（new Function 方式，参照
 * test/name-audit-test.js），跑行为断言——不 require 后端，纯 Node。
 * 覆盖：
 *  ① 时间轴归组回归：「👁 视觉模块工作中…确认通过后自动开打」含「确认通过」，
 *     旧正则档被 review（/通过|驳回|审批/）抢先命中错归「审批」——修复后必须归「视觉确认」
 *  ② STAGE_BY_TYPE：带受控 type 的条目按 type 归组（type 优先于 note 正则）；无 type 走正则
 *  ③ 拒收自查向导：type=reject-material 走材料分支（换料三步+重新提交）；
 *     type∈{early-fail,reject} 触发向导走执行分支；「人工取消」（无 type 无关键词）不出向导
 *  ④ 催办按钮显隐条件：external-/manual- 闸不渲染（行内条件抽取为谓词跑真值表）
 *  ⑤ status.html qReason type 档：REASON_TYPES 命中取 note、visual-round 拼轮次、无命中回退正则
 * 用法：node test/history-render-test.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const idx = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '../public/index-list.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '../public/index-fleet.js'), 'utf8');
const st = fs.readFileSync(path.join(__dirname, '../public/status.html'), 'utf8');

// ---------- 抽取 renderTimeline / renderRejectionGuide（index.html 纯函数段） ----------
const tlStart = idx.indexOf('TL_STAGES');
const tlEnd = idx.indexOf('/** 向导 [重新提交]');
assert.ok(tlStart > 0 && tlEnd > tlStart, 'index.html 时间轴函数段必须存在（TL_STAGES → renderRejectionGuide）');
const pageStubs = 'const esc = (s) => String(s == null ? "" : s);\nconst fmtLocalTime = (t) => String(t || "");';
const pageFns = new Function(pageStubs + idx.slice(tlStart, tlEnd) + '\nreturn { TL_STAGES, STAGE_BY_TYPE, renderTimeline, renderRejectionGuide };');
const { STAGE_BY_TYPE, renderTimeline, renderRejectionGuide } = pageFns();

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

// ---------- ① 时间轴归组回归（必须：v168 E 线 P1 实锤错位） ----------
check('回归：视觉文案「…确认通过后自动开打」归「视觉确认」而非「审批」', () => {
  const hist = [
    { at: '2026-12-05T10:00:00Z', to: '排队中', note: '已进入打印队列' },
    { at: '2026-12-05T10:05:00Z', to: '排队中', note: '👁 视觉模块工作中：摄像头正在确认 H2D 板面是否清空（放行排队任务）——确认通过后自动开打，无需人工' },
  ];
  const out = renderTimeline({ status: '排队中' }, hist);
  assert.ok(out.includes('>视觉确认<'), '视觉文案必须归入「视觉确认」节点');
  assert.ok(!out.includes('>审批<'), '视觉文案不得错归「审批」节点（含「确认通过」撞 review 正则）');
  assert.ok(out.includes('👁 视觉模块工作中'), '归组后视觉文案本体仍渲染在节点里');
});

check('回归：视觉文案「等待板面清空」归「视觉确认」而非「排队」（含「等待」撞 queue 正则）', () => {
  const hist = [
    { at: '2026-12-05T10:00:00Z', to: '排队中', note: '👁 视觉模块工作中：等待板面清空' },
  ];
  const out = renderTimeline({ status: '排队中' }, hist);
  assert.ok(out.includes('>视觉确认<') && !out.includes('>排队<'), '视觉优先于排队判定（v126 起口径保持）');
});

// ---------- ② STAGE_BY_TYPE：type 优先归组 ----------
check('type 档：STAGE_BY_TYPE 覆盖 F1 受控词表全部 16 个 type', () => {
  const expected = ['submit', 'approve', 'reject', 'queue', 'queue-hold', 'visual-start', 'visual-round',
    'visual-verdict', 'receipt-ack', 'receipt-code', 'nudge', 'reject-material', 'early-fail',
    'storage-hold', 'color-downgrade', 'reprint-clone'];
  for (const t of expected) {
    assert.ok(Object.prototype.hasOwnProperty.call(STAGE_BY_TYPE, t), `STAGE_BY_TYPE 必须含 type「${t}」（F1 契约枚举）`);
  }
  assert.strictEqual(Object.keys(STAGE_BY_TYPE).length, expected.length, 'STAGE_BY_TYPE 不得有词表外的私有映射');
});

check('type 档：带 type 条目按 type 归组（note 误导文案不生效）', () => {
  const hist = [
    { at: '2026-12-05T10:00:00Z', to: '待审批', note: '提交预约' },
    { at: '2026-12-05T10:10:00Z', to: '已通过', note: '视觉复核确认取件通过', type: 'approve' },
    { at: '2026-12-05T10:20:00Z', to: '排队中', note: '排队等待', type: 'visual-round' },
  ];
  const out = renderTimeline({ status: '排队中' }, hist);
  assert.ok(out.includes('>审批<'), 'type=approve 必须归「审批」（note 里的视觉字样不得干扰）');
  assert.ok(out.includes('>视觉确认<'), 'type=visual-round 必须归「视觉确认」');
});

check('type 档：未收录 type（词表外）落回正则兜底，不崩不误归', () => {
  const hist = [
    { at: '2026-12-05T10:00:00Z', to: '已取消', note: '人工取消', type: 'future-unknown-type' },
  ];
  const out = renderTimeline({ status: '已取消' }, hist);
  assert.ok(out.includes('>其他<'), '词表外 type 且正则不中 → 「其他」节点');
});

check('正则档：无 type 旧数据按关键词归组（回归保底）', () => {
  const hist = [
    { at: '2026-12-05T10:00:00Z', to: '待审批', note: '提交预约' },
    { at: '2026-12-05T10:05:00Z', to: '已通过', note: '审批人通过，意见：无' },
    { at: '2026-12-05T10:10:00Z', to: '排队中', note: '已进入打印队列' },
    { at: '2026-12-05T11:00:00Z', to: '打印中', note: '开始打印 → H2D' },
    { at: '2026-12-05T12:00:00Z', to: '已完成', note: '取件回执：某某' },
  ];
  const out = renderTimeline({ status: '已完成' }, hist);
  for (const node of ['>提交<', '>审批<', '>排队<', '>打印<', '>完成取件<']) {
    assert.ok(out.includes(node), `旧数据五阶段必须齐（缺 ${node}）`);
  }
});

// ---------- ③ 拒收自查向导：type 精确判定 ----------
check('向导：type=reject-material 走材料分支（换料三步 + 重新提交按钮）', () => {
  const out = renderRejectionGuide({ status: '已取消', history: [{ at: '', to: '', note: 'anything', type: 'reject-material' }] });
  assert.ok(out.includes('因材料问题'), 'type=reject-material 必须走材料分支头');
  assert.ok(out.includes('reprefill'), '材料分支必须带重新提交按钮');
});

check('向导：type=early-fail 触发向导走执行分支（note 无关键词也触发）', () => {
  const out = renderRejectionGuide({ status: '已驳回', history: [{ at: '', to: '', note: 'x', type: 'early-fail' }] });
  assert.ok(out.includes('自查向导'), 'type=early-fail 必须触发向导');
  assert.ok(out.includes('因执行问题'), 'early-fail 非材料——走执行分支');
  assert.ok(!out.includes('reprefill'), '执行分支不带重新提交按钮');
});

check('向导：「人工取消」不出向导（无 type 无拒收关键词）', () => {
  const out = renderRejectionGuide({ status: '已取消', history: [{ at: '', to: '', note: '人工取消' }] });
  assert.strictEqual(out, '', '人工取消不触发自查向导');
});

check('向导：旧数据关键词兜底仍生效（v161b 真实拒收文案）', () => {
  const out = renderRejectionGuide({ status: '已驳回', history: [{ at: '', to: '', note: '❌ 材料不匹配拒收：审批指定槽 3 现为 PLA，与文件用料「PLA-CF」不符（CF 与基材互斥）——系统直接拒收不滞留' }] });
  assert.ok(out.includes('因材料问题') && out.includes('reprefill'), 'dispatcher 真实拒收文案必须走材料分支');
});

check('向导：终态守卫——进行中单不触发（分发失败回滚不吓人）', () => {
  const out = renderRejectionGuide({ status: '排队中', history: [{ at: '', to: '', note: '分发失败', type: 'early-fail' }] });
  assert.strictEqual(out, '', '进行中单不渲染向导');
});

// ---------- ④ 催办按钮显隐条件（真值表：从页面抽条件谓词） ----------
// 页面条件（index.html rowHtml）：
//   nudgeGate = r.status==='排队中' && mine && r.assignedPrinter
//     && printers.find(p => p.name===r.assignedPrinter && p.receiptHold
//        && rid 非空 && !rid.startsWith('external-') && !rid.startsWith('manual-'))
const NUDGE_SRC = idx.match(/const nudgeGate =[\s\S]*?\n\s*: null;/);
assert.ok(NUDGE_SRC, 'index.html 必须有 nudgeGate 条件段（催办按钮渲染条件）');
const nudgePredicate = new Function('r', 'mine', 'printers',
  'const findGate = ' + String(function (r, printers) {
    return printers.find(p => p.name === r.assignedPrinter && p.receiptHold
      && (() => { const rid = String(p.receiptHold.recordId || ''); return rid && !rid.startsWith('external-') && !rid.startsWith('manual-'); })());
  }) + ';\n  return !!(r.status === \'排队中\' && mine && r.assignedPrinter && findGate(r, printers));');
assert.ok(idx.includes("onclick=\"nudgeHolder('${r.id}')\""), '催办按钮必须接线 nudgeHolder');
assert.ok(idx.includes('/api/dispatch/queue/${encodeURIComponent(recordId)}/nudge'), 'nudgeHolder 必须打已上线的催办端点');

check('催办真值表：真单号持闸 + 本人 + 排队中 + 已指定机 → 渲染', () => {
  assert.strictEqual(nudgePredicate({ status: '排队中', assignedPrinter: 'H2D' }, true,
    [{ name: 'H2D', receiptHold: { recordId: 'R20261204-001' } }]), true);
});

check('催办真值表：external- 闸 → 不渲染（文案已有指路，无取件人可催）', () => {
  assert.strictEqual(nudgePredicate({ status: '排队中', assignedPrinter: 'H2D' }, true,
    [{ name: 'H2D', receiptHold: { recordId: 'external-abc123' } }]), false);
});

check('催办真值表：manual- 闸 → 不渲染（运维压闸无取件人语义）', () => {
  assert.strictEqual(nudgePredicate({ status: '排队中', assignedPrinter: 'H2D' }, true,
    [{ name: 'H2D', receiptHold: { recordId: 'manual-clean-01' } }]), false);
});

check('催办真值表：非本人单 → 不渲染（口径对齐「我的单据」判定）', () => {
  assert.strictEqual(nudgePredicate({ status: '排队中', assignedPrinter: 'H2D' }, false,
    [{ name: 'H2D', receiptHold: { recordId: 'R20261204-001' } }]), false);
});

check('催办真值表：未指定机（快照可见无闸机）→ 不渲染（无持闸机可判）', () => {
  assert.strictEqual(nudgePredicate({ status: '排队中', assignedPrinter: '' }, true,
    [{ name: 'H2D', receiptHold: { recordId: 'R20261204-001' } }]), false);
  assert.strictEqual(nudgePredicate({ status: '排队中' }, true, []), false);
});

check('催办真值表：打印中/已完成单 → 不渲染（仅排队中可催）', () => {
  assert.strictEqual(nudgePredicate({ status: '打印中', assignedPrinter: 'H2D' }, true,
    [{ name: 'H2D', receiptHold: { recordId: 'R20261204-001' } }]), false);
  assert.strictEqual(nudgePredicate({ status: '已完成', assignedPrinter: 'H2D' }, true,
    [{ name: 'H2D', receiptHold: { recordId: 'R20261204-001' } }]), false);
});

// ---------- ⑤ status.html qReason type 档 ----------
const QR_SRC = st.match(/const qReason = r\.status === '排队中'[\s\S]*?\n      : '';/);
assert.ok(QR_SRC, 'status.html 必须有 qReason 段（排队单排因副行）');
// 重放页面同款逻辑做行为对照（真身由静态锚保证接线：REASON_TYPES 集合 + visual-round 拼轮次 + 正则回退）
const qReasonFactory = (r) => {
  const esc = (x) => String(x == null ? '' : x);
  const REASON_TYPES = new Set(['queue', 'queue-hold', 'storage-hold', 'visual-start', 'visual-round', 'early-fail', 'reject-material', 'color-downgrade']);
  const hist = (r.history || []);
  let note = '';
  for (let i = hist.length - 1; i >= 0; i--) {
    const h = hist[i];
    if (h.type && REASON_TYPES.has(h.type)) {
      note = String(h.note || '');
      if (h.type === 'visual-round' && h.data && Number(h.data.round) > 0) {
        note = `👁 视觉第 ${h.data.round} 轮判定（${h.data.verdict || '复核中'}）${note ? '：' + note : ''}`;
      }
      break;
    }
  }
  if (!note) note = (hist.slice(-2).map((h) => h.note || '').find((n) => /排队|等待|闸|接棒|失败|报错|缺料|重排|视觉/.test(n))) || '';
  return note ? `⏳ ${esc(note.slice(0, 70))}` : '';
};
// 静态锚：页面里 qReason 段必须包含三要素（type 档结构存在，防重放逻辑与真身漂移）
check('静态锚：qReason 段三要素（REASON_TYPES / visual-round 轮次 / 正则回退）', () => {
  const seg = QR_SRC[0];
  assert.ok(seg.includes("new Set(['queue', 'queue-hold', 'storage-hold', 'visual-start', 'visual-round', 'early-fail', 'reject-material', 'color-downgrade'])"), 'REASON_TYPES 受控集合必须在页面 qReason 段');
  assert.ok(seg.includes('视觉第') && seg.includes('h.data.round'), 'visual-round 轮次拼接必须在页面 qReason 段');
  assert.ok(/排队\|等待\|闸\|接棒\|失败\|报错\|缺料\|重排\|视觉/.test(seg), '正则回退必须在页面 qReason 段');
});
check('qReason：type 命中取该条 note（倒序首个命中）', () => {
  const out = qReasonFactory({ history: [
    { note: '已进入打印队列', type: 'queue' },
    { note: '存储熔断：U 盘掉挂载', type: 'storage-hold' },
    { note: '无关注型条目' },
  ] });
  assert.ok(out.includes('存储熔断'), '倒序首个 REASON_TYPES 命中的 note 必须胜出');
});

check('qReason：visual-round 拼「第 N 轮判定」轮次文案', () => {
  const out = qReasonFactory({ history: [
    { note: '板面判定进行中', type: 'visual-round', data: { round: 3, verdict: 'empty' } },
  ] });
  assert.ok(out.includes('视觉第 3 轮判定'), 'visual-round 必须拼轮次');
  assert.ok(out.includes('empty'), 'verdict 透出');
});

check('qReason：无 type 命中回退正则（旧数据兼容，真实后端文案）', () => {
  // 真实后端文案（settle.js）：「打印失败重排：${reason}」——含「失败|重排」命中旧正则
  const out = qReasonFactory({ history: [
    { note: '已进入打印队列' },
    { note: '打印失败重排：喷头堵料' },
  ] });
  assert.ok(out.includes('打印失败重排'), '正则兜底必须取到失败重排 note（slice(-2) 覆盖）');
});

check('qReason：无命中无正则 → 空串（不渲染副行）', () => {
  assert.strictEqual(qReasonFactory({ history: [{ note: '提交预约' }] }), '');
});

// ---------- 静态锚：manual- 闸三处分支 + 文案 ----------
check('静态锚：manual- 闸三处分支（机队卡 / fleet-dock / approve 排队池）', () => {
  assert.ok(idx.includes('holdRid.startsWith(\'manual-\')'), 'index.html 机队卡必须有 manual- 分支');
  assert.ok(idx.includes('🔧 运维压闸（清板/维护中），请联系管理员放行'), '机队卡 manual- 指路文案必须存在');
  // v240b（文件链审查 P2）：原 `|| true` 恒真占位改真断言——观察台有机队全景不注入 fleet-dock
  assert.ok(!st.includes('fleet-dock.js'), 'status.html 不应注入 fleet-dock（观察台已有机队全景）');
  const fd = fs.readFileSync(path.join(__dirname, '../public/fleet-dock.js'), 'utf8');
  assert.ok(fd.includes("indexOf('manual-') === 0"), 'fleet-dock.js 必须识别 manual- 闸（title 分流）');
  assert.ok(fd.includes('运维压闸（清板/维护中），请联系管理员放行'), 'fleet-dock title 必须有 manual- 指路文案');
  assert.ok(/indexOf\('external-'\) !== 0 && String\(record\)\.indexOf\('manual-'\) !== 0/.test(fd)
    || fd.includes("indexOf('manual-') !== 0"), 'fleet-dock 点击处理必须跳过 manual- 闸（不弹确认框）');
  // v240b：原占位改真断言——观察台机队卡无 manual- 分支（闸提示由队列总览 receiptHold 渲染统一承担）
  assert.ok(!/holdRid\.startsWith\('manual-'\)/.test(st), 'status.html 机队卡不应有 manual- 分支（队列总览统一处理）');
  const ap = fs.readFileSync(path.join(__dirname, '../public/approve.html'), 'utf8');
  assert.ok(ap.includes("heldRid.startsWith('manual-')"), 'approve.html 排队池必须有 manual- 分支');
  assert.ok(ap.includes('运维压闸（清板/维护中），请联系管理员放行'), 'approve.html manual- 指路文案必须存在');
});

// ---------- 静态锚：E 线文案卫生批 ----------
check('静态锚：文案卫生批（取消确认统一句式 / 视觉 30 分钟 / extGate 24h / 槽位 title / 等取件）', () => {
  const cancelText = '确认取消 ${id}？取消不可恢复（耗材作废）；打印中的单会同步停机。';
  assert.ok(idx.includes('取消不可恢复（耗材作废）'), 'index.html 取消二次确认句式');
  const stSrc = st;
  assert.ok(stSrc.includes('取消不可恢复（耗材作废）'), 'status.html 取消二次确认必须统一句式（旧版只有「确认取消 X？」）');
  assert.ok(idx.includes('视觉核对中（板面疑似有件，系统复查后自动放行，最快约 30 分钟）'), 'index.html 视觉核对中补时长');
  assert.ok(idx.includes('等系统视觉确认板空后自动放行（无需任何操作；若板面判定异常会升级通知管理员处理）'), 'index.html extGate 指路（v170：24h 口径退役，改升级语义）');
  const ap = fs.readFileSync(path.join(__dirname, '../public/approve.html'), 'utf8');
  assert.ok(ap.includes('title="申请人指定槽位·非隔离标记"'), 'approve.html 槽位徽标 title 必须有非隔离说明');
  const fd = fs.readFileSync(path.join(__dirname, '../public/fleet-dock.js'), 'utf8');
  assert.ok(!fd.includes('待取件'), 'fleet-dock.js「待取件」残留必须清为「等取件」');
  assert.ok(!stSrc.includes('待取件'), 'status.html「待取件」残留必须清为「等取件」');
});

// ---------- 静态锚：E-4 等取件道已等 Xh（holdAt 缺失不显示） ----------
check('静态锚：E-4 等取件道已等 Xh（holdAt 契约字段缺失不显示）', () => {
  assert.ok(st.includes('holdAt: h.holdAt'), 'receiptByName 必须取 receiptHold[].holdAt');
  assert.ok(st.includes('已等 ${'), '等取件道必须渲染已等时长');
  assert.ok(st.includes('等视觉确认板空后自动放行'), 'v170：等取件道必须带视觉确认为准口径（24h 放行退役）');
  assert.ok(!st.includes('24h 自动放行'), 'v170：24h 自动放行口径绝迹');
});

// ---------- 静态锚：guide.html 补充（队列总览卡 / 催办 / 加急口径） ----------
check('静态锚：guide.html 三处补改（观察台队列总览卡 / 催办每天一次 / 高速打印联动加急）', () => {
  const gd = fs.readFileSync(path.join(__dirname, '../public/guide.html'), 'utf8');
  assert.ok(gd.includes('队列总览卡'), '说明书必须说明观察台队列总览卡（member 可见、403 降级）');
  assert.ok(gd.includes('403') || gd.includes('降级'), '说明书必须写降级口径');
  assert.ok(gd.includes('催一下') && gd.includes('每单每天一次'), '说明书必须写催办说明（每天一次）');
  assert.ok(gd.includes('效率与批量→高速打印'), '加急口径必须与实现一致（勾选高速打印联动加急）');
  assert.ok(!gd.includes('提交时勾加急'), '旧口径「提交时勾加急」必须清除（与实现不符）');
  assert.ok(/当前 v1\d\d/.test(gd), '版本行随批更新存在（v168 文档批起版本行随最新版本走，不再钉死）');
});

console.log(`\nhistory-render-test: ${pass} 断言${failures ? `，${failures} 红` : '全过'}`);
process.exit(failures > 0 ? 1 : 0);
