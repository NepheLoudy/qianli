// 帧库拉帧助手（一次性工具）：从服务器快照白名单端点拉帧入列
// 用法：node _pull-frame.js <机目录名> <服务器帧文件名> <本地输出名>
// 服务器目录名含中文（闪铸A5P/闪铸C5P）——路径编码在 node 内做，绕开 shell 转义地狱
const fs = require('fs');
const path = require('path');

const printerDir = process.argv[2];
const remoteFile = process.argv[3];
const outName = process.argv[4] || remoteFile;
if (!printerDir || !remoteFile) {
  console.error('用法: node _pull-frame.js <机目录名> <服务器帧名> [本地名]');
  process.exit(1);
}

const envText = fs.readFileSync(path.join(__dirname, '../../../.env'), 'utf8');
const token = (envText.match(/^API_TOKEN=(.+)$/m) || [])[1] || '';
const winPath = 'C:\\home\\qianli\\bambu-data\\snapshots\\' + printerDir + '\\' + remoteFile;
const url = 'http://192.168.31.57:3001/api/dispatch/receipt/snapshot?file=' + encodeURIComponent(winPath);

fetch(url, { headers: { 'X-API-Token': token } }).then(async (res) => {
  const buf = Buffer.from(await res.arrayBuffer());
  const out = path.join(__dirname, printerDir, outName);
  fs.writeFileSync(out, buf);
  if (buf.length < 5000) {
    console.error(`FAIL ${printerDir}/${outName}: ${buf.length}B（疑似错误响应: ${buf.toString().slice(0, 80)}）`);
    process.exit(1);
  }
  console.log(`OK ${printerDir}/${outName}: ${buf.length}B`);
}).catch((e) => { console.error('FETCH-FAIL:', e.message); process.exit(1); });
