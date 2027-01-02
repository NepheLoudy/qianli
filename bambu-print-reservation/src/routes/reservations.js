// D 线路由拆分第二步（2026-12-05 G 工位）：reservations 路由组——原 index.js 全部
// /api/reservations/* 端点（21 个）整体迁入，index.js 只留一行挂载（printers 挂载行之后）。
//
// ⚠️ 组内纪律（同 printers.js）：字面路径（/、/status/pending-review、/status/printing、
//    /status/completed）永远排在第一条 :id 路由之前——Express 按注册序匹配，
//    新增字面路径必须插到第一条 :id 路由之前，不得追加到文件尾部。
//
// 辅助函数纪律：slimReservation/assertCanManage/handleAutoDispatchFailure/buildMeshPreview/
// upload（multer）从 ./shared 导入（index.js 留守端点共用同一份），禁止复制第二份。
// sliceRunCache（自动切片预览缓存）/RESERVATION_QUERY_KEYS/normalizeQueryValue/
// REPRINT_ALLOWED_STATUSES 仅本组消费，随组走。
const express = require('express');
const fs = require('fs');
const path = require('path');
const { requireUser } = require('../auth');
const config = require('../config');
const dispatcher = require('../services/dispatcher');
const reservationService = require('../services/reservation');
const reservationStore = require('../services/reservationStore');
const processRules = require('../services/processRules');
const printerManager = require('../printer/manager');
const {
  getSliceLayers, slimReservation, slimReservationDetail, assertCanManage,
  handleAutoDispatchFailure, buildMeshPreview, upload,
} = require('./shared');

const router = express.Router();

// ---------- 字面路径段（:id 之前——遮蔽防线，见文件头纪律） ----------

// 带任一分页/过滤参数 → 分页形态响应 { records, total, page, pageSize }；全不带 → 数组（旧前端零破坏）
const RESERVATION_QUERY_KEYS = ['page', 'pageSize', 'status', 'q', 'from', 'to', 'sort'];

// express 多值键（q=a&q=b）会把 req.query 字段变成数组——store.query 的 typeof 守卫会把数组静默降级为
// 「未提供」（过滤无声失效），这里归一为末值（与 PHP/Flask last-wins 惯例一致），保住查询语义
function normalizeQueryValue(v) {
  return Array.isArray(v) ? v[v.length - 1] : v;
}

// v177 页内取件码透出（②②批次）：码=一次性强确认凭证（skipVisual 直摘），DM 通道只发
// 本人——页内同权限口径：仅申请人本人与 reviewer/admin 可见，其余请求者响应里不出码
// 字段。绝不挂 /api/dispatch/queue（全员可读端点）。
function withPickupCodes(list, req) {
  const privileged = !!req.user && ['reviewer', 'admin'].includes(req.user.role);
  return list.map((r) => {
    const mine = !!req.user && r.submittedBy === req.user.id;
    if (!mine && !privileged) return r;
    const pk = dispatcher.getPickupCodeFor(r.id);
    return pk ? { ...r, pickupCode: pk.code, pickupCodeExpiresAt: new Date(pk.expiresAt).toISOString() } : r;
  });
}

router.get('/', requireUser(), async (req, res) => {
  try {
    const isQuery = RESERVATION_QUERY_KEYS.some((k) => req.query[k] !== undefined);
    if (isQuery) {
      // 分页/过滤参数归一后透传 store.query()（容错钳制在存储层统一做）
      const queryOpts = {};
      for (const k of RESERVATION_QUERY_KEYS) {
        if (req.query[k] !== undefined) queryOpts[k] = normalizeQueryValue(req.query[k]);
      }
      const { records, total, page, pageSize } = reservationStore.query(queryOpts);
      return res.json({ records: withPickupCodes(records.map(slimReservation), req), total, page, pageSize });
    }
    const reservations = await reservationService.getAllReservations();
    res.json(withPickupCodes(reservations.map(slimReservation), req));
  } catch (err) {
    console.error('获取预约列表失败:', err);
    res.status(500).json({ error: err.message });
  }
});

router.get('/status/pending-review', requireUser(), async (req, res) => {
  try {
    const reservations = await reservationService.getPendingReviewReservations();
    res.json(reservations);
  } catch (err) {
    console.error('获取待审批预约失败:', err);
    res.status(500).json({ error: err.message });
  }
});

router.get('/status/printing', requireUser(), async (req, res) => {
  try {
    const reservations = await reservationService.getPrintingReservations();
    res.json(reservations);
  } catch (err) {
    console.error('获取打印中预约失败:', err);
    res.status(500).json({ error: err.message });
  }
});

router.get('/status/completed', requireUser(), async (req, res) => {
  try {
    const reservations = await reservationService.getCompletedReservations();
    res.json(reservations);
  } catch (err) {
    console.error('获取已完成预约失败:', err);
    res.status(500).json({ error: err.message });
  }
});

// 提交口（POST /，2026-12-05 G 工位调整：物理上移到 :id 段之前——组内纪律
// 「字面路径在 :id 前」覆盖所有方法，自检 IIFE 拦任何漂移）

router.post('/', requireUser(), upload.fields([
  { name: 'file', maxCount: 1 },
  { name: 'sourceFile', maxCount: 12 }, // CAD 源文件配对（2026-10-27 曼波令；v79 多模型：一份切片多件源文件批量配对）
]), async (req, res) => {
  const removeUploads = (...files) => {
    for (const f of files) { if (f) { try { fs.unlinkSync(f.path); } catch { /* 已不存在 */ } } }
  };
  // 审查修复（v62）：file/srcFile 必须声明在 try 外——catch 清理临时文件要引用它们，
  // 越块引用 ReferenceError 会让 Express 4 的 async rejection 直接崩进程（提交被打回即触发）
  const file = req.files && req.files.file && req.files.file[0];
  const srcFiles = (req.files && req.files.sourceFile) || [];
  const srcFile = srcFiles[0] || null; // 兼容旧单件消费点（上传/清理路径）
  try {
    if (!file) return res.status(400).json({ error: '缺少文件（multipart 字段名 file）' });
    const body = req.body || {};
    const fileName = Buffer.from(file.originalname || 'unnamed', 'latin1').toString('utf8');
    // CAD 源文件（可选）：仅切片直通单有意义的配对——STEP/STL 真网格 ↔ 切片文件的专家
    // 参数，训练入库时自动配对提取真几何特征（gcode-estimate 的升级）。非 CAD 格式打回
    let sourceFileMeta = null;
    // v79 多源文件（一份切片一盘多件）：全部校验+归档；单件保持对象形态向后兼容
    if (srcFiles.length) {
      const metas = [];
      for (const sf of srcFiles) {
        const srcName = Buffer.from(sf.originalname || '', 'latin1').toString('utf8');
        // v83：OBJ 从未真正可分析（analyzeStl/analyzeStep/analyze3mf 三分支皆不收，
        // 此前静默配不上对）——提交口直接打回讲清楚
        if (!/\.(step|stp|stl)$/i.test(srcName)) {
          removeUploads(file, ...srcFiles);
          return res.status(400).json({ error: `配对源文件需为 STEP/STL 格式（收到「${srcName}」）——切片文件本身请走 file 字段` });
        }
        metas.push({ originalName: srcName, storedPath: sf.path, size: sf.size });
      }
      sourceFileMeta = metas.length === 1 ? metas[0] : metas;
    }
    // 已切片产物=审批直通（2026-10-14 扩：闪铸 gcode 系与 3mf 同语义——参数已定，
    // 引擎不定档不越俎代庖；分发引擎按品牌分流：3mf→拓竹 / gcode→闪铸）
    // **2026-11-06 曼波令终裁：纯 .gcode/.gx/.g 一律封死**——纯刀轨无网格/参数配对进不了
    // 训练回路；拓竹机 project_file 对裸 gcode 秒 FAILED 84033581（两种 param 形态实拒）。
    // 两品牌切片产物统一走 .gcode.3mf（闪铸分发链从 3mf 提取内嵌 gcode 照旧直发）
    if (/\.(gcode|gx|g)$/i.test(fileName)) {
      removeUploads(file, ...srcFiles);
      return res.status(400).json({
        error: '不再接受纯 .gcode 文件——请在切片软件完成切片后「导出切片文件」（.gcode.3mf）再提交（拓竹/闪铸皆同此口径）',
      });
    }
    const isSliced = /\.3mf$/i.test(fileName);
    const is3mf = /\.3mf$/i.test(fileName);

    // v155 复合件实体配对（曼波令「切片里的多个实体一一匹配对应模型」）：多源 + 切片
    // 直通单提单时即按 plate_1.json 实体名直配落档——切片器把「实体名=源文件名」原样
    // 内嵌（R20261128-002 实证），纯名字级操作零几何解析不拖慢提交；同名歧义/漏配
    // 留给训练入库的几何签名兜底重判
    let modelPairs = null;
    if (Array.isArray(sourceFileMeta) && sourceFileMeta.length >= 2 && isSliced) {
      try {
        const plateObjs = require('../services/modelFeatures').parseSliceObjects(fs.readFileSync(file.path));
        if (plateObjs.length) {
          const namePairs = require('../services/multiModelMatch').matchByName(
            plateObjs,
            sourceFileMeta.map((sf) => ({ name: sf.originalName })),
          );
          if (namePairs.length) {
            modelPairs = namePairs.map((p) => ({
              sliceObjectName: plateObjs[p.sliceIdx].name,
              modelFile: sourceFileMeta[p.modelIdx].originalName,
              instanceCount: plateObjs[p.sliceIdx].instanceCount || 1,
              byName: true,
              distance: 0,
              lowConfidence: false,
            }));
          }
        }
      } catch (err) {
        console.warn(`[提单] 实体配对失败（不阻塞提交）: ${err.message}`);
      }
    }

    // 工况勾选与 3D 标注：**切片直通单同样收集**（2026-10-16 曼波定：切片参数由工况×几何
    // 共同决定——纯 3mf 无标注工况，入库训练无意义；直通单的勾选不作定档，仅作样本底料）
    let selection = {};
    let spatial = [];
    try {
      selection = body.selection ? JSON.parse(body.selection) : {};
      // 3D 标注随单存档（v56）：载荷工况由标注驱动，标注底料与训练样本同构入库
      spatial = require('../utils/spatialSanitize').sanitizeSpatial(
        body.spatial ? JSON.parse(body.spatial) : []
      );
    } catch {
      try { removeUploads(file, ...srcFiles); } catch { /* 已不存在 */ }
      return res.status(400).json({ error: 'selection/spatial 不是合法 JSON' });
    }
    // 使用场景必填（2026-10-18 曼波令；标注/预约台双入口同口径，服务端兜底）
    if (!require('../services/taxonomy').isSceneSelected(selection)) {
      try { removeUploads(file, ...srcFiles); } catch { /* 已不存在 */ }
      return res.status(400).json({ error: '请勾选「使用场景」（必填）', details: ['使用场景是必填项——在需求标签区顶部勾选至少一项'] });
    }
    // 放置平面四元数（2026-10-16）：3D 工坊 Place on Face 的累计旋转随单存档——
    // 标注坐标在放置后的朝向帧里，此值即朝向帧↔原始文件坐标系的换算桥（切片烘焙/解义用）
    let placement = null;
    if (body.placement) {
      try {
        const q = JSON.parse(body.placement);
        if (Array.isArray(q) && q.length === 4 && q.every((v) => Number.isFinite(Number(v)))) placement = q.map(Number);
      } catch { /* 非法忽略，不阻塞提交 */ }
    }

    // v155k 手滑双交防护（江晨曦 012/013 二连打实案：成功响应被网络抖动吞掉，提交人
    // 看到「网络错误」52 秒后重交同文件 → X1C 同件连打两份）。同账号+同文件名+同大小
    // 且已有单仍在活跃态（待审批/排队/打印链）→ 180 秒内 409 打回并指明已有单号；
    // 过窗或旧单已终态则放行（刻意重复打印不受影响）
    {
      const ACTIVE = new Set(['待审批', '排队中', '准备中', '切片中', '打印中']);
      const cutoff = Date.now() - 180 * 1000;
      const dup = require('../services/reservationStore').list().find((r) => {
        if (r.submittedBy !== req.user.id && r.applicant !== req.user.displayName) return false;
        if (r.fileName !== fileName || Number(r.fileSize) !== Number(file.size)) return false;
        if (!ACTIVE.has(String(r.status || ''))) return false;
        const t = new Date(r.createdAt).getTime();
        return Number.isFinite(t) && t >= cutoff;
      });
      if (dup) {
        removeUploads(file, ...srcFiles);
        return res.status(409).json({
          error: `180 秒内已提交过同文件（${dup.id}，当前状态：${dup.status}，机：${dup.assignedPrinter || dup.printer || '待分配'}）——系统正在处理，无需重交；如确要重复打印请 3 分钟后再交或用「复刻」`,
        });
      }
    }

    // 需求链路才定档；3mf 直通（参数内嵌，快照置空并在页面标注）。
    // 定档需 modelFeatures（特征派生输入）——故快照解析先行（无副作用，原位置在下方）
    // 需求链路单的几何体检快照解析（2026-10-11 引入；2026-10-15 挪前供依据）：
    // 只收白名单数值键，防伪造膨胀；无/解析失败为 null
    // 需求链路才定档；3mf 直通（参数内嵌，快照置空并在页面标注）。
    // v64：3mf 先分「切片产物 / 工程件」——工程件（无 plate gcode，MakerWorld 下载/
    // Studio 工程另存）自解析网格改走需求链自动切片：内嵌作者参数为基线，工况修正叠加
    let embeddedParams = null;
    let estMinutes = null;
    let isSlicedFinal = isSliced;
    let engineeringBaseline = null;
    let engineeringMeta = null; // {parts, triangles} 工程件自解析元信息（审批展示用）
    let engineeringMesh = null; // 合并网格（体检用，解析一次复用）
    if (isSliced && is3mf && file.size > 50 * 1024 * 1024) {
      // v83 审查修复：>50MB 超出安全探测上限（解压内存闸），无法验证是否真切片——
      // 按「已切片」直通会把工程件放进真机打出 84033582 类失败（v64 设闸的初因），硬拦
      try { removeUploads(file, ...srcFiles); } catch { /* 已不存在 */ }
      return res.status(400).json({
        error: `「${fileName}」超过 50MB，无法验证是否为已切片产物`,
        details: ['请在 Bambu Studio 完成切片后「导出切片文件」再提交（通常 <50MB），或改传 STEP/STL 源文件走自动切片'],
      });
    }
    if (isSliced && is3mf) {
      // v83 收紧：hasSlicedGcode 已判定「非切片产物」后，工程件解析的任何异常都硬拦，
      // 不得落回「按切片产物继续」旁路（否则闸门形同虚设）；读取失败（无法判定）才放行直通
      let looksSliced = null;
      try {
        looksSliced = require('../services/slicerExtract').hasSlicedGcode(fs.readFileSync(file.path));
      } catch (err) {
        console.warn('[提交] 切片产物探测读取失败:', err.message);
      }
      if (looksSliced === false) {
        // v155o（2026-01 曼波令「为什么没有硬性禁止」）：闪铸系**工程 3mf** 曾硬性禁止提交
        // ——当时闪铸无自动切片档，工程件进来必然转人工躺平（R20261201-001 实案）。
        // v187：闪铸档已接入（Orca 2.4.2 Flashforge 档，2026-12-19 实测可切）→ 该硬拒闸
        // 前提消失，改为**放行**（工程 3mf 按目标机型现场重切，与 stl/step 同族）。
        // 保留解析失败/空网格的兜底打回（那两条是真失败：拆不出网格无法切）。
        let eng = null;
        let engErr = null;
        try { eng = require('../utils/engine3mf').parseEngineering3mf(fs.readFileSync(file.path)); } catch (err) { engErr = err; }
        if (!eng || !eng.ok) {
          try { removeUploads(file, ...srcFiles); } catch { /* 已不存在 */ }
          return res.status(400).json({
            error: `「${fileName}」是未切片的工程 3mf，但自动解析失败：${(eng && (eng.error || eng.reason)) || (engErr && engErr.message) || '未知原因'}`,
            details: ['请在 Bambu Studio 打开并完成切片后「导出切片文件」再提交'],
          });
        }
        isSlicedFinal = false;
        engineeringMesh = eng.mesh;
        engineeringMeta = { parts: eng.parts, triangles: eng.mesh.triangles };
        // 内嵌作者参数 → 提取器（project_settings 优先）白名单映射；机型/耗材同时透出
        // 供程序初审（跨机型品牌族警告）与审批台展示（source=engineering 区别直通单）。
        // 参数提取失败不推翻闸门结论（isSlicedFinal 已定），仅降级为无内嵌基线
        try {
          const ext = require('../services/slicerExtract').extractFrom3mf(fs.readFileSync(file.path));
          engineeringBaseline = ext.params || null;
          embeddedParams = {
            source: 'engineering', params: ext.params || {}, estMinutes: null,
            bedType: ext.bedType || null, filaments: ext.filaments || [],
            machineModel: ext.machineModel || null,
            nozzleDiameters: ext.nozzleDiameters || [], // v97 同口径（工程件通常无 slice_info，缺省空）
            sliceWarnings: ext.sliceWarnings || [],
          };
        } catch (err) {
          console.warn('[提交] 工程 3mf 内嵌参数提取失败（闸门照过，参数走规则基线）:', err.message);
        }
      }
    }

    let modelFeatures = null;
    if (!isSlicedFinal && engineeringMeta) {
      // 工程件自解析体检（前端不解析 3mf，服务端补快照供特征派生/学习回路）
      const stats = require('../services/modelFeatures').analyzeMesh(engineeringMesh);
      if (!stats.error) {
        modelFeatures = {
          triangles: Number(stats.triangles) || 0,
          vertices: Number(stats.vertices) || 0,
          bbox: stats.bbox || null,
          volumeCm3: Number(stats.volumeCm3) || 0,
          overhang: stats.overhang || null,
          contact: stats.contact || null,
          curvedPct: Number(stats.curvedPct) || 0,
          holes: stats.holes || null,
          mesh: stats.mesh || null,
          suggested: (stats.suggestions && stats.suggestions.selection) || {},
          engineering: true, // 工程自解析标记（学习回路/审批展示区分来源）
        };
      }
    }
    if (!isSlicedFinal && body.modelFeatures) {
      try {
        const raw = JSON.parse(body.modelFeatures);
        if (raw && raw.ok === true) {
          modelFeatures = {
            triangles: Number(raw.triangles) || 0,
            vertices: Number(raw.vertices) || 0,
            bbox: raw.bbox || null,
            volumeCm3: Number(raw.volumeCm3) || 0,
            overhang: raw.overhang || null,
            contact: raw.contact || null,
            curvedPct: Number(raw.curvedPct) || 0,
            holes: raw.holes || null,
            mesh: raw.mesh || null,
            suggested: (raw.suggestions && raw.suggestions.selection) || {},
          };
        }
      } catch { /* 非法 JSON 忽略，不阻塞提交 */ }
    }

    let applied = null;
    let modelProvenance = null;
    if (!isSlicedFinal) {
      // 特征派生（2026-10-15）：spatial 标注 + 几何体检 → feat 字典进规则条件
      // （拟合规则引用 feat.*；载荷→勾选折算仍在前端完成）
      const feat = require('../services/featureDerive').deriveFeatures(spatial, modelFeatures, selection);
      // v64：工程 3mf 自解析单以内嵌作者参数为基线（白名单过滤在 applyRules 内），
      // 规则引擎工况修正照常叠加；STEP/STL 单仍从出厂基线起算
      applied = processRules.applyRules(selection, {
        material: body.materialType,
        feat,
        ...(engineeringBaseline ? { baseline: engineeringBaseline } : {}),
      });
      if (applied.blocked) {
        try { removeUploads(file, ...srcFiles); } catch { /* 已不存在 */ }
        return res.status(400).json({ error: '需求勾选存在硬冲突', details: applied.errors, warnings: applied.warnings });
      }
      // 参数智能层（v60）：规则库基线 → 学习模型修正。shadow=建议只随单存档（审批台
      // 展示不生效）；active=数值参数按置信度门限逐项替换。枚举/材料/朝向参数模型不碰。
      try {
        const pm = require('../services/paramModel').applyToParams(
          applied.params,
          { selection, modelFeatures, feat },
          require('../services/paramModelStore').getActive(),
        );
        applied.params = pm.params;
        modelProvenance = pm.provenance;
      } catch (err) {
        console.warn('[参数智能层] 模型修正失败（保持规则基线）:', err.message);
      }
    }

    // 3mf 审批透明化（2026-10-06）：提取文件内嵌切片参数摘要随单存档——审批人
    // 不用下载文件开 Bambu Studio 就能看参数。提取失败不阻塞提交（摘要置空）；
    // 大于 50MB 跳过提取（adm-zip 需整文件进内存，大文件会拖垮提交请求）。
    // v64：仅**切片产物**走本段（工程件已改道需求链，isSlicedFinal=false）。
    // 2026-11-06 曼波令：纯 .gcode 提交口已拒收（指纹段随之退役）——切片件=3mf 单口径
    if (isSlicedFinal && is3mf) {
      if (file.size > 50 * 1024 * 1024) {
        console.log(`[提交] 3mf 过大（${Math.round(file.size / 1048576)}MB），跳过参数提取`);
      } else {
        try {
          const extracted = require('../services/slicerExtract').extractFrom3mf(fs.readFileSync(file.path));
          // 双保险闸（正常已被前置工程探测改道；此处兜底防御竞态/边界）
          if (extracted.sliced === false) {
            try { removeUploads(file, ...srcFiles); } catch { /* 已不存在 */ }
            return res.status(400).json({
              error: '「' + fileName + '」是 Bambu Studio 工程文件（未切片）——机端收到后找不到可打印的切片数据。请在 Bambu Studio 完成切片后「导出切片文件」（gcode.3mf）再提交，或改传 STEP/STL 走系统自动切片',
              details: ['工程 3mf 与切片 3mf 的区别：工程件含 3D 模型与设置，切片件含刀轨数据'],
            });
          }
          // v170n（R20261207-007/002 实案）：多板切片产物拒收——切片器排了多个板时
          // （plate_1 空着、刀轨在 plate_2），下发帧 param 找不到板 → 机端 0x0500-4003
          // 解析失败熔断。哪块板是用户要的不明 → 拒收引导单板导出
          if ((extracted.plateGcodeCount || 0) > 1) {
            try { removeUploads(file, ...srcFiles); } catch { /* 已不存在 */ }
            return res.status(400).json({
              error: '「' + fileName + '」是多板切片产物（含 ' + extracted.plateGcodeCount + ' 个板的刀轨，实际在 ' + (extracted.plateGcodePath || '?') + '）——系统按单板下发，多板件机端找不到任务数据会拒打（R20261207-007 实案）。请在切片器左侧板列表删除多余的板、只保留要打的一块，重新「导出切片文件」后再提交',
              details: ['切片器左上板列表：右键多余板 → 删除板，只留一个后重新导出'],
            });
          }
          // v212→v213（同日迭代）：绑定不一致降级为**警告留痕**（不再硬拒）——真泄露口=
          // 未映射声明料（v213 已修：buildAmsMapping 覆盖全部声明料）。绑定形状与泄露的
          // 相关性被 v213 归因修正覆盖；extruderAmsCount 仍随单入档（见 embeddedParams）。
          const bind = require('../services/dispatch/pure').extruderBindingConflict(extracted.extruderAmsCount);
          if (bind && bind.conflict) {
            console.warn(`[提交] ${fileName} ⚠ 喷头-外挂绑定不一致（外挂组 ${bind.groups.join(' 与 ')}）——v213 全声明映射已覆盖自选空间，如再现错料带此标记回报`);
          }
          // 板型/用料清单随单入档（2026-10-16 真单批）：分发帧 bed_type 与 ams 映射的底料
          embeddedParams = {
            source: extracted.source, params: extracted.params, estMinutes: extracted.estMinutes,
            bedType: extracted.bedType || null, filaments: extracted.filaments || [],
            machineModel: extracted.machineModel || null, // 内嵌目标机型（2026-10-16：直通单品牌路由权威）
            extruderAmsCount: extracted.extruderAmsCount || null, // v212 喷头-外挂绑定表（随单入档供分发闸）
            nozzleDiameters: extracted.nozzleDiameters || [], // 切片喷嘴口径（v97 喷嘴硬校验数据源）
            sliceWarnings: extracted.sliceWarnings || [], // 切片器告警（建议级，随单红标展示）
          };
          estMinutes = extracted.estMinutes; // 预计时长随单入档（队列 ETA 用）
        } catch (err) {
          console.warn(`[提交] 3mf 参数提取失败（不影响提交）: ${err.message}`);
        }
      }
    }

    // 程序初审（2026-10-28 曼波令）：切片件提交即预检机型/耗材/占用——机队无同型号机或
    // 机端无对应耗材直接打回；目标机占用只告知排队不拦。模型直投单不初审（机型未定，
    // 现场切片）；初审警告随响应返回前端 toast 展示
    let precheckWarnings = [];
    if (embeddedParams) {
      const dispatcherSvc = require('../services/dispatcher');
      const verdict = reservationService.precheckSlicedSubmission({
        machineModel: embeddedParams.machineModel,
        filaments: embeddedParams.filaments,
        nozzleDiameters: embeddedParams.nozzleDiameters, // v97 喷嘴口径初审
        sliceWarnings: embeddedParams.sliceWarnings, // v97 切片器告警随单透出（建议级）
        bedType: embeddedParams.bedType, // v170p 板型提示（0500-8051 错配实案联动）
        printers: config.printers,
        apiStates: printerManager.getApiStates(),
        queueInfo: {
          printing: dispatcherSvc.getPrintingSnapshot().map((t) => t.printer),
          holdPrinterIds: dispatcherSvc.listReceiptHold().map((h) => h.printerId),
          queueLength: dispatcherSvc.getQueueSnapshot().length,
        },
      });
      if (verdict.blocked) {
        removeUploads(file, ...srcFiles);
        return res.status(400).json({ error: verdict.errors[0], details: verdict.errors, precheck: true });
      }
      precheckWarnings = verdict.warnings;
      if (isSlicedFinal) {
        precheckWarnings.push('切片件：材料随文件锁定、份数固定 1 份（多份请回切片器排盘，或打完用「复刻」）——表单仅颜色可指定（机端实时装料色板点选）');
      }
    }

    // 指定打印机校验（2026-10-08）：自由文本填错名字此前会静默走自动匹配或永远排队——
    // 显式指定的值必须命中登记清单，拼错当场打回
    if (String(body.assignedPrinter || '').trim()) {
      const wanted = String(body.assignedPrinter).trim();
      const pr = config.printers.find((p) => p.name === wanted);
      if (!pr) {
        try { removeUploads(file, ...srcFiles); } catch { /* 已不存在 */ }
        return res.status(400).json({
          error: `指定打印机「${wanted}」未登记，请从下拉选择（已登记：${config.printers.map((p) => p.name).join('、') || '无——先在 .env PRINTER_HOSTS 登记'}）`,
        });
      }
      // 品牌相容性（2026-10-16 曼波反馈批）：切片格式与机型品牌互不兼容——填错当场打回。
      // v187：未切片模型/工程件（isSlicedFinal=false）豁免——切片前无固有品牌，分发时刻按
      // 目标机型现场切片（拓竹/闪铸各自 Orca 档）；切片产物（isSlicedFinal=true）仍硬拦。
      const prBrand = (printerManager.brandOf && printerManager.brandOf(pr.model)) || 'bambu';
      const fileBrand = require('../services/dispatcher').brandForFileWithMeta(fileName, embeddedParams && embeddedParams.machineModel); // 内嵌机型优先（2026-10-16）
      if (isSlicedFinal && prBrand !== fileBrand) {
        try { removeUploads(file, ...srcFiles); } catch { /* 已不存在 */ }
        return res.status(400).json({
          error: `「${wanted}」是${prBrand === 'flashforge' ? '闪铸' : '拓竹'}机型，打不了${fileBrand === 'flashforge' ? '闪铸 gcode 系' : '拓竹 3mf'}格式——两品牌切片格式互不兼容，请改选对应品牌机型或留空自动匹配`,
        });
      }
      // 机型相容前移（2026-11-06 曼波令「交切片文件锁死机型选择」）：提交时就按内嵌机型
      // 锁死（同型号+互打白名单组）——此前机型校验在审批链才拦，交了再打回体验差；
      // 有指纹才校验（模型直投/无指纹切片件交给审批链 fail-closed）
      const probeModel = embeddedParams && embeddedParams.machineModel;
      // v98 修复（verifier P0）：此处 v96 起引用了一个全仓未声明的变量（笔误），非严格模块
      // 下恒 undefined → 取反恒真——工程件（可换机重切，内嵌作者机型不该锁）也被误锁。
      // 正确语义=只锁切片直通件（工程件/模型直投交审批链 fail-closed）
      if (probeModel && isSlicedFinal) {
        const { modelCompatible } = require('../utils/printerModelKey');
        if (!modelCompatible(probeModel, pr.model, config.machineCompatGroups)) {
          try { removeUploads(file, ...srcFiles); } catch { /* 已不存在 */ }
          return res.status(400).json({
            error: `文件内嵌机型「${probeModel}」，与指定的「${wanted}」（${pr.model}）不同型号——切片 profile 已锁死，不允许跨机型提交。请指定${probeModel}对应的登记机，或用「${pr.model}」重新切片`,
          });
        }
      }
    }

    // v97 曼波令「切片栏锁死」：材料随文件内嵌（表单输入忽略）、份数固定 1（多份=切片器
    // 排盘或打完「复刻」）——表单只留颜色可指定
    const slicedMaterial = isSlicedFinal && embeddedParams && Array.isArray(embeddedParams.filaments)
      ? [...new Set(embeddedParams.filaments.map((f) => String(f.type || '').trim()).filter(Boolean))].join('+')
      : null;

    // v124 特种槽手动指定（曼波令）：开关开时 body.prefTray={slot}——轻校验（格式+机队
    // 存在性宽检），严格校验在审批/分发链 resolveTray 兜底
    let prefTrayField = null;
    if (body.prefTray) {
      const slot = String(body.prefTray.slot || body.prefTray || '').trim();
      if (slot) {
        const exists = printerManager.getApiStates().some((p) => (p.ams || []).some((t) => t.slot === slot));
        if (!exists) {
          try { removeUploads(file, ...srcFiles); } catch { /* 已不存在 */ }
          return res.status(400).json({ error: `指定的 AMS 槽位「${slot}」在机队中不存在——请重新在特种耗材面板选择` });
        }
        prefTrayField = { slot };
      }
    }

    const reservation = await reservationService.createReservation({
      applicant: req.user.displayName, // 发起人 = 登录身份（防冒名），body.applicant 忽略
      submittedBy: req.user.id,        // 归属判定键（本人取消等）
      // 仅文件名需 latin1→UTF-8 还原（文本字段 busboy 已按 UTF-8 解好）
      fileName,
      filePath: file.path,
      fileSize: file.size,
      materialType: slicedMaterial || body.materialType, // 切片件材料随文件（锁死展示）
      color: body.color,
      assignedPrinter: body.assignedPrinter,
      // 高速打印标签联动加急排队（仅需求链路；3mf 加急走表单 isUrgent）
      isUrgent: body.isUrgent === 'true' || body.isUrgent === '1' || selection.fast_mode === true,
      quantity: isSlicedFinal ? 1 : body.quantity, // 切片件份数固定 1
      selection,
      spatial,        // 3D 标注随单存档（v56：载荷工况由标注驱动，底料与训练样本同构）
      placement,      // 放置平面四元数（2026-10-16：Place on Face 累计旋转；未放置为 null）
      processParams: applied ? applied.params : null,
      appliedRules: applied ? applied.applied : [],
      // v124 特种槽手动指定（曼波令「特种耗材可由打印人指定选哪个槽」）：开关开时随单
      // 传 {slot}——轻校验（格式+机队存在性宽检），严格校验在审批/分发链 resolveTray
      ...(prefTrayField ? { prefTray: prefTrayField } : {}),
      modelProvenance, // 参数智能层 provenance（v60；无已采纳模型为 null）
      embeddedParams, // 3mf 内嵌参数摘要（审批透明化；需求链路单为 null）
      estMinutes,     // 3mf 内嵌预估时长（队列 ETA；需求链路单为 null）
      sourceFile: sourceFileMeta, // CAD 源文件配对（训练素材，2026-10-27 提单配对批）
      modelPairs, // v155 复合件实体配对（提单时 plate_1.json 名称直配；无多源为 null）
      modelFeatures,  // STL 几何体检快照（需求链路单；3mf 直通为 null）
    });

    // v85 自动分发（曼波令「审批功能停了，收到文件自动分发」）：autoDispatch 开启时
    // 提交即自动通过入队（硬冲突/程序初审在上游已拦）——审批台降级为复核干预面板。
    // 用正式 approveReservation 走完整语义（样本入库勾选/入队/状态机），审批人记自动分发。
    // v88 审查修复（P0）：必须传 { auto: true }——切片闸豁免+机型学习选机的触发信号，
    // 漏传会让每个切片 3mf 在自动审批时抛「仅对模型直投有效」静默回退人工（v86 实际状态）。
    // v186（曼波裁决 2026-12-19「申请人指定只有切片文件自动指认的，其他情况默认不填，若填了
    // 则遵从」）：申请人在表单填了指定机 → 随单透传，自动审批遵从（指定即权威：忙/持闸/
    // 失联一律入队滞留等待，恢复即自动开打）；留空才走机型学习选机。此前自动分支一律
    // 无视申请人填的机（同型号由就绪度/历史成功率定机）。硬校验（在册/品牌/机型/喷嘴口径）
    // 仍由 approveReservation 的指定段兜底。
    // catch 内先查单据状态：提交响应与异步回调窗口内的用户取消是良性竞态，不再通知审批人
    if (config.dispatch.autoDispatch) {
      setImmediate(() => {
        reservationService.approveReservation(reservation.id, config.dispatch.autoApproverName, '自动分发（审批复核制）', {
          auto: true,
          assignedPrinter: String(reservation.assignedPrinter || '').trim() || undefined,
        })
          .then(() => console.log(`[自动分发] ${reservation.id} 已自动通过入队`))
          .catch((err) => handleAutoDispatchFailure(reservation, err));
      });
    } else {
      reservationService.notifyReviewers(reservation).catch(() => {}); // fire-and-forget
    }
    require('../services/usageReport').reportUsage(req.user.username, 'print-submit').catch(() => {});
    // v155l 提交回执带排队语境（江晨曦 012/013 二连打同族误读：「交了就排队中」被当成
    // 被打回）。自动分发在 setImmediate 异步跑，响应时先按**当下机队/闸态**给一句人话：
    // 有闸说闸、在打说打、有队说序——断掉「排队=被打回」的误读源。
    // v155m 续（曼波令「卡了也告诉他们是机器报错/切片问题，说清楚为什么」）：机器故障挂起
    // 说清报错码人话，排队给出位次——每种「没立刻开打」都有因果一句话
    let queueHint = '';
    if (config.dispatch.autoDispatch) {
      try {
        const holds = dispatcher.listReceiptHold();
        const printers = printerManager.getApiStates();
        const target = String(body.assignedPrinter || '').trim();
        let reason = '';
        if (target) {
          const hp = printers.find((p) => p.name === target);
          const held = hp && holds.some((h) => String(h.printerId) === String(hp.id));
          const printing = hp && ['打印中', 'RUNNING', 'PAUSE'].includes(String(hp.status || hp.gcodeState || ''));
          const faulted = hp && ['FAILED', '故障'].includes(String(hp.gcodeState || hp.status || ''));
          if (faulted) {
            const ec = require('../services/errorCodes');
            const d = ec.describe(Number(hp.failReason) || 0);
            reason = `⚠️ ${target} 机器当前报错挂起${d ? `（${d.desc}）` : `（码 ${hp.failReason || '未知'}）`}——修复清障后自动恢复排队开打，无需重交`;
          } else if (held) reason = `${target} 上一单件还没取——视觉模块工作中：摄像头确认板面清空后即自动开打（约 1-3 分钟），上一单申请人点「确认取件」可立即放行`;
          else if (printing) reason = `${target} 当前有件在打，打完自动接棒`;
        }
        if (!reason) {
          const activeQ = reservationStore.list().filter((r) => r.status === '排队中'
            && new Date(r.createdAt).getTime() > Date.now() - 24 * 3600 * 1000).length;
          reason = activeQ > 0 ? `当前有 ${activeQ} 单排队（你这单是第 ${activeQ + 1} 位），自动分发按序开打` : '机器就绪将立即开打';
        }
        queueHint = `已自动排队：${reason}。排队=正常流，勿重复提交`;
      } catch { /* 提示失败不阻塞提交 */ }
    }
    res.json({ ...reservation, precheckWarnings, queueHint }); // 初审警告/排队语境随单返回前端展示
  } catch (err) {
    console.error('提交预约失败:', err);
    removeUploads(file, ...srcFiles);
    res.status(400).json({ error: err.message, details: err.details, warnings: err.details?.warnings || [] });
  }
});

// ---------- :id 路由段（字面路径（/、/status/*、POST /）已全部声明完毕，以下才允许 :id） ----------

router.get('/:id', requireUser(), async (req, res) => {
  try {
    const { id } = req.params;
    const reservation = await reservationService.getReservationById(id);
    if (!reservation) {
      return res.status(404).json({ error: '预约记录不存在' });
    }
    // v178 P1：详情版裁剪（slimReservationDetail）——剥 filePath/storedPath/modelFeatures/
    // spatial 服务器侧字段，保留全量轨迹与完整参数（E-5 弹层/审批复核消费）
    res.json(withPickupCodes([slimReservationDetail(reservation)], req)[0]);
  } catch (err) {
    console.error('获取预约失败:', err);
    res.status(500).json({ error: err.message });
  }
});

// 切片分层清单（reviewer+）：层号/Z/段数/全层包围盒 + 缩略图地址
router.get('/:id/slice-layers', requireUser('reviewer'), async (req, res) => {
  try {
    const rec = await reservationService.getReservationById(req.params.id);
    if (!rec) return res.status(404).json({ error: '预约记录不存在' });
    const layers = getSliceLayers(rec);
    if (!layers || !layers.length) return res.status(404).json({ error: '该文件无内嵌 gcode（非切片产物或未含 plate_1.gcode）' });
    const bounds = layers.reduce((acc, l) => {
      const [a, b, c, d] = l.bounds;
      return [Math.min(acc[0], a), Math.min(acc[1], b), Math.max(acc[2], c), Math.max(acc[3], d)];
    }, [Infinity, Infinity, -Infinity, -Infinity]);
    res.json({
      count: layers.length,
      layers: layers.map((l) => ({ i: l.i, z: l.z, count: l.segs.length })),
      bounds,
      thumbnail: /\.3mf$/i.test(rec.fileName || '') ? `/api/reservations/${encodeURIComponent(rec.id)}/thumbnail` : null,
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 单层截面（reviewer+）：segments=[[x1,y1,x2,y2]...]（mm，gcode 坐标）
router.get('/:id/slice-layer', requireUser('reviewer'), async (req, res) => {
  try {
    const rec = await reservationService.getReservationById(req.params.id);
    if (!rec) return res.status(404).json({ error: '预约记录不存在' });
    const layers = getSliceLayers(rec);
    if (!layers) return res.status(404).json({ error: '该文件无内嵌 gcode' });
    const layer = layers[Number(req.query.i)];
    if (!layer) return res.status(404).json({ error: '层序号越界' });
    res.json({ i: layer.i, z: layer.z, bounds: layer.bounds, segments: layer.segs });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 3mf 切片缩略图（reviewer+）：Metadata/plate_1.png（切片器自带渲染）
router.get('/:id/thumbnail', requireUser('reviewer'), async (req, res) => {
  try {
    const rec = await reservationService.getReservationById(req.params.id);
    if (!rec) return res.status(404).json({ error: '预约记录不存在' });
    if (rec.fileCleaned || !rec.filePath || !/\.3mf$/i.test(rec.fileName || '')) return res.status(404).json({ error: '无缩略图' });
    const AdmZipMod = require('adm-zip');
    const zip = new AdmZipMod(fs.readFileSync(rec.filePath));
    const entry = zip.getEntry('Metadata/plate_1.png') || zip.getEntry('Metadata/plate_1_small.png');
    if (!entry) return res.status(404).json({ error: '3mf 内无 plate 缩略图' });
    // v240b（文件链审查 P2）：png 条目 8MB 护栏（对齐 sliceArtifacts/slice-preview 口径）——zip 按 header.size
    // 才看得见真实大小，超大声明条目全量解压=单请求内存尖峰
    if (Number(entry.header && entry.header.size) > 8 * 1024 * 1024) return res.status(400).json({ error: '缩略图条目异常（>8MB 上限）' });
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'private, max-age=600');
    res.send(entry.getData());
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ---------- 审批台模型预览（reviewer+，2026-10-18 曼波令）：预约源文件 → 3D 网格，
// 前端用 MeshAnnotator 只读渲染 + Z 轴截面滑块查看「切片长啥样」
router.get('/:id/mesh', requireUser('reviewer'), async (req, res) => {
  try {
    const rec = await reservationService.getReservationById(req.params.id);
    if (!rec) return res.status(404).json({ error: '预约记录不存在' });
    if (rec.fileCleaned) return res.status(410).json({ error: '源文件已过保留期清理，无法预览' });
    if (!rec.filePath) return res.status(404).json({ error: '该单无源文件路径' });
    const buf = await fs.promises.readFile(rec.filePath);
    if (buf.length > 80 * 1024 * 1024) return res.status(413).json({ error: '模型超过 80MB，预览不支持（不影响审批）' });
    res.json(await buildMeshPreview(buf, rec.fileName || ''));
  } catch (err) {
    res.status(400).json({ error: `网格下发失败: ${err.message}` });
  }
});

// 审批台切片回读校验（reviewer+，2026-10-18 P0 框架）：切片产物内嵌参数 ↔ 规则引擎
// 参数 → 拟合度 v2（容差+加权+verdict）与差异表——审批人「专家切得对不对」一屏核对
router.get('/:id/fit', requireUser('reviewer'), async (req, res) => {
  try {
    const rec = await reservationService.getReservationById(req.params.id);
    if (!rec) return res.status(404).json({ error: '预约记录不存在' });
    const processRules = require('../services/processRules');
    const paramFit = require('../services/paramFit');
    const applied = processRules.applyRules(rec.selection || {}, { material: rec.materialType || '' });
    const expert = rec.embeddedParams && rec.embeddedParams.params ? rec.embeddedParams.params : null;
    const fit = expert ? paramFit.compare(applied.params || {}, expert) : null;
    res.json({
      engineParams: applied.params,
      blocked: Boolean(applied.blocked),
      errors: applied.errors || [],
      appliedRules: applied.applied || [],
      expertParams: expert,
      machineModel: (rec.embeddedParams && rec.embeddedParams.machineModel) || '',
      filaments: (rec.embeddedParams && rec.embeddedParams.filaments) || [],
      fit,
      rulesVersion: applied.rulesVersion || null,
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 审批前自动切片预览（reviewer+，2026-10-18 曼波令「step 上传要自动切好给我审批」）：
// 未切片模型单按「目标机 × 份数 × 审批快照参数（processParams）」现场切片——不下载发、
// 不上传打印机，仅产出层截面/缩略图/回读拟合，审批人看到的就是将要实际打印的切片。
// 结果缓存在内存（最多 4 单），按 id 提供单层路段查询；重启即失效（重新生成即可）。
const sliceRunCache = new Map();
router.post('/:id/slice-preview', requireUser('reviewer', 'admin'), async (req, res) => {
  try {
    const rec = await reservationService.getReservationById(req.params.id);
    if (!rec) return res.status(404).json({ error: '预约记录不存在' });
    if (!/\.(stl|step|stp|obj)$/i.test(rec.fileName || '')) {
      return res.status(400).json({ error: '仅未切片模型单需要自动切片预览（已切片单请用切片回读校验）' });
    }
    if (rec.fileCleaned || !rec.filePath) return res.status(410).json({ error: '源文件不可用' });
    const cfg = require('../config');
    const { capabilitiesFor } = require('../printer/capabilities');
    const want = String((req.body && req.body.printerName) || rec.assignedPrinter || '').trim();
    let target = want ? cfg.printers.find((p) => p.name === want) : null;
    if (want && !target) return res.status(400).json({ error: `指定打印机「${want}」未登记` });
    // v187：未指定目标机时预览默认拓竹档（最常见），无拓竹机则退任一登记机——闪铸机型
    // 现已支持自动切片（Orca Flashforge 档），不再写死「无拓竹即不可切片」
    if (!target) target = cfg.printers.find((p) => capabilitiesFor(p.model).brand === 'bambu') || cfg.printers[0];
    if (!target) return res.status(400).json({ error: '机队无登记机型，无法自动切片预览' });
    const autoSlice = require('../services/autoSlice');
    const r = await autoSlice.sliceModel({
      sourcePath: rec.filePath,
      fileName: rec.fileName,
      model: target.model,
      materialType: rec.materialType,
      selection: rec.selection || {},
      params: rec.processParams || undefined, // 审批快照参数优先（规则库演进不改变已审批口径）
      quantity: rec.quantity || 1,
      outDir: path.join(autoSlice.SLICE_DIR, 'preview'),
      placement: rec.placement || null, // 用户手动放置 → 尊重其朝向（不自动改向）
    });
    const AdmZipMod = require('adm-zip');
    const buf = fs.readFileSync(r.outPath);
    const zip = new AdmZipMod(buf);
    const entrySize = (e) => Number((e && e.header && e.header.size) || 0);
    const gcode = zip.getEntry('Metadata/plate_1.gcode');
    const notes = ((r.profiles && r.profiles.notes) || []).slice();
    const tooBigGcode = gcode && entrySize(gcode) > 128 * 1024 * 1024;
    if (tooBigGcode) notes.push('gcode 超过 128MB，层截面预览已省略（缩略图仍可看）');
    const { parseGcodeLayers, compactLayers } = require('../services/gcodeLayers');
    const layers = gcode && !tooBigGcode ? compactLayers(parseGcodeLayers(gcode.getData().toString('utf8'))) : [];
    const bounds = layers.reduce((acc, l) => {
      const [a, b, c, d] = l.bounds;
      return [Math.min(acc[0], a), Math.min(acc[1], b), Math.max(acc[2], c), Math.max(acc[3], d)];
    }, [Infinity, Infinity, -Infinity, -Infinity]);
    const png = zip.getEntry('Metadata/plate_1.png') || zip.getEntry('Metadata/plate_1_small.png');
    const thumbOk = png && entrySize(png) <= 8 * 1024 * 1024;
    sliceRunCache.set(rec.id, { layers, machine: target.model, at: Date.now() });
    while (sliceRunCache.size > 4) sliceRunCache.delete(sliceRunCache.keys().next().value);
    try { fs.unlinkSync(r.outPath); } catch { /* 已不存在 */ }
    res.json({
      machine: target.name,
      model: target.model,
      copies: r.copies,
      objects: r.objects,
      fit: r.fit,
      layers: layers.map((l) => ({ i: l.i, z: l.z, count: l.segs.length })),
      bounds: layers.length ? bounds : null,
      thumbnail: thumbOk ? `data:image/png;base64,${png.getData().toString('base64')}` : null,
      notes,
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
router.get('/:id/slice-preview/layer', requireUser('reviewer', 'admin'), (req, res) => {
  const hit = sliceRunCache.get(req.params.id);
  if (!hit) return res.status(409).json({ error: '自动切片预览已失效——请在审批台重新生成' });
  if (Date.now() - hit.at > 30 * 60 * 1000) { // 30 分钟 TTL：层数据可能较大，不做长期驻留
    sliceRunCache.delete(req.params.id);
    return res.status(409).json({ error: '自动切片预览已过期（超过 30 分钟）——请重新生成' });
  }
  const layer = hit.layers[Number(req.query.i)];
  if (!layer) return res.status(404).json({ error: '层序号越界' });
  res.json({ i: layer.i, z: layer.z, bounds: layer.bounds, segments: layer.segs });
});

router.put('/:id', requireUser('admin'), async (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body;

    if (!status) {
      return res.status(400).json({ error: '状态不能为空' });
    }

    const reservation = reservationStore.get(id);
    if (!reservation) {
      return res.status(404).json({ error: '预约记录不存在' });
    }

    if (status === config.status.REVIEW_APPROVED) {
      await reservationService.approveReservation(id, 'HTTP', '');
    } else if (status === config.status.CANCELLED) {
      await reservationService.cancelReservation(id);
    } else {
      reservationStore.updateStatus(id, status, 'HTTP 状态变更（状态机校验）');
    }

    res.json(reservationStore.get(id));
  } catch (err) {
    console.error('更新预约失败:', err);
    res.status(400).json({ error: err.message });
  }
});

router.delete('/:id', requireUser(), async (req, res) => {
  try {
    const { id } = req.params;
    assertCanManage(req.user, reservationStore.get(id));
    await reservationService.cancelReservation(id);
    res.json({ success: true });
  } catch (err) {
    console.error('取消预约失败:', err);
    res.status(err.statusCode || 400).json({ error: err.message });
  }
});

// ---------- 审批动作（reviewer 及以上；运维台 X-API-Token 走 admin 通道不受影响） ----------

router.post('/:id/approve', requireUser('reviewer', 'admin'), async (req, res) => {
  try {
    const { comment, dispatch, sampleEntry } = req.body || {};
    // v241 审批指定机权限闸（D 域审查 N1 收口，与复刻端点同款口径）：审批人指定受控机时
    // 对该机需有「分发」授权（admin/api-token 恒过；非受控机放行）——此前复刻有闸、审批无闸
    const denyApprove = require('./permGuard').checkPrinterPerm(req.user, (dispatch || {}).assignedPrinter, 'dispatch');
    if (denyApprove) return res.status(403).json({ error: denyApprove });
    const result = await reservationService.approveReservation(req.params.id, req.user.displayName, comment, dispatch || {}, Boolean(sampleEntry));
    require('../services/usageReport').reportUsage(req.user.username, 'print-approve').catch(() => {});
    res.json(result);
  } catch (err) {
    console.error('审批通过失败:', err);
    res.status(400).json({ error: err.message });
  }
});

router.post('/:id/reject', requireUser('reviewer', 'admin'), async (req, res) => {
  try {
    const { comment } = req.body || {};
    const result = await reservationService.rejectReservation(req.params.id, req.user.displayName, comment);
    require('../services/usageReport').reportUsage(req.user.username, 'print-reject').catch(() => {});
    res.json(result);
  } catch (err) {
    console.error('审批驳回失败:', err);
    res.status(400).json({ error: err.message });
  }
});

// 兼容旧端点：/review 按结果转发 approve/reject
router.post('/:id/review', requireUser('reviewer', 'admin'), async (req, res) => {
  try {
    const { id } = req.params;
    const { reviewResult, reviewComment } = req.body;
    if (!reviewResult) {
      return res.status(400).json({ error: '审查结果不能为空' });
    }
    const result = reviewResult === config.reviewResult.APPROVED
      ? await reservationService.approveReservation(id, req.user.displayName, reviewComment)
      : await reservationService.rejectReservation(id, req.user.displayName, reviewComment);
    res.json(result);
  } catch (err) {
    console.error('处理审查结果失败:', err);
    res.status(400).json({ error: err.message });
  }
});

// 复刻（2026-10-08）：已完成单一键带参重提（打坏了重打/帮同学打同款）——
// 服务端复制源文件免重传；需求链路单按当前规则库重新定档；新单走完整审批流。
// 权限（v91 cross-check B3 收口）：本人或 reviewer/admin（assertCanManage，与前端显隐
// 对齐——此前仅 requireUser，任何登录用户可复刻任意状态/任意人的单）；且仅终态单可复刻
// （前端按钮只对 已完成/已取消 显示，后端同步拦截，防 API 直调绕过 UI）。
// 2026-11-05 P2 审查：终态白名单上收到 config.reprintAllowedStatuses——路由层与服务层
// （reprintReservation 内同款门槛）共用同一常量，不再两处清单漂移
const REPRINT_ALLOWED_STATUSES = config.reprintAllowedStatuses;
router.post('/:id/reprint', requireUser(), async (req, res) => {
  try {
    const srcRecord = reservationStore.get(req.params.id);
    assertCanManage(req.user, srcRecord);
    // v220 复刻分发权限：被复刻单的指定机若为受控机，复刻人对该机需有「分发」授权
    // （admin 恒过；非受控机放行）——permGuard.checkPrinterPerm 按名解析
    const denyReprint = require('../routes/permGuard').checkPrinterPerm(req.user, srcRecord.assignedPrinter || srcRecord.printer, 'dispatch');
    if (denyReprint) return res.status(403).json({ error: denyReprint });
    if (!REPRINT_ALLOWED_STATUSES.includes(srcRecord.status)) {
      const err = new Error(`「${req.params.id}」当前状态「${srcRecord.status}」——只有已完成/已取消的单才能复刻`);
      err.statusCode = 400;
      throw err;
    }
    const reservation = await reservationService.reprintReservation(req.params.id, req.user, req.body || {});
    // v91 续（曼波反馈「审批台迭代怎么没有自动分发」）：复刻链路接入自动分发——autoDispatch
    // 开启时复刻新单提交即自动通过入队（镜像 v85 提交链语义：正式 approveReservation 走完整
    // 语义，{ auto: true } 触发切片闸豁免+机型学习选机；v88 P0 教训：漏传会静默回退人工）。
    // 自动通过失败转人工审批（通知审批人）；用户在窗口期取消属良性竞态不再通知
    if (config.dispatch.autoDispatch) {
      setImmediate(() => {
        reservationService.approveReservation(reservation.id, config.dispatch.autoApproverName, '自动分发（审批复核制）·复刻', {
          auto: true,
          assignedPrinter: String(reservation.assignedPrinter || '').trim() || undefined, // v186：复刻单若填了指定机同样遵从
        })
          .then(() => console.log(`[自动分发] ${reservation.id}（复刻自 ${req.params.id}）已自动通过入队`))
          .catch((err) => handleAutoDispatchFailure(reservation, err, '（复刻）'));
      });
    } else {
      reservationService.notifyReviewers(reservation).catch(() => {}); // 人工模式才通知审批人
    }
    require('../services/usageReport').reportUsage(req.user.username, 'print-reprint').catch(() => {});
    res.json(reservation);
  } catch (err) {
    console.error('复刻预约失败:', err);
    res.status(err.statusCode === 403 || err.statusCode === 404 ? err.statusCode : 400).json({ error: err.message, details: err.details, warnings: err.details?.warnings || [] });
  }
});

// 取消：本人取消自己的单，或 reviewer/admin 代管（用户自助取消）
router.post('/:id/cancel', requireUser(), async (req, res) => {
  try {
    assertCanManage(req.user, reservationStore.get(req.params.id));
    res.json(await reservationService.cancelReservation(req.params.id));
  } catch (err) {
    console.error('取消预约失败:', err);
    res.status(err.statusCode || 400).json({ error: err.message });
  }
});

// 取件回执（2026-10-28 曼波令；v99 权限放宽）：任何登录用户可确认已取走打完的件——
// 实验室公共空间，谁看到件被拿走都可以帮点（原本人/reviewer 限制解除）。清回执闸，
// 该机队列下一件才开打；预约单落回执记录（回执人如实记录）。DM 取件码回复链路仍走
// 申请人本人（码只有本人手机上有）
router.post('/:id/receipt', requireUser(), async (req, res) => {
  try {
    const rec = reservationStore.acknowledgeReceipt(req.params.id, req.user);
    // v126 两段化（曼波令「人工视觉双开关」）：确认 → 拍当前照 + 视觉待核（闸保持），
    // reviewer 看基准照 vs 当前照对比后判定 taken/onboard 才真摘闸
    const ack = await dispatcher.acknowledgeReceipt(req.params.id);
    res.json({
      success: true,
      receipt: rec.receipt,
      queueResumed: Boolean(ack.held) && ack.visualPending === false,
      visualPending: ack.visualPending === true,
      baseSnap: ack.baseSnap || null,
      confirmSnap: ack.confirmSnap || null,
    });
  } catch (err) {
    res.status(err.statusCode || 400).json({ error: err.message });
  }
});

// 防护②（D 线三件套之二）：启动时路由表自检——遍历本 router 注册序，任何字面路径
// 落在同方法首条 :id 路由之后即 fail-fast（require 时抛错进程起不来，比路由遮蔽静默
// 回退好排查：/status/* 若被 GET /:id 吞掉会变成「预约记录不存在」类错排）。
// 注：遮蔽只发生在同 HTTP 方法内（Express 按方法×路径注册序匹配）——POST / 提交口
// 在 GET /:id 之后注册不构成遮蔽，自检按方法分组比对。
  (function assertLiteralBeforeParam() {
    const routes = router.stack.filter((l) => l.route).map((l) => l.route);
    for (const method of ['get', 'post', 'put', 'delete']) {
      const paths = routes.filter((r) => r.methods[method]).map((r) => r.path);
      const firstParam = paths.findIndex((p) => p.startsWith('/:'));
      if (firstParam < 0) continue;
      const offenders = paths.slice(firstParam + 1).filter((p) => !p.startsWith('/:'));
      if (offenders.length) {
        throw new Error(`[reservations 路由组] ${method.toUpperCase()} 字面路径 ${JSON.stringify(offenders)} 注册在 :id 之后——会被 :id 遮蔽，必须移到第一条 :id 路由之前`);
      }
    }
  })();

module.exports = router;
