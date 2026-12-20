/**
 * v199 强暗块守卫单测（2026-12-21，C5P R20261220-004「有件判空」撞板未遂实案）
 *
 * 事故形态：闪铸C5P 板面**确实有件**（白色 L 形支架+圆环，人工目视确认），差分链给出
 *   empty=true「与空板基准一致」（pixelDiff 48.68%、色域 -0.2）→ 若二连通过即摘闸，
 *   **下一单直接压在件上打印**。
 * 根因：v172a 残痕规则（构图大变 + 块级离群爆发 + 色域稳定 → 判「件取走后的反光重构」）
 *   只看色域与 burst，**不看漂移方向**——白色件不改色域，与「件已取走」在色域维上完全同形；
 *   且该机基准照（2026-12-03）采时**床板在画面左前方斜着**，与实拍（正下方平着）差位，
 *   48.68% 像素差主要来自**床板位移**而非件事件，被残痕规则误读。
 *
 * 守卫判据：**强暗块**（hot 块中 dB ≤ -15 的块数 ≥ 3）= 板面高光被实体遮挡或几何改变
 *   ——残痕重构的物理方向只会【变亮】（件占位反光重现），强暗是遮挡/位移的独有信号。
 *
 * 定标依据（生产实测 + 帧库回放）：
 *   - 生产 004 实拍（老基准+床板错位配对）：hot 14 / 强暗 7 → 必须拦住（empty=false）
 *   - 帧库残痕系（C5P/H2D 残痕、玻璃透光）：强暗实测 0 → 不得被误升级成 occupied
 *     （误升级=真空板判有件=单无限卡死）
 *
 * 本测试不依赖「合成帧复现几何」——生产配对的实测数值即锚（见 PRODUCTION_004 段）。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

process.env.PRINTER_HOSTS = ''; // 冒烟纪律：置空防真连生产打印机

const ve = require('../src/services/visualEvidence.js');
const { shadeBurstCheck } = ve._internals || {};

const passed = 0;
let ok = 0;
let fail = 0;
function t(name, fn) {
  try { fn(); ok++; console.log(`  ✓ ${name}`); }
  catch (err) { fail++; console.error(`  ✗ ${name} — ${err.message}`); }
}

// ---------- 生产实测锚（2026-12-21 实测，逐块数值） ----------
// 004 实拍对生产基准（2026-12-03 老基准 + 床板错位）：hot 14、强暗 7 → 判有件（拦住）
const PRODUCTION_004_HOT = [
  { i: 0, dB: -29.89, dD: 7.42, hot: true },
  { i: 1, dB: -29.89, dD: -2.15, hot: true },
  { i: 2, dB: 25.9, dD: 30.01, hot: true },
  { i: 3, dB: -19.31, dD: 55.34, hot: true },
  { i: 4, dB: -12.13, dD: 2.27, hot: true },
  { i: 5, dB: -22.1, dD: -2.89, hot: true },
  { i: 6, dB: 47.86, dD: -2.77, hot: true },
  { i: 7, dB: 18.95, dD: 0, hot: true },
  { i: 8, dB: -17.98, dD: -2.93, hot: true },
  { i: 9, dB: 63.72, dD: -2.93, hot: true },
  { i: 10, dB: 12.47, dD: -0.46, hot: true },
  { i: 11, dB: -29.41, dD: 1.85, hot: true },
  { i: 12, dB: -18.11, dD: -2.92, hot: true },
  { i: 13, dB: 18.9, dD: 14.98, hot: true },
];
// 帧库残痕系实测：强暗块 0（负块幅度最大仅 -2.9）
const RESIDUE_HOT = [
  { i: 0, dB: -2.9, dD: -1.4, hot: true },
  { i: 1, dB: -1.4, dD: 0, hot: true },
  { i: 2, dB: 3.2, dD: 1.1, hot: true },
];

console.log('— v199 强暗块守卫（生产锚）—');

t('生产 004 实拍块级数据 → 强暗 7 块 → shadeBurst 成立（必须拦住，不得判空放行）', () => {
  assert.ok(shadeBurstCheck, 'visualEvidence 必须导出 shadeBurstCheck 纯函数');
  const r = shadeBurstCheck(PRODUCTION_004_HOT, { burst: true, chromaStable: true });
  assert.strictEqual(r.strongNeg, 7, `强暗块应为 7，实际 ${r.strongNeg}`);
  assert.strictEqual(r.shadeBurst, true, '强暗 7 ≥ 门槛 3 → shadeBurst 必须成立');
});

t('残痕系块级数据 → 强暗 0 → shadeBurst 不成立（不得误升级成 occupied→单卡死）', () => {
  const r = shadeBurstCheck(RESIDUE_HOT, { burst: true, chromaStable: true });
  assert.strictEqual(r.strongNeg, 0, '残痕系强暗应为 0');
  assert.strictEqual(r.shadeBurst, false, '残痕系不得触发 shadeBurst（真空板不能被误判有件）');
});

t('门槛边界：强暗恰好 3 块触发、2 块不触发（env 可调 VISUAL_STRONG_NEG_MIN）', () => {
  const mk = (n) => Array.from({ length: n }, (_, i) => ({ i, dB: -20, dD: 0, hot: true }));
  assert.strictEqual(shadeBurstCheck(mk(3), { burst: true, chromaStable: true }).shadeBurst, true, '3 块应触发');
  assert.strictEqual(shadeBurstCheck(mk(2), { burst: true, chromaStable: true }).shadeBurst, false, '2 块不触发');
});

t('强度门槛边界：dB=-15 计入、-14.9 不计入（VISUAL_STRONG_NEG_LEVEL 默认 -15）', () => {
  const at = (v) => shadeBurstCheck([{ i: 0, dB: v, dD: 0, hot: true }], { burst: true, chromaStable: true });
  assert.strictEqual(at(-15).strongNeg, 1, 'dB=-15 应计入');
  assert.strictEqual(at(-14.9).strongNeg, 0, 'dB=-14.9 不计入');
});

t('非 hot 块不计入强暗（残差大但非离群块不算遮挡证据）', () => {
  const r = shadeBurstCheck([
    { i: 0, dB: -40, dD: 0, hot: false },
    { i: 1, dB: -40, dD: 0, hot: false },
    { i: 2, dB: -40, dD: 0, hot: false },
  ], { burst: true, chromaStable: true });
  assert.strictEqual(r.strongNeg, 0, '非 hot 块不计入');
});

t('色域剧变时 shadeBurst 不成立（板没了/换板走 structuralBurstReal 通道，语义不重叠）', () => {
  const r = shadeBurstCheck(PRODUCTION_004_HOT, { burst: true, chromaStable: false });
  assert.strictEqual(r.shadeBurst, false, '色域剧变时不得用强暗块判遮挡');
});

console.log('— v199 判定链接线（源码锚）—');

t('residueRecompose 必须排除 shadeBurst（v172a 残痕语义不得吞掉 004 撞板形态）', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'visualEvidence.js'), 'utf8');
  assert.ok(/const residueRecompose = structuralBurst && chromaStable && !shadeBurst/.test(src),
    'residueRecompose 必须排除 shadeBurst');
});

t('occupiedHit 必须含 shadeBurst（强暗块=遮挡/位移证据，绝不判空放行）', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'visualEvidence.js'), 'utf8');
  assert.ok(/occupiedHit[\s\S]{0,600}?\|\|\s*shadeBurst/.test(src),
    'occupiedHit 必须含 shadeBurst 分支');
});

t('envReconstruct 降级必须排除 shadeBurst（整帧重构 vs 局部遮挡互斥）', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'visualEvidence.js'), 'utf8');
  assert.ok(/envReconstruct[\s\S]{0,400}?!shadeBurst/.test(src),
    'envReconstruct 必须排除 shadeBurst');
});

t('「板面有件」note 必须点明强暗块判据（运维看得懂为什么拦住）', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'visualEvidence.js'), 'utf8');
  assert.ok(/强暗块/.test(src), 'note 须点名强暗块（可观测）');
});

console.log(`\n— v199 强暗块守卫：${ok} 通过 / ${fail} 失败 —`);
process.exit(fail ? 1 : 0);
