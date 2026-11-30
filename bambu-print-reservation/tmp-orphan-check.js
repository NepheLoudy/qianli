// 临时（服务器端）：孤儿文件关联 + 进程稳定性
const path = require('path');
process.chdir('C:/qianli/opt/bambu-print-server');
const fs = require('fs');

(async () => {
  try {
    const d = JSON.parse(fs.readFileSync('C:/home/qianli/bambu-data/reservations.json', 'utf8'));
    const byPath = new Map();
    for (const r of d.records) {
      if (r.filePath) byPath.set(r.filePath, r.id);
      if (Array.isArray(r.sourceFile)) for (const sf of r.sourceFile) if (sf.storedPath) byPath.set(sf.storedPath, r.id + '(src)');
    }
    const files = fs.readdirSync('C:/home/qianli/bambu-data/uploads');
    const orphans = [];
    for (const f of files) {
      const full = 'C:/home/qianli/bambu-data/uploads/' + f;
      const mt = fs.statSync(full).mtime;
      if (!byPath.has(full) && Date.now() - mt.getTime() < 36 * 3600 * 1000) {
        orphans.push({ f, k: Math.round(fs.statSync(full).size / 1024) + 'KB', at: mt.toISOString().slice(5, 16).replace('T', ' ') });
      }
    }
    orphans.sort((a, b) => a.at.localeCompare(b.at));
    console.log('36h 内孤儿文件:');
    for (const o of orphans) console.log('  ', o.at, o.f, o.k);
  } catch (e) { console.log('ERR', e.message); }
  setTimeout(() => process.exit(0), 800);
})();
