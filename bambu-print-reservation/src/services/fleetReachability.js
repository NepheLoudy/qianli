/**
 * v194（缺陷③，H2D 003 单 12-20 无线单播黑洞实案）：机队「关联正常但不可达」自动巡检。
 *
 * 实案复盘：H2D 当天 4A 侧关联正常（-33dBm）、ARP REACHABLE、DHCP 正常续租，但
 * 4A→H2D 单播全黑洞（4A 自己 ping H2D 100% 丢包，A5P/C5P 对照 0%）——wifi 射频
 * 半死（站点关联在、上行报文能流，AP→站点的单播帧全被丢）。处置=4A 上 ubus
 * hostapd del_client 定向踢站点，站点 ~5s 自愈重连，此前全靠人工（脚本在 qianli-ops
 * Temp，不入仓）。
 *
 * 本模块形态（曼波定的边界）：
 *   · 周期（默认 10min）对机队做 TCP 可达性探测——拓竹探 8883（MQTT TLS 端口）、
 *     闪铸探 8899（控制端口），连不上才叫「不可达」，跟状态报文是否新鲜交叉验证：
 *       - 报文新鲜 + TCP 连不进 = 单播黑洞（实案形态，踢站点可自愈）
 *       - 报文也停滞 = 整机失联（踢站点大概率无效，走既有失联链路/现场查机）
 *   · 只在**明确不可达**时给踢建议：连续 N 轮（默认 3，env 可调）探测失败，且当场
 *     再补 2 次复核探测（间隔 10s）全失败——瞬时网络抖动/探测自误不触发。
 *   · **跳过正在打印的机器**（打印中/准备中/切片中/暂停 + 引擎在打/直打对账窗口）：
 *     只记录不可达，不出踢建议——踢站点会断连接，不许打断在打的机。
 *   · 每次命中/复核/恢复全留 JSONL 审计日志（谁、为什么、何时恢复）；建议块
 *     （可执行命令）同时进控制台日志（pm2 可见）。
 *   · 本仓**不直接 SSH 4A**、不引入路由器凭据（铁律）——命中只产出「在 4A 上
 *     可直接粘贴执行的踢站点命令块」，由运维执行；踢后下一轮巡检自动复测，
 *     恢复即记 recovered。真要自动化踢，须另行接入 4A 调用通道且保留本处全部护栏。
 *   · 总开关 FLEET_REACHABILITY_SWEEP 默认**关闭**——曼波决定何时开（默认不巡检
 *     不出任何建议，零行为面）。
 *
 * env 清单：
 *   FLEET_REACHABILITY_SWEEP=1          总开关（默认关）
 *   FLEET_REACHABILITY_INTERVAL_MS      巡检周期（默认 600000=10min）
 *   FLEET_REACHABILITY_FAILS           连续失败轮数阈值（默认 3）
 *   FLEET_REACHABILITY_TIMEOUT_MS      单次 TCP 探测超时（默认 3000）
 *   FLEET_REACHABILITY_RESUGGEST_MS    仍不可达时重发建议的间隔（默认 3600000=1h）
 *   FLEET_REACHABILITY_LOG             JSONL 审计日志路径（默认 snapshots 目录下）
 *   FLEET_AP_HOST                      4A 的地址（可选，仅用于提示文案）
 *   FLEET_MAC_<机名>                    已知站点 MAC（可选；缺省时建议块用 ip neigh 现查）
 */
const net = require('net');
const fs = require('fs');
const path = require('path');

/** 拓竹=MQTT TLS 8883（client.js connect 端口），闪铸=控制端口 8899（M114 同端口免认证） */
function probePortFor(st) {
  return st.brand === 'flashforge' ? 8899 : 8883;
}

/** 单次 TCP 探测：连上即成功（不握手不发数据，SYN/ACK 足证单播链路通） */
function probeTcp(host, port, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    let sock = null;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      try { if (sock) sock.destroy(); } catch { /* 已关 */ }
      resolve(ok);
    };
    try {
      sock = net.connect({ host, port });
      sock.setTimeout(Number(timeoutMs) || 3000, () => finish(false));
      sock.once('connect', () => finish(true));
      sock.once('error', () => finish(false));
    } catch { finish(false); }
  });
}

/** 审计日志（JSONL 追加，失败不阻塞主流程） */
function _defaultLogPath() {
  return process.env.FLEET_REACHABILITY_LOG
    || path.join(process.env.PRINTER_SNAPSHOTS_DIR || 'C:/home/qianli/bambu-data/snapshots', '_fleet-reachability.jsonl');
}
function _logEvent(evt) {
  try {
    const file = _defaultLogPath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify({ ts: new Date().toISOString(), ...evt }) + '\n');
  } catch { /* 日志失败不阻塞巡检 */ }
}

/** 机端是否处于打印工作态（踢站点会断连接——在打的机只记录不出建议） */
function _isPrintingState(st, dispatcher) {
  const workStates = ['打印中', '准备中', '切片中', '暂停'];
  if (workStates.includes(String(st.status || ''))) return true;
  try {
    if (dispatcher && dispatcher.printing && dispatcher.printing.has(Number(st.id))) return true;
    if (dispatcher && dispatcher.externalBusy && dispatcher.externalBusy.has(Number(st.id))) return true;
  } catch { /* 引擎单例不可用不阻塞 */ }
  return false;
}

/**
 * 生成踢站点建议块（人话+可直接粘贴执行）。
 * 已知 MAC（env FLEET_MAC_<机名>）直接嵌入；缺省时建议在 4A 上用 ip neigh 现查——
 * arp 表里 REACHABLE 项的 MAC 即站点地址（实案口径），顺带 assoclist 验「关联正常」。
 */
function kickSuggestion(st, evt) {
  const ip = st.host;
  const nameKey = String(st.name || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const knownMac = (process.env['FLEET_MAC_' + nameKey] || '').trim();
  const ap = process.env.FLEET_AP_HOST ? `（${process.env.FLEET_AP_HOST}）` : '';
  const why = evt.stateFresh
    ? '状态报文仍在流（机活着、wifi 关联在）但 TCP 连不进——典型「关联正常但不可达」单播黑洞'
    : '状态报文也已停滞（整机失联）——踢站点大概率无效，建议先现场查机/断电重启';
  const lines = [
    `[巡检] ⚠️ ${st.name}（${ip}）连续 ${evt.rounds} 轮 TCP 探测失败（${probePortFor(st)} 端口，${evt.confirmFails} 次复核全败）`,
    `[巡检] 判定依据：${why}`,
    `[巡检] 处置（在 4A${ap} 上以 root 执行，定向踢站点，~5s 自愈重连；只影响这一台）：`,
  ];
  if (knownMac) {
    lines.push(`  ubus call hostapd.phy0-ap0 del_client '{"addr":"${knownMac}","deauth_reason":1,"ban_time":0}'`);
  } else {
    lines.push(`  MAC=$(ip neigh show ${ip} | awk '{print $5}' | head -1); echo "目标 MAC=$MAC"`);
    lines.push(`  iwinfo phy0-ap0 assoclist | grep -i "$MAC"   # 关联在=实锤「关联正常但不可达」；查不到 MAC 用机器屏幕 设置-网络 看`);
    lines.push(`  ubus call hostapd.phy0-ap0 del_client "{\\"addr\\":\\"$MAC\\",\\"deauth_reason\\":1,\\"ban_time\\":0}"`);
  }
  lines.push(`  ping -c 3 -W 2 ${ip}   # 踢后复测；本巡检下一轮（10min）也会自动复测并在日志记 recovered`);
  return lines.join('\n');
}

// 巡检状态（printerId → {failRounds, declaredAt, lastSuggestAt, stateFreshAtDeclare}）
const _state = new Map();

/**
 * 单轮巡检（deps 全可注入——单测不碰真网络/真时钟）。
 * @param deps {probe, fleet, now, sleep, emit, logEvent, dispatcher, threshold, confirmProbes}
 */
async function runSweepRound(deps = {}) {
  const probe = deps.probe || probeTcp;
  const now = deps.now || (() => Date.now());
  const sleep = deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const emit = deps.emit || console.warn;
  const logEvent = deps.logEvent || _logEvent;
  const fleet = deps.fleet || require('../printer/manager').getApiStates();
  // 巡检状态可注入（单测每用例独立状态，互不串扰；缺省用模块级共享态）
  const stateMap = deps.state || _state;
  // 引擎单例（在打判定旁证）：deps 注入优先（单测传 null 跳过），缺省惰性 require——
  // 拿不到也不阻塞（fleet status 是主判据）
  let dispatcher = null;
  if (deps.dispatcher !== undefined) dispatcher = deps.dispatcher;
  else { try { dispatcher = require('./dispatcher'); } catch { dispatcher = null; } }
  const THRESHOLD = Number(deps.threshold || process.env.FLEET_REACHABILITY_FAILS || 3);
  const CONFIRM = Number(deps.confirmProbes != null ? deps.confirmProbes : 2);
  const TIMEOUT = Number(process.env.FLEET_REACHABILITY_TIMEOUT_MS || 3000);
  const RESUGGEST_MS = Number(process.env.FLEET_REACHABILITY_RESUGGEST_MS || 60 * 60 * 1000);

  for (const st of fleet) {
    if (!st || !st.host) continue; // 无 host 的登记机（测试拓扑/未配置）不探测
    const pid = String(st.id);
    const prev = stateMap.get(pid) || { failRounds: 0, declaredAt: null, lastSuggestAt: 0, stateFreshAtDeclare: null };
    const ok = await probe(st.host, probePortFor(st), TIMEOUT);
    if (ok) {
      if (prev.declaredAt) {
        // 不可达→可达：踢后自愈/网络自然恢复——审计闭环记「是否恢复」
        const recoveredAfter = Math.round((now() - prev.declaredAt) / 60000);
        logEvent({ printer: st.name, id: pid, host: st.host, event: 'recovered', afterMin: recoveredAfter });
        emit(`[巡检] ✅ ${st.name}（${st.host}）已恢复可达（不可达判定后 ${recoveredAfter} 分钟）——踢站点/网络恢复闭环完成`);
      }
      stateMap.delete(pid);
      continue;
    }
    prev.failRounds = (prev.failRounds || 0) + 1;
    prev.stateFresh = !st.stateStale; // 报文是否仍在流（fresh=典型单播黑洞；stale=整机失联）
    if (prev.failRounds < THRESHOLD) {
      logEvent({ printer: st.name, id: pid, host: st.host, event: 'probe-fail', rounds: prev.failRounds, stateFresh: prev.stateFresh });
      stateMap.set(pid, prev);
      continue;
    }
    if (!prev.declaredAt) {
      // 阈值到点：当场补 CONFIRM 次复核探测（间隔 10s）——瞬时抖动不算「明确不可达」
      let confirmFails = 0;
      for (let i = 0; i < CONFIRM; i++) {
        await sleep(i === 0 ? 500 : 10000);
        if (!(await probe(st.host, probePortFor(st), TIMEOUT))) confirmFails++;
      }
      if (confirmFails < CONFIRM) {
        // 复核有成功——瞬时抖动/半通，重置计数继续观察（不误报）
        logEvent({ printer: st.name, id: pid, host: st.host, event: 'confirm-flaky', rounds: prev.failRounds, confirmFails });
        prev.failRounds = 0;
        stateMap.set(pid, prev);
        continue;
      }
      prev.declaredAt = now();
      prev.stateFreshAtDeclare = prev.stateFresh;
      stateMap.set(pid, prev);
      const evt = { rounds: prev.failRounds, confirmFails, stateFresh: prev.stateFreshAtDeclare };
      logEvent({ printer: st.name, id: pid, host: st.host, event: 'declared-unreachable', ...evt });
      // 在打的机只记录不给踢建议（踢站点断连接=打断打印，硬护栏）
      if (_isPrintingState(st, dispatcher)) {
        logEvent({ printer: st.name, id: pid, host: st.host, event: 'kick-skipped-printing', ...evt });
        emit(`[巡检] ⚠️ ${st.name}（${st.host}）连续 ${prev.failRounds} 轮探测失败且复核全败，但机器正在打印/工作态——不生成踢站点建议（踢了会断连接），打完后再处理`);
        continue;
      }
      prev.lastSuggestAt = now();
      stateMap.set(pid, prev);
      logEvent({ printer: st.name, id: pid, host: st.host, event: 'kick-suggested', ...evt });
      emit(kickSuggestion(st, evt));
      continue;
    }
    // 已判定不可达：持续失败期间按 RESUGGEST_MS 重发建议（运维可能不在控制台前）；
    // 成功路径在循环头恢复闭环。在打的机持续跳过建议。
    if (prev.declaredAt) {
      if (_isPrintingState(st, dispatcher)) {
        stateMap.set(pid, prev);
        continue;
      }
      if (now() - (prev.lastSuggestAt || 0) > RESUGGEST_MS) {
        prev.lastSuggestAt = now();
        stateMap.set(pid, prev);
        logEvent({ printer: st.name, id: pid, host: st.host, event: 'kick-resuggested', rounds: prev.failRounds, stateFresh: prev.stateFreshAtDeclare });
        emit(kickSuggestion(st, { rounds: prev.failRounds, confirmFails: CONFIRM, stateFresh: prev.stateFreshAtDeclare }));
      } else {
        stateMap.set(pid, prev);
      }
    }
  }
}

let _timer = null;
let _initialTimeout = null;

/**
 * 启动巡检（index.js 服务启动序列调用一次）。默认关闭——FLEET_REACHABILITY_SWEEP=1
 * 才起定时器；曼波决定何时开。已启动时幂等。
 */
function startFleetReachabilitySweep() {
  const enabled = /^(1|true|on)$/i.test(String(process.env.FLEET_REACHABILITY_SWEEP || '').trim());
  if (!enabled) {
    console.log('[巡检] 机队可达性巡检未启用（默认关闭；FLEET_REACHABILITY_SWEEP=1 开启——探测+踢站点建议，不自动踢）');
    return false;
  }
  if (_timer) return true;
  const interval = Math.max(60 * 1000, Number(process.env.FLEET_REACHABILITY_INTERVAL_MS || 10 * 60 * 1000));
  // 首轮延迟 90s：等 manager 建连与首报文稳定，避免服务启动窗口误报
  _initialTimeout = setTimeout(() => {
    runSweepRound().catch((err) => console.error('[巡检] 机队可达性首轮失败:', err.message));
  }, 90 * 1000);
  _timer = setInterval(() => {
    runSweepRound().catch((err) => console.error('[巡检] 机队可达性巡检失败:', err.message));
  }, interval);
  console.log(`[巡检] 机队可达性巡检已启动（每 ${Math.round(interval / 60000)} 分钟一轮；只探测+出建议，不自动踢——踢命令由运维在 4A 上执行）`);
  return true;
}

/** 停止巡检（单测收口/优雅停机用——清定时器，内部状态保留） */
function stopFleetReachabilitySweep() {
  if (_timer) { clearInterval(_timer); _timer = null; }
  if (_initialTimeout) { clearTimeout(_initialTimeout); _initialTimeout = null; }
}

module.exports = { startFleetReachabilitySweep, stopFleetReachabilitySweep, runSweepRound, probeTcp, probePortFor, kickSuggestion, _state };
