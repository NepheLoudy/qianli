/**
 * v212 耗材隔离底层闸（曼波裁决「PETG-CF 与 PETG 完全异类，耗材隔离是底层不变量，
 * 不论什么情况都不该乱打」）：
 *
 * 实案 R20261223-003（12-23 H2D）：文件 extruder_ams_count=["1#0|4#0","1#0|4#1"]
 * （第二喷头绑外挂组#1，该外挂装 PETG-CF）→ 固件按绑定从外挂喂料打废——开打帧
 * ams_mapping（AMS 域槽位）压不住外挂域绑定。历史全部成功件=各喷头统一绑 #0。
 *
 * 三层落地：
 *   ① slicerExtract 提取 extruder_ams_count（文件→meta）
 *   ② 提交口 fail-fast（reservations.js 400 + 清理上传）
 *   ③ 分发口 fail-closed（dispatcher.js noRetry 抛错，兜底提交时未提取的老单）
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const checks = [];
function check(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => { checks.push(`✓ ${name}`); })
    .catch((e) => { checks.push(`✗ ${name} — ${e.message}`); });
}

(async () => {
  const { extruderBindingConflict } = require('../src/services/dispatch/pure');

  await check('行为：003 实案签名（非统一绑定）→ conflict=true，groups 抽取正确', () => {
    const r = extruderBindingConflict(['1#0|4#0', '1#0|4#1']);
    assert.ok(r && r.conflict === true, '应判冲突');
    assert.deepStrictEqual(r.groups.sort(), ['0', '1'], 'groups=' + JSON.stringify(r.groups));
  });

  await check('行为：统一绑定（历史成功件形态 + C5P 档同款）→ 放行', () => {
    assert.strictEqual(extruderBindingConflict(['1#0|4#0', '1#0|4#0']).conflict, false, 'H2D 历史成功件形态');
    assert.strictEqual(extruderBindingConflict(['1#0|4#0', '1#0|4#0', '1#0|4#0']).conflict, false, '三喷头统一同放行');
  });

  await check('边界：无绑定表/单喷头/无外挂段 → 不判定（null）', () => {
    assert.strictEqual(extruderBindingConflict(null), null);
    assert.strictEqual(extruderBindingConflict(undefined), null);
    assert.strictEqual(extruderBindingConflict([]), null);
    assert.strictEqual(extruderBindingConflict(['1#0|4#0']), null, '单喷头无分歧可言');
    assert.strictEqual(extruderBindingConflict(['1#0', '1#0']), null, '无外挂段不参与');
  });

  await check('行为：混合形态（一个喷头无外挂段+两个有且不一致）→ 判冲突', () => {
    const r = extruderBindingConflict(['1#0|4#0', '1#0', '1#0|4#2']);
    assert.ok(r && r.conflict === true, '有分歧即拦');
    assert.deepStrictEqual(r.groups.sort(), ['0', '2']);
  });

  await check('静态锚：提取层 extruderAmsCount 在位（extractor + 两处闸 + 随单入档）', () => {
    const ext = fs.readFileSync(path.join(__dirname, '../src/services/slicerExtract.js'), 'utf8');
    assert.ok(ext.includes('extruderAmsCount'), '提取字段在位');
    assert.ok(ext.includes('raw.extruder_ams_count'), '读 project_settings 在位');
    const sub = fs.readFileSync(path.join(__dirname, '../src/routes/reservations.js'), 'utf8');
    assert.ok(sub.includes('extruderBindingConflict(extracted.extruderAmsCount)'), '提交口闸在位');
    assert.ok(sub.includes('extruderAmsCount: extracted.extruderAmsCount || null'), '随单入档在位');
    const disp = fs.readFileSync(path.join(__dirname, '../src/services/dispatcher.js'), 'utf8');
    assert.ok(disp.includes('extruderBindingConflict(fileMeta && fileMeta.extruderAmsCount)'), '分发口闸在位（老单兜底）');
    assert.ok(disp.includes('noRetry = true'), '确定性失败不重排');
  });

  await check('静态锚：闸的文案必须可执行（引导重切+点明异类语义）', () => {
    const disp = fs.readFileSync(path.join(__dirname, '../src/services/dispatcher.js'), 'utf8');
    const sub = fs.readFileSync(path.join(__dirname, '../src/routes/reservations.js'), 'utf8');
    assert.ok(disp.includes('完全异类'), '分发口文案点明异类语义');
    assert.ok(sub.includes('完全异类'), '提交口文案点明异类语义');
    assert.ok(sub.includes('重新切片提交'), '提交口给重切指引');
  });

  await check('回归：materialMatch 的 v161 CF 互斥闸仍在（PETG↔PETG-CF 双向 false）', () => {
    const { materialMatch } = require('../src/services/dispatch/pure');
    assert.strictEqual(materialMatch('PETG', 'PETG-CF'), false, 'PETG 拒 CF');
    assert.strictEqual(materialMatch('PETG-CF', 'PETG'), false, 'CF 拒 PETG（对称）');
    assert.strictEqual(materialMatch('PETG', 'PETG'), 'exact', '同料 exact');
    assert.strictEqual(materialMatch('PLA', 'PLA'), 'exact', '非 CF 族不受影响');
  });

  console.log(`\nv212 耗材隔离底层闸: ${checks.filter((c) => c.startsWith('✓')).length} 通过 / ${checks.filter((c) => c.startsWith('✗')).length} 失败 —`);
  for (const c of checks) console.log('  ' + c);
  if (checks.some((c) => c.startsWith('✗'))) process.exit(1);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
