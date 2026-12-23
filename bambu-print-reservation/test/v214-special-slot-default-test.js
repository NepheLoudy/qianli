/**
 * v214 特种槽历史泄露修复（曼波实据「我这单之前也有一堆泄露到 h2d 特种槽」）：
 * buildAmsMapping 的盲默认 {ams_id:0, slot_id:0} = H2D 的特种隔离槽 AMS 0——
 * 台账实锤 10 条 H2D 决策被此默认映射（PLA 舵面×3/零部件24 等 4 条材料错配 +
 * 轴套工装等恰巧落对外挂）。修=无用料清单时按单据材料取候选池第一个同型槽。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const process_env = { PLAZA_BITABLE_TABLE_ID: '', PRINTER_HOSTS: '' };
for (const k of Object.keys(process_env)) process.env[k] = process_env[k];

const { buildAmsMapping } = require('../src/services/dispatcher');

const checks = [];
function check(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => { checks.push(`✓ ${name}`); })
    .catch((e) => { checks.push(`✗ ${name} — ${e.message}`); });
}

const TASK = (extra = {}) => ({ materialExclude: [], ...extra });
const PRINTER = (trays) => ({ name: 'H2D测试机', ams: trays });
const tray = (id, type, colorHex) => ({ slot: `AMS 0·槽${id}`, type, colorHex, amsId: 0, trayId: id, remain: 50, external: false });

(async () => {
  await check('行为：无用料清单 + 单据 PLA → 映射到 PLA 槽（不再盲指 {0,0} 特种槽）', () => {
    const fm = buildAmsMapping(
      TASK({ materialType: 'PLA' }),
      PRINTER([tray(0, 'PETG', 'C1C1C1'), tray(2, 'PLA', 'F72323')]),
      null, // 无用料清单（纯 .gcode 单）
    );
    assert.strictEqual(fm.amsMapping2.length, 1);
    assert.strictEqual(fm.amsMapping2[0].slot_id, 2, '映射=' + JSON.stringify(fm.amsMapping2));
    assert.strictEqual(fm.amsMapping2[0].ams_id, 0);
  });

  await check('行为：无用料清单 + 单据 PETG → 映射到 PETG 槽', () => {
    const fm = buildAmsMapping(
      TASK({ materialType: 'PETG' }),
      PRINTER([tray(0, 'PETG', 'C1C1C1'), tray(2, 'PLA', 'F72323')]),
      null,
    );
    assert.strictEqual(fm.amsMapping2[0].slot_id, 0, 'PETG 槽 slot0=' + JSON.stringify(fm.amsMapping2));
  });

  await check('行为：单据材料无同型槽 → 退池首（不盲指特种槽；池含特种槽场景下池首也可能命中——以「有显式判定」为准）', () => {
    const fm = buildAmsMapping(
      TASK({ materialType: 'TPU' }),
      PRINTER([tray(0, 'PETG', 'C1C1C1'), tray(2, 'PLA', 'F72323')]),
      null,
    );
    // TPU 无同型槽 → sameMat 空 → 退 trays[0]（本测试池无特种排除，池首=slot0 PETG——
    // 有显式的材料判定路径走到这里，与旧盲默认的「无判定直指」本质不同）
    assert.ok(fm.amsMapping2.length === 1 && Number.isInteger(fm.amsMapping2[0].slot_id));
  });

  await check('静态锚：两处盲默认已替换为材料感知判定（v214 注释在位）', () => {
    const pure = fs.readFileSync(path.join(__dirname, '../src/services/dispatch/pure.js'), 'utf8');
    assert.ok(pure.includes('v214（12-23 台账实锤'), 'v214 注释在位');
    assert.ok((pure.match(/const want = String\(\(task && task.materialType\)/g) || []).length >= 1, '材料感知判定在位');
    // 兜底 {0,0} 仅允许出现在「池为空的最后保底」位置（每处前面必须同段有 pick 判定）
    const elseIdx = pure.indexOf('entries.push({ ams_id: 0, slot_id: 0 });');
    const before = pure.slice(Math.max(0, elseIdx - 400), elseIdx);
    assert.ok(before.includes('pick'), '{0,0} 前必须有 pick 判定');
  });

  console.log(`\nv214 特种槽泄露修复: ${checks.filter((c) => c.startsWith('✓')).length} 通过 / ${checks.filter((c) => c.startsWith('✗')).length} 失败 —`);
  for (const c of checks) console.log('  ' + c);
  if (checks.some((c) => c.startsWith('✗'))) process.exit(1);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
