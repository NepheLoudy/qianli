require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.exec('pm2 describe bambu-print-server 2>/dev/null | grep uptime; grep -c "v140" /c/qianli/opt/bambu-print-server/src/services/dispatcher.js; sleep 330; grep -E "过时|视觉轮询.*X1C|视觉轮询.*心跳" /c/Users/mechax/.pm2/logs/bambu-print-server-out.log /c/Users/mechax/.pm2/logs/bambu-print-server-error.log 2>/dev/null | tail -8', (err, stream) => {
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
