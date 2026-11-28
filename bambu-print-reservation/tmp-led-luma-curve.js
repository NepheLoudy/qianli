// 临时（服务器端）：决定性实验——灯 on 后 +1s/+3s/+6s 三连拍亮度曲线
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
    // 前置：先关灯拍一帧基线
    await client.lightControl(false, 'chamber_light');
    await new Promise((r) => setTimeout(r, 4000));
    const off1 = await cs.snapshot({ name: 'X1C', host: st.host, accessCode: st.accessCode, camera: st.camera, brand: st.brand }, 'lumacurve-off-' + Date.now().toString(36), client);
    if (off1.ok) console.log('关灯帧亮度:', (await meanLuma(off1.path)).toFixed(1), off1.path);

    // 开灯 → 三连拍
    await client.lightControl(true, 'chamber_light');
    for (const wait of [1000, 3000, 6000]) {
      await new Promise((r) => setTimeout(r, wait === 1000 ? 1000 : 2000));
      const s = await cs.snapshot({ name: 'X1C', host: st.host, accessCode: st.accessCode, camera: st.camera, brand: st.brand }, `lumacurve-on${wait}-` + Date.now().toString(36), client);
      if (s.ok) {
        const cur = pm.getApiStates().find((p) => p.name === 'X1C');
        console.log(`开灯+${wait}ms 帧亮度:`, (await meanLuma(s.path)).toFixed(1), '| 回执:', cur.lights ? cur.lights.chamber : '?', s.path);
      } else console.log(`开灯+${wait}ms SNAP FAIL`, s.error);
    }
    // 收尾关灯
    await client.lightControl(false, 'chamber_light');
  } catch (e) { console.log('ERR', e.message); }
  setTimeout(() => process.exit(0), 1500);
})();
