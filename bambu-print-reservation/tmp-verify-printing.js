// 临时(只读):核验 R20261130-003 是否真在 A1mini 上打(单据状态+机端实时状态+进度)
require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.exec(
    "PORT=$(grep -E '^PORT=' /c/qianli/opt/bambu-print-server/.env | cut -d= -f2 | tr -d '\\r'); PORT=${PORT:-3000}; TOKEN=$(grep -E '^API_TOKEN=' /c/qianli/opt/bambu-print-server/.env | cut -d= -f2 | tr -d '\\r'); echo ===REC===; curl -s http://127.0.0.1:$PORT/api/reservations/R20261130-003 -H \"X-API-Token: $TOKEN\" | node -e \"let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const j=JSON.parse(s);console.log(JSON.stringify({id:j.id,status:j.status,printer:j.printer,fileName:j.fileName,updatedAt:j.updatedAt}));console.log((j.history||[]).map(x=>x.at+' '+x.to+' | '+(x.note||'').slice(0,50)).join('\\n'))})\"; echo ===PRINTER===; curl -s http://127.0.0.1:$PORT/api/printers -H \"X-API-Token: $TOKEN\" | node -e \"let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const j=JSON.parse(s);const arr=Array.isArray(j)?j:(j.printers||[]);const p=arr.find(x=>(x.name||x.id)==='A1mini')||{};console.log(JSON.stringify({name:p.name,status:p.status,gcodeState:p.gcodeState,job:p.currentJob,subtask:p.subtaskName,layer:p.layerNum+'/'+p.totalLayers,progress:p.progress,remainMin:p.remainingMinutes,nozzle:p.nozzleTemp+'/'+p.nozzleTargetTemp,bed:p.bedTemp+'/'+p.bedTargetTemp,printError:p.printError,spdMag:p.spdMag}))})\"",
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
