// 临时（服务器端）：曼波假设验证——RTSP 首帧=陈旧帧？丢前 N 帧后抓，亮度/新鲜度对比
const path = require('path');
process.chdir('C:/qianli/opt/bambu-print-server');
const pm = require('./src/printer/manager');
const { execFile } = require('child_process');
const fs = require('fs');

const FFMPEG = path.join(__dirname, 'bin', 'ffmpeg.exe') || 'bin/ffmpeg.exe';
const FF = fs.existsSync('bin/ffmpeg.exe') ? 'bin/ffmpeg.exe' : FFMPEG;

function grabFrame(st, code, skipN, tag) {
  return new Promise((resolve) => {
    const out = `C:/home/qianli/bambu-data/snapshots/X1C/warmup-${tag}-${skipN}-${Date.now().toString(36)}.jpg`;
    const args = ['-rtsp_transport', 'tcp', '-i', `rtsps://bblp:${code}@${st.host}:322/streaming/live/1`,
      '-vf', `select=gte(n\\,${skipN})`, '-frames:v', '1', '-q:v', '3', '-y', out];
    execFile(FF, args, { timeout: 30000, windowsHide: true }, (err) => {
      if (err || !fs.existsSync(out) || fs.statSync(out).size < 2000) return resolve({ ok: false, out, err: (err && err.message) || 'small' });
      resolve({ ok: true, out });
    });
  });
}

function meanLuma(p) {
  return require('jimp').read(p).then((img) => {
    let sum = 0, n = 0;
    img.scan(0, 0, img.bitmap.width, img.bitmap.height, function (x, y, idx) {
      sum += 0.299 * this.bitmap.data[idx] + 0.587 * this.bitmap.data[idx + 1] + 0.114 * this.bitmap.data[idx + 2];
      n++;
    });
    return n ? sum / n : null;
  });
}

(async () => {
  try {
    pm.ensureAllConnections && pm.ensureAllConnections();
    let st = null, client = null;
    for (let i = 0; i < 30; i++) {
      st = pm.getApiStates().find((p) => p.name === 'X1C');
      try { client = st && pm.getClient(st.id); } catch { client = null; }
      if (st && client && client.connected) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    if (!st || !client || !client.connected) { console.log('X1C 连接未就绪'); process.exit(0); }
    const code = st.accessCode;

    // 关灯态：首帧 vs 丢 30 帧
    await client.lightControl(false, 'chamber_light');
    await new Promise((r) => setTimeout(r, 3000));
    for (const n of [1, 30]) {
      const r1 = await grabFrame(st, code, n, 'off');
      console.log(`关灯 丢${n}帧:`, r1.ok ? (await meanLuma(r1.out)).toFixed(1) : 'FAIL ' + r1.err, r1.out);
    }

    // 开灯态：首帧 vs 丢 30 帧 vs 丢 60 帧
    await client.lightControl(true, 'chamber_light');
    await new Promise((r) => setTimeout(r, 1500));
    for (const n of [1, 30, 60]) {
      const r2 = await grabFrame(st, code, n, 'on');
      console.log(`开灯 丢${n}帧:`, r2.ok ? (await meanLuma(r2.out)).toFixed(1) : 'FAIL ' + r2.err, r2.out);
    }
    await client.lightControl(false, 'chamber_light');
  } catch (e) { console.log('ERR', e.message); }
  setTimeout(() => process.exit(0), 1500);
})();
