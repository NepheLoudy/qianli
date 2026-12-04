const fs = require('fs');
const path = require('path');
const config = require('../config');
const bitableApi = require('../feishu/bitable');
const { downloadFile, downloadApprovalAttachment } = require('../feishu/client');
const { sendMessage, buildJobFailedCard } = require('../feishu/bot');
const quietHours = require('../utils/quietHours');
const { isUnslicedFileName } = require('../utils/fileTypes');
const printerManager = require('../printer/manager');
const reservationService = require('./reservation');
const reservationStore = require('./reservationStore');
const slicerExtract = require('./slicerExtract');
const autoSlice = require('./autoSlice');

const isUnslicedFile = (r) => isUnslicedFileName(r && r.fileName);
const plaza = require('./plaza');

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

// 打印成功回执即清机端残留（2026-10-26 曼波令「程序自己拿成功回执清理状态」）：
// 闪铸完成/取消后的屏幕弹窗会挡后续控制与上传（A5P 8080 半死实案）——成功回执一到位
// 就远程点掉（stateCtrl setClearPlatform），不等人工跑现场；拓竹 FINISH 残留不锁存储
// （P1S/X1C 对照实证）且 clean_print_error 清不动它，不空发。fire-and-forget：清屏失败
// 只记日志，绝不进完成收尾路径
function cleanupMachineAfterJob(printerId, printerName) {
  try {
    const st = printerManager.getApiStates().find((p) => p.id === printerId);
    if (!st || (printerManager.brandOf(st.model) || 'bambu') !== 'flashforge') return;
    printerManager.cleanPrintErrorOnPrinter(printerId).catch((err) =>
      console.warn(`[分发] ${printerName || printerId} 完成后清屏失败:`, err.message));
  } catch (err) {
    console.warn(`[分发] ${printerName || printerId} 完成后清屏调度失败:`, err.message);
  }
}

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

// 任务来源谓词（2026-10-05 本地化改造）：
//   'approval' = 旧飞书审批实例源（不写任何表，状态由引擎内存/状态文件追踪）
//   'local'    = 自建前后端预约源（状态回写 reservationStore；文件在本地 uploads）
//   其余（无 fileSource / 'mirror'）= 旧多维表格镜像源（写镜像表，遗留兼容）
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
  try { specialSlots = require('./specialSlotsStore').get(printer.name); } catch { /* 无清单不隔离 */ }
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
  const hasAmsTray = _allTrays.some((t) => !t.external);
  const trays = hasAmsTray ? _allTrays.filter((t) => !t.external) : _allTrays;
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
  return { amsMapping2: entries, amsMapping, colorNotes };
}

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

/** 本地预约状态回写（store 同步抛错，吞掉以保证分发链不因存储抖动中断） */
function storeSafe(fn, label) {
  try {
    fn();
  } catch (err) {
    console.error(`[分发] 预约状态回写失败(${label}):`, err.message);
  }
}

/**
 * 给指定用户发飞书私信（v134 曼波令「点了取件但事实上没取的人也发个警告——
 * 是取件人不是打印人」）：userId 是本系统 authStore 用户 id。未绑定飞书/用户不存在
 * 静默跳过（页面/plaza 可见）。fire-and-forget 永不阻塞主流程。
 */
function notifyUserDm(userId, text, label = 'dm-user') {
  setImmediate(() => {
    try {
      const user = require('./authStore').getUserById(userId);
      const openId = user && user.feishuOpenId;
      if (!openId) return;
      const { sendTextToUser } = require('../feishu/bot');
      // v148（审查 P2）：接静默期积压闸——与 notifyApplicantDm 口径对齐（深夜不直发）
      const dmPayload = { openId, text: `${text}\n—— 打印预约机器人` };
      if (require('../utils/quietHours').gatePayload('dm-text', dmPayload, label)) return;
      sendTextToUser(dmPayload.openId, dmPayload.text).catch((err) =>
        console.warn(`[DM] ${label} 发送失败:`, err.message));
    } catch (err) {
      console.warn(`[DM] ${label} 组装失败:`, err.message);
    }
  });
}

// ============================================================
// 队列/打印中状态持久化（2026-09-13 口径：重启不丢队列）
// 文件放项目外数据目录（DISPATCH_STATE_FILE，默认项目根 .dispatch-state.json），
// 部署清目录不再丢状态；known 截尾保存防止无限增长。
// ============================================================
const STATE_FILE = process.env.DISPATCH_STATE_FILE || path.join(__dirname, '..', '..', '.dispatch-state.json');
try { fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true }); } catch { /* 目录不可建时退化为不持久化，分发本身不受影响 */ }
const KNOWN_CAP = 2000;
const GIVEN_UP_CAP = 200; // givenUp 持久化截尾（人工恢复通道的容量护栏）
const REPRINT_GUARD_MS = 30 * 60 * 1000; // 短时复打熔断窗口（2026-10-29 热修68）
const PICKUP_CODE_TTL_MS = 24 * 3600 * 1000; // 取件码有效期（2026-10-29）：取件可能隔天，给足 24h

// ============================================================
// 打印分发引擎：任务队列 + 空闲触发匹配
//
// 触发时机：新任务入队 / 打印机空闲变迁（jobEvent）/ 对账周期
// 匹配规则：指定打印机优先 → AMS 材料类型+颜色近似匹配 → 加急优先
//          （「负载最少」选机为预留，未实现）
// 执行链：飞书下载 3mf → SFTP 上传打印机 → MQTT project_file 下发 → 状态写表
// 播报：开始/完成/失败 关键节点卡片；缺料提醒按间隔节流
// ============================================================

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

/**
 * 群播出口：晚间静默窗口（默认 02:00–09:00）内不直接发送，卡片落盘积压、
 * 窗口结束原样补发（打印机控制/写表/队列匹配不延迟，只有消息延后）
 */
function announce(name, card, onError, targetUrl) {
  // 群播全面关闭（2026-10-28 曼波令「机械组播报全面关闭」）：打印进程改私信申请人本人
  // （notifyApplicantDm，见各事件钩子）——完成/失败/取消等状态 DM 到人，页面与放弃池兜底。
  // v160 复活为「管理员简报通道」（全量审查 A/D 线 P0 实锤：15 处调用点全静默丢弃——
  // 改派建议/缺料/放弃池/失联播报全部假发送，注释声称已播报实际零触达）：转投
  // sendFailureReport 同款 webhook（PRINTER_ALERT_WEBHOOK_URL，绕静默期直发），30min 同名节流。
  // 管理员简报≠用户通知：用户触达仍走 notifyApplicantDm 各事件钩子。
  try {
    const text = typeof card === 'string' ? card
      : (card && card.elements && card.elements[0] && card.elements[0].content) || JSON.stringify(card).slice(0, 200);
    if (!text) return;
    const now = Date.now();
    if (!announce._throttle) announce._throttle = new Map();
    const last = announce._throttle.get(name);
    if (last && now - last < 30 * 60 * 1000) return; // 同名 30min 节流
    announce._throttle.set(name, now);
    if (announce._throttle.size > 200) announce._throttle.clear();
    const webhook = process.env.PRINTER_ALERT_WEBHOOK_URL || process.env.BOT_WEBHOOK_URL;
    if (!webhook) return;
    const payload = { msg_type: 'text', content: { text: `【${name}】${text}` } };
    require('http').request(webhook.startsWith('https') ? webhook : webhook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, timeout: 8000 }, (res) => {
      res.resume();
    }).on('error', (err) => console.warn(`[简报] ${name} 发送失败:`, err.message))
      .end(JSON.stringify(payload));
  } catch (err) {
    console.warn(`[简报] ${name} 组装失败:`, err.message);
  }
}

/**
 * 打印机报错群播（2026-11-19 v116 曼波令「任何打印机报错都往 3D 打印群发一份报告」）：
 * 真故障（人因终止不报——有人手动停的不用群里喊）发 3D 打印群报告卡。
 * - 绕过 announce 的「群播全面关闭」空壳：报错报告是运维信号，直接发（不走静默积压）
 * - 同机同因 30 分钟节流（HMS 报文高频、同一次失败多路触发不刷屏）
 * - webhook 走 bot.alertWebhookUrl（PRINTER_ALERT_WEBHOOK_URL 优先，回落 BOT_WEBHOOK_URL）
 */
const failureReportThrottle = new Map(); // key → lastAt（内存态）
function sendFailureReport(printerName, reason, detail, throttleKey) {
  try {
    const key = `${printerName}|${throttleKey || String(reason || '').slice(0, 40)}`;
    const now = Date.now();
    if (failureReportThrottle.get(key) && now - failureReportThrottle.get(key) < 30 * 60 * 1000) {
      console.log(`[报错群播] 节流命中（${key}）——30 分钟内同机同因不重发`);
      return;
    }
    if (failureReportThrottle.size > 400) failureReportThrottle.clear(); // v148（审查 P2）：容量护栏
    failureReportThrottle.set(key, now);
    // v147（曼波令「群通知给具体问题描述而不是发个错误码」）：reason 里可解析的数字码
    // 翻译成「码（人话描述｜阶段）」——未知码原样保留（调研码表产出后扩 errorCodes.js）
    const ec = require('./errorCodes');
    const reasonText = String(reason || '未知原因').replace(/\d{5,}/g, (m) => {
      const t = ec.describeText(Number(m));
      return t === m ? m : t;
    }).slice(0, 200);
    const card = require('../feishu/bot').buildTextCard(
      `🖨 ${printerName} 打印异常报告`,
      [
        `**${printerName}** 报错：${reasonText}`,
        detail ? String(detail).slice(0, 400) : '',
        `⏱ ${new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}`,
        `处置：观察台查看机况/画面，人工介入后正常派单不受影响`,
      ].filter(Boolean).join('\n'),
    );
    require('../feishu/bot').sendMessage(card, config.bot.alertWebhookUrl)
      .then(() => console.log(`[报错群播] 已发 3D 打印群：${printerName} ${String(reason || '').slice(0, 60)}`))
      .catch((err) => console.error('[报错群播] 发送失败:', err.message));
  } catch (err) {
    console.error('[报错群播] 组装失败:', err.message);
  }
}

class Dispatcher {
  constructor() {
    this.queue = [];              // 待分发任务（按优先级排序后）
    this.known = new Set();       // 已处理过的 recordId（防事件与对账重复入队）
    this.printing = new Map();    // printerId → task（正在执行）
    this.completedCount = new Map(); // printerId → 累计完成数（预留：按负载选机未实现，只写不读）
    this.lastMaterialRemind = 0;  // 缺料提醒节流
    this.matching = false;        // 匹配过程串行化
    this.givenUp = new Map();     // 重试耗尽退出的任务（recordId → task，供 /print-dispatch 人工恢复）
    // 打完等回执闸（2026-10-28 曼波令「第一个件打完了在预约界面要回执才行」）：
    // printerId → recordId。completeTask 一律置闸——该机在取件确认前不开打队列中的
    // 下一件（板上件没取走就开新件会撞板/挤料，且装配件要先试装）。回执接口清闸并
    // 触发匹配；状态落盘防重启丢闸
    this.receiptHold = new Map();
    // v99 排队池修复：闸挂置时刻（printerId → ts）——TTL 自动放行的计时源。
    // 与 receiptHold 同步增删、同落盘；旧档无此键时恢复按「现在」起算（不误摘）
    this.receiptHoldAt = new Map();
    // v126 视觉待核态（两段化确认）：recordId → {printerId, printerName, at, baseSnap, confirmSnap,
    //   remindCount, lastRemindAt, diffPct?, note?, occupied?}（v130：确认即判时写 diff 结果）
    // 落盘防重启丢待办；判定 taken/onboard 后移除
    this.visualPending = new Map();
    // v128 取件闸与门（曼波令「自动视觉判定 AND 人工放行」）：打完自动置闸的机器需
    // 双条件满足才开打——visualClear（15 分钟轮询摄像头 diff 判板空）AND manualRelease
    // （人工放行按钮）。printerId → {recordId, visualClear, visualDiffPct, visualAt,
    //   visualFailCount, manualRelease, manualBy, updatedAt}
    // 落盘防重启；manual-* 人工置闸不经与门（运维意图原样保留）
    this.releaseGate = new Map();
    this.pickupCodes = new Map(); // 取件码 → {recordId, printerId, expiresAt}（内存态）
    // v112 存储熔断（曼波令「553 自动熔断」）：553+sdcard=false=机端存储掉挂载（U 盘被拔/
    // 卡掉挂，X1C 11-08 与 H2D 11-15 两案）——该机停派直至 sdcard 恢复（热插回/重启），
    // 防后续单子排队陪葬重试。printerId → {at, recordId}。内存态：服务重启自然清零
    // （重启后首轮上传探测就是恢复验收），sdcard 恢复也会被 sweepStorageHold 主动解除
    this.storageHold = new Map();
    this._lastBaseSnaps = new Map(); // v130：printerId → 最近「板上件」基准照路径（completeTask 拍摄）
    // v131 外部占用感知（曼波令 2026-11-22「机端再次打印系统没认到，放行新件会出大事」）：
    // 机端屏幕「再次打印」/Studio 直打不经系统 printing 池——此前 jobEvent 全分支对无系统
    // 任务的机静默，直打完成回空闲后队列单直打下发=撞板。printerId → {at, file, event}
    // （reconciled=对账补登记）。内存态：重启丢失由 _sweepExternal 对账自愈补登记
    this.externalBusy = new Map();
    // v133 自动视觉轮询状态：printerId → {streak, lastVerdictAt, lastRemindAt, running}
    this._externalWatchState = new Map();
    // v139 灯常闭策略（曼波令「开灯-拍照-关灯必触发+人工开灯半小时自动关」）：
    //   _visualLightBusy：视觉拍照开灯中的机器（30min 巡检跳过——不打架核心）
    //   _manualLightOn：printerId → 首次发现人工开灯时刻（检测报文 lights.chamber>0；
    //     视觉开灯不记入——拍完即关，不占 30min 计时）
    this._visualLightBusy = new Set();
    this._manualLightOn = new Map();
    this.humanStops = new Map();  // printerId → {at, reason}：系统发起的停止意图（failed/idle 事件消费）
    this.inFlight = [];           // 分发进行中的任务（已出队未入 printing；落盘携带，重启重回队列）
    this.dispatching = new Set(); // 正在分发中的 printerId（人工指定 vs 自动匹配互斥闸门；
                                  // 刻意不持久化——崩溃后清零重新评估，残留锁才危险）
    this.timer = null;
    this.saveTimer = null;        // 落盘防抖
    this.exitHooked = false;      // 进程退出冲刷只挂一次
    this.queueSweepTimer = null;  // 队列兜底推进定时器（事件缺失时防卡死）
    this.visualWatchTimer = null; // v128：视觉轮询定时器（15 分钟）
    this.receiptTtlTimer = null;  // v99：取件闸 TTL 巡检定时器
  }

  start() {
    // 审查修复（v62）：独立 started 闸——原 `if (this.timer) return` 在审批直连模式下
    // 恒不设防（timer 只在 else 分支赋值），重复调用 start 会二次 bindPrinterEvents
    // （收尾逻辑跑两遍）并重跑 restoreState 覆盖内存队列
    if (this.started) return;
    this.started = true;
    this.restoreState();
    this.hookExitFlush();
    // printing 幽灵巡检（2026-09-13）：finish 事件落在停机/打印机离线窗口时 completeTask
    // 永不执行——打印中超过 STALE 倍数打印时长仍卡着的任务，按打印机当前实况补完成/继续等
    if (!this.staleTimer) {
      this.staleTimer = setInterval(() => {
        this.sweepStalePrinting().catch((err) => console.error('[分发] printing 巡检失败:', err.message));
      }, 10 * 60 * 1000);
    }
    // v99 取件闸 TTL 巡检（排队池修复）：闸挂置超时自动放行，防单闸堵死机型队列
    // v112 存储熔断解除巡检同节奏：熔断机器 sdcard 恢复 → 自动解除+恢复队列
      if (!this.receiptTtlTimer) {
      this.receiptTtlTimer = setInterval(() => {
        try { this.sweepReceiptHoldTtl(); } catch (err) { console.error('[分发] 取件闸 TTL 巡检失败:', err.message); }
        try { this.sweepStorageHold(); } catch (err) { console.error('[分发] 存储熔断解除巡检失败:', err.message); }
        try { this.sweepVisualPending(); } catch (err) { console.error('[分发] 视觉待核巡检失败:', err.message); }
        try { this._sweepExternal(); } catch (err) { console.error('[分发] 外部占用对账失败:', err.message); }
        try { this.sweepChamberLights(); } catch (err) { console.error('[灯巡检] 失败:', err.message); }
      }, 10 * 60 * 1000);
      // v131b（008 撞机窗口实案）：部署重启后 manager 状态真空期+对账首轮要等 10 分钟
      // ——外部占用补登记延迟即撞板窗口（008 在重启后 1 分钟提交直发 H2D 实锤）。
      // 启动 45 秒后先跑一轮对账（留 MQTT 重连+首报文时间）
      setTimeout(() => {
        try { this._sweepExternal(); } catch (err) { console.error('[分发] 外部占用首轮对账失败:', err.message); }
      }, 45 * 1000);
    }
    // v146（曼波裁决「我要的就是下一个人发单时才触发——机器不知道我什么时候取件」）：
    // v133 的 5 分钟主动轮询退役（空转拍照+灰区循环无意义）——取件验收改为**发单触发**：
    // 有人发单被闸挡住排队时触发一次验收（_acceptanceOnDispatch，板空即放行该单直接开打）。
    // sweepVisualPending（确认后复核）与 _sweepExternal（直打对账）保留
    // v134：v128 visualWatch 定时器退役——releaseGate 从未有写入点（核查两代实锤），
    // visualWatch 遍历空 Map 空转；其职责（持闸机自动视觉判定）已由 v133 external 轮询
    // + v134 sweepVisualPending 2min 首拍不限次重判全面接管。方法本体保留（测试引用）
    // 队列兜底推进（2026-10-16 曼波真单卡滞修复）：事件驱动的匹配在「状态恢复但事件缺失」
    // （FAILED→IDLE 恢复、重连后首报文、报文丢包）下会静默停摆——队列非空时每分钟补一轮；
    // 匹配侧有串行闸与多重门控，空转只读无副作用
    if (!this.queueSweepTimer) {
      this.queueSweepTimer = setInterval(() => {
        if (this.queue.length > 0) this.trigger('queue-sweep');
      }, 60 * 1000);
    }
    if (config.approval.enabled) {
      // 审批直连主通道：事件秒级且可靠，镜像表对账只会造成重复入队，关闭
      console.log('[分发] 审批直连主通道，表格对账已关闭');
    } else {
      // 对账兜底：网关事件丢失时分钟级补漏（审批表「已通过」未入队的记录）
      this.timer = setInterval(() => {
        this.reconcile().catch((err) =>
          console.error('[分发] 对账失败:', err.message)
        );
      }, Math.max(config.dispatch.reconcileMinutes, 1) * 60 * 1000);
      this.reconcile().catch(() => {});
      console.log(`[分发] 引擎已启动（对账间隔 ${config.dispatch.reconcileMinutes} 分钟）`);
    }
    this.bindPrinterEvents();
    // 启动即匹配一轮（2026-09-17）：审批直连分支此前提前 return，重启恢复的队列
    // 滞留不触发匹配；matching 串行闸防重入，重复触发幂等
    this.trigger('restore');
  }

  bindPrinterEvents() {
    printerManager.on('jobEvent', ({ printer, event, prevState, rawStatus }) => {
      const task = this.printing.get(printer.id);
      const external = this.externalBusy.get(printer.id); // v131：机端直打（无系统任务）的占用标记
      if (event === 'finish') {
        const humanStop = this.consumeHumanStop(printer.id);
        if (task && (humanStop || task.humanStopRequested)) {
          console.log(`[分发] ${printer.name} 人工停止后收到完成态（${humanStop ? humanStop.reason : '停机标记'}）→ 按取消收尾`);
          this.humanTerminateTask(task, printer).catch((err) =>
            console.error('[分发] 人工终止收尾失败:', err.message)
          );
        } else if (task) {
          this.completeTask(task, printer);
        } else if (external) {
          // v131：机端直打完成——板上件没走系统流程，置取件闸防队列单直打撞板
          this._settleExternal(printer, external, '完成');
        }
      } else if (event === 'paused') {
        // v125 机端自动暂停群播（曼波令实案 R20261120-001：HMS 警告触发 PAUSE，通知链
        // 全哑——「暂停」不是 failed 事件）。机端报错自动停机=运维信号 → 3D 打印群报告
        // （sendFailureReport 自带 30 分钟同机同因节流）。任务保持在打印池（暂停可恢复），
        // 人到机器旁处理即可，恢复继续打不打断队列。
        // v155i（曼波实案 2026-11-29 H2D 断料暂停 HMS 131073）：报错码接 errorCodes 人话
        // 翻译 + 可执行动作——「耗材用尽→人工续料后点恢复」直接进群播，不再只报裸码。
        const hmsTail = Array.isArray(printer.hms) && printer.hms.length
          ? printer.hms[printer.hms.length - 1] : null;
        const hmsCode = hmsTail ? String(hmsTail.code || hmsTail.attr || '') : '';
        const progress = Number(printer.progress) || 0;
        const hmsVal = Number(hmsTail && (hmsTail.code || hmsTail.attr)) || 0;
        const ec = require('./errorCodes');
        const hmsDesc = hmsVal > 0 ? ec.describeHmsDecimal(hmsVal) : null;
        // v155q（曼波令「c5p 的报错识别和播报机制也没有做」）：闪铸暂停走 errorCode 通道
        // （报文 E0163 字母数字串，/detail 原始字段）——此前只读拓竹 HMS/failReason，
        // 闪铸暂停永远「HMS 未知」。C5P 断料暂停 E0163 实锤（status:pause + errorCode）。
        const ffCode = String(printer.errorCode || '').trim();
        const ffDesc = ffCode ? ec.describeFlashforge(ffCode) : null;
        let reasonLine;
        let actionLine;
        if (hmsDesc) {
          reasonLine = `${hmsDesc.desc}（HMS ${(hmsVal >>> 16).toString(16).padStart(4, '0')}-${(hmsVal & 0xffff).toString(16).padStart(4, '0')} / ${hmsCode}）`;
          actionLine = `——${hmsDesc.action}`;
        } else if (ffDesc) {
          reasonLine = `${ffDesc.desc}（闪铸码 ${ffCode}）`;
          actionLine = `——${ffDesc.action}`;
        } else {
          reasonLine = `HMS ${hmsCode || printer.failReason || printer.printError || (ffCode ? `闪铸码 ${ffCode}（待真机核对语义）` : '未知')}`;
          actionLine = '——打印已挂起等人工处理，恢复后继续';
        }
        sendFailureReport(
          printer.name,
          `机端自动暂停：${reasonLine}${progress ? `（进度 ${progress}%）` : ''}${actionLine}`,
          task ? `单据：${task.applicationNo || task.recordId}（${(task.fileName || '').slice(0, 50)}）` : '',
          'paused',
        );
        if (task) {
          storeSafe(() => reservationStore.appendHistory(task.recordId,
            `机端自动暂停：${reasonLine}${actionLine}`), 'paused-report');
          // v160 F2（全量审查 D 线 P0 实案：A5P 断料暂停夜间零 DM，申请人可能永远不知道）：
          // 暂停即 DM 申请人（含人话原因+可执行动作）——静默期自动积压晨发；30min 同单节流
          storeSafe(() => {
            require('./reservation').notifyApplicantDm(task.recordId,
              `⏸ 你的打印单（${(task.fileName || '').slice(0, 30)}）在 ${printer.name} 上自动暂停：${reasonLine}${actionLine}${progress ? `（当前进度 ${progress}%）` : ''}`);
          }, 'paused-dm');
          // v159c 熔断（曼波令「文件到机子断了的报错程序应该主动熔断取消掉打印并通知其报错
          // 而不是让我手动取消」——R20261202-008 实案：14:04:15 开打 → 14:05:52 HMS 196649
          // （0300-0029 运动控制段）暂停 progress=0 → 只播报等人工，曼波被迫手动取消）：
          // **start 后 EARLY_FAIL_MS 内 progress=0 的暂停 = 文件级失败**（切片设置/文件问题，
          // 机器根本没打起来）→ 主动熔断：取消任务+通知申请人，不占机器不等人。
          // progress>0 的暂停（断料/堵料等打印中问题）仍走「等人工处理」语义，不熔断。
          const EARLY_FAIL_MS = Number(process.env.EARLY_FAIL_ABORT_MS || 5 * 60 * 1000);
          const startedAt = task.startedAt ? Number(task.startedAt) : null;
          const withinEarly = startedAt && (Date.now() - startedAt) < EARLY_FAIL_MS;
          if (progress === 0 && withinEarly) {
            console.warn(`[分发] ⚡ 早期失败熔断：${printer.name} start 后 ${Math.round((Date.now() - startedAt) / 1000)}s 暂停 progress=0（${reasonLine}）——文件级失败，主动取消不占机`);
            storeSafe(() => reservationStore.appendHistory(task.recordId,
              `⚡ 早期失败熔断：开打 ${Math.round((Date.now() - startedAt) / 60000)} 分钟内 progress=0 报错（${reasonLine}）——判定为文件级失败（切片设置/文件问题），系统主动取消`), 'early-fail-abort');
            // v159c 语义：曼波令「主动熔断取消」——取消（不重排不占机），非 failTask 重排
            // （文件级失败重排只会再失败再占机 3 轮）；走 humanTerminateTask 同款收尾
            // （挂残件闸/置已取消），文案定制为「系统熔断」防误读「人工取消」。
            this.humanTerminateTask(task, printer, {
              noteText: `⚡ 系统早期失败熔断：开打后 ${Math.round((Date.now() - startedAt) / 60000)} 分钟内 progress=0 报错（${reasonLine}）——文件级失败自动取消`,
              dmText: `⚡ 你的打印单被系统主动取消（早期失败熔断）：开打后即报错（${reasonLine}）——判定为文件级失败（切片设置/文件问题），机器已释放。请修正切片设置后重新提交；若认为误判请联系管理员`,
              gateReason: `早期失败熔断：${reasonLine.slice(0, 30)}`,
            }).catch((err) =>
              console.error('[分发] 早期失败熔断收尾失败:', err.message));
          }
        }
      } else if (event === 'failed') {
        const humanStop = this.consumeHumanStop(printer.id);
        if (task) {
          const humanFlag = Boolean(task.humanStopRequested);
          // 2026-10-16 曼波令：机器端人工取消（0300-400C 系列）不重发——其余失败维持重排。
          // 2026-10-19：系统自己发的停止没有该码（R-004 实况 failed 直接回排队中），
          // 以 humanStops/humanStopRequested 标记同样按取消收尾。
          // 2026-10-29（热修61）：A1 老世代停止不上报 fail_reason，人因码落在 print_error
          // 位图（0x03008015 实证）——码表检查同时覆盖 failReason 与 printError 两通道；
          // 命中码表的 print_error 不算「故障证据」（热修49 类级反转不被伪证据劫持）。
          const humanCode = isHumanCancelFailReason(printer.failReason) || isHumanCancelFailReason(printer.printError);
          if (humanStop || humanFlag || humanCode) {
            console.log(`[分发] ${printer.name} 人工停止（${humanStop ? humanStop.reason : humanFlag ? '停机标记' : `人因码 ${printer.failReason || printer.printError}`}）→ 按取消收尾，不回排队`);
            this.humanTerminateTask(task, printer).catch((err) =>
              console.error('[分发] 人工终止收尾失败:', err.message)
            );
          } else {
            // 类级反转（2026-10-24 热修49，H2D R20261024-001 实案）：同一屏幕停机动作
            // 先后吐 0x0C008042 / 0 / 0x0300400C 三种 fail_reason——按码追指纹结构性
            // 失败。真实故障（断料/堵料/跌件）必带故障证据（拓竹 HMS/print_error、
            // 闪铸 errorCode），**无证据的 FAILED 默认按人为终止收尾**，只有带证据的
            // 才失败重排。误伤面：极罕见「无码真实故障」会落已取消（页面可见可重约），
            // 远小于旧行为「与人循环对抗到重试耗尽」的耗材浪费。
            //
            // 2026-10-29 热修68（H2D R20261029-004 复打实案）：证据必须**属于本次打印**——
            // 该机 hms 里躺着 2026-10-07 的陈年条目（ts_unix 实测），被当成本次故障证据，
            // 「屏幕停机 → 判真故障 → 自动复打」循环复现。三条加固：
            //   ① HMS 时效过滤：只认本次开打后的条目（无 startedAt 时退 6 小时窗口）；
            //   ② print_error 若等于 fail_reason（同值镜像），不算独立证据——只有它独有
            //      的值才可能是另一路的真实故障位；
            //   ③ 短时复打熔断（failTask 内）：同单 30 分钟内二次失败不再自动重排。
            const hmsFresh = freshHmsCount(printer.hms, task && task.startedAt);
            const pe = Number(printer.printError) || 0;
            const fr = Number(printer.failReason) || 0;
            const peIsMirror = pe > 0 && pe === fr; // 同值 = 同一路错误码的镜像，非独立证据
            // v148（曼波令「打印前机端自报错 vs 打印途中报错按类自动处理」）：已收录码的
            // phase 决策优先——before（调平/口径/文件类机端自拒，无消耗）不重排转人工
            //（重试注定再败）；during（断料/堵料/跌件，有消耗）走既有重排；human 不经此
            //（上方 humanCode 分支已收）。语义与码表 phase 一致（errorCodes.js）
            const ecDesc = (fr && require('./errorCodes').describe(fr))
              || (pe && require('./errorCodes').describe(pe))
              || null;
            if (ecDesc && ecDesc.phase === 'before') {
              console.warn(`[分发] ${printer.name} 打印前机端自拒（${ecDesc.desc}）——按码表语义不重排，转人工处理`);
              storeSafe(() => reservationStore.appendHistory(task.recordId,
                `打印前机端自拒：${ecDesc.desc}——不自动重排（重试注定再败），转人工核对机器/文件`), 'ec-phase');
              this.humanTerminateTask(task, printer).catch((err) =>
                console.error('[分发] 打印前自拒收尾失败:', err.message));
              return;
            }
            const hasErrorEvidence = hmsFresh > 0
              || (pe > 0 && !peIsMirror)
              || Boolean(String(printer.errorCode || '').trim());
            if (!hasErrorEvidence) {
              console.log(`[分发] ${printer.name} 失败无本次故障证据（failReason=${fr}，本次 HMS ${hmsFresh} 项/print_error=${pe}${peIsMirror ? '（与 fail_reason 同值镜像）' : ''}）→ 按人为终止收尾，不回排队`);
              this.humanTerminateTask(task, printer).catch((err) =>
                console.error('[分发] 人为终止收尾失败:', err.message)
              );
            } else {
              console.log(`[分发] ${printer.name} 打印失败（failReason=${fr}，本次 HMS ${hmsFresh} 项/print_error=${pe}${printer.errorCode ? '/errorCode=' + printer.errorCode : ''}）→ 自动重排`);
              this.failTask(task, printer, '打印机上报失败状态');
            }
          }
        } else if (external) {
          // v131：机端直打失败/取消——板上可能有残留件或半成品，同样置闸（fail-safe）
          this._settleExternal(printer, external, '异常结束');
        }
      } else if (event === 'start') {
        // 预估时长捕获（v46）：start 时刻打印机已算出本任务 ETA（mc_remaining_time，
        // 分钟）——幽灵巡检阈值从固定 12h 变动态（预估×2 且 ≥1h）
        if (task && Number(printer.remainingMinutes) > 0) {
          task.expectedMinutes = Number(printer.remainingMinutes);
          console.log(`[分发] 任务 ${task.applicationNo || task.recordId} 预估时长 ${task.expectedMinutes} 分钟（巡检阈值随之动态化）`);
        } else if (!task && !external) {
          const file = String(printer.subtaskName || rawStatus || '').trim() || '未知文件';
          if (this.receiptHold.has(printer.id)) {
            // v131b（核查 #5，曼波裁决「先警示」）：持闸机上又起机端直打——板上原有件
            // 未取，直打撞板风险高。不拦（拦不住机端行为），plaza 高声警示。
            // v160 F6（全量审查 C 线 R2 P1 实锤：持闸机直打此前不登记——finish/failed/idle
            // 收尾分支 task 与 external 均空→直打完成零收尾，闸对着新件判「有件」永不放行，
            // 队列等 24h TTL 放行时新件还在板上→撞板）：补登记 externalBusy（underHold 标记），
            // 完成收尾走 _settleExternal 换新闸覆盖。
            const file = String(printer.subtaskName || rawStatus || '').trim() || '未知文件';
            this.externalBusy.set(printer.id, { at: Date.now(), file, event: 'start', underHold: this.receiptHold.get(printer.id) });
            this._logExternalJob(printer.name, file, 'start:持闸机上直打（撞板风险警示）', Date.now()); // v149：plaza off 时留档
            console.warn(`[分发] ⚠️ ${printer.name} 取件闸挂起期间开始机端直打「${file}」——已登记跟踪，完成时置新闸；板上可能还有未取件，撞板风险！`);
            plaza.append({ event: '持闸机直打警告', title: `⚠️ ${printer.name} 板上未确认取件却又开始机端直打「${file}」——请立即到场确认，撞板风险！` });
          } else {
            // v131：外部占用开始（机端「再次打印」/Studio 直打）——系统纳入监控，
            // 选机层按忙机排队；完成/异常由 finish/failed/idle 的 external 分支收尾置闸
            this.externalBusy.set(printer.id, { at: Date.now(), file, event: 'start' });
            this._logExternalJob(printer.name, file, 'start', Date.now());
            console.log(`[分发] 🔎 外部占用登记：${printer.name} 机端直打「${file}」（非系统派单）——队列单将自动排队`);
            plaza.append({ event: '机端直打', title: `${printer.name} 开始机端直打「${file}」（非系统派单）——系统纳入监控，队列单将自动排队` });
          }
        }
      } else if (event === 'idle') {
        // 打印中断电/断联恢复场景（2026-09-27）：PRINTING→IDLE 直接回空闲，
        // 跳过了 FINISH/FAILED——printing 里的旧任务成幽灵，新任务分发时
        // printing.set 会静默覆盖、旧任务永久丢追踪（表格停在假「打印中」）。
        // 放行前先按失败收尾（写回「排队中」+ 重排/重试通道），再触发下一轮匹配
        const ghost = this.printing.get(printer.id);
        const humanStop = this.consumeHumanStop(printer.id);
        if (ghost) {
          // 终态清态 ≠ 打印中断（2026-10-19 P1S 真单假失败）：新任务刚下发时，上一单的
          // FINISH/FAILED 会先清回 IDLE，再进 PREPARE→RUNNING（P1S 实测间隔 28s）。
          // 旧逻辑把这次 IDLE 当幽灵失败，开打 9s 就发「打印异常」卡并回滚排队。
          const prev = String(prevState || '').toUpperCase();
          const terminalClear = prev === 'FINISH' || prev === 'FAILED';
          if (humanStop || ghost.humanStopRequested) {
            // 系统发起的停止：直回空闲也按人工取消收尾（不回排队）
            console.log(`[分发] ${printer.name} 人工停止（${humanStop ? humanStop.reason : '停机标记'}）→ 直回空闲按取消收尾`);
            this.humanTerminateTask(ghost, printer).catch((err) =>
              console.error('[分发] 人工终止收尾失败:', err.message)
            );
          } else if (terminalClear) {
            console.log(`[分发] ${printer.name} ${prev}→IDLE 为上一单终态清除（非中断），任务 ${ghost.applicationNo || ghost.recordId} 继续观察`);
          } else if (isHumanCancelFailReason(printer.failReason) || isHumanCancelFailReason(printer.printError)) {
            // 幽灵收尾同样尊重人工取消码（直回空闲但残留取消码时不当失败重排）。
            // v133e（P1S R20261123-002/006 实案）：老世代（P1/A1）机端屏幕停止不上报
            // fail_reason，人因码落在 print_error 位图（0x0300C000 实测）——idle 分支
            // 此前只查 failReason（failed 分支热修61 早是双通道），机端停止被当幽灵
            // 失败无限重排，30 分钟熔断进放弃池。与 failed 分支（:605）同口径双通道。
            console.log(`[分发] ${printer.name} 机端人工停止（人因码 failReason=${printer.failReason || '-'}/printError=${printer.printError || '-'}）→ 按取消收尾，不回排队`);
            this.humanTerminateTask(ghost, printer).catch((err) =>
              console.error('[分发] 人工终止收尾失败:', err.message)
            );
          } else if (isMachineCancelRawStatus(rawStatus)) {
            // 闪铸机端屏幕取消（热修47）：canceling/cancel 原始态即人工意图，
            // 按取消收尾——此前走幽灵失败重发，与人循环对抗直到重试耗尽
            console.log(`[分发] ${printer.name} 机端人工取消（原始态 ${rawStatus}）→ 按取消收尾，不回排队`);
            this.humanTerminateTask(ghost, printer).catch((err) =>
              console.error('[分发] 人工终止收尾失败:', err.message)
            );
          } else {
            console.warn(`[分发] 打印机 ${printer.name} 由${prev || '首报文'}直回空闲且无完成事件，按失败收尾幽灵任务: ${ghost.applicationNo || ghost.recordId}`);
            this.failTask(ghost, printer, '打印机回空闲且无完成事件').catch((err) =>
              console.error('[分发] 幽灵任务收尾失败:', err.message)
            );
          }
        } else if (external) {
          // v131：机端直打结束直回空闲——含中断（非终态清除）与 FINISH/FAILED 报文丢失
          // 只见终态清除的场景（v131b 核查：后者此前漏清标记）。板上件没走系统流程，
          // 一律置闸 fail-safe
          this._settleExternal(printer, external, prevState ? `${prevState}→IDLE 收尾` : '中断回空闲');
        }
        this.trigger('printer-idle');
      }
    });
  }

  /**
   * v131：机端直打收尾（完成/异常/中断统一入口）——置取件闸（板上件没走系统流程，
   * 防队列单直打撞板）+ 拍板上件基准照（视觉判定数据源）+ 播报。闸走 TTL 自动放行
   * 语义（external- 前缀非 manual-），确认取件/视觉判定/24h TTL 三通道可摘。
   */
  /**
   * v146 失败/取消收尾挂闸（曼波裁决「失败/取消也走视觉模块」）：板上常有残件/半成品，
   * 挂 external- 闸让机器对自动匹配不可见，清板后走发单触发验收板空自动放行。
   * 与 completeTask 置闸的成功路径对称——成功/失败/取消三态闭环。
   */
  _gateResidueAfterStop(printer, task, reason) {
    const fileShort = String(task.fileName || '').replace(/\.gcode(\.3mf)?$/i, '').slice(0, 24).replace(/[^\w一-龥.-]/g, '') || 'job';
    const holdId = `external-${fileShort}-${Date.now().toString(36)}`;
    // v163 轮1（D 线 P1 泄漏）：覆盖闸前清旧闸的单据 pending——确认判「有件」进
    // visualPending 后闸被本函数顶替，旧 pending 的 rid 无人消费=孤儿（对齐 holdQueue
    // :2904-2909 既有先例）；pending 还随 statePayload 落盘，孤儿会同步膨胀状态文件
    const prevRid = this.receiptHold.get(printer.id);
    if (prevRid && !String(prevRid).startsWith('external-')) this.visualPending.delete(prevRid);
    this.receiptHold.set(printer.id, holdId);
    this.receiptHoldAt.set(printer.id, Date.now());
    this._logExternalJob(printer.name, task.fileName, `gate:${reason}`, task.startedAt);
    this.persistState();
    console.log(`[分发] 🔎 ${printer.name} ${reason}收尾——板面可能残留半成品，取件闸挂上（清板后发单验收板空自动放行）`);
    plaza.append({ event: '残板闸', title: `${printer.name} ${reason}——板面可能残留半成品已自动挂闸，请清板；清板后发单即自动验收放行` });
    // 板上残件基准照（视觉判定数据源；失败残件也值得留档）
    setImmediate(() => {
      this._snapWithLight(printer.id, printer.name, 'base-complete').then((r) => {
        if (r.ok) {
          this._lastBaseSnaps.set(printer.id, r.path);
          console.log(`[分发] 残板基准照已拍：${printer.name} → ${r.path}`);
        } else {
          this._lastBaseSnaps.delete(printer.id);
          console.warn(`[分发] 残板基准照失败：${r.error}`);
        }
      }).catch((e) => console.warn('[分发] 残板基准照异常:', e.message));
    });
  }

  _settleExternal(printer, external, how) {
    this.externalBusy.delete(printer.id);
    // v144 直打记录链（曼波令「再次打印直接跳过系统，没有记录」）：holdId 带文件短名
    // （页面/日志可读）+ 收尾落 JSONL（plaza 在 PLAZA_ENABLED!=1 时静默，直打历史此前
    // 完全无持久化痕迹——v131 前的直打更是零感知）
    const fileShort = String(external.file || '').replace(/\.gcode(\.3mf)?$/i, '').slice(0, 24).replace(/[^\w\u4e00-\u9fa5.-]/g, '') || 'job';
    const holdId = `external-${fileShort}-${Date.now().toString(36)}`;
    // v163 轮1（D 线 P1 泄漏）：同 _gateResidueAfterStop——覆盖闸前清旧闸 pending 孤儿
    const prevRid = this.receiptHold.get(printer.id);
    if (prevRid && !String(prevRid).startsWith('external-')) this.visualPending.delete(prevRid);
    this.receiptHold.set(printer.id, holdId);
    this.receiptHoldAt.set(printer.id, Date.now());
    this._logExternalJob(printer.name, external.file, `finish:${how}`, external.at);
    this.persistState();
    console.log(`[分发] 🔎 机端直打${how}：${printer.name}（${external.file || '未知文件'}）——板面待人工确认，取件闸自动挂上`);
    // v157（曼波令「打完了开始轮询打印人取件」）：直打收尾播报升级为**点名催取**——
    // 机端直打不知道打印人是谁（跳过了系统），但打完的时刻系统是知道的：群播明示
    // 「谁打的请取件/其他人可代点确认」。闸侧三通道自动化全在（任何人点确认/视觉
    // 判定板空/TTL 24h），这里补的是人的触达。
    plaza.append({ event: '机端直打收尾', title: `📦 ${printer.name} 机端直打${how}「${external.file || '未知文件'}」——**打印人请尽快取件**（其他人看到也可在状态页代点确认）；板上有件时队列单不会开打` });
    // 板上件基准照（与 completeTask 同款；失败留痕不阻塞——闸的视觉判定走无基准 fail-closed 转人工）
    setImmediate(() => {
      this._snapWithLight(printer.id, printer.name, 'base-complete').then((r) => {
        if (r.ok) {
          this._lastBaseSnaps.set(printer.id, r.path);
          console.log(`[分发] 外部任务板面基准照已拍：${printer.name} → ${r.path}`);
        } else {
          this._lastBaseSnaps.delete(printer.id); // v145（审查 P2）：拍失败清旧照——防跨任务残留照冒充
          console.warn(`[分发] 外部任务板面基准照失败：${r.error}`);
        }
      }).catch((e) => console.warn('[分发] 外部基准照异常:', e.message));
    });
    this.trigger('receipt-ack'); // 触发匹配：队列单选持闸机入队排队（v105 held 语义），闸摘自动开打
  }

  /**
   * v144 直打记录链（曼波令「再次打印直接跳过系统，没有记录」）：机端直打生命周期
   * JSONL 持久化——start（登记/对账补登记）/finish（收尾置闸，带用时）。append-only
   * 与视觉样本同模式；PLAZA_ENABLED!=1 静默时的唯一持久痕迹。失败不阻塞主流程。
   */
  _logExternalJob(printerName, file, event, startedAt) {
    try {
      const fsMod = require('fs');
      const dir = process.env.EXTERNAL_JOBS_FILE
        ? require('path').dirname(process.env.EXTERNAL_JOBS_FILE)
        : path.join(process.env.PRINTER_SNAPSHOTS_DIR || 'C:/home/qianli/bambu-data/snapshots', '_external-jobs');
      fsMod.mkdirSync(dir, { recursive: true });
      const outFile = process.env.EXTERNAL_JOBS_FILE || path.join(dir, 'external-jobs.jsonl');
      fsMod.appendFileSync(outFile, JSON.stringify({
        ts: new Date().toISOString(),
        printer: printerName,
        file: file || null,
        event, // start | finish:完成/异常结束/中断回空闲
        startedAt: startedAt ? new Date(startedAt).toISOString() : null,
        durationMin: startedAt ? Math.max(0, Math.round((Date.now() - startedAt) / 60000)) : null,
      }) + '\n');
    } catch { /* 记录失败不阻塞主流程 */ }
  }

  /**
   * v131 外部占用对账（10 分钟节奏，与 TTL/存储/视觉待核同拍）：
   * ①重启/漏报自愈：机端在打（status 打印中）但系统无单无闸无登记 → 补登记 externalBusy
   * ②假 FAILED 空转探测（H2D 2026-11-22 实案：H2 固件挂态把 gcode_state 冻结在 FAILED
   *   且对指令免疫，机端实际空闲——喷嘴 30°C/目标 0/进度 0。系统判「故障」令 v119 排队单
   *   死锁等待一个永不来的恢复事件）：FAILED 粘滞 + 温度证据空闲 → 置板面保险闸
   *   （fail-safe：板上若有残留由取件确认/视觉判定/TTL 兜底）+ 播报。空转标记记入
   *   externalBusy 防止闸摘后重复置闸。
   */
  _sweepExternal(now = Date.now()) {
    for (const st of printerManager.getApiStates()) {
      if (!st.autoDispatch) continue;
      const pid = Number(st.id);
      const status = String(st.status || '');
      const failedStuck = status === '故障' && String(st.gcodeState || '').toUpperCase() === 'FAILED' && !st.stateStale;
      // v131b（核查 P1）：failed-stuck 标记的状态出口——机端恢复健康（断电重启/人工清错，
      // 状态不再 FAILED 粘滞）→ 洗标记让机器重新对选机可见（否则 matchPrinter 永久排除，
      // 拆掉 v119「重启恢复后滞留自动开打」承诺，直到服务重启）。放闸过滤之前：
      // failed-stuck 机器带着 external 闸，闸由 TTL/人工/视觉独立收尾，不挡标记出口
      if (this.externalBusy.get(pid)?.event === 'failed-stuck' && !failedStuck) {
        this.externalBusy.delete(pid);
        console.log(`[分发] 🔎 ${st.name} FAILED 挂态已解除（现状态 ${status || st.gcodeState || '?'}）——空转标记洗掉，机器恢复对自动分发可见`);
        continue;
      }
      // v146：持 external- 闸的机器进入打印工作态 = 旧闸过时（新打印覆盖板面）——
      // 清闸（原 v140 逻辑在已退役的轮询里，挪到对账保住这条语义）
      const staleHold = this.receiptHold.get(pid);
      if (staleHold && String(staleHold).startsWith('external-')
        && ['打印中', '准备中', '切片中', '暂停'].includes(status)) {
        const out = this.releaseHold(pid);
        plaza.append({ event: '过时闸清理', title: `${st.name} 开始新打印（${st.subtaskName || '未知文件'}）——上一单直打闸已过时自动清除` });
        console.warn(`[分发] 🔁 ${st.name} 打印工作态——过时 external 闸 ${out.recordId} 清除（对账通道）`);
      }
      if (this.printing.has(pid) || this.receiptHold.has(pid)) continue;
      if (status === '打印中') {
        if (!this.externalBusy.has(pid)) {
          const file = String(st.subtaskName || '').trim() || '未知文件';
          this.externalBusy.set(pid, { at: now, file, event: 'reconciled' });
          this._logExternalJob(st.name, file, 'start', now);
          console.log(`[分发] 🔎 外部占用对账补登记：${st.name} 机端在打「${file}」（系统无在册单）——队列单自动排队`);
          plaza.append({ event: '机端直打', title: `${st.name} 检测到机端直打「${file}」（非系统派单）——系统纳入监控，队列单自动排队` });
        }
        continue;
      }
      if (!failedStuck || this.externalBusy.get(pid)?.event === 'failed-stuck') continue;
      const raw = (st.rawState && st.rawState.raw && st.rawState.raw.print) || {};
      const nozzle = Number(raw.nozzle_temper) || 0;
      const nozzleTarget = Number(raw.nozzle_target_temper) || 0;
      const bedTarget = Number(raw.bed_target_temper) || 0;
      const percent = Number(raw.mc_percent) || 0;
      if (nozzle < 50 && nozzleTarget === 0 && bedTarget === 0 && percent === 0) {
        // 挂态空转：机端物理空闲（温度证据）但状态冻结在 FAILED——置保险闸打破排队死锁
        this.externalBusy.set(pid, { at: now, file: '', event: 'failed-stuck' });
        this.receiptHold.set(pid, `external-${Date.now().toString(36)}`);
        this.receiptHoldAt.set(pid, now);
        this.persistState();
        this.trigger('receipt-ack');
        console.warn(`[分发] ⚠️ ${st.name} FAILED 挂态空转探测命中（喷嘴 ${nozzle}°C 无目标/进度 ${percent}%）——机端实际空闲，板面保险闸已挂（确认取件/视觉判定/TTL 兜底），队列恢复流动`);
        plaza.append({ event: '挂态自愈', title: `${st.name} FAILED 挂态与机端实际不符（温度证据=空闲）——板面保险闸已挂，确认板面后队列继续` });
      }
    }
  }

  /** 当前引擎状态快照（持久化载荷） */
  statePayload() {
    return {
      savedAt: new Date().toISOString(),
      queue: this.queue,
      inFlight: this.inFlight,
      printing: [...this.printing.entries()],
      completedCount: [...this.completedCount.entries()],
      known: [...this.known].slice(-KNOWN_CAP),
      // 重试耗尽任务落盘（2026-09-15）：此前纯内存，重启后 /print-dispatch 人工恢复
      // 通道静默失效（known 已拦重入队、审批源单不在镜像表）——B4 承诺在重启场景不成立
      givenUp: [...this.givenUp.entries()].slice(-GIVEN_UP_CAP),
      receiptHold: [...this.receiptHold.entries()],
      receiptHoldAt: [...this.receiptHoldAt.entries()], // v99：TTL 计时源随档
      visualPending: [...this.visualPending.entries()], // v126：视觉待核随档
    };
  }

  /** 同步落盘（写临时文件后原子改名；损坏的旧文件按空处理由 restore 兜底） */
  flushState() {
    try {
      const tmp = STATE_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.statePayload(), null, 2));
      fs.renameSync(tmp, STATE_FILE);
    } catch (err) {
      console.warn('[分发] 状态落盘失败（不影响分发）:', err.message);
    }
  }

  /** 状态变更后防抖落盘（合并突发变更，300ms 内只写一次） */
  persistState() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flushState();
    }, 300);
  }

  /** 启动恢复：队列/打印中/已知记录/完成计数（文件缺失按空启动；损坏先隔离留档再按空——
   *  直接按空会让下一次落盘覆盖坏文件，队列/打印中映射再无抢救机会） */
  restoreState() {
    try {
      if (!fs.existsSync(STATE_FILE)) return;
      const data = JSON.parse(fs.readFileSync(STATE_FILE, 'utf-8'));
      this.queue = Array.isArray(data.queue) ? data.queue : [];
      this.printing = new Map(Array.isArray(data.printing) ? data.printing : []);
      this.completedCount = new Map(Array.isArray(data.completedCount) ? data.completedCount : []);
      this.known = new Set(Array.isArray(data.known) ? data.known : []);
      this.givenUp = new Map(Array.isArray(data.givenUp) ? data.givenUp.slice(-GIVEN_UP_CAP) : []);
      // P2 修复（2026-11-05 全量审查）：旧 state 文件遗留字符串键（holdQueue v88 前
      // 未归一 Number 落盘）恢复后 receiptHold.has(数值id) 查不到，匹配层对人工置闸
      // 置盲——恢复时统一 Number 归一键型
      this.receiptHold = new Map(
        (Array.isArray(data.receiptHold) ? data.receiptHold : []).map(([k, v]) => [Number(k), v])
      );
      // v99：闸挂置时刻恢复——旧档无此键的条目按「现在」起算（旧闸重新计时，不误摘）
      const atData = Array.isArray(data.receiptHoldAt) ? new Map(data.receiptHoldAt.map(([k, v]) => [Number(k), Number(v)])) : new Map();
      this.receiptHoldAt = new Map(
        [...this.receiptHold.keys()].map((pid) => [pid, atData.get(pid) || Date.now()])
      );
      // v126：视觉待核恢复（快照路径引用照旧有效——文件在 bambu-data 不随部署清）
      this.visualPending = new Map(
        (Array.isArray(data.visualPending) ? data.visualPending : []).map(([k, v]) => [String(k), v])
      );
      for (const t of this.queue) this.known.add(t.recordId);
      for (const [, t] of this.printing) this.known.add(t.recordId);
      // 审查修复（v62）：printing 映射回灌 manager 的 activeTask——首报文补收尾路径
      // （FINISH && hasActiveTask 才补 finish/idle）依赖它；缺了会把重启窗口内完成的
      // 任务丢成最长 12h 的假「打印中」（stale sweep 才收尾），回执闸与队列同步滞留
      for (const [pid, t] of this.printing) {
        try { printerManager.updateState(pid, { activeTask: t }); }
        catch { /* 打印机未登记等：恢复尽力而为 */ }
      }
      // 分发中断恢复（2026-09-13）：上次退出时正在下载/上传的任务处于「已出队、未入
      // printing」中间态——known 保留会永久拦截重入队（已审批单永不分发）。重回队列
      // 完整重发一次（若打印机已实际开打，重发会覆盖——比静默丢单可感知得多）
      const interrupted = Array.isArray(data.inFlight) ? data.inFlight : [];
      for (const t of interrupted) {
        if (!t || !t.recordId) continue;
        this.known.delete(t.recordId);
        if (!this.queue.some((q) => q.recordId === t.recordId)) {
          this.queue.push(t);
          console.warn(`[分发] 恢复分发中断任务: ${t.applicationNo || t.recordId}（重新完整分发）`);
        }
      }
      console.log(`[分发] 已恢复持久化状态: 队列 ${this.queue.length} / 打印中 ${this.printing.size} / 已知 ${this.known.size}（${STATE_FILE}）`);
    } catch (err) {
      // 损坏隔离（2026-10-08 同 reservationStore 口径）：坏文件改名留档，防下一次落盘覆盖
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      try { fs.renameSync(STATE_FILE, `${STATE_FILE}.corrupt-${stamp}`); } catch { /* 留在原地 */ }
      console.error(`[分发] 状态文件损坏已隔离（${err.message}）——按空队列启动，请人工检查抢救`);
    }
  }

  /** 进程退出前冲刷（pm2 restart 发 SIGINT/SIGTERM；只挂一次） */
  hookExitFlush() {
    if (this.exitHooked) return;
    this.exitHooked = true;
    const flush = () => this.flushState();
    process.on('SIGINT', flush);
    process.on('SIGTERM', flush);
  }

  /** 对账：拉「已通过」状态的记录，补入队列（幂等） */
  async reconcile() {
    if (!config.bitable.reservationTableId) return;
    const records = await bitableApi.getAllRecords(config.bitable.reservationTableId);
    const approved = records.filter(
      (r) => r.fields && r.fields['申请状态'] === config.status.REVIEW_APPROVED
    );
    for (const r of approved) {
      this.enqueue(reservationService.formatReservation(r), { silent: true });
    }
    // 打印中的记录若重启后丢失映射，恢复占用关系（尽力而为）
    const printingRecords = records.filter(
      (r) => r.fields && r.fields['申请状态'] === config.status.PRINTING
    );
    for (const r of printingRecords) {
      if (![...this.printing.values()].some((t) => t.recordId === r.record_id)) {
        const task = reservationService.formatReservation(r);
        const printerName = r.fields[config.dispatch.printerField];
        const printer = printerManager.getAllPrinterStates().find((p) => p.name === printerName);
        if (printer) {
          this.printing.set(printer.id, task);
          console.log(`[分发] 恢复打印中任务映射: ${task.fileName || task.recordId} → ${printer.name}`);
        }
      }
    }
    this.trigger('reconcile');
  }

  /**
   * 入队（幂等）。来源：审批事件 / 对账 / 人工指令
   */
  enqueue(task, { silent = false } = {}) {
    if (!task || !task.recordId) return false;
    if (this.known.has(task.recordId)) return false;
    if (this.queue.some((t) => t.recordId === task.recordId)) return false;

    this.known.add(task.recordId);
    this.queue.push(task);
    const position = this.queue.length - 1;
    console.log(`[分发] 入队: ${task.applicationNo || task.recordId} ${task.materialType || ''}${task.color ? '×' + task.color : ''}${task.isUrgent ? ' [加急]' : ''}`);
    // 文件用料清单异步解析（2026-10-27 指定槽换料校验批）：3mf 直通件入队后后台提取
    // filaments 挂任务上，供 matchPrinter 对指定槽做料型核对（审批入队关键路径零 await
    // 的竞态约束保持——任务排队等机的秒级窗口足够解析完成）
    setImmediate(() => {
      try {
        if (/\.3mf$/i.test(task.fileName || '') && task.filePath && fs.existsSync(task.filePath)) {
          const ex = require('./slicerExtract').extractFrom3mf(fs.readFileSync(task.filePath));
          if (Array.isArray(ex && ex.filaments) && ex.filaments.length) {
            task.filaments = ex.filaments;
            const grams = ex.filaments.reduce((a, f) => a + (Number(f.usedG) || 0), 0);
            if (grams > 0) task.filamentGrams = Math.round(grams * 10) / 10;
          }
        }
      } catch { /* 解析失败按无清单处理——槽料核对退化为只查槽位在 */ }
    });

    if (!silent) {
      plaza.append({ event: '打印排队', title: `${task.applicationNo || task.recordId} ${task.materialType || ''}${task.color ? '×' + task.color : ''}${task.isUrgent ? '（加急）' : ''}` });
      announce(`排队卡 ${task.recordId}`, require('../feishu/bot').buildQueueCard(task, position), (err) =>
        console.error('[分发] 入队播报失败:', err.message)
      );
    }
    this.trigger('enqueue');
    return true;
  }

  dequeue(recordId) {
    const removed = this.queue.filter((t) => t.recordId === recordId);
    this.queue = this.queue.filter((t) => t.recordId !== recordId);
    // 审批撤销落在分发 await 链窗口内（2026-09-27）：任务已出队、正在
    // 「写表→下载→上传→下发」的分钟级链路中，队列里已找不到它——置位
    // cancelled 标记，dispatchLocked 在写表/上传/下发各步骤前复查中止
    for (const t of removed) t.cancelled = true;
    for (const t of this.inFlight) {
      if (t.recordId === recordId) t.cancelled = true;
    }
    // 审批终态同步清理 givenUp（2026-09-25）：留着可被 /print-dispatch 复活，
    // 已撤销/驳回的审批会重新驱动真机
    this.givenUp.delete(recordId);
    // 审查修复（v62）：回执闸/取件码按单清理——续打单首件完成会置闸，此时取消预约，
    // 原实现不摘闸：闸无 TTL 且只等取件确认/手工 release，该机对自动匹配永久不可见，
    // 队列对该机停摆
    for (const [pid, rid] of this.receiptHold.entries()) {
      if (rid === recordId) {
        this.receiptHold.delete(pid);
        this.receiptHoldAt.delete(pid); // v99：TTL 计时源同步清
        this.releaseGate.delete(pid); // v130：三 Map 同步清
        this.externalBusy.delete(pid); // v131b：闸摘=外部占用周期结束，failed-stuck 残留同步洗
        this._externalWatchState.delete(pid); // v145（审查 P1）：轮询状态跨闸残留清
        this.visualPending.delete(recordId); // v130：单取消后待核态同步清
      }
    }
    for (const [c, v] of this.pickupCodes) {
      if (v.recordId === recordId) this.pickupCodes.delete(c);
    }
    for (const [printerId, task] of this.printing) {
      if (task.recordId === recordId) {
        // 打印中取消：停机并释放。停机失败不再静默（v56）——机器可能继续打已取消单，
        // 重试一次，仍失败发人工介入卡（群播走静默闸）
        const printer = printerManager.getPrinterState(printerId);
        this.stopWithRetry(printerId, task, printer, 1);
        this.printing.delete(printerId);
        printerManager.updateState(printerId, { activeTask: null }); // v125c：取消即清在册任务（残留堵方案B）
      }
    }
    // v125c（曼波实案 H2D）：取消单的 activeTask 残留清理——printing 池清了但
    // manager.printerStates.activeTask 无人清（停机后机端 IDLE 的 ghost 分支只在
    // 「池里有任务」时收尾），残留让 canDispatchResidueFailed 判「有在打痕迹」
    // 永久拒绝方案 B 放行 → 后续同型号单被 v119 排队分支接管无限等待重启。
    // （停机成功与否都清——activeTask 语义=「该机在册任务」，取消即无）
    this.persistState();
  }

  /** 打印中取消的停机指令：失败重试一次，仍失败群播人工介入（v56 竞态批修复） */
  stopWithRetry(printerId, task, printer, retries) {
    printerManager.stopPrintOnPrinter(printerId).catch((err) => {
      console.error(`[分发] 已取消单停机失败（${printer ? printer.name : printerId}）:`, err.message);
      if (retries > 0) {
        setTimeout(() => this.stopWithRetry(printerId, task, printer, retries - 1), 3000);
        return;
      }
      announce(
        `已取消单停机失败提醒 ${task.recordId}`,
        buildJobFailedCard(task, printer, '该单已被取消，但停机指令下发失败——机器可能仍在打印已取消的任务，请人工停止'),
        (e) => console.error('[分发] 停机失败人工介入卡发送失败:', e.message)
      );
      // 审查修复（v62）：announce 已是空操作（群播关闭），安全类告警补 DM 通道——
      // 机器继续打已取消单却无人知晓是最不能静默的失败
      require('./reservation').notifyApplicantDm(task.recordId,
        `⚠️ 你的打印任务 ${task.recordId} 已取消，但打印机停机指令下发失败——机器可能仍在打印，已通知管理员人工处理`);
    });
  }

  /** 回执闸查询（v85 机型学习选机的过滤面：持闸机不接新单） */
  _receiptHoldHas(printerId) { return this.receiptHold.has(Number(printerId)); }

  /** 记录是否已在本引擎登记过（含排队/打印中/已完成；审批对账用于跳过已知实例） */
  isKnown(recordId) {
    return this.known.has(recordId);
  }

  /** 该打印机是否有引擎在册任务（停止端点判断是否要打「人工停机」标记） */
  hasPrintingTask(printerId) {
    return this.printing.has(Number(printerId));
  }

  /**
   * 标记「人工停机意图」（2026-10-19 曼波令：手动取消直接落已取消，不回排队）。
   * 系统发起的停止没有 0300-400C fail_reason，单靠码表会误走 failTask；标记同时
   * 写进 task.humanStopRequested（随状态文件落盘，重启后仍能按取消收尾）。
   */
  markHumanStop(printerId, reason = '人工停止') {
    const key = Number(printerId);
    this.humanStops.set(key, { at: Date.now(), reason: String(reason || '人工停止') });
    const task = this.printing.get(key);
    if (task) task.humanStopRequested = true;
    this.persistState();
  }

  /** 停止指令未生效时撤销标记，避免把后续真实失败误判成人工取消 */
  clearHumanStop(printerId) {
    const key = Number(printerId);
    this.humanStops.delete(key);
    const task = this.printing.get(key);
    if (task) task.humanStopRequested = false;
    this.persistState();
  }

  consumeHumanStop(printerId) {
    const key = Number(printerId);
    const hit = this.humanStops.get(key);
    this.humanStops.delete(key);
    if (!hit) return null;
    return Date.now() - hit.at <= HUMAN_STOP_TTL_MS ? hit : null;
  }

  /**
   * 系统停止确认后立即按人工取消收尾（2026-10-19 曼波令）：不依赖打印机后续
   * failed/idle 事件（事件可能丢失/延迟）——停机制令确认生效即落「已取消」。
   * 事件先到也无妨：humanTerminateTask 幂等，第二次找不到在册任务直接返回。
   */
  async finalizeHumanStop(printerId, reason = '人工停止') {
    const key = Number(printerId);
    const task = this.printing.get(key);
    if (!task) { this.clearHumanStop(key); return null; }
    const printer = printerManager.getPrinterState(key) || { id: key, name: `打印机${key}`, model: '' };
    await this.humanTerminateTask(task, printer);
    this.clearHumanStop(key);
    return task.recordId;
  }

  /**
   * 实例是否已有分发痕迹：排队/打印中/已完成（known）或重试耗尽退出（givenUp）。
   * 审批对账补入队前的防重打闸——24h 对账窗口内已完成/已放弃的实例不再重新入队，
   * 否则同一文件会被真机再打一遍（known 不含「已放弃但从未入队」的极端态，故并查 givenUp）
   */
  hasDispatchHistory(recordId) {
    return this.known.has(recordId) || this.givenUp.has(recordId);
  }

  /** 触发一轮匹配（串行） */
  trigger(reason) {
    if (this.matching) return;
    this.matching = true;
    let dispatched = false;
    Promise.resolve()
      .then(() => this.match(reason))
      .then((progressed) => { dispatched = !!progressed; })
      .catch((err) => console.error(`[分发] 匹配失败(${reason}):`, err.message, (err.stack || '').split('\n').slice(0, 4).join(' | ')))
      .finally(() => {
        this.matching = false;
        this.persistState();
        // 匹配过程中可能有新任务/新空闲，再跑一轮。
        // 仅在本轮确有分发动作时才立即重跑：缺料等待若也 setImmediate 重跑，
        // 会形成无节流的忙等循环（条件恒真：队列就绪 + 打印机空闲，但谁也匹配不上谁）
        if (
          dispatched &&
          this.queue.some((t) => this.isTaskReady(t)) &&
          printerManager.getAvailablePrinters().length > 0
        ) {
          setImmediate(() => this.trigger(reason + '-retry'));
        }
      });
  }

  /** 任务是否已过失败重试冷却期 */
  isTaskReady(task) {
    return !task.nextMatchAt || task.nextMatchAt <= Date.now();
  }

  /** @returns {boolean} 本轮是否发生过分发动作（供 trigger 判断是否立即重跑） */
  async match(reason) {
    let dispatched = false;
    // 回执丢失对账（2026-10-16 R-008 真单实况）：分发时 project_file 回执超时被误判失败
    // 回滚回队列，但机器实际已在打印本任务（subtask_name 匹配）——先补记为「打印中」移出
    // 队列，防机器空闲后二次开打同一文件（自愈也适用于升级部署前遗留在队列的旧案）
    if (this.reconcileLostAck()) dispatched = true;
    while (this.queue.length > 0) {
      // 分发中的打印机对自动匹配不可见（分钟级 await 链里 printing 登记在链尾才发生）
      const available = printerManager.getAvailablePrinters().filter((p) => !this.dispatching.has(p.id) && !this.printing.has(p.id));
      if (available.length === 0) break;

      this.sortQueue();
      const task = this.queue.find((t) => this.isTaskReady(t));
      if (!task) break; // 全部任务都在重试冷却中

      const result = this.matchPrinter(task, available);

      if (!result) {
        // v150（曼波问「A1mini 为什么还卡排队」实案）：持闸机候补语义——任务因目标机
        // 挂取件闸被挡（非缺料/非忙）时触发一次板面验收：板空自动放行该单随即开打，
        // 有件则提醒清板。v146 发单触发只在「发单被挡那一刻」跑一次，闸是那之后挂上的
        // 单（如先审批后直打完成的序列）会错过触发——queue-sweep 每 60s 重试匹配，
        // 在这里补触发（按 recordId 去重防刷）正好覆盖所有「排队中+持闸挡路」的组合
        const holdEntry = [...this.receiptHold.entries()]
          .find(([hpid, hrid]) => {
            const hst = printerManager.getApiStates().find((x) => String(x.id) === String(hpid));
            return hst && ['空闲', '已完成'].includes(String(hst.status || ''))
              && !String(hrid).startsWith('manual-');
          });
        if (holdEntry) {
          this._acceptanceOnDispatch(holdEntry[0], task.recordId).catch((err) =>
            console.error('[视觉验收] 持闸候补触发失败:', err.message));
        }
        // 队首匹配不到：不阻塞后续任务，看看后面的任务有没有能匹配的
        const alternate = this.findAnyMatch(available);
        if (!alternate) {
          this.notifyMaterialMissing();
          break;
        }
        await this.dispatch(alternate.task, alternate.printer);
        dispatched = true;
        continue;
      }
      await this.dispatch(task, result);
      dispatched = true;
    }
    return dispatched;
  }

  sortQueue() {
    this.queue.sort((a, b) => {
      if (!!b.isUrgent !== !!a.isUrgent) return b.isUrgent ? 1 : -1; // 加急在前
      return (a.enqueuedAt || 0) - (b.enqueuedAt || 0);               // 先来先服务
    });
    this.queue.forEach((t, i) => {
      if (!t.enqueuedAt) t.enqueuedAt = Date.now() + i;
    });
  }

  /**
   * 队列任务 × 打印机实况对账（回执丢失自愈，2026-10-16 R-008 真单实况）：
   * 「project_file 回执超时 → 回滚重排」时机器实际已开打——若某台机器**正在打印的
   * 文件名（subtask_name）与本任务文件一致**，说明该任务其实已分发成功：补记「打印中」
   * 并移出队列（否则机器空闲后队列重试会让同一文件二次开打）。
   */
  reconcileLostAck() {
    if (this.queue.length === 0) return false;
    const printingStates = ['打印中', '准备中'];
    const actives = printerManager.getApiStates().filter((p) => printingStates.includes(p.status));
    if (actives.length === 0) return false;
    let healed = false;
    // v102 阶段1：幽灵在册互换（R20261108-002/-003 双幽灵实案）——开打 ack 超时被判失败
    // 回滚（002），机端实际受理开打；随后另一单（003）分发成功占住 printing 池且机端没打
    // 它——「该机已有在册任务」守卫挡住 002 的自愈补记，双幽灵互相锁死。此阶段摘掉
    // 「机端实况 subtask 与在册任务不符、却与队列任务匹配」的强信号幽灵（回排队重新分发），
    // 给真正的在打任务让路。无强信号（机端本地任务/续打）不动。
    for (const p of actives) {
      const held = this.printing.get(p.id);
      if (!held) continue;
      const heldName = String(held.fileName || '').trim();
      const sub = String(p.subtaskName || '').trim();
      if (!sub || !heldName || heldName === sub || heldName.includes(sub) || sub.includes(heldName)) continue;
      const matching = [...this.queue].find((t) => {
        const n = String(t.fileName || '').trim();
        return n && !t.cancelled && (sub === n || sub.includes(n) || n.includes(sub));
      });
      if (!matching) continue; // 无队列任务与机端实况匹配：不动（保守）
      console.warn(`[分发] 幽灵在册互换：${held.applicationNo || held.recordId} 在册但机端实况在打「${sub}」（匹配队列单 ${matching.recordId}）——在册单回排队，机端任务补记`);
      this.printing.delete(p.id);
      // v103（verifier P1 收口）：只写 DB=QUEUED 不回内存队列=引擎失踪（match 只扫
      // this.queue，known 守卫还拦 reconcile 重入队）——必须推回队列「回队列重新分发」
      // 才名副其实。enqueuedAt 重置=排队尾（幽灵重排不插队）；known 保留（防其他来源
      // 重复 enqueue，match 循环不查 known）。同文件名多单边界：阶段 2 按队列序补记可能
      // 短暂错配，下一轮本阶段互换收敛（极罕见场景）
      held.enqueuedAt = Date.now();
      this.queue.push(held);
      storeSafe(() => reservationStore.updateStatus(held.recordId, config.status.QUEUED,
        `幽灵在册摘除：机端实况在打「${sub}」非本单——回队列重新分发`), 'ghost-swap');
      healed = true;
    }
    for (const task of [...this.queue]) {
      const want = String(task.fileName || '').trim();
      if (!want || task.cancelled) continue;
      const hit = actives.find((p) => {
        if (this.printing.has(p.id)) return false; // 该机已有在册任务：不能把队列任务顶替进去
        const sub = String(p.subtaskName || '').trim();
        return sub && (sub === want || sub.includes(want) || want.includes(sub));
      });
      if (!hit) continue;
      if (this.printing.has(hit.id)) continue; // 双保险（find 与 set 之间无 await，此处仅防御性）
      console.warn(`[分发] ${task.applicationNo || task.recordId} 回执丢失自愈：${hit.name} 正在打印同一文件「${hit.subtaskName}」——按已分发补记（打印中，移出队列）`);
      this.queue = this.queue.filter((t) => t.recordId !== task.recordId);
      task.startedAt = task.startedAt || Date.now();
      this.printing.set(hit.id, task);
      printerManager.updateState(hit.id, { activeTask: task });
      storeSafe(() => reservationStore.updateStatus(task.recordId, config.status.PRINTING, `回执丢失补记：已在 ${hit.name} 打印`), 'lost-ack');
      healed = true;
    }
    return healed;
  }

  /**
   * 多色匹配（2026-10-05）：打印机 AMS 是否覆盖全部颜色——逐色找近似色槽、
   * 各色不共槽，材料精确全过或家族全过两档。needMaterial 留空（材料反推场景）
   * 材料维度放行、仅要求槽上有料（2026-10-07 修复：materialMatch 空串恒 false，
   * 原实现会让「多色+材料留空」永远选不中机）
   */
  amsCoversColors(printer, colors, needMaterial, trayOpts = {}) {
    const m = String(needMaterial || '').trim().toUpperCase();
    // v124 特种隔离：多色覆盖判定同样排除特种槽（显示料型是占位不可信）
    let _special = [];
    try { _special = require('./specialSlotsStore').get(printer.name); } catch { /* 无清单不隔离 */ }
    const trays = (printer.ams || []).filter((t) => t.type && trayAllowed(t, trayOpts.exclude) && !_special.includes(t.slot));
    for (const level of ['exact', 'family']) {
      const used = new Set();
      let ok = true;
      for (const color of colors) {
        const rgb = config.colorReference[color] || null;
        const tray = trays.find((t) => {
          if (used.has(t)) return false;
          if (m && materialMatch(m, t.type) !== level) return false;
          return !rgb || !t.colorHex || colorDistance(t.colorHex, rgbToHex(rgb)) <= config.dispatch.colorDistanceThreshold;
        });
        if (!tray) { ok = false; break; }
        used.add(tray);
      }
      if (ok) return true;
    }
    return false;
  }

  /** 为单个任务选机：指定打印机 → 多色覆盖 → AMS 精确 → AMS 家族 */
  matchPrinter(task, available) {
    // 双保险：只考虑真正空闲且支持自动分发的打印机（调用方列表未过滤时也不误选）；
    // 静止的残留故障（FAILED 挂态，指令免疫）同空闲放行——2026-10-16 方案B
    // （新任务开打自动顶掉残留；有在打痕迹的真故障仍拒绝）；
    // 文件格式↔品牌隔离（2026-10-14 双品牌批）：拓竹 3mf 与闪铸 gcode 切片格式互不
    // 兼容，跨品牌分发=打出废件，匹配层直接不可见
    const candidates = (available || []).filter(
      (p) => p.autoDispatch
        && (['空闲', '已完成'].includes(p.status) || printerManager.canDispatchResidueFailed(p))
        && brandForFileWithMeta(task.fileName, task.machineModel) === (printerManager.brandOf(p.model) || 'bambu')
        // v128 与门：取件闸（自动置）双条件（视觉板空+人工放行）满足时视为开放；
        // 人工置闸（manual-*）永不经视觉自动放行
        && (!this.receiptHold.has(p.id) || this._autoGateOpen(p.id))
        && !this.storageHold.has(p.id)
        // v131 外部占用：机端直打中（对账窗口内状态短暂空闲也不直打——防撞板）
        && !this.externalBusy.has(Number(p.id))
    );

    // 切片直通件不做自动分发（2026-10-28 曼波令「自动分发只对纯 step 有效」）：切片文件
    // 内嵌机型锁死切片 profile，品牌级自动匹配会让 A1 mini 的件落到 X1C（机端 preset
    // 不匹配/打废）——无指定即滞留提示，等审批补指定；模型直投单（STEP/STL，分发时刻
    // 现场切片）才真正具备自动匹配资格
    if (!task.assignedPrinter && !isUnslicedFileName(task.fileName || '')) {
      const nowSilent = Date.now();
      if (!task._noAutoSliceLoggedAt || nowSilent - task._noAutoSliceLoggedAt > 10 * 60 * 1000) {
        task._noAutoSliceLoggedAt = nowSilent;
        console.warn(`[分发] ${task.applicationNo || task.recordId} 切片直通件未指定打印机——不自动分发（内嵌机型锁定切片 profile，自动匹配仅对模型直投有效），等待审批指定同型号机`);
      }
      return null;
    }

    // 1. 指定打印机（**指定即权威**，2026-10-16 曼波真机反馈「选 A5P 却被分发到 X1C」）：
    //    指定的机器不在候选（品牌不符/忙/失联）时**滞留等待人工**，绝不静默改派他机——
    //    此前 fallthrough 到自动匹配，把人的明确指定当空气
    if (task.assignedPrinter) {
      const named = candidates.find((p) => p.name === task.assignedPrinter);
      if (!named && this.receiptHold.has((printerManager.getAllPrinterStates().find((p) => p.name === task.assignedPrinter) || {}).id)) {
        // v99 排队池语义：指定机在「等取件回执」态 = 本单排队等待（非故障滞留）——
        // 闸摘（确认取件/TTL 自动放行）后下一轮匹配自动开打。日志节流同滞留口径
        const now = Date.now();
        if (!task._holdWaitLoggedAt || now - task._holdWaitLoggedAt > 10 * 60 * 1000) {
          task._holdWaitLoggedAt = now;
          console.log(`[分发] ${task.applicationNo || task.recordId} 指定机「${task.assignedPrinter}」等待取件回执放行——本单排队中，闸摘后自动开打`);
          // v162（曼波令「加一个状态量叫视觉模块工作中」）：排队单轨迹落可见状态——
          // 用户看得到「在等视觉确认」而不是以为系统卡死；节流 10min 与日志口径一致
          // v163 轮3（A 线 P2-1）：末条同文案不追加——10min 节流窗内每轮都 append 新条
          // 会把关键历史顶出 HISTORY_CAP（持闸 24h ≈144 条同文案刷屏）
          try {
            if (reservationStore.get(task.recordId)) {
              const rec = reservationStore.get(task.recordId);
              const lastNote = Array.isArray(rec.history) && rec.history.length ? String(rec.history[rec.history.length - 1].note || '') : '';
              const noteTxt = `👁 视觉模块工作中：等待「${task.assignedPrinter}」板面清空确认（上一单取件闸）——确认通过后本单自动开打，无需人工`;
              if (!lastNote.includes('视觉模块工作中') || lastNote !== noteTxt) {
                storeSafe(() => reservationStore.appendHistory(task.recordId, noteTxt), 'visual-working');
              }
            }
          } catch { /* external/镜像单跳过 */ }
        }
        // v146（曼波裁决「下一个人发单时才触发视觉验收」）：发单被闸挡住即触发一次板面
        // 验收（板空自动放行本单随即开打；有件提醒取件）——机器不知道用户何时取件，
        // 主动轮询已退役，发单是取件后最自然的验收时机
        this._acceptanceOnDispatch((printerManager.getAllPrinterStates().find((p) => p.name === task.assignedPrinter) || {}).id, task.recordId).catch((err) =>
          console.error('[视觉验收] 发单触发失败:', err.message));
        return null;
      }
      // v113/v119 忙机排队语义：指定机「打印中」或「FAILED 挂态（待重启）」= 本单排队
      // 等待恢复（非故障滞留）——释放/重启后下一轮匹配自动开打。日志节流同滞留口径
      // v152（003 实案）：**FAILED 挂态分两种**——静止残留（无在打痕迹）按 2026-10-16
      // 方案 B「同空闲放行」（canDispatchResidueFailed），新任务开打自动顶掉残留；只有
      // 有在打痕迹的真故障才排队等恢复。此前一刀切排队 → 挂闸机摘闸后停在 FAILED 状态，
      // 排队单死等一个不会来的「重启恢复」（003 实案：辛弘毅取消后固件不清状态）
      const namedState = printerManager.getApiStates().find((p) => p.name === task.assignedPrinter) || {};
      const busyWaiting = namedState.status === '打印中'
        || (namedState.status === '故障' && String(namedState.gcodeState || '').toUpperCase() === 'FAILED'
          && !printerManager.canDispatchResidueFailed(namedState));
      if (!named && busyWaiting) {
        const now = Date.now();
        if (!task._busyWaitLoggedAt || now - task._busyWaitLoggedAt > 10 * 60 * 1000) {
          task._busyWaitLoggedAt = now;
          console.log(`[分发] ${task.applicationNo || task.recordId} 指定机「${task.assignedPrinter}」${namedState.status === '打印中' ? '打印中——本单排队等待释放后自动开打' : 'FAILED 挂态——本单排队等待重启恢复后自动开打'}`);
        }
        return null;
      }
      if (!named) {
        // 日志节流（2026-10-16）：滞留单每 60s 兜底扫描都会走到这里，逐轮刷屏淹没真错误——
        // 同一任务 10 分钟内只记一次
        const now = Date.now();
        if (!task._prefUnavailLoggedAt || now - task._prefUnavailLoggedAt > 10 * 60 * 1000) {
          task._prefUnavailLoggedAt = now;
          console.warn(`[分发] ${task.applicationNo || task.recordId} 指定打印机「${task.assignedPrinter}」当前不可用（品牌不符/忙/失联）——滞留等待人工，不改派`);
          // v159d 失联检测：指定机 stateStale（长时间无报文）——上一次已知状态供文案
          const staleP = printerManager.getApiStates().find((p) => p.name === task.assignedPrinter);
          const named0_stale = Boolean(staleP && staleP.stateStale);
          const staleFailNote = staleP ? `${staleP.status}${staleP.gcodeState ? '/' + staleP.gcodeState : ''}` : '';
          if (named0_stale) {
            console.warn(`[分发] ⚠️ ${task.assignedPrinter} 失联（stateStale，最后状态 ${staleFailNote}）——${task.applicationNo || task.recordId} 滞留，需现场查机`);
          }
          // 受控改派提示（2026-10-27 曼波令）：模型直投单（STEP/STL）分发时刻才现场切片，
          // 物理上可在同品牌空闲机间改派——把「可改派到谁」播报出来（30 分钟节流），
          // 一键改派走 POST /api/dispatch/manual；3mf/gcode 直通件机型锁定，无此选项
          if (!/\.(3mf|gcode|gx|g)$/i.test(task.fileName || '')
            && (!task._reassignHintAt || Date.now() - task._reassignHintAt > 30 * 60 * 1000)) {
            const alt = candidates.filter((p) => p.name !== task.assignedPrinter);
            if (alt.length) {
              task._reassignHintAt = Date.now();
              announce(
                `改派建议 ${task.recordId}`,
                require('../feishu/bot').buildTextCard(
                  `📋 ${task.applicationNo} 指定的 ${task.assignedPrinter} 暂不可用（忙/失联）。该单是模型直投（分发时现场切片，机型可换）：${alt.map((p) => p.name).join('、')} 空闲且兼容——可在主页该单上点「改派」一键换机。3mf 直通件无此选项，仍滞留等待。`
                ),
                (err) => console.error('[分发] 改派建议播报失败:', err.message)
              );
            }
          }
          // v159d（X1C 2026-12-02 实案：FAILED 后整机失联，重排单卡 26h 无人知晓需重启）：
          // 指定机**失联**（stateStale）时滞留单主动 DM 申请人+群播——不是所有滞留都
          // 静默等。忙机/闸等会自然恢复无需打扰；失联=需要人来现场，不说没人知道。
          // 1 小时节流（与改派建议同量级）。
          if (named0_stale && (!task._staleHintAt || Date.now() - task._staleHintAt > 60 * 60 * 1000)) {
            task._staleHintAt = Date.now();
            const staleMsg = `📡 ${task.applicationNo || task.recordId} 指定的 ${task.assignedPrinter} 已失联（长时间无状态报文${staleFailNote ? `，最后状态：${staleFailNote}` : ''}）——该单滞留等待中。可能需要现场查看机器（死机/断网需重启恢复）；管理员可在主页对该单操作或等待机器恢复后自动继续。`;
            announce(
              `机器失联提醒 ${task.recordId}`,
              require('../feishu/bot').buildTextCard(staleMsg),
              (err) => console.error('[分发] 失联提醒播报失败:', err.message)
            );
            if (task.recordId && task.submittedBy) {
              require('./reservation').notifyApplicantDm(task.recordId,
                `📡 你的打印单（${(task.fileName || '').slice(0, 30)}）滞留：指定打印机 ${task.assignedPrinter} 已失联${staleFailNote ? `（${staleFailNote}）` : ''}——需要现场查看/重启机器后自动继续，或联系管理员改派`);
            }
          }
        }
        return null;
      }
      // 审批分发指定（2026-10-16）：审批人指定的槽位在分发时刻仍须实装——
      // 换料/抽走导致槽位不可用时滞留等人工（不静默换槽，尊重审批指定）。
      // 多耗材批：prefTrays 逐条检查非空条目（留自动的条目无需检查）
      const prefSlotEntries = Array.isArray(task.prefTrays)
        ? task.prefTrays.map((t, i) => [i, t]).filter(([, t]) => t && t.slot)
        : (task.prefTray && task.prefTray.slot ? [[0, task.prefTray]] : []);
      for (const [fi, pt] of prefSlotEntries) {
        const tray = (named.ams || []).find((t) => t.slot === pt.slot && t.type);
        if (!tray) {
          console.warn(`[分发] ${task.applicationNo} 审批指定槽位「${pt.slot}」在 ${named.name} 已不可用——滞留等待人工处理`);
          return null;
        }
        // v124 特种槽豁免（本条先于料型核对）：槽被标特种隔离=AMS 未录入特种料、显示
        // 料型是机端占位（假料型）——提单「特种耗材开关」手动指到隔离槽=申请人明确
        // 声明要用这卷料，料型核对跳过（否则 R20261120-001 实案：PLA 件指特种槽被判
        // 「PETG≠PLA」永久滞留）。审批人指定普通槽照旧核对
        let _isSpecialSlot = false;
        try { _isSpecialSlot = require('./specialSlotsStore').isSpecial(named.name, pt.slot); } catch { /* 无清单 */ }
        if (_isSpecialSlot) continue;
        // 槽内料型核对（2026-10-27 曼波令「按实际填充材料改判」）：审批后人把槽里的
        // PLA 换成 PETG 也能打下去的历史缺口——文件逐条用料优先、提单声明材料兜底，
        // 类型对不上（exact/family 均不匹配）即滞留播报，不打废件；旧文件/模型直投
        // 解析不出用料时退回「槽位在即可」不阻塞
        const wantType = (Array.isArray(task.filaments) && task.filaments[fi] && task.filaments[fi].type)
          || task.materialType;
        if (wantType && materialMatch(wantType, tray.type) === false) {
          // v161b（曼波令「不要人工，这种耗材不匹配问题直接拒收」）：审批指定槽料型
          // 与文件用料不符=确定性拒收——不再滞留等人工换料，按取消收尾（v146 同款
          // 残件闸语义：换料后重新提交，闸随板面干净自动放行）
          // v163 轮3（C 线 C2 P0）：拒收必须出队——原实现只 fire 收尾不清队列，任务
          // 成永生僵尸（queue-sweep 每 60s 重复收尾：DM+终止卡+残件闸+状态机报错刷
          // 日志）；用户取消走终态短路径跳过 dequeue=无通道能移出引擎，持久化重启也
          // 杀不死。补：出队+幂等标记（同轮 match/findAnyMatch 双扫防双 fire）
          if (task._rejectionNoted) return null; // 已拒收过——防同轮双扫/跨轮重复收尾
          task._rejectionNoted = true;
          console.warn(`[分发] ${task.applicationNo} 指定槽位「${pt.slot}」在 ${named.name} 现为 ${tray.type}，与文件用料「${wantType}」不符——拒收（材料不匹配，已出队）`);
          this.queue = this.queue.filter((t) => t.recordId !== task.recordId);
          this.givenUp.delete(task.recordId);
          this.persistState();
          this.humanTerminateTask(task, named, {
            noteText: `❌ 材料不匹配拒收：审批指定槽 ${pt.slot} 现为 ${tray.type}，与文件用料「${wantType}」不符（CF 与基材互斥）——系统直接拒收不滞留`,
            dmText: `❌ 你的打印单被系统拒收：指定槽位（${pt.slot}）内材料为 ${tray.type}，与文件要求的「${wantType}」不匹配——碳纤维增强（CF）与普通基材参数互斥不能混用。请确认机端装料后重新提交（提交口会实时初审料位）`,
            gateReason: `材料不匹配拒收：${String(wantType).slice(0, 30)}`,
          }).catch((err) => console.error('[分发] 材料拒收收尾失败:', err.message));
          return null;
        }
      }
      return named;
    }

    const needMaterial = String(task.materialType || '').trim().toUpperCase();
    const needColor = String(task.color || '').trim();
    const colorRgb = config.colorReference[needColor] || null;
    // 需求标签反推的材料约束（材料留空时生效的 exclude/prefer 随单下发）
    const trayOpts = { exclude: task.materialExclude, prefer: task.materialPrefer };

    // 2. 多色件（颜色栏含多个颜色）：要求所有颜色同机 AMS 可得
    const colors = parseTaskColors(task);
    if (colors.length > 1) {
      for (const printer of candidates) {
        if (this.amsCoversColors(printer, colors, needMaterial, trayOpts)) return printer;
      }
      return null;
    }

    // 3. AMS 精确材料匹配（+颜色近似）
    for (const printer of candidates) {
      const tray = this.findTray(printer, needMaterial, colorRgb, 'exact', trayOpts);
      if (tray) return printer;
    }
    // 4. 家族匹配（PLA-CF/PLA-HF 等）
    for (const printer of candidates) {
      const tray = this.findTray(printer, needMaterial, colorRgb, 'family', trayOpts);
      if (tray) return printer;
    }
    return null;
  }

  findTray(printer, needMaterial, colorRgb, level, opts = {}) {
    // 排除/优先（2026-10-05 材料反推）：exclude 槽直接不可见；需求为空时优先命 prefer 槽
    const trays = (printer.ams || []).filter((t) => trayAllowed(t, opts.exclude));
    if (!needMaterial) {
      if (Array.isArray(opts.prefer) && opts.prefer.length > 0) {
        const hit = trays.find((t) => t.type && trayPreferred(t, opts.prefer));
        if (hit) return hit;
      }
      return trays.find((t) => t.type) || null;
    }
    for (const tray of trays) {
      if (materialMatch(needMaterial, tray.type) !== level) continue;
      if (!colorRgb || !tray.colorHex) return tray;
      if (colorDistance(tray.colorHex, rgbToHex(colorRgb)) <= config.dispatch.colorDistanceThreshold) {
        return tray;
      }
    }
    return null;
  }

  /**
   * 排队池手动操作（v125 曼波令「排队池手动操作功能」）：置顶/取消加急——
   * urgent=true 加急置顶（isUrgent 驱动 sortQueue 排队首），false 恢复先来先服务。
   * reviewer+ 端点消费（审批台排队池按钮）。
   */
  setQueueUrgent(recordId, urgent) {
    const task = this.queue.find((t) => t.recordId === recordId);
    if (!task) throw new Error(`任务不在排队池中: ${recordId}`);
    task.isUrgent = Boolean(urgent);
    this.sortQueue();
    this.persistState();
    console.log(`[分发] 排队池置顶调整：${recordId} → ${urgent ? '加急置顶' : '常规序'}`);
    this.trigger('queue-sweep');
    const pos = this.queue.findIndex((t) => t.recordId === recordId);
    return { recordId, urgent, position: pos + 1, queueLength: this.queue.length };
  }

  /** 遍历整个队列找任何一个能匹配的组合（避免队首缺料阻塞整条队列；冷却中的任务跳过） */
  findAnyMatch(available) {
    for (const task of this.queue) {
      if (!this.isTaskReady(task)) continue;
      const printer = this.matchPrinter(task, available);
      if (printer) return { task, printer };
    }
    return null;
  }

  notifyMaterialMissing() {
    const now = Date.now();
    if (now - this.lastMaterialRemind < config.dispatch.materialRemindMinutes * 60 * 1000) return;
    this.lastMaterialRemind = now;

    const needs = this.queue
      .slice(0, 5)
      .map((t) => `${t.materialType || '任意材料'}×${t.color || '任意颜色'}（${t.applicationNo || t.fileName || t.recordId}）`)
      .join('；');
    announce('缺料提醒', require('../feishu/bot').buildMaterialMissingCard(this.queue.length, needs), (err) =>
      console.error('[分发] 缺料提醒播报失败:', err.message)
    );
    console.log(`[分发] ${this.queue.length} 个任务缺料等待: ${needs}`);
  }

  /**
   * 执行分发：下载 → 上传 → 下发 → 写表 → 占用登记
   * 互斥闸门：dispatch 是分钟级 await 链，printing 占用登记在链尾才发生；
   * 不设闸门时人工指定与自动匹配会在窗口期双双选中同一台打印机（上传互覆/顶掉任务）。
   * check+add 同步完成（单线程事件循环无插入窗口）；finally 保证失败/重试路径也释放。
   */
  async dispatch(task, printer) {
    if (this.dispatching.has(printer.id) || this.printing.has(printer.id)) {
      throw new Error(`打印机 ${printer.name} 正在有任务分发中，请稍候再试`);
    }
    this.dispatching.add(printer.id);
    this.inFlight.push(task);
    try {
      await this.dispatchLocked(task, printer);
    } finally {
      this.dispatching.delete(printer.id);
      this.inFlight = this.inFlight.filter((t) => t.recordId !== task.recordId);
      this.persistState();
    }
  }

  async dispatchLocked(task, printer) {
    this.queue = this.queue.filter((t) => t.recordId !== task.recordId);

    // 审批撤销复查（2026-09-27）：cancelled 由 dequeue 置位，写表/上传/下发各
    // 步骤前复查，命中即中止分发——撤销落在分钟级 await 链窗口内不再被静默丢失
    const fromApproval = isApprovalTask(task);
    const fromLocal = isLocalTask(task);
    let mirrorWritten = false; // 已把镜像表写成「打印中」（中止时需回写已取消）
    const checkCancelled = async (stage) => {
      if (!task.cancelled) return false;
      console.log(`[分发] 任务 ${task.recordId} 在${stage}前检测到已撤销（审批终态），中止分发`);
      if (fromLocal) {
        storeSafe(() => reservationStore.updateStatus(task.recordId, config.status.CANCELLED, `分发中止（${stage}前检测到撤销）`), 'cancel');
      } else if (!fromApproval && mirrorWritten) {
        await bitableApi
          .updateRecord(config.bitable.reservationTableId, task.recordId, {
            '申请状态': config.status.CANCELLED,
          })
          .catch(() => {});
      }
      return true;
    };
    if (await checkCancelled('入链')) return;

    try {
      console.log(`[分发] 开始分发: ${task.applicationNo || task.recordId} → ${printer.name}`);

      // 先校验附件再写「打印中」：缺附件的任务不该在镜像表里经历 打印中→已通过 的假抖动
      if (isMirrorTask(task) && !task.fileToken) throw new Error('任务缺少切片文件附件');
      if (fromLocal && !task.filePath) throw new Error('任务缺少本地文件路径');

      // 审批来源不写镜像表（那是审批系统的同步数据，写入会被覆盖且无权限）；
      // 状态追踪由引擎内存完成；本地来源状态回写预约存储
      if (await checkCancelled('写表')) return;
      if (fromLocal) {
        storeSafe(() => {
          reservationStore.updateStatus(task.recordId, config.status.PRINTING, `开始打印 → ${printer.name}`);
          reservationStore.setPrinter(task.recordId, printer.name);
        }, 'printing');
      } else if (!fromApproval) {
        await bitableApi.updateRecord(config.bitable.reservationTableId, task.recordId, {
          '申请状态': config.status.PRINTING,
          [config.dispatch.printerField]: printer.name,
        });
        mirrorWritten = true;
      }

      // 远端文件名用 recordId，避免中文名/空格在 FTP URL 里出编码问题；
      // 扩展名跟源文件走（拓竹 3mf / 闪铸 gcode 系——闪铸 printGcode 按文件名识别格式）
      const srcExtMatch = String(task.fileName || '').match(/\.(3mf|gcode|gx|g)$/i);
      const srcExt = srcExtMatch ? srcExtMatch[1].toLowerCase() : '3mf';
      const remoteName = `print_${task.recordId}.${srcExt}`;
      if (await checkCancelled('上传')) return;
      let buffer = await loadTaskFile(task);
      // v163 轮3（C 线 C4）：下载/切片是全链最长 await 窗口（审批附件分钟级/STEP 切片
      // 分钟级）——v160 F5 只堵了秒级下发窗，取消落在下载/切片内要等上传完才被察觉
      // （已取消单文件仍被完整上传=纯浪费）。两处补检查点
      if (await checkCancelled('文件下载后')) return;
      // 模型单自动切片（2026-10-18 曼波令）：需求链路单（stl/step）按勾选参数与审批份数
      // 在分发时刻自动切片——份数 = 盘内多件（Orca 原生排布、一次成型），此后按已切片单走
      // 上传；盘已含全部份数 → 关闭续件（remaining=0）
      // v100 修复（曼波令「为什么阻拦没有触发」实案 R20261107-001/-002）：工程 3mf 单提交口
      // 按 v64 闸放行进需求链路（承诺「分发时现场切片」，prepareModelPath 的 3mf 分支 v64 就
      // 写好了），但本触发条件只认 stl/step 后缀——工程 3mf 落进「不切片又直通」灰区，
      // 34KB 无刀轨原件直传机端秒 FAILED（H2D）/553 重试耗尽（X1C）。触发条件补工程 3mf
      let autoSliced = null;
      const isEngineering3mf = /\.3mf$/i.test(task.fileName || '')
        && ((task.modelFeatures && task.modelFeatures.engineering === true)
          || (task.embeddedParams && task.embeddedParams.source === 'engineering'));
      if ((isUnslicedFileName(task.fileName || '') || isEngineering3mf) && isLocalTask(task)) {
        autoSliced = await autoSlice.ensureSliced(task, printer);
        if (await checkCancelled('切片完成后')) return; // v163 轮3 C4：切片分钟级窗口取消检查点
        buffer = autoSliced.buffer;
        // 实际生效摆向（2026-10-27 特征标签批）：打印成功后按此回填自举标签——
        // changed=false 的直通（原姿态/keep）candidateUpAxis 恒 +Z，同样有效
        task.usedOrientation = autoSliced.orientation || null;
        // 切片预估时长/申报耗材量（校准时间与耗材模型的标签素材）
        if (autoSliced.estMinutes > 0) task.estMinutes = autoSliced.estMinutes;
        if (autoSliced.filamentGrams > 0) task.filamentGrams = autoSliced.filamentGrams;
        // 注意：remaining 清零必须等「开打成功」之后（见下发段）——提前清零会让
        // 上传/下发失败后的重试按 1 件重切（4 份单静默缩水成 1 份）
        const fitNote = autoSliced.fit ? `，回读拟合 ${autoSliced.fit.weightedScore}%（${autoSliced.fit.verdict}）` : '';
        console.log(`[分发] ${task.recordId} 模型单自动切片：${autoSliced.copies} 件/盘（${autoSliced.objects} object${fitNote}）`);
      }
      // 切片元数据（用料清单/板型/内嵌机型，2026-10-16 曼波真单批）：分发时刻现读文件——
      // 对老单（提交时未提取）同样生效；读不出回落提交时快照 embeddedParams
      let fileMeta = task.embeddedParams || null;
      if (autoSliced || /\.3mf$/i.test(task.fileName || '')) {
        try {
          fileMeta = { ...(fileMeta || {}), ...slicerExtract.extractFrom3mf(buffer) };
        } catch (err) {
          console.warn(`[分发] ${task.recordId} 切片元数据读取失败，按默认参数下发: ${err.message}`);
        }
      }
      // 闪铸目标 + 3mf 工程文件（2026-10-16 曼波真机反馈批）：Orca 工程 .gcode.3mf（拿闪铸机子
      // 切的）内嵌 flashforge gcode——闪铸固件只吃裸 gcode，必须提取后按 .gcode 上传
      const effBrand = autoSliced ? 'bambu' : brandForFileWithMeta(task.fileName, (fileMeta && fileMeta.machineModel) || task.machineModel);
      let uploadName = remoteName;
      if (effBrand === 'flashforge' && /\.3mf$/i.test(task.fileName || '')) {
        try {
          const g = new (require('adm-zip'))(buffer).getEntry('Metadata/plate_1.gcode');
          if (!g) throw new Error('未找到 Metadata/plate_1.gcode');
          buffer = g.getData();
          uploadName = remoteName.replace(/\.3mf$/i, '.gcode');
          console.log(`[分发] ${task.recordId} 闪铸直通：提取内嵌 gcode ${Math.round(buffer.length / 1024)}KB → ${uploadName}`);
          // 喷头审计（2026-10-23 热修48，C5P 二号喷嘴争议）：机端用哪支喷头完全由文件
          // 里 T 指令决定——切片器把喷嘴选择留在元数据没烙进刀路时，这里分发前一眼可见
          const toolStats = {};
          for (const m of buffer.toString('utf8').matchAll(/^T(\d)\s*$/gm)) {
            toolStats['T' + m[1]] = (toolStats['T' + m[1]] || 0) + 1;
          }
          const toolSummary = Object.keys(toolStats).length
            ? Object.entries(toolStats).map(([t, n]) => `${t}×${n}`).join(' + ')
            : '无 T 指令（机端用当前默认喷头）';
          console.log(`[分发] ${task.recordId} 闪铸文件喷头指令: ${toolSummary}`);
        } catch (err) {
          throw new Error(`闪铸直通 3mf 提取内嵌 gcode 失败：${err.message}`);
        }
      }
      // v100 fail-closed 双保险（曼波令实案二踩 R20261107-001）：即便工程件判定丢失
      // （老单/路径异常），无刀轨数据的 3mf 也绝不直通上机——机端必拒（v64 R20261031-002、
      // v99+ A面.3mf 二踩）。判定口径与提交口 v83 一致：确定无刀轨（false）才拦，
      // 读不出（null——桩测试假 buffer/极端损坏件）保持旧直通行为。noRetry=确定性失败
      let looksSlicedGate = null;
      try { looksSlicedGate = slicerExtract.hasSlicedGcode(buffer); } catch { looksSlicedGate = null; }
      if (/\.3mf$/i.test(task.fileName || '') && !autoSliced && looksSlicedGate === false) {
        const gateErr = new Error(
          `「${task.fileName}」是未切片的工程 3mf（无 plate 刀轨数据）——已拦截不上机。` +
          `请申请人在 Bambu Studio 完成切片后「导出切片文件」（.gcode.3mf）重新提交`
        );
        gateErr.noRetry = true;
        throw gateErr;
      }
      await printerManager.uploadFileToPrinter(printer.id, buffer, uploadName);

      if (await checkCancelled('下发')) return;
      // 开打帧 AMS 映射仅拓竹消费（startProjectOnPrinter 闪铸分支只 startFile）——
      // A5P 这类无料站机型不再空跑映射，避免误报「回落 AMS0 槽 0」（2026-10-22 曼波反馈）
      const amsFrame = printer.brand === 'flashforge'
        ? { amsMapping2: [], amsMapping: [], colorNotes: [] }
        : buildAmsMapping(task, printer, fileMeta);
      // 颜色降级播报（v97 曼波令）：用户指定色超阈值 → 材料匹配里取最近色槽——
      // 日志逐条记，单据轨迹记首条一次（重试不重复刷轨迹）
      if (Array.isArray(amsFrame.colorNotes) && amsFrame.colorNotes.length) {
        for (const n of amsFrame.colorNotes) {
          console.warn(`[分发] ${task.recordId} 颜色降级（材料 ${n.material || '未知'} 内匹配）：请求 ${n.requested} → ${n.trayType || '?'}${n.trayColorHex || ''}（色差 ${Math.round(n.dist)}，阈值 ${config.dispatch.colorDistanceThreshold}）——材料维度未跨，颜色就近`);
        }
        if (!task._colorDowngradeNoted) {
          task._colorDowngradeNoted = true;
          const n0 = amsFrame.colorNotes[0];
          storeSafe(() => reservationStore.appendHistory(
            task.recordId,
            `颜色降级（材料 ${n0.material || '未知'} 内匹配，未跨耗材）：请求 ${n0.requested} → ${n0.trayType || '?'}${n0.trayColorHex || ''}（色差 ${Math.round(n0.dist)}，阈值 ${config.dispatch.colorDistanceThreshold}）`,
          ), 'color-downgrade');
        }
      }
      // 无 AMS 机型（P1S/A1mini 仅外挂槽，2026-10-18 P1S 首单排障）：use_ams 置 false——
      // 否则固件按 AMS 供料解析找不到槽位；有 AMS（非外挂槽）的机型维持全局配置
      const hasAms = (printer.ams || []).some((t) => !t.external);
      await printerManager.startProjectOnPrinter(
        printer.id,
        uploadName,
        task.fileName || task.applicationNo || uploadName,
        config.dispatch.useAms && hasAms,
        task.prefTray || (Array.isArray(task.prefTrays) ? task.prefTrays.find(Boolean) : null) || null, // 审批分发指定（2026-10-16）：指定槽位随帧下发（多耗材取首条非空；实际映射以 amsMapping2 为准）
        {
          bedTypeName: (fileMeta && fileMeta.bedType) || null, // 板型随切片产物（防板检测错配暂停）
          amsMapping2: amsFrame.amsMapping2,
          amsMapping: amsFrame.amsMapping,
        }
      );

      task.startedAt = Date.now();
      // 盘内多件已一次成型：开打成功后关闭续件（失败路径保持原 remaining，重试仍按原份数切片）
      if (autoSliced) task.remaining = 0;
      // v160 F5（全量审查 C 线 R1 P0 实锤：下发 await 窗口内取消——checkCancelled 通过后
      // startProjectOnPrinter 秒级执行期间用户取消，dequeue 对 inFlight 只置 cancelled 标志
      // 不发 stop，机器照常开打已取消单，DB 已 CANCELLED 而完成收尾被状态机拒绝）：
      // 下发成功后复查 cancelled，命中即立即停机+清理——堵住最后一窗。
      if (task.cancelled) {
        console.warn(`[分发] 任务 ${task.recordId} 在下发窗口内被取消——机端已开打，立即停机止损`);
        this.printing.set(printer.id, task); // 先入 printing 让 stopWithRetry 有抓手
        printerManager.updateState(printer.id, { activeTask: task });
        task.humanStopRequested = true; // 取消语义：按人工终止收尾（不重排）
        this.stopWithRetry(printer.id, task, printer, 1);
        return;
      }
      this.printing.set(printer.id, task);
      // 重试计数口径（2026-10-16 热修4）：**成功分发不清零**——此前每次开打成功即清零，
      // 「开打→快速失败→重排」循环永远停在计数 1、够不到上限 3，配合残留放行（方案B）
      // 成无限热循环（R003 实测 9 分钟 4 发）。清零只发生在「干净的起点」：人工恢复
      // （manualDispatch）与完整件完成（completeTask 续件段）。
      printerManager.updateState(printer.id, { activeTask: task });

      // 打印开始不播报（2026-10-16 曼波令：审批+排队合并卡已交代「匹配成功即开始打印」）——广场动态仍记账
      plaza.append({ event: '打印开始', title: `${task.applicationNo || task.recordId} → ${printer.name}` });
    } catch (err) {
      console.error(`[分发] 分发失败 ${task.recordId}:`, err.message);
      // 审查修复（v62）：撤销落在分发 await 链内且随后失败——已撤销任务不回滚不重排：
      // 原实现无条件回写「排队中」（状态机拒绝 CANCELLED→QUEUED 反复刷错误日志）并
      // 重新入队空转，下一轮 checkCancelled 中止时再撞一次状态机
      if (task.cancelled) {
        console.log(`[分发] 任务 ${task.recordId} 已在分发窗口内被撤销——失败终局，不回滚不重排`);
        this.printing.delete(printer.id);
        return;
      }
      // v161b（曼波令「不要人工，这种耗材不匹配问题直接拒收」）：材料不匹配（v161 CF
      // 互斥闸/autoMapEntry 无同料槽）=确定性拒收——按取消收尾（落已取消+DM 申请人
      // 改材料重提+残件闸），不滞留队列不烧重试不进放弃池。与 noRetry（放弃池路径）
      // 分野：拒收是「这单不可能对」，放弃池是「等条件恢复重试」——材料错的单没有
      // 「条件恢复」可言，机端换料后该单的用料映射还是错的，必须重新提交过初审。
      if (err.rejection) {
        console.warn(`[分发] ❌ 材料不匹配拒收：${task.recordId}（${err.message}）——按取消收尾，不重排不进放弃池`);
        await this.humanTerminateTask(task, printer, {
          noteText: `❌ 材料不匹配拒收：${err.message}——系统直接取消（CF 与基材互斥，换料后请重新提交）`,
          dmText: `❌ 你的打印单被系统拒收：${err.message}。机端当前装料与文件要求不匹配（碳纤维增强与普通基材参数互斥）——请确认机端装料或回切片软件改材料后重新提交，提交口会实时初审料位`,
          gateReason: `材料不匹配拒收：${String(err.message).slice(0, 40)}`,
        }).catch((e) => console.error('[分发] 材料拒收收尾失败:', e.message));
        return;
      }
      // v129b 闪铸 Web 服务半死熔断（曼波令「程序架构设计问题」实案 R20261122-005）：
      // terminated=8080 RST 指纹（A5P 固件挂死）——确定性失败，重试必败。首轮即熔断
      // 转放弃池+播报，不烧 3 次重试；恢复（断电重启）后人工从放弃池恢复
      const ffHalfDead = printer.brand === 'flashforge'
        && (err.message || '').includes('terminated');
      if (ffHalfDead && !err.noRetry) {
        err.noRetry = true;
        console.warn(`[分发] ⚠️ ${printer.name} Web 服务半死（terminated RST 指纹）——首轮熔断转放弃池，建议断电重启`);
        plaza.append({ event: '打印机服务半死', title: `${printer.name} Web 服务无响应（terminated）——建议断电重启，恢复后从放弃池恢复任务` });
      }
      // v112 存储熔断（曼波令）：553+sdcard=false（client 层 storageOffline 标记）=
      // 机端存储掉挂载（U 盘被拔/卡掉挂，X1C 11-08 与 H2D 11-15 两案）——确定性失败，
      // 重试必败。该机熔断停派（sweep 检测 sdcard 恢复自动解除）、任务回队列**不计数**、
      // 申请人 DM 告知、广场动态记账。机器恢复后滞留任务自动继续（防单子陪葬重试）
      if (err.storageOffline) {
        this.storageHold.set(printer.id, { at: Date.now(), recordId: task.recordId });
        this.printing.delete(printer.id);
        console.warn(`[分发] ⚠️ 存储熔断：${printer.name} 机端存储离线（sdcard=false，疑似 U 盘/SD 卡被拔）——停派至恢复，任务 ${task.recordId} 回队列等待`);
        sendFailureReport(printer.name, '机端存储离线（sdcard=false，疑似 U 盘/SD 卡被拔）——已自动停派，任务回队列等待恢复',
          `单据：${task.applicationNo || task.recordId}`, 'storage-offline');
        plaza.append({ event: '存储熔断', title: `${printer.name} 机端存储离线（sdcard=false），已暂停派单——请检查 U 盘/SD 卡并重新插好（恢复后队列自动继续）` });
        storeSafe(() => reservationStore.appendHistory(task.recordId,
          `存储熔断：${printer.name} 机端存储离线（疑似 U 盘/SD 卡被拔）——本单暂停滞留队列，机器恢复后自动继续`), 'storage-hold');
        if (fromLocal) {
          storeSafe(() => reservationStore.updateStatus(task.recordId, config.status.QUEUED, `存储熔断滞留：${printer.name} 机端存储离线——恢复后自动继续`), 'storage-hold');
          require('./reservation').notifyApplicantDm(task.recordId,
            `⏸ 你的打印件暂缓：${printer.name} 的存储盘掉挂载了（疑似 U 盘/SD 卡被拔）。\n本单已安全排队，机器恢复后自动继续打印。`);
        }
        // v145（审查工位 P0）：dispatchLocked 入口已把任务移出队列（:1566），此分支此前
        // 只挂熔断不回队——单据写「排队中」、DM 承诺「恢复后自动继续」，引擎队列里却没有
        // 这单（known 拦重入队+熔断解除扫空队列=任务黑洞，唯一出口人工直发）。补回队：
        if (!this.queue.some((t) => t.recordId === task.recordId)) this.queue.push(task);
        this.persistState();
        return;
      }
      // 回滚状态并重新排队（下一轮再试）；审批来源无表状态可回滚
      if (fromLocal) {
        storeSafe(() => reservationStore.updateStatus(task.recordId, config.status.QUEUED, `分发失败回滚：${err.message}`), 'fail-rollback');
      } else if (isMirrorTask(task)) {
        await bitableApi
          .updateRecord(config.bitable.reservationTableId, task.recordId, {
            '申请状态': config.status.REVIEW_APPROVED,
          })
          .catch(() => {});
      }
      // 重试上限 + 冷却：缺附件/上传失败等确定性失败若不设限，match 循环会原地死循环并刷屏
      // v100：noRetry 标记（工程 3mf 闸等确定性拦截）跳过重试直接终局——重试也不可能成功
      task.dispatchRetries = err.noRetry ? config.dispatch.maxRetries : (task.dispatchRetries || 0) + 1;
      if (task.dispatchRetries >= config.dispatch.maxRetries) {
        console.error(
          `[分发] 任务 ${task.recordId} 已重试 ${task.dispatchRetries} 次仍失败，退出队列，请人工处理`
        );
        // 保留到 givenUp（2026-09-13）：审批源任务 recordId=instance_code 不在镜像表，
        // 不保留则 /print-dispatch 永远找不到它——人工恢复通道（B4）
        this.givenUp.set(task.recordId, task);
        // v160 F4（全量审查 A 线 P0 实案：重试耗尽申请人零触达，末次 DM 还说「已重新排队」
        // 误导——失败终局必须说清楚「没打+为什么+怎么办」）：终局 DM 申请人
        if (fromLocal) {
          // v163 轮3（A 线 P1-4）：复刻白名单只收 已完成/已取消，放弃池单状态是「排队中」
          // ——旧文案教用户直接复刻=前端按钮不显示/API 400 死胡同。真实出路先说清。
          require('./reservation').notifyApplicantDm(task.recordId,
            `⚠️ 你的打印单（${(task.fileName || '').slice(0, 30)}）分发失败已重试 ${task.dispatchRetries} 次仍未成功（${String(err.message || reason || '未知原因').slice(0, 60)}）——系统已暂停自动分发。你有两条路：①在预约页**取消该单**后重新提交（复刻按钮要取消后才可用）；②联系管理员在「放弃池」直接恢复重试`);
        }
        if (fromLocal) {
          // 重试耗尽转人工：store 回「排队中」，manualDispatch 的状态白名单才放行恢复
          storeSafe(() => reservationStore.updateStatus(task.recordId, config.status.QUEUED, '分发重试耗尽，转人工恢复'), 'given-up');
        } else if (isMirrorTask(task)) {
          // 镜像表写回「排队中」（照 failTask 口径，2026-09-27）：分发失败前已把表
          // 写成「打印中」，非审批源不回滚会让镜像表永久停在假「打印中」，
          // /print-dispatch 恢复链路的状态校验也对不上
          await bitableApi
            .updateRecord(config.bitable.reservationTableId, task.recordId, {
              '申请状态': config.status.QUEUED,
            })
            .catch(() => {});
        }
        announce(
          `分发放弃卡 ${task.recordId}`,
          require('../feishu/bot').buildJobFailedCard(
            task,
            printer,
            `分发失败：${err.message}；已自动重试 ${task.dispatchRetries} 次仍失败，已暂停自动分发，请人工介入`
          ),
          (err) => console.error('[分发] 放弃播报失败:', err.message)
        );
        return;
      }
      task.dispatchError = err.message;
      task.nextMatchAt = Date.now() + config.dispatch.retryCooldownMs;
      task.enqueuedAt = Date.now();
      this.queue.push(task);
      announce(
        `分发重试卡 ${task.recordId}`,
        require('../feishu/bot').buildJobFailedCard(
          task,
          printer,
          `分发失败：${err.message}，已重新排队（第 ${task.dispatchRetries}/${config.dispatch.maxRetries} 次重试）`
        ),
        (err) => console.error('[分发] 重试播报失败:', err.message)
      );
      // 冷却结束后再触发一轮匹配（否则要等到下一次入队/空闲事件才会重试）
      setTimeout(() => {
        if (this.queue.some((t) => t.recordId === task.recordId)) {
          this.trigger('retry-cooldown');
        }
      }, config.dispatch.retryCooldownMs + 500);
    }
  }

  async completeTask(task, printer) {
    if (this.printing.get(printer.id) !== task) return;
    this.printing.delete(printer.id);
    this.completedCount.set(printer.id, (this.completedCount.get(printer.id) || 0) + 1);
    printerManager.updateState(printer.id, { activeTask: null });
    // 打完等回执闸（2026-10-28 曼波令）：板上件被确认取走前，本机不开打下一件。
    // 续打单（hasMore）同样置闸——取件后再打下一盘。v99：挂置时刻随闸记录（TTL 计时源）
    this.receiptHold.set(printer.id, task.recordId);
    this.receiptHoldAt.set(printer.id, Date.now());
    // v126 视觉证据：挂闸瞬间异步拍「板上件」基准照（供人工看图判定取件；失败留痕不阻塞）
    setImmediate(() => {
      this._snapWithLight(printer.id, printer.name, 'base-complete').then((r) => {
        if (r.ok) {
          this._lastBaseSnaps.set(printer.id, r.path); // v130：per-printer 基准照（全局单值会跨机串照）
          const held = this.receiptHold.get(printer.id);
          if (held === task.recordId) {
            const vp = this.visualPending.get(task.recordId);
            if (vp) vp.baseSnap = r.path;
            console.log(`[分发] 板上件基准照已拍：${printer.name} → ${r.path}`);
          }
        } else console.warn(`[分发] 板上件基准照失败：${r.error}`);
      }).catch((e) => console.warn('[分发] 基准照异常:', e.message));
    });
    // 取件码（2026-10-29 曼波令「私信提醒完成时问是否取件」）：DM 里带 6 位码，
    // 申请人回 /print-pickup 码 即完成回执——顺带清机端残留（完成弹窗/故障位）
    const pickup = this.issuePickupCode(printer.id, task.recordId);
    this.persistState();
    console.log(`[分发] ${task.applicationNo || task.recordId} @ ${printer.name} 完成——等取件回执后继续队列（取件码 ${pickup ? pickup.code : '未发'}）`);
    // 私信申请人（2026-10-28 曼波令「群播全面关闭转私信」）：fire-and-forget 永不阻塞收尾
    require('./reservation').notifyApplicantDm(task.recordId,
      pickup
        ? `✅ 你的打印件已完成（${printer.name}）\n\n到实验室取件后，直接回复这条格式确认：\n/print-pickup ${pickup.code}\n\n（24 小时内有效；确认后我会清理打印机状态并放行队列里的下一件）`
        : `✅ 你的打印件已完成（${printer.name}）——请到实验室取件，并在预约界面点「确认取件」后队列才会继续`);

    // 份数续打判定先于状态写入：remaining>0 时单据回「排队中」而非「已完成」——
    // 全部件完成才算完成，否则队列里挂着续件、表上却是终态（意图-执行断裂）
    const hasMore = isLocalTask(task) && Number(task.remaining) > 0;

    if (isLocalTask(task)) {
      storeSafe(() => reservationStore.updateStatus(
        task.recordId,
        hasMore ? config.status.QUEUED : config.status.COMPLETED,
        hasMore ? `完成 1 件（还剩 ${task.remaining} 件），自动续打下一件` : `打印完成 @ ${printer.name}`
      ), 'complete');
      // 审批入库样本回填（2026-10-16）：勾选入库的单在全部件完成后写真实成功结果
      if (!hasMore) {
        try {
          const rec = reservationStore.get(task.recordId);
          if (rec && rec.sample && rec.sample.sampleEntry && (rec.sample.sampleId || (Array.isArray(rec.sample.sampleIds) && rec.sample.sampleIds.length))) {
            require('./trainingStore').setOutcomeBySource(task.recordId, {
              status: '成功', recordedBy: '打印系统', issues: `打印完成 @ ${printer.name}`,
            });
            // 自举摆向标签（2026-10-27 特征标签批）：自动摆向打印成功 = 朝向经现实验证，
            // 记弱标签（fitter 低权重防偏见强化）；人工/专家标签已在则 trainingStore 不覆盖
            if (task.usedOrientation) {
              const modelOrient = require('./modelOrient');
              const up = modelOrient.candidateUpAxis(task.usedOrientation);
              require('./trainingStore').setOrientationBySource(task.recordId, {
                quaternion: modelOrient.quaternionFromUpAxis(up),
                source: 'auto-confirmed',
                note: task.usedOrientation.note || '',
              });
            }
            // 耗时/耗材统计标签（2026-10-27 特征标签批）：时间与耗材模型的校准素材
            require('./trainingStore').setSliceStatsBySource(task.recordId, {
              estMinutes: task.estMinutes,
              actualMinutes: task.startedAt ? (Date.now() - task.startedAt) / 60000 : null,
              filamentGrams: task.filamentGrams,
              machine: printer.model,
            });
          }
        } catch (err) { console.warn('[分发] 入库样本结果回填失败:', err.message); }
      }
    } else if (isMirrorTask(task)) {
      await bitableApi
        .updateRecord(config.bitable.reservationTableId, task.recordId, {
          '申请状态': config.status.COMPLETED,
        })
        .catch((err) => console.error('[分发] 完成写表失败:', err.message));
    }

    announce(`完成卡 ${task.recordId}`, require('../feishu/bot').buildJobFinishCard(task, printer), (err) =>
      console.error('[分发] 完成播报失败:', err.message)
    );
    // v89 分发学习信号落盘：机×料×几何 → 实际时长的原始数据（distributionPolicy 学习
    // 素材）——历史里能算时间差但 estMinutes 全空（老单未采集），从现在起每单回填
    try {
      const actual = task.startedAt ? (Date.now() - task.startedAt) / 60000 : null;
      storeSafe(() => {
        const all = reservationStore.list();
        const target = all.find((x) => x.id === task.recordId);
        if (!target) return;
        target.dispatchStats = {
          printer: printer.name,
          printerModel: printer.model,
          material: task.materialType || null,
          estMinutes: Number(task.estMinutes) > 0 ? Number(task.estMinutes) : null,
          actualMinutes: actual != null ? Math.round(actual) : null,
          volumeCm3: task.modelFeatures && task.modelFeatures.volumeCm3 ? task.modelFeatures.volumeCm3 : null,
          triangles: task.modelFeatures ? task.modelFeatures.triangles || null : null,
          recordedAt: new Date().toISOString(),
        };
        reservationStore._saveForBackfill(all);
      }, 'dispatch-stats');
    } catch (err) { console.warn('[分发] dispatchStats 回填失败（不影响主流程）:', err.message); }
    cleanupMachineAfterJob(printer.id, printer.name);
    plaza.append({ event: '打印完成', title: `${task.applicationNo || task.recordId} @ ${printer.name}` });
    // 续件重入队（2026-10-05 审查批落地：quantity 从「只存不用」到真实执行）：
    // 绕过 enqueue 的 known 幂等——同一单的续件不是重复事件；
    // dispatchRetries 清零防续件带着历史重试计数一次失败即折寿
    if (hasMore) {
      task.remaining -= 1;
      task.dispatchRetries = 0;
      task.startedAt = undefined;
      this.queue.push(task);
      console.log(`[分发] 份数续打: ${task.applicationNo} 完成 1 件，剩余 ${task.remaining} 件重新入队`);
      announce(`续件排队卡 ${task.recordId}`,
        require('../feishu/bot').buildQueueCard(task, Math.max(0, this.queue.length - 1)),
        (err) => console.error('[分发] 续件播报失败:', err.message)
      );
    }
    console.log(`[分发] 完成: ${task.applicationNo || task.recordId} @ ${printer.name}`);
    this.trigger('task-finish');
  }

  /**
   * 机器端人工终止（2026-10-16 曼波令）：打印在机器上被手动取消（fail_reason 命中
   * HUMAN_CANCEL_FAIL_CODES）——**人的决定，系统不跟人对着干**：不重排队、不自动重发。
   * 口径对齐网页端取消：本地单置「已取消」（如需继续用「复刻」一键重开）+ 播报终止卡。
   * 与 failTask 的差别：不消耗重试次数、不进 givenUp——这不是失败，是人工终止。
   * v159c：支持 opts 定制轨迹/通知文案——早期失败熔断（progress=0 文件级失败主动取消）
   * 复用本收尾（挂残件闸/置已取消/DM），但文案写「系统熔断」而非「人工取消」防误导。
   */
  async humanTerminateTask(task, printer, opts = {}) {
    const noteText = opts.noteText || '已被人工取消（打印机屏幕或控制台）——系统不自动重发（如需继续请「复刻」该单）';
    const dmText = opts.dmText || '⏹ 你的打印单已被人工停止（打印机屏幕或控制台）——系统不自动重发；如需继续，请在预约页面用「复刻」重新提交';
    const gateReason = opts.gateReason || '人工取消';
    // v163 轮3（C 线 C3）：幂等标记——v161b 放宽 printing 守卫后「printing 为空时二次
    // 调用全量重跑」（再挂闸/再 DM/再终止卡），双 fire 场景（同轮 match+findAnyMatch
    // 双扫、控制台 stop 与 failed 事件同时到达）失去防线。一次性收尾标记随任务对象。
    if (task && task._terminated) return;
    if (task) task._terminated = true;
    // v161b：printing 守卫改为可放行——分发期拒收（材料不匹配）时任务还没进 printing
    // map（autoMapEntry 在 uploadFile 前/后抛错），但必须完成「置已取消+DM+残件闸」收尾；
    // 打印期取消（屏幕/熔断）时任务在 printing，原守卫继续生效防双收尾
    if (this.printing.get(printer.id) && this.printing.get(printer.id) !== task) return; // 机器上是别的任务——不是本任务的收尾
    this.printing.delete(printer.id);
    printerManager.updateState(printer.id, { activeTask: null });
    // v146（曼波裁决「失败/取消也走视觉模块」）：人工取消收尾挂闸——板上常有半成品
    // 残件，机器不得立即对队列开新件（撞残件）。external- 闸走发单触发验收/确认/TTL
    // 可摘：清板后下个发单验收板空自动放行
    this._gateResidueAfterStop(printer, task, gateReason);

    if (isLocalTask(task)) {
      storeSafe(() => reservationStore.updateStatus(
        task.recordId,
        config.status.CANCELLED,
        noteText
      ), 'human-terminate');
      require('./reservation').notifyApplicantDm(task.recordId, dmText);
    } else if (isMirrorTask(task)) {
      await bitableApi
        .updateRecord(config.bitable.reservationTableId, task.recordId, {
          '申请状态': config.status.CANCELLED,
        })
        .catch(() => {});
    }

    announce(
      `终止卡 ${task.recordId}`,
      require('../feishu/bot').buildJobCancelledCard(
        task,
        printer,
        '任务已被人工取消（打印机屏幕或控制台均可）——系统不会自动重发；如需继续打印，请在预约页面使用「复刻」重新提交'
      ),
      (err) => console.error('[分发] 终止播报失败:', err.message)
    );
    plaza.append({ event: '人工终止', title: `${task.applicationNo || task.recordId} @ ${printer.name}：人工取消` });
    console.log(`[分发] 人工终止: ${task.applicationNo || task.recordId} @ ${printer.name}（人工取消，不重发）`);
    this.trigger('task-human-terminated');
  }

  async failTask(task, printer, reason) {
    if (this.printing.get(printer.id) !== task) return;
    this.printing.delete(printer.id);
    printerManager.updateState(printer.id, { activeTask: null });
    // v146（曼波裁决）：失败收尾挂闸——断料/堵料/跌件后板上常有残件，重排单在验收
    // 放行前不会直打（matchPrinter 排除持闸机）；清残件后发单验收板空即自动接续
    this._gateResidueAfterStop(printer, task, `失败：${String(reason || '').slice(0, 40)}`);
    // v116 报错群播（曼波令）：系统判定的打印失败（机端故障/幽灵失败/stale 异常）→
    // 3D 打印群报告——人因终止走 humanTerminateTask 不经此，不会误报
    sendFailureReport(
      printer.name || `printer=${printer.id}`,
      reason,
      [
        task ? `单据：${task.applicationNo || task.recordId}（${(task.fileName || '').slice(0, 50)}）` : '',
        printer.failReason ? `fail_reason=${printer.failReason}` : '',
        printer.printError ? `print_error=${printer.printError}` : '',
        Array.isArray(printer.hms) && printer.hms.length ? `HMS：${String(printer.hms[printer.hms.length - 1]?.code || '').slice(0, 60)}` : '',
      ].filter(Boolean).join('；') || undefined,
    );

    if (isLocalTask(task)) {
      storeSafe(() => reservationStore.updateStatus(task.recordId, config.status.QUEUED, `打印失败重排：${reason}`), 'fail');
      require('./reservation').notifyApplicantDm(task.recordId,
        `⚠️ 你的打印单失败（${String(reason || '未知').slice(0, 80)}），已自动重新排队（第 ${task.dispatchRetries}/${config.dispatch.maxRetries} 次重试）——若反复失败会转入放弃池等人工处理`);
      // 入库样本失败回填（2026-10-16）：重试若成功会再覆盖为「成功」——末次真实结果为准
      try {
        const rec = reservationStore.get(task.recordId);
        if (rec && rec.sample && rec.sample.sampleEntry && (rec.sample.sampleId || (Array.isArray(rec.sample.sampleIds) && rec.sample.sampleIds.length))) {
          require('./trainingStore').setOutcomeBySource(task.recordId, {
            status: '失败', recordedBy: '打印系统', issues: String(reason || '').slice(0, 200),
            failCode: printer.failReason || null, // 结构化失败码（拓竹 fail_reason/HMS 位图，2026-10-27 特征标签批）
          });
        }
      } catch (err) { console.warn('[分发] 入库样本失败回填异常:', err.message); }
    } else if (isMirrorTask(task)) {
      await bitableApi
        .updateRecord(config.bitable.reservationTableId, task.recordId, {
          '申请状态': config.status.QUEUED,
        })
        .catch(() => {});
    }

    // 运行期失败接入与分发失败同款的重试/让位通道（2026-09-15）：此前只把镜像表
    // 写回「排队中」而不重排，known 拦截重入队 → 单据永久滞留（失败卡却承诺会重排）
    task.dispatchRetries = (task.dispatchRetries || 0) + 1;
    // 短时复打熔断（2026-10-29 热修68，H2D 复打实案的结构性兜底）：机器指纹不可全信
    // （缺码/变体码/陈年 HMS 都见过），任何一次误判都会变成「人停一次、系统复打一次」。
    // 同单在 REPRINT_GUARD_MS 内二次失败即不再自动重排——把误差上限钉死在「最多多打一次」，
    // 转放弃池等人工决定（页面黄条可恢复/丢弃，DM 会通知）。
    const nowFail = Date.now();
    const recentFail = Number(task.lastPrintFailAt) > 0 && nowFail - Number(task.lastPrintFailAt) < REPRINT_GUARD_MS;
    task.lastPrintFailAt = nowFail;
    if (recentFail) {
      console.error(`[分发] 任务 ${task.recordId} ${Math.round(REPRINT_GUARD_MS / 60000)} 分钟内二次失败——疑似人因终止/机器反复异常，停止自动重排转人工`);
      this.givenUp.set(task.recordId, task);
      this.persistState();
      require('./reservation').notifyApplicantDm(task.recordId,
        `⚠️ 你的打印单在短时间内连续失败两次（${String(reason || '').slice(0, 60)}）——已停止自动重打，转人工处理：确认不是人为停止后可让管理员恢复，或直接「复刻」重新提交`);
      announce(
        `失败卡 ${task.recordId}`,
        require('../feishu/bot').buildJobFailedCard(task, printer, `打印失败：${reason}；短时间连续失败，已停止自动重打，转人工处理`),
        (err) => console.error('[分发] 失败播报失败:', err.message)
      );
      return;
    }
    if (task.dispatchRetries >= config.dispatch.maxRetries) {
      console.error(`[分发] 任务 ${task.recordId} 运行期失败已重试 ${task.dispatchRetries} 次，退出队列，请人工处理`);
      this.givenUp.set(task.recordId, task);
      announce(
        `失败卡 ${task.recordId}`,
        require('../feishu/bot').buildJobFailedCard(
          task,
          printer,
          `打印失败：${reason}；已自动重试 ${task.dispatchRetries} 次仍失败，已暂停自动分发，请在打印预约页面重新提交或联系管理员在运维台恢复`
        ),
        (err) => console.error('[分发] 失败播报失败:', err.message)
      );
    } else {
      task.dispatchError = reason;
      task.nextMatchAt = Date.now() + config.dispatch.retryCooldownMs;
      task.enqueuedAt = Date.now();
      this.queue.push(task);
      announce(
        `失败卡 ${task.recordId}`,
        require('../feishu/bot').buildJobFailedCard(
          task,
          printer,
          `打印失败：${reason}，已重新排队（第 ${task.dispatchRetries}/${config.dispatch.maxRetries} 次重试）`
        ),
        (err) => console.error('[分发] 失败播报失败:', err.message)
      );
      setTimeout(() => {
        if (this.queue.some((t) => t.recordId === task.recordId)) {
          this.trigger('retry-cooldown');
        }
      }, config.dispatch.retryCooldownMs + 500);
    }

    plaza.append({ event: '打印失败', title: `${task.applicationNo || task.recordId} @ ${printer.name}：${reason}` });
    console.error(`[分发] 失败: ${task.applicationNo || task.recordId} @ ${printer.name} ${reason}`);
    this.trigger('task-failed');
  }

  /** 队列快照（指令/接口展示用） */
  getQueueSnapshot() {
    this.sortQueue();
    return this.queue.map((t, i) => ({
      position: i + 1,
      applicationNo: t.applicationNo,
      fileName: t.fileName,
      materialType: t.materialType,
      color: t.color,
      isUrgent: t.isUrgent,
      applicant: t.applicant?.name || '',
      recordId: t.recordId,
      assignedPrinter: t.assignedPrinter || null, // v148（审查 P1）：排队池「等什么」join 字段——此前缺失致前端四分支全死代码
      remaining: Number(t.remaining) > 0 ? Number(t.remaining) : 0, // 份数续打剩余
      estMinutes: Number(t.estMinutes) > 0 ? Number(t.estMinutes) : null, // 预估时长（队列 ETA）
    }));
  }

  /**
   * printing 幽灵巡检（2026-09-13）：任务打印中时长超过巡检阈值且打印机实况已回
   * 空闲/已完成 → 补跑 completeTask（表格状态与队列收尾）；实况仍在打印 → 继续等。
   * 阈值动态化（2026-10-08）：有打印机上报预估时长（expectedMinutes）按「预估×2 且 ≥1h」，
   * 无预估退回固定 12h（见 staleThresholdMs）
   */
  async sweepStalePrinting() {
    let released = false;
    for (const [printerId, task] of [...this.printing.entries()]) {
      if (!task.startedAt) continue;
      const ageMs = Date.now() - task.startedAt;
      if (ageMs < staleThresholdMs(task.expectedMinutes)) continue;
      const state = printerManager.getPrinterState(printerId);
      if (!state) continue;
      if (['空闲', '已完成'].includes(state.status)) {
        console.warn(`[分发] printing 巡检：${task.applicationNo || task.recordId} 打印中已 ${Math.round(ageMs / 3600000)}h 且打印机实况空闲，补完成收尾`);
        this.printing.delete(printerId);
        // 审查修复（v62）：续打判定先于收尾（对齐 completeTask 口径）——多份单的
        // 第 1 盘在巡检里直接落「已完成」会让剩余份数静默蒸发
        const hasMore = isLocalTask(task) && Number(task.remaining) > 0;
        if (hasMore) {
          task.remaining -= 1;
          task.dispatchRetries = 0;
          task.startedAt = undefined;
          this.known.add(task.recordId);
          this.queue.push(task);
          this.receiptHold.set(printerId, task.recordId); // 续打单同样等取件回执（同 completeTask）
          this.receiptHoldAt.set(printerId, Date.now()); // v99：TTL 计时源同步
          const pickup = this.issuePickupCode(printerId, task.recordId);
          storeSafe(() => reservationStore.updateStatus(task.recordId, config.status.QUEUED, `巡检补记：完成 1 件（还剩 ${task.remaining} 件），自动续打下一件`), 'sweep-continue');
          require('./reservation').notifyApplicantDm(task.recordId,
            pickup
              ? `✅ 你的打印件已完成（${state.name || printerId}）\n\n取件后回复：/print-pickup ${pickup.code}\n\n（确认后队列里的下一件才会继续）`
              : `✅ 你的打印件已完成（${state.name || printerId}）——取件后请在预约界面确认，队列继续`);
          console.log(`[分发] 巡检份数续打: ${task.applicationNo || task.recordId} 剩余 ${task.remaining} 件重新入队`);
          released = true;
          continue;
        }
        this.completedCount.set(printerId, (this.completedCount.get(printerId) || 0) + 1);
        printerManager.updateState(printerId, { activeTask: null });
        this.receiptHold.set(printerId, task.recordId); // 打完等回执闸（与 completeTask 同口径）
        this.receiptHoldAt.set(printerId, Date.now()); // v99：TTL 计时源同步
        // 审批源不写镜像表（同 completeTask 守卫）：写 instance_code 必然失败，白刷错误日志
        if (isLocalTask(task)) {
          storeSafe(() => reservationStore.updateStatus(task.recordId, config.status.COMPLETED, `巡检补完成 @ ${state.name || printerId}`), 'sweep-complete');
        } else if (isMirrorTask(task)) {
          await bitableApi
            .updateRecord(config.bitable.reservationTableId, task.recordId, { '申请状态': config.status.COMPLETED })
            .catch((err) => console.error('[分发] 巡检补完成写表失败:', err.message));
        }
        announce(`完成卡 ${task.recordId}`, require('../feishu/bot').buildJobFinishCard(task, state), (err) =>
          console.error('[分发] 巡检完成播报失败:', err.message)
        );
        cleanupMachineAfterJob(printerId, state.name);
        plaza.append({ event: '打印完成', title: `${task.applicationNo || task.recordId} @ ${state.name || printerId}（巡检补记）` });
        released = true;
      }
      // v160 R3/R5（全量审查 C 线 P1 实锤）：打印中任务的两类「永久挂起」补出口——
      // ①机器失联（stateStale）：单据「打印中」forever，无 DM 无闸（X1C 搬走实案的同款形态）；
      // ②机器暂停（断料/堵料）超时无人处理：占坑+排队单陪等（C5P 断料夜间实案）。
      // 两者都按「滞留升级」处理：先 DM+简报喊人（1h 节流×3 次），超 6h 仍无进展 →
      // 按 FAILED 收尾重排（对齐 failTask：挂残件闸+申请人 DM），绝不无限占坑。
      else if (state.stateStale || state.status === '暂停') {
        // v163 轮3（C 线 C6）：键带 recordId——按机键控时同机下一单会继承上一单的陈旧
        // 计时（恢复打完后键不清，下一单短暂暂停直接跳过 1h×3 催办进 6h 收尾）
        const staleKey = `stale-printing-${printerId}-${task.recordId}`;
        if (!this._stalePrintingRemind) this._stalePrintingRemind = new Map();
        const first = this._stalePrintingRemind.get(staleKey);
        const hoursGone = Math.round(ageMs / 3600000);
        const remindCount = first ? first.count : 0;
        if (!first) {
          this._stalePrintingRemind.set(staleKey, { since: Date.now(), count: 1 });
          console.warn(`[分发] ⏳ 滞留升级：${task.applicationNo || task.recordId} @ ${state.name || printerId} 打印中但机器${state.stateStale ? '失联' : '暂停'}——DM 申请人+简报喊人（6h 后按失败收尾重排）`);
          require('./reservation').notifyApplicantDm(task.recordId,
            `⏳ 你的打印单（${(task.fileName || '').slice(0, 30)}）在 ${state.name || printerId} 上出现异常：机器${state.stateStale ? '失联（长时间无状态报文，可能死机/断网）' : '暂停（断料/堵料等，需要人工续料）'}已 ${hoursGone}h——已通知管理员处理；机器恢复后自动继续，超 6h 无进展系统将按失败收尾重排`);
          announce(`滞留升级 ${task.recordId}`, `打印中任务滞留：${state.name || printerId} ${state.stateStale ? '失联' : '暂停'} ${hoursGone}h——需要现场处理（重启/续料），6h 后任务将按失败收尾重排`, (err) => console.error('[分发] 滞留升级简报失败:', err.message));
        } else if (Date.now() - first.since > 6 * 3600000) {
          console.warn(`[分发] ⏳ 滞留超 6h：${task.applicationNo || task.recordId} @ ${state.name || printerId}——按失败收尾重排（残件闸保护）`);
          this._stalePrintingRemind.delete(staleKey);
          // v163 轮3（C 线 C1 P0）：`printer is not defined` ReferenceError 实锤（v160b 引入
          // 后 6h 到点必崩+毒化整轮巡检——异常穿透 for 循环让后续滞留机全跳过且每 10min
          // 重演）。failTask 消费 printer.id/name/brand，从 state 重建最小对象。
          // C6 顺修：键带 recordId——同机下一单的 1h 催办缓冲期不再被上一单的陈旧计时跳过
          this._stalePrintingRemind.delete(`stale-printing-${printerId}-${task.recordId}`);
          this.failTask(task, { ...state, id: printerId }, `滞留超 6h（机器${state.stateStale ? '失联' : '暂停'}无人处理）——自动收尾重排`);
          released = true;
        } else if (Date.now() - first.since > 60 * 60 * 1000 * (remindCount + 1) && remindCount < 3) {
          first.count = remindCount + 1; // 每小时重催一次（×3）
          require('./reservation').notifyApplicantDm(task.recordId,
            `⏳ 提醒（第 ${first.count}/3 次）：你的打印单在 ${state.name || printerId} 上${state.stateStale ? '失联' : '暂停'}已 ${hoursGone}h——仍需现场处理，超 6h 将按失败收尾重排`);
        }
      }
    }
    // 收尾必须落盘（2026-09-17）：不落盘则崩溃后幽灵 printing 从状态文件复活，重复补发完成卡；
    // 释放出的打印机立即补一轮匹配让队列任务顶上（matching 串行闸防重入，幂等）
    this.persistState();
    if (released) this.trigger('stale-sweep');
  }

  getPrintingSnapshot() {
    return [...this.printing.entries()].map(([printerId, task]) => {
      const state = printerManager.getPrinterState(printerId);
      return {
        printer: state?.name || printerId,
        applicationNo: task.applicationNo,
        fileName: task.fileName,
        startedAt: task.startedAt,
        remainingMinutes: Number(state?.remainingMinutes) > 0 ? Number(state.remainingMinutes) : null, // 实时剩余（ETA 用）
        estMinutes: Number(task.estMinutes) > 0 ? Number(task.estMinutes) : null,
        progress: Number(state?.progress) || 0, // v141 时间带在打段进度填充
        subtaskName: state?.subtaskName || '', // v141 悬停细节
      };
    });
  }

  /** 重试耗尽待人工恢复的单（观测面 + /print-dispatch 恢复的前置查询） */
  listGivenUp() {
    return [...this.givenUp.entries()].map(([recordId, task]) => ({
      recordId,
      applicationNo: task.applicationNo,
      fileName: task.fileName,
      retries: task.dispatchRetries,
      error: task.dispatchError || '',
    }));
  }

  /**
   * 取件回执（2026-10-28 曼波令「第一个件打完了在预约界面要回执才行」）：
   * 幂等：单没持闸时返回 {held:false}（重复回执/历史单回执无害）。
   *
   * 取件确认两段化（v126 设计 / v130 重建）：v126 入口曾在文件重构中被误删——确认按钮
   * 裸奔直摘闸，H2D 2026-11-22 实案：打完 8 分钟申请人点确认即放行而件还在板上。
   *   ①取件码 DM 回码（skipVisual）= 申请人本人强确认（码只在本人手机）→ 直摘。
   *   ②页面确认按钮 → 拍当前板面照 + 自动 diff（或门视觉分支，先到先得）：
   *       板空 → 即时摘闸放行 + 基准照自校准；
   *       有件 → visualPending 待核 + DM 提醒申请人（「确认了但没取」典型场景）；
   *       灰区/拍照失败/无基准照 → fail-closed 进 visualPending（曼波令「务必保障
   *         视觉系统的完备性」——视觉不完备绝不冒险放行），reviewer 审批台两图裁决。
   * 30 分钟未判定 sweepVisualPending 重拍重判；TTL 24h 兜底照旧。
   */
  async acknowledgeReceipt(recordId, opts = {}) {
    let printerId = null;
    for (const [pid, rid] of this.receiptHold.entries()) {
      if (rid === recordId) { printerId = pid; break; }
    }
    if (!printerId) return { held: false };
    const release = (by) => {
      // v158b P1（审查②）摘闸归属复核：闭包捕获的 printerId 在 await 拍照窗口（开灯
      // 1.5s+快门+可能抬 Z，可达 10-15s）内闸可能被 holdQueue 换成 manual- 运维闸——
      // 无条件 delete 会越权摘掉运维压闸（队列恢复→新件直打未清板机台，撞板）。
      // 对齐 v145 sweepVisualPending 同款防线：闸已非本单 → 放弃放行留闸交人工。
      if (this.receiptHold.get(printerId) !== recordId) {
        console.warn(`[分发] 回执放行放弃：${recordId}（printer=${printerId}）——拍照窗口内闸已换为 ${this.receiptHold.get(printerId) || '无'}（运维意图优先），留人工裁决`);
        return;
      }
      this.receiptHold.delete(printerId);
      this.receiptHoldAt.delete(printerId);
      this.releaseGate.delete(printerId);
      this.externalBusy.delete(printerId); // v131b：闸摘=外部占用周期结束，failed-stuck 残留同步洗
      this._externalWatchState.delete(printerId); // v145（审查 P1）：轮询 streak/liftTotal 跨闸残留清
      this._clearPickupCodesFor(recordId); // v163 轮3（C 线 C5）：确认视觉放行路径补清——防迟到回码对在打新任务发清错
      this.persistState();
      this.trigger('receipt-ack');
      console.log(`[分发] 回执取件（${by}）：${recordId}（printer=${printerId}）——闸清，队列继续`);
    };
    // ① 取件码通道：申请人本人强确认，直摘不进视觉核对（顺手清残留待核——强确认后 reviewer 无需再裁）
    if (opts.skipVisual) {
      this.visualPending.delete(recordId);
      release('取件码强确认');
      return { held: true, printerId, queueResumed: true };
    }
    // v148（审查 P1②）：服务端防抖——已在视觉待核态的重复确认（连点/多人点/15s 轮询
    // 旧 UI）直接返回现状，不重走「开灯拍照+差分+DM」（重复点击=重复 DM 轰炸+灯反复开关）
    if (this.visualPending.has(recordId)) {
      const pend = this.visualPending.get(recordId);
      return {
        held: true,
        printerId: pend.printerId,
        visualPending: true,
        dedup: true,
        message: '该单已在视觉核对中——请等判定结果，无需重复确认',
      };
    }

    // ② 页面确认：两段化——拍当前照+自动判定，闸不先摘
    const fleetState = printerManager.getApiStates().find((x) => String(x.id) === String(printerId)) || {};
    const printerName = fleetState.name || `printer=${printerId}`;
    const pending = {
      printerId,
      printerName,
      at: Date.now(),
      remindCount: 0,
      baseSnap: (this._lastBaseSnaps && this._lastBaseSnaps.get(printerId)) || null,
      confirmSnap: null,
    };
    let snap = null;
    try {
      snap = await this._snapWithLight(printerId, printerName, `confirm-${recordId}`);
    } catch (err) { snap = { ok: false, error: err.message }; }
    const ve = require('./visualEvidence');
    if (snap.ok) {
      pending.confirmSnap = snap.path;
      if (ve.hasBaseline(printerName)) {
        try {
          // v134（曼波令「主动放行是主力」）：多特征差分为主判据（compareWithBaseline
          // 像素 diff 只作 cautious 旁证）；差分失败退回像素判定。
          // v137：低位板（板面不可见）→ Z 抬升复审后再判
          let verdict = null;
          try { verdict = await ve.analyzeBedPlate(printerName, snap.path); } catch { verdict = null; }
          let verdictSnapPath = snap.path; // v158b：判定所依据的帧（自校准/取证用它，不用首拍帧）
          if (verdict && verdict.lowBed) {
            const re = await this._recheckWithLift(printerName, printerId, 'confirm');
            if (re.verdict) { verdict = re.verdict; }
            // v158b P1-3：复审成功时判定与帧必须同源——低位首拍帧绝不入库做基准
            if (re.snapPath) verdictSnapPath = re.snapPath;
          }
          if (!verdict || verdict.empty === null) {
            verdict = await ve.compareWithBaseline(printerName, snap.path);
            // v158b P2-2：像素 fallback 判空补 cautious 防线——compareWithBaseline 无
            // cautious 字段，灰区回退后「判空但像素大变」恒走单帧直摘，v134 二连防线
            // 在 fallback 路径失效；对齐 V2 主判据口径（>15% 且无结构信号=谨慎）
            if (verdict.empty === true && verdict.diffPct > 15) verdict.cautious = true;
          }
          pending.diffPct = (verdict.features && verdict.features.pixelDiff) ?? verdict.diffPct;
          pending.note = verdict.note;
          if (verdict.empty === true && verdict.cautious) {
            // 判空但像素大变（板位漂移/盲区异物）：不直摘——进待核由自动轮询二连确认
            console.warn(`[分发] 确认即判 cautious：${recordId}（${verdict.note}）——进视觉待核二连确认`);
          } else if (verdict.empty === true) {
            // 或门视觉分支：确认即判板空 → 即时放行（程序自主，不等轮询）
            release(`视觉判板空 ${verdict.note.replace(/^板空（|）$/g, '')}`);
            // v158b P1-3：自校准用判定同源帧（复审成功=复审帧；否则首拍帧）
            try { ve.saveBaseline(printerName, fs.readFileSync(verdictSnapPath)); } catch { /* 自校准失败不阻塞 */ }
            plaza.append({ event: '视觉取件确认', title: `${printerName} 确认取件时板面判定干净（特征差分）——队列自动继续` });
            return { held: true, printerId, queueResumed: true, visualPending: false };
          }
          pending.occupied = verdict.empty === false; // false=有件；null=灰区不提醒只待核
          console.warn(`[分发] 确认时板面未空：${recordId}（${verdict.note}）——闸保持进视觉待核`);
        } catch (err) {
          console.warn(`[分发] 确认即判 diff 异常：${err.message}——转视觉待核`);
        }
      } else {
        console.warn(`[分发] ${printerName} 无空板基准照——确认转视觉待核（fail-closed）`);
      }
    } else {
      console.warn(`[分发] 确认拍照失败：${snap.error}——闸保持转视觉待核（fail-closed）`);
    }
    // 待核兜底（有件/灰区/拍照失败/无基准照）：闸保持，reviewer 审批台裁决
    if (pending.occupied) {
      // 「确认了但没取」第一现场（H2D 11-22 实案）：即时 DM 申请人
      storeSafe(() => require('./reservation').notifyApplicantDm(recordId,
        `📦 取件核对未通过：${printerName} 板面经摄像头判定**还有件未取**——请取件后重新点确认（reviewer 也会在审批台复核）。`), 'visual-confirm');
      // v134（曼波令「点了取件但事实上没取，警告的是取件人不是打印人」）：警告确认人
      // ——确认动作是他点的，要么没看板要么顺手乱点；单据回执人如实记录
      const rec = reservationStore.get(recordId);
      const ackUserId = rec && rec.receipt && rec.receipt.byId;
      if (ackUserId) {
        notifyUserDm(ackUserId,
          `⚠️ 取件确认警告：你在 ${printerName} 上点了「确认取件」（单 ${recordId}），但摄像头判定板面**还有件未取走**——请确认你是否真的取到了自己的件；如未取，请到机器旁取件后重新确认。误点确认会让后面排队的人误以为可以开打。`, 'visual-ack-warn');
        console.warn(`[分发] 取件人警告 DM：${recordId} 确认人 userId=${ackUserId}（板面有件）`);
      }
    }
    this.visualPending.set(recordId, pending);
    this.persistState();
    return {
      held: true,
      printerId,
      visualPending: true,
      baseSnap: pending.baseSnap,
      confirmSnap: pending.confirmSnap,
      diffPct: pending.diffPct ?? null,
      queueResumed: false,
    };
  }



  /**
   * 与门开判定（v128）：auto-pickup 闸且 visualClear AND manualRelease 双满足。
   * manual-* 人工置闸永不由视觉自动放行（运维意图）。
   */
  _autoGateOpen(printerId) {
    const gate = this.releaseGate.get(Number(printerId));
    return Boolean(gate && gate.type === 'auto-pickup' && gate.visualClear && gate.manualRelease);
  }

  /** 空板基准照存在性（自动判定前置条件） */
  _hasBaseline(printerName) {
    try { return require('./visualEvidence').hasBaseline(printerName); } catch { return false; }
  }

  /**
   * 与门开闸判定（v128）：visualClear AND manualRelease 双满足 → 摘闸放行 + 基准照自校准。
   */
  async _maybeOpenGate(printerId, gate) {
    if (!(gate.visualClear && gate.manualRelease)) return false;
    const printer = printerManager.getPrinterState(printerId) || { name: `printer=${printerId}` };
    this.receiptHold.delete(printerId);
    this.receiptHoldAt.delete(printerId);
    this.releaseGate.delete(printerId);
    this.externalBusy.delete(printerId); // v131b：闸摘=外部占用周期结束，failed-stuck 残留同步洗
    this.persistState();
    this.trigger('receipt-ack');
    console.log(`[分发] ✅ 与门开闸：${printer.name}（视觉板空 ${gate.visualDiffPct ?? '?'}% + 人工放行 ${gate.manualBy || ''}）——队列继续`);
    plaza.append({ event: '取件放行', title: `${printer.name} 视觉确认板空+人工放行——队列自动继续` });
    return true;
  }

  /**
   * 视觉判定（v126 双开关的第二道开关）：reviewer 看两图对比后裁决。
   *   taken   = 板已空 → 真摘闸+队列继续
   *   onboard = 件还在 → 飞书私信提醒申请人+闸保持（30 分钟可再核）
   */
  async resolveVisual(recordId, verdict, judgedBy) {
    const pending = this.visualPending.get(recordId);
    if (!pending) throw new Error(`无待视觉核对的取件记录: ${recordId}`);
    this.visualPending.delete(recordId);
    if (verdict === 'taken') {
      this.receiptHold.delete(pending.printerId);
      this.receiptHoldAt.delete(pending.printerId);
      this.releaseGate.delete(pending.printerId); // v130 补：脏闸残留会误导 visualWatch/_autoGateOpen
      this.externalBusy.delete(pending.printerId); // v131b：闸摘=外部占用周期结束，failed-stuck 残留同步洗
      this._externalWatchState.delete(pending.printerId); // v145（审查 P1）：轮询状态跨闸残留清
      this._clearPickupCodesFor(recordId); // v145（审查 P2）：迟到回码不消费
      this.persistState();
      this.trigger('receipt-ack');
      console.log(`[分发] 视觉判定已取：${recordId}（判定人 ${judgedBy || '?'}）——闸清，队列继续`);
      storeSafe(() => reservationStore.appendHistory(recordId,
        `视觉核对判定已取走（判定人：${judgedBy || '?'}）——队列放行`), 'visual-history');
      return { verdict, released: true };
    }
    // onboard：闸保持 + DM 申请人（「取件后若还是未取发私信提醒」曼波令原文）
    console.warn(`[分发] 视觉判定未取：${recordId}——飞书私信提醒申请人，闸保持`);
    // v130 对冲（核查工位抓出）：确认时已先落「取件回执」轨迹——onboard 判定必须
    // 追加对冲条目，防单据轨迹读起来像「已确认取走」
    storeSafe(() => reservationStore.appendHistory(recordId,
      `视觉核对判定**未取走**（判定人：${judgedBy || '?'}）——取件回执暂缓生效，闸保持`), 'visual-history');
    pending.remindedAt = Date.now();
    this.visualPending.set(recordId, pending);
    storeSafe(() => require('./reservation').notifyApplicantDm(recordId,
      `📦 取件提醒：${pending.printerName} 上的打印件（${recordId}）经视觉核对**还在板上未取走**——请尽快取件，否则后续打印可能撞板。取走后请在预约页重新点确认。`), 'visual-onboard');
    return { verdict: 'onboard', held: true };
  }

  /**
   * 视觉轮询（v128 核心闭环，曼波令「每15分钟读一次画面，画面空了自动满足视觉条件」）：
   * 对每个 auto-pickup 持闸机拍板面 → 与空板基准 diff → 更新 releaseGate.visualClear →
   * 与门（visualClear AND manualRelease）双满足时自动摘闸开打。样本落 diffLog（机型
   * 板面识别训练数据积累）。快照失败连续 ≥3 次 fail-open（摄像头坏不堵死队列）。
   */
  // v138：v128 visualWatch 方法体退役摘除——releaseGate 从未有写入点（两代核查实锤），
  // 本方法从未运转过；其语义（板空→DM 申请人「等待人工放行」）与 v134「程序自主放行」
  // 相悖（板空=静默自动放行，不打扰任何人），残骸清理。视觉轮询职责由
  // sweepExternalVisualWatch（v138 全量：external+R 系闸）与 sweepVisualPending 承载。

  /** 视觉样本落盘（机型板面识别训练数据，JSONL per printer） */
  _logVisualSample(printerName, model, verdict) {
    try {
      const dir = process.env.VISUAL_SAMPLES_DIR || path.join(process.env.PRINTER_SNAPSHOTS_DIR || 'C:/home/qianli/bambu-data/snapshots', '_samples');
      fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(path.join(dir, `${printerName}.jsonl`), JSON.stringify({
        ts: new Date().toISOString(), model: model || null,
        diffPct: verdict.diffPct, brightnessShift: verdict.brightnessShift,
        label: verdict.empty === true ? 'empty' : verdict.empty === false ? 'occupied' : 'uncertain',
      }) + '\n');
    } catch { /* 样本积累失败不阻塞主流程 */ }
  }

  /**
   * 视觉待核巡检（v126）：30 分钟未判定 → 再 DM 申请人一次（最多 3 次，之后人工介入）。
   * 与 sweepStorageHold 同节奏（10 分钟周期）。
   */
  sweepVisualPending(now = Date.now()) {
    if (!this.visualPending.size) return;
    for (const [recordId, p] of [...this.visualPending.entries()]) {
      // v145（审查 P1②）：归属复核——闸已被替换（holdQueue 换闸/他人单据）或换成 manual-
      // 运维闸时，本 pending 的自动放行**不得触碰当前闸**（越权摘 manual- 闸=运维压闸被
      // 静默推翻）。pending 已无意义，清掉跳过
      const curHold = this.receiptHold.get(Number(p.printerId));
      if (curHold !== recordId) {
        console.warn(`[分发] 视觉待核归属失效：${recordId}（机闸现为 ${curHold || '无'}）——待核态清除，不再自动放行`);
        this.visualPending.delete(recordId);
        continue;
      }
      if (String(curHold).startsWith('manual-')) {
        this.visualPending.delete(recordId);
        continue;
      }
      const age = now - p.at;
      const remindCount = p.remindCount || 0;
      // v127 自动重拍重判（曼波令自动化链路）：30 分钟重拍板面 → 重新判定 →
      // 判「板空」则自动摘闸放行；仍「有件」才 DM 提醒。
      // v134（曼波令「程序自动识别并通知放行」「视觉主动放行是主力」）：①重判**不限次**
      // ——DM 提醒保留 3 次上限（remindCount 满后不再发私信但继续重拍，板空即放行）；
      // ②确认后 **2 分钟即首拍**（30 分钟太钝——确认动作本身就该立刻被程序复核）
      // v158b 拆键修复：v158 把「重判节奏」与「DM 节流」合并在 lastRemindAt 一个键上，
      // 自动放行主力被 1h 通知节流拖慢（曼波令「通知降为 1h」只管通知，不管放行）——
      // 拆回两键：重判保持 30min（lastRecheckAt），DM 单独走 PICKUP_REMIND_MS（lastRemindAt）。
      // remindCount 只在真发 DM 的轮次自增（原实现灰区/失败轮也占 DM 名额，3 次烧完只剩无声重拍）。
      const dmCapped = remindCount >= 3;
      const RECHECK_MS = 30 * 60 * 1000; // v127 重判节奏：自动放行主力，不随通知节流拖慢
      const recheckDue = now - (p.lastRecheckAt || 0) > RECHECK_MS;
      const dmDue = now - (p.lastRemindAt || 0) > Number(process.env.PICKUP_REMIND_MS || 60 * 60 * 1000); // v158：DM 提醒 1h 节流
      const willDm = dmDue && !dmCapped;
      if (age > 2 * 60 * 1000 && (recheckDue || willDm)) {
        if (willDm) { p.remindCount = remindCount + 1; p.lastRemindAt = now; }
        p.lastRecheckAt = now;
        // v155g：复查拍照统一走 _snapWithLight（带灯+1.5s 曝光稳定+黑帧护栏）——此前裸调
        // snapshot：取件人关门后腔灯灭，暗帧对亮基准差分误判「有件」（R20261129-003 实案：
        // kumiko 14:29 真实取件，14:38 暗帧复查误报「还在板上」连发提醒）。与验收/基准/取图
        // 同一协议，所有板面结论同光源同曝光态。
        this._snapBestView(p.printerId, p.printerName, `recheck-${recordId}`).then(async (r) => { // v156：复查同走最完全值协议
          if (!r.ok) { console.warn(`[分发] 视觉重拍失败: ${r.error}`); return; }
          const ve = require('./visualEvidence');
          let verdict = null;
          try { verdict = await ve.compareWithBaseline(p.printerName, r.path); } catch (err) { console.warn('[分发] 视觉重判失败:', err.message); return; }
          // v134：R 系闸重判接多特征差分（compareWithBaseline 只看像素 diff——板位漂移
          // 会误判有件把自动放行锁死；analyzeBedPlate 差分才是主判据，像素仅旁证）
          if (p.printerName && ve.hasBaseline(p.printerName)) {
            try {
              const v2 = await ve.analyzeBedPlate(p.printerName, r.path);
              if (v2.empty !== null) verdict = { ...v2, diffPct: (v2.features && v2.features.pixelDiff) ?? verdict.diffPct };
            } catch { /* 差分失败退回像素判定 */ }
          }
          if (verdict.empty === true && verdict.cautious) {
            // cautious（判空但像素大变）：v134 二连确认。v155h 补出口——原实现永远「保留
            // 待核」无限等（R20261129-003 实案：取件人关门后门位与基准帧不同 → 像素差恒
            // 56% → 每轮 cautious → 闸死锁）。连续 ≥2 轮 cautious 且差分主判据一致判空
            // → 场景合法变化（门位/光照），信任多特征判定：摘闸 + 基准自校准吸收新场景。
            // 单轮 cautious 仍保留待核（保留 v134 对「板位漂移误判空」的防线）。
            p.cautiousStreak = (p.cautiousStreak || 0) + 1;
            if (p.cautiousStreak >= 2) {
              if (this.receiptHold.get(Number(p.printerId)) !== recordId) {
                console.warn(`[分发] 视觉重判回调时闸已非本单（${recordId}）——放弃自动放行`);
                return;
              }
              this.receiptHold.delete(p.printerId);
              this.receiptHoldAt.delete(p.printerId);
              this.releaseGate.delete(p.printerId);
              this.externalBusy.delete(p.printerId);
              this.visualPending.delete(recordId);
              this._clearPickupCodesFor(recordId); // v163 轮3（C 线 C5）：四路径防线补齐
              this.persistState();
              this.trigger('receipt-ack');
              // v158b P2-1：cautious 帧不做基准自校准——cautious 入选条件=像素大变
              // （板位漂移/门位/光照噪声帧），拿噪声帧当基准=错误基态被永久锚定，后续
              // 「带小件板」连环判空误放行。摘闸放行是 v155h 裁决接受的风险，校准等
              // 下一轮正常板空确认（saveBaseline 自然吸收）
              console.log(`[分发] ✅ 视觉重判 cautious 二连判空：${recordId}（${verdict.diffPct}%，连续 ${p.cautiousStreak} 轮）——场景合法变化，摘闸（基准不自校准，等下轮正常确认）`);
              plaza.append({ event: '视觉取件确认', title: `${p.printerName} 连续二轮判空（像素漂移=场景变化）——滞留单自动放行` });
              storeSafe(() => reservationStore.appendHistory(recordId,
                `视觉复查连续二轮判空（像素 ${verdict.diffPct}%，场景合法变化）——取件闸自动放行`), 'visual-cautious-history');
              return;
            }
            console.warn(`[分发] 视觉重判 cautious：${recordId}（${verdict.note}）——保留待核，下轮重验（cautious 第 ${p.cautiousStreak} 轮）`);
            return;
          }
          if (verdict.empty === true) {
            // v145（审查 P1②）：异步回调二次复核——快照到回调执行之间闸可能已被替换
            if (this.receiptHold.get(Number(p.printerId)) !== recordId) {
              console.warn(`[分发] 视觉重判回调时闸已非本单（${recordId}）——放弃自动放行`);
              return;
            }
            // 板空：自动摘闸放行 + 基准照自校准
            this.receiptHold.delete(p.printerId);
            this.receiptHoldAt.delete(p.printerId);
            this.releaseGate.delete(p.printerId); // v130 补：同 resolveVisual，三 Map 同步清
            this.externalBusy.delete(p.printerId); // v131b：闸摘=外部占用周期结束，failed-stuck 残留同步洗
            this.visualPending.delete(recordId);
            this._clearPickupCodesFor(recordId); // v163 轮3（C 线 C5）：四路径防线补齐
            this.persistState();
            this.trigger('receipt-ack');
            try { ve.saveBaseline(p.printerName, fs.readFileSync(r.path)); } catch { /* 自校准失败不阻塞 */ }
            console.log(`[分发] ✅ 视觉重判板空：${recordId}（${verdict.diffPct}%）——自动摘闸放行，基准照已更新`);
            plaza.append({ event: '视觉取件确认', title: `${p.printerName} 板面已确认取走——滞留单自动放行` });
            storeSafe(() => reservationStore.appendHistory(recordId,
              `视觉复查判定板面已清（${verdict.diffPct}%）——取件闸自动放行，队列继续`), 'visual-recheck-history'); // v149：plaza off 时单据留痕
          } else if (verdict.empty === false) {
            console.warn(`[分发] 视觉重判仍有件：${recordId}（${verdict.diffPct}%）${dmCapped ? '（DM 已达上限，继续重判盯梢）' : `——DM 提醒申请人（第 ${p.remindCount} 次）`}`);
            // v158b P2-4：自动重判「有件」补对冲轨迹——确认按钮/v158 快捷指令都是先落回执
            // 再判定，单据轨迹停在「已确认取件」而闸实际保持，审计面读起来像已取走；
            // 对齐 resolveVisual 人工裁决路径的 v130 对冲口径
            storeSafe(() => reservationStore.appendHistory(recordId,
              `视觉复查判定**未取走**（像素 ${verdict.diffPct}%）——取件回执暂缓生效，闸保持待复核`), 'visual-recheck-history');
            if (!dmCapped) {
              storeSafe(() => require('./reservation').notifyApplicantDm(recordId,
                `📦 取件提醒：${p.printerName} 上的打印件（${recordId}）经摄像头复查**还在板上**（已提醒 ${p.remindCount}/3 次）——请尽快取件，板上件会影响后续打印。`), 'visual-auto');
            }
            // v134（曼波令）：复查仍有件=确认人当初点的确认与事实不符——再次警告确认人
            const recAck = reservationStore.get(recordId);
            const ackId = recAck && recAck.receipt && recAck.receipt.byId;
            if (ackId && p.remindCount === 1) { // 第 1 次复查警告一次即可（后续提醒走申请人）
              notifyUserDm(ackId,
                `⚠️ 取件确认警告：你确认过的 ${p.printerName} 单 ${recordId}，摄像头复查**板上还有件**——请回机器旁核实（若件不是你的/已取走请忽略本提醒，reviewer 会人工复核）。`, 'visual-ack-warn');
            }
          } else {
            console.warn(`[分发] 视觉重判灰区：${recordId}（${verdict.note}）——保持人工判定`);
          }
        }).catch((err) => console.error('[分发] 视觉重判异常:', err.message));
      }
    }
  }

  /** 运维置闸（2026-10-28 曼波「板上有件先停机」）：人工把某机按入「等待取件」态——
   *  板上有未取件/需清板时防队列下一件顶上。与 completeTask 自动置闸同通道。
   *  v88 审查修复（P2）：printerId 统一 Number——JSON body 传字符串键会让
   *  matchPrinter 的 receiptHold.has(数值 id) 查不到，人工置闸对匹配层不可见。 */
  holdQueue(printerId, recordId) {
    const pid = Number(printerId);
    // v145（审查 P1①）：换闸联动清旧 rid 关联——被替换的闸若挂着 visualPending（确认判
    // 有件的待核态），消费侧 resolveVisual/sweepVisualPending 按 pending.printerId 无条件
    // 删「当前闸」，会把新挂的闸（含 manual- 运维闸）误摘掉。旧关联先清，新闸干净落地
    const prevRid = this.receiptHold.get(pid);
    if (prevRid && prevRid !== recordId) {
      this.visualPending.delete(prevRid);
      this._externalWatchState.delete(pid);
    }
    this.receiptHold.set(pid, recordId || ('manual-' + Date.now().toString(36)));
    // 人工置闸不记 TTL 计时（运维主动意图不被自动放行清掉，见 sweepReceiptHoldTtl）
    this.receiptHoldAt.delete(pid);
    this.persistState();
    console.log(`[分发] 人工置闸：printer=${pid}（${this.receiptHold.get(pid)}）——队列对该机暂停`);
    return { held: true, printerId: pid, recordId: this.receiptHold.get(pid) };
  }

  /**
   * v145（审查 P2）：摘闸时同步清该单取件码——闸已被 watch/TTL/确认等非取件码通道
   * 放行后，迟到回码不再消费（否则会对已开打新任务的机器发 cleanPrintError 清屏指令）
   */
  _clearPickupCodesFor(recordId) {
    for (const [c, v] of this.pickupCodes) {
      if (v.recordId === recordId) this.pickupCodes.delete(c);
    }
  }

  /** 清闸（运维口）：取件完成/清板完毕后放行该机队列 */
  releaseHold(printerId) {
    const pid = Number(printerId);
    const rid = this.receiptHold.get(pid);
    if (!rid) return { held: false };
    this._externalWatchState.delete(pid); // v145（审查 P1）：摘闸统一清视觉轮询状态——streak/liftTotal 跨闸残留会击穿「两连板空才放行」防线
    this.receiptHold.delete(pid);
    this.receiptHoldAt.delete(pid); // v99：TTL 计时源同步清
    this.releaseGate.delete(pid); // v130：三 Map 同步清（卫生修复）
    this.externalBusy.delete(pid); // v131b：闸摘=外部占用周期结束，failed-stuck 残留同步洗
    this._externalWatchState.delete(pid); // v145（审查 P1）：轮询状态跨闸残留清
    this.visualPending.delete(rid); // v130：运维清闸后待核态同步清
    this._clearPickupCodesFor(rid); // v145（审查 P2）：迟到回码不消费
    // v151（曼波问「为什么还能看到上一单待取件回执」）：视觉验收/确认/TTL 闸摘时若单据
    // 已完成且无人落回执——补落系统回执（板空=件已取走的事实被程序确认了），否则首页
    // 「需要你行动」区永远挂着「待取件回执」假待办
    if (!String(rid).startsWith('external-')) {
      storeSafe(() => {
        const rec = reservationStore.get(rid);
        if (rec && rec.status === '已完成' && !rec.receipt) {
          reservationStore.acknowledgeReceipt(rid, { displayName: '视觉验收（板空自动放行）', id: 'system-visual' });
          console.log(`[分发] 闸摘补落系统回执：${rid}（板空确认件已取走）`);
        }
      }, 'visual-receipt');
    }
    this.persistState();
    this.trigger('receipt-ack');
    console.log(`[分发] 人工清闸：printer=${pid}（原 ${rid}）——队列恢复`);
    return { held: true, printerId: pid, recordId: rid };
  }

  /**
   * external 闸视觉放行（v132 包 A，2026-11-23 实案：H2D/X1C 机端直打件收尾置 external- 闸，
   * 但闸无对应预约单——页面「确认取件」要单据终态走不通，队列卡死等人工 SSH 清闸）。
   * 流程：拍当前板面 → 多特征拟合判定（analyzeBedPlate）→
   *   板空 → releaseHold 放行 + plaza 播报（无单据，不落回执轨迹）；
   *   有件 → 闸保持 + 返回判定详情（提示先取件）；
   *   灰区/拍照失败 → 闸保持转人工（fail-closed）。
   */
  async releaseExternalVisual(printerId, judgedBy) {
    const pid = Number(printerId);
    const rid = this.receiptHold.get(pid);
    if (!rid) return { held: false, error: '该机无取件闸' };
    if (!String(rid).startsWith('external-')) {
      return { held: true, error: '该闸非机端直打闸（有对应预约单，请走单据确认取件流程）', recordId: rid };
    }
    const fleetState = printerManager.getApiStates().find((p) => String(p.id) === String(pid)) || {};
    const printerName = fleetState.name || `printer=${pid}`;
    let snap = null;
    try {
      snap = await this._snapBestView(pid, printerName, 'external-release'); // v156：判定取图走最完全值协议（lowBed 抬 Z）
    } catch (err) { snap = { ok: false, error: err.message }; }
    if (!snap.ok) {
      console.warn(`[分发] external 闸视觉放行拍照失败：${printerName} ${snap.error}——闸保持转人工`);
      return { held: true, printerId: pid, recordId: rid, judged: false, error: `拍照失败：${snap.error}——闸保持，请人工到现场确认后走运维清闸` };
    }
    let verdict = null;
    try {
      verdict = await require('./visualEvidence').analyzeBedPlate(printerName, snap.path);
      if (verdict && verdict.lowBed) {
        // v137：低位板 Z 抬升复审
        const re = await this._recheckWithLift(printerName, pid, 'release');
        if (re.verdict) verdict = re.verdict;
      }
    } catch (err) {
      console.warn(`[分发] external 闸视觉判定异常：${err.message}——闸保持转人工`);
      return { held: true, printerId: pid, recordId: rid, judged: false, error: `判定异常：${err.message}——闸保持转人工` };
    }
    if (verdict.empty === true) {
      const out = this.releaseHold(pid);
      console.log(`[分发] ✅ external 闸视觉放行：${printerName}（${verdict.note}；判定发起人 ${judgedBy || '?'}）——队列恢复`);
      plaza.append({ event: '机端直打闸放行', title: `${printerName} 板面判定干净（多特征拟合）——机端直打闸自动放行，队列恢复` });
      return { held: false, printerId: pid, released: true, judged: true, verdict, snapshot: snap.path };
    }
    if (verdict.empty === false) {
      console.log(`[分发] external 闸视觉判定板上有件：${printerName}（${verdict.note}）——闸保持`);
      return { held: true, printerId: pid, recordId: rid, judged: true, verdict, snapshot: snap.path, error: '板面有件——请先取件再放行' };
    }
    console.log(`[分发] external 闸视觉判定灰区：${printerName}（${verdict.note}）——闸保持转人工`);
    return { held: true, printerId: pid, recordId: rid, judged: true, verdict, snapshot: snap.path, error: '判定灰区——请人工到现场确认后走运维清闸' };
  }

  /**
   * 取件闸自动视觉轮询（v133 external / v138 全量，曼波令「程序自动识别并通知放行」）：
   * 每 5 分钟对**所有**取件闸（external- 机端直打闸 + R 系单据闸）自动拍板面差分判定——
   *   连续 2 次板空（间隔 5 分钟，防单帧噪声）→ 自动 releaseHold 放行 + plaza 播报；
   *   判有件 → streak 清零 + 提醒取件（R 系闸 DM 申请人+警告确认人，2 小时节流）；
   *   灰区/拍照失败 → streak 保持（不放行不提醒，下轮再试）。
   * v138（P1S 006 实测缺口）：此前只盯 external- 闸——件被取走但没人点确认的 R 系闸
   * 无任何程序通道，只能干等 24h TTL。现全量接管（人工📸按钮/取件码回码/确认按钮
   * 仍是先到先得的并行通道，互不冲突）。
   */
  /** v148：查该机当前闸对应的上一单记录（R 系闸可查；external-/manual- 闸无单据返 null） */
  _acceptancePrevRecord(printerId) {
    const rid = this.receiptHold.get(Number(printerId));
    if (!rid || String(rid).startsWith('external-') || String(rid).startsWith('manual-')) return null;
    try { return reservationStore.get(rid) || null; } catch { return null; }
  }

  /**
   * v146 发单触发验收（曼波裁决「下一个人发单时才触发——机器不知道我什么时候取件」）：
   * 新单被闸挡住排队时触发一次视觉验收——
   *   板空 → releaseHold 放行 + plaza（该单随即开打）；
   *   有件 → 闸保持 + DM 申请人/警告确认人（节流）；
   *   灰区/低位板不可判 → 闸保持（梯度抬 Z 复审先行），下个发单再试。
   * 按 recordId 去重（同单多轮匹配只触发一次）；打印工作态跳过（v140 状态门）。
   * 主动轮询已退役——验收的持续兜底：确认按钮/取件码/TTL。
   */
  async _acceptanceOnDispatch(printerId, recordId) {
    const pid = Number(printerId);
    const st = this._externalWatchState.get(pid) || {};
    if (st.running || st.lastAcceptFor === recordId) return;
    st.running = true;
    st.lastAcceptFor = recordId;
    this._externalWatchState.set(pid, st);
    // v158b P1（审查②）：捕获本单闸键——await 拍照窗口（可达 10-15s）内闸可能被
    // holdQueue 换成 manual- 运维闸，摘闸前必须复核归属（越权摘 manual- 闸=运维压闸
    // 被静默推翻；对齐 v145 sweepVisualPending 防线语义）
    const rid0 = this.receiptHold.get(pid);
    try {
      const fleetState = printerManager.getApiStates().find((p) => String(p.id) === String(pid)) || {};
      const printerName = fleetState.name || `printer=${pid}`;
      const workStates = ['打印中', '准备中', '切片中', '暂停'];
      if (workStates.includes(String(fleetState.status || ''))) return; // v140 状态门
      if (!String(this.receiptHold.get(pid) || '').startsWith('external-')) {
        // R 系闸：单据闸的取件验收仅在有有效空板基准时做（差分可靠），否则交人工/TTL
        // v163 轮3（A 线 P1-1）：无基准 return 前落真实轨迹——此前轨迹 1 承诺「摄像头
        // 确认中无需人工」然后验收空转，用户干等 24h TTL（空承诺实锤）。真实出口说清。
        if (!require('./visualEvidence').hasBaseline(printerName)) {
          try {
            if (reservationStore.get(recordId)) {
              storeSafe(() => reservationStore.appendHistory(recordId,
                `⏸ ${printerName} 未配置视觉基准，自动验收暂不可用——上一单申请人点「确认取件」可立即放行，或 24h 后自动放行（如急请联系管理员采集空板基准）`), 'no-baseline-hold');
            }
          } catch { /* external 单跳过 */ }
          console.warn(`[视觉验收] ${printerName} 无空板基准——R 系闸验收跳过（交人工/TTL）`);
          return;
        }
      }
      console.log(`[视觉验收] ${printerName} 发单触发板面验收（单 ${recordId}）…`);
      // v162（曼波令「加一个状态量叫视觉模块工作中」）：验收启动即把「工作中」写进
      // 排队单据轨迹——用户页面可见为什么在等（不是卡死，是摄像头正在确认板面）。
      // v163 轮3（C 线 C7）：轨迹节流——lastAcceptFor 被 v160f/A 线重置后每轮 queue-sweep
      // （60s）都重新触发验收+重新落轨迹，3-4h 即可把关键历史顶出 HISTORY_CAP=200。
      // 末条已是视觉工作中文案则不重复追加（持闸等待场景 10min 一条已足够可见性）
      try {
        const rec0 = reservationStore.get(recordId);
        if (rec0) {
          const lastNote0 = Array.isArray(rec0.history) && rec0.history.length ? String(rec0.history[rec0.history.length - 1].note || '') : '';
          if (!lastNote0.includes('视觉模块工作中')) {
            storeSafe(() => reservationStore.appendHistory(recordId,
              `👁 视觉模块工作中：摄像头正在确认 ${printerName} 板面是否清空（放行排队任务）——确认通过后自动开打，无需人工`), 'visual-working');
          }
        }
      } catch { /* 单不在本地 store（external/镜像）——跳过轨迹，验收照常 */ }
      let snap = null;
      try {
        snap = await this._snapBestView(pid, printerName, 'accept'); // v156：验收取图走最完全值协议（lowBed 抬 Z）——此前只接了基准端点，验收/复查漏配（曼波「拍不全板子自动升板没工作」实案）
      } catch (err) { snap = { ok: false, error: err.message }; }
      if (!snap.ok) { console.warn(`[视觉验收] ${printerName} 拍照失败：${snap.error}`); return; }
      const ve = require('./visualEvidence');
      let verdict = null;
      try { verdict = await ve.analyzeBedPlate(printerName, snap.path); } catch { verdict = null; }
      if (verdict && verdict.lowBed) {
        const re = await this._recheckWithLift(printerName, pid, 'accept', verdict, false);
        if (re.verdict) verdict = re.verdict;
      }
      const noBase = !ve.hasBaseline(printerName);
      if (verdict && verdict.empty === false && noBase) {
        // 无基准判「有件」不可信（几何对内壁画像误报）——梯度抬 Z 复审后再下结论
        const re = await this._recheckWithLift(printerName, pid, 'accept', verdict, true);
        if (re.verdict) verdict = re.verdict;
      }
      if (!verdict) { console.warn('[视觉验收] 判定失败——闸保持'); return; }
      // v160f（C5P/H2D 双机卡死实案）：判空+cautious（v160c blockWarn 扩面后常态出现）
      // 不再一脚踢进灰区分支等「下个发单」——lastAcceptFor 永久去重让它变成永久死锁
      // （同单不再触发 → 闸挂到 24h TTL）。修复=cautious 判空按「灰区第 0 轮」计数，
      // 走 grayStreak 多帧稳定确认链——连续 2 轮稳定即放行，不靠「下个发单」重触发。
      // C 线审查 R6（验收永久去重）就此根治：只有 empty===true 才计入 lastAcceptFor 去重
      // 之前已经被记录的，cautious 轮重置 lastAcceptFor 让下轮同单可再试。
      if (verdict.empty === true && verdict.cautious) {
        st.lastAcceptFor = null; // v160f：cautious 判空不算「已验收」——允许同单重试
        st.grayStreak = (st.grayStreak || 0) + 1;
        const dEdgeC = verdict.features ? verdict.features.dEdge : null;
        // v160f.1：判据与模块判空语义对齐——occupiedHit 只测正向（件只加边缘），
        // 负向 edge 是光照软化（C5P 三轮 -3.1~-3.3 实案），不是「有件」信号。
        // 空=emptyOk 已过（dEdge ≤ empEdge 上界），只要不越 occupied 线即为稳定空侧。
        const stableEmptyC = dEdgeC != null && dEdgeC < 5;
        if (st.grayStreak >= 2 && stableEmptyC) {
          if (this.receiptHold.get(pid) !== rid0) {
            console.warn(`[视觉验收] ${printerName} cautious 连判达标但闸已非本单——放弃自动放行`);
            return;
          }
          const out = this.releaseHold(pid);
          this._externalWatchState.delete(pid);
          plaza.append({ event: 'cautious 稳定放行', title: `${printerName} 连续 ${st.grayStreak} 轮判空+cautious（edge 稳定在空板侧）——判定已取走，闸自动放行` });
          console.log(`[分发] ✅ cautious 连判放行：${printerName}——${out.recordId} 闸摘（cautious ${st.grayStreak} 轮 edge 稳定），队列继续`);
        } else {
          console.log(`[视觉验收] ${printerName} 判空+cautious（${verdict.note}）——闸保持，下轮 queue-sweep 再验（cautious 第 ${st.grayStreak} 轮）`);
          // v162：连判轮次进单据轨迹——用户能看到视觉模块在推进（第 N/2 轮），不是卡死
          // v163 轮3（C 线 C7）：轮次轨迹只在 N 变化时落（1/2 与 2/2 两足条）——轮次
          // 不涨时（grayStreak 卡 1）不重复刷 HISTORY_CAP
          if (!st._lastRoundNoted || st._lastRoundNoted !== st.grayStreak) {
            st._lastRoundNoted = st.grayStreak;
            try {
              if (reservationStore.get(recordId)) {
                storeSafe(() => reservationStore.appendHistory(recordId,
                  `👁 视觉模块工作中：${printerName} 板面初判为空，进行二连确认（第 ${st.grayStreak}/2 轮，约 1 分钟/轮）——通过后自动开打`), 'visual-working');
              }
            } catch { /* external 单跳过 */ }
          }
        }
        return;
      }
      if (verdict.empty === true && !verdict.cautious) {
        // v158b：摘闸前归属复核——闸已被换（manual- 运维闸/他单）则放弃自动放行
        if (this.receiptHold.get(pid) !== rid0) {
          console.warn(`[视觉验收] ${printerName} 板空但闸已非本单（${this.receiptHold.get(pid) || '无'}）——运维意图优先，放弃自动放行`);
          return;
        }
        const out = this.releaseHold(pid);
        this._externalWatchState.delete(pid);
        plaza.append({ event: '发单触发验收放行', title: `${printerName} 板面判定干净（${verdict.note}）——取件闸自动放行，新单立即开打` });
        console.log(`[分发] ✅ 发单触发验收放行：${printerName}——${out.recordId} 闸摘，队列继续`);
      } else if (verdict.empty === false) {
        // v163 轮3（C 线 C8）：有件分支清零 grayStreak——「连续 2 轮稳定」的声明语义
        // 要求三处分支口径对齐（空累加/有件清零/灰区按 note 判定），原实现有件不清
        // =「累计 2 轮」而非「连续 2 轮」
        st.grayStreak = 0;
        // v148（审查 P2 修正）：板上的件是**上一单**的——提醒发给上一单确认人（可查），
        // 不发给新单申请人（他不该被要求去取别人的件）
        const prevRec = this._acceptancePrevRecord(pid);
        plaza.append({ event: '发单验收有件', title: `${printerName} 板面有件未取（可能是上一单 ${prevRec ? prevRec.id : '历史/直打件'} 的）——新单排队等板，请清板后重发` });
        console.log(`[视觉验收] ${printerName} 板面有件——闸保持`);
        if (prevRec && prevRec.receipt && prevRec.receipt.byId) {
          // v155j：确认人催取 DM 节流——兜底队列泵每分钟触发验收（v150 持闸候补），
          // 确认人没来取会每分钟被私信轰炸；30 分钟同机同人一条，与群播节流口径一致
          if (!this._acceptPrevDmThrottle) this._acceptPrevDmThrottle = new Map();
          const dmKey = `${pid}|${prevRec.receipt.byId}`;
          const dmNow = Date.now();
          const dmLast = this._acceptPrevDmThrottle.get(dmKey);
          if (!dmLast || dmNow - dmLast > Number(process.env.PICKUP_REMIND_MS || 60 * 60 * 1000)) { // v158：1h 节流对齐
            if (this._acceptPrevDmThrottle.size > 400) this._acceptPrevDmThrottle.clear();
            this._acceptPrevDmThrottle.set(dmKey, dmNow);
            notifyUserDm(prevRec.receipt.byId,
              `📦 取件提醒：你在 ${printerName} 确认过的件经摄像头判定**还在板上**——有新单排队等这块板，请尽快取件（取走后新单验收自动开打）。`, 'accept-prev-warn');
          }
        }
      } else {
        // v154（曼波令「视觉模型有问题，进一步迭代」——H2D 003 灰区连 4 轮实案）：
        // 灰区 = 特征在空板阈值边缘抖动（低位板反光/灯光微变）。**多帧稳定判空**：
        // 连续 ≥2 轮灰区且三项差分方向一致（都在空板侧小幅波动）→ 自动放行。
        // 真有件的特征会大幅越线（occupiedHit），不会连续停在阈值边缘。
        const dEdge = verdict.features ? verdict.features.dEdge : null;
        const dBright = verdict.features ? verdict.features.dBright : null;
        const dDark = verdict.features ? verdict.features.dDark : null;
        const stableEmpty = dEdge != null && Math.abs(dEdge) < 2.5
          && Math.abs(dBright) < 3 && Math.abs(dDark) < 3; // 三项都在空板侧小幅波动
        st.grayStreak = (verdict.note && verdict.note.includes('灰区')) ? (st.grayStreak || 0) + 1 : 0;
        if (st.grayStreak >= 2 && stableEmpty) {
          // v158b：灰区放行同款归属复核（await 窗口闸可能已被换）
          if (this.receiptHold.get(pid) !== rid0) {
            console.warn(`[视觉验收] ${printerName} 灰区连判达标但闸已非本单（${this.receiptHold.get(pid) || '无'}）——放弃自动放行`);
            return;
          }
          const out = this.releaseHold(pid);
          this._externalWatchState.delete(pid);
          plaza.append({ event: '灰区稳定放行', title: `${printerName} 连续 ${st.grayStreak} 轮灰区且特征稳定在空板侧（多帧一致）——判定已取走，闸自动放行` });
          console.log(`[分发] ✅ 灰区连判放行：${printerName}——${out.recordId} 闸摘（灰区 ${st.grayStreak} 轮特征稳定），队列继续`);
        } else {
          // v163 轮3（A 线 P1-2）：纯灰区对齐 v160f cautious 语义——重置 lastAcceptFor
          // 让下轮 queue-sweep（60s）可再触发第 2 轮连判。原实现只踢 cautious 分支，
          // 纯灰区（empty===null）不重置=同单第 2 轮永远不来（v160f 声称根治的 R6
          // 同款停摆，灰区漏网）。
          st.lastAcceptFor = null;
          console.log(`[视觉验收] ${printerName} 灰区（${verdict.note}）——闸保持，下轮 queue-sweep 再验${st.grayStreak >= 2 && !stableEmpty ? '（特征漂移超空板侧，不放行）' : `（灰区第 ${st.grayStreak} 轮）`}`);
        }
      }
    } finally {
      st.running = false;
      this._externalWatchState.set(pid, st);
    }
  }

  // v148：sweepExternalVisualWatch 已随 v146 发单触发制退役删除（零调用死代码）——
  // 取件盯梢职责由 _acceptanceOnDispatch（发单触发）+ sweepVisualPending（确认复核）+ TTL 承载；
  // R 系闸「无人发单+无待核」的板上有件场景兜底=24h TTL（曼波已裁决接受）

/**
 * v137 低位板 Z 抬升复审（曼波令「板子位置比较低会看不到板子整体——低位板给 Z 抬升指令
 * 后再次复审」）：analyzeBedPlate 返回 lowBed（板面 ROI 占比过小）→ 先给 Z+ 抬升指令
 * （拓竹系 moveAxis，等 2.5s 运动+连拍稳定）→ 重拍重判一次。返回 {verdict, lifted}：
 * lifted=false=非拓竹/抬升失败，verdict 为原图判定（调用方按原语义处理）。
 * 仅在「动机械」合法态（canJogMachine：IDLE/FINISH/FAILED）执行——打印中绝不抬 Z。
 */
  /**
   * v139 带灯快照（曼波令「识别流程必触发：开灯-拍照-关灯」）：
   * 开腔灯 → 等 1.5s 曝光稳定 → 拍照 → 关灯（finally，拍照抛错也关）。
   * 拓竹系才执行灯控（闪铸无灯控接口 fail-open 照拍）；开灯失败照拍不阻塞。
   * busy 标记期间 30min 巡检不碰该机灯（不打架核心）。
   */
  async _snapWithLight(printerId, printerName, tag) {
    const fleet = printerManager.getApiStates().find((p) => String(p.id) === String(printerId)) || {};
    const shoot = () => require('./cameraSnapshots').snapshot(
      { name: printerName, host: fleet.host, accessCode: fleet.accessCode, camera: fleet.camera, brand: fleet.brand },
      `${tag}-${Date.now().toString(36)}`,
      printerManager.getClient(printerId),
    );
    if (fleet.brand !== 'bambu') return shoot(); // 闪铸无灯控：现状直拍
    this._visualLightBusy.add(printerId);
    let lit = false;
    try {
      await printerManager.lightControlOnPrinter(printerId, true, 'chamber_light');
      lit = true;
      await new Promise((r) => setTimeout(r, 1500)); // 曝光稳定
    } catch (err) {
      console.warn(`[视觉] ${printerName} 开腔灯失败（照拍）：${err.message}`);
    }
    try {
      const snap = await shoot();
      // v155b/d 黑帧护栏（R20261129 实案两级演进）：开灯后画面亮度异常 → 补拍一次仍暗即拒判
      // 转人工，永不在黑帧上出有件/放行判定。
      // v155d 改**基准相对判据**：X1C 实锤命令 ACK+回执 on+灯条物理正常（曼波确认），但相机
      // 自动曝光补偿把画面恒压 ~63/255（亮机 H2D 同流程 107-127，双灯全开也只 +8）——绝对
      // 阈值 75 会永久误杀这类机型。改判「当前帧 vs 该机基准亮度」：比值 <0.55（或绝对 <30
      // 全黑）才算场景异常拒判；X1C 的暗-暗一致差分世界照常工作（基准 v155c 协议重采后同曝光态）。
      // v158b P1 修复：开灯失败（lit=false）不再绕过护栏——灯控通道故障本身即异常信号
      // （MQTT 在而 HTTP 断），此时画面必然暗于基准，是黑帧误判高危输入；统一查暗下界
      // （有基准才查相对门限；X1C 暗基准机型 fail-open 保持可用——基准同曝光态时差分自洽）。
      if (snap.ok && (lit || this._hasBaselineLuma(printerName))) {
        // v156c 双向护栏：暗帧（基准相对 <0.55，X1C 曝光补偿实案）与过曝（>205，A1mini 开灯
        // 曝光炸白实案）都拒判定——过曝补救=关灯重拍（暗帧补救=等曝光重拍），方向相反。
        const luma = await this._meanLuma(snap.path).catch(() => null);
        const baseLuma = await this._baselineLumaCached(printerName).catch(() => null);
        const darkLimit = baseLuma != null ? Math.max(30, baseLuma * 0.55) : 75;
        const OVER_LIMIT = Number(process.env.VISUAL_OVERLUMA || 205);
        const isDark = luma != null && luma < darkLimit;
        const isOver = luma != null && luma > OVER_LIMIT;
        if (isDark && !lit) {
          // v158b：开灯失败且画面过暗——灯控/相机双通道异常，必须拒判（暗基准机种 darkLimit
          // 由基准亮度兜住不会误杀）；过曝只在开灯场景出现，非 lit 不查上界
          console.warn(`[视觉] ${printerName} 开灯失败且画面过暗（${luma.toFixed(0)}/255，门限 ${darkLimit.toFixed(0)}）——灯控异常+黑帧，拒绝判定转人工`);
          return { ok: false, dark: true, error: `开灯失败且黑帧（亮度 ${luma.toFixed(0)}/255）——画面异常，视觉判定停用转人工` };
        }
        if (isDark || isOver) {
          if (isOver) {
            // 过曝：关灯重拍（灯是炸白主因）
            try { await printerManager.lightControlOnPrinter(printerId, false, 'chamber_light'); lit = false; } catch { /* 关灯失败照拍 */ }
            await new Promise((r) => setTimeout(r, 2500));
            const snap2 = await shoot();
            const luma2 = await this._meanLuma(snap2.path).catch(() => null);
            // v158b P1 修复：过曝补救帧也查暗下界——封闭机（H2D/X1C/P1S）关灯重拍=全黑帧，
            // 原实现只查上界不查下界，黑帧穿透进差分（黑 vs 暗基准差分落空板侧）会误放行
            // ——违背 v155b「永不在黑帧上出判定」。与暗帧路径对称双界。
            if (luma2 != null && luma2 > OVER_LIMIT) {
              console.warn(`[视觉] ${printerName} 关灯后画面仍过曝（${luma.toFixed(0)}→${luma2.toFixed(0)}/255，上界 ${OVER_LIMIT}）——画面异常，拒绝判定转人工`);
              return { ok: false, dark: true, error: `过曝帧（亮度 ${luma2.toFixed(0)}/255 > ${OVER_LIMIT}）——画面异常，视觉判定停用转人工` };
            }
            if (luma2 != null && luma2 < darkLimit) {
              console.warn(`[视觉] ${printerName} 过曝关灯后转暗帧（${luma.toFixed(0)}→${luma2.toFixed(0)}/255，门限 ${darkLimit.toFixed(0)}）——拒绝黑帧判定转人工`);
              return { ok: false, dark: true, error: `过曝补救后黑帧（亮度 ${luma2.toFixed(0)}/255 < 门限 ${darkLimit.toFixed(0)}）——画面异常，视觉判定停用转人工` };
            }
            return snap2;
          }
          await new Promise((r) => setTimeout(r, 2500));
          const snap2 = await shoot();
          const luma2 = await this._meanLuma(snap2.path).catch(() => null);
          if (luma2 != null && luma2 < darkLimit) {
            console.warn(`[视觉] ${printerName} 开灯后画面仍暗（${luma.toFixed(0)}→${luma2.toFixed(0)}/255，门限 ${darkLimit.toFixed(0)}${baseLuma != null ? `=基准${baseLuma.toFixed(0)}×0.55` : ' 绝对阈值'}）——画面异常，拒绝黑帧判定（请现场查灯/相机）`);
            return { ok: false, dark: true, error: `暗帧（开灯后亮度 ${luma2.toFixed(0)}/255，基准相对门限 ${darkLimit.toFixed(0)}）——画面异常，视觉判定停用转人工` };
          }
          return snap2;
        }
      }
      return snap;
    } finally {
      // 拍完立即关灯（常闭策略）；关灯失败留给 30min 巡检兜底
      if (lit) {
        try { await printerManager.lightControlOnPrinter(printerId, false, 'chamber_light'); } catch (err) {
          console.warn(`[视觉] ${printerName} 关腔灯失败（巡检兜底）：${err.message}`);
        }
      }
      this._visualLightBusy.delete(printerId);
    }
  }

  /** v155b：抓拍平均亮度（0-255）——黑帧护栏判据 */
  async _meanLuma(filePath) {
    const Jimp = require('jimp');
    const img = await Jimp.read(filePath);
    let sum = 0, n = 0;
    img.scan(0, 0, img.bitmap.width, img.bitmap.height, function (x, y, idx) {
      sum += 0.299 * this.bitmap.data[idx] + 0.587 * this.bitmap.data[idx + 1] + 0.114 * this.bitmap.data[idx + 2];
      n++;
    });
    return n ? sum / n : null;
  }

  /** v155d：基准照亮度（mtime 缓存）——黑帧护栏的基准相对门限 */
  async _baselineLumaCached(printerName) {
    const ve = require('./visualEvidence');
    const file = ve.baselinePath(printerName);
    if (!ve.hasBaseline(printerName)) return null;
    let mtime = 0;
    try { mtime = require('fs').statSync(file).mtimeMs; } catch { return null; }
    const hit = this._baseLumaCache && this._baseLumaCache.get(printerName);
    if (hit && hit.mtime === mtime) return hit.luma;
    const luma = await this._meanLuma(file);
    if (!this._baseLumaCache) this._baseLumaCache = new Map();
    this._baseLumaCache.set(printerName, { mtime, luma });
    return luma;
  }

  /** v158b：该机是否有已知基准亮度（开灯失败场景的护栏判据——有基准才做相对暗帧检查） */
  _hasBaselineLuma(printerName) {
    try {
      const ve = require('./visualEvidence');
      return ve.hasBaseline(printerName);
    } catch { return false; }
  }

  /**
   * v155f 最完全值取图协议（曼波令「不可能是歪的，板子需要抬升/下降一下来取最完全值」）：
   * X1C/P1S 相机视角下板面只露底边（18%/25%）不是装机歪——是板位高度让板面沉出视野下缘。
   * 基准采集取「板面最完整帧」：首拍 → lowBed（板面 ROI 占比过小）→ 沿 _recheckWithLift
   * 同款协议抬 Z（40mm/步×2）每步重拍，取板面可见（非 lowBed）的帧，采完精确归位。
   * 基准与验收共用「lowBed→抬 Z」协议（v153 验收侧已有），保证两侧取图同态。
   */
  async _snapBestView(printerId, printerName, tag) {
    const ve = require('./visualEvidence');
    const snap = await this._snapWithLight(printerId, printerName, tag);
    if (!snap.ok) return snap;
    let verdict = null;
    try { verdict = await ve.analyzeBedPlate(printerName, snap.path); } catch { verdict = null; }
    if (!verdict || !verdict.lowBed) return snap;
    const printer = printerManager.getPrinterState(printerId)
      || printerManager.getApiStates().find((p) => String(p.id) === String(printerId)) || {};
    if (printer.brand !== 'bambu' || !printerManager.canJogMachine(printer.gcodeState)) {
      console.warn(`[视觉] ${printerName} 板面不可见但 ${printer.brand !== 'bambu' ? '非拓竹系无法抬 Z' : `状态 ${printer.gcodeState} 不允许动机械`}——按原帧采（判定侧人工兜底）`);
      return snap;
    }
    console.log(`[视觉] ${printerName} 首拍板面不可见（lowBed）——抬 Z 取最完全帧`);
    let liftedMm = 0;
    let best = snap;
    for (const step of [40, 40]) {
      try {
        await printerManager.moveAxisOnPrinter(printerId, 'Z', step);
        liftedMm += step;
        await new Promise((r) => setTimeout(r, 2500));
      } catch (err) {
        console.warn(`[视觉] ${printerName} Z 抬升失败：${err.message}`);
        break;
      }
      const snapN = await this._snapWithLight(printerId, printerName, `${tag}-lifted${liftedMm}`);
      if (snapN.ok) best = snapN;
      let v2 = null;
      try { v2 = snapN.ok ? await ve.analyzeBedPlate(printerName, snapN.path) : null; } catch { v2 = null; }
      if (v2 && !v2.lowBed) {
        console.log(`[视觉] ${printerName} 抬 Z ${liftedMm}mm 后板面可见——取该帧`);
        break;
      }
    }
    if (liftedMm > 0) {
      try {
        await printerManager.moveAxisOnPrinter(printerId, 'Z', -liftedMm);
        console.log(`[视觉] ${printerName} Z 已精确归位（-${liftedMm}mm）——取图完成`);
      } catch (err) {
        console.warn(`[视觉] ${printerName} Z 归位失败（下次开打会自动回零）：${err.message}`);
      }
    }
    return best;
  }

  /**
   * v139 灯常闭巡检（曼波令「所有机子灯常闭，人工开灯检测到后半小时也关闭」）：
   * 10 分钟节奏（挂 receiptTtlTimer）：拓竹机报文 lights.chamber > 0（开）且非视觉 busy
   * → 记录首次发现时刻；超 30 分钟 → 自动关灯+清记录。视觉开灯不记入（拍完即关）。
   * 与取件检查不打架：_visualLightBusy 保护 + 视觉关灯后 sweep 见 off 自动清记录。
   */
  sweepChamberLights(now = Date.now()) {
    for (const st of printerManager.getApiStates()) {
      if (st.brand !== 'bambu') continue; // 闪铸无灯控
      const pid = Number(st.id);
      if (this._visualLightBusy.has(pid)) continue; // 视觉拍照中——不打架
      const chamberOn = Number(st.lights && st.lights.chamber) > 0;
      if (chamberOn && !this._manualLightOn.has(pid)) {
        this._manualLightOn.set(pid, now);
        console.log(`[灯巡检] ${st.name} 检测到人工开灯——30 分钟后自动关闭（灯常闭策略）`);
      } else if (!chamberOn && this._manualLightOn.has(pid)) {
        this._manualLightOn.delete(pid); // 已关（人工自己关/视觉关）——清记录
      } else if (chamberOn && now - this._manualLightOn.get(pid) > 30 * 60 * 1000) {
        printerManager.lightControlOnPrinter(pid, false, 'chamber_light')
          .then(() => {
            this._manualLightOn.delete(pid);
            console.log(`[灯巡检] ${st.name} 人工开灯超 30 分钟——已自动关闭（灯常闭策略）`);
          })
          .catch((err) => console.warn(`[灯巡检] ${st.name} 自动关灯失败：${err.message}`));
      }
    }
  }

  /**
   * v137/v143b 梯度抬 Z 复审：板面不可见（lowBed）或无基准判有件（不可信）时——
   * 拓竹系 + canJogMachine 合法态（IDLE/FINISH/FAILED，打印中绝不抬）自动上抬 Z 重拍。
   * v143b 曼波令「不要人工兜底，板子应该上抬」：步长 40mm（X1C 低位板 8mm 不够进视野
   * 实案），梯度至多 2 步共 80mm，每步重拍重判 lowBed，可见即正常判定。
   * @param preVerdict 调用方已判定的结果（跳过首拍直接抬）——null 则先拍首帧
   * @param forceLift 跳过 lowBed 检查强制抬（无基准判有件的不可信帧）
   */
  /**
   * v153 验收标准流程重构（曼波令「每一轮操作都带复合的 Z 轴抬升放回和灯光控制；
   * 先看能不能看到板底，抬升到刚好能看到——此时说明没有高件，不用担心高件撞顶；
   * 底板再做审查」）：
   *   ①首拍（带灯）：板面可见（非 lowBed）→ 直接判定返回（高件在视野里 = 本来就看得到）
   *   ②lowBed/无基准 forceLift → 梯度抬 Z（40mm/步，至多 2 步）每步带灯重拍判 lowBed
   *     ——抬到「刚好能看到板底」：可见即说明无高件挡视野，板底审查安全
   *   ③归位：抬了多少降多少（精确回滚，不留 Z 偏移给下次打印）
   *   ④任何一步失败 → 归位兜底 + 返回原判定（fail-closed 下轮再试）
   * 仅拓竹系 + canJogMachine 合法态（IDLE/FINISH/FAILED）执行，打印中绝不动 Z。
   */
  async _recheckWithLift(printerName, printerId, tag, preVerdict = null, forceLift = false) {
    const printer = printerManager.getPrinterState(printerId)
    || printerManager.getApiStates().find((p) => String(p.id) === String(printerId)) || {};
    const ve = require('./visualEvidence');
    let verdict = preVerdict;
    if (!verdict) {
      const snap1 = await this._snapWithLight(printerId, printerName, tag);
      verdict = null;
      if (snap1.ok) {
        try { verdict = await ve.analyzeBedPlate(printerName, snap1.path); } catch { verdict = null; }
      }
    }
    if (!verdict || (!verdict.lowBed && !forceLift)) return { verdict, lifted: false };
    if (printer.brand !== 'bambu' || !printerManager.canJogMachine(printer.gcodeState)) {
      console.warn(`[视觉] ${printerName} 板面不可见但 ${printer.brand !== 'bambu' ? '非拓竹系无法抬 Z' : `状态 ${printer.gcodeState} 不允许动机械`}——转人工`);
      return { verdict, lifted: false };
    }
    let liftedMm = 0;
    let finalVerdict = null;
    let finalSnapPath = null;
    for (const step of [40, 40]) {
      try {
        await printerManager.moveAxisOnPrinter(printerId, 'Z', step);
        liftedMm += step;
        await new Promise((r) => setTimeout(r, 2500));
      } catch (err) {
        console.warn(`[视觉] ${printerName} Z 抬升失败：${err.message}`);
        break;
      }
      const snapN = await this._snapWithLight(printerId, printerName, `${tag}-lifted${liftedMm}`);
      if (!snapN.ok) { console.warn(`[视觉] ${printerName} 抬升后重拍失败：${snapN.error}`); continue; }
      let v2 = null;
      try { v2 = await ve.analyzeBedPlate(printerName, snapN.path); } catch { v2 = null; }
      if (v2 && !v2.lowBed) {
        finalVerdict = v2;
        finalSnapPath = snapN.path;
        console.log(`[视觉] ${printerName} 抬 Z ${liftedMm}mm 后板底可见（无高件挡视野）——复审：${v2.note}`);
        break;
      }
    }
    if (liftedMm > 0) {
      try {
        await printerManager.moveAxisOnPrinter(printerId, 'Z', -liftedMm);
        console.log(`[视觉] ${printerName} Z 已归位（-${liftedMm}mm）`);
      } catch (err) {
        console.warn(`[视觉] ${printerName} Z 归位失败（下次开打会自动回零）：${err.message}`);
      }
    }
    // v158b P1-3 修复：返回复审帧路径——调用方基准自校准/取证必须用「判定所依据的那一帧」
    // （原实现只回 verdict，确认链把首拍低位帧存成基准 = v137 P1S 脏基准同款成因）
    if (finalVerdict) return { verdict: finalVerdict, lifted: true, liftedMm, snapPath: finalSnapPath };
    console.warn(`[视觉] ${printerName} 累计抬 Z ${liftedMm}mm 板面仍不可见——维持原判定下轮再试`);
    return { verdict, lifted: liftedMm > 0, liftedMm, snapPath: null };
  }

  /**
   * 取件回执闸 TTL 巡检（v99 排队池修复，曼波令「根据今天这情况把排队池机制修好」）：
   * 打完挂闸 N 小时（dispatch.receiptTtlHours，默认 24）无人确认取件 → 自动放行该机——
   * 防单闸堵死整条机型队列（R20261107-001/002 实案：R-011 闸挂 H2D，同型号单提交即
   * 转人工散伙）。放行时单据轨迹提醒确认台板（自动放行≠件已取走，开新件前人要看一眼
   * 台板防撞板）。人工置闸（manual-* recordId）是运维主动意图，不受 TTL 约束。
   * 由 receiptTtlTimer 周期（10 分钟）驱动。
   */
  /**
   * 存储熔断解除巡检（v112）：熔断机器的 sdcard 位恢复 true（U 盘插回/重启后固件重挂载）
   * → 自动解除 + 播报 + 触发匹配，滞留任务随即继续。sdcard 位未恢复（含失联/缺报文）保持
   * 熔断。10 分钟周期（与取件闸 TTL 巡检同一定时器节奏）。
   */
  sweepStorageHold() {
    if (!this.storageHold.size) return;
    for (const [pid, info] of [...this.storageHold.entries()]) {
      const st = printerManager.getApiStates().find((p) => String(p.id) === String(pid));
      let sdOK = false;
      try { sdOK = st && st.raw?.print?.sdcard === true; } catch { /* 缺报文视为未恢复 */ }
      if (!sdOK) {
        // v160 R4（全量审查 C 线 P1 实案：X1C U盘熔断 3 天无人插回，滞留单静默零提醒）：
        // 熔断滞留超 2h 升级提醒（申请人 DM+简报），4h 节流重催——不再「一次播报后沉默」
        const hangMs = Date.now() - (info.at || Date.now());
        if (hangMs > 2 * 3600000) {
          const key = `storage-${pid}`;
          if (!this._storageRemind) this._storageRemind = new Map();
          const last = this._storageRemind.get(key) || 0;
          if (Date.now() - last > 4 * 3600000) {
            this._storageRemind.set(key, Date.now());
            const name = (st && st.name) || `printer=${pid}`;
            console.warn(`[分发] ⏳ 存储熔断滞留升级：${name} sdcard 挂起 ${Math.round(hangMs / 3600000)}h——滞留单需要人插回 U 盘或改派`);
            plaza.append({ event: '熔断滞留', title: `⏳ ${name} 存储熔断已 ${Math.round(hangMs / 3600000)}h——需要人插回 U 盘/重启机器，滞留单等待中` });
            if (info.recordId) {
              require('./reservation').notifyApplicantDm(info.recordId,
                `⏳ 你的打印单滞留：${name} 的存储（U 盘）掉挂载已 ${Math.round(hangMs / 3600000)}h 无人处理——请现场插回 U 盘或重启机器恢复；也可联系管理员改派其它机器`);
            }
          }
        }
        continue;
      }
      this.storageHold.delete(pid);
      this.trigger('queue-sweep'); // 解除即补一轮匹配——熔断期间滞留的任务自动继续
      const name = (st && st.name) || `printer=${pid}`;
      console.log(`[分发] 存储熔断解除：${name} sdcard 已恢复（熔断 ${Math.round((Date.now() - info.at) / 60000)} 分钟）——队列恢复`);
      plaza.append({ event: '存储恢复', title: `${name} 存储已恢复，熔断解除——滞留队列自动继续` });
      storeSafe(() => reservationStore.appendHistory(info.recordId,
        `存储熔断解除（${name} sdcard 恢复）——滞留单继续自动分发`), 'storage-recover-history'); // v149：plaza off 时单据留痕
    }
  }

  sweepReceiptHoldTtl() {
    const ttlMs = (config.dispatch.receiptTtlHours || 0) * 3600 * 1000;
    if (!ttlMs || ttlMs <= 0) return;
    const now = Date.now();
    for (const [pid, rid] of [...this.receiptHold.entries()]) {
      if (String(rid).startsWith('manual-')) continue; // 人工置闸不放行
      const at = this.receiptHoldAt.get(pid) || now; // 无计时源（异常兜底）→ 从现在起算
      const ageHours = (now - at) / 3600000;
      if (now - at < ttlMs) continue;
      this.receiptHold.delete(pid);
      this.receiptHoldAt.delete(pid);
      this.releaseGate.delete(pid); // v130：三 Map 同步清（卫生修复，防与门接线后漏）
      this.externalBusy.delete(pid); // v131b：闸摘=外部占用周期结束，failed-stuck 残留同步洗
      this.visualPending.delete(rid); // v130：TTL 放行后待核态无意义，残留会让 reviewer 对已放行的闸裁决
      this._clearPickupCodesFor(rid); // v163 轮3（C 线 C5）：迟到回码防线四路径补齐——TTL 放行后码仍有效，迟到消费会对在打新任务的机器发清错
      this.persistState();
      this.trigger('receipt-ack'); // 触发一轮匹配——排队中被闸挡住的下一件随即开打
      console.warn(`[分发] 取件闸超时自动放行：printer=${pid}（${rid}，挂置 ${ageHours.toFixed(1)}h ≥ TTL ${config.dispatch.receiptTtlHours}h）——队列恢复，请人工确认台板件已取走`);
      // rid 是 recordId（manual- 前缀已在上方 continue 掉），单据轨迹落档提醒
      storeSafe(() => reservationStore.appendHistory(rid,
        `取件确认超时自动放行（挂置 ${ageHours.toFixed(1)} 小时）——机器已对队列开放，请确认台板件已取走后再开新件`), 'receipt-ttl');
    }
  }

  /** 回执闸清单（queue 快照消费：页面显示哪台机卡在「等待取件回执」） */
  listReceiptHold() {
    return [...this.receiptHold.entries()].map(([printerId, recordId]) => ({ printerId, recordId }));
  }

  /** 存储熔断清单（v112 审批台排队池 UI 消费）：printerId → {at, recordId} */
  listStorageHold() {
    return [...this.storageHold.entries()].map(([printerId, info]) => ({ printerId, recordId: info.recordId, at: info.at }));
  }

  /**
   * 取件码发放（2026-10-29 曼波令「DM 提醒完成时问是否取件」）：6 位数字、24 小时有效、
   * 内存态（重启失效，页面按钮仍可回执兜底）。码 → {recordId, printerId}，一次性消费。
   */
  issuePickupCode(printerId, recordId) {
    if (!recordId || String(recordId).startsWith('manual-')) return null;
    const now = Date.now();
    for (const [c, v] of this.pickupCodes) if (v.expiresAt < now) this.pickupCodes.delete(c);
    // 同单重复发放时作废旧码（续打多盘/重试场景保持一单一码）
    for (const [c, v] of this.pickupCodes) if (v.recordId === recordId) this.pickupCodes.delete(c);
    let code;
    do { code = String(Math.floor(100000 + Math.random() * 900000)); } while (this.pickupCodes.has(code));
    this.pickupCodes.set(code, { recordId, printerId, expiresAt: now + PICKUP_CODE_TTL_MS });
    return { code, expiresInHours: Math.round(PICKUP_CODE_TTL_MS / 3600000) };
  }

  /**
   * 取件码回执（飞书回复 /print-pickup 码）：校验归属 → 单据落回执 → 清闸放行队列 →
   * 清机端残留（拓竹 clean_print_error / 闪铸清屏弹窗）。清残留失败不影响回执（只记日志）。
   * @param {(id:string)=>string} getBoundOpenId 单据 → 绑定 openId（归属校验，空则不校验）
   */
  async confirmPickupByCode(code, senderId, getBoundOpenId) {
    const key = String(code || '').trim();
    const entry = this.pickupCodes.get(key);
    if (!entry) throw new Error('取件码无效或已使用——可在预约页面点「确认取件」');
    if (entry.expiresAt < Date.now()) { this.pickupCodes.delete(key); throw new Error('取件码已过期（24 小时）——请在预约页面点「确认取件」'); }
    const bound = getBoundOpenId ? String(getBoundOpenId(entry.recordId) || '') : '';
    // 归属校验（2026-10-29）：账号已绑飞书时必须本人回执；未绑定则不校验（码即凭据）
    if (bound && senderId && bound !== String(senderId)) {
      throw new Error('这个取件码不属于你的账号——请用本人飞书回复，或在预约页面点「确认取件」');
    }
    this.pickupCodes.delete(key);
    // 单据回执（失败也继续清闸：码已验证，不让账面问题卡住队列）
    let receiptBy = '飞书回复';
    try {
      const rec = reservationStore.get(entry.recordId);
      if (rec) {
        const out = reservationStore.acknowledgeReceipt(entry.recordId, { displayName: receiptBy, id: String(senderId || '') });
        receiptBy = (out.receipt && out.receipt.by) || receiptBy;
      }
    } catch (err) {
      console.warn('[分发] 取件码回执落档失败（继续清闸）:', err.message);
    }
    const ack = await this.acknowledgeReceipt(entry.recordId, { skipVisual: true }); // 取件码=申请人本人 DM 回码（强确认），直摘不进视觉核对（v125c：async 化后必须 await，否则 ack.held 读 Promise 恒 falsy）
    // 清机端残留（完成弹窗/故障位）：清理失败只记日志——回执成功是主目标
    let cleaned = null;
    try {
      const pid = Number.isFinite(Number(entry.printerId)) ? Number(entry.printerId) : entry.printerId;
      cleaned = await printerManager.cleanPrintErrorOnPrinter(pid);
    } catch (err) {
      console.warn('[分发] 取件后清机端状态失败:', err.message);
      cleaned = { error: err.message };
    }
    console.log(`[分发] 取件码回执：${entry.recordId}（printer=${entry.printerId}）——闸清 ${ack.held ? '已放行' : '（无闸）'}，清残留 ${cleaned && cleaned.error ? '失败' : '已发'}`);
    return { recordId: entry.recordId, printerId: entry.printerId, queueResumed: Boolean(ack.held), receiptBy, cleaned };
  }

  /**
   * 放弃池人工丢弃（2026-10-24 曼波令，热修50）：重试耗尽单此前只有「恢复」一条路，
   * 明确不要的单永远躺黄条/列表排队中——新增直接清理：移出放弃池、预约单落「已取消」。
   * 与恢复互斥（同一单只能选一样）；幂等：单不在池时报错由端点回 400。
   */
  async dismissGivenUp(recordId) {
    const task = this.givenUp.get(recordId);
    if (!task) throw new Error(`放弃池中没有 ${recordId}（可能已被恢复或丢弃）`);
    this.givenUp.delete(recordId);
    this.flushState();
    if (isLocalTask(task)) {
      storeSafe(() => reservationStore.updateStatus(
        recordId,
        config.status.CANCELLED,
        '放弃池人工丢弃——不再分发（如需打印请重新预约）'
      ), 'given-up-dismiss');
      require('./reservation').notifyApplicantDm(recordId,
        `⏹ 你的打印单此前多次分发失败，已被人工从放弃池丢弃——不再自动重试；如需打印请在预约页面用「复刻」重新提交`);
    } else if (isMirrorTask(task)) {
      await bitableApi
        .updateRecord(config.bitable.reservationTableId, recordId, {
          '申请状态': config.status.CANCELLED,
        })
        .catch(() => {});
    }
    console.log(`[分发] 放弃池丢弃 ${recordId}（${task.fileName || ''}）→ 预约单落「已取消」`);
    return task;
  }

  /** 人工强制指定分发（/print-dispatch） */
  async manualDispatch(recordId, printerName) {
    const printer = printerManager.getAllPrinterStates().find(
      (p) => p.name === printerName || String(p.id) === String(printerName)
    );
    if (!printer) throw new Error(`未找到打印机「${printerName}」`);
    // v136（P1S 006 放弃池恢复实案）：入口闸检查撤除——回执闸/打印中不再拒绝人工指定，
    // 统一走后半段「入队列排队」分支（闸摘自动开打）。防撞板语义不丢：排队单不会绕过
    // 闸直接打（matchPrinter 候选过滤仍挡持闸机），只是不再让人工恢复卡死在时序尴尬里
    // 审查修复（v62）原语义保留在：自动匹配层闸硬条件 + v136 排队分支文案

    let task = this.queue.find((t) => t.recordId === recordId || t.applicationNo === recordId);
    let fromGivenUp = false;
    if (!task && this.givenUp.has(recordId)) {
      // 重试耗尽被放弃的任务：人工恢复通道（B4）
      task = this.givenUp.get(recordId);
      fromGivenUp = true;
    }
    if (!task) {
      // 本地预约单（2026-10-05 本地化主通道）：状态白名单同 2026-09-27 审批绕过修复——
      // 仅「已通过/排队中」可人工直发，待审批/已驳回/已完成一律拒绝
      const localRecord = reservationStore.get(recordId);
      if (localRecord) {
        const dispatchableStatuses = [config.status.REVIEW_APPROVED, config.status.QUEUED];
        if (!dispatchableStatuses.includes(localRecord.status)) {
          throw new Error(
            `预约「${recordId}」当前状态「${localRecord.status}」不允许直接分发` +
            `（仅「${dispatchableStatuses.join('」/「')}」可人工直发；待审批单请先完成审批）`
          );
        }
        // 未切片文件闸（2026-10-06）：人工恢复 stl/step 同样会打裸文件
        if (isUnslicedFile(localRecord)) {
          throw new Error(`「${localRecord.fileName}」是未切片模型——人工恢复仅支持 3mf 切片产物`);
        }
        task = buildLocalTask(localRecord);
      }
    }
    if (!task) {
      // 遗留兼容：镜像表拉单（本地化后镜像源已无新增入口，仅服务历史单据）
      const records = await bitableApi.getAllRecords(config.bitable.reservationTableId);
      const record = records.find(
        (r) => r.record_id === recordId || r.fields['申请编号'] === recordId
      );
      if (!record) throw new Error(`未找到预约「${recordId}」`);
      const dispatchableStatuses = [config.status.REVIEW_APPROVED, config.status.QUEUED];
      const recordStatus = record.fields?.['申请状态'] || '';
      if (!dispatchableStatuses.includes(recordStatus)) {
        throw new Error(
          `预约「${recordId}」当前状态「${recordStatus || '未知'}」不允许直接分发` +
          `（仅「${dispatchableStatuses.join('」/「')}」可人工直发；待审批单请先完成审批）`
        );
      }
      task = reservationService.formatReservation(record);
    }

    // 品牌隔离硬校验（2026-10-27 改派批）：人工直发/改派同样不许跨品牌——3mf 打到
    // 闪铸、闪铸 gcode 打到拓竹都是废件。内嵌机型优先，扩展名兜底
    {
      const fileBrand = brandForFileWithMeta(task.fileName, task.machineModel);
      const targetBrand = printerManager.brandOf(printer.model) || 'bambu';
      if (fileBrand !== targetBrand) {
        throw new Error(
          `「${task.fileName}」是${fileBrand === 'flashforge' ? '闪铸' : '拓竹'}格式文件，` +
          `打不了${targetBrand === 'flashforge' ? '闪铸' : '拓竹'}机「${printer.name}」——两品牌切片格式互不兼容`
        );
      }
    }

    if (!printer.autoDispatch) {
      // 非自动机型（如闪铸）：只写表提示人工上传。
      // 任务必须移出队列（2026-09-13）：留着会被下一轮自动匹配分到别的 Bambu，覆盖人工指定
      this.queue = this.queue.filter((t) => t.recordId !== task.recordId);
      this.known.add(task.recordId);
      // 人工已接管同样要移出 givenUp（2026-09-25）：否则记录残留在恢复通道里，
      // 可被再次 /print-dispatch 复活重复驱动真机
      this.givenUp.delete(task.recordId);
      // 审批源任务不写镜像表（recordId=instance_code 不是镜像表 record_id，写入必抛错且任务
      // 已出队会静默丢失；同 dispatchLocked 守卫口径）：状态由引擎内存追踪，人工按提示上传即可
      if (isLocalTask(task)) {
        storeSafe(() => {
          reservationStore.updateStatus(task.recordId, config.status.QUEUED, `人工指定 ${printer.name}，需手动上传打印`);
          reservationStore.setPrinter(task.recordId, printer.name);
        }, 'manual-manual-only');
      } else if (isMirrorTask(task)) {
        await bitableApi.updateRecord(config.bitable.reservationTableId, task.recordId, {
          '申请状态': config.status.QUEUED,
          [config.dispatch.printerField]: printer.name,
        });
      }
      this.persistState();
      return {
        manualOnly: true,
        message: `已指定 ${printer.name}（${printer.model}，需人工上传文件启动打印）：请用厂商工具将「${task.fileName}」发送到该打印机`,
      };
    }

    // 防覆盖在打任务：人工分发不走 matching 串行段，直接 dispatch 会顶掉 printing 映射，
    // 原任务永远无法写「已完成/失败」；分发中（下载/上传 await 链）同样不可指定（2026-09-13 竞态修复）。
    // v136（P1S 006 实案）：目标机「打印中/持闸/分发中」不再拒绝——入队列走 v113 排队语义
    //（打印中排队/持闸排队：闸摘或打完自动接续），放弃池恢复不再因时序尴尬被挡
    const busyTask = this.printing.get(printer.id);
    const holdPending = this.receiptHold.has(printer.id);
    const dispatchingNow = this.dispatching.has(printer.id);
    const extBusy = this.externalBusy.has(Number(printer.id)); // v145（审查 P2）：直打中的机不可直派
    if (busyTask || holdPending || dispatchingNow || extBusy) {
      const why = busyTask
        ? `正在打印「${busyTask.applicationNo || busyTask.fileName || busyTask.recordId}」`
        : holdPending
          ? '等待上一单取件确认（回执闸挂起）'
          : dispatchingNow
            ? '正在分发中（文件上传）'
            : '正在机端直打中（外部占用）';
      this.queue = this.queue.filter((t) => t.recordId !== task.recordId);
      if (fromGivenUp) this.givenUp.delete(task.recordId);
      task.dispatchRetries = 0;
      task.assignedPrinter = printer.name; // 指定即权威：只等这台
      if (!this.queue.some((t) => t.recordId === task.recordId)) this.queue.push(task);
      this.persistState();
      this.trigger('queue-sweep');
      if (holdPending) this._acceptanceOnDispatch(Number(printer.id), task.recordId).catch((err) =>
        console.error('[视觉验收] 人工发单触发失败:', err.message));
      console.log(`[分发] ${task.applicationNo || task.recordId} 人工指定 ${printer.name}（${why}）——入队列排队，闸摘/打完自动开打`);
      return { manualOnly: false, queued: true, message: `${printer.name} ${why}——${task.applicationNo || task.recordId} 已入队列排队，闸摘/打印完成自动开打` };
    }

    this.queue = this.queue.filter((t) => t.recordId !== task.recordId);
    if (fromGivenUp) this.givenUp.delete(task.recordId);
    // 人工恢复 = 干净的起点（2026-10-16）：清零历史失败计数，给满额重试额度
    task.dispatchRetries = 0;
    await this.dispatch(task, printer);
    this.persistState();
    return { manualOnly: false, message: `已分发到 ${printer.name}` };
  }
}

function rgbToHex(rgb) {
  return '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('');
}

const dispatcher = new Dispatcher();

module.exports = dispatcher;
module.exports.sendFailureReport = sendFailureReport; // v116 单测/人工触发口
module.exports.notifyUserDm = notifyUserDm; // v134 取件人警告 DM
module.exports.setQueueUrgent = dispatcher.setQueueUrgent.bind(dispatcher); // v125 排队池置顶
module.exports.colorDistance = colorDistance;
module.exports.materialMatch = materialMatch;
module.exports.buildLocalTask = buildLocalTask;
module.exports.staleThresholdMs = staleThresholdMs;
module.exports.brandForFile = brandForFile;
module.exports.brandForFileWithMeta = brandForFileWithMeta;
module.exports.buildAmsMapping = buildAmsMapping;
module.exports.isHumanCancelFailReason = isHumanCancelFailReason;
module.exports.freshHmsCount = freshHmsCount;
module.exports.parseHmsTs = parseHmsTs;
module.exports.REPRINT_GUARD_MS = REPRINT_GUARD_MS;
