'use strict';

/**
 * v220 权限架构（曼波 12-24 令「账号权限架构隔离：分组管理打印机，给指定人员开放
 * 某组或某台打印机的分发/观察/更改设置权限」）：
 *
 * 数据模型（bambu-data/perm-groups.json）：
 *   groups: [{ id, name, printerIds:[数字] }]            —— 打印机分组
 *   grants: [{ username, target, perms[] }]              —— 人员授权
 *     target = "group:<gid>" | "printer:<数字id>"
 *     perms  ⊆ ["observe", "dispatch", "settings"]
 *
 * 语义（单一真源 = resolvePrinterPerms）：
 *   - 受控机 = 出现在任一 grant target 里的打印机（直指或经组）
 *   - 受控机的用户权限 = 该用户对其全部相关 grant 的 perms 并集
 *   - 未受控机（无任何 grant 涉及）= 维持现状（全员可见，角色闸管动作）——权限系统
 *     是打印机级细分，不替代角色闸
 *   - admin / api-token 恒全通（MANUAL 覆盖）
 *   - 授权 perms 不含 observe → 该用户对受控机**不可见**（列表剔除+单查 404，不泄露存在性）
 */

const fs = require('fs');
const path = require('path');
const { readJsonSafe, writeJsonAtomic } = require('./jsonStore');

const FILE = process.env.PERM_GROUPS_FILE || path.join(process.env.PRINTER_SNAPSHOTS_DIR || 'C:/home/qianli/bambu-data', 'perm-groups.json');

const KINDS = ['observe', 'dispatch', 'settings'];

// v240 审查修复（架构工位 P1「非原子写 + 损坏即 fail-open」）：
//   - 写：tmp+rename 原子落盘（原直写——半截文件=下次解析失败）
//   - 读：mtime+size 缓存（原每请求 readFileSync，机队过滤/机级闸全是热路径）
//   - 损坏语义钉死（曼波 v216 安全 doctrine「宁转人工不放行」的推论）：JSON 损坏 → 原文件隔离
//     保留现场 + 非 admin 一律按「受控无授权」拒绝（原口径返回空表=全员全可见，且下次 save 永久覆盖）；
//     admin/api-token 恒全通，经权限面板重写即恢复（isCorrupt 供 /api/health 与面板告警）
let _cache = null;    // { mtimeMs, size, data }
let _corrupt = null;  // { at, quarantined, error } —— save() 后清除
let _corruptLogged = false;

function load() {
  let st;
  try { st = fs.statSync(FILE); } catch { _cache = null; return { groups: [], grants: [] }; }
  if (_cache && _cache.mtimeMs === st.mtimeMs && _cache.size === st.size) return _cache.data;
  const r = readJsonSafe(FILE);
  if (!r.ok) {
    _corrupt = { at: Date.now(), quarantined: r.quarantined, error: r.error };
    if (!_corruptLogged) {
      _corruptLogged = true;
      console.error('[权限] perm-groups.json JSON 损坏——已隔离保留现场：' + r.quarantined + '；非 admin 按受控无授权拒绝（fail-closed），admin 经权限面板重写即恢复');
    }
    _cache = null;
    return { groups: [], grants: [] };
  }
  const d = r.data || {};
  const data = {
    groups: Array.isArray(d.groups) ? d.groups : [],
    grants: Array.isArray(d.grants) ? d.grants : [],
  };
  _cache = { mtimeMs: st.mtimeMs, size: st.size, data };
  return data;
}

function save(data) {
  writeJsonAtomic(FILE, data);
  _corrupt = null;
  _corruptLogged = false;
  _cache = null; // rename 后 mtime 变，下次 load 重建
}

const validKinds = (perms) => Array.isArray(perms) ? [...new Set(perms.filter((p) => KINDS.includes(p)))] : [];

const permStore = {
  FILE,
  KINDS,
  /** v240：权限档损坏态（null=健康；{at, quarantined, error}=已隔离待 admin 经面板重写） */
  isCorrupt: () => (_corrupt ? Object.assign({}, _corrupt) : null),

  groups() { return load().groups; },
  grants() { return load().grants; },

  /** 组增改（id 缺省自动生成） */
  setGroup({ id, name, printerIds }) {
    const data = load();
    const gid = String(id || 'g' + Date.now().toString(36)).trim();
    if (!gid) throw new Error('组 id 不能为空');
    const gname = String(name || '').trim();
    if (!gname) throw new Error('组名不能为空');
    const pids = [...new Set((Array.isArray(printerIds) ? printerIds : []).map(Number).filter(Number.isFinite))];
    const idx = data.groups.findIndex((g) => g.id === gid);
    if (idx >= 0) data.groups[idx] = { id: gid, name: gname, printerIds: pids };
    else data.groups.push({ id: gid, name: gname, printerIds: pids });
    save(data);
    return data.groups.find((g) => g.id === gid);
  },

  deleteGroup(id) {
    const data = load();
    data.groups = data.groups.filter((g) => g.id !== String(id));
    // 级联：删组同时删该组的授权（组没了授权悬空）
    data.grants = data.grants.filter((g) => g.target !== 'group:' + String(id));
    save(data);
    return { deleted: String(id) };
  },

  /** 授权增改（username+target 定位） */
  setGrant({ username, target, perms }) {
    const uname = String(username || '').trim();
    if (!uname) throw new Error('username 不能为空');
    const tgt = String(target || '').trim();
    if (!/^group:.+|^printer:\d+$/.test(tgt)) throw new Error('target 必须是 group:<id> 或 printer:<数字id>');
    const permsList = validKinds(perms);
    const data = load();
    const idx = data.grants.findIndex((g) => g.username === uname && g.target === tgt);
    if (permsList.length === 0) {
      if (idx >= 0) data.grants.splice(idx, 1); // 空 perms=删授权
    } else if (idx >= 0) data.grants[idx].perms = permsList;
    else data.grants.push({ username: uname, target: tgt, perms: permsList });
    save(data);
    return { username: uname, target: tgt, perms: permsList };
  },

  deleteGrant(username, target) {
    const data = load();
    data.grants = data.grants.filter((g) => !(g.username === String(username) && g.target === String(target)));
    save(data);
    return { deleted: { username: String(username), target: String(target) } };
  },

  /**
   * 打印机 → 涉及它的全部 grant（直指 printer:<id> + 组含 printerIds 含 id）
   * @param {number|string} printerId
   */
  grantsForPrinter(printerId) {
    const pid = Number(printerId);
    const data = load();
    const groupIdsWithPrinter = new Set(data.groups.filter((g) => g.printerIds.map(Number).includes(pid)).map((g) => g.id));
    return data.grants.filter((g) => {
      const m = /^group:(.+)$/.exec(g.target);
      if (m) return groupIdsWithPrinter.has(m[1]);
      return g.target === 'printer:' + String(pid);
    });
  },

  /**
   * 打印机是否受控（有任何 grant 涉及）——受控机的用户访问走权限判定
   */
  isControlled(printerId) {
    return this.grantsForPrinter(printerId).length > 0;
  },

  /**
   * 用户对某打印机的有效权限（并集）。
   * v216 语义钉死（曼波安全 doctrine）：受控机（有 grant 涉及）但本人无记录 → **空数组**
   * = 不可见不可动（宁转人工不放行）；非受控机（无任何 grant 涉及）→ **null** = 维持
   * 现状全通走角色闸。消费方（permGuard）按 null 放行、[] 拒绝。
   * @returns {string[]|null}
   */
  resolvePrinterPerms(user, printerId) {
    const role = String(user && user.role || '');
    if (role === 'admin') return [...KINDS]; // admin 恒全通
    if (String(user && user.username) === 'api-token') return [...KINDS];
    load(); // 触发损坏检测（缓存命中零开销）
    if (_corrupt) return []; // v240：损坏态受控集合未知 → 按「受控无授权」拒（fail-closed）
    const relevant = this.grantsForPrinter(printerId);
    if (!relevant.length) return null; // 非受控机=维持现状
    const grants = relevant.filter((g) => g.username === String(user && user.username || ''));
    if (!grants.length) return []; // 受控机但本人无授权=拒（空数组）
    return [...new Set(grants.flatMap((g) => g.perms))].filter((p) => KINDS.includes(p));
  },

  /**
   * 用户可见的打印机 id 集合（给机队列表过滤）：
   * 返回 null = 无受控机（全部可见，现状）；否则= Set(可见 printerId)
   * 可见 = 非受控机（无 grant 涉及）∪ 该用户有 observe（或任意 grant）的受控机
   */
  visiblePrinterIds(user, allPrinterIds) {
    const data = load();
    const role = String(user && user.role || '');
    if (role === 'admin' || String(user && user.username) === 'api-token') return null;
    if (_corrupt) return new Set(); // v240：损坏态非 admin 机队全不可见（与 resolvePrinterPerms 同口径）——须在「空表=全可见」之前判
    if (!data.grants.length) return null; // 权限系统空转=现状全可见
    const groupById = new Map(data.groups.map((g) => [g.id, g]));
    const controlled = new Map(); // printerId(Number) → merged perms（有 grant 涉及的机）
    for (const g of data.grants) {
      const m = /^group:(.+)$/.exec(g.target);
      const pids = m
        ? ((groupById.get(m[1]) || {}).printerIds || []).map(Number)
        : [Number(/^printer:(\d+)$/.exec(g.target)[1])];
      for (const pid of pids) {
        if (!Number.isFinite(pid)) continue;
        const mine = g.username === String(user && user.username || '');
        const cur = controlled.get(pid) || { controlled: true, mine: false, perms: [] };
        if (mine) { cur.mine = true; cur.perms = [...new Set([...cur.perms, ...g.perms])]; }
        controlled.set(pid, cur);
      }
    }
    if (!controlled.size) return null;
    const visible = new Set();
    for (const pid of allPrinterIds.map(Number)) {
      const c = controlled.get(pid);
      if (!c) { visible.add(pid); continue; } // 非受控机=可见
      if (c.mine) visible.add(pid); // 有本人 grant 的受控机=可见（ perms 决定可否动作）
      // 无本人 grant 的受控机=不可见
    }
    return visible;
  },
};

module.exports = permStore;
