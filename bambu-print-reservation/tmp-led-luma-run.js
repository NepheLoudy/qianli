// 临时：亮度曲线探针运行器
require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.sftp((err, sftp) => {
    if (err) { console.error(err.message); process.exit(1); }
    sftp.fastPut('D:/dev/qianli/bambu-print-reservation/tmp-led-luma-curve.js', 'C:/qianli/opt/bambu-print-server/tmp-led-luma.js', (e1) => {
      if (e1) { console.error('put', e1.message); process.exit(1); }
      conn.exec('cd /c/qianli/opt/bambu-print-server && node ./tmp-led-luma.js 2>&1 | grep -E "^关灯|^开灯|^ERR|未就绪"', (e2, stream) => {
        if (e2) { console.error('exec', e2.message); process.exit(1); }
        let out = '';
        stream.on('data', (d) => { out += d.toString(); });
        stream.on('close', () => { console.log(out.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').trim()); conn.end(); process.exit(0); });
      });
    });
  });
}).connect({
  host: process.env.DEPLOY_HOST, port: Number(process.env.DEPLOY_PORT || 22),
  username: process.env.DEPLOY_USER, password: process.env.DEPLOY_PASSWORD,
  readyTimeout: 20000, keepaliveInterval: 5000,
});
