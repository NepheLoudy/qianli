require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.exec('pm2 describe bambu-print-server 2>/dev/null | grep uptime; sleep 90; grep -c "printerId is not defined" /c/Users/mechax/.pm2/logs/bambu-print-server-error.log 2>/dev/null; grep -E "视觉验收" /c/Users/mechax/.pm2/logs/bambu-print-server-out.log /c/Users/mechax/.pm2/logs/bambu-print-server-error.log 2>/dev/null | tail -6; echo ===; curl -s -m 8 -H "X-API-Token: $(grep ^API_TOKEN= /c/qianli/opt/bambu-print-server/.env | cut -d= -f2)" http://localhost:3001/api/dispatch/queue | grep -oE "R20261126-00[0-9]" | sort | uniq -c', (err, stream) => {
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
