require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.exec('sleep 130; awk "/23:0[5-9]|23:1[0-9]/" /c/Users/mechax/.pm2/logs/bambu-print-server-error.log 2>/dev/null | grep -c "printerId is not defined"; tail -3 /c/Users/mechax/.pm2/logs/bambu-print-server-error.log 2>/dev/null', (err, stream) => {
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
