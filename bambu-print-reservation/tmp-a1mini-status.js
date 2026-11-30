// 临时(只读):查服务器上 A1mini 当前状态 + AMS 槽位(确认空闲/TPU 在槽)
require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.exec(
    "PORT=$(grep -E '^PORT=' /c/qianli/opt/bambu-print-server/.env | cut -d= -f2 | tr -d '\\r'); PORT=${PORT:-3000}; TOKEN=$(grep -E '^API_TOKEN=' /c/qianli/opt/bambu-print-server/.env | cut -d= -f2 | tr -d '\\r'); curl -s http://127.0.0.1:$PORT/api/printers -H \"X-API-Token: $TOKEN\" | node -e \"let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{const j=JSON.parse(s);const arr=Array.isArray(j)?j:(j.printers||[]);for(const p of arr){const n=p.name||p.id;const st=p.status||p.state||'?';console.log(n,'|',st,'|',JSON.stringify(p.ams||p.trays||'-').slice(0,300));}}catch(e){console.log('RAW:',s.slice(0,600))}})\"",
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
