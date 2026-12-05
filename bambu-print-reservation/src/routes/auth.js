// D 线路由拆分第三步（2026-12-05）：auth 路由组——原 index.js 全部 /api/auth/*
// 端点（11 个）整体迁入，index.js 只留一行挂载。
//
// ⚠️ 组内纪律（同 printers/reservations 组）：字面路径（/register、/login、/logout、
//    /change-password、/bind-code、/me、/users）永远排在第一条 :id 路由
//    （POST /users/:id/reset-password）之前——Express 按注册序匹配。搬家说明：
//    change-password/bind-code 原注册在 reset-password（:id）之后但路径段数不同、
//    无实际遮蔽；按组纪律物理上移到字面段（尾部自检 IIFE 拦任何漂移）。
//
// ⚠️ 挂载顺序：index.js 的 app.use('/api/auth', …) 必须保持在原注册区的相对位置
//    （/api/health 之后、print 组挂载之前）——见 index.js 挂载点注释。
const express = require('express');
const { requireUser, parseCookies } = require('../auth');
const authStore = require('../services/authStore');

const router = express.Router();

// ---------- 字面路径段（:id 之前——遮蔽防线，见文件头纪律） ----------

// ---------- 账号体系（2026-10-05 第二批：防止未授权使用） ----------
// 注册开放（首位注册者自动 admin，之后均 member）；审批人由 admin 在页面升权。

// 注册重新开放（2026-10-28 曼波令）：账号 + 姓名 + 密码三字段自助注册（authStore
// 校验/首位 admin bootstrap 沿用；可选 REGISTER_INVITE_CODE 邀请码闸）。注册成功
// 直接建立会话（免二次登录）；displayName 即播报/卡片显示的姓名
router.post('/register', (req, res) => {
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

router.post('/login', (req, res) => {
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

router.post('/logout', (req, res) => {
  const token = parseCookies(req).bambu_session;
  if (token) authStore.destroySession(token);
  res.setHeader('Set-Cookie', 'bambu_session=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0');
  res.json({ success: true });
});

// 修改密码（登录态 + 旧密码验证；api-token 通道无改密语义，明确拒绝）
router.post('/change-password', (req, res) => {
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

// 生成飞书绑定码（2026-10-29 自助绑定）：登录态可生成 6 位一次性码（5 分钟，内存态）——
// 用户在飞书给机器人发「/print-bind 码」完成绑定，打印进程事件即可私信到人
router.post('/bind-code', requireUser(), (req, res) => {
  try {
    res.json(authStore.createBindCode(req.user.id));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.get('/me', (req, res) => {
  const user = authStore.resolveSession(parseCookies(req).bambu_session);
  if (!user) return res.status(401).json({ error: '未登录' });
  res.json(user);
});

// 用户管理（admin）：名册 + 角色升降
router.get('/users', requireUser('admin'), (req, res) => {
  res.json(authStore.listUsers());
});

// ---------- :id 路由段（字面路径已全部声明完毕，以下才允许 :id） ----------

// 管理员重置用户密码（2026-10-12）：临时密码随返回值给管理员转交，被重置者会话全清
router.post('/users/:id/reset-password', requireUser('admin'), (req, res) => {
  try {
    const temp = 'tmp' + String(Math.floor(1000 + Math.random() * 9000));
    res.json(require('../services/authStore').adminResetPassword(req.params.id, temp));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/users/:id/role', requireUser('admin'), (req, res) => {
  try {
    res.json(authStore.setRole(req.params.id, (req.body || {}).role));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 绑定飞书 openId（2026-10-28 曼波令「打印进程私信告知申请人」）：admin 在用户管理页
// 为账号填写飞书 open_id——打印完成/失败/取消/驳回等进程事件 DM 到人。自助绑定待 hub
// 透传 senderId 后加绑定指令（当前人工填）
router.post('/users/:id/feishu', requireUser('admin'), (req, res) => {
  try {
    res.json(authStore.setFeishuOpenId(req.params.id, (req.body || {}).openId));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 删除账号（2026-10-29 曼波令）：admin 管理 action——不能删自己/最后一个 admin，
// 该用户全部会话随删失效；历史预约单不受影响（申请人姓名已随单落档）
router.post('/users/:id/delete', requireUser('admin'), (req, res) => {
  try {
    res.json(authStore.deleteUser(req.params.id, req.user.id));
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
        throw new Error(`[auth 路由组] ${method.toUpperCase()} 字面路径 ${JSON.stringify(offenders)} 注册在 :id 之后——会被 :id 遮蔽，必须移到第一条 :id 路由之前`);
      }
    }
  })();

module.exports = router;
