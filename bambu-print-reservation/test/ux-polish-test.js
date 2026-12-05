/**
 * UX 速赢静态锚（三件套）：fleet-dock.js 回执弹窗视觉中间态 / guide.html 指令表对齐实现 /
 * approve.html 驳回页内输入。纯文本锚——不 require dispatcher/manager，无副作用，可裸跑。
 * 背景：交互摩擦勘察 S 级速赢；保护性摩擦（两段化本体/confirm 防误触/催办节流）不在锚内。
 * 用法：PRINTER_HOSTS='' node test/ux-polish-test.js
 */
process.env.PRINTER_HOSTS = ''; // 冒烟纪律：置空防真连生产打印机
const assert = require('assert');
const fs = require('fs');
const path = require('path');

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('✓ ' + name); } catch (e) { fail++; console.error('✗ ' + name + ' — ' + e.message); }
}

const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');
const dock = read('fleet-dock.js');
const guide = read('guide.html');
const approve = read('approve.html');

// ============ ① fleet-dock.js：回执弹窗视觉中间态（v163 两段化对齐） ============
check('fleet-dock 开框前查单据判中间态（showAckDialog 带 visualPending 参数）', () => {
  assert.ok(dock.includes('function showAckDialog(recordId, machineName, visualPending)'),
    'showAckDialog(recordId, machineName, visualPending) 不在位');
  assert.ok(dock.includes("rec.status === '已完成' && rec.receipt"),
    '中间态判据（已完成 && receipt 已落）不在位');
});

check('fleet-dock 中间态分支抑制「确认取件」按钮（fdAckOk 不出现）', () => {
  const idx = dock.indexOf('if (visualPending) {');
  assert.ok(idx > 0, '无 if (visualPending) 中间态分支');
  const mid = dock.slice(idx, dock.indexOf('return;', idx));
  assert.ok(!mid.includes('fdAckOk'), '中间态弹窗内不应渲染确认按钮 fdAckOk');
  assert.ok(!mid.includes('showAckOk'), '中间态不应有其它确认按钮挂载点');
});

check('fleet-dock 正常分支仍出「确认取件」按钮（fdAckOk 在位）', () => {
  assert.ok(dock.includes('id="fdAckOk">确认取件'), '正常回执分支的确认按钮消失——回归');
});

check('fleet-dock 中间态短文案在位（弹窗 + toast 双处）', () => {
  assert.ok(dock.includes('视觉核对中——板面确认通过后即可取件，请稍候'),
    '中间态短文案缺失');
  assert.ok(dock.includes('res.d.visualPending'), 'POST 回执响应未处理 visualPending 两段化');
});

// ============ ② guide.html：指令表对齐实现（chatService.js 实况） ============
check('guide 指令表补列 /print-ams 与 /print-pending', () => {
  assert.ok(guide.includes('/print-ams'), '漏列 /print-ams');
  assert.ok(guide.includes('/print-pending'), '漏列 /print-pending');
});

check('guide /print-list 文案与实现对齐（全队单，非「看自己的单」）', () => {
  const row = guide.slice(guide.indexOf('/print-list'), guide.indexOf('</tr>', guide.indexOf('/print-list')));
  assert.ok(row, '找不到 /print-list 表格行');
  assert.ok(!row.includes('看自己的单'), '/print-list 仍写「看自己的单」——与实现（全队全量）失真');
  assert.ok(row.includes('查看全队打印单'), '/print-list 未改为「查看全队打印单」口径');
});

// ============ ③ approve.html：驳回页内输入（原生 prompt 退役） ============
check('approve 驳回弹窗含 4 个快捷理由 chips', () => {
  const fnAt = approve.indexOf('function openRejectDialog(id)');
  assert.ok(fnAt > 0, '无 openRejectDialog——驳回仍走原生 prompt');
  const block = approve.slice(fnAt, approve.indexOf('dlg.showModal();', fnAt));
  ['材料不符', '尺寸超限', '文件问题', '其他'].forEach((r) =>
    assert.ok(block.includes(r), `快捷理由 chip「${r}」缺失`));
  assert.ok(block.includes('rjReason'), '无自由文本输入框 #rjReason');
});

check('approve 原生 prompt 退役且提交口径不变（doReview(id, reject, reason || \'\')）', () => {
  assert.ok(!approve.includes("prompt('驳回理由：')"), '驳回仍走原生 prompt——应已换页内输入');
  assert.ok(approve.includes("doReview(id, 'reject', reason || '')"),
    '驳回提交逻辑被改动——应保持 doReview(id, reject, reason || \'\') 原口径');
});

// ============ ④ 行尾防线（本仓 CRLF 翻转前科） ============
check('三个前端文件行尾保持 LF（无 CRLF 翻转）', () => {
  [['fleet-dock.js', dock], ['guide.html', guide], ['approve.html', approve]].forEach(([n, t]) =>
    assert.ok(!t.includes('\r\n'), `${n} 出现 CRLF 行尾——需 node 脚本还原 LF`));
});

console.log(`\nUX 速赢静态锚: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
