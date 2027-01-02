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
const { buildLocalTask, isLocalTask, isMirrorTask, brandForFileWithMeta, isEngineeringTask, locateLocalCopy } = require('./pure');
const { isUnslicedFileName } = require('../../utils/fileTypes');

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
    // v240 审查修复（分发工位 P2）：取件码/页面回执绑定 printerId 的优先摘**该机**的闸——v236 后
    // 残板闸与完成闸同以 recordId 为键，一台机残板闸未摘时同单在另一台机完成会有两道同键闸，
    // 按 Map 迭代序取「第一道」会摘错机（码被消费、真正有件的机仍持闸）
    if (opts.printerId != null) {
      for (const [pid, rid] of this.receiptHold.entries()) {
        if (rid === recordId && String(pid) === String(opts.printerId)) { printerId = pid; break; }
      }
    }
    if (printerId === null) {
      for (const [pid, rid] of this.receiptHold.entries()) {
        if (rid === recordId) { printerId = pid; break; }
      }
    }
    if (printerId === null) return { held: false };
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
      // v221：确认链取图统一走 _snapBestView（定高机在标定满高拍）——此前用 _snapWithLight
      // 原位单拍，与定高基准（同机标定满高空板帧）不同 Z：12-26 H2D 实测原位/满高帧对同一
      // 张基准差分结论相反（Z 一致是差分/细网格两条通道的共同前提，曼波 doctrine）。
      snap = await this._snapBestView(printerId, printerName, `confirm-${recordId}`);
      // v185 批①（A5P 12-17 实案：确认时一拍失败→visualPending 干等 30min sweep——
      // 人已到场点了确认却卡半小时）：确认时刻的拍照秒级重试 3 连拍（间隔 2s），闪铸
      // 8080 间歇抽风一拍就中的场景当场自愈；仍全败才进 visualPending 走 sweep 链
      for (let attempt = 2; attempt <= 3 && !snap.ok; attempt++) {
        await new Promise((r) => setTimeout(r, 2000));
        console.warn(`[分发] 确认拍照失败重试 ${attempt}/3（${snap.error}）`);
        try {
          snap = await this._snapWithLight(printerId, printerName, `confirm-${recordId}-r${attempt}`);
        } catch (err) { snap = { ok: false, error: err.message }; }
      }
    } catch (err) { snap = { ok: false, error: err.message }; }
    const ve = require('../visualEvidence');
    if (snap.ok) {
      pending.confirmSnap = snap.path;
      // v242（B 域审查 P1-C 收口）：确认链门态护栏——此前只有复查链有（visual-chain.js:100，
      // 两例实案：门开背景透入/玻璃反光判「有件」冤枉取件人），确认链/external 链漏挂：
      // 门开着画面含舱外景物/玻璃反光，差分特征全部不可信——不判定不直放，进 visualPending
      // 等复查链（其自身有守卫）门关后重判。null（无传感器机 P1/A1 系）零影响
      const fleetC = printerManager.getApiStates().find((x) => String(x.id) === String(printerId));
      if (fleetC && fleetC.doorOpen === true) {
        pending.note = '舱门开着——画面含舱外景物判定不可信，本轮跳过等门关后自动重判（闸保持）';
        console.warn(`[分发] 门态护栏：${printerName} 舱门开着（确认链 ${recordId}）——跳过判定进复查队列等门关`);
        this.visualPending.set(recordId, pending);
        this.persistState();
        return { held: true, printerId, visualPending: true, baseSnap: pending.baseSnap, confirmSnap: pending.confirmSnap, note: pending.note };
      }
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
            // v194（缺陷②，同 _acceptanceOnDispatch 口径）：抬 Z 后板面仍不可见
            // （lifted 且无可见帧返回）= 相机视角里没有热床——「看不见」绝不能当
            // 「有件」误报给刚点确认的人（那会让他白跑一趟机器），转 reviewer 人工
            // 裁决，闸保持（fail-closed，不无证据放行）
            if (re.lifted && !re.snapPath) {
              const skipKeyC = 'VISUAL_ACCEPT_SKIP_' + String(printerName || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
              pending.note = `板面不可见：${printerName} 相机视角看不到热床（抬 Z 后板面仍不在画面）——无法自动判定，已转人工裁决。该机长期如此建议设 ${skipKeyC}=1 排除自动验收`;
              pending.occupied = false;
              console.warn(`[分发] 确认时板面不可见（抬 Z 无效）：${recordId} @ ${printerName}——转人工裁决（不误报有件）`);
              this.visualPending.set(recordId, pending);
              this.persistState();
              return {
                held: true,
                printerId,
                visualPending: true,
                baseSnap: pending.baseSnap,
                confirmSnap: pending.confirmSnap,
                diffPct: null,
                queueResumed: false,
              };
            }
          }
          let pixelFallback = false; // v171a：像素 fallback 来源标记（判定链抛错/灰区回退——不进基准候选）
          // v221：否决帧（veto：板位闸/细网格物体证据封锁判空）**不走像素 fallback**——
          // 像素差分（diffPct≤1.5% 判空）看不见小件，灰区回退等于把防线否决结论丢掉重判。
          if (!verdict || (verdict.empty === null && !verdict.veto)) {
            pixelFallback = true;
            verdict = await ve.compareWithBaseline(printerName, snap.path);
            // v158b P2-2：像素 fallback 判空补 cautious 防线——compareWithBaseline 无
            // cautious 字段，灰区回退后「判空但像素大变」恒走单帧直摘，v134 二连防线
            // 在 fallback 路径失效；对齐 V2 主判据口径（>15% 且无结构信号=谨慎）
            if (verdict.empty === true && verdict.diffPct > 15) verdict.cautious = true;
          }
          pending.diffPct = (verdict.features && verdict.features.pixelDiff) ?? verdict.diffPct;
          pending.note = verdict.note;
          if (verdict.empty === true && verdict.cautious && verdict.cautiousSource !== 'intrinsic') {
            // 判空但像素大变（板位漂移/盲区异物）：不直摘——进待核由自动轮询二连确认
            console.warn(`[分发] 确认即判 cautious：${recordId}（${verdict.note}）——进视觉待核二连确认`);
          } else if (verdict.empty === true) {
            // 或门视觉分支：确认即判板空 → 即时放行（程序自主，不等轮询）
            // v198（12-21 A5P 001 实案）：**本征来源的 cautious 一轮即放行**——
            // 本征判空附带 cautious 是「证据明确但首次落地」的仪式性标记（板面状态已可信：
            // 核心区无强梯度/无聚集/无暗件压行 + 亮块离群检测），与「像素漂移 cautious」
            // （结论不可信，必须二连）语义完全不同。此前一视同仁地都进待核 → 可信结论被
            // 拖成 60 分钟等待（001 实案：板面实拍干净、本征稳定判空，却反复二连，单无限卡死）。
            // 保守性仍保：①门态护栏（doorOpen）拦截开舱帧；②本征判空前提已排除暗件/聚集；
            // ③摘闸帧不进基准候选（不锚定噪声基态）。像素漂移 cautious 仍走二连不变。
            if (verdict.cautious && verdict.cautiousSource === 'intrinsic') {
              console.log(`[分发] 确认即判本征板空：${recordId}（${verdict.note}）——本征来源谨慎标记（板面状态可信），确认即放行`);
            }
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



  // v241 死链清理（A 域审查 #7）：_hasBaseline 全仓（含 test）零调用删除——
  // 视觉链实际用 _hasBaselineLuma（亮度缓存判定），此包装从未接线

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
      // v240 审查修复（分发工位 P2）：旧单取件码同清——换闸后旧码仍可消费，confirmPickupByCode 会对
      // 正在打新单的机器发 cleanPrintError 清屏指令（external- 键无取件码，跳过）
      if (!String(prevRid).startsWith('external-')) this._clearPickupCodesFor(prevRid);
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
    // v242（B 域审查 P1-C 收口）：external 放行链门态护栏（同确认链 v242 同批、复查链 v170p 口径）
    const fleetD = printerManager.getApiStates().find((p) => String(p.id) === String(pid)) || {};
    if (fleetD.doorOpen === true) {
      console.warn(`[分发] 门态护栏：${printerName} 舱门开着（external 放行链 ${rid}）——画面差分不可信，闸保持等门关`);
      return { held: true, printerId: pid, recordId: rid, judged: false, error: '舱门开着——画面含舱外景物判定不可信，闸保持等门关后重试' };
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
          // v194（缺陷②，同 _acceptanceOnDispatch 口径）：抬 Z 后板面仍不可见 =
          // 相机视角里没有热床——「看不见」不当「有件」误报，交人工裁决（fail-closed）
          if (re.lifted && !re.snapPath) {
            const skipKeyE = 'VISUAL_ACCEPT_SKIP_' + String(printerName || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
            console.warn(`[分发] external 闸板面不可见（抬 Z 无效）：${printerName}——转人工（不误报有件）`);
            return {
              held: true, printerId: pid, recordId: rid, judged: false,
              error: `板面不可见：${printerName} 相机视角看不到热床（抬 Z 后板面仍不在画面）——无法自动判定，请人工现场确认板面后走运维清闸；长期如此可设 ${skipKeyE}=1 排除该机自动验收`,
            };
          }
        }
      }
    } catch (err) {
      console.warn(`[分发] external 闸视觉判定异常：${err.message}——闸保持转人工`);
      return { held: true, printerId: pid, recordId: rid, judged: false, error: `判定异常：${err.message}——闸保持转人工` };
    }
    if (verdict.empty === true && verdict.cautious && verdict.cautiousSource !== 'intrinsic') {
      // v170 护栏②落点：软复审判空强制 cautious（视野不全绝不当干净判空直摘）——
      // external 链无「二连确认」轮次结构，cautious 判空一律闸保持转人工（fail-closed）
      console.log(`[分发] external 闸软复审判空带 cautious（视野不全）：${printerName}（${verdict.note}）——闸保持转人工`);
      return { held: true, printerId: pid, recordId: rid, judged: true, verdict, snapshot: snap.path, error: '板面判空但视野不全（低位板软复审）——请人工到现场确认后走运维清闸' };
    }
    if (verdict.empty === true) {
      // v198：本征来源的 cautious（板面状态已可信）在此直接放行——external 链没有二连轮次，
      // 此前本征判空被当作「视野不全」转人工，external 闸只能人清（A5P/C5P 直打件常驻卡闸）。
      if (verdict.cautious && verdict.cautiousSource === 'intrinsic') {
        console.log(`[分发] external 闸本征判空：${printerName}（${verdict.note}）——本征来源谨慎标记（板面状态可信），直接放行`);
      }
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
    // v178 P0 配套重验节流：三分支清键后（见各分支注释）queue-sweep 每分钟会重入同单
    // ——5min 内不重复开灯拍照（拍照链负载/灯频繁开关；有件 DM 另有 1h 节流不受影响）
    if (st.acceptRetryBlockUntil && Date.now() < st.acceptRetryBlockUntil) return;
    st.running = true;
    st.lastAcceptFor = recordId;
    this._externalWatchState.set(pid, st);
    // v158b P1（审查②）：捕获本单闸键——await 拍照窗口（可达 10-15s）内闸可能被
    // holdQueue 换成 manual- 运维闸，摘闸前必须复核归属（越权摘 manual- 闸=运维压闸
    // 被静默推翻；对齐 v145 sweepVisualPending 防线语义）
    const rid0 = this.receiptHold.get(pid);
    // v186（出单核查 P2-3）：manual- 运维闸入口直接跳过发单验收——候补路径本就排除
    // （matching.js holdEntry），指定机路径此前会每轮 queue-sweep（60s）开灯拍照重判，
    // 但守卫注定永不自动放行：白刷相机/灯+轨迹，grayStreak 每轮自增可刷穿 HISTORY_CAP。
    // lastAcceptFor 保留（同单不再重入）；清闸后新单自然走正常验收。
    if (String(rid0 || '').startsWith('manual-')) {
      st.running = false;
      this._externalWatchState.set(pid, st);
      return;
    }
    try {
      const fleetState = printerManager.getApiStates().find((p) => String(p.id) === String(pid)) || {};
      const printerName = fleetState.name || `printer=${pid}`;
      // v194（缺陷②配套，H2D 003 卡单实案）：per-printer 自动验收排除开关
      // VISUAL_ACCEPT_SKIP_<机名>=1（机名大写剔非字母数字，同 VISUAL_INTRINSIC_ROWS_
      // 命名口径）——相机视角看不到热床的机型（H2D 舱内全景相机实锤）自动验收永远
      // 出不了可信判定，每轮白抬 Z 轴 320mm 还往单据刷假进度。排除后本入口直接跳过
      // （闸保持等人工：确认取件/审批台裁决/运维清闸），语义上就是人话动作
      // 「把该机从自动验收范围排除」——确认链（acknowledgeReceipt）不走本开关，仍
      // 由人工点确认触发各自的 fail-closed 链兜底。
      const acceptSkipKey = 'VISUAL_ACCEPT_SKIP_' + String(printerName || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (Number(process.env[acceptSkipKey] || 0) === 1) {
        try {
          if (reservationStore.get(recordId)) {
            const recS = reservationStore.get(recordId);
            const lastNoteS = Array.isArray(recS.history) && recS.history.length ? String(recS.history[recS.history.length - 1].note || '') : '';
            if (!lastNoteS.includes('排除自动验收')) {
              storeSafe(() => reservationStore.appendHistory(recordId,
                `⏸ ${printerName} 已配置 VISUAL_ACCEPT_SKIP（相机看不到热床的机型被排除自动验收）——闸保持，取件后请人工确认取件或由管理员清闸放行`), 'accept-skip');
            }
          }
        } catch { /* external/镜像单跳过轨迹 */ }
        console.warn(`[视觉验收] ${printerName} 配置了 VISUAL_ACCEPT_SKIP——自动验收跳过（闸保持等人工）`);
        st.lastAcceptFor = null;
        st.acceptRetryBlockUntil = Date.now() + 60 * 60 * 1000; // 跳过也节流：queue-sweep 每分钟重入只留一条日志
        st.running = false;
        this._externalWatchState.set(pid, st);
        return;
      }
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
        // v226（曼波 12-28「让 c5p 以后也别再有这种问题了」）：相机通道健康度——连续失败
        // 达阈值（cameraHealth dead）时明说「相机无响应·需现场断电重启」并把重试退避拉长
        // （30min 档：C5P 12-27 一天空转 16 轮 20s 抽帧+重连风暴）；恢复由回线事件自愈。
        let camDead = false;
        try { camDead = require('../cameraHealth').isDead(printerName); } catch { /* 健康账异常不阻塞 */ }
        console.warn(`[视觉验收] ${printerName} 拍照失败（第 ${st.camFailCount} 轮${camDead ? '·相机无响应' : ''}）：${snap.error}`);
        if (camDead) {
          // 单据轨迹落一次真相（末条已是相机无响应文案则不重复）；external/镜像单跳过
          try {
            const recC = reservationStore.get(recordId);
            const lastNoteC = Array.isArray(recC && recC.history) && recC.history.length ? String(recC.history[recC.history.length - 1].note || '') : '';
            if (recC && !lastNoteC.includes('相机无响应')) {
              storeSafe(() => reservationStore.appendHistory(recordId,
                `📷 ${printerName} 相机无响应（连续 ${st.camFailCount} 轮拍照失败：${String(snap.error).slice(0, 60)}）——疑似相机模块半死，远程无法恢复，需现场断电重启（打印中勿断，打完再断）。视觉验收与取件闸自动放行暂停；相机恢复回线后系统会自动复验，板空即摘闸`, { type: 'visual-round', data: { verdict: 'camera-dead' } }), 'visual-camera-dead');
            }
          } catch { /* external/镜像单跳过轨迹 */ }
        }
        if (st.camFailCount >= CAM_ESCALATE && (!st.lastCamDmAt || Date.now() - st.lastCamDmAt > CAM_DM_MS)) {
          st.lastCamDmAt = Date.now();
          try {
            const authStore = require('../authStore');
            const reviewerIds = (authStore.listUsers() || [])
              .filter((u) => (u.role === 'reviewer' || u.role === 'admin') && u.feishuOpenId)
              .map((u) => u.feishuOpenId);
            const dmText = camDead
              ? `⚠️ 相机无响应：${printerName} 发单验收连续 ${st.camFailCount} 轮拍照失败（${String(snap.error).slice(0, 60)}）——摄像头通道不可达，疑似相机模块半死（远程开/关流无效），需现场断电重启（打印中勿断，打完再断）。期间视觉验收与取件闸自动放行暂停；重启回线后系统会自动复验放行，或管理员可清闸。`
              : `⚠️ 视觉通道异常：${printerName} 发单验收连续 ${st.camFailCount} 轮拍照失败（${String(snap.error).slice(0, 60)}）——黑帧/过曝/灯控异常，排队单在等这块板。请现场查灯/相机，或在审批台人工裁决。`;
            for (const rid of reviewerIds.slice(0, 3)) notifyUserDm(rid, dmText);
          } catch { /* reviewer 列表不可用不阻塞 */ }
          if (camDead) {
            try { plaza.append({ event: '相机无响应', title: `📷 ${printerName} 相机无响应（连续 ${st.camFailCount} 轮拍照失败）——需现场断电重启；取件闸视觉验收暂停，回线后自动复验` }); } catch { /* 播报失败不阻塞 */ }
          }
        }
        // v178 P0（审查工位A）：拍照失败分支原裸 return 不清去重键——lastAcceptFor 仍等于
        // 本单 → queue-sweep 重入被 :408 去重闸弹回，同单验收永不重试，camFailCount 冻结
        // 在 1、升级 DM（需 ≥3 轮）**一次都发不出**（v170 升级链在同单场景不可达）。
        // 清键+退避重验锚（配合入口 acceptRetryBlockUntil）：v226 相机无响应（dead）时
        // 拉长到 30min 档，不让每 5min 一轮 20s 抽帧+重连风暴反复轰死机相机
        st.lastAcceptFor = null;
        st.acceptRetryBlockUntil = Date.now() + (camDead
          ? Number(process.env.VISUAL_CAMDEAD_RETRY_MS || 30 * 60 * 1000)
          : 5 * 60 * 1000);
        this._externalWatchState.set(pid, st);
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
      // v194（缺陷②，H2D 003 卡单实案）：「板面根本不可见且升板无效」标记。
      // 判据=_recheckWithLift 返回契约里 lifted=true 且 snapPath=null——按机型配置升板
      // （v195：默认正方向 2 步 80mm；H2D 负方向 3 步 120mm——lift-config 单一真源）、
      // 每步带灯重拍重判 lowBed，**没有任何一帧板面 ROI 达标**才落
      // 这个返回形状（lifted>0 证明确实动了 Z 轴、snapPath=null 证明每帧都 lowBed）。
      // 闪铸/A1mini 的 lowBed 是「板降到低位暂时看不到」（抬 Z/回中能救回视野）；
      // H2D 这类是相机装位问题（热床根本不在画面里，抬 Z 后画面不变）——两者用
      // 「抬 Z 后板面有没有出现过」一分为二，不新增判据、只消费既有返回事实。
      let bedUnseen = false;
      let unseenLiftMm = 0;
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
          if (re.lifted && !re.snapPath) { bedUnseen = true; unseenLiftMm = re.liftedMm || 0; }
        }
        const noBase = !ve.hasBaseline(printerName);
        if (!bedUnseen && verdict && verdict.empty === false && noBase) {
          // 无基准判「有件」不可信（几何对内壁画像误报）——梯度抬 Z 复审后再下结论
          const re = await this._recheckWithLift(printerName, pid, 'accept', verdict, true);
          if (re.verdict) verdict = re.verdict;
          if (re.lifted && !re.snapPath) { bedUnseen = true; unseenLiftMm = re.liftedMm || 0; }
        }
      }
      // v194（缺陷②）落点：板面不可见 ≠ 板面有件。此态下「有件/灰区」全是对看不见的
      // 画面下的结论，不可采信——绝不能把「看不见」误报成「板面有件」（会让单据挂
      // 「等视觉确认板空后自动放行」的假承诺无限卡死：视觉永远确认不了板空）。
      // 出路=保守但不卡死别人：闸保持（板面状态未知，绝不无证据放行——安全优先，
      // 不许当空板自动摘闸），升级话术说真话+给人话动作；重验节流拉到 60min
      // （每轮验收 320mm Z 轴空转是纯磨损）；队列侧 findAnyMatch 照常放行其它任务
      // 到其它机——只有指定本机的单在等闸，且它的单据轨迹如实说清为什么。
      if (bedUnseen) {
        st.grayStreak = 0;
        st.occupiedStreakAt = null; // 不是「有件滞留」周期——是系统判定能力缺失，别走 4h 滞留升级话术
        st.lastAcceptFor = null; // 允许重验（相机被调整/板位自然变化后可自愈）
        st.acceptRetryBlockUntil = Date.now() + Number(process.env.VISUAL_UNSEEN_RETRY_MS || 60 * 60 * 1000);
        const UNSEEN_DM_MS = Number(process.env.VISUAL_UNSEEN_DM_MS || 12 * 60 * 60 * 1000);
        if (!st.lastUnseenDmAt || Date.now() - st.lastUnseenDmAt > UNSEEN_DM_MS) {
          st.lastUnseenDmAt = Date.now();
          const skipKey = 'VISUAL_ACCEPT_SKIP_' + String(printerName || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
          const why = `${printerName} 相机视角看不到热床（已抬 Z ${unseenLiftMm || 80}mm 板面仍不在画面里）——自动视觉判定对该机不可用，这不是板上有件的结论`;
          const act = `请人工到现场确认板面：板已空可由管理员清闸放行（排队单随即自动开打）；板上确实有件请取走后再清闸。如该机长期如此（相机装位问题），设环境变量 ${skipKey}=1 把它排除出自动验收（由人工确认取件兜底）`;
          try {
            if (recordId && reservationStore.get(recordId)) {
              const recU = reservationStore.get(recordId);
              const lastNoteU = Array.isArray(recU.history) && recU.history.length ? String(recU.history[recU.history.length - 1].note || '') : '';
              if (!lastNoteU.includes('板面不可见')) {
                storeSafe(() => reservationStore.appendHistory(recordId,
                  `👁 板面不可见：${why}——闸保持（不会自动放行），${act}`, { type: 'visual-round', data: { verdict: 'bed-unseen' } }), 'visual-unseen');
              }
            }
          } catch { /* external/镜像单跳过轨迹 */ }
          try {
            const authStore = require('../authStore');
            const reviewerIds = (authStore.listUsers() || [])
              .filter((u) => (u.role === 'reviewer' || u.role === 'admin') && u.feishuOpenId)
              .map((u) => u.feishuOpenId);
            for (const rid of reviewerIds.slice(0, 3)) {
              notifyUserDm(rid, `⚠️ 视觉板面不可见：${printerName} 的取件闸单 ${recordId || '-'} 悬着——${why}。${act}。`, 'visual-unseen');
            }
          } catch { /* reviewer 列表不可用不阻塞 */ }
          plaza.append({ event: '板面不可见', title: `${printerName} 相机看不到热床（抬 Z 无效）——自动验收不可用，已转人工（闸保持不放行，请人工确认板面后放行）` });
        }
        console.warn(`[视觉验收] ${printerName} 板面不可见（抬 Z ${unseenLiftMm || 80}mm 后板面仍不在画面）——判定不采信、不误报有件，闸保持转人工（重验节流 60min）`);
        return;
      }
      if (!verdict) {
        console.warn('[视觉验收] 判定失败——闸保持');
        // v178 P0（审查工位A）：判定失败分支同 camFail——清去重键让同单可重入
        // （原裸 return=同单验收永久锁死），配 5min 重验节流锚
        st.lastAcceptFor = null;
        st.acceptRetryBlockUntil = Date.now() + 5 * 60 * 1000;
        this._externalWatchState.set(pid, st);
        return;
      }
      // v160f（C5P/H2D 双机卡死实案）：判空+cautious（v160c blockWarn 扩面后常态出现）
      // 不再一脚踢进灰区分支等「下个发单」——lastAcceptFor 永久去重让它变成永久死锁
      // （同单不再触发 → 闸永久挂起）。修复=cautious 判空按「灰区第 0 轮」计数，
      // 走 grayStreak 多帧稳定确认链——连续 2 轮稳定即放行，不靠「下个发单」重触发。
      // C 线审查 R6（验收永久去重）就此根治：只有 empty===true 才计入 lastAcceptFor 去重
      // 之前已经被记录的，cautious 轮重置 lastAcceptFor 让下轮同单可再试。
      // v221（12-26 曼波「视觉模块还是坏的」复查实锤）：**否决帧守卫**——判定链带 veto
      //（板位闸/细网格物体证据封锁判空）的帧不得进任何连判链。原实现把它当普通灰区：
      // 灰区 2 轮「特征稳定在空板侧」即摘闸（12-26 09:22 H2D 空板实案：细网格否决命中
      // 12 块 → 灰区 → 连判放行），防线被架空。处置=闸保持 + 连判计数归零 + 5min 重验
      // 节流 + 连续 2 轮 DM reviewer；后续帧否决消失（物体取走/构图恢复）即正常判空放行。
      if (verdict.veto) {
        st.grayStreak = 0;
        st.occupiedStreakAt = null;
        st.lastAcceptFor = null;
        st.acceptRetryBlockUntil = Date.now() + Number(process.env.VISUAL_VETO_RETRY_MS || 5 * 60 * 1000);
        st.vetoCount = (st.vetoCount || 0) + 1;
        const vetoWhy = verdict.veto === 'fine-object' ? '细网格检出疑似物体'
          : verdict.veto === 'diff-conflict' ? '本征判空与基准差分冲突（疑似构图/板面不在画面）'
          : '板位与档案不一致、构图不可比';
        console.warn(`[视觉验收] ${printerName} 判空被否决（${verdict.veto}，第 ${st.vetoCount} 轮）——闸保持，不参与连判：${String(verdict.note || '').slice(0, 160)}`);
        try {
          if (reservationStore.get(recordId)) {
            const recV = reservationStore.get(recordId);
            const lastNoteV = Array.isArray(recV.history) && recV.history.length ? String(recV.history[recV.history.length - 1].note || '') : '';
            if (!lastNoteV.includes('判空被否决')) {
              storeSafe(() => reservationStore.appendHistory(recordId,
                `🛑 ${printerName} 板面判空被视觉防线否决（${vetoWhy}）——闸保持不放行，系统每 5 分钟复验，否决消失后自动放行；板面确实已空可由管理员在观察台清闸`, { type: 'visual-round', data: { verdict: 'veto', veto: verdict.veto } }), 'visual-veto');
            }
          }
        } catch { /* external/镜像单跳过轨迹 */ }
        const VETO_DM_MS = Number(process.env.VISUAL_VETO_DM_MS || 2 * 60 * 60 * 1000);
        if (st.vetoCount >= 2 && (!st.lastVetoDmAt || Date.now() - st.lastVetoDmAt > VETO_DM_MS)) {
          st.lastVetoDmAt = Date.now();
          try {
            const authStore = require('../authStore');
            const reviewerIds = (authStore.listUsers() || [])
              .filter((u) => (u.role === 'reviewer' || u.role === 'admin') && u.feishuOpenId)
              .map((u) => u.feishuOpenId);
            for (const ridV of reviewerIds.slice(0, 3)) {
              notifyUserDm(ridV, `⚠️ 视觉防线否决：${printerName} 连续 ${st.vetoCount} 轮判空被否决（${vetoWhy}）——排队单 ${recordId || '-'} 在等这块板。请到观察台看 ${printerName} 实拍画面：板上确有件请取走；板已空请人工清闸。`, 'visual-veto');
            }
          } catch { /* reviewer 列表不可用不阻塞 */ }
          plaza.append({ event: '视觉否决滞留', title: `🛑 ${printerName} 连续 ${st.vetoCount} 轮判空被否决（${verdict.veto}）——闸保持，请现场确认板面` });
        }
        return;
      }
      if (verdict.empty === true && verdict.cautious) {
        // v170d：床动机构图剧变先试自动回中（同复查链——A1mini 床板被推离实案）
        this._bedRecenterIfEligible(pid, printerName,
          verdict.features && verdict.features.pixelDiff).catch(() => {});
        st.lastAcceptFor = null; // v160f：cautious 判空不算「已验收」——允许同单重试
        st.occupiedStreakAt = null; // v180：判空+cautious=板上无件定论，滞留计时清零（连判未达标时条目仍在，须显式归零）
        st.grayStreak = (st.grayStreak || 0) + 1;
        const dEdgeC = verdict.features ? verdict.features.dEdge : null;
        // v160f.1：判据与模块判空语义对齐——occupiedHit 只测正向（件只加边缘），
        // 负向 edge 是光照软化（C5P 三轮 -3.1~-3.3 实案），不是「有件」信号。
        // 空=emptyOk 已过（dEdge ≤ empEdge 上界），只要不越 occupied 线即为稳定空侧。
        // v172a：本征帧无 dEdge（features 是 hotM/hotE20 块计数）——本征判空的
        // 稳定空侧判据=亮块零+强梯度块零（比差分 dEdge 更强的空侧证据）——否则
        // stableEmptyC 恒 false，二连永不收口（R20261209-002 cautious 42 轮实案）。
        // v185（R20261218-006 cautious 10+ 轮死循环实案）：hotE20===0 严格零是按
        // 当时 A5P 实案 E20=0 定的——机位/光照变化后 A5P 空板帧 E20 稳定在 2（本征层
        // 判空阈值 E20≤2 本来就合法），判据老化致二连永不收口。放宽到 ≤2，与灰区链
        // intrinsicGrayEmpty（hotM=0 且 hotE20≤2）完全同口径——真有件帧 E20≥8，仍有
        // 6 倍安全边距，不构成漏放行风险。
        const intrinsicEmptyC = verdict.features && verdict.features.hotM != null
          && verdict.features.hotM === 0 && verdict.features.hotE20 <= 2;
        const stableEmptyC = intrinsicEmptyC || (dEdgeC != null && dEdgeC < 5);
        if (st.grayStreak >= 2 && stableEmptyC) {
          if (this.receiptHold.get(pid) !== rid0) {
            console.warn(`[视觉验收] ${printerName} cautious 连判达标但闸已非本单——放弃自动放行`);
            return;
          }
          // v186（异源核查 P1-4 同族）：cautious 连判放行同受 manual- 守卫约束
          if (String(rid0 || '').startsWith('manual-')) {
            console.warn(`[视觉验收] ${printerName} cautious 连判达标但当前是人工置闸（${rid0}）——运维意图优先，不自动放行`);
            return;
          }
          const out = this.releaseHold(pid);
          this._externalWatchState.delete(pid);
          plaza.append({ event: 'cautious 稳定放行', title: `${printerName} 连续 ${st.grayStreak} 轮判空+cautious（edge 稳定在空板侧）——判定已取走，闸自动放行` });
          console.log(`[分发] ✅ cautious 连判放行：${printerName}——${out.recordId} 闸摘（cautious ${st.grayStreak} 轮 edge 稳定），队列继续`);
          // v180 轮3：摘闸顺手重采超龄基准（同发单验收放行分支）
          this._rebaselineIfAged(pid, printerName).catch((err) => console.warn(`[基准治理] 异常（不阻塞）: ${err.message}`));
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
        st.occupiedStreakAt = null; // v180：判空=滞留周期结束（下方闸已非本单提前 return 时条目不删，显式归零防旧锚误升级）
        // v158b：摘闸前归属复核——闸已被换（manual- 运维闸/他单）则放弃自动放行
        if (this.receiptHold.get(pid) !== rid0) {
          console.warn(`[视觉验收] ${printerName} 板空但闸已非本单（${this.receiptHold.get(pid) || '无'}）——运维意图优先，放弃自动放行`);
          return;
        }
        // v186（异源核查 P1-4）：manual- 运维闸守卫——v158b 归属复核只挡「拍照窗口内换闸」，
        // 拍照前闸就是 manual- 时（人工压闸 + 有人发单触发验收）板空会把它自动摘掉，
        // 违背 v150 候补路径「manual- 不经视觉自动放行」语义（运维压闸被静默推翻）。
        // 运维意图优先：人工闸只认 /hold/release 显式清闸。
        if (String(rid0 || '').startsWith('manual-')) {
          console.warn(`[视觉验收] ${printerName} 板空但当前是人工置闸（${rid0}）——运维意图优先，不自动放行（清闸走审批台/hold/release）`);
          st.lastAcceptFor = null;
          st.running = false;
          this._externalWatchState.set(pid, st);
          return;
        }
        const out = this.releaseHold(pid);
        this._externalWatchState.delete(pid);
        plaza.append({ event: '发单触发验收放行', title: `${printerName} 板面判定干净（${verdict.note}）——取件闸自动放行，新单立即开打` });
        console.log(`[分发] ✅ 发单触发验收放行：${printerName}——${out.recordId} 闸摘，队列继续`);
        // v180 轮3：摘闸=板空刚被确认——基准超龄时顺手重采（异步不阻塞，守卫链把关）
        this._rebaselineIfAged(pid, printerName).catch((err) => console.warn(`[基准治理] 异常（不阻塞）: ${err.message}`));
      } else if (verdict.empty === false) {
        // v163 轮3（C 线 C8）：有件分支清零 grayStreak——「连续 2 轮稳定」的声明语义
        // 要求三处分支口径对齐（空累加/有件清零/灰区按 note 判定），原实现有件不清
        // =「累计 2 轮」而非「连续 2 轮」
        st.grayStreak = 0;
        st.camFailCount = 0; // v170：能出判定=相机通道正常，异常轮清零
        if (!st.occupiedStreakAt) st.occupiedStreakAt = Date.now(); // v180：首次判有件时刻（滞留升级锚——判空/判空cautious 分支清零，_gateSet 换闸删条目=新周期）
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
        // v180（有件滞留升级，H2D R标.stl 挂两天实案）：板上件长期无人取时验收链反复
        // 判「有件——闸保持」但零升级触达。首判有件超 4h 且距上次升级超 4h → plaza
        // 滞留播报叫人取件；不重复 DM（确认人催取是 1h 节流的另一路，v155j 不动）
        const occEscMs = Number(process.env.VISUAL_OCCUPIED_ESCALATE_MS || 4 * 60 * 60 * 1000);
        const occNow = Date.now();
        if (occNow - st.occupiedStreakAt > occEscMs && (!st.lastOccupiedEscalateAt || occNow - st.lastOccupiedEscalateAt > occEscMs)) {
          st.lastOccupiedEscalateAt = occNow;
          plaza.append({ event: '板面滞留', title: `⏳ ${printerName} 板上件滞留超 4h 无人取——排队单被闸挡住，请取件（视觉确认板空后自动开打）` });
          console.warn(`[视觉验收] ${printerName} 板上件滞留超 4h 无人取（排队单 ${recordId} 被闸挡住）——plaza 滞留升级已播报`);
        }
        // v178 P0（审查工位A）：有件分支清去重键——原实现不清，本分支 DM 承诺的
        // 「取走后新单验收自动开打」永远无法发生（去重键挡住同单重入，闸静默挂到 2h
        // 滞留升级才有人被叫）。清键后取件下轮候补验收可重入重验；5min 重验节流锚
        // 防每分钟空拍（有件期 DM 已有 1h 节流）
        st.lastAcceptFor = null;
        st.acceptRetryBlockUntil = Date.now() + 5 * 60 * 1000;
        this._externalWatchState.set(pid, st);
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
      // v240 审查修复（分发工位 P2）：三条放行分支先 delete(pid) 再 return，finally 又无条件 set 回去
      // → 残留 lastAcceptFor=<已放行单>；同机随后经 external.js 的直写保险闸（不走 _gateSet）挂闸时，
      // 等待中的指定单再进本入口命中去重早退=永远不触发自动验收。Map 仍有该机才回写。
      if (this._externalWatchState.has(pid)) this._externalWatchState.set(pid, st);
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
      // v211（审查 A 域 P1-2 实锤：getApiStates 无 raw 字段——原判据恒 undefined →
      // sdOK 恒 false → 存储熔断只有重启能解，v160 R4 想治的「插回 U 盘 3 天无人解」
      // 在代码层无解）。sdcard 是 printerStates 顶层字段（manager.js 归一层直接给）。
      try { sdOK = Boolean(st && st.sdcard === true); } catch { /* 缺报文视为未恢复 */ }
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

  proto.sweepReceiptHoldTtl = async function () {
    // v170 重语义：TTL 自动放行退役，本方法只剩「滞留升级叫人」。方法名保留（v165 摘闸
    // 迁移批+receipt-pool-test 静态锚都引用此名；改名要连测试锚一起翻，语义注释已钉死）。
    const escalateMs = (config.dispatch.receiptTtlHours || 0) * 3600 * 1000;
    const now = Date.now();
    for (const [pid, rid] of [...this.receiptHold.entries()]) {
      if (String(rid).startsWith('manual-')) continue; // 人工置闸不受约束（含临时放行兜底同样不碰）
      const holdAt = this.receiptHoldAt.get(pid) || now; // 无计时源（异常兜底）→ 从现在起算
      const ageHours = (now - holdAt) / 3600000;
      // v237（2026-12-29 曼波「如果还是用不了先临时上个自动放行保证工期吧」）：临时自动放行
      // 兜底通道——env HOLD_AUTO_RELEASE_MS_<机名归一>（如 HOLD_AUTO_RELEASE_MS_C5P=300000）
      // 设置正数后：该机任意非 manual- 取件闸（含 external- 残板闸）挂置超阈值即自动摘闸
      // 放行（相机不可用期间保工期；相机恢复后删掉该 env 即回到纯视觉确认）。每次放行 plaza+
      // 单据历史留痕；manual- 运维闸永不受此兜底影响。
      const stNow = printerManager.getApiStates().find((x) => String(x.id) === String(pid)) || {};
      const pKey = String(stNow.name || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      const autoMs = Number(process.env['HOLD_AUTO_RELEASE_MS_' + pKey] || 0);
      // v241（B 域审查 P0-B 收口）：兜底只在「相机确实不可用」时武装——相机健康（未判 dead）
      // 时盲摘会把验收正确判「有件」挂的闸也 5 分钟放掉（放行到有件板上）。相机 dead 才是
      // 这条兜底的本意场景（v237 曼波令的语境=C5P 相机半死保工期）；相机恢复后视觉链自会摘闸
      const cameraDown = (() => {
        try { return require('../../services/cameraHealth').isDead(stNow.name || ''); } catch { return false; }
      })();
      if (pKey && Number.isFinite(autoMs) && autoMs > 0 && (now - holdAt) >= autoMs && cameraDown) {
        // v242-T6（曼波裁决 2027-01-03「做但 env 开关默认关」）：兜底摘闸前试拍轻判定——给
        // 「相机时好时坏」的机器留旋钮：HOLD_AUTO_RELEASE_RECHECK=1 时摘闸前拍一帧过判定，
        // 判「有件」（empty===false）则顺延一档（计时锚重置=+autoMs）等下一轮；拍不到/判不出/
        // 判空均维持放行（真 dead 语义不拖工期）。默认关：C5P 现状采集层零帧试拍必失败零增益。
        // 安全方向：顺延只延后不放行——判有件的闸绝不因兜底消失
        if (String(process.env.HOLD_AUTO_RELEASE_RECHECK || '') === '1') {
          let recheckOccupied = false;
          try {
            const veSweep = require('../visualEvidence');
            const rp = await this._snapBestView(pid, stNow.name, `auto-release-recheck-${rid}`);
            if (rp && rp.ok && veSweep.hasBaseline(stNow.name)) {
              const rv = await veSweep.analyzeBedPlate(stNow.name, rp.path);
              recheckOccupied = !!(rv && rv.empty === false);
            }
          } catch { /* 判不了=维持放行（真 dead 语义） */ }
          if (recheckOccupied) {
            this.receiptHoldAt.set(pid, now); // 计时锚重置 = 顺延一档
            console.warn(`[分发] ⏩ 兜底顺延（${stNow.name}）：复拍判定板面有件——闸 ${rid} 顺延 ${Math.round(autoMs / 60000)} 分钟等下轮复核（HOLD_AUTO_RELEASE_RECHECK）`);
            try { plaza.append({ event: '兜底顺延', title: `⏳ ${stNow.name} 临时放行前复拍判定板面有件——放行顺延 ${Math.round(autoMs / 60000)} 分钟，请现场确认板面` }); } catch { /* 不阻塞 */ }
            continue;
          }
        }
        const outAuto = this.releaseHold(pid);
        const minsTxt = (ageHours * 60 >= 1) ? `${(ageHours * 60).toFixed(0)} 分钟` : `${Math.round((now - holdAt) / 1000)} 秒`;
        console.warn(`[分发] ⏩ 临时自动放行（${stNow.name}）：闸 ${rid} 挂置 ${minsTxt} ≥ ${Math.round(autoMs / 60000)} 分钟——按 HOLD_AUTO_RELEASE_MS_${pKey} 兜底摘闸，队列继续`);
        try { plaza.append({ event: '临时自动放行', title: `⏩ ${stNow.name} 取件闸 ${rid} 挂置 ${minsTxt}——临时自动放行兜底（${autoMs}ms），队列继续` }); } catch { /* 广场失败不阻塞 */ }
        if (!String(rid).startsWith('external-')) {
          storeSafe(() => reservationStore.appendHistory(rid,
            `⏩ 临时自动放行：取件闸挂置 ${minsTxt} 超临时阈值（HOLD_AUTO_RELEASE_MS_${pKey}=${Math.round(autoMs / 1000)}s）——系统摘闸放行（相机不可用期间保工期兜底），请现场自行确认板面`, { type: 'receipt-ack', data: { via: 'temp-auto-release' } }), 'temp-auto-release');
        }
        continue;
      }
      if (String(rid).startsWith('external-')) continue; // external 闸有独立升级链（v160 R4 对账）
      if (!escalateMs || escalateMs <= 0) continue; // 滞留升级本身退役/关闭时只剩临时放行通道
      if (now - holdAt < escalateMs) continue;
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

  /** 回执闸清单（queue 快照消费：页面显示哪台机卡在「等待取件回执」）
   *  v240：补 holdAt（挂闸毫秒时刻）——观察台队列总览的「已等 Xh」自 v168 E-4 起就是死码（前端读 holdAt、
   *  这里从不回）；流水线直出倒计时同源。无记录=null（前端不算闸龄，不编数） */
  proto.listReceiptHold = function () {
    return [...this.receiptHold.entries()].map(([printerId, recordId]) => ({
      printerId, recordId,
      holdAt: Number(this.receiptHoldAt && this.receiptHoldAt.get(printerId)) > 0 ? this.receiptHoldAt.get(printerId) : null,
    }));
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
    // v197：码随档落盘——承诺有效期 24h，服务在 24h 内重启是常态，码丢了申请人的
    // DM 凭证就作废（001 实案：码随重启丢失 → 闸摘不掉 → 单无限卡死）
    this.persistState();
    return { code, expiresInHours: Math.round(PICKUP_CODE_TTL_MS / 3600000) };
  };

  /**
   * 取件码按单反查（v177 页内展示批）：返回 {code, expiresAt} 或 null——一单一码，
   * 过期/已消费即查无。调用纪律：码=一次性强确认凭证（skipVisual 直摘），路由层
   * 只对申请人本人与 reviewer/admin 透出（/api/dispatch/queue 全员可读，码绝不进那里）。
   */
  proto.getPickupCodeFor = function (recordId) {
    const now = Date.now();
    for (const [c, v] of this.pickupCodes) {
      if (v.expiresAt < now) { this.pickupCodes.delete(c); continue; }
      if (v.recordId === recordId) return { code: c, expiresAt: v.expiresAt };
    }
    return null;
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
    // 取件码=申请人本人 DM 回码（强确认），直摘不进视觉核对（v125c：async 化后必须 await，否则 ack.held 读 Promise 恒 falsy）
    // v240：带上码绑定的 printerId（优先摘该机的闸，见 acknowledgeReceipt）
    const ack = await this.acknowledgeReceipt(entry.recordId, { skipVisual: true, printerId: entry.printerId });
    // 清机端残留（完成弹窗/故障位）：清理失败只记日志——回执成功是主目标
    // v240 审查修复（分发工位 P2）：只有真摘了闸（ack.held）才清机——迟到/错机的码 ack.held=false 时
    // 机器可能正在打新单，不得对工作中的机器发清屏指令
    let cleaned = null;
    if (ack.held) {
      try {
        const pid = Number.isFinite(Number(entry.printerId)) ? Number(entry.printerId) : entry.printerId;
        cleaned = await printerManager.cleanPrintErrorOnPrinter(pid);
      } catch (err) {
        console.warn('[分发] 取件后清机端状态失败:', err.message);
        cleaned = { error: err.message };
      }
    } else cleaned = { skipped: '无闸可摘（迟到码/闸已换）——不清机' };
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
  /**
   * v215（曼波 12-24 令「耗材标签状态应当与耗材存在状态同步，有发现某槽被取出就洗掉
   * 特种和标记」）：特种槽同步巡检——特种标记是我们叠在机端料位上的**人工覆盖层**，
   * 机端把丝取出后覆盖层不会自己消失（空槽顶着特种标记：新材料进场会被隔离、标记护着
   * 空槽没有意义）。判定信号=机端该槽 type 已空（与 candidateTrays「type 非空才可见」
   * 同口径）。护栏：
   *   ①只信新鲜报文（stateStale 机不判定——断链不洗配置）
   *   ②槽不在报文里（AMS 单元离线/缺报文）不判定——缺报文≠取出
   *   ③连续 2 个巡检周期都空才洗（10min 节奏≈20min——防 AMS 瞬断假空）
   * 洗的动作=specialSlotsStore 去掉该槽 + plaza 留痕。
   */
  proto.sweepSpecialSlotSync = function () {
    const store = require('../specialSlotsStore');
    const plaza = require('../plaza');
    if (!this._specialEmptySeen) this._specialEmptySeen = new Map();
    for (const [name, slots] of Object.entries(store.all())) {
      if (!Array.isArray(slots) || !slots.length) continue;
      const st = printerManager.getApiStates().find((p) => p.name === name);
      if (!st || st.stateStale) continue; // ①断链不判定
      for (const slot of [...slots]) {
        const tray = (st.ams || []).find((t) => t.slot === slot);
        if (!tray) continue; // ②槽不在报文=AMS 离线，不判定
        const key = name + '/' + slot;
        if (String(tray.type || '').trim()) {
          this._specialEmptySeen.delete(key); // 有料：清确认计数
          continue;
        }
        // type 空=丝被取出（与「type 非空才可见」同口径）
        const seen = this._specialEmptySeen.get(key) || 0;
        if (seen + 1 >= 2) {
          this._specialEmptySeen.delete(key);
          store.set(name, slots.filter((s) => s !== slot));
          plaza.append({ event: '特种槽同步', title: `${name} 的「${slot}」已无料（连续两轮确认）——特种标记自动洗掉，槽位恢复普通匹配` });
          console.log(`[特种槽同步] ${name} ${slot} 已空——特种标记洗掉`);
        } else {
          this._specialEmptySeen.set(key, seen + 1);
          console.log(`[特种槽同步] ${name} ${slot} 本轮空（${seen + 1}/2）——下轮确认后洗标记`);
        }
      }
    }
  };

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

  /**
   * 恢复链源文件自检（v194 放弃池恢复批，R20261219-008 躺单实证）：
   * local 源任务的 filePath 缺失 / 指向的文件不存在（历史单缺键、保留期清理后路径
   * 悬挂、运维误删）时，按单据 fileSize+扩展名+文件头三重校验在 UPLOAD_DIR 定位
   * **唯一**副本——命中修复 task.filePath 并落单据轨迹；未命中/歧义抛人话错误
   * （而不是让恢复跑到分发深处炸裸 ENOENT）。
   * ⚠ 只在 manualDispatch（人工恢复/直发）调用：自动入队链（approveReservation）的
   * 文件是提交口刚落盘的，readdir 扫描纯属浪费；自动重试链的前置闸在 dispatcher.js
   * （「任务缺少本地文件路径」），不属本域——历史缺路径单的出口就是这里+重新提交。
   * approval/mirror 遗留源不走本地定位：其 recordId 不在预约库，没有 fileSize 凭证，
   * 只比文件名尺寸就是瞎猜（硬纪律：无内容凭证不定位）。
   */
  proto._ensureTaskLocalSourceFile = function (task) {
    if (!isLocalTask(task)) return;
    const declared = String(task.filePath || '');
    if (declared && fs.existsSync(declared)) return; // 文件在——无事可做（绝大多数单）
    const rec = reservationStore.get(task.recordId);
    const located = locateLocalCopy({
      fileName: task.fileName,
      fileSize: rec ? rec.fileSize : undefined,
      uploadDir: reservationStore.UPLOAD_DIR,
    });
    if (!located.ok) {
      throw new Error(
        `「${task.fileName || task.recordId}」的本地源文件不可用（${declared ? `原路径文件已不存在：${declared}` : '任务未记录文件路径'}），` +
        `按「单据字节数+扩展名+文件头」内容级校验定位本地副本失败：${located.message}——` +
        `请申请人取消该单后重新提交，或人工核对源文件后运维台恢复`
      );
    }
    console.log(`[分发] ${task.recordId} 源文件定位修复：${declared || '(无路径)'} → ${located.path}（尺寸+扩展名+文件头三重校验唯一命中，v194）`);
    task.filePath = located.path;
    storeSafe(() => reservationStore.appendHistory(task.recordId,
      `源文件路径修复：${declared ? `原路径（${declared}）文件不存在` : '单据未记录文件路径'}，按单据尺寸（${rec ? rec.fileSize : '?'} 字节）+扩展名+文件头校验定位本地副本 ${located.path}`), 'source-relocate');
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
        // 未切片文件闸（2026-10-06）退役改道（v187，曼波令「自切片产物通吃所有机型」）：
        // 旧闸顾虑「人工恢复 stl/step 会打裸文件」——恢复实际走 enqueue→dispatchLocked，
        // 那里 isUnslicedFileName 触发 autoSlice.ensureSliced（拓竹/闪铸档 v187 全支持），
        // 裸文件永不上机。闸退役为放行；「打裸文件」防线由分发链 autoSliced+无刀轨
        // fail-closed（dispatcher v100 闸）承担，且放弃池模型直投单（008-010 型）恢复不再被挡。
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
    // 闪铸、闪铸 gcode 打到拓竹都是废件。内嵌机型优先，扩展名兜底。
    // v187：未切片模型（stl/step）**与工程 3mf** 豁免——两者切片前无固有品牌，分发/直发
    // 时刻按目标机型现场切片（拓竹/闪铸各自 Orca 档）；切片产物仍硬拦（打废件防线不动）。
    // v187 出单核查 P1-2：工程 3mf 判定统一走 pure.isEngineeringTask（谓词不等价死单）。
    {
      const fileBrand = brandForFileWithMeta(task.fileName, task.machineModel);
      const targetBrand = printerManager.brandOf(printer.model) || 'bambu';
      const brandExempt = isUnslicedFileName(task.fileName || '') || isEngineeringTask(task);
      if (!brandExempt && fileBrand !== targetBrand) {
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

    // v194 源文件自检：恢复/直发在本机自动开打的，文件必须真实可读——人工上传分支
    // （上方 manualOnly）不依赖本地文件已提前 return，此处兜「缺路径/文件丢失」的历史单
    this._ensureTaskLocalSourceFile(task);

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

  // v176 二拆接线：视觉判定链域挂回同一 proto（方法体迁 visual-chain.js，调用点零改动——
  // sweepVisualPending/_snapWithLight/_snapBestView/_recheckWithLift 等经原型对本文件可见）
  require('./visual-chain').installVisualChain(proto, { storeSafe, notifyUserDm });
}

module.exports = { installAcceptance };
