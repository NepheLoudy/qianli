// 临时(只读):下载两个候选 3mf 回本地
require('dotenv').config({ path: '.env', quiet: true });
const fs = require('fs');
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.sftp((err, sftp) => {
    if (err) { console.error(err.message); process.exit(1); }
    const jobs = [
      ['C:/home/qianli/bambu-data/uploads/1795215375258-685736.3mf', 'tmp-find/r1121-003.3mf'],
      ['C:/home/qianli/bambu-data/uploads/1795635585470-704095.3mf', 'tmp-find/r1126-002.3mf'],
    ];
    let done = 0;
    for (const [remote, local] of jobs) {
      sftp.fastGet(remote, local, (e) => {
        if (e) { console.error(local, e.message); process.exit(1); }
        console.log('OK', local, fs.statSync(local).size + 'B');
        if (++done === jobs.length) { conn.end(); process.exit(0); }
      });
    }
  });
}).connect({
  host: process.env.DEPLOY_HOST, port: Number(process.env.DEPLOY_PORT || 22),
  username: process.env.DEPLOY_USER, password: process.env.DEPLOY_PASSWORD,
  readyTimeout: 20000, keepaliveInterval: 5000,
});
