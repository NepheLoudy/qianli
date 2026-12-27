/**
 * 全机型视频流监听归档纯逻辑单测（v181，不连打印机/NAS/ffmpeg）：
 *   ffmpeg 命令模板（两通道 × 两档位 + raw mjpeg 强制帧率）/ 帧率自校准 /
 *   打印窗口档衰减 / index.jsonl 读写与推送状态合并 / 待推送清单 / 文件名与远端路径安全化。
 *   用法：node test/visual-recorder-test.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

// 隔离（必须在 require 前设置）：缓冲目录指向临时目录，机队零台，代理端口与令牌定值
process.env.VISUAL_BUFFER_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'visual-recorder-'));
process.env.VISUAL_ARCHIVE_ENABLED = '1'; // v224：.env 已置 0 停录——单测显式打开（dotenv 不覆盖已设 env）
process.env.API_TOKEN = 'unit-test-token';
process.env.PORT = '3001';
process.env.PRINTER_HOSTS = '';
process.env.PRINTER_ACCESS_CODES = '';
process.env.PRINTER_SERIALS = '';
process.env.PRINTER_NAMES = '';
process.env.PRINTER_MODELS = '';

const { buildFfmpegArgs, recordEvent, _test } = require('../src/services/visualRecorder');
const {
  BUFFER_DIR, INDEX_FILE, SEGMENT_SEC, TAIL_MIN, NAS,
  sanitizeName, shQuote, localDateStr, localHMStr,
  currentTier, printUntil, mjpegFps, initialFps, calibrateFps,
  appendIndex, tailIndex, bufferStats, pendingFiles, indexLastStates,
} = _test;

let failures = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`✓ ${name}`);
  } catch (err) {
    failures++;
    console.error(`✗ ${name} — ${err.message}`);
  }
}

const H2D = { id: 1, name: 'H2D', camera: 'rtsp', host: '192.168.2.10', accessCode: '12345678' };
const P1S = { id: 6, name: 'P1S', camera: 'mjpeg', host: '192.168.2.16', brand: 'bambu' };

// ---------- buildFfmpegArgs：RTSP 直连（H2D/X1C） ----------
check('RTSP print 档：-rtsp_transport tcp 在 -i 前 + rtsps URL + -c:v copy 零损失', () => {
  const args = buildFfmpegArgs(H2D, 'print', 'C:/x/%H-%M_print.mp4');
  const iIn = args.indexOf('-i');
  assert.ok(args.includes('-rtsp_transport') && args.indexOf('-rtsp_transport') < iIn, '-rtsp_transport 必须在 -i 前');
  assert.equal(args[iIn + 1], 'rtsps://bblp:12345678@192.168.2.10:322/streaming/live/1');
  assert.ok(args.includes('-c:v') && args[args.indexOf('-c:v') + 1] === 'copy', 'print 档 RTSP 须 -c:v copy');
  assert.ok(!args.includes('-r'), 'print 档不得限帧率');
});

check('RTSP timelapse 档：libx264 CRF 28 + -r 4', () => {
  const args = buildFfmpegArgs(H2D, 'timelapse', 'C:/x/%H-%M_timelapse.mp4');
  const iCrf = args.indexOf('-crf');
  assert.equal(args[iCrf + 1], '28');
  assert.equal(args[args.indexOf('-r') + 1], '4');
  assert.ok(args.includes('libx264'));
});

check('RTSP 缺 accessCode → 明确报错', () => {
  assert.throws(() => buildFfmpegArgs({ ...H2D, accessCode: '' }, 'print', 'x.mp4'), /accessCode/);
});

// ---------- buildFfmpegArgs：本地 MJPEG 代理（P1S/A1mini/闪铸） ----------
check('MJPEG print 档：-f mjpeg -framerate F + -headers 带 X-API-Token+CRLF + CRF 20 不限帧率', () => {
  const args = buildFfmpegArgs(P1S, 'print', 'C:/x/%H-%M_print.mp4', 0.5);
  const iF = args.indexOf('-f');
  assert.equal(args[iF + 1], 'mjpeg', '须强制 raw mjpeg 解复用器（mpjpeg 时基脱钩，见模块头注）');
  assert.equal(args[args.indexOf('-framerate') + 1], '0.5');
  const iHead = args.indexOf('-headers');
  assert.ok(iHead > 0, '须有 -headers（ffmpeg HTTP 头语法，不是 -H）');
  assert.equal(args[iHead + 1], 'X-API-Token: unit-test-token\r\n');
  assert.ok(!args.includes('-use_wallclock_as_timestamps'), 'wallclock 实测不可用，不得出现');
  assert.equal(args[args.indexOf('-i') + 1], 'http://127.0.0.1:3001/api/printers/6/camera/mjpeg');
  assert.equal(args[args.indexOf('-crf') + 1], '20');
  assert.ok(!args.includes('-r'), 'print 档保持流原生节拍（F≈实际帧率）');
});

check('MJPEG 未传帧率 → 品牌起步值兜底（bambu 0.5 / 闪铸 10）', () => {
  const bambu = buildFfmpegArgs(P1S, 'print', 'x.mp4');
  assert.equal(bambu[bambu.indexOf('-framerate') + 1], '0.5');
  const ff = buildFfmpegArgs({ ...P1S, brand: 'flashforge' }, 'timelapse', 'x.mp4');
  assert.equal(ff[ff.indexOf('-framerate') + 1], '10');
  assert.equal(initialFps({ brand: 'flashforge' }), 10);
  assert.equal(initialFps({ brand: 'bambu' }), 0.5);
});

check('MJPEG timelapse 档：CRF 28 + -r 4（0.5fps 补帧/快流抽帧到 4fps）', () => {
  const args = buildFfmpegArgs(P1S, 'timelapse', 'C:/x/%H-%M_timelapse.mp4', 0.5);
  assert.equal(args[args.indexOf('-crf') + 1], '28');
  assert.equal(args[args.indexOf('-r') + 1], '4');
});

check('MJPEG 缺 API_TOKEN → 明确报错', () => {
  const saved = process.env.API_TOKEN;
  process.env.API_TOKEN = '';
  try {
    assert.throws(() => buildFfmpegArgs(P1S, 'print', 'x.mp4'), /API_TOKEN/);
  } finally {
    process.env.API_TOKEN = saved;
  }
});

check('分段口径：-t == -segment_time == 600 + -reset_timestamps 1 + -strftime 1 + -an', () => {
  const args = buildFfmpegArgs(H2D, 'print', 'C:/x/%H-%M_print.mp4');
  assert.equal(args[args.indexOf('-t') + 1], String(SEGMENT_SEC));
  assert.equal(args[args.indexOf('-segment_time') + 1], String(SEGMENT_SEC));
  assert.equal(args[args.indexOf('-reset_timestamps') + 1], '1');
  assert.equal(args[args.indexOf('-strftime') + 1], '1');
  assert.equal(args[args.indexOf('-strftime') + 1], '1');
  assert.ok(args.includes('-an'), '无音频源须显式 -an');
  assert.ok(args.includes('-y') && args.includes('-nostdin'));
});

check('未知画面通道 → 明确报错', () => {
  assert.throws(() => buildFfmpegArgs({ ...H2D, camera: null }, 'print', 'x.mp4'), /不支持录像/);
});

// ---------- 打印窗口档衰减（end 后保持 TAIL_MIN 再切延时档） ----------
check('打印窗口档衰减：续期在打=print，衰减尽=timelapse', () => {
  const name = '衰减测试机';
  const now = Date.now();
  printUntil.set(name, now + TAIL_MIN * 60000);
  assert.equal(currentTier(name), 'print');
  printUntil.set(name, now - 1);
  assert.equal(currentTier(name), 'timelapse');
  printUntil.delete(name);
});

// ---------- MJPEG 帧率自校准（F←段时长×F/墙钟耗时，clamp [0.1,30]） ----------
check('帧率自校准：墙钟=段时长 → F 不动；墙钟 4×段长 → F÷4 收敛到真值', () => {
  assert.equal(calibrateFps(2, SEGMENT_SEC * 1000), 2, '准时 → F 不动');
  assert.equal(calibrateFps(2, SEGMENT_SEC * 4 * 1000), 0.5, '墙钟 4× → F=0.5（repro6 F4 实测形态）');
  assert.equal(calibrateFps(0.5, SEGMENT_SEC * 1000 / 2), 1, '墙钟半程 → F 翻倍');
  assert.equal(calibrateFps(100, SEGMENT_SEC * 1000), 30, '上限 clamp 30');
  assert.equal(calibrateFps(0.01, SEGMENT_SEC * 1000), 0.1, '下限 clamp 0.1');
});

check('mjpegFps 状态表可读写（loopTick 校准消费面）', () => {
  mjpegFps.set('校准机', 12.34);
  assert.equal(mjpegFps.get('校准机'), 12.34);
  mjpegFps.delete('校准机');
});

// ---------- 命名与远端路径安全化 ----------
check('机名安全化：剥文件系统敌对字符，中文机名原样保留', () => {
  assert.equal(sanitizeName('闪铸A5P'), '闪铸A5P');
  assert.equal(sanitizeName('a/b\\c:d*e?f"g<h>i|j'), 'a_b_c_d_e_f_g_h_i_j');
  assert.equal(sanitizeName('   '), 'printer');
});

check('scp 远端路径单引号包裹（单引号自身逃逸）', () => {
  assert.equal(shQuote('/mnt/x'), `'/mnt/x'`);
  assert.equal(shQuote("a'b"), "'a'\\''b'");
});

check('日期/时刻命名：YYYY-MM-DD 与 HH-MM 两位补零', () => {
  const d = new Date(2026, 11, 14, 3, 5); // 本地时区 2026-12-14 03:05
  assert.equal(localDateStr(d), '2026-12-14');
  assert.equal(localHMStr(d), '03-05');
});

// ---------- index.jsonl：段行/事件行/推送状态合并 ----------
check('段行落盘 + pushed:false→true 末次状态合并', () => {
  const rel = `P1S/${localDateStr(new Date())}/03-05_print.mp4`;
  appendIndex({ ts: 1, printer: 'P1S', file: rel, segment: 'print', bytes: 100, pushed: false });
  appendIndex({ ts: 2, printer: 'P1S', file: rel, segment: 'print', bytes: 100, pushed: true });
  assert.equal(indexLastStates().get(rel).pushed, true);
  const idx = tailIndex(200);
  assert.ok(idx.length >= 2 && idx[idx.length - 1].pushed === true);
});

check('recordEvent：打印事件标记行（event/detail 字段）', () => {
  recordEvent('H2D', 'start', '应用单 2026B');
  const last = tailIndex(10).pop();
  assert.equal(last.event, 'start');
  assert.equal(last.printer, 'H2D');
  assert.equal(last.detail, '应用单 2026B');
});

// ---------- 缓冲统计与待推送清单（临时缓冲目录实盘） ----------
check('pendingFiles/bufferStats：未推=待推，推完=清零', () => {
  const dateDir = path.join(BUFFER_DIR, 'H2D', localDateStr(new Date()));
  fs.mkdirSync(dateDir, { recursive: true });
  const rel = `H2D/${localDateStr(new Date())}/03-05_timelapse.mp4`;
  const abs = path.join(dateDir, '03-05_timelapse.mp4');
  fs.writeFileSync(abs, Buffer.alloc(2048));
  appendIndex({ ts: 3, printer: 'H2D', file: rel, segment: 'timelapse', bytes: 2048, pushed: false });
  assert.equal(pendingFiles().length, 1, '未推段应进待推送清单');
  let stat = bufferStats();
  assert.equal(stat.totalPending, 1);
  assert.equal(stat.printers[0].bytes, 2048);
  appendIndex({ ts: 4, printer: 'H2D', file: rel, segment: 'timelapse', bytes: 2048, pushed: true });
  stat = bufferStats();
  assert.equal(stat.totalPending, 0, '推送后 pending 应清零');
  assert.equal(stat.printers[0].files, 1);
});

check('NAS 目标口径：2222 端口 + visual-archive 根目录', () => {
  assert.equal(NAS.port, 2222);
  assert.equal(NAS.dir, '/mnt/nas_data/visual-archive');
});

check('v188 RTSPS timelapse 呼吸间隔（曼波归因令：v181 常驻拉流把 H2D FN-LINK 压垮——connack ×40 实证）', () => {
  const fs = require('fs');
  const path = require('path');
  const src = fs.readFileSync(path.join(__dirname, '../src/services/visualRecorder.js'), 'utf8');
  // 常量在位且默认 20 分钟（VISUAL_TIMELAPSE_GAP_MS 可 env 覆盖，0=关闭）
  assert.ok(src.includes('TIMELAPSE_GAP_MS = Number(process.env.VISUAL_TIMELAPSE_GAP_MS'), '呼吸间隔常量必须在位（env 可覆盖）');
  // 分流逻辑：timelapse 档按通道分档走长间隔（v192 前只对 RTSP 生效——通道盲区），
  // print 档（在打）仍连续 5s
  assert.ok(/if \(tier === 'timelapse'\)/.test(src), 'timelapse 档必须走呼吸间隔分支');
  assert.ok(/camera === 'rtsp'[\s\S]{0,120}?TIMELAPSE_GAP_MS/.test(src), 'RTSP 通道走长间隔');
  assert.ok(src.includes('scheduleLoop(name, gap)'), 'timelapse 档段间必须走按通道分档的间隔');
  // 失联断路器（傍晚实锤升级：呼吸间隔后 H2D 仍断+C5P 跟断——对失联设备重连轰炸是钉死主因）
  assert.ok(/if \(printer\.stateStale\)/.test(src), 'loopTick 必须有失联断路器');
  assert.ok(src.includes('scheduleLoop(name, STALE_RETRY_MS)'), '失联期间必须停拉流只留复查节拍');
  // v190 持闸让位（004 件实拍被录像占流饿死，闸挂 9.8h 摘不掉——闪铸 8080 单客户端雷复发）
  assert.ok(/if \(printer\.receiptHold\)/.test(src), '持闸期必须让位视觉验收（录像不占流）');
  assert.ok(src.includes('录像让位视觉验收拉流'), '让位需日志点名（可观测）');
  // v192 通道盲区（12-19 晚 C5P 实证：段超时连发 → 8898+8080 双 timeout → 整机失联，
  // 断路器停拉流后仍未回线；同批 A5P 因挂取件闸被 v190 让位反而恢复）
  assert.ok(src.includes('MJPEG_TIMELAPSE_GAP_MS'), 'MJPEG 通道必须有独立呼吸间隔常量（v188 只覆盖 RTSP）');
  assert.ok(!/tier === 'timelapse' && printer\.camera === 'rtsp'/.test(src),
    '呼吸间隔不得只对 rtsp 生效（通道盲区——闪铸/A1mini/P1S 全程无间隔）');
  assert.ok(/camera === 'mjpeg' \? MJPEG_TIMELAPSE_GAP_MS/.test(src),
    'MJPEG 通道必须走自己的间隔（v192 分档）');
  // 挂死态单列计数：段超时是「持续加害」，不得按普通失败 15s 重轰
  assert.ok(src.includes('watchdogFired'), '段超时须有独立标记（watchdogFired）');
  assert.ok(src.includes('watchdogFailCount'), '挂死态须单列计数（不占普通失败名额）');
  assert.ok(src.includes('WATCHDOG_BACKOFF_MS'), '挂死态须有长退避常量');
  assert.ok(src.includes('拉流对链路是持续加害'), '挂死态退避需日志点名（可观测）');
  // v207 上传期让位（12-23 C5P 002 实案：上传 65KB gcode 期间录像 @10fps 全速拉流 → 上传连接被掐
  // terminated → 单白跑；轮询正常 = 机器活网络通，只是上传通道被挤爆）
  assert.ok(src.includes('机端上传/开打中——录像让位拉流'), '上传期让位需日志点名（可观测）');
  assert.ok(src.includes("['准备中', '切片中', '打印中']"), '上传期让位判据须覆盖准备中/切片中/打印中');
  assert.ok(src.includes('uploadPausedLogged'), '上传期让位须有独立日志标记（避免重复刷屏）');

});

console.log(failures === 0 ? '\n全部通过' : `\n${failures} 项失败`);
process.exit(failures === 0 ? 0 : 1);
