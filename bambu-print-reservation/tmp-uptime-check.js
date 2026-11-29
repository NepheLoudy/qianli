// 临时：pm2 uptime + 重判日志核查
require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.exec("cmd //c \"pm2 jlist\" > C:/qianli/tmp-pm2j.json 2>nul & node C:/qianli/tmp-uptime.js & tail -n 500 /c/home/qianli/.pm2/logs/bambu-print-server-out.log | grep -E '视觉重判|暗帧' | tail -6", (e2, stream) => {
    if (e2) { console.error(e2.message); process.exit(1); }
    let out = '';
    stream.on('data', (d) => { out += d.toString(); });
    stream.on('close', () => { console.log(out.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').trim()); conn.end(); process.exit(0); });
  });
}).connect({
  host: process.env.DEPLOY_HOST, port: Number(process.env.DEPLOY_PORT || 22),
  username: process.env.DEPLOY_USER, password: process.env.DEPLOY_PASSWORD,
  readyTimeout: 20000, keepaliveInterval: 5000,
});
