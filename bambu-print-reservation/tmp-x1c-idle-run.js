// 临时：X1C 空闲态灯-相机实验运行器
require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.sftp((err, sftp) => {
    if (err) { console.error(err.message); process.exit(1); }
    sftp.fastPut('D:/dev/qianli/bambu-print-reservation/tmp-x1c-idle-light.js', 'C:/qianli/opt/bambu-print-server/tmp-x1cidle.js', (e1) => {
      if (e1) { console.error('put', e1.message); process.exit(1); }
      conn.exec('cd /c/qianli/opt/bambu-print-server && node ./tmp-x1cidle.js 2>&1 | grep -E "^X1C|^A 现状|^B MQTT|^DELTA|^空闲态基准|^新基准|^已按|^ERR|未连接"', (e2, stream) => {
        if (e2) { console.error('exec', e2.message); process.exit(1); }
        let out = '';
        stream.on('data', (d) => { out += d.toString(); });
        stream.on('close', () => {
          console.log(out.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').trim());
          const m = out.match(/rebaseline-idle-[^\s]*\.jpg/);
          if (m) {
            sftp.fastGet('C:/home/qianli/bambu-data/snapshots/X1C/' + m[0], 'D:/dev/qianli/bambu-print-reservation/tmp-x1c-idlebaseline.jpg', (e3) => {
              console.log(e3 ? '拉取 FAIL' : '空闲态基准帧已拉回');
              conn.end(); process.exit(0);
            });
          } else { conn.end(); process.exit(0); }
        });
      });
    });
  });
}).connect({
  host: process.env.DEPLOY_HOST, port: Number(process.env.DEPLOY_PORT || 22),
  username: process.env.DEPLOY_USER, password: process.env.DEPLOY_PASSWORD,
  readyTimeout: 20000, keepaliveInterval: 5000,
});
