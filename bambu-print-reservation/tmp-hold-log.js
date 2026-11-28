// 临时：读灯保持探针的服务器日志
require('dotenv').config({ path: '.env', quiet: true });
const { Client } = require('ssh2');
const conn = new Client();
conn.on('ready', () => {
  conn.exec("cd /c/qianli/opt/bambu-print-server && grep -E '^TS-MARK|^CHAMBER|^FRAME|^REPORT|>>>|^HEARTBEAT|^ERR|未就绪' light-hold.log 2>/dev/null | tail -8", (e2, stream) => {
    if (e2) { console.error(e2.message); process.exit(1); }
    let out = '';
    stream.on('data', (d) => { out += d.toString(); });
    stream.on('close', () => { console.log(out.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').trim() || '(日志还没内容)'); conn.end(); process.exit(0); });
  });
}).connect({
  host: process.env.DEPLOY_HOST, port: Number(process.env.DEPLOY_PORT || 22),
  username: process.env.DEPLOY_USER, password: process.env.DEPLOY_PASSWORD,
  readyTimeout: 20000, keepaliveInterval: 5000,
});
