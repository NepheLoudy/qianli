// 临时（服务器端）：六机当前实况（gcodeState/currentFile/progress）
const path = require('path');
process.chdir('C:/qianli/opt/bambu-print-server');
const pm = require('./src/printer/manager');

(async () => {
  try {
    pm.ensureAllConnections && pm.ensureAllConnections();
    await new Promise((r) => setTimeout(r, 9000));
    for (const st of pm.getApiStates()) {
      console.log(st.name, '|', st.gcodeState, '|', String(st.currentFile || '').slice(0, 32), '|', st.progress + '%', '| lights:', JSON.stringify(st.lights || {}));
    }
  } catch (e) { console.log('ERR', e.message); }
  setTimeout(() => process.exit(0), 1500);
})();
