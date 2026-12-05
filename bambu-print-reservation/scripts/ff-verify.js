// 闪铸三命令真机核验脚本（v165 遗留 5 项）。
// 2026-12-05 空闲态实测 A5P(id=3)/C5P(id=5) 双机结论：机端对三命令全 ACK {code:0,Success}，
// 但空闲态**全部空转**（printSpeedAdjust/coolingFanSpeed/rightTargetTemp 均不变、喷嘴不加热）
// ——固件族共性，「受理≠动作」实锤（reflected 回读+HTTP 202 语义因此正确且必要）。
// 本地行为全对：钳位 200→150/10→50（clamped:true）、非法入参 400、五回读字段双机真实存在。
// 打印态生效性未核验——下次闪铸机 RUNNING/PAUSE 时复核：
//   node scripts/ff-verify.js <printerId>   （走生产 HTTP 端点，温和值+逐步复位，非空闲自动中止——
//   打印态核验需把开头的 IDLE 中止条件临时放宽为 PRINTING/PAUSE，且只跑 speed 100→120→100 幂等段）
require('dotenv').config();
const http = require('http');
const tok = process.env.API_TOKEN;
const ID = Number(process.argv[2] || 5);
function call(method, path, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request({ host: '192.168.31.57', port: 3001, path, method, headers: Object.assign({ 'X-API-Token': tok, 'Content-Type': 'application/json' }, data ? { 'Content-Length': Buffer.byteLength(data) } : {}), timeout: 30000 }, res => {
      let b = '';
      res.on('data', d => b += d);
      res.on('end', () => { let j = null; try { j = JSON.parse(b); } catch {} resolve({ code: res.statusCode, j, raw: b }); });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
    if (data) req.write(data);
    req.end();
  });
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
function show(tag, r) {
  const j = r.j || {};
  const o = { http: r.code, sent: j.sent, reflected: j.reflected, applied: j.applied, clamped: j.clamped, kind: j.kind, percent: j.percent, target: j.target, observed: j.observed, note: j.note, error: j.error, ack: j.ack ? JSON.stringify(j.ack).slice(0, 120) : undefined };
  for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k];
  console.log(tag.padEnd(34), JSON.stringify(o));
  return j;
}
(async () => {
  const before = (await call('GET', `/api/printers/${ID}/debug`)).j;
  if (!before || before.gcodeState !== 'IDLE' || before.activeTask) { console.error('ABORT: printer not idle', before && before.gcodeState, before && before.activeTask); process.exit(2); }
  console.log(`== 核验机 id=${ID} ${before.name} ${before.model} state=${before.gcodeState} 起始: speed=${before.rawState.printSpeedAdjust} fan=${before.rawState.coolingFanSpeed} tN=${before.rawState.rightTargetTemp} tB=${before.rawState.platTargetTemp} ==`);
  // ① 协议接受度 + ② 钳位边界
  show('① speed 100（额定）', await call('POST', `/api/printers/${ID}/ff/speed`, { mag: 100 })); await sleep(1500);
  show('② speed 200（钳 150）', await call('POST', `/api/printers/${ID}/ff/speed`, { mag: 200 })); await sleep(1500);
  show('② speed 10（钳 50）', await call('POST', `/api/printers/${ID}/ff/speed`, { mag: 10 })); await sleep(1500);
  show('② 复位 speed 100', await call('POST', `/api/printers/${ID}/ff/speed`, { mag: 100 })); await sleep(1500);
  // 风扇
  show('③ fan cooling 30', await call('POST', `/api/printers/${ID}/ff/fan`, { percent: 30, kind: 'cooling' })); await sleep(1500);
  show('③ fan both 60', await call('POST', `/api/printers/${ID}/ff/fan`, { percent: 60, kind: 'both' })); await sleep(1500);
  show('③ 复位 fan 0', await call('POST', `/api/printers/${ID}/ff/fan`, { percent: 0 })); await sleep(1500);
  // ④ 温度回读 ±2 + ⑤ 关闭路径
  show('④ temp nozzle50 bed40', await call('POST', `/api/printers/${ID}/ff/temp`, { nozzle: 50, bed: 40 })); await sleep(2000);
  const mid = (await call('GET', `/api/printers/${ID}/debug`)).j.rawState;
  console.log('   中间态实际温度:', JSON.stringify({ nozzleActual: mid.nozzleTemps, bedActual: mid.platTemp, tN: mid.rightTargetTemp, tB: mid.platTargetTemp }));
  show('⑤ temp 0/0（关闭）', await call('POST', `/api/printers/${ID}/ff/temp`, { nozzle: 0, bed: 0 })); await sleep(1500);
  // 非法入参
  show('✗ speed abc（应 400）', await call('POST', `/api/printers/${ID}/ff/speed`, { mag: 'abc' }));
  show('✗ fan 150（应 400）', await call('POST', `/api/printers/${ID}/ff/fan`, { percent: 150 }));
  const after = (await call('GET', `/api/printers/${ID}/debug`)).j;
  console.log(`== 终态: state=${after.gcodeState} speed=${after.rawState.printSpeedAdjust} fan=${after.rawState.coolingFanSpeed}/${after.rawState.chamberFanSpeed} tN=${after.rawState.rightTargetTemp} tB=${after.rawState.platTargetTemp} 实际喷嘴=${JSON.stringify(after.rawState.nozzleTemps)} 热床=${after.rawState.platTemp} ==`);
  process.exit(0);
})().catch(e => { console.error('ERR:', e.message); process.exit(1); });
