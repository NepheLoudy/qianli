// ffmpeg 分片上传（sshd 频率保护：4 片×20MB 单连接逐片传+服务器合并校验）
require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const fs = require('fs');
const path = require('path');
const SRC = process.argv[2];
const SIZE = fs.statSync(SRC).size;
const CHUNK = 20 * 1024 * 1024;
const N = Math.ceil(SIZE / CHUNK);
function connectOnce() {
  return new Promise((res, rej) => {
    const conn = new Client();
    conn.on('ready', () => res(conn));
    conn.on('error', rej);
    conn.connect({
      host: process.env.DEPLOY_HOST, port: Number(process.env.DEPLOY_PORT || 22),
      username: process.env.DEPLOY_USER, password: process.env.DEPLOY_PASSWORD,
      readyTimeout: 20000, keepaliveInterval: 5000,
    });
  });
}
(async () => {
  for (let i = 0; i < N; i++) {
    const start = i * CHUNK;
    const end = Math.min(SIZE, start + CHUNK);
    const partFile = path.join(__dirname, `tmp-ff-part-${i}`);
    fs.copyFileSync(SRC, partFile); // 简化：直接整文件分片读
    const buf = Buffer.alloc(end - start);
    const fd = fs.openSync(SRC, 'r');
    fs.readSync(fd, buf, 0, end - start, start);
    fs.closeSync(fd);
    fs.writeFileSync(partFile, buf);
    const conn = await connectOnce();
    await new Promise((res, rej) => {
      conn.sftp((err, sftp) => {
        if (err) return rej(err);
        sftp.fastPut(partFile, `C:/qianli/tmp-ff-part-${i}`, (e2) => e2 ? rej(e2) : res());
      });
    });
    conn.end();
    fs.unlinkSync(partFile);
    console.log(`part ${i + 1}/${N} uploaded (${end - start} bytes)`);
    await new Promise((r) => setTimeout(r, 2000));
  }
  // 合并+校验
  const conn = await connectOnce();
  const cmd = `cat /c/qianli/tmp-ff-part-* > /c/qianli/opt/bambu-print-server/bin/ffmpeg.exe 2>/dev/null || (mkdir -p /c/qianli/opt/bambu-print-server/bin && cat /c/qianli/tmp-ff-part-* > /c/qianli/opt/bambu-print-server/bin/ffmpeg.exe) && ls -la /c/qianli/opt/bambu-print-server/bin/ffmpeg.exe && rm /c/qianli/tmp-ff-part-* && md5sum /c/qianli/opt/bambu-print-server/bin/ffmpeg.exe`;
  await new Promise((res, rej) => {
    conn.exec(cmd, (err, stream) => {
      if (err) return rej(err);
      let out = '';
      stream.on('data', (d) => { out += d.toString(); });
      stream.on('close', () => { console.log(out.trim()); res(); });
    });
  });
  conn.end();
  console.log('local md5:', require('crypto').createHash('md5').update(fs.readFileSync(SRC)).digest('hex'));
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
