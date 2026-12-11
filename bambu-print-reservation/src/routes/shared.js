// D 线路由拆分（2026-12-05 G 工位）：index.js 与各路由组共用的辅助——单一来源，
// 禁止在路由文件里复制第二份（历史事故：/available 曾被 /:id 遮蔽，辅助漂移是同类回退源）。
// 注意：本文件被 require 时机在 config 之后（dotenv 已加载），服务模块顶层读 env 不受影响。
//
// dual-consumer 标注约定：每个公共件标明两边消费者——搬家/改签名时两边都要核对。
const fs = require('fs');
const path = require('path');
const multer = require('multer');

const config = require('../config');
const reservationStore = require('../services/reservationStore');
const reservationService = require('../services/reservation');
const printerManager = require('../printer/manager');

// 机队档案查找【dual-consumer：routes/printers.js（ams-options/ams-setting/camera-mjpeg）
// + index.js 留守的 WS upgrade 鉴权】
function findApiPrinter(id) {
  return printerManager.getApiStates().find((p) => p.id === id) || null;
}

// ---------- 切片预览缓存族（原 index.js 审批台切片预览批，2026-10-18 P0） ----------
// 【dual-consumer：routes/reservations.js（slice-layers/slice-layer）
//  + routes/printers.js job-preview——D 线拆分第三步（2026-12-05）起 index.js 无消费点】
// 解析切片产物内嵌 gcode（3mf 的 Metadata/plate_1.gcode / 闪铸单 .gcode），按 Z 层
// 抽出挤出路徑供前端画截面视图；解析结果按文件 mtime+size 缓存（最多 6 份）。
const slicePreviewCache = new Map();
function readGcodeFromRecord(rec) {
  const buf = fs.readFileSync(rec.filePath);
  // 解压炸弹/超大文件护栏：单层预览不需要整份 GB 级 gcode 进内存
  if (/\.gcode$/i.test(rec.fileName || '')) return buf.length <= 128 * 1024 * 1024 ? buf.toString('utf8') : null;
  if (/\.3mf$/i.test(rec.fileName || '')) {
    const AdmZipMod = require('adm-zip');
    const zip = new AdmZipMod(buf);
    const entry = zip.getEntry('Metadata/plate_1.gcode');
    if (!entry || Number((entry.header && entry.header.size) || 0) > 128 * 1024 * 1024) return null;
    return entry.getData().toString('utf8');
  }
  return null;
}
function getSliceLayers(rec) {
  if (!rec || rec.fileCleaned || !rec.filePath) return null;
  const stat = fs.statSync(rec.filePath);
  const key = `${rec.id}:${stat.mtimeMs}:${stat.size}`;
  if (slicePreviewCache.has(key)) return slicePreviewCache.get(key);
  const text = readGcodeFromRecord(rec);
  if (!text) return null;
  const { parseGcodeLayers, compactLayers } = require('../services/gcodeLayers');
  const layers = compactLayers(parseGcodeLayers(text));
  while (slicePreviewCache.size >= 6) slicePreviewCache.delete(slicePreviewCache.keys().next().value);
  slicePreviewCache.set(key, layers);
  return layers;
}

// ---------- 列表 slim DTO（2026-11-04 审批台分页批） ----------
// 【dual-consumer：routes/reservations.js 列表端点（全量/分页两分支）——当前单消费者，
// 但与 index.js 的 RESERVATION_QUERY_KEYS 分页口径成对，放 shared 防 DTO 漂移】
// 审查修复（v62）：列表 DTO 收敛——服务端绝对路径（filePath/sourceFile.storedPath）
// 不下发（信息泄露面 + 前端无消费点）；详情端点 /:id 仍带全量供审批/复核
// v82 续刀（曼波反馈「有些界面打开要加载半天」）：实测列表 218KB——大头是每单拖着
// 完整 spatial（3D 标注坐标数组，列表页零消费）与 modelFeatures（体检快照，
// 审批走 /fit 端点）。逐单精简后列表约缩 5-10 倍；详情端点 /:id 全量不变
// v83b 实测续刀：裁后仍 210KB——remaining 大头=history（每条含 note 全文）、
// embeddedParams.params（全量参数，列表只显示前 5 项）、spatial 摘要。继续精简：
//  · history 截最近 4 条（详情页看全量）
//  · embeddedParams 只留 {estMinutes, filaments, machineModel} + params 前 6 键
//  · processParams 列表页显示前 10 项 → 传全量浪费，只传前 12 键 + 总数
function slimReservation(r) {
  const slim = {
    ...r,
    filePath: undefined,
    sourceFile: Array.isArray(r.sourceFile)
      ? r.sourceFile.map((sf) => ({ ...sf, storedPath: undefined }))
      : (r.sourceFile ? { ...r.sourceFile, storedPath: undefined } : undefined),
    // 大对象裁剪：列表页不消费，详情页才要
    modelFeatures: undefined,
    spatial: Array.isArray(r.spatial)
      ? r.spatial.map((a) => ({ tool: a.tool, loadType: a.loadType, loadNature: a.loadNature, loadMagnitude: a.loadMagnitude }))
      : r.spatial,
  };
  if (slim.history && slim.history.length > 4) {
    slim.historyTruncated = slim.history.length;
    slim.history = slim.history.slice(-4);
  }
  // v83b 续：history 列表只显示最近 2 条（前端 slice(-2)）→ 服务端截到 2 条 + 计数；
  // spatial 列表零消费（spatialLabel 只吃本地标注器回调的 anns）→ 整个剔除
  if (slim.history && slim.history.length > 2) {
    slim.historyTruncated = slim.history.length;
    slim.history = slim.history.slice(-2);
  }
  slim.spatial = undefined;
  if (slim.embeddedParams && slim.embeddedParams.params) {
    const keys = Object.keys(slim.embeddedParams.params);
    if (keys.length > 6) {
      const slimParams = {};
      for (const k of keys.slice(0, 6)) slimParams[k] = slim.embeddedParams.params[k];
      slim.embeddedParams = { ...slim.embeddedParams, params: slimParams, paramsTotal: keys.length };
    }
  }
  if (slim.processParams && typeof slim.processParams === 'object') {
    const keys = Object.keys(slim.processParams);
    if (keys.length > 12) {
      const slimParams = {};
      for (const k of keys.slice(0, 12)) slimParams[k] = slim.processParams[k];
      slim.processParams = slimParams;
      slim.processParamsTotal = keys.length;
    }
  }
  return slim;
}

// v178 P1 修复（审查工位B P1-5/C P2-4）：GET /:id 详情端点此前不过 slim——任意登录成员
// 点详情弹层即可见 filePath/sourceFile[].storedPath 服务器绝对路径+全量 modelFeatures/
// spatial（列表端点这些字段三轮裁剪纪律全裁了，详情端点漏网）。本函数=详情版裁剪：
// 与列表同口径剥路径与大对象，但**保留全量轨迹与完整参数**（列表版截 history=2/params=6
// 是列表行的量——E-5 深链详情弹层与审批复核要全量，不得复用列表版）
function slimReservationDetail(r) {
  if (!r || typeof r !== 'object') return r;
  return {
    ...r,
    filePath: undefined,
    modelFeatures: undefined,
    spatial: undefined,
    sourceFile: Array.isArray(r.sourceFile)
      ? r.sourceFile.map((sf) => ({ ...sf, storedPath: undefined }))
      : (r.sourceFile ? { ...r.sourceFile, storedPath: undefined } : undefined),
  };
}

// 取消/删除权限【dual-consumer：routes/reservations.js（delete/cancel/reprint）
// + index.js 留守端点如后续需要——当前路由组单消费者，权限语义跨端点必须同源】
/** 取消/删除权限：本人（按提交时账号 id，displayName 非唯一键）或 reviewer/admin */
function assertCanManage(user, reservation) {
  if (!reservation) {
    const err = new Error('预约记录不存在');
    err.statusCode = 404;
    throw err;
  }
  if (reservation.submittedBy === user.id || ['reviewer', 'admin'].includes(user.role)) return;
  const err = new Error('只能操作自己的预约');
  err.statusCode = 403;
  throw err;
}

/**
 * 自动分发失败兜底（2026-11-05 抽出，提交链/复刻链共用）：
 *   ① 竞态判定——提交响应窗口内被用户取消属良性，不再通知
 *   ② 通知审批人（人工兜底）
 *   ③ 私信申请人回执（曼波令「出现个人预约没法打的情况给提交人飞书回执」）
 *
 * 为什么必须有 ③：自动分发失败此前只在 error log 留一行，申请人页面只看到单据卡在
 * 「待审批」没有任何解释。R20261118-001 实案：09:27 提交 → 选机降级 → 被跨型号校验拒
 * → 静默转人工 → 11:18 才有人手动批。整整两小时无人知晓。回执带上失败原因与可操作
 * 去路，把黑盒变成可感知。
 *
 * 【dual-consumer：routes/reservations.js 提交链（POST /）+ 复刻链（/:id/reprint）】
 * @param {object} reservation  单据对象（含 id/fileName/applicant/submittedBy）
 * @param {Error}  err          自动审批抛出的错误（err.autoPickFail 携带结构化选机失败原因）
 * @param {string} tag          日志前缀区分来源（''|'（复刻）'）
 */
function handleAutoDispatchFailure(reservation, err, tag = '') {
  const cur = reservationStore.get(reservation.id);
  if (cur && cur.status !== config.status.PENDING_REVIEW) {
    console.log(`[自动分发] ${reservation.id}${tag} 已被取消/流转（${cur.status}）——竞态良性，不再通知`);
    return;
  }
  console.error(`[自动分发] ${reservation.id}${tag} 自动通过失败（转人工审批）:`, err.message);
  // ① 审批人兜底（人工接力）
  try {
    reservationService.notifyReviewers(reservation).catch(() => {});
  } catch { /* 通知失败不影响主流程 */ }
  // ② 申请人回执——说清「没打」+「为什么」+「怎么办」
  const pick = err.autoPickFail || null;
  let reason;
  if (pick && pick.kind === 'noSameModel') {
    const model = pick.machineModel || '未知';
    const candNote = pick.candidates && pick.candidates.length
      ? `当前可派单的机器是 ${pick.candidates.join('、')}，型号与文件不符。`
      : '当前没有任何空闲且在线的机器。';
    reason = `这件是「${model}」机型切片的，但该型号机现在用不了（掉线或正在打印）。${candNote}`
      + '切片文件的内嵌机型锁死了切片参数，换别的型号打不了（会机端拒收或打废）。';
  } else if (pick && pick.kind === 'noCandidate') {
    reason = `当前没有空闲且在线的机器可接单（文件内嵌机型 ${pick.machineModel || '未知'}）。`;
  } else {
    reason = err.message;
  }
  reservationService.notifyApplicantDm(
    reservation.id,
    `你的打印申请暂时没能自动开打：${reason}\n`
    + '已转人工处理，审批人会和机器协调后安排。你不用重新提交，等消息就行。',
  );
}

// 网格下发（3D 标注工房用）：模型文件 → 抽稀网格 JSON（≤12 万面，浏览器可渲染）
/** 模型文件 → 3D 预览网格【dual-consumer：routes/training.js /mesh
 *  + routes/reservations.js /:id/mesh】（训练标注工坊与审批台 Z 截面预览共用；
 *  超 80MB 由调用方拦截——D 线拆分第三步（2026-12-05）起 index.js 无消费点） */
async function buildMeshPreview(fileBuffer, fileName) {
  const mf = require('../services/modelFeatures');
  let parsed;
  if (/\.3mf$/i.test(fileName)) {
    // 注意：用 parse3mfModel 拿原始网格（analyze3mf 的对象是分析结果，不含几何）
    const r = mf.parse3mfModel(fileBuffer);
    if (r.error || !r.objects.length) {
      // 已切片 3mf（2026-10-18 曼波反馈）：内部只有 gcode 与缩略图、没有模型网格——
      // 返回切片展示要素供前端友好降级；两者都缺才保留原错误
      const artifacts = require('../services/sliceArtifacts').extractSlicedArtifacts(fileBuffer);
      if (artifacts) return artifacts;
      throw new Error(r.error || '3mf 内无可渲染网格');
    }
    parsed = r.objects[0]; // 多零件取首件（v1 标注以主零件为界）
  } else if (require('../utils/stepMesh').isCadFile(fileName)) {
    // STEP/IGES：occt WASM 网格化（2026-10-15 支持 step 解析）
    parsed = await require('../utils/stepMesh').parseCadToParsed(fileBuffer, fileName);
  } else {
    parsed = mf.parseStl(fileBuffer);
  }
  if (parsed.error) throw new Error(parsed.error);
  const { positions, faces, triangles } = parsed;
  const MAX_VIEW_FACES = 120000;
  const skip = Math.max(1, Math.ceil(triangles / MAX_VIEW_FACES));
  const outFaces = [];
  for (let t = 0; t < triangles; t += skip) outFaces.push(faces[t * 3], faces[t * 3 + 1], faces[t * 3 + 2]);
  return {
    positions: Array.from(positions),
    faces: outFaces,
    faceCount: outFaces.length / 3,
    originalFaceCount: triangles,
    decimated: skip > 1,
    skip,
  };
}

// 上传中间件【dual-consumer：routes/print.js + routes/training.js 上传口
// + routes/reservations.js 提交口（POST /）——multer 实例/白名单/上限必须同源；
// D 线拆分第三步（2026-12-05）起 index.js 无上传端点，仅消费 findApiPrinter】
// 模型/切片扩展名白名单（审查批：拒任意文件）。gcode 系=闪铸切片产物（2026-10-14
// 双品牌批）：与 3mf 同走「审批直通」（参数已定，引擎不定档），分发时按品牌分流
const MODEL_EXT_RE = /\.(stl|step|stp|3mf|obj|gcode|gx|g)$/i;
const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, reservationStore.UPLOAD_DIR),
    filename: (req, file, cb) =>
      cb(null, `${Date.now()}-${Math.round(Math.random() * 1e6)}${path.extname(file.originalname || '')}`),
  }),
  fileFilter: (req, file, cb) => {
    if (MODEL_EXT_RE.test(file.originalname || '')) return cb(null, true);
    cb(new Error('仅接受 .stl / .step / .stp / .3mf / .obj 模型文件'));
  },
  limits: { fileSize: 200 * 1024 * 1024 }, // 模型/切片文件上限 200MB
});

// v121 抓手③：机×料时长校准系数（排队池 ETA 用机校准值）【dual-consumer：
// routes/print.js（policy 窗口 dispatch.durationBias 字段）+ routes/dispatch.js
// （queue 端点——原 index.js 两处同构 try/catch IIFE 于 D 线拆分第三步 2026-12-05
// 收敛为单一实现）；dispatchLearning 失败降级 null，不阻塞窗口响应】
function getDurationBias() {
  try { return require('../services/dispatchLearning').durationBias(reservationStore.list()); } catch { return null; }
}

module.exports = {
  findApiPrinter, getSliceLayers, readGcodeFromRecord,
  slimReservation, slimReservationDetail, assertCanManage, handleAutoDispatchFailure, buildMeshPreview,
  upload, getDurationBias,
};
