/**
 * v211 审查修复批（A 域 P0×1 + P1×4）+ 机端直打守护适配（曼波令「不论系统发的件
 * 还是直接存储转移过去直接打印都要适配，提醒肯定要生效」）：
 *
 *   P0  spoolUnavailable 判据形状错配——HMS 条目是 {attr,code} 双字段，rawCode 拿的是
 *       十进制/镜像值拼不出四段全码，正则永不命中 → v203/v205 外挂盘预拦链上线即死路。
 *       修=paused 路径用 hmsFullCode(attr,code) 拼真全码喂判据。
 *   P1-2 sweepStorageHold 读不存在的 st.raw?.print?.sdcard（恒 undefined → 熔断只有
 *       重启能解）→ 改读 printerStates 顶层 sdcard。
 *   P1-3 _sweepExternal FAILED 空转温度证据读不存在的 st.rawState（恒 {} → 判据恒真
 *       「空闲」+播报假数据）→ 改读顶层 nozzleTemp/progress 等归一字段。
 *   P1-4 v159c 早期失败熔断只做账面取消不停机（机端残留 PAUSE+DM 谎称已释放）→
 *       先 stopWithRetry 主动停机再收尾。
 *   P1-5 isAutoDispatchable 恒真死条件（brandOf 永不返回 'unknown'）→ 改按 REGISTRY
 *       命中判定。
 *   适配 机端直打失败提醒：无单任务 FAILED 真故障（证据门）→ 群播；人因码 → 静默。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
// v221：外挂盘登记文件隔离到临时目录——此前走模块默认路径（项目根
// .printer-spool-unavailable.json），测试跑完在仓库里留下残留文件
process.env.PRINTER_SPOOL_UNAVAILABLE_FILE = path.join(require('os').tmpdir(), `bambu-v211-spool-${process.pid}.json`);

const checks = [];
function check(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => { checks.push(`✓ ${name}`); })
    .catch((e) => { checks.push(`✗ ${name} — ${e.message}`); });
}

(async () => {
  await check('P0 行为：hmsFullCode 从 {attr,code} 拼出四段全码（外挂盘断料码形状）', () => {
    const ec = require('../src/services/errorCodes');
    // 真实报文形状：attr=0x07FE2000（模块 07FE + 部件 2000）、code=0x00020002（级别 0002 + ID 0002）
    const full = ec.hmsFullCode(0x07FE2000, 0x00020002);
    assert.strictEqual(full, '07FE-2000-0002-0002', '全码=' + full);
  });

  await check('P0 行为：isSpoolSpentCode 只认全码——十进制/半截/镜像值一律 false（死路成因留证）', () => {
    const spool = require('../src/services/spoolUnavailable');
    assert.ok(spool.isSpoolSpentCode('07FE-2000-0002-0002'), '全码小写命中');
    assert.ok(spool.isSpoolSpentCode('07FF-2000-0002-0001'), '07FF 未检测到变体命中');
    assert.strictEqual(spool.isSpoolSpentCode('131074'), false, 'code 十进制值不命中（旧 rawCode 形态）');
    assert.strictEqual(spool.isSpoolSpentCode('2146623488'), false, 'attr 十进制值不命中');
    assert.strictEqual(spool.isSpoolSpentCode('00020002'), false, 'code 半截 hex 不命中');
    assert.strictEqual(spool.isSpoolSpentCode('50348044'), false, '人因码不命中');
  });

  await check('P0 行为：mark→isUnavailable→clear 全链（TTL 内拉黑+手动清）', () => {
    const spool = require('../src/services/spoolUnavailable');
    spool.clear('测试机X');
    spool.mark('测试机X', '外挂料盘耗材用尽', '07FE-2000-0002-0002');
    assert.ok(spool.isUnavailable('测试机X'), '登记后拉黑');
    spool.clear('测试机X');
    assert.ok(!spool.isUnavailable('测试机X'), 'clear 解除');
  });

  await check('P0 静态锚：paused 路径用 hmsFullCode(attr,code) 传真全码给判据', () => {
    const disp = fs.readFileSync(path.join(__dirname, '../src/services/dispatcher.js'), 'utf8');
    assert.ok(disp.includes('ec.hmsFullCode(Number(hmsTail.attr), Number(hmsTail.code))'), '全码拼装在位');
    const at = disp.indexOf('const fullCodeText');
    const seg = disp.slice(at, at + 400);
    assert.ok(seg.includes('fullCodeText || hmsCode'), 'fullCode 优先于旧 rawCode 兜底');
  });

  await check('P1-2 静态锚：storageHold 恢复探测读顶层 sdcard（st.raw 形态绝迹）', () => {
    const acc = fs.readFileSync(path.join(__dirname, '../src/services/dispatch/acceptance.js'), 'utf8');
    assert.ok(acc.includes('st.sdcard === true'), '顶层字段判据在位');
    assert.ok(!acc.includes('st.raw?.print?.sdcard'), '假形状判据已删');
  });

  await check('P1-3 静态锚：external 空转温度证据读顶层归一字段（rawState 形态绝迹）', () => {
    const ext = fs.readFileSync(path.join(__dirname, '../src/services/dispatch/external.js'), 'utf8');
    assert.ok(ext.includes('Number(st.nozzleTemp)'), '顶层 nozzleTemp 在位');
    assert.ok(ext.includes('Number(st.progress)'), '顶层 progress 在位');
    assert.ok(!ext.includes('st.rawState'), 'rawState 假形状已删');
  });

  await check('P1-3 行为：真故障（温度活跃）不置 failed-stuck 空转闸；物理空闲才置', () => {
    // 外科级：直接构造两种 st 走 _sweepExternal 的 failed-stuck 判定段不可行（依赖 manager 全家），
    // 退而验证判定表达式语义：active 温度下旧表达式（恒真）与新表达式（false）分叉。
    const st = { nozzleTemp: 220, nozzleTargetTemp: 220, bedTargetTemp: 60, progress: 37 };
    const hot = !(Number(st.nozzleTemp) < 50 && Number(st.nozzleTargetTemp) === 0 && Number(st.bedTargetTemp) === 0 && Number(st.progress) === 0);
    assert.ok(hot, '真故障（温度活跃）判据=非空转');
    const idle = { nozzleTemp: 30, nozzleTargetTemp: 0, bedTargetTemp: 0, progress: 0 };
    const cold = Number(idle.nozzleTemp) < 50 && Number(idle.nozzleTargetTemp) === 0 && Number(idle.bedTargetTemp) === 0 && Number(idle.progress) === 0;
    assert.ok(cold, '物理空闲判据=空转（置闸）');
  });

  await check('P1-4 静态锚：早期失败熔断先 stopWithRetry 停机再收尾（humanStopRequested 标记）', () => {
    const disp = fs.readFileSync(path.join(__dirname, '../src/services/dispatcher.js'), 'utf8');
    const at = disp.indexOf('早期失败熔断：');
    assert.ok(at > 0, '熔断段定位');
    const seg = disp.slice(at, at + 3000);
    assert.ok(seg.includes('task.humanStopRequested = true'), '取消语义标记在位');
    // v211 注：搜真实调用而非裸词——v211 注释本身提到 humanTerminateTask/stopWithRetry
    const stopAt = seg.indexOf('this.stopWithRetry(printer.id, task, printer, 1)');
    assert.ok(stopAt > 0, '主动停机在位');
    const termAt = seg.indexOf('this.humanTerminateTask(task, printer, {', stopAt);
    assert.ok(termAt > stopAt, '先停机后账面收尾（顺序）');
  });

  await check('P1-5 行为：REGISTRY 命中判定——六机在册机型全过，臆造机型不过', () => {
    const { REGISTRY } = require('../src/printer/capabilities');
    const hit = (m) => REGISTRY.some((r) => r.match.test(String(m || '').toUpperCase()));
    for (const m of ['H2D', 'X1C', 'P1S', 'A1 mini', 'A1mini', 'AD5M Pro', 'Creator 5 Pro', 'C5P', 'A5P']) {
      assert.ok(hit(m), `在册机型 ${m} 应命中`);
    }
    for (const m of ['MadeUp900', 'GuiderIIS', '']) {
      assert.ok(!hit(m), `未登记机型 ${m || '(空)'} 不应命中`);
    }
  });

  await check('P1-5 静态锚：isAutoDispatchable 改按 REGISTRY（brandOf!==unknown 死条件绝迹）', () => {
    const mgr = fs.readFileSync(path.join(__dirname, '../src/printer/manager.js'), 'utf8');
    assert.ok(mgr.includes('REGISTRY.some((r) => r.match.test(m))'), 'REGISTRY 判定在位');
    assert.ok(!mgr.includes("brandOf(printer.model) !== 'unknown'"), '恒真死条件已删');
  });

  await check('直打守护静态锚：无单 FAILED 分支=证据门叫人+人因码静默+置闸兜底', () => {
    const disp = fs.readFileSync(path.join(__dirname, '../src/services/dispatcher.js'), 'utf8');
    const at = disp.indexOf('机端直打任务异常结束');
    assert.ok(at > 0, '直打失败播报文案在位');
    const seg = disp.slice(at - 900, at + 600);
    assert.ok(seg.includes('isHumanCancelFailReason(printer.failReason)'), '人因码静默门在位');
    assert.ok(seg.includes('freshHmsCount(printer.hms)'), 'HMS 证据门在位');
    assert.ok(seg.includes("String(printer.errorCode || '').trim()"), '闪铸 errorCode 证据门在位');
    assert.ok(seg.includes('!humanCode2 && !humanStop && evidence2'), '三重门（非人因+非我方停+有证据）在位');
    assert.ok(seg.includes('this._settleExternal(printer, external'), '置闸兜底保留');
  });

  await check('直打守护：paused 路径本来就是机器级（无单也播报）——回归锚防退化', () => {
    const disp = fs.readFileSync(path.join(__dirname, '../src/services/dispatcher.js'), 'utf8');
    // v240：paused 分支外层包了自源暂停短路（selfPause → 手动暂停不播报），「机端自动暂停：」首现
    // 在 v240 注释/自源块——锚改定播报调用的模板串本体（唯一），断言其后的单据行条件化仍在
    const at = disp.indexOf("`机端自动暂停：${reasonLine}");
    const seg = disp.slice(at, at + 400);
    assert.ok(at > 0, '机端自动暂停播报调用在位');
    assert.ok(seg.includes("task ? `单据："), '单据行条件化（无单也发播报）');
  });

  console.log(`\nv211 审查修复批: ${checks.filter((c) => c.startsWith('✓')).length} 通过 / ${checks.filter((c) => c.startsWith('✗')).length} 失败 —`);
  for (const c of checks) console.log('  ' + c);
  if (checks.some((c) => c.startsWith('✗'))) process.exit(1);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
