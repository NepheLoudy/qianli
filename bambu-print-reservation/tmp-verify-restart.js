require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.exec('sleep 8; pm2 describe bambu-print-server 2>/dev/null | grep uptime; grep -c "人因码 failReason" /c/qianli/opt/bambu-print-server/src/services/dispatcher.js; sleep 55; pm2 logs bambu-print-server --lines 60 --nostream 2>&1 | grep -E "视觉轮询|恢复持久化|外部占用" | head -12', (err, stream) => {
    if (err) { console.error(err.message); process.exit(1); }
    let out = '';
    stream.on('data', (d) => { out += d.toString(); });
    stream.on('close', () => { console.log(out.trim()); conn.end(); process.exit(0); });
  });
}).connect({
  host: process.env.DEPLOY_HOST, port: Number(process.env.DEPLOY_PORT || 22),
  username: process.env.DEPLOY_USER, password: process.env.DEPLOY_PASSWORD,
  readyTimeout: 20000, keepaliveInterval: 5000,
});
