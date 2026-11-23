require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.exec('grep -E "视觉轮询|external 闸" /c/Users/mechax/.pm2/logs/bambu-print-server-out.log 2>/dev/null | tail -12; echo ===; grep -c "视觉轮询" /c/Users/mechax/.pm2/logs/bambu-print-server-out.log 2>/dev/null; tail -200 /c/Users/mechax/.pm2/logs/bambu-print-server-out.log 2>/dev/null | grep -E "视觉|external" | tail -8', (err, stream) => {
    if (err) { console.error(err.message); process.exit(1); }
    let out = '';
    stream.on('data', (d) => { out += d.toString(); });
    stream.on('close', () => { console.log(out.trim() || '(nothing)'); conn.end(); process.exit(0); });
  });
}).connect({
  host: process.env.DEPLOY_HOST, port: Number(process.env.DEPLOY_PORT || 22),
  username: process.env.DEPLOY_USER, password: process.env.DEPLOY_PASSWORD,
  readyTimeout: 20000, keepaliveInterval: 5000,
});
