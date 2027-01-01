const express = require('express');
// （const http = require('http') 已随 mjpeg 代理端点迁入 routes/printers.js——D 线拆分 2026-12-05）
const { WebSocketServer } = require('ws');
// dotenv 必须最先加载（config 内 require('dotenv').config）：authStore/processRules/
// trainingStore 等服务模块在顶层读 process.env.XXXX 决定存储路径——晚于它们加载
// 会让 .env 的存储路径静默失效、退回项目根默认（2026-10-12 审查发现，账号库
// 实际落在了项目根而非 bambu-data 数据目录）
const config = require('./config');
// （requireApiToken 已随 D 线拆分第三步（2026-12-05）随 print 路由组迁入
//  routes/print.js——本文件仅剩 requireUser（external-jobs）、parseCookies（WS
//  upgrade 会话校验）、safeEqual（chatCommandGuard）三个鉴权件）
const { requireUser, parseCookies, safeEqual } = require('./auth');
const authStore = require('./services/authStore');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
// （multer 与 reservationService 已随 reservations 路由组迁移消失；D 线拆分第三步
//  （2026-12-05）起 index.js 本体已无上传端点——upload 实例全在路由组内经 routes/shared 消费）
// routes/shared 公共辅助：本文件仅剩 findApiPrinter（WS upgrade 鉴权用——与 printers
// 路由组共用同一份；buildMeshPreview/upload/getDurationBias 等由各路由组自取）
const { findApiPrinter } = require('./routes/shared');
const reservationStore = require('./services/reservationStore');
const printerManager = require('./printer/manager');
// （processRules/dispatcher 已随 D 线拆分第三步（2026-12-05）随 print/training/dispatch
//  路由组迁走——本文件 health 与启动序列（dispatcher.start()）均为内联 require，不受影响）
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
// multer upload 实例已随 D 线拆分（2026-12-05 G 工位）抽到 routes/shared.js——各路由组
// 上传口（routes/print.js、routes/training.js）与 routes/reservations.js 提交口共用
// 同一份（白名单/上限/落盘目录必须同源）；本文件已无上传端点，此目录仍为全服务唯一
// 上传落盘目录（预建义务留在 index.js 启动路径上）

// multer/busby 编码实测（2026-10-05，干净进程 codepoint 插桩定案）：
//   file.originalname 按 latin1 解（需显式还原 UTF-8）；
//   multipart 文本字段 busboy 已按 UTF-8 解好——勿二次转换（否则中文反而乱码）

/**
 * 自动分发失败兜底 handleAutoDispatchFailure 与取消/删除权限 assertCanManage
 * 已随 D 线拆分（2026-12-05 G 工位）抽到 routes/shared.js——routes/reservations.js
 * （提交链/复刻链/取消删除）消费，禁止复制第二份。D 线拆分第三步（2026-12-05）起
 * 本文件不再消费审批/上传类公共件，仅剩 WS upgrade 的 findApiPrinter。
 */

app.get('/api/health', (req, res) => {
  // 数据面文件状态（运维可见性：部署漏配项目外路径时在这里一眼看出）
  const fileState = (p) => { try { return fs.existsSync(p) ? fs.statSync(p).size : null; } catch { return 'err'; } };
  // v240 审查修复（架构工位 P2）：本端点匿名可达——此前把备份目录绝对路径、各 store 文件大小、
  // 机数全量回给任何能打到端口的人。匿名只回存活与基础量；stores 明细只给登录会话/API 令牌。
  let viewer = null;
  try {
    const tok = req.get('X-API-Token') || '';
    if (tok && process.env.API_TOKEN && safeEqual(tok, process.env.API_TOKEN)) viewer = { role: 'admin' };
    else viewer = require('./services/authStore').resolveSession(parseCookies(req).bambu_session) || null;
  } catch { viewer = null; }
  const body = {
    status: 'ok',
    time: new Date().toISOString(),
    version: require('../package.json').version,
    phase: 'local-webapp', // 路线 A 自建前后端（2026-10-05）
    printers: config.printers.length,
    quietHours: require('./utils/quietHours').getStatus(),
  };
  if (viewer) body.stores = {
    // v240：存档损坏态（已隔离保留现场）——权限档损坏=非 admin fail-closed，必须有人看到
    permCorrupt: require('./services/permStore').isCorrupt(),
    specialSlotsCorrupt: require('./services/specialSlotsStore').isCorrupt(),
    reservations: fileState(reservationStore.STORE_FILE),
    uploadsDir: fs.existsSync(reservationStore.UPLOAD_DIR),
    auth: fileState(require('./services/authStore').AUTH_FILE),
    rules: fileState(require('./services/processRules').getRulesSnapshot().rulesFile),
    ruleSuggestions: fileState(require('./services/ruleSuggestions').FILE),
    backup: (() => {
      const b = require('./services/backup').getLastRun();
      return b ? { lastCopied: b.copied.length, dir: b.dir } : null;
    })(),
  };
  res.json(body);
});

// ---------- auth 路由组（D 线拆分第三步，2026-12-05） ----------
// 全部 /api/auth/* 端点（11 个：register/login/logout/change-password/bind-code/me/
// users 名册与角色升降/reset-password/feishu 绑定/delete）已迁入 routes/auth.js——
// 本挂载点保持原注册区位置（/api/health 之后、print 组之前）；组内「字面路径在 :id 前」
// 纪律与方法敏感自检见 routes/auth.js 文件头（change-password/bind-code 已物理上移字面段）。
app.use('/api/auth', require('./routes/auth'));

// ---------- print 路由组（D 线拆分第三步，2026-12-05） ----------
// 全部 /api/print/* 端点（9 个：policy/taxonomy/colors/process-rules 读写+preview/
// probe-model/slicer-extract/model-features）已迁入 routes/print.js——本挂载点保持原
// 注册区位置（auth 组之后、training 组之前）；组内纪律见 routes/print.js 文件头
// （当前无 :id 路由）。
app.use('/api/print', require('./routes/print'));

// ---------- training 路由组（D 线拆分第三步，2026-12-05） ----------
// 全部 /api/training/* 端点（20 个：fleet/fit/param-model 四端点+preview/samples
// CRUD 与多模型录入/orientation 学习回路/mesh/analyze-slice/export）已迁入
// routes/training.js——本挂载点保持原注册区位置（print 组之后、reservations 组之前）；
// 组内「字面路径在 :id 前」纪律与方法敏感自检见 routes/training.js 文件头
// （POST 字面段已物理上移）。
app.use('/api/training', require('./routes/training'));

// 列表 slim DTO（slimReservation）与分页归一（RESERVATION_QUERY_KEYS/normalizeQueryValue）
// 已随 D 线拆分（2026-12-05 G 工位）迁入 routes/reservations.js——列表端点整体搬家

// ---------- 审批台切片预览（2026-10-18 P0）：真实刀轨分层截面 ----------
// 解析/缓存辅助（slicePreviewCache/readGcodeFromRecord/getSliceLayers）已随 D 线拆分
// （2026-12-05 G 工位）抽到 routes/shared.js——routes/printers.js（job-preview）与
// routes/reservations.js（slice-layers/slice-layer）共用同一份，禁止复制第二份。
// （D 线拆分第三步（2026-12-05）起 index.js 无消费点；本文件模块头仅剩 findApiPrinter）

// 切片分层/单层截面/缩略图/mesh/fit/slice-preview 族端点与提交口（POST /api/reservations）
// 已随 D 线拆分（2026-12-05 G 工位）整体迁入 routes/reservations.js——挂载行见下方
// reservations 路由组块。multer upload 实例从 routes/shared 导入（各路由组上传口共用）。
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

// ---------- dispatch 路由组（D 线拆分第三步，2026-12-05） ----------
// 全部 /api/dispatch/* 端点（11 个注册：queue（历史同路径双注册原样保留，见
// routes/dispatch.js 注释）/receipt/snapshot/receipt/visual/queue/:id/nudge/
// queue/:id/urgent/hold/hold/release/external/visual-release/manual/
// given-up/:id/dismiss）已迁入 routes/dispatch.js——原注册序跨 external-jobs/chat
// 留守端点穿插（路径互不相交、无匹配耦合），本挂载点取原 dispatch 首端点
// （queue/:id/nudge）所在位置：printers 组挂载行之后；组内「字面路径在 :id 前」纪律
// 与方法敏感自检见 routes/dispatch.js 文件头（POST 字面段已物理上移字面段）。
app.use('/api/dispatch', require('./routes/dispatch'));
// v220 权限架构：分组+人员授权管理端点（admin；语义见 services/permStore.js）
app.use('/api/perms', require('./routes/perms'));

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
  // v240 审查修复（架构工位 P1）：画面中继此前只校验会话，绕过 v220 机级 observe——对受控机
  // 无 observe 的用户仍可经 WS 看画面。与 permGuard 同口径：无 observe=404（不泄露存在性）
  if (require('./routes/permGuard').checkPrinterPerm(user, p.id, 'observe')) {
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

  // v194 缺陷③：机队「关联正常但不可达」巡检（默认关闭——FLEET_REACHABILITY_SWEEP=1
  // 才启用；只探测+生成 4A 踢站点命令块，不自动踢、不 SSH 路由器）
  require('./services/fleetReachability').startFleetReachabilitySweep();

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

  // v181 全机型视频流监听归档（曼波令）：每机 10 分钟段循环录制（打印窗口档/延时档）
  // → 本地缓冲 → NAS 推送；index 尾部接线，禁用开关与细节见 visualRecorder.js
  require('./services/visualRecorder').start();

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
