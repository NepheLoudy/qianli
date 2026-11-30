// 临时:撤乱码单 → SFTP上传服务器端提交脚本 → node 重提(UTF-8 安全)
require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');

const SUBMIT_JS = `// 服务器端提交(UTF-8 中文文件名安全)
const fs = require('fs');
const env = fs.readFileSync('C:/qianli/opt/bambu-print-server/.env', 'utf8');
const PORT = (env.match(/^PORT=(.*)$/m) || ['', '3000'])[1].trim();
const TOKEN = (env.match(/^API_TOKEN=(.*)$/m) || ['', ''])[1].trim();
const fd = new FormData();
fd.append('file', new Blob([fs.readFileSync('C:/home/qianli/bambu-data/uploads/1795215375258-685736.3mf')]), '舵面缩小版_TPU_1h16m.gcode.3mf');
fd.append('sourceFile', new Blob([fs.readFileSync('C:/home/qianli/bambu-data/uploads/1795215375295-50172.step')]), '舵面缩小版.step');
fd.append('selection', JSON.stringify({ scene_usage: ['robot'], service_life: 'short_term', failure_consequence: 'functional', deflection_scale: 3 }));
fetch('http://127.0.0.1:' + PORT + '/api/reservations', { method: 'POST', headers: { 'X-API-Token': TOKEN }, body: fd })
  .then((r) => r.text())
  .then((t) => { console.log(t); process.exit(0); })
  .catch((e) => { console.error('FETCH_ERR', e.message); process.exit(1); });
`;

const conn = new Client();
conn.on('ready', () => {
  conn.exec(
    "PORT=$(grep -E '^PORT=' /c/qianli/opt/bambu-print-server/.env | cut -d= -f2 | tr -d '\\r'); PORT=${PORT:-3000}; TOKEN=$(grep -E '^API_TOKEN=' /c/qianli/opt/bambu-print-server/.env | cut -d= -f2 | tr -d '\\r'); echo ===DELETE-garbled===; curl -s -X DELETE http://127.0.0.1:$PORT/api/reservations/R20261130-001 -H \"X-API-Token: $TOKEN\"; echo; node -v",
    (e0, s0) => {
      if (e0) { console.error(e0.message); process.exit(1); }
      let out0 = '';
      s0.on('data', (d) => { out0 += d.toString(); });
      s0.on('close', () => {
        console.log(out0.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').trim());
        conn.sftp((err, sftp) => {
          if (err) { console.error(err.message); process.exit(1); }
          sftp.writeFile('C:/qianli/tmp-replay-submit.js', SUBMIT_JS, 'utf8', (e1) => {
            if (e1) { console.error('write', e1.message); process.exit(1); }
            conn.exec('cd /c/qianli && node tmp-replay-submit.js; EC=$?; rm -f /c/qianli/tmp-replay-submit.js; exit $EC', (e2, s2) => {
              if (e2) { console.error(e2.message); process.exit(1); }
              let out2 = '';
              s2.on('data', (d) => { out2 += d.toString(); });
              s2.stderr.on('data', (d) => { out2 += d.toString(); });
              s2.on('close', (code) => { console.log(out2.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').trim()); conn.end(); process.exit(code || 0); });
            });
          });
        });
      });
    }
  );
}).connect({
  host: process.env.DEPLOY_HOST, port: Number(process.env.DEPLOY_PORT || 22),
  username: process.env.DEPLOY_USER, password: process.env.DEPLOY_PASSWORD,
  readyTimeout: 20000, keepaliveInterval: 5000,
});
