'use strict';
/* v224 批测试（2026-12-27）：
 * ① 录像功能全面停止（曼波令「录像功能全面停止并删除，现在素材够多了」→ 后更正「素材不删除」）：
 *    .env VISUAL_ARCHIVE_ENABLED=0 → start() 不启动循环 + recordEvent() 早退不写索引行；
 *    素材保留不删。单测隔离：显式设 1 时行为不变（visual-recorder-test 已自证）。
 * ② 权限管理界面重写（曼波「权限管理界面用不了，ui 也没做好」）：
 *    旧实现每次保存后 openPermsPanel() 再 new 一个 <dialog> 叠在旧弹窗上（旧的没关）→
 *    同名 id（#newGName/#newGUser）重复，getElementById 永远命中旧空输入框 → 「先填组名」死循环；
 *    且内联样式引用 --card/--txt/--line2/--dim 等未定义旧令牌 → 弹窗透明无边框。
 *    修：单弹窗 #permDlg 就地重绘 + 现行令牌 + styles.css 兼容别名 + 用户名名册 datalist。
 */
process.env.PRINTER_HOSTS = '';
process.env.PRINTER_ACCESS_CODES = '';
process.env.PRINTER_SERIALS = '';
process.env.PRINTER_NAMES = '';
process.env.PRINTER_MODELS = '';
process.env.VISUAL_BUFFER_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'v224-vr-'));
process.env.VISUAL_ARCHIVE_ENABLED = '0'; // 验停录闸（显式 0）

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const http = require('http');

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + '  ← ' + e.message); }
};

console.log('— v224 录像停用 + 权限管理界面 —');

t('录像停用闸①：VISUAL_ARCHIVE_ENABLED=0 时 start() 不启动录制（日志已禁用）', () => {
  const vr = require('../src/services/visualRecorder');
  vr.start(); // 幂等；env=0 → 早退（无循环/无定时器/无 ffmpeg）
  const src = fs.readFileSync(path.join(__dirname, '../src/services/visualRecorder.js'), 'utf8');
  assert.ok(src.includes("if (process.env.VISUAL_ARCHIVE_ENABLED === '0') {"), 'start() 停录判据在位');
});

t('录像停用闸②：env=0 时 recordEvent() 早退——索引 jsonl 不再新增行（素材保留）', () => {
  const vr = require('../src/services/visualRecorder');
  const idx = path.join(process.env.VISUAL_BUFFER_DIR, 'index.jsonl');
  vr.recordEvent('H2D', 'print-start', { event: 'start' });
  assert.ok(!fs.existsSync(idx) || fs.readFileSync(idx, 'utf8').trim() === '', '停录后不得再写索引行');
});

t('停录开关落地：仓库 .env 已置 VISUAL_ARCHIVE_ENABLED=0（无 .env 的干净工作区跳过）；.env.example 注释同步', () => {
  const envPath = path.join(__dirname, '../.env');
  if (fs.existsSync(envPath)) {
    const env = fs.readFileSync(envPath, 'utf8');
    assert.ok(/^VISUAL_ARCHIVE_ENABLED=0$/m.test(env), '.env 停录总开关');
  }
  const ex = fs.readFileSync(path.join(__dirname, '../.env.example'), 'utf8');
  assert.ok(ex.includes('录像功能全面停止'), '.env.example 注释说明停录令');
  assert.ok(/^VISUAL_ARCHIVE_ENABLED=0$/m.test(ex), '.env.example 模板默认值=停录');
});

t('权限面板重写①：单弹窗 #permDlg 就地重绘（旧「保存后再 new dialog 叠层」死循环已退役）', () => {
  const st = fs.readFileSync(path.join(__dirname, '../public/status.html'), 'utf8');
  assert.ok(st.includes('function getPermDialog()'), '单实例弹窗工厂在位');
  assert.ok(st.includes("dlg.id = 'permDlg'"), '固定 id=#permDlg（getElementById 复用同一弹窗）');
  assert.ok(st.includes('async function renderPermsPanel(dlg)'), '就地重绘函数在位');
  assert.ok(!st.includes('openPermsPanel(); // 重开刷新'), '旧「重开叠框」调用已退役');
  assert.ok(!st.includes("document.getElementById('newGName')"), '旧全局 id 取输入框已退役（改 dlg.querySelector）');
  assert.ok(st.includes("dlg.querySelector('#newGName')") && st.includes("dlg.querySelector('#newGUser')"), '输入框按弹窗作用域取');
});

t('权限面板重写②：用户名名册 datalist（/api/auth/users）+ 权限中文标签', () => {
  const st = fs.readFileSync(path.join(__dirname, '../public/status.html'), 'utf8');
  assert.ok(st.includes("fetch('/api/auth/users')"), '名册拉取');
  assert.ok(st.includes('list="permUserList"') && st.includes('<datalist id="permUserList">'), '用户名候选下拉');
  assert.ok(st.includes('const PERM_LABEL = { observe: \'观察\', dispatch: \'分发\', settings: \'更改设置\' }'), '权限中文标签表');
});

t('权限面板重写③：旧未定义 CSS 令牌已加兼容别名（styles.css）+ public 全量扫描零未定义', () => {
  const css = fs.readFileSync(path.join(__dirname, '../public/styles.css'), 'utf8');
  for (const k of ['--line2', '--card:', '--txt', '--dim', '--sub', '--amber', '--hot', '--cyan', '--print', '--ink', '--mono']) {
    assert.ok(css.includes(k), '别名应在位: ' + k);
  }
  const defined = new Set([...css.matchAll(/--([a-z0-9-]+)\s*:/g)].map((m) => m[1]));
  const files = fs.readdirSync(path.join(__dirname, '../public')).filter((f) => /\.(html|js)$/.test(f));
  const undefinedVars = [];
  for (const f of files) {
    const txt = fs.readFileSync(path.join(__dirname, '../public', f), 'utf8');
    for (const m of txt.matchAll(/var\(--([a-z0-9-]+)/g)) {
      if (!defined.has(m[1]) && !undefinedVars.includes(f + ':' + m[1])) undefinedVars.push(f + ':' + m[1]);
    }
  }
  assert.deepStrictEqual(undefinedVars, [], 'public 页面引用未定义 CSS 变量: ' + undefinedVars.join(', '));
});

t('权限面板重写④：静态语法自检（status.html 内联脚本 node --check 等价）', () => {
  const html = fs.readFileSync(path.join(__dirname, '../public/status.html'), 'utf8');
  const i = html.lastIndexOf('<script>');
  const j = html.lastIndexOf('</script>');
  const js = html.slice(i + 8, j);
  // 用 vm.Script 编译（不执行）——语法错误当场抛
  const vm = require('vm');
  new vm.Script(js, { filename: 'status-inline.js' });
});

t('权限面板重写⑤：接口契约未变（/api/perms 四端点仍在 routes/perms.js）', () => {
  const r = fs.readFileSync(path.join(__dirname, '../src/routes/perms.js'), 'utf8');
  for (const p of ["router.get('/',", "router.post('/group',", "router.post('/group/delete',", "router.post('/grant',", "router.post('/grant/delete',"]) {
    assert.ok(r.includes(p), '端点: ' + p);
  }
});

console.log(`\n— v224 录像停用 + 权限管理界面：${pass} 通过 / ${fail} 失败 —`);
process.exit(fail ? 1 : 0);
