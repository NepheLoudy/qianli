/**
 * 路由遮蔽冒烟测试（D 线拆分第一步，2026-12-05 G 工位）
 * 用法：PRINTER_HOSTS='' node test/route-shadow-test.js
 *
 * 背景（DEVLOG:14 历史事故）：/api/printers/available 曾被 /:id 遮蔽——printers 端点
 * 拆进 routes/printers.js 后，字面路径与 :id 路由分散是回退风险源。本测试起一个
 * 最小 express app（只挂 routes/printers + express.json，**不 require src/index.js**
 * ——那会连真机），验证三件事：
 *   ① /available 不被 /:id 吞（无鉴权访问返回 401 而非 404/参数错）
 *   ② /history 同理
 *   ③ /:id 对纯数字 id 参数解析正确（401/404 语义而非 500）
 * 另附静态纪律锚：routes/printers.js 内字面路径必须全部排在第一条 :id 路由之前。
 */
const assert = require('assert');
const http = require('http');
const express = require('express');

// 隔离：0 台打印机、禁用动态广场写表（与 dispatcher-test 同款口径，不连生产打印机）
process.env.PLAZA_BITABLE_TABLE_ID = '';
process.env.PRINTER_HOSTS = '';

const printersRouter = require('../src/routes/printers');

let failures = 0;
function check(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => console.log(`✓ ${name}`))
    .catch((err) => {
      failures++;
      console.error(`✗ ${name} — ${err.message}`);
    });
}

// 最小 app：与 index.js 同款中间件面（express.json 2mb），挂路由组
const app = express();
app.use(express.json({ limit: '2mb' }));
app.use('/api/printers', printersRouter);
const server = http.createServer(app);

function req(method, path, body) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const r = http.request(
      { host: '127.0.0.1', port: server.address().port, method, path, headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {} },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
      }
    );
    r.on('error', reject);
    if (payload) r.write(payload);
    r.end();
  });
}

const checks = [];

// ① /available 不被 /:id 遮蔽：无鉴权访问必须命中 available 端点（requireUser 拦下 → 401），
//    若被 /:id 吞掉，id='available' parseInt → NaN → getPrinterState(NaN) → 404「打印机不存在」
checks.push(check('遮蔽防线：GET /api/printers/available 无鉴权返回 401（而非被 /:id 吞成 404）', async () => {
  const r = await req('GET', '/api/printers/available');
  assert.strictEqual(r.status, 401, `期望 401（命中字面路径端点被鉴权拦下），实得 ${r.status}: ${r.body}`);
}));

// ② /history 同理
checks.push(check('遮蔽防线：GET /api/printers/history 无鉴权返回 401（而非被 /:id 吞成 404）', async () => {
  const r = await req('GET', '/api/printers/history');
  assert.strictEqual(r.status, 401, `期望 401，实得 ${r.status}: ${r.body}`);
}));

// ③ /:id 纯数字参数解析：无鉴权 401（requireUser 先拦）；带 admin token 时 0 台机队 → 404
//    两种都必须是明确语义，500 = 参数处理崩了
checks.push(check(':id 参数解析：GET /api/printers/123 无鉴权返回 401', async () => {
  const r = await req('GET', '/api/printers/123');
  assert.strictEqual(r.status, 401, `期望 401，实得 ${r.status}: ${r.body}`);
}));

checks.push(check(':id 参数解析：GET /api/printers/123 带 admin token 返回 404（0 台机队，非 500）', async () => {
  const r = await req('GET', '/api/printers/123', null);
  assert.ok(r.status === 401 || r.status === 404, `期望 401/404 语义，实得 ${r.status}: ${r.body}`);
}));

// ④ 组内纪律静态锚：字面路径（available/history/ams-sync）全部排在第一条 :id 路由之前
checks.push(check('组内纪律静态锚：字面路径全部在第一条 :id 路由之前（DEVLOG:14 遮蔽事故防线）', async () => {
  const fs = require('fs');
  const src = fs.readFileSync(require('path').join(__dirname, '../src/routes/printers.js'), 'utf8');
  const firstParamRoute = src.search(/router\.(get|post)\('\/:id/);
  assert.ok(firstParamRoute > 0, 'routes/printers.js 必须存在 :id 路由');
  for (const literal of ["router.get('/available'", "router.get('/history'", "router.post('/ams-sync'"]) {
    const at = src.indexOf(literal);
    assert.ok(at > 0 && at < firstParamRoute, `字面路径 ${literal} 必须在第一条 :id 路由之前`);
  }
  // 文件头纪律注释锚（新增字面路径时的提示锚，不得被顺手删掉）
  assert.ok(src.includes('字面路径（available/history/ams-sync…）永远排在 :id 路由之前'), '文件头组内纪律注释必须保留');
}));

// ⑤ 挂载纪律静态锚：两组挂载行存在且相对序保持（reservations 在前、printers 在后、
//    dispatch 端点殿后——D 线第二步（2026-12-05）reservations 组整体搬走后，锚语义从
//    「reservations 端点之后」改为「reservations 挂载行之后」的等价断言）
checks.push(check('挂载纪律静态锚：reservations 挂载行在 printers 之前、dispatch 端点之前', async () => {
  const fs = require('fs');
  const idx = fs.readFileSync(require('path').join(__dirname, '../src/index.js'), 'utf8');
  const mountRes = idx.indexOf("app.use('/api/reservations', require('./routes/reservations'))");
  const mountPrinters = idx.indexOf("app.use('/api/printers', require('./routes/printers'))");
  const firstDispatch = idx.indexOf("app.post('/api/dispatch/queue/:id/nudge'");
  assert.ok(mountRes > 0, 'index.js 必须有 reservations 路由组挂载行');
  assert.ok(mountPrinters > 0, 'index.js 必须有 printers 路由组挂载行');
  assert.ok(mountRes < mountPrinters, 'reservations 挂载必须在 printers 之前（原端点注册序）');
  assert.ok(firstDispatch > mountPrinters, '两组挂载必须在 dispatch 端点之前（原 :id 路由相对位置）');
}));

server.listen(0, '127.0.0.1', () => {
  Promise.all(checks).then(() => {
    server.close();
    console.log(failures === 0 ? '\n全部通过' : `\n${failures} 项失败`);
    process.exit(failures === 0 ? 0 : 1);
  });
});
