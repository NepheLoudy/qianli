// 临时（服务器端）：001 指定 A5P 审批放行（dispatch.assignedPrinter 正确形态）
const path = require('path');
process.chdir('C:/qianli/opt/bambu-print-server');
const fs = require('fs');
const http = require('http');

function postApi(port, token, apiPath, body) {
  return new Promise((resolve) => {
    const data = JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, path: apiPath, method: 'POST', headers: { 'Content-Type': 'application/json', 'X-API-Token': token, 'Content-Length': Buffer.byteLength(data) } }, (res) => {
      let s = '';
      res.on('data', (c) => { s += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: s.slice(0, 350) }));
    });
    req.on('error', (e) => resolve({ status: 0, body: e.message }));
    req.write(data);
    req.end();
  });
}

(async () => {
  try {
    const env = fs.readFileSync('C:/qianli/opt/bambu-print-server/.env', 'utf8');
    const port = ((env.match(/^PORT=(.+)$/m) || [])[1] || '3000').trim();
    const token = ((env.match(/^API_TOKEN=(.+)$/m) || [])[1] || '').trim();
    const r = await postApi(port, token, '/api/reservations/R20261201-001/approve', {
      comment: '人工指定同型号机（切片内嵌 Adventurer 5M Pro = 在册 AD5M Pro 全名形态）',
      dispatch: { assignedPrinter: '闪铸A5P' },
    });
    console.log('审批:', r.status, r.body);
    await new Promise((res) => setTimeout(res, 10000));
    const d = JSON.parse(fs.readFileSync('C:/home/qianli/bambu-data/reservations.json', 'utf8'));
    const rec = d.records.find((x) => x.id === 'R20261201-001');
    console.log('001 状态:', rec.status, '| 机:', rec.printer || rec.assignedPrinter || '-');
  } catch (e) { console.log('ERR', e.message); }
  setTimeout(() => process.exit(0), 1500);
})();
