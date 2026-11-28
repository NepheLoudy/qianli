// 临时：传复检脚本到服务器 → 运行 → 拉回抓拍
require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.sftp((err, sftp) => {
    if (err) { console.error(err.message); process.exit(1); }
    sftp.fastPut('D:/dev/qianli/bambu-print-reservation/tmp-lightprobe-remote.js', 'C:/qianli/opt/bambu-print-server/tmp-lightprobe.js', (e1) => {
      if (e1) { console.error('put', e1.message); process.exit(1); }
      console.log('脚本已上传');
      conn.exec('cd /c/qianli/opt/bambu-print-server && node ./tmp-lightprobe.js 2>&1 | tail -3', (e2, stream) => {
        if (e2) { console.error('exec', e2.message); process.exit(1); }
        let out = '';
        stream.on('data', (d) => { out += d.toString(); });
        stream.on('close', () => {
          console.log(out.trim());
          const m = out.match(/SNAP OK (C:[^\s]+)/);
          if (m) {
            sftp.fastGet(m[1].replace(/\\/g, '/'), 'D:/dev/qianli/bambu-print-reservation/tmp-x1c-lightprobe.jpg', (e3) => {
              console.log(e3 ? 'pull FAIL ' + e3.message : '已拉回本地');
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
