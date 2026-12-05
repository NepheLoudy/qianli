// ============================================================
// 打印机能力矩阵（2026-10-18 P0 框架批）：机型能力的**单一事实源**
//
// 此前品牌/相机/命令 topic/开打帧形态散落在 manager/client 的字符串正则里，
// 机型能力靠口头约定（P1S 的 PASV / FTPS 根路径 / 无 AMS 的 use_ams 都是踩坑
// 后才补的散点）。本注册表把「机型 → 能力面」集中声明：
//   brand         bambu | flashforge
//   generation    new(H2/X1 世代) | old(P1/A1 世代) | ff(闪铸)
//   camera        rtsp | mjpeg | null
//   commandTopic  request(新世代命令走 device/{SN}/request) | report(P1/A1 老固件) | http(闪铸 /control)
// 判定保持原正则的语义（未知机型回落 bambu/old/report，与历史行为一致）；
// 改能力面 = 改这张表 + 补对应单测，禁止再往业务代码里写新正则。
// ============================================================

const CAPABILITY_VERSION = 'v1';

const REGISTRY = [
  { match: /H2/i, brand: 'bambu', generation: 'new', camera: 'rtsp', commandTopic: 'request' },
  { match: /X1/i, brand: 'bambu', generation: 'new', camera: 'rtsp', commandTopic: 'request' },
  { match: /P1|A1/i, brand: 'bambu', generation: 'old', camera: 'mjpeg', commandTopic: 'report' },
  // v163 轮2（B 线 P1）：补短昵称 A5P/C5P/AD5X——机队登记常用缩写，原表咬不住会
  // 回落拓竹老世代默认（闪铸机被当拓竹连 MQTT 必败+无品牌错配提示）。A5P 无相机。
  { match: /CREATOR|C5P|A5P|AD5|AD5X|5M/i, brand: 'flashforge', generation: 'ff', camera: 'mjpeg', commandTopic: 'http' },
];

const DEFAULT_CAP = { brand: 'bambu', generation: 'old', camera: null, commandTopic: 'report' };

/** 机型 → 能力面（未知机型按历史默认：拓竹老世代、无相机、report topic） */
function capabilitiesFor(model) {
  const m = String(model || '').toUpperCase();
  const hit = REGISTRY.find((r) => r.match.test(m));
  const cap = hit
    ? { brand: hit.brand, generation: hit.generation, camera: hit.camera, commandTopic: hit.commandTopic }
    : { ...DEFAULT_CAP };
  return { version: CAPABILITY_VERSION, ...cap };
}

module.exports = { CAPABILITY_VERSION, capabilitiesFor, REGISTRY };

// ============================================================
// 命令×品牌×状态 支持矩阵（v167 第三轮体检 B 线迁移①②，2026-12-05）
//
// 此前「某品牌能不能跑某命令」散落在 manager._bambuClient/_flashforgeClient/
// queryPrinterPosition 等处的字符串比较里（全仓约 36 处/10 文件）。本表把这些
// 判定收编成单一事实源：manager 守卫只查 supports()，不再自写品牌谓词。
// 登记口径 = 迁移前各守卫的实际行为（零行为变更收编，见各条原注释）：
//   - 速度/风扇/温度：拓竹 MQTT 与闪铸 8898 /control 各有同名实现，两品牌全支持；
//     闪铸侧另有打印态硬闸（非 PRINTING/PAUSE 直接拒绝，机端空转实测见 manager 注释）
//   - gcode/home/move/calibrate/unload/ams-switch/sdcard：仅拓竹链路
//   - position：仅闪铸 8899 TCP ~M114 通道
// states 取值：
//   'any'       无状态门控
//   'printOnly' 仅打印中可调（闪铸实测：机端空闲态会受理但忽略）
//   'idleOnly'  仅空闲/完成/故障态（动机械防手滑毁件）
//   对象形态 = 分品牌差异化口径（如 speed：拓竹 any、闪铸 printOnly）
// ============================================================

const STATE_SETS = {
  printOnly: ['PRINTING', 'PAUSE'], // 闪铸速度/风扇/温度的放行集合（镜像 requireIdleForMachine）
  idleOnly: ['IDLE', 'FINISH', 'FAILED'], // 动机械合法态（canJogMachine / requireIdleForMachine）
};

// 命令×品牌×状态 支持矩阵（单一事实源）——states: 'any' | 'printOnly' | 'idleOnly' | {品牌: 上述}
const SUPPORT = {
  pause:  { brands: ['bambu', 'flashforge'], states: 'any' },
  resume: { brands: ['bambu', 'flashforge'], states: 'any' },
  stop:   { brands: ['bambu', 'flashforge'], states: 'any' },
  'clear-error': { brands: ['bambu', 'flashforge'], states: 'any' },
  light:  { brands: ['bambu', 'flashforge'], states: 'any' },
  speed:  { brands: ['bambu', 'flashforge'], states: { bambu: 'any', flashforge: 'printOnly' } },
  fan:    { brands: ['bambu', 'flashforge'], states: { bambu: 'any', flashforge: 'printOnly' } },
  temp:   { brands: ['bambu', 'flashforge'], states: { bambu: 'any', flashforge: 'printOnly' } },
  gcode:  { brands: ['bambu'], states: 'any' },
  home:   { brands: ['bambu'], states: 'idleOnly' },
  move:   { brands: ['bambu'], states: 'idleOnly' },
  calibrate: { brands: ['bambu'], states: 'idleOnly' },
  unload: { brands: ['bambu'], states: 'idleOnly' },
  'ams-switch': { brands: ['bambu'], states: 'idleOnly' },
  position: { brands: ['flashforge'] }, // 拓竹链路无对应通道（无状态门控，连接在即可查）
};

/**
 * 命令支持判定（manager 守卫的单一事实源）。
 * @param {string} brand        'bambu' | 'flashforge'
 * @param {string} cmd          SUPPORT 表的命令键
 * @param {string} [gcodeState] 打印机归一 gcodeState（'PRINTING' 等；缺省按未知态处理）
 * @returns {{ok: boolean, reason?: string}} ok=false 时 reason 为人话拒绝文案
 */
function supports(brand, cmd, gcodeState) {
  const row = SUPPORT[cmd];
  if (!row) return { ok: false, reason: `未知指令（${cmd}）` };
  if (!row.brands.includes(brand)) {
    return { ok: false, reason: '该机型品牌不支持此指令' };
  }
  let stateRule = row.states;
  if (stateRule && typeof stateRule === 'object') {
    stateRule = stateRule[brand];
  }
  if (stateRule === 'printOnly') {
    const gs = String(gcodeState || '').toUpperCase();
    if (!STATE_SETS.printOnly.includes(gs)) {
      return {
        ok: false,
        reason: '速度/风扇/温度仅打印中可调（机端空闲态会受理但忽略，实测 2026-12-05 A5P/C5P）',
      };
    }
  } else if (stateRule === 'idleOnly') {
    const gs = String(gcodeState || '').toUpperCase();
    if (!STATE_SETS.idleOnly.includes(gs)) {
      return { ok: false, reason: '该指令仅空闲/已完成/故障态可用（防打印中毁件）' };
    }
  }
  return { ok: true };
}

module.exports.STATE_SETS = STATE_SETS;
module.exports.SUPPORT = SUPPORT;
module.exports.supports = supports;
