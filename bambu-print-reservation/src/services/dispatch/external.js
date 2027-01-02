/**
 * dispatcher 外部占用域（D 线拆分第三步，2026-12-05）：
 * 从 dispatcher.js 迁出的 4 个类方法——机端直打生命周期（_settleExternal 收尾置闸 /
 * _sweepExternal 10 分钟对账：重启自愈补登记 + FAILED 挂态空转探测 + 过时闸清理）、
 * 直打记录链（_logExternalJob JSONL 持久化）、失败/取消残板闸
 * （_gateResidueAfterStop，v146 三态闭环）。
 * installExternal 原型挂载（同 acceptance.js 模式）：方法体与原 dispatcher.js 逐字
 * 对齐——仅迁移必需改动：类签名改 proto 赋值式、方法尾 } 改 };、内联 require 相对
 * 路径 +1 层。this 语义不变（运行时指向 Dispatcher 实例），调用点零改动。
 * 本域方法体只依赖 plaza/printerManager/path（直接 require），无主文件模块级
 * 函数引用，无需 helpers 注入。
 */
const path = require('path');
const printerManager = require('../../printer/manager');
const plaza = require('../plaza');
const reservationStore = require('../reservationStore');
const { isCalibrationPrint } = require('./pure'); // v228：系统校准件（auto_cali…）不计机端直打

function installExternal(proto, helpers = {}) {
  const { notifyReviewersDm, notifyUserDm } = helpers;
  /**
   * v131：机端直打收尾（完成/异常/中断统一入口）——置取件闸（板上件没走系统流程，
   * 防队列单直打撞板）+ 拍板上件基准照（视觉判定数据源）+ 播报。闸由视觉链收尾
   * （external- 前缀非 manual-），确认取件/视觉判定/发单验收三通道可摘（v170 起 TTL 放行退役）。
   */
  /**
   * v146 失败/取消收尾挂闸（曼波裁决「失败/取消也走视觉模块」）：板上常有残件/半成品，
   * 挂闸让机器对自动匹配不可见，清板后走发单触发验收板空自动放行。
   * v236（2026-12-29 曼波「还在把上一单误认为机端直打，文件来源识别和区分管理还没做好」）：
   * 系统预约单（task.recordId 在册）的取消/失败残板闸**用 recordId 本身当闸键**——旧实现
   * 一律 `external-…` 让状态机/前端把它当「机端直打件」提示上一单是机端直打；现在闸键=
   * 单号：状态机走「上一单 Rxxx 还在等取件」，前端按预约单语义处理，不再污染机端直打
   * 身份（external- 前缀只留给真正无系统单的机端直打 `_settleExternal`）。直打历史 JSONL
   * 也不再写入系统单残板闸（那是预约单，不是机端直打）。
   */
  proto._gateResidueAfterStop = function (printer, task, reason) {
    const recordId = task && task.recordId ? String(task.recordId) : '';
    const fileShort = String(task.fileName || '').replace(/\.gcode(\.3mf)?$/i, '').slice(0, 24).replace(/[^\w一-龥.-]/g, '') || 'job';
    const holdId = recordId || `external-${fileShort}-${Date.now().toString(36)}`;
    // v165 gates 收敛：散装挂闸→原子 _gateSet（visualPending 孤儿清内建）
    this._gateSet(printer.id, holdId);
    if (!recordId) this._logExternalJob(printer.name, task.fileName, `gate:${reason}`, task.startedAt);
    const idTag = recordId ? `（${recordId}）` : '';
    console.log(`[分发] 🔎 ${printer.name} ${reason}收尾${idTag}——板面可能残留半成品，取件闸挂上（清板后发单验收板空自动放行）`);
    plaza.append({ event: '残板闸', title: `${printer.name} ${reason}${idTag}——板面可能残留半成品已自动挂闸，请清板；清板后发单即自动验收放行` });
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
  };

  proto._settleExternal = function (printer, external, how) {
    this.externalBusy.delete(printer.id);
    // v228（曼波 12-28「系统把所有件都认成了机端直打的…区分和识别对应都有问题」）：
    // 系统校准件（全量校准触发的 auto_cali_for_user_param.gcode）收尾——不按机端直打：
    // 不挂 external 取件闸、不写直打历史、不播报，原取件闸保持不动。
    if (external && isCalibrationPrint(external.file)) {
      console.log(`[分发] 🔧 系统校准打印收尾（${external.file}）：${printer.name}——不计机端直打、不挂取件闸`);
      return;
    }
    // v144 直打记录链（曼波令「再次打印直接跳过系统，没有记录」）：holdId 带文件短名
    // （页面/日志可读）+ 收尾落 JSONL（plaza 在 PLAZA_ENABLED!=1 时静默，直打历史此前
    // 完全无持久化痕迹——v131 前的直打更是零感知）
    const fileShort = String(external.file || '').replace(/\.gcode(\.3mf)?$/i, '').slice(0, 24).replace(/[^\w\u4e00-\u9fa5.-]/g, '') || 'job';
    const holdId = `external-${fileShort}-${Date.now().toString(36)}`;
    // v165 gates 收敛：散装六行挂闸→原子 _gateSet（孤儿清+watchState 清内建）
    this._gateSet(printer.id, holdId);
    this._logExternalJob(printer.name, external.file, `finish:${how}`, external.at);
    console.log(`[分发] 🔎 机端直打${how}：${printer.name}（${external.file || '未知文件'}）——板面待人工确认，取件闸自动挂上`);
    // v157（曼波令「打完了开始轮询打印人取件」）：直打收尾播报升级为**点名催取**——
    // 机端直打不知道打印人是谁（跳过了系统），但打完的时刻系统是知道的：群播明示
    // 「谁打的请取件/其他人可代点确认」。闸侧三通道自动化全在（任何人点确认/视觉
    // 判定板空/滞留升级叫人），这里补的是人的触达。
    // v170j（曼波令「A5P 取件提醒额外点一次确认」）：闪铸系直打收尾同样带弹窗提醒——
    // 直打完成页弹窗挡上传同款机理，取件人顺手点确认从源头消灭
    const dialogHint = printer.brand === 'flashforge' ? '；取件后请顺手点掉屏幕「打印完成」弹窗（点【确认】，勿点再次打印）' : '';
    plaza.append({ event: '机端直打收尾', title: `📦 ${printer.name} 机端直打${how}「${external.file || '未知文件'}」——**打印人请尽快取件**（其他人看到也可在状态页代点确认）；板上有件时队列单不会开打${dialogHint}` });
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
  };

  /**
   * v144 直打记录链（曼波令「再次打印直接跳过系统，没有记录」）：机端直打生命周期
   * JSONL 持久化——start（登记/对账补登记）/finish（收尾置闸，带用时）。append-only
   * 与视觉样本同模式；PLAZA_ENABLED!=1 静默时的唯一持久痕迹。失败不阻塞主流程。
   */
  proto._logExternalJob = function (printerName, file, event, startedAt) {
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
  };

  /**
   * v131 外部占用对账（10 分钟节奏，与滞留升级/存储/视觉待核同拍）：
   * ①重启/漏报自愈：机端在打（status 打印中）但系统无单无闸无登记 → 补登记 externalBusy
   * ②假 FAILED 空转探测（H2D 2026-11-22 实案：H2 固件挂态把 gcode_state 冻结在 FAILED
   *   且对指令免疫，机端实际空闲——喷嘴 30°C/目标 0/进度 0。系统判「故障」令 v119 排队单
   *   死锁等待一个永不来的恢复事件）：FAILED 粘滞 + 温度证据空闲 → 置板面保险闸
   *   （fail-safe：板上若有残留由取件确认/视觉判定收尾）+ 播报。空转标记记入
   *   externalBusy 防止闸摘后重复置闸。
   */
  // v178 P1（审查工位A P1-4）：externalBusy 事件丢失自愈（自动/非自动机两路径共用）——
  // finish 与 idle 双事件都丢（断线重连窗口）时登记永不清：机端已空闲但 matchPrinter
  // 排除该机直到服务重启。登记在册+机端空闲/已完成（状态新鲜）超 1 分钟 → 按中断收尾
  // 置 external 闸 fail-safe（与 idle 事件分支同语义：残件走验收链，清板后自动放行）
  proto._healExternalBusy = function (st, pid, status, now) {
    const busy = this.externalBusy.get(pid);
    if (!busy || (busy.event !== 'start' && busy.event !== 'reconciled')) return false;
    // v228：系统校准件登记（legacy）直接清掉，不按直打收尾挂闸
    if (isCalibrationPrint(busy.file)) { this.externalBusy.delete(pid); return true; }
    if (!['空闲', '已完成'].includes(status) || st.stateStale) return false;
    if (now - busy.at <= 60 * 1000) return false;
    this._settleExternal({ id: pid, name: st.name, brand: st.brand }, busy, '中断收尾（finish/idle 双事件丢失，对账自愈）');
    console.warn(`[分发] 🔁 ${st.name} 直打登记无人收尾（机端已空闲>1min）——对账兜底置闸`);
    return true;
  };

  proto._sweepExternal = function (now = Date.now()) {
    for (const st of printerManager.getApiStates()) {
      const pid = Number(st.id);
      const status = String(st.status || '');
      // v228：系统校准件（auto_cali_for_user_param）不计机端直打——清理 legacy 残留：
      // ①external-auto_cali 取件闸（校准件无取件义务；旧版按机端直打给挂了）自动摘掉
      // ②externalBusy 里登记成校准文件的条目清掉
      const caliHold = this.receiptHold.get(pid);
      if (caliHold && /^external-auto_cali/i.test(String(caliHold))) {
        const outC = this.releaseHold(pid);
        console.log(`[分发] 🔧 系统校准件残留闸清理：${st.name}（${outC.recordId}）——校准件不是机端直打，不挂取件闸`);
      }
      const caliBusy = this.externalBusy.get(pid);
      if (caliBusy && isCalibrationPrint(caliBusy.file)) this.externalBusy.delete(pid);
      // v178 P1（审查工位A P1-5）：非自动机型（闪铸全系=人工机型）原整段跳过——
      // external 闸滞留升级（v173）与直打登记自愈全不覆盖，闪铸直打件（A5P「再次打印」
      // 实案高频源）挂闸后静默等收尾。非自动机保留「触达/自愈」性质语义（升级叫人+
      // 事件丢失自愈），仍跳过自动分发补登记与过时闸清理（人工机型少自动干预）
      if (!st.autoDispatch) {
        this._escalateExternalHold(st, pid, status, now);
        this._healExternalBusy(st, pid, status, now);
        continue;
      }
      const failedStuck = status === '故障' && String(st.gcodeState || '').toUpperCase() === 'FAILED' && !st.stateStale;
      // v131b（核查 P1）：failed-stuck 标记的状态出口——机端恢复健康（断电重启/人工清错，
      // 状态不再 FAILED 粘滞）→ 洗标记让机器重新对选机可见（否则 matchPrinter 永久排除，
      // 拆掉 v119「重启恢复后滞留自动开打」承诺，直到服务重启）。放闸过滤之前：
      // failed-stuck 机器带着 external 闸，闸由人工/视觉独立收尾，不挡标记出口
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
        if (isCalibrationPrint(st.subtaskName)) continue; // v228：系统校准打印对账不登记机端直打
        if (!this.externalBusy.has(pid)) {
          const file = String(st.subtaskName || '').trim() || '未知文件';
          this.externalBusy.set(pid, { at: now, file, event: 'reconciled' });
          this._logExternalJob(st.name, file, 'start', now);
          console.log(`[分发] 🔎 外部占用对账补登记：${st.name} 机端在打「${file}」（系统无在册单）——队列单自动排队`);
          plaza.append({ event: '机端直打', title: `${st.name} 检测到机端直打「${file}」（非系统派单）——系统纳入监控，队列单自动排队` });
          // v233：对账补登记的机端直打同样挂前 3 分钟特种槽误用监听（start 事件漏报兜底）
          try { if (typeof this._startDirectSpecialWatch === 'function') this._startDirectSpecialWatch(st); } catch { /* 不阻塞对账 */ }
        }
        continue;
      }
      this._healExternalBusy(st, pid, status, now); // v178 P1：事件丢失自愈（方法化供非自动机路径共用）
      if (!failedStuck || this.externalBusy.get(pid)?.event === 'failed-stuck') continue;
      // v211（审查 A 域 P1-3 实锤：getApiStates 无 rawState 字段——原判据恒 {} →
      // 温度证据恒空闲 → 「真故障不误置闸」防线不存在+播报假数据「喷嘴 0°C」。
      // 改读 printerStates 顶层归一字段（manager.getApiStates 已给 nozzleTemp 等）。
      const nozzle = Number(st.nozzleTemp) || 0;
      const nozzleTarget = Number(st.nozzleTargetTemp) || 0;
      const bedTarget = Number(st.bedTargetTemp) || 0;
      const percent = Number(st.progress) || 0;
      if (nozzle < 50 && nozzleTarget === 0 && bedTarget === 0 && percent === 0) {
        // 挂态空转：机端物理空闲（温度证据）但状态冻结在 FAILED——置保险闸打破排队死锁
        // ⚠ 故意不走 _gateSet（第三轮 C 线钉死）：保险闸必须保留下面刚写的 externalBusy
        // failed-stuck 标记——_gateSet 会把它洗掉（本文件标记出口随之失效）。这不是漏迁。
        this.externalBusy.set(pid, { at: now, file: '', event: 'failed-stuck' });
        this.receiptHold.set(pid, `external-${Date.now().toString(36)}`);
        this.receiptHoldAt.set(pid, now);
        this.persistState();
        this.trigger('receipt-ack');
        console.warn(`[分发] ⚠️ ${st.name} FAILED 挂态空转探测命中（喷嘴 ${nozzle}°C 无目标/进度 ${percent}%）——机端实际空闲，板面保险闸已挂（确认取件/视觉判定收尾），队列恢复流动`);
        plaza.append({ event: '挂态自愈', title: `${st.name} FAILED 挂态与机端实际不符（温度证据=空闲）——板面保险闸已挂，确认板面后队列继续` });
        // v170c（曼波问「机器在卡这种提醒为什么没有私信」实锤补链）：挂态命中原实现只有
        // 日志+广场事件流（页面可见），群和 DM 都没到——没人盯页面就没人知道
        // （A1mini/P1S 双挂实案）。DM reviewer/admin：机器卡了要人现场看/重启，
        // 不说没人知道（口径对齐 v159d 失联 DM）。externalBusy 防重复=同次挂态只叫一轮。
        if (typeof notifyReviewersDm === 'function') {
          notifyReviewersDm(`⚠️ ${st.name} 疑似假故障卡住：固件状态冻结在 FAILED 但机端实际空闲（喷嘴 ${nozzle}°C 无加热目标、进度 0）——已自动挂板面保险闸防止误开打。请现场查看机器屏幕报错/断电重启；恢复后队列单自动继续，无需其他操作。`);
        }
      }
      // v173（P1S external-管夹right 夜挂 8h 零触达实案 2026-12-10，曼波裁决「夜间群聊静默不变」）：
      // external 闸滞留升级补链——sweepReceiptHoldTtl 明确跳过 external-（注释称「独立升级链」
      // 但本文件从未实现，闸挂了就静默等视觉收尾，夜间 DM 静默期=无人被叫）。
      // v178 P1（工位A P1-5）：整段抽方法供非自动机路径共用（闪铸全系原被 autoDispatch
      // 过滤跳过，直打件挂闸零触达）。
      this._escalateExternalHold(st, pid, status, now);
    }
  };

  /** external- 闸滞留升级（v173 补链，v178 方法化）：挂置超 2h → plaza 留痕 + DM 最近
   *  一张系统在册单的相关人（确认人/申请人），4h 节流重催；群播纪律不变（曼波裁决：
   *  夜间必须群聊静默）——升级触达走 DM 与 plaza。自动/非自动机两路径共用。 */
  proto._escalateExternalHold = function (st, pid, status, now) {
    const extHold = this.receiptHold.get(pid);
    if (!extHold || !String(extHold).startsWith('external-')) return;
    if (['打印中', '准备中', '切片中', '暂停'].includes(status)) return;
    const holdAt = this.receiptHoldAt.get(pid) || now;
    const holdHours = (now - holdAt) / 3600000;
    if (holdHours < Number(process.env.EXTERNAL_HOLD_ESCALATE_HOURS || 2)) return;
    if (!this._externalHoldEscalate) this._externalHoldEscalate = new Map();
    const last = this._externalHoldEscalate.get(pid) || 0;
    if (now - last <= Number(process.env.EXTERNAL_HOLD_REMIND_MS || 4 * 3600 * 1000)) return;
    this._externalHoldEscalate.set(pid, now);
    if (this._externalHoldEscalate.size > 400) this._externalHoldEscalate.clear();
    plaza.append({ event: '直打闸滞留', title: `⏳ ${st.name} 机端直打件取件闸已挂 ${holdHours.toFixed(1)}h 无人确认——板上有件时队列单不开打；取件后点确认或等视觉确认板空` });
    console.warn(`[分发] ⏳ ${st.name} external 闸滞留升级：${extHold} 挂置 ${holdHours.toFixed(1)}h——DM 相关人叫人（plaza 留痕）`);
    // 定位触达对象：该机最近一张「已完成」系统单的相关人（直打件多为复刻/机端重打）
    try {
      const rec = reservationStore.list()
        // v241（A 域审查：死引用收口）：预约记录字段是 printer（store 建档/setPrinter 口径），
        // printerName 永不存在——旧第一析取支恒 false，自动匹配（无 assignedPrinter）完成的
        // 单全部漏出滞留升级 DM 定位
        .filter((r0) => (r0.printer === st.name || r0.assignedPrinter === st.name)
          && ['已完成'].includes(String(r0.status || '')))
        .sort((a, b) => String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')))[0] || null;
      const targetId = (rec && rec.receipt && rec.receipt.byId) || (rec && rec.submittedBy) || null;
      if (targetId && typeof notifyUserDm === 'function') {
        notifyUserDm(targetId,
          `📦 取件提醒：${st.name} 板上有一件机端直打的件已放置 ${holdHours.toFixed(1)}h 无人确认取走${rec ? `（可能是你的单 ${rec.id} 的复刻/直打件）` : ''}——后续排队单在等这块板。请取件后在页面点「确认取件」；板空后系统视觉确认自动放行。`);
      }
    } catch { /* 触达定位失败不阻塞巡检 */ }
  };
}

module.exports = { installExternal };
