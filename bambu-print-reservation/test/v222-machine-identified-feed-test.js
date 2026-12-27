'use strict';
/* v222 料路由由机器自己识别（曼波 2026-12-27 裁决：「现在到底接外挂（外挂进喷嘴）还是接
   AMS（两个都没进喷嘴）应该是机器自己识别，不要问我」）

   实案（X1C，2026-12-25 三连单）：
     005 PETG 单 → 被「单喷嘴+外挂登记条目在场=只看外挂」拒收（实况 AMS 通着）
     006 PETG-CF 单 → 送去没接的外挂 → 断料熔断 + 外挂盘登记不可用
     007 PETG 单 → 靠断料登记的 2h 窗口才从 AMS 2 打成
   根因：外挂**登记条目**（vir_slot/vt_tray，X1C 固件拔盘后照报）被当成「外挂着」；
   且登记条目 id=255 被当成槽号 → active=(tray_now===255)，把「无装载」读成「外挂在用」。
   机器自己的识别信号 = tray_now：255=无装载、0..15=AMS 槽、≥253=外挂位（X1 单外挂=254）。

   报文形态取自 2026-12-27 00:05 生产实拍（X1C/H2D raw.print 裁剪）。 */
process.env.PRINTER_HOSTS = '';
process.env.PRINTER_ACCESS_CODES = '';
process.env.PRINTER_SERIALS = '';
process.env.PRINTER_NAMES = '';
process.env.PRINTER_MODELS = '';
process.env.PRINTER_SNAPSHOTS_DIR = require('os').tmpdir() + '/v222-nosnap';
process.env.PRINTER_SPOOL_UNAVAILABLE_FILE = require('os').tmpdir() + `/bambu-v222-spool-${process.pid}.json`;

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Client = require('../src/printer/client.js');
const pure = require('../src/services/dispatch/pure.js');
const { candidateTrays, buildAmsMapping, materialCover } = pure;

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + '  ← ' + e.message); }
};

/** X1C 2026-12-27 00:05 实拍 raw.print（裁剪）：FINISH、mapping=[2]（上一单从 AMS 2）、无装载 */
const X1C_PRINT_IDLE = {
  gcode_state: 'FINISH', mapping: [2], hw_switch_state: 0,
  ams: {
    tray_now: '255', tray_pre: '255', tray_tar: '255', ams_exist_bits: '1', tray_exist_bits: 'e',
    ams: [{ id: '0', tray: [
      { id: '0', state: 0 },
      { id: '1', tray_type: 'PLA', tray_color: 'C1C1C1FF', remain: -1, state: 11, tray_info_idx: 'GFA00' },
      { id: '2', tray_type: 'PETG', tray_color: '161616FF', remain: -1, state: 11, tray_info_idx: 'GFG00' },
      { id: '3', tray_type: 'PETG', tray_color: 'FFFFFFFF', remain: -1, state: 11, tray_info_idx: 'GFG00' },
    ] }],
  },
  vir_slot: [{ id: '255', tray_type: 'PETG-CF', cols: ['161616FF'], remain: 0, total_len: 330000, tray_info_idx: 'GFG50', nozzle_temp_min: '240', nozzle_temp_max: '270' }],
  vt_tray: { id: '255', tray_type: 'PETG-CF', tray_color: '161616FF', remain: 0, tray_info_idx: 'GFG50' },
};

/** H2D 2026-12-27 00:06 实拍 raw.print（裁剪）：FINISH、无装载、两个外挂登记位 */
const H2D_PRINT_IDLE = {
  gcode_state: 'FINISH', mapping: [0, 0], hw_switch_state: 2,
  ams: {
    tray_now: '255', tray_pre: '255', tray_tar: '255', ams_exist_bits: '1', tray_exist_bits: 'f',
    ams: [{ id: '0', tray: [
      { id: '0', tray_type: 'PLA', tray_color: 'FFFFFFFF', remain: -1, state: 11 },
      { id: '1', tray_type: 'PLA', tray_color: '161616FF', remain: -1, state: 11 },
      { id: '2', tray_type: 'PETG', tray_color: '161616FF', remain: -1, state: 11 },
      { id: '3', tray_type: 'PETG', tray_color: '161616FF', remain: -1, state: 11 },
    ] }],
  },
  vir_slot: [
    { id: '254', tray_type: 'PETG-CF', cols: ['161616FF'], remain: 0, total_len: 330000, tray_info_idx: 'GFG50' },
    { id: '255', tray_type: 'PLA', cols: ['FFFFFFFF'], remain: 0, total_len: 330000, tray_info_idx: 'GFA00' },
  ],
};

/** 按 bambu-link 归一化结构造 client 状态：state.ams.trays / trayNow / existBits + 累积态 raw.print */
function mkClient(report, trayNow) {
  const c = new Client({ host: '1.2.3.4', serial: 'S', accessCode: 'C' });
  const now = trayNow !== undefined ? trayNow : Number(report.ams.tray_now);
  const trays = {};
  for (const u of report.ams.ams) {
    for (const tr of u.tray) {
      const tid = Number(tr.id);
      trays[tid] = tr.tray_type
        ? { id: tid, type: tr.tray_type, colorHex: tr.tray_color, remain: tr.remain, infoIdx: tr.tray_info_idx, external: false }
        : { id: tid, external: false };
    }
  }
  c.state = {
    raw: { print: { vir_slot: report.vir_slot, vt_tray: report.vt_tray } },
    ams: { trays, trayNow: now, existBits: '1' },
    vtTray: report.vt_tray ? { id: Number(report.vt_tray.id), type: report.vt_tray.tray_type, colorHex: report.vt_tray.tray_color } : undefined,
  };
  c.client = { getFullState: () => c.state };
  c._cacheDevice({ print: report });
  return c;
}
const x1cPrinter = (trayNow) => {
  const c = mkClient(X1C_PRINT_IDLE, trayNow);
  return { name: 'X1C', stateStale: false, nozzles: [{ id: 0, diameter: 0.4 }], ams: c.getAmsTrays() };
};
const slots = (pool) => pool.map((x) => `${x.slot}:${x.type}${x.active ? '◉' : ''}`);
const map = (printer, type, colorHex) => buildAmsMapping({ color: '', materialExclude: [] }, printer, { filaments: [{ type, colorHex }] }).amsMapping2;

console.log('— v222 料路由由机器自己识别 —');

t('X1C 空闲实拍帧（tray_now=255）：外挂登记条目照报，但不在用、未装载（修「登记 id 当槽号」读反）', () => {
  const ext = x1cPrinter().ams.find((x) => x.external);
  assert.ok(ext, '登记条目在场 → 外挂槽存在');
  assert.strictEqual(ext.externalPresent, true, 'X1C 固件拔盘后照报登记条目——externalPresent 在其上恒 true');
  assert.strictEqual(ext.active, false, '无装载 → 外挂不得标在用（旧实现 trayNow===255 恒误标）');
  assert.strictEqual(ext.extLoaded, false);
});

t('005 场景重放：PETG 单 + X1C 无装载帧（两路都不在挤出机=AMS 态）→ 只看 AMS，映射 AMS 2（007 实际打法）', () => {
  const p = x1cPrinter();
  const pool = candidateTrays(p);
  assert.ok(pool.some((x) => x.slot === 'AMS 2' && x.type === 'PETG') && pool.some((x) => x.slot === 'AMS 3'), 'AMS 槽应进池：' + slots(pool).join(' | '));
  assert.ok(!pool.some((x) => x.external), 'AMS 态下外挂登记条目不进池（绝不混池）：' + slots(pool).join(' | '));
  assert.deepStrictEqual(map(p, 'PETG', '#161616'), [{ ams_id: 0, slot_id: 2 }], '黑色 PETG 落 AMS 2（台账 007 实际映射）');
  assert.strictEqual(materialCover(p, ['PETG']).ok, true, '提单初审不再拦 PETG');
});

t('006 场景重放：AMS 态下 PETG-CF 单拒收转人工（外挂登记条目不进池，不再白跑没接的外挂）', () => {
  const p = x1cPrinter();
  assert.throws(() => map(p, 'PETG-CF', '#161616'), /PETG-CF/, 'AMS 态无 CF 槽 → 拒收');
  assert.strictEqual(materialCover(p, ['PETG-CF']).ok, false, '初审即拦');
});

t('外挂料滞留挤出机（tray_now=254；12-15/19/21 CF 单打完后的机器态）：外挂态——只看外挂、外挂标在用', () => {
  const p = x1cPrinter(254);
  const ext = p.ams.find((x) => x.external);
  assert.strictEqual(ext.active, true, '外挂料在挤出机里 → 在用（旧实现反而标 false）');
  assert.strictEqual(ext.extLoaded, true);
  const pool = candidateTrays(p);
  assert.deepStrictEqual(pool.map((x) => x.slot), ['外挂料盘'], '单料道被外挂占 → 池只留外挂');
  assert.deepStrictEqual(map(p, 'PETG-CF', '#161616'), [{ ams_id: 255, slot_id: 0 }]);
  assert.strictEqual(materialCover(p, ['PETG']).ok, false, 'AMS 被占——PETG 单此态下仍拦（物理事实不变）');
});

t('AMS 槽料在机（tray_now=2，打印中帧）：AMS 态——只看 AMS，AMS 2 标在用、外挂不在用也不在池', () => {
  const p = x1cPrinter(2);
  assert.strictEqual(p.ams.find((x) => x.slot === 'AMS 2').active, true);
  assert.strictEqual(p.ams.find((x) => x.external).active, false);
  const pool = candidateTrays(p);
  assert.ok(pool.some((x) => x.slot === 'AMS 1') && !pool.some((x) => x.external), 'AMS 态不混池：' + slots(pool).join(' | '));
});

t('二态决策表（曼波 12 月时间线全覆盖）：两路都不在挤出机/AMS 料在机=AMS 态；外挂料在挤出机=外挂态', () => {
  const owner = (trayNow) => { const pool = candidateTrays(x1cPrinter(trayNow)); return pool.some((x) => x.external) ? 'ext' : 'ams'; };
  assert.deepStrictEqual([[255, owner(255)], [2, owner(2)], [254, owner(254)]], [[255, 'ams'], [2, 'ams'], [254, 'ext']]);
  // 对应实况：12-05~12-14 空闲帧 PETG 单走 AMS ✓；12-15/19/21 CF 单外挂料滞留走外挂 ✓；
  //           12-22 009 与 12-25 006（曼波已拔外挂、无装载）CF 单在 AMS 态下应拒收而不是白跑
});

t('纯外挂机（A1mini/P1S 形态，无 AMS 槽）：无装载不受二态影响，外挂槽照常可选', () => {
  const a1 = { name: 'A1mini', stateStale: false, nozzles: [{ id: 0 }], ams: [{ slot: '外部料架', type: 'PLA', colorHex: 'FFFFFF', external: true, extLoaded: false, amsId: 254, trayId: 0 }] };
  const pool = candidateTrays(a1);
  assert.deepStrictEqual(pool.map((x) => x.slot), ['外部料架'], '没有 AMS 可看 → 仍只看外挂');
  assert.deepStrictEqual(map(a1, 'PLA', '#FFFFFF'), [{ ams_id: 254, slot_id: 0 }]);
});

t('006 断料后（spoolUnavailable 登记）+ 无装载帧：池=AMS、CF 单拒收（v203 预拦不回归）', () => {
  const spool = require('../src/services/spoolUnavailable');
  try {
    spool.mark('X1C', '外挂料盘耗材用尽', '07FF-2000-0002-0002');
    const p = x1cPrinter();
    const pool = candidateTrays(p);
    assert.ok(!pool.some((x) => x.external), '登记期内外挂不进池：' + slots(pool).join(' | '));
    assert.ok(pool.some((x) => x.slot === 'AMS 2'), 'AMS 照常可选');
    assert.throws(() => map(p, 'PETG-CF', '#161616'), /PETG-CF/, 'CF 无槽 → 拒收（转人工，不再白跑外挂）');
  } finally { spool.clear('X1C'); }
});

t('外挂断料登记 + 外挂料仍在挤出机（tray_now=254）：v203 退回 AMS（「装完料/换 AMS 打印」路径）', () => {
  const spool = require('../src/services/spoolUnavailable');
  try {
    spool.mark('X1C', '外挂料盘耗材用尽', '07FF-2000-0002-0002');
    const pool = candidateTrays(x1cPrinter(254));
    assert.ok(pool.some((x) => x.slot === 'AMS 2') && !pool.some((x) => x.external), '断料登记压过外挂态：' + slots(pool).join(' | '));
  } finally { spool.clear('X1C'); }
});

t('H2D 实拍帧（双外挂登记位，tray_now=255，无 device 域）：双喷嘴不互斥——全池（归属未知不剔除），两位都不标在用', () => {
  const c = mkClient(H2D_PRINT_IDLE);
  const trays = c.getAmsTrays();
  const ext = trays.filter((x) => x.external);
  // v223：无 device 域时归属未知（extAttached=undefined）不剔除；命名退登记 id（事实，不臆造方位）
  assert.deepStrictEqual(ext.map((x) => `${x.slot}:${x.active}`), ['外挂料盘 254:false', '外挂料盘 255:false'], '无装载 → 两位都不在用（旧实现右位恒误标）');
  const pool = candidateTrays({ name: 'H2D', nozzles: [{ id: 0 }, { id: 1 }], ams: trays });
  assert.strictEqual(pool.length, trays.length, '双喷嘴全池：' + slots(pool).join(' | '));
});

t('台账时间线回放（material-ledger 12 月实测）：在用标记与机器装载态同向', () => {
  // 台账旧标记 = (tray_now === 255)：12-05~12-14 空闲帧全标「外挂在用」，12-15/19/21 CF 单
  // 决策帧（外挂料滞留）反标「没在用」。新实现对同一组 tray_now 必须给出相反且正确的结果。
  for (const [now, expectActive] of [[255, false], [254, true], [2, false], [undefined, false]]) {
    const ext = x1cPrinter(now).ams.find((x) => x.external);
    assert.strictEqual(ext.active, expectActive, `tray_now=${now}`);
  }
});

t('v222b 本单料路判定 taskFeedChannel：外挂位=ext / 全 AMS=ams / 无映射=unknown', () => {
  assert.strictEqual(pure.taskFeedChannel([{ ams_id: 255, slot_id: 0 }]), 'ext', 'X1C 外挂登记位 255');
  assert.strictEqual(pure.taskFeedChannel([{ ams_id: 254, slot_id: 0 }]), 'ext', '老世代外挂 254 / H2D 左外挂登记位');
  assert.strictEqual(pure.taskFeedChannel([{ ams_id: 0, slot_id: 2 }]), 'ams', 'X1C 007 从 AMS 2');
  assert.strictEqual(pure.taskFeedChannel([{ ams_id: 0, slot_id: 1 }, { ams_id: 0, slot_id: 2 }]), 'ams', '多挤出机全走 AMS');
  assert.strictEqual(pure.taskFeedChannel([]), 'unknown', '无映射（机端直打）');
  assert.strictEqual(pure.taskFeedChannel(undefined), 'unknown');
  assert.strictEqual(pure.taskFeedChannel(null), 'unknown');
});

t('v222b 断料暂停播报改写 amsSpentPauseNote：仅「断料码 + 本单走 AMS」改写，其余一律用码表原文', () => {
  const note = pure.amsSpentPauseNote(true, 'ams');
  assert.ok(note, '断料码 + 本单走 AMS → 改写');
  assert.ok(/本单映射走 AMS 供料/.test(note.reasonSuffix) && /两路共用/.test(note.reasonSuffix), '原因说明点明本单走 AMS 与两路共用');
  assert.ok(/AMS 到工具头的料管/.test(note.action) && /不是外挂盘/.test(note.action), '动作指向 AMS 料管');
  assert.strictEqual(pure.amsSpentPauseNote(true, 'ext'), null, '本单走外挂 → 码表原文（检查外挂盘是对的）');
  assert.strictEqual(pure.amsSpentPauseNote(true, 'unknown'), null, '机端直打通道未知 → 不改写');
  assert.strictEqual(pure.amsSpentPauseNote(false, 'ams'), null, '非断料码（如堵料）→ 不改写');
});

t('v222b 断料暂停：播报与登记都按本单料路判方向——走 AMS 的单不拉黑外挂（静态锚）', () => {
  const disp = fs.readFileSync(path.join(__dirname, '../src/services/dispatcher.js'), 'utf8');
  assert.ok(/taskFeedChannel,\r?\n\s+amsSpentPauseNote,\r?\n\s+parseHexColor,/.test(disp), 'taskFeedChannel / amsSpentPauseNote 必须从 pure 解构导入');
  const pausedAt = disp.indexOf("if (event === 'paused') {");
  assert.ok(pausedAt > 0, 'paused 分支定位');
  const seg = disp.slice(pausedAt, pausedAt + 7000);
  const feedAt = seg.indexOf('feed = taskFeedChannel(task && task.amsMapping2);');
  const reportAt = seg.indexOf('`机端自动暂停：${reasonLine}');
  const markGateAt = seg.indexOf('if (spoolCode) {');
  const markAt = seg.indexOf('.mark(printer.name');
  assert.ok(feedAt > 0, '断料码与本单料路判定的接线在位');
  assert.ok(feedAt < reportAt, '先判本单料路再播报（播报要带通道说明）');
  assert.ok(reportAt > 0 && markGateAt > reportAt && markAt > markGateAt, '登记在播报之后且受断料码闸约束（顺序）');
  assert.ok(seg.includes('const pauseNote = amsSpentPauseNote(spoolCode, feed);'), '走 AMS 的断料播报改写接线在位');
  assert.ok(seg.includes('reasonLine += pauseNote.reasonSuffix;') && seg.includes('actionLine = pauseNote.action;'), '改写落到播报文案与动作');
  assert.ok(seg.slice(markGateAt, markAt).includes("if (feed === 'ams') {"), '走 AMS 的单走不登记分支');
  assert.ok(/\} else \{\s+require\('\.\/spoolUnavailable'\)\.mark\(/.test(seg), '只有非 AMS 料路才 mark 外挂');
  // task 必须先于使用点定义（paused 分支在 jobEvent handler 内，task 取自 printing Map）
  const taskDefAt = disp.indexOf('const task = this.printing.get(printer.id);');
  assert.ok(taskDefAt > 0 && taskDefAt < pausedAt, 'task 定义在 paused 分支之前');
  // v211 锚不变：全码声明后紧跟 rawCode（fullCode 优先于旧 rawCode 兜底）
  const at = disp.indexOf('const fullCodeText');
  assert.ok(at > 0 && disp.slice(at, at + 400).includes('fullCodeText || hmsCode'), '全码优先于旧 rawCode 兜底');
});

t('静态锚：单喷嘴机二态二选一（外挂料在挤出机=外挂态，其余=AMS 态），旧「登记条目在场=只看外挂」与中间版「无装载=全池」均绝迹', () => {
  const pureSrc = fs.readFileSync(path.join(__dirname, '../src/services/dispatch/pure.js'), 'utf8');
  assert.ok(pureSrc.includes("if (!singleNozzle || !extTrays.length || !amsTrays.length) return all;"), '不适用二选一的形态（双喷嘴/纯外挂/无外挂）走全池');
  assert.ok(pureSrc.includes("return extTrays.some((t) => t.extLoaded === true) ? extTrays : amsTrays;"), '二态判据=机器装载态（extLoaded），无装载归 AMS');
  assert.ok(!pureSrc.includes('singleNozzle && extTrays.length ? extTrays : all'), 'v182 登记态互斥已退役');
  assert.ok(!pureSrc.includes('singleNozzle && extLoaded ? extTrays : all'), 'v222 中间版「无装载=全池」已退役（曼波 12-27：两路都不在挤出机等效于接入 AMS）');
  const cli = fs.readFileSync(path.join(__dirname, '../src/printer/client.js'), 'utf8');
  assert.ok(cli.includes("active: virCount === 1 ? extLoaded : (vid !== 255 && trayNow === vid),"), '在用标记读装载态');
  assert.ok(!cli.includes('active: trayNow === vid,'), '旧「登记 id 当槽号」已退役');
  assert.ok(cli.includes("trayNowN >= 253 && trayNowN !== 255"), '255=无装载 不落外挂区间');
});

console.log(`\n— v222 料路由机器自己识别：${pass} 通过 / ${fail} 失败 —`);
process.exit(fail ? 1 : 0);
