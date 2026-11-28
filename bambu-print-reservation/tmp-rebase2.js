// 临时：产线同款时序（1.5s settle）重采 H2D 基准 → 复判
require('dotenv').config({ path: '.env', quiet: true });
const fs = require('fs');
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.sftp((err, sftp) => {
    if (err) { console.error(err.message); process.exit(1); }
    const script = fs.readFileSync('D:/dev/qianli/bambu-print-reservation/tmp-recapture-h2d.js', 'utf8').replace('setTimeout(r, 2000)', 'setTimeout(r, 1500)');
    sftp.writeFile('C:/qianli/opt/bambu-print-server/tmp-recapture-h2d.js', script, (e0) => {
      if (e0) { console.error('write', e0.message); process.exit(1); }
      conn.exec('cd /c/qianli/opt/bambu-print-server && node ./tmp-recapture-h2d.js 2>&1 | tail -5', (e2, stream) => {
        if (e2) { console.error('exec', e2.message); process.exit(1); }
        let out = '';
        stream.on('data', (d) => { out += d.toString(); });
        stream.on('close', () => { console.log(out.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').trim()); conn.end(); process.exit(0); });
      });
    });
  });
}).connect({
  host: process.env.DEPLOY_HOST, port: Number(process.env.DEPLOY_PORT || 22),
  username: process.env.DEPLOY_USER, password: process.env.DEPLOY_PASSWORD,
  readyTimeout: 20000, keepaliveInterval: 5000,
});
