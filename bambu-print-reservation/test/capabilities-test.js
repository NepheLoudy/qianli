// 命令×品牌×状态支持矩阵单测（v167 第三轮体检 B 线迁移①②，2026-12-05）：
// capabilities.SUPPORT/STATE_SETS/supports 是品牌谓词单一事实源——manager 守卫
// （_bambuClient/_flashforgeClient）与 requireIdleForMachine 的判定必须与矩阵结论一致。
// 用法：node test/capabilities-test.js
const os = require('os');
const path = require('path');
// 环境隔离（照抄 receipt-gate-test 头部纪律）：落盘文件全部指到 tmp，阻断真机连接
process.env.RESERVATIONS_STORE_FILE = path.join(os.tmpdir(), `bambu-test-cap-res-${process.pid}.json`);
process.env.RESERVATIONS_UPLOAD_DIR = path.join(os.tmpdir(), `bambu-test-cap-up-${process.pid}`);
process.env.DISPATCH_STATE_FILE = path.join(os.tmpdir(), `bambu-test-cap-ds-${process.pid}.json`);
process.env.QUIET_BACKLOG_FILE = path.join(os.tmpdir(), `bambu-test-cap-qb-${process.pid}.json`);
process.env.QUIET_HOURS_DISABLED = '1';
process.env.BOT_WEBHOOK_URL = '';
process.env.AUTH_STORE_FILE = path.join(os.tmpdir(), `bambu-test-cap-auth-${process.pid}.json`);
process.env.PROCESS_RULES_FILE = path.join(os.tmpdir(), `bambu-test-cap-rules-${process.pid}.json`);
process.env.RULE_SUGGESTIONS_FILE = path.join(os.tmpdir(), `bambu-test-cap-sug-${process.pid}.json`);
process.env.TRAINING_SAMPLES_FILE = path.join(os.tmpdir(), `bambu-test-cap-train-${process.pid}.json`);
process.env.TRAINING_FILES_DIR = path.join(os.tmpdir(), `bambu-test-cap-trainfiles-${process.pid}`);
// 阻断真机连接（manager require 即连生产——2026-10-16 二踩教训）
process.env.PRINTER_HOSTS = '';
process.env.PRINTER_ACCESS_CODES = '';
process.env.PRINTER_SERIALS = '';
process.env.PRINTER_NAMES = '';
process.env.PRINTER_MODELS = '';

const assert = require('assert');
const { SUPPORT, STATE_SETS, supports } = require('../src/printer/capabilities');
const manager = require('../src/printer/manager');

let pass = 0;
let fail = 0;
const checks = [];
function check(name, fn) { checks.push([name, fn]); }

// ---------- ① SUPPORT 表完整性：每个受控命令都有行 ----------
const CONTROLLED_CMDS = [
  'pause', 'resume', 'stop', 'clear-error', 'light', 'speed', 'fan', 'temp',
  'gcode', 'home', 'move', 'calibrate', 'unload', 'ams-switch', 'position',
];
check('SUPPORT 表完整性：15 个受控命令都有行且 brands 非空', () => {
  for (const cmd of CONTROLLED_CMDS) {
    assert.ok(SUPPORT[cmd], `SUPPORT 缺行：${cmd}`);
    assert.ok(Array.isArray(SUPPORT[cmd].brands) && SUPPORT[cmd].brands.length > 0, `SUPPORT.${cmd}.brands 必须非空数组`);
    for (const b of SUPPORT[cmd].brands) {
      assert.ok(['bambu', 'flashforge'].includes(b), `SUPPORT.${cmd}.brands 含未知品牌：${b}`);
    }
  }
  assert.strictEqual(Object.keys(SUPPORT).length, CONTROLLED_CMDS.length,
    'SUPPORT 行数必须恰为受控命令数（多行=新增命令未入本测试管辖）');
});
check('STATE_SETS 集合内容钉死（与原 canJogMachine/闪铸打印态守卫一致）', () => {
  assert.deepStrictEqual(STATE_SETS.idleOnly, ['IDLE', 'FINISH', 'FAILED']);
  assert.deepStrictEqual(STATE_SETS.printOnly, ['PRINTING', 'PAUSE']);
});

// ---------- ② supports 真值表抽查 ----------
check('真值表抽查：拓竹调 position 拒 / 闪铸调 gcode 拒（品牌不支持）', () => {
  assert.strictEqual(supports('bambu', 'position').ok, false, '拓竹链路无 8899 坐标通道，必须拒');
  assert.ok(supports('bambu', 'position').reason.includes('不支持'), '品牌拒绝必须是人话文案');
  assert.strictEqual(supports('flashforge', 'gcode').ok, false, 'gcode 直控仅拓竹链路，必须拒');
  assert.strictEqual(supports('flashforge', 'home').ok, false, 'home 仅拓竹，必须拒');
});
check('真值表抽查：闪铸 speed 空闲拒 / 打印中放（printOnly 闸）', () => {
  const denied = supports('flashforge', 'speed', 'IDLE');
  assert.strictEqual(denied.ok, false, '闪铸空闲态 speed 必须拒');
  assert.ok(denied.reason.includes('仅打印中可调'), '拒绝文案必须含「仅打印中可调」');
  assert.ok(denied.reason.includes('机端空闲态会受理但忽略，实测 2026-12-05 A5P/C5P'),
    '必须保留真机实测事实（机端受理但忽略）');
  assert.strictEqual(supports('flashforge', 'speed', 'PRINTING').ok, true, '闪铸打印中 speed 放行');
  assert.strictEqual(supports('flashforge', 'speed', 'PAUSE').ok, true, '闪铸暂停中 speed 放行（暂停中调温合理）');
  assert.strictEqual(supports('flashforge', 'fan', 'IDLE').ok, false, '闪铸空闲态 fan 必须拒');
  assert.strictEqual(supports('flashforge', 'temp', 'FINISH').ok, false, '闪铸完成态 temp 必须拒');
});
check('真值表抽查：拓竹 speed 任意态放行 / home 非空闲拒（idleOnly 闸）', () => {
  for (const gs of ['IDLE', 'PRINTING', 'PAUSE', 'FINISH', 'FAILED', '']) {
    assert.strictEqual(supports('bambu', 'speed', gs).ok, true, `拓竹 speed gcodeState=${gs || '(空)'} 应放行`);
  }
  for (const gs of ['PRINTING', 'PAUSE', 'PREPARE', 'SLICING', '']) {
    assert.strictEqual(supports('bambu', 'home', gs).ok, false, `拓竹 home gcodeState=${gs || '(空)'} 应拒`);
  }
  for (const gs of ['IDLE', 'FINISH', 'FAILED']) {
    assert.strictEqual(supports('bambu', 'home', gs).ok, true, `拓竹 home gcodeState=${gs} 应放行`);
  }
  assert.strictEqual(supports('bambu', 'gcode', 'PRINTING').ok, true, 'gcode 直控无状态闸（any）');
});
check('supports：未知命令 / gcodeState 归一化（大小写与空值）', () => {
  assert.strictEqual(supports('bambu', 'nope').ok, false, '未登记命令必须拒');
  assert.strictEqual(supports('flashforge', 'speed', 'printing').ok, true, '小写 gcodeState 应归一放行');
  assert.strictEqual(supports('flashforge', 'speed', '').ok, false, '空 gcodeState 视为未知态，printOnly 拒');
  assert.strictEqual(supports('bambu', 'pause', undefined).ok, true, 'any 命令不受 gcodeState 缺省影响');
});

// ---------- ③ 矩阵一致性：manager 守卫实际行为 vs supports() 结论（桩 printerStates 跑真方法） ----------
// 桩基座：两台已连接打印机（拓竹/闪铸各一），客户端方法记调用——守卫放行与否看
// 是否抛错，方法是否真被调用留在 fail 计数里交叉验证（守卫拒了不该打到客户端）。
function stubFleet() {
  const touched = [];
  const bambu = {}; const ff = {};
  for (const name of ['setSpeed', 'setFanSpeed', 'sendGcode', 'calibration', 'setNozzleTemp', 'setBedTemp',
    'amsChangeFilament', 'listSdcardFiles', 'deleteSdcardFile', 'home', 'moveAxis', 'unloadFilament']) {
    bambu[name] = () => { touched.push(`bambu.${name}`); return `bambu.${name}-ok`; };
  }
  for (const name of ['setSpeed', 'setFanSpeed', 'setTemp']) {
    ff[name] = () => { touched.push(`ff.${name}`); return `ff.${name}-ok`; };
  }
  bambu.connected = true; ff.connected = true; // 守卫的「打印机未连接」前置检查要过
  manager.clients = { 1: bambu, 2: ff };
  manager.printerStates = {
    1: { id: 1, brand: 'bambu', model: 'X1C', gcodeState: 'IDLE', status: '空闲' },
    2: { id: 2, brand: 'flashforge', model: 'AD5M Pro', gcodeState: 'PRINTING', status: '打印中' },
  };
  return touched;
}
const SETTERS = {
  speed: { bambu: (id) => manager.setSpeedOnPrinter(id, 5), flashforge: (id) => manager.setFlashforgeSpeedOnPrinter(id, 100) },
  fan: { bambu: (id) => manager.setFanSpeedOnPrinter(id, 'cooling', 50), flashforge: (id) => manager.setFlashforgeFanSpeedOnPrinter(id, 50, 'cooling') },
  temp: { bambu: (id) => manager.setNozzleTempOnPrinter(id, 200), flashforge: (id) => manager.setFlashforgeTempOnPrinter(id, 200, null) },
  gcode: { bambu: (id) => manager.sendGcodeOnPrinter(id, 'M114') },
  home: { bambu: (id) => manager.homeOnPrinter(id) },
  move: { bambu: (id) => manager.moveAxisOnPrinter(id, 'x', 10) },
  calibrate: { bambu: (id) => manager.calibrationOnPrinter(id, 'full') },
  unload: { bambu: (id) => manager.unloadFilamentOnPrinter(id) },
  'ams-switch': { bambu: (id) => manager.amsChangeFilamentOnPrinter(id, 0, 0) },
};
check('矩阵一致性：SUPPORT 每行×品牌×状态组合，manager 守卫行为与 supports() 逐条一致', () => {
  // 通道归属说明：speed/fan/temp 是双品牌键——bambu 侧调拓竹链路 setter（setFlashforgeXxx 不在
  // 拓竹侧的 SETTERS），flashforge 侧调闪铸链路 setter；单品牌命令只在登记品牌上验。
  const stateProbes = ['IDLE', 'PRINTING', 'PAUSE', 'FINISH', 'FAILED', ''];
  for (const [cmd, row] of Object.entries(SUPPORT)) {
    const setters = SETTERS[cmd];
    for (const brand of ['bambu', 'flashforge']) {
      const invoke = setters && setters[brand];
      if (!invoke) continue; // 该品牌无对应链路 setter 的命令（position 查询型/pause 等路由直连），矩阵本身仍被 ①/② 覆盖
      for (const gs of stateProbes) {
        const expected = supports(brand, cmd, gs);
        stubFleet();
        manager.printerStates[brand === 'bambu' ? 1 : 2].gcodeState = gs;
        let threw = null;
        try { invoke(brand === 'bambu' ? 1 : 2); } catch (e) { threw = e.message; }
        assert.strictEqual(threw === null, expected.ok,
          `cmd=${cmd} brand=${brand} gs=${gs || '(空)'}：supports=${expected.ok}，manager 实际${threw === null ? '放行' : `拒绝（${threw}）`}——两判定源漂移`);
      }
    }
  }
});
check('矩阵一致性（文案）：闪铸 printOnly 拒绝文案保留真机实测事实 + 拓竹链路拒绝文案不变', () => {
  stubFleet();
  manager.printerStates[2].gcodeState = 'IDLE';
  assert.throws(() => manager.setFlashforgeSpeedOnPrinter(2, 100), (e) => {
    assert.ok(e.message.includes('仅打印中可调'), '文案必须含「仅打印中可调」');
    assert.ok(e.message.includes('机端空闲态会受理但忽略，实测 2026-12-05 A5P/C5P'), '必须保留实测注记');
    assert.ok(e.message.includes('当前「'), '必须保留「当前状态」上下文');
    return true;
  });
  stubFleet();
  assert.throws(() => manager.setSpeedOnPrinter(2, 5), /仅拓竹链路/, '闪铸机调拓竹链路守卫文案不变（仅拓竹链路）');
  stubFleet();
  assert.throws(() => manager.setFlashforgeSpeedOnPrinter(1, 100), /闪铸专属指令/, '拓竹机调闪铸链路守卫文案不变（闪铸专属）');
});
check('矩阵一致性（canJogMachine / requireIdleForMachine 同源）：idleOnly 集合=动机械门控集合', () => {
  for (const gs of ['IDLE', 'FINISH', 'FAILED', 'idle', 'Finish', 'PRINTING', 'PAUSE', 'PREPARE', 'SLICING', '', undefined, 'SOME_NEW_STATE']) {
    assert.strictEqual(manager.canJogMachine(gs), STATE_SETS.idleOnly.includes(String(gs || '').toUpperCase()),
      `canJogMachine(${gs}) 必须与 STATE_SETS.idleOnly 同口径`);
  }
});
check('守卫前置语义：未连接检查仍在最前（brand/状态判定不抢跑）', () => {
  const untouched = stubFleet();
  manager.clients = { 1: { connected: false }, 2: { connected: false } };
  assert.throws(() => manager.setSpeedOnPrinter(1, 5), /打印机未连接/, '拓竹未连接必须先报「打印机未连接」');
  assert.throws(() => manager.setFlashforgeSpeedOnPrinter(2, 100), /打印机未连接/, '闪铸未连接必须先报「打印机未连接」');
  assert.strictEqual(untouched.length, 0, '未连接时不得打到任何客户端方法');
});

(async () => {
  for (const [name, fn] of checks) {
    try {
      await fn();
      pass++;
      console.log(`✓ ${name}`);
    } catch (err) {
      fail++;
      console.error(`✗ ${name} — ${err.message}`);
    }
  }
  console.log(`\n能力支持矩阵测试: ${pass} 项通过${fail ? `，${fail} 项失败` : ''}`);
  // 显式退出：require 链有常驻句柄，靠自然退出会挂住部署闸门（同 flashforge-client-test）
  process.exit(fail ? 1 : 0);
})();
