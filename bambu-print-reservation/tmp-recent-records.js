// 临时（服务器端）：今日单据全景（找高阳洋的真实单）
const path = require('path');
process.chdir('C:/qianli/opt/bambu-print-server');
const fs = require('fs');

(async () => {
  try {
    const d = JSON.parse(fs.readFileSync('C:/home/qianli/bambu-data/reservations.json', 'utf8'));
    const recent = d.records.filter((r) => /R20261129-0(0[7-9]|1[0-9])|R20261130/.test(r.id || ''));
    console.log('近期单数:', recent.length);
    for (const r of recent) {
      console.log(r.id, '|', r.status, '|', r.applicant, '| 机:', r.assignedPrinter || r.printer || '-', '|', (r.fileName || '').slice(0, 20));
    }
  } catch (e) { console.log('ERR', e.message); }
  setTimeout(() => process.exit(0), 800);
})();
