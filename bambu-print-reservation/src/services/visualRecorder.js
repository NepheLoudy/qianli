/**
 * 全机型视频流监听归档（2026-12-14 v181 批，曼波令：高质量录像/全延时+打印前后 30min/存 NAS，
 * 交付板面视觉协作者定位录像段）：
 *
 *   两路录制通道（按 cameraKind 分流，参数来源对齐 cameraSnapshots.js 先例）：
 *     rtsp（H2D/X1C） = ffmpeg -rtsp_transport tcp -i rtsps://bblp:<code>@<host>:322/streaming/live/1
 *     mjpeg（P1S/A1mini/闪铸）= ffmpeg -f mjpeg -framerate <F> -headers "X-API-Token: <API_TOKEN>\r\n"
 *                                -i http://127.0.0.1:<port>/api/printers/<id>/camera/mjpeg
 *                              （代理端点已处理认证/P1 系 6000 TLS 帧流重封装/闪铸 streamCtrl 开关流；
 *                                强制 raw mjpeg 解复用器：跳过 mpjpeg 的假 25fps 时基——本仓实测
 *                                ffmpeg 6.1.1-gyan 上 mpjpeg 时间戳与真实到达节拍脱钩（10min 实录被压成
 *                                假 8s），-use_wallclock_as_timestamps 在 mpjpeg 上惰性、在 raw 上全挂，
 *                                唯一走得通的是 -f mjpeg -framerate <F>，F≈实际帧率时时长=墙钟 1:1，
 *                                0.5fps Bambu 代理节拍与 2fps 代理流实测通过且解码干净）
 *
 *   两档质量（打印窗口判定 = 每 30s 轮询 dispatcher.getPrintingSnapshot()，机名命中即续期）：
 *     print（打印窗口档）：RTSP -c:v copy 原始码流零损失；MJPEG libx264 CRF 20、fps 保持流原生
 *                        （F≈实际帧率 = 原生节拍；-r 4 把 0.5fps 补到 4fps、2fps 抽到 4fps 均实测通过）
 *     timelapse（延时档）：libx264 CRF 28、-r 4（4fps，空间友好）
 *     打印结束后保持 print 档再录 VISUAL_RECORD_TAIL_MIN（默认 30）分钟才切回延时档——
 *     续期式衰减实现：在打期间每次轮询把 printUntil 顶到 now+TAIL_MIN，停打后自然衰减
 *
 *   MJPEG 帧率自校准（F 的来源）：品牌起步值（bambu 代理 ~0.5fps、闪铸 ~10fps），
 *     每段干净收尾后按 F←600×F/墙钟耗时 修正（失配时墙钟≠600，比例即真值），clamp [0.1,30]——
 *     一段内自愈，无需人工配帧率；失配仅表现为文件时长与墙钟的比例漂移，下段即校正。
 *
 *   分段与命名：每段一次 ffmpeg 调用（-t 600 == -segment_time 600，段收尾 moov 正常落盘），
 *     -f segment -segment_time 600 -reset_timestamps 1 -strftime 1 → 精确落任务卡命名
 *     <机名>/<YYYY-MM-DD>/<HH-MM>_<print|timelapse>.mp4（本地缓冲 C:/qianli/visual-buffer/）
 *
 *   NAS 推送：本地缓冲 → scp -P 2222 -o BatchMode=yes → qianli@192.168.31.153:
 *     /mnt/nas_data/visual-archive/<机名>/<日期>/（服务器公钥免密已配）；推成功删本地；
 *     失败退避 5min 重试（计数日志）。
 *
 *   资源护栏：同时 ffmpeg 进程 ≤ VISUAL_MAX_FFMPEG（默认 6，满载让路不记失败）；
 *     单机连续失败 ≥3 次 → 该机退避 10min；每段带看门狗超时兜底（挂死流 taskkill 整树，
 *     v178 快照泄漏修复同款范式）。**绝不开灯**：全程无任何灯光/照明控制调用——与视觉链
 *     灯常闭政策共存（延时/空闲档拍自然光，打印态机器自带照明）。
 *
 *   索引：C:/qianli/visual-buffer/index.jsonl 追加行 {ts,printer,file,segment,bytes,pushed}
 *     （同一 file 推送成功后追加 pushed:true 行，读取方按 file 取末次状态）；
 *     recordEvent(printerName, type, detail) 追加 {ts,printer,event,detail} 打印事件标记行。
 *
 *   端点：GET /api/printers/visual-archive/segments（reviewer+，routes/printers.js）——
 *     index 尾部 200 条 + 本地缓冲/NAS 目录统计。
 *
 * 定时器全部 unref：桩测试（bootstrap-test 经 startServer 触发 start）不会被本模块吊住进程；
 * 孤儿 ffmpeg 自限（-t 600 到点自退），进程裸退最坏多录一段。
 */
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');
const config = require('../config');

const BUFFER_DIR = process.env.VISUAL_BUFFER_DIR || 'C:/qianli/visual-buffer';
const INDEX_FILE = path.join(BUFFER_DIR, 'index.jsonl');
const FFMPEG = process.env.FFMPEG_PATH || path.join(__dirname, '..', '..', 'bin', 'ffmpeg.exe');
const SEGMENT_SEC = Number(process.env.VISUAL_SEGMENT_SEC || 600); // 10 分钟一段
const TAIL_MIN = Number(process.env.VISUAL_RECORD_TAIL_MIN || 30); // end 后保持 print 档的分钟数
const MAX_CONCURRENT = Number(process.env.VISUAL_MAX_FFMPEG || 6);
const FAIL_BACKOFF_AFTER = 3; // 单机连续失败 ≥3 → 退避 10min
const FAIL_BACKOFF_MS = 10 * 60 * 1000;
// v188：RTSPS timelapse 段间呼吸间隔（见 loopTick 注释）——H2D FN-LINK 被 24/7 拉流
// 压垮的争用治理；0 = 关闭（恢复 v181 连续拉流行为）
const TIMELAPSE_GAP_MS = Number(process.env.VISUAL_TIMELAPSE_GAP_MS || 20 * 60 * 1000);
// v192（12-19 晚实锤）：MJPEG 通道的 timelapse 呼吸间隔——v188 的间隔只作用于 RTSP
// （`camera === 'rtsp'`），闪铸/A1mini/P1S 走 MJPEG 全程无间隔（每 5s 续段，帧率自校准
// 实测 10→16 fps 量级）。12-19 晚 C5P 录像段连续超时（拉流挂死）→ 8898+8080 双 timeout
// → 整机网络层卡死、断路器停拉流后仍未回线；同批 A5P 因挂取件闸被 v190 让位反而恢复。
// MJPEG 通道负载形态与 RTSP 不同（本地代理 + 闪铸 8080 单客户端 + 帧率高 1~2 个数量级），
// 间隔取 5min（比 RTSP 短——延时录像密度需求更高）；0 = 关闭。
const MJPEG_TIMELAPSE_GAP_MS = Number(process.env.VISUAL_MJPEG_GAP_MS || 5 * 60 * 1000);
// v192（12-19 晚实锤）：拉流挂死（段超时）专用的长退避——挂死态说明这台的流/链路此刻
// 极不健康（12-19 晚 C5P：段超时连发 → 8898+8080 双 timeout → 整机网络层卡死，
// 断路器停拉流后仍未回线）。普通失败 15s 就重试、3 次后退 10min；挂死态不等同一套，
// 连续 WATCHDOG_BACKOFF_AFTER 次段超时即退 WATCHDOG_BACKOFF_MS（默认 30min）。
const WATCHDOG_BACKOFF_AFTER = Number(process.env.VISUAL_WATCHDOG_BACKOFF_AFTER || 2);
const WATCHDOG_BACKOFF_MS = Number(process.env.VISUAL_WATCHDOG_BACKOFF_MS || 30 * 60 * 1000);
// v188 失联断路器复查周期（stateStale 期间每 5 分钟看一眼是否回线）
const STALE_RETRY_MS = Number(process.env.VISUAL_STALE_RETRY_MS || 5 * 60 * 1000);
const PUSH_RETRY_MS = Number(process.env.VISUAL_PUSH_RETRY_MS || 5 * 60 * 1000); // NAS 失败退避 5min
const WATCHDOG_GRACE_MS = 90 * 1000; // 段看门狗 = -t 时长 + 90s 网络抖动宽限
const POLL_MS = 30 * 1000; // printing 池轮询周期（任务卡口径 30s）
const NAS = {
  host: process.env.VISUAL_NAS_HOST || '192.168.31.153',
  port: Number(process.env.VISUAL_NAS_PORT || 2222),
  user: process.env.VISUAL_NAS_USER || 'qianli',
  dir: process.env.VISUAL_NAS_DIR || '/mnt/nas_data/visual-archive',
};

let started = false;
let shutdownHooked = false;
let pollTimer = null;
let pushTimer = null;
let pushDeadline = 0; // 当前推送唤醒的到期时刻（schedulePush 提前唤醒判定用）
let pushBusy = false;
let pushFailCount = 0;
let activeFfmpeg = 0;
const loops = new Map(); // 机名 → { timer, failCount, backoffUntil }
const printUntil = new Map(); // 机名 → print 档保持到的毫秒时刻（在打期间持续续期）
const mjpegFps = new Map(); // 机名 → MJPEG 通道强制帧率 F（品牌起步值 + 每段自校准，见头注）
const liveProcs = new Set(); // 在飞 ffmpeg 进程（stop 时整树击杀）

const log = (...a) => console.log('[录像]', ...a);
const warn = (...a) => console.warn('[录像]', ...a);
const pad2 = (n) => String(n).padStart(2, '0');
const localDateStr = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const localHMStr = (d) => `${pad2(d.getHours())}-${pad2(d.getMinutes())}`;

/** unref 的 setTimeout（桩测试进程不被吊住；生产运行无影响） */
function after(ms, fn) {
  const t = setTimeout(fn, ms);
  if (t.unref) t.unref();
  return t;
}

/** 机名 → 文件系统/远端目录安全名（中文机名原样保留，仅剥文件系统敌对字符） */
function sanitizeName(raw) {
  const s = String(raw || 'printer')
    .replace(/[\r\n\t]/g, '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .trim()
    .slice(0, 60);
  return s || 'printer';
}

/** scp 远端路径过远端 sh 的单引号包裹（防机名里混入 shell 元字符） */
function shQuote(s) {
  return `'${String(s).replace(/'/g, "'\\''")}'`;
}

/** index.jsonl 追加一行（缓冲目录惰性建——start() 不碰磁盘，桩测试零污染） */
function appendIndex(entry) {
  try {
    fs.mkdirSync(BUFFER_DIR, { recursive: true });
    fs.appendFileSync(INDEX_FILE, `${JSON.stringify(entry)}\n`);
  } catch (err) {
    warn('index.jsonl 写入失败:', err.message);
  }
}

/** MJPEG 通道强制帧率起步值（代理出帧节拍：bambu P1/A1 ~0.5fps 见 routes/printers.js 实测注释；
 *  闪铸 8080 直连流 ~10fps 起步）——失配由每段完成后的自校准纠正 */
function initialFps(printer) {
  return printer.brand === 'flashforge' ? 10 : 0.5;
}

/** MJPEG 帧率自校准：F←段时长×F/墙钟耗时（墙钟≈段时长即 F≈真值），clamp [0.1,30]，四舍五入三位小数 */
function calibrateFps(prev, wallMs) {
  const next = (SEGMENT_SEC * 1000 * prev) / Math.max(wallMs, 1);
  return Math.round(Math.min(30, Math.max(0.1, next)) * 1000) / 1000;
}

/**
 * ffmpeg 段命令构造（纯函数，单测锁定）：
 * 通道差异全在 -i 前的输入段；档位差异全在 -i 后的编码段；-t == -segment_time →
 * 每次调用恰好产出一段、段尾 moov 正常落盘；-strftime 1 落精确命名 <HH-MM>_<档位>.mp4
 * @param mjpegFpsValue mjpeg 通道的强制帧率（F≈实际出帧节拍时时长=墙钟 1:1，见头注）
 */
function buildFfmpegArgs(printer, tier, outFile, mjpegFpsValue) {
  const kind = printer.camera;
  const args = ['-nostdin', '-hide_banner', '-loglevel', 'error'];
  if (kind === 'rtsp') {
    if (!printer.accessCode) throw new Error(`${printer.name} 缺少 accessCode（RTSPS 认证）`);
    // -rtsp_transport tcp 必须在 -i 前（LIVE555 digest 认证，路径 /streaming/live/1——/stream 会 404）
    args.push('-rtsp_transport', 'tcp', '-i', `rtsps://bblp:${printer.accessCode}@${printer.host}:322/streaming/live/1`);
  } else if (kind === 'mjpeg') {
    const token = process.env.API_TOKEN || '';
    if (!token) throw new Error('本服务未配置 API_TOKEN（MJPEG 代理鉴权）');
    const fps = Number(mjpegFpsValue) > 0 ? Number(mjpegFpsValue) : initialFps(printer);
    // 强制 raw mjpeg 解复用器 + 帧率 F：mpjpeg 的时间戳与真实节拍脱钩（假 25fps）、
    // wallclock 在本 build 实测不可用——F 路线是唯一实测通过且解码干净的（见头注）
    args.push(
      '-f', 'mjpeg', '-framerate', String(fps),
      '-headers', `X-API-Token: ${token}\r\n`, // ffmpeg 的 HTTP 头是 -headers + CRLF 行，不是 curl 的 -H
      '-i', `http://127.0.0.1:${config.port}/api/printers/${printer.id}/camera/mjpeg`
    );
  } else {
    throw new Error(`${printer.name} 画面通道不支持录像（camera=${kind || '无'}）`);
  }
  if (tier === 'print') {
    if (kind === 'rtsp') args.push('-c:v', 'copy'); // 原始码流零损失
    else args.push('-c:v', 'libx264', '-crf', '20'); // 帧流重编码；不加 -r = 保持流原生节拍
  } else {
    args.push('-c:v', 'libx264', '-crf', '28', '-r', '4'); // 延时档 4fps
  }
  args.push(
    '-an', '-t', String(SEGMENT_SEC),
    '-f', 'segment', '-segment_time', String(SEGMENT_SEC), '-reset_timestamps', '1', '-strftime', '1',
    '-y', outFile
  );
  return args;
}

/** ffmpeg 进程整树击杀（v178 P0 修复范式：SIGKILL + Windows taskkill /T /F 兜底） */
function killTree(proc) {
  try { proc.kill('SIGKILL'); } catch { /* 已退 */ }
  if (process.platform === 'win32' && proc.pid) {
    execFile('taskkill', ['/pid', String(proc.pid), '/T', '/F'], () => { /* 兜底失败不阻塞 */ });
  }
}

/** 段输出文件定位：strftime 落名与墙钟有一秒级出入——按段名模式 + 本次时间窗扫描目录取最新 */
function findSegmentFile(dateDir, tier, sinceTs) {
  let best = null;
  let bestMtime = 0;
  try {
    for (const f of fs.readdirSync(dateDir)) {
      if (!new RegExp(`^\\d{2}-\\d{2}_${tier}\\.mp4$`).test(f)) continue;
      const abs = path.join(dateDir, f);
      const st = fs.statSync(abs);
      if (st.mtimeMs < sinceTs - 2000) continue;
      if (st.mtimeMs >= bestMtime) { bestMtime = st.mtimeMs; best = abs; }
    }
  } catch { /* 目录不可读 → null */ }
  return best;
}

/** 录制一段（约 SEGMENT_SEC 秒，返回 { ok, file?, rel?, bytes?, error? }） */
async function recordSegment(printer, tier) {
  const name = printer.name;
  const t0 = Date.now();
  const dateDir = path.join(BUFFER_DIR, sanitizeName(name), localDateStr(new Date()));
  const template = path.join(dateDir, `%H-%M_${tier}.mp4`);
  let args;
  try {
    args = buildFfmpegArgs(printer, tier, template, mjpegFps.get(name));
  } catch (err) {
    return { ok: false, error: err.message };
  }
  fs.mkdirSync(dateDir, { recursive: true });
  return new Promise((resolve) => {
    let proc;
    try {
      proc = spawn(FFMPEG, args, { windowsHide: true });
    } catch (err) {
      return resolve({ ok: false, error: `ffmpeg 启动失败: ${err.message}` });
    }
    activeFfmpeg++;
    liveProcs.add(proc);
    let stderrTail = '';
    if (proc.stderr) proc.stderr.on('data', (d) => { stderrTail = (stderrTail + d.toString()).slice(-400); });
    let watchdogFired = false;
    const watchdog = after(SEGMENT_SEC * 1000 + WATCHDOG_GRACE_MS, () => {
      watchdogFired = true;
      warn(`${name} 段超时（>${Math.round((SEGMENT_SEC * 1000 + WATCHDOG_GRACE_MS) / 1000)}s）——taskkill 整树（拉流挂死态自退）`);
      killTree(proc);
    });
    proc.on('error', () => {
      clearTimeout(watchdog);
      activeFfmpeg--;
      liveProcs.delete(proc);
      resolve({ ok: false, error: 'ffmpeg 进程错误（无法启动或信号失败）' });
    });
    proc.on('close', (code) => {
      clearTimeout(watchdog);
      activeFfmpeg--;
      liveProcs.delete(proc);
      const file = findSegmentFile(dateDir, tier, t0);
      if (code === 0 && file) {
        let bytes = 0;
        try { bytes = fs.statSync(file).size; } catch { /* 以 0 计 */ }
        if (bytes > 0) {
          const rel = path.posix.join(sanitizeName(name), path.basename(dateDir), path.basename(file));
          appendIndex({ ts: t0, printer: name, file: rel, segment: tier, bytes, pushed: false });
          log(`${name} 段完成 [${tier}] ${rel}（${(bytes / 1048576).toFixed(1)}MB，墙钟 ${((Date.now() - t0) / 60000).toFixed(1)}min）`);
          return resolve({ ok: true, file, rel, bytes, wallMs: Date.now() - t0 });
        }
      }
      // 非正常收尾的 mp4 缺 moov（不可播）——删掉不留脏段
      if (file) { try { fs.unlinkSync(file); } catch { /* 清理失败忽略 */ } }
      // v192（12-19 晚实锤）：段超时（拉流挂死）与普通失败**分开记账**——
      // 挂死态说明这台的流/链路此刻极不健康（12-19 晚 C5P：段超时 → ffmpeg 退出码 null
      // → 8898+8080 双 timeout → 整机网络层卡死）。普通失败 15s 后就该再试，
      // 挂死态再 15s 就重轰=持续加害；挂死态单列计数，达到阈值即长退避（默认 30min）。
      resolve({ ok: false, error: `ffmpeg 退出码 ${code}${stderrTail ? `：${stderrTail}` : ''}`, watchdogFired });
    });
  });
}

/** 当前档位：printUntil 未衰减到 = 在打/尾随窗口内 */
function currentTier(name) {
  return (printUntil.get(name) || 0) > Date.now() ? 'print' : 'timelapse';
}

function findPrinterState(name) {
  const manager = require('../printer/manager');
  return manager.getApiStates().find((p) => p.name === name) || null;
}

/** per-机录制循环：setTimeout 异步串行（防堆积）——同一时刻每机最多一个在飞段 */
function scheduleLoop(name, ms) {
  const st = loops.get(name);
  if (!st || !started || st.timer) return;
  st.timer = after(ms, () => {
    st.timer = null;
    loopTick(name).catch((err) => warn(`${name} 录段循环异常:`, err.message));
  });
}

async function loopTick(name) {
  const st = loops.get(name);
  if (!st || !started) return;
  const printer = findPrinterState(name);
  if (!printer) { scheduleLoop(name, POLL_MS); return; } // 机队名单暂未见（配置态过渡），稍后再查
  if (Date.now() < st.backoffUntil) { scheduleLoop(name, st.backoffUntil - Date.now() + 500); return; }
  // v188 第二层（12-19 傍晚实锤升级：呼吸间隔上线后 H2D 仍断、C5P 跟断——失联设备被录像
  // 重连轰炸正是它缓不过来的原因）：**失联断路器**——stateStale（MQTT 报文过期=链路已死/
  // 半死）时绝不拉流，歇 5 分钟复查；设备回线（踢站点/自愈）后自动恢复录制。
  // 拉流对健康链路是 1/3 占空比负载，对挣扎中的 FN-LINK 是压垮+钉死在挣扎态的最后一根稻草：
  // RTSP 重连风暴与 MQTT 重连（13s 周期）抢同一根 WiFi，谁先抢到谁让另一路永远超时。
  if (printer.stateStale) {
    if (!st.stalePausedLogged) {
      st.stalePausedLogged = true;
      // v195（12-21 可观测性改进）：区分「从未收到过报文」（lastStateAt=0，服务刚起或
      // 该机还没连上）与「收到过、现在过期了」（真失联/半死）——前者不是故障，只是还没
      // 建立连接，措辞不能吓人。两者都停拉流（断路器语义不变），只是日志说清实情。
      const neverSeen = !printer.lastStateAt;
      log(neverSeen
        ? `${name} 尚未收到状态报文（服务/链路刚起）——录像暂缓拉流，5 分钟后复查`
        : `${name} 失联（状态报文过期 ${Math.round((Date.now() - printer.lastStateAt) / 1000)}s）——录像暂停拉流（断路器），5 分钟后复查；MQTT 链路优先自愈`);
    }
    scheduleLoop(name, STALE_RETRY_MS);
    return;
  }
  st.stalePausedLogged = false;
  // v190（曼波 12-19 追问「件真打完了吗」暴露：004 取件回执后闸挂 9.8h 摘不掉——拍照
  // EOF）：**持闸期让位视觉验收**——闪铸 8080 单客户端，录像循环占流把验收拍照饿死
  // （ff-camera 记忆雷的当场复发，A5P R20261217-001 闸同因卡两天）。持闸期=件已打完
  // 等清板，录像价值最低而摘闸刚需最高：闸在就不拉流，5 分钟复查，闸摘自动恢复。
  // RTSP 机同样受益（拓竹验收抽帧与录像拉流也互踩，12-19 凌晨 H2D 抽帧超时 20s 实案）。
  // v194 补注：闪铸侧「8080 单客户端互踩」已由共享上游 fan-out 根治（routes/printers.js
  // ——拍照与录像可同时订阅同一条上游），但让位**保留**：①共享层只覆盖闪铸 MJPEG，RTSP
  // 机的验收抽帧仍直连 322 与录像互踩（H2D 超时实案未解）；②摘闸刚需 > 录像价值（件已
  // 打完等清板，录像是三档里价值最低的）；③持闸期停拉流=给挣扎链路让带宽（v188/v192
  // 争用实证）。持闸期闪铸拍照走代理会话冷启（开流+缓冲 ~1s），不再依赖让位腾名额。
  if (printer.receiptHold) {
    if (!st.holdPausedLogged) {
      st.holdPausedLogged = true;
      log(`${name} 取件闸挂起（${printer.receiptHold.recordId}）——录像让位视觉验收拉流，5 分钟后复查`);
    }
    scheduleLoop(name, STALE_RETRY_MS);
    return;
  }
  st.holdPausedLogged = false;
  // v207（12-23 C5P R20261223-002 实案：上传被掐 terminated → 单白跑）：
  // **上传/开打期录像让位**——上传是刚需（大文件走同一条 WiFi），此时录像价值最低。
  // 实证：002 上传 65KB gcode 期间，C5P 录像正以 @10fps 全速拉 MJPEG → 上传连接被掐断
  //（terminated；轮询正常 = 机器活、网络通，只是上传通道被挤爆）。
  // 口径与「持闸期让位」同源：让位 5 分钟后复查，不计失败、不停录像服务（只是这轮不拉流）。
  // ⚠ 判据用「机端正在准备/打印」而非「分发中」——分发窗口短且状态在 dispatcher 私有集合里；
  //   机端上传期（状态=准备中/切片中/打印中）才真正挤带宽。
  const busyUploading = ['准备中', '切片中', '打印中'].includes(String(printer.status || ''))
    || String(printer.gcodeState || '').toUpperCase() === 'PREPARE';
  if (busyUploading) {
    if (!st.uploadPausedLogged) {
      st.uploadPausedLogged = true;
      log(`${name} 机端上传/开打中——录像让位拉流（上传是刚需，避免上传通道被掐），5 分钟后复查`);
    }
    scheduleLoop(name, STALE_RETRY_MS);
    return;
  }
  st.uploadPausedLogged = false;
  if (activeFfmpeg >= MAX_CONCURRENT) { scheduleLoop(name, 30000); return; } // 资源护栏满载让路，不计失败
  const tier = currentTier(name);
  const r = await recordSegment(printer, tier);
  if (!started) return; // 停机竞态：不再续排
  if (r.ok) {
    st.failCount = 0;
    if (printer.camera === 'mjpeg' && r.wallMs > 120000 && r.wallMs < 1800000) {
      // 帧率自校准：墙钟≈段时长即 F 准；偏差即真值比例（见头注）——仅干净收尾且耗时在 sane 窗内
      const prev = mjpegFps.get(name) || initialFps(printer);
      const next = calibrateFps(prev, r.wallMs);
      mjpegFps.set(name, next);
      if (Math.abs(next - prev) / prev > 0.1) {
        log(`${name} MJPEG 帧率自校准: ${prev} → ${next} fps（墙钟 ${(r.wallMs / 60000).toFixed(1)}min）`);
      }
    }
    // v188（曼波 2026-12-19 归因令「最近才出现=程序问题」）：RTSPS 常驻拉流与 MQTT/FTPS
    // 挤同一根 WiFi 链路把 FN-LINK 压垮（connack 量级 ×40 实证：11 月 200-250/天 → v181
    // 上线后 8700-10100/天，H2D 断网从 12-15 起爆发）。timelapse 档加呼吸间隔：录完一段
    // 歇 VISUAL_TIMELAPSE_GAP_MS（默认 20 分钟）再拉——延时档覆盖密度 1/3，print 档
    // （在打+尾随 30min）不受影响仍连续；视觉验收拍照走独立通道零损失。
    // v192（12-19 晚实锤）：**呼吸间隔原先只作用于 RTSP 一条通道**（`camera === 'rtsp'`）——
    // 闪铸（A5P/C5P）与 A1mini/P1S 走 MJPEG 通道，全程无间隔（每 5s 续段、帧率自校准
    // 实测能到 10→16 fps 量级），等于「只给 RTSP 那台限了流，MJPEG 那几台照旧全速拉」。
    // 实证代价：12-19 晚 C5P 录像段连续超时（拉流挂死态自退）→ 8898 与 8080 双 timeout
    // （整机网络层卡死）→ 轮询 5 连败；断路器停拉流后仍未回线。同批 A5P 反而恢复——
    // 它挂着取件闸，v190 的「持闸期录像让位」正好让它停拉流。
    // 教训：v188 的因果（拉流与状态链路争同一根 WiFi）只验了 RTSP 就推广到全机型，
    // 属「拿一台的先例硬套另一台」变种——通道不同则负载形态不同（MJPEG 经本地代理 +
    // 闪铸 8080 单客户端 + 帧率高 1~2 个数量级），须逐通道核。
    // v192 修法：呼吸间隔**按通道分档**——MJPEG 通道用更短间隔（默认 5min，
    // 可 env 覆盖 VISUAL_MJPEG_GAP_MS）；延时档（不在打）才限，print 档（在打+尾随
    // 30min）仍连续（打印全程录像是 v181 的核心价值，不动）。
    const gap = printer.camera === 'rtsp'
      ? TIMELAPSE_GAP_MS
      : (printer.camera === 'mjpeg' ? MJPEG_TIMELAPSE_GAP_MS : 5000);
    if (tier === 'timelapse') {
      scheduleLoop(name, gap);
    } else {
      scheduleLoop(name, 5000);
    }
  } else {
    // v192（12-19 晚实锤）：挂死态（watchdogFired=段超时）单列计数——
    // 拉流挂死 = 这台的流/链路此刻极不健康（12-19 晚 C5P 实证：段超时连发 → 8898+8080
    // 双 timeout → 整机网络层卡死、断路器停拉流后仍未回线）。普通失败 15s 后再试，
    // 挂死态再 15s 重轰就是持续加害——挂死态单列，≥WATCHDOG_BACKOFF_AFTER 次即长退避
    // （默认 30min），让链路自己缓过来。failCount（普通失败）不占挂死态名额。
    if (r.watchdogFired) {
      st.watchdogFailCount = (st.watchdogFailCount || 0) + 1;
      warn(`${name} 拉流挂死（第 ${st.watchdogFailCount}/${WATCHDOG_BACKOFF_AFTER} 次段超时）——拉流对链路是持续加害，长退避 ${Math.round(WATCHDOG_BACKOFF_MS / 60000)} 分钟让链路自愈`);
      if (st.watchdogFailCount >= WATCHDOG_BACKOFF_AFTER) {
        st.backoffUntil = Date.now() + WATCHDOG_BACKOFF_MS;
        st.watchdogFailCount = 0;
        scheduleLoop(name, WATCHDOG_BACKOFF_MS + 500);
        return;
      }
      scheduleLoop(name, 15000);
      return;
    }
    st.failCount += 1;
    warn(`${name} 录段失败（第 ${st.failCount}/${FAIL_BACKOFF_AFTER} 次）: ${r.error}`);
    if (st.failCount >= FAIL_BACKOFF_AFTER) {
      st.backoffUntil = Date.now() + FAIL_BACKOFF_MS;
      st.failCount = 0;
      warn(`${name} 连续 ${FAIL_BACKOFF_AFTER} 次失败——退避 10 分钟（疑似离线/流不可用）`);
      scheduleLoop(name, FAIL_BACKOFF_MS + 500);
    } else {
      scheduleLoop(name, 15000);
    }
  }
}

/** 机队/打印窗口轮询（30s）：printing 池命中即续期 printUntil；机队名单变化增删循环 */
function pollMachines() {
  if (!started) return;
  try {
    const dispatcher = require('./dispatcher');
    const printing = dispatcher.getPrintingSnapshot();
    const now = Date.now();
    for (const t of printing) {
      if (t && t.printer) printUntil.set(t.printer, now + TAIL_MIN * 60000);
    }
  } catch (err) {
    warn('printing 池轮询失败:', err.message);
  }
  try {
    const manager = require('../printer/manager');
    const camMachines = manager.getApiStates().filter((p) => p.camera === 'rtsp' || p.camera === 'mjpeg');
    const seen = new Set();
    for (const p of camMachines) {
      seen.add(p.name);
      if (!loops.has(p.name)) {
        loops.set(p.name, { timer: null, failCount: 0, backoffUntil: 0, uploadPausedLogged: false });
        if (p.camera === 'mjpeg') mjpegFps.set(p.name, initialFps(p));
        log(`${p.name} 录制循环启动（通道：${p.camera === 'rtsp' ? 'RTSP 直连' : `本地 MJPEG 代理 @${mjpegFps.get(p.name)}fps 起步`}${p.camera === 'mjpeg' ? '，自校准中' : ''}）`);
        scheduleLoop(p.name, 2000 + Math.floor(Math.random() * 8000)); // 错峰起跑，防六机同秒拉流
      }
    }
    for (const [name, st] of loops) {
      if (!seen.has(name)) {
        if (st.timer) { clearTimeout(st.timer); st.timer = null; }
        loops.delete(name);
        log(`${name} 已不在机队名单，录制循环停止（在飞段由 -t 自然收尾）`);
      }
    }
  } catch (err) {
    warn('机队轮询失败:', err.message);
  }
}

// ---------- NAS 推送（本地缓冲 → NAS；推成功删本地） ----------

/** 解析 index.jsonl → Map<file相对路径, 末次条目>（pushed 状态按末次行算） */
function indexLastStates() {
  const map = new Map();
  let text = '';
  try { text = fs.readFileSync(INDEX_FILE, 'utf8'); } catch { return map; }
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line);
      if (e && e.file) map.set(e.file, e);
    } catch { /* 脏行跳过 */ }
  }
  return map;
}

function listDirs(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => path.join(dir, d.name));
  } catch { return []; }
}

function listFiles(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isFile()).map((d) => d.name);
  } catch { return []; }
}

/** 待推送文件清单：缓冲目录全量 mp4（按 mtime 升序），段位取自索引末次条目 */
function pendingFiles() {
  const lastState = indexLastStates();
  const out = [];
  for (const printerDir of listDirs(BUFFER_DIR)) {
    for (const dateDir of listDirs(printerDir)) {
      for (const f of listFiles(dateDir)) {
        if (!/\.mp4$/i.test(f)) continue;
        const abs = path.join(dateDir, f);
        const rel = path.posix.join(path.basename(printerDir), path.basename(dateDir), f);
        const st = lastState.get(rel);
        let bytes = 0;
        let mtimeMs = 0;
        try {
          const stat = fs.statSync(abs);
          bytes = stat.size;
          mtimeMs = stat.mtimeMs;
        } catch { continue; }
        out.push({
          abs,
          rel,
          bytes,
          mtimeMs,
          printer: path.basename(printerDir),
          printerName: (st && st.printer) || path.basename(printerDir),
          date: path.basename(dateDir),
          segment: (st && st.segment) || (/_timelapse\.mp4$/.test(f) ? 'timelapse' : 'print'),
        });
      }
    }
  }
  out.sort((a, b) => a.mtimeMs - b.mtimeMs);
  return out;
}

function stripErr(s) {
  return String(s || '').trim().slice(-300);
}

/** 远端 mkdir -p（scp 不建目录，先垫一层） */
function sshMkdir(remoteDir) {
  return new Promise((resolve, reject) => {
    execFile(
      'ssh',
      ['-p', String(NAS.port), '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15',
        `${NAS.user}@${NAS.host}`, `mkdir -p ${shQuote(remoteDir)}`],
      { timeout: 30000, windowsHide: true },
      (err, _out, se) => (err ? reject(new Error(`ssh mkdir 失败: ${stripErr(se || err.message)}`)) : resolve())
    );
  });
}

function scpFile(localFile, remoteTarget) {
  return new Promise((resolve, reject) => {
    execFile(
      'scp',
      ['-P', String(NAS.port), '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', localFile, remoteTarget],
      { timeout: 15 * 60000, windowsHide: true },
      (err, _out, se) => (err ? reject(new Error(`scp 失败: ${stripErr(se || err.message)}`)) : resolve())
    );
  });
}

/** NAS 推送串行链：一轮推完/首个失败即歇；失败退避 5min（计数日志）。
 *  已有挂起唤醒时更近的请求可提前（新段录完 3s 即检查推送，不被上一轮退避压 5min） */
function schedulePush(ms) {
  if (!started || pushBusy) return;
  const target = Date.now() + ms;
  if (pushTimer && target >= pushDeadline) return;
  if (pushTimer) clearTimeout(pushTimer);
  pushDeadline = target;
  pushTimer = after(ms, () => {
    pushTimer = null;
    pushDeadline = 0;
    pushPending().catch((err) => warn('NAS 推送循环异常:', err.message));
  });
}

async function pushPending() {
  if (pushBusy || !started) return;
  pushBusy = true;
  try {
    for (const f of pendingFiles()) {
      if (!started) return;
      const remoteDir = `${NAS.dir}/${f.printer}/${f.date}`;
      try {
        await sshMkdir(remoteDir);
        await scpFile(f.abs, `${NAS.user}@${NAS.host}:${shQuote(`${remoteDir}/`)}`);
      } catch (err) {
        pushFailCount += 1;
        warn(`NAS 推送失败（连续第 ${pushFailCount} 次，${PUSH_RETRY_MS / 60000} 分钟后重试）${f.rel}:`, err.message);
        return; // NAS 不可用时首个失败即整轮歇——不逐文件空转
      }
      try { fs.unlinkSync(f.abs); } catch (err) { warn('已推段本地删除失败:', err.message); }
      appendIndex({ ts: Date.now(), printer: f.printerName, file: f.rel, segment: f.segment, bytes: f.bytes, pushed: true });
      if (pushFailCount) {
        log(`NAS 推送恢复（此前连续失败 ${pushFailCount} 次）`);
        pushFailCount = 0;
      }
      log(`已推 NAS 并清本地缓冲: ${f.rel}（${(f.bytes / 1048576).toFixed(1)}MB）`);
    }
  } finally {
    pushBusy = false;
    if (started) schedulePush(PUSH_RETRY_MS);
  }
}

// ---------- 观测面（GET /api/printers/visual-archive/segments 消费） ----------

/** index.jsonl 尾部 n 条（>2MB 只读尾块，丢半个首行；脏行跳过） */
function tailIndex(n) {
  let text = '';
  try {
    const stat = fs.statSync(INDEX_FILE);
    if (stat.size > 2 * 1024 * 1024) {
      const fd = fs.openSync(INDEX_FILE, 'r');
      const buf = Buffer.alloc(2 * 1024 * 1024);
      fs.readSync(fd, buf, 0, buf.length, Math.max(0, stat.size - buf.length));
      fs.closeSync(fd);
      text = buf.toString('utf8');
      const nl = text.indexOf('\n');
      if (nl >= 0) text = text.slice(nl + 1);
    } else {
      text = fs.readFileSync(INDEX_FILE, 'utf8');
    }
  } catch { return []; }
  const lines = text.split('\n').filter((l) => l.trim());
  const out = [];
  for (const line of lines.slice(-n)) {
    try { out.push(JSON.parse(line)); } catch { /* 脏行跳过 */ }
  }
  return out;
}

/** 本地缓冲统计：per 机 段数/字节/待推送（索引末次 pushed 状态） */
function bufferStats() {
  const lastState = indexLastStates();
  const printers = [];
  let totalFiles = 0;
  let totalBytes = 0;
  let totalPending = 0;
  for (const printerDir of listDirs(BUFFER_DIR)) {
    let files = 0;
    let bytes = 0;
    let pending = 0;
    for (const dateDir of listDirs(printerDir)) {
      for (const f of listFiles(dateDir)) {
        if (!/\.mp4$/i.test(f)) continue;
        let sz = 0;
        try { sz = fs.statSync(path.join(dateDir, f)).size; } catch { continue; }
        const rel = path.posix.join(path.basename(printerDir), path.basename(dateDir), f);
        const st = lastState.get(rel);
        files += 1;
        bytes += sz;
        if (!st || !st.pushed) pending += 1;
      }
    }
    if (files > 0) printers.push({ name: path.basename(printerDir), files, bytes, pending });
    totalFiles += files;
    totalBytes += bytes;
    totalPending += pending;
  }
  return { printers, totalFiles, totalBytes, totalPending, pushFailCount };
}

/** NAS 目录统计（ssh du -sb，10s 超时——NAS 掉线端点不挂，回 ok:false） */
function nasSummary() {
  return new Promise((resolve) => {
    execFile(
      'ssh',
      ['-p', String(NAS.port), '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8',
        `${NAS.user}@${NAS.host}`, `cd ${shQuote(NAS.dir)} 2>/dev/null && du -sb -- */ 2>/dev/null || true`],
      { timeout: 10000, windowsHide: true },
      (err, stdout, se) => {
        if (err) return resolve({ ok: false, error: stripErr(se || err.message) });
        const printers = {};
        for (const line of String(stdout).split(/\r?\n/)) {
          const m = line.match(/^(\d+)\s+(.+?)\/+\s*$/);
          if (m) printers[m[2]] = Number(m[1]);
        }
        resolve({ ok: true, dir: `${NAS.dir}/`, printers });
      }
    );
  });
}

/** 端点聚合：index 尾部 200 条 + 本地缓冲统计 + NAS 统计 */
async function getArchiveSummary() {
  return {
    bufferDir: BUFFER_DIR,
    segmentSeconds: SEGMENT_SEC,
    tailMinutes: TAIL_MIN,
    index: tailIndex(200),
    buffer: bufferStats(),
    nas: await nasSummary(),
  };
}

// ---------- 生命周期 ----------

/** 打印事件标记（供索引）：dispatcher/jobEvent 侧调用——{ts,printer,event,detail} 行
 *  v224（曼波 12-27 令「录像功能全面停止」）：VISUAL_ARCHIVE_ENABLED=0 时索引行也不再写
 *  （start() 不启动循环 + recordEvent 早退双闸——素材保留不删） */
function recordEvent(printerName, type, detail) {
  if (process.env.VISUAL_ARCHIVE_ENABLED === '0') return;
  appendIndex({
    ts: Date.now(),
    printer: printerName || '',
    event: String(type || ''),
    detail: detail == null ? '' : String(detail),
  });
}

function hookShutdown() {
  if (shutdownHooked) return;
  shutdownHooked = true;
  const onSignal = () => stop();
  process.once('SIGINT', onSignal); // 只杀本模块的 ffmpeg/定时器，不改终止语义（与 index.js 的 gracefulShutdown 各管各的）
  process.once('SIGTERM', onSignal);
}

function stop() {
  started = false;
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  if (pushTimer) { clearTimeout(pushTimer); pushTimer = null; pushDeadline = 0; }
  for (const [name, st] of loops) {
    if (st.timer) { clearTimeout(st.timer); st.timer = null; }
  }
  loops.clear();
  for (const proc of liveProcs) killTree(proc);
  liveProcs.clear();
}

/**
 * 模块启动（index.js startServer 尾部接线）：机队轮询 30s + NAS 推送循环。
 * VISUAL_ARCHIVE_ENABLED=0 可整体禁用；ffmpeg 缺失时如实降级（其余功能不受影响）。
 */
function start() {
  if (started) return;
  if (process.env.VISUAL_ARCHIVE_ENABLED === '0') {
    log('已禁用（VISUAL_ARCHIVE_ENABLED=0）');
    return;
  }
  if (!fs.existsSync(FFMPEG)) {
    warn(`ffmpeg 不存在: ${FFMPEG}——录像归档未启动（其余功能不受影响）`);
    return;
  }
  started = true;
  log(`全机型视频流监听归档启动：缓冲 ${BUFFER_DIR} → NAS ${NAS.user}@${NAS.host}:${NAS.port}${NAS.dir}/（${SEGMENT_SEC / 60} 分钟/段，打印档尾随 ${TAIL_MIN} 分钟，并发 ffmpeg ≤${MAX_CONCURRENT}）`);
  pollMachines();
  pollTimer = setInterval(pollMachines, POLL_MS);
  if (pollTimer.unref) pollTimer.unref();
  schedulePush(30 * 1000); // 启动 30s 后先清一轮积压
  hookShutdown();
}

module.exports = {
  start,
  stop,
  recordEvent,
  getArchiveSummary,
  buildFfmpegArgs,
  // ---- 单测钩子（纯逻辑/临时缓冲目录，不触发真实录制与 NAS） ----
  _test: {
    BUFFER_DIR,
    INDEX_FILE,
    NAS,
    SEGMENT_SEC,
    TAIL_MIN,
    sanitizeName,
    shQuote,
    localDateStr,
    localHMStr,
    currentTier,
    printUntil,
    mjpegFps,
    initialFps,
    calibrateFps,
    appendIndex,
    tailIndex,
    bufferStats,
    pendingFiles,
    indexLastStates,
  },
};
