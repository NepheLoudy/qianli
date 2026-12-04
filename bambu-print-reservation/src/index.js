const express = require('express');
// （const http = require('http') 已随 mjpeg 代理端点迁入 routes/printers.js——D 线拆分 2026-12-05）
const { WebSocketServer } = require('ws');
// dotenv 必须最先加载（config 内 require('dotenv').config）：authStore/processRules/
// trainingStore 等服务模块在顶层读 process.env.XXXX 决定存储路径——晚于它们加载
// 会让 .env 的存储路径静默失效、退回项目根默认（2026-10-12 审查发现，账号库
// 实际落在了项目根而非 bambu-data 数据目录）
const config = require('./config');
const { requireApiToken, requireUser, parseCookies, safeEqual } = require('./auth');
const authStore = require('./services/authStore');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
// （multer 与 reservationService 已随 reservations 路由组迁移消失——留守端点经
//  routes/shared 的 upload 实例走上传，审批逻辑经路由组调 reservationService）
// routes/shared 公共辅助（findApiPrinter/buildMeshPreview/upload 等——与各路由组共用，
// 单一来源；import 提前到模块头：upload 在首个上传端点注册时就要就位）
const { findApiPrinter, buildMeshPreview, upload } = require('./routes/shared');
const reservationStore = require('./services/reservationStore');
const processRules = require('./services/processRules');
const dispatcher = require('./services/dispatcher');
const printerManager = require('./printer/manager');
// （BAMBU_FILAMENT_PRESETS/FlashforgeClient 已随 printers 路由组迁入 routes/printers.js——D 线拆分 2026-12-05）
// 指令唯一出口：hub 经 POST /api/chat/command 转发（对话铁律——本仓不消费消息事件）
const { executeCommand } = require('./services/chatService');

// 2026-10-05 路线 A（断飞书审批链）：审批实例/任务/表格事件消费 + 审批对账整体退役
// （approvalService/eventSubscription 已随 v46 遗留清理批删除）；预约真相源改为本地存储
// （reservationStore），审批动作为本服务 HTTP 端点，飞书仅剩群 webhook 播报。

const app = express();

app.use(cors());
// 审批事件/表单可能较大（AGENTS.md 通用坑：express.json 放宽到 2mb）
app.use(express.json({ limit: '2mb' }));

// HTTP → HTTPS 导航自动升级（2026-10-16 曼波反复踩「HTTP 页面没画面」根治）：
// WebCodecs 要求安全上下文，HTTP 非 localhost 下画面必然黑屏。只对**浏览器 HTML 导航**
// （Accept 含 text/html）302 跳转 HTTPS 镜像；API/内部调用（Accept: */* 的 fetch/curl、
// gateway/hub 转发）不受影响。302 而非 301：避免浏览器永久缓存（将来调整端口的余地）
// ⚠️ 内嵌浏览器（Electron/ZCode IAB）豁免（2026-10-16 实锤：IAB 不认系统证书库，
// 跳 HTTPS 落证书错误页反而全瞎）——IAB 留在 HTTP，画面走 MSE（jmuxer）通道
const HTTPS_MIRROR_PORT = Number(process.env.HTTPS_PORT || 3443);
app.use((req, res, next) => {
  const ua = String(req.headers['user-agent'] || '');
  const isEmbedded = /Electron|ZCode\//i.test(ua); // IAB 内嵌内核不重定向
  if (
    req.protocol === 'http' // ⚠️ 仅 HTTP 侧生效——HTTPS 镜像共用同一 app，缺此条件会自我 302 死循环（ERR_TOO_MANY_REDIRECTS 实锤）
    && req.method === 'GET'
    && HTTPS_MIRROR_PORT > 0
    && !isEmbedded
    && String(req.headers.accept || '').includes('text/html')
    && !req.path.startsWith('/api/') // API 路径永不重定向（保险双闸）
  ) {
    return res.redirect(302, `https://${req.hostname}:${HTTPS_MIRROR_PORT}${req.originalUrl}`);
  }
  next();
});

// 前端页面（同源伺服，public/index.html）；HTML 不缓存——页面迭代后浏览器不得吃旧版；
// js/css 同样不缓存（2026-10-12：迭代期启发式缓存让浏览器跑旧脚本，"功能又坏了"类反馈的真凶）
app.use(express.static(path.join(__dirname, '..', 'public'), {
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.html') || filePath.endsWith('.js') || filePath.endsWith('.css')) res.setHeader('Cache-Control', 'no-cache');
  },
}));

// 上传目录预建
fs.mkdirSync(reservationStore.UPLOAD_DIR, { recursive: true });
// multer upload 实例已随 D 线拆分（2026-12-05 G 工位）抽到 routes/shared.js——本文件
// 留守上传口（/api/print/*、/api/training/*）与 routes/reservations.js 提交口共用同一份
// （白名单/上限/落盘目录必须同源），见下方 require('./routes/shared')

// multer/busby 编码实测（2026-10-05，干净进程 codepoint 插桩定案）：
//   file.originalname 按 latin1 解（需显式还原 UTF-8）；
//   multipart 文本字段 busboy 已按 UTF-8 解好——勿二次转换（否则中文反而乱码）

/**
 * 自动分发失败兜底 handleAutoDispatchFailure 与取消/删除权限 assertCanManage
 * 已随 D 线拆分（2026-12-05 G 工位）抽到 routes/shared.js——本文件与
 * routes/reservations.js（提交链/复刻链/取消删除）共用同一份，禁止复制第二份。
 */

app.get('/api/health', (req, res) => {
  // 数据面文件状态（运维可见性：部署漏配项目外路径时在这里一眼看出）
  const fs = require('fs');
  const fileState = (p) => { try { return fs.existsSync(p) ? fs.statSync(p).size : null; } catch { return 'err'; } };
  res.json({
    status: 'ok',
    time: new Date().toISOString(),
    version: require('../package.json').version,
    phase: 'local-webapp', // 路线 A 自建前后端（2026-10-05）
    printers: config.printers.length,
    quietHours: require('./utils/quietHours').getStatus(),
    stores: {
      reservations: fileState(reservationStore.STORE_FILE),
      uploadsDir: fs.existsSync(reservationStore.UPLOAD_DIR),
      auth: fileState(require('./services/authStore').AUTH_FILE),
      rules: fileState(require('./services/processRules').getRulesSnapshot().rulesFile),
      ruleSuggestions: fileState(require('./services/ruleSuggestions').FILE),
      backup: (() => {
        const b = require('./services/backup').getLastRun();
        return b ? { lastCopied: b.copied.length, dir: b.dir } : null;
      })(),
    },
  });
});

// ---------- 账号体系（2026-10-05 第二批：防止未授权使用） ----------
// 注册开放（首位注册者自动 admin，之后均 member）；审批人由 admin 在页面升权。

// 注册重新开放（2026-10-28 曼波令）：账号 + 姓名 + 密码三字段自助注册（authStore
// 校验/首位 admin bootstrap 沿用；可选 REGISTER_INVITE_CODE 邀请码闸）。注册成功
// 直接建立会话（免二次登录）；displayName 即播报/卡片显示的姓名
app.post('/api/auth/register', (req, res) => {
  try {
    const { username, password, displayName, inviteCode } = req.body || {};
    const user = authStore.register({ username, password, displayName, inviteCode });
    const token = authStore.createSession(user.id);
    res.setHeader('Set-Cookie',
      `bambu_session=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${30 * 24 * 3600}`);
    console.log(`[注册] 新账号: ${user.username}（${user.displayName}）role=${user.role}`);
    res.json(user);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/auth/login', (req, res) => {
  try {
    const { username, password } = req.body || {};
    const user = authStore.login(username, password);
    const token = authStore.createSession(user.id);
    res.setHeader('Set-Cookie',
      `bambu_session=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${30 * 24 * 3600}`);
    res.json(user);
  } catch (err) {
    res.status(401).json({ error: err.message });
  }
});

app.post('/api/auth/logout', (req, res) => {
  const token = parseCookies(req).bambu_session;
  if (token) authStore.destroySession(token);
  res.setHeader('Set-Cookie', 'bambu_session=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0');
  res.json({ success: true });
});

// 管理员重置用户密码（2026-10-12）：临时密码随返回值给管理员转交，被重置者会话全清
app.post('/api/auth/users/:id/reset-password', requireUser('admin'), (req, res) => {
  try {
    const temp = 'tmp' + String(Math.floor(1000 + Math.random() * 9000));
    res.json(require('./services/authStore').adminResetPassword(req.params.id, temp));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/auth/me', (req, res) => {
  const user = authStore.resolveSession(parseCookies(req).bambu_session);
  if (!user) return res.status(401).json({ error: '未登录' });
  res.json(user);
});

// 修改密码（登录态 + 旧密码验证；api-token 通道无改密语义，明确拒绝）
app.post('/api/auth/change-password', (req, res) => {
  const token = parseCookies(req).bambu_session;
  const user = authStore.resolveSession(token);
  if (!user || user.id === 'api-token') return res.status(401).json({ error: '未登录' });
  try {
    const { oldPassword, newPassword } = req.body || {};
    authStore.changePassword(user.id, oldPassword, newPassword, token);
    res.json({ success: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 用户管理（admin）：名册 + 角色升降
app.get('/api/auth/users', requireUser('admin'), (req, res) => {
  res.json(authStore.listUsers());
});

app.post('/api/auth/users/:id/role', requireUser('admin'), (req, res) => {
  try {
    res.json(authStore.setRole(req.params.id, (req.body || {}).role));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 绑定飞书 openId（2026-10-28 曼波令「打印进程私信告知申请人」）：admin 在用户管理页
// 为账号填写飞书 open_id——打印完成/失败/取消/驳回等进程事件 DM 到人。自助绑定待 hub
// 透传 senderId 后加绑定指令（当前人工填）
app.post('/api/auth/users/:id/feishu', requireUser('admin'), (req, res) => {
  try {
    res.json(authStore.setFeishuOpenId(req.params.id, (req.body || {}).openId));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 生成飞书绑定码（2026-10-29 自助绑定）：登录态可生成 6 位一次性码（5 分钟，内存态）——
// 用户在飞书给机器人发「/print-bind 码」完成绑定，打印进程事件即可私信到人
app.post('/api/auth/bind-code', requireUser(), (req, res) => {
  try {
    res.json(authStore.createBindCode(req.user.id));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 删除账号（2026-10-29 曼波令）：admin 管理 action——不能删自己/最后一个 admin，
// 该用户全部会话随删失效；历史预约单不受影响（申请人姓名已随单落档）
app.post('/api/auth/users/:id/delete', requireUser('admin'), (req, res) => {
  try {
    res.json(authStore.deleteUser(req.params.id, req.user.id));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ---------- 定制窗口（规则见顶层 AGENTS「机器人后端定制窗口」）：定制项全景只读 ----------

app.get('/api/print/policy', requireUser(), (req, res) => {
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
      list: config.printers.map((p) => ({ id: p.id, name: p.name, model: p.model, brand: require('./printer/manager').brandOf(p.model) })),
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
      durationBias: (() => { try { return require('./services/dispatchLearning').durationBias(reservationStore.list()); } catch { return null; } })(), // v89 时长校准系数
      givenUpCount: (() => { try { return dispatcher.listGivenUp().length; } catch { return null; } })(),
    },
    queue: { waiting: Array.isArray(queue) ? queue.length : null, printingCount: printing ? (Array.isArray(printing) ? printing.length : Object.keys(printing).length) : null },
    reviewResult: config.reviewResult,
  });
});

// 需求标签池窗口（「勾选 → 规则引擎 → 切片」体系第一层，只读全景）：
// 标签定义/映射提示/冲突规则，供运维台展示与「打标指南」文档页取数
app.get('/api/print/taxonomy', (req, res) => {
  res.json(require('./services/taxonomy').getTaxonomy());
});

// 颜色字典窗口（2026-10-08 只读）：提交页颜色栏 datalist 数据源 + 未识别色名提示依据
// （字典外颜色在选机时按「任意颜色」放行——此处把可匹配色集显式暴露给前端校验）
app.get('/api/print/colors', (req, res) => {
  res.json({
    colorNames: Object.keys(config.colorReference),
    colorMap: config.colorReference, // v97 色名↔RGB 表（切片色板最近色命名提示用）
    threshold: config.dispatch.colorDistanceThreshold,
  });
});

// ---------- 工艺映射规则库窗口（体系第二层：标签 → 切片参数） ----------
// 读窗口：基线参数/白名单/规则集全景（含版本，进切片产物缓存 key）
app.get('/api/print/process-rules', (req, res) => {
  res.json(require('./services/processRules').getRulesSnapshot());
});
// 写窗口（管理端点，X-API-Token 鉴权）：热改规则，内存即时生效并写回规则文件
// body: { op: 'upsert' | 'remove' | 'reset', rule?, id? }
app.post('/api/print/process-rules', requireApiToken, (req, res) => {
  const { op, rule, id } = req.body || {};
  const rules = require('./services/processRules');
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
app.post('/api/print/process-rules/preview', requireUser(), (req, res) => {
  const { selection, material } = req.body || {};
  res.json(processRules.applyRules(selection || {}, { material }));
});

// 预约台切片件机型探测（2026-11-06 曼波令「交切片文件锁死机型选择」）：选文件即知内嵌
// 机型与允许的登记机名单（同型号 + config.machineCompatGroups 互打组）——兼容组逻辑
// 只活在后端，前端零机型判断。切片件=3mf 单口径（extractFrom3mf，50MB 闸）。
// 探测文件用完即删，不进 uploads。
app.post('/api/print/probe-model', requireUser(), upload.single('file'), (req, res) => {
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
    const ext = require('./services/slicerExtract').extractFrom3mf(fs.readFileSync(req.file.path));
    machineModel = ext.machineModel || null;
    estMinutes = ext.estMinutes || null;
    source = ext.source;
    const { modelCompatible } = require('./utils/printerModelKey');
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
app.post('/api/print/slicer-extract', requireUser('reviewer', 'admin'), upload.single('file'), (req, res) => {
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
    const result = require('./services/slicerExtract').extractFrom3mf(fs.readFileSync(req.file.path));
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
app.post('/api/print/model-features', requireUser(), upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: '缺少模型文件（multipart 字段名 file）' });
    const name = req.file.originalname || '';
    const clean = () => { try { fs.unlinkSync(req.file.path); } catch { /* 已不存在 */ } };
    const mf = require('./services/modelFeatures');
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
    if (require('./utils/stepMesh').isCadFile(name)) {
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

// ---------- 训练集录入工坊（2026-10-12，无审批：录入即入库） ----------

// 机队档案（多品牌机型隔离；JSON 人工维护）
app.get('/api/training/fleet', requireUser(), (req, res) => {
  res.json({ machines: require('./services/printerFleet').load() });
});

// 温度历史 / AMS 特种槽位隔离 / AMS 手动同步端点已随 D 线拆分（2026-12-05 G 工位）
// 迁入 routes/printers.js——挂载点统一在下方 printers 路由组块（原 :id 路由位置）

// 拟合度（2026-10-12 曼波纠正置信度语义）：引擎按人工工况算的参数 vs 专家切片参数，
// 衡量规则库对此 case 的覆盖程度；差异项即「可被记忆的参数」（一键转规则候选）
app.post('/api/training/fit', requireUser(), (req, res) => {
  try {
    const { selection, materialType, expertParams } = req.body || {};
    if (!expertParams || !Object.keys(expertParams).length) {
      return res.status(400).json({ error: '缺少专家切片参数（先上传切片产物）' });
    }
    const applied = require('./services/processRules').applyRules(selection || {}, { material: materialType });
    if (applied.blocked) {
      return res.json({ score: null, blocked: true, errors: applied.errors });
    }
    const fit = require('./services/paramFit').compare(applied.params, expertParams);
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
app.post('/api/training/param-model/fit', requireUser('reviewer', 'admin'), (req, res) => {
  try {
    // v68 tier2：需求链预约单（审批认可参数 + 体检快照）低权重入训——利用率从
    // 样本库数十条扩到全部需求链单据
    const reservations = require('./services/reservationStore').list()
      // v83：已驳回/已取消单是「负样本」（参数被人工否决），不得以弱正样本权重进训练；
      // 行数封顶 800——tier2 的协同域是 O(rows²)，MLP 全量 batch 也随单量线性膨胀
      // v84：reservationStore.list() 是存储全量（不经列表 DTO 裁剪），modelFeatures 完整
      .filter((r) => r.processParams && r.modelFeatures
        && r.status !== '已驳回' && r.status !== '已取消')
      .slice(-800);
    // v121 抓手①（曼波令「推进并完成」）：quality 滤波入训——仅 clean 进参数拟合
    const result = require('./services/paramModel').train(require('./services/trainingStore').listForTraining(), {
      ...(req.body || {}),
      reservations,
    });
    const saved = result.model ? require('./services/paramModelStore').saveCandidate(result.model, result.stats) : null;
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

app.get('/api/training/param-model/audit', requireUser('reviewer', 'admin'), (req, res) => {
  const snap = require('./services/paramModelStore').getSnapshot();
  res.json({
    ...snap,
    confGate: require('./services/paramModel').CONF_GATE_DEFAULT,
    learnableParams: require('./services/paramModel').LEARNABLE_PARAMS,
  });
});

app.post('/api/training/param-model/adopt', requireUser('admin'), (req, res) => {
  try {
    res.json(require('./services/paramModelStore').adopt({
      mode: (req.body || {}).mode,
      adoptedBy: req.user.displayName,
    }));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/training/param-model/mode', requireUser('admin'), (req, res) => {
  try {
    res.json(require('./services/paramModelStore').setMode((req.body || {}).mode));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/training/param-model/deactivate', requireUser('admin'), (req, res) => {
  try {
    res.json(require('./services/paramModelStore').deactivate());
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// v121 抓手①（曼波令）：样本质量打标 API——quarantine/humanFactor/excluded/clean 四档，
// reviewer+ 可操作（打标不删数据；clean 档样本才进参数拟合，见 listForTraining）
app.post('/api/training/samples/:id/quality', requireUser('reviewer', 'admin'), (req, res) => {
  try {
    const { quality, note } = req.body || {};
    res.json(require('./services/trainingStore').setQuality(req.params.id, quality, note));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 治理台预览：给定工况勾选 + 几何体检 → 规则基线 vs 模型建议逐参数对比（不动真实单据）
app.post('/api/training/param-model/preview', requireUser('reviewer', 'admin'), (req, res) => {
  try {
    const body = req.body || {};
    const selection = body.selection || {};
    const modelFeatures = body.modelFeatures || null;
    const spatial = Array.isArray(body.spatial) ? body.spatial : [];
    const feat = require('./services/featureDerive').deriveFeatures(spatial, modelFeatures, selection);
    const applied = processRules.applyRules(selection, { material: body.materialType || '', feat });
    if (applied.blocked) return res.status(400).json({ error: `勾选存在硬冲突：${(applied.errors || []).join('；')}` });
    const active = require('./services/paramModelStore').getActive();
    const result = require('./services/paramModel').preview(applied.params, { selection, modelFeatures, feat }, active);
    res.json({ ...result, appliedRules: applied.applied });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 网格下发（3D 标注工房用）：模型文件 → 抽稀网格 JSON（≤12 万面，浏览器可渲染）
// buildMeshPreview 已随 D 线拆分（2026-12-05 G 工位）抽到 routes/shared.js——本文件
// 留守 /api/training/mesh 与 routes/reservations.js（/:id/mesh）共用同一份
app.post('/api/training/mesh', requireUser(), upload.single('file'), async (req, res) => {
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
app.post('/api/training/analyze-slice', requireUser(), upload.single('file'), (req, res) => {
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
    const result = require('./services/slicerExtract').extractFrom3mf(fs.readFileSync(req.file.path));
    clean();
    res.json(result);
  } catch (err) {
    if (req.file) { try { fs.unlinkSync(req.file.path); } catch { /* 已不存在 */ } }
    res.status(400).json({ error: `切片参数提取失败: ${err.message}` });
  }
});

// 录入训练样本（登录即可，无审批）：模型文件必填 + 切片产物可选 + 人工工况勾选必填
app.post('/api/training/samples', requireUser(), upload.fields([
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
    if (!require('./services/taxonomy').isSceneSelected(selection)) {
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
    spatial = require('./utils/spatialSanitize').sanitizeSpatial(spatial);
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
    const mf = require('./services/modelFeatures');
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
        extraction = require('./services/slicerExtract').extractFrom3mf(sliceBuf);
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
          matchInfo = require('./services/multiModelMatch').matchSliceSources(sliceSigs, modelSigs);
        }
      } catch (err) {
        console.warn(`[训练集] 多模型匹配失败（全部按独立样本入库，不带配对信息）: ${err.message}`);
      }
    }

    // 机型置信度快照改为「拟合度」：引擎(工况) vs 专家(切片) 参数贴合程度
    let fit = null;
    if (Object.keys(selection).length && extraction && extraction.params) {
      try {
        const applied = require('./services/processRules').applyRules(selection, { material: body.materialType });
        if (!applied.blocked) {
          fit = require('./services/paramFit').compare(applied.params, extraction.params);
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
        if (ms && sliceObjs && sliceObjs.length) {
          const text = ms.getData().toString('utf8');
          const oe = require('./services/orientationExtract');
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
          const ex = require('./services/orientationExtract').extractOrientationFrom3mf(a.buf);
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
      const sample = require('./services/trainingStore').create({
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
      const sample = require('./services/trainingStore').get(created[0].id);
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

app.get('/api/training/samples', requireUser(), (req, res) => {
  const store = require('./services/trainingStore');
  res.json({ samples: store.list(), stats: store.stats() });
});

// ---------- 摆向策略学习回路（2026-10-19 曼波令：几何特征→切片方式进学习网络） ----------
// audit：样本库体检（多少条有专家摆向标签/几何/outcome）；
// fit：跑拟合（24 候选 × 权重网格 + 按家族 LOFO），只写 candidate；
// adopt：人工采纳后 autoSlice 才使用（candidate 不生效）。
app.get('/api/training/orientation/audit', requireUser('reviewer', 'admin'), (req, res) => {
  try {
    const samples = require('./services/trainingStore').list();
    const fitter = require('./services/orientationFitter');
    res.json({
      audit: fitter.auditSamples(samples),
      policy: require('./services/orientationPolicyStore').getSnapshot(),
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
app.post('/api/training/orientation/fit', requireUser('reviewer', 'admin'), async (req, res) => {
  try {
    const samples = require('./services/trainingStore').list();
    const fitter = require('./services/orientationFitter');
    const result = await fitter.fitOrientationPolicy(samples, req.body || {});
    const saved = result.policy
      ? require('./services/orientationPolicyStore').saveCandidate(result.policy, result.stats)
      : null;
    res.json({ ...result, saved });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
app.post('/api/training/orientation/adopt', requireUser('admin'), (req, res) => {
  try {
    res.json(require('./services/orientationPolicyStore').adopt());
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 打印结果回填（学习信号奖励通道）：审阅者及以上——outcome 是训练权重来源，
// 普通成员随手改会让学习信号失真（2026-10-18 审查；录入/浏览仍对全体登录用户开放）
app.post('/api/training/samples/:id/outcome', requireUser('reviewer', 'admin'), (req, res) => {
  try {
    res.json(require('./services/trainingStore').setOutcome(req.params.id, {
      ...(req.body || {}),
      recordedBy: req.user.displayName,
    }));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 几何特征重提取（reviewer+，2026-10-16 修复工具）：老样本因解析缺口特征未提取——
// 按归档模型重算（完整网格→网格分析；切片导出件无网格→gcode 估计），补低权重标记
app.post('/api/training/samples/:id/refit-features', requireUser('reviewer', 'admin'), (req, res) => {
  try {
    const tstore = require('./services/trainingStore');
    const s = tstore.get(req.params.id);
    if (!s) return res.status(404).json({ error: '样本不存在' });
    if (!s.model || !s.model.storedPath) return res.status(400).json({ error: '样本无归档模型文件，无法重提取' });
    const buf = fs.readFileSync(s.model.storedPath);
    const mf = require('./services/modelFeatures');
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

// 训练管线消费口：JSONL 全量导出
app.get('/api/training/export', requireUser('reviewer', 'admin'), (req, res) => {
  const store = require('./services/trainingStore');
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="training-samples-${Date.now()}.jsonl"`);
  res.send(store.dumpJsonl());
});

app.delete('/api/training/samples/:id', requireUser('reviewer', 'admin'), (req, res) => {
  try {
    res.json(require('./services/trainingStore').remove(req.params.id));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 列表 slim DTO（slimReservation）与分页归一（RESERVATION_QUERY_KEYS/normalizeQueryValue）
// 已随 D 线拆分（2026-12-05 G 工位）迁入 routes/reservations.js——列表端点整体搬家

// ---------- 审批台切片预览（2026-10-18 P0）：真实刀轨分层截面 ----------
// 解析/缓存辅助（slicePreviewCache/readGcodeFromRecord/getSliceLayers）已随 D 线拆分
// （2026-12-05 G 工位）抽到 routes/shared.js——本文件与 routes/printers.js（job-preview）、
// routes/reservations.js（slice-layers/slice-layer）共用同一份，禁止复制第二份。
// （findApiPrinter/buildMeshPreview/upload 的 require 见模块头 routes/shared 导入）

// 切片分层/单层截面/缩略图/mesh/fit/slice-preview 族端点与提交口（POST /api/reservations）
// 已随 D 线拆分（2026-12-05 G 工位）整体迁入 routes/reservations.js——挂载行见下方
// reservations 路由组块。multer upload 实例从 routes/shared 导入（留守上传口共用）。
// ---------- reservations 路由组（D 线拆分第二步，2026-12-05 G 工位） ----------
// 全部 /api/reservations/* 端点（21 个）已迁入 routes/reservations.js——本挂载点在
// printers 挂载行之前（原端点注册序：reservations 在前、printers 在后，保持不变）；
// 组内「字面路径在 :id 前」纪律与 /status/* 遮蔽防线见 routes/reservations.js 文件头。
app.use('/api/reservations', require('./routes/reservations'));

// 打印机实时状态（含内网 IP/温度/AMS，登录可见——不放匿名面；stateStale=报文过期失联标注）
// ---------- printers 路由组（D 线拆分第一步，2026-12-05 G 工位） ----------
// 全部 /api/printers/* 端点（32 个）已迁入 routes/printers.js——本挂载点保持原 :id 路由
// 的相对顺序（reservations 之后、dispatch 之前）；组内「字面路径在 :id 前」纪律与
// /available 遮蔽事故（DEVLOG:14）防线见 routes/printers.js 文件头。
app.use('/api/printers', require('./routes/printers'));

// v135 当前件切片预览 / :id/debug / :id / 全部控制端点（print/pause/resume/stop/
// clear-error/light/ams-options/position/ams-setting/speed/fan/gcode/home/move/
// calibrate/unload/temp/ams-switch/files/files-delete/print-sdcard/camera-mjpeg/
// empty-baseline）已随上方案由组挂载行整体迁入 routes/printers.js

// 排队者催办上一单取件人（v163 E-c，登录即可——催自己的排队单）：每单每日 1 次节流；
// 服务端定位阻塞链（闸单→确认人/申请人），固定话术不可自定义（社交护栏）
app.post('/api/dispatch/queue/:id/nudge', requireUser(), (req, res) => {
  try {
    const out = dispatcher.nudgeQueueHolder(req.params.id, req.user.id);
    res.json(out);
  } catch (err) {
    const msg = String(err.message || err);
    res.status(/不在排队|没有取件闸|手动压闸|直打件|找不到|催办过了|未指定/.test(msg) ? 400 : 500).json({ error: msg });
  }
});

// 料信息远程写入（admin，2026-10-17 曼波令「编辑=覆盖打印机本地数据，不是本地显示层」）：
// body { slot, type, colorHex }；成败如实回报（reflected=状态回读已体现目标值）
// ams-setting / speed / fan / gcode / home / move / calibrate / unload / temp /
// ams-switch / files / files-delete / print-sdcard / camera-mjpeg / empty-baseline
// 端点已随 printers 路由组挂载行整体迁入 routes/printers.js（见上方挂载注释）

app.get('/api/dispatch/queue', requireUser(), (req, res) => {
  res.json({
    queue: dispatcher.getQueueSnapshot(),
    printing: dispatcher.getPrintingSnapshot(),
    givenUp: dispatcher.listGivenUp(), // 重试耗尽待人工恢复（页面黄条 + 恢复按钮消费）
    receiptHold: dispatcher.listReceiptHold(), // 打完等回执闸（2026-10-28：页面显示「等待取件回执」）
    storageHold: dispatcher.listStorageHold(), // v112 存储熔断清单（审批台排队池 UI 消费）
    // v131 外部占用清单（机端直打感知——曼波令 2026-11-22）：审批台/诊断可见
    externalBusy: [...dispatcher.externalBusy.entries()].map(([pid, info]) => ({ printerId: pid, file: info.file, at: info.at, event: info.event })),
    // v121 抓手③（曼波令）：机×料时长校准系数随队列透出——排队池 ETA 用机校准值
    durationBias: (() => { try { return require('./services/dispatchLearning').durationBias(require('./services/reservationStore').list()); } catch { return null; } })(),
  });
});

// 拓竹画面 H.264 中继：P1/A1=TCP 6000 裸流 / X1-H2D=RTSPS 322（rtsps.js 归一 Annex-B）
// → WebSocket 二进制（前端 WebCodecs 解码）。upgrade 不走 express 中间件，cookie 会话在此手动校验
// （findApiPrinter 从 routes/shared 导入——与 printers 路由组共用同一份，D 线拆分纪律）
const wssCamera = new WebSocketServer({ noServer: true });
// 每打印机并发观看上限（v56 复查批 + 踢旧迎新修订）：前端泄漏页/多开标签/半开 TCP
// 会按连接数占打印机 RTSP 会话额——超过上限时**踢掉最早的一条**（而非拒绝新连接）：
// 用户点击永远能立即接通，僵尸连接被自然淘汰（2026-10-15 实证：半开连接致 429 间歇拒绝）
const CAMERA_MAX_PER_PRINTER = 3;
const cameraRelays = new Map(); // printerId → [{ ws, upstream, createdAt }]（新→旧序无关，按 createdAt 踢）
function handleCameraUpgrade(req, socket, head) {
  // upgrade 回调抛异常 = 进程级 uncaught（不受 express 错误中间件保护）——整段兜底
  try { handleCameraUpgradeInner(req, socket, head); }
  catch (err) {
    console.error('[画面] upgrade 处理异常:', err.message);
    try { socket.destroy(); } catch { /* 已关 */ }
  }
}
function handleCameraUpgradeInner(req, socket, head) {
  const m = /^\/api\/printers\/(\d+)\/camera\/h264(\?.*)?$/.exec(req.url || '');
  if (!m) { socket.destroy(); return; }
  const user = authStore.resolveSession(parseCookies(req).bambu_session); // 传 token 字符串，传对象恒 401（v55 修复）
  if (!user) {
    socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }
  const p = findApiPrinter(parseInt(m[1]));
  if (!p || (p.camera !== 'p1stream' && p.camera !== 'rtsp')) {
    socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }
  wssCamera.handleUpgrade(req, socket, head, (ws) => {
    const relays = cameraRelays.get(p.id) || [];
    // 踢旧迎新：超上限先关闭最早的一条（僵尸/旧页面被淘汰，新观看永远优先）
    while (relays.length >= CAMERA_MAX_PER_PRINTER) {
      const oldest = relays.reduce((a, b) => (a.createdAt <= b.createdAt ? a : b));
      console.log(`[画面] ${p.name} 中继达上限 ${CAMERA_MAX_PER_PRINTER}，踢除最旧连接（${Math.round((Date.now() - oldest.createdAt) / 1000)}s 前建立）`);
      try { oldest.ws.close(1012, 'replaced by newer viewer'); } catch { /* 已关 */ }
      try { oldest.upstream.destroy(); } catch { /* 已销毁 */ }
      const at = relays.indexOf(oldest);
      if (at >= 0) relays.splice(at, 1);
    }
    const upstream = printerManager.openCameraStream(p.id);
    const entry = { ws, upstream, createdAt: Date.now() };
    relays.push(entry);
    cameraRelays.set(p.id, relays);
    const detach = () => {
      const arr = cameraRelays.get(p.id) || [];
      const at = arr.indexOf(entry);
      if (at >= 0) arr.splice(at, 1);
    };
    upstream.on('data', (chunk) => {
      // 背压保护：慢客户端（浏览器后台标签页）的缓冲超 4MB 就丢帧，防服务端内存被撑爆
      if (ws.readyState !== ws.OPEN) return;
      if (ws.bufferedAmount > 4 * 1024 * 1024) return;
      ws.send(chunk, { binary: true });
    });
    upstream.on('error', (err) => {
      detach();
      try { ws.close(1011, err.message.slice(0, 100)); } catch { /* 已关 */ }
    });
    upstream.on('close', () => {
      detach();
      try { ws.close(1000); } catch { /* 已关 */ }
    });
    ws.on('close', () => { detach(); try { upstream.destroy(); } catch { /* 已销毁 */ } });
    ws.on('error', () => { detach(); try { upstream.destroy(); } catch { /* 已销毁 */ } });
  });
}

// /api/feishu/event 端点已随 2026-10-05 路线 A 退役（审批实例/任务/表格事件不再消费）；
// url_verification 握手随事件订阅一并成为历史。

// 指令端点只应被本机 hub 转发调用（对话铁律：指令唯一入口 = POST /api/chat/command）。
// 2026-10-18 审查：此前无鉴权，内网任意主机可直接驱动打印指令链——改为「本机回环」默认门，
// 跨机调用须带 X-API-Token（与 approval-bot 的 requireApiToken 口径一致，hub 本机调用零改动）
function chatCommandGuard(req, res, next) {
  const ip = String((req.socket && req.socket.remoteAddress) || '');
  const loopback = ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
  const apiToken = process.env.API_TOKEN;
  const tokenOk = Boolean(apiToken) && safeEqual(req.get('X-API-Token') || '', apiToken);
  if (loopback || tokenOk) return next();
  res.status(403).json({ error: '指令端点仅限本机 hub 转发（跨机调用须带 X-API-Token）' });
}

app.post('/api/chat/command', chatCommandGuard, async (req, res) => {
  try {
    const { command, args, senderId, openId } = req.body || {};

    if (!command) {
      return res.status(400).json({ error: '指令不能为空' });
    }

    // 发送者身份（2026-10-29 自助绑定）：hub 透传 senderId（飞书 open_id）——/print-bind 用；
    // 未透传时该指令返回明确降级提示，其余指令不受影响
    const reply = await executeCommand(command, args || [], { senderId: senderId || openId || '' });
    res.json({ reply });
  } catch (err) {
    console.error('处理指令失败:', err);
    res.json({ reply: `❌ 指令执行失败：${err.message}` });
  }
});

// ---------- 分发引擎 ----------

// v144/v149 机端直打历史（external-jobs.jsonl 反读，登录即可见——直打件没有预约单，
// 这份清单是「谁在机器上私自打过什么」的唯一持久档案；观察台/审批台直打区块消费）
app.get('/api/external-jobs', requireUser(), (req, res) => {
  try {
    const limit = Math.min(200, Number(req.query.limit) || 50);
    const fsMod = require('fs');
    const pathMod = require('path');
    const file = process.env.EXTERNAL_JOBS_FILE
      || pathMod.join(process.env.PRINTER_SNAPSHOTS_DIR || 'C:/home/qianli/bambu-data/snapshots', '_external-jobs', 'external-jobs.jsonl');
    if (!fsMod.existsSync(file)) return res.json({ jobs: [] });
    const lines = fsMod.readFileSync(file, 'utf8').split('\n').filter(Boolean);
    const jobs = lines.slice(-limit * 2).map((l) => {
      try { return JSON.parse(l); } catch { return null; }
    }).filter(Boolean).slice(-limit).reverse(); // 最近在前
    res.json({ jobs });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/dispatch/queue', requireUser(), (req, res) => {
  res.json({
    queue: dispatcher.getQueueSnapshot(),
    printing: dispatcher.getPrintingSnapshot(),
    givenUp: dispatcher.listGivenUp(), // 重试耗尽待人工恢复（页面黄条 + 恢复按钮消费）
    receiptHold: dispatcher.listReceiptHold(), // 打完等回执闸（2026-10-28：页面显示「等待取件回执」）
    storageHold: dispatcher.listStorageHold(), // v112 存储熔断清单（审批台排队池 UI 消费）
    // v131 外部占用清单（机端直打感知——曼波令 2026-11-22）：审批台/诊断可见
    externalBusy: [...dispatcher.externalBusy.entries()].map(([pid, info]) => ({ printerId: pid, file: info.file, at: info.at, event: info.event })),
    // v121 抓手③（曼波令）：机×料时长校准系数随队列透出——排队池 ETA 用机校准值
    durationBias: (() => { try { return require('./services/dispatchLearning').durationBias(require('./services/reservationStore').list()); } catch { return null; } })(),
  });
});

// v126 视觉取件确认（曼波令「人工视觉双开关」）：判定取件待办的两图对比与裁决
// GET  快照文件（reviewer+）：?file=<绝对路径>——cameraSnapshots 白名单校验（仅 snapshots 目录）
// POST 视觉判定（reviewer+）：{recordId, verdict: 'taken'|'onboard'}——taken 真摘闸/onboard DM 申请人+闸保持
// v127 空板基准照（视觉自动判定的参照）端点已随 printers 路由组迁入 routes/printers.js
app.get('/api/dispatch/receipt/snapshot', requireUser('reviewer', 'admin'), (req, res) => {
  try {
    const file = String(req.query.file || '');
    const jpeg = require('./services/cameraSnapshots').readSnapshot(file);
    if (!jpeg) return res.status(404).json({ error: '快照不存在或路径越界' });
    res.type('image/jpeg').send(jpeg);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
app.post('/api/dispatch/receipt/visual', requireUser('reviewer', 'admin'), async (req, res) => {
  try {
    const { recordId, verdict } = req.body || {};
    if (!recordId || !['taken', 'onboard'].includes(verdict)) {
      return res.status(400).json({ error: "参数：recordId + verdict('taken'|'onboard')" });
    }
    res.json(await dispatcher.resolveVisual(recordId, verdict, req.user.displayName));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// v125 排队池手动操作（曼波令）：置顶/取消加急——reviewer+ 可调整排队顺序
app.post('/api/dispatch/queue/:id/urgent', requireUser('reviewer', 'admin'), (req, res) => {
  try {
    const urgent = (req.body || {}).urgent !== false;
    res.json(dispatcher.setQueueUrgent(req.params.id, urgent));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
// 取件回执端点已随 reservations 路由组（2026-12-05 G 工位）迁入 routes/reservations.js

// 队列暂停/恢复（admin 运维口，2026-10-28「板上有件先停机」）：人工把某机按入/解除
// 「等待取件」态——清板/取件期间防队列下一件顶上。{printerId, recordId?} / {printerId}
app.post('/api/dispatch/hold', requireUser('admin'), (req, res) => {
  const { printerId, recordId } = req.body || {};
  if (!printerId) return res.status(400).json({ error: 'printerId 不能为空' });
  res.json(dispatcher.holdQueue(printerId, recordId));
});
app.post('/api/dispatch/hold/release', requireUser('admin'), (req, res) => {
  const { printerId } = req.body || {};
  if (!printerId) return res.status(400).json({ error: 'printerId 不能为空' });
  res.json(dispatcher.releaseHold(printerId));
});

// v132 external 闸视觉放行（曼波令多特征拟合识别干净板面）：机端直打闸无对应预约单，
// 拍当前板面 → 多特征判定 → 板空自动放行 / 有件保持+详情 / 灰区转人工（fail-closed）
app.post('/api/dispatch/external/visual-release', requireUser('reviewer', 'admin'), async (req, res) => {
  try {
    const { printerId } = req.body || {};
    if (!printerId) return res.status(400).json({ error: 'printerId 不能为空' });
    res.json(await dispatcher.releaseExternalVisual(printerId, req.user.displayName));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/dispatch/manual', requireUser('reviewer', 'admin'), async (req, res) => {
  try {
    const { recordId, printerName } = req.body;
    if (!recordId || !printerName) {
      return res.status(400).json({ error: 'recordId 和 printerName 不能为空' });
    }
    const result = await dispatcher.manualDispatch(recordId, printerName);
    res.json(result);
  } catch (err) {
    console.error('手动分发失败:', err);
    res.status(500).json({ error: err.message });
  }
});

// 放弃池人工丢弃（reviewer+，2026-10-24 热修50）：重试耗尽单除「恢复」外新增直接清理——
// 移出放弃池 + 预约单落「已取消」，黄条/列表同步干净
app.post('/api/dispatch/given-up/:id/dismiss', requireUser('reviewer', 'admin'), async (req, res) => {
  try {
    const task = await dispatcher.dismissGivenUp(req.params.id);
    res.json({ success: true, recordId: req.params.id, file: task.fileName || '' });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// multer 校验失败（扩展名白名单/超限）等中间件错误 → 统一 JSON（而非默认 500 HTML）。
// 审查修复（v62）：err.statusCode 优先（413 超限等客户端错误不再一律 400），未知错误 500——
// 前端才能区分「请求有问题」与「服务端出故障」
app.use((err, req, res, next) => {
  if (!err) return next();
  console.error('[HTTP] 请求处理失败:', err.message);
  const status = Number(err.statusCode) || (err.type === 'entity.too.large' ? 413 : 500);
  res.status(status).json({ error: err.message || '请求处理失败' });
});

function startServer() {
  const server = app.listen(config.port, () => {
    console.log(`🚀 拓竹3D打印预约系统（自建前后端）运行在 http://localhost:${config.port}`);
    console.log(`📚 API 健康检查: http://localhost:${config.port}/api/health`);
    console.log(`🖨️ 打印机数量: ${config.printers.length}`);
    if (!config.bitable.appToken) console.log('ℹ️ 未配置 BITABLE_APP_TOKEN（路线 A 已不依赖表格，保持空即可）');
  });

  // 打印机画面 WS 中继（拓竹 P1 系 6000 H.264 → 浏览器 WebCodecs；升级请求绕过
  // express 路由，鉴权在 handleCameraUpgrade 内做 cookie 会话校验）
  server.on('upgrade', handleCameraUpgrade);

  // HTTPS 镜像（3443，v56 追加）：WebCodecs 要求 secure context——纯 HTTP 非 localhost
  // 访问时浏览器不暴露 VideoDecoder，画面永远黑屏（2026-10-15 实锤）。自签证书在
  // certs/（不入 git），存在才启用：用户看画面走 https://<ip>:3443，其余功能 HTTP 照旧；
  // 内部调用（gateway/hub 的 localhost:3001）零改动
  try {
    const certDir = path.join(__dirname, '..', 'certs');
    const certFile = process.env.HTTPS_CERT_FILE || path.join(certDir, 'cert.pem');
    const keyFile = process.env.HTTPS_KEY_FILE || path.join(certDir, 'key.pem');
    if (fs.existsSync(certFile) && fs.existsSync(keyFile)) {
      const httpsPort = Number(process.env.HTTPS_PORT || 3443);
      const httpsServer = require('https').createServer(
        { cert: fs.readFileSync(certFile), key: fs.readFileSync(keyFile) },
        app
      );
      httpsServer.on('upgrade', handleCameraUpgrade);
      httpsServer.listen(httpsPort, () => {
        console.log(`🔐 HTTPS 镜像已启用: https://localhost:${httpsPort}（浏览器首访需信任自签证书；画面低延迟链路走此端口）`);
      });
    }
  } catch (err) {
    console.warn('[HTTPS] 镜像启动失败（不影响 HTTP）:', err.message);
  }

  // 2026-10-05 路线 A：startEventSubscription()（审批/表格事件订阅 + 审批对账）已退役；
  // 2026-10-10 修复：当时把 dispatcher.start() 一并弄丢（原挂在事件订阅启动里），
  // 分发引擎此后从未启动——队列恢复、jobEvent 完成收尾/失败重排/份数续打、幽灵巡检、
  // 退出冲刷全是死代码，且被「真机未接入 + 桩测试直调方法」双重掩盖。这里接回。
  require('./services/dispatcher').start();

  // 晚间静默：启动时若有积压通知，按当前时点调度补发（过点立即、未过点等到窗口结束整点）
  require('./utils/quietHours').initQuietHoursFlush();

  // 上传源文件生命周期：启动清一轮 + 每 6h 一轮（终态单超保留期的源文件，0=禁用）
  const retentionCleanup = () => {
    try {
      const r = reservationStore.cleanupExpiredUploads();
      if (r.removed > 0) console.log(`[存储维护] 已清理 ${r.removed} 个过期上传源文件`);
    } catch (err) {
      console.warn('[存储维护] 清理失败:', err.message);
    }
    // v158b P2-1 收编：autoSlice 缓存产物超龄回收（切片终态后旧 *.gcode.3mf 只增不减，
    // 大切片几十 MB/个长期吃盘）——与上传源文件同节奏（启动+6h），7 天保留期见 autoSlice
    try {
      const s = require('./services/autoSlice').cleanupStaleSliceCache;
      if (typeof s === 'function') {
        const r2 = s();
        if (r2.removed > 0) console.log(`[存储维护] 已清理 ${r2.removed} 个过期切片缓存产物`);
      }
    } catch (err) {
      console.warn('[存储维护] 切片缓存清理失败:', err.message);
    }
  };
  retentionCleanup();
  setInterval(retentionCleanup, 6 * 3600 * 1000);

  // 数据面每日快照（预约/账号/规则/建议四 JSON，保留 14 天；uploads 不备份）
  require('./services/backup').scheduleBackup();

  // 优雅退出（审查修复 v62）：SIGINT 与 SIGTERM 同一套——dispatcher 的 exit hook 只冲刷
  // 不退出，裸注册会抑制默认终止语义（kill <pid> 后进程永远活着）；server.close 遇
  // keep-alive 连接挂着不回调，补 8s 兜底强退
  const gracefulShutdown = async (signal) => {
    console.log(`\n收到 ${signal}，正在关闭服务器...`);
    try { await printerManager.cleanupFileSessions(); } catch (err) { console.warn('会话清理失败:', err.message); }
    const forceExit = setTimeout(() => { console.log('关闭超时，强制退出'); process.exit(0); }, 8000);
    forceExit.unref();
    server.close(() => {
      console.log('服务器已关闭');
      process.exit(0);
    });
  };
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

  return server;
}

if (require.main === module) {
  startServer();
}

module.exports = app;
module.exports.startServer = startServer; // 桩测试/运维脚本用（生产走 require.main 分支）
