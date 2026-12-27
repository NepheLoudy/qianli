'use strict';
/* v223 H2D 喷头-料路对应单测（曼波 12-27「你看清楚哪边外挂，右边就不应该有外挂命中，那里是 AMS」）
   事实源（当日实测 + 台账）：
   - 机载 device.extruder.info[].snow = 每路挤出机当前料源：id0（右喷嘴）snow=0x0000（AMS 槽 0
     在打）、id1（左喷嘴）snow=0xFE00（外挂位 254 挂着 PETG-CF）；
   - vir_slot 两条登记：254 PETG-CF（真外挂，左挤出机接着）、255 PLA 白（残留登记，无任何
     挤出机指向 = 幽灵位）；
   - 台账：H2D 映射到 255 的 6 张单全败（07FF 右挤出机无料），254 的 CF 单成功；
     走 AMS 成功件切片声明 nozzle id=1（右），CF 成功件声明 nozzle id=0（左）；
   - 实案回放：R20261227-002（右喷嘴件自动匹配按色距命中 255 白跑 4 分钟熔断）。
   修：①幽灵位不进清单/不进池 ②按切片声明喷头定料路（nozzleFeedScope）③命名跟机载归属走。 */
process.env.PRINTER_HOSTS = '';
process.env.PRINTER_ACCESS_CODES = '';
process.env.PRINTER_SERIALS = '';
process.env.PRINTER_NAMES = '';
process.env.PRINTER_MODELS = '';
process.env.PRINTER_SNAPSHOTS_DIR = require('os').tmpdir() + '/v223-nosnap';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const AdmZip = require('adm-zip');
const Client = require('../src/printer/client.js');
const pure = require('../src/services/dispatch/pure.js');
const { candidateTrays, buildAmsMapping, nozzleFeedScope, trayInNozzleScope } = pure;

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + '  ← ' + e.message); }
};

/** H2D 2026-12-27 实拍形态：双 vir_slot + device.extruder（snow 给料源） */
const H2D_DEVICE = {
  device: {
    extruder: { state: 2, info: [
      { id: 0, hnow: 0, htar: 0, snow: 0x0000, spre: 0, star: 0, temp: 15073510, stat: 197376 },
      { id: 1, hnow: 1, htar: 1, snow: 0xFE00, spre: 0xFEFF, star: 0xFEFF, temp: 35, stat: 196608 },
    ] },
    nozzle: { exist: 3, info: [
      { id: 0, type: 'HS01', diameter: 0.4 }, { id: 1, type: 'HS01', diameter: 0.4 },
    ], src_id: 0, tar_id: 0, state: 0 },
  },
  vir_slot: [
    { id: '254', tray_type: 'PETG-CF', cols: ['161616FF'], tray_color: '161616FF', tray_info_idx: 'GFG50', remain: 0 },
    { id: '255', tray_type: 'PLA', cols: ['FFFFFFFF'], tray_color: 'FFFFFFFF', tray_info_idx: 'GFA00', remain: 0 },
  ],
};
const H2D_AMS_TRAYS = {
  '0': { id: 0, type: 'PETG', colorHex: 'C1C1C1', remain: -1 },
  '1': { id: 1, type: 'PETG', colorHex: 'FFF144', remain: 0 },
  '2': { id: 2, type: 'PLA', colorHex: 'F72323', remain: 0 },
  '3': { id: 3, type: 'PETG', colorHex: '161616', remain: 0 },
};
function mkH2dClient(report = H2D_DEVICE, trayNow = 255) {
  const c = new Client({ host: '1.2.3.4', serial: 'S', accessCode: 'C' });
  c.state = {
    raw: { print: { vir_slot: report.vir_slot } },
    ams: { trays: H2D_AMS_TRAYS, trayNow, existBits: '1' },
  };
  c.client = { getFullState: () => c.state };
  c._cacheDevice({ print: report });
  return c;
}
const h2dPrinter = (trayNow = 255) => {
  const c = mkH2dClient(H2D_DEVICE, trayNow);
  return {
    name: 'H2D', stateStale: false,
    nozzles: [{ id: 0, side: 'right' }, { id: 1, side: 'left' }],
    ams: c.getAmsTrays(),
  };
};
/** 右喷嘴件（切片声明 nozzle id=1，当日实件「零部件412_PLA」形态） */
const RIGHT_NOZZLE_META = { printNozzles: [1], filaments: [{ type: 'PLA', colorHex: '26A69A' }] };
const LEFT_NOZZLE_META = { printNozzles: [0], filaments: [{ type: 'PETG-CF', colorHex: '161616' }] };

console.log('— v223 H2D 喷头-料路对应（左=外挂 / 右=AMS，曼波 12-27 口径） —');

t('decodeExtruderSource：snow 16 位语义——0x0000=AMS 槽 0 / 0xFE00=外挂位 254 / 0xFFFF=无 / 缺字段=null', () => {
  assert.deepStrictEqual(
    { kind: 'ams', amsId: 0, trayId: 0, label: 'AMS 0' },
    (() => { const r = Client.decodeExtruderSource(0x0000); return { kind: r.kind, amsId: r.amsId, trayId: r.trayId, label: r.label }; })(),
  );
  const ext = Client.decodeExtruderSource(0xFE00, { multi: true });
  assert.strictEqual(ext.kind, 'ext');
  assert.strictEqual(ext.amsId, 254);
  assert.strictEqual(ext.trayId, 0);
  assert.strictEqual(Client.decodeExtruderSource(0xFFFF).kind, 'none');
  assert.strictEqual(Client.decodeExtruderSource(65024).amsId, 254, '十进制原值同码');
  assert.strictEqual(Client.decodeExtruderSource(undefined), null, '缺字段不臆断');
  assert.strictEqual(Client.decodeExtruderSource(254).kind, 'ext', '旧形态纯值 254');
  assert.strictEqual(Client.decodeExtruderSource(0x0102).label, 'AMS 1-2', '多 AMS 单元高字节=单元号');
});

t('getAmsTrays 实拍回放（H2D 12-27 帧）：位 255 幽灵不进清单，位 254 按归属命名「外挂料盘（左）」', () => {
  const trays = mkH2dClient().getAmsTrays();
  const exts = trays.filter((x) => x.external);
  assert.strictEqual(exts.length, 1, '残留登记位 255（无挤出机指向）不再出现：' + JSON.stringify(trays.map((x) => x.slot)));
  assert.strictEqual(exts[0].slot, '外挂料盘（左）', '跟着它的挤出机（id1=左）方位命名');
  assert.strictEqual(exts[0].amsId, 254);
  assert.strictEqual(exts[0].type, 'PETG-CF');
  assert.strictEqual(exts[0].extAttached, 1, '归属=左挤出机 id1');
  assert.ok(trays.some((x) => x.slot === 'AMS 0'), 'AMS 槽不受影响');
});

t('getAmsTrays：X1C 型单外挂位机（无 device 域）归属未知 → 位保留、名不编号、不误杀', () => {
  const c = new Client({ host: '1.2.3.4', serial: 'S', accessCode: 'C' });
  c.state = {
    raw: { print: { vir_slot: [{ id: '255', tray_type: 'PETG-CF', cols: ['161616'] }] } },
    ams: { trays: { '1': { id: 1, type: 'PLA', colorHex: 'C1C1C1' } }, trayNow: 255, existBits: '1' },
  };
  c.client = { getFullState: () => c.state };
  c._cacheDevice({ print: { vir_slot: [{ id: '255', tray_type: 'PETG-CF', cols: ['161616'] }] } });
  const ext = c.getAmsTrays().find((x) => x.external);
  assert.ok(ext, '单外挂位机保留外挂条目');
  assert.strictEqual(ext.slot, '外挂料盘', '单外挂位不标方位（旧名「·右」是登记 id 臆造）');
  assert.strictEqual(ext.extAttached, undefined, '归属未知');
});

t('candidateTrays 第二道防线：extAttached=null 的外挂条目即使混进清单也不进池', () => {
  const pool = candidateTrays({
    name: 'H2D', nozzles: [{ id: 0 }, { id: 1 }],
    ams: [
      { slot: 'AMS 0', type: 'PETG', colorHex: 'C1C1C1', amsId: 0, trayId: 0 },
      { slot: '外挂料盘 254', type: 'PETG-CF', colorHex: '161616', external: true, amsId: 254, trayId: 0, extAttached: 1 },
      { slot: '外挂料盘 255', type: 'PLA', colorHex: 'FFFFFF', external: true, amsId: 255, trayId: 0, extAttached: null },
    ],
  });
  assert.ok(pool.some((x) => x.amsId === 254), '真外挂在池');
  assert.ok(!pool.some((x) => x.amsId === 255), '幽灵位（extAttached=null）不进池');
});

t('nozzleFeedScope：右喷嘴件（printNozzles=[1]）→ AMS 侧；左喷嘴件（[0]）→ 外挂侧', () => {
  const p = h2dPrinter();
  const right = nozzleFeedScope(p, RIGHT_NOZZLE_META);
  assert.strictEqual(right.side, 'right');
  assert.deepStrictEqual(right.extSides, ['left'], '外挂挂在左路（机载归属）');
  const left = nozzleFeedScope(p, LEFT_NOZZLE_META);
  assert.strictEqual(left.side, 'left');
  assert.deepStrictEqual(left.extSides, ['left']);
  assert.strictEqual(nozzleFeedScope(p, { printNozzles: [] }), null, '未声明喷头=不判');
  assert.strictEqual(nozzleFeedScope(p, { printNozzles: [0, 1] }), null, '双喷头都用=不判');
  assert.strictEqual(nozzleFeedScope({ nozzles: [{ id: 0 }] }, RIGHT_NOZZLE_META), null, '单喷嘴机不判');
  // 归属未知（extAttached undefined）→ 不判，不臆断
  const unknown = { ...p, ams: p.ams.map((x) => x.external ? { ...x, extAttached: undefined } : x) };
  assert.strictEqual(nozzleFeedScope(unknown, RIGHT_NOZZLE_META), null, '机载报不出归属 → 全池兜底');
});

t('实案回放 R20261227-002：右喷嘴 PLA 件自动匹配 → 命中 AMS 的 PLA 槽，绝不落到外挂位', () => {
  const p = h2dPrinter();
  const frame = buildAmsMapping({ color: '', materialExclude: [] }, p, RIGHT_NOZZLE_META);
  assert.ok(frame.amsMapping2.length >= 1);
  for (const e of frame.amsMapping2) {
    assert.ok(e.ams_id < 254, '右喷嘴件全部映射在 AMS 域：' + JSON.stringify(frame.amsMapping2));
  }
  assert.strictEqual(frame.amsMapping2[0].ams_id, 0, 'PLA 命中 AMS（0 单元）');
  // 反证：旧实现会按色距命中幽灵位 255（07FF 右挤出机无料白跑）
  assert.ok(!frame.amsMapping2.some((e) => e.ams_id === 254 || e.ams_id === 255));
});

t('左喷嘴 CF 件（R20261215-003 形态）：只许命中外挂位 254，AMS 槽被裁掉', () => {
  const p = h2dPrinter();
  const frame = buildAmsMapping({ color: '', materialExclude: [] }, p, LEFT_NOZZLE_META);
  assert.deepStrictEqual(frame.amsMapping2, [{ ams_id: 254, slot_id: 0 }], '左=外挂：' + JSON.stringify(frame.amsMapping2));
});

t('右喷嘴件料路上没有要的材料（AMS 无 PLA、外挂位才有 PLA）→ 拒收并点明是料路问题，不落外挂', () => {
  const p = h2dPrinter();
  // AMS 的 PLA 槽换成 PETG、外挂位 254 换成 PLA——机器上有 PLA，但只在左（外挂）侧
  p.ams = p.ams.map((x) => {
    if (x.external) return { ...x, type: 'PLA', colorHex: 'FFFFFF' };
    if (x.type === 'PLA') return { ...x, type: 'PETG' };
    return x;
  });
  let msg = '';
  try { buildAmsMapping({ color: '', materialExclude: [] }, p, RIGHT_NOZZLE_META); } catch (e) { msg = e.message; }
  assert.ok(/料路/.test(msg), '文案必须点明料路：' + msg);
  assert.ok(!/不匹配（无同材料有料槽/.test(msg), '另一侧其实有同材料，不再误报「本机没有」：' + msg);
});

t('指定槽位料路校验：右喷嘴件指定外挂位 254 → 拒收（指定错侧=机端物理无料）', () => {
  const p = h2dPrinter();
  assert.throws(() => buildAmsMapping({ color: '', materialExclude: [], prefTray: { amsId: 254, trayId: 0, slot: '外挂料盘（左）' } }, p, RIGHT_NOZZLE_META),
    (e) => e.rejection && /不在本单喷嘴的料路上/.test(e.message));
  // 指定 AMS 槽照常放行
  const ok = buildAmsMapping({ color: '', materialExclude: [], prefTray: { amsId: 0, trayId: 2, slot: 'AMS 2' } }, p, RIGHT_NOZZLE_META);
  assert.deepStrictEqual(ok.amsMapping2, [{ ams_id: 0, slot_id: 2 }]);
});

t('printNozzles 提取：切片件 slice_info 的 <nozzle id> 声明（0=左/1=右）随单入档', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v223-3mf-'));
  const f = path.join(dir, 't.3mf');
  const zip = new AdmZip();
  zip.addFile('Metadata/slice_info.config', Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<config><plate>
  <metadata key="index" value="1"/>
  <metadata key="nozzle_diameters" value="0.4,0.4"/>
  <object identify_id="69" name="x.step" skipped="false" />
  <filament id="1" type="PLA" color="#26A69A" used_for_object="true"/>
  <nozzle id="1" extruder_id="2" nozzle_diameter="0.4" volume_type="Standard"/>
</plate></config>`));
  zip.addFile('Metadata/plate_1.gcode', Buffer.from('; test'));
  zip.writeZip(f);
  const ext = require('../src/services/slicerExtract').extractFrom3mf(fs.readFileSync(f));
  assert.deepStrictEqual(ext.printNozzles, [1], '右喷嘴件（当日实件形态）');
  fs.rmSync(dir, { recursive: true, force: true });
});

t('静态锚：纯函数层幽灵位防线 + 归属命名 + 旧「·左/·右」名退役', () => {
  const pureSrc = fs.readFileSync(path.join(__dirname, '../src/services/dispatch/pure.js'), 'utf8');
  assert.ok(pureSrc.includes("!(t.external && t.extAttached === null)"), '幽灵位不进池（第二道防线）');
  const cli = fs.readFileSync(path.join(__dirname, '../src/printer/client.js'), 'utf8');
  assert.ok(cli.includes('extSlotName(vid, { multi: multiExt, side: extSide })'), '外挂位命名跟机载归属走');
  assert.ok(!cli.includes("vid === 254 ? '外挂料盘·左'"), '臆造「·左/·右」命名已退役');
  assert.ok(cli.includes('if (multiExt && exsForExt && !attachedBy.has(vid)) continue;'), '幽灵位不进清单');
  const res = fs.readFileSync(path.join(__dirname, '../src/services/reservation.js'), 'utf8');
  assert.ok(res.includes('外挂料盘·(左|右)'), '老单据旧名别名兜底在位');
});

console.log(`\n— v223 H2D 喷头-料路对应：${pass} 通过 / ${fail} 失败 —`);
process.exit(fail ? 1 : 0);
