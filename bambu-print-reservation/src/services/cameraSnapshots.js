/**
 * 机载摄像头快照服务（2026-11-21 v126 曼波令「视觉置信模块」）：
 * 取件确认的物理证据链——打完挂闸拍「板上件」基准照，人工确认时拍当前照，
 * 人工看两图对比判定「已取走/还在板上」（人工视觉双开关；视觉稳定后升级自动 diff）。
 *
 * 六机三协议取帧分流（全部走既有画面通道，见 memory/bambu-camera-channels）：
 *   rtsp（H2D/X1C）  = ffmpeg 抽帧 rtsps://bblp:<code>@<host>:322/streaming/live/1（bin/ffmpeg.exe）
 *   jpeg-stream（P1/A1）= 临时开 TLS 6000 认证包流收第一帧即关（openCameraJpegStream 复用）
 *   mjpeg（闪铸）    = startCameraStream 开流后 ffmpeg -i http://<host>:8080/<mjpeg url> 抽帧
 *
 * 存档：PRINTER_SNAPSHOTS_DIR（默认 bambu-data/snapshots）/<printer>/<tag>-<ts>.jpg
 * 快照是证据不是装饰：取件纠纷时按 recordId 可回放全程影像。
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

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
      // 闪铸：8080 MJPEG——startCameraStream 开流后 ffmpeg 直连 cameraUrl 抽一帧
      if (client && typeof client.startCameraStream === 'function') {
        try { await client.startCameraStream(); await new Promise((r) => setTimeout(r, 800)); } catch { /* 开流失败仍试直连 */ }
      }
      const url = (client && typeof client.getCameraUrl === 'function' && client.getCameraUrl())
        || `http://${printer.host}:8080/?action=stream`;
      await ffmpegFrame([url], file, false);
    } else {
      throw new Error(`未知画面通道: ${kind || '无'}`);
    }
    const size = fs.existsSync(file) ? fs.statSync(file).size : 0;
    if (size < 2000) throw new Error(`快照异常（${size}B，疑似黑帧/连接失败）`);
    return { ok: true, path: file, ts: Date.now() };
  } catch (err) {
    try { if (fs.existsSync(file) && fs.statSync(file).size < 2000) fs.unlinkSync(file); } catch { /* 清理失败忽略 */ }
    return { ok: false, error: err.message };
  }
}

/** ffmpeg 抽一帧（20s 超时；流协议差异全在参数数组里） */
function ffmpegFrame(inputArgs, outFile, rtspTransport = true) {
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(FFMPEG)) return reject(new Error(`ffmpeg 不存在: ${FFMPEG}`));
    const args = [...inputArgs.flatMap((u) => ['-i', u]), '-y', '-loglevel', 'error', '-frames:v', '1', '-q:v', '3', outFile];
    const proc = spawn(FFMPEG, (rtspTransport ? ['-rtsp_transport', 'tcp'] : []).concat(args), { windowsHide: true });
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

module.exports = { snapshot, readSnapshot, SNAPSHOT_DIR, FFMPEG };
