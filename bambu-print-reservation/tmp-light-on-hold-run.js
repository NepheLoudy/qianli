// 临时：灯保持探针后台启动器（nohup——SSH 断开探针继续跑，输出落服务器 light-hold.log）
require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.sftp((err, sftp) => {
    if (err) { console.error(err.message); process.exit(1); }
    sftp.fastPut('D:/dev/qianli/bambu-print-reservation/tmp-light-on-hold.js', 'C:/qianli/opt/bambu-print-server/tmp-light-on-hold.js', (e1) => {
      if (e1) { console.error('put', e1.message); process.exit(1); }
      conn.exec('cd /c/qianli/opt/bambu-print-server && nohup node ./tmp-light-on-hold.js > light-hold.log 2>&1 & echo LAUNCHED && sleep 15 && grep -E "^TS-MARK|^CHAMBER|^FRAME|^REPORT|>>>" light-hold.log | tail -6', (e2, stream) => {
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
