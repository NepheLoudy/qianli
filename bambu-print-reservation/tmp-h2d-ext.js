require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.exec('grep -E "机端直打|外部占用|external-填充件" /c/Users/mechax/.pm2/logs/bambu-print-server-out.log 2>/dev/null | tail -6; echo ===; cat /c/home/qianli/bambu-data/snapshots/_external-jobs/external-jobs.jsonl 2>/dev/null | grep -E "H2D|填充件" | tail -4', (err, stream) => {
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
