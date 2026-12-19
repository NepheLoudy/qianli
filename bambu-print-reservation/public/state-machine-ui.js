/**
 * 状态机提示弹窗（v186）——state-machine.js 的页面接线件（预约中心/审批台/观察台共用）。
 * 取数：每次判定前拉一次 /api/printers + /api/dispatch/queue（2.5s 内复用），弹窗说的
 * 就是按下那一刻的机队状态；指定机另查料位覆盖（/api/printers/:id/material-cover）。
 *
 * 失败安全：取数失败一律不挡动作（confirm* 放行、notify* 不弹），只 console.warn——
 * 提示件坏了不能把正常业务一起拖死。level=ok 直接放行不弹。
 *
 * 用法（页面须先引 state-machine.js）：
 *   SMUI.notifyDispatch({ printerName, filaments?, fileNozzles?, prefSlot?, selfRecordId? })  // 选中指定机即告知（单键「知道了」）
 *   SMUI.notifyAuto({ candidates:[name], mode:'sliced'|'model', filaments?, fileNozzles?, selfRecordId? })
 *   SMUI.notifyControl({ action, printerId, file? })
 *   await SMUI.confirmDispatch({ printerName, filaments?, selfRecordId?, verb? })   // → Promise<boolean> 是否继续
 *   await SMUI.confirmAuto({ candidates, mode, filaments?, selfRecordId?, verb? })
 *   await SMUI.confirmReservation({ action:'cancel'|'receipt'|'urgent', reservation })
 *   await SMUI.confirmControl({ action, printerId, file? })
 */
(function () {
  'use strict';
  const API = window.StateMachine;
  if (!API) {
    console.warn('[状态机] state-machine.js 未加载——状态机提示不可用');
    return;
  }

  let cache = null;
  let cacheAt = 0;
  let loading = null;

  function getJson(url) {
    return fetch(url, { credentials: 'same-origin' }).then((r) => {
      if (!r.ok) throw new Error(`${url} HTTP ${r.status}`);
      return r.json();
    });
  }

  /** 实时机队+队列快照（maxAgeMs 内复用；并发请求合并） */
  function load(maxAgeMs) {
    if (cache && Date.now() - cacheAt < (maxAgeMs == null ? 2500 : maxAgeMs)) return Promise.resolve(cache);
    if (!loading) {
      loading = Promise.all([getJson('/api/printers'), getJson('/api/dispatch/queue')])
        .then(([printers, queue]) => {
          cache = { printers: printers || [], queue: queue || {}, ctx: API.makeContext(queue) };
          cacheAt = Date.now();
          return cache;
        })
        .finally(() => { loading = null; });
    }
    return loading;
  }
  function invalidate() { cache = null; cacheAt = 0; }

  function findPrinter(snap, nameOrId) {
    if (nameOrId == null || nameOrId === '') return null;
    const key = String(nameOrId);
    return (snap.printers || []).find((p) => p && (String(p.id) === key || p.name === key)) || null;
  }

  /** 指定机料位覆盖（服务端 pure.candidateTrays 单一真源）——料不够把结局升为 block */
  async function fetchCover(printer, filaments) {
    if (!printer || !Array.isArray(filaments)) return null;
    const types = filaments.map((f) => String((f && f.type) || f || '').trim()).filter(Boolean);
    if (!types.length) return null;
    try {
      return await getJson(`/api/printers/${printer.id}/material-cover?types=${encodeURIComponent(types.join(','))}`);
    } catch (err) {
      console.warn('[状态机] 料位覆盖查询失败（跳过）:', err.message);
      return null;
    }
  }

  const worst = (a, b) => (API.LEVEL_RANK[b] > API.LEVEL_RANK[a] ? b : a);

  // ---------- 弹窗 ----------
  const LEVEL_UI = {
    info: { icon: 'ℹ️', kicker: '操作说明', confirm: '继续', cancel: '取消', cls: 'info' },
    queue: { icon: '⏳', kicker: '会排队', confirm: '知道了，继续', cancel: '返回修改', cls: 'queue' },
    warn: { icon: '⚠️', kicker: '请注意', confirm: '仍要继续', cancel: '返回修改', cls: 'warn' },
    block: { icon: '⛔', kicker: '做不了', confirm: '', cancel: '返回修改', cls: 'block' },
  };
  let overlay = null;
  let resolver = null;

  function ensureDom() {
    if (overlay) return overlay;
    const style = document.createElement('style');
    style.id = 'sm-ui-style';
    style.textContent = [
      '.sm-overlay{position:fixed;inset:0;z-index:10050;display:flex;align-items:center;justify-content:center;',
      'background:rgba(10,12,16,.5);backdrop-filter:blur(2px);opacity:0;transition:opacity var(--t-base,.18s) var(--ease-out,ease-out)}',
      '.sm-overlay.sm-in{opacity:1}',
      '.sm-dialog{width:min(440px,calc(100vw - 32px));max-height:calc(100vh - 48px);overflow:auto;box-sizing:border-box;',
      'padding:18px 20px 16px;background:var(--card-bg,#fff);color:var(--text,#111);border:1px solid var(--line,#d8d8d8);',
      'border-radius:14px;box-shadow:0 18px 48px rgba(0,0,0,.35);font-size:14px;line-height:1.65;',
      'transform:translateY(8px) scale(.98);transition:transform var(--t-base,.18s) var(--ease-out,ease-out)}',
      '.sm-overlay.sm-in .sm-dialog{transform:none}',
      '.sm-head{display:flex;align-items:center;gap:10px;margin-bottom:8px}',
      '.sm-icon{width:34px;height:34px;border-radius:10px;display:flex;align-items:center;justify-content:center;font-size:19px;flex:none}',
      '.sm-kicker{font-size:12px;font-weight:700;letter-spacing:.04em}',
      '.sm-dialog.sm-info .sm-icon{background:var(--info-soft,#e8f2fb)}.sm-dialog.sm-info .sm-kicker{color:var(--info,#1f6fb2)}',
      '.sm-dialog.sm-queue .sm-icon{background:var(--warn-soft,#fdf3e0)}.sm-dialog.sm-queue .sm-kicker{color:var(--warn,#b97a12)}',
      '.sm-dialog.sm-warn .sm-icon{background:var(--bad-soft,#fbe9ec)}.sm-dialog.sm-warn .sm-kicker{color:var(--bad,#d9304f)}',
      '.sm-dialog.sm-block .sm-icon{background:var(--bad-soft,#fbe9ec)}.sm-dialog.sm-block .sm-kicker{color:var(--bad,#d9304f)}',
      '.sm-title{font-size:16px;font-weight:700;margin:2px 0 8px;word-break:break-word}',
      '.sm-lines{margin:0;padding-left:18px;color:var(--muted,#565656)}',
      '.sm-lines li{margin:3px 0}',
      '.sm-foot{display:flex;justify-content:flex-end;gap:10px;margin-top:16px}',
      '.sm-btn{border:0;border-radius:9px;padding:8px 16px;font-size:14px;font-weight:600;cursor:pointer;',
      'transition:filter var(--t-micro,.12s) ease-out,transform var(--t-micro,.12s) ease-out}',
      '.sm-btn:active{transform:scale(.97)}',
      '.sm-btn.sm-primary{background:var(--accent,#ed2174);color:var(--accent-ink,#fff)}',
      '.sm-btn.sm-primary:hover{filter:brightness(1.08)}',
      '.sm-btn.sm-ghost{background:transparent;color:var(--muted,#565656);border:1px solid var(--line,#d8d8d8)}',
      '.sm-btn.sm-ghost:hover{background:var(--surface,#fafafa)}',
    ].join('');
    document.head.appendChild(style);
    overlay = document.createElement('div');
    overlay.className = 'sm-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(false); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && resolver) close(false); });
    document.body.appendChild(overlay); // v186 修复：此前 overlay 只建不挂——弹窗渲染进游离节点，页面永远看不到
    return overlay;
  }

  function close(result) {
    if (!overlay) return;
    const res = resolver;
    resolver = null;
    overlay.classList.remove('sm-in');
    setTimeout(() => { if (overlay && !resolver) overlay.style.display = 'none'; }, 200);
    if (res) res(result);
  }

  /**
   * 弹出结局。mode='notify'（选中即告知）只有「知道了」；mode='confirm' 有继续/返回。
   * block 级不给继续键。返回 Promise<boolean>=是否继续（notify 恒 true）。
   * forceText（出单核查 P1-2）：ok 级结局本不弹——但调用方原有原生 confirm 的破坏性/
   * 机械动作不能因接入弹窗而丢确认，传了就在 ok 级也弹一道 info 确认（标题用原文案）。
   */
  function show(outcome, opts) {
    if (!outcome) return Promise.resolve(true);
    if (outcome.level === 'ok') {
      if (opts && opts.mode === 'confirm' && opts.forceText) {
        outcome = { level: 'info', verdict: outcome.verdict, title: String(opts.forceText).slice(0, 120), lines: outcome.lines || [] };
      } else return Promise.resolve(true);
    }
    // v186：弹窗未关时再次 show（选中连发/重复点击）——先按「返回修改」结算旧弹窗，
    // 防 resolver 被覆盖致旧 Promise 永挂
    if (resolver) close(false);
    const o = opts || {};
    const ui = LEVEL_UI[outcome.level] || LEVEL_UI.warn;
    const ov = ensureDom();
    ov.innerHTML = '';
    const box = document.createElement('div');
    box.className = `sm-dialog sm-${ui.cls}`;
    const head = document.createElement('div');
    head.className = 'sm-head';
    head.innerHTML = `<span class="sm-icon">${ui.icon}</span><span class="sm-kicker">${o.kicker || ui.kicker} · 状态机提示</span>`;
    const title = document.createElement('div');
    title.className = 'sm-title';
    title.textContent = outcome.title || '';
    box.appendChild(head);
    box.appendChild(title);
    if (outcome.lines && outcome.lines.length) {
      const ul = document.createElement('ul');
      ul.className = 'sm-lines';
      outcome.lines.forEach((line) => { const li = document.createElement('li'); li.textContent = line; ul.appendChild(li); });
      box.appendChild(ul);
    }
    const foot = document.createElement('div');
    foot.className = 'sm-foot';
    const isNotify = o.mode === 'notify';
    const canContinue = !isNotify && outcome.level !== 'block'; // block 级不给「继续」
    const cancel = document.createElement('button');
    cancel.className = `sm-btn ${canContinue ? 'sm-ghost' : 'sm-primary'}`;
    cancel.textContent = o.cancelText || (canContinue ? ui.cancel : (isNotify ? '知道了' : ui.cancel));
    cancel.addEventListener('click', () => close(isNotify)); // 单键=知道了（放行）/返回修改（中止）
    foot.appendChild(cancel);
    let go = null;
    if (canContinue) {
      go = document.createElement('button');
      go.className = 'sm-btn sm-primary';
      go.textContent = o.confirmText || ui.confirm;
      go.addEventListener('click', () => close(true));
      foot.appendChild(go);
    }
    box.appendChild(foot);
    ov.appendChild(box);
    ov.style.display = 'flex';
    // 下一帧加 class 触发入场过渡
    requestAnimationFrame(() => ov.classList.add('sm-in'));
    const btn = go || cancel;
    setTimeout(() => btn && btn.focus(), 30);
    return new Promise((res) => { resolver = res; });
  }

  // ---------- 对外入口 ----------
  async function resolveDispatch(params) {
    const snap = await load();
    const printer = findPrinter(snap, params.printerName);
    const cover = await fetchCover(printer, params.filaments);
    const o = API.dispatchOutcome({
      printer, ctx: snap.ctx, selfRecordId: params.selfRecordId,
      fileNozzles: params.fileNozzles, cover, prefSlot: params.prefSlot,
    });
    return { snap, printer, outcome: o };
  }
  async function resolveAuto(params) {
    const snap = await load();
    // 逐候选机取料位覆盖（同一次探测的 filaments）——autoOutcome 据此过滤「无对应料」机
    const cands = (params.candidates || []).map((n) => findPrinter(snap, n)).filter(Boolean);
    const covers = {};
    if (params.filaments && params.filaments.length) {
      await Promise.all(cands.map(async (p) => {
        const c = await fetchCover(p, params.filaments);
        if (c) covers[p.name] = c;
      }));
    }
    const o = API.autoOutcome({
      candidates: params.candidates || [], printers: snap.printers, mode: params.mode || 'sliced',
      ctx: snap.ctx, selfRecordId: params.selfRecordId, fileNozzles: params.fileNozzles, covers,
      noFingerprint: params.noFingerprint,
    });
    return { snap, outcome: o };
  }
  async function resolveControl(params) {
    const snap = await load();
    return { snap, outcome: API.controlOutcome({ action: params.action, printer: findPrinter(snap, params.printerId), ctx: snap.ctx, file: params.file }) };
  }  async function resolveReservation(params) {
    const snap = await load();
    return { snap, outcome: API.reservationOutcome({ action: params.action, reservation: params.reservation, printers: snap.printers, ctx: snap.ctx }) };
  }

  function failOpen(err, where) { console.warn(`[状态机] ${where} 取数失败（不挡动作）:`, err && err.message); return true; }

  async function notifyDispatch(params) {
    try { return await show((await resolveDispatch(params || {})).outcome, { mode: 'notify' }); } catch (err) { return failOpen(err, 'notifyDispatch'); }
  }
  async function notifyAuto(params) {
    try { return await show((await resolveAuto(params || {})).outcome, { mode: 'notify' }); } catch (err) { return failOpen(err, 'notifyAuto'); }
  }
  async function notifyControl(params) {
    try { return await show((await resolveControl(params || {})).outcome, { mode: 'notify' }); } catch (err) { return failOpen(err, 'notifyControl'); }
  }
  async function confirmDispatch(params) {
    try { return await show((await resolveDispatch(params || {})).outcome, { mode: 'confirm' }); } catch (err) { return failOpen(err, 'confirmDispatch'); }
  }
  async function confirmAuto(params) {
    try { return await show((await resolveAuto(params || {})).outcome, { mode: 'confirm' }); } catch (err) { return failOpen(err, 'confirmAuto'); }
  }
  async function confirmControl(params) {
    try { const { outcome } = await resolveControl(params || {}); return await show(outcome, { mode: 'confirm', forceText: (params && params.forceText) || '' }); } catch (err) { return failOpen(err, 'confirmControl'); }
  }
  async function confirmReservation(params) {
    try { return await show((await resolveReservation(params || {})).outcome, { mode: 'confirm' }); } catch (err) { return failOpen(err, 'confirmReservation'); }
  }

  window.SMUI = {
    load, invalidate, show,
    notifyDispatch, notifyAuto, notifyControl,
    confirmDispatch, confirmAuto, confirmControl, confirmReservation,
  };
})();
