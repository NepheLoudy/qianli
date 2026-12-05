'use strict';

/**
 * 耗材匹配决策台账（v169 · 2026-12-05 曼波令「耗材匹配特征回归架构先把底层做一下」）
 *
 * 痛点（勘察实锤 2026-12-05）：buildAmsMapping 的映射结果只随帧下发给机器，
 * 候选槽集/各槽色差/命中级别全不落盘；结算 dispatchStats 也无槽位字段——
 * 特征回归（学习「哪类任务该选哪个槽」）根本没有样本源。本模块补齐数据面：
 *
 *   决策时（dispatcher 开打映射成功后）→ appendDecision：一条决策快照
 *   （任务特征 + 候选槽全量评分 + 最终 mapping + 依据），append-only jsonl。
 *   结算时（settle 收尾链）→ appendOutcome：同 decisionId 关联实际结果
 *   （成功/失败/取消 + 实际用时），决策↔结果可关联回联。
 *
 * 与 paramModelStore 的分工：那边是「训练好的模型存档」（参数智能层），
 * 这边是「原始决策样本流」（耗材匹配层）——样本流是算法侧（外部协作者，
 * git 另行提交）的训练素材，本模块只管采集与读取，不做任何拟合。
 *
 * 落盘形态对齐 external.js _logExternalJob 先例：jsonl append、记录失败
 * 不阻塞主流程、目录可用环境变量改写。
 */

const fs = require('fs');
const path = require('path');

/** 台账文件路径（默认与 external-jobs.jsonl 同根快照目录） */
function ledgerFile() {
  if (process.env.MATERIAL_LEDGER_FILE) return process.env.MATERIAL_LEDGER_FILE;
  const dir = process.env.PRINTER_SNAPSHOTS_DIR || 'C:/home/qianli/bambu-data/snapshots';
  return path.join(dir, 'material-ledger.jsonl');
}

/** 决策 ID：recordId + 时间戳片段（同单重试会产生多条决策，各自独立 ID） */
function newDecisionId(recordId) {
  return `${recordId || 'unknown'}@${Date.now().toString(36)}`;
}

/** 追加一行（jsonl；失败 warn 不抛——台账是旁路数据，主流程永不因它中断） */
function appendLine(entry) {
  try {
    const file = ledgerFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify(entry) + '\n');
    return true;
  } catch (err) {
    console.warn('[耗材台账] 写入失败（不阻塞主流程）:', err.message);
    return false;
  }
}

/**
 * 决策快照落账（dispatcher 开打映射成功后调用，每单一条）。
 * @param {Object} d
 * @param {string} d.decisionId  newDecisionId() 产物
 * @param {Object} d.task 任务特征（最小集：recordId/applicationNo/fileName/machineModel/
 *   materialType/color/autoSliced/estMinutes/quantity——只收数值与短串，不收 buffer）
 * @param {string} d.printer 机名；d.printerModel 机型号
 * @param {Array}  d.candidates 决策时刻候选槽全量（原样收集 autoMapEntry 可见字段：
 *   [{slot,type,colorHex,remain,active,external}]——评分输入的原貌，不做加工）
 * @param {Array}  d.mapping 最终 amsMapping2（[{ams_id,slot_id}]）
 * @param {string} d.method 决策来源 'auto'（自动映射）| 'prefTrays'（审批逐条指定）
 *   | 'prefTray'（审批单槽指定）| 'default'（无清单旧路径）
 * @param {Array}  [d.colorNotes] 颜色降级 note（buildAmsMapping 原样）
 * @param {Array}  [d.levels] 逐条命中级别（user-exact/user-downgrade/embedded，与 mapping 对齐）
 * @param {string} [d.basis] 一句话依据（评分器/规则输出，审计用）
 */
function appendDecision(d) {
  if (!d || !d.decisionId) return false;
  return appendLine({
    kind: 'decision',
    ts: new Date().toISOString(),
    decisionId: d.decisionId,
    task: d.task || null,
    printer: d.printer || null,
    printerModel: d.printerModel || null,
    candidates: Array.isArray(d.candidates) ? d.candidates : [],
    mapping: Array.isArray(d.mapping) ? d.mapping : [],
    method: d.method || 'auto',
    colorNotes: Array.isArray(d.colorNotes) ? d.colorNotes : [],
    levels: Array.isArray(d.levels) ? d.levels : [],
    basis: d.basis ? String(d.basis).slice(0, 300) : null,
  });
}

/**
 * 结算回联（settle 收尾链调用：完成/失败/人因取消各时机）。
 * @param {Object} o
 * @param {string} o.decisionId  关联的决策 ID（任务上随开打写入 task.decisionId）
 * @param {string} o.outcome 'success' | 'fail' | 'cancelled' | 'rejected'
 * @param {number} [o.actualMinutes] 实际用时（分钟）
 * @param {string} [o.reason] 失败/取消原因短句（≤120 字，长句截断）
 */
function appendOutcome(o) {
  if (!o || !o.decisionId) return false;
  return appendLine({
    kind: 'outcome',
    ts: new Date().toISOString(),
    decisionId: o.decisionId,
    outcome: o.outcome || null,
    actualMinutes: Number.isFinite(Number(o.actualMinutes)) ? Math.round(Number(o.actualMinutes)) : null,
    reason: o.reason ? String(o.reason).slice(0, 120) : null,
  });
}

/** 读台账（训练侧/核查用；返回解析后的条目数组，坏行跳过）。
 *  @param {Object} [filter] {decisionId?, kind?, printer?, sinceTs?} */
function read(filter = {}) {
  let raw;
  try { raw = fs.readFileSync(ledgerFile(), 'utf8'); } catch { return []; }
  const out = [];
  for (const line of raw.split('\n')) {
    const s = line.trim();
    if (!s) continue;
    let e;
    try { e = JSON.parse(s); } catch { continue; }
    if (filter.kind && e.kind !== filter.kind) continue;
    if (filter.decisionId && e.decisionId !== filter.decisionId) continue;
    if (filter.printer && e.printer !== filter.printer) continue;
    if (filter.sinceTs && e.ts && e.ts < filter.sinceTs) continue;
    out.push(e);
  }
  return out;
}

/** 决策↔结果配对（训练侧素材组装）：同 decisionId 的 decision 行接 outcome 行。
 *  缺 outcome 的决策照回（进行中/漏回联——训练侧自行决定取舍）。 */
function pair() {
  const entries = read();
  const outcomes = new Map();
  for (const e of entries) if (e.kind === 'outcome') outcomes.set(e.decisionId, e);
  return entries
    .filter((e) => e.kind === 'decision')
    .map((d) => ({ decision: d, outcome: outcomes.get(d.decisionId) || null }));
}

/** 台账体积（运维自查用） */
function stats() {
  const entries = read();
  return {
    file: ledgerFile(),
    decisions: entries.filter((e) => e.kind === 'decision').length,
    outcomes: entries.filter((e) => e.kind === 'outcome').length,
  };
}

module.exports = { ledgerFile, newDecisionId, appendDecision, appendOutcome, read, pair, stats };
