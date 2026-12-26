'use strict';

/** v169 耗材特征回归底层测试：materialLedger 台账 + trayScorer 评分器插槽
 *  + machineLearning._cover CF 闸收口（v161 同族漏洞修复）。
 *  全部走临时目录/env 注入，不触生产打印机（PRINTER_HOSTS='' 由 npm test 保证）。 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

let passed = 0;
function t(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (err) { console.error(`  ✗ ${name}\n    ${err.message}`); process.exitCode = 1; }
}

// 台账文件指到临时目录，隔离生产数据
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'material-ledger-test-'));
process.env.PRINTER_SNAPSHOTS_DIR = tmpDir;

const ledger = require('../src/services/materialLedger');
const trayScorer = require('../src/services/trayScorer');
const { materialMatch } = require('../src/services/dispatch/pure');

console.log('— materialLedger 台账 —');

t('appendDecision 落一行 decision 并可读回', () => {
  const id = ledger.newDecisionId('R169-001');
  const ok = ledger.appendDecision({
    decisionId: id,
    task: { recordId: 'R169-001', materialType: 'PETG', color: '#FF0000' },
    printer: 'P1S-1', printerModel: 'Bambu Lab P1S',
    candidates: [{ slot: 'A1', type: 'PETG', colorHex: '#EE1111', remain: 80, active: true, external: false }],
    mapping: [{ ams_id: 0, slot_id: 0 }],
    method: 'auto',
    colorNotes: [],
    basis: 'shadow/rule：规则基线',
  });
  assert.strictEqual(ok, true);
  const rows = ledger.read({ kind: 'decision', decisionId: id });
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].task.materialType, 'PETG');
  assert.strictEqual(rows[0].candidates.length, 1);
  assert.strictEqual(rows[0].method, 'auto');
});

t('appendOutcome 回联同 decisionId → pair() 配对成功', () => {
  const id = ledger.newDecisionId('R169-002');
  ledger.appendDecision({ decisionId: id, task: { recordId: 'R169-002', materialType: 'PLA' }, printer: 'X1C-1', mapping: [], method: 'auto' });
  ledger.appendOutcome({ decisionId: id, outcome: 'success', actualMinutes: 42 });
  const pairs = ledger.pair().filter((p) => p.decision.decisionId === id);
  assert.strictEqual(pairs.length, 1);
  assert.strictEqual(pairs[0].outcome.outcome, 'success');
  assert.strictEqual(pairs[0].outcome.actualMinutes, 42);
});

t('缺 outcome 的决策 pair() 照回（outcome=null）', () => {
  const id = ledger.newDecisionId('R169-003');
  ledger.appendDecision({ decisionId: id, task: { recordId: 'R169-003' }, printer: 'P1S-1', mapping: [], method: 'auto' });
  const pairs = ledger.pair().filter((p) => p.decision.decisionId === id);
  assert.strictEqual(pairs.length, 1);
  assert.strictEqual(pairs[0].outcome, null);
});

t('stats() 计数与文件路径', () => {
  const s = ledger.stats();
  assert.ok(s.decisions >= 3, `decisions>=3，实得 ${s.decisions}`);
  assert.ok(s.outcomes >= 1);
  assert.ok(s.file.includes('material-ledger.jsonl'));
});

t('缺 decisionId 的写入被拒', () => {
  assert.strictEqual(ledger.appendDecision({ task: {} }), false);
  assert.strictEqual(ledger.appendOutcome({ outcome: 'fail' }), false);
});

t('坏行跳过不抛', () => {
  fs.appendFileSync(ledger.ledgerFile(), 'not-json\n\n{"kind":"decision"}\n');
  assert.doesNotThrow(() => ledger.read());
});

console.log('— trayScorer 规则基线 —');

t('exact 优先于 family（同其余条件）', () => {
  const r = trayScorer.ruleBaseline(
    { materialType: 'PETG' },
    [
      { slot: 'A1', type: 'PETG-HT', remain: 99, active: true },
      { slot: 'A2', type: 'PETG', remain: 10, active: false },
    ]
  );
  assert.strictEqual(r.ranked[0].slot, 'A2'); // exact 分更高
  assert.strictEqual(r.ranked[0].level, 'exact');
});

t('CF 互斥候选不入评（materialMatch false 即跳过）', () => {
  const r = trayScorer.ruleBaseline(
    { materialType: 'PETG' },
    [{ slot: 'A1', type: 'PETG-CF', remain: 90, active: true }]
  );
  assert.strictEqual(r, null); // 唯一候选被 CF 闸拒 → 无可评
});

t('色差惩罚生效：近色槽排前', () => {
  const r = trayScorer.ruleBaseline(
    { materialType: 'PETG', color: '#FF0000' },
    [
      { slot: 'A1', type: 'PETG', colorHex: '#0000FF', remain: 50 },
      { slot: 'A2', type: 'PETG', colorHex: '#EE1111', remain: 50 },
    ]
  );
  assert.strictEqual(r.ranked[0].slot, 'A2');
  assert.ok(r.ranked[0].dist < r.ranked[1].dist);
});

t('basis 可读（含匹配级别+材料）', () => {
  const r = trayScorer.ruleBaseline(
    { materialType: 'PLA' },
    [{ slot: 'B1', type: 'PLA', colorHex: null, remain: 70, active: true }]
  );
  assert.ok(/精确匹配 PLA/.test(r.basis), r.basis);
  assert.ok(/余 70%/.test(r.basis), r.basis);
});

t('空候选/缺材料返回 null', () => {
  assert.strictEqual(trayScorer.ruleBaseline({ materialType: '' }, [{ slot: 'A1', type: 'PLA' }]), null);
  assert.strictEqual(trayScorer.ruleBaseline({ materialType: 'PLA' }, []), null);
  assert.strictEqual(trayScorer.ruleBaseline({ materialType: 'PLA' }, [{ slot: 'A1', type: '' }]), null);
});

console.log('— trayScorer 插槽与 shadow —');

t('默认 shadow 模式 + 默认 rule 评分器', () => {
  assert.strictEqual(trayScorer.currentMode(), 'shadow');
  const s = trayScorer.score({ materialType: 'PETG' }, [{ slot: 'A1', type: 'PETG', remain: 50 }]);
  assert.strictEqual(s.scorer, 'rule');
  assert.strictEqual(s.mode, 'shadow');
});

t('自定义评分器注册后被调用', () => {
  trayScorer.installScorer('test-ml', (task, candidates) => ({
    ranked: candidates.map((c, i) => ({ slot: c.slot, score: 100 - i })),
    basis: '测试评分器 basis',
  }));
  process.env.TRAY_SCORER = 'test-ml';
  const s = trayScorer.score({ materialType: 'PETG' }, [{ slot: 'A1', type: 'PETG', remain: 50 }]);
  assert.strictEqual(s.scorer, 'test-ml');
  assert.strictEqual(s.basis, '测试评分器 basis');
  delete process.env.TRAY_SCORER;
});

t('评分器抛错 fail-open 回规则基线', () => {
  trayScorer.installScorer('test-boom', () => { throw new Error('boom'); });
  process.env.TRAY_SCORER = 'test-boom';
  const s = trayScorer.score({ materialType: 'PETG' }, [{ slot: 'A1', type: 'PETG', remain: 50 }]);
  assert.strictEqual(s.scorer, 'rule'); // 回退成功
  delete process.env.TRAY_SCORER;
});

t('非法 installScorer 抛错（fail-loud）', () => {
  assert.throws(() => trayScorer.installScorer('', () => {}));
  assert.throws(() => trayScorer.installScorer('x', 'not-a-fn'));
});

console.log('— machineLearning._cover CF 闸收口（v169） —');

const { chooseMachineForSliced } = require('../src/services/machineLearning');

t('PETG-CF 需求 + 仅 PETG 槽 → fail-closed 拒选（原 _fam 误判覆盖）', () => {
  const r = chooseMachineForSliced('Bambu Lab P1S', [
    { name: 'P1S-1', model: 'Bambu Lab P1S', state: 'ready', ams: [{ slot: 'A1', type: 'PETG', external: false, remain: 80 }] },
  ], [], [0.4], 'PETG-CF');
  assert.strictEqual(r.name, null);
  assert.strictEqual(r.noSameModel, true);
});

t('PETG-HT 需求 + PETG 槽（非 CF 跨界 family）→ 覆盖通过', () => {
  const r = chooseMachineForSliced('Bambu Lab P1S', [
    { name: 'P1S-2', model: 'Bambu Lab P1S', state: 'ready', ams: [{ slot: 'A1', type: 'PETG', external: false, remain: 80 }] },
  ], [], [0.4], 'PETG-HT');
  assert.strictEqual(r.name, 'P1S-2');
});

t('exact 覆盖零回归', () => {
  const r = chooseMachineForSliced('Bambu Lab P1S', [
    { name: 'P1S-3', model: 'Bambu Lab P1S', state: 'ready', ams: [{ slot: 'A1', type: 'PLA', external: false, remain: 80 }] },
  ], [], [0.4], 'PLA');
  assert.strictEqual(r.name, 'P1S-3');
});

t('闪铸空料名外挂豁免零回归（v155n）', () => {
  const r = chooseMachineForSliced('FlashForge Adventurer 5M Pro', [
    { name: 'A5P', model: 'FlashForge Adventurer 5M Pro', state: 'ready', ams: [{ slot: 'EXT', type: '', external: true }] },
  ], [], null, 'PLA');
  assert.strictEqual(r.name, 'A5P');
});

console.log('— v185c 选机料池与分发层同源（candidateTrays 分型互斥） —');

// v222c：单喷嘴机二态二选一——归哪一态由机器装载态决定（extLoaded=tray_now 落外挂位）。
// 外挂料在挤出机=外挂态只看外挂；无装载（两路都不在挤出机）= AMS 态只看 AMS（曼波 12-27）。
const x1cMixedAms = [ // 无 extLoaded → AMS 态（外挂只是登记条目）
  { slot: 'AMS 1', type: 'PETG', external: false },
  { slot: '外挂料盘·右', type: 'PETG-CF', external: true },
];
const x1cMixedAmsExtLoaded = [ // 外挂料在挤出机 → 外挂态
  { slot: 'AMS 1', type: 'PETG', external: false },
  { slot: '外挂料盘·右', type: 'PETG-CF', external: true, extLoaded: true },
];

t('v185c 单喷嘴外挂态（外挂料在挤出机）AMS PETG + 外挂 PETG-CF：PETG-CF 需求覆盖通过（原「有 AMS 无视外挂」误判无料）', () => {
  const r = chooseMachineForSliced('Bambu Lab X1 Carbon', [
    { name: 'X1C', model: 'X1C', state: 'ready', nozzles: [{ id: 0 }], ams: x1cMixedAmsExtLoaded },
  ], [], [0.4], 'PETG-CF');
  assert.strictEqual(r.name, 'X1C', '外挂 PETG-CF 应覆盖 PETG-CF 需求（R20261219-001 实案）');
});

t('v222c 单喷嘴 AMS 态（外挂登记在场但两路都不在挤出机，R20261225-005 实况）：PETG 需求走 AMS——选机覆盖通过', () => {
  const r = chooseMachineForSliced('Bambu Lab X1 Carbon', [
    { name: 'X1C', model: 'X1C', state: 'ready', nozzles: [{ id: 0 }], ams: x1cMixedAms },
  ], [], [0.4], 'PETG');
  assert.strictEqual(r.name, 'X1C', `AMS 态：AMS PETG 应覆盖 PETG 需求（basis: ${r && r.basis}）`);
});

t('v222c 单喷嘴 AMS 态：外挂登记条目不进池——PETG-CF 需求 fail-closed（R20261225-006 实况：不再白跑没接的外挂）', () => {
  const r = chooseMachineForSliced('Bambu Lab X1 Carbon', [
    { name: 'X1C', model: 'X1C', state: 'ready', nozzles: [{ id: 0 }], ams: x1cMixedAms },
  ], [], [0.4], 'PETG-CF');
  assert.strictEqual(r.name, null, 'AMS 态无 CF 槽 → 不选');
  assert.strictEqual(r.noSameModel, true);
});

t('v222c 单喷嘴外挂态：AMS PETG 被互斥——PETG 需求 fail-closed（与分发层同池）', () => {
  const r = chooseMachineForSliced('Bambu Lab X1 Carbon', [
    { name: 'X1C', model: 'X1C', state: 'ready', nozzles: [{ id: 0 }], ams: x1cMixedAmsExtLoaded },
  ], [], [0.4], 'PETG');
  assert.strictEqual(r.name, null);
  assert.strictEqual(r.noSameModel, true);
  assert.ok(/互斥/.test(r.basis), `basis 应点明互斥: ${r.basis}`);
});

t('v185c 双喷嘴机 AMS+外挂同池：PETG 与 PETG-CF 需求都覆盖', () => {
  for (const want of ['PETG', 'PETG-CF']) {
    const r = chooseMachineForSliced('Bambu Lab H2D', [
      { name: 'H2D', model: 'H2D', state: 'ready', nozzles: [{ id: 0 }, { id: 1 }], ams: x1cMixedAms },
    ], [], [0.4], want);
    assert.strictEqual(r.name, 'H2D', `双喷嘴机 ${want} 需求应被同池覆盖`);
  }
});

t('v222c 候选缺 nozzles 字段：仍按单喷嘴从严——外挂料装载在机时 AMS PETG 不可见', () => {
  const r = chooseMachineForSliced('Bambu Lab X1 Carbon', [
    { name: 'X1C', model: 'X1C', state: 'ready', ams: x1cMixedAmsExtLoaded },
  ], [], [0.4], 'PETG');
  assert.strictEqual(r.name, null, '无喷嘴信息按单喷嘴从严：AMS PETG 不可见');
});

t('materialMatch 三态口径不变（false/exact/family）', () => {
  assert.strictEqual(materialMatch('PETG-CF', 'PETG'), false); // CF 互斥（基材↔-CF 跨界=拒）
  assert.strictEqual(materialMatch('PETG', 'PETG'), 'exact');
  assert.strictEqual(materialMatch('PETG-HT', 'PETG'), 'family'); // 同基材非 CF 变体
  assert.strictEqual(materialMatch('PLA', 'PLA-SILK'), 'family'); // 同基材双非 CF 变体
  assert.strictEqual(materialMatch('PLA-CF', 'PLA-HF'), false); // 互不为前缀→非家族（口径锚）
});

console.log(`\n${passed} 项全过${process.exitCode ? '（存在失败！）' : ''}`);
