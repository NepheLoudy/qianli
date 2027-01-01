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
// D 线拆分第一步（2026-12-05）：纯函数层抽到 ./dispatch/pure（零真机依赖——require
// 链不再经 dispatcher 顶层 manager 连真机；轻量消费方/单测可单独 require pure.js）。
// 函数体逐字迁移，此处解构保号：调用点零改动，module.exports re-export 不变。
const {
  parseHmsTs,
  freshHmsCount,
  isHumanCancelFailReason,
  isMachineCancelRawStatus,
  isCalibrationPrint,
  directSpecialSlotHit,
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
  taskFeedChannel,
  amsSpentPauseNote,
  parseHexColor,
  colorDistance,
  hexToRgb,
  materialMatch,
  extruderBindingConflict,
  MATERIAL_TYPE_SENTINELS,
  buildAmsMapping,
  ffDialogBlockPrinter,
  ffDialogBlockError,
  loadTaskFile,
} = require('./dispatch/pure');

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
      // v170o（全量体检 P0-1 实锤）：feishuOpenId（ou_xxx）形态的入参直接直发——
      // 此前 notifyReviewersDm 把 openId 当 userId 传进来，getUserById 按 u-<hex> 查表
      // 永远查不到 → 静默 return：v170c/f/i 及灰区升级链的管理员 DM **全部假触达**
      //（上线以来真人零收到）。openId 直发跳过查表；userId 路径保持原语义。
      if (String(userId).startsWith('ou_')) {
        const { sendTextToUser } = require('../feishu/bot');
        const dmPayload = { openId: userId, text: `${text}\n—— 打印预约机器人` };
        if (require('../utils/quietHours').gatePayload('dm-text', dmPayload, label)) return;
        sendTextToUser(dmPayload.openId, dmPayload.text).catch((err) =>
          console.warn(`[DM] ${label} 发送失败:`, err.message));
        return;
      }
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

/**
 * reviewer/admin 群体 DM（v170c 曼波问「机器在卡这种提醒为什么没有私信」）：
 * 机器级异常（FAILED 挂态空转/排队单等待恢复）只有日志+广场事件流——群和 DM 都没到，
 * 没人盯着页面就没人知道（A1mini/P1S 双挂实案：卡了半天无人收到任何私信）。
 * 对齐 v161a 灰区升级链口径「人工链断了必须有人被叫醒」。最多 3 人防刷屏；
 * 节流由调用方负责（本函数只管触达）。
 */
function notifyReviewersDm(text, label = 'dm-reviewers') {
  setImmediate(() => {
    try {
      const reviewerIds = (require('./authStore').listUsers() || [])
        .filter((u) => (u.role === 'reviewer' || u.role === 'admin') && u.feishuOpenId)
        .map((u) => u.feishuOpenId);
      if (!reviewerIds.length) {
        console.warn(`[DM] ${label} 无可通知的 reviewer/admin（未绑飞书）——仅日志/广场可见`);
        return;
      }
      for (const rid of reviewerIds.slice(0, 3)) notifyUserDm(rid, text, label);
    } catch (err) {
      console.warn(`[DM] ${label} 名单组装失败:`, err.message);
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
  // v170b（曼波贴图实锤「播报不明不白」双重毛病）：①旧实现把卡片文本化只取
  // elements[0]——缺料提醒只剩标题行，缺什么料/哪台机/处理指引全截掉；②msg_type:text
  // 不渲染 markdown，`**` 裸露。改走 bot.sendMessage 卡片通道（fetch 原生 https+
  // markdown 渲染+全 elements 保留），字符串 card 包 buildTextCard（name 当标题）。
  // v170a 的 http/https 手工分流随之退役（sendMessage 内 fetch 处理+非0码如实抛错）。
  try {
    const hasContent = typeof card === 'string'
      ? Boolean(String(card).trim())
      : Boolean(card && Array.isArray(card.elements) && card.elements.length);
    if (!hasContent) return;
    const now = Date.now();
    if (!announce._throttle) announce._throttle = new Map();
    const last = announce._throttle.get(name);
    if (last && now - last < 30 * 60 * 1000) return; // 同名 30min 节流
    announce._throttle.set(name, now);
    if (announce._throttle.size > 200) announce._throttle.clear();
    const webhook = targetUrl || process.env.PRINTER_ALERT_WEBHOOK_URL || process.env.BOT_WEBHOOK_URL;
    if (!webhook) return;
    const cardObj = typeof card === 'string'
      ? require('../feishu/bot').buildTextCard(name, String(card))
      : card;
    require('../feishu/bot').sendMessage(cardObj, webhook)
      .then(() => console.log(`[简报] 已发：${name}`))
      .catch((err) => {
        console.warn(`[简报] ${name} 发送失败:`, err.message);
        if (typeof onError === 'function') { try { onError(err); } catch { /* 回调自身不炸通道 */ } }
      });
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
      // v240：sendMessage 未配置 webhook 时返回 null（跳过发送）——此前照打「已发」，测试/无钩子环境日志撒谎
      .then((sent) => console.log(sent === null
        ? `[报错群播] 未配置 webhook，跳过：${printerName} ${String(reason || '').slice(0, 60)}`
        : `[报错群播] 已发 3D 打印群：${printerName} ${String(reason || '').slice(0, 60)}`))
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
    // v167：v128 与门 releaseGate Map 已退役（零写入点死 Map，详见 dispatch/acceptance.js 留痕）
    this.pickupCodes = new Map(); // 取件码 → {recordId, printerId, expiresAt}（内存态）
    // v112 存储熔断（曼波令「553 自动熔断」）：553+sdcard=false=机端存储掉挂载（U 盘被拔/
    // 卡掉挂，X1C 11-08 与 H2D 11-15 两案）——该机停派直至 sdcard 恢复（热插回/重启），
    // 防后续单子排队陪葬重试。printerId → {at, recordId}。内存态：服务重启自然清零
    // （重启后首轮上传探测就是恢复验收），sdcard 恢复也会被 sweepStorageHold 主动解除
    this.storageHold = new Map();
    this._lastBaseSnaps = new Map(); // v130：printerId → 最近「板上件」基准照路径（completeTask 拍摄）
    // v233：机端直打前 3 分钟特种槽误用监听（printerId → {timer, startedAt, windowMs, file}）
    this._directSpecialWatches = new Map();
    this._baselineCandidate = null; // v171b：候选基准（判空摘闸登记→10min 复核过守卫才入库；随档）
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
    this.maintenanceMode = Boolean(process.env.DISPATCH_MAINTENANCE === '1'); // v217 维护模式总闸（曼波 12-24 令「先不打印了」）——冻结自动派单，视觉修复验证期间队列只进不出
    this.dispatching = new Set(); // 正在分发中的 printerId（人工指定 vs 自动匹配互斥闸门；
                                  // 刻意不持久化——崩溃后清零重新评估，残留锁才危险）
    this.timer = null;
    this.saveTimer = null;        // 落盘防抖
    this.exitHooked = false;     // 进程退出冲刷只挂一次
    this.queueSweepTimer = null;  // 队列兜底推进定时器（事件缺失时防卡死）
    this.visualWatchTimer = null; // v128：视觉轮询定时器（15 分钟）
    this.receiptTtlTimer = null;  // v99：取件闸 TTL 巡检定时器
  }

  // ============================================================
  // v165 gates 上下文（D 线拆分前置，acceptance.js 抽取的地基）：
  // 五闸 Map（receiptHold/receiptHoldAt/externalBusy/visualPending/_externalWatchState；
  // releaseGate v167 死代码清理退役）历史上在 8+ 个方法里成组增删——v130/v131b/v145 多次
  // 「三 Map 同步清」热修就是漏删事故（v163 轮1 visualPending 孤儿又是同族）。
  // 这里收敛为三个原子操作，**现有字段名保留**（119 处调用点零改动渐进迁移）：
  // 新代码一律走这三个方法；acceptance.js 拆分后整链搬迁不再散装。
  // ============================================================

  /**
   * v192：闪铸半死标**实时查询**（不复用 printer 对象上的快照字段）——
   * 分发链的 printer 来自 getAvailablePrinters()（printerStates 原始对象），
   * 而 halfDead 曾在 manager.getApiStates() 的派生层才附加 → 直接读对象拿到 undefined，
   * 会让「terminated && halfDead」双条件恒 false（真半死机永不熔断 = 把 v129 的
   * 确定性失败防线修没了）。此处直接问 client 拿当前值，单一真源是 client 上的
   * serviceHalfDead（只有轮询通道 /detail 不通才置位，v191 已把上传通道摘掉）。
   */
  _flashforgeHalfDead(printerId) {
    try {
      const client = printerManager.getClient(printerId);
      return Boolean(client && client.serviceHalfDead);
    } catch {
      return false; // 取不到就不熔断（宁可多重试，不误伤可重试的单）
    }
  }

  /** 挂闸（原子）：六闸一键置位——hold 是 external-xxx / recordId / manual-xxx */
  _gateSet(printerId, hold) {
    const pid = printerId;
    const prevRid = this.receiptHold.get(pid);
    // v163 D 线 P1：覆盖闸前清旧 rid 的视觉待核（孤儿防线，v161b/轮1 已在各点补，此处统一）
    // v178 P1（审查工位A）：覆盖闸同样清旧 rid 的取件码——原只做 visualPending 一半，
    // A 单持闸期间被 external-xxx 覆盖后 A 的码存活，迟到回码会照常消费并给可能已开打
    // 新任务的机器发 cleanPrintErrorOnPrinter（v145 注释自述的同款事故场景）
    if (prevRid && !String(prevRid).startsWith('external-')) {
      this.visualPending.delete(prevRid);
      this._clearPickupCodesFor(prevRid);
    }
    this.receiptHold.set(pid, hold);
    this.receiptHoldAt.set(pid, Date.now());
    this.externalBusy.delete(pid); // 新闸周期开始，旧的外部占用残留同步洗
    this._externalWatchState.delete(pid); // 轮询状态跨闸残留清（v145 防线统一）
    this.persistState();
    return prevRid;
  }

  /** 摘闸（原子）：六闸一键清除——调取件码/视觉放行/TTL/运维清闸都走这里 */
  _gateClear(printerId) {
    const pid = printerId;
    const rid = this.receiptHold.get(pid);
    this.receiptHold.delete(pid);
    this.receiptHoldAt.delete(pid);
    this.externalBusy.delete(pid);
    this._externalWatchState.delete(pid);
    if (rid && !String(rid).startsWith('external-')) {
      this.visualPending.delete(rid);
      this._clearPickupCodesFor(rid); // v163 C5：迟到回码防线统一在摘闸口
    }
    this.persistState();
    return rid;
  }

  /** 闸全景（只读快照）：验收链/调试/页面消费 */
  _gateSnapshot(printerId) {
    const pid = printerId;
    const rid = this.receiptHold.get(pid);
    return {
      hold: rid || null,
      holdAt: this.receiptHoldAt.get(pid) || null,
      kind: rid ? (String(rid).startsWith('external-') ? 'external' : String(rid).startsWith('manual-') ? 'manual' : 'record') : null,
      externalBusy: this.externalBusy.get(pid) || null,
      watchState: this._externalWatchState.get(pid) || null,
    };
  }

  // ===== v233 机端直打前 3 分钟特种槽误用监听（曼波令）=====
  // 素材：机端直接发起的打印（Bambu Studio / 屏幕再次打印）不走系统映射，可能把「特种槽
  // 隔离槽」的占位料当普通料用掉（特种槽只能走预约指定通道）。开打后开始准备阶段（前 3 分钟）
  // 持续读原始报文 print.mapping → 映射槽位名 → 与 specialSlotsStore 比对；命中即熔断停机。
  _startDirectSpecialWatch(printer) {
    try {
      const pid = Number(printer && printer.id);
      if (!Number.isFinite(pid)) return;
      if (!this._directSpecialWatches) this._directSpecialWatches = new Map();
      const old = this._directSpecialWatches.get(pid);
      if (old && old.timer) clearInterval(old.timer);
      const st0 = printerManager.getPrinterState(pid) || {};
      // 仅 AMS 机：机队状态有非外挂 AMS 槽位（P1/X1/H2D/A1 带 AMS；闪铸/无料站跳过）
      const hasAms = Array.isArray(st0.ams) && st0.ams.some((t) => t && !t.external);
      if (!hasAms) return;
      const windowMs = Number(process.env.DIRECT_SPECIAL_WATCH_MS || 3 * 60 * 1000);
      const pollMs = Math.max(1000, Number(process.env.DIRECT_SPECIAL_POLL_MS || 3000));
      const startedAt = Date.now();
      const file = String((this.externalBusy.get(pid) || {}).file || st0.subtaskName || '');
      const tick = () => {
        try {
          if (Date.now() - startedAt > windowMs) { this._stopDirectSpecialWatch(pid, 'watch-window-ended'); return; }
          const eb = this.externalBusy.get(pid);
          if (!eb) { this._stopDirectSpecialWatch(pid, 'direct-ended'); return; }
          if (eb.specialSlotFused) { this._stopDirectSpecialWatch(pid, 'fused'); return; }
          const st = printerManager.getPrinterState(pid) || {};
          const gc = String(st.gcodeState || '').toUpperCase();
          if (['IDLE', 'FINISH', 'FAILED'].includes(gc)) { this._stopDirectSpecialWatch(pid, 'not-running'); return; }
          const fleet = printerManager.getApiStates().find((p) => String(p.id) === String(pid)) || st;
          const special = require('./specialSlotsStore').get(fleet.name || st.name);
          if (!special.length) return; // 当前无特种槽隔离清单
          const dbg = printerManager.getPrinterDebug(pid);
          const rawPrint = (dbg && dbg.rawState && dbg.rawState.raw && dbg.rawState.raw.print) || null;
          if (!rawPrint) return;
          const res = directSpecialSlotHit(rawPrint, fleet, special);
          if (res.hit) this._fuseDirectSpecial(pid, st, eb.file || file, res);
        } catch (err) { console.warn('[分发] 机端直打特种槽监听异常:', err.message); }
      };
      const timer = setInterval(tick, pollMs);
      if (timer.unref) timer.unref();
      this._directSpecialWatches.set(pid, { timer, startedAt, windowMs, file });
      tick(); // 开打瞬间先查一次（报文已有 mapping 就不等下一拍）
    } catch (err) { console.warn('[分发] 启动机端直打特种槽监听失败:', err.message); }
  }

  _stopDirectSpecialWatch(pid, reason) {
    try {
      if (!this._directSpecialWatches) return;
      const key = Number(pid);
      const w = this._directSpecialWatches.get(key);
      if (!w) return;
      if (w.timer) { try { clearInterval(w.timer); } catch { /* 已清 */ } }
      this._directSpecialWatches.delete(key);
      if (reason && reason !== 'watch-window-ended') console.log(`[分发] 机端直打特种槽监听结束：printer=${key}（${reason}）`);
    } catch { /* 清理失败不阻塞 */ }
  }

  /** 命中特种槽误用 → 熔断停机（不占机；残板/异常由既有 external 收尾链挂闸） */
  _fuseDirectSpecial(pid, printer, file, res) {
    try {
      const key = Number(pid);
      const eb = this.externalBusy.get(key) || {};
      eb.specialSlotFused = true;
      eb.specialSlotHits = (res && res.matched) || [];
      this.externalBusy.set(key, eb);
      this._stopDirectSpecialWatch(key, 'fused');
      const pname = (printer && printer.name) || `printer=${key}`;
      const hits = ((res && res.matched) || []).join('、') || ((res && res.slotNames) || []).join('、');
      console.warn(`[分发] ⛔ 机端直打误用特种槽熔断：${pname}「${file || '未知文件'}」用到特种隔离槽 ${hits}——已下发停止（特种槽仅限预约指定通道）`);
      try { this._logExternalJob(pname, file, `fuse:special-slot:${hits}`, Date.now()); } catch { /* 留档失败不阻塞 */ }
      try { plaza.append({ event: '特种槽误用熔断', title: `⛔ ${pname} 机端直打「${file || '未知文件'}」误用特种槽 ${hits}——已自动停机熔断（特种槽只能走预约指定通道）` }); } catch { /* 播报失败不阻塞 */ }
      try { notifyReviewersDm(`⛔ 机端直打熔断：${pname} 机端直打「${file || '未知文件'}」前 3 分钟监听发现用了特种隔离槽（${hits}）——系统已下发停机，请到现场确认机器状态与耗材。`); } catch { /* DM 失败不阻塞 */ }
      const tryStop = (retries) => {
        printerManager.stopPrintOnPrinter(key).catch((err) => {
          console.error(`[分发] 机端直打特种槽熔断停机失败（${pname}）: ${err.message}${retries > 0 ? '——3s 后重试' : ''}`);
          if (retries > 0) setTimeout(() => tryStop(retries - 1), 3000);
        });
      };
      tryStop(1);
    } catch (err) { console.warn('[分发] 机端直打特种槽熔断异常:', err.message); }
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
    // v99 取件闸巡检（v170 重语义：TTL 自动放行退役——闸挂置超阈值只做滞留升级叫人，
    // 收尾权全权移交视觉链：确认/取件码/发单验收/复查/灰区升级，判空即摘绝不静默放行）
    // v112 存储熔断解除巡检同节奏：熔断机器 sdcard 恢复 → 自动解除+恢复队列
      if (!this.receiptTtlTimer) {
      this.receiptTtlTimer = setInterval(() => {
        try { this.sweepReceiptHoldTtl(); } catch (err) { console.error('[分发] 取件闸巡检失败:', err.message); }
        try { this.sweepStorageHold(); } catch (err) { console.error('[分发] 存储熔断解除巡检失败:', err.message); }
        try { this.sweepVisualPending(); } catch (err) { console.error('[分发] 视觉待核巡检失败:', err.message); }
        try { this._sweepExternal(); } catch (err) { console.error('[分发] 外部占用对账失败:', err.message); }
        try { this.sweepChamberLights(); } catch (err) { console.error('[灯巡检] 失败:', err.message); }
        // v171b 候选基准复核（10min 节奏同档）：判空候选到期现拍重判，绿才入库
        // v171w（曼波裁决 2026-12-08「不要自动重采，换更高级的视觉方法」）：自动重采
        // 闭环整体退役，候选复核器停用——_baselineCandidate 仅作登记留痕不消费；
        // 判空摘闸自校准链语义改为「摘闸照旧+候选登记（不 commit）」。无参照判定
        // （本征特征法）另起 v172 批落地后，基准比对整体降级为旁证
        // this.sweepBaselineCandidate().catch((err) => console.error('[分发] 候选基准复核失败:', err.message));
        this.sweepGivenUpDialogRecovery().catch((err) => console.error('[分发] 弹窗恢复轮询失败:', err.message));
        // v215（曼波令「耗材标签状态应当与耗材存在状态同步」）：特种槽同步巡检——
        // 槽被取出（机端 type 空连续两轮确认）自动洗掉特种标记（空槽顶标记=新材料被隔离）。
        try { this.sweepSpecialSlotSync(); } catch (err) { console.error('[特种槽同步] 失败:', err.message); }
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
      this.reconcile().catch((err) =>
        console.error('[分发] 首轮对账失败（重启自愈未执行——幽灵在册/丢失回执需人工核对）:', err.message)
      );
      console.log(`[分发] 引擎已启动（对账间隔 ${config.dispatch.reconcileMinutes} 分钟）`);
    }
    this.bindPrinterEvents();
    // 启动即匹配一轮（2026-09-17）：审批直连分支此前提前 return，重启恢复的队列
    // 滞留不触发匹配；matching 串行闸防重入，重复触发幂等
    this.trigger('restore');
  }

  bindPrinterEvents() {
    printerManager.on('jobEvent', ({ printer, event, prevState, rawStatus }) => {
      // v221：任务变迁=固件必然回零/改 Z（开打前的 G28）——该机 Z 残留账作废
      // （残留账只描述「上次升板归位失败后停在原地」，机器一动就不再成立）
      try {
        if (this._zResidual && this._zResidual.size && this._zResidual.has(Number(printer.id))) {
          this._zResidual.delete(Number(printer.id));
          this.persistState();
        }
      } catch { /* 账本异常不阻塞事件链 */ }
      // v181：打印事件进录像归档索引（print-start/print-end——协作者按窗口对齐录像段）
      if (event === 'start' || event === 'finish') {
        try {
          // v221：修死链——本文件位于 src/services/ 下，v181 拆分时写成 './services/visualRecorder'
          // → 自上线起每次事件落档都抛 Cannot find module（error 日志实锤），录像索引事件流一直缺失
          require('./visualRecorder').recordEvent(printer.name || printer.id, `print-${event}`, { event, gcodeState: rawStatus && rawStatus.print && rawStatus.print.gcode_state });
        } catch (err) { console.warn('[录像索引] 事件落档失败（不阻塞）:', err.message); }
      }
      // v205（P1-2 补链，C 域审查实锤「clear 无生产调用方」）：**打印成功启动 = 供料通道已验证可用**
      // → 清该机的「外挂盘不可用」登记。头注承诺的「恢复即清」此前无实现 → 人工装完料后
      // 该机仍被预拦 2h（TTL），下一单白等。修法：开打成功即清（供得上料=外挂盘可用）。
      // v221 收窄（12-25 X1C 三连单实案）：只有**本单映射用到外挂盘**才证明外挂可用——
      // 007 从 AMS 2 喂料开打即清了 006（CF 外挂断料熔断）留下的登记 → X1C 立刻回到
      // 「单喷嘴只看外挂」，下一张非 CF 单又被「无同材料有料槽」拒收（005 同款周期性复发）。
      // （v222c 起单喷嘴机按机器装载态二态二选一：外挂料在挤出机才只看外挂，无装载=AMS 态
      //   只看 AMS——上面这条「AMS 开打即清登记 → 回到只看外挂 → 非 CF 单被拒」的复发链
      //   不再成立；本处收窄本身仍成立：只有本单走外挂才证明外挂可用。）
      if (event === 'start') {
        try {
          const spool = require('./spoolUnavailable');
          if (spool.isUnavailable(printer.name)) {
            const tStart = this.printing.get(printer.id);
            const usedExt = !tStart // 机端直打：通道未知，维持原「开打即清」语义
              || (Array.isArray(tStart.amsMapping2) && tStart.amsMapping2.some((e) => Number(e && e.ams_id) >= 254));
            if (usedExt) {
              spool.clear(printer.name);
              console.log(`[外挂盘] ${printer.name} 开打成功（本单走外挂供料，通道已验证）→ 清「外挂盘不可用」登记，下一单恢复可选该外挂盘`);
            } else {
              console.log(`[外挂盘] ${printer.name} 本单走 AMS 供料——不证明外挂盘可用，「外挂盘不可用」登记保留（TTL 到期或走外挂开打成功才清）`);
            }
          }
        } catch (err) {
          console.warn('[外挂盘] 登记清理失败（不阻塞）:', err.message);
        }
      }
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
        } else if (isCalibrationPrint(printer.subtaskName)) {
          // v229：系统校准打印结束——自动 G28 归零复位 Z 起点（校准会把 Z 停在非标准高度 →
          // 定高拍摄构图漂偏 → 空板假阳性卡闸）；校准要求空板，此窗口归零无撞件风险
          this._restoreZAfterCalibration(printer).catch((err) =>
            console.warn('[视觉] 校准后自动归零异常:', err.message));
        }
      } else if (event === 'paused') {
          // v240（01-01 生产实锤：我方 API 发的 pause 被 jobEvent 播成「机端自动暂停：HMS 未知」进群、DM 积压）：
          // 本系统自己下发的暂停（观察台/主界面按钮、脚本 API）不是机端故障——manager.pausePrintOnPrinter 记
          // selfPauseAt，这里 60s 窗口内命中的 paused 事件只留痕（日志+单据历史），不群播/不 DM「自动暂停」/
          // 不登记外挂盘/不走早期失败熔断（开打 5 分钟内 progress=0 的手动暂停此前会被熔断取消！）
          const selfPause = (() => { try { return printerManager.consumeSelfPause(printer.id); } catch { return null; } })();
          if (selfPause) {
            console.log(`[分发] ${printer.name} 手动暂停（${selfPause.by}，via ${selfPause.via}）——不按机端自动暂停处理`);
            if (task) storeSafe(() => reservationStore.appendHistory(task.recordId, `⏸ 手动暂停（${selfPause.by}）——界面/API 操作，恢复后继续`), 'paused-manual');
          } else {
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
          // v178 P1（审查工位D P1-1）：HMS 条目是 attr(段)+code 双字段——原只拼单值走
          // describeHmsDecimal，段被丢弃时 describeHms 查不到（0300-8015 断料形态 →
          // 0000-8015 miss → fallback 强拼 0200-8015 也 miss → null 播裸码「HMS 未知」，
          // C5P 暂停群播时序缝隙实案同源）。双字段形态直接 describeHms(attr, code) 精确
          // 命中；单字段才走十进制拆键
          let hmsDesc = null;
          let hmsKeyText = '';
          if (hmsVal > 0) {
            const hAttr = Number(hmsTail && hmsTail.attr) || 0;
            const hCode = Number(hmsTail && hmsTail.code) || 0;
            // v183 全码优先：attr 高 32 位真含模块号时拼 16 位四段全码查 FULL_HMS
            // （0C00-0100-0001-0004=LiDAR 镜头脏类——半截码查不到真正语义）；
            // 键文案用全码字符串；attr 高 16 位为 0（半截形态）返回 null 走旧逻辑
            hmsDesc = ec.describeHmsFull(hAttr, hCode);
            if (hmsDesc) hmsKeyText = ec.hmsFullCode(hAttr, hCode) || '';
            if (!hmsDesc && hAttr > 0 && hCode > 0) {
              hmsDesc = ec.describeHms(hAttr, hCode);
              if (hmsDesc) hmsKeyText = `${(hAttr & 0xffff).toString(16).padStart(4, '0')}-${(hCode & 0xffff).toString(16).padStart(4, '0')}`;
            }
            if (!hmsDesc) hmsDesc = ec.describeHmsDecimal(hmsVal);
          }
          // v155q（曼波令「c5p 的报错识别和播报机制也没有做」）：闪铸暂停走 errorCode 通道
          // （报文 E0163 字母数字串，/detail 原始字段）——此前只读拓竹 HMS/failReason，
          // 闪铸暂停永远「HMS 未知」。C5P 断料暂停 E0163 实锤（status:pause + errorCode）。
          const ffCode = String(printer.errorCode || '').trim();
          const ffDesc = ffCode ? ec.describeFlashforge(ffCode) : null;
          // v222b：断料码族 + 本单料路（计算上移到播报之前）——07FF 断料码是「挤出机侧没料」，
          // 外挂与 AMS 两路共用；AMS 态下（机器报无装载，candidateTrays 二态归 AMS）下发的
          // AMS 单也会以同一码暂停——料管已换到外挂但料还没填进去的半途态、或 AMS 槽真没料。
          // 播报文案与「外挂盘不可用」登记都必须带「本单走哪条道」：否则码表文案
          // 「外挂料盘耗材用尽」会把人引去查外挂盘，登记还会把通着的那路拉黑 2h（错上加错）。
          // v211（审查 A 域 P0 实锤：判据形状错配整链死路）：HMS 条目是 {attr,code} 双字段，
          // rawCode 若拿十进制/镜像值拼不出四段全码，isSpoolSpentCode 永不命中——用 hmsFullCode
          // 从 attr/code 拼真全码优先喂判据。判定失败按「非断料码/通道未知」降级，不阻塞暂停播报。
          let rawCode = '';
          let spoolCode = false;
          let feed = 'unknown';
          try {
            const fullCodeText = (hmsTail && Number(hmsTail.attr) > 0 && Number(hmsTail.code) > 0)
              ? (ec.hmsFullCode(Number(hmsTail.attr), Number(hmsTail.code)) || '')
              : '';
            rawCode = fullCodeText || hmsCode || printer.failReason || printer.printError || '';
            spoolCode = require('./spoolUnavailable').isSpoolSpentCode(rawCode);
            feed = taskFeedChannel(task && task.amsMapping2);
          } catch (err) {
            console.warn('[分发] 断料码/本单料路判定失败（按未知处理，不阻塞暂停播报）:', err.message);
          }
          let reasonLine;
          let actionLine;
          if (hmsDesc) {
            // v178 P1：键显示用真实 attr/code 双字段（原 hmsVal 拼值在双字段形态下是错键）
            const keyText = hmsKeyText || `${(hmsVal >>> 16).toString(16).padStart(4, '0')}-${(hmsVal & 0xffff).toString(16).padStart(4, '0')}`;
            reasonLine = `${hmsDesc.desc}（HMS ${keyText} / ${hmsCode}）`;
            actionLine = `——${hmsDesc.action}`;
            // v222b：本单走 AMS 的断料——断的不可能是外挂盘，码表文案与动作按实际料路改写
            const pauseNote = amsSpentPauseNote(spoolCode, feed);
            if (pauseNote) {
              reasonLine += pauseNote.reasonSuffix;
              actionLine = pauseNote.action;
            }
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
          // v204（12-23 曼波「双态隔离」裁决）：机端报「外挂料盘耗材用尽/未检测到」
          // （HMS 07FE/07FF-2000-0002-0001/0002）= **供料通道失效的实锤**——登记着料但机器送不出
          // （盘没插进机器 / 料传感器摆臂卡滞）。此时把该机外挂盘登记为不可用（TTL 内自动
          // 分发不再选它）——治 X1C R20261222-009 实案：AMS 三槽是普通 PETG、外挂登记 PETG-CF，
          // 单喷嘴互斥规则把池收窄到只剩外挂 CF → CF 单被确定性映射到送不出料的外挂盘 →
          // 开打 275 秒 PAUSE progress=0 → v159c 熔断当「文件级失败」取消（单白跑+料白耗）。
          // 关键：熔断的语义是「文件级失败」，而本例真因是**供料通道失效**——本条登记
          // 让下一单不再踩同一个坑（改走 AMS 或转人工），并把真因写进日志。
          // v222b：登记方向先看本单走哪条料路——07FF 断料码外挂与 AMS 两路共用（判据
          // fullCodeText/rawCode 与 feed 已上移到播报之前）。本单映射全走 AMS 时断的不可能是
          // 外挂 → 不登记外挂（否则把通着的那路拉黑 2h，错上加错）；机端直打/无在册任务通道
          // 未知，维持原登记语义。AMS 侧对称登记（本单走 AMS 断料 → 该槽/通道暂不可用）语义待裁决。
          if (spoolCode) {
            try {
              if (feed === 'ams') {
                console.warn(`[外挂盘] ${printer.name} 断料码 ${rawCode}，但本单映射走 AMS——不登记外挂盘（断的不是外挂；单 ${task.applicationNo || task.recordId}）`);
              } else {
                require('./spoolUnavailable').mark(printer.name, hmsDesc ? hmsDesc.desc : '外挂料盘耗材用尽/未检测到', String(rawCode));
              }
            } catch (err) {
              console.warn('[分发] 外挂盘不可用登记失败:', err.message);
            }
          }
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
            // v232（2026-12-29 H2D R20261229-006 实案，曼波「可以」）：可恢复暂停码（如 0500-808C
            // 打印板偏移/对齐检测假阳性——H2D AI 对齐检测板放正也会刹停，屏幕点「忽略并继续」即
            // 恢复）→ 机端 pause progress=0 是「等人点继续」不是文件级失败：**不得走早期失败熔断
            // 自动取消系统单**（原逻辑一律取消 → 用户看到单子莫名消失、机器空着）。保持 PAUSE
            // 等现场继续/恢复即可（暂停群播与 DM 已按码表给人话原因+动作）。
            const recoverablePause = Boolean(
              (hmsDesc && hmsDesc.recoverablePause === true)
              || Number(hmsVal) === 83918988
              || /^0500-?808c$/i.test(String(hmsCode || '').trim()),
            );
            if (recoverablePause) {
              console.log(`[分发] ⏸ ${printer.name} 可恢复暂停（${reasonLine}）——不触发早期失败熔断，单 ${task.applicationNo || task.recordId} 保持 PAUSE 等屏幕点继续/忽略即可恢复`);
            } else if (progress === 0 && withinEarly) {
              console.warn(`[分发] ⚡ 早期失败熔断：${printer.name} start 后 ${Math.round((Date.now() - startedAt) / 1000)}s 暂停 progress=0（${reasonLine}）——文件级失败，主动取消不占机`);
              storeSafe(() => reservationStore.appendHistory(task.recordId,
                `⚡ 早期失败熔断：开打 ${Math.round((Date.now() - startedAt) / 60000)} 分钟内 progress=0 报错（${reasonLine}）——判定为文件级失败（切片设置/文件问题），系统主动取消`, { type: 'early-fail' }), 'early-fail-abort');
              // v211（审查 A 域 P1-4 实锤：熔断只做账面取消、机端残留 PAUSE 无人处理）——
              // 此前 humanTerminateTask 只清账面（printing/闸/DB），机端任务原样挂 PAUSE：
              // DM 却说「机器已释放」（假话）；申请人以为没事，操作员恢复队列 → 已取消单
              // 在真机上续打到完白耗整盘料；且挂上的残件 external- 闸在下一轮对账因
              // 「暂停∈工作态」被当过时闸摘掉护航。修=先 stopWithRetry 主动停机（取消
              // 语义，取消窗口路径同款）再走账面收尾——「机器已释放」从此是真话。
              task.humanStopRequested = true; // 取消语义：后续 FAILED 事件按人工终止收尾（不重排）
              this.stopWithRetry(printer.id, task, printer, 1);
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
        }
      } else if (event === 'resumed') {
        // v170h（曼波问「X1C 正常工作为什么播报打印异常」——暂停播报了但恢复永远静默，
        // 申请人收到「挂起等人工」后机器早恢复了没人说）→ 恢复即 DM 申请人+plaza 一条
        // 「已恢复继续打」（v170f 口径：非报错不进群播）。30min 同单节流防抖动。
        if (task) {
          if (!task._resumeDmAt || Date.now() - task._resumeDmAt > 30 * 60 * 1000) {
            task._resumeDmAt = Date.now();
            storeSafe(() => {
              require('./reservation').notifyApplicantDm(task.recordId,
                `▶️ 你的打印单（${(task.fileName || '').slice(0, 30)}）在 ${printer.name} 上已恢复打印——暂停原因已解除，机器继续工作，无需任何操作。`);
            }, 'resumed-dm');
            plaza.append({ event: '暂停恢复', title: `${printer.name} 暂停已恢复——${task.applicationNo || task.recordId} 继续打印` });
          }
          console.log(`[分发] ${printer.name} 暂停恢复——${task.applicationNo || task.recordId} 继续打印（已通知申请人）`);
        } else {
          plaza.append({ event: '暂停恢复', title: `${printer.name} 暂停已恢复——继续工作` });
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
              // v168 history 类型化（E-3「按 ecDesc 分族」裁决）：口径/材料/文件/切片类自拒=
              // 耗材文件侧可自修 → reject-material（拒收向导材料分支）；调平/归位/温度/SD 卡
              // 等机器环境类 → early-fail（早期失败，向导非材料分支）
              const ecType = /口径|材料|文件|切片/.test(ecDesc.desc) ? 'reject-material' : 'early-fail';
              storeSafe(() => reservationStore.appendHistory(task.recordId,
                `打印前机端自拒：${ecDesc.desc}——不自动重排（重试注定再败），转人工核对机器/文件`, { type: ecType }), 'ec-phase');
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
              // v175（曼波问「群播报错怎么还有无原因的」——A5P E0014 实案）：失败原因
              // 不再写死「打印机上报失败状态」，把本次 errorCode（闪铸 E01xx 段级 fallback
              // 可译进料/挤出族）/fail_reason/HMS 人话拼进 reason——失败卡与群播才带真原因
              const ecNow = require('./errorCodes');
              const parts175 = [];
              const ffCode175 = String(printer.errorCode || '').trim();
              if (ffCode175) {
                const ffDesc = ecNow.describeFlashforge(ffCode175);
                parts175.push(ffDesc ? `闪铸码 ${ffCode175}（${ffDesc.desc}）` : `闪铸码 ${ffCode175}`);
              }
              if (hmsFresh > 0) parts175.push(`HMS ${hmsFresh} 项`);
              if (pe > 0 && !peIsMirror) parts175.push(`print_error ${pe}`);
              const reason175 = '打印机上报失败状态' + (parts175.length ? '：' + parts175.join('，') : '（无具体错误码——疑似人为干扰，按证据不足处理）');
              this.failTask(task, printer, reason175);
            }
          }
        } else if (!task) {
          // v211（曼波 12-23「不论系统发的件还是直接存储转移过去直接打印都要适配，提醒肯定要生效」）：
          // 机端直打失败此前两态全哑——已登记（externalBusy）只置闸零提醒；未及登记
          // （10 分钟对账窗口内起打+失败）连闸都没有。对齐系统单播报口径：
          //   真故障（证据门=新鲜 HMS / 独立 printError / 闪铸 errorCode）→ 群播失败卡；
          //   人因码 / 我方 stop → 静默（人自己点的取消，不用叫人——「人工取消直接落
          //   已取消」 doctrine 同族）；置闸照旧（板面残留 fail-safe）。
          const humanCode2 = isHumanCancelFailReason(printer.failReason) || isHumanCancelFailReason(printer.printError);
          const ffCode2 = String(printer.errorCode || '').trim();
          const evidence2 = freshHmsCount(printer.hms) > 0
            || (Number(printer.printError) > 0 && Number(printer.printError) !== Number(printer.failReason))
            || Boolean(ffCode2);
          if (!humanCode2 && !humanStop && evidence2) {
            const file = String(printer.subtaskName || rawStatus || '').trim() || '未知文件';
            sendFailureReport(
              printer.name,
              `机端直打任务异常结束（非系统单）：${file}——板面残留由巡检兜底置闸；需要处理请到机器旁查看`,
              '',
              'failed',
            );
          }
          if (external) this._settleExternal(printer, external, '异常结束');
        }
      } else if (event === 'start') {
        // 预估时长捕获（v46）：start 时刻打印机已算出本任务 ETA（mc_remaining_time，
        // 分钟）——幽灵巡检阈值从固定 12h 变动态（预估×2 且 ≥1h）
        if (task && Number(printer.remainingMinutes) > 0) {
          task.expectedMinutes = Number(printer.remainingMinutes);
          console.log(`[分发] 任务 ${task.applicationNo || task.recordId} 预估时长 ${task.expectedMinutes} 分钟（巡检阈值随之动态化）`);
        } else if (!task && !external) {
          const file = String(printer.subtaskName || rawStatus || '').trim() || '未知文件';
          // v228（曼波 12-28「系统把所有件都认成了机端直打的…区分和识别对应都有问题」）：
          // Bambu 全量校准触发固件自打 auto_cali_for_user_param.gcode——是系统校准行为，
          // 不是机端直打：不登记 externalBusy、不写直打历史、不挂取件闸（原闸保持不动）。
          if (isCalibrationPrint(file)) {
            console.log(`[分发] 🔧 系统校准打印（${file}）：${printer.name}——不计机端直打、不挂取件闸`);
          } else if (this.receiptHold.has(printer.id)) {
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
          // v233：机端直打开打 → 前 3 分钟监听特种槽误用（AMS 机；校准件已排除在外）
          if (!isCalibrationPrint(file)) this._startDirectSpecialWatch(printer);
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
    // v226（曼波 12-28「让 c5p 以后也别再有这种问题了」）：机器回线事件（现场断电重启 /
    // 脱网恢复后的 connect）——若该机挂取件闸，清视觉复验退避并触发一次发单级验收：
    // 相机恢复 + 板空 → 自动摘闸（免人工清闸）；相机仍死 → 拍照失败继续走 cameraHealth
    // dead 退避。节流 10min/机（轮询抖动反复 connect 不刷屏）；manual- 运维闸不碰。
    printerManager.on('printerConnect', (printer) => {
      try {
        const pid0 = Number(printer && printer.id);
        if (!Number.isFinite(pid0)) return;
        const rid = this.receiptHold.get(pid0);
        if (!rid || String(rid).startsWith('manual-')) return;
        if (!this._connectAcceptAt) this._connectAcceptAt = new Map();
        const nowC = Date.now();
        if (nowC - (this._connectAcceptAt.get(pid0) || 0) < Number(process.env.VISUAL_CONNECT_ACCEPT_MS || 10 * 60 * 1000)) return;
        this._connectAcceptAt.set(pid0, nowC);
        const st = this._externalWatchState.get(pid0) || {};
        st.lastAcceptFor = null;
        st.acceptRetryBlockUntil = 0;
        this._externalWatchState.set(pid0, st);
        console.log(`[视觉验收] ${printer.name || pid0} 回线且有取件闸（${rid}）——触发一次复验（相机恢复+板空即摘闸）`);
        this._acceptanceOnDispatch(pid0, rid).catch((err) => console.error('[视觉验收] 回线触发失败:', err.message));
      } catch (err) { console.warn('[视觉验收] 回线触发异常:', err.message); }
    });
  }

  /** 当前引擎状态快照（持久化载荷） */
  statePayload() {
    return {
      savedAt: new Date().toISOString(),
      queue: this.queue,
      inFlight: this.inFlight,
      printing: [...this.printing.entries()],
      known: [...this.known].slice(-KNOWN_CAP),
      // 重试耗尽任务落盘（2026-09-15）：此前纯内存，重启后 /print-dispatch 人工恢复
      // 通道静默失效（known 已拦重入队、审批源单不在镜像表）——B4 承诺在重启场景不成立
      givenUp: [...this.givenUp.entries()].slice(-GIVEN_UP_CAP),
      receiptHold: [...this.receiptHold.entries()],
      receiptHoldAt: [...this.receiptHoldAt.entries()], // v99：TTL 计时源随档
      visualPending: [...this.visualPending.entries()], // v126：视觉待核随档
      // v197（12-21 P1S/001 实案）：**取件码随档**——此前纯内存态，服务一重启所有人手里的
      // 6 位码全部失效（码的承诺有效期 24h，而部署/重启在 24h 内是常态）：
      // 申请人拿着 DM 里的码回「未知码/已失效」→ 闸永远摘不掉 → 排队单无限卡死
      // （001 实案：曼波自己的单，打完 4.3h 无人确认，闸仍在，码已随重启丢失）。
      pickupCodes: [...this.pickupCodes.entries()],
      baselineCandidate: this._baselineCandidate || null, // v171b：候选基准随档（复核窗跨重启不丢）
      // v221：Z 残留账本随档（归位失败剩余偏移——下次拍摄前补归位；重启不丢）
      zResidual: this._zResidual ? [...this._zResidual.entries()].map(([k, v]) => [Number(k), Number(v)]) : [],
      // v221：维护模式随档——v217 首版仅内存态（env+运行时开关），部署重启即被静默重置为
      // OFF：冻结期内的自动派单在重启后偷偷恢复（12-24 实况：队列恰好为空才没出事）
      maintenanceMode: this.maintenanceMode === true,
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
      // v197：取件码恢复——码是「一次性强确认凭证」，承诺有效期 24h；纯内存态时
      // 服务重启（部署/崩溃/OOM 都算）会让所有在途码失效，申请人拿着 DM 里的码
      // 回「未知码」→ 闸摘不掉 → 排队单无限卡死（001 实案：曼波自己的单打完后
      // 闸挂 4.3h，码随重启丢失）。恢复时顺带清掉过期码。
      {
        const now = Date.now();
        this.pickupCodes = new Map(
          (Array.isArray(data.pickupCodes) ? data.pickupCodes : [])
            .filter(([, v]) => v && Number(v.expiresAt) > now)
            .map(([k, v]) => [String(k), { recordId: String(v.recordId), printerId: Number(v.printerId), expiresAt: Number(v.expiresAt) }])
        );
      }
      // v171b：候选基准恢复（判空摘闸登记的候选帧引用——复核窗跨重启继续有效）
      this._baselineCandidate = (data.baselineCandidate && typeof data.baselineCandidate === 'object' && data.baselineCandidate.path)
        ? data.baselineCandidate : null;
      // v221：Z 残留账本恢复（printerId → 带符号剩余偏移）
      this._zResidual = new Map(
        (Array.isArray(data.zResidual) ? data.zResidual : [])
          .filter(([, v]) => Number.isFinite(Number(v)) && Number(v) !== 0)
          .map(([k, v]) => [Number(k), Number(v)])
      );
      // v221：维护模式恢复——档里记着 ON 就保持 ON（部署重启不再静默解冻）；
      // 档里无此键（v221 前的旧档）按 undefined=维持构造时的 env 初值，不改写
      if (typeof data.maintenanceMode === 'boolean') this.maintenanceMode = data.maintenanceMode === true;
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
      // v240 审查修复（分发工位 P1）：v236 预登记把 printing.set 提到 startProjectOnPrinter 之前，
      // 而 inFlight 要等 dispatch() 的 finally 才摘——这最长 40s 的窗口内落盘（pm2 重启/崩溃）会让
      // 同一任务同时进 printing 与 inFlight。此前无条件回队 → 机端没开打时被幽灵判失败再入队=队列双份；
      // 机端已开打时 reconcileLostAck 救不了，队列副本还会被匹配到另一台机=同一文件双打。
      // 口径：以 printing 为准——已在 printing 的任务不回队；队列里若混进 printing 中的单据同样剔除。
      const printingIds = new Set([...this.printing.values()].map((p) => p && p.recordId).filter(Boolean));
      const dupInQueue = [];
      for (let i = this.queue.length - 1; i >= 0; i--) { // 原地剔除（不换数组对象——外部可能持引用）
        if (this.queue[i] && printingIds.has(this.queue[i].recordId)) { dupInQueue.push(this.queue[i]); this.queue.splice(i, 1); }
      }
      if (dupInQueue.length) {
        console.warn(`[分发] 恢复时剔除与打印中重复的队列单据 ×${dupInQueue.length}：${dupInQueue.map((q) => q.applicationNo || q.recordId).join('，')}`);
      }
      let skippedPreRegistered = 0;
      for (const t of interrupted) {
        if (!t || !t.recordId) continue;
        if (printingIds.has(t.recordId)) { skippedPreRegistered++; continue; } // 预登记窗口内落盘：已是 printing，不回队、不动 known
        this.known.delete(t.recordId);
        if (!this.queue.some((q) => q.recordId === t.recordId)) {
          this.queue.push(t);
          console.warn(`[分发] 恢复分发中断任务: ${t.applicationNo || t.recordId}（重新完整分发）`);
        }
      }
      if (skippedPreRegistered) console.log(`[分发] 预登记窗口内落盘的任务 ×${skippedPreRegistered} 已在打印中——不回队（v240，防重启双份/双打）`);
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

    // v185（R20261218-005 J5.step 实案）：CAD 直投单（STEP/STL 等必走自动切片）材料留空时，
    // 切片层 normalizeMaterial 会默认按 PLA 档切，而选机层把空材料当「任意」放行——
    // 时序分叉导致选中无 PLA 槽的机器后在映射层拒收取消（005 被选中仅装 TPU 外挂盘的 A1mini）。
    // 入池即定档 PLA，与切片默认档同一真源，选机/映射/切片三处口径一致；
    // 3mf 直通件的留空是材料反推合法语义（exclude/prefer 标签选料），不动。
    if (isUnslicedFileName(task.fileName || '') && !String(task.materialType || '').trim()) {
      task.materialType = 'PLA';
      console.log(`[分发] ${task.applicationNo || task.recordId} CAD 直投单材料留空，按切片默认档 PLA 选机`);
    }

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
      // v170f（曼波令「打印完成这类不要群播，私信播报即可，只有报错群播报和私聊双路」）：
      // 排队卡收群播——入队是正常流程，页面/单据轨迹已覆盖
      // announce(`排队卡 ${task.recordId}`, buildQueueCard(task, position), ...);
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
      // v240 审查修复（分发工位 P2）：恢复闸键是 recover-<recordId>（sweepGivenUpDialogRecovery）——此前只精确
      // 匹配 recordId，取消该单后恢复闸残留，该机对自动分发不可见直到人工清闸/v237 到点
      if (rid === recordId || rid === `recover-${recordId}`) this._gateClear(pid); // v165：六闸原子摘（待核态/迟到回码统一清）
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
        // v178 P1（审查工位A）：web 取消在打单挂残件闸——与机端取消（humanTerminateTask
        // settle.js:254）/失败（failTask settle.js:296）的 v146 三态闭环对齐（「失败/取消
        // 也走视觉模块」）。原 dequeue 不挂闸：停机回 IDLE 后 idle 事件时 printing 已删、
        // ghost/external 全空=无收尾无闸，下一单直接派到可能有半成品的板上（撞板风险）。
        // external- 闸走发单验收/确认/TTL 可摘，清板后自动放行，语义已闭环。
        try { this._gateResidueAfterStop(printer, task, `web 取消（${recordId}）——残件防撞板`); }
        catch (err) { console.error(`[分发] ${recordId} 取消收尾挂闸失败（不阻塞取消）:`, err.message); }
      }
    }
    // v125c（曼波实案 H2D）：取消单的 activeTask 残留清理——printing 池清了但
    // manager.printerStates.activeTask 无人清（停机后机端 IDLE 的 ghost 分支只在
    // 「池里有任务」时收尾），残留让 canDispatchResidueFailed 判「有在打痕迹」
    // 永久拒绝方案 B 放行 → 后续同型号单被 v119 排队分支接管无限等待重启。
    // （停机成功与否都清——activeTask 语义=「该机在册任务」，取消即无）
    this.persistState();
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
          .catch((err) => console.warn('[分发] 镜像表写回失败（路线 A 后镜像单零生产者，遗留兼容分支）:', err.message));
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
      // v189（曼波问「你确定 A5P 里装的是 PLA 吗」）：闪铸模型直投切片前核对机端申报料型——
      // 闪铸无 RFID，但屏幕装载耗材时人可填料名（left/rightFilamentType，v189 起读进 ams.type）。
      // 申报非空且与用料不符 = 确定性打废（PETG 件拿 PLA 参数切必层间弱/反之堵嘴），当场拒收
      // 走 err.rejection 收尾（换料/改申报后重提），绝不白切白打；申报为空 = 机器不知道装了
      // 什么（A5P 常态），维持放行但日志点名（无 RFID 机型这是感知上限，靠装载人申报补位）。
      if ((isUnslicedFileName(task.fileName || '') || isEngineering3mf) && isLocalTask(task)
        && (printer.brand === 'flashforge')) {
        const wantMat = String(task.materialType || '').trim().toUpperCase();
        // v191（12-19 晚 P0 实锤）：申报料型入池前**再过滤一遍哨兵值**——
        // 固件把「未申报」写成字符串 "None"（Python None 的 JSON 序列化），
        // 原样入池 = 凭空造出一个叫 "NONE" 的假料型 → materialMatch("PLA","NONE")=false
        // → 「申报与用料不符」→ **任何带材料的闪铸模型直投单被确定性拒收**
        // （料位日志「右进料口:None」实证）。源侧 flashforge.js 已归一，此处再守一道：
        // 路径不同（历史档/其它客户端/回灌数据）漏过一个哨兵，也不该把整单拒了。
        const declared = (printer.ams || [])
          .map((t) => String(t.type || '').trim().toUpperCase())
          .filter((dt) => dt && !MATERIAL_TYPE_SENTINELS.has(dt));
        if (wantMat && declared.length) {
          const covered = declared.some((dt) => materialMatch(wantMat, dt) !== false);
          if (!covered) {
            const rejErr = new Error(`机端申报料型（${declared.join('/')}）与用料「${task.materialType}」不符——闪铸装载时请在屏幕正确申报耗材类型，或换料后重新提交`);
            rejErr.rejection = true;
            throw rejErr;
          }
        } else if (wantMat && !declared.length) {
          console.warn(`[分发] ${task.recordId} ${printer.name} 未申报料型（进料口 type 空）——按用料「${task.materialType}」盲切，装载人请确认实际耗材一致`);
        }
      }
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
        // v170o（体检 P1-4）：多板 fail-closed——提交口拒收有 50MB 旁路（超限跳过提取），
        // 大文件多板产物照常收单；分发时刻现读补防线（与 v100 工程件闸同款 fail-closed），
        // 不静默兜底最小板号（哪块是用户要的不明——007 拒打同族）。⚠ 放 try 外：多板
        // 抛错不能被「读取失败按默认下发」catch 吃掉
        if ((fileMeta && (fileMeta.plateGcodeCount || 0) > 1)) {
          throw new Error(`多板切片产物（含 ${fileMeta.plateGcodeCount} 个板的刀轨）——请只保留一块板重新导出后再提交（R20261207-007 实案：机端 0x0500-4003 拒打）`);
        }
        // v212→v213（同日迭代）：喷头-外挂绑定不一致降级为**警告留痕**——真泄露口是
        // 「未映射声明料」（v213 已修：映射表覆盖全部声明料，固件无自选空间）。绑定
        // 判据与泄露的相关性被 v213 归因修正覆盖（绑定时点在 Studio 会话侧，映射齐全
        // 时外挂域不可达）；保留 warn 留痕供后续实证再定档。
        const bind = extruderBindingConflict(fileMeta && fileMeta.extruderAmsCount);
        if (bind && bind.conflict) {
          console.warn(`[分发] ${task.recordId} ⚠ 文件喷头-外挂绑定不一致（外挂组 ${bind.groups.join(' 与 ')}）——v213 全声明映射已覆盖自选空间，如再现错料带此标记回报`);
        }
      }
      // 闪铸目标 + 3mf 工程文件（2026-10-16 曼波真机反馈批）：Orca 工程 .gcode.3mf（拿闪铸机子
      // 切的）内嵌 flashforge gcode——闪铸固件只吃裸 gcode，必须提取后按 .gcode 上传
      // v187（曼波令「自切片产物通吃所有机型」）：autoSliced 时 effBrand 不再硬写 'bambu'——
      // 闪铸机型自动切片产物同样是 .gcode.3mf（含 Metadata/plate_1.gcode），必须走同一提取
      // 链转裸 gcode。判定改按**目标机品牌**（物理事实：谁消费这文件），提取条件改「buffer
      // 是 3mf」（autoSliced 产物 或 源文件 .3mf 直通）——此前按源 task.fileName 判 .3mf，
      // 模型直投源名是 .stl/.step，闪铸自动切片产物会整包 3mf 误传闪铸固件（找不到任务/打废）。
      const effBrand = autoSliced
        ? (printer.brand || 'bambu')
        : brandForFileWithMeta(task.fileName, (fileMeta && fileMeta.machineModel) || task.machineModel);
      const bufferIs3mf = autoSliced || /\.3mf$/i.test(task.fileName || '');
      let uploadName = remoteName;
      if (effBrand === 'flashforge' && bufferIs3mf) {
        try {
          const platePath = (fileMeta && fileMeta.plateGcodePath) || 'Metadata/plate_1.gcode'; // v240b：单板 plate_2 形态按真实板路径（v170o 口径），回落 plate_1
          const g = new (require('adm-zip'))(buffer).getEntry(platePath);
          if (!g) throw new Error('未找到 ' + platePath);
          // v240b（文件链审查 P1）：解压护栏——提交口只卡压缩体积，zip 按 header.size 才看得见真实大小；
          // 同类 128MB 护栏在 shared.readGcodeFromRecord/sliceArtifacts/slicerExtract 齐备，唯独这条自动链漏网，
          // 几十 GB 声明的条目会全量解压进内存打爆进程（分发引擎+网页全挂）
          const GCODE_ENTRY_LIMIT = 128 * 1024 * 1024;
          if (Number(g.header && g.header.size) > GCODE_ENTRY_LIMIT) {
            const e = new Error(`切片产物内嵌 gcode 条目异常（声明 ${Math.round(Number(g.header.size) / 1024 / 1024)}MB > 128MB 上限）——疑似损坏/伪造切片件，已拦截`);
            e.noRetry = true;
            throw e;
          }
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
      // v169 耗材决策台账（特征回归底层）：映射结果落 jsonl 样本流——决策时刻候选槽全量
      // +最终 mapping+方法来源；结算链按 task.decisionId 回联 outcome（materialLedger）。
      // 台账是旁路数据，落账失败不影响开打。
      if (amsFrame.amsMapping2 && amsFrame.amsMapping2.length) {
        const ledger = require('./materialLedger');
        task.decisionId = ledger.newDecisionId(task.recordId);
        ledger.appendDecision({
          decisionId: task.decisionId,
          task: {
            recordId: task.recordId || null,
            applicationNo: task.applicationNo || null,
            fileName: task.fileName || null,
            machineModel: task.machineModel || null,
            materialType: task.materialType || null,
            color: task.color || null,
            autoSliced: Boolean(autoSliced),
            estMinutes: Number(task.estMinutes) > 0 ? Number(task.estMinutes) : null,
            quantity: Number(task.quantity) || null,
          },
          printer: printer.name || null,
          printerModel: printer.model || null,
          candidates: (printer.ams || []).filter((t) => t.type).map((t) => ({
            slot: t.slot, type: t.type, colorHex: t.colorHex || null,
            remain: t.remain, active: Boolean(t.active), external: Boolean(t.external),
          })),
          mapping: amsFrame.amsMapping2,
          method: Array.isArray(task.prefTrays) && task.prefTrays.some(Boolean) ? 'prefTrays'
            : task.prefTray ? 'prefTray' : 'auto',
          colorNotes: amsFrame.colorNotes || [],
          basis: amsFrame.shadowScore ? `${amsFrame.shadowScore.scorer}/${amsFrame.shadowScore.mode}：${amsFrame.shadowScore.basis}` : null,
        });
      }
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
            { type: 'color-downgrade', data: { dist: Math.round(n0.dist), threshold: config.dispatch.colorDistanceThreshold } },
          ), 'color-downgrade');
        }
      }
      // 无 AMS 机型（P1S/A1mini 仅外挂槽，2026-10-18 P1S 首单排障）：use_ams 置 false——
      // 否则固件按 AMS 供料解析找不到槽位；有 AMS（非外挂槽）的机型维持全局配置
      const hasAms = (printer.ams || []).some((t) => !t.external);
      // v236（2026-12-29 曼波「还在把上一单误认为机端直打，文件来源识别和区分管理还没做好」）：
      // 先入 printing 再下发 project_file——下发回执 await 窗口内机器可能已进 RUNNING（X1C
      // 回执超时 40s 实案 R20261229-012）：此前 printing 未写，jobEvent start 判「无系统单」
      // 把系统预约单登记成机端直打（plaza 机端直打 + externalBusy 残留）；下发失败回滚时
      // 再摘掉（真开打由 reconcileLostAck 补记）——来源身份从下发瞬间起就是系统单。
      this.printing.set(printer.id, task);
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
          plateGcodePath: (fileMeta && fileMeta.plateGcodePath) || null, // v170n：实际板 gcode 路径（多板/非 1 号板产物按真实板号下发）
        }
      );

      task.startedAt = Date.now();
      // v221：供料映射随任务留存——收尾/事件链据此判断本单是否走了外挂盘（开打成功
      // 只有「走了外挂」才证明外挂可用；AMS 喂料成功不得清外挂盘的不可用登记）
      task.amsMapping2 = Array.isArray(amsFrame.amsMapping2) ? amsFrame.amsMapping2.map((e) => ({ ...e })) : [];
      // v240b（文件链审查 P1）：盘内份数被 autoSlice MAX_COPIES=50 钳制（clampCopies），而提交口/store 允许
      // 1..99——此前「盘内一次成型」假设让 51+ 份的单开打即 remaining=0：实际只打 50 件且单据直落「已完成」，
      // 少打无任何痕迹。正解=按真实盘内 copies 推导续打：剩余 = 请求份数 − 盘内件数（>0 走 completeTask 续打
      // 分支逐件补打；=0 维持原「一次成型关闭续件」语义）。失败路径不动（重试仍按原份数切片）。
      if (autoSliced) {
        const inPlate = Number(autoSliced.copies) > 0 ? Number(autoSliced.copies) : 0;
        const wanted = Math.max(1, Math.floor(Number(task.quantity) || 1));
        task.remaining = Math.max(0, wanted - inPlate);
        if (task.remaining > 0) console.log(`[分发] ${task.recordId} 份数 ${wanted} > 盘内 ${inPlate} 件（切片器上限）——剩余 ${task.remaining} 件走续打`);
      }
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
      this.externalBusy.delete(printer.id); // v236：系统单确认开打——清掉任何残留外部占用登记（身份=系统预约单）
      if (typeof this._stopDirectSpecialWatch === 'function') this._stopDirectSpecialWatch(printer.id, 'system-task-started');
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
      // v236：下发失败回滚——摘掉 v236 预登记的 printing（若机器实际已受理开打，稍后
      // reconcileLostAck 会按机端 subtaskName 匹配把本单补记回 printing；不摘会队列/在打双份）
      if (this.printing.get(printer.id) === task) {
        this.printing.delete(printer.id);
        try { printerManager.updateState(printer.id, { activeTask: null }); } catch { /* 忽略 */ }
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
      // v191（12-19 晚 P0 实锤修正）：**不再凭「上传通道一次 RST」判半死**——
      // C5P 三连失败实案：/uploadGcode 一次 terminated 就被熔断转放弃池 + 群播
      // 「建议断电重启」，而该机 8h 后连传两次小文件皆 code:0 Success（从未断电、
      // 从未需要重启）——「断电重启」是我们自己喊错的，三个本可重试的单被打进放弃池。
      // 真判据 = **该机轮询通道也不通**（/detail 连续 terminated 才置位，v191 已把
      // 上传通道从置位路径摘掉）——半死标 + 轮询不通双条件才熔断。只上传 RST 而
      // 轮询正常 = 本次上传失败（机器忙/固件拒收），走正常重试链。
      // v192（自查抓到的回归修正）：半死标**实时查 client**，不读 printer 对象的
      // 快照字段——分发链的 printer 来自 getAvailablePrinters()（printerStates 原始
      // 对象），halfDead 曾在 getApiStates() 派生层才附加 → 读到的 undefined 会让
      // 双条件恒 false（真半死机永不熔断 = 把 v129 的确定性失败防线修没了）。
      const ffHalfDead = printer.brand === 'flashforge'
        && (err.message || '').includes('terminated')
        && this._flashforgeHalfDead(printer.id);
      if (ffHalfDead && !err.noRetry) {
        err.noRetry = true;
        console.warn(`[分发] ⚠️ ${printer.name} Web 服务半死（terminated RST 指纹 + 轮询亦不通）——首轮熔断转放弃池，建议断电重启`);
        plaza.append({ event: '打印机服务半死', title: `${printer.name} Web 服务无响应（terminated）——建议断电重启，恢复后从放弃池恢复任务` });
      } else if (printer.brand === 'flashforge' && (err.message || '').includes('terminated')) {
        // v191：仅上传通道 RST、轮询正常——如实归因为「本次上传被拒/中断」，不喊半死、
        // 不熔断，转正常重试（机器忙/固件瞬时拒收多数可重试成功）。
        console.warn(`[分发] ${task.recordId} ${printer.name} 上传被拒/中断（terminated）——轮询正常，判为本次上传失败可重试（非机器半死）`);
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
          `存储熔断：${printer.name} 机端存储离线（疑似 U 盘/SD 卡被拔）——本单暂停滞留队列，机器恢复后自动继续`, { type: 'storage-hold' }), 'storage-hold');
        if (fromLocal) {
          storeSafe(() => reservationStore.updateStatus(task.recordId, config.status.QUEUED, `存储熔断滞留：${printer.name} 机端存储离线——恢复后自动继续`, { type: 'storage-hold' }), 'storage-hold');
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
          .catch((err) => console.warn('[分发] 镜像表写回失败（路线 A 后镜像单零生产者，遗留兼容分支）:', err.message));
      }
      // 重试上限 + 冷却：缺附件/上传失败等确定性失败若不设限，match 循环会原地死循环并刷屏
      // v100：noRetry 标记（工程 3mf 闸等确定性拦截）跳过重试直接终局——重试也不可能成功
      task.dispatchRetries = err.noRetry ? config.dispatch.maxRetries : (task.dispatchRetries || 0) + 1;
      if (task.dispatchRetries >= config.dispatch.maxRetries) {
        console.error(
          `[分发] 任务 ${task.recordId} 已重试 ${task.dispatchRetries} 次仍失败，退出队列，请人工处理`
        );
        // v170s（008 实案 TDZ 炸弹）：rstDialog 判定必须提到终局分支最前——v170q 把
        // const rstDialog 声明放在 DM 之后，DM 先用后声明=TDZ ReferenceError，炸点在
        // givenUp.set 之后，把「打 _rstDialogBlock 标记+reviewer 点名+plaza 留痕」全
        // 跳过——任务进了放弃池却永远没标记，sweepGivenUpDialogRecovery 轮询不认它
        // （A5P 已 IDLE 也不恢复，008 躺 40 分钟实锤）。声明前置一处全分支复用。
        // v187（曼波纠正「C5P 不同于 A5P，弹窗不会挡」）：等取件弹窗判定收窄到 A5P 系
        // （pure.ffDialogBlockPrinter）——C5P 的 terminated 不再误判成等取件（假承诺
        // 「取件后自动恢复」+跳失败群播），按真实失败走终局 DM/群播/放弃池人工通道。
        // v208（12-23 C5P 实测推翻「C5P 弹窗不挡上传」）：C5P 的 **busy(code=2) 形态
        // 照样挡上传**（机端 status=completed 弹窗页 → uploadGcode code=2；清屏 ACK
        // 空转清不掉，实锤）——故判定改按**失败形态**（pure.ffDialogBlockError）：
        //   ① busy 形态（[等弹窗] 标记）→ 全闪铸机型成立（C5P 实测在案）
        //   ② terminated/RST 形态 → 仍只认 A5P 系（v187 结论保留）
        // v210（12-23 结案迭代）：C5P 的完成态**自愈**（~3h 无人操作自行回 IDLE，
        // 002 守望器命中后正常开打）——曼波口径「c5p 不需要屏幕清状态」成立。
        // 恢复信号（FINISH→IDLE）与机型无关依然正确；「弹窗」叙事仅对 A5P 系保留，
        // DM 措辞已按机型分流（见下方 v210 注）。
        const rstDialog = ffDialogBlockError(printer, err);
        // 保留到 givenUp（2026-09-13）：审批源任务 recordId=instance_code 不在镜像表，
        // 不保留则 /print-dispatch 永远找不到它——人工恢复通道（B4）
        this.givenUp.set(task.recordId, task);
        // v160 F4（全量审查 A 线 P0 实案：重试耗尽申请人零触达，末次 DM 还说「已重新排队」
        // 误导——失败终局必须说清楚「没打+为什么+怎么办」）：终局 DM 申请人
        // v170q：等取件形态申请人 DM 定制——「取消重提」是误导（轮询会自动恢复，取消反而
        // 丢队位）；说清「没打是因为上一单没取走+会自动恢复」
        if (fromLocal) {
          // v163 轮3（A 线 P1-4）：复刻白名单只收 已完成/已取消，放弃池单状态是「排队中」
          // ——旧文案教用户直接复刻=前端按钮不显示/API 400 死胡同。真实出路先说清。
          // v210：rstDialog DM 按机型分流——A5P 系=弹窗真挡路（教点确认）；C5P 等非 5M 系
          // =完成态自愈（~3h 实测），说「机器空闲后自动继续」不说点屏幕。
          require('./reservation').notifyApplicantDm(task.recordId, rstDialog
            ? (ffDialogBlockPrinter(printer)
              ? `⏸ 你的打印单（${(task.fileName || '').slice(0, 30)})还没开打：${printer.name} 上一单的件还没取走（机器屏幕停在「打印完成」弹窗页）。取件人取件并点掉弹窗后，系统会**自动恢复打印**（约 10 分钟内），无需任何操作；急可联系管理员。`
              : `⏸ 你的打印单（${(task.fileName || '').slice(0, 30)})还没开打：${printer.name} 还挂着上一单的完成态（上传暂时进不去）。机器自己会空闲下来，系统届时**自动恢复打印**（最长约 3 小时），无需任何操作；急可联系管理员。`)
            : `⚠️ 你的打印单（${(task.fileName || '').slice(0, 30)}）分发失败已重试 ${task.dispatchRetries} 次仍未成功（${String(err.message || '未知原因').slice(0, 60)}）——系统已暂停自动分发。你有两条路：①在预约页**取消该单**后重新提交（复刻按钮要取消后才可用）；②联系管理员在「放弃池」直接恢复重试`);
        }
        // v170i（曼波 A5P 弹窗实验实案 12-07：完成弹窗「确认/再次打印」页挡 /uploadGcode——
        // 固件对上传请求直接 RST（小 control 请求照常应答），setClearPlatform 对弹窗 ACK
        // 空转已实锤（回执 Success 弹窗不动）——远程清不掉，必须人工点「确认」。
        // v172f（曼波裁决 2026-12-09「不应该通知的是提交人吗不该通知我的」）：弹窗点名
        // 改 DM **申请人**——机器就在提交人自己手上/实验室，取件点确认本来就是申请人
        // 与取件人的责任链；reviewer 不再被无关单据打扰。申请人未绑定 openId 时
        // notifyApplicantDm 静默跳过（plaza 留痕兜底可见）。
        // v170k：打 _rstDialogBlock 标记——sweepGivenUpDialogRecovery 轮询据此在弹窗
        // 被点掉（机端 FINISH→IDLE）后自动恢复分发，不等运维台
        // v170q（曼波 2026-12-08 裁决，014 实案凌晨 04:55 群里炸「打印异常」卡）：闪铸
        // terminated=上一单件未取走/完成弹窗没点挡住上传——**是「等取件」不是机器故障**
        // （断网类失败是 timeout 形态，不会报 terminated）：①跳过群播失败卡（「请检查
        // 打印机（断料/堵头/平台）」文案对等取件场景全是误导）；②plaza 落事件流替代
        // （观察台可见，不进群）；DM 两路保留（申请人终局 DM+申请人弹窗点名）。
        // （v170s：rstDialog 判定已前置到终局分支开头——此处原声明是 TDZ 炸点，已删）
        if (rstDialog) {
          task._rstDialogBlock = true;
          // v170o（体检 P1-2）：自动匹配路径的 task.assignedPrinter 从未被写入——
          // 轮询按 assignedPrinter||printer 反查机端状态，两空则 continue 空转。
          // 写回最后失败机名，轮询恢复路径对自动单同样成立。
          if (!task.assignedPrinter) task.assignedPrinter = printer.name;
          // v210（12-23 C5P 冻结态结案）：DM 按机型分流——A5P 系弹窗是真挡路（实锤），
          // 教人点「确认」；C5P 等非 5M 系完成态会**自行回 IDLE（~3h 实测）**，
          // 「去点弹窗」是误导——改说「机器空闲后自动继续」。
          const dmText = ffDialogBlockPrinter(printer)
            ? `🔧 你的打印单被 ${printer.name} 屏幕的「打印完成」弹窗挡住了上传（上一单的件取走后请点弹窗上的「**确认**」）——⚠️ 勿点「再次打印」，会重打上一单。点掉后系统会在下一轮巡检自动恢复你的任务（约 10 分钟内），无需任何操作。`
            : `🔧 你的打印单排在 ${printer.name}，机器还挂着上一单的完成态（上传暂时进不去）——机器自己会空闲下来，届时系统自动继续你的任务，无需任何操作（一般最长 3 小时内）。`;
          require('./reservation').notifyApplicantDm(task.recordId, dmText);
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
            .catch((err) => console.warn('[分发] 镜像表写回失败（路线 A 后镜像单零生产者，遗留兼容分支）:', err.message));
        }
        if (rstDialog) {
          // v170q：等取件形态不进群——plaza 事件流留痕（观察台可见），队列恢复靠轮询
          plaza.append({ event: '等取件暂停分发', title: `${printer.name} 上一单件未取走（屏幕停在「打印完成」弹窗页）——任务 ${task.recordId} 暂停分发，取件点确认后约 10 分钟内自动恢复` });
          console.log(`[分发] ${task.recordId} 等取件形态（弹窗挡上传）——不群播，plaza 留痕，轮询自动恢复`);
        } else {
          announce(
            `分发放弃卡 ${task.recordId}`,
            require('../feishu/bot').buildJobFailedCard(
              task,
              printer,
              `分发失败：${err.message}；已自动重试 ${task.dispatchRetries} 次仍失败，已暂停自动分发，请人工介入`
            ),
            (err) => console.error('[分发] 放弃播报失败:', err.message)
          );
        }
        return;
      }
      task.dispatchError = err.message;
      task.nextMatchAt = Date.now() + config.dispatch.retryCooldownMs;
      task.enqueuedAt = Date.now();
      this.queue.push(task);
      // v170f（报错双路）：分发重试中也补申请人 DM（30min 节流；终局放弃分支 DM 上方已有）
      if (!task._failDmAt || Date.now() - task._failDmAt > 30 * 60 * 1000) {
        task._failDmAt = Date.now();
        try {
          require('./reservation').notifyApplicantDm(task.recordId,
            `⚠️ 你的打印单（${(task.fileName || '').slice(0, 30)}）分发失败（${String(err.message || '').slice(0, 60)}），已自动重新排队（第 ${task.dispatchRetries}/${config.dispatch.maxRetries} 次重试）——重试仍失败会通知你；如急可联系管理员。`);
        } catch { /* 单不在本地 store 跳过 */ }
      }
      // v170k 补丁（013/014 实案：标记只打在放弃分支——部署前窗口失败的回队任务
      // 无标记，最终进放弃池后轮询不认）：**每次 RST 失败都打标**——重试分支与放弃
      // 分支同引用，进池时标记已带。
      // v187（曼波纠正）：同样收窄到 A5P 系——C5P 弹窗不挡上传，terminated 不是
      // 等取件形态，不打 _rstDialogBlock（否则 sweepGivenUpDialogRecovery 会拿
      // 「FINISH→IDLE」当恢复信号空转，掩盖真实失败的人工通道）
      // v208（12-23 C5P 实测）：**busy(code=2) 形态全闪铸机型都挡上传**——按形态判
      // （pure.ffDialogBlockError）：带 [等弹窗] 标记 → 打标（走自动恢复链）；
      // terminated 形态仍只认 A5P 系（v187 结论保留）。
      if (ffDialogBlockError(printer, err)) {
        task._rstDialogBlock = true;
      }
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

}

// D 线拆分第二步（2026-12-05）：视觉验收+闸运维域 29 方法搬 dispatch/acceptance.js——
function rgbToHex(rgb) {
  return '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('');
}

// installAcceptance 原型挂载（类方法拆分首例）：方法体逐字迁移零逻辑改动、this 语义
// 不变，routes/index 等调用点经实例原型链照常命中。storeSafe/notifyUserDm 等本文件
// 模块级函数与常量经 helpers 注入（acceptance.js 方法体内引用照旧，单一实现不复制）；
// constructor/_gateSet 三原子/start/分发队列状态机全链与定时器接线留在主文件。
require('./dispatch/acceptance').installAcceptance(Dispatcher.prototype, {
  storeSafe,
  notifyUserDm,
  isUnslicedFile,
  PICKUP_CODE_TTL_MS,
});

// D 线拆分第三步（2026-12-05）：外部占用域/收尾域/选机域 26 方法继续拆出——
// installXxx 原型挂载同 acceptance.js 模式（方法体逐字迁移、this 语义不变、模块级
// 函数经 helpers 注入、内联 require 相对路径 +1 层）。constructor/_gate 三原子/
// start 定时器接线/dispatch/dispatchLocked/持久化状态机与全部模块级函数留主文件。
require('./dispatch/external').installExternal(Dispatcher.prototype, { notifyReviewersDm, notifyUserDm });
require('./dispatch/settle').installSettle(Dispatcher.prototype, {
  announce,
  storeSafe,
  sendFailureReport,
  cleanupMachineAfterJob,
  REPRINT_GUARD_MS,
});
require('./dispatch/matching').installMatching(Dispatcher.prototype, {
  announce,
  storeSafe,
  rgbToHex,
  notifyReviewersDm, // v170f：缺料提醒收群播改 DM 管理员
});

const dispatcher = new Dispatcher();

module.exports = dispatcher;
module.exports.sendFailureReport = sendFailureReport; // v116 单测/人工触发口
module.exports.notifyUserDm = notifyUserDm; // v134 取件人警告 DM
module.exports.notifyReviewersDm = notifyReviewersDm; // v170c 机器级异常叫人 DM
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
