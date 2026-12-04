# v163 五线全量体检第二轮 · 顶层设计蓝图（工作文档）

> 本文档是本轮体检的顶层设计沙盘：五轮迭代的主会话裁决记录。工位报告收编后逐轮更新。

## 基线快照（2026-12-05）
- 代码：25.8k 行 / 63 套测试 / 616 断言绿；dispatcher.js 3800 行（dispatchLocked 320 行居首的大方法 Top12 已摸底）
- 生产：机队 6 台健康无异常日志；v162 视觉工作中状态量已上线
- 上轮（v160）总病根已修：升级机制全链路缺失 + announce 空壳

## 本轮新轴（曼波令 2026-12-05）
1. 所有用户的所有使用方法下都能有解（A 线）
2. 跑通跨品牌全功能命令对接+多层发散（B 线）
3. 新交互模块与功能链路设计迭代（E 线）
4. 代码架构轻量化+稳定性（D 线）
5. 状态机完备性（C 线，常驻轴）

## 五线任务卡（已派发）
| 线 | 工位 | 核心问题 | 产出形态 |
|---|---|---|---|
| A | 用户全路径 | 每条路径走到底，找「用户走投无路」死局 | P0/P1/P2 清单 |
| B | 跨品牌功能矩阵 | 命令能力矩阵+死代码/必败调用+多层发散 | 矩阵表+机会清单 |
| C | 状态机完备性 | 状态×事件矩阵+竞态窗口+去重键生命周期 | 时序图+P0 清单 |
| D | 架构轻量化 | dispatcher/index 拆分提案+静默失败面+泄漏面 | 方案+优先级 |
| E | 交互模块设计 | 信息架构+状态可解释性+新交互提案 | 设计稿+依赖图 |

## 轮次记录

### 轮 1（进行中）：收编与蓝图拼装
- 状态：五线派发完毕；**E 线已回收**（57 分钟 47 工具调用）
- 主会话已备：大方法 Top12 数据、上轮总病根档案对齐

**E 线核心裁决（交互设计轴）**：
- **总病根（E 线）**：信息保真度倒挂——申请人页面（index）信息最贫、审批台（approve）最富；排队原因三渲染（history 原文/正则截断/结构化），申请人拿到最差版本
- **v162 漏洞实锤**：qReason 正则表（status.html:184-189）不含「视觉」关键词——新状态量大概率渲染不出来；guide.html 版本号写死 v158 未更新
- **提案优先级**：b 队列可视化（端点已齐零后端，S-M）→ a 时间轴前端档 → d 拒收自查向导关键词档 → c 催办（唯一新端点）→ history 类型化（a/qReason/d 公共地基，中期）
- **零开发速赢**：qReason 补「视觉」关键词、guide 版本号、取消警告三页统一、「等取件」词汇统一

**D 线核心裁决（架构轻量化轴）**：
- **P0 危险静默**：manager.js:372 specialSlotsStore.get catch→[]（特种槽隔离静默失效，单子会打特种废料）+ manager.js:364 循环依赖防御 catch
- **P1 泄漏**：visualPending 孤儿通道——_settleExternal(:908)/_gateResidueAfterStop(:881) 覆盖闸前不清旧 rid 的 pending（确认有件+机端直打复合场景单调增长且落盘）；修法=对齐 holdQueue 先例补 delete
- **P1 静默**：首轮 reconcile(:621)/notifyReviewers(index.js:112,1796)/bitable 7 处写回全吞
- **拆分方案**（先修锚测试+六闸 Map 收敛 gates 上下文，再动文件）：pure.js（A 纯函数层零 manager 依赖，顺带消灭 reservation.js:866-895 双份 materialMatch）→ acceptance.js（视觉链 1100 行）→ settle.js → external.js → matching.js；dispatchLocked+bindPrinterEvents 永不拆
- **index.js 拆 7 router**（105 端点分组）+路由遮蔽冒烟测试三件套；预计 2967→~700 行
- **死代码**：releaseGate(:531)/completedCount(:510)/visualWatch 遗留
- **启动时序铁律**：dotenv→config 顺序不得变（.env 静默失效实案）；start() 时序常量 45s/10min/60s 一个不能「顺手优化」

### 轮 1 修复批（立即落地，不等五轮）
1. ✅ E 线：qReason 正则补「视觉」关键词（status.html）
2. D 线 P0：manager.js specialSlots/循环依赖 catch 补日志
3. D 线 P1：visualPending 孤儿通道补 delete
4. E 线速赢：guide.html 版本号更新 v162

**B 线核心裁决（跨品牌功能矩阵轴，18 分钟 90 工具调用）**：
- **P1×2**：①`/api/printers/:id/print` 是 22 个控制端点里唯一无品牌守卫的（闪铸直调→TypeError 500，三层死链可整体退役：提交口已封死裸 gcode）；②model 别名 A5P/C5P 撞穿品牌识别（错误登记→闪铸机当拓竹连 MQTT→必败）
- **闪铸命令链缺口**：速度/风扇/温度/移轴/回零/校准/退料/gcode/AMS 切槽 9 类零实现但守卫人话（合格降级）；8898 printerCtl_cmd 系协议存在未核验=升级机会
- **多层发散结论**：拓竹链合格（ERROR STATE 专档+回执超时自愈+分发 3 次重试）；闪铸两步式停止=全场最佳实践；命令×品牌支持散落 5 处无单一事实源（capabilities.js 可扩表）
- **8899 机会**：~M114 实时坐标（视觉 lowBed 闪铸侧板位确认）/速度三命令（需真机核验「受理≠动作」灯控前车之鉴）/G1 移动维持不可行
- **死代码清单**：startPrint 链/sftpPut+SSH2 依赖/P1A1 RTSPS 兜底分支/flashforge listFiles/serviceHalfDead 标记零消费

### 轮 2（进行中）：B 线修复批
1. P1：/print 端点品牌守卫（manager.startPrintOnPrinter）
2. P1：capabilities REGISTRY 补 A5P/C5P/AD5 别名行
3. P2：guide/死代码清单留轮 3 批量处理

**A 线核心裁决（用户全路径轴，35 分钟 72 工具调用）**：
- **P0-1（地雷型）**：REGISTER_INVITE_CODE 启用即双向死局——注册页无邀请码输入框+admin 无创建账号入口（当前未配置未触发）
- **P1×7**：①R 系闸无基准时 v162 轨迹/queueHint 空承诺（验收空转用户干等 24h）②**纯灰区分支不重置 lastAcceptFor——v160f 只修了 cautious 漏了灰区，同款停摆**③「已取件」对 external 闸指路不可达④放弃池 DM 教复刻但白名单 400 挡死⑤申请人特种槽对审批人不可见（指定被静默覆盖）⑥index/status 确认按钮未接两段化语义（假成功撒花）⑦基准采集全 curl 化+无板空防呆（误采脏基准=系统性撞板）
- **修复优先序**：P1-2（一行修 v160f 遗漏）→ P1-1/P2-6（文案按真实能力分支）→ P1-4（DM 一句）→ P1-7（补 UI）→ P0-1（防地雷）

**C 线核心裁决（状态机完备性轴，38 分钟 128 工具调用，运行时探针验证非纯静态）**：
- **C1（P0 状态黑洞）**：sweepStalePrinting 6h 收尾分支 `printer is not defined` ReferenceError（:2492，v160b 引入）——**滞留升级链整体失效**：6h 到点必崩+单机毒化整轮巡检（后续滞留机全跳过）+每 10min 重演
- **C2（P0 僵尸+DM 风暴）**：v161b 指定槽拒收分支不清队列（:1663-1670）——任务成永生僵尸每 60s 重复收尾（DM+终止卡+残件闸+状态机报错刷日志）；用户取消走终态短路径跳过 dequeue=**无任何通道能移出引擎**，持久化重启也杀不死
- **C3（P1）**：humanTerminateTask 守卫放宽后幂等失效（printing 为空时二次调用全量重跑）
- **C4（P1）**：下载/切片分钟级窗口无取消检查点（v160 F5 只堵了秒级下发窗）
- **C5/C6/C7/C8（P2）**：取件码四条摘闸路径漏清/`_stalePrintingRemind` 恢复不清致下单跳过催办直收尾/v162 轨迹无节流挤爆 HISTORY_CAP/grayStreak 有件分支不清零
- 去重键生命周期表：除 C5/C6 外全部完整（v160f 根治有效）

### 轮 3 修复批（A 线+紧急插入 C 线双 P0）
A 线：P1-2 灰区 lastAcceptFor 重置 ✅ / P1-1 无基准真实轨迹 ✅ / P1-4 放弃池 DM 指引 ✅ / P2-1 轨迹去重 ✅
C 线 P0（本轮插入）：C1 一行修 / C2 拒收分支出队+幂等标记 / C3 幂等标记（与 C2 同款）
待轮 4：C4 检查点 / C5 取件码四路径 / C6-C8 卫生批

## 追加推进轮（曼波令「都推进都做」，2026-12-05）

四工位并行（文件域互斥防双写）：
| 工位 | 任务 | 文件域 |
|---|---|---|
| A | E-b 队列可视化全量版（status.html 新卡） | public/status.html |
| B | E-a 时间轴 + E-d 拒收向导 + A-P0-1 邀请码适配 | public/index.html |
| C | D-4 pure.js 拆分 + 消灭 reservation 双份 materialMatch + 测试锚同步 | dispatcher.js + dispatch/pure.js + reservation.js + 测试锚 |
| D | B-① 8899 queryPosition + 死代码清理 | flashforge.js + client.js + manager.js |

主线串行（工位回收后）：E-c 催办端点（dispatcher.js 与 C 工位同文件，等回收）→ 8899 端点接入（index.js 单独动）→ 验收+部署+生产验证。

### v164 交付（commit 71bac0 前批，2026-12-05 午后）
四工位全部验收：A 队列可视化（status.html 六机泳道）/B 时间轴+拒收向导+邀请码拆除/C pure.js（399 行 22 导出，reservation 双份口径消灭）/D 8899 queryPosition+_parseM114；主线 /position 端点+nudgeQueueHolder 催办端点。616 断言绿。

### v165 批（commit 54e7087，2026-12-05 晚）
三线合一，已部署生产（health 200 六机全连）：
1. **gates 上下文收敛**：六闸 Map→`_gateSet/_gateClear/_gateSnapshot` 三原子方法，12 处挂/摘闸点迁移。迁移即修漏 ×2（TTL 路径漏 _externalWatchState、与门漏 C5 迟到回码清）。不可迁三处：failed-stuck 标记/holdQueue manual 豁免/externalBusy 数据载体。
2. **闪铸 8898 三命令**：协议层（_waitForDetailReflect 回读验证，受理≠动作不假成功）+manager 转发+`/ff/speed /ff/fan /ff/temp` 端点（reflected:false 回 202）。
3. **printers 路由组拆分**（G 工位）：33 端点→routes/printers.js+shared.js，index.js 2991→2339 行，防护三件套（启动自检 fail-fast+遮蔽测试+挂载锚）。

### v165 第二步（进行中，2026-12-05 深夜）
- 工位：acceptance.js 拆分（installAcceptance 原型挂载，验收+闸运维域 ~35 方法）/ G 续作 reservations 路由组（21 端点）
- 主线：guide v162→v165 速赢 ✅ / 本蓝图更新 ✅
- 待办：工位回收验收→全量→提交→部署；文档维护（交付文档+README 对齐）

### 轮次历史（前五轮，2026-12-05 上午）
