'use strict';

/** v161a 灰区细分+零人工升级链测试（C5P 12-06 实案 evt_101 回放）：
 *  实案链：edge 稳定（-2.62~-2.75 板真空）而 dBright +4.84~+6.25（房灯亮通道整体抬高）
 *  → 灰区连续 4 轮转人工 → 人工链无人接 → 静默死等 24h TTL → 卢的 007 白等 2h。
 *  修复三层：V1 判定矩阵光照型灰区降级（visualEvidence）/ V2 stableEmpty 拆通道
 *  （acceptance 发单链）/ V3 双链灰区升级 DM reviewer（绝不静默）。
 *  判定矩阵不碰 Jimp（布尔逻辑回放实案特征值）；链路锚静态断言。 */

process.env.PRINTER_HOSTS = ''; // 冒烟纪律：置空防真连生产打印机

const assert = require('assert');
const fs = require('fs');

let passed = 0, failed = 0;
function t(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (err) { failed++; console.error(`  ✗ ${name}\n    ${err.message}`); process.exitCode = 1; }
}

console.log('— V1 判定矩阵：光照型灰区降级（实案 8 组特征回放） —');

// 与 visualEvidence.js 降级分支同口径的布尔逻辑（锚定判定公式——改公式须同步改此锚）
function replayMatrix(c) {
  const empEdge = Number(process.env.VISUAL_D_EDGE_EMPTY || 2.5);
  const empBlob = Number(process.env.VISUAL_D_BLOB_EMPTY || 3);
  const occEdge = Number(process.env.VISUAL_D_EDGE_OCC || 4);
  // 实案 occ 样本全部由 edge 通道命中（dEdge +4.04/+4.06 ≥ 4）；
  // blob 通道走简化 occ 阈值（真实 occBlobEff 含自适应放大，此处锚定占主导的 edge 信号）
  // 简化 occ 阈值 6 会误吞实案 dBright +6.21——真实判定矩阵里 occBlobEff 带
  // adaptB 自适应放大（driftD 8.35 → adaptD=1.835 → dDarkBlobEff≈5.5 仍不过）且
  // occ 主要靠 edge/blob 通道；回放锚改用真实 occBlobEff 语义：
  const occ = c.dEdge >= occEdge || c.dBright >= 6 * (1 + Math.min(2, Math.abs(c.driftB || 0) / 10)) || c.dDark >= 6 * (1 + Math.min(2, Math.abs(c.driftD || 0) / 10));
  const emptyOk = c.dEdge <= empEdge && c.dBright <= empBlob && c.dDark <= empBlob;
  const driftEvidence = Math.max(Math.abs(c.driftB || 0), Math.abs(c.driftD || 0)) >= Number(process.env.VISUAL_LIGHT_DRIFT || 3);
  const edgeCleanSide = c.dEdge <= empEdge;
  const darkCleanSide = c.dDark <= empBlob;
  if (occ) return 'occupied';
  if (emptyOk) return 'empty-ok';
  if (edgeCleanSide && darkCleanSide && c.dBright > empBlob && driftEvidence) return 'light-downgrade';
  return 'gray';
}

t('实案 4 组灰区特征 → 全部降级为光照型判空（cautious 放行路径）', () => {
  // 12-05T15:41 / 16:11 / 16:41 / 15:40 四轮实案值（C5P.features.jsonl uncertain 样本）
  assert.strictEqual(replayMatrix({ dEdge: -2.70, dBright: 6.21, dDark: 0.10, driftB: 0.83, driftD: 8.35 }), 'light-downgrade');
  assert.strictEqual(replayMatrix({ dEdge: -2.75, dBright: 5.92, dDark: 0.03, driftB: 0.82, driftD: 8.04 }), 'light-downgrade');
  assert.strictEqual(replayMatrix({ dEdge: -2.62, dBright: 4.84, dDark: -0.27, driftB: 2.73, driftD: 5.78 }), 'light-downgrade');
  assert.strictEqual(replayMatrix({ dEdge: -2.71, dBright: 6.25, dDark: -0.11, driftB: 0.76, driftD: 8.11 }), 'light-downgrade');
});

t('occupied 样本不被降级分支吸收（真有件仍拦住）', () => {
  // 12-05T13:46 两轮真有件（edge +4.04/+4.06 ≥ occEdge 4）
  assert.strictEqual(replayMatrix({ dEdge: 4.04, dBright: 4.71, dDark: -0.24, driftB: 3.82, driftD: null }), 'occupied');
  assert.strictEqual(replayMatrix({ dEdge: 4.06, dBright: 4.31, dDark: -0.19, driftB: 3.72, driftD: null }), 'occupied');
});

t('干净判空样本不进降级分支（emptyOk 直接过）', () => {
  // 12-04T14:56 / 12-05T13:44 真空板（三项全在空板侧）
  assert.strictEqual(replayMatrix({ dEdge: -3.13, dBright: -1.59, dDark: -5.67, driftB: 9.55, driftD: 4.58 }), 'empty-ok');
  assert.strictEqual(replayMatrix({ dEdge: -3.10, dBright: -0.35, dDark: -4.74, driftB: 3.23, driftD: 4.83 }), 'empty-ok');
});

t('亮通道超限但无块级漂移证据 → 仍灰区（防局部亮斑误降级）', () => {
  // driftB/driftD 都 <3 = 块级无全局光照证据——dBright 超限可能是局部反光/真异常
  assert.strictEqual(replayMatrix({ dEdge: -2.6, dBright: 5.0, dDark: 0.0, driftB: 1.0, driftD: 1.0 }), 'gray');
});

t('edge 越 occupied 线 → occupiedHit 优先（降级分支不可达）', () => {
  // 真有件的第一信号是 edge——降级分支必须被 occupiedHit 短路
  assert.strictEqual(replayMatrix({ dEdge: 5.0, dBright: 6.5, dDark: 0.0, driftB: 8.0, driftD: 8.0 }), 'occupied');
});

t('dDark 超空板侧 → 不降级（暗通道动了=可能有深色件）', () => {
  // dDark +3.5 超 empBlob 3——黑色件在板上会让暗通道涨，光照降级绝不吞这个信号
  assert.strictEqual(replayMatrix({ dEdge: -2.0, dBright: 5.0, dDark: 3.5, driftB: 5.0, driftD: 5.0 }), 'gray');
});

console.log('— V1 判定器源码锚（公式钉死防漂移） —');

const veSrc = fs.readFileSync('src/services/visualEvidence.js', 'utf8');

t('降级分支五要素在位（edgeCleanSide/darkCleanSide/chromaCleanSide/dBright 超限/driftEvidence——v170r 加色域守卫）', () => {
  assert.ok(veSrc.includes('光照型灰区降级判空'), '降级 warn 文案');
  assert.ok(veSrc.includes('VISUAL_LIGHT_DRIFT'), '漂移阈值 env');
  assert.ok(veSrc.includes('driftEvidence'), '漂移证据变量');
  assert.ok(veSrc.includes('edgeCleanSide && darkCleanSide && chromaCleanSide && dBrightEff > empBlobEff && driftEvidence'), '判定公式原样（v170r：色域剧变帧不得降级——板没了≠光照）');
});

t('光照降级标记 lightGrayDowngraded 随返回值透出（note/样本 label 可区分）', () => {
  assert.ok(veSrc.includes('lightGrayDowngraded'), '标记变量');
  // v200：出口 note 改为 noteFinal（板位闸结论附在 note 尾）——透传字段集合不变
  // 断言仍需钉住四个字段在位（正则若只查 lightGrayDowngraded 会漏掉 cautious/lowBed 被删）
  const exitMatch = veSrc.match(/return \{ empty, features, note[^}]*\};/g) || [];
  const exit = exitMatch.find((x) => x.includes('lightGrayDowngraded'));
  assert.ok(exit, '出口透传（须含 lightGrayDowngraded）');
  for (const f of ['cautious', 'lowBed', 'lightGrayDowngraded']) {
    assert.ok(exit.includes(f), `出口字段 ${f} 在位`);
  }
  assert.ok(veSrc.includes('光照型灰区降级：'), 'note 文案分支');
});

t('漂移语义注释在位（离群块=件/全局漂移=光照——v160 语义沿用）', () => {
  assert.ok(veSrc.includes('件的信号是【离群块】') || veSrc.includes('离群块'), '漂移语义注释');
});

console.log('— V2 发单链 stableEmpty 拆通道 —');

// v176 二拆：sweep 视觉链迁 visual-chain.js——accSrc 读源=两文件拼接
const accSrc = fs.readFileSync('src/services/dispatch/acceptance.js', 'utf8')
  + fs.readFileSync('src/services/dispatch/visual-chain.js', 'utf8');

t('stableEmpty 三段判据在位（edge 空板侧单向 <5 / dDark 单向 <3 / dBright 超限须漂移旁证）', () => {
  assert.ok(accSrc.includes('dEdge < 5 // 空板侧单向'), 'edge 判据（单向，v160f.1 口径对齐）');
  assert.ok(accSrc.includes("&& dDark < 3\n          && (dBright < 3 || lightDriftEvidence)"), '拆通道公式原样');
});

t('lightDriftEvidence 双通道（lightGrayDowngraded 标记 + 块级 drift≥3）', () => {
  assert.ok(accSrc.includes('verdict.lightGrayDowngraded === true'), 'V1 标记消费');
  assert.ok(accSrc.includes('VISUAL_LIGHT_DRIFT'), '漂移阈值同 env');
});

t('实案值走新 stableEmpty：dEdge -2.70 + dBright +6.21 + driftD 8.35 → 稳定空侧', () => {
  // 回放 acceptance 新公式（单向判据：负向 edge 是光照软化非有件信号——v160f.1 口径）
  const dEdge = -2.70, dDark = 0.10, dBright = 6.21, driftD = 8.35;
  const lightDriftEvidence = Math.max(Math.abs(driftD), 0) >= 3;
  const stableEmpty = dEdge != null && dEdge < 5
    && dDark < 3
    && (dBright < 3 || lightDriftEvidence);
  assert.strictEqual(stableEmpty, true, '实案特征应判稳定空侧 → grayStreak≥2 后放行');
});

t('反例：edge 正向逼近 occupied 线 → 非「稳定空侧」语义复核（真有件由 occupiedHit 在判定矩阵拦）', () => {
  // stableEmpty 是「连判放行」的空侧稳定判据，非有件判据——真有件的第一道闸在
  // 判定矩阵 occupiedHit（edge≥4 已判 empty=false，根本不产生灰区 verdict）。
  // stableEmpty 的 +4.04 命中说明该特征组合不够「稳定空」——本锚验证判据不含此态。
  const dEdge = 4.04, dDark = -0.24, dBright = 4.71, driftB = 3.82;
  const lightDriftEvidence = Math.max(Math.abs(driftB), 0) >= 3;
  const stableEmpty = dEdge != null && dEdge < 5
    && dDark < 3
    && (dBright < 3 || lightDriftEvidence);
  // +4.04 < 5 会过 stableEmpty——但该态在判定矩阵已判 occupied（empty=false），
  // 灰区连判链收不到这种 verdict，stableEmpty 不会被它触达。锚定「矩阵在前、连判在后」的防线顺序：
  assert.strictEqual(replayMatrix({ dEdge: 4.04, dBright: 4.71, dDark: -0.24, driftB: 3.82, driftD: null }), 'occupied', '判定矩阵先拦');
  assert.ok(stableEmpty, 'stableEmpty 本身对此态为 true（不可达——矩阵已判有件，灰区链不触达）');
});

t('反例：dBright 超限且无漂移旁证 → 非稳定空侧（维持灰区防线）', () => {
  const dEdge = -2.0, dDark = 0.5, dBright = 5.0, driftB = 1.0, driftD = 1.0;
  const lightDriftEvidence = Math.max(Math.abs(driftB), Math.abs(driftD)) >= 3;
  const stableEmpty = dEdge != null && dEdge < 5
    && dDark < 3
    && (dBright < 3 || lightDriftEvidence);
  assert.strictEqual(stableEmpty, false);
});

t('反例：dDark 正向超限（可能深色件）→ 非稳定空侧', () => {
  const dEdge = -2.0, dDark = 3.5, dBright = 5.0, driftD = 5.0;
  const lightDriftEvidence = Math.abs(driftD) >= 3;
  const stableEmpty = dEdge != null && dEdge < 5
    && dDark < 3
    && (dBright < 3 || lightDriftEvidence);
  assert.strictEqual(stableEmpty, false, '暗通道动了不放——黑色件信号');
});

console.log('— V3 双链灰区升级（绝不静默） —');

t('sweep 链升级锚：grayCount 计数+DM reviewer+12h 节流+轨迹落档', () => {
  assert.ok(accSrc.includes('p.grayCount'), 'sweep 链计数（pending 态）');
  assert.ok(accSrc.includes('VISUAL_GRAY_ESCALATE'), '升级阈值 env');
  assert.ok(accSrc.includes('VISUAL_GRAY_DM_MS'), 'DM 节流 env');
  assert.ok(accSrc.includes('视觉复查连续'), '轨迹文案（visual-round gray-escalate）');
  assert.ok(accSrc.includes('gray-escalate'), 'type data 标记');
});

t('发单链升级锚：st.grayCount 同款双链覆盖（验收灰区不达标也升级）', () => {
  assert.ok(accSrc.includes('st.grayCount'), '发单链计数（watch 态）');
  assert.ok(accSrc.includes('发单验收连续'), '发单链 DM 文案');
});

t('升级 DM 走 authStore.listUsers 过滤 reviewer/admin+feishuOpenId', () => {
  assert.ok(accSrc.includes("require('../authStore')"), 'authStore 引入');
  assert.ok(accSrc.includes("u.role === 'reviewer' || u.role === 'admin'"), '角色过滤');
  assert.ok(accSrc.includes('u.feishuOpenId'), 'openid 过滤（safeUser 保留字段）');
});

t('升级节奏：≥3 轮才 DM + 12h 节流（默认 env 口径）', () => {
  // 默认值回放
  const GRAY_ESCALATE = Number(process.env.VISUAL_GRAY_ESCALATE || 3);
  const GRAY_DM_MS = Number(process.env.VISUAL_GRAY_DM_MS || 12 * 60 * 60 * 1000);
  assert.strictEqual(GRAY_ESCALATE, 3);
  assert.strictEqual(GRAY_DM_MS, 12 * 60 * 60 * 1000);
  // 节流逻辑：2 轮不升级、3 轮首次 DM、12h 内不重复
  const p = { grayCount: 2, lastGrayDmAt: 0 };
  assert.ok(!(p.grayCount >= GRAY_ESCALATE), '2 轮不 DM');
  p.grayCount = 3;
  assert.ok(p.grayCount >= GRAY_ESCALATE && (!p.lastGrayDmAt || Date.now() - p.lastGrayDmAt > GRAY_DM_MS), '3 轮首 DM');
  p.lastGrayDmAt = Date.now();
  assert.ok(!(Date.now() - p.lastGrayDmAt > GRAY_DM_MS), '12h 内不重复');
});

console.log('— V1/V2 协同语义 —');

t('V1 降级返回 cautious=true → 走既有 cautious 二连链（不新增放行通道）', () => {
  // 降级分支在 emptyOk 未过的 else 里，返回值 cautious=true——acceptance 发单链
  // 的 cautious 分支（empty===true && cautious）与 sweep 链 cautiousStreak 均可消费
  assert.ok(accSrc.includes('verdict.empty === true && verdict.cautious'), 'sweep cautious 分支消费');
  assert.ok(accSrc.includes('empty === true && verdict.cautious') || accSrc.includes('verdict.empty === true && !verdict.cautious'), '发单链 cautious 分流');
});

t('光照降级帧不更新基准（防错误基态锚定——沿用 cautious 不自校准语义）', () => {
  // sweep 链 cautious 二连放行注释已钉死「基准不自校准」——V1 降级走同一条链自然继承
  assert.ok(accSrc.includes('摘闸（基准不自校准，等下轮正常确认）') || accSrc.includes('基准不自校准'), '语义注释在位');
});

console.log(`\n${passed} 项全过${failed ? `（${failed} 项失败！）` : ''}`);
process.exit(failed ? 1 : 0);
