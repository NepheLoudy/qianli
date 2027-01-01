// v158b 群播卡 markdown 注入修复锚：buildReservationAlertCard / buildReviewResultCard
// 的用户可控字段（applicantName/fileName/审批意见）必须过 escMd（v62 审查批漏了这两张卡）。
// 独立直测：不依赖 store/打印机（bot.js 无副作用 require 链，config 读 .env 安全）。
const assert = require('assert');

let pass = 0, fail = 0;
async function check(name, fn) {
  try { await fn(); pass++; console.log('✓ ' + name); } catch (e) { fail++; console.error('✗ ' + name + ' — ' + e.message); }
}

process.env.PRINTER_HOSTS = '';
process.env.BOT_WEBHOOK_URL = '';

(async () => {
  const bot = require('../src/feishu/bot');

  const mkReservation = (name, fileName) => ({
    fields: {
      '发起人': [{ name, id: '' }],
      '切片文件': fileName ? [{ name: fileName }] : null,
    },
  });

  await check('新预约卡：发起人 markdown 结构被剥（防伪造群卡/@任何人）', async () => {
    const card = bot.buildReservationAlertCard(mkReservation('注入者**加粗**<at id="ou_x"></at>'));
    const line = card.elements.find((e) => e.content && e.content.includes('发起人'));
    assert.ok(line, '发起人行存在');
    assert.ok(!/\*\*加粗\*\*/.test(line.content), `星号结构未剥：${line.content}`);
    assert.ok(!/<at/.test(line.content), `at 标签未剥：${line.content}`);
    assert.ok(line.content.includes('注入者加粗'), '正文文本保留');
  });

  await check('新预约卡：文件名链接结构被剥（防插链接）', async () => {
    const card = bot.buildReservationAlertCard(mkReservation('正常名', 'x[点我](http://evil.com).3mf'));
    const line = card.elements.find((e) => e.content && e.content.includes('文件'));
    assert.ok(!/\[点我\]/.test(line.content), `链接结构未剥：${line.content}`);
    // v240b（文件链审查 P2）：原 `|| true` 恒真占位（且正则 \/ 写错）改真断言——实现语义=剥 Markdown
    // 链接结构 []()（URL 文本残留允许，36 行已验 [点我] 结构消失）；本行验证任意结构形态都被剥
    assert.ok(!/\[[^\]]*\]\([^)]*\)/.test(line.content), `Markdown 链接结构未剥：${line.content}`);
    assert.ok(!/\[/.test(line.content), `方括号未剥：${line.content}`);
  });

  await check('新预约卡：换行注入被剥（防拆行伪造字段）', async () => {
    const card = bot.buildReservationAlertCard(mkReservation('第一行\n**审批者**: 假指令'));
    const line = card.elements.find((e) => e.content && e.content.includes('发起人'));
    assert.ok(!/\n/.test(line.content), `换行未剥：${JSON.stringify(line.content)}`);
  });

  await check('审批结果卡：意见/文件/发起人同口径 escMd', async () => {
    const card = bot.buildReviewResultCard(mkReservation('人**名', '[a](b)evil.3mf'), '通过', '意见**加粗**<at>');
    const el = card.elements.map((e) => e.content || '').join('|');
    assert.ok(!/<at/.test(el), `at 未剥：${el}`);
    assert.ok(!/\[a\]\(b\)/.test(el), `链接未剥：${el}`);
    assert.ok(!/意见\*\*加粗\*\*/.test(el), `意见星号未剥：${el}`);
  });

  await check('正常名字不受影响（转义无损路径）', async () => {
    // escMd 语义（v62 既有口径，taskBrief 同款）：剥 markdown 结构字符 [*_~`[]()<>\"'|#\\\n\r]，
    // 下划线/点号属结构字符会被剥——「无损」指无结构字符的主体保留 + 常见安全名直通
    const card = bot.buildReservationAlertCard(mkReservation('张三', 'bracket-plate-v2-3mf'));
    const line = card.elements.find((e) => e.content && e.content.includes('文件'));
    assert.ok(line.content.includes('bracket-plate-v2-3mf'), `正常名被破坏：${line.content}`);
    const lineP = card.elements.find((e) => e.content && e.content.includes('发起人'));
    assert.ok(lineP.content.includes('张三'), `正常发起人被破坏：${lineP.content}`);
  });

  console.log(`\n群播卡注入防护单测: ${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})();
