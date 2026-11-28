// 临时：确认 X1C 黑帧护栏行为
require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.exec("grep -E '暗帧|拍照失败|开灯后画面仍暗' ~/.pm2/logs/bambu-print-server-out.log | tail -6", (e2, stream) => {
    if (e2) { console.error(e2.message); process.exit(1); }
    let out = '';
    stream.on('data', (d) => { out += d.toString(); });
    stream.on('close', () => { console.log(out.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').trim() || '(无暗帧拒判记录)'); conn.end(); process.exit(0); });
  });
}).connect({
  host: process.env.DEPLOY_HOST, port: Number(process.env.DEPLOY_PORT || 22),
  username: process.env.DEPLOY_USER, password: process.env.DEPLOY_PASSWORD,
  readyTimeout: 20000, keepaliveInterval: 5000,
});
