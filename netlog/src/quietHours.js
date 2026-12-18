/**
 * 晚间静默闸门（netlog 域，v22 · 2026-12-18 引入）——顶层 AGENTS 铁律落地：
 * 02:00–09:00（Asia/Shanghai，[START, END) 可配 QUIET_HOURS_START/END，
 * QUIET_HOURS_DISABLED=1 关闭）窗口内定时/自动播报不直接发送，统一积压到
 * END 整点补跑。
 *
 * 与五仓 src/utils/quietHours.js 同族，按 netlog 形态精简：
 *   - 只做任务型（task）积压：registerTask 注册执行器，冲刷时**重跑整个任务
 *     函数**、以补发时刻最新数据重查（「挤压要为挤压之后的事情负责」——周报
 *     = 可重扫任务）。netlog 当前唯一消费方 = weeklyReport 周报。
 *   - 无 payload 型：netlog 的一次性事件通知走自身 backlog.json 机制（通知通道
 *     与被监控网络同生死，即时尝试失败入积压、wan 恢复即冲）——语义不同，
 *     不经本闸门（断网报警半夜也必须照发，恢复即达是 netlog 的核心语义）。
 *   - 人工手动触发（POST /api/netlog/weekly-preview?dryRun=0）不受限
 *     （AGENTS「人工当下主动触发不受限」口径）。
 *
 * 积压持久化数据目录 quiet-backlog.json（项目外，push.js rm -rf 代码目录不波及；
 * QUIET_BACKLOG_FILE 可挪），重启不丢；启动时已过 END 整点即立即补冲刷，否则
 * 调度到 END 整点。冲刷失败的单条保留重试（至多 3 次尝试），超限丢弃并打错误日志。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const TZ_OFFSET_MS = 8 * 60 * 60 * 1000; // Asia/Shanghai 无夏令时，固定 UTC+8
const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MS = 60 * 1000;

// 积压文件默认落数据目录（同 net-log.jsonl/backlog.json 的 NETLOG_DATA_DIR 口径）
const DATA_DIR = process.env.NETLOG_DATA_DIR || path.join(os.homedir(), 'qianli-data', 'netlog');
const BACKLOG_FILE = process.env.QUIET_BACKLOG_FILE || path.join(DATA_DIR, 'quiet-backlog.json');

function clampHour(raw, fallback) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(23, Math.max(0, Math.trunc(n)));
}

const settings = {
  enabled: process.env.QUIET_HOURS_DISABLED !== '1',
  start: clampHour(process.env.QUIET_HOURS_START, 2),
  end: clampHour(process.env.QUIET_HOURS_END, 9),
};

/** 上海墙上时钟 parts（加 8h 后按 UTC 读） */
function shanghaiParts(now = new Date()) {
  const shifted = new Date(now.getTime() + TZ_OFFSET_MS);
  return {
    y: shifted.getUTCFullYear(),
    m: shifted.getUTCMonth(),
    d: shifted.getUTCDate(),
    minutesOfDay: shifted.getUTCHours() * 60 + shifted.getUTCMinutes(),
  };
}

function inQuietHours(now = new Date()) {
  if (!settings.enabled || settings.start === settings.end) return false;
  const m = shanghaiParts(now).minutesOfDay;
  const s = settings.start * 60;
  const e = settings.end * 60;
  // 支持跨午夜写法（start > end，如 23→6）
  return s < e ? (m >= s && m < e) : (m >= s || m < e);
}

/** 下一个 END 整点（上海）的绝对时刻 */
function nextQuietEnd(now = new Date()) {
  const p = shanghaiParts(now);
  let target = Date.UTC(p.y, p.m, p.d, settings.end, 0, 0) - TZ_OFFSET_MS;
  if (target <= now.getTime()) target += 24 * 60 * 60 * 1000;
  return new Date(target);
}

/** 最近一个已过去的 END 整点时刻（当前在窗口内时取窗口开始前那个 END） */
function lastQuietEndTs(now = new Date()) {
  const p = shanghaiParts(now);
  let target = Date.UTC(p.y, p.m, p.d, settings.end, 0, 0) - TZ_OFFSET_MS;
  if (target > now.getTime()) target -= 24 * 60 * 60 * 1000;
  return target;
}

function quietWindowDesc() {
  const fmt = (h) => `${String(h).padStart(2, '0')}:00`;
  return `${fmt(settings.start)}–${fmt(settings.end)}`;
}

// ---------- 积压队列（持久化，只做 task 型） ----------

const runners = new Map(); // task 名 -> async 执行器（冲刷时重跑整个任务函数）
let flushTimer = null;

function loadBacklog() {
  try {
    if (fs.existsSync(BACKLOG_FILE)) {
      const data = JSON.parse(fs.readFileSync(BACKLOG_FILE, 'utf8'));
      const items = Array.isArray(data.items) ? data.items : [];
      return items.filter((it) => it && it.type === 'task');
    }
  } catch (err) {
    console.warn('[晚间静默] 读取积压文件失败（按空处理）:', err.message);
  }
  return [];
}

function saveBacklog(items) {
  try {
    if (items.length === 0) {
      if (fs.existsSync(BACKLOG_FILE)) fs.unlinkSync(BACKLOG_FILE);
    } else {
      fs.mkdirSync(path.dirname(BACKLOG_FILE), { recursive: true }); // 项目外数据目录可能无人预建
      fs.writeFileSync(BACKLOG_FILE, JSON.stringify({ items }, null, 2));
    }
  } catch (err) {
    console.warn('[晚间静默] 写积压文件失败（仅影响重启恢复）:', err.message);
  }
}

function registerTask(name, fn) {
  runners.set(name, fn);
}

/**
 * 定时任务静默闸门：非静默直接执行；静默窗口内登记积压（按 name+fireKey 去重），
 * 冲刷时重跑整个 run（以补发时刻最新数据重查）。
 * @returns {Promise<*>|{deferred:true}} 任务实际结果或积压登记信息
 */
async function gateTask(name, fireKey, run, label = name) {
  if (!inQuietHours()) return run();

  const items = loadBacklog();
  if (items.some((it) => it.name === name && it.fireKey === fireKey)) {
    console.log(`[晚间静默] ${label} 该槽位已积压，跳过重复登记`);
    return { deferred: true, note: '已积压' };
  }
  items.push({ id: crypto.randomUUID(), type: 'task', name, fireKey, queuedAt: new Date().toISOString() });
  saveBacklog(items);
  scheduleFlushFromGate();
  console.log(`[晚间静默] ${label} 落入积压（共 ${items.length} 条），${nextQuietEnd().toISOString()} 统一补跑`);
  return { deferred: true };
}

/** 闸门侧调度：已有调度在等待（重试节奏）则沿用，不重置 */
function scheduleFlushFromGate() {
  if (flushTimer) return;
  scheduleFlush(Math.max(nextQuietEnd().getTime() - Date.now(), 1000));
}

function scheduleFlush(delayMs) {
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = setTimeout(() => {
    flushTimer = null;
    runFlush().catch((err) => console.error('[晚间静默] 冲刷异常:', err.message));
  }, delayMs);
  if (flushTimer.unref) flushTimer.unref(); // 不钉住事件循环（同 http server unref 惯例）
}

async function runFlush() {
  const items = loadBacklog();
  if (items.length === 0) return;
  console.log(`[晚间静默] 开始冲刷积压 ${items.length} 条...`);
  const remaining = [];
  const settledIds = new Set(); // 本轮已成功或已放弃（不再保留）
  for (const item of items) {
    try {
      const fn = runners.get(item.name);
      if (!fn) throw new Error(`任务「${item.name}」未注册冲刷执行器`);
      await fn(item);
      settledIds.add(item.id);
      console.log(`[晚间静默] 积压补跑完成: ${item.name}@${item.fireKey || ''}`);
    } catch (err) {
      item.attempts = (item.attempts || 0) + 1;
      if (item.attempts >= MAX_ATTEMPTS) {
        settledIds.add(item.id);
        console.error(`[晚间静默] 积压补跑连续 ${item.attempts} 次失败，放弃: ${item.name} — ${err.message}`);
      } else {
        remaining.push(item);
        console.error(`[晚间静默] 积压补跑失败（第 ${item.attempts} 次，保留重试）: ${item.name} — ${err.message}`);
      }
    }
  }
  // 保存前重读文件（冲刷期间 gateTask 可能又落新积压）：以重读结果为基底剔除已结算
  // 条目、保留重试条目用内存态（attempts 已自增）替换后合并保存
  const keepIds = new Set(remaining.map((r) => r.id));
  const fresh = loadBacklog();
  const merged = [];
  const seen = new Set();
  for (const it of fresh) {
    if (seen.has(it.id) || settledIds.has(it.id)) continue;
    seen.add(it.id);
    merged.push(keepIds.has(it.id) ? (remaining.find((r) => r.id === it.id) || it) : it);
  }
  saveBacklog(merged);
  if (merged.length > 0) scheduleFlush(RETRY_DELAY_MS); // 失败保留/冲刷新落进：下轮再试
}

/** 启动时调用：有积压则按当前时点调度补冲刷（过点立即、未过点等到 END 整点） */
function initQuietHoursFlush() {
  if (!settings.enabled) {
    console.log('[晚间静默] 已通过 QUIET_HOURS_DISABLED=1 关闭');
    return;
  }
  const items = loadBacklog();
  if (items.length === 0) {
    console.log(`[晚间静默] 播报静默窗口 ${quietWindowDesc()}（Asia/Shanghai），当前无积压`);
    return;
  }
  // 最早入队已越过最近一个 END 整点 → 它本该在上个补发时点被发出，立即冲刷
  const queuedTs = items
    .map((it) => Date.parse(it.queuedAt || ''))
    .filter(Number.isFinite);
  const earliest = queuedTs.length ? Math.min(...queuedTs) : 0;
  if (earliest && earliest <= lastQuietEndTs()) {
    console.log(`[晚间静默] 启动时存在 ${items.length} 条积压且已越过最近补发时点，5 秒后立即补跑`);
    scheduleFlush(5000);
    return;
  }
  if (inQuietHours() || shanghaiParts().minutesOfDay < settings.end * 60) {
    const end = nextQuietEnd();
    console.log(`[晚间静默] 启动时存在 ${items.length} 条积压，调度到 ${end.toISOString()} 补跑`);
    scheduleFlush(Math.max(end.getTime() - Date.now(), 1000));
  } else {
    console.log(`[晚间静默] 启动时存在 ${items.length} 条积压且已过补发时点，5 秒后立即补跑`);
    scheduleFlush(5000);
  }
}

function getStatus() {
  return {
    enabled: settings.enabled,
    window: quietWindowDesc(),
    inQuietHours: inQuietHours(),
    backlog: loadBacklog().length,
  };
}

module.exports = {
  inQuietHours,
  nextQuietEnd,
  lastQuietEndTs,
  quietWindowDesc,
  registerTask,
  gateTask,
  runFlush,
  initQuietHoursFlush,
  getStatus,
};
