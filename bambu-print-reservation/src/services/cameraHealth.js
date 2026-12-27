/**
 * 相机通道健康度（v226，曼波 12-28「让 c5p 以后也别再有这种问题了」）：
 * C5P 相机 8080 半死反复发作（12-24~12-28 连续多日：拍照超时 → 取件闸视觉验收反复失败
 * → 闸摘不掉卡单，只有现场断电重启能恢复；12-27 一天 16 轮失败/DM 无人可见）。本模块把
 * 「相机无响应」从每轮瞬时日志升级为**显式状态**：
 *   - cameraSnapshots.snapshot() 是全仓唯一拍照出口：成功 → reportOk（连续失败清零、dead 摘除）；
 *     失败 → reportFail（连续 ≥ CAMERA_DEAD_FAILS 判 dead；since=首败时刻）。
 *   - 观测面：manager.getApiStates() 透出 cameraHealth → 观察台机队卡「📷 相机无响应」徽标。
 *   - 消费面：取件闸验收拍照失败分支（dead → 降频退避 + 单据轨迹/DM 说清「需现场断电重启」）；
 *     printerConnect 回线事件（现场断电重启后 WiFi/轮询回线）→ 清退避并触发一次复验自愈。
 * 纯内存态：重启归零可接受——相机活没活由下一拍实测重判（不持久化假状态）。
 */
const FAIL_THRESHOLD = Math.max(1, Number(process.env.CAMERA_DEAD_FAILS || 3));
const map = new Map(); // printerName → { fails, dead, since, lastFailAt, lastOkAt, lastError }

/** 拍照成功：清零失败计数并摘 dead；返回 {recovered}（之前是 dead → true，供调用方记恢复日志） */
function reportOk(name) {
  const key = String(name || '');
  if (!key) return { recovered: false };
  const prev = map.get(key) || null;
  const recovered = Boolean(prev && prev.dead);
  map.set(key, {
    fails: 0,
    dead: false,
    since: null,
    lastFailAt: prev ? prev.lastFailAt : null,
    lastOkAt: Date.now(),
    lastError: null,
  });
  return { recovered };
}

/** 拍照失败：连续失败累计；达到阈值置 dead。返回 {dead, fails, becameDead, since} */
function reportFail(name, error) {
  const key = String(name || '');
  if (!key) return { dead: false, fails: 0, becameDead: false, since: null };
  const prev = map.get(key) || { fails: 0, dead: false, since: null, lastFailAt: null, lastOkAt: null };
  const now = Date.now();
  const fails = (prev.fails || 0) + 1;
  const dead = fails >= FAIL_THRESHOLD;
  const rec = {
    fails,
    dead,
    since: prev.dead ? prev.since : (dead ? now : null),
    lastFailAt: now,
    lastOkAt: prev.lastOkAt || null,
    lastError: String(error || '').slice(0, 200),
  };
  map.set(key, rec);
  return { dead, fails, becameDead: dead && !prev.dead, since: rec.since };
}

function get(name) {
  const rec = map.get(String(name || ''));
  return rec ? { ...rec } : null;
}

function isDead(name) {
  const rec = map.get(String(name || ''));
  return Boolean(rec && rec.dead);
}

/** 单测复位 */
function _reset() { map.clear(); }

module.exports = { reportOk, reportFail, get, isDead, _reset, FAIL_THRESHOLD };
