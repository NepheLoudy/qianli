/**
 * v155 复合件实体配对单测：plate_1.json 实体清单提取 + 名称直配 + 几何签名兜底
 * 背景：切片复合 3mf 的 3dmodel.model 是空壳（R20261128-002 实证），实体↔源文件
 * 的权威对应在切片器内嵌的 Metadata/plate_1.json（实体名=源文件名）。
 * 用法：node test/plate-pairing-test.js
 */
const assert = require('assert');
const AdmZip = require('adm-zip');
const { matchByName, matchSliceSources, normalizeModelName, distance, signature } = require('../src/services/multiModelMatch');
const { parseSliceObjects } = require('../src/services/modelFeatures');

let pass = 0, fail = 0;
function check(name, fn) { try { fn(); pass++; console.log('✓ ' + name); } catch (e) { fail++; console.error('✗ ' + name + ' — ' + e.message); } }

function synthSlice3mf(objects, extra) {
  const zip = new AdmZip();
  zip.addFile('Metadata/plate_1.json', Buffer.from(JSON.stringify({ bbox_objects: objects })));
  for (const [name, content] of Object.entries(extra || {})) zip.addFile(name, Buffer.from(content));
  return zip.toBuffer();
}

check('parseSliceObjects：同名实例聚合 instanceCount + bbox/area 正确', () => {
  const buf = synthSlice3mf([
    { area: 100, bbox: [10, 10, 20, 20], id: 617, name: 'a.step' },
    { area: 100, bbox: [30, 10, 40, 20], id: 618, name: 'a.step' },
    { area: 64, bbox: [50, 10, 58, 18], id: 619, name: 'b.step' },
  ]);
  const objs = parseSliceObjects(buf);
  assert.strictEqual(objs.length, 2, '同名实例应聚合');
  const a = objs.find((o) => o.name === 'a.step');
  assert.strictEqual(a.instanceCount, 2);
  assert.deepStrictEqual(a.bbox, { x: 10, y: 10 });
  assert.strictEqual(a.areaCm2, 1, '100mm² = 1cm²');
  assert.deepStrictEqual(a.sliceIds, [617, 618]);
});

check('parseSliceObjects：非切片产物/坏 zip 返回空数组（不抛）', () => {
  const zip = new AdmZip();
  zip.addFile('3D/3dmodel.model', Buffer.from('<xml/>'));
  assert.deepStrictEqual(parseSliceObjects(zip.toBuffer()), []);
  assert.deepStrictEqual(parseSliceObjects(Buffer.from('not a zip')), []);
});

check('parseSliceObjects：缺名实体给 object_<id> 兜底名', () => {
  const buf = synthSlice3mf([{ area: 9, bbox: [0, 0, 3, 3], id: 42 }]);
  const objs = parseSliceObjects(buf);
  assert.strictEqual(objs.length, 1);
  assert.strictEqual(objs[0].name, 'object_42');
  assert.strictEqual(objs[0].instanceCount, 1);
});

check('matchByName：唯一同名直配；basename/大小写归一', () => {
  const objs = [{ name: '6.2 10 8.step' }, { name: '6.2 10 7.step' }];
  const models = [{ name: 'D:\\cad\\6.2 10 7.STEP' }, { name: '/up/6.2 10 8.step' }];
  const pairs = matchByName(objs, models);
  assert.strictEqual(pairs.length, 2);
  const bySlice = new Map(pairs.map((p) => [p.sliceIdx, p.modelIdx]));
  assert.strictEqual(bySlice.get(0), 1, '8.step ↔ 模型1');
  assert.strictEqual(bySlice.get(1), 0, '7.step ↔ 模型0');
  assert.ok(pairs.every((p) => p.byName && !p.lowConfidence && p.distance === 0));
});

check('matchByName：同名歧义（两源文件同名）不硬配——留给几何兜底', () => {
  const objs = [{ name: 'x.step' }];
  const models = [{ name: 'v1/x.step' }, { name: 'v2/x.step' }];
  assert.strictEqual(matchByName(objs, models).length, 0);
});

check('matchSliceSources：名称直配 + 剩余几何兜底混合', () => {
  const objs = [
    { name: 'known.step', bbox: { x: 10, y: 10 }, areaCm2: 1 }, // 名称可配（plate 形态无 Z）
    { name: 'object_9', bboxVolCm3: 5.4, triangles: 300, holeCount: 0, overhangSeverePct: 4 }, // 只能几何配
  ];
  const models = [
    { name: 'known.step', bboxVolCm3: 1.0, triangles: 10, holeCount: 0, overhangSeverePct: 0 },
    { name: 'other.stl', bboxVolCm3: 5.4, triangles: 300, holeCount: 0, overhangSeverePct: 4 },
  ];
  const r = matchSliceSources(objs, models);
  assert.strictEqual(r.pairs.length, 2);
  assert.strictEqual(r.byNameCount, 1);
  const bySlice = new Map(r.pairs.map((p) => [p.sliceIdx, p.modelIdx]));
  assert.strictEqual(bySlice.get(0), 0, 'known 名称直配（几何上其实更像 other——名称优先级更高）');
  assert.strictEqual(bySlice.get(1), 1, 'mystery 几何兜底配 other');
  assert.strictEqual(r.pairs.find((p) => p.sliceIdx === 0).byName, true);
  assert.strictEqual(r.pairs.find((p) => p.sliceIdx === 1).byName, false);
});

check('matchSliceSources：002 实案形态（盘上 2 名 ×2 实例 ↔ 2 源件）全直配', () => {
  const objs = [
    { name: '6.2 10 8.step', instanceCount: 2, bbox: { x: 10, y: 10 }, areaCm2: 1 },
    { name: '6.2 10 7.step', instanceCount: 2, bbox: { x: 10, y: 10 }, areaCm2: 1 },
  ];
  const models = [{ name: '6.2 10 7.step', bboxVolCm3: 2 }, { name: '6.2 10 8.step', bboxVolCm3: 2 }];
  const r = matchSliceSources(objs, models);
  assert.strictEqual(r.pairs.length, 2);
  assert.strictEqual(r.byNameCount, 2);
  assert.strictEqual(r.unpairedModels.length, 0);
});

check('trianglesKnown=false：距离只由体积决定（v155 plate 实体侧扩展 v83 语义）', () => {
  const plateSig = signature(2, 0, 0, 0, { trianglesKnown: false, holesKnown: false, overhangKnown: false });
  const bigTri = signature(2, 90000, 0, 0);
  const smallTri = signature(2, 10, 0, 0);
  assert.ok(Math.abs(distance(plateSig, bigTri) - distance(plateSig, smallTri)) < 1e-9,
    'plate 实体无三角数——不应惩罚网格密/疏模型');
});

check('normalizeModelName：basename + trim + 小写', () => {
  assert.strictEqual(normalizeModelName('/a/b/CaSe.STEP'), 'case.step');
  assert.strictEqual(normalizeModelName('D:\\x\\y.stl'), 'y.stl');
  assert.strictEqual(normalizeModelName('  '), '');
});

console.log(`\n复合件实体配对单测: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
