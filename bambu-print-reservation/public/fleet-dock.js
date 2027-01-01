/* ============================================================
   千里战队 3D 打印预约 · 机队悬浮坞（Fleet Dock）
   右侧悬浮缩略状态列：每机状态点/进度/等取件标记，点击直达回执；
   可折叠成边缘细条。四页共享（status.html 观察台除外——那里有机队全景）。
   自包含组件：注入 DOM、10s 轮询 /api/printers、不依赖页面既有 JS。
   ============================================================ */
(function () {
  if (window.__qliFleetDock) return; // 防重复注入
  window.__qliFleetDock = true;

  var HIDE_ON = ['/status.html'];           // 观察台已有机队全景，不注入
  if (HIDE_ON.some(function (p) { return location.pathname.endsWith(p); })) return;

  var STATE_COLOR = {
    '空闲': 'ok', '已完成': 'info', '打印中': 'accent',
    '暂停': 'warn', '故障': 'bad', '未连接': 'dim', '离线': 'dim',
    '等取件': 'warn', // v240：v203 displayStatus 派生态（取件闸挂起=黄标，与观察台同色）
  };
  var expanded = true;
  var timer = null;
  var root = null;

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&quot;', "'": '&#39;' }[c]; }); }

  function statusClass(status) { return STATE_COLOR[status] || 'dim'; }

  function render(printers) {
    if (!root) return;
    var list = Array.isArray(printers) ? printers : [];
    var rows = list.map(function (p) {
      // v240：跟 v203——显示态优先 displayStatus（失联机「离线」、挂闸「等取件」），此前读 p.status
      // 把失联机仍显示成最后一次报文态（「已完成」绿点），坞里看不出它掉了
      var shown = p.displayStatus || p.status;
      var cls = statusClass(shown);
      var prog = (p.status === '打印中' && Number(p.progress) > 0) ? Math.min(100, Number(p.progress)) + '%' : '';
      // v163 P1-3：external- 闸 = 机端直打件占用（无预约单）——不可确认也不可达，
      // 标题如实指路；仅真单号才给「点击确认取件」入口
      // v168 A 线 P2-1：manual- 闸 = 运维压闸（清板/维护中）——同样不弹确认框，
      // title 指路「联系管理员放行」
      var rid0 = String((p.receiptHold && p.receiptHold.recordId) || '');
      var isExternal = rid0.indexOf('external-') === 0;
      var isManual = rid0.indexOf('manual-') === 0;
      var holdTitle = isExternal
        ? '机端直打件打完等取件——等系统视觉确认板空后自动放行'
        : (isManual ? '🔧 运维压闸（清板/维护中），请联系管理员放行' : '打完等取件——点击确认取件');
      var hold = p.receiptHold
        ? '<span class="fd-hold" title="' + holdTitle + '">📦</span>'
        : '';
      var stale = p.stateStale ? '<span class="fd-stale" title="状态过期（可能失联）">?</span>' : '';
      return '<div class="fd-row" data-id="' + esc(p.id) + '" data-record="' + esc((p.receiptHold && p.receiptHold.recordId) || '') + '" data-name="' + esc(p.name) + '">'
        + '<span class="fd-dot fd-dot--' + cls + (p.status === '打印中' ? ' fd-pulse' : '') + '"></span>'
        + '<span class="fd-name">' + esc(p.name) + '</span>'
        + '<span class="fd-status">' + esc(shown || '—') + (prog ? ' ' + prog : '') + '</span>'
        + hold + stale
        + '</div>';
    }).join('');
    root.querySelector('#fdList').innerHTML = rows
      || '<div class="fd-empty">登录后查看机队</div>';
    var busy = list.filter(function (p) { return p.status === '打印中'; }).length;
    root.querySelector('#fdSummary').textContent = list.length
      ? (busy + '/' + list.length + ' 打印中')
      : '';
  }

  function refresh() {
    fetch('/api/printers', { credentials: 'same-origin' })
      .then(function (r) {
        if (r.status === 401) return 'unauth';
        return r.ok ? r.json() : [];
      })
      .then(function (data) {
        if (data === 'unauth') { renderUnauth(); return; }
        render(data);
      })
      .catch(function () { /* 网络抖动忽略，下轮再试 */ });
  }
  function renderUnauth() {
    if (!root) return;
    root.querySelector('#fdList').innerHTML = '<div class="fd-empty">登录后查看机队</div>';
    root.querySelector('#fdSummary').textContent = '';
  }

  // 回执（dock 内直达）：本人或 reviewer 可成功，其他人后端 403 提示
  // 两段化对齐（同 index.html v163 口径）：开框前先查单据——回执已落且闸仍在
  // = 视觉核对中间态，不出「确认取件」按钮只报中间态（主页面「回执已落即不出按钮」）；
  // 单据查询失败按原确认框兜底（重复回执由后端 POST 兜底拦）
  function acknowledge(recordId, machineName) {
    fetch('/api/reservations/' + encodeURIComponent(recordId), { credentials: 'same-origin' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .catch(function () { return null; })
      .then(function (rec) {
        showAckDialog(recordId, machineName, !!(rec && rec.status === '已完成' && rec.receipt));
      });
  }

  function showAckDialog(recordId, machineName, visualPending) {
    var dlg = document.createElement('dialog');
    dlg.addEventListener('close', function () { dlg.remove(); });
    if (visualPending) {
      // 中间态：确认已受理、闸保持等板面复查——无「确认取件」按钮，与主页面口径一致
      dlg.innerHTML = '<h3>📦 取件核对（' + esc(machineName) + '）</h3>'
        + '<div class="detail"><b>' + esc(recordId) + '</b> 已确认取件，回执闸保持中。<br>'
        + '视觉核对中——板面确认通过后即可取件，请稍候</div>'
        + '<div class="actions"><button class="primary" id="fdAckNo">知道啦</button></div>';
      document.body.appendChild(dlg);
      dlg.querySelector('#fdAckNo').onclick = function () { dlg.close(); dlg.remove(); };
      dlg.showModal();
      return;
    }
    dlg.innerHTML = '<h3>📦 确认取件（' + esc(machineName) + '）</h3>'
      + '<div class="detail">确认已取走 <b>' + esc(recordId) + '</b> 打完的件——'
      + '确认后清该机取件闸并清理机端状态，队列下一件开打。</div>'
      + '<div class="actions"><button class="primary" id="fdAckOk">确认取件</button>'
      + '<button id="fdAckNo">取消</button></div>';
    document.body.appendChild(dlg);
    dlg.querySelector('#fdAckNo').onclick = function () { dlg.close(); dlg.remove(); };
    dlg.querySelector('#fdAckOk').onclick = function () {
      fetch('/api/reservations/' + encodeURIComponent(recordId) + '/receipt', { method: 'POST', credentials: 'same-origin' })
        .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
        .then(function (res) {
          dlg.remove();
          var t = document.getElementById('toast');
          if (t) {
            // 两段化：ok 但 visualPending=确认已受理、板面复查中——如实报中间态不庆祝（同 index 口径）
            t.textContent = !res.ok
              ? ('❌ ' + (res.d.error || '回执失败'))
              : (res.d.visualPending
                ? ('📦 已确认 ' + recordId + ' · 视觉核对中——板面确认通过后即可取件，请稍候')
                : ('📦 已回执 ' + recordId + (res.d.queueResumed ? '，队列继续' : '')));
            t.style.display = 'block';
            setTimeout(function () { t.style.display = 'none'; }, 4000);
          }
          refresh();
        })
        .catch(function () { dlg.remove(); });
    };
    dlg.showModal();
  }

  function build() {
    root = document.createElement('div');
    root.id = 'fleetDock';
    root.className = 'fd expanded';
    root.innerHTML =
      '<div class="fd-head" id="fdHead">'
      + '<span class="fd-title">FLEET</span>'
      + '<span class="fd-summary" id="fdSummary"></span>'
      + '<button class="fd-fold" id="fdFold" data-no-loading="1" title="折叠/展开">»</button>'
      + '</div>'
      + '<div class="fd-body" id="fdList"><div class="fd-empty">加载中…</div></div>';
    document.body.appendChild(root);
    root.querySelector('#fdFold').onclick = function () {
      expanded = !expanded;
      root.className = 'fd ' + (expanded ? 'expanded' : 'collapsed');
      this.textContent = expanded ? '»' : '«';
      this.title = expanded ? '折叠' : '展开';
    };
    root.querySelector('#fdList').addEventListener('click', function (e) {
      var row = e.target.closest('.fd-row');
      if (!row) return;
      var record = row.getAttribute('data-record');
      // v163 P1-3：external- 前缀不是预约单号（机端直打件）——确认端点必 400，
      // 不弹确认框不引导确认；审批台「机端直打待办」有视觉放行入口
      // v168 A 线 P2-1：manual- 闸（运维压闸）同样不弹框——点击无意义，静默跳观察台
      if (record && String(record).indexOf('external-') !== 0 && String(record).indexOf('manual-') !== 0) { acknowledge(record, row.getAttribute('data-name')); return; }
      // 非持闸机：跳观察台看全景
      location.href = '/status.html';
    });
    // 观察台从首页跳转时 URL 带 hash 的场景不特殊处理——dock 不在观察台注入
    refresh();
    // v67：轮询数据广播给左侧状态坞（status-dock）复用——不双倍请求
    var _origRender = render;
    render = function (printers) { window.__qliLastFleet = printers; window.dispatchEvent(new CustomEvent('qli-fleet', { detail: printers })); _origRender(printers); };
    // 审查修复（v62）：页面隐藏暂停轮询、恢复立即拉一轮——后台标签页不再持续打服务端
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { if (timer) { clearInterval(timer); timer = null; } }
      else if (!timer) { refresh(); timer = setInterval(refresh, 10000); }
    });
    timer = setInterval(refresh, 10000);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', build);
  else build();
})();
