// 临时：直打记录+六机实况运行器
require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.sftp((err, sftp) => {
    if (err) { console.error(err.message); process.exit(1); }
    let n = 2;
    const go = () => { if (--n === 0) conn.exec("cd /c/qianli/opt/bambu-print-server && node ./tmp-extlog.js 2>&1 | head -18; echo ===NOW===; node ./tmp-machinesnow.js 2>&1 | grep -E '^H2D|^X1C|^P1S|^A1|闪铸' | head -8", (e2, stream) => {
      if (e2) { console.error('exec', e2.message); process.exit(1); }
      let out = '';
      stream.on('data', (d) => { out += d.toString(); });
      stream.on('close', () => { console.log(out.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').trim()); conn.end(); process.exit(0); });
    }); };
    sftp.fastPut('D:/dev/qianli/bambu-print-reservation/tmp-ext-log.js', 'C:/qianli/opt/bambu-print-server/tmp-extlog.js', (e1) => { if (e1) console.error('p1', e1.message); go(); });
    sftp.fastPut('D:/dev/qianli/bambu-print-reservation/tmp-machines-now.js', 'C:/qianli/opt/bambu-print-server/tmp-machinesnow.js', (e1) => { if (e1) console.error('p2', e1.message); go(); });
  });
}).connect({
  host: process.env.DEPLOY_HOST, port: Number(process.env.DEPLOY_PORT || 22),
  username: process.env.DEPLOY_USER, password: process.env.DEPLOY_PASSWORD,
  readyTimeout: 20000, keepaliveInterval: 5000,
});
