// 核心域：主题/错误遥测/全局状态/连接横幅/toast/角色/账号域
// v176 前端拆分：自 index.html 内联块迁出（纯全局作用域、加载顺序=原相对顺序，
// 函数互调语义不变；顶层 let/const 已转 var 保证跨文件可见）
// 主题切换（UI 层）：亮/暗持久化到 localStorage
function toggleTheme() {
  const cur = document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', cur);
  try { localStorage.setItem('qli-theme', cur); } catch (e) { /* 忽略 */ }
  const icon = document.getElementById('themeIcon');
  if (icon) icon.textContent = cur === 'light' ? '☀' : '◐';
  if (typeof renderThemeIcon === 'function') renderThemeIcon();
}
(function initThemeIcon() {
  document.addEventListener('DOMContentLoaded', () => {
    const icon = document.getElementById('themeIcon');
    if (icon) icon.textContent = document.documentElement.getAttribute('data-theme') === 'light' ? '☀' : '◐';
  });
})();

// 全局错误遥测（必须最先挂载）：异步静默失败=「界面没反应」类事故总根源，现场留痕
window.__errs = [];
window.addEventListener('error', (e) => window.__errs.push('ERR: ' + e.message + ' @' + (e.filename || '').split('/').pop() + ':' + e.lineno));
window.addEventListener('unhandledrejection', (e) => window.__errs.push('REJ: ' + ((e.reason && e.reason.message) || e.reason)));

var TAXONOMY = null;
var ME = null;
var authMode = 'login';
var COLORS = [];         // 颜色字典（/api/print/colors，datalist + 未识别提示）
var COLOR_MAP = {};      // 色名↔RGB 表（v97 切片色板最近色命名提示）
var PRINTER_NAMES = []; // 已登记打印机名（/api/printers，指定打印机 datalist 与 givenUp 恢复下拉）
// v160 F9b（E 线 P0 实案：轮询静默失败=列表静默停摆无提示）：连接状态横幅
var _connFailCount = 0;
function showConnBanner(failed) {
  _connFailCount = failed ? _connFailCount + 1 : 0;
  let bar = document.getElementById('connBanner');
  if (_connFailCount >= 2 && !bar) {
    bar = document.createElement('div');
    bar.id = 'connBanner';
    bar.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:9998;background:#e65100;color:#fff;padding:8px 16px;font-size:13px;text-align:center';
    bar.textContent = '⚠️ 连接中断，数据未更新——自动重试中…';
    document.body.appendChild(bar);
  } else if (_connFailCount < 2 && bar) bar.remove();
}
var GIVEN_UP_IDS = new Set(); // 放弃池单号集合（列表行显形用，loadGivenUp 刷新）
// v163 A 线 P2-6：仍挂取件闸的「单号 rid」集合（external-/manual- 前缀除外，loadGivenUp 刷新）——
// 已完成单已落 receipt 但单号仍在此集合 = 确认已受理但闸未放行（视觉核对中间态）的唯一稳定判据
var RECEIPT_HOLD_IDS = new Set();
var $ = (id) => document.getElementById(id);

// esc / fmtLocalTime / startPolling 已抽至 /common.js（v121 P3），此处不再内联定义

function toast(msg) { const t = $('toast'); t.textContent = msg; t.style.display = 'block'; setTimeout(() => t.style.display = 'none', 4000); }
var isReviewer = () => ME && ['reviewer', 'admin'].includes(ME.role);
var isAdmin = () => ME && ME.role === 'admin';

function switchAuth(mode) { // 注册重新开放（2026-10-28 曼波令）：登录/注册双模式
  authMode = mode;
  $('tabLogin').className = mode === 'login' ? 'on' : '';
  $('tabRegister').className = mode === 'register' ? 'on' : '';
  $('authDisplayName').style.display = mode === 'register' ? '' : 'none';
  $('authDisplayName').style.flex = mode === 'register' ? '1' : '';
  $('authSubmitBtn').textContent = mode === 'register' ? '注 册' : '登 录';
}

async function doAuth() {
  const username = $('authUsername').value.trim();
  const password = $('authPassword').value;
  const url = authMode === 'login' ? '/api/auth/login' : '/api/auth/register';
  let body = authMode === 'login' ? { username, password }
    : { username, password, displayName: $('authDisplayNameInput').value.trim() };
  // A 线 P0-1（注册邀请码地雷）：若邀请码框已插入，注册请求带上 inviteCode——
  // 后端 REGISTER_INVITE_CODE 未开启时该字段被忽略，开启时校验通过
  if (authMode === 'register' && $('authInvite') && $('authInvite').value.trim()) body.inviteCode = $('authInvite').value.trim();
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) {
    $('authHint').className = 'hint bad'; $('authHint').textContent = data.error;
    // 邀请码地雷拆除：注册失败且错误信息含「邀请码」（或后端发 inviteRequired 标记）→
    // 动态插入邀请码输入框，用户补填后重试自动带 inviteCode 字段
    if (authMode === 'register' && (data.inviteRequired || /邀请码/.test(String(data.error || '')))) {
      ensureInviteBox();
      $('authInvite')?.focus();
    }
    return;
  }
  if (authMode === 'register') { toast('✅ 注册成功，已登录为「' + data.displayName + '」'); }
  $('authHint').textContent = '';
  await loadMe();
  if (ME) maybeOpenDeepLink(); // v178 P1：深链「先开链接→再登录」场景回补（登录前 URL 参数挂着无人消费；函数幂等，无参即返回）
}

async function logout() {
  await fetch('/api/auth/logout', { method: 'POST' });
  ME = null;
  renderIdentity();
}

async function changePassword() {
  const oldPassword = prompt('当前密码：');
  if (!oldPassword) return;
  const newPassword = prompt('新密码（≥6 位）：');
  if (!newPassword) return;
  const res = await fetch('/api/auth/change-password', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ oldPassword, newPassword }),
  });
  const data = await res.json();
  toast(res.ok ? '✅ 密码已修改' : '❌ ' + data.error);
}

async function loadMe() {
  try {
    const res = await fetch('/api/auth/me');
    ME = res.ok ? await res.json() : null;
  } catch { ME = null; }
  renderIdentity();
}

function renderIdentity() {
  const box = $('userbox');
  if (!ME) {
    box.innerHTML = '';
    $('authCard').style.display = 'block';
    $('appBody').style.display = 'none';
    return;
  }
  $('authCard').style.display = 'none';
  $('appBody').style.display = 'block';
  // v70：页内跳转由 site-nav 统一承载（训练录入台/审批台链接曾与导航重复）
  box.innerHTML = `你好，<b>${esc(ME.displayName)}</b><span class="role r-${ME.role}">${ME.role}</span>
    <button onclick="genBindCode()" title="生成飞书私信通知绑定码：在飞书给机器人发 /print-bind 码">🔔 飞书通知</button>
    <button onclick="changePassword()">改密码</button>
    <button onclick="logout()">退出</button>`;
  $('adminCard').style.display = isAdmin() ? 'block' : 'none';
  loadUsers();
}

/** 生成飞书私信通知绑定码（2026-10-29）：6 位一次性码 5 分钟有效——在飞书给对话机器人
 *  发「/print-bind 码」完成绑定，之后打印完成/失败/取消/驳回都会私信到本人 */
async function genBindCode() {
  const res = await fetch('/api/auth/bind-code', { method: 'POST' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return toast('❌ ' + (data.error || '生成失败'));
  prompt(`🔔 飞书私信通知绑定码（${Math.round((data.expiresInSeconds || 300) / 60)} 分钟内有效，一次性）：\n\n${data.code}\n\n在飞书里给对话机器人发送：/print-bind ${data.code}\n绑定成功后，打印完成/失败/取消/驳回等事件会私信你。`, data.code);
}

async function loadUsers() {
  if (!isAdmin()) return;
  const res = await fetch('/api/auth/users');
  if (!res.ok) return;
  const users = await res.json();
  $('userList').innerHTML = `<table><tr><th>用户名</th><th>姓名</th><th>角色</th><th>飞书通知</th><th>最后登录</th><th>操作</th></tr>` +
    users.map(u => `<tr><td>${esc(u.username)}</td><td>${esc(u.displayName)}</td>
      <td><select class="roleSel" onchange="setRole('${u.id}', this.value)">
        ${['member','reviewer','admin'].map(r => `<option ${u.role === r ? 'selected' : ''}>${r}</option>`).join('')}
      </select></td>
      <td class="detail">${u.feishuOpenId ? `✅ 已绑定 <button class="mini" onclick="setFeishuOpenId('${u.id}', '')">解除</button>` : `<button class="mini" onclick="setFeishuOpenId('${u.id}')">绑定</button>`}</td>
      <td class="detail">${esc(fmtLocalTime(u.lastLoginAt, true)) || '从未登录'}</td>
      <td><button class="mini" onclick="resetPwd('${u.id}')">重置密码</button> <button class="mini" onclick="deleteUser('${u.id}', '${esc(u.username)}')">删除</button></td></tr>`).join('') + '</table>';
}

/** 删除账号（2026-10-29）：admin 管理 action——账号与全部会话即删，历史预约单保留 */
async function deleteUser(id, username) {
  if (!confirm(`删除账号「${username}」？\n\n该账号将无法登录（会话全部失效）；其历史预约单保留在列表中。`)) return;
  const res = await fetch(`/api/auth/users/${id}/delete`, { method: 'POST' });
  const data = await res.json().catch(() => ({}));
  if (res.ok) toast(`✅ 已删除账号 ${data.deleted}（${data.displayName}）`);
  else toast('❌ ' + (data.error || '删除失败'));
  loadUsers();
}

/** 绑定/解除飞书 openId（2026-10-28 曼波令「打印进程私信告知申请人」）：打印完成/失败/
 *  取消/驳回等进程事件 DM 到该 open_id */
async function setFeishuOpenId(id, current) {
  if (current === '') {
    if (!confirm('解除该账号的飞书私信通知绑定？')) return;
    var openId = '';
  } else {
    openId = prompt('该用户的飞书 open_id（ou_ 开头，飞书开放平台/API 可查；打印进程会私信到此身份）：');
    if (!openId) return;
  }
  const res = await fetch(`/api/auth/users/${id}/feishu`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ openId }) });
  const data = await res.json().catch(() => ({}));
  if (res.ok) toast(openId ? '✅ 已绑定飞书私信' : '已解除绑定');
  else toast('❌ ' + (data.error || '失败'));
  loadUsers();
}

async function resetPwd(id) {
  if (!confirm('重置该用户的密码？（生成随机临时密码，会话全清，请转告本人登录后修改）')) return;
  const res = await fetch(`/api/auth/users/${id}/reset-password`, { method: 'POST' });
  const data = await res.json().catch(() => ({}));
  if (res.ok) {
    prompt(`✅ 已重置 ${data.username} 的密码，临时密码如下（只显示这一次，请复制转告）：`, data.tempPassword);
    loadUsers();
  } else toast('❌ ' + (data.error || '失败'));
}

async function setRole(id, role) {
  const res = await fetch(`/api/auth/users/${id}/role`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ role }) });
  const data = await res.json();
  toast(res.ok ? `✅ 已调整为 ${data.role}` : '❌ ' + data.error);
}

