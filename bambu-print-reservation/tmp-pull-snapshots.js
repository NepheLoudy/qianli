// 快照目录拉取（tar 打包单文件传输，绕 SSH 频率限制）
require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const fs = require('fs');
const conn = new Client();
conn.on('ready', () => {
  conn.exec('tar czf /c/qianli/tmp-snapshots.tgz -C /c/home/qianli/bambu-data snapshots 2>&1 && ls -la /c/qianli/tmp-snapshots.tgz', (err, stream) => {
    if (err) { console.error('exec err', err.message); process.exit(1); }
    let out = '';
    stream.on('data', (d) => { out += d.toString(); });
    stream.on('close', () => {
      console.log(out.trim());
      conn.sftp((err2, sftp) => {
        if (err2) { console.error('sftp err', err2.message); process.exit(1); }
        sftp.fastGet('C:/qianli/tmp-snapshots.tgz', 'tmp-snapshots.tgz', (err3) => {
          if (err3) { console.error('get err', err3.message); process.exit(1); }
          console.log('downloaded');
          conn.end();
        });
      });
    });
  });
}).connect({
  host: process.env.DEPLOY_HOST, port: Number(process.env.DEPLOY_PORT || 22),
  username: process.env.DEPLOY_USER, password: process.env.DEPLOY_PASSWORD,
  readyTimeout: 20000, keepaliveInterval: 5000,
});
