// 取件回执闸单测（2026-10-28 曼波令「第一个件打完了在预约界面要回执才行」）：
// completeTask 置闸 → 该机被匹配层排除 → acknowledgeReceipt 清闸恢复 + 单据落回执
const os = require('os');
const path = require('path');
const __testTmp = require('fs').mkdtempSync(path.join(require('os').tmpdir(), 'bambu-test-v185-')); // v185：mkdtemp 目录隔离替代 pid 命名（Windows pid 回绕复用曾致 push 闸撞残留状态）
process.env.RESERVATIONS_STORE_FILE = path.join(__testTmp, 'res.json');
process.env.RESERVATIONS_UPLOAD_DIR = path.join(__testTmp, 'up');
process.env.DISPATCH_STATE_FILE = path.join(__testTmp, 'ds.json');
process.env.QUIET_BACKLOG_FILE = path.join(__testTmp, 'qb.json');
process.env.QUIET_HOURS_DISABLED = '1';
process.env.BOT_WEBHOOK_URL = '';
process.env.AUTH_STORE_FILE = path.join(__testTmp, 'auth.json');
process.env.PROCESS_RULES_FILE = path.join(__testTmp, 'rules.json');
process.env.RULE_SUGGESTIONS_FILE = path.join(__testTmp, 'sug.json');
process.env.TRAINING_SAMPLES_FILE = path.join(__testTmp, 'train.json');
process.env.TRAINING_FILES_DIR = path.join(__testTmp, 'trainfiles');
// 阻断真机连接（2026-10-16 二踩教训：manager require 即连生产）
process.env.PRINTER_HOSTS = '';
process.env.PRINTER_ACCESS_CODES = '';
process.env.PRINTER_SERIALS = '';
process.env.PRINTER_NAMES = '';
process.env.PRINTER_MODELS = '';

const assert = require('assert');
const fs = require('fs');

let pass = 0;
let fail = 0;
const checks = [];
function check(name, fn) { checks.push([name, fn]); }

// 确定性等待（v166 部署闸实测：固定 80ms 在机器负载高时偶发不足→假红 13/1，复跑即绿）——
// 异步落定类断言一律轮询条件而非赌固定时长
async function waitUntil(pred, what, timeoutMs = 4000) {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > timeoutMs) throw new Error(`等待超时：${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

async function main() {
  const dispatcher = require('../src/services/dispatcher');
  const store = require('../src/services/reservationStore');

  const printer = { id: 'p1', name: 'X1C', model: 'X1C', autoDispatch: true, status: '空闲', ams: [{ slot: 'AMS 0', amsId: 0, trayId: 0, type: 'PLA' }] };
  const task = { recordId: 'R-RT-1', applicationNo: 'R-RT-1', fileName: 'part.gcode.3mf', materialType: 'PLA', quantity: 1 };

  checks.push(['无闸：同品牌空闲机可被选中', async () => {
    const hit = dispatcher.matchPrinter({ ...task, fileName: 'part.step' }, [printer]); // 模型直投才具备自动匹配资格（2026-10-28 曼波令）
    assert.strictEqual(hit && hit.id, 'p1');
  }]);

  checks.push(['切片直通件无指定：不自动分发（滞留等审批指定，2026-10-28 曼波令）', async () => {
    const sliced = { ...task, fileName: 'part.gcode.3mf', assignedPrinter: undefined };
    assert.strictEqual(dispatcher.matchPrinter(sliced, [printer]), null, '切片件留空不派');
    const model = { ...task, fileName: 'part.step', assignedPrinter: undefined };
    assert.strictEqual(dispatcher.matchPrinter(model, [printer]).id, 'p1', '模型直投仍可自动匹配');
  }]);

  checks.push(['置闸：该机被匹配层排除（打完等回执）', async () => {
    dispatcher.receiptHold.set('p1', 'R-RT-1');
    const hit = dispatcher.matchPrinter(task, [printer]);
    assert.strictEqual(hit, null, '持闸机器不可选');
    assert.strictEqual(dispatcher.listReceiptHold().length, 1);
  }]);

  // v130 两段化测试桩：摄像头快照/视觉判定按场景注入（避免 ffmpeg 真连）
  const snapCalls = [];
  let snapResult = { ok: false, error: '测试桩默认失败' };
  let visualImpl = { hasBaseline: () => false, compareWithBaseline: async () => { throw new Error('测试桩未配置'); }, saveBaseline: () => {} };
  const snapCache = require.resolve('../src/services/cameraSnapshots');
  require(snapCache); // 确保进 require.cache
  require.cache[snapCache].exports.snapshot = async (printer, tag) => { snapCalls.push(tag); return snapResult; };
  const veCache = require.resolve('../src/services/visualEvidence');
  require(veCache);
  require.cache[veCache].exports = visualImpl;
  const confirmFile = path.join(__testTmp, 'confirm.jpg');
  fs.writeFileSync(confirmFile, Buffer.from([0xff, 0xd8, 0xff, 0xe0])); // 真文件：自校准要 readFileSync

  checks.push(['确认两段化：拍照失败 fail-closed——闸保持 + visualPending（v130 重建锚）', async () => {
    dispatcher.receiptHold.set('p1', 'R-RT-1');
    snapResult = { ok: false, error: 'stub-fail' };
    const ack = await dispatcher.acknowledgeReceipt('R-RT-1');
    assert.strictEqual(ack.held, true);
    assert.strictEqual(ack.visualPending, true, '拍照失败绝不直摘（fail-closed）');
    assert.strictEqual(ack.queueResumed, false, '待核期间队列不放行');
    assert.strictEqual(dispatcher.receiptHold.get('p1'), 'R-RT-1', '闸保持');
    assert.ok(dispatcher.visualPending.has('R-RT-1'), 'visualPending 有待核条目');
    assert.ok(String(snapCalls[snapCalls.length - 1]).startsWith('confirm-R-RT-1'), '确认时拍了当前照（tag 前缀匹配——v139 带时间戳后缀）');
    // 清理待核态进入下一条
    dispatcher.visualPending.delete('R-RT-1');
  }]);

  checks.push(['v185 批①：首拍失败→秒级重试第二拍成功→即时放行（不进 30min sweep 队列）', async () => {
    dispatcher.receiptHold.set('p1', 'R-RT-1');
    visualImpl.hasBaseline = () => true;
    visualImpl.analyzeBedPlate = async () => ({ empty: true, cautious: false, note: '板空（v185 重试成功即判）' });
    let callCount = 0;
    require.cache[snapCache].exports.snapshot = async (printer, tag) => {
      callCount++;
      snapCalls.push(tag);
      return callCount === 1
        ? { ok: false, error: '模拟闪铸 8080 间歇失败' }
        : { ok: true, path: confirmFile }; // 第二拍成功（A5P 12-17 实案形态）
    };
    const ack = await dispatcher.acknowledgeReceipt('R-RT-1');
    assert.strictEqual(callCount, 2, '重试后第二拍命中（拍 2 次）');
    assert.strictEqual(ack.visualPending, false, '重试成功后即时放行（不进 visualPending）');
    assert.strictEqual(ack.queueResumed, true, '板空即时放行，队列继续');
    assert.strictEqual(dispatcher.receiptHold.get('p1'), undefined, '闸已摘');
    assert.ok(!dispatcher.visualPending.has('R-RT-1'), 'visualPending 无残留条目');
    assert.ok(String(snapCalls[snapCalls.length - 1]).startsWith('confirm-R-RT-1'), '重拍 tag 前缀正确');
    delete visualImpl.analyzeBedPlate;
    // 恢复默认桩
    require.cache[snapCache].exports.snapshot = async (printer, tag) => { snapCalls.push(tag); return snapResult; };
    dispatcher.visualPending.delete('R-RT-1');
  }]);

  checks.push(['v185 批①：3 连拍全失败→仍 fail-closed 进 visualPending（sweep 30min 兜底链保留）', async () => {
    dispatcher.receiptHold.set('p1', 'R-RT-1');
    const localFails = [];
    require.cache[snapCache].exports.snapshot = async (printer, tag) => {
      localFails.push(tag);
      return { ok: false, error: `持续失败 ${localFails.length}` };
    };
    const t0 = Date.now();
    const ack = await dispatcher.acknowledgeReceipt('R-RT-1');
    assert.strictEqual(localFails.length, 3, '共拍 3 次（首拍+重试 2 次）');
    assert.ok(Date.now() - t0 >= 3500, '两次重试间隔 ≥2s×2（秒级重试节奏）');
    assert.strictEqual(ack.visualPending, true, '3 连败仍 fail-closed 进待核');
    assert.ok(dispatcher.visualPending.has('R-RT-1'), 'visualPending 有待核条目');
    assert.strictEqual(dispatcher.receiptHold.get('p1'), 'R-RT-1', '闸保持');
    // 恢复默认桩
    require.cache[snapCache].exports.snapshot = async (printer, tag) => { snapCalls.push(tag); return snapResult; };
    dispatcher.visualPending.delete('R-RT-1');
  }]);

  checks.push(['确认判空走像素 fallback：直摘放行保持，但不再自校准重采（v171a L1.3）', async () => {
    // 桩无 analyzeBedPlate 键 → 确认链判定链「异常」→ 像素 fallback 判空——正是
    // v171a 要修的漏斗口：摘闸放行语义照旧（回执确认场景），但 fallback 判定可信度
    // 不够格当基准素材——不 saveBaseline 也不进候选（重采等复核闭环或人工口）
    dispatcher.receiptHold.set('p1', 'R-RT-1');
    snapResult = { ok: true, path: confirmFile };
    visualImpl.hasBaseline = () => true;
    visualImpl.compareWithBaseline = async () => ({ empty: true, diffPct: 0.8, note: '板空' });
    let calibrated = null;
    visualImpl.saveBaseline = (n, buf) => { calibrated = n; };
    const ack = await dispatcher.acknowledgeReceipt('R-RT-1');
    assert.strictEqual(ack.queueResumed, true, '板空即时放行（fallback 摘闸语义保持）');
    assert.strictEqual(ack.visualPending, false);
    assert.strictEqual(dispatcher.receiptHold.has('p1'), false, '闸已摘');
    assert.strictEqual(calibrated, null, '像素 fallback 判空不直接 saveBaseline');
    assert.strictEqual(dispatcher._baselineCandidate, null, '像素 fallback 判空不登记候选基准（不作基准素材）');
    dispatcher.receiptHold.set('p1', 'R-RT-1'); // 恢复闸供下一条
  }]);

  checks.push(['确认判有件：闸保持 + visualPending + occupied 标记（H2D 11-22 实案语义）', async () => {
    snapResult = { ok: true, path: confirmFile };
    visualImpl.compareWithBaseline = async () => ({ empty: false, diffPct: 12.5, note: '有件' });
    const ack = await dispatcher.acknowledgeReceipt('R-RT-1');
    assert.strictEqual(ack.visualPending, true, '有件绝不放行');
    assert.strictEqual(ack.queueResumed, false);
    assert.strictEqual(dispatcher.receiptHold.get('p1'), 'R-RT-1', '闸保持');
    const pend = dispatcher.visualPending.get('R-RT-1');
    assert.ok(pend && pend.occupied === true, 'occupied 标记（DM 提醒依据）');
    assert.strictEqual(pend.diffPct, 12.5);
    dispatcher.visualPending.delete('R-RT-1');
  }]);

  checks.push(['取件码通道 skipVisual：申请人本人强确认直摘', async () => {
    dispatcher.receiptHold.set('p1', 'R-RT-1');
    snapResult = { ok: false, error: 'stub-fail' }; // skipVisual 不应触发拍照
    const callsBefore = snapCalls.length;
    const ack = await dispatcher.acknowledgeReceipt('R-RT-1', { skipVisual: true });
    assert.strictEqual(ack.queueResumed, true, '取件码直摘');
    assert.strictEqual(dispatcher.receiptHold.has('p1'), false, '闸清');
    assert.strictEqual(snapCalls.length, callsBefore, 'skipVisual 不拍照');
  }]);

  checks.push(['resolveVisual taken：真摘闸 + 轨迹落档（v130 脏闸修复锚；releaseGate v167 死代码退役）', async () => {
    dispatcher.receiptHold.set('p1', 'R-RT-1');
    dispatcher.visualPending.set('R-RT-1', { printerId: 'p1', printerName: 'X1C', at: Date.now() });
    const rec = store.create({ applicant: '视觉员', fileName: 'v.3mf', filePath: '/tmp/v.3mf', selection: { temp_class: 't50' } });
    for (const st of ['已通过', '排队中', '打印中', '已完成']) store.updateStatus(rec.id, st, `流转→${st}`);
    // 单据 id 与待核键不一致的场景：resolveVisual 只认 visualPending 键——这里直接对齐
    dispatcher.visualPending.set(rec.id, { printerId: 'p1', printerName: 'X1C', at: Date.now() });
    const out = await dispatcher.resolveVisual(rec.id, 'taken', '审批员');
    assert.strictEqual(out.released, true, 'taken 真摘闸');
    assert.strictEqual(dispatcher.receiptHold.has('p1'), false, '回执闸清');
    const after = store.get(rec.id);
    assert.ok(after.history.some((h) => /视觉核对判定已取走/.test(h.note || '')), 'history 落视觉判定轨迹');
  }]);

  checks.push(['v134 取件人警告：确认时判有件 → DM 警告确认人（receipt.byId）而非仅申请人', async () => {
    // 用户 A 确认取件（回执落 byId）→ 判有件 → notifyUserDm 应命中 A 的 openId
    const authStore = require('../src/services/authStore');
    const user = authStore.register({ username: 'ackwarn', password: 'test-pass-123', displayName: '确认人甲' });
    authStore.setFeishuOpenId(user.id, 'ou_test-ackwarn-openid');
    const sent = [];
    const botCache = require.resolve('../src/feishu/bot');
    require(botCache);
    require.cache[botCache].exports.sendTextToUser = async (openId, text) => { sent.push({ openId, text }); return {}; };
    const rec = store.create({ applicant: '申请人乙', fileName: 'w.3mf', filePath: '/tmp/w.3mf', selection: { temp_class: 't50' }, submittedBy: null });
    for (const st of ['已通过', '排队中', '打印中', '已完成']) store.updateStatus(rec.id, st, `流转→${st}`);
    store.acknowledgeReceipt(rec.id, { displayName: '确认人甲', id: user.id }); // 回执落 byId
    dispatcher.receiptHold.set('p1', rec.id);
    snapResult = { ok: true, path: confirmFile };
    visualImpl.compareWithBaseline = async () => ({ empty: false, diffPct: 20, note: '有件' });
    const ack = await dispatcher.acknowledgeReceipt(rec.id);
    assert.strictEqual(ack.visualPending, true);
    await waitUntil(() => sent.some((s) => s.openId === 'ou_test-ackwarn-openid'), '确认人警告 DM 落定'); // notifyUserDm setImmediate 异步
    const warn = sent.find((s) => s.openId === 'ou_test-ackwarn-openid');
    assert.ok(warn, '确认人收到警告 DM');
    assert.ok(/取件确认警告/.test(warn.text), `text=${warn.text.slice(0, 60)}`);
    assert.ok(/还有件未取走/.test(warn.text), '警告内容含板面有件事实');
    dispatcher.visualPending.delete(rec.id);
    dispatcher.receiptHold.delete('p1');
  }]);

  checks.push(['回执：幂等再回执 held:false', async () => {
    dispatcher.receiptHold.set('p1', 'R-RT-1');
    const ack1 = await dispatcher.acknowledgeReceipt('R-RT-1', { skipVisual: true });
    assert.strictEqual(ack1.held, true);
    assert.strictEqual(dispatcher.matchPrinter({ ...task, fileName: 'part.step' }, [printer]).id, 'p1', '清闸后恢复可选（模型直投）');
    const ack2 = await dispatcher.acknowledgeReceipt('R-RT-1');
    assert.strictEqual(ack2.held, false, '重复回执幂等（闸已真摘）');
  }]);

  checks.push(['回执落档：终态单 receipt+history；非终态 400', async () => {
    const rec = store.create({ applicant: '测试员', fileName: 'a.3mf', filePath: '/tmp/a.3mf', selection: { temp_class: 't50' } });
    assert.throws(() => store.acknowledgeReceipt(rec.id, { displayName: '张三', id: 'u1' }), /只有打完的单/, '排队中单不可回执');
    for (const st of ['已通过', '排队中', '打印中', '已完成']) store.updateStatus(rec.id, st, `测试流转→${st}`);
    const out = store.acknowledgeReceipt(rec.id, { displayName: '张三', id: 'u1' });
    assert.strictEqual(out.receipt.by, '张三');
    assert.ok(out.history.some((h) => /取件回执/.test(h.note || '')), 'history 落回执记录');
    const again = store.acknowledgeReceipt(rec.id, { displayName: '李四', id: 'u2' });
    assert.strictEqual(again.receipt.by, '李四', '重复回执覆盖为最新');
  }]);

  checks.push(['状态落盘：receiptHold 进 statePayload 且可恢复', async () => {
    dispatcher.receiptHold.set('p2', 'R-RT-2');
    const payload = JSON.parse(JSON.stringify(dispatcher.statePayload()));
    assert.ok(payload.receiptHold.some(([pid, rid]) => pid === 'p2' && rid === 'R-RT-2'), 'payload 含闸');
    dispatcher.receiptHold.delete('p2');
  }]);

  // ============ v158b 拆键修复锚：重判节奏（自动放行主力）与 DM 节流解耦 ============
  checks.push(['v158b 拆键：DM 已节流（lastRemindAt 刚打过）但重判超 30min → 仍重拍（自动放行不被 1h 拖慢）', async () => {
    // 注：sweepVisualPending 归属复核用 Number(printerId) 查闸——桩 id 必须是数字
    dispatcher.receiptHold.set(7, 'R-RK-1');
    dispatcher.visualPending.set('R-RK-1', {
      printerId: 7, printerName: 'X1C',
      at: Date.now() - 40 * 60 * 1000, // 确认已 40 分钟（>2min 首拍门）
      remindCount: 1,
      lastRemindAt: Date.now() - 10 * 60 * 1000, // 10 分钟前刚 DM 过（1h 节流内）
      lastRecheckAt: Date.now() - 31 * 60 * 1000, // 重判 31 分钟前（>30min 门槛）
    });
    snapResult = { ok: true, path: confirmFile };
    visualImpl.hasBaseline = () => false; // 无基准 → 重拍后进灰区，不触发放行/DM
    const callsBefore = snapCalls.length;
    dispatcher.sweepVisualPending();
    await waitUntil(() => snapCalls.length > callsBefore, '重判重拍');
    assert.ok(snapCalls.length > callsBefore, '重判 31min 后必须重拍（v158 回归：1h DM 节流不得拖慢重判）');
    const p = dispatcher.visualPending.get('R-RK-1');
    assert.ok(Math.abs(p.lastRecheckAt - Date.now()) < 5000, 'lastRecheckAt 已刷新');
    assert.strictEqual(p.remindCount, 1, 'DM 节流内不加 remindCount（拆键后 DM 名额不烧在重判轮）');
    dispatcher.visualPending.delete('R-RK-1');
    dispatcher.receiptHold.delete(7);
  }]);

  checks.push(['v158b 拆键：重判刚过（lastRecheckAt 新）+ DM 超 1h → 只因 DM 进轮（通知节流独立生效）', async () => {
    dispatcher.receiptHold.set(7, 'R-RK-2');
    dispatcher.visualPending.set('R-RK-2', {
      printerId: 7, printerName: 'X1C',
      at: Date.now() - 3 * 60 * 60 * 1000,
      remindCount: 1,
      lastRemindAt: Date.now() - 61 * 60 * 1000, // DM 61 分钟前（>1h）
      lastRecheckAt: Date.now() - 5 * 60 * 1000, // 重判 5 分钟前（30min 内）
    });
    snapResult = { ok: true, path: confirmFile };
    visualImpl.hasBaseline = () => false;
    dispatcher.sweepVisualPending();
    await waitUntil(() => { const q = dispatcher.visualPending.get('R-RK-2'); return q && q.remindCount === 2; }, 'DM-only 轮 remindCount 自增');
    const p = dispatcher.visualPending.get('R-RK-2');
    assert.strictEqual(p.remindCount, 2, 'DM 超节流窗口 → remindCount 自增（DM-only 轮，非重判驱动）');
    assert.ok(Math.abs(p.lastRecheckAt - Date.now()) < 5000, '进轮刷新 lastRecheckAt（DM 轮顺势重判，板空即提前放行）');
    dispatcher.visualPending.delete('R-RK-2');
    dispatcher.receiptHold.delete(7);
  }]);

  for (const [name, fn] of checks) {
    try { await fn(); console.log(`✓ ${name}`); pass++; }
    catch (err) { console.error(`✗ ${name}\n  ${err.message}`); fail++; }
  }
  console.log(`\n取件回执闸单测: ${pass} 通过 / ${fail} 失败`);
  if (fail) process.exit(1);
}
main().catch((err) => { console.error(err); process.exit(1); });
