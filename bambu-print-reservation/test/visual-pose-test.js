'use strict';

/** v170 板子姿态迭代测试（曼波令「把曝光、板子姿态等问题都继续迭代解决」）：
 *  三线：①lowBed 软复审（闪铸系无 Z 通道的替代出口——放宽窗重判+三重护栏）
 *        ②M114 姿态上下文（Z 证据随升级 DM 透出）
 *        ③softVerdict 形状契约（_snapBestView 返回 snap 形状不变——调用方按 .ok/.path 消费）
 *  判定器不碰 Jimp（布尔逻辑锚定）；链路锚静态断言。 */

process.env.PRINTER_HOSTS = ''; // 冒烟纪律：置空防真连生产打印机

const assert = require('assert');
const fs = require('fs');
const path = require('path');

let passed = 0, failed = 0;
function t(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (err) { failed++; console.error(`  ✗ ${name}\n    ${err.message}`); process.exitCode = 1; }
}

console.log('— ① 软复审判定窗（wideBlock 布尔逻辑） —');

// 与 visualEvidence.js isPlateBlock 同口径的布尔逻辑锚（改判据须同步改此锚）
function isPlateBlock(blockStd, dMean, blockWarm, wideBlock) {
  const stdLimit = wideBlock ? 40 : 25;
  const meanLimit = wideBlock ? 110 : 70;
  const warmLimit = wideBlock ? 6 : 12;
  return blockStd < stdLimit
    && (Math.abs(dMean) < meanLimit || blockWarm > warmLimit);
}

t('放宽窗：std 30（严格窗出局）+ 亮度差 80（严格窗出局）→ 宽窗收进板面群', () => {
  assert.strictEqual(isPlateBlock(30, 80, 0, false), false, '严格窗必须出局（原判 lowBed 的根因）');
  assert.strictEqual(isPlateBlock(30, 80, 0, true), true, '放宽窗必须收进');
});

t('放宽窗：亮度离群块被暖色通道救回（warm>6）', () => {
  assert.strictEqual(isPlateBlock(30, 200, 8, true), true, '宽窗暖色通道救回');
  assert.strictEqual(isPlateBlock(30, 200, 8, false), false, '严格窗暖阈值 12 不救');
});

t('放宽窗：高纹理块（std 45）两窗都出局——均质前提不放宽', () => {
  assert.strictEqual(isPlateBlock(45, 10, 0, true), false, '均质前提是底线，宽窗不放松');
});

t('放宽窗：位置先验解除（minRow 0）——板子低位时板面可能顶到画面上部', () => {
  const ve = fs.readFileSync(path.join(__dirname, '../src/services/visualEvidence.js'), 'utf8');
  assert.ok(ve.includes('const minRow = wideBlock ? 0 : Math.floor(rows * 0.3);'), '宽窗位置先验必须解除（minRow=0）');
});

console.log('— ② 三重护栏（fail-closed 语义） —');

const veSrc = fs.readFileSync(path.join(__dirname, '../src/services/visualEvidence.js'), 'utf8');
// v176 二拆：视觉链方法迁 visual-chain.js——accSrc 读源=acceptance+visual-chain 拼接
const accSrc = fs.readFileSync(path.join(__dirname, '../src/services/dispatch/acceptance.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '../src/services/dispatch/visual-chain.js'), 'utf8');

t('护栏①：宽窗仍灰区 → fail-closed 返回 empty:null + lowBed 标记（不留模糊结论）', () => {
  const at = veSrc.indexOf('if (wideBlock && empty === null)');
  assert.ok(at > 0, '软复审灰区护栏分支必须存在');
  const seg = veSrc.slice(at, at + 400);
  assert.ok(seg.includes("empty: null") && seg.includes('lowBed: true'), '灰区出口必须 empty:null + lowBed');
  assert.ok(seg.includes('转人工'), '出口文案必须指明转人工');
});

t('护栏②：宽窗判空强制 cautious（legacy 主矩阵 + V2 差分出口双覆盖）', () => {
  // legacy 主矩阵出口
  assert.ok(veSrc.includes('const cautiousOut = wideBlock && empty === true ? true : undefined;'), 'legacy 出口判空强制 cautious');
  // V2 差分出口
  const v2At = veSrc.indexOf('if (wideBlock && empty === true) cautious = true;');
  assert.ok(v2At > 0, 'V2 出口判空强制 cautious 必须存在');
  assert.ok(v2At > veSrc.indexOf('_logFeatures(printerName, features, empty)'), 'V2 强制 cautious 必须在主判定之后（不洗掉光照降级标记逻辑）');
});

t('护栏②消费端：_lowBedSoftRetry 判空无 cautious → 拒绝采信（实现漂移防线）', () => {
  const at = accSrc.indexOf('proto._lowBedSoftRetry');
  assert.ok(at > 0, '_lowBedSoftRetry 方法必须存在');
  const seg = accSrc.slice(at, accSrc.indexOf('proto._poseContext'));
  assert.ok(seg.includes('soft.empty === true && !soft.cautious'), '护栏②消费端校验必须存在');
  assert.ok(seg.includes('拒绝采信'), '漂移防线文案在位');
  assert.ok(seg.includes("{ wideBlock: true }"), '软复审必须透传 wideBlock');
});

t('护栏②落点：external 链 cautious 判空不放行（external 无二连结构→转人工）', () => {
  const at = accSrc.indexOf('proto.releaseExternalVisual');
  const seg = accSrc.slice(at, accSrc.indexOf('proto._acceptancePrevRecord'));
  // v198（12-21 A5P 001 实案）：cautious 增来源区分——本征来源（板面状态已可信）可放行，
  // 其余 cautious（**软复审视野不全**=external 链的主要来源）仍必须拦截转人工。
  // 断言按语义写（不再钉字面串）：拦截分支必须存在、且只在「非本征来源」时拦。
  assert.ok(seg.includes("verdict.cautious && verdict.cautiousSource !== 'intrinsic'"),
    'external 链 cautious 拦截必须存在（仅本征来源豁免）');
  assert.ok(seg.includes('闸保持转人工'),
    '非本征来源的 cautious 必须闸保持转人工（软复审视野不全=不可信，fail-closed 不许放宽）');
  // 软复审来源的 cautious 无 cautiousSource → 必须被拦（断言钉**分支代码**，
  // 不从日志文本起切——日志在分支之后，切不到）
  const branchIdx = seg.indexOf("verdict.cautious && verdict.cautiousSource !== 'intrinsic'");
  assert.ok(branchIdx >= 0, 'external 链必须有 cautious 拦截分支');
  const before = seg.slice(0, branchIdx);
  const after = seg.slice(branchIdx);
  assert.ok(!/releaseHold\(/.test(before), '拦截分支之前不得有 releaseHold（cautious 必须先拦）');
  assert.ok(/闸保持转人工/.test(after.slice(0, 600)), '拦截分支必须走「闸保持转人工」');
});

t('护栏③：判有件天然 fail-closed——软复审不改 occupied 语义', () => {
  // occupied 判定不受 wideBlock 影响（occMin 阈值未放宽）——放宽窗只放宽「定位窗」不放宽「件阈值」
  assert.ok(!veSrc.includes('occMinEdge = wideBlock'), '件阈值不得随宽窗放宽（护栏③）');
  assert.ok(!veSrc.includes('occMinBlob = wideBlock'), '件阈值不得随宽窗放宽（护栏③）');
});

console.log('— ③ softVerdict 形状契约 —');

t('_snapBestView 返回形状不变：软复审命中挂 snap.softVerdict，不包新对象', () => {
  const at = accSrc.indexOf('proto._snapBestView');
  const seg = accSrc.slice(at, accSrc.indexOf('proto.sweepChamberLights'));
  assert.ok(!seg.includes('return { snap,'), 'v170 修正：不得返回包装对象（调用方按 snap.ok/.path 消费会被误判失败）');
  assert.ok(seg.includes('snap.softVerdict = soft.verdict'), '软复审判定必须挂 snap.softVerdict');
  assert.ok(seg.includes('return snap;'), '命中分支必须返回原 snap 对象');
});

t('三个判定消费方优先采信 softVerdict（不重跑全窗判定洗掉放宽窗结论）', () => {
  // 复查链
  assert.ok(accSrc.includes('if (r.softVerdict && r.softVerdict.empty != null)'), '复查链 softVerdict 采信锚');
  assert.ok(accSrc.includes('if (!r.softVerdict && p.printerName && ve.hasBaseline(p.printerName))'), '复查链软复审采纳时跳过全窗重判');
  // external 链
  assert.ok(accSrc.includes('if (snap.softVerdict && snap.softVerdict.empty != null)'), 'external/accept 链 softVerdict 采信锚（external+accept 同款判定语句）');
  // accept 链采纳时跳过抬 Z 复审
  // v226：拍照失败分支加了相机无响应（camDead）处理块，锚后移到 ~4.7k 字符处——窗口 4000→6000
  const acceptAt = accSrc.indexOf("snap = await this._snapBestView(pid, printerName, 'accept')");
  const acceptSeg = accSrc.slice(acceptAt, acceptAt + 6000);
  assert.ok(acceptSeg.includes("if (snap.softVerdict && snap.softVerdict.empty != null)"), 'accept 链采信锚在位');
});

t('V2 入口透传 opts：analyzeBedPlateV2 带 wideBlock 透传 legacy 定位窗', () => {
  assert.ok(veSrc.includes('async function analyzeBedPlateV2(printerName, jpegPath, opts = null)'), 'V2 入口必须收 opts');
  assert.ok(veSrc.includes('analyzeBedPlateLegacy(null, jpegPath, { ...(opts || {}), lowBedPrinter: printerName })'), 'lowBed 定位 legacy 调用必须透传 opts（v221：并透传机名取逐机 lowBed 阈值）');
  assert.ok(veSrc.includes('analyzeBedPlateLegacy(printerName, jpegPath, opts)'), '无基准兜底 legacy 调用必须透传 opts');
});

console.log('— ④ M114 姿态上下文 —');

t('_poseContext 存在且查询失败静默（8899 半死不阻塞判定链）', () => {
  const at = accSrc.indexOf('proto._poseContext');
  assert.ok(at > 0, '_poseContext 方法必须存在');
  const seg = accSrc.slice(at, accSrc.indexOf('proto._meanLuma'));
  assert.ok(seg.includes('queryPosition'), '必须走 8899 M114 queryPosition');
  assert.ok(seg.includes('pos.z < 10'), 'Z 低阈值 10mm 判据在位');
  assert.ok(/catch \{[\s\S]*?姿态证据尽力而为/.test(seg), '查询失败静默锚（不阻塞）');
});

t('两个 lowBed 转人工分支都带姿态上下文（_snapBestView + _recheckWithLift）', () => {
  const bestAt = accSrc.indexOf('proto._snapBestView');
  const bestSeg = accSrc.slice(bestAt, accSrc.indexOf('proto.sweepChamberLights'));
  const reAt = accSrc.indexOf('proto._recheckWithLift');
  // v176 二拆：recheck 是 visual-chain 末方法，sweepReceiptHoldTtl 留 acceptance（拼接后
  // 位置早于 reAt，切片会成空串）——端点改文件尾（recheck 后无同域方法）
  const reSeg = accSrc.slice(reAt);
  for (const [name, seg] of [['_snapBestView', bestSeg], ['_recheckWithLift', reSeg]]) {
    assert.ok(seg.includes('_lowBedSoftRetry'), `${name} 必须先走软复审`);
    assert.ok(seg.includes('_poseContext'), `${name} 转人工分支必须带姿态上下文`);
  }
  assert.ok(reSeg.includes('softRetry: true'), '_recheckWithLift 软复审命中必须标 softRetry');
});

t('_recheckWithLift 软复审帧路径：只采信自拍帧（不猜 preVerdict 路径）', () => {
  // v176 二拆：recheck 后无同域方法——端点改文件尾（同上一测试）
  const reAt = accSrc.indexOf('proto._recheckWithLift');
  const reSeg = accSrc.slice(reAt);
  assert.ok(reSeg.includes('let firstSnapPath = null'), '自拍帧路径记录锚（初始 null）');
  assert.ok(reSeg.includes('firstSnapPath = snap1.path'), '仅自拍成功时记录路径');
  assert.ok(!reSeg.includes('preVerdict.features'), '不得从 preVerdict 猜帧路径（调用方判定可能不带 sourcePath）');
});

console.log('— ⑤ 基准采集不采信软复审（lowBed 基准必须同拒） —');

t('基准采集不采信软复审（lowBed 基准必须同拒）——empty-baseline 端点消费 .ok/.path', () => {
  const routes = fs.readFileSync(path.join(__dirname, '../src/routes/printers.js'), 'utf8');
  const at = routes.indexOf("dispatcher._snapBestView(fleet.id, fleet.name, 'standard-empty-capture')");
  assert.ok(at > 0, '基准采集调用锚');
  const seg = routes.slice(at, at + 300);
  assert.ok(seg.includes('if (!r.ok)'), '基准采集按 snap 形状消费（形状契约回归保护）');
});

console.log('— ⑥ v170d 床回中自动复审（曼波令「回中应该是自动视觉识别里头就要自己有」） —');

t('_bedRecenterIfEligible 存在且护栏三重（床动机/合法态/30min 一次）', () => {
  // v179 重构：/a1|canJogMachine/G28/节流 移入 _bedRecenterNow/_isBedMover（升板链回中
  // 优先复用同一执行体）；IfEligible 保留 pixelDiff 门槛并委托 Now——语义等价，锚随迁
  const at = accSrc.indexOf('proto._isBedMover');
  assert.ok(at > 0, '_isBedMover 方法必须存在（v179 抽取）');
  const seg = accSrc.slice(at, accSrc.indexOf('proto._poseContext'));
  assert.ok(seg.includes('/a1/i.test(model)'), '床动式判定（model 含 A1）');
  assert.ok(seg.includes('!/(x1|p1)/i.test(model)'), 'X1/P1 固定舱排除');
  assert.ok(seg.includes('canJogMachine'), '打印中绝不动轴（canJogMachine 守卫）');
  assert.ok(seg.includes('_bedRecenterAt'), '30min 防循环 Map 在位');
  assert.ok(seg.includes('homeOnPrinter'), '回中动作走 G28 home');
  assert.ok(seg.includes('VISUAL_BED_RECENTER_DIFF || 40'), 'pixelDiff 40% 门槛（板位漂移 23% 不触发）');
  assert.ok(seg.includes('return this._bedRecenterNow'), 'IfEligible 委托 Now（节流单一实现）');
});

t('四个兜圈分支都接入回中（复查 cautious/gray + accept cautious/gray）', () => {
  const count = (accSrc.match(/_bedRecenterIfEligible\(/g) || []).length;
  assert.strictEqual(count, 4, `接线必须恰好四处：复查 cautious/gray + accept cautious/gray（实际 ${count} 处）`);
  assert.ok(accSrc.includes('proto._bedRecenterIfEligible ='), '方法定义在位');
  assert.ok(accSrc.includes('床动机构图剧变先试自动回中'), '接线注释在位');
});

console.log('— ⑧ v170r 板面本体信号（014 实案：热床被拿走→判空放行→空底座开打） —');

t('chroma 通道接入 V2 判定矩阵（occupy/empty 双线+灰区降级守卫）', () => {
  const ve = fs.readFileSync(path.join(__dirname, '../src/services/visualEvidence.js'), 'utf8');
  assert.ok(ve.includes('VISUAL_D_CHROMA_OCC'), 'chroma occupy 线 env 在位');
  assert.ok(ve.includes('VISUAL_D_CHROMA_EMPTY'), 'chroma empty 线 env 在位');
  assert.ok(ve.includes('Math.abs(dChroma) >= chromaOcc'), 'occupiedHit 消费色域剧变');
  assert.ok(ve.includes('Math.abs(dChroma) <= chromaEmp'), 'emptyOk 色域一致性前提');
  assert.ok(ve.includes('chromaCleanSide'), '光照降级分支色域守卫（板没了≠光照）');
  assert.ok(ve.includes('structuralBurst'), '构图大变+块级离群爆发交叉守卫在位');
  assert.ok(ve.includes('板面本体变了'), 'note 区分「板面异常」与「有件」');
  // 实案回放锚：无热床帧 dChroma+41（occupy 线 25）/有件帧 dChroma+6.6（empty 线 8 内）——
  // 通道分离度实锤（件=同色系遮挡 +13%，板没了=色域整体换掉 +80%）
  assert.ok(ve.includes('dChroma'), 'dChroma 随 features 透出（样本/轨迹可观测）');
});

t('弹窗恢复链不直发——挂闸+入队走视觉验收（014 实案链路修复）', () => {
  const seg = accSrc.slice(accSrc.indexOf('proto.sweepGivenUpDialogRecovery'), accSrc.indexOf('proto.dismissGivenUp'));
  assert.ok(seg.includes('IDLE 只证明\n      // 弹窗被点掉') || seg.includes('不证明板面可打'), 'v170r 风险注释在位');
  assert.ok(!seg.includes('await this.manualDispatch(recordId, printerName)'), 'manualDispatch 直发必须绝迹（板没了/有残留全不看就下发）');
  assert.ok(seg.includes('_gateSet(pid, `recover-${recordId}`)'), '恢复改挂 recover- 闸（验收把守）');
  assert.ok(seg.includes('this.queue.push(task)'), '任务入队列（候补触发覆盖）');
  assert.ok(seg.includes('this._acceptanceOnDispatch(pid, recordId)'), '直触验收（有基准判空才摘闸）');
});

console.log('— ⑦ v170p 门态护栏（X1C 反光/H2D 透入两例误判实案） —');t('client doorOpen 探针：home_flag/stat bit23 双通道（真实捕获值验证）', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/printer/client.js'), 'utf8');
  const at = src.indexOf('doorOpen: (() => {');
  assert.ok(at > 0, 'client doorOpen 探针必须存在');
  const seg = src.slice(at, at + 600);
  assert.ok(seg.includes('0x00800000'), 'bit23 掩码必须在位');
  assert.ok(seg.includes('home_flag') && seg.includes('stat'), '双通道（home_flag+stat）都要探');
  assert.ok(seg.includes('return null'), '无传感器/缺字段返 null（P1/A1 不参与判定）');
  // 真实捕获值：ha-bambulab home_flag open=-1058677313/closed=-1067065921；
  // 论坛 stat 46A58000(open)/46258000(closed) —— bit23 语义双值验证
  assert.ok(((-1058677313 >>> 0) & 0x00800000) !== 0, 'home_flag open 实案值 bit23=1');
  assert.ok(((-1067065921 >>> 0) & 0x00800000) === 0, 'home_flag closed 实案值 bit23=0');
  assert.ok(((parseInt('46A58000', 16)) & 0x00800000) !== 0, 'stat open 论坛值 bit23=1');
  assert.ok(((parseInt('46258000', 16)) & 0x00800000) === 0, 'stat closed 论坛值 bit23=0');
});

t('manager 透出 doorOpen + 四条视觉链挂门态护栏（复查/发单验收/确认/external——v242-T1 补齐后两链）', () => {
  const mgr = fs.readFileSync(path.join(__dirname, '../src/printer/manager.js'), 'utf8');
  assert.ok(mgr.includes('doorOpen: status.doorOpen ?? null'), 'manager 必须透出 doorOpen');
  // 复查链（sweepVisualPending 回调，visual-chain.js）：门开跳过判定不清计数不升级
  const vc = fs.readFileSync(path.join(__dirname, '../src/services/dispatch/visual-chain.js'), 'utf8');
  const at0 = vc.indexOf('门态护栏：');
  assert.ok(at0 > 0, '复查链门态护栏必须存在（visual-chain.js）');
  const seg0 = vc.slice(at0 - 200, at0 + 400);
  assert.ok(seg0.includes('doorOpen === true') && seg0.includes('跳过本轮重判'), '复查链门开=跳过本轮');
  // 确认链（v242-T1）：门开不判定不直放，进复查队列等门关
  const at1 = accSrc.indexOf('门态护栏：');
  assert.ok(at1 > 0, '确认链门态护栏必须存在');
  const seg1 = accSrc.slice(at1 - 200, at1 + 400);
  assert.ok(seg1.includes('doorOpen === true') && seg1.includes('确认链'), '确认链门开=跳过判定进复查队列');
  // 发单验收链：门开清键允许下轮重试（同 v170m 死锁修复口径）
  const at2 = accSrc.indexOf('门态护栏（发单验收链同款）');
  assert.ok(at2 > 0, '发单验收链门态护栏必须存在');
  const seg2 = accSrc.slice(at2, at2 + 500);
  assert.ok(seg2.includes('lastAcceptFor = null') && seg2.includes('running = false'), '验收链跳过必须清键清 running（防 v170m 同族死锁）');
  // external 放行链（v242-T1）：门开闸保持不判定
  const at3 = accSrc.indexOf('external 放行链');
  assert.ok(at3 > 0, 'external 链门态护栏必须存在');
  const seg3 = accSrc.slice(at3 - 300, at3 + 300);
  assert.ok(seg3.includes('doorOpen === true') && seg3.includes('闸保持'), 'external 链门开=闸保持');
});

console.log(`\nv170 visual-pose-test：${passed} 过 / ${failed} 败`);
process.exit(failed > 0 ? 1 : 0);
