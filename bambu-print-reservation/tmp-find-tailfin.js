// 临时(只读):拉小电脑 reservations.json + uploads 列表回本地,找 TPU 四舵面单
require('dotenv').config({ path: '.env', quiet: true });
const fs = require('fs');
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.sftp((err, sftp) => {
    if (err) { console.error(err.message); process.exit(1); }
    sftp.readFile('C:/home/qianli/bambu-data/reservations.json', (e0, buf) => {
      if (e0) { console.error('reservations', e0.message); process.exit(1); }
      fs.mkdirSync('tmp-find', { recursive: true });
      fs.writeFileSync('tmp-find/reservations.json', buf);
      sftp.readdir('C:/home/qianli/bambu-data/uploads', (e1, list) => {
        if (e1) { console.error('uploads', e1.message); process.exit(1); }
        fs.writeFileSync('tmp-find/uploads-list.json', JSON.stringify(list, null, 1));
        console.log('OK reservations.json=' + buf.length + 'B uploads=' + list.length + '个');
        conn.end(); process.exit(0);
      });
    });
  });
}).connect({
  host: process.env.DEPLOY_HOST, port: Number(process.env.DEPLOY_PORT || 22),
  username: process.env.DEPLOY_USER, password: process.env.DEPLOY_PASSWORD,
  readyTimeout: 20000, keepaliveInterval: 5000,
});
