// 临时（服务器端）：R20261130-001/002/003 三单全貌
const path = require('path');
process.chdir('C:/qianli/opt/bambu-print-server');
const fs = require('fs');

(async () => {
  try {
    const d = JSON.parse(fs.readFileSync('C:/home/qianli/bambu-data/reservations.json', 'utf8'));
    for (const id of ['R20261130-001', 'R20261130-002', 'R20261130-003']) {
      const r = d.records.find((x) => x.id === id);
      if (!r) { console.log(id, '不存在'); continue; }
      console.log('=== ' + r.id + ' | ' + r.status + ' | 申请人:', r.applicant, '| 提交账号:', r.submittedBy, '| 机:', r.assignedPrinter || r.printer || '-', '|', String(r.fileName || '').slice(0, 26), '|', r.createdAt.slice(5, 19));
      for (const h of (r.history || []).slice(-8)) console.log('   HIST', String(h.at).slice(5, 19), '|', String(h.note || '').slice(0, 90));
    }
  } catch (e) { console.log('ERR', e.message); }
  setTimeout(() => process.exit(0), 800);
})();
