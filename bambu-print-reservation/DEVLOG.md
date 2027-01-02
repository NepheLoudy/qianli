# DEVLOG · bambu-print-reservation（拓竹 3D 打印预约机器人）

版本隔离单位：一次 `npm run push`（= 一次部署）。本项目 push.js 为纯 SFTP 直传、无 git 步骤，**版本锚点取顶层 monorepo 中触碰本路径的归档提交**——两次归档之间的个别部署可能无版本记录。v1~v14 于 2026-09-04 回溯编号，此后每次 push 在文末追加新版本（规则见顶层 [AGENTS.md](../AGENTS.md)）。

当前最新：**v242**（2027-01-03，视觉安全收口批 e3a9387——门态护栏四链/互证补两档/热块板内板缘判别器/白环帧入矩阵/兜底顺延档（env 默认关）/窗口标定探针入库，全量闸 EXIT=0，已部署 MARK_OK 8/8）。详见下方 v242 条目）。此前 v241（2027-01-03，全项目审查批+文档修正+下一轮计划书 3865ee2，全量闸 EXIT=0，已部署 MARK_OK 7/7。详见下方 v241 条目）。此前 v240b（2027-01-01，v240 管理 UI 三功能+四路审查修复批 9fe1742 / v240b 文件处理链修复批 771760d，全量闸 EXIT=0，已部署 MARK_OK。详见下方 v240/v240b 条目）。此前 v236（2026-12-29，文件来源识别/区分管理补全——①系统预约单取消/失败残板闸改挂 recordId（不再 external- 冒充机端直打）+②下发前预登记 printing 堵回执超时窗口 jobEvent start 误判机端直打（R20261229-012 X1C 实案）+③自愈认领清误登记 externalBusy）。此前 v235（2026-12-29，C5P 相机链路加固——Creator 5 系 MJPEG 共享会话改 persistent 持久上游（无订阅者也不拆连接/不调 stopStream，防单客户端固件相机流被断开挂死）；上游 onOpen 即 cameraHealth.reportOk 清「相机无响应」死标）。此前 v234（2026-12-29，X1C 升板方向修正——床沉出画面实案（取消后视觉不可见+80mm 无效、手动 Z−40 一步入画）：X1C 标定 dir=1 负方向 G1 Z−40×2 且 fixedHeight=false 保持 lowBed 触发式升板；lift-config 增加 fixedHeight 字段区分定高/非定高）。此前 v233（2026-12-29，机端直打前 3 分钟特种槽误用监听熔断 + H2D 定高多帧择优 + H2D 基准换空板实拍帧——曼波令「对有 ams 的机器遇到机器端直接发的打印任务，在打印前 3 分钟监听是否误用特种槽耗材，遇到就熔断」+「两个机子又卡视觉识别」）。此前 v232（2026-12-29，H2D 板位对齐检测假阳性暂停不熔断——0500-808C（83918988）入码表带 recoverablePause：开打 2 分钟内 progress=0 的机端 pause 不再被早期失败熔断当文件级失败自动取消系统单，保持 PAUSE 等屏幕点「忽略并继续」恢复；顺带修 describeHms hex 字母大小写查表归一）。此前 v231（2026-12-29，diff-conflict 带 lowBed 触发升板复审——曼波「向下动肯定是没问题的，因为是在远离喷嘴」：本征判空与差分强冲突帧返回 lowBed:true → 验收链走 _recheckWithLift 沿机型升板计划向远离喷嘴方向步进（X1C fallback G1 Z+40）逐帧重判，板面出来按正常判定、出不来走 bedUnseen 闸保持转人工）。此前 v230（2026-12-29，X1C 压件 P0 视觉防线修复——本征判空与基准差分互证：本征说板面干净但基准差分明确有件/板面异常/否决时 → veto='diff-conflict' 闸保持不采信判空；X1C standard-empty 基准从 12-08 低床无板帧换回正常可见板面空板帧（14:12 发单前）+ 板位档案同帧重标；同日 v229 全量校准后自动 G28 归零 + v228 系统校准件不计机端直打已部署）。此前 v229（2026-12-28，全量校准后自动 G28 归零 + 同批 v228 系统校准件不计机端直打——H2D 全量校准把 Z 停在非标准高度，定高拍摄相对位移（G1 Z−40×3）起点漂移 → 构图漂偏（板面 19 列/171 块 vs 基准 11 列/99 块）→ 空板本征假阳性「有件」卡取件闸；v229 校准件收尾（空板安全窗口）自动 G28 复位 Z 起点 + 清 Z 残留账；v228 系统校准打印 `auto_cali_for_user_param.gcode` 不再按机端直打处理（start 不登记/不播报、settle 直接收尾不挂闸、heal/sweep 清 legacy 校准登记与 `external-auto_cali` 残留闸、state-machine 对残留校准闸单独文案））。此前 v227（2026-12-28，Creator 5 系列相机流对齐手册——手册明确 streamCtrl_cmd 全系 no-op、8080 MJPEG 流常开 API 关不掉；v194 起 MJPEG 代理按 5M 系经验对 C5P 每会话发 open/close（teardown 发 close 若在 1.9.9 被兑现即把流关死）→ v227 对 Creator 5 系列停发 streamCtrl、直连 8080）。此前 v226（2026-12-28，相机通道健康度 + 取件闸回线自愈——C5P 相机 8080 半死反复发作：拍照失败升级为显式 cameraHealth dead 状态（状态页「📷 相机无响应 · 需现场断电重启」徽标）、验收失败分支 dead 退避 30min+单据轨迹/DM 说清断电重启、printerConnect 回线触发一次复验自愈）。此前 v225（2026-12-27，全量校准前置判据修复——v196 预检读不存在的 `st.raw.ams.trays` 致 AMS 满料也 409「AMS 槽位为空」死锁，改读归一化 `st.ams` 判 `amsHasFilament`）。此前 v224（2026-12-27，录像功能全面停止（素材保留不删）+ 权限管理界面重写（单弹窗就地重绘+令牌别名+用户名名册））。此前 v223（2026-12-27，H2D 喷头-料路对应修正——外挂位命名跟机载归属走、vir_slot 残留登记位 255（幽灵「右外挂」）不进清单/池、按切片声明喷头定料路右喷嘴件只走 AMS）。此前 v222c（2026-12-27，单喷嘴机料路二态二选一——外挂料在挤出机=外挂态只看外挂，其余（含无装载）=AMS 态只看 AMS；判据=机器自己报的 tray_now，外挂登记条目不算；修外挂槽「登记 id 当槽号」把无装载读成外挂在用；X1C v182 起非 CF 单系统性误拒结案；v222b 断料登记与播报按本单料路判方向）。此前 v221（2026-12-26，视觉 Z 一致性闭环——判定帧高度游移三根因：lowBed 逐机阈值失效 / 归位残留不记账 / 基准与定高拍摄不同 Z；否决防线修复：细网格/板位闸否决带 veto 不再被灰区连判与像素 fallback 架空；另修录像索引死链、开打清外挂登记收窄、维护模式落档）。此前 v220（账号权限架构隔离）、v216~v218b（视觉四版）、v211~v215（审查修复批）。更早 v193（前端渲染三处——演示站实看抓到的生产 bug：CSS 令牌名漏进标题文案「每var(--t-micro) 刷新」、单喷头机渲染「喷头NaN」、工况失败文案把 HTTP 状态当失败原因）。v192（录像通道盲区：v188 呼吸间隔只覆盖 RTSP，闪铸 MJPEG 全程无间隔 → 12-19 晚 C5P 脱网，**4A 铁证 ARP INCOMPLETE + hostapd 已 deauth = 唯一需现场重启的机**；同批 A5P 因挂取件闸被 v190 让位反而恢复；另修 v191 自查回归：熔断读 `printer.halfDead` 分发链恒 undefined → 真半死机永不熔断）、v191（闪铸双 P0：料型哨兵值 `"None"` 归一 + 上传 RST 不再误判「机器半死·建议断电重启」）、v190（持闸期录像让位）、v189（闪铸料型感知补链）、v188（H2D 断网根因=v181 常驻录像压垮 FN-LINK）。


## v239 C5P 相机根因修复（videoOpen 持久化开关）+ 采集层物理故障定性（2026-12-31，曼波 U 盘越狱授权）

**12-23 起 C5P 相机失联全案闭环**（曼波「相机模块我觉得是你代码问题」「看看老代码」多轮排查）：
- **根因**：12-23 13:12 旧版 v194 MJPEG hub teardown 发的 `streamCtrl_cmd close` 在固件 **1.9.9 被兑现**（手册 1.9.2–1.9.8 口径是 no-op）——把 `/usr/data/firmwareRes/config/general.json` 的 `videoOpen` 写成 false **持久化**；此后每次开机固件不起流，断电重启无效（ NAS 录像/快照同刻断，秒级吻合）；
- **修复**：曼波插 U 盘跑最小越狱（`runFirmwareExe.sh` 只加 uid=0 `pwned`/`letmein` 用户）→ 机内取证实锤 `videoOpen:false` → 改回 true。⚠ 固件正常退出会回写内存旧值——**正解=改文件后曼波现场断电开机**（硬断电无回写，实测持久化成功）；~~sed 后 kill -9 firmwareExe 再手动拉起~~ **01-01 勘误为禁用**（见本条「01-01 续」）；
- **进展**：长断电重启后 8080 恢复监听（此前每次开机不监听）；但**摄像头采集层仍死**——固件读帧 select() timeout、mjpg_streamer 两节点 `Unable to set format`（MJPG）、USB 复位重枚举成功也无效 = E0021 形态（枚举正常不吐帧），**剩物理动作：排线重插/换模块**（等曼波现场操作）；
- **配套**：v227 已停发 streamCtrl（堵源头）；8080 监听但无帧期间视觉验收 fail-closed + v237 `HOLD_AUTO_RELEASE_MS_C5P=300000` 兜底保工期；恢复后需摘兜底 env + 收回 pwned 入口。
- **01-01 续（试金石 + 「反复重启」定性）**：曼波授权的一次性试金石（kill 固件→USB 复位→裸 mjpg_streamer）= **STILL_DEAD**：MJPEG S_FMT 通过但零帧，固件自身 YUYV 路径同样零帧 → 控制层全通/流层零数据，YUYV 软编码绕过假说关闭，不杀固件前提下软件侧穷尽。曼波报「C5P 正在反复重启」→ 机内 `/proc/uptime` 连续 57 分钟、无人持有 /dev/watchdog = **整机没重启**，是我 03:14–03:46 五次 kill/手拉固件造成的假重启（WiFi/8898 归 firmwareExe 管，手拉固件 ~5.5 分钟才回网）——**铁律：永不 kill firmwareExe，固件重启只走曼波断电**。当前单实例稳定、8898 在线、8080 无监听；曼波「硬件没问题」判断与物理侧结论相左（曼波澄清「但是」后无内容）。
- **01-01 续②（喷头座报错勘误 + klippy 停摆）**：曼波再断电开机后屏幕「与喷头座失去通信」——**上次开机（03:00）的同一个报错是 klipper 真 shutdown**：klipper 03:12 停摆（printer.log 的 Stats 每 6s 一条停写）→ 03:21 `Transition to shutdown state: Lost communication with MCU 'eboard'` + `Timeout with MCU 'eheaterboard'`，直到断电；API 却一直报 ready/errorCode 空（**/detail 看不出 klipper shutdown**）。此前「00:00 开机 MCU 自动升级」是**误读**——设备时钟每次开机从 1970 起算，旧日志 mtime 都像当天 00:00；12 次开机的 eboard 固件版本全同（V202607097902），升级日志是旧的。规律：**eboard 失联只在今晚出现**（此前 12 次开机零次），今晚独有变量=`videoOpen:true`（固件每 12s 重开死相机+重启 8080 服务）；klippy 两次停摆起点（03:12、04:05:31）与 SSH 登录/局域网客户端接入同秒，不能排除接入侧诱因。本次开机 klipper 04:05:31 停摆→04:14:28 自愈、无失联，屏幕报错框自行消失。曼波裁决「先不动，观察」——**不再 SSH 进打印机**；兜底=`streamCtrl_cmd close`（回到 12-23～12-31 的 videoOpen=false 稳定态）随时可发。
- **01-01 收口（曼波「到此为止吧，先暂时走直出」）**：C5P 相机案到此为止——现行口径=**直出模式**：生产 `.env` `HOLD_AUTO_RELEASE_MS_C5P=300000`（取件闸 5 分钟自动放行，C5P 开打前无视觉板面确认，压件风险已知悉）；相机物理修复后再做 8080 验证→视觉验收→删兜底 env→收 pwned 入口。归因口径：①流开关层（videoOpen=false 持久化）已修；②采集层零帧未解（MJPEG/YUYV 双格式、三条独立读取路径同零帧，证据指向模组/排线，曼波坚持硬件无问题、暂无线索）。
- **01-01 07:0x X1C 视觉误拦实案（待修）**：R20261231-001（零部件5）完件后取件闸挂 7.5h，新单 R20270101-001（新钩子）06:40 起排队——视觉每轮被「细网格亮簇否决（41/25 块 Δ≥30）」拦下，中间夹多轮「舱门开着→跳过本轮」；三帧亲验板空（07:00:47/07:04:47 首拍、07:04:55 升板）→ admin `hold/release` 放行，07:09:47 开打。**根因=X1C 空板基准与验收帧不同 Z**：基准（provenance：12-29 14:12 校准后「原位首拍」）热床高位、板面占画面下半 55%；验收帧是完件后床沉底的首拍（板面仅占底下 30%）或升板 −40 帧（45%+反光带）——像素差 33～35%「构图大变」、细网格把反光带当亮簇。X1C 升板是相对位移（`fixedHeight:false`），完件后永远到不了基准那个高度。**待修**=X1C 改定高拍摄（基准=升板位帧）并用空板升板帧重定基准（今天 07:04:55 的 `accept-lifted-40-myc68tpe` 即是现成的空板升板帧）。
## 阶段五 · 审批事件字段对齐与分发健壮化（2026-09-05）

### v16 · 2026-09-05 · 顶层归档 `5efc0ca` · feat
**审批事件字段对齐官方接口 + remainingMinutes 单位修正 + 分发重试上限与冷却（SFTP 已上线）**
- `approvalService.js`：事件/实例详情字段对齐官方响应——`instance_code`（原 instance_id）、`approval_code`、申请人取 `open_id`；`parseForm` 兼容「表单控件 JSON 字符串」形态；终态扩充 `REVERTED`（通过后撤销）/`OVERTIME_CLOSE`（超时关闭），均移出队列。
- `printer/client.js`/`manager.js`/`chatService.js`：`remainingTime → remainingMinutes`——mc_remaining_time 单位本就是分钟，修掉误除 60 导致的剩余时间显示错误。
- `dispatcher.js`：分发失败重试上限（`DISPATCH_MAX_RETRIES=3`，超过退出队列转人工）+ 冷却期（`DISPATCH_RETRY_COOLDOWN_MS=60s`，冷却中不参与匹配），修掉缺附件等确定性失败导致的匹配死循环刷屏。
- `index.js`：`express.json` 放宽 2mb；`/api/printers/available` 移到 `/api/printers/:id` 之前修路由遮蔽；`config.js` 增补两个分发重试环境变量。
- 本批经 push.js 纯 SFTP 部署上线，锚点为顶层归档提交 `5efc0ca`。

## 阶段四 · 开发历史建档与审批联调收尾（2026-09-04）

### v15 · 2026-09-04 · 顶层归档 `37a59aa` · feat
**审批联动联调后续改动随顶层归档上线（SFTP 直传，push.js 无 git 步骤）**
- `src/config.js`、`src/feishu/client.js`、`src/feishu/eventSubscription.js`、`src/index.js`、`src/services/approvalService.js` 五文件的审批联动收尾改动随 SFTP 部署上线；顶层 monorepo 同批归档（`37a59aa`）。
- 同批新建本 DEVLOG（v1~v14 回溯编号，规则见顶层 AGENTS.md）。

## 阶段一 · 独立项目时期（2026-07-15 ~ 07-21）

> 这一时期本仓库（顶层 monorepo 的前身）就是 bambu 项目本身，文件在仓库根目录。

### v1 · 2026-07-15 · `38375b3` · init
**feat: 初始化拓竹3D打印预约系统**
- 首提骨架：feishu 四件套 + printer（client/manager）+ chat/reservation service。（同刻 `c5d83db` 为 GitHub 仓库初始化提交，仅 .gitignore，不单占版本号）

### v2 · 2026-07-15 · `ee474ca` · feat
**添加NAS部署脚本和Git配置**
- deploy.js / deploy-local.js 时期。（`49c2a08` 合并远端，并入本条说明）

### v3 · 2026-07-15 · `76bd78d` · docs
**更新README添加NAS部署说明**

### v4 · 2026-07-15 · `b36cd80` · feat
**适配飞书审批多维表格字段**

### v5 · 2026-07-15 · `dc84770` · fix
**预约表只保留飞书审批原生的8个字段**

### v6 · 2026-07-15 · `f4965f7` · fix
**移除打印控制指令，明确与项目看板区分**

### v7 · 2026-07-15 · `05452f5` · fix
**修复字段引用和术语一致性问题**

### v8 · 2026-07-21 · `17f3169` · chore
**更新部署脚本和指令处理**
- 与 approval-bot 同日立项（同套模板），此后本项目长期低活跃。

## 阶段二 · 并入 qianli 工作区（2026-08-28 ~ 09-01）

### v9 · 2026-08-28 · `c886f32` · chore
**工作区归位：本仓库转型 monorepo**
- bambu 全部文件移入 `bambu-print-reservation/` 子目录；approval-bot、project-management-robot 以 gitlink 挂载；SOP 站点与各项目 .env 配置归档。业务代码零改动。

### v10 · 2026-09-01 · `55fb002` · feat
**bambu 部署脚本与密钥分离（push.js 统一入口）；同批新增 feishu-gateway**
- deploy.js/deploy-local.js 删除，改 push.js 纯 SFTP 直传；接入网关消费事件。

## 阶段三 · 审批事件直连与自动审批（2026-09-02 ~ 09-04）

### v11 · 2026-09-02 · `147d491` · docs
**增加项目职能边界声明（发错会话防护，需求错位即提醒停手）**

### v12 · 2026-09-03 · `ee5ad39` · docs
**AGENTS.md 增加「顶层规则与交互性」段（独立会话内联交互契约，开工先读顶层总表）**

### v13 · 2026-09-04 · `44b0463` · feat
**分发改为官方审批实例事件直连（approval_instance 秒级）**
- 大版本：新增 `services/dispatcher.js`（审批通过→自动分发打印任务给打印机负责人）、`services/approvalService.js`、test 双件；printer/manager、reservation、chatService 全线联动改造。

### v14 · 2026-09-04 · `5260175` · feat
**网关审批事件双通道（approval_instance + approval_task）——.env.example 增补双通道消费配置**

---

**备注**：push.js 为纯 SFTP 直传，改动即时上线；顶层归档提交仅作版本锚点，可能与实际上线时刻有分钟级偏差。

## 阶段六 · 全项目审查修复批次（2026-09-06）

### v17 · 2026-09-06 · 顶层归档 `dbbdaf5` · fix
**全项目审查修复：缺料忙等死循环 + 文件传输超时 + FTP/SFTP 状态残留 + 人工分发越权**
- dispatcher 缺料忙等修复：trigger 的 finally 在「队列有就绪任务+有空闲打印机但全部匹配不上」时条件恒真，setImmediate 无节流重跑（CPU 空转、reason 字符串无限拼接）；改为仅本轮确有分发动作才立即重跑，缺料等待靠新入队/空闲事件再触发。
- 分发链路加超时：飞书 API fetch 20s、附件下载 120s、SFTP 上传 120s、FTP connect/pasv 30s、FTP put 60s——原先任一环节挂起会让 matching 永久为 true，此后所有入队/空闲触发的匹配被静默丢弃，进程不退出也无告警只能重启。
- printer/client：FTP 连接失败/上传出错置空 ftpClient 强制下轮重连（原先残留死客户端，if(!ftpClient) 判定失效永不重连）并加 connTimeout/pasvTimeout；SFTP 旧连接的 close 不再误清新会话的 sftpReady（原只判 this.sshClient 非空），被顶掉的旧连接显式 end 防泄漏，上传超时断开会话；缺附件先校验再写「打印中」（消除镜像表打印中→已通过假抖动）；manualDispatch 加忙碌校验（原先直接 dispatch 会顶掉 printing 映射，原任务永远无法写「已完成/失败」且可能与自动匹配双上传）。
- 文档对齐：README 工作流改为审批事件主通道（原表格事件旧图自相矛盾）、状态流转补「排队中」、指令表补 /print-help、事件链路补自动审批与重试配置；.env.example 补 DISPATCH_MAX_RETRIES/DISPATCH_RETRY_COOLDOWN_MS、空 APPROVAL_CODE 误打印风险警示、对账间隔仅后备模式生效标注；DEVLOG 头部「当前最新」指针 v15→v16；AGENTS.md 职能描述对齐（打印控制仅 HTTP API）。
- 附：审查发现「MQTT 断线无重连」不成立——bambu-link SDK 自带 reconnectPeriod=5s 自动重连。

## 阶段七 · 审批事件丢失自愈（2026-09-06）

### v18 · 2026-09-06 · 顶层归档 `b68773e` · feat
**审批事件丢失自愈：失败登记重拉 + APPROVAL_CODE 窗口列表对账兜底**
- 背景：监听链路时效审查发现——网关转发审批事件单发无重试（8s 超时只记日志），本端拉实例详情失败也只记日志即丢；审批源任务不写镜像表，旧对账兜底在主通道下已关闭且本就覆盖不到审批源。丢一次事件该单永久滞留，只能人工 /print-dispatch。
- ① 失败登记重拉：`handleApprovalEvent` 拉详情失败登记 instance_code 进 retryQueue，对账定时器优先重拉（详情接口只要 instance_code，不依赖 APPROVAL_CODE）；窗口内一直失败打「放弃，请人工核对」日志，防实例已删导致永久重试。
- ② 窗口列表兜底：配置 APPROVAL_CODE 时每轮 `POST /approval/v4/instances/list` 拉回看窗口内实例 ID（默认 24h，按提交时间），跳过引擎已登记（dispatcher 新增 `isKnown`）与对账确认过终态否决的，其余补拉详情——APPROVED 补入队（enqueue 幂等+播报排队卡片）、终态移出队列。**APPROVAL_CODE 留空时 ② 不生效，启动日志显式警示**（生产现状即未配置，当前仅 ① 生效）。
- 接线与配置：兜底随审批主通道在 `startEventSubscription` 启动（后备模式不启，它走旧表格对账），启动 15s 先跑一轮补停机窗口遗漏；新增 `POST /api/approval/reconcile` 手动触发（与 /api/dispatch/reconcile 对称）；`APPROVAL_RECONCILE_MINUTES`（默认 5，0=关）/`APPROVAL_RECONCILE_WINDOW_MINUTES`（默认 1440），.env.example 同步；终态清单收敛为 TERMINAL_STATUSES 常量供事件/对账两路径共用。
- 验证：dispatcher 18 项单测全过；部署后 health 200、启动日志见「[审批对账] 兜底已启动（每 5 分钟，回看窗口 1440 分钟）」、POST /api/approval/reconcile 空载 `{"success":true,"handled":0}`。
- 部署附记：push 前本地/NAS .env 键级 diff 无差异；另确认生产 `PRINTER_HOSTS` 为空（0 台打印机登记，部署前既有状态）——审批→入队链路可用，自动匹配需先配打印机。

## 阶段八 · 晚间静默——播报时段限制（2026-09-06）

### v19 · 2026-09-06 · 顶层归档 `cca9970` · feat
**02:00–09:00（Asia/Shanghai）静默窗口：打印生命周期/预约通知积压到 09:00 原样补发（可配可关）**
- 新增 `src/utils/quietHours.js`（顶层 AGENTS.md「晚间静默」规则的本仓实现）：群播卡片与私聊通知落在窗口（`QUIET_HOURS_START/END` 默认 2→9，支持跨午夜写法，`QUIET_HOURS_DISABLED=1` 关闭）内时载荷落盘积压（`.quiet-backlog.json` 持久化，重启不丢），窗口结束整点按入队顺序原样补发；启动时过点立即补冲刷（initQuietHoursFlush 接入 startServer）；补发失败保留重试 ≤3 次。
- 接线（dispatcher 7 处 + reservation 4 处）：排队卡/开始卡/完成卡/失败卡（重试与放弃两种）/缺料提醒（原 30 分钟节流不变）/预约审批提醒卡+审批人私聊/审批结果卡+申请人私聊。
- **挤压要为挤压之后的事情负责**：打印机控制、写表、队列匹配、审批流转发照常进行，只有消息延后；补发的是事发时刻快照（完成卡含实际完成时间），夜间过队后卡片排位可能滞后，队列实况以 /print 指令查询为准。
- 豁免：chatService 对 /print-* 指令的回复（交互回路）不积压。
- 其他：/api/health 附 quietHours 状态；.gitignore/.env.example 同步；README 播报段补静默说明；顶层 AGENTS.md 新增「晚间静默」规则段。

### v20 · 2026-09-06 · 顶层归档 `85e95cc` · fix
**例行维护全仓 debug——审批自愈②窗口列表兜底三处纠偏（自 v18 上线以来从未生效）**
- 对账 ②（窗口列表兜底）静默空转，三处叠加：①响应字段读错——`/approval/v4/instances/list` 返回 `instance_code_list`，原代码读 `instance_list`（那是另一接口 instances/query 的字段），`|| []` 把空转吞掉不报错；②`start_time/end_time` 传毫秒字符串，官方要求秒级 Unix 时间；③官方限制单次查询范围 ≤10 小时而回看窗口 24h，且未跟 `has_more/page_token` 分页。改为 8h 切片逐段拉取 + 段内翻页 + 秒级时间戳 + `instance_code_list`（SDK typings 与官方文档双证）。生产未配 `APPROVAL_CODE`，②此前休眠、无线上影响；配置后兜底才真正可用。
- 顺带（文档）：README 部署命令去掉被 push.js 忽略的「提交说明」参数（纯 SFTP 无 git 步骤）；PRINTER-LAN-API.md dispatcher 全部行号按 v19 后代码回填（v19 接线 quietHours 后 +10~20 行系统性偏移）。
- 已知限制（意图不明，未动）：approval_task 自动审批路径拉详情失败不登记重拉（与 instance 路径 v18 前失败模式同构，是否自愈待裁定）；对账对「APPROVED 无附件 / PENDING」实例不做已见登记，窗口内每轮重复拉详情（噪音非正确性）；数值型 env 无 NaN 防护。
- 单测：test/approval-test.js、test/dispatcher-test.js 全部通过；README「审批单测 10 项」计数核对无误。

### v21 · 2026-09-12 · 265a429 · fix

**静默积压文件可挪项目外 + 配置补齐（清空部署不再丢积压）**

- `src/utils/quietHours.js`：积压文件路径支持 `QUIET_BACKLOG_FILE` 环境变量——本仓纯 SFTP 部署每次 `rm -rf` 清空 /opt/bambu-print-server，默认项目根的 `.quiet-backlog.json` 每次部署必丢，静默积压的「重启不丢」承诺在部署场景从未成立；加载时对目标目录 `mkdirSync(recursive)`（项目外数据目录无人预建）。
- `.env` 补配 `QUIET_BACKLOG_FILE=/home/qianli/bambu-data/quiet-backlog.json`（push.js 随部署上传 NAS 生效）；`.env.example` 补注释键（补齐「新增配置同步改 example」约定欠账）。
- 顶层 AGENTS「晚间静默」口径不变：积压文件位置变化不影响冲刷语义（任务类重跑/一次性通知原样补发）。

### v22 · 2026-09-12 · 64ce352 · feat

**动态广场事件流接入（打印排队/开始/完成/失败 → 机器人项目看板）**

- 新增 `src/services/plaza.js`：打印生命周期四态事件写机器人项目看板「动态广场」表（`config.plaza` 默认表已内置，`PLAZA_BITABLE_TABLE_ID` 可覆盖）；失败仅 warn 绝不影响打印主链路。
- 插桩：`dispatcher` 的 enqueue（排队，silent 不计）/ dispatch 开始 / completeTask 完成 / failTask 失败。
- 测试：`test/dispatcher-test.js` 补 `PLAZA_BITABLE_TABLE_ID=''` 隔离（防测试污染生产表），回归全过。

### v23 · 2026-09-13 · 随顶层 v52 归档 · feat

**定制窗口 `GET /api/print/policy` 上线（只读全景）**

- 打印机登记清单（id/名称/型号；accessCode/serial 不外泄）、审批主通道/自动审批/对账参数、分发匹配参数（颜色阈值/重试上限/冷却/AMS）、队列与打印中快照。
- 运维台「功能激活」面板接通真实数据（dashboard fetchActivity 增 printPolicy/ticketPolicy 探针，与 ticket v64 同批）。
- README 补「定制窗口」节；dispatch/approval 两套离线测试全过。

### v24 · 2026-09-13 · 随顶层 v56 归档 · feat

**分发引擎状态持久化：重启不丢打印队列（用户拍板：后续有算力，预约可持久化）**

- 新增队列/打印中映射/已知记录（known）/完成计数的磁盘落盘：`DISPATCH_STATE_FILE`（默认项目外 `/home/qianli/bambu-data/dispatch-state.json`，与静默积压同目录，部署清目录不再影响）；变更防抖 300ms 合并写入 + 临时文件原子改名；`start()` 时恢复，进程 SIGINT/SIGTERM（pm2 restart）退出前强制冲刷。
- known 截尾 2000 条防无限增长（保存时截尾、恢复时队列/打印中的活动 recordId 回加）；状态文件损坏按空队列启动（审批事件与对账可重新入队），文件缺失静默跳过。
- 落盘点：trigger 匹配轮结束（覆盖入队/分发/完成/失败引发的变更）、dequeue、manualDispatch；exit hook 只挂一次。
- 测试：新增 `test/dispatcher-persist-test.js`（落盘生成/重载恢复队列与打印中与完成计数/known 截尾/损坏文件按空启动/文件缺失静默 9 项）；dispatcher/approval 既有单测回归全过。
- README 补「状态持久化」节与测试清单；`.env` 配置生产路径 `/home/qianli/bambu-data/dispatch-state.json`，`.env.example` 同步。

### v25 · 2026-09-13 · 随顶层 v57 归档 · fix

**人工指定与自动匹配分发互斥：分钟级 TOCTOU 竞态关闭（遗留待办销项）**

- 病灶：dispatch 是分钟级 await 链（飞书下载 → SFTP 上传 → MQTT 下发），printing 占用登记在链尾才发生；manualDispatch 不走 matching 串行段且 busy 校验在链前——窗口期内两路对同一台打印机双双下发（上传互覆/顶掉任务，原任务永远无法写「已完成/失败」）。
- 修复：按打印机的分发闸门——`dispatching` Set 在 dispatch 入口同步 check+add（单线程事件循环无插入窗口），finally 释放（失败/重试路径也保证）；自动匹配候选过滤掉分发中的打印机；manualDispatch busy 校验追加「正在有任务分发中」判定，且 dispatch 入口闸门兜底二次拒绝。**闸门刻意不持久化**（崩溃后清零重新评估，残留锁才危险）。
- 测试：新增 `test/dispatcher-manual-race-test.js` 8 项（可控 deferred 模拟分钟级下载链：分发中自动匹配不可见/并发 dispatch 二路拒绝且任务留队/manualDispatch 判定/链路完成后闸门释放任务继续分发）；persist/dispatcher/approval 三套既有测试回归全过。
- README 补「分发互斥」节与测试清单。

### v26 · 2026-09-13 · 随顶层 v62 归档 · fix

**深度代码审查批：四处确认 bug 修复（含两个高影响）**

1. 分发进行中重启/崩溃 → 任务永久丢失：中间态（已出队未入 printing）被 known 永久拦截重入队，已审批单静默消失且无任何通知。改为显式 in-flight 追踪：dispatch 进出 inFlight 数组、落盘携带，重启时中断任务重回队列完整重发（新增往返用例）。
2. finish 事件落在停机/打印机离线窗口 → printing 幽灵滞留（重连首报无 prevState 不产生事件）——新增 10 分钟 printing 巡检：打印中超过预估时长（6h×2 倍数保守）且打印机实况空闲即补完成收尾。
3. manualDispatch 非 autoDispatch 分支不移出队列——人工指定的闪铸单随后被自动匹配分到别的 Bambu 覆盖。移出队列 + known 登记 + 落盘。
4. 审批源任务重试耗尽后 /print-dispatch 永远找不到（instance_code 不在镜像表）——重试耗尽时保留 givenUp 列表，人工恢复通道打通。

### v27 · 2026-09-13 · 随本提交落地 · feat

**管理端点鉴权 + 部署前测试闸门（体系推荐 R2/R4）**

- 新增 src/auth.js：打印机控制（print/pause/resume/stop）与 /api/approval/reconcile 需 X-API-Token（fail-closed）；/api/reservations 与 /api/chat/command 为用户可达链路不挂闸。
- push.js 加部署前测试闸门：dispatcher/persist/manual-race/approval 四套全过才部署。

### v28 · 2026-09-15 · 顶层归档 7c836f9 · fix

**全项目深度审查修复批：写端点鉴权补齐（铁律）**

- 六个写端点漏挂 X-API-Token（与同仓 printers print/pause/resume/stop、/api/approval/reconcile 的既有鉴权自相矛盾，违反顶层 AGENTS「管理/写端点必须鉴权」铁律）：POST/PUT/DELETE /api/reservations*（含 review——可直接「通过」预约并入队）与 POST /api/dispatch/manual（可绕审批直接驱动真机）、/api/dispatch/reconcile。运维台代理 POST 自动附 token，不受影响；本机脚本直调需自带 X-API-Token 头。
- .gitignore 增补 .dispatch-state.json（本地不配 DISPATCH_STATE_FILE 跑一次就会在项目根生成，顶层 git add -A 易误扫入库——wecom v68 前车之鉴）。
- DEVLOG 头部指针修正 v26 → v28（v27 时漏更，该指针历史上已漏过一次）。

### v29 · 2026-09-15 · 顶层归档 8f8a4f9 · fix

**R8 分发可靠性包（全项目审查推荐落地批）**

- failTask 运行期失败接入与分发失败同款的重试/让位通道：此前打印机上报 failed 只把镜像表写回「排队中」而不重排，known 拦截重入队 → 单据永久滞留（失败卡却承诺「会重新排队」）。现按 dispatchRetries 冷却重排，耗尽进 givenUp 并在失败卡给出 /print-dispatch 人工恢复指引。
- givenUp 落盘（GIVEN_UP_CAP=200 截尾）：此前纯内存，重启后人工恢复通道（v26-B4）静默失效——known 已拦重入队、审批源单不在镜像表。恢复时随状态载入。
- sweepStalePrinting 补审批源守卫（同 completeTask）：审批源 task 写 instance_code 到预约表必然失败，每 10 分钟白刷错误日志；改为跳过写表保留内存收尾。
- config：FEISHU_USE_LONG_CONNECTION 缺省翻转为 false（长连接模式在本仓是空壳只打日志，误配即静默收不到全部事件；网关转发模式才是真实链路）。
- .env：FEISHU_VERIFICATION_TOKEN 补配共享密钥（/api/feishu/event 此前零校验，LAN 可伪造事件驱动分发）；DISPATCH_STATE_FILE POSIX 路径显式化 C:/home。
- dispatcher-persist-test 新增 6 断言（givenUp 往返/重排/让位/落盘恢复），四套测试全过。

### v30 · 2026-09-17 · 顶层归档 cc97019 · fix

**全量 debug 批：分发引擎三处修复 + 超时与配置收口**

- start() 审批直连分支恢复队列后统一 `trigger('restore')`（此前提前 return，重启后恢复的队列+空闲打印机无人点火，任务可无限期滞留）。
- sweepStalePrinting 补完成后 `persistState()`（释放过打印机再 trigger）——防 300ms 防抖窗口外崩溃后幽灵 printing 复活、重复发完成卡/重复计完成数。
- approval_task 自动审批去重改拉详情成功后登记（旧逻辑先登记后拉取，失败即永久丢失且不进重试）。
- webhook 发送（sendMessage/sendTextMessage）补 15s 超时（裸 fetch 挂起会卡死晚间静默冲刷循环）。
- .env.example：QUIET_BACKLOG_FILE 注释态改显式项目外路径（与 DISPATCH_STATE_FILE 同待遇）；NAS 三键迁小电脑实值；README givenUp「保留在内存」改已落盘口径（v29 遗留）。
- 测试：approval/dispatcher/dispatcher-persist/dispatcher-manual-race 四套全过。

### v31 · 2026-09-19 · 顶层归档随批 · chore

**npm test 与 push.js 闸门同源（R27）**

- package.json `test` 由 `echo "Error: no test specified"` 占位符改为与 push.js 测试闸门完全相同的四套清单（dispatcher/dispatcher-persist/dispatcher-manual-race/approval）——此前直接 `npm test` 得到误导输出（09-18 全量 debug 批观察项 R27）。
- 纯元数据批，无行为改动；npm test 实跑验证全过。版本锚点=顶层归档提交。

### v32 · 2026-09-20 · 顶层归档随批 · chore

**用户拍板：动态广场机器人停写（PLAZA_ENABLED 开关）**

- 2026-09-20 用户拍板：动态广场相关功能由用户自维护，机器人只对各自现有业务看板负责。plaza.js `enabled()` 加 `PLAZA_ENABLED` 开关（默认关，显式设 `1` 才恢复写入）；打印生命周期（排队/开始/完成/失败）四处广场钩子保留代码不动，仅由开关关断。
- `.env.example` 补注释；npm test 四套全过。版本锚点=顶层归档提交。

### 附记 · 顶层 v84 联动批归档（非本仓版本号 · 2026-09-20）

> 勘误（2026-09-24 复查批）：本条原被误贴为本仓 `## v84` 条目——版本号与层级均不属 bambu 自身 v1~vN 序列（该批本仓正式条目即上行 v32），系顶层 DEVLOG 联动摘要的复制。按「历史条目不改写、版本号不重排」原则改为附记保留原文，不再占用/干扰本仓版本序列。

**用户拍板批：动态广场机器人停写（四仓 PLAZA_ENABLED）**

- 2026-09-20 用户拍板：**动态广场相关功能由用户自维护，机器人只对各自现有业务看板负责**。duty-bot v34 / hub v102 / ticket-bot v78 / bambu v32 四仓 `src/services/plaza.js` 统一加 `PLAZA_ENABLED` 停写开关（代码默认关，显式设 `1` 才恢复机器人写入），事件钩子保留、fire-and-forget 语义不变；「动态广场」表（在回收站）的恢复/重建由用户自理，机器人不再参与。
- 附带效果：表在回收站期间各仓持续刷的 `TableIdNotFound` warn 终结；用户日后恢复/重建广场表也不会被机器人自动灌数据。
- gateway 的「网关日活跃」upsert 是另一张在役表，不在停写范围。`.env.example` 四仓补注释；顶层 AGENTS「机器人项目看板」节改口径；桌面意图文档待拍板 #1 销项并记入已定口径。
- 测试：duty flow+express / ticket 三套 / hub duty-branch / bambu 四套全过。部署顺序：duty → hub → ticket → bambu（SFTP）→ 顶层。

### v33 · 2026-09-24 · 顶层归档随批 · fix

**manualDispatch 审批源守卫 + 事件端点 fail-closed + auth 废除 ?token=（全仓复查批）**

- 提交说明：fix: manualDispatch 非自动机型分支补审批源守卫 + /api/feishu/event fail-closed + auth 废除 ?token=
- **manualDispatch 守卫（P2）**：非自动机型（闪铸）分支原无条件写镜像表——审批源任务 recordId=instance_code 非镜像表 record_id，updateRecord 必抛错，且此时任务已出队、不进 givenUp，单据静默消失（重启才可能从旧状态文件捞回）。照 dispatchLocked 口径补 task.fileSource !== approval 守卫；出队 + known 去重保留，人工按提示上传不受影响。
- **fail-closed**：/api/feishu/event 补「未配置 token 403 拒绝 approval_instance / approval_task 帧」（表格事件后备镜像通道不受影响）。现网 .env 已配 token，行为无实际变化。
- src/auth.js 废除 ?token= 回退（R10②）。
- **DEVLOG 勘误**：文末错贴的顶层 v84 条目改为「附记」（版本号/层级不属本仓序列，见该附记注），不再干扰版本锚点回溯。
- 测试：四套桩全过（dispatcher 18 检查点 / persist / manual-race 8 项 / approval 9 项）。

## v34 · 2026-09-25 · 顶层归档随批 · docs

**全量审查文档批（纯文档，无代码改动）**

- PRINTER-LAN-API.md：§4.1/§4.6/§4.7/§4.8 行号随 v33 fail-closed 插入系统性偏移修正，§4.6 补 v33 fail-closed 行为记录（token 未配置拒收消息帧）。
- AGENTS.md：push 命令口径修正（npm run push 不带参数，本仓无 git 步骤）；速览补 duty/wecom。
- README：DISPATCH_STATE_FILE 生产路径带盘符（C:/home/...）；.env.example 同步。
- 随批 SFTP 同步文档到部署目标（无 pm2 重启必要，代码零改动——push.js 常规执行）。

## v35 · 2026-09-26 · 随本提交落地 · fix

**七仓全量审查修复批（P1×2 + P2 清理）**

- 提交说明：fix: 全量审查修复——打印机失联幽灵空闲/AMS 位图错位/铁律收口/状态机补漏
- **P1×2**：①打印机「幽灵空闲」——bambu-link 从不 emit disconnect、connected 永不回落，断电后仍按空闲选机白耗分发；client 记 lastStateAt、manager 对超过 PRINTER_STATE_STALE_MS（默认 3 分钟）未报状态的机器拒绝自动分发并标注失联。②AMS existBits 位图错位——tray.id 是 0 基（0..3，254=外部），charAt(id-1) 整体错一格导致未装满时材料匹配歪曲，改 charAt(id) 并对外部槽加守卫。
- **P2**：legacy 消息直连链删除（对话铁律收口，/api/chat/command 主通道保留）；FEISHU_USE_LONG_CONNECTION=true 启动即抛（fail-fast 去空壳 async）；givenUp 任务人工指定/审批取消两处补清理（不再可被 /print-dispatch 复活驱动真机）；自动审批 handledTasks 改成功后登记；parseForm 从附件控件取原始文件名；jobEvent FINISH 死半边与无监听 statusChange 清理；ftpPut 失败路径 destroy 防 socket 泄漏；announce 空回调改报错日志；bot/client/manager/bitable 共 13 个零调用方函数删除。
- 测试：四套全绿（dispatcher 18/persist 14/manual-race 8/approval 10）。
- 提醒：.env 缺 APPROVAL_CODE（现网靠「表单含附件」自适应识别，共用应用的任何含附件审批通过都会驱动真机）——需从飞书审批管理后台取 code 配入。

## v36 · 2026-09-27 · 随本提交落地 · fix

**第二轮全量对抗审查修复批（P0 审批绕过 + 打印机状态机补漏）**

- 提交说明：fix: 对抗审查——manualDispatch 状态白名单（堵审批绕过）/idle 幽灵收尾/取消竞态/code 双重校验等
- **P0**：manualDispatch 兜底拉单无申请状态守卫——待审批/已驳回/已取消/已完成均可被 /print-dispatch 直接分发真机（hub 通配转发 + chat/command 无鉴权放大为「任何队员可绕审批打自交 3mf」）。修：状态白名单（仅已通过/排队中可直接分发，givenUp 恢复语义保留，其余明确报错）。
- **P1**：断电恢复 PRINTING→IDLE 跳过 FINISH/FAILED，printing 幽灵不被收尾且会被新任务静默覆盖（旧单永久丢追踪、镜像表卡打印中）——idle 分支先 failTask('打印机回空闲且无完成事件') 收尾再放行。
- **P2**：dispatchRetries 成功后清零（防抖动凑满 3 次进 givenUp）；givenUp 时非审批源镜像表回写排队中；dequeue 落在分发 await 链窗口的取消丢失（task.cancelled 标记+各步前复查）；approvalService 实例详情 approval_code 与配置比对（与事件路径双重校验对称化）；recoverInstance 查分发痕迹防 24h 窗口重打；quietHours 00:00-02:00 重启积压立即冲刷（原最长拖 31h）；syncPrinterStatusToBitable 状态签名去重（60s 全量 upsert 配额白耗）。
- 测试：四套全绿；manual-race 套新增状态守卫/idle 幽灵收尾用例。
- 提醒：.env 仍缺 APPROVAL_CODE（任何含附件审批通过即驱动真机的窗口仍在）——桌面存疑清单三.1。

## v37 · 2026-10-05 · 顶层归档随本提交 · feat

**路线 A 大版本：断飞书审批链 → 自建前后端 + 账号体系 + 学习链路 + 审查优化批**

- 提交说明：feat: 路线A——断飞书审批链,自建前后端(本地预约存储/账号体系/学习链路/审查优化批)
- **① 架构转向（曼波拍板「断掉飞书相关设计,做服务器的前后端」）**：预约真相源从「飞书审批实例事件+表格镜像」整体转为本地存储——`reservationStore`（状态机 7 态全约束/终态锁定/`Ryyyymmdd-nnn` 单号/项目外持久化）；审批动作改为页面+HTTP 端点；dispatcher 新增 `local` 任务来源（本地读文件/状态回写 store/`isMirrorTask` 谓词收口全部写表点/`manualDispatch` 支持从 store 恢复）；`approvalService`/`eventSubscription`/`/api/feishu/event` 整链退役（文件保留不再接线）；打印机状态写表停用；飞书仅剩群 webhook 播报与查看类指令。
- **② 账号体系（防冒名/防未授权）**：member/reviewer/admin 三级角色（首位注册者自动 admin bootstrap）；scrypt+盐+timingSafeEqual 口令、5 次失败锁 10 分钟、30 天会话 cookie 落盘重启不掉线；发起人强制取登录身份（`submittedBy` 归属键）——body 冒名一律忽略；鉴权双通道（页面 session / 运维台 X-API-Token=admin,既有管理链路不破）；`/api/printers*` 收紧登录（内网 IP/温度不再匿名暴露）。
- **③ 需求标签池 + 工艺映射规则库（自动切片铺路）**：`taxonomy.js` v2（8 组 24 字段,受力参照系=模型上传姿态,力学/载荷/耐久扩充,7 条 block/warn 冲突规则）；`processRules.js`（16 参数白名单+出厂种子 23 条+priority 升序叠加引擎+热改 CRUD）；读窗口 `GET /api/print/taxonomy`、读写窗口 `/api/print/process-rules`。
- **④ 学习链路（「机器学人」落地）**：`ruleSuggestions` 待审池（相同 when+set 聚合计数/采纳转正/拒绝,审核闸门强制）；`slicerExtract` 3mf 参数提取器（project_settings.config/gcode 头部双通道,Bambu 参数映射+baseline diff——映射表首次真机导入需校准）；页面参数实时预览/勾选记忆/修正建议弹窗/教学导入卡。
- **⑤ 全量审查优化批（3mf 链路除外）**：修聊天列表发起人恒「未知」（store 字符串 applicant 兼容）；注册邀请码 `REGISTER_INVITE_CODE`（空=开放）；上传源文件生命周期（终态单超 `UPLOAD_RETENTION_DAYS`=30 天清理,记录保留标记 `fileCleaned`）；health 增强版（phase/版本/五数据面文件状态）；policy 标注审批链退役+givenUp 计数；README 指令表/播报口径同步。
- **测试**：九套 116 项全绿（新增 taxonomy 19/process-rules 17/local-reservation 15/auth 14/learning-loop 10 五套,全部并入 npm test 与 push 闸门）；HTTP e2e 三轮（上传中文编码定案:仅 originalname 需 latin1 还原/鉴权全生命周期十步/学习闭环采纳即时生效）；修复：重复审批绕过、限速计数被清零、测试隔离污染规则文件。
- **部署注意**：生产 .env 已补五数据面路径（RESERVATIONS/AUTH/RULES/SUGGESTIONS→C:/home/qianli/bambu-data/）+ UPLOAD_RETENTION_DAYS=30；上线后曼波第一个注册（自动 admin）→ 页面给审批人升 reviewer；`REGISTER_INVITE_CODE` 未配（开放注册,仅内网屏障）,需要时配置后重启生效。
- 附记：本条目涵盖 2026-10-05 四个会话批次（本地化/账号/学习链路/审查优化）,因同批首次部署合并记录;版本锚点=本条目自身的顶层归档提交（git log 以 feat: bambu-print-reservation v37 检索即得）。

## v38 · 2026-10-05 · 顶层归档随本提交 · fix

**界面交互修复 + 工艺参数细化 + 标签体系反馈批（曼波实测反馈驱动）**

- 提交说明含 9d621bc（界面修复+参数细化）与 b1ef90d（标签反馈批+材料反推）两提交内容，一次部署上线，版本锚点=顶层归档提交。
- **P0 界面交互修复（浏览器实测复现）**：①标签勾选 chip 点击无反馈——change 监听缺 .on class 切换，collectSelection 读 .opt.on 恒空，**标签系统自上线起点击不可用**（既有 e2e 全走 API 直调未覆盖 UI，本次起浏览器实测进流程）；②「建议修正」按钮 onclick 被内联 JSON 双引号截断——改单据缓存+仅传单号；③HTML no-cache 防旧缓存。
- **工艺参数细化**：白名单 16→22（+顶/底面实心层数、支撑悬垂阈值角、支撑密度、裙边宽度、喷嘴温度Δ）；种子规则细化（外观=顶5底4+阈值45°+喷嘴+5°C 等）；3mf 映射表对齐（绝对喷嘴温度不做 Δ 换算）。
- **标签体系反馈（曼波四条）**：①材料类型改**可空**——需求标签由规则引擎反推 materialExclude/materialPrefer 随单下发，分发匹配时对 AMS 实装料槽求值（findTray 排除/优先）；②受力方向改**多选**+语义改「此件工作时朝向」；③配合需求精简（去过渡配合）；④连接方式+「打印件自配合（插接/卡扣）」+ interlock-fit 种子规则；⑤份数去重（标签池删除，仅表单顶部）。顺带修 multi 表单值按空白切分切碎含空格标签的问题。
- **账号**：POST /api/auth/change-password（登录态+旧密码验证）+ 页面改密码入口；本地测试服 manbo 账号密码重置（会话内交付）。
- 测试：九套 122 项全绿（+材料反推/findTray 排除优先/changePassword/参数细化断言）；浏览器全流程回归（登录/多选勾选/预览反推提示/修正属性完整）。
- 部署附记：上次部署（v37 后首推）完成后部署目标整机掉线（ping 100% 丢包），本次机器恢复后重推成功；生产 taxonomy/health/页面均验证为新版。

## v39 · 2026-10-05 · 顶层归档随本提交 · feat

**标签体系迭代批（曼波五条反馈，浏览器实测驱动）**

- 提交说明：feat: 标签体系迭代批——多向拟合/朝向指引上移/类型↔方向对应/上场件/挠度标尺
- ①「多向/复杂受力」改名「**多向拟合**」；②工作朝向指引从 Z 轴选项 label 上移到**字段级 tooltip**（选项简化为 X 轴/Y 轴/Z 轴）；③受力类型↔方向**对应指引**（多选多对应）：选方向后类型字段下方动态显示「已选方向：X、Z——按各方向工况对应勾选」，tooltip 补组合语义（引擎对方向×类型全量应用）；④使用寿命「长期（跨学期）」改「**上场件**」（比赛上场关键件）；⑤**刚度/挠度标尺** deflection_scale（-3 柔顺 ~ +3 刚性，0=常规）：stiffness 字段升级为标尺；规则引擎 when 条件新增 **{min,max} 范围语义**（数组枚举兼容保留），柔性规则 ≤-2（排除 CF/低填充/疏支撑）、刚性规则 ≥+2（优先 CF）；taxonomy 冲突规则与前端 preflight 同步支持范围匹配；前端标尺渲染为滑块+实时数值，0 不入 selection（保持「默认不勾」铁律）。
- 测试：九套 122 项全绿（+标尺范围边界/多向拟合 label/上场件断言）；浏览器端到端验证（标尺 -3 → 柔性规则命中、预览显示排除 CF/碳）。
- 部署：生产 taxonomy 实测 multi/多向拟合/标尺 -3~3/上场件全部生效。

## v40 · 2026-10-05 · 顶层归档随本提交 · feat

**全量审查批 + 多色打印（曼波指令：审查功能执行 vs 设计意图）**

- 提交说明：feat: 全量审查批+多色打印——份数真实执行/多色 AMS 匹配/上传白名单/queue 鉴权+givenUp 恢复入口
- **审查发现的意图-执行断裂与修复**：①**份数形同虚设**（quantity 只存不用，勾 3 份打 1 件）——落地真实执行：buildLocalTask 携带 remaining=quantity-1，completeTask 后自动重入队续打（绕过 known 幂等——续件非重复事件；dispatchRetries 清零防折寿）；**末件才写已完成**（中间件回「排队中」），状态机补「排队中→已完成」流转（续打末件/巡检收尾从队列侧完成）；队列快照带 remaining。②**上传无类型白名单**（任意文件 ≤200MB 可传）——multer fileFilter 白名单 .stl/.step/.stp/.3mf/.obj，校验错误统一 JSON 400。③**/api/dispatch/queue 无鉴权**（暴露内部队列，与打印机端点收紧口径矛盾）——挂 requireUser()；响应携带 givenUp。④**givenUp 无恢复入口**——页面黄条（reviewer+）展示重试耗尽单+一键「指定打印机恢复」（POST /api/dispatch/manual）。
- **多色打印（新功能）**：taxonomy 表面组新增 multi_color 标签；颜色栏支持 +/、/，分隔多色（如 白色+黑色）；dispatcher.amsCoversColors 逐色找近似色槽（各色不共槽、exact 全过或 family 全过、materialExclude 照常生效）要求**所有颜色同机 AMS 可得**才选机；颜色→槽位映射以 3mf 内嵌 AMS 配置为准（执行链零改动）。
- 测试：九套 125 项全绿（+多色匹配三态/份数续打全流程/终态时机/multi_color 在池断言；份数测试模拟 dispatch 出队修正假阳性）。
- 部署：生产 taxonomy 实测 multi_color 生效；浏览器验证多色 chip/颜色栏提示/黄条空渲染。

## v41 · 2026-10-05 · 顶层归档随本提交 · feat

**双通道分流定稿（曼波定：stl/step 走需求链路，3mf 走审批直通）**

- 提交说明：feat: 双通道分流——stl/step 走需求链路(标签+规则定档)，3mf 走审批直通(参数内嵌)
- **语义**：`.stl/.step/.stp` = 需求链路——切片参数未定，标签勾选 → 规则引擎定档（快照随单存档），未来接服务端自动切片；`.3mf` = 审批直通——切片参数与 AMS 颜色映射已内嵌文件，引擎**不定档不越俎代庖**（processParams/appliedRules 置空，硬冲突拦截跳过），审批后直接按文件分发。
- 前端模式感知：选择 3mf 自动隐藏工况勾选区+显示「审批直通」提示条（材料/颜色栏保留——选机匹配仍需要），切回 stl/step 恢复需求链路；列表参数区显示「3mf 直通」标识。
- 材料/颜色栏对两类文件都保留：AMS 选机匹配的依据；材料反推（标签反推 exclude/prefer）仅需求链路生效。
- 测试：九套 126 项全绿（+双通道分流断言：3mf 不定档/stl 有快照）；浏览器验证模式切换双向。
- 部署：生产页面 200。

## v42 · 2026-10-06 · 顶层归档随本提交 · feat

**运营债清偿批（全量盘点「还差什么」落地：审批拦未切片 / 3mf 参数透明化 / usage 上报 / 数据备份 / registry 与总指南同步）**

- 提交说明：feat: 运营债清偿批——审批拦未切片/3mf 内嵌参数上卡/usage 上报/每日数据快照/registry 与总指南同步
- **审批拦未切片（P0 断裂修复）**：stl/step 单审批通过会驱动真机打裸模型（打印机只认切片产物）——approveReservation 与 manualDispatch 双闸拦截（报错带「切片为 3mf 后重新提交」指引），页面通过按钮对未切片单置灰+行内警示；集成测试夹具同步改 3mf。
- **3mf 审批透明化**：提交时用现成的 slicerExtract 提取文件内嵌切片参数摘要（embeddedParams，提取失败不阻塞提交）——提交播报卡新增「内嵌参数」行、列表 3mf 直通单展示参数摘要，审批人不再需要下载文件开 Bambu Studio。
- **usage 上报（顶层铁律清偿）**：新增 usageReport.js——页面提交/审批通过/驳回命中点向网关 POST /api/usage/report（fire-and-forget，5s 超时，失败限频告警）；本地账号以 `local:<username>` 命名空间归因（网页授权上线后切 open_id）；USAGE_REPORT_URL 默认同机网关 3000。
- **数据面每日快照**：backup.js——预约/账号/规则/建议四 JSON 每日快照到 BACKUP_DIR（默认数据目录同盘 backup/，按天一份同日覆盖），保留 BACKUP_KEEP_DAYS=14 天轮转，启动即备一份保底，health.stores.backup 露出最近快照；uploads 源文件不备份（README 记录边界）。
- **registry.js 登记**：bambu 条目全面更新（路线 A 角色口径/新窗口 taxonomy、process-rules、rule-suggestions/查看类指令/双通道鉴权/v37~v42 演进注记）；**《机器人总成使用指南.html》同步**：打印预约卡重写为网页自助口径（注册/双通道/多色/批量/页面审批/查看类指令）。
- 测试：十套 132 项全绿（新增 ops-test 6 项：审批拦截/3mf 提取入档/备份四文件+轮转+同日覆盖/usage payload 与失败静默）。
- 部署：生产 health 露出 backup（空系统 copied=0 属预期——四类文件随真实使用生成）；部署脚本尾部 SSH ECONNRESET 闪断不阻断（服务已上线验证）。

## v43 · 2026-10-07 · 顶层归档随本提交 · fix

**真机接入前终审（代码/需求端/进程链路三段全查）**

- 提交说明：fix: 终审——bambu-link 签名核对/多色+材料留空匹配死区/大 3mf 提取内存防护/待审批过滤
- **bambu-link 真机面核对（client.js 全文首读）**：构造签名 `constructor(accessToken, host, sequenceStart, port, serial)` 与调用完全匹配；getFullState/getMqttClient/printGcode_file/stateUpdate 事件全部存在于 dist；project_file 的 `ftp:///sdcard/` URL 前缀为协议惯例（SFTP 上传后同一定位）；X1/H2D 走 SFTP(22)、P1/A1 走 FTP(21)、超时/会话泄漏防护齐备。**AMS/状态报文实际形状与 getFullState 解包的假设仍需真机核对**（阶段 0 首要项）。
- **修复①（匹配死区）**：多色 + 材料留空（材料反推场景）——materialMatch 空串恒 false 导致 amsCoversColors 永远选不中机；改「有材料按 exact/family 两档匹配，无材料维度放行仅按颜色」，材料反推排除（exclude）在多色路径照常生效。
- **修复②（内存防护）**：3mf 内嵌参数提取是同步整文件读（adm-zip 限制），200MB 上限文件会拖垮提交请求——>50MB 跳过提取（列表显示兜底「切片参数内嵌」）。
- **需求端小优化**：记录列表加「只看待审批」过滤（审批人高频动线）。
- 测试：十套 133 项全绿（+多色材料空选机/反推排除双断言）。
- 部署：生产 200；部署脚本尾部 SSH ECONNRESET 闪断复现（瞬态，不影响上线，已多次观察）。

## v44 · 2026-10-07 · 锚点=顶层仓库本批归档提交 · chore

**NAS_*→DEPLOY_* 连接键改名批（旧 NAS 残留清理，曼波定）**

- push.js 读键/注释/报错文案、.env.example、AGENTS.md 部署行、本地 .env 键改名（push 时覆盖部署目标同批生效）；
- 本仓 push 无 git 步骤，代码随顶层仓库归档；不影响运行时行为。

## v45 · 2026-10-07 · 锚点=顶层仓库本批归档提交 · feat

**上传通道 FTPS(990) 适配 + 4A 隔离区双机实测批（31→2 跨网段路由打通同批）**

- 提交说明：feat: 上传通道适配官方 FTPS 990（新固件 21/22 已关实测）——basic-ftp implicit TLS，FTP 21 回退保留
- **实测动因（4A 隔离区 192.168.2.x 两台 P1 系真机，云模式）**：TLS 证书（BBL CA，CN=SN 00M09D541710031/00M09A371900389）确认为拓竹打印机；LAN 端口集 990/8883/6000 常开，**21/22 全部 ECONNREFUSED**——社区明文通道（SFTP:22/FTP:21）在新固件已不存在，官方 990 FTPS（vsFTPd 3.0.5）为唯一文件通道。node-ftp 无 TLS 能力，引入 `basic-ftp`@6.2.2 实现 `ftpsPut`（implicit TLS + rejectUnauthorized:false 自签）；`uploadBuffer` P1/A1 分流改为 FTPS 优先 → FTP 21 回退（双失败错误信息含两通道）；`disconnectFileSession` 补 FTPS 清理。MQTT 8883（bambu-link）通道不受影响。
- **网络侧同批（详录见顶层 DEVLOG 与 lab-network skill §九）**：31→2 跨网段「ping 不通」悬案根因=主网缺去程路由（4A nft counter 0 实证包未到达），解法=主网各机本地加静态路由 `192.168.2.0/24 → 192.168.31.98`（笔记本 route add -p + 小电脑 SSH 同批；主路由零改动）；4A DHCP 静态租约 printer-189/printer-133 固化两机 IP。
- 测试：新增 `test/printer-upload-channel-test.js` 8 项（分流/回退/双失败报错/SFTP 机型不触 FTPS/connectFTPS 连接参数/失败不残留会话），十套全绿变十一套 141 项全绿。
- 文档：PRINTER-LAN-API.md §1.4/§5 对照表同步实测结论；README 测试节登记新测试。
- 遗留：两台打印机 Access Code 待上屏抄取 → `.env` 四列填入后重启即联调；`PRINTER_NAMES/MODELS` 建议按 SN 尾段区分（printer-189/printer-133）。

## v46 · 2026-10-08 · 锚点=顶层仓库本批归档提交 · feat

**全链路优化批 + 收缩量标尺（曼波「一次完成」批：全链路体检报告落地 批1~批4 + 新需求）**

- 提交说明：feat: 全链路优化批+收缩量标尺——完成事件补收尾/巡检动态阈值/复刻/ETA/损坏隔离/颜色与打印机 datalist/XSS 转义/建议池撞 id 修复/审批链遗留清理

- **① 收缩量要求标尺（曼波新需求，本次主线）**：taxonomy 标签池 fit 组新增 shrink_scale（-3~+3 滑块，8 组 21 字段）——负数=要求负收缩（打印件偏小）、正数=膨胀涨量（偏大）、越靠近 0=尺寸偏差要求越小；映射三条出厂种子规则（27 条）：shrink-negative(58, ≤-2 → xyContourComp -0.15)、shrink-expand(58, ≥+2 → +0.15)、shrink-precision(56, ±1 近零区 → precise 降速)——每个非零值恰好命中一条（互斥完备有断言）；getTaxonomy 输出新增 minLabel/maxLabel，前端滑块两端文案字段化（挠度标尺同步补 -3 柔顺/+3 刚性）。
- **② 完成事件补收尾（批1）**：finish 落在停机/重启窗口时，重启后首报文 prevState 为空、变迁检测恒不发事件，幽灵任务要等 12h 巡检——resolveJobEvent 提纯为纯函数，首报文实况 FINISH/IDLE 且引擎在册任务 → 立即补发 finish/idle 收尾（无任务首报文仍不发）。
- **③ 巡检阈值动态化（批1）**：原固定 6h×2=12h；start 事件时捕获 mc_remaining_time 存 task.expectedMinutes，巡检阈值改「预估×2 且 ≥1h」，无预估退回 12h（staleThresholdMs 纯函数）。
- **④ 真机联调核对面（批1）**：GET /api/printers/:id/debug（admin）返回 raw state 报文全量+连接/新鲜度元信息——AMS 报文形状/gcodeState 序列假设出错时区分「报文假设错」还是「解析错」。
- **⑤ 建议池撞 id 修复（批2）**：建议 id 固定 sug-<key>，采纳后同 when+set 再提交与已采纳条目撞 id，adopt 永远命中旧条目报「不可重复处理」成死单——id 独立生成（时间戳36进制+随机），key 仅作聚合键（回归断言入 learning-loop-test）。
- **⑥ 颜色静默降级治理（批2）**：colorReference 仅 14 色名，字典外色名 colorRgb=null 时 findTray 按任意颜色放行——新增 GET /api/print/colors 字典窗口；提交页颜色栏 datalist+未识别色名知情提示；store.create 对字典外且非 hex 的颜色写 processWarnings（不拦截）。
- **⑦ 指定打印机校验（批2）**：自由文本拼错此前静默走自动匹配或永排——提交端点校验 assignedPrinter 必须命中 .env 登记清单否则 400 带可用清单；页面 datalist。
- **⑧ XSS 转义（批2）**：displayName/文件名/轨迹备注/建议理由等用户可控字段全量过 esc() 再进 innerHTML（存储型 XSS 面，内网低危但成本低）。
- **⑨ 存储损坏隔离（批2）**：预约存储/账号存储/分发状态文件损坏时坏文件改名 .corrupt-<ts> 留档再按空启动——原「损坏按空启动」下一次写入会把仅存数据静默覆盖，当日数据无备份可救。
- **⑩ 页面体验批（批3）**：上传进度条（fetch→XHR upload.onprogress，200MB 不再只显示「提交中」）；打印机卡 admin 控制按钮（暂停/恢复/停止，二次确认——API 早有页面没有）；已完成单「复刻」按钮（POST /api/reservations/:id/reprint，服务端复制源文件免重传，需求链路按当前规则库重新定档，新单走完整审批流）；givenUp 恢复 prompt 换打印机下拉；队列 ETA（3mf 提交时提取内嵌预估时长 estMinutes：gcode 头部秒数/时分秒双流派+time_cost 兜底，队列条按内嵌预估求和、在打按打印机实时剩余求和，页面 ETA 条+/print-status ETA 行共用 etaSummary）。
- **⑪ 结构优化（批4）**：reservationStore 加 mtime 缓存（读频繁写低频，外部手改 mtime 变化自动失效重读，语义与每次重读一致）；history 截尾 200 条；审批链遗留安全清理——approvalService/eventSubscription/approval-test 删除（仅彼此引用，路线 A 起零接线；dispatcher 镜像分支与 bitable/client 保留服务历史任务恢复）；/api/chat/command 鉴权本批不动（需网关侧同批改契约，跨仓）。
- **测试**：十套 158 项全绿（审批 9 项随退役删除；新增：收缩标尺 3 项+颜色警告/estMinutes/复刻 4 项+ETA/变迁判定/巡检阈值/损坏隔离 5 项+撞 id 回归 1 项等）；冒烟：health/colors/taxonomy.shrink_scale/注册链路实测过，前端内联脚本 node --check 过；persist-test 清理语句随隔离语义改幂等。
- **踩坑**：ops-test 损坏隔离用例初版放在文件后部，同步改名与先启的异步用例竞态（隔离把存储文件改名、悬挂中的审批用例 get 返 null）——用例挪到文件首部（先于一切异步）并注明原因；manager.js handleStateChange 曾重复声明 prev（SyntaxError 即测即修）。
- **文档**：README（taxonomy 21 字段/种子 27 条/可靠性段/API 表 3 端点/测试节十套 158 项）、registry.js（bambu windows+notes）、顶层 AGENTS.md 定制窗口行（bambu 补 colors 窗口）；使用指南 HTML 无字段级内容不需同步。
- **遗留**：批5 自动切片（Bambu Studio CLI 探针批）未启动，需真机/CLI 环境先行；两台 4A P1 Access Code 上屏后真机联调时用 debug 端点核对 AMS 报文。
- **⑫ 前端展示优化（同批二次交付，曼波「展示形式可优化项一并落地」）**：①状态语义色重排+打印中徽标呼吸脉冲（待审批橙/已通过蓝/排队中靛/打印中橙红脉冲/完成绿，进行中状态一眼可辨）；②打印机失联标注——getApiStates() 透出 stateStale（/api/printers），幽灵空闲（报文过期）页面显示灰色「失联」标签+警示行+卡片降透明度，不再误信最后的空闲态；③队列条升级全员可见（原挂在 reviewer-only 黄条函数里成员看不到）+队列前 4 单明细（单号/文件/加急/剩余件）；④列表状态轨迹折叠（默认最近 2 条+「展开全部 N 条」，跨 15s 刷新保留）+参数快照折叠（默认 8 项+「＋N 项」，参数名走 PARAM_LABELS 中文名）；⑤taxonomy 组标题点击折叠（默认全开不破坏「默认不勾」动线）；⑥已选工况摘要 chips（已选 N 项+中文名+一键清空，bool 字段不带「：true」尾巴）；⑦材料类型 datalist（常用 12 种）；⑧移动端 <720px 表格卡片化（td data-label 灰标签逐行呈现）+chip/按钮触控目标放大；⑨行内实时进度（列表打印中行 join 打印机实时进度条）；⑩微交互（行 hover/按钮过渡/列表加载态）；⑪表头语义修正（thead 显式包裹——移动端 thead{display:none} 才能生效，修掉卡片列表残留表头行的实测瑕疵）。
- **浏览器实测（照 v38 起流程，IAB 真浏览器）**：登录→组折叠切换→勾选 chips 摘要联动→收缩标尺滑 -2（数值/摘要/参数预览「命中 3 条规则」实时联动）→一键清空全恢复→XHR 提交链路端到端（页面内构造 File 走真实 upload.onprogress，中文文件名「xhr-e2e-测试件.3mf」正确落库，R20261009-003）→移动端 390px 卡片化+表头隐藏复查；整页截图确认视觉。踩坑：curl -F 从 Windows 控制台发中文进测试夹具会 GBK 乱码（浏览器 FormData 路径无此问题，测试夹具勿用控制台 curl 造中文数据）；IAB 整页截图有内容拼接伪影（DOM 实际唯一，h1×1 验证），视口截图为准；原 Playwright click 对该页按钮 actionable 等待恒挂起，页面内 evaluate click 为等效替代。

## v47 · 2026-10-10 · 锚点=顶层 v145 归档提交 · fix

全量审查修复批（五路审查子代理 + 基线测试跑批后定修）。

- **P0：dispatcher.start() 接线回归**——v37 退役 startEventSubscription() 时把启动调用一并弄丢，分发引擎自 v37 起在生产从未启动：队列恢复（restoreState）、jobEvent 完成收尾/失败重排/份数续打（bindPrinterEvents）、printing 幽灵巡检（staleTimer）、退出冲刷（hookExitFlush）全部为死代码；被「真机未接入（printers:0）+ 十套桩测试直调内部方法不经过 start()」双重掩盖。startServer() 接回 dispatcher.start()，并补导出 startServer 供测试/运维脚本用。
- **新增 test/bootstrap-test.js（生产入口级测试）**：以 startServer() 为准断言引擎随启动接线（落盘队列恢复/巡检定时器/退出钩子/临时端口），锁死「测试入口≠生产入口」类盲区。
- **P1：usage 上报默认端口修正**：原默认指 :3000（hub），端点实际在网关 :3010——打印域活跃统计上报全部 404 静默丢弃，运维台「队员活跃」缺打印域。
- quietHours 积压身份键唯一化（五仓同批：gatePayload 入队签发 crypto.randomUUID()，同毫秒碰撞不再互吞；本仓合并保存已有，仅补 id 键）。
- push.js 测试闸门改自动发现 test/*-test.js（原与 package.json 双维护，漏改即绕闸）；清理僵尸依赖 lowdb/node-cron/ws（全仓零引用）。
- 文案修正：缺料卡/失败卡不再指已移除的 /print-dispatch（改指预约页面/运维台）；/help 补列 /print-ams（指南 MD/HTML 本就有，代码侧滞后）。
- npm test 11 套全过。**部署状态：本项目 push 为纯 SFTP 无 git 步骤，因小电脑离线（本机在校园网侧 + Radmin 不通）整批挂起——上线后 npm run push 即完成部署；本版锚点=顶层 v145 归档提交。**

## v48 · 2026-10-12 · 锚点=顶层归档待补（未提交状态 SFTP 直传） · feat

**训练集录入工坊大批次：几何自拟合 + 拟合度 + 3D 标注 + 机型隔离 + 切片桥 + 注册关闭**

- **收缩量条下架**：shrink_scale 标签与配套 3 条规则移除，TAXONOMY_VERSION v3（几何体检批内再升 v4）；
- **几何体检 v4**：`src/services/modelFeatures.js`——STL/3mf 解析（焊接/边表/亏格/平面环拟圆/悬空分带/贴底接触/曲面占比），taxonomy 新增「几何体检（自动检测）」组 4 标签（通孔补偿/悬空支撑/曲面保护/小接触面裙边）+ 规则引擎 4 条种子（priority 60）；拟合口径修正后另立 `paramFit.js`；
- **训练集录入工坊** `/train.html`（无审批）：模型（自动特征）+ 已切片 3mf（自动提专家参数）+ 工况勾选（人工标注 ≥1 项硬校验）三方合成样本；`trainingStore.js` 索引 + 文件归档 `bambu-data/training/files/`；
- **拟合度条（曼波纠正语义）**：`paramFit.js` 引擎(工况)参数 vs 专家(切片)参数贴合度，只在专家声明键上评估；差异项一键「记忆为规则候选」进待审池——知识库覆盖缺口直接度量与记忆闭环；
- **3D 工况标注工房** `annotator.js`（纯 WebGL）：轨道旋转/滚轮缩放/面拾取（单次 draw 颜色属性缓冲）/悬停高亮/遮挡感知标注点/自由标注附备注；工具排=悬空需支撑/受弯/受压/接触面/外观面/自由；空间标注随样本存 `spatial`——人修正几何链路盲区的接口；
- **机型隔离**：`printerFleet.js` 机队档案（`.printer-fleet.json` 人工维护，种子 X1C/P1S/AD5M Pro），样本按 `machine` 归档，几何链路全机通用；
- **outcome 奖励通道 + JSONL 导出**：样本回填打印结果（成功/失败/部分成功+问题），`/api/training/export` 供训练管线；
- **渲染一致性验证**：mesh 端点与特征分析同解析路径，三方对账（三角面/焊接顶点/包围盒）STL+3mf 双格式全 ✓；
- **注册关闭**：`/api/auth/register` fail-closed 403，UI 改「联系 2805328773@qq.com」；
- **测试**：新增 model-features(16)/param-fit(5)/training-store(11) 三套，全量 14 套全绿；push 闸门自动发现 test/*-test.js 已覆盖；
- **npm run push 纯 SFTP 部署**（本版未做顶层归档提交，锚点待补）。

## v49 · 2026-10-13 · 锚点=顶层归档待补（未提交状态 SFTP 直传） · feat

**3D 标注支撑检出具批：悬垂自动染色 + Shift 同特征并选 + 右上角 3D 指向标（曼波三点需求 + 两枚存量 bug 修复）**

- **支撑标注修通（曼波「支撑的标注功能目前还有问题」）**：病根是工具 shape 两边对不上——train.html 配 `survey`、annotator 点击处理认 `support_region`，点击落到点标注兜底，v1.8 支撑染色成死代码；统一为 `support_region`（后缀「点面染悬垂」，survey 仅作历史样本字段兼容）。`?v=20` 破缓存。
- **悬垂检出具（点面）**：平滑洪波（25°）取「人眼的那个面」→ 区内**悬垂带**（朝下、法线与 −Z 夹角 ≤25°=重悬空带、非贴底）染红、其余淡蓝，口径与 modelFeatures.overhangSevereDeg 一致；无悬垂的面点击给提示不落标注。
- **Shift 同特征并选**：候选=全模型悬垂带 ∩ 与种子悬垂带平均法线夹角 ≤30°（朝向相同）∩ 包围盒至少一轴重叠（坐标方向相同，容差 2% span），**单轴区间扫掠+并查集**传递闭包（视图网格上限 12 万面，两两暴力不可行）——一排同高孔位、被筋隔开的同一高度面一次收齐；无同特征给提示。
- **右上角 3D 指向标**：纯 WebGL 三轴箭头（杆+锥+端盖）+ 眼空间背光圆盘，随视角旋转；字母层走 SVG（背向相机调暗）；pick/hover 帧不画（不污染拾取缓冲）；角落 scissor 清深，模型贴边也不遮挡。
- **P0 存量修复：getAnnotations 未定义**——该名字只在返回 API 的属性上，作用域内无函数，全文件 13 处 `opts.onChange(getAnnotations())` 必抛 ReferenceError：标注已 push 且渲染，但 onChange 必炸、页面标注清单永不刷新。补作用域函数并让 API 属性直接引用。
- **染色即时重绘**：recomputeTints 只重传 tint 缓冲从不触发 GL 重绘，区域染色要等下一次鼠标划过才现身——末尾补 invalidate()。
- **指向标转置修复（曼波实测当场抓出）**：首版箭头矩阵把世界→眼旋转写成转置（逆旋转），字母用 basis、箭头用 Rᵀ，动起来对不上；改为 basis 三元组直接作 R 的三列。
- **浏览器实测（IAB + 临时 harness 页，验后即删）**：夹具=立墙+两块同高悬臂+三轴都不对齐的干扰悬臂。普通点悬臂底面=仅该底面染红（faces 2/sup 2）；Shift=两悬臂同染（faces 4/sup 4/shift true）干扰块正确排除；无悬垂面=提示不落标注；孤立悬垂 Shift=「无同特征」提示；同 seed 再点=取消；指向标三角度截图核对字母箭头同步（X 正对相机缩成点）。踩坑：合成点击必须补 mousedown（moved 防抖只在 mousedown 清零）；readPixels 包一层即可窥探拾取真值。
- npm test 全部通过。

## v50 · 2026-10-13 · 锚点=顶层归档待补（未提交状态 SFTP 直传） · fix+feat

**录入工坊补丁批（曼波三条反馈 + 入库 P0 双雷）：载荷性质显显、机队添员、可信度下架、入库链路修复**

- **P0：新登录用户工况区空白、入库永远被拒**——loadTaxonomy/loadFleet/computeFit 只在 init() 的「刷新时已登录」路径调用，登录过渡（renderIdentity）只刷 loadSamples：现场新登录拿到的页面工况勾选区 0 组 0 项，submitSample 恒被「工况勾选不能为空」弹回。重构为 initWorkbench()（TAXONOMY 非空即跳过防双渲染），renderIdentity 统一走它，登录过渡与刷新同路径。
- **P0：所有带工况的入库请求 400（Cannot access 'extraction' before initialization）**——v48 起样本路由里拟合度块引用 extraction 在其 let 声明之前（TDZ），try/catch 兜成 400 文案回给前端；v48 从未上过生产、本地测试又只测 store 不测路由，今日首部署即爆。修法：切片提取块移到拟合度块之前。
- **载荷性质上箭头（曼波：载荷性质没能在箭头上体现）**：loadNature 此前只入存储与 taxonomy 联动。annotator.js 箭头文字改中文三段式「受压载荷·静载·中载」（LOAD_TYPE_LABEL/NATURE_LABEL 映射，受力类型顺势中文化）；train.html spatialLabel 同步补性质+量级；?v=21 破缓存。IAB 冒烟：bending/impact/heavy 桩箭头标签「弯曲载荷·冲击·重载」正确。
- **机队添员 + 可信度下架（曼波点名）**：.printer-fleet.json 与 printerFleet.js 种子新增 Bambu Lab H2D（350×320×325）、Flashforge Adventurer 5M（AD5M，220³）、Flashforge Creator 5 Pro（C5 Pro，256³ 四喷头多色）；机型 reliability 字段无任何消费方（评分职责已归 paramFit）连数据删除，下拉框仅显机型名（原「（品牌｜可信度 75）」尾巴）。C5 Pro 型号全称经 web 搜索核实。
- **回归验证**：本地隔离环境（AUTH_STORE_FILE/TRAINING_FILES_DIR 重定向 + 页内构造 File）真服务端 E2E：退出→重登（工况区自动出 9 组 43 项）→勾选→选机型→入库 → 「✅ 样本 T20261012-001 已入库」列表落行；npm test 全绿。
## v50 · 2026-10-13 · 锚点=顶层归档待补（待推） · fix

**载荷箭头补显「载荷性质」（曼波：载荷性质没能在箭头上体现）**：`loadNature`（静载/动载疲劳/冲击/振动）此前只入存储和 taxonomy 联动（syncLoadsToSelection 本就消费它），箭头标签与标注清单都不显示。① annotator.js 箭头文字改中文三段式「受压载荷·静载·中载」（受力类型也顺势中文化，新增 LOAD_TYPE_LABEL/NATURE_LABEL 映射）；② train.html spatialLabel 同步补性质+量级+类型中文（`?v=21` 破缓存）。IAB 冒烟截图验证：桩选择器落 bending/impact/heavy 箭头，标签「弯曲载荷·冲击·重载」正确呈现。**部署状态：未推，待下次 `npm run push`。**

## v51 · 2026-10-13 · 锚点=顶层归档待补（未提交状态 SFTP 直传） · fix

**面逻辑统一（曼波：接触面识别有问题、受压区是好的，以受压区为准）**：接触面/外观面原走「平滑连通片」洪波（25° 逐步法线，可沿曲面渐变爬出种子法向、绕整圈），受压区走「法向轴向连通」洪波（predAxis：与种子法线平行 ±64°、边邻接连通）。三工具统一为 axis_region，coplane_region 分支与 predCoplanar 死代码删除；悬空需支撑保留独立语义。annotator.js 升 v2.0，`?v=22` 破缓存。24 边棱柱 harness 实测：侧墙点击两工具各染 6 面（轴向行为，旧平滑洪波会染满 24 面），面集合逐一相同；顶面平面上两逻辑本就一致作回归对照。

## v52 · 2026-10-13 · 锚点=顶层归档待补（未提交状态 SFTP 直传） · fix

**支撑标注交互修批（曼波三连：Shift 后大片浅蓝、区内点击取消无效、取消/撤销体验差）**

- **浅蓝溢出双源修**：① Shift 同特征并选不再把命中面各自的平滑片拖进来当淡蓝底，只红染命中面本身；② Shift 种子也改**纯红**（faces==supportFaces，不带淡蓝底）——Shift 语义=精准批量标悬垂；③ 普通点击的淡蓝底保留（「选中的面里不需支撑的部分」语义）但平滑洪波加 **60° 法线锥**（floodSmooth 可选轴约束，口径同受压区 ±64°）——孔壁/圆角不再被爬满一整圈。
- **区内任意面取消**：同工具点击染色区内任意面即取消该标注（原只认恰好点中种子三角，点区内其他面无反应——「取消选中点击还是没有用」）；两条区域分支（support/axis）统一该手势，取消时同步清 selectedId。
- **重做栈**：新增 redo（Ctrl+Y / Ctrl+Shift+Z / 列表「↪ 重做」按钮），snapshot 时截断重做分支；undo/redo 后清失配的 selectedId。
- **回归实测（双隧道 harness，验后即删）**：底块+两条 ∩ 形半圆隧道（洞顶悬垂带 15°/段平滑可爬）。普通点击 A 洞顶=16 面 60° 锥+8 面红带；Shift 点 B 洞顶=两洞顶红带共 16 面、faces==supportFaces（零淡蓝）、A 带被同特征并选；点区内另一面=整条标注取消；undo 恢复/redo 再取消 ✓。

## v53 · 2026-10-14 · 锚点=顶层归档待补（本批 SFTP 直传） · feat

**双品牌纯内网批（曼波令：4A 拔线打印机区转纯内网前把链路做好）——闪铸局域网适配 + 状态观察台 + 文件分发品牌分流**

- **闪铸适配层 `src/printer/flashforge.js`（新）**：LAN Only 模式下 TCP 8898 HTTP REST（社区逆向文档 Parallel-7/flashforge-api-docs，AD5M/5M Pro 固件 3.2.7 校准）——/detail 轮询（5s，FLASHFORGE_POLL_MS 可调）状态归一为拓竹口径 gcodeState（manager.resolveJobEvent 直接复用；取消中归 IDLE 走既有幽灵收尾=失败重排）；/control jobCtl_cmd（pause/continue/cancel，payload JSON 字符串化）；/uploadGcode multipart（serialNumber/checkCode/fileSize/printNow 头）+ /printGcode 两步式分发（先传后打，失败重试不重传）；/gcodeList；8080 MJPEG 摄像头。认证复用 .env 五件套（PRINTER_SERIALS=serialNumber、PRINTER_ACCESS_CODES=checkCode），无凭据 fail-closed 拒连。Creator 5 Pro（四喷头）协议社区未覆盖，按 5M 兼容实现，真机以 /debug rawState 校后再修。
- **manager 品牌分派**：brandOf/cameraKind 纯函数（导出供测试）；拓竹=bambu-link MQTT、闪铸=HTTP 轮询，同一状态机/jobEvent/分发引擎；getAvailablePrinters 拓竹闪铸均自动可分发（原「闪铸走人工通道」退役）；/api/printers 增 brand/camera/cameraUrl 字段。
- **拓竹侧增补**：腔灯 ledctrl 指令（lightControl，MQTT 直发）；TCP 6000 本地 H.264 流中继通道（openCameraStream，每观看客户端独立 socket）。
- **文件分发品牌隔离（dispatcher）**：brandForFile 纯函数——gcode/g/gx→闪铸、其余→拓竹，matchPrinter 匹配层不可见跨品牌机（切片格式互不兼容，跨喂=废件）；远端文件名扩展名跟源文件走；isUnslicedFile 口径同步扩（3mf+gcode 系=切片产物，reservation.js 同批）。
- **提交链路**：上传白名单扩 .gcode/.g/.gx，与 3mf 同走审批直通（参数已定不定档）；3mf 参数提取仅对 3mf 触发（gcode 跳过）；前端 accept/提示/直通横幅同步。
- **状态观察台 `public/status.html`（新）**：机队卡片网格（品牌徽标/状态+失联标注/进度条/三路温度含目标值/当前任务/AMS 或进料口彩色槽位盘）；画面区双通道——闪铸 MJPEG `<img>` 直连服务端代理、拓竹 P1 系「▶ 连接画面」经 WS 中继 + WebCodecs H.264 解码（Annex-B 拆 NALU、SPS/PPS 缓存配 codec、IDR 随机接入，Chrome/Edge 94+）；X1/H2D RTSP 通道占位待接。指令条（admin）：暂停/恢复/腔灯开/关/停止。5s 轮询。预约页页头加入口。
- **端点（index.js）**：GET /api/printers/:id/camera/mjpeg（登录，HTTP 管道代理，主网设备免 31→2 路由即可看 2.x 画面）；WS /api/printers/:id/camera/h264（upgrade 手动 cookie 会话校验）；POST /api/printers/:id/light（admin）。依赖新增 ws@8.22。
- **测试**：test/flashforge-client-test.js 新增 12 项（fetch 桩：报文形状/状态归一/AMS 双口与单口/上传头/失联/fail-closed；显式 process.exit 防 require 链常驻句柄挂闸门）；dispatcher-manual-race-test 桩补 brandOf；UNSLICED_HINT 文案扩双品牌（保留「切片为 3mf」兼容短语，ops-test 连带过）。全仓 15 套件全绿。
- **部署状态**：本批 SFTP 直传；v47 训练架构半成品与 v48~v52 修补随本批首次上线。遗留：拓竹 Access Code 与闪铸 LAN 模式/序列号/检查码均待上屏抄录入 .env（未填前拓竹 MQTT 标「故障」、闪铸拒连，属预期，不碍服务起）。

## v54 · 2026-10-14 · 随顶层归档提交落地 · fix

迁移后全量审查修复批（6 路只读审查产出）：**4 P1**——①src/index.js:450 axis 分支半成品残片 `NOTE_OK` 裸标识符，受弯轴线标注自上线整链 ReferenceError→400，按兄弟分支模式补 return（FileExists 校验 a/b/dir）；②authStore.js:188 `/^[S]{6,}$/` 丢反斜杠致管理员重置密码自 10-12 上线恒失败，改 `/^\S{6,}$/`，同函数「清会话」原挂在无消费方的 user.sessions 上，改为遍历顶层 data.sessions 按 userId 摘除；③index.html:814 unsliced 门未跟 v53 双品牌口径（只认 3mf），闪铸 gcode/gx/g 单审批按钮恒禁用、直通链走不通，前端门与文案对齐 SLICED_EXT_RE；④train.html:552 syncLoadsToSelection() 错位顶层作用域（仅加载时 no-op 执行），归位 onAnnotationsChange 尾部，载荷箭头→隐藏工况勾选组联动恢复。**P2**——⑤annotator.js 六处标注创建漏发 _aid（选中光环/点选路由/编辑删除面板全拿 undefined），新增 pushAnnotation 统一 ++st.seq 发号；⑥trainingStore load 损坏仅 warn 按空启动、下次 save 静默覆盖，补 .corrupt-<ts> 隔离（对齐 reservationStore 口径）。**P3**——slice-with-engine.js Orca 路径两机探测（env 优先）；.env.example 两处文档陷阱修正（USAGE_REPORT_URL 3000→3010、ADVENTURER5 示例型号不命中 brandOf 换 AD5 并加注）。**测试**——ops-test 补 2 断言锁 v53 口径（gcode/gx/g 审批放行 ×3 + 双品牌未切片谓词 ×5）；npm test 14 套全绿。**未动项**：/api/chat/command 加鉴权需与 hub /print-* 转发两仓同批（单边加锁断产线），转待办。

## v55 · 2026-10-15 · 锚点=顶层归档待补（本批 SFTP 直传） · feat

**观察台 v55：H2D 画面通道 + 全量远控面板（真机 H2D 全链路实测，曼波令「所有远控的全部功能」）**

- **H2D 画面通道**：src/printer/rtsps.js（新，零新依赖）自研 RTSPS 客户端——X1/H2D 系画面 = rtsps://bblp:<访问码>@<ip>:322/streaming/live/1（RTSP over TLS，LIVE555 digest 认证；**URI scheme 必须写 rtsps，写 rtsp 会 301**；端口 322，非 554 非 6000）。RTP interleaved 解包（**$ 分帧按位置解析：实测 PLAY 响应回来前 RTCP SR 先到**，二进制与 RTSP 文本混跑必须按首字节分流，跨类型跳字节会把响应文本当垃圾吃掉——首轮实现即栽在这）+ H.264 depacketization（单 NALU/STAP-A/FU-A 重组）→ Annex-B 字节流，与 P1 TCP6000 裸流同款，WS 中继与 WebCodecs 前端零改动复用。真机实测 ≈2.1Mbps，GOP ~5s。
- **v53 遗留双 bug 修复（拓竹画面此前整链不可用）**：①index.js handleCameraUpgrade 把 cookies **对象**传 resolveSession（应传 .bambu_session token 字符串）→ WS 升级恒 401；②status.html toggleP1Stream 未定义（只有 startP1Stream）→「▶ 连接画面」点按 ReferenceError。播放器统一改名 startH264Stream/closeH264Stream/toggleH264Stream，rtsp/p1stream 共用。
- **全量远控**（分级权限曼波拍板：低危 reviewer+ / 危险 admin；动机械仅空闲）：client.js 新增 setSpeed(1-4)/setFanSpeed(part|aux|chamber 0-255)/sendGcode/calibration/home/moveAxis(X|Y|Z，|d|≤100，Z 限速 1200)/unloadFilament（走 bambu-link 现成封装，**参数校验前置于连接检查**）；lightControl 扩展工作灯；manager.js `_bambuClient` 品牌闸 + canJogMachine 状态门（IDLE/FINISH/FAILED，端点 409 硬校验）；index.js 新端点 speed/fan/gcode/home/move/calibrate/unload + pause/resume/light 降档 reviewer+。
- **ledctrl 序号类型修复**：组帧 sequence_id 用字符串致回包匹配器恒超时（bambu-link 自家 sendPrintCommand 全数字），改数字后灯控即回 200。
- **printerStates 反馈字段**：nozzleTargetTemp/bedTargetTemp/fans(part,aux,chamber)/speedLevel(从 raw.spd_lvl)/lights(chamber,work)——增量报文缺省保持 null；前端速度档高亮/风扇现值/目标温度回显。
- **status.html 控制面板**：reviewer 档=暂停/恢复/双灯/速度 4 档 segment/三风扇滑条；admin 档=停止（红确认）/退料/校准/回原点/轴 Jog 垫（XY±10/±1、Z±5）/gcode 直控台（红警示+逐条确认）；动机械按钮非空闲/失联置灰；拖滑条/输 gcode 时跳过 5s 重渲染防打断。
- **WS 中继背压**：bufferedAmount>4MB 丢帧，防慢客户端撑爆服务端内存。
- **测试**：新增 test/rtsps-test.js（13 断言：digest 回归向量/FU-A 重组与半片丢弃/STAP-A/interleaved 分帧「文本保护」回归/RTP 头 CSRC+扩展剥离）+ test/printer-control-test.js（11 断言：canJogMachine 门控表/速度风扇 gcode 轴动参数域/cameraKind 分型）；npm test 16 套全绿。
- **真机联调（本地 H2D=0948BJ672900421@192.168.2.116）**：RTSPS 会话直连 2.1Mbps、WS 中继 7s 1.64MB STREAM PASS、灯控三连 200（修后）、速度/风扇/gcode 200、无凭据 401、坏参 400。生产随本批部署。

## v56 · 2026-10-15 · 锚点=顶层归档待补（本批 SFTP 直传） · feat

**设备化观察台 + 预约页重构 + 审批链审查批（曼波令「bambu 设备 UI 全量实现 + 预约页去学习链路 + 3D 界面嵌入 + 载荷同一链路拟合 + 审批链路审查」）**

- **观察台设备页签**：控制面板重组为页签（状态+画面常驻；温度/风扇速度/AMS/运动/维护校准/gcode 台，reviewer 3 页 admin 6 页，页签态跨 5s 重渲染保留）。新增：①温度控制（喷嘴 0-350/热床 0-120，M104/M140 封装，打印中可调，当前/目标双显）；②AMS 切槽进料（ams_change_filament 自组帧，空闲门控+槽位余量/湿度显示，真机帧格式待回标）；③文件管理（/sdcard 列表/删除/选中 3mf 直接开打 project_file，**FTPS 990 通道**，admin+空闲门控）；④校准细分（full/level=option 1/vib=option 2，社区位口径真机待回退全量）；⑤设备全景条（喷嘴 0.4/HS01、WiFi dBm、固件版本、AMS 湿度、槽位余量）。闪铸卡片保持低危四件。
- **预约页重构**：①学习链路 UI 整体退役（#reviewCard 规则池/专家导入/建议修正按钮/参数预览面板/训练录入链接及关联 JS 全删；服务端端点保留待接回）；②train.html 3D 工况标注界面整体迁入提交卡（WebGL 标注器 annotator.js 复用，STL 选定自动 model-features+training/mesh 装载，孔口候选环直通）；③**载荷工况由 3D 标注驱动**——taxonomy load 组隐藏，标注箭头 syncLoadsToSelection 折算 load_* 勾选进 applyRules 同一条拟合链，只读摘要回显；step/obj 不可标注格式回退手勾；④spatial 标注随单存档（净化逻辑抽 utils/spatialSanitize 唯一权威，训练端点共用；reservationStore 落库+复刻单携带）；⑤train.html 整页退役，样本库管理（列表/回标/删除/导出）并入预约页 reviewer 卡；⑥PARAM_LABELS 保留（列表快照渲染）。
- **审批链高危三连修（审查报告 APPROVAL-CHAIN-REVIEW.md 30 项随批落档）**：①审批↔取消竞态——approveReservation 入队关键路径清 await（群播 fire-and-forget 后置），堵死「已取消单真机开打」；②打印中取消停机失败不再静默（重试一次+人工介入卡过静默闸）；③enqueue 幂等命中显式抛错（不再滞留「已通过」）；④SLICED_EXT_RE 双份合一至 utils/fileTypes（防漂移）。
- **🔥 H2D 文件通道勘误（本批最有价值意外收获）**：真机实测 H2D **22/21 全关（ECONNREFUSED）、FTPS 990 唯一文件通道**——与 P1 系 10-07 实测一致，「X1/H2D 走 SFTP:22」老假设作废。不修则 H2D 真机分发上传步必炸（回滚重试耗尽转人工）。uploadBuffer 全系统一 FTPS 990 优先/21 回退；文件管理同改 FTPS（basic-ftp list/remove）；SFTP 代码保留备查。PRINTER-LAN-API §1.4/§5 已勘误。
- **测试**：新增 test/spatial-sanitize-test.js（7 断言：白名单/封顶/坏数据丢弃/切片口径合一）；npm test 17 套全绿。真机联调：deviceInfo 全活（0.4/HS01/-42dBm）、FTPS 文件列表通（空卡槽 []）、温度下发 200、AMS 坏参 400、无凭据 401。AMS 切槽/校准细分/动机械留页面人工验收（物理动作不代打）。
- **明确不做**：AMS 打印中换料（M620 系待查证）、IPCam/timelapse 设置、多观看者共享流、服务端学习链路端点退役（UI 退役 API 留）。
- **v56 现场热修（同日晚修）**：①观察台页签/面板按键全失灵根因=5s 重渲染守卫误伤（焦点在 .panel 内一刀切拦截，页签按钮也在面板内→永远不刷新），收窄为仅连续输入（滑杆/gcode 输入）跳过；②画面/MQTT 新建连接双双 Not authorized 实锤 **H2D Access Code 于本日某时轮换**（设备证书 CN=0948BJ672900421 未变；旧 MQTT 长连接因不重认证暂存续，断线即失联）——MQTT/RTSPS 401 均加「上屏抄新码」诊断提示。**曼波上屏抄得新码 b0cc08ae，两端 .env 更新+重启，全链恢复**（MQTT 重连成功 + 生产 WS 中继 STREAM PASS 1.33MB/6s）。**教训：Access Code 无常轮换（社区经验~3 个月，本次当日突变）——401/Not authorized 即上屏抄码，已内置诊断提示。**
- **v56 现场热修（画面终局 + H2D 文件通道勘误）**：①画面「已断开」终局定位=**ZCode IAB 内置浏览器的 WS 栈问题**——服务端中继与 node/curl/系统 Edge 全部 STREAM PASS（Edge 无头实测 1.33MB/7s），唯 IAB 内核 WS 拒连（ERROR 1006）；结论：用系统浏览器看。中继策略升级踢旧迎新（超上限淘汰最旧而非拒绝新观看）。②**H2D 文件传输真相**：FTPS 990 在 H2 系列只暴露外置 USB（无 U 盘 STOR 全 553、目录全空——今日实测+社区实锤）；Bambu Studio 不走 FTPS，走 **:6000 TLS 隧道协议（BambuTunnelLocal）写内部 eMMC**；变通=插 U 盘+开「Store Sent Files on External Storage」；正式=移植 :6000 隧道（参考 ClusterM/open-bambu-networking，立项待批）。③真 bug 修复：basic-ftp uploadFrom 传 Buffer 崩溃（source.once is not a function）→ Readable.from 修复。
- **v56 现场热修（自动切片可行性实证）**：scripts/slice-with-engine.js 真机跑通——20mm 立方体 STL → OrcaSlicer（H2D 0.4 机器档 + 0.20mm 基座 + PLA Basic 耗材 + 引擎参数覆盖 layerHeight/wallLoops/infillDensity）→ **60KB .gcode.3mf 产物**（自动重写为原生已切片板形态，剥模型实体）；CLI 退出码 1 仅为无头缩略图缺失，产物完整。**「预约台自动切片」技术可行性闭环**；剩余缺口=①小电脑装 OrcaSlicer（生产机零引擎）②H2D 文件进机通道（U 盘变通可当日闭环 / :6000 BambuTunnelLocal 隧道立项）。
- **v56 现场热修（H2 命令通道全链打通——本批最大成果）**：①**画面终局**=HTTPS 镜像（3443 自签证书）解决 WebCodecs secure-context 限制 + 系统 Edge 实测 1680×1080 画面上屏（ZCode IAB 内核 WS 另有独立问题，走系统浏览器）；②**H2 命令 topic 实锤**：H2 新固件只处理 device/{SN}/request 上的命令，report 上的被静默忽略仅回显（「echo 回包伪装成功」是此前所有远端控制验证的盲区根源——灯控/温度/开打在 H2D 上从来没真正执行过）；connect 后 patch dataUpdateTopic 按机型路由；③project_file 新世代完整帧 + ftp:///<name> 根路径；④uploadBuffer 新世代剥 /sdcard 前缀（H2 FTPS 只暴露外置 USB）；⑤切片桥空 stdin 容错；⑥basic-ftp Buffer→Readable 修复。**真机全链**：小电脑 Orca 切片（60KB 3mf）→ FTPS 上传 U 盘 → request 帧 → 打印机 RUNNING（喷嘴 111° 进入打印流程）→ 空打检测物理暂停（挤出一致性问题需现场处理，非链路问题）。**待办**：①空打暂停的现场处理与测试件清理（U 盘 qianli-test-cube.gcode.3mf）；②工况设计重整（3D 标注 vs 表单划分，独立批次）；③P1 上传通道用新代码复验。
- **v56 现场热修（命令层终审 + 原生界面批）**：①**H2 灯控格式全矩阵实锤**（led_node=chamber_light2/work_light + **字符串 seq** + led_on_time/led_off_time/loop_times/interval_time；旧格式恒 json wrong format）——节点-响应对照物理验证；②统一 _sendChecked（result fail 大小写判定）终结 echo 伪装成功，全部命令自组帧走 request；③**观察台向拓荒原生靠拢**：去页签改 Bambu Studio 式单页分区（温度±10 步进/AMS 色块余量条/控制/移动/维护/gcode）+ **机器助手报错区**（HMS+print_error+fail_reason 上界面，已知码映射表）；④证书信任入 Windows 根存储 + 干净 Edge 实测（secure+webcodecs+画面 1680×1080+错误区三条）；50348044=停止测试件后错误码待归档。**待办**：工况界限重整+特征派生层（下一批首项）。

## v57 · 2026-10-16 · 锚点=顶层归档待补（本批 SFTP 直传） · fix
**真单卡滞修复批（曼波报「怎么还是排队中，逻辑有问题」+ H2D 左右喷嘴口径）**
- **「排队中」卡滞根因（真单 R20261016-002 实况复盘）**：①`manager.resolveJobEvent` 只认 `PRINTING→IDLE` 发 idle——R-001 打印被取消后 H2D 驻留 FAILED，屏幕消除才回 IDLE，这条恢复路径不触发匹配，等待队列静默卡死；改为**任何非空闲态→IDLE 都发 idle**（匹配侧有队列/空闲/槽位多重门控，幂等无害）。②dispatcher 新增**队列兜底扫描**：队列非空时每 60s 补一轮 trigger，覆盖一切事件缺失（重连首报文/丢包/恢复无事件）。③队伍持久化+启动重匹配原有机制无碍——纯事件停摆所致，两处修完事件与兜底双保险。
- **开打帧板型修正（曼波真单 3mf 解剖实锤）**：硬编码 `bed_type=textured_plate` 与其切片产物 `curr_bed_type=High Temp Plate` 错配——板型错配触发 H2 板检测警告/暂停（0500-8051，v55 已实锤），无人值守时必停。slicerExtract 增提 `bedType`（curr_bed_type）与 `filaments`（slice_info.config 用料清单：类型/颜色/用量），**分发时刻现读文件元数据**（老单同样生效），bed_type 随切片映射：High Temp/Smooth PEI→`hot_plate`、Textured PEI→`textured_plate`（token 经 OrcaSlicer.dll 二进制实锤）——提交快照同步入档。
- **用料映射自动化**：新 `dispatcher.buildAmsMapping`——审批指定槽位优先（首条用料映射、多色件其余自动补齐），未指定则按文件用料清单逐条匹配（材料精确/家族 + 颜色 redmean 最近，避开 materialExclude 排除项）；无清单回落旧默认；**外挂料盘编码 ams_id=254/255**（虚拟料位，Bambuddy 同口径）。真单冒烟：PLA 青绿 → 自动命中 AMS 灰 PLA 槽。
- **H2D 左右喷嘴语义（曼波口径 + 官方打印区实锤）**：**extruder 0=左喷嘴**（打印区 0-325、限高 320，外挂料盘侧）、**extruder 1=右喷嘴**（区 25-350、限高 325，AMS 侧，master_extruder_id=2）——client nozzles 增 `side`；观察台喷头卡/预约页喷嘴行「左喷嘴（外挂料盘）/右喷嘴（AMS）」；审批对话框喷嘴下拉同口径；approve 槽位改**按槽位名服务端解析**（amsId/trayId 以实时料位清单为准，防两侧口径漂移）；getAmsTrays 增 `amsId/trayId` + H2D `print.vir_slot` 解析（外挂料盘·左/右含颜色/材料）；切槽外挂参数 254/255。
- **R-001 失败码解码**：`fail_reason 50348044` = 0x0300400C = **HMS 0300-400C「打印已取消」**（非硬件故障；屏幕手停/外部打断/被新任务取消均落此码——v56 测试件停止亦此码留档）。叠加板型错配暂停的现实概率，R-001 现场停止高度疑似「屏幕看到板型提示后手停」——板型修正是本批对症项。
- **测试**：npm test 18 套全绿（新增 resolveJobEvent 恢复路径 4 断言 + buildAmsMapping 三径断言 + 真单 3mf 冒烟）。PRINTER-LAN-API 增 §1.6（双喷嘴/外部料位/开打帧/fail_reason 事实表）+ §4.4/§4.5 口径同步 + 修复 §1.5 末尾历史拼接事故。
- **v57 热修（报错识别，同批续修）**：曼波反馈「机子明明没报错还显示」——实况：H2 固件在打印被取消/失败后**把 `gcode_state=FAILED` + `task_id`/`fail_reason` 挂住**（屏幕首页无报错也照样回传，两端服务数据均为新鲜报文、非缓存旧值）。三件套：①显示口径重做——FAILED 且机器静止（无 activeTask/进度=0）=「任务残留」琥珀信息条（含码翻译：50348044=打印已取消），仅活动打印/有在打痕迹的故障保留红色活跃告警；②新增 `clean_print_error` 清残留（BambuStudio 同款命令，字段 subtask_id/print_error 经 OrcaSlicer.dll 字符串实锤；0 值/真实码/仅 subtask_id 三形态自动回退 + stop 兜底）→ `POST /api/printers/:id/clear-error`（admin，动机械同款状态门：打印中/暂停/准备中拒绝）+ 观察台「🧹 清除任务残留」按钮（admin+确认）；③残留与队列卡死的关联坐实：残留不清，FAILED 不在分发白名单，这台机器永远选不中——按钮即清障口（清后机器回空闲，队列靠 60s 兜底扫描自动续打）。
- **v57 热修2（清残留实测与状态验证链）**：实机实测——`clean_print_error` 四候选（真实失败码 50348044 / 0 值 / 仅 subtask_id / stop）H2D **全部回执「受理」但 gcode_state 69 秒内不离开 FAILED**（Bambuddy#2598 同源教训：success 只代表指令送达≠状态变化；单发无法区分「已生效」与「静默 no-op」）；断单向 MQTT 会话（排「半坏会话」假设）亦无效。**结论：H2 固件此残留为指令免疫，解除路径 = 屏幕处理或重启电源**（本批已把结论前置到 UI：残留条与按钮提示均含「清除无效可在屏幕处理或重启电源」）。落地：①client.cleanPrintError 改为**状态验证链**（候选逐发+每发轮询 gcodeState 离开 FAILED ≤12s + 20s 慢转换兜底，按机器实际状态返回 `cleared`）；②端点加请求日志 + 未清除时 `note` 诚实提示；③按钮按实际结果报告（不再把「指令送达」当成功）；④前端修复配合：用户实测点击未产生请求（两端日志均无记录），端点已加请求日志待下一次点击定位（本机/生产服务均已重启到新代码）。
- **v57 热修3（方案B·残留放行派单，曼波令 2026-10-16）**：曼波确认打印机屏幕真无任何提示、残留纯属固件静默挂态后定案——**分发器放行「静止残留」**（新 `canDispatchResidueFailed` 纯函数：故障态 + gcodeState=FAILED + 无在册任务 + 进度=0 + 报文新鲜由调用方把守）：新任务开打时固件以新状态顶掉残留（Bambu Studio 同口径）；**有在打痕迹的真故障（activeTask/进度>0）仍不放行**。改点：`manager.getAvailablePrinters` 与 `dispatcher.matchPrinter` 双保险同口径（含审批指定打印机路径）；观察台残留条文案同步（派单已放行，清除按钮降级为可选，无效时重启电源）。测试 +2 组断言（dispatcher 匹配三径 + 纯函数五径）。
- **v57 热修4（人工取消不重发 + RUNNING 态入表，曼波令 2026-10-16）**：R003 真单现场——机器上手动取消打印（fail_reason=50348044 取消码）后，系统误走 failTask「失败重排」，配合方案B 的残留放行变成**每 60~90 秒自动重发一次**的循环（20:58/21:00 连发两次），与人的操作对抗。四改：①**机器端人工取消 → 不重发**（新 `humanTerminateTask`：fail_reason 命中 `HUMAN_CANCEL_FAIL_CODES`(0300-400C) 时本地单置「已取消」+ 终止卡 + 提示「复刻」重开；不耗重试次数、不进 givenUp；failed 事件与幽灵收尾两路同判；本系统自己发的 stop 不受影响——dequeue 先释放映射）；②**H2 `gcode_state=RUNNING` 未收录被兜底成「空闲」**——正在打印的机器被误标空闲、误入可派单池（P0 隐患，本批一并实证：R003 第三发时实测 RUNNING）；GCODE_STATE_MAP 增 `RUNNING: 打印中`，resolveJobEvent 的 start 判定并入 RUNNING；③方案 B 顺带实证：**残留被新任务成功顶掉**（R003 第三发后 FAILED→PREPARE/RUNNING，fail_reason 清零）——B 的机制验证通过；④**无限循环的真正机制**：9-27 起的「分发成功即清零重试计数」让「开打→90 秒失败→重排」循环永远停在计数 1、够不到上限 3（R003 实测 9 分钟连发 4 次）；改为**成功分发不清零**——清零只留「人工恢复（manualDispatch）」与「完整件完成（completeTask 续件段）」两个干净起点，快速失败循环封顶 3 次即 givenUp 转人工。测试 +2 组（RUNNING 变迁四径 + 取消码识别五径）。R003 现场已用「取消」终结（队列清空、机器停止）。
- **v57 热修5（控制台停止如实回报，曼波令 2026-10-16）**：曼波反馈「远端控制台停止没用」——排查：stop 帧本身合规范（社区同款 `{"print":{command:"stop"}}`），实际体验多半是热修4 循环的另一面（控制台/屏幕停止 → 400C 被误判失败重排 → 系统又发一次，看起来就是「停止无效」）；且旧端点无论成败一律回「指令已下发」，机器是否真停是黑盒（实测：残留态下 stop 回执 success 但机器零动作）。改：①stop 端点加**状态验证**（下发后 ≤10s 轮询离开打印/暂停/准备态，返回 stopped/state/note；非打印态快速返回「无需停止」）；②控制台停止按钮按状态显示（打印中/暂停/准备中才出现）+ 结果如实 toast；③预约页 printerCtl 停止同口；④终止卡/单据文案覆盖「打印机屏幕或控制台」两种取消来源。遗留：pause/resume 仍为回执级（未加状态验证）；2025+ 固件控制命令签名的社区报告（LINUX DO）待观察——本项目实测 project_file/ledctrl 无需签名可用，stop 若在真实打印中仍 no-op 则按该线索深挖。
- **v57 热修6（审批入库样本·补齐「审批做两件事」之①，曼波令 2026-10-16）**：曼波问「审批栏怎么没见样本录入选项」——v56 退役学习链路时漏掉了最初设计的第一件事（审批决定该单要不要进样本库，第二件=选打印机已在前批落地）。补齐全链：①审批对话框增「📚 入库为训练样本」勾选（提示：打印完成后自动回填成功/失败；无工况勾选/3D 标注的单会被拒入库）；②approve 端点/服务接 `sampleEntry`——勾选即落档决策 + **setImmediate 异步建样本**（文件读+几何体检为秒级 CPU，绝不进入队关键路径，无 await 竞态约束保持）；③新 `reservation.createSampleFromReservation`：与手工录入三方合成同构——几何特征（体检快照优先，3mf 现算）× 人工标注（selection+spatial）× 本单实际参数（3mf=内嵌切片提取；需求链路=引擎定档参数小 JSON 归档，训练消费口径同 extraction）；④trainingStore：样本增 `sourceRecordId` 源单引用 + `setOutcomeBySource` 回填通道 + 3mf 模型/切片同产物归档去重（模型即切片，省每样本一份文件体积）；⑤dispatcher 完成/失败钩子按源单回填真实 outcome（学习奖励通道：成功/失败；多件单全部件完成才判成功，重试成功会覆盖失败）；⑥失败软着陆：文件缺失/勾选为空等 → `sampleError` 落档（不阻塞审批，单据 review 附言含「📚 已勾选入库训练样本」）。测试 222 项全绿（新增：3mf 样本生成+去重+回填；审批管线软着陆）。
- **v57 热修7（工况词汇表 v5 扩容 + 入库原则收紧 + 退役专家导入，曼波令 2026-10-16）**：①**taxonomy v5**（曼波细化令 + 系统补全）：**孔补偿按轴向拆分**——`hole_comp_z`（竖直孔，直径走 xyHoleComp）/`hole_comp_xy`（水平孔，孔顶悬垂），几何体检按孔口拟圆法向自动判别、标注联动默认 Z 向；环境工况 +暴晒/低温/粉尘/防水/食品接触；新增**使用场景**组（测试迭代/基础建设/机器人项目/承力结构/夹具工装/电子外壳/外观展示/教学演示/备件替换 九项）；新增**工艺特征**组（薄壁/大跨桥接/细长高件/精细细节——体检检不到的人工确认区）；耐久 +失效后果（仅外观/影响功能/关键安全）+反复拆装；精度 +关键尺寸公差/后续加工预留；外观 +透光件；热学 +阻燃。**预约页与录入台同源渲染同一词汇表，自动同构**。②**切片直通单同样收集工况勾选+3D 标注**（曼波原则：切片参数由工况×几何共同决定，纯 3mf 无标注的样本无训练意义）——服务端接收落档、前端放开勾选区（选填，不作定档、冲突免检）；③审批入库勾选加**底料门槛**：无工况勾选的单不渲染勾选、给出明确原因；④**退役「导入专家手工切片 3mf」按钮**（曼波定：不存在"专家参数"前置条件——一件一工况；该控件与上方样本录入重复），train.html 移除控件+importExpert3mf 实现，口径统一「本单切片参数」（服务端 /api/print/slicer-extract 保留）；⑤生产两条已采纳规则条件 `through_holes`→`hole_comp_xy` 迁移（保住既有生效）。测试 222 项全绿（taxonomy/体检建议/参数拟合/样本库断言全部对齐 v5）。
- **v57 热修8（工况词汇表 v6 删减，曼波令 2026-10-16）**：移除四项——「低温环境（≤0°C）」（环境组）、「高温（80–120°C）/超高温（>120°C）」两档（≥80°C 需求改由 tooltip 引导走人工评审）、「抗冲击」「耐磨」（耐久组；载荷性质里的「冲击」保留）。联动：冲突规则 temp-vs-pla 收窄 `['t80','t120','t120p']`→`['t80']`；种子规则同步（temp-exclude-pla 收窄 ['t80']、temp-exclude-petg 与 wear-pa 随档位退场）——生产/本机两侧规则库均已在线迁移（temp-exclude-pla upsert + 两条 remove，零残留旧档位引用）。测试 222 项全绿（分类断言/参数拟合/样本库用例全部对齐 v6）。
- **v57 热修9（喷嘴温度打包值解码，2026-10-16）**：曼波截图 2752554°/14418139° 天文数字——H2 新固件**打印中**把 `extruder.info[].temp` 换成 `(target<<16)|current` 打包值（实测 14418139→14418140：低 16 位=实时当前随温度递增、高 16 位=打印目标恒定；空闲态普通数值）。`decodeNozzleTemp` 阈值判别（>1000 按打包解码）兼容两形态；副喷头目标温度顺带从打包值回填（打印中才有）。测试 +1 组（实测采样点断言），223 项全绿。
- **v57 热修10（喷嘴左右实证修正 + 活动喷头判定 + 面板去重，曼波反馈 2026-10-16）**：①**左右映射翻转**——运行中打印的热喷头 = extruder id1 且其料位指向外挂（snow=254），与曼波「左喷嘴是外挂料盘」双重印证：**id1 = 左喷嘴（外挂料盘）、id0 = 右喷嘴（AMS）**；旧「Orca 机档数组顺序」推导作废（官方打印区/限高数据只描述几何，下标↔固件 id 对应判错）——观察台/预约页/审批对话框/审计文案全部随 `side` 字段自动翻转；②**「◀当前」误标修正**：tar_id 打印中指向冷喷头不可靠——改按顶层 `print.nozzle_temper`（恒跟随实际打印喷头）与各喷头实温最近者判活动，退回 tar_id 兜底；③**数据面板去重**（曼波：ams 和温度出现了两次）：cardHtml 顶部摘要条仅对无控制面板的角色/机型（非 reviewer、闪铸档）展示，reviewer+ 拓竹机的「🌡 温度 / 📦 AMS 耗材」控制面板即唯一来源；腔室温度并入温度面板标题、AMS 湿度归 AMS 面板头。测试 223 项全绿。
- **v57 热修11-13（X1C / 闪铸A5P 双机接入 + 闪铸真机链路三连修，曼波令 2026-10-16）**：两台新机入系统——**X1C**（192.168.2.189，序列号经 MQTT `device/+/report` 通配订阅实证 `00M09D541710031`；访问码 6bf2ce5d）+ **闪铸 A5P**（Adventurer 5M Pro，192.168.2.223；序列号经 8899 文本口 `~M115` 实证 `SNMOMF9302026`、8898 checkCode 认证通过）写入 .env 部署。伴随三连修（真机首秀暴露的 v53 遗留）：①**manager.handleStateChange 契约缺口**——flashforge 客户端未实现 `getDeviceInfo` 且 manager 无守卫：每次状态事件抛 TypeError 被监听层吞掉（客户端已连接、报文在流，管理面状态永远空白）；manager 加存在性守卫 + flashforge 补同形状 getDeviceInfo；②**闪铸桩测试纳入 npm test 链**（v53 漏挂）并补 getDeviceInfo 契约断言；③**闪铸 /detail 信封解包**——真机返回 `{code:0,detail:{...}}` 此前直存信封致温度/进度/进料口全空、状态兜底 IDLE（v53 桩夹具误用内层形状掩盖了 bug）；pollOnce 解包（兼容裸内层固件）+ 桩夹具改真机信封形状 + 温度浮点取整显示。**三机全活实证**：H2D 打印中/RUNNING（右42°·左●221°、进度 80% 全程未触）、X1C 已完成/FINISH（32°/28°）、闪铸A5P 空闲/IDLE（30°/27°、左右进料口入列）。
- **v57 热修14（3D 工坊「放置平面」·曼波令 2026-10-16）**：同切片软件 Place on Face——①`annotator.js` 核心：按钮进入模式 → 悬停高亮面（polygonOffset 防共面 z-fighting）→ 点面即四元数旋转把该面法线转到 -Z（盘面朝下）并整模落到 z=0；**标注坐标全量随动**（pos/c/a/b/n/dir/normal 变换；region/faces 面序号旋转不变）；变换栈支持逆序精确复位；Esc 取消、选标注工具自动退出（互斥防误转）；②**双页同构**：预约页 + 录入台同一组件同按钮（⬇ 放置平面 / ↺ 复位放置），复位按钮按有无放置显隐；③**随档**：预约单与训练样本均新增 `placement`（累计四元数）——标注坐标在放置后朝向帧里，此值即朝向帧↔原始文件坐标换算桥，供未来切片烘焙（slice-with-engine 尚未接线，先存档）；④顺带修复：客户端此前对切片直通单仍把 selection/spatial 置空提交（v5 原则服务端已放行、客户端漏改）——3mf 单的工况勾选与 3D 标注现在真正随单入库。四元数数学四情形冒烟 + 223 项测试全绿。

- **v57 热修15（放置平面按钮可见性，曼波反馈 2026-10-16）**：按钮此前误置在默认隐藏的 `#loadTypeRow`（载荷标注工具行，未选该工具不显示）内，改为工具行下方常显区；两页 `annotator.js` 引用统一 `?v=24` 修缓存（此前录入台带 v23/预约页裸引，新代码可能吃不到——同构缺口）。
- **v57 热修16（直通单机型全链·「选 A5P 却被分到 X1C」真机反馈，曼波令 2026-10-16）**：根因——拿闪铸机子切的 Orca 工程 `.gcode.3mf` 被扩展名判成拓竹品牌 → A5P 被品牌闸门排除 → 匹配 fallthrough 静默改派 X1C（曼波秒撤两次）。四层修复：①**指定即权威（钉死）**：指定机不在候选（品牌不符/忙/失联）→ 滞留等人工，绝不改派他机；②**内嵌机型优先**：品牌判定以切片文件自带 `printer_model`（project_settings 优先、slice_info.printer_model_id 兜底）为准，扩展名仅兜底——提交/审批/分发三层统一 `brandForFileWithMeta`；③**闪铸直通 3mf 全链**：分发时提取内嵌 `Metadata/plate_1.gcode` 按 `.gcode` 上传（闪铸固件只吃裸 gcode，zip 直传必废；真机实证：内嵌 gcode 尾部 CONFIG_BLOCK `printer_model = Flashforge Adventurer 5M Pro`）；④**审批界面定好机型**：显示「📦 文件内嵌机型：…」+ 同品牌唯一机**预选锁定** + 品牌不符机型不列出（附说明）。顺带：培训样本测试 PID 复用污染修复（开工清档——Windows PID 回收致跨运行样本叠入，曾现重复样本号假失败）。测试 225 项全绿。
- **v57 热修17（通知结构重整，曼波令 2026-10-16）**：①webhook 换群（本批当时将 BOT_WEBHOOK_URL 整体指向新群——后经曼波澄清于热修18 更正为分流）；②**审批结果与排队通知合并为一张卡**（新 `buildApprovedQueuedCard`：审批通过·已入队 + 队列位次 + 任务/材料/分发指定/审批意见；approve 路径 `enqueue(task, { silent: true })` 改由合并卡统一播报；驳回维持单独结果卡）；③**打印开始不再播报**（`buildJobStartCard` 整体移除；合并卡「匹配成功即开始打印」已交代后文；广场动态仍记账；完成/失败/缺料/人工介入卡保留）。
- **v57 热修18（通知分流更正，曼波澄清 2026-10-16）**：正确口径=「**有人预约需要审批**」提醒投**话题群专用钩子**（新配置 `APPROVAL_WEBHOOK_URL`，未配置回落默认群）、**其余播报全部留在机械组**（BOT_WEBHOOK_URL 恢复原址 `86aaf3f6…`）。插曲：热修17 覆盖 BOT_WEBHOOK_URL 时未留备份、push 又同步覆盖生产 .env——原址最终从 **ZCode 会话数据库**（db.sqlite 内早前会话记录的 .env 原文）找回；机械组钩子与工单机器人共用（其 .env 亦存一份）。`sendMessage(card, targetUrl)` 支持目标覆盖；`notifyReviewers` 改投审批钩子。
- **v57 热修20（3mf 几何特征估计链，曼波令+截图为证 2026-10-16）**：曼波指出「3mf 直通样本特征未提取，缺的是几何特征估计」——核查实锤：**切片导出件 .gcode.3mf 不含网格**（3dmodel.model 为 928B 空壳 `<resources></resources>`，切片器导出即剥离），网格级提取不可能，只能估计。落地：①新 `modelFeatures.estimateFromSliced3mf`：从 gcode/切片元数据估计几何特征（G1 移动坐标扫描包围盒 + 头注释 max_z_height + 层数 + 切片重量÷密度体积），孔/悬垂/曲面等网格级特征置 null 并注明；②`featuresFromSliced3mf` 统一入口（含网格→网格分析 `auto`；无网格→gcode 估计 `gcode-estimate`），顺带补 `parse3mfModel` 的 `3D/3dmodel.model` 标准布局解析（完整工程 3mf 用）；③样本落 `featureSource`（auto / gcode-estimate）+ **低权重 confidence=40**（曼波令：自动几何特征赋额外低权重）；④新增修复端点 `POST /api/training/samples/:id/refit-features` 并按归档模型修复存量两样本（T-001/002：173.3×160×59.6mm/297 层/14.39cm³，工况勾选原样在）。真单文件实弹验证 + 225 项测试全绿。
- **v57 热修21（画面显式连接，曼波截图反馈 2026-10-16）**：曼波「没有连接画面的按钮，我进这个页面是这个机子会莫名其妙无操作自己播放」（闪铸A5P 卡「画面不可用」）——旧行为=进页面即自动拉 MJPEG 且断开后 5s 重连，无人操作也在后台反复连接。改为**显式连接**：①MJPEG 分支同拓竹口径——占位提示 + 「▶ 连接画面 / ⏹ 断开画面」按钮（`toggleMjpegStream`），`mjpegWatch` Set 记录在流机；不点不连、点了才拉；②`loadFleet` 增重绘守卫（有在看的流且非 force 时跳过整绘，防状态轮询把 `<img>` 顶掉重启连接）；③失败落 `mjpegFail` 展示原因。A5P 实测：8080 TCP 通但 HTTP 零响应（打印机侧摄像头未出流）——需现场查打印机屏幕「设置→摄像头」开关/重启电源后点按钮复验，代码侧链路已就绪。
- **v57 热修22（多耗材 3mf 全链·「文件里有几个耗材审批界面就有几个栏位」，曼波令 2026-10-16）**：审批对话框用料指定从**单槽位**升级为**逐条耗材栏位**（预约与录入同构口径）。①**UI**：openApproveDialog 读 `embeddedParams.filaments`，每种用料渲染一行（「用料 i：类型 + 色块」→ 槽位下拉，含余量/颜色明细），**逐条可留自动**（留自动=分发时按该条类型/颜色匹配）；无内嵌用料的文件保持单栏旧路径（tray）；`renderApTrays` 同步填充全部槽位下拉（`.apTraySel` 逐条 + 旧单栏），apGo 收集 `dispatch.trays=[{slot}|null,…]`；多耗材时对话框顶部提示「🧵 文件含 N 种用料」；②**服务端**：approve 接收 `dispatch.trays`，与文件用料**逐条对齐**按槽位名服务端解析实时料位 id（null=留自动，坏槽位名 400 打回并列出可选）；`task.prefTrays` 随任务入队列（持久化重启不丢）；状态注记/审批合并卡给出「用料 1→自动 2→外挂料盘·左」摘要；③**分发**：`buildAmsMapping` 增 prefTrays 分支——指定条目用指定（指定即权威）、留空条目按该条用料 autoMapEntry；`matchPrinter` 槽位复验对每条非空指定逐条检查（分发时刻换料/抽走 → 滞留等人工，不静默换槽）；开打帧 `ams_mapping2` 逐条下发；④**录入台**：🧈 切片参数面板显示用料清单（N 种 + 类型 + 色号，同源 `/api/training/analyze-slice` 返回）——预约侧栏位与录入侧清单同源同构；⑤测试：buildAmsMapping 增逐条/全空两径断言 + approve 多耗材解析/坏槽位打回端到端用例，**226 项全绿**；双端部署（小电脑 + 台式机本机实例）完毕。真机验证待有 2+ 耗材的真单走一遍（R-007 已在闪铸新链路真机打完 FINISH——内嵌 gcode 直通首单结项）。
- **v57 热修23（双新机观察台按钮修复批·「按钮交互没效果」，曼波反馈 2026-10-16）**：X1C 与闪铸A5P 的观察台按钮点击无效果——逐个实证三个根因，全部真机验证：①**X1C 灯控节点名错**（生产错误日志实锤 `did not find the valid led: chamber_light2`）：旧代码把 `/H2|X1/` 一视同仁发 `chamber_light2`（H2D 专用副腔灯节点），而 **X1C 只有 `chamber_light`/`work_light`**（lights_report 实证）——修：`lightControl` 按机型分型（H2→chamber_light2、其余新世代→chamber_light；工作灯同名）；**真机物理验证**：X1C 腔灯 开→关→开 全链 lights_report 如实翻转；②**闪铸 /control 指令信封错**（最大的一个）：旧实现发 `{"<命令名>":{...}}`（如 `{"jobCtl_cmd":{"action":"pause"}}`），而协议要求 **`{"cmd":"<命令名>","args":{...}}`**——错误形态被固件当未知命令名**静默忽略且仍回 `{"code":0,"message":"Success"}`**（文档原话+真机实证：灯控回 Success 灯零动作；暂停/恢复/停止三键同病）——修：新 `sendCommand(cmd,args)` 信封统一组帧（pause/resume/stop/light/清屏/摄像头流六路全走它）；认证失败可区分（错 checkCode 回 code 1）；③**闪铸摄像头需显式开流**：5M Pro 摄像头**先 `streamCtrl_cmd open` 才出流**——开流前 8080 TCP 通但 HTTP 零响应（热修21 遗留的「画面不可用」根因解除）；**真机验证**：开流后 MJPEG 正常出帧（抓帧成 JPEG 可见打印舱画面），代理层已接线（进端点自动开流、最后观看者断开自动关流、观看计数防抖）；④**闪铸清屏弹窗**：打印完成/取消后屏幕弹窗会挡后续控制（文档明示）——`stateCtrl_cmd setClearPlatform` 等价屏幕上点掉弹窗；`/clear-error` 端点闪铸分支改走它（响应带 `screen:true` 如实标注「无状态验证」），观察台闪铸卡在「已完成/故障」态显示「🧹 清屏弹窗」按钮（admin）；⑤**灯控边界如实记录**：A5P 固件 5.1.9 当前「已完成待清屏」状态下 `lightControl_cmd` 被受理但零动作（lightStatus 恒 open + 摄像头帧亮度数值比对无变化，多形态 swept 全无效；`/product lightCtrlState=1`）；文档明示弹窗挡控制——**待现场清屏后复验**，若仍无效按固件差异处理（PRINTER-LAN-API §2.2 已记事实边界）；⑥测试：闪铸桩测改 cmd/args 形态断言 + 新增清屏/摄像头流用例，printer-control 新增灯控节点分型用例（H2D/X1C 两机四断言），**227 项全绿**；双端部署完毕。附带教训：诊断脚本误 `require` manager 触发全机自动连接（H2D 打印中，仅 pushall 只读无影响、打印全程无扰，88% 实测在跑）——规矩不变：诊断只直用 client 类，禁用 manager/dispatcher require。
- **v57 热修24（回执丢失自愈·「给 X1C 发了任务选 AMS PETG 也正常打了，为什么机器人在报错」，曼波反馈+截图为证 2026-10-16）**：实况复盘——曼波审批 R20261016-008（指定 X1C + 用料 1→AMS 0 PETG）后，**机器正常开打（X1C 8% 实测在打），但系统侧一路报错**：①分发时 `project_file` 命令**回执超时**（bambu-link 按 `print.sequence_id` 匹配回执，10s 未匹配即抛 `Command timeout for sequence 10194`——X1C 的回执形态与匹配键对不上；H2D 数字 seq 可匹配、X1C 疑似字符串回显，同一固件族两机行为不同）→ ②误判分发失败**回滚「排队中」**（单据显示「分发失败回滚」、机器却在打）→ ③队列 60s 兜底扫描每轮报「指定打印机「X1C」当前不可用——滞留等待人工」刷屏错误日志 → ④**潜在二次开打**：机器打完空闲后队列重试会再传再打同一文件（dispatchRetries=1，最坏 3 次）。三层修复：①**manager 回执丢失自愈**：`startProjectOnPrinter` 捕获 `Command timeout` 后**状态验证**——20s 内轮询机器进入 准备/打印态（PREPARE/RUNNING/PRINTING/RESUME/SLICING 或进度>0）即按分发成功返回 `{ackLost:true}`（否则原样抛错走既有回滚链，真失败不受影响）；②**dispatcher `reconcileLostAck`**：队列任务 × 打印机实况对账——某机**正在打印的 subtask_name 与本任务文件同名**即补记「打印中」移出队列（自愈已回滚的滞留单，防二次开打；闪铸侧 getPrintStatus 补 `subtaskName`（printFileName）同口径支持）；在 `match()` 入口每轮先跑；③**滞留日志节流**：同一任务「指定机不可用」警告 60s/轮 → 10 分钟记一次。**生产实证**：部署后下一轮扫描即自愈——`R20261016-008 回执丢失自愈：X1C 正在打印同一文件「7单元U段八木_第二版(2)_PETG_1h17m.gcode.3mf」——按已分发补记（打印中，移出队列）`，单据轨迹收尾为「打印中｜回执丢失补记：已在 X1C 打印」，队列清空、错误刷屏停止；该单完成后正常走完成播报+训练样本回填。测试 +2（回执自愈超时两径：机器在打=成功/机器空闲=原样抛错；reconcileLostAck 同名自愈+异名不误判），ops-test 增 `PRINTER_HOSTS` 空置隔离（此前该套件会真连生产三机——manager 单例 require 即 init），**229 项全绿**；双端部署完毕。

### v57 热修36 · 2026-10-19 · 随本提交落地 · feat+fix

**审批前自动切片预览 + 全量审查修复批（曼波令「全量审查和审查功能链路，迭代」）**

- **审批台 STEP 自动切片预览（回答「step 上传是自动切好给我审批吗」）**：此前切片只在分发时刻发生（审批通过→匹配到机→ensureSliced），审批人看到的是裸模型。新增 `POST /api/reservations/:id/slice-preview` + `GET .../slice-preview/layer?i=`：在审批预览弹窗里按「目标机 × 审批份数 × 审批快照参数」现场切片（仅预览不下发），返回盘内 object 数、回读拟合、切片器缩略图与**真实 gcode 逐层截面**（Z 层滑块）；缓存 30 分钟 / 4 单上限，与已有已切片单的层截面查看共用渲染器。approve.html 打开未切片单的预览即自动触发，审批人先看「这就是通过后将实际打印的切片（N 件/盘一次成型）」。
- **审查修复（安全/一致性）**：①`parseCookies` 畸形百分号编码不再抛（普通请求 500、WS upgrade 更会炸进程）＋upgrade 回调整体兜底；②`/api/chat/command` 加「本机回环」默认门（跨机须 X-API-Token，hub localhost 零改动）；③份数服务端钳制 1..99 整数；④预约提交两处早期 400 补删上传文件；⑤训练样本 outcome 回填提权 reviewer+（学习信号不被随手改）；⑥改密摘除其余会话、最后一个 admin 不可降权；⑦status.html 内联 onClick 字符串参数改 JSON+HTML 双转义（文件名的引号不再逃出 JS 串）；⑧规则库/账号库损坏隔离补齐；⑨训练样本 id 改「当日最大号+1」（删除后不再重号）；⑩3mf/gcode 解压炸弹护栏（adm-zip 先看 header.size，gcode/PNG/config 分级上限）＋层截面总段数预算抽稀。
- **审查修复（分发正确性）**：①自动切片改**审批快照参数优先**，缓存签名含机型/材料/勾选/参数（规则库演进不改已审批口径、重试不串档）；②份数清零挪到「开打成功之后」——上传/下发失败重试不再把 4 份单静默缩成 1 份；③产物 object 数≠请求份数即报错（排布失败不静默少打）；④自动匹配与 dispatch 双重排除「printing 在册」打印机；⑤回执丢失自愈不顶替已有在册任务的机器、跳过已取消任务；⑥老世代 P1/A1 project_file 补 `ams_mapping`（多料件不乱取槽）。
- **P0 实锤修复（部署后回捞生产错误日志发现）**：`_patchCommandTopic` 的日志插值引用未定义的 `model`，ReferenceError 被 try 吞掉——自能力矩阵重构起 H2D/X1C 的命令 topic 从未真正切到 `device/{SN}/request`（灯控/温度/开打命令发到 report 会被新固件静默忽略，只回显不执行）。改为 `this.config.model`，并加回归单测（X1/H2→request、P1/A1→report）。
- **测试**：25 套全绿（新增 auth 2 项、份数护栏 1 项、compactLayers 1 项、命令 topic 回归 1 项；实跑 P1S 4 份黄金件 4 object / 回读 94.3% pass）。部署：`npm run push`（纯 SFTP）。

### v57 热修37 · 2026-10-19 · 随本提交落地 · fix

**P1S 开打 9 秒「打印异常」假失败修复（FINISH→IDLE 终态清除被误判幽灵中断）**

- **实况（曼波截图 R20261019-003 滑台_PETG_1h7m.gcode.3mf）**：审批直发 P1S 后 9 秒收到「打印失败：打印机回空闲且无完成事件」异常卡并回滚排队，但机器实际正常在打（8%、剩余 61 分钟）；33 秒后回执丢失自愈又补记回「打印中」。日志序列实锤：`project_file 下发 → P1S 任务变迁 FINISH→IDLE (idle) → 9s 后失败收尾 → 28s 后 PREPARE→RUNNING (start)`——即新任务刚下发时，**上一单的 FINISH 终态先清回 IDLE**，被 `resolveJobEvent` 的通用「非空闲→IDLE = idle」视为打印中断。
- **修复**：dispatcher 的 idle 分支读取事件里的 `prevState`——只有**从打印态（RUNNING/PRINTING/PREPARE/PAUSE 等）回空闲**才按幽灵失败收尾；`FINISH/FAILED → IDLE` 是上一单终态清除（新任务还在装载窗口），只记日志并继续观察；空 prevState（重启首报文）维持原幽灵判定。真实中断（打印中直回空闲）与首报文幽灵收尾行为不变。
- **测试**：dispatcher-manual-race 新增 6b 两断言（FINISH→IDLE 后任务仍在 printing、不写回排队中）；25 套测试全绿。部署后需真实单再验一次卡面不再误报。

### v57 热修38 · 2026-10-19 · 随本提交落地 · fix

**自动切片 3mf 上传 P1S 超时修复（2.37MB / 29.6s > 15s 控制通道超时）**

- **实况（曼波 STEP 单 R20261019-004 相机支座.step）**：切片成功（1 object、回读 94.3% pass），但三次分发均报 `FTPS(990) 上传失败（Timeout (control socket)）`。切片产物 2.37MB，从部署机用 120s 超时实测上传耗时 **29.6s**；原 `new FTPSClient(15000)` 的 15s 是**控制通道**空闲超时，传输期间固件不吭声就被误判——此前 R-003 的原始 3mf 仅 486KB，未暴露。
- **修复**：控制通道超时 15s → 120s（`FTPS_CONTROL_TIMEOUT_MS` 可配），外圈总超时 90s → 300s（`FTPS_UPLOAD_TIMEOUT_MS` 可配，兜住多份大盘）；FTPS 会话改为**用完即关**（P1/A1 嵌入式 FTP 对空闲控制连接不友好，复用会空等超时）；上传完成日志带 KB/耗时。桩测补控制通道超时 ≥120s 断言。
- **验证**：部署机真实上传 2.37MB 切片 29.6s 成功并删除；修复后重发 R-004 正常开打。

### v57 热修39 · 2026-10-19 · 随本提交落地 · fix

**切片回读 ironing 假差异修复（"no ironing" 未识别 → 94.3% 变 100%）**

- R20261019-004 切片产物实测 `project_settings.config` 的 `ironing_type = "no ironing"`（Orca 2.4 的关闭值），而提取枚举只认 `"none"`，导致默认关闭被误判为开启，回读拟合白扣一项（94.3% / 12-13）。补 `"no ironing" → false`，同一文件回读 **100%（13/13）**；learning-loop 补三项枚举断言（no ironing/none/top）。
- 该单切片实测：1 object、220 层、z 0.2–44mm、PLA、纹理 PEI 板、支撑 tree(auto)、0.2mm 层高——与审批快照参数一致。

### v57 热修40 · 2026-10-19 · 随本提交落地 · feat

**自动摆向真正落地（directionStrategy 从「只写参数」变「切片前转向」）——相机支座 STEP 实锤**

- **曼波反馈**：「这样打印仅有小部分接触打印盘并带来大量无意义支持，摆盘方向有问题」。几何核对：原 CAD 朝向底面接触仅 600mm²、支撑面积 3487mm²；切片产物支撑挤出占总量 **44.4%**（12763/28771）。
- **修复**：新增 `src/services/modelOrient.js`——24 轴向摆向搜索，按「底面接触 ≥ 最大接触 35%」过滤后优先选**支撑面积最小**的朝向（最大接触面未必最优：120×44 面接触 5290mm² 但支撑 1944mm²；反向大平面接触 3863mm²、支撑仅 100mm²）；`directionStrategy=keep` 保持原向，用户手动放置（placement 四元数）优先烘焙、不再自动改向；STL/STEP 都生效，切片缓存签名加 orient v2 使旧产物失效。
- **实测（同一 STEP 重切）**：新摆向 220 层 / 高 44mm / 回读 100%，支撑挤出 **929（5.5%）**、总挤出 17007（原 28771，-41%）、文件 363KB（原 2.32MB）；支撑面积 3487→100mm²、接触 600→3863mm²。
- **集成**：审批预览与分发日志带摆向说明（底面积/支撑面积/高度前后对比）；`model-orient-test` 5 断言（放倒、keep、放置优先、四元数、STL 往返）；全量 26 套测试全绿。
- **放置优先实锤**：R-004 存档带 Place on Face 四元数 `[0,0.707107,0,-0.707107]`——旧切片链未消费该字段，才按 CAD 原始朝向直切；生产预览现按放置烘焙（158 层 / 高 31.6mm / 回读 100%），支撑挤出 24.4%（原 44.4%）。无放置单的支撑优先自动摆向另验证：220 层 / 高 44mm / 支撑挤出 5.5%（929/17007）。

### v57 热修41 · 2026-10-19 · 随本提交落地 · feat

**几何特征 → 摆向进入学习回路（标签 / 策略拟合 / 执行三层落地）**

- **样本层**：新增 `orientationExtract`（3mf model_settings.matrix / 3dmodel build transform → 四元数）；训练样本新增 `orientation` 标签（`{quaternion, source}`）——预约 Place on Face 为人工强标签，专家 3mf 变换为弱标签；审批入库与标注工房都落库。旧纯切片 3mf（几何烘焙、无矩阵）如实无标签。
- **策略层**：新增 `orientationFitter`——对带标签样本生成 24 候选度量，用权重网格（接触/支撑/高度 + 最低接触比）学 top-1 摆向选择，按几何家族 LOFO 验证；样本 <6 或家族 <3 明确 insufficient，不编造策略；产出写 `orientationPolicyStore` 的 candidate，人工 adopt 后才生效。
- **执行层**：`modelOrient` 接受学习策略（归一化指标加权），autoSlice 用「审批快照显式策略 → 已采纳策略 → 冷启动启发式」；缓存签名带策略版本；用户手动放置仍最高优先。
- **接口**：`GET /api/training/orientation/audit`、`POST /api/training/orientation/fit`（candidate）、`POST /api/training/orientation/adopt`（admin）；CLI `scripts/fit-orientation.js`。
- **样本库现状（真实）**：10 条 / 8 家族，全部是已切片 3mf，`orientation`/`placement` 标签 **0 条**——本轮拟合返回 insufficient，摆向仍走冷启动；已补齐新样本的标签链路，后续 STEP/STL + Place on Face 单会自动积累。
- 测试新增 `orientation-learn-test` 5 断言（矩阵提取/体检/不足门/合成 9 样本 LOFO/策略执行），全量 **27 套全绿**。

### v57 热修42 · 2026-10-20 · 随本提交落地 · fix

**人工取消直接落「已取消」，不再闪排队中（R20261019-004 实况）**

- **实况**：曼波令停 P1S 后，系统停止指令没有 0300-400C fail_reason（R-004 的 failed 事件 failReason=0），dispatcher 走 failTask → 单据先回「排队中」，再靠手动取消才落「已取消」。
- **设计**：新增「人工停机意图」——停止端点在下发前 `markHumanStop`（同步写 task.humanStopRequested，随状态文件落盘），`failed/idle/finish` 事件看到标记直接 `humanTerminateTask`（本地单落已取消、不重排、不进 givenUp）；停止确认生效后 `finalizeHumanStop` **立即收尾**，不等后续事件；停止指令失败/机器未响应则清除标记，避免把后续真实失败误判为人工取消。
- **打印机屏幕/外部客户端取消**：继续认 fail_reason 0300-400C（50348044）；failed 事件新增 failReason 日志，后续实测到变体码可直接补码表。
- **卡片**：人工取消改用新 `buildJobCancelledCard`（灰色「⏹ 打印已取消」，不再写「请检查断料/堵头，处理后会重新排队」，取消不重排）。
- 测试：dispatcher-manual-race 新增 6c/6d（标记 failed 不收尾、finalize 立即取消），24 断言；全量 27 套全绿。

### v57 热修43 · 2026-10-20 · 随本提交落地 · fix

**打印预约播报静默期直接丢弃，不再早晨补发（曼波令）**

- **旧行为**：02:00–09:00 静默窗口内所有 webhook-card（预约审批提醒/审批结果/排队/完成/失败/缺料）落 `.quiet-backlog.json`，09:00 原样补发——半夜的排队/完成卡到白天已过时，制造噪音。
- **新策略**：`gatePayload` 对 `webhook-card` **直接丢弃**（日志记「静默窗口内丢弃（打印预约播报不补发）」），不写积压；`dm-text` 等非群播载荷仍保留积压语义，`gateTask` 不变；加载旧积压时自动清掉遗留的 webhook-card 条目（DM/任务保留）。`opts.drop` 供未来一次性通知显式复用。
- 测试新增 `quiet-hours-test` 4 断言（群播不落盘/DM 仍积压/旧积压清理/窗口前置），全量 28 套全绿。
- **部署状态**：当前开发机不在实验室网段（192.168.31.57 ping/SSH/API 均不可达），本版已提交、待网络恢复后 `npm run push` 上线。

### v57 热修44 · 2026-10-22 · 随本提交落地 · fix

**机端↔监测台双向同步及时化 + A5P 假 AMS 清理（曼波令「互相覆盖都应该及时支持」）**

- **实况**：R20261022-004 分发 A5P 时日志报「用料 PETG 无匹配，回落 AMS0 槽 0」——A5P 是闪铸单喷头机根本没有 AMS；且闪铸 5M 系 `getAmsTrays` 把「余量约Xg」塞进 `type` 字段，监测台当料名渲染、分发映射当材料匹配，两处全被污染。
- **闪铸不开打帧映射**：`dispatcher.dispatchTask` 按 `printer.brand` 分流——闪铸目标直接给空 amsFrame（`startProjectOnPrinter` 闪铸分支只 `startFile`，Bambu 口径的 ams_mapping 本就不消费），误导日志与空跑计算一并消失；拓竹路径行为不变（ops-test 20 断言仍绿）。
- **余量与料名分离**：闪铸 5M 系料盘改出 `remain`（克数取整）+ `remainUnit:'g'`，`type` 恒空——机端本来就不上报料名/颜色，不冒充；观察台 tray 卡按克数展示「余量约 Xg」（区分 AMS 百分比进度条）、未知料显「未知料」；主页打印机卡 AMS 摘要同口径（`进料口·余量约912g`）。
- **闪铸隐藏「切此槽」死按钮**：`amsChangeFilament` 仅拓竹实现，闪铸料卡不再渲染必然报错的切槽按钮。
- **轮询提速**：主页 `index.html` 列表+打印机轮询 15s→5s（对齐观察台节奏），机端换料/改料、进度变化最快 5s 内可见；拓竹机端变更本就走 MQTT 推送实时入库，双向闭环：机端改→推送→页面 5s 内刷新，监测台改→`ams_filament_setting`/`msConfig_cmd` 写入+12s 状态回读（C5P 固件空转如实报「未落实」，A5P 无料站如实拒绝）。
- 测试：flashforge-client 断言改锁新语义（type 空/remain 克数/remainUnit），28 套全绿；已 `npm run push` 上线（部署机 SSH 健康检查偶发 ECONNRESET，HTTP /api/health 验证服务正常）。

### v57 热修45 · 2026-10-23 · 随本提交落地 · fix

**A5P 停止不生效根因实锤 + 闪铸停止两步式（曼波停机 R20261022-007 实案）**

- **实案**：曼波控制台停 A5P（printer=3）两次请求均「回 Success 但机器照打」；状态验证 10s 超时后人工停机标记被撤销，R-007 悬挂打印中。直发实验补刀实锤：对运行中任务直接发 `jobCtl_cmd cancel`，**固件回 Success 但把任务从头重打**（printDuration 归零，日志证明非 dispatcher 重发）——旧单步 cancel 不是无效而是**有害**。
- **软件通道全排**：HTTP cancel/pause ×（空 jobID / 真实 pid）×（清屏弹窗前置）、TCP 8899 `~M601 S1`——全部「受理不动」，A5P 固件 5.1.9 拒绝一切远程停机（社区同款反馈：JMcCumberIO/flashforge_adventurer5m 注明控制命令可能不生效），只能屏幕物理操作。
- **两步式停止**：flashforge `stopPrint` = pause → 直轮 /detail 确认 PAUSE（≤8s）→ 才发 cancel；**pause 未确认且仍在打印则跳过 cancel**（该固件下等于触发重打），返回 `cancelSent:false` 供端点如实报「请到屏幕操作」。每步回执打日志。
- **端点适配**：闪铸判停口径改「gcodeState 到 IDLE」（canceling 归一 IDLE，PAUSE 只是两步式中间态），验证窗 10s→30s；`stopPrintOnPrinter` 透传两步式结果，cancel 被跳过时 note 明说原因。
- 测试：flashforge-client 15 断言（pause 未确认跳过 cancel/确认后两步全发），全量 28 套全绿，两次 `npm run push` 上线（SSH 健康检查偶发 ECONNRESET，HTTP /api/health 验证正常）。

### v57 热修46 · 2026-10-23 · 随本提交落地 · fix

**料位变更审计日志（A1mini 换料同步争议定责）**

- **争议**：曼波「A1mini 已换 PLA 为何没生效」——直订机器 MQTT 实证：机端上报 `vt_tray tray_type:PLA/color:000000`，监测台同显 PLA·000000，链路端到端一致；「没生效」实为机器侧时差（外挂料架料型随 RFID/进料确认才更新上报，第三方料盘 tag_uid 全零=无标签，料型来自机端手动告知），非同步链路故障。
- **改进**：manager.updateState 对 ams 槽位料型/颜色变化打 `[料位] <机名>: 旧 → 新` 审计日志（全机型覆盖，含外挂料架）——机端换料→监测台时延从此翻日志可测，双向同步争议不再靠猜。
- 全量 28 套测试全绿，已 `npm run push` 上线。

### v57 热修47 · 2026-10-23 · 随本提交落地 · fix

**闪铸机端屏幕取消识别（不再与人循环对抗）——C5P R20261022-006 实案**

- **实案**：曼波在 C5P 屏幕上手动取消 R-006，系统走「PRINTING→IDLE 无完成事件=幽灵中断」通道失败收尾→回排队→重发指令，人再取消、系统再发，循环到重试 3 次耗尽才停（givenUp+排队中）。根因：热修42 的人工取消识别只覆盖控制台停机（标记）与拓竹机端取消（0300-400C 码），闪铸机端取消只有光秃秃 IDLE 事件，被当异常中断对抗到死。
- **指纹**：闪铸固件屏幕取消经历 `canceling → cancel → ready` 原始态（协议状态全集）——flashforge `getPrintStatus` 透出 `rawStatus`，manager 随 jobEvent 透传；dispatcher idle 收尾链新增分支：rawStatus 落在 canceling/cancel 即机端人工取消，按 `humanTerminateTask` 收尾（已取消、不重排、不进 givenUp）。
- **已知边界**：5s 轮询若把 canceling/cancel 两个态都错过（瞬发取消）则退回幽灵通道——取消是机械动作（头抬升/热床下降）通常跨多个轮询周期，实测 C5P canceling 可采样。
- 测试：dispatcher-manual-race 6e（canceling/cancel 两态 × 移出 printing/写已取消/不重排 6 断言），30 断言全绿；全量 28 套全绿，已上线。

### v57 热修48 · 2026-10-23 · 随本提交落地 · feat

**闪铸文件喷头指令审计（C5P 二号喷嘴争议）**

- **争议**：曼波称 C5P 单指定了二号喷嘴、机器却用一号喷头打。拆单内 3mf 实证：`plate_1.gcode` 全程只有 `T0`（×2，开头 `T0 + M109 S255 T0`），无任何 T1/T2/T3——机端忠实执行文件，文件本身就是一号喷头刀路；project_settings 有 `filament_map:["1"]` 痕迹（切片器里选过）但没烙进刀路——**选择丢失发生在切片侧（Orca/FlashPrint C5P 配置），非分发链**（闪铸直通原样提取上传，字节不改）。
- **改进**：闪铸直通提取 gcode 后统计 `^T\d` 指令，分发日志打 `[分发] <单号> 闪铸文件喷头指令: T0×2 / 无 T 指令（机端用当前默认喷头）`——切片选错喷头开打前一眼可见。
- 全量 28 套测试全绿，已上线。

### v57 热修49 · 2026-10-24 · 随本提交落地 · fix

**人因终止类级反转：无故障证据的 FAILED 不再自动重发（H2D 三码实案定音）**

- **实案**：曼波 H2D 屏幕停机 R20261024-001，同一动作先后吐三种 fail_reason——0x0C008042（变体码，201359426）→ 自动重排；0（无码）→ 自动重排；0x0300400C（标准码）→ 才按取消收尾。同一手势三种码，**按码追指纹结构性失败**，此类问题（闪铸 rawStatus、拓竹 400C、H2D 变体码…）逐品牌打补丁永远追不完。
- **类级反转**：判据从「识别人工取消」换成「识别真实故障」——真实故障（断料/堵料/跌件）必带故障证据（拓竹 HMS 数组/print_error 位图、闪铸 /detail errorCode），**FAILED 且无证据 → 默认按人为终止收尾（已取消、不重排）**，只有带证据的才失败重排。自动重打的核心价值保留在「真故障」上，人因路径不再对抗。
- **配套**：flashforge getPrintStatus 透出 errorCode；manager 状态面落 errorCode 字段；H2D 变体码 201359426 入人工取消码表（双保险）。误伤面：极罕见「无码真实故障」落已取消（页面可见、可重新预约），远小于旧行为的循环对抗与耗材浪费。
- 测试：dispatcher-manual-race 6f（无证据→已取消/带 HMS 证据→重排），32 断言；全量 28 套全绿，已上线。

### v57 热修50 · 2026-10-24 · 随本提交落地 · feat

**放弃池人工丢弃：重试耗尽单新增「不要了」出口**

- **痛点**：放弃池此前只有「指定打印机恢复」一条路——明确不要的单永远躺黄条、列表永远「排队中」（R20261023-011 实况）。
- **功能**：dispatcher.dismissGivenUp（幂等，单不在池报错）= 移出放弃池 + flushState + 预约单落「已取消」（本地源写 store/history，镜像源写表）；端点 `POST /api/dispatch/given-up/:id/dismiss`（reviewer+，与恢复同权限）；主页黄条每单加「丢弃」按钮（confirm 防误触，与恢复并排）。
- **清理实况**：现网放弃池 3 单盘点——R20261020-006 已于 10-23 恢复后正常打完（/busy 弹窗清掉后恢复链路可用实证）、R20261023-009 已取消、R20261023-011 走停服-改盘-启服（备份 .bak-dismiss）落「已取消」，放弃池清零。
- 测试：dispatcher-manual-race 6g（移出池/写已取消/重复丢弃报错），35 断言；全量 28 套全绿，已上线。

### v57 热修51 · 2026-10-27 · 1695125 · feat

**打印成功回执自动清机端残留 + 拓竹上传 553 存储离线诊断（A5P/X1C 双罢工实案）**

- **实案**：R20261026-002→A5P `terminated`×3（0.2~0.5s 即挂，机端 8080 web 服务半死：TCP 通、HTTP 全挂）、R20261026-004/006→X1C FTPS `553 Could not create file`×3，三单全进放弃池。对照排查（P1S 探针成功/H2D partial/X1C 全路径拒写）+ 机端状态（`sdcard:false` vs P1S `true`）定根因：**X1C 是 SD 卡掉卡**（与 FINISH 完成态无关——三台拓竹都停 FINISH 但 P1S 可写；`clean_print_error` 受理但清不动 FINISH 残留），A5P 是完成弹窗/固件 web 僵死，均需物理处置，程序远程救不了已病入膏肓的机器。
- **自动清理**：dispatcher 新增 `cleanupMachineAfterJob`，挂 completeTask 与 sweepStalePrinting（巡检补完成）两路——**闪铸打印成功回执一到位即远程点屏**（复用 clearScreenDialog = stateCtrl setClearPlatform，等价人工点掉完成弹窗，防弹窗积累挡后续控制/上传）；拓竹 FINISH 残留不锁存储且清不动，不空发指令。fire-and-forget，清屏失败只记日志不碰完成收尾。
- **诊断增强**：拓竹 uploadBuffer 553 时读自身 sdcard 位，存储离线直接报人话「机端存储离线（sdcard=false）——请检查打印机 SD 卡/USB 盘是否在位」，不再让三连挂只吐裸 553（本次掉卡两天无人读懂）。
- 测试：全量 28 套全绿，已上线。

### v57 热修52 · 2026-10-27 · 随本提交落地 · feat

**分发改判策略 + 训练标签体系扩展（曼波令「都做」批：①-⑥）**

- **背景**：两条提交链路的两难——STEP 单靠人工摆向凑标签（训练不足时疑难件卡人工），3mf 专家件因「无变换记录」吃不到摆向标签（29 条直通件 0 标签，实证：`extractOrientationFrom3mf` 全返回 null——切片导出件几何已烘焙）；分发侧指定槽只查「槽在」不查「料对」（审批后换料照打废件）。
- **① 指定槽换料校验**：matchPrinter 指定槽校验从「槽位在」升级为「槽位在+料型匹配」（文件逐条用料优先/提单声明兜底，exact/family 均不符即滞留+播报换料核对卡）；filaments 由 enqueue 后 setImmediate 异步解析挂任务（审批入队关键路径零 await 保持）。
- **② 自举摆向标签**：autoSlice 透出实际生效摆向（含缓存 meta）→ 打印成功回执把选中候选的朝上轴经 `modelOrient.quaternionFromUpAxis` 转四元数回填样本（source=auto-confirmed）——**打印行为本身即标注**，人工/专家标签优先不覆盖。
- **③ identity 实证（现网 32 样本只读统计）**：29 条直通 3mf 无一携带变换记录（连 identity 都没有）——「收默认朝向当标签」对存量无意义，保持 `!ex.identity` 口径；fitter 权重表留 `default-pose:0.5` 预留位待未来工程 3mf。
- **④ 3mf 直通单审批默认勾入库**（approve.html，专家摆向/参数即教材；STEP 单维持手动）。
- **⑤ 受控改派**：模型直投单（STEP/STL）指定机不可用时播报改派建议（30 分钟节流），主页排队单「改派」按钮+放弃池恢复共用人工直发对话框（POST /api/dispatch/manual）；manualDispatch 补品牌隔离硬校验（3mf→闪铸/闪铸 gcode→拓竹 一律 400，人工路径也不许跨品牌打废件）。
- **⑥ 特征标签体系**：标签从「摆向单维」扩多维——`parseFilaments` 带出 used_g（耗材量）、切片预估时长+实际耗时（sliceStats：estMinutes/actualMinutes/filamentGrams/machine）、失败回填结构化 failCode（拓竹 fail_reason/HMS 位图）；fitter 标签权重表（placement 1.0 / 3mf 0.8 / auto-confirmed 0.35）加权贯穿 top-1/meanRank/LOFO——弱标签不淹没强标签。
- 测试：新增 feature-labels-test 9 断言（四元数往返/加权口径/回填防覆盖/failCode/审计来源）；全量 29 套全绿，已上线。

### v57 热修53 · 2026-10-27 · 随本提交落地 · feat

**提单源文件配对：切片件 + STEP/STL 两份齐交 = 一次完整训练素材（曼波令）**

- **背景**：切片导出 gcode.3mf 无内嵌模型网格（29 条直通件实证 + mesh 端点 4/4 降级实锤）——几何特征只能 gcode 粗估（featureSource=gcode-estimate），悬空/接触面/曲率全出不来。
- **提单侧**：POST /api/reservations 升级 upload.fields 双文件（file=切片件 + sourceFile=CAD 源，白名单 step/stp/stl/obj），失败分支统一 removeUploads 清理；单据落 sourceFile{originalName,storedPath,size}，保留期清理同生命周期删除（不留孤儿）。
- **前端**：选切片文件弹窗询问「有 STEP/STL 源文件吗」（说明两份各贡献什么：源文件→真几何特征、切片件→专家参数/时长/用料），选完显示已配对条（可移除），提单时随 FormData 上传。
- **训练入库**：createSampleFromReservation（async 化）检测 sourceFile → 按扩展名 analyzeStl/analyzeStep/analyze3mf 提真网格特征（featureSource='auto'），模型归档换源文件（fitter loadSampleMesh 支持 step/stl——几何家族/摆向学习全链路吃到真网格）；源文件缺失/坏件回退切片件口径不阻塞。
- 测试：新增 source-pairing-test 3 断言（配对真特征+归档换源/无源回退/坏源容错）；ops-test 样本入库断言 async 化；全量 30 套全绿，已上线。

### v57 热修54 · 2026-10-28 · 随本提交落地 · feat

**源文件配对弹窗挪至提交时显式提醒（曼波令）**

- **变化**：配对询问从「选文件时」挪到「点击提交预约后」——切片直通件且未配对源文件时，提交动作先被配对弹窗拦截（说明两份各贡献什么 + 标注「源文件不参与打印、只进训练库」），「有，选择源文件并提交」选完自动继续上传；「没有，直接提交」原样提交。模型直投单或已配对则不弹、直达提交。
- **动机**：R20261028 拨弹盘四单实况——选文件时弹窗容易被无视/跳过；提交是用户意图最强的时刻，提醒放在这里才有拦截力。顺带发现 API 直调审批不吃前端「默认勾入库」（热修52 的④是 UI 默认值）——API 代批需显式传 sampleEntry。
- 改动纯前端（public/index.html）：submitReservation 拆 submitReservation（拦截判断）+ doSubmit（上传本体），change 监听不再触发询问。
- 全量 30 套全绿（纯前端改动），已上线。

### v57 热修55 · 2026-10-28 · 随本提交落地 · feat

**打完等回执闸 + 注册重新开放（曼波令双批）**

- **取件回执闸**：completeTask/巡检补完成一律置 `receiptHold`（printerId→recordId，落盘防重启丢闸）——该机在「确认取件」前不开打队列下一件（板上件没取走开新件会撞板/挤料，装配件要先试装；续打盘同样等回执）。matchPrinter 候选过滤持闸机器；`POST /api/reservations/:id/receipt`（本人或 reviewer+，assertCanManage 同取消口径）清闸并触发匹配——`acknowledgeReceipt` 幂等（重复回执 held:false）。预约单落 `receipt{by,byId,at}` + history；非终态单 400。queue 快照透出 `receiptHold`（页面可见哪台机卡在等取件）。人工直发（manualDispatch）绕闸——人工已显式确认机台，天然是回执语义。
- **注册重新开放**（2026-10-12 关闭→2026-10-28 曼波令重开）：authStore.register 本就健在（账号规则/姓名必填 ≤24/密码 ≥6/首位 admin bootstrap/可选 REGISTER_INVITE_CODE），端点从 fail-closed 403 恢复为真实注册——注册即建会话免二次登录。前端登录卡恢复登录/注册双模式 tab，注册显式三字段：**用户名 + 姓名 + 密码**；注册成功直接进入系统。
- **播报显示姓名**：链路核验无需改码——提单 applicant=req.user.displayName，注册的姓名直通提单/排队/完成/失败各卡「发起人」字段（bot.js 同一链路）；历史账号 displayName=用户名的显示旧值，新注册号填什么显什么。
- 测试：新增 receipt-gate-test 5 断言（无闸可选/置闸排除/清闸恢复+幂等/回执落档+非终态 400/落盘恢复）；全量 31 套全绿，已上线。

### v57 热修56 · 2026-10-28 · 随本提交落地 · feat

**机械组播报降噪到底：仅保留「打印完成」卡（曼波令）**

- **变化**：announce 入口统一过滤——标题非「✅ 打印完成」的群播一律丢弃（排队/重试/失败/放弃/人工终止/改派建议/换料核对/缺料提醒……全部停发），直接丢弃不积压不补发（热修43 静默期同口径；静默期闸逻辑保持，完成卡过闸不受影响）。失败单的完整轨迹在单据 history 与放弃池可见，完成卡自带取件提醒（与取件回执闸衔接）。
- **历史演进**：机械组播报三轮降噪——2026-10-16 打印开始不播报 → 2026-10-18 异常卡转审批话题群 → 本批仅保留打印完成。
- 全量 31 套全绿（静默期单测全过），已上线。

### v57 热修57 · 2026-10-28 · 随本提交落地 · feat

**队列人工暂停/恢复（admin 运维闸）——「板上有件先停机」配套**

- **场景**：R20261028-001 打到一半被机端暂停后重交新版（005），停机取消后 A1mini 空闲、队首 002 立刻顶上——板上的半成品件没取走。停当前件之前必须先把机器按入「等待取件」态，否则取件窗口永远被下一件挤掉。
- **能力**：`POST /api/dispatch/hold`（admin，{printerId, recordId?}）人工置闸、`POST /api/dispatch/hold/release`（admin）清闸并触发匹配——与 completeTask 自动置闸同通道（receiptHold），落盘防重启丢闸。
- 全量 31 套全绿，已上线。

### v57 热修58 · 2026-10-28 · 随本提交落地 · fix

**审批结果卡补漏：notifyReviewResult 停发（曼波令「仅保留打印成功」收口）**

- **漏网**：热修56 只过滤了 announce——审批结果卡（通过+排队合并卡/驳回卡）走 notifyReviewResult→sendMessage 直发机械组主群，绕过过滤；代批一单群里多一张卡，曼波实测抓包。
- **收口**：notifyReviewResult 停发（审批是审批人自己的操作，结果页面立即可见；申请人看列表状态）。sendMessage 全量清点后群播仅剩三处：announce（完成卡）/ 提单审批提醒（话题群，审批人工作入口，保留）/ 静默期 DM 补发（非群播）。
- 全量 31 套全绿，已上线。

### v57 热修59 · 2026-10-28 · 随本提交落地 · feat

**自动分发收窄：切片直通件必须显式指定同型号机（曼波令「自动分发只对纯 step 有效」）**

- **三层落地**：①分发层 matchPrinter——切片直通件（3mf/gcode 系）无 assignedPrinter 一律滞留（节流日志「等待审批指定同型号机」），不再品牌级瞎配（A1 mini 的件落 X1C = 机端 preset 不匹配）；模型直投（STEP/STL，分发时刻现场切）保留自动匹配。②审批层 approveReservation——切片件无指定当场打回 400；新增机型相容硬校验（modelKey 归一：去品牌前缀、adventurer→ad，互含判等）——同品牌错型号（A1 mini 件指 X1C）同样拦。③前端：审批台切片件按内嵌机型过滤候选 + 不给自动匹配选项 + 锁定提示；提单页「指定打印机」栏文案明确「自动匹配仅对模型直投有效」。
- **测试适配**：新语义推翻「切片件无指定自动放行」的旧断言——dispatcher-test/receipt-gate-test/ops-test/local-reservation-test 四套适配（审批调用补指定、mock 登记机改 config.printers 注入 + 未知品牌串只登记不建连）；连带修复 getApiStates 防御层（残缺 mock client 的 isStateStale 交错炸，统一补桩）。
- 全量 31 套全绿，已上线。

### v57 热修60 · 2026-10-28 · 随本提交落地 · feat

**提交程序初审：3mf 上传即预检机型/耗材/占用（曼波令）**

- **三维预检**（`reservation.precheckSlicedSubmission`，提单路由挂载）：①机队无同型号登记机 → **禁止提交**（内嵌机型锁死 profile，交了也打不了）；②同型号机端料位无本件所需耗材（逐条 exact/family 匹配，任意一台满足全部用料即可）→ **禁止提交**；同型号机状态全部失联时降级为警告（料位不可信不误杀）；③目标机打印中/持回执闸 → 告知「将进入队列（当前 N 单）」放行。模型直投单不初审（机型未定现场切）；无内嵌机型跳过不误杀。初审警告随响应 `precheckWarnings` 返回，前端提交 toast 展示。
- **连带**：materialMatch 本地实现（避免 require dispatcher——其 init 连生产打印机，轻量消费方/单测被拖连，precheck-test 首跑即中招阻断后才绿）；precheck-test 8 断言（无机型拦/无料拦/齐全放/family 软匹配/失联降级/占用告知/持闸占用/跳过不误杀）。
- 全量 32 套全绿，已上线。

### v57 热修61 · 2026-10-29 · 随本提交落地 · fix

**A1 老世代手动停止识别：print_error 通道入人因码表（R20261028-005/003 实案）**

- **实案**：qianli 手动停止 A1mini 上的 005/003，均被误判「打印机上报失败状态」失败重排——A1 老世代停止**不上报 fail_reason**，人因码 0x03008015（50364437）落在 **print_error 位图**里；热修49 类级反转把非零 print_error 当「故障证据」→ 与人循环对抗重排。
- **修复**：码表加 0x03008015；failed 分支识别链的码表检查扩为 failReason+printError 双通道（命中即按取消收尾）；命中码表的 print_error 不构成热修49 的「故障证据」。非表内码仍按证据重排（保守不误杀，同族码再实证再补）。
- 测试：manual-race 6h 两条（A1 停止指纹→已取消 / 非表内码→保守重排），37 断言全绿；全量 32 套全绿，已上线。

### v57 热修62 · 2026-10-29 · 随本提交落地 · feat

**提单栏位按文件类型显隐 + 审批台 3mf 预览 + 群播全面关闭转私信申请人（曼波令三连）**

- **①指定打印机栏显隐**：提单页该栏仅 STEP/STL 模型直投显示——切片件按内嵌机型锁定，用户选了无意义（updateSlicedMode 控制，切片件选中即清值）。
- **②审批台 3mf 预览**：切片导出件无内嵌网格（Orca 打开也是看盘面图）——审批对话框直接展示文件内嵌缩略图（切片器渲染的盘面俯视，复用 thumbnail 端点）+ 关键元数据（内嵌机型/切片预估/用料/板型）；缩略图缺失降级提示。
- **③群播全面关闭→私信申请人**：announce 改为全量丢弃（含完成卡）；打印进程事件改 DM 到申请人——authStore 用户表加 feishuOpenId（admin 用户管理页绑定/解除，POST /api/auth/users/:id/feishu），notifyApplicantDm 按单据 submittedBy→账号→openId 发私信（未绑定静默跳过页面兜底）；挂钩事件：审批通过/驳回、打印完成（带取件提醒）、失败重排（带重试进度）、人工取消、放弃池丢弃。提单审批提醒（话题群）保留为审批人工作入口。
- **待办**：自助绑定飞书需 hub 转发 senderId（handlePrintCommand 加第三参两行改动）——当前 admin 人工填 openId 过渡。
- 全量 32 套全绿，已上线。

### v57 热修63 · 2026-10-29 · 随本提交落地 · fix

**机型归一公共模块：X1 Carbon 全称被初审误拦「没有该机型」（曼波实测案）**

- **实案**：队员交 X1C 切片被程序初审拒绝——Bambu Studio 内嵌机型串是全称「X1 Carbon」，登记机型号是缩写「X1C」，初审的字符串互含判等不覆盖全称↔缩写变体 → 误判「机队无同型号机」。
- **修复**：机型归一抽公共模块（src/utils/printerModelKey.js + public/printer-model-key.js 前端同逻辑版）——①小写/去品牌前缀/adventurer→ad；②去空格连字符、剥尾部喷嘴直径（"x1 carbon 0.4"→"x1carbon"）；③别名表收敛全称↔缩写（x1carbon→x1c 等 13 项）；④匹配=canon 相等或前缀互吞。三处消费方（初审/审批校验/审批台机型过滤）全部换 require/引用，不再各写各的正则。
- **文案**：初审拒绝信息附机队现有机型清单，交件人自查内嵌串写的是什么。
- 测试：precheck-test 加回归断言（X1 Carbon/带喷嘴尾缀长串/真无机型仍拦），9 断言全绿；全量 32 套全绿，已上线。

### v57 热修64 · 2026-10-29 · 随本提交落地 · feat

**账号删除（admin）：用户管理页删号 + 端点**

- **能力**：`POST /api/auth/users/:id/delete`（admin）+ 用户管理页每行「删除」按钮——删除账号并清空其全部会话；边界：不能删自己、不能删最后一个 admin；历史预约单保留（申请人姓名随单落档，submittedBy 悬挂引用只影响 DM 私信，页面状态照常可见）。
- 全量 32 套全绿，已上线。（同日按曼波令删除 qianli 账号）

### v57 热修65 · 2026-10-29 · 随本提交落地 · feat

**飞书自助绑定接收端（配套 hub 透传 senderId）**

- **链路**：网页登录态点「🔔 飞书通知」→ `POST /api/auth/bind-code` 生成 6 位一次性码（5 分钟、内存态不落盘）→ 用户在飞书发 `/print-bind 码` → hub 转发带 `senderId` → `authStore.bindByCode` 把该 open_id 绑到生码账号 → 此后打印进程事件私信到人。
- **降级**：hub 未透传 senderId 时 `/print-bind` 返回明确提示（不误绑）；`/api/chat/command` 兼容 `senderId`/`openId` 两种字段名。admin 手动绑定（用户管理页）仍保留为旁路。
- **跨项目待办**：hub `handlePrintCommand` 需透传 senderId（project-management-robot 会话，见交付说明）——在此之前该指令按降级提示回复。
- 测试：新增 bind-code-test 7 断言（码格式/绑定成功/一次性/无身份降级/非法码/垃圾 openId 拒/删号边界）；全量 33 套全绿，已上线。

### v57 热修66 · 2026-10-29 · 随本提交落地 · fix

**放弃池单在列表显形：修「排队中」误导（R20261029-002 实案）**

- **实案**：曼波问「为什么显示卡排队」——X1C 单 06:21 审批后三次分发全挂 FTPS 553（X1C SD 卡仍不在位，sdcard=false 与 10-26 同病），06:24 重试耗尽进放弃池；但单据状态按约定写回「排队中」（人工恢复白名单需要），列表只显示排队中，看不出它已不在队列。
- **修复**：列表行对命中放弃池的单叠加红色提示「⚠️ 分发失败·放弃池待恢复」（GIVEN_UP_IDS 由 loadGivenUp 刷新），与顶部黄条共享同一数据源；不改变状态机语义。
- 全量 33 套全绿，已上线。

### v57 热修67 · 2026-10-29 · 随本提交落地 · feat

**取件回执私信化：完成 DM 带取件码，回复即回执并清机端状态（曼波令）**

- **流程**：打印完成时 DM 申请人「已完成 + 取件码」，申请人到实验室取件后直接回复 `/print-pickup 六位码`——服务端校验归属（账号已绑飞书则必须本人回）→ 单据落回执（记录谁、何时）→ 清该机回执闸放行队列 → **清机端残留**（拓竹 `clean_print_error` / 闪铸清屏弹窗，复用既有 cleanPrintErrorOnPrinter 双品牌分派）。网页「确认取件」按钮保留为旁路。
- **实现**：dispatcher 新增 `pickupCodes`（6 位、24h、内存态、一单一码重发作废旧码）+ `issuePickupCode`/`confirmPickupByCode`；completeTask 置闸时发码，DM 文本带指令格式。清机端失败不影响回执（只记日志，回执成功是主目标）。
- **跨项目**：hub 私聊豁免从 `/print-bind` 扩到 `/print-pickup`（两条自助指令，其余私聊规则不变）。
- 测试：新增 pickup-code-test 7 断言（发码回执清状态/一次性/归属校验/过期/清机端失败容错/一单一码/占位不发码）；全量 34 套全绿，已上线。

### v57 热修68 · 2026-10-29 · 随本提交落地 · fix

**H2D 手动停又复打：故障证据三处加固（R20261029-004 实案）**

- **实案**：08:54:33 开打 → 08:56:56 屏停，判「打印机上报失败状态」→ 重排 → 08:57:57 复打。取证：`fail_reason=print_error=83918929(0x05008051)`，`hms` 里唯一一条是 **2026-10-07 的陈年条目**——被「HMS 非空即故障证据」当成本次故障，热修49 类级反转被伪证据劫持。
- **加固① HMS 时效**：`freshHmsCount` 只认本次开打后的条目（10 分钟时钟容差；无 startedAt 退 6 小时窗口；时间戳不可解析按证据计，宁可多判一次真故障）。拓竹 hms 是累积列表、停机不清空——这是「陈年证据」的结构性根因。
- **加固② 同值镜像**：`print_error === fail_reason` 时不算独立证据（同值只是同一路码的镜像）；与 61 的「人因码不算证据」同向。
- **加固③ 复打熔断**（结构性兜底，不依赖码）：同单 30 分钟内二次失败即停止自动重排、转放弃池等人工（DM+失败卡提示）。机器指纹不可全信（缺码/变体码/陈年 HMS 都见过），熔断把任何误判的损失上限钉死在「最多多打一次」。
- 补充：0x05008051（H2D 屏幕暂停/停止码）入人因码表。
- 测试：manual-race 新增 3 条（陈年 HMS→已取消 / H2D 停止码+镜像→已取消 / 30 分钟二次失败→熔断进池）；persist-test 按新语义拆快/慢失败两径。全量 34 套全绿，已上线。

### v58 · 2026-10-29 · 顶层归档 `ee34bda` · feat

**全量 UI 重构：印刷品风格对齐战队官网（team.cquqianli.cn）**

- **设计语言**（自参考站 CSS 提取设计令牌，非凭感觉仿）：衬线字体族（Lora / Noto Serif SC / 思源宋体）、1px 硬边框无圆角、亮色主题品牌粉 #ed2174 ↔ 暗色主题荧光绿 #5cfc90 双主题、大字距大写眉题（PRINTERS/SUBMIT/RESERVATIONS…）、印刷表格（表头大写字距+行分隔线）、卡片 hover 上浮+accent 描边、页头 sticky+blur。
- **架构**：新建 public/styles.css 共享设计系统（令牌+基础组件，四页共用）；四页内嵌 style 块替换为「link 共享层 + 页面专属补丁」；所有 class 名保留重定义——业务 JS（id/onclick/fetch）零改动。
- **双主题**：右上角胶囊切换（◐/☀），localStorage 持久化（qli-theme），首屏内联脚本防闪；亮色粉/暗色绿与官网同构，brand-divider 暗色下用粉。
- **逐页**：index（header 千里化+眉题+页脚）、approve（审批卡 hover 描边）、train（统计 chips/建议框同款）、status（观察台专属补丁：摄像头/温控/料位点动全套令牌化，loginBox 闭合修复+样式 link 修复——此前 includes 检查被页面补丁注释里的「/styles.css」字样骗过从未插入）。
- **视觉复核**：本地阻断环境起服务，browser 截图四页双主题逐张过目（登录卡/主界面/暗色列表/审批台/观察台），toast 默认隐藏缺失、status header 结构错误、暗色 brand-divider 三处问题当场修。
- 全量 356 断言全绿（纯呈现层重构，逻辑零改动），已上线。

### v59 · 2026-10-29 · 顶层归档 `39fc504` · feat

**UI 交互自审批：机队悬浮坞 + 四页统一导航 + 取件直达（曼波令「自审交互逻辑并落地」）**

- **自审问题**：①打印机状态藏太深（index 一张横滚卡，滚离即失联，审批/训练台看不到机队）；②四页互跳链接散落（sub/页脚各处不一）；③取件动线长（持闸信息埋在列表里）。
- **机队悬浮坞**（public/fleet-dock.js，自包含组件四页共享）：右侧固定缩略列——每机状态点（空闲绿/打印中粉+进度%/暂停黄/故障红/离线灰）+ 机名 + 状态 + 持闸📦 + 失联?标记，头部汇总「N/M 打印中」；可折叠成 46px 边缘细条；10s 轮询 /api/printers；未登录显示「登录后查看机队」（401 与空机队区分）；点持闸机行弹取件确认层（调回执接口，清闸+清机端，等价网页按钮）；非持闸行跳观察台。status.html 观察台不注入（已有机队全景，避免重复）。
- **后端配套**：getApiStates 透出 receiptHold（惰性 require dispatcher 防循环依赖）。
- **统一导航**：四页 header 加 site-nav（预约中心/审批台/训练台/观察台），当前页 accent 下划线高亮（千里 nav 同款）；移动端收进页脚。
- **debug 实录**：本地预览注入假机队数据逐项验（六机状态点分类渲染/汇总/折叠/回执弹层文案与按钮）全过；修 dock 空态文案 bug（401 与空机队同文案）；截图管线被页面轮询干扰时改用 DOM 事实验收。
- 全量 356 断言全绿，已上线。

### v60 · 2026-10-30 · 顶层归档 `c74cb5a` · feat

**参数智能层：几何特征 × 工况 → 切片参数的多变量学习链路（曼波令「拟合识别消费链路要智能，不能检测到值就触发规则」）**

- **痛点**：ruleFitter 是单变量分组中位数（特征活跃→参数=常数阈值规则）、applyRules 是 priority 覆盖制——学不出连续响应（孔径↔补偿量）、特征交互（Z 孔×重载）、非线性与不确定性；outcome/sliceStats 信号躺在样本库里学习侧不消费。
- **特征向量空间**（src/services/featureVector.js 新增）：几何体检原值（bbox/纵横比/体积/孔系/悬垂/接触/曲面）+ featureDerive 派生值 + taxonomy 工况 one-hot + 标尺连续值 → 统一数值向量；spec 随模型冻结（taxonomy 演进旧模型按填补值降级，不崩）。
- **学习模型**（src/services/paramModel.js 新增）：①kNN 案例推理——几何标准化欧氏 + 工况 Jaccard 混合距离取 top-5 专家案例加权中位融合（连续响应、天然可审计「参考了哪几条案例」）；②加权岭回归——全样本多变量闭式解（工况 one-hot 进 X），λ∈{2,8,32} 网格训练侧择优；③逐参数 LOFO（留一家族出）MAE 与全局中位数基线比，严格优于基线 ≥5% 才启用该参数（kNN/ridge 择一），学不会的诚实回退；④样本权重=outcome（失败×0.3）×confidence——打印结果从此进学习侧；⑤置信度=近邻覆盖度×(1-分歧度)，低于 0.55 逐参数回退规则值。
- **消费接线**：审批提交处（index.js）规则库基线 → paramModel.applyToParams——枚举/材料/朝向等安全参数模型不碰，数值参数 clamp 在白名单域内；provenance（模型版本/每参数规则值→模型值/来源/置信度/参考案例/LOFO 证据）随单存档（reservationStore.modelProvenance）。
- **采纳治理**（paramModelStore.js 新增，对齐 orientationPolicyStore 语义）：训练→candidate，admin adopt 才生效；**shadow（建议只透出审批台）/active（真实修正参数）双模式**可随时切换、deactivate 一键回退规则口径。
- **API 六条**：POST /api/training/param-model/fit、GET …/audit、POST …/adopt（admin）、…/mode（admin）、…/deactivate（admin）、…/preview。
- **前端**：train.html 治理面板新增「🧠 参数智能层」区块（训练按钮/生效状态/LOFO 逐参数模型卡/影子-生效采纳/切换/下线）；approve.html 待审批卡与详情弹层透明展示模型修正与建议（参数值变化/置信度/参考案例/LOFO MAE vs 基线）。
- **验证**：param-model-test.js 10 断言（合成样本学回 -0.04×holes_z 线性关系；常数参数 layerHeight 被 LOFO 闸门拒绝修正；clamp 域/枚举不碰/shadow-active/gate 门控/store 流/失败降权）；全量 35 套全绿；隔离实例（临时目录全 env 隔离 AUTH/训练库/规则库/分发状态/备份）浏览器端到端冒烟——训练出卡（wallLoops→案例推理 0.083<2.0、infillDensity→岭回归 0.742<5.83、xyHoleComp→岭回归 0.006<0.049）、影子采纳、审批台渲染函数全过。
- **部署口径**：现网样本 32 条/27 家族可直接训练；建议先影子模式观察审批台建议质量，曼波点头后切生效模式。

### v61 · 2026-10-30 · 顶层归档 `c74cb5a` · feat

**多层神经网络进参数智能层：多任务共享底座 MLP + 集成 + 置换重要性（曼波令「设计可以尽可能复杂，一切只为更好的拟合和集合特征识别效果」）**

- **mlp.js（新，纯 JS 零依赖）**：多任务 MLP——输入 d（几何连续值+交互列+工况 one-hot，同岭回归特征向量）→ 隐层 24（tanh）→ 隐层 12（tanh）→ 输出 12 头（每个可学习参数一个）。手写前向/反向传播 + full-batch Adam + L2 权重衰减 + 样本权重进损失 + 标签 mask（缺标签的头不计损失）；**5 网络集成**（确定性种子 mulberry32，同种子同权重可复现）降方差，网络间分歧兼作置信度依据；权重 4 位小数量化序列化（~50KB）。不引 TF.js——部署目标 96MB pm2 进程，dayjs 事故前车之鉴。
- **LOFO 三族竞技场**：每参数从 {案例推理 kNN, 岭回归, 神经网络} 按 LOFO MAE（留一家族出）与中位数基线比择优，严格优于基线 ≥5% 才上岗；MLP 门槛 ≥10 行样本（再少纯过拟合）。MLP LOFO 多任务评估：fold 内训一个集成多头同测（逐参数重训贵一个量级，没必要）。存档模型 = 全量样本满配训练（LOFO 只做裁判）。
- **置信度（MLP 头）**：1 − 集成分歧/(1.5×该参数训练侧标准差)——网络们在某片特征空间吵得越凶，数据支撑越弱，预测越谦逊；门控与回退机制沿用 v60（<0.55 回退规则值）。
- **置换重要性**：训练后逐特征列打乱测输出漂移（几何/交互列 ×2 次重复），逐参数 top-5「依据特征」随模型卡透出——「几何特征识别效果」从黑盒变成可读清单。
- **显式交互特征**（featureVector）：6 组物理因果乘积列（竖直孔×刚度档/大孔×孔数/悬空×细长比/接触比×高度/曲面×悬空/轴向载荷×高度）——MLP 隐层能自学交互，但这些列同时喂给岭回归/kNN，把「专家会注意什么组合」写进先验；spec 冻结口径下旧模型自然忽略新列。
- **超参实证**：400ep@lr0.01 严重欠拟合（正弦 RMSE 3.7）→ 1200ep@lr0.02 收敛（<0.1）；37 样本全流程训练 ~14s（LOFO 6 折 + 满配存档 + 置换重要性），治理操作可接受。
- **测试**：param-model-test 扩到 15 断言——正弦拟合（反向传播函数级证据）/序列化往返/同种子确定性/饱和曲线（非线性）上 MLP 进闸门 vs 线性数据上诚实让位岭回归/重要性结构；全量 35 套全绿；隔离实例 API 级端到端（37 样本训练→candidate→audit）+ 浏览器治理面板复核（模型卡三族标签/训练按钮/候选槽）。
- **UI**：模型卡「采用」列支持「神经网络」；模型卡下新增「🧠 神经网络依据特征（置换重要性 top）」（仅展示 MLP 上岗参数）；approve.html provenance 来源标签同步。
- **竞技场哲学**：MLP 在 37 条线性关系样本上大概率输给岭回归（现网首训就会看到）——这是机制在工作不是缺陷；样本涨到几百条、关系非线性化后它会自己赢回上岗资格。任何新模型族（GBDT/更深层）照同一接口插入 LOFO 竞技即可，学不好永远自动回退。

### v62 · 2026-10-30 · 顶层归档 `c74cb5a` · fix

**全量代码审查修复批（曼波令「全量审查程序/交互/设计纰漏」）——四域子代理并行审查，P0×5 / P1×12 / P2×20+ 全部验证后修复，35 套测试全绿**

审查组织：4 个并行子代理按域分工（C 学习切片链 / A 入口路由与飞书 / B 分发与打印机 / D 存储与前端），主会话逐条验证（防误报）后统一修复。D 域结论：无 P0（esc 纪律与存储原子性经全链核对过硬）。

**P0（5 个，全是程序级事故）**
- `paramModel.js` impute 时序：训练侧 dense 向量在 spec.impute 赋值前计算（缺失特征填 0），预测侧用冻结中位数——同一特征两套坐标，LOFO/coverageRadius/回归全学在失真空间（v60 起潜伏）。修复：impute 赋值前移。
- `paramModel.js` MLP 竞技场字段名笔误：择优 filter 读 `lofo.mlpMae`（不存在），MLP 的 MAE 在 `info.mlpMae`——v61 主打功能训练完即整体空转（applyToParams 的 mlp 分支为死代码）。修复：mlpMae 合入 lofo 视图；测试补「choice 三族」强断言。
- `modelOrient.js` 48 候选含镜像：「24 轴向搜索」实际枚举 6 置换×8 符号，其中 24 个 det=−1 是非正当变换（flip 交换顶点序后几何仍是手性镜像）——手性件（螺纹/桨叶）会打出反件。修复：只保留 det>0 的 24 个旋转候选，flip 分支随之删除。
- `index.js` 提交路由 catch 越块引用：catch 里 `removeUploads(file, srcFile)` 引用 try 内 const——3mf 直通单撞工况校验即 ReferenceError，Express 4 不捕获 async rejection → 进程崩溃（表现为偶发重启请求凭空丢失）。修复：变量声明提到 try 外。
- `dispatcher.js` restoreState 不回灌 activeTask：重启恢复 printing 映射但 manager 侧 activeTask 空——首报文补收尾路径（FINISH && hasActiveTask）失效，重启窗口内完成的任务卡假「打印中」最长 12h（回执闸/队列同步滞留）。修复：恢复时逐条 `printerManager.updateState(pid, {activeTask})`。

**P1（12 个，择要）**
- `client.js` hms 截取方向反了：`slice(0,6)` 取累积列表最旧 6 条，新故障证据被截掉——HMS 历史超 6 条的机器上 freshHmsCount 恒 0，真故障误判为人为终止。改 `slice(-6)`。
- `dispatcher.js` dequeue 不清 receiptHold：续打单取消后取件闸永久滞留（无 TTL），该机对自动匹配永久不可见。补按单清理（含 pickupCodes）。
- `dispatcher.js` dispatchLocked catch 不看 task.cancelled：撤销落在分发链窗口内且随后失败时已撤销任务被回写「排队中」（撞状态机刷日志）并重新入队空转。补 cancelled 终局。
- `dispatcher.js` stopWithRetry 耗尽只发 announce（已改空操作）：机器继续打已取消单且无任何渠道告知。补 notifyApplicantDm。
- `dispatcher.js` sweepStalePrinting 补完成不处理续打：多份单第 1 盘被打成终态，剩余份数蒸发。补 hasMore 判定（对齐 completeTask：回排队+remaining−1+重入队+置闸发取件码）。
- `index.js` mjpeg handler 全仓唯一无顶层 catch 的 async 路由（tls.connect 同步抛错即崩进程）——整段兜底；拓竹帧流补背压（write 需 drain 时丢帧，实时流语义，对齐 WS 中继口径）。
- `index.js` SIGTERM 语义坏掉：dispatcher 裸 handler 只冲刷不退出（注册即抑制默认终止，kill 后进程永活）。SIGINT/SIGTERM 统一优雅退出 + server.close 8s 强退兜底。
- `orientationFitter.js` LOFO 汇总分子加权分母不加权：含低权重标签的库准确率被系统性压低，采纳闸门误杀好策略。改用 weightSum。
- `featureDerive.js` 孔去重只比半径不比圆心：标注 1 个 Ø5 孔会把其余同径孔全当重复（4 颗安装孔常态）。补圆心距 <0.5mm 条件。
- `trainingStore.js` familyOf 读 `f.volume`（字段实际叫 volumeCm3）：体积分量恒 0，家族签名退化。
- `gcodeLayers.js` 128MB gcode 全文 split：峰值内存数百 MB 打爆小电脑进程。改逐行 indexOf 切片。
- `modelFeatures.js` analyzeStep 无三角数防线（STL/3mf 都有唯它没有）+ `autoSlice.js` STEP 摆向搜索同补；`paramModel.js` kNN 置信度变异系数在跨 0 参数上爆 10⁴（恒 0）——分母改参数训练侧 std（paramStd 提为模型顶层，kNN/MLP 共用）。

**P2（20+，择要）**
- 安全/暴露面：`/api/print/policy` 挂 requireUser（原匿名暴露机队/队列/放弃池）；`/api/reservations` 列表 DTO 砍服务端绝对路径（filePath/storedPath）；slicer-extract 补 50MB 闸；chatService 指令查找 hasOwn 防原型链（`/toString`）；bot.js 用户可控字段（fileName/applicant/意见）过 escMd 防卡片 markdown 注入；authStore bindByCode 按 openId 限流（5 次锁 10 分钟，防 6 位码枚举改绑）；global error 中间件 err.statusCode 优先（413 不再伪装 400）。
- 交互：approve.html 预览弹窗 close 时 remove + WebGL loseContext（原泄漏 dialog+WebGL 上下文，重度使用必现「浏览器不支持 WebGL」）；enter() interval 防叠加；四页 + fleet-dock 统一 startPolling 守卫（visibilitychange 隐藏暂停恢复即拉）；train.html taxonomy 加载失败可见化（红条，原静默瘫痪录入台）；status.html sdcard 删除失败不更新缓存；STEP 专属提示死代码修复；openCorrection 死代码对删除。
- 正确性小修：paramModel Jaccard 空并集记 0（∅ vs ∅ = 工况一致）；存档 λ 全量重选（原用末折最优随折序漂移）；orientationExtract 9 值 3x3 矩阵按 3x3 索引（原按 4x4 错位）；taxonomy 布尔否定词先判（「没有外观要求」含「有」误判 true）；autoSlice 无快照回退路径补 feat 派生（feat.* 学习规则在老单上静默失效）+ 缓存签名加切片桥 mtime + orient 版本 v2→v3；orientationFitter evaluateRows 排序提出专家循环；reservationStore/authStore/trainingStore 损坏隔离收紧为仅 SyntaxError（防杀软瞬间把好文件改名缩水）；dispatcher start() 防重入改 started 布尔（审批直连模式下原闸失效）；manualDispatch 检查回执闸（人工直发不再静默绕过防撞板闸）。
- 记档不修（评估结论在案）：capabilities 未知机型默认 bambu（改白名单影响面大——**机型名必须照登记清单写**）；announce 死信另 3 处（换料滞留/改派建议/缺料提醒——群播关闭下的通知路由设计另行统筹）；mlpLofoEvaluate 白跑成本（14s 训练可接受）；getActive mtime 缓存（毫秒级读不算瓶颈）；/api/reservations 列表 spatial/modelFeatures 载荷优化（前端列表页有消费点，需逐页核对另行做）。

**验证**：全量 35 套测试全绿（含新增镜像候选/impute 时序/竞技场三族回归面）；四页内联脚本语法全过；auth/local-reservation/training-store 专项复跑通过。文档同步：README（ONBOARDING 链接/测试总表/参数智能层章节）、TRAINING-ARCHITECTURE（5.5 参数智能层落地实况 + backlog 标注兑现项）、新建 ONBOARDING.md（新队员手册：三十分钟上手/架构导览/SOP/坑清单）。

### v63 · 2026-10-30 · 顶层归档 `c74cb5a` · docs

**平台使用手册（曼波纠偏：v62 的新队员手册写成了开发手册，要的是面向队员的用户手册——开发手册保留，两份并存）**

- 新建 `USER-GUIDE.md`：队员视角的完整操作说明——账号与飞书通知绑定、两种提交路径（切片直通 vs 源文件+工况勾选，含逐项表单说明与「不勾=常规件」口径）、任务状态流转与取件回执循环（/print-pickup 私信口径）、群指令速查（含 /print-bind、/print-pickup 两条自助指令）、审批人章节（审批卡逐项解读/预览弹窗/回读校验/指定机槽位/样本入库勾选/放弃池恢复/参数智能层影子建议怎么读）、样本录入（拟合度条语义/3D 标注工房）、观察台导览、FAQ（排队不动排查顺序/硬冲突/静默期口径/失败与人工取消误判反馈/反件与孔径问题反馈路径/STEP 面片上限/无匹配材料）。
- `ONBOARDING.md` 改标题为「新队员上手手册（开发手册）」并在头部与 USER-GUIDE 互链；README 头部导航改为「用平台看 USER-GUIDE / 改代码看 ONBOARDING」。
- 纯文档批，无代码改动，测试口径不变。

### v64 · 2026-10-31 · 顶层归档 `c74cb5a` · feat

**「工程图纸」可视化艺术批 + 工程 3mf 闸门（曼波令「细化交互与艺术设计，含创新模块与可视化」+ H2多色.3mf 拒打实案修复）**

- **viz.js（新，~380 行纯 SVG/CSS 零依赖）**：工程图纸风可视化组件库——墨线制图语言（1px 细实线/蓝图网格底纹/衬线数字/主题令牌配色双主题自适应）。组件：sparkline 温度墨线（实测实线+目标虚线）/gauge 弧形仪表/donut 余量环/barDiff 参数指纹对称条/scatter 特征星图（对数体积轴）/heatmap 热力日历/timeline 队列时间带/printerBay 线框模拟舱/maeBars 竞技场条形/countUp 数字滚动/confetti 克制纸屑。styles.css 增补 viz-* 组件区。
- **观察台**：机队卡新增「生命体征行」（线框模拟舱——喷头随打印进度沿 Z 轴下移/热床温度染色/剖面线打印件 + 层进度弧形仪表 + 温度墨线）+ AMS 料盘余量环；后端配套 `manager.js` 温度环形采样（≥5s 限流/360 点 ≈30 分钟）+ `GET /api/printers/history`。
- **预约中心**：新增「工作室概览」卡（近 12 周提单热力日历，纯前端聚合 createdAt）；queueBar 升级为**队列 ETA 时间带**（在打段=实时剩余/排队段=预估、无预估按 45m 粗估斜纹标示、加急警示条、总排空分钟+预计清空时刻）。
- **审批台**：详情弹层新增「🖋 参数指纹」（本单参数 vs 出厂基线的归一化对称差异条——一眼看出这单哪里特殊）；审批通过与取件回执成功时克制纸屑。
- **训练台**：样本库新增「Feature Sky 样本特征星图」（体积×悬垂率散点，颜色=outcome/点径=录入置信度——空白区域即该补样本的方向）；参数智能层模型卡新增「Arena 三族竞技场」条形（择优 MAE vs 中位数基线）。
- **工程 3mf 闸门（H2多色.3mf 拒打实案修复）**：Bambu Studio 02.04 保存的**工程 3mf**（无 plate gcode 条目，slice_info.config 只剩 205 字节 header）此前被当切片直通单收下，下发帧 param 硬编码指向不存在的 Metadata/plate_1.gcode → 机端找不到任务数据秒 FAILED（print_error 84033582）。修复：①slicerExtract 透出 `sliced` 标志（plate gcode 存在性）+ 提交链当场打回并引导「切片后导出或改传 STEP/STL」；②parseFilaments 新格式兜底（slice_info 无清单时从 project_settings 的 filament_colour×filament_type 平行数组配对——多色件审批「逐耗材栏位」对新版产物恢复渲染）；③测试 +3 断言（工程件/切片件/兜底配对）。
- **验收**：35 套测试全绿；隔离实例浏览器冒烟（合成 12 周预约数据 + 37 样本，热力日历/星图渲染确认；温度墨线与模拟舱借真机只读状态数据验证）。
- **插曲（诚实记录）**：验收用隔离实例曾继承 .env 的 PRINTER_HOSTS 连上 6 台真打印机 MQTT（与生产双连风险）——已当场杀进程止损，教训入档：**本机冒烟必须 `PRINTER_HOSTS=` 置空**。

### v65 · 2026-10-31 · 顶层归档 `c74cb5a` · fix

**跨机型切片件放行（曼波实案：MakerWorld「Poop-Bucket-Plain-H-Series」内嵌 P2S 被机队无机型硬拦）**

- **实案链**：MakerWorld「下载」按钮给的是**未切片工程 3mf**（无 plate gcode，v64 闸门会打回引导切片——行为正确）；页面标的「H2S/H2D/H2C」是适用机型范围，文件内嵌机型是 MakerWorld 导出默认（P2S）——队里没有 P2S，程序初审「机队无同型号机」硬拦。但 P2S 切的件 H2D 照打（同 BBL 平台/同喷嘴）——口径过死。
- **修复**：precheckSlicedSubmission 无同型号分支改为**同品牌族放行+警告**——品牌判定走 printerModelKey 新增 `modelBrand()`（BRAND_OF_KEY 查表：登记串「H2D/A1 mini」不带品牌前缀，正则咬不住；CANON 补 p2s）；跨品牌仍硬拦（闪铸/拓竹格式铁律不变）；前端 public/printer-model-key.js 同步（两份同源铁律）。
- **测试**：precheck +4 断言（P2S 对拓竹队放行+警告/X1C 件对 bambu 队放行/跨品牌 P2S 对闪铸队硬拦/报错文案改「同品牌」），既有「无机型」用例按新口径迁移。
- **审批把关口径**：放行单带警告「切片机型不在机队——按同品牌兼容处理，喷嘴口径/腔体尺寸差异请人工把关」；分发匹配本就按品牌+材料不锁机型，无需改动。

### v66 · 2026-10-31 · 顶层归档 `c74cb5a` · feat

**工程 3mf 自解析自动切片链（曼波令「加上纯 3mf 自解析的能力」——MakerWorld 下载件直达打印）**

- **实案驱动**：MakerWorld「下载」给的是未切片工程 3mf（v64 闸门打回），内嵌机型与页面标注无关（Poop-Bucket 标 H2 系、文件内嵌 P2S）——曼波拍板：平台自解析工程件，下载即送审。
- **engine3mf.js（新）**：工程 3mf 网格拼装解析器——3dmodel.model 的 components 跨文件引用（p:path → 3D/Objects/*.model）递归解析、3MF 规范 12 值行主序 4x3 transform 级联相乘（子先父后）、无 build 段时顶层 object 全部合并单网格（MakerWorld「一模型多 part」常态）；空网格容器跳过、引用落空/嵌套超 16 层/60 万三角上限诚实报错。真实文件验收：Poop-Bucket 2 实体/82852 三角/包围盒 78×55×210mm。
- **提交链改道**：3mf 提交先分「切片产物/工程件」（hasSlicedGcode）——工程件自解析网格 → analyzeMesh 体检快照（modelFeatures.engineering 标记）→ extractFrom3mf 白名单参数作 **applyRules baseline**（新增 opts.baseline：白名单内数值/布尔/枚举作起点，materialExclude/Prefer 安全键不采纳——文件不可信，材料约束只由用户工况反推；工况规则照常叠加）→ processParams 入档 → 分发时 autoSlice prepareModelPath 新增 3mf 分支（解网格→摆向→Orca CLI）。embeddedParams 以 source:'engineering' 透出机型/耗材（程序初审跨机型警告照跑）。
- **口径**：工程件单 = 需求链路单变体（审批人可调参数、份数/加急/指定机照常）；复杂装配解析失败仍打回并引导切片；isSliced→isSlicedFinal 全链统一（embeddedParams 提取段仅切片产物）。
- **测试**：engine3mf-test 新增 5 断言（跨文件拼装/无 build/嵌套变换级联/空容器/引用落空）+ process-rules baseline 断言 + precheck 4 断言（v65 跨机型）；全量 36 套全绿。

### v67 · 2026-11-01 · 顶层归档 `c74cb5a` · ui

**可视化「使用强度节奏」返工（曼波反馈「热力图太大——UI 设计应遵循使用强度节奏」）**

- **设计原则定案（曼波定，沉淀进 styles.css 组件区头注 + ONBOARDING 第 7 章）**：元素的视觉体积/位置与其使用频率和信息价值匹配——高频操作占首屏黄金位；中频参考紧凑常驻；低频回顾默认折叠成一行数字摘要，点开才渲染。新增图表先问「谁看、多久看一次、值几屏」。
- **预约中心**：工作室概览卡整体并入预约记录卡（独立卡删除）；热力图从 84 格铺首屏改为**默认折叠一行摘要**（近 12 周总量/本周/单日峰值三数字 + countUp 滚动），「▸ 活跃热力图」点开才懒渲染（cell 13→10 紧凑格）；未展开不渲染零开销。
- **观察台**：生命体征行紧凑化（sparkline 84→64 高、模拟舱/gauge 单元收窄、行距收拢）——6 卡堆叠的纵向节奏回归。
- **全局**：队列 ETA 时间带 44→34px（高频参考保持视线内、压缩视觉体积）。
- 纯前端批；四页语法检查过；测试口径不变。

### v68 · 2026-11-01 · 顶层归档 `c74cb5a` · ui

**按钮交互底层系统化 + 预约中心「行动优先」分区（曼波令「从按钮交互底层入手，展示形式与功能分区多样，符合第一性原理」）**

- **按钮底座系统（styles.css 全局层）**：状态完备——hover 呼吸/active 按压下沉（主按钮「盖章」下沉 2px+阴影消隐）/:focus-visible 焦点环（键盘可达）/disabled 灰化/.btn-loading 自旋锁定；层级补全——.ok（成功绿底座，原 status.html 页内散样式收敛共享）/.bad·.danger/.ghost；**异步按钮自动 loading**（viz.js 全局 click 捕获：任何 button 点击即转圈锁 2.5s，双击防重+状态反馈二合一，data-no-loading 可豁免）。
- **预约中心「行动优先」分区（第一性原理：按「用户此刻要做什么」分组，非统一时间流）**：①🔔 需要你行动（待取件回执/放弃池待恢复）——accent 描边醒目置顶；②进行中（待审批/排队/打印）——常规表格；③历史归档（已完成已回执/已取消/已驳回）——默认收起最近 3 条，一键展开。「只看待审批」过滤下分区自动退化。
- 纯前端批；四页语法检查过；测试口径不变。设计准则（使用强度节奏）见 ONBOARDING 第 7 章。

### v69 · 2026-11-01 · 顶层归档 `c74cb5a` · feat

**geometryDNA 实例级几何解析 + 多标签源/预约数据入训（曼波令「自解析每个面/每个拐角/每个孔，提高已录入模型利用率；参数应由几何+工况+需求决定，而非模仿专家差多少」——参数智能层的范式修正）**

- **范式修正**：旧系统在「模仿专家」（学专家参数差多少），专家参数降级为弱先验之一；参数的因果来源=几何结构×物理工况×需求，真正的验证信号=打印结果（outcome 已进样本权重）。
- **geometryDNA.js（新）**：实例级几何结构解析——①孔实例增强（旧 circles 只到孔径；现含**深度/贯通性**（Möller–Trumbore ray cast））；②**悬垂连通域**实例（朝下面 BFS 连通域，贴床底面排除，每域面积/最险倾角——「分散小悬垂」与「大板悬垂」不再同貌）；③**凹角/圆角边**（二面角扫描，凹凸由质心投影区分——旧口径 dot<-0.25 会漏掉 90° 凹角如 L 形内角，修正后 lbeam 检出 3 条 270° 凹边）；④**薄壁采样**（双向 ray 最近壁距分布 min/p10/med——thinwall 夹具实测 0.8mm 精准）。输出结构化实例（审计/未来图网络）+ **15 维定长 DNA 向量**（ML 直读）。
- **特征升级**：analyzeMesh 集成 DNA（失败降级不阻塞）；featureVector 以 dna_0..14 入 numericKeys（旧样本/预约快照无 DNA 按中位数 impute 安全降级）。
- **利用率（tier 分层）**：tier1=样本库（作者/专家切片标签，权重 outcome×confidence）不变；**tier2=全部需求链预约单**（标签=审批认可参数 processParams，权重 0.5×状态系数，family 按几何量化签名保 LOFO 防泄漏）——训练面从数十条扩到全部需求链单据；fit API 自动拉预约单。stats 透出 tier1/tier2 计数。
- **诚实边界**：①「每层策略」——逐层自适应参数（变层高）是切片器内核能力，Orca CLI 不支持注入，全局参数+自动朝向为当前表达（记 backlog 待切片器侧演进）；②「每个面」——DNA 覆盖孔/悬垂/凹角/薄壁四类关键实例，全面语义分割属远期（记 backlog）。
- **测试**：param-model 15 断言过（混合源端到端：tier1 16+tier2 8、12 族 LOFO、孔补偿岭回归 MAE 0.0145<基线 0.041）；geometryDNA 夹具验收（lbeam 凹角/thinwall 0.8mm 壁厚精准）；全量 36 套全绿。

### v70 · 2026-11-01 · 顶层归档 `c74cb5a` · ui

**左侧状态坞（两翼布局）+ 交互体验细节批（曼波令「两边侧边栏也可以利用上，继续优化交互体验和功能设计」）**

- **status-dock.js（新）**：左侧「PULSE」状态坞，与右机队坞对称成两翼——①机队摘要（在打/空闲/故障计数，**复用 fleet-dock 轮询的 qli-fleet 事件广播，零额外请求**）；②我的待办（待我取件/待审批计数，30s 拉一轮，点击直达对应页）；③学习回路徽标（reviewer+：参数模型 ON/shadow/candidate + 版本速读，点击进训练台治理）；可折叠、页面隐藏暂停轮询（v62 守卫纪律）、<1200px 窄屏自动隐藏。
- **表格 sticky 表头**：四页长列表滚动时列名常驻（低成本显著体验提升）。
- fleet-dock 配套：轮询数据广播（window.__qliLastFleet + qli-fleet 事件），数据单源多消费。
- **H2D 清洗结论**：远程清屏指令全受理但 gcodeState 仍卡 FAILED（print_error 已清零）——机端挂死需物理处理（屏幕点掉任务弹窗或断电重启），远程手段已穷尽。
- 纯前端批；五文件语法检查过；测试口径不变。

### v71 · 2026-11-01 · 顶层归档 `c74cb5a` · ui

**导航去重 + 观察台单据快捷操作（曼波反馈「顶部 UI 重复」「回执/复刻/取消每次要回主界面往下翻」）**

- **导航去重**：index userbox 里的「🎓 训练录入台/📋 审批台」链接删除（v59 统一 site-nav 后重复遗留）——身份区只留 飞书通知/改密码/退出，页内跳转由 site-nav 统一承载。
- **观察台「📋 单据快捷操作」面板**：机队网格上方新增——待取件（确认取件，带 confetti）/进行中单的复刻/取消直接在观察台处理（曼波令「每次点回执复刻取消都要主界面往下划好多」）；数据 /api/reservations（并入 5s 轮询），待取件置顶排序；操作按钮仅对「我的单或 reviewer」显示（后端权限为准，前端只是收口）；取消/复刻带确认；回执成功 confetti。
- 纯前端批；语法检查过；测试口径不变。

### v72 · 2026-11-01 · 顶层归档 `c74cb5a` · ui

**浮动提交按钮（曼波令「不论在本界面的哪里都能直接点击提交」）**

- 提交表单整体滚出视口后，右下角浮现「＋ 提交预约」盖章式 FAB（accent 实底/硬边框/hover 微抬/按压下沉——延续 v68 按钮艺术语言）；表单回视口自动隐藏。
- 点击 = 平滑滚回提交表单 + 表单卡 accent 描边脉冲 1.3s 视觉引导（用户不会「回去了但不知道看哪」）。
- 纯前端批（index 页内实现）；语法检查过；测试口径不变。

### v73 · 2026-11-01 · 顶层归档 `c74cb5a` · ui

**左侧坞重构：从「机队计数」到「事情流」（曼波反馈「左右悬浮窗功能一样都是看打印机数量——来点有意义的设计」）**

- **两翼分工定案（第一性原理）**：右坞管**空间**（哪台机在干嘛，fleet-dock 不动）；左坞管**事情**（要我处理什么 + 刚发生了什么）——机队计数从左坞移除。
- **status-dock v2**：①「待我处理」**单据级行动流**——待取件（📦 一键取件，坞内直接打 receipt 接口）/待审批（⚡ 去审批）/放弃池（⚠️ 恢复引导），空闲时显示「全部安好」；②「最新动态」**事件流**——全部单据轨迹聚合（完成/开打/提单/取消…icon 语义化 + 相对时间「3m/2h/1d」），最近 6 条常驻左翼。
- 数据：/api/reservations 30s + 放弃池（reviewer）；单据 history 聚合事件流（零后端改动，plaza 停写不留痕——history 是唯一完整轨迹源）。
- 左坞样式补全（ld-sec/ld-todo/ld-act/ld-evt 系）；36 套测试全绿。

### v74 · 2026-11-01 · 顶层归档 `c74cb5a` · ui

**双 UI 收尾清洗 + FAB 悬浮阈值修正（曼波反馈「还有双 ui」「提交预约没有正常悬浮」）**

- **导航去重收尾**：approve.html userbox「预约中心」链接（截图实锤的双 UI 来源——v59 统一导航后三页残留未清）、status/train brandmark「← 预约中心」全部删除——四页页内跳转只剩 site-nav 一处。
- **FAB 悬浮修正**：触发阈值从「表单整体滚出视口（bottom<0）」放宽为「表单大半离开视口（bottom<120 或 top<-60% 高度）」——原阈值下表单只露出一点点时 FAB 永不出现，正是曼波「没有正常悬浮」的体感根因；代码级四场景验证（大半滚出/点击平滑+脉冲/回视口隐藏/半露即显示）。
- 纯前端批；FAB 逻辑 stub DOM 四场景全过；测试口径不变。

### v75 · 2026-11-01 · 顶层归档 `c74cb5a` · ui

**FAB 升级为功能提交键（曼波令「我要的是功能键不是引导——不满足条件时自动滚动到缺失部分，满足时直接就交」）**

- **行为重构**：FAB 点击不再只是「带回表单」——①缺文件 → 平滑滚到文件选择框 + accent 勾边脉冲高亮 + toast 提示；②缺「使用场景」→ 滚到工况标签区场景组并高亮；③**全绿 → 直接调用 submitReservation() 正式提交**（与表单内按钮完全同一条校验链：preflight 冲突 gate、切片直通配对提醒、doSubmit 全部照常生效）。
- **实现**：jumpToSubmit 重写为三段 gate（文件 → 场景 → 正式提交），focusControl(滚+脉冲+聚焦)；.fab-missing 高亮样式入 styles.css。stub DOM 三场景验证（缺文件/缺场景/全绿提交）全过。
- 纯前端批；测试口径不变。

### v76 · 2026-11-01 · 顶层归档 `c74cb5a` · feat

**训练录入多模型批量上传 + 几何指纹自动配对（曼波问「一个切片有多个模型怎么上传，哪个模型是切片里的哪个」）**

- **multiModelMatch.js（新）**：二分图最优配对——切片逐 object 与上传模型逐件提特征签名（包围盒体积/三角数/孔数/悬垂%），距离 = 归一化对数差加权和（体积/面数跨量级取 log）；n≤8 全排列取最优、>8 贪心+交换改进；**歧义检测**：某切片 object 配次优模型代价几乎一样（差<0.05）时标 lowConfidence——「三个全同貌件」如实告诉用户配对不可信而非硬给答案。
- **录入端点重构**：model 字段 maxCount 12；逐模型特征分析 → 配对 → 逐模型建样本（每条带同一份切片参数——一盘参数是共同决策）；切片 3mf 的 per-object 摆向变换按配对归属（model_settings matrix ↔ objects 序号对齐）；单模型路径行为与旧版完全一致。响应：单模型=原 sample；多模型=配对摘要（每条样本的盘内件序号/置信）。
- **前端**：modelFile 加 multiple（≤12），提交按钮文案显示配对中，入库 toast 带逐件配对摘要（`#T-xxx ← thinwall.stl（盘内件 #1）`）。
- **测试**：multi-model-match-test 新增 5 断言（明晰配对/歧义检测/部分切片 unpaired/贪心 10 对/1:1）；隔离实例端到端（两 STL+合成两件盘 3mf → 2 条样本入库带归属）；全量 36 套全绿。

### v77 · 2026-11-01 · 顶层归档 `c74cb5a` · fix

**审批台 3mf 预览可观测性 + 页面加载并行化（曼波反馈「审批台 3mf 预览失效」「有些界面打开要加载半天」）**

- **排查结论（现网实测）**：后端三预览端点全部 200 正常（fit 2KB/26ms、slice-layers 有缓存、mesh 1.5s）——「失效」真身是①mesh WebGL 渲染抛错（上下文耗尽/驱动问题）只写一行小字，弹层主体照常显示，看起来像预览坏了；②slice-layers 大切片**首次解析十几秒**且弹层只有一行「加载中…」，用户等不到就关；③各页 init 串行 await 链（loadMe→taxonomy→colors→list）每环网络抖动叠加。
- **修复**：①openPreview 立即渲染骨架屏（「大切片首次解析约需十几秒，二次秒开」预期管理）；②请求级超时（常规 12s/切片分层 60s）——单端点卡死不再拖死弹层，失败按不可用降级；③**WebGL 失败自动回退刀轨分层视图**（上下文耗尽后的可用降级）；④index init 串行链改 Promise.all 并行。
- 纯前端批；语法检查过；36 套全绿。

### v78 · 2026-11-01 · 顶层归档 `c74cb5a` · fix

**多模型选文件的「自动上传」体感修复（曼波反馈「点了一个模型给我自动上传了」——v76 的 multiple 只加了属性，选文件处理链还是单文件逻辑）**

- **根因**：modelFile change → analyzeModel 只认 files[0]（其余静默丢弃）且立即调 /api/training/mesh + loadAnnotator（两次网络上传）——多选时体感为「点一个就自动传了，选的其他文件没了」。
- **修复**：analyzeModel 重写——多选（≤12）时面板列文件清单（名称/大小，全部会随提交上传），只对首件做特征预览与 3D 标注挂载（批量件共用首件标注帧与工况勾选）；loadAnnotator 取 files[0] 并注释口径；单选路径行为不变。
- 纯前端批；语法检查过；learning-loop/multi-model-match 测试复跑全绿。

### v79 · 2026-11-01 · 顶层归档 `c74cb5a` · feat

**特征星图重构为 PCA 主成分投影 + 几何 DNA v2 扩维（曼波令「特征是极其复杂的多元关系，简单图表拟合不了——从几何特征多维识别方向深化」）**

- **可视化诚实化**：旧星图拍脑袋选「体积×悬垂」两轴，15+ 维特征关系被投影丢弃。重构为 **PCA 主成分投影**（viz.js 新增 pcaScatter：15 维 DNA + 4 维基础几何标准化 → 协方差矩阵幂迭代取前两主成分，轴标注方差解释率——「数据自己选轴」，投影保真度可读）；**点击样本弹雷达指纹**（radar 组件：22 维归一化结构特征逐样本可读，外圈=全体最大）。
- **geometryDNA v2 扩维（15→22）**：①**截面剖面**——沿 Z 采样 16 层统计截面三角分布，层间面积对数差 maxJump（阶梯谱=强悬垂边界/平台边缘的结构信号）；②**悬垂环岛**——悬垂连通域 Euler 特征（V−E+F）洞数计数（孔口法兰/悬空平台的支撑剥离难度）；③**最小孔周壁**——孔口四向 ray 探最近壁（小孔周围壁太薄会破，钻孔/自攻判据）；④首末层面积/采样层数/件高。夹具验证 1ms 内完成。
- **诚实边界**：PCA 是线性投影，非线性流形关系（UMAP/t-SNE）与逐面分割仍在 backlog——本批保证「展示的维度不撒谎 + 学习侧的输入维度翻倍」。
- 测试：param-model 15 断言过（22 维向量无缝入模——featureVector DNA_KEYS 动态生成）；PCA/雷达 stub 验证（方差解释/少样本守卫/缺维度填补）；全量 36 套全绿。

### v80 · 2026-11-01 · 顶层归档 `c74cb5a` · feat

**审批台切片配对弹窗多选适配（曼波反馈「复数模型提交还是不行」——v78 只修了训练台，预约单的配对弹窗漏了）**

- **实案定位**：曼波截图是切片直通单的「📚 有这个件的 STEP/STL 源文件吗」弹窗——srcInput 无 multiple，全链（接收 maxCount=1 / 存储 sourceFile 对象 / 入库单样本）都是 1:1 假设。
- **多源全链适配**：①弹窗 input multiple + 「一盘多件可多选」文案 + 提示条逐件列出；②doSubmit 数组逐个 append；③后端 maxCount 12 + 全部校验归档（单件保持对象形态向后兼容）；④**入库侧**：数组形态 → 逐源文件分析真网格 → multiModelMatch 与切片 object 配对 → 逐源建样本（共享切片参数/工况，盘内件归属+低置信降权入 confidence），全部失败回退单路径。
- 测试：local-reservation 28 项/precheck 11 项/multi-model-match 5 项全绿；全量 36 套全绿。

### v81 · 2026-11-01 · 顶层归档 `c74cb5a` · fix

**热力图满屏拉伸 + 时间带窄段溢出修复（曼波截图实锤：热力图展开后格子铺满整屏、时间带段内文字互相叠盖）**

- **热力图**：`.viz-svg` 全局 `width:100%` 把 heatmap SVG 拉伸到容器宽（格子被放大 6 倍铺满屏）——heatmap/radar 两类锁定原生尺寸（width:auto + max-width:100% + 居中），其余图表保持响应式。
- **时间带**：短段（时长占比 <9%）不再渲染长名（名字挤爆布局盖住分钟数）——hover title 仍完整可读；段内布局收紧（名字固定高省略、分钟固定底部）。
- 纯样式/组件批；36 套口径不变。

### v82 · 2026-11-01 · 顶层归档 `c74cb5a` · fix

**热力图小模块化（曼波再反馈「还是太大」）+ 时间带单段溢出根治**

- **热力图**：格子 13→9px（12 周×7 天原生尺寸 130×75px——真正的小模块），调用处不再覆盖；修复 v81 漏改的调用处参数。
- **时间带单段**：只剩一个段时 flex 独占整行、18 字符长名仍溢出盖住分钟——名字统一截 14 字符（▶ 前缀并入截断，修复双箭头）、CSS max-width 180px + 容器 overflow hidden、高度 34→30px。
- 纯样式/组件批；stub 验证（heatmap 130×75/单段名截断/无双箭头）。

### v84 · 2026-11-03 · 顶层归档 `c74cb5a` · fix

**全量审查修复批（曼波令「全量审查+debug 修复一块提交」）——三域并行子代理审查×双源交叉验证：32 项发现 31 项证实（F5 viz 加载竞态被推翻、M5 两验各对一半实为 featureDeriveSafe 字段错配），修复 P0×1/P1×11/P2×17，37 套测试全绿（新增 geometry-dna-test + 7 条回归断言）。编号备注：归档提交信息中作「v83」——v83 已被 11-01 AMS 手动同步批占用，本条按「vN 只增不复用」顺延 v84；C7（fit 同步训练）/M15（ridge 置信度先验）按已知取舍记录不修**

- **[P0] train.html 雷达指纹越界引用**：showSampleRadar 引用 renderSampleScatter 局部变量 `rows`——v79 起点击 PCA 样本点 100% ReferenceError（stub 里 rows 恰在作用域内掩盖了它）→ `__pcaRows` 模块级缓存，点击索引与全体 min-max 归一同源。
- **[P1] 带孔件 DNA 必炸（v68 起从未生效）**：geometryDNA 孔实例 map 只回 {axis,r,depth,through} 丢掉圆心 c/法向 n，⑧ 最小孔周壁段访问 h.c[0] 必 TypeError，被 modelFeatures catch 后整个 22 维 DNA 降级为无 → 实例保留 c/n；新建 geometry-dna-test（带孔/无孔双夹具）。
- **[P1] 多模型配对排列爆栈**：护栏按切片数判（≤8 即 bruteForce），但全排列叶子数按模型数算——8 切片×12 模型=12!/4! 级枚举阻塞事件循环分钟级 → 叶子数预算 BRUTE_BUDGET=2e6 + DFS 逐位选模型带非负距离剪枝；贪心补 bySlice.has 防线（此前已配切片会被更远候选顶替且旧模型永久泄漏）+ 交换改进多轮至收敛；补非精确配对/预算护栏/距离归一三条回归断言。
- **[P1] 切片侧签名 3/4 死零**：parse3mfObjectXml 产物无 bbox/孔/悬垂，配对距离体积恒 1e-3 失去区分度、孔/悬垂恒 0 反而惩罚有孔模型 → 解析器补 bbox（mm 逐轴 min/max）+ 距离函数按「两侧都已知」的维归一化（切片侧标记 holesKnown/overhangKnown=false）。
- **[P1] 3mf 合法实例化被丢件**：engine3mf resolve 的 visited 裸 key（pathKey#objectId）把同一 object 的多 build item 引用（一盘 N 个相同件）第 2..N 份静默跳过 → key 加 transform（同 object 同变换=纯重复才跳过，环由 depth>16 兜底）；补实例化回归断言；Objects/*.model 条目补与主 spec 同款 32MB 解压护栏。
- **[P1] 多源单审批入库回填断链（v80 接缝）**：createSampleFromReservation 多源分支返回数组，调用方 `sample.id`=undefined 落盘、dispatcher 以 rec.sample.sampleId 为闸 → 多源单的 outcome/摆向/切片统计三路回填全哑 → 调用方记 sampleId（首条）+sampleIds 数组，dispatcher 成功/失败双闸按数组放行，trainingStore 三个 set*BySource 从 find 首条改 filter 全量命中（单源返回形状不变）；feature-labels-test 补多命中断言。
- **[P1] 保留期清理不识别数组形态**：cleanupExpiredUploads 只判 sourceFile.storedPath（对象形态），多源单源文件（STEP/STL 数十 MB×N）永不清 → 数组逐个 unlink。
- **[P1] PCA 混维 NaN 全灭**：sampleDims 直接 concat dna.vector（15/22/26 维代际混存），短行进协方差 undefined×…=NaN 污染全图 → 统一 26 维等宽补 NaN 交 pcaScatter 按列均值填补；pcaScatter 维度宽度改取全体最大 + Z 矩阵按 d 补齐；合法 0 值不再 `|| NaN` 当缺失（低悬垂件投影系统性偏移修复）；页面口径勘误（8 维→26 维指纹）。
- **[P1] 热力图 UTC+8 错位一天**：计数键截 createdAt 的 UTC 日期、格子键用本地零点的 toISOString（=本地日期-1）——整条日历右移一天、当天提单落「future」透明格 → 双端统一本地日历日，「本周」口径随之一致。
- **[P1] 放弃坞打不存在端点**：status-dock fetch `/api/dispatch/given-up`（端点不存在，每 30s 一个 404）→ 改拉 /api/dispatch/queue 的 givenUp 载荷；未登录访客空态改「登录后查看待办」（与「没有待办」区分）；qkReceipt 非 JSON 错误不再静默。
- **[P1] tier2 特征字段错配**：featureDeriveSafe 按 sample.model.features 取特征对象，预约记录的字段是 modelFeatures → tier2 派生特征（悬垂/接触/曲面/孔）恒空全体按中位数填补 → 两形态兼容。
- **P2 群**：列表 DTO 对数组 sourceFile 逐元素剥 storedPath（v62 收口对多源单失效的泄露面回补）；预约提交 10 处失败路径 removeUploads 改 `...srcFiles` 全量清临时文件；多模型 buffer/sliceBuf 建样后即释（12×80MB 峰值内存）；工程 3mf 内嵌参数作 baseline 加数值安全域钳制+布尔字符串归一（ironing/brim 此前 typeof 门恒不等、从未可采纳）；paramModelStore 仅 SyntaxError 才隔离（对齐 v62 口径，防瞬时 fs 错误抹掉 active 槽）+mtime 读缓存（每次提交全量 JSON.parse 热点）；tier2 剔除已驳回/已取消单（被否决参数不得当弱正样本）+行数封顶 800；>50MB 3mf 硬拦（超出探测上限不得按切片直通）+工程件探测 catch 旁路收紧（已判非切片后解析异常硬拦而非「按切片产物继续」）；OBJ 源文件提交口打回（三分支解析器皆不收、此前永远静默配不上对）；approve 预览 jgetT 超时真 abort 底层请求+单据拉取失败可见提示；viz 全局按钮锁豁免同步切换钮（主题/折叠/热力图开关 2.5s 内二击不再被吞）；多模型批量文件清单不再被首件预览整面板顶掉（mfPreview 子容器）；训练台 toast 支持多行。
- **已知取舍（记录在案）**：param-model/fit 同步训练阻塞事件循环 ~14s（reviewer/admin 门内，v61 已声明；现网样本量上来后避开打印高峰训练）；ridge 分支置信度 0.6 为族级先验、无逐单置信度（门控对 ridge 形同虚设，暂以文档披露）；tier2 增长靠 800 行封顶+读缓存缓解，rows 采样与 MLP 早停留 backlog。
- **部署**：2026-11-03 04:07 SFTP 上线现网（曼波令「全部部署落地」）——pm2 restart ↺26 online、/api/health 200 六机全连积压 0；收尾 ECONNRESET 为已知 sshd 频率保护误报，人工复核通过未重推。

### v83 · 2026-11-01 · 顶层归档 `c74cb5a` · feat

**AMS 手动同步（曼波反馈「ams 数据同步能力比较差」）+ 两台拓竹机 FAILED 残留清理记录**

- **能力**：拓竹机换料后料盘数据要等自然轮询才更新——给 client 加 `refreshPushAll()`（复用 bambu-link 的 pushall 指令触发机器全量重推，sequence 与其 initialMessage 同空间）；manager 聚合 `refreshAllAms()`（逐在线拓竹机发，闪铸 HTTP 轮询本就准实时跳过）；API `POST /api/printers/ams-sync`（登录即可）。
- **UI**：观察台提示行与审批台待批计数旁各加「🔄 AMS 同步」按钮——点击触发全机队重推，1~2 秒后自动刷新本页（料盘/温度/任务全量回流），转圈态防重。
- **运维记录**：H2D/X1C 机端 FAILED 残留远程清不动（clean_print_error/stop 全受理但不回落，本批固件行为），曼波物理处理后两台已恢复空闲/完成态；问题切片「下横梁 (2).3mf」相关两单已按令取消。
- 纯增量批；printer-control/dispatcher 回归全绿。

### v83 续 · AMS 同步 + 预约列表 DTO 裁剪 + 骨架屏（曼波反馈「审批台打开要等好久」）

- **实测定位**：/api/reservations 列表 218KB——每单拖完整 spatial（3D 标注坐标数组，列表页零消费）与 modelFeatures（体检快照，审批走 /fit）；内网 31ms 但远程访问即「半天」，且每 15s 重拉。
- **DTO 续刀**：列表裁掉 modelFeatures（undefined）与 spatial 坐标大字段（保留 tool/loadType 等标签摘要键供徽标）；详情 /:id 全量不变。
- **审批台渐进渲染**：待批先渲、近期单让出两帧再渲；首屏骨架屏（approve 3 卡/index 3 卡）。
- 纯后端 DTO+前端批；local-reservation 28/auth 17/precheck 11 项全绿。

### v83c · 2026-11-01 · 顶层归档 `c74cb5a` · perf

**预约列表 DTO 续刀（实测 224KB→87KB，-61%）**

- 字段占比分析（100 单模拟）：history 27KB / spatial 22KB / embeddedParams 12KB 为前三。
- 续刀：history 截最近 2 条（前端本来 slice(-2) 折叠显示）+ historyTruncated 计数；spatial 整个剔除（列表页零消费实锤——spatialLabel 只吃本地标注器回调）；embeddedParams.params 截前 6 键（列表只显示前 5 项）+ processParams 截前 12 键（前端显示前 10）。
- 详情端点 /:id 全量不变；「展开全部 N 条轨迹」时前端按需回详情拉（暂用本地已截数据+提示，全量轨迹看详情弹层）。
- 纯后端 DTO 批；local-reservation 28 项全绿。

### v83d · 2026-11-01 · 顶层归档 `c74cb5a` · ui

**审批台键盘快捷流（曼波令「继续迭代新便利交互功能设计」）**

- **J/K** = 待审批单上下选择（滚动跟随 + accent 高亮卡）；**E** = 直接打开选中单的审批框；Esc 关弹窗为 dialog 原生行为。输入框/下拉聚焦时自动豁免，修饰键组合不触发。
- 配套 CSS：`.kbd-active` 选中卡 accent 描边 + 左移 4px 浮起（打印品「抽出待办」的隐喻）。
- 审批人高频动作链从「滚找单 → 鼠标移到按钮 → 点击」缩到「J J E」三键。
- 纯前端批；语法检查过；测试口径不变。

### v84 · 2026-11-01 · 随本提交落地 · refactor

**移除阈值规则拟合与建议待审池（曼波令「应该是拟合选取规则而非定态规则，无必要就把这部分去掉」）**

- **定性**：train.html「🧪 从样本库拟合规则」产出的正是曼波 60 令前批评的「检测到某个值就触发规则」——单变量中位数差阈值规则（bbox_z≥3 → xyHoleComp=0 这类伪相关），与参数智能层（v60+，kNN/岭回归/MLP 三族 LOFO 竞技、连续映射）职责重叠且表达力差。
- **移除面**：①src/index.js 的 /api/training/rule-fit 与 /api/print/rule-suggestions* 五条路由；②ruleFitter.js 的 fitRules/lofoEvaluate（保留 median/expertOf——paramModel 消费依赖）；③train.html 治理卡的拟合按钮/待审池 UI/runRuleFit/loadSuggestions/decide；④feature-derive-test 相关断言。
- **保留面**：ruleSuggestions.js 服务本体（learning-loop-test 校验逻辑覆盖 + ops-test 备份播种依赖，纯 service 层无路由不构成行为面）；processRules 规则库与待审采纳语义不变（安全因果仍人工维护）。
- ONBOARDING 目录注更新。36 套口径不变全绿。

### v85 · 2026-11-01 · 随本提交落地 · feat

**生产首版参数模型拟合 + 训练数据质量诊断（曼波令「看样本库拟合一版，找训练框架不细致处继续迭代」）**

- **DNA 回填脚本**（scripts/backfill-dna.js）：预约单 STEP 需求链 5 条全部重算 DNA 回填（凹角最多 300 条/悬垂域 33 域——复杂件解析正常）；48 条 3mf 样本为切片导出件（无网格）如实跳过。reservationStore 导出受控 _saveForBackfill 通道。脚本体悟：裸跑 node 必须显式 dotenv（pm2 有、裸跑无）。
- **生产首版拟合**（fit 242s：52 样本 tier1 + 1 tier2、46 族、22 维特征 + MLP 满配）：**wallLoops → 案例推理上岗**（LOFO MAE 0.308 < 基线 0.404，-24%），其余 11 参数诚实回退。candidate 已入槽待曼波采纳。
- **诊断出四大框架缺口**（下批迭代方向）：
  ① **参数多样性塌缩**：51 条切片参数里 layerHeight 38/52=0.2、infillDensity 45/52=15、wallLoops 全 2-3——历史直通单多为低难度件+同一切片习惯，**y 值方差撑不起回归**（只有 3 条带 diff 的「专家显式覆盖」）。缺的不是模型是**有挑战性的标注样本**；
  ② **48/52 样本无真网格**（3mf 切片导出件）——源文件配对（v77 弹窗）上线后新单才有真几何，存量死数据如实跳过；
  ③ **outcome 与参数脱钩**：34 条「成功」但当时无 DNA/参数快照联动，成功原因不可归因；
  ④ **切片质量诊断缺位**：X1C FAILED（print_error 83902467）那单正是切片有问题——失败样本的「切片参数→失败码」归因链路未建（HMS/失败码已有采集，缺与参数快照的联合分析）。
- 36+1 套全绿（新增 dna-test）。

### v86 · 2026-11-01 · 随本提交落地 · feat

**自动分发模式 + 机型/耗材选择学习架构（曼波令「审批停了收到文件自动分发；机型和耗材选择的学习架构也完成；迭代耗材选择」）**

- **自动分发开关**（`DISPATCH_AUTO=true`，默认关）：提交后 setImmediate 走正式 `approveReservation`（完整语义：状态机/样本入库勾选/入队全生效），审批人记「自动分发」；失败自动回落人工审批通知。硬冲突/程序初审在提交链上游照拦——审批台降级为复核干预面板。
- **机型学习选择器**（machineLearning.js 新）：切片直通单无指定机时自动选机——①同型号优先（printerModelKey 归一）；②同型号多台按**历史成功率+最近使用**择优（从预约单 outcome 聚合）；③无同型号按品牌族降级（v65 口径）选历史最优机并标 lowConfidence。选择依据（basis）写入审批 comment 可审计。dispatch 加 `_receiptHoldHas` 访问器（持闸机过滤）。
- **耗材槽位选择器**：`chooseTrayForTask`——类型 exact/family 分级 + 颜色 redmean 距离惩罚 + **槽位历史成功率**（从审批 dispatch.tray 轨迹聚合）+ 余量加权（≤5% 防断料不选）；综合分排序输出依据。slotStatsFromRecords 从预约记录聚合学习信号。
- **诚实边界**：①机型学习是「统计择优」非深度模型（历史少时退化为唯一机直选）；②耗材选择沿用既有 materialMatch 口径加历史权重，颜色阈值与分发匹配层一致；③切片直通单跨型号降级仍标低置信（机端 preset 风险提示保留）。
- 测试：local-reservation 28/precheck 11/dispatcher/learning-loop/multi-model-match 全绿。

### v87 · 2026-11-01 · 随本提交落地 · ui

**审批台复核面板改造（曼波令「审批台改造为人工校对和审查已分配的窗口」——自动分发模式的配套 UI）**

- **三段复核视图**：①⏳ 待审批（自动分发下只出现「自动选机失败转人工」的单；开启时显示 🤖 提示条说明新流程）；②🖨 **进行中**（新增段：排队/打印中单据，改派【排队模型直投】/取消就地操作，打印中取消带停机确认）；③📜 最近处理。自动分发开关状态经 /api/print/policy 透出（autoDispatch 字段）驱动提示条。
- **补功能缺口**：approve 页此前引用 recoverGivenUp 但无定义（引用的是 index 页函数）——改派对话框（选机下拉/doRecover）移植补齐。
- 纯前端批；语法检查过；local-reservation 28 项全绿。

### v88 · 2026-11-01 · 随本提交落地 · feat

**学习链路深化：失败归因报告（曼波令「深化学习链路」——v85 诊断的缺口④落地）**

- **failureAttribution（paramModel.js 新）**：训练时同步统计失败样本「参数档 × 失败码」联合分布——按 failCode 分组，每组输出 sampleIds / 参数偏移（失败中位 vs 成功中位，top 可读）/ 几何 DNA 均值 / 涉及文件。**只统计不判罪**（样本量足够后才考虑把失败码当分类目标进模型权重）。
- **UI**：训练台参数智能层模型卡新增「☠ 失败归因」表（生效模型的 stats 透出）——「print_error 83902467 的失败样本，墙数失败中位 2 vs 成功中位 3.5」这类结论直接指下次切片方向。
- **修 bug**：paramDevs 取值表达式 Number(obj)[P] 括号错位（Number 包住整个对象再索引恒 undefined）——修正为 Number(obj[P])。
- 诚实边界：归因是描述性统计，样本 <2 条/失败码不输出；参数与失败码的因果性需对照实验验证。
- param-model-test 15 断言全绿（归因经 train stats 间接 + 直接导出双验证）。

### v89 · 2026-11-01 · 随本提交落地 · fix

**审查修复批（子代理第五轮回归抓出 1 P0/3 P1/4 P2——全部实锤修复）**

- **P0（旗舰断链）**：index.js 自动分发调用漏传 `{auto:true}` 第三参——切片 3mf 提交在自动审批时撞「仅对模型直投有效」闸静默回退人工，v86 机型学习选择器整体不可达。修复 + autoDispatch→选机→入队链补端到端断言（P0 修复确认/选机/闸豁免三查）。
- **P1×3**：①学习选机候选补 stateStale 过滤（幽灵空闲——断电残留「空闲」态的机器被写死指定后分发静默滞留）；②machineStats 失败统计口径改扫 history 全量备注（「打印失败重排」「分发失败」落排队中非已取消，旧口径 fail 恒 0→成功率恒 100% 虚假信号）；③chooseTrayForTask 的 task.colorHex 不存在（buildLocalTask 只有色名）→ colorDist 入参修正。
- **P2×4**：approve.html resPolicy.data 恒 undefined（裸 fetch 无 {ok,data} 形态——自动分发提示条永不显示）；receiptHold 键型归一（holdQueue/releaseHold 统一 Number——运维置闸字符串键对匹配层数值查询不可见）；品牌兜底 'Bambu Lab' 硬编码改按扩展名推导（gcode 系兜闪铸机型）；autoBasis/lowConfidence 并入 pref 持久化（prefNote+setReview.dispatch——「为什么选这台」可审计落地）。
- 附带：slotStatsFromRecords 遍历 dispatch.trays 多耗材主路径 + tray 旧形态双兼容。
- 全量 37 套全绿。

### v89 续 · 2026-11-01 · 随本提交落地 · feat（追加：durationBias 空对象修正——老单 est 全空时透出 actualMedian+actualOnly 标记而非空对象，新单积累 est 后自动出校准系数）

**分发学习器 v2：从计数器到真统计模型（曼波问「分发学习逻辑有没有深化空间」——诊断+深化一并落地）**

- **信号审计结论**：机型/耗材选择器此前只是计数器；真正的金矿是 **54 条完成单的实际时长**（history 时间差可算）而 estMinutes 全空（老单未采集）——「哪台机打哪类件快」从未被量化。
- **dispatchStats 实时回填**（dispatcher completeTask）：每单完成落 {printer, printerModel, material, estMinutes, actualMinutes, volumeCm3, triangles}——机×料×几何→时长的原始数据从现在起逐单积累。
- **存量回填**（scripts/backfill-dispatch-stats.js）：54 条完成单从 history 时间差补算实际时长全部回填（H2D 最长 336min、A1mini 12min 等）。
- **dispatchLearning.js（新）**：①时长校准 bias（按机 est/actual 中位比——同一切片预估在不同机偏差 30%+，校准后 ETA 才真）；②机×料时长矩阵；③速度推荐（给定体积/材料，候选机预期时长排名，同体积量级优先采样）；④排队等待中位数（负载视角）。全部纯读预约记录零新存储，policy 端点透出 durationBias。
- **诚实边界**：速度推荐需同机 ≥2 样本才分体积量级（n=1 时全机中位）；材料维度样本少（多数单 material 空待新单积累）；「排队等待」目前全 0（历史单秒排），自动分发后等待时间会拉开——那个信号才有分析价值。
- dispatcher 回归全绿。

### v90 · 2026-11-01 · 随本提交落地 · feat

**时长校准系数落地：est 提取双修复 + 35 条存量回填（分发学习器 v2 数据闭环补完）**

- **estMinutes 提取两处修复**：①extractRawParams 的 headText 无条件采集——project_settings 优先分支曾把 headText 留空（estMinutes 在 gcode 头部不在 config 里，20h43m 实案）；②parseEstimatedMinutes 补 Bambu Studio 风味「; total estimated time: 20h 42m 57s」（原 PrusaSlicer 正则咬不住新导出格式）。
- **35 条存量完成单 est 回填**（3mf 在档可解析的；18 条 gcode/闪铸件跳过）——durationBias 立即出真校准系数：H2D bias 1.01（预估极准）、X1C bias 0.96、P1S 待更多样本。闪铸 A5P est 均空（FlashPrint 不写预估）actualOnly。
- 学习闭环意义：自动切片后的预估 × 按机校准系数 = 精确 ETA——队列时间带与「哪台机打这单快」的速度推荐从此有真基准。
- 37 套全绿（learning-loop/param-fit 回归过）。

### v91 · 2026-11-04 · 随本提交落地 · feat

**审批台升级全量单据管理台：单据总览 + 分页查询 API + 复刻血缘（曼波令「所有记录的统一管理界面，最全最大量的打印单据管理窗口」）**

- **前端（public/approve.html，+289/-21）**：「最近处理（只读，最近 20 条）」卡升级为「🗂 单据总览」——服务端分页（20/50/100 每页切换+页码控件）、7 状态筛选 chips（全部/待审批/已通过/已驳回/已取消/排队中/打印中）、关键词搜索（回车触发，匹配单号/发起人/文件名）；表格列扩展（机位 assignedPrinter||printer、需求列修正 materialType×color×quantity——旧列「?」是字段没取对）；行内操作按权限显隐：详情弹层（拉 /:id 全量+完整 history 时间线）、复刻对话框（颜色/份数/目标机可覆盖，POST /reprint 成功提示新单号）、取消（confirm，打印中会下发停机）；血缘徽标「复刻自 Rxxx」；15s 轮询带当前参数刷新不跳页；后端未就绪时 legacy 数组内存分页兜底自动降级。待审批/进行中两段与审批动线零改动。行为级自测揪出并修复 2 个真 bug（排序比较器作用域 ReferenceError、页码未对齐服务端回显）。
- **分页查询 API（index.js / reservationStore.js）**：GET /api/reservations 带任一分页/过滤参数（page/pageSize/status/q/from/to/sort）走 `store.query()` 返回 `{records, total, page, pageSize}`（total=过滤后总数、page/pageSize 回显钳后有效值）；不带参保持旧数组形态（index.html/status.html 零破坏）。过滤/排序/分页收口存储层：status 白名单（config.status 外忽略）、q 三字段大小写不敏感模糊（空串视为未提供）、from/to 闭区间（非法日期忽略该侧）、createdAt 双向排序（拷贝排序不污染缓存）、page<1 归 1/pageSize 钳 1..200。slim DTO 裁剪逻辑提成 `slimReservation()` 两分支共用；路由层 `normalizeQueryValue` 归一 express 多值数组参数（q=a&q=b 静默降级漏洞，hy3-verifier P1）。
- **复刻血缘（reservation.js / reservationStore.js）**：reprintReservation 新单携带 `sourceRecordId`（create 白名单透传持久化+返回值兜底双保险）；源单追加「被复刻为新单 Rxxx」轨迹（新增 store.appendHistory 不流转状态记档方法）；返回浅拷贝防 store.get 缓存引用外泄。链式复刻血缘指向直接源单。
- **审查与修复**：hy3-verifier 只读核查无 P0——P1×3 全修（数组参数归一+防御测试、sourceRecordId 持久化断言守住 create 白名单回归点、路由端到端盲区以数组防御测试覆盖）；P2×3 全修（acknowledgeReceipt 魔法数 200→HISTORY_CAP、reprint 过时注释更正、防御式 appendHistory 加 try/catch 收敛并发删除冒泡）。cross-check 异源复核（deepseek）实锤 **B3 reprint 越权面**——后端仅 requireUser 与前端「终态且本人||reviewer」显隐不一致，任何登录用户可 API 直调复刻任意状态/任意人的单：修复=reprint 路由补 assertCanManage + 终态校验（REPRINT_ALLOWED_STATUSES=已完成/已取消，与前端 canReprint 清单对齐，测试锚死两处不漂移）；另修 A1（copyFile 半途失败留半截文件孤儿——unlink 与其它分支对齐）、D2（越界页收口后补重拉免空表等下轮自愈）、F1（legacy 兜底排序 localeCompare→getTime 数值语义与后端对齐）。
- **测试**：新增 reservation-query-test（27 项：分页切片/翻页不重叠/末页/越界页/钳制/默认值/status 白名单/q 三字段/from-to 边界/sort 双向/血缘透传/数组参数防御）+ reprint-lineage-test（6 项：血缘指向/独立副本/源单轨迹/分字段隔离/链式语义/端点权限契约）；40 套 stub 全绿（逐套退出码 0）。
- **架构注**：本批为多工位并行开发批——卡B（workbuddy 二线）复刻血缘、卡A（trae-cn 攻坚，重派自限额的 bigmodel 主力池）分页 API、卡C（workbuddy 二线）前端总览；主会话合并 + hy3-verifier 核查 + cross-check 异源复核。

### v91 续 · 2026-11-04 · 随本提交落地 · fix（曼波反馈「审批台迭代怎么没有自动分发」）

**复刻链路接入自动分发：复刻新单不再卡待审批池**

- **诊断**：自动分发 UI（提示条/开关）都在且线上 `autoDispatch=true` 开启——缺口是**复刻端点**：v85 提交链有「autoDispatch 开启→提交即 setImmediate 自动 approveReservation({auto:true}) 入队」分支，而复刻（2026-10-08 上线，早于自动分发）生成新单后只 notifyReviewers 落待审批。审批职能已停的模式下复刻单永远干等审批——v91 把复刻搬进管理台动线后才显形。
- **修复（index.js reprint 路由）**：镜像提交链语义——autoDispatch 开启时 setImmediate 自动通过（`{auto:true}` 触发切片闸豁免+机型学习选机，v88 P0 教训防漏传），通过失败转人工通知审批人，窗口期用户取消属良性竞态不再通知；人工模式（开关关）才 notifyReviewers。审批备注记「自动分发（审批复核制）·复刻」，日志带「复刻自 Rxxx」可审计。
- **前端（approve.html）**：复刻对话框文案按 `__autoDispatch` 自适应（「重新走审批流」→「提交后自动入队打印」）；成功提示「等待审批」→「🤖 自动分发入队中」；刷新延迟 800ms 留出异步入队窗口。
- **测试**：reprint-lineage-test 新增「复刻链路接入自动分发」静态契约锚（7 项）——锚死路由判 autoDispatch 开关、必须传 {auto:true}、setImmediate 异步、notifyReviewers 只在 catch 兜底与 else 人工分支出现；40 套全绿 exit=0。

### v92 · 2026-11-05 · 随本提交落地 · fix

**全量审查收口批：memorizeFit 死链退役 + npm test 三口径归一（2026-11-04 深夜曼波令 qianli 全项目群全量审查，bambu 域 3×P1 本批收口）**

- **P1 memorizeFit 死链（train.html）**：「🧠 把 N 项差异记忆为规则候选」按钮调用 `POST /api/print/rule-suggestions`，该路由已随 v84 待审池退役删除——DEVLOG v84「待审池自 v62 清理后已无前端生产者」论断被推翻，memorizeFit 就是漏网的前端生产者，点击即 404 静默坏死。修复：按钮 + memorizeFit 函数 + FIT 状态变量整体退役；拟合度条保留纯展示语义（差异项=人工比对参考，样本积累由训练工房标注承接），注释同步更新。
- **P1 npm test 链漏挂**：reprint-lineage-test / multi-model-match-test 只进 push.js 闸门自动发现（40 套），`npm test` 手工链只有 38 套——ONBOARDING §2.3「npm test 全绿才能部署」给的是假信心，最核心回归锚（REPRINT_ALLOWED_STATUSES 不漂移 / auto:true 不漏传）在日常命令里根本不执行。根治：新增 `scripts/run-tests.js`（与 push.js 测试闸门同源自动发现 `test/*-test.js`），`npm test` 指向它——38/39/40 三套口径永久归一，以后新增测试零登记成本。
- **文档口径**：README §测试 / ONBOARDING §2.3、§3 套数表述改为「自动发现（与 push.js 闸门同源）」。
- **测试**：npm test（新 runner）40 套全绿 exit=0。
- **关联**：同批全量审查本仓 P2×9（dispatchLearning null-est 中位数污染/queueWait 首轨迹/backfill printerModel 语义污染/receiptHold 恢复键归一/DM 静默闸缺口等）另批收口；v85→v91续 七版本随本批一并归档入顶层 git。
## v93 · 2026-11-05 · 74754f0 · fix

**全量审查 P2×12 收口批 + dispatchLearning 首个专属测试（同批全量审查 bambu 域 P2 清单，dev-worker-b 完成后平台 502 中断，主线逐项验收确认 12/12 落地）**

- **dispatchLearning 统计三修**：①durationBias 的 null-est 不再当 0 混入中位数（老单/回填单混合时 estMedian 被拉低）；②queueWait 取紧邻「打印中」的排队轨迹（旧口径取首个排队轨迹，失败重排单等待含重试+冷却虚高）；③recommendBySpeed 的 basis 文案按实际采样路径给（退回全机池时不再误称同体积量级）。
- **backfill-dispatch-stats printerModel 口径统一**：回填侧旧写 assignedPrinter（名字）与实时回填 printer.model（型号）同名异义——回填改为按登记打印机反查型号，查不到留空不猜。
- **paramModel failureAttribution dnaMean**：以规则库当前 DNA 维度为准对齐（旧以首样本长度为基准，ragged vector 静默缺位/越界），不符样本跳过并计数、逐维无值输出 null 诚实可见；rowsById 死代码删除。
- **dispatcher receiptHold 恢复路径键归一**：旧 state 遗留字符串键恢复时 Number 归一——v88 修复的复活路径关闭。
- **notifyApplicantDm 补晚间静默闸**：完成/失败/取消 DM 接 gatePayload（notifyReviewers 同款），凌晨完成卡不再直发惊醒申请人。
- **reprint 服务层终态门槛**：REPRINT_ALLOWED_STATUSES 校验下沉服务层（原仅路由层，测试/其它调用方可绕过），防御纵深。
- **store.query 排序 NaN 兜底**：createdAt 非法记录 Number.isFinite 兜底 0，不炸不乱序。
- **backup.js**：rule-suggestions.json 备份项移除（v84 待审池退役残留）。
- **printer/client.js**：bambu-link mqtt.connect 显式 connectTimeout 10s（吃库默认 30s 收敛口径）。
- **新增测试**：test/dispatch-learning-test.js（12 项：null-est 剔除/queueWait 紧邻轨迹/basis 文案/recommend 结构）——dispatchLearning 此前零专属覆盖；test/reservation-dm-quiet-test.js（DM 静默闸）；reprint-lineage-test 补服务层终态拒绝断言。npm test 全绿（41 套+）。
### v94 · 2026-11-05 · 顶层归档 `c088c80` · fix（补记——提交说明占用 v94 而 DEVLOG 段漏记）

**自动分发选机死路修复 + 无法打印时申请人飞书回执**

- v85 学习选机在「无同型号机」时 choice.name=null 降级选中注定被机型硬校验拒掉的机器（A1mini 选机→硬校验拦→静默转人工），申请人只看到单据卡待审批——改为带结构化原因（autoPickFail {kind:'noSameModel'}）抛错，由提交链播报给申请人（v88 P0「新功能必须带端到端断言」教训的延伸收口）。
- 自动分发选机整体不可达（候选机队空）时申请人收飞书 DM 回执说明原因（kind:'noCandidate' 同通道）。

## v95 · 2026-11-06 · c1ef78f · fix

**gcode 机型指纹提取 P0 修复：跨品牌误派废件（R20261106-001 实案）——拓竹 H2D 切片被派给闪铸 A5P 在打**

- **事故链**：陈夏菲 17:47 OrcaSlicer 按 H2D 0.4 切片（printer_model = Bambu Lab H2D）17:48 提交（autoDispatch 链 dispatch.auto=true）→ 审批链 v85 学习选机 embeddedParams.machineModel=null（纯 .gcode 无任何指纹提取）→ v88 P2「品牌兜底」按扩展名「.gcode=闪铸」瞎兜 → chooseMachineForSliced('Flashforge Adventurer 5M Pro') 选 A5P（当时 H2D 持闸等取件不可选）→ 机型硬校验「无内嵌机型跳过」第三道闸同失效 → A5P 开打 H2D gcode（跨品牌废件）。三道闸同时失效的根因都是「.gcode 没有指纹」。
- **修复①（slicerExtract.extractGcodeMeta）**：.gcode 头部 4KB 提取 `; printer_model` + `total estimated time`（复用 parseEstimatedMinutes mBbl 分支）；无指纹返回 null（调用方 fail-closed）。
- **修复②（index.js 提交路由）**：纯 .gcode 分支补 embeddedParams={source:'gcode', machineModel, estMinutes}——程序初审（precheckSlicedSubmission）、提交时指定机品牌校验、学习选机、机型硬校验四条链全部恢复生效。
- **修复③（reservation.js 学习选机 fail-closed）**：无指纹切片件不再按扩展名猜品牌——抛 autoPickFail {kind:'noMachineModel'} 转人工审批指定。v88「品牌兜底」兜法废弃。
- **修复④（reprintReservation）**：复刻时对刚复制的文件现场提取指纹（3mf→extractFrom3mf / gcode→extractGcodeMeta），源单无指纹的复刻单也带真机型——否则人工指定拓竹机会被 brandForFile 扩展名兜底误拒（曼波实发时踩中）；顺手修复刻 isSliced 口径漏 gcode（.gcode 复刻单被误跑需求链 applyRules）。
- **测试**：test/stub-test-gcode-meta.js 三断言（拓竹头部提取+无指纹 null+4KB 截断窗口外不误读）；npm test 自动发现 42 套全绿。
- **教训**：「.gcode=闪铸」的扩展名假设在 Orca/拓竹直出 .gcode 的现实下不成立——品牌/机型的唯一权威是文件内嵌指纹，拿不到指纹就 fail-closed 转人工，绝不猜。

## v96 · 2026-11-06 · c1ef78f · feat

**切片件机型锁定全链（曼波令「交切片文件锁死机型选择」）+ 纯 gcode 收口（拓竹拒/闪铸留）**

- **机型锁定（五层闭环）**：①config.machineCompatGroups 互打白名单（canon key 组，**默认空=严格同型号**，真机实证兼容才登记）；②printerModelKey.modelCompatible 唯一判定口径（同型号或组内互认，前后端同逻辑）；③新端点 POST /api/print/probe-model——选文件即提内嵌机型+回「允许机名单」，兼容组逻辑只活后端前端零机型判断；④预约台前端：切片件不再隐藏机型栏（2026-10-28 旧口径退役），选文件当场识别机型并锁 datalist、提交前兜底校验、无指纹提示转人工；⑤提交路由机型校验前移（指定机+指纹不匹配当场打回）+ 审批链无指纹切片件 fail-closed 拦截（扩展名猜品牌时代终结）。
- **纯 gcode 全封（曼波终裁）**：纯 .gcode/.gx/.g 提交口一律拒收（不再分拓竹/闪铸——纯刀轨无网格/参数配对进不了训练回路，且拓竹机 project_file 对裸 gcode 秒 FAILED 84033581 两种 param 形态实拒）；probe 端点对纯 gcode 直接拒；复刻链纯 gcode 存量单一律拒。两品牌切片产物统一 .gcode.3mf——闪铸分发链从 3mf 提取内嵌 gcode 照旧直发（曼波实件验证 extractFrom3mf 对闪铸 3mf 提出 machineModel=Flashforge Adventurer 5M Pro）。
- **闪铸 .gcode.3mf 认知修正（曼波实件纠正）**：闪铸切片器导出同为 .gcode.3mf——品牌区分不能靠扩展名，extractFrom3mf 对闪铸件同样提出 machineModel=Flashforge Adventurer 5M Pro（project_settings XML，曼波实件验证）→ 机型锁定链对闪铸件天然生效。前端文案修正「.3mf=切片直通(拓竹/闪铸皆可,机型按指纹锁定)」。实件入 fixture（test/fixtures/flashforge-sample.gcode.3mf）做永久回归。
- **当日事故回顾（R20261106-001）**：陈夏菲 OrcaSlicer 按 H2D 切纯 .gcode 直通单 → 学习选机按「.gcode=闪铸」扩展名兜底派给闪铸 A5P → 跨品牌废件（A5P 打完一遍后机端自动重打，远程停机失败——闪铸 5.1.9 拒远程暂停）；H2D 试发同单 84033581 FAILED 后全指令免疫挂死（断电重启解）。v95 的 gcode 指纹提取（256KB 窗口）与 fail-closed 选机保留有效。
- **测试**：stub-test-model-lock 七断言（同型号/跨型号拒/互打组/probe 锚/纯 gcode 三处锚/闪铸实件指纹）；存量 fixture 补指纹适配 fail-closed；npm test 全绿。

> 以下 v97~v125c 条目为 2026-11-22 git 体检批补录重建（条目本体漏记，自顶层归档提交与头部指针链重建）——曼波令补全。

## v97 · 2026-11-06 · c1ef78f · fix

**切片喷嘴/告警闸——喷嘴直径 vs 机队实装三道硬闸 + slice_info 告警红标**

- 喷嘴直径三道硬闸：提交初审 blocked 400 / 学习选机 fail-closed / 审批指定硬校验。
- slice_info `<warning>` 告警建议级红标（曼波裁决：直径硬拦+警告红标；1000C001 热床/1000C002 喷嘴硬度在昨晚成功件同样携带照打成功的实证，不拦）。
- nozzle_diameters/warnings 提取（error_code 空格形态实锤）；机端实装口径解析：H2D 双喷头走 device.nozzle.info、单喷头走 print.nozzle_diameter。
- probe-model/预约台/审批台红标透出。43 套全绿。
- 实案：R20261106-008/-009 0.2 喷嘴件落 0.4 实装 H2D，机端秒 FAILED 83902535 且无状态回报→幽灵占用→正确件 R-010 无同型号机可选转人工。

## v98 · 2026-11-06 · c1ef78f · fix

**切片栏锁死+颜色分发/降级（曼波令「切片提交只留颜色可指定」）**

- 提交口材料随文件内嵌锁定、份数固定 1（多份=切片器排盘或复刻）；probe-model 带用料清单。
- 前端机端实时色板点选：只显示锁定机型机队 AMS/外挂当前装料，料位不可得回退自由输入 fail-open；colors 端点带色名↔RGB 表。
- autoMapEntry 用户色优先（仅 hex 通道，首条用料生效，多色件其余随文件）+ 色差超阈值自动降级最近色槽（日志逐条+单据轨迹记一次）；prefTrays 指定即权威不受色映射影响。
- 随批修复 verifier 抓到的 v96 遗留 P0：提交口机型锁死引用未声明变量恒真（工程件内嵌作者机型被误锁），改 isSlicedFinal 口径只锁切片直通件；P1 切回模型直投未释放表单锁死。44 套全绿。

## v99 · 2026-11-08 · c1ef78f · fix

**排队池修复+取件回执全民化（曼波令「根据今天这情况把排队池机制修好，允许所有人确认取件」）**

- 实案：R-011 取件闸挂 H2D → 同型号新单提交即「无可用机」转人工散伙（R20261107-001/002）。
- ①选机排队语义：持闸机不再隐身，有空机优先空机、全是持闸机时选持闸机入队排队（闸摘后现有滞留匹配自动开打），选机依据注明排队。
- ②取件闸 TTL 自动放行：DISPATCH_RECEIPT_TTL_HOURS（默认 24h，0=关）超时摘闸+触发匹配+单据轨迹提醒确认台板（人工置闸 manual-* 豁免），receiptHoldAt 计时源随档持久化、旧档兼容按 now 起算。
- ③确认取件全民化：后端 receipt 端点解除本人/reviewer 限制（登录即可，回执人如实记录）+ 前端按钮对所有人可见。
- ④指定机持闸时日志从「不可用滞留等待人工」改「等待取件回执放行——排队中」。45 套全绿。

## v100 · 2026-11-08 · 73b7b99 · fix

**工程3mf分发闸——A面.3mf 误派实案收口**

- 现场切片触发条件补工程 3mf（v64 引擎分支本来就支持，触发只认 stl/step 后缀漏接）。
- 直通上传前 hasSlicedGcode fail-closed：确定无刀轨才拦、读不出保持旧行为；首版没 catch 让桩假 buffer 炸冒烟 39/40 被部署闸拦下修正。
- noRetry 确定性失败快速终局。

## v101 · 2026-11-08 · 057cb93 · fix

**P0 修复——选机裸变量 ReferenceError（v97 引入）**

- 选机调用裸变量 `embeddedParams` ReferenceError：v97 起所有「切片件自动选机」单全部打回转人工（R20261108-001 实案揪出；A面×2 当时的「无可用机」系误诊，实为同一 bug；R-011 未炸因人工指定机路径不走此分支；v99 持闸排队优化随之失效一并修复）。回归锚入测试。

## v102 · 2026-11-08 · b6b4416 · fix

**同耗材降级硬规矩 + reconcileLostAck 幽灵互换（双幽灵锁死实案收口）**

- 曼波令：autoMapEntry 材料 unknown/不匹配不再瞎配任意槽（原空 want 走 pick 跳材料过滤摸 trays[0]=跨耗材暗道）统一回落 AMS0·0+告警。
- 颜色降级文案带材料上下文「材料 X 内匹配，未跨耗材」。
- reconcileLostAck 阶段1 幽灵在册互换：机端实况与在册不符且与队列任务匹配=强信号——R20261108-002/-003 双幽灵锁死实案收口，林心怡三单同件+X1C 重启后 WiFi 抖（重连 6 次）开打 ack 超时频发为诱因。

## v103 · 2026-11-09 · 263d36b · fix

**幽灵互换补回队——verifier P1 收口**

- v102 阶段1 摘幽灵只写 DB=QUEUED 未推回内存队列致引擎失踪，补 queue.push+enqueuedAt 排队尾。

## v104 · 2026-11-09 · 1f82e3e · ui

**提交预约悬浮按钮常驻预约页**

- 原滚出视口才出现，曼波令改常驻。

## v105 · 2026-11-09 · 7776a2c · fix

**选机排队语义修正——陈同学白等 4h45m 实案**

- 陈夏菲光轴垫高件卡审批 4h45m 实案：v99 的「有空闲机优先空机」全局取舍把持闸的同型号 H2D 挤出局（R-001 打完等取件+四台异型号空闲）→「无同型号机」误报转人工。
- 改全候选传选机器带 held 标记，同型号内无闸优先→成功率→最近使用，仅持闸机时照选并注明排队；修复后该场景 13:06 闸摘即自动开打。
- 回归断言还原实案场景，7 断言全绿。

## v106 · 2026-11-09 · b37c33d · ui

**时间显示时区修复**

- approve/index 两页 8 处 UTC 裸串直显改 `fmtLocalTime` 本地时区格式化；头部指针补录于 2026-11-12 文档巡检批。

## v107 · 2026-11-14 · a3196e6 · feat

**训练库清洗批**

- quality 四档体系（clean/quarantine/humanFactor/excluded 打标不删数据）+ setOutcome 回填 machine（60/60 全空根治）+ dumpJsonl 过滤 excluded + 工程 3mf 入库拒收闸。
- 一次性清洗脚本，60 样本体检：3 excluded / 4 humanFactor / 11 quarantine / 42 clean（备份 bak-audit-20261114 可回滚）。

## v108 · 2026-11-14 · d99fe1a · ui

**源文件配对弹窗主次重排（原主次颠倒 0 单配对实案）**

- 选源文件升主按钮（推荐）、跳过降级写明「特征降级为时长估计」代价——原「没有，直接提交」被当确认按钮顺路点掉。

## v109 · 2026-11-14 · a7cbea5 · fix

**主上传框多选分流**

- 3mf+STEP 同选 files[1] 静默丢弃实案修复：multiple+splitFileSelection 按扩展名分流源文件配对+丢弃可见化。

## v110 · 2026-11-14 · 19f0418 · fix

**P0——renderSourceFileBar 误清空刚选源文件（全库 0 单配对真根因）**

- 首行误调 clearSourceFile 清空刚选源文件：弹窗交 STEP 路径上线起 100% 丢失，改仅重绘 DOM。
- 曼波三段证词逐轮收窄断案 + 后端本地隔离 curl 双文件 multipart 实证无罪。

## v111 · 2026-11-15 · 76bdb47 · feat

**源文件名称对账模块**

- 曼波令「切片名=本体_材料_时长，源文件往往只差后缀」：切片名剥「_材料_时长」尾（材料段限 26 词词表防本体大写尾误剥如 Poop-Bucket-Plain-H-Series）vs 源文件主体名对照，对上放行、对不上弹确认框（交错了重新选/确认就是对上）。
- 多模型兼容=多源任一 match 即整体放行（一盘多件源名与切片命名不同正常，几何指纹配对为主判定）；双路径接线（配对弹窗 change+主框多选分流）。
- 数据作废裁决=存量 STEP 无、gcode-estimate 特征维持现状靠新交件积累。6 断言从 html 抽函数真身 eval 跑历史真名集全绿。

## v112 · 2026-11-16 · ed63371 · feat

**存储熔断——553 自动熔断停派（曼波批准落地）**

- client 上传 553+sdcard=false 带 storageOffline 标记（复用热修51 诊断）+ dispatcher catch 识别 → storageHold 熔断该机停派（内存态不持久化，重启即清）+ 任务回队列不计数 + notifyApplicantDm 申请人告知 + plaza 记账；matchPrinter 过滤熔断机（指定机滞留同样生效）。
- sweepStorageHold 每 10 分钟检测 sdcard 恢复自动解除+触发匹配恢复滞留任务（U 盘插回热挂载/重启重挂载两种恢复皆兜）。
- 实战：H2D 11-15 U 盘被拔两单 553——008 已恢复打印中（上传 2084KB 0.6s 553 消失）、002 已回队列等闸。3 断言+冒烟全绿。

## v113 · 2026-11-19 · eef0883 · feat

**忙机排队——同型号打印中选它入队排队不转人工**

- 曼波令（R20261119-003 实案：P1S 在打陈夏菲自己的 001，同型号唯一但候选空误报转人工）。
- 就绪度排序 ready>held>busy + storageHold 熔断排除 + 忙机滞留友好日志；下游复用取件闸/滞留/queue-sweep 零新状态。
- 排队语义演进链 v99→v105→v112→v113：同型号全生命周期（空闲/持闸/打印中/熔断恢复）自动排队，仅「机队无此型号/全部失联」转人工。8+3+12 断言+冒烟全绿。

## v114 · 2026-11-19 · 2cf5d25 · ui

**审批台排队池**

- 新增「⏳ 排队池」段（待审批/进行中之间，无排队单自动隐藏）：队列任务 × 机队实况 × 占用闸三源 join 每单显示等待原因（打印中剩余分钟/等取件回执提示谁都能点确认/存储熔断插盘恢复/已就绪/失联忙）。
- /api/dispatch/queue 补 storageHold 透出；曼波确认的「P1S 已完成也不分发（取件闸拦）」语义在 UI 显式化。

## v115 · 2026-11-19 · 153f3d2 · ui

**状态显示态区分——等取件黄标与空闲分家**

- 「等取件」黄标📦与空闲/已完成可接单分家（曼波令全量表述审查）：manager.getApiStates 派生 displayStatus（status∈空闲/已完成+receiptHold 挂闸→等取件；状态机本体不动）+ 观察台徽章/预约页机队坞/审批台改派下拉三处表述接线。
- 实时性说明=观察台 5s/审批台 15s 轮询后端事件驱动秒级，瓶颈在语义混不在轮询。冒烟全绿。

## v116 · 2026-11-19 · d9bc69e · feat

**打印机报错群播（曼波令「任何打印机报错都往 3D 打印群发一份报告」）**

- sendFailureReport 报告卡（黄头：机器/原因/fail_reason/print_error/HMS 尾条/单据/处置指引）→ bot.alertWebhookUrl（新 env 键 PRINTER_ALERT_WEBHOOK_URL 缺省回落 BOT_WEBHOOK_URL）。
- 绕过 announce 群播关闭空壳（运维信号直接发不走静默积压）；同机同因 30 分钟节流。
- failTask 统一出口（机端故障/幽灵失败/stale 异常三源）+ v112 熔断分支双接线，人因终止不报（手动停的不喊群）。3 断言+冒烟全绿。

## v117 · 2026-11-19 · c70f790 · docs

**3D 打印群钩子（PRINTER_ALERT_WEBHOOK_URL 真值落地）**

- PRINTER_ALERT_WEBHOOK_URL 落地（92a168c3，曼波提供）+ 测试卡验证真通，报错群播不再回落机械组。
- 同批 docs/learning-loop-next-20261119.md 学习链路审查+五抓手迭代设计稿（quality 滤波/真网格重提取/ETA 校准/口径拆分/槽位通电，待拍板）。
- 注：归档提交消息自称 v116b，DEVLOG 补录时定版 v117。

## v118 · 2026-11-19 · 4fe0e18 · fix

**A1mini Access Code 轮换同步（与 v119 同批部署归档）**

- 1cedce8b 曼波机端截图，Not authorized 修复——已连一次仍闪断待观察。

## v119 · 2026-11-19 · 4fe0e18 · fix

**FAILED 挂态机并入忙机排队（曼波令「口子补上」）**

- H2D R20261119-007 实案：同型号唯一卡 FAILED 挂态转人工。
- reservation busySame 并入「故障+gcodeState=FAILED」机（排除失联/熔断）+ dispatcher 指定机滞留友好日志「等待重启恢复后自动开打」。
- 排队语义链 v99→v105→v112→v113→v119 同型号五态全覆盖，仅「机队无型号/全失联」转人工。回归断言+冒烟全绿。

## v120 · 2026-11-20 · 99ab80f · chore

**测试闸门收编（全量体检 P1）**

- 10 个 stub-test-* 命名不在自动发现（endsWith 咬不到），v105/v112/v116 核心回归锚闸门外裸奔；改名收编 43→53 套。
- 接入即抓两处过期锚（v110 三态口径/v113 窗口）——闸门价值实证。
- 同批全量体检（生产面+代码面）待优化清单落 docs/learning-loop-next-20261119.md 扩展。

## v121 · 2026-11-20 · 0628b0f · feat

**学习链路抓手①③落地——学习信号首次真正用起来**

- quality 滤波入训 listForTraining（仅 clean，18 条隔离样本摘出）+ POST /api/training/samples/:id/quality 端点。
- durationBias 接排队池 ETA（/api/dispatch/queue 透出机×料校准系数，approve.html 按机校准剩余分钟）。53 套 514 断言全绿。

## v122 · 2026-11-20 · 0628b0f · chore

**P2/P3 机械清理（全量体检清单推进完成）**

- .env.example 补 18 键（逐键 grep 核对）+ 三页 esc/fmtLocalTime/startPolling 抽 public/common.js（-60 行）+ scripts/archive 与 docs/archive 归档 + 退役口径修正 + plaza appToken/tableId 默认密钥出代码。工位完成主线验收。

## v123 · 2026-11-20 · 3f91807 · fix

**审查 P0 收口 + v113-v122 用户可见变化同步三文档**

- calibratedEta 函数定义补齐（v121 遗漏致审批台三段渲染 ReferenceError 被 catch 吞）+ plaza token 真值出 example+轮换提醒 + 注释口径修正 + ETA 回归锚。
- 同批文档同步 README×7/USER-GUIDE×7/ONBOARDING×6（v113-v122 用户可见变化全覆盖）。

## v124 · 2026-11-20 · bf63010 · feat

**AMS 特种槽位隔离 + 提单特种耗材开关（曼波令）**

- 曼波令「特种耗材可由打印人指定选哪个槽，默认关，观察台选择哪个槽隔离在自动分发系统外只能手动指定」。
- ①specialSlotsStore JSON 持久化 + 观察台机队卡每槽 🧪 toggle（admin）+ 分发全链排除（buildAmsMapping 自动映射/amsCoversColors/precheck 料位初审三处，getApiStates 透出 specialSlots）。
- ②预约台特种耗材面板（默认关仅切片件显示）：勾选展开槽选器（特种槽排前带 🧪）→ prefTray 纯槽名随单 → approve 链申请人预存为准审批可覆盖 → buildAmsMapping 指定即权威。
- 契约修正=multipart 文本字段是纯字符串（工位实测）。4 断言+53 套闸门全绿。

## v124b · 2026-11-20 · e9be2f0 · fix

**特种槽豁免料型核对（R20261120-001 实案收口）**

- PLA 件指特种槽被判「PETG≠PLA」永久滞留；手动指定隔离槽=明确要用特种料，审批普通槽核对照旧。

## v124c · 2026-11-20 · 4136d40 · fix

**特种槽清单路径改 bambu-data 数据区**

- 部署目录内默认路径被 push 同步冲掉实案（H2D 标记即丢）+ .env 补 PRINTER_SPECIAL_SLOTS_FILE 键。

## v125 · 2026-11-20 · f2b4949 · feat

**机端自动暂停群播（实案收口）**

- 曼波令「报错私信和群内通知没有触发」实案收口：resolveJobEvent 无 PAUSE 分支致机端报错暂停对通知链不可见（R20261120-001 HMS 0x030028 触发自动暂停 18%）。
- 补 paused 事件 + dispatcher paused 分支群报告（HMS code+进度+单据，任务保持打印池可恢复）——报错语义三类全量=FAILED+熔断+暂停。

## v125b · 2026-11-20 · 1f0428b · feat

**排队池手动操作 + 取消单 activeTask 残留清理（实案）**

- 曼波令「排队池手动操作功能」：审批台排队池每单 ⬆置顶/取消置顶/取消排队按钮（POST /api/dispatch/queue/:id/urgent，reviewer+，setQueueUrgent=isUrgent 驱动排序+触发匹配）。
- activeTask 残留缺口修复：取消单 dequeue 清 printing 池但 manager.activeTask 无人清→canDispatchResidueFailed 拒方案 B→v119 排队无限等；dequeue 停机后清 activeTask——部署重启后 004 立即派出。

## v125c · 2026-11-21 · 1f0428b · feat

**v124 特种槽链路实战闭环 milestone**

- R20261121-001 三角翼镖体：曼波自交单（特种开关选 AMS 0）→ 秒级自动流转 → 特种卷映射生效（ams_mapping2 slot_id=0）→ RUNNING。
- SSH 频率封锁期间系统自洽运转零干预。
- 注：无独立代码提交（随 1f0428b 批归档），指针链由 f4b2974 补录。

## v126 · 2026-11-21 · feat（文末节补录）

**视觉取件确认（曼波令「视觉置信模块+人工视觉双开关」）**

- cameraSnapshots.js 三协议快照（rtsp=ffmpeg rtsps:322 /streaming/live/1、P1A1=TLS6000 JPEG 流首帧、闪铸=streamCtrl+ffmpeg cameraUrl）+ ffmpeg 6.1.1 分片上传部署。
- 确认流两段化设计：acknowledgeReceipt 拍当前照+visualPending 闸保持→resolveVisual taken 真摘/onboard DM；审批台两图对比 UI；取件码通道 skipVisual 直摘。

## v127 · 2026-11-22 · feat（文末节补录）

**视觉自动判定链路（曼波令「抓到的画面跟标准的无件版面对比走自动化链路」）**

- visualEvidence.js：空板基准照 vs 当前照像素差分（尺寸归一→亮度补偿→灰度差分容差 25→diffPct 分级 ≤1.5% 板空 / ≥4% 有件 / 灰区转人工，env 可调）+ 板空自校准 + 空板基准采集端点；jimp 依赖。合成图实证板空 0% / 有件 6.04%。

## v128a · 2026-11-22 · feat（文末节补录）

**取件闸或门语义定案（曼波纠正「我说错了，或门逻辑」）**

- 视觉板空自动摘闸 OR 人工确认直摘（先到先得）；fail-open 改 fail-closed（摄像头连续 3 次失败→闸保持转人工+plaza 播报）；diffLog 样本积累 JSONL（机型板面识别训练数据）。
- 注：本版 releaseGate/visualWatch 与门机制在后续核查中确认存在未接线缺口（见 v130）。

## v129b · 2026-11-22 · fix（文末节补录）

**闪铸 Web 半死首轮熔断+健康告警（曼波令「程序架构设计问题排查」）**

- flashforge 轮询失败≥5 次 plaza 播报「疑似半死建议断电重启」；dispatchLocked catch 识别 terminated+flashforge brand→首轮熔断 noRetry 直接放弃池；client 层 serviceHalfDead 半死指纹。A5P 005 三连 terminated 实案揭出 8080 半死 7 天无告警缺陷链。

## v130 · 2026-11-22 · fix

**取件确认两段化重建——确认按钮不再直摘（H2D 11-22 实案）**

- 实案：H2D「填充件」13:50 打完持闸→13:58 申请人林心怡点确认→闸直摘放行而件还在板上（打完仅 8 分钟）。取证发现 v126 两段化入口在一次文件重构误删中被连根拔掉——确认按钮裸奔直摘，visualPending 全仓零写入点（消费端 resolveVisual/sweepVisualPending 空等），index.js 端点等的 ack.visualPending/baseSnap/confirmSnap 永远 undefined。
- 重建 acknowledgeReceipt 两段化：①取件码 DM 回码（skipVisual）=申请人本人强确认直摘+顺手清残留待核；②页面确认→拍当前照→自动 diff（或门视觉分支）：板空即时摘闸+基准自校准，有件/灰区/拍照失败/无基准照→fail-closed 进 visualPending（reviewer 审批台裁决），有件即时 DM 申请人。
- 核查工位随批核查 + 四项卫生修复：resolveVisual('taken')/sweepVisualPending 板空摘闸补 releaseGate.delete（脏闸残留）；TTL 兜底放行与运维清闸/取消单清闸同步清 releaseGate+visualPending；baseSnap 由全局 _lastBaseSnap 改 per-printer Map（双机打完串照坑）；resolveVisual onboard 补 appendHistory 轨迹对冲（确认时已先落「取件回执」，防单据轨迹读起来像已取走）。
- 架构发现（待后续迭代）：releaseGate 生产代码零写入点——v128 visualWatch 15 分钟轮询整套是未接线惰性机制（completeTask 置闸不建 gate 条目）；真正运行的自动放行=确认即判板空+sweep 30min 重判+TTL 24h。或门语义由 v130 重建完整覆盖。
- 测试：receipt-gate-test 11 断言（拍照失败不放行/板空直摘+自校准/有件闸保持+occupied/skipVisual 不拍照/resolveVisual 三 Map 同清/轨迹落档）；receipt-pool-test 或门断言更新两段化语义。53 套全绿。

## v131/v131b · 2026-11-22 · fix

**外部占用感知——机端直打全程纳管（曼波令「机端再次打印系统没认到，放行新件会出大事」）**

- 实案取证：H2D 机端「再次打印」被 FAILED 挂态挡住（喷嘴 30°C 环境温）但后续真打起来；X1C 机端直打「颠簸_PETG」系统感知打印中（选机会排队）但打完回 IDLE 后无 completeTask→不置闸→队列单直打撞板。jobEvent 全分支以 printing 池为前提——机端直打（无系统任务）全程零处理。
- v131 主体：externalBusy Map；jobEvent start 登记（plaza 播报）/finish/failed/idle 无任务收尾；_settleExternal 置 external- 前缀取件闸（TTL 语义）+拍板上件基准照（视觉判定数据源）+trigger 匹配（队列单走 held 排队语义）；_sweepExternal 对账自愈（10 分钟+启动 45s 首轮）+假 FAILED 空转探测（温度证据空闲+FAILED 粘滞→置保险闸打破 v119 死锁）；matchPrinter/reservation（cand/busySame/candStateOf）三处选机层排除外部占用机。
- v131b（核查工位 P1+实案续修）：①failed-stuck 标记生命周期出口（状态解除洗标记+闸过滤前提位）②七条摘闸路径同步清 externalBusy ③idle 收尾放宽覆盖 finish 报文丢失 ④busySame 补 externalBusy 矧空闲窗口 ⑤持闸机直打=plaza 高声警示（曼波裁决「先警示」）⑥启动 45s 首轮对账（008 撞机窗口：部署重启后 manager 状态真空+对账 10min 延迟，008 提交直发 H2D 顶掉机端直打件实锤）。
- 部署后实战验证：首轮对账自动补登记 X1C 机端直打「颠簸_PETG_22h47m」（reconciled）✓。
- 测试：external-print-test.js 8 断言（登记/排除/置闸/异常置闸/对账/空转探测/生命周期/系统任务优先）+53 套全绿。
- 附带记档：releaseGate 全仓无填充点——v128 visualWatch 15min 轮询为未接线惰性机制（视觉放行实际走 v130 visualPending 三通道），接线待独立迭代。

## v132/v133 · 2026-11-23 · feat

**视觉拟合迭代——特征基线差分+自动轮询（曼波令「识别与放行还是有迟滞和不准确性，你来迭代拍照拟合」）**

- **实案缺口**：external 闸无对应预约单——页面「确认取件」走不通（H2D 卡排队实案）；H2D 板面实拍=干净（剥件胶痕），清闸放行 R20261123-001 开打 ✓；X1C 板上两件白 PETG 闸保持正确。
- **v132**：analyzeBedPlate 几何 heuristic（ROI 分割+边/blob/纹理）——六机真机校准 3 轮迭代后承认绝对阈值路线不通（真机板面高纹理：H2D 金粉颗粒 edge 13.6% 超空板线误判有件）。
- **v133 核心转向：特征基线差分**——同机基准照 vs 当前照的特征向量差（edge/bright/dark/texture）分通道判定；基准里贴纸/胶痕/反光/颗粒当前照同在→差分≈0→判空（H2D 贴纸误判根治）。亮暗分通道（max() 互相抵消实证漏检）。像素 diff 拿掉触发权（板位漂移错位 23.7% 爆炸），降级日志警示。
- **验证**：六机真机照 5/5 空板全对+X1C 有件拒绝；合成图单测 11/11（板位漂移锚/亮暗分通道锚/否决器/无基准不放行）。
- **迟滞根治：external 闸自动视觉轮询** sweepExternalVisualWatch（5min/连续 2 次板空→自动 releaseHold+plaza；有件→2h 节流提醒取件；灰区重试）；人工📸按钮双通道保留。
- **基础设施**：服务器 ffmpeg 从未部署成功（bin/ 目录不存在——v126 起拍照链从未真正工作）——分片上传补装+md5 一致；核查工位抓 P0（本地 bin/ 为空，push 先 rm 再解包会抹掉服务器 ffmpeg）→本地 bin/ffmpeg.exe 就位随包部署。X1C 脏基准（有件时误采）人工隔离。
- **基准健康防线取舍**：自动体检（几何否决器验基准）误伤 4/5 真空板（真机高纹理 vs 有件不可分）——降级为操作防线（admin 采基准提示确认板空）+X1C 实案人工隔离。
- 核查工位次级修复：manual-* 闸拒绝文案指路修正、plaza 措辞「拟合→判定」、env 键名文档对齐（VISUAL_F_*/VISUAL_D_*/VISUAL_VETO_*）。
- 53 套全绿；部署后 X1C 自动轮询即刻接管（取件后 10 分钟内自动放行）。

## v133d-v133g · 2026-11-23 晚 · fix

**三大实案收口——「部署成功」假象+P1S 人因停止误判+轮询全链路实证**

- **P1S 幽灵失败根因（v133e）**：002/006（PETG-CF）「开打 4-5 分钟回空闲且无完成事件」×2 熔断进放弃池——机端 print_error=0x0300C000 人因停止码、fail_reason 空（老世代不上报）、AMS ams_exist_bits=0（无料盘）。idle 分支只查 failReason 漏 printError（failed 分支热修61 早是双通道）→ 机端停止被当幽灵失败无限重排。修复：idle 分支双通道同口径。
- **「部署成功」假象（v133f/g）**：v133 部署时 pm2 restart 被部署收尾 ECONNRESET 吃掉——磁盘代码新、内存进程旧（uptime 11h 实锤），「部署完成」输出与实际生效脱节 11 小时。教训入册：**部署后必查 uptime+关键日志关键字**（qianli-deploy skill 已有「以人工 SSH 复核为准」条款，补强为部署后验证清单硬性步骤）。
- **自动轮询全链路实证**：v133g 逐步日志（心跳→拍板面→拍照完成→判定 empty=false）——X1C 白件在板上正确保持闸；A5P 005 取件确认走 v130 差分判空 0.01% 自动摘闸（**特征差分真机首战成功**）。
- 53 套全绿；003（板件切片）已开打。

## v134 · 2026-11-23 深夜 · feat

**程序自主放行主力化+取件人警告（曼波令「主动放行是主力，程序自己处理」）**

- 确认即判：acknowledgeReceipt 接 analyzeBedPlate 差分主判据——判空即时摘闸（程序自主），cautious（判空但像素>8%=板位漂移/盲区异物）不直摘进二连。
- 自动盯梢加密：sweepVisualPending 2min 首拍（原 30min）+不限次重判（DM 保留 3 次上限，闸永不烂尾）+R 系闸重判接差分（原 compareWithBaseline 板位漂移会锁死放行）。
- cautious 三路：external 轮询该帧不计 streak/sweep 保留待核/确认不直摘——全部靠下轮重验天然二连。
- 取件人警告：notifyUserDm 新函数（authStore byId→openId）——确认时判有件+复查仍有件两路警告确认人（「点了确认没取」行为闭环：申请人提醒+确认人警告+reviewer 待核三通道）。
- v128 visualWatch 死代码退役（releaseGate 零写入点，15min 轮询从未运转）；闪铸摄像头实测通（A5P/C5P 看图清晰）。
- 部署验证（吸取 11h 假象教训）：uptime 29s+v134 标记 10 处+心跳日志；上线即实战——H2D external 闸两轮板空自动放行零人工。
- 31 断言三套（gate 12/external-release 11/external-print 8）+53 套全绿。

## v135/v135b · 2026-11-23 深夜 · feat

**状态页当前件切片预览（曼波令「切片图像预览也要在状态页看到」）**

- 新端点 GET /api/printers/:id/job-preview（reviewer+，与切片链同权限口径）：printing 池反查 recordId → 单据 → 复用 getSliceLayers/thumbnail；subtaskName 文件名匹配兜底（机端直打件）。返回 层数/bounds/缩略图地址/机端当前层。
- status.html 打印中/暂停/准备中卡片新增「📋 当前件切片预览」：3mf plate PNG 缩略图 + 层截面 canvas（bounds 定标+Y 翻转+10mm 网格+青色刀轨）+ 层滑杆（默认贴机端 layerNum，拖动跟随；渲染态随 60s 缓存走——5s 整页重绘不重拉缩略图不丢拖动层）。
- 端到端实测：R20261123-007 → 15 层元数据 + PNG 缩略图 200；机端直打件正确返回「无对应预约单」不可用态。
- v135b 修 require('./services/reservationService') 模块名笔误（全局常量 reservationService 已在顶部）。
- P1S 002 打完（14:56 FINISH，14:58 陈夏菲回执）——放弃池只剩 006 排队接续。
- 53 套全绿。

## v136/v136b · 2026-11-23 深夜 · fix

**manualDispatch 排队分支——放弃池恢复不再被时序卡死（曼波问「P1S 空了为什么没有继续」）**

- 实案：006 上午失败熔断进放弃池 → 下午恢复 002 成功但 006 被「P1S 正在打印」拒绝 → 002 打完挂闸（等取件）→ 006 再被「回执闸挂起」拒绝——**放弃池恢复在「上一单打完挂闸」的时序窗口里永远失败，只能等人先确认取件**。
- v136：busyTask/receiptHold/dispatching 三分支统一入队列排队（不再 throw）——assignedPrinter 指定即权威、queued:true 返回、清 dispatchRetries、触发匹配；闸摘/打完自动开打。
- v136b：入口闸检查（2826 早前置 throw）撤除——首版只改了后半段漏了入口闸，部署后验证 uptime+grep 发现仍旧文案（验证纪律第二次抓到部署盲区）。防撞板语义不丢：排队单仍受 matchPrinter 闸硬条件约束，闸摘才打。
- race 测试适配：分发中→入队排队断言（queued 标记）41/0；53 套全绿。
- 006 已恢复入队列（排队等 P1S 闸摘），放弃池清零。

## v137 · 2026-11-24 · feat

**低位板 Z 抬升复审（曼波令「板子位置比较低会看不到板子整体——给 Z 抬升指令后再次复审」）**

- 实案：P1S 板降到低位，整个板面在相机画面外——昨晚「板上有黑色残料」的判读是低位板反光+内壁阴影的误读（曼波纠正「P1S 是绝对干净的」；这是看图判读第三次翻车，防幻觉手册再补一条：低位板画面不可用于板面结论）。
- analyzeBedPlate 新增 lowBed 特征：板面 ROI 占比 <12%（VISUAL_LOWBED_ROI 可调）=板面不可见，本帧判定不可信。
- dispatcher._recheckWithLift：拓竹系 + canJogMachine 合法态（IDLE/FINISH/FAILED——打印中绝不抬 Z）自动 moveAxis Z+8mm → 等 2.5s → 重拍重判；抬后仍不可见/非拓竹（闪铸无此指令）/非法态 → 转人工。三判定点接线：确认即判、external 自动轮询、手动📸。
- 语义锚：lowBed 帧绝不凭本帧放行/拦人。
- P1S 脏基准（低位板照）隔离，真基准恢复；006 已上 P1S RUNNING（放弃池清零）。
- 12 断言 external-release 全绿（lowBed 语义锚新增）；53 套全绿。

## v138/v138b · 2026-11-24 凌晨 · feat

**全量取件闸视觉轮询+语义定稿（曼波实测「取件不点确认」全程通关）**

- v138：sweepExternalVisualWatch 全量接管（external+R 系闸）——补「件被取走没人点确认只能等 24h TTL」缺口；R 系闸放行落单据轨迹；有件 DM 申请人+警告确认人（2h 节流）。
- 语义定稿（曼波质询「板空为什么发申请人」）：板空=静默自动放行不打扰；有件=才通知（申请人+确认人）；灰区/低位板=转人工。v128 visualWatch 残骸（板空→DM「等待人工放行」）摘除。
- v138b：cautious 双条件（像素>15% 且边缘漂移>1.5）——P1S 真空板被像素抖动（7-9%）连拦三轮的实案校准；特征差分全零时不该被噪声旁证一票否决。
- **实测通关**：曼波取走 P1S 件不点确认 → 程序两连判板空（差分 边缘+0/亮块-1.14/暗块+0）→ 自动放行 R20261123-006——零人工零打扰，H2D external 闸同批放行。
- 53 套全绿。

## v139 · 2026-11-24 · feat

**灯常闭策略+视觉开灯拍照必触发（曼波令）**

- _snapWithLight 包装器：开腔灯→1.5s 曝光稳定→拍照→finally 关灯。闪铸无灯控 fail-open 照拍；开灯失败照拍不阻塞；关灯失败留 30min 巡检兜底。
- 七处拍照点全换带灯版：completeTask/_settleExternal 板上件基准照、确认即判、external 轮询、手动📸、recheck 抬 Z 两拍——识别全链路开灯拍照关灯。
- sweepChamberLights（10min，挂 receiptTtlTimer）：拓竹机 lights.chamber>0 且非视觉 busy→记录首次发现→超 30min 自动关灯（灯常闭）；视觉开灯不记入不占计时（拍完即关）；视觉关灯后 sweep 见 off 自动清人工记录。
- 不打架三保险：_visualLightBusy 巡检跳过；视觉 finally 必关灯；视觉关灯→sweep 清记录。
- 测试：带灯时序锚（开灯 true→拍→关灯 false）+busy 保护锚（计时也不启动）+30min 关闭锚（external-print 10/10）；gate 测试 tag 前缀锚适配。53 套全绿。
- 部署验证（uptime+文件字节+grep sweepChamberLights=2——grep 转义误报虚惊一次，双路径复核定案）。

## v140 · 2026-11-24 · fix

**视觉判定状态门——打印工作态不触发取件判定（曼波令，X1C 直打实案）**

- 实案：X1C 颠簸_PETG（22h47m 超长件）机端直打进行中（85%），external 闸是上一轮完成时挂的旧闸——轮询对正在打印的机器每 5 分钟判「板上有件」并按「等取件」语义处理（板上必然有件，提醒全错）。
- v140：①状态门：打印工作态（打印中/准备中/切片中/暂停）跳过取件判定（跳过前 external 闸视为过时——新打印覆盖板面，自动清闸+播报；R 系闸不清仅跳过）②语义：取件视觉判定只在非打印态（空闲/已完成/故障）运行。
- 部署后：X1C 过时闸清除、receiptHold 清零；P1S 006（拨盘，14:29 开打那单已完成）与 H2D external 闸相继两连板空自动放行。externalBusy 对账正常接管 X1C 直打（reconciled）。
- 53 套全绿。

## v141 · 2026-11-25 · feat

**队列时间带重设计（曼波令「渲染和功能设计都要修复」）**

- 渲染：段内两行（段名 ellipsis 完整伸缩/时长加粗提色）；旧版 slice(0,15) 硬截段名+180px max-width 是「名字空白」根源。
- 功能：在打段进度填充（accent 18% 打底——已打比例直观）；时间轴两端标注（现在→预计 HH:MM 清空）；窄段（<12%）只显时长、段名悬停；悬停 title 带「剩余+已打 %+粗估标」。
- 数据：getPrintingSnapshot DTO 补 progress/subtaskName（在打段进度数据源）。
- 调用点段名重构：在打=「▶ 打印机 单号」（文件名悬停）、队列=「#尾号 ⚡」（文件/剩余件数悬停）。
- 实测：A1mini R20261125-001 progress=7 DTO ✓；53 套全绿。

## v142 · 2026-11-25 · fix

**供料映射三护栏——左喷嘴卡死根因修复（曼波令，林心怡实案）**

- 取证实锤：H2D 槽位 AMS 0-3（右喷嘴）仅槽 2 PLA 红 remain=74 有料；外挂左盘（external:true amsId=254）PLA 黑 161616 无料、外挂右盘 255 active。autoMapEntry 候选池含外挂盘且不看余量——PLA 黑件色距最近命中外挂左盘 → ams_id 254 → 左喷嘴 → 外挂无料卡死。
- 三护栏：①外挂盘（external:true）不进自动映射——只走提单/审批 prefTray 手动指定；②余量护栏：remain 非 null 且 <=0 的空槽排除；③fallback 瞎回落 AMS0·0（两处）改抛错转人工——材料未知/无同材料有料槽时宁可人审不可打废（分发失败通道轨迹写明缺料原因）。
- H2D PLA 黑件新行为：同耗材降级映射槽 2 红 74%（colorNotes 照记）——能打不再卡死。
- special-slots 测试更新：全隔离抛错锚+外挂排除锚+余量排除锚。53 套全绿。
- P2 遗留：选机层尚无料量感知（选了「有材料但全空槽」的机器会走到抛错转人工——正确但不优雅），待后续迭代。

## v143 · 2026-11-25 · 部署即生效（锚点=顶层归档提交） · fix

**动态广场审查修复批（曼波令「都修理」）P1——flashforge 广场钩子死调用修复**

- src/printer/flashforge.js:166 `require('./plaza')` → `require('../services/plaza')`：原路径解析 src/printer/plaza.js（不存在），MODULE_NOT_FOUND 被 :168 try/catch 静默吞——「打印机服务异常」钩子死调用（PLAZA_ENABLED=1 时也永不写入）；修复后钩子可达（开关仍默认关，当前零行为变化）
- 注释订正：健康告警注释「30 分钟节流」与实现不符，订正为「仅恰好在 consecutiveErrors===5 触发一次、无周期重报」
- 新增 test/plaza-hooks-test 3 断言（require 路径回归锚 + 默认关 append 静默不外发），npm test 自动发现全量套件全绿

## v143 · 2026-11-25 · feat

**选机材料覆盖+梯度抬 Z 复审（曼波令「板子应该上抬而非下降」）**

- X1C 卡排队实案取证：颠簸大件打完板降最低位——板面完全在相机视野外（固定相机前上俯视物理极限），轮询拿内壁画像几何误判「有件」→闸保持→队列卡死。X1C 从无有效空板基准（11-23 首采时有件被隔离）。
- 梯度抬 Z 复审（v143b 撤「3 轮转人工」改程序自解决——曼波明确「不要人工兜底」）：_recheckWithLift 加 preVerdict/forceLift/步长 40mm 梯度 2 步共 80mm（X1C 实测 8mm 远不够），每步重拍判 lowBed 可见即正常判定；sweep 无基准判有件→强制抬 Z 复审。
- 选机材料覆盖（R20261125-004 PETG 实案）：chooseMachineForSliced 第 5 参 materialType；候选机 AMS「有料(remain>0/null)+非外挂+族匹配(-CF 后缀剥离)」覆盖检查，同型号全不覆盖→转人工播报（补料或人工指定），绝不选注定缺料的机器。
- 004 现状：放弃池（v142 抛错重试耗尽，error 写明缺料原因）——全队 AMS 确无 PETG 有料槽，需补料或人工恢复指定 P1S 外挂（PETG-CF family 可打）。
- 53 套全绿。

## v143c · 2026-11-25 · fix

**撤余量排除——remain 是「未知」不是「空」（曼波纠正「X1C 有 PETG 你识别有问题」）**

- 实案：X1C 料位已换（HIPS/ABS/PETG×2），remain 全为 **-1**——v142 余量护栏 `-1<=0` 当空槽，曼波补的 PETG 全被排掉 → 004「无同材料有料槽」抛错进放弃池。
- remain 字段语义定稿：**-1=未知（RFID 缺失/第三方料盘/机端未估算）、0 也不可靠（第三方料）**——余量字段不参与槽位排除（选槽/选机两处全撤）；外挂排除保留（v142 本意）。
- 测试锚反转：remain=-1 PETG 槽照常参与映射。53 套全绿。
- 004 已恢复 X1C RUNNING，放弃池清零。

## v144 · 2026-11-26 · feat

**机端直打记录链（曼波令「再次打印直接跳过系统，没有记录」——全量审查专项首刀）**

- 实案：曼波在 X1C 用了很多次机端「再次打印」（机端直打），v131 之前的直打系统完全零感知零记录；v131 后仅 plaza 播报——但 PLAZA_ENABLED!=1 时 plaza **整体静默不写**，直打历史持久化痕迹完全空缺。
- v144：external-jobs.jsonl 持久化（_logExternalJob append-only）：start（登记/对账补登记）/finish（收尾置闸，带 durationMin 用时+收尾方式）；holdId 带文件短名（`external-文件名-时间戳`，页面/日志可读，external- 前缀判断不受影响）；三登记点落盘（start 登记/对账补登记/收尾）。
- 后续迭代位：审批台/观察台「机端直打历史」只读区块（数据源已就绪，端点+UI 待挂）。
- 53 套全绿。

## v145/v145b · 2026-11-26 · fix

**全量审查修复批（曼波令「全量审查找暗雷」）+外挂排除限定（A1mini 卡审批实案）**

- 审查工位（闸生命周期专项）产出暗雷清单 1 P0+3 P1+8 P2+1 P3，全批修复：
  - **P0**：storageOffline 熔断分支补 queue.push（任务黑洞——单据「排队中」但引擎队列无单、known 拦重入、熔断解除扫空队列，X1C 11-08/H2D 11-15 同款场景全中招）
  - **P1①**：holdQueue 换闸联动清旧 rid 关联（visualPending/_externalWatchState）——陈旧裁决误摘新闸（含 manual-）
  - **P1②**：sweepVisualPending 归属复核（入口+异步回调两道——闸被替换/换 manual- 时 pending 清除，放行前二次复核闸归属）
  - **P1③**：_externalWatchState 摘闸统一清（dequeue/acknowledge/resolveVisual/releaseHold 四路+watch 放行）——streak 跨闸残留击穿两连板空防线、liftTotal 累计致梯度抬 Z 永久停用
  - **P2 快修**：manualDispatch 补 externalBusy 查（直打中机器人工直派撞板口堵上）；_clearPickupCodesFor 助手（迟到回码不消费/不发清屏指令）；_lastBaseSnaps 拍败清旧照（跨任务残留照不冒充）
  - **P3**：留观（reconcile 占机守卫，触发面窄）
- **v145b 外挂排除限定有 AMS 机**（A1mini 卡审批实案 R20261126-002）：A1mini 纯外挂供料（无 AMS），v142 外挂排除把它唯一 TPU 槽排除=全供料排除机器废掉。语义修正：**有 AMS 机（H2D）外挂排除保留（本意）；纯外挂机（A1mini/P1S）外挂=唯一供料参与映射/选机**。映射层（hasAmsTray 判定）与选机层（_cover 同语义）两处对齐。002 指定 A1mini 审批通过 RUNNING。
- P2 裁决项（报曼波）：humanTerminateTask/failTask 不置闸——取消/失败后板上常有残件，机器立即对队列可见（成功/失败置闸不对称，挂闸会卡住重排需要配套逻辑，未擅动）。
- 53 套全绿。

## v146 · 2026-11-26 · feat

**取件验收发单触发制（曼波三裁决）**

- 主动 5min 轮询退役：X1C 灰区三轮空转实证「机器不知道用户何时取件，空转拍照无意义」——验收改**发单触发**（_acceptanceOnDispatch）：新单被闸挡住排队时触发一次板面验收，板空 releaseHold+播报（该单随即开打）/有件 DM 申请人/灰区闸保持等下个发单再试。挂两触发点（指定机 hold-wait 排队+v136 人工排队分支，按 recordId 去重）。
- sweepVisualPending（确认后复核）与 _sweepExternal（直打对账+工作态过时闸清理，原 v140 逻辑自轮询挪入）保留。
- **失败/人工取消收尾挂闸**（_gateResidueAfterStop）：板上常留残件/半成品，挂 external- 闸走视觉验收链——failTask 挂闸后重排单排队等验收板空自动接续，清残件→发单→板空放行闭环；成功/失败/取消三态置闸闭环。
- race 测试场景闸残留清（v136 排队分支新语义适配）。53 套全绿。
- 码表调研（报错码↔实际问题匹配+群通知具体描述）后台工位进行中，产出后集成。

## v147/v148 · 2026-11-26 · feat

**全量审查收口+报错码语义入库（曼波令「报错码与实际问题匹配，按类自动处理，群通知给具体描述」）**

- **errorCodes.js**：调研工位产出入库——拓竹 HMS 官方表（打印前类 22 条/打印中类 17 条/AMS 料道类 12 条）+位图段（实锤 6 条+高 16 位段级 fallback）+闪铸 HTTP/IFS（10 条）；describe/describeText/describeHms API；**两套编码命名空间警告**入库（HMS hex 与位图十进制同形不同义）。
- **群通知码翻译**：sendFailureReport reason 里 ≥5 位数字码自动翻译（例：83902535 →「喷嘴口径不匹配——切片口径与机端实装不符，机端秒拒｜打印前」）。
- **按类自动处理**：failed 分支接 phase 决策——before 不重排转人工（单据轨迹写明机端自拒原因）/during 既有重排/human 上方取消收尾。
- **通知/前端契约审查收编**：P1 快照补 assignedPrinter（排队池 join 全灭——v114 核心语义复活）；P1 确认防抖（visualPending 在册早退，skipVisual 强确认通道优先）；P1③ 轮询死代码删尸（107 行）；P2 notifyUserDm 静默期+节流容量护栏+验收有件提醒改发上一单确认人（原错发新单申请人）；plaza-off 落空点/DTO 冗余记录待迭代。
- P2 裁决项已落 v146（失败/取消挂闸走视觉链）。53 套全绿。

## v149 · 2026-11-26 · feat

**审查遗留清尾——plaza-off 痕迹补齐+直打历史 UI**

- 三处 plaza-off 落空点补持久痕迹：sweepVisualPending 自动放行补单据 history（闸为何自己开了有痕）、存储恢复补 history（与熔断挂起对称）、持闸机直打警告落 external-jobs.jsonl（撞板警示留档）。
- GET /api/external-jobs（登录即可见）+审批台「🔧 机端直打历史」区块（最近 12 条，开始/收尾+用时+警示全展示）——直打件无预约单，这份档案是「谁在机器上私自打过什么」的唯一持久记录。
- 53 套全绿；端点实测返回空档案（新机制，首条记录待下次直打落盘）。

## v150 系列 · 2026-11-27 · fix

**持闸候补验收——触发时机盲区修复（曼波问「A1mini 为什么还卡排队」）**

- 实案：006 指定 A1mini 排队时 A1mini 无闸（发单触发正常跑过）；之后有人机端直打垫片打完挂上 external 闸——006 错过发单触发时机，此后每轮匹配因持闸被挡，验收再也没人触发。
- 根因两层：①触发点只挂「发单那一刻」（时机盲区）②hold-wait 触发点埋在 matchPrinter 的 `!named` 分支——指定机在候选（已完成态）时走正常匹配被闸挡，触发点不可达。
- v150：queue-sweep 匹配循环加持闸候补触发（持闸空闲机+非 manual- → _acceptanceOnDispatch）；v150b 修变量名冲突（printerId 裸引用 ReferenceError——catch 只打 message 吞栈 10 小时没发现，v150c/d catch 带栈定位 matchPrinter:1457）；v150e 部署实战验证：C5P/H2D 候补验收触发判有件闸保持，006 放行 A1mini RUNNING。
- 教训：catch 只打 err.message 吞栈=裸变量 ReferenceError 十小时不可见——catch 必须带 stack（并入工程纪律）。
- 53 套全绿。

## v151 · 2026-11-27 · fix

**闸摘补落系统回执——假待办清零（曼波问「为什么还能看到上一单」）**

- 实案：006 件被取走 → 发单触发验收自动放行闸 → 但单据 receipt 无人落（视觉验收走 releaseHold 不落回执）→ 首页行动区过滤条件「已完成+无 receipt」让它永远挂「待取件回执」+确认按钮。
- 修复：releaseHold 摘闸时单据已完成且无回执 → 补落系统回执（displayName=「视觉验收（板空自动放行）」，byId=system-visual）——板空=件已取走的事实被程序确认，回执如实记录来源。覆盖确认/TTL/发单验收/候补验收全通道（全走 releaseHold）。
- 006 历史假待办用 API 回执通道补落清掉。53 套全绿。

## v152 · 2026-11-27 · fix

**指定机 FAILED 挂态区分静止残留与真故障（曼波三连问实案）**

- 曼波问「料位对吗？我这是 H2D 特种耗材」「为什么还没开打」「没看到验收的开灯/抬板动作」。取证：①特种槽链路全对（prefTray AMS 0 特种登记在册，PLA 26A69A 特种豁免映射）②验收动作正常（板空放行，灯/抬 Z 按需触发，无需动作时静默）③**真卡点**：H2D FAILED 挂态（辛弘毅取消后固件不清，fail_reason=50348044 人因码），闸摘后 matchPrinter 自动匹配层按方案 B 放行，但**指定机 busyWaiting 分支一刀切排队**——003 死等不会来的重启恢复。
- v152：busyWaiting 加 `!canDispatchResidueFailed(namedState)` 判定——静止残留（无 activeTask/progress）同空闲放行，有在打痕迹的真故障才排队。与 matchPrinter 候选过滤的方案 B 对齐。
- 003 部署后立即开打 RUNNING（舵机固定件 PLA 1h19m），开打后基准照已重采。
- 特种槽提醒：AMS 0 是特种登记槽（当前 PETG 灰 remain=0），003 的 PLA 件走了特种豁免（提单人明确指定=声明用这卷料）——实际打的是 AMS 2 的 PLA 红 74%（若打出来颜色不对请反馈，特种槽登记的料型需要与实际卷对齐）。
- 53 套全绿。

## v153 · 2026-11-27 · feat

**验收标准流程重构——抬升-复审-归位闭环（曼波令「常驻关灯，抬到刚好看到板底」）**

- 曼波指出验收流程幻觉：常驻关灯在册，但验收对低位板缺少「先看板底可见性→梯度抬到刚好可见→底板复审→**归位**」的复合运动闭环——此前只抬不归（Z 残留）。
- _recheckWithLift 重写：①首拍带灯，板面可见（高件在视野）直接判定 ②lowBed→40mm/步×2 梯度抬，每步带灯重拍判 lowBed——抬到刚好看到板底=无高件挡视野，底板审查安全 ③**精确归位**（抬多少降多少）④失败归位兜底+原判定下轮再试。
- 仅拓竹系+canJogMachine 合法态执行，打印中绝不动 Z。53 套全绿。

## v154 · 2026-11-28 · feat

**灰区连判放行（曼波令「视觉模型有问题，进一步迭代」）**

- H2D 003 实案：灰区连 4 轮（差分 边缘-2.7/亮块+5/暗块+2.7 在空板阈值边缘反复横跳）——闸一直保持，人工放行才开打。
- v154：验收灰区分支加**多帧稳定判空**——连续 ≥2 轮灰区且三项差分（dEdge/dBright/dDark）都在空板侧小幅波动（|dEdge|<2.5、|dBright|/|dDark|<3）→ 判定「板面稳定无变化」自动放行。真有件的特征会大幅越线（occupiedHit 直接判有件），不会连续停在阈值边缘——保守方向不破。
- grayStreak 随闸状态存 _externalWatchState（有件清零、放行清闸）。
- 001（曼波前截 PLA 4h35m）人工放行开打 RUNNING。53 套全绿。

## v155 · 2026-11-29 · feat

**复合件实体配对——plate_1.json 名称直配（曼波令「切片里的多个实体一一匹配对应模型」）**

- 曼波连交复合件（一盘多源模型），配对链路全卡在 parse3mfModel——切片复合 3mf 的 3D/3dmodel.model 是空壳（928B 无 object），多源单退化 1:1 按序乱配。
- **关键发现**：Bambu/Orca 切片产物在 `Metadata/plate_1.json` 内嵌 `bbox_objects`——每实例 {name=**源文件名**, bbox XY, area, id}，「实体↔源文件」切片器早已写好，无需几何指纹猜。gcode 挤出段聚类方案（gcodeEntities.js）经参数扫描实证件间距可低至 2.3mm、粗网格必糊——降级为无 plate_1.json 的第三方切片产物兜底（暂未接线）。
- 落地：①`modelFeatures.parseSliceObjects`（同名实例聚合 instanceCount）②`multiModelMatch.matchByName/matchSliceSources`（名称直配优先+几何签名兜底，distance() 扩 trianglesKnown 未知维语义）③三调用点接入（训练集录入/训练入库/存量补配）④**实时接线**：多源+切片直通单提单时按名直配落 `modelPairs` 字段（纯名字级零几何解析）⑤审批台总览详情+预览对话框展示「实体配对」。
- 存量补配（--live --write）：扫描 247 单，17 复合单全部配对、**全部 byName 距离 0**（R20261122~R20261128 批次：三角翼/舵机/板件/6.2 系列等），回读验证 R20261128-002 正确。
- 53 套全绿 + 新增 plate-pairing-test 9 项（合成 zip 用例 + 002 实案形态）。

## v155b/c · 2026-11-29 · fix

**黑帧护栏 + 基准采集协议——「视觉模块坏了」双实案根治（曼波令「仔细看看 h2d」）**

- 曼波问「为什么都没分发」→ 排队 3 单全卡取件闸。初判「H2D 板上有件」被曼波质疑后深挖，真因两层：
- **①H2D 基准照被污染**：standard-empty.jpg（空板基准）里赫然有一个白色大件——采基准时板上没清干净。当前帧（真空板）对脏基准差分 → 永远灰区转人工。dEdge/dBright 在空板侧、唯 dDark +4.4 假信号卡死 v154 连判。
- **②基准/验收曝光态不一致**：第一次重采（2s settle）后反而「有件」——相机自动曝光漂移，金粉板镜面高光对曝光极敏感（bright 块 19% vs 37% → dBright +18）。**基准必须与验收帧同曝光态**（产线 1.5s settle 带灯协议）。
- v155b：`_snapWithLight` 拍后 `_meanLuma` 验亮度，开灯 <75 补拍一次仍暗即拒判定转人工（X1C 开灯命令正常但画面恒暗 ~63/255——腔灯故障嫌疑，暗帧上出判定=幻觉温床）；基准照同步拒黑帧。
- v155c：admin 采基准端点 `/api/printers/:id/empty-baseline` 从裸拍改为统一走 `_snapWithLight`（带灯+1.5s 曝光稳定+黑帧拒收）——基准质量=判定质量的地基。
- H2D 基准已重采（旧脏基准备份 .corrupted-20261129 留证），独立新帧真实验证：dEdge -0.45/dBright -1.07/dDark +0.28 → 判空 ✓。**R20261129-003（曼波三角翼镖体）随即自动放行开打 H2D RUNNING**。
- X1C 待现场查灯（暗帧拒判期间视觉验收=停用，不会误放）。54 套全绿（+黑帧护栏 3 项）。

## v155d · 2026-11-29 · fix

**黑帧护栏改基准相对门限——X1C 灯链路实锤清白 + 暗帧差分世界复权（曼波两连追问定案）**

- 曼波「X1C 灯条是正常的，可能是链路问题」→ 全链路取证：①ledctrl ACK 过（_sendChecked 无 FAIL）②机器 lights_report 翻 on 且常开不灭（9s 采样）③极简命令形态（无定时参数）被 X1C 固件忽略——定时参数必须带。④灯开/关帧亮度仅差 ~+5（63→70，双灯 +8）——**相机自动曝光补偿**，不是灯没亮、不是陈旧帧（曼波「留渲染时间」假设经丢 30/60 帧实验证伪：64.4/70.1 纹丝不动）。
- v155b 绝对阈值 75 会永久误杀 X1C（其画面物理上到不了 75）。v155d：暗帧门限改**基准相对**（`max(30, 基准亮度×0.55)`），无基准回退绝对 75；X1C 的暗-暗一致差分世界照常工作。
- X1C 基准按 v155c 协议重采（70.2，旧基准备份 .pre-v155d-20261129；板面空由暗帧增强帧人眼验证）。
- 战果：X1C 闸摘——原来是 **11-27 机端直打件（R20261127-005.3mf）的取件闸挂了两天**（件已取走但旧暗基准误判「有件」）。001（lyx 垫柱）随即开打 X1C；002 排队自动接续；003（曼波三角翼）H2D 打印中。**三单全通，零人工干预**。
- 54 套全绿。

## v155e · 2026-11-29 · audit

**全机拍照体检（曼波令「其他机器是不是也有画面不完整问题」）——六机快照全通，P1S 暗基准在册**

- 逐机带灯抓帧 + 基准亮度对比（v155d 门限预演）：六台全部成功、尺寸正常、全部过基准相对门限——无机器会被黑帧护栏误杀。
- H2D 101.7/基准107 ✓ 视角好板面全露｜A1mini 111.1/107.1 ✓ **视角最佳**（板面占画面 60%）｜A5P 138.8/138.2 ✓ 视角好（8080 摄像头通道今日实测活着）｜C5P 130.5/139.6 ✓ 色偏蓝紫可判｜X1C 61.2/70.2 ✓ 已结案。
- **P1S 两处在册**：①基准是暗帧时代采的（62.7 vs 当前带灯 100.9）——亮帧对暗基准有系统性差分偏差（X1C 同款病史），待板面确认空后按 v155c 协议重采；②板面条带增强后见散布白色斑块（残料 or 灯带反光，远程判不死）——待现场人眼确认，未盲采基准。
- X1C/P1S 同款「板面只露底部」歪视角在册：X1C 底部 ~18%、P1S 底部 ~25%——板面结论前先增强底部条带。

## v155f · 2026-11-29 · feat

**最完全值取图协议——基准采集 lowBed 抬 Z 取完整板面帧（曼波令「板子需要抬升/下降取最完全值」）**

- 曼波双重输入：①P1S 板面现在就是最干净状态（白斑=反光/板纹，非残料）→ 基准可重采；②纠正「歪视角」定性——不是相机装歪，是板位高度让板面沉出视野下缘，**取图前该抬升/下降板子拿最完全值**。
- v155f：`_snapBestView` 协议——首拍 → lowBed（板面 ROI 占比过小）→ 沿 _recheckWithLift 同款抬 Z（40mm/步×2）每步重拍取板面可见帧 → 精确归位。基准采集端点从 _snapWithLight 升级为 _snapBestView，与验收侧 v153 抬 Z 复审共用协议（两侧取图同几何态）。
- P1S+X1C 基准按新协议重采：P1S 92.7（旧 62.7 暗帧基准退役）、X1C 62.3（暗-暗一致），复判全空、lowBed 均否。旧基准备份 .pre-v155f-20261129。
- 「歪视角」措辞全链纠偏为「板位高度」，相机在册结论修正。54 套全绿。

## 灯控链路取证终章 · 2026-11-29 凌晨（非版本变更，随档）

**X1C「灯不亮」疑云三段定案（曼波手动开关正常 +「打件任务」假说驱动）**

- 打印态实验 ×2（02:31/03:04 两轮 MQTT 开灯保持，X1C 均在打垫柱）：回执 chamber:on 心跳全程保持，但相机亮度恒 61-63 无感。
- 空闲态实证（P1S，FINISH 态复验）：MQTT ledctrl 开灯 → 相机亮度 82.8→**109.9（+27 物理光实锤）**，相机看得见灯亮。此前体检 P1S 62.7→100.9 同证。
- 定案：**MQTT 灯控链路在空闲态正常**（P1S 新旧两代协议腿均验证）；X1C 打印态 MQTT 灯控疑似被固件忽略（回执假 on）——但视觉验收被 v140 状态门限制在非打印态，打印态灯控行为不影响运营。X1C 空闲态复测待 002 打完（~6.5h）后补一轮即可完全结案。
- 曼波输入在册：①手动开关功能正常（物理灯条好）②「可能是打件任务」假说被 P1S 空闲对照支持 ③打印中 Z 轴不可动——v155f _snapBestView 已有 canJogMachine 拒绝降级分支，护栏现成。
- 队列战报：**001 已完成，002 自动接棒 X1C 打印中**，003 H2D 打印中——全自动无人工。

## X1C 视觉恢复 · 2026-11-29 晨（曼波清场窗口）

- 曼波确认 X1C 空闲+灯物理亮 → 空闲态灯-相机决定性实验：A（灯亮）65.5 / B（MQTT 关灯）53.7，**DELTA +11.8——空闲态相机看得见灯光**（打印态同实验仅 +1）。MQTT 关灯回执翻转+相机同步响应 → X1C 空闲态 MQTT 灯控实证正常，灯控链路全案终结（打印态固件忽略=无害，v140 状态门保证验收只在非打印态）。
- 灯-相机灵敏度分层定案：P1S +27/+38（补偿弱）｜X1C 空闲 +11.8（补偿强）｜X1C 打印态 +1（近全抹）——暗帧判据必须用基准相对门限，绝对亮度永不可用。
- X1C 基准换血为空闲态（64.5，旧打印态基准备份 .printstate-20261129）；板面条带人眼复验无件剪影（白块=已知板夹位）；001/002 曼波已取消清场，003 H2D 继续打印中。

## v155g/h · 2026-11-29 下午 · fix

**取件复查链三层妖连修——「H2D 还是坏的」终案（003 kumiko 真实取件被误报还在板上）**

- 实案时间线：003 打完（09:48）→ kumiko 14:29 真实取件+确认 → confirm 时刻程序判「板空」但像素 diff 53.66% 超阈 → v134 cautious 拦进二连确认 → 14:38/15:12 两轮复查跑的还是旧代码（**v155g 部署 restart 又被 ECONNRESET 吃了**——uptime 核验纪律再犯再录）→ 暗帧误判「有件」发 1/3、2/3 提醒 → 15:12 进程重启加载新代码 → 带灯复查正确判「板空」，但 kumiko 关门后门位与基准帧不同 → 像素差恒 56% → **v134 cautious 无出口死锁**（每轮「保留待核」永不放行）。
- v155g：复查拍照统一走 _snapWithLight（带灯+曝光稳定+黑帧护栏），与验收/基准/取图同协议——裸调旁路封死。
- v155h：cautious 二连出口——连续 ≥2 轮 cautious 且差分主判据一致判空 → 场景合法变化（门位/光照），摘闸+基准自校准吸收新场景；单轮仍保留（板位漂移防线不丢）。
- 部署纪律强化：v155h 起部署后当场 uptime 核验（0min/restarts+1/pid 变化三查）。
- 终验全绿：receiptHold []、visualPending 0、基准 16:21 自校准、003 留痕「连续二轮判空——取件闸自动放行，基准照已自校准」。54 套全绿。

## v155i · 2026-11-30 · feat

**暂停播报接报错码人话翻译——断料族 HMS 入库（曼波实案「其实耗材用完，人工续一下就能继续打」）**

- 实案：H2D 直打件昨晚断料自动暂停（HMS 131073），群播只发了裸码无人知道该干嘛；今晨曼波点破「这种情况有报错码，事实上耗材用完，人工续一下耗材就能继续打」——现场续料后已恢复 RUNNING 35%。
- 取证：暂停群播链 v125 就在（群播+留痕都发了），但只报裸码；v147/v148 建的 errorCodes describeHms 是**零调用死代码**——差最后一公里。
- 修复：①HMS_HEX 补 0200-000X 断料族（131073/131074/131078 = 0x00020001/0002/0006，曼波现场核对实锤）+ wiki 展示形态别名双收录 ②describeHmsDecimal 十进制拆键助手（高/低 16 位）③暂停群播/单据留痕接人话：`机端自动暂停：耗材用尽（AMS 断料暂停）（HMS 0200-0001 / 131073）（进度 33%）——人工续料后在机器屏幕点恢复即可继续打`。
- 部署后 uptime 三查通过（0min/restarts 72/pid 新）。55 套全绿（+断料族 6 项）。

## v155k · 2026-11-30 · feat

**手滑双交防护——「被打回」幻觉致二连打根治（江晨曦 012/013 X1C 实案）**

- 实案：江晨曦 13:52:45 交直角夹板（012）→ 13:53:37 **52 秒后**同文件再交（013）——两笔都建单成功、两次完整上传（543KB×2），X1C 同件连打两份（012 已完成+013 打印中）。提交人自述「第一笔被打回」。
- 真因：012 建单成功后**成功响应没回到浏览器**（当晚实验室网络抖动，xhr.onerror 报「网络错误」）——传输没断，断的是回执腿。提交人以为被打回，重交 → 双胞胎。同日多用户上传半途夭折孤儿与 kumiko 007/008 双胞胎（相隔 88 秒，双双在 P1S 排队待打）同族。
- 修复：提交入口加手滑双交防护——同账号+同文件名+同大小、已有单在活跃态（待审批/排队/打印链）、180 秒窗内 → 409 打回并指明已有单号与状态；过窗或旧单终态放行（刻意重复打印不受影响）。
- 现场处置（曼波令）：013 不停机，打完出第二份。kumiko 007/008 双胞胎已报备曼波待裁决。
- 部署 uptime 三查通过（restarts 74）。55 套全绿。

## v155l/m · 2026-11-30 · feat

**切片传输使用体验——「交了就排队中」全套因果反馈（曼波令「卡了说清楚是机器报错还是切片问题」）**

- 病根：提交成功即显示「排队中」却不说为什么排、排第几——用户误读成被打回 → 重交 → 二连打（012/013 同族）；叠加 v155k 防重 409 后观感「全都卡了」。曼波已把不用打的取消。
- v155l：①提交响应带 queueHint——按当下机队/闸态给因果一句话（有闸说闸/在打说打/有队说序+位次），前端 toast 直出 ②状态页排队单带排因副行（history 排队注释上浮）。
- v155m：①queueHint 因果分类补全——机器报错挂起（FAILED/故障态）→ errorCodes 码表人话 + 「修复清障后自动恢复，无需重交」；排队给位次（「你是第 N 位」）②状态页副行正则扩失败/报错/缺料/重排。
- 附：C5P 外部闸（垫柱1 直打残留）视觉判定板上有件（亮块+21.7 实锤、帧里可见白色残丝）——闸保持正确，等现场清板后 011/005 自动开打；autoDispatch 失败路径本就有优质申请人 DM（noSameModel/noCandidate 人话）。
- 部署 uptime 三查通过（restarts 76）。55 套全绿。

## v155p · 2026-12-01 · fix

**审批台全黑修复——v155 实体配对行嵌套反引号语法错误炸掉主 script 块（浏览器实测闭环）**

- 曼波报「审批台也坏了」（截图：主区全黑仅侧栏浮动）。
- 取证（浏览器自动化）：approve.html 主 `<script>` 块语法错误（`missing ) after argument list`）→ 整块不执行 → loadMe/renderIdentity/loginBox 显隐逻辑全死 → 三个容器（loginBox/noPerm/appBody）全部 display:none = 全黑。二分定位：v155 我写的「实体配对」行——`esc(rec.modelPairs.map((p) => \`「...\`)` 嵌套反引号内的 `（几何拟合' + (...) + '）'` 括号配对把外层模板串提前闭合（724 详情对话框 + 893 预览对话框两处同款）。
- 修复：两处改「箭头函数体 + 字符串拼接」，消除嵌套模板串。全部内联脚本 new Function 体检通过。
- 教训：模板串里写复杂映射必须换函数体——嵌套反引号+全角括号混排是人眼 review 盲区；**页面级改动必须开一次真浏览器看控制台**（node --check 提取块本次就是靠它定位的）。
- 附：辛 011 断料暂停识别缺口（闪铸 HMS「未知」）同族已列 v155i 后续；浏览器实测截图存 artifacts。
- 部署 uptime 三查通过（restarts 78）。55 套全绿。

## v155q/r · 2026-12-01 · fix

**C5P 报错识别播报 + 时间带文字重叠修复（曼波令「c5p 的报错识别和播报机制也没有做」+「打印状态渲染还是坏的」）**

- **闪铸 errorCode 通道接通**：抓 C5P /detail 原始报文——`status:pause` + `errorCode:"E0163"`，字段一直在，但暂停播报链只读拓竹 HMS/failReason，闪铸永远「HMS 未知」。E0163 = 断料暂停（曼波现场确认「耗材断料机器报错」实锤）入码表；`describeFlashforge` 查询器：已实锤码给精确语义+可执行动作，未实锤 E01xx/E02xx 走段级 fallback（不编造）。暂停群播/单据留痕双通道接入。
- **时间带文字重叠**：34px 塞两行 + `.viz-tl-name` 定义两次，文字层与进度填充同层糊成一团 → 46px、行高显式、文字 z-index:1。
- 边界诚实：码表新增条目只留 E0163 一条实锤，其余（E0160~E0165/E0201~E0210）初稿按段规律推的已撤回，不冒充官方语义。
- 56 套全绿（+闪铸码 5 项）。部署 uptime 三查通过（restarts 79）。

## v156 · 2026-12-01 · feat

**队列时间带泳道重设计——多机并行（曼波令「不同机子打印应该是并行的而非顺序」）**

- 设计根错误：v141 把全机队画成一条串行带（19m+2h5m+2h5m=4h29m）——多机同时在打，真实排空=各机道 max 而非 sum。
- 泳道模型：每台在打的机一条横道（「现在」起向右），排队单按 assignedPrinter 归道顺排，无指定机进「待分配机」道；全图统一比例（跨道可比长度），短道末尾灰色空闲段。总排空 = max(各道)。
- 实测（曼波截图同款场景）：全机队清空 ≈ 2h24m（C5P 道 2h5m+19m），A5P 道 2h5m 后 19m 空闲——并行语义正确。
- 静态资源版本号 bump（styles.css/viz.js → 20261201）防缓存旧版。部署 restarts 80。

## v158 · 2026-12-02 · feat

**「已取件」飞书快捷指令 + 取件通知 1h 节流（曼波令「提交人飞书发已取件就立刻触发放行」「通知频率降为 1 小时」）**

- **/picked（/已取件 中文别名）**：免取件码免确认——senderId（飞书 open_id）反查绑定账号，名下所有「已完成无回执」单逐单确认取件，触发视觉判定（板空即摘闸放行队列）。端到端实测：未绑定→引导 /print-bind；真实身份→「✅ 已取件确认 1 单」（顺手清了 003 积压回执）；幂等正确（二次调用如实「没有待取件的单」）。
- **取件通知 1h 节流**：复查 DM（sweepVisualPending）+ 确认人催取 DM（v155j）统一 30min→1h（PICKUP_REMIND_MS 环境变量可调）。
- 012（辛 搅拌器5）从待审批池放行入排队池——它卡池是因为提交时（11-30 22:30）v155n 尚未部署，现在同型号选机已可用（busy 排队语义接住）。
- 教训两则：①隔离快测 require chatService→dispatcher→manager 会真连打印机（require 即连坑三踩）——chat 层验证改服务器端跑；②`git add` 后 commit 体积异常要查行尾符（chatService.js 679 行变更实际实质 +35 行，-w 对照确认）。
- 测试污染自首：picked 端到端测试借曼波绑定 openId 发指令，003 回执 byId 落了曼波名（实际是测试触发，非本人操作）——已向曼波说明，如与实物不符可修正。
- 部署 restarts 4。56 套全绿。

## v158b · 2026-12-02 · docs

**网站使用说明书——guide.html（曼波令「在网站里也放一个使用说明书」）**

- 六节结构：①提交打印（切片 vs 模型两种走法对照表、闪铸工程 3mf 禁令、CAD 配对/复合件说明、排队回执说明）②排队与开打（四类排队原因表、泳道时间带指路、加急/取消/复刻）③取件确认（三通道：飞书发「已取件」/取件码/状态页，摄像头复核+TTL 说明）④消息通知（事件×方式×频率表、飞书快捷指令表）⑤常见问题（排队≠失败、网络错误自查、选机依据、暂停处理、视觉不符、直打监听）⑥规则与禁忌（空口确认警告/屏上取消不重发/直打无优先级/特种槽/双喷嘴/灯常闭）。
- 四页导航接入「说明书」入口；复用共享设计系统（styles.css + theme 切换 + status/fleet dock）；浏览器实测渲染正常（六卡全出+导航高亮）。
- 56 套全绿。

## v159 · 2026-12-02 · 顶层归档 `3627947` · fix

**全量审查修复批——四域并行审查收编（曼波令「全量审查并debug，尤其视觉模块/分发链路/模型拟合训练，全量推进，完成迭代和修复方案设计并部署」）**

- 审查架构：四路并行工位（视觉链/分发链/切片提交链/训练拟合链，异源 dev 单元）+ 主线自查（index.js 端点面/authStore/chatService/backup/config）。分发/切片工位途中撞配额限流按失败矩阵换组员重派完成；训练修复工位超时后主线收编（T1/T4 亲修，T2/T3 收编后完成）。
- **视觉 P0**：lowBed 信号在 analyzeBedPlateV2 出口全灭（v133 包装 V2 起）——v137/v153/v155f/v156b 四代升板协议在判定链全灭（_snapBestView 抬 Z 死代码、三链低位板复审恒不触发），测试断言写太松（lowBed===true || empty!==true 恒真）一直没抓到。修复=V2 全出口补 lowBed 传播（无基准路径 legacy 透传/有基准路径补一次块级定位），合成图断言修正（暗背景须高纹理否则连通域扩大化吞掉信号）。
- **视觉 P1×3**：过曝补救路径黑帧穿透（封闭机关灯重拍无下界→黑帧差分误放行，违背 v155b 承诺）；开灯失败完全绕过黑帧护栏（lit && 短路）；确认链基准错帧（自校准存首拍低位帧=v137 P1S 脏基准同款成因，_recheckWithLift 回传 snapPath 让判定与帧同源）。
- **v158b 拆键**：v158 把「重判节奏」与「DM 节流」合并在 lastRemindAt 一个键上——自动放行主力被 1h 通知节流拖慢（曼波令只管通知）。拆回双键：重判 30min（lastRecheckAt）/DM 走 PICKUP_REMIND_MS（lastRemindAt）；remindCount 只在真发 DM 轮自增（原灰区轮也烧 DM 名额）。
- **视觉 P2×5**：cautious 二连摘闸不再拿噪声帧自校准基准；像素 fallback 判空补 cautious 二连防线；picked 指令 ack.released 读不存在字段（恒 false 致放行无反馈）；自动重判有件补对冲轨迹（审计面「已确认取件」假象）；empty-baseline 端点暗基准拒收门限 60（v155e 在册项闭环，force 可越）。
- **分发 P1×3**：manager.js require('./dispatcher') 从 src/printer/ 解析到不存在模块——v59 📦 坞标与 v114「等取件」黄标两代功能上线即死（catch 静默吞 MODULE_NOT_FOUND，v98 静默断链教训重演），改 ../services/dispatcher + 静态锚 + 活体测试三锚；acknowledgeReceipt/_acceptanceOnDispatch 异步摘闸缺归属复核（拍照 10-15s 窗口内 manual- 运维闸被越权摘→新件直打未清板机台），对齐 v145 防线；reservation.js cand 漏排 storageHold（熔断机被写死 assignedPrinter 后分发时刻又被排除→指定机滞留）。
- **切片链 P1×2+P2**：群播卡 markdown 注入（buildReservationAlertCard/buildReviewResultCard 用户可控字段过 escMd，v62 审查漏网卡片）；切片桥超时 Windows 杀树（taskkill /T /F，原 child.kill 只杀直子留孤儿 Orca 烧 CPU）+ 失败/超时清半成品 + SLICE_DIR 缓存 TTL 回收（cleanupStaleSliceCache 挂 retentionCleanup 6h 节奏，7 天保留）+ workdir finally 清理（SLICE_KEEP_WORKDIR=1 可保留排查）+ cancelReservation 终态幂等。
- **训练拟合 P1×4**：modelFeatures 非流形边计数永不触发（arr.length<2 截断 push 使第 3+ 共边面永不入表→非流形误判闭合/孔数虚报，改无条件 push+非流形合成网格断言）；LOFO 折内统计防泄漏（foldSpec 每折用训练折重算 impute/standardize——全量统计让独特族拉偏坐标系致 MAE 偏乐观闸门失守）；ridge 置信度接 coverage 因子（原常量 0.6 恒过门控 0.55 无保护外推——深挖发现原测试预测点 holes_z=4 恒为训练分布外（训练派生口径恒 1），旧绿=门控失效的直接证据，按「断言到谁被选中」教训拆分布内/外推双锚）；摆向训评对齐（pickCandidate 空集回退全体候选对齐 modelOrient 执行语义，LOFO 闸门开始量真实行为）。
- 工程卫生：chatService.js/bot.js 行尾假 diff 清理（75/679 行假 diff→真实变更 9/8 行，v158 教训同款复踩已防：Edit 写入区段 CRLF 与仓库 LF 混排，提交前 file/-w 双查）。
- 测试：63 套 600 断言全绿 exit 0（基线 62 套 580 → +1 套 manager-display-status +1 套 card-escape +17 条新断言）。
- 部署：npm run push（SFTP 直传，restarts 见 push 输出）。
## v159b · 2026-12-02 · 顶层归档 `fea0574` · fix

**cautious 双条件补负方向边缘漂移——H2D 撞板实案根修（曼波问「为什么 H2D 上还有件结果有个填充件被放行打印了」）**

- **实案时间线**：制导件 9h33m 打完（13:22:16）→ 发单触发验收 `_snapBestView` lowBed → 抬 Z 40/80mm → 6 帧全判 empty（dEdge -2~-4 / pixel 18-30%）→ 13:22:50 假空放行 → 填充件（R20261201-004）13:22:55 开打 → 曼波机端拦停（13:23:26 人工取消）防撞板。
- **根因链**：①H2D 基准照 11-29 采于板位最低态——板面只露画面底边一条；②升板 80mm 后板面大量入画，与基准构图剧烈错位；③dEdge 大幅【负】（当前帧边缘密度远低于基准：金边+背景料盘纹理边缘多）；④v138b cautious 双条件 `dEdge > 1.5` 只防「边缘增多」方向，负方向漂移不触发 → 6 帧全直判 empty 假空放行。
- **修复**：cautious 判据改 `Math.abs(dEdge) > 1.5` 双向防——「边缘漂移」语义=当前与基准的结构差异大（不分增减），升板入画（负）与小件轮廓（正）都是结构信号。P1S 反光形态（pixel 7-9%/dEdge ±0.4）回归锚保持不误伤。
- **测试**：实案特征回放锚 2 条（`_internals.cautionCheck`——CommonJS 模块内部直调作用域函数，module.exports 换桩无效，判据回放走 _internals 导出与 paramModel 同款先例）。全套 63 套 602 断言绿。
- **现场处置**：板上制导件未取走前不重采基准（v155c H2D 白件脏基准同款纪律）；external 闸保持到件被取走；取件后重采基准+visual-release 清闸。H2D FAILED 态=填充件人工取消的机端残留属正常。
- 部署 uptime 三查通过。锚点 fea0574。
## v159c · 2026-12-02 · 顶层归档 `e5455b1` · fix

**双修——早期失败熔断 + 曝光态漂移防线（曼波令①「文件到机子断了的报错程序应该主动熔断取消掉打印并通知其报错而不是让我手动取消」②「修排队链路为什么他交的时候没有被视觉模块放行」）**

- **实案一（R20261202-008 填充件复刻）**：14:04:15 开打 → 14:05:52 HMS 196649（0300-0029 运动控制段未实锤码）暂停 **progress=0** → 系统只播报「等人工处理」→ 曼波被迫手动取消。**修①**：paused 事件 progress=0 且 start 后 EARLY_FAIL_ABORT_MS（默认 5min）内 = 文件级失败（切片设置/文件问题，机器根本没打起来）→ 主动熔断走 humanTerminateTask 收尾（opts 定制文案「系统熔断」防误读「人工取消」；挂残件闸+DM 申请人「修正切片后重新提交」）。progress>0 的暂停（断料等打印中问题）仍走等人工语义。env 可调 EARLY_FAIL_ABORT_MS。
- **实案二（R20261202-009 辛的新单卡排队）**：14:36:57 发单触发验收**有触发有拍帧**（板面全空），却判 occupied pixel 60% 卡闸。根因=基准（带灯态 median 90）vs 验收帧（曝光不同 median 114）差 24 点 → dBright+11.4 特征全漂假有件——H2D 相机自动曝光极活跃，基准随环境光过时。**修②**：analyzeBedPlateV2 判定前曝光漂移防线——`|cur.median-base.median| > VISUAL_EXP_SHIFT(15)` → 不判有件/空板直接灰区转人工（fail-closed）；lowBed 几何信号不受防线影响（几何先解构图再谈曝光，曾误短路 lowBed 出口已修）。
- 现场处置：防线首次触发正确 fail-closed → 人工确认板清 → admin hold/release 清闸 + 重采基准对齐当前曝光态（luma 110）→ R009 立即开打闭环。
- 测试：`_internals.expShiftCheck/cautionCheck` 回放锚 3 条（注意 15 是「>」边界差 15 不触发）。全套 63 套 603 断言绿。
- 部署 uptime 三查通过。锚点 e5455b1。
## v159d · 2026-12-03 · 顶层归档 `4349c5d` · fix

**指定机失联主动播报+DM（曼波令「体检一下打印系统工作状态，最近卡的单子分发和处理工作再次审查和迭代」）**

- **体检全景**：六机三闸三卡点逐一深挖——H2D/A5P 闸=板上真有件等取件（语义正确）；A1mini/C5P 断料暂停=夜间无人续料（DM 已发，正常等待）；C5P 大符 5m45s 暂停 E0163 断料非文件级失败（早失败熔断窗口差 45s 未触发=正确结果，断料该等人工）。
- **真病灶（X1C 实案）**：003-002 外骨骼 04:08 开打 → 6 分钟 FAILED（failReason 0x0300-4040 运动控制段未实锤码）→ 失败重排 → 但 X1C 整机**失联**（stateStale）+ FAILED 挂态指令免疫 → 重排单滞留 26h 无人知晓需重启。系统只记 console 日志不喊人；v131b 空转探测被 stateStale 正确防误判（失联机旧报文不可信，不能置闸）——防线都对，唯独没人被通知。
- **修复**：指定机不可用滞留分支加失联检测（stateStale）→ 群播「机器失联提醒」+ 申请人 DM「需现场查看/重启机器后自动继续」——1h 节流；忙机/闸等会自然恢复的场景不触发（只失联才喊人）。
- 现场待办（非系统可解）：X1C 需现场重启（失联+FAILED）；A1mini/C5P 断料续料；H2D/A5P 板上件待取。
- 测试：全套 63 套 603 断言绿。锚点 4349c5d。
## v159e/f · 2026-12-03 · 顶层归档 `f9d56ec`+`9e4d1a8` · fix

**取件闸自动放行失效双修——昼夜循环下基准每天过时（曼波问「取件闸为什么没有自动触发」）**

- **实案**：H2D/A5P 两闸挂 15h/12h 没放行。取证：visualPending 重判泵活着（30min 周期正常跑），每轮判定 uncertain/occupied——最新帧板面全空，判定却判有件。根因=基准（昨天 15:00 夜采 median 113）vs 白天帧（median 95）差 18：v159c 曝光漂移防线每天都会触发（昼夜循环下基准每天过时→防线把闸卡成转人工死循环，DM 3 次烧完后无声重拍）。
- **v159e 亮度归一化（第一刀，对了一半）**：median 比例缩放（界 [0.7,1.4]）吸收亮度差——deploy 后实拍发现 bright/dark 仍 dBright+12：**median 归一化对 bright/dark【比例特征】无效**（亮度≠对比度线性缩放），且 H2D 梯形带（42-98%H）混入背景，昼夜环境光直接改写 bright/dark。
- **v159f 通道降权（第二刀，正解）**：median 差 >8 时弃用 bright/dark 通道，只信 edge（Sobel 结构信号，与均匀亮度无关）；median 一致（差≤8）时三通道全权。防线保留为最后兜底（归一化界外的极端态）。
- **部署实测闭环**：v159f 上线后 sweep 重判判空 → 009 闸自动放行 → 006（高阳洋）开打；全场四台机同时运转（A1mini 夹爪续料恢复/C5P 大符续料恢复/X1C 外骨骼重启恢复/H2D 006）。
- 教训：①比例特征（像素占比）不能等比缩放——亮度补偿只对【灰度值】成立；②合成图锚设计前先探针 extractFeatures 的实际特征面（median 由梯形带主导≈板面亮度，背景亮度进不了 median——第一版锚设计错了重写）；③测试顺序依赖（边界锚依赖前锚的基准遗留状态）——锚要自含。
- 测试：真合成图锚（synthDayNight 双态）+ 边界锚，605 断言绿。锚点 f9d56ec/9e4d1a8。
## v159g/h · 2026-12-03 · 顶层归档 `ebd16d5` · fix

**双件——视觉块级自适应阈值 + 暂停态参与忙机排队（曼波令「曝光问题能不能通过迭代视觉方案解决，效果太差了」+「C5P 不是有卡排队的件吗为什么不打高阳洋的」）**

- **v159g 视觉判定块级自适应阈值**（曝光问题的正解迭代）：全帧 bright/dark 占比特征被昼夜环境光改写（v159f 弃用后只剩 edge 单通道判定变弱）——改为**板面 ROI 内 4x4 分块、跨帧阈值**（基准同块中位×整帧亮度比作参考，cur 块内像素相对参考±45 计偏离占比；块内中位自适应会「自噬」——大件占满块时块中位被件同化，12-03 回放实证——必须跨帧）。**构图一致性门控**：pixelDiff≤15% 启用块级通道（超阈块≥3 判有件/≤1 判空）；>15%（板位移动/换件必然发生）块内容对不上号，退 edge 单通道+必 cautious。真机三帧回放（H2D 基准/空板白天/有件白天）：空板判空 ✓ 有件判有件 ✓ 可分性实证（有件 6 超阈块 vs 空板 2 块）。
- **v159h 暂停态参与忙机排队**（高阳洋 R004/R005 实案）：C5P 大符断料暂停（等人工续料），凌晨提交的同型号新单「mini冰淇凌/z轴解锁」因 busySame 只认 打印中/FAILED 挂态不认暂停 → 同型号机「不存在」误报 → 转人工卡审批池 → 今早被取消。修复：busySame 补 `p.status === '暂停'`（断料/堵料暂停=等人工续料，续后恢复打印，排队单接上）+ `!p.stateStale`（失联机的暂停态不可信）。v119 补了 FAILED 没补 PAUSE 的口子补全。
- 教训：①合成图板边界穿块会让跨帧块阈值失真（板边界切在块中间，同块混背景+板）——本地锚只锁「不崩+不触发防线」，判空/判有件断言放真机帧回放（服务器侧）；②测试数据必须用生产登记形态（model='Creator 5 Pro' 而非 'C5P'——canon 表无 c5p 键）。
- 测试：v159h 排队锚（receipt-pool）+ v159e 锚改双底线（不崩+不触发防线），606 断言绿。
- 部署 uptime 三查通过。锚点 ebd16d5。
## v160a-e · 2026-12-03 · 顶层归档 `52caf8e`~`61cb4bd` · fix（多轮全量体检批）

**五线全量体检+五轮迭代（曼波令「多分发几个工位全量系统体检……做多轮全量审查，在保证所有用户的所有使用方法下都能有解，并跑通不同品牌机子的全功能对接……总架构连续迭代 5 轮以上后再向我汇报」）**

- **审查架构**：五线并行工位（A 用户全路径/B 跨品牌能力矩阵/C 状态机完备性/D 通知触达时效/E 前端用户体验）× 多轮迭代。第一轮派发撞 dev 池配额 1310 全灭 → 换 general-purpose（dev-swarm 轮转）重派 → 超 13h 长跑全回收。**派发事故记录**：workbuddy 池断连（model-not-found）后 general-purpose 的 dev-swarm 轮转同样有工位假死（running 但无活动），曼波提醒「注意子智能体失效模型更换」——B 线 4h 后自行完成，C/D/E 按各自节奏回收，无需额外换模型（metadata status=running 但实际在跑，假死判定需看 lastActivity）。
- **五线发现合并**：P0×8 / P1×15 / P2×15——总病根=「升级机制全链路系统性缺失」（状态停留超时→提高音量→换人 的链路不存在）+ announce 空壳 15 处假发送（注释声称已播报实际零触达）。
- **v160 首轮修复批（F1-F6）**：①announce 空壳复活为管理员简报通道（webhook 直发+30min 同名节流）②断料暂停 DM 申请人（30min 单节流）③审批提醒夜间积压晨发（dm-text 语义直达审批人）④重试耗尽终局 DM（不再误导「已重新排队」）⑤下发窗口取消竞态复查+停机止损（R1 P0：checkCancelled 通过后 startProject await 内取消=机器打已取消单）⑥持闸机直打登记跟踪（完成置新闸，防 24h TTL 撞板）。
- **v160b 二轮修复批（R3/R4/R5+E-P0）**：⑦滞留巡检升级链——打印中失联/暂停超 6h 按 FAILED 收尾重排，1h×3 催办+DM+简报（sweepStalePrinting 扩展）⑧存储熔断滞留 2h 升级提醒（申请人 DM+plaza，4h 节流）⑨放弃池死因标红对 member 可见（GIVEN_UP_IDS 填充前置，黄条按钮仍 reviewer 专属）⑩status/approve 白屏兜底（loadMe try/catch+服务不可达横幅+5s 自动重试）。
- **v160c 四轮（E 线 P0-4）**：index.html loadList 轮询静默失败兜底——try/catch+连续失败≥2 挂「连接中断自动重试中」横幅。
- **三轮 8899 通道探针（B 线 P1-3 落地）**：闪铸 8899 TCP 免认证口真机实测——**~前缀命令有效**（M115 回固件 v5.1.9/M114 回坐标），裸命令被静默吞；M601 控制会话可开（Control Success V2.1）；**G1 Z 移动未确证**（Z 值未变，需现场解锁后复测）。诚实结论：查询类可用、移动类待证——不半成品接入。
- **部署实测（五轮终检）**：H2D 恢复（重启后 IDLE）、C5P 续料恢复（大符 14% 在打）、X1C 外骨骼完成挂闸、A5P 001 完成挂闸、A1mini 夹爪暂停待续料。异常上报：C5P 在打已取消的大符单（闪铸取消两步式边界——机端吞了取消），需曼波裁决。
- 测试：全套 63 套 606 断言绿（四轮累计+4 断言）。锚点 52caf8e/809a37e/61cb4bd。
## v160c 补批 · 2026-12-03 · 顶层归档 `abe42ab` · fix

**X1C 空板判有件根修 + A5P 通道诊断（曼波实拍反馈「X1C 已经干净了但提示有件没取」+「A5P 实质上什么东西都没有」+「X1C 又没升板」）**

- **X1C 实案**：002（外骨骼）确认取件后视觉判「有件未取」DM 轰炸——实拍帧板面全空。取证：V2 差分判空达标（dEdge-0.33/dBright+1.72 全在阈内）但**块级通道 4 块超阈（dDark+20~44）直接判有件**——v159g 块级通道的跨光照误报（夜光下低尾分布剧变，median 差仅 3 骗过门控）。
- **修复迭代两步**：①漂移去除（减块间中位）——X1C 上无效（光照变化非全局均匀，是局部反光/暗角，中位漂移≈0 但局部块仍暴涨）②**阈值自适应**：bright/dark 判定阈值随块间漂移幅度放大（adapt=1+min(2,drift/10)）——件信号幅度远超光照底噪仍命中，光照误报被吸收；块级 hotBlocks 降为 cautious warn（不再直接判有件）。X1C 空板帧回放判空 ✓。
- **A5P 通道诊断**：HTTP 8898/8899 TCP **通**（/detail 返回 ready、M115 有回执）——机器活着且空闲；MQTT 推送间歇断（系统显示未连接根因）；8080 摄像头仍半死（RST）。**部分通**：控制/查询可用，状态推送与摄像头需断电重启固件。**A5P 8899 Z 轴探针**：~G91+~G1 Z5 后 Z 值未变——闪铸固件 v5.1.9 吞移动类 G-code，**升板维持不可行结论**（A5P/C5P 双机实测一致）。
- 测试：全套 606 断言绿。锚点 abe42ab。
## v160d · 2026-12-03 · 顶层归档 `7ab5fae`+`5d7f30a` · fix

**ERROR STATE 人话报错 + H2D 高阳洋件卡死根因链定案（曼波令「H2D 没有任何报错为什么打不了高阳洋的件」+「换打印速度提示被拒绝，操作指令链路所有机子的打通都有问题」）**

- **高阳洋四单卡死根因链定案**（逐单 history 溯源）：①003 等闸 3 分钟主动取消（用户操作）；②004/005 卡审批池 3h 被取消——busySame 不认暂停态+持闸机（v159h 已修）；③006 开打 2 秒失败（H2D FAILED 指令免疫残留）+重排。非系统「针对她的件」——是 H2D 连续故障窗口（撞板假放行→失联→免疫残留）叠加三个口子缺失，现已全堵。
- **ERROR STATE 实案**：H2D RUNNING 17% 切速度档被拒「ERROR STATE」——固件异常残留态（与 FAILED/失联翻转同族）拒绝一切控制命令（速度/移动全锁，截图移动区显示「已锁定」）。报错文案改人话：「固件异常残留（打印可能还在继续），需要到打印机屏幕确认/清除错误后重试；如持续拒绝请重启打印机」。606 断言绿。
- **行尾翻转第三踩**：client.js Edit 后整文件 LF→CRLF 翻转（1307 行假 diff）——还原提交 5d7f30a。三踩记录：chatService（75 行）/bot.js（679 行）/client.js（1307 行），Edit 工具在 LF 文件上编辑后写回时行尾翻转是系统性风险，提交前必须 file/-w 双查（已成文）。
- 部署 uptime 三查通过。锚点 7ab5fae/5d7f30a。

## v160f/f.1 · 2026-12-03 · 顶层归档 `e3273ff`+`1f6726a` · fix

**验收 cautious 判空死锁根治（C5P/H2D 双机卡死实案，曼波令「目前 c5p 交了件卡死，h2d 我交了件也卡死」）**

- **v160f 根因**：v160c blockWarn 扩面后「判空+cautious」成常态组合，旧逻辑一脚踢进灰区分支等「下个发单」重触发——而 `lastAcceptFor === recordId` 永久去重让同单永不重试，闸挂死到 24h TTL。修复：cautious 判空清去重键 + grayStreak 连判（2 轮 edge 稳定即放行），C 线 R6 就此根治。
- **v160f.1 二修**：v160f 放行判据 `abs(dEdge)<2.5` 比模块自身判空语义更严——模块 `occupiedHit` 只测正向（件只加边缘），负向 edge 是光照软化；C5P 三轮 -3.1~-3.3 被绝对值门误拦永放不了行。修正 `dEdgeC < 5`（略宽于 occEdge=4 线）。
- **现场验证**（pm2 日志）：C5P 012（垫柱 14214KB T3×2）与 H2D 014（PETG 1904KB）双双放行 PRINTING/RUNNING；连带 H2D 直打闸、A1mini auto_cali 校准闸、C5P 大符收尾闸三个外部门同批自动摘除。606 断言绿。
- 锚点 e3273ff/1f6726a。

## v161/v161b · 2026-12-04 · 顶层归档 `f40578a`+`0febecd` · fix

**CF 材料互斥闸三层拦截（P1S 打废实案，曼波令「PETG 和 PETG-CF 不能混用参数，遇到这种情况必须拒绝」→「不要人工，这种耗材不匹配问题直接拒收」）**

- **事故**：P1S 槽里是 PETG-CF，用户提交 PETG 件被 family 软匹配放行（`materialMatch('PETG','PETG-CF')='family'`）——碳纤维耐磨纤维磨坏普通喷嘴+参数档完全不同，机器打废。
- **v161 cfOf 边界**：`/(^|[-_])CF([-_]|$)/` 双方不等一律 false——基材↔-CF 拒、-CF↔普通变体拒；同 CF（exact）/同非 CF 变体（family）合法。三处同步：dispatcher.materialMatch 主闸、machineLearning 选槽、autoSlice.normalizeMaterial（未知 -CF 不再剥 CF 回落基材档切片，诚实抛错走人工预切片）。
- **v161b 拒收语义**：材料不匹配=确定性错误没有「条件恢复」可言——autoMapEntry 抛 `rejection:true` → dispatchLocked catch 走 humanTerminateTask 取消收尾（置已取消+DM 申请人改材料重提+残件闸），**不滞留队列不烧重试不进放弃池**；审批指定槽料型不符同款拒收；precheck 本地 materialMatch 副本（reservation.js）同步 cfOf——提交口 400 即拒并点明互斥语义。humanTerminateTask 守卫放宽（分发期任务未进 printing map 也能收尾）。
- **教训双记**：①「软匹配/降级兜底」类测试断言在事故后要随语义反转（color-dispatch/precheck/special-slots 三套旧断言正是事故护栏本尊）；②precheck 有本地复刻 materialMatch（避免 require dispatcher 连真机）——**改 dispatcher.materialMatch 必查 reservation.js 副本**，本次差点漏改。
- 606 断言绿（四套测试断言反转后全绿）。锚点 f40578a/0febecd。

## v162 · 2026-12-05 · 顶层归档 `a4631af` · feat

**状态量「视觉模块工作中」（曼波令「那就加一个状态量叫做视觉模块工作中」，背景：曼波问「为什么又卡了」——截图 005 排队实为闸摘后 2 分钟视觉确认窗口，用户看不见系统在推进）**

- 验收链三处落单据轨迹：发单触发验收启动 / cautious 连判轮次 N/2 / 持闸排队等待——排队用户页面可见「👁 视觉模块工作中…」进度而非静默等待。
- queueHint 提交回执同步视觉确认语义 + 确认取件立即放行提示。
- 部署验证：排队单轨迹实时显示确认轮次。锚点 a4631af。

## v163 五线全量体检第二轮（三批修复，2026-12-05）

**曼波令五线全量体检（A 用户全路径/B 跨品牌矩阵/C 状态机/D 架构轻量化/E 交互设计），五线并行 18-65 分钟回收（任务卡带行号锚+历史档案，效率翻倍），三轮修复批收编（蓝图 docs/audit-v163-blueprint.md）。616 断言绿。**

- **v163 轮1（`18792a7`，E/D 线收编）**：D 线 P0 manager 两处静默 catch 补日志（specialSlots 隔离/displayStatus 黄标断链不可再静默失效）；P1 visualPending 孤儿通道（_settleExternal/_gateResidueAfterStop 覆盖闸前清旧 rid pending）；E 线 qReason 正则补「视觉」关键词 + guide 版本号 v162。
- **v163 轮2（`4c0e112`，B 线收编）**：P1 /print 端点补品牌守卫（22 个控制端点唯一漏闸：闪铸直调 TypeError 500）；P1 机型别名撞穿品牌识别（capabilities REGISTRY 补 A5P/C5P/AD5X 行 + modelBrand 兜底正则同步）；六机型品牌判定矩阵实测全对。
- **v163 轮3（`9627536`，A+C 线收编，双 P0 根治）**：
  - **C1 P0**：sweepStalePrinting 6h 收尾 `printer is not defined` ReferenceError（v160b 引入，6h 到点必崩+单机毒化整轮巡检）——`failTask(task, {...state, id: printerId})` 一行根治。
  - **C2 P0**：v161b 拒收分支不清队列成永生僵尸（60s 重复收尾 DM 风暴+重启杀不死）——补出队 + `_rejectionNoted` 幂等标记。教训：**收尾动作必须伴随队列移除，幂等不能依赖 printing map**。
  - C3 humanTerminateTask 幂等标记（`_terminated`，守卫放宽后双 fire 防线）；C4 下载/切片分钟级窗口取消检查点×2；C5 取件码迟到回码防线四路径补齐（TTL/确认放行/复查二连）；C8 grayStreak 有件分支清零。
  - A 线 P1-2 纯灰区 lastAcceptFor 重置（v160f 漏网同款停摆——教训：修死锁要 grep 全部分支同款模式）；P1-1 无基准真实轨迹；P1-4 放弃池 DM 真实出路；P2-1/C7 轨迹节流防 HISTORY_CAP 挤爆。
- **v163 追加轮蓝图（`71bac32`）**：四工位并行任务卡（A 队列可视化/B 时间轴+向导+邀请码/C pure.js 拆分/D 8899 坐标+死代码）。
- 各批锚点：18792a7 / 4c0e112 / 9627536 / 71bac32。

## v164 · 2026-12-05 · 顶层归档 `5a01abd` · feat

**追加推进轮全量落地（曼波令「都推进都做」——四工位并行+主线接线，「工位到 manager 层、端点主线接」避免半成品）**

- **A 工位**：E-b 队列可视化全量版——status.html 六机泳道+待分配道+闸/熔断徽标+空态；loadQueueOverview 15s 节流。
- **B 工位**：E-a 单据时间轴（6 阶段节点分组+状态高亮）+ E-d 拒收自查向导（材料类三步指引+重提按钮）+ A-P0-1 邀请码地雷拆除（失败响应自适应输入框）。
- **C 工位**：D-4 pure.js 拆分第一步——`src/services/dispatch/pure.js` 399 行 22 导出零真机依赖（materialMatch/colorDistance/autoMapEntry/buildAmsMapping/isLocalTask 系/brandForFile 系/loadTaskFile），dispatcher 3876→3561 行；reservation.js 改 require 消灭手抄 materialMatch 双份口径；测试锚同步 2/6（教训：锚清单一开始不全，6 个只改 2 个先红后补）。
- **D 工位**：8899 `queryPosition()`（~M114 一查询一连接 3s 超时 + `_parseM114` 纯函数）+ P1/A1 RTSPS 死分支收紧 + 协议资产标注；F 工位后续接 8898 三命令协议层（setSpeed/setFanSpeed/setTemp + _waitForDetailReflect 回读验证——受理≠动作不假成功，灯控前车之鉴）。
- **主线**：`/api/printers/:id/position` 端点（reviewer+）+ E-c 催办端点（`POST /api/dispatch/queue/:id/nudge`，nudgeQueueHolder 每单每日 1 次节流+固定话术社交护栏+manual/external 闸分流拒办）。
- 616 断言绿。锚点 5a01abd。

## v165 · 2026-12-05 · 顶层归档 `54e7087` · feat（已部署，health 200 六机全连）

**三线合一：gates 上下文收敛 + 闪铸 8898 三命令端点 + printers 路由组拆分（曼波令「继续推进」）**

- **gates 六闸收敛**：receiptHold/receiptHoldAt/releaseGate/externalBusy/visualPending/_externalWatchState 收敛为 `_gateSet/_gateClear/_gateSnapshot` 三原子方法（字段名保留渐进迁移），12 处挂/摘闸点迁移。**迁移即修漏 ×2**：TTL 放行路径漏 `_externalWatchState` 清（v145 releaseHold 同族漏网）、与门开闸漏轮询态+C5 迟到回码清。不可迁三处：failed-stuck 标记/holdQueue manual TTL 豁免/externalBusy 数据载体。教训：**防线补齐要枚举全路径全集，收敛单口才结构性根治**（v130→v131b→v145→C5 四代热修反复打补丁的根因）。
- **闪铸三命令**：协议层（printerCtl_cmd/temperatureCtl_cmd + `_waitForDetailReflect` 回读验证，reflected:false 如实返回不假装成功）+ manager `setFlashforge*OnPrinter` 转发（命名避开拓竹同名）+ HTTP `/api/printers/:id/ff/speed|fan|temp`（reviewer+，**reflected:false 回 202**）。
- **printers 路由组拆分**（G 工位）：33 端点 → `src/routes/printers.js`(703 行)+`src/routes/shared.js`(44 行，findApiPrinter/切片预览缓存族单一来源)，index.js 2991→2339 行。防护三件套：启动路由自检 fail-fast（字面路径不得落 :id 后）+ `test/route-shadow-test.js` 六断言 + 挂载序静态锚；special-slots-test 锚改读 printers.js。
- 生产验证：部署后 `/api/health` 200、六机全连、errlog 仅已知噪音。锚点 54e7087。

## v166 · 2026-12-05 · 顶层归档 `673532c`+`234765a` · refactor

**拆分双批：acceptance.js（验收+闸运维域原型挂载首例）+ reservations 路由组（曼波令「继续推进，本轮完成后推进文档维护和git维护」）**

- **acceptance.js 拆分**（`673532c`）：29 方法（acknowledgeReceipt/resolveVisual/sweepVisualPending/holdQueue/releaseHold/_snapWithLight/sweepChamberLights/sweepStorageHold/sweepReceiptHoldTtl/nudgeQueueHolder/issuePickupCode/confirmPickupByCode/manualDispatch 等）迁 `src/services/dispatch/acceptance.js`（1315 行）。`installAcceptance(proto, helpers)` 原型挂载——**helpers 注入** storeSafe/notifyUserDm/isUnslicedFile/PICKUP_CODE_TTL_MS（模块级函数/常量 require 不可达，单一实现不复制，方法体内引用名照旧）。方法体逐字迁移零逻辑改动、JSDoc 随方法走防孤儿注释、内联 require 相对路径 +1 层。dispatcher.js 3593→2321。三处静态锚同步（dispatcher-test v162 锚 src+acc 合计/receipt-pool TTL 锚/storage-hold 方法锚改读 acceptance）。
- **reservations 路由组**（`234765a`）：21 端点（含 500 行提交口 POST /）迁 `routes/reservations.js`（949 行）；index.js 2339→1304（两轮累计 2991→1304 减 57%）。shared.js +191 行五公共件（slimReservation/assertCanManage/handleAutoDispatchFailure/buildMeshPreview/upload——**multer upload 必须模块头就位**，放文件后部会 TDZ ReferenceError 实测修过）。
- **自检方法敏感化**：遮蔽只发生在同 HTTP 方法内——首轮把 `POST /` 误判遮蔽，收紧为按方法分组比对后**实战拦出 `POST /:id/slice-preview` 在提交口之前的真实序漂移**，提交口物理上移字面段；printers/reservations 两边同步升级。
- **碰巧通过锚**：receipt-pool 锚 indexOf 失配返回 -1、slice 空串恒「通过」——诚实化修复；G 工位建议此类锚专项扫描（v167 执行）。
- **部署闸偶发抖动**：push.js 测试闸拦于 receipt-gate 13/1——setImmediate+固定 80ms 窗口断言负载高时偶红，复跑 14/14 绿后重推成功（v167 改确定性等待根治）。生产 health 200 六机全连。
- 文档批（`ff81ffd`）：DEVLOG v162-v165 归档+头部指针链瘦身/README 补三段/guide v165/蓝图轮次记录。
- 全量 598 断言绿。锚点 673532c/234765a/ff81ffd。

## v167 · 2026-12-05 · 顶层归档 `633d8ca`+`679c89f`+`f2cc984`+`c58f888`+`d78782f`+`8f3722e` · refactor/feat/fix（已部署，生产验证全过）

**结清轮 + 第三轮五线体检（曼波令「把所有未完成项目一次结清，完成下一轮相同的审查和迭代设计工作推进」）**

- **结清批（v167a/b）**：四工位并行（文件域互斥）——D1 拆 settle.js(12 方法)/external.js(4)/matching.js(10)，dispatcher.js 2321→1255（**三轮拆分累计 3876→1255 瘦身 68%**）；D2 拆 training(20)/dispatch(11)/auth(11)/print(9) 四路由组，index.js 1304→407（**三轮累计 2991→407 减 86%**），挂载序保持原注册序；A2b 三命令前端指令条/打印态守卫/半死标接线/基准采集板空防呆/startPrint 三层死链+sftpPut+ssh2 退役。**三 dev-worker 工位同撞 bigmodel 5h 限额（08:58 重置）——主体工作均已完成、中断在验证收尾，主会话接手收尾**：修 A2b 自相矛盾的退役锚（函数删了注释撞锚）、补打印态守卫前端置灰、还原两测试文件 Edit 行尾翻转（第 5/6 踩）。
- **主线接手死代码清理**：v128 与门死链整条退役——releaseGate 全仓零写入死 Map（三代 grep 实锤）+`_autoGateOpen` 恒假+`_maybeOpenGate` 零调用方；matching.js 恒假项等价化简；completedCount 只写不读字段（旧持久化数据容错忽略）。
- **拆分完整性回归测试 split-integrity-test**（10 项）：静态「拆分文件引用主文件模块级符号但未 require 也未经 helpers 注入」（C1 同款 ReferenceError 的结构性防线）+运行时挂载完整性（53 方法全在原型、无空壳/重名/与主文件冲突）。
- **真机核验 5 项收口（A5P/C5P 空闲态）**：闪铸三命令机端全 ACK `{code:0,Success}` 但**空闲态全部空转**（速度/风扇/目标温度一个不变、喷嘴不加热，双机一致=固件族共性）——「受理≠动作」实锤，reflected 回读+HTTP 202 语义正确且必要；本地钳位 200→150/10→50 ✓、非法入参 400 ✓、五回读字段双机真实存在 ✓。据此加 manager 打印态守卫（仅 PRINTING/PAUSE 放行，生产验证：空闲 A5P 调 speed → 400 人话拒绝）。**open_thread：打印态生效性核验**（下次闪铸机在打时 `node scripts/ff-verify.js <id>`）。核验脚本留档 scripts/ff-verify.js。
- **测试卫生**：receipt-gate 固定 80ms 等待改确定性轮询（部署闸偶发假红根治）；碰巧通过锚四处加存在性守卫（failure-report 否定断言窗口改「到下一方法定义」防截断恒真）。
- **第三轮五线体检**（对象=HEAD 679c89f，general-purpose 只读）：**P0 零、P1×3**。B 线 22 控制端点×品牌守卫矩阵全闭合；C 线与门化简等价（全历史 grep 零写入+探针 21 项）、收尾链四件套矩阵全格 ✓、闸 Map 直操作无漏迁；D 线依赖零环/helpers 注入零冗余/启动时序零改动；E 线信息保真度倒挂确认消除。
  - P1①ssh2 注释事实错误（A2b 退役 sftpPut 时误称「依赖可移除」——push.js 部署链活消费，照做则 npm run push 断）：注释纠正+固化测试锚。
  - P1②催办半截工程：v164 只做了后端端点，三页无一前端按钮（E-1 待 F2 批）。
  - P1③时间轴归组错位：视觉进度文案含「确认通过」被正则先判成审批节点（根治=history 类型化，F1/F2 批）。
- **收编小修批（v167c）**：start() 首轮对账 `.catch(()=>{})` 补日志（重启自愈主链静默失效）、镜像写回吞错六处补日志（isMirrorTask 零生产者遗留分支）、autoMapEntry 死解构、rgbToHex 上移、sweepVisualPending 过时 v128 JSDoc 改写、light 端点闪铸回执如实、receiptHold catch 补 warn、failed-stuck「故意不走 _gateSet」注释钉死、幂等标记仅内存态契约注明。
- **A2a 前端遗留（v167d）**：取件确认两段化（visualPending 中间态不撒花）、external 闸指路三处死路修复（原引导确认一张不存在的单）、申请人指定特种槽位审批人三处可见、词汇统一、单据总览预计时长列+日期筛选。
- **capabilities 单一事实源迁移①②（v167e）**：SUPPORT 表 15 命令×品牌×状态+supports()，manager 两守卫谓词改走矩阵（零行为变更），新测试 10 项含矩阵一致性；③④步留下轮。
- 文档：DEVLOG v166 入册、ONBOARDING 目录地图对齐拆分后结构、README 闪铸直控段补真机核验行为、guide v167、蓝图五线裁决。**环境事实**：小电脑是 Windows（Git Bash，home=C:\Users\mechax）。
- 618 断言绿（66 套）。生产验证：全部路由组挂载生效、halfDead 透出、打印态/品牌守卫生效、退役端点 404、errlog 无 ReferenceError/TypeError（C5P 8899 ECONNREFUSED 属机器侧，A5P 实证可用）。

## v168 · 2026-12-05 · 顶层归档 `89de274`+`21db6e2`+`78b0db8` · feat/docs（已部署，生产验证全过）

**history 类型化批（第三轮 D/E 线契约落地，F1 后端+F2 前端+三项裁决）**

- **F1 后端地基（v168a，89de274）**：`HISTORY_EVENT_TYPES` 受控词表 19 值导出（非法 type 抛错）+`buildHistoryEntry` 统一构造（meta={type,data} 可选，无 meta 逐字段兼容旧形态）+appendHistory/updateStatus/acknowledgeReceipt meta 透传（回执条目默认 receipt-ack、取件码覆盖 receipt-code）；18 处调用点补 type、文案零改动；getQueueSnapshot 补 `holdAt`（E-4 等待时长透出，机名→id 走 printerManager 解析链）；持久化零迁移（旧 JSON 无 type 原样保留，正则兜底由 HISTORY_CAP=200 滚动自然冲完）。
- **裁决三项**：①机端自拒分族判据=文本 `/口径|材料|文件|切片/ → reject-material` else `early-fail`（与 errorCodes 语义对齐）；②词表扩 `cancel`/`fail` 两值（19 值全集），三调用点补 type（settle 打印失败重排→fail/matching 回执丢失补记→queue 复用排队族/reservation 取消预约→cancel）；③蓝图「19 处」系笔误、实落 18 处，按实数对齐。
- **F2 前端消费（v168b，21db6e2）**：E-1 催办按钮落地（排队中+本人+已指定机+持闸真单号才渲染；POST nudge 200 toast+置灰「今天已催过」、400 直接转后端文案、external-/manual- 闸不渲染、防连点）——v167 体检 P1②催办断链收口；时间轴 STAGE_BY_TYPE 16 type 优先归组+词表外落正则（P1③归组错位根治，回归用例锁「👁 视觉模块工作中」归「视觉确认」）；qReason REASON_TYPES 8 词/拒收向导 reject-material 精确替代关键词/manual- 闸三处改「运维压闸请联系管理员」（原点击必 400）；文案卫生批 7 处+guide 补队列总览卡与催办说明+加急句纠正（表单无加急勾选，唯一路径=勾「高速打印」联动）；E-4 等取件道「已等 Xh/24h」。
- 测试：history-types-test 13 项（词表冻结锚+18 调用点静态锚+note 逐字零改动锚）+history-render-test 26 项（含时间轴归组回归用例）；657 断言绿（644→657）。
- 生产验证：health 200（phase=local-webapp printers=6 三连稳）、四页面 200、error log 无新增（重启后零 ReferenceError/TypeError）；queue 当时空（n=0），holdAt 逻辑由单测锁定。

## v169 · 2026-12-05 · 顶层归档 `bc20bb1`+`386a4e7`+`118afb4`+`8442459` · feat/docs（已部署，生产验证全过）

**语义层迭代 + 交互简化 + 耗材匹配特征回归底层（曼波令三合一；四工位只读勘察/发散先行 + A/B/C 三线并行）**

- **勘察三实锤（耗材链路工位）**：①决策零留痕——buildAmsMapping 结果只随帧下发，候选槽集/色差/命中级别全不落盘、dispatchStats 结算无 slot 字段（特征回归无样本源）；②machineLearning._cover 的 _fam 剥后缀比对无 v161 CF 互斥闸（PETG 槽误判覆盖 PETG-CF 需求，选机→映射层拒收白选）；③chooseTrayForTask（v85 线性打分）全仓零调用死代码，骨架可作规则基线。
- **A 线底层三件套（主线亲自，L0）**：materialLedger.js 决策台账（jsonl：decision 快照[task 特征+printer+候选槽全量+mapping+method auto/prefTrays/prefTray+colorNotes+basis] / outcome 回联[success/fail/cancelled+actualMinutes+reason]，pair() 训练样本流，PRINTER_SNAPSHOTS_DIR/material-ledger.jsonl、MATERIAL_LEDGER_FILE 可改，旁路失败不阻塞）+ trayScorer.js 评分器插槽（installScorer(name,fn) 契约+规则基线[v85 权重：level 1.0/0.6−色差/1000+成功率×0.2+余量×0.15+active×0.05]+MODES shadow 默认只记录不生效/fail-open 评分器崩溃回规则基线每器 warn 一次）+ 三接线（dispatcher 开打落账 task.decisionId、settle completeTask/failTask/humanTerminateTask 三时机回联、buildAmsMapping 内 shadow 评分随帧返回 basis 并入台账）。**算法侧协作契约 docs/material-scorer-contract.md**：三铁律（硬闸不可翻案——CF 互斥/特种槽/外挂排除在候选收集层已完成；fail-open；ranked 必须是 candidates 子集排序）+数据局限（样本冷启动/color 双轨/method 过滤）——git 算法协作者照契约填插槽，TRAY_SCORER/TRAY_SCORER_MODE 环境变量控制。
- **_cover CF 闸修复（v161 同族漏洞）**：改走 pure.materialMatch 权威口径；`!wt||Boolean(materialMatch(wt,tt))`——**布尔陷阱教训：materialMatch 返回 'exact'/'family'/false 三态，`!= null` 判空对 false 恒真**（第一次修复即踩，探针抓出）。四例回归锚进 tray-scorer-test：CF 需求+PETG 槽拒选/HT 需求+PETG 槽 family 放行/exact 零回归/闪铸空料名外挂豁免零回归（v155n）。
- **B 线语义层速赢（工况管道工位实锤：数据在 /api/printers 全量透出，断点在消费端）**：index.html 排队单行内+队列时间带 join __printers 实况（「📍 P1S 打印中 42%·剩 18min·喷嘴 220°C」；喷嘴≥45°C 才显示防室温噪音；故障仅活动打印或在打痕迹时报——固件不清 print_error 空闲残留码不吓人；HMS 24h 时效）；chatService /print-status 补 hms/printError/stateStale 人话（errorCodes 翻译、DEC_CODES 机读码过滤）。queue-live-test 20 断言。
- **C 线 UX 速赢（交互摩擦工位产出 10 条，7 条 S 级取 3 条）**：fleet-dock 回执弹窗补 visualPending 中间态（与主页面「回执已落即不出按钮」同口径——任务卡原表述与实现口径相反，工位按主页面代码口径修正）；guide /print-list 文案对齐实现（全队单）+指令表补 /print-ams /print-pending；approve 驳回 prompt→页内 dialog（4 快捷理由 chips+自由文本，doReview 口径不变）。ux-polish-test 9 断言。
- **保护性摩擦清单（勘察裁决勿砍）**：取件两段化确认/取消停止丢弃复刻 confirm/催办每日节流/180s 防重。
- 语义层后续候选留档（发散工位 Top3）：note 由 type+data 自动生成（formatter 在 buildHistoryEntry 强制档防手写惯性复活）+关键节点 DM（开打/可取件）+渐进披露（jargon 收 details）。
- 全套测试 exit=0（v168 后 657→~700+，新增 tray-scorer 20/queue-live 20/ux-polish 9）；生产验证：health 三连稳、三页面 200、六项新功能页面内容全在位、errlog 无新增异常。

## v161a · 2026-12-06 · 顶层归档 `2bd7eac` · fix（已部署，生产验证全过）

**视觉灰区死循环根治（C5P 12-06 实案 evt_101——曼波令「一定不要人工」）**

- **实案链**：R20261205-002（卢裕阳）回执已落但 C5P 取件闸视觉复查连续 4 轮灰区（edge 稳定 -2.62~-2.75 板真空 vs dBright +4.84~+6.25 房灯抬升亮通道）→ 转人工无人接 → 静默死等 24h TTL → 卢的 007（指定 C5P 唯一同型号）白等 2h。解卡=resolveVisual taken 人工放行（曼波先放行裁决）。
- **V1 判定矩阵光照型灰区降级**（visualEvidence.js else 分支）：edge 空板侧（≤empEdge）+dDark 未动（≤empBlob）+dBright 超限+块级 drift≥3（max(|driftB|,|driftD|)≥VISUAL_LIGHT_DRIFT，默认 3）→ 判空+cautious 走既有二连链（基准不自校准）；lightGrayDowngraded 标记随返回值/note/样本 label 透出；occupiedHit（edge≥4/块级离群）在前短路，真有件不进降级；dDark 超空板侧不降级（暗通道动了=可能深色件）。**阈值定标走实案回放**：C5P.features.jsonl 106 uncertain 样本中 driftD 5.78~8.35 稳定超线而 driftB 0.76~2.73 不稳——漂移可能在任一通道显影，取双通道 max。
- **V2 发单链 stableEmpty 拆通道**（acceptance.js）：挖出隐藏 bug——原 `|dEdge|<2.5` 双向判据把实案 -2.70 误拒（负向 edge=光照软化非有件信号，v160f.1 早有口径但此链未对齐），这是「三项判据一个没过但板真空」的第二层原因。改三段：edge 空板侧单向 `<5`（负向放行+正向留 occEdge 缓冲）/ dDark 单向 `<3`（涨=可能深色件）/ dBright 超限须 lightDriftEvidence 旁证（V1 标记 || 块级 drift≥3）。
- **V3 双链灰区升级绝不静默**（sweep `p.grayCount`+发单 `st.grayCount`）：≥3 轮（VISUAL_GRAY_ESCALATE）DM reviewer/admin（authStore.listUsers 过滤 role+feishuOpenId，12h 节流 VISUAL_GRAY_DM_MS）+history 落 `gray-escalate` 轨迹——人工链断了必须有人被叫醒，不再静默死等 TTL。
- 测试：visual-gray-zone-test 21 项（实案 8 组特征回放矩阵[4 灰区全降级/2 occupied 全拦/2 empty-ok 不受扰]+4 反例[局部亮斑无漂移证据/edge 越线/dDark 超限]+判定公式原文字串锚+V2 实案值回放+V3 双链锚+节流节奏回放+协同语义[cautious 二连链消费/基准不自校准]）；history-render 版本行锚随批改 regex（v168 文档批起不再钉死）。
- 部署插曲（教训）：push「完成」后 health fail 20min——本机 WiFi 漫游切 AP 致 31.x 段隔离（ping 网关 31.1 不通），非部署失败；后台探针等恢复后重验，且**首次重部署 grep 代码串为 0（SFTP 静默失败）→ 重跑 npm run push 成功**。生产验证：光照型降级代码串在位、health 三连稳、errlog 无新增；007 已于 18:40 完成，C5P 新闸（007 自身等取件）下轮视觉复查=新判定矩阵首次实战。
- 教训四条入档：①同仓多处判据口径漂移（v160f.1 的负向口径没传导到 stableEmpty 链）——改判据时 grep 全部消费点；②阈值必须回放样本 JSONL 定标，凭空拍必翻车；③测试锚定公式原文防静默改写；④部署失败判定前先 ping 网关区分本机网络 vs 目标机，SFTP「完成」≠真传上（重部署核验 grep 代码串）。

## v170 · 2026-12-06 · feat/fix（曼波令「24h 自动取件也去掉，一切以视觉模块为准，把曝光、板子姿态等问题都继续迭代解决」三线批）

**L1 取件闸 TTL 自动放行退役 + L2 曝光异常升级链 + L3 闪铸板子姿态软迭代**

- **L1 TTL 退役（闸收尾权全权移交视觉链）**：`sweepReceiptHoldTtl` 重写为**滞留升级巡检**——挂闸超阈值只做申请人 DM+plaza 播报+history 落 `via:'escalate'` 轨迹（4h 节流 `_holdEscalate`），**绝不摘闸**；manual-/external- 豁免照旧。config `receiptTtlHours` 默认 24→2、语义改「滞留升级阈值」（键名保留——receipt-pool-test 静态锚+env 兼容，改名不值当）。TTL 文案 17 处跨 6 文件全替（guide/index/status 前端「等视觉确认板空后自动放行」口径）。方法名/定时器名保留只换语义（测试锚引用最小扰动）。退役即断言反转：receipt-pool-test 超时闸必须保持+`_gateClear`/`trigger('receipt-ack')`/`via:'ttl'` 三静态绝迹锚。
- **L2 曝光异常升级链（黑帧/过曝/拍照失败不再静默死等）**：复查链（pending 态 `p.camFailCount`）+发单验收链（st 态 `st.camFailCount`）同款——拍照失败累积 ≥VISUAL_GRAY_ESCALATE(3) 轮 DM reviewer/admin（12h 节流 VISUAL_GRAY_DM_MS），成功判定轮清零。原实现失败静默 return 等下轮，灯控/相机持续异常=闸静默死等（evt_101 同族）；TTL 放行退役后升级叫人是唯一兜底。
- **L3 闪铸板子姿态软迭代（lowBed 无 Z 通道的替代出口）**：
  - **M114 姿态上下文 `_poseContext`**：闪铸 8899 queryPosition 查 Z——Z<10mm=板位偏低**姿态正常**（板面沉出视野非异常），note 带证据让升级 DM 有据可依；Z 不低仍 lowBed=构图异常（相机偏移/板未落轨）。查询失败静默（8899 半死不阻塞判定链）。G1 Z 抬升 12-03 双机实测被固件吞——不动机械，软迭代。
  - **lowBed 软复审判定器**：`analyzeBedPlate` 收 `opts.wideBlock` 放宽板面块判据（std<40/亮度窗±110/warm>6/**位置先验解除** minRow=0）——低位板板面只露底边时放宽窗能把「露出的板面+其上大件」收进 ROI 尽力判。V2 入口/legacy 两处调用透传 opts，曝光漂移出口宽窗灰区同样 fail-closed。
  - **三重护栏**：①只采信明确结论（empty!==null），仍灰区维持 lowBed 原判转人工；②宽窗判空**强制 cautious**（legacy 出口+V2 出口双覆盖）——视野不全绝不当干净判空直摘；`_lowBedSoftRetry` 消费端校验「判空无 cautious=实现漂移拒绝采信」；③判有件天然 fail-closed（件阈值不随宽窗放宽）。**external 链无二连轮次结构，cautious 判空一律闸保持转人工**；复查/accept 链 cautious 判空走既有二连/grayStreak 链。
  - **softVerdict 形状契约**：软复审判定挂 `snap.softVerdict` 随帧透出，**_snapBestView 返回形状不变**（首版 `return {snap, verdict}` 包装对象会让 4 个按 snap.ok/.path 消费的调用方误判拍照失败——收尾检查抓出修正）；三个判定消费方（复查/external-release/发单验收）优先采信 softVerdict 并跳过全窗重判/抬 Z 复审（同一张露底边帧全窗判定大概率又 lowBed/灰区，重跑会把放宽窗明确结论洗掉）。
- **TDZ 实锤**：软复审灰区出口首版引用 `features` 在其声明前——软复审一进灰区必 ReferenceError，L3c 测试设计时顺带发现（编辑期自查）。
- 测试：**visual-pose-test 新建 16 项**（宽窗布尔逻辑回放/三护栏锚/softVerdict 形状契约/V2 opts 透传锚/_poseContext 静默锚/双分支姿态上下文锚/基准采集形状回归）；receipt-pool-test TTL 断言反转+_holdEscalate 节流+external- 跳过；history-types ⑥b 文案零改动锚随批退役（含被删 TTL 文案）；history-render extGate 锚更新+反向断言（!includes '24h 自动放行'）。全套 npm test exit=0。
- 部署与生产验证（待补：锚点+验证结果）。

### v170a · 2026-12-06 · fix（v170 部署后生产 errlog 巡检抓出）

**announce 简报通道 P0：https webhook 用 http 模块发送——v160 复活以来假发送**

- **实锤链**：v170 部署后 errlog 巡检见 `[简报] 分发放弃卡 R20261206-002 组装失败: Protocol "https:" not supported. Expected "http:"`——`announce` 简报通道（v160 复活的 15 处调用点：改派建议/缺料/放弃池/失联播报）用裸 `require('http').request` 发 `https://` webhook（PRINTER_ALERT_WEBHOOK_URL 实配），Node 直接抛 Protocol not supported——**v160 复活以来管理员简报从未真正发出过**（每次都打「组装失败」warn），且三元式 `startsWith('https') ? webhook : webhook` 两分支相同=写残的实现。
- **修复**：`const transport = webhook.startsWith('https') ? require('https') : require('http')` 按 scheme 分流；顺手补如实日志（非 200 响应打 HTTP 码+body 前 120 字）+timeout destroy（原实现超时静默挂）。
- **防线**：dispatcher-test 新增 v170a 静态锚（https 分流判据在位+恒等三元残骸绝迹+非 200 如实日志锚）。
- 与 v170 主批同属「绝不静默」主题：v160 复活 announce 时的审查只查了「调用点有没有接」，没实测「发出去的报文长什么样」——webhook 域名是 https 而代码模板抄自旧 http 时代，测试断言又只锚「代码在位」不锚「发送成功」。教训：复活假发送通道时必须有一次真实发送验证。
- 部署随 v170 第二次 push（同版热修）。生产验证：https 分流代码串在位（grep=1）、errlog 零 ReferenceError/TypeError/SyntaxError、health 双 200（printers=6）、v170 主批三代码串（softVerdict×11/wideBlock×13/滞留升级×11）在位、guide/status「24h 自动放行」文案绝迹（grep=0）。

### v170b · 2026-12-06 · fix（曼波贴图实锤「播报不明不白」）

**announce 简报 text 消息双毛病——详情截断+markdown 裸露，改卡片通道**

- **实锤**：群里缺料提醒只有「** ⚠ 有 1 个打印任务因缺料等待**」一行——①旧实现把卡片文本化只取 `elements[0].content`（标题行），缺什么料/哪台机/处理指引（elements[1+]）全截掉；②`msg_type:'text'` 不渲染 markdown，`**` 裸露。
- **修复**：announce 改走 `bot.sendMessage` 卡片通道（fetch 原生 https+markdown 渲染+全 elements 保留），字符串 card 包 `buildTextCard(name, card)`（name 当标题）；v170a 的手工 http/https 分流随之退役（sendMessage 内 fetch 处理+非 0 code 如实抛错）；onError 回调/30min 同名节流保留，`targetUrl` 第 4 参改为真实消费。
- **验证**：测试闸 75 套全过；部署后生产侧走等价路径（buildTextCard+sendMessage+同 webhook）真实自检一条成功——v170a「复活通道必须真实发送验证」教训二次执行。
- 附：A5P 复刻件 R20261206-003 当天全链零人工打完（395 层）+004 自动接棒——完成弹窗挡控制链被 cleanupMachineAfterJob 自动清屏打断（热修51 机制首次实战生效实锤），002 同型失败未复现。
- 锚点 e759eda。

### v170c · 2026-12-06 · feat（曼波问「机器在卡这种提醒为什么没有私信」）

**机器级异常 DM 叫人链——挂态命中原只有日志+广场，A1mini/P1S 双挂实案**

- **实锤**：A1mini/P1S 双双 FAILED 挂态（0x05004003/0x0500C011），挂态空转探测命中只打日志+广场事件流（plaza.append），群和 DM 都没到——没人盯页面就没人知道，卡了半天零私信。
- **补链三处**：①dispatcher 新增 `notifyReviewersDm(text, label)` 模块级函数（reviewer/admin 最多 3 人，复用 notifyUserDm 静默期闸，空名单如实警告）+导出；②external 挂态空转探测命中 → DM reviewer/admin（「假故障卡住请现场查看/重启」，externalBusy 防重复=同次挂态只叫一轮）；③matching FAILED 挂态等待分支 → 申请人 DM+群播卡片各 1h 节流（打印中等待是正常排队不打扰，只叫 FAILED），口径对齐 v159d 失联 DM。
- **同批诊断**：两机远程清错 `cleared:false`——A1mini printError 位清掉但 FAILED 粘滞（固件挂态家族，需重启）；P1S 0x0500C011 物理性错误需屏幕确认。相机也被碰歪（帧里全是桌面无板面，像素差 80%，视觉二连确认空转兜圈）——三件现场事：扶正相机+重启 A1mini、P1S 屏幕清错。恢复后 008/010 自动开打，零额外操作。
- dispatcher-test v170c 静态锚（函数存在/导出/挂载注入/两处接线锚）。测试闸 75 套全过，已部署（health 200，notifyReviewersDm 代码串 grep 在位）。锚点 8312365。

### v170d · 2026-12-06 · feat（曼波令「回中应该是自动视觉识别里头就要自己有」）

**床回中自动复审——拓竹抬 Z 协议的床动版（A1mini 床板被推离前端实案）**

- **实案**：A1mini Y 轴滑动床被人推到最前端，板面完全滑出相机视野（像素 diff 80% 实锤帧：床板立在前端占画面大块）——判定器再强也判不了「拍不到的板面」，闸干等人工推床（12-06 曼波现场裁决「板子放置位置太靠前，需要把板子回中」）。
- **实现**：`_bedRecenterIfEligible`——识别「构图剧变型不可判」（pixelDiff≥40%，板位漂移实测 ~23% 不触发，VISUAL_BED_RECENTER_DIFF 可调）→ 远程 G28 home（A1mini 空闲态 homing 完全安全=床回中+喷头归位）→ 下轮复查自然重拍重判，闭环零人工。
- **护栏三重**：①仅床动式拓竹机（model 含 A1 且非 X1/P1）；②仅 canJogMachine 合法态（IDLE/FINISH/FAILED，打印中绝不动轴）；③每机 30min 一次（_bedRecenterAt 防循环——回中不解决根因不会无限 home）。
- **接线四处**：复查链 cautious/gray + accept 链 cautious/gray 兜圈分支（fire-and-forget，失败只记日志不阻塞判定链）。广场播报「床回中」事件。
- visual-pose-test ⑥ 节 2 锚（护栏三重+四处接线精确计数）。测试闸 75 套全过。锚点 a689875。

### v170e · 2026-12-06 · fix（曼波「群内播报出问题了怎么一直播报」）

**群播复活后的频率暴露——刷屏三层收敛**

- **实锤**：v170b 群播救活后，原有频率设计全暴露——缺料提醒按 30min 节流**每半小时一张**（008 缺 TPU 卡住期间没停过）+ v170c 挂态等待 1h 一张叠加。以前 announce 假发送半个月，频率设计从未被真实检验。
- **收敛三层**：①`materialRemindMinutes` 默认 30→120；②`notifyMaterialMissing` **缺料集合不变不重发**（needs 相同且 <2h 直接跳过——集合变化如新任务缺料才立即提醒）；③挂态等待节流 1h→3h。
- 失败卡循环不动：有天然上限（DISPATCH_MAX_RETRIES=3 次后进放弃池停住）+ announce 30min 同名节流。
- 同批 008 诊断：FTPS 上传成功 → project_file 下发被机端拒（A1mini 床位问题锁机端——床回中 G28 已发但 FAILED 粘滞态吃不下，需要现场确认床位后清错）。
- 测试闸 75 套全过，health 200。锚点 c5f22ed。

### v170f · 2026-12-07 · feat（曼波令「打印完成这类不要群播，私信播报即可，只有报错群播报和私聊双路」）

**播报分层——报错类群播+私聊双路，其余收群播**

- **收群播 7 处**（申请人 DM+plaza 已覆盖）：完成卡×2（取件码 DM）/续件排队卡/终止卡（人工取消）/巡检补完成卡/排队卡/挂态等待。
- **转 DM 2 处**：缺料提醒→notifyReviewersDm（补料要人到场；v170e 集合节流保留）/改派建议→申请人 DM（改派动作本就是他点的）。matching 域 helpers 注入 notifyReviewersDm。
- **报错类保持双路 8 处**：失败卡×3/分发放弃卡/分发重试卡/滞留升级（失联暂停 6h）/机器失联提醒/已取消单停机失败——并**补齐两个「重试中」分支缺失的申请人 DM**（failTask else + dispatchLocked else，_failDmAt 30min 节流）——报错双路真正闭环（原重试中只有群播没私信）。
- **附带 v170e 漏提交件收编**：`canDispatchResidueFailed` 温度证据补判（FINISH→FAILED 粘滞后 progress 残留 100 不再误判「在打」——喷嘴已冷却+无加热目标=静止残留放行；真在打/散热期仍排队等恢复；A1mini 008 实案闭环）。ops-test 断言反转+五态覆盖。
- dispatcher-test v170c 锚反转（挂态等待群播绝迹）+v170f 锚新增（完成卡/排队卡绝迹+缺料 DM 锚+报错类保持锚）。
- 测试闸 75 套 exit=0，部署 health 200。锚点 8a028f3。

### v170g · 2026-12-07 · fix（曼波实案「复刻特种件被分发为普通耗材」）

**复刻链丢特种槽位指定——双层白名单补齐**

- **实案**：R20261206-011（舵面_PLA，提单特种开关指定 `prefTray {slot:"AMS 0"}`）成功按特种槽打完；曼波复刻为 R20261207-001 → **prefTray 变 null** → 审批无沿用 → 自动映射普通槽打完。特种件被普通耗材打了。
- **双层修复**：①`reprintReservation` 的 store.create 白名单补 `prefTray`/`prefTrays` 随复刻携带（overrides 显式覆盖仍优先——pick 语义不动）；②`reservationStore.create` 补 `prefTrays` 持久化（**原白名单只有 prefTray**——多耗材逐条指定（[{slot}|null]，null=该条自动）提单侧带进来也被丢弃，审批/分发链从来拿不到）。
- **补分发实战**：部署后复刻 011 → R20261207-002 prefTray 完整携带 → 自动审批入队 → 排队等 H2D 取件闸摘（视觉确认板空）→ 按 AMS 0 特种槽开打（审批沿用逻辑 :330「申请人意图即权威」全链验证）。
- reprint-lineage-test 新增 v170g 锚（持久化层 deepStrictEqual + overrides 覆盖语义）。全套测试闸 exit=0，health 200。锚点见 git log。

### v170h · 2026-12-07 · feat（曼波问「X1C 在正常工作为什么播报打印异常」）

**暂停恢复事件——挂起有播报、恢复不再静默**

- **实案**：X1C 打 R20261207-006 时 HMS 196616（0x0300-0008 运动控制段，码表无精确条目走段级描述）触发机端自动暂停（进度 8%）→ v125 如实群播「挂起等人工」→ 机器恢复继续打（RUNNING）——恢复环节零通知，群里孤零零一条异常播报=「正常工作却报异常」观感。
- **修复**：resolveJobEvent 新增 **PAUSE→RUNNING/PRINTING → 'resumed'**（原并入 start；恢复判定优先于 start）；dispatcher resumed 分支——申请人 DM「已恢复继续打」+plaza（非报错不进群播，30min 同单节流防抖动）；无 task→plaza。
- ops-test 两态恢复锚。全套 exit=0，部署 health 200。

### v170i · 2026-12-07 · fix（曼波 A5P 弹窗实验实锤）

**setClearPlatform 对完成弹窗 ACK 空转——撤回错误结论+点名 DM 管理员**

- **实验设计（曼波）**：上次 A5P 打完**故意不点掉弹窗**，验证自动清屏。结果：R20261207-008 分发撞 /uploadGcode RST → 熔断放弃池；远程 setClearPlatform 回 Success 但**弹窗不动**（曼波肉眼确认）——**ACK 空转实锤，撤回 12-06「自动清屏实战生效」错误结论**（003/004 连打时弹窗恰好未挡）。
- **机理闭环**：完成弹窗页 → 固件对 /uploadGcode 上传请求直接 RST（小 control 请求照常应答）→ v129b 熔断 → 放弃池。清弹窗只能人工：**点「确认」**（勿点「再次打印」=重打上一单）。
- **系统侧（v170i）**：dispatchLocked 放弃分支 terminated RST+闪铸机 → notifyReviewersDm 点名管理员「屏幕弹窗请点确认（勿点再次打印）→ 运维台恢复放弃池任务」。放弃卡此前只有申请人 DM+群播，管理员不被点名。
- dispatcher-test v170i 锚。测试闸通过，health 200。

### v170j/v170k · 2026-12-07 · feat（曼波令「取件提醒额外点一次确认」+「给 a5p 做单独的重试分发轮询」）

**弹窗闭环双保险——从源头消灭+漏点自动续**

- **v170j 源头**：闪铸系完成 DM + 直打收尾 plaza 自动追加「取件后顺手点掉屏幕完成弹窗（点【确认】勿点再次打印）——弹窗不点会挡下一单上传」。取件人在取件环节顺手清弹窗，下一单不再撞 RST。
- **v170k 轮询**：RST 熔断任务打 `_rstDialogBlock` 标记 → `sweepGivenUpDialogRecovery`（receiptTtlTimer 10 分钟节奏）→ 机端 **FINISH（弹窗页）→IDLE（已清）判定信号**（12-07 实验：曼波点掉弹窗后 A5P gcodeState FINISH→IDLE 实锤）→ 自动 manualDispatch 恢复分发（失败回池下轮再试）。漏点的任务最长 10 分钟自动续，不再等运维台。
- **本家协议调查（曼波令「看 flash maker 本家怎么连续打印」）**：mirdain_forward 同样 idle 态+printNow:true 一步式、无弹窗处理；ff-5mp-hass busy 即拒发；Facebook 闪铸用户群请愿实锤**完成确认弹窗=固件级已知痛点，官方无跳过**。我方三路实验全堵（setClearPlatform ACK 空转/printNow:true code:2 busy/两步式大文件 RST）——**本家也没有解法，人工点确认是唯一路径**，v170j/v170k 双保险已是社区最优。
- 008 弹窗清后 manual 一发过（A5P 打印中）。测试闸 exit=0，health 200。

### v170l · 2026-12-07 · fix（曼波裁决「切片有问题提交时就弹出警报，怎么不明不白的没了」）

**1000C001 热床超限警告按机型分级——H2D 实锤拒打升级硬拦**

- **实案**：R20261207-009（嵌合 PETG）切片警告 `bed_temperature_too_high_than_filament`（1000C001 level 3）小字展示 → H2D 下发后 100s HMS 0x0500-1071 拒打 → v159c 早期失败熔断正确取消。旧口径「建议级不拦（成功案例照打成功）」在 H2D 上失效。
- **分级修复**：目标机含 H2D → precheckSlicedSubmission **硬拦**（文案带实案+重切片指引）；其它机型建议级放行+强警告（「H2D 实测拒打此文件」）；前端探测阶段 ⛔ 致命警告大字置顶（选完文件即见）。
- **附带 v170j**（前批同主题）：闪铸系完成 DM+直打收尾带「取件后点掉屏幕弹窗（点确认勿点再次打印）」——从源头消灭弹窗挡上传。
- nozzle-gate-test 用例拆分（喷嘴闸用例剥离 1000C001 噪音）+v170l 双态锚。全套 exit=0，health 200。

### v170m · 2026-12-08 · fix（007 实案死锁——曼波「X1C 干净的也卡了」）

**验收状态门/无基准跳过占去重键——机空闲永不重验，双路径清键根治**

- **实案**：006（X1C）打完无人点确认取件（回执无）→ 闸挂；007（魏来指定 X1C）入队触发验收时 X1C 在打 → v140 状态门跳过 → **但 lastAcceptFor=007 已写入（去重键先于状态门）** → X1C 空闲后每轮触发被去重弹回 → 闸+无确认+TTL 退役=永久卡。v160f 修过 cautious 分支同族，状态门路径漏网。
- **修复**：状态门（打印中跳过）+无基准两条跳过路径都清 `lastAcceptFor`+`running`——机空闲/基准就绪后下一轮触发自动重验。
- 007 人工清闸救出（板面干净实认），开打 @X1C。dispatcher-test v170m 锚（两路径清键）。全套 exit=0，health 200。

### v170n · 2026-12-08 · fix（007 拒打真因破案+1000C001 误拦撤回）

**多板切片产物（刀轨在 plate_2）+1000C001 误报归因修正**

- **007/002 拒打真因**：切片器排了两个板——3mf 里 plate_1 只有空元数据（json+png），真刀轨在 **plate_2.gcode（11.4MB）**；下发帧 param 硬编码 plate_1 → X1C 找不到任务数据 → 0x0500-4003「解析失败」。md5 逐字节一致（文件完好）——板号指错，非文件损坏。v64 闸门只判「存在任意板 gcode」，plate_2 过闸漏网。
- **v170n 修复**：①extractFrom3mf 扫描 plate gcode 返回 plateGcodePath/plateGcodeCount；②下发帧 param 按实际板路径（frameOpts 透传 client）；③提交口多板拒收（count>1 → 引导单板导出）；④分发时现读——存量单复刻自动生效。
- **1000C001 误拦撤回**：曼波实证文件零部件34_PETG 解析——**M140 S70 PETG 标准床温完全正常，同样携带 1000C001**（GFG00 preset 保守上限 60°C 误报）→ v170l「1000C001→H2D 必拒打」归因错误，硬拦/前端大字/锚全撤回（回建议级）；009 真因（0x0500-1071）挂语义未确证。教训：**警告级 bug 归因必须拿实文件复验**——第一次实锤（H2D 拒打）与警告的共现≠因果。
- 合成三态验证（双板 count=2/单板 plate_1/007 形态 plate_2 单板）+nozzle-gate 撤回锚。全套 exit=0，health 200。

### v170o · 2026-12-08 · fix（全量体检修复批——P0-1/P0-2+P1×5）

**管理员 DM 假触达 P0 + 体检五项收敛**

- **P0-1（假触达·体检头号发现）**：`notifyReviewersDm` 把 feishuOpenId（ou_xxx）当 userId 传给 `notifyUserDm`（getUserById 按 u-<hex> 查表）——永远查不到静默 return。挂态叫人（v170c）/缺料 DM（v170f）/弹窗点名（v170i）/灰区升级链（v161a）**全部假触达，上线以来真人零收到**。修复=notifyUserDm 加 openId 直发分支（ou_ 前缀跳过查表）。曼波问「怎么没有私信」的完整答案：第一层 announce 群播假发送（v170a 修）+第二层 DM 通道假触达（本批修）——通知链双层皆断，今天全部打通。
- **P0-2**：v170n 半提交（dispatcher frameOpts 透传+reservations 多板拒收漏 add）——部署 tar 工作区故现网正确，git HEAD 分叉。补提交。
- **P1×5**：①放弃 DM 删未声明 reason（黑洞风险）；②RST 写回 assignedPrinter（自动匹配路径轮询空转）；③无基准轨迹节流（v170m 清键副作用 480 条/晚顶穿 CAP）；④多板 fail-closed 补分发侧（50MB 旁路封堵+try 外抛错防吞+板号自然序）；⑤多板行为断言补齐（夹具修正：007 真实形态 count=1=动态下发解救非拒收）。
- 体检交叉核对三项全绿：v170m 清键不影响首次验收成功路径/闪铸分支无误传 plateGcodePath/announce onError 链完整。测试闸 exit=0，health 200。

### v170p · 2026-12-08 · feat（「识别中」状态徽标——视觉验收阶段的可见性）

**排队单在视觉模块验收板面时，状态徽标显示「识别中」而非「排队中」**

- **背景**：曼波贴图实锤 R20261207-007 徽标「排队中」但轨迹是「👁 视觉模块工作中：等待X1C板面清空确认」——系统正在干活的独立阶段（视觉判定板面清空）在 UI 上与「等机空闲」不可区分，曼波定性「发上去时怎么是排队中」并令加状态（0x0500-1071 真因=打印板设置，与本批无关）。
- **实现（纯展示层派生）**：`index.html` 徽标渲染处加 `visuallyChecking` 判定——`r.status==='排队中' && 末条轨迹含「视觉模块工作中」` → 徽标文本输出「识别中」+新 CSS 类 `s-识别中`（warn 色+pulse-b 脉冲，区分于 info 色静态排队中）。**数据层状态不变**（仍写「排队中」）：人工恢复白名单/改派入口/API 兼容/分组归桶（:1771）全部依赖该值，零迁移。末条判定复用 v163 C7 节流保证（轨迹末条 exactly 是该文案，matching.js:235 同款先例）。
- 73 套测试 exit=0（无徽标断言需改）；部署后 HTTP 直拉双文件确认「识别中」上线（index 4 处/styles 2 处）。

### v170p 续 · 2026-12-08 · fix（0x05008051 板型错配结案——码表入档+提交联动提示）

**「0x0500-1071 语义未确证」正式结案：真码是 0x05008051，打印板类型错配**

- **换算勘误（重要）**：83918929 = **0x05008051**（此前记忆/注释里写的「0x0500-1071」是十六进制换算笔误——83918929 低 16 位是 0x8051 不是 0x1071）。0500-8051 与 client.js BED_TYPE_TOKENS 注释里 textured_plate 硬编码教训码 **[0500-8051] 同源**——2026-10-16 就在开打帧链路实锤过「板型必须与切片 curr_bed_type 一致，错配触发 H2 板检测」，当时却没入报错码表。
- **曼波确认**：「是我打印板设置问题」（2026-12-08）——R20261207-006/-009 两单 H2D 拒打闭环：切片器板型选错 → 机端板检测自拒。
- **码表入档**：errorCodes.js HMS_HEX 加 `0500-8051`（before/板型不符/改切片器板型重切）+ DEC_CODES 加 `83918929`（分发失败路径 describe(fr) 位图查询命中——打印前自拒不重排，desc 含「文件」命中 reject-material 分族）。未收录前群播只有段级 fallback「文件/口径/存储段错误」。
- **提交联动（建议级）**：precheckSlicedSubmission 加 bedType 提示——「切片打印板类型：X——请确认与目标机实装板一致（板型错配会触发机端拒打 0x05008051）」。机端遥测无实装板型字段（MQTT 不公开）做不了硬校验，只能把机端拒打提前到提交时刻人工自查。routes 透传 bedType。
- 测试锚：error-codes-hms（0500-8051 双路径+分族正则）/precheck（板型透出+无板型零打扰）。全套 exit=0，health 200。

### v170p 续2 · 2026-12-08 · feat（门态护栏——视觉判定的门传感器探针）

**X1C 门关反光/H2D 门开透入两例视觉误判的系统级防线**

- **实案**：007（X1C 门关玻璃反光+贴纸判「有件」闸住干净板）、003（H2D 门开背景透入判「有件」）——都是人工清闸救出。门态是判定器的物理盲区：画面里除了板面还有舱外景物/玻璃反光，差分特征全部不可信。
- **探针（client.js）**：拓竹 MQTT 无 door_open 字段——门传感器编码在 home_flag **bit23**（0x00800000，官方员工论坛实锤+homebridge 真机捕获验证：open=-1058677313/closed=-1067065921）；新固件/H2D 可能移到 stat bit23（论坛 7 楼 46A58000/46258000）。**双通道都探**，命中即真；无字段/无传感器（P1/A1 无门传感器）返 null 不参与判定。manager 透出 doorOpen。
- **护栏挂点×2**：①复查链（sweepVisualPending 重判回调）门开→跳过本轮判定（不清计数不升级不 DM，等门关下轮重判）；②发单验收链（_acceptanceOnDispatch）门开→跳过并清 lastAcceptFor/running（v170m 死锁修复同口径，门关后下轮 queue-sweep 自动续）。
- **生产探针实证**：X1C/P1S/A1mini/H2D 四机 home_flag 通道全部有值（false=门关）；闪铸双机 null（协议不同，探针留待实机抓包）。bit23 掩码对四组真实捕获值单测验证。
- visual-pose-test 20 项（+2 门态锚），全套 exit=0，health 200。

### v170q · 2026-12-08 · fix（等取件形态不再群播报错——014 实案凌晨群播吓人）

**曼波裁决「板子上还没取件就不要报错」+取件私信静默核查**

- **014 实案定性**：04:55 群里炸「打印异常：分发失败 terminated 已重试 3 次」——闪铸 A5P 的 terminated=上一单件未取走/完成弹窗没点挡住上传（RST 指纹），**是「等取件」不是机器故障**（断网类失败是 timeout 形态不会报 terminated）。「请检查打印机（断料/堵头/平台）」文案对这场景全是误导。
- **放弃分支三分流（v170q）**：rstDialog 形态→①跳过群播失败卡（plaza「等取件暂停分发」留痕替代，观察台可见不进群）②申请人 DM 定制文案（「上一单没取走，取件后约 10 分钟自动恢复，无需操作」——原「取消该单重新提交」是误导，取消反而丢队位；轮询本就会自动恢复）③reviewer 弹窗点名 DM 保留。真故障形态群播失败卡照旧。
- **取件私信静默核查（曼波令「私信取件也加上夜间静默」）**：全项目 DM 通道盘点——notifyUserDm 两路径（ou_ 直发/userId 查表）+notifyApplicantDm 全部走 quietHours.gatePayload 积压晨发；acceptance（取件催取/确认警告）/settle（完成取件码）/matching（改派建议/失联）全走这两个帮手，**无裸 send 零漏网**——凌晨取件 DM 本就积压 09:00 补发，静默已生效（曼波看到的轰炸是群播卡，本批收掉的正是它）。
- dispatcher-test v170f 锚更新（放弃卡群播带 rstDialog 例外）+v170q 两锚。全套 exit=0，health 200。

### v170r · 2026-12-08 · fix（弹窗恢复直发空底座实案——链路+视觉双修）

**曼波实案：取件+点弹窗+拿走热床清理 → 系统自动重发 014 在裸底座上开打 2 分钟**

- **时间线还原**（帧证据齐）：04:55 验收帧板上还有 013 两六角件（弹窗挡分发）→ 曼波取件+点弹窗+热床拿走 → 06:46 sweepGivenUpDialogRecovery 见 FINISH→IDLE → **manualDispatch 直发 014（零视觉预检）** → 06:46:47 空底座开打 → 06:48:34 曼波屏幕抢停。06:48 base-complete 帧实锤：金色纹理热床没了，只剩裸金属底座。
- **链路病根**：IDLE 只证明「弹窗被点掉」，不证明板面可打——恢复链直发绕过全部视觉防线。修复（acceptance.js）：恢复改「挂 recover- 闸+入队」——任务经 _acceptanceOnDispatch 视觉验收把守（板空才摘闸；有件/灰区/无基准走 fail-closed），matching v150 持闸候补天然覆盖触发。manualDispatch 直发在该链绝迹。
- **视觉病根（帧回放实锤）**：①「板被拿走」帧 dChroma **+41.2（+80%）** vs 基准——裸金属底座反光杂乱，而 chroma 通道只提取不消费；②「有件」帧 hotBlocks 12 vs occ=3 但块级在 v160 被拿掉 occupy 权（防跨光照误报）+pixelDiff 20.9% 构图大变——两帧全部判空/灰区放行。修复（visualEvidence.js V2 矩阵）：**chroma 接入判定**（occupy 线 25/empty 线 8，env 可调）+**structuralBurst 交叉守卫**（构图不稳+hotBlocks≥2×occ=结构性变化恢复 occupy 权）+光照降级分支加 chromaCleanSide 守卫（板没了≠光照）+note 区分「板面异常（板被拿走/换板）」与「有件」。
- **实案回放验证**：无热床帧 → empty:false「色域剧变±25：板面本体变了」；有件帧 → empty:false（structuralBurst）。判空不再可能。
- 测试：visual-pose 22 项（+2）/灰区 21 项（锚公式升五要素）/dispatcher 锚更新（直发绝迹+recover 闸）。全套 exit=0，health 200。


## v171+v172 · 2026-12-07~09 · 顶层归档 `3dbc25d`~`7a420b5` · feat/fix
**视觉判定范式切换（曼波裁决「不自动重采基准，换更高级的视觉方法」）：本征判定接管，基准降级灰区旁证**
- v171+v172 主体（`3dbc25d`）：visualIntrinsic.js 无参照本征判定——三通道块网格（Sobel 梯度/亮度行内离群/色域记录），参照系=帧自身统计量，昼夜贴膜自然免疫；基准差分链降级为灰区旁证。13 实案帧回放定标（空板 E20≈1 vs 带件 E20≈5）。
- v172a（`9588ae9`+`026fd33`）：C5P/H2D 残痕假阳性双实案（件取走残胶痕卡闸）——亮度只认亮侧+edge 降级判空旁证+structuralBurst 色域门控（残痕重构图降级 cautious 判空）。
- v172b（`e3c944e`）：本征帧二连收口（stableEmptyC 恒 false 45 轮卡死，R20261209-002）+HMS 131090 耗材拒单入码表。
- v172c（`ccdb4e3`）：P1S「白块」=背景反光误判（曼波裁决「P1S 绝对干净」）→ ROWS_P1S=5-9+EMPTY_TRUST_P1S=0 判空转差分。
- v172d（`aeb08c8`）：X1C 行裁剪 ROWS=6-9（009 取件回执后复查链误判有件闸挂 4.5h——ROI 上部打印头+背板贴纸污染亮块统计，第三台踩同坑机型）。
- v172e（`7dd4e72`）：缺料误报归因修正——持闸阻塞的队列报「等待机道释放」不再误报缺料（R20261209-006）。
- v172f（`7a420b5`）：弹窗点名 DM 改发申请人（曼波裁决「不应该通知的是提交人吗不该通知我的」——通知受众=责任链）。
- v172g（`a669ab8`）：拓竹速度命令名修正 speed→print_speed（机端不认 speed 静默吞，MQTT 网关 ACK≠固件执行确认，灯对照实验定链路无责）。
- 全程已部署生产验证。

## v173 · 2026-12-10 · 顶层归档 `95df3e7` · fix
**光照剧变守卫+external 闸滞留升级补链——P1S 空板假有件夜挂 8h 实案**
- P1S 空板假有件：基准暗帧 vs 亮帧 brightnessShift +55.6 亮度补偿失效（只抗平移抗不了反差重构）→54% 假有件；守卫=±35 超线大差异降级灰区。
- 「独立升级链」注释谎言型死功能（external 闸升级从未实现）→补链 DM 相关人；曼波裁决夜间群聊静默不变。
- 002 黑件案=取件闸滞留非视觉误判（本征抓到了黑件 hotM=10）。

## v174 · 2026-12-10 · 顶层归档 `b38bfce`+`cc230d1`+`ee1d205` · fix
**X1C 列裁剪 COLS=4-13——008 大符板件卡 20h 实案**
- 背板贴纸反光带 gx14-17 静态亮区 hotM 9-10 误判有件（v172d 行裁剪后残余通道）——裁剪要行列双查（v172d+本版）。
- v174b（`cc230d1`）：持闸候补状态白名单补 FAILED 残留态——「缺料 PETG×#161616」误报根因（X1C 挂 external 闸时 FAILED 残留态误入缺料分支）。
- `ee1d205`：.env.example 补记 VISUAL_INTRINSIC_COLS_X1C。

## v175 · 2026-12-10 · 顶层归档 `55f2d05` · fix
**失败原因带真码+闪铸 E00xx 段 fallback——「群播报错无原因」实案（A5P E0014 双次）**
- failTask reason 硬编码「打印机上报失败状态」不带码——修=拼接本次证据（闪铸码+describeFlashforge 人话/HMS 项数/print_error），无证据时明示「疑似人为干扰」；E00xx 段 fallback（E0014 未分类不再 null）。

## v176 · 2026-12-11 · 顶层归档 `0e82c9c`~`b5e27e2` · refactor/docs
**架构拆分批（v163 蓝图收尾）：acceptance 二拆 + 前端四模块**
- ①A（`0e82c9c`+`392eaaa`）：视觉判定链 10 方法 ~770 行迁 `dispatch/visual-chain.js`（installVisualChain 原型挂载，helpers storeSafe/notifyUserDm）；acceptance **1870→1101 行**。切分线=v163 蓝图钉死（_snapWithLight 起 _recheckWithLift 止，sweepVisualPending 同域顺迁）。补丁：visual-chain 缺 fs require（迁移未随迁）。
- ①B（`8460492`）：index.html **2361→357 行**，2009 行内联 JS 迁四模块（纯全局作用域、加载顺序=原相对顺序）：index-core(203)/index-submit(1089)/index-list(627)/index-fleet(101)。顶层 let/const 已转 var（跨 script 可见）。
- 测试锚适配 8 套（`593c106`~`e6df686`）：读源拼接模式（acceptance+visual-chain / index.html+四模块）+var 转换锚放宽+端点改文件尾。
- 前端拆分三坑入册：①顶层 let/const 不进 window ②require 路径口诀勿盲套（同目录不加层，规则以目标目录实算）③锚失配三类（读源拼接/var 前缀放宽/端点改文件尾）。

## v177 · 2026-12-11 · 纯 SFTP（锚点 18a6435） · feat
**②③待续批次全推全做（曼波裁决）——UI 迭代全档 + 数据看板页**
- **②①三档过滤+搜索**（②①）：预约列表「只看待审批」旁新增「只看我的」+关键字搜索框（单号/文件/发起人/材料/颜色/打印机/状态，250ms 防抖），前端组合过滤零后端改动；空态文案区分过滤态。
- **②②页内取件码展示**：acceptance.getPickupCodeFor（按单反查一单一码，过期顺路清理）+routes/reservations.js `withPickupCodes` 透出（列表分页/数组两分支+`:id` 详情端点）——**权限口径=申请人本人∨reviewer/admin**（码=一次性 skipVisual 直摘强凭证，绝不进全员可读的 /api/dispatch/queue）；前端「等取件」行内展示码+飞书 /print-pickup 用法指路。
- **②③E-5 单据详情深链页（v163 中期留档转正）**：点单号开全量详情弹层（:id 端点全量轨迹+完整参数+取件码/回执+复刻入口）；深链 `index.html?id=Rxxx` 自动打开（打开即 replaceState 清参防轮询重复弹）；终态单可从弹层复刻。
- **③1 数据看板页**（新页面 `/dashboard.html`，六页 nav 加入口）：KPI 条（总单量/完成率/机端失败单/排队中位时长/累计时长）+状态分布+近 12 周趋势（提单蓝柱/完成绿段）+排队时长五桶分布+失败原因 top6+材料消耗+机队使用+耗材台账摘要。聚合函数集中 dashboard.js AGG 区（纯函数可测）；失败口径=轨迹 type∈{fail,early-fail,reject-material,storage-hold}+旧数据关键词兜底，「人工取消」绝不计机端失败；台账端点 `GET /api/training/material-ledger` 只读投影（candidates 不外带）。
- 测试：dashboard-aggregate-test（14 断言）+v177-page-ux-test（11 断言）新建；全量 77 套 EXIT=0。
- 踩坑：新测试命名 `stub-test-v177-page-ux.js` 不被 endsWith('-test.js') 自动发现——**v120 坑二踩**（当时 10 个 stub-test-* 全改名收编过），改名 v177-page-ux-test.js 收编；约定再入册：新增回归测试一律 `*-test.js` 后缀结尾。
- 文档补链：DEVLOG 头部指针滞后（停在 v170）+v171~v176 五版条目缺失，本版一并补齐（版本锚点自 git log 反查）。
- 已部署（health 200 + 代码落位验证 + error log 干净 + uptime 稳定）。


## v178 · 2026-12-11 · 纯 SFTP（锚点 d2b14b2） · fix
**全量审查修复批（曼波令「全量审查项目及实现，很多地方不稳定」）——四工位并行审查（分发视觉闸/前端/服务路由/打印机协议），P0×14 全修+P1×17+dialog×12+运行时冒烟测试落地**
- **P0×14**：①[闸]发单验收 camFail/判定失败/有件三分支不清 lastAcceptFor——同单验收永久锁死+camFail 升级 DM 链不可达（v163 死锁族第七代实锤），清键+5min 重验节流锚；②[前端]nudgeHolder try 内 const/finally 引用=每次点击必炸 ReferenceError（v163 起生产带伤），提声明；③[协议]ffmpeg kill('kull') 笔误（ERR_UNKNOWN_SIGNAL 被空 catch 吞）——快照超时每次泄漏一个进程，SIGKILL+taskkill 整树；④[协议]闪铸 rawFetch timer 在 finally 早清——body 读取无界，半死固件可无限挂死分发链，signal 作用域覆盖 body；⑤[鉴权]requireUser({role:'reviewer'}) 对象形态=reviewer 全 403 死给 admin（复现「需要 [object Object]」），改字符串形态；⑥[鉴权]GET /api/print/process-rules 无鉴权裸奔（线上 200 实锤匿名拉规则库+绝对路径），挂 requireUser；⑦[信息保真]:id 详情端点不过 slim——任意成员可见 filePath/storedPath 服务器路径，slimReservationDetail 裁剪（保留全量轨迹/参数供 E-5 弹层）；⑧[信息保真]/api/training/samples 裸样本直出 storedPath，列表投影剥离；⑨~⑭[C 域死端点群]PUT /:id 危险旁路、status/* 三件套、training 五端点零消费——**退役/收紧裁决项留曼波拍板（未动代码）**。
- **P1×17 亮点**：[闸]_gateSet 覆盖闸补清旧 rid 取件码（v145 迟到回码防线后半）；[闸]dequeue 取消在打单挂残件闸（v146 三态闭环对齐，防撞板）；[闸]externalBusy 事件丢失自愈 _healExternalBusy（finish/idle 双丢=机器永久不可见）；[闸]external 闸滞留升级+自愈覆盖非自动机（闪铸全系原零触达，_escalateExternalHold 方法化）；[协议]HMS attr+code 双字段直接 describeHms 精确查询（0300-8015 断料形态不再播「HMS 未知」）+describeHmsDecimal 0200 强拼 fallback 白名单化（03xx 码不再误归 AMS 段——phase 重排决策跟着错）；[协议]闪铸 heating→PREPARE（预热窗不再「空闲可派单」双派对抗；busy 保留 IDLE 记档待真机标定）；[协议]FTPS 串行互斥队列 _ftpsQueueTail（SD 清单与分发上传并发=先完成方关掉对方正在用的连接）；[前端]深链登录回补/loadPrinters+loadGivenUp 错误兜底（放弃池死标残留）/列表 15s 独立节拍（文案失真=「不稳定体感最大单点」）/dashboard init 退避重试+startPolling/dialog close→remove×12 处/「展开全部轨迹」假展开修复（截断单改走详情弹层）。
- **测试**：v178-audit-fix-test 15 断言+index-list-runtime-smoke-test 6 断言（**运行时冒烟**——new Function 包载源码+最小 DOM/fetch stub 真跑 loadList/nudgeHolder/toggleHist，静态锚测不出作用域错误的方法论落地）；flashforge-client-test heating 锚反转。全量 79 套 EXIT=0。
- **已部署线上验证**：health 200+process-rules 未登录 401 实锤+SIGKILL/_ftpsQueueTail 落位+error log 干净+uptime 稳定。
- **四工位不稳定根源共识**（结构性根治建议，未动代码）：①清理义务分散多 return 分支（lastAcceptFor 同族七代）→finally 统一裁决+表驱动；②fire-and-forget+err.message-only 吞错（全域 49:1 丢栈+~90 处注释型空 catch）→logErr 带栈工具+空 catch lint 门；③五份状态副本靠事件同步无单一权威→闸与占用收敛单一状态对象；④requireUser 形态分裂→启动断言；⑤reservationStore/authStore 全量重写式持久化→mtime 缓存补齐+增量 jsonl。


## v179 · 2026-12-11 · 纯 SFTP（锚点 df6982c） · feat
**视觉巡检+升板回板策略迭代批（曼波令「巡检视觉模块并继续迭代避免曝光问题并跑通可跑机型的自动升板回板拍照策略，已经在工作的机子先不做」）**
- **巡检端点**：GET /api/printers/:id/visual-inspect（admin）——无副作用巡检（带灯快照+亮度+判定链全景+基准状态），零入库零摘闸零验收语义；默认不动机械（lift=0），lift=1 且拓竹系+canJogMachine+无闸才真抬 Z（升板回板全链真机验证入口）；在打机 409 拒绝（X1C 实测）。
- **闪铸灯控护栏接入**：_snapWithLight「闪铸无灯控」直拍短路退役（注释与 flashforge.js:403 lightControl_cmd 实现不符，黑帧/过曝防线对 A5P/C5P 整机失效）——统一灯控路径，真机验证灯控受柄（A5P luma 137/C5P 131 实锤）。
- **A1mini 纯 lowBed 回中优先**（曼波点名）：_bedRecenterNow/_isBedMover 方法抽取（30min 节流单一实现），_recheckWithLift 拓竹分支入口滑动床机型先 G28 回中→重拍→仍 lowBed 才走抬 Z 链（原纯 lowBed 直接抬 Z 对 Y 滑动床无效）。
- **归位加固**：归位失败重试×1+滑动床 G28 绝对归位兜底；抬升单步重拍重试×1（EOF 帧瞬断不浪费已动 Z）。
- **OVERLUMA 逐机覆盖**：VISUAL_OVERLUMA_MODEL_<型号> 键（205 是 A1mini 标定值，X1C/H2D 曝光特性不同）。
- **真机巡检战果**（六机全覆盖）：A5P/C5P 闪铸灯控首战全通；P1S 判有件（色域剧变-10+目视白色残留实锤）但闸空=撞板风险窗口→已挂 manual 闸（防撞板，取件后放行）；A1mini/H2D 判定与闸语义全一致；C5P lowBed 实锤（首拍 ROI<30%=每轮软复审根因）+基准 206h 超龄——force 重采涉盲区风险留曼波裁决；P1S 基准 295h/判有件一致。
- **发现与记档**：生产日志真路径=$HOME/.pm2/logs（记忆 .pm2logs 缺 /logs——此前 error log 检查多为空扫）；C5P 弹窗恢复链×验收放行链互搏循环（024/019 反复恢复-挂闸-放行，givenUp 已空疑似自愈，待观察）；基准老化普遍态（A1mini 像素差 70%/C5P 41%/H2D 52%/P1S 28-54%，判空靠 edge 硬撑）。
- 测试：v179-visual-strategy-test 8 断言+baseline-recalibration/visual-pose 锚适配（v179 重构语义等价）。全量 80 套 EXIT=0。已部署 health 200。


## v180 · 2026-12-13 · 视觉判定结构化五轮迭代批（锚点 c8a4fc3，已部署） · feat
（v179 真机巡检批已于 2026-12-12 单独入册 df6982c）
**v180 五轮结构化迭代（曼波令「全机型各自特化，避免拆东墙补西墙，设计发散落地并迭代 ≥5 轮」）**
- **v180 轮1 帧库+回放器**：test/fixtures/replay/（六机基准帧+19 帧 labels+visual-replay-test 回放器）——基线矩阵 15/19；FAIL 全部定档轮次（透光×2→轮2/裁剪盲区→轮4/曝光漂移→轮3）。发现：回放器必须加载生产 .env（profile 参数）。
- **v180 轮2 环境重构降级**：H2D 透光实案逐行带分析=整帧 50-70% 均匀差异（非局部透光区——曝光/环境整体重构，归一化吸收亮度没吸收边缘结构）→判定矩阵加「环境重构型假有件降级」：|dChroma|<8 本体色稳定+pixelDiff>30+非结构 burst+暗通道未独立超线（暗件绝不降级）→cautious 判空走二连（真件由色域剧变通道兜底 P1S -10/A1mini +10.6 实证）。回放 17/19（透光×2 修复+零回归）。
- **v180 轮3 基准老化治理闭环**：_rebaselineIfAged——摘闸成功（板空刚被视觉确认=最干净窗口）+基准超龄 72h→异步顺手重采（守卫链全跑：暗帧/带件/cautious 拒，失败不阻塞）；v171w 退役的候选复核闭环以简化形态重启。
- **v180 轮4 定性修正**：X1C accept 带件帧 FAIL 真相=X1C 相机视角物理盲区（板面只露底边 18%，板深处件物理不可判）——非裁剪 bug（v172d/v174 裁剪窗覆盖了可见板面）；labels 改 expectAny [occupied,gray]（诚实灰区优于假判空）+X1C 视角档案入册；「窗内判空+窗外新信号」证据融合完整版留后续轮。
- **v180 轮5**：全量 81 套 EXIT=0（回放器入闸记录模式）+部署 health 200+C5P 巡检新逻辑验证判空✓。
- **同批功能件**：有件滞留升级（4h plaza+告警）/闸后等待状态刷新（4h 轨迹 queue-hold）/巡检端点门态标注。
- **运维实况**（12-13）：019 曼波取消→024 辛弘毅 1 分钟自动接单✓；H2D 清闸→003 自动开打✓；基准重采窗口验证（H2D 打印中机头入画守卫拒/X1C cautious 拒/C5P lowBed 拒——守卫链全线正确）；C5P/P1S 未连接（现场物理操作，待自愈）。


## v181 · 2026-12-14 · 全机型视频流监听归档批（锚点 7d329f9） · feat
**高质量录像+全延时+NAS 归档+协作者交付（曼波令「高质量录像，全延时+打印前后30min，存 NAS，交付板面视觉架构同学」）**
- NAS 通道打通：qianli@192.168.31.153:2222 公钥免密（本机台账指路+公钥中转——服务器公钥由本机推 NAS authorized_keys），/mnt/nas_data/visual-archive/ 20TB 阵列。
- recorder 模块（visualRecorder.js 661 行）：两档录像（print=打印中+结束后30min 尾随，RTSP 机 -c copy 原生码流零损失/MJPEG 机 CRF20；timelapse=空闲 4fps CRF28）+三通道（H2D/X1C RTSPS 直连；P1S/A1mini/闪铸=本地 MJPEG 代理+X-API-Token）+10min 分段+NAS scp 推送循环（推完删本地/失败退避）+ffmpeg 并发≤6+单机连败退避+段看门狗+全程不开灯（灯常闭共存）。关键实证：ffmpeg mpjpeg 解复用器时间戳脱钩——唯一通路=-f mjpeg 强制 raw+帧率自校准（F←600×F/墙钟）。
- 打印事件索引：dispatcher jobEvent start/finish→recordEvent→index.jsonl（协作者按 print-start/print-end 对齐录像段）。
- 端点 GET /api/printers/visual-archive/segments（reviewer+）：段清单+缓冲统计+NAS du。
- 交付文档 **VISUAL-ARCHIVE.md**（协作者版）：NAS 结构/两档语义/六机帧流特性表（训练采样注意）/索引接口/ffmpeg 拼接命令。
- 验证：模块测试 19/19+E2E 冒烟 4/4+全量 82 套 EXIT=0+部署后首段实证（NAS 侧 5 段 mp4 落位，print/timelapse 档位语义全对，中文机名未乱码）。


## v182 · 2026-12-15 · 外挂供料通道正常化（分型语义）批（锚点 3b8951c） · feat
**外挂料盘正常匹配+分型互斥（曼波裁决「H2D 与 X1C 处理逻辑完全不一样——双喷嘴外挂独享喷嘴可参与匹配（注意喷嘴隔离），单喷嘴机 AMS/外挂混合装载时依据当前装载状态临时排除其一」+「外挂不该特种而是正常匹配」）**
- 映射层（pure.js buildAmsMapping）：v142/v145b 的外挂条件排除退役——**分型规则**：【双喷嘴机（nozzles≥2，H2D）】外挂独享左喷嘴（ams_id 254/255 机端按 ams_id 分料道天然喷嘴隔离）与 AMS 槽同池参与匹配；【单喷嘴机（nozzles<2，X1C 类）】AMS 与外挂料道二选一——外挂盘在位（type 非空）=外挂激活、AMS 槽临时排除，外挂取走 AMS 自动恢复。v142 原事故防线保留：外挂盘 type 非空才进候选+断料 HMS 暂停兜底；materialExclude/特种槽隔离/prefTray 指定优先级照常。
- 实案驱动：H2D 左外挂装填 PETG-CF+X1C 换外挂 PETG-CF 后，曼波 PETG-CF 双单（R20261215-002/003）卡待审批——根因=提交时选机失败（外挂护栏→PETG-CF 无候选）fail-closed。
- 锚反转+新增（special-slots-test/ops-test）：v142「映射 AMS 红槽」锚反转为「色 exact 命中外挂左盘」；新增单喷嘴互斥断言（外挂在位→AMS 排除）；ops 桩补 nozzles（双喷嘴同池语义）。全量 82 套 EXIT=0。
- **实弹验证**：审批 R20261215-002→X1C——开打帧 ams_mapping2=[{ams_id:255,slot_id:0}] **外挂右盘映射正确下发+机端受理开打**；R20261215-003→H2D 持闸候补验收二连中。选机层（amsCoversColors 不排外挂）+映射层（v182 同池）双层级贯通。


## v183 · 2026-12-15 · HMS 全码识别（半截码降级）批（锚点 8a25006） · fix
**曼波纠正「哪是断料啊，是炒面后报错我手动停机的，不要臆想」——HMS 半截码被误判为断料。**
- 根因：拓竹 HMS 码 16 位四段 `模块-部件-级别-ID`，报文 hms 条目是 `{attr, code}` 双字段（attr=高 32 位=模块+部件，code=低 32 位=级别+ID）。现场 X1C 实值 `attr:201326848, code:65540` → 全码 `0C00-0100-0001-0004`（官方=Micro LiDAR 镜头脏）。但 12-15 X1C 事件 code=131073（=0x00020001，只有级别+ID）——`errorCodes.js` 的 `DEC_0200_FALLBACK_WHITELIST` 把它强拼成「耗材用尽」——依据是 11-29 H2D 一次断料实案的归纳，不是码表本意。
- 官方码表核实（wiki）：`0002-0001` 是一族码的公共尾巴——`0700-2000`=AMS 槽断料、`0300-0900`=**挤出电机过载（堵头/卡料/炒面剐蹭）**、`0300-0D00`=热床定位异常、`0C00-0100`=LiDAR 镜头脏——同尾不同因，半截码无法区分。
- 实现：`errorCodes.js` 新增 `FULL_HMS` 全码表（10 条官方码：LiDAR 镜头脏/AMS1 槽 1-4 料尽/外挂料盘族 3 条/挤出电机过载/热床定位异常）+`describeHmsFull(attr, code)`（attr 高 16 位非 0 才走全码路径）+`hmsFullCode`。半截键 `0002-000X` 三条改降级文案「耗材/挤出异常（断料或炒面卡料——半截码无法区分，以现场为准）」；`0200-000X` 旧 wiki 键保留原断料文案（11-29 实锤全形态）。
- 消费点：`dispatcher.js` 群播暂停链三级翻译（全码→双字段→十进制拆键）；`chatService.js` `/print-status` 人话行同口径；**前端 `public/index-list.js` `QL_HMS_HEX` 同步降级+新增 `QL_HMS_FULL` 全码优先查**（工位报告的任务书外盲区——排队实况与群播口径不一致）。
- 测试：`error-codes-hms-test` 12/12、`queue-live-test` 22/22（旧「131073→耗材用尽」锚反转为降级语义+新增 LiDAR 全码用例）。全量 EXIT=0。已部署（health=200）。
- 坑：前端拼全码键 hex 默认小写——`.toUpperCase()` 后才命中大写表键。

## v184 · 2026-12-16 · cf556eb（顶层归档） · feat

**UI/交互全量迭代批——热力图迁看板 + 提单表单分区折叠 + 动效令牌统一**

- 热力图（曼波令「hover 放大+显示当日内容，迁移到数据看板」）：Viz.heatmap 格子挂 data-day；heatmapBind hover 放大 1.35x + HTML tooltip 当日摘要 + 点击展开当日明细；从原挂载点迁移至数据看板区。
- 提单表单四区块折叠 + 摘要徽标：未折叠区块计数徽标化，降低表单视觉密度；动效令牌三档归一（motion tokens）；交互态补全（hover/active/focus）+ loading 协同。
- 顺手修 v82 遗留 refreshAllAms 崩溃。
- 全量测试 EXIT=0，已部署（health=200）； bambu 无独立 git（纯 SFTP 部署），版本锚点=顶层仓库归档提交 cf556eb（5d96514 docs 回填）。
- （注：本条目 2026-12-17 v185 联动批补记——当时头部指针先行更新而文末条目漏写，sync-check 捕获后补齐。）

## v185 · 2026-12-18 · 三实案连修批（确认拍照重试+选机定档+cautious 收口） · fix

**曼波令「你继续修，但是这个 step 单直接抛弃就行」——005/006 卡单排查引出的三线修复。**

- **批①确认拍照秒级重试**（A5P 12-17 实案：取件确认时刻一拍失败→visualPending 干等 30min sweep）：`acknowledgeReceipt` 拍照改 3 连拍（间隔 2s），闪铸 8080 间歇抽风当场自愈，仍全败才进 visualPending 走 sweep 链。测试 2 用例（重试成功即时放行 / 3 连败 fail-closed）。
- **选机定档**（R20261218-005 J5.step 实案：STEP 材料留空→切片层 normalizeMaterial 默认 PLA 档切，选机层却把空材料当「任意」放行→选中仅装 TPU 外挂的 A1mini→映射层拒收）：`dispatcher.enqueue` 入池即对 CAD 直投单空材料定档 PLA（与切片默认档同一真源，选机/映射/切片三处口径一致）；3mf 直通件留空=材料反推合法语义，不动。4 用例（定档/反推保留/手填不覆盖/005 场景选机排除）。
- **cautious 收口判据放宽**（R20261218-006 固定座.step 实案：A5P 视觉验收 cautious 10+ 轮死循环——v172a 收口判据 `hotE20===0` 严格零按当时实案定的，机位/光照变化后 A5P 空板帧 E20 稳定 2，永不收口）：`intrinsicEmptyC` 放宽 `hotE20<=2`，与灰区链 intrinsicGrayEmpty、本征层判空阈值（E20≤2）**三处同口径**；真有件帧 E20≥8 有 6 倍安全边距。部署后 006 当轮流转开打。
- **receipt-pool-test runner 双执行 bug**（批① 2s 间隔暴露）：旧实现 `const r = fn()` 同步启动一次+chain 里再跑一次——同一用例两条并发执行流，B 流 r2 直摘清闸后 A 流断言炸；快速桩时代两流恰好都走幂等路径被掩盖。统一只跑一次。同款双执行 runner 还有 auth/local-reservation/reprint-lineage/ops 四处——为后续批清退项。
- **测试隔离 mkdtemp 改造（19 文件）**：pid 命名 tmp 文件在 Windows 短命进程链 pid 回绕复用下跨进程碰撞（push 闸 receipt-gate-test 撞残留 auth store 报「用户名已存在」，非确定性挂），全改 `mkdtempSync` 目录级隔离；ops-test「存储损坏隔离」断言与 tmp 根扫描、reprint-lineage 嵌套模板等三处跟随适配。
- 全量 82 套 EXIT=0（873 绿），已部署两轮（第一轮后补 cautious 修复），health=200，部署后 006 当轮放行开打（→H2D）。005 拒收链已自动取消无需手动抛弃。 fixtures/replay/_samples 4 份回放基准数据（v180 基准老化治理产物）随批收编。
- 坑：Windows 短命进程链 pid 回绕复用会让 `<pid>` 命名的 tmp 文件跨进程撞——测试隔离一律 mkdtemp；v1 批量替换脚本把嵌套模板 `${path.extname(...)}` 尾巴当语义名抽出（回滚重跑 v2 修正）；本仓 push.js 测试闸与 npm test 同源清单，但 pid 撞名只在闸的长链里暴露。

## v185b · 2026-12-18 · 分发链口径统一（candidateTrays 单一真源） · fix

**曼波指令「分发链也要修啊，我以后还要交一个 step 单测试的」——v185 只修选机入口不够，分发链全路径审查修复。**

- **事故第二形态**：单喷嘴机（X1C 类，nozzles<2）AMS 装 PLA、外挂装 TPU——按 v182 语义外挂在位时 AMS 槽被互斥。但选机层 amsCoversColors/findTray 两处各自过滤、口径分叉：选机 sees AMS PLA 槽选中，到映射层 buildAmsMapping v182 互斥后只剩外挂 TPU→材料不匹配拒收白忙一轮。
- **candidateTrays 单一真源**（pure.js:193-201）：抽取候选料池统一过滤逻辑——①type 非空（v142 无料盘排除）②trayAllowed（materialExclude）③特种槽隔离（v124）④v182 单喷嘴外挂互斥。选机层（matching.js amsCoversColors/findTray）与映射层（pure.js buildAmsMapping）走同一池子，改口径只改一处。
- **matching.js 两处接入**：require 加 candidateTrays；L177 amsCoversColors 改 `const trays = candidateTrays(printer, { exclude: trayOpts.exclude });`（删除内联特种隔离死代码）；L439 findTray 同款改池子。
- **测试**：candidateTrays 真源语义冒烟（单喷嘴互斥/双喷嘴全池/特种隔离三场景）；special-slots-test 静态锚改验 matching 引用真源函数；dispatcher-test 新增两用例——v185b 005 第二形态（PETG 需求对 AMS PLA+外挂 TPU 单喷嘴机不选）+ 特种槽选机层不可见（v124 缺位补齐）。
- 全量 82 套 EXIT=0，已部署（health=200）。git 改动 4 文件（pure.js/matching.js/dispatcher-test.js/special-slots-test.js）。

## v185c · 2026-12-19 · 材料覆盖三池归一（提交初审/自动选机/分发映射同源） · fix

**曼波指令「x1c 这种外挂、ams 双输入单喷嘴的互相隔离也没在正常工作，有人给 x1c 交了个 petgcf 件为什么不给通过」。**

- **根因**：同一个「这台机有哪些料可用」系统里有三套池子——①提交初审 `precheckSlicedSubmission` 内联过滤=AMS∪外挂并集；②自动选机 `machineLearning._cover`=「有 AMS 就只看 AMS、外挂只对纯外挂机算数」（v143/v145b 旧口径）；③分发映射 `buildAmsMapping`/选机 `matching`=v182 分型互斥（单喷嘴机外挂在位→只看外挂，v185b 抽成 `pure.candidateTrays`）。X1C 当时 AMS 1/2/3=PETG、外挂=PETG-CF：PETG-CF 件过初审、**被②判「同型号机均无 PETG-CF 有料供料槽」转人工**、③其实有料。12-15/12-17 同类单能过是因为那几天 X1C 的 AMS 槽是空的（走纯外挂机分支）——AMS 一上料外挂就对审批层隐形。v182 当时漏改②，属 005 型口径分叉的第三个落点。
- **修复**：②改走 `pure.candidateTrays`（v155n 闪铸空料名外挂豁免保留）；①同走真源（此前并集口径会放行「初审过→分发层拒收」的反向单）；`reservation.approveReservation` 自动选机候选补传 `nozzles`（candidateTrays 分型判据——此前候选对象没这个字段）。选机失败文案改「AMS 空槽/被外挂互斥/料型不符」。
- **测试**：tray-scorer-test +4（单喷嘴 AMS PETG+外挂 PETG-CF：PETG-CF 覆盖通过/PETG 被互斥 fail-closed；双喷嘴 AMS+外挂同池两需求都覆盖；候选缺 nozzles 按单喷嘴从严）；precheck-test +2（同场景初审放行/拦）；special-slots 静态锚改验 `candidateTrays(st)`。全量闸过，已部署。
- **实弹**：R20261219-001（拨弹盘中心 PETG-CF，X1C 切片）补审走同一自动选机路径（`POST /:id/approve {dispatch:{auto:true}}`）→ 选机 X1C → 外挂 PETG-CF 开打 RUNNING；部署后新单 R20261219-002（拨爪打印件 PETG-CF，P1S 切片）提交当秒自动通过 → P1S 外部闸经视觉 cautious 二连自动摘除 → 外挂 PETG-CF（`ams_mapping:[254]`）开打 RUNNING。
- 坑：手写 `checks.push` 结尾 `});` 少方括号致 precheck-test 整文件 SyntaxError——基线对照（git stash）才确认是自己引入。

## v186 · 2026-12-19 · 5840630 · feat
**全按钮状态机弹窗（曼波令「把所有按钮可能的状态机都加入」）+ 裁决「若填了则遵从」落地（自动审批遵从申请人指定机）+ 异源核查 P0/P1 连修批**

### 一、交互状态机提示（新功能）
- **单一真源矩阵** `public/state-machine.js`（UMD：浏览器全局 StateMachine + Node require，test 直接断言）：`classifyPrinter`/`dispatchOutcome`/`autoOutcome`/`reservationOutcome`/`controlOutcome` 五类纯函数，输入=页面已有的 /api/printers 机态 + /api/dispatch/queue 队列，输出=结构化结局 {level,verdict,title,lines}。level 五档 ok/info/queue/warn/block，判定口径逐条镜像后端事实源（matching.js 指定机分支/canDispatchResidueFailed/capabilities.STATE_SETS/审批选机候选集）。
- **共用弹窗件** `public/state-machine-ui.js`：`notify*`（选中即告知，单键）+ `confirm*`（破坏性动作确认，双键，block 级不给继续键）。每次判定前拉实时数据（2.5s 缓存）；失败安全——SMUI 缺席/取数失败回退原生 confirm，绝不卡死业务。
- **接线三页**：预约中心 index-submit.js（选指定机/选槽/切片件自动指认即告知 + 提交前确认）、审批台 approve.html（A 工位：通过分发/复刻/取消/改派/置顶/确认取件）、观察台 status.html + status-dock.js + index-list.js + index-fleet.js（B 工位：暂停/恢复/停止/动机械/gcode/SD卡开打/删卡/清残留/切槽 + 单据快捷操作；非空闲置灰按钮旁挂 ℹ️ notify 解释「为什么不能点」）。
- **料位/喷嘴预告**：新增只读端点 `GET /api/printers/:id/material-cover`（内走 pure.materialCover→candidateTrays 单一真源）；dispatchOutcome 吃 fileNozzles/cover/prefSlot 三参，把「指定机料不够=分发必拒收」「喷嘴口径不符=审批转人工」「特种槽不在指定机」三类确定性失败在选中时就 block 预告。

### 二、申请人指定机遵从（曼波裁决 2026-12-19「申请人指定只有切片文件自动指认的，其他情况默认不填，若填了则遵从」）
- 提交链/复刻链 setImmediate 的 approveReservation 载荷从 `{auto:true}` 改为带 `assignedPrinter`（单据非空时透传）；`reservation.js` 自动分支：`dispatch.auto===true && dispatch.assignedPrinter` → 遵从指定机（不进机型学习选机），autoBasis=「遵从申请人指定机」入审计。指定即权威：忙/持闸/失联一律入队滞留自愈。
- 前端 index-submit.js `slicedAutoDesignate`：切片件探测回兼容名单后——唯一机自动填入、多台留空交选机、用户已手填绝不覆盖。

### 三、异源核查 P0/P1 连修（cross-check 工位实锤，防「弹窗替后端圆场」）
- **busyWaiting 补态**（matching.js，P1-3）：指定机「暂停/准备中/切片中/externalBusy 对账窗口」此前落滞留分支（劝人改派 DM），与选机层 v159h/v131b 口径分叉——补进排队自愈。
- **manual- 运维闸视觉守卫**（acceptance.js 两处，P1-4）：发单验收/cautious 连判两条放行分支此前无 manual- 前缀守卫，板空会误摘人工压闸——补守卫（运维意图优先，对齐候补路径 v150 语义）。
- **工程 3mf 指定机豁免**（reservation.js，P1-6）：embeddedParams.source==='engineering' 豁免机型/指纹/喷嘴三道锁（v98「工程件可换机重切」语义收口，此前按扩展名视同切片件致指定机必转人工）。
- **选机候选去重**（reservation.js，P2-15）：`[...cand,...busySame]` 静止残留 FAILED 机同进两列表致 basis「同型号 2 台」虚增（R20261219-002 悬案就此破）——按 id 去重。
- **stop-FAILED 空操作**（state-machine.js，P0-1）：后端 /stop 对 FAILED+无在册任务提前返回不发指令、固件对 stop 免疫——弹窗改「不发指令，残留被下一任务顶掉/点清除残留」。
- **autoOutcome ok 过度承诺**（P0-2）：叠加喷嘴+料位过滤（镜像 machineLearning nozzlesCover/_cover），无料/口径不符的唯一同型机不再谎报「将自动指认到 X 开打」。
- 品牌门（P2-11）：controlOutcome 补闪铸/拓竹专属命令互斥 block；闪铸料位豁免（P2-12）：dispatchOutcome/autoOutcome 对 flashforge 不吃料位拒收语义（dispatcher 跳过 AMS 映射）。
- 契约缺口经核为 correct-by-design：拓竹 temp/fan/speed/light 无状态可警告（capabilities SUPPORT=any、即时生效、空闲设温=预热真有效），硬弹只会弹窗疲劳——刻意不接（B 工位初报为缺口，主会话复核撤回）。

### 四、测试与踩坑
- 新增 `test/state-machine-test.js` 56 断言（矩阵全分支 + materialCover + 遵从/去重/守卫静态锚 + 异源核查 P0/P1 回归）；receipt-pool/reprint-lineage 两处静态锚随真源形态更新（busySame 去重、auto:true 载荷多键）。全量 npm test 过（尾部视觉矩阵 2 FAIL 为 A1mini/X1C 摄像头基准漂移存量，与本批无关）。
- **Edge headless 六场景实测**：queue 琥珀⏳/block 红⛔不给继续/warn 橙⚠️/info 蓝——**抓到纯函数测试看不到的真 bug**：`ensureDom()` 建了 overlay 却从没 appendChild 到 body，弹窗渲染进游离节点页面永远看不到（纯矩阵测试无 DOM 全绿也漏网）。修 overlay 挂载 + 修「（无对应料不符）」文案重复 + fmtMin 去「约」字冗余。
- 坑：`smConfirmControl` 初版 SMUI 内部 fail-open 返回 true 会吞掉调用方原生 confirm（破坏性动作零确认）——改「SMUI 在位先 load() 预热，不可达落 null 回退原生 confirm」统一契约。

### 五、当夜运维（纯处置无代码，记此备查）
- **H2D WiFi 今晚四度卡死**（01:03/01:40/02:20/02:51 前后，「关联着但 IP 不应答」态，4A 定向踢站点每次 2 秒恢复但 10-45 分钟又复发）——FN-LINK 无线模块硬件级反复，根治建议插网线（见记忆 h2d-wifi-associated-but-dead）。
- **C5P Web 服务半死实锤**（terminated RST 指纹，8898 上传被掐/8080 拒连/录像连 3 次失败退避）：008-010 三单 cautious 二连放行摘闸后分发连试 3 次全灭进放弃池，手动恢复必败——**需现场断电重启后才能从放弃池恢复**（排队流该做的全对：007 直打完成→挂 external 闸→cautious 二连放行→分发，卡在机器本身）。
- 012 特种单强制放行全链闭环（放闸→H2D RUNNING→完成→杨思萌取件回执）。

## v187 · 2026-12-19 · e891078 · feat
**模型直投放行闪铸机型（Orca 2.4.2 Flashforge 档自动切片）+ C5P 弹窗纠正——曼波令「只要产出是 gcode.3mf 并设好盘面和打印机就完全可以分发」「c5p 不同于 a5p，弹窗不会挡」**

### 一、模型直投闪铸自动切片（新功能）
- **实证先行**（不改代码先证可行性）：小电脑 Orca 2.4.2 自带 Flashforge vendor 档全（`Flashforge Adventurer 5M Pro 0.4 Nozzle`/`Flashforge Creator 5 Pro 0.4 nozzle`/`0.20mm Standard @FF C5`/`Flashforge PETG-CF` 等）；拿曼波 `零件1.step` 经生产同款链（stepMesh→modelOrient→切片桥）切 A5P 档，产出含 `Metadata/plate_1.gcode`（51KB 真刀轨）且 `M190 S60/M109 S245` 温度正确——**旧「闪铸需预先切好 gcode」是代码闸门不是物理墙**，此前我把 autoSlice 的品牌抛错当成了分发链限制，曼波纠正。
- `autoSlice.js`：新增 `FF_PROFILE_RULES`（5M Pro/Creator 5 Pro/Creator 5/5M 四档，A5P/C5P 缩写串同咬）+ `FF_MATERIAL_PROFILES`（Flashforge 通用料档，PETG-CF 有独立档 v161 CF 防线跨品牌保留）；`resolveSliceProfiles` 按 `capabilitiesFor(model).brand` 路由，返回 `vendor`（BBL|Flashforge）+`bedType`（闪铸=空串）；`normalizeMaterial` 加 brand 参（单参调用向后兼容）。
- `scripts/slice-with-engine.js`：`--vendor` 选 profiles 子目录（`resources/profiles/{BBL|Flashforge}`）；`--bed-type` 空串跳过注入——闪铸固件按 gcode 内 M140/M190 温度，注拓竹板型名反致 0500-8051 板型错配族。
- **四处品牌闸豁免未切片模型**（切片产物跨品牌仍硬拦不动，打废件防线）：`reservation.js` 未切片文件闸退役+指定段品牌闸加 `!isUnslicedFile`；`matching.js` candidates 品牌过滤加 `fileIsUnsliced ||`；`acceptance.js` manualDispatch 品牌闸同豁免；`routes/reservations.js` 提交口品牌闸加 `isSlicedFinal &&` 条件（工程 3mf isSlicedFinal=false 与 isUnslicedFile=false 谓词不等价——提交口按「是否切片产物」判，审批按「是否未切片模型」判，各按其路径语义）。
- **dispatcher 上传链两处陷阱修正**（scout 盘点实锤）：`effBrand` autoSliced 时不再硬写 'bambu' 改按 `printer.brand`（谁消费文件谁定形态）；提取条件从「源文件名 .3mf」改「bufferIs3mf」（autoSliced 产物或 .3mf 直通）——模型直投源名是 .stl/.step，旧条件恒假会把整包 3mf 误传闪铸固件。

### 二、C5P 弹窗纠正（曼波点名，代码真 bug 非仅诊断）
- 我昨夜把 C5P 的 `terminated` 判成「完成弹窗挡上传、取件后自动恢复」并说「需断电重启」——两处都是拿 A5P 先例硬套，曼波连纠两次（「c5p 也没有断电的先例」「c5p 不同于 a5p，弹窗不会挡」）。实证翻案：C5P 8898 活着（404=HTTP 在）、8080 被自家录像占流（单客户端，[[ff-camera 记忆]]同款雷）、halfDead=false。
- **代码修正**：`pure.js` 新增 `ffDialogBlockPrinter`（仅 5M/AD5M/A5P 串 true，Creator/C5P false）；`dispatcher.js` 两处（rstDialog 终局判定 + _rstDialogBlock 打标）从 `brand==='flashforge'` 收窄到该谓词——C5P 的 terminated 不再误判等取件（假承诺「取件后自动恢复」+跳失败群播+轮询空转），按真实失败走重试/放弃池/人工通道。**C5P terminated 的真因未定论**（不臆想）：下次 C5P 报 terminated 时抓现场定性。external.js 直打收尾 dialogHint 仍全 flashforge（对 C5P 是无害冗余提醒，未收窄）。
- dispatcher-test 补功能断言：AD5M Pro/Adventurer 5M=true、Creator 5 Pro/Creator 5=false、bambu/空机=false。

### 三、前端（F 工位并行 + 主会话）
- `index-submit.js`/`approve.html`/`state-machine.js`：模型直投候选不再排除闪铸（autoDispatch 过滤保留）；审批「通过并分发」目标机列表未切片单含闪铸、切片产物仍品牌锁；文案「仅拓竹机型」退役；guide.html 闪铸不支持自切片段落改写；index.html 文件 label 补「模型直投可指定拓竹或闪铸」。

### 四、实弹验收（曼波指定验证项）
- **R20261219-004**（`零件1.step` → 闪铸A5P，PLA，模型直投）**打印完成 prog=100%**——全链真机跑通，分发日志逐行对应设计：`[DBG-BRAND] 闪铸A5P | AD5M Pro | flashforge | file: 零件1.step`（未切片品牌闸豁免）→`已自动通过入队`（v186 遵从指定机）→`模型单自动切片：1 件/盘（回读拟合 100% pass）`（**autoSlice Flashforge 档真切**）→`闪铸直通：提取内嵌 gcode 53KB → print_R20261219-004.gcode`（**dispatcher bufferIs3mf 修正生效**——旧代码对 .step 源名恒不触发提取，会把整包 3mf 误传闪铸固件）→`无 T 指令（机端用当前默认喷头）`→ 打印完成。

### 五、测试
- `auto-slice-test` +3（闪铸档位/vendor/bedType/未知闪铸机型抛错/CF 跨品牌防线）；`ops-test` 拦截断言反转为放行断言（v187 语义变更旧断言反转惯例）+ 补切片件跨品牌仍拦回归；`dispatcher-test` 两处静态锚随真源形态改 + C5P/A5P 功能断言（AD5M Pro/5M=true，Creator 5 Pro/Creator 5=false）。全量 `npm test` REAL_EXIT=0（尾部视觉矩阵 2 FAIL 为基准漂移存量，与本批无关）。
- 遗留：A5P 实弹已完成；C5P 008-010 放弃池三单待断电重启后恢复（terminated 真因待现场定性，勿臆断）。

### 六、出单核查（cross-check 异源复核）双 P1 处置
- **P1-1 闪铸料档表引用两个不存在的档**：`Flashforge Generic PLA-CF` / `Flashforge Generic PC` 是我照 BBL 表「合理推断」闪铸侧同名族存在——生产机实测 vendor 目录**无此二档**（实档 `Flashforge PLA-CF` 存在；PC 只有 `FlashForge PC @FF G4/G4P 0.6 nozzle` 档，0.4 机型不适用）。后果=模型直投闪铸机选该材料必在分发时刻切片失败。已改实测存在的档名；PC 无通用档 → **null 占位触发诚实抛错**（不静默回落 PLA 档——回落=用 220/55 打该 250/85 的件=打废，v161 纪律同源）。生产机真读 vendor 目录核验 **18/18 料档全命中实档、BAD_TOTAL=0**。
- **P1-2 工程 3mf 品牌闸谓词四处不等价**：提交口按 `isSlicedFinal`（工程件 false→豁免）、审批/选机/人工直发按 `isUnslicedFileName`（工程件 false→**仍拦**）→ autoDispatch 下「提交进得来、永远批不下」死单。已统一到 `pure.isEngineeringTask` 单一判定（提交口/审批/选机/人工直发四处同源），提交口闪铸系工程 3mf 硬拒闸同步退役（闪铸档已接入，该闸前提消失）。
- **P2 卫生项**：`[DBG-BRAND]` 调试日志拔除、`UNSLICED_HINT` 死常量清理（文案停在「自动切片上线前」旧口径）、补两条静态锚（提取链 effBrand/bufferIs3mf + 工程件豁免四处一致）防后续重构回退。
- 修正锚点：`e891078`（v187 主批）→ 追加 `2bed562`（双 P1 处置）→ `85f3181`（PC 回落漏洞）。

## v188 · 2026-12-19 · 5fbc26d+7644dfa · fix
**H2D 断网根因修复（曼波归因令「最近才出现的新问题=你的程序设计问题或者网关设计问题」——数据证实）**

- **因果实证**：error.log 逐日统计 H2D connack——11 月下旬（v181 前）**200-250 次/天**；12-15 起（v181 全机型常驻录像上线次日）**8700-10100 次/天，×40**。当晚 20:00 后再升级：呼吸间隔上线后 H2D 仍断、**C5P 跟断**（14:13 录像段完成→循环启动→失联设备被 RTSP/MJPEG 重连风暴钉死在挣扎态：RTSP 重连与 MQTT 重连（13s 周期）抢同一根 WiFi，谁先抢到谁让另一路永远超时）。
- **双层修复（visualRecorder.js）**：①RTSPS timelapse 档段间呼吸间隔 `VISUAL_TIMELAPSE_GAP_MS`（默认 20min，流负载降至 1/3；print 档=在打+尾随 30min 仍连续 5s 续段，验收拍照独立通道零损失）；②**失联断路器**——`stateStale` 即停拉流、歇 `VISUAL_STALE_RETRY_MS`（5min）复查，回线自动恢复录制（MQTT 链路优先自愈，不再被录像抢道）。
- **纪律沉淀**：常驻拉流类新功能上线必须评估与既有链路的带宽/模块负载争用（尤其弱 WiFi 设备如 H2D FN-LINK）；「硬件老化」结论前先查我们自己是不是加害者。插网线仍是可选加固，但先停止自我伤害。
- 测试：visual-recorder-test +1 断言（呼吸间隔+断路器静态锚），全量 npm test REAL_EXIT=0。
- 应急恢复链不变：4A 定向踢站点（`4a-kick-h2d-2.js`/`4a-kick-both.js`，C5P 完全掉线形态 ARP 无 MAC 时踢不了，只能等自愈/断电重连）。

## v189 · 2026-12-19 · ed42581 · fix
**闪铸料型感知补链（曼波问「你确定 A5P 里装的是 PLA 吗」暴露的盲区）**

- **事实**：A5P 固件有 `left/rightFilamentType` 申报字段（屏幕装载耗材时人填，未填=空串）——`getAmsTrays` 此前**根本没读**，闪铸唯一的料型感知通道白白瞎着（2026-10-22「A5P 没有 AMS」修的是余量冒充料名，申报字段被一并漏掉）。
- **修**：①flashforge.getAmsTrays 采信申报字段进 `type`（非空采信，空=如实空不臆造；余量仍走独立字段不冒充料名）；②分发层闪铸模型直投**切片前**核对：申报料型与用料不符 → `err.rejection` 确定性拒收（换料/改申报后重提，绝不白切白打）；申报为空 → 维持放行但日志点名（无 RFID 机型的感知上限）；③`material-cover` 端点经 candidateTrays 自动吃到申报料型 → 前端状态机预告同步生效（交单即可见「机端申报 PLA，你的 PETG-CF 件会拒收」）。
- 测试：flashforge-client-test +3（申报进 type / 未申报如实空），全量 npm test REAL_EXIT=0。

## v190 · 2026-12-19 · 8a92665 · fix
**持闸期录像让位视觉验收（004 件实拍核验暴露：A5P 闸挂 9.8h 摘不掉）**

- **现象**：R20261219-004 于 04:07 打印完成、06:38 已取件回执，但取件闸挂到 13:52 仍在「等视觉确认板空」——`visual-inspect` 拍照 EOF（`Error opening input: End of file`），闪铸 8080 单客户端被录像循环占流（**ff-camera 记忆雷的当场复发**；A5P R20261217-001 闸同因卡两天）。
- **修**：`visualRecorder.loopTick` 持闸期让位——闸在就不拉流（件已打完，录像价值最低而摘闸刚需最高），5 分钟复查、闸摘自动恢复；拓竹 RTSP 同样受益（12-19 凌晨 H2D 抽帧超时 20s 同源）。
- **疗效实锤**：上线后让位日志两条（H2D/A5P），A5P `visual-inspect` 立刻拍通且判**板面干净**（E15=3/E20=2/亮块=0）——004 件确已被取走，「打印完成」三层证据一致（机器自报 ready+errorCode 空+料耗 1579g+04:07 完成+06:38 回执+板面实拍空）。
- 测试：visual-recorder-test +1，全量 npm test REAL_EXIT=0。

## v191 · 2026-12-19 · fix
**闪铸双 P0：料型哨兵值归一 + 上传通道 RST 不再误判「机器半死·建议断电重启」**

**P0-1 · 料型哨兵值（固件把「未申报」写成字符串 "None"）**
- **事实**：A5P 固件的 `rightFilamentType` 在未申报时返回**字符串 `"None"`**（Python None 的 JSON 序列化），不是空串。料位日志实证：`[料位] 闪铸A5P: 左进料口:空 | 右进料口:None`（与「空」交替出现——固件两态摇摆）。
- **危害链**：v189 采信申报字段进 `ams.type` → `type="None"` → 分发层 v189 核对 `materialMatch("PLA","NONE")=false` → 判「申报料型与用料不符」→ **`err.rejection` 确定性拒收**：任何带材料的闪铸模型直投单被当场拒（换料/改申报后重提，否则永不进队列）。同时观察台渲染出「右进料口:None」、`candidateTrays` 池多一个假槽 → `materialCover` 把「无对应料」误报给用户。
- **修**：①源侧 `flashforge.js` 申报料型归一（哨兵集 `none/null/nil/undefined/n/a/na/-/--/未知/unknown` → 空，如实表达「机器不知道装的什么」，不臆造）；②消费侧 `pure.js` 提供 `MATERIAL_TYPE_SENTINELS` + `materialTypeSentinel`，`dispatcher` v189 核对入池前再过滤一道（防历史档/其它客户端/回灌数据）。两处集合内容必须一致（纯函数层不得 require printer 层）。

**P0-2 · 上传通道 RST 被误判「机器半死·建议断电重启」**
- **事实**：12-19 14:16:13/14:16:18/14:17:18，C5P 连续三单分发失败（005/007/008），错误 `terminated`。而该机 14:15:59 才刚打完 006（**打完即连发三单大文件**，9.2MB/9.4MB/4.3MB）。失败发生在「开始打印」后 **1 秒**——9MB 根本传不完，是**服务端立即 RST** 不是超时（本地实测：undici 的 abort 抛 `AbortError`/`"This operation was aborted"`，与 `terminated` 是两种形态）。
- **危害链**：`rawFetch` 对**任何**请求的 `terminated` 都置 `serviceHalfDead=true` → 分发层 `ffHalfDead` 判据只看错误串 → 认定「确定性失败，重试必败」→ **首轮熔断转放弃池** + plaza 群播「Web 服务半死……建议断电重启」+ 放弃卡群播。**三个本可重试的单被打进放弃池，且「断电重启」是我们喊错的**。
- **反证（决定性）**：当晚用生产机上的**真实 FlashforgeClient** 直测 C5P（空闲 8h）——连接正常、`consecutiveErrors=0`、`halfDead=false`，连传两次小文件**皆 `code:0 Success`**。该机从未断电、从未需要重启，自愈即可恢复。
- **修**：①`rawFetch` 不再置半死标（**半死标只由轮询通道 `/detail` 不通置位**——pollOnceInner 的 catch）；②分发层 `ffHalfDead` 收窄为双条件：`terminated` **且** `printer.halfDead===true`（轮询亦不通）才熔断；仅上传 RST 而轮询正常 → 如实归因「本次上传被拒/中断，可重试」，走正常重试链，不喊半死、不喊断电重启。

**顺带修正两处认知错误（曼波纠正过的两处，不能再犯）**
- 「C5P 需要断电重启」——**无此先例**：本批实证 C5P 自愈后连传两次成功，「建议断电重启」是我们自己喊错的（同 `no-cross-machine-precedent` 纪律：拿 A5P 的先例套 C5P 是错的，反向把 C5P 判半死同样是错的）。
- 「A5P 的料型是 PLA」——**仍未实证**：v189 读进的申报字段至今是空/`"None"`（固件未申报），A5P 实际装了什么只有装载人知道；程序侧只能说「机器不知道装的什么」，不能替它断言。

**测试**：dispatcher-test +2（v191 双 P0 静态锚 + 哨兵匹配行为断言：哨兵不匹配任何材料、真料型 exact/family 不受影响、CF 互斥闸不受影响）、flashforge-client-test +1（上传通道不得置半死标 + 哨兵归一锚），全量 npm test REAL_EXIT=0。

## v192 · 2026-12-19 · fix
**录像通道盲区（v188 只覆盖 RTSP）+ v191 自查抓到的回归修正**

**P0 · v188 呼吸间隔的通道盲区**
- **事实**：v188 的呼吸间隔条件是 `tier === 'timelapse' && printer.camera === 'rtsp'` —— **闪铸（A5P/C5P）与 A1mini/P1S 走 MJPEG 通道，全程无间隔**（每 5s 续一段，帧率自校准实测能到 10→16 fps 量级）。等于「只给 RTSP 那台限了流，MJPEG 那几台照旧全速拉」。
- **代价（12-19 晚）**：C5P 录像段连续超时（`段超时（>690s）——taskkill 整树（拉流挂死态自退）`、`录段失败（第 N/3 次）: ffmpeg 退出码 null`）→ 随后 **8898 与 8080 双 timeout**（整机网络层卡死）→ 轮询 5 连败 `This operation was aborted` → `⚠️ Web 服务连续 5 次无响应——疑似半死，建议断电重启`。断路器已停拉流，**C5P 仍未回线**。
- **对照证据**：**A5P 反而恢复**——它挂着取件闸（`external-打印件petg...`），v190 的「持闸期录像让位」正好让它停拉流 → 链路自愈。同一个补丁成了 A5P 的救命稻草。
- **4A 网关侧铁证**（C5P 到底怎么了）：`ip neigh` 显示 `192.168.2.226 … probes 4 INCOMPLETE`（**连 ARP 都无应答**，而 A5P `.223` 是 REACHABLE）；hostapd 日志 `STA c0:8b:27:31:2c:01`（C5P 的 MAC）**13:03:29 disassociated due to inactivity**（已不关联 AP）；conntrack 里小电脑→`.226:8898` 多个 `SYN_SENT … packets=1 [UNREPLIED]`（SYN 出去连 RST 都没有）。**结论：C5P 已脱网（设备端掉线），需现场处置——这是「哪个机子铁证需要重启」的答案（只有它）**。
- **教训**：v188 的因果（拉流与状态链路争同一根 WiFi → 压垮）**只验了 RTSP 一条通道就推广到全机型**，是「拿一台机器的先例硬套另一台」的变种（通道不同则负载形态不同：MJPEG 经本地代理 + 闪铸 8080 单客户端 + 帧率高 1~2 个数量级）。
- **修**：①呼吸间隔**按通道分档**——MJPEG 走 `VISUAL_MJPEG_GAP_MS`（默认 5min，延时档才限；print 档=在打+尾随 30min 仍连续，打印全程录像是 v181 核心价值不动）；②**拉流挂死态（段超时）单列计数**——挂死 = 这台的流/链路此刻极不健康，普通失败 15s 后重试等于持续加害，挂死态连发 ≥2 次即长退避 30min（`VISUAL_WATCHDOG_BACKOFF_MS`），让链路自己缓过来。

**v191 自查抓到的回归（差点把 v129 的防线修没）**
- **问题**：v191 把熔断收窄为 `terminated && printer.halfDead`，但**分发链上的 printer 对象来自 `getAvailablePrinters()`（= `printerStates` 原始对象），而 `halfDead` 此前只在 `manager.getApiStates()` 的派生层附加** → 读到 `undefined` → 双条件恒 false → **真半死机永远不再熔断**（v129 建立的「确定性失败不烧 3 次重试」防线被修没了）。
- **修**：①`dispatcher._flashforgeHalfDead(printerId)` **实时查 `client.serviceHalfDead`**（真源唯一，`manager.getClient` 取），不读对象快照；②`manager.updateState`（printerStates 唯一写入口）双写同步 `halfDead`，观察台与分发链同源。
- 附：同批修了自己写错的一条断言（`includes('halfDead')` 撞驼峰 `ffHalfDead` 恒 false——大小写敏感的 `includes` 是隐形坑，同「注释撞锚」教训：断言自己写错时红的是测试不是代码）。

**测试**：dispatcher-test +2（v191 双 P0 锚 + v192 通道分档锚 + 实时查 client 锚）、flashforge-client-test 断言修正、visual-recorder-test 锚更新（旧断言写死了 RTSP-only，正是 v192 要改的盲区）。部署前闸门拦下一次（flashforge-client-test 红）——断言修正后全绿再上线。

## v193 · 2026-12-20 · fix
**前端渲染三处（演示站实看抓到的生产 bug）+ v192 疗效生产实锤**

- **抓法**：曼波在演示站（8793）打开首页，我用浏览器读 DOM → 快照里直接出现 `每var(--t-micro) 刷新`、`喷头NaN:— · 喷头NaN:—`、`⛔ 工况加载失败：接口返回异常（HTTP 200）` 三处异常文本。**演示站是静态文件副本，但 bug 在 `public/` 源文件里 = 生产同款**。
- **修**：①`index.html:228/348` 两处标题把 **CSS 令牌名当文案**渲染（v184 动效令牌归一的漏网）——改成真实节拍「每 5 秒刷新」/「每 15 秒自动刷新」（机队 5s、列表 15s，v178 P1 拆分后的实际值）；②`index-fleet.js` 喷头行渲染「喷头NaN」——回落分支裸拼 `nz.id + 1`（id 缺失即 `undefined+1` = NaN），且门槛按「数组长度≥2」让**单喷头机**（X1C `nozzles` 长度 1、`side:null`）误进双喷头分支；修：门槛改按**左右语义**（有 `side='left'/'right'` 的项）判定 + id 合法性校验（非法退回序号）；③工况加载失败文案把 HTTP 状态当失败原因——404（路由不存在/部署缺文件，重试无用）与 5xx（临时故障，可重试）用户动作完全不同，且「HTTP 200 是失败原因」本身反直觉（演示站静态服务器把 404 兜底成 200）；修：按状态码分文案 + 格式异常单独说。
- **v192 疗效生产实锤**：`[录像] P1S 拉流挂死（第 1/2 次段超时）——拉流对链路是持续加害，长退避 30 分钟让链路自愈` —— 新逻辑按设计工作（此前挂死 15s 后重轰 = 持续加害）。
- **生产侧其余状态（非 bug）**：H2D 的「故障」是 `RUNNING→PAUSE→FAILED` 后固件粘 FAILED，实为空转（喷嘴 0°C 无目标/进度 0%），系统已按设计命中「FAILED 挂态空转探测」并挂板面保险闸；演示站的「工况加载失败」是静态服务器无 API 所致，**生产 `/api/print/taxonomy` 正常（HTTP 200、14KB）**。
- **测试**：index-list-runtime-smoke-test +2（④ CSS 变量不得漏进正文文案——扫全部 public/*.html，去 style/script/style 属性后不许出现 `var(--`；④续 喷头文案门槛与 id 校验锚），8 项通过。

## v200 · 2026-12-21 · feat
**逐机板位档案（曼波 12-21「所有机子的定制板位是你应该做的」）+ 实测否决「bbox 指纹判漂移」**

**为什么做**：12-19~21 三起事故的共同根之一——判定链用**与板位无关的固定网格**在画面上做块级差分，而每台机的板在画面里的位置/倾角/占比都不同，且**板会自己动**。闪铸C5P 12-03 基准照里床板在画面**左前方斜着**、12-19/20 实拍在**正下方平着** → 48.68% 像素差主要来自**床板位移**而非件事件 → v172a 残痕规则把位移误读成「件已取走」→ **白件在场被判空放行**（撞板级）。

**做的东西**：
- 新模块 `src/services/bedProfile.js`：每机一份 `bed-profile.json`（板面几何：块网格包围盒 + 归一化中心/尺寸 + 逐机容差）。**基准照与板位档案必须同帧同源**（分两次采会漂——板在两拍之间动过 → 档案与基准不是同一状态）。
- `visualEvidence.js`：板面定位抽成 `locatePlateRegion`（legacy 判定链与差分链共用——同一帧两处各自定位会口径漂移，档案比什么就不可信）；板位闸接入本征/差分两条路径，**只封锁「判空」不封锁「判有件」**（单向不变量：件在板上是强信号，降级成灰区=确定性信息丢失）。
- 采基准时**同帧写档案**（三处入库口统一收口）；新增 admin 端点 `GET/POST /api/printers/:id/bed-profile`（重标定板位）。
- **闸默认关**（`VISUAL_BEDPOS_GATE_<机名>=1` 才开）——理由见下。

**实测否决「bbox 指纹判漂移」（重要的负结果）**：六机各 8~150 帧实测，**同机合法漂移 ≥ 事故漂移**：H2D 中心 4.0 块/尺寸比 1.89、A1mini 3.0 块/**3.00**、C5P 判空帧 49 张最大 3.5 块/2.75；而 C5P 事故形态（老基准 12-03 vs 实拍）= **4 块垂直错位**——落在合法包络里 → 单一阈值闸必然误伤正常帧（正常判空被全封锁 → 单卡死）。真因不是阈值没调好，而是**板面区域检测本身内容依赖**：件在板上 → 那块不均匀 → 不属于板面区 → bbox 缩小；板翘起 → 可见板面变少 → bbox 缩小。**指纹随「板上有什么」变，不随「板在哪」变。**
另实测否决两条替代路线：①板位不变差分（各自裁自己的 ROI 再比）——C5P 残痕 45.81% > 真带件 15.85%，反向不可分；②模板配准（NCC）对齐后比——配准成功（NCC 0.80+、能测出事故的 dx=24px），但对齐后残痕 57.55% 仍 > 带件 54.7%。

**异源评审（cross-check 工位）回收两处 P1，均已修**：
- ①板位闸在本征路径把**「判有件」也改写成 `empty:null`**——违反「只封锁判空」的单向不变量（件在板上是强信号，下游「件还在板上」DM 会退成 reviewer 灰区链）→ 改为 `blocksEmpty && intrinsic.empty === true`。
- ②差分链抽函数后，**板面定位失败时 lowBed 从 `true` 掉成 `null`** → 丢掉「定位失败 → 升板重拍取更完全帧」的既有 fail-safe → 显式补 `else { lowBed = true; }`。
另修一处文档与实现自相矛盾（bedProfile.js 头部承诺「档案缺失→强制 cautious」但实现是「不改变判定」——按实测口径统一为不改判定）。
- 评审另确认：重构等价性逐字核对通过（含原代码 `roiGrays` 循环 `y from roiX0` 的疑似 bug 原样保留——**任何数值口径的改变都会让既有回放矩阵失真**）；闸默认关时生产判定与 v199 **完全一致**（不改变任何既有 verdict）。

**测试**：v200-bed-profile-test（24 项：档案读写/归一化几何/比对判据/逐机容差覆盖/闸三态语义/单向不变量锚/定位失败 lowBed 锚）、visual-gray-zone-test 断言收紧（原来钉字面串，改正则后反而更弱 → 补钉 cautious/lowBed 字段在位）。回放矩阵 18/20（与 v199 部署前逐行一致，2 个 FAIL 为存量：A1mini 曝光态漂移 + X1C 判空误报有件）。

## v201 · 2026-12-21 · feat
**逐机板位窗口通道——特征比较搬到该机自己的板面窗口**

**做法**：不在「板动没动」上做文章（那条已被实测否决），而是让比较**发生在该机自己的板面上**：窗口 = 该机板位档案里的板面矩形（归一化到帧坐标，分辨率无关）；基准帧与当前帧用**同一窗口** → 比的是同一块物理板面区域；窗口内提取 edge/bright/dark/texture/chroma（口径与既有 `extractFeatures` 一致）；**逐机阈值**（六机板面材质/反光/底色不同，全局阈值必然对某些机失准）。

**方向纪律（关键）**：只作为**补充的有件证据**（拦住不放行 = 保守方向），**绝不用它放行**——放行方向的错误 = 撞板。且窗口通道命中时，v180 环境重构降级与 v172a 残痕重构降级**不得吞掉它**（那两条降级正是 004 撞板的原始路径：残痕规则把「床板位移导致的构图大变」误读成「件取走后的反光重构」）。

**生产定标（六机各 150 帧实测）**：**只有闪铸C5P 可分**——125 判空帧 dEdge max 2.5 / 004 事故帧 dEdge 3.72 → 阈值 **3.0**（已写生产档案 calib；线上 60 帧复核：命中 0 / 误拦判空 0）。H2D/X1C 夹具上可分但**生产不可分**（H2D 判空 dEdge max 5.38 > 判有件 p05 0.04；X1C 判空 dBright 17.23 > 判有件 p05 0.19）→ 不标定。A5P/A1mini/P1S 判别力或样本不足 → 不标定。**未标定的机 = 窗口通道不启用 = 判定与 v199 完全一致**（不引入新卡闸面）。

**踩坑**：夹具档案是按机名单文件，测试写 calib 不还原会污染后续回放矩阵的配对（与基准照替换同一类坑，v199 已有先例）→ 测试内做备份+还原。

**测试**：v201-window-channel-test（17 项：★004 事故帧必须被窗口通道拦下 + 同机残痕/玻璃透光/舱灯空板不得被拦 + 未标定机不启用 + 窗口换算与判定纯函数）。

## v202 · 2026-12-21 · fix
**板面不可见时本征不得下「有件」结论——H2D 003 卡单复核实锤**

- 起因：曼波追问「h2d 你确定吗」。复核发现我先前「板上确实有打印件」的读图依据不足——把 H2D 机舱里的**黑色风道格栅**当成 FDM 层纹（画面左中 x192-480 整块竖纹是机舱结构，连 AMS 料盘和实验室背景都在画面里）。改用「链自己判空的帧」做同位置对照后结论才稳：21:41Z 那帧（打印完成后 2 分钟）热床位置上确有带层纹的深色物体 = 003 自己的件。
- **真病根（数字实锤）**：H2D 近 149 帧 97% 判有件（全来自本征路径），其中 **53% 发生在 lowBed=true（板面根本不在画面里）**——本征行裁剪（gy4-9）看到的是机舱风道格栅/AMS 高光，不是板面 → 恒定假「有件」→ 前置单无限挂「等板面清空」。**曼波说「板子是空的但卡我的打印」完全正确**，链的结论错在先。
- 修：`analyzeBedPlateV2` 本征路径加守卫——lowBed=true 时本征「有件」结论不采信，转灰区（note 说明「视野里是机舱结构非板面」），走升板复审/bedUnseen 链。判空方向不受影响（本来就降级灰区）。
- 附：H2D WiFi 单播黑洞（4A 射频半死病：关联在/-33dBm 但 ARP INCOMPLETE、RX 塌 6.0Mbit/s）同晚真实发生，定向踢站点 25s 全恢复——但它不是 003 卡单的原因，两件事要分开。
- 验证：部署后线上 H2D 73 帧「板面不在画面却判有件」= **0%**（修前 53%）；回放矩阵 18/20 不变。

## v203 · 2026-12-22 · feat
**离线机器直接标记离线 + 自动后置（曼波 12-22「P1S 已下线，直接标记为离线，离线机器自动后置」）**

- P1S 实案：lastStateAt 停在 10h 前（08:04Z）、stateStale=true，但 status 挂着「已完成」——幽灵态冒充在线，观察台只有角落小「失联」tag，卡片主体色还是绿的。
- 修三层：
  - 后端 `getApiStates`：失联机 displayStatus=「离线」，**优先于「等取件」**（人先看到失联；取件闸语义在机器回线前无从执行）。status 本体不动（逻辑消费点候选过滤口径不变）。
  - 前端 `index-fleet.js`：ST 色表加「离线」灰卡；staleIdle 口径吃 displayStatus。
  - 指定机失联：单据轨迹落「机器离线」条目（`printer-offline` 类型，1h 节流与 DM 同键）——此前失联只有 DM/群播，轨迹里最后一条还是「视觉模块工作中」，用户以为系统在干活。
- **自动后置（既有行为，补测试锚住）**：`getAvailablePrinters` 排除 stateStale 机（离线机不参与自动选机=自动匹配天然后置）；`matchPrinter` busyWaiting 整体排除 stateStale（v186 口径——失联机的「最后报文状态」不可信，排队=静默死等）；机器回线（报文恢复）自动归位，无需任何操作。
- 测试：v203-offline-marking-test（13 项：三层锚+行为断言）；manager-display-status-test 更新为「在线伪 client」前提验 v114 等取件语义 + 新增失联优先级断言（4 项）。
- 验证：部署后 P1S displayStatus=离线 ✅，其余五台在线态正常。
- 同批（机器闲置窗口）：H2D/X1C/C5P 板位档案用当天空板实拍帧重标（C5P 保留 calib）；H2D 抬板后判空且板位与档案 100% 匹配；v202 守卫在 A1mini 实锤生效（「板面不可见→本征不采信」）。H2D 判空样本池从 5 帧涨到 76 帧（v202 改变了判定轨迹）。

## v204 · 2026-12-23 · fix
**指定机单不回退全队验板（R20261223-002 轨迹污染实案）**

- 实案：002 指定 C5P，但轨迹里混进 A1mini 的判定条目——matching.js 的 holdEntry 查找在指定机不可用时回退成「扫全队 receiptHold」，把别的机器的验收态当成了本单的。
- 修：`dispatch/matching.js`——`task.assignedPrinter` 存在时 holdEntry 只认目标机（`targetEntry` 可用即用，否则**不回退**、置 null）；只有自动匹配单才允许全队查找。
- 测试：h2d-stuck-fix-test 更新为 v204 语义（指定机不回退）。

## v205 · 2026-12-23 · fix
**双态隔离补四形态覆盖 + 外挂盘登记开打成功即清（X1C PETG-CF 白跑结案）**

- v204 审查（工位C P1-1）抓到双态隔离首版的盲区：拔盘形态固件可能报 `null`/`[]`/`{}`/缺键四种，`Boolean([])` 为真——「外挂不在场」判定实际没闭合。
- 修 `client.js`：改**实体法**——`vir_slot` 过滤 `id>=254` 且有 tray_type/cols 的条目、`vt_tray` 要有 type/id；只要本轮报文带外挂域就按实体在场性记 `lastExternalReport`，全量报文（ams/device 在场）且无外挂域才记「不在场」；`getAmsTrays` 的外挂槽带 `externalPresent`，`candidateTrays` 过滤 `externalPresent===false` 的外挂槽。
- 登记清理：dispatcher 开打成功（event=start）即 `spoolUnavailable.clear`——外挂盘上一次成功开打证明盘回来了，TTL 拉黑解除。
- 测试：v204-dual-state-test 9 项（四形态全覆盖）。
- 验证：X1C 拔外挂接 AMS 后，PETG 单不再映射到送不出料的外挂盘。

## v206 · 2026-12-23 · fix
**闪铸 uploadGcode busy(code=2) 自动清屏+重传一次（002 三连挂同一前置实案）**

- 实案：002 三次分发全挂在 C5P `code=2 Printer is busy`——上一单打完的屏幕弹窗挡住下一单上传。
- 修 `flashforge.js uploadBuffer`：busy → `clearScreenDialog`（stateCtrl_cmd setClearPlatform）→ 等 1.5s → 重传一次；仍 busy 报错带人工提示；只对 code=2 生效。
- ⚠ v208 取证修正：**清屏是 ACK 空转**（Success 但弹窗不动，C5P 关流/换命令全试遍同此）——本条的「自愈」对完成弹窗无效，保留价值=防御未知的 busy 变体；真正的解法见 v208。

## v207 · 2026-12-23 · fix
**录像上传/开打期让位（判据=机端准备/打印态）**

- 假设：002 上传 65KB 期间 C5P 录像 @10fps 拉流挤掉上传通道（terminated）→ `visualRecorder.js` 加让位：机端状态 准备中/切片中/打印中（或 gcodeState=PREPARE）时本轮不拉流，5 分钟复查。
- ⚠ v208 取证修正：**该假设在 C5P 实案不成立**——上传失败时点录像段已在超时挂死态、且上传期机端状态仍是「已完成」（判据不触发）；34ms 即 RST 说明是固件主动拒收（弹窗）非带宽挤爆（A5P 对照上传两次全成功）。让位逻辑对拓竹 PREPARE 窗口仍有意义，保留；闪铸上传失败的正确归因走 v208。

## v208 · 2026-12-23 · fix
**闪铸 busy(code=2)=完成弹窗挡上传：按失败形态判定 + [等弹窗] 标记接自动恢复链（C5P 全套取证结案）**

- 取证（C5P 真机，R20261223-002）：机端 `status=completed`（FINISH 弹窗页）→ uploadGcode 返 `code=2 Printer is busy` 或 34ms RST（同状态两形态）；轮询 /detail 全程 27-60ms 正常；`setClearPlatform` 返 Success 但弹窗不动（**ACK 空转实锤**，与 12-07 A5P 同族）；关相机流后同此；`printNow=true`/`jobCtl cancel`/五种 stateCtrl action/8899 文本口（C5P 不开）/**唯一文件名**/1KB 小文件全不奏效；**A5P 同参数对照上传两次全成功**（586/792ms code=0）——排除协议/体量/文件名/网络，锁定机器侧弹窗态。
- 修两层：
  - `flashforge.js`：busy 失败错误带稳定标记 `[等弹窗]`（`BUSY_DIALOG_MARKER`）——文案会改，标记不能改；清屏失败（RST）也带标记（保守：宁可多等人点一次）。
  - `dispatch/pure.js` 新 `ffDialogBlockError(printer, err)` **按失败形态判**（v187 按机型判被实测推翻——「形态」与「机型」是两件事）：①busy 形态（带标记）→ 全闪铸机型成立（C5P 实测在案）；②terminated/RST 形态 → 仍只认 A5P 系（v187 结论保留）。
  - `dispatcher.js` 终局+重试分支改用 `ffDialogBlockError` 打 `_rstDialogBlock` → `sweepGivenUpDialogRecovery`（10min 节奏）在机端 FINISH→IDLE（弹窗被点掉）后自动挂 recover- 闸恢复，经视觉验收后开打。
- 测试：flashforge-client-test +3 项（标记必带/清屏失败也带/非 busy 不带）；dispatcher-test 形态判定 6 断言 + 锚点更新。
- 遗留：002 在 v208 部署前进的放弃池、无标记——守望器（台式机 60s 轮询）盯 C5P IDLE 后 manual 恢复兜底；新失败单走标记自动恢复。

## v209 · 2026-12-23 · feat
**观察台「🧪 特种槽」编辑面板（曼波点名「给一台机器的耗材编辑为特种耗材的交互还没好」）**

- 缺口：v124 起隔离功能齐但交互只有料位卡角落的小 🧪 逐槽按钮，看不到清单全貌、批量操作要逐个点；且 `.tray.special` 类名一直有、**CSS 从未定义**——隔离槽在观察台看不出任何视觉差异。
- 修两层：
  - `status.html` 新 `openSpecialSlotsEditor/saveSpecialSlots`：整机对话框（勾选式，隔离槽黄框高亮），打开时 **GET /:id/special-slots 取权威清单**（防 FLEET 5s 缓存滞后），保存 POST 全量覆盖（与逐槽 toggle 同端点）；入口在 AMS 面板头「🧪 特种槽」按钮（与「✏️ 编辑料信息」并列）。逐槽小 🧪 按钮保留。
  - CSS 补 `.tray.special`（黄框+浅底）与 `.tray.special.active`。
- 实战首用：A5P「右进料口」已标特种（H2D 0 号槽同款特种耗材——曼波 12-23 口述）。⚠ 坑：Windows curl -d 传中文 slot 名变 GBK 乱码入库（槽名匹配永不命中），**中文 JSON 必须走 node fetch/UTF-8**（ssh-chinese-args 同族坑的 curl 变体）。
- 验证：页面脚本语法检查过；GET/POST 回读 UTF-8 一致；v209 上线后机队坞渲染正常。

## v210 · 2026-12-23 · fix
**C5P 完成态自愈结案——DM 按机型分流 + v208 归因收窄（曼波口径「c5p 不需要屏幕清状态」实锤成立）**

- 结局：C5P 冻结态（status=completed + stateAction=5，拒绝一切上传）**~3h 后自行回 IDLE**，无人操作——002 由桌面守望器命中 IDLE 后 manual 恢复，正常开打（PRINTING layer 0/20）。曼波「c5p 不需要屏幕清状态」完全正确。
- 取证补全（v208 之后又排掉两个假说）：8080 占流假说被**服务全停零连接窗口**实验击毙（照样拒）；printNow=true 单步直打同样 busy；jobCtl end/stop、printerCtl restart、stateCtrl setReady/setIdle/endTask/finishTask/clearTask 全部 ACK 假应答、状态纹丝不动。冻结期一切上传/控制入口被固件拒，唯一出路=等自愈。
- 修：rstDialog 两处申请人 DM 按机型分流——A5P 系（5M/AD5M/A5P）保留「取件后点弹窗确认」教学；非 5M 系（C5P 等）改「机器自己会空闲下来，届时自动继续（最长约 3 小时）」。v208 判定/恢复链功能骨架不动（恢复信号=FINISH→IDLE，对任何归因鲁棒）；「弹窗」叙事仅对 A5P 系保留（注释同步收窄）。
- 测试：dispatcher-test v172f 切片改 2000 字符窗口（DM 模板串 `${}` 插值会让 `}` 提前命中）+ 新增 v210 分流锚 2 条；26 项闪铸桩全绿。
- **结局（同日 ~04:00）**：C5P 冻结态自愈 → 守望器命中 IDLE → manual 恢复 → 002 正常开打并**打完**（PETG 黑槽2，20 层）——收尾链全绿（FINISH→取件闸 R20261223-002→「已完成」→等取件）。002 全案闭环。
- 文档：C5P 协议差异与冻结态档案入 `PRINTER-LAN-API.md`（Creator 5 Pro 专节——四喷头/固件版本线/8899 不开/冻结态运维口径，此前该机型协议档案为空白）。
- 遗留：冻结态机理未定（固件完成态会话未关闭/Creator 5 Pro 协议未覆盖的专有状态）；后续候选=给 C5P 冻结态放宽分发重试上限或回队重排（自愈后自动续，不躺放弃池）。

## v211 · 2026-12-23 · fix
**审查 A 域修复批（P0×1+P1×4）+ 机端直打守护适配（曼波令「不论系统发的件还是直接存储转移过去直接打印都要适配，提醒肯定要生效」）**

- **P0 spoolUnavailable 判据形状错配（整链死路）**：HMS 条目是 {attr,code} 双字段（外挂盘断料=attr 0x07FE2000/code 0x00020002），旧 rawCode 拿十进制/镜像值拼不出带连字符四段全码 → `isSpoolSpentCode` 正则永不命中 → v203/v205 外挂盘预拦从上线起就是死路（X1C PETG-CF 白跑的复发防线不存在）。修=paused 路径用 `hmsFullCode(attr,code)` 拼真全码（07FE-2000-0002-0002）优先喂判据。测试留证：十进制/半截/镜像值断言 false。
- **P1-2 sweepStorageHold 读不存在的 st.raw?.print?.sdcard**：恒 undefined → sdOK 恒 false → 存储熔断只有重启能解（v160 R4 想治的「插回 U 盘 3 天无人解」在代码层无解）→ 改读 printerStates 顶层 `sdcard`。
- **P1-3 _sweepExternal FAILED 空转温度证据读不存在的 st.rawState**：恒 {} → 「真故障不误置闸」防线不存在+播报假数据（喷嘴 0°C）→ 改读顶层 `nozzleTemp/nozzleTargetTemp/bedTargetTemp/progress`。
- **P1-4 v159c 早期失败熔断只做账面取消不停机**：机端残留 PAUSE、DM 谎称「机器已释放」、残件闸被对账「暂停∈工作态」当过时清掉护航 → 先 `stopWithRetry`（取消语义，humanStopRequested 标记）再 humanTerminateTask 收尾。
- **P1-5 isAutoDispatchable 恒真死条件**：brandOf 永不返回 'unknown'（DEFAULT_CAP brand='bambu' 兜底）→ 未登记机型被当拓竹自动分发（工程 3mf v187 豁免链按拓竹档切片=废件）→ 改按 `REGISTRY` 命中判定；brandOf 全局兜底语义不动。
- **机端直打守护适配**：无单任务 FAILED 两态全哑（已登记=只置闸零提醒；未及登记=连闸都没有）→ 证据门（新鲜 HMS/独立 printError/闪铸 errorCode）命中 → 群播「机端直打任务异常结束」；人因码/我方 stop → 静默（人自己点的取消不叫人）；置闸兜底保留。paused 播报本来就是机器级（回归锚防退化）。
- 测试：v211-audit-fix-test 12 项（真形状行为 5 + 静态锚 7）；external-print-test/storage-hold-test 的 mock 假字段（rawState/raw.print）同步改真实形状——**「测试 mock 与生产数据两套形状」让两代 fail-safe 链空转，列入 NEVER 级教训**。
- 实战背景：R20261223-003（零部件12_PETG）系统单在 H2D 打印中——闸释放→队列恢复自动派上，全链守护生效；部署重启后打印池正确恢复。

## v212 · 2026-12-23 · fix
**耗材隔离底层闸（曼波裁决「PETG-CF 与 PETG 完全异类，不论什么情况都不该乱打」）——H2D 外挂喂料泄露实案闭环**

- 实案链（R20261223-003 零部件12_PETG @ H2D）：文件/映射/品牌闸全对（Bambu H2D 档 PETG 青、ams_mapping 发 AMS 槽3、特种槽排除生效）——但文件 `extruder_ams_count=["1#0|4#0","1#0|4#1"]`（第二喷头绑外挂组#1，装 PETG-CF）→ **固件按文件绑定从外挂喂料**，ams_mapping（AMS 域槽位）压不住外挂域绑定。历史全部成功件绑定统一（两组 #0）——唯一实据差异。
- 修三层（同一判据单一真源 `pure.extruderBindingConflict`）：
  - `slicerExtract` 提取 `extruder_ams_count` → meta.extruderAmsCount
  - 提交口 fail-fast（400+清理上传，文案给重切指引）
  - 分发口 fail-closed（noRetry 抛错，兜底提交时未提取的老单——与多板闸同款）
  - 判据=各喷头外挂绑定组**不一致**即拒（只拦实证出错形态；统一绑定放行不误伤；C5P 档实测同字段统一形态不误伤）
- 同批实证清点：CF 闸既有四处（materialMatch v161 / machineLearning v185c / candidateTrays / reservation CF 态判定）全部在位无缺；本次补的是第五处=唯一实证绕过路径（喷头绑定域）。
- 事故副产物实锤：003 屏幕取消收尾 26 分钟后**固件自重启任务**（PREPARE→RUNNING 无在册单）——v211 直打守护首战抓到（机端直打异常结束→挂闸+播报）；我停机止损时归因错误（误判为「他的件的僵尸」，实为泄露任务），教训入记忆。
- 测试：v212-extruder-binding-test 7 项（实案签名/统一放行/边界/混合形态/三层锚/文案可执行/v161 回归）。
- 待续：识别流/分发流/机器读取流的更大规模审查（工位今天四次供应商故障，明日重派）；H2D「取消后自重启」守卫待裁决。

## v213 · 2026-12-23 · fix
**ams_mapping 覆盖全部声明料（识别/分发流真根因修复——曼波「以前都这样打」实锤）**

- 真根因（v212 之后曼波点醒「为什么要我重切」逼出来的）：003 文件 project_settings 声明**两个料**（["PETG","PETG"]），板子实际只用第 1 个——`ams_mapping` 只映射了用到的第 1 个，**第 2 个声明料未映射 → 固件给它自选料源 → 落到外挂 PETG-CF**（泄露）。历史件同样是双声明+单映射——但第二声明料是 PLA、固件自选落到 PLA 外挂（外挂右）无害，所以从未暴露。X1C 旧案「泄露命中 PETG-CF」疑同族。
- 修两层：
  - `slicerExtract` 新 `projectFilaments`（project_settings 全量声明料，数组/逗号串两形态都收）
  - `pure.buildAmsMapping`：映射表覆盖全部声明料——超出的声明料**跟随首条槽位**（板子不消费它们，只为堵死固件自选空间；同槽=零额外换料动作）
- **连带抓出 v212 的死闸**：`extractRawParams` 把 project_settings 值全 String() 化（数组→逗号串），v212 首版 `Array.isArray(raw.extruder_ams_count)` 恒 false → extruderAmsCount 恒 null → **闸上线即死**（mock 对真源错又双叒——v211 NEVER 级教训当日三犯）。修=两形态都收；端到端断言（合成 3mf 走真 extraction 路径）进测试。
- 重打路径（曼波零动作追加）：003 复刻即可——同一文件、修复后的映射表覆盖双声明料，固件无自选空间。
- 测试：v213-project-filaments-test 5 项（003 形态/回归/三声明/真源端到端含 v212 签名/静态锚）。

## v214 · 2026-12-24 · fix
**特种槽历史泄露修复（曼波实据「我这单之前也有一堆泄露到 h2d 特种槽」——台账坐实）**

- 台账实锤（material-ledger.jsonl 165 决策全扫）：H2D **10 条决策被盲映射到特种槽 AMS 0**——PLA 舵面×3 + 零部件24 共 4 条材料错配（PLA 单指向 PETG 特种槽），轴套工装×4+拨盘围挡映射到外挂右 PLA（材料碰巧对），NUC 底壳 PETG-CF→CF 外挂（CF 单合法）。
- 病根：buildAmsMapping 的盲默认 `{ams_id:0, slot_id:0}`——泛泛的「第一个槽」假设，在 H2D 上正好=特种隔离槽 AMS 0。纯 .gcode 单（无用料清单）全吃这个默认。
- 修：两处盲默认（else 分支 + prefTrays 分支）改**材料感知判定**——按单据材料从候选池取第一个同型槽（池已排除特种槽 v124/不可用外挂 v203）；无同型槽退池首；池空才落 {0,0} 保底。
- 测试：v214-special-slot-default-test 4 项（PLA/PETG 指向/无同型退池首/静态锚含「{0,0} 前必须有 pick 判定」）。
- 关联：v213 全声明映射（同一晚）+ v214 盲默认修正 = 特种槽与外挂域两大泄露口都堵上。

## v215 · 2026-12-24 · feat
**特种槽同步巡检（曼波令「耗材标签状态应当与耗材存在状态同步，有发现某槽被取出就洗掉特种和标记」）**

- 背景：特种标记是叠在机端料位上的人工覆盖层——机端把丝取出后覆盖层不消失（空槽顶标记：新材料进场被隔离、标记护空槽无意义）。曼波已把 H2D 特种料取出，覆盖层需要自动同步。
- 修：`sweepSpecialSlotSync` 挂 receiptTtlTimer（10min 节奏）——判定=机端该槽 type 已空（与 candidateTrays「type 非空才可见」同口径）+ 新鲜报文 + **连续 2 轮确认**（防 AMS 瞬断假空）→ 洗 specialSlotsStore 该槽 + plaza 留痕。护栏：stateStale 不洗（断链不洗配置）、槽不在报文不洗（缺报文≠取出）、有料清确认计数。
- 记录修正：v214 台账里「舵面×3 PLA→特种槽」是曼波**手动指定的特种单**（非泄露）——v214 修的盲默认 {0,0} 泄露面收窄为零部件24 一条疑似。盲默认修正仍然成立（非指定单不该吃 {0,0}）。
- 测试：v215-special-sync-test 5 项（两轮洗/断链不洗/缺报文不洗/有料清计数/接线锚）。

## v216 · 2026-12-24 · fix
**P0：H2D 白环压件打废（视觉判空假阴性全链）——envReconstruct 降级限标定机 + 重采本征交叉验证 + 污染基准隔离**

- 实案（R20261223-005 零部件12 @ H2D）：板上白色环形件（卢裕阳 PCB下垫板，前单 002 完成后未被取走）→ 验收链判空两轮通过 → 派单 → 5h 件直接打在白环上，双件全毁。003 停机僵尸的 282 层半件同样经历过一轮未检出。
- 证据链（照片在案）：accept-0040（判空照：白环板心清晰可见）+ base-0039（基准照同样带环）+ 判决线（像素差 37.99%/超阈块13 → 判空「与空板基准一致」）。
- **根因（判定逻辑，曼波裁决「唯一原因还是视觉模块拉跨」——不诿于基准老化）**：`envReconstruct` 环境重构降级六条件对白色/无色差物体全中——色域稳定（白=无色差）+无暗块（亮件）+边缘钝（环面平滑在纹理板里不冒头）+像素差>30（38%）+无 shadeBurst+H2D 窗口通道未标定（occupiedByWindow 恒 false=检测器不存在≠检测到无物体）→「整帧重构」误读。C5P 同形态 12-19 已犯（R20261219-004 白件判空），当时修法=v201 窗口通道但只标定了 C5P——H2D 等四台裸奔。
- 修两层：
  - `visualEvidence.windowOccupiedEvidence` 暴露 `calibrated`；**envReconstruct 降级只在窗口通道已标定的机器放行**（「无物体证据」必须来自真实跑过的检测器；未标定机此类帧转 occupied=闸保持+滞留升级叫人——安全方向，恢复自动化=标定窗口通道 VISUAL_WINDOW_CALIB_<机>）。
  - `visual-chain._guardBaselineCapture` 加 **②b 无参照本征交叉验证**：基准入库要求本征（v172 无基准依赖判定）置信「空」——差分自证在基准可能被污染时不可用；本征「有件/灰区」一律拒（灰区拒=基准老化不自动刷，污染=整链致盲，两害相权）。回放验证：白环帧本征=灰区（E15=60 热块可见但多信号联合不齐）→ 新守卫拒收 ✓。
- 回放矩阵：18/20（H2D 玻璃透光×2 期望随 v216 语义更新为 occupied——未标定机宁占据叫人；其余两条为既有已知目标）。
- 附带：H2D 被污染的 standard-empty（12-02 版，实为 22 天前旧基准——00:40 的 rebaseline 快照存在但 standard-empty mtime 未变=提交未落地，污染层在判定逻辑不在基准文件）已隔离（quarantined- 前缀）；H2D 转 V2 无基准模式（灰区 fail-closed），板面确认清干净后走 admin 口人工重建基准。
- 记录修正：v214 台账「舵面×3 特种槽」为曼波手动指定特种单（非泄露）——泄露面收窄为零部件24 一条疑似。
- 测试：v214/v212/v213/baseline-recalibration 全绿（后者注入本征 stub——「mock 对真源错」教训的测试侧同款修补）。
- 待续（明批）：①细网格物体检测器（4×4 对白环全盲——白环 photos 入回放库作新标注样本，按 v180 ≥5 轮迭代）；②H2D 窗口通道标定（恢复 envReconstruct 自动化）；③002/005 毁损单的记录与重打处置（卢裕阳件+曼波件）。

## v217 · 2026-12-24 · fix+feat
**维护模式总闸 + 升板定高拍摄（曼波令「先不打印了，先修视觉模块和分发逻辑；自动升板和 Z 轴一致化还是没有效果」）**

- **维护模式**：`dispatcher.maintenanceMode`（env DISPATCH_MAINTENANCE=1 或 admin 端点 POST /api/dispatch/maintenance {on}）→ `match` 入口直接短路（队列只进不出，在打收尾链照走），每次跳过留痕。已在线开启——视觉修复验证期间不派新单。
- **升板定高拍摄（Z 一致化真修复）**：旧「抬到刚好可见就拍」让拍摄高度随可见时机浮动（12-23/24 实测 -80/-120 混用）——基准与验收帧不同高=像素差污染判定，z 轴一致化形同虚设。修=**标定机型无条件抬满标定高度在满高拍**（H2D=-120mm 完整入画点；首拍仅诊断不进判定；升板全败回落 Z0 首拍带护栏）：①`lift-config.resolveLiftPlan` 暴露 `calibrated`（机型标定表命中）；②`_snapBestView` 标定机走定高路径；③`_recheckWithLift` 同口径（标定机不提前收口，抬满在满高帧复审）。非标定机行为不变。
- 测试：h2d-lift-config-test 更新至定高语义（15 项）；全量闸过。
- 定位备注：v216 已修判定逻辑（envReconstruct 限标定机+本征交叉验证）——z 一致化是采集侧不变量，两修叠加后「同机同高同判」才成立。细网格物体检测器（4×4 对白环全盲）与 H2D 窗口标定入明日批。

## v218 · 2026-12-24 · fix
**细网格亮物体检测器（白环 P0 判定层根治，曼波令「细网格物体检测」——v216 防线的判定层补强）**

- 病根本体（比 v216 归因更深一层）：4×4 粗网格把「白环正亮簇 + 环境负漂移」**平均成零**——细网格 16×12 实测：白环 = 板心紧凑正亮簇（Δ+28~+82 聚在 14.6% 格面积），四周环绕负漂移（现场灯光比 12-02 基准暗）。粗网格均值把 +环 与 -环境 对消 → 判空。
- 修：`visualEvidence.fineObjectScan`——16×12 细网格（与生产判定同区域同 Jimp 同 640 宽），Δ≥30（VISUAL_FINE_OBJ_DELTA）的块 ≥6（MINBLOCKS）且外接框 ≤35% 格面积（MAXCOVER）= 紧凑亮簇=物体证据 → **判空否决转人工**（analyzeBedPlate 内接线：empty→null，与板位闸同款形态）。
- 真照片验证（生产函数 × 实案三帧）：白环帧 hit=true（12 块/8%）；污染参照帧 hit=true（v216 守卫的回溯验证——若当时有此扫描，00:40 的污染入库会被拦）；真空板自对照 hit=false。
- 回放矩阵 18/20 无回归（玻璃透光帧亮块弥散>35% → 不触发否决，v216 语义不变）。三张事故照片入回放库（accept-white-ring-1240/base-complete-white-ring-1239/true-empty-1202-baseline）。
- 待续：H2D 窗口标定（恢复 envReconstruct 自动化）+ ≥5 轮回放迭代（新样本已入库）。

## v218b · 2026-12-24 · fix
**v218 补丁：板高位漂移场景随白环同形转人工（external-release 测试期望随语义更新）**

- v218 细网格否决上线后，external-release 的「板高位漂移空板判空」场景（板低位基准 vs 板高位现帧=紧凑亮簇）与白环**同形**——细网格无法区分「板位移」与「白色物体」。按曼波安全 doctrine：不可分辨 → 转人工（empty=null），绝不为便利放行无法分辨的形态。
- 测试期望更新至 v218 语义（21/21），判别器（热块在板内=物体 vs 板缘=位移）入 v219 迭代批。

## v220 · 2026-12-25 · feat
**账号权限架构隔离（曼波令「分组管理打印机并给指定人员开放某组或某台打印机的分发、观察、更改设置等权限」）**

- 数据模型（`services/permStore.js`，落 perm-groups.json）：**groups**（id/名/printerIds）+ **grants**（username × target[group:<gid>|printer:<id>] × perms⊆[observe,dispatch,settings]）。绑定键=username（登录名，稳定）。
- **语义钉死**：受控机=出现在任一 grant target 的打印机；受控机+本人无记录 → **[]（不可见不可动）**；非受控机 → null（维持现状全通走角色闸）；admin/api-token 恒全通。**resolvePrinterPerms 首版把「受控+无记录」误返 null（放行）——安全语义修正为 []**，端到端断言钉住。
- enforcement 三层：
  - `printers.js`：:id 子树闸（`requirePrinterPermAuto`——GET=observe 缺失 404 不泄露存在性，写=settings 缺失 403）+ 机队列表/available 双过滤（无 observe 的受控机对用户不可见）
  - `dispatch.js`：manual（指定机 dispatch 权限）、hold/hold-release/external-visual-release（printerId dispatch 权限）
  - `reservations.js`：reprint（源单指定机 dispatch 权限）——审批链原有 reviewer 角色闸之上叠加
- 管理面板：观察台「🛡 权限管理」admin 弹窗——组 CRUD（勾打印机）+ 授权矩阵（用户名+目标+三权限勾选），数据 GET/POST /api/perms
- 测试：v220-perms-test 5 项（组 CRUD/授权 CRUD/并集解析/可见性过滤/admin 恒通）+ 端到端 smoke 10 断言全过
- 已知边界：**审批通过链的打印机权限暂不拦**（approve 时打印机可能未定——auto-match 不走用户授权；指定机单在提交口已可拦）→ v221 议题；组嵌套不支持（平铺组表）

## v221 · 2026-12-26 · fix
**视觉 Z 一致性闭环 + 否决防线修复（曼波 12-26「c5p和h2d都有交件…说明视觉模块还是坏的，继续修」/「基准问题不应该是时间维度问题，z轴不同应当依靠Z轴调整来保证一致性」）**

实案取证（H2D 12-25 22:30 / 12-26 09:19 生产实拍帧本地复现）：
- 12-25 22:27 曼波 R20261225-004 提交后 H2D 三轮判「板面有件」，实拍帧热床全空（假阳性卡单 14 分钟，人工放行）；12-26 09:19 R20261226-002 同一块板靠「灰区连判」2.5 分钟放行。
- 同一张空板对 12-02 基准差分：抬 40mm 帧判空（边缘差 -1）、80/120mm 帧判有件（边缘 +8~10、强暗块 5~7）——**判定结论随帧高度翻转**。换成今早定高空板帧作基准：同高帧判空（边缘 -0.2、细网格 0 块）、白环帧被细网格否决（14 块）、起点残留 +40 帧仍判有件。**Z 一致是差分/细网格两条通道的共同前提**（细网格=当前帧每块 vs 基准同位块）。
- 本征通道在 H2D 空板恒灰区（金粉板颗粒把 E15/E20 顶到 30~57）、12-02 空板基准帧自身 hotM=9 被判有件（强反光）、白环 hotM=0 完全不可见——无参照通道对 H2D 无判别力。

修复：
- `visualEvidence.js` ①**lowBed 逐机阈值失效**：V2 差分路径与本征路径的 `legacy(null)`/`locatePlateRegion` 定位用 `lowBedLimitFor(null)` 落通用 0.30，H2D 配的 0.12 从不生效 → 满高定高帧被误判「板面不可见」→ `_recheckWithLift` 重复升板并改用 -80 中间帧判定（判定帧高度在 -80/-120/-160 游移）。改经 `opts.lowBedPrinter` 透传机名。②**否决标记 veto**：细网格否决/板位闸封锁判空原先只把 empty 打成 null → 下游当普通灰区连判 2 轮放行（09:22 实案：细网格否决 12 块 → 灰区 → 放行）；确认链还会丢弃否决结论改走像素 fallback（看不见小件）。现 verdict 带 `veto: 'fine-object'|'bed-gate'`。③基准 provenance（`standard-empty.provenance.json`，协议键=升板计划）。
- `acceptance.js`：验收链 veto 守卫（闸保持/连判归零/5min 重验/连续 2 轮 DM reviewer）；确认链 veto 帧不走像素 fallback；确认链取图统一 `_snapBestView`（定高机同高）。
- `visual-chain.js`：**Z 残留账本**——归位失败剩余量记账（随档），下次升板前补归位，补不上取消拍摄（不在未知 Z 上拍）；任务变迁（jobEvent）清账。`_rebaselineIfAged` 触发加「拍摄协议不一致」维度；基准入库守卫本征按机型行裁剪；`_commitBaseline` 写 provenance。
- `dispatcher.js`：①修死链 `require('./services/visualRecorder')`（v181 拆分遗留，自上线起录像索引事件落档全部抛 Cannot find module）；②**开打清「外挂盘不可用」收窄为本单走外挂**（12-25 X1C 三连单：005 PETG 被「无同材料有料槽」拒收 → 006 CF 映射空外挂盘断料熔断+登记 → 007 从 AMS 2 喂料开打即清登记 → 回到「单喷嘴只看外挂」周期性复发）；③维护模式/Z 残留账本随 statePayload（维护模式此前重启即静默解冻）；`task.amsMapping2` 随任务留存。
- `routes/dispatch.js`：维护端点切换后落档。
- `spoolUnavailable.js`：登记文件默认落数据区（`<PRINTER_SNAPSHOTS_DIR>/_spool-unavailable.json`）——原默认在项目根，部署会清空部署目录=每次部署登记静默丢失；v211 测试同步隔离（曾在仓库根留残留文件）。

验证：v221-visual-z-consistency-test 13 项（真图真模块：同高基准空板判空且 lowBed=false / 白环带 veto / 验收链否决帧不摘闸 / Z 残留账本闭环 / provenance 协议键）；全量回放库空板帧细网格误伤面扫描 A5P 6/6、X1C 2/2、C5P 2/2 零命中。生产实拍帧入库 `test/fixtures/replay/v221/`。
运维动作：H2D 基准切换为 12-26 09:22 定高满高空板帧（旧 12-02 基准与旧板位档案备份 `*.pre-v221-20261226.*`）。

未完成（如实）：C5P 12-25 拍照抽帧超时（录像与拍照争用 8080 单流相机）、P1S 离线 MQTT 重连刷屏（4.9MB/天）、A5P 录像段删除 EBUSY 循环、X1C 单喷嘴互斥判据（现行「外挂登记在场=外挂态」与实装态不符，待现场确认外挂盘状态）、v220 遗留审批链权限闸；全系统并行审查因派发通道不可用（coding-plan 周上限 12-30 重置 + 本机网关未启动）转单干，路由权限/前端/识别流未覆盖。

## v222 · 2026-12-27 · fix
**料路由机器自己识别（曼波 12-27「现在到底接外挂（外挂进喷嘴）还是接 AMS（两个都没进喷嘴）应该是机器自己识别，不要问我」）**

实案取证（X1C，生产报文 12-27 00:05 + material-ledger 12 月全月）：
- 机器自己的识别信号 = `ams.tray_now`：255=无装载（两路都没进喷嘴；X1C/H2D 空闲实测同值）、0..15=AMS 槽、≥253=外挂位。外挂**登记条目**（X1C `vir_slot`/`vt_tray` 同条目 id=255，登记 PETG-CF）只是机端料位登记，拔盘后照报（12-22 拔外挂后 12-27 实测仍在）——不携带「接没接」的信息。
- 两处读反：①`getAmsTrays` 把登记条目 id=255 当槽号，`active = trayNow === 255` → 空闲无料时外挂标「在用」，真用外挂打 CF 时（外挂料滞留挤出机，tray_now≠255）反标「没在用」（台账 12-05~12-14 空闲帧全 active=true、12-15/19/21 CF 单决策帧全 false）；②`candidateTrays`「单喷嘴 + 外挂登记条目在场 → 只看外挂」把登记态当实装态 → v182 上线后 X1C 非 CF 单系统性误拒（R20261225-005 PETG 被拒，实况 AMS 通着；006 CF 被送去没接的外挂断料；007 靠断料登记 2h 窗口才从 AMS 2 打成）。
- 台账时间线与物理操作吻合：CF 单打完外挂料滞留挤出机（tray_now≠255）→ 此时只看外挂是对的；12-22 拔外挂换回 AMS 后 tray_now=255 → 应放开，旧规则不放。

修复：
- `client.js getAmsTrays`：新增 `extLoaded`（tray_now 落外挂区间且 ≠255）；外挂条目 `active` 改读装载态（单外挂位机=extLoaded；多外挂位机保留逐位相等，仅修掉「255=无装载被当右位在用」）；v204 `externalPresent` 注释勘正（对老世代单外挂机恒 true，分不清登记与接着）。
- `pure.candidateTrays`：互斥判据由「外挂登记条目在场」改为「外挂料装载在挤出机」——装载态才只看外挂；无装载/AMS 槽料在机 → 全池，外挂没接由机器装载时识别（断料码 → spoolUnavailable 登记 v203）。
- `spoolUnavailable.js` 头注释勘正（「trayNow=255 指向外挂右盘」是错读）。

取舍（如实）：无装载时哪路通，机器空闲报不出（X1 无料路传感器）→ 两路都放开。代价场景=「外挂着但外挂料未装载时来了 AMS 材料的单」会白跑一次（≤5 分钟早期失败熔断后转人工），旧行为是直接拒收不占机；换来的是「外挂登记在但实际没接」不再系统性误拒。AMS 侧断料**没有**对称登记（AMS 断料 HMS 码族无实锤，不臆造判据）——同场景连续两张 AMS 单会各白跑一次，待拿到码族实锤后补。

验证：v222-machine-identified-feed-test 9 项（生产实拍报文形态驱动：X1C 空闲帧外挂不在用/未装载、005 场景 PETG 映射 AMS 2、006 场景 CF 映射外挂 255、tray_now=254 只看外挂、tray_now=2 全池、断料登记后外挂出池、H2D 双位不互斥、台账时间线同向、静态锚）；受影响 6 个测试文件按新语义更新（v204/precheck/tray-scorer/state-machine/special-slots/dispatcher）。

边界：X1C 外挂装载时 tray_now=254 为协议口径 + 台账间接证据（≠255 有实证、=254 的帧未直接观测到，判定用区间 ≥253 且 ≠255 兼容）；H2D 两个外挂登记位与 tray_now 的对应关系无实证，未动；X1C 外挂槽名仍为「外挂料盘·右」（登记条目 id=255，沿旧名避免 prefTray 字符串失配）。

未动（如实）：C5P 抽帧超时、A5P 录像挂死/EBUSY、P1S MQTT 刷屏、v220 审批链权限闸、路由权限/前端/识别流审查；v221 首战未到（H2D R20261226-002 已打完等取件，尚无新单触发验收）。

## v222b · 2026-12-27 · fix
**断料登记按本单料路判方向（v222 配套）**

v222 放开无装载态互斥后才会露头的次生问题：断料码 `07FF-2000-0002-000x` 是「挤出机侧没料」，外挂与 AMS 两路共用。此前 AMS 单不会下发到外挂登记在场的单喷嘴机（v182 互斥），「见断料码即登记外挂盘不可用 / 播报『检查外挂盘』」方向恒对；放宽后，一张 AMS 单若在外挂占着料道的机器上断料，会被登记成「外挂盘不可用」——把通着的那路拉黑 2h，错上加错；群里还会让人去查外挂盘，而该查的是 AMS 料管。
- `pure.js`：新增并导出 `taskFeedChannel(amsMapping2)` → `'ext'`（映射用到外挂位 ams_id ≥ 254，与 dispatcher 既有判据同口径）/ `'ams'`（全走 AMS 槽）/ `'unknown'`（无映射：机端直打/旧任务）；`amsSpentPauseNote(spoolCode, feed)` → 仅「断料码 + 本单走 AMS」返回播报改写。
- `dispatcher.js`：paused 分支把断料码判据（fullCodeText/rawCode，v211 全码口径不变）与本单料路计算**上移到播报之前**（判定失败按「非断料码/通道未知」降级，不阻塞播报）；本单走 AMS 的断料——播报原因加「本单映射走 AMS 供料——该码是挤出机侧未检测到料，外挂与 AMS 两路共用」、动作改「查 AMS 到工具头的料管是否接好、对应槽是否有料（不是外挂盘）」；登记守卫——`'ams'` 不登记外挂并留 warn，`'ext'`/`'unknown'` 维持原语义。另：v221「开打清登记」段注释勘正（复发链自 v222 起不成立）。
- 独立核查：hy3-verifier 工位因本机模型网关（127.0.0.1:3425）未启动失败；改派只读搜索岗做全仓遗漏点扫描（`externalPresent` / `.active` / `trayNow` / `amsId`×254/255 / 单双喷嘴判定共 8 组）——未发现仍依赖旧语义的判定点；`active` 的全部消费方（chatService「◉在用」、观察台「当前供料」与切槽按钮、选槽评分加分）均随修正值同向变化；闪铸机 C5P 料站全 `external:false`、A5P 进料口全 `external:true`，无混合池，新旧规则同池。
- 生产核验（v222 部署后、服务进程内实测）：X1C 候选池 = AMS 1 PLA | AMS 2 PETG | AMS 3 PETG | 外挂 PETG-CF，外挂 `active=false extLoaded=false`；H2D 两个外挂位空闲不再误标在用。
- 测试：v222-machine-identified-feed-test 增 3 项（共 12 项：料路判定三态行为 / 播报改写仅「断料码+走 AMS」生效的行为 / 播报与登记按料路判方向的静态锚）。
- 未做（待裁决）：**AMS 侧对称登记**（本单走 AMS 断料 → 该槽/通道暂不可用）——登记粒度（整机通道 vs 单槽）、TTL、人工清除入口需曼波定；码表里 AMS 槽断料族 `0700-2X00-0002-0001` 是官方 wiki 口径，无本机实锤帧。

## v222c · 2026-12-27 · fix
**单喷嘴机料路改二态二选一：无装载 = AMS 态（曼波「两路都不在挤出机等效于接入的是 AMS，原理我之前讲过看」）**

v222 把「无装载（tray_now=255）」当成「未知、两路都放开」，违反曼波 12-15 裁决「单喷嘴机 AMS 与外挂料道二选一，混合装载绝不混池」，也丢了 12-23 物理原理的推论：外挂的装填/卸载必须人工，填进去的料不会自己退出来——外挂着料就必在挤出机里；**两路都不在挤出机 ⟹ 没人填外挂 ⟹ 接的是 AMS**。
- `pure.candidateTrays`：单喷嘴机且 AMS 与外挂并存（X1C 形态）时二态二选一——外挂料在挤出机（`extLoaded`）=外挂态只看外挂；其余（AMS 槽料在机 / 无装载 255）=AMS 态只看 AMS。不适用形态走全池：双喷嘴机 / 纯外挂机（A1mini·P1S，无 AMS 槽可看）/ 无外挂槽；外挂被断料登记时退回 AMS（v203）。
- 效果：AMS 态下外挂登记条目不进池——CF 单直接拒收转人工，不再白跑没接的外挂（R20261222-009、R20261225-006 形态）；非 CF 单正常走 AMS（R20261225-005 形态）。v222 条目里的「取舍」（外挂着但料未装载时来 AMS 单白跑）与「无装载时哪路通机器报不出」的论断一并作废。
- 注释勘正：`pure.js`（candidateTrays JSDoc ④⑥、taskFeedChannel 动机）、`dispatcher.js`（paused 分支 v222b 注释、v221 段勘正）。v222b 的断料登记/播报按料路判方向保留（AMS 态下 AMS 单仍可能以 07FF 断料：料管已换到外挂但料还没填进去的半途态 / AMS 槽真没料）。
- 测试：v222-machine-identified-feed-test 15 项（二态决策表 / 006 场景改拒收 / 纯外挂机不受影响 / 断料登记压过外挂态 / 静态锚同时禁 v182 登记态式与 v222 中间版全池式）；v204 / precheck / tray-scorer / state-machine / special-slots / dispatcher-test 按二态语义更新。

## v223 H2D 喷头-料路对应修正（2026-12-27，曼波「你看清楚哪边外挂，右边就不应该有外挂命中，那里是 AMS」「h2d ams 和喷嘴对应有问题，哪来的右外挂」）

**实案**：R20261227-002（右喷嘴 PLA 件）自动匹配按色距命中「外挂料盘·右」（vir_slot 登记位 255，登记 PLA 白）→ 机端右挤出机根本没接外挂 → 开打 4 分钟 `07FF-2000-0002-0002`（挤出机侧无料）熔断取消；系统还错把 H2D 外挂盘拉黑 2h。同日 001/003 申请人手动指定 AMS 0 正常。台账追溯：H2D 映射到位 255 的 6 张单（12-19 R009 / 12-22 R003·004·006·007 / 今日 002）**全部失败**，走到进料的全是 07FF；位 254 的 CF 单（12-15 R003）成功——255 是固件残留登记，机端没有「右外挂」。

**机载事实（12-27 实测定案）**：①`device.extruder.info[].snow` = 每路挤出机当前料源，16 位：高字节=AMS 单元号/外挂虚拟位号、低字节=槽位——H2D 挤出机 id0（右喷嘴）在打时 snow=0x0000（AMS 槽 0）、挤出机 id1（左喷嘴）挂着外挂 PETG-CF 时 snow=0xFE00（star/spre=0xFEFF=外挂组无具体槽）；X1C 空闲 snow=0xFFFF（无料源），纯值 254 为旧形态兼容；②切片文件 `slice_info` 的 `<nozzle id>` 声明本板用哪个喷嘴（0=左/1=右）：台账全库走 AMS 成功件均声明 id=1，唯一外挂 CF 成功件声明 id=0——**右喷嘴的单只该走 AMS，左喷嘴的单走外挂**。

**修（三层）**：
- `client.js`：`decodeExtruderSource` 解码 snow → nozzles[].source（机器自报的每路当前料源：AMS 槽/外挂位/无料）；getAmsTrays 对多外挂位机逐位实装态——**没有任何挤出机指向的登记位（255）不进料位清单**（幽灵位消失）；外挂位命名跟机载归属走（「外挂料盘（左）」——接着它的挤出机 id1=左），单外挂位机不标方位，device 域缺报文时保留条目、归属未知不剔除（保守不误杀）；旧「外挂料盘·左/·右」臆造方位命名退役。
- `slicerExtract.js`：`parseSliceInfoExtras` 增 `printNozzles`——本板 `<nozzle id>` 声明（按 plateGcodePath 板号匹配，多板分发层另有 fail-closed）随单入档。
- `pure.js`：`nozzleFeedScope`（右喷嘴件→AMS 侧、左喷嘴件→接着外挂的那侧，机载归属未知/文件未声明/双喷头都用 → null 不判）+ `trayInNozzleScope`/`nozzleScopeText`/`scopeBlindDefault`；`buildAmsMapping` 全部选槽路径（自动/盲默认/逐条指定/单槽指定）只在**本单喷嘴料路上**选——指定错侧拒收（指定即权威不覆盖物理事实），料路上没有同材料时文案点明「不在本单喷嘴的料路」而不是误报「本机没有这种料」；`candidateTrays` 第二道防线 extAttached=null 不进池（防旧快照回灌）。
- 展示层：观察台/机队卡/审批台喷头标签 = 方位+机载当前料源（`左喷嘴（外挂）/右喷嘴（AMS）` 由机器数据渲染而非写死）；reservation `resolveTray` 兼容老单据旧名（外挂料盘·左/·右 → 单外挂位机唯一外挂位 / 多外挂位机按旧口径 254）；guide 补系统按切片声明喷头定料路。

**测试**：v223-h2d-nozzle-feed-test 11 项（snow 解码 / 实拍帧回放幽灵位消失 / X1C 型不误杀 / 双防线 / scope 判定边界 / R20261227-002 回放命中 AMS / 左喷嘴 CF 件只走 254 / 料路拒收文案 / 指定错侧拒收 / printNozzles 提取 / 静态锚）；v204（12）/v222（15）按新槽名适配。全量闸 102 文件 GATE_EXIT=0。

**未做/待办**：老的 prefTray 旧名只做了提交/审批链别名，历史单复刻若指定「外挂料盘·右」（幽灵位）会命中别名失败→报错转人工（可接受）；AMS 断料对称登记（v222 未完成项）不变；H2D 在打 R20261227-003（~16:55 完）后部署本批。

## v224 录像全面停止（素材保留）+ 权限管理界面重写（2026-12-27，曼波「录像功能全面停止并删除，现在素材够多了」→ 更正「素材不删除」；「权限管理界面用不了，ui也没做好」）

**录像停用（素材不删）**：
- `.env` 置 `VISUAL_ARCHIVE_ENABLED=0`（push 同步部署目标）→ `visualRecorder.start()` 启动即日志「已禁用」不拉流、不起循环、不推 NAS；`recordEvent()` 同加早退闸（`=0` 时索引行也不再写）。**已录素材（本地缓冲 + NAS visual-archive）原样保留不删**。
- `.env.example` 注释同步停录令；`visual-recorder-test` 显式隔离 `VISUAL_ARCHIVE_ENABLED=1`（dotenv 不覆盖已设 env，原有 recordEvent 断言不受 .env 影响）。

**权限管理界面重写（status.html，v220 面板三处根因）**：
- 根因①（用不了）：每次保存成功后 `openPermsPanel()` 再 `new <dialog>` 叠在旧弹窗上（旧的不关）→ 新老弹窗 `#newGName/#newGUser` 同名 id 重复，`getElementById` 永远命中最初那个空输入框 → 保存后必弹「先填组名」死循环。→ 改单实例弹窗 `getPermDialog()`（固定 id=`permDlg`）就地 `renderPermsPanel(dlg)` 重绘；所有输入按 `dlg.querySelector` 作用域取，按钮回调改传 `this`（`btn.closest('dialog')`）。
- 根因②（ui 没做好）：内联样式引用已废弃旧令牌（`--card/--txt/--line2/--dim` 等，v184 令牌归一后无定义）→ var() 解析失败 → 弹窗背景/边框透明。→ 面板改用现行令牌；`styles.css :root` 加旧令牌兼容别名（`--line2/--card/--txt/--dim/--sub/--amber/--hot/--cyan/--print/--ink/--mono`）——public 全量扫描未定义 CSS 变量归零（顺带修好 approve/index/status 里同款残留）。
- 根因③（UI 补齐）：授权用户名加 `/api/auth/users` 名册 datalist（原手输登录名易错）；权限列中文（观察/分发/更改设置）；分组卡/授权行布局整理；保存/删组/删授权就地刷新不重开弹窗。
- 测试：v224-perms-ui-and-recorder-off-test 8 项（停录双闸 / .env 开关落地 / 单弹窗锚 / datalist / CSS 变量全量扫描 / 内联脚本 vm 编译 / perms 四端点契约）+ visual-recorder-test 显式隔离。全量闸 104 文件 EXIT=0。

## v225 全量校准前置判据修复（2026-12-27，曼波「现在这些交互按钮又坏了，现在显示这个，也一并修复了」）

**实案**：状态页「🎯 全量校准」点下去弹 409「全机校准需要 AMS 内有料（固件用 AMS 供料路径标定）——当前 AMS 槽位为空。请先把料装进 AMS 槽位再校准；只想做自动调平可改用 type=level」——但 H2D（AMS0-3 满料）/X1C（AMS1-3 有料）AMS 明明满着。

**根因**：v196 校准端点预检读 `st.raw.ams.trays` 判空，而 `printerManager.getPrinterState(id)` 的 `printerStates` 对象**从无 `raw` 字段**（raw 只在 `client.getState()`，`/api/printers` 实测 `has raw=false`）→ `st.raw` 恒 undefined → `trays` 恒 `{}` → `amsEmpty` 恒 true → 所有 full 校准被 409 死锁（v196 的静态锚测试只查字符串，没跑过真状态对象，漏网）。同批复核其余按钮链路（回原点/轴移动/退料/文件列表/gcode 直控 + 状态机弹窗）均正常，无第二处坏点。

**修**：
- `src/printer/client.js`：新增并导出 `amsHasFilament(state)`——非外挂槽（`!t.external`）且料型非空（`t.type`）才有料（外挂料架不参与固件供料标定，保留 v196 语义）；输入为归一化打印机状态 `st`（其 `ams = client.getAmsTrays()`，v223 已剔幽灵外挂位）。
- `src/routes/printers.js` calibrate：`const amsEmpty = !amsHasFilament(st)` 替换 `st.raw.ams.trays` 读法；409 文案/suggestion/`if (amsEmpty)` 语义保持（v196 原意：仅 AMS 无料时拦，非空放行让固件自己判）。

**测试**：v225-calibrate-gate-test 7 项（H2D 实态放行 / X1C 放行 / P1S AMS 空仍拦 / 空槽与仅外挂有料仍拦 / 异常输入不抛 / 静态锚禁活代码读 st.raw + 锚 amsHasFilament 导出）。全量闸 105 文件 EXIT=0。

## v226 相机通道健康度 + 取件闸回线自愈（2026-12-28，曼波「我已重启，把后续处理一下让 c5p 以后也别再有这种问题了」）

**背景实案**：C5P 相机 8080 半死反复发作——轮转日志统计 12-24 起连日失败（12-24: 7 轮 / 12-26: 4 轮 / 12-27: 16 轮 / 12-28: 9 轮，抽帧超时 20s + 上游 connect ETIMEDOUT 重连风暴）；发单验收反复失败、取件闸摘不掉卡单，只有现场断电重启能恢复；重启后（队空时）系统也不主动复验，hold 继续挂着。修（四块）：
- **`src/services/cameraHealth.js`（新）**：拍照成败健康账——`reportOk`（连续失败清零/摘 dead，返回 recovered）/ `reportFail`（连续失败 ≥ `CAMERA_DEAD_FAILS` 默认 3 → dead，since=首败时刻）/ `get`/`isDead`。纯内存态（相机活没活由下一拍实测重判）。
- **`cameraSnapshots.snapshot()`**：全仓唯一拍照出口成功→reportOk / 失败→reportFail（含大小异常/黑帧拒收的快照异常）。
- **观测面**：`manager.getApiStates()` 透出 `cameraHealth`；`public/status.html` 机队卡顶栏徽标「📷 相机无响应 · 需现场断电重启」（title 带连续失败轮次+最后错误）。
- **调度面**：
  - 验收拍照失败分支（`acceptance.js`）：读 `cameraHealth.isDead` → dead 时单据轨迹落「📷 相机无响应…需现场断电重启（打印中勿断，打完再断）…相机恢复回线后自动复验」（type=visual-round/verdict=camera-dead 词表内）、DM 改「相机无响应+断电重启」话术+plaza 播报、重验退避 5min→`VISUAL_CAMDEAD_RETRY_MS` 默认 30min（不再每 5min 空转 20s 抽帧+重连风暴）；
  - `manager.handleConnect` 发 `printerConnect` 回线事件；`dispatcher.bindPrinterEvents` 监听：回线机有取件闸（非 manual-）→ 清 `acceptRetryBlockUntil`/`lastAcceptFor` 并触发一次 `_acceptanceOnDispatch` 复验（相机恢复+板空即自动摘闸，免人工清闸；`VISUAL_CONNECT_ACCEPT_MS` 默认 10min/机节流防轮询抖动刷屏）。

**4A wifi-guard 防复发调味**（同步改 4A 路由器 `/usr/bin/wifi-guard.sh`，已备份 `.bak-v226`）：`MIN_INTERVAL` 600→240s——5min cron 下原锁 600s 让一次 bounce 后下一轮（+5min=300s）必被锁跳过，实际节奏 10~15min；改 240s 后每轮 cron 都能救（C5P 现场断电重启后「关联+DHCP 但 ARP INCOMPLETE」等了 ~10min 才被第二次 bounce 救回，改后 ≤5min）。

**测试**：v226-camera-health-test 8 项（阈值/自愈翻转/多机隔离/连续语义/四组静态锚）。全量闸 106 文件 EXIT=0。

## v227 Creator 5 系列相机流对齐手册（2026-12-28，曼波「我是彻底断电，相机模块我觉得是你代码问题，从手册里看下」）

**手册核对（Parallel-7/flashforge-api-docs，GitLab 迁移版 wiki + `endpoints_creator5_1.9.2.yaml`）**：
- Creator 5/5 Pro 的 **8080 MJPEG 流「常开」、API 无法开关**；`streamCtrl_cmd` **在整个 Creator 5 系列是 no-op**（回 `{code:0,"Success"}` 但流不断；社区实测 close 后 22s 8080 仍在出帧）；`cameraStreamUrl` 恒在。5M 系（A5P）才是「需 `streamCtrl_cmd open` 才出流」——**旧口径「C5P 与 5M 同构需 open」不成立**。
- **代码问题**：v194 的 MJPEG 代理按 5M 系经验写——每个会话冷启发 `streamCtrl_cmd open`、teardown（保活到期/重连放弃）发 `streamCtrl_cmd close`。对 Creator 5 系列这些指令本不该发：手册说是 no-op，但 **C5P 固件是 1.9.9（手册只核到 1.9.8/2.0.0）——若 1.9.9 上 streamCtrl 被兑现，我们每次 teardown 的 close 就可能把相机流关死**（12-23 起相机连续失联的重点嫌疑）。

**修**：
- `flashforge.js`：新增导出 `isCreator5Model(model)`（`/^creator\s*5/i`）。
- `routes/printers.js` `subscribeMjpeg`：`skipStreamCtrl = FlashforgeClient.isCreator5Model(p.model)`——Creator 5 系列 `startStream`/`stopStream` 均置 null（不发 streamCtrl，直连 8080 取流）；5M 系（A5P）保留 open/close 语义。
- `PRINTER-LAN-API.md` C5P 相机流节按手册勘正。

**测试**：v227-creator5-camera-no-streamctrl-test（isCreator5Model 机型判定边界 / 静态锚：路由按机型跳过 streamCtrl、5M 路保留 / 文档勘正锚）。全量闸 107 文件 EXIT=0。部署后需请曼波再断电重启 C5P 验证（流常开则 hub 直连即出帧；006 取件闸将被回线自动验收摘掉）。

## v228 系统校准件不再误判机端直打（2026-12-28，曼波「我指的是之前每打一单就给我提示上一单是机端直打件，现在这个区分和识别对应都有问题」）

**病根**：全量校准按钮会触发打印机打 `auto_cali_for_user_param.gcode`（校准件）——旧逻辑只按「机上在打且系统无在册单」判机端直打：
- ①`jobEvent start`：登记 `externalBusy` + 播报/留痕「机端直打」；
- ②`jobEvent finish`：走 `_settleExternal` 挂 `external-auto_cali_for_user_param-…` 取件闸（覆盖该机原有单据闸，如 H2D R005）、写直打历史、播「机端直打收尾请取件」；
- ③之后每单排队 state-machine 读 `external-` 闸即提示「上一单是机端直打件，残留取件闸挂着」——而那是系统自己按的校准按钮打的校准件，不是人机端直打。

**修**：
- `dispatch/pure.js`：新增导出 `isCalibrationPrint(file)`——`/^auto_cali_for_user_param/i`（去空白、大小写不敏感、兼容 `.gcode/.3mf` 后缀）。
- `dispatcher.js` `jobEvent start`：`isCalibrationPrint(file)` → 只记日志「系统校准打印——不计机端直打、不挂取件闸」，不登记 `externalBusy`、不播报；其它文件保持原持闸/直打分支。
- `dispatch/external.js`：引入 `isCalibrationPrint`；
  - `_settleExternal`：校准件收尾直接清 `externalBusy` 返回——不挂闸、不写 `_logExternalJob`、不播报、不拍残板基准照，原单据闸保持；
  - `_healExternalBusy`：legacy 校准登记直接清（不按中断收尾挂闸）；
  - `_sweepExternal`：每轮清 legacy —— ①`external-auto_cali…` 残留取件闸自动 `releaseHold` 摘掉（校准件无取件义务）；②`externalBusy` 里校准文件登记清掉；③`打印中` 对账补登记跳过校准件。
- `public/state-machine.js` `heldExternal`：`external-auto_cali` 残留闸单独文案「上一单是系统校准打印件（全量校准）」，普通 `external-` 仍称机端直打。
- `DEVLOG.md` 本条目。

**测试**：v228-calibration-print-not-external-test 7 项（isCalibrationPrint 边界 / `_settleExternal` 校准件不挂闸不记历史 / 普通直打路径不变 / `_healExternalBusy` 校准登记清理 / 静态锚：start 特判、sweep legacy 清理+跳过补登记、state-machine 专属文案）。

## v229 全量校准结束后自动 G28 归零（2026-12-28，曼波「我发现板面是不是太高了，为什么系统没有处理 z 轴」/「视觉模块坏的」，与 v228 同批部署）

**现象**：12-28 凌晨 H2D 全量校准（`auto_cali_for_user_param.gcode`）后，定高拍摄帧构图漂偏：板面 19 列/171 块 vs 基准 11 列/99 块；pixelDiff 43~45%；空板本征判定命中「亮块/暗行」→ 假阳性「板面有件」→ 取件闸摘不掉、确认取件被判 cautious 卡单（15:32Z R20261228-002 实案）。
**病根**：`_snapBestView` 定高拍摄是**相对位移**（G1 Z−40×3）从当前静止 Z 起算；全量校准把 Z 停在非标准高度，起点一偏整帧构图就偏。Bambu 状态报文无 Z 坐标字段可读（v221 已核），无法闭环比对绝对高度；`pixelDiff`/板位闸只在判空方向 veto，判有件方向拦不住假阳性。
**修**：`dispatch/visual-chain.js` 新增 `_restoreZAfterCalibration`——系统校准件收尾（`dispatcher.js` finish 分支 `isCalibrationPrint` 特判）后延迟（`VISUAL_POST_CALI_HOME_DELAY_MS` 默认 4s），若机仍静止（IDLE/FINISH/FAILED）、无在册任务、无直打登记 → 发 G28 归零 + 清 Z 残留账 + plaza 留痕「校准归零」。校准本身要求空板，此窗口归零无撞件风险；普通验收不在板上带件时 G28（避免撞高件），仍走既有定高协议。若校准后立即有新任务接手（状态非静止/在册任务）则跳过归零（打印起始固件自会归零）。
**同批 v228 见上条**（系统校准件不再误判机端直打，两批代码同一次 push 部署）。
**测试**：v229-post-calibration-home-test 4 项（静态锚：finish 分支特判/归零方法门与 G28 清账/非拓竹直接返回/无效入参安全）。全量闸 EXIT=0（与 v228 同批跑，新增两测文件全绿）。


## v230 P0 X1C 视觉漏拦压件修复——本征判空 × 基准差分互证（2026-12-29，曼波「又是p0级事故，x1c的视觉模块没拦住现在板子上有件开打了」）

**事故链**：2026-12-28 16:30Z X1C R20261228-001（零部件1_PETG_2h15m）打完，床降到相机视野下方——实拍帧只能看到舱壁（MECHAX 墙）+ 床底框，热床面/件完全不在画面；本征判定核心区（X1C 行 6-9/列 4-13）扫到的是光滑空舱壁（E15=0/E20=0/亮块=0）→ 判「板面干净」；同时旧版 locatePlateRegion 把大面积白色舱壁误当热床（roiFrac 0.44）→ lowBed=false 不触发升板；更关键：X1C 的 `standard-empty.jpg` 基准（12-08 那张）本身就是一张**看不到板面的低床帧**（实拍核对），差分同判「板空」→ 发单触发验收 cautious 二连放行 → R20261228-003 压着 R001 板上的件开打（曼波机端拦停，人因码 50348044，工单已取消）。事故后已人工置闸 `manual-X1C-part-on-bed` 按住 X1C 自动派单。
**修**（`src/services/visualEvidence.js` analyzeBedPlateV2 本征路径）：
- **本征判空必须与基准差分互证**：本征 `empty===true` 且该机有基准时，内部再跑一遍差分链（`skipIntrinsic:true`）；差分明确 `empty===false`（有件/板面异常）或带 veto → 返回 `empty:false` + `veto:'diff-conflict'` + note「本征判空与基准差分冲突」——acceptance 否决分支闸保持（不参与 cautious/grayStreak 连判、5min 重验、连 2 轮 DM reviewer）；差分灰区 → `empty:null` 转人工；差分同判空才采信本征判空。
- `acceptance.js` veto 文案补 `diff-conflict` 映射「本征判空与基准差分冲突（疑似构图/板面不在画面）」。
- **X1C 基准修复**：把 12-08 低床无板基准备份 `standard-empty.pre-v230-20261229.jpg`，换回今日 14:12 发单前正常可见板面空板帧 `rebaseline-my7cx4yn-1798467174240.jpg`（provenance first-shot + 板位档案同帧重标）。
**测试**：v230-x1c-lowbed-conflict-test 3 项（可见板面空板帧判空非否决 / 床降出画面帧（本征 E15=0 但差分板面异常）→ diff-conflict 否决不得判空 / 静态锚互证守卫+acceptance 文案）。


## v231 diff-conflict 带 lowBed 触发升板复审（2026-12-29，曼波「向下动肯定是没问题的，因为是在远离喷嘴」）

v230 的 diff-conflict 冲突帧（本征判空但差分强占用/否决，典型=X1C 长件打完床沉出画面）原先只 veto 闸保持；按曼波裁决（床向远离喷嘴方向移动无撞板风险）改为 `lowBed:true` 走既有 `_recheckWithLift` 升板复审：沿机型升板计划（X1C fallback=G1 Z+40，远离喷嘴方向）步进重拍重判——板面可见后正常判空放行/有件拦闸；抬满仍不可见 → bedUnseen 60min 节流闸保持转人工。测试：v230-x1c-lowbed-conflict-test 补 lowBed=true 断言；回放矩阵 18/20 不变。


## v232 H2D 板位对齐检测假阳性暂停不熔断（2026-12-29，曼波「可以」）

**实案**：R20261229-006（高强度_PETG_2h10m @ H2D）19:36 开打 → 19:38:26 机端 pause、progress=0、HMS **83918988**（0x0500-808C = Build plate offset / H2D AI 板位对齐检测假阳性，板放正也会刹停，社区同码 BambuStudio issue #9945）→ 命中早期失败熔断「start 5min 内 progress=0 暂停 = 文件级失败」→ 系统主动取消（单子从列表消失、机器空着，后机端有人重打成了机端直打）。
**修**：
- `errorCodes.js`：HMS_HEX 加 `0500-808C` + DEC_CODES 加 `83918988`（phase during，desc「打印板偏移/对齐检测异常（H2D AI 板位对齐检测假阳性）」action 指引屏幕点「忽略并继续/继续」，带 `recoverablePause: true`）；顺带 `describeHms` 的 attr/code hex 转大写再查表（此前大写字母键如 0300-400A 小写查不到）。
- `dispatcher.js` paused 分支：识别 recoverablePause（hmsDesc.recoverablePause / hmsVal===83918988 / hmsCode 0500-808c）→ **不触发早期失败熔断**，保持 PAUSE 等现场点继续（暂停群播与 DM 已带人话原因+动作）；其余 progress=0 早停仍走原熔断。
**测试**：v232-alignment-pause-no-abort-test 4 项；error-codes-hms-test 12 项回归通过。


## v233 机端直打前 3 分钟特种槽误用监听 + H2D 定高多帧择优（2026-12-29）

**① 机端直打特种槽误用监听熔断（曼波令）**：机端直接发起的打印（Studio/屏幕重打）不走系统映射，可能误用特种槽隔离槽（特种槽只能走预约指定通道）。实现：
- `dispatch/pure.js` 新增纯函数 `directSpecialSlotHit(rawPrint, fleetPrinter, specialSlots)`：读原始报文 `print.mapping`（`ams_mapping`/`ams_mapping2` 兜底）槽位 id（0..3=AMS 槽，254/255=外挂位；实测 H2D 直接打印 [0]、X1C [2] 与实际用料槽一致）→ 映射机队槽名（AMS N / 外挂料盘·左…）→ 与特种槽清单比对。
- `dispatcher.js`：`_startDirectSpecialWatch`（机端直打开打即启动，仅非外挂 AMS 槽的机器；前 `DIRECT_SPECIAL_WATCH_MS` 默认 3 分钟、`DIRECT_SPECIAL_POLL_MS` 默认 3s 轮询；校准件排除）、`_fuseDirectSpecial`（命中即标 specialSlotFused、写直打历史 fuse:special-slot、plaza 播报、DM reviewers、调用 stopPrintOnPrinter 停机重试 1 次）、`_stopDirectSpecialWatch`（窗口结束/直打结束/机器非工作态自动收）；`jobEvent start` 直打登记后接线，`_sweepExternal` 对账补登记直打同样挂监听。
**② H2D 视觉卡闸双修**（曼波「两个机子又卡视觉识别，为什么还没做好」）：
- 实况：H2D 直接打印（高强度_PETG_2h10m）打完后仍在等取件；空板实拍帧反复被 fine-object 否决（14 轮）+ 判空被拒，R20261229-008 指定 H2D 卡队；另 C5P R001 相机无响应视觉永远不放行（已人工回执），两机均卡视觉。
- 根因：H2D 定高拍摄从当前静止 Z 起走 −40×3，打印件高度不同 → 静止 Z 不同 → 构图相对 12-26 基准整体漂移（差分 36%+），细网格在空板上把光照/纹理差当亮簇否决。
- 修：`visual-chain.js` `_snapBestView` 定高路径**多帧择优**——3 步各拍一帧，用 `compareWithBaseline` 取**基准差分最小**帧当判定帧（板上有件时各帧差都大，最小差帧仍最对齐构图）；H2D 基准换为 23:32 定高空板实拍帧 `accept-my7wx8y1-1798500771722.jpg`（旧基准备份 `standard-empty.pre-v233-20261229.jpg`，provenance cal:1/40/3 + 板位档案同帧重标）；生产复验新基准自比 板空 0%/无否决。
- 现场处置：C5P R20261229-001（有卢裕阳人工取件回执，但相机死无法视觉放行）resolveVisual 放行 → R20261229-005 开打；H2D 残板闸释放（实拍确认空板）→ R20261229-008 开打。
**测试**：v233-direct-special-slot-watch-test 7 项（纯函数命中/不命中/外挂位/空清单/兜底命名 + dispatcher/external 静态锚 + 多帧择优锚）。


## v234 X1C 升板方向修正（2026-12-29，曼波「策略和识别流继续优化到能投入生产为止」）

**实案**：X1C R20261229-009 被人工取消后床位沉出相机画面；R010 发单验收首拍 lowBed，旧 fallback 正方向 G1 Z+40×2 抬 80mm 后板面仍不可见（越抬越沉），bedUnseen 卡闸；手动 Z−40 一步后热床完整入画（实拍核验空板）。
**修**：
- `lift-config.js`：MODEL_DEFAULTS 增 X1C `{match:/X1C/i, dir:1, mm:40, steps:2, fixedHeight:false}`——负方向 G1 Z−40（与 H2D 同属床下沉式），仍走 lowBed 触发式升板（`calibrated=false` → provenance 仍 first-shot，不触发定高拍摄）；H2D 项补 `fixedHeight:true` 保持定高；resolveLiftPlan 的 calibrated 改为 `hit.fixedHeight === true`。
- `test/h2d-lift-config-test.js` 同步：X1C 默认负方向 −40×2 + 非定高断言、env 覆盖预期、`_recheckWithLift` 负方向升板/归位断言（16 项全绿）。
**意义**：X1C 低床误判→升板复审链路现在方向正确可自愈（不再需要人工挪 Z 或人工清闸）；H2D 维持定高多帧择优。


## v235 C5P 相机链路加固——persistent 持久上游 + 流接通即刷健康（2026-12-29，曼波「继续修相机链路，不要再跟我说相机坏的问题」）

- `routes/printers.js` createMjpegHub：新增 `persistent` 选项（Creator 5 系 `skipStreamCtrl` 机型启用）——无订阅者过保活窗口也**不 teardown/不销毁上游/不调 stopStream**，保持一条常连上游扇出给快照与观看；订阅者断开只摘订阅不碰相机（C5P 8080 单客户端，避免任一断开把固件相机流挂死）；上游断线重连退避链不变（超次 teardown，下次订阅冷启）。
- 上游 onOpen 接通即 `cameraHealth.reportOk(name)`——相机流恢复不用等下一次视觉快照才清「📷 相机无响应」死标。
- `test/mjpeg-fanout-test.js` 增 persistent 断言（无订阅者过保活窗口不销毁上游/不关流/不重建）；全量测试见下。


## v236 文件来源识别与区分管理补全（2026-12-29，曼波「还在把上一单误认为机端直打，说明文件来源识别和区分管理还没做好」）

**两个误判源**：
1. **系统预约单取消/失败残板闸冒充机端直打**：`_gateResidueAfterStop` 给所有收尾残板挂 `external-<file>` 闸——系统单（R20261229-011 人工取消、R20261230? 等）也被状态机/前端当「机端直打件」，下单一发就提示「上一单是机端直打件」。
2. **下发回执超时窗口把系统单登记成机端直打**（R20261229-012 @ X1C 实案）：`project_file` ack 超时 40s，机端其实已 RUNNING，但 `printing.set` 在 await 之后才写 → jobEvent start 看到「无系统单」→ 登记 externalBusy + plaza「机端直打」；随后 ack timeout 回滚+reconcileLostAck 补记，但 externalBusy 残留（X1C 打系统单时 externalBusy 仍有 shangx 条目实锤）。

**修**：
- `dispatch/external.js` `_gateResidueAfterStop`：系统单（task.recordId 存在）残板闸键 = **recordId 本身**（走「上一单 Rxxx 还在等取件」语义；清板后发单验收板空自动放行/管理员清闸）；仅无 recordId 兜底保留 external-；系统单残板闸不再写 external-jobs 直打历史。
- `dispatcher.js` dispatchLocked：**下发 project_file 前先 `printing.set(printer.id, task)`**（含取消窗口/预登记），失败回滚时摘除（若机端实际已开打由 reconcileLostAck 按 subtaskName 匹配补记）；成功路径清 `externalBusy` 并停特种槽监听（身份=系统单）。
- `dispatch/matching.js` reconcileLostAck 自愈认领时清 `externalBusy` + 停监听（防残留直打标记）。
**测试**：v236-gate-origin-test 4 项（系统单闸键=recordId 且不写直打历史 / 无 recordId 兜底 external- / _settleExternal 保留 external- / 静态锚：下发前预登记 printing+回滚摘除+自愈清 externalBusy）；全量闸见部署记录。


## v237 临时取件闸自动放行兜底（2026-12-29，曼波「c5p已经重启，如果还是用不了先临时上个自动放行保证工期吧」）

- `dispatch/acceptance.js` `sweepReceiptHoldTtl`（10 分钟巡检）新增 env 兜底：`HOLD_AUTO_RELEASE_MS_<机名大写剔非字母数字>`（生产配 `HOLD_AUTO_RELEASE_MS_C5P=300000`，5 分钟）——该机任意非 `manual-` 取件闸（含 external 残板闸）挂置超阈值即自动 `releaseHold` 放行 + plaza「临时自动放行」+ 单据历史（via=temp-auto-release）；`manual-` 运维闸永不受影响；相机恢复后删 env 即回到纯视觉确认。
- **上线前备份**：.env 追加一行（追加非改行）；本地 .env 与生产 .env 检查见核验输出。
- **测试**：v237-hold-auto-release-test 2 项（静态锚 env/留痕/manual 豁免/external 顺序 + 行为：仅超阈值 C5P 放行、未超阈值/未配置/manual 均不动、plaza 留痕）。

## v240 管理 UI 三功能 + 全项目审查修复批（2027-01-01，曼波令「审查全项目，管理系统 ui 继续设计和迭代 ui 并创造新功能落地，整体架构给自己先列计划书再落地部署」）· 顶层归档 `9fe1742` · feat

计划书与设计说明落仓库（docs/superpowers/plans+specs/2027-01-01-v240-*），四路只读审查工位（UI/架构/分发链/文件处理链）并行跑审查，修复批全部带断言。全量闸 EXIT=0（回放矩阵 18/20，2 白名单 FAIL 待 v219）。

- **新功能①视觉诊断面板**（观察台机卡，全员可见/按钮 admin）：`GET /api/printers/:id/visual-status`（plan/baseline provenance+stale/lastVerdict/cameraHealth/receiptHold/directOut）+ `visualEvidence.getLastVerdict`（withLastVerdict 包导出口，正常/抛错两路留痕，内存态重启清）+ 🔄 重定基准/👁 立即巡检按钮（IS_ADMIN 门控，走既有守卫链端点）。起因=01-01 X1C 基准协议不一致误拦 7.5h 只能 SSH 翻日志。
- **新功能②直出模式徽标**：`/api/printers` 每机透出 `holdAutoReleaseMs`（与 v237 sweep 同键算法）；观察台机卡徽标 + 队列总览等取件行直出倒计时 + 机队悬浮坞（displayStatus 跟 v203）。C5P 直出（5 分钟自动放行）后申请人不再误以为在等视觉。
- **新功能③分发流水线看板**（数据看板）：纯函数 `pure.pipelineStages`（阶段计数/滞留 Top5 阻塞归因/直出倒计时）+ `GET /api/dispatch/pipeline`（机队只透 4 字段）；`getQueueSnapshot.enqueuedAt`、`listReceiptHold.holdAt` 补齐（v168 E-4「已等 Xh」死码顺带治好）。
- **安全 P0×2**：①`/:id` 机级权限闸前置 `requireUser()`（原挂法 req.user 恒 undefined → 受控机对所有人含 admin 404=「一设授权整机消失」）；②畸形路径 id 一律 404——`/api/printers/1.5/pause` 曾 `parseInt('1.5')=1` 绕过机级权限**真打到 H2D**（01-01 生产实锤，见下）。
- **凭证剥离**：`getApiStates` 解构剥 accessCode/serial + `toPublicDto`（/available、GET /:id 出口）；内部凭证路径（cameraSnapshots/visualRecorder/补光拍照）改读 `getPrinterState` 原始对象。任意登录成员此前可拿六台机 LAN 凭证直连 MQTT（生产实测 accessCode/serial 全员可见）。
- **其余安全/存档**：WS 画面中继补 observe（upgrade 内 checkPrinterPerm）；permStore/specialSlotsStore 原子写+损坏隔离（`jsonStore.js`，权限档损坏=非 admin fail-closed、isCorrupt 随 /api/health 透出）；special-slots POST 畸形 body 400；paramModel 默认路径迁数据区（原在部署目录内、push 即清——每次部署丢已采纳模型）；/api/health 匿名面收窄（stores 明细只给登录者）；备份面补 dispatch-state/perm-groups/special-slots/param-model/quiet-backlog 五类。
- **分发链 P1×2**：v236 预登记窗口内落盘的重启恢复以 printing 为准不回队（防同任务双份/双打）；回执丢失认领补齐「开打成功才写」字段（自动切片件关续件+供料映射重建打标）+ 文件名去扩展名精确匹配（防直打短名认领无关单）+ 维护模式对账照跑。
- **分发 P2 同族**：取件码/页面回执按绑定 printerId 摘闸（同 recordId 双闸摘错机）、仅真摘闸才清机；holdQueue 换闸清旧单取件码；dequeue 同摘 recover- 恢复闸；巡检续件分支清 activeTask；验收 finally 不复活已删 watch 状态；failTask 首条 DM 计数语义维持（未动，记录）。
- **自源暂停识别**（01-01 暂停事故直接产物）：`manager.selfPauseAt` 60s 窗口标记——本系统 API/观察台下发的 pause 不再按「机端自动暂停」群播/DM/登记外挂盘/早期失败熔断（开打 5 分钟内 progress=0 的手动暂停此前会被熔断取消）。
- **X1C 定高拍摄**（01-01 取件闸挂 7.5h 实案根治）：升板改 `−40×1 步 fixedHeight:true`（基准/验收同协议同高）；基准由 `_rebaselineIfAged` 协议不一致自动重采——首轮验收可能再拦一次属预期。
- **UI P1**：审批台首屏 15s 空转（loadAll 首发）/视觉放行结果被 loadAll 清空（先刷后写+兜底弹窗）/双喷头门槛同步 v193「确有左右语义」/「已通过」单进活跃区/温度输入 .tempRow 重绘守卫/ESC 关预览 WebGL 泄漏/dashboard「已拒绝」→「已驳回」。
- **测试纪律**：新增 v240-management-ui(12)/v240-security-fix(12，HTTP 级迷你 app)/v240-dispatch-fix(9) 三套；回放矩阵加「已知 FAIL 白名单」棘轮（白名单外新 FAIL 即红）；v201 零用例即失败；external-print `&& false` 恒真断言改真；flashforge/local-reservation 机队清零防 require 即连生产机；报错群播未配 webhook 时日志如实说「跳过」。
- **生产事件（诚实记录）**：审查验证「畸形 id 绕过」时对生产发了 `POST /api/printers/1.5/pause`（带管理令牌）——闸确实没拦、真把在打的 H2D 暂停 ~2 分钟，系统播「机端自动暂停：HMS 未知」进群（撤不回）。已立即 resume 恢复，单据无损；教训=验证鉴权缺陷绝不对生产发写探测（只读端点/本地桩），已写测试钉死修复。

## v240b 文件处理链审查修复批（2027-01-01，同日四路审查的最后一路结算）· 顶层归档 `771760d` · fix

- **闪铸直通提取解压护栏**：内嵌 gcode 条目 128MB 上限（zip header.size 才见真实大小，超限 noRetry 人话错误）——提交口只卡压缩体积，几十 GB 声明条目会全量解压进内存打爆进程（分发引擎+网页全挂）；同类护栏 shared/sliceArtifacts/slicerExtract 齐备唯独这条自动链漏网。同段修 plate_1 硬编码→按 `fileMeta.plateGcodePath`（单板 plate_2 形态 v170o 口径，回落 plate_1）。
- **盘内份数推导续打**：autoSlice `MAX_COPIES=50` 钳制下 51-99 份单此前开打即 `remaining=0`——实际只打 50 件且单据直落「已完成」，少打无任何痕迹。改按真实 copies 推导：`remaining = quantity − autoSliced.copies`（>0 走 completeTask 续打逐件补；=0 维持一次成型语义；失败路径不动）。
- **审批台缩略图** png 条目 8MB 护栏（对齐 slice-preview 口径）。
- **恒真断言退役 ×3**：card-escape `|| true`（且原正则 `\/` 写错）/history-render 两处「占位」改真断言（status.html 不注入 fleet-dock、机队卡无 manual- 分支——与实现语义一致）。
- **测试**：新增 v240b-file-chain-test 6 项；v187 静态锚随 platePath 更新；全量闸 EXIT=0。
- **未修记录（下一轮输入）**：slice-preview 产物 preview/ 子目录泄漏永不回收；提交/复刻/PUT 响应下发服务器绝对路径（违背自家 v62 裁剪纪律）；多源文件入库同时驻留 12×200MB 缓冲；多处「先 readFileSync 后检查」；非终态单源文件永不清理；fileMagicOk 二进制 STL solid 短路；engine3mf visited 全局去重可丢合法重复实例；cookie 无 Secure（LAN http 下不能开，记录权衡）/cors 全开放；push.js 无回滚无版本标记；日志无时间戳轮转。

## v241 全项目审查批+文档修正+下一轮计划书（2027-01-03，曼波令「审查全项目，代码debug+文档修正，下一轮新功能设计和链路维护优化，多查官方手册」）· 顶层归档 `3865ee2` · fix

五路只读审查工位（A 分发/B 视觉/C 文件链/D 前端路由/E 文档一致性——自定义工位组 magpie 网关挂，全降级内置工位）+ 修复批 + 官方手册调研 + 下一轮计划书 [docs/superpowers/plans/2027-01-03-v242-next-round-design.md](docs/superpowers/plans/2027-01-03-v242-next-round-design.md)。

- **B 域 P0×2（压件路径）**：①复查链 veto 帧被像素 fallback 架空——`visual-chain.js` V2 采纳条件补 `|| v2.veto`（细网格否决帧此前被丢回像素链，小体积簇 ≈1.2% 像素恰在像素判空线下 = v218 白环否决在复查链失效）；②C5P 直出兜底武装条件加 `cameraHealth.isDead`——相机健康时不盲摘验收判「有件」挂的闸（v237 语境本意=相机半死保工期；相机恢复后视觉链自会摘闸）。
- **A 域 P1×2+P2 批**：无指定机工程 3mf 不再被直通闸拦死（v187 豁免口径对齐）；manual- 闸轨迹分流「运维压闸」文案（不再空头承诺视觉自动放行）；holdAcceptable 补排 stateStale；reconcile 恢复补「该机无在册」守卫；巡检续打分支补 cleanupMachineAfterJob；failTask 首败 DM 计数 +1 口径；external.js `printerName` 死引用→`printer`（自动匹配完成单的滞留 DM 定位恢复）；死方法批退役（_gateSnapshot/isKnown/hasDispatchHistory/_hasBaseline）；候选基准日志诚实化（复核器未接线不承诺自动重采）；忙机排队归因档（不再误报缺料）。
- **D 域安全收口**：N1 审批指定机补 `checkPrinterPerm` 机级闸（此前复刻有闸审批无闸）；N2 `/api/dispatch/pipeline` 机队可见性过滤（走 filterFleetForUser=N3 死代码转正）；colorHex 进 style 前过 6 位 hex 白名单×5 处（approve.html 丝材元数据=上传者可控真面）。
- **C 域 P1×2**：reservationStore 默认路径迁出部署目录（push `rm -rf` 不再可连带清预约库——paramModel 同族护栏）；解压闸四处补齐（autoSlice slice_info / orientationExtract 两处 / training model_settings，对齐 slicerExtract 8MB/32MB 口径）。
- **测试可移植性**：failure-report-test/v224-test 依赖仓库 `.env` 的断言改「无 .env 干净工作区跳过/自备 env」——fresh worktree 全量闸必红修复（v224 另补 .env.example 模板值=0 断言）。
- **文档修正 42+ 处**：README/USER-GUIDE/ONBOARDING/PRINTER-LAN-API（结构性去重 377→310 行+闪铸「零代码」断言重写+SFTP 22 残留全清）/VISUAL-ARCHIVE（v224 停摆现状头注）/TRAINING-ARCHITECTURE（待审池退役注记）/AGENTS（指令口径）/DEVLOG 头部指针（v240/v240b 指向+括号）/.env.example（TTL 语义+录像默认 0+上传通道注释）；取件 TTL「24h 自动放行」三文档全量修正为 v170 滞留升级语义。
- **官方手册调研**：Developer Mode（固件更新后未开启则第三方下发任务可能被授权机制拦——链路风险进计划书 N1 机队固件台账）/ Bambu Local Server（SDK 需申请，调研项）/ Fleet Hub（企业授权）/ Flashforge 无官方 API 维持实测为准。
- **测试**：新增 v241-perms-dispatch-test 5 项 + v241-audit-fix-test 12 项；v237-hold-auto-release-test 扩 3 项（相机 dead 武装/健康不盲摘）；全量闸 EXIT=0。
- **未修记录（下一轮输入，已进计划书）**：B 域互证补两档/门态护栏/热块判别器/H2D 标定/白环三帧入矩阵；C 域同步 IO/绝对路径下发/入库缓冲/孤儿清扫/ledger 轮转；D 域纵深余项（esc/jsq 统一/Number 守卫）；A 域 #10 materialPrefer；push.js 回滚位+日志轮转；/api/dispatch/queue 可见性收不收紧待裁决。

## v242 视觉安全收口批（2027-01-03 同日第二批：v242 计划书 T1-T4+T6 落地）· 顶层归档 `e3a9387` · fix

曼波令「继续推进」——按 v242 计划书施工（四项裁决 7d4e666 已落档）。五任务+探针，判定链改动全帧库回放验证（20/22，FAIL 仍仅白名单内两帧）。

- **T1 门态护栏四链闭环（B-P1-C）**：确认链/external 放行链补 doorOpen 守卫（此前只有复查链 v170p+发单验收链）——门开画面含舱外景物/玻璃反光差分不可信：确认链不判定不直放进复查队列、external 链闸保持。visual-pose-test 升级四链锚（22 断言）。
- **T2 互证补两档（B-P1-1/P1-4）**：①diff 灰区时本征判空降级灰区（黑中小件盲区收口——证据不足不采信单侧判空，走既有二连/升级）；②窗口通道命中（features.window 非空）→ veto='window-hit' 强否决（本征早退路径绕过 v201 窗口通道的洞）。强否决先于灰区降级。
- **T3 热块板内/板缘判别器（v219 计划项）**：fineObjectScan 补 hot 外接框像素坐标 × 板位档案窗口（bed 段→normalizedWindow→pixelWindow，不依赖 calib）求交 =plateOverlap；消费端分支：板内占比≥0.6（env VISUAL_FINE_OBJ_PLATE_OVERLAP）=板上物体维持 veto='fine-object'；贴板缘/出板=板位移形态 → veto='fine-object-plate-shift'+lowBed:true 走既有升板复审链（v218b「恒转人工」的自动化升级，fail-closed 保持——升板帧仍过全部守卫）。白环帧实测板内占比 100% 维持 veto ✓。
- **T4 白环两帧入回放矩阵（v218 承诺的回归锚缺位补齐）**：accept-white-ring-1240/base-complete-white-ring-1239 打标 expectAny[occupied,gray]（锚定语义=「拦截即正确」，唯判 empty 不可接受）——矩阵 20/22。true-empty-1202-baseline 为基准素材不入矩阵。
- **T6 兜底顺延档（曼波裁决「做但 env 默认关」）**：sweepReceiptHoldTtl async 化（定时器侧 Promise.resolve().catch 接住 rejection）——HOLD_AUTO_RELEASE_RECHECK=1 时兜底摘闸前试拍轻判定，判「有件」则顺延一档（计时锚重置）+plaza 留痕；拍不到/判空/判不出维持放行（真 dead 语义不拖工期）。默认关=C5P 现状零帧试拍必失败零开销。
- **T5 窗口标定探针入库（本批不落 env）**：scripts/window-calib-probe.js 离线跑帧库 delta 包络——H2D 单通道可行带 dDark∈(1.67,3.22]（判有件组仅 3 帧）、X1C 四通道可行但判有件组仅 1 帧（单帧锚定过拟合风险）；标定生效会恢复 glasslight 帧 envReconstruct 降级（v216 安全语义回退）——待帧库扩充（判有件组 ≥5 帧）→实跑验证→曼波确认后再落（计划书 T5 节有完整路径）。
- **测试**：新增 v242-visual-hardening-test 7 项（T2/T3/T6 静态锚+T6 三态行为：判有件顺延/拍不到放行/默认关零开销）；visual-pose-test 升级四链门态护栏锚 22 项；v237 静态锚扩窗；回放矩阵 20/22（白名单内 2 FAIL 不变）。
