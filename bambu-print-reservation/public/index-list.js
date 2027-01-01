// 列表域：loadList/行动分区/时间轴/单据操作/队列条/放弃池/取件确认/催办/热力图
// v176 前端拆分：自 index.html 内联块迁出（纯全局作用域、加载顺序=原相对顺序，
// 函数互调语义不变；顶层 let/const 已转 var 保证跨文件可见）
async function loadList() {
  let res = null;
  try { res = await fetch('/api/reservations'); } catch { showConnBanner(true); return; }
  showConnBanner(false);
  if (res.status === 401) { ME = null; renderIdentity(); return; }
  const records = await res.json();
  window.__records = records; // 行内操作从缓存取单（避免 onclick 内联 JSON 截断）
  loadGivenUp();
  renderHeatmap(records); // v64 热力日历（近 12 周提单密度）
  // v177 三档过滤（②①批次，可叠加）：只看待审批 ∧ 只看我的 ∧ 关键字——全在前端过滤
  //（/api/reservations 数组形态本就全量返回 355+ 条，翻页难在过滤不在数据量）
  const kw = ($('listSearch')?.value || '').trim().toLowerCase();
  const shown = records.filter((r) => {
    if ($('onlyPending')?.checked && r.status !== '待审批') return false;
    if ($('onlyMine')?.checked && !(ME && r.submittedBy === ME.id)) return false;
    if (kw) {
      const hay = `${r.id} ${r.fileName || ''} ${r.applicant || ''} ${r.materialType || ''} ${r.color || ''} ${r.printer || ''} ${r.status || ''}`.toLowerCase();
      if (!hay.includes(kw)) return false;
    }
    return true;
  });
  const box = $('list');
  const anyFilter = $('onlyPending')?.checked || $('onlyMine')?.checked || !!kw;
  if (!Array.isArray(shown) || shown.length === 0) {
    box.innerHTML = `<div class="empty">${anyFilter ? '无匹配单据——试试放宽上方的过滤/搜索条件' : ($('onlyPending')?.checked ? '暂无待审批单' : '暂无预约记录')}</div>`;
    return;
  }
  const printers = window.__printers || [];
  // v67 行动分区（第一性原理：按「用户此刻要做什么」分组，不再统一时间流）：
  //   ① 需要行动（等取件 / 放弃池待恢复）——醒目置顶
  //   ② 进行中（待审批/排队/打印）——常规表格
  //   ③ 历史归档（已完成已回执/已取消/已驳回）——默认收起最近 3 条
  const rowHtml = r => {
    const mine = ME && r.submittedBy === ME.id;
    // 参数快照折叠（2026-10-08 展示优化）：默认展示前 8 项，其余「+N 项」展开
    const paramEntries = r.processParams ? Object.entries(r.processParams)
      .filter(([k, v]) => !['materialExclude', 'materialPrefer'].includes(k) && v !== '' && v !== null && !(Array.isArray(v) && !v.length)) : [];
    const pLimit = expandedParams.has(r.id) ? paramEntries.length : Math.min(8, paramEntries.length);
    const params = paramEntries.slice(0, pLimit)
      .map(([k, v]) => `${esc(PARAM_LABELS[k] || k)}=${esc(Array.isArray(v) ? v.join('|') : v)}`).join(' · ')
      + (paramEntries.length > pLimit ? ` <span class="paramToggle" onclick="toggleParam('${r.id}')">＋${paramEntries.length - pLimit} 项</span>` : '')
      + (expandedParams.has(r.id) && paramEntries.length > 8 ? ` <span class="paramToggle" onclick="toggleParam('${r.id}')">收起</span>` : '');
    const srcTag = r.processParams ? '' : (r.embeddedParams
      ? `<b>3mf 直通</b>（内嵌: ${Object.entries(r.embeddedParams.params || {}).slice(0, 6).map(([k, v]) => esc((PARAM_LABELS[k] || k) + '=' + v)).join(' · ')}${Object.keys(r.embeddedParams.params || {}).length > 6 ? ' …' : ''}${r.estMinutes ? '｜预计 ' + fmtMins(r.estMinutes) : ''}）<br>`
      : '<b>3mf 直通</b>（切片参数内嵌）<br>')
      // v97 切片器告警红标 + 喷嘴口径（建议级随单展示，审批人心里有数）
      + ((r.embeddedParams && Array.isArray(r.embeddedParams.sliceWarnings) && r.embeddedParams.sliceWarnings.length)
        ? `<span style="color:#e5484d">⚠ 切片告警×${r.embeddedParams.sliceWarnings.length}${Array.isArray(r.embeddedParams.nozzleDiameters) && r.embeddedParams.nozzleDiameters.length ? `｜喷嘴 ${esc(r.embeddedParams.nozzleDiameters.join('/'))}` : ''}</span><br>`
        : '');
    const rules = (r.appliedRules || []).map(x => esc(x.reason)).join('；');
    // 状态轨迹（E 线提案 a：默认 6 阶段垂直时间轴紧凑视图，展开看完整逐条列表——跨 15s 刷新保留）
    const histAll = (r.history || []);
    // E 线提案 d：已取消/已驳回 + history 命中拒收/失败关键词 → 展开详情时插自查向导
    const rjGuide = (expandedHist.has(r.id) && ['已取消', '已驳回'].includes(r.status)) ? renderRejectionGuide(r) : '';
    const hist = expandedHist.has(r.id)
      ? rjGuide + histAll.map(h => `${esc(fmtLocalTime(h.at))} ${esc(h.to)}${h.note ? '（' + esc(h.note) + '）' : ''}`).reverse().join('<br>')
        + `<br><span class="histToggle" onclick="toggleHist('${r.id}')">▲ 收起轨迹（回到时间轴）</span>`
      : renderTimeline(r, histAll)
        // v178 P1：截断单（historyTruncated）按钮改指详情弹层——文案如实说「更早 N 条在弹层」
        + (r.historyTruncated > 0
          ? `<span class="histToggle" onclick="openRecordDetail('${r.id}')">▸ 查看全部轨迹（近 ${histAll.length} 条 + 更早 ${r.historyTruncated - histAll.length} 条）</span>`
          : (histAll.length > 1 ? `<span class="histToggle" onclick="toggleHist('${r.id}')">▼ 展开全部 ${histAll.length} 条轨迹</span>` : ''))
    // 打印中行内实时进度（从打印机状态 join——不用等下一轮整卡刷新）
    const livePrinter = ['打印中', '暂停'].includes(r.status) ? printers.find(p => p.name === r.printer) : null;
    const liveProg = livePrinter && livePrinter.progress
      ? `<div class="pbar"><div style="width:${Math.min(100, livePrinter.progress)}%"></div></div><span class="detail">${livePrinter.progress}%${livePrinter.remainingMinutes ? '，剩余 ' + livePrinter.remainingMinutes + ' 分钟' : ''}</span>` : '';
    // v169 排队单所在机实况（QL 段 queueLiveBrief）：有 assignedPrinter 且机在列表未失联才
    // 渲染；external 闸占用指路见 extGateNote——两者互补（被占文案 + 机当前实况）
    const queueLiveP = r.status === '排队中' && r.assignedPrinter
      ? queueLiveBrief(printers.find(p => p.name === r.assignedPrinter)) : null;
    const queueLive = queueLiveP
      ? `<br><span class="detail">📍 ${esc(queueLiveP.brief)}</span>`
        + (queueLiveP.fault ? `<br><span class="detail" style="color:var(--bad)">⚠️ 所在机报错：${esc(queueLiveP.fault)}</span>` : '')
      : '';
    // v163 P1-3：排队单被 external 闸（机端直打占用）挡住——此前裸「排队中」不可达也
    // 不可解释，用户会去找一张不存在的单来确认。持闸机可从机队实况 join（rid 前缀
    // external- = 机端直打件），给真实出路文案：等系统视觉确认板空后自动放行。
    const extGate = r.status === '排队中' && r.assignedPrinter
      ? printers.find(p => p.name === r.assignedPrinter && p.receiptHold
          && String(p.receiptHold.recordId || '').startsWith('external-'))
      : null;
    const extGateNote = extGate
      ? `<br><span class="detail" style="color:var(--warn)">⏳ ${esc(extGate.name)} 被机端直打占用，等系统视觉确认板空后自动放行（无需任何操作；若板面判定异常会升级通知管理员处理）</span>`
      : '';
    // E-1 催办按钮（v163 E-c 半截工程收口，端点已上线）：本人排队单 + 已指定机 + 目标机
    // 持真单号取件闸（external-/manual- 闸无取件人语义，不渲染——external 已有指路文案）
    // → 可向上一单取件人发催办（后端每单每日 1 次节流，超限 400 兜底）。
    const nudgeGate = r.status === '排队中' && mine && r.assignedPrinter
      ? printers.find(p => p.name === r.assignedPrinter && p.receiptHold
          && (() => { const rid = String(p.receiptHold.recordId || ''); return rid && !rid.startsWith('external-') && !rid.startsWith('manual-'); })())
      : null;
    const nudgedToday = NUDGED_TODAY.has(r.id); // 内存态：今日已催（刷新后由后端 400 文案兜底）
    const nudgeBtn = nudgeGate
      ? (nudgedToday
        ? `<button class="mini" disabled title="每单每天只能催一次">📣 今天已催过</button>`
        : `<button class="mini" data-nudge onclick="nudgeHolder('${r.id}')" title="向上一单取件人发飞书催办（每单每天一次）">📣 催一下</button>`)
      : '';
    // 审批操作已迁至独立审批台 /approve.html（2026-10-18 曼波令：本列表只给用户看状态，
    // reviewer/admin 在审批台完成通过/驳回与分发决策）
    const cancelBtn = !['已完成', '已取消', '已驳回'].includes(r.status) && (mine || isReviewer())
      ? `<button class="mini" onclick="cancelReservation('${r.id}')">取消</button>` : '';
    // 复刻：源文件仍在保留期的终态单一键带参重提（2026-10-18 放宽到已取消——
    // 分发异常被取消后可免重传一键重开；服务端 reprint 本就不限状态，只查文件保留期）
    const reprintBtn = ['已完成', '已取消'].includes(r.status)
      ? `<button class="mini" onclick="reprint('${r.id}')">复刻</button>` : '';
    // 取件回执（2026-10-28 曼波令「打完要回执才行」；v99 放宽「所有人可确认」）：已完成单
    // 确认已取走——清该机回执闸队列继续；任何登录用户可点（实验室公共空间互相搭把手）
    // v163 P2-6 两段化：receipt 已落 ≠ 已放行——后端确认后板面疑似有件/灰区时闸保持
    // （视觉核对中），此时不渲染「确认取件」按钮、不撒花，显示中间态徽标等自动放行；
    // 本机持的是 external- 闸（机端直打占用）时本单按钮根本走不通——给真实出路文案。
    const receiptDone = r.status === '已完成' && r.receipt;
    const receiptVisualPending = receiptDone && RECEIPT_HOLD_IDS.has(r.id); // 已确认+闸未放=视觉核对中
    // ⚠ 按钮抑制只看 !r.receipt（v167 A 线 P1 回归修复）：后端序是「先落 receipt 再进视觉待核」，
    // 回执已落即不出按钮——中间态自然被抑制。**不得再加闸态守卫**：取件闸在打印完成时就挂上、
    // 早于回执存在，加 `!RECEIPT_HOLD_IDS.has(r.id)` 会把所有「等取件」单的确认按钮一起误杀
    // （v167d 上线后申请人页主入口按钮消失，生产实测 R20261204-004/005）。
    const receiptBtn = r.status === '已完成' && !r.receipt
      ? `<button class="mini" data-receipt onclick="ackReceipt('${r.id}')">确认取件</button>` : '';
    const receiptTag = r.status === '已完成'
      ? (receiptVisualPending
        // 中间态（v163 两段化）：确认已受理但系统复查板面——不放行不庆祝
        ? `<br><span class="detail" style="color:var(--warn)">📦 已确认 · 视觉核对中（板面疑似有件，系统复查后自动放行，最快约 30 分钟）</span>`
        : (receiptDone
          ? `<br><span class="detail">📦 已回执（${esc(r.receipt.by)}）</span>`
          // v177 取件码页内展示（②②批次）：码只对本人/reviewer 透出（后端 withPickupCodes
          // 口径），DM 之外的第二通道——飞书回复 /print-pickup <码> 等效页面确认
          : `<br><span class="detail" style="color:var(--warn)">📦 等取件${r.pickupCode ? ` · 取件码 <b>${esc(r.pickupCode)}</b>（飞书回复 /print-pickup ${esc(r.pickupCode)} 可直接回执）` : ''}</span>`))
      : '';
    // 放弃池显形（2026-10-29）：重试耗尽的单状态仍写「排队中」（人工恢复白名单需要），
    // 列表里看不出它其实已不在队列——R20261029-002 实案曼波误以为在排队等位。
    // 命中 givenUp 即标红提示 + 给出恢复入口
    const deadTag = GIVEN_UP_IDS.has(r.id)
      ? `<br><span class="detail" style="color:var(--bad)">⚠️ 分发失败·放弃池待恢复</span>`
      : '';
    // 改派（2026-10-27 曼波令）：排队中滞留的模型直投单（STEP/STL，分发时刻才切片）
    // 物理上可在同品牌空闲机间改派——reviewer 一键入口；3mf 直通件机型锁定不显示
    const reassignBtn = r.status === '排队中' && isReviewer() && /\.(step|stp|stl|obj)$/i.test(r.fileName || '')
      ? `<button class="mini" onclick="recoverGivenUp('${r.id}')" title="指定打印机立即分发（同品牌机）">改派</button>` : '';
    // v170p（曼波令「加一个新的状态叫识别中」）：排队单末条轨迹含「视觉模块工作中」=
    // 摄像头正在确认板面——状态徽标显示「识别中」而非「排队中」（视觉判定是独立阶段，
    // 用户一眼区分「在等机」与「在识别」；底层数据仍是排队中，纯展示层派生）
    const visuallyChecking = r.status === '排队中'
      && (r.history || []).slice(-1).some((h) => (h.note || '').includes('视觉模块工作中'));
    const statusLabel = visuallyChecking ? '识别中' : r.status;
    return `<tr>
      <td data-label="单号"><b class="recLink" title="查看详情（可分享链接 ?id=${esc(r.id)}）" onclick="openRecordDetail('${r.id}')">${esc(r.id)}</b><br><span class="detail">${esc(fmtLocalTime(r.createdAt, true))}</span></td>
      <td data-label="状态"><span class="badge s-${esc(r.status)}${visuallyChecking ? ' s-识别中' : ''}">${esc(statusLabel)}</span>${r.printer ? '<br><span class="detail">' + esc(r.printer) + '</span>' : ''}${receiptTag}${extGateNote}${deadTag}${liveProg}${queueLive}</td>
      <td data-label="发起人">${esc(r.applicant || '?')}${mine ? '<br><span class="detail">(我)</span>' : ''}<br><span class="detail">${esc(r.fileName || '')}</span></td>
      <td data-label="需求">${esc(r.materialType || '?')}${r.color ? '×' + esc(r.color) : ''}${r.isUrgent ? ' ⚡' : ''}${r.quantity > 1 ? ' ×' + r.quantity + '件' : ''}</td>
      <td data-label="参数与轨迹" class="detail">${srcTag}${params ? '<b>参数</b> ' + params + '<br>' : ''}${rules ? '<b>依据</b> ' + rules + '<br>' : ''}${hist}</td>
      <td data-label="操作">${cancelBtn}${reprintBtn}${reassignBtn}${receiptBtn}${nudgeBtn}</td>
    </tr>`;
  };
  const tableHtml = list => `<table>
    <thead><tr><th>单号</th><th>状态</th><th>发起人/文件</th><th>需求</th><th>参数与轨迹</th><th>操作</th></tr></thead>
    <tbody>${list.map(rowHtml).join('')}</tbody></table>`;
  // 分组（时间新→旧遍历，组内保持时序）
  const action = [], active = [], history = [];
  for (const r of shown.slice().reverse()) {
    const needsMe = (r.status === '已完成' && !r.receipt) || GIVEN_UP_IDS.has(r.id);
    (needsMe ? action : (['待审批', '已通过', '排队中', '打印中'].includes(r.status) ? active : history)).push(r); // v240：补「已通过」——已批未入队单此前被折叠进历史归档（UI 工位 P1）
  }
  const parts = [];
  if (action.length) {
    parts.push(`<div class="actZone"><div class="zoneHead">🔔 需要你行动<span class="detail">——取件确认 / 恢复待处理单</span></div>${tableHtml(action)}</div>`);
  }
  parts.push(active.length ? tableHtml(active) : `<div class="empty">没有进行中的单据</div>`);
  if (history.length) {
    const open = __histZoneOpen;
    const shownHist = open ? history : history.slice(0, 3);
    parts.push(`<div class="histZone"><div class="zoneHead">历史归档（${history.length}）<button class="mini ghost" onclick="toggleHistZone()" data-no-loading>${open ? '▲ 收起' : `▼ 展开全部`}</button></div>${tableHtml(shownHist)}</div>`);
  }
  box.innerHTML = parts.join('');
}

// 分区折叠状态（跨 15s 自动刷新保留；会话内有效）
var __histZoneOpen = false;
function toggleHistZone() { __histZoneOpen = !__histZoneOpen; loadList(); }

// 折叠状态（跨 15s 自动刷新保留；会话内有效）
var expandedHist = new Set();
var expandedParams = new Set();
// v178 P1 修复（审查工位B P1-2「假展开」）：列表 DTO 的 history 被服务端 slimReservation
// 截到最近 2 条（historyTruncated=截前总长，此前前端零消费）——展开「全部 N 条」看到的
// 还是那 2 条。截断单改走详情弹层（:id 端点全量轨迹，v177 数据链路现成）
function toggleHist(id) {
  if (!expandedHist.has(id)) {
    const r = (window.__records || []).find((x) => x.id === id);
    if (r && r.historyTruncated > 0) { openRecordDetail(id); return; }
    expandedHist.add(id);
  } else {
    expandedHist.delete(id);
  }
  loadList();
}
function toggleParam(id) { expandedParams.has(id) ? expandedParams.delete(id) : expandedParams.add(id); loadList(); }

/* ================= 单据时间轴（E 线提案 a·关键词档） =================
 * 按 history 条目归入 6 个阶段节点（组内取最新一条 + 条数徽标），
 * 组外杂项进「其他」节点；单据当前状态高亮对应节点。纯前端分组，零后端改动。
 * 归组两级（v168 E 线 P1）：① type 优先——F1 后端给 history 条目落受控 type 时
 *   按 STAGE_BY_TYPE 精确归组（旧数据无 type 落回正则）；② 正则兜底按 note/to 关键词。
 * 正则关键词来自实际写入源（reservationStore / dispatcher / reservation）：
 *   提交=「提交预约」｜审批=「审批人/意见」｜排队=「已进入打印队列/分发失败回滚/重排」
 *   视觉=「👁 视觉」｜打印=「开始打印 →」｜完成=「巡检补完成/取件回执」
 * 归组优先级坑（E 线 P1 实锤）：视觉文案「👁 视觉模块工作中：…确认通过后自动开打」
 *   含「确认通过」——review 正则（/通过|驳回|审批/）先判会把它错归「审批」节点；
 *   visual 必须排在 review 之前（速赢），type 档天然免疫此类文案撞车（根治） */
var TL_STAGES = [
  { key: 'submit',  name: '提交',     re: /提交/ },
  { key: 'review',  name: '审批',     re: /通过|驳回|审批/ },
  { key: 'queue',   name: '排队',     re: /排队|入队|等待/ },
  { key: 'visual',  name: '视觉确认', re: /👁|视觉/ },
  { key: 'print',   name: '打印',     re: /开始打印|打印中/ },
  { key: 'done',    name: '完成取件', re: /完成|取件|回执/ },
];
// type → 阶段节点（受控词表按 F1 契约；未列 type 一律落「其他」不猜）
var STAGE_BY_TYPE = {
  submit: 'submit', approve: 'review', reject: 'review',
  queue: 'queue', 'queue-hold': 'queue',
  'visual-start': 'visual', 'visual-round': 'visual', 'visual-verdict': 'visual',
  'receipt-ack': 'done', 'receipt-code': 'done',
  nudge: 'queue', 'reject-material': 'review', 'early-fail': 'review',
  'storage-hold': 'queue', 'color-downgrade': 'queue', 'reprint-clone': 'submit',
};
// 单据状态 → 时间轴高亮节点（未到/已过的中间节点仍显示命中态）
var TL_STATUS_STAGE = {
  '待审批': 'review', '已驳回': 'review', '已通过': 'queue', '排队中': 'queue',
  '打印中': 'print', '暂停': 'print', '已完成': 'done', '已取消': 'queue',
};

function renderTimeline(r, histAll) {
  if (!histAll || !histAll.length) return '';
  // 归组：① 条目带受控 type → STAGE_BY_TYPE 精确归组（F1 契约档）；
  // ② 无 type 落回正则按首个命中阶段入组；全不中 → 其他。
  // 注意归组优先级 ≠ 展示顺序：视觉文案「👁 视觉模块工作中：等待板面清空」含「等待」，
  // 排队正则会抢先命中；且视觉文案「确认通过后自动开打」含「通过」会撞 review 正则——
  // visual 必须排在 queue/review 之前判（dispatcher v126/v168 实文案例证）
  const MATCH_ORDER = [TL_STAGES[0], TL_STAGES[3], TL_STAGES[1], TL_STAGES[2], TL_STAGES[4], TL_STAGES[5]];
  const groups = []; // {name, items:[]}
  const others = [];
  for (const h of histAll) {
    let key = null;
    if (h.type && Object.prototype.hasOwnProperty.call(STAGE_BY_TYPE, h.type)) key = STAGE_BY_TYPE[h.type];
    if (!key) {
      const note = String(h.note || '') + String(h.to || '');
      const st = MATCH_ORDER.find((s) => s.re.test(note));
      key = st ? st.key : null;
    }
    if (key) {
      let g = groups.find((x) => x.key === key);
      if (!g) { g = { key, name: (TL_STAGES.find((s) => s.key === key) || {}).name, items: [] }; groups.push(g); }
      g.items.push(h);
    } else others.push(h);
  }
  // 渲染顺序 = 固定阶段序（命中的组），杂项「其他」殿后
  const rows = [];
  for (const st of TL_STAGES) {
    const g = groups.find((x) => x.key === st.key);
    if (g) rows.push({ name: st.name, items: g.items });
  }
  if (others.length) rows.push({ name: '其他', items: others });
  const curKey = TL_STATUS_STAGE[r.status] || null;
  // 当前节点回退：状态对应阶段无命中组时（如「已取消」但取消事件落「其他」），
  // 高亮最后一个阶段节点，保证时间轴上始终看得到「现在在哪」
  const stageKeys = rows.filter((x) => x.name !== '其他').map((x) => TL_STAGES.find((s) => s.name === x.name)?.key);
  const effCur = stageKeys.includes(curKey) ? curKey : (curKey ? stageKeys[stageKeys.length - 1] : null);
  return `<div class="tl">` + rows.map((row) => {
    const last = row.items[row.items.length - 1];
    const isCur = row.name !== '其他' && TL_STAGES.find((s) => s.name === row.name)?.key === effCur;
    const cls = 'tl-node' + (isCur ? ' tl-cur' : ' tl-hit');
    const body = row.items.length === 1
      ? `<span class="tl-time">${esc(fmtLocalTime(last.at))}</span>${esc(last.note || last.to || '')}`
      : `<span class="tl-time">${esc(fmtLocalTime(last.at))}</span>${esc((last.note || last.to || '').slice(0, 60))}${(last.note || '').length > 60 ? '…' : ''}`;
    return `<div class="tl-row"><div class="${cls}"><span class="tl-dot"></span><div class="tl-name">${esc(row.name)}</div>${row.items.length > 1 ? `<span class="tl-badge" title="${row.items.length} 条轨迹">${row.items.length}</span>` : ''}</div><div class="tl-body">${body}</div></div>`;
  }).join('') + `</div>`;
}

/* ================= 拒收/失败自查向导（E 线提案 d·关键词档） =================
 * 已取消/已驳回单展开详情时：history 命中「拒收|不匹配|失败」→ 红色提示条 + 分步指引。
 * 材料类失败给换料三步 + [重新提交]（滚动到提交表单并预填文件名提示）；
 * 其他失败给通用三步。触发与材料判定两级（v168 E 线 type 档）：
 * ① 条目带受控 type∈{reject-material, early-fail, reject} → 精确触发；
 * ② 旧数据无 type 回退关键词（与 dispatcher v161b 拒收文案「用料…不匹配…——拒收」对齐）。
 * 材料分支判定：type=reject-material 精确命中，旧数据回退「材料|CF|耗材」关键词。 */
function renderRejectionGuide(r) {
  if (!['已取消', '已驳回'].includes(r.status)) return ''; // 终态守卫：进行中单的「分发失败回滚」不触发向导
  const TRIG_TYPES = new Set(['reject-material', 'early-fail', 'reject']);
  const trigTyped = (r.history || []).some((h) => h.type && TRIG_TYPES.has(h.type));
  const notes = (r.history || []).map((h) => String(h.note || '')).join('；');
  if (!trigTyped && !/拒收|不匹配|失败/.test(notes)) return '';
  // 材料分支两级：① type=reject-material 精确；② 旧数据关键词兜底
  const isMaterial = (r.history || []).some((h) => h.type === 'reject-material') || /材料|CF|耗材/.test(notes);
  const steps = isMaterial
    ? '<span class="rjStep">① 确认机端装料（提交页有实时料位显示）② 如需换材料回切片软件重切 ③ 重新提交（提交口会自动初审）</span>'
      + `<button class="mini" onclick="reprefill('${esc(r.id)}')">重新提交</button>`
    : '<span class="rjStep">① 查看轨迹里的失败原因 ② 修正后重新提交 ③ 反复失败联系管理员</span>';
  return `<div class="rjGuide"><div class="rjHead">⚠️ 该单因${isMaterial ? '材料' : '执行'}问题被拒收/失败——自查向导</div>${steps}</div>`;
}

/** 向导 [重新提交]：滚动到提交表单并预填提示（源文件不出终端态机，重传需用户自选） */
function reprefill(id) {
  const r = (window.__records || []).find((x) => x.id === id);
  const card = $('submitCard') || document.querySelector('.submit-card');
  if (!card) return;
  card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  if (r && r.fileName) {
    const file = $('file');
    if (file) file.focus({ preventScroll: true });
    const hint = $('submitHint');
    if (hint) { hint.textContent = `📎 请重选原文件 ${r.fileName}（如需换材料，先回切片软件重切再提交）`; }
  }
}

/* ================= 注册邀请码地雷拆除（A 线 P0-1） =================
 * 后端 REGISTER_INVITE_CODE 开启时注册报「注册邀请码错误（请向管理员获取）」，
 * 但注册表单没有邀请码框（前端地雷）。方案：注册失败且错误信息含「邀请码」时
 * 动态插入邀请码输入框，重试带 inviteCode 字段——后端未开启时零影响、开启时自动适配。 */
function ensureInviteBox() {
  if ($('authInvite')) return; // 已插入（换回登录页再切注册也复用同一个框）
  const row = $('authPassword')?.parentElement;
  if (!row) return;
  const cell = document.createElement('div');
  cell.id = 'authInviteCell';
  cell.style.flex = '1'; // 注册行内与姓名框同宽（flex 布局）
  cell.innerHTML = '<label>注册邀请码（找管理员获取）</label><input type="text" id="authInvite" placeholder="REGISTER_INVITE_CODE 开启时必填">';
  row.parentElement.insertBefore(cell, row); // 插在密码框前
}

// 审批操作/通过并分发对话框已迁至独立审批台 public/approve.html（2026-10-18 曼波令）

/**
 * v186-B 单据动作确认（状态机弹窗）：SMUI 在位返回 Promise<boolean>（用户裁决）；
 * SMUI 缺席返回 null——调用方回退原生 confirm 或按原行为放行（失败安全铁律：
 * 提示件加载失败绝不能挡正常业务）。reservation 从 window.__records 缓存取
 * （loadList 每轮填充，含 status/printer 判定字段），取不到退化为 { id }。
 */
async function smuiConfirmReservation(action, id) {
  if (typeof SMUI === 'undefined' || !SMUI.confirmReservation) return null;
  const rec = (window.__records || []).find((r) => r.id === id);
  return await SMUI.confirmReservation({ action, reservation: rec || { id: id } });
}

async function cancelReservation(id) {
  // v186-B：取消接状态机弹窗（打印中取消=停机+作废的 warn 预告）；SMUI 缺席回退原生 confirm
  const go = await smuiConfirmReservation('cancel', id);
  if (go === false) return;
  if (go === null && !confirm(`确认取消 ${id}？取消不可恢复（耗材作废）；打印中的单会同步停机。`)) return;
  const res = await fetch(`/api/reservations/${id}/cancel`, { method: 'POST' });
  const data = await res.json();
  if (!res.ok) return toast('❌ ' + data.error);
  toast(`✅ ${id} 已取消`);
  loadList();
}

/** 分钟 → 「Xh Ym」（ETA 展示） */
// v106 时区修复（曼波令「时间完全对不上」）：fmtLocalTime 已抽至 /common.js（v121 P3）

function fmtMins(mins) {
  const m = Number(mins);
  if (!Number.isFinite(m) || m <= 0) return '';
  return m >= 60 ? `${Math.floor(m / 60)}h${m % 60 ? (m % 60) + 'm' : ''}` : `${m}m`;
}

/** 复刻：已完成单一键带参重提（服务端复制源文件，免重传；新单走完整审批流） */
async function reprint(id) {
  if (!confirm(`复刻 ${id}？将以你的名义生成新预约单（带原勾选与参数，重新审批）`)) return;
  const res = await fetch(`/api/reservations/${id}/reprint`, { method: 'POST' });
  const data = await res.json();
  if (!res.ok) return toast('❌ ' + data.error);
  toast(`✅ 已复刻为新单 ${data.id}，等待审批`);
  loadList();
}

/* ===== v169 排队单所在机实况（QL 段——test/queue-live-test.js 抽帧锚，改这里同步测试）=====
 * 曼波需求：排队者看不到自己单所在机的任何实况。排队单（有 assignedPrinter）join
 * window.__printers（loadPrinters 5s 轮询），行内给「📍 机名 显示态 进度%·剩Nmin·喷嘴
 * T°C」短实况；所在机故障给红字人话短句（前端段级码表——不复述原始码）。
 * 机不在列表或失联（stateStale）→ 返回 null 不渲染（过期数据误导排队者，保持现状文案）；
 * 无 assignedPrinter（等自动匹配）→ 调用处不渲染。
 * 故障活跃口径与 chatService /print-status 同源：仅活动打印（打印中/暂停/准备中）或
 * 故障有在打痕迹时报 + HMS 24h 时效——空闲机残留码不报（v62 二次修口径：固件在
 * 取消/失败后不清 print_error，静止机挂着旧码属正常残留，不吓人）。 */
var QL_HMS_HEX = {
  // v183（曼波 2026-12-15 纠正「哪是断料啊，是炒面后手动停机」）：0002-000X 是「级别-ID」
  // 半截尾巴——同尾对应完全不同故障（0700-2000 AMS 断料 / 0300-0900 挤出电机过载=炒面
  // 卡料 / 0300-0D00 热床定位异常），半截码不给定论，引导看屏。后端 errorCodes.js 同口径。
  '0002-0001': '耗材/挤出异常（断料或炒面卡料——半截码无法区分，以现场为准）',
  '0002-0002': '耗材/挤出异常（断料或炒面卡料——半截码无法区分，以现场为准）',
  '0002-0006': '耗材/挤出异常（断料或料盘空——半截码无法区分，以现场为准）',
  '0200-0001': '耗材用尽（AMS 断料）', '0200-0006': '耗材用尽（料盘空）',
  '0300-8015': '断料（料已耗尽）', '0300-8016': '喷嘴堵料', '0300-4006': '喷嘴堵塞',
  '0300-8008': '喷嘴温度异常', '0300-8009': '热床温度异常',
  '0300-800F': '仓门/顶盖被打开，打印自动暂停', '0300-8001': '有人手动暂停了打印',
  '0300-8002': '首层检测发现缺陷', '0300-8003': 'AI 检测到拉丝缺陷',
  '0300-800D': '模型跌落/挤出异常', '0300-8014': '喷嘴被料粘住或热板没装好',
  '0300-8017': '热床有异物', '0300-8005': '挤出机前盖脱落',
  '07FF-8011': 'AMS 断料', '07FF-8010': 'AMS 料盘卡死（缠料）', '07FF-8004': '料回抽失败（卡料）',
  '07FF-8007': '挤出失败（挤出机堵或料卡）',
  '0500-4038': '切片口径与机器不符', '0500-400C': '没插 SD 卡',
};
// v183 全码表（attr 高 32 位=模块+部件，code=级别+ID；后端 errorCodes.js FULL_HMS 同源）
var QL_HMS_FULL = {
  '0C00-0100-0001-0004': '工具头 LiDAR/摄像头镜头脏（油烟附着，影响 AI 检测）',
  '0700-2000-0002-0001': 'AMS 1 槽 1 耗材用尽', '0700-2100-0002-0001': 'AMS 1 槽 2 耗材用尽',
  '0700-2200-0002-0001': 'AMS 1 槽 3 耗材用尽', '0700-2300-0002-0001': 'AMS 1 槽 4 耗材用尽',
  '07FE-2000-0002-0001': '外挂料盘耗材用尽/未检测到（左/右挤出机）',
  '07FE-2000-0002-0002': '外挂料盘耗材用尽/未检测到（左挤出机）',
  '07FF-2000-0002-0002': '外挂料盘耗材用尽/未检测到（右挤出机）',
  '0300-0900-0002-0001': '挤出电机过载（堵头或耗材卡在工具头——炒面/翘边剐蹭/卡料，非耗材耗尽）',
  '0300-0D00-0002-0001': '热床定位异常（板面凸起/喷嘴脏）',
};
// 段级人话兜底（未收录码不复述原始码——按模块段给方向 + 引导看屏）
var QL_HMS_SEG = [
  [/^0002|^0200/, '耗材/挤出异常族（断料或炒面卡料，看屏定夺）'],
  [/^03/, '运动控制/机箱类故障'],
  [/^05/, '文件/口径/存储类故障'],
  [/^07|^12/, 'AMS 供料类故障'],
  [/^0C/, 'AI 摄像头检测告警'],
];
// print_error 十进制位图段级（src/services/errorCodes.js SEG_FALLBACK 同源精简，不甩码）
var QL_PE_SEG = [
  [(v) => (v & 0xffff0000) === 0x03000000, '运动控制/人因类报错'],
  [(v) => (v & 0xffff0000) === 0x05000000, '文件/口径/存储类报错'],
  [(v) => (v & 0xffff0000) === 0x07000000 || (v & 0xffff0000) === 0x12000000, 'AMS 供料类报错'],
  [(v) => (v & 0xffff0000) === 0x0c000000, 'AI 摄像头检测类报错'],
];
var qlHex4 = (n) => (Number(n) || 0).toString(16).padStart(4, '0').slice(-4);
/** HMS 双字段（attr/code）→「段-码」hex 键人话；单字段十进制（v155i 实案 131073=0x00020001）
 *  拆高低 16 位再查；未收录走段级/通用兜底（不复述原始码） */
function qlHmsText(attr, code) {
  const a = Number(attr) || 0, c = Number(code) || 0;
  if (!a && !c) return '';
  // v183 全码优先：attr 真含模块号（高 16 位非 0）才拼四段——半截码形态不走此径
  if ((a >>> 16) !== 0) {
    const full = QL_HMS_FULL[[qlHex4((a >>> 16) & 0xffff), qlHex4(a & 0xffff), qlHex4((c >>> 16) & 0xffff), qlHex4(c & 0xffff)].join('-').toUpperCase()];
    if (full) return full;
  }
  const direct = QL_HMS_HEX[`${qlHex4(a)}-${qlHex4(c)}`];
  if (direct) return direct;
  const dec = c || a;
  const split = QL_HMS_HEX[`${qlHex4((dec >>> 16) & 0xffff)}-${qlHex4(dec & 0xffff)}`];
  if (split) return split;
  const cand = [qlHex4(a), qlHex4(c), qlHex4((a >>> 16) & 0xffff), qlHex4((c >>> 16) & 0xffff)];
  const seg = QL_HMS_SEG.find(([re]) => cand.some((k) => re.test(k)));
  return seg ? seg[1] + '（详看机器屏幕）' : '机端报错（详看机器屏幕）';
}
/** print_error 位图 → 人话；未收录走段级/通用兜底（不复述原始码） */
function qlPrintErrorText(v) {
  const n = Number(v) || 0;
  if (n <= 0) return '';
  const seg = QL_PE_SEG.find(([test]) => test(n));
  return (seg ? seg[1] : '机端报错') + '（详看机器屏幕）';
}
/** 排队单所在机实况摘要：{ brief, fault } 或 null（机不在列表 / stateStale 失联不渲染） */
function queueLiveBrief(p) {
  if (!p || p.stateStale) return null;
  const seg = [];
  const st = p.displayStatus || p.status;
  if (['打印中', '暂停'].includes(st)) {
    seg.push(`${Math.round(Number(p.progress) || 0)}%`);
    const rm = Number(p.remainingMinutes) || 0;
    if (rm > 0) seg.push(`剩 ${rm}min`);
  }
  const nz = Number(p.nozzleTemp); // 喷嘴 ≥45°C（预热/在打）才显示，室温不凑噪音
  if (Number.isFinite(nz) && nz >= 45) seg.push(`喷嘴 ${Math.round(nz)}°C`);
  let fault = '';
  const active = ['打印中', '暂停', '准备中'].includes(p.status)
    || (p.status === '故障' && (p.activeTask || Number(p.progress) > 0));
  if (active) {
    const tail = Array.isArray(p.hms) && p.hms.length ? p.hms[p.hms.length - 1] : null;
    if (tail) {
      const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(String(tail.ts_unix || tail.ts || ''));
      const fresh = !m || Date.now() - new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() < 24 * 3600 * 1000;
      if (fresh) fault = qlHmsText(tail.attr, tail.code);
    }
    if (!fault && Number(p.printError) > 0) fault = qlPrintErrorText(p.printError);
  }
  return { brief: `${p.name} ${st}${seg.length ? ' ' + seg.join('·') : ''}`, fault };
}
/* ===== /QL 段 ===== */

/** 队列 ETA 条（2026-10-08）：队列按 3mf 内嵌预估求和，在打按打印机实时剩余求和；
 *  附队列前几单明细（单号/文件/加急/剩余件数），不只给一个总时长 */
function renderQueueBar(queue, printing) {
  const bar = $('queueBar');
  queue = queue || [];
  printing = printing || [];
  // v156 泳道时间带（曼波令「不同机子打印应该并行」）：在打段带 lane=机名 + now；
  // 排队单按 assignedPrinter 归到对应机道后面顺排，无指定机的进「待分配机」道
  const segs = [];
  const laneNames = new Set();
  for (const p of printing) {
    const mins = Number(p.remainingMinutes) > 0 ? Number(p.remainingMinutes) : (Number(p.estMinutes) > 0 ? Number(p.estMinutes) : 30);
    const lane = p.printer || '未知机';
    laneNames.add(lane);
    segs.push({
      lane, now: true,
      shortName: `${p.applicationNo || ''} ${p.fileName || p.subtaskName || ''}`.trim(),
      name: `在打 ${lane} ${p.applicationNo || ''} ${p.fileName || p.subtaskName || ''}`,
      minutes: mins, estimate: !(Number(p.remainingMinutes) > 0), urgent: false,
      progress: Number(p.progress) || 0,
    });
  }
  for (const t of queue) {
    const lane = t.assignedPrinter || '待分配机';
    if (lane !== '待分配机') laneNames.add(lane);
    // v169 排队段实况：悬停 tooltip 补所在机当前实况（QL 段）——机失联/不在列表无实况段，
    // tooltip 保持原样；实况与行内「📍」段同源（queueLiveBrief 单点拼装）
    const qLive = lane !== '待分配机'
      ? queueLiveBrief((window.__printers || []).find(p => p.name === t.assignedPrinter)) : null;
    segs.push({
      lane,
      shortName: `#${(t.applicationNo || t.recordId || '').slice(-3)} ${t.isUrgent ? '⚡' : ''}`.trim(),
      name: `#${t.applicationNo || t.recordId} ${t.fileName || ''}${Number(t.remaining) > 0 ? `（还剩 ${t.remaining} 件）` : ''}${lane !== '待分配机' ? ` → ${lane}` : ''}${qLive ? `｜📍 ${qLive.brief}${qLive.fault ? `｜⚠️ ${qLive.fault}` : ''}` : ''}`,
      minutes: Number(t.estMinutes) > 0 ? Number(t.estMinutes) : 45, estimate: !(Number(t.estMinutes) > 0), urgent: !!t.isUrgent,
    });
  }
  const tlHtml = segs.length ? `<div class="viz-card viz-grid" style="margin:8px 0"><h4>Queue Timeline · 队列时间带</h4>${Viz.timeline(segs)}</div>` : '';
  const lines = queue.slice(0, 4).map(t =>
    `<b>#${esc(t.applicationNo || t.recordId || '')}</b> ${esc(t.fileName || '')}${t.isUrgent ? ' ⚡' : ''}${Number(t.remaining) > 0 ? `（还剩 ${t.remaining} 件）` : ''}`);
  const lineHtml = lines.length
    ? `<div class="queueLine">📋 ${lines.join('　·　')}${queue.length > 4 ? `　…共 ${queue.length} 单` : ''}</div>`
    : '';
  bar.innerHTML = tlHtml + lineHtml;
}

/** 队列条（全员可见）+ 重试耗尽黄条（reviewer+）：
 *  队列/ETA 对所有人渲染（loadList 每 15s 调）；黄条仅审批人，一键指定打印机恢复（下拉选机） */
async function loadGivenUp() {
  if (!$('queueBar') && !isReviewer()) return;
  // v178 P1（审查工位B P1-4）：原裸奔+失败不清 Set——拉取失败时 GIVEN_UP_IDS/
  // RECEIPT_HOLD_IDS 残留，「放弃池/视觉核对中」死标继续挂着误导；失败清空两 Set+banner
  let res = null, data = null;
  try {
    res = await fetch('/api/dispatch/queue');
    if (!res.ok) throw new Error('queue ' + res.status);
    data = await res.json();
  } catch {
    GIVEN_UP_IDS = new Set();
    RECEIPT_HOLD_IDS = new Set();
    $('givenUpBar').innerHTML = '';
    showConnBanner(true);
    return;
  }
  showConnBanner(false);
  renderQueueBar(data.queue, data.printing); // 队列明细+ETA 条（全员）
  // v160 F7（E 线 P0 实案：GIVEN_UP_IDS 填充被 isReviewer 分支提前 return 跳过——member
  // 永远看不到自己单上的「分发失败·放弃池」死因标红，看就是「排队中但永远不动」）：
  // 填充移到 reviewer 分支之前（数据后端本就全员返回），黄条按钮仍 reviewer 专属。
  GIVEN_UP_IDS = new Set((data.givenUp || []).map((g) => g.recordId));
  // v163 P2-6：取件闸 rid 集合——external-/manual- 闸无对应单据语义，不进集合（视觉
  // 核对中间态只对「真单号持闸」生效；external 闸的指路见行内 receiptTag 分支）
  RECEIPT_HOLD_IDS = new Set((data.receiptHold || [])
    .map((h) => h.recordId)
    .filter((rid) => rid && !String(rid).startsWith('external-') && !String(rid).startsWith('manual-')));
  if (!isReviewer()) { $('givenUpBar').innerHTML = ''; return; }
  const given = data.givenUp || [];
  if (!given.length) { $('givenUpBar').innerHTML = ''; return; }
  $('givenUpBar').innerHTML = `<div class="warnbar">⚠️ <b>${given.length}</b> 单自动重试耗尽待人工恢复：` +
    given.map(g => `#${esc(g.recordId)} ${esc(g.fileName || '')}（${g.error ? '原因：' + esc(g.error) + '；' : ''}<button class="mini" onclick="recoverGivenUp('${g.recordId}')">指定打印机恢复</button><button class="mini" onclick="dismissGivenUp('${g.recordId}')" title="不要了：移出放弃池，预约单落「已取消」">丢弃</button>`).join('　') + `</div>`;
}

/** 取件回执（2026-10-28 曼波令）：确认已取走打完的件——清该机回执闸，队列下一件才开打
 *  v163 P2-6 两段化：visualPending=true = 确认已受理但板面疑似有件/灰区，转视觉核对
 *  （闸尚未放行）——不撒花不报成功，如实报中间态；防连点（确认请求期间按钮置灰） */
async function ackReceipt(recordId) {
  // v186-B：确认取件接状态机弹窗（原本无 confirm 直接发——SMUI 在位时先弹「触发视觉核对/
  // 放行下一单」知会，block 级（还在打印中）直接拦下）；缺席回退原行为直接放行
  const go = await smuiConfirmReservation('receipt', recordId);
  if (go === false) return;
  const btn = document.querySelector(`button[data-receipt][onclick*="'${recordId}'"]`);
  if (btn) { btn.disabled = true; btn.textContent = '确认中…'; }
  try {
    const res = await fetch(`/api/reservations/${encodeURIComponent(recordId)}/receipt`, { method: 'POST' }).catch(() => null);
    const data = res ? await res.json().catch(() => ({})) : {};
    if (res && res.ok) {
      if (data.visualPending) {
        // 中间态：闸保持等视觉复查——如实说，不撒花
        toast(`📦 已确认 #${recordId} · 视觉核对中（板面疑似有件，复查通过后自动放行）`);
      } else {
        toast(`📦 已回执 #${recordId}${data.queueResumed ? '，队列继续' : ''}`);
        Viz.confetti(document.body); // v64：取件确认的小仪式感（克制版纸屑）——仅真实放行
      }
    } else toast('❌ ' + (data.error || '回执失败'));
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '确认取件'; }
  }
  loadList();
}

/** 催办（E-1，v163 E-c 收口）：向上一单取件人发 DM——后端节流每单每日 1 次；
 *  成功后按钮置灰「今天已催过」（内存态，刷新后由后端 400 文案兜底）；防连点
 *  v178 P0 修复：res/data 原 try 块内 const——finally 引用它们 100% 抛 ReferenceError
 *  （v163 上线以来每次点击必炸，被 5s 全表重绘掩盖；标签页隐藏时轮询停=按钮永久卡死） */
var NUDGED_TODAY = new Set(); // recordId → 今日已催（会话内有效）
async function nudgeHolder(recordId) {
  const btn = document.querySelector(`button[data-nudge][onclick*="'${recordId}'"]`);
  if (btn) { btn.disabled = true; btn.textContent = '催办中…'; }
  let res = null, data = {};
  try {
    res = await fetch(`/api/dispatch/queue/${encodeURIComponent(recordId)}/nudge`, { method: 'POST' }).catch(() => null);
    data = res ? await res.json().catch(() => ({})) : {};
    if (res && res.ok) {
      NUDGED_TODAY.add(recordId);
      toast(`📣 已催办上一单取件人${data.nudged ? `（${data.nudged}）` : ''}——请耐心等待取件`);
    } else {
      toast('❌ ' + (data.error || '催办失败'));
    }
  } finally {
    // 400 节流文案里含「催办过了」→ 维持置灰态（与后端每日一次口径一致），否则复原按钮
    const throttled = res && res.ok === false && /催办过了|每天最多一次/.test(String(data.error || ''));
    if (btn) {
      if (res && res.ok) { btn.textContent = '📣 今天已催过'; btn.title = '每单每天只能催一次'; }
      else if (throttled) { NUDGED_TODAY.add(recordId); btn.textContent = '📣 今天已催过'; btn.title = '每单每天只能催一次'; }
      else { btn.disabled = false; btn.textContent = '📣 催一下'; }
    }
  }
}

/** 近 12 周提单热力日历（v64）：数据来自预约记录 createdAt，纯前端聚合 */
/** 工作室概览（v64，v66 按曼波「使用强度节奏」返工）：低频回顾信息默认折叠成一行
 *  数字摘要，热力图点开才渲染——高价值回顾数据不占首屏黄金位 */
function renderHeatmap(records) {
  const byDay = {};
  for (const r of records || []) {
    if (!r.createdAt) continue;
    const dt = new Date(r.createdAt);
    if (Number.isNaN(dt.getTime())) continue;
    // v83：本地日期键（此前截 UTC 日期——UTC+8 下 00:00-08:00 的单算进前一天，
    // 且与 viz.js 格子键错位一天）——两处口径统一为本地日历日
    const d = dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0');
    byDay[d] = (byDay[d] || 0) + 1;
  }
  window.__byDay = byDay;
  // 摘要行（常显）：12 周总量 / 本周 / 单日峰值
  const total = Object.values(byDay).reduce((s, v) => s + v, 0);
  const weekStart = new Date(); weekStart.setHours(0, 0, 0, 0);
  weekStart.setDate(weekStart.getDate() - ((weekStart.getDay() + 6) % 7));
  let week = 0, peak = 0;
  for (const [d, c] of Object.entries(byDay)) {
    if (new Date(d + 'T00:00:00') >= weekStart) week += c;
    peak = Math.max(peak, c);
  }
  const set = (id, v) => { const el = document.getElementById(id); if (el) { el.textContent = v; Viz.countUp(el, v); } };
  set('ovTotal', total);
  set('ovWeek', week);
  set('ovPeak', peak);
  // 热力图懒渲染：展开过一次后随轮询静默刷新，未展开不渲染
  if (window.__heatmapOpen) {
    const box = document.getElementById('heatmapCard');
    if (box) box.innerHTML = `<h4>Activity · 近 12 周提单热力</h4>${Viz.heatmap(byDay)}`;
  }
}

function toggleHeatmap() {
  const wrap = document.getElementById('heatmapWrap');
  const btn = document.getElementById('heatmapToggle');
  window.__heatmapOpen = !window.__heatmapOpen;
  if (window.__heatmapOpen) {
    wrap.style.display = 'block';
    btn.textContent = '▾ 收起热力图';
    renderHeatmap(window.__records || []);
  } else {
    wrap.style.display = 'none';
    btn.textContent = '▸ 活跃热力图';
  }
}

/** 放弃池人工丢弃（2026-10-24 热修50）：明确不要的单直接清理，预约单落「已取消」 */
async function dismissGivenUp(recordId) {
  if (!confirm(`丢弃 #${recordId}？\n\n预约单将落「已取消」，不再分发（想打请重新预约）。`)) return;
  const res = await fetch(`/api/dispatch/given-up/${encodeURIComponent(recordId)}/dismiss`, { method: 'POST' }).catch(() => null);
  const data = res ? await res.json().catch(() => ({})) : {};
  if (res && res.ok) toast(`已丢弃 #${recordId}`);
  else toast('❌ ' + (data.error || '丢弃失败'));
  loadGivenUp();
  loadList();
}

/** 指定打印机恢复：prompt 换下拉（2026-10-08）——拼错名字会被后端 400 打回，下拉直接消除拼错面 */
async function recoverGivenUp(recordId) {
  if (!PRINTER_NAMES.length) {
    try { const res = await fetch('/api/printers'); if (res.ok) PRINTER_NAMES = (await res.json()).map(p => p.name); } catch { /* 忽略 */ }
  }
  if (!PRINTER_NAMES.length) return toast('暂无已登记打印机');
  const dlg = document.createElement('dialog');
  dlg.addEventListener('close', () => dlg.remove());
  dlg.innerHTML = `<h3 style="font-size:14px;margin-bottom:8px">人工直发 #${esc(recordId)}</h3>
    <div class="detail" style="margin-bottom:6px">选择要分发到的打印机（放弃池恢复 / 排队单改派共用；可含需人工上传的非自动机型）：</div>
    <select id="recoverPrinterSel" style="width:100%;padding:8px">${PRINTER_NAMES.map(n => `<option>${esc(n)}</option>`).join('')}</select>
    <div class="actions" style="margin-top:10px">
      <button class="ok" onclick="doRecover('${recordId}', this.closest('dialog'))">恢复分发</button>
      <button class="mini" onclick="this.closest('dialog').close()">取消</button>
    </div>`;
  document.body.appendChild(dlg);
  dlg.showModal();
}

async function doRecover(recordId, dlg) {
  const printerName = dlg.querySelector('#recoverPrinterSel').value;
  const res = await fetch('/api/dispatch/manual', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ recordId, printerName }),
  });
  const data = await res.json();
  if (!res.ok) return toast('❌ ' + data.error);
  dlg.close();
  toast(data.manualOnly ? `📝 ${data.message}` : `✅ ${data.message}`);
  loadList();
}

/* ================= v177 ②①搜索防抖 + ②③单据详情深链（E-5 中期留档转正） ================= */

/** 搜索框防抖（250ms）：每键触发全表重绘太浪费，15s 自动刷新又要求输入保留——
 *  控件在卡头不动（loadList 只重绘 #list），value 天然跨刷新存活 */
var __listSearchTimer = null;
function onListSearchInput() {
  if (__listSearchTimer) clearTimeout(__listSearchTimer);
  __listSearchTimer = setTimeout(loadList, 250);
}

/** 单据详情弹层（E-5，v177 转正）：点单号拉 /api/reservations/:id 全量详情——
 *  列表 DTO 截 history（2 条）/切片参数（6 项），这里给全量轨迹与完整参数；
 *  深链 index.html?id=Rxxx 自动打开（单据可分享/收藏）。纯只读：操作按钮仍在列表行 */
async function openRecordDetail(id) {
  const res = await fetch(`/api/reservations/${encodeURIComponent(id)}`).catch(() => null);
  if (!res || !res.ok) {
    toast('❌ ' + (res && res.status === 404 ? '预约记录不存在' : res && res.status === 401 ? '请先登录' : '详情加载失败'));
    return;
  }
  const r = await res.json();
  const params = r.processParams ? Object.entries(r.processParams)
    .filter(([k, v]) => !['materialExclude', 'materialPrefer'].includes(k) && v !== '' && v !== null && !(Array.isArray(v) && !v.length)) : [];
  const emb = Object.entries((r.embeddedParams && r.embeddedParams.params) || {});
  const rules = (r.appliedRules || []).map((x) => esc(x.reason)).join('；');
  const hist = (r.history || []).slice().reverse()
    .map((h) => `<div>${esc(fmtLocalTime(h.at, true))} → ${esc(h.to)}${h.note ? `（${esc(h.note)}）` : ''}</div>`).join('');
  const dlg = document.createElement('dialog');
  dlg.className = 'recDlg';
  dlg.innerHTML = `
    <h3 style="font-size:15px;margin-bottom:4px">${esc(r.id)} <span class="badge s-${esc(r.status)}">${esc(r.status)}</span>${r.isUrgent ? ' ⚡' : ''}</h3>
    <div class="detail" style="margin-bottom:8px">${esc(r.applicant || '?')} 提交于 ${esc(fmtLocalTime(r.createdAt, true))}${r.printer ? ` · ${esc(r.printer)}` : ''}</div>
    <table class="detailTbl">
      <tr><td>文件</td><td>${esc(r.fileName || '')}</td></tr>
      <tr><td>需求</td><td>${esc(r.materialType || '?')}${r.color ? ' × ' + esc(r.color) : ''}${r.quantity > 1 ? ` × ${r.quantity} 件` : ''}</td></tr>
      ${r.pickupCode ? `<tr><td>取件码</td><td><b>${esc(r.pickupCode)}</b>（飞书回复 /print-pickup ${esc(r.pickupCode)} 可直接回执）</td></tr>` : ''}
      ${r.receipt ? `<tr><td>取件回执</td><td>${esc(r.receipt.by)} · ${esc(fmtLocalTime(r.receipt.at, true))}</td></tr>` : ''}
    </table>
    ${emb.length ? `<div class="detail" style="margin-top:8px"><b>内嵌切片参数</b>　${emb.map(([k, v]) => esc((PARAM_LABELS[k] || k) + '=' + v)).join(' · ')}</div>` : ''}
    ${params.length ? `<div class="detail" style="margin-top:8px"><b>工况参数</b>　${params.map(([k, v]) => esc((PARAM_LABELS[k] || k) + '=' + (Array.isArray(v) ? v.join('|') : v))).join(' · ')}</div>` : ''}
    ${rules ? `<div class="detail" style="margin-top:8px"><b>规则依据</b>　${rules}</div>` : ''}
    <div style="margin-top:10px"><b style="font-size:13px">完整轨迹（${(r.history || []).length} 条）</b>
      <div class="detail" style="margin-top:6px;line-height:1.9">${hist || '（无轨迹）'}</div></div>
    <div class="actions" style="margin-top:12px">
      ${['已完成', '已取消'].includes(r.status) ? `<button class="mini" onclick="this.closest('dialog').close();reprint('${r.id}')">复刻为新单</button>` : ''}
      <button class="mini" onclick="this.closest('dialog').close()">关闭</button>
    </div>`;
  document.body.appendChild(dlg);
  dlg.addEventListener('close', () => dlg.remove());
  dlg.showModal();
}

/** 深链入口（E-5）：/index.html?id=Rxxx——登录就绪后自动打开该单详情弹层；
 *  打开即清参（replaceState），15s 轮询重绘不会重复弹 */
function maybeOpenDeepLink() {
  let id = null;
  try { id = new URLSearchParams(location.search).get('id'); } catch { /* 无参忽略 */ }
  if (!id) return;
  try { history.replaceState(null, '', location.pathname); } catch { /* file:// 等场景忽略 */ }
  openRecordDetail(id);
}

