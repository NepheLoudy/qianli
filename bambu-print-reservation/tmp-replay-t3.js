// 临时：测 store 层 throw 路径（池外 selection）→ 预期 400 + 孤儿（复现孤儿机制）
require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.exec(
    "PORT=$(grep -E '^PORT=' /c/qianli/opt/bambu-print-server/.env | cut -d= -f2 | tr -d '\\r'); TOKEN=$(grep -E '^API_TOKEN=' /c/qianli/opt/bambu-print-server/.env | cut -d= -f2 | tr -d '\\r'); cp /c/home/qianli/bambu-data/uploads/1795960413117-483436.3mf /c/qianli/tmp-t3.3mf; cp /c/home/qianli/bambu-data/uploads/1795960417455-608038.step /c/qianli/tmp-t3.step; echo ===T3-池外selection===; curl -s -X POST http://127.0.0.1:$PORT/api/reservations -H \"X-API-Token: $TOKEN\" -F file=@/c/qianli/tmp-t3.3mf -F sourceFile=@/c/qianli/tmp-t3.step -F 'selection={\\\"scene_usage\\\":[\\\"infra\\\"],\\\"bogus_field\\\":[\\\"x\\\"]}' | head -c 400; echo; echo ===UPLOADS-DIFF===; ls /c/home/qianli/bambu-data/uploads/ | grep -c 3mf; rm -f /c/qianli/tmp-t3.3mf /c/qianli/tmp-t3.step",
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
