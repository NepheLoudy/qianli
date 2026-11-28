// 临时（服务器端）：X1C 灯保持开启 12 分钟（供曼波现场人眼对账）+ 全程报文监听
// 记录：命令前后 lights_report 原始值变化 + 抓帧亮度，灯亮不亮由曼波人眼裁决
const path = require('path');
process.chdir('C:/qianli/opt/bambu-print-server');
const pm = require('./src/printer/manager');
const cs = require('./src/services/cameraSnapshots');
const fs = require('fs');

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
    console.log('TS-MARK', new Date().toISOString());

    // 发 on 并保持
    await client.lightControl(true, 'chamber_light');
    console.log('CHAMBER-ON SENT', new Date().toISOString());
    await new Promise((r) => setTimeout(r, 3000));
    const snap = await cs.snapshot({ name: 'X1C', host: st.host, accessCode: st.accessCode, camera: st.camera, brand: st.brand }, 'eyecheck-' + Date.now().toString(36), client);
    if (snap.ok) console.log('FRAME-LUMA', (await meanLuma(snap.path)).toFixed(1), snap.path);
    const cur = pm.getApiStates().find((p) => p.name === 'X1C');
    console.log('REPORT-NOW', JSON.stringify(cur.lights), new Date().toISOString());
    console.log('>>> 灯已开并保持 12 分钟——请现场看 X1C 灯条亮不亮 <<<');

    // 保持 12 分钟（720s），期间每 60s 记录回执
    for (let i = 0; i < 12; i++) {
      await new Promise((r) => setTimeout(r, 60000));
      const c = pm.getApiStates().find((p) => p.name === 'X1C');
      console.log(`HEARTBEAT ${i + 1}min lights:`, JSON.stringify(c.lights));
    }
    // 收尾关灯
    await client.lightControl(false, 'chamber_light');
    console.log('CHAMBER-OFF DONE', new Date().toISOString());
  } catch (e) { console.log('ERR', e.message); }
  setTimeout(() => process.exit(0), 1500);
})();
