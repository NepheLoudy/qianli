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

### v166（commit 673532c+234765a，2026-12-05）✅ 已部署
- acceptance.js 拆分（29 方法，installAcceptance 原型挂载首例+helpers 注入）：dispatcher.js 3593→2321
- reservations 路由组（21 端点，含 500 行提交口）：index.js 2339→1304；自检 IIFE 方法敏感化实战拦出 POST /:id/slice-preview 序漂移
- 文档批 ff81ffd：DEVLOG v162-v165 归档/README 三段/guide v165

### v167 结清轮（曼波令「把所有未完成项目一次结清，完成下一轮相同的审查和迭代设计工作推进」，2026-12-05）
**四工位并行（文件域互斥）+ 三工位同撞 bigmodel 5h 限额（08:58 重置）——主体工作均已完成、中断在验证收尾，主会话接手收尾**：
| 工位 | 交付 | 状态 |
|---|---|---|
| D1 | settle.js(12)/external.js(4)/matching.js(10) 三域拆出，dispatcher.js 2321→1255（三轮累计 3876→1255 瘦身 68%） | 主体✅ 收尾主线接手 |
| D2 | training(20)/dispatch(11)/auth(11)/print(9) 四路由组，index.js 1304→407（三轮累计 2991→407 减 86%），挂载序保持 | 主体✅ |
| A2b | 三命令前端指令条/打印态守卫/半死标接线/基准防呆/startPrint 三层死链+sftpPut+ssh2 退役 | 主体✅ 锚精度主线修 |
| A2a | index.html/approve.html 遗留（P1-3/P1-5/P2-2/词汇统一/estMinutes+日期筛选） | 运行中 |

**主线接手收尾**：①死代码清理——v128 与门死链整条退役（releaseGate 零写入死 Map+_autoGateOpen 恒假+_maybeOpenGate 零调用，三代 grep 实锤）+completedCount；②碰巧通过锚四处加存在性守卫；③receipt-gate 固定 80ms 改确定性轮询；④拆分完整性回归测试 split-integrity-test（静态未定义引用+运行时挂载，C1 同款 ReferenceError 结构性防线）；⑤两测试文件 Edit 行尾翻转还原 LF（工位前科第 5/6 踩）。

**真机核验 5 项收口（2026-12-05 凌晨 A5P/C5P 空闲态）**：三命令机端全 ACK `{code:0,Success}` 但**空闲态全部空转**（速度/风扇/目标温度一个不变、喷嘴不加热，双机一致=固件族共性）——「受理≠动作」实锤，reflected 回读+HTTP 202 语义正确且必要；本地钳位 200→150/10→50 ✓、非法入参 400 ✓、五回读字段双机真实存在 ✓。据此加 manager 打印态守卫（仅 PRINTING/PAUSE 放行）+前端置灰。**open_thread：打印态生效性核验**（下次闪铸机在打时 node scripts/ff-verify.js <id>）。

**环境事实入档**：小电脑是 Windows（Git Bash，home=C:\Users\mechax），非 Linux。

### 第三轮五线体检（进行中，对象=HEAD 679c89f）
- 新焦点：拆分后结构健康度（依赖环/helpers TDZ/新暴露死代码/静默失败面）、与门化简等价性、持久化兼容（删字段后旧 state 恢复）、控制端点×品牌守卫矩阵、capabilities 单一事实源契约、history 类型化地基契约
- B/C/D 三线已派（general-purpose，不读 A2a 在改的三个前端文件）；A/E 两线待 A2a 回收后派
- 体检后：修复迭代批（含 capabilities 扩表/history 类型化两个设计项实现）→ 提交部署 → 文档+git 维护

**D 线核心裁决（架构健康度轴）**——结论：拆分结构健康，P0 未命中。实测：split-integrity 10/10、route-shadow 7/7、require 钩子检测 load 期环零命中。
- 依赖图零环：dispatch 五文件零回 require 主文件；manager.js/reservation.js 对 dispatcher 的 require 全在函数体内（惰性）；shared.js 不 require 任何路由组。helpers 注入四份清单与解构使用逐项对上，零冗余；被注入符号定义行全在挂载块前（唯一 rgbToHex 在后但 function 声明提升+仅传引用，无 TDZ）。
- **P1①dispatcher.js:352 `this.reconcile().catch(() => {})`**——start() 首轮对账完全静默（reconcile 是幽灵在册互换/重启恢复主链），抛错则重启自愈失效且零日志（silent-catch 同族）→ 补 console.error。
- **P1②bitableApi.updateRecord(...).catch(() => {}) ×5**（settle.js:253/309、dispatcher.js:892/1137、acceptance.js:1156）——全在 isMirrorTask 镜像单分支，路线 A 后本地数据面已无镜像单生产者=死分支吞错 → 随 history 类型化整条退役。
- P2：manager.js:400 receiptHold catch 返回 null 无日志（与 :362 displayStatus v163 修法不对称）；sweepVisualPending JSDoc（acceptance.js:216-224）仍是 v128 与门描述、与 :220 退役声明矛盾；dispatcher.js:40 autoMapEntry 死解构；rgbToHex 建议上移；health 端点内联重复 require('fs')。
- index.js 留守合理：与 234765a 逐项 diff——express.json 限额/六组挂载序/start() 五处定时器常量/dotenv→config 顺序零改动；留守端点仅 health/chat-command/external-jobs 三个（与启动/WS 生命周期耦合）。
- **acceptance 二拆方案**：视觉判定链（_snapWithLight/luma 工具/sweepVisualPending/_recheckWithLift 等 14 方法约 800 行）可拆 dispatch/visual-chain.js（installVisualChain，helpers storeSafe/notifyUserDm），切分线在 _recheckWithLift 结束处；不再细切四块（luma 缓存跨域共用，helpers 清单会翻倍）。优先级低于 history 类型化。
- **history 类型化契约**：appendHistory(id, note, meta={type,data}) 向后兼容扩展（无 type 旧条目照旧正则兜底）；事件类型枚举 submit/approve/reject/queue/queue-hold/visual-start/visual-round/visual-verdict/receipt-ack/receipt-code/reject-material/early-fail/storage-hold/color-downgrade/reprint-clone；落 type 调用点 19 处已列（dispatcher×5/matching×1/acceptance×10/reservation×1）；迁移顺序=store 层扩展+单测 → 后端调用点逐个补 type → status.html qReason 改读结构化（正则兜底保留两版）→ index.html 拒收向导改读 type → 时间轴零改动。

**B 线核心裁决（跨品牌功能矩阵轴）**——结论：P0 零。22 个控制类端点逐个追到 manager 层，品牌守卫矩阵全闭合（拓竹专属走 `_bambuClient` 人话拒绝 400、闪铸专属走 `_flashforgeClient` 品牌+打印态双闸、双品牌各实现 pause/resume/stop/clear-error/light/print-sdcard）。
- **P1①client.js:1162-1166 注释事实错误（部署断链风险）**——A2b 退役 sftpPut 时写「ssh2 依赖随之失去唯一消费点，可从 package.json 移除」；实锤 `push.js:15` require('ssh2') 是部署链活消费（:104/:166 conn.sftp）——照注释删依赖则 `npm run push` MODULE_NOT_FOUND、部署全断。修法：保留 ssh2，注释标注剩余消费方=push.js；flashforge-client-test.js:397 断言文案同步。
- 闪铸守卫口径核对：STATUS_MAP 全集 {PRINTING,PAUSE,FINISH,FAILED,IDLE}，printing→PRINTING、pause/pausing→PAUSE，守卫集合与实际取值一致；误放=无；误拒窗口=heating 预热期归一 IDLE（P2，推断非实测，并入 ff-verify open_thread）。
- P2：light 端点闪铸分支 lamp 参数被静默忽略（flashforge.lightControl 只控腔灯）回执不注明；拓竹 speed/fan/temp 零状态守卫与闪铸口径不对称（协议差异：拓竹 _sendChecked result:fail 拒收 fail-loud，闪铸静默 ACK——不强制对齐，差异写进 SUPPORT 表）；printer-upload-channel-test sftpPut 实例覆写残留；flashforge.js listFiles 零调用方。
- startPrint 退役残留：src 零活引用；status.html「开打」按钮指向存活的 /print-sdcard 且仅拓竹渲染（合法入口）。
- **capabilities 单一事实源契约**：`SUPPORT[cmd] = { brands:[…], states: 'any'|'printOnly'|'idleOnly'|{品牌: 显式} }` + `STATE_SETS = { printOnly:[PRINTING,PAUSE], idleOnly:[IDLE,FINISH,FAILED] }` + `supports(brand, cmd, gcodeState) → {ok, reason}`。迁移顺序（收益/风险比降序）：① manager `_bambuClient`/`_flashforgeClient` 谓词换 supports()（唯一闸口、现成测试护栏）→ ② requireIdleForMachine+canJogMachine 并入 idleOnly → ③ acceptance.js 行为 bail-out 逐点换（中风险逐个配测）→ ④ 展示类分支最后（前端需 /api/capabilities 出口才消重）。两 manager 守卫保留为唯一执行点。
- 闪铸未覆盖命令：有协议依据可接=8899 gcode 直控+回零/移轴（G1 Z 实测被吞，移动类生效性待现场复测，先接查询类）；不可行=校准（/control 无对应命令）、退料（jobCtl 仅 pause/continue/cancel）。

**C 线核心裁决（状态机完备性轴）**——结论：P0 无、P1 无。探针实测 21 项（持久化兼容/TTL 清 visualPending/双 fire 幂等/拒收双扫幂等+出队/布尔等价真值表）。
- **与门化简等价（静态+运行时双证）**：全历史（rev-list 400 深度）grep `releaseGate.set`/`releaseGate[` 零命中——gate 对象从 v128 出生起无写入点、恒 undefined；历代 statePayload 不输出、restoreState 不读该键（现行只读 queue/printing/known/givenUp/receiptHold/receiptHoldAt/visualPending/inFlight 八键，多余键静默忽略）；旧公式 `!has(p) || _autoGateOpen(p)` 在恒 false 下与 `!has(p)` 逐比特一致。
- 收尾链四件套矩阵（在队/分发中/打印中/待收尾/givenUp/重启恢复 × 完成/失败/人因取消/拒收/TTL/恢复）全格 ✓；completedCount 旧键喂 restoreState 不抛错、再落盘旧键消失。
- 闸 Map 直操作残留逐行判定：**无漏迁**——failed-stuck（external.js）/externalBusy 登记洗除/holdQueue manual 豁免 TTL/visualPending（键空间是 recordId）/_externalWatchState 轮询去重态/pickupCodes/storageHold 均为合理特例。external.js failed-stuck 是唯一「可走 _gateSet 但故意不走」的写点（_gateSet 会洗掉刚写的 failed-stuck 标记）——已加注释钉死防下轮被当漏迁「修复」。
- this 语义：五文件+主文件裸传模式零命中，拆分未引入新写法。
- P2：`_terminated`（settle.js）/`_rejectionNoted`（matching.js）幂等标记仅内存态、不进 statePayload——givenUp 恢复走 manualDispatch 干净起点不重扫，当前实害 0；若未来加 givenUp 自动重扫须先持久化（已在两处注明契约）。

**第三轮 B/C/D 三线汇总**：P0 零、P1×1（ssh2 注释事实错误）、P2 若干——**三轮拆分后的结构经三轴审查健康**。收编提交 f2cc984（小修批）。修复迭代批：capabilities SUPPORT 表迁移①②步（工位进行中）/ history 类型化地基（等 A2a 回收，涉 index.html）/ acceptance 二拆留档下一轮。

**E 线核心裁决（交互设计轴）**——结论：上轮总病根「信息保真度倒挂」**确认消除**（排队/视觉核对/待取件三个高频状态，申请人页解释质量不低于审批台——v164 四模块+本轮修复直接贡献）。方法：静态走查 + 用后端真实轨迹文案对前端正则做 Node 实测。
- **P1①催办半截工程（实测）**：后端端点+24h 节流+固定话术+闸型分流拒办全套上线（v164 E-c），但**三页无一前端按钮**（全仓 grep「催办/催一下」零消费点）——README 宣称「排队者可催办」实际只有 curl 能力。修=E-1：index.html 排队单行内「📣 催办」（本人+排队中+已指定机），400 文案直接 toast。零后端依赖。
- **P1②时间轴归组错位（实测）**：index.html renderTimeline 的 MATCH_ORDER 先判 review（/通过|驳回|审批/）再判 visual，「👁 视觉模块工作中…确认通过后自动开打」含「确认通过」→ 命中 review，**视觉进度被归进「审批」节点**（index.html:1788 + matching.js:232/acceptance.js:1022 文案碰撞）。速赢=调匹配顺序；根治=history 类型化 STAGE_BY_TYPE。
- v164 四模块复盘：队列总览卡/时间轴/拒收向导三问答齐、三态基本齐（网络持续失败静默保旧快照属轻微）；拒收向导入口两步深（终态+命中关键词时建议行内红点）；guide 未提队列总览卡。
- P2 文案卫生批：status.html:243 取消警告未三页统一；index.html:1707 视觉核对中缺时长（三页中唯一不说「最快约 30 分钟」的）；index.html:1685 extGate 指路缺时限（与 nudge 文案「等 24h 自动放行」口径不一）；approve.html 槽位徽标 🧪 与观察台隔离槽 🧪 语义复用（title 注明）；单据总览 8 列窄屏无卡片化+「预计」列不可排序；fleet-dock.js:36/status.html:113「待取件」残留两处。
- **history 类型化前端消费面**：status.html qReason（:203，~15 行，REASON_TYPES 集合+正则兜底）/ index 拒收向导（:1827，~10 行，type===reject-material 精确替代关键词）/ renderTimeline（:1783，~20 行，STAGE_BY_TYPE 优先、无 type 落正则；**回归用例：「👁 视觉模块工作中」必须归「视觉确认」节点**）。正则兜底保留两版（HISTORY_CAP=200 滚动，6-8 周旧数据冲完）。
- 下一批提案：E-1 催办按钮（零后端）→ E-2 速赢批（零后端）→ E-3 history 类型化（小后端）→ E-4 等待时长透出（queue 快照补 receiptHoldAt/visualPending 节奏字段，等取件道显示「已等 Xh/24h TTL」）→ E-5 单据详情深链页（中期，留档）。

### 轮次历史（前五轮，2026-12-05 上午）
