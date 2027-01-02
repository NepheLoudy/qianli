/**
 * dispatcher 视觉判定链域（v176 二拆，2026-12-11——v163 蓝图留档的 acceptance 二拆落地）：
 * 从 acceptance.js 迁出的视觉采集/判定/复核方法群——带灯快照（_snapWithLight/_snapBestView）、
 * 低位板软复审（_lowBedSoftRetry/_recheckWithLift）、床回中（_bedRecenterIfEligible）、
 * 基准亮度缓存与守卫（_baselineLumaCached/_hasBaselineLuma/_guardBaselineCapture/
 * _setBaselineCandidate）、视觉待核巡检（sweepVisualPending）。
 * installVisualChain 原型挂载（同 acceptance.js/external.js 模式）：方法体与原文件逐字
 * 对齐——仅迁移必需改动：内联 require 相对路径不变（与 acceptance.js 同目录），storeSafe/notifyUserDm
 * 经 helpers 注入。this 语义不变（运行时指向 Dispatcher 实例），acceptance 内调用点零改动
 * （原型挂载后同一 proto，方法可见性跨文件成立）。
 * 切分线：_snapWithLight 起、_recheckWithLift 止（v163 蓝图钉死），sweepVisualPending 同域
 * 顺迁（消费的 pending 记录全由本域方法产生——域内闭环）。
 */
const fs = require('fs');
const printerManager = require('../../printer/manager');
const plaza = require('../plaza');
const reservationStore = require('../reservationStore');
// v195 升板配置单一真源：两处抬升逻辑（_snapBestView/_recheckWithLift）共用一份
// 方向/步长/步数解析——H2D 12-21 生产实测负方向标定落 lift-config.js，此处零常量
const { resolveLiftPlan } = require('./lift-config');

function installVisualChain(proto, helpers = {}) {
  const { storeSafe, notifyUserDm } = helpers;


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
              // v241（B 域审查 P0-A 收口）：veto 帧（细网格/板位/diff-conflict 否决，empty=null+ veto）
              // 此前被本条件丢弃——像素判定存活，若像素 diffPct≤1.5% 走 185 行像素判空直摘，
              // 小体积细网格簇（≈1.2% 像素）恰在其下 = v218 白环否决在复查链失效放行。
              // 否决线也是明确结论：veto 存在时同样采纳 V2（empty=null 下游不摘闸=保持待核）
              if (v2.empty !== null || v2.veto) {
                verdict = { ...v2, diffPct: (v2.features && v2.features.pixelDiff) ?? verdict.diffPct };
                pixelVerdict = false; // v171a：V2 明确结论顶掉像素判定——候选资格恢复
                if (v2.veto && v2.empty === null) {
                  console.warn(`[分发] 复查差分否决线命中（veto=${v2.veto}）——像素 fallback 不参与本轮，闸保持待核`);
                }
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
            //
            // v198（12-21 A5P 001 实案）：**区分 cautious 来源**——本征判空附带的 cautious
            // 是「证据明确但首次落地」的仪式性标记（板面状态已可信），拖进二连会让可信结论
            // 变成 60 分钟等待（001：板面实拍干净、本征稳定判空，却因 cautious 恒附带
            // 反复二连，单据无限期卡死）。**漂移 cautious**（像素大变=结论不可信）仍必须二连。
            // 判定：verdict.cautiousSource === 'intrinsic' → 本征来源，一轮即摘；
            // 其余 cautious（像素漂移/软复审视野不全）→ 保持二连不变。
            const intrinsicCautious = verdict.cautiousSource === 'intrinsic';
            p.cautiousStreak = (p.cautiousStreak || 0) + 1;
            if (intrinsicCautious) {
              // 本征来源：板面状态可信（核心区无强梯度/无聚集/无暗件压行 + 亮块离群检测），
              // cautious 仅为仪式性标记 —— 轮次二连没有额外信息增益，直接按可信判空摘闸。
              // 保守性仍保：①门态护栏（doorOpen）已在上面拦下开舱帧；②本征判空前提
              // 本身已排除暗件压行/聚集/强梯度；③摘闸帧不进基准候选（不锚定噪声基态）。
              if (this.receiptHold.get(Number(p.printerId)) !== recordId) {
                console.warn(`[分发] 视觉重判回调时闸已非本单（${recordId}）——放弃自动放行`);
                return;
              }
              this._gateClear(p.printerId); // v165：六闸原子摘
              this.trigger('receipt-ack');
              console.log(`[分发] ✅ 视觉重判本征判空：${recordId}（${verdict.note}）——本征来源谨慎标记（板面状态可信）一轮即摘闸放行`);
              plaza.append({ event: '视觉取件确认', title: `${p.printerName} 本征判定板面干净——取件闸自动放行` });
              storeSafe(() => reservationStore.appendHistory(recordId,
                `视觉复查本征判定板面已清——取件闸自动放行，队列继续`, { type: 'visual-round', data: { verdict: 'empty', source: 'intrinsic' } }), 'visual-recheck-history');
              return;
            }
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


// ============ 视觉采集与判定工具群（v139-v158 迭代沉淀） ============

  /**
   * v139 带灯快照（曼波令「识别流程必触发：开灯-拍照-关灯」）：
   * 开腔灯 → 等 1.5s 曝光稳定 → 拍照 → 关灯（finally，拍照抛错也关）。
   * 拓竹系才执行灯控（闪铸无灯控接口 fail-open 照拍）；开灯失败照拍不阻塞。
   * busy 标记期间 30min 巡检不碰该机灯（不打架核心）。
   */
  proto._snapWithLight = async function (printerId, printerName, tag) {
    const fleet = printerManager.getApiStates().find((p) => String(p.id) === String(printerId)) || {};
    // v240：getApiStates（API DTO）已剥凭证——拍照认证字段从内部口径原始对象取，不走 DTO
    const fleetRaw = printerManager.getPrinterState(fleet.id) || {};
    const shoot = () => require('../cameraSnapshots').snapshot(
      // v194：id 必传——闪铸拍照改走本地代理（/api/printers/<id>/camera/mjpeg），
      // 缺 id 时 flashforgeSnapInput 直接 fail-closed 拒拍（不再直连 8080）
      { id: fleet.id, name: printerName, host: fleet.host, accessCode: fleetRaw.accessCode, camera: fleet.camera, brand: fleet.brand },
      `${tag}-${Date.now().toString(36)}`,
      printerManager.getClient(printerId),
    );
    // v179（曼波令「避免曝光问题」）：闪铸不再直拍短路——flashforge lightControl_cmd 协议
    // 层存在（flashforge.js:403「5M Pro 内置 LED」）而视觉链原注释「闪铸无灯控」与实现不符，
    // 黑帧/过曝护栏对 A5P/C5P 整机失效（luma 检查全在 bambu 分支内）。统一走灯控路径：
    // manager.lightControlOnPrinter 不过品牌闸，闪铸开灯失败照拍（既有 catch fail-open）。
    // 闪铸灯态无报文回读，30min 灯巡检暂不覆盖闪铸（关灯由本函数 finally 兜底）——记档。
    this._visualLightBusy.add(printerId);
    let lit = false;
    try {
      await printerManager.lightControlOnPrinter(printerId, true, 'chamber_light');
      lit = true;
      await new Promise((r) => setTimeout(r, fleet.brand === 'bambu' ? 1500 : 1200)); // 曝光稳定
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
        // v179：过曝上界逐机覆盖（205=A1mini 开灯炸白实案标定值；X1C 曝光补偿 63-75/
        // H2D 107-127 直接套全局值方向虽对但精度缺失）——MODEL 键（英文稳定）优先。
        const modelKey = String(fleet.model || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
        const OVER_LIMIT = Number(
          process.env[`VISUAL_OVERLUMA_MODEL_${modelKey}`]
          || process.env.VISUAL_OVERLUMA
          || 205,
        );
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
  /** A1/A1 mini（Y 轴滑动床）机型判定（v179 抽公共：升板链回中优先复用） */
  proto._isBedMover = function (st) {
    const s = st || {};
    const model = String(s.model || '');
    return s.brand === 'bambu' && /a1/i.test(model) && !/(x1|p1)/i.test(model);
  };

  /** 床回中执行体（v179 自 _bedRecenterIfEligible 抽出）：30min 节流保留（防重复 G28），
   *  pixelDiff 门槛只在防御性入口（cautious/灰区）判——升板链入口（纯 lowBed）直接调本方法。
   *  回中是曼波点名策略「a1mini 要回中」的主通道：Y 滑动床被推离时抬 Z 无效，G28 才是正解。 */
  proto._bedRecenterNow = async function (printerId, printerName, reason) {
    try {
      const st = printerManager.getApiStates().find((p) => String(p.id) === String(printerId)) || {};
      if (!this._isBedMover(st)) return false;
      if (!printerManager.canJogMachine(st.gcodeState)) return false;
      const now = Date.now();
      if (!this._bedRecenterAt) this._bedRecenterAt = new Map();
      const last = this._bedRecenterAt.get(String(printerId)) || 0;
      if (now - last < 30 * 60 * 1000) return false;
      this._bedRecenterAt.set(String(printerId), now);
      console.warn(`[视觉] ${printerName} ${reason}——空闲态自动床回中（G28 home），25s 后重拍重判`);
      plaza.append({ event: '床回中', title: `${printerName} ${reason}——已自动床回中（G28）` });
      await printerManager.homeOnPrinter(printerId);
      await new Promise((r) => setTimeout(r, 25000)); // homing 动作+报文稳定
      console.log(`[视觉] ${printerName} 床回中完成——重拍重判`);
      return true;
    } catch (err) {
      console.warn(`[视觉] ${printerName} 床回中失败（原路继续）：${err.message}`);
      return false;
    }
  };

  proto._bedRecenterIfEligible = async function (printerId, printerName, pixelDiff) {
    const diff = Number(pixelDiff) || 0;
    if (diff < Number(process.env.VISUAL_BED_RECENTER_DIFF || 40)) return false;
    const st = printerManager.getApiStates().find((p) => String(p.id) === String(printerId)) || {};
    if (!this._isBedMover(st)) return false;
    return this._bedRecenterNow(printerId, printerName, `构图剧变（pixelDiff ${diff}%≥40，疑似床板被推离中位）`);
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
  /**
   * v180 轮3 基准老化治理闭环（曼波令「避免拆东墙补西墙」——基准老化是差分链假阳性的
   * 放大器，216h 老基准实案：H2D 玻璃透光帧整帧重构假有件）：摘闸成功后若基准超龄
   * （aged>72h，baselineFeatures 标记）→ 异步「顺手重采」——此刻板面刚被视觉确认板空，
   * 是全帧库最干净的重采窗口。守卫链（暗帧/带件/cautious 拒）全跑，失败只日志不阻塞
   * 摘闸主链。v171w 退役的「候选复核入库」闭环以更简单的形态重启（无队列态，摘闸即采）。
   */
  proto._rebaselineIfAged = async function (printerId, printerName) {
    try {
      const ve = require('../visualEvidence');
      if (!ve.hasBaseline(printerName)) return; // 首采走标准端点，不在此处理
      const base = await ve.baselineFeatures(printerName);
      if (!base) return;
      // v221：触发条件加一条**协议维度**（与超龄并列，任一命中即重采）——基准的拍摄协议与
      // 该机当前升板计划不一致（含无 provenance 的历史基准）= 构图不可比。曼波 12-26
      // 「基准问题不应该是时间维度问题，z 轴不同应当依靠 Z 轴调整来保证一致性」。
      const fleetNow = printerManager.getApiStates().find((p) => String(p.id) === String(printerId)) || {};
      const planStale = ve.baselineProvenanceStale(printerName, resolveLiftPlan(fleetNow));
      if (!base.aged && !planStale) return;
      if (planStale) console.log(`[基准治理] ${printerName} 基准拍摄协议与当前不一致（${ve.readBaselineProvenance(printerName) ? ve.readBaselineProvenance(printerName).plan : '无 provenance'} ≠ ${ve.liftPlanKey(resolveLiftPlan(fleetNow))}）——摘闸板空窗口重采`);
      const snap = await this._snapBestView(printerId, printerName, 'rebaseline');
      if (!snap.ok) { console.warn(`[基准治理] ${printerName} 重采拍照失败（下轮摘闸再试）：${snap.error}`); return; }
      const guard = await this._guardBaselineCapture(printerName, snap.path, null, { printerId }).catch(() => ({ ok: false, reason: '守卫链异常' }));
      if (!guard.ok) { console.warn(`[基准治理] ${printerName} 守卫拒收（不覆盖老基准——下轮再试）：${guard.reason}`); return; }
      const { saved } = this._commitBaseline(printerName, snap.path);
      // v200：基准与板位档案同帧同源（板在这两拍之间动过 → 档案与基准描述的不是同一状态）
      await this._writeBedProfile(printerName, snap.path, { source: 'auto-rebaseline' });
      plaza.append({ event: '基准自动重采', title: `🔄 ${printerName} 基准超龄，摘闸时板面刚确认板空——已自动重采新基准（守卫链全过）` });
      console.log(`[基准治理] ✅ ${printerName} 基准已自动重采 → ${saved}（老化放大器根治）`);
    } catch (err) {
      console.warn(`[基准治理] ${printerName} 重采失败（不阻塞）：${err.message}`);
    }
  };

  /**
   * v229（2026-12-28 H2D 全量校准后定高构图漂移实案，曼波「板面是不是太高了，为什么系统
   * 没有处理 z 轴」）：全量校准（auto_cali_for_user_param.gcode）结束后机器 Z 停在非标准
   * 高度——定高拍摄是从当前静止位起的相对位移（G1 Z−40×N），起点一变整帧构图就漂
   * （12-28 H2D 校准后板面 19 列/171 块 vs 基准 11 列/99 块 → 空板本征假阳性「有件」→
   * 取件闸摘不掉/卡单）。Bambu 状态报文无 Z 坐标字段可读（没法闭环比对绝对高度），
   * 唯一确定性归一化=G28 归零：校准结束（板面必为空——校准本身要求空板）且机静止、
   * 无在册任务接手时自动 G28，让后续定高拍摄从归位起点走，与空板基准同构。
   * 注意：只在「校准件收尾」这一个安全窗口归零——普通验收时板上有件/高件，绝不能 G28
   * （探针归零可能撞件）；普通拍摄仍走既有定高协议。
   */
  proto._restoreZAfterCalibration = async function (printer) {
    const pid = Number(printer && printer.id);
    const name = (printer && printer.name) || `printer=${pid}`;
    if (!Number.isFinite(pid)) return;
    if (String((printer && printer.brand) || '') !== 'bambu') return;
    const delayMs = Number(process.env.VISUAL_POST_CALI_HOME_DELAY_MS || 4000);
    await new Promise((r) => setTimeout(r, delayMs));
    try {
      const st = printerManager.getPrinterState(pid) || {};
      const gc = String(st.gcodeState || '').toUpperCase();
      if (!['IDLE', 'FINISH', 'FAILED'].includes(gc)) {
        console.log(`[视觉] ${name} 校准后自动归零跳过：当前态 ${gc || '?'} 非静止（可能有新任务接手）`);
        return;
      }
      if (this.printing && this.printing.has(pid)) return;
      if (this.externalBusy && this.externalBusy.has(pid)) return;
      await printerManager.homeOnPrinter(pid);
      if (typeof this._zResidualSet === 'function') this._zResidualSet(pid, 0); // 归零即清 Z 残留账
      console.log(`[视觉] ${name} 系统校准完成——已自动归零（G28）复位 Z 起点，定高拍摄构图与空板基准同构`);
      try {
        plaza.append({ event: '校准归零', title: `🔧 ${name} 全量校准完成——已自动归零复位 Z（G28），视觉定高拍摄恢复与基准同高` });
      } catch { /* plaza 失败不阻塞 */ }
    } catch (err) {
      console.warn(`[视觉] ${name} 校准后自动归零失败（不阻塞；下次定高拍摄前可人工归零）：${err.message}`);
    }
  };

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
    // ②b v216（12-24 H2D 基准污染 P0 实案：白环件被「判空→自动重采」写进空板基准——
    // 此后所有差分判定「当前 vs 基准」都是环 vs 环=无变化=判空，005 直接打在件上）：
    // **基准入库追加无参照本征交叉验证**——差分判定的可信度依赖基准本身没被污染，
    // 而重采恰恰是基准可能被污染的时刻（上一轮误判空的帧就是带着件的）→ 差分自证不可用。
    // 无参照本征判定不依赖基准（v172），是唯一独立证据源：本征置信「空」才准入库；
    // 本征「有件」或「灰区」一律拒（灰区拒收的代价=基准老化不自动刷新，可手动补采；
    // 污染的代价=整条差分链致盲+件上打件——两害相权）。force 口同样不可跳（②同款）。
    try {
      // v221：本征交叉验证按机型行裁剪（与主判定链 analyzeBedPlateV2 同口径传 printerName）
      // ——此前不传，H2D/C5P 的背景行未剔除，空板更难置信
      const intrinsic = await require('../visualIntrinsic').analyzeBedIntrinsic(snapPath, { printerName });
      if (intrinsic.empty !== true) {
        const hot = intrinsic.features && intrinsic.features.hotE15 != null ? `hotE15=${intrinsic.features.hotE15}` : '';
        return reject(`本征交叉验证未置信板空（empty=${intrinsic.empty}${hot ? '，' + hot : ''}——${String(intrinsic.note || '').slice(0, 80)}）——基准污染防线（v216）：差分自证不可用，本征不置信不入库`);
      }
    } catch (err) {
      return reject(`本征交叉验证异常（${err.message}）——fail-closed 不入库`);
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
   *
   * v200：**同帧同源写板位档案**——基准照与板位档案必须是同一帧的两份产物：
   * 基准照给「像素/特征参照」，板位档案给「板面在画面里的几何」；分两次采会漂
   * （板在这两拍之间动过 → 档案与基准描述的不是同一状态 → 板位闸误判）。
   * @returns {{saved:string, prevMtime:number|null, bedProfile:object|null}} 入库路径+旧基准 mtime+板位档案
   */
  proto._commitBaseline = function (printerName, snapPath, extra = {}) {
    const ve = require('../visualEvidence');
    let prevMtime = null;
    try { prevMtime = fs.statSync(ve.baselinePath(printerName)).mtimeMs; } catch { prevMtime = null; }
    const saved = ve.saveBaseline(printerName, fs.readFileSync(snapPath));
    // v221：基准拍摄协议随档（provenance）——基准可比性取决于「与验收同 Z（同拍摄协议）」
    // 而非拍了多久（曼波 12-26 doctrine）。协议键=该机升板计划（定高机 dir/步长/步数，
    // 非定高机=首拍原位）；_rebaselineIfAged 据此判断「协议已变 → 基准不可比 → 重采」。
    try {
      const fleet = printerManager.getApiStates().find((p) => p.name === printerName) || {};
      const plan = resolveLiftPlan(fleet);
      ve.writeBaselineProvenance(printerName, {
        plan: ve.liftPlanKey(plan), planDesc: plan.desc, calibrated: plan.calibrated === true,
        frame: path.basename(snapPath), source: extra.source || null,
      });
    } catch (err) { console.warn(`[基准治理] ${printerName} provenance 写入失败（不影响基准入库）: ${err.message}`); }
    return { saved, prevMtime };
  };

  /**
   * v200 板位档案写入（与基准入库同帧调用；也可独立标定）
   * @param {string} printerName
   * @param {string} snapPath 快照路径（板位几何取自这一帧）
   * @returns {Promise<object|null>} 档案内容（定位失败= null）
   */
  proto._writeBedProfile = async function (printerName, snapPath, extra = {}) {
    try {
      const ve = require('../visualEvidence');
      const bed = await ve.bedGeometry(snapPath);
      if (!bed) {
        console.warn(`[视觉] ${printerName} 板位档案写入失败：板面定位失败（该帧画面无足够均质区域）`);
        return null;
      }
      const mod = require('../bedProfile');
      const profile = mod.writeBedProfile(printerName, bed, { source: snapPath, ...extra });
      if (profile) {
        console.log(`[视觉] ${printerName} 板位档案已写：bbox 行 ${profile.bed.minR}-${profile.bed.maxR} 列 ${profile.bed.minC}-${profile.bed.maxC}（${profile.bed.blocks} 块，网格 ${profile.bed.cols}×${profile.bed.rows}）`);
      }
      return profile;
    } catch (err) {
      console.warn(`[视觉] ${printerName} 板位档案写入异常：${err.message}`);
      return null;
    }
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
    // v241（A 域审查 #6）日志诚实化：唯一消费者 sweepBaselineCandidate 已在 v241 前注销
    // （dispatcher start 定时器注释掉，生产零调用）——「复核窗后现拍确认才入基准库」
    // 当前并不发生，候选仅留痕不消费；复核器重挂（v242 候选）前不得再承诺自动重采
    console.log(`[分发] 候选基准留痕：${printerName}（${snapPath}）——复核器未接线，仅落档不消费（不自动入基准库）`);
  };

  /**
   * v195 分步归位执行体（_snapBestView/_recheckWithLift 共用）：按 |movePerStep| 分批
   * 反向回滚，返回**剩余未归位位移**（带符号）。失败即停保进度——半途回滚中断后重试
   * 只回剩余量，绝不超回。分批原因：client.moveAxis 单发 ≤100mm 上限，3 步×40=120mm
   * 一发归位必被拒（throw）→ 归位失败留 Z 残留；分批即「抬 N 步回 N 步，方向取反」。
   */
  proto._returnLiftedZSteps = async function (printerId, printerName, remaining, plan) {
    let left = Number(remaining) || 0;
    const chunk = Math.abs(plan.movePerStep) || 40;
    while (left !== 0) {
      const mv = -Math.sign(left) * Math.min(Math.abs(left), chunk); // 方向取反、按步回滚
      try {
        await printerManager.moveAxisOnPrinter(printerId, 'Z', mv);
        left += mv;
      } catch (err) {
        console.warn(`[视觉] ${printerName} Z 分步归位失败（本步 ${mv}mm，仍偏 ${left}mm 未回）：${err.message}`);
        return left;
      }
    }
    return 0;
  };

  /**
   * v195 升板归位总控（单一真源——两处抬升逻辑共用；v179 归位加固语义随迁至此）：
   * 抬了多少回多少（方向取反）；归位失败醒目日志 + 滑动床 G28 绝对归位兜底。
   * @returns {Promise<boolean>} 是否完全归位（false=有残留，下次开打自动回零兜底）
   */
  proto._returnLiftZ = async function (printerId, printerName, liftedMm, plan, printer) {
    if (!liftedMm) return true;
    let remaining = liftedMm; // 剩余未归位位移（带符号；负方向升板时 liftedMm<0，归位=+）
    // v179：归位加固——重试 1 次，仍失败且滑动床机型走 G28 绝对归位兜底（A1 床回中
    // =归位同语义）；非滑动床保留「下次开打自动回零」既有兜底
    let homed = false;
    for (let i = 0; i < 2 && !homed; i++) {
      remaining = await this._returnLiftedZSteps(printerId, printerName, remaining, plan);
      if (remaining === 0) {
        homed = true;
        console.log(`[视觉] ${printerName} Z 已归位（${-liftedMm}mm，${i ? '重试成功，' : ''}抬 ${plan.steps} 步回 ${plan.steps} 步方向取反）——升板闭环完成`);
      } else {
        console.warn(`[视觉] ${printerName} Z 归位未完成（第 ${i + 1} 次，仍偏 ${remaining}mm 未回滚）`);
      }
    }
    if (!homed && this._isBedMover(printer)) {
      try {
        await printerManager.homeOnPrinter(printerId);
        await new Promise((r) => setTimeout(r, 25000));
        console.warn(`[视觉] ${printerName} Z 归位两次失败——G28 全轴归零兜底完成（滑动床回中=归位）`);
        this._zResidualSet(printerId, 0); // v221：G28 已归零——残留账清
        return true;
      } catch (err) {
        console.warn(`[视觉] ${printerName} G28 兜底也失败（下次开打会自动回零）：${err.message}`);
        this._zResidualSet(printerId, remaining); // v221：G28 失败——按已知剩余量记账（Z 实际位置不确定，下次拍摄先尝试补归位）
        return false;
      }
    }
    if (!homed) {
      // 醒目日志（归位失败必须有人看得见）：残留偏移会留给下次开打回零兜底
      console.warn(`[视觉] ${printerName} ⚠ Z 归位失败（残留 ${remaining}mm，下次开打会自动回零）——升板未回位，开打首层前请留意`);
    }
    // v221：归位结果记账——成功清账 / 失败记剩余偏移（下次拍摄前 _settleZResidual 补归位）
    this._zResidualSet(printerId, homed ? 0 : remaining);
    return homed;
  };

  // ===== v221 Z 残留账本（曼波 12-26「z 轴不同应当依靠 Z 轴调整来保证一致性」）=====
  // 升板是相对位移（G91）：归位失败的剩余量若不记账，「定高拍摄」就从残留位起算——
  // 12-25 H2D 实案：残留 -40mm 后再抬满 120mm=实际 160mm，同一「满高」昨晚床顶到镜头前、
  // 今早正常，同一张空板对同一张基准差分结论相反（判有件/判空）。账本随 statePayload
  // 落盘；任务变迁（开打/回零由固件执行）即清账——jobEvent 钩子见 dispatcher.js。
  proto._zResidualMap = function () {
    if (!this._zResidual) this._zResidual = new Map();
    return this._zResidual;
  };
  /** 该机 Z 相对原位的剩余偏移（带符号；0=无残留） */
  proto._zResidualOf = function (printerId) {
    const v = Number(this._zResidualMap().get(Number(printerId)) || 0);
    return Number.isFinite(v) ? v : 0;
  };
  proto._zResidualSet = function (printerId, mm) {
    const pid = Number(printerId);
    if (mm) {
      this._zResidualMap().set(pid, Number(mm));
      console.warn(`[视觉] printer=${pid} Z 残留记账 ${mm}mm（下次拍摄前补归位；开打/回零即清账）`);
    } else {
      this._zResidualMap().delete(pid);
    }
    // 生产宿主=Dispatcher（有 persistState）；最小测试夹具只验机械位移协议时无此方法
    if (typeof this.persistState === 'function') this.persistState();
  };
  /**
   * 升板前补归位：把上次归位失败的剩余量补完（只是把失败的回滚做完，不引入新方向）。
   * @returns {Promise<boolean>} true=起点已恢复/无残留可继续；false=补归位失败——本次拍摄
   *   取消（不在未知 Z 上拍：判定帧高度不可控，差分/细网格全部失效）
   */
  proto._settleZResidual = async function (printerId, printerName, plan) {
    const left = this._zResidualOf(printerId);
    if (!left) return true;
    const rest = await this._returnLiftedZSteps(printerId, printerName, left, plan);
    if (rest === 0) {
      this._zResidualSet(printerId, 0);
      console.log(`[视觉] ${printerName} 上次归位残留 ${left}mm 已补归位——拍摄起点恢复`);
      await new Promise((r) => setTimeout(r, 1500));
      return true;
    }
    this._zResidualSet(printerId, rest);
    console.warn(`[视觉] ${printerName} Z 残留补归位失败（仍偏 ${rest}mm）——本次拍摄取消（不在未知 Z 上拍）`);
    return false;
  };

  /**
   * v155f 最完全值取图协议（曼波令「不可能是歪的，板子需要抬升/下降一下来取最完全值」）：
   * X1C/P1S 相机视角下板面只露底边（18%/25%）不是装机歪——是板位高度让板面沉出视野下缘。
   * 基准采集取「板面最完整帧」：首拍 → lowBed（板面 ROI 占比过小）→ 沿 _recheckWithLift
   * 同款协议升板每步重拍，取板面可见（非 lowBed）的帧，采完精确归位。
   * 基准与验收共用「lowBed→升板」协议（v153 验收侧已有），保证两侧取图同态。
   * v195：升板方向/步长/步数按机型配置（resolveLiftPlan 单一真源）——H2D 实证负方向
   * （正方向抬 160mm 画面不变、−120mm 床面入画），历史正方向机型行为不变。
   */
  proto._snapBestView = async function (printerId, printerName, tag) {
    const ve = require('../visualEvidence');
    // v217b（曼波 12-24「自动升板和 Z 轴一致化还是没有效果」）：标定机型**定高拍摄**——
    // 旧「抬到刚好可见就拍」让拍摄高度随可见时机浮动（12-23/24 实测 -80/-120 混用），
    // 基准与验收帧不同高=像素差污染判定（z 轴一致是采集不变量）。一致化唯一解=
    // 无条件抬满标定高度、在满高拍（H2D=-120mm 完整入画点；基准/验收两侧同高可比）。
    // 低 Z 首拍只作诊断不进判定；升板失败回落首拍路径（lowBed/灰区护栏在判定侧拦）。
    const printerPre = printerManager.getPrinterState(printerId)
      || printerManager.getApiStates().find((p) => String(p.id) === String(printerId)) || {};
    const planPre = resolveLiftPlan(printerPre);
    if (planPre.calibrated && printerPre.brand === 'bambu' && printerManager.canJogMachine(printerPre.gcodeState)) {
      // v221：定高拍摄前提=起点 Z 确定——上次归位残留先补归位，补不上不在未知 Z 上拍
      if (!(await this._settleZResidual(printerId, printerName, planPre))) {
        return { ok: false, error: 'Z 残留补归位失败（起点 Z 未知——取消本次拍摄，不在未知高度判定）' };
      }
      console.log(`[视觉] ${printerName} 定高拍摄（v217b）：无条件抬满 ${planPre.desc}——基准/验收同高可比`);
      let liftedMm = 0;
      let best = null;
      const candidates = []; // v233：定高多帧择优候选
      for (let i = 0; i < planPre.steps; i++) {
        try {
          await printerManager.moveAxisOnPrinter(printerId, 'Z', planPre.movePerStep);
          liftedMm += planPre.movePerStep;
          await new Promise((r) => setTimeout(r, 2500));
        } catch (err) {
          console.warn(`[视觉] ${printerName} Z 升板失败：${err.message}`);
          break;
        }
        const snapN = await this._snapWithLight(printerId, printerName, i === planPre.steps - 1 ? tag : `${tag}-lifted${liftedMm}`);
        if (snapN.ok) { best = snapN; candidates.push(snapN); }
      }
      // v233（2026-12-29 曼波「两个机子又卡视觉识别，为什么还没做好」——H2D 直接打印/不
      // 同高度件打完后静止 Z 不同 → 定高 −120 落点相对 12-26 基准整体漂移，差分 36%+细网格
      // 在空板上误报有件否决死循环）：不再盲取最后一帧——3 步各拍一帧，用**基准差分最小**
      // 的帧当判定帧（让「相对基准」选 Z，等于把拍摄高度闭环拉回基准构图；基线缺失/差分
      // 异常回退原最后帧口径，零改动）。板上有件时各帧与基准差都大，最小差帧仍选最对齐构
      // 图，判定侧照常拦有件。
      if (candidates.length && ve.hasBaseline(printerName)) {
        let minCost = Infinity;
        let picked = null;
        for (const c of candidates) {
          try {
            const cmp = await ve.compareWithBaseline(printerName, c.path);
            const d = Number(cmp.diffPct);
            if (Number.isFinite(d) && d < minCost) { minCost = d; picked = c; }
          } catch { /* 单帧差分失败忽略 */ }
        }
        if (picked && candidates.length > 1) {
          best = picked;
          console.log(`[视觉] ${printerName} 定高多帧择优：${candidates.length} 帧中取基准差分最小帧（diff=${minCost}%）→ ${String(picked.path || '').split(/[\\\\/]/).pop()}`);
        }
      }
      if (liftedMm !== 0) {
        await this._returnLiftZ(printerId, printerName, liftedMm, planPre, printerPre);
      }
      if (best) return best;
      console.warn(`[视觉] ${printerName} 定高拍摄升板全败——回落 Z0 首拍（判定侧护栏拦）`);
      const snapFall = await this._snapWithLight(printerId, printerName, tag);
      return snapFall;
    }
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
    const plan = resolveLiftPlan(printer); // v195 按机型取升板方向/步长/步数（单一真源）
    console.log(`[视觉] ${printerName} 首拍板面不可见（lowBed）——升板取最完全帧（${plan.desc}）`);
    let liftedMm = 0; // v195：带符号累计（负方向机型为负值），归位=-liftedMm 对称回滚
    let best = snap;
    for (let i = 0; i < plan.steps; i++) {
      const step = plan.movePerStep;
      try {
        await printerManager.moveAxisOnPrinter(printerId, 'Z', step);
        liftedMm += step;
        await new Promise((r) => setTimeout(r, 2500));
      } catch (err) {
        console.warn(`[视觉] ${printerName} Z 升板失败：${err.message}`);
        break;
      }
      const snapN = await this._snapWithLight(printerId, printerName, `${tag}-lifted${liftedMm}`);
      if (snapN.ok) best = snapN;
      let v2 = null;
      try { v2 = snapN.ok ? await ve.analyzeBedPlate(printerName, snapN.path) : null; } catch { v2 = null; }
      if (v2 && !v2.lowBed) {
        console.log(`[视觉] ${printerName} 升板 ${liftedMm}mm 后板面可见——取该帧`);
        break;
      }
    }
    // v195：归位判定改 liftedMm!==0（负方向机型 liftedMm<0，锚 >0 会让归位整体不触发
    // → Z 残留）；归位逻辑统一走 _returnLiftZ（分步回滚+重试+G28 兜底，两处共用）
    if (liftedMm !== 0) {
      await this._returnLiftZ(printerId, printerName, liftedMm, plan, printer);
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
    // v200：基准与板位档案同帧同源
    await this._writeBedProfile(name, snap.path, { source: 'candidate-recheck' });
    const ageDays = prevMtime ? Math.max(1, Math.round((Date.now() - prevMtime) / 86400000)) : null;
    this._baselineCandidate = null;
    this.persistState();
    console.log(`[分发] ✅ 候选基准复核通过：${name} 基准已自动更新（${saved}${ageDays ? `，旧基准 ${ageDays} 天` : ''}）——光照态随取件确认自然刷新`);
    plaza.append({ event: '基准复核', title: `${name} 基准自动更新${ageDays ? `（旧基准 ${ageDays} 天）` : ''}——取件确认触发候选、复核现拍确认干净后入库` });
  };

  /**
   * v137/v143b 梯度升板复审：板面不可见（lowBed）或无基准判有件（不可信）时——
   * 拓竹系 + canJogMachine 合法态（IDLE/FINISH/FAILED，打印中绝不抬）自动升板重拍。
   * v143b 曼波令「不要人工兜底，板子应该上抬」：每步重拍重判 lowBed，可见即正常判定。
   * @param preVerdict 调用方已判定的结果（跳过首拍直接抬）——null 则先拍首帧
   * @param forceLift 跳过 lowBed 检查强制抬（无基准判有件的不可信帧）
   */
  /**
   * v153 验收标准流程重构（曼波令「每一轮操作都带复合的 Z 轴抬升放回和灯光控制；
   * 先看能不能看到板底，抬升到刚好能看到——此时说明没有高件，不用担心高件撞顶；
   * 底板再做审查」）：
   *   ①首拍（带灯）：板面可见（非 lowBed）→ 直接判定返回（高件在视野里 = 本来就看得到）
   *   ②lowBed/无基准 forceLift → 按机型配置升板（v195：resolveLiftPlan 单一真源——
   *     默认正方向 40mm×2；H2D 生产标定负方向 40mm×3 共 120mm，12-21 实测 −120 床面
   *     完整入画、正方向无效）每步带灯重拍判 lowBed——抬到「刚好能看到板底」：可见即
   *     说明无高件挡视野，板底审查安全
   *   ③归位：抬了多少降多少（精确回滚，不留 Z 偏移给下次打印）——v195 走 _returnLiftZ
   *     分步回滚（moveAxis 单发 ≤100mm 上限，3 步累计 120mm 一发必被拒）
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
    const plan = resolveLiftPlan(printer); // v195 按机型取升板方向/步长/步数（单一真源）
    // v221：升板前补归位上次残留（起点不确定则不升——返回原判定，不把未知 Z 上的帧当证据）
    if (!(await this._settleZResidual(printerId, printerName, plan))) {
      console.warn(`[视觉] ${printerName} 升板复审取消：Z 残留补归位失败（起点 Z 未知）`);
      return { verdict, lifted: false, snapPath: null };
    }
    let liftedMm = 0; // v195：带符号累计（负方向机型为负值），归位=-liftedMm 对称回滚
    let finalVerdict = null;
    let finalSnapPath = null;
    // v217b 定高复审：标定机型（plan.calibrated）不在「板面可见」提前停——抬满标定
    // 高度在满高帧复审（与 _snapBestView 定高同口径；高度浮动=帧不可比，Z 一致化前提）。
    const liftFullHeight = plan.calibrated === true;
    // v179（曼波令「a1mini 要回中，不同机器的位移不一样」）：滑动床机型纯 lowBed 时
    // 抬 Z 无效（板+喷头整体上移，Y 偏移不解决）——先床回中（G28）再重拍，仍 lowBed
    // 才走抬 Z 链。30min 节流在 _bedRecenterNow 内。
    if (this._isBedMover(printer)) {
      const recentered = await this._bedRecenterNow(printerId, printerName, 'lowBed（板面占比过低，滑动床疑似被推离）');
      if (recentered) {
        const snapR = await this._snapWithLight(printerId, printerName, `${tag}-recentered`);
        if (snapR.ok) {
          let vR = null;
          try { vR = await ve.analyzeBedPlate(printerName, snapR.path); } catch { vR = null; }
          if (vR && !vR.lowBed) {
            console.log(`[视觉] ${printerName} 床回中后板面可见——取该帧（抬 Z 链跳过）：${vR.note}`);
            return { verdict: vR, lifted: false, recentered: true, snapPath: snapR.path };
          }
          if (vR) verdict = vR; // 回中后仍 lowBed——带着新帧判定走抬 Z 链
        }
      }
    }
    console.log(`[视觉] ${printerName} 板面不可见——升板复审（${plan.desc}）`);
    for (let i = 0; i < plan.steps; i++) {
      const step = plan.movePerStep; // v195：带符号步长（H2D 负方向=−40，历史机型=+40）
      try {
        await printerManager.moveAxisOnPrinter(printerId, 'Z', step);
        liftedMm += step;
        await new Promise((r) => setTimeout(r, 2500));
      } catch (err) {
        console.warn(`[视觉] ${printerName} Z 升板失败：${err.message}`);
        break;
      }
      let snapN = await this._snapWithLight(printerId, printerName, `${tag}-lifted${liftedMm}`);
      if (!snapN.ok) {
        // v179：单步重试一次（帧可能时序糊/流瞬断——v158b EOF 实案形态；Z 已动不浪费该步）
        await new Promise((r) => setTimeout(r, 1200));
        snapN = await this._snapWithLight(printerId, printerName, `${tag}-lifted${liftedMm}r`);
        if (!snapN.ok) { console.warn(`[视觉] ${printerName} 升板后重拍失败×2：${snapN.error}`); continue; }
      }
      let v2 = null;
      try { v2 = await ve.analyzeBedPlate(printerName, snapN.path); } catch { v2 = null; }
      if (v2 && !v2.lowBed) {
        finalVerdict = v2;
        finalSnapPath = snapN.path;
        console.log(`[视觉] ${printerName} 升板 ${liftedMm}mm 后板底可见（无高件挡视野）——复审：${v2.note}`);
        if (!liftFullHeight) break; // v217b：标定机不定高不停——抬满在满高帧复审
      }
    }
    // v195：归位判定改 liftedMm!==0（负方向机型 liftedMm<0，锚 >0 会让归位整体不触发
    // → Z 残留）；归位统一走 _returnLiftZ（分步回滚不超 moveAxis 100mm 上限+重试+G28 兜底）
    if (liftedMm !== 0) {
      await this._returnLiftZ(printerId, printerName, liftedMm, plan, printer);
    }
    // v158b P1-3 修复：返回复审帧路径——调用方基准自校准/取证必须用「判定所依据的那一帧」
    // （原实现只回 verdict，确认链把首拍低位帧存成基准 = v137 P1S 脏基准同款成因）
    if (finalVerdict) return { verdict: finalVerdict, lifted: true, liftedMm, snapPath: finalSnapPath };
    console.warn(`[视觉] ${printerName} 累计升板 ${liftedMm}mm 板面仍不可见——维持原判定下轮再试`);
    // v195：lifted 判定同步改 !==0（负方向抬升同样算「抬过」——bedUnseen 消费口径不变）
    return { verdict, lifted: liftedMm !== 0, liftedMm, snapPath: null };
  };

};

module.exports = { installVisualChain };

