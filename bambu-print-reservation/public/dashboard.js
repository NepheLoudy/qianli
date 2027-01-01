// dashboard.js · 数据看板（v177 ③1 批次，曼波裁决「全推全做」）
// 数据源：GET /api/reservations（全量数组）+ GET /api/training/material-ledger（耗材台账投影）
// 纯前端聚合零后端状态；聚合函数集中在 AGG 区（test/dashboard-aggregate-test.js 抽段 eval 直跑）
'use strict';

// ==== AGG-BEGIN（node 测试抽段：本区块不引用 DOM/window/fetch） ====

/** 机端失败/异常轨迹判定：受控 type 四类（v168 词表）+ 旧数据无 type 关键词兜底。
 *  用户取消（type=cancel/note 含「人工取消」/「已被人工取消」）不计——那是人的决定不是机器故障 */
function dashIsFailEntry(h) {
  if (!h) return false;
  const note = String(h.note || '');
  if (h.type) return ['fail', 'early-fail', 'reject-material', 'storage-hold'].includes(h.type);
  if (/人工取消|已被人工/.test(note)) return false;
  return /打印失败|失败重排|拒收|熔断/.test(note) || /失败/.test(String(h.to || ''));
}

/** 单据失败证据条目列表（一单可多次失败重排——全部返回，去重由聚合层负责） */
function dashFailEntries(r) {
  return (r.history || []).filter(dashIsFailEntry);
}

/** 失败原因归类（人话短标）：从轨迹 note 提关键词——与实际写入文案对齐
 * （failTask「打印失败重排：<原因>」/ early-fail「早期失败熔断…」/ v112「存储熔断」） */
function dashFailLabel(note) {
  const n = String(note || '');
  if (/断料|耗材用尽|料尽|缺料/.test(n)) return '断料/缺料';
  if (/口径/.test(n)) return '喷嘴口径不匹配';
  if (/存储|sdcard|553/i.test(n)) return '存储掉卡/熔断';
  if (/拒收|材料.*不匹配|不匹配/.test(n)) return '材料不匹配拒收';
  if (/早期失败|文件级|切片设置/.test(n)) return '文件级失败（切片/文件问题）';
  if (/幽灵|无回报|假失败/.test(n)) return '机端无回报（幽灵失败）';
  if (/超时|timeout|Command timeout/i.test(n)) return '指令超时/掉线';
  if (/温度|热床|喷嘴.*异常/.test(n)) return '温度异常';
  if (/堵|卡料|回抽/.test(n)) return '堵料/卡料';
  if (/跌|掉件|模型跌落/.test(n)) return '跌件/模型脱落';
  return '其他机端异常';
}

/** 失败原因聚合 top：[{label, n}] 按次数降序（cap=0 不截断） */
function dashFailBreakdown(records, cap) {
  const byLabel = {};
  for (const r of records || []) {
    const seen = new Set(); // 一单同类多次失败只计一次（按单计数不按轮次）
    for (const h of dashFailEntries(r)) {
      const label = dashFailLabel(h.note);
      if (seen.has(label)) continue;
      seen.add(label);
      byLabel[label] = (byLabel[label] || 0) + 1;
    }
  }
  const rows = Object.entries(byLabel).map(([label, n]) => ({ label, n })).sort((a, b) => b.n - a.n);
  if (cap && rows.length > cap) {
    const rest = rows.slice(cap).reduce((s, r) => s + r.n, 0);
    return rows.slice(0, cap).concat([{ label: '其他', n: rest }]);
  }
  return rows;
}

/** 状态计数：[{status, n}] 按数降序（底层 7 态直读，看板不做「识别中」派生——那是列表展示层） */
function dashStatusCounts(records) {
  const by = {};
  for (const r of records || []) by[r.status || '未知'] = (by[r.status || '未知'] || 0) + 1;
  return Object.entries(by).map(([status, n]) => ({ status, n })).sort((a, b) => b.n - a.n);
}

/** 成功率（终态口径）：已完成 /（已完成+已取消+已驳回） */
function dashSuccessRate(records) {
  let done = 0, cancelled = 0, rejected = 0;
  for (const r of records || []) {
    if (r.status === '已完成') done++;
    else if (r.status === '已取消') cancelled++;
    else if (r.status === '已驳回') rejected++;
  }
  const terminal = done + cancelled + rejected;
  return { done, cancelled, rejected, terminal, rate: terminal ? Math.round((done / terminal) * 1000) / 10 : null };
}

/** 排队等待分钟数：入队→开始打印；无入队轨迹按提交起算（含审批等待，如实混口径）。
 *  只统计真开过打的单（有「打印中」轨迹）；等待=负值/溢出（时间戳乱序）跳过 */
function dashWaitMinutes(r) {
  const hist = r.history || [];
  const start = hist.find((h) => h.to === '打印中');
  if (!start) return null;
  const enq = hist.find((h) => (h.type === 'queue' && !/回滚|失败/.test(String(h.note || ''))) || /已进入打印队列/.test(String(h.note || '')));
  const t0 = new Date((enq && enq.at) || r.createdAt).getTime();
  const t1 = new Date(start.at).getTime();
  if (!Number.isFinite(t0) || !Number.isFinite(t1) || t1 < t0) return null;
  return Math.round((t1 - t0) / 60000);
}

/** 排队时长分布：5 桶 + 中位数。桶形固定（≤30m / 30m–2h / 2h–6h / 6–24h / >24h） */
function dashWaitBuckets(records) {
  const waits = (records || []).map(dashWaitMinutes).filter((m) => m != null).sort((a, b) => a - b);
  const buckets = [
    { label: '≤30m', min: 0, max: 30, n: 0 },
    { label: '30m–2h', min: 30, max: 120, n: 0 },
    { label: '2h–6h', min: 120, max: 360, n: 0 },
    { label: '6–24h', min: 360, max: 1440, n: 0 },
    { label: '>24h', min: 1440, max: Infinity, n: 0 },
  ];
  for (const m of waits) {
    const b = buckets.find((x) => m >= x.min && m < x.max);
    if (b) b.n++;
  }
  const median = waits.length ? waits[Math.floor(waits.length / 2)] : null;
  return { buckets, median, samples: waits.length };
}

/** 近 N 周趋势（本地日历周，周一起点——与 v83 热力图同口径）：[{label, total, done}] */
function dashWeekTrend(records, weeks) {
  const out = [];
  const now = new Date(); now.setHours(0, 0, 0, 0);
  const thisMonday = new Date(now);
  thisMonday.setDate(thisMonday.getDate() - ((thisMonday.getDay() + 6) % 7));
  for (let i = (weeks || 12) - 1; i >= 0; i--) {
    const s = new Date(thisMonday); s.setDate(s.getDate() - i * 7);
    const e = new Date(s); e.setDate(e.getDate() + 7);
    const inRange = (r) => { const t = new Date(r.createdAt).getTime(); return Number.isFinite(t) && t >= s.getTime() && t < e.getTime(); };
    const list = (records || []).filter(inRange);
    out.push({
      label: `${s.getMonth() + 1}/${s.getDate()}`,
      total: list.length,
      done: list.filter((r) => r.status === '已完成').length,
    });
  }
  return out;
}

/** 材料聚合（已完成单口径——打完的才谈「消耗」）：[{material, orders, estHours}] 降序 */
function dashMaterial(records) {
  const by = {};
  for (const r of records || []) {
    if (r.status !== '已完成') continue;
    const m = String(r.materialType || '未标注').trim() || '未标注';
    if (!by[m]) by[m] = { material: m, orders: 0, estMinutes: 0 };
    by[m].orders++;
    const est = Number(r.estMinutes);
    if (Number.isFinite(est) && est > 0) by[m].estMinutes += est;
  }
  return Object.values(by).sort((a, b) => b.orders - a.orders);
}

/** 机队使用：[{printer, orders, done, hours}]（打印中单的 printer 归属随单）降序 */
function dashPrinter(records) {
  const by = {};
  for (const r of records || []) {
    const p = String(r.printer || '').trim();
    if (!p) continue;
    if (!by[p]) by[p] = { printer: p, orders: 0, done: 0, estMinutes: 0 };
    by[p].orders++;
    if (r.status === '已完成') by[p].done++;
    const est = Number(r.estMinutes);
    if (Number.isFinite(est) && est > 0) by[p].estMinutes += est;
  }
  return Object.values(by).sort((a, b) => b.orders - a.orders);
}

/** KPI 总览：全量/终态/完成率/中位等待/近7天/机端失败单数 */
function dashKpis(records) {
  const rate = dashSuccessRate(records);
  const wait = dashWaitBuckets(records);
  const weekAgo = Date.now() - 7 * 86400000;
  let last7 = 0, failRecords = 0;
  for (const r of records || []) {
    const t = new Date(r.createdAt).getTime();
    if (Number.isFinite(t) && t >= weekAgo) last7++;
    if (dashFailEntries(r).length) failRecords++;
  }
  return {
    total: (records || []).length,
    done: rate.done,
    rate: rate.rate,
    medianWaitMin: wait.median,
    last7,
    failRecords,
    hasFailData: (records || []).some((r) => (r.history || []).some((h) => h.type)), // v168 前旧单无 type
  };
}

/** 分钟 → 人话时长（90 →「1.5h」，45 →「45m」，null →「—」） */
function dashFmtHours(min) {
  const m = Number(min);
  if (!Number.isFinite(m) || m <= 0) return '—';
  return m >= 60 ? `${(Math.round(m / 6) / 10).toFixed(1).replace(/\.0$/, '')}h` : `${Math.round(m)}m`;
}

// ==== AGG-END ====

// ---------- 渲染层（DOM） ----------

var $ = (id) => document.getElementById(id);
function dashToast(msg) { const t = $('toast'); if (!t) return; t.textContent = msg; t.style.display = 'block'; setTimeout(() => { t.style.display = 'none'; }, 4000); }

/** 聚合横条：rows=[{label, n, extra, tone}]，max 不传自动取最大 n */
function dashAggRows(rows, max, unitFn) {
  if (!rows.length) return '<div class="detail">暂无数据</div>';
  const top = rows.slice(0, 8);
  const maxV = max || Math.max(...top.map((r) => r.n)) || 1;
  return top.map((r) => `<div class="aggRow">
    <span class="aggLabel" title="${esc(r.label)}">${esc(r.label)}</span>
    <div class="aggTrack"><div class="aggBar ${r.tone || ''}" style="width:${Math.max(1, (r.n / maxV) * 100).toFixed(1)}%"></div></div>
    <span class="aggVal">${unitFn ? unitFn(r) : r.n}</span>
  </div>`).join('');
}

function renderDashboard(records, ledger) {
  const kpi = dashKpis(records);
  $('kpiStrip').innerHTML = `
    <div class="kpi"><span class="kpi-num">${kpi.total}</span><span class="kpi-cap">总单量</span><span class="kpi-sub">近 7 天 +${kpi.last7}</span></div>
    <div class="kpi"><span class="kpi-num">${kpi.rate != null ? kpi.rate + '%' : '—'}</span><span class="kpi-cap">完成率</span><span class="kpi-sub">已完成 ${kpi.done} / 终态</span></div>
    <div class="kpi"><span class="kpi-num">${kpi.failRecords}</span><span class="kpi-cap">机端失败单</span><span class="kpi-sub">含失败重排（按单计）</span></div>
    <div class="kpi"><span class="kpi-num">${dashFmtHours(kpi.medianWaitMin)}</span><span class="kpi-cap">排队中位时长</span><span class="kpi-sub">${kpi.medianWaitMin != null ? '开打前等待' : '暂无已开打单'}</span></div>
    <div class="kpi"><span class="kpi-num">${dashFmtHours((records || []).filter((r) => r.status === '已完成').reduce((s, r) => s + (Number.isFinite(Number(r.estMinutes)) ? Number(r.estMinutes) : 0), 0))}</span><span class="kpi-cap">累计打印时长</span><span class="kpi-sub">已完成单预计口径合计</span></div>`;

  $('statusDist').innerHTML = dashAggRows(dashStatusCounts(records), null, (r) => `${r.n} 单`);
  const failRows = dashFailBreakdown(records, 6); // v178：同参只算一次（原渲染层重复调用）
  $('failDist').innerHTML = failRows.length
    ? dashAggRows(failRows, null, (r) => `${r.n} 单`).replace(/aggBar /g, 'aggBar bad ')
    : '<div class="detail">暂无机端失败记录</div>';
  const wait = dashWaitBuckets(records);
  $('waitDist').innerHTML = (wait.samples ? dashAggRows(wait.buckets.map((b) => ({ label: b.label, n: b.n })), null, (r) => `${r.n} 单`).replace(/aggBar /g, 'aggBar ok ') : '<div class="detail">暂无已开打单</div>')
    + `<div class="detail" style="margin-top:8px">中位等待 ${dashFmtHours(wait.median)}（样本 ${wait.samples} 单）${kpi.hasFailData ? '' : ' · 旧单无类型标注，失败口径按关键词兜底'}</div>`;
  const matRows = dashMaterial(records);
  $('materialDist').innerHTML = dashAggRows(matRows.map((m) => ({ label: m.material, n: m.orders, est: m.estMinutes })), null, (r) => `${r.n} 单 · ${dashFmtHours(r.est)}`);
  $('printerDist').innerHTML = dashAggRows(dashPrinter(records).map((p) => ({ label: p.printer, n: p.orders, est: p.estMinutes })), null, (r) => `${r.n} 单 · ${dashFmtHours(r.est)}`);

  // 周趋势（近 12 周，周一起点；总单蓝柱 + 完成绿段叠加）
  const weeks = dashWeekTrend(records, 12);
  const maxW = Math.max(...weeks.map((w) => w.total)) || 1;
  $('weekCols').innerHTML = weeks.map((w) => `<div class="weekCol" title="${esc(w.label)}：提单 ${w.total} / 完成 ${w.done}">
    <span class="wkNum">${w.total || ''}</span>
    <div class="wkBar" style="height:${Math.max(2, (w.total / maxW) * 84)}px">${w.done ? `<div class="wkDone" style="height:${(w.done / Math.max(1, w.total)) * 100}%"></div>` : ''}</div>
    <span class="wkCap">${esc(w.label)}</span>
  </div>`).join('');

  // 台账摘要（v169 起有数据；空台账如实显示——数据在积累）
  const box = $('materialDist');
  if (ledger && ledger.entries && ledger.entries.length) {
    const decisions = ledger.entries.filter((e) => e.kind === 'decision');
    const outcomes = ledger.entries.filter((e) => e.kind === 'outcome');
    const okOut = outcomes.filter((o) => o.outcome === 'success');
    const actualOk = okOut.reduce((s, o) => s + (Number(o.actualMinutes) || 0), 0);
    if (decisions.length) {
      box.innerHTML += `<div class="detail" style="margin-top:8px;border-top:1px dashed var(--line);padding-top:8px">耗材台账（v169 起）：${decisions.length} 次供料决策 · 实测回联 ${okOut.length} 次成功（合计 ${dashFmtHours(actualOk)}）${outcomes.length - okOut.length ? ` · ${outcomes.length - okOut.length} 次失败/取消` : ''}</div>`;
    }
  }
}

async function loadDashboard() {
  let records = null;
  try {
    const res = await fetch('/api/reservations');
    if (res.status === 401) { $('appBody').style.display = 'none'; $('authHint2').style.display = 'block'; return; }
    records = await res.json();
  } catch { dashToast('❌ 加载失败（网络）'); return; }
  let ledger = null;
  try {
    const res = await fetch('/api/training/material-ledger');
    if (res.ok) ledger = await res.json();
  } catch { /* 台账旁路：看板主体不依赖 */ }
  window.__dashRecords = records;
  renderDashboard(records, ledger);
  renderHeatmapCard(records);
  loadPipeline(); // v240 分发流水线（旁路：失败不影响看板主体）
}

// ---------- v240 分发流水线（曼波 01-01「管理系统 ui 继续设计和迭代 ui 并创造新功能落地」） ----------
// 「卡在哪、卡了多久、谁被谁挡住」此前要翻队列页/审批台/机队卡三处拼。数据口 GET /api/dispatch/pipeline
// （分桶规则在后端纯函数 pure.pipelineStages）：阶段 chips + 在打/闸清单 + 滞留 Top 5。
function dashEsc(v) { return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function dashMins(m) {
  if (m == null) return '—';
  if (m < 60) return `${m} 分`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h} 小时 ${m % 60} 分` : `${Math.floor(h / 24)} 天 ${h % 24} 小时`;
}
const PIPE_STAGES = [
  ['queued', '排队中', 'var(--accent)'],
  ['waitingHold', '等取件闸', 'var(--warn)'],
  ['waitingVisual', '等视觉确认', 'var(--amber)'],
  ['printing', '打印中', 'var(--ok)'],
  ['receiptHold', '等回执闸', 'var(--warn)'],
  ['givenUp', '放弃池', 'var(--bad)'],
  ['storageHold', '存储滞留', 'var(--bad)'],
  ['offlinePrinters', '离线机', 'var(--bad)'],
];
function renderPipeline(d) {
  const box = $('pipelineCard');
  if (!box) return;
  if (!d || !d.stages) { box.innerHTML = '<div class="detail">流水线数据暂不可用</div>'; return; }
  const st = d.stages;
  const chips = PIPE_STAGES.map(([k, label, color]) => {
    const n = Number(st[k]) || 0;
    const hot = n > 0 && /Hold|Visual|givenUp|offline|storage/.test(k);
    return `<span class="qk-badge" style="color:${n > 0 ? color : 'var(--muted)'};border-color:${n > 0 ? color : 'var(--line)'};${hot ? 'font-weight:600' : ''}" title="${label}">${label} <b>${n}</b></span>`;
  }).join('');
  const printing = (d.printing || []).map((p) => `<div class="aggRow"><span class="aggLabel" title="${dashEsc(p.fileName || '')}">${dashEsc(p.printer)}</span><span class="aggTrack"><span class="aggBar ok" style="width:${Math.min(100, Number(p.progress) || 0)}%"></span></span><span class="aggVal">${dashEsc(p.applicationNo || '')} · ${Math.round(Number(p.progress) || 0)}%</span></div>`).join('');
  const holds = (d.holds || []).map((h) => `<div class="aggRow"><span class="aggLabel">${dashEsc(h.printer || ('机 ' + h.printerId))}</span><span class="aggTrack"><span class="aggBar bad" style="width:100%"></span></span><span class="aggVal">📦 单 ${dashEsc(h.recordId || '')}${h.heldMin != null ? ` · 已挂 ${dashMins(h.heldMin)}` : ''}${h.autoReleaseInMin != null ? ` · ${h.autoReleaseInMin} 分后直出放行` : ' · 等视觉/取件确认'}</span></div>`).join('');
  const stuck = (d.stuckTop || []).map((s) => `<div class="aggRow"><span class="aggLabel" title="${dashEsc(s.fileName || '')}">${dashEsc(s.applicationNo || s.recordId || '')}${s.isUrgent ? ' ⚡' : ''}</span><span class="aggTrack"><span class="aggBar ${s.blocking === '排队中' ? '' : 'bad'}" style="width:${Math.min(100, Math.max(4, (s.waitedMin || 0) / 6))}%"></span></span><span class="aggVal">${dashMins(s.waitedMin)} · ${dashEsc(s.blocking)}</span></div>`).join('');
  box.innerHTML = `
    <div style="display:flex;flex-wrap:wrap;gap:6px;margin:2px 0 10px">${chips}</div>
    <div class="grid2">
      <div><div class="detail" style="margin-bottom:4px">🖨 在打 / 📦 取件闸</div>${printing || '<div class="detail">无在打</div>'}${holds}</div>
      <div><div class="detail" style="margin-bottom:4px">⏳ 滞留 Top 5（按已等时长）</div>${stuck || '<div class="detail">无滞留——队列空</div>'}</div>
    </div>
    <div class="detail" style="margin-top:6px">快照 ${new Date(d.at || Date.now()).toLocaleTimeString()} · 「离线机」不计入单据阶段；等时长按入队时刻算</div>`;
}
async function loadPipeline() {
  const box = $('pipelineCard');
  if (!box) return;
  try {
    const res = await fetch('/api/dispatch/pipeline');
    if (!res.ok) throw new Error('HTTP ' + res.status);
    renderPipeline(await res.json());
  } catch (err) {
    box.innerHTML = `<div class="detail">🧭 流水线拉取失败：${dashEsc(String(err.message).slice(0, 60))}</div>`;
  }
}

// ---------- v184 活跃热力：按本地日聚合 → Viz.heatmap + hover 当日摘要 + 点击展开当日单 ----------
function dashLocalDay(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function renderHeatmapCard(records) {
  const card = $('heatmapCard');
  if (!card) return;
  const byDay = {};
  const recsByDay = {};
  for (const r of records || []) {
    const day = r.createdAt ? dashLocalDay(r.createdAt) : null;
    if (!day) continue;
    byDay[day] = (byDay[day] || 0) + 1;
    (recsByDay[day] = recsByDay[day] || []).push(r);
  }
  window.__dashByDay = byDay;
  // 列高亮（当前周/选中日列）由 CSS :nth-child 处理太脆，直接按列算
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const dow = (today.getDay() + 6) % 7;
  const end = new Date(today.getTime() + (6 - dow) * 86400000);
  const start = new Date(end.getTime() - (12 * 7 - 1) * 86400000);
  const total = Object.values(byDay).reduce((s, v) => s + v, 0);
  const weekStart = new Date(); weekStart.setHours(0, 0, 0, 0); weekStart.setDate(weekStart.getDate() - ((weekStart.getDay() + 6) % 7));
  const thisWeek = Object.entries(byDay).filter(([d]) => new Date(d + 'T00:00:00') >= weekStart).reduce((s, [, c]) => s + c, 0);
  card.innerHTML = `
    <div class="viz-heatmap-wrap" id="heatmapSvgWrap">${Viz.heatmap(byDay, { cell: 11 })}</div>
    <div class="hmSummary"><span>12 周合计 <b>${total}</b> 单</span><span>观察周 <b>${thisWeek}</b> 单</span><span>单日峰值 <b>${Math.max(0, ...Object.values(byDay))}</b> 单</span></div>
    <div class="hmDayDetail" id="hmDayDetail" style="display:none"></div>
  `;
  Viz.heatmapBind(document.getElementById('heatmapSvgWrap'), recsByDay, {
    tipFormatter: (day, recs) => {
      const counts = {};
      for (const r of recs) counts[r.status] = (counts[r.status] || 0) + 1;
      const order = ['已完成', '打印中', '识别中', '排队中', '待审批', '已取消', '已驳回'];
      const users = {};
      for (const r of recs) users[r.applicant || '?'] = (users[r.applicant || '?'] || 0) + 1;
      const statusHtml = Object.keys(counts).length
        ? `<div class="tipStatus">${order.filter((s) => counts[s]).concat(Object.keys(counts).filter((s) => !order.includes(s))).map((s) => `<span class="st-${esc(s)}">${esc(s)} ${counts[s]}</span>`).join('')}</div>`
        : '<div class="detail">当天无单据</div>';
      const userHtml = recs.length ? `<div class="tipUsers">${Object.entries(users).sort((a, b) => b[1] - a[1]).map(([u, n]) => `${esc(u)} ${n}`).join(' · ')}</div>` : '';
      return `<b>${day.slice(5)}</b> · ${recs.length} 单${statusHtml}${userHtml}${recs.length ? '<div class="tipMore">▸ 点击展开当日单据</div>' : ''}`;
    },
    onDayClick: (day) => {
      const box = document.getElementById('hmDayDetail');
      if (!box) return;
      if (window.__hmSelDay === day) { window.__hmSelDay = null; box.style.display = 'none'; markSel(); return; }
      window.__hmSelDay = day;
      const recs = window.__dashRecords.filter((r) => dashLocalDay(r.createdAt) === day);
      box.innerHTML = `<div class="hmDayHead">${day} · ${recs.length} 单 <button class="mini ghost" onclick="window.__hmSelDay=null;document.getElementById('hmDayDetail').style.display='none';markSel()">✕ 收起</button></div>
        <table class="hmDayTable"><thead><tr><th>单号</th><th>状态</th><th>发起人</th><th>文件</th><th>需求</th><th>机台</th></tr></thead><tbody>${recs.map((r) => `<tr><td><b>${esc(r.id)}</b><br><span class="detail">${esc(fmtLocalTime(r.createdAt, true))}</span></td><td><span class="badge s-${esc(r.status)}">${esc(r.status)}</span></td><td>${esc(r.applicant || '?')}</td><td>${esc(r.fileName || '')}</td><td>${esc(r.materialType || '?')}${r.color ? '×' + esc(r.color) : ''}${r.isUrgent ? ' ⚡' : ''}</td><td>${esc(r.printer || '—')}</td></tr>`).join('')}</tbody></table>`;
      box.style.display = 'block';
      markSel();
    },
  });
  function markSel() {
    document.querySelectorAll('#heatmapSvgWrap rect.viz-hm').forEach((r) => r.classList.toggle('sel', r.dataset.day === window.__hmSelDay));
  }
}

(async function init() {
  // v178 P1（审查工位B P1-7）：原一次网络抖动即永久「请先登录」假死——401（真未登录）
  // 直接亮提示不重试，网络错误退避重试 3 次
  let me = null;
  for (let i = 0; i < 3; i++) {
    try {
      const res = await fetch('/api/auth/me');
      if (res.status === 401) break; // 真未登录——不重试
      if (res.ok) { me = await res.json(); break; }
    } catch { /* 网络抖动——退避后重试 */ }
    await new Promise((r) => setTimeout(r, 3000 * (i + 1)));
  }
  if (!me) { $('authHint2').style.display = 'block'; return; }
  $('userbox').innerHTML = `你好，<b>${esc(me.displayName)}</b><span class="role r-${me.role}">${me.role}</span> <a href="/" style="font-size:12.5px">← 预约中心</a>`;
  $('appBody').style.display = 'block';
  await loadDashboard();
  startPolling(loadDashboard, 60000); // v178 P2：改 startPolling——页面隐藏暂停轮询（原裸 setInterval 后台标签页持续打服务端）
})();
