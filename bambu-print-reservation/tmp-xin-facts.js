// 临时（服务器端）：辛弘毅 X1C 二连打取证——单据链/机器态/闸
const path = require('path');
process.chdir('C:/qianli/opt/bambu-print-server');
const fs = require('fs');

(async () => {
  try {
    const d = JSON.parse(fs.readFileSync('C:/home/qianli/bambu-data/reservations.json', 'utf8'));
    const mine = d.records.filter((r) => (r.applicant || '').includes('辛弘毅') || r.submittedBy === 'imxiaoxin');
    console.log('辛弘毅记录数:', mine.length, '（列最近 5）');
    for (const r of mine.slice(-5)) {
      console.log('=== ' + r.id + ' | ' + r.status + ' | 机:', r.assignedPrinter || r.printer || '-', ' | ', String(r.fileName || '').slice(0, 26), ' | ', r.createdAt);
      for (const h of (r.history || []).slice(-6)) console.log('   HIST', h.at.slice(5, 19), '|', String(h.note || h.from + '→' + h.to).slice(0, 78));
    }
    const st = JSON.parse(fs.readFileSync('C:/home/qianli/bambu-data/dispatch-state.json', 'utf8'));
    console.log('savedAt:', st.savedAt, '| receiptHold:', JSON.stringify(st.receiptHold || []), '| queue:', JSON.stringify((st.queue || []).map((q) => q.recordId)));
    for (const q of (st.queue || [])) console.log('  QUEUE', q.recordId, '|', String(q.fileName || '').slice(0, 22), '| 指定:', q.assignedPrinter || '-');
  } catch (e) { console.log('ERR', e.message); }
  setTimeout(() => process.exit(0), 800);
})();
