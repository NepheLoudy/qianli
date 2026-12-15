/**
 * dispatcher 纯函数层（D 线拆分方案第一步，2026-12-05）：
 * 从 dispatcher.js 抽出的「零真机依赖」纯函数——require 本模块不连任何打印机
 * （manager 只在 dispatcher.js 顶层 require；这里绝不 require manager/dispatcher），
 * 轻量消费方（reservation.js 初审、单测）不再被 dispatcher 模块 init 拖连。
 *
 * 函数体与原 dispatcher.js 逐字对齐（除模块头外零改动）；dispatcher.js 顶部
 * require 本模块解构，导出名不变、调用点零改动，re-export 保号。
 */
const fs = require('fs');
const { downloadFile, downloadApprovalAttachment } = require('../../feishu/client');
const config = require('../../config');

// ============================================================
// 人工取消判定
// ============================================================

// 机器端人工取消的 fail_reason 集合（2026-10-16 曼波令）：HMS 0300-400C「打印已取消」
// 系列码 = 打印被人在机器上停止/取消（屏幕手停、外部客户端取消）——**人的决定，系统
// 必须尊重**：不重排队、不自动重发（此前误走 failTask「失败重排」——机器上取消一次、
// 系统就再发一次，与人循环对抗）。本系统自己发的 stop 不会走到此判（dequeue 先释放
// printing 映射，failed 事件找不到在册任务）。
const HUMAN_CANCEL_FAIL_CODES = new Set([
  50348044,  // 0x0300400C 拓竹标准人工取消码（P1/X1 实证）
  201359426, // 0x0C008042 H2D 屏幕停机变体码（2026-10-24 R20261024-001 实证）
  50364437,  // 0x03008015 A1 系屏幕停止码（2026-10-29 R20261028-005/003 实证：A1 老世代
             // 停止不上报 fail_reason，码落在 print_error 位图——见 failed 分支 printError 通道）
  83918929,  // 0x05008051 H2D 屏幕暂停/停止码（2026-10-29 R20261029-004 实证：08:54 停 →
             // 判真故障重排 → 08:57 复打；与 fail_reason/print_error 同值出现）
]);

/**
 * 本次打印期间的 HMS 条目数（2026-10-29 热修68）：拓竹 hms 数组是**累积列表**，
 * 停机后不清空——H2D 实案里躺着 2026-10-07 的陈年条目，被判成「本次故障证据」
 * 导致屏幕停机后自动复打。只认 ts_unix 在开打之后的条目（无 startedAt 退 6 小时窗口；
 * 无法解析时间戳的条目按证据计——宁可多判一次真故障，也不放过真实断料）。
 */
const HMS_TS_TOLERANCE_MS = 10 * 60 * 1000; // 时钟容差：HMS 可能比 startedAt 略早
const HMS_FALLBACK_WINDOW_MS = 6 * 3600 * 1000;
function parseHmsTs(h) {
  const raw = h && (h.ts_unix != null ? h.ts_unix : h.ts);
  if (raw == null) return null;
  if (typeof raw === 'number') return raw > 1e12 ? raw : raw * 1000; // 秒/毫秒双兼容
  const s = String(raw).trim();
  if (/^\d{14}$/.test(s)) { // YYYYMMDDHHMMSS（打印机本地墙钟）
    const p = [0, 4, 6, 8, 10, 12].map((i) => Number(s.slice(i, i + 2)));
    const d = new Date(2000 + p[0], p[1] - 1, p[2], p[3], p[4], p[5]);
    return Number.isFinite(d.getTime()) ? d.getTime() : null;
  }
  const n = Number(s);
  if (Number.isFinite(n) && n > 0) return n > 1e12 ? n : n * 1000;
  const d = new Date(s);
  return Number.isFinite(d.getTime()) ? d.getTime() : null;
}
function freshHmsCount(hms, startedAt) {
  const list = Array.isArray(hms) ? hms : [];
  if (!list.length) return 0;
  const since = (Number(startedAt) > 0 ? Number(startedAt) : Date.now() - HMS_FALLBACK_WINDOW_MS) - HMS_TS_TOLERANCE_MS;
  return list.filter((h) => {
    const ts = parseHmsTs(h);
    return ts === null || ts >= since; // 无法判时代按证据计（保守，不放过真故障）
  }).length;
}
// 系统自己发起的停止（控制台/页面）没有 0300-400C 码：用「停机意图」标记兜住——
// 标记随任务落盘（humanStopRequested），重启后 failed/idle 事件仍按取消收尾
const HUMAN_STOP_TTL_MS = 3 * 60 * 1000;
function isHumanCancelFailReason(code) {
  return HUMAN_CANCEL_FAIL_CODES.has(Number(code) || 0);
}

// 闪铸机端取消指纹（2026-10-23 热修47，R20261022-006 实案）：固件屏幕取消会经历
// canceling → cancel → ready 原始态，归一后折进 IDLE 触发 idle 事件——事件携带的
// rawStatus 落在其中即是「人在机器上取消了」，按人工取消收尾而非幽灵失败重发。
// 5s 轮询若两个态都错过（瞬发取消）则退回幽灵通道，属已知边界。
const MACHINE_CANCEL_RAW_STATUSES = new Set(['canceling', 'cancel']);
function isMachineCancelRawStatus(raw) {
  return MACHINE_CANCEL_RAW_STATUSES.has(String(raw || '').toLowerCase());
}

// ============================================================
// 文件格式 → 品牌路由
// ============================================================

/**
 * 文件格式 → 品牌适配（2026-10-14 双品牌纯内网批，纯函数单测覆盖）：
 * gcode/g/gx（FlashPrint/Orca 闪铸 profile 产物）→ 闪铸；其余（Bambu Studio 3mf
 * 切片、需求链路模型文件）→ 拓竹。两品牌切片格式互不兼容，跨品牌喂文件=废件。
 */
function brandForFile(fileName) {
  return /\.(gcode|gx|g)$/i.test(String(fileName || '')) ? 'flashforge' : 'bambu';
}

/**
 * 文件 → 品牌（内嵌机型优先版，2026-10-16 曼波真机反馈批）：切片文件自带目标机型
 * （project_settings.printer_model / slice_info.printer_model_id）——「拿闪铸机子切的
 * .gcode.3mf」用扩展名判断会误判为拓竹；有内嵌机型时以内嵌为准，无则退回扩展名
 */
function brandForFileWithMeta(fileName, machineModel) {
  const m = String(machineModel || '');
  if (m && /flashforge|ad5|5m|creator/i.test(m)) return 'flashforge';
  if (m && /bambu|a1|p1|x1|h2/i.test(m)) return 'bambu';
  return brandForFile(fileName);
}

/**
 * printing 幽灵巡检阈值（纯函数，单测覆盖）：有打印机上报的预估时长（expectedMinutes，
 * start 事件时从 mc_remaining_time 捕获）按「预估×2 且 ≥1h」动态判定；无预估（需求链路
 * 单/报文缺失）退回保守的固定 12h（此前唯一口径）
 */
function staleThresholdMs(expectedMinutes) {
  const m = Number(expectedMinutes);
  if (!Number.isFinite(m) || m <= 0) return 12 * 3600 * 1000;
  return Math.max(m * 2, 60) * 60 * 1000;
}

// ============================================================
// 任务来源谓词（2026-10-05 本地化改造）：
//   'approval' = 旧飞书审批实例源（不写任何表，状态由引擎内存/状态文件追踪）
//   'local'    = 自建前后端预约源（状态回写 reservationStore；文件在本地 uploads）
//   其余（无 fileSource / 'mirror'）= 旧多维表格镜像源（写镜像表，遗留兼容）
// ============================================================
const isApprovalTask = (t) => t.fileSource === 'approval';
const isLocalTask = (t) => t.fileSource === 'local';
const isMirrorTask = (t) => !isApprovalTask(t) && !isLocalTask(t);

/** 本地预约记录 → 分发任务（审批通过入队 / manualDispatch 恢复共用）。
 *  materialExclude/materialPrefer 随单下发：材料留空时由需求标签反推可选材料 */
function buildLocalTask(reservation) {
  return {
    recordId: reservation.id,
    applicationNo: reservation.id,
    fileSource: 'local',
    filePath: reservation.filePath,
    fileName: reservation.fileName,
    fileToken: null, // 本地文件不走飞书下载
    machineModel: (reservation.embeddedParams && reservation.embeddedParams.machineModel) || null, // 内嵌目标机型（品牌路由权威，2026-10-16）
    materialType: reservation.materialType,
    selection: reservation.selection || {}, // 模型单自动切片用（勾选 → 引擎参数）
    spatial: reservation.spatial || null,   // 3D 标注随任务带（v62：无快照回退现算 feat 时规则 feat.* 条件才生效）
    modelFeatures: reservation.modelFeatures || null, // 几何体检快照（同上，feat 派生输入）
    processParams: reservation.processParams || null, // 审批快照（自动切片口径锁定，规则库演进不影响已审批单）
    placement: reservation.placement || null, // 放置四元数（用户手动摆向 → 切片尊重，不再自动改向）
    color: reservation.color,
    assignedPrinter: reservation.assignedPrinter,
    isUrgent: reservation.isUrgent,
    materialExclude: reservation.processParams?.materialExclude || [],
    materialPrefer: reservation.processParams?.materialPrefer || [],
    // v124 特种槽手动指定（提单侧预存透传）：申请人开关开时随单指定——映射指定即权威
    prefTray: reservation.prefTray || null,
    quantity: reservation.quantity || 1,
    remaining: Math.max(0, (reservation.quantity || 1) - 1), // 份数续打:首件外剩余件数
    estMinutes: Number(reservation.estMinutes) > 0 ? Number(reservation.estMinutes) : null, // 3mf 内嵌预估时长（队列 ETA 用）
    applicant: { id: '', name: reservation.applicant || '' },
  };
}

// ============================================================
// 颜色 / 材料 / 料槽判定
// ============================================================

/** 多色解析：颜色栏「白色+黑色」「白/黑」→ 颜色数组（单色返回单元素） */
function parseTaskColors(task) {
  const raw = String(task.color || '').trim();
  if (!raw) return [];
  return raw.split(/[+＋/、,，]/).map((s) => s.trim()).filter(Boolean);
}

/** 料槽是否未被排除（materialExclude regex 源对料槽材料求值） */
function trayAllowed(tray, excludeSrc) {
  if (!Array.isArray(excludeSrc) || excludeSrc.length === 0) return true;
  return !excludeSrc.some((src) => {
    try { return new RegExp(src, 'i').test(String(tray.type || '')); } catch { return false; }
  });
}

/** 料槽是否命中优先材料 */
function trayPreferred(tray, preferSrc) {
  if (!Array.isArray(preferSrc) || preferSrc.length === 0) return false;
  return preferSrc.some((src) => {
    try { return new RegExp(src, 'i').test(String(tray.type || '')); } catch { return false; }
  });
}

/** hex 色解析：#RRGGBB / RRGGBB → 大写 hex（其他形态返回 null——色名不走此通道） */
function parseHexColor(s) {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(String(s || '').trim());
  return m ? m[1].toUpperCase() : null;
}

/** redmean 颜色距离（人眼加权），约 0~765 */
function colorDistance(hex1, hex2) {
  const p1 = hexToRgb(hex1);
  const p2 = hexToRgb(hex2);
  if (!p1 || !p2) return Infinity;
  const rm = (p1[0] + p2[0]) / 2;
  const dr = p1[0] - p2[0];
  const dg = p1[1] - p2[1];
  const db = p1[2] - p2[2];
  return Math.sqrt((2 + rm / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rm) / 256) * db * db);
}

function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** 材料类型匹配：精确匹配；家族前缀（PLA-CF ⊂ PLA）作为软匹配
 * v161（P1S 打废实案 2026-12-04 曼波令「PETG 和 PETG-CF 不能混用参数，必须拒绝」）：
 * -CF 碳纤维变体与基材互斥——耐磨纤维磨普通喷嘴、增强料参数档完全不同，
 * 旧 family 软匹配把 PETG×PETG-CF 放行正是事故根因。CF 边界规则：
 * 只有「双方都是变体」（CF↔非CF变体，如 PLA-CF×PLA-HF）或「双方同 CF 态」
 * 才算家族；基材↔-CF 跨界一律 false（转人工）。
 * （2026-12-05 D 线拆分：本函数为唯一权威实现——reservation.js 初审原手抄副本
 * 已删除改 require 本模块，双份口径不复存在。）
 */
function materialMatch(required, trayType) {
  const a = String(required || '').trim().toUpperCase();
  const b = String(trayType || '').trim().toUpperCase();
  if (!a || !b) return false;
  if (a === b) return 'exact';
  const isPrefixed = b.startsWith(a + '-') || a.startsWith(b + '-');
  if (!isPrefixed) return false;
  // v161 CF 互斥闸：基材↔-CF 变体跨界=不同材料（喷嘴磨损+参数档），必须拒绝
  const cfOf = (s) => /(^|[-_])CF([-_]|$)/.test(s);
  if (cfOf(a) !== cfOf(b)) return false;
  return 'family';
}

/** 单条用料 → 料位映射（材料精确/家族 + 颜色 redmean 最近；无匹配回落 AMS0 槽 0 并告警）。
 *  v97 曼波令「颜色分发+降级」：prefColorHex（提交口用户指定色，仅 hex 通道）优先作为
 *  匹配目标——色差≤阈值=用户色命中；超阈值=颜色降级（材料匹配里取最近色槽，由调用方
 *  播报并记单据轨迹）；未指定用户色维持内嵌色最近（原口径）。
 *  @returns {{entry:{ams_id,slot_id}, level:string, dist:number|null, tray:object|null}}
 *    level: user-exact / user-downgrade / embedded / fallback */
function autoMapEntry(f, trays, prefColorHex = null) {
  const want = String((f && f.type) || '').trim().toUpperCase();
  if (!want) {
    // v102「跨耗材不许瞎配」+ v142（曼波令「老是分发到左喷嘴卡死」）：材料未知时不再
    // 回落默认槽（可能空槽/跨材料/左喷嘴外挂）——直接抛错，宁可人审不可打废
    throw new Error('文件用料材料未知——无法自动映射供料槽（转人工核对）');
  }
  const target = prefColorHex || (f && f.colorHex ? String(f.colorHex).replace('#', '').toUpperCase() : null);
  const pick = (level) => {
    let best = null;
    let bestD = Infinity;
    for (const t of trays) {
      if (want && materialMatch(want, t.type) !== level) continue;
      const d = target && t.colorHex ? colorDistance(t.colorHex, target) : 0;
      if (d < bestD) { bestD = d; best = t; }
    }
    return best ? { tray: best, dist: bestD } : null;
  };
  let hit = pick('exact') || pick('family');
  if (!hit) {
    // v142（左喷嘴卡死实案）：无同材料槽不再回落默认槽（AMS0·0 可能空/跨材料/喷嘴错侧）
    // v161b（曼波令「不要人工，这种耗材不匹配问题直接拒收」）：材料不匹配=确定性
    // 拒收（rejection=true → humanTerminateTask 终局，不滞留队列不烧重试不进放弃池）
    const rejErr = new Error(`文件用料「${(f && f.type) || '未知'}」与本机 AMS 料位不匹配（无同材料有料槽，CF 与基材互斥）——拒收`);
    rejErr.rejection = true;
    throw rejErr;
  }
  const level = prefColorHex
    ? (hit.dist <= config.dispatch.colorDistanceThreshold ? 'user-exact' : 'user-downgrade')
    : 'embedded';
  return {
    entry: {
      ams_id: Number.isInteger(hit.tray.amsId) ? hit.tray.amsId : 0,
      slot_id: Number.isInteger(hit.tray.trayId) ? hit.tray.trayId : 0,
    },
    level,
    dist: hit.dist,
    tray: hit.tray,
  };
}

/**
 * 开打用料映射（2026-10-16 曼波真单批）：把切片文件的用料清单映射到打印机实际料位——
 *   ⓪ 审批逐条指定（prefTrays，2026-10-16 多耗材批）：与文件用料**逐条对齐**——该条有指定
 *      用指定槽位（指定即权威），null/空条目按该条用料自动匹配（逐条可留自动）；
 *   ① 审批单槽指定（prefTray，旧路径）：首条用料映射到该槽（多色件其余自动补齐）；
 *   ② 未指定：逐条按 autoMapEntry 匹配（AMS + 外挂料盘，避开 materialExclude 排除项）；
 *   ③ 无清单（旧文件/解析失败）：维持旧默认 [{ams_id:0, slot_id:0}]。
 * 返回 { amsMapping2, amsMapping }——ams_mapping2 用 {ams_id, slot_id}（外挂料盘
 * ams_id=254/255）；legacy ams_mapping 值：AMS = ams*4+slot、外挂 = 虚拟料位原值。
 */
function buildAmsMapping(task, printer, fileMeta) {
  const filaments = fileMeta && Array.isArray(fileMeta.filaments) && fileMeta.filaments.length
    ? fileMeta.filaments
    : null;
  // v124 特种隔离（曼波令）：AMS 未录入特种料的槽从自动映射排除——显示料型是机端
  // 占位（随便选的），按它映射=打出废料。特种槽只能走提单「特种耗材开关」手动指定
  let specialSlots = [];
  try { specialSlots = require('../specialSlotsStore').get(printer.name); } catch { /* 无清单不隔离 */ }
  // v142（曼波令「林心怡的单老被分发到左喷嘴，左喷嘴接外挂没料导致卡死」）护栏：
  // 外挂料盘（external:true，ams_id 254/255=左/右喷嘴）不参与自动映射——左喷嘴接
  // 外挂且外挂常无料，自动映射命中它=卡死；外挂只走提单/审批手动指定（prefTray）。
  // v143c（曼波纠正「X1C 有 PETG 你识别有问题」）：余量排除撤除——remain=-1/0 是
  // 「未知」语义（RFID 缺失/第三方料盘/机端未估算），不是「空」！X1C AMS 2/3 PETG
  // 实际有料但 remain=-1 被余量护栏错误排除 → 004 误进放弃池。余量字段不参与槽位排除。
  // v145b（曼波令「A1mini 卡审批」——R20261126-002 实案）：外挂排除**只适用于有 AMS
  // 的机器**（H2D：AMS 主供料+外挂是可能没料的额外路径）；纯外挂机（A1mini/P1S 无
  // AMS，外挂=唯一供料）外挂排除=全供料排除=机器废掉。判定：存在非外挂 AMS 槽才排外挂
  const _allTrays = (printer.ams || []).filter((t) => t.type
    && trayAllowed(t, task.materialExclude)
    && !specialSlots.includes(t.slot));
  // v182（曼波裁决 2026-12-15，分型语义——H2D 与 X1C 处理逻辑完全不一样）：
  // 【双喷嘴机（H2D，nozzles≥2）】外挂独享一个喷嘴（ams_id 254/255=左/右喷嘴，机端
  //   按 ams_id 分料道天然喷嘴隔离）→外挂盘与 AMS 槽**同池参与匹配**（料型/色决定）。
  // 【单喷嘴机（X1C 类，nozzles<2）】AMS 与外挂料道二选一（机端单料道）——**按当前
  //   装载状态互斥**：外挂盘在位（type 非空）=外挂激活，AMS 槽临时排除；外挂取走后
  //   AMS 自动恢复。混合装载时绝不混池选槽。
  // v142 原事故（外挂无料被命中→左喷嘴卡死）的当代防线：外挂盘 type 非空才进候选
  // （无料盘无 RFID 条目）+断料 HMS 暂停兜底（v125 链）。prefTray 手动指定优先级不变。
  const extTrays = _allTrays.filter((t) => t.external);
  const singleNozzle = !Array.isArray(printer.nozzles) || printer.nozzles.length < 2;
  const trays = singleNozzle && extTrays.length ? extTrays : _allTrays;
  // v169 槽位评分器（特征回归底层，shadow 默认）：对过硬闸的候选槽跑一次评分——
  // 结果随台账 basis 落档供对拍，shadow 模式下**不影响选槽结果**（现行 autoMapEntry
  // 规则不动）；active 模式（TRAY_SCORER_MODE=active）由曼波裁决后另行接线。
  let shadowScore = null;
  try {
    const trayScorer = require('../trayScorer');
    const firstNeed = filaments && filaments[0] && filaments[0].type ? filaments[0].type : (task && task.materialType) || null;
    if (firstNeed) {
      const slotStats = (() => { try { return require('../machineLearning').slotStatsFromRecords(require('../reservationStore').list(), printer.name); } catch { return {}; } })();
      shadowScore = trayScorer.score({ materialType: firstNeed, color: task && task.color }, trays, slotStats);
    }
  } catch { /* 评分旁路——绝不影响映射主链 */ }
  // v97 用户指定色（仅 hex 通道；色名不参与直通映射）——对首条用料生效，多色件其余随文件
  const userHex = parseHexColor(task && task.color);
  const colorNotes = [];
  const mapFilament = (f, i) => {
    const r = autoMapEntry(f, trays, i === 0 ? userHex : null);
    if (r.level === 'user-downgrade') {
      colorNotes.push({
        index: i,
        requested: `#${userHex}`,
        trayType: r.tray && r.tray.type,
        trayColorHex: r.tray && r.tray.colorHex ? `#${String(r.tray.colorHex).replace('#', '').toUpperCase()}` : null,
        dist: r.dist,
        material: (f && f.type) || '', // v102：材料上下文随 note（轨迹文案防「跨耗材」误读）
      });
    }
    return r.entry;
  };
  const entries = [];
  const prefTrays = Array.isArray(task.prefTrays) ? task.prefTrays : null;
  if (prefTrays && prefTrays.some((t) => t && Number.isInteger(t.amsId) && Number.isInteger(t.trayId))) {
    // 逐条对齐：条目数取 max(指定数组, 文件用料)，缺料条目按文件用料自动匹配
    const n = Math.max(prefTrays.length, filaments ? filaments.length : 0);
    for (let i = 0; i < n; i++) {
      const pt = prefTrays[i];
      if (pt && Number.isInteger(pt.amsId) && Number.isInteger(pt.trayId)) {
        entries.push({ ams_id: pt.amsId, slot_id: pt.trayId }); // 指定即权威——不做颜色降级播报
      } else if (filaments && filaments[i]) {
        entries.push(mapFilament(filaments[i], i));
      } else if (i === 0) {
        entries.push({ ams_id: 0, slot_id: 0 });
      }
    }
  } else if (task.prefTray && Number.isInteger(task.prefTray.amsId) && Number.isInteger(task.prefTray.trayId)) {
    const pref = task.prefTray;
    entries.push({ ams_id: pref.amsId, slot_id: pref.trayId });
    if (filaments && filaments.length > 1) {
      for (let i = 1; i < filaments.length; i++) {
        entries.push(mapFilament(filaments[i], i));
      }
    }
  } else if (filaments) {
    for (let i = 0; i < filaments.length; i++) {
      entries.push(mapFilament(filaments[i], i));
    }
  } else {
    entries.push({ ams_id: 0, slot_id: 0 });
  }
  const amsMapping = entries.map((e) => (e.ams_id >= 254 ? e.ams_id : e.ams_id * 4 + e.slot_id));
  // v169：shadow 评分结果随帧返回（dispatcher 落台账时并入 basis；shadow 不改 entries）
  return {
    amsMapping2: entries,
    amsMapping,
    colorNotes,
    shadowScore: shadowScore ? { scorer: shadowScore.scorer, mode: shadowScore.mode, basis: shadowScore.basis } : null,
  };
}

// ============================================================
// 任务文件读取（按来源谓词路由；feishu/client 无真机连接，可安全落在本层）
// ============================================================

/** 按任务来源取切片/模型文件 buffer */
async function loadTaskFile(task) {
  if (isApprovalTask(task)) {
    return downloadApprovalAttachment(task.fileToken, task.fileName);
  }
  if (isLocalTask(task)) {
    return fs.promises.readFile(task.filePath);
  }
  return downloadFile(task.fileToken);
}

module.exports = {
  parseHmsTs,
  freshHmsCount,
  isHumanCancelFailReason,
  isMachineCancelRawStatus,
  HUMAN_STOP_TTL_MS,
  brandForFile,
  brandForFileWithMeta,
  staleThresholdMs,
  isApprovalTask,
  isLocalTask,
  isMirrorTask,
  buildLocalTask,
  parseTaskColors,
  trayAllowed,
  trayPreferred,
  parseHexColor,
  colorDistance,
  hexToRgb,
  materialMatch,
  autoMapEntry,
  buildAmsMapping,
  loadTaskFile,
};
