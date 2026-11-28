// 临时（服务器端）：设备身份对账——config serial/host/model vs 机器自报身份
const path = require('path');
process.chdir('C:/qianli/opt/bambu-print-server');
const pm = require('./src/printer/manager');

(async () => {
  try {
    pm.ensureAllConnections && pm.ensureAllConnections();
    await new Promise((r) => setTimeout(r, 8000));
    for (const st of pm.getApiStates()) {
      const client = (() => { try { return pm.getClient(st.id); } catch { return null; } })();
      const cfg = client && client.config ? client.config : {};
      const raw = client && client.lastDevice ? client.lastDevice : null;
      const devInfo = (raw && (raw.info || raw)) || {};
      console.log(
        JSON.stringify({
          name: st.name,
          cfgSerial: cfg.serial || null,
          cfgHost: cfg.host || null,
          cfgModel: cfg.model || null,
          cfgCamera: cfg.camera || null,
          devSeries: (raw && (raw.series || raw.device?.series)) || null,
          devName: (devInfo.name) || null,
          lights: st.lights || null,
        })
      );
    }
  } catch (e) { console.log('ERR', e.message); }
  setTimeout(() => process.exit(0), 1500);
})();
