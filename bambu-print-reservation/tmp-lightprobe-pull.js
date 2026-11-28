// 临时：拉回最新 lightprobe 抓拍
require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.sftp((err, sftp) => {
    if (err) { console.error(err.message); process.exit(1); }
    conn.exec("ls -t /c/home/qianli/bambu-data/snapshots/X1C/lightprobe-* 2>/dev/null | head -2", (e2, stream) => {
      if (e2) { console.error(e2.message); process.exit(1); }
      let out = '';
      stream.on('data', (d) => { out += d.toString(); });
      stream.on('close', () => {
        const f = out.split('\n').map((s) => s.trim()).find((s) => /\.jpg$/.test(s));
        if (!f) { console.log('无 lightprobe 产物'); conn.end(); process.exit(0); }
        console.log('产物:', f);
        const win = 'C:/' + f.replace(/^\/c\//, '');
        sftp.fastGet(win, 'D:/dev/qianli/bambu-print-reservation/tmp-x1c-lightprobe.jpg', (e3) => {
          console.log(e3 ? 'pull FAIL ' + e3.message : '已拉回本地');
          conn.end(); process.exit(0);
        });
      });
    });
  });
}).connect({
  host: process.env.DEPLOY_HOST, port: Number(process.env.DEPLOY_PORT || 22),
  username: process.env.DEPLOY_USER, password: process.env.DEPLOY_PASSWORD,
  readyTimeout: 20000, keepaliveInterval: 5000,
});
