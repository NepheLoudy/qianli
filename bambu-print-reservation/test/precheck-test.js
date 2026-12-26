// 提交初审单测（2026-10-28 曼波令「程序初审」）：3mf 内嵌机型/耗材/占用三维预检
const assert = require('assert');
// 阻断真机连接（2026-10-16 二踩教训：依赖链 require manager 即 init 连生产）
const process_env_guard = { hosts: '', codes: '', serials: '', names: '', models: '' };
process.env.PRINTER_HOSTS = process_env_guard.hosts;
process.env.PRINTER_ACCESS_CODES = process_env_guard.codes;
process.env.PRINTER_SERIALS = process_env_guard.serials;
process.env.PRINTER_NAMES = process_env_guard.names;
process.env.PRINTER_MODELS = process_env_guard.models;
const { precheckSlicedSubmission } = require('../src/services/reservation');

let pass = 0;
let fail = 0;
const checks = [];
function check(name, fn) { checks.push([name, fn]); }

async function main() {
  const printers = [
    { id: '1', name: 'A1mini', model: 'A1 mini', autoDispatch: true },
    { id: '2', name: 'X1C', model: 'X1C', autoDispatch: true },
  ];
  const a1Online = { id: '1', stateStale: false, ams: [{ slot: '外部料架', type: 'PLA', amsId: 254, trayId: 0 }] };

  checks.push(['机队无同品牌机：禁止提交（跨品牌铁律，v64 前为「无同型号」口径）', async () => {
    const ff = { id: '5', name: 'A5P', model: 'Flashforge Adventurer 5M Pro', autoDispatch: true };
    const v = precheckSlicedSubmission({ machineModel: 'Bambu Lab P1S', filaments: [{ type: 'PLA' }], printers: [ff], apiStates: [] });
    assert.strictEqual(v.blocked, true);
    assert.ok(/同品牌登记机/.test(v.errors[0]));
    assert.ok(/现有机型/.test(v.errors[0]), '报错带机队现有机型清单');
  }]);

  checks.push(['X1 Carbon 全称↔X1C 缩写：放行（2026-10-29 误拦案回归）', async () => {
    const x1c = { id: '2', name: 'X1C', model: 'X1C', autoDispatch: true };
    const x1cStates = [{ id: '2', stateStale: false, ams: [{ slot: 'AMS 0', type: 'PLA' }] }];
    const v1 = precheckSlicedSubmission({ machineModel: 'X1 Carbon', filaments: [{ type: 'PLA' }], printers: [x1c], apiStates: x1cStates });
    assert.strictEqual(v1.blocked, false, 'X1 Carbon 应归一匹配 X1C');
    const v2 = precheckSlicedSubmission({ machineModel: 'Bambu Lab X1 Carbon 0.4 nozzle', filaments: [{ type: 'PLA' }], printers: [x1c], apiStates: x1cStates });
    assert.strictEqual(v2.blocked, false, '带喷嘴尾缀的长串同样放行');
    const v3 = precheckSlicedSubmission({ machineModel: 'X1 Carbon', filaments: [{ type: 'PLA' }], printers: [printers[0]], apiStates: [a1Online] });
    assert.strictEqual(v3.blocked, false, 'v64 品牌族放行：Bambu 件在 Bambu 队不再硬拦');
    assert.ok(v3.warnings.some((w) => /不在机队/.test(w)), '应带机型不在队的兼容警告');
  }]);

  checks.push(['v64 P2S 实案：队内无 P2S 但有拓竹机 → 放行+警告（Poop-Bucket 实案回归）', async () => {
    const h2d = { id: '9', name: 'H2D', model: 'H2D', autoDispatch: true };
    const v = precheckSlicedSubmission({ machineModel: 'Bambu Lab P2S', filaments: [{ type: 'PLA' }], printers: [h2d, printers[0]], apiStates: [] });
    assert.strictEqual(v.blocked, false, 'P2S 切的件应放行到拓竹机');
    assert.ok(v.warnings.some((w) => /P2S/.test(w) && /兼容/.test(w)), '应提示按同品牌兼容处理');
  }]);

  checks.push(['v64 跨品牌仍拦：P2S 切片对纯闪铸队 → 硬拦', async () => {
    const ff = { id: '3', name: 'A5P', model: 'Flashforge Adventurer 5M Pro', autoDispatch: true };
    const v = precheckSlicedSubmission({ machineModel: 'Bambu Lab P2S', filaments: [{ type: 'PLA' }], printers: [ff], apiStates: [] });
    assert.strictEqual(v.blocked, true, '品牌不符铁律不变');
  }]);

  checks.push(['同型号有机但无对应耗材：禁止提交', async () => {
    const v = precheckSlicedSubmission({
      machineModel: 'Bambu Lab A1 mini', filaments: [{ type: 'PETG' }],
      printers: [printers[0]], apiStates: [a1Online],
    });
    assert.strictEqual(v.blocked, true);
    assert.ok(/没有本件所需耗材/.test(v.errors[0]));
  }]);

  checks.push(['耗材齐全：放行', async () => {
    const v = precheckSlicedSubmission({
      machineModel: 'Bambu Lab A1 mini', filaments: [{ type: 'PLA' }],
      printers: [printers[0]], apiStates: [a1Online],
    });
    assert.strictEqual(v.blocked, false);
    assert.strictEqual(v.errors.length, 0);
  }]);

  // v161（P1S 打废实案 2026-12-04）：CF 与基材互斥——初审本地 materialMatch 同步 cfOf 闸
  // 旧断言「PLA-CF 对 PLA 料位 family 放行」随事故语义反转：这正是放 PETG 件进 CF 槽的同款缺口
  checks.push(['v161 CF 互斥：PLA-CF 用料对普通 PLA 料位必须拦（事故根因场景反转）', async () => {
    const v = precheckSlicedSubmission({
      machineModel: 'A1 mini', filaments: [{ type: 'PLA-CF' }],
      printers: [printers[0]], apiStates: [a1Online],
    });
    assert.strictEqual(v.blocked, true, 'CF 需求对普通 PLA 槽必须拦（cfOf 边界）');
    assert.ok(/没有本件所需耗材/.test(v.errors[0]));
  }]);

  checks.push(['v161 CF 互斥：PETG 用料对 PETG-CF 料位必须拦并点明互斥语义', async () => {
    const v = precheckSlicedSubmission({
      machineModel: 'A1 mini', filaments: [{ type: 'PETG' }],
      printers: [printers[0]],
      apiStates: [{ id: '1', stateStale: false, ams: [{ slot: 'AMS 0·槽1', type: 'PETG-CF', amsId: 0, trayId: 1 }] }],
    });
    assert.strictEqual(v.blocked, true, 'CF 槽喂普通 PETG 件必须拦（P1S 实案）');
    assert.ok(/没有本件所需耗材/.test(v.errors[0]));
    assert.ok(/CF/.test(v.errors[0]), '应点明 CF 互斥语义');
  }]);

  checks.push(['v161 CF 同 CF：PETG-CF 用料对 PETG-CF 料位放行', async () => {
    const v = precheckSlicedSubmission({
      machineModel: 'A1 mini', filaments: [{ type: 'PETG-CF' }],
      printers: [printers[0]],
      apiStates: [{ id: '1', stateStale: false, ams: [{ slot: 'AMS 0·槽1', type: 'PETG-CF', amsId: 0, trayId: 1 }] }],
    });
    assert.strictEqual(v.blocked, false, 'CF 对 CF 同料型放行');
  }]);

  // v185c（R20261219-001 实案）：初审料池与分发层同源（pure.candidateTrays）——单喷嘴机
  // 外挂占着料道时 AMS 槽对初审同样不可见（v182 分型互斥），不再「初审放行→分发层拒收」
  // v222c：归哪一态由**机器装载态**决定（extLoaded=tray_now 落外挂位）——外挂料在挤出机才是
  // 外挂态；无装载（两路都不在挤出机）= AMS 态，只看 AMS（曼波：等效于接入的是 AMS）
  const x1cMixed = {
    id: '2', name: 'X1C', stateStale: false, nozzles: [{ id: 0, diameter: 0.4 }],
    ams: [
      { slot: 'AMS 1', type: 'PETG', amsId: 0, trayId: 1 },
      { slot: '外挂料盘·右', type: 'PETG-CF', external: true, amsId: 255, trayId: 0 },
    ],
  };
  const x1cExtLoaded = {
    ...x1cMixed,
    ams: [x1cMixed.ams[0], { ...x1cMixed.ams[1], extLoaded: true }],
  };
  checks.push(['v185c 单喷嘴外挂态（外挂料在挤出机）：PETG-CF 用料对外挂 PETG-CF 放行（R20261219-001）', async () => {
    const v = precheckSlicedSubmission({ machineModel: 'Bambu Lab X1 Carbon', filaments: [{ type: 'PETG-CF' }], printers: [printers[1]], apiStates: [x1cExtLoaded] });
    assert.strictEqual(v.blocked, false, '外挂态：外挂 PETG-CF 应覆盖 PETG-CF 需求');
    assert.strictEqual(v.errors.length, 0);
  }]);
  checks.push(['v222c 单喷嘴外挂态（外挂料在挤出机）：AMS 里的 PETG 对初审不可见——PETG 用料必须拦（与分发层同口径）', async () => {
    const v = precheckSlicedSubmission({ machineModel: 'Bambu Lab X1 Carbon', filaments: [{ type: 'PETG' }], printers: [printers[1]], apiStates: [x1cExtLoaded] });
    assert.strictEqual(v.blocked, true, '外挂料占着单料道——初审应拦，而不是放行后到分发层才拒收');
    assert.ok(/没有本件所需耗材/.test(v.errors[0]));
    assert.ok(/CF/.test(v.errors[0]), '应点明 CF 互斥语义');
  }]);
  checks.push(['v222c AMS 态（外挂登记在场但两路都不在挤出机）：PETG 用料走 AMS——初审放行（R20261225-005 实况）', async () => {
    const v = precheckSlicedSubmission({ machineModel: 'Bambu Lab X1 Carbon', filaments: [{ type: 'PETG' }], printers: [printers[1]], apiStates: [x1cMixed] });
    assert.strictEqual(v.blocked, false, `AMS 态：AMS PETG 应覆盖 PETG 需求（被拦：${(v.errors || []).join('；')}）`);
  }]);
  checks.push(['v222c AMS 态下外挂登记条目不进池：PETG-CF 用料初审即拦（不再白跑没接的外挂，R20261225-006 实况）', async () => {
    const v = precheckSlicedSubmission({ machineModel: 'Bambu Lab X1 Carbon', filaments: [{ type: 'PETG-CF' }], printers: [printers[1]], apiStates: [x1cMixed] });
    assert.strictEqual(v.blocked, true, 'AMS 态无 CF 槽——初审应拦');
    assert.ok(/CF/.test(v.errors[0]), '应点明 CF 互斥语义');
  }]);

  checks.push(['状态失联：耗材初审降级为警告不误杀', async () => {
    const v = precheckSlicedSubmission({
      machineModel: 'A1 mini', filaments: [{ type: 'PETG' }],
      printers: [printers[0]], apiStates: [{ id: '1', stateStale: true, ams: [] }],
    });
    assert.strictEqual(v.blocked, false);
    assert.ok(v.warnings.some((w) => /失联/.test(w)));
  }]);

  checks.push(['目标机占用：放行并告知排队', async () => {
    const v = precheckSlicedSubmission({
      machineModel: 'A1 mini', filaments: [{ type: 'PLA' }],
      printers: [printers[0]], apiStates: [a1Online],
      queueInfo: { printing: ['A1mini'], holdPrinterIds: [], queueLength: 2 },
    });
    assert.strictEqual(v.blocked, false);
    assert.ok(v.warnings.some((w) => /进入队列/.test(w)));
    assert.ok(v.warnings.some((w) => /2 单/.test(w)));
  }]);

  checks.push(['持闸也算占用', async () => {
    const v = precheckSlicedSubmission({
      machineModel: 'A1 mini', filaments: [{ type: 'PLA' }],
      printers: [printers[0]], apiStates: [a1Online],
      queueInfo: { printing: [], holdPrinterIds: ['1'], queueLength: 0 },
    });
    assert.ok(v.warnings.some((w) => /占用中/.test(w)));
  }]);

  checks.push(['无内嵌机型：初审跳过不误杀', async () => {
    const v = precheckSlicedSubmission({ machineModel: null, filaments: [], printers, apiStates: [] });
    assert.strictEqual(v.blocked, false);
  }]);

  checks.push(['v170p 板型提示：切片板型随单透出建议级警告（0500-8051 错配实案联动）', async () => {
    const v = precheckSlicedSubmission({
      machineModel: 'A1 mini', filaments: [{ type: 'PLA' }], bedType: 'Engineering Plate',
      printers: [printers[0]], apiStates: [a1Online],
    });
    assert.strictEqual(v.blocked, false, '板型提示是建议级不拦提交');
    const hit = v.warnings.find((w) => /Engineering Plate/.test(w) && /打印板/.test(w));
    assert.ok(hit, '应透出板型提示: ' + JSON.stringify(v.warnings));
    assert.ok(/0x05008051|R20261207/.test(hit), '提示应带实案锚引用: ' + hit);
  }]);

  checks.push(['v170p 无板型字段：不透出板型警告（老文件零打扰）', async () => {
    const v = precheckSlicedSubmission({
      machineModel: 'A1 mini', filaments: [{ type: 'PLA' }], bedType: null,
      printers: [printers[0]], apiStates: [a1Online],
    });
    assert.ok(!v.warnings.some((w) => /打印板类型/.test(w)), '无板型不应出现板型警告');
  }]);

  for (const [name, fn] of checks) {
    try { await fn(); console.log(`✓ ${name}`); pass++; }
    catch (err) { console.error(`✗ ${name}\n  ${err.message}`); fail++; }
  }
  console.log(`\n提交初审单测: ${pass} 通过 / ${fail} 失败`);
  if (fail) process.exit(1);
}
main().catch((err) => { console.error(err); process.exit(1); });
