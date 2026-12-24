/**
 * v218 细网格亮物体检测器（白环 P0 判定层根治，曼波令「细网格物体检测」）：
 * 生产函数 fineObjectScan 打**真实事故照片**——12-23 H2D 白环压件实案的三帧：
 *   accept-white-ring-1240.jpg（判空照：白环在板，当时被判空→件上打件）
 *   base-complete-white-ring-1239.jpg（被污染参照：同款白环）
 *   true-empty-1202-baseline.jpg（12-02 真空板基准=干净参照）
 * 判别式：细网格 16×12，Δ≥30 的块 ≥6 且外接框 ≤35% 格面积 = 紧凑亮簇=物体。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');

// 隔离：manager 0 台 + 快照目录走临时（baselinePath 读 PRINTER_SNAPSHOTS_DIR）
process.env.PLAZA_BITABLE_TABLE_ID = '';
process.env.PRINTER_HOSTS = '';
const TMP_SNAP = path.join(os.tmpdir(), 'v218-snap-' + Date.now());
process.env.PRINTER_SNAPSHOTS_DIR = TMP_SNAP;

const { fineObjectScan } = require('../src/services/visualEvidence');

const FIX = path.join(__dirname, 'fixtures/replay/H2D');
const checks = [];
function check(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => { checks.push(`✓ ${name}`); })
    .catch((e) => { checks.push(`✗ ${name} — ${e.message}`); });
}

(async () => {
  // 基准目录布置：真空板帧作为 H2D 的 standard-empty（真值参照）
  fs.mkdirSync(path.join(TMP_SNAP, 'H2D测试机'), { recursive: true });
  fs.copyFileSync(path.join(FIX, 'true-empty-1202-baseline.jpg'), path.join(TMP_SNAP, 'H2D测试机', 'standard-empty.jpg'));

  await check('行为：白环帧 vs 真空板基准 → 检出紧凑亮簇（12 块/8% 覆盖，实案数值）', async () => {
    const r = await fineObjectScan('H2D测试机', path.join(FIX, 'accept-white-ring-1240.jpg'));
    assert.ok(r, '返回判定对象');
    assert.strictEqual(r.hit, true, 'hit=' + JSON.stringify(r));
    assert.ok(r.blocks >= 6, '亮块数=' + r.blocks);
    assert.ok(r.coverage <= 0.35, 'coverage=' + r.coverage);
  });

  await check('行为：被污染参照帧（同款白环）vs 真空板 → 同样检出（v216 守卫的回溯验证）', async () => {
    const r = await fineObjectScan('H2D测试机', path.join(FIX, 'base-complete-white-ring-1239.jpg'));
    assert.ok(r && r.hit === true, '污染参照帧必须被检出');
  });

  await check('行为：真空板帧 vs 自身 → 不判物体（无假阳性）', async () => {
    const r = await fineObjectScan('H2D测试机', path.join(FIX, 'true-empty-1202-baseline.jpg'));
    assert.ok(r && r.hit === false, '同帧对照必须 hit=false：' + JSON.stringify(r));
  });

  await check('边界：基准文件缺失 → 返回 null（V2 模式上游 fail-closed，不误判）', async () => {
    const r = await fineObjectScan('不存在的机', path.join(FIX, 'true-empty-1202-baseline.jpg'));
    assert.strictEqual(r, null, '无基准应返回 null');
  });

  await check('静态锚：判空否决接线在位（细网格 hit → 判空封锁转人工）', () => {
    const ve = fs.readFileSync(path.join(__dirname, '../src/services/visualEvidence.js'), 'utf8');
    assert.ok(ve.includes('await fineObjectScan(printerName, jpegPath)'), 'analyzeBedPlate 内接线在位');
    assert.ok(ve.includes('细网格亮物体否决判空'), '否决文案在位');
    assert.ok(ve.includes('VISUAL_FINE_OBJ_DELTA'), '阈值 env 可调');
  });

  try { fs.rmSync(TMP_SNAP, { recursive: true, force: true }); } catch { /* 清理 */ }
  console.log(`\nv218 细网格检测器: ${checks.filter((c) => c.startsWith('✓')).length} 通过 / ${checks.filter((c) => c.startsWith('✗')).length} 失败 —`);
  for (const c of checks) console.log('  ' + c);
  if (checks.some((c) => c.startsWith('✗'))) process.exit(1);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
