// 临时（服务器端）：X1C 打印态 MQTT 灯控验证——开灯保持 8 分钟，曼波现场裁决
// 前情：打印中手动开关灯正常；此前 MQTT 实验全在打印中做且物理不亮（曼波目击）。
// 若本次 MQTT 也不亮 → 打印态固件忽略 MQTT 灯控实锤（非打印态待空闲复测）。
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
    console.log('当前打印态:', st.gcodeState || '?', '| lights:', JSON.stringify(st.lights));
    await client.lightControl(true, 'chamber_light');
    console.log('CHAMBER-ON SENT', new Date().toISOString());
    await new Promise((r) => setTimeout(r, 3000));
    const snap = await cs.snapshot({ name: 'X1C', host: st.host, accessCode: st.accessCode, camera: st.camera, brand: st.brand }, 'eyecheck2-' + Date.now().toString(36), client);
    if (snap.ok) console.log('FRAME-LUMA', (await meanLuma(snap.path)).toFixed(1), snap.path);
    console.log('>>> 灯已开保持 8 分钟——请看 X1C 灯条亮不亮 <<<');
    for (let i = 0; i < 8; i++) {
      await new Promise((r) => setTimeout(r, 60000));
      const c = pm.getApiStates().find((p) => p.name === 'X1C');
      console.log(`HEARTBEAT ${i + 1}min lights:`, JSON.stringify(c.lights));
    }
    await client.lightControl(false, 'chamber_light');
    console.log('CHAMBER-OFF DONE', new Date().toISOString());
  } catch (e) { console.log('ERR', e.message); }
  setTimeout(() => process.exit(0), 1500);
})();
