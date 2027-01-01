# v240 全项目审查轮 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 一轮完成四域审查修复 + X1C 视觉误拦根治 + 三个管理新功能（视觉诊断面板 / 直出模式徽标 / 分发流水线看板），部署并收尾 git 与文档。

**Architecture:** 后端只做加法——新只读端点两个（`/:id/visual-status`、`/api/dispatch/pipeline`）、DTO 加两个字段（`holdAutoReleaseMs`、`enqueuedAt`）、判定导出口包一层记录器；分桶逻辑进 `dispatch/pure.js` 纯函数可单测。前端在既有「面板拼装」结构上加面板/徽标/卡片，不引入框架。X1C 升板计划改一行配置，基准由既有 v221 协议治理自动重采。

**Tech Stack:** Node.js CommonJS / Express / 原生 HTML+JS（public/）/ 自研 stub 测试（`node test/*.js`，`npm test` 全量闸）。

**Spec:** `docs/superpowers/specs/2027-01-01-v240-full-review-round-design.md`

## Global Constraints

- 版本号 v240；部署唯一入口 `npm run push`（不带参数）；部署后必须 grep 生产机文件验证版本真落了。
- 所有新写/读端点必须鉴权：读 `requireUser()`，写 `requireUser('admin')`；敏感字段（accessCode/serial）不进新 DTO。
- 机名归一键算法三处同口径：`String(name).toUpperCase().replace(/[^A-Z0-9]/g, '')`。
- 视觉链改动不得削弱 fail-closed（细网格/板位/diff-conflict 否决一律保留）。
- 每个行为改动带新断言；全量闸 `npm test` EXIT=0 才允许 push。
- 提交消息单行 subject（≤72 字）+ body 要点；DEVLOG 文末追加 v240 条目并更新头部「当前最新」指针。

## Review Focus

1. 服务重启后 `getLastVerdict` 为空——面板应显示「服务启动后尚无判定」，不得渲染 undefined。
2. `visual-status` 对无基准的新机——`baseline.exists=false, provenance=null, stale=null`，面板显示「未采基准」+ admin 可采。
3. 直出 env 配了非数字/0/负数——`holdAutoReleaseMs=null`，不出徽标（与 acceptance sweep 判定同口径）。
4. 队列单的 assignedPrinter 离线——pipeline 归「等机回线」提示而非「等取件闸」，不得除零或 NaN 分钟。
5. admin 以外用户访问视觉面板——只读展示，无重定基准/巡检按钮；直接调 POST 仍被 403 拦（既有鉴权）。

---

### Task 1: X1C 升板改定高（已落地，补记录）

**Files:** Modify `src/services/dispatch/lift-config.js:40`（`{ match: /X1C/i, dir: 1, mm: 40, steps: 1, fixedHeight: true }`）；Test `test/h2d-lift-config-test.js`、`test/v221-visual-z-consistency-test.js`。

- [x] Step 1: 改配置行 + 注释写明 01-01 实案根因
- [x] Step 2: 测试锚改 `cal:1/40/1`、steps=1、calibrated=true；新增「旧 first-shot 基准 ≠ 新定高协议 → stale=true」断言
- [x] Step 3: 跑三文件 `node test/h2d-lift-config-test.js && node test/v221-visual-z-consistency-test.js && node test/v230-x1c-lowbed-conflict-test.js` → 全绿（16/13/3）

### Task 2: 全量闸漂移修复（已落地）

**Files:** Modify `test/v227-creator5-camera-no-streamctrl-test.js:63`。

- [x] Step 1: 文档锚改为稳定子串 `停发 streamCtrl open/close`，并加 v239 勘误锚 `1.9.9 实测推翻此口径`
- [x] Step 2: `node test/v227-creator5-camera-no-streamctrl-test.js` → 4/4

### Task 3: 判定记录器 + 视觉诊断数据口（F1 后端）

**Files:** Modify `src/services/visualEvidence.js`（module.exports 处）；Modify `src/routes/printers.js`（`GET /:id/empty-baseline` 之后）。

**Interfaces:**
- Produces: `visualEvidence.getLastVerdict(printerName) → null | { at:number, empty:boolean|null, cautious:boolean, lowBed:boolean, veto:string|null, note:string|null, frame:string|null, error?:string }`
- Produces: `GET /api/printers/:id/visual-status → { printer, plan:{key,desc,calibrated,dir,stepMm,steps}, baseline:{exists:boolean, at:string|null, provenance:object|null, stale:boolean|null}, lastVerdict, cameraHealth:object|null, receiptHold:object|null, directOut:{enabled:boolean, autoReleaseMs:number|null} }`

- [ ] Step 1: 写失败测试 `test/v240-management-ui-test.js`（节 A）：`analyzeBedPlate('T-X','/nonexistent.jpg')` 抛错后 `getLastVerdict('T-X').error` 为字符串且 `at` 为数字；静态锚 printers.js 含 `router.get('/:id/visual-status'`
- [ ] Step 2: 跑测试确认失败
- [ ] Step 3: 实现 `withLastVerdict` + `getLastVerdict`，导出 `analyzeBedPlate: withLastVerdict(analyzeBedPlateV2), getLastVerdict`
- [ ] Step 4: 实现 `/:id/visual-status`（`requireUser()`；plan=resolveLiftPlan(fleet)，stale=exists ? baselineProvenanceStale : null；directOut 由 env 键算）
- [ ] Step 5: 跑测试通过

### Task 4: DTO 字段 + 队列快照时间戳（F2/F3 后端）

**Files:** Modify `src/printer/manager.js` getApiStates（cameraHealth 之后）；Modify `src/services/dispatch/settle.js:417` getQueueSnapshot。

**Interfaces:**
- Produces: `/api/printers[].holdAutoReleaseMs: number|null`
- Produces: `getQueueSnapshot()[].enqueuedAt: number|null`

- [ ] Step 1: 测试（节 B）静态锚：manager.js 含 `holdAutoReleaseMs:`，settle.js 快照含 `enqueuedAt:`
- [ ] Step 2: 实现（manager 用同口径键算法读 `HOLD_AUTO_RELEASE_MS_<KEY>`，非正数→null）
- [ ] Step 3: 跑 `node test/manager-display-status-test.js`、`node test/receipt-gate-test.js` 不回归

### Task 5: 流水线纯函数 + 端点（F3 后端）

**Files:** Modify `src/services/dispatch/pure.js`（文末 module.exports 前加 `pipelineStages`）；Modify `src/routes/dispatch.js`（字面路径段）。

**Interfaces:**
- Produces: `pure.pipelineStages({ queue, printing, holds, visualPending:[], fleet, storageHold:[], givenUp:[], now }) → { stages:{queued,waitingHold,waitingVisual,printing,receiptHold,givenUp,storageHold,offlinePrinters}, printing:[], holds:[], stuckTop:[] }`
  - holds 元素：`{ printerId, printer, recordId, sinceMs, waitedMin, autoReleaseMs, autoReleaseInMin|null }`
  - stuckTop 元素：`{ applicationNo, recordId, fileName, applicant, assignedPrinter, waitedMin, isUrgent, blocking }`，blocking ∈ `'取件闸(R…)' | '机在打(…)' | '机离线' | '等视觉确认' | '排队中'`；按 waitedMin 降序取前 5
- Produces: `GET /api/dispatch/pipeline`（requireUser()）→ `{ at, ...pipelineStages }`

- [ ] Step 1: 测试（节 C）：合成 queue/printing/holds/fleet——断言各桶计数、离线机归「机离线」、直出倒计时、Top 5 排序、空输入全零不抛
- [ ] Step 2: 跑测试确认失败
- [ ] Step 3: 实现 pipelineStages + 端点
- [ ] Step 4: 跑测试通过

### Task 6: 前端——视觉诊断面板 + 直出徽标 + 流水线卡片

**Files:** Modify `public/status.html`（机卡组装处 `return quickBar + …` 前加 `visualSection`；机卡状态行加直出徽标）；Modify `public/dashboard.html` + `public/dashboard.js`（新增「🧭 分发流水线」卡片）。

**Interfaces:**
- Consumes: Task 3/4/5 的端点与字段。
- Produces: `visualSection(p)`（status.html）渲染「🔬 视觉诊断」；`loadVisualStatus(id)` 带 30s 缓存；admin 按钮 `rebaseline(${p.id}, name)`、`runInspect(${p.id})`。

- [ ] Step 1: 测试（节 D）静态锚：status.html 含 `visualSection`、`直出模式`、`/visual-status`；dashboard.js 含 `/api/dispatch/pipeline`
- [ ] Step 2: 实现面板/徽标/卡片（innerHTML 拼接一律 `esc()`；时间用本地 `fmtDur`；无数据占位「—」）
- [ ] Step 3: 跑 `node test/v240-management-ui-test.js` 全绿；`node --check public/status.html` 不可用→用 `node -e "new Function(fs.readFileSync('public/status.html','utf8').match(/<script[^>]*>([\s\S]*?)<\/script>/g)…)"` 抽脚本段做语法检查

### Task 7: 审查修复批（四域报告回来后结算）

**Files:** 由报告决定；每域一个测试文件 `test/v240-audit-<域>.js`。

- [ ] Step 1: 汇总四域报告 → 按 P0/P1 全修、P2 同族批列出清单写入本节「结算表」
- [ ] Step 2: 逐条修复 + 每条带断言
- [ ] Step 3: 相关域既有测试全绿（分发域必跑 receipt-gate/receipt-pool/external-release/h2d-stuck-fix/v236/v237）

### Task 8: 部署与验证

- [ ] Step 1: `npm test` → EXIT=0
- [ ] Step 2: `npm run push` → EXIT=0
- [ ] Step 3: MARK_OK：生产机 grep `lift-config.js` 含 `steps: 1, fixedHeight: true`；`printers.js` 含 `visual-status`；`dispatch.js` 含 `/pipeline`；`/api/printers` 含 `holdAutoReleaseMs`；`/api/dispatch/pipeline` 200；观察台页面加载无 JS 错误（DOM 快照）

### Task 9: 收尾——git / DEVLOG / 文档 / 记忆

- [ ] Step 1: DEVLOG 文末追加 `## v240` 条目（提交说明+改动要点+踩坑）+ 头部「当前最新」指针
- [ ] Step 2: README 能力清单补三功能；PRINTER-LAN-API 无需改（非打印机协议）
- [ ] Step 3: `git add` 本轮文件 → commit（subject 单行+body）→ `git push`
- [ ] Step 4: 记忆：v240 轮结算（含审查结算表、X1C 根因记忆更新为已修）
