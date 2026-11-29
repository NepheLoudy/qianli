// 临时：003 取件提醒取证运行器（facts + 日志 + 最新帧拉回）
require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.sftp((err, sftp) => {
    if (err) { console.error(err.message); process.exit(1); }
    sftp.fastPut('D:/dev/qianli/bambu-print-reservation/tmp-h2d-reminder-facts.js', 'C:/qianli/opt/bambu-print-server/tmp-h2dfacts.js', (e1) => {
      if (e1) { console.error('put', e1.message); process.exit(1); }
      conn.exec("cd /c/qianli/opt/bambu-print-server && node ./tmp-h2dfacts.js 2>&1 | grep -E '^REC|^  HIST|^RECEIPT|^H2D|^ERR'; echo ===LOG===; grep -E 'R20261129-003|H2D.*(复查|有件|板空|放行|完成)' ~/.pm2/logs/bambu-print-server-out.log | tail -18; echo ===SNAP===; ls -t --time-style='+%F %T' -l /c/home/qianli/bambu-data/snapshots/H2D/ | head -4", (e2, stream) => {
        if (e2) { console.error('exec', e2.message); process.exit(1); }
        let out = '';
        stream.on('data', (d) => { out += d.toString(); });
        stream.on('close', () => {
          console.log(out.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').trim());
          const m = out.split('\n').map((s) => s.trim()).filter((s) => /\.jpg$/.test(s) && /H2D/.test(s)).slice(0, 1);
          const pull = [];
          // 最新 accept 帧
          const lines = out.split('\n').map((s) => s.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').trim());
          const snapLine = lines.find((s) => /^-rw/.test(s) && /accept-/.test(s));
          if (snapLine) {
            const fn = snapLine.split(/\s+/).pop();
            pull.push([`C:/home/qianli/bambu-data/snapshots/H2D/${fn}`, 'D:/dev/qianli/bambu-print-reservation/tmp-h2d-remind-frame.jpg']);
          }
          let pending = pull.length;
          if (!pending) { conn.end(); process.exit(0); }
          for (const [r, l] of pull) {
            sftp.fastGet(r, l, (e3) => { console.log(e3 ? 'pull FAIL ' + e3.message : '已拉回 ' + l); if (--pending === 0) { conn.end(); process.exit(0); } });
          }
        });
      });
    });
  });
}).connect({
  host: process.env.DEPLOY_HOST, port: Number(process.env.DEPLOY_PORT || 22),
  username: process.env.DEPLOY_USER, password: process.env.DEPLOY_PASSWORD,
  readyTimeout: 20000, keepaliveInterval: 5000,
});
