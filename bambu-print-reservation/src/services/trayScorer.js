'use strict';

/**
 * 耗材槽位评分器插槽（v169 · 2026-12-05 特征回归底层）
 *
 * 设计（曼波定「git 有别人帮我做算法侧」）：本模块是**接口层+规则基线+shadow 对照**，
 * 算法侧（特征回归/学习权重）由外部协作者另行实现——契约见 docs/material-scorer-contract.md。
 *
 * 架构三原则：
 *  ① 硬闸不可翻案：materialMatch 的 v161 CF 互斥、特种槽隔离、外挂排除是**安全硬约束**，
 *     在候选槽收集阶段（buildAmsMapping/trayScorer 调用方）已完成——评分器只对「过了硬闸的
 *     候选」排优劣序，无论打分多高都不可能选中被硬闸排除的槽。评分器影响「选哪个好槽」，
 *     不影响「能不能用」。
 *  ② shadow 默认：评分器输出**只记录不生效**（basis 附在台账+轨迹文案），选槽结果仍由
 *     现行规则（exact>family→色差最近→余量）决定——对拍积累到足够样本后由曼波裁决 adopt
 *     （paramModelStore.MODES 同款范式）。SCOER_MODE='active' 切换生效（config/env 可控）。
 *  ③ 评分器崩溃必须 fail-open：评分函数抛错/返回非法 → 静默回规则基线并 warn 一次——
 *     算法侧 bug 绝不允许打断开打主链。
 *
 * 规则基线（ruleBaseline，从 machineLearning.chooseTrayForTask v85 打分骨架移植——
 * 原函数全仓零调用是死代码，本模块是其正统继任者；权重与原版一致保证行为可解释）：
 *   score = level(exact 1.0/family 0.6) − min(0.3, colorDist/1000)
 *           + slotSuccessRate×0.2 + remain×0.15 + active×0.05
 */

const { colorDistance, materialMatch } = require('./dispatch/pure');

/** shadow/active 模式（与 paramModelStore.MODES 语义对齐；默认 shadow 零行为变更） */
const MODES = { shadow: 'shadow', active: 'active' };
function currentMode() {
  const m = String(process.env.TRAY_SCORER_MODE || 'shadow').toLowerCase();
  return MODES[m] ? m : 'shadow';
}

// ---------- 规则基线（可解释权重，v85 口径） ----------

/**
 * @param {Object} task {materialType, color, recordId?}——color 是用户 hex 或色名
 * @param {Array} candidates 候选槽 [{slot,type,colorHex,remain,active,external}]（已过硬闸）
 * @param {Object} [slotStats] 槽位历史 {slotKey: {ok, fail}}（可空）
 * @returns {{ranked: Array<{slot, type, score, level, dist}>, basis: string}|null}
 *   null=无可评候选（调用方维持现行规则路径）
 */
function ruleBaseline(task, candidates, slotStats = {}) {
  const want = String((task && task.materialType) || '').trim().toUpperCase();
  if (!want || !Array.isArray(candidates) || !candidates.length) return null;
  const targetHex = task && task.color ? String(task.color).replace('#', '').toUpperCase() : null;
  const scored = [];
  for (const t of candidates) {
    const level = materialMatch(want, t.type);
    if (!level) continue; // 与现行口径一致：非 exact/family 不评（正常不会出现——硬闸已滤）
    // 色差：用户/文件目标色对槽色；任一缺色不惩罚（「无颜色=不判色」现行语义）
    const dist = targetHex && t.colorHex
      ? colorDistance(targetHex, String(t.colorHex).replace('#', '').toUpperCase())
      : 0;
    const st = slotStats[String(t.slot)] || { ok: 0, fail: 0 };
    const successRate = st.ok + st.fail > 0 ? st.ok / (st.ok + st.fail) : 0.5;
    const remain = Math.min(100, Number(t.remain) || 50) / 100;
    const score = (level === 'exact' ? 1 : 0.6)
      - Math.min(0.3, dist / 1000)
      + successRate * 0.2
      + remain * 0.15
      + (t.active ? 0.05 : 0);
    scored.push({ slot: t.slot, type: t.type, score, level, dist: Number.isFinite(dist) ? dist : null, remainPct: Number(t.remain) });
  }
  if (!scored.length) return null;
  scored.sort((a, b) => b.score - a.score);
  const top = scored[0];
  const topRemain = candidates.find((t) => t.slot === top.slot);
  const remainPct = Number(topRemain && topRemain.remain);
  const basis = `规则基线：${top.level === 'exact' ? '精确' : '家族'}匹配 ${top.type}`
    + (Number.isFinite(remainPct) && remainPct >= 0 ? `｜余 ${Math.round(remainPct)}%` : '')
    + (top.dist ? `｜色差 ${Math.round(top.dist)}` : '');
    + (top.dist ? `｜色差 ${Math.round(top.dist)}` : '');
  return { ranked: scored, basis };
}

// ---------- 评分器插槽（算法侧实现挂这里） ----------

/**
 * 活跃评分器注册表。算法侧协作者实现 installScorer(name, fn)：
 *   fn(task, candidates, slotStats) → {ranked: [{slot, score, ...}], basis: string}
 * 契约（详见 docs/material-scorer-contract.md）：
 *  - 输入 candidates 已过硬闸（CF 互斥/特种槽/外挂排除），fn 不必也不会再判安全约束；
 *  - 返回 ranked 必须是 candidates 的子集排序（不得发明新槽）；抛错=该次评分为 null；
 *  - basis 是给用户轨迹看的一句话（可含「参考了 N 条案例」类审计句）。
 */
const scorers = new Map();
function installScorer(name, fn) {
  if (typeof name !== 'string' || !name || typeof fn !== 'function') {
    throw new Error('installScorer 需要 (name:string, fn:Function)');
  }
  scorers.set(name, fn);
}

const _warned = new Set();
/**
 * 评分入口（dispatcher/matching 侧调用）：按模式选评分器，fail-open 到规则基线。
 * @returns {{scorer: string, mode: string, ranked: Array, basis: string}|null}
 *   null=无可评候选；mode=shadow 时调用方**只记录不采纳**。
 */
function score(task, candidates, slotStats) {
  if (!Array.isArray(candidates) || !candidates.length) return null;
  const mode = currentMode();
  const activeName = process.env.TRAY_SCORER || 'rule';
  let result = null;
  let used = 'rule';
  if (activeName !== 'rule' && scorers.has(activeName)) {
    try {
      result = scorers.get(activeName)(task, candidates, slotStats || {});
      used = activeName;
    } catch (err) {
      // fail-open：评分器崩溃绝不打断开打主链；每评分器只 warn 一次防刷屏
      if (!_warned.has(activeName)) {
        _warned.add(activeName);
        console.warn(`[槽位评分] 评分器「${activeName}」抛错，本次回退规则基线:`, err.message);
      }
      result = null;
    }
  }
  if (!result) {
    result = ruleBaseline(task, candidates, slotStats || {});
    used = 'rule';
  }
  if (!result) return null;
  return { scorer: used, mode, ranked: result.ranked, basis: result.basis };
}

module.exports = { MODES, currentMode, ruleBaseline, installScorer, score };
