require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.exec("cd /c/home/qianli/bambu-data/snapshots && ls /c/home/qianli/bambu-data/snapshots/ 2>&1; tar czf /c/qianli/tmp-calib.tgz -C /c/home/qianli/bambu-data/snapshots . 2>&1; ls -la /c/qianli/tmp-calib.tgz", (err, stream) => {
    if (err) { console.error(err.message); process.exit(1); }
    let out = '';
    stream.on('data', (d) => { out += d.toString(); });
    stream.on('close', () => {
      console.log(out.trim());
      conn.sftp((e2, sftp) => {
        if (e2) { console.error(e2.message); process.exit(1); }
        sftp.fastGet('C:/qianli/tmp-calib.tgz', 'tmp-calib.tgz', (e3) => {
          console.log(e3 ? 'GET FAIL ' + e3.message : 'downloaded');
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
