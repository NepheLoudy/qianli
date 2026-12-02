/**
 * 几何 DNA 单测（v83 回归）：带孔实例（holesFeature.circles 非空）不再 TypeError、
 * 22 维向量产出——旧版孔实例 map 丢 c/n，⑧ 最小孔周壁段必炸、整个 DNA 被
 * modelFeatures 的 catch 降级为无（带孔件的 DNA 从 v68 起一直是坏的）
 * 用法：node test/geometry-dna-test.js
 */
const assert = require('assert');
const { computeDNA } = require('../src/services/geometryDNA');

let pass = 0, fail = 0;
function check(name, fn) { try { fn(); pass++; console.log('✓ ' + name); } catch (e) { fail++; console.error('✗ ' + name + ' — ' + e.message); } }

/** 立方体网格（12 三角，中心在原点） */
function cubeMesh(size = 20) {
  const h = size / 2;
  const v = [
    [-h, -h, -h], [h, -h, -h], [h, h, -h], [-h, h, -h],
    [-h, -h, h], [h, -h, h], [h, h, h], [-h, h, h],
  ];
  const quads = [
    [0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4], [2, 3, 7, 6], [1, 2, 6, 5], [3, 0, 4, 7],
  ];
  const positions = [];
  for (const p of v) positions.push(p[0], p[1], p[2]);
  const faces = [];
  for (const q of quads) faces.push(q[0], q[1], q[2], q[0], q[2], q[3]);
  return { positions: Float64Array.from(positions), faces: Uint32Array.from(faces), triangles: faces.length / 3 };
}

check('带孔实例：computeDNA 不抛错且 22 维向量全有限（v83 回归）', () => {
  const mesh = cubeMesh(20);
  const holesFeature = { circles: [{ c: [0, 0, 10], n: [0, 0, 1], r: 3 }] };
  const dna = computeDNA(mesh, holesFeature);
  assert.ok(dna && Array.isArray(dna.vector), '应产出 DNA 向量');
  assert.strictEqual(dna.vector.length, 22, 'v79 扩维后 22 维');
  dna.vector.forEach((v, i) => {
    assert.ok(v == null || Number.isFinite(Number(v)), `第 ${i} 维应有限，实得 ${v}`);
  });
});

check('无孔网格：DNA 照常产出（孔相关维度空值不炸）', () => {
  const dna = computeDNA(cubeMesh(15), null);
  assert.ok(Array.isArray(dna.vector) && dna.vector.length === 22);
});

// ============ v158b T1 修复锚：非流形边计数恢复（3 面共边不再被误判闭合） ============
check('非流形网格（两四面体共享公共面）：openMesh=true（修复前恒闭合）', () => {
  // 两个四面体共享一个公共面（顶点 0/1/2 共用，Tet-A 用 3、Tet-B 用 4）：
  // 公共面三条边各有 3 个面共边（非流形），旧截断 push 使 nonManifoldEdges 恒 0
  const positions = [
    0, 0, 0, 10, 0, 0, 0, 10, 0, // 0,1,2 公共面
    0, 0, 10, // 3 Tet-A 顶点
    0, 0, -10, // 4 Tet-B 顶点
  ];
  const faces = [
    // Tet-A（顶点 0,1,2,3）：外向
    0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3,
    // Tet-B（顶点 0,1,2,4）：公共面 0,1,2 与 Tet-A 反向共享
    0, 1, 2, 1, 4, 2, 2, 4, 0, 0, 4, 1,
  ];
  const mesh = { positions: Float64Array.from(positions), faces: Uint32Array.from(faces), triangles: faces.length / 3 };
  const { analyzeMesh } = require('../src/services/modelFeatures');
  const f = analyzeMesh(mesh);
  assert.ok(f && f.ok, 'analyzeMesh 应成功');
  assert.strictEqual(f.holes.openMesh, true, `非流形网格被误判闭合（openMesh=${f.holes && f.holes.openMesh}）——修复未生效`);
});

check('正常闭合立方体：openMesh=false（修复不误伤流形网格）', () => {
  function cubeMesh(size = 20) {
    const h = size / 2;
    const v = [
      [-h, -h, -h], [h, -h, -h], [h, h, -h], [-h, h, -h],
      [-h, -h, h], [h, -h, h], [h, h, h], [-h, h, h],
    ];
    const quads = [
      [0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4], [2, 3, 7, 6], [1, 2, 6, 5], [3, 0, 4, 7],
    ];
    const positions = [];
    for (const p of v) positions.push(p[0], p[1], p[2]);
    const faces = [];
    for (const q of quads) faces.push(q[0], q[1], q[2], q[0], q[2], q[3]);
    return { positions: Float64Array.from(positions), faces: Uint32Array.from(faces), triangles: faces.length / 3 };
  }
  const { analyzeMesh } = require('../src/services/modelFeatures');
  const f = analyzeMesh(cubeMesh(20));
  assert.strictEqual(f.holes.openMesh, false, `流形立方体被误判开网格（openMesh=${f.holes && f.holes.openMesh}）`);
});

console.log(`\n几何 DNA 单测: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
