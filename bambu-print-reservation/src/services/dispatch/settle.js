/**
 * dispatcher 收尾域（D 线拆分第三步，2026-12-05）：从 dispatcher.js 迁出的 12 个类方法
 * ——人工停机链（stopWithRetry/markHumanStop/clearHumanStop/consumeHumanStop/
 * finalizeHumanStop）、任务三态收尾（completeTask 成功置闸 / humanTerminateTask 人因
 * 取消不重排 / failTask 失败重排——v163 双 P0 修复后的收尾链，迁移零逻辑改动）、
 * 观测面（getQueueSnapshot/getPrintingSnapshot/listGivenUp）、printing 幽灵巡检
 * （sweepStalePrinting，定时器接线留主文件 start()）。
 * installSettle 原型挂载（同 acceptance.js 模式）：方法体逐字迁移、this 语义不变、
 * 内联 require 相对路径 +1 层；announce/storeSafe/sendFailureReport/
 * cleanupMachineAfterJob/REPRINT_GUARD_MS 是 dispatcher.js 的模块级函数/常量
 * （require 不可达），经 helpers 注入不复制；pure.js 纯函数同目录直接 require。
 */
const config = require('../../config');
const bitableApi = require('../../feishu/bitable');
const printerManager = require('../../printer/manager');
const reservationStore = require('../reservationStore');
const plaza = require('../plaza');
const { buildJobFailedCard } = require('../../feishu/bot');
const { isLocalTask, isMirrorTask, staleThresholdMs, HUMAN_STOP_TTL_MS } = require('./pure');

function installSettle(proto, helpers = {}) {
  const { announce, storeSafe, sendFailureReport, cleanupMachineAfterJob, REPRINT_GUARD_MS } = helpers;

  /** 打印中取消的停机指令：失败重试一次，仍失败群播人工介入（v56 竞态批修复） */
  proto.stopWithRetry = function (printerId, task, printer, retries) {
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
      require('../reservation').notifyApplicantDm(task.recordId,
        `⚠️ 你的打印任务 ${task.recordId} 已取消，但打印机停机指令下发失败——机器可能仍在打印，已通知管理员人工处理`);
    });
  };

  /**
   * 标记「人工停机意图」（2026-10-19 曼波令：手动取消直接落已取消，不回排队）。
   * 系统发起的停止没有 0300-400C fail_reason，单靠码表会误走 failTask；标记同时
   * 写进 task.humanStopRequested（随状态文件落盘，重启后仍能按取消收尾）。
   */
  proto.markHumanStop = function (printerId, reason = '人工停止') {
    const key = Number(printerId);
    this.humanStops.set(key, { at: Date.now(), reason: String(reason || '人工停止') });
    const task = this.printing.get(key);
    if (task) task.humanStopRequested = true;
    this.persistState();
  };

  /** 停止指令未生效时撤销标记，避免把后续真实失败误判成人工取消 */
  proto.clearHumanStop = function (printerId) {
    const key = Number(printerId);
    this.humanStops.delete(key);
    const task = this.printing.get(key);
    if (task) task.humanStopRequested = false;
    this.persistState();
  };

  proto.consumeHumanStop = function (printerId) {
    const key = Number(printerId);
    const hit = this.humanStops.get(key);
    this.humanStops.delete(key);
    if (!hit) return null;
    return Date.now() - hit.at <= HUMAN_STOP_TTL_MS ? hit : null;
  };

  /**
   * 系统停止确认后立即按人工取消收尾（2026-10-19 曼波令）：不依赖打印机后续
   * failed/idle 事件（事件可能丢失/延迟）——停机制令确认生效即落「已取消」。
   * 事件先到也无妨：humanTerminateTask 幂等，第二次找不到在册任务直接返回。
   */
  proto.finalizeHumanStop = async function (printerId, reason = '人工停止') {
    const key = Number(printerId);
    const task = this.printing.get(key);
    if (!task) { this.clearHumanStop(key); return null; }
    const printer = printerManager.getPrinterState(key) || { id: key, name: `打印机${key}`, model: '' };
    await this.humanTerminateTask(task, printer);
    this.clearHumanStop(key);
    return task.recordId;
  };

  proto.completeTask = async function (task, printer) {
    if (this.printing.get(printer.id) !== task) return;
    this.printing.delete(printer.id);
    printerManager.updateState(printer.id, { activeTask: null });
    // 打完等回执闸（2026-10-28 曼波令）：板上件被确认取走前，本机不开打下一件。
    // 续打单（hasMore）同样置闸——取件后再打下一盘。v99：挂置时刻随闸记录（TTL 计时源）
    // v165 gates 收敛：原子 _gateSet（TTL 计时源/孤儿清内建）
    this._gateSet(printer.id, task.recordId);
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
    // v170j（曼波令「提示取件人取走时若机子为 A5P 需额外点一次确认」实案闭环）：闪铸系
    // 完成弹窗挡上传已实锤（setClearPlatform ACK 空转远程清不掉）——从源头消灭：取件 DM
    // 带上「取件后顺手点掉屏幕弹窗（点确认勿点再次打印）」，弹窗在取件环节被人清掉，
    // 下一单上传不再撞 RST 熔断
    const dialogHint = printer.brand === 'flashforge'
      ? '\n\n⚠️ 取件后请顺手在机器屏幕上点掉「打印完成」弹窗（点【确认】——勿点「再次打印」，会重打这一单）：弹窗不点会挡住下一单的文件上传。'
      : '';
    // 私信申请人（2026-10-28 曼波令「群播全面关闭转私信」）：fire-and-forget 永不阻塞收尾
    require('../reservation').notifyApplicantDm(task.recordId,
      pickup
        ? `✅ 你的打印件已完成（${printer.name}）\n\n到实验室取件后，直接回复这条格式确认：\n/print-pickup ${pickup.code}\n\n（24 小时内有效；确认后我会清理打印机状态并放行队列里的下一件）${dialogHint}`
        : `✅ 你的打印件已完成（${printer.name}）——请到实验室取件，并在预约界面点「确认取件」后队列才会继续${dialogHint}`);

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
            require('../trainingStore').setOutcomeBySource(task.recordId, {
              status: '成功', recordedBy: '打印系统', issues: `打印完成 @ ${printer.name}`,
            });
            // 自举摆向标签（2026-10-27 特征标签批）：自动摆向打印成功 = 朝向经现实验证，
            // 记弱标签（fitter 低权重防偏见强化）；人工/专家标签已在则 trainingStore 不覆盖
            if (task.usedOrientation) {
              const modelOrient = require('../modelOrient');
              const up = modelOrient.candidateUpAxis(task.usedOrientation);
              require('../trainingStore').setOrientationBySource(task.recordId, {
                quaternion: modelOrient.quaternionFromUpAxis(up),
                source: 'auto-confirmed',
                note: task.usedOrientation.note || '',
              });
            }
            // 耗时/耗材统计标签（2026-10-27 特征标签批）：时间与耗材模型的校准素材
            require('../trainingStore').setSliceStatsBySource(task.recordId, {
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

    // v170f（曼波令「打印完成这类不要群播，私信播报即可，只有报错群播报和私聊双路」）：
    // 完成卡收群播——申请人私信（取件码 DM）+plaza 事件流已覆盖
    // announce(`完成卡 ${task.recordId}`, buildJobFinishCard(task, printer), ...);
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
    // v169 耗材决策台账回联：开打时落过 decision 快照（task.decisionId）的单，完成时回写
    // outcome=success——决策↔结果配对是特征回归训练素材的关联回路
    if (task.decisionId) {
      try {
        require('../materialLedger').appendOutcome({
          decisionId: task.decisionId,
          outcome: 'success',
          actualMinutes: task.startedAt ? Math.round((Date.now() - task.startedAt) / 60000) : null,
        });
      } catch (err) { console.warn('[耗材台账] 回联失败（不影响主流程）:', err.message); }
    }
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
      // v170f：续件排队卡收群播（续件入队走 plaza+单据轨迹，私信域不打扰）
    }
    console.log(`[分发] 完成: ${task.applicationNo || task.recordId} @ ${printer.name}`);
    this.trigger('task-finish');
  };

  /**
   * 机器端人工终止（2026-10-16 曼波令）：打印在机器上被手动取消（fail_reason 命中
   * HUMAN_CANCEL_FAIL_CODES）——**人的决定，系统不跟人对着干**：不重排队、不自动重发。
   * 口径对齐网页端取消：本地单置「已取消」（如需继续用「复刻」一键重开）+ 播报终止卡。
   * 与 failTask 的差别：不消耗重试次数、不进 givenUp——这不是失败，是人工终止。
   * v159c：支持 opts 定制轨迹/通知文案——早期失败熔断（progress=0 文件级失败主动取消）
   * 复用本收尾（挂残件闸/置已取消/DM），但文案写「系统熔断」而非「人工取消」防误导。
   */
  proto.humanTerminateTask = async function (task, printer, opts = {}) {
    const noteText = opts.noteText || '已被人工取消（打印机屏幕或控制台）——系统不自动重发（如需继续请「复刻」该单）';
    const dmText = opts.dmText || '⏹ 你的打印单已被人工停止（打印机屏幕或控制台）——系统不自动重发；如需继续，请在预约页面用「复刻」重新提交';
    const gateReason = opts.gateReason || '人工取消';
    // v163 轮3（C 线 C3）：幂等标记——v161b 放宽 printing 守卫后「printing 为空时二次
    // 调用全量重跑」（再挂闸/再 DM/再终止卡），双 fire 场景（同轮 match+findAnyMatch
    // 双扫、控制台 stop 与 failed 事件同时到达）失去防线。一次性收尾标记随任务对象。
    if (task && task._terminated) return;
    if (task) task._terminated = true; // ⚠ 仅内存态、不进 statePayload（重启后丢失）——givenUp 恢复走 manualDispatch 干净起点不重扫收尾链；若未来加自动重扫须先持久化本标记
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
    // v169 耗材决策台账回联：人工终止/熔断记 cancelled（含分发期拒收——decisionId 尚未
    // 落（拒收发生在映射抛错前）时自然跳过）
    if (task && task.decisionId) {
      try {
        require('../materialLedger').appendOutcome({
          decisionId: task.decisionId,
          outcome: 'cancelled',
          actualMinutes: task.startedAt ? Math.round((Date.now() - task.startedAt) / 60000) : null,
          reason: opts.noteText || gateReason,
        });
      } catch { /* 台账旁路 */ }
    }

    if (isLocalTask(task)) {
      storeSafe(() => reservationStore.updateStatus(
        task.recordId,
        config.status.CANCELLED,
        noteText
      ), 'human-terminate');
      require('../reservation').notifyApplicantDm(task.recordId, dmText);
    } else if (isMirrorTask(task)) {
      await bitableApi
        .updateRecord(config.bitable.reservationTableId, task.recordId, {
          '申请状态': config.status.CANCELLED,
        })
        .catch((err) => console.warn('[分发] 镜像表写回失败（路线 A 后镜像单零生产者，遗留兼容分支）:', err.message));
    }

    // v170f：终止卡（人工取消，非报错）收群播——申请人 DM（上方 dmText）+plaza 已覆盖
    // announce(`终止卡 ${task.recordId}`, buildJobCancelledCard, ...);
    plaza.append({ event: '人工终止', title: `${task.applicationNo || task.recordId} @ ${printer.name}：人工取消` });
    console.log(`[分发] 人工终止: ${task.applicationNo || task.recordId} @ ${printer.name}（人工取消，不重发）`);
    this.trigger('task-human-terminated');
  };

  proto.failTask = async function (task, printer, reason) {
    if (this.printing.get(printer.id) !== task) return;
    this.printing.delete(printer.id);
    printerManager.updateState(printer.id, { activeTask: null });
    // v146（曼波裁决）：失败收尾挂闸——断料/堵料/跌件后板上常有残件，重排单在验收
    // 放行前不会直打（matchPrinter 排除持闸机）；清残件后发单验收板空即自动接续
    this._gateResidueAfterStop(printer, task, `失败：${String(reason || '').slice(0, 40)}`);
    // v169 耗材决策台账回联：本次开打映射的决策记失败 outcome（重试会生成新 decisionId，
    // 每次尝试独立成对——训练侧按 pair() 关联后自行取舍）
    if (task.decisionId) {
      try {
        require('../materialLedger').appendOutcome({
          decisionId: task.decisionId,
          outcome: 'fail',
          actualMinutes: task.startedAt ? Math.round((Date.now() - task.startedAt) / 60000) : null,
          reason,
        });
      } catch { /* 台账旁路，不阻塞失败收尾主链 */ }
    }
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
      storeSafe(() => reservationStore.updateStatus(task.recordId, config.status.QUEUED, `打印失败重排：${reason}`, { type: 'fail' }), 'fail'); // v168 类型化（裁决②）
      require('../reservation').notifyApplicantDm(task.recordId,
        // v241（A 域审查）：自增在 DM 之后（346 行）——直接读 task.dispatchRetries 首败显示
        // 「第 0/3 次」；DM 预告的是即将进行的这一次重试，用 +1 口径
        `⚠️ 你的打印单失败（${String(reason || '未知').slice(0, 80)}），已自动重新排队（第 ${(task.dispatchRetries || 0) + 1}/${config.dispatch.maxRetries} 次重试）——若反复失败会转入放弃池等人工处理`);
      // 入库样本失败回填（2026-10-16）：重试若成功会再覆盖为「成功」——末次真实结果为准
      try {
        const rec = reservationStore.get(task.recordId);
        if (rec && rec.sample && rec.sample.sampleEntry && (rec.sample.sampleId || (Array.isArray(rec.sample.sampleIds) && rec.sample.sampleIds.length))) {
          require('../trainingStore').setOutcomeBySource(task.recordId, {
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
        .catch((err) => console.warn('[分发] 镜像表写回失败（路线 A 后镜像单零生产者，遗留兼容分支）:', err.message));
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
      require('../reservation').notifyApplicantDm(task.recordId,
        `⚠️ 你的打印单在短时间内连续失败两次（${String(reason || '').slice(0, 60)}）——已停止自动重打，转人工处理：确认不是人为停止后可让管理员恢复，或直接「复刻」重新提交`);
      announce(
        `失败卡 ${task.recordId}`,
        require('../../feishu/bot').buildJobFailedCard(task, printer, `打印失败：${reason}；短时间连续失败，已停止自动重打，转人工处理`),
        (err) => console.error('[分发] 失败播报失败:', err.message)
      );
      return;
    }
    if (task.dispatchRetries >= config.dispatch.maxRetries) {
      console.error(`[分发] 任务 ${task.recordId} 运行期失败已重试 ${task.dispatchRetries} 次，退出队列，请人工处理`);
      this.givenUp.set(task.recordId, task);
      announce(
        `失败卡 ${task.recordId}`,
        require('../../feishu/bot').buildJobFailedCard(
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
      // v170f（曼波令「报错群播报和私聊双路」）：重试中也是报错——补申请人 DM（30min
      // 节流防冷却循环刷屏；终局（上限/连续失败）分支的 DM 上方已有）
      if (!task._failDmAt || Date.now() - task._failDmAt > 30 * 60 * 1000) {
        task._failDmAt = Date.now();
        try {
          require('../reservation').notifyApplicantDm(task.recordId,
            `⚠️ 你的打印单（${(task.fileName || '').slice(0, 30)}）打印失败（${String(reason || '').slice(0, 60)}），已自动重新排队（第 ${task.dispatchRetries}/${config.dispatch.maxRetries} 次重试）——重试仍失败会通知你；如急可联系管理员。`);
        } catch { /* 单不在本地 store 跳过 */ }
      }
      announce(
        `失败卡 ${task.recordId}`,
        require('../../feishu/bot').buildJobFailedCard(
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
  };

  /** 队列快照（指令/接口展示用） */
  proto.getQueueSnapshot = function () {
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
      // v168 E-4（等待时长透出）：本单被上一单取件闸挡住时透出挂闸时刻（ms 时间戳）——
      // 前端「等取件道」显示「已等 Xh / 24h TTL」。assignedPrinter 是机名而 receiptHold 键是
      // 机 id（同 nudgeQueueHolder 定位链），先经 printerManager 解析；无指定机/机不在册/
      // 该机无闸 = null（正常排队或等打印释放）。只加字段不改既有字段
      holdAt: (() => {
        if (!t.assignedPrinter) return null;
        const st = printerManager.getAllPrinterStates().find((p) => p.name === t.assignedPrinter);
        if (!st) return null;
        return this.receiptHold.has(st.id) ? (this.receiptHoldAt.get(st.id) || null) : null;
      })(),
      // v240（分发流水线「卡在哪、卡了多久」）：入队时刻（ms 时间戳；v99 排队池入队时落 task.enqueuedAt），
      // 旧快照/未落盘任务为 null——前端与 pipelineStages 据此算「等了多久」，不得用 0 顶替
      enqueuedAt: Number(t.enqueuedAt) > 0 ? Number(t.enqueuedAt) : null,
    }));
  };

  /**
   * printing 幽灵巡检（2026-09-13）：任务打印中时长超过巡检阈值且打印机实况已回
   * 空闲/已完成 → 补跑 completeTask（表格状态与队列收尾）；实况仍在打印 → 继续等。
   * 阈值动态化（2026-10-08）：有打印机上报预估时长（expectedMinutes）按「预估×2 且 ≥1h」，
   * 无预估退回固定 12h（见 staleThresholdMs）
   */
  proto.sweepStalePrinting = async function () {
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
          this._gateSet(printerId, task.recordId); // v165：续打单同样等取件回执（同 completeTask，原子挂闸）
          // v240 审查修复（分发工位 P2）：续件分支同样清在册任务（与下方完成分支/completeTask 对齐）——残留
          // activeTask 会让随后 FAILED 粘滞时 canDispatchResidueFailed 恒 false，续件被当「有在打痕迹的真故障」死等
          // v241（A 域审查 #4）：续件分支补 cleanupMachineAfterJob（与完成分支 496/completeTask 211 对齐）——
          // 闪铸盘完成弹窗不清理的话，下一单上传撞 RST
          printerManager.updateState(printerId, { activeTask: null });
          cleanupMachineAfterJob(printerId, state.name);
          const pickup = this.issuePickupCode(printerId, task.recordId);
          storeSafe(() => reservationStore.updateStatus(task.recordId, config.status.QUEUED, `巡检补记：完成 1 件（还剩 ${task.remaining} 件），自动续打下一件`), 'sweep-continue');
          require('../reservation').notifyApplicantDm(task.recordId,
            pickup
              ? `✅ 你的打印件已完成（${state.name || printerId}）\n\n取件后回复：/print-pickup ${pickup.code}\n\n（确认后队列里的下一件才会继续）`
              : `✅ 你的打印件已完成（${state.name || printerId}）——取件后请在预约界面确认，队列继续`);
          console.log(`[分发] 巡检份数续打: ${task.applicationNo || task.recordId} 剩余 ${task.remaining} 件重新入队`);
          released = true;
          continue;
        }
        printerManager.updateState(printerId, { activeTask: null });
        this._gateSet(printerId, task.recordId); // v165：打完等回执闸（同 completeTask，原子挂闸）
        // 审批源不写镜像表（同 completeTask 守卫）：写 instance_code 必然失败，白刷错误日志
        if (isLocalTask(task)) {
          storeSafe(() => reservationStore.updateStatus(task.recordId, config.status.COMPLETED, `巡检补完成 @ ${state.name || printerId}`), 'sweep-complete');
        } else if (isMirrorTask(task)) {
          await bitableApi
            .updateRecord(config.bitable.reservationTableId, task.recordId, { '申请状态': config.status.COMPLETED })
            .catch((err) => console.error('[分发] 巡检补完成写表失败:', err.message));
        }
        // v170f：巡检补完成卡收群播（申请人 DM 已在同段上方）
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
          require('../reservation').notifyApplicantDm(task.recordId,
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
          require('../reservation').notifyApplicantDm(task.recordId,
            `⏳ 提醒（第 ${first.count}/3 次）：你的打印单在 ${state.name || printerId} 上${state.stateStale ? '失联' : '暂停'}已 ${hoursGone}h——仍需现场处理，超 6h 将按失败收尾重排`);
        }
      }
    }
    // 收尾必须落盘（2026-09-17）：不落盘则崩溃后幽灵 printing 从状态文件复活，重复补发完成卡；
    // 释放出的打印机立即补一轮匹配让队列任务顶上（matching 串行闸防重入，幂等）
    this.persistState();
    if (released) this.trigger('stale-sweep');
  };

  proto.getPrintingSnapshot = function () {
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
  };

  /** 重试耗尽待人工恢复的单（观测面 + /print-dispatch 恢复的前置查询） */
  proto.listGivenUp = function () {
    return [...this.givenUp.entries()].map(([recordId, task]) => ({
      recordId,
      applicationNo: task.applicationNo,
      fileName: task.fileName,
      retries: task.dispatchRetries,
      error: task.dispatchError || '',
    }));
  };
}

module.exports = { installSettle };
