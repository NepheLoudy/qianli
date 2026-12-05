'use strict';

/**
 * 机型/耗材选择学习器（v85 · 曼波令「机型和耗材选择的学习架构也完成」）：
 * 自动分发开启后，切片直通单的机型路由与耗材槽位选择从「硬规则」升级为「历史统计学习」。
 *
 * 机型选择（chooseMachineForSliced）：
 *   输入：内嵌机型串（P2S 等）+ 同品牌候选机列表 + 预约历史
 *   信号：①同型号优先（modelMatch）②各机历史成功/失败率（outcome 统计）
 *         ③最近使用时间（冷机回避：久未用的机器料位数据可能过期）
 *   输出：选中的打印机名 + 依据说明（可审计）；无同型号不做跨型号降级（v94 起，2026-11-05
 *         修复——v65 品牌族降级是逻辑死路已废，返回 noSameModel 由提交链播报转人工）；
 *         同型号内无闸优先 → 成功率 → 最近使用（v105）
 *
 * 耗材选择（chooseTrayForTask）：
 *   输入：任务所需耗材（类型/颜色）+ 候选机 AMS 料位 + 该机历史槽位使用统计
 *   信号：①类型 exact>family ②颜色 redmean 近似 ③同分时优先「历史上成功率高的槽位」
 *         ④余量高的槽（避免半途断料）
 *   输出：槽位号 + 依据；无可用槽返回 null（调用方走缺料路径）
 *
 * 学习信号全部来自已有数据（预约单 outcome / 分发完成记录），不引入新存储——
 * 统计函数纯读 reservationStore，天然随数据增长而「更准」。
 */

const { modelMatch } = require('../utils/printerModelKey');

/** 打印机历史统计：成功/失败/最近使用（从预约单轨迹聚合）。
 *  v88 审查修复（P1）：失败统计改扫 history 全量备注命中真实失败语义——
 *  「打印失败重排」「分发失败回滚」都落「排队中」而非已取消，旧口径 fail 恒 0。 */
const FAILURE_NOTE_RE = /打印失败重排|分发失败|失败重排|转人工|断料/;
function machineStats(records, printerName) {
  let ok = 0, fail = 0, lastAt = 0;
  for (const r of records) {
    if (r.printer !== printerName) continue;
    if (r.status === '已完成') { ok++; const t = Date.parse(r.updatedAt || r.createdAt || '') || 0; if (t > lastAt) lastAt = t; }
    // 失败 = history 里有真实失败语义的备注（failTask 回滚/分发失败），非用户取消
    const notes = (r.history || []).map((h) => h.note || '').join(';');
    if (FAILURE_NOTE_RE.test(notes)) fail++;
  }
  return { ok, fail, lastAt, successRate: ok + fail > 0 ? ok / (ok + fail) : null };
}

/**
 * 机端实装喷嘴能否覆盖切片需求（v97 曼波令「喷嘴错误拒绝预约」选机口径）：
 * 文件要求的每档口径在机端实装里都得有。机端未知实装（空/缺报文）不拦——
 * 提交口已对已知值硬拦，选机兜底只对已知值生效，别把状态缺失变成全机队不可用。
 * @param {number[]} fileNozzles 切片 nozzle_diameters（[0.4] / [0.4,0.4]）
 * @param {number[]} machineNozzles 机端实装（去重后的口径集合）
 */
function nozzlesCover(fileNozzles, machineNozzles) {
  if (!Array.isArray(fileNozzles) || !fileNozzles.length) return true;
  const m = Array.isArray(machineNozzles) ? machineNozzles.filter((n) => Number.isFinite(n) && n > 0) : [];
  if (!m.length) return true;
  return fileNozzles.every((d) => m.includes(d));
}

/**
 * 切片直通件机型选择（v85）。
 * @param {string} machineModel 内嵌机型串（Bambu Lab P2S 等）
 * @param {Array} candidates 候选打印机（已过品牌/空闲/回执闸过滤，元素含 name/model/status）
 * @param {Array} records 预约单全量（outcome 统计源）
 * @param {number[]} [fileNozzles] 切片喷嘴口径（v97；空/缺省跳过喷嘴过滤）
 * @returns {{name:string|null, basis:string, lowConfidence:boolean, noSameModel?:boolean,
 *            machineModel?:string, brandCandidates?:string[]}|null} null=候选机队为空
 */
function chooseMachineForSliced(machineModel, candidates, records, fileNozzles, materialType) {
  // v169（v161 同族漏洞修复）：覆盖判断改走 pure.materialMatch 权威口径——原 _fam
  // 剥后缀比对没有 CF 互斥闸，PETG 槽会被视为覆盖 PETG-CF 需求（选了机→映射层
  // v161b 拒收→白选；与 2026-12-04 P1S 打废实案同一分族）。
  // v143 材料覆盖（曼波令 X1C PETG 无料实案——R20261125-004 抛错回滚）：
  // 候选机 AMS 必须有「有料+非外挂+材料 exact/family 匹配」的槽才可自动打——否则 v142
  // 映射层必然抛错转人工（选了也白选）。族匹配口径统一 require pure.materialMatch。
  const materialMatch = require('./dispatch/pure').materialMatch;
  // v145b（曼波令 A1mini 卡审批实案）：外挂排除只适用于有 AMS 的机器——纯外挂机
  // （A1mini/P1S 无 AMS，外挂=唯一供料）外挂算数，否则纯外挂机全被判「无覆盖」误伤
  const _cover = (p) => {
    const namedTrays = (p.ams || []).filter((t) => t.type
      && !(t.remain != null && false) // 占位：余量不参与（v143c 已定稿）
    );
    const hasAms = namedTrays.some((t) => !t.external);
    const pool = hasAms ? namedTrays.filter((t) => !t.external) : namedTrays;
    const wt = String(materialType || '').trim().toUpperCase();
    const namedCover = pool.some((t) => { const tt = String(t.type).toUpperCase();
      return !wt || Boolean(materialMatch(wt, tt)); });
    if (namedCover) return true;
    // v155n：闪铸 5M 系外挂口豁免——机端不上报料名（type 恒空串，2026-10-22 防污染设计），
    // v143 覆盖检查按 type 过滤后 A5P **永远**「无有料槽」→ 切片单永不自动分发（曼波
    // R20261201-001 实案：Adventurer 5M Pro 切片转人工）。有任一外挂口在场（温度/估重
    // 有报文）即视为人工挂料语义：材料对不对由映射层外挂豁免与人工兜底，选机层不再
    // 一刀卡死纯外挂上报空料名的机器。
    const blankExternal = (p.ams || []).filter((t) => t.external && !t.type);
    return blankExternal.length > 0;
  };
  if (!candidates || !candidates.length) return null;
  // ① 同型号优先（热修63 归一口径）
  let same = candidates.filter((p) => modelMatch(machineModel, p.model));
  // ①′ 喷嘴口径硬过滤（v97）：同型号但口径不匹配的机器不可选——文件 0.2 落 0.4 实装
  // 机=机端秒 FAILED（R20261106-008/-009 实案）。全不匹配时带原因 fail-closed 转人工，
  // 语义同「无同型号」：绝不静默改派注定被机端拒掉的机器。
  if (same.length && Array.isArray(fileNozzles) && fileNozzles.length) {
    const known = same.filter((p) => nozzlesCover(fileNozzles, p.nozzleDiameters));
    if (!known.length) {
      const withNoz = same.filter((p) => Array.isArray(p.nozzleDiameters) && p.nozzleDiameters.length);
      if (withNoz.length) {
        return {
          name: null,
          noSameModel: true,
          machineModel,
          brandCandidates: withNoz.map((p) => p.name),
          basis: `机型「${machineModel}」同型号机喷嘴口径不匹配——切片按 ${fileNozzles.join('/')} 切，机端实装 ` +
            `${withNoz.map((p) => `${p.name}(${p.nozzleDiameters.join('/')})`).join('、')}，机端会拒打` +
            `（R20261106-008/-009 实案）——请回切片软件切换 ${withNoz[0].nozzleDiameters.join('/')} 喷嘴工艺档重新导出`,
          lowConfidence: true,
        };
      }
    }
    same = known;
  }
  // v143 材料覆盖过滤（同口径 fail-closed：全不覆盖→转人工，绝不选注定缺料的机器）
  if (same.length && materialType) {
    const covered = same.filter((p) => _cover(p));
    if (!covered.length) {
      return {
        name: null,
        noSameModel: true,
        machineModel,
        brandCandidates: same.map((p) => p.name),
        basis: `机型「${machineModel}」同型号机均无「${materialType}」有料供料槽（AMS 空槽/外挂/余量耗尽）——请补料或人工核对料位后手动指定`,
        lowConfidence: true,
      };
    }
    same = covered;
  }
  if (same.length) {
    // 同型号多台：**就绪度优先（v113）→ 历史成功率 → 最近使用**。
    // 就绪度：ready（空闲无闸）> held（空闲持闸等取件）> busy（打印中）——同型号全生命周期
    // 可选，选中忙机=入队排队（指定即权威→滞留等待→释放自动开打），绝不转人工。
    // v105 修正陈同学持闸实案；v113 修正陈夏菲打印中实案（R20261119-003：P1S 在打
    // 她自己的 001，同型号唯一但候选空 →「无同型号机」误报转人工）
    const STATE_ORDER = { ready: 0, held: 1, busy: 2 };
    const ranked = same.map((p) => ({ p, st: machineStats(records, p.name) }))
      .sort((a, b) => ((STATE_ORDER[a.p.state || 'ready'] ?? 0) - (STATE_ORDER[b.p.state || 'ready'] ?? 0))
        || ((a.p.held ? 1 : 0) - (b.p.held ? 1 : 0))
        || (b.st.successRate ?? 0.5) - (a.st.successRate ?? 0.5)
        || b.st.lastAt - a.st.lastAt);
    const top = ranked[0];
    const waitNote = top.p.state === 'busy' ? '该机打印中，本单排队待释放后自动开打'
      : (top.p.state === 'held' || top.p.held) ? '该机在等取件回执，本单排队待放行后自动开打' : '';
    const basis = ranked.length === 1
      ? `同型号机（${machineModel}）唯一${waitNote ? `（${waitNote}）` : ''}`
      : `同型号 ${ranked.length} 台中按历史成功率${top.st.successRate != null ? `（${Math.round(top.st.successRate * 100)}%）` : ''}择优${waitNote ? `（${waitNote}）` : ''}`;
    return { name: top.p.name, basis, lowConfidence: false };
  }
  // ② 无同型号：不做跨型号降级（2026-11-05 修复，H2D 失联实案）——返回原因给调用方播报。
  //
  // 原 v65 品牌族降级是**逻辑死路**：降级选出的机型必然过不了 approveReservation 的
  // 机型相容硬校验（reservation.js「切片文件内嵌机型…不同型号——切片 profile 已锁死」），
  // 于是每次同型号机掉线/忙碌，自动分发都是「选了→被自己拦下→静默转人工」，用户只看到
  // 单子卡在待审批。切片件内嵌机型锁死 profile 是物理事实，选机绕不过去——所以这里改为
  // 明确返回 noSameModel 原因（name=null），由提交链播报给申请人并给出可操作去路，
  // 而不是先选中一台注定被拒的机器再在别处抛错。
  // brandCandidates 保留：播报时告知「哪些同品牌机在候选里（但型号不符）」，便于判断是
  // 「同型号机失联」还是「压根没登记这台型号」。
  const { modelBrand } = require('../utils/printerModelKey');
  const brand = modelBrand(machineModel);
  const brandMachines = candidates.filter((p) => modelBrand(p.model) === brand);
  return {
    name: null,
    noSameModel: true,
    machineModel,
    brandCandidates: brandMachines.map((p) => p.name),
    basis: `机型「${machineModel}」无可用的同型号机（当前候选 ${candidates.map((p) => p.name).join('、') || '无'}）——跨型号切片 profile 不兼容，不做降级`,
    lowConfidence: true,
  };
}

/** 颜色距离（redmean 简化版——与 dispatcher 同口径的近似；hex → rgb） */
function hex2rgb(hex) {
  const h = String(hex || '').replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return null;
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
function colorDist(a, b) {
  const ra = hex2rgb(a), rb = hex2rgb(b);
  if (!ra || !rb) return Infinity;
  const rm = (ra[0] + rb[0]) / 2;
  const dr = ra[0] - rb[0], dg = ra[1] - rb[1], db = ra[2] - rb[2];
  return Math.sqrt((2 + rm / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rm) / 256) * db * db);
}

/**
 * 耗材槽位选择（v85）。
 * @param {Object} task { materialType, color }
 * @param {Array} trays 候选机 AMS 料位 [{slot, type, colorHex, remain, active}]
 * @param {Object} slotStats 槽位历史 {slotKey: {ok, fail}}（从预约记录聚合，可空）
 * @returns {{slot, basis}|null} null=无可用槽（缺料路径）
 */
function chooseTrayForTask(task, trays, slotStats = {}) {
  const want = String(task.materialType || '').trim().toUpperCase();
  if (!want || !Array.isArray(trays)) return null;
  const familyOf = (a, b) => {
    const x = String(a || '').trim().toUpperCase(), y = String(b || '').trim().toUpperCase();
    if (!x || !y) return false;
    if (x === y) return 'exact';
    const isPrefixed = y.startsWith(x + '-') || x.startsWith(y + '-');
    if (!isPrefixed) return false;
    // v161 CF 互斥闸（与 dispatcher.materialMatch 同规则）：基材↔-CF 跨界=拒
    const cfOf = (s) => /(^|[-_])CF([-_]|$)/.test(s);
    if (cfOf(x) !== cfOf(y)) return false;
    return 'family';
  };
  const cands = trays.filter((t) => t.type && Number(t.remain ?? 1) > 5); // 余量 ≤5% 的槽不选（防半途断料）
  if (!cands.length) return null;
  const scored = cands.map((t) => {
    const level = familyOf(want, t.type);
    if (!level) return null;
    // 颜色：任务带颜色才判（色差 > 阈值当 family 降级处理，不硬排除）
    // 颜色：色名与 hex 都可能传入——hex2rgb 吃到色名返回 null → 色差 0（不惩罚），
    // 与分发匹配层的「无颜色=不判色」语义一致；色名↔hex 精确映射待颜色字典统一后接
    const cd = task.color ? colorDist(String(task.color || '').replace('#', '').slice(0, 6), t.colorHex) : 0;
    const st = slotStats[`${t.slot}`] || { ok: 0, fail: 0 };
    const successRate = st.ok + st.fail > 0 ? st.ok / (st.ok + st.fail) : 0.5;
    const remain = Math.min(100, Number(t.remain) || 50) / 100;
    // 综合分：匹配级别（exact 1.0 / family 0.6）+ 色差惩罚 + 槽位历史 + 余量
    const score = (level === 'exact' ? 1 : 0.6)
      - Math.min(0.3, cd / 1000)
      + successRate * 0.2
      + remain * 0.15
      + (t.active ? 0.05 : 0);
    return { t, level, score, cd };
  }).filter(Boolean).sort((a, b) => b.score - a.score);
  if (!scored.length) return null;
  const top = scored[0];
  const basis = `${top.level === 'exact' ? '精确匹配' : '家族匹配'} ${top.t.type}｜余 ${Math.round(top.t.remain)}%${top.cd ? `｜色差 ${Math.round(top.cd)}` : ''}`;
  return { slot: top.t.slot, basis };
}

/** 从预约单聚合各机槽位使用统计（成功/失败）——chooseTrayForTask 的学习信号源。
 *  v88 审查修复（P1）：遍历 dispatch.trays（多耗材主路径）+ dispatch.tray（旧单槽）双形态；
 *  task.colorHex 不存在（buildLocalTask 只有色名）——槽位统计不依赖色值。 */
function slotStatsFromRecords(records, printerName) {
  const stats = {};
  for (const r of records) {
    if (r.printer !== printerName) continue;
    const dispatch = (r.review && r.review.dispatch) || {};
    const slots = [];
    if (Array.isArray(dispatch.trays)) dispatch.trays.forEach((t) => { if (t && t.slot != null) slots.push(t.slot); });
    else if (dispatch.tray && dispatch.tray.slot != null) slots.push(dispatch.tray.slot);
    const failNote = FAILURE_NOTE_RE.test((r.history || []).map((h) => h.note || '').join(';'));
    for (const slot of slots) {
      const key = String(slot);
      const cur = stats[key] || { ok: 0, fail: 0 };
      if (r.status === '已完成') cur.ok++;
      else if (failNote || r.status === '已取消') cur.fail++;
      stats[key] = cur;
    }
  }
  return stats;
}

module.exports = { chooseMachineForSliced, chooseTrayForTask, machineStats, slotStatsFromRecords, colorDist, nozzlesCover };
