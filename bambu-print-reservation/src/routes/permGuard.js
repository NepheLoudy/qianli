'use strict';

/**
 * v220 权限中间件（曼波令「账号权限架构隔离」）：打印机级三级权限
 *   observe  = 看状态/画面/单据轨迹
 *   dispatch = 派单/放行/重打（含审批到该机的通过）
 *   settings = 改设置/控制指令/清错/AMS/特种槽
 *
 * 用法：requirePrinterPerm('settings') 挂在 printerId 路由（params/body 取 id）。
 * 语义：非受控机（无 grant 涉及）= 维持现状（放行，角色闸继续把动作级别）；
 *       受控机 = 必须有对应 perm，否则 404（observe 缺失=不泄露存在性）/403。
 * admin / api-token 恒全通。自动分发/视觉链/系统巡检不受影响（只闸用户路由）。
 */

const permStore = require('../services/permStore');

function printerIdFrom(req) {
  if (req.params && req.params.id != null && /^\d+$/.test(String(req.params.id))) return Number(req.params.id);
  const b = req.body || {};
  for (const k of ['printerId', 'printer_id']) {
    if (b[k] != null && Number.isFinite(Number(b[k]))) return Number(b[k]);
  }
  // 指定机语义（reservations approve/reprint：单据里的 assignedPrinter 是机名——
  // 名字到 id 的映射在路由层处理，这里不吃名字）
  return null;
}

/** v240 审查修复（UI 工位 P0 D3；01-01 生产实锤）：路径 id 必须是规范十进制整数。
 *  此前 printerIdFrom 对 `/api/printers/1.5/pause` 这类非数字 id 判「本闸不管」放行，而 handler
 *  `parseInt('1.5')=1` 照常执行 → 机级权限（observe/settings）被整体绕过——实测带管理令牌的探测
 *  请求真打到了 id=1 的机器。畸形 id 一律 404，不区分受控与否（不泄露存在性）。 */
function malformedPathId(req) {
  const raw = req.params && req.params.id;
  return raw != null && !/^\d+$/.test(String(raw));
}

function requirePrinterPerm(kind) {
  return (req, res, next) => {
    if (malformedPathId(req)) return res.status(404).json({ error: '打印机不存在' });
    const pid = printerIdFrom(req);
    if (pid == null) return next(); // 无打印机定位=本闸不管（角色闸已在）
    const perms = permStore.resolvePrinterPerms(req.user, pid);
    if (perms === null) return next(); // 非受控机=现状全通
    if (!perms.includes('observe')) {
      // 404：不泄露受控机的存在性（连「它存在但你没权限」都不说）
      return res.status(404).json({ error: '打印机不存在' });
    }
    if (kind && kind !== 'observe' && !perms.includes(kind)) {
      return res.status(403).json({ error: `权限不足：该打印机需要「${kind === 'dispatch' ? '分发' : kind === 'settings' ? '更改设置' : kind}」权限（联系管理员授权）` });
    }
    next();
  };
}

/** 机队列表过滤：受控机中无 observe 的剔除；无受控机=原样返回（null 语义） */
function filterFleetForUser(user, printers) {
  const role = String(user && user.role || '');
  if (role === 'admin' || String(user && user.username) === 'api-token') return printers;
  const visible = permStore.visiblePrinterIds(user, printers.map((p) => p.id));
  if (visible === null) return printers;
  return printers.filter((p) => visible.has(Number(p.id)));
}

/**
 * v220 自动档：GET=observe / 写操作=settings（printers.js :id 子树一键挂闸用）。
 * 语义同 requirePrinterPerm（非受控机放行走角色闸；受控机 404/403）。
 * v240：⚠ 本闸必须挂在 requireUser() **之后**（printers.js：router.use('/:id', requireUser(), requirePrinterPermAuto())）
 * ——req.user 只由 requireUser 赋值；原挂法先于各路由的 requireUser 执行，req.user 恒 undefined，
 * 受控机对所有人（含 admin/api-token）一律 404，等于「一设授权整机消失」。
 */
function requirePrinterPermAuto() {
  return (req, res, next) => {
    if (malformedPathId(req)) return res.status(404).json({ error: '打印机不存在' });
    const kind = req.method === 'GET' ? 'observe' : 'settings';
    const pid = printerIdFrom(req);
    if (pid == null) return next();
    const perms = permStore.resolvePrinterPerms(req.user, pid);
    if (perms === null) return next();
    if (!perms.includes('observe')) {
      return res.status(404).json({ error: '打印机不存在' });
    }
    if (kind !== 'observe' && !perms.includes(kind)) {
      return res.status(403).json({ error: '权限不足：该打印机需要「更改设置」权限（联系管理员授权）' });
    }
    next();
  };
}

/**
 * v220：用户对某打印机的 perm 校验（名字或 id 均可；admin/api-token 恒放行）。
 * 供路由内联调用（manualDispatch/reprint/approve 这类 printerId 要从单据解析的口）。
 * @returns {null|string} null=放行；字符串=拒绝原因（403 文案）
 */
function checkPrinterPerm(user, nameOrId, kind) {
  const role = String((user && user.role) || '');
  if (role === 'admin' || String((user && user.username) || '') === 'api-token') return null;
  let pid = Number(nameOrId);
  if (!Number.isFinite(pid)) {
    const pr = require('../config').printers.find((p) => p.name === String(nameOrId || '').trim());
    if (!pr) return null; // 未登记机=无受控概念
    pid = Number(pr.id);
  }
  const perms = permStore.resolvePrinterPerms(user, pid);
  if (perms === null) return null; // 非受控机=现状放行
  if (!perms.includes('observe') && kind === 'observe') return '权限不足：该打印机需要「观察」权限';
  if (kind && kind !== 'observe' && !perms.includes(kind)) {
    return `权限不足：该打印机需要「${kind === 'dispatch' ? '分发' : kind === 'settings' ? '更改设置' : kind}」权限（联系管理员授权）`;
  }
  return null;
}

module.exports = { requirePrinterPerm, requirePrinterPermAuto, checkPrinterPerm, filterFleetForUser, printerIdFrom };
