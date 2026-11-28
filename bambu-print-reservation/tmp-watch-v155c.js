// 临时：盯 v155c 后的首轮验收放行（等 120s 查日志 + 单据状态）
require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.exec(
    "sleep 120 && date '+%F %T' && tail -n 60 ~/.pm2/logs/bambu-print-server-out.log | grep -E '视觉|验收|放行|开打|开印|下发' | tail -12 && node -e \"const d=JSON.parse(require('fs').readFileSync('C:/home/qianli/bambu-data/reservations.json','utf8')); for(const r of d.records.filter(x=>['排队中','打印中'].includes(x.status))) console.log(r.id, r.status, r.printer||'-')\"",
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
