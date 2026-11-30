// 临时：本机安全复现提交链——无 selection（应 400+清理）+ 坏 selection（应触发 store 级异常路径）
require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.exec(
    "PORT=$(grep -E '^PORT=' /c/qianli/opt/bambu-print-server/.env | cut -d= -f2 | tr -d '\\r'); PORT=${PORT:-3000}; TOKEN=$(grep -E '^API_TOKEN=' /c/qianli/opt/bambu-print-server/.env | cut -d= -f2 | tr -d '\\r'); echo PORT=$PORT TOKEN_LEN=${#TOKEN}; cp /c/home/qianli/bambu-data/uploads/1795960413117-483436.3mf /c/qianli/tmp-test.3mf; cp /c/home/qianli/bambu-data/uploads/1795960417455-608038.step /c/qianli/tmp-test.step; echo ===T1-无selection===; curl -s -X POST http://127.0.0.1:$PORT/api/reservations -H \"X-API-Token: $TOKEN\" -F file=@/c/qianli/tmp-test.3mf -F sourceFile=@/c/qianli/tmp-test.step | head -c 300; echo; echo ===T2-坏selection===; curl -s -X POST http://127.0.0.1:$PORT/api/reservations -H \"X-API-Token: $TOKEN\" -F file=@/c/qianli/tmp-test.3mf -F sourceFile=@/c/qianli/tmp-test.step -F 'selection=not-json' | head -c 300; echo; rm -f /c/qianli/tmp-test.3mf /c/qianli/tmp-test.step",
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
