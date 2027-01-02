# v242+ 下一轮设计计划书 · 视觉安全收口 + 文件链卫生 + 机队台账（2027-01-03）

> 输入：v241 全项目审查批（四路只读工位 A 分发 / B 视觉 / C 文件链 / D 前端路由 + E 文档一致性）结算后的遗留清单；
> 官方手册调研（Bambu Lab 官方第三方集成文档 / Fleet Hub 开发者中心 / Flashforge 无官方 API 现状）。
> 本计划书是 v241 之后 2-3 个批次的施工图；每批独立走「测试→push→DEVLOG」闭环。

## 0. 官方手册输入（v241 调研结论）

- **Developer Mode**（官方 wiki《Third-party Integration》）：LAN 模式下的官方出口——启用后第三方软件（本系统）行为等同旧固件，发起打印任务/控制运动温度 AMS/校准**无需 Bambu Connect 授权验证**。⚠ 链路含义：**若机端固件自动升级且未开 Developer Mode，本系统下发 project_file 可能被新授权机制拦截**—— manifests 为「任务下发失败」的新故障模式。→ 本轮落地「机队固件台账」（见 §3-N1），把每台机的固件版本与 Developer Mode 可用性纳入观察台可见面。
- **Bambu Local Server**（官方，企业向）：本地 HTTP API（打印机发现/状态/低频快照/批量控制/文件管理/AMS 任务），SDK 需申请审核。→ 列为**调研项**不立项：若申请通过可替代部分自研 MQTT/FTPS 链路，申请周期与协议覆盖未知，先不动现网稳定链。
- **Fleet Hub**（官方云端机队 API）：需企业授权申请。→ 同上，仅记录候选。
- **Flashforge**：官方无任何公开 API 文档（查证 2027-01-03 复核），8898/8899/8080 全靠社区逆向+真机实测——维持「实测为准」，PRINTER-LAN-API.md 为唯一档案（v241 已修复其结构性损坏）。
- 参考链接：官方第三方集成 `https://wiki.bambulab.com/en/software/third-party-integration`；OpenBambu 社区协议参考 `https://wiki.openbambu.org/reference/lan-protocols`（本机直连超时，部署机可达时补抓核对 MQTT 字段）。

## 1. v242 批：视觉安全收口（B 域遗留，压件风险优先级最高）

**Goal**：把 B 域审查挖出的 P0/P1 残余全部闭环，v219 迭代批（热块判别器+H2D 标定+回放 ≥5 轮）随批完成。

### T1 复查链/确认链门态护栏（B-P1-C）
- Files: `src/services/dispatch/acceptance.js`（acknowledgeReceipt 判定前、releaseExternalVisual snap 后）
- 接口：两链 snap 后 `doorOpen===true` → 不判定不直放，转待核/转人工（与 visual-chain.js:100 既有守卫同口径）。
- 验收：帧库既有开舱帧用例 + 新断言两处护栏静态锚。

### T2 互证补两档（B-P1-1 / B-P1-4）
- Files: `src/services/visualEvidence.js`（compareWithBaseline 互证三出口 → 五出口）
- 新增出口①：`diffV.empty===null`（灰区）→ 本征结论降级为灰区（不判空不判有件，走既有灰区链）——黑中小件盲区收口；仅 `diffV.empty===true` 维持本征判空。
- 新增出口②：`diffV.features.window` 非空（v201 窗口通道命中）→ `veto:'window-hit'` 闸保持。
- 验收：回放矩阵全帧 + 新造合成帧断言；**全帧矩阵红了先修判定再 push**。

### T3 热块板内/板缘判别器（v219 计划项，B 域确认只差一次求交）
- Files: `src/services/visualEvidence.js`（fineObjectScan hit 帧上，hot 外接框 × locatePlateRegion 板 bbox 交占比）
- 语义：板内占比高=物体（维持 veto）；贴板缘/出板=板位移 → 转 `_recheckWithLift` 升板复审链（v230/v231 语义衔接），不再恒转人工。
- 验收：白环三帧（板内）维持 veto + 既有板位移帧走升板复审。

### T4 白环三帧入回放矩阵（v218 承诺的回归锚缺位补齐）
- Files: `test/fixtures/replay/labels.json`（accept-white-ring-1240 / base-complete-white-ring-1239 / true-empty-1202-baseline 打标进矩阵，expect=occupied/empty）
- ⚠ 白环帧进矩阵后 T1-T3 改动若引发新 FAIL，属「白名单外新 FAIL」即红——先修再推。

### T5 H2D/X1C 窗口通道标定（探针已跑，本批不落 env——待帧库扩充）
- 探针已入库：`scripts/window-calib-probe.js`（离线跑回放帧库 delta 包络，可重复执行）。
- 2027-01-03 探针结果：H2D 单通道可行带 dDark∈(1.67, 3.22]（白环 3.22/4.66 vs 玻璃透光 1.31/1.38，suggest occDark≈2.4）但判有件组仅 3 帧；X1C 四通道可行（dDark/dChroma 带宽 0~29.9/1.6~33.5）但判有件组仅 1 帧（单帧锚定过拟合风险高）。
- **不落生产 env 的原因**：标定生效 → windowOccupiedEvidence hit → envReconstruct 降级恢复 → glasslight 两帧（labels expect=occupied 的 v216 安全语义）可能判空——语义回退需实跑验证+曼波点头，且当前样本量不足以钉死阈值带。路径：补帧（判有件组 ≥5 帧）→ 重跑探针 → 实验室环境验跑回放矩阵 → labels glasslight 改回 empty（预告路径）→ 曼波确认后落生产 env。

### T6 兜底顺延档（B-P0-B 增强；2027-01-03 曼波裁决：做，env 开关默认关）
- `sweepReceiptHoldTtl` 兜底摘闸前试拍一次轻判定，occupied 则顺延一档（+autoMs）；试拍失败（真 dead）维持现行为放行。
- `HOLD_AUTO_RELEASE_RECHECK=1` 才启用，默认关——C5P 现状（采集层零帧）试拍必失败=零增益，开关给「相机时好时坏」的机器留旋钮。

## 2. v243 批：文件链卫生（C 域遗留）

- **E 同步 IO**（P1）：复刻链/slice-layers/提交链 readFileSync 换 promises + stat 前置闸（`src/services/reservation.js:557`、`src/routes/shared.js:28`、`src/routes/reservations.js:161,695,673`）。
- **旧-2 绝对路径下发**（P1）：提交/复刻/PUT 响应统一过 slimReservationDetail；`/status/*` 三端点照改（`src/routes/reservations.js:603,832,858,934,73-101`）。
- **旧-3 入库缓冲峰值**（P1）：`createSampleFromReservation` 12×200MB 即用即弃（`src/services/reservation.js:732-737`）。
- **C 孤儿上传清扫**（P1）：周期任务对照 records 清扫 UPLOAD_DIR 无主超龄文件。
- **D oriented-*.stl 孤儿**（P2）：cleanupStaleSliceCache 正则补 stl 分支。
- **F ledger 轮转**（P2）：materialLedger.jsonl 按大小分段 + 读侧尾段化。
- **G sliceRunCache 主动过期**（P2）：set 时挂 setTimeout。
- **H cameraSnapshots 保留期**（P2）：30 天周期清理。
- **旧-5 非终态单清理**（P2）：updatedAt 超 90 天非终态单纳入清理+fileCleaned 标记。
- **旧-4/旧-6**（P2）：先 stat 后读；binary STL solid 双判据。

## 3. v244 批：机队台账 + 新功能（官方手册输入落地）

- **N1 机队固件/Developer Mode 台账**（官方手册直接产物）：探明 MQTT 报文固件版本字段（raw print 键）→ `getApiStates` 透出 `firmwareVersion` → 观察台机卡展示 + visual-status 同步透出；Developer Mode 状态无直接报文字段，以「下发任务被 0x… 授权类错误码拒收」事件聚合留痕（errorCodes.js 新增授权拒收码组）。价值：固件升级后第一时间发现「第三方下发被拦」新故障模式。
- **N2 AMS 断料对称登记**（v222 遗留待裁决，需曼波点头）：断料登记/播报当前只按本单料路判方向（v222b），AMS 侧对称登记未做——裁决后随批。
- **N3 耗材/颜色指定入口**（v230 遗留线索）：v230-b 记忆「耗材/颜色指定入口缺失线索仍未定位」——先勘察提单表单→审批卡→分发链的颜色指定链路断点，再立项。

## 4. 链路维护优化清单（低风险随手批，可并入任一批）

- push.js 解压前 mv 旧目录留 1 份回滚位 + 写版本戳文件（C-10 前半）。
- pm2-logrotate 或日志时间戳包装（C-10 后半）。
- D 域纵深余项：approve.html onclick jsq 统一 / index-list.js esc 统一 / taxonomy 渲染 esc / status.html Number 守卫×3 / queue 失败「数据截至 HH:MM」标注 / N4 权限面板 jsq+gid 字符白名单。
- dispatchLearning.js 头注诚实化（②③能力未接线标注）。
- A 域遗留 #10：amsCoversColors/findTray 补 materialPrefer 优先命中（行为增强，须带回放与选机回归断言）。
- B-P1-D：验收链 veto/连续有件 ≥N 轮时查 baselineProvenanceStale 先重采再判（01-01 X1C 7.5h 形态机制根治；改动面大故列此项不并入 v242）。

## 5. 裁决记录（2027-01-03 曼波四项已裁）

1. **/api/dispatch/queue 可见性 = 维持全员全量**（排号屏语义，受控机隔离是操作面防误操作非保密）——零改动，本条结案。
2. **AMS 断料对称登记 = 先勘察再定；勘察已完（2027-01-03）：正确性缺口成立**——candidateTrays（pure.js:288）读实时报文但断料槽 type 不变区分不出，AMS 槽级断料无过滤；登记又只按本单料路方向（v222b）→ 二态机另一路/空闲期断料漏登记 → 下一单选中断料槽白跑停机。修法=登记触发放宽为任何 AMS 断料 HMS + TTL 报文回填洗槽（v215 配方）。**待曼波看完勘察结论点头后立项**（建议排 v243 批）。
3. **T6 兜底顺延档 = 做，env `HOLD_AUTO_RELEASE_RECHECK=1` 默认关**（见 T1-T6 节更新）。
4. **Bambu Local Server SDK = 暂不申请**——v244 固件台账（N1）做预警先行，出现「下发被授权机制拦」实际信号再申请。

## Global Constraints（沿用 v240 批纪律）

- 视觉链改动不得削弱 fail-closed；判定改动必须过回放矩阵（白名单外新 FAIL 即红）。
- 行为改动带新断言；`npm test` EXIT=0 才 push；部署后 grep 生产机文件验证版本真落。
- 版本号顺延（v242 起）；DEVLOG 文末追加+头部指针同批。
- 官方手册口径变化（Developer Mode 授权机制）进 PRINTER-LAN-API.md 时单独成段，不与实测段混写。
