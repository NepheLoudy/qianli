// 临时：盯 001 上 A5P（until 循环，最多 5 分钟）
require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.exec(
    "cd /c/qianli/opt/bambu-print-server && start=$(date +%s); until node -e \"const r=JSON.parse(require('fs').readFileSync('C:/home/qianli/bambu-data/reservations.json','utf8')).records.find(x=>x.id==='R20261201-001'); process.exit((r.status==='打印中'||r.status==='已完成')?0:1)\" 2>/dev/null; do now=$(date +%s); if [ $((now-start)) -gt 300 ]; then echo TIMEOUT-5MIN; break; fi; sleep 20; done; node -e \"const d=JSON.parse(require('fs').readFileSync('C:/home/qianli/bambu-data/reservations.json','utf8')); const r=d.records.find(x=>x.id==='R20261201-001'); console.log('001:', r.status, '|', r.printer||'-', '|', String((r.history||[]).slice(-1)[0]?.note||'').slice(0,60))\"; tail -n 200 ~/.pm2/logs/bambu-print-server-out.log | grep -iE 'A5P' | grep -viE '^\\[打印机|料位|Initial|已连接' | tail -8",
    (e2, stream) => {
      if (e2) { console.error(e2.message); process.exit(1); }
      let out = '';
      stream.on('data', (d) => { out += d.toString(); });
      stream.on('close', () => { console.log(out.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').trim()); conn.end(); process.exit(0); });
    }
  );
}).connect({
  host: process.env.DEPLOY_HOST, port: Number(process.env.DEPLOY_PORT || 22),
  username: process.env.DEPLOY_USER, password: process.env.DEPLOY_PASSWORD,
  readyTimeout: 20000, keepaliveInterval: 5000,
});
