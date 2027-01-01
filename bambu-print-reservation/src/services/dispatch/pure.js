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
const path = require('path');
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
 * 闪铸「完成弹窗挡上传」形态判定（v187，曼波纠正 2026-12-19「C5P 不同于 A5P，
 * 弹窗不会挡」）：terminated/RST 归类为等取件弹窗、打 _rstDialogBlock 标记、
 * 跳群播只发「取件后自动恢复」DM——这一族行为只在 A5P（Adventurer 5M 系）实锤过
 * （v170k/q/s 三连实验均 A5P）。C5P（Creator 系）弹窗不挡上传：它的 terminated
 * 不得误判成等取件（假承诺+吞失败播报），按真实分发失败走重试/放弃池/群播。
 * 判定按机型串：5M/AD5M/A5P → true；Creator/C5 → false；未知闪铸机型保守 false。
 *
 * ⚠ v208（12-23 C5P 实测推翻 v187 的「C5P 弹窗不挡上传」结论）：
 *   **「形态」与「机型」是两件事**——v187 的原话针对的是 *terminated/RST 形态*
 *   （A5P 是 RST、C5P 是 busy code=2），结论顺带推到了「C5P 弹窗不挡上传」。
 *   实测（C5P 真机 · R20261223-002）：C5P 的 **busy(code=2) 形态照样挡上传**——
 *   机端 status=completed（FINISH 弹窗页）→ uploadGcode 返 code=2 Printer is busy；
 *   setClearPlatform 返 code:0 Success 但重传照样 busy（清屏 ACK 空转，实锤）。
 *   ⇒ **判据应是「失败形态」而非「机型」**：只有 RST/terminated 形态受 A5P 机型闸约束，
 *     busy 形态（带 [等弹窗] 标记）**全闪铸机型一律成立**——C5P 实测在案，
 *     未知闪铸机型按「busy 形态 = 等弹窗」保守成立（多等一次人点屏幕，代价远小于
 *     单白跑一趟 + 假失败播报）。
 *
 * ⚠ v210（12-23 结案迭代）：「弹窗」归因收窄——**C5P 的完成态会自愈**（~3h 无人操作
 *   自行回 IDLE，002 守望器命中后正常开打；曼波口径「c5p 不需要屏幕清状态」成立）。
 *   本判定与恢复链的功能骨架不变：标记/terminated → 等 FINISH→IDLE → 自动恢复——
 *   恢复信号「机器重新变 ready」对任何归因（弹窗/固件完成态会话）都鲁棒。
 *   「需要人点屏幕」仅对 A5P 系成立（DM 措辞已按机型分流）。
 */
function ffDialogBlockPrinter(printer) {
  if (!printer || String(printer.brand || '') !== 'flashforge') return false;
  return /5M|AD5M|A5P/i.test(String(printer.model || ''));
}

/**
 * v208：失败**形态**判定（与机型解耦）——「机端停在完成弹窗页导致上传被拒」。
 * 两族形态：
 *   ① busy(code=2) 形态：全闪铸机型成立（C5P 实测在案）；错误消息带 [等弹窗] 标记。
 *   ② terminated/RST 形态：仅 A5P 系实锤（v170k）——C5P 的 terminated 不是这一族
 *      （v187 结论在此仍成立：C5P 的 RST 不打等取件标记）。
 * @param {object} printer 机队条目（判 brand/model）
 * @param {string|Error} err 分发失败错误（判形态：标记 / terminated）
 */
function ffDialogBlockError(printer, err) {
  if (!printer || String(printer.brand || '') !== 'flashforge') return false;
  const msg = String((err && err.message) || err || '');
  // ① busy 形态（带稳定标记）——C5P 实测：远程清不掉；v210 补充：C5P 完成态自愈（~3h），A5P 才需人点屏幕
  if (msg.includes('[等弹窗]')) return true;
  // ② RST 形态——受 A5P 机型闸约束（v187 结论保留）
  return /terminated/i.test(msg) && ffDialogBlockPrinter(printer);
}

/**
 * 工程 3mf 判定（v187 单一真源）：MakerWorld 下载的未切片 3mf（source='engineering'）。
 * 语义=**未切片模型**：分发时刻按目标机型现场重切（dispatcher ensureSliced 触发），
 * 内嵌作者机型不构成约束——故品牌闸/机型闸对其一律豁免（与 stl/step 同族）。
 * ⚠ v187 出单核查 P1-2：此前谓词分散在四处且不等价（提交口用 isSlicedFinal、
 * 审批/选机/人工直发用 isUnslicedFileName）——工程 3mf isSlicedFinal=false 且
 * isUnslicedFileName=false，两侧都「不是未切片模型」→ 提交口豁免、另三处仍拦，
 * autoDispatch 下形成「提交进得来、永远批不下」死单。统一走本函数消除口径漂移。
 * @param {{fileName?:string, embeddedParams?:object, modelFeatures?:object}} task
 */
function isEngineeringTask(task) {
  if (!task) return false;
  if (!/\.3mf$/i.test(String(task.fileName || ''))) return false;
  return Boolean(
    (task.modelFeatures && task.modelFeatures.engineering === true)
    || (task.embeddedParams && task.embeddedParams.source === 'engineering')
  );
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

/**
 * 候选料池单一真源（v185b 口径统一）：选机层（matching）与映射层（buildAmsMapping）
 * 必须看到同一个池子——此前两处各自过滤（选机 sees 全部含外挂/特种槽，映射层 v182
 * 互斥+v124 特种隔离），单喷嘴机 AMS+外挂混合装载时「选机选中 AMS 料、映射层互斥后
 * 只剩外挂、材料不匹配拒收取消」（005 型事故第二形态：选机/映射口径分叉）。
 * 规则合集：①type 非空（无料外挂盘/占位槽不可见，v142）②trayAllowed(materialExclude)
 * ③特种槽隔离（v124：AMS 未录入特种料的槽不可自动映射）④v182 分型互斥（曼波 12-15
 * 「单喷嘴机 AMS 与外挂料道二选一，混合装载绝不混池」）：单喷嘴机且 AMS 与外挂并存时
 * **二态二选一**——外挂料在挤出机（机器报 tray_now 落外挂位）= 外挂态 → 只看外挂；
 * 其余（AMS 槽料在机 / 无装载 255）= AMS 态 → 只看 AMS（曼波 12-27：「两路都不在挤出机
 * 等效于接入的是 AMS」）；双喷嘴机/纯外挂机/无外挂机 → 全池（函数体 v222c 段）。
 * ⑤v203 外挂盘不可用预拦（曼波 12-23 裁决）：机端报过「外挂料盘耗材用尽/未检测到」
 *   （HMS 07FE/07FF-2000-0002-0001/0002）→ 该机外挂盘在 TTL 内不进池——
 *   治「登记态≠实装态」：机端 AMS 三槽是普通 PETG、外挂盘登记着 CF，池里只剩 CF
 *   → PETG-CF 单被确定性映射到送不出料的外挂盘 → 开打 275 秒 PAUSE progress=0 →
 *   v159c 熔断当「文件级失败」取消（X1C R20261222-009 实案，单白跑 + 料白耗 + 机器挂 PAUSE）。
 * ⑥v204 双态隔离（曼波 12-23 物理判据：「外挂的装填和卸载需要人工，没人来做就是
 *   AMS 能用；外挂填入的时候 AMS 也不可能自己退出来」）——**外挂槽的「在不在机器上」
 *   与「登记着什么料」是两件事**：
 *   - 登记态（机端料位登记）：外挂盘上记着 PETG-CF → 材料匹配时它是候选；
 *   - 实装态（物理在不在机）：机端当前报文里**有没有这个外挂域**（H2 新世代
 *     `print.vir_slot` / 老世代 `print.vt_tray`）——没报 = 盘没插进机器 = 送不出料。
 *   X1C 实测：实时 raw.print=null（当前**没有**外挂域）但 manager 快照里还挂着
 *   「外挂料盘·右 PETG-CF」（拔盘前的旧登记残留）→ 池被收窄到只剩 CF → 白跑。
 *   正解：**外挂槽只在「当前报文确实报了它」时才算在场**（registrationAge 判据见
 *   client.js getAmsTrays 的 externalPresent 计算）——陈旧登记态不得进池。
 *   ⚠ v222 勘正：X1C（老世代单外挂）拔盘后固件照报登记条目，externalPresent 恒 true，
 *   分不清「登记着」与「接着」——本判据只保留「报文明确撤域」的剔除（H2 新世代形态）；
 *   单喷嘴机的料路归属改读机器装载态 tray_now（函数体 v222c 段）。
 * ⑦v223 多外挂位机的幽灵位剔除（曼波 12-27「h2d ams 和喷嘴对应有问题，哪来的右外挂，
 *   一切以目前机载事实为准」）：H2D vir_slot 有 254/255 两条登记，机端只认**挤出机当前
 *   料源指向哪个位**（device.extruder.info[].snow → client.js extAttached）——没有任何挤出机
 *   指向的位是残留登记，送不出料，不进池。实锤：台账里 H2D 映射到位 255 的 6 张单全部
 *   失败（走到进料的全是 07FF 挤出机侧无料；R20261227-002 自动匹配按色距选中它白跑 4 分钟），
 *   位 254 的单成功。extAttached 为 null 才剔除；undefined（device 域缺报文/单外挂位机）不剔除。
 */
function candidateTrays(printer, { exclude } = {}) {
  const specialSlots = (() => { try { return require('../specialSlotsStore').get(printer.name); } catch { return []; } })();
  // v203：外挂盘不可用 → 该机所有外挂槽本轮不可选（AMS 槽照常，见 all 过滤）
  let spoolBlocked = false;
  try { spoolBlocked = require('../spoolUnavailable').isUnavailable(printer.name); } catch { spoolBlocked = false; }
  const all = (printer.ams || []).filter((t) => t.type
    && trayAllowed(t, exclude)
    && !specialSlots.includes(t.slot)
    // v204 双态：外挂槽的实装态判据——当前报文没报这个外挂域 = 盘没插进机器（送不出料）
    // → 不得进池（陈旧登记态残留不算在场）
    && !(t.external && t.externalPresent === false)
    // v223：多外挂位机上没有挤出机指向的位 = 残留登记（机载事实：送不出料）→ 不进池
    //（client 侧已不进清单；此处第二道防线，防旧快照/回灌数据把幽灵位带回池）
    && !(t.external && t.extAttached === null)
    && !(spoolBlocked && t.external));
  const extTrays = all.filter((t) => t.external);
  const amsTrays = all.filter((t) => !t.external);
  const singleNozzle = !Array.isArray(printer.nozzles) || printer.nozzles.length < 2;
  // v222c（曼波 12-15 裁决「料道二选一，混合装载绝不混池」+ 12-23 物理原理 + 12-27「两路
  // 都不在挤出机等效于接入的是 AMS，原理我之前讲过」）：单喷嘴机且 AMS 与外挂并存（X1C
  // 形态）时**二态二选一**，判据=机器自己报的装载态 tray_now（client.js getAmsTrays extLoaded）：
  //   外挂料在挤出机（tray_now 落外挂位）= 外挂态 → 只看外挂；
  //   其余（AMS 槽料在机 / 无装载 255）= AMS 态 → 只看 AMS。
  // 为什么「无装载」就是 AMS 态：外挂的装填/卸载必须人工，填进去的料不会自己退出来——
  // 外挂着料就必在挤出机里；两路都不在挤出机 ⟹ 没人填外挂 ⟹ 接的是 AMS。
  // 外挂登记条目（vir_slot/vt_tray）只是机端料位登记，X1C 拔盘后照报（v222 实测），不代表
  // 接着——v182 起按登记条目互斥 → 非 CF 单被系统性误拒（R20261225-005：实况 AMS 通着被拒；
  // 006 CF 单被送去没接的外挂白跑；007 靠断料登记 2h 窗口才打成）。AMS 态下外挂不进池，
  // CF 单直接拒收转人工而不是白跑。
  // 不适用二选一的形态 → 全池：双喷嘴机（H2D：AMS 与外挂可同时挂着，外挂位能否送料由
  // 上方 ⑦ 的机载逐位实装态把关，曼波 12-15「天然喷嘴隔离」）/
  // 无外挂槽/无 AMS 槽（纯外挂机 A1mini·P1S——没有 AMS 可看，仍只看外挂）/
  // 外挂被断料登记（spoolBlocked 后 extTrays 为空 → 退回 AMS，v203「装完料/换 AMS」路径）。
  if (!singleNozzle || !extTrays.length || !amsTrays.length) return all;
  return extTrays.some((t) => t.extLoaded === true) ? extTrays : amsTrays;
}

/**
 * 双喷嘴机按切片声明的喷头定料路（v223，曼波 12-27「你看清楚哪边外挂，右边就不应该有
 * 外挂命中，那里是 AMS」「h2d ams 和喷嘴对应有问题」）。
 *
 * 机载事实（2026-12-27 实测 + 台账）：H2D 每路挤出机一条进料口，接着谁由机器自报——
 * device.extruder.info[].snow：挤出机 id0（右喷嘴）指向 AMS 槽、挤出机 id1（左喷嘴）指向
 * 外挂虚拟位 254（client.js 把它落成 ams[].extAttached=挤出机 id）。切片文件 slice_info 的
 * `<nozzle id>` 声明本单用哪个喷嘴（切片器挤出机序号 0=左、1=右）：生产台账里 H2D 全部
 * 走 AMS 成功件均为 id1；唯一外挂 PETG-CF 成功件（R20261215-003）为 id0；右喷嘴件被映到
 * 外挂位的 R20261219-009 / R20261222-007 / R20261227-002 全是 07FF 右挤出机无料。
 *
 * 规则：本单喷嘴所在侧**接着外挂**（机载 extAttached 落在该侧挤出机）→ 只许命中该侧外挂位；
 * 否则只许命中 AMS 槽——外挂永不落到另一侧。机载报不出外挂归属（device 域缺报文）或文件
 * 未声明喷头/双喷头都用 → 不判（null，维持全池），不臆断。
 *
 * @param {object} printer API 机态（nozzles[].side / ams[].external+extAttached）
 * @param {object} fileMeta 切片元数据（slicerExtract printNozzles）
 * @returns {{side:'left'|'right', extSides:string[], extSideByAmsId:Object<string,string>,
 *            sameSideExt:Array<object>}|null} null=不适用（单喷嘴机/文件未声明喷头或双喷头都用/
 *            机载报不出外挂归属）
 */
function nozzleFeedScope(printer, fileMeta) {
  const nz = Array.isArray(printer && printer.nozzles) ? printer.nozzles : [];
  if (nz.length < 2) return null;
  const pn = Array.isArray(fileMeta && fileMeta.printNozzles)
    ? [...new Set(fileMeta.printNozzles.map(Number).filter((n) => Number.isInteger(n) && n >= 0))]
    : [];
  if (pn.length !== 1) return null;
  const side = pn[0] === 0 ? 'left' : pn[0] === 1 ? 'right' : null;
  if (!side) return null;
  const extSides = [];
  const extSideByAmsId = {};
  for (const t of (Array.isArray(printer.ams) ? printer.ams : [])) {
    if (!t || !t.external || !t.type) continue;
    if (t.extAttached === undefined) return null; // 机载归属未知 → 不臆断
    if (t.extAttached === null) continue;          // 残留登记：不属于任何一侧（client 侧已不进清单）
    const n = nz.find((x) => Number(x.id) === Number(t.extAttached));
    if (!n || !n.side) return null;
    if (!extSides.includes(n.side)) extSides.push(n.side);
    extSideByAmsId[String(t.amsId)] = n.side;
  }
  return { side, extSides, extSideByAmsId };
}

/** 槽位是否落在 nozzleFeedScope 允许的料路上（scope=null 恒 true）：
 *  外挂位 → 接着它的挤出机必须在本单喷嘴那一侧；AMS 槽 → 本单喷嘴那一侧不能被外挂占着 */
function trayInNozzleScope(tray, scope) {
  if (!scope || !tray) return true;
  if (tray.external) return scope.extSideByAmsId[String(tray.amsId)] === scope.side;
  return !scope.extSides.includes(scope.side);
}

/** 料路范围的人话说明（拒收/告警文案用；scope=null 返回 ''） */
function nozzleScopeText(scope) {
  if (!scope) return '';
  const sideName = scope.side === 'left' ? '左喷嘴' : '右喷嘴';
  return scope.extSides.includes(scope.side)
    ? `本单切片用${sideName}打印，${sideName}接着外挂料盘——只能走外挂位（AMS 不在这一侧）`
    : `本单切片用${sideName}打印，${sideName}接的是 AMS——只能走 AMS 槽（外挂料盘不在${sideName}这一侧）`;
}

/** 盲默认兜底（v223）：料路范围生效时池空 = 该侧没有任何可用槽 → 拒收，不盲指 AMS 0 槽 0
 *  （那是另一侧的料路，机端必无料）；范围不生效时维持旧默认 {0,0} */
function scopeBlindDefault(scope) {
  if (scope) {
    const rejErr = new Error(`本单喷嘴料路上没有任何可用槽——${nozzleScopeText(scope)}——拒收`);
    rejErr.rejection = true;
    throw rejErr;
  }
  return { ams_id: 0, slot_id: 0 };
}

/**
 * 本单走的料路（v222b）：按任务映射判「这一单从哪条道取料」。
 *   'ext'     = 映射用到外挂位（ams_id ≥ 254——本仓 getAmsTrays 给外挂条目的 amsId 就是
 *               vir 登记位 id：X1C 255 / 老世代兜底 254 / H2D 254·255，与 dispatcher 既有判据同口径）
 *   'ams'     = 映射全走 AMS 槽
 *   'unknown' = 无映射（机端直打 / v221 前的旧任务）——通道未知，调用方按原语义处理
 * 用途：断料码 07FF-2000-0002-000x 是「挤出机侧没料」，外挂与 AMS 两路共用。AMS 态下
 * 下发的 AMS 单也可能以该码暂停（料管已换到外挂但料还没填进去的半途态 / AMS 槽真没料）；
 * 登记「外挂盘不可用」前必须先看本单走哪条道（断的不是外挂就不能拉黑外挂）。
 */
function taskFeedChannel(amsMapping2) {
  if (!Array.isArray(amsMapping2) || amsMapping2.length === 0) return 'unknown';
  return amsMapping2.some((e) => Number(e && e.ams_id) >= 254) ? 'ext' : 'ams';
}

/**
 * 断料暂停播报的料路说明（v222b）：码表把 07FE/07FF-2000-0002-000x 写成「外挂料盘耗材用尽/
 * 未检测到」，动作是「检查外挂盘」——但 07FF 是挤出机侧没料，外挂与 AMS 两路共用。本单映射
 * 全走 AMS 时按实际料路改写，否则会把人引去查外挂盘。
 * @param {boolean} spoolCode 暂停码是否断料码族
 * @param {'ext'|'ams'|'unknown'} feed taskFeedChannel 的结果
 * @returns {{reasonSuffix:string, action:string}|null} 仅「断料码 + 本单走 AMS」返回改写，其余 null
 */
function amsSpentPauseNote(spoolCode, feed) {
  if (!spoolCode || feed !== 'ams') return null;
  return {
    reasonSuffix: '〔本单映射走 AMS 供料——该码是挤出机侧未检测到料，外挂与 AMS 两路共用〕',
    action: '——查 AMS 到工具头的料管是否接好、对应槽是否有料（不是外挂盘），处理后恢复打印',
  };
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
// v191（12-19 晚 P0 实锤）：**料型哨兵值**——固件把「未申报」写成字符串 "None"
// （Python None 的 JSON 序列化），不是空串。原样当料型 = 凭空造出一个叫 "NONE"
// 的假料型 → materialMatch("PLA","NONE")=false → 分发层 v189 核对判「申报与用料不符」
// → **任何带材料的闪铸模型直投单被确定性拒收**（料位日志「右进料口:None」实证）。
// 哨兵值一律视为「机器不知道装的什么」（=未申报，如实空着不臆造）。
// ⚠ 口径双守：源侧 src/printer/flashforge.js 有同款归一（normalizeDeclaredType），
//   本模块是**消费侧第二道防线**（防历史档/其它客户端/回灌数据灌入假料型）。
//   两处集合内容必须一致——改一处记得改另一处（纯函数层不得 require printer 层，
//   会把 feishu client 拉进打印机模块）。
const MATERIAL_TYPE_SENTINELS = new Set([
  'NONE', 'NULL', 'NIL', 'UNDEFINED', 'N/A', 'NA', '-', '--', '未知', 'UNKNOWN',
]);
function materialTypeSentinel(v) {
  const s = String(v == null ? '' : v).trim().toUpperCase();
  return !s || MATERIAL_TYPE_SENTINELS.has(s);
}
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
 * v212（12-23 H2D 外挂喂料泄露实案 R20261223-003，曼波裁决「PETG-CF 与 PETG 完全异类，
 * 耗材隔离是底层不变量，不论什么情况都不该乱打」）：喷头-外挂绑定一致性闸。
 *
 * 机理：H2D 双喷头的切片文件在 project_settings.extruder_ams_count 里携带每个喷头的
 * 料源组绑定（如 ["1#0|4#0","1#0|4#1"]——「AMS组#单元|外挂组#编号」）。实案：第二喷头
 * 绑到外挂组 #1（装 PETG-CF）→ 固件按绑定直接从外挂喂料打废——开打帧 ams_mapping/
 * ams_mapping2 只管 AMS 域槽位，压不住外挂域绑定。历史全部成功件的绑定=各喷头统一
 * （["1#0|4#0","1#0|4#0"]）。
 *
 * 判据=各喷头的外挂绑定组**不一致** → 拒（只拦实证出错形态；统一绑定放行，不误伤正常单）。
 * 解析失败的文件（无该字段/单喷头）不参与判定——提交口另有品牌/机型闸守门。
 *
 * @param {string[]|null} extruderAmsCount 文件提取的绑定表（slicerExtract v212 新字段）
 * @returns {{conflict: boolean, groups: string[]}|null} null=文件无绑定表（不判定）；
 *          conflict=true=绑定不一致（拒）。
 */
function extruderBindingConflict(extruderAmsCount) {
  const list = Array.isArray(extruderAmsCount) ? extruderAmsCount.map(String) : [];
  if (list.length < 2) return null;
  const groups = list
    .map((s) => (/\|\d+#([A-Za-z0-9]+)\s*$/.exec(s.trim()) || [])[1])
    .filter((g) => g !== undefined && g !== '');
  if (groups.length < 2) return null;
  const uniq = [...new Set(groups)];
  return { conflict: uniq.length > 1, groups: uniq };
}


/**
 * 指定机料位覆盖预检（v186 状态机提示）：文件用料逐条对该机实时料池（candidateTrays 单一
 * 真源）匹配——指定机料不够时分发层会按材料不匹配拒收（dispatcher err.rejection：落已取消
 * +残件闸），提单/审批选中指定机时提前告知。不可信态（失联/无料位/全特种隔离）ok=null
 * 不误杀（与提交初审 precheckSlicedSubmission 同口径）。types 为空=无用料信息，按可信放行。
 * @param {object} printer API 机态（getApiStates 条目：name/ams/nozzles/stateStale）
 * @param {string|string[]|Array<{type:string}>} types 文件用料类型
 * @param {string|string[]} [exclude] 标签反推的材料排除（与映射层 buildAmsMapping 同口径，
 *        出单核查 P2-4：不透传则「弹窗说料够、分发层排除后无槽拒收」漏告警）
 * @returns {{trusted:boolean, ok:boolean|null, missing:string[], usableTypes:string[]}}
 */
function materialCover(printer, types, exclude) {
  const empty = { trusted: false, ok: null, missing: [], usableTypes: [] };
  if (!printer) return empty;
  const list = (Array.isArray(types) ? types : String(types || '').split(','))
    .map((t) => String((t && t.type) || t || '').trim()).filter(Boolean);
  // 池只取一次（candidateTrays 内 specialSlotsStore.get 是同步读盘，出单核查 P2-4 性能项）
  // exclude 归一为数组（trayAllowed 只认数组，字符串形态会静默不排——同实案防漂移）
  const excludeArr = Array.isArray(exclude) ? exclude
    : String(exclude || '').split(',').map((s) => s.trim()).filter(Boolean);
  const pool = candidateTrays(printer, { exclude: excludeArr });
  const usableTypes = [...new Set(pool.map((t) => t.type).filter(Boolean))];
  if (!list.length) return { trusted: true, ok: true, missing: [], usableTypes };
  if (printer.stateStale || !usableTypes.length) return Object.assign(empty, { usableTypes });
  const missing = list.filter((t) => !pool.some((tr) => materialMatch(t.toUpperCase(), tr.type)));
  return { trusted: true, ok: missing.length === 0, missing, usableTypes };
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
  // v142（曼波令「林心怡的单老被分发到左喷嘴，左喷嘴接外挂没料导致卡死」）护栏沿革：
  // 外挂无料命中→卡死（v142 排外挂）→ 余量字段不参与排除（v143c：remain=-1 是「未知」
  // 不是「空」）→ 外挂排除只适用有 AMS 机器（v145b：纯外挂机排除=机器废掉）→
  // v182 分型语义（双喷嘴外挂同池/单喷嘴按装载互斥）→ v185b 池子计算收敛到
  // candidateTrays 单一真源（选机层 matching 同池同口径，改口径只改一处）。
  const trays = candidateTrays(printer, { exclude: task.materialExclude });
  // v223 双喷嘴机按切片声明的喷头定料路（曼波 12-27「右边就不应该有外挂命中，那里是 AMS」）：
  // 右喷嘴的单只走 AMS，左喷嘴的单只走该侧挤出机接着的外挂位（nozzleFeedScope；null=不适用）。
  // 自动映射与盲默认都只在 pool 里选——料路上没有就拒收，绝不落到另一侧的槽（机端必无料白跑）。
  const scope = nozzleFeedScope(printer, fileMeta);
  const pool = scope ? trays.filter((t) => trayInNozzleScope(t, scope)) : trays;
  // 指定槽位的料路校验：特种槽隔离可由指定绕过（v124 人工意图权威），料路不行——指定错侧
  // = 机端物理送不出料。校验只看料路维度，槽位不在实时清单里的指定不在此拦（交给既有闸）。
  const guardManual = (pt) => {
    if (!scope || !pt) return;
    const found = (printer.ams || []).find((t) => t && Number(t.amsId) === Number(pt.amsId)
      && (t.external || Number(t.trayId) === Number(pt.trayId)));
    if (found && !trayInNozzleScope(found, scope)) {
      const rejErr = new Error(`指定槽位「${found.slot}」不在本单喷嘴的料路上——${nozzleScopeText(scope)}。改选该侧料源，或在切片器里把实体改派到另一喷嘴重新导出`);
      rejErr.rejection = true;
      throw rejErr;
    }
  };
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
    let r;
    try {
      r = autoMapEntry(f, pool, i === 0 ? userHex : null);
    } catch (e) {
      // 料路裁剪后才无槽的（另一侧其实有同材料）→ 文案点明是喷嘴料路问题，不是机器没这种料
      if (scope && e && e.rejection) {
        const want = String((f && f.type) || '').toUpperCase();
        const otherSideHas = trays.some((tr) => materialMatch(want, tr.type) && !trayInNozzleScope(tr, scope));
        if (otherSideHas) {
          e.message = `文件用料「${want}」本机有，但不在本单喷嘴的料路上——${nozzleScopeText(scope)}——拒收（在切片器里把实体改派到另一喷嘴重新导出，或换料）`;
        }
      }
      throw e;
    }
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
        guardManual(pt);
        entries.push({ ams_id: pt.amsId, slot_id: pt.trayId }); // 指定即权威——不做颜色降级播报
      } else if (filaments && filaments[i]) {
        entries.push(mapFilament(filaments[i], i));
      } else if (i === 0) {
        // v214：同款盲默认修正（见下方 else 分支注释）——按单据材料取同型槽，不盲指 {0,0}
        const want0 = String((task && task.materialType) || '').trim();
        const same0 = want0 ? pool.filter((t) => materialMatch(want0, t.type) !== false) : [];
        const pick0 = same0[0] || pool[0] || null;
        entries.push(pick0 && Number.isInteger(pick0.amsId) && Number.isInteger(pick0.trayId)
          ? { ams_id: pick0.amsId, slot_id: pick0.trayId }
          : scopeBlindDefault(scope));
      }
    }
  } else if (task.prefTray && Number.isInteger(task.prefTray.amsId) && Number.isInteger(task.prefTray.trayId)) {
    const pref = task.prefTray;
    guardManual(pref);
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
    // v214（12-23 台账实锤：H2D 10 条决策被盲映射到特种槽——曼波「一堆泄露到特种槽」实据）：
    // 旧默认盲指 {ams_id:0, slot_id:0}=H2D 的特种隔离槽 AMS 0（PETG 特种料）——纯 .gcode
    // 单（无用料清单）全吃这个默认，PLA/PETG 单被指到特种槽=耗材泄露。改为按单据材料
    // 从候选池取第一个同型槽（候选池已排除特种槽 v124/外挂不可用 v203）；无候选退池首
    // （特种槽已被池排除，池首不会是特种槽）。v223：候选池=本单喷嘴料路上的池。
    const want = String((task && task.materialType) || '').trim();
    const sameMat = want
      ? pool.filter((t) => materialMatch(want, t.type) !== false)
      : [];
    const pick = sameMat[0] || pool[0] || null;
    if (pick && Number.isInteger(pick.amsId) && Number.isInteger(pick.trayId)) {
      entries.push({ ams_id: pick.amsId, slot_id: pick.trayId });
    } else {
      entries.push(scopeBlindDefault(scope));
    }
  }
  // v213（12-23 H2D 外挂喂料泄露同日第二实案，曼波「以前都这样打」实锤的识别/分发流错误）：
  // project_settings 声明的料可能多于板子实际用料（第二丝常是残留声明）。固件会给
  // ams_mapping 未覆盖的声明料**自选料源**——003 第二声明料 PETG 未映射 → 固件自选
  // 外挂 PETG-CF 喂料（打废）；历史件第二声明料是 PLA、落到 PLA 外挂无害所以从未暴露
  // （X1C「泄露命中 PETG-CF」旧案疑同族）。修=映射表覆盖全部声明料：超出的声明料
  // **跟随首条槽位**（板子不消费它们，只为堵死固件自选空间；同槽=零额外换料动作）。
  // 耗材隔离=底层不变量（曼波 12-23 裁决）。
  const projDecls = fileMeta && Array.isArray(fileMeta.projectFilaments) ? fileMeta.projectFilaments : null;
  if (projDecls && projDecls.length > entries.length && entries[0]) {
    for (let i = entries.length; i < projDecls.length; i++) {
      entries.push({ ams_id: entries[0].ams_id, slot_id: entries[0].slot_id });
    }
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

/** fetch 系错误的人话展开（v194）：undici 把真因藏在 err.cause——只透传 message 会
 *  留下光秃秃的 "fetch failed"，运维既不知道是 DNS/断网/超时也不知道下一步干嘛 */
function describeFetchError(err) {
  const cause = err && err.cause && (err.cause.code || err.cause.message)
    ? `（底层原因：${err.cause.code || err.cause.message}）`
    : '';
  return `${String((err && err.message) || '未知错误')}${cause}`;
}

/** 按任务来源取切片/模型文件 buffer。
 *  v194 错误人话化：裸 "fetch failed" / "ENOENT: no such file..." 直接进重试链与群播卡，
 *  人工看不出因果——统一包一层中文说明（原 message 保留在括号内）。改写用的是
 *  **同对象改 message 后重抛**而非 new Error：err.rejection / err.noRetry / err.storageOffline
 *  等结构化标记是分发链终局判据（拒收直落取消/noRetry 跳重试/存储熔断），new Error 会全丢。 */
async function loadTaskFile(task) {
  if (isApprovalTask(task)) {
    try {
      return await downloadApprovalAttachment(task.fileToken, task.fileName);
    } catch (err) {
      // 审批附件是一次性时效凭证（飞书侧过期即 4xx/fetch 失败），历史放弃单重试必撞——
      // 说清「附件过期」而非笼统 fetch failed，人工才知道出路是本地副本定位或重新提交
      err.message = `飞书审批附件下载失败（${describeFetchError(err)}）——审批附件有时效，过期后无法重新下载；本地有副本的放弃池单可由运维台恢复时自动定位`;
      throw err;
    }
  }
  if (isLocalTask(task)) {
    try {
      return await fs.promises.readFile(task.filePath);
    } catch (err) {
      err.message = `本地源文件读取失败（${task.filePath ? `路径 ${task.filePath}` : '任务未记录文件路径'}：${err.code || err.message}）`;
      throw err;
    }
  }
  try {
    return await downloadFile(task.fileToken);
  } catch (err) {
    err.message = `飞书云文件下载失败（${describeFetchError(err)}）`;
    throw err;
  }
}

// ============================================================
// v194 本地源文件内容级校验定位（放弃池恢复兜底）
//
// 背景（R20261219-008 放弃池躺单）：上传目录的文件是 multer 落盘原件，但历史单据
// 可能缺 filePath 键 / filePath 指向的文件被清理或误删——放弃池恢复（manualDispatch）
// 与自动重试拿不到文件就炸裸 ENOENT。此组函数按「尺寸+扩展名+文件头」三重校验
// 在 UPLOAD_DIR 里为这类单定位唯一可信副本。
// 硬纪律：定位失败/命中不唯一一律明确报错——**绝不静默用错文件**（打错文件=废件）。
// ============================================================

/** 头部字节可打印率（文本类格式的宽松判据）：gcode/obj 是纯文本，头部混入大量
 *  二进制乱码的同尺寸撞车文件在此被排除 */
function _printableRatio(buf) {
  let n = 0;
  for (let i = 0; i < buf.length; i++) {
    const c = buf[i];
    if (c === 9 || c === 10 || c === 13 || (c >= 32 && c < 127)) n++;
  }
  return buf.length ? n / buf.length : 0;
}

/**
 * 文件头 magic 校验（内容级校验核心，v194）：候选文件的头部字节是否符合其扩展名
 * 声称的格式。判据与提交口白名单（shared.js MODEL_EXT_RE）对齐——不认识的扩展名
 * 一律 false（fail-closed：无把握不定位，绝不拿「只比尺寸」的弱判据放行）。
 * @param {Buffer} headBuf  文件头部字节（调用方预读，至少 84 字节做 STL 二进制自洽判定）
 * @param {string} fileName 单据文件名（取扩展名）
 * @param {number} totalSize 文件总字节数（二进制 STL 长度自洽：84 + 面数×50 === 总长）
 */
function fileMagicOk(headBuf, fileName, totalSize) {
  const buf = Buffer.isBuffer(headBuf) ? headBuf : null;
  if (!buf || buf.length === 0) return false;
  const ext = path.extname(String(fileName || '')).toLowerCase();
  if (ext === '.step' || ext === '.stp') {
    // STEP 是明文标准：ISO-10303-21; 头（008 实证 .step 副本即此头）——随机字节
    // /异格式同尺寸撞车在此露馅
    return /^ISO-10303-21\s*;/.test(buf.toString('latin1').slice(0, 32).trimStart());
  }
  if (ext === '.stl') {
    if (buf.toString('latin1').slice(0, 5).toLowerCase() === 'solid') return true; // ASCII STL
    // 二进制 STL 自洽：80 头 + 4 字节面数 + 面数×50 === 总长（尺寸与声明互相印证）
    if (buf.length >= 84 && Number.isFinite(totalSize)) {
      const faces = buf.readUInt32LE(80);
      return 84 + faces * 50 === totalSize;
    }
    return false;
  }
  if (ext === '.3mf') {
    // 3mf = ZIP 容器，PK\x03\x04 局部文件头
    return buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
  }
  if (ext === '.obj') {
    return _printableRatio(buf.slice(0, 128)) >= 0.95;
  }
  if (ext === '.gcode' || ext === '.g') {
    return _printableRatio(buf.slice(0, 256)) >= 0.95;
  }
  // .gx（FlashPrint 私有二进制封装）无仓库内实证的 magic 判据——不臆造判头规则，
  // fail-closed 拒绝参与定位（定位不到会给人话错误，人工核对），防「只比尺寸」放行
  return false;
}

/**
 * 内容级校验定位本地副本（v194）：在 uploadDir 里为缺路径/文件丢失的单找**唯一**可信源文件。
 * 三重判据（全部满足才算候选）：①字节数与单据 fileSize 精确一致 ②扩展名一致
 * ③文件头 magic 合法。命中必须唯一——0 个或多个都是明确失败并给人话原因。
 * @param {{fileName:string, fileSize:number, uploadDir:string}} opts
 * @returns {{ok:boolean, path?:string, reason?:string, message:string, candidates:string[]}}
 */
function locateLocalCopy({ fileName, fileSize, uploadDir }) {
  const size = Number(fileSize);
  if (!fileName || !Number.isFinite(size) || size < 0) {
    return { ok: false, reason: 'bad-input', message: '单据缺 fileName/fileSize 凭证，无法安全定位本地副本', candidates: [] };
  }
  let names;
  try {
    names = fs.readdirSync(uploadDir);
  } catch {
    return { ok: false, reason: 'dir-missing', message: `上传目录不可读（${uploadDir}）`, candidates: [] };
  }
  const ext = path.extname(fileName).toLowerCase();
  const candidates = [];
  for (const name of names) {
    const p = path.join(uploadDir, name);
    let st;
    try { st = fs.statSync(p); } catch { continue; } // 竞态消失的文件跳过
    if (!st.isFile()) continue;
    if (st.size !== size) continue; // 判据①：尺寸精确（同尺寸是必要条件，不唯一不充分）
    if (path.extname(name).toLowerCase() !== ext) continue; // 判据②：扩展名一致
    // 判据③：文件头 magic（防同尺寸异内容/随机字节撞车——008 恢复批的硬纪律）
    let head = Buffer.alloc(0);
    try {
      const fd = fs.openSync(p, 'r');
      try {
        head = Buffer.alloc(Math.min(512, st.size));
        fs.readSync(fd, head, 0, head.length, 0);
      } finally { fs.closeSync(fd); }
    } catch { continue; }
    if (!fileMagicOk(head, fileName, st.size)) continue;
    candidates.push(p);
  }
  if (candidates.length === 1) {
    return { ok: true, path: candidates[0], message: '唯一命中（尺寸+扩展名+文件头三重校验通过）', candidates };
  }
  if (candidates.length === 0) {
    return {
      ok: false, reason: 'not-found', candidates,
      message: `上传目录中没有与「${fileName}」（${size} 字节）尺寸一致且文件头校验通过的候选文件`,
    };
  }
  return {
    ok: false, reason: 'ambiguous', candidates,
    message: `上传目录中有 ${candidates.length} 个与「${fileName}」（${size} 字节）同尺寸同格式的候选（${candidates.map((c) => path.basename(c)).join('、')}），无法确定哪个是本单源文件——请人工核对`,
  };
}

// v228（2026-12-28 曼波「我发现系统把所有件都认成了机端直打的…这个区分和识别对应都有问题」）：
// Bambu 全量校准（我们的 /calibrate full 指令触发固件自动校准）会由固件自行打印校准件
// `auto_cali_for_user_param.gcode` —— 它没走预约单、但**不是机端直打**（是系统/固件校准行为）。
// 此前它被当机端直打：登记 externalBusy、写 external-jobs 历史、完成置 external- 取件闸，
// 闸挂上后下一单提交/审批的状态机提示「上一单是机端直打件」/卡片显示「机端直打件」——
// 区分与对应全错。凡此文件名一律按**系统校准件**处理：不登记直打、不挂闸、不算上一单。
function isCalibrationPrint(file) {
  return /^auto_cali_for_user_param/i.test(String(file || '').trim());
}

/**
 * v233 机端直打特种槽误用监听（曼波令「对有 ams 的机器遇到机器端直接发的打印任务，在打印
 * 前 3 分钟要监听一下是否误用了特种槽耗材，遇到就熔断」）：
 * 机端原始报文 `print.mapping`（部分固件 `ams_mapping`）列出本任务用料槽位 id（0..3=AMS 槽，
 * 254/255=外挂虚拟位；实测 H2D/X1C 直接打印映射 [0]/[2] 与所用 AMS 槽一致）→ 映射成机队
 * 槽位名（AMS 0 / 外挂料盘·左…）后与特种槽隔离清单比对。纯函数便于单测。
 * @param {object} rawPrint 机端原始 print 域
 * @param {object} fleetPrinter 机队状态（含 ams 槽位清单）
 * @param {string[]} specialSlots 该机特种槽隔离清单（槽位名）
 * @returns {{hit:boolean, ids:number[], slotNames:string[], matched:string[]}}
 */
function directSpecialSlotHit(rawPrint, fleetPrinter, specialSlots) {
  const special = Array.isArray(specialSlots) ? specialSlots.map((s) => String(s)) : [];
  if (!special.length) return { hit: false, ids: [], slotNames: [], matched: [] };
  const p = (rawPrint && typeof rawPrint === 'object') ? rawPrint : {};
  const arr = Array.isArray(p.mapping) ? p.mapping
    : Array.isArray(p.ams_mapping) ? p.ams_mapping
    : Array.isArray(p.ams_mapping2) ? p.ams_mapping2 : [];
  const trays = (fleetPrinter && Array.isArray(fleetPrinter.ams)) ? fleetPrinter.ams : [];
  const ids = [];
  const slotNames = [];
  for (const raw of arr) {
    let id = null;
    if (raw && typeof raw === 'object') {
      const n = Number(raw.trayId ?? raw.tray_id ?? raw.id ?? raw.slot);
      id = Number.isFinite(n) ? n : null;
    } else {
      const n = Number(raw);
      id = Number.isFinite(n) ? n : null;
    }
    if (id === null) continue;
    ids.push(id);
    const t = trays.find((x) => x && !x.external && Number(x.trayId) === id)
      || trays.find((x) => x && x.external && Number(x.amsId) === id);
    const name = t && t.slot ? String(t.slot) : (id >= 0 && id < 100 ? `AMS ${id}` : null);
    if (name && !slotNames.includes(name)) slotNames.push(name);
  }
  const matched = slotNames.filter((n) => special.includes(n));
  return { hit: matched.length > 0, ids, slotNames, matched };
}

/**
 * v240 分发流水线分桶（曼波 01-01「管理系统 ui 继续设计和迭代 ui 并创造新功能落地」；纯函数，
 * GET /api/dispatch/pipeline 与单测共用——输入全部是快照形状，不依赖 dispatcher 实例）。
 *   queue[]        = getQueueSnapshot() 元素：assignedPrinter=机名、holdAt=被取件闸挡住的挂闸时刻、enqueuedAt
 *   printing[]     = getPrintingSnapshot() 元素（printer=机名）
 *   holds[]        = listReceiptHold() 元素（printerId、recordId）；holdAt=Map(printerId→挂闸时刻 ms)
 *   visualPending[]= 等（人工/视觉）确认的 recordId 数组
 *   fleet[]        = getApiStates() 元素（id/name/stateStale/holdAutoReleaseMs）
 *   storageHold[]/givenUp[] = 存储滞留 / 放弃池清单（只计数）
 * 阻塞归因优先级（一单只落一个原因，取最靠前的那道闸）：被取件闸挡（holdAt）> 指定机离线 >
 *   指定机在打 > 等视觉确认 > 排队中。未指定机的单只可能落「等视觉确认/排队中」。
 * 时间口径：waitedMin/autoReleaseInMin 缺时间戳一律 null（不得用 0 顶替——0 会被读成「刚开始等」）。
 */
function pipelineStages(input = {}) {
  const now = Number(input.now) > 0 ? Number(input.now) : Date.now();
  const arr = (v) => (Array.isArray(v) ? v : []);
  const queue = arr(input.queue);
  const printing = arr(input.printing);
  const holds = arr(input.holds);
  const visualPending = arr(input.visualPending).map(String);
  const fleet = arr(input.fleet);
  const holdAtMap = input.holdAt instanceof Map ? input.holdAt : new Map();
  const mins = (ms) => (Number.isFinite(ms) && ms > 0 ? Math.max(0, Math.round((now - ms) / 60000)) : null);

  const printingByPrinter = new Map();
  for (const p of printing) {
    const name = String((p && p.printer) || '');
    if (name && !printingByPrinter.has(name)) printingByPrinter.set(name, p);
  }
  const holdByPrinterId = new Map();
  for (const h of holds) if (h && h.printerId != null) holdByPrinterId.set(String(h.printerId), h);
  const fleetByName = new Map();
  for (const f of fleet) if (f && f.name != null) fleetByName.set(String(f.name), f);

  const stuck = [];
  let waitingHold = 0;
  for (const q of queue) {
    const rec = q || {};
    const recordId = rec.recordId != null ? String(rec.recordId) : '';
    const assigned = rec.assignedPrinter ? String(rec.assignedPrinter) : null;
    const fp = assigned ? fleetByName.get(assigned) : null;
    let blocking = '排队中';
    if (rec.holdAt) {
      const hold = fp ? holdByPrinterId.get(String(fp.id)) : null;
      blocking = `取件闸(${hold && hold.recordId != null ? hold.recordId : '上一单'})`;
      waitingHold++;
    } else if (assigned) {
      if (!fp || fp.stateStale) blocking = '机离线';
      else if (printingByPrinter.has(assigned)) blocking = `机在打(${assigned})`;
      else if (visualPending.includes(recordId)) blocking = '等视觉确认';
    } else if (visualPending.includes(recordId)) {
      blocking = '等视觉确认';
    }
    stuck.push({
      applicationNo: rec.applicationNo != null ? rec.applicationNo : null,
      recordId: rec.recordId != null ? rec.recordId : null,
      fileName: rec.fileName != null ? rec.fileName : null,
      applicant: rec.applicant != null ? rec.applicant : null,
      assignedPrinter: assigned,
      isUrgent: !!rec.isUrgent,
      holdAt: Number.isFinite(rec.holdAt) && rec.holdAt > 0 ? rec.holdAt : null,
      waitedMin: mins(rec.enqueuedAt),
      blocking,
    });
  }
  // 等时长降序；无时间戳的排最后（彼此保持原顺序）
  stuck.sort((a, b) => (a.waitedMin == null ? (b.waitedMin == null ? 0 : 1) : (b.waitedMin == null ? -1 : b.waitedMin - a.waitedMin)));

  const holdRows = holds.map((h) => {
    const pid = h && h.printerId != null ? String(h.printerId) : '';
    const fp = fleet.find((f) => f && String(f.id) === pid) || null;
    const sinceMs = Number.isFinite(holdAtMap.get(h && h.printerId)) ? holdAtMap.get(h && h.printerId) : null;
    const autoMs = fp && Number.isFinite(fp.holdAutoReleaseMs) && fp.holdAutoReleaseMs > 0 ? fp.holdAutoReleaseMs : null;
    let autoReleaseInMin = null;
    if (autoMs && sinceMs) autoReleaseInMin = Math.max(0, Math.ceil((autoMs - (now - sinceMs)) / 60000));
    return {
      printerId: h && h.printerId != null ? h.printerId : null,
      printer: fp ? fp.name : null,
      recordId: h && h.recordId != null ? h.recordId : null,
      since: sinceMs,
      heldMin: mins(sinceMs),
      autoReleaseMs: autoMs,
      autoReleaseInMin,
    };
  });

  return {
    stages: {
      queued: queue.length,
      waitingHold,
      waitingVisual: visualPending.length,
      printing: printing.length,
      receiptHold: holds.length,
      givenUp: arr(input.givenUp).length,
      storageHold: arr(input.storageHold).length,
      offlinePrinters: fleet.filter((f) => f && f.stateStale).length,
    },
    printing,
    holds: holdRows,
    stuckTop: stuck.slice(0, 5),
  };
}

module.exports = {
  parseHmsTs,
  freshHmsCount,
  isHumanCancelFailReason,
  isMachineCancelRawStatus,
  isCalibrationPrint,
  directSpecialSlotHit,
  HUMAN_STOP_TTL_MS,
  brandForFile,
  brandForFileWithMeta,
  ffDialogBlockPrinter,
  ffDialogBlockError,
  isEngineeringTask,
  staleThresholdMs,
  isApprovalTask,
  isLocalTask,
  isMirrorTask,
  buildLocalTask,
  parseTaskColors,
  trayAllowed,
  trayPreferred,
  candidateTrays,
  nozzleFeedScope,
  trayInNozzleScope,
  nozzleScopeText,
  taskFeedChannel,
  amsSpentPauseNote,
  parseHexColor,
  colorDistance,
  hexToRgb,
  materialMatch,
  extruderBindingConflict,
  MATERIAL_TYPE_SENTINELS,
  materialTypeSentinel,
  materialCover,
  autoMapEntry,
  buildAmsMapping,
  loadTaskFile,
  fileMagicOk, // v194：文件头 magic 校验（内容级定位判据③，单测覆盖）
  locateLocalCopy, // v194：内容级校验定位本地副本（放弃池恢复兜底）
  pipelineStages, // v240：分发流水线分桶（GET /api/dispatch/pipeline）
};
