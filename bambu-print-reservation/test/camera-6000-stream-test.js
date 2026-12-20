/**
 * 拓竹 6000 JPEG 帧流通道单测（v194，2026-12-20）
 *
 * 背景（生产实证 12-20）：P1S 录像段超时 50 次（占全队挂死绝大多数）——
 *   根因：`tls.connect({ timeout })` 的 timeout 选项**只覆盖连接建立阶段**，连上之后
 *   不再自动发 'timeout' 事件（除非显式 sock.setTimeout）。原实现的 'timeout' 处理器
 *   挂在 socket 上但连上后永不触发 → 机器挂死不报错、不结束 → 代理端点 onError 永不
 *   触发 → HTTP 响应挂着不结束 → 录像 ffmpeg 一直等 → 段看门狗 690s 杀进程。
 *
 * 本测试真起一个本地 TLS 服务器（自签证书），验证：
 *   ①正常出帧：帧能解析出来（onFrame 收到完整 JPEG）
 *   ②服务器连上后沉默：空闲超时必须触发 → fail → onError 被调用（不挂死）
 *   ③中途断连：onError 必须被调用（'close' 兜底）
 *
 * 用法：node test/camera-6000-stream-test.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const tls = require('tls');
const { execFileSync } = require('child_process');

// 隔离环境（必须在 require 打印机模块前设置）
process.env.PRINTER_HOSTS = '';
process.env.PRINTER_ACCESS_CODES = '';
process.env.PRINTER_SERIALS = '';
process.env.PRINTER_NAMES = '';
process.env.PRINTER_MODELS = '';
process.env.API_TOKEN = 'unit-test-token';
process.env.PORT = '3001';

const PrinterClient = require('../src/printer/client');

let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    fn();
    passed++;
    console.log(`✓ ${name}`);
  } catch (err) {
    failed++;
    console.error(`✗ ${name} — ${err.message}`);
  }
}
async function checkAsync(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`✓ ${name}`);
  } catch (err) {
    failed++;
    console.error(`✗ ${name} — ${err.message}`);
  }
}

/** 自签证书（测试用，临时目录） */
function makeSelfSignedCert(dir) {
  const keyPath = path.join(dir, 'k.pem');
  const certPath = path.join(dir, 'c.pem');
  // openssl 不一定可用；用 Node 内置 crypto 生成自签 X.509 不便——退化为明文 TLS 不行，
  // 所以这里用 openssl（Windows git-bash 通常带 openssl；缺失则跳过 TLS 用例）
  try {
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
      '-keyout', keyPath, '-out', certPath, '-days', '1',
      '-subj', '/CN=localhost',
    ], { stdio: 'ignore' });
    return { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) };
  } catch {
    return null;
  }
}

/**
 * 构造一台指向本地 TLS 服务器的假打印机（客户端硬编码 6000 端口，测试服务器须占该端口）
 *
 * ⚠ v194 测试坑：`CAMERA_IDLE_TIMEOUT_MS` 是**运行时**读的（secureConnect 回调里），
 *   所以 env 必须保持到**连接建立之后**——早先的实现在构造完 client 就立刻还原 env，
 *   回调执行时读到的已是默认值 30s，测试用 800ms 阈值根本等不到 → 假失败。
 *   故此处不还原，由调用方在用例结束后自行清理。
 */
function makeClient(port, idleTimeoutMs) {
  if (idleTimeoutMs != null) process.env.CAMERA_IDLE_TIMEOUT_MS = String(idleTimeoutMs);
  const c = new PrinterClient({
    id: 99, name: '测试P1S', model: 'P1S', host: '127.0.0.1',
    accessCode: 'testcode', serial: '',
  });
  return c;
}

/** 在 6000 端口起 TLS 服务器（客户端写死 port:6000；用 127.0.0.1 避免占用局域网） */
async function listen6000(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(6000, '127.0.0.1', resolve);
  });
}

/** 关服务器并等端口真正释放（server.close() 是异步的——立即重listen 会 EADDRINUSE） */
async function closeServer(server) {
  await new Promise((resolve) => server.close(() => resolve()));
  // 再等一拍：让底层 socket 完全释放
  await new Promise((r) => setTimeout(r, 100));
}

/** 最小 JPEG（SOI+EOI 占位即可——本测试只验帧边界切分，不验图像内容） */
function fakeJpeg(payload) {
  return Buffer.concat([Buffer.from([0xFF, 0xD8]), Buffer.from(payload), Buffer.from([0xFF, 0xD9])]);
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cam6000-'));
  const creds = makeSelfSignedCert(tmp);
  if (!creds) {
    console.log('跳过：环境无 openssl，无法起自签 TLS 服务器');
    console.log(`\n${passed} 项通过，${failed} 项失败`);
    process.exit(failed ? 1 : 0);
  }

  // ---- 场景①：正常出帧 ----
  await checkAsync('6000 正常出帧：帧边界正确切分（onFrame 收到完整 JPEG）', async () => {
    const server = tls.createServer(creds, (sock) => {
      sock.once('data', (auth) => {
        assert.ok(auth.length >= 80, '应收到 80 字节认证包');
        // 发两帧
        for (const p of ['A', 'B']) {
          const jpeg = fakeJpeg(p);
          const head = Buffer.alloc(16);
          head.writeUInt32LE(jpeg.length, 0);
          head.writeUInt32LE(1, 12); // flags=1
          sock.write(Buffer.concat([head, jpeg]));
        }
      });
    });
    await listen6000(server);

    const client = makeClient(6000, 5000);
    const frames = [];
    let done;
    const finished = new Promise((res) => { done = res; });
    client.openCameraJpegStream((jpeg) => {
      frames.push(jpeg);
      if (frames.length >= 2) done();
    }, () => { done(); });

    await Promise.race([finished, new Promise((r) => setTimeout(r, 5000))]);
    server.close();
    assert.ok(frames.length >= 2, `应收到 2 帧，实际 ${frames.length}`);
    assert.ok(frames[0].includes(Buffer.from('A')), '第 1 帧内容应为 A');
    assert.ok(frames[1].includes(Buffer.from('B')), '第 2 帧内容应为 B');
  });

  // ---- 场景②：连上后沉默（挂死）→ 空闲超时必须触发 ----
  await checkAsync('6000 挂死检出：连上后沉默超过空闲阈值 → onError 被调用（不挂死）', async () => {
    const server = tls.createServer(creds, () => { /* 故意沉默：不发任何帧 */ });
    await listen6000(server);

    const client = makeClient(6000, 800); // 800ms 空闲阈值（测试用，生产 30s）
    let err = null;
    const failed = new Promise((res) => {
      client.openCameraJpegStream(() => {}, (e) => { err = e; res(); });
    });
    await Promise.race([failed, new Promise((r) => setTimeout(r, 5000))]);
    server.close();
    assert.ok(err, '挂死必须被检出（onError 被调用）——否则代理端点不收尾、ffmpeg 一直等到段看门狗 690s');
    assert.ok(/挂死|超时/.test(String(err.message)), `错误文案须点明挂死/超时，实际「${err.message}」`);
  });

  // ---- 场景③：中途断连 → onError 必须被调用 ----
  await checkAsync('6000 中途断连：onError 被调用（close 兜底）', async () => {
    const server = tls.createServer(creds, (sock) => {
      sock.once('data', () => { sock.destroy(); }); // 收到认证包立刻断
    });
    await listen6000(server);

    const client = makeClient(6000, 5000);
    let err = null;
    const failed = new Promise((res) => {
      client.openCameraJpegStream(() => {}, (e) => { err = e; res(); });
    });
    await Promise.race([failed, new Promise((r) => setTimeout(r, 5000))]);
    server.close();
    assert.ok(err, '中途断连必须触发 onError（否则连接挂着不收尾）');
  });

  // ---- 静态锚：超时处理器必须在 secureConnect 内（连接建立后生效） ----
  check('静态锚：sock.setTimeout 必须在 secureConnect 内（tls.connect 的 timeout 选项只覆盖建连阶段）', () => {
    const src = fs.readFileSync(path.join(__dirname, '../src/printer/client.js'), 'utf8');
    const i = src.indexOf('openCameraJpegStream');
    assert.ok(i >= 0, 'openCameraJpegStream 必须在位');
    const body = src.slice(i, i + 3000);
    const secIdx = body.indexOf("sock.on('secureConnect'");
    assert.ok(secIdx >= 0, 'secureConnect 处理器必须在位');
    const setTimeoutIdx = body.indexOf('sock.setTimeout(');
    assert.ok(setTimeoutIdx > secIdx, 'sock.setTimeout 必须在 secureConnect 之后调用（连上才设空闲超时）');
    // 旧的 'timeout' 处理器不得留在 socket 级（永不触发的假保护）
    const afterSecure = body.slice(secIdx + 100);
    const outerTimeout = afterSecure.match(/^\s{4}sock\.on\('timeout'/m);
    assert.ok(!outerTimeout, '不得保留 socket 级 timeout 处理器（建连后永不触发——v194 修复的正是它）');
  });

  // ---- 静态锚：帧头异常的 fail 仍在 ----
  check('静态锚：帧头异常（size 越界）必须 fail（不得静默吞）', () => {
    const src = fs.readFileSync(path.join(__dirname, '../src/printer/client.js'), 'utf8');
    const i = src.indexOf('openCameraJpegStream');
    const body = src.slice(i, i + 3000);
    assert.ok(body.includes('帧头异常'), '帧头异常防护必须在位');
  });

  console.log(`\n${passed} 项通过，${failed} 项失败`);
  process.exit(failed ? 1 : 0);
})();
