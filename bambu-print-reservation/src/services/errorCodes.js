/**
 * 报错码语义表（v147/v148，曼波令「报错码与实际问题匹配——群通知给具体问题描述而不是
 * 发个错误码」+「区分打印前机端自报错 vs 打印途中报错，按类自动处理」）：
 *   - describe(code) → { phase, desc, action }：拓竹 fail_reason/print_error 十进制位图
 *     + 段级 fallback（高 16 位分段：0x03xx=人因/运动控制、0x05xx=口径/文件/存储、
 *     0x07xx/12xx=AMS、0x0Cxx=AI 摄像头——调研工位官方 wiki 核实）
 *   - describeHms(attr, code) → 同结构：HMS 码走「段-码」十六进制键（0300-8015 形态）
 *   - phase：before=打印前机端自拒（调平/口径/文件/AMS——无实际消耗）｜during=打印途中
 *     （断料/堵料/跌件/热异常——有消耗）｜human=人因（停止/取消）｜unknown=待真机核对
 *   - 建议动作：before→不重排转人工｜during→按失败重排｜human→取消收尾不重排
 *
 * ⚠ 命名空间警告（调研工位核实）：HMS 十六进制码（0300-8015 形态）与 fail_reason/
 * print_error 十进制位图是**两套编码**，同形值语义不同（0300-8015 断料 HMS ≠
 * 0x03008015 位图人因停止；0300-400C 取消 ≠ 0500-400C 没插 SD 卡）——入库按各自键空间。
 * ⚠ remain 式教训同理：本表「待真机核对」条目不作自动处理依据，仅翻译展示。
 */

// ---------- 拓竹 fail_reason / print_error 十进制位图（A 节：实验室实锤+段规则） ----------
const DEC_CODES = {
  50348044: { phase: 'human', desc: '打印已取消——有人在机器屏幕或 App 上取消了任务', action: 'human-terminate' },
  50331653: { phase: 'human', desc: '机端人工停止（A1/P1 老世代停止指纹 0x03000005）——非硬件故障', action: 'human-terminate' },
  83902535: { phase: 'before', desc: '喷嘴口径不匹配（0x05004047）——切片文件口径与机器实装喷嘴不符，机端秒拒', action: 'no-retry' },
  // 83918929 = 0x05008051（R20261207-006/-009 H2D 实案，2026-12-08 曼波确认=打印板设置问题）：
  // 板型错配自拒——开打帧 bed_type 由切片 curr_bed_type 映射，切片器里板型选错才会到这
  83918929: { phase: 'before', desc: '打印板类型与切片文件不符（0x05008051——切片用的板型与机器实装板对不上，机端板检测自拒）', action: 'no-retry' },
  // 83918988 = 0x0500808C（2026-12-29 H2D R20261229-006 实案：开打后 2 分钟内 progress=0 暂停，
  // 被早期失败熔断误判文件级失败自动取消 → 用户看到单子莫名消失）。0500-808C = Build plate
  // offset / 板位对齐检测异常——H2D 的 AI 对齐检测假阳性，板放正也可能刹停；屏幕点「忽略并
  // 继续」即可恢复。recoverablePause=true：暂停期间不得自动熔断取消。
  83918988: { phase: 'during', desc: '打印板偏移/对齐检测异常（0x0500808C——H2D AI 板位对齐检测，板放正也会假阳性刹停）', action: '到打印机屏幕点「忽略并继续」/「继续」即可恢复打印；若板确实没摆正先摆正再继续', recoverablePause: true },
  70001: { phase: 'during', desc: '打印异常中止（具体原因看机器屏幕）', action: 'retry' },
};

// 段级 fallback（高位 16 位）：未收录的具体码按段给通用描述
const SEG_FALLBACK = [
  { test: (v) => (v & 0xffff0000) === 0x03000000, phase: 'human', desc: '运动控制/人因段错误（0x03 段——含人工停止、暂停、仓门、调平类）' },
  { test: (v) => (v & 0xffff0000) === 0x05000000, phase: 'before', desc: '文件/口径/存储段错误（0x05 段——切片文件、喷嘴口径、SD 卡类）' },
  { test: (v) => (v & 0xffff0000) === 0x07000000 || (v & 0xffff0000) === 0x12000000, phase: 'during', desc: 'AMS 供料段错误（0x07/0x12 段——料盘/送料/回抽类）' },
  { test: (v) => (v & 0xffff0000) === 0x0c000000, phase: 'during', desc: 'AI 摄像头检测段（0x0C 段——首层/拉丝检测类）' },
];

// ---------- 拓竹 HMS 码（十六进制「段-码」键，官方 wiki 全表节选） ----------
// phase: before=打印前机端自拒 / during=打印途中 / human=人因 / unknown=待真机核对
const HMS_HEX = {
  // —— 打印前类（调平/归位/口径/文件/存储/环境——机端自拒，无消耗）——
  '0300-4002': { phase: 'before', desc: '自动调平失败，打印中止', action: '人工清热床异物/重做调平后重发' },
  '0300-4000': { phase: 'before', desc: 'Z 轴归位失败，打印中止', action: '人工检查 Z 限位/丝杆' },
  '0300-4009': { phase: 'before', desc: 'XY 归位失败', action: '人工检查皮带/限位' },
  '0300-400A': { phase: 'before', desc: '机械振动校准失败', action: '重发一次可试，再败转人工' },
  '0300-400E': { phase: 'before', desc: '电机自检失败', action: '人工跑自检程序' },
  '0300-4005': { phase: 'before', desc: '喷嘴风扇转速异常', action: '人工检查风扇堵转/线材' },
  '0500-4038': { phase: 'before', desc: '切片文件喷嘴口径与机器不符，文件无法打印', action: '改口径重新切片重传' },
  '0500-4037': { phase: 'before', desc: '文件与打印机型号不兼容', action: '用对应机型配置重新切片' },
  '0500-8036': { phase: 'before', desc: '切片文件与机型不匹配', action: '核对机型预设后重传' },
  '0500-4014': { phase: 'before', desc: '切片失败', action: '检查切片参数重传' },
  '0500-4002': { phase: 'before', desc: '文件路径/文件名不支持', action: '重命名重传' },
  '0500-4003': { phase: 'before', desc: '打印文件解析失败（文件损坏）', action: '重新导出/上传' },
  '0500-400B': { phase: 'before', desc: '文件下载失败（网络异常）', action: '查网络后重传' },
  '0500-400C': { phase: 'before', desc: '没插 SD 卡', action: '插卡重发' },
  '0500-4008': { phase: 'before', desc: '任务启动失败', action: '重启机器后重发' },
  '0500-4006': { phase: 'before', desc: '存储空间不足', action: '清理 SD 卡后重发' },
  '0500-C010': { phase: 'before', desc: 'SD 卡读写异常', action: '换卡或格式化 FAT32' },
  '0500-403A': { phase: 'before', desc: '环境温度过低（<10°C）机器拒绝动作', action: '保温/转人工' },
  '0300-8011': { phase: 'before', desc: '热板与切片 G-code 不匹配（没放官方带标记热板/放错板）', action: '换正确热板后重发' },
  // 0500-8051（fail_reason 位图 83918929 = 0x05008051，R20261207-006/-009 H2D 实案
  // +2026-12-08 曼波确认「是我打印板设置问题」实锤）：切片文件板型与机器实装板不符，
  // 机端板检测自拒。此前挂「语义未确证」系 0x0500-1071 换算笔误——真实低 16 位是 8051，
  // 与 client.js BED_TYPE_TOKENS 注释里 textured_plate 硬编码教训码 [0500-8051] 同源。
  // 开打帧 bed_type 由切片 curr_bed_type 映射（v46 曼波真单批），提交侧校验走打印板联动
  '0500-8051': { phase: 'before', desc: '打印板类型与切片文件不符（机端板检测自拒——切片用的板型与机器实装板对不上）', action: '在切片器里把打印板类型改成与机器实装板一致后重新切片重传' },
  // 0500-808C（报文十进制 83918988，2026-12-29 H2D 高强度_PETG_2h10m 实案，曼波「可以」）：
  // 打印板偏移/对齐检测异常——H2D AI 板位对齐检测假阳性（板放正也会刹停；社区同码
  // BambuStudio issue #9945），屏幕点「忽略并继续」即恢复。recoverablePause 标记供
  // dispatcher.paused 分支跳过早期失败熔断（不得自动取消系统单）。
  '0500-808C': { phase: 'during', desc: '打印板偏移/对齐检测异常（H2D AI 板位对齐检测假阳性——板放正也可能刹停）', action: '到打印机屏幕点「忽略并继续」/「继续」即可恢复打印；若板确实没摆正先摆正再继续', recoverablePause: true },
  '0C00-8009': { phase: 'before', desc: '找不到热板定位标记（没放官方板/板放偏）', action: '摆正带标记热板后重发' },
  '0300-8019': { phase: 'before', desc: '没放热板', action: '放板重发' },
  '12FF-4001': { phase: 'before', desc: '禁用了 AMS 但 AMS 里还挂着料（应从料架走料）', action: '卸 AMS 料改挂料架后重发' },
  // —— 打印中类（断料/堵料/跌件/热异常/AI 检测——有消耗）——
  // 0200-000X 断料族（2026-11-29 H2D 断料暂停实案，曼波现场核对 131073=耗材用完）：
  // 报文十进制 131073/131074/131078 = 0x00020001/0002/0006——describeHmsDecimal 按高/低
  // 16 位拆出「0002-000X」键；wiki 展示形态「0200-0001」作同义别名一并收录。
  // v183 降级文案：'0002-000X' 是「级别-ID」半截尾巴键（非全码），同尾巴可能对应断料
  // 也可能对应炒面/卡料（全码才能区分）——desc 不再咬死「耗材用尽」，改按现场为准；
  // '0200-000X' 旧 wiki 形态键（11-29 实锤过的全形态）保留原断料文案不动。
  '0002-0001': { phase: 'during', desc: '耗材/挤出异常（断料或炒面卡料——半截码无法区分，以现场为准）', action: '到机端看屏幕完整 HMS 码：若为断料换料续打；若为炒面/卡料取消重打' },
  '0002-0002': { phase: 'during', desc: '耗材/挤出异常（断料或炒面卡料——半截码无法区分，以现场为准）', action: '到机端看屏幕完整 HMS 码：若为断料换料续打；若为炒面/卡料取消重打' },
  '0002-0006': { phase: 'during', desc: '耗材/挤出异常（断料或炒面卡料——半截码无法区分，以现场为准）', action: '到机端看屏幕完整 HMS 码：若为断料换料续打；若为炒面/卡料取消重打' },
  // 0002-0012（报文 131090 = 0x00020012，R20261209-003 H2D 实案 + 曼波现场确认「耗材
  // 设置错误被拒」）：AMS 指定槽的耗材类型/颜色与切片文件不符，机端开打前自拒
  // （progress=0 秒拒形态，早期失败熔断命中）。打印人侧动作=改切片用料或换 AMS 槽料。
  '0002-0012': { phase: 'before', desc: '耗材设置错误（AMS 槽料与切片文件不符，机端开打前自拒）', action: '在切片器里改用机器现装的耗材重新切片重传，或把 AMS 对应槽换成切片指定的料' },
  '0200-0012': { phase: 'before', desc: '耗材设置错误（AMS 槽料与切片文件不符，机端开打前自拒）', action: '在切片器里改用机器现装的耗材重新切片重传，或把 AMS 对应槽换成切片指定的料' },
  '0200-0001': { phase: 'during', desc: '耗材用尽（AMS 断料暂停）', action: '人工续料后在机器屏幕点恢复即可继续打' },
  '0200-0002': { phase: 'during', desc: '耗材用尽（AMS 断料族）', action: '人工续料后恢复打印' },
  '0200-0006': { phase: 'during', desc: '耗材用尽（AMS 断料族/料盘空）', action: '人工换料盘后恢复打印' },
  '0200-0012': { phase: 'before', desc: '耗材设置错误（AMS 槽料与切片文件不符，机端开打前自拒）', action: '在切片器里改用机器现装的耗材重新切片重传，或把 AMS 对应槽换成切片指定的料' },
  '0300-8015': { phase: 'during', desc: '断料（料已耗尽），换料后可续打', action: '换料续打；不行按失败重排' },
  '0300-8004': { phase: 'during', desc: '断料（料盘侧）', action: '换料续打' },
  '0300-8016': { phase: 'during', desc: '喷嘴堵料（挤出异常检测）', action: '人工通喷嘴后续打或重排' },
  '0300-4006': { phase: 'during', desc: '喷嘴堵塞，打印中止', action: '必须人工通/换喷嘴，任务重排' },
  '0300-8008': { phase: 'during', desc: '喷嘴温度异常，打印中止', action: '人工检查加热棒/热敏，重排' },
  '0300-8009': { phase: 'during', desc: '热床温度异常', action: '人工检查热床接线，重排', unknown: true },
  '0300-800F': { phase: 'during', desc: '仓门/顶盖被打开，打印自动暂停', action: '关门后机器上点继续；久无人则重排' },
  '0300-8005': { phase: 'during', desc: '挤出机前盖（工具头罩）脱落', action: '装回前盖后继续' },
  '0300-8002': { phase: 'during', desc: '首层检测发现首层缺陷', action: '查实物决定续打或停，默认重排' },
  '0300-8003': { phase: 'during', desc: 'AI 检测到拉丝缺陷（spaghetti）', action: '看摄像头确认；真失败停+重排' },
  '0C00-8042': { phase: 'during', desc: 'AI 打印监控检测到缺陷（警告，不自动停）', action: '看摄像头确认，可下调 AI 灵敏度' },
  '0C00-8005': { phase: 'during', desc: '废料斗堵料堆积，有撞件风险', action: '停机清废料斗' },
  '0300-800D': { phase: 'during', desc: '模型跌落/挤出异常检测', action: '摄像头确认；跌件即停+重排' },
  '0300-8014': { phase: 'during', desc: '喷嘴被料粘住或热板没装好', action: '清喷嘴/重放热板后继续' },
  '0300-8017': { phase: 'during', desc: '热床有异物', action: '清理后继续' },
  '0300-8000': { phase: 'unknown', desc: '未知原因暂停', action: '看屏点继续；持续挂起转人工' },
  '0300-8001': { phase: 'human', desc: '用户手动暂停了打印', action: '找操作人确认；超时无人理则重排' },
  '0300-400D': { phase: 'during', desc: '断电续打恢复失败', action: '人工决定清残料重打或续打' },
  // —— AMS/料道类（打印中换料/回抽）——
  '0300-4008': { phase: 'during', desc: 'AMS 换料失败', action: '人工查 AMS 料道后继续/重排' },
  '07FF-8011': { phase: 'during', desc: 'AMS 断料（弹重试形态）', action: '补料后点重试' },
  '07FF-8010': { phase: 'during', desc: 'AMS 辅助电机过载/料盘卡死（缠料）', action: '理料盘查卡料后重试' },
  '07FF-8004': { phase: 'during', desc: '料回抽失败（卡在 AMS 或工具头）', action: '查卡料点重试' },
  '07FF-8015': { phase: 'during', desc: '回抽失败：料可能断在挤出机里', action: '人工拆检挤出机断料' },
  '07FF-8007': { phase: 'during', desc: '挤出失败：挤出机堵或料卡', action: '通挤出机后重试' },
  '07FF-8003': { phase: 'during', desc: '从挤出机退料失败（堵/断料）', action: '查堵点/断料后重试' },
  '07FF-8005': { phase: 'during', desc: 'AMS 送料失败（料头没剪平/料盘卡）', action: '剪平料头重插、点重试' },
  '07FF-8006': { phase: 'during', desc: '送料到工具头失败', action: '查 PTFE 管/料盘' },
  '07FF-8016': { phase: 'during', desc: '挤出机出料不正常', action: '查喷嘴；缺陷可接受可续打' },
  '07FF-8001': { phase: 'during', desc: 'AMS 剪料失败/切刀卡住', action: '拉出切刀把手后重试' },
};

// ---------- v183 拓竹 HMS 全码表（16 位四段「模块-部件-级别-ID」全码，官方 wiki 核实） ----------
// 实锤背景（2026-12-15 X1C 现场）：报文 hms 条目 {attr, code} 双字段，attr=高 32 位
// （模块+部件）、code=低 32 位（级别+ID），拼起来就是 16 位全码——
// {attr:201326848, code:65540} → 0x0C000100 + 0x00010004 → 0C00-0100-0001-0004
// （官方=Micro LiDAR 镜头脏）。但部分固件/机型只给 code 低 32 位（131073=0x00020001
// 只有级别+ID），两种形态都要兼容——全码路径仅当 attr 真含模块号（高 16 位≠0）才走。
// ⚠ 旧 HMS_HEX 表里的 '0002-000X' 半截键是「级别-ID」尾巴，不是全码——查不到真正
// 语义，只作降级文案（见 DEC_0200_FALLBACK_WHITELIST 注释）。
const FULL_HMS = {
  // X1C 现场实案（2026-12-15）：Micro LiDAR/工具头镜头脏——油烟/有机蒸气附着影响 AI 检测精度
  '0C00-0100-0001-0004': { phase: 'during', desc: 'Micro LiDAR/工具头镜头脏（油烟/有机蒸气附着，影响 AI 检测精度）', action: '断电后用无水酒精棉签轻擦工具头镜头左侧 LiDAR 透镜；清洁校准板贴纸；持续报则联系售后' },
  // AMS 1 槽 1-4 耗材用尽（官方 wiki：0700-2X00-0002-0001 族，X=槽号）
  '0700-2000-0002-0001': { phase: 'during', desc: 'AMS 1 槽 1 耗材用尽', action: '给该槽换料后点恢复' },
  '0700-2100-0002-0001': { phase: 'during', desc: 'AMS 1 槽 2 耗材用尽', action: '给该槽换料后点恢复' },
  '0700-2200-0002-0001': { phase: 'during', desc: 'AMS 1 槽 3 耗材用尽', action: '给该槽换料后点恢复' },
  '0700-2300-0002-0001': { phase: 'during', desc: 'AMS 1 槽 4 耗材用尽', action: '给该槽换料后点恢复' },
  // 外挂料盘耗材用尽/未检测到（官方原文；左/右挤出机通用，等效码族三条都收）
  '07FE-2000-0002-0001': { phase: 'during', desc: '外挂料盘耗材用尽/未检测到（左/右挤出机）', action: '检查外挂盘是否装料、料传感器摆臂是否卡滞；装料后点恢复' },
  '07FE-2000-0002-0002': { phase: 'during', desc: '外挂料盘耗材用尽/未检测到（左/右挤出机）', action: '检查外挂盘是否装料、料传感器摆臂是否卡滞；装料后点恢复' },
  '07FF-2000-0002-0002': { phase: 'during', desc: '外挂料盘耗材用尽/未检测到（左/右挤出机）', action: '检查外挂盘是否装料、料传感器摆臂是否卡滞；装料后点恢复' },
  // 挤出电机过载（官方原文「可能堵头或者有耗材卡在工具头内」——含热端卡扣未到位/翘边
  // 剐蹭/耗材变形/PVA 未烘干/热端温度偏低/挤出机堵塞，非耗材耗尽）
  '0300-0900-0002-0001': { phase: 'during', desc: '挤出电机过载（堵头或耗材卡在工具头——炒面/翘边剐蹭/卡料均触发，非耗材耗尽）', action: '检查挤出机与工具头是否卡料、热端温度是否正确；清理后恢复；炒面件建议取消重打' },
  // 热床定位异常（板面有凸起/喷嘴脏）
  '0300-0D00-0002-0001': { phase: 'before', desc: '热床定位异常（板面有凸起/喷嘴脏）', action: '检查打印板是否放平/清洁喷嘴后重发' },
};

/** v183：HMS 全码字符串——attr(高 32 位：模块+部件) + code(低 32 位：级别+ID) 拼
 *  16 位四段 '模块-部件-级别-ID'（如 0C00-0100-0001-0004），供文案展示全码。
 *  attr 高 16 位（模块号）为 0 时说明报文不含模块号（半截形态）→ 返回 null 不误拼。 */
function hmsFullCode(attr, code) {
  const a = Number(attr) >>> 0;
  const c = Number(code) >>> 0;
  if (((a >>> 16) & 0xffff) === 0) return null;
  const seg = [
    (a >>> 16) & 0xffff, a & 0xffff, // attr：模块 + 部件
    (c >>> 16) & 0xffff, c & 0xffff, // code：级别 + ID
  ].map((v) => v.toString(16).padStart(4, '0').toUpperCase());
  return seg.join('-');
}

/** v183：HMS 全码查询——attr/code 各 32 位拼出四段全码查 FULL_HMS 表。
 *  仅当 attr 高 16 位（模块号）非 0（报文真含模块号）才走全码路径；
 *  attr 为 0 或只有低 16 位（半截形态）时返回 null，回退旧逻辑。 */
function describeHmsFull(attr, code) {
  const full = hmsFullCode(attr, code);
  if (!full) return null;
  return FULL_HMS[full] || null;
}

// ---------- 闪铸 Flashforge（Creator 5 HTTP/IFS 通道，社区固件文档） ----------
const FLASHFORGE_CODES = {
  '1': { phase: 'before', desc: '序列号/检查码不对（机器可能重新生成过检查码）', action: '找管理员重取 SN/检查码' },
  '2': { phase: 'before', desc: '机器正忙（打印中又传任务）', action: '等 ready 再发（分发层已有熔断）' },
  '3': { phase: 'before', desc: '要打的文件不在机器上', action: '重新上传后再发' },
  '-1': { phase: 'before', desc: '请求参数错误', action: '修请求本身，不重试' },
  '-2': { phase: 'before', desc: '机器没开「仅局域网模式」，API 拒答', action: '机器上开 LAN-only 后再派单' },
  E0100: { phase: 'during', desc: '料站第 1 通道进料超时（缺料/卡料）', action: '换料/理料后重试' },
  E0101: { phase: 'during', desc: '料站第 2 通道进料超时（缺料/卡料）', action: '换料/理料后重试' },
  E0104: { phase: 'during', desc: '料站通道退料超时（换料中断）', action: '理料后重试' },
  E0108: { phase: 'during', desc: '送料到挤出机失败（料传感器超时）', action: '查进料路径后重试' },
  E0109: { phase: 'during', desc: '计米器堵转（缠料/卡料）', action: '必须人工理料，重排任务' },
  // E0163 = 断料暂停（2026-12-01 实锤：C5P /detail 原始报文 status:pause + errorCode E0163，
  // 曼波现场确认「耗材断料机器报错」）——本码表唯一实锤的新增条目
  E0163: { phase: 'during', desc: '耗材用尽/断料暂停', action: '人工续料后在机器屏幕点恢复即可继续打' },
  // ⚠ 其余 E01xx/E02xx 具体码待真机核对（未实锤不编造语义）——走 describeFlashforge 段级 fallback
};

/** 闪铸 errorCode 查询：报文 E0163 字母数字串 → 码表；未知码返 null（不编造） */
function describeFlashforge(code) {
  const s = String(code || '').trim().toUpperCase();
  if (!s) return null;
  if (FLASHFORGE_CODES[s]) return FLASHFORGE_CODES[s];
  // 段级 fallback：E01xx=进料/挤出（断料族）｜E02xx=运动/温度
  if (/^E01/i.test(s)) return { phase: 'during', desc: `进料/挤出系统异常（${s}——断料/卡料/堵料族）`, action: '人工续料/理料后在机器屏幕点恢复' };
  if (/^E02/i.test(s)) return { phase: 'during', desc: `运动/温度系统异常（${s}）`, action: '看机器屏幕提示处理后点恢复' };
  // v175（A5P R20261209-009 双次 E0014 实案）：E00xx 段无语义入库（两次均在起打 2 分钟
  // 内触发，疑似进料预备/首层检测族——未实锤不编造），给通用 fallback 而非 null：
  // reason 至少带「闪铸码 E0014（机器上报的未分类错误）」而不是光秃秃一个码
  if (/^E0/i.test(s)) return { phase: 'during', desc: `机器上报错误 ${s}（未分类段——语义待真机核对）`, action: '看机器屏幕提示处理；连续出现请记录码值反馈管理员' };
  return null;
}

/** 拓竹 HMS 查询：attr/code 为机端报文十进制原值 → 「段-码」hex 键 */
function describeHms(attr, code) {
  const attrHex = (Number(attr) || 0).toString(16).padStart(4, '0').slice(-4).toUpperCase();
  const codeHex = (Number(code) || 0).toString(16).padStart(4, '0').slice(-4).toUpperCase();
  return HMS_HEX[`${attrHex}-${codeHex}`] || null;
}

/** v155i：报文里 HMS 单字段十进制（如 131073）→ 按高/低 16 位拆键查询。
 *  131073 = 0x00020001 → describeHms(0x0002, 0x0001)；同时兼容 wiki 展示形态。
 *  v178 P1（审查工位D P1-1）：0200 段强拼 fallback 原对任意未收录码生效——会把
 *  03xx/07xx 段的未收录码误归 AMS 段，phase 判定（before/during 重排决策）跟着错。
 *  收紧为白名单：仅已现场核对的断料族三值（曼波 2026-11-29 实锤 131073/74/78）。
 *  v183：白名单命中走 '0002-000X' 降级文案（半截码无法区分断料 vs 炒面卡料——
 *  同尾巴全码可能完全不同语义，HMS_HEX 表里三条 '0002-000X' 已同步降级）。 */
const DEC_0200_FALLBACK_WHITELIST = new Set([131073, 131074, 131078]);
function describeHmsDecimal(v) {
  const n = Number(v) || 0;
  if (n <= 0) return null;
  return describeHms((n >>> 16) & 0xffff, n & 0xffff)
    || (DEC_0200_FALLBACK_WHITELIST.has(n) ? describeHms(0x0200, n & 0xffff) : null)
    || null;
}

/** 十进制位图查询：具体码 → 段级 fallback（0x03 人因段等） */
function describe(code) {
  const key = Number(code);
  if (Number.isFinite(key) && DEC_CODES[key]) return DEC_CODES[key];
  if (Number.isFinite(key) && key > 0) {
    for (const seg of SEG_FALLBACK) {
      if (seg.test(key)) return { phase: seg.phase, desc: `${seg.desc}（码 ${key}，段级通用描述）`, action: '按阶段处理，具体看屏' };
    }
  }
  const s = String(code || '').trim();
  if (s && FLASHFORGE_CODES[s]) return FLASHFORGE_CODES[s];
  return null;
}

/** 群通知文案：裸码 → 「码（人话描述｜阶段）」；未收录码原样返回 */
function describeText(code) {
  const d = describe(code);
  if (!d) return String(code || '');
  return `${code}（${d.desc}｜${d.phase === 'before' ? '打印前' : d.phase === 'during' ? '打印途中' : d.phase === 'human' ? '人因' : '待核对'}）`;
}

module.exports = { describe, describeText, describeHms, describeHmsDecimal, describeHmsFull, hmsFullCode, describeFlashforge, DEC_CODES, HMS_HEX, FULL_HMS, SEG_FALLBACK, FLASHFORGE_CODES };
