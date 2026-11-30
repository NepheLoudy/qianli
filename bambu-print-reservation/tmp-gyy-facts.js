// 临时（服务器端）：高阳洋单据取证
const path = require('path');
process.chdir('C:/qianli/opt/bambu-print-server');
const fs = require('fs');

(async () => {
  try {
    const d = JSON.parse(fs.readFileSync('C:/home/qianli/bambu-data/reservations.json', 'utf8'));
    const mine = d.records.filter((r) => (r.applicant || '').includes('高阳洋'));
    console.log('高阳洋单据数:', mine.length);
    for (const r of mine.slice(-5)) {
      console.log('=== ' + r.id + ' | ' + r.status + ' | 机:', r.assignedPrinter || r.printer || '-', ' | ', (r.fileName || '').slice(0, 24), '| 提交:', r.createdAt);
      for (const h of (r.history || []).slice(-4)) console.log('   HIST', h.at, '|', (h.note || h.from + '→' + h.to || '').slice(0, 70));
    }
    // 当前全局闸与队列
    const st = JSON.parse(fs.readFileSync('C:/home/qianli/bambu-data/dispatch-state.json', 'utf8'));
    console.log('savedAt:', st.savedAt, '| receiptHold:', JSON.stringify(st.receiptHold || []), '| queue长度:', (st.queue || []).length);
    for (const q of (st.queue || []).slice(0, 6)) console.log('  QUEUE', q.recordId || q.applicationNo, '|', (q.fileName || '').slice(0, 20), '| 指定:', q.assignedPrinter || '-');
  } catch (e) { console.log('ERR', e.message); }
  setTimeout(() => process.exit(0), 800);
})();
