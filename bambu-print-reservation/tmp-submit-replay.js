// 临时:提交 R20261121-003 复刻单(原切片3mf直通+原STEP+原工况)
// 生产行为:曼波 2026-11-30 明确指示「找到并帮我发一下 a1mini 的复刻」
require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.exec(
    "PORT=$(grep -E '^PORT=' /c/qianli/opt/bambu-print-server/.env | cut -d= -f2 | tr -d '\\r'); PORT=${PORT:-3000}; TOKEN=$(grep -E '^API_TOKEN=' /c/qianli/opt/bambu-print-server/.env | cut -d= -f2 | tr -d '\\r'); mkdir -p /c/qianli/tmp-replay; cp /c/home/qianli/bambu-data/uploads/1795215375258-685736.3mf '/c/qianli/tmp-replay/舵面缩小版_TPU_1h16m.gcode.3mf'; cp /c/home/qianli/bambu-data/uploads/1795215375295-50172.step '/c/qianli/tmp-replay/舵面缩小版.step'; curl -s -X POST http://127.0.0.1:$PORT/api/reservations -H \"X-API-Token: $TOKEN\" -F 'file=@/c/qianli/tmp-replay/舵面缩小版_TPU_1h16m.gcode.3mf' -F 'sourceFile=@/c/qianli/tmp-replay/舵面缩小版.step' -F 'selection={\"scene_usage\":[\"robot\"],\"service_life\":\"short_term\",\"failure_consequence\":\"functional\",\"deflection_scale\":3}'; echo; rm -rf /c/qianli/tmp-replay",
    (e2, stream) => {
      if (e2) { console.error(e2.message); process.exit(1); }
      let out = '';
      stream.on('data', (d) => { out += d.toString(); });
      stream.stderr.on('data', (d) => { out += d.toString(); });
      stream.on('close', () => { console.log(out.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').trim()); conn.end(); process.exit(0); });
    }
  );
}).connect({
  host: process.env.DEPLOY_HOST, port: Number(process.env.DEPLOY_PORT || 22),
  username: process.env.DEPLOY_USER, password: process.env.DEPLOY_PASSWORD,
  readyTimeout: 20000, keepaliveInterval: 5000,
});
