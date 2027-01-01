/**
 * 分发引擎匹配逻辑单测（不连打印机/飞书，纯逻辑验证）
 * 用法：node test/dispatcher-test.js
 */
const assert = require('assert');

// 隔离：让 manager 保持 0 台打印机、不触发外部调用
process.env.PLAZA_BITABLE_TABLE_ID = ''; // 测试禁用动态广场写表（防污染生产表）
process.env.PRINTER_HOSTS = '';

const { colorDistance, materialMatch } = require('../src/services/dispatcher');
const dispatcher = require('../src/services/dispatcher');
const config = require('../src/config');

let failures = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`✓ ${name}`);
  } catch (err) {
    failures++;
    console.error(`✗ ${name} — ${err.message}`);
  }
}

// ---------- 色彩距离 ----------
check('白色 vs 米白 视为同色', () => {
  assert.ok(colorDistance('#FFFFFF', '#F2EFE9') < config.dispatch.colorDistanceThreshold);
});
check('白色 vs 黑色 距离极大', () => {
  assert.ok(colorDistance('#FFFFFF', '#000000') > config.dispatch.colorDistanceThreshold);
});
check('红色 vs 标准红 接近', () => {
  assert.ok(colorDistance('#E8261C', '#FF0000') < config.dispatch.colorDistanceThreshold);
});
check('红色 vs 橙色 不匹配', () => {
  assert.ok(colorDistance('#E8261C', '#FFA500') > config.dispatch.colorDistanceThreshold);
});
check('蓝色 vs 紫色 不匹配', () => {
  assert.ok(colorDistance('#0070C0', '#7030A0') > config.dispatch.colorDistanceThreshold);
});
check('非法 hex 返回 Infinity', () => {
  assert.ok(colorDistance('', '#FFFFFF') === Infinity);
});

// ---------- 材料匹配 ----------
check('PLA = PLA 精确匹配', () => {
  assert.equal(materialMatch('PLA', 'PLA'), 'exact');
});
check('PLA-CF × PLA 必须拒绝（v161：旧家族软匹配断言反转——CF 与基材互斥）', () => {
  assert.ok(!materialMatch('PLA-CF', 'PLA'));
});
check('PETG 与 PLA 不匹配', () => {
  assert.ok(!materialMatch('PETG', 'PLA'));
});
check('大小写与空格归一', () => {
  assert.equal(materialMatch(' petg ', 'PETG-HF'), 'family');
});
// v161（P1S 打废实案 2026-12-04 曼波令「PETG 和 PETG-CF 不能混用参数，必须拒绝」）：
// -CF 与基材互斥——耐磨纤维磨坏普通喷嘴、增强料参数档不同。family 旧语义把
// 「PETG × PETG-CF」放行正是事故根因。CF 边界规则：cfOf（含 CF）不等=拒——
// 基材↔-CF、-CF↔普通变体都算跨界；两边同为 CF（exact）或同为非 CF 变体（family）合法。
check('PETG × PETG-CF 必须拒绝（v161 事故根因）', () => {
  assert.ok(!materialMatch('PETG', 'PETG-CF'));
});
check('PETG-CF × PETG 必须拒绝（反向同理）', () => {
  assert.ok(!materialMatch('PETG-CF', 'PETG'));
});
check('PLA × PLA-CF 必须拒绝', () => {
  assert.ok(!materialMatch('PLA', 'PLA-CF'));
});
check('PLA-CF 需求 × PLA-CF 槽 exact（CF 对 CF 合法）', () => {
  assert.equal(materialMatch('PLA-CF', 'PLA-CF'), 'exact');
});
check('PLA-CF × PLA-HF 必须拒绝（CF 件不能落普通变体槽）', () => {
  assert.ok(!materialMatch('PLA-CF', 'PLA-HF'));
});
check('PETG-HF × PETG 无 CF 跨界家族匹配（普通变体）', () => {
  assert.equal(materialMatch('PETG-HF', 'PETG'), 'family');
});

// ---------- 选机逻辑 ----------
function fakePrinter(id, name, model, trays) {
  return {
    id, name, model,
    autoDispatch: true,
    status: '空闲',
    ams: trays.map((t, i) => ({
      slot: `AMS ${i + 1}`,
      type: t[0],
      colorHex: t[1],
      active: false,
      external: false,
    })),
  };
}

const X1C1 = fakePrinter(1, 'X1C-01', 'X1C', [['PLA', '#FFFFFF'], ['PETG', '#FF0000']]);
const X1C2 = fakePrinter(2, 'X1C-02', 'X1C', [['PLA', '#E8261C'], ['PLA', '#000000']]);
const H2D = fakePrinter(3, 'H2D', 'H2D', [['PETG', '#0070C0']]);

check('PLA×白色 → 匹配装白 PLA 的 X1C-01', () => {
  const task = { materialType: 'PLA', color: '白色' };
  assert.equal(dispatcher.matchPrinter(task, [X1C1, X1C2, H2D]).name, 'X1C-01');
});
check('PLA×红色 → 匹配装红 PLA 的 X1C-02', () => {
  const task = { materialType: 'PLA', color: '红色' };
  assert.equal(dispatcher.matchPrinter(task, [X1C1, X1C2, H2D]).name, 'X1C-02');
});
check('PETG×蓝色 → 匹配 H2D', () => {
  const task = { materialType: 'PETG', '颜色': '蓝色', color: '蓝色' };
  assert.equal(dispatcher.matchPrinter(task, [X1C1, X1C2, H2D]).name, 'H2D');
});
check('ABS 无机装载 → 匹配不到', () => {
  const task = { materialType: 'ABS', color: '白色' };
  assert.equal(dispatcher.matchPrinter(task, [X1C1, X1C2, H2D]), null);
});
check('未填材料 → 任意有料打印机', () => {
  const task = { materialType: '', color: '' };
  assert.equal(dispatcher.matchPrinter(task, [X1C1]).name, 'X1C-01');
});
check('指定打印机优先', () => {
  const task = { materialType: 'PLA', color: '白色', assignedPrinter: 'H2D' };
  assert.equal(dispatcher.matchPrinter(task, [X1C1, H2D]).name, 'H2D');
});
check('指定打印机=钉死（2026-10-16 曼波真机反馈「选 A5P 却被分到 X1C」）：不可用时滞留不改派', () => {
  // ① 品牌不符：3mf 单指定闪铸机——候选里没有它，必须返回 null（绝不落到 X1C 顶替）
  const ffAssigned = { ...H2D, name: '闪铸A5P', model: 'AD5M Pro' };
  const t1 = { materialType: 'PLA', color: '白色', assignedPrinter: '闪铸A5P', fileName: 'x.gcode.3mf' };
  assert.equal(dispatcher.matchPrinter(t1, [ffAssigned, X1C1]), null, '品牌不符→滞留等人工');
  // ② 指定机忙碌（不在候选）：等待，不派他机
  const busy = { ...X1C1, name: 'X1C-01', status: '打印中' };
  const t2 = { materialType: 'PLA', color: '白色', assignedPrinter: 'X1C-01', fileName: 'a.3mf' };
  assert.equal(dispatcher.matchPrinter(t2, [busy, H2D]), null, '指定机忙碌→等待');
  // ③ 指定机可用：照常命中（既有行为不回归）
  const t3 = { materialType: 'PLA', color: '白色', assignedPrinter: 'X1C-02', fileName: 'a.3mf' };
  assert.equal(dispatcher.matchPrinter(t3, [X1C1, X1C2, H2D]).name, 'X1C-02');
});
check('brandForFileWithMeta：切片文件内嵌机型优先于扩展名（2026-10-16 曼波真机）', () => {
  assert.equal(dispatcher.brandForFileWithMeta('x.gcode.3mf', 'Flashforge Adventurer 5M Pro'), 'flashforge', '拿闪铸机子切的 3mf → 闪铸');
  assert.equal(dispatcher.brandForFileWithMeta('x.gcode.3mf', 'Bambu Lab H2D'), 'bambu');
  assert.equal(dispatcher.brandForFileWithMeta('x.gcode.3mf', null), 'bambu', '无内嵌机型时退回扩展名');
  assert.equal(dispatcher.brandForFileWithMeta('y.gcode', null), 'flashforge');
  // 内嵌机型 + 指定闪铸机 → 命中（2026-10-28 曼波令：切片件不做自动分发，指定即权威）
  const ff = { ...H2D, name: '闪铸A5P', model: 'AD5M Pro', ams: [{ slot: '进料口', type: 'PLA', colorHex: '', active: true, external: true }] };
  const t = { materialType: 'PLA', color: '白色', fileName: 'x.gcode.3mf', machineModel: 'Flashforge Adventurer 5M Pro', assignedPrinter: '闪铸A5P' };
  assert.equal(dispatcher.matchPrinter(t, [ff, X1C1]).name, '闪铸A5P', '内嵌闪铸机型 + 指定 → 命中闪铸机');
  assert.equal(dispatcher.matchPrinter({ ...t, assignedPrinter: undefined }, [ff, X1C1]), null, '切片件留空不自动分发（滞留等指定）');
});
check('占用中的打印机不在候选（快照只传空闲）', () => {
  const printingX1C1 = { ...X1C1, status: '打印中' };
  const task = { materialType: 'PLA', color: '白色' };
  // 模拟 getAvailablePrinters 已过滤打印中的机器
  assert.equal(dispatcher.matchPrinter(task, [printingX1C1, H2D]), null);
});
check('静止残留故障（FAILED 挂态）同空闲可派单（2026-10-16 方案B）', () => {
  const task = { materialType: 'PETG', color: '蓝色' };
  const residueH2D = { ...H2D, status: '故障', gcodeState: 'FAILED', activeTask: null, progress: 0 };
  assert.equal(dispatcher.matchPrinter(task, [residueH2D]).name, 'H2D', '残留挂态放行（新任务开打自动顶掉残留）');
  const midFail = { ...H2D, status: '故障', gcodeState: 'FAILED', activeTask: null, progress: 47 };
  assert.equal(dispatcher.matchPrinter(task, [midFail]), null, '中途失败（进度>0）不放行');
  const tracedTask = { ...H2D, status: '故障', gcodeState: 'FAILED', activeTask: { id: 1 }, progress: 0 };
  assert.equal(dispatcher.matchPrinter(task, [tracedTask]), null, '有在册任务不放行');
});

// ---------- v185 CAD 直投单材料定档（R20261218-005 J5.step 实案） ----------
check('v185 CAD 直投单材料留空 → 入队即定档 PLA（与切片默认档同一真源）', () => {
  const t = { recordId: 'T-v185-a', applicationNo: 'R-TEST-A', fileName: 'J5.step', materialType: '' };
  assert.ok(dispatcher.enqueue(t, { silent: true }), '入队成功');
  assert.equal(t.materialType, 'PLA', 'STEP 单留空材料在选机前定档 PLA');
  dispatcher.dequeue('T-v185-a');
});
check('v185 3mf 直通件材料留空 → 不定档（材料反推 exclude/prefer 合法语义）', () => {
  const t = { recordId: 'T-v185-b', applicationNo: 'R-TEST-B', fileName: 'box.gcode.3mf', materialType: '' };
  dispatcher.enqueue(t, { silent: true });
  assert.equal(t.materialType, '', '3mf 留空保持空串，反推标签在选机层生效');
  dispatcher.dequeue('T-v185-b');
});
check('v185 材料已填的 CAD 单不被覆盖', () => {
  const t = { recordId: 'T-v185-c', applicationNo: 'R-TEST-C', fileName: 'J5.step', materialType: 'PETG' };
  dispatcher.enqueue(t, { silent: true });
  assert.equal(t.materialType, 'PETG', '用户手填材料权威，不定档');
  dispatcher.dequeue('T-v185-c');
});
check('v185 005 场景复现：PLA 需求对仅装 TPU 外挂盘的机器 → 不选（此前空材料恒过导致选中后映射层拒收）', () => {
  const a1miniTpuOnly = {
    id: 4, name: 'A1mini', model: 'A1 mini', autoDispatch: true, status: '空闲',
    ams: [{ slot: '外挂', type: 'TPU', colorHex: '#FFFFFF', active: false, external: true }],
  };
  const task = { materialType: 'PLA', color: '', fileName: 'J5.step' };
  assert.equal(dispatcher.matchPrinter(task, [a1miniTpuOnly]), null, '无 PLA 槽不选（转人工缺料提示）');
  assert.equal(
    dispatcher.matchPrinter(task, [a1miniTpuOnly, X1C1]).name, 'X1C-01',
    '有 PLA 槽的机器照常命中'
  );
});

// ---------- v185b 分发链口径统一（candidateTrays 单一真源） ----------
check('v185b 005 第二形态：单喷嘴机 AMS+外挂并存——选机层按机器装载态二态二选一，绝不混池（v222c）', () => {
  // 事故形态：X1C AMS 装 PLA、外挂登记 TPU（单喷嘴料道二选一）——选机层若 sees 被互斥的槽，
  // 到映射层才拒收=白忙一轮。v222c：归哪一态由机器报的装载态决定（extLoaded），不看登记条目
  const mk = (extLoaded) => ({
    id: 9, name: 'X1C-MIX', model: 'X1 Carbon', autoDispatch: true, status: '空闲',
    nozzles: [{}],
    ams: [
      { slot: 'AMS 0·槽1', type: 'PLA', colorHex: '#FFFFFF', amsId: 0, trayId: 1 },
      { slot: '外挂料盘·右', type: 'TPU', colorHex: '#000000', external: true, amsId: 255, trayId: 0, extLoaded },
    ],
  });
  const petg = { materialType: 'PETG', color: '', fileName: 'J5.step' };
  const tpu = { materialType: 'TPU', color: '', fileName: 'J5.step' };
  const pla = { materialType: 'PLA', color: '', fileName: 'J5.step' };
  const extState = mk(true);   // 外挂料在挤出机 → 外挂态
  assert.equal(dispatcher.matchPrinter(petg, [extState]), null,
    '外挂态：PETG 需求对「AMS PLA+外挂 TPU」不选（池中无 PETG 槽）');
  assert.equal(dispatcher.matchPrinter(tpu, [extState]).name, 'X1C-MIX',
    '外挂态：TPU 需求命中外挂盘');
  assert.equal(dispatcher.matchPrinter(pla, [extState]), null,
    '外挂态：AMS 槽被外挂占道，PLA 需求不选（绝不混池）');
  const amsState = mk(false);  // 无装载=AMS 态（曼波：两路都不在挤出机等效于接入 AMS）
  assert.equal(dispatcher.matchPrinter(petg, [amsState]), null,
    'AMS 态：PETG 需求不选（AMS 里是 PLA）');
  assert.equal(dispatcher.matchPrinter(tpu, [amsState]), null,
    'AMS 态：外挂登记条目不进池，TPU 需求不选（不再白跑没接的外挂）');
  assert.equal(dispatcher.matchPrinter(pla, [amsState]).name, 'X1C-MIX',
    'AMS 态：PLA 需求命中 AMS 槽');
});
check('v185b 特种槽对选机层不可见（v124 缺位补齐——此前 findTray 无隔离）', () => {
  const specialSlotsStore = require('../src/services/specialSlotsStore');
  const x1cSpecial = {
    id: 10, name: 'X1C-SP', model: 'X1 Carbon', autoDispatch: true, status: '空闲',
    nozzles: [{}],
    ams: [
      { slot: 'AMS 0·槽1', type: 'PLA', colorHex: '#FFFFFF', amsId: 0, trayId: 1 }, // 特种隔离槽（显示 PLA 实为特种料）
      { slot: 'AMS 0·槽2', type: 'TPU', colorHex: '#000000', amsId: 0, trayId: 2 },
    ],
  };
  specialSlotsStore.set('X1C-SP', ['AMS 0·槽1']);
  try {
    assert.equal(dispatcher.matchPrinter({ materialType: 'PLA', color: '', fileName: 'J5.step' }, [x1cSpecial]), null,
      '隔离槽显示 PLA 但对选机层不可见——PLA 需求不选本机');
    assert.equal(
      dispatcher.matchPrinter({ materialType: 'TPU', color: '', fileName: 'J5.step' }, [x1cSpecial]).name, 'X1C-SP',
      '普通槽 TPU 照常命中'
    );
  } finally {
    specialSlotsStore.set('X1C-SP', []);
  }
});

// ---------- 队列排序 ----------
check('加急任务排在普通任务前', () => {
  dispatcher.queue = [
    { recordId: 'a', isUrgent: false, enqueuedAt: 100 },
    { recordId: 'b', isUrgent: true, enqueuedAt: 200 },
  ];
  dispatcher.sortQueue();
  assert.equal(dispatcher.queue[0].recordId, 'b');
  dispatcher.queue = [];
});

// ---------- v162 视觉模块工作中状态量（静态锚） ----------
check('v162 静态锚：「视觉模块工作中」三处接线（验收启动/连判轮次/持闸排队）', () => {
  const fs = require('fs');
  // D 线拆分第二步（2026-12-05）：验收域 29 方法搬 dispatch/acceptance.js——
  // 发单触发验收/cautious 轮次两处落点随方法迁移
  // D 线拆分第三步（2026-12-05）：matchPrinter 随选机域搬 dispatch/matching.js——
  // 持闸排队轨迹落点随方法迁移改读新文件
  const acc = fs.readFileSync(require('path').join(__dirname, '../src/services/dispatch/acceptance.js'), 'utf8');
  const mch = fs.readFileSync(require('path').join(__dirname, '../src/services/dispatch/matching.js'), 'utf8');
  assert.ok(mch.includes('👁 视觉模块工作中'), '持闸排队轨迹必须随 matchPrinter 落在 matching.js（排队分支）');
  assert.ok(acc.includes('👁 视觉模块工作中'), '验收启动轨迹必须含状态量文案（acceptance.js）');
  assert.ok(
    (mch.match(/视觉模块工作中/g) || []).length
      + (acc.match(/视觉模块工作中/g) || []).length >= 3,
    '三处落点（发单触发验收/cautious 轮次/持闸排队）都要在'
  );
  // D 线拆分第二步续（2026-12-05 G 工位）：提交口 queueHint 随 reservations 组迁入
  // routes/reservations.js——锚跟文件走
  const idx = fs.readFileSync(require('path').join(__dirname, '../src/routes/reservations.js'), 'utf8');
  assert.ok(idx.includes('视觉模块工作中'), 'queueHint 提交回执也要说视觉确认中（routes/reservations.js）');
});

check('v170b 静态锚：announce 走卡片消息通道（text 消息 markdown 裸 ** + elements[0] 截断详情双实锤——缺料提醒只剩标题行）', () => {
  const fs = require('fs');
  const disp = fs.readFileSync(require('path').join(__dirname, '../src/services/dispatcher.js'), 'utf8');
  const at = disp.indexOf('function announce(');
  assert.ok(at > 0, 'announce 函数必须存在');
  const seg = disp.slice(at, disp.indexOf('function sendFailureReport'));
  assert.ok(seg.includes('sendMessage(cardObj, webhook)'), 'announce 必须走 bot.sendMessage 卡片通道（markdown 渲染+全 elements）');
  assert.ok(seg.includes('.buildTextCard(name,'), '字符串 card 必须包 buildTextCard（name 当标题）');
  assert.ok(!seg.includes("msg_type: 'text'"), '裸 text 消息绝迹（markdown 不渲染+详情截断）');
  assert.ok(!seg.includes("require('http')"), 'v170a 手工 http/https 分流退役（sendMessage 内 fetch 处理）');
  assert.ok(!seg.includes('JSON.stringify(card).slice(0, 200)'), 'JSON 兜底截断绝迹（详情不再丢）');
  // 30min 同名节流保留
  assert.ok(seg.includes('30 * 60 * 1000'), '同名 30min 节流保留');
});

check('v170c 静态锚：机器级异常 DM 叫人（曼波问「机器在卡这种提醒为什么没有私信」——挂态命中原只有日志+广场，A1mini/P1S 双挂实案）', () => {
  const fs = require('fs');
  const path = require('path');
  const disp = fs.readFileSync(path.join(__dirname, '../src/services/dispatcher.js'), 'utf8');
  assert.ok(disp.includes('function notifyReviewersDm'), 'notifyReviewersDm 模块级函数必须存在');
  assert.ok(disp.includes('module.exports.notifyReviewersDm'), '必须导出供测试/运维口复用');
  assert.ok(disp.includes('installExternal(Dispatcher.prototype, { notifyReviewersDm, notifyUserDm })'), '挂载点必须注入 external 域（v173：notifyUserDm 供 external 闸滞留升级 DM 相关人）');
  const ext = fs.readFileSync(path.join(__dirname, '../src/services/dispatch/external.js'), 'utf8');
  const probeAt = ext.indexOf('FAILED 挂态空转探测命中');
  assert.ok(probeAt > 0, '挂态探测日志锚');
  const extSeg = ext.slice(probeAt, probeAt + 800);
  assert.ok(extSeg.includes('notifyReviewersDm('), '挂态命中必须 DM reviewer/admin（log+plaza 不够）');
  const mch = fs.readFileSync(path.join(__dirname, '../src/services/dispatch/matching.js'), 'utf8');
  assert.ok(mch.includes('task._failedWaitHintAt'), 'FAILED 等待节流键在位');
  assert.ok(mch.includes('notifyApplicantDm(task.recordId, waitMsg)'), 'FAILED 等待必须 DM 申请人');
  // v170f（曼波令「只有报错群播报和私聊双路」）：挂态等待非报错——收群播只 DM
  assert.ok(!mch.includes('`挂态等待 ${task.recordId}`'), 'v170f：挂态等待群播卡绝迹（只 DM 申请人）');
  // v170i（曼波 A5P 弹窗实验）：RST 熔断+闪铸机 → 点名 DM 管理员（弹窗点确认勿点再次打印）
  // v187（曼波纠正「C5P 弹窗不挡」）：判定收窄到 A5P 系——锚随真源形态改（语义不变：
  // terminated+闪铸 A5P 系才点名，C5P 走真实失败）
  // v208（12-23 C5P 实测推翻）：判定改按**失败形态**（ffDialogBlockError）——busy(code:2)
  // 形态全闪铸机型成立（C5P 实测在案），terminated 形态仍只认 A5P 系
  assert.ok(disp.includes('const rstDialog = ffDialogBlockError(printer, err);'), '弹窗判定锚在位（v208 改按形态判）');
  assert.ok(disp.includes('勿点「再次打印」'), '弹窗 DM 必须警告再次打印=重打');
  // v170k（曼波令「给 a5p 做单独的重试分发轮询」）：弹窗点掉（FINISH→IDLE）自动恢复
  assert.ok(disp.includes('task._rstDialogBlock = true'), 'RST 分支必须打弹窗恢复标记');
  assert.ok(disp.includes('sweepGivenUpDialogRecovery'), '巡检必须接线（receiptTtlTimer 节奏）');
  // v187（曼波纠正 2026-12-19「C5P 不同于 A5P，弹窗不会挡」）：机型闸函数本身仍保留——
  // A5P 系（5M/AD5M/A5P 串）true，Creator 系（C5P/Creator 5 Pro）false，非闪铸 false
  const { ffDialogBlockPrinter, ffDialogBlockError } = require('../src/services/dispatch/pure');
  assert.equal(ffDialogBlockPrinter({ brand: 'flashforge', model: 'AD5M Pro' }), true, 'A5P=AD5M Pro 弹窗挡上传（v170 系实锤）');
  assert.equal(ffDialogBlockPrinter({ brand: 'flashforge', model: 'Adventurer 5M' }), true, '5M 系同判');
  assert.equal(ffDialogBlockPrinter({ brand: 'flashforge', model: 'Creator 5 Pro' }), false, 'v187：C5P 弹窗不挡，terminated 不得误判等取件');
  assert.equal(ffDialogBlockPrinter({ brand: 'flashforge', model: 'Creator 5' }), false, 'Creator 5 同判');
  assert.equal(ffDialogBlockPrinter({ brand: 'bambu', model: 'X1C' }), false, '非闪铸恒 false');
  assert.equal(ffDialogBlockPrinter(null), false, '空机保守 false');
  // v208（12-23 C5P 实测）：形态判定函数——
  //   ① busy 形态（[等弹窗] 标记）→ 全闪铸机型 true（C5P 实测在案）
  //   ② terminated/RST 形态 → 仅 A5P 系 true（v187 结论保留：C5P 的 RST 不是这一族）
  assert.equal(ffDialogBlockError({ brand: 'flashforge', model: 'Creator 5 Pro' }, new Error('uploadGcode 失败(HTTP 200): Printer is busy（打印机忙碌：[等弹窗]——请点掉后重试）')), true, 'v208：busy 形态对 C5P 也成立（实测弹窗挡上传）');
  assert.equal(ffDialogBlockError({ brand: 'flashforge', model: 'Creator 5 Pro' }, new Error('terminated')), false, 'v208：C5P 的 terminated 仍不判等取件（v187 结论保留）');
  assert.equal(ffDialogBlockError({ brand: 'flashforge', model: 'AD5M Pro' }, new Error('terminated')), true, 'v208：A5P 的 terminated 仍判等取件（v170 系实锤）');
  assert.equal(ffDialogBlockError({ brand: 'flashforge', model: 'AD5M Pro' }, new Error('busy [等弹窗]')), true, 'v208：A5P 的 busy 形态同样成立');
  assert.equal(ffDialogBlockError({ brand: 'bambu', model: 'X1C' }, new Error('busy [等弹窗]')), false, 'v208：非闪铸恒 false');
  assert.equal(ffDialogBlockError(null, new Error('busy [等弹窗]')), false, 'v208：空机保守 false');
  const acc = fs.readFileSync(path.join(__dirname, '../src/services/dispatch/acceptance.js'), 'utf8');
  assert.ok(acc.includes('proto.sweepGivenUpDialogRecovery'), '弹窗恢复巡检方法必须在 acceptance.js');
  const sweepAt = acc.indexOf('proto.sweepGivenUpDialogRecovery');
  const sweepSeg = acc.slice(sweepAt, sweepAt + 1600);
  assert.ok(sweepSeg.includes("_rstDialogBlock"), '巡检只碰 RST 标记任务');
  assert.ok(sweepSeg.includes("st.gcodeState !== 'IDLE'"), '判定信号=FINISH（弹窗页）→IDLE（已清）');
  // v170r（014 实案）：恢复不再 manualDispatch 直发（板没了/有残留全不看就下发=空底座开打）——
  // 改挂 recover- 闸+入队，走 _acceptanceOnDispatch 视觉验收（板空才摘闸）
  assert.ok(!sweepSeg.includes('await this.manualDispatch(recordId, printerName)'), 'v170r：弹窗恢复直发必须绝迹');
  assert.ok(sweepSeg.includes('_gateSet(pid, `recover-${recordId}`)'), '恢复挂 recover- 闸（验收把守）');
  assert.ok(sweepSeg.includes('this._acceptanceOnDispatch(pid, recordId)'), '恢复直触视觉验收');
  // v172f（曼波裁决 2026-12-09「不应该通知的是提交人吗不该通知我的」）：弹窗点名 DM 改发
  // 申请人——机器在提交人责任链上，reviewer 不被无关单打扰；RST 分支不再出现 reviewer DM
  // v210 注：切片不能用下一个 `}`（v210 的 DM 模板串里有 `${...}` 插值会提前命中），
  // 改取标记后 2000 字符窗口。
  const rstAt = disp.indexOf('task._rstDialogBlock = true');
  const rstSeg = disp.slice(rstAt, rstAt + 2000);
  assert.ok(rstSeg.includes('notifyApplicantDm(task.recordId'), 'v172f：弹窗点名必须 DM 申请人');
  assert.ok(!rstSeg.includes('notifyReviewersDm('), 'v172f：弹窗点名不得再 DM reviewer');
  // v210：DM 必须按机型分流——A5P 系教点「确认」，非 5M 系（C5P）说完成态自愈、不说点屏幕
  assert.ok(rstSeg.includes('ffDialogBlockPrinter(printer)'), 'v210：DM 分流判机型在位');
  assert.ok(rstSeg.includes('机器自己会空闲下来'), 'v210：C5P 分支=完成态自愈措辞');
});

check('v170s 静态锚：rstDialog 判定必须前置到 givenUp.set 之前（008 实案 TDZ 炸弹——v170q 把 const rstDialog 放 DM 后，先用后声明 ReferenceError 炸掉标记+点名+plaza，任务进放弃池永远无标记轮询不认）', () => {
  const fs = require('fs');
  const path = require('path');
  const disp = fs.readFileSync(path.join(__dirname, '../src/services/dispatcher.js'), 'utf8');
  const givenUpAt = disp.indexOf('this.givenUp.set(task.recordId, task);\n        // v160 F4');
  assert.ok(givenUpAt > 0, '终局分支 givenUp.set 锚定位');
  const declAt = disp.indexOf('const rstDialog = ffDialogBlockError(printer, err);');
  assert.ok(declAt > 0 && declAt < givenUpAt, 'rstDialog 声明必须在 givenUp.set 之前（TDZ 防线）');
  // 全文件只允许一处终局分支声明（重试分支 :1338 的是 if 判定非 const）
  const declCount = (disp.match(/const rstDialog = /g) || []).length;
  assert.ok(declCount === 1, `rstDialog const 声明必须唯一（当前 ${declCount} 处）`);
});

check('v187 静态锚：闪铸自切片提取链（effBrand 按目标机 + bufferIs3mf 判定）——本批最核心改动面防重构回退', () => {
  const fs = require('fs');
  const path = require('path');
  const disp = fs.readFileSync(path.join(__dirname, '../src/services/dispatcher.js'), 'utf8');
  // effBrand：autoSliced 时按**目标机品牌**（不再硬写 'bambu'）——硬写会让闪铸自切片产物整包 3mf 上传
  assert.ok(disp.includes('const effBrand = autoSliced'), 'effBrand 必须对 autoSliced 分支按目标机品牌判定');
  assert.ok(disp.includes("printer.brand || 'bambu'"), 'autoSliced 分支必须取 printer.brand');
  assert.ok(!/const effBrand = autoSliced \? 'bambu'/.test(disp), '旧硬写 \'bambu\' 已退役（闪铸产物会整包 3mf 误传）');
  // bufferIs3mf：提取条件看 buffer 形态（autoSliced 产物 或 .3mf 直通），不按源文件名
  assert.ok(disp.includes('const bufferIs3mf = autoSliced ||'), '提取条件必须含 bufferIs3mf（模型直投源名 .stl/.step 恒不匹配 .3mf）');
  // 提取动作在位（v240b：按真实板路径提取，硬编码 plate_1 getEntry 已退役——单板 plate_2 形态 v170o 口径）
  assert.ok(disp.includes('getEntry(platePath)'), '闪铸提取动作在位（platePath=plateGcodePath 回落 plate_1）');
  assert.ok(disp.includes("effBrand === 'flashforge' && bufferIs3mf"), '提取闸必须用 effBrand+bufferIs3mf 组合');
});

check('v187 静态锚：工程 3mf 品牌闸豁免口径四处统一（谓词不等价会造「提交进得来、永远批不下」死单）', () => {
  const fs = require('fs');
  const path = require('path');
  const pure = fs.readFileSync(path.join(__dirname, '../src/services/dispatch/pure.js'), 'utf8');
  assert.ok(pure.includes('function isEngineeringTask(task)'), 'pure 必须提供工程 3mf 单一判定（isEngineeringTask）');
  const resv = fs.readFileSync(path.join(__dirname, '../src/services/reservation.js'), 'utf8');
  const mch = fs.readFileSync(path.join(__dirname, '../src/services/dispatch/matching.js'), 'utf8');
  const acc = fs.readFileSync(path.join(__dirname, '../src/services/dispatch/acceptance.js'), 'utf8');
  assert.ok(resv.includes('isEngineeringTask(reservation)'), '审批指定段品牌闸须豁免工程件');
  assert.ok(mch.includes('isEngineeringTask(task)'), '选机候选品牌过滤须豁免工程件');
  assert.ok(acc.includes('isEngineeringTask(task)'), '人工直发品牌闸须豁免工程件');
});

check('v191 静态锚：料型哨兵值双守（固件 "None" 假料型 → 带材料单被确定性拒收）', () => {
  const fs = require('fs');
  const path = require('path');
  const pure = fs.readFileSync(path.join(__dirname, '../src/services/dispatch/pure.js'), 'utf8');
  const disp = fs.readFileSync(path.join(__dirname, '../src/services/dispatcher.js'), 'utf8');
  const ff = fs.readFileSync(path.join(__dirname, '../src/printer/flashforge.js'), 'utf8');
  // 消费侧第二道防线
  assert.ok(pure.includes('MATERIAL_TYPE_SENTINELS'), 'pure 必须保有料型哨兵集合（单一真源）');
  assert.ok(pure.includes('function materialTypeSentinel('), 'pure 必须提供哨兵判定函数');
  assert.ok(disp.includes('MATERIAL_TYPE_SENTINELS'), 'dispatcher 必须引用 pure 的哨兵集合（不得自写第二份）');
  assert.ok(disp.includes('!MATERIAL_TYPE_SENTINELS.has(dt)'), '申报料型入池前必须过滤哨兵');
  // 源侧归一
  assert.ok(ff.includes('normalizeDeclaredType'), 'flashforge 源侧必须有归一函数');
  // 行为验证：哨兵不参与匹配（真料型仍可匹配）
  const { materialMatch, materialTypeSentinel } = require('../src/services/dispatch/pure');
  assert.strictEqual(materialTypeSentinel('None'), true, '"None" 必须判为哨兵（未申报）');
  assert.strictEqual(materialTypeSentinel('none'), true, '哨兵判定必须大小写不敏感');
  assert.strictEqual(materialTypeSentinel('PLA'), false, '真料型不得被当哨兵');
  assert.strictEqual(materialTypeSentinel(''), true, '空串=未申报');
  assert.strictEqual(materialMatch('PLA', 'None'), false, '哨兵不得匹配任何材料（这正是拒收根因）');
  assert.strictEqual(materialMatch('PLA', 'PLA'), 'exact', '真料型匹配不受影响');
  assert.strictEqual(materialMatch('PLA', 'PLA-HF'), 'family', '家族软匹配不受影响');
  assert.strictEqual(materialMatch('PLA', 'PLA-CF'), false, 'CF 互斥闸不受影响（基材↔-CF 仍拒绝）');
});

check('v191 静态锚：上传通道 RST ≠ 机器半死（熔断收窄到轮询亦不通）', () => {
  const fs = require('fs');
  const path = require('path');
  const disp = fs.readFileSync(path.join(__dirname, '../src/services/dispatcher.js'), 'utf8');
  const ff = fs.readFileSync(path.join(__dirname, '../src/printer/flashforge.js'), 'utf8');
  // 半死熔断必须双条件
  assert.ok(/printer\.halfDead === true/.test(disp) || /this\._flashforgeHalfDead\(printer\.id\)/.test(disp),
    '半死熔断必须读半死标（轮询侧证据）');
  // v192 自查抓到的回归：printer 对象来自 getAvailablePrinters()（printerStates 原始对象），
  // halfDead 曾在 getApiStates() 派生层才附加 → 直接读 printer.halfDead 恒 undefined
  // → 双条件恒 false → 真半死机永不熔断（v129 防线被修没）。必须实时查 client。
  assert.ok(/this\._flashforgeHalfDead\(printer\.id\)/.test(disp),
    '熔断判定必须实时查 client（不得读 printer 对象快照字段——分发链拿不到 halfDead）');
  assert.ok(disp.includes('_flashforgeHalfDead(printerId)'), '必须有 _flashforgeHalfDead 辅助方法');
  assert.ok(/getClient\(printerId\)/.test(disp), '半死标真源是 client.serviceHalfDead（经 manager.getClient 取）');
  // 上传通道不得置半死标
  const rawFetch = ff.slice(ff.indexOf('async rawFetch('), ff.indexOf('async postJson('));
  assert.ok(!rawFetch.includes('serviceHalfDead = true'), '上传/开打通道不得置半死标（v191 P0）');
  // 半死标只由轮询 catch（按方法体切片断言，不跨方法用宽正则——
  // v194 教训：代码加长后宽正则的距离上限会失效，断言红的是测试不是代码）
  const pollBody = ff.slice(ff.indexOf('async pollOnceInner()'), ff.indexOf('async pollOnceInner()') + 6000);
  assert.ok(pollBody.includes('this.serviceHalfDead = true'), '半死标只由轮询失败路径（pollOnceInner）置位');
  // 群播口径：不得凭上传 RST 喊「建议断电重启」
  const block = disp.slice(disp.indexOf('const ffHalfDead ='), disp.indexOf('const ffHalfDead =') + 900);
  assert.ok(block.includes('建议断电重启'), '双条件成立时的断电建议文案保留');
  assert.ok(block.includes('判为本次上传失败可重试（非机器半死）'), '仅上传 RST 时须如实归因为可重试');
});

check('v192 静态锚：录像呼吸间隔按通道分档（v188 只覆盖 RTSP 的通道盲区）', () => {
  const fs = require('fs');
  const path = require('path');
  const src = fs.readFileSync(path.join(__dirname, '../src/services/visualRecorder.js'), 'utf8');
  assert.ok(src.includes('MJPEG_TIMELAPSE_GAP_MS'), 'MJPEG 通道必须有独立呼吸间隔常量');
  assert.ok(/camera === 'mjpeg' \? MJPEG_TIMELAPSE_GAP_MS/.test(src), 'MJPEG 通道必须走自己的间隔');
  assert.ok(!/tier === 'timelapse' && printer\.camera === 'rtsp'/.test(src),
    '呼吸间隔不得只对 rtsp 生效（闪铸/A1mini/P1S 全程无间隔 = 通道盲区）');
  // 挂死态（段超时）单列计数：拉流挂死是「持续加害」，不得按普通失败 15s 重轰
  assert.ok(src.includes('watchdogFired'), '段超时须有独立标记');
  assert.ok(src.includes('watchdogFailCount'), '挂死态须单列计数（不占普通失败名额）');
  assert.ok(src.includes('WATCHDOG_BACKOFF_MS'), '挂死态须有长退避常量');
});

check('v170f 静态锚：群播收敛为「报错类双路、其余私信」（曼波令「打印完成这类不要群播」）', () => {
  const fs = require('fs');
  const path = require('path');
  const settle = fs.readFileSync(path.join(__dirname, '../src/services/dispatch/settle.js'), 'utf8');
  const mch = fs.readFileSync(path.join(__dirname, '../src/services/dispatch/matching.js'), 'utf8');
  const disp = fs.readFileSync(path.join(__dirname, '../src/services/dispatcher.js'), 'utf8');
  // 完成类/排队类收群播（注释残骸保留防回魂不误触）
  assert.ok(!/^    announce\(`完成卡/.test(settle), '完成卡群播绝迹');
  assert.ok(!/^    announce\(`排队卡/.test(disp), '排队卡群播绝迹');
  assert.ok(settle.includes('v170f（曼波令「打印完成这类不要群播'), '完成卡收群播注释在位');
  assert.ok(disp.includes('v170f（曼波令「打印完成这类不要群播'), '排队卡收群播注释在位');
  // 缺料提醒改 DM 管理员（notifyReviewersDm 注入 matching）
  assert.ok(mch.includes('notifyReviewersDm(`⚠️ 缺料提醒'), '缺料提醒必须 DM reviewer/admin');
  assert.ok(disp.includes('notifyReviewersDm, // v170f'), '挂载点注入 matching 域');
  // 报错类保持群播（失败卡/放弃卡/滞留升级/失联/停机失败）
  assert.ok(/^      announce\(\n        `失败卡/.test(settle) || settle.includes('`失败卡 ${task.recordId}`'), '失败卡（报错类）保持群播');
  assert.ok(disp.includes('`分发放弃卡 ${task.recordId}`'), '分发放弃卡（报错类）保持群播');
  assert.ok(settle.includes('`滞留升级 ${task.recordId}`'), '滞留升级（报错类）保持群播');
  assert.ok(mch.includes('`机器失联提醒 ${task.recordId}`'), '机器失联（报错类）保持群播');
  // v170q（曼波 014 实案裁决：等取件形态不是故障）——放弃卡群播必须包在 rstDialog else 里
  assert.ok(disp.includes('if (rstDialog) {\n          // v170q：等取件形态不进群'), '等取件形态必须跳过群播失败卡（plaza 留痕替代）');
  assert.ok(disp.includes("⏸ 你的打印单"), '等取件形态申请人 DM 定制文案（自动恢复，勿教取消重提）');
});

check('v170m 静态锚：验收状态门/无基准跳过必须清去重键（007 实案死锁——lastAcceptFor 写入先于状态门，打印态跳过后机空闲永不重验，取件闸+无确认+TTL 退役=永久卡）', () => {
  const fs = require('fs');
  const path = require('path');
  const acc = fs.readFileSync(path.join(__dirname, '../src/services/dispatch/acceptance.js'), 'utf8');
  const at = acc.indexOf('proto._acceptanceOnDispatch');
  assert.ok(at > 0, '_acceptanceOnDispatch 必须存在');
  const seg = acc.slice(at, acc.indexOf('proto._snapWithLight'));
  // 状态门与无基准两条跳过路径都要清键+清 running（机空了/基准有了下一轮可重验）
  const gateAt = seg.indexOf("workStates.includes(String(fleetState.status || ''))");
  assert.ok(gateAt > 0, '状态门锚');
  const gateSeg = seg.slice(gateAt, gateAt + 500);
  assert.ok(gateSeg.includes('st.lastAcceptFor = null'), '状态门跳过必须清 lastAcceptFor（007 死锁修复）');
  assert.ok(gateSeg.includes('st.running = false'), '状态门跳过必须清 running');
  const noBaseAt = seg.indexOf('无空板基准——R 系闸验收跳过');
  assert.ok(noBaseAt > 0, '无基准跳过锚');
  const noBaseSeg = seg.slice(noBaseAt, noBaseAt + 300);
  assert.ok(noBaseSeg.includes('st.lastAcceptFor = null'), '无基准跳过同样清键（基准采集后可自动续）');
});

console.log(failures === 0 ? '\n全部通过' : `\n${failures} 项失败`);
process.exit(failures === 0 ? 0 : 1);
