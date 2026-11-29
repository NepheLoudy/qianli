// 临时：盯 v155h 两轮复查（cautious 1→2→摘闸），最多 90 分钟
require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.exec(
    "cd /c/qianli/opt/bambu-print-server && start=$(date +%s); until tail -n 400 ~/.pm2/logs/bambu-print-server-out.log | grep -qE 'cautious 二连判空|视觉重判板空.*R20261129-003'; do now=$(date +%s); if [ $((now-start)) -gt 5400 ]; then echo TIMEOUT-90MIN; break; fi; sleep 120; done; echo ===RESULT===; tail -n 400 ~/.pm2/logs/bambu-print-server-out.log | grep -E '视觉重拍失败|视觉重判|暗帧' | tail -6",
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
