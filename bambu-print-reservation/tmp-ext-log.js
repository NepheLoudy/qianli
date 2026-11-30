// 临时（服务器端）：直打记录尾部 + 六机当前实况
const path = require('path');
process.chdir('C:/qianli/opt/bambu-print-server');
const fs = require('fs');

(async () => {
  try {
    const ej = 'C:/home/qianli/bambu-data/snapshots/_external-jobs/external-jobs.jsonl';
    if (fs.existsSync(ej)) {
      const lines = fs.readFileSync(ej, 'utf8').trim().split('\n').slice(-14);
      console.log('=== 直打记录尾14条 ===');
      for (const l of lines) {
        try { const j = JSON.parse(l); console.log(j.ts.slice(5, 16).replace('T', ' '), j.printer, '|', j.event, '|', String(j.file || '').slice(0, 36)); } catch { }
      }
    } else console.log('无直打记录文件');
  } catch (e) { console.log('EJ-ERR', e.message); }
  setTimeout(() => process.exit(0), 300);
})();
