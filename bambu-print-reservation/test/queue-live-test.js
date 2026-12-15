/**
 * 排队单实况接线测试（v169）：index.html 排队区 join window.__printers 的行内实况
 * （QL 段）+ 队列时间带排队段 tooltip 实况 + chatService /print-status 故障可见性
 * （hms/printError 人话 + stateStale 失联标注）。
 * 静态锚 + 抽帧行为断言（new Function 方式，参照 history-render-test.js）——
 * 不 require manager/dispatcher（会真连生产打印机）；errorCodes 为纯数据模块可安全引用。
 * 故障活跃口径两处同源（v62 status.html 二次修：固件取消/失败后不清 print_error，
 * 空闲机残留码不报）+ HMS 24h 时效（ts_unix，status.html hmsTs 口径同源）。
 * 用法：PRINTER_HOSTS='' node test/queue-live-test.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

// v176 前端拆分：QL 段迁 index-list.js——读源=HTML+list 拼接
const idx = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '../public/index-list.js'), 'utf8');
const cs = fs.readFileSync(path.join(__dirname, '../src/services/chatService.js'), 'utf8');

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

// 新鲜 HMS 时间戳（此刻——跨日跑测试不断红）；过期锚用 2020 年恒过期
const pad2 = (n) => String(n).padStart(2, '0');
const NOW = new Date();
const freshTs = `${NOW.getFullYear()}${pad2(NOW.getMonth() + 1)}${pad2(NOW.getDate())}${pad2(NOW.getHours())}${pad2(NOW.getMinutes())}${pad2(NOW.getSeconds())}`;

// ---------- ① index.html QL 段抽帧（queueLiveBrief 真值表） ----------
const qlStart = idx.indexOf('/* ===== v169 排队单所在机实况');
const qlEnd = idx.indexOf('===== /QL 段');
assert.ok(qlStart > 0 && qlEnd > qlStart, 'index.html 必须有 QL 段（排队单实况——v169）');
const qlSeg = idx.slice(qlStart, qlEnd + '===== /QL 段 ===== */'.length);
const qlFns = new Function('Date', qlSeg + '\nreturn { queueLiveBrief, qlHmsText, qlPrintErrorText };')(Date);

check('QL 行为：打印中机拼「机名 状态 进度%·剩 Nmin·喷嘴 T°C」（任务卡例句口径）', () => {
  const r = qlFns.queueLiveBrief({ name: 'P1S', status: '打印中', displayStatus: '打印中', progress: 42.4, remainingMinutes: 18, nozzleTemp: 220 });
  assert.strictEqual(r.brief, 'P1S 打印中 42%·剩 18min·喷嘴 220°C');
});

check('QL 行为：失联机（stateStale）不渲染——过期数据不误导排队者', () => {
  assert.strictEqual(qlFns.queueLiveBrief({ name: 'H2D', status: '打印中', stateStale: true, progress: 42, nozzleTemp: 220 }), null);
});

check('QL 行为：机不在列表（join 不中）不渲染', () => {
  assert.strictEqual(qlFns.queueLiveBrief(undefined), null);
  assert.strictEqual(qlFns.queueLiveBrief(null), null);
});

check('QL 行为 v183：HMS 半截码 131073 降级为「耗材/挤出异常，以现场为准」——不再单押断料', () => {
  // 曼波 2026-12-15 纠正「哪是断料啊，是炒面后手动停机」：0002-0001 是级别-ID 尾巴，
  // 0700 断料 / 0300-0900 挤出过载（炒面卡料）同尾——半截码不给定论
  const r = qlFns.queueLiveBrief({ name: 'X1C', status: '打印中', hms: [{ code: 131073 }], progress: 30, nozzleTemp: 220 });
  assert.ok(r.fault.includes('以现场为准'), '半截码必须降级: ' + r.fault);
  assert.ok(!r.fault.includes('耗材用尽（AMS'), '不得单押断料');
  assert.ok(!r.fault.includes('131073'), '不得复述原始码');
});

check('QL 行为 v183：HMS 全码 attr/code 双字段命中 LiDAR 镜头脏（X1C 2026-12-15 实值）', () => {
  const r = qlFns.queueLiveBrief({ name: 'X1C', status: '打印中', hms: [{ attr: 201326848, code: 65540 }], progress: 10, nozzleTemp: 200 });
  assert.ok(r.fault.includes('LiDAR'), '全码应命中镜头脏: ' + r.fault);
});

check('QL 行为：未知 HMS 码走段级人话兜底（不甩原始码）', () => {
  const r = qlFns.queueLiveBrief({ name: 'X1C', status: '打印中', hms: [{ attr: 3, code: 999999999 }], progress: 10 });
  assert.ok(r.fault.length > 0 && !/\d{6,}/.test(r.fault), '段级兜底不给长原始码');
});

check('QL 行为：等取件显示态透出 + 喷嘴室温不显示（≥45°C 门限）', () => {
  const r = qlFns.queueLiveBrief({ name: 'P1S', status: '空闲', displayStatus: '等取件', nozzleTemp: 25 });
  assert.strictEqual(r.brief, 'P1S 等取件');
  assert.ok(!r.brief.includes('喷嘴'), '室温喷嘴不凑噪音');
});

check('QL 行为：空闲机残留 printError/HMS 不报（v62 二次修口径——固件不清码）', () => {
  const r = qlFns.queueLiveBrief({ name: 'P1S', status: '空闲', printError: 50348044, hms: [{ attr: 0x0300, code: 0x8001, ts_unix: freshTs }] });
  assert.strictEqual(r.fault, '', '空闲机残留码不吓人（活跃闸）');
});

check('QL 行为：HMS 超 24h 时效不报（status.html hmsTs 口径同源）', () => {
  const r = qlFns.queueLiveBrief({ name: 'H2D', status: '打印中', hms: [{ code: 131073, ts_unix: '20200101000000' }], progress: 30 });
  assert.strictEqual(r.fault, '', '超 24h 历史 HMS 不当活跃故障报');
});

check('QL 行为：故障有在打痕迹（activeTask）→ printError 段级人话兜底可见', () => {
  const r = qlFns.queueLiveBrief({ name: 'A1', status: '故障', activeTask: { recordId: 'R1' }, progress: 0, printError: 83902535 });
  assert.ok(r.fault.includes('文件/口径/存储类报错'), 'printError 0x05 段必须给人话方向');
});

// ---------- ② index.html 排队区接线静态锚 ----------
check('静态锚：排队单行内 join __printers（assignedPrinter + queueLiveBrief + 📍 渲染点）', () => {
  assert.ok(idx.includes("r.status === '排队中' && r.assignedPrinter"), '排队实况必须有 assignedPrinter 前置（无指定机不渲染）');
  assert.ok(idx.includes('queueLiveBrief(printers.find(p => p.name === r.assignedPrinter))'), '行内必须从 printers（window.__printers 快照）按打印机名 join 实况');
  assert.ok(idx.includes('📍 ${esc(queueLiveP.brief)}'), '实况段 📍 徽标渲染');
  assert.ok(idx.includes('⚠️ 所在机报错：'), '故障必须红字短句（human-readable）');
  assert.ok(idx.includes('${liveProg}${queueLive}'), '渲染点拼接在 liveProg 之后（打印中/排队中互斥段）');
});

check('静态锚：排队区温度字段进实况段（nozzleTemp + ≥45°C 显示门限）', () => {
  assert.ok(idx.includes('Number(p.nozzleTemp)'), '实况段必须消费 nozzleTemp（/api/printers 工况字段）');
  assert.ok(idx.includes('nz >= 45'), '喷嘴温度必须有 ≥45°C 显示门限（室温不凑噪音）');
});

check('静态锚：队列时间带排队段 tooltip 追加实况（window.__printers join）', () => {
  assert.ok(idx.includes('queueLiveBrief((window.__printers || [])'), '时间带排队段必须 join window.__printers');
  assert.ok(/｜📍 \$\{qLive\.brief\}/.test(idx), '排队段 tooltip 必须追加 📍 实况');
  assert.ok(idx.includes('qLive.fault ? `｜⚠️ ${qLive.fault}`'), '时间带 tooltip 必须带故障短句');
});

// ---------- ③ chatService /print-status 静态锚 ----------
check('静态锚：/print-status 消费 hms/printError（errorCodes 人话）与「机端报错」行', () => {
  assert.ok(cs.includes('function printerErrLine'), 'printerErrLine 必须存在');
  assert.ok(cs.includes('describeHms('), 'HMS 必须接 errorCodes 翻译（describeHms）');
  assert.ok(cs.includes('ec.describe(pe)'), 'printError 必须接 errorCodes 翻译');
  assert.ok(cs.includes('机端报错: '), '必须追加「机端报错:」行');
});

check('静态锚：/print-status 消费 stateStale（失联标注）', () => {
  assert.ok(cs.includes('getApiStates()'), '必须改用 getApiStates 取 stateStale（getAllPrinterStates 无该字段）');
  assert.ok(cs.includes("printer.stateStale ? '（数据已过期，可能失联）'"), '机名行必须带失联尾注');
});

// ---------- ④ chatService printerErrLine 抽帧行为 ----------
const errStart = cs.indexOf('/** v169 机端报错人话行');
assert.ok(errStart > 0, 'chatService 必须有 printerErrLine 段（v169 注释锚）');
let errEnd = -1;
for (const mark of ["  return '';\r\n}\r\n", "  return '';\n}\n"]) { // 行尾双形态：chatService 现为 CRLF 主导
  const i = cs.indexOf(mark, errStart);
  if (i > 0) { errEnd = i + mark.length; break; }
}
assert.ok(errEnd > errStart, 'printerErrLine 段终点锚必须存在');
const errFns = new Function('require', 'Date', cs.slice(errStart, errEnd) + '\nreturn { printerErrLine };')
  ((p) => require(path.join(__dirname, '../src/services/errorCodes')), Date);

check('CS 行为：活动打印 + HMS 断料码 → 人话 + 行动建议（v155i 实案形态；v183 起降级文案）', () => {
  const out = errFns.printerErrLine({ status: '打印中', hms: [{ code: 131073 }], printError: 0 });
  // v183：'0002-000X' 半截码无法区分断料 vs 炒面卡料——文案改「以现场为准」+ 看完整码
  assert.ok(out.includes('以现场为准'), '半截码必须给降级人话: ' + out);
  assert.ok(out.includes('续打') || out.includes('换料') || out.includes('重打'), '降级文案必须带行动建议');
});

check('CS 行为：空闲机残留码不报（活跃闸——v62 二次修口径）', () => {
  assert.strictEqual(errFns.printerErrLine({ status: '空闲', printError: 50348044, hms: [] }), '', '空闲机残留 printError 不报');
  assert.strictEqual(errFns.printerErrLine({ status: '故障', progress: 0, printError: 50348044, hms: [] }), '', '静止残留 FAILED（无在打痕迹）不报');
});

check('CS 行为：故障有在打痕迹 + printError 口径码 → 精确翻译且不甩机读 action 码', () => {
  const out = errFns.printerErrLine({ status: '故障', activeTask: { recordId: 'R1' }, progress: 0, printError: 83902535, hms: [] });
  assert.ok(out.includes('喷嘴口径不匹配'), 'DEC_CODES 83902535 必须精确翻译');
  assert.ok(!out.includes('no-retry'), '机读 action 码（no-retry）不得拼进人话');
});

check('CS 行为：HMS 超 24h 不报、新鲜 HMS 报（v183 起降级文案）', () => {
  assert.strictEqual(errFns.printerErrLine({ status: '打印中', hms: [{ code: 131073, ts_unix: '20200101000000' }], printError: 0 }), '', '超 24h 历史 HMS 不当活跃故障');
  assert.ok(errFns.printerErrLine({ status: '打印中', hms: [{ code: 131073, ts_unix: freshTs }], printError: 0 }).includes('以现场为准'), '新鲜 HMS 正常报（v183 降级文案）');
});

check('CS 行为：HMS 全码（v183）→ LiDAR 镜头脏人话 + 全码展示（X1C 实案形态）', () => {
  const out = errFns.printerErrLine({ status: '打印中', hms: [{ attr: 201326848, code: 65540 }], printError: 0 });
  assert.ok(out.includes('LiDAR'), '全码命中必须给 LiDAR 人话: ' + out);
  assert.ok(out.includes('0C00-0100-0001-0004'), '文案必须附带 16 位全码');
  assert.ok(out.includes('酒精'), '全码命中必须带清洁行动建议');
});

check('CS 行为：未知 HMS 码 → 原始码 + 看屏引导（任务卡「翻译或原始码」口径）', () => {
  const out = errFns.printerErrLine({ status: '打印中', hms: [{ attr: 3, code: 999999999 }], printError: 0 });
  assert.ok(out.startsWith('HMS 999999999'), '未知码保留原始值');
  assert.ok(out.includes('看打印机屏幕'), '未知码必须引导看屏');
});

check('CS 行为：小值 code 不被 describeHmsDecimal 0200 段 fallback 误判断料', () => {
  const out = errFns.printerErrLine({ status: '打印中', hms: [{ attr: 3735928559, code: 1 }], printError: 0 });
  assert.ok(!out.includes('耗材用尽'), 'code=1 不是断料——单字段拆位 fallback 只认 >0xffff 位图形态');
});

console.log(`\nqueue-live-test: ${pass} 断言${failures ? `，${failures} 红` : '全过'}`);
process.exit(failures > 0 ? 1 : 0);
