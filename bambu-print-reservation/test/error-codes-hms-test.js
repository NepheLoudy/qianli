/**
 * v155i 报错码断料族单测：HMS 0200-000X 族（131073/131074/131078 实锤）人话翻译
 * 背景：H2D 断料暂停实案——暂停群播只发裸码 HMS 131073，无人知道该续料。
 * describeHmsDecimal 按高/低 16 位拆键 + wiki 形态别名双收录。
 * v183 HMS 全码识别：attr(高 32 位)+code(低 32 位) 拼 16 位四段全码查 FULL_HMS
 * （X1C 实案 0C00-0100-0001-0004=LiDAR 镜头脏）；'0002-000X' 半截键改降级文案。
 * 用法：node test/error-codes-hms-test.js
 */
const assert = require('assert');
const ec = require('../src/services/errorCodes');

let pass = 0, fail = 0;
function check(name, fn) { try { fn(); pass++; console.log('✓ ' + name); } catch (e) { fail++; console.error('✗ ' + name + ' — ' + e.message); } }

// v183：'0002-000X' 是「级别-ID」半截尾巴键（非全码），同尾巴可能对应断料也可能
// 对应炒面/卡料——desc 改降级文案「以现场为准」，不再咬死「耗材用尽」。
// '0200-000X' 旧 wiki 形态键（11-29 实锤过的全形态）保留原断料文案。
check('131073（0x00020001）→ 降级文案：断料或炒面卡料以现场为准（v183 语义更新）', () => {
  const d = ec.describeHmsDecimal(131073);
  assert.ok(d, '应命中');
  assert.strictEqual(d.phase, 'during');
  assert.ok(d.desc.includes('以现场为准'), 'desc 应含降级口径: ' + d.desc);
  assert.ok(!d.desc.includes('耗材用尽（AMS'), 'desc 不得再咬死耗材用尽: ' + d.desc);
  assert.ok(d.action.includes('完整 HMS'), 'action 应引导看完整 HMS 码: ' + d.action);
});

check('131074 / 131078（0x00020002/0006）同族命中降级文案', () => {
  assert.ok(ec.describeHmsDecimal(131074).desc.includes('以现场为准'));
  assert.ok(ec.describeHmsDecimal(131078).desc.includes('以现场为准'));
});

check('wiki 展示形态别名（0200-0001）同样命中', () => {
  assert.ok(ec.describeHms(0x0200, 0x0001).desc.includes('耗材用尽'));
  assert.ok(ec.describeHms(0x0200, 0x0006).desc.includes('料盘'));
});

check('describeHms 拆分直查：attr=2,code=1 命中（v183 起为降级文案）', () => {
  assert.ok(ec.describeHms(2, 1).desc.includes('以现场为准'));
});

check('原表回归：0300-8015 断料条目不丢', () => {
  assert.ok(ec.describeHms(0x0300, 0x8015).desc.includes('断料'));
});

// ---------- v183 HMS 全码（FULL_HMS 表 + describeHmsFull + hmsFullCode） ----------
check('v183 全码：describeHmsFull(201326848, 65540) → LiDAR 镜头脏（X1C 现场实案）', () => {
  // attr=0x0C000100（模块 0C00+部件 0100）、code=0x00010004（级别 0001+ID 0004）
  const d = ec.describeHmsFull(201326848, 65540);
  assert.ok(d, '全码表应命中 0C00-0100-0001-0004');
  assert.strictEqual(d.phase, 'during');
  assert.ok(d.desc.includes('LiDAR'), 'desc 应含 LiDAR: ' + d.desc);
  assert.ok(d.action.includes('酒精'), 'action 应带清洁指引');
});

check('v183 全码：hmsFullCode(201326848, 65540) → 0C00-0100-0001-0004', () => {
  assert.strictEqual(ec.hmsFullCode(201326848, 65540), '0C00-0100-0001-0004');
});

check('v183 全码：attr 高 16 位为 0 时不误拼（半截形态返 null）', () => {
  assert.strictEqual(ec.describeHmsFull(0x0200, 0x0001), null, 'attr 只有低 16 位（模块号缺失）不拼全码');
  assert.strictEqual(ec.describeHmsFull(0, 0x00020001), null, 'attr=0（单字段形态）不拼全码');
  assert.strictEqual(ec.hmsFullCode(0x0200, 0x0001), null, 'hmsFullCode 同口径返 null');
});

check('v183 全码：AMS 槽 1-4 料尽族 + 外挂盘族 + 挤出过载 + 热床定位', () => {
  const mk = (mod, part, lv, id) => ec.describeHmsFull((mod << 16) | part, (lv << 16) | id);
  assert.ok(mk(0x0700, 0x2000, 0x0002, 0x0001).desc.includes('槽 1'));
  assert.ok(mk(0x0700, 0x2100, 0x0002, 0x0001).desc.includes('槽 2'));
  assert.ok(mk(0x0700, 0x2200, 0x0002, 0x0001).desc.includes('槽 3'));
  assert.ok(mk(0x0700, 0x2300, 0x0002, 0x0001).desc.includes('槽 4'));
  const ext = mk(0x07FE, 0x2000, 0x0002, 0x0001);
  assert.ok(ext && ext.desc.includes('外挂料盘'), '外挂盘 07FE-2000 命中');
  assert.ok(ec.describeHmsFull(0x07FE0000 | 0x2000, 0x00020002), '外挂盘左挤出机 07FE-2000-0002-0002');
  assert.ok(ec.describeHmsFull(0x07FF0000 | 0x2000, 0x00020002), '外挂盘右挤出机 07FF-2000-0002-0002');
  const ov = mk(0x0300, 0x0900, 0x0002, 0x0001);
  assert.ok(ov && ov.desc.includes('挤出电机过载') && ov.desc.includes('非耗材耗尽'));
  const bed = mk(0x0300, 0x0D00, 0x0002, 0x0001);
  assert.ok(bed && bed.phase === 'before' && bed.desc.includes('热床定位'));
});

check('v183 兼容：旧 wiki 形态 0200-0001 仍是断料文案（11-29 实锤全形态，不破）', () => {
  const d = ec.describeHms(0x0200, 0x0001);
  assert.ok(d.desc.includes('耗材用尽'), '0200-0001 旧键保留原断料文案: ' + d.desc);
});

check('0500-8051（83918929）→ 打印板类型错配（R20261207-006/-009 H2D 实案，2026-12-08 曼波确认）', () => {
  // HMS 键直查（机端 HMS 报文路径）
  const d = ec.describeHms(0x0500, 0x8051);
  assert.ok(d, 'HMS 表应命中 0500-8051');
  assert.strictEqual(d.phase, 'before');
  assert.ok(d.desc.includes('打印板'), 'desc 应含打印板: ' + d.desc);
  assert.ok(d.action.includes('打印板') || d.action.includes('板型'), 'action 应含板型修正指引: ' + d.action);
  // DEC 位图路径（fail_reason 83918929 → describe → 打印前自拒分族）
  const dd = ec.describe(83918929);
  assert.ok(dd && dd.phase === 'before', 'describe(83918929) 应命中 before——机端自拒不重排');
  assert.ok(/口径|材料|文件|切片/.test(dd.desc), 'desc 必须命中 reject-material 分族正则（文件侧可自修）: ' + dd.desc);
});

check('未知码返 null（不编造）', () => {
  assert.strictEqual(ec.describeHmsDecimal(999999999), null);
  assert.strictEqual(ec.describeHmsDecimal(0), null);
  assert.strictEqual(ec.describeHmsDecimal(-5), null);
});

console.log(`\n报错码断料族单测: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
