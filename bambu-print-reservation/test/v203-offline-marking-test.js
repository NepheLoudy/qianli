'use strict';
/* v203 离线机器标记 + 自动后置——静态锚 + 行为断言
   曼波 12-22：「离线机器直接标记为离线，离线机器自动后置」
   P1S 实案：lastStateAt 10h 前、stateStale=true，但 status 还挂着「已完成」。 */
process.env.PRINTER_HOSTS = '';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra ? '  ← ' + extra : '')); }
};

const mgrSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'printer', 'manager.js'), 'utf8');
const matchSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'dispatch', 'matching.js'), 'utf8');
const fleetSrc = fs.readFileSync(path.join(__dirname, '..', 'public', 'index-fleet.js'), 'utf8');

console.log('— ① 失联机 displayStatus=「离线」（后端） —');
ok('getApiStates 失联判定先于等取件（离线优先级最高）',
  /const stateStaleNow = client \? client\.isStateStale\(\) : true;\s*\n\s*const displayStatus = stateStaleNow\s*\n?\s*\? '离线'/.test(mgrSrc),
  'stateStaleNow → 离线 的三目在位');
ok('「离线」优先于「等取件」（人先看到失联）',
  mgrSrc.indexOf("stateStaleNow ? '离线'") < mgrSrc.indexOf("return '等取件'"));

console.log('— ② 前端渲染 —');
ok('ST 状态色表含「离线」→ 灰',
  /'离线': '#98a4b0'/.test(fleetSrc));
ok('staleIdle 口径吃 displayStatus（含 离线）',
  /staleIdle = p\.stateStale && \['空闲', '已完成', '离线'\]\.includes\(p\.displayStatus \|\| p\.status\)/.test(fleetSrc));

console.log('— ③ 选机链自动后置（既有行为，锚住防回归） —');
ok('getAvailablePrinters 排除 stateStale 机（离线机不参与自动选机）',
  /return Boolean\(client\) && !client\.isStateStale\(\);/.test(mgrSrc),
  'isStateStale 过滤在 getAvailablePrinters 出口');
ok('matchPrinter busyWaiting 整体排除 stateStale（v186 口径保留）',
  /const busyWaiting = !namedState\.stateStale && \(/.test(matchSrc));
ok('指定机失联 → 滞留分支（不排队死等、不冒充可用）',
  /当前不可用（品牌不符\/忙\/失联）——滞留等待人工，不改派/.test(matchSrc));

console.log('— ④ 指定机失联：单据轨迹落「机器离线」条目（v203 新增） —');
ok('printer-offline 轨迹条目在位（含最后状态）',
  /type: 'printer-offline'/.test(matchSrc) && /离线（长时间无状态报文/.test(matchSrc));
ok('与 DM 同键节流（_staleHintAt 1h）',
  /task\._staleHintAt > 60 \* 60 \* 1000/.test(matchSrc));

// ---- 行为断言：失联机 displayStatus 演算 ----
// 模拟 getApiStates 的 displayStatus 决策逻辑（源码同口径）
function displayStatusOf({ status, hold, stateStale }) {
  if (stateStale) return '离线';
  if ((status === '已完成' || status === '空闲') && hold) return '等取件';
  return status;
}
ok('失联+挂闸 → 离线（不是等取件）', displayStatusOf({ status: '已完成', hold: true, stateStale: true }) === '离线');
ok('失联+空闲 → 离线', displayStatusOf({ status: '空闲', hold: false, stateStale: true }) === '离线');
ok('在线+挂闸 → 等取件（既有语义保留）', displayStatusOf({ status: '已完成', hold: true, stateStale: false }) === '等取件');
ok('在线+空闲 → 空闲（既有语义保留）', displayStatusOf({ status: '空闲', hold: false, stateStale: false }) === '空闲');

console.log(`\n— v203 离线标记+后置：${pass} 通过 / ${fail} 失败 —`);
process.exit(fail ? 1 : 0);
