// D 线路由拆分第三步（2026-12-05）：training 路由组——原 index.js 全部 /api/training/*
// 端点（20 个）整体迁入，index.js 只留一行挂载。
//
// ⚠️ 组内纪律（同 printers/reservations 组）：字面路径永远排在第一条 :id 路由
//    （POST /samples/:id/quality）之前——Express 按注册序匹配。搬家说明：原 index.js
//    里 POST /param-model/preview、/mesh、/analyze-slice、/samples、/orientation/fit、
//    /orientation/adopt 注册在 :id 端点之后（路径段数不同、无实际遮蔽），按组纪律
//    物理上移到字面段（尾部自检 IIFE 拦任何漂移）；各组内原有相对序保持不变。
//
// ⚠️ 挂载顺序：index.js 的 app.use('/api/training', …) 必须保持在原注册区的相对
//    位置（print 组挂载之后、reservations 组挂载之前）——见 index.js 挂载点注释。
//
// 辅助函数纪律：buildMeshPreview/upload（multer）从 ./shared 导入（routes/print.js
// 上传口与 routes/reservations.js 提交口共用同一份），禁止复制第二份。
const express = require('express');
const fs = require('fs');
const { requireUser } = require('../auth');
const processRules = require('../services/processRules');
const { buildMeshPreview, upload } = require('./shared');

const router = express.Router();

// ---------- 字面路径段（:id 之前——遮蔽防线，见文件头纪律） ----------

// ---------- 训练集录入工坊（2026-10-12，无审批：录入即入库） ----------

// 机队档案（多品牌机型隔离；JSON 人工维护）
router.get('/fleet', requireUser(), (req, res) => {
  res.json({ machines: require('../services/printerFleet').load() });
});

// ---------- 耗材台账只读（v177 数据看板消费；台账本体 materialLedger.js，v169 落地） ----------
// 投影裁剪：candidates 全量槽清单/评分细节不外带，看板只聚合材料×时长×结果口径
router.get('/material-ledger', requireUser(), (req, res) => {
  try {
    const entries = require('../services/materialLedger').read().map((e) => (
      e.kind === 'decision'
        ? {
          kind: e.kind, ts: e.ts, decisionId: e.decisionId, printer: e.printer,
          materialType: e.task ? e.task.materialType : null,
          color: e.task ? e.task.color : null,
          estMinutes: e.task ? e.task.estMinutes : null,
          quantity: e.task ? e.task.quantity : null,
          method: e.method,
        }
        : { kind: e.kind, ts: e.ts, decisionId: e.decisionId, outcome: e.outcome, actualMinutes: e.actualMinutes, reason: e.reason }
    ));
    res.json({ entries });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 温度历史 / AMS 特种槽位隔离 / AMS 手动同步端点已随 D 线拆分（2026-12-05 G 工位）
// 迁入 routes/printers.js——挂载点统一在 index.js 的 printers 路由组块（原 :id 路由位置）

// 拟合度（2026-10-12 曼波纠正置信度语义）：引擎按人工工况算的参数 vs 专家切片参数，
// 衡量规则库对此 case 的覆盖程度；差异项即「可被记忆的参数」（一键转规则候选）
router.post('/fit', requireUser(), (req, res) => {
  try {
    const { selection, materialType, expertParams } = req.body || {};
    if (!expertParams || !Object.keys(expertParams).length) {
      return res.status(400).json({ error: '缺少专家切片参数（先上传切片产物）' });
    }
    const applied = require('../services/processRules').applyRules(selection || {}, { material: materialType });
    if (applied.blocked) {
      return res.json({ score: null, blocked: true, errors: applied.errors });
    }
    const fit = require('../services/paramFit').compare(applied.params, expertParams);
    res.json({ ...fit, engineParams: applied.params });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// v84 移除：/api/training/rule-fit（阈值规则拟合，2026-10-15 批）——数值参数学习由
// 参数智能层（下方）承担；单变量中位数差阈值规则与「连续映射」方向相悖（曼波 84 令）。

// ---------- 参数智能层（v60 · 2026-10-30 曼波令「学习和几何特征处理链路」） ----------
// 学习模型（案例推理 kNN + 加权岭回归）对数值工艺参数做多变量预测，LOFO 择优；
// 规则库仍是显式工艺因果与安全硬约束。训练→candidate，admin adopt（shadow/active）才生效。
router.post('/param-model/fit', requireUser('reviewer', 'admin'), (req, res) => {
  try {
    // v68 tier2：需求链预约单（审批认可参数 + 体检快照）低权重入训——利用率从
    // 样本库数十条扩到全部需求链单据
    const reservations = require('../services/reservationStore').list()
      // v83：已驳回/已取消单是「负样本」（参数被人工否决），不得以弱正样本权重进训练；
      // 行数封顶 800——tier2 的协同域是 O(rows²)，MLP 全量 batch 也随单量线性膨胀
      // v84：reservationStore.list() 是存储全量（不经列表 DTO 裁剪），modelFeatures 完整
      .filter((r) => r.processParams && r.modelFeatures
        && r.status !== '已驳回' && r.status !== '已取消')
      .slice(-800);
    // v121 抓手①（曼波令「推进并完成」）：quality 滤波入训——仅 clean 进参数拟合
    const result = require('../services/paramModel').train(require('../services/trainingStore').listForTraining(), {
      ...(req.body || {}),
      reservations,
    });
    const saved = result.model ? require('../services/paramModelStore').saveCandidate(result.model, result.stats) : null;
    res.json({
      insufficient: !!result.insufficient,
      stats: result.stats,
      candidate: saved,
      note: result.stats.note,
    });
  } catch (err) {
    console.error('参数模型训练失败:', err);
    res.status(400).json({ error: err.message });
  }
});

router.get('/param-model/audit', requireUser('reviewer', 'admin'), (req, res) => {
  const snap = require('../services/paramModelStore').getSnapshot();
  res.json({
    ...snap,
    confGate: require('../services/paramModel').CONF_GATE_DEFAULT,
    learnableParams: require('../services/paramModel').LEARNABLE_PARAMS,
  });
});

router.post('/param-model/adopt', requireUser('admin'), (req, res) => {
  try {
    res.json(require('../services/paramModelStore').adopt({
      mode: (req.body || {}).mode,
      adoptedBy: req.user.displayName,
    }));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/param-model/mode', requireUser('admin'), (req, res) => {
  try {
    res.json(require('../services/paramModelStore').setMode((req.body || {}).mode));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/param-model/deactivate', requireUser('admin'), (req, res) => {
  try {
    res.json(require('../services/paramModelStore').deactivate());
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 治理台预览：给定工况勾选 + 几何体检 → 规则基线 vs 模型建议逐参数对比（不动真实单据）
// （D 线拆分第三步 2026-12-05：物理上移到 :id 段之前——原注册在 /samples/:id/quality
//  之后但路径段数不同、无实际遮蔽，按组内纪律统一字面段）
router.post('/param-model/preview', requireUser('reviewer', 'admin'), (req, res) => {
  try {
    const body = req.body || {};
    const selection = body.selection || {};
    const modelFeatures = body.modelFeatures || null;
    const spatial = Array.isArray(body.spatial) ? body.spatial : [];
    const feat = require('../services/featureDerive').deriveFeatures(spatial, modelFeatures, selection);
    const applied = processRules.applyRules(selection, { material: body.materialType || '', feat });
    if (applied.blocked) return res.status(400).json({ error: `勾选存在硬冲突：${(applied.errors || []).join('；')}` });
    const active = require('../services/paramModelStore').getActive();
    const result = require('../services/paramModel').preview(applied.params, { selection, modelFeatures, feat }, active);
    res.json({ ...result, appliedRules: applied.applied });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 网格下发（3D 标注工房用）：模型文件 → 抽稀网格 JSON（≤12 万面，浏览器可渲染）
// buildMeshPreview 从 ./shared 导入（routes/reservations.js 的 /:id/mesh 共用同一份）
router.post('/mesh', requireUser(), upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: '缺少模型文件' });
    if (req.file.size > 80 * 1024 * 1024) {
      try { fs.unlinkSync(req.file.path); } catch { /* 已不存在 */ }
      return res.status(400).json({ error: '模型超过 80MB，3D 标注视图不支持（不影响录入）' });
    }
    const clean = () => { try { fs.unlinkSync(req.file.path); } catch { /* 已不存在 */ } };
    try {
      const preview = await buildMeshPreview(fs.readFileSync(req.file.path), req.file.originalname || '');
      clean();
      res.json(preview);
    } catch (err) {
      clean();
      return res.status(400).json({ error: err.message });
    }
  } catch (err) {
    if (req.file) { try { fs.unlinkSync(req.file.path); } catch { /* 已不存在 */ } }
    res.status(400).json({ error: `网格下发失败: ${err.message}` });
  }
});

// 切片产物参数提取（登录即可）：3mf 工程/已切片产物 → 专家切片参数 + baseline diff
router.post('/analyze-slice', requireUser(), upload.single('file'), (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: '缺少切片产物（multipart 字段名 file，.3mf）' });
    const clean = () => { try { fs.unlinkSync(req.file.path); } catch { /* 已不存在 */ } };
    if (!/\.3mf$/i.test(req.file.originalname || '')) {
      clean();
      return res.status(400).json({ error: '切片产物仅支持 .3mf（工程导出或已切片产物）' });
    }
    if (req.file.size > 50 * 1024 * 1024) {
      clean();
      return res.status(400).json({ error: '3mf 超过 50MB，跳过提取（adm-zip 需整文件进内存）' });
    }
    const result = require('../services/slicerExtract').extractFrom3mf(fs.readFileSync(req.file.path));
    clean();
    res.json(result);
  } catch (err) {
    if (req.file) { try { fs.unlinkSync(req.file.path); } catch { /* 已不存在 */ } }
    res.status(400).json({ error: `切片参数提取失败: ${err.message}` });
  }
});

// 录入训练样本（登录即可，无审批）：模型文件必填 + 切片产物可选 + 人工工况勾选必填
router.post('/samples', requireUser(), upload.fields([
  { name: 'model', maxCount: 12 },  // v75 多模型：一份切片一盘多件，逐模型批量入库
  { name: 'slice', maxCount: 1 },
]), (req, res) => {
  try {
    const body = req.body || {};
    let selection = {};
    let spatial = [];
    try {
      selection = body.selection ? JSON.parse(body.selection) : {};
      spatial = body.spatial ? JSON.parse(body.spatial) : [];
    } catch {
      return res.status(400).json({ error: 'selection/spatial 不是合法 JSON' });
    }
    // 使用场景必填（2026-10-18 曼波令：标注工坊与预约台双入口同口径，服务端兜底）
    if (!require('../services/taxonomy').isSceneSelected(selection)) {
      return res.status(400).json({ error: '请勾选「使用场景」（必填）', details: ['使用场景是必填项——在需求标签区顶部勾选至少一项'] });
    }
    // 放置平面四元数（2026-10-16）：与预约单同口径——随样本存档（标注朝向帧换算桥）
    let placement = null;
    if (body.placement) {
      try {
        const q = JSON.parse(body.placement);
        if (Array.isArray(q) && q.length === 4 && q.every((v) => Number.isFinite(Number(v)))) placement = q.map(Number);
      } catch { /* 非法忽略 */ }
    }
    // spatial 字段净化（v56 抽取为 utils/spatialSanitize 唯一权威实现，预约提交共用）：
    // point/axis/survey/circle/region/load 白名单；faces 封顶 20 万
    spatial = require('../utils/spatialSanitize').sanitizeSpatial(spatial);
    const modelFiles = (req.files && req.files.model) || [];
    const sliceFile = (req.files && req.files.slice && req.files.slice[0]) || null;
    if (!modelFiles.length) return res.status(400).json({ error: '缺少模型文件（multipart 字段名 model，可多选批量上传）' });

    // v75 多模型批量录入：N 个模型 + 1 份切片（一盘多件）→ 逐模型配对成 N 条样本。
    // 单模型路径行为与旧版完全一致（兼容前端既有单选流）。
    const MAX_MODELS = 12;
    if (modelFiles.length > MAX_MODELS) {
      return res.status(400).json({ error: `一次最多 ${MAX_MODELS} 个模型（当前 ${modelFiles.length} 个）——大批量请分批录入` });
    }

    // 逐模型特征分析（分析失败不阻塞——负样本也是数据）；>80MB 不读内存
    const mf = require('../services/modelFeatures');
    const analyzed = []; // {file, buf|null, features|null}
    for (const f of modelFiles) {
      let buf = null;
      let feats = null;
      if (f.size <= 80 * 1024 * 1024) {
        try {
          buf = fs.readFileSync(f.path);
          feats = /\.3mf$/i.test(f.originalname || '') ? mf.analyze3mf(buf) : mf.analyzeStl(buf);
        } catch (err) {
          console.warn(`[训练集] 模型特征分析失败（照常入库）: ${err.message}`);
        }
      } else {
        console.warn(`[训练集] 模型 ${Math.round(f.size / 1048576)}MB 超上限，特征与归档跳过（只记元数据）`);
      }
      analyzed.push({ file: f, buf, features: feats });
    }

    // 专家切片参数提取（失败不阻塞）——必须在拟合度计算之前：v48 曾把它写在
    // fit 块后面，fit 块引用 extraction 触发 TDZ，所有带工况的入库请求 400
    let extraction = null;
    let sliceBuf = null;
    if (sliceFile && sliceFile.size <= 50 * 1024 * 1024) {
      try {
        sliceBuf = fs.readFileSync(sliceFile.path);
        extraction = require('../services/slicerExtract').extractFrom3mf(sliceBuf);
      } catch (err) {
        console.warn(`[训练集] 切片参数提取失败（照常入库）: ${err.message}`);
      }
    }

    // v75 多模型↔切片匹配（一盘多件）：切片逐 object 签名 × 上传模型逐件签名 →
    // 二分图最优配对（multiModelMatch）。单模型时跳过（1:1 无歧义）。
    // v155：切片复合 3mf 的 3dmodel.model 是空壳——实体清单优先 plate_1.json
    // （切片器内嵌「实体名=源文件名」权威对应，同名直配），剩余走几何签名兜底
    let matchInfo = null;
    let sliceObjs = null;
    let sliceObjsIsPlate = false;
    if (modelFiles.length > 1 && sliceBuf) {
      try {
        const parsedSlice = mf.parse3mfModel(sliceBuf);
        sliceObjsIsPlate = !parsedSlice || !parsedSlice.objects || !parsedSlice.objects.length;
        const plateObjs = sliceObjsIsPlate ? mf.parseSliceObjects(sliceBuf) : [];
        if (!sliceObjsIsPlate) {
          sliceObjs = parsedSlice.objects;
        } else if (plateObjs.length) {
          sliceObjs = plateObjs;
        }
        if (sliceObjs && sliceObjs.length) {
          const sliceSigs = sliceObjs.map((o) => ({
            name: o.name,
            bboxVolCm3: o.bbox && o.bbox.z !== undefined
              ? (o.bbox.x * o.bbox.y * o.bbox.z) / 1000
              : ((o.areaCm2 || 0) * 2), // plate_1.json 无 Z——占地×2cm 代理（仅兜底匹配用）
            triangles: o.triangles,
            holeCount: o.holes ? o.holes.count : 0,
            overhangSeverePct: o.overhang ? o.overhang.severePct : 0,
            holesKnown: false, overhangKnown: false, // 切片 object 无孔/悬垂解析——距离按可用维归一（v83）
            ...(sliceObjsIsPlate ? { trianglesKnown: false } : {}), // plate 实体连三角数都没有（v155）
          }));
          const modelSigs = analyzed.map((a) => ({
            name: a.file.originalname,
            bboxVolCm3: a.features && a.features.bbox ? (a.features.bbox.x * a.features.bbox.y * a.features.bbox.z) / 1000 : 0,
            triangles: a.features ? a.features.triangles : 0,
            holeCount: a.features && a.features.holes ? a.features.holes.count : 0,
            overhangSeverePct: a.features && a.features.overhang ? a.features.overhang.severePct : 0,
          }));
          matchInfo = require('../services/multiModelMatch').matchSliceSources(sliceSigs, modelSigs);
        }
      } catch (err) {
        console.warn(`[训练集] 多模型匹配失败（全部按独立样本入库，不带配对信息）: ${err.message}`);
      }
    }

    // 机型置信度快照改为「拟合度」：引擎(工况) vs 专家(切片) 参数贴合程度
    let fit = null;
    if (Object.keys(selection).length && extraction && extraction.params) {
      try {
        const applied = require('../services/processRules').applyRules(selection, { material: body.materialType });
        if (!applied.blocked) {
          fit = require('../services/paramFit').compare(applied.params, extraction.params);
        }
      } catch { /* 不阻塞 */ }
    }

    // 专家摆向标签（2026-10-19 学习回路）：人工放置优先；3mf 对象变换为弱标签。
    // v75：切片 3mf 的对象变换在多模型时按配对归属（sliceIdx → object name）；
    // 单模型路径保持原「首个非 identity 变换」口径。
    let sliceOrientationByName = null;
    if (!placement && sliceFile && /\.3mf$/i.test(sliceFile.originalname || '') && sliceBuf) {
      try {
        // model_settings.config 的 per-object matrix（2026-10-16 放置批实证的权威源）——
        // object name ↔ matrix 按 model_settings 条目顺序与 parse3mfModel objects 对齐
        const AdmZip = require('adm-zip');
        const zip = new AdmZip(sliceBuf);
        const ms = zip.getEntry('Metadata/model_settings.config');
        // v241（C 域审查 B）：解压闸对齐 slicerExtract（8MB）
        if (ms && sliceObjs && sliceObjs.length && Number((ms.header && ms.header.size) || 0) <= 8 * 1024 * 1024) {
          const text = ms.getData().toString('utf8');
          const oe = require('../services/orientationExtract');
          const matrices = [];
          const re = /<object\b[^>]*>/g;
          let om;
          while ((om = re.exec(text)) !== null) {
            const mm = /key="matrix"\s+value="([^"]+)"/.exec(om[0]);
            const nm = /\bname="([^"]+)"/.exec(om[0]);
            const t = mm ? oe.parseMatrixTransform(mm[1]) : null;
            matrices.push({ name: nm ? nm[1] : null, t });
          }
          // 对齐策略：model_settings 条目与切片 objects 按序号对齐（object_N ↔ 第 N+1 条）
          sliceOrientationByName = {};
          sliceObjs.forEach((o, i) => {
            const cand = matrices[i] || (o.name && matrices.find((m2) => m2.name === o.name));
            if (cand && cand.t && !cand.t.identity) {
              sliceOrientationByName[o.name] = { quaternion: cand.t.quaternion, source: '3mf-model-settings', note: `角度 ${cand.t.angleDeg}°` };
            }
          });
        }
      } catch { /* 提取失败不阻塞入库 */ }
    }

    // 逐模型建样本（多模型：带配对的切片标签；单模型：与旧版一致）
    const utf8 = (s) => Buffer.from(s || '', 'latin1').toString('utf8');
    const created = [];
    for (let i = 0; i < analyzed.length; i++) {
      const a = analyzed[i];
      let orientation = placement ? { quaternion: placement, source: 'placement' } : null;
      if (!orientation && a.buf && /\.3mf$/i.test(a.file.originalname || '')) {
        try {
          const ex = require('../services/orientationExtract').extractOrientationFrom3mf(a.buf);
          if (ex && !ex.identity) orientation = { quaternion: ex.quaternion, source: ex.source, note: `角度 ${ex.angleDeg}°` };
        } catch { /* 提取失败不阻塞入库 */ }
      }
      if (!orientation && sliceOrientationByName) {
        const pair = matchInfo && matchInfo.pairs.find((p) => p.modelIdx === i);
        if (pair && sliceObjs[pair.sliceIdx]) {
          const byName = sliceOrientationByName[sliceObjs[pair.sliceIdx].name];
          if (byName) orientation = { ...byName, note: (byName.note || '') + '（按盘配对）' };
        }
      }
      const sample = require('../services/trainingStore').create({
        createdBy: req.user.displayName,
        notes: body.notes,
        selection,
        machine: body.machine,
        confidence: (() => { const v = Number(body.confidence); return Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : null; })(),
        spatial,
        placement,
        orientation,
        materialType: body.materialType,
        fit,
        model: {
          originalName: utf8(a.file.originalname),
          ...(a.buf ? { buffer: a.buf } : { buffer: Buffer.alloc(0), tooLargeToArchive: true }),
          features: a.features,
        },
        slice: sliceFile ? {
          originalName: utf8(sliceFile.originalname),
          buffer: sliceBuf || fs.readFileSync(sliceFile.path),
          extraction,
        } : null,
      });
      created.push({ id: sample.id, model: utf8(a.file.originalname), matchedSliceObject: matchInfo ? ((matchInfo.pairs.find((p) => p.modelIdx === i) || {}).sliceIdx ?? null) : null, lowConfidence: matchInfo ? !!((matchInfo.pairs.find((p) => p.modelIdx === i) || {}).lowConfidence) : false });
    }
    // v83 内存闸：逐模型 buffer 与切片 buffer 在样本建完即释放（12×80MB 不再驻留到响应结束）
    analyzed.forEach((a) => { a.buf = null; });
    sliceBuf = null;
    // 多模型：响应带配对摘要；单模型：与旧版响应一致（直接返回 sample）
    if (created.length === 1) {
      const sample = require('../services/trainingStore').get(created[0].id);
      return res.json(sample);
    }
    return res.json({ created: created.length, samples: created, matchInfo });
  } catch (err) {
    res.status(400).json({ error: err.message, details: err.details });
  } finally {
    // 清理 multer 落盘的临时文件（样本内已归档副本）
    if (req.files) for (const arr of Object.values(req.files)) for (const f of arr) { try { fs.unlinkSync(f.path); } catch { /* 已不存在 */ } }
  }
});

router.get('/samples', requireUser(), (req, res) => {
  const store = require('../services/trainingStore');
  // v178 P0（审查工位C）：列表裸样本此前带 model/slice.storedPath 服务器绝对路径
  // 直出（任意登录成员可拉全库）——对齐 reservations 列表裁剪纪律；:id/refit 等服务器
  // 侧消费走 store.get 全量，不受此投影影响
  const samples = store.list().map((s) => ({
    ...s,
    model: s.model ? { ...s.model, storedPath: undefined } : undefined,
    slice: s.slice ? { ...s.slice, storedPath: undefined } : undefined,
  }));
  res.json({ samples, stats: store.stats() });
});

// ---------- 摆向策略学习回路（2026-10-19 曼波令：几何特征→切片方式进学习网络） ----------
// audit：样本库体检（多少条有专家摆向标签/几何/outcome）；
// fit：跑拟合（24 候选 × 权重网格 + 按家族 LOFO），只写 candidate；
// adopt：人工采纳后 autoSlice 才使用（candidate 不生效）。
router.get('/orientation/audit', requireUser('reviewer', 'admin'), (req, res) => {
  try {
    const samples = require('../services/trainingStore').list();
    const fitter = require('../services/orientationFitter');
    res.json({
      audit: fitter.auditSamples(samples),
      policy: require('../services/orientationPolicyStore').getSnapshot(),
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
router.post('/orientation/fit', requireUser('reviewer', 'admin'), async (req, res) => {
  try {
    const samples = require('../services/trainingStore').list();
    const fitter = require('../services/orientationFitter');
    const result = await fitter.fitOrientationPolicy(samples, req.body || {});
    const saved = result.policy
      ? require('../services/orientationPolicyStore').saveCandidate(result.policy, result.stats)
      : null;
    res.json({ ...result, saved });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
router.post('/orientation/adopt', requireUser('admin'), (req, res) => {
  try {
    res.json(require('../services/orientationPolicyStore').adopt());
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 训练管线消费口：JSONL 全量导出
router.get('/export', requireUser('reviewer', 'admin'), (req, res) => {
  const store = require('../services/trainingStore');
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="training-samples-${Date.now()}.jsonl"`);
  res.send(store.dumpJsonl());
});

// ---------- :id 路由段（字面路径已全部声明完毕，以下才允许 :id） ----------

// v121 抓手①（曼波令）：样本质量打标 API——quarantine/humanFactor/excluded/clean 四档，
// reviewer+ 可操作（打标不删数据；clean 档样本才进参数拟合，见 listForTraining）
router.post('/samples/:id/quality', requireUser('reviewer', 'admin'), (req, res) => {
  try {
    const { quality, note } = req.body || {};
    res.json(require('../services/trainingStore').setQuality(req.params.id, quality, note));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 打印结果回填（学习信号奖励通道）：审阅者及以上——outcome 是训练权重来源，
// 普通成员随手改会让学习信号失真（2026-10-18 审查；录入/浏览仍对全体登录用户开放）
router.post('/samples/:id/outcome', requireUser('reviewer', 'admin'), (req, res) => {
  try {
    res.json(require('../services/trainingStore').setOutcome(req.params.id, {
      ...(req.body || {}),
      recordedBy: req.user.displayName,
    }));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 几何特征重提取（reviewer+，2026-10-16 修复工具）：老样本因解析缺口特征未提取——
// 按归档模型重算（完整网格→网格分析；切片导出件无网格→gcode 估计），补低权重标记
router.post('/samples/:id/refit-features', requireUser('reviewer', 'admin'), (req, res) => {
  try {
    const tstore = require('../services/trainingStore');
    const s = tstore.get(req.params.id);
    if (!s) return res.status(404).json({ error: '样本不存在' });
    if (!s.model || !s.model.storedPath) return res.status(400).json({ error: '样本无归档模型文件，无法重提取' });
    const buf = fs.readFileSync(s.model.storedPath);
    const mf = require('../services/modelFeatures');
    const is3mf = s.model.kind === '3mf' || /\.3mf$/i.test(s.model.name || '');
    const fr = is3mf ? mf.featuresFromSliced3mf(buf) : { features: mf.analyzeStl(buf), featureSource: 'auto' };
    if (!fr.features || fr.features.ok !== true) {
      return res.status(400).json({ error: `特征分析未成功：${(fr.features && fr.features.reason) || '未知'}` });
    }
    const updated = tstore.setFeatures(s.id, {
      features: fr.features,
      autoSuggestion: fr.features.suggestions || null,
      featureSource: s.featureSource || fr.featureSource,
      confidence: 40, // 自动特征低权重（曼波 2026-10-16；已有置信度的样本不覆盖）
    });
    res.json({
      success: true, id: updated.id, featureSource: updated.featureSource, confidence: updated.confidence,
      bbox: fr.features.bbox, layers: fr.features.layers, volumeCm3: fr.features.volumeCm3,
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.delete('/samples/:id', requireUser('reviewer', 'admin'), (req, res) => {
  try {
    res.json(require('../services/trainingStore').remove(req.params.id));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 防护②（D 线三件套之二）：启动时路由表自检——遍历本 router 注册序，任何字面路径
// 落在同方法首条 :id 路由之后即 fail-fast（require 时抛错进程起不来，比路由遮蔽静默
// 回退好排查）。注：遮蔽只发生在同 HTTP 方法内（Express 按方法×路径注册序匹配）。
  (function assertLiteralBeforeParam() {
    const routes = router.stack.filter((l) => l.route).map((l) => l.route);
    for (const method of ['get', 'post', 'put', 'delete']) {
      const paths = routes.filter((r) => r.methods[method]).map((r) => r.path);
      const firstParam = paths.findIndex((p) => p.startsWith('/:'));
      if (firstParam < 0) continue;
      const offenders = paths.slice(firstParam + 1).filter((p) => !p.startsWith('/:'));
      if (offenders.length) {
        throw new Error(`[training 路由组] ${method.toUpperCase()} 字面路径 ${JSON.stringify(offenders)} 注册在 :id 之后——会被 :id 遮蔽，必须移到第一条 :id 路由之前`);
      }
    }
  })();

module.exports = router;
