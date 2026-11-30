// 临时（服务器端）：C5P 外部闸视觉放行 + 队列动态观察
const path = require('path');
process.chdir('C:/qianli/opt/bambu-print-server');
const fs = require('fs');
const http = require('http');

function postApi(port, token, apiPath, body) {
  return new Promise((resolve) => {
    const data = JSON.stringify(body || {});
    const req = http.request({ host: '127.0.0.1', port, path: apiPath, method: 'POST', headers: { 'Content-Type': 'application/json', 'X-API-Token': token, 'Content-Length': Buffer.byteLength(data) } }, (res) => {
      let s = '';
      res.on('data', (c) => { s += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: s.slice(0, 400) }));
    });
    req.on('error', (e) => resolve({ status: 0, body: e.message }));
    req.write(data);
    req.end();
  });
}

(async () => {
  try {
    const env = fs.readFileSync('C:/qianli/opt/bambu-print-server/.env', 'utf8');
    const port = (env.match(/^PORT=(.+)$/m) || [])[1] || '3000';
    const token = ((env.match(/^API_TOKEN=(.+)$/m) || [])[1] || '').trim();
    const st = JSON.parse(fs.readFileSync('C:/home/qianli/bambu-data/dispatch-state.json', 'utf8'));
    const hold5 = (st.receiptHold || []).find(([k]) => Number(k) === 5);
    console.log('C5P 当前闸:', hold5 ? hold5[1] : '无');
    const r = await postApi(port.trim(), token, '/api/dispatch/external/visual-release', { printerId: 5 });
    console.log('visual-release:', r.status, r.body);
    // 等队列泵动作
    await new Promise((res) => setTimeout(res, 8000));
    const st2 = JSON.parse(fs.readFileSync('C:/home/qianli/bambu-data/dispatch-state.json', 'utf8'));
    console.log('release 后 receiptHold:', JSON.stringify(st2.receiptHold || []), '| queue:', JSON.stringify((st2.queue || []).map((q) => q.recordId)));
  } catch (e) { console.log('ERR', e.message); }
  setTimeout(() => process.exit(0), 1500);
})();
