// 临时（服务器端运行）：H2D 空板基准重采——旧基准被污染（里面有个白件！）
// 流程：带灯拍当前（已实证空板）→ 亮度验证 → saveBaseline → 新基准下复判 verdict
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
    await new Promise((r) => setTimeout(r, 5000));
    const st = pm.getApiStates().find((p) => p.name === 'H2D');
    if (!st) { console.log('NO-STATE'); process.exit(0); }
    // 备份旧基准（留证据）
    const oldBase = vs.baselinePath('H2D');
    if (fs.existsSync(oldBase)) fs.copyFileSync(oldBase, oldBase.replace('.jpg', '.corrupted-20261129.jpg'));
    // 带灯拍
    await pm.lightControlOnPrinter(st.id, true, 'chamber_light');
    await new Promise((r) => setTimeout(r, 2000));
    const snap = await cs.snapshot({ name: 'H2D', host: st.host, accessCode: st.accessCode, camera: st.camera, brand: st.brand }, 'rebaseline-' + Date.now().toString(36), pm.getClient(st.id));
    await pm.lightControlOnPrinter(st.id, false, 'chamber_light');
    if (!snap.ok) { console.log('SNAP FAIL ' + snap.error); process.exit(0); }
    const luma = await meanLuma(snap.path);
    console.log('新帧亮度:', luma && luma.toFixed(1));
    if (luma == null || luma < 75) { console.log('暗帧，拒绝落基准'); process.exit(0); }
    vs.saveBaseline('H2D', fs.readFileSync(snap.path));
    console.log('基准已重采:', oldBase, '（旧基准已备份 .corrupted-20261129）');
    // 新基准下复判同一帧
    const v = await vs.analyzeBedPlate('H2D', snap.path);
    console.log('复判:', JSON.stringify({ empty: v.empty, cautious: v.cautious, note: v.note, dEdge: v.features && v.features.dEdge, dBright: v.features && v.features.dBright, dDark: v.features && v.features.dDark }));
  } catch (e) { console.log('ERR', e.message); }
  setTimeout(() => process.exit(0), 1500);
})();
