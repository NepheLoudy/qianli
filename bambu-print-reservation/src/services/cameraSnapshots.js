/**
 * 机载摄像头快照服务（2026-11-21 v126 曼波令「视觉置信模块」）：
 * 取件确认的物理证据链——打完挂闸拍「板上件」基准照，人工确认时拍当前照，
 * 人工看两图对比判定「已取走/还在板上」（人工视觉双开关；视觉稳定后升级自动 diff）。
 *
 * 六机三协议取帧分流（全部走既有画面通道，见 memory/bambu-camera-channels）：
 *   rtsp（H2D/X1C）  = ffmpeg 抽帧 rtsps://bblp:<code>@<host>:322/streaming/live/1（bin/ffmpeg.exe）
 *   jpeg-stream（P1/A1）= 临时开 TLS 6000 认证包流收第一帧即关（openCameraJpegStream 复用）
 *   mjpeg（闪铸）    = ffmpeg 经**本地代理**抽帧（v194）：-headers X-API-Token -i
 *                      http://127.0.0.1:<port>/api/printers/<id>/camera/mjpeg——固件 8080 只容
 *                      一个客户端，直连会被录像占位 RST（12-19 A5P 004 闸挂 9.8h）；代理侧
 *                      共享上游 fan-out 后拍照/录像共用同一名额
 *
 * 存档：PRINTER_SNAPSHOTS_DIR（默认 bambu-data/snapshots）/<printer>/<tag>-<ts>.jpg
 * 快照是证据不是装饰：取件纠纷时按 recordId 可回放全程影像。
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const config = require('../config');

const SNAPSHOT_DIR = process.env.PRINTER_SNAPSHOTS_DIR || 'C:/home/qianli/bambu-data/snapshots';
const FFMPEG = process.env.FFMPEG_PATH || path.join(__dirname, '..', '..', 'bin', 'ffmpeg.exe');
const SNAP_TIMEOUT_MS = Number(process.env.CAMERA_SNAPSHOT_TIMEOUT_MS || 20000);

/**
 * 三协议分流拍照：返回 { ok, path?, error? }（异步，rtsp/闪铸走 ffmpeg 秒级~10s）
 * @param printer 机队状态对象（name/host/accessCode/camera/brand）
 * @param tag 存档标签（base-complete / confirm-<ts> / ttl-<ts>）
 * @param client printerManager.getClient(printer.id) 的客户端实例（P1/A1 JPEG 流、闪铸开流用；rtsp 系可省）
 */
async function snapshot(printer, tag, client) {
  const name = String(printer.name || printer.id || 'printer');
  const dir = path.join(SNAPSHOT_DIR, name);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${tag}-${Date.now()}.jpg`);
  const code = String(printer.accessCode || '');
  const kind = printer.camera || 'rtsp';
  const brand = printer.brand || '';
  try {
    if (kind === 'rtsp') {
      // H2D/X1C：RTSPS 322（LIVE555，digest 认证，路径 /streaming/live/1——/stream 会 404）
      if (!code) throw new Error('缺少 accessCode（RTSPS 认证）');
      await ffmpegFrame([`rtsps://bblp:${code}@${printer.host}:322/streaming/live/1`], file);
    } else if (kind === 'mjpeg' && brand === 'bambu') {
      // P1/A1：6000 TLS 认证包 JPEG 帧流——临时开流收第一帧（A1 实测首帧 ~2-4s）
      if (!client || typeof client.openCameraJpegStream !== 'function') {
        throw new Error('该机无 JPEG 流客户端（需 client 实例）');
      }
      await jpegFirstFrame(client, file);
    } else if (kind === 'mjpeg') {
      // 闪铸（v194）：改走本地代理端点——固件 8080 只容一个客户端，直连会被录像占位 RST
      //（12-19 A5P 004 闸挂 9.8h 根因）；代理侧共享上游 fan-out 后拍照/录像共用同一名额。
      // 原拍照侧「自开流+800ms 缓冲」已删：会话冷启（开流+缓冲窗）由代理层统一负责，
      // 拍照侧保留只会 800ms×2 延迟叠加（会话热时纯属浪费——重复开流无副作用但白等）。
      const { url, headers } = flashforgeSnapInput(printer);
      await ffmpegFrame([url], file, false, headers);
    } else {
      throw new Error(`未知画面通道: ${kind || '无'}`);
    }
    const size = fs.existsSync(file) ? fs.statSync(file).size : 0;
    if (size < 2000) throw new Error(`快照异常（${size}B，疑似黑帧/连接失败）`);
    // v226：相机通道健康度（全仓唯一拍照出口的成败即相机活不活的实测信号）
    try { require('./cameraHealth').reportOk(name); } catch { /* 健康账失败不阻塞拍照 */ }
    return { ok: true, path: file, ts: Date.now() };
  } catch (err) {
    try { require('./cameraHealth').reportFail(name, err.message); } catch { /* 同上 */ }
    try { if (fs.existsSync(file) && fs.statSync(file).size < 2000) fs.unlinkSync(file); } catch { /* 清理失败忽略 */ }
    return { ok: false, error: err.message };
  }
}

/** 闪铸拍照输入构造（v194，纯函数单测锁定）：本地代理 URL + 鉴权头。
 *  fail-closed：缺 id / 缺 API_TOKEN 直接抛错——不 spawn ffmpeg 白等 20s 黑帧超时
 * （对齐录像侧 visualRecorder buildFfmpegArgs 的 fail-closed 口径） */
function flashforgeSnapInput(printer) {
  if (printer.id == null) throw new Error('闪铸拍照缺 printer.id（代理 URL 拼装需要——请检查调用链透传）');
  const token = process.env.API_TOKEN || '';
  if (!token) throw new Error('本服务未配置 API_TOKEN（MJPEG 代理鉴权）');
  return {
    url: `http://127.0.0.1:${config.port}/api/printers/${printer.id}/camera/mjpeg`,
    headers: `X-API-Token: ${token}\r\n`, // ffmpeg 的 HTTP 头是 -headers + CRLF 行（不是 curl 的 -H）
  };
}

/** ffmpeg 参数构造（纯函数，单测锁定）：-headers 是输入选项必须排在 -i 前（v194 闪铸
 *  拍照经本地代理须带 X-API-Token 鉴权头；先例 visualRecorder.js -headers 用法） */
function buildFrameArgs(inputArgs, outFile, rtspTransport, httpHeaders) {
  const args = [
    ...(httpHeaders ? ['-headers', httpHeaders] : []),
    ...inputArgs.flatMap((u) => ['-i', u]),
    '-y', '-loglevel', 'error', '-frames:v', '1', '-q:v', '3', outFile,
  ];
  return (rtspTransport ? ['-rtsp_transport', 'tcp'] : []).concat(args);
}

/** ffmpeg 抽一帧（20s 超时；流协议差异全在参数数组里；httpHeaders 走 -headers 输入选项） */
function ffmpegFrame(inputArgs, outFile, rtspTransport = true, httpHeaders = '') {
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(FFMPEG)) return reject(new Error(`ffmpeg 不存在: ${FFMPEG}`));
    const proc = spawn(FFMPEG, buildFrameArgs(inputArgs, outFile, rtspTransport, httpHeaders), { windowsHide: true });
    let stderr = '';
    proc.stderr.on('data', (d) => { stderr += d.toString(); });
    // v178 P0 修复：原 'kull' 笔误（Node 抛 ERR_UNKNOWN_SIGNAL 被空 catch 吞）——ffmpeg 从未被杀，
    // 快照超时一次泄漏一个进程（拉流挂死态不自退）。SIGKILL + Windows 兜底 taskkill 整树
    //（autoSlice v158b 同款范式）
    const timer = setTimeout(() => {
      try { proc.kill('SIGKILL'); } catch { /* 已退 */ }
      try {
        if (process.platform === 'win32' && proc.pid) {
          require('child_process').exec(`taskkill /pid ${proc.pid} /T /F`, () => {});
        }
      } catch { /* 兜底失败不阻塞 reject */ }
      reject(new Error(`抽帧超时 ${SNAP_TIMEOUT_MS / 1000}s`));
    }, SNAP_TIMEOUT_MS);
    proc.on('error', (e) => { clearTimeout(timer); reject(e); });
    proc.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0 && fs.existsSync(outFile) && fs.statSync(outFile).size > 0) resolve();
      else reject(new Error(`ffmpeg 退出码 ${code}：${stderr.slice(-160)}`));
    });
  });
}

/** P1/A1 JPEG 流收第一帧（openCameraJpegStream 复用；首帧 A1 实测 2-4s，8s 超时） */
function jpegFirstFrame(client, outFile) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      try { handle.close(); } catch { /* 已关 */ }
      reject(new Error('JPEG 流首帧超时（8s）'));
    }, 8000);
    const handle = client.openCameraJpegStream(
      (jpeg) => {
        clearTimeout(timer);
        try { handle.close(); } catch { /* 已关 */ }
        fs.writeFileSync(outFile, Buffer.from(jpeg));
        resolve();
      },
      (err) => { clearTimeout(timer); reject(err); },
    );
  });
}

/** 快照文件读取（审批台对比 UI） */
function readSnapshot(file) {
  const safe = path.resolve(file);
  if (!safe.startsWith(path.resolve(SNAPSHOT_DIR))) return null;
  try { return fs.readFileSync(safe); } catch { return null; }
}

module.exports = { snapshot, readSnapshot, SNAPSHOT_DIR, FFMPEG, _test: { flashforgeSnapInput, buildFrameArgs } };
