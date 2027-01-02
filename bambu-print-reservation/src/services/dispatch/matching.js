/**
 * dispatcher 选机域（D 线拆分第三步，2026-12-05）：从 dispatcher.js 迁出的 10 个类方法
 * ——匹配主循环（match 串行串 queue×available / sortQueue 加急+FCFS / isTaskReady 冷却
 * / findAnyMatch 跨队首穿透）、回执丢失对账（reconcileLostAck 幽灵在册互换）、选机判据
 * （matchPrinter 指定即权威+品牌隔离+持闸排除 / amsCoversColors 多色覆盖 /
 * findTray 精确+家族两档）、缺料播报（notifyMaterialMissing）、排队池手动操作
 * （setQueueUrgent 置顶）。
 * installMatching 原型挂载（同 acceptance.js 模式）：方法体逐字迁移、this 语义不变、
 * 内联 require 相对路径 +1 层；announce/storeSafe/rgbToHex 是 dispatcher.js 的模块级
 * 函数（require 不可达），经 helpers 注入不复制；pure.js 纯函数同目录直接 require。
 */
const config = require('../../config');
const printerManager = require('../../printer/manager');
const reservationStore = require('../reservationStore');
const { isUnslicedFileName } = require('../../utils/fileTypes');
const { brandForFileWithMeta, trayAllowed, trayPreferred, candidateTrays, materialMatch, colorDistance, parseTaskColors, isEngineeringTask, isLocalTask, buildAmsMapping } = require('./pure');

function installMatching(proto, helpers = {}) {
  const { announce, storeSafe, rgbToHex, notifyReviewersDm } = helpers;

  /** 任务是否已过失败重试冷却期 */
  proto.isTaskReady = function (task) {
    return !task.nextMatchAt || task.nextMatchAt <= Date.now();
  };

  /** @returns {boolean} 本轮是否发生过分发动作（供 trigger 判断是否立即重跑） */
  proto.match = async function (reason) {
    let dispatched = false;
    // v217（曼波 12-24 令「先不打印了，先修视觉模块和分发逻辑」）：维护模式总闸——
    // 视觉链 P0（白环压件）修复验证期间冻结自动派单。runtime 开关（dispatcher.
    // maintenanceMode）+ admin 端点（/api/dispatch/maintenance）切换，队列/在打不受影响
    //（只停「新派单」，已开打的收尾链照走）；每次 match 被跳过都留痕防静默。
    // 回执丢失对账（2026-10-16 R-008 真单实况）：分发时 project_file 回执超时被误判失败
    // 回滚回队列，但机器实际已在打印本任务（subtask_name 匹配）——先补记为「打印中」移出
    // 队列，防机器空闲后二次开打同一文件（自愈也适用于升级部署前遗留在队列的旧案）
    // v240 审查修复（分发工位 P2）：对账是「认领」不是「派单」——提到维护模式判断之前。此前维护
    // 模式下不跑 → ack 超时回滚后的系统单被迟到的 start 事件当机端直打收尾（挂 external- 闸、
    // 写直打历史），维护解除后队列副本再分发一次。
    if (this.reconcileLostAck()) dispatched = true;
    if (this.maintenanceMode) {
      if (this.queue.length) console.log(`[分发] 🔧 维护模式：自动派单冻结（${this.queue.length} 单在队，${reason}）——视觉模块修复验证期间不派新单`);
      return dispatched;
    }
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
        // v194（H2D 003 卡单实案 12-20，缺陷①）：持闸候补必须**先认本任务的目标机**——
        // 原实现全队 entries().find() 按遍历序取第一个「空闲/可收尾」持闸机，完全不看
        // 任务指定：003 指定 H2D（H2D 挂 external 直打闸），遍历序里 A1mini（FAILED
        // 残留态同样可收尾）先命中 → 视觉模块跑去验 A1mini 的板面、003 的单据轨迹
        // 被写进「A1mini 板面初判为空」的假进度、H2D 那道闸反而没人验。
        // 目标机两源：task.assignedPrinter 指定 / 本单自身恢复闸（sweepGivenUpDialogRecovery
        // 的 _gateSet(pid, 'recover-<recordId>')）所在机。目标机没挂闸或不可收尾时
        // 才退回全队搜索（v150 旧行为兜底：无指定单被任意持闸机挡，仍要有人去验板）。
        const holdAcceptable = ([hpid, hrid]) => {
          const hst = printerManager.getApiStates().find((x) => String(x.id) === String(hpid));
          // v174b（X1C 008 卡 20h 实案续）：FAILED 残留态持闸（人因取消后固件不回
          // IDLE，canDispatchResidueFailed 温度证据空闲）也算「可收尾持闸」——
          // 否则闸挂着但机器显示故障，holdEntry 不命中走缺料分支误报
          // 「缺 PETG×#161616」（AMS 2 就是该色实锤）。与 matchPrinter candidates
          // 的 ['空闲','已完成']||canDispatchResidueFailed 口径对齐。
          return hst && (['空闲', '已完成'].includes(String(hst.status || ''))
            || printerManager.canDispatchResidueFailed(hst))
            && !String(hrid).startsWith('manual-')
            // v241（A 域审查 #9）：排 stateStale 机——幽灵空闲（断电后 status 残留「空闲」）
            // 不做验收目标，否则对着离线机反复触发拍照链、阻塞归因还写成「持闸验收中」
            // 掩盖真失联（v88 选机层/v159d 排队层都排了，唯此处漏——口径对齐）
            && !hst.stateStale;
        };
        // 目标机解析：按机名（assignedPrinter）或按闸 rid=本单 recordId（恢复闸）定位
        let holdEntry = null;
        const targetEntry = (() => {
          if (task.assignedPrinter) {
            const tp = printerManager.getAllPrinterStates().find((p) => p.name === task.assignedPrinter);
            if (tp) {
              for (const [hpid, hrid] of this.receiptHold.entries()) {
                if (String(hpid) === String(tp.id)) return [hpid, hrid];
              }
            }
          }
          for (const [hpid, hrid] of this.receiptHold.entries()) {
            if (task.recordId && String(hrid) === String(task.recordId)) return [hpid, hrid];
          }
          return null;
        })();
        if (targetEntry && holdAcceptable(targetEntry)) {
          holdEntry = targetEntry;
        } else if (!task.assignedPrinter) {
          // v204（12-23 曼波「c5p 真的在工作吗」追问实锤——002 指定 C5P，轨迹里却混进
          // A1mini 的视觉判定记录）：**指定机的单不得全队回退验别人的板**。
          // v194 缺陷①当年只修了「目标机解析」（targetEntry），漏了这条 fallback：
          // 指定机挂闸但暂不可收尾（忙/失败残留）时，仍会退回全队找第一个「可收尾持闸机」
          // → 视觉模块跑去验 A1mini 的板、本单轨迹被写进 A1mini 的判定进度——
          // 003 实案同型的「假进度」又在 002 复现。指定 = 意图边界：验板只能验目标机的板，
          // 别人的闸由别人的队列轮次触发（每 60s queue-sweep，不缺这一轮）。
          holdEntry = [...this.receiptHold.entries()].find(holdAcceptable);
        } else {
          // 指定机持闸但不可收尾：本单就在目标机闸上排队等，视觉验收由目标机自己的
          // 队列轮次/取件回执触发，不需要现在找替身机。
          holdEntry = null;
        }
        if (holdEntry) {
          this._acceptanceOnDispatch(holdEntry[0], task.recordId).catch((err) =>
            console.error('[视觉验收] 持闸候补触发失败:', err.message));
        }
        // 队首匹配不到：不阻塞后续任务，看看后面的任务有没有能匹配的
        const alternate = this.findAnyMatch(available);
        if (!alternate) {
          // v172e（R20261209-006 实案）：阻塞归因——持闸/忙机阻塞不是缺料，报「缺料等待」
          // 会误导运维去补料（实案 X1C AMS 三槽全 PETG，日志却每 10min 喊缺 PETG）。
          // 归因优先级：持闸候补（holdEntry 命中即上面刚触发过验收）> 忙机排队 > 缺料。
          if (holdEntry) {
            const now = Date.now();
            if (!this._lastHoldBlockedLog || now - this._lastHoldBlockedLog > 10 * 60 * 1000) {
              this._lastHoldBlockedLog = now;
              console.log(`[分发] ${this.queue.length} 个任务等待机道释放（${holdEntry[1]} 持闸验收中）——非缺料，闸摘后自动开打`);
            }
          } else if (task.assignedPrinter && printerManager.getAllPrinterStates().some((p) => p.name === task.assignedPrinter
            && !['空闲', '已完成'].includes(String(p.status || '')))) {
            // v241（A 域审查 #1 收口）：忙机排队档——指定机在场但非空闲（打印中/FAILED 挂态），
            // holdEntry 不命中（v204 指定机不回退验他机板）也不该落「缺料」误报；v172e 注释
            // 承诺的三档归因此前只有两档（实案：机在打、日志喊缺 PETG）
            const now = Date.now();
            if (!this._lastBusyBlockedLog || now - this._lastBusyBlockedLog > 10 * 60 * 1000) {
              this._lastBusyBlockedLog = now;
              console.log(`[分发] ${this.queue.length} 个任务等待「${task.assignedPrinter}」打完当前件（忙机排队）——非缺料，机子释放后自动开打`);
            }
          } else {
            this.notifyMaterialMissing();
          }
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
  };

  proto.sortQueue = function () {
    this.queue.sort((a, b) => {
      if (!!b.isUrgent !== !!a.isUrgent) return b.isUrgent ? 1 : -1; // 加急在前
      return (a.enqueuedAt || 0) - (b.enqueuedAt || 0);               // 先来先服务
    });
    this.queue.forEach((t, i) => {
      if (!t.enqueuedAt) t.enqueuedAt = Date.now() + i;
    });
  };

  /**
   * 队列任务 × 打印机实况对账（回执丢失自愈，2026-10-16 R-008 真单实况）：
   * 「project_file 回执超时 → 回滚重排」时机器实际已开打——若某台机器**正在打印的
   * 文件名（subtask_name）与本任务文件一致**，说明该任务其实已分发成功：补记「打印中」
   * 并移出队列（否则机器空闲后队列重试会让同一文件二次开打）。
   */
  proto.reconcileLostAck = function () {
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
        // v240 审查修复（分发工位 P2）：原双向 includes 过松——机端直打短名（屏上「再次打印」cube.3mf）
        // 可命中队列里任何含该子串的单（my cube.3mf）并把它标成打印中=该单从未打却被记完成。
        // 认领要求**去扩展名后精确相等**（机端 subtask_name 常不带扩展名/带 .3mf 变体，仅此归一）。
        const stem = (x) => x.toLowerCase().replace(/.(gcode.3mf|3mf|gcode)$/i, '');
        return sub && (sub === want || stem(sub) === stem(want));
      });
      if (!hit) continue;
      if (this.printing.has(hit.id)) continue; // 双保险（find 与 set 之间无 await，此处仅防御性）
      console.warn(`[分发] ${task.applicationNo || task.recordId} 回执丢失自愈：${hit.name} 正在打印同一文件「${hit.subtaskName}」——按已分发补记（打印中，移出队列）`);
      this.queue = this.queue.filter((t) => t.recordId !== task.recordId);
      task.startedAt = task.startedAt || Date.now();
      // v240 审查修复（分发工位 P1）：认领=开打成功，须补齐 dispatcher 里「开打成功才写」的两件事——
      // ①自动切片/工程件盘内多件一次成型 → 关续件（否则 completeTask 见 remaining>0 → 回排队 →
      //   再切一盘重打，份数单打完还会再推一份）；②供料映射随任务留存（断料登记按本单料路判方向，
      //   缺省=unknown 会错登外挂盘）——下发时的 amsFrame 不可复得，按当前料池重建并打标。
      // expectedMinutes 此处无捕获来源只能留空（巡检阈值退回默认，不编数）。
      if ((isUnslicedFileName(task.fileName || '') || isEngineeringTask(task)) && isLocalTask(task) && Number(task.remaining) > 0) {
        console.log(`[分发] ${task.applicationNo || task.recordId} 认领补记：自动切片件盘内多件一次成型——续件关闭（remaining ${task.remaining}→0）`);
        task.remaining = 0;
      }
      if (!Array.isArray(task.amsMapping2)) {
        try {
          task.amsMapping2 = (buildAmsMapping(task, hit, task.fileMeta || null).amsMapping2 || []).map((e) => ({ ...e }));
          task.amsMapping2Reconstructed = 'lost-ack-adopted';
        } catch (err) { console.warn(`[分发] ${task.applicationNo || task.recordId} 认领补记重建供料映射失败（留空）：${err.message}`); }
      }
      this.printing.set(hit.id, task);
      // v236：回执丢失自愈认领即系统预约单——清掉下发窗口被误登记的机端直打 externalBusy
      this.externalBusy.delete(hit.id);
      if (typeof this._stopDirectSpecialWatch === 'function') this._stopDirectSpecialWatch(hit.id, 'lost-ack-adopted');
      printerManager.updateState(hit.id, { activeTask: task });
      storeSafe(() => reservationStore.updateStatus(task.recordId, config.status.PRINTING, `回执丢失补记：已在 ${hit.name} 打印`, { type: 'queue' }), 'lost-ack'); // v168 类型化（裁决②）：补记=回队列/在打语义，复用 queue 族
      healed = true;
    }
    return healed;
  };

  /**
   * 多色匹配（2026-10-05）：打印机 AMS 是否覆盖全部颜色——逐色找近似色槽、
   * 各色不共槽，材料精确全过或家族全过两档。needMaterial 留空（材料反推场景）
   * 材料维度放行、仅要求槽上有料（2026-10-07 修复：materialMatch 空串恒 false，
   * 原实现会让「多色+材料留空」永远选不中机）
   */
  proto.amsCoversColors = function (printer, colors, needMaterial, trayOpts = {}) {
    const m = String(needMaterial || '').trim().toUpperCase();
    // v185b（005 型第二形态）：候选料池统一走 pure.candidateTrays 单一真源——
    // 特种槽隔离（v124）+ v182 单喷嘴外挂/AMS 互斥在此生效，与映射层 buildAmsMapping
    // 看到同一个池子。此前本处内联特种隔离但无互斥、findTray 两者皆无：单喷嘴机
    // AMS+外挂混装时选机层 sees 被互斥的 AMS 槽选中，映射层才拒收（白忙一轮）
    const trays = candidateTrays(printer, { exclude: trayOpts.exclude });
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
  };

  /** 为单个任务选机：指定打印机 → 多色覆盖 → AMS 精确 → AMS 家族 */
  proto.matchPrinter = function (task, available) {
    // 双保险：只考虑真正空闲且支持自动分发的打印机（调用方列表未过滤时也不误选）；
    // 静止的残留故障（FAILED 挂态，指令免疫）同空闲放行——2026-10-16 方案B
    // （新任务开打自动顶掉残留；有在打痕迹的真故障仍拒绝）；
    // 文件格式↔品牌隔离（2026-10-14 双品牌批）：拓竹 3mf 与闪铸 gcode 切片格式互不
    // 兼容，跨品牌分发=打出废件，匹配层直接不可见。
    // v187（曼波令「自切片产物通吃所有机型」）：未切片模型（stl/step）**与工程 3mf** 豁免
    // 本品牌过滤——两者切片前无固有品牌，分发时刻按目标机型现场切片（拓竹/闪铸各自 Orca 档），
    // 故两种品牌的机都可入候选；切片产物（3mf/gcode）仍硬隔离（内嵌品牌锁死）。
    // v187 出单核查 P1-2：工程 3mf 判定统一走 pure.isEngineeringTask（谓词不等价死单）。
    const fileIsUnsliced = isUnslicedFileName(task.fileName || '');
    const fileIsEngineering = isEngineeringTask(task);
    const candidates = (available || []).filter(
      (p) => p.autoDispatch
        && (['空闲', '已完成'].includes(p.status) || printerManager.canDispatchResidueFailed(p))
        && (fileIsUnsliced || fileIsEngineering || brandForFileWithMeta(task.fileName, task.machineModel) === (printerManager.brandOf(p.model) || 'bambu'))
        // 取件闸硬条件：持闸机不可选（v128 与门 _autoGateOpen 因 releaseGate 零写入恒假，
        // v167 死链清理后等价化简；manual-* 人工置闸同样不经视觉自动放行）
        && !this.receiptHold.has(p.id)
        && !this.storageHold.has(p.id)
        // v131 外部占用：机端直打中（对账窗口内状态短暂空闲也不直打——防撞板）
        && !this.externalBusy.has(Number(p.id))
    );

    // 切片直通件不做自动分发（2026-10-28 曼波令「自动分发只对纯 step 有效」）：切片文件
    // 内嵌机型锁死切片 profile，品牌级自动匹配会让 A1 mini 的件落到 X1C（机端 preset
    // 不匹配/打废）——无指定即滞留提示，等审批补指定；模型直投单（STEP/STL，分发时刻
    // 现场切片）与工程 3mf（v187 豁免口径，上游 284 行品牌过滤已放行）才具备自动匹配资格
    // v241（A 域审查 #2 收口）：此前本闸漏豁免工程 3mf——上方注释承诺「工程 3mf 两品牌
    // 都可入候选」，但无指定机工程件走到这里就被 return null（入队即死滞留，与 v187 矛盾）
    if (!task.assignedPrinter && !fileIsUnsliced && !fileIsEngineering) {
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
      const heldPrinter = printerManager.getAllPrinterStates().find((p) => p.name === task.assignedPrinter);
      const heldGateKey = heldPrinter ? String(this.receiptHold.get(heldPrinter.id) || '') : '';
      if (!named && heldPrinter && this.receiptHold.has(heldPrinter.id)) {
        // v99 排队池语义：指定机在「等取件回执」态 = 本单排队等待（非故障滞留）——
        // 闸摘（确认取件/视觉验收放行）后下一轮匹配自动开打。日志节流同滞留口径
        const now = Date.now();
        // v180（闸后等待状态刷新，H2D R标.stl 挂两天实案）：板上件滞留期间排队单轨迹
        // 停在入队那一刻，用户看不到「为什么不动」——闸后等待超 4h 补一条滞留轨迹。
        // 每任务只刷一次（_stallNoted 内存态防重，不进 statePayload，同 _rejectionNoted 契约）
        if (!task._holdSinceAt) task._holdSinceAt = now; // 首次进入闸后等待时刻（滞留计时锚，env 同款 VISUAL_OCCUPIED_ESCALATE_MS）
        const stallMs = Number(process.env.VISUAL_OCCUPIED_ESCALATE_MS || 4 * 60 * 60 * 1000);
        if (!task._stallNoted && now - task._holdSinceAt > stallMs) {
          task._stallNoted = true;
          try {
            if (reservationStore.get(task.recordId)) {
              storeSafe(() => reservationStore.appendHistory(task.recordId,
                `仍在等待「${task.assignedPrinter}」板面清空——板上件滞留（视觉每轮自动复核中，取件后自动开打）`,
                { type: 'queue-hold' }), 'queue-hold-stall');
            }
          } catch { /* external/镜像单跳过 */ }
        }
        if (!task._holdWaitLoggedAt || now - task._holdWaitLoggedAt > 10 * 60 * 1000) {
          task._holdWaitLoggedAt = now;
          console.log(`[分发] ${task.applicationNo || task.recordId} 指定机「${task.assignedPrinter}」等待取件回执放行——本单排队中，闸摘后自动开打`);
          // v162（曼波令「加一个状态量叫视觉模块工作中」）：排队单轨迹落可见状态——
          // 用户看得到「在等视觉确认」而不是以为系统卡死；节流 10min 与日志口径一致
          // v163 轮3（A 线 P2-1）：末条同文案不追加——10min 节流窗内每轮都 append 新条
          // 会把关键历史顶出 HISTORY_CAP（闸久挂 ≈144 条同文案刷屏）
          try {
            if (reservationStore.get(task.recordId)) {
              const rec = reservationStore.get(task.recordId);
              const lastNote = Array.isArray(rec.history) && rec.history.length ? String(rec.history[rec.history.length - 1].note || '') : '';
              // v241（A 域审查 #8 收口）：manual- 运维闸不经视觉自动放行（acceptance/matching
              // 多处钉死）——旧文案对 manual- 闸承诺「视觉工作中…无需人工」是等不来的空头支票，
              // 分流为运维闸专属文案；视觉放行语义只对系统挂的闸成立
              const noteTxt = heldGateKey.startsWith('manual-')
                ? `⏸ 运维压闸中：「${task.assignedPrinter}」被管理员手动挂闸（不经视觉自动放行）——管理员清闸或确认取件后本单开打`
                : `👁 视觉模块工作中：等待「${task.assignedPrinter}」板面清空确认（上一单取件闸）——确认通过后本单自动开打，无需人工`;
              if (!lastNote.includes('视觉模块工作中') || lastNote !== noteTxt) {
                storeSafe(() => reservationStore.appendHistory(task.recordId, noteTxt, { type: 'visual-start' }), 'visual-working');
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
      // v186（异源核查 P1-3，曼波令「恢复应该是排队流做的事」延伸）：busyWaiting 补
      // 暂停/准备中/切片中/外部占用对账窗口——此前只认「打印中」与 FAILED，指定机处于
      // 这些可自愈态时落到下方滞留分支（日志「当前不可用」+模型直投单每 30min 劝人改派
      // DM），与选机层 v159h（暂停并入 busySame）/v131b（externalBusy 按忙排队）口径分叉：
      // 选机认为能排队、分发当滞留处理。补后统一为「排队等待自愈」，FAILED 单独保留 DM 提醒。
      // v186 出单核查 P1-1 收口：整体排除 stateStale——失联机的「最后报文状态」不可信
      // （manager 对失联保留旧状态渲染），落它头上排队=静默死等且永不触发失联告警；
      // 须放行到下方滞留分支走 v159d 失联 DM+群播（X1C 2026-12-02 实案同型）。
      const busyWaiting = !namedState.stateStale && (
        namedState.status === '打印中'
        || namedState.status === '暂停'
        || namedState.status === '准备中'
        || namedState.status === '切片中'
        || this.externalBusy.has(Number(namedState.id)) // v131b 同款：直打对账窗口（状态短暂空闲也不直打）
        || (namedState.status === '故障' && String(namedState.gcodeState || '').toUpperCase() === 'FAILED'
          && !printerManager.canDispatchResidueFailed(namedState)));
      if (!named && busyWaiting) {
        const now = Date.now();
        if (!task._busyWaitLoggedAt || now - task._busyWaitLoggedAt > 10 * 60 * 1000) {
          task._busyWaitLoggedAt = now;
          const isFailedWait = namedState.status === '故障';
          const waitWhy = isFailedWait ? 'FAILED 挂态——本单排队等待重启恢复后自动开打'
            : namedState.status === '暂停' ? '暂停中——本单排队，续料恢复打完自动开打'
              : this.externalBusy.has(Number(namedState.id)) ? '机端直打对账中——本单排队，直打件收尾后自动开打'
                : `${namedState.status || '忙'}——本单排队等待释放后自动开打`;
          console.log(`[分发] ${task.applicationNo || task.recordId} 指定机「${task.assignedPrinter}」${waitWhy}`);
          // v170c（同挂态探测 DM 批）：FAILED 挂态等待原实现只有 console.log（10min 节流）
          // ——申请人没人知道（A1mini/P1S 双挂实案）。打印中等待是正常排队不打扰；
          // FAILED=需要人现场处理机器，申请人 DM 3h 节流。
          // v170f（曼波令「只有报错群播报和私聊双路」）：挂态等待非报错，收群播。
          if (isFailedWait && (!task._failedWaitHintAt || now - task._failedWaitHintAt > 3 * 60 * 60 * 1000)) {
            task._failedWaitHintAt = now;
            const waitMsg = `🔧 ${task.applicationNo || task.recordId} 指定的 ${task.assignedPrinter} 固件挂故障态（FAILED）——本单排队等它恢复后自动开打（恢复=屏幕清错或重启，队列不用重新提交）。恢复后无需任何操作；如急可联系管理员改派其它机器。`;
            try {
              require('../reservation').notifyApplicantDm(task.recordId, waitMsg);
            } catch { /* 单不在本地 store（external/镜像）跳过 */ }
          }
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
              // v170f（曼波令「只有报错群播报和私聊双路」）：改派建议收群播——改派动作
              // 由申请人做，DM 申请人（30min 节流键 _reassignHintAt 保留）
              try {
                require('../reservation').notifyApplicantDm(task.recordId,
                  `📋 你的打印单 ${task.applicationNo} 指定的 ${task.assignedPrinter} 暂不可用（忙/失联）。该单是模型直投（分发时现场切片，机型可换）：${alt.map((p) => p.name).join('、')} 空闲且兼容——可在主页该单上点「改派」一键换机。`);
              } catch { /* 单不在本地 store 跳过 */ }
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
              require('../../feishu/bot').buildTextCard(staleMsg),
              (err) => console.error('[分发] 失联提醒播报失败:', err.message)
            );
            if (task.recordId && task.submittedBy) {
              require('../reservation').notifyApplicantDm(task.recordId,
                `📡 你的打印单（${(task.fileName || '').slice(0, 30)}）滞留：指定打印机 ${task.assignedPrinter} 已失联${staleFailNote ? `（${staleFailNote}）` : ''}——需要现场查看/重启机器后自动继续，或联系管理员改派`);
            }
            // v203（曼波 12-22「离线机器直接标记为离线」）：单据轨迹同步落「机器离线」条目——
            // 此前失联只有 DM/群播，轨迹里最后一条还是「视觉模块工作中」，用户在列表页
            // 看到的是系统在干活，实际是指定机 10 小时没报文了（P1S 12-22 实案）。
            // 1h 节流与 DM 同键（_staleHintAt），每轮不刷屏。
            try {
              if (reservationStore.get(task.recordId)) {
                storeSafe(() => reservationStore.appendHistory(task.recordId,
                  `📡 指定打印机「${task.assignedPrinter}」离线（长时间无状态报文${staleFailNote ? `，最后状态：${staleFailNote}` : ''}）——本单暂停等待，机器恢复后自动继续；需急可联系管理员改派`,
                  { type: 'printer-offline' }), 'printer-offline');
              }
            } catch { /* external/镜像单跳过 */ }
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
        try { _isSpecialSlot = require('../specialSlotsStore').isSpecial(named.name, pt.slot); } catch { /* 无清单 */ }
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
          task._rejectionNoted = true; // ⚠ 仅内存态、不进 statePayload（同 settle.js _terminated 契约）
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
  };

  proto.findTray = function (printer, needMaterial, colorRgb, level, opts = {}) {
    // v185b：候选池统一走 candidateTrays 单一真源（特种槽隔离+单喷嘴外挂互斥与映射层
    // 同口径）。此前只有 trayAllowed——特种槽/被互斥料道对选机层可见，选中后才在映射层
    // 被拒（材料不匹配拒收白忙一轮，005 型第二形态）。需求为空时优先命 prefer 槽
    const trays = candidateTrays(printer, { exclude: opts.exclude });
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
  };

  /**
   * 排队池手动操作（v125 曼波令「排队池手动操作功能」）：置顶/取消加急——
   * urgent=true 加急置顶（isUrgent 驱动 sortQueue 排队首），false 恢复先来先服务。
   * reviewer+ 端点消费（审批台排队池按钮）。
   */
  proto.setQueueUrgent = function (recordId, urgent) {
    const task = this.queue.find((t) => t.recordId === recordId);
    if (!task) throw new Error(`任务不在排队池中: ${recordId}`);
    task.isUrgent = Boolean(urgent);
    this.sortQueue();
    this.persistState();
    console.log(`[分发] 排队池置顶调整：${recordId} → ${urgent ? '加急置顶' : '常规序'}`);
    this.trigger('queue-sweep');
    const pos = this.queue.findIndex((t) => t.recordId === recordId);
    return { recordId, urgent, position: pos + 1, queueLength: this.queue.length };
  };

  /** 遍历整个队列找任何一个能匹配的组合（避免队首缺料阻塞整条队列；冷却中的任务跳过） */
  proto.findAnyMatch = function (available) {
    for (const task of this.queue) {
      if (!this.isTaskReady(task)) continue;
      const printer = this.matchPrinter(task, available);
      if (printer) return { task, printer };
    }
    return null;
  };

  proto.notifyMaterialMissing = function () {
    const now = Date.now();
    if (now - this.lastMaterialRemind < config.dispatch.materialRemindMinutes * 60 * 1000) return;
    const needs = this.queue
      .slice(0, 5)
      .map((t) => `${t.materialType || '任意材料'}×${t.color || '任意颜色'}（${t.applicationNo || t.fileName || t.recordId}）`)
      .join('；');
    // v170e（曼波「群一直播报」实锤）：缺料集合不变不重发——008 缺 TPU 卡住期间每
    // 30min 一张同文卡刷屏（v170b 群播复活后原频率设计全暴露）。集合变化（新任务缺料/
    // 换任务）才立即发；不变则重发间隔翻倍到 2h 防遗忘。
    if (needs === this._lastMaterialNeeds && now - this.lastMaterialRemind < 2 * 60 * 60 * 1000) return;
    this.lastMaterialRemind = now;
    this._lastMaterialNeeds = needs;
    // v170f（曼波令「只有报错群播报和私聊双路」）：缺料提醒收群播——补料要人到场，
    // 改 DM reviewer/admin（频率节流 v170e 保留：集合不变 <2h 跳过）
    if (typeof notifyReviewersDm === 'function') {
      notifyReviewersDm(`⚠️ 缺料提醒：${this.queue.length} 个打印任务因缺料等待——${needs}。请为对应打印机补料，装好后自动开始打印。`);
    } else {
      announce('缺料提醒', require('../../feishu/bot').buildMaterialMissingCard(this.queue.length, needs), (err) =>
        console.error('[分发] 缺料提醒播报失败:', err.message)
      );
    }
    console.log(`[分发] ${this.queue.length} 个任务缺料等待: ${needs}`);
  };
}

module.exports = { installMatching };
