/**
 * v213 映射表覆盖全部声明料（曼波实锤的识别/分发流错误：「以前都这样打」——
 * 历史件第二声明料 PLA 落到 PLA 外挂无害从未暴露；003 第二声明料 PETG 落到
 * PETG-CF 外挂 = CF 泄露实案）。固件会给 ams_mapping 未覆盖的声明料自选料源，
 * 修=映射表覆盖全部声明料（超出的跟随首条槽位，堵死固件自选空间）。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');

// 隔离：manager 0 台打印机（同 dispatcher-test 口径）
process.env.PLAZA_BITABLE_TABLE_ID = '';
process.env.PRINTER_HOSTS = '';

const { buildAmsMapping } = require('../src/services/dispatcher');
const { extractFrom3mf } = require('../src/services/slicerExtract');

const checks = [];
function check(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => { checks.push(`✓ ${name}`); })
    .catch((e) => { checks.push(`✗ ${name} — ${e.message}`); });
}

const TASK = (color, extra = {}) => ({ color, materialExclude: [], ...extra });
const PRINTER = (trays) => ({ ams: trays });
const tray = (id, type, colorHex) => ({ slot: `AMS 0·槽${id}`, type, colorHex, amsId: 0, trayId: id, remain: 50, external: false });

(async () => {
  await check('行为：003 形态（单用料+双声明）→ ams_mapping2 覆盖 2 条，第二条跟随首条槽位', () => {
    const fm = buildAmsMapping(
      TASK(''),
      PRINTER([tray(1, 'PETG', 'FFF144'), tray(3, 'PETG', '161616')]),
      {
        filaments: [{ type: 'PETG', colorHex: '26A69A' }], // 板子实际用料（1 条）
        projectFilaments: [{ type: 'PETG', colorHex: '26A69A' }, { type: 'PETG', colorHex: '26A69A' }], // project 声明（2 条）
      },
    );
    assert.strictEqual(fm.amsMapping2.length, 2, '条数=' + fm.amsMapping2.length);
    assert.deepStrictEqual(fm.amsMapping2[1], fm.amsMapping2[0], '第二声明跟随首条槽位');
    assert.strictEqual(fm.amsMapping.length, 2, '打包数组同步覆盖');
  });

  await check('行为：声明 ≤ 用料（全用上了/无声明）→ 行为不变（回归）', () => {
    const fm1 = buildAmsMapping(
      TASK(''),
      PRINTER([tray(3, 'PETG', '161616')]),
      { filaments: [{ type: 'PETG', colorHex: '161616' }], projectFilaments: [{ type: 'PETG' }] },
    );
    assert.strictEqual(fm1.amsMapping2.length, 1, '声明=用料不扩');
    const fm2 = buildAmsMapping(
      TASK(''),
      PRINTER([tray(3, 'PETG', '161616')]),
      { filaments: [{ type: 'PETG', colorHex: '161616' }] },
    );
    assert.strictEqual(fm2.amsMapping2.length, 1, '无声明不扩');
  });

  await check('行为：三声明单用料 → 三条全映射（不给固件留任何自选空间）', () => {
    const fm = buildAmsMapping(
      TASK(''),
      PRINTER([tray(1, 'PETG', 'FFF144'), tray(3, 'PETG', '161616')]),
      {
        filaments: [{ type: 'PETG', colorHex: '26A69A' }],
        projectFilaments: [{ type: 'PETG' }, { type: 'PETG' }, { type: 'PETG' }],
      },
    );
    assert.strictEqual(fm.amsMapping2.length, 3, '条数=' + fm.amsMapping2.length);
  });

  await check('行为：提取层 projectFilaments + extruderAmsCount 在位（合成 3mf 走真 extraction 路径）', () => {
    const zip = new AdmZip();
    zip.addFile('Metadata/project_settings.config', Buffer.from(JSON.stringify({
      printer_model: 'Bambu Lab H2D',
      filament_type: ['PETG', 'PETG'],
      filament_colour: ['#26A69A', '#26A69A'],
      extruder_ams_count: ['1#0|4#0', '1#0|4#1'],
      curr_bed_type: 'textured_plate',
    }), 'utf8'));
    const meta = extractFrom3mf(zip.toBuffer());
    assert.ok(Array.isArray(meta.projectFilaments) && meta.projectFilaments.length === 2, '声明条数=' + (meta.projectFilaments || []).length);
    assert.strictEqual(meta.projectFilaments[0].type, 'PETG');
    assert.strictEqual(meta.projectFilaments[0].colorHex, '26A69A');
    assert.strictEqual(meta.machineModel, 'Bambu Lab H2D');
    // v212 端到端（真源形状——extractRawParams 会把数组 String() 化成逗号串）：
    assert.deepStrictEqual(meta.extruderAmsCount, ['1#0|4#0', '1#0|4#1'], 'v212 绑定表真源提取');
    const { extruderBindingConflict } = require('../src/services/dispatch/pure');
    assert.ok(extruderBindingConflict(meta.extruderAmsCount).conflict === true, '003 签名端到端=拒');
  });

  await check('静态锚：buildAmsMapping 扩展段在位（跟随首条语义）', () => {
    const pure = fs.readFileSync(path.join(__dirname, '../src/services/dispatch/pure.js'), 'utf8');
    assert.ok(pure.includes('projectFilaments'), 'projectFilaments 消费在位');
    assert.ok(pure.includes('ams_id: entries[0].ams_id'), '跟随首条槽位在位');
  });

  console.log(`\nv213 全声明料映射: ${checks.filter((c) => c.startsWith('✓')).length} 通过 / ${checks.filter((c) => c.startsWith('✗')).length} 失败 —`);
  for (const c of checks) console.log('  ' + c);
  if (checks.some((c) => c.startsWith('✗'))) process.exit(1);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
