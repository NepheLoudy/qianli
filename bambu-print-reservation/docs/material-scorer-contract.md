# 耗材槽位评分器 · 算法侧协作契约（v169）

> 算法侧（特征回归/学习权重）由外部协作者实现，本仓只供**接口插槽+数据管道+shadow 对照**。
> 本文档是协作契约——接口变动必须同步改本文并知会算法侧。

## 架构总览

```
任务开打（dispatcher._dispatchOne）
  └─ buildAmsMapping(task, printer, fileMeta)     [dispatch/pure.js]
       ├─ 硬闸层（在评分之前，算法侧不可见也不可翻案）：
       │    materialMatch v161 CF 互斥 / 特种槽隔离 / 外挂排除 / trayAllowed 排除项
       ├─ autoMapEntry 现行规则选槽（exact>family→色差最近）——选槽结果由它决定
       └─ trayScorer.score(...)                        [services/trayScorer.js]
            ├─ shadow（默认）：结果只随台账落档，不影响选槽
            └─ active（TRAY_SCORER_MODE=active）：留待曼波裁决后接线
  └─ materialLedger.appendDecision(...)             [services/materialLedger.js]
       决策快照 → material-ledger.jsonl（候选槽全量+mapping+method+basis）

任务收尾（dispatch/settle.js）
  ├─ completeTask   → appendOutcome({outcome:'success', actualMinutes})
  ├─ failTask       → appendOutcome({outcome:'fail', reason})
  └─ humanTerminateTask → appendOutcome({outcome:'cancelled', reason})
       同 decisionId 关联 → ledger.pair() 即训练样本流
```

## 算法侧接入方式（trayScorer.js）

```js
const { installScorer } = require('./src/services/trayScorer');
installScorer('my-feature-regression', (task, candidates, slotStats) => {
  // task: {materialType, color}——color 可能是 hex 或色名或 null
  // candidates: 已过硬闸的候选槽 [{slot, type, colorHex, remain, active, external}]
  // slotStats: {slotKey: {ok, fail}}——历史槽位成功率（可空对象）
  // 返回：{ranked: [{slot, score, ...}], basis: '...'}——ranked 必须是 candidates 子集排序
  return { ranked, basis: '特征回归 v0：参考了 N 条历史案例' };
});
```

生效开关（环境变量）：
- `TRAY_SCORER=my-feature-regression`——选用哪个评分器（`rule`=只用规则基线）
- `TRAY_SCORER_MODE=shadow|active`——shadow（默认）只记录；active 生效需曼波裁决

## 三条铁律（违反即合并被拒）

1. **硬闸不可翻案**：candidates 是硬闸过滤后的集合，评分器**不得**试图给被闸排除的槽翻案，
   也**不得**自行重新实现材料安全逻辑（CF 互斥口径唯一权威=`dispatch/pure.materialMatch`）。
2. **fail-open**：评分函数抛错/返回非法 → trayScorer 静默回退规则基线（每评分器 warn 一次）。
   评分器 bug 绝不允许打断开打主链——不要在评分器里做任何有副作用的操作。
3. **ranked 是子集排序**：不得发明 candidates 之外的槽位；score 数值域不限但必须可比较。

## 训练数据管道（materialLedger.js）

- 文件：`$PRINTER_SNAPSHOTS_DIR/material-ledger.jsonl`（env `MATERIAL_LEDGER_FILE` 可改）
- 决策行 `kind:'decision'`：task 特征（recordId/applicationNo/fileName/machineModel/
  materialType/color/autoSliced/estMinutes/quantity）+ printer + candidates 全量 +
  mapping + method（auto/prefTrays/prefTray）+ colorNotes + basis（shadow 评分依据）
- 结算行 `kind:'outcome'`：success/fail/cancelled + actualMinutes + reason
- 读取 API：`ledger.read(filter)` / `ledger.pair()`（decision↔outcome 配对）/ `ledger.stats()`
- 同单重试会生成多条决策（各自独立 decisionId）——训练侧按 pair() 关联后自行取舍
  （建议：取每单最后一次 outcome，失败样本权重降权可参考 paramModel.OUTCOME_WEIGHTS）

## 已知数据局限（算法侧须知）

1. **样本冷启动**：台账从 v169 部署起积累，历史单无决策快照；槽位历史（slotStats）
   只覆盖审批人工指定的槽（`review.dispatch.trays`），自动映射槽位从 v169 起才有台账。
2. **candidates 是决策时刻快照**：机端料位在打印期间可能被人工更换——outcome 与
   candidates 之间不保证槽位状态一致。
3. **color 通道双轨**：用户色仅 hex 参与映射（色名只进 colorReference 表），
   `task.color` 可能是色名——算法侧自行决定是否解析（config.colorReference 可用）。
4. **method 字段**：`prefTrays`/`prefTray`（审批指定，指定即权威）的决策**不适用**于
   学习选槽——只有 `method:'auto'` 的样本反映真实匹配决策。

## 测试与验证

- 单测：`test/tray-scorer-test.js`（规则基线/CF 互斥/fail-open/shadow 模式）
- 台账冒烟：`PRINTER_HOSTS= node -e "require('./src/services/materialLedger').stats()"` 后核对计数
- 上线对拍：shadow 期比较 `basis`（评分器 Top1）与实际 `mapping` 的一致率——
  一致率与 outcome 分组优势（评分器 Top1 vs 实际选择的成功率差）是 adopt 裁决依据。
