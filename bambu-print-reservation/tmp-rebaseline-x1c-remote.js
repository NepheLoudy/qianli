// 临时（服务器端）：X1C 空板基准重采（v155c 产线协议：chamber 灯+1.5s settle）——
// 板面已由增强帧人眼验证为空（板夹白斑除外）。采后立即新基准复判。
const path = require('path');
process.chdir('C:/qianli/opt/bambu-print-server');
const fs = require('fs');
const pm = require('./src/printer/manager');
const cs = require('./src/services/cameraSnapshots');
const vs = require('./src/services/visualEvidence');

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
    const oldBase = vs.baselinePath('X1C');
    if (fs.existsSync(oldBase)) fs.copyFileSync(oldBase, oldBase.replace('.jpg', '.pre-v155d-20261129.jpg'));
    await pm.lightControlOnPrinter(st.id, true, 'chamber_light');
    await new Promise((r) => setTimeout(r, 1500));
    const snap = await cs.snapshot({ name: 'X1C', host: st.host, accessCode: st.accessCode, camera: st.camera, brand: st.brand }, 'rebaseline-' + Date.now().toString(36), client);
    await pm.lightControlOnPrinter(st.id, false, 'chamber_light');
    if (!snap.ok) { console.log('SNAP FAIL ' + snap.error); process.exit(0); }
    const luma = await meanLuma(snap.path);
    console.log('新基准亮度:', luma && luma.toFixed(1), snap.path);
    vs.saveBaseline('X1C', fs.readFileSync(snap.path));
    console.log('基准已重采（旧基准备份 .pre-v155d-20261129）');
    const v = await vs.analyzeBedPlate('X1C', snap.path);
    console.log('新基准复判:', JSON.stringify({ empty: v.empty, cautious: v.cautious, note: v.note }));
  } catch (e) { console.log('ERR', e.message); }
  setTimeout(() => process.exit(0), 1500);
})();
