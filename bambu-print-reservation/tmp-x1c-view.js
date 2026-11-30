// 临时（服务器端）：X1C 视角全景——近 24h 全部单据（重点 X1C 机）+ X1C 机器实况
const path = require('path');
process.chdir('C:/qianli/opt/bambu-print-server');
const fs = require('fs');

(async () => {
  try {
    const d = JSON.parse(fs.readFileSync('C:/home/qianli/bambu-data/reservations.json', 'utf8'));
    const cutoff = Date.now() - 24 * 3600 * 1000;
    const recent = d.records.filter((r) => new Date(r.createdAt).getTime() > cutoff);
    console.log('近 24h 单数:', recent.length);
    for (const r of recent) {
      console.log(r.id, '|', r.status, '|', r.applicant, '| 机:', r.assignedPrinter || r.printer || '-', '|', String(r.fileName || '').slice(0, 24), '|', r.createdAt.slice(5, 19));
    }
    console.log('=== X1C 机器态 ===');
    const pm = require('./src/printer/manager');
    pm.ensureAllConnections && pm.ensureAllConnections();
    for (let i = 0; i < 20; i++) {
      const st = pm.getApiStates().find((p) => p.name === 'X1C');
      const c = st && (() => { try { return pm.getClient(st.id); } catch { return null; } })();
      if (st && c && c.connected && st.gcodeState) {
        console.log('X1C:', st.gcodeState, '|', String(st.currentFile || '').slice(0, 40), '|', st.progress + '%');
        break;
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
  } catch (e) { console.log('ERR', e.message); }
  setTimeout(() => process.exit(0), 1500);
})();
