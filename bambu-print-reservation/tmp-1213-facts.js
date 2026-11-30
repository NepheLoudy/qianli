// 临时（服务器端）：012/013 完整轨迹对照——找「被打回」的反馈源
const path = require('path');
process.chdir('C:/qianli/opt/bambu-print-server');
const fs = require('fs');

(async () => {
  try {
    const d = JSON.parse(fs.readFileSync('C:/home/qianli/bambu-data/reservations.json', 'utf8'));
    for (const id of ['R20261129-012', 'R20261129-013']) {
      const r = d.records.find((x) => x.id === id);
      if (!r) continue;
      console.log('=== ' + r.id + ' | ' + r.status + ' | 提交:', r.createdAt.slice(11, 19), '| filePath:', String(r.filePath || '').slice(-30));
      for (const h of (r.history || [])) console.log('   HIST', String(h.at).slice(5, 19), '|', String(h.note || '').slice(0, 95));
      if (r.receipt) console.log('   RECEIPT', JSON.stringify(r.receipt));
    }
  } catch (e) { console.log('ERR', e.message); }
  setTimeout(() => process.exit(0), 800);
})();
