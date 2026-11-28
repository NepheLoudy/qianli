// 临时：盯 X1C 放行（等 150s 后查日志+单据）
require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.exec(
    "sleep 150 && date '+%F %T' && tail -n 80 ~/.pm2/logs/bambu-print-server-out.log | grep -E '视觉|验收|放行|开打|暗帧|灰区' | tail -10 && node -e \"const d=JSON.parse(require('fs').readFileSync('C:/home/qianli/bambu-data/reservations.json','utf8')); for(const r of d.records.filter(x=>['排队中','打印中'].includes(x.status))) console.log(r.id, r.status, r.printer||'-', r.fileName.slice(0,16))\"",
    (e2, stream) => {
      remote(stream);
      function remote(stream) {
        let out = '';
        stream.on('data', (d) => { out += d.toString(); });
        stream.on('close', () => { console.log(out.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').trim()); conn.end(); process.exit(0); });
      }
    }
  );
}).connect({
  host: process.env.DEPLOY_HOST, port: Number(process.env.DEPLOY_PORT || 22),
  username: process.env.DEPLOY_USER, password: process.env.DEPLOY_PASSWORD,
  readyTimeout: 20000, keepaliveInterval: 5000,
});
