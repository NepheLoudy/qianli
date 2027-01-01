'use strict';
/* v240b 文件处理链修复批（文件链审查工位 P1×2 + P2×3 结算）
   F1 闪铸直通提取：内嵌 gcode 条目 128MB 解压护栏（zip header.size 才见真实大小）+ 按真实板路径提取（单板 plate_2 形态，v170o 口径）
   F2 盘内份数推导续打：autoSlice MAX_COPIES=50 钳制下，51-99 份单此前开打即 remaining=0 静默少打——改按真实 copies 推导
   F3 审批台缩略图 png 条目 8MB 护栏
   F4 恒真断言退役：card-escape/history-render 的 `|| true`/`&& false` 占位全部改真断言 */
process.env.PLAZA_BITABLE_TABLE_ID = '';
process.env.PRINTER_HOSTS = '';
process.env.PRINTER_ACCESS_CODES = '';
process.env.PRINTER_SERIALS = '';
process.env.PRINTER_NAMES = '';
process.env.PRINTER_MODELS = '';
process.env.QUIET_HOURS_DISABLED = '1';
process.env.VISUAL_ARCHIVE_ENABLED = '0';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

let pass = 0, fail = 0;
const tasks = [];
const t = (name, fn) => tasks.push([name, fn]);
console.log('— v240b 文件处理链修复批 —');

t('F1a 静态锚：闪铸直通提取带 128MB 解压护栏（header.size 超 noRetry 拦截）', () => {
  const d = read('src/services/dispatcher.js');
  const i = d.indexOf("const g = new (require('adm-zip'))(buffer).getEntry(platePath);");
  assert.ok(i > 0, '按 platePath 提取在位');
  const seg = d.slice(i - 200, i + 700);
  assert.ok(seg.includes('GCODE_ENTRY_LIMIT = 128 * 1024 * 1024'), '128MB 上限常量在位');
  assert.ok(seg.includes('g.header && g.header.size') && seg.includes('e.noRetry = true'), '超限抛 noRetry 人话错误');
});
t('F1b 静态锚：单板 plate_2 形态按真实板路径提取（fileMeta.plateGcodePath，回落 plate_1）', () => {
  const d = read('src/services/dispatcher.js');
  const i = d.indexOf('const platePath = (fileMeta && fileMeta.plateGcodePath)');
  assert.ok(i > 0, 'platePath 回落逻辑在位');
  assert.ok(!d.includes("getEntry('Metadata/plate_1.gcode')"), '硬编码 plate_1 getEntry 已退役');
  const se = read('src/services/slicerExtract.js');
  assert.ok(se.includes('plateGcodePath'), 'slicerExtract 产出 plateGcodePath（同一字段名闭环）');
});
t('F2 静态锚：盘内份数推导续打（remaining = quantity − autoSliced.copies，不为 0 顶替）', () => {
  const d = read('src/services/dispatcher.js');
  assert.ok(!d.includes('if (autoSliced) task.remaining = 0;'), '「开打即关续件」旧口径已退役');
  const i = d.indexOf('const inPlate = Number(autoSliced.copies) > 0');
  assert.ok(i > 0, '盘内 copies 读取在位');
  const seg = d.slice(i, i + 500);
  assert.ok(seg.includes('wanted - inPlate') && seg.includes('Math.max(0,'), 'remaining = wanted − inPlate（下限 0）');
  assert.ok(seg.includes('走续打'), '>0 留痕日志在位');
});
t('F2b 行为锚：份数推导纯逻辑（51 份盘内 50 → remaining 1；30 份盘内 30 → 0；copies 缺失 → 全量续打）', () => {
  // 与 dispatcher 内联逻辑同构的核对（三行核心，防未来改动漂移）
  const derive = (quantity, copies) => {
    const inPlate = Number(copies) > 0 ? Number(copies) : 0;
    const wanted = Math.max(1, Math.floor(Number(quantity) || 1));
    return Math.max(0, wanted - inPlate);
  };
  assert.strictEqual(derive(51, 50), 1);
  assert.strictEqual(derive(30, 30), 0);
  assert.strictEqual(derive(99, null), 99);
  assert.strictEqual(derive(undefined, 10), 0, 'quantity 缺省 1，盘内 10 → 0');
});
t('F3 静态锚：缩略图 png 条目 8MB 护栏（对齐 slice-preview 口径）', () => {
  const r = read('src/routes/reservations.js');
  const i = r.indexOf("zip.getEntry('Metadata/plate_1.png')");
  assert.ok(i > 0, '缩略图条目在位');
  const seg = r.slice(i, i + 500);
  assert.ok(seg.includes('> 8 * 1024 * 1024'), '8MB 上限在位');
  assert.ok(seg.includes('缩略图条目异常'), '400 人话错误在位');
});
t('F4 恒真断言退役：card-escape/history-render 无 `|| true`/`&& false` 占位', () => {
  const ce = read('test/card-escape-test.js');
  assert.ok(!/assert\.[^(]+\(.*\|\| true/.test(ce), 'card-escape 占位已退役（注释内字样不算）');
  assert.ok(ce.includes('Markdown 链接结构未剥'), '真断言在位');
  const hr = read('test/history-render-test.js');
  assert.ok(!hr.includes("|| true, '占位'") && !hr.includes("=== false || true"), 'history-render 占位已退役');
  assert.ok(hr.includes('不应注入 fleet-dock') && hr.includes('不应有 manual- 分支'), '两处真断言在位');
  const ep = read('test/external-print-test.js');
  assert.ok(!/assert\.[^(]+\(.*&& false/.test(ep), 'external-print 占位保持退役（v240 轮已修；注释内字样不算）');
});

(async () => {
  for (const [name, fn] of tasks) {
    try { await fn(); pass++; console.log('  ✓ ' + name); }
    catch (e) { fail++; console.log('  ✗ ' + name + '  ← ' + e.message); }
  }
  console.log(`\n— v240b 文件处理链修复批：${pass} 通过 / ${fail} 失败 —`);
  process.exit(fail ? 1 : 0);
})();
