'use strict';
/* v240 管理 UI 三功能 + 全项目审查轮锚
   设计：docs/superpowers/specs/2027-01-01-v240-full-review-round-design.md
   A 判定记录器（F1 后端）/ B DTO 字段锚（F2/F3）/ C 流水线纯函数（F3）/ D 前端与路由静态锚 */
process.env.PLAZA_BITABLE_TABLE_ID = '';
process.env.PRINTER_HOSTS = '';
process.env.PRINTER_ACCESS_CODES = '';
process.env.PRINTER_SERIALS = '';
process.env.PRINTER_NAMES = '';
process.env.PRINTER_MODELS = '';
process.env.QUIET_HOURS_DISABLED = '1';
process.env.VISUAL_ARCHIVE_ENABLED = '0';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

let pass = 0, fail = 0;
const tasks = [];
const t = (name, fn) => tasks.push([name, fn]);
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

console.log('— v240 管理 UI 三功能 —');

// ---------- A 判定记录器 ----------
t('A1 getLastVerdict 未判定过的机为 null；导出口存在', () => {
  const ve = require('../src/services/visualEvidence');
  assert.strictEqual(typeof ve.getLastVerdict, 'function', 'getLastVerdict 已导出');
  assert.strictEqual(ve.getLastVerdict('T-V240-NONE'), null);
});
t('A2 判定链对不存在帧的处置被记录（正常判定或抛错两路都留痕：at 数字 + frame 路径）', async () => {
  const ve = require('../src/services/visualEvidence');
  let threw = false;
  try { await ve.analyzeBedPlate('T-V240-ERR', path.join(__dirname, '__nope_v240__.jpg')); } catch (e) { threw = true; }
  const v = ve.getLastVerdict('T-V240-ERR');
  assert.ok(v && typeof v.at === 'number', '留痕（threw=' + threw + '）');
  assert.ok(/__nope_v240__\.jpg$/.test(String(v.frame)), '帧路径入记录');
  if (threw) assert.ok(typeof v.error === 'string' && v.error.length > 0, '错误信息入记录');
  else assert.ok('empty' in v, '正常判定记录 empty 字段');
});
t('A3 真帧判定后记录 empty/cautious/lowBed/note（回放库 X1C 空板帧）', async () => {
  const ve = require('../src/services/visualEvidence');
  const frame = path.join(__dirname, 'fixtures', 'replay', 'X1C', 'x1c-backglow-empty.jpg');
  if (!fs.existsSync(frame)) { console.log('  (夹具缺失，跳过真帧记录断言)'); return; }
  const before = ve.getLastVerdict('T-V240-OK');
  const verdict = await ve.analyzeBedPlate('T-V240-OK', frame);
  const v = ve.getLastVerdict('T-V240-OK');
  assert.ok(v, '真帧判定留痕');
  assert.strictEqual(v.empty, verdict ? verdict.empty : null, '记录的 empty 与返回值同源');
  assert.strictEqual(typeof v.note, 'string', 'note 入记录');
  assert.ok(v.at >= (before ? before.at : 0), 'at 为时间戳');
});

// ---------- B DTO 字段锚 ----------
t('B1 /api/printers 每机透出 holdAutoReleaseMs（直出模式数据源，键算法与 acceptance sweep 同口径）', () => {
  const mgr = read('src/printer/manager.js');
  assert.ok(mgr.includes('holdAutoReleaseMs:'), 'manager getApiStates 含 holdAutoReleaseMs 字段');
  assert.ok(/HOLD_AUTO_RELEASE_MS_'/.test(mgr), '读 HOLD_AUTO_RELEASE_MS_<机名归一> 键');
  assert.ok(mgr.includes("toUpperCase().replace(/[^A-Z0-9]/g, '')"), '机名归一算法同口径');
});
t('B2 队列快照透出 enqueuedAt（流水线「等了多久」数据源）', () => {
  const settle = read('src/services/dispatch/settle.js');
  const seg = settle.slice(settle.indexOf('proto.getQueueSnapshot = function'), settle.indexOf('proto.getQueueSnapshot = function') + 2600);
  assert.ok(seg.includes('enqueuedAt:'), 'getQueueSnapshot 含 enqueuedAt');
});

// ---------- C 流水线纯函数 ----------
const NOW = 1700000000000;
const MIN = 60000;
function mkInput(over = {}) {
  return Object.assign({
    now: NOW,
    fleet: [
      { id: 1, name: 'H2D', stateStale: false, progress: 10, holdAutoReleaseMs: null },
      { id: 2, name: 'X1C', stateStale: true, holdAutoReleaseMs: null },
    ],
    queue: [
      { applicationNo: 'R-1', recordId: 'R-1', fileName: 'a.3mf', applicant: 'A', assignedPrinter: 'H2D', enqueuedAt: NOW - 30 * MIN, isUrgent: false, holdAt: NOW - 20 * MIN },
      { applicationNo: 'R-2', recordId: 'R-2', fileName: 'b.3mf', applicant: 'B', assignedPrinter: 'X1C', enqueuedAt: NOW - 90 * MIN, isUrgent: true, holdAt: null },
      { applicationNo: 'R-3', recordId: 'R-3', fileName: 'c.3mf', applicant: 'C', assignedPrinter: null, enqueuedAt: NOW - 5 * MIN, isUrgent: false, holdAt: null },
      { applicationNo: 'R-4', recordId: 'R-4', fileName: 'd.3mf', applicant: 'D', assignedPrinter: 'H2D', enqueuedAt: NOW - 200 * MIN, isUrgent: false, holdAt: null },
    ],
    printing: [{ printer: 'H2D', applicationNo: 'R-0', fileName: 'x.3mf', progress: 10, startedAt: NOW - 60 * MIN }],
    holds: [{ printerId: 1, recordId: 'R-0' }],
    holdAt: new Map([[1, NOW - 20 * MIN]]),
    visualPending: ['R-5'],
    storageHold: [],
    givenUp: [{ recordId: 'R-G' }],
  }, over);
}
t('C1 pipelineStages 分桶：排队/等取件闸/打印中/等回执/等视觉/放弃池/离线机', () => {
  const { pipelineStages } = require('../src/services/dispatch/pure');
  const r = pipelineStages(mkInput());
  assert.deepStrictEqual(r.stages, { queued: 4, waitingHold: 1, waitingVisual: 1, printing: 1, receiptHold: 1, givenUp: 1, storageHold: 0, offlinePrinters: 1 });
  assert.strictEqual(r.printing.length, 1);
  assert.strictEqual(r.printing[0].printer, 'H2D');
});
t('C2 滞留 Top：按等时长降序，阻塞归因——机在打/机离线/取件闸/排队中；最多 5 条', () => {
  const { pipelineStages } = require('../src/services/dispatch/pure');
  const r = pipelineStages(mkInput());
  assert.deepStrictEqual(r.stuckTop.map((x) => x.applicationNo), ['R-4', 'R-2', 'R-1', 'R-3']);
  assert.strictEqual(r.stuckTop[0].blocking, '机在打(H2D)');
  assert.strictEqual(r.stuckTop[1].blocking, '机离线');
  assert.ok(/^取件闸\(R-0\)/.test(r.stuckTop[2].blocking), '等取件闸归因带上一单号：' + r.stuckTop[2].blocking);
  assert.strictEqual(r.stuckTop[3].blocking, '排队中');
  assert.strictEqual(r.stuckTop[0].waitedMin, 200);
  assert.strictEqual(r.stuckTop[1].isUrgent, true);
  const many = mkInput({ queue: Array.from({ length: 9 }, (_, i) => ({ applicationNo: 'R-' + i, recordId: 'R-' + i, fileName: 'f' + i, applicant: 'A', assignedPrinter: null, enqueuedAt: NOW - (i + 1) * MIN, isUrgent: false, holdAt: null })) });
  assert.strictEqual(pipelineStages(many).stuckTop.length, 5, '最多 5 条');
});
t('C3 直出倒计时：闸机配 holdAutoReleaseMs 时给出 autoReleaseInMin（已超阈=0）；未配=null', () => {
  const { pipelineStages } = require('../src/services/dispatch/pure');
  const base = pipelineStages(mkInput());
  assert.strictEqual(base.holds[0].autoReleaseMs, null, '未配直出→null');
  assert.strictEqual(base.holds[0].autoReleaseInMin, null);
  const fleet = [{ id: 1, name: 'H2D', stateStale: false, holdAutoReleaseMs: 5 * MIN }, { id: 2, name: 'X1C', stateStale: true }];
  const over = pipelineStages(mkInput({ fleet, holdAt: new Map([[1, NOW - 2 * MIN]]) }));
  assert.strictEqual(over.holds[0].autoReleaseMs, 5 * MIN);
  assert.strictEqual(over.holds[0].autoReleaseInMin, 3, '挂 2 分钟/阈值 5 分钟→剩 3 分钟');
  const past = pipelineStages(mkInput({ fleet }));
  assert.strictEqual(past.holds[0].autoReleaseInMin, 0, '已超阈→0 不为负');
});
t('C4 边界：空输入全零不抛；无 enqueuedAt 的旧快照 waitedMin=null 不产生 NaN', () => {
  const { pipelineStages } = require('../src/services/dispatch/pure');
  const empty = pipelineStages({});
  assert.deepStrictEqual(empty.stages, { queued: 0, waitingHold: 0, waitingVisual: 0, printing: 0, receiptHold: 0, givenUp: 0, storageHold: 0, offlinePrinters: 0 });
  assert.deepStrictEqual(empty.stuckTop, []);
  const noTs = pipelineStages({ now: NOW, fleet: [], queue: [{ applicationNo: 'R-9', recordId: 'R-9', fileName: 'f', applicant: 'A', assignedPrinter: null, isUrgent: false, holdAt: null }], printing: [], holds: [], visualPending: [] });
  assert.strictEqual(noTs.stuckTop[0].waitedMin, null);
  assert.ok(!/NaN/.test(JSON.stringify(noTs)), '输出无 NaN');
});

// ---------- D 前端与路由静态锚 ----------
t('D1 路由：visual-status（读）与 pipeline（读）均挂 requireUser', () => {
  const pr = read('src/routes/printers.js');
  assert.ok(pr.includes("router.get('/:id/visual-status', requireUser()"), 'visual-status 端点在位且鉴权');
  const dr = read('src/routes/dispatch.js');
  assert.ok(dr.includes("router.get('/pipeline', requireUser()"), 'pipeline 端点在位且鉴权');
  const di = dr.indexOf("router.get('/pipeline'");
  const idRoute = dr.indexOf("router.get('/queue/:id");
  assert.ok(idRoute === -1 || di < idRoute, '字面路径段排在任何 :id 路由之前');
});
t('D2 观察台：视觉诊断面板 + 直出徽标 + 一键重定基准（仅 admin）', () => {
  const html = read('public/status.html');
  assert.ok(html.includes('function visualSection('), 'visualSection 在位');
  assert.ok(html.includes('/visual-status'), '面板数据口');
  assert.ok(html.includes('直出模式'), '直出徽标在位');
  assert.ok(html.includes('holdAutoReleaseMs'), '徽标读 DTO 字段');
  assert.ok(html.includes("'empty-baseline'") && html.includes('function rebaseline('), '重定基准按钮走既有 admin 端点');
  const seg = html.slice(html.indexOf('function visualSection('), html.indexOf('function visualSection(') + 6000);
  assert.ok(seg.includes('IS_ADMIN'), '按钮受 IS_ADMIN 门控');
});
t('D3 数据看板：分发流水线卡片', () => {
  const js = read('public/dashboard.js');
  const html = read('public/dashboard.html');
  assert.ok(js.includes('/api/dispatch/pipeline'), '看板拉 pipeline 端点');
  assert.ok(html.includes('分发流水线'), '卡片标题在位');
});

(async () => {
  for (const [name, fn] of tasks) {
    try { await fn(); pass++; console.log('  ✓ ' + name); }
    catch (e) { fail++; console.log('  ✗ ' + name + '  ← ' + e.message); }
  }
  console.log(`\n— v240 管理 UI 三功能：${pass} 通过 / ${fail} 失败 —`);
  process.exit(fail ? 1 : 0);
})();
