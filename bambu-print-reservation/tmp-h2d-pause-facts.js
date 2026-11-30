// 临时（服务器端）：H2D 暂停实况取证——HMS/print_error/料量
const path = require('path');
process.chdir('C:/qianli/opt/bambu-print-server');
const pm = require('./src/printer/manager');

(async () => {
  try {
    pm.ensureAllConnections && pm.ensureAllConnections();
    let st = null;
    for (let i = 0; i < 20; i++) {
      st = pm.getApiStates().find((p) => p.name === 'H2D');
      const c = st && (() => { try { return pm.getClient(st.id); } catch { return null; } })();
      if (st && c && c.connected && st.gcodeState) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    if (!st) { console.log('H2D 未连接'); process.exit(0); }
    console.log('gcodeState:', st.gcodeState, '| progress:', st.progress, '| currentFile:', String(st.currentFile || '').slice(0, 36));
    console.log('hms:', JSON.stringify(st.hms || []));
    console.log('failReason:', st.failReason, '| printError:', st.printError || null);
    // AMS 料量
    const client = (() => { try { return pm.getClient(st.id); } catch { return null; } })();
    const dev = (client && client.lastDevice) || {};
    const ams = dev.ams || (st.raw && st.raw.print && st.raw.print.ams && st.raw.print.ams.ams) || [];
    if (Array.isArray(ams)) {
      for (const a of ams) {
        for (const t of (a.tray || [])) {
          if (!t || !t.id) continue;
          console.log(`AMS${a.id} 槽${t.id}: ${t.type || '?'} ${t.color || ''} remain=${t.remain}`);
        }
        if (a.vt_tray && a.vt_tray.id) console.log(`AMS${a.id} 外挂: ${a.vt_tray.type || '?'} remain=${a.vt_tray.remain}`);
      }
    } else console.log('ams 报文形态:', typeof ams);
  } catch (e) { console.log('ERR', e.message); }
  setTimeout(() => process.exit(0), 1500);
})();
