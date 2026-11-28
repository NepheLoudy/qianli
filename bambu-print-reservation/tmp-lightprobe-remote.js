// 临时（服务器端运行）：X1C 带灯复检——开灯 2.5s 后抓拍，验证灯是否真亮
const path = require('path');
process.chdir('C:/qianli/opt/bambu-print-server');
const pm = require('./src/printer/manager');
const cs = require('./src/services/cameraSnapshots');
(async () => {
  try {
    pm.ensureAllConnections && pm.ensureAllConnections();
    await new Promise((r) => setTimeout(r, 4000));
    const st = pm.getApiStates().find((p) => p.name === 'X1C');
    if (!st) { console.log('NO-STATE'); process.exit(0); }
    await pm.lightControlOnPrinter(st.id, true, 'chamber_light');
    await new Promise((r) => setTimeout(r, 2500));
    const r = await cs.snapshot({ name: 'X1C', host: st.host, accessCode: st.accessCode, camera: st.camera, brand: st.brand }, 'lightprobe-' + Date.now().toString(36), pm.getClient(st.id));
    console.log(r.ok ? 'SNAP OK ' + r.path : 'SNAP FAIL ' + r.error);
    await pm.lightControlOnPrinter(st.id, false, 'chamber_light');
  } catch (e) { console.log('ERR', e.message); }
  setTimeout(() => process.exit(0), 1500);
})();
