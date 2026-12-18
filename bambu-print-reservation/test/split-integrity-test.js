// 拆分完整性回归（v167，2026-12-05）：dispatcher 类方法拆分（installXxx 原型挂载）两道结构性防线——
//   ① 静态：拆分文件引用主文件模块级符号时，必须自行 require/定义或经 helpers 注入
//      （v163 C1「printer is not defined」同款：测试覆盖不到的路径上调用才炸的 ReferenceError）；
//   ② 运行时：四拆分文件注册的全部方法都在原型上、均为函数、无空壳/重名、不与主文件类方法冲突
//      （挂载会静默覆盖同名方法——冲突=主文件方法被悄悄替换）。
// 新增拆分文件时把文件名加进 SPLIT_FILES。
const os = require('os');
const path = require('path');
const __testTmp = require('fs').mkdtempSync(path.join(os.tmpdir(), 'bambu-test-v185-')); // v185：mkdtemp 目录隔离替代 pid 命名（Windows pid 回绕复用曾致 push 闸撞残留状态）
const tag = path.basename(__testTmp);
process.env.RESERVATIONS_STORE_FILE = path.join(__testTmp, `${tag}-res.json`);
process.env.RESERVATIONS_UPLOAD_DIR = path.join(__testTmp, `${tag}-up`);
process.env.DISPATCH_STATE_FILE = path.join(__testTmp, `${tag}-ds.json`);
process.env.QUIET_BACKLOG_FILE = path.join(__testTmp, `${tag}-qb.json`);
process.env.QUIET_HOURS_DISABLED = '1';
process.env.BOT_WEBHOOK_URL = '';
process.env.AUTH_STORE_FILE = path.join(os.tmpdir(), `${tag}-auth.json`);
process.env.PROCESS_RULES_FILE = path.join(os.tmpdir(), `${tag}-rules.json`);
process.env.RULE_SUGGESTIONS_FILE = path.join(os.tmpdir(), `${tag}-sug.json`);
process.env.TRAINING_SAMPLES_FILE = path.join(os.tmpdir(), `${tag}-train.json`);
process.env.TRAINING_FILES_DIR = path.join(os.tmpdir(), `${tag}-trainfiles`);
// 阻断真机连接（2026-10-16 二踩教训：manager require 即连生产）
process.env.PRINTER_HOSTS = '';
process.env.PRINTER_ACCESS_CODES = '';
process.env.PRINTER_SERIALS = '';
process.env.PRINTER_NAMES = '';
process.env.PRINTER_MODELS = '';

const assert = require('assert');
const fs = require('fs');
const SVC = path.join(__dirname, '..', 'src', 'services');
const SPLIT_FILES = ['acceptance.js', 'settle.js', 'external.js', 'matching.js'];
// 也扫 pure.js（纯函数层，不走 helpers——主文件符号必须自行 require）
const STATIC_FILES = [...SPLIT_FILES, 'pure.js'];

const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1 ');
const namesOf = (re, s) => [...s.matchAll(re)].map((m) => m[1]);

let pass = 0, fail = 0;
async function run() {
  // ---------- ① 静态：主文件模块级符号的未定义引用 ----------
  const mainCode = stripComments(fs.readFileSync(path.join(SVC, 'dispatcher.js'), 'utf8'));
  const D = new Set();
  namesOf(/^(?:const|let|var)\s+([A-Za-z_$][\w$]*)/gm, mainCode).forEach((n) => D.add(n));
  namesOf(/^(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/gm, mainCode).forEach((n) => D.add(n));
  namesOf(/^class\s+([A-Za-z_$][\w$]*)/gm, mainCode).forEach((n) => D.add(n));
  for (const m of mainCode.matchAll(/^(?:const|let)\s*\{([^}]*)\}\s*=/gm)) m[1].split(',').forEach((x) => { const n = x.trim().split(/[:\s]/)[0]; if (n) D.add(n); });
  D.delete('');
  assert.ok(D.size > 20, `主文件模块级符号提取异常（仅 ${D.size} 个）`);

  for (const f of STATIC_FILES) {
    const code = stripComments(fs.readFileSync(path.join(SVC, 'dispatch', f), 'utf8'));
    const F = new Set();
    namesOf(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g, code).forEach((n) => F.add(n));
    namesOf(/\b(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/g, code).forEach((n) => F.add(n));
    for (const m of code.matchAll(/\b(?:const|let)\s*\{([^}]*)\}/g)) m[1].split(',').forEach((x) => { const n = x.trim().split(/[:\s]/)[0]; if (n) F.add(n); });
    for (const m of code.matchAll(/function\s*\(([^)]*)\)/g)) m[1].split(',').forEach((x) => { const n = x.trim().replace(/[=].*$/, '').replace(/[{}[\]]/g, '').split(/\s*:\s*/)[0].trim(); if (n) F.add(n); });
    const H = new Set();
    for (const m of code.matchAll(/const\s*\{([^}]*)\}\s*=\s*helpers/g)) m[1].split(',').forEach((x) => { const n = x.trim().split(/[:\s]/)[0]; if (n) H.add(n); });
    const hits = [];
    for (const d of D) {
      if (F.has(d) || H.has(d)) continue;
      // 独立 token（排除 .prop 与标识符内子串）且不在字符串字面量内（粗滤：剔除 '…'/"…" 内容）
      const noStr = code.replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/g, "''");
      if (new RegExp('(?<![\\w$.])' + d.replace(/\$/g, '\\$') + '(?![\\w$])').test(noStr)) hits.push(d);
    }
    try {
      assert.deepStrictEqual(hits, [], `${f} 引用了未自行 require/定义且未经 helpers 注入的主文件模块级符号`);
      console.log(`✓ 拆分静态锚：${f} 对主文件模块级符号零未定义引用（文件内 ${F.size} 名${H.size ? `，helpers ${[...H].join('/')}` : ''}）`);
      pass++;
    } catch (e) { console.error(`✗ 拆分静态锚：${f}\n  ${e.message}`); fail++; }
  }

  // ---------- ② 运行时：挂载完整性 ----------
  const dispatcher = require('../src/services/dispatcher');
  const proto = Object.getPrototypeOf(dispatcher);
  const mainSrc = fs.readFileSync(path.join(SVC, 'dispatcher.js'), 'utf8');
  const mainMethods = namesOf(/^  (?:async )?([A-Za-z_$][\w$]*)\(/gm, mainSrc);
  const all = [];
  for (const f of SPLIT_FILES) {
    const names = namesOf(/\bproto\.([A-Za-z_$][\w$]*)\s*=/g, fs.readFileSync(path.join(SVC, 'dispatch', f), 'utf8'));
    all.push(...names);
    try {
      const missing = names.filter((n) => typeof proto[n] !== 'function');
      const thin = names.filter((n) => typeof proto[n] === 'function' && Function.prototype.toString.call(proto[n]).length < 25);
      const dup = names.filter((n, i) => names.indexOf(n) !== i);
      assert.deepStrictEqual({ missing, thin, dup }, { missing: [], thin: [], dup: [] }, `${f} 挂载异常`);
      console.log(`✓ 拆分挂载：${f} 注册 ${names.length} 方法全在原型、无空壳/重名`);
      pass++;
    } catch (e) { console.error(`✗ 拆分挂载：${f}\n  ${e.message}`); fail++; }
  }
  try {
    const clash = mainMethods.filter((m) => all.includes(m));
    assert.deepStrictEqual(clash, [], `主文件类方法与拆分注册同名（挂载会静默覆盖）：${clash.join(',')}`);
    console.log(`✓ 拆分挂载：主文件 ${mainMethods.length} 类方法 × 拆分 ${all.length} 注册零同名冲突`);
    pass++;
  } catch (e) { console.error(`✗ 拆分挂载冲突\n  ${e.message}`); fail++; }

  console.log(`\n拆分完整性单测: ${pass} 通过 / ${fail} 失败`);
  if (fail) process.exit(1);
  // dispatcher 定时器会挂住进程——显式退出
  process.exit(0);
}
run().catch((e) => { console.error(e); process.exit(1); });
