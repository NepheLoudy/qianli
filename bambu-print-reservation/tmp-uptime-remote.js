// 临时（服务器端）：打印 bambu 进程 uptime
const l = JSON.parse(require('fs').readFileSync('C:/qianli/tmp-pm2j.json', 'utf8'));
const p = l.find((x) => /bambu/i.test(x.name || ''));
console.log('uptime_min:', Math.round((Date.now() - p.pm2_env.pm_uptime) / 60000), '| restarts:', p.pm2_env.restart_time, '| pid:', p.pid);
