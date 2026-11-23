require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.exec('echo "=== grep ==="; grep -n "sweepExternalVisualWatch" /c/qianli/opt/bambu-print-server/src/services/dispatcher.js; echo "=== err ==="; pm2 logs bambu-print-server --err --lines 40 --nostream 2>&1 | grep -E "TypeError|is not a function|轮询" | tail -8; echo "=== end ==="', (err, stream) => {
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
