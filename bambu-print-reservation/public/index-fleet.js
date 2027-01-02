// 机队域：loadPrinters/printerCtl/启动序列/5s 轮询
// v176 前端拆分：自 index.html 内联块迁出（纯全局作用域、加载顺序=原相对顺序，
// 函数互调语义不变；顶层 let/const 已转 var 保证跨文件可见）
async function loadPrinters() {
  if (!ME) return;
  // v178 P1（审查工位B P1-3）：原裸奔——网络断每 5s 一个 unhandled rejection（只进
  // __errs 不上 UI），机队卡静默停摆零提示（v160 F9b 只给 loadList 接了 connBanner）
  let res = null, printers = null;
  try {
    res = await fetch('/api/printers');
    if (res.status === 401) return;
    printers = await res.json();
  } catch { showConnBanner(true); return; }
  showConnBanner(false);
  window.__printers = printers; // 列表行内实时进度 join 用
  PRINTER_NAMES = printers.map(p => p.name); // 指定打印机 datalist + givenUp 恢复下拉共用
  refreshPrinterDatalist();
  if (SLICED_PROBE) renderColorSwatches(); // v97 机端料位刷新 → 色板随实况重渲染
  renderSpecialTraySelect(); // v124 机队刷新 → 特种槽选器随实况重渲染（保留当前选择）
  const box = $('printerList');
  if (!Array.isArray(printers) || !printers.length) { box.innerHTML = '<div class="empty">暂无登记的打印机（.env PRINTER_HOSTS）</div>'; return; }
  const ST = { '空闲': 'var(--ok)', '打印中': '#d95f2b', '暂停': '#d9b32b', '已完成': 'var(--ok)', '等取件': 'var(--warn)', '故障': 'var(--bad)', '未连接': '#98a4b0', '准备中': 'var(--warn)', '切片中': 'var(--warn)', '离线': '#98a4b0' };
  box.innerHTML = `<div class="printer-grid">` + printers.map(p => {
    // 失联标注（2026-10-08 展示优化）：报文过期（幽灵空闲）时明确警示，不再误信最后的空闲态
    // v203（12-22 曼波「离线机器直接标记为离线」）：后端 getApiStates 已把失联机
    // displayStatus 置「离线」（灰）——前端 staleIdle 老口径（只认空闲/已完成）
    // 兜底失联映射，两路等价渲染灰卡。st=displayStatus 优先，故「离线」自然落位。
    const staleIdle = p.stateStale && ['空闲', '已完成', '离线'].includes(p.displayStatus || p.status);
    // v114 显示态：等取件（打完挂闸，黄标）优先——与「空闲/已完成可接单」区分
    const st = staleIdle ? '失联' : (p.displayStatus || p.status);
    // v163 P1-3：持 external- 闸（机端直打件占用）的黄标机——「等取件」无单可指，
    // 补一句真实出路，防止用户误以为是自己那单在等确认
    // v168 A 线 P2-1：manual- 闸（运维压闸：清板/维护中）同样无单可确认——
    // 给「联系管理员放行」指路，不再渲染误导性的「等取件」
    const holdRid = p.receiptHold ? String(p.receiptHold.recordId || '') : '';
    const extHold = holdRid.startsWith('external-')
      ? `<div class="detail" style="color:var(--warn)">📦 机端直打件打完等取件——等系统视觉确认板空后自动放行，无需预约单操作</div>`
      : (holdRid.startsWith('manual-')
        ? `<div class="detail" style="color:var(--warn)">🔧 运维压闸（清板/维护中），请联系管理员放行</div>`
        : '');
    const statusHtml = esc(st) + (p.stateStale ? '<span class="staleTag">失联</span>' : '');
    const color = staleIdle ? '#98a4b0' : (ST[st] || '#5b6ee1');
    // 料位摘要：有料名显料名+色块；闪铸 5M 系无机端料名，按克数余量展示（不冒充材料）
    const ams = (p.ams || []).map(t => {
      if (t.type) return `${esc(t.type)}${/^[0-9a-fA-F#]{6,7}$/.test(String(t.colorHex || '')) ? '<span style="display:inline-block;width:9px;height:9px;border-radius:2px;background:' + esc(t.colorHex) + ';vertical-align:middle"></span>' : ''}`;
      if (t.remain != null && t.remainUnit === 'g') return `${esc(t.slot)}·余量约${t.remain}g`;
      return '';
    }).filter(Boolean).join('、') || '—';
    // 双喷头（H2D 等）：左右喷嘴 + 机载当前料源（v223：跟机器自报 nozzles[].source 走，
    // 不再写死「左=外挂料盘 / 右=AMS」——H2D 实测 id0=右吃 AMS、id1=左接外挂）
    // v193（12-20 演示站实看抓到的渲染 bug）：单喷头机（X1C/P1S/A1）也会走到这里——
    // ①文案回落分支「喷头+(nz.id+1)」在 id 缺失时渲染成「喷头NaN」（nz.id+1 = NaN+1 = NaN）；
    // ②单喷头机本无「左右喷嘴」语义，渲染「喷头1/喷头2」是错的（X1C 只有 1 个喷嘴，
    // 但 nozzles 数组长度 ≥2 时（旧逻辑的门槛）会误进双喷头分支）。
    // 修：①门槛从「数组长度≥2」改成「**确有左右语义**」（有 side='left'/'right' 的项）；
    // ②文案回落用「喷头」不带序号（无 id 就别编号），id 非法时退回序号 1-based 序号兜底。
    const nzList = Array.isArray(p.nozzles) ? p.nozzles : [];
    const hasSide = nzList.some((nz) => nz && (nz.side === 'left' || nz.side === 'right'));
    const nzLabel = (nz, i) => {
      if (!nz.side) {
        const rawId = Number(nz.id);
        // id 缺失/非法 → 不编号（此前 '喷头'+(NaN+1) → 「喷头NaN」）
        return Number.isFinite(rawId) ? '喷头' + (rawId + 1) : '喷头' + (i + 1);
      }
      const sideName = nz.side === 'left' ? '左' : '右';
      const feed = nz.source ? (nz.source.kind === 'ext' ? '外挂' : nz.source.kind === 'ams' ? 'AMS' : '无料') : null;
      return feed ? `${sideName}(${feed})` : sideName;
    };
    const nozzles = hasSide
      ? `<div class="detail">${nzList.map((nz, i) => `${nzLabel(nz, i)}:${nz.temp != null ? nz.temp + '°' : '—'}${nz.active ? '(当前)' : ''}`).join(' · ')}</div>`
      : '';
    const job = p.activeTask ? `<div class="detail">任务 <b>${esc(p.activeTask.applicationNo || '')}</b> ${esc(p.activeTask.fileName || '')}</div>` : p.currentJob ? `<div class="detail">文件 ${esc(p.currentJob)}</div>` : '';
    const prog = (p.status === '打印中' || p.status === '暂停') && p.progress
      ? `<div class="pbar"><div style="width:${Math.min(100, p.progress)}%"></div></div><div class="detail">${p.progress}%${p.remainingMinutes ? '，剩余 ' + p.remainingMinutes + ' 分钟' : ''}${p.totalLayers ? ' · 层 ' + p.layerNum + '/' + p.totalLayers : ''}</div>` : '';
    // 打印机控制（admin）：暂停/恢复/停止上页面（原仅 HTTP API），二次确认防误触
    const ctl = isAdmin() && ['打印中', '暂停'].includes(p.status)
      ? `<div style="margin-top:6px">
          ${p.status === '打印中' ? `<button class="mini" onclick="printerCtl(${p.id},'pause','暂停 ${esc(p.name)} 的打印？')">⏸ 暂停</button> ` : ''}
          ${p.status === '暂停' ? `<button class="mini" onclick="printerCtl(${p.id},'resume','恢复 ${esc(p.name)} 的打印？')">▶ 恢复</button> ` : ''}
          <button class="bad" onclick="printerCtl(${p.id},'stop','⚠️ 停止 ${esc(p.name)} 的打印？停机不可恢复，耗材作废')">⏹ 停止</button>
        </div>` : '';
    return `<div class="pcard"${staleIdle ? ' style="opacity:.75"' : ''}>
      <b>${esc(p.name)}</b> <span class="detail">${esc(p.model)}</span><span class="st badge" style="background:${color}">${statusHtml}</span>
      ${p.brand === 'flashforge' ? '<span class="st badge" style="background:#e07b39">闪铸</span>' : ''}
      ${job}${prog}
      ${extHold}
      ${staleIdle ? '<div class="detail" style="color:var(--bad)">⚠️ 超过 3 分钟无状态报文——分发不可选，请检查打印机电源/网络</div>' : ''}
      <div class="detail" style="margin-top:4px">AMS: ${ams}${p.autoDispatch ? '' : '｜⚙️ 人工机型'}</div>
      ${nozzles}
      ${ctl}
    </div>`;
  }).join('') + '</div>';
}

/** 打印机控制（admin）：pause/resume/stop，带确认
 *  v186-B：接状态机确认弹窗（SMUI 在位走弹窗，缺席回退原生 confirm——失败安全）。
 *  index.html 已引 state-machine*.js；弹窗说的就是按下那一刻的机队实况。 */
async function printerCtl(id, action, confirmText) {
  if (typeof SMUI !== 'undefined' && SMUI.confirmControl) {
    if (!(await SMUI.confirmControl({ action, printerId: id }))) return;
  } else if (!confirm(confirmText)) return;
  const res = await fetch(`/api/printers/${id}/${action}`, { method: 'POST' });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) { location.reload(); return; }
  if (!res.ok) return toast('❌ ' + (data.error || '指令失败'));
  if (action === 'stop') {
    // 2026-10-16 曼波真单批：停止按机器实际状态如实回报（固件可能静默忽略停止指令）
    toast(data.stopped ? `✅ 已停止（${data.state || '已停'}）` : '⚠️ ' + (data.note || '指令被受理但机器未停机'));
  } else {
    toast('✅ 指令已下发');
  }
  setTimeout(loadPrinters, 800);
}

(async function init() {
  $('list').innerHTML = '<div class="empty">加载中…</div>';
  // v76 并行化（曼波反馈「有些界面打开要加载半天」）：loadMe/taxonomy/colors 原串行
  // await 链改并行 Promise.all——每环网络抖动不再叠加；taxonomy 失败已有红条兜底
  await Promise.all([loadMe(), loadTaxonomy(), loadColors()]);
  restoreSelMemory();
  // v109 主框多选分流（曼波实案：3mf+STEP 一起多选时 files[1] 被静默丢弃——上线以来
  // 0 单配对成功的真正根因）：.3mf → 主文件，.step/.stp/.stl/.obj → 源文件配对自动合并
  $('file').addEventListener('change', () => { splitFileSelection(); updateSlicedMode(); analyzeModel(); loadAnnotator(); }); // 多选分流 + 双通道模式感知 + STL 几何体检 + 3D 标注装载
  preflight();
  loadAnnotator(); // 录入台常显：首屏即给出 3D 标注引导（v56 复查批）
  renderSelSummary();
  if (ME) { loadList(); loadPrinters(); maybeOpenDeepLink(); } // 深链 ?id= 自动开详情（E-5，v177）
  // 5s 轮询（2026-10-22 曼波令「机端↔监测台双向变更都要及时」）：与观察台同节奏，
  // 机端改料/换料、进度变化最快 5s 内可见。
  // v178 P1（审查工位B P1-6「不稳定体感最大单点」）：列表与机队节拍拆分——此前 loadList
  // 被 5s 机队节拍拖着跑全表 innerHTML 重建（页面文案写「每 15s 刷新」，实际 5s；
  // 355+ 单每 5s 重绘：进行中按钮被换掉/焦点丢失/queueBar 闪变）。拆为机队 5s +
  // 列表 15s（轮次计数；startPolling 的 __pollTimer 单例不支持双节拍）。打印中行的
  // 实时进度由 queueLiveBrief join __printers 承载，不依赖列表重刷。
  // 审查修复（v62）：页面隐藏暂停、恢复立即拉一轮——后台标签页不再持续打服务端
  var __listTick = 0;
  startPolling(() => {
    if (!ME) return;
    loadPrinters();
    __listTick++;
    if (__listTick % 3 === 0) loadList();
  }, 5000);
})();
// 轮询守卫（审查修复 v62，四页同款口径）：startPolling 已抽至 /common.js（v121 P3）
