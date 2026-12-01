// 临时：001 审批运行器
require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.sftp((err, sftp) => {
    if (err) { console.error(err.message); process.exit(1); }
    sftp.fastPut('D:/dev/qianli/bambu-print-reservation/tmp-approve-001.js', 'C:/qianli/opt/bambu-print-server/tmp-ap001.js', (e1) => {
      if (e1) { console.error('put', e1.message); process.exit(1); }
      conn.exec("cd /c/qianli/opt/bambu-print-server && node ./tmp-ap001.js 2>&1 | grep -E '^审批|^001|^ERR'", (e2, stream) => {
        if (e2) { console.error('exec', e2.message); process.exit(1); }
        let out = '';
        stream.on('data', (d) => { out += d.toString(); });
        stream.on('close', () => {
          console.log(out.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').trim());
          conn.exec("sleep 10; tail -n 200 ~/.pm2/logs/bambu-print-server-out.log | grep -E 'R20261201-001|A5P' | grep -vE '^\\\\[打印机|料位|Sending|FTPS|Initial' | tail -10", (e3, stream2) => {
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
