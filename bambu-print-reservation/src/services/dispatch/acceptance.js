/**
 * dispatcher 视觉验收+闸运维域（D 线拆分第二步，2026-12-05）：
 * 从 dispatcher.js :2287-3570 整域迁出的 29 个类方法——取件回执（acknowledgeReceipt/
 * 取件码/放弃池）、视觉判定链（resolveVisual/_snapWithLight/_snapBestView/_recheckWithLift/
 * 基准亮度缓存）、闸生命周期（holdQueue/releaseHold/_acceptanceOnDispatch/滞留升级与存储
 * 熔断巡检）、人工直发（manualDispatch）。
 * installAcceptance 原型挂载（类方法拆分首例，v164 pure.js 纯函数拆分的姊妹步）：
 * 方法体与原 dispatcher.js 逐字对齐——仅三类迁移必需改动：类签名改 proto 赋值式、
 * 方法尾 } 改 };、内联 require 相对路径 +1 层（./visualEvidence 等 → ../）。this 语义
 * 不变（运行时指向 Dispatcher 实例），调用点零改动。
 *
 * 依赖注入：storeSafe/notifyUserDm/isUnslicedFile/PICKUP_CODE_TTL_MS 是 dispatcher.js
 * 的模块级函数/常量（require 不可达），由 installAcceptance 第二参数 helpers 传入——
 * 方法体内引用照旧，单一实现不复制。
 */
const fs = require('fs');
const path = require('path');
const config = require('../../config');
const bitableApi = require('../../feishu/bitable');
const printerManager = require('../../printer/manager');
const reservationService = require('../reservation');
const reservationStore = require('../reservationStore');
const plaza = require('../plaza');
const { buildLocalTask, isLocalTask, isMirrorTask, brandForFileWithMeta } = require('./pure');

function installAcceptance(proto, helpers = {}) {
  const { storeSafe, notifyUserDm, isUnslicedFile, PICKUP_CODE_TTL_MS } = helpers;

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
   * 30 分钟未判定 sweepVisualPending 重拍重判；v170 起 TTL 自动放行退役——判不了的走灰区升级 DM，无静默放行。
   */
  proto.acknowledgeReceipt = async function (recordId, opts = {}) {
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
      this._gateClear(printerId); // v165：六闸原子摘（等价 v131b/v145/C5 三代防线合集）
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
      camFailCount: 0, // v170：曝光/相机异常轮次（复查链累积，≥3 升级 DM reviewer）
      baseSnap: (this._lastBaseSnaps && this._lastBaseSnaps.get(printerId)) || null,
      confirmSnap: null,
    };
    let snap = null;
    try {
      snap = await this._snapWithLight(printerId, printerName, `confirm-${recordId}`);
    } catch (err) { snap = { ok: false, error: err.message }; }
    const ve = require('../visualEvidence');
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
          let pixelFallback = false; // v171a：像素 fallback 来源标记（判定链抛错/灰区回退——不进基准候选）
          if (!verdict || verdict.empty === null) {
            pixelFallback = true;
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
            // v171a L1.3 + v171b L2：判空不再直接 saveBaseline（单帧不当基准）。像素
            // fallback 判定（判定链抛错/灰区回退后的像素判空）可信度不够格当基准素材——
            // 摘闸放行语义照旧，但一律不重采；差分判定过 L1 统一守卫后登记候选基准，
            // 10 分钟复核器现拍再判、绿才 commit——基准随昼夜光照自动更新（不再人肉 force 重采）
            if (pixelFallback) {
              console.warn(`[分发] 确认判空来自像素 fallback（${verdict.diffPct}%）——摘闸放行照旧，不作基准候选（可信度不足）`);
            } else {
              const guard = await this._guardBaselineCapture(printerName, verdictSnapPath, verdict, { printerId })
                .catch((err) => ({ ok: false, reason: `守卫链异常（${err.message}）` }));
              if (guard.ok) {
                // v158b P1-3 沿用：候选=判定同源帧（复审成功=复审帧；否则首拍帧）
                this._setBaselineCandidate(printerId, printerName, verdictSnapPath);
              } else {
                console.warn(`[分发] 判空帧未过基准守卫（${guard.reason}）——不入候选，基准保持`);
              }
            }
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
      // v170 曝光/相机异常计数：确认时拍照失败（黑帧/过曝/灯控异常）——进视觉待核后由
      // 复查链的 camFailCount 升级链跟踪（连续 ≥3 轮 DM reviewer），不在这里单独发
      pending.camFailCount = 1;
      console.warn(`[分发] 确认拍照失败：${snap.error}——闸保持转视觉待核（fail-closed）`);
    }
    // 待核兜底（有件/灰区/拍照失败/无基准照）：闸保持，reviewer 审批台裁决
    if (pending.occupied) {
      // 「确认了但没取」第一现场（H2D 11-22 实案）：即时 DM 申请人
      storeSafe(() => require('../reservation').notifyApplicantDm(recordId,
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
  };



  /** 空板基准照存在性（自动判定前置条件） */
  proto._hasBaseline = function (printerName) {
    try { return require('../visualEvidence').hasBaseline(printerName); } catch { return false; }
  };

  // v167 死链清理：v128「与门」（_autoGateOpen/_maybeOpenGate）退役——releaseGate 全仓零写入点
  // （v134/v138 两代核查+v167 三代 grep 实锤），_autoGateOpen 恒假、_maybeOpenGate 零调用方。
  // 取件闸放行职责由 sweepVisualPending / sweepExternalVisualWatch / resolveVisual /
  // acknowledgeReceipt 承载（v134「程序自主放行」口径）。releaseGate Map 同批删除。

  /**
   * 视觉判定（v126 双开关的第二道开关）：reviewer 看两图对比后裁决。
   *   taken   = 板已空 → 真摘闸+队列继续
   *   onboard = 件还在 → 飞书私信提醒申请人+闸保持（30 分钟可再核）
   */
  proto.resolveVisual = async function (recordId, verdict, judgedBy) {
    const pending = this.visualPending.get(recordId);
    if (!pending) throw new Error(`无待视觉核对的取件记录: ${recordId}`);
    this.visualPending.delete(recordId);
    if (verdict === 'taken') {
      this._gateClear(pending.printerId); // v165：六闸原子摘（v130/v131b/v145/C5 四代防线合集）
      this.trigger('receipt-ack');
      console.log(`[分发] 视觉判定已取：${recordId}（判定人 ${judgedBy || '?'}）——闸清，队列继续`);
      storeSafe(() => reservationStore.appendHistory(recordId,
        `视觉核对判定已取走（判定人：${judgedBy || '?'}）——队列放行`, { type: 'visual-verdict' }), 'visual-history');
      return { verdict, released: true };
    }
    // onboard：闸保持 + DM 申请人（「取件后若还是未取发私信提醒」曼波令原文）
    console.warn(`[分发] 视觉判定未取：${recordId}——飞书私信提醒申请人，闸保持`);
    // v130 对冲（核查工位抓出）：确认时已先落「取件回执」轨迹——onboard 判定必须
    // 追加对冲条目，防单据轨迹读起来像「已确认取走」
    storeSafe(() => reservationStore.appendHistory(recordId,
      `视觉核对判定**未取走**（判定人：${judgedBy || '?'}）——取件回执暂缓生效，闸保持`, { type: 'visual-verdict' }), 'visual-history');
    pending.remindedAt = Date.now();
    this.visualPending.set(recordId, pending);
    storeSafe(() => require('../reservation').notifyApplicantDm(recordId,
      `📦 取件提醒：${pending.printerName} 上的打印件（${recordId}）经视觉核对**还在板上未取走**——请尽快取件，否则后续打印可能撞板。取走后请在预约页重新点确认。`), 'visual-onboard');
    return { verdict: 'onboard', held: true };
  };

  /**
   * 视觉待核态复查轮询（v126 诞生 / v130 两段化重建 / v133 多特征差分 / v134 程序自主放行主力化 /
   * v158b 拆键 / v162 状态量）——对 visualPending 每条待核记录定时重拍 + 与空板基准多特征差分：
   *   板空 → _gateClear 自动摘闸放行 + 基准照自校准（不打扰任何人）；
   *   cautious（判空但像素大变）→ 连续 2 轮判空即摘闸（门位/光照=场景合法变化），单轮保留待核；
   *   有件 → DM 申请人提醒（remindCount 累计，1h 节流；确认人另有警告通道）；
   *   灰区 / 无基准 / 拍照失败 → 保持待核（fail-closed：摄像头坏不堵死队列，也不冒险放行）。
   * 节奏：确认后 2 分钟首拍；重判间隔 30 分钟（lastRecheckAt）与 DM 节流 1h（lastRemindAt）两键独立
   * （v158b：DM 已节流不拖慢重判）。样本落盘见 _logVisualSample。
   * 历史：v128「与门 releaseGate」（visualClear AND manualRelease）从未接线——v138 退役、v167 死链清除；
   * external 闸的同类轮询在 _acceptanceOnDispatch 链（v138 全量接管）。
   */

  /** 视觉样本落盘（机型板面识别训练数据，JSONL per printer） */
  proto._logVisualSample = function (printerName, model, verdict) {
    try {
      const dir = process.env.VISUAL_SAMPLES_DIR || path.join(process.env.PRINTER_SNAPSHOTS_DIR || 'C:/home/qianli/bambu-data/snapshots', '_samples');
      fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(path.join(dir, `${printerName}.jsonl`), JSON.stringify({
        ts: new Date().toISOString(), model: model || null,
        diffPct: verdict.diffPct, brightnessShift: verdict.brightnessShift,
        label: verdict.empty === true ? 'empty' : verdict.empty === false ? 'occupied' : 'uncertain',
      }) + '\n');
    } catch { /* 样本积累失败不阻塞主流程 */ }
  };

  /**
   * 视觉待核巡检（v126）：30 分钟未判定 → 再 DM 申请人一次（最多 3 次，之后人工介入）。
   * 与 sweepStorageHold 同节奏（10 分钟周期）。
   */
  proto.sweepVisualPending = function (now = Date.now()) {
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
          if (!r.ok) {
            // v170 曝光/相机异常升级（曼波令「曝光、板子姿态等问题都继续迭代解决」）：
            // 黑帧/过曝/拍照失败原实现静默 return——闸干等到下一轮再试，若灯控/相机持续
            // 异常就是静默死等（evt_101 同族）。接入灰区升级链：连续 ≥GRAY_ESCALATE 轮
            // DM reviewer（12h 节流）——拍照链断了必须有人被叫醒。
            p.camFailCount = (p.camFailCount || 0) + 1;
            const CAM_ESCALATE = Number(process.env.VISUAL_GRAY_ESCALATE || 3);
            const CAM_DM_MS = Number(process.env.VISUAL_GRAY_DM_MS || 12 * 60 * 60 * 1000);
            console.warn(`[分发] 视觉重拍失败（第 ${p.camFailCount} 轮）: ${r.error}`);
            if (p.camFailCount >= CAM_ESCALATE && (!p.lastCamDmAt || Date.now() - p.lastCamDmAt > CAM_DM_MS)) {
              p.lastCamDmAt = Date.now();
              try {
                const authStore = require('../authStore');
                const reviewerIds = (authStore.listUsers() || [])
                  .filter((u) => (u.role === 'reviewer' || u.role === 'admin') && u.feishuOpenId)
                  .map((u) => u.feishuOpenId);
                for (const rid of reviewerIds.slice(0, 3)) {
                  notifyUserDm(rid, `⚠️ 视觉通道异常：${p.printerName} 取件闸单 ${recordId} 连续 ${p.camFailCount} 轮拍照失败（${String(r.error).slice(0, 60)}）——黑帧/过曝/灯控异常，闸保持等恢复。请现场查灯/相机，或在审批台人工裁决。`);
                }
              } catch { /* reviewer 列表不可用不阻塞 */ }
            }
            return;
          }
          p.camFailCount = 0; // 成功轮清零——偶发一帧失败不累积
          // v170p 门态护栏（两例实案：X1C 门关玻璃反光+贴纸判「有件」闸 007；H2D 门开
          // 背景透入判「有件」闸 003——都是人工清闸救出）：doorOpen 探针（home_flag/stat
          // bit23，client.js）非 null 且为开 → 门被物理打开，画面里除了板面还有舱外景物/
          // 玻璃反光，差分特征全部不可信——跳过本轮判定（不清计数、不升级、不 DM），
          // 等门关上后下轮重判。null（无传感器/P1/A1）不参与判定零影响。
          const fleetNow = printerManager.getApiStates().find((x) => String(x.id) === String(p.printerId));
          if (fleetNow && fleetNow.doorOpen === true) {
            console.warn(`[分发] 门态护栏：${p.printerName} 舱门开着（${recordId}）——画面含舱外景物差分不可信，跳过本轮重判等门关`);
            return;
          }
          const ve = require('../visualEvidence');
          let verdict = null;
          let pixelVerdict = false; // v171a：像素判定来源标记（V2 主判据灰区/异常退回像素——不进基准候选）
          // v170：软复审判定优先（闪铸 lowBed 放宽窗明确结论随帧透出）——有则不重跑
          // 全窗判定（全窗对露底边帧大概率又 lowBed/灰区），直接消费放宽窗结论
          if (r.softVerdict && r.softVerdict.empty != null) {
            verdict = r.softVerdict;
            console.log(`[分发] 视觉复查采信软复审判定：${recordId}（${verdict.note}）`);
          }
          if (!verdict) {
            try { verdict = await ve.compareWithBaseline(p.printerName, r.path); pixelVerdict = true; } catch (err) { console.warn('[分发] 视觉重判失败:', err.message); return; }
          }
          // v134：R 系闸重判接多特征差分（compareWithBaseline 只看像素 diff——板位漂移
          // 会误判有件把自动放行锁死；analyzeBedPlate 差分才是主判据，像素仅旁证）
          // v170：软复审已采纳时跳过全窗重判——同一张露底边帧全窗判定大概率又 lowBed/
          // 灰区，重跑会把放宽窗明确结论洗掉（软复审判定本身已是多特征差分）
          if (!r.softVerdict && p.printerName && ve.hasBaseline(p.printerName)) {
            try {
              const v2 = await ve.analyzeBedPlate(p.printerName, r.path);
              if (v2.empty !== null) {
                verdict = { ...v2, diffPct: (v2.features && v2.features.pixelDiff) ?? verdict.diffPct };
                pixelVerdict = false; // v171a：V2 明确结论顶掉像素判定——候选资格恢复
              }
            } catch { /* 差分失败退回像素判定 */ }
          }
          if (verdict.empty === true && verdict.cautious) {
            // v170d：床动机构图剧变先试自动回中（A1mini 床板被推离中位实案——回中后
            // 下轮复查重判，能摘闸就不兜圈；30min 一次防循环）
            this._bedRecenterIfEligible(p.printerId, p.printerName,
              verdict.features && verdict.features.pixelDiff).catch(() => {});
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
              this._gateClear(p.printerId); // v165：六闸原子摘
              this.trigger('receipt-ack');
              // v158b P2-1：cautious 帧不做基准自校准——cautious 入选条件=像素大变
              // （板位漂移/门位/光照噪声帧），拿噪声帧当基准=错误基态被永久锚定，后续
              // 「带小件板」连环判空误放行。摘闸放行是 v155h 裁决接受的风险，校准等
              // 下一轮正常板空确认（saveBaseline 自然吸收）
              console.log(`[分发] ✅ 视觉重判 cautious 二连判空：${recordId}（${verdict.diffPct}%，连续 ${p.cautiousStreak} 轮）——场景合法变化，摘闸（基准不自校准，等下轮正常确认）`);
              plaza.append({ event: '视觉取件确认', title: `${p.printerName} 连续二轮判空（像素漂移=场景变化）——滞留单自动放行` });
              storeSafe(() => reservationStore.appendHistory(recordId,
                `视觉复查连续二轮判空（像素 ${verdict.diffPct}%，场景合法变化）——取件闸自动放行`, { type: 'visual-round', data: { round: p.cautiousStreak, verdict: 'empty' } }), 'visual-cautious-history');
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
            // 板空：自动摘闸放行（v171b：基准自校准改候选复核制——不再单帧直采）
            this._gateClear(p.printerId); // v165：六闸原子摘（原路径漏轮询态清——迁移即修漏）
            this.trigger('receipt-ack');
            // v171a L1.3 + v171b L2：像素来源判定不进基准候选（像素判空摘闸语义保持，
            // 但 fallback 判定可信度不够格当基准素材）；差分判定过 L1 统一守卫后登记
            // 候选，10 分钟复核器现拍再判、绿才 commit——基准随昼夜光照自动更新
            if (pixelVerdict) {
              console.warn(`[分发] 复查判空来自像素判定（V2 灰区/异常退回，${verdict.diffPct}%）——摘闸放行照旧，不作基准候选（可信度不足）`);
            } else {
              const guard = await this._guardBaselineCapture(p.printerName, r.path, verdict, { printerId: p.printerId })
                .catch((err) => ({ ok: false, reason: `守卫链异常（${err.message}）` }));
              if (guard.ok) {
                this._setBaselineCandidate(p.printerId, p.printerName, r.path);
              } else {
                console.warn(`[分发] 复查判空帧未过基准守卫（${guard.reason}）——不入候选，基准保持`);
              }
            }
            console.log(`[分发] ✅ 视觉重判板空：${recordId}（${verdict.diffPct}%）——自动摘闸放行，候选基准已登记（复核通过后自动更新）`);
            plaza.append({ event: '视觉取件确认', title: `${p.printerName} 板面已确认取走——滞留单自动放行` });
            storeSafe(() => reservationStore.appendHistory(recordId,
              `视觉复查判定板面已清（${verdict.diffPct}%）——取件闸自动放行，队列继续`, { type: 'visual-round', data: { verdict: 'empty' } }), 'visual-recheck-history'); // v149：plaza off 时单据留痕
          } else if (verdict.empty === false) {
            console.warn(`[分发] 视觉重判仍有件：${recordId}（${verdict.diffPct}%）${dmCapped ? '（DM 已达上限，继续重判盯梢）' : `——DM 提醒申请人（第 ${p.remindCount} 次）`}`);
            // v158b P2-4：自动重判「有件」补对冲轨迹——确认按钮/v158 快捷指令都是先落回执
            // 再判定，单据轨迹停在「已确认取件」而闸实际保持，审计面读起来像已取走；
            // 对齐 resolveVisual 人工裁决路径的 v130 对冲口径
            storeSafe(() => reservationStore.appendHistory(recordId,
              `视觉复查判定**未取走**（像素 ${verdict.diffPct}%）——取件回执暂缓生效，闸保持待复核`, { type: 'visual-round', data: { verdict: 'occupied' } }), 'visual-recheck-history');
            if (!dmCapped) {
              storeSafe(() => require('../reservation').notifyApplicantDm(recordId,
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
            // v161a 灰区升级链（C5P 实案 evt_101：灰区转人工后人工链无人接 → 静默死等
            // 24h TTL，卢的 007 白等 2h——「一定不要人工」= 人工链断了必须有人被叫醒）。
            // 灰区轮次计数（p.grayStreak 复用 cautiousStreak 同款 pending 态），≥3 轮
            // DM reviewer（12h 节流）——判定器修不了的兜底防线，正常被 V1 光照降级吸收。
            // v170d：床动机构图剧变先试自动回中（同 cautious 分支）
            this._bedRecenterIfEligible(p.printerId, p.printerName,
              verdict.features && verdict.features.pixelDiff).catch(() => {});
            p.grayCount = (p.grayCount || 0) + 1;
            const GRAY_ESCALATE = Number(process.env.VISUAL_GRAY_ESCALATE || 3);
            const GRAY_DM_MS = Number(process.env.VISUAL_GRAY_DM_MS || 12 * 60 * 60 * 1000);
            if (p.grayCount >= GRAY_ESCALATE && (!p.lastGrayDmAt || Date.now() - p.lastGrayDmAt > GRAY_DM_MS)) {
              p.lastGrayDmAt = Date.now();
              storeSafe(() => reservationStore.appendHistory(recordId,
                `👁 视觉复查连续 ${p.grayCount} 轮灰区（判定器无法自动裁决）——已通知管理员人工复核（闸保持，不会静默放行）`, { type: 'visual-round', data: { verdict: 'gray-escalate' } }), 'visual-gray-escalate');
              try {
                // v161a：reviewer/admin 名单（authStore.listUsers 过滤角色，飞书 openid 才能私信）
                const authStore = require('../authStore');
                const reviewerIds = (authStore.listUsers() || [])
                  .filter((u) => (u.role === 'reviewer' || u.role === 'admin') && u.feishuOpenId)
                  .map((u) => u.feishuOpenId);
                for (const rid of reviewerIds.slice(0, 3)) {
                  notifyUserDm(rid, `⚠️ 视觉判定升级：${p.printerName} 的取件闸单 ${recordId} 已连续 ${p.grayCount} 轮灰区（判定器无法自动裁决）——请到观察台看一眼 ${p.printerName} 实拍画面后在审批台人工裁决（已取走/未取走）。闸将保持到有人裁决或视觉确认板空，无超时自动放行。`);
                }
              } catch { /* reviewer 列表不可用不阻塞 */ }
              console.warn(`[分发] 视觉重判灰区升级：${recordId} 连续 ${p.grayCount} 轮——已 DM reviewer`);
            }
            console.warn(`[分发] 视觉重判灰区：${recordId}（${verdict.note}）——保持人工判定（第 ${p.grayCount} 轮）`);
          }
        }).catch((err) => console.error('[分发] 视觉重判异常:', err.message));
      }
    }
  };

  /** 运维置闸（2026-10-28 曼波「板上有件先停机」）：人工把某机按入「等待取件」态——
   *  板上有未取件/需清板时防队列下一件顶上。与 completeTask 自动置闸同通道。
   *  v88 审查修复（P2）：printerId 统一 Number——JSON body 传字符串键会让
   *  matchPrinter 的 receiptHold.has(数值 id) 查不到，人工置闸对匹配层不可见。 */
  proto.holdQueue = function (printerId, recordId) {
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
    // 人工置闸不记计时（运维主动意图不被滞留升级清掉，见 sweepReceiptHoldTtl）
    this.receiptHoldAt.delete(pid);
    this.persistState();
    console.log(`[分发] 人工置闸：printer=${pid}（${this.receiptHold.get(pid)}）——队列对该机暂停`);
    return { held: true, printerId: pid, recordId: this.receiptHold.get(pid) };
  };

  /**
   * v145（审查 P2）：摘闸时同步清该单取件码——闸已被验收/确认等非取件码通道
   * 放行后，迟到回码不再消费（否则会对已开打新任务的机器发 cleanPrintError 清屏指令）
   */
  proto._clearPickupCodesFor = function (recordId) {
    for (const [c, v] of this.pickupCodes) {
      if (v.recordId === recordId) this.pickupCodes.delete(c);
    }
  };

  /** 清闸（运维口）：取件完成/清板完毕后放行该机队列 */
  proto.releaseHold = function (printerId) {
    const pid = Number(printerId);
    const rid = this.receiptHold.get(pid);
    if (!rid) return { held: false };
    this._gateClear(pid); // v165：六闸原子摘（v145 双删/v130/v131b/C5 合集）
    // v151（曼波问「为什么还能看到上一单待取件回执」）：视觉验收/确认/滞留升级闸摘时若单据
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
  };

  /**
   * external 闸视觉放行（v132 包 A，2026-11-23 实案：H2D/X1C 机端直打件收尾置 external- 闸，
   * 但闸无对应预约单——页面「确认取件」要单据终态走不通，队列卡死等人工 SSH 清闸）。
   * 流程：拍当前板面 → 多特征拟合判定（analyzeBedPlate）→
   *   板空 → releaseHold 放行 + plaza 播报（无单据，不落回执轨迹）；
   *   有件 → 闸保持 + 返回判定详情（提示先取件）；
   *   灰区/拍照失败 → 闸保持转人工（fail-closed）。
   */
  proto.releaseExternalVisual = async function (printerId, judgedBy) {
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
      // v170：软复审判定优先（同复查链——放宽窗明确结论随帧透出，全窗重跑会洗掉）
      if (snap.softVerdict && snap.softVerdict.empty != null) {
        verdict = snap.softVerdict;
        console.log(`[分发] external 闸采信软复审判定：${printerName}（${verdict.note}）`);
      } else {
        verdict = await require('../visualEvidence').analyzeBedPlate(printerName, snap.path);
        if (verdict && verdict.lowBed) {
          // v137：低位板 Z 抬升复审
          const re = await this._recheckWithLift(printerName, pid, 'release');
          if (re.verdict) verdict = re.verdict;
        }
      }
    } catch (err) {
      console.warn(`[分发] external 闸视觉判定异常：${err.message}——闸保持转人工`);
      return { held: true, printerId: pid, recordId: rid, judged: false, error: `判定异常：${err.message}——闸保持转人工` };
    }
    if (verdict.empty === true && verdict.cautious) {
      // v170 护栏②落点：软复审判空强制 cautious（视野不全绝不当干净判空直摘）——
      // external 链无「二连确认」轮次结构，cautious 判空一律闸保持转人工（fail-closed）
      console.log(`[分发] external 闸软复审判空带 cautious（视野不全）：${printerName}（${verdict.note}）——闸保持转人工`);
      return { held: true, printerId: pid, recordId: rid, judged: true, verdict, snapshot: snap.path, error: '板面判空但视野不全（低位板软复审）——请人工到现场确认后走运维清闸' };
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
  };

  /**
   * 取件闸自动视觉轮询（v133 external / v138 全量，曼波令「程序自动识别并通知放行」）：
   * 每 5 分钟对**所有**取件闸（external- 机端直打闸 + R 系单据闸）自动拍板面差分判定——
   *   连续 2 次板空（间隔 5 分钟，防单帧噪声）→ 自动 releaseHold 放行 + plaza 播报；
   *   判有件 → streak 清零 + 提醒取件（R 系闸 DM 申请人+警告确认人，2 小时节流）；
   *   灰区/拍照失败 → streak 保持（不放行不提醒，下轮再试）。
   * v138（P1S 006 实测缺口）：此前只盯 external- 闸——件被取走但没人点确认的 R 系闸
   * 无任何程序通道。现全量接管（人工📸按钮/取件码回码/确认按钮
   * 仍是先到先得的并行通道，互不冲突）。
   */
  /** v148：查该机当前闸对应的上一单记录（R 系闸可查；external-/manual- 闸无单据返 null） */
  proto._acceptancePrevRecord = function (printerId) {
    const rid = this.receiptHold.get(Number(printerId));
    if (!rid || String(rid).startsWith('external-') || String(rid).startsWith('manual-')) return null;
    try { return reservationStore.get(rid) || null; } catch { return null; }
  };

  /**
   * v146 发单触发验收（曼波裁决「下一个人发单时才触发——机器不知道我什么时候取件」）：
   * 新单被闸挡住排队时触发一次视觉验收——
   *   板空 → releaseHold 放行 + plaza（该单随即开打）；
   *   有件 → 闸保持 + DM 申请人/警告确认人（节流）；
   *   灰区/低位板不可判 → 闸保持（梯度抬 Z 复审先行），下个发单再试。
   * 按 recordId 去重（同单多轮匹配只触发一次）；打印工作态跳过（v140 状态门）。
   * 主动轮询已退役——验收的持续兜底：确认按钮/取件码（v170 起 TTL 放行退役）。
   */
  proto._acceptanceOnDispatch = async function (printerId, recordId) {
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
      if (workStates.includes(String(fleetState.status || ''))) {
        // v170m（007 实案死锁修复）：lastAcceptFor 写入先于本状态门——发单时机器在打，
        // 验收被跳过但去重键已占位；机空闲后每轮触发都被 :578 去重弹回=验收永久死锁
        //（取件闸+无确认+TTL 已退役=永不解）。跳过即清键，机空闲后下一轮可重新验收。
        // （v160f 修过 cautious 分支的同族，状态门路径漏网）
        st.lastAcceptFor = null;
        st.running = false;
        this._externalWatchState.set(pid, st);
        return;
      }
      if (!String(this.receiptHold.get(pid) || '').startsWith('external-')) {
        // R 系闸：单据闸的取件验收仅在有有效空板基准时做（差分可靠），否则交人工
        // v163 轮3（A 线 P1-1）：无基准 return 前落真实轨迹——此前轨迹 1 承诺「摄像头
        // 确认中无需人工」然后验收空转，用户干等超时放行（空承诺实锤）。真实出口说清。
        // v170：TTL 放行已退役——无基准时采集空板基准是唯一自动出口，出口文案同步。
        if (!require('../visualEvidence').hasBaseline(printerName)) {
          try {
            if (reservationStore.get(recordId)) {
              // v170o（体检 P1-3）：v170m 清键后本路径每轮 queue-sweep（60s）重入——
              // 无节流的「未配置视觉基准」轨迹一晚 ≈480 条把 HISTORY_CAP=200 顶穿
              //（v163 C7 同族）。末条已是本文案则跳过 append（清键语义不变）。
              const rec0 = reservationStore.get(recordId);
              const lastNote0 = Array.isArray(rec0 && rec0.history) && rec0.history.length ? String(rec0.history[rec0.history.length - 1].note || '') : '';
              if (!lastNote0.includes('未配置视觉基准')) {
                storeSafe(() => reservationStore.appendHistory(recordId,
                  `⏸ ${printerName} 未配置视觉基准，自动验收暂不可用——上一单申请人点「确认取件」可立即放行；如急请联系管理员采集空板基准（系统一切以视觉确认为准，无超时自动放行）`), 'no-baseline-hold');
              }
            }
          } catch { /* external 单跳过 */ }
          console.warn(`[视觉验收] ${printerName} 无空板基准——R 系闸验收跳过（交人工/采集基准）`);
          // v170m：同状态门死锁——无基准跳过也清去重键/running，基准采集后下一轮可自动续
          st.lastAcceptFor = null;
          st.running = false;
          this._externalWatchState.set(pid, st);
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
              `👁 视觉模块工作中：摄像头正在确认 ${printerName} 板面是否清空（放行排队任务）——确认通过后自动开打，无需人工`, { type: 'visual-start' }), 'visual-working');
          }
        }
      } catch { /* 单不在本地 store（external/镜像）——跳过轨迹，验收照常 */ }
      let snap = null;
      try {
        snap = await this._snapBestView(pid, printerName, 'accept'); // v156：验收取图走最完全值协议（lowBed 抬 Z）——此前只接了基准端点，验收/复查漏配（曼波「拍不全板子自动升板没工作」实案）
      } catch (err) { snap = { ok: false, error: err.message }; }
      if (!snap.ok) {
        // v170 曝光/相机异常升级（与复查链同款）：发单验收链拍照失败原只 warn——
        // 黑帧/过曝/灯控持续异常时闸静默死等（evt_101 同族）。连续 ≥GRAY_ESCALATE 轮
        // DM reviewer（12h 节流）——TTL 放行已退役，升级叫人是唯一兜底。
        st.camFailCount = (st.camFailCount || 0) + 1;
        const CAM_ESCALATE = Number(process.env.VISUAL_GRAY_ESCALATE || 3);
        const CAM_DM_MS = Number(process.env.VISUAL_GRAY_DM_MS || 12 * 60 * 60 * 1000);
        console.warn(`[视觉验收] ${printerName} 拍照失败（第 ${st.camFailCount} 轮）：${snap.error}`);
        if (st.camFailCount >= CAM_ESCALATE && (!st.lastCamDmAt || Date.now() - st.lastCamDmAt > CAM_DM_MS)) {
          st.lastCamDmAt = Date.now();
          try {
            const authStore = require('../authStore');
            const reviewerIds = (authStore.listUsers() || [])
              .filter((u) => (u.role === 'reviewer' || u.role === 'admin') && u.feishuOpenId)
              .map((u) => u.feishuOpenId);
            for (const rid of reviewerIds.slice(0, 3)) {
              notifyUserDm(rid, `⚠️ 视觉通道异常：${printerName} 发单验收连续 ${st.camFailCount} 轮拍照失败（${String(snap.error).slice(0, 60)}）——黑帧/过曝/灯控异常，排队单在等这块板。请现场查灯/相机，或在审批台人工裁决。`);
            }
          } catch { /* reviewer 列表不可用不阻塞 */ }
        }
        return;
      }
      st.camFailCount = 0; // 成功轮清零
      // v170p 门态护栏（发单验收链同款）：门开着=画面含舱外景物，判「有件/空」都不可信
      // ——跳过本轮（不清 lastAcceptFor，下轮 queue-sweep 门关后自动续）
      const fleetOpen = printerManager.getApiStates().find((x) => String(x.id) === String(pid));
      if (fleetOpen && fleetOpen.doorOpen === true) {
        console.warn(`[视觉验收] ${printerName} 舱门开着（单 ${recordId}）——画面含舱外景物差分不可信，跳过本轮验收等门关`);
        st.lastAcceptFor = null; // 允许下轮重试（同状态门死锁修复口径）
        st.running = false;
        this._externalWatchState.set(pid, st);
        return;
      }
      const ve = require('../visualEvidence');
      let verdict = null;
      // v170：软复审判定优先（同复查链——放宽窗明确结论随帧透出，全窗重跑会洗掉）；
      // 采纳时跳过 lowBed 抬 Z 复审（软复审本就是无 Z 通道的替代出口）
      if (snap.softVerdict && snap.softVerdict.empty != null) {
        verdict = snap.softVerdict;
        console.log(`[视觉验收] 采信软复审判定：${printerName}（${verdict.note}）`);
      } else {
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
      }
      if (!verdict) { console.warn('[视觉验收] 判定失败——闸保持'); return; }
      // v160f（C5P/H2D 双机卡死实案）：判空+cautious（v160c blockWarn 扩面后常态出现）
      // 不再一脚踢进灰区分支等「下个发单」——lastAcceptFor 永久去重让它变成永久死锁
      // （同单不再触发 → 闸永久挂起）。修复=cautious 判空按「灰区第 0 轮」计数，
      // 走 grayStreak 多帧稳定确认链——连续 2 轮稳定即放行，不靠「下个发单」重触发。
      // C 线审查 R6（验收永久去重）就此根治：只有 empty===true 才计入 lastAcceptFor 去重
      // 之前已经被记录的，cautious 轮重置 lastAcceptFor 让下轮同单可再试。
      if (verdict.empty === true && verdict.cautious) {
        // v170d：床动机构图剧变先试自动回中（同复查链——A1mini 床板被推离实案）
        this._bedRecenterIfEligible(pid, printerName,
          verdict.features && verdict.features.pixelDiff).catch(() => {});
        st.lastAcceptFor = null; // v160f：cautious 判空不算「已验收」——允许同单重试
        st.grayStreak = (st.grayStreak || 0) + 1;
        const dEdgeC = verdict.features ? verdict.features.dEdge : null;
        // v160f.1：判据与模块判空语义对齐——occupiedHit 只测正向（件只加边缘），
        // 负向 edge 是光照软化（C5P 三轮 -3.1~-3.3 实案），不是「有件」信号。
        // 空=emptyOk 已过（dEdge ≤ empEdge 上界），只要不越 occupied 线即为稳定空侧。
        // v172a：本征帧无 dEdge（features 是 hotM/hotE20 块计数）——本征判空的
        // 稳定空侧判据=亮块与强梯度块双零（比差分 dEdge 更强的空侧证据，残痕帧
        // E15=0/E20=0/亮块=0 实锤）——否则 stableEmptyC 恒 false，二连永不收口
        // （R20261209-002 cautious 42 轮实案）。
        const intrinsicEmptyC = verdict.features && verdict.features.hotM != null
          && verdict.features.hotM === 0 && verdict.features.hotE20 === 0;
        const stableEmptyC = intrinsicEmptyC || (dEdgeC != null && dEdgeC < 5);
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
                  `👁 视觉模块工作中：${printerName} 板面初判为空，进行二连确认（第 ${st.grayStreak}/2 轮，约 1 分钟/轮）——通过后自动开打`, { type: 'visual-round', data: { round: st.grayStreak, verdict: 'cautious' } }), 'visual-working');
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
        st.camFailCount = 0; // v170：能出判定=相机通道正常，异常轮清零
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
        st.camFailCount = 0; // v170：能出判定=相机通道正常，异常轮清零
        const dEdge = verdict.features ? verdict.features.dEdge : null;
        const dBright = verdict.features ? verdict.features.dBright : null;
        const dDark = verdict.features ? verdict.features.dDark : null;
        // v161a（C5P 实案 evt_101）：stableEmpty 拆通道——原「三项全 |d|<3」把**全局光照
        // 抬升**与**板面异物**混为一谈：实案 dBright +4.84~+6.25（房灯）连卡 4 轮灰区，
        // 而 edge（结构信号）稳定 -2.62~-2.75、块级中位漂移 driftD 5.78~8.35 可证全局
        // 光照。修正三处：
        // ①dBright 超限时若块级漂移≥3（光照底噪大，全帧亮通道被同源抬高）则亮通道
        //   不计入失稳——判定权交给 edge 与 dDark（未动）。光照降级判空的 verdict 自带
        //   lightGrayDowngraded（V1 判定矩阵），同款豁免。
        // ②edge 判据改【空板侧单向】（v160f.1 口径对齐 cautious 链 stableEmptyC<5）：
        //   件的信号只往正向加边缘，负向 edge（光照软化，实案 -2.62~-2.75）不是有件
        //   证据——原 |dEdge|<2.5 把 -2.70 误拒（双踩：三项判据一个都没过但板真空）。
        //   上界 5 对齐 occupied 线（occEdge 4）留缓冲：越过 +4 才算有件信号。
        // ③dDark 同理单向（暗通道涨=可能深色件；负向=光照软化不拒）。
        const blockDiff = verdict.features ? verdict.features.blockDiff : null;
        const lightDriftEvidence = (verdict.lightGrayDowngraded === true)
          || (blockDiff && blockDiff.available && Math.max(Math.abs(blockDiff.driftB || 0), Math.abs(blockDiff.driftD || 0)) >= Number(process.env.VISUAL_LIGHT_DRIFT || 3));
        // v172a：本征灰区帧（note 含「本征灰区」）无 dEdge/dBright/dDark——稳定空侧判据
        // 同 cautious 链：亮块与强梯度块双零（残痕帧实锤）。本征灰区=E20 在空板线与
        // 有件线之间（1-2 块），允许 E20≤2（噪点级），亮块必须 0。
        const intrinsicGrayEmpty = verdict.features && verdict.features.hotM != null
          && verdict.features.hotM === 0 && verdict.features.hotE20 <= 2;
        const stableEmpty = intrinsicGrayEmpty || (dEdge != null && dEdge < 5 // 空板侧单向：负向=软化非有件，正向 <5 留 occEdge 缓冲
          && dDark < 3
          && (dBright < 3 || lightDriftEvidence)); // 亮通道超限须有全局漂移旁证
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
          // v161a 灰区升级链（同 sweep 链口径）：连判不达标（特征漂移超空板侧）持续
          // ≥GRAY_ESCALATE 轮 → DM reviewer（12h 节流）——发单验收链的灰区若一直
          // 「漂移超空板侧」也绝不静默（005 实案路径：每分钟验收全灰区 → 死等兜底）。
          // v170d：床动机构图剧变先试自动回中（同复查链）
          this._bedRecenterIfEligible(pid, printerName,
            verdict.features && verdict.features.pixelDiff).catch(() => {});
          st.grayCount = st.grayStreak >= 2 ? (st.grayCount || 0) + 1 : 0;
          const GRAY_ESCALATE = Number(process.env.VISUAL_GRAY_ESCALATE || 3);
          const GRAY_DM_MS = Number(process.env.VISUAL_GRAY_DM_MS || 12 * 60 * 60 * 1000);
          if (st.grayCount >= GRAY_ESCALATE && (!st.lastGrayDmAt || Date.now() - st.lastGrayDmAt > GRAY_DM_MS)) {
            st.lastGrayDmAt = Date.now();
            try {
              const authStore = require('../authStore');
              const reviewerIds = (authStore.listUsers() || [])
                .filter((u) => (u.role === 'reviewer' || u.role === 'admin') && u.feishuOpenId)
                .map((u) => u.feishuOpenId);
              for (const rid of reviewerIds.slice(0, 3)) {
                notifyUserDm(rid, `⚠️ 视觉判定升级：${printerName} 发单验收连续 ${st.grayCount} 轮灰区且特征漂移超空板侧（${recordId || '排队单'} 在等这块板）——请到观察台看一眼 ${printerName} 实拍画面后人工裁决（取件闸管理）。闸将保持到有人裁决或视觉确认板空，无超时自动放行。`);
              }
            } catch { /* reviewer 列表不可用不阻塞 */ }
            console.warn(`[视觉验收] ${printerName} 灰区升级：连续 ${st.grayCount} 轮不达标——已 DM reviewer`);
          }
          console.log(`[视觉验收] ${printerName} 灰区（${verdict.note}）——闸保持，下轮 queue-sweep 再验${st.grayStreak >= 2 && !stableEmpty ? '（特征漂移超空板侧，不放行）' : `（灰区第 ${st.grayStreak} 轮）`}`);
        }
      }
    } finally {
      st.running = false;
      this._externalWatchState.set(pid, st);
    }
  };

  // v148：sweepExternalVisualWatch 已随 v146 发单触发制退役删除（零调用死代码）——
  // 取件盯梢职责由 _acceptanceOnDispatch（发单触发）+ sweepVisualPending（确认复核）+ 滞留升级承载；
  // v170：TTL 自动放行退役——「无人发单+无待核」的板上有件场景由滞留升级叫人（曼波令一切以视觉为准）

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
  proto._snapWithLight = async function (printerId, printerName, tag) {
    const fleet = printerManager.getApiStates().find((p) => String(p.id) === String(printerId)) || {};
    const shoot = () => require('../cameraSnapshots').snapshot(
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
  };

  /**
   * v170 lowBed 软复审（曼波令「板子姿态问题继续迭代解决」）：lowBed 帧（板面 ROI 占比
   * 过小）在**无 Z 抬升通道**的机器（闪铸系/非合法态）上原路 fail-closed 转人工——但
   * 板面定位失败≠板面不可判：板子降到低位时通常还露着底边，放宽窗（std<40/亮度窗±110/
   * 无位置先验）重判一次能把「露出的板面+其上的大件」收进 ROI。护栏三重：
   *   ①只采信明确结论（empty===true/false），仍灰区维持 lowBed 原判转人工；
   *   ②放宽窗判空强制 cautious（视野不全绝不当干净判空直摘——走二连确认链）；
   *   ③判有件天然 fail-closed（闸保持），不产生新的放行风险。
   * 返回 { verdict }——verdict=null 表示软复审无结论（调用方按原 lowBed 流程走）。
   */
  proto._lowBedSoftRetry = async function (printerName, snapPath, origVerdict) {
    if (!origVerdict || !origVerdict.lowBed) return { verdict: null };
    try {
      const ve = require('../visualEvidence');
      const soft = await ve.analyzeBedPlate(printerName, snapPath, { wideBlock: true });
      if (!soft || soft.empty === null) return { verdict: null };
      if (soft.empty === true && !soft.cautious) {
        // 护栏②：放宽窗判空强制 cautious——不满足说明实现漂移，拒绝采信
        console.warn(`[视觉] ${printerName} 软复审判空但未带 cautious（实现漂移？）——拒绝采信，维持转人工`);
        return { verdict: null };
      }
      console.warn(`[视觉] ${printerName} lowBed 软复审（放宽窗）得出明确结论：${soft.note}`);
      return { verdict: soft };
    } catch (err) {
      console.warn(`[视觉] ${printerName} lowBed 软复审失败（维持原判）：${err.message}`);
      return { verdict: null };
    }
  };

  /**
   * v170d 床回中自动复审（曼波令「回中应该是自动视觉识别里头就要自己有」——A1mini
   * Y 轴滑动床被推到最前端时板面完全滑出相机视野（像素 diff 80% 实案 12-06），判定器
   * 再强也判不了「拍不到的板面」，闸干等人工推床。拓竹抬 Z 复审协议（v137/v153）的
   * **床动版**：识别「构图剧变型不可判」（pixelDiff 巨大）→ 远程 G28 home（A1mini
   * 空闲态 homing 完全安全=床回中+喷头归位）→ 下轮复查自然重拍重判，闭环零人工。
   * 触发护栏三重：
   *   ①仅床动式拓竹机（model 含 A1 且非 X1/P1——A1/A1 mini 是滑动床，P1/X1 是固定舱）
   *   ②仅 canJogMachine 合法态（IDLE/FINISH/FAILED，打印中绝不动轴）
   *   ③每机 30min 一次（_bedRecenterAt 防循环——回中不解决根因时不会无限 home）
   * pixelDiff 门槛 40%（板位漂移实测 ~23%（v133c），床位滑出是 80%——中间值不动床）。
   * fire-and-forget：失败只记日志，绝不阻塞判定链。
   * @returns {Promise<boolean>} 是否实际执行了回中（调用方仅日志消费）
   */
  proto._bedRecenterIfEligible = async function (printerId, printerName, pixelDiff) {
    try {
      const diff = Number(pixelDiff) || 0;
      if (diff < Number(process.env.VISUAL_BED_RECENTER_DIFF || 40)) return false;
      const st = printerManager.getApiStates().find((p) => String(p.id) === String(printerId)) || {};
      const model = String(st.model || '');
      const isBedMover = st.brand === 'bambu' && /a1/i.test(model) && !/(x1|p1)/i.test(model);
      if (!isBedMover) return false;
      if (!printerManager.canJogMachine(st.gcodeState)) return false;
      const now = Date.now();
      if (!this._bedRecenterAt) this._bedRecenterAt = new Map();
      const last = this._bedRecenterAt.get(String(printerId)) || 0;
      if (now - last < 30 * 60 * 1000) return false;
      this._bedRecenterAt.set(String(printerId), now);
      console.warn(`[视觉] ${printerName} 构图剧变（pixelDiff ${diff}%≥40，疑似床板被推离中位）——空闲态自动床回中（G28 home），下轮复查重判`);
      plaza.append({ event: '床回中', title: `${printerName} 视觉识别到床板疑似被推离中位（构图剧变 ${diff}%）——已自动床回中（G28），下轮复查重判` });
      await printerManager.homeOnPrinter(printerId);
      await new Promise((r) => setTimeout(r, 25000)); // homing 动作+报文稳定
      console.log(`[视觉] ${printerName} 床回中完成——下轮复查以新构图重判`);
      return true;
    } catch (err) {
      console.warn(`[视觉] ${printerName} 床回中失败（复查链继续原路）：${err.message}`);
      return false;
    }
  };

  /**
   * v170 姿态上下文（曼波令「板子姿态等问题继续迭代解决」）：闪铸系 lowBed 无 Z 抬升
   * 通道（G1 Z 移动 12-03 A5P/C5P 双机实测被吞，动机械不可行）——但 8899 M114 可查
   * 当前 Z 高度。Z 很低（<10mm）= 板位在底部，板面沉出视野是**姿态正常**而非异常，
   * note 带上 Z 证据让升级 DM 有上下文（「板位 Z=2mm 偏低，板面沉出视野属姿态正常」）；
   * Z 不低仍 lowBed = 真构图异常（相机偏移/板未落轨），上下文同样帮人定位问题。
   * 查询失败静默（8899 半死不阻塞判定链）。
   */
  proto._poseContext = async function (printerId, printerName) {
    let pose = '';
    try {
      const client = printerManager.clients[Number(printerId)];
      if (client && typeof client.queryPosition === 'function') {
        const pos = await client.queryPosition();
        if (pos && pos.ok && pos.z != null) {
          const zLow = pos.z < 10;
          pose = `（M114 Z=${(+pos.z).toFixed(1)}mm${zLow ? ' 偏低——板面沉出视野属姿态正常，件需升板才能完整判定' : '，板位不低仍不可见=构图异常，请查相机/板落轨'}）`;
        }
      }
    } catch { /* 8899 不可达不阻塞——姿态证据尽力而为 */ }
    if (pose) console.log(`[视觉] ${printerName} lowBed 姿态上下文：${pose}`);
    return pose;
  };

  /** v155b：抓拍平均亮度（0-255）——黑帧护栏判据 */
  proto._meanLuma = async function (filePath) {
    const Jimp = require('jimp');
    const img = await Jimp.read(filePath);
    let sum = 0, n = 0;
    img.scan(0, 0, img.bitmap.width, img.bitmap.height, function (x, y, idx) {
      sum += 0.299 * this.bitmap.data[idx] + 0.587 * this.bitmap.data[idx + 1] + 0.114 * this.bitmap.data[idx + 2];
      n++;
    });
    return n ? sum / n : null;
  };

  /** v155d：基准照亮度（mtime 缓存）——黑帧护栏的基准相对门限 */
  proto._baselineLumaCached = async function (printerName) {
    const ve = require('../visualEvidence');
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
  };

  /** v158b：该机是否有已知基准亮度（开灯失败场景的护栏判据——有基准才做相对暗帧检查） */
  proto._hasBaselineLuma = function (printerName) {
    try {
      const ve = require('../visualEvidence');
      return ve.hasBaseline(printerName);
    } catch { return false; }
  };

  /**
   * v171a 统一重采守卫：三处基准入库口（人工 empty-baseline 口 / 确认链判空摘闸 /
   * 复查轮判空摘闸→候选复核）同规把关——勘察结论「三口守卫不对称」收口：acceptance
   * 两口此前无暗帧/带件/门态/闸态防线，像素 fallback 判空甚至可能把带件板采成基准
   * （X1C 12-02 基准 6 天老化→复查链 5.78% 假件卡闸实案的土壤）。
   * 守卫集（自动路径全量生效；人工 force 口软判据跳过、绝对判据不跳）：
   *   ①帧 luma ≥ VISUAL_BASELINE_MINLUMA（默认 60）——暗帧绝对拒收（force 亦不可跳：
   *     暗基准把黑帧护栏门限拉到地板报废，v158b P2-5 在册教训）
   *   ②analyzeBedPlate 判 empty===true——带件板绝对拒收（force 亦不可跳：带件板
   *     luma 再高也不能进基准库）
   *   ③非 lightGrayDowngraded / ④非 cautious（单帧可信度不足）/ ⑤非 lowBed
   *     （盲区件看不见）——force 口可跳（现场人工兜底语义保留）
   *   ⑥门关（doorOpen 探针 v170p；null=无门传感器视为通过——闪铸机）——force 口可跳
   *   ⑦机无 receiptHold 闸（闸在挂=板面状态未清）——force 口可跳
   * @param preVerdict 调用方已有的同帧判定（避免重复差分）；null=守卫自查
   * @param opts.forced 人工强采口：软判据（③④⑤⑥⑦）跳过
   * @param opts.firstBaseline 首采（无基准）：灰区放行——V2 无基准只回强有件否决，
   *   首采灰区是预期态（empty-baseline 口既有防呆语义；与判定链「绝不无基准放行」
   *   互不影响——那是放行闸，这里是采集守卫）
   * @param opts.printerId 调用方已知机 id（门态/闸态精确查；缺省按机名查）
   * @returns {Promise<{ok:boolean, reason:string}>}
   */
  proto._guardBaselineCapture = async function (printerName, snapPath, preVerdict = null, opts = {}) {
    const forced = Boolean(opts && opts.forced);
    const firstBaseline = Boolean(opts && opts.firstBaseline);
    const reject = (reason) => ({ ok: false, reason });
    // ① 暗帧（绝对判据——force 不可跳）
    let luma = null;
    try { luma = await this._meanLuma(snapPath); } catch { luma = null; }
    const MIN_LUMA = Number(process.env.VISUAL_BASELINE_MINLUMA || 60);
    if (luma == null) {
      return reject('帧亮度不可测（读取失败/损坏）——无法核暗帧（force 亦不可跳）');
    }
    if (luma < MIN_LUMA) {
      return reject(`暗帧（亮度 ${luma.toFixed(0)}/255 < ${MIN_LUMA}——暗基准会报废黑帧护栏门限，force 亦不可跳）`);
    }
    // ② 带件强证据（绝对判据——force 不可跳，force 口也要跑一次判定拿这个信号）
    const ve = require('../visualEvidence');
    let verdict = preVerdict;
    if (!verdict) {
      try { verdict = await ve.analyzeBedPlate(printerName, snapPath); } catch { verdict = null; }
    }
    if (!verdict) {
      // 判定链异常：自动口 fail-closed 拒；force 口保留「现场确认板面干净强采」兜底
      if (forced) return { ok: true, reason: '判定链异常（force 口放行：软判据跳过语义）' };
      return reject('判定链异常（无法确认板空，fail-closed）');
    }
    if (verdict.empty === false) {
      return reject(`板面判定有件（${verdict.note || '-'}）——带件板 luma 再高也不能进基准库（force 亦不可跳）`);
    }
    if (forced) return { ok: true, reason: 'force 口放行（暗帧/带件已核，软判据跳过）' };
    // ③④⑤ 单帧质量判据（force 口可跳）。lowBed 对所有判定形态拒收（盲区件看不见）
    if (verdict.lowBed) {
      return reject('lowBed（板面占比过小，盲区件看不见）——部分视野基准拒收');
    }
    if (verdict.empty === true) {
      if (verdict.lightGrayDowngraded) return reject('光照型灰区降级判空帧（lightGrayDowngraded）——不作基准素材');
      if (verdict.cautious) return reject(`cautious 单帧可信度不足（${verdict.note || '-'}）——不作基准素材`);
    } else if (!firstBaseline) {
      // 灰区：首采放行（V2 无基准只回强有件否决，灰区是预期态）；有基准 fail-closed
      return reject(`灰区（${verdict.note || '无明确判定'}）——单帧可信度不足`);
    }
    // ⑥ 门态探针（null 视为通过——闪铸无门传感器）
    const states = printerManager.getApiStates();
    const fleet = (opts.printerId != null
      ? states.find((x) => String(x.id) === String(opts.printerId))
      : null) || (printerName ? states.find((x) => x.name === printerName) : null) || null;
    if (fleet && fleet.doorOpen === true) {
      return reject('舱门开着（画面含舱外景物/玻璃反光，差分特征不可信）');
    }
    // ⑦ 无取件闸（闸在挂=板面状态未清，基准采集等收尾后）
    const pid = opts.printerId != null ? Number(opts.printerId) : (fleet ? Number(fleet.id) : null);
    const held = pid != null ? this.receiptHold.get(pid) : null;
    if (held != null) {
      return reject(`取件闸在挂（${held}）——板面状态未清，等收尾后再采`);
    }
    return { ok: true, reason: '守卫全过（亮度/判空/单帧质量/门态/无闸）' };
  };

  /**
   * v171c（L3 预留扩展位）：基准入库统一口——旧基准档龄+saveBaseline 收口成独立方法，
   * 后续多域基准库（亮/中/暗分域参照族+机会性补采）扩域只改此处，三处调用方不动。
   * @returns {{saved:string, prevMtime:number|null}} 入库路径+旧基准 mtime（记账算档龄）
   */
  proto._commitBaseline = function (printerName, snapPath) {
    const ve = require('../visualEvidence');
    let prevMtime = null;
    try { prevMtime = fs.statSync(ve.baselinePath(printerName)).mtimeMs; } catch { prevMtime = null; }
    const saved = ve.saveBaseline(printerName, fs.readFileSync(snapPath));
    return { saved, prevMtime };
  };

  /**
   * v171b 候选基准登记（内存+statePayload 落盘）：判空摘闸分支不再直接 saveBaseline——
   * 判空帧先过 L1 统一守卫登记为候选，复核器（10min 节奏）现拍确认干净才 commit。
   * 单候选位（{printerId, printerName, path, capturedAt}）：新候选覆盖旧候选——
   * 候选是短窗态（复核窗 10 分钟），最后登记者优先，不带病滞留。
   */
  proto._setBaselineCandidate = function (printerId, printerName, snapPath) {
    this._baselineCandidate = {
      printerId: Number(printerId), printerName, path: snapPath, capturedAt: Date.now(),
    };
    this.persistState();
    console.log(`[分发] 候选基准登记：${printerName}（${snapPath}）——复核窗（10min）后现拍确认干净才入基准库（v171b 自动重采闭环）`);
  };

  /**
   * v155f 最完全值取图协议（曼波令「不可能是歪的，板子需要抬升/下降一下来取最完全值」）：
   * X1C/P1S 相机视角下板面只露底边（18%/25%）不是装机歪——是板位高度让板面沉出视野下缘。
   * 基准采集取「板面最完整帧」：首拍 → lowBed（板面 ROI 占比过小）→ 沿 _recheckWithLift
   * 同款协议抬 Z（40mm/步×2）每步重拍，取板面可见（非 lowBed）的帧，采完精确归位。
   * 基准与验收共用「lowBed→抬 Z」协议（v153 验收侧已有），保证两侧取图同态。
   */
  proto._snapBestView = async function (printerId, printerName, tag) {
    const ve = require('../visualEvidence');
    const snap = await this._snapWithLight(printerId, printerName, tag);
    if (!snap.ok) return snap;
    let verdict = null;
    try { verdict = await ve.analyzeBedPlate(printerName, snap.path); } catch { verdict = null; }
    if (!verdict || !verdict.lowBed) return snap;
    const printer = printerManager.getPrinterState(printerId)
      || printerManager.getApiStates().find((p) => String(p.id) === String(printerId)) || {};
    if (printer.brand !== 'bambu' || !printerManager.canJogMachine(printer.gcodeState)) {
      // v170 lowBed 软复审（曼波令「板子姿态问题继续迭代解决」）：闪铸系无 Z 通道——
      // 先放宽窗重判一次（板面露底边时可判大件），明确结论才采信；仍灰区维持原判。
      // 判定挂在 snap.softVerdict（不改 _snapBestView 返回形状——调用方按 snap.ok/.path
      // 消费，判定消费方在重跑 analyzeBedPlate 前优先采信 softVerdict）。
      const soft = await this._lowBedSoftRetry(printerName, snap.path, verdict);
      if (soft.verdict) {
        console.log(`[视觉] ${printerName} 软复审判定随帧透出（softVerdict）——消费方优先采信`);
        snap.softVerdict = soft.verdict;
        return snap;
      }
      // v170：闪铸系带 M114 姿态上下文（Z 低=板位正常偏低，Z 不低=构图异常）——
      // 升级 DM 与轨迹都有据可依，不再干巴巴「无法抬 Z 转人工」
      const poseTxt = printer.brand !== 'bambu' ? await this._poseContext(printerId, printerName) : '';
      console.warn(`[视觉] ${printerName} 板面不可见但 ${printer.brand !== 'bambu' ? `非拓竹系无法抬 Z ${poseTxt}` : `状态 ${printer.gcodeState} 不允许动机械`}——按原帧采（判定侧人工兜底）`);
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
  };

  /**
   * v139 灯常闭巡检（曼波令「所有机子灯常闭，人工开灯检测到后半小时也关闭」）：
   * 10 分钟节奏（挂 receiptTtlTimer）：拓竹机报文 lights.chamber > 0（开）且非视觉 busy
   * → 记录首次发现时刻；超 30 分钟 → 自动关灯+清记录。视觉开灯不记入（拍完即关）。
   * 与取件检查不打架：_visualLightBusy 保护 + 视觉关灯后 sweep 见 off 自动清记录。
   */
  proto.sweepChamberLights = function (now = Date.now()) {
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
  };

  /**
   * v171b 候选基准复核器（10min 节奏，挂 receiptTtlTimer）：
   * 判空摘闸分支（确认/复查）登记的候选帧不直接入库——复核窗（VISUAL_BASELINE_CANDIDATE_MS
   * 默认 10min）后机静止（canJogMachine 口径 IDLE/FINISH/FAILED——FINISH 后板已取走正是
   * 最常见的重采场景）+无闸+门关时现拍一帧重判，绿（过 L1 统一守卫）→ _commitBaseline
   * +plaza 记账「基准自动更新（旧基准 xx 天）」；红/灰/判定不可用 → 丢弃候选+plaza 留痕。
   * 带件板的误判空（守卫漏网最坏情形）10 分钟后大概率仍带件=复核红=误采兜底；真板空则
   * 吸收新光照态——基准随昼夜自动更新，不再人肉 force 重采（X1C 12-02 实案的根治闭环）。
   * 前置不满足（打印中/闸在挂/门开/离线/复核拍照失败）=暂态而非候选质量信号——候选
   * 保留下一轮再核（复核链自身故障不烧候选）。
   */
  proto.sweepBaselineCandidate = async function (now = Date.now()) {
    const cand = this._baselineCandidate;
    if (!cand || !cand.path) return;
    const WAIT_MS = Number(process.env.VISUAL_BASELINE_CANDIDATE_MS || 10 * 60 * 1000);
    if (!cand.capturedAt || now - cand.capturedAt < WAIT_MS) return; // 复核窗未到
    const fleet = printerManager.getApiStates().find((p) => String(p.id) === String(cand.printerId)) || null;
    const name = (fleet && fleet.name) || cand.printerName || `printer=${cand.printerId}`;
    if (!fleet) return; // 离线/状态真空——候选保留下轮再核
    // 三前置：机静止 + 无闸 + 门关（不满足=暂态，候选保留）
    if (!printerManager.canJogMachine(fleet.gcodeState)) {
      console.log(`[分发] 候选基准复核前置未满足：${name} 当前态 ${fleet.gcodeState || '-'} 非静止——候选保留下轮再核`);
      return;
    }
    if (this.receiptHold.get(Number(cand.printerId)) != null) {
      console.log(`[分发] 候选基准复核前置未满足：${name} 取件闸在挂（${this.receiptHold.get(Number(cand.printerId))}）——板面状态未清，候选保留`);
      return;
    }
    if (fleet.doorOpen === true) {
      console.log(`[分发] 候选基准复核前置未满足：${name} 舱门开着——候选保留下轮再核`);
      return;
    }
    const snap = await this._snapBestView(cand.printerId, name, 'baseline-candidate-recheck').catch(() => null);
    if (!snap || !snap.ok) {
      console.warn(`[分发] 候选基准复核拍照失败（${snap && snap.error}）——候选保留下轮再核（复核链故障不烧候选）`);
      return;
    }
    const ve = require('../visualEvidence');
    let verdict = null;
    try { verdict = await ve.analyzeBedPlate(name, snap.path); } catch { verdict = null; }
    const guard = await this._guardBaselineCapture(name, snap.path, verdict, { printerId: cand.printerId })
      .catch((err) => ({ ok: false, reason: `守卫链异常（${err.message}）` }));
    if (!guard.ok) {
      // 红/灰/判定不可用：候选帧的「空」未获复核帧背书——丢弃+留痕，基准保持
      this._baselineCandidate = null;
      this.persistState();
      console.warn(`[分发] 候选基准复核未过（${guard.reason}）——丢弃候选，基准保持`);
      plaza.append({ event: '基准复核', title: `${name} 候选基准复核未过（${guard.reason}）——已丢弃，基准保持现档` });
      return;
    }
    const { saved, prevMtime } = this._commitBaseline(name, snap.path);
    const ageDays = prevMtime ? Math.max(1, Math.round((Date.now() - prevMtime) / 86400000)) : null;
    this._baselineCandidate = null;
    this.persistState();
    console.log(`[分发] ✅ 候选基准复核通过：${name} 基准已自动更新（${saved}${ageDays ? `，旧基准 ${ageDays} 天` : ''}）——光照态随取件确认自然刷新`);
    plaza.append({ event: '基准复核', title: `${name} 基准自动更新${ageDays ? `（旧基准 ${ageDays} 天）` : ''}——取件确认触发候选、复核现拍确认干净后入库` });
  };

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
  proto._recheckWithLift = async function (printerName, printerId, tag, preVerdict = null, forceLift = false) {
    const printer = printerManager.getPrinterState(printerId)
    || printerManager.getApiStates().find((p) => String(p.id) === String(printerId)) || {};
    const ve = require('../visualEvidence');
    let verdict = preVerdict;
    let firstSnapPath = null; // v170：软复审需要帧路径
    if (!verdict) {
      const snap1 = await this._snapWithLight(printerId, printerName, tag);
      verdict = null;
      if (snap1.ok) {
        firstSnapPath = snap1.path;
        try { verdict = await ve.analyzeBedPlate(printerName, snap1.path); } catch { verdict = null; }
      }
    }
    if (!verdict || (!verdict.lowBed && !forceLift)) return { verdict, lifted: false };
    if (printer.brand !== 'bambu' || !printerManager.canJogMachine(printer.gcodeState)) {
      // v170 lowBed 软复审（同 _snapBestView——无 Z 通道先放宽窗尽力判，明确结论才采信）；
      // preVerdict 帧路径不可得（调用方未透传）时跳过软复审，不猜路径
      const soft = await this._lowBedSoftRetry(printerName, firstSnapPath, verdict);
      if (soft.verdict) return { verdict: soft.verdict, lifted: false, softRetry: true };
      // v170：闪铸系带 M114 姿态上下文（同 _snapBestView——Z 低=板位正常偏低）
      const poseTxt = printer.brand !== 'bambu' ? await this._poseContext(printerId, printerName) : '';
      console.warn(`[视觉] ${printerName} 板面不可见但 ${printer.brand !== 'bambu' ? `非拓竹系无法抬 Z ${poseTxt}` : `状态 ${printer.gcodeState} 不允许动机械`}——转人工`);
      return { verdict, lifted: false, poseTxt };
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
  };

  /**
   * 取件闸滞留升级巡检（v170，曼波令「24h 自动取件也去掉，一切以视觉模块为准」）：
   * 原 v99 TTL 到点自动放行已退役——TTL 放行不看板面（件还在板上就开放队列=撞板风险），
   * 且静默等 24h 正是 evt_101/007 卡闸事故的兜底死路。闸的收尾权全权移交视觉链：
   *   确认取件 / 取件码 / 发单验收（_acceptanceOnDispatch）/ 复查重判（sweepVisualPending）
   *   / cautious 二连 / 光照降级 / 灰区升级 DM——判空即摘，判不了就升级叫人，绝不静默放行。
   * 本巡检职责改为**滞留升级**：挂闸超 ESCALATE_HOURS（默认 2h）无人处理 → 申请人 DM
   * + plaza 播报（4h 节流重催，复用存储熔断滞留的同款节奏）——不是放行，是叫人。
   * manual- 运维闸照旧不受约束（运维主动意图）。
   * 由 receiptTtlTimer 周期（10 分钟）驱动（定时器名保留——改架构要连测试锚一起动，不值）。
   */
  /**
   * 存储熔断解除巡检（v112）：熔断机器的 sdcard 位恢复 true（U 盘插回/重启后固件重挂载）
   * → 自动解除 + 播报 + 触发匹配，滞留任务随即继续。sdcard 位未恢复（含失联/缺报文）保持
   * 熔断。10 分钟周期（与取件闸巡检同一定时器节奏）。
   */
  proto.sweepStorageHold = function () {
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
              require('../reservation').notifyApplicantDm(info.recordId,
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
  };

  proto.sweepReceiptHoldTtl = function () {
    // v170 重语义：TTL 自动放行退役，本方法只剩「滞留升级叫人」。方法名保留（v165 摘闸
    // 迁移批+receipt-pool-test 静态锚都引用此名；改名要连测试锚一起翻，语义注释已钉死）。
    const escalateMs = (config.dispatch.receiptTtlHours || 0) * 3600 * 1000;
    if (!escalateMs || escalateMs <= 0) return;
    const now = Date.now();
    for (const [pid, rid] of [...this.receiptHold.entries()]) {
      if (String(rid).startsWith('manual-')) continue; // 人工置闸不受约束
      if (String(rid).startsWith('external-')) continue; // external 闸有独立升级链（v160 R4 对账）
      const at = this.receiptHoldAt.get(pid) || now; // 无计时源（异常兜底）→ 从现在起算
      const ageHours = (now - at) / 3600000;
      if (now - at < escalateMs) continue;
      if (!this._holdEscalate) this._holdEscalate = new Map();
      const key = String(pid);
      const last = this._holdEscalate.get(key) || 0;
      if (now - last < 4 * 3600 * 1000) continue; // 4h 节流重催（同存储熔断滞留节奏）
      this._holdEscalate.set(key, now);
      if (this._holdEscalate.size > 400) this._holdEscalate.clear();
      const st = printerManager.getApiStates().find((x) => String(x.id) === String(pid)) || {};
      const name = st.name || `printer=${pid}`;
      console.warn(`[分发] ⏳ 取件闸滞留升级：${name}（${rid}，挂置 ${ageHours.toFixed(1)}h ≥ ${config.dispatch.receiptTtlHours}h）——闸保持等视觉确认，请现场取件或审批台裁决（不再 24h 自动放行）`);
      plaza.append({ event: '取件闸滞留', title: `⏳ ${name} 取件闸已挂 ${ageHours.toFixed(1)}h 无人处理——闸保持等视觉确认板空后放行；请现场取件（回执/取件码）或到审批台裁决` });
      storeSafe(() => reservationStore.appendHistory(rid,
        `取件闸滞留升级（挂置 ${ageHours.toFixed(1)} 小时）——闸保持，等视觉确认板空后自动放行（已无 24h TTL 兜底）；请尽快现场取件回执，或在审批台人工裁决`, { type: 'receipt-ack', data: { via: 'escalate' } }), 'receipt-escalate');
      // 申请人 DM（storage 滞留同款触达）——reviewer 升级 DM 已由灰区升级链承载，这里补申请人
      try {
        const rec = reservationStore.get(rid);
        const ackId = rec && rec.receipt && rec.receipt.byId;
        const targetId = ackId || (rec && rec.submittedBy) || null;
        if (targetId) {
          notifyUserDm(targetId,
            `⏳ 你的打印件在 ${name} 上（单 ${rid}）已挂 ${ageHours.toFixed(1)}h 未确认取走——后续单在排队等这块板。请现场取件后回执确认；系统将以摄像头视觉确认板空为准自动放行（不再有 24h 超时放行）。`);
        }
      } catch { /* 申请人 DM 失败不阻塞巡检 */ }
    }
  };

  /** 回执闸清单（queue 快照消费：页面显示哪台机卡在「等待取件回执」） */
  proto.listReceiptHold = function () {
    return [...this.receiptHold.entries()].map(([printerId, recordId]) => ({ printerId, recordId }));
  };

  /**
   * v163 追加轮（E-c 提案，曼波令「都推进都做」）：排队者催办前单取件人——
   * 排队单被取件闸挡住时，申请人主动 DM 上一单的确认人/申请人「请取件」。
   * 节流：每单每日 1 次（催办轰炸防线）；定位链：该单 assignedPrinter → 持闸机的
   * receiptHold rid → 那张单的 receipt.byId（确认人）或 submittedBy（申请人兜底）。
   * 固定话术不可自定义（社交护栏）。
   */
  proto.nudgeQueueHolder = function (recordId, byUserId) {
    const task = this.queue.find((t) => t.recordId === recordId);
    if (!task) throw new Error('该单不在排队中');
    const printerName = String(task.assignedPrinter || '').trim();
    if (!printerName) throw new Error('该单未指定打印机（等待自动分配），暂无可催办的取件人');
    const pid = (printerManager.getAllPrinterStates().find((p) => p.name === printerName) || {}).id;
    const rid = pid != null ? this.receiptHold.get(pid) : null;
    if (!rid) throw new Error(`${printerName} 当前没有取件闸（可能在打或已空闲），无需催办`);
    if (String(rid).startsWith('manual-')) throw new Error('该闸是运维手动压闸（非取件等待），请联系管理员');
    if (String(rid).startsWith('external-')) throw new Error('板上是机端直打件（无对应预约单）——请等系统视觉确认板空后自动放行，或联系审批人在审批台视觉放行');
    // 节流：每单每日 1 次（v163 E 线通知分级纪律——催办是低频高价值，不给轰炸面）
    if (!this._nudgeThrottle) this._nudgeThrottle = new Map();
    const key = String(rid);
    const last = this._nudgeThrottle.get(key) || 0;
    if (Date.now() - last < 24 * 3600 * 1000) throw new Error('今天已经催办过了（每单每天最多一次）——请耐心等待或联系管理员');
    this._nudgeThrottle.set(key, Date.now());
    if (this._nudgeThrottle.size > 400) this._nudgeThrottle.clear();
    // 定位取件人：上一单的确认人优先，申请人兜底
    const prev = reservationStore.get(rid);
    const holderId = (prev && prev.receipt && prev.receipt.byId) || (prev && prev.submittedBy) || null;
    const holderName = prev ? (prev.receipt && prev.receipt.by) || prev.applicant || rid : rid;
    if (!holderId) throw new Error('找不到上一单的取件人（老单据无回执记录）——请等系统视觉确认板空后自动放行');
    notifyUserDm(holderId,
      `📦 取件催办：你的件在 ${printerName} 上（单 ${rid}）还没确认取走——后面有排队的小伙伴在等这块板。取走后请回页面点「确认取件」（或回复取件码），队列会立即放行~`);
    storeSafe(() => reservationStore.appendHistory(recordId,
      `📣 已向上一单取件人（${holderName}）发送取件催办`, { type: 'nudge' }), 'nudge');
    return { ok: true, nudged: holderName, holdRecordId: rid };
  };

  /** 存储熔断清单（v112 审批台排队池 UI 消费）：printerId → {at, recordId} */
  proto.listStorageHold = function () {
    return [...this.storageHold.entries()].map(([printerId, info]) => ({ printerId, recordId: info.recordId, at: info.at }));
  };

  /**
   * 取件码发放（2026-10-29 曼波令「DM 提醒完成时问是否取件」）：6 位数字、24 小时有效、
   * 内存态（重启失效，页面按钮仍可回执兜底）。码 → {recordId, printerId}，一次性消费。
   */
  proto.issuePickupCode = function (printerId, recordId) {
    if (!recordId || String(recordId).startsWith('manual-')) return null;
    const now = Date.now();
    for (const [c, v] of this.pickupCodes) if (v.expiresAt < now) this.pickupCodes.delete(c);
    // 同单重复发放时作废旧码（续打多盘/重试场景保持一单一码）
    for (const [c, v] of this.pickupCodes) if (v.recordId === recordId) this.pickupCodes.delete(c);
    let code;
    do { code = String(Math.floor(100000 + Math.random() * 900000)); } while (this.pickupCodes.has(code));
    this.pickupCodes.set(code, { recordId, printerId, expiresAt: now + PICKUP_CODE_TTL_MS });
    return { code, expiresInHours: Math.round(PICKUP_CODE_TTL_MS / 3600000) };
  };

  /**
   * 取件码回执（飞书回复 /print-pickup 码）：校验归属 → 单据落回执 → 清闸放行队列 →
   * 清机端残留（拓竹 clean_print_error / 闪铸清屏弹窗）。清残留失败不影响回执（只记日志）。
   * @param {(id:string)=>string} getBoundOpenId 单据 → 绑定 openId（归属校验，空则不校验）
   */
  proto.confirmPickupByCode = async function (code, senderId, getBoundOpenId) {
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
        const out = reservationStore.acknowledgeReceipt(entry.recordId, { displayName: receiptBy, id: String(senderId || '') }, { type: 'receipt-code' });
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
  };

  /**
   * v170k A5P 弹窗恢复轮询（曼波令「给 a5p 做单独的重试分发轮询」——12-07 弹窗实验
   * 闭环：完成弹窗挡 /uploadGcode（RST/busy code:2），setClearPlatform/printNow 均
   * 无法远程清（ACK 空转实锤），弹窗只能人点。取件人/管理员随时可能点掉——**机端
   * FINISH（弹窗页）→IDLE（已清）的信号实锤**——巡检放弃池带 _rstDialogBlock 标记的
   * 任务，机端回 IDLE 即自动 manualDispatch 恢复，不再等人工到运维台。
   * 护栏：只碰 RST+闪铸标记任务；恢复失败回池带标记下轮再试；挂 receiptTtlTimer
   * 10 分钟节奏（弹窗点到自动续，最长延迟一轮巡检）。
   */
  proto.sweepGivenUpDialogRecovery = async function () {
    for (const [recordId, task] of [...this.givenUp.entries()]) {
      if (!task._rstDialogBlock) continue;
      const printerName = task.assignedPrinter || task.printer;
      if (!printerName) continue;
      const st = printerManager.getApiStates().find((p) => p.name === printerName);
      if (!st || st.gcodeState !== 'IDLE') continue; // FINISH=弹窗页 / 打印中——不动
      console.log(`[分发] 🔄 ${printerName} 完成弹窗已清（FINISH→IDLE）——放弃池任务 ${recordId} 走验收恢复`);
      // v170r（曼波 014 实案：弹窗点掉+热床被拿走 → 直发空底座开打 2 分钟）：IDLE 只证明
      // 弹窗被点掉，**不证明板面可打**——板被拿走/有残留/光照剧变全都不看就下发=撞底座。
      // 修复：恢复不再 manualDispatch 直发，改「挂闸+入队」——闸由 _acceptanceOnDispatch
      // 视觉验收把守（板空才摘闸开打；有件/灰区/无基准走既有 fail-closed 链），
      // 人工恢复路径（manualDispatch 持闸分支）同语义。基线与直发恢复在 014 上同翻车。
      const pid = Number(st.id);
      if (!this.receiptHold.has(pid)) this._gateSet(pid, `recover-${recordId}`);
      task.dispatchRetries = 0;
      task.assignedPrinter = printerName; // 指定即权威
      this.givenUp.delete(recordId);
      if (!this.queue.some((t) => t.recordId === recordId)) this.queue.push(task);
      this.persistState();
      plaza.append({ event: '弹窗恢复', title: `${printerName} 完成弹窗已清（人工点确认）——放弃池任务 ${recordId} 恢复：先经视觉确认板面再开打` });
      this.trigger('queue-sweep');
      this._acceptanceOnDispatch(pid, recordId).catch((err) =>
        console.error('[视觉验收] 弹窗恢复触发失败:', err.message));
    }
  };

  /**
   * 放弃池人工丢弃（2026-10-24 曼波令，热修50）：重试耗尽单此前只有「恢复」一条路，
   * 明确不要的单永远躺黄条/列表排队中——新增直接清理：移出放弃池、预约单落「已取消」。
   * 与恢复互斥（同一单只能选一样）；幂等：单不在池时报错由端点回 400。
   */
  proto.dismissGivenUp = async function (recordId) {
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
      require('../reservation').notifyApplicantDm(recordId,
        `⏹ 你的打印单此前多次分发失败，已被人工从放弃池丢弃——不再自动重试；如需打印请在预约页面用「复刻」重新提交`);
    } else if (isMirrorTask(task)) {
      await bitableApi
        .updateRecord(config.bitable.reservationTableId, recordId, {
          '申请状态': config.status.CANCELLED,
        })
        .catch((err) => console.warn('[分发] 镜像表写回失败（路线 A 后镜像单零生产者，遗留兼容分支）:', err.message));
    }
    console.log(`[分发] 放弃池丢弃 ${recordId}（${task.fileName || ''}）→ 预约单落「已取消」`);
    return task;
  };

  /** 人工强制指定分发（/print-dispatch） */
  proto.manualDispatch = async function (recordId, printerName) {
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
  };
}

module.exports = { installAcceptance };
