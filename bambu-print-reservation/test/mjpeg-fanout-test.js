/**
 * 闪铸 MJPEG 共享上游 fan-out 纯逻辑单测（v194，不连打印机/不开 HTTP 端口/不 spawn ffmpeg）：
 *   · 会话状态机（routes/printers.js createMjpegHub，建连/开关流全注入）：
 *     多订阅者共享一条上游 / 单订阅者断开不拖累他人与上游 / 上游断开全员结束（未发头 502、
 *     已发头 end）/ 背压只丢拥塞者的帧（不 pause 上游、不拖快下游）/ 保活窗口（末位断开
 *     窗口内不关流，窗口过才关）/ 重连指数退避（不紧循环、连上清零、超次放弃并关流）/
 *     退避等待中的订阅者不绕过退避另开连接、放弃时不挂死收 502。
 *   · 拍照侧（cameraSnapshots）：闪铸改走本地代理的 URL/鉴权头拼装、缺 token/缺 id
 *     fail-closed（不 spawn ffmpeg）、-headers 必须在 -i 前、RTSP 分支参数不回归。
 *   · 静态锚：visual-chain.js 快照调用链透传 id、路由侧共享会话接线、绝不 pause 上游。
 * 用法：node test/mjpeg-fanout-test.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

// 隔离（必须在 require 前设置，对齐 route-shadow-test 口径）：机队零台（manager require 即
// init()——不置空会真连生产打印机）、动态广场写表禁用、端口与令牌定值
process.env.PLAZA_BITABLE_TABLE_ID = '';
process.env.PRINTER_HOSTS = '';
process.env.PRINTER_ACCESS_CODES = '';
process.env.PRINTER_SERIALS = '';
process.env.PRINTER_NAMES = '';
process.env.PRINTER_MODELS = '';
process.env.PORT = '3001';
process.env.API_TOKEN = 'unit-test-token';

const { createMjpegHub } = require('../src/routes/printers')._test;
const { flashforgeSnapInput, buildFrameArgs } = require('../src/services/cameraSnapshots')._test;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failures = 0;
async function check(name, fn) {
  try {
    await fn();
    console.log(`✓ ${name}`);
  } catch (err) {
    failures++;
    console.error(`✗ ${name} — ${err.message}`);
  }
}

// ---------- 测试基座：可控建连器（记录每次建连，句柄可 open/push/drop） ----------
function makeHub(over = {}) {
  const stream = { opens: 0, closes: 0 };
  const connLog = [];
  const connect = (h) => {
    const conn = {
      handlers: h, destroyed: false,
      destroy() { conn.destroyed = true; },
      open(ct) { h.onOpen(ct); },
      push(chunk) { h.onData(chunk); },
      drop(err) { h.onDrop(err); },
    };
    connLog.push(conn);
    return conn;
  };
  const hub = createMjpegHub({
    pid: 1, name: '闪铸测试机', connect,
    startStream: async () => { stream.opens += 1; },
    stopStream: async () => { stream.closes += 1; },
    keepAliveMs: 60, warmupMs: 5,
    reconnectBaseMs: 5, reconnectMaxMs: 50, reconnectMaxAttempts: 3,
    ...over,
  });
  return { hub, stream, connLog };
}

// ---------- 测试基座：迷你 ServerResponse（hub 只用 write/setHeader/status/json/end/on） ----------
function fakeRes({ capacity = Infinity } = {}) {
  const res = {
    headersSent: false, statusCode: 200, ended: false, closed: false,
    chunks: [], jsonBody: null, pending: 0,
    drainCbs: [], closeCbs: [],
    setHeader() { /* 头内容不参与断言 */ },
    status(code) { res.statusCode = code; return res; },
    json(body) { res.jsonBody = body; res.finish(); return res; },
    write(chunk) {
      res.headersSent = true;
      res.chunks.push(chunk);
      res.pending += 1;
      return res.pending < capacity; // 达容量即返回 false → hub 置 throttled 丢帧
    },
    end() { res.finish(); return res; },
    finish() {
      if (res.ended) return;
      res.ended = true;
      if (!res.closed) { res.closed = true; res.closeCbs.forEach((cb) => cb()); }
    },
    on(ev, cb) {
      if (ev === 'drain') res.drainCbs.push(cb);
      if (ev === 'close') res.closeCbs.push(cb);
      return res;
    },
    drain() { res.pending = 0; res.drainCbs.forEach((cb) => cb()); },
    emitClose() { if (!res.closed) { res.closed = true; res.closeCbs.forEach((cb) => cb()); } }, // 客户端中途断开
  };
  return res;
}

(async () => {
  console.log('== 闪铸 MJPEG 共享上游 fan-out（v194）==');

  await check('多订阅者共享同一条上游（一次建连 + 一次开流，不重复占 8080 名额）', async () => {
    const { hub, connLog, stream } = makeHub();
    await hub.open();
    const a = fakeRes(), b = fakeRes();
    assert.strictEqual(hub.subscribe(a), true);
    assert.strictEqual(hub.subscribe(b), true);
    connLog[0].open('multipart/x-mixed-replace; boundary=frame');
    connLog[0].push(Buffer.from('f1'));
    connLog[0].push(Buffer.from('f2'));
    assert.strictEqual(connLog.length, 1, '两个订阅者必须共用一次建连（固件仅容一个客户端）');
    assert.strictEqual(a.chunks.length, 2);
    assert.strictEqual(b.chunks.length, 2);
    assert.ok(a.headersSent && b.headersSent, '两端都要发过头');
    assert.strictEqual(stream.opens, 1, '会话冷启只开一次流');
  });

  await check('单订阅者断开：他人照常收帧，上游不动、不关流、不重连', async () => {
    const { hub, connLog, stream } = makeHub();
    await hub.open();
    const a = fakeRes(), b = fakeRes();
    hub.subscribe(a); hub.subscribe(b);
    connLog[0].open(null);
    connLog[0].push(Buffer.from('f1'));
    a.emitClose(); // 客户端中途断开（录像段间隙的 ffmpeg 退出即此形态）
    connLog[0].push(Buffer.from('f2'));
    assert.strictEqual(a.chunks.length, 1, '断开者不再收帧');
    assert.strictEqual(b.chunks.length, 2, '在连者不受影响');
    assert.strictEqual(connLog.length, 1, '不得重建上游');
    assert.ok(!connLog[0].destroyed, '仍有订阅者在看，上游连接保持');
    assert.strictEqual(stream.closes, 0, '不得关相机流');
  });

  await check('上游断开：全员被结束——已发头者 end、后挂未发头者 502 带错误信息，不挂死', async () => {
    const { hub, connLog } = makeHub();
    await hub.open();
    const a = fakeRes();
    hub.subscribe(a);
    connLog[0].open('multipart/x-mixed-replace; boundary=frame');
    connLog[0].push(Buffer.from('f1'));
    assert.strictEqual(a.chunks.length, 1);
    const b = fakeRes();
    hub.subscribe(b); // 后挂者：还没收到数据=未发头
    connLog[0].drop(new Error('connection reset'));
    assert.ok(a.ended, '已发头者收到结束');
    assert.strictEqual(a.jsonBody, null, '已发头者不得改回 502（语义与改造前一致）');
    assert.strictEqual(a.statusCode, 200);
    assert.ok(b.ended, '未发头者也要被结束——不能挂死');
    assert.strictEqual(b.statusCode, 502);
    assert.ok(/connection reset/.test(b.jsonBody.error), '502 须带上游错误信息（沿旧文案口径）');
    await sleep(12); // 退避起步 5ms——保活期内自动重连（0 订阅者也为下一位预热）
    assert.strictEqual(connLog.length, 2, '断开后按退避自动重连');
  });

  await check('背压丢帧只影响拥塞下游：慢者丢帧、快者全收、上游不被拖（无 pause/无毁连）', async () => {
    const { hub, connLog } = makeHub();
    await hub.open();
    connLog[0].open(null);
    const slow = fakeRes({ capacity: 1 });
    const fast = fakeRes();
    hub.subscribe(slow); hub.subscribe(fast);
    for (let i = 0; i < 5; i++) connLog[0].push(Buffer.from(`f${i}`));
    assert.strictEqual(slow.chunks.length, 1, '拥塞者只收到首帧（后续帧丢弃，等 drain）');
    assert.strictEqual(fast.chunks.length, 5, '快者必须全收——慢者不得拖累他人（录像 F 校准节拍保护）');
    assert.ok(!connLog[0].destroyed, '背压不得毁上游');
    slow.drain(); // 拥塞恢复
    connLog[0].push(Buffer.from('f9'));
    assert.strictEqual(slow.chunks.length, 2, 'drain 后恢复收帧');
    assert.strictEqual(fast.chunks.length, 6);
  });

  await check('保活窗口：末位订阅者断开不立即关流（录像段间 5s 间隙不再误关），窗口过后才关', async () => {
    const { hub, stream, connLog } = makeHub(); // keepAliveMs=60
    await hub.open();
    const a = fakeRes();
    hub.subscribe(a);
    connLog[0].open(null);
    a.emitClose();
    assert.strictEqual(stream.closes, 0, '窗口内不得关流');
    assert.ok(!connLog[0].destroyed, '窗口内上游保持（下一位订阅者即挂即得帧）');
    await sleep(110);
    assert.strictEqual(stream.closes, 1, '窗口过后关流');
    assert.ok(connLog[0].destroyed, '窗口过后上游销毁');
    assert.ok(hub.dead, '会话整体拆除');
  });

  await check('保活窗口内新订阅者续命：取消倒计时；末位再断重新起表', async () => {
    const { hub, stream } = makeHub();
    await hub.open();
    const a = fakeRes();
    hub.subscribe(a);
    a.emitClose();
    await sleep(30); // 窗口过半（60ms 窗口）
    const b = fakeRes();
    hub.subscribe(b);
    assert.strictEqual(stream.closes, 0, '续命成功——倒计时已取消');
    b.emitClose();
    await sleep(110); // 重新起表的窗口也该到期
    assert.strictEqual(stream.closes, 1);
  });

  await check('重连退避：断开当下不紧循环；指数间隔逐次翻倍；超上限放弃并关流（防 v192 式重轰）', async () => {
    const { hub, connLog, stream } = makeHub({ keepAliveMs: 500 }); // 拉长保活——让「放弃」先于「保活到期」发生，测路径不飘
    await hub.open();
    connLog[0].open(null);
    connLog[0].drop(new Error('boom1'));
    assert.strictEqual(connLog.length, 1, '断开当下不得同步重连（紧循环=持续加害）');
    assert.strictEqual(hub.reconnectAttempt, 1);
    await sleep(12);
    assert.strictEqual(connLog.length, 2, '退避后第 1 次重连（起步 5ms）');
    connLog[1].drop(new Error('boom2'));
    await sleep(20);
    assert.strictEqual(connLog.length, 3, '第 2 次重连（间隔翻倍 10ms）');
    connLog[2].drop(new Error('boom3'));
    await sleep(30);
    assert.strictEqual(connLog.length, 4, '第 3 次重连（间隔再翻 20ms）');
    assert.strictEqual(stream.closes, 0, '放弃前不得关流（此刻仍是保活期内的自愈重连）');
    connLog[3].drop(new Error('boom4'));
    assert.strictEqual(connLog.length, 4, '超次数上限后不得再轰（第 4 次重连被拒）');
    assert.strictEqual(stream.closes, 1, '放弃即整会话拆除（关流）');
    assert.ok(hub.dead);
  });

  await check('重连成功即清退避计数（下次断开从头起退），新订阅者热挂即收帧', async () => {
    const { hub, connLog } = makeHub();
    await hub.open();
    connLog[0].open(null);
    connLog[0].drop(new Error('x'));
    await sleep(12);
    connLog[1].open(null); // 第 1 次重连成功
    assert.strictEqual(hub.reconnectAttempt, 0, '连上即清零');
    connLog[1].drop(new Error('y'));
    assert.strictEqual(hub.reconnectAttempt, 1, '清零后重新从 1 起算（不累计上轮失败）');
    assert.ok(!hub.dead);
    await sleep(12);
    connLog[2].open('multipart/x-mixed-replace; boundary=frame');
    const a = fakeRes();
    hub.subscribe(a); // 会话在链——热挂
    connLog[2].push(Buffer.from('f'));
    assert.strictEqual(a.chunks.length, 1, '重连成功后热挂订阅者立即收帧');
    assert.ok(a.headersSent);
  });

  await check('退避等待中的订阅者：不绕过退避另开连接；等得到则收帧，等不到（超次放弃）收 502 不挂死', async () => {
    // 情形 A：退避等待等到了重连
    const x = makeHub({ reconnectMaxAttempts: 1 });
    await x.hub.open();
    x.connLog[0].open(null);
    x.connLog[0].drop(new Error('down'));
    const waiter = fakeRes();
    x.hub.subscribe(waiter); // 退避中挂入
    assert.strictEqual(x.connLog.length, 1, '新订阅者不得绕过退避另建连接（名额只有一条）');
    await sleep(12); // 第 1 次重连发生
    assert.ok(!waiter.ended, '等待期不得被挂死或提前拒绝');
    x.connLog[1].open(null);
    x.connLog[1].push(Buffer.from('f'));
    assert.strictEqual(waiter.chunks.length, 1, '重连成功即得帧');
    // 情形 B：等不到——超次放弃时订阅者被 502 结束
    const y = makeHub({ reconnectMaxAttempts: 1 });
    await y.hub.open();
    y.connLog[0].open(null);
    y.connLog[0].drop(new Error('down'));
    await sleep(12); // 第 1 次（也是最后一次）重连
    const waiter2 = fakeRes();
    y.hub.subscribe(waiter2);
    y.connLog[1].drop(new Error('still down')); // 第 2 次失败 > 上限 1 → 放弃
    assert.ok(waiter2.ended, '等待者不得挂死');
    assert.strictEqual(waiter2.statusCode, 502);
    assert.ok(/still down/.test(waiter2.jsonBody.error), '502 须带当次上游错误（放弃原因由会话关闭日志补足可观测）');
    assert.strictEqual(y.stream.closes, 1, '放弃即关流');
  });

  // ---------- 拍照侧（cameraSnapshots 闪铸分支走本地代理） ----------
  await check('闪铸拍照 URL 拼装：本地代理端点 + X-API-Token 头（CRLF 行）', () => {
    const { url, headers } = flashforgeSnapInput({ id: 9, name: 'A5P', host: '192.168.2.9', camera: 'mjpeg', brand: 'flashforge' });
    assert.strictEqual(url, 'http://127.0.0.1:3001/api/printers/9/camera/mjpeg', '必须走本地代理（不再直连 8080 互抢名额）');
    assert.strictEqual(headers, 'X-API-Token: unit-test-token\r\n', 'ffmpeg HTTP 头须 -headers + CRLF 行');
  });

  await check('拍照侧 fail-closed：缺 API_TOKEN / 缺 printer.id 直接抛错（不 spawn ffmpeg 白等超时）', () => {
    const saved = process.env.API_TOKEN;
    process.env.API_TOKEN = '';
    try {
      assert.throws(() => flashforgeSnapInput({ id: 9 }), /API_TOKEN/, '缺 token 必须在构造输入时就抛错');
    } finally {
      process.env.API_TOKEN = saved;
    }
    assert.throws(() => flashforgeSnapInput({ name: 'x', host: '1.2.3.4' }), /printer\.id/, '缺 id 必须抛错');
  });

  await check('ffmpeg 参数：-headers 在 -i 前；闪铸 http 输入不带 rtsp_transport；RTSP 分支前缀不回归', () => {
    const args = buildFrameArgs(['http://127.0.0.1:3001/api/printers/9/camera/mjpeg'], 'C:/out.jpg', false, 'X-API-Token: unit-test-token\r\n');
    const iHead = args.indexOf('-headers');
    const iIn = args.indexOf('-i');
    assert.ok(iHead >= 0 && iHead < iIn, '-headers 是输入选项，必须在 -i 前（本参数组中位于首位）');
    assert.strictEqual(args[iHead + 1], 'X-API-Token: unit-test-token\r\n');
    assert.ok(!args.includes('-rtsp_transport'), '闪铸 http 输入不得带 rtsp_transport');
    assert.strictEqual(args[args.length - 1], 'C:/out.jpg');
    assert.ok(args.includes('-frames:v') && args.includes('-q:v'), '抽帧参数不回归');
    const rtspArgs = buildFrameArgs(['rtsps://x/y'], 'o.jpg', true, '');
    assert.deepStrictEqual(rtspArgs.slice(0, 2), ['-rtsp_transport', 'tcp'], 'RTSP 分支前缀不回归');
    assert.ok(!rtspArgs.includes('-headers'), '无头输入不得混入 -headers');
  });

  await check('v235 persistent 会话（Creator 5）：无订阅者过了保活窗口也不拆上游/不关流（防断开挂死相机）', async () => {
    const { hub, connLog, stream } = makeHub({ persistent: true, keepAliveMs: 20 });
    await hub.open();
    const a = fakeRes();
    hub.subscribe(a);
    connLog[0].open('multipart/x-mixed-replace; boundary=frame');
    connLog[0].push(Buffer.from('f1'));
    assert.strictEqual(a.chunks.length, 1);
    a.emitClose(); // 快照/观看断开
    await sleep(80); // 超过 keepAliveMs
    assert.ok(!connLog[0].destroyed, 'persistent 上游不得被保活 teardown 销毁');
    assert.strictEqual(stream.closes, 0, '不得调用 stopStream');
    assert.strictEqual(connLog.length, 1, '不因无订阅者重建/销毁上游');
  });

  // ---------- 静态锚（接线与回归防线） ----------
  await check('静态锚：调用链透传 id + 路由共享会话接线 + 绝不 pause 上游 + 旧计数表清干净', () => {
    const chain = fs.readFileSync(path.join(__dirname, '../src/services/dispatch/visual-chain.js'), 'utf8');
    assert.ok(/\{ id: fleet\.id, name: printerName,/.test(chain), '_snapWithLight 快照入参必须带 id（代理 URL 依赖，缺则 fail-closed 拒拍）');
    const src = fs.readFileSync(path.join(__dirname, '../src/routes/printers.js'), 'utf8');
    assert.ok(src.includes('createMjpegHub'), '共享会话工厂必须在位');
    assert.ok(/brand === 'flashforge'[\s\S]{0,300}?subscribeMjpeg\(p, res\)/.test(src), '闪铸分支必须走共享会话订阅');
    assert.ok(src.includes('MJPEG_KEEPALIVE_MS'), '保活窗口常量必须在位（env 可调）');
    assert.ok(src.includes('MJPEG_RECONNECT_MAX_ATTEMPTS'), '重连上限常量必须在位（防重轰）');
    assert.ok(src.includes('画面拉流失败（'), '502 错误文案口径保留');
    assert.ok(!/\.pause\(\)/.test(src), '共享层绝不 pause 上游（慢下游只丢自己的帧——保护录像 F 校准节拍）');
    assert.ok(!src.includes('mjpegViewers'), '旧观看计数表必须清干净（已被共享会话替代）');
    const snaps = fs.readFileSync(path.join(__dirname, '../src/services/cameraSnapshots.js'), 'utf8');
    assert.ok(!/getCameraUrl|:8080\/\?action=stream/.test(snaps), '拍照侧不得再直连 8080（v194 起走本地代理）');
  });

  console.log(failures === 0 ? '\n全部通过' : `\n${failures} 项失败`);
  process.exit(failures === 0 ? 0 : 1);
})();
