// 闪铸局域网客户端桩测试（2026-10-14 双品牌纯内网批）：
// mock 全局 fetch 校验 8898 REST 报文形状 + 状态归一化 + 品牌/画面/文件分派纯函数。
// 协议参照：Parallel-7/flashforge-api-docs（AD5M/5M Pro 固件 3.2.7）
// v240 审查修复（架构工位 P1）：冒烟纪律——manager/dispatcher 是模块级单例，不置空机队就会按
// 本机 .env 真连六台生产打印机（同 clientId 互踢生产 MQTT 会话；require 即连打印机坑三踩）。
// 本测试只用 brandOf/cameraKind/brandForFile 三个纯函数，机队清零零影响。
process.env.PRINTER_HOSTS = '';
process.env.PRINTER_ACCESS_CODES = '';
process.env.PRINTER_SERIALS = '';
process.env.PRINTER_NAMES = '';
process.env.PRINTER_MODELS = '';
process.env.QUIET_HOURS_DISABLED = '1';
process.env.VISUAL_ARCHIVE_ENABLED = '0';

const assert = require('assert');
const FlashforgeClient = require('../src/printer/flashforge');
const printerManager = require('../src/printer/manager');
const dispatcher = require('../src/services/dispatcher');

const PRINTER = { id: 9, name: '闪铸测试机', model: 'AD5M Pro', host: '192.168.2.90', serial: 'SN90', accessCode: 'CHK90' };

let passed = 0;
function ok(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => { passed++; console.log(`  ✓ ${name}`); })
    .catch((err) => { console.error(`  ✗ ${name}:`, err.message); process.exitCode = 1; });
}

// ---- fetch mock 基座：按路径挂处理器，记录最近请求 ----
const calls = [];
function mockFetch(routes) {
  global.fetch = async (url, opts = {}) => {
    const path = new URL(url).pathname;
    calls.push({ path, url, opts });
    const handler = routes[path];
    if (!handler) return { ok: false, status: 404, text: async () => 'no route' };
    const [status, body] = Array.isArray(handler) ? handler : [200, handler];
    return { ok: status < 400, status, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) };
  };
}

// 真机 /detail 信封（2026-10-16 A5P 实测 {code:0, detail:{...}}）——v53 桩误用内层直存，
// 漏掉解包 bug（真机上状态/温度/进料口全空）；桩按真机形状建模让解包路径进入回归
const DETAIL_INNER = {
  status: 'printing', printProgress: 0.42, estimatedTime: 1500, printDuration: 3600,
  printFileName: 'benchy.gcode', printLayer: 88, targetPrintLayer: 210,
  platTemp: 61, platTargetTemp: 60, rightTemp: 221, rightTargetTemp: 220, leftTemp: 26, leftTargetTemp: 0,
  cameraStreamUrl: 'http://192.168.2.90:8080/?action=stream', nozzleCnt: 1,
  pid: '36', doorStatus: 'close', lightStatus: 'on', tvoc: 0.08,
  estimatedLeftWeight: 850.5, estimatedRightWeight: 912.3,
  firmwareVersion: '3.2.7', ipAddr: '192.168.2.90', macAddr: 'aa:bb:cc:dd:ee:ff',
};
const DETAIL = { code: 0, detail: DETAIL_INNER };

(async () => {
  console.log('== 闪铸客户端（flashforge.js）==');

  await ok('品牌/画面/文件分派纯函数', () => {
    assert.strictEqual(printerManager.brandOf('AD5M'), 'flashforge');
    assert.strictEqual(printerManager.brandOf('AD5M Pro'), 'flashforge');
    assert.strictEqual(printerManager.brandOf('Creator 5 Pro'), 'flashforge');
    assert.strictEqual(printerManager.brandOf('P1S'), 'bambu');
    assert.strictEqual(printerManager.brandOf('X1 Carbon'), 'bambu');
    assert.strictEqual(printerManager.brandOf('H2D'), 'bambu');
    assert.strictEqual(printerManager.cameraKind({ model: 'AD5M Pro' }), 'mjpeg');
    // 2026-10-17 A1 mini 实机实证：P1/A1=6000 TLS+认证包 JPEG 帧流 → mjpeg 代理
    // （原「p1stream 裸 H.264」假设作废）
    assert.strictEqual(printerManager.cameraKind({ model: 'P1S' }), 'mjpeg');
    assert.strictEqual(printerManager.cameraKind({ model: 'X1C' }), 'rtsp');
    assert.strictEqual(printerManager.cameraKind({ model: 'A1 mini' }), 'mjpeg');
    assert.strictEqual(dispatcher.brandForFile('a.gcode'), 'flashforge');
    assert.strictEqual(dispatcher.brandForFile('b.GX'), 'flashforge');
    assert.strictEqual(dispatcher.brandForFile('c.g'), 'flashforge');
    assert.strictEqual(dispatcher.brandForFile('d.3mf'), 'bambu');
    assert.strictEqual(dispatcher.brandForFile('e.stl'), 'bambu');
  });

  await ok('无凭据 connect 拒绝（fail-closed）', async () => {
    const c = new FlashforgeClient({ ...PRINTER, serial: '', accessCode: '' });
    await assert.rejects(() => c.connect(), /序列号|检查码/);
  });

  await ok('/detail 轮询 → 状态归一（printing→PRINTING，进度/剩余/温度）', async () => {
    mockFetch({ '/detail': DETAIL });
    const c = new FlashforgeClient(PRINTER);
    c.on('connect', () => {});
    await c.connect();
    // pollOnce 首轮是同步发起的，但 fetch 是微任务——等一拍
    await new Promise((r) => setTimeout(r, 20));
    const st = c.getPrintStatus();
    assert.strictEqual(c.connected, true);
    assert.strictEqual(st.gcodeState, 'PRINTING');
    assert.strictEqual(st.rawStatus, 'printing', '机端原始态随状态透出（热修47 取消指纹）');
    assert.strictEqual(st.errorCode, '', '机端故障码透出（热修49 失败重排证据门）');
    assert.strictEqual(st.status, '打印中');
    assert.strictEqual(st.progress, 42);
    assert.strictEqual(st.remainingMinutes, 25); // 1500s → 25min
    assert.strictEqual(st.currentFile, 'benchy.gcode');
    assert.strictEqual(st.nozzleTemp, 221);
    assert.strictEqual(st.bedTemp, 61);
    assert.strictEqual(st.nozzleTargetTemp, 220);
    assert.strictEqual(c.isStateStale(), false);
    await c.disconnect();
  });

  await ok('AMS 归一：双进料口机出左右两条；单口机出「进料口」一条', async () => {
    mockFetch({ '/detail': DETAIL });
    const c = new FlashforgeClient(PRINTER);
    await c.connect();
    await new Promise((r) => setTimeout(r, 20));
    const trays = c.getAmsTrays();
    assert.strictEqual(trays.length, 2);
    assert.strictEqual(trays[0].slot, '左进料口');
    // 2026-10-22 曼波反馈「A5P 没有 AMS」：余量走独立克数字段，不冒充材料类型
    assert.strictEqual(trays[0].type, '', '5M 系无机端料名，type 不得装余量字符串');
    assert.strictEqual(trays[0].remain, 851, '左口余量克数: ' + trays[0].remain);
    assert.strictEqual(trays[0].remainUnit, 'g');
    assert.strictEqual(trays[1].slot, '右进料口');
    assert.strictEqual(trays[1].remain, 912, '右口余量克数: ' + trays[1].remain);
    assert.strictEqual(trays[1].active, true);
    await c.disconnect();
    // v203b：单口机（5M 基础款无 left 字段）→ 单条「右进料口」——槽名固定为物理位（右口），不再随对端口存在性跳变（隔离标记静默失效根因）
    const single = new FlashforgeClient(PRINTER);
    single.state = { ...DETAIL_INNER, leftTemp: null, leftTargetTemp: null, estimatedLeftWeight: null };
    const t1 = single.getAmsTrays();
    assert.strictEqual(t1.length, 1);
    assert.strictEqual(t1[0].slot, '右进料口');
    assert.strictEqual(t1[0].remain, 912);
    // v189（曼波问「你确定 A5P 里装的是 PLA 吗」）：屏幕装载申报字段 left/rightFilamentType
    // 采信进 type——此前该字段根本没读，白白瞎掉闪铸唯一的料型感知通道
    const declared = new FlashforgeClient(PRINTER);
    declared.state = { ...DETAIL_INNER, leftFilamentType: 'PLA', rightFilamentType: 'PETG' };
    const td = declared.getAmsTrays();
    assert.strictEqual(td[0].type, 'PLA', '左口申报料名必须进 type');
    assert.strictEqual(td[1].type, 'PETG', '右口申报料名必须进 type');
    // 未申报（空串）→ type 保持空，不臆造（旧防线：余量字符串绝不冒充料名）
    const undecl = new FlashforgeClient(PRINTER);
    undecl.state = { ...DETAIL_INNER, leftFilamentType: '', rightFilamentType: undefined };
    const tu = undecl.getAmsTrays();
    assert.strictEqual(tu[0].type, '', '未申报=如实空');
    assert.strictEqual(tu[1].type, '', '未申报=如实空');
    // v203（12-23 曼波「a5p 只有一个进料口」实锤）：**不存在的口固件也上报 0**
    // （leftTemp=0 / estimatedLeftWeight=0 是默认值，不是「有值」）——旧判据用 != null
    // → 两个口都判成存在 → 单口机被造出两把料（且特种槽隔离清单按槽名匹配 → 标错口
    // = 真料口仍裸奔）。新判据：温度>0 或 余量>0 或 申报了料型 才有该口。
    const zeroLeft = new FlashforgeClient(PRINTER);
    zeroLeft.state = {
      ...DETAIL_INNER,
      leftTemp: 0, leftTargetTemp: 0, estimatedLeftWeight: 0, leftFilamentType: '',
      rightTemp: 23.65, rightTargetTemp: 0, estimatedRightWeight: 0, rightFilamentType: '',
    };
    const tz = zeroLeft.getAmsTrays();
    assert.strictEqual(tz.length, 1, 'leftTemp=0/weight=0/type 空 → 该口不存在（实测 A5P 形状）：' + JSON.stringify(tz.map((t) => t.slot)));
    assert.strictEqual(tz[0].slot, '右进料口', '单口机槽名落「右进料口」（v203b 稳定名）');
  });

  await ok('cameraUrl：优先 /detail 下发，回退 8080 出厂默认', async () => {
    mockFetch({ '/detail': DETAIL });
    const c = new FlashforgeClient(PRINTER);
    await c.connect();
    await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(c.getCameraUrl(), 'http://192.168.2.90:8080/?action=stream');
    const c2 = new FlashforgeClient(PRINTER); // 无 /detail 数据（未连接）
    assert.strictEqual(c2.getCameraUrl(), 'http://192.168.2.90:8080/?action=stream');
    await c.disconnect();
  });

  await ok('getDeviceInfo：与拓竹同形状（manager.handleStateChange 直调契约）', async () => {
    const c = new FlashforgeClient(PRINTER);
    assert.strictEqual(typeof c.getDeviceInfo, 'function', '缺失会让状态事件整链被 TypeError 吞掉（2026-10-16 真机接入事故）');
    const info = c.getDeviceInfo();
    assert.ok(info && typeof info === 'object', '应返回对象');
    await c.disconnect();
  });

  await ok('暂停/恢复/停止 → /control jobCtl_cmd payload（cmd/args 信封，JSON 字符串化）', async () => {
    mockFetch({ '/detail': DETAIL, '/control': { code: 0, message: 'success' } });
    const c = new FlashforgeClient(PRINTER);
    await c.connect();
    await new Promise((r) => setTimeout(r, 20));
    calls.length = 0;
    await c.pausePrint();
    await c.resumePrint();
    // 桩 /detail 恒 printing → pause 未确认 → **跳过 cancel**（直接 cancel 会触发重打）
    const stopSkip = await c.stopPrint({ pauseConfirmMs: 200, pollMs: 20 });
    assert.strictEqual(stopSkip.cancelSent, false, 'pause 未确认不得发 cancel（防重打）');
    const ctrls = calls.filter((x) => x.path === '/control');
    assert.strictEqual(ctrls.length, 3, 'pause/continue + 停止①pause，无②cancel');
    const bodies = ctrls.map((x) => JSON.parse(x.opts.body));
    bodies.forEach((b) => {
      assert.strictEqual(b.serialNumber, 'SN90');
      assert.strictEqual(b.checkCode, 'CHK90');
      assert.strictEqual(typeof b.payload, 'string', 'payload 必须是 JSON 字符串（协议要求）');
    });
    const payloads = bodies.map((b) => JSON.parse(b.payload));
    // 2026-10-16 协议实锤：信封必须是 {cmd, args}——旧「{jobCtl_cmd:{...}}」形态被固件当
    // 未知命令名静默忽略（仍回 Success，A5P 真机实证按钮点了没反应）
    payloads.forEach((p) => assert.strictEqual(p.cmd, 'jobCtl_cmd', 'cmd/args 信封结构'));
    assert.strictEqual(payloads[0].args.jobID, '');
    assert.strictEqual(payloads[0].args.action, 'pause');
    assert.strictEqual(payloads[1].args.action, 'continue');
    assert.strictEqual(payloads[2].args.action, 'pause', '停止①=暂停');
    await c.disconnect();
  });

  await ok('停止两步式确认（热修45）：pause 经 /detail 确认后再 cancel', async () => {
    // 桩：pause 指令发出后 /detail 翻成 pause 态（模拟固件真停）→ 应确认后发 cancel
    const routes = { '/detail': DETAIL, '/control': { code: 0, message: 'success' } };
    mockFetch(routes);
    const c = new FlashforgeClient(PRINTER);
    await c.connect();
    await new Promise((r) => setTimeout(r, 20));
    const baseFetch = global.fetch;
    global.fetch = async (url, opts = {}) => {
      const res = await baseFetch(url, opts);
      try {
        if (new URL(url).pathname === '/control') {
          // payload 是 JSON 字符串（协议要求），外层 stringify 转义后不能直接 includes
          const payload = String(JSON.parse(opts.body).payload || '');
          if (payload.includes('"action":"pause"')) {
            routes['/detail'] = { code: 0, detail: { ...DETAIL_INNER, status: 'pause' } };
          }
        }
      } catch { /* 翻转失败按未确认路径走 */ }
      return res;
    };
    calls.length = 0;
    const r = await c.stopPrint({ pauseConfirmMs: 3000, pollMs: 30 });
    global.fetch = baseFetch;
    assert.strictEqual(r.pauseConfirmed, true, 'pause 态应被 /detail 回读确认');
    assert.strictEqual(r.cancelSent, true, '确认后发 cancel');
    const ctrls2 = calls.filter((x) => x.path === '/control');
    assert.strictEqual(ctrls2.length, 2, '两步式共两条指令');
    const actions = ctrls2.map((x) => JSON.parse(JSON.parse(x.opts.body).payload).args.action);
    assert.deepStrictEqual(actions, ['pause', 'cancel']);
    await c.disconnect();
  });

  await ok('灯控 → lightControl_cmd open/close（cmd/args 信封）', async () => {
    mockFetch({ '/control': { code: 0 } });
    const c = new FlashforgeClient(PRINTER);
    c.state = DETAIL; c.connected = true; // 跳过 connect 直测指令
    calls.length = 0;
    await c.lightControl(true);
    await c.lightControl(false);
    const payloads = calls.filter((x) => x.path === '/control').map((x) => JSON.parse(JSON.parse(x.opts.body).payload));
    assert.strictEqual(payloads[0].cmd, 'lightControl_cmd');
    assert.strictEqual(payloads[0].args.status, 'open');
    assert.strictEqual(payloads[1].args.status, 'close');
  });

  await ok('清屏弹窗/摄像头流 → stateCtrl_cmd / streamCtrl_cmd（A5P 实证件）', async () => {
    mockFetch({ '/control': { code: 0 } });
    const c = new FlashforgeClient(PRINTER);
    c.state = DETAIL; c.connected = true;
    calls.length = 0;
    await c.clearScreenDialog();
    await c.startCameraStream();
    await c.stopCameraStream();
    const payloads = calls.filter((x) => x.path === '/control').map((x) => JSON.parse(JSON.parse(x.opts.body).payload));
    assert.strictEqual(payloads[0].cmd, 'stateCtrl_cmd');
    assert.strictEqual(payloads[0].args.action, 'setClearPlatform');
    assert.strictEqual(payloads[1].cmd, 'streamCtrl_cmd');
    assert.strictEqual(payloads[1].args.action, 'open');
    assert.strictEqual(payloads[2].cmd, 'streamCtrl_cmd');
    assert.strictEqual(payloads[2].args.action, 'close');
  });

  await ok('uploadBuffer → /uploadGcode multipart（serialNumber/checkCode/fileSize/printNow 头）', async () => {
    mockFetch({ '/uploadGcode': { code: 0, message: 'ok' } });
    const c = new FlashforgeClient(PRINTER);
    const buf = Buffer.from('FAKEGCODE');
    await c.uploadBuffer(buf, 'print_r123.gcode', { printNow: false });
    const call = calls.find((x) => x.path === '/uploadGcode');
    assert.ok(call, '未发出 uploadGcode');
    assert.strictEqual(call.opts.headers.serialNumber, 'SN90');
    assert.strictEqual(call.opts.headers.checkCode, 'CHK90');
    assert.strictEqual(call.opts.headers.fileSize, String(buf.length));
    assert.strictEqual(call.opts.headers.printNow, 'false');
    assert.strictEqual(call.opts.headers.levelingBeforePrint, 'false');
    assert.ok(call.opts.body instanceof FormData, 'multipart FormData');
    assert.ok(call.opts.body.has('gcodeFile'));
  });

  await ok('v206 busy 自愈：uploadGcode code=2 → 自动清屏一次 → 重传成功', async () => {
    // 12-23 C5P 实案：上一单打完的屏幕弹窗挡住下一单上传（code=2 Printer is busy）
    // → 002 三次分发全挂同一前置条件 → 重试耗尽转人工，单白跑
    let uploadCount = 0;
    global.fetch = async (url, opts = {}) => {
      const p = new URL(url).pathname;
      calls.push({ path: p, url, opts });
      if (p === '/uploadGcode') {
        uploadCount++;
        if (uploadCount === 1) return { ok: true, status: 200, text: async () => JSON.stringify({ code: 2, message: 'Printer is busy' }) };
        return { ok: true, status: 200, text: async () => JSON.stringify({ code: 0, message: 'ok' }) };
      }
      if (p === '/control') return { ok: true, status: 200, text: async () => JSON.stringify({ code: 0, message: 'Success' }) };
      return { ok: false, status: 404, text: async () => 'no route' };
    };
    const c = new FlashforgeClient(PRINTER);
    const buf = Buffer.from('FAKEGCODE');
    const r = await c.uploadBuffer(buf, 'print_r999.gcode', { printNow: false });
    assert.strictEqual(uploadCount, 2, 'busy 后应重传一次（共 2 次 uploadGcode）');
    assert.ok(r && Number(r.code) === 0, '重传应成功');
    const ctrl = calls.find((x) => x.path === '/control');
    assert.ok(ctrl, 'busy 后应发清屏指令 /control');
    const body = JSON.parse(ctrl.opts.body);
    const inner = JSON.parse(body.payload); // sendCommand 把 cmd/args 包进 payload 串
    assert.strictEqual(inner.cmd, 'stateCtrl_cmd', '清屏命令名');
    assert.strictEqual(inner.args.action, 'setClearPlatform', '清屏动作');
  });

  await ok('v206 busy 自愈边界：清屏后仍 busy → 报错并保留人工提示（不无限重试）', async () => {
    let uploadCount = 0;
    global.fetch = async (url, opts = {}) => {
      const p = new URL(url).pathname;
      calls.push({ path: p, url, opts });
      if (p === '/uploadGcode') {
        uploadCount++;
        return { ok: true, status: 200, text: async () => JSON.stringify({ code: 2, message: 'Printer is busy' }) };
      }
      if (p === '/control') return { ok: true, status: 200, text: async () => JSON.stringify({ code: 0, message: 'Success' }) };
      return { ok: false, status: 404, text: async () => 'no route' };
    };
    const c = new FlashforgeClient(PRINTER);
    let err = null;
    try { await c.uploadBuffer(Buffer.from('X'), 'print_r998.gcode', { printNow: false }); } catch (e) { err = e; }
    assert.ok(err, '仍 busy 必须抛错');
    assert.ok(/Printer is busy/.test(err.message), '保留 busy 语义：' + err.message);
    assert.strictEqual(uploadCount, 2, '只重试一次，不无限重试');
  });

  await ok('v208 busy 形态必须带 [等弹窗] 标记（清屏 ACK 空转实测——远程清不掉，只能人点屏幕）', async () => {
    // 12-23 C5P 真机取证：setClearPlatform 返 code:0 Success 但弹窗不动，1.5s 后重传
    // 照样 busy（关相机流后同此；printNow=true / jobCtl cancel / 五种 stateCtrl action
    // 全不奏效）——远程清屏是 ACK 空转。busy 不能靠重试自愈，得上报成「等弹窗」形态
    // 让分发层走自动恢复链（机端 FINISH→IDLE = 弹窗被点掉 → 自动恢复分发）。
    let uploadCount = 0;
    global.fetch = async (url, opts = {}) => {
      const p = new URL(url).pathname;
      calls.push({ path: p, url, opts });
      if (p === '/uploadGcode') {
        uploadCount++;
        return { ok: true, status: 200, text: async () => JSON.stringify({ code: 2, message: 'Printer is busy' }) };
      }
      if (p === '/control') return { ok: true, status: 200, text: async () => JSON.stringify({ code: 0, message: 'Success' }) };
      return { ok: false, status: 404, text: async () => 'no route' };
    };
    const c = new FlashforgeClient(PRINTER);
    let err = null;
    try { await c.uploadBuffer(Buffer.from('X'), 'print_r997.gcode', { printNow: false }); } catch (e) { err = e; }
    assert.ok(err, '仍 busy 必须抛错');
    assert.ok(err.message.includes('[等弹窗]'), 'busy 错误必须带 [等弹窗] 标记（下游按标记判定等弹窗形态）：' + err.message);
    assert.strictEqual(uploadCount, 2, '只重试一次');
  });

  await ok('v208 busy 形态：清屏请求自身失败（RST）也仍按等弹窗上报（保守——宁可多等一次人点屏幕）', async () => {
    global.fetch = async (url, opts = {}) => {
      const p = new URL(url).pathname;
      calls.push({ path: p, url, opts });
      if (p === '/uploadGcode') {
        return { ok: true, status: 200, text: async () => JSON.stringify({ code: 2, message: 'Printer is busy' }) };
      }
      if (p === '/control') throw new Error('terminated'); // 清屏通道被掐
      return { ok: false, status: 404, text: async () => 'no route' };
    };
    const c = new FlashforgeClient(PRINTER);
    let err = null;
    try { await c.uploadBuffer(Buffer.from('X'), 'print_r996.gcode', { printNow: false }); } catch (e) { err = e; }
    assert.ok(err, '清屏失败必须抛错');
    assert.ok(err.message.includes('[等弹窗]'), '清屏失败仍带 [等弹窗] 标记：' + err.message);
    assert.ok(err.message.includes('terminated'), '清屏失败原因要如实带出：' + err.message);
  });

  await ok('v208 非 busy 失败码不得带 [等弹窗] 标记（避免把真故障当等弹窗）', async () => {
    global.fetch = async (url, opts = {}) => {
      const p = new URL(url).pathname;
      calls.push({ path: p, url, opts });
      if (p === '/uploadGcode') {
        return { ok: true, status: 200, text: async () => JSON.stringify({ code: 5, message: 'Storage error' }) };
      }
      if (p === '/control') return { ok: true, status: 200, text: async () => JSON.stringify({ code: 0, message: 'Success' }) };
      return { ok: false, status: 404, text: async () => 'no route' };
    };
    const c = new FlashforgeClient(PRINTER);
    let err = null;
    try { await c.uploadBuffer(Buffer.from('X'), 'print_r995.gcode', { printNow: false }); } catch (e) { err = e; }
    assert.ok(err, '非 busy 失败必须抛错');
    assert.ok(!err.message.includes('[等弹窗]'), '非 busy 失败不得带等弹窗标记：' + err.message);
  });

  await ok('v206 非 busy 失败码不得触发清屏（避免掩盖真故障）', async () => {
    let ctrlCount = 0;
    global.fetch = async (url, opts = {}) => {
      const p = new URL(url).pathname;
      calls.push({ path: p, url, opts });
      if (p === '/uploadGcode') return { ok: true, status: 200, text: async () => JSON.stringify({ code: 1, message: 'file too large' }) };
      if (p === '/control') { ctrlCount++; return { ok: true, status: 200, text: async () => JSON.stringify({ code: 0 }) }; }
      return { ok: false, status: 404, text: async () => 'no route' };
    };
    const c = new FlashforgeClient(PRINTER);
    let err = null;
    try { await c.uploadBuffer(Buffer.from('X'), 'print_r997.gcode', { printNow: false }); } catch (e) { err = e; }
    assert.ok(err, '应抛错');
    assert.strictEqual(ctrlCount, 0, '非 busy 失败不得清屏');
  });

  await ok('startFile → /printGcode（fileName + leveling 关）', async () => {
    mockFetch({ '/printGcode': { code: 0 } });
    const c = new FlashforgeClient(PRINTER);
    await c.startFile('print_r123.gcode');
    const call = calls.find((x) => x.path === '/printGcode');
    const body = JSON.parse(call.opts.body);
    assert.strictEqual(body.serialNumber, 'SN90');
    assert.strictEqual(body.fileName, 'print_r123.gcode');
    assert.strictEqual(body.levelingBeforePrint, 'false');
  });

  await ok('gcodeList → gcodeFileList', async () => {
    mockFetch({ '/gcodeList': { code: 0, gcodeFileList: [{ name: 'a.gcode', size: 1 }] } });
    const c = new FlashforgeClient(PRINTER);
    const files = await c.listFiles();
    assert.strictEqual(files.length, 1);
    assert.strictEqual(files[0].name, 'a.gcode');
  });

  await ok('失联判定：无数据=失联；HTTP 失败不抛到引擎（轮询容错）', async () => {
    mockFetch({});
    const c = new FlashforgeClient(PRINTER);
    assert.strictEqual(c.isStateStale(), true);
    await c.connect();
    await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(c.connected, false, '连续失败应保持未连接');
    assert.strictEqual(c.isStateStale(), true);
    await c.disconnect();
  });

  await ok('状态映射全集：非打印态归 IDLE（含取消中——走幽灵收尾=失败重排）', () => {
    const M = FlashforgeClient.STATUS_MAP;
    assert.strictEqual(M.printing, 'PRINTING');
    assert.strictEqual(M.pause, 'PAUSE');
    assert.strictEqual(M.pausing, 'PAUSE');
    assert.strictEqual(M.completed, 'FINISH');
    assert.strictEqual(M.error, 'FAILED');
    // v178 P1（审查工位D）：heating 改映射 PREPARE（准备中）——原 IDLE=「空闲可派单」，
    // startFile 后固件预热窗口可被再次选中（双派对抗）；busy 仍 IDLE（取消链/弹窗链
    // 经过它，v178 记档待真机标定）
    assert.strictEqual(M.heating, 'PREPARE');
    ['ready', 'busy', 'canceling', 'cancel', 'calibrate_doing', 'downloading', 'cloud_slicing', 'sending', 'unzipping']
      .forEach((s) => assert.strictEqual(M[s], 'IDLE', s));
  });

  // ============ v163 B 线机会③：8898 三命令（speed/fan/temp）桩回归 ============

  await ok('setSpeed：超界钳位 + payload 形状 + 回读确认（printerCtl_cmd speed）', async () => {
    mockFetch({ '/detail': { code: 0, detail: { ...DETAIL_INNER, printSpeedAdjust: 150 } }, '/control': { code: 0 } });
    const c = new FlashforgeClient(PRINTER);
    c.state = DETAIL; c.connected = true;
    calls.length = 0;
    const r = await c.setSpeed(200, { pollMs: 10, timeoutMs: 300 });
    assert.strictEqual(r.sent, true);
    assert.strictEqual(r.reflected, true, 'detail 回读 printSpeedAdjust=150 应判已体现');
    assert.strictEqual(r.applied, 150, '请求 200 应钳位到 150（固件上限）');
    assert.strictEqual(r.clamped, true, '钳位必须如实标注（不得静默按 150 假装没钳）');
    const p = JSON.parse(JSON.parse(calls.find((x) => x.path === '/control').opts.body).payload);
    assert.strictEqual(p.cmd, 'printerCtl_cmd');
    assert.strictEqual(p.args.speed, 150, '发出去的必须是钳位后的值');
  });

  await ok('setSpeed 回读不体现 → reflected:false + observed 最后观测值（202 的协议层地基）', async () => {
    mockFetch({ '/detail': { code: 0, detail: { ...DETAIL_INNER, printSpeedAdjust: 100 } }, '/control': { code: 0 } });
    const c = new FlashforgeClient(PRINTER);
    c.state = DETAIL; c.connected = true;
    const r = await c.setSpeed(130, { pollMs: 10, timeoutMs: 60 });
    assert.strictEqual(r.sent, true);
    assert.strictEqual(r.reflected, false, '机端停在 100 ≠ 目标 130，必须如实回 reflected:false');
    assert.strictEqual(r.observed.printSpeedAdjust, 100, '最后观测值透出（真机核验用）');
    assert.ok(/受理≠动作|未体现/.test(r.note), 'note 必须标注受理未确认语义');
  });

  await ok('setFanSpeed kind 归一：opts 占第二参默认 cooling；chamber 不带 coolingFan 键', async () => {
    mockFetch({ '/detail': { code: 0, detail: { ...DETAIL_INNER, coolingFanSpeed: 80, chamberFanSpeed: 60 } }, '/control': { code: 0 } });
    const c = new FlashforgeClient(PRINTER);
    c.state = DETAIL; c.connected = true;
    calls.length = 0;
    // kind 省略：第二参直接是 opts 对象——不归一会把 opts 当 kind 拼成 '[object Object]' 拒单
    const r1 = await c.setFanSpeed(80, { pollMs: 10, timeoutMs: 300 });
    assert.strictEqual(r1.kind, 'cooling', 'kind 省略必须归一为 cooling');
    assert.strictEqual(r1.percent, 80);
    assert.strictEqual(r1.reflected, true, 'coolingFanSpeed=80 回读应确认');
    const p1 = JSON.parse(JSON.parse(calls.find((x) => x.path === '/control').opts.body).payload);
    assert.strictEqual(p1.cmd, 'printerCtl_cmd');
    assert.strictEqual(p1.args.coolingFan, 80);
    assert.strictEqual(p1.args.chamberFan, undefined, 'cooling 档不得带 chamberFan 键（多带键会误关另一风扇）');
    // chamber 档只带 chamberFan
    calls.length = 0;
    const r2 = await c.setFanSpeed(60, 'chamber', { pollMs: 10, timeoutMs: 300 });
    assert.strictEqual(r2.reflected, true, 'chamberFanSpeed=60 回读应确认');
    const p2 = JSON.parse(JSON.parse(calls.find((x) => x.path === '/control').opts.body).payload);
    assert.strictEqual(p2.args.chamberFan, 60);
    assert.strictEqual(p2.args.coolingFan, undefined, 'chamber 档不得带 coolingFan 键');
    // both 两键同值（大小写归一）
    calls.length = 0;
    await c.setFanSpeed(50, 'BOTH', { pollMs: 10, timeoutMs: 60 });
    const p3 = JSON.parse(JSON.parse(calls.find((x) => x.path === '/control').opts.body).payload);
    assert.strictEqual(p3.args.coolingFan, 50);
    assert.strictEqual(p3.args.chamberFan, 50);
  });

  await ok('setTemp：只发传入通道（0=关闭发 -100），回读确认 target', async () => {
    mockFetch({ '/detail': { code: 0, detail: { ...DETAIL_INNER, rightTargetTemp: 220, platTargetTemp: 60 } }, '/control': { code: 0 } });
    const c = new FlashforgeClient(PRINTER);
    c.state = DETAIL; c.connected = true;
    calls.length = 0;
    const r = await c.setTemp(220, 60, { pollMs: 10, timeoutMs: 300 });
    assert.strictEqual(r.reflected, true, 'rightTargetTemp=220 / platTargetTemp=60 回读应确认');
    assert.deepStrictEqual(r.target, { nozzle: 220, bed: 60 });
    const p = JSON.parse(JSON.parse(calls.find((x) => x.path === '/control').opts.body).payload);
    assert.strictEqual(p.cmd, 'temperatureCtl_cmd', '温度走 temperatureCtl_cmd（非 printerCtl_cmd）');
    assert.strictEqual(p.args.rightNozzle, 220);
    assert.strictEqual(p.args.platform, 60);
    // 关闭喷嘴：0 → rightNozzle:-100；未传 bed 不带 platform 键（发 0 会误关热床）
    calls.length = 0;
    const r2 = await c.setTemp(0, null, { pollMs: 10, timeoutMs: 60 });
    assert.deepStrictEqual(r2.target, { nozzle: 0, bed: null });
    const p2 = JSON.parse(JSON.parse(calls.find((x) => x.path === '/control').opts.body).payload);
    assert.strictEqual(p2.args.rightNozzle, -100, '0=关闭，协议值是 -100');
    assert.strictEqual(p2.args.platform, undefined, '未传 bed 不得带 platform 键');
    // 至少一项校验
    await assert.rejects(() => c.setTemp(null, null, { pollMs: 10, timeoutMs: 10 }), /至少一个/);
  });

  await ok('静态锚：202 语义三端点 / 半死标接线 / 基准防呆 / 死链退役（v163 B 线工位）', () => {
    const fs = require('fs');
    const path = require('path');
    const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    const routes = read('src/routes/printers.js');
    const managerSrc = read('src/printer/manager.js');
    const clientSrc = read('src/printer/client.js');
    const ffSrc = read('src/printer/flashforge.js');
    const statusSrc = read('public/status.html');
    // ① ff 三端点：reflected:false → HTTP 202（受理未确认不得当成功）各一处
    assert.strictEqual((routes.match(/out\.reflected \? 200 : 202/g) || []).length, 3,
      'ff 三端点必须各保留一处 out.reflected ? 200 : 202');
    // ② P1-7 基准采集防呆：判定有件 409 拒采 + force 强制口
    const base = routes.slice(routes.indexOf("router.post('/:id/empty-baseline'"));
    assert.ok(base.includes('analyzeBedPlate'), '采集入库前必须先走视觉判定');
    assert.ok(base.includes('板面判定有件——拒绝采集基准'), '判有件必须 409 拒采（脏基准=系统性撞板）');
    assert.ok(base.includes('res.status(409)'), '防呆拒绝码必须是 409');
    assert.ok(base.includes("f === true || f === 1 || f === '1'"), 'force 强制口必须兼容 true/1/\'1\' 三形态');
    // ③ 半死标接线：manager 透出 + flashforge 成功轮询复位（不复位=徽标粘死）
    assert.ok(managerSrc.includes('halfDead: Boolean(client && client.serviceHalfDead)'),
      'manager.getApiStates 必须透出 halfDead（此前 flashforge.js 只写不读）');
    assert.ok(/consecutiveErrors = 0;[\s\S]{0,220}?this\.serviceHalfDead = false/.test(ffSrc),
      '轮询成功路径必须复位 serviceHalfDead（服务恢复徽标要能自动摘除）');
    // ③bis v191 P0（12-19 晚实锤）：上传通道的 terminated 不得置「机器半死」标——
    // C5P 三连失败被熔断转放弃池 + 群播「建议断电重启」，而该机 8h 后连传两次皆成功、
    // 从未断电从未需要重启（断电重启是我们喊错的）。真判据=轮询通道（/detail）不通。
    const rawFetchBlock = ffSrc.slice(ffSrc.indexOf('async rawFetch('), ffSrc.indexOf('async postJson('));
    assert.ok(rawFetchBlock.length > 0, 'rawFetch 方法体必须在位');
    assert.ok(!rawFetchBlock.includes('this.serviceHalfDead = true'),
      'rawFetch 不得置 serviceHalfDead（上传通道 RST 不等于机器半死——v191 P0）');
    // 半死标只能来自轮询 catch（按方法体切片断言，不跨方法用宽正则——
    // v194 教训：跨方法的宽正则会匹配到别处的同名串，断言红的是测试不是代码）
    const pollBody = ffSrc.slice(ffSrc.indexOf('async pollOnceInner()'), ffSrc.indexOf('async pollOnceInner()') + 6000);
    assert.ok(pollBody.includes('this.serviceHalfDead = true'),
      'serviceHalfDead=true 必须在轮询失败路径（pollOnceInner 的 catch）置位');
    assert.ok(!ffSrc.slice(ffSrc.indexOf('async uploadBuffer('), ffSrc.indexOf('async uploadBuffer(') + 2500)
      .includes('this.serviceHalfDead = true'),
      'uploadBuffer 不得置半死标');
    // ③ter v191 P0（料型哨兵）：固件把「未申报」写成字符串 "None"，原样采信=凭空造出
    // 一个叫 "None" 的假料型 → 分发层 v189 核对判「申报与用料不符」→ 带材料的闪铸
    // 模型直投单被确定性拒收（料位日志「右进料口:None」实证）。必须归一为空。
    assert.ok(ffSrc.includes('normalizeDeclaredType'), 'flashforge.js 必须有申报料型归一函数');
    assert.ok(/DECLARED_TYPE_SENTINELS\s*=\s*new Set\(\[/.test(ffSrc), '哨兵值集合必须在位');
    assert.ok(/'none'/.test(ffSrc) && /'null'/.test(ffSrc),
      '哨兵集合必须含 none/null（固件 Python None 的 JSON 序列化形态）');
    assert.ok(/type:\s*normalizeDeclaredType\(declaredType\)/.test(ffSrc),
      'getAmsTrays 的 type 必须走归一函数（不得原样 String(x||\"\").trim()）');
    // ③quater 分发层熔断收窄：半死熔断必须同时要求「上传 RST」+「轮询亦不通」
    // v192 自查抓到的回归：printer 对象来自 getAvailablePrinters()（printerStates 原始对象），
    // halfDead 曾在 getApiStates() 派生层才附加 → 读 printer.halfDead 恒 undefined →
    // 双条件恒 false、真半死机永不熔断（v129 防线被修没）。必须实时查 client。
    const dispSrc = read('src/services/dispatcher.js');
    const halfDeadBlock = dispSrc.slice(dispSrc.indexOf('const ffHalfDead ='), dispSrc.indexOf('const ffHalfDead =') + 900);
    assert.ok(/halfDead/i.test(halfDeadBlock), '半死熔断判定必须读半死标（轮询侧证据）');
    assert.ok(/this\._flashforgeHalfDead\(printer\.id\)/.test(halfDeadBlock),
      '半死熔断必须实时查 client（不得读 printer 对象快照字段——分发链拿不到 halfDead）');
    assert.ok(/getClient\(printerId\)/.test(dispSrc),
      '半死标真源是 client.serviceHalfDead（经 manager.getClient 取）');
    assert.ok(dispSrc.includes('判为本次上传失败可重试（非机器半死）'),
      '仅上传 RST 时的如实归因日志必须在位（不喊半死/不喊断电重启）');
    // ③quinquies v194：半死判据必须是「服务端 RST」而非「任意错误连 5 次」
    // 12-20 实证：C5P 刚断电重启后连 5 次 `This operation was aborted`（= 我方 8s 超时
    // abort，不是服务端 RST）被判「疑似半死·建议断电重启」——而那台机重启后照打 002。
    // 「建议断电重启」这个断言已被证伪两次（12-19 夜自愈连传两次成功；12-20 重启后照打）。
    const pollBlock = ffSrc.slice(ffSrc.indexOf('async pollOnceInner()'), ffSrc.indexOf('async pollOnceInner()') + 4200);
    assert.ok(/isServerRst/.test(pollBlock), '轮询失败必须按「服务端 RST 指纹 vs 其它」分类（isServerRst）');
    assert.ok(/consecutiveRstErrors/.test(pollBlock), 'RST 类失败必须单独计数（consecutiveRstErrors）');
    assert.ok(/consecutiveOtherErrors/.test(pollBlock), '非 RST 类失败必须单独计数（不与 RST 混同）');
    assert.ok(!/consecutiveErrors === 5[\s\S]{0,200}?连续 \$\{this\.consecutiveErrors\} 次无响应/.test(pollBlock),
      '健康告警不得再按「任意错误连 5 次」判半死');
    assert.ok(/打印机响应慢/.test(pollBlock), '非 RST 连败须有「响应慢」措辞（我方超时≠机器半死）');
    // 前端徽标与状态机文案同步（别在前端继续喊已被证伪的断电重启）
    assert.ok(!statusSrc.includes('疑似半死·建议断电重启'), '观察台徽标不得再喊「建议断电重启」（该断言已证伪两次）');
    const smSrc = read('public/state-machine.js');
    assert.ok(!smSrc.includes('需要断电重启机器'), '状态机 halfDead 文案不得断言「需要断电重启」');
    // ④ 死链退役锚：三层裸 gcode 死链 + sftpPut/ssh2 不复存在
    assert.ok(!routes.includes("router.post('/:id/print'"), 'POST /:id/print 端点应已退役（零活调用方）');
    assert.ok(!/\bstartPrintOnPrinter\s*\(/.test(managerSrc), "manager.startPrintOnPrinter 应已退役（函数与调用形态零残留；注释留痕提及函数名不计）");
    assert.ok(!/\basync startPrint\(/.test(clientSrc), '拓竹 client.startPrint（第三层）应已退役');
    assert.ok(!clientSrc.includes('sftpPut(') && !clientSrc.includes('sshClient'), 'sftpPut/sshClient 应已整体退役');
    const clientCode = clientSrc.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1'); // 去注释——注释提及函数/模块名不计（v167 两度「注释撞锚」教训）
    assert.ok(!clientCode.includes("require('ssh2')"), 'client.js 不再 require ssh2（sftpPut 退役；注释提及不计）');
    // ⚠ 依赖本身不可删：push.js 部署链是 ssh2 活消费方（第三轮 B 线 P1——原注释误称「失去唯一消费点」）
    assert.ok(read('push.js').includes("require('ssh2')"), 'push.js 部署链在用 ssh2——package.json 不得移除该依赖');
    // ⑤ status.html 前端接线锚
    // 实现写法：fetch(`/api/printers/${id}/ff/${kind}`) 模板字符串 + ffSend 内三 kind 分派——锚按实现断言
    assert.ok(statusSrc.includes('/api/printers/${id}/ff/${kind}'), '三命令前端必须接线（/ff/${kind} 模板 fetch）');
    ['speed', 'fan', 'temp'].forEach((k) => assert.ok(statusSrc.includes("kind === '" + k + "'"), '三命令 kind 分派缺：' + k));
    // ⑥ 打印态守卫（2026-12-05 空闲态真机实测：三命令 ACK 但全空转，A5P/C5P 双机一致）——
    //    manager 层非 PRINTING/PAUSE 人话拒绝不发包；前端非打印态置灰不渲染控件。
    //    v167 B 线迁移②起：守卫判定走 capabilities 支持矩阵（supports 单一事实源），
    //    文案与 printOnly 集合搬进 capabilities.js——锚改为「manager 守卫接线 supports()」
    //    +「capabilities.js 保有仅打印中可调文案与 PRINTING/PAUSE 集合」。
    const capSrc = read('src/printer/capabilities.js');
    assert.ok(managerSrc.includes("supports(brand, cmd, st && st.gcodeState)"),
      'manager 守卫必须走 supports()（capabilities 单一事实源），不得自写品牌谓词');
    assert.ok(managerSrc.indexOf('_flashforgeClient(printerId, cmd)') !== -1,
      'manager._flashforgeClient 必须收 cmd 参数查矩阵');
    assert.ok(capSrc.includes('仅打印中可调'), '「机端空闲态会受理但忽略」人话文案必须在 capabilities.js 保有');
    assert.ok(capSrc.indexOf("printOnly: ['PRINTING', 'PAUSE']") !== -1,
      'capabilities.STATE_SETS.printOnly 必须只放行 PRINTING/PAUSE（indexOf 显式断言，防 -1 碰巧）');
    assert.ok(managerSrc.indexOf('${verdict.reason}——当前「') !== -1,
      'manager 守卫拒绝文案必须拼接 supports() 结论+当前状态上下文（indexOf 显式断言，防 -1 碰巧）');
    assert.ok(statusSrc.includes('仅打印中可调'), '前端非打印态必须置灰并提示仅打印中可调');
    assert.ok(/const ffPrinting = \['PRINTING', 'PAUSE'\]\.includes\(/.test(statusSrc), '前端置灰口径必须与守卫一致（PRINTING/PAUSE）');
    assert.ok(statusSrc.includes('已受理，机端尚未体现'), '202/reflected:false 中间态文案必须存在');
    assert.ok(statusSrc.includes('已钳位到'), 'clamped:true 必须渲染钳位标注');
    assert.ok(statusSrc.includes('视觉核对中'), 'P2-2 视觉核对中间态必须存在');
    assert.ok(statusSrc.includes('服务端反复断开（RST）'), '半死徽标必须存在（v194 改措辞：不再断言「建议断电重启」）');
    // ⑥ P2-2 语义锚：visualPending 分支不得撒花
    const qk = statusSrc.slice(statusSrc.indexOf('async function qkReceipt'));
    const pend = qk.slice(qk.indexOf('if (data.visualPending)'), qk.indexOf('} else {', qk.indexOf('if (data.visualPending)')));
    assert.ok(pend.length > 0, 'qkReceipt 必须处理 visualPending 两段化');
    assert.ok(!pend.includes('confetti'), '视觉核对中间态不得撒花（受理≠放行）');
    const done = qk.slice(qk.indexOf('} else {', qk.indexOf('if (data.visualPending)')));
    assert.ok(done.includes('Viz.confetti'), '真放行（queueResumed）路径保留撒花');
  });

  console.log(`\n闪铸客户端桩测试: ${passed} 项通过${process.exitCode ? '（有失败）' : ''}`);
  // 显式退出：require 链（bambu-link/ssh2 等）有常驻句柄，靠自然退出会挂住部署闸门
  process.exit(process.exitCode || 0);
})();
