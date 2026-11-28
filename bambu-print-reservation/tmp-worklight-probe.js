// 临时（服务器端）：work_light（喷头灯）才是画面主光源？——开关回执+帧亮度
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

async function snapNow(st, client, tag) {
  const s = await cs.snapshot({ name: 'X1C', host: st.host, accessCode: st.accessCode, camera: st.camera, brand: st.brand }, `${tag}-` + Date.now().toString(36), client);
  if (!s.ok) return { luma: null, path: null, err: s.error };
  return { luma: await meanLuma(s.path), path: s.path };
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
    const cur0 = pm.getApiStates().find((p) => p.name === 'X1C');
    console.log('前置 lights:', JSON.stringify(cur0.lights));

    // 只开 work_light
    await client.lightControl(true, 'work_light');
    await new Promise((r) => setTimeout(r, 3000));
    let cur = pm.getApiStates().find((p) => p.name === 'X1C');
    const w1 = await snapNow(st, client, 'worklight-on');
    console.log('work_light on | lights:', JSON.stringify(cur.lights), '| 帧亮度:', w1.luma && w1.luma.toFixed(1), w1.path || w1.err);

    // 双灯全开
    await client.lightControl(true, 'chamber_light');
    await new Promise((r) => setTimeout(r, 3000));
    cur = pm.getApiStates().find((p) => p.name === 'X1C');
    const w2 = await snapNow(st, client, 'both-on');
    console.log('双灯 on | lights:', JSON.stringify(cur.lights), '| 帧亮度:', w2.luma && w2.luma.toFixed(1), w2.path || w2.err);

    // 收尾全关
    await client.lightControl(false, 'work_light');
    await client.lightControl(false, 'chamber_light');
    await new Promise((r) => setTimeout(r, 2000));
    cur = pm.getApiStates().find((p) => p.name === 'X1C');
    console.log('收尾 lights:', JSON.stringify(cur.lights));
  } catch (e) { console.log('ERR', e.message); }
  setTimeout(() => process.exit(0), 1500);
})();
