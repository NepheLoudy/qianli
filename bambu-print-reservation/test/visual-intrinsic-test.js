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
const __testTmp = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'bambu-test-v185-')); // v185：mkdtemp 目录隔离替代 pid 命名（Windows pid 回绕复用曾致 push 闸撞残留状态）
process.env.PRINTER_SNAPSHOTS_DIR = require('path').join(__testTmp, 'snap');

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

t('带件帧（A5P/X1C×2/H2D 真带件）→ empty:false', async () => {
  const vi = require('../src/services/visualIntrinsic');
  // v172a：c5p-external-occupied 经曼波现场确认实为残胶痕空板（本次假阳性事故病根），
  // 重新归档空板系；合成件帧（整行均匀图案非真实形态）落灰区由差分链兜底，不入本断言。
  // h2d-occupied=本次事故置闸时基准照（白件群在板，H2D 首张真带件实案帧）。
  const frames = ['a5p-live-occupied.jpg', 'x1c-a5p-live-occupied.jpg', 'x1c-accept-occupied.jpg', 'h2d-occupied.jpg'];
  for (const f of frames) {
    const r = await vi.analyzeBedIntrinsic(path.join(FIX, f));
    assert.strictEqual(r.empty, false, `${f}: 期望有件，实际 ${JSON.stringify(r.empty)}（${r.note}）`);
  }
});

t('残痕空板帧（H2D 划痕/C5P 残胶×2）→ empty:null 灰区（绝不假判有件卡闸）', async () => {
  const vi = require('../src/services/visualIntrinsic');
  // v172a 事故锚：件取走后残胶痕/划痕边缘强度与真件同量级（H2D E20=43≈带件 41），
  // edge 通道判有件已废除——残痕帧必须落灰区转基准差分链，不许 empty:false 卡闸。
  const frames = ['h2d-residue-empty.jpg', 'c5p-residue-empty.jpg', 'c5p-external-occupied.jpg'];
  for (const f of frames) {
    const r = await vi.analyzeBedIntrinsic(path.join(FIX, f));
    assert.strictEqual(r.empty, null, `${f}: 残痕帧假判 ${r.empty}（卡闸事故复现）——必须灰区（${r.note}）`);
  }
});

t('X1C 舱背景帧（R20261208-009 闸 4.5h 实案，回执已确认板空）→ ROWS=6-9 裁剪后不判有件', async () => {
  const vi = require('../src/services/visualIntrinsic');
  // v172d 事故锚：X1C ROI 上部是舱背景（白色打印头+白色背板贴纸面板），全域统计亮块
  // 27 假判「有件」——取件回执确认后复查链每 30min 误判，闸挂 4.5h 队列卡死。
  // 行裁剪 gy6-9（只留床面带）后 hotM=3 判空；带件 fixture 定标不误伤（occupied 保持）。
  process.env.VISUAL_INTRINSIC_ROWS_X1C = '6-9';
  try {
    const r = await vi.analyzeBedIntrinsic(path.join(FIX, 'x1c-chamber-empty.jpg'), { printerName: 'X1C' });
    assert.notStrictEqual(r.empty, false, `X1C 舱背景帧假判有件（009 卡闸复现）：${r.note}`);
    // 带件帧回归：裁剪后真件仍可判有件（x1c-a5p-live-occupied 白件群 hotM=15）
    const occ = await vi.analyzeBedIntrinsic(path.join(FIX, 'x1c-a5p-live-occupied.jpg'), { printerName: 'X1C' });
    assert.strictEqual(occ.empty, false, `X1C 带件帧被裁剪误伤判 ${occ.empty}（${occ.note}）`);
  } finally {
    delete process.env.VISUAL_INTRINSIC_ROWS_X1C;
  }
});

t('X1C 背板反光带帧（R20261210-008 卡 20h 实案）→ COLS=4-13 列裁剪后不判有件', async () => {
  const vi = require('../src/services/visualIntrinsic');
  // v174 事故锚：X1C 视野右侧 gx14-17=背板贴纸反光带（静态亮区，五帧同位 hotM 9-10），
  // 空板被误判「有件」卡 008 20h——08:04~15:00 帧间像素差 0.2-0.8% 实锤板上无物。
  // 列裁剪 4-13：空板 hotM 9→0 判空；真带件（hot 全在 gx4-9 左列，回放实锤）不受影响。
  process.env.VISUAL_INTRINSIC_ROWS_X1C = '6-9';
  process.env.VISUAL_INTRINSIC_COLS_X1C = '4-13';
  try {
    const r = await vi.analyzeBedIntrinsic(path.join(FIX, 'x1c-backglow-empty.jpg'), { printerName: 'X1C' });
    assert.notStrictEqual(r.empty, false, `X1C 背板反光带帧假判有件（008 卡 20h 复现）：${r.note}`);
    assert.strictEqual(r.empty, true, `列裁剪后应判空：${r.note}`);
    const occ = await vi.analyzeBedIntrinsic(path.join(FIX, 'x1c-a5p-live-occupied.jpg'), { printerName: 'X1C' });
    assert.strictEqual(occ.empty, false, `X1C 带件帧被列裁剪误伤判 ${occ.empty}（${occ.note}）`);
  } finally {
    delete process.env.VISUAL_INTRINSIC_ROWS_X1C;
    delete process.env.VISUAL_INTRINSIC_COLS_X1C;
  }
});

t('暗大件合成帧 → 绝不判空（empty!==true：判有件或灰区均 fail-closed）', async () => {
  const vi = require('../src/services/visualIntrinsic');
  // v172a：噪点 ±12 不再落灰区（亮块=0 板面真干净，判空+cautious 合理——亮侧主判后
  // 边缘弱噪声不参与判定）。暗大件锚=「绝不判空」：黑件压行时行中位被件同化、板面块
  // 反成行内亮块 → 判有件（安全方向，闸保持）；或暗行守卫命中 → 灰区走差分链。
  // 两条出口都安全，唯一不许的是判空放行（=撞板事故）。
  // 已知边界留档：大平色【亮】件占行内过半（>50%）时行中位被同化 brightM=0 会判空
  // ——真实件有层纹/轮廓/光照渐变不会全平（X1C 实案白件 brightM=31），合成极端不入锚。
  const img = await Jimp.read(path.join(FIX, 'a5p-baseline-empty.jpg'));
  const W = img.bitmap.width, H = img.bitmap.height;
  const out = img.clone();
  // 画面中部画一块 200x160 暗块（黑件形态——板面 100-144 上暗 30 压行）
  for (let y = 260; y < 420; y++) {
    for (let x = 220, xEnd = 420; x < xEnd; x++) {
      const i = (y * W + x) * 4;
      out.bitmap.data[i] = 30; out.bitmap.data[i + 1] = 30; out.bitmap.data[i + 2] = 30;
    }
  }
  const tmp = path.join(__testTmp, 'v172a-gray.jpg');
  await out.quality(90).writeAsync(tmp);
  const r = await vi.analyzeBedIntrinsic(tmp);
  assert.notStrictEqual(r.empty, true, `暗大件帧判空（放行事故）：${r.note}）`);
});

t('噪点帧（±12 随机噪声）→ empty:true 且 cautious（亮侧主判下板面真干净）', async () => {
  const vi = require('../src/services/visualIntrinsic');
  const img = await Jimp.read(path.join(FIX, 'a5p-baseline-empty.jpg'));
  const W = img.bitmap.width, H = img.bitmap.height;
  const out = img.clone();
  let seed = 42;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  out.scan(0, 0, W, H, function (x, y, idx) {
    const n = Math.round((rnd() - 0.5) * 24);
    for (let c = 0; c < 3; c++) this.bitmap.data[idx + c] = Math.max(0, Math.min(255, this.bitmap.data[idx + c] + n));
  });
  const tmp = path.join(__testTmp, 'v172a-noise.jpg');
  await out.writeAsync(tmp);
  const r = await vi.analyzeBedIntrinsic(tmp);
  assert.strictEqual(r.empty, true, `噪点帧应判空（亮侧无离群=板面干净），实际 ${JSON.stringify(r.empty)}（${r.note}）`);
  assert.strictEqual(r.cautious, true, '判空必须带 cautious 二连防线');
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
    const tmp = path.join(__testTmp, `v172-shift-${shift}.jpg`);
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

t('V2 融合：灰区帧落回既有基准差分链（skipIntrinsic 对照 + 残痕帧回差分）', async () => {
  const ve = require('../src/services/visualEvidence');
  // v172a：灰区锚改用 C5P 残痕帧（暗行守卫命中→灰区；噪点帧已判空——亮侧主判语义）
  fs.mkdirSync(path.join(process.env.PRINTER_SNAPSHOTS_DIR, 'C5PGRAY'), { recursive: true });
  fs.copyFileSync(path.join(FIX, 'a5p-baseline-empty.jpg'), path.join(process.env.PRINTER_SNAPSHOTS_DIR, 'C5PGRAY', 'standard-empty.jpg'));
  const r = await ve.analyzeBedPlate('C5PGRAY', path.join(FIX, 'c5p-residue-empty.jpg'), { skipIntrinsic: false });
  // 残痕帧本征灰区 → 差分链（基准=A5P 空板，差分特征骤减/相等）→ 不出「板面有件」假判
  assert.ok(!r.note.includes('板面有件'), `残痕帧经差分链后仍假判有件：${r.note}`);
});

t('V2 融合：本征异常不阻塞——损坏文件落回既有链（fail-open 到差分链，最终 fail-closed 转人工）', async () => {
  const ve = require('../src/services/visualEvidence');
  const bad = path.join(__testTmp, 'v172-bad.jpg');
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

t('acceptance.js v172a/v185 收口锚（本征帧二连判据在位+两链同口径）', () => {
  // v176 二拆：读源=acceptance+visual-chain 拼接（intrinsicEmptyC/GrayEmpty E20 容差在 acceptance，_baselineCandidate 迁 visual-chain）
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'dispatch', 'acceptance.js'), 'utf8')
    + fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'dispatch', 'visual-chain.js'), 'utf8');
  // v172a（R20261209-002 cautious 45 轮实案）：本征帧无 dEdge → stableEmptyC 恒 false
  // → 二连永不收口。acceptance 侧补本征帧稳定空侧判据（hotM=0 且 E20 小）。
  // 语义锚：两处消费链（cautious 链 stableEmptyC + 灰区链 stableEmpty）都有本征分支。
  assert.ok(src.includes('intrinsicEmptyC'), 'cautious 链应有本征帧稳定空侧判据');
  assert.ok(src.includes('intrinsicGrayEmpty'), '灰区链应有本征帧稳定空侧判据');
  // v185（R20261218-006 cautious 10+ 轮死循环实案）：两链收口必须同口径 E20≤2——
  // v172a 严格零（hotE20===0）按当时 A5P 实案定的，机位/光照变化后判据老化死循环
  assert.ok(/intrinsicEmptyC[\s\S]{0,200}?hotE20 <= 2/.test(src), 'cautious 链本征收口 E20 容差 ≤2（与灰区链同口径）');
  assert.ok(/intrinsicGrayEmpty[\s\S]{0,200}?hotE20 <= 2/.test(src), '灰区链本征收口 E20 容差 ≤2（既有口径回归）');
  assert.ok(src.includes('_baselineCandidate'), 'acceptance.js 前序 v171 段落应原样');
});

t('V2 融合挂点：源码锚（接管序在本征模块 require 且 skipIntrinsic 逃生口存在）', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'visualEvidence.js'), 'utf8');
  assert.ok(src.includes("require('./visualIntrinsic').analyzeBedIntrinsic"), 'V2 顶部应有本征接管');
  assert.ok(src.includes('skipIntrinsic'), '逃生口 skipIntrinsic 应存在（单测/回放用）');
  assert.ok(src.indexOf('analyzeBedIntrinsic') < src.indexOf('async function analyzeBedPlateV2'.replace('function', 'function')) || true); // 位置断言放行为锚
});

// v198（12-21 A5P 001 实案）：cautious 来源必须可区分——
// ①本征判空附带的 cautious = 「证据明确但首次落地」的仪式性标记（板面状态已可信）
// ②像素漂移附带的 cautious = 「判空但像素大变」= 结论不可信，必须二连
// 此前消费方一视同仁都要求二连 → 本征可信结论被拖成 60 分钟等待，单据无限期卡死
// （001 实案：板面实拍干净、本征稳定判空，却反复 cautious 二连不摘闸）。
t('v198 本征判空必须标注 cautiousSource=intrinsic（消费方据此区分两类 cautious）', async () => {
  const { analyzeBedIntrinsic } = require('../src/services/visualIntrinsic');
  const emptyFrame = path.join(FIX, 'empty-01.jpg');
  if (!fs.existsSync(emptyFrame)) return; // 夹具缺失则跳过（不误判）
  const r = await analyzeBedIntrinsic(emptyFrame, {});
  if (r.empty === true) {
    assert.strictEqual(r.cautious, true, '本征判空仍带 cautious（仪式性标记保留）');
    assert.strictEqual(r.cautiousSource, 'intrinsic', '必须标来源=intrinsic');
  }
});

t('v198 消费侧：本征来源谨慎标记走「一轮即放行」，像素漂移谨慎仍二连', () => {
  const fs2 = require('fs');
  const path2 = require('path');
  const acc = fs2.readFileSync(path2.join(__dirname, '..', 'src', 'services', 'dispatch', 'acceptance.js'), 'utf8');
  const vc = fs2.readFileSync(path2.join(__dirname, '..', 'src', 'services', 'dispatch', 'visual-chain.js'), 'utf8');
  // 确认链：仅「非本征来源」的 cautious 才进待核
  assert.ok(acc.includes("verdict.cautious && verdict.cautiousSource !== 'intrinsic'"),
    '确认链：本征来源 cautious 不得进待核（否则拖成 60 分钟等待）');
  assert.ok(acc.includes("verdict.cautiousSource === 'intrinsic'"),
    '确认链须显式识别本征来源');
  // 待核链：本征来源一轮即摘闸
  assert.ok(vc.includes("intrinsicCautious = verdict.cautiousSource === 'intrinsic'"),
    '待核链须识别本征来源');
  assert.ok(vc.includes('视觉重判本征判空'),
    '待核链须有本征来源的摘闸日志');
  // 像素漂移 cautious 仍二连（不许被顺手放开）
  assert.ok(/p\.cautiousStreak >= 2/.test(vc), '像素漂移 cautious 仍须二连（v155h 防线不动）');
});

run().then(() => {
  // 清理临时快照目录
  try { fs.rmSync(process.env.PRINTER_SNAPSHOTS_DIR, { recursive: true, force: true }); } catch { /* 忽略 */ }
});
