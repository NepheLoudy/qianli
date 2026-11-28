// 临时：跑新帧探针 + 拉回帧
require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.sftp((err, sftp) => {
    if (err) { console.error(err.message); process.exit(1); }
    sftp.fastPut('D:/dev/qianli/bambu-print-reservation/tmp-fresh-probe.js', 'C:/qianli/opt/bambu-print-server/tmp-fresh-probe.js', (e1) => {
      if (e1) { console.error('put', e1.message); process.exit(1); }
      conn.exec('cd /c/qianli/opt/bambu-print-server && node ./tmp-fresh-probe.js 2>&1 | grep -E "SNAP|VERDICT|ERR" ', (e2, stream) => {
        if (e2) { console.error('exec', e2.message); process.exit(1); }
        let out = '';
        stream.on('data', (d) => { out += d.toString(); });
        stream.on('close', () => {
          console.log(out.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').trim());
          const m = out.match(/SNAP OK (C:[^\s]+)/);
          if (m) {
            sftp.fastGet(m[1].replace(/\\/g, '/'), 'D:/dev/qianli/bambu-print-reservation/tmp-h2d-freshprobe.jpg', (e3) => {
              console.log(e3 ? 'pull FAIL' : '帧已拉回');
              conn.end(); process.exit(0);
            });
          } else { conn.end(); process.exit(0); }
        });
      });
    });
  });
}).connect({
  host: process.env.DEPLOY_HOST, port: Number(process.env.DEPLOY_PORT || 22),
  username: process.env.DEPLOY_USER, password: process.env.DEPLOY_PASSWORD,
  readyTimeout: 20000, keepaliveInterval: 5000,
});
