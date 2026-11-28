// 临时（服务器端）：产线同款时序拍新帧（不落基准）→ 用新基准复判真实验证
const path = require('path');
process.chdir('C:/qianli/opt/bambu-print-server');
const pm = require('./src/printer/manager');
const cs = require('./src/services/cameraSnapshots');
const vs = require('./src/services/visualEvidence');

(async () => {
  try {
    pm.ensureAllConnections && pm.ensureAllConnections();
    await new Promise((r) => setTimeout(r, 5000));
    const st = pm.getApiStates().find((p) => p.name === 'H2D');
    if (!st) { console.log('NO-STATE'); process.exit(0); }
    await pm.lightControlOnPrinter(st.id, true, 'chamber_light');
    await new Promise((r) => setTimeout(r, 1500));
    const snap = await cs.snapshot({ name: 'H2D', host: st.host, accessCode: st.accessCode, camera: st.camera, brand: st.brand }, 'freshprobe-' + Date.now().toString(36), pm.getClient(st.id));
    await pm.lightControlOnPrinter(st.id, false, 'chamber_light');
    if (!snap.ok) { console.log('SNAP FAIL ' + snap.error); process.exit(0); }
    console.log('SNAP OK', snap.path);
    const v = await vs.analyzeBedPlate('H2D', snap.path);
    console.log('VERDICT', JSON.stringify({ empty: v.empty, cautious: v.cautious, note: v.note, dEdge: v.features && v.features.dEdge, dBright: v.features && v.features.dBright, dDark: v.features && v.features.dDark }));
  } catch (e) { console.log('ERR', e.message); }
  setTimeout(() => process.exit(0), 1500);
})();
