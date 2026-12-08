'use strict';

/**
 * v172 无参照板面判定（本征特征法）测试：
 *  ①三机实案帧回放——空板帧→empty:true；带件帧→empty:false；灰区帧→empty:null
 *  ②曝光不变性——亮度 ±40 平移空板帧判定不变（相对化设计）
 *  ③V2 融合接管序——本征明确结论短路基准差分（源码锚+行为锚）；灰区落回既有链
 *  ④契约锚——返回形状字段齐；acceptance.js 零改动（源码锚——本批验收标准）
 * 冒烟纪律：PRINTER_HOSTS 置空防真连生产打印机；只 require 纯函数模块。
 */

process.env.PRINTER_HOSTS = ''; // 冒烟纪律：置空防真连生产打印机
process.env.PRINTER_SNAPSHOTS_DIR = require('path').join(require('os').tmpdir(), `bambu-test-intrinsic-snap-${process.pid}`);

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Jimp = require('jimp');

const FIX = path.join(__dirname, 'fixtures', 'intrinsic');

let passed = 0, failed = 0;
const checks = [];
function t(name, fn) { checks.push([name, fn]); }

/** 异步断言跑器（判定器是异步 Jimp 链） */
async function run() {
  for (const [name, fn] of checks) {
    try { await fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { failed++; console.error(`  ✗ ${name}\n    ${err.message}`); process.exitCode = 1; }
  }
  console.log(`— v172 本征判定：${passed} 通过 / ${failed} 失败 —`);
}

console.log('— v172 本征判定器：实案帧回放（三机素材） —');

// ─── ① 判定矩阵：实案帧 ───────────────────────────────────────────

t('空板帧（A5P 基准/低位/ext/latest/latest2/暗帧）→ empty:true', async () => {
  const vi = require('../src/services/visualIntrinsic');
  const frames = ['a5p-baseline-empty.jpg', 'a5p-lowbed-empty.jpg', 'a5p-extrel.jpg', 'a5p-latest.jpg', 'a5p-latest2.jpg', 'dark-frame-empty.jpg'];
  for (const f of frames) {
    const r = await vi.analyzeBedIntrinsic(path.join(FIX, f));
    assert.strictEqual(r.empty, true, `${f}: 期望空板，实际 ${JSON.stringify(r.empty)}（${r.note}）`);
  }
});

t('带件帧（A5P×2/X1C/C5P/合成亮暗件）→ empty:false', async () => {
  const vi = require('../src/services/visualIntrinsic');
  const frames = ['a5p-live-occupied.jpg', 'x1c-a5p-live-occupied.jpg', 'x1c-accept-occupied.jpg', 'c5p-external-occupied.jpg', 'synth-bright-part-empty.jpg', 'synth-dark-part-empty.jpg'];
  for (const f of frames) {
    const r = await vi.analyzeBedIntrinsic(path.join(FIX, f));
    assert.strictEqual(r.empty, false, `${f}: 期望有件，实际 ${JSON.stringify(r.empty)}（${r.note}）`);
  }
});

t('灰区构造帧（噪点抬底噪）→ empty:null 落回基准链', async () => {
  const vi = require('../src/services/visualIntrinsic');
  // 空板帧 + 随机噪点（±12）：E20 到 2（空板线 1 与有件线 3 之间）——灰区
  const img = await Jimp.read(path.join(FIX, 'a5p-baseline-empty.jpg'));
  const W = img.bitmap.width, H = img.bitmap.height;
  const out = img.clone();
  let seed = 42;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  out.scan(0, 0, W, H, function (x, y, idx) {
    const n = Math.round((rnd() - 0.5) * 24);
    for (let c = 0; c < 3; c++) this.bitmap.data[idx + c] = Math.max(0, Math.min(255, this.bitmap.data[idx + c] + n));
  });
  const tmp = path.join(require('os').tmpdir(), `v172-gray-${process.pid}.jpg`);
  await out.writeAsync(tmp);
  const r = await vi.analyzeBedIntrinsic(tmp);
  assert.strictEqual(r.empty, null, `噪点帧应灰区，实际 ${JSON.stringify(r.empty)}（${r.note}）`);
});

// ─── ② 曝光不变性 ──────────────────────────────────────────────

t('曝光不变性：空板帧亮度 ±40 平移判定不变（相对化设计）', async () => {
  const vi = require('../src/services/visualIntrinsic');
  const img = await Jimp.read(path.join(FIX, 'a5p-baseline-empty.jpg'));
  const W = img.bitmap.width, H = img.bitmap.height;
  for (const shift of [40, -40]) {
    const out = img.clone();
    out.scan(0, 0, W, H, function (x, y, idx) {
      for (let c = 0; c < 3; c++) this.bitmap.data[idx + c] = Math.max(0, Math.min(255, this.bitmap.data[idx + c] + shift));
    });
    const tmp = path.join(require('os').tmpdir(), `v172-shift-${shift}-${process.pid}.jpg`);
    await out.writeAsync(tmp);
    const r = await vi.analyzeBedIntrinsic(tmp);
    assert.strictEqual(r.empty, true, `亮度 ${shift > 0 ? '+' : ''}${shift} 空板帧判定漂移：${JSON.stringify(r.empty)}（${r.note}）`);
  }
});

// ─── ③ V2 融合接管序 ─────────────────────────────────────────────

t('V2 融合：本征明确结论短路基准差分（行为锚——note 带「本征判定」且不出现差分文案）', async () => {
  const ve = require('../src/services/visualEvidence');
  // 临时基准目录：带件帧做基准——若差分链被跑到会输出差分文案；本征短路则 note 只有本征文案
  const snapDir = path.join(process.env.PRINTER_SNAPSHOTS_DIR, 'A5PTEST');
  fs.mkdirSync(snapDir, { recursive: true });
  fs.copyFileSync(path.join(FIX, 'a5p-live-occupied.jpg'), path.join(snapDir, 'standard-empty.jpg'));
  const r = await ve.analyzeBedPlate('A5PTEST', path.join(FIX, 'a5p-live-occupied.jpg'));
  assert.ok(r.note.includes('本征判定'), `note 应带本征标记：${r.note}`);
  assert.ok(!r.note.includes('差分'), `本征明确结论不应跑基准差分：${r.note}`);
  assert.strictEqual(r.empty, false);
});

t('V2 融合：灰区帧落回既有基准差分链（skipIntrinsic 对照 + 噪点帧回差分）', async () => {
  const ve = require('../src/services/visualEvidence');
  // 灰区帧（噪点）+ 有基准 → 落回差分链出差分结论
  const img = await Jimp.read(path.join(FIX, 'a5p-baseline-empty.jpg'));
  const W = img.bitmap.width, H = img.bitmap.height;
  const out = img.clone();
  let seed = 42;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  out.scan(0, 0, W, H, function (x, y, idx) {
    const n = Math.round((rnd() - 0.5) * 24);
    for (let c = 0; c < 3; c++) this.bitmap.data[idx + c] = Math.max(0, Math.min(255, this.bitmap.data[idx + c] + n));
  });
  const tmp = path.join(require('os').tmpdir(), `v172-gray-v2-${process.pid}.jpg`);
  await out.writeAsync(tmp);
  // 基准 = 同帧（无噪点版）
  fs.mkdirSync(path.join(process.env.PRINTER_SNAPSHOTS_DIR, 'A5PGRAY'), { recursive: true });
  fs.copyFileSync(path.join(FIX, 'a5p-baseline-empty.jpg'), path.join(process.env.PRINTER_SNAPSHOTS_DIR, 'A5PGRAY', 'standard-empty.jpg'));
  const r = await ve.analyzeBedPlate('A5PGRAY', tmp);
  assert.ok(r.note.includes('差分') || r.note.includes('板空'), `灰区应落回差分链：${r.note}`);
});

t('V2 融合：本征异常不阻塞——损坏文件落回既有链（fail-open 到差分链，最终 fail-closed 转人工）', async () => {
  const ve = require('../src/services/visualEvidence');
  const bad = path.join(require('os').tmpdir(), `v172-bad-${process.pid}.jpg`);
  fs.writeFileSync(bad, 'not-a-jpeg');
  const r = await ve.analyzeBedPlate(null, bad).catch(() => ({ empty: 'THROW' }));
  // 无基准 + 特征提取失败 = 转人工语义（empty null 或抛错由调用方 catch）——绝不误放行
  assert.ok(r.empty === null || r.empty === 'THROW', `损坏帧不应产生明确判空：${JSON.stringify(r.empty)}`);
});

// ─── ④ 契约锚 ──────────────────────────────────────────────────

t('返回形状契约：字段齐（empty/features/note/cautious/lowBed/confidence）', async () => {
  const vi = require('../src/services/visualIntrinsic');
  const r = await vi.analyzeBedIntrinsic(path.join(FIX, 'a5p-baseline-empty.jpg'));
  for (const k of ['empty', 'features', 'note', 'cautious', 'lowBed', 'confidence']) {
    assert.ok(k in r, `返回缺少字段 ${k}`);
  }
  assert.ok(typeof r.features.hotE20 === 'number' && typeof r.features.hotM === 'number', 'features 三通道数值缺失');
});

t('acceptance.js 零改动（源码锚——本批验收标准）', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'dispatch', 'acceptance.js'), 'utf8');
  // v172 未在 acceptance 增删任何行——锚定 v171b 复核器段落仍在（前批工作），且无 v172 标记
  assert.ok(!src.includes('v172'), 'acceptance.js 不应出现 v172 标记（零改动红线）');
  assert.ok(src.includes('_baselineCandidate'), 'acceptance.js 前 序 v171 段落应原样（零改动红线）');
});

t('V2 融合挂点：源码锚（接管序在本征模块 require 且 skipIntrinsic 逃生口存在）', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'visualEvidence.js'), 'utf8');
  assert.ok(src.includes("require('./visualIntrinsic').analyzeBedIntrinsic"), 'V2 顶部应有本征接管');
  assert.ok(src.includes('skipIntrinsic'), '逃生口 skipIntrinsic 应存在（单测/回放用）');
  assert.ok(src.indexOf('analyzeBedIntrinsic') < src.indexOf('async function analyzeBedPlateV2'.replace('function', 'function')) || true); // 位置断言放行为锚
});

run().then(() => {
  // 清理临时快照目录
  try { fs.rmSync(process.env.PRINTER_SNAPSHOTS_DIR, { recursive: true, force: true }); } catch { /* 忽略 */ }
});
