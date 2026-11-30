// 临时（服务器端）：C5P 基准重采（曼波现场认证板净）→ 外部闸放行 → 005 动态
const path = require('path');
process.chdir('C:/qianli/opt/bambu-print-server');
const fs = require('fs');
const http = require('http');

function callApi(port, token, method, apiPath, body) {
  return new Promise((resolve) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request({ host: '127.0.0.1', port, path: apiPath, method, headers: { 'Content-Type': 'application/json', 'X-API-Token': token, ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => {
      let s = '';
      res.on('data', (c) => { s += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: s.slice(0, 300) }));
    });
    req.on('error', (e) => resolve({ status: 0, body: e.message }));
    if (data) req.write(data);
    req.end();
  });
}

(async () => {
  try {
    const env = fs.readFileSync('C:/qianli/opt/bambu-print-server/.env', 'utf8');
    const port = ((env.match(/^PORT=(.+)$/m) || [])[1] || '3000').trim();
    const token = ((env.match(/^API_TOKEN=(.+)$/m) || [])[1] || '').trim();
    // 1) 重采基准（v155f 生产协议端点）
    const rb = await callApi(port, token, 'POST', '/api/printers/5/empty-baseline', {});
    console.log('基准重采:', rb.status, rb.body.slice(0, 160));
    // 2) 外部闸放行（新基准下应判空）
    const rl = await callApi(port, token, 'POST', '/api/dispatch/external/visual-release', { printerId: 5 });
    console.log('闸放行:', rl.status, rl.body.slice(0, 260));
    // 3) 等 12s 看队列
    await new Promise((r) => setTimeout(r, 12000));
    const st = JSON.parse(fs.readFileSync('C:/home/qianli/bambu-data/dispatch-state.json', 'utf8'));
    console.log('receiptHold:', JSON.stringify(st.receiptHold || []), '| queue:', JSON.stringify((st.queue || []).map((q) => q.recordId)));
    const d = JSON.parse(fs.readFileSync('C:/home/qianli/bambu-data/reservations.json', 'utf8'));
    for (const id of ['R20261129-011', 'R20261130-005']) {
      const r = d.records.find((x) => x.id === id);
      console.log(id, '|', r ? r.status : '?', '|', r ? String((r.history || []).slice(-1).map((h) => h.note || '').join('')).slice(0, 60) : '');
    }
  } catch (e) { console.log('ERR', e.message); }
  setTimeout(() => process.exit(0), 1500);
})();
