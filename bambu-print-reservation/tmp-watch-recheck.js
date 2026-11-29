// 临时：盯 v155g 后的首轮复查判定（服务器侧 until 循环，最多 40 分钟）
require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.exec(
    "cd /c/qianli/opt/bambu-print-server && start=$(date +%s); until tail -n 300 ~/.pm2/logs/bambu-print-server-out.log | grep -qE '视觉重判(板空|仍有件|灰区|失败).*R20261129-003'; do now=$(date +%s); if [ $((now-start)) -gt 2400 ]; then echo TIMEOUT-40MIN; break; fi; sleep 60; done; echo ===VERDICT===; tail -n 300 ~/.pm2/logs/bambu-print-server-out.log | grep -E '视觉重拍|视觉重判.*R20261129-003|暗帧' | tail -6",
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
