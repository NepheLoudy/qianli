/**
 * 模型单自动切片纯函数单测（2026-10-18）：档位解析 / 材料归一 / 份数钳制
 * + v158b 审查修复批：超时杀树（taskkill）/ 失败半成品清理 / 缓存超龄回收
 * 用法：node test/auto-slice-test.js（不调 Orca CLI，秒级）
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn: realSpawn } = require('child_process');
const { resolveSliceProfiles, normalizeMaterial, clampCopies } = require('../src/services/autoSlice');

let pass = 0;
let failures = 0;
function check(name, fn) {
  try {
    fn();
    pass++;
    console.log(`✓ ${name}`);
  } catch (err) {
    failures++;
    console.error(`✗ ${name} — ${err.message}`);
  }
}

check('档位解析：P1S/X1C/A1/H2D 各配机器档与工艺档', () => {
  const p1 = resolveSliceProfiles('P1S', 'PLA');
  assert.equal(p1.machine, 'Bambu Lab P1S 0.4 nozzle');
  assert.equal(p1.process, '0.20mm Standard @BBL X1C');
  assert.equal(resolveSliceProfiles('X1C', 'PLA').machine, 'Bambu Lab X1 Carbon 0.4 nozzle');
  assert.equal(resolveSliceProfiles('A1 mini', 'PLA').process, '0.20mm Standard @BBL A1');
  assert.equal(resolveSliceProfiles('H2D', 'PLA').process, '0.20mm Standard @BBL H2D');
});

check('材料归一：CF 档直取、未知材料回落 PLA 并给出提示', () => {
  assert.equal(normalizeMaterial('PETG-CF').profile, 'Bambu PETG-CF @BBL X1C');
  assert.equal(normalizeMaterial('petg').profile, 'Bambu PETG Basic @BBL X1C');
  const unknown = normalizeMaterial('PEEK');
  assert.equal(unknown.profile, 'Bambu PLA Basic @BBL X1C');
  assert.ok(unknown.note.includes('PLA'), '未知材料应有回落提示');
});

check('v161：未知 -CF 材料不再剥 CF 回落基材档（P1S 打废实案）', () => {
  // CF 是碳纤维增强（专用参数+硬化喷嘴），静默降级=打废件；必须诚实抛错走人工
  assert.throws(() => normalizeMaterial('PA-GF-CF'), /碳纤维增强/);
  assert.throws(() => normalizeMaterial('ABS-CF'), /碳纤维增强/);
  // 已注册 CF 档（PLA-CF/PETG-CF/PA-CF）仍直取独立档，不受影响
  assert.equal(normalizeMaterial('PA-CF').profile, 'Bambu PA-CF @BBL X1C');
});

check('份数钳制：≥1 且 ≤50', () => {
  assert.equal(clampCopies(0), 1);
  assert.equal(clampCopies(4), 4);
  assert.equal(clampCopies('7'), 7);
  assert.equal(clampCopies(999), 50);
});

check('H2C 兼容降级：按 H2D 档切片并明示差异（不静默）', () => {
  const h2c = resolveSliceProfiles('H2C', 'PLA');
  assert.equal(h2c.machine, 'Bambu Lab H2D 0.4 nozzle');
  assert.ok(h2c.notes.some((n) => n.includes('H2C')), '应标注 H2C 兼容降级说明');
});

check('v187 闪铸机型自动切片档位（Orca 2.4.2 Flashforge vendor 档，2026-12-19 小电脑实测）', () => {
  const c5 = resolveSliceProfiles('Creator 5 Pro', 'PETG-CF');
  assert.equal(c5.machine, 'Flashforge Creator 5 Pro 0.4 nozzle');
  assert.equal(c5.process, '0.20mm Standard @FF C5');
  assert.equal(c5.filament, 'Flashforge PETG-CF');
  assert.equal(c5.vendor, 'Flashforge', '桥 profiles 子目录必须切到 Flashforge');
  assert.equal(c5.bedType, '', '闪铸不注拓竹板型名（防 0500-8051 板型错配族）');
  const a5 = resolveSliceProfiles('AD5M Pro', 'PLA');
  assert.equal(a5.machine, 'Flashforge Adventurer 5M Pro 0.4 Nozzle');
  assert.equal(a5.filament, 'Flashforge PLA Basic');
  // A5P/C5P 缩写登记串也要咬住（capabilities v163 补短昵称同口径）
  assert.equal(resolveSliceProfiles('A5P', 'PLA').machine, 'Flashforge Adventurer 5M Pro 0.4 Nozzle');
  assert.equal(resolveSliceProfiles('C5P', 'PLA').machine, 'Flashforge Creator 5 Pro 0.4 nozzle');
  // 未知 -CF 材料闪铸侧同样诚实抛错（v161 防线跨品牌保留）
  assert.throws(() => resolveSliceProfiles('C5P', 'FOO-CF-BAR'), /无独立切片档/);
});

check('v187 拓竹档位 vendor/bedType 回归（BBL + Textured PEI 不变）', () => {
  const x1 = resolveSliceProfiles('X1C', 'PLA');
  assert.equal(x1.vendor, 'BBL');
  assert.equal(x1.bedType, 'Textured PEI Plate');
});

check('v187 闪铸料档名必须在 Orca vendor 目录真实存在（出单核查 P1-1：照 BBL 表推断的键名不存在→切片必败）', () => {
  // 生产机实测档名（2026-12-19 小电脑 C:/qianli/opt/OrcaSlicer/resources/profiles/Flashforge/filament）
  const REAL = {
    PLA: 'Flashforge PLA Basic', 'PLA-CF': 'Flashforge PLA-CF', PETG: 'Flashforge PETG Basic',
    'PETG-CF': 'Flashforge PETG-CF', ABS: 'Flashforge ABS Basic', ASA: 'Flashforge ASA Basic',
    TPU: 'Flashforge Generic TPU', PA: 'Flashforge PA @FF G4', 'PA-CF': 'Flashforge PA-CF @FF C5P',
  };
  const ff = resolveSliceProfiles('C5P', 'PLA');
  assert.equal(ff.filament, REAL.PLA);
  for (const [mat, profile] of Object.entries(REAL)) {
    const r = resolveSliceProfiles('AD5M Pro', mat);
    assert.equal(r.filament, profile, `闪铸 ${mat} 料档应为实测存在的档名（不得照 BBL 表推断）`);
  }
  // PC 无通用档：null 占位 → 诚实抛错，绝不回落 PLA 档（回落=用 220/55 打该 250/85 的件=打废）
  const src = require('fs').readFileSync(require('path').join(__dirname, '../src/services/autoSlice.js'), 'utf8');
  assert.ok(!/Generic PC/.test(src), 'PC 无通用闪铸档——不得写进料档表（会落不存在的档）');
  assert.ok(!/Generic PLA-CF/.test(src), 'PLA-CF 通用档名不存在（实档是 Flashforge PLA-CF）');
  assert.throws(() => resolveSliceProfiles('AD5M Pro', 'PC'), /无适配本机型的通用切片档/);
  assert.throws(() => resolveSliceProfiles('C5P', 'PC'), /无适配本机型的通用切片档/);
});

check('未知拓竹机型：无档诚实报错（不静默回退）', () => {
  assert.throws(() => resolveSliceProfiles('Bambu X9', 'PLA'), /没有对应的 Orca 机器档/);
});

// ---------- v158b 审查修复批：超时杀树 / 半成品清理 / 缓存超龄回收 ----------
// autoSlice 顶层已缓存 SLICE_DIR，超时/缓存用例走独立子进程注入 AUTO_SLICE_DIR /
// AUTO_SLICE_TIMEOUT_MS（模块顶层读 env），不污染本进程的默认切片目录

/** 子进程跑探针代码，拿 require('../src/services/autoSlice') 的行为结果（JSON 回传） */
function probe(code) {
  return new Promise((resolve, reject) => {
    const p = realSpawn(process.execPath, ['-e', code], { cwd: path.join(__dirname, '..') });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (c) => {
      try { resolve({ code: c, out: out.trim(), err: err.trim() }); } catch (e) { reject(e); }
    });
    p.on('error', reject);
  });
}

check('超时杀树（v158b P1）：win32 走 taskkill /T /F（桩 child_process 截获调用参数）', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bambu-slice-kill-'));
  const stub = path.join(tmpDir, 'cp-stub.js');
  fs.writeFileSync(stub, `
    const calls = [];
    const realSpawn = require('child_process').spawn;
    require.cache[require.resolve('child_process')] = {
      id: require.resolve('child_process'), filename: require.resolve('child_process'),
      loaded: true, exports: {
        spawn: (cmd, args, opts) => {
          calls.push({ cmd, args });
          return realSpawn(process.execPath, ['-e', 'setTimeout(()=>{},50000);'], opts); // 假桥进程：挂着等被超时处理
        },
      },
    };
    process.env.AUTO_SLICE_TIMEOUT_MS = '150';
    const { _runBridge } = require('./src/services/autoSlice');
    _runBridge(['whatever']).then((r) => {
      console.log(JSON.stringify({ timedOut: r.timedOut, calls: calls.map((c) => ({ cmd: c.cmd, args: c.args })) }));
    });
  `);
  const r = await probe(`process.env.AUTO_SLICE_TIMEOUT_MS='150'; ${fs.readFileSync(stub, 'utf8')}`);
  const seen = JSON.parse(r.out.split('\n').pop());
  assert.equal(seen.timedOut, true, '桥应报告 timedOut');
  if (process.platform === 'win32') {
    const tk = seen.calls.find((c) => c.cmd === 'taskkill');
    assert.ok(tk, 'win32 超时应调 taskkill');
    assert.ok(tk.args.includes('/T') && tk.args.includes('/F'), '必须整树强杀（/T /F）');
    assert.ok(tk.args.some((a) => /^\d+$/.test(a)), '必须带目标 pid');
  } else {
    assert.ok(!seen.calls.some((c) => c.cmd === 'taskkill'), '非 win32 不该走 taskkill');
  }
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* 收尾 */ }
});

check('失败/超时清半成品（v158b P1）：桥退出非 0 时 outPath 半截文件被删', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bambu-slice-fail-'));
  const stub = path.join(tmpDir, 'cp-stub.js');
  fs.writeFileSync(stub, `
    const realSpawn = require('child_process').spawn;
    require.cache[require.resolve('child_process')] = {
      id: require.resolve('child_process'), filename: require.resolve('child_process'),
      loaded: true, exports: {
        // 桩桥：立即退出非 0（模拟 CLI 失败），不真跑切片引擎
        spawn: (cmd, args, opts) => realSpawn(process.execPath, ['-e', 'process.exit(3);'], opts),
      },
    };
    const os2 = require('os'); const path2 = require('path'); const fs2 = require('fs');
    const dir = path2.join(os2.tmpdir(), 'bambu-slice-out-' + process.pid);
    fs2.mkdirSync(dir, { recursive: true });
    // 半截产物：桥“失败前落了一半”的场景——先用钩子造一个假半成品
    const { sliceModel } = require('./src/services/autoSlice');
    sliceModel({
      sourcePath: __filename, fileName: 'x.stl', model: 'P1S', materialType: 'PLA',
      selection: {}, params: {}, quantity: 1, outDir: dir,
    }).then(() => console.log(JSON.stringify({ unexpected: 'success' })))
      .catch((e) => console.log(JSON.stringify({ failed: true, msg: String(e.message), outDir: dir, exists: fs2.existsSync(dir) && fs2.readdirSync(dir) })));
  `);
  const r = await probe(fs.readFileSync(stub, 'utf8'));
  const seen = JSON.parse(r.out.split('\n').pop());
  assert.ok(seen.failed, '桥失败应抛错');
  assert.ok(!/unexpected/.test(r.out), '不应成功');
  assert.equal(seen.exists.length, 0, '失败后切片目录不应残留半截 gcode.3mf');
  try { fs.rmSync(seen.outDir, { recursive: true, force: true }); } catch { /* 收尾 */ }
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* 收尾 */ }
});

check('失败/超时清半成品（v158b P1）：超时路径（timedOut）半截产物同样被删', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bambu-slice-to-'));
  const stub = path.join(tmpDir, 'cp-stub.js');
  fs.writeFileSync(stub, `
    const realSpawn = require('child_process').spawn;
    require.cache[require.resolve('child_process')] = {
      id: require.resolve('child_process'), filename: require.resolve('child_process'),
      loaded: true, exports: {
        // 桩桥：挂着不退（等超时），并在启动后 100ms 落一个假半截产物
        spawn: (cmd, args, opts) => {
          const c = realSpawn(process.execPath, ['-e', 'setTimeout(()=>{},60000);'], opts);
          const fs2 = require('fs');
          setTimeout(() => { try { fs2.writeFileSync(args[1], 'half-baked'); } catch { /* args[1]=outPath */ } }, 100);
          return c;
        },
      },
    };
    process.env.AUTO_SLICE_TIMEOUT_MS = '400';
    const os2 = require('os'); const path2 = require('path'); const fs2 = require('fs');
    const dir = path2.join(os2.tmpdir(), 'bambu-slice-out2-' + process.pid);
    fs2.mkdirSync(dir, { recursive: true });
    const { sliceModel } = require('./src/services/autoSlice');
    sliceModel({
      sourcePath: __filename, fileName: 'x.stl', model: 'P1S', materialType: 'PLA',
      selection: {}, params: {}, quantity: 1, outDir: dir,
    }).then(() => console.log(JSON.stringify({ unexpected: 'success' })))
      .catch((e) => console.log(JSON.stringify({ failed: true, msg: String(e.message), outDir: dir, exists: fs2.existsSync(dir) && fs2.readdirSync(dir) })));
  `);
  const r = await probe(fs.readFileSync(stub, 'utf8'));
  const seen = JSON.parse(r.out.split('\n').pop());
  assert.ok(seen.failed, '超时应抛错');
  assert.match(seen.msg, /超时/);
  assert.equal(seen.exists.length, 0, '超时后半截产物应被清理');
  try { fs.rmSync(seen.outDir, { recursive: true, force: true }); } catch { /* 收尾 */ }
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* 收尾 */ }
});

check('缓存超龄回收（v158b P2-1）：旧删新留 + 孤儿 meta/无关文件不误伤', async () => {
  const sliceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bambu-slice-cache-'));
  const old3mf = path.join(sliceDir, 'R1-x1-abc.gcode.3mf');
  const oldMeta = old3mf + '.meta.json';
  const new3mf = path.join(sliceDir, 'R2-x1-def.gcode.3mf');
  const newMeta = new3mf + '.meta.json';
  const stranger = path.join(sliceDir, 'oriented-123.stl');
  fs.writeFileSync(old3mf, 'old');
  fs.writeFileSync(oldMeta, JSON.stringify({ savedAt: new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString(), copies: 1 }));
  fs.writeFileSync(new3mf, 'new');
  fs.writeFileSync(newMeta, JSON.stringify({ savedAt: new Date().toISOString(), copies: 1 }));
  fs.writeFileSync(stranger, 'z');
  const r = await probe(`process.env.AUTO_SLICE_DIR=${JSON.stringify(sliceDir)}; const { cleanupStaleSliceCache } = require('./src/services/autoSlice'); console.log(JSON.stringify(cleanupStaleSliceCache()));`);
  const seen = JSON.parse(r.out.split('\n').pop());
  assert.equal(seen.removed, 2, '旧 3mf + 其 meta 应成对删除（removed=2）');
  assert.ok(!fs.existsSync(old3mf) && !fs.existsSync(oldMeta), '超龄产物应删除');
  assert.ok(fs.existsSync(new3mf) && fs.existsSync(newMeta), '新产物应保留');
  assert.ok(fs.existsSync(stranger), '非缓存形态文件（oriented-stl）不应误删');
  // 无 meta 按 mtime 兜底：mtime 拨到 30 天前的裸 3mf 也删
  const orphan = path.join(sliceDir, 'R3-x1-xyz.gcode.3mf');
  fs.writeFileSync(orphan, 'orphan');
  const past = new Date(Date.now() - 30 * 24 * 3600 * 1000);
  fs.utimesSync(orphan, past, past);
  const r2 = await probe(`process.env.AUTO_SLICE_DIR=${JSON.stringify(sliceDir)}; const { cleanupStaleSliceCache } = require('./src/services/autoSlice'); console.log(JSON.stringify(cleanupStaleSliceCache()));`);
  const seen2 = JSON.parse(r2.out.split('\n').pop());
  assert.equal(seen2.removed, 1, '无 meta 超龄（mtime 兜底）也应删除');
  assert.ok(!fs.existsSync(orphan), '孤儿超龄产物应删除');
  try { fs.rmSync(sliceDir, { recursive: true, force: true }); } catch { /* 收尾 */ }
});

check('缓存回收边界（v158b P2-1）：目录不存在/空目录幂等返回零', async () => {
  const r = await probe(`process.env.AUTO_SLICE_DIR=${JSON.stringify(path.join(os.tmpdir(), 'bambu-no-such-' + Date.now()))}; const { cleanupStaleSliceCache } = require('./src/services/autoSlice'); console.log(JSON.stringify(cleanupStaleSliceCache()));`);
  const seen = JSON.parse(r.out.split('\n').pop());
  assert.deepEqual(seen, { removed: 0, skipped: 0 }, '目录不存在应幂等零返回');
});

console.log(`\n自动切片单测: ${pass} 通过 / ${failures} 失败`);
process.exit(failures ? 1 : 0);
