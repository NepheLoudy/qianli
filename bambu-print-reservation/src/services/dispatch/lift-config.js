'use strict';

/**
 * v195 升板方向/幅度配置 + 巡检抬板门禁（单一真源）。
 *
 * 背景（12-21 H2D 生产实测，曼波实拍 + move 端点逐档验证）：
 * H2D 正方向（G1 Z+）抬 40/80/120/160mm 画面**几乎逐像素不变**——板面永远不入画；
 * 负方向（G1 Z−）特征逐档变化，累计 −120mm 时热床面完整入画（金色 PEI 颗粒板清晰
 * 可见）。「升板」方向不是全机型恒定 +Z：12-02 H2D 实案正方向 +80mm 曾入画（当时
 * 板位低，恰好跨过可见阈值），今天板位高正方向无效、必须负向——可见性是「窗口」，
 * 方向错了跨不过去（003 单「自动升板判定怎么又吃了」实案）。结论：方向必须按机型
 * **标定**，不靠试；标定值落本表（H2D 生产默认），其余机型保持历史正方向。
 *
 * 配置键（与既有 per-printer env 命名口径一致——VISUAL_ACCEPT_SKIP_<机名> 同款，
 * 机名大写剔非字母数字）：
 *   VISUAL_LIFT_DIR_<机名>    升板方向：-1（默认＝历史正方向 G1 Z+）| 1（负方向 G1 Z−）
 *   VISUAL_LIFT_MM_<机名>     单步位移量（默认 40；≤100——client.moveAxis 单发上限）
 *   VISUAL_LIFT_STEPS_<机名>  步数（默认 2）
 * ⚠ 取值语义（任务卡钉死，注意 dir 与 G1 符号**反向**）：dir 是「归位位移」的符号——
 * dir=-1：升板走 G1 Z+|mm|（历史行为），归位反向；dir=1：升板走 G1 Z−|mm|（H2D
 * 实证方向），归位 +|mm|。设 env 覆盖时按本语义写值，别按直觉。
 *
 * H2D 生产默认（MODEL_DEFAULTS 内置——配置缺失也生效，env 可覆盖）：dir=1（负向）、
 * 40mm/步、3 步共 120mm。依据：实测 −120mm 床面完整入画（+160mm 无效）；不取第 4
 * 步——12-02 证据显示过量位移同样出窗（窗口宽度未知，锚定实测点防过冲），不够时
 * 生产可设 VISUAL_LIFT_STEPS_H2D=4 扩覆盖，不必改代码重发。
 */

const FALLBACK = { dir: -1, mm: 40, steps: 2 }; // 历史行为：正方向 40mm×2（X1C/P1S 12-02 前实锤口径）

/** v195 机型内置标定表（生产实测值——改这里 + 补单测，不往业务代码里散正则）
 *  fixedHeight=true → 启用 v217b 定高拍摄（无条件抬满 steps 步，帧与基准同高可比）；
 *  false → 仅标定「lowBed 升板方向/步数」，仍走 lowBed 触发式升板（非定高拍摄）。 */
const MODEL_DEFAULTS = [
  // H2D：负方向升板（12-21 实测标定：−120 热床入画 / +160 画面不变）+ 定高拍摄
  { match: /H2D/i, dir: 1, mm: 40, steps: 3, fixedHeight: true },
  // X1C：v233b 12-29 实测修正——床沉出画面（取消/完件后床低位）时正方向 G1 Z+40×2 反而
  // 更看不见，改负方向 G1 Z−40 一步即把热床拉回画面（曼波「向下动没问题」语义=远离喷嘴
  // 的另一侧；X1C 与 H2D 同属床下沉式）。
  // v240（2027-01-01 X1C 取件闸挂 7.5h 实案）改**定高拍摄**：旧「lowBed 触发式」的基准是
  // 12-29 校准后的高位首拍（热床高位、板面占画面 55%），而验收帧永远是完件后床沉底的
  // 升板 −40 帧（板面 45%+反光带）——两帧不同 Z，像素差 33～35%「构图大变」+细网格把反光
  // 带当亮簇否决死循环。完件/取消后 X1C 热床都沉底=起点确定，相对升板即事实定高：
  // 固定 −40 一步（12-29/01-01 实测一步即完整入画）无条件抬、基准与验收同协议同高可比；
  // 基准由 _rebaselineIfAged 的「协议不一致→板空窗口重采」自动换到升板位。
  { match: /X1C/i, dir: 1, mm: 40, steps: 1, fixedHeight: true },
];

/** 机名归一（同 VISUAL_ACCEPT_SKIP_<机名> 口径）：大写剔非字母数字 */
function printerKey(name) {
  return String(name || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/**
 * 升板计划解析（纯函数，_snapBestView 与 _recheckWithLift 共用——两处抬升逻辑
 * 只许经本函数取配置，禁止再出现第二份步长/方向常量）。
 * @param {object} printer 机队状态对象（getPrinterState/getApiStates 条目，取 name/model）
 * @returns {{dir:number, stepMm:number, steps:number, movePerStep:number, desc:string}}
 *   movePerStep = 每步实际下发的 G1 位移（带符号）；desc = 日志用人类可读描述
 */
function resolveLiftPlan(printer = {}) {
  let base = { ...FALLBACK };
  const nameKey = printerKey(printer.name);
  const modelKey = printerKey(printer.model);
  // v195 内置标定按机型（model）或机名命中（生产机名就叫 H2D；改名后 model 兜底）
  const hit = MODEL_DEFAULTS.find((d) => d.match.test(modelKey) || d.match.test(nameKey));
  let calibrated = false;
  if (hit) { base = { dir: hit.dir, mm: hit.mm, steps: hit.steps }; calibrated = hit.fixedHeight === true; }
  // env 覆盖（机名键，生产 .env 未授权改——但覆盖通道必须留）
  const dirEnv = Number(process.env['VISUAL_LIFT_DIR_' + nameKey]);
  if (Number.isFinite(dirEnv) && dirEnv !== 0) base.dir = dirEnv > 0 ? 1 : -1;
  const mmEnv = Number(process.env['VISUAL_LIFT_MM_' + nameKey]);
  if (Number.isFinite(mmEnv) && mmEnv > 0 && mmEnv <= 100) base.mm = mmEnv; // >100 会被 moveAxis 上限拒绝
  const stepsEnv = Number(process.env['VISUAL_LIFT_STEPS_' + nameKey]);
  if (Number.isFinite(stepsEnv) && stepsEnv >= 1 && stepsEnv <= 8) base.steps = Math.trunc(stepsEnv);
  return {
    dir: base.dir,
    calibrated,
    stepMm: base.mm,
    steps: base.steps,
    // v195 符号映射（任务卡钉死）：dir=-1 → 每步 G1 Z+|mm|（历史正方向）；
    // dir=1 → 每步 G1 Z−|mm|（H2D 实证负方向）——dir 即归位位移符号，升板与其相反
    movePerStep: -base.dir * base.mm,
    desc: `${base.dir === 1 ? '负' : '正'}方向 ${base.mm}mm×${base.steps} 步（每步 G1 Z${base.dir === 1 ? '-' : '+'}${base.mm}）`,
  };
}

/**
 * v195 巡检端点「挂闸机不抬 Z」门修订（003 卡单链路）：
 * 闸语义 = 「板面待确认」——升板复查正是确认手段（不改变闸状态、拍完精确归位），
 * 故**闸机允许抬板复查**；但三类仍拒绝：
 *   ① 非拓竹系（闪铸无 Z 通道——12-03 A5P/C5P 实测 G1 被固件吞）；
 *   ② 非静止态（在打机：打印中/暂停/准备中/切片中——canJogMachine 口径只放
 *      IDLE/FINISH/FAILED，抬 Z = 撞板风险，绝不放宽）；
 *   ③ manual- 运维闸（人工压闸 = 运维意图优先，自动抬板不得掺和）。
 * @param {object} p { brand, jogOk, gate }——gate 为该机当前取件闸键（null=无闸）
 */
function canLiftForInspect({ brand, jogOk, gate } = {}) {
  if (brand !== 'bambu') return false; // ① 非拓竹系无 Z 通道
  if (!jogOk) return false; // ② 在打机不可抬（撞板风险——含 READY_FOR_PRINTING 等非静止态）
  if (String(gate || '').startsWith('manual-')) return false; // ③ 人工闸：运维意图优先
  return true; // 无闸 / 单据闸 / external 闸 / recover- 闸：板面待确认语义，允许抬板复查
}

module.exports = { resolveLiftPlan, canLiftForInspect, printerKey };
