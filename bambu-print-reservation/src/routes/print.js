// D 线路由拆分第三步（2026-12-05）：print 路由组——原 index.js 全部 /api/print/*
// 端点（9 个）整体迁入，index.js 只留一行挂载。
//
// ⚠️ 组内纪律（同 printers/reservations 组）：字面路径永远排在第一条 :id 路由之前。
// 本组当前无 :id 路由（全字面路径），自检 IIFE 天然通过——新增 :id 路由时必须
// 追加到文件尾部，不得插在字面路径之前。
//
// ⚠️ 挂载顺序：index.js 的 app.use('/api/print', …) 必须保持在原注册区的相对位置
//    （auth 组挂载之后、training 组挂载之前）——见 index.js 挂载点注释。
//
// 辅助函数纪律：upload（multer）从 ./shared 导入（routes/training.js 与
// routes/reservations.js 提交口共用同一份），durationBias 计算（v121 校准系数）经
// ./shared 的 getDurationBias（与 dispatch 组 queue 端点共用同一份），禁止复制第二份。
const express = require('express');
const fs = require('fs');
const { requireUser, requireApiToken } = require('../auth');
const config = require('../config');
const dispatcher = require('../services/dispatcher');
const printerManager = require('../printer/manager');
const reservationStore = require('../services/reservationStore');
const processRules = require('../services/processRules');
const { upload, getDurationBias } = require('./shared');

const router = express.Router();

// ---------- 定制窗口（规则见顶层 AGENTS「机器人后端定制窗口」）：定制项全景只读 ----------

router.get('/policy', requireUser(), (req, res) => {
  // 审查修复（v62）：挂登录——原匿名暴露打印机清单/队列/放弃池计数/审批配置，
  // 与「打印机实时状态不放匿名面」口径不一致（运维台走 X-API-Token 不受影响）
  let queue = null;
  try { queue = dispatcher.getQueueSnapshot(); } catch (err) { queue = null; }
  let printing = null;
  try { printing = dispatcher.getPrintingSnapshot(); } catch (err) { printing = null; }
  res.json({
    bot: { name: config.bot?.name || 'bambu-print-reservation', port: config.port },
    printers: {
      configured: config.printers.length,
      list: config.printers.map((p) => ({ id: p.id, name: p.name, model: p.model, brand: require('../printer/manager').brandOf(p.model) })),
      available: (() => { try { return printerManager.getAvailablePrinters().length; } catch { return null; } })(),
    },
    approval: {
      primaryChannel: false, // 2026-10-05 路线 A 退役：审批走自建页面，事件/对账链路已下线（字段保留仅供旧面板兼容）
      approvalCodeConfigured: Boolean(config.approval.approvalCode),
      autoApprove: false,
      reconcileMinutes: config.approval.reconcileMinutes,
      reconcileWindowMinutes: config.approval.reconcileWindowMinutes,
      retired: true,
    },
    dispatch: {
      colorDistanceThreshold: config.dispatch.colorDistanceThreshold,
      reconcileMinutes: config.dispatch.reconcileMinutes,
      materialRemindMinutes: config.dispatch.materialRemindMinutes,
      useAms: config.dispatch.useAms,
      maxRetries: config.dispatch.maxRetries,
      retryCooldownMs: config.dispatch.retryCooldownMs,
      autoDispatch: config.dispatch.autoDispatch, // v85：审批台「自动分发模式」提示条数据源
      durationBias: getDurationBias(), // v89 时长校准系数
      givenUpCount: (() => { try { return dispatcher.listGivenUp().length; } catch { return null; } })(),
    },
    queue: { waiting: Array.isArray(queue) ? queue.length : null, printingCount: printing ? (Array.isArray(printing) ? printing.length : Object.keys(printing).length) : null },
    reviewResult: config.reviewResult,
  });
});

// 需求标签池窗口（「勾选 → 规则引擎 → 切片」体系第一层，只读全景）：
// 标签定义/映射提示/冲突规则，供运维台展示与「打标指南」文档页取数
router.get('/taxonomy', (req, res) => {
  res.json(require('../services/taxonomy').getTaxonomy());
});

// 颜色字典窗口（2026-10-08 只读）：提交页颜色栏 datalist 数据源 + 未识别色名提示依据
// （字典外颜色在选机时按「任意颜色」放行——此处把可匹配色集显式暴露给前端校验）
router.get('/colors', (req, res) => {
  res.json({
    colorNames: Object.keys(config.colorReference),
    colorMap: config.colorReference, // v97 色名↔RGB 表（切片色板最近色命名提示用）
    threshold: config.dispatch.colorDistanceThreshold,
  });
});

// ---------- 工艺映射规则库窗口（体系第二层：标签 → 切片参数） ----------
// 读窗口：基线参数/白名单/规则集全景（含版本，进切片产物缓存 key）
// v178 P0 修复：原无鉴权——匿名可拉 rulesFile 绝对路径+规则库全景（审查线上 200 实锤；
// 同组 /policy v62 已挂 requireUser，此端点漏网）
router.get('/process-rules', requireUser(), (req, res) => {
  res.json(require('../services/processRules').getRulesSnapshot());
});
// 写窗口（管理端点，X-API-Token 鉴权）：热改规则，内存即时生效并写回规则文件
// body: { op: 'upsert' | 'remove' | 'reset', rule?, id? }
router.post('/process-rules', requireApiToken, (req, res) => {
  const { op, rule, id } = req.body || {};
  const rules = require('../services/processRules');
  let result;
  if (op === 'upsert') result = rules.upsertRule(rule);
  else if (op === 'remove') result = rules.removeRule(id);
  else if (op === 'reset') result = rules.resetRules();
  else return res.status(400).json({ error: 'op 必须是 upsert/remove/reset' });
  res.status(result.ok ? 200 : 400).json(result);
});

// ---------- 学习链路（2026-10-05 第三批）：预览 / 专家 3mf 导入 ----------
// v84 移除：阈值规则拟合（/api/training/rule-fit）与修正建议待审池（/api/print/rule-suggestions*）
// ——曼波定「拟合应选取连续映射而非定态规则」：数值参数学习已由参数智能层（v60+，
// kNN/岭回归/MLP 三族 LOFO 竞技）承担，单变量中位数差阈值规则与其职责重叠且表达力差；
// 待审池自 v62 清理后已无前端生产者。ruleFitter.js 保留 median/expertOf（paramModel 消费）。

// 参数实时预览（登录用户）：提交页勾选变化即调，让用户/审批人提交前看到「本单会怎么切」
router.post('/process-rules/preview', requireUser(), (req, res) => {
  const { selection, material } = req.body || {};
  res.json(processRules.applyRules(selection || {}, { material }));
});

// 预约台切片件机型探测（2026-11-06 曼波令「交切片文件锁死机型选择」）：选文件即知内嵌
// 机型与允许的登记机名单（同型号 + config.machineCompatGroups 互打组）——兼容组逻辑
// 只活在后端，前端零机型判断。切片件=3mf 单口径（extractFrom3mf，50MB 闸）。
// 探测文件用完即删，不进 uploads。
router.post('/probe-model', requireUser(), upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: '缺少文件（multipart 字段名 file）' });
  const name = req.file.originalname || '';
  const is3mf = /\.3mf$/i.test(name);
  try {
    if (/\.(gcode|gx|g)$/i.test(name)) {
      return res.status(400).json({ error: '不再接受纯 .gcode——请在切片软件「导出切片文件」(.gcode.3mf) 后再提交（拓竹/闪铸皆同此口径）' });
    }
    if (!is3mf) {
      return res.json({ ok: true, fileName: name, machineModel: null, estMinutes: null, allowedPrinters: [], note: '模型直投（STEP/STL）分发时现场切片，机型不锁定' });
    }
    if (req.file.size > 50 * 1024 * 1024) {
      return res.status(400).json({ error: `文件 ${Math.round(req.file.size / 1048576)}MB 超过探测上限 50MB` });
    }
    let machineModel = null;
    let estMinutes = null;
    let source = null;
    const ext = require('../services/slicerExtract').extractFrom3mf(fs.readFileSync(req.file.path));
    machineModel = ext.machineModel || null;
    estMinutes = ext.estMinutes || null;
    source = ext.source;
    const { modelCompatible } = require('../utils/printerModelKey');
    const groups = config.machineCompatGroups || {};
    const allowedPrinters = machineModel
      ? config.printers
        .filter((p) => modelCompatible(machineModel, p.model, groups))
        .map((p) => ({ name: p.name, model: p.model }))
      : [];
    // v97：切片喷嘴口径 + 切片器告警 + 用料清单随探测结果透出（前端红标展示；硬拦在提交口初审；
    // 用料清单供「切片栏锁死」——材料随文件展示，表单只留颜色可指定）
    res.json({
      ok: true, fileName: name, machineModel, estMinutes, source, allowedPrinters,
      nozzleDiameters: ext.nozzleDiameters || [],
      sliceWarnings: ext.sliceWarnings || [],
      filaments: ext.filaments || [],
    });
  } catch (err) {
    console.warn(`[机型探测] ${name} 失败: ${err.message}`);
    res.status(400).json({ error: `机型探测失败：${err.message}` });
  } finally {
    try { fs.unlinkSync(req.file.path); } catch { /* 已不存在 */ }
  }
});

// 专家 3mf 作品导入（reviewer+）：提取参数 diff 生成候选草稿——不入库，前端确认后走建议池
router.post('/slicer-extract', requireUser('reviewer', 'admin'), upload.single('file'), (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: '缺少 3mf 文件（multipart 字段名 file）' });
    if (!/\.3mf$/i.test(req.file.originalname || '')) {
      try { fs.unlinkSync(req.file.path); } catch { /* 已不存在 */ }
      return res.status(400).json({ error: '仅接受 .3mf（专家切片产物/工程导出）' });
    }
    // 审查修复（v62）：补大小闸——adm-zip 整文件进内存 + 同步解析，同类端点全有闸唯它漏
    if (req.file.size > 50 * 1024 * 1024) {
      try { fs.unlinkSync(req.file.path); } catch { /* 已不存在 */ }
      return res.status(400).json({ error: `文件 ${Math.round(req.file.size / 1048576)}MB 超过提取上限 50MB` });
    }
    const result = require('../services/slicerExtract').extractFrom3mf(fs.readFileSync(req.file.path));
    try { fs.unlinkSync(req.file.path); } catch { /* 已不存在 */ }
    res.json(result);
  } catch (err) {
    if (req.file) { try { fs.unlinkSync(req.file.path); } catch { /* 已不存在 */ } }
    res.status(400).json({ error: `3mf 解析失败: ${err.message}` });
  }
});

// STL/3mf 几何体检（登录即可；2026-10-11 模型特征自拟合）：解析上传的裸模型，
// 返回几何特征 + taxonomy「几何体检」组预勾选建议——体检是提效不设卡：
// 失败/超限不阻塞提交，前端按「无建议」降级。2026-10-12 扩 3mf（训练录入页复用）
router.post('/model-features', requireUser(), upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: '缺少模型文件（multipart 字段名 file）' });
    const name = req.file.originalname || '';
    const clean = () => { try { fs.unlinkSync(req.file.path); } catch { /* 已不存在 */ } };
    const mf = require('../services/modelFeatures');
    if (/\.stl$/i.test(name)) {
      const result = mf.analyzeStl(fs.readFileSync(req.file.path));
      clean();
      return res.json(result);
    }
    if (/\.3mf$/i.test(name)) {
      const result = mf.analyze3mf(fs.readFileSync(req.file.path));
      clean();
      return res.json(result);
    }
    // STEP/IGES（2026-10-15 曼波令）：occt WASM 网格化后走同一体检核心
    if (require('../utils/stepMesh').isCadFile(name)) {
      const result = await mf.analyzeStep(fs.readFileSync(req.file.path), name);
      clean();
      return res.json(result);
    }
    clean();
    return res.status(400).json({ error: '几何体检目前仅支持 .stl / .3mf / .step / .stp（obj 按需求勾选走）' });
  } catch (err) {
    if (req.file) { try { fs.unlinkSync(req.file.path); } catch { /* 已不存在 */ } }
    res.status(400).json({ ok: false, skipped: true, error: `模型解析失败: ${err.message}` });
  }
});

// 防护②（D 线三件套之二）：启动时路由表自检——遍历本 router 注册序，任何字面路径
// 落在同方法首条 :id 路由之后即 fail-fast（require 时抛错进程起不来，比路由遮蔽静默
// 回退好排查）。本组无 :id 路由时天然通过；新增 :id 路由后此闸门立即生效。
  (function assertLiteralBeforeParam() {
    const routes = router.stack.filter((l) => l.route).map((l) => l.route);
    for (const method of ['get', 'post', 'put', 'delete']) {
      const paths = routes.filter((r) => r.methods[method]).map((r) => r.path);
      const firstParam = paths.findIndex((p) => p.startsWith('/:'));
      if (firstParam < 0) continue;
      const offenders = paths.slice(firstParam + 1).filter((p) => !p.startsWith('/:'));
      if (offenders.length) {
        throw new Error(`[print 路由组] ${method.toUpperCase()} 字面路径 ${JSON.stringify(offenders)} 注册在 :id 之后——会被 :id 遮蔽，必须移到第一条 :id 路由之前`);
      }
    }
  })();

module.exports = router;
