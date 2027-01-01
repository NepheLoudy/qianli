/**
 * AMS 特种槽位隔离（2026-11-20 v124 曼波令）：
 * 机队某些 AMS 槽装着「AMS 未录入的特种耗材」（机端料型只能从预设列表随便选占位——
 * 显示 PETG 实际是特种料）。自动分发若按显示料型映射到此槽=打出废料。
 * 本模块维护「特种槽位隔离清单」：
 *   - 隔离槽从自动映射/学习选槽/耗材初审中排除（自动系统永远不碰）
 *   - 提单侧「特种耗材开关」+ 手动指定槽位是唯一入口（申请人明确要用特种料时）
 * 存储：JSON 持久化（照 printerFleet.js 模式），键=打印机名，值=槽位名数组。
 */
const fs = require('fs');
const path = require('path');

// v124b 修正：默认路径曾在部署目录内——push 同步会冲掉（实案：H2D 标记后 v124b 部署即丢）。
// 生产经 .env 指到 bambu-data 数据区（与 reservations.json 同区）
const FILE = process.env.PRINTER_SPECIAL_SLOTS_FILE || path.join(__dirname, '..', '..', '.printer-special-slots.json');
const { readJsonSafe, writeJsonAtomic } = require('./jsonStore');

// v240 审查修复（架构工位 P1「非原子写 + 损坏即 fail-open」）：写走 tmp+rename；读加 mtime+size 缓存
// （isSpecial/get 在候选料池热路径上每单多次同步读盘——出单核查 P2-4 性能项）；JSON 损坏 → 原文件
// 隔离保留现场 + console.error + isCorrupt() 供 /api/health 告警。损坏期间的语义仍是「空清单」
// （消费方 pure.candidateTrays/matching 都是 catch→[] 兜底，改成抛错也闭不上），所以必须让告警可见。
let _cache = null;   // { mtimeMs, size, data }
let _corrupt = null; // { at, quarantined, error }
let _corruptLogged = false;

function load() {
  let st;
  try { st = fs.statSync(FILE); } catch { _cache = null; return {}; }
  if (_cache && _cache.mtimeMs === st.mtimeMs && _cache.size === st.size) return _cache.data;
  const r = readJsonSafe(FILE);
  if (!r.ok) {
    _corrupt = { at: Date.now(), quarantined: r.quarantined, error: r.error };
    if (!_corruptLogged) {
      _corruptLogged = true;
      console.error('[特种槽] 隔离清单 JSON 损坏——已隔离保留现场：' + r.quarantined + '；隔离按空清单生效（自动分发可能误用特种槽），请管理员在观察台重新设置特种槽');
    }
    _cache = null;
    return {};
  }
  const d = r.data;
  const data = d && typeof d === 'object' && !Array.isArray(d) ? d : {};
  _cache = { mtimeMs: st.mtimeMs, size: st.size, data };
  return data;
}

function save(data) {
  writeJsonAtomic(FILE, data);
  _corrupt = null;
  _corruptLogged = false;
  _cache = null;
}

const specialSlotsStore = {
  /** v240：清单损坏态（null=健康；{at, quarantined, error}=已隔离待重新设置） */
  isCorrupt: () => (_corrupt ? Object.assign({}, _corrupt) : null),

  /** 某机的隔离槽位名数组（无则空数组） */
  get(printerName) {
    const data = load();
    return _corrupt ? [] : (data[String(printerName || '').trim()] || []);
  },

  /** 全量（机队坞/观察台渲染用） */
  all() {
    return load();
  },

  /** 设置某机的隔离槽位清单（全量覆盖；slots=槽位名数组，去重去空） */
  set(printerName, slots) {
    const name = String(printerName || '').trim();
    if (!name) throw new Error('printerName 不能为空');
    const list = Array.isArray(slots) ? [...new Set(slots.map((s) => String(s || '').trim()).filter(Boolean))] : [];
    const data = load();
    if (list.length) data[name] = list;
    else delete data[name];
    save(data);
    return { printer: name, specialSlots: list };
  },

  /** 槽位名是否被隔离（供分发过滤热路径） */
  isSpecial(printerName, slot) {
    const list = load()[String(printerName || '').trim()];
    return Array.isArray(list) && list.includes(String(slot || ''));
  },
};

module.exports = specialSlotsStore;
