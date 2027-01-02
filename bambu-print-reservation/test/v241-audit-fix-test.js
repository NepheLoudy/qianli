'use strict';
/* v241 全项目审查修复批·静态/行为锚（A/B/C 域审查结算；D 域安全收口在 v241-perms-dispatch-test）
   P0-A 复查链 veto 不再被像素 fallback 架空（白环形态可放行的最后缺口）
   P0-B 直出兜底武装条件加 cameraHealth.isDead（相机健康时不盲摘判「有件」的闸）
   A#2 无指定机工程 3mf 不再拦死（v187 豁免口径对齐直通闸）
   A#8 manual- 闸轨迹分流「运维压闸」文案（不再空头承诺视觉自动放行）
   A#9 holdAcceptable 排 stateStale 机（幽灵空闲不做验收目标）
   A#1 忙机排队归因档（忙机阻塞不再误报缺料）
   A#3 reconcile 恢复不顶掉已有在册任务；A#4 续打分支清机尾（cleanupMachineAfterJob）
   A#6 候选基准留痕日志诚实化（复核器未接线不承诺自动重采）
   C-A reservationStore 默认路径迁出部署目录（push rm -rf 不再可连带清库）
   C-B 解压闸四处补齐（slice_info/model_settings/3dmodel 对齐 slicerExtract 口径） */
process.env.PLAZA_BITABLE_TABLE_ID = '';
process.env.PRINTER_HOSTS = '';
process.env.API_TOKEN = 'v241-audit-token';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log(`✓ ${name}`); }
  catch (err) { fail++; console.error(`✗ ${name} — ${err.message}`); }
};

console.log('— v241 全项目审查修复批·静态/行为锚 —');

t('P0-A 静态锚：复查链 V2 采纳条件含 veto（veto 帧顶掉像素判定，不落像素判空直摘）', () => {
  const src = read('src/services/dispatch/visual-chain.js');
  const at = src.indexOf("const v2 = await ve.analyzeBedPlate(p.printerName, r.path);");
  assert.ok(at > 0, '复查 V2 调用在位');
  const seg = src.slice(at, at + 700);
  assert.ok(seg.includes('v2.empty !== null || v2.veto'), '采纳条件含 veto');
  assert.ok(seg.includes('复查差分否决线命中'), 'veto 帧留痕日志');
});

t('P0-B 静态锚：直出兜底武装条件含 cameraHealth.isDead（相机健康不盲摘）', () => {
  const src = read('src/services/dispatch/acceptance.js');
  const at = src.indexOf('HOLD_AUTO_RELEASE_MS_');
  const seg = src.slice(at, at + 1600);
  assert.ok(/cameraHealth['"]?\)?\.isDead|isDead\(stNow\.name/.test(seg), '武装条件含相机健康');
  assert.ok(/autoMs > 0 && \(now - holdAt\) >= autoMs && cameraDown/.test(src), 'cameraDown 进武装条件');
});

t('A#2 静态锚：无指定机直通闸豁免工程 3mf（!fileIsUnsliced && !fileIsEngineering）', () => {
  const src = read('src/services/dispatch/matching.js');
  assert.ok(src.includes('if (!task.assignedPrinter && !fileIsUnsliced && !fileIsEngineering) {'), '直通闸豁免工程件');
});

t('A#8 静态锚：manual- 闸分流「运维压闸」文案（视觉承诺只对系统闸）', () => {
  const src = read('src/services/dispatch/matching.js');
  assert.ok(src.includes('heldGateKey.startsWith(\'manual-\')'), '闸键判 manual-');
  assert.ok(src.includes('运维压闸中'), '分流文案在位');
  assert.ok(src.includes('视觉模块工作中'), '系统闸原文案保留');
});

t('A#9 静态锚：holdAcceptable 补排 stateStale（幽灵空闲不做验收目标）', () => {
  const src = read('src/services/dispatch/matching.js');
  const at = src.indexOf('const holdAcceptable');
  const seg = src.slice(at, at + 900);
  assert.ok(seg.includes('!hst.stateStale'), 'stateStale 排除在位');
});

t('A#1 静态锚：忙机排队归因档（指定机在场非空闲 → 不落缺料误报）', () => {
  const src = read('src/services/dispatch/matching.js');
  assert.ok(src.includes('忙机排队'), '忙机档文案在位');
  assert.ok(src.includes('_lastBusyBlockedLog'), '忙机档节流在位');
});

t('A#3 静态锚：reconcile 恢复补「该机无在册任务」守卫', () => {
  const src = read('src/services/dispatcher.js');
  const at = src.indexOf('恢复打印中任务映射');
  const seg = src.slice(Math.max(0, at - 700), at);
  assert.ok(seg.includes('!this.printing.has(printer.id)'), 'printing.has 守卫先于 set');
});

t('A#4 静态锚：巡检续打分支补 cleanupMachineAfterJob（与完成分支对齐）', () => {
  const src = read('src/services/dispatch/settle.js');
  const at = src.indexOf('巡检份数续打');
  const seg = src.slice(Math.max(0, at - 900), at);
  assert.ok(seg.includes('cleanupMachineAfterJob(printerId, state.name)'), '续打分支清机尾');
});

t('A#6 静态锚：候选基准日志诚实化（不承诺未接线的复核器）', () => {
  const src = read('src/services/dispatch/visual-chain.js');
  assert.ok(src.includes('复核器未接线，仅落档不消费'), '诚实文案在位');
  assert.ok(!src.includes('复核窗（10min）后现拍确认干净才入基准库'), '谎言文案退役');
});

t('C-A 行为：reservationStore 默认路径不在部署目录内（push rm -rf 不可连带清库）', () => {
  delete process.env.RESERVATIONS_STORE_FILE;
  delete process.env.RESERVATIONS_UPLOAD_DIR;
  delete require.cache[require.resolve('../src/services/reservationStore')];
  const store = require('../src/services/reservationStore');
  const here = path.join(__dirname, '..');
  assert.ok(!store.STORE_FILE.startsWith(here), 'STORE_FILE 默认出部署目录：' + store.STORE_FILE);
  assert.ok(!store.UPLOAD_DIR.startsWith(here), 'UPLOAD_DIR 默认出部署目录：' + store.UPLOAD_DIR);
});

t('C-B 静态锚：解压闸四处补齐（header.size 上限对齐 slicerExtract）', () => {
  const as = read('src/services/autoSlice.js');
  assert.ok(as.includes('si.header && si.header.size) || 0) <= 8 * 1024 * 1024'), 'autoSlice slice_info 8MB 闸');
  const oe = read('src/services/orientationExtract.js');
  assert.ok(oe.includes('ms.header && ms.header.size) || 0) <= 8 * 1024 * 1024'), 'orientationExtract model_settings 8MB 闸');
  assert.ok(oe.includes('dm.header && dm.header.size) || 0) <= 32 * 1024 * 1024'), 'orientationExtract 3dmodel 32MB 闸');
  const tr = read('src/routes/training.js');
  assert.ok(tr.includes('ms.header && ms.header.size) || 0) <= 8 * 1024 * 1024'), 'training model_settings 8MB 闸');
});

t('D 域静态锚：colorHex 进 style 前过 6 位 hex 白名单（五处）', () => {
  assert.ok(read('public/approve.html').includes("/^[0-9a-fA-F]{6}$/.test(fHex)"), 'approve.html 白名单');
  const st = read('public/status.html');
  assert.ok(st.includes("/^[0-9a-fA-F]{6}$/.test(_hex)"), 'status.html trayHtml 白名单');
  assert.ok(st.includes("/^[0-9a-fA-F]{6}$/.test(_hex743)"), 'status.html 743 白名单');
  assert.ok(st.includes("esc(String(t.colorHex).replace(/^#/, '')) : '333'"), 'status.html 1128 白名单');
  assert.ok(read('public/index-fleet.js').includes("/^[0-9a-fA-F#]{6,7}$/.test(String(t.colorHex || ''))"), 'index-fleet.js 白名单');
});

process.exit(fail > 0 ? 1 : 0);
