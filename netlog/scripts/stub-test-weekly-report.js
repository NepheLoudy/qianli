/**
 * 离线桩测试 · weeklyReport（v22，2026-12-18）：
 *   ①cron：5/6 字段解析、字段语法（步进/区间/列表/越界拒绝）、下一次命中（跨周/
 *     跨月/Vixie dom-dow 并/不可能日程）、命中时刻本身严格大于 from
 *   ②聚合边界（任务卡点名四项）：零断网周 / 跨周窗口（上周延续+窗口外排除）/
 *     心跳缺失降级 / 时长计算（含进行中断网截断估算、进程重启并段）
 *   ③聚合口径：出口 IP（变化计数+最近出口+兜底）、复活成功率、其它事件、当前状态
 *   ④渲染：卡片文本断言（数据不完整标注/零断网/仍在断开/跨周延续）
 *   ⑤factory：IO 注入（build/dryRun 不发送/实发/读失败降级/发送失败抛错）
 *   ⑥quietHours gateTask：窗口外直跑 / 窗口内积压+去重 / 冲刷重跑 / 失败重试上限 /
 *     启动过点即补冲刷（initQuietHoursFlush）
 * 外部依赖全部注入；quietHours 用 env 按当前上海小时构造窗口（START=H、END=H+1
 * → 必在窗口内；START=H+2 → 必在窗外），零真实网络副作用。
 * 用法：node scripts/stub-test-weekly-report.js
 */
const path = require('path');
const fs = require('fs');
const os = require('os');

const ROOT = path.join(__dirname, '..');
const WR_PATH = path.join(ROOT, 'src', 'weeklyReport.js');
const QH_PATH = path.join(ROOT, 'src', 'quietHours.js');

// 钉死环境（须在 require 之前）：积压文件指向临时目录，防真实 ~/qianli-data 侧漏
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'netlog-weekly-stub-'));

const {
  parseCronField, parseCronExpr, cronNextMs, parseJsonlLines,
  aggregateWeekly, renderWeeklyCard, createWeeklyReporter,
  shanghaiMinuteStamp, fmtDur, OUTAGE_KEYS,
} = require(WR_PATH);

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name} ${extra}`); }
}

// ---- 固定时基：2026-12-14 是周一；NOW = 周一 09:30（Asia/Shanghai）----
const CST = (y, mo, d, h, mi) => Date.UTC(y, mo - 1, d, h - 8, mi); // 上海墙上钟 → epoch
const NOW = CST(2026, 12, 14, 9, 30);
const W0 = NOW - 7 * 24 * 3600 * 1000; // 上周一 09:30（窗口起点）
const DAY_MS = 86400000;
const st = (ts, lan = true, wan = true, traffic = true, egressIp = '') => ({ ts, type: 'state', lan, wan, traffic, egressIp });
const ev = (ts, event, detail = '') => ({ ts, type: 'event', event, detail });
/** 窗口内均匀状态行（步距默认 5 分钟 → 覆盖率完整口径） */
function stateSpan(startTs, endTs, stepMs = 5 * 60 * 1000, patch = {}) {
  const out = [];
  for (let t = startTs; t <= endTs; t += stepMs) out.push(st(t, patch.lan, patch.wan, patch.traffic, patch.egressIp || ''));
  return out;
}
const jsonlOf = (lines) => lines.map((l) => JSON.stringify(l)).join('\n') + '\n';

(async () => {
  // ============================================================
  // 1. cron 字段解析
  // ============================================================
  console.log('\n== 1. cron 字段解析 ==');
  check('分钟 * 全集', parseCronField('*', 0, 59).size === 60);
  check('分钟 */15 = 0,15,30,45', [...parseCronField('*/15', 0, 59)].sort((a, b) => a - b).join(',') === '0,15,30,45');
  check('区间 5-10 六个值', [...parseCronField('5-10', 0, 59)].length === 6);
  check('区间步进 5-10/2 = 5,7,9', [...parseCronField('5-10/2', 0, 59)].sort((a, b) => a - b).join(',') === '5,7,9');
  check('列表 0,30', parseCronField('0,30', 0, 59).size === 2);
  check('a/n = 5,15,...,55（Vixie 语义）', [...parseCronField('5/10', 0, 59)].sort((a, b) => a - b).join(',') === '5,15,25,35,45,55');
  check('dow 7 归一到 0（表达式层）', parseCronExpr('0 0 * * 7') !== null && parseCronExpr('0 0 * * 7').dow.has(0));
  check('非法：步进 0', parseCronField('*/0', 0, 59) === null);
  check('非法：区间倒置 10-5', parseCronField('10-5', 0, 59) === null);
  check('非法：越界 60 分', parseCronField('60', 0, 59) === null);
  check('非法：非数字', parseCronField('abc', 0, 59) === null);

  // ============================================================
  // 2. cron 表达式（5/6 字段）
  // ============================================================
  console.log('\n== 2. cron 表达式 ==');
  const c6 = parseCronExpr('0 30 9 * * 1'); // 6 字段（任务卡默认）：秒 0 → 周一 09:30
  check('6 字段默认表达式有效', !!c6);
  check('6 字段：minute=30', c6 && c6.minute.has(30) && c6.minute.size === 1);
  check('6 字段：hour=9', c6 && c6.hour.has(9) && c6.hour.size === 1);
  check('6 字段：dow=周一', c6 && c6.dow.has(1));
  check('6 字段：dom 未受限 / dow 受限', c6 && c6.domRestricted === false && c6.dowRestricted === true);
  const c5 = parseCronExpr('30 9 * * 1'); // 5 字段同义
  check('5 字段同义有效', !!c5 && c5.minute.has(30) && c5.hour.has(9));
  check('非法：6 字段秒非 0', parseCronExpr('15 30 9 * * 1') === null);
  check('非法：字段数 4 / 7', parseCronExpr('30 9 * *') === null && parseCronExpr('0 30 9 * * 1 1') === null);
  check('非法：语法', parseCronExpr('30 9 * * abc') === null);

  // ============================================================
  // 3. cronNextMs 下一次命中
  // ============================================================
  console.log('\n== 3. cronNextMs ==');
  check('默认：周三午前 → 本周一 09:30', cronNextMs('0 30 9 * * 1', CST(2026, 12, 9, 8, 0)) === CST(2026, 12, 14, 9, 30));
  check('默认：周三午后 → 下周一 09:30', cronNextMs('0 30 9 * * 1', CST(2026, 12, 9, 15, 0)) === CST(2026, 12, 14, 9, 30));
  check('默认：命中时刻本身 → 下一周（严格大于）', cronNextMs('0 30 9 * * 1', CST(2026, 12, 14, 9, 30)) === CST(2026, 12, 21, 9, 30));
  check('5 字段同义同结果', cronNextMs('30 9 * * 1', CST(2026, 12, 9, 8, 0)) === CST(2026, 12, 14, 9, 30));
  check('周五 09:31 → 下周一 09:30', cronNextMs('0 30 9 * * 1', CST(2026, 12, 11, 9, 31)) === CST(2026, 12, 14, 9, 30));
  check('每 15 分钟：12:07 → 12:15', cronNextMs('*/15 * * * *', CST(2026, 12, 14, 12, 7)) === CST(2026, 12, 14, 12, 15));
  check('小时列表 6,18：07:00 → 当天 18:00', cronNextMs('0 6,18 * * *', CST(2026, 12, 14, 7, 0)) === CST(2026, 12, 14, 18, 0));
  check('小时列表 6,18：19:00 → 次日 06:00', cronNextMs('0 6,18 * * *', CST(2026, 12, 14, 19, 0)) === CST(2026, 12, 15, 6, 0));
  check('月日约束：12-18 → 次年 01-01 00:00', cronNextMs('0 0 1 1 *', CST(2026, 12, 18, 10, 0)) === CST(2027, 1, 1, 0, 0));
  check('不可能日程（2 月 30 日）→ null', cronNextMs('0 9 30 2 *', NOW) === null);
  check('非法表达式 → null', cronNextMs('not a cron', NOW) === null);
  check('Vixie dom/dow 并：周三 10:00 → 周四 09:30（dom=15 已过取 dow）',
    cronNextMs('30 9 15 * 4', CST(2026, 12, 16, 10, 0)) === CST(2026, 12, 17, 9, 30));

  // ============================================================
  // 4. parseJsonlLines 容错
  // ============================================================
  console.log('\n== 4. parseJsonlLines ==');
  const sample = `${JSON.stringify(st(1000))}\n${JSON.stringify(ev(2000, 'wan_down'))}\n损坏半截行\n\n${JSON.stringify(st(3000, false))}\n`;
  const parsed = parseJsonlLines(sample);
  check('有效行 3 条、跳损坏/空行', parsed.length === 3);
  check('ts 升序', parsed[0].ts === 1000 && parsed[2].ts === 3000);
  check('空 / null 输入 → []', parseJsonlLines('').length === 0 && parseJsonlLines(null).length === 0);
  check('无 ts 行丢弃', parseJsonlLines('{"type":"state"}').length === 0);

  // ============================================================
  // 5. 聚合：零断网周
  // ============================================================
  console.log('\n== 5. 聚合：零断网周 ==');
  const s0 = aggregateWeekly(stateSpan(W0, NOW), { windowStart: W0, windowEnd: NOW });
  check('三维度 downs 全 0', OUTAGE_KEYS.every((k) => s0.outages[k].downs === 0));
  check('三维度 totalMs 全 0', OUTAGE_KEYS.every((k) => s0.outages[k].totalMs === 0));
  check('longest 全 null', OUTAGE_KEYS.every((k) => s0.outages[k].longest === null));
  check('egress 变化 0', s0.egress.changes === 0);
  check('复活 starts 0（successRate null）', s0.revive.starts === 0 && s0.revive.successRate === null);
  check('覆盖率完整（ratio=1）', s0.coverage.complete === true && s0.coverage.ratio === 1);
  check('当前状态取尾行', s0.current && s0.current.ts === NOW && s0.current.lan === true);

  // ============================================================
  // 6. 聚合：断网区间与时长计算
  // ============================================================
  console.log('\n== 6. 聚合：断网区间与时长 ==');
  const tLanDown = CST(2026, 12, 8, 3, 0), tLanUp = tLanDown + 5 * 60 * 1000;   // lan 5 分钟
  const tWanDown = CST(2026, 12, 9, 10, 0), tWanUp = tWanDown + 41 * 60 * 1000; // wan 41 分钟
  const tTraDown = CST(2026, 12, 10, 22, 0), tTraUp = tTraDown + 90 * 1000;     // traffic 90s
  const s6 = aggregateWeekly([
    ...stateSpan(W0, NOW),
    ev(tLanDown, 'lan_down'), ev(tLanUp, 'lan_up'),
    ev(tWanDown, 'wan_down'), ev(tWanUp, 'wan_up'),
    ev(tTraDown, 'traffic_down'), ev(tTraUp, 'traffic_up'),
  ], { windowStart: W0, windowEnd: NOW });
  check('lan downs=1、totalMs=5 分钟', s6.outages.lan.downs === 1 && s6.outages.lan.totalMs === 5 * 60 * 1000);
  check('wan downs=1、totalMs=41 分钟', s6.outages.wan.downs === 1 && s6.outages.wan.totalMs === 41 * 60 * 1000);
  check('traffic downs=1、totalMs=90s', s6.outages.traffic.downs === 1 && s6.outages.traffic.totalMs === 90 * 1000);
  check('全维度最长=wan 41 分钟', s6.outages.wan.longestMs === 41 * 60 * 1000
    && s6.outages.wan.longestMs >= s6.outages.lan.longestMs && s6.outages.wan.longestMs >= s6.outages.traffic.longestMs);
  check('最长段起止=down→up 原值', s6.outages.wan.longest.startTs === tWanDown && s6.outages.wan.longest.endTs === tWanUp);
  check('最长段非进行中非跨周', s6.outages.wan.longest.ongoing === false && s6.outages.wan.longest.straddle === false);

  // ============================================================
  // 7. 聚合：进行中断网（截至周报时刻仍未恢复）
  // ============================================================
  console.log('\n== 7. 聚合：进行中断网 ==');
  const s7 = aggregateWeekly([
    ...stateSpan(W0, NOW),
    ev(NOW - 6.5 * 3600 * 1000, 'wan_down'), // 周一 03:00 断，未恢复
  ], { windowStart: W0, windowEnd: NOW });
  check('wan downs=1', s7.outages.wan.downs === 1);
  check('ongoing 段存在且 6.5 小时', s7.outages.wan.ongoing && Math.abs(s7.outages.wan.ongoing.ms - 6.5 * 3600 * 1000) < 1000);
  check('totalMs 按窗口截断=6.5 小时', Math.abs(s7.outages.wan.totalMs - 6.5 * 3600 * 1000) < 1000);
  check('longest.ongoing=true 且 endTs=窗口终点', s7.outages.wan.longest.ongoing === true && s7.outages.wan.longest.endTs === NOW);

  // ============================================================
  // 8. 聚合：跨周窗口（上周延续 + 窗口外整段排除）
  // ============================================================
  console.log('\n== 8. 聚合：跨周窗口 ==');
  const s8 = aggregateWeekly([
    ...stateSpan(W0, NOW),
    ev(W0 - 10 * 60 * 1000, 'wan_down'), ev(W0 + 5 * 60 * 1000, 'wan_up'), // 跨周延续：只计窗口内 5 分钟
    ev(W0 - 3 * DAY_MS, 'lan_down'), ev(W0 - 3 * DAY_MS + 2 * 3600 * 1000, 'lan_up'), // 窗口外整段：不计
  ], { windowStart: W0, windowEnd: NOW });
  check('跨周延续 wan downs=1', s8.outages.wan.downs === 1);
  check('跨周延续只计窗口内 5 分钟', s8.outages.wan.totalMs === 5 * 60 * 1000);
  check('跨周标记 straddling=1', s8.outages.wan.straddling === 1);
  check('跨周段 longest.straddle=true 且 startTs 裁剪到窗口起点',
    s8.outages.wan.longest.straddle === true && s8.outages.wan.longest.startTs === W0);
  check('窗口外整段不计（lan 全 0）', s8.outages.lan.downs === 0 && s8.outages.lan.totalMs === 0);

  // ============================================================
  // 9. 聚合：进程重启并段（down,down,up）
  // ============================================================
  console.log('\n== 9. 聚合：进程重启并段 ==');
  const tA = NOW - 2 * 3600 * 1000;
  const s9 = aggregateWeekly([
    ...stateSpan(W0, NOW),
    ev(tA, 'wan_down'), ev(tA + 3600 * 1000, 'wan_down'), ev(tA + 90 * 60 * 1000, 'wan_up'),
  ], { windowStart: W0, windowEnd: NOW });
  check('并段 downs=1（连续 down 合并）', s9.outages.wan.downs === 1);
  check('并段 totalMs=90 分钟（首 down → up）', s9.outages.wan.totalMs === 90 * 60 * 1000);
  check('并段 mergeDowns=1（留痕）', s9.outages.wan.longest.mergeDowns === 1);

  // ============================================================
  // 10. 聚合：出口 IP / 复活 / 其它事件
  // ============================================================
  console.log('\n== 10. 聚合：出口 IP / 复活 / 其它事件 ==');
  const s10 = aggregateWeekly([
    ...stateSpan(W0, W0 + DAY_MS, 15 * 60 * 1000, { egressIp: '222.178.10.1' }),
    ...stateSpan(W0 + DAY_MS, NOW, 15 * 60 * 1000, { egressIp: '222.178.99.2' }),
    ev(W0 + 2 * 3600 * 1000, 'egress_ip_changed', 'a → b'),
    ev(W0 + 3 * 3600 * 1000, 'egress_ip_changed', 'b → c'),
    ev(W0 + 4 * 3600 * 1000, 'revive_start'), ev(W0 + 4 * 3600 * 1000 + 60000, 'revive_success'),
    ev(W0 + 5 * 3600 * 1000, 'revive_start'), ev(W0 + 5 * 3600 * 1000 + 60000, 'revive_success'),
    ev(W0 + 6 * 3600 * 1000, 'revive_start'), ev(W0 + 6 * 3600 * 1000 + 60000, 'revive_exhausted'),
    ev(W0 + 7 * 3600 * 1000, 'account_demoted'), ev(W0 + 8 * 3600 * 1000, 'wan_restricted', 'x'),
  ], { windowStart: W0, windowEnd: NOW });
  check('egress 变化 2 次', s10.egress.changes === 2);
  check('最近出口=窗口尾行 IP', s10.egress.lastIp === '222.178.99.2');
  check('复活触发 3 / 成功 2 / 用尽 1', s10.revive.starts === 3 && s10.revive.successes === 2 && s10.revive.exhausted === 1);
  check('复活成功率 67%', s10.revive.successRate === 67);
  check('其它事件计数', s10.otherEvents.account_demoted === 1 && s10.otherEvents.wan_restricted === 1);
  check('翻转痕迹不计入其它事件', !('wan_down' in s10.otherEvents) && !('lan_up' in s10.otherEvents));
  check('15 分钟心跳行距口径=覆盖率完整', s10.coverage.complete === true);
  const s10b = aggregateWeekly([
    ...stateSpan(W0, NOW, 15 * 60 * 1000),
    st(NOW + 60 * 1000, true, true, true, '1.2.3.4'), // 窗口后 1 分钟的尾行
  ], { windowStart: W0, windowEnd: NOW });
  check('窗口内无 IP 兜底全量尾行', s10b.egress.lastIp === '1.2.3.4');

  // ============================================================
  // 11. 聚合：心跳缺失降级（覆盖率）
  // ============================================================
  console.log('\n== 11. 聚合：心跳缺失降级 ==');
  const holeStart = CST(2026, 12, 12, 0, 0), holeEnd = CST(2026, 12, 12, 6, 0); // 挖周六 0~6 点的洞
  const withHole = stateSpan(W0, NOW, 60 * 1000).filter((l) => l.ts < holeStart || l.ts > holeEnd);
  const s11 = aggregateWeekly(withHole, { windowStart: W0, windowEnd: NOW });
  check('缺数据 complete=false（最大空洞判据命中）', s11.coverage.complete === false);
  check('缺数据 ratio≈(168-6)/168', Math.abs(s11.coverage.ratio - (168 - 6) / 168) < 0.01);
  check('最大空洞 ≈6 小时', Math.abs(s11.coverage.maxGapMs - 6 * 3600 * 1000) < 5 * 60 * 1000);
  check('missingMs≈6 小时', Math.abs(s11.coverage.missingMs - 6 * 3600 * 1000) < 10 * 60 * 1000);
  check('缺失行数计入 inWindow', s11.lines.inWindow === withHole.length);
  const s11b = aggregateWeekly(stateSpan(W0 + 3 * DAY_MS, NOW, 60 * 1000), { windowStart: W0, windowEnd: NOW });
  check('窗口中途上线 startsLate=true', s11b.coverage.startsLate === true);
  check('窗口中途上线 complete=false', s11b.coverage.complete === false);
  const s11c = aggregateWeekly([], { windowStart: W0, windowEnd: NOW });
  check('无数据 noData=true / complete=false', s11c.coverage.noData === true && s11c.coverage.complete === false);

  // ============================================================
  // 12. 渲染：卡片文本
  // ============================================================
  console.log('\n== 12. 渲染：卡片文本 ==');
  const card6 = renderWeeklyCard(s6);
  check('标题含周报与窗口（上海钟分钟精度）', card6.startsWith('[netlog] 网络稳定性周报（2026-12-07 09:30 → 2026-12-14 09:30）'));
  check('断网次数三维度', card6.includes('断网次数：lan 1 次 / wan 1 次 / traffic 1 次'));
  check('累计断网行', card6.includes('累计断网：lan 5 分钟 / wan 41 分钟 / traffic 90s'));
  check('最长单次=wan 41 分钟', card6.includes('最长单次断网：wan 41 分钟（2026-12-09 10:00 → 2026-12-09 10:41）'));
  check('出口 IP 行', card6.includes('出口 IP：本周变化 0 次'));
  check('复活无事件行', card6.includes('eportal 复活：本周无复活事件'));
  check('数据覆盖完整行', card6.includes('数据覆盖：100%（数据完整）'));
  const card0 = renderWeeklyCard(s0);
  check('零断网周全周零断网标记', card0.includes('全周零断网'));
  check('零断网周最长单次=无', card0.includes('最长单次断网：无'));
  const card7 = renderWeeklyCard(s7);
  check('进行中断网点名行', card7.includes('仍在断开（截至周报时刻，按时点截断估算）：wan 6.5 小时'));
  const card8 = renderWeeklyCard(s8);
  check('跨周延续标注', card8.includes('自上周延续'));
  const card11 = renderWeeklyCard(s11);
  check('数据不完整标注', card11.includes('⚠ 数据不完整，断网统计可能偏低'));
  const card11c = renderWeeklyCard(s11c);
  check('无数据标注', card11c.includes('本周无数据'));
  const card10 = renderWeeklyCard(s10);
  check('复活统计行（成功率 67%）', card10.includes('eportal 复活：触发 3 次、成功 2 次（成功率 67%）、账号池用尽 1 次'));
  check('其它事件行', card10.includes('其它事件：wan_restricted 1 次、account_demoted 1 次'));
  check('最近出口渲染', card10.includes('最近出口 222.178.99.2'));

  // ============================================================
  // 13. factory：IO 注入（build / dryRun / 实发 / 降级）
  // ============================================================
  console.log('\n== 13. factory：IO 注入 ==');
  {
    const sent = [];
    const warns = [];
    const rep = createWeeklyReporter({
      readFile: () => jsonlOf([...stateSpan(W0, NOW, 15 * 60 * 1000), ev(W0 + 3600 * 1000, 'wan_down'), ev(W0 + 3600 * 1000 + 120000, 'wan_up')]),
      send: async (text) => { sent.push(text); },
      now: () => NOW,
      warn: (m) => warns.push(m),
    });
    const b = await rep.build();
    check('build 聚合+渲染（窗口=now-7d → now）', b.window.startTs === W0 && b.window.endTs === NOW && b.text.includes('断网次数：lan 0 次 / wan 1 次 / traffic 0 次'));
    const dry = await rep.run({ dryRun: true });
    check('dryRun 只返回不发送', dry.sent === false && sent.length === 0 && dry.text === b.text);
    const wet = await rep.run({ dryRun: false });
    check('实发调用 send 且文本一致', wet.sent === true && sent.length === 1 && sent[0] === b.text);
    // 读失败降级：按空数据聚合（warn 留痕，不崩）
    const rep2 = createWeeklyReporter({ readFile: () => { throw new Error('模拟读失败'); }, send: async () => {}, now: () => NOW, warn: (m) => warns.push(m) });
    const b2 = await rep2.build();
    check('读失败降级：noData 卡片', b2.stats.coverage.noData === true);
    check('读失败 warn 留痕', warns.some((w) => w.includes('模拟读失败')));
    // 发送失败：抛错给装配层（catch+warn 口径）
    const rep3 = createWeeklyReporter({ readFile: () => jsonlOf(stateSpan(W0, NOW, 15 * 60 * 1000)), send: async () => { throw new Error('模拟发送失败'); }, now: () => NOW, warn: () => {} });
    let threw = null;
    try { await rep3.run(); } catch (err) { threw = err; }
    check('发送失败抛错（装配层 catch 兜底）', threw && threw.message.includes('模拟发送失败'));
  }

  // ============================================================
  // 14. quietHours：闸门
  // ============================================================
  console.log('\n== 14. quietHours 闸门 ==');
  const shHour = () => new Date(Date.now() + 8 * 3600 * 1000).getUTCHours(); // 当前上海小时
  const qhLoad = (env) => {
    for (const [k, v] of Object.entries(env)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    delete require.cache[require.resolve(QH_PATH)];
    return require(QH_PATH);
  };
  const bl = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')).items || []; } catch { return []; } };

  // 14a 窗口外：gateTask 直接执行
  {
    const H = shHour();
    const fileA = path.join(TMP, 'qh-a.json');
    const qh = qhLoad({ QUIET_HOURS_START: String((H + 2) % 24), QUIET_HOURS_END: String((H + 3) % 24), QUIET_HOURS_DISABLED: undefined, QUIET_BACKLOG_FILE: fileA });
    const ran = [];
    const r = await qh.gateTask('weekly-report', 'slot-1', async () => { ran.push(1); return 'ran'; }, '周报');
    check('窗口外直跑（返回值透传）', r === 'ran' && ran.length === 1);
    check('窗口外不落积压', bl(fileA).length === 0);
    check('getStatus 窗口外', qh.getStatus().inQuietHours === false);
  }
  // 14b 窗口内：积压 + 去重 + 冲刷重跑
  {
    const H = shHour();
    const fileB = path.join(TMP, 'qh-b.json');
    const qh = qhLoad({ QUIET_HOURS_START: String(H), QUIET_HOURS_END: String((H + 1) % 24), QUIET_HOURS_DISABLED: undefined, QUIET_BACKLOG_FILE: fileB });
    if (qh.getStatus().inQuietHours) { // 时钟小时翻转护栏（极小概率，跳过则不计入）
      const ran = [];
      const r1 = await qh.gateTask('weekly-report', 'slot-2', async () => { ran.push(1); return 'ran'; }, '周报');
      check('窗口内 deferred（不执行）', r1 && r1.deferred === true && ran.length === 0);
      check('窗口内落积压 1 条（name+fireKey）', bl(fileB).length === 1 && bl(fileB)[0].name === 'weekly-report' && bl(fileB)[0].fireKey === 'slot-2');
      const r2 = await qh.gateTask('weekly-report', 'slot-2', async () => { ran.push(1); return 'ran'; }, '周报');
      check('同槽位去重（已积压 note）', r2 && r2.deferred === true && r2.note === '已积压' && bl(fileB).length === 1);
      await qh.gateTask('weekly-report', 'slot-3', async () => { ran.push(1); return 'ran'; }, '周报');
      check('不同槽位各记一条', bl(fileB).length === 2);
      qh.registerTask('weekly-report', async () => { ran.push('flush'); });
      await qh.runFlush();
      check('冲刷重跑任务（每条各一次）', ran.filter((x) => x === 'flush').length === 2);
      check('冲刷后积压清空', bl(fileB).length === 0);
    } else {
      console.log('  ⚠ 时钟小时恰好翻转，窗口内用例跳过（不计入）');
    }
  }
  // 14c 失败重试上限（3 次后放弃）
  {
    const H = shHour();
    const fileC = path.join(TMP, 'qh-c.json');
    const qh = qhLoad({ QUIET_HOURS_START: String(H), QUIET_HOURS_END: String((H + 1) % 24), QUIET_HOURS_DISABLED: undefined, QUIET_BACKLOG_FILE: fileC });
    if (qh.getStatus().inQuietHours) {
      let attempts = 0;
      qh.registerTask('weekly-report', async () => { attempts += 1; throw new Error(`失败 ${attempts}`); });
      await qh.gateTask('weekly-report', 'slot-f', async () => {}, '周报');
      await qh.runFlush(); // 第 1 次：保留
      check('第 1 次失败保留重试（attempts=1）', bl(fileC).length === 1 && bl(fileC)[0].attempts === 1);
      await qh.runFlush(); // 第 2 次：保留
      check('第 2 次失败保留重试（attempts=2）', bl(fileC).length === 1 && bl(fileC)[0].attempts === 2);
      await qh.runFlush(); // 第 3 次：放弃丢弃
      check('第 3 次失败放弃清空', bl(fileC).length === 0 && attempts === 3);
    } else {
      console.log('  ⚠ 时钟小时恰好翻转，失败重试用例跳过（不计入）');
    }
  }
  // 14d 静默关闭（QUIET_HOURS_DISABLED=1）+ inQuietHours/nextQuietEnd 边界
  {
    const fileD = path.join(TMP, 'qh-d.json');
    const qh = qhLoad({ QUIET_HOURS_DISABLED: '1', QUIET_HOURS_START: undefined, QUIET_HOURS_END: undefined, QUIET_BACKLOG_FILE: fileD });
    check('DISABLED=1 → 不在静默', qh.inQuietHours() === false);
    const ran = [];
    const r = await qh.gateTask('weekly-report', 'slot-4', async () => { ran.push(1); return 'ok'; }, '周报');
    check('DISABLED=1 → gateTask 直跑', r === 'ok' && ran.length === 1);
  }
  {
    const fileE = path.join(TMP, 'qh-e.json');
    const qh = qhLoad({ QUIET_HOURS_START: '2', QUIET_HOURS_END: '9', QUIET_HOURS_DISABLED: undefined, QUIET_BACKLOG_FILE: fileE });
    const at = (h, m) => qh.inQuietHours(new Date(Date.UTC(2026, 11, 14, h - 8, m)));
    check('01:59 不在窗口', at(1, 59) === false);
    check('02:00 在窗口（闭开区间）', at(2, 0) === true);
    check('08:59 在窗口', at(8, 59) === true);
    check('09:00 不在窗口（END 不含）', at(9, 0) === false);
    check('nextQuietEnd=当日 09:00', qh.nextQuietEnd(new Date(Date.UTC(2026, 11, 14, 5 - 8, 0))).getTime() === Date.UTC(2026, 11, 14, 9 - 8, 0));
    check('lastQuietEndTs=昨日 09:00', qh.lastQuietEndTs(new Date(Date.UTC(2026, 11, 14, 5 - 8, 0))) === Date.UTC(2026, 11, 13, 9 - 8, 0));
    const qh2 = qhLoad({ QUIET_HOURS_START: '23', QUIET_HOURS_END: '6', QUIET_HOURS_DISABLED: undefined, QUIET_BACKLOG_FILE: fileE });
    check('跨午夜 23→6：23:30 在窗口', qh2.inQuietHours(new Date(Date.UTC(2026, 11, 14, 23 - 8, 30))) === true);
    check('跨午夜 23→6：05:59 在窗口', qh2.inQuietHours(new Date(Date.UTC(2026, 11, 14, 5 - 8, 59))) === true);
    check('跨午夜 23→6：06:00 出窗口', qh2.inQuietHours(new Date(Date.UTC(2026, 11, 14, 6 - 8, 0))) === false);
    check('跨午夜 23→6：12:00 出窗口', qh2.inQuietHours(new Date(Date.UTC(2026, 11, 14, 12 - 8, 0))) === false);
  }
  // 14e 启动过点即补冲刷（initQuietHoursFlush + 陈旧积压 → 5s 立即补跑）
  {
    const H = shHour();
    const fileF = path.join(TMP, 'qh-f.json');
    const qh = qhLoad({ QUIET_HOURS_START: String(H), QUIET_HOURS_END: String((H + 1) % 24), QUIET_HOURS_DISABLED: undefined, QUIET_BACKLOG_FILE: fileF });
    if (qh.getStatus().inQuietHours) {
      fs.writeFileSync(fileF, JSON.stringify({ items: [{ id: 'old-1', type: 'task', name: 'weekly-report', fireKey: '2026-12-07 09:30', queuedAt: new Date(Date.now() - 26 * 3600 * 1000).toISOString() }] }));
      const ran = [];
      qh.registerTask('weekly-report', async () => { ran.push(1); });
      qh.initQuietHoursFlush(); // 陈旧积压（越过最近 END）→ 5 秒后立即补跑
      await new Promise((r) => setTimeout(r, 6500));
      check('启动过点即补冲刷（5s 定时触发）', ran.length === 1 && bl(fileF).length === 0);
    } else {
      console.log('  ⚠ 时钟小时恰好翻转，启动补冲刷用例跳过（不计入）');
    }
  }
  // 14f 启动无积压：只打日志不落文件
  {
    const H = shHour();
    const fileG = path.join(TMP, 'qh-g.json');
    const qh = qhLoad({ QUIET_HOURS_START: String(H), QUIET_HOURS_END: String((H + 1) % 24), QUIET_HOURS_DISABLED: undefined, QUIET_BACKLOG_FILE: fileG });
    qh.initQuietHoursFlush();
    check('无积压 init 不落积压文件', bl(fileG).length === 0);
    check('getStatus 汇报积压 0', qh.getStatus().backlog === 0);
  }

  // ============================================================
  // 15. 小函数
  // ============================================================
  console.log('\n== 15. 小函数 ==');
  check('fmtDur 90s（<2 分钟按秒）', fmtDur(90 * 1000) === '90s');
  check('fmtDur 119s', fmtDur(119 * 1000) === '119s');
  check('fmtDur 5 分钟', fmtDur(5 * 60 * 1000) === '5 分钟');
  check('fmtDur 41 分钟', fmtDur(41 * 60 * 1000) === '41 分钟');
  check('fmtDur 6.5 小时', fmtDur(6.5 * 3600 * 1000) === '6.5 小时');
  check('fmtDur 26 小时=1.1 天（≥24h 按天，同 offlineGapInfo）', fmtDur(26 * 3600 * 1000) === '1.1 天');
  check('fmtDur 0', fmtDur(0) === '0 分钟');
  check('shanghaiMinuteStamp 分钟精度', shanghaiMinuteStamp(CST(2026, 12, 14, 9, 30)) === '2026-12-14 09:30');

  // ============================================================
  // 收尾
  // ============================================================
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* tmp 清理尽力而为 */ }
  console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
  process.exit(fail > 0 ? 1 : 0);
})().catch((err) => {
  console.error('测试执行异常:', err);
  process.exit(1);
});
