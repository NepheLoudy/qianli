/**
 * v155a 存量补配（曼波令「最近交了很多复合件，先处理现有的模型和切片对应」）：
 * 扫历史预约单——多源模型（sourceFile 数组 ≥2）+ 3mf 切片产物 → parse3mfModel 提取
 * 切片 object 签名 + 源模型签名 → multiModelMatch 二分图配对 → 单据落 modelPairs 字段
 * （[{sliceObjectName, modelFile, distance, lowConfidence}]，前端单据详情可展示对应关系）。
 *
 * 幂等：已有 modelPairs 的单跳过；文件被清理（fileCleaned）的单跳过并记录。
 * 运行：node scripts/backfill-model-pairs-20261128.js [--dry]
 */
const os = require('os');
const path = require('path');
// v155a：--live 在 store require 之前生效（env 优先级——否则默认 tmp 档先占位）
if (process.argv.includes('--live')) {
  process.env.RESERVATIONS_STORE_FILE = 'C:/home/qianli/bambu-data/reservations.json';
}
process.env.RESERVATIONS_STORE_FILE = process.env.RESERVATIONS_STORE_FILE
  || path.join(os.tmpdir(), `bambu-backfill-res-${process.pid}.json`);
process.env.DISPATCH_STATE_FILE = path.join(os.tmpdir(), `bambu-backfill-ds-${process.pid}.json`);
process.env.QUIET_BACKLOG_FILE = path.join(os.tmpdir(), `bambu-backfill-qb-${process.pid}.json`);
process.env.QUIET_HOURS_DISABLED = '1';
process.env.BOT_WEBHOOK_URL = '';
process.env.AUTH_STORE_FILE = path.join(os.tmpdir(), `bambu-backfill-auth-${process.pid}.json`);
process.env.PROCESS_RULES_FILE = path.join(os.tmpdir(), `bambu-backfill-rules-${process.pid}.json`);
process.env.RULE_SUGGESTIONS_FILE = path.join(os.tmpdir(), `bambu-backfill-sug-${process.pid}.json`);
process.env.TRAINING_SAMPLES_FILE = path.join(os.tmpdir(), `bambu-backfill-train-${process.pid}.json`);
process.env.TRAINING_FILES_DIR = path.join(os.tmpdir(), `bambu-backfill-tf-${process.pid}`);
const fs = require('fs');
const store = require('../src/services/reservationStore');
const mf = require('../src/services/modelFeatures');
const matcher = require('../src/services/multiModelMatch');

const DRY = !process.argv.includes('--write'); // 默认只读扫描；--write 才落档
let scanned = 0, paired = 0, skippedCleaned = 0, skippedPaired = 0, failed = 0;

function sig(f, flags) {
  return {
    bboxVolCm3: f.bbox ? (f.bbox.x * f.bbox.y * f.bbox.z) / 1000 : 0,
    triangles: f.triangles || 0,
    holeCount: (f.holes && f.holes.count) || 0,
    overhangSeverePct: (f.overhang && f.overhang.severePct) || 0,
    ...(flags || {}),
  };
}

async function main() {
  const records = store.list();
  console.log(`扫描 ${records.length} 条单据…`);
  for (const rec of records) {
    scanned++;
    const sfs = Array.isArray(rec.sourceFile) ? rec.sourceFile : (rec.sourceFile ? [rec.sourceFile] : []);
    if (sfs.length < 2) continue; // 单源无配对需求
    if (rec.modelPairs) { skippedPaired++; continue; }
    if (rec.fileCleaned || !rec.filePath || !/\.3mf$/i.test(rec.fileName || '')) { skippedCleaned++; continue; }
    let buf;
    try { buf = fs.readFileSync(rec.filePath); } catch (err) { skippedCleaned++; console.warn(`  ${rec.id} 切片文件不可读: ${err.message}`); continue; }

    // 切片实体清单：v155 plate_1.json 优先（实体名=源文件名），空壳 3dmodel 兜底
    let sliceObjs = [];
    let fromPlate = false;
    try {
      const parsed = mf.parse3mfModel(buf);
      sliceObjs = (parsed && parsed.objects) || [];
      if (!sliceObjs.length) { sliceObjs = mf.parseSliceObjects(buf); fromPlate = true; }
    } catch (err) { console.warn(`  ${rec.id} 切片解析失败: ${err.message}`); continue; }
    if (!sliceObjs.length) { console.warn(`  ${rec.id} 切片无 object 且无 plate_1.json——跳过`); continue; }

    // 源模型签名
    const analyzedSrc = [];
    for (const sf of sfs) {
      try {
        const mb = fs.readFileSync(sf.storedPath);
        const ext = path.extname(sf.originalName || '').toLowerCase().slice(1);
        const analyzed = ext === 'stl' ? mf.analyzeStl(mb)
          : (ext === 'step' || ext === 'stp') ? await mf.analyzeStep(mb, sf.originalName)
          : mf.analyze3mf(mb);
        analyzedSrc.push({ sf, analyzed });
      } catch (err) { console.warn(`  ${rec.id} 源文件 ${sf.originalName} 解析失败（跳过）: ${err.message}`); }
    }
    if (!analyzedSrc.length) { console.warn(`  ${rec.id} 无可用源模型——跳过`); continue; }

    // v155：名称直配优先（plate 实体连体积/三角数都没有，只有占地）+ 几何签名兜底
    const pairs = matcher.matchSliceSources(
      sliceObjs.map((o) => ({
        ...sig(o, {
          holesKnown: false, overhangKnown: false,
          ...(o.bbox && o.bbox.z === undefined ? { trianglesKnown: false } : {}),
        }),
        bboxVolCm3: o.bbox && o.bbox.z !== undefined
          ? (o.bbox.x * o.bbox.y * o.bbox.z) / 1000
          : ((o.areaCm2 || (o.bbox ? o.bbox.x * o.bbox.y / 100 : 0)) * 2),
        name: o.name,
      })),
      analyzedSrc.map((a) => ({ ...sig(a.analyzed || {}), name: a.sf.originalName })),
    );

    const modelPairs = pairs.pairs.map((p) => ({
      sliceObjectName: (sliceObjs[p.sliceIdx] && sliceObjs[p.sliceIdx].name) || null,
      modelFile: (analyzedSrc[p.modelIdx] && analyzedSrc[p.modelIdx].sf.originalName) || null,
      instanceCount: (sliceObjs[p.sliceIdx] && sliceObjs[p.sliceIdx].instanceCount) || 1,
      byName: Boolean(p.byName),
      distance: Number(p.distance.toFixed(3)),
      lowConfidence: Boolean(p.lowConfidence),
    }));

    if (!DRY) {
      store.updateModelPairs(rec.id, modelPairs);
    }
    paired++;
    const lowN = modelPairs.filter((p) => p.lowConfidence).length;
    console.log(`  ✓ ${rec.id}（${rec.status}）配对 ${modelPairs.length} 对${lowN ? `，低置信 ${lowN} 对` : ''}`);
    for (const mp of modelPairs) {
      console.log(`     ${mp.sliceObjectName || '(未名)'} ↔ ${mp.modelFile}（距离 ${mp.distance}${mp.lowConfidence ? '，低置信' : ''}）`);
    }
  }
  console.log(`\n完成：扫描 ${scanned}｜配对落档 ${paired}｜已有跳过 ${skippedPaired}｜文件缺失 ${skippedCleaned}｜失败 ${failed}${DRY ? '（DRY 模式未写入）' : ''}`);
}

main().then(() => process.exit(0)).catch((err) => { console.error('FATAL', err); process.exit(1); });
