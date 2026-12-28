/**
 * 交互状态机（v186）——「这个按钮按下去会发生什么」的单一真源。
 * 曼波令（2026-12-19）：「在交互界面直接加入状态机提示，比如指定 X1C 时 X1C 正在打，
 * 那么就会在选中时弹个通知警告弹窗（告诉你这个会要排队），把所有按钮可能的状态机都加入」。
 *
 * 纯函数、零依赖、零 IO：输入=页面已有的实时数据（/api/printers 机态 + /api/dispatch/queue
 * 队列），输出=结构化结局 { level, verdict, title, lines }。浏览器挂全局 StateMachine，
 * Node 侧 module.exports（test/state-machine-test.js 直接 require 断言；弹窗组件见
 * state-machine-ui.js）。
 *
 * 结局口径对齐后端事实源（改那边必须回看这里）：
 *   - 指定机滞留/排队分支：services/dispatch/matching.js matchPrinter「指定打印机」段
 *   - 候选硬条件（autoDispatch/空闲态集合/取件闸/存储熔断/外部占用）：同上 candidates
 *   - FAILED 静止残留判定：printer/manager.js canDispatchResidueFailed
 *   - 自动选机可选机态（cand ∪ busySame）：services/reservation.js approveReservation 自动分支
 *   - 机控状态门：printer/capabilities.js STATE_SETS（idleOnly/printOnly）+ routes/printers.js
 *
 * level：ok=立即成（不弹）｜info=知会（蓝）｜queue=会排队/会等（琥珀）｜warn=要人处理/有破坏性（橙）
 *        ｜block=做不了/必被拒（红）
 * verdict：now｜queue｜wait（等闸/等恢复）｜stall（滞留等人工）｜reject｜done｜noop
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.StateMachine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const LEVEL_RANK = { ok: 0, info: 1, queue: 2, warn: 3, block: 4 };
  const IDLE_STATUSES = ['空闲', '已完成'];
  // 镜像 printer/capabilities.js STATE_SETS（动机械门/闪铸直控门）
  const IDLE_ONLY_GCODE = ['IDLE', 'FINISH', 'FAILED'];
  const PRINT_GCODE = ['PRINTING', 'RUNNING', 'RESUME'];
  const PRINT_ONLY_GCODE = ['PRINTING', 'PAUSE']; // 镜像 capabilities.STATE_SETS.printOnly（闪铸直控门）
  // 自动选机（审批链机型学习选择器）能选中的机态：cand（空闲/静止残留/持闸·含人工闸——
  // v186 异源核查 P1-5：cand 的 holdHas 不区分闸前缀，manual- 空闲机同样进 cand 被选中排队）
  // ∪ busySame（打印中/暂停/FAILED 有在打痕迹/外部占用）。不在此集合的同型号机（失联/熔断/
  // 未开自动分发/准备中/其它报错）不进选机——候选全落在外面时选机失败转人工（单子停待审批）
  const PICKABLE = ['ready', 'failedResidue', 'held', 'heldManual', 'heldExternal', 'busy', 'paused', 'failedWait', 'externalBusy'];

  const ACTION_LABELS = {
    pause: '暂停', resume: '恢复', stop: '停止',
    home: '回原点', move: '轴移动', calibrate: '校准', unload: '退料', amsSwitch: '切槽进料',
    gcode: 'gcode 下发', printSdcard: 'SD 卡文件开打', clearError: '清除任务残留', deleteFile: '删除 SD 卡文件',
    ffSpeed: '闪铸速度', ffFan: '闪铸风扇', ffTemp: '闪铸温度',
  };

  function gs(p) { return String((p && p.gcodeState) || '').toUpperCase(); }
  function taskNo(t) { return (t && (t.applicationNo || t.recordId)) || ''; }
  function out(level, verdict, title, lines, extra) {
    return Object.assign({ level, verdict, title, lines: (lines || []).filter(Boolean) }, extra || {});
  }
  function fmtMin(m) {
    const n = Math.round(Number(m));
    if (!Number.isFinite(n) || n <= 0) return '';
    if (n < 60) return `${n} 分钟`;
    return `${Math.floor(n / 60)} 小时${n % 60 ? ` ${n % 60} 分` : ''}`;
  }

  /** /api/dispatch/queue 载荷 → 结局计算上下文（队列/在打/存储熔断/外部占用） */
  function makeContext(queueInfo) {
    const info = queueInfo || {};
    return {
      queue: Array.isArray(info.queue) ? info.queue.filter(Boolean) : [],
      printing: Array.isArray(info.printing) ? info.printing.filter(Boolean) : [],
      storageHoldIds: new Set((Array.isArray(info.storageHold) ? info.storageHold : []).map((h) => String(h.printerId))),
      externalBusy: Array.isArray(info.externalBusy) ? info.externalBusy.filter(Boolean) : [],
    };
  }

  // FAILED 静止残留（镜像 manager.canDispatchResidueFailed）：无在册任务 + 无在打痕迹
  function isResidueFailed(p) {
    if (p.activeTask) return false;
    if (!(Number(p.progress) > 0)) return true;
    return Number(p.nozzleTemp) < 50 && (p.nozzleTargetTemp == null || Number(p.nozzleTargetTemp) === 0);
  }

  /**
   * 机态分类（派单视角）。返回 { code, level, verdict, label }
   * code：ready｜failedResidue｜busy｜preparing｜paused｜externalBusy｜failedWait｜fault｜held｜
   *       heldExternal｜heldManual｜storage｜noAuto｜offline｜halfDead｜unknown｜missing
   */
  function classifyPrinter(p, ctx) {
    if (!p) return { code: 'missing', level: 'block', verdict: 'reject', label: '未登记' };
    const c = ctx || makeContext(null);
    if (p.stateStale) return { code: 'offline', level: 'warn', verdict: 'stall', label: '已失联' };
    if (p.halfDead) return { code: 'halfDead', level: 'warn', verdict: 'stall', label: '服务半死' };
    if (c.storageHoldIds.has(String(p.id))) return { code: 'storage', level: 'warn', verdict: 'stall', label: '存储熔断' };
    if (p.autoDispatch === false) return { code: 'noAuto', level: 'warn', verdict: 'stall', label: '未开自动分发' };
    if (p.receiptHold && p.receiptHold.recordId) {
      const rid = String(p.receiptHold.recordId);
      if (rid.indexOf('manual-') === 0) return { code: 'heldManual', level: 'warn', verdict: 'wait', label: '人工置闸' };
      if (rid.indexOf('external-') === 0) return { code: 'heldExternal', level: 'queue', verdict: 'wait', label: '等机端直打件清板' };
      return { code: 'held', level: 'queue', verdict: 'wait', label: '等取件' };
    }
    const g = gs(p);
    if (p.status === '故障') {
      if (g !== 'FAILED') return { code: 'fault', level: 'warn', verdict: 'stall', label: '报错中' };
      return isResidueFailed(p)
        ? { code: 'failedResidue', level: 'ok', verdict: 'now', label: '残留故障态（可顶掉）' }
        : { code: 'failedWait', level: 'queue', verdict: 'wait', label: '故障挂态' };
    }
    const ext = c.externalBusy.some((e) => String(e.printerId) === String(p.id));
    if (p.status === '打印中' || PRINT_GCODE.includes(g)) return { code: 'busy', level: 'queue', verdict: 'queue', label: '正在打印' };
    if (p.status === '暂停' || g === 'PAUSE') return { code: 'paused', level: 'queue', verdict: 'queue', label: '暂停中' };
    if (p.status === '准备中' || p.status === '切片中' || g === 'PREPARE' || g === 'SLICING') {
      return { code: 'preparing', level: 'queue', verdict: 'queue', label: '准备中' };
    }
    if (ext) return { code: 'externalBusy', level: 'queue', verdict: 'queue', label: '机端直打对账中' };
    if (IDLE_STATUSES.includes(p.status)) return { code: 'ready', level: 'ok', verdict: 'now', label: '空闲' };
    return { code: 'unknown', level: 'warn', verdict: 'stall', label: `状态「${p.status || '未知'}」` };
  }

  /** 等待时长估计：当前件剩余 + 前面各单预估（缺估计值时给已知部分的保守下界，全未知=null） */
  function estimateWait(cur, ahead) {
    let total = 0;
    if (cur) total += Math.max(0, Number(cur.remainingMinutes) || 0);
    for (const t of ahead) total += Math.max(0, Number(t.estMinutes) || 0);
    return total > 0 ? total : null;
  }

  /** 料位覆盖合并（v186 异源核查 P0-2）：materialCover 结果（服务端 pure.materialCover）
   *  喂进来后——不可信态加提示行；料不够把结局升为 block（分发层 err.rejection 必拒收） */
  function applyCover(o, cover, machineName) {
    if (!o || o.level === 'block' || !cover) return o;
    if (cover.trusted === false) {
      return Object.assign({}, o, {
        lines: ['该机料位状态暂不可信（失联或无料位信息）——材料覆盖未校验，分发时以实时料位为准'].concat(o.lines || []),
      });
    }
    if (cover.ok) return o;
    const have = (cover.usableTypes || []).join('、');
    return Object.assign({}, o, {
      level: 'block',
      verdict: 'reject',
      title: `${machineName || o.machine || ''} 当前料位没有「${(cover.missing || []).join('、')}」——分发时会按材料不匹配拒收`.trim(),
      lines: [
        have ? `该机现有可用料：${have}` : '该机当前没有可用料位',
        '拒收=单据直接落「已取消」并给该机挂残件闸（下一单也要等放行）',
        '请换指有对应料的机器，或先在机器上换料',
      ],
      code: 'noMaterial',
    });
  }

  /**
   * 指定机派单结局（提单指定/审批指定/复刻/改派共用）。
   * @param {{printer:object|null, ctx?:object, selfRecordId?:string,
   *          fileNozzles?:number[], cover?:object}} input
   *   selfRecordId=本单单号（改派/重审时本单已在队列，算位次要排除自己）
   *   fileNozzles=切片文件喷嘴口径（embeddedParams.nozzleDiameters）——机端实装已知且不覆盖
   *   时审批指定段硬校验抛错转人工（v186 异源核查 P0-4：弹窗必须预告，否则用户以为会开打）
   *   cover=materialCover 结果（料不够→block；不可信→提示行）
   * @returns {object}
   */
  function dispatchOutcome(input) {
    const p = (input && input.printer) || null;
    // v186（异源核查 P2-12）：闪铸机不吃料位拒收语义——dispatcher 对闪铸跳过
    // buildAmsMapping（无 AMS 映射=无 err.rejection，材料由人工喂料），cover 不生效
    const cover = p && String(p.brand || '').toLowerCase() === 'flashforge' ? null : input && input.cover;
    return applyCover(_dispatchOutcomeRaw(input), cover, p && p.name);
  }
  function _dispatchOutcomeRaw(input) {
    const p = (input && input.printer) || null;
    if (!p) return out('block', 'reject', '机队里没有这台机器', ['请从下拉列表重新选择'], { code: 'missing' });
    const ctx = input.ctx || makeContext(null);
    const name = p.name;
    // v186 P0-4：喷嘴口径比对（镜像 reservation.js 审批指定段 nozzlesCover 硬校验；
    // 机端实装未知不拦——分发时刻实况为准，同后端口径）
    const fileNozzles = Array.isArray(input.fileNozzles) ? input.fileNozzles.filter((n) => Number.isFinite(n) && n > 0) : [];
    const installed = Array.isArray(p.nozzleDiameters) && p.nozzleDiameters.length ? p.nozzleDiameters : null;
    if (fileNozzles.length && installed && !fileNozzles.every((d) => installed.includes(d))) {
      return out('block', 'reject', `${name} 实装喷嘴（${installed.join('/')}）不覆盖切片口径（${fileNozzles.join('/')}）——机端会秒拒`, [
        `自动审批指定段会当场拦下转人工（R20261106-008/-009 实案同型），本单不会开打`,
        `请回切片软件切换到 ${installed.join('/')} 喷嘴工艺档重新导出，或改指其他同口径机`,
      ], { code: 'nozzleMismatch', machine: name });
    }
    const self = input.selfRecordId;
    // v186（异源核查 P2-4）：特种槽指定随单（prefTray），但槽可能不在指定机上——
    // 提交口只做机队级存在性宽检，审批 resolveTray 按指定机解析抛错转人工。弹窗预告。
    const prefSlot = String(input.prefSlot || '').trim();
    if (prefSlot && !(p.ams || []).some((t) => t.slot === prefSlot)) {
      return out('block', 'reject', `特种槽「${prefSlot}」不在 ${name} 的料位清单——审批会转人工`, [
        `该机料位：${(p.ams || []).map((t) => t.slot).join('、') || '（无料站信息）'}`,
        '请改选该槽所在机，或关闭特种开关改自动匹配',
      ], { code: 'slotMismatch', machine: name });
    }
    const ahead = ctx.queue.filter((t) => t.assignedPrinter === name && t.recordId !== self);
    const cur = ctx.printing.find((t) => t.printer === name) || null;
    const c = classifyPrinter(p, ctx);
    const base = { code: c.code, machine: name, ahead: ahead.length, stateLabel: c.label };
    const posLine = ahead.length ? `前面还有 ${ahead.length} 单排这台（本单第 ${ahead.length + 1} 位）` : '';
    const est = estimateWait(cur, ahead);
    const estLine = est != null ? `预计约 ${fmtMin(est)}后轮到本单` : '';
    const curLine = cur
      ? `当前件 ${taskNo(cur)} 进度 ${Math.round(Number(cur.progress) || 0)}%，${Number(cur.remainingMinutes) > 0 ? `预计剩余 ${fmtMin(cur.remainingMinutes)}` : '剩余时间未知'}`
      : '';
    const trackLine = !cur && p.activeTask && p.activeTask.applicationNo
      ? `机端任务 ${p.activeTask.applicationNo}（进度 ${Math.round(Number(p.progress) || 0)}%）`
      : '';
    const failLine = Number(p.failReason) ? `报错码 ${p.failReason}` : '';
    const withEst = (extra) => Object.assign({}, base, extra || {}, est != null ? { waitMinutes: est } : {});

    switch (c.code) {
      case 'ready':
        if (!ahead.length) return out('ok', 'now', `将派到 ${name} 立即开打`, [], base);
        return out('queue', 'queue', `${name} 空闲，但已有 ${ahead.length} 单排在前面——本单排第 ${ahead.length + 1} 位，按序开打`,
          [posLine, estLine, '按序自动开打，无需重新提交',
            ahead.some((t) => t.isUrgent) ? '队列里有加急单会插队到前面——实际位次可能更靠后' : '本单若勾选加急会移到队首'], withEst());
      case 'failedResidue':
        return out(ahead.length ? 'queue' : 'ok', ahead.length ? 'queue' : 'now',
          ahead.length ? `${name} 可接单，但已有 ${ahead.length} 单排在前面` : `将派到 ${name} 开打`,
          ['该机处于残留故障态（FAILED 且无在打痕迹）——新任务下发时自动顶掉残留，不需要先清错', posLine], withEst());
      case 'busy':
      case 'externalBusy':
        return out('queue', 'queue', `${name} 正在打印——本单会排队`, [
          curLine || trackLine || `${name} 正在打一件不在台账里的任务`,
          c.code === 'externalBusy' ? '机端直打件的对账窗口——结束后自动接棒' : '打完且板面清空后本单自动开打，无需重新提交',
          posLine, estLine,
        ], withEst());
      case 'preparing':
        return out('queue', 'queue', `${name} 准备中——本单会排队`, [
          curLine || trackLine, '准备完成即进入打印，打完且板面清空后本单自动开打', posLine,
        ], withEst());
      case 'paused':
        return out('queue', 'queue', `${name} 暂停中——本单会排队`, [
          curLine || trackLine, '暂停多是断料/堵料等人工处理：续料恢复后打完，板面清空自动接棒', posLine, estLine,
        ], withEst());
      case 'failedWait':
        return out('queue', 'wait', `${name} 固件挂故障态（FAILED）——本单排队等它恢复`, [
          '需要现场处理：在机器屏幕清错或重启；恢复后本单自动开打，不用重新提交', failLine, posLine,
        ], base);
      case 'fault':
        return out('warn', 'stall', `${name} 报错中——本单会滞留等机器恢复`, [
          `机器状态「${p.status}」${failLine ? `（${failLine}）` : ''}，需要现场处理`,
          '处理后单子自动继续，不用重新提交；急用可联系管理员改派',
        ], base);
      case 'held': {
        const rid = String(p.receiptHold.recordId);
        return out('queue', 'wait', `${name} 上一单 ${rid} 还在等取件——本单排队，板面清空后自动开打`, [
          '本单下发时触发视觉验收：摄像头确认板面干净后自动放行（约 1-3 分钟）',
          '板上有件要先取走；上一单申请人点「确认取件」可立即触发核对',
          '该机若未配置空板基准，自动验收不可用——需「确认取件」放行或管理员采集基准', posLine,
        ], base);
      }
      case 'heldExternal': {
        const ridE = String(p.receiptHold.recordId);
        // v228：系统校准件（auto_cali…）不是机端直打——legacy 残留闸文案单独说清
        if (/^external-auto_cali/i.test(ridE)) {
          return out('queue', 'wait', `${name} 上一单是系统校准打印件（全量校准），残留取件闸挂着——本单排队`, [
            '校准件不是机端直打；本单下发时触发视觉验收：板面干净即自动放行；有件需先取走', posLine,
          ], base);
        }
        return out('queue', 'wait', `${name} 上一单是机端直打件，残留取件闸挂着——本单排队`, [
          '本单下发时触发视觉验收：板面干净即自动放行；有件需先取走', posLine,
        ], base);
      }
      case 'heldManual':
        return out('warn', 'wait', `${name} 被管理员人工置闸——本单会一直等到清闸`, [
          '人工闸=管理员明确压闸（运维意图），不经视觉自动放行：需管理员在审批台清闸后本单才开打', posLine,
        ], base);
      case 'storage':
        return out('warn', 'stall', `${name} 存储熔断——本单会滞留`, [
          '机器存储（SD 卡）写入故障期间不接单，需现场检修', '建议改指其他同型号机；急用可联系管理员',
        ], base);
      case 'noAuto':
        return out('warn', 'stall', `${name} 未开启自动分发——本单不会自动开打`, [
          '该机不参与自动派单，需要管理员手动处理；建议改指其他机器',
        ], base);
      case 'offline':
        return out('warn', 'stall', `${name} 已失联——本单会滞留`, [
          `长时间没有状态报文（最后状态：${p.status || '未知'}${p.gcodeState ? '/' + p.gcodeState : ''}）`,
          '需要现场查看（断网/死机需重启）；恢复后单子自动继续，系统会提醒申请人和管理员',
          '急用可联系管理员改派',
        ], base);
      case 'halfDead':
        // v194（12-20 实证修正）：半死判据已收窄为「服务端 RST 指纹」（我方超时不再算半死——
        // C5P 刚重启时我方 8s 超时连 5 次被误判半死，而那台机重启后照打 002）。文案同步
        // 去掉「需要断电重启」这个断言式说法（已被证伪两次），改成给证据 + 可查项。
        return out('warn', 'stall', `${name} 服务半死——本单会滞留`, [
          '闪铸 Web 服务反复被服务端断开（RST 指纹，指令发下去没有响应）——通常需现场断电重启机器',
          '若刚重启过机器：固件起流/大文件解析期间我方会超时，那类超时不算半死，系统会自己重试',
        ], base);
      case 'missing':
        return out('block', 'reject', `机队里没有「${name}」这台机器`, ['请从下拉列表重新选择'], base);
      default:
        return out('warn', 'stall', `${name} ${c.label}——本单会滞留等人工`, [
          '该状态不在自动分发的处理范围内；急用可联系管理员',
        ], base);
    }
  }

  /**
   * 自动指认结局（不指定机：切片件按内嵌机型走选机器 / 模型直投走分发时刻自动匹配）。
   * v186（异源核查 P0-2 根治）：ok 判定必须叠加**喷嘴口径 + 料位覆盖**两道过滤（镜像
   * machineLearning.chooseMachineForSliced 的 nozzlesCover 硬过滤 + _cover 材料过滤）——
   * 此前只看机态，唯一同型号机但没料/口径不符时弹窗说「将自动指认到 X 开打」（不弹），
   * 后端实际选机失败转人工。covers=UI 层按机名取的 materialCover 结果 map（缺则不拦料）。
   * @param {{candidates:string[], printers:object[], mode:'sliced'|'model', ctx?:object,
   *          selfRecordId?:string, fileNozzles?:number[], covers?:object}} input
   */
  function autoOutcome(input) {
    const ctx = input.ctx || makeContext(null);
    const self = input.selfRecordId;
    const fileNozzles = Array.isArray(input.fileNozzles) ? input.fileNozzles.filter((n) => Number.isFinite(n) && n > 0) : [];
    const covers = input.covers || null;
    const list = (input.candidates || [])
      .map((n) => (input.printers || []).find((p) => p && p.name === n))
      .filter(Boolean);
    // 单机是否被选机器硬过滤掉（喷嘴不覆盖 / 料位明确不够）——被滤者等同「不可选」
    const filteredOut = (p) => {
      const inst = Array.isArray(p.nozzleDiameters) && p.nozzleDiameters.length ? p.nozzleDiameters : null;
      if (fileNozzles.length && inst && !fileNozzles.every((d) => inst.includes(d))) return '喷嘴';
      // v186 P2-12：闪铸机不吃料位拒收语义（同 dispatchOutcome 豁免口径）
      if (String(p.brand || '').toLowerCase() === 'flashforge') return null;
      const cov = covers && covers[p.name];
      if (cov && cov.trusted !== false && cov.ok === false) return '无对应料';
      return null;
    };
    const outs = list.map((p) => Object.assign(
      dispatchOutcome({ printer: p, ctx, selfRecordId: self, fileNozzles, cover: covers && covers[p.name] }),
      { name: p.name, filtered: filteredOut(p) },
    ));
    const eachLine = () => outs.map((o) => `${o.name}：${o.filtered ? `（${o.filtered}）` : o.stateLabel}`);
    if (input.mode === 'model') {
      const ready = outs.filter((o) => o.verdict === 'now' && !o.filtered);
      const unassigned = ctx.queue.filter((t) => !t.assignedPrinter && t.recordId !== self).length;
      if (ready.length) {
        const title = `将自动匹配到空闲机（${ready.map((o) => o.name).join('、')}）开打`;
        return unassigned
          ? out('queue', 'queue', title, [`队列里还有 ${unassigned} 单待分配——按提交顺序排在本单前面`])
          : out('ok', 'now', title, []);
      }
      return out('queue', 'queue', '当前没有空闲的可用机（拓竹/闪铸）——提交后进队列，有空机时自动开打',
        eachLine().concat(['排队=正常流程，无需重新提交']));
    }
    if (input.noFingerprint) {
      // v186（出单核查 P2-6）：切片件无机型指纹——后端选机 noMachineModel fail-closed 转人工
      // （reservation.js 无指纹抛错），候选按品牌兜底全给会谎报「将自动指认」
      return out('warn', 'stall', '切片文件无机型指纹（老切片器产物/提取失败）——自动选机会 fail-closed 转人工审批', [
        '无法确认兼容机型时系统绝不按扩展名猜（R20261106-001 实案防线）',
        '由审批人指定同型号机，或回切片软件重新导出带指纹的切片文件',
      ]);
    }
    if (!list.length) {
      return out('warn', 'stall', '机队里没有对应机型的机器', ['提交后自动选机失败，单子转人工审批——由管理员指定机器']);
    }
    const pick = outs.filter((o) => PICKABLE.includes(o.code) && !o.filtered)
      .sort((a, b) => LEVEL_RANK[a.level] - LEVEL_RANK[b.level] || (a.waitMinutes || 0) - (b.waitMinutes || 0));
    if (!pick.length) {
      const who = list.length > 1 ? `兼容机（${list.map((p) => p.name).join('、')}）` : `${list[0].name}`;
      const why = outs.some((o) => o.filtered === '喷嘴') ? '（喷嘴口径不符）'
        : outs.some((o) => o.filtered === '无对应料') ? '（无对应耗材）' : '';
      return out('warn', 'stall', `${who}当前都无法接单${why}——自动选机会失败，单子转人工审批`,
        eachLine().concat(['待机器恢复/换料后由管理员审批指定，或恢复后重新提交']));
    }
    const best = pick[0];
    if (best.verdict === 'now' && best.level === 'ok') {
      return out('ok', 'now', `将自动指认到 ${best.name} 开打`,
        list.length > 1 ? [`兼容机 ${list.length} 台（${list.map((p) => p.name).join('、')}），系统按就绪度与历史成功率选定`] : []);
    }
    if (best.verdict === 'now') {
      return out('queue', 'queue', `将自动指认到 ${best.name}，前面已有 ${best.ahead} 单排队`,
        [`兼容机 ${list.length} 台，系统选排队最短的一台`, '按序自动开打，无需重新提交']);
    }
    return out('queue', best.verdict === 'wait' ? 'wait' : 'queue', '兼容机当前都腾不出手——本单会排队', eachLine().concat([
      '系统选最早可用的一台；空闲/板面清空后自动开打，无需重新提交',
    ]));
  }

  /**
   * 单据类动作结局（取消/确认取件/队列置顶）。
   * @param {{action:'cancel'|'receipt'|'urgent', reservation:object, printers:object[], ctx?:object}} input
   */
  function reservationOutcome(input) {
    const r = (input && input.reservation) || {};
    const ctx = (input && input.ctx) || makeContext(null);
    const printers = (input && input.printers) || [];
    const status = String(r.status || '');
    const id = r.id;
    if (input.action === 'cancel') {
      if (['已完成', '已取消', '已驳回'].includes(status)) return out('block', 'reject', `单据已是「${status}」，无需取消`);
      if (status === '打印中') {
        const cur = ctx.printing.find((t) => t.applicationNo === id || t.recordId === id) || null;
        const pn = cur ? cur.printer : String(r.assignedPrinter || r.printer || '');
        const p = printers.find((x) => x.name === pn) || null;
        const prog = cur ? Math.round(Number(cur.progress) || 0) : (p ? Math.round(Number(p.progress) || 0) : null);
        const queued = ctx.queue.filter((t) => t.assignedPrinter === pn && pn).map(taskNo);
        return out('warn', 'done', `取消会立即停止${pn ? ` ${pn} 上` : ''}的打印`, [
          prog != null ? `${id} 当前进度 ${prog}%——在打部分作废` : `${id} 正在打印——在打部分作废`,
          '任务落「已取消」不回排队；机器挂取件闸，板面清空后下一单才开打',
          queued.length ? `排队中的 ${queued.length} 单（${queued.join('、')}）会在板面清空后依次接棒` : '',
        ]);
      }
      if (status === '排队中') {
        const item = ctx.queue.find((t) => t.recordId === id) || null;
        return out('info', 'done', '取消后本单移出打印队列', [
          item ? `当前排第 ${item.position} 位` : '', '之后还需要可从历史记录「复刻」重提',
        ]);
      }
      if (status === '待审批' || status === '已通过') return out('info', 'done', '取消后本单落「已取消」，不再进入审批');
      return out('info', 'done', '取消本单', []);
    }
    if (input.action === 'receipt') {
      if (ctx.printing.some((t) => t.applicationNo === id || t.recordId === id)) {
        return out('block', 'reject', `${id} 还在打印中，不能确认取件`, ['等打印完成、机器进入「等取件」后再确认']);
      }
      const waiting = ctx.queue.filter((t) => t.assignedPrinter === String(r.assignedPrinter || r.printer || ''));
      return out('info', 'done', waiting.length
        ? `确认取件后立即触发视觉核对——板面干净即放行下一单（排队 ${waiting.length} 单：${waiting.map(taskNo).join('、')}）`
        : '确认取件后摘除该机的取件闸', []);
    }
    if (input.action === 'urgent') {
      const item = ctx.queue.find((t) => t.recordId === id) || null;
      return out('info', 'done', item ? `移到队列最前（当前第 ${item.position} 位）——正在打印的件不受影响` : '移到队列最前——正在打印的件不受影响', []);
    }
    return null;
  }

  /** 机控门：动机械类指令合法态（镜像 capabilities.STATE_SETS.idleOnly） */
  function jogGate(p) {
    return IDLE_ONLY_GCODE.includes(gs(p));
  }
  /** 是否处于「停止」端点认定的打印态（routes/printers.js /stop 的 gone 集合） */
  function stoppable(p, ctx) {
    if (['PRINTING', 'RUNNING', 'PAUSE', 'PREPARE', 'RESUME'].includes(gs(p))) return true;
    const c = ctx || makeContext(null);
    return Boolean(p && p.activeTask) || c.printing.some((t) => t.printer === p.name);
  }

  /**
   * 观察台机控类动作结局。
   * @param {{action:string, printer:object, ctx?:object, file?:string}} input  file=开打/删除的 SD 卡文件名
   */
  function controlOutcome(input) {
    const p = (input && input.printer) || null;
    if (!p) return out('block', 'reject', '打印机不存在', []);
    const ctx = input.ctx || makeContext(null);
    const a = input.action;
    const name = p.name;
    const label = ACTION_LABELS[a] || a;
    const g = gs(p);
    // v186（异源核查 P2-11）：品牌门——capabilities.SUPPORT 拓竹专属命令对闪铸机、
    // ff 三命令对拓竹机都是 manager 层抛错（接口 400），弹窗先说做不了。
    // clearError 不在列：两品牌均支持（拓竹=清任务残留，闪铸=清屏弹窗，routes 同门）
    const isFf = String(p.brand || '').toLowerCase() === 'flashforge';
    const bambuOnly = ['home', 'move', 'calibrate', 'unload', 'amsSwitch', 'gcode', 'printSdcard', 'deleteFile'];
    const ffOnly = ['ffSpeed', 'ffFan', 'ffTemp'];
    if (isFf && bambuOnly.includes(a)) {
      return out('block', 'reject', `${name} 是闪铸机型——「${label}」仅拓竹机型支持`, ['接口会直接拒绝（品牌守卫）']);
    }
    if (!isFf && ffOnly.includes(a)) {
      return out('block', 'reject', `${name} 是拓竹机型——「${label}」仅闪铸直控支持`, ['拓竹请用速度/风扇/温度控件']);
    }
    const cur = ctx.printing.find((t) => t.printer === name) || null;
    const curLine = cur
      ? `${name} 正在打 ${taskNo(cur)}（进度 ${Math.round(Number(cur.progress) || 0)}%）`
      : (p.activeTask && p.activeTask.applicationNo ? `${name} 正在打 ${p.activeTask.applicationNo}（进度 ${Math.round(Number(p.progress) || 0)}%）` : '');
    const printing = p.status === '打印中' || PRINT_GCODE.includes(g);
    const paused = p.status === '暂停' || g === 'PAUSE';
    const queued = ctx.queue.filter((t) => t.assignedPrinter === name).map(taskNo);
    if (p.stateStale) {
      return out('warn', 'stall', `${name} 已失联——「${label}」发不到机器`, ['长时间没有状态报文，需要现场查看（断网/死机需重启）']);
    }
    if (a === 'pause') {
      return printing || p.status === '准备中'
        ? out('info', 'done', `暂停 ${name} 当前打印`, [curLine, '恢复后从暂停处继续；期间机器按「忙机」占着，排队单不会插进来'])
        : out('info', 'noop', `${name} 当前是「${p.status || '未知'}」，没有可暂停的打印`, ['指令会被机端忽略，不会有动作']);
    }
    if (a === 'resume') {
      return paused
        ? out('info', 'done', `恢复 ${name} 暂停中的打印`, [curLine, '断料暂停的请先确认已续料，否则恢复后会再次断料'])
        : out('info', 'noop', `${name} 当前是「${p.status || '未知'}」，没有暂停中的打印`, ['指令会被机端忽略，不会有动作']);
    }
    if (a === 'stop') {
      if (stoppable(p, ctx)) {
        return out('warn', 'done', `停止 ${name} 的打印`, [
          curLine || `${name} 处于「${p.status}」态`,
          '在打部分作废；在册任务落「已取消」不回排队',
          '机器挂取件闸：板面清空（取件/视觉验收）后下一单才开打',
          queued.length ? `排队中的 ${queued.length} 单（${queued.join('、')}）会在板面清空后接棒` : '',
        ]);
      }
      if (g === 'FAILED') {
        // v186（异源核查 P0-1）：/stop 对 FAILED+无在册任务直接提前返回「未在打印无需停止」
        // 不发指令，且固件对 stop/clean_print_error 全受理不生效（manager.js L77-79 实锤）
        // ——残留只能靠新任务顶掉（方案B）或清残留按钮，弹窗别说停止能清掉
        return out('info', 'noop', `${name} 没有在打的任务——停止指令不会下发`, [
          '残留的故障态（FAILED）对停止/清错指令免疫：会被下一个任务自动顶掉，不影响接单',
          '想立刻清掉可点「清除任务残留」（等价屏幕按掉报错）',
        ]);
      }
      return out('info', 'noop', `${name} 当前没有在打的任务，停止不会有动作`, ['残留的暂停弹窗可点「清除任务残留」']);
    }
    if (a === 'home' || a === 'move' || a === 'calibrate' || a === 'unload' || a === 'amsSwitch') {
      if (!jogGate(p)) {
        return out('block', 'reject', `${name} 正在${p.status === '暂停' ? '暂停' : '打印'}——「${label}」不可用`, [
          curLine, '动机械/进退料类指令仅空闲/已完成/故障态可发，打印中执行会撞坏在打件（接口直接 409）',
          '确实需要操作请先「停止」',
        ]);
      }
      const lines = [];
      if (cur) lines.push(curLine);
      if ((a === 'calibrate' || a === 'home') && p.status === '已完成') {
        lines.push('板上有上一单的成品：校准/回原点会移动打印头与热床，先取件再操作');
      }
      if ((a === 'unload' || a === 'amsSwitch') && queued.length) {
        lines.push(`该机有 ${queued.length} 单在排队（${queued.join('、')}）——进退料后请确认料位与排队单用料一致，否则会被按材料不匹配拒收`);
      }
      if ((a === 'calibrate' || a === 'home') && p.receiptHold && p.receiptHold.recordId) {
        lines.push('该机挂着取件闸：操作前先确认板面已清空');
      }
      return out(lines.length ? 'info' : 'ok', 'done', `对 ${name} 执行「${label}」`, lines);
    }
    if (a === 'gcode') {
      return out('warn', 'done', `向 ${name} 下发 gcode`, [
        printing || paused ? `${curLine}——自定义 gcode 可能打断在打件` : 'gcode 直控绕过排队流与取件闸：板上有件时会撞板',
        '该操作不计入预约台账，请确认指令后果',
      ]);
    }
    if (a === 'printSdcard') {
      if (!jogGate(p)) {
        return out('block', 'reject', `${name} 正在${paused ? '暂停' : '打印'}——不能直接开打`, [
          curLine, '仅空闲/已完成/故障态可开打（接口直接 409）；确实需要请先「停止」',
        ]);
      }
      return out('warn', 'done', `${name} 直接开打 SD 卡文件`, [
        '绕过排队流直打：不计入预约台账，完成后系统按「机端直打」对账并挂残留取件闸',
        queued.length ? `该机已有 ${queued.length} 单在排队（${queued.join('、')}）——直打件占机，排队单顺延` : '',
        p.status === '已完成' ? '板上有上一单的成品：开打会撞件，先取件' : '',
      ]);
    }
    if (a === 'clearError') {
      if (!jogGate(p)) {
        return out('block', 'reject', `${name} 正在${paused ? '暂停' : '打印'}——不能清除任务残留`, [
          curLine, '打印中/暂停/准备态一律拒绝（接口直接 409）；确实需要请先「停止」',
        ]);
      }
      if (p.brand === 'flashforge') {
        return out('info', 'done', `${name} 清屏`, ['关闭完成/取消后挡住控制的屏幕弹窗；闪铸不做状态验证，以机器屏幕为准']);
      }
      return out(p.activeTask ? 'warn' : 'info', 'done', `${name} 清除任务残留`, [
        g === 'FAILED' ? '等价屏幕按掉报错，无物理动作；清掉后机器回到可接单状态' : '当前没有残留故障态，指令可能没有效果',
        p.activeTask ? `注意：有在册任务 ${taskNo(p.activeTask)}——单发清残留会让机端回空闲而任务失去收尾（变幽灵单）。拓竹 H2D 系请先「停止」再清残留` : '',
      ]);
    }
    if (a === 'deleteFile') {
      const f = String(input.file || '');
      const active = (cur && String(cur.subtaskName || cur.fileName || '')) || String(p.subtaskName || p.currentJob || '');
      const hit = f && active && (active.includes(f) || f.includes(active));
      // v186（出单核查 P1-2）：删除不可恢复=恒 warn——此前非在打文件返回 ok，SMUI 在位时
      // show() 对 ok 级不弹窗，把原有原生 confirm 一起吞了（一键无确认删文件回归）
      return out('warn', 'done', `${name} 删除 SD 卡文件${f ? `「${f}」` : ''}`, [
        '删除不可恢复——该文件日后还要从屏幕重打的话请先确认留底',
        hit ? `「${f}」是机器正在使用的文件——删除可能中断打印` : '',
      ]);
    }
    if (a === 'ffSpeed' || a === 'ffFan' || a === 'ffTemp') {
      return PRINT_ONLY_GCODE.includes(g)
        ? out('ok', 'done', `${name} 调整${label.replace('闪铸', '')}`, [])
        : out('info', 'noop', `${name} 当前是「${p.status || '未知'}」——${label.replace('闪铸', '')}不会生效`, ['闪铸机端空闲态会受理但忽略这类指令（实测 A5P/C5P）']);
    }
    // 注：拓竹 temp/fan/speed/light 无分支=返回 null 静默放行（capabilities.SUPPORT 标 any
    // 态、即时生效低风险控件：空闲设温=预热真实有效、风扇/速度随时可调）。速度/灯按钮另有
    // 原生 confirm。此处刻意不加弹窗——「任何状态都成立」的动作没有状态可警告，硬弹只会造成
    // 弹窗疲劳。B 工位报的「契约缺口」经核为 correct-by-design，非遗漏。
    return null;
  }

  return {
    LEVEL_RANK, IDLE_ONLY_GCODE, PRINT_GCODE, PRINT_ONLY_GCODE, PICKABLE, ACTION_LABELS,
    makeContext, classifyPrinter, dispatchOutcome, autoOutcome, reservationOutcome, controlOutcome,
    fmtMin, isResidueFailed,
  };
});
