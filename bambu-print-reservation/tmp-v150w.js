require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.exec('pm2 describe bambu-print-server 2>/dev/null | grep uptime; sleep 90; grep -E "视觉验收|发单触发|取件闸自动放行" /c/Users/mechax/.pm2/logs/bambu-print-server-out.log /c/Users/mechax/.pm2/logs/bambu-print-server-error.log 2>/dev/null | tail -8; echo ===; curl -s -m 8 -H "X-API-Token: $(grep ^API_TOKEN= /c/qianli/opt/bambu-print-server/.env | cut -d= -f2)" http://localhost:3001/api/dispatch/queue | python3 -c "import json,sys; d=json.load(sys.stdin); print(\"queue:\", [t.get(chr(39)+chr(97)+chr(112)+chr(112)+chr(108)+chr(105)+chr(99)+chr(97)+chr(116)+chr(105)+chr(111)+chr(110)+chr(78)+chr(111)+chr(39)) for t in d.get(chr(39)+chr(113)+chr(117)+chr(101)+chr(117)+chr(101)+chr(39),[])]); print(\"printing:\", [t.get(chr(39)+chr(97)+chr(112)+chr(112)+chr(108)+chr(105)+chr(99)+chr(97)+chr(116)+chr(105)+chr(111)+chr(110)+chr(78)+chr(111)+chr(39)) for t in d.get(chr(39)+chr(112)+chr(114)+chr(105)+chr(110)+chr(116)+chr(105)+chr(110)+chr(103)+chr(39),[])])" 2>/dev/null || true', (err, stream) => {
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
