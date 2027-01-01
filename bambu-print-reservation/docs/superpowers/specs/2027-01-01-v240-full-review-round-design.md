# v240 轮：全项目审查 + 文件处理/分发链推进 + 管理 UI 迭代（设计说明）

日期：2027-01-01 · 项目：bambu-print-reservation · 状态：曼波令「整体架构给自己先列计划书再落地部署，完成本轮后完成 git 和文档维护」——本轮不等中途审批，计划书落仓库随时可叫停。

## 1. 目标与理解（写回，可纠正）

曼波原话：「审查全项目，继续推进文件处理和分发链路，管理系统 ui 继续设计和迭代 ui 并创造新功能落地，整体架构给自己先列计划书再落地部署，完成本轮后完成 git 和文档维护工作」。

我的理解（假设已标出）：
- 一轮自治迭代：四域只读审查 → 修复 P0/P1（P2 按「同族病」成批）→ 落地三个新管理功能 → 一次部署 → git/DEVLOG/文档/记忆收尾。
- 假设①：新功能优先「后端已有数据、前端缺失」的管理能力，不做大改后端架构。
- 假设②：本轮只部署一次（`npm run push`），部署时 H2D/X1C 在打——服务重启只影响控制面，printing/inFlight 已落盘可 reconcile（历次部署实证）。
- 假设③：C5P 相机硬件线已挂起（01-01 曼波「到此为止，先暂时走直出」），本轮不碰。
- 假设④：视觉算法新判据（v219 迭代批）、大文件拆分重构、权限模型变更不在本轮范围，只记录不实施。

## 2. 本轮范围

**In**
- v240 X1C 升板改定高（−40 一步，`fixedHeight:true`）——01-01 X1C 取件闸挂 7.5h 实案的根治：旧基准=校准后高位首拍，验收帧=完件后升板帧，不同 Z。
- 全量闸漂移修复（v227 文档静态锚随 v239 重写更新）。
- F1 观察台「视觉诊断面板」+ 一键重定基准。
- F2「直出模式」徽标。
- F3 分发流水线看板。
- 审查修复批（四域报告回来后按严重度结算）。
- 收尾：全量闸 → 部署 → MARK_OK → git → DEVLOG/README/PRINTER-LAN-API → 记忆。

**Out**：C5P 相机、视觉判据、重构、权限模型。

## 3. 设计

### F1 视觉诊断面板
- 痛点：01-01 X1C 被细网格误拦 7.5h，根因（基准拍摄协议 vs 验收协议不一致）只能 SSH 翻日志看帧才知道。管理员在观察台应能直接看到：该机升板计划、基准 provenance（协议/时间/来源）、协议是否过期、最近一次判定（时间/结论/否决原因/帧）、相机健康度、取件闸。
- 后端：
  - `visualEvidence.analyzeBedPlate` 导出口包一层 `withLastVerdict`——每次判定（含抛错）记入内存 `LAST_VERDICT`（键=机名），零调用方改动；新增导出 `getLastVerdict(printerName)`。
  - `GET /api/printers/:id/visual-status`（requireUser()）→ `{ printer, plan:{key,desc,calibrated,dir,stepMm,steps}, baseline:{exists,at,provenance,stale}, lastVerdict, cameraHealth, receiptHold, directOut:{enabled,autoReleaseMs} }`。
- 前端：观察台机卡新增「🔬 视觉诊断」面板（所有登录用户可看；admin 多两个按钮：🔄 重定基准=既有 `POST /:id/empty-baseline`、👁 立即巡检=既有 `GET /:id/visual-inspect`），数据按机 30s 缓存，stale 基准显示橙色「协议已变，板空窗口将自动重采」。

### F2 直出模式徽标
- 痛点：C5P 现走 `HOLD_AUTO_RELEASE_MS_C5P=300000`（取件闸 5 分钟自动放行、无视觉确认），但观察台/队列页看不出这台机是「直出」还是「视觉确认」，申请人以为在等视觉。
- 后端：`/api/printers` 每机透出 `holdAutoReleaseMs`（正数或 null）——与 acceptance.js sweep 的键算法同口径（机名大写剔非字母数字）。
- 前端：观察台机卡状态行加「⏩ 直出模式」徽标（title 说明 N 分钟自动放行、无板面确认）；队列总览里assigned 该机的排队单旁同徽标。

### F3 分发流水线看板
- 痛点：「卡在哪、卡了多久、谁被谁挡住」要翻三个页面拼。
- 后端：纯函数 `pure.pipelineStages({queue, printing, holds, visualPending, fleet, storageHold, givenUp, now})` → 阶段计数（排队/等取件闸/等视觉/打印中/等回执/放弃池/离线机）+ 在打清单 + 闸清单（含直出倒计时）+ 滞留 Top 5（等了多久、被什么挡）。`getQueueSnapshot` 追加 `enqueuedAt`。`GET /api/dispatch/pipeline`（requireUser()）。
- 前端：数据看板新增「🧭 分发流水线」卡片：阶段 chips + 滞留 Top 表。

## 4. 测试与部署
- 新测试 `test/v240-management-ui-test.js`：withLastVerdict 记录（正常/抛错两路）、pipelineStages 分桶（含等闸/等视觉/离线/直出倒计时）、静态锚（路由/面板/徽标/字段）。
- 既有测试更新：h2d-lift-config-test、v221-visual-z-consistency-test（X1C 计划键 `cal:1/40/1`）、v227 文档锚。
- 全量闸 `npm test` EXIT=0 → `npm run push` → 部署后 MARK_OK（grep 生产机文件确认 lift-config/路由/面板落了；`/api/printers` 含 holdAutoReleaseMs；`/api/dispatch/pipeline` 200）。

## 5. 风险
- X1C 改定高后首轮：老基准 provenance=first-shot ≠ cal:1/40/1 → 视觉可能再拦一次；取件回执确认或 admin 清闸后 `_rebaselineIfAged` 自动重采，之后正常。
- F1 的 lastVerdict 是进程内存态，重启即清（面板标注「服务启动后」）。
- 审查修复批若含分发状态机改动，必须跑 receipt-gate/receipt-pool/external-release/v236/v237 全绿再部署。
