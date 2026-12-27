/**
 * v178 全量审查修复批测试：四工位（A 分发视觉闸/B 前端/C 服务路由/D 打印机协议）
 * P0 全修 + 高价值 P1 的回归锚。行为级优先（可 require 的纯函数真跑），其余读源锚。
 * 用法：node test/v178-audit-fix-test.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

let pass = 0, failures = 0;
function check(name, fn) { try { fn(); pass++; console.log(`✓ ${name}`); } catch (err) { failures++; console.error(`✗ ${name} — ${err.message}`); } }

const acc = fs.readFileSync(path.join(__dirname, '../src/services/dispatch/acceptance.js'), 'utf8');
const disp = fs.readFileSync(path.join(__dirname, '../src/services/dispatcher.js'), 'utf8');
const ext = fs.readFileSync(path.join(__dirname, '../src/services/dispatch/external.js'), 'utf8');
const cam = fs.readFileSync(path.join(__dirname, '../src/services/cameraSnapshots.js'), 'utf8');
const ff = fs.readFileSync(path.join(__dirname, '../src/printer/flashforge.js'), 'utf8');
const cli = fs.readFileSync(path.join(__dirname, '../src/printer/client.js'), 'utf8');
const printRoute = fs.readFileSync(path.join(__dirname, '../src/routes/print.js'), 'utf8');
const printersRoute = fs.readFileSync(path.join(__dirname, '../src/routes/printers.js'), 'utf8');
const sharedJs = fs.readFileSync(path.join(__dirname, '../src/routes/shared.js'), 'utf8');

// ---------- P0-A1 发单验收三分支清键（v163 以来的死锁族收尾） ----------
check('P0-A1 camFail/判定失败/有件三分支都清 lastAcceptFor（三处新锚）', () => {
  const n = (acc.match(/st\.lastAcceptFor = null;/g) || []).length;
  assert.ok(n >= 3, `清键点应 ≥3（cautious 既有 1 + v178 新 3），实测 ${n}`);
});
check('P0-A1 重验节流锚：入口 acceptRetryBlockUntil 检查+三分支设锚', () => {
  assert.ok(acc.includes('if (st.acceptRetryBlockUntil && Date.now() < st.acceptRetryBlockUntil) return;'), '入口节流锚检查');
  // v226：拍照失败分支改条件退避（camDead → VISUAL_CAMDEAD_RETRY_MS 30min / 否则 5min）——
  // 仍算设锚；另两支维持原 5min 锚。三处合计=3。
  const n5 = (acc.match(/st\.acceptRetryBlockUntil = Date\.now\(\) \+ 5 \* 60 \* 1000;/g) || []).length;
  const nCam = (acc.match(/st\.acceptRetryBlockUntil = Date\.now\(\) \+ \(camDead/g) || []).length;
  assert.strictEqual(n5 + nCam, 3, `三分支各设一次锚，实测 ${n5 + nCam}（5min=${n5} camDead=${nCam}）`);
});

// ---------- P1-A1 _gateSet 覆盖闸清旧码 ----------
check('P1-A1 _gateSet 清旧 rid 取件码（v145 迟到回码防线补全）', () => {
  const seg = disp.slice(disp.indexOf('_gateSet(printerId, hold)'), disp.indexOf('_gateClear(printerId)'));
  assert.ok(seg.includes('this._clearPickupCodesFor(prevRid)'), '_gateSet 必须清旧码');
});

// ---------- P1-A2 dequeue 取消在打单挂残件闸 ----------
check('P1-A2 dequeue printing 分支挂 _gateResidueAfterStop（v146 三态闭环对齐）', () => {
  const seg = disp.slice(disp.indexOf('for (const [printerId, task] of this.printing)'), disp.indexOf("/** 回执闸查询"));
  assert.ok(seg.includes('this._gateResidueAfterStop(printer, task,'), 'dequeue 取消在打单必须挂残件闸');
});

// ---------- P1-A4/A5 externalBusy 自愈 + 滞留升级覆盖非自动机 ----------
check('P1-A4 _healExternalBusy 方法存在且双路径调用', () => {
  assert.ok(ext.includes('proto._healExternalBusy = function'), '方法定义');
  assert.ok(ext.includes('this._healExternalBusy(st, pid, status, now)'), '自动机路径调用');
  const nonAutoSeg = ext.slice(ext.indexOf('if (!st.autoDispatch)'));
  assert.ok(nonAutoSeg.includes('this._healExternalBusy(st, pid, status, now)'), '非自动机路径也调用');
});
check('P1-A5 _escalateExternalHold 方法化且非自动机路径调用', () => {
  assert.ok(ext.includes('proto._escalateExternalHold = function'), '方法定义');
  const nonAutoSeg = ext.slice(ext.indexOf('if (!st.autoDispatch)'));
  assert.ok(nonAutoSeg.includes('this._escalateExternalHold(st, pid, status, now)'), '非自动机路径调用（闪铸直打闸滞留不再零触达）');
});

// ---------- P1-D1 HMS 双字段 + fallback 白名单（行为级真跑） ----------
const ec = require('../src/services/errorCodes');
check('P1-D1 describeHmsDecimal：断料族白名单命中 / 非白名单 03xx 码不再误归 AMS 段', () => {
  assert.ok(ec.describeHmsDecimal(131073), '131073（已实证断料族）仍命中');
  assert.strictEqual(ec.describeHmsDecimal(50331666), null, '0x03000012（03 段未收录）不误归 0200 强拼');
});
check('P1-D1 dispatcher 消费点：HMS attr+code 双字段直接 describeHms 精确查询', () => {
  assert.ok(disp.includes('ec.describeHms(hAttr, hCode)'), '双字段精确查询');
  assert.ok(disp.includes('hmsKeyText'), '键显示用真实 attr/code');
});

// ---------- P1-D2 闪铸 heating 中间态 ----------
check('P1-D2 STATUS_MAP heating→PREPARE（预热窗不再「空闲可派单」）', () => {
  const seg = ff.slice(ff.indexOf('const STATUS_MAP'), ff.indexOf('};', ff.indexOf('const STATUS_MAP')));
  assert.ok(seg.includes("heating: 'PREPARE'"), 'heating 必须映射 PREPARE（准备中，不可派单）');
  assert.ok(seg.includes("busy: 'IDLE'"), 'busy 保留 IDLE（取消链/弹窗链经过，记档待真机标定）');
});

// ---------- P1-D3 FTPS 串行互斥 ----------
check('P1-D3 withFtps/ftpsPut 同队列串行（_ftpsQueueTail）', () => {
  assert.ok(cli.includes('this._ftpsQueueTail = run.catch(() => {})'), '队列尾接线');
  assert.ok((cli.match(/_ftpsQueueTail/g) || []).length >= 4, 'withFtps+ftpsPut 双入口');
});

// ---------- P0-D1 ffmpeg kill 信号 ----------
check('P0-D1 快照超时强杀：SIGKILL+Windows taskkill 兜底（kull 笔误退役）', () => {
  assert.ok(cam.includes("proc.kill('SIGKILL')"), 'SIGKILL');
  assert.ok(!/proc\.kill\('kull'\)/.test(cam), 'kull 笔误的 kill 调用必须清除（注释提及不算）');
  assert.ok(cam.includes('taskkill /pid'), 'Windows 整树兜底');
});

// ---------- P0-D2 闪铸 body 读取超时 ----------
check('P0-D2 rawFetch 成功路径不再提前清 timer（body 读取纳入 abort 作用域）', () => {
  const seg = ff.slice(ff.indexOf('async rawFetch'), ff.indexOf('async postJson'));
  assert.ok(!seg.match(/finally\s*\{\s*clearTimeout/), 'finally 早清 timer 必须移除（原 body 读取无界）');
  assert.ok(seg.includes('clearTimeout(timer);'), '失败路径仍即时清');
});

// ---------- P0-C1/C2 鉴权 ----------
check('P0-C1 position 端点字符串形态鉴权（对象形态=reviewer 全 403）', () => {
  assert.ok(printersRoute.includes("requireUser('reviewer'), async (req, res) => {"), "字符串形态");
  assert.ok(!printersRoute.includes("requireUser({ role:"), '对象形态必须清零');
});
check('P0-C2 process-rules 读端点挂 requireUser（匿名拉规则库+绝对路径实案收口）', () => {
  const seg = printRoute.slice(printRoute.indexOf("router.get('/process-rules'") - 200, printRoute.indexOf("router.post('/process-rules'"));
  assert.ok(seg.includes('requireUser()'), '读窗口必须登录');
});

// ---------- P1-B5 详情端点裁剪 ----------
check('P1-B5 slimReservationDetail 存在且 :id 端点消费（filePath/storedPath 不外带）', () => {
  assert.ok(sharedJs.includes('function slimReservationDetail'), 'shared 定义');
  assert.ok(sharedJs.includes('slimReservationDetail, assertCanManage'), 'shared 导出');
});

console.log(`\n${pass} 项通过，${failures} 项失败`);
process.exit(failures ? 1 : 0);
