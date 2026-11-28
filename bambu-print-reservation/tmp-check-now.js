// 临时：现状盘点——最新快照时间线 + 三单状态 + 最近 10 行分发日志
require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.exec(
    "date '+%F %T'; ls -t --time-style='+%F %T' -l /c/home/qianli/bambu-data/snapshots/H2D/ | grep accept | head -3; echo ---; node -e \"const d=JSON.parse(require('fs').readFileSync('C:/home/qianli/bambu-data/reservations.json','utf8')); for(const r of d.records.filter(x=>['排队中','打印中'].includes(x.status))) console.log(r.id, r.status, r.printer||'-', r.fileName.slice(0,20))\" 2>&1; echo ---LOG---; tail -n 40 ~/.pm2/logs/bambu-print-server-out.log | grep -E '视觉|验收|放行|开打|分发' | tail -10",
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
