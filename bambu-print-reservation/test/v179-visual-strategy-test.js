/**
 * v179 视觉策略迭代批测试（曼波令「巡检视觉模块+跑通可跑机型自动升板回板拍照策略」）
 * 覆盖：巡检端点（无副作用）/闪铸灯控护栏接入/OVERLUMA 逐机/A1mini 纯 lowBed 回中优先/
 * 归位 G28 兜底+单步重试/_bedRecenterNow 抽取。
 * 用法：node test/v179-visual-strategy-test.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

let pass = 0, failures = 0;
function check(name, fn) { try { fn(); pass++; console.log(`✓ ${name}`); } catch (err) { failures++; console.error(`✗ ${name} — ${err.message}`); } }

const vc = fs.readFileSync(path.join(__dirname, '../src/services/dispatch/visual-chain.js'), 'utf8');
const pr = fs.readFileSync(path.join(__dirname, '../src/routes/printers.js'), 'utf8');

check('巡检端点存在且默认不动机械（lift 需显式 opt-in）', () => {
  assert.ok(pr.includes("router.get('/:id/visual-inspect'"), '端点注册');
  const seg = pr.slice(pr.indexOf("router.get('/:id/visual-inspect'"), pr.indexOf('visual-inspect') + 4000);
  assert.ok(seg.includes("requireUser('admin')"), 'admin 权限');
  assert.ok(seg.includes('WORKING.includes(fleet.status)'), '在打机拒绝（曼波令「已经在工作的机子先不做」）');
  assert.ok(seg.includes('const canLift = lift'), 'lift 显式开关');
  // v195 门禁修订（003 卡单链路）：「挂闸机不抬 Z」放宽为三分支——闸机（板面待确认）
  // 可抬板复查，manual- 运维闸与在打机仍拒；判定收编 lift-config.canLiftForInspect
  const lc = fs.readFileSync(path.join(__dirname, '../src/services/dispatch/lift-config.js'), 'utf8');
  assert.ok(seg.includes('canLiftForInspect'), '门禁走 lift-config 纯函数（三分支单测覆盖）');
  assert.ok(lc.includes("startsWith('manual-')"), 'manual- 运维闸仍拒绝（运维意图优先）');
  assert.ok(lc.includes('canJogMachine 口径') || lc.includes('非静止态'), '在打机不可抬注释留痕');
  assert.ok(seg.includes('_snapBestView') && seg.includes('_snapWithLight'), '双路径：lift 走升板链/默认单拍');
});

check('闪铸灯控护栏接入：直拍短路退役（黑帧/过曝防线覆盖 A5P/C5P）', () => {
  assert.ok(!vc.includes("if (fleet.brand !== 'bambu') return shoot(); // 闪铸无灯控"), '「闪铸无灯控」直拍短路必须清除');
  assert.ok(vc.includes('闪铸不再直拍短路'), 'v179 注释留痕');
  assert.ok(vc.includes("lightControlOnPrinter(printerId, true, 'chamber_light')"), '统一灯控路径');
});

check('OVERLUMA 逐机覆盖键（MODEL 键优先）', () => {
  assert.ok(vc.includes('VISUAL_OVERLUMA_MODEL_'), 'MODEL 逐机键');
  assert.ok(vc.includes("process.env.VISUAL_OVERLUMA\n          || 205"), '全局回退保留');
});

check('回中抽取：_isBedMover/_bedRecenterNow 方法化 + IfEligible 复用', () => {
  assert.ok(vc.includes('proto._isBedMover = function'), '机型判定方法');
  assert.ok(vc.includes('proto._bedRecenterNow = async function'), '回中执行体方法');
  assert.ok(vc.includes('return this._bedRecenterNow(printerId, printerName, `构图剧变'), 'IfEligible 走 Now（节流单一实现）');
});

check('A1mini 纯 lowBed 回中优先：recheck 拓竹分支入口先 G28 重拍', () => {
  const seg = vc.slice(vc.indexOf('proto._recheckWithLift'), vc.indexOf('proto._recheckWithLift') + 6000);
  assert.ok(seg.includes('this._isBedMover(printer)'), '升板链入口床动判定');
  assert.ok(seg.includes('_bedRecenterNow(printerId, printerName, \'lowBed'), 'lowBed 原因回中');
  assert.ok(seg.includes('${tag}-recentered'), '回中后重拍帧');
  assert.ok(seg.includes('lifted: false, recentered: true'), '回中命中直接返回（抬 Z 链跳过）');
});

check('归位加固：重试×1 + 滑动床 G28 兜底', () => {
  const seg = vc.slice(vc.indexOf('v179：归位加固'), vc.indexOf('v179：归位加固') + 1500);
  assert.ok(seg.includes('for (let i = 0; i < 2 && !homed; i++)'), '归位重试循环');
  assert.ok(seg.includes('homeOnPrinter(printerId)'), 'G28 兜底');
  assert.ok(seg.includes('G28 全轴归零兜底'), '兜底日志留痕');
});

check('抬升单步重试（帧瞬断不浪费已动 Z 位移）', () => {
  const seg = vc.slice(vc.indexOf('if (!snapN.ok)'), vc.indexOf('if (!snapN.ok)') + 600);
  assert.ok(seg.includes('${tag}-lifted${liftedMm}r'), '重拍帧 tag');
  assert.ok(seg.includes('1200'), '短等待');
});

check('_bedRecenterNow 30min 节流保留（防重复 G28）', () => {
  const seg = vc.slice(vc.indexOf('proto._bedRecenterNow'), vc.indexOf('proto._bedRecenterIfEligible'));
  assert.ok(seg.includes('30 * 60 * 1000'), '节流窗口');
  assert.ok(seg.includes('canJogMachine'), '合法态门控');
});

console.log(`\n${pass} 项通过，${failures} 项失败`);
process.exit(failures ? 1 : 0);
