require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const fs = require('fs');
const conn = new Client();
conn.on('ready', () => {
  conn.sftp((err, sftp) => {
    if (err) { console.error(err.message); process.exit(1); }
    sftp.fastPut('D:/dev/qianli/bambu-print-reservation/tmp-calib/P1S/standard-empty.jpg', 'C:/home/qianli/bambu-data/snapshots/P1S/standard-empty.jpg', (e2) => {
      console.log(e2 ? 'FAIL ' + e2.message : 'restored');
      conn.end(); process.exit(e2 ? 1 : 0);
    });
  });
}).connect({
  host: process.env.DEPLOY_HOST, port: Number(process.env.DEPLOY_PORT || 22),
  username: process.env.DEPLOY_USER, password: process.env.DEPLOY_PASSWORD,
  readyTimeout: 20000, keepaliveInterval: 5000,
});
