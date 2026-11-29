// 临时（服务器端）：003 取件提醒实案取证——单据态/机器态/提醒链路日志/最新帧
const path = require('path');
process.chdir('C:/qianli/opt/bambu-print-server');
const pm = require('./src/printer/manager');

(async () => {
  try {
    // 1) 单据态
    const d = JSON.parse(require('fs').readFileSync('C:/home/qianli/bambu-data/reservations.json', 'utf8'));
    const r = d.records.find((x) => x.id === 'R20261129-003');
    if (r) {
      console.log('REC', r.id, '|', r.status, '| printer:', r.printer || '-', '| history 尾3:');
      for (const h of (r.history || []).slice(-3)) console.log('  HIST', h.at, h.from, '→', h.to, '|', (h.note || '').slice(0, 60));
      if (r.receipt) console.log('RECEIPT', JSON.stringify(r.receipt));
    }
    // 2) H2D 机器态
    pm.ensureAllConnections && pm.ensureAllConnections();
    for (let i = 0; i < 20; i++) {
      const st = pm.getApiStates().find((p) => p.name === 'H2D');
      const c = st && (() => { try { return pm.getClient(st.id); } catch { return null; } })();
      if (st && c && c.connected) {
        console.log('H2D gcodeState:', st.gcodeState, '| currentFile:', (st.currentFile || '').slice(0, 30), '| progress:', st.progress, '| lights:', JSON.stringify(st.lights));
        break;
      }
      await new Promise((res) => setTimeout(res, 1000));
    }
    // 3) 提醒链路日志
    const { execFile } = require('child_process');
    // （日志用 exec 出去打）
  } catch (e) { console.log('ERR', e.message); }
  setTimeout(() => process.exit(0), 1500);
})();
