// 临时（服务器端）：X1C 灯控链路实机探针——两种命令形态的回执时间线对比
const path = require('path');
process.chdir('C:/qianli/opt/bambu-print-server');
const pm = require('./src/printer/manager');
const cs = require('./src/services/cameraSnapshots');

function meanLuma(p) {
  return require('jimp').read(p).then((img) => {
    let sum = 0, n = 0;
    img.scan(0, 0, img.bitmap.width, img.bitmap.height, function (x, y, idx) {
      sum += 0.299 * this.bitmap.data[idx] + 0.587 * this.bitmap.data[idx + 1] + 0.114 * this.bitmap.data[idx + 2];
      n++;
    });
    return n ? sum / n : null;
  });
}

async function sampleTimeline(st, ms) {
  const marks = [];
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const cur = pm.getApiStates().find((p) => p.name === 'X1C');
    marks.push({ t: Date.now() - t0, chamber: cur && cur.lights ? cur.lights.chamber : '?' });
    await new Promise((r) => setTimeout(r, 300));
  }
  return marks;
}

function compress(marks) {
  const out = [];
  for (const m of marks) {
    if (!out.length || out[out.length - 1].chamber !== m.chamber) out.push({ at: m.t + 'ms', chamber: m.chamber });
  }
  return out.map((o) => `${o.at}→${o.chamber}`).join(' ');
}

(async () => {
  try {
    pm.ensureAllConnections && pm.ensureAllConnections();
    // 轮询等 X1C 连接就绪（最长 30s）
    let st = null, client = null;
    for (let i = 0; i < 30; i++) {
      st = pm.getApiStates().find((p) => p.name === 'X1C');
      try { client = st && pm.getClient(st.id); } catch { client = null; }
      if (st && client && client.connected) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    if (!st || !client || !client.connected) { console.log('X1C 连接 30s 未就绪'); process.exit(0); }
    console.log('初始 lights:', JSON.stringify(st.lights));

    // 实验A：现款命令形态（带 led_on_time/loop_times）
    await client.lightControl(true, 'chamber_light');
    const a = await sampleTimeline(st, 3000);
    console.log('A(带定时参数) 回执时间线:', compress(a));
    await client.lightControl(false, 'chamber_light');
    await new Promise((r) => setTimeout(r, 1500));

    // 实验B：极简形态（纯 on，无定时参数）
    const seq = String(Date.now());
    client.client && client.client.sendCommand
      ? await client.client.sendCommand(JSON.stringify({ system: { sequence_id: seq, command: 'ledctrl', led_node: 'chamber_light', led_mode: 'on' } }), seq, true)
      : console.log('sendCommand 入口不可用（走 manager 转发）');
    const b = await sampleTimeline(st, 3000);
    console.log('B(极简纯on) 回执时间线:', compress(b));
    // B 开着的状态下抓帧（等 1.5s 同产线时序）
    await new Promise((r) => setTimeout(r, 1000));
    const snap = await cs.snapshot({ name: 'X1C', host: st.host, accessCode: st.accessCode, camera: st.camera, brand: st.brand }, 'ledprobeB-' + Date.now().toString(36), client);
    if (snap.ok) {
      const luma = await meanLuma(snap.path);
      console.log('B 状态下抓帧亮度:', luma && luma.toFixed(1), snap.path);
    } else { console.log('SNAP FAIL', snap.error); }
    // 收尾关灯
    await client.lightControl(false, 'chamber_light');
    const c = await sampleTimeline(st, 1500);
    console.log('关灯时间线:', compress(c));
  } catch (e) { console.log('ERR', e.message); }
  setTimeout(() => process.exit(0), 1500);
})();
