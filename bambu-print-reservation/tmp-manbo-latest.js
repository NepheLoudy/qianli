// 临时（服务器端）：曼波最新单取证 + A5P 分发动态
const path = require('path');
process.chdir('C:/qianli/opt/bambu-print-server');
const fs = require('fs');

(async () => {
  try {
    const d = JSON.parse(fs.readFileSync('C:/home/qianli/bambu-data/reservations.json', 'utf8'));
    const recent = d.records.slice(-6);
    for (const r of recent) {
      console.log('=== ' + r.id + ' | ' + r.status + ' | ' + r.applicant + ' | 机:', r.assignedPrinter || r.printer || '-', ' | ', String(r.fileName || '').slice(0, 24), ' | ', r.createdAt.slice(5, 19));
      for (const h of (r.history || []).slice(-5)) console.log('   HIST', String(h.at).slice(5, 19), '|', String(h.note || '').slice(0, 85));
    }
    const st = JSON.parse(fs.readFileSync('C:/home/qianli/bambu-data/dispatch-state.json', 'utf8'));
    console.log('savedAt:', st.savedAt, '| receiptHold:', JSON.stringify(st.receiptHold || []), '| queue:', JSON.stringify((st.queue || []).map((q) => q.recordId)));
  } catch (e) { console.log('ERR', e.message); }
  setTimeout(() => process.exit(0), 800);
})();
