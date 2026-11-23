require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.exec('sleep 320; grep -E "视觉轮询|取件闸自动放行" /c/Users/mechax/.pm2/logs/bambu-print-server-out.log 2>/dev/null | grep -E "P1S|R20261123-006" | tail -10; echo ===; grep -c "取件闸自动放行" /c/Users/mechax/.pm2/logs/bambu-print-server-out.log 2>/dev/null', (err, stream) => {
    if (err) { console.error(err.message); process.exit(1); }
    let out = '';
    stream.on('data', (d) => { out += d.toString(); });
    stream.on('close', () => { console.log(out.trim() || '(none)'); conn.end(); process.exit(0); });
  });
}).connect({
  host: process.env.DEPLOY_HOST, port: Number(process.env.DEPLOY_PORT || 22),
  username: process.env.DEPLOY_USER, password: process.env.DEPLOY_PASSWORD,
  readyTimeout: 20000, keepaliveInterval: 5000,
});
