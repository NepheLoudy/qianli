// 临时：T3 重测——selection 从文件读，绕开 shell 引号
require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.sftp((err, sftp) => {
    if (err) { console.error(err.message); process.exit(1); }
    const sel = JSON.stringify({ scene_usage: ['infra'], bogus_field: ['x'] });
    sftp.writeFile('C:/qianli/tmp-sel.json', sel, (e0) => {
      if (e0) { console.error('sel', e0.message); process.exit(1); }
      conn.exec(
        "PORT=$(grep -E '^PORT=' /c/qianli/opt/bambu-print-server/.env | cut -d= -f2 | tr -d '\\r'); TOKEN=$(grep -E '^API_TOKEN=' /c/qianli/opt/bambu-print-server/.env | cut -d= -f2 | tr -d '\\r'); cp /c/home/qianli/bambu-data/uploads/1795960413117-483436.3mf /c/qianli/tmp-t4.3mf; cp /c/home/qianli/bambu-data/uploads/1795960417455-608038.step /c/qianli/tmp-t4.step; cat /c/qianli/tmp-sel.json; echo; echo ===T4===; curl -s -X POST http://127.0.0.1:$PORT/api/reservations -H \"X-API-Token: $TOKEN\" -F file=@/c/qianli/tmp-t4.3mf -F sourceFile=@/c/qianli/tmp-t4.step -F 'selection=<C:/qianli/tmp-sel.json' | head -c 400; echo; echo ===NEWORPHAN===; ls -t --time-style='+%H:%M:%S' -l /c/home/qianli/bambu-data/uploads/ | head -3; rm -f /c/qianli/tmp-t4.3mf /c/qianli/tmp-t4.step",
        (e2, stream) => {
          if (e2) { console.error('exec', e2.message); process.exit(1); }
          let out = '';
          stream.on('data', (d) => { out += d.toString(); });
          stream.on('close', () => { console.log(out.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').trim()); conn.end(); process.exit(0); });
        }
      );
    });
  });
}).connect({
  host: process.env.DEPLOY_HOST, port: Number(process.env.DEPLOY_PORT || 22),
  username: process.env.DEPLOY_USER, password: process.env.DEPLOY_PASSWORD,
  readyTimeout: 20000, keepaliveInterval: 5000,
});
