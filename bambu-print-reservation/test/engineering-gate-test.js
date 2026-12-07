/**
 * 工程 3mf 分发闸单测（2026-11-08 v100 曼波令「为什么阻拦没有触发」实案收口）
 * 实案：R20261107-001/-002（A面.3mf 工程件）审批后分发——现场切片触发条件只认
 * stl/step 后缀，34KB 无刀轨原件直通上传 → H2D 秒 FAILED / X1C 553 重试耗尽。
 * 修复：①分发触发条件补工程 3mf（autoSlice 的 prepareModelPath 3mf 分支 v64 就绪）
 * ②直通上传前 hasSlicedGcode fail-closed（noRetry 确定性失败直接退出队列）。
 * 用法：node test/engineering-gate-test.js（PRINTER_HOSTS='' 隔离）
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

process.env.PLAZA_BITABLE_TABLE_ID = '';
process.env.PRINTER_HOSTS = '';
process.env.DISPATCH_STATE_FILE = path.join(require('os').tmpdir(), `bambu-test-state-eng-${Date.now()}.json`);

let pass = 0;
let failures = 0;
function check(name, fn) {
  try {
    fn();
    pass++;
    console.log(`✓ ${name}`);
  } catch (err) {
    failures++;
    console.error(`✗ ${name} — ${err.message}`);
  }
}

check('autoSlice.prepareModelPath 支持工程 3mf（v64 分支健在，不因本次修复退化）', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/services/autoSlice.js'), 'utf8');
  assert.ok(src.includes("require('../utils/engine3mf').parseEngineering3mf"), '工程 3mf 自解析分支必须存在');
  assert.ok(src.includes("if (/\\.3mf$/i.test(fileName || ''))"), '3mf 后缀入口必须健在');
});

check('分发触发条件补工程 3mf（modelFeatures.engineering / embeddedParams.source 双判）', () => {
  const disp = fs.readFileSync(path.join(__dirname, '../src/services/dispatcher.js'), 'utf8');
  assert.ok(disp.includes('isEngineering3mf'), '工程件判定变量必须存在');
  assert.ok(disp.includes('task.modelFeatures && task.modelFeatures.engineering === true'), '必须认提交口入档的 engineering 标记');
  assert.ok(disp.includes("(isUnslicedFileName(task.fileName || '') || isEngineering3mf) && isLocalTask(task)"), '现场切片触发必须覆盖工程 3mf');
});

check('fail-closed 双保险：无刀轨 3mf 绝不直通上机 + noRetry 快速终局', () => {
  const disp = fs.readFileSync(path.join(__dirname, '../src/services/dispatcher.js'), 'utf8');
  assert.ok(disp.includes('looksSlicedGate === false'), '上传前必须验刀轨数据（v110 三态口径：false 才拦/null 放行）');
  assert.ok(disp.includes('gateErr.noRetry = true'), '确定性拦截必须带 noRetry');
  assert.ok(disp.includes('err.noRetry ? config.dispatch.maxRetries'), '重试计数必须识别 noRetry 直接终局');
});

check('真件回归（可选）：A面.3mf 若仍在服务器/本地，hasSlicedGcode 必须判 false', () => {
  const { hasSlicedGcode } = require('../src/services/slicerExtract');
  const zip = new (require('adm-zip'))();
  zip.addFile('3D/3dmodel.model', Buffer.from('<model/>'));
  zip.addFile('Metadata/model_settings.config', Buffer.from('<config/>'));
  assert.strictEqual(hasSlicedGcode(zip.toBuffer()), false, '工程件（无 plate gcode）必须判否');
  const sliced = new (require('adm-zip'))();
  sliced.addFile('Metadata/plate_1.gcode', Buffer.from(';gcode\n'));
  assert.strictEqual(hasSlicedGcode(sliced.toBuffer()), true, '切片产物必须判真');
});

check('v170o 行为断言：plateGcodePath 三态（双板拒收依据/单板 plate_2 实际路径/param 回落）', () => {
  const { extractFrom3mf } = require('../src/services/slicerExtract');
  const AdmZip = require('adm-zip');
  const mk = (files) => {
    const z = new AdmZip();
    for (const [n, c] of Object.entries(files)) z.addFile(n, Buffer.from(c));
    return z.toBuffer();
  };
  // ①真双板（两块板都有刀轨）→ count=2（提交口拒收——哪块是用户要的不明）
  const dual = extractFrom3mf(mk({
    'Metadata/plate_1.gcode': '; p1\nM104 S0',
    'Metadata/plate_2.gcode': '; p2\nM104 S0',
    'Metadata/slice_info.config': '<config/>',
  }));
  assert.strictEqual(dual.plateGcodeCount, 2, '真双板 count=2（提交口拒收依据）');
  assert.strictEqual(dual.plateGcodePath, 'Metadata/plate_1.gcode', '多板兜底按板号自然序取最小');
  // ②R20261207-007 真实形态：plate_1 只有 json/png（无 gcode）+plate_2 真刀轨 →
  //   count=1 但 path=plate_2（v170n 动态下发解救——param 按真实板号）
  const real = extractFrom3mf(mk({
    'Metadata/plate_1.json': '{}',
    'Metadata/plate_1.png': Buffer.from('png'),
    'Metadata/plate_2.gcode': '; p2 real toolpath\nM104 S0',
    'Metadata/plate_2.gcode.md5': 'x',
  }));
  assert.strictEqual(real.plateGcodeCount, 1, '007 形态 count=1（不触发多板拒收）');
  assert.strictEqual(real.plateGcodePath, 'Metadata/plate_2.gcode', '007 形态 path=plate_2（动态下发解救）');
  // ③常规单板 plate_1 → path=plate_1（param 回落口径不变）
  const p1 = extractFrom3mf(mk({ 'Metadata/plate_1.gcode': '; p1\nM104 S0' }));
  assert.strictEqual(p1.plateGcodePath, 'Metadata/plate_1.gcode', '常规单板 path=plate_1');
  // ④client 下发帧 param 回落：frameOpts 无 plateGcodePath 时回落 plate_1（行为层需真机连接，回落口径源码锚守住）
  const disp = fs.readFileSync(path.join(__dirname, '../src/printer/client.js'), 'utf8');
  assert.ok(disp.includes("String(frameOpts.plateGcodePath || '').trim() || 'Metadata/plate_1.gcode'"), 'param 回落口径锚（plateGcodePath 缺省回落 plate_1）');
  assert.ok(disp.includes('param: plateParam'), 'new-gen 帧必须消费 plateParam');
});

process.exit(failures > 0 ? 1 : 0);
