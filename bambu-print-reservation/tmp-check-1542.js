// 临时：15:42 复查轮核查——闸状态 + 重判日志 + 单据历史
require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.exec("node -e \"const st=JSON.parse(require('fs').readFileSync('C:/home/qianli/bambu-data/dispatch-state.json','utf8')); console.log('savedAt:', st.savedAt, '| receiptHold:', JSON.stringify(st.receiptHold), '| visualPending:', Object.keys(st.visualPending||{}).length)\" 2>&1; tail -n 600 /c/home/qianli/.pm2/logs/bambu-print-server-out.log | grep -E '视觉重拍|视觉重判|暗帧' | tail -5; node -e \"const d=JSON.parse(require('fs').readFileSync('C:/home/qianli/bambu-data/reservations.json','utf8')); const r=d.records.find(x=>x.id==='R20261129-003'); for(const h of (r.history||[]).slice(-2)) console.log('HIST', h.at, '|', (h.note||'').slice(0,60))\" 2>&1", (e2, stream) => {
    if (e2) { console.error(e2.message); process.exit(1); }
    let out = '';
    stream.on('data', (d) => { out += d.toString(); });
    stream.on('close', () => { console.log(out.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').trim()); conn.end(); process.exit(0); });
  });
}).connect({
  host: process.env.DEPLOY_HOST, port: Number(process.env.DEPLOY_PORT || 22),
  username: process.env.DEPLOY_USER, password: process.env.DEPLOY_PASSWORD,
  readyTimeout: 20000, keepaliveInterval: 5000,
});
