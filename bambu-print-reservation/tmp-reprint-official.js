// 临时:撤手工单 R20261130-002 → 正规复刻端点 POST /api/reservations/R20261121-003/reprint → 查状态
require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.exec(
    "PORT=$(grep -E '^PORT=' /c/qianli/opt/bambu-print-server/.env | cut -d= -f2 | tr -d '\\r'); PORT=${PORT:-3000}; TOKEN=$(grep -E '^API_TOKEN=' /c/qianli/opt/bambu-print-server/.env | cut -d= -f2 | tr -d '\\r'); echo ===DELETE-002===; curl -s -X DELETE http://127.0.0.1:$PORT/api/reservations/R20261130-002 -H \"X-API-Token: $TOKEN\"; echo; echo ===REPRINT===; curl -s -X POST http://127.0.0.1:$PORT/api/reservations/R20261121-003/reprint -H \"X-API-Token: $TOKEN\" -H 'Content-Type: application/json' -d '{}' | head -c 600; echo; sleep 4; echo ===STATUS===; curl -s http://127.0.0.1:$PORT/api/reservations/R20261130-003 -H \"X-API-Token: $TOKEN\" | node -e \"let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{const j=JSON.parse(s);console.log(JSON.stringify({id:j.id,status:j.status,applicant:j.applicant,fileName:j.fileName,printer:j.printer||j.assignedPrinter,review:j.review,sourceRecordId:j.sourceRecordId}));const h=(j.history||[]).map(x=>x.to+' | '+(x.note||'').slice(0,60));console.log(h.join('\\n'));}catch(e){console.log('RAW:',s.slice(0,400))}})\"",
    (e2, stream) => {
      if (e2) { console.error(e2.message); process.exit(1); }
      let out = '';
      stream.on('data', (d) => { out += d.toString(); });
      stream.stderr.on('data', (d) => { out += d.toString(); });
      stream.on('close', () => { console.log(out.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').trim()); conn.end(); process.exit(0); });
    }
  );
}).connect({
  host: process.env.DEPLOY_HOST, port: Number(process.env.DEPLOY_PORT || 22),
  username: process.env.DEPLOY_USER, password: process.env.DEPLOY_PASSWORD,
  readyTimeout: 20000, keepaliveInterval: 5000,
});
