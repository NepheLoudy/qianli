'use strict';
/* v204 双态隔离单测：外挂盘「登记态 ≠ 实装态」
   场景（X1C 12-22 实案）：AMS 三槽是普通 PETG、外挂盘登记 PETG-CF（拔盘前的旧登记），
   但盘没插进机器（实装态不在场）→ 候选池不得只剩外挂 CF → 普通 PETG 单能走 AMS。 */
process.env.PRINTER_HOSTS = '';
process.env.PRINTER_ACCESS_CODES = '';
process.env.PRINTER_SERIALS = '';
process.env.PRINTER_NAMES = '';
process.env.PRINTER_MODELS = '';
process.env.PRINTER_SNAPSHOTS_DIR = require('os').tmpdir() + '/v204-bed-nosnap';

const assert = require('assert');
const Client = require('../src/printer/client.js');
const pure = require('../src/services/dispatch/pure.js');

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + '  ← ' + e.message); }
};

const AMS_TRAYS = {
  '0': { id: 0 },
  '1': { id: 1, type: 'PETG', colorHex: 'C1C1C1' },
  '2': { id: 2, type: 'PETG', colorHex: '161616' },
  '3': { id: 3, type: 'PETG', colorHex: 'FFFFFF' },
};

/** 造一台 client：rawAmS = 累积态（可能带陈旧外挂域），报文序列 = 原始报文；trayNow=机器报的装载态 */
function mkClient(reportSeq, trayNow = 255) {
  const c = new Client({ host: '1.2.3.4', serial: 'S', accessCode: 'C' });
  // 模拟库的累积态（mergeDefined 浅合并）：一旦报过外挂域，旧值永远留在累积态里
  const accumPrint = {};
  for (const msg of reportSeq) {
    if (msg.vir_slot) accumPrint.vir_slot = msg.vir_slot;
    if (msg.vt_tray) accumPrint.vt_tray = msg.vt_tray;
  }
  c.state = {
    raw: { print: accumPrint },
    ams: { trays: AMS_TRAYS, trayNow, existBits: '1' },
  };
  c.client = { getFullState: () => c.state };
  for (const msg of reportSeq) c._cacheDevice({ print: msg });
  return c;
}

console.log('— v204 双态隔离 —');

t('实装态在场（原始报文报了外挂域）：外挂槽 externalPresent=true', () => {
  const c = mkClient([{ vir_slot: [{ id: 255, tray_type: 'PETG-CF', cols: ['161616'] }] }]);
  const trays = c.getAmsTrays();
  const ext = trays.find((x) => x.external);
  assert.ok(ext, '应造出外挂槽');
  assert.strictEqual(ext.externalPresent, true, '原始报文报了外挂域 → 在场');
  assert.strictEqual(ext.type, 'PETG-CF');
});

t('实装态不在场（原始报文无外挂域，累积态留着陈旧登记）：externalPresent=false', () => {
  // 第一条全量报文：报过外挂域（在机）；第二条全量报文：不再报（拔盘）
  const c = mkClient([
    { vir_slot: [{ id: 255, tray_type: 'PETG-CF', cols: ['161616'] }] },
    { ams: { trays: AMS_TRAYS }, vir_slot: null, vt_tray: null },
  ]);
  const trays = c.getAmsTrays();
  const ext = trays.find((x) => x.external);
  assert.ok(ext, '陈旧登记态仍会造出外挂槽（登记态）');
  assert.strictEqual(ext.externalPresent, false, '但实装态判为不在场');
});

t('v205 形态覆盖：机端拔盘报【空数组】→ 外挂槽不再出现（浅合并把累积态的旧 vir_slot 替换成 []）', () => {
  // 机端拔盘后若报空数组：mergeDefined 浅合并把累积态里的旧 vir_slot 替换为 []
  // → 外挂槽自然消失 → 池里只剩 AMS（正确的自愈路径，无需 externalPresent 兜底）
  const c = mkClient([
    { vir_slot: [{ id: 255, tray_type: 'PETG-CF', cols: ['161616'] }] },
    { ams: { trays: AMS_TRAYS }, vir_slot: [] }, // ← 空数组形态
  ]);
  const trays = c.getAmsTrays();
  const ext = trays.find((x) => x.external);
  assert.ok(!ext, '空数组形态下外挂槽不该存在（累积态已被替换为空数组）：' + JSON.stringify(trays.map((t) => t.slot)));
  const pool = pure.candidateTrays({ name: 'X1C', nozzles: null, ams: trays });
  assert.ok(pool.some((x) => x.slot === 'AMS 2' && x.type === 'PETG'), '池应含 AMS 的 PETG');
});

t('v205 形态覆盖：机端拔盘报【空对象】→ 外挂槽不再出现', () => {
  const c = mkClient([
    { vir_slot: [{ id: 255, tray_type: 'PETG-CF', cols: ['161616'] }] },
    { ams: { trays: AMS_TRAYS }, vir_slot: {} },
  ]);
  const trays = c.getAmsTrays();
  assert.ok(!trays.find((x) => x.external), '空对象形态下外挂槽不该存在');
});

t('v205 形态覆盖：vt_tray 空对象 → 判不在场', () => {
  const c = mkClient([
    { vt_tray: { id: 254, type: 'PETG-CF', colorHex: '161616' } },
    { ams: { trays: AMS_TRAYS }, vt_tray: {} },
  ]);
  const ext = c.getAmsTrays().find((x) => x.external);
  if (ext) assert.strictEqual(ext.externalPresent, false, 'vt_tray 空对象 = 盘不在机');
});

t('增量报文（无外挂域键）不改变上一结论（保守：不因缺域误判不在场）', () => {
  const c = mkClient([
    { vir_slot: [{ id: 255, tray_type: 'PETG-CF', cols: ['161616'] }] },
    { ams: { trays: AMS_TRAYS } }, // 全量：无外挂域键 → 判不在场
    { nozzle_temp: 220 }, // 增量：只带变化片段 → 不参与判定
  ]);
  const ext = c.getAmsTrays().find((x) => x.external);
  assert.ok(ext, '外挂槽仍在（登记态）');
  assert.strictEqual(ext.externalPresent, false, '全量报文已判不在场，增量不改判');
});

t('从未观测过外挂域的老机器：保守视为在场（不误杀正常外挂打印）', () => {
  const c = mkClient([{ ams: { trays: AMS_TRAYS } }]);
  const trays = c.getAmsTrays();
  const ext = trays.find((x) => x.external);
  if (ext) assert.strictEqual(ext.externalPresent, true, '无观测记录 → 保守视为在场');
});

t('双态落地：实装态不在场时，X1C 候选池不再只剩外挂 CF（AMS 的 PETG 可选）', () => {
  const c = mkClient([
    { vir_slot: [{ id: 255, tray_type: 'PETG-CF', cols: ['161616'] }] },
    { ams: { trays: AMS_TRAYS }, vir_slot: null, vt_tray: null },
  ]);
  const trays = c.getAmsTrays();
  const printer = { name: 'X1C', nozzles: null, ams: trays }; // 单喷嘴机
  const pool = pure.candidateTrays(printer);
  const types = pool.map((x) => `${x.slot}:${x.type}`);
  assert.ok(!types.includes('外挂料盘·右:PETG-CF'), '陈旧的外挂 CF 不得进池：' + types.join(' | '));
  assert.ok(types.some((x) => x.includes('AMS 2:PETG')), 'AMS 的 PETG 应可选：' + types.join(' | '));
});

t('v222 落地：外挂【登记条目】在场 + 机器无装载（tray_now=255）→ 单喷嘴机全池（R20261225-005 实况）', () => {
  // X1C 12-27 实测：12-22 拔盘后固件照报 vir_slot 登记条目（id=255），tray_now=255
  // ——登记条目在场 ≠ 外挂着；v182 起按登记态互斥 = 非 CF 单系统性误拒
  const c = mkClient([{ vir_slot: [{ id: 255, tray_type: 'PETG-CF', cols: ['161616'] }] }]);
  const trays = c.getAmsTrays();
  const pool = pure.candidateTrays({ name: 'X1C', nozzles: null, ams: trays });
  const slots = pool.map((x) => x.slot);
  assert.ok(slots.includes('外挂料盘·右'), '登记条目照常进池（材料匹配时仍是候选）：' + slots.join(' | '));
  assert.ok(slots.includes('AMS 2') && slots.includes('AMS 3'), '无装载时 AMS 槽放开：' + slots.join(' | '));
});

t('v222 落地：外挂料【装载在挤出机】（tray_now=254）→ 单喷嘴机只看外挂（v182 物理事实不变）', () => {
  const c = mkClient([{ vir_slot: [{ id: 255, tray_type: 'PETG-CF', cols: ['161616'] }] }], 254);
  const trays = c.getAmsTrays();
  const pool = pure.candidateTrays({ name: 'X1C', nozzles: null, ams: trays });
  assert.deepStrictEqual(pool.map((x) => x.slot), ['外挂料盘·右'], '外挂料在挤出机里=单料道被占 → 池只留外挂');
});

t('v222 在用标记读机器装载态（修「登记 id 当槽号」读反）：tray_now=255 不在用 / 254 在用', () => {
  const seq = [{ vir_slot: [{ id: 255, tray_type: 'PETG-CF', cols: ['161616'] }] }];
  const idle = mkClient(seq, 255).getAmsTrays().find((x) => x.external);
  const loaded = mkClient(seq, 254).getAmsTrays().find((x) => x.external);
  assert.strictEqual(idle.active, false, '无装载时外挂不得标在用（旧实现 trayNow===255 恒误标）');
  assert.strictEqual(idle.extLoaded, false);
  assert.strictEqual(loaded.active, true, '外挂料在挤出机里应标在用（旧实现反而标 false）');
  assert.strictEqual(loaded.extLoaded, true);
});

t('v222 多外挂位机（H2D 双 vir_slot）空闲 tray_now=255：两位都不标在用（修 255=右位误标）', () => {
  const c = mkClient([{ vir_slot: [
    { id: 254, tray_type: 'PETG-CF', cols: ['161616'] },
    { id: 255, tray_type: 'PLA', cols: ['FFFFFF'] },
  ] }]);
  const ext = c.getAmsTrays().filter((x) => x.external);
  assert.strictEqual(ext.length, 2, 'H2D 两个外挂位');
  assert.deepStrictEqual(ext.map((x) => x.active), [false, false], '无装载 → 两位都不在用');
  // 双喷嘴机不互斥：池仍是全池
  const pool = pure.candidateTrays({ name: 'H2D', nozzles: [{ id: 0 }, { id: 1 }], ams: c.getAmsTrays() });
  assert.ok(pool.some((x) => x.external) && pool.some((x) => !x.external), '双喷嘴全池不变');
});

console.log(`\n— v204 双态隔离 + v222 机器识别装载态：${pass} 通过 / ${fail} 失败 —`);
process.exit(fail ? 1 : 0);
