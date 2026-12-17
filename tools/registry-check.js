#!/usr/bin/env node
/**
 * registry 交叉校验（2026-12-18 迭代批落地，审查批 evt_036 backlog ①）
 *
 * 校验 dashboard/registry.js 登记与各仓实现一致——防「单一事实来源」自身漂移
 * （2026-12-17 全量审查批已人工核过一轮全通过，本脚本把它工具化，可随手跑/可挂闸门）：
 *   1. dir 存在性：每个 project.dir 目录真实存在
 *   2. pm2 名：pm2Name 在部署目标 pm2 清单里（可选，--pm2 开启；默认跳过不依赖 SSH）
 *   3. windows 端点：method+path 在对应仓源码中真实注册（app.get/app.post 字面匹配）
 *   4. 套数声明：role/label 里的「N 套」与 npm test 链实际套数一致
 *
 * 用法：node tools/registry-check.js [--pm2]
 * 退出码：0=全过 1=有漂移
 */
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const registry = require(path.join(ROOT, 'dashboard', 'registry.js'));

let pass = 0, fail = 0;
const ok = (cond, label) => { if (cond) { pass++; console.log(`  ✅ ${label}`); } else { fail++; console.log(`  ❌ ${label}`); } };

// windows 端点在各仓 index.js 的注册形态：app.get('/api/xxx' / app.post('/api/xxx'
function endpointRegistered(dir, method, p) {
  // 宽度搜索仓内 src（index.js 为主，路由组也在 routes/ 下）
  const candidates = [];
  const walk = (d) => {
    for (const f of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, f.name);
      if (f.isDirectory()) {
        if (f.name === 'node_modules' || f.name === 'public' || f.name === 'widget') continue;
        walk(full);
      } else if (/\.js$/.test(f.name)) candidates.push(full);
    }
  };
  const srcDir = path.join(ROOT, dir, 'src');
  if (fs.existsSync(srcDir)) walk(srcDir);
  else if (fs.existsSync(path.join(ROOT, dir, 'server', 'src'))) walk(path.join(ROOT, dir, 'server', 'src'));
  else if (fs.existsSync(path.join(ROOT, dir, 'server.js'))) candidates.push(path.join(ROOT, dir, 'server.js'));

  const full = p.split('?')[0];
  const mLower = method.toLowerCase();
  // 形态 1：app.get('/api/xxx' 直挂（express 全路径）
  const needle = `${mLower}('${full}'`;
  const needle2 = `${mLower}("${full}"`;
  // 形态 2：router.get('/policy') 拆分子路径 + index 挂载前缀 app.use('/api/print', require(...routes/print))
  // 挂载前缀可能缺最后几段（/api/print/process-rules/preview 实际挂 /api/print）——
  // 逐级尝试前缀：subPath = full 去掉该前缀后的剩余路径，needle 试完整子路径注册
  const segs = full.split('/').filter(Boolean);
  const prefixCandidates = segs.slice(0, -1).map((_, i) => '/' + segs.slice(0, i + 1).join('/'));

  return candidates.some(f => {
    try {
      const t = fs.readFileSync(f, 'utf8');
      if (t.includes(needle) || t.includes(needle2)) return true;
      for (const prefix of prefixCandidates) {
        const subPath = full.slice(prefix.length) || '/';
        const nd = `${mLower}('/${subPath.slice(1)}'`;
        if (t.includes(nd) || t.includes(nd.replace("'", '"'))) {
          const mountNeedle = `app.use('${prefix}',`;
          if (prefix === '/' || candidates.some(f2 => { try { return fs.readFileSync(f2, 'utf8').includes(mountNeedle); } catch { return false; } })) return true;
        }
      }
      // 形态 3：原生 http server（url.pathname === '/api/xxx'）
      if (t.includes(`pathname === '${full}'`) || t.includes(`pathname.startsWith('${full}`)) return true;
      return false;
    } catch { return false; }
  });
}

console.log(`== registry 交叉校验 @ ${new Date().toLocaleString('zh-CN')} ==`);
for (const proj of registry.projects) {
  console.log(`\n[${proj.id}] ${proj.name || ''}`);

  // 1. dir 存在
  const dirOk = proj.dir ? fs.existsSync(path.join(ROOT, proj.dir)) : true;
  ok(dirOk, `dir 存在: ${proj.dir || '(无)'}`);

  // 2. 端口（仅本机服务——dashboard 是 127.0.0.1，其余部署目标；这里只校验 registry 自洽性：
  //    port 字段存在且为数字）
  ok(typeof proj.port === 'number' && proj.port > 0, `port 合法: ${proj.port}`);

  // 3. windows 端点注册核验（跳过 dashboard 自身——它的 windows 是给别的仓的代理）
  if (proj.id !== 'dashboard' && Array.isArray(proj.windows)) {
    for (const w of proj.windows) {
      ok(endpointRegistered(proj.dir, w.m, w.p), `${w.m} ${w.p} 在 ${proj.id} 源码注册`);
    }
  }

  // 4. 套数声明（找 actions 里 cmd 含 'npm run test' 的 label 描述）
  const testAction = (proj.actions || []).find(a => /npm run test$/.test((a.cmd || '').trim()));
  if (testAction) {
    const m = (testAction.label || '').match(/(\d+)\s*套/);
    if (m) {
      // 数实际链
      let actual = null;
      try {
        const pkgPath = path.join(ROOT, proj.dir, 'package.json');
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        if (pkg.scripts && pkg.scripts.test) {
          actual = (pkg.scripts.test.match(/npm run test:/g) || []).length || 1;
        }
      } catch { /* 无 package.json 跳过 */ }
      if (actual !== null) {
        ok(Number(m[1]) === actual, `套数声明 ${m[1]} vs 实际链 ${actual}`);
      }
    }
  }
}

// 可选：pm2 名核对（--pm2）
if (process.argv.includes('--pm2')) {
  console.log('\n[pm2] 部署目标进程清单核对');
  try {
    const out = execSync('ssh -o ConnectTimeout=8 -o StrictHostKeyChecking=no mechax@192.168.31.57 "pm2 jlist"', { encoding: 'utf8', timeout: 30000 });
    const procs = JSON.parse(out).map(p => p.name);
    for (const proj of registry.projects) {
      if (!proj.pm2Name) continue;
      ok(procs.includes(proj.pm2Name), `pm2 进程存在: ${proj.pm2Name}`);
    }
  } catch (err) {
    console.warn(`  ⚠️ pm2 核对失败（SSH 不可达）：${err.message.slice(0, 80)}`);
  }
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
