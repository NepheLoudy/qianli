/**
 * index-list 运行时冒烟测试（v178，审查工位B建议落地）
 * 背景：静态字符串锚 + 谓词抽取测不出运行时作用域/时序错误——v163 nudgeHolder 的
 * 「try 内 const / finally 引用」ReferenceError 在静态测试全绿下漏网生产一整个生命周期。
 * 本测试用 new Function 包载 index-list.js 全源码 + 最小 DOM/fetch stub，真跑交互函数：
 *  ① 全字段 mock record 走 rowHtml 全分支不抛错（渲染冒烟）
 *  ② nudgeHolder 失败（节流文案）/成功两路径不抛 ReferenceError（v178 P0 修复回归锚）
 *  ③ historyTruncated 截断单 toggleHist 改走详情弹层（v178 P1「假展开」修复锚）
 * 用法：node test/index-list-runtime-smoke-test.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

// ---------- 最小 DOM/fetch stub ----------
function makeStubs(records, queueResp, fetchOverrides) {
  const fakeEl = () => ({
    innerHTML: '', style: {}, checked: false, value: '', textContent: '', disabled: false,
    className: '',
    classList: { add() {}, remove() {} }, addEventListener() {}, remove() {},
    closest: () => null, querySelector: () => null, scrollIntoView() {}, focus() {},
    appendChild() {}, showModal() {}, close() {},
  });
  const listEl = fakeEl();
  const createdEls = [];
  const document = {
    getElementById: (id) => (id === 'list' ? listEl : (id === 'listSearch' ? { value: '' } : fakeEl())),
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag) => { const el = fakeEl(); el._tag = tag; createdEls.push(el); return el; },
    body: { appendChild() {} },
  };
  // $ 与 getElementById 必须同源（loadList 用 $('list') 取容器，断言读 listEl）
  const dollar = (id) => (id === 'list' ? listEl : document.getElementById(id));
  const window = { __records: null, __printers: [] };
  const defaultFetch = async (url) => {
    if (String(url).includes('/api/reservations')) return { ok: true, status: 200, json: async () => records };
    if (String(url).includes('/api/dispatch/queue')) return { ok: true, status: 200, json: async () => queueResp };
    if (String(url).includes('/nudge')) return { ok: false, status: 400, json: async () => ({ error: '这单今天已经催办过了（每天最多一次）' }) };
    return { ok: true, status: 200, json: async () => ({}) };
  };
  const fetch = fetchOverrides || defaultFetch;
  const toasts = [];
  return {
    document, window, fetch,
    $: dollar,
    esc: (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    fmtLocalTime: (iso) => String(iso || ''),
    fmtMins: (m) => String(m),
    toast: (m) => toasts.push(m),
    isReviewer: () => false,
    isAdmin: () => false,
    ME: { id: 'u1', displayName: '测试员', role: 'member' },
    PARAM_LABELS: { layerHeight: '层高' },
    Viz: { timeline: () => '', heatmap: () => '', confetti() {}, countUp() {} },
    GIVEN_UP_IDS: new Set(), RECEIPT_HOLD_IDS: new Set(),
    PRINTER_NAMES: [], showConnBanner() {}, loadUsers() {}, renderIdentity() {},
    createdEls, toasts, listEl,
  };
}

function loadPage(stubs) {
  const src = fs.readFileSync(path.join(__dirname, '../public/index-list.js'), 'utf8');
  // 注入清单自动剔除源码自带的顶层声明（function/var/let/const）——prelude 重复 let 声明
  // 会撞 Identifier redeclaration（fmtMins/renderTimeline/expandedHist 等都在源码里）
  const wanted = ['document', 'window', 'fetch', '$', 'esc', 'fmtLocalTime', 'fmtMins', 'toast',
    'isReviewer', 'isAdmin', 'ME', 'PARAM_LABELS', 'Viz', 'GIVEN_UP_IDS', 'RECEIPT_HOLD_IDS',
    'PRINTER_NAMES', 'showConnBanner'];
  const own = new Set();
  for (const m of src.matchAll(/^(?:function|var|let|const)\s+([A-Za-z_$][\w$]*)/gm)) own.add(m[1]);
  const names = wanted.filter((n) => !own.has(n));
  const prelude = names.map((n) => `let ${n} = stubs[${JSON.stringify(n)}];`).join('\n');
  const fn = new Function('stubs', `${prelude}\n${src}\nreturn { loadList, nudgeHolder, toggleHist, getExpandedHist: () => expandedHist };`);
  return fn(stubs);
}

// ---------- 全字段 mock record（rowHtml 全分支） ----------
function mockRecord() {
  return {
    id: 'R20261211-001', status: '排队中', createdAt: '2026-12-11T10:00:00Z',
    submittedBy: 'u1', applicant: '测试员', fileName: '测试件.gcode.3mf',
    materialType: 'PETG', color: '黑色', quantity: 2, isUrgent: true,
    printer: 'X1C-01', assignedPrinter: 'X1C-01', estMinutes: 95,
    processParams: { layerHeight: 0.2, materialExclude: [], infillDensity: 25, empty: '' },
    embeddedParams: { params: { layerHeight: 0.2, wallLoops: 3 }, sliceWarnings: ['warn1'], nozzleDiameters: ['0.4'] },
    appliedRules: [{ reason: '材料匹配' }, { reason: '壁数规则' }],
    history: [
      { at: '2026-12-11T10:00:00Z', to: '待审批', note: '提交预约', type: 'submit' },
      { at: '2026-12-11T10:05:00Z', to: '排队中', note: '已进入打印队列', type: 'queue' },
    ],
    historyTruncated: 5, receipt: null, pickupCode: '123456', pickupCodeExpiresAt: '2026-12-12T10:00:00Z',
    failReason: '', spatial: undefined, modelFeatures: undefined, sourceFile: null,
  };
}

let pass = 0, failures = 0;
async function run(name, fn) {
  try { await fn(); pass++; console.log(`✓ ${name}`); }
  catch (err) { failures++; console.error(`✗ ${name} — ${err.message}`); }
}

(async () => {
  await run('① loadList 全字段 mock record 走 rowHtml 全分支不抛错（渲染冒烟）', async () => {
    const stubs = makeStubs([mockRecord()], { queue: [], printing: [], givenUp: [], receiptHold: [] });
    const page = loadPage(stubs);
    await page.loadList();
    const html = stubs.listEl.innerHTML;
    assert.ok(html.includes('R20261211-001'), '列表渲染含单号');
    assert.ok(html.includes('更早 3 条'), 'historyTruncated=5 → 截断单按钮如实说更早 3 条');
    assert.ok(html.includes('识别中') || html.includes('排队中'), '状态徽标渲染');
  });
  await run('①续 等取件单（已完成无回执）行内取件码渲染', async () => {
    const rec = mockRecord();
    rec.status = '已完成';
    const stubs = makeStubs([rec], { queue: [], printing: [], givenUp: [], receiptHold: [] });
    const page = loadPage(stubs);
    await page.loadList();
    assert.ok(stubs.listEl.innerHTML.includes('取件码 <b>123456</b>'), 'pickupCode 字段 → 行内取件码渲染');
  });
  await run('② nudgeHolder 失败/节流路径不抛 ReferenceError（v178 P0 修复回归锚）', async () => {
    const stubs = makeStubs([], {});
    const page = loadPage(stubs);
    await page.nudgeHolder('R20261211-001');
    assert.ok(stubs.toasts.some((t) => t.includes('催办')), 'toast 收到节流文案反馈（修复前 finally 抛 ReferenceError 到不了这里）');
  });
  await run('②续 nudgeHolder 成功路径同样不抛（按钮态维护不中断）', async () => {
    const stubs = makeStubs([], {}, async (url) => {
      if (String(url).includes('/nudge')) return { ok: true, status: 200, json: async () => ({ nudged: '张三' }) };
      return { ok: true, status: 200, json: async () => ({}) };
    });
    const page = loadPage(stubs);
    await page.nudgeHolder('R20261211-001');
    assert.ok(stubs.toasts.some((t) => t.includes('已催办')), '成功文案');
  });
  await run('③ historyTruncated 截断单 toggleHist 改走详情弹层（假展开修复锚）', async () => {
    const stubs = makeStubs([mockRecord()], {});
    stubs.window.__records = [mockRecord()]; // toggleHist 从 __records 缓存取单（loadList 平时填充）
    const page = loadPage(stubs);
    await page.toggleHist('R20261211-001');
    // openRecordDetail 是源码真身且 toggleHist 不 await 它——等 fetch 微任务落定再断言
    await new Promise((r) => setTimeout(r, 50));
    // 截断单路径走 openRecordDetail 即创建 dialog（createElement 记录）
    assert.ok(stubs.createdEls.some((el) => el._tag === 'dialog'), '截断单展开 → 创建详情弹层 dialog');
    assert.strictEqual(page.getExpandedHist().size, 0, '不进展开态（展开态只有 2 条可看=假展开）');
  });
  await run('③续 无截断单 toggleHist 仍走展开态（旧行为保持）', async () => {
    const rec = mockRecord();
    delete rec.historyTruncated;
    const stubs = makeStubs([rec], {});
    const page = loadPage(stubs);
    await page.toggleHist('R20261211-001');
    assert.strictEqual(stubs.createdEls.filter((el) => el._tag === 'dialog').length, 0, '无截断不弹层');
    assert.strictEqual(page.getExpandedHist().size, 1, '进展开态');
  });
  await run('④ v193 静态锚：CSS 变量令牌不得漏进用户可见文案（v184 令牌归一的漏网）', async () => {
    const pub = path.join(__dirname, '..', 'public');
    // index.html 曾把「每 5 秒刷新」写成「每var(--t-micro) 刷新」——令牌名当文案渲染出去。
    // 判据：**文本节点**里不得出现 var(--xxx)。内联 style 属性里的 var() 是正常 CSS，
    // 必须排除（否则 approve.html 的 style="color:var(--accent)" 会误判）。
    for (const f of fs.readdirSync(pub).filter((n) => n.endsWith('.html'))) {
      const src = fs.readFileSync(path.join(pub, f), 'utf8');
      const stripped = src
        .replace(/<style[\s\S]*?<\/style>/gi, '')
        .replace(/<script[\s\S]*?<\/script>/gi, '')
        .replace(/\sstyle\s*=\s*"[^"]*"/gi, '')   // 内联样式属性
        .replace(/\sstyle\s*=\s*'[^']*'/gi, '');
      const leaked = stripped.match(/[^<>"\n]{0,40}var\(--[a-z0-9-]+\)[^<>"\n]{0,20}/gi);
      assert.ok(!leaked, `${f} 正文有 CSS 变量泄漏进文案：${leaked ? leaked.join(' | ') : ''}`);
    }
    // 反向锚：正常文案还在（别把提示整段删了）
    const idx = fs.readFileSync(path.join(pub, 'index.html'), 'utf8');
    assert.ok(idx.includes('每 5 秒刷新'), '打印机区刷新节拍文案必须存在（真实值 5s）');
    assert.ok(idx.includes('每 15 秒自动刷新'), '预约记录区刷新节拍文案必须存在（真实值 15s）');
  });
  await run('④续 v193 喷头文案：单喷头机不渲染「喷头NaN」（id 缺失/非法 + 无左右语义）', async () => {
    const fleet = fs.readFileSync(path.join(__dirname, '..', 'public', 'index-fleet.js'), 'utf8');
    // 渲染门槛改为「确有左右语义」（side='left'/'right'），不是数组长度≥2
    assert.ok(/hasSide/.test(fleet), '喷头渲染门槛必须按左右语义判定（单喷头机不进双喷头分支）');
    // 文案回落不得再出现 '喷头' + (nz.id + 1) 的裸拼（NaN 来源）
    assert.ok(!/'喷头' \+ \(nz\.id \+ 1\)/.test(fleet), '喷头文案不得直接拼 nz.id+1（id 缺失即 NaN）');
    assert.ok(/Number\.isFinite\(rawId\)/.test(fleet), '喷头编号必须校验 id 合法性（非法则退回序号）');
  });
  console.log(`\n${pass} 项通过，${failures} 项失败`);
  process.exit(failures ? 1 : 0);
})();
