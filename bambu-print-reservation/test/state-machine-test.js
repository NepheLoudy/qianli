'use strict';
/**
 * v186 状态机提示测试：public/state-machine.js 结局矩阵断言 + 料位覆盖 materialCover +
 * 自动审批遵从申请人指定机（approveReservation 透传链）。矩阵的判定口径逐条镜像后端：
 * matching.js 指定机分支 / canDispatchResidueFailed / capabilities.STATE_SETS /
 * reservation.js 选机候选集。后端口径改了这里必须跟着改（state-machine.js 头注释同款纪律）。
 */
const assert = require('assert');
const path = require('path');

// state-machine.js 是 UMD（浏览器全局 + Node require）——直接 require
const SM = require(path.join(__dirname, '..', 'public', 'state-machine.js'));

let passed = 0;
let failed = 0;
function t(name, fn) {
  try { fn(); passed++; }
  catch (e) { failed++; console.error(`  ✗ ${name}: ${e.message}`); }
}

// ---------- 测试用机队/队列夹具（对齐 /api/printers + /api/dispatch/queue 载荷形状） ----------
function mkPrinter(over) {
  return Object.assign({
    id: 2, name: 'X1C', model: 'X1C', brand: 'bambu', autoDispatch: true,
    status: '空闲', gcodeState: 'IDLE', stateStale: false, halfDead: false,
    progress: 0, nozzleTemp: 25, nozzleTargetTemp: 0, failReason: 0,
    activeTask: null, receiptHold: null, ams: [], nozzles: [{ id: 0 }, { id: 1 }],
  }, over || {});
}
function mkCtx(over) {
  return SM.makeContext(Object.assign({
    queue: [], printing: [], storageHold: [], externalBusy: [],
  }, over || {}));
}

// ---------- classifyPrinter / dispatchOutcome ----------
t('空闲无队 → ok/now 立即开打', () => {
  const o = SM.dispatchOutcome({ printer: mkPrinter(), ctx: mkCtx() });
  assert.strictEqual(o.level, 'ok');
  assert.strictEqual(o.verdict, 'now');
});

t('正在打印 → queue 级，标题带「排队」，lines 有当前件与自动接棒说明', () => {
  const p = mkPrinter({ status: '打印中', gcodeState: 'RUNNING', progress: 42, activeTask: { applicationNo: 'R1' } });
  const ctx = mkCtx({ printing: [{ printer: 'X1C', applicationNo: 'R1', progress: 42, remainingMinutes: 30 }] });
  const o = SM.dispatchOutcome({ printer: p, ctx });
  assert.strictEqual(o.level, 'queue');
  assert.strictEqual(o.verdict, 'queue');
  assert.ok(o.title.includes('排队'));
  assert.ok(o.lines.some((l) => l.includes('R1')));
  assert.ok(o.lines.some((l) => l.includes('无需重新提交')));
});

t('打印中+前面排队 2 单 → 第 3 位 + 等待时长估计', () => {
  const p = mkPrinter({ status: '打印中', gcodeState: 'RUNNING', activeTask: { applicationNo: 'R1' } });
  const ctx = mkCtx({
    printing: [{ printer: 'X1C', applicationNo: 'R1', progress: 10, remainingMinutes: 40 }],
    queue: [
      { assignedPrinter: 'X1C', recordId: 'A', estMinutes: 60 },
      { assignedPrinter: 'X1C', recordId: 'B', estMinutes: 30 },
    ],
  });
  const o = SM.dispatchOutcome({ printer: p, ctx });
  assert.strictEqual(o.ahead, 2);
  assert.ok(o.lines.some((l) => l.includes('本单第 3 位')), '位次应在明细行');
  assert.strictEqual(o.waitMinutes, 130);
});

t('selfRecordId 排除自己在队列里的位次', () => {
  const ctx = mkCtx({ queue: [{ assignedPrinter: 'X1C', recordId: 'ME', estMinutes: 30 }, { assignedPrinter: 'X1C', recordId: 'OTHER', estMinutes: 30 }] });
  const o = SM.dispatchOutcome({ printer: mkPrinter(), ctx, selfRecordId: 'ME' });
  assert.strictEqual(o.ahead, 1);
});

t('FAILED 静止残留（progress 0）→ 可顶掉，ok/now', () => {
  const p = mkPrinter({ status: '故障', gcodeState: 'FAILED', progress: 0 });
  const o = SM.dispatchOutcome({ printer: p, ctx: mkCtx() });
  assert.strictEqual(o.level, 'ok');
  assert.ok(o.title.includes('开打'));
  assert.ok(o.lines.some((l) => l.includes('顶掉')));
});

t('FAILED 粘滞（progress 100 但喷嘴已冷却无目标）→ 静止残留（镜像 canDispatchResidueFailed v170e）', () => {
  const p = mkPrinter({ status: '故障', gcodeState: 'FAILED', progress: 100, nozzleTemp: 30, nozzleTargetTemp: 0 });
  const o = SM.dispatchOutcome({ printer: p, ctx: mkCtx() });
  assert.strictEqual(o.level, 'ok');
});

t('FAILED 有在打痕迹（progress 30 喷嘴 210℃）→ 故障挂态排队等恢复', () => {
  const p = mkPrinter({ status: '故障', gcodeState: 'FAILED', progress: 30, nozzleTemp: 210, nozzleTargetTemp: 220 });
  const o = SM.dispatchOutcome({ printer: p, ctx: mkCtx() });
  assert.strictEqual(o.level, 'queue');
  assert.strictEqual(o.verdict, 'wait');
  assert.ok(o.lines.some((l) => l.includes('屏幕清错') || l.includes('重启')));
});

t('取件闸（正常单号）→ queue/wait 板面清空后自动开打', () => {
  const p = mkPrinter({ status: '已完成', gcodeState: 'FINISH', receiptHold: { recordId: 'R20261218-005' } });
  const o = SM.dispatchOutcome({ printer: p, ctx: mkCtx() });
  assert.strictEqual(o.level, 'queue');
  assert.strictEqual(o.verdict, 'wait');
  assert.ok(o.title.includes('等取件') || o.lines.some((l) => l.includes('板面清空')));
});

t('人工闸（manual- 前缀）→ warn 级「等到清闸」（不经视觉自动放行）', () => {
  const p = mkPrinter({ receiptHold: { recordId: 'manual-abc123' } });
  const o = SM.dispatchOutcome({ printer: p, ctx: mkCtx() });
  assert.strictEqual(o.level, 'warn');
  assert.ok(o.title.includes('人工置闸'));
});

t('external- 闸 → queue/wait', () => {
  const p = mkPrinter({ receiptHold: { recordId: 'external-x1' } });
  const o = SM.dispatchOutcome({ printer: p, ctx: mkCtx() });
  assert.strictEqual(o.level, 'queue');
  assert.strictEqual(o.verdict, 'wait');
});

t('存储熔断 → warn/stall', () => {
  const p = mkPrinter();
  const o = SM.dispatchOutcome({ printer: p, ctx: mkCtx({ storageHold: [{ printerId: 2 }] }) });
  assert.strictEqual(o.level, 'warn');
  assert.strictEqual(o.verdict, 'stall');
});

t('失联（stateStale）→ warn/stall 且优先于其它状态', () => {
  const p = mkPrinter({ status: '打印中', gcodeState: 'RUNNING', stateStale: true });
  const o = SM.dispatchOutcome({ printer: p, ctx: mkCtx() });
  assert.strictEqual(o.level, 'warn');
  assert.strictEqual(o.code, 'offline');
});

t('机端直打对账占用 → queue（镜像 v131 busySame externalBusy 分支）', () => {
  const p = mkPrinter();
  const o = SM.dispatchOutcome({ printer: p, ctx: mkCtx({ externalBusy: [{ printerId: 2 }] }) });
  assert.strictEqual(o.level, 'queue');
  assert.strictEqual(o.code, 'externalBusy');
});

t('机名不存在 → block/reject', () => {
  const o = SM.dispatchOutcome({ printer: null, ctx: mkCtx() });
  assert.strictEqual(o.level, 'block');
  assert.strictEqual(o.verdict, 'reject');
});

t('暂停态 → queue（镜像 v159h busySame 暂停参与排队）', () => {
  const p = mkPrinter({ status: '暂停', gcodeState: 'PAUSE', activeTask: { applicationNo: 'R1' } });
  const o = SM.dispatchOutcome({ printer: p, ctx: mkCtx() });
  assert.strictEqual(o.level, 'queue');
  assert.strictEqual(o.code, 'paused');
});

// ---------- autoOutcome（自动指认） ----------
t('切片件唯一兼容机空闲 → ok/now 自动指认到该机', () => {
  const o = SM.autoOutcome({ candidates: ['X1C'], printers: [mkPrinter()], mode: 'sliced', ctx: mkCtx() });
  assert.strictEqual(o.level, 'ok');
  assert.ok(o.title.includes('X1C'));
});

t('切片件唯一兼容机忙 → queue 会排队', () => {
  const p = mkPrinter({ status: '打印中', gcodeState: 'RUNNING', activeTask: { applicationNo: 'R1' } });
  const o = SM.autoOutcome({ candidates: ['X1C'], printers: [p], mode: 'sliced', ctx: mkCtx() });
  assert.strictEqual(o.level, 'queue');
});

t('切片件兼容机全不可选（失联+熔断）→ warn 转人工审批', () => {
  const printers = [mkPrinter({ stateStale: true }), mkPrinter({ id: 5, name: 'P1S' })];
  const ctx = mkCtx({ storageHold: [{ printerId: 5 }] });
  const o = SM.autoOutcome({ candidates: ['X1C', 'P1S'], printers, mode: 'sliced', ctx });
  assert.strictEqual(o.level, 'warn');
  assert.ok(o.title.includes('人工'));
});

t('模型直投无空闲机 → queue 提交后进队列', () => {
  const p = mkPrinter({ status: '打印中', gcodeState: 'RUNNING' });
  const o = SM.autoOutcome({ candidates: [], printers: [p], mode: 'model', ctx: mkCtx() });
  assert.strictEqual(o.level, 'queue');
  assert.ok(o.title.includes('队列'));
});

// ---------- reservationOutcome（取消/取件/置顶） ----------
t('打印中取消 → warn 停止打印+作废+闸+接棒提示', () => {
  const r = { id: 'R1', status: '打印中', assignedPrinter: 'X1C' };
  const ctx = mkCtx({
    printing: [{ printer: 'X1C', applicationNo: 'R1', progress: 66, remainingMinutes: 20 }],
    queue: [{ assignedPrinter: 'X1C', applicationNo: 'R2' }],
  });
  const o = SM.reservationOutcome({ action: 'cancel', reservation: r, printers: [mkPrinter()], ctx });
  assert.strictEqual(o.level, 'warn');
  assert.strictEqual(o.verdict, 'done');
  assert.ok(o.title.includes('停止'));
  assert.ok(o.lines.some((l) => l.includes('66%')));
  assert.ok(o.lines.some((l) => l.includes('R2')));
});

t('排队中取消 → info 移出队列带位次', () => {
  const r = { id: 'R9', status: '排队中' };
  const ctx = mkCtx({ queue: [{ recordId: 'R9', position: 3 }] });
  const o = SM.reservationOutcome({ action: 'cancel', reservation: r, printers: [], ctx });
  assert.strictEqual(o.level, 'info');
  assert.ok(o.title.includes('移出'));
  assert.ok(o.lines.some((l) => l.includes('第 3 位')));
});

t('终态取消 → block 拒绝', () => {
  const o = SM.reservationOutcome({ action: 'cancel', reservation: { id: 'R1', status: '已完成' }, printers: [], ctx: mkCtx() });
  assert.strictEqual(o.level, 'block');
});

t('确认取件：有排队单 → 放行下一单文案', () => {
  const r = { id: 'R1', status: '已完成', assignedPrinter: 'X1C' };
  const ctx = mkCtx({ queue: [{ assignedPrinter: 'X1C', applicationNo: 'R2' }] });
  const o = SM.reservationOutcome({ action: 'receipt', reservation: r, printers: [mkPrinter()], ctx });
  assert.strictEqual(o.level, 'info');
  assert.ok(o.title.includes('R2'));
});

// ---------- controlOutcome（观察台机控） ----------
t('打印中动机械 → block/reject（镜像 requireIdleForMachine 409）', () => {
  const p = mkPrinter({ status: '打印中', gcodeState: 'RUNNING', activeTask: { applicationNo: 'R1' } });
  const o = SM.controlOutcome({ action: 'move', printer: p, ctx: mkCtx() });
  assert.strictEqual(o.level, 'block');
  assert.strictEqual(o.verdict, 'reject');
  assert.ok(o.lines.some((l) => l.includes('409')));
});

t('空闲动机械 → ok/无额外行', () => {
  const o = SM.controlOutcome({ action: 'home', printer: mkPrinter(), ctx: mkCtx() });
  assert.strictEqual(o.level, 'ok');
});

t('空闲校准+板上有成品 → info 提示先取件', () => {
  const p = mkPrinter({ status: '已完成', gcodeState: 'FINISH' });
  const o = SM.controlOutcome({ action: 'calibrate', printer: p, ctx: mkCtx() });
  assert.strictEqual(o.level, 'info');
  assert.ok(o.lines.some((l) => l.includes('取件')));
});

t('打印中开打 SD 卡 → block（print-sdcard 仅空闲）', () => {
  const p = mkPrinter({ status: '打印中', gcodeState: 'RUNNING' });
  const o = SM.controlOutcome({ action: 'printSdcard', printer: p, ctx: mkCtx() });
  assert.strictEqual(o.level, 'block');
});

t('FAILED 且有在册任务时清残留 → warn 幽灵单提示（H2D 先停后清教训）', () => {
  const p = mkPrinter({ status: '故障', gcodeState: 'FAILED', activeTask: { applicationNo: 'R1' } });
  const o = SM.controlOutcome({ action: 'clearError', printer: p, ctx: mkCtx() });
  assert.strictEqual(o.level, 'warn');
  assert.ok(o.lines.some((l) => l.includes('先「停止」') || l.includes('幽灵')));
});

t('闪铸清残留 → info 清屏文案（无状态验证）', () => {
  const p = mkPrinter({ brand: 'flashforge', status: '空闲', gcodeState: 'IDLE' });
  const o = SM.controlOutcome({ action: 'clearError', printer: p, ctx: mkCtx() });
  assert.strictEqual(o.level, 'info');
  assert.ok(o.lines.some((l) => l.includes('清屏') || o.title.includes('清屏')));
});

t('闪铸速度非打印态 → info/noop 受理但忽略（printOnly 实测）', () => {
  const o = SM.controlOutcome({ action: 'ffSpeed', printer: mkPrinter({ brand: 'flashforge' }), ctx: mkCtx() });
  assert.strictEqual(o.level, 'info');
  assert.strictEqual(o.verdict, 'noop');
});

t('失联下发指令 → warn 发不到机器', () => {
  const o = SM.controlOutcome({ action: 'pause', printer: mkPrinter({ stateStale: true }), ctx: mkCtx() });
  assert.strictEqual(o.level, 'warn');
});

t('停止：正在打 → warn 带取消后果链', () => {
  const p = mkPrinter({ status: '打印中', gcodeState: 'RUNNING', activeTask: { applicationNo: 'R1' } });
  const ctx = mkCtx({ printing: [{ printer: 'X1C', applicationNo: 'R1', progress: 50 }], queue: [{ assignedPrinter: 'X1C', applicationNo: 'R2' }] });
  const o = SM.controlOutcome({ action: 'stop', printer: p, ctx });
  assert.strictEqual(o.level, 'warn');
  assert.ok(o.lines.some((l) => l.includes('R2')));
});

// ---------- materialCover（pure.js 新增，料位覆盖预检） ----------
t('materialCover：料够 → ok', () => {
  const { materialCover } = require(path.join(__dirname, '..', 'src', 'services', 'dispatch', 'pure.js'));
  const p = { name: 'X1C', stateStale: false, nozzles: [{}, {}], ams: [{ slot: 'AMS 1', type: 'PETG-CF' }] };
  const o = materialCover(p, ['PETG-CF']);
  assert.strictEqual(o.trusted, true);
  assert.strictEqual(o.ok, true);
});

t('materialCover：CF 与基材互斥 → missing（镜像 v161 闸）', () => {
  const { materialCover } = require(path.join(__dirname, '..', 'src', 'services', 'dispatch', 'pure.js'));
  const p = { name: 'X1C', stateStale: false, nozzles: [{}, {}], ams: [{ slot: 'AMS 1', type: 'PETG' }] };
  const o = materialCover(p, 'PETG-CF');
  assert.strictEqual(o.ok, false);
  assert.deepStrictEqual(o.missing, ['PETG-CF']);
});

t('materialCover：失联 → trusted=false 不误杀', () => {
  const { materialCover } = require(path.join(__dirname, '..', 'src', 'services', 'dispatch', 'pure.js'));
  const p = { name: 'X1C', stateStale: true, nozzles: [{}, {}], ams: [{ slot: 'AMS 1', type: 'PLA' }] };
  const o = materialCover(p, ['PLA']);
  assert.strictEqual(o.trusted, false);
  assert.strictEqual(o.ok, null);
});

t('materialCover：单喷嘴外挂态（外挂料在挤出机）→ 只看外挂池（镜像 v182 互斥，v222c 按装载态）', () => {
  const { materialCover } = require(path.join(__dirname, '..', 'src', 'services', 'dispatch', 'pure.js'));
  const p = { name: 'X1C', stateStale: false, nozzles: [{}], ams: [{ slot: 'AMS 1', type: 'PLA' }, { slot: '外挂·右', type: 'PETG-CF', external: true, extLoaded: true }] };
  const o = materialCover(p, ['PETG-CF']);
  assert.strictEqual(o.ok, true);
  const o2 = materialCover(p, ['PLA']);
  assert.strictEqual(o2.ok, false);
});

t('materialCover：单喷嘴 AMS 态（外挂登记在场但两路都不在挤出机）→ 只看 AMS 池，绝不混池（v222c）', () => {
  const { materialCover } = require(path.join(__dirname, '..', 'src', 'services', 'dispatch', 'pure.js'));
  const p = { name: 'X1C', stateStale: false, nozzles: [{}], ams: [{ slot: 'AMS 1', type: 'PLA' }, { slot: '外挂·右', type: 'PETG-CF', external: true }] };
  assert.strictEqual(materialCover(p, ['PLA']).ok, true, 'AMS 态：AMS PLA 可选');
  assert.strictEqual(materialCover(p, ['PETG-CF']).ok, false, 'AMS 态：外挂登记条目不进池（不再白跑没接的外挂）');
});

t('materialCover：types 空 → 可信放行（无用料信息不拦）', () => {
  const { materialCover } = require(path.join(__dirname, '..', 'src', 'services', 'dispatch', 'pure.js'));
  const o = materialCover({ name: 'X1C', stateStale: false, nozzles: [{}, {}], ams: [] }, '');
  assert.strictEqual(o.trusted, true);
  assert.strictEqual(o.ok, true);
});

// ---------- 自动审批遵从申请人指定机（v186 裁决接线） ----------
t('提交链 autoApprove 载荷透传 assignedPrinter（v186 遵从申请人指定机）', () => {
  const src = require('fs').readFileSync(path.join(__dirname, '..', 'src', 'routes', 'reservations.js'), 'utf8');
  assert.ok(src.includes("assignedPrinter: String(reservation.assignedPrinter || '').trim() || undefined"),
    '提交链 setImmediate 必须把单据 assignedPrinter 透传给 approveReservation');
});

t('复刻链同款透传', () => {
  const src = require('fs').readFileSync(path.join(__dirname, '..', 'src', 'routes', 'reservations.js'), 'utf8');
  assert.match(src, /'自动分发（审批复核制）·复刻',\s*\{[^}]*assignedPrinter:\s*String\(reservation\.assignedPrinter/s);
});

t('approveReservation 遵从分支：auto+指定机 → autoBasis 审计且跳过选机（源码锚）', () => {
  const src = require('fs').readFileSync(path.join(__dirname, '..', 'src', 'services', 'reservation.js'), 'utf8');
  assert.ok(src.includes("dispatch.auto === true && dispatch.assignedPrinter"));
  assert.ok(src.includes("'遵从申请人指定机'"));
  // 关键行为锚：自动选机分支的进入条件仍是「无指定机」（!dispatch.assignedPrinter）——遵从优先
  assert.match(src, /if \(!dispatch\.assignedPrinter && !isUnslicedFile\(reservation\) && dispatch\.auto === true\)/);
});

// ---------- v186 异源核查 P0 修正断言 ----------
t('P0-4 指定机喷嘴口径不符 → block（镜像审批指定段 nozzlesCover 硬校验）', () => {
  const p = mkPrinter({ nozzleDiameters: [0.4] });
  const o = SM.dispatchOutcome({ printer: p, ctx: mkCtx(), fileNozzles: [0.2] });
  assert.strictEqual(o.level, 'block');
  assert.strictEqual(o.code, 'nozzleMismatch');
  assert.ok(o.title.includes('喷嘴'));
});

t('指定机喷嘴覆盖文件口径 → 不拦（0.4 机 + [0.4] 文件）', () => {
  const p = mkPrinter({ nozzleDiameters: [0.4] });
  const o = SM.dispatchOutcome({ printer: p, ctx: mkCtx(), fileNozzles: [0.4] });
  assert.strictEqual(o.level, 'ok');
});

t('机端实装未知 → 喷嘴不拦（分发时刻实况为准，同后端口径）', () => {
  const o = SM.dispatchOutcome({ printer: mkPrinter({ nozzleDiameters: undefined }), ctx: mkCtx(), fileNozzles: [0.2] });
  assert.strictEqual(o.level, 'ok');
});

t('P0-2 料位不够（cover.ok=false）→ block 必拒收预告', () => {
  const o = SM.dispatchOutcome({
    printer: mkPrinter(), ctx: mkCtx(),
    cover: { trusted: true, ok: false, missing: ['PETG-CF'], usableTypes: ['PLA'] },
  });
  assert.strictEqual(o.level, 'block');
  assert.strictEqual(o.code, 'noMaterial');
  assert.ok(o.lines.some((l) => l.includes('PLA')));
});

t('cover 不可信 → 不拦但加提示行', () => {
  const o = SM.dispatchOutcome({
    printer: mkPrinter(), ctx: mkCtx(),
    cover: { trusted: false, ok: null, missing: [], usableTypes: [] },
  });
  assert.strictEqual(o.level, 'ok');
  assert.ok(o.lines.some((l) => l.includes('暂不可信')));
});

t('P0-2 autoOutcome：唯一兼容机空闲但无对应料 → 不报 ok，转人工预告', () => {
  const p = mkPrinter();
  const o = SM.autoOutcome({
    candidates: ['X1C'], printers: [p], mode: 'sliced', ctx: mkCtx(),
    covers: { X1C: { trusted: true, ok: false, missing: ['PETG-CF'], usableTypes: ['PLA'] } },
  });
  assert.notStrictEqual(o.level, 'ok');
  assert.ok(o.title.includes('人工') || o.title.includes('无法接单'));
});

t('P0-2 autoOutcome：唯一兼容机空闲但喷嘴口径不符 → 不报 ok', () => {
  const p = mkPrinter({ nozzleDiameters: [0.4] });
  const o = SM.autoOutcome({ candidates: ['X1C'], printers: [p], mode: 'sliced', ctx: mkCtx(), fileNozzles: [0.2] });
  assert.notStrictEqual(o.level, 'ok');
  assert.ok(o.title.includes('喷嘴'));
});

t('P1-5 人工置闸的空闲机仍在 PICKABLE（后端 cand 不区分闸前缀，可被选中排队）', () => {
  assert.ok(SM.PICKABLE.includes('heldManual'));
});

t('P0-1 stop 对 FAILED 残留：不发指令（后端提前返回）+ 说明顶掉/清残留出路', () => {
  const p = mkPrinter({ status: '故障', gcodeState: 'FAILED', progress: 0 });
  const o = SM.controlOutcome({ action: 'stop', printer: p, ctx: mkCtx() });
  assert.strictEqual(o.verdict, 'noop');
  assert.ok(o.title.includes('不会下发'));
  assert.ok(o.lines.some((l) => l.includes('顶掉')));
});

// ---------- v186 后端接线锚（异源核查修正） ----------
t('busyWaiting 补暂停/准备中/externalBusy（异源核查 P1-3，与 v159h/v131b 选机口径对齐）', () => {
  const src = require('fs').readFileSync(path.join(__dirname, '..', 'src', 'services', 'dispatch', 'matching.js'), 'utf8');
  assert.ok(src.includes("namedState.status === '暂停'"), 'busyWaiting 必须认暂停态');
  assert.ok(src.includes("namedState.status === '准备中'"));
  assert.ok(src.includes('this.externalBusy.has(Number(namedState.id))'));
});

t('manual- 运维闸视觉守卫（异源核查 P1-4：发单验收两条放行分支都不许自动摘人工闸）', () => {
  const src = require('fs').readFileSync(path.join(__dirname, '..', 'src', 'services', 'dispatch', 'acceptance.js'), 'utf8');
  const guards = (src.match(/startsWith\('manual-'\)/g) || []).length;
  assert.ok(guards >= 4, `manual- 守卫至少 4 处（候补/发单验收/cautious/催办），实见 ${guards}`);
});

t('工程 3mf 指定机豁免机型/指纹/喷嘴三道锁（异源核查 P1-6，v98 语义收口）', () => {
  const src = require('fs').readFileSync(path.join(__dirname, '..', 'src', 'services', 'reservation.js'), 'utf8');
  assert.ok(src.includes("isEngineering3mf"));
  assert.ok(src.includes('if (!isUnslicedFile(reservation) && !isEngineering3mf) {'), '指定段机型校验须豁免工程件');
});

t('cand/busySame 拼接去重（异源核查 P2-15，R20261219-002「同型号 2 台」实案）', () => {
  const src = require('fs').readFileSync(path.join(__dirname, '..', 'src', 'services', 'reservation.js'), 'utf8');
  assert.ok(src.includes('[...cand, ...busySame.filter((p) => !cand.some((c) => c.id === p.id))]'),
    '选机候选拼接必须按 id 去重（静止残留 FAILED 机同进两列表）');
});

t('P2-11 品牌门：闪铸机动机械/清残留 → block（capabilities SUPPORT 仅 bambu）', () => {
  const o = SM.controlOutcome({ action: 'home', printer: mkPrinter({ brand: 'flashforge' }), ctx: mkCtx() });
  assert.strictEqual(o.level, 'block');
  assert.ok(o.title.includes('闪铸'));
  const o2 = SM.controlOutcome({ action: 'ffSpeed', printer: mkPrinter({ brand: 'bambu', status: '打印中', gcodeState: 'RUNNING' }), ctx: mkCtx() });
  assert.strictEqual(o2.level, 'block');
});

t('P2-12 闪铸指定机不吃料位拒收语义（dispatcher 跳过 AMS 映射）→ cover 不升 block', () => {
  const o = SM.dispatchOutcome({
    printer: mkPrinter({ brand: 'flashforge', name: '闪铸C5P' }), ctx: mkCtx(),
    cover: { trusted: true, ok: false, missing: ['PETG-CF'], usableTypes: ['PLA'] },
  });
  assert.notStrictEqual(o.level, 'block');
});

t('P2-4 特种槽不在指定机 → block 审批转人工预告', () => {
  const p = mkPrinter({ ams: [{ slot: 'AMS 1', type: 'PLA' }] });
  const o = SM.dispatchOutcome({ printer: p, ctx: mkCtx(), prefSlot: 'AMS 3' });
  assert.strictEqual(o.level, 'block');
  assert.strictEqual(o.code, 'slotMismatch');
  const ok = SM.dispatchOutcome({ printer: p, ctx: mkCtx(), prefSlot: 'AMS 1' });
  assert.notStrictEqual(ok.code, 'slotMismatch');
});

t('出单核查 P1-1：busyWaiting 排除失联（失联最后态打印中≠排队，须落滞留分支出 DM）', () => {
  const src = require('fs').readFileSync(path.join(__dirname, '..', 'src', 'services', 'dispatch', 'matching.js'), 'utf8');
  assert.ok(/const busyWaiting = !namedState\.stateStale && \(/.test(src), 'busyWaiting 必须整体排除 stateStale');
});

t('出单核查 P1-2：deleteFile 恒 warn（接弹窗不得吞原生 confirm）', () => {
  const o = SM.controlOutcome({ action: 'deleteFile', printer: mkPrinter(), ctx: mkCtx(), file: 'foo.gcode' });
  assert.strictEqual(o.level, 'warn');
  assert.ok(o.lines.some((l) => l.includes('不可恢复')));
});

t('出单核查 P2-3：_acceptanceOnDispatch 入口 manual- 闸直接跳过（防 60s 重拍刷穿历史）', () => {
  const src = require('fs').readFileSync(path.join(__dirname, '..', 'src', 'services', 'dispatch', 'acceptance.js'), 'utf8');
  const at = src.indexOf('proto._acceptanceOnDispatch');
  assert.ok(at > 0, '函数应存在');
  const head = src.slice(at, at + 1500); // 函数前段（rid0 捕获后紧跟入口守卫；含 v158b 注释块）
  assert.ok(head.includes("const rid0 = this.receiptHold.get(pid);") && head.includes("startsWith('manual-')"),
    'manual- 闸入口守卫必须紧跟 rid0 捕获（早于任何拍照）');
});

t('出单核查 P2-4：materialCover 池单次获取 + exclude 归一透传', () => {
  const src = require('fs').readFileSync(path.join(__dirname, '..', 'src', 'services', 'dispatch', 'pure.js'), 'utf8');
  assert.ok(src.includes('const pool = candidateTrays(printer, { exclude: excludeArr })'), '池必须取一次并吃 exclude');
  const { materialCover } = require(path.join(__dirname, '..', 'src', 'services', 'dispatch', 'pure.js'));
  const p = { name: 'X1C', stateStale: false, nozzles: [{}, {}], ams: [{ slot: 'AMS 1', type: 'PLA' }, { slot: 'AMS 2', type: 'PETG' }] };
  assert.strictEqual(materialCover(p, ['PLA']).ok, true, '无 exclude 时 PLA 有料');
  assert.strictEqual(materialCover(p, ['PLA'], 'PLA').ok, false, 'exclude 字符串形态生效：PLA 被排→仅剩 PETG→缺 PLA');
  assert.deepStrictEqual(materialCover(p, ['PLA'], 'PLA').usableTypes, ['PETG'], 'usableTypes 应反映排除后池');
});

t('出单核查 P2-6：autoOutcome noFingerprint → warn 转人工预告（不谎报自动指认）', () => {
  const o = SM.autoOutcome({ candidates: ['X1C'], printers: [mkPrinter()], mode: 'sliced', ctx: mkCtx(), noFingerprint: true });
  assert.strictEqual(o.level, 'warn');
  assert.ok(o.title.includes('指纹'));
});

// ---------- 汇总 ----------
console.log(`\n[state-machine-test] ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
