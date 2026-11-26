require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.sftp((err, sftp) => {
    if (err) { console.error(err.message); process.exit(1); }
    sftp.fastPut('D:/dev/qianli/bambu-print-reservation/tmp-server-test.js', 'C:/qianli/tmp-server-test.js', (e2) => {
      if (e2) { console.error('put FAIL', e2.message); process.exit(1); }
      conn.exec('cd /c/qianli/opt/bambu-print-server && node C:/qianli/tmp-server-test.js 2>&1 | tail -6', (err2, stream) => {
        if (err2) { console.error(err2.message); process.exit(1); }
        let out = '';
        stream.on('data', (d) => { out += d.toString(); });
        stream.on('close', () => { console.log(out.trim()); conn.end(); process.exit(0); });
      });
    });
  });
}).connect({
  host: process.env.DEPLOY_HOST, port: Number(process.env.DEPLOY_PORT || 22),
  username: process.env.DEPLOY_USER, password: process.env.DEPLOY_PASSWORD,
  readyTimeout: 20000, keepaliveInterval: 5000,
});
