// 临时：C5P 放闸运行器
require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.sftp((err, sftp) => {
    if (err) { console.error(err.message); process.exit(1); }
    sftp.fastPut('D:/dev/qianli/bambu-print-reservation/tmp-c5p-release.js', 'C:/qianli/opt/bambu-print-server/tmp-c5prel.js', (e1) => {
      if (e1) { console.error('put', e1.message); process.exit(1); }
      conn.exec("cd /c/qianli/opt/bambu-print-server && node ./tmp-c5prel.js 2>&1 | grep -E '^C5P|^release|^ERR'", (e2, stream) => {
        if (e2) { console.error('exec', e2.message); process.exit(1); }
        let out = '';
        stream.on('data', (d) => { out += d.toString(); });
        stream.on('close', () => {
          console.log(out.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').trim());
          conn.exec("sleep 12; tail -n 150 ~/.pm2/logs/bambu-print-server-out.log | grep -E 'C5P|R20261129-011|R20261130-005' | grep -vE '^\\[打印机|料位|Sending|FTPS' | tail -12", (e3, stream2) => {
            if (e3) { conn.end(); process.exit(0); }
            let out2 = '';
            stream2.on('data', (d) => { out2 += d.toString(); });
            stream2.on('close', () => { console.log('===LOG==='); console.log(out2.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').trim()); conn.end(); process.exit(0); });
          });
        });
      });
    });
  });
}).connect({
  host: process.env.DEPLOY_HOST, port: Number(process.env.DEPLOY_PORT || 22),
  username: process.env.DEPLOY_USER, password: process.env.DEPLOY_PASSWORD,
  readyTimeout: 20000, keepaliveInterval: 5000,
});
