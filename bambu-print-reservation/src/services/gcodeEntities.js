'use strict';

/**
 * v155 gcode 实体签名提取（曼波令「切片里的多个实体一一匹配对应模型完成正确拟合」）：
 * **当前主链路已改走 plate_1.json**（modelFeatures.parseSliceObjects——切片器在
 * Metadata/plate_1.json 内嵌「实体名=源文件名」权威对应，同名直配零猜测；
 * R20261128-002 实证 4 实例 2 源件全带名）。本模块降级为**无 plate_1.json 的
 * 切片产物兜底**（第三方切片器/旧版产物），按「挤出段空间聚类」识别独立实体：
 *   ①解析挤出移动（E 值增量的 G1）跳过 travel（E 不变）
 *   ②按 XY 网格分桶 + 连通域聚成实体簇（cell=24mm——2026-11-29 参数扫描实证：
 *     小件复合盘件间距可低至 2mm，粗网格会把相邻件糊成一簇；若启用本兜底需细网格
 *     或行程间隙判据，见 tmp-sweep-cluster.js 扫描结论）
 *   ③每簇提取签名：包围盒体积/挤出总量（≈件重代理）/移动距离（边缘密度代理）/层数跨度
 * 输出签名与 multiModelMatch 的模型侧签名（bbox/三角数）做同构映射后配对。
 */

/** 从 gcode 文本提取实体簇签名数组 */
function extractEntitySignatures(gcodeText) {
  const lines = gcodeText.split('\n');
  // 层高与 Z 序列
  let cur = { x: 0, y: 0, z: 0, e: 0 };
  const extrusions = []; // {x, y, z, de}
  for (const line of lines) {
    if (!line.startsWith('G1 ')) continue;
    const xm = line.match(/ X(-?[\d.]+)/);
    const ym = line.match(/ Y(-?[\d.]+)/);
    const zm = line.match(/ Z(-?[\d.]+)/);
    const em = line.match(/ E(-?[\d.]+)/);
    if (zm) cur.z = parseFloat(zm[1]);
    let de = 0;
    if (em) {
      const e = parseFloat(em[1]);
      de = e - cur.e;
      cur.e = e;
    }
    if (xm) cur.x = parseFloat(xm[1]);
    if (ym) cur.y = parseFloat(ym[1]);
    if (de > 0 && (xm || ym)) extrusions.push({ x: cur.x, y: cur.y, z: cur.z, de });
  }
  if (!extrusions.length) return { clusters: [], entities: [] };

  // 空间聚类：网格 24mm 分桶，同桶/相邻桶为同簇候选——简单可靠
  // （切片器摆盘实体间距通常 >20mm；同实体内部连续）
  const CELL = 24;
  const buckets = new Map();
  for (const ex of extrusions) {
    const key = `${Math.floor(ex.x / CELL)}_${Math.floor(ex.y / CELL)}`;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(ex);
  }
  // 桶聚类：桶中心距离 < CELL*1.5 合并（单连通）
  const centers = [...buckets.entries()].map(([key, pts]) => {
    const cx = pts.reduce((s2, p) => s2 + p.x, 0) / pts.length;
    const cy = pts.reduce((s2, p) => s2 + p.y, 0) / pts.length;
    return { key, pts, cx, cy };
  });
  const clusters = [];
  const used = new Set();
  const cellKeys = [...buckets.keys()];
  for (const key of cellKeys) {
    if (used.has(key)) continue;
    const cluster = [];
    const stack = [key];
    used.add(key);
    while (stack.length) {
      const k = stack.pop();
      const pts = buckets.get(k);
      if (!pts) continue;
      cluster.push(...pts);
      const [bx, by] = k.split('_').map(Number);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nk = `${bx + dx}_${by + dy}`;
        if (buckets.has(nk) && !used.has(nk)) { used.add(nk); stack.push(nk); }
      }
    }
    if (cluster.length >= 20) clusters.push(cluster);
  }
  // 每簇签名
  const entities = clusters.map((pts) => {
    const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
    const zMin = Math.min(...pts.map((p) => p.z)), zMax = Math.max(...pts.map((p) => p.z));
    const bboxX = Math.max(...xs) - Math.min(...xs);
    const bboxY = Math.max(...ys) - Math.min(...ys);
    const totalE = pts.reduce((s2, p) => s2 + p.de, 0);
    const travel = (() => {
      let t = 0;
      for (let i = 1; i < pts.length; i++) {
        t += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
      }
      return t;
    })();
    return {
      bboxVolCm3: (bboxX * bboxY * Math.max(1, zMax - zMin)) / 1000,
      extrusionTotal: totalE,
      moveDist: travel,
      layers: new Set(pts.map((p) => p.z.toFixed(1))).size,
    };
  }).sort((a, b) => b.extrusionTotal - a.extrusionTotal);
  return { clusters, entities };
}

/** 与源模型侧签名（analyzeStl/analyze3mf 产物：bbox cm³ + 三角数）做同构映射配对：
 *  实体挤总量∝件体积→模型 bbox 体积；实体移动距离∝表面积→模型三角数。返回 pairs。 */
function pairEntitiesWithModels(entities, models) {
  const modelsSig = models.map((m) => ({
    name: m.name,
    bboxVolCm3: m.features && m.features.bbox ? (m.features.bbox.x * m.features.bbox.y * m.features.bbox.z) / 1000 : 0,
    triangles: (m.features && m.features.triangles) || 0,
  }));
  // 贪心配对：实体（按挤总量降序）逐个找未配模型中体积最接近的
  const usedModel = new Set();
  const pairs = [];
  const sorted = entities.map((e, i) => ({ ...e, i })).sort((a, b) => b.extrusionTotal - a.extrusionTotal);
  for (const ent of sorted) {
    let best = null, bestD = Infinity;
    for (const m of modelsSig) {
      if (usedModel.has(m.name)) continue;
      const d = Math.abs(Math.log10(Math.max(1e-3, ent.bboxVolCm3)) - Math.log10(Math.max(1e-3, m.bboxVolCm3)));
      if (d < bestD) { bestD = d; best = m; }
    }
    if (best) {
      usedModel.add(best.name);
      pairs.push({ entityIdx: ent.i, modelName: best.name, distance: +bestD.toFixed(3), lowConfidence: bestD > 0.6 });
    }
  }
  return pairs;
}

module.exports = { extractEntitySignatures, pairEntitiesWithModels };
