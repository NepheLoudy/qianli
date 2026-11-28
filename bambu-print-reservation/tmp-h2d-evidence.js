// 临时：H2D 视觉取证——最新 accept 帧 + 基准照拉回，并跑 analyzeBedPlate 拿 verdict 数值
require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.sftp((err, sftp) => {
    if (err) { console.error(err.message); process.exit(1); }
    conn.exec(
      "ls -t /c/home/qianli/bambu-data/snapshots/H2D/ | head -4; echo ---BASE---; ls /c/home/qianli/bambu-data/snapshots/H2D/ | grep -E 'standard-empty|base-complete'; echo ---VERDICT---; cd /c/qianli/opt/bambu-print-server && node -e \"const vs=require('./src/services/visualEvidence'); const fs=require('fs'); const dir='C:/home/qianli/bambu-data/snapshots/H2D/'; const files=fs.readdirSync(dir).filter(f=>f.startsWith('accept-')).sort().reverse(); vs.analyzeBedPlate('H2D', dir+files[0]).then(v=>{console.log(JSON.stringify(v,null,1))}).catch(e=>console.log('ERR',e.message))\" 2>&1 | tail -25",
      (e2, stream) => {
        if (e2) { console.error(e2.message); process.exit(1); }
        let out = '';
        stream.on('data', (d) => { out += d.toString(); });
        stream.on('close', () => {
          console.log(out.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, ''));
          const lines = out.split('\n').map((s) => s.trim()).filter((s) => /\.jpg$/.test(s) || /---BASE---/.test(s));
          const accept = out.split('\n').map((s) => s.trim()).find((s) => /^accept-.*\.jpg$/.test(s));
          const base = out.split('\n').map((s) => s.trim()).filter((s) => /standard-empty|base-complete/.test(s)).pop();
          const jobs = [];
          if (accept) jobs.push([`C:/home/qianli/bambu-data/snapshots/H2D/${accept}`, 'D:/dev/qianli/bambu-print-reservation/tmp-h2d-latest.jpg']);
          if (base) jobs.push([`C:/home/qianli/bambu-data/snapshots/H2D/${base}`, `D:/dev/qianli/bambu-print-reservation/tmp-h2d-${base}`]);
          let pending = jobs.length;
          if (!pending) { conn.end(); process.exit(0); }
          for (const [r, l] of jobs) {
            sftp.fastGet(r, l, (e3) => { console.log(e3 ? 'FAIL ' + r : 'OK ' + l); if (--pending === 0) { conn.end(); process.exit(0); } });
          }
        });
      }
    );
  });
}).connect({
  host: process.env.DEPLOY_HOST, port: Number(process.env.DEPLOY_PORT || 22),
  username: process.env.DEPLOY_USER, password: process.env.DEPLOY_PASSWORD,
  readyTimeout: 20000, keepaliveInterval: 5000,
});
