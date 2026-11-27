// 直接本地触发 H2D 验收逻辑（不发单，走 API 验证板空判定）
require('dotenv').config({ path: '.env', quiet: true });
const http = require('http');
const token = require('fs').readFileSync('.env', 'utf8').match(/^API_TOKEN=(.+)$/m)[1];
http.get({ host: '192.168.31.57', port: 3001, path: '/api/printers/1/debug', headers: { 'X-API-Token': token } }, (res) => {
  let d = '';
  res.on('data', (c) => { d += c; });
  res.on('end', () => {
    const s = JSON.parse(d).state;
    console.log('H2D 状态:', s.status, '| gcode:', s.gcodeState);
    // 手动跑一次判定：拉最新照判定板面
    const http2 = require('http');
    const req = http2.request({ host: '192.168.31.57', port: 3001, path: '/api/printers/1/empty-baseline', method: 'POST', headers: { 'X-API-Token': token } }, (res2) => {
      let d2 = '';
      res2.on('data', (c) => { d2 += c; });
      res2.on('end', () => {
        console.log('重采基准:', d2.slice(0, 120));
        process.exit(0);
      });
    });
    req.end();
  });
});
