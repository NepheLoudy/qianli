'use strict';
/* v230 P0 12-29 X1C 压件事故防线：本征判空与基准差分互证（曼波「x1c 的视觉模块没拦住现在板子上有件开打了」）
   事故链：R20261228-001 长件打完床降相机视野外（帧里只有舱壁/床底框）→ 本征核心区扫到空舱壁
   E15=0/亮块=0 判「板面干净」+ locatePlateRegion 把大面积舱壁误当热床（lowBed=false）→ cautious
   二连放行 → R003 压着 R001 的件开打。旧 X1C standard-empty 基准本身也是低床无板帧，差分同判空。
   修：①本征判空必须与基准差分互证——差分明确有件/板面异常/否决 → veto='diff-conflict' 闸保持；
   ②X1C 基准换回正常可见板面空板帧（14:12 发单前）。 */
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.PRINTER_SNAPSHOTS_DIR = path.join(os.tmpdir(), 'v230-snap-' + process.pid);
process.env.VISUAL_INTRINSIC_ROWS_X1C = '6-9';
process.env.VISUAL_INTRINSIC_COLS_X1C = '4-13';
process.env.VISUAL_LOWBED_ROI = '0.30';

const assert = require('assert');
const ve = require('../src/services/visualEvidence');

const VISIBLE = path.join(__dirname, 'fixtures/replay/v230/x1c-plate-visible-empty.jpg');
const LOWBED = path.join(__dirname, 'fixtures/replay/v230/x1c-lowbed-no-plate.jpg');

let pass = 0, fail = 0;
const t = async (name, fn) => {
  try { await fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + '  ← ' + e.message); }
};

(async () => {
  console.log('— v230 P0 X1C 本征判空 × 基准差分互证 —');
  // 安装可见板面空板帧作为 X1C 基准（同生产 14:12 修复口径）
  const d = path.join(process.env.PRINTER_SNAPSHOTS_DIR, 'X1C');
  fs.mkdirSync(d, { recursive: true });
  fs.copyFileSync(VISIBLE, path.join(d, 'standard-empty.jpg'));

  await t('可见板面空板帧：差分一致 → 判空非否决', async () => {
    const v = await ve.analyzeBedPlate('X1C', VISIBLE);
    assert.strictEqual(v.empty, true, '应判空');
    assert.ok(!v.veto, '无否决');
    assert.notStrictEqual(v.veto, 'diff-conflict');
  });

  await t('床降出画面帧（本征 E15=0 但差分板面异常）→ diff-conflict 否决，不得判空放行', async () => {
    const v = await ve.analyzeBedPlate('X1C', LOWBED);
    assert.strictEqual(v.empty, false, '不得为 empty=true');
    assert.strictEqual(v.veto, 'diff-conflict', '带 diff-conflict 否决标记');
    assert.strictEqual(v.cautious, false, '不进 cautious 连判链');
    assert.strictEqual(v.lowBed, true, '带 lowBed=true 触发 _recheckWithLift 升板复审（远离喷嘴方向）');
    assert.ok(/本征判空与基准差分冲突/.test(v.note), 'note 说明冲突');
  });

  await t('静态锚：visualEvidence 互证守卫 + acceptance 否决文案', () => {
    const src = fs.readFileSync(path.join(__dirname, '../src/services/visualEvidence.js'), 'utf8');
    assert.ok(src.includes("veto: diffV.veto || 'diff-conflict'"), 'visualEvidence diff-conflict 否决在位');
    assert.ok(src.includes('skipIntrinsic: true'), '差分互证走 skipIntrinsic 差分支');
    const acc = fs.readFileSync(path.join(__dirname, '../src/services/dispatch/acceptance.js'), 'utf8');
    assert.ok(acc.includes("verdict.veto === 'diff-conflict'"), 'acceptance 否决文案映射 diff-conflict');
  });

  console.log(`\n— v230 P0 X1C 本征判空 × 基准差分互证：${pass} 通过 / ${fail} 失败 —`);
  process.exit(fail ? 1 : 0);
})();
