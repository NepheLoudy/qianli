require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.exec('pm2 describe bambu-print-server 2>/dev/null | grep uptime; grep -c "v143" /c/qianli/opt/bambu-print-server/src/services/dispatcher.js /c/qianli/opt/bambu-print-server/src/services/machineLearning.js; sleep 20; curl -s -m 8 -H "X-API-Token: $(grep ^API_TOKEN= /c/qianli/opt/bambu-print-server/.env | cut -d= -f2)" http://localhost:3001/api/dispatch/queue | head -c 300', (err, stream) => {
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
