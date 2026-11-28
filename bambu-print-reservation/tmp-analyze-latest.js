// 临时：对最新 accept 帧用新基准复判拿数值
require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.exec(
    "cd /c/qianli/opt/bambu-print-server && node -e \"const vs=require('./src/services/visualEvidence'); const fs=require('fs'); const dir='C:/home/qianli/bambu-data/snapshots/H2D/'; const files=fs.readdirSnapshots=fs.readdirSync(dir).filter(f=>f.startsWith('accept-')).sort().reverse(); vs.analyzeBedPlate('H2D', dir+files[0]).then(v=>console.log(JSON.stringify({empty:v.empty,cautious:v.cautious,note:v.note,features:v.features},null,1))).catch(e=>console.log('ERR',e.message))\" 2>&1 | tail -22",
    (e2, stream) => {
      if (e2) { console.error(e2.message); stream && conn.end(); process.exit(1); }
    let out = '';
    stream.on('data', (d) => { out += d.toString(); });
    stream.on('close', () => { console.log(out.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').trim()); conn.end(); process.exit(0); });
  });
}).connect({
  host: process.env.DEPLOY_HOST, port: Number(process.env.DEPLOY_PORT || 22),
  username: process.env.DEPLOY_USER, password: process.env.DEPLOY_PASSWORD,
  readyTimeout: 20000, keepaliveInterval: 5000,
});
