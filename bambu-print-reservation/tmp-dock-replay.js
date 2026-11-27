// dock 挂载时序复现：index.html 的 loadList 在 dock build 前就广播过一轮？
process.env.NODE_ENV = 'test';
const fs = require('fs');
const html = fs.readFileSync('public/index.html', 'utf8');
// script 顺序：fleet-dock.js 在前还是后
const dockPos = html.indexOf('fleet-dock.js');
const mainScript = html.indexOf('<script>', html.indexOf('loadList'));
console.log('fleet-dock.js 引用位置:', dockPos, '| 主脚本位置:', mainScript);
// dock 的 render override 是包在 dock 内部还是全局 render
console.log('dock 覆写 render?:', /var _origRender = render;/.test(html.match(/fleet-dock.js[^<]*/) ? '' : ''));
