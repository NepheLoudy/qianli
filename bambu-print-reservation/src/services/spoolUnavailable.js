/**
 * v203 外挂料盘可用性登记（曼波 12-23「上一单为什么最后命中是 petg-cf」实锤复盘）
 *
 * 问题（X1C R20261222-009 实案）：
 *   ①机端 AMS 槽位登记态与**实装态**脱节——AMS 三槽全是普通 PETG，但外挂盘登记着
 *     PETG-CF（外挂登记条目 vir_slot id=255；⚠当时把 tray_now=255 读成「指向外挂右盘」
 *     是错读——255=无装载，见 v222 client.js extLoaded）；
 *   ②`candidateTrays`（pure.js）只认 `type` 非空 → 池里只剩外挂的 PETG-CF
 *     → PETG-CF 单被确定性映射到外挂右盘；
 *   ③开打后机端报 `07FF-2000-0002-0002`（外挂料盘耗材用尽/未检测到），275 秒后 PAUSE、
 *     progress=0 → v159c 早期失败熔断把单子当「文件级失败」取消（**误判**：真因是外挂盘
 *     送不出料，不是切片问题）→ 单白跑一趟机 + 材料白耗 + 机器挂 PAUSE 残留。
 *
 * 本模块的作用（预拦，曼波 12-23 裁决「加外挂盘不可用预拦」）：
 *   机端报过「外挂料盘用尽/未检测到」→ 把该机的**外挂盘**登记为不可用
 *   → `candidateTrays` 池里剔除该外挂盘 → 下一单不再选中它（改选 AMS 或转人工）。
 *
 * 恢复语义（关键：不能永久封禁）：
 *   ①TTL 自动过期（默认 2h）——装完料就该能再打，不能因为一次断料永久拉黑该盘；
 *   ②机端报「料位恢复正常 / 打印成功启动」→ 立即清该机登记；
 *   ③人工可清（运维端点）。
 *
 * 语义分层（不与「特种槽隔离」混）：
 *   - 特种槽隔离 = **故意的**：该槽装的是 AMS 未录入的特种料，自动分发永不使用（永久，
 *     人工管理，specialSlotsStore）。
 *   - 外挂盘不可用 = **临时的**：机器报过送不出料，本轮先别选它（TTL，人机混合自愈）。
 * 两者都让该槽不进自动分发，但来源、生命周期、清除方式完全不同 → 独立模块独立存。
 */

const fs = require('fs');
const path = require('path');

// v221：默认落数据区（与 specialSlotsStore/reservations 同区）——原默认在项目根，而部署
// （push.js）会清空部署目录：每次部署登记静默丢失，预拦在部署后立即失效；测试跑完还会在
// 项目根留下残留文件。生产 .env 未配本键，走默认。
const FILE = process.env.PRINTER_SPOOL_UNAVAILABLE_FILE
  || path.join(process.env.PRINTER_SNAPSHOTS_DIR || 'C:/home/qianli/bambu-data/snapshots', '_spool-unavailable.json');

// TTL：机端报过断料后，多久内不再自动选这个外挂盘（人工装料通常几分钟内完成；
// 2h 是保守上限——宁可多等一轮，不可把单白跑到送不出料的盘上）
const TTL_MS = Number(process.env.PRINTER_SPOOL_UNAVAILABLE_TTL_MS || 2 * 60 * 60 * 1000);

// 机端报「外挂料盘耗材用尽/未检测到」的 HMS 码族（errorCodes.js 同源口径）：
//   07FE/07FF-2000-0002-0001（左挤出机）/ -0002（右挤出机）
const SPOOL_SPENT_CODE_RE = /^07f[ef]-2000-0002-000[12]$/i;

function load() {
  try {
    if (!fs.existsSync(FILE)) return {};
    const d = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return d && typeof d === 'object' && !Array.isArray(d) ? d : {};
  } catch (err) {
    console.warn('[外挂盘] 可用性登记读取失败（按空处理）:', err.message);
    return {};
  }
}

function save(data) {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(data, null, 2));
  } catch (err) {
    console.warn('[外挂盘] 可用性登记写入失败:', err.message);
  }
}

/** 过期清理（读时惰性清 + 写时清） */
function prune(data, now = Date.now()) {
  let changed = false;
  for (const [k, v] of Object.entries(data)) {
    if (!v || !v.at || now - Number(v.at) > TTL_MS) { delete data[k]; changed = true; }
  }
  return changed;
}

const spoolUnavailable = {
  FILE,
  TTL_MS,

  /**
   * 登记某机的外挂盘不可用
   * @param {string} printerName 机器名
   * @param {string} reason 原因（写日志用）
   * @param {string} code 机端 HMS 码（可空）
   * @returns {boolean} 是否新登记（false=之前已登记，本轮只是刷新时间）
   */
  mark(printerName, reason = '', code = '') {
    const name = String(printerName || '').trim();
    if (!name) return false;
    const data = load();
    prune(data);
    const fresh = !data[name];
    data[name] = { at: Date.now(), reason: String(reason || ''), code: String(code || '') };
    save(data);
    console.warn(`[外挂盘] ${name} 外挂盘登记为不可用（${code || '无码'}）：${reason}——TTL ${Math.round(TTL_MS / 60000)} 分钟内自动分发不再选该机外挂盘`);
    return fresh;
  },

  /**
   * 某机外挂盘是否当前不可用
   * @param {string} printerName
   * @returns {boolean}
   */
  isUnavailable(printerName) {
    const name = String(printerName || '').trim();
    if (!name) return false;
    const data = load();
    const rec = data[name];
    if (!rec || !rec.at) return false;
    if (Date.now() - Number(rec.at) > TTL_MS) return false; // 过期=可用了
    return true;
  },

  /** 登记信息（观察台/诊断面用） */
  get(printerName) {
    const data = load();
    const rec = data[printerName];
    if (!rec || !rec.at) return null;
    const age = Date.now() - Number(rec.at);
    if (age > TTL_MS) return null;
    return { ...rec, ageMs: age, expiresInMs: TTL_MS - age };
  },

  /** 全量（诊断/运维面用） */
  all() {
    const data = load();
    prune(data);
    return data;
  },

  /** 人工清除某机登记（人工装料后立即恢复可用） */
  clear(printerName) {
    const name = String(printerName || '').trim();
    const data = load();
    if (!data[name]) return false;
    delete data[name];
    save(data);
    console.log(`[外挂盘] ${name} 外挂盘不可用登记已人工清除`);
    return true;
  },

  /** 清理过期登记（定时调用） */
  pruneExpired() {
    const data = load();
    if (prune(data)) { save(data); return true; }
    return false;
  },

  /**
   * 从机端 HMS 码判定是否「外挂盘送不出料」族
   * @param {string|number} code 机端 printError/failReason 码（十进制或已格式化串）
   */
  isSpoolSpentCode(code) {
    if (code == null || code === '') return false;
    const s = String(code).trim();
    if (SPOOL_SPENT_CODE_RE.test(s)) return true;
    // 十进制码 → 转十六进制再判（机端上报的是十进制整数，errorCodes.js 按 hex 归类）
    const n = Number(s);
    if (Number.isFinite(n) && n > 0) {
      const hex = n.toString(16).toUpperCase().padStart(8, '0');
      return SPOOL_SPENT_CODE_RE.test(hex);
    }
    return false;
  },
};

module.exports = spoolUnavailable;
