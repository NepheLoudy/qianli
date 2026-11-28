// 临时（服务器端）：确认 X1C 灯 on 窗口时长——采样 8s 找自动灭灯时刻
const path = require('path');
process.chdir('C:/qianli/opt/bambu-print-server');
const pm = require('./src/printer/manager');

function compress(marks) {
  const out = [];
  for (const m of marks) {
    if (!out.length || out[out.length - 1].chamber !== m.chamber) out.push(`${m.t}ms→${m.chamber}`);
  }
  return out.join(' ');
}

(async () => {
  try {
    pm.ensureAllConnections && pm.ensureAllConnections();
    let st = null, client = null;
    for (let i = 0; i < 30; i++) {
      st = pm.getApiStates().find((p) => p.name === 'X1C');
      try { client = st && pm.getClient(st.id); } catch { client = null; }
      if (st && client && client.connected) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    if (!st || !client || !client.connected) { console.log('X1C 连接未就绪'); process.exit(0); }
    await client.lightControl(true, 'chamber_light');
    const t0 = Date.now();
    const marks = [];
    while (Date.now() - t0 < 9000) {
      const cur = pm.getApiStates().find((p) => p.name === 'X1C');
      marks.push({ t: Date.now() - t0, chamber: cur && cur.lights ? cur.lights.chamber : '?' });
      await new Promise((r) => setTimeout(r, 250));
    }
    console.log('9s 回执时间线:', compress(marks));
    await client.lightControl(false, 'chamber_light');
  } catch (e) { console.log('ERR', e.message); }
  setTimeout(() => process.exit(0), 1500);
})();
