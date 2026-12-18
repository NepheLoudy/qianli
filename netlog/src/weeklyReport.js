/**
 * weeklyReport（v22 · 2026-12-18）—— 每周网络稳定性周报
 *
 * 背景：net-log.jsonl 已是「近 7 天网络现场」的完整回放（状态行每轮 + 事件行状态
 * 变化必记），但只有出事时才有通知——需要一张每周一早上的稳定性总览：断了几次网、
 * 累计多久、最长一次、出口 IP 换没换、复活引擎干了多少活、数据全不全。
 *
 * 结构（同仓内 wanGuard/routerWatch 惯例：纯逻辑与 IO 分离）：
 *   - parseJsonlLines / aggregateWeekly / renderWeeklyCard / cron 系列：纯函数（stub 直测）；
 *   - createWeeklyReporter(deps)：注入 readFile/send/now，build() 聚合、run() 发送；
 *     发送失败抛错由装配层 catch+warn（同通知降级口径，不崩进程）。
 *
 * cron：零依赖 5/6 字段（[秒] 分 时 日 月 周，Asia/Shanghai 墙上钟，0/7=周日、1=周一），
 *   支持 * / 步进 / 区间 / 逗号列表；默认 '0 30 9 * * 1'（6 字段=秒 0，周一 09:30:00），
 *   NETLOG_WEEKLY_CRON 可覆盖（5 字段 '30 9 * * 1' 同义）。dom 与 dow 同时受限时按
 *   Vixie 语义取并（OR）。逐天跳搜（天级判月/dom/dow、天内按时/分/秒取最小命中），
 *   搜索上限 4 年（覆盖闰年 2/29）。
 *
 * 断网区间语义：在全量事件流上按 down→up 配对拼段（进程中断重启的重记 down 并段），
 *   再裁剪到报告窗口——跨周延续的断网只计窗口内部分、上周已了结的整段不重复计，
 *   截至报告时刻仍未恢复的段按窗口终点截断估算（ongoing）。
 * 数据覆盖率：观测行距中位数自校准（探测 1 分钟/轮到心跳 15 分钟口径皆适用），
 *   行数比 + 最大空洞双判据，缺数据标「数据不完整」（断网统计可能偏低的提示）。
 */
const TZ_OFFSET_MS = 8 * 60 * 60 * 1000; // Asia/Shanghai 无夏令时，固定 UTC+8
const DAY_MS = 86400000;

const OUTAGE_KEYS = ['lan', 'wan', 'traffic'];
// 周报「其它事件」观察清单（只计次数、不全量罗列；翻转痕迹 *_down/*_up 不在此列）
const OTHER_EVENT_WATCH = [
  'wan_restricted', 'wan_restricted_recover',
  'account_demoted', 'account_throttled', 'revive_session_mismatch', 'revive_no_candidates',
  'boot_after_offline',
  'router_mgmt_down', 'router_radio_down', 'router_dhcp_down', 'router_clients_massdrop',
];
// 覆盖率判据（粗估口径）：行数比 ≥90% 且无超过 30 分钟的空洞 = 数据完整
const COVERAGE_COMPLETE_RATIO = 0.9;
const COVERAGE_MAX_GAP_MS = 30 * 60 * 1000;
const COVERAGE_MIN_MEDIAN_MS = 60 * 1000;        // 观测行距下限（每分钟一轮的探测口径）
const COVERAGE_MAX_MEDIAN_MS = 15 * 60 * 1000;   // 行距上限（15 分钟心跳口径兜底）

// ============================================================
// 通用小工具
// ============================================================
function median(arr) {
  if (!arr || !arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** 上海墙上钟 parts（epoch ms → 加 8h 后按 UTC 读，同仓 fmtTs/quietHours 口径） */
function shanghaiParts(ts) {
  const shifted = new Date(ts + TZ_OFFSET_MS);
  return {
    y: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    d: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    min: shifted.getUTCMinutes(),
    dow: shifted.getUTCDay(), // 0=周日
  };
}

/** 上海 "YYYY-MM-DD HH:mm"（分钟精度——周报卡片/槽位 fireKey 口径） */
function shanghaiMinuteStamp(ts) {
  const p = shanghaiParts(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${p.y}-${pad(p.month)}-${pad(p.d)} ${pad(p.hour)}:${pad(p.min)}`;
}

/** 时长人话（同 offlineGapInfo 的 分钟/小时/天 阈值；<2 分钟按秒——短抖动直读） */
function fmtDur(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '0 分钟';
  if (ms < 120 * 1000) return `${Math.max(1, Math.round(ms / 1000))}s`;
  const minutes = ms / 60000;
  if (minutes < 60) return `${Math.round(minutes)} 分钟`;
  if (minutes < 1440) return `${(minutes / 60).toFixed(1)} 小时`;
  return `${(minutes / 1440).toFixed(1)} 天`;
}

/** JSONL → 对象数组：半截行/损坏行/空行跳过（lastLogTs 同容错口径），只收 ts>0 的行 */
function parseJsonlLines(text) {
  if (!text) return [];
  const out = [];
  for (const line of String(text).split(/\r?\n/)) {
    const s = line.trim();
    if (!s) continue;
    try {
      const o = JSON.parse(s);
      if (o && Number(o.ts) > 0) out.push(o);
    } catch { /* 半截行跳过 */ }
  }
  return out;
}

// ============================================================
// cron（零依赖 5/6 字段解析 + 下一次命中，Asia/Shanghai）
// ============================================================
// [秒] 分 时 日 月 周——6 字段含秒位（秒只认 0：周报分钟级粒度）；
// 5 字段 = 无秒位（默认 '0 30 9 * * 1' 与 '30 9 * * 1' 同义）
const CRON_FIELDS = [
  ['minute', 0, 59], ['hour', 0, 23], ['dom', 1, 31], ['month', 1, 12], ['dow', 0, 7],
];

/** 单字段解析（*、步进、区间、区间步进、a/n、逗号列表）→ Set；非法返回 null */
function parseCronField(spec, lo, hi) {
  const out = new Set();
  for (const item of String(spec).split(',')) {
    if (!item) return null;
    const m = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(item);
    if (!m) return null;
    const step = m[2] === undefined ? 1 : Number(m[2]);
    if (!Number.isInteger(step) || step < 1) return null;
    let a = lo, b = hi;
    if (m[1] !== '*') {
      const bits = m[1].split('-').map(Number);
      a = bits[0];
      if (bits.length === 2) b = bits[1];
      else if (m[2] !== undefined) b = hi; // a/n：从 a 到字段上限步进 n（Vixie 语义）
      else b = a;
    }
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < lo || a > hi || b < a || b > hi) return null;
    for (let v = a; v <= b; v += step) out.add(v);
  }
  return out.size ? out : null;
}

/** 5/6 字段表达式 → 字段集合；非法（字段数/语法/越界/秒非 0）返回 null。
 *  6 字段（带秒位）仅接受秒=0（周报分钟级粒度）——'0 30 9 * * 1' 与 '30 9 * * 1' 同义。 */
function parseCronExpr(expr) {
  const parts = String(expr || '').trim().split(/\s+/);
  if (parts.length !== 5 && parts.length !== 6) return null;
  if (parts.length === 6) {
    const secSet = parseCronField(parts[0], 0, 0); // 秒只认 0（周报分钟级粒度）
    if (!secSet || !(secSet.size === 1 && secSet.has(0))) return null;
  }
  const five = parts.length === 6 ? parts.slice(1) : parts;
  const fields = {};
  for (let i = 0; i < 5; i++) {
    const [name, lo, hi] = CRON_FIELDS[i];
    const set = parseCronField(five[i], lo, hi);
    if (!set) return null;
    fields[name] = set;
  }
  if (fields.dow.has(7)) fields.dow.add(0); // 7=周日（Vixie 允许），归一到 0
  return {
    minute: fields.minute, hour: fields.hour, dom: fields.dom, month: fields.month, dow: fields.dow,
    // dom/dow 是否受限（字段不以 * 开头）——双受限时按 Vixie 取并（OR）
    // five = [minute, hour, dom, month, dow]
    domRestricted: !five[2].startsWith('*'),
    dowRestricted: !five[4].startsWith('*'),
  };
}

const cronParseCache = new Map();
function getCronParsed(expr) {
  const key = String(expr);
  if (!cronParseCache.has(key)) cronParseCache.set(key, parseCronExpr(key));
  return cronParseCache.get(key);
}

function cronDayMatches(parsed, dayTs) {
  const p = shanghaiParts(dayTs);
  if (!parsed.month.has(p.month)) return false;
  const domOk = parsed.dom.has(p.d);
  const dowOk = parsed.dow.has(p.dow);
  if (parsed.domRestricted && parsed.dowRestricted) return domOk || dowOk;
  return domOk && dowOk;
}

/**
 * 下一次命中时刻（epoch ms），严格晚于 from 所在分钟；4 年内无命中返回 null
 *（如「2 月 30 日」类不可能日程）。逐天跳搜：天级判月/dom/dow，天内按时/分集合
 * 取最小（秒恒 0，命中=整分钟）。
 */
function cronNextMs(expr, fromMs) {
  const parsed = getCronParsed(expr);
  if (!parsed) return null;
  const fromDay = Math.floor((fromMs + TZ_OFFSET_MS) / DAY_MS) * DAY_MS - TZ_OFFSET_MS;
  const fromMinuteOfDay = Math.floor((fromMs + TZ_OFFSET_MS) / 60000) % 1440;
  const hours = [...parsed.hour].sort((a, b) => a - b);
  const minutes = [...parsed.minute].sort((a, b) => a - b);
  for (let day = fromDay, i = 0; i < 366 * 4 + 3; i++, day += DAY_MS) {
    if (!cronDayMatches(parsed, day)) continue;
    let best = null;
    for (const h of hours) {
      for (const m of minutes) {
        const mod = h * 60 + m;
        if (day === fromDay && mod <= fromMinuteOfDay) continue; // 不含 from 所在分钟
        if (best === null || mod < best) best = mod;
      }
    }
    if (best !== null) return day + best * 60000;
  }
  return null;
}

// ============================================================
// 聚合（纯函数）
// ============================================================
/**
 * aggregateWeekly(lines, { windowStart, windowEnd }) → stats
 *   lines：parseJsonlLines 产物（乱序可，内部按 ts 排序；不修改入参）。
 *   断网区间在全量事件流上配对拼段后裁剪到窗口（跨周延续/进行中/重启并段见文件头注释）。
 */
function aggregateWeekly(lines, { windowStart, windowEnd }) {
  const sorted = [...(Array.isArray(lines) ? lines : [])].sort((x, y) => x.ts - y.ts);
  const inWin = sorted.filter((l) => l.ts >= windowStart && l.ts <= windowEnd);
  const eventsAll = sorted.filter((l) => l.type === 'event' && l.event);
  const eventsWin = inWin.filter((l) => l.type === 'event' && l.event);

  // ---- 断网区间（lan/wan/traffic 三维度）----
  const outages = {};
  for (const key of OUTAGE_KEYS) {
    const segs = [];
    let open = null;
    for (const l of eventsAll) {
      if (l.event === `${key}_down`) {
        if (open) { open.mergeDowns = (open.mergeDowns || 0) + 1; continue; } // 进程中断重启会重记 down：并段
        open = { startTs: l.ts, mergeDowns: 0 };
      } else if (l.event === `${key}_up`) {
        if (open) { open.endTs = l.ts; segs.push(open); open = null; }
        // 孤 up（配对 down 在更早已了结/窗口外）忽略
      }
    }
    if (open) { open.ongoing = true; segs.push(open); } // 截至数据末尾仍未恢复
    const clipped = [];
    for (const seg of segs) {
      const s = Math.max(seg.startTs, windowStart);
      const e = seg.ongoing ? windowEnd : Math.min(seg.endTs, windowEnd);
      if (e <= s) continue; // 与窗口零重叠：上周已了结的整段不重复计
      clipped.push({
        startTs: s, endTs: e, ms: e - s,
        ongoing: !!seg.ongoing,
        straddle: seg.startTs < windowStart, // 断开起点在窗口前（跨周延续）
        mergeDowns: seg.mergeDowns || 0,
      });
    }
    const totalMs = clipped.reduce((a, c) => a + c.ms, 0);
    const longest = clipped.reduce((best, c) => (!best || c.ms > best.ms ? c : best), null);
    outages[key] = {
      downs: clipped.length,
      totalMs,
      longestMs: longest ? longest.ms : 0,
      longest,
      ongoing: clipped.find((c) => c.ongoing) || null,
      straddling: clipped.filter((c) => c.straddle).length,
    };
  }

  // ---- 出口 IP ----
  const egressChanges = eventsWin.filter((l) => l.event === 'egress_ip_changed').length;
  let lastEgressIp = null;
  for (let i = inWin.length - 1; i >= 0 && !lastEgressIp; i--) {
    const l = inWin[i];
    if (l.type === 'state' && l.egressIp) lastEgressIp = l.egressIp;
  }
  if (!lastEgressIp) {
    // 窗口内没查到：退到全量尾行（「最近出口」语义优先取最新已知值）
    for (let i = sorted.length - 1; i >= 0 && !lastEgressIp; i--) {
      const l = sorted[i];
      if (l.type === 'state' && l.egressIp) lastEgressIp = l.egressIp;
    }
  }

  // ---- eportal 复活 ----
  const reviveStarts = eventsWin.filter((l) => l.event === 'revive_start').length;
  const reviveSuccesses = eventsWin.filter((l) => l.event === 'revive_success').length;
  const reviveExhausted = eventsWin.filter((l) => l.event === 'revive_exhausted').length;
  const revive = {
    starts: reviveStarts, successes: reviveSuccesses, exhausted: reviveExhausted,
    successRate: reviveStarts ? Math.round((100 * reviveSuccesses) / reviveStarts) : null,
  };

  // ---- 其它事件（观察清单，只留非零）----
  const otherEvents = {};
  for (const name of OTHER_EVENT_WATCH) {
    const n = eventsWin.filter((l) => l.event === name).length;
    if (n) otherEvents[name] = n;
  }

  // ---- 当前状态（全量尾行里最后一条 state 行）----
  let current = null;
  for (let i = sorted.length - 1; i >= 0; i--) {
    if (sorted[i].type === 'state') {
      current = {
        ts: sorted[i].ts,
        lan: sorted[i].lan === undefined ? null : sorted[i].lan,
        wan: sorted[i].wan === undefined ? null : sorted[i].wan,
        traffic: sorted[i].traffic === undefined ? null : sorted[i].traffic,
        egressIp: sorted[i].egressIp || null,
      };
      break;
    }
  }

  // ---- 数据覆盖率（心跳完整性粗估：行距中位数自校准 + 最大空洞双判据）----
  const windowMs = windowEnd - windowStart;
  const tsList = inWin.map((l) => l.ts);
  let coverage;
  if (tsList.length === 0) {
    coverage = { noData: true, ratio: 0, complete: false, missingMs: windowMs, maxGapMs: null, firstLineTs: null, cadenceMs: null, startsLate: false };
  } else {
    const diffs = [tsList[0] - windowStart];
    for (let i = 1; i < tsList.length; i++) diffs.push(tsList[i] - tsList[i - 1]);
    diffs.push(windowEnd - tsList[tsList.length - 1]);
    const med = Math.min(COVERAGE_MAX_MEDIAN_MS, Math.max(COVERAGE_MIN_MEDIAN_MS, median(diffs)));
    const expected = windowMs / med;
    const ratio = Math.min(1, tsList.length / expected);
    const maxGapMs = Math.max(...diffs);
    coverage = {
      noData: false,
      ratio,
      complete: ratio >= COVERAGE_COMPLETE_RATIO && maxGapMs <= COVERAGE_MAX_GAP_MS,
      maxGapMs,
      missingMs: Math.round((1 - ratio) * windowMs),
      firstLineTs: tsList[0],
      cadenceMs: med,
      startsLate: tsList[0] - windowStart > 5 * 60 * 1000, // 服务窗口中途才上线
    };
  }

  return {
    window: { startTs: windowStart, endTs: windowEnd },
    outages,
    egress: { changes: egressChanges, lastIp: lastEgressIp },
    revive,
    otherEvents,
    current,
    coverage,
    lines: { total: sorted.length, inWindow: inWin.length },
  };
}

// ============================================================
// 渲染（纯函数）——与既有汇总卡同款文本口径（[netlog] 标题 + · 条目）
// ============================================================
function renderWeeklyCard(s) {
  const L = [];
  L.push(`[netlog] 网络稳定性周报（${shanghaiMinuteStamp(s.window.startTs)} → ${shanghaiMinuteStamp(s.window.endTs)}）`);
  const zero = OUTAGE_KEYS.every((k) => !s.outages[k].downs);
  L.push(`· 断网次数：${OUTAGE_KEYS.map((k) => `${k} ${s.outages[k].downs} 次`).join(' / ')}${zero ? '——全周零断网' : ''}`);
  L.push(`· 累计断网：${OUTAGE_KEYS.map((k) => `${k} ${fmtDur(s.outages[k].totalMs)}`).join(' / ')}`);
  // 最长单次：三维度取最大
  let longestKey = null, longest = null;
  for (const k of OUTAGE_KEYS) {
    const c = s.outages[k].longest;
    if (c && (!longest || c.ms > longest.ms)) { longest = c; longestKey = k; }
  }
  if (!longest) {
    L.push('· 最长单次断网：无');
  } else {
    L.push(`· 最长单次断网：${longestKey} ${fmtDur(longest.ms)}（${shanghaiMinuteStamp(longest.startTs)} → ${shanghaiMinuteStamp(longest.endTs)}${longest.straddle ? '，自上周延续' : ''}${longest.ongoing ? '，截至周报时刻仍在断开（按时点截断估算）' : ''}）`);
  }
  // 仍在断开的维度单独点名（最长行没覆盖到时也看得到现状）
  const ongoingKeys = OUTAGE_KEYS.filter((k) => s.outages[k].ongoing);
  if (ongoingKeys.length) {
    L.push(`· 仍在断开（截至周报时刻，按时点截断估算）：${ongoingKeys.map((k) => {
      const seg = s.outages[k].ongoing;
      return `${k} ${fmtDur(seg.ms)}（自 ${shanghaiMinuteStamp(seg.startTs)}${seg.straddle ? '，跨上周' : ''}）`;
    }).join('；')}`);
  }
  L.push(`· 出口 IP：本周变化 ${s.egress.changes} 次，最近出口 ${s.egress.lastIp || '未知（未查到）'}`);
  if (s.revive.starts > 0) {
    L.push(`· eportal 复活：触发 ${s.revive.starts} 次、成功 ${s.revive.successes} 次（成功率 ${s.revive.successRate}%）${s.revive.exhausted ? `、账号池用尽 ${s.revive.exhausted} 次` : ''}`);
  } else {
    L.push('· eportal 复活：本周无复活事件');
  }
  const others = Object.entries(s.otherEvents);
  if (others.length) L.push(`· 其它事件：${others.map(([n, c]) => `${n} ${c} 次`).join('、')}`);
  if (s.current) {
    const dim = (v) => (v === true ? '通' : v === false ? '断' : '未知');
    L.push(`· 当前状态（${shanghaiMinuteStamp(s.current.ts)}）：lan ${dim(s.current.lan)} / wan ${dim(s.current.wan)} / traffic ${dim(s.current.traffic)}${s.current.egressIp ? `，出口 ${s.current.egressIp}` : ''}`);
  } else {
    L.push('· 当前状态：无状态行（服务刚启动或数据缺失）');
  }
  const c = s.coverage;
  if (c.noData) {
    L.push('· 数据覆盖：0——⚠ 本周无数据（服务停机或数据丢失），以上统计不可用');
  } else {
    const pct = Math.round(c.ratio * 100);
    const partial = c.startsLate ? `，窗口起点前无数据（自 ${shanghaiMinuteStamp(c.firstLineTs)} 起）` : '';
    L.push(c.complete
      ? `· 数据覆盖：${pct}%${partial}（数据完整）`
      : `· 数据覆盖：${pct}%（约缺 ${fmtDur(c.missingMs)}，最大空洞 ${fmtDur(c.maxGapMs)}${partial}）——⚠ 数据不完整，断网统计可能偏低`);
  }
  return L.join('\n');
}

// ============================================================
// 工厂（依赖注入，IO 与纯逻辑分离）
// ============================================================
/**
 * @param {object} deps
 *   readFile() → string|null   读 net-log.jsonl 全文（失败可抛/可返回空，build 内兜底）
 *   send(text) → Promise       通知出口（装配层传 sendNotify；失败抛错由调用方 catch+warn）
 *   now() → number             时间源（测试注入固定时钟）
 *   windowDays = 7             报告窗口天数
 *   warn(msg)                  警告出口（默认 console.warn）
 * 返回 { build, run }：
 *   build() → { stats, text, window }（聚合 + 渲染，不发送）
 *   run({ dryRun }) → dryRun 只返回不发送；否则 build + send（发送失败抛错给调用方）
 */
function createWeeklyReporter(deps) {
  const {
    readFile, send, now = () => Date.now(), windowDays = 7, warn = (m) => console.warn(m),
  } = deps;
  async function build() {
    const endTs = now();
    const startTs = endTs - windowDays * 24 * 3600 * 1000;
    let text = '';
    try { text = readFile() || ''; } catch (err) { warn(`[netlog] 周报读数据失败（按空数据聚合）: ${err.message}`); }
    const stats = aggregateWeekly(parseJsonlLines(text), { windowStart: startTs, windowEnd: endTs });
    return { stats, text: renderWeeklyCard(stats), window: { startTs, endTs } };
  }
  async function run({ dryRun = false } = {}) {
    const b = await build();
    if (dryRun) return { ...b, sent: false, dryRun: true };
    await send(b.text); // 失败抛错：装配层/端点 catch+warn（同通知降级口径，不崩进程）
    return { ...b, sent: true, dryRun: false };
  }
  return { build, run };
}

module.exports = {
  parseCronField,
  parseCronExpr,
  cronNextMs,
  parseJsonlLines,
  aggregateWeekly,
  renderWeeklyCard,
  createWeeklyReporter,
  shanghaiMinuteStamp,
  fmtDur,
  OUTAGE_KEYS,
};
