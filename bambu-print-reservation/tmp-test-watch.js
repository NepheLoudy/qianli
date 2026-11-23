require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.exec('grep -E "视觉轮询|external 闸|R20261123-006" /c/Users/mechax/.pm2/logs/bambu-print-server-out.log /c/Users/mechax/.pm2/logs/bambu-print-server-error.log 2>/dev/null | grep -E "P1S|printer=6" | tail -12', (err, stream) => {
    if (err) { console.error(err.message); process.exit(1); }
    let out = '';
    stream.on('data', (d) => { out += d.toString(); });
    stream.on('close', () => { console.log(out.trim() || '(no P1S watch log yet)'); conn.end(); process.exit(0); });
  });
}).connect({
  host: process.env.DEPLOY_HOST, port: Number(process.env.DEPLOY_PORT || 22),
  username: process.env.DEPLOY_USER, password: process.env.DEPLOY_PASSWORD,
  readyTimeout: 20000, keepaliveInterval: 5000,
});
