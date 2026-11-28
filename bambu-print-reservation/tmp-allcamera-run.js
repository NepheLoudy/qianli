// 临时：全机拍照体检运行器（跑+拉回全部抓帧）
require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.sftp((err, sftp) => {
    if (err) { console.error(err.message); process.exit(1); }
    sftp.fastPut('D:/dev/qianli/bambu-print-reservation/tmp-allcamera-check.js', 'C:/qianli/opt/bambu-print-server/tmp-allcamera.js', (e1) => {
      if (e1) { console.error('put', e1.message); process.exit(1); }
      conn.exec('cd /c/qianli/opt/bambu-print-server && node ./tmp-allcamera.js 2>&1 | grep -E "^在册|^\\{"', (e2, stream) => {
        if (e2) { console.error('exec', e2.message); process.exit(1); }
        let out = '';
        stream.on('data', (d) => { out += d.toString(); });
        stream.on('close', () => {
          console.log(out.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').trim());
          const rows = out.split('\n').map((s) => s.trim()).filter((s) => s.startsWith('{')).map((s) => { try { return JSON.parse(s); } catch { return null; } }).filter(Boolean);
          const jobs = rows.filter((r) => r.snapFile).map((r) => [r.snapFile.replace(/\\/g, '/'), `D:/dev/qianli/bambu-print-reservation/tmp-audit-${r.name}.jpg`]);
          const baseJobs = rows.filter((r) => r.baseLuma != null).map((r) => [`C:/home/qianli/bambu-data/snapshots/${r.name}/standard-empty.jpg`, `D:/dev/qianli/bambu-print-reservation/tmp-audit-${r.name}-base.jpg`]);
          let pending = jobs.length + baseJobs.length;
          if (!pending) { conn.end(); process.exit(0); }
          for (const [r, l] of [...jobs, ...baseJobs]) {
            sftp.fastGet(r, l, (e3) => { if (e3) console.log('拉取失败', l, e3.message); if (--pending === 0) { console.log('全部拉回'); conn.end(); process.exit(0); } });
          }
        });
      });
    });
  });
}).connect({
  host: process.env.DEPLOY_HOST, port: Number(process.env.DEPLOY_PORT || 22),
  username: process.env.DEPLOY_USER, password: process.env.DEPLOY_PASSWORD,
  readyTimeout: 20000, keepaliveInterval: 5000,
});
