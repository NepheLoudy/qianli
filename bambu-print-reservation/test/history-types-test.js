// history 类型化单测（v168 F1 工位，第三轮 D/E 线共同裁决「history 类型化地基」）：
// ① appendHistory 无 meta 落档与旧形态逐字段一致；② 带 {type,data} 落档；
// ③ 非法 type 抛错（受控词表）；④ updateStatus 第四参透传；⑤ 旧 JSON（无 type 条目）加载原样保留；
// ⑥ 调用点覆盖静态锚（已裁决清单 grep 源文本显式断言——防 indexOf -1 碰巧通过）；
// ⑦ getQueueSnapshot 持闸单含 holdAt（E-4 等待时长透出）
const os = require('os');
const path = require('path');
process.env.RESERVATIONS_STORE_FILE = path.join(os.tmpdir(), `bambu-test-ht-res-${process.pid}.json`);
process.env.RESERVATIONS_UPLOAD_DIR = path.join(os.tmpdir(), `bambu-test-ht-up-${process.pid}`);
process.env.DISPATCH_STATE_FILE = path.join(os.tmpdir(), `bambu-test-ht-ds-${process.pid}.json`);
process.env.QUIET_BACKLOG_FILE = path.join(os.tmpdir(), `bambu-test-ht-qb-${process.pid}.json`);
process.env.QUIET_HOURS_DISABLED = '1';
process.env.BOT_WEBHOOK_URL = '';
process.env.AUTH_STORE_FILE = path.join(os.tmpdir(), `bambu-test-ht-auth-${process.pid}.json`);
process.env.PROCESS_RULES_FILE = path.join(os.tmpdir(), `bambu-test-ht-rules-${process.pid}.json`);
process.env.RULE_SUGGESTIONS_FILE = path.join(os.tmpdir(), `bambu-test-ht-sug-${process.pid}.json`);
process.env.TRAINING_SAMPLES_FILE = path.join(os.tmpdir(), `bambu-test-ht-train-${process.pid}.json`);
process.env.TRAINING_FILES_DIR = path.join(os.tmpdir(), `bambu-test-ht-trainfiles-${process.pid}`);
// 阻断真机连接（2026-10-16 二踩教训：manager require 即连生产）
process.env.PRINTER_HOSTS = '';
process.env.PRINTER_ACCESS_CODES = '';
process.env.PRINTER_SERIALS = '';
process.env.PRINTER_NAMES = '';
process.env.PRINTER_MODELS = '';

const assert = require('assert');
const fs = require('fs');

let pass = 0;
let fail = 0;
const checks = [];
function check(name, fn) { checks.push([name, fn]); }

async function main() {
  const store = require('../src/services/reservationStore');
  const config = require('../src/config');

  // ---------- ① appendHistory 无 meta：落档与旧形态逐字段一致 ----------
  check('①a appendHistory 无 meta：键集/键序与旧形态逐字段一致（{at,from,to,note}）', async () => {
    const rec = store.create({ applicant: '甲', fileName: 'a.3mf', filePath: '/tmp/a.3mf', selection: { temp_class: 't50' } });
    store.updateStatus(rec.id, config.status.REVIEW_APPROVED, '审批通过');
    store.appendHistory(rec.id, '纯文本轨迹');
    const h = store.get(rec.id).history;
    const last = h[h.length - 1];
    // 键序逐字段一致（旧形态四键、顺序相同）
    assert.deepStrictEqual(Object.keys(last), ['at', 'from', 'to', 'note'], '键集与键序零变化（旧消费零破坏）');
    assert.strictEqual(last.from, config.status.REVIEW_APPROVED);
    assert.strictEqual(last.to, config.status.REVIEW_APPROVED);
    assert.strictEqual(last.note, '纯文本轨迹');
    assert.ok(!('type' in last) && !('data' in last), '无 meta 不落 type/data 键');
    assert.ok(typeof last.at === 'string' && !Number.isNaN(new Date(last.at).getTime()), 'at 是 ISO 时间串');
  });

  check('①b appendHistory 传空对象 meta：同样与旧形态一致', async () => {
    const rec = store.create({ applicant: '甲2', fileName: 'a2.3mf', filePath: '/tmp/a2.3mf', selection: { temp_class: 't50' } });
    store.appendHistory(rec.id, '空 meta 轨迹', {});
    const last = store.get(rec.id).history.slice(-1)[0];
    assert.deepStrictEqual(Object.keys(last), ['at', 'from', 'to', 'note'], '空 meta 不追加任何键');
  });

  // ---------- ② 带 {type,data} 落档 ----------
  check('② appendHistory {type,data}：type+data 键落档在 note 之后（基座四键不变）', async () => {
    const rec = store.create({ applicant: '乙', fileName: 'b.3mf', filePath: '/tmp/b.3mf', selection: { temp_class: 't50' } });
    store.appendHistory(rec.id, '被复刻为新单 R999-001', { type: 'reprint-clone', data: { newId: 'R999-001' } });
    const last = store.get(rec.id).history.slice(-1)[0];
    assert.strictEqual(last.type, 'reprint-clone');
    assert.deepStrictEqual(last.data, { newId: 'R999-001' });
    assert.strictEqual(last.note, '被复刻为新单 R999-001');
    assert.deepStrictEqual(Object.keys(last), ['at', 'from', 'to', 'note', 'type', 'data'], '落档形态 {at,from,to,note,type,data}');
  });

  check('②b 只带 type 不带 data：data 键不落', async () => {
    const rec = store.create({ applicant: '乙2', fileName: 'b2.3mf', filePath: '/tmp/b2.3mf', selection: { temp_class: 't50' } });
    store.appendHistory(rec.id, '机端自动暂停', { type: 'queue-hold' });
    const last = store.get(rec.id).history.slice(-1)[0];
    assert.strictEqual(last.type, 'queue-hold');
    assert.ok(!('data' in last), '未给 data 不落 data 键');
    assert.deepStrictEqual(Object.keys(last), ['at', 'from', 'to', 'note', 'type']);
  });

  // ---------- ③ 非法 type 抛错（受控词表，测试与生产同口径） ----------
  check('③ 非法 type 抛错：词表外 type 拒绝落档', async () => {
    const rec = store.create({ applicant: '丙', fileName: 'c.3mf', filePath: '/tmp/c.3mf', selection: { temp_class: 't50' } });
    assert.throws(() => store.appendHistory(rec.id, 'x', { type: 'made-up-type' }), /受控词表/);
    assert.throws(() => store.appendHistory(rec.id, 'x', { type: 'Submit' }), /受控词表/, '大小写敏感——防枚举漂移');
    assert.throws(() => store.appendHistory(rec.id, 'x', { type: '' }), /受控词表/, '空串视为提供了 type——必须合法');
    // 抛错后不得留下坏条目
    const h = store.get(rec.id).history;
    assert.ok(h.every((e) => !e.type || store.HISTORY_EVENT_TYPES.includes(e.type)), '失败写入不留痕');
  });

  check('③b HISTORY_EVENT_TYPES 已导出且 19 枚举齐全（前端契约核对基准；v168 裁决②扩 cancel/fail）', async () => {
    const types = store.HISTORY_EVENT_TYPES;
    assert.ok(Array.isArray(types), '导出为数组');
    assert.deepStrictEqual(types.sort(), [
      'approve', 'cancel', 'color-downgrade', 'early-fail', 'fail', 'nudge', 'queue', 'queue-hold',
      'receipt-ack', 'receipt-code', 'reject', 'reject-material', 'reprint-clone',
      'storage-hold', 'submit', 'visual-round', 'visual-start', 'visual-verdict',
    ].sort(), '契约枚举 19 全集（蓝图 D 线裁决词表+裁决②扩表）');
    assert.deepStrictEqual(types, [...new Set(types)], '无重复项');
  });

  // ---------- ④ updateStatus 第四参透传 ----------
  check('④ updateStatus(id, to, note, meta)：第四参透传进 history 条目', async () => {
    const rec = store.create({ applicant: '丁', fileName: 'd.3mf', filePath: '/tmp/d.3mf', selection: { temp_class: 't50' } });
    store.updateStatus(rec.id, config.status.REVIEW_APPROVED, '审批通过', { type: 'approve' });
    const h1 = store.get(rec.id).history.slice(-1)[0];
    assert.strictEqual(h1.type, 'approve');
    assert.strictEqual(h1.from, config.status.PENDING_REVIEW);
    assert.strictEqual(h1.to, config.status.REVIEW_APPROVED, 'updateStatus 的 to 是真实目标状态（区别于 appendHistory 的同态）');
    store.updateStatus(rec.id, config.status.QUEUED, '进入队列', { type: 'queue', data: { pos: 1 } });
    const h2 = store.get(rec.id).history.slice(-1)[0];
    assert.strictEqual(h2.type, 'queue');
    assert.deepStrictEqual(h2.data, { pos: 1 });
  });

  check('④b updateStatus 非法 type 同样抛错（同口径）', async () => {
    const rec = store.create({ applicant: '丁2', fileName: 'd2.3mf', filePath: '/tmp/d2.3mf', selection: { temp_class: 't50' } });
    assert.throws(() => store.updateStatus(rec.id, config.status.REVIEW_APPROVED, 'x', { type: 'bogus' }), /受控词表/);
  });

  // ---------- ⑤ 旧 JSON（无 type 条目）加载原样保留 ----------
  check('⑤ 旧 JSON 无 type 条目：加载原样保留，读写往返不加键', async () => {
    // 手工写一份「旧版」存储文件：history 条目只有 {at,from,to,note} 四键
    const oldData = {
      savedAt: '2026-11-01T00:00:00.000Z',
      records: [{
        id: 'R20261101-001', createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z',
        status: '已完成', applicant: '老单', fileName: 'old.3mf', filePath: '/tmp/old.3mf',
        history: [
          { at: '2026-11-01T00:00:01.000Z', from: null, to: '待审批', note: '提交预约' },
          { at: '2026-11-01T00:00:02.000Z', from: '待审批', to: '已通过', note: '审批人：老张' },
        ],
      }],
    };
    fs.writeFileSync(process.env.RESERVATIONS_STORE_FILE, JSON.stringify(oldData, null, 2), 'utf8');
    // 让 mtime 缓存失效（load 按 mtime 判新鲜度）
    const nowMs = Date.now();
    fs.utimesSync(process.env.RESERVATIONS_STORE_FILE, new Date(nowMs / 1000), new Date(nowMs / 1000));
    const rec = store.get('R20261101-001');
    assert.ok(rec, '旧单可读');
    assert.strictEqual(rec.history.length, 2);
    assert.deepStrictEqual(Object.keys(rec.history[0]), ['at', 'from', 'to', 'note'], '旧条目键集原样');
    assert.strictEqual(rec.history[1].type, undefined, '无 type 字段读侧即 undefined（h.type ?? null 语义）');
    // 对旧单追加带 type 新条目：新旧共存、旧条目不被迁移
    store.appendHistory('R20261101-001', '巡检补完成', { type: 'receipt-ack', data: { via: 'ttl' } });
    const h = store.get('R20261101-001').history;
    assert.strictEqual(h.length, 3);
    assert.deepStrictEqual(Object.keys(h[0]), ['at', 'from', 'to', 'note'], '旧条目零迁移');
    assert.strictEqual(h[2].type, 'receipt-ack', '新条目带 type');
    // 保存-重载往返：混合条目无损
    fs.utimesSync(process.env.RESERVATIONS_STORE_FILE, new Date(nowMs / 1000 - 10), new Date(nowMs / 1000 - 10)); // 失效缓存强制重读
    const reloaded = store.get('R20261101-001');
    assert.strictEqual(reloaded.history[0].type, undefined);
    assert.strictEqual(reloaded.history[2].type, 'receipt-ack');
    assert.deepStrictEqual(reloaded.history[2].data, { via: 'ttl' });
  });

  // ---------- acknowledgeReceipt 默认/覆盖 type ----------
  check('acknowledgeReceipt：默认落 receipt-ack，meta 可覆盖为 receipt-code', async () => {
    const rec = store.create({ applicant: '戊', fileName: 'e.3mf', filePath: '/tmp/e.3mf', selection: { temp_class: 't50' } });
    for (const st of ['已通过', '排队中', '打印中', '已完成']) store.updateStatus(rec.id, st, '流转');
    store.acknowledgeReceipt(rec.id, { displayName: '页面确认' });
    assert.strictEqual(store.get(rec.id).history.slice(-1)[0].type, 'receipt-ack', '页面确认默认 receipt-ack');
    const rec2 = store.create({ applicant: '戊2', fileName: 'e2.3mf', filePath: '/tmp/e2.3mf', selection: { temp_class: 't50' } });
    for (const st of ['已通过', '排队中', '打印中', '已完成']) store.updateStatus(rec2.id, st, '流转');
    store.acknowledgeReceipt(rec2.id, { displayName: '飞书回复' }, { type: 'receipt-code' });
    const last2 = store.get(rec2.id).history.slice(-1)[0];
    assert.strictEqual(last2.type, 'receipt-code', '取件码通道覆盖 receipt-code');
    assert.ok(/取件回执：飞书回复/.test(last2.note), '文案未变');
  });

  // ---------- ⑥ 调用点覆盖静态锚（grep 源文本显式断言） ----------
  check('⑥ 已裁决调用点静态锚：源文本含对应 type 字符串（显式 indexOf 断言）', async () => {
    const srcOf = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
    // [文件, 必须存在片段, 说明]——片段即该调用点第三/四参的 type 落点
    const anchors = [
      ['src/services/dispatcher.js', "`⚡ 早期失败熔断：开打 ${Math.round((Date.now() - startedAt) / 60000)} 分钟内 progress=0 报错（${reasonLine}）——判定为文件级失败（切片设置/文件问题），系统主动取消`, { type: 'early-fail' })", '早期失败熔断→early-fail'],
      ['src/services/dispatcher.js', "{ type: ecType }), 'ec-phase')", '机端自拒→按 ecDesc 分族（reject-material/early-fail）'],
      ['src/services/dispatcher.js', "/口径|材料|文件|切片/.test(ecDesc.desc) ? 'reject-material' : 'early-fail'", '机端自拒分族判据存在'],
      ['src/services/dispatcher.js', "{ type: 'color-downgrade', data: { dist: Math.round(n0.dist), threshold: config.dispatch.colorDistanceThreshold } }", '颜色降级→color-downgrade data={dist,threshold}'],
      ['src/services/dispatcher.js', "机器恢复后自动继续`, { type: 'storage-hold' })", '存储熔断 appendHistory→storage-hold'],
      ['src/services/dispatcher.js', "恢复后自动继续`, { type: 'storage-hold' })", '存储熔断滞留 updateStatus→storage-hold'],
      ['src/services/dispatch/matching.js', "appendHistory(task.recordId, noteTxt, { type: 'visual-start' })", '视觉模块工作中→visual-start'],
      ['src/services/dispatch/acceptance.js', "——队列放行`, { type: 'visual-verdict' })", '人工判定已取走→visual-verdict'],
      ['src/services/dispatch/acceptance.js', "闸保持`, { type: 'visual-verdict' })", '人工判定未取走→visual-verdict'],
      ['src/services/dispatch/acceptance.js', "取件闸自动放行`, { type: 'visual-round', data: { round: p.cautiousStreak, verdict: 'empty' } })", 'cautious 二连放行→visual-round(empty)'],
      ['src/services/dispatch/acceptance.js', "取件闸自动放行，队列继续`, { type: 'visual-round', data: { verdict: 'empty' } })", '轮询板空→visual-round(empty)'],
      ['src/services/dispatch/acceptance.js', "闸保持待复核`, { type: 'visual-round', data: { verdict: 'occupied' } })", '轮询有件→visual-round(occupied)'],
      ['src/services/dispatch/acceptance.js', "确认通过后自动开打，无需人工`, { type: 'visual-start' })", '验收启动→visual-start'],
      ['src/services/dispatch/acceptance.js', "约 1 分钟/轮）——通过后自动开打`, { type: 'visual-round', data: { round: st.grayStreak, verdict: 'cautious' } })", 'cautious 轮次→visual-round(cautious)'],
      ['src/services/dispatch/acceptance.js', "或在审批台人工裁决`, { type: 'receipt-ack', data: { via: 'escalate' } })", '滞留升级→receipt-ack(via:escalate)'],
      ['src/services/dispatch/acceptance.js', "发送取件催办`, { type: 'nudge' })", '催办→nudge'],
      ['src/services/dispatch/acceptance.js', "String(senderId || '') }, { type: 'receipt-code' })", '取件码回执→receipt-code'],
      ['src/services/reservation.js', "store.appendHistory(src.id, `被复刻为新单 ${record.id}`, { type: 'reprint-clone', data: { newId: record.id } })", '复刻血缘→reprint-clone data={newId}'],
    ];
    for (const [file, needle, why] of anchors) {
      // v176 二拆：acceptance 视觉链方法迁 visual-chain.js——锚在两文件任一命中即过
      const src = srcOf(file) + (file.includes('acceptance') ? srcOf('src/services/dispatch/visual-chain.js') : '');
      assert.ok(src.includes(needle), `${file} 缺调用点锚 [${why}]——indexOf=${src.indexOf(needle)}`);
    }
  });

  check('⑥b 文案零改动：锚条目 note 文本与裁决前逐字一致', async () => {
    const srcOf = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
    // 只加第三/四参——note 文本本身不得有任何变化（裁决铁律「文案一个字不改」）
    const unchanged = [
      ['src/services/dispatcher.js', '`⚡ 早期失败熔断：开打 ${Math.round((Date.now() - startedAt) / 60000)} 分钟内 progress=0 报错（${reasonLine}）——判定为文件级失败（切片设置/文件问题），系统主动取消`'],
      ['src/services/dispatcher.js', '`打印前机端自拒：${ecDesc.desc}——不自动重排（重试注定再败），转人工核对机器/文件`'],
      ['src/services/dispatch/matching.js', '`👁 视觉模块工作中：等待「${task.assignedPrinter}」板面清空确认（上一单取件闸）——确认通过后本单自动开打，无需人工`'],
      ['src/services/dispatch/acceptance.js', '`视觉核对判定已取走（判定人：${judgedBy || \'?\'}）——队列放行`'],
      ['src/services/dispatch/acceptance.js', '`视觉核对判定**未取走**（判定人：${judgedBy || \'?\'}）——取件回执暂缓生效，闸保持`'],
      ['src/services/dispatch/acceptance.js', '`👁 视觉模块工作中：摄像头正在确认 ${printerName} 板面是否清空（放行排队任务）——确认通过后自动开打，无需人工`'],
      // v170：原「取件确认超时自动放行…再开新件」锚随 TTL 放行退役移除（新文案走滞留升级语义）
      ['src/services/dispatch/acceptance.js', '`📣 已向上一单取件人（${holderName}）发送取件催办`'],
      ['src/services/reservation.js', '`被复刻为新单 ${record.id}`'],
    ];
    for (const [file, needle] of unchanged) {
      const src = srcOf(file);
      assert.ok(src.includes(needle), `${file} note 文本被改动了：「${needle.slice(0, 40)}…」——铁律「文案一个字不改」`);
    }
  });

  // ---------- ⑦ getQueueSnapshot 持闸单含 holdAt ----------
  check('⑦ getQueueSnapshot：持闸机排队单 holdAt=挂闸时刻，无闸单 null', async () => {
    const dispatcher = require('../src/services/dispatcher');
    // 造一个排队任务指定到打印机 p7
    const task = {
      recordId: 'R-HT-7', applicationNo: 'R-HT-7', fileName: 'hold.3mf',
      materialType: 'PLA', quantity: 1, assignedPrinter: 'HT机',
      enqueuedAt: Date.now(), isUrgent: false,
    };
    dispatcher.queue.push(task);
    // 打印机在册（机名 → id 解析链）
    const manager = require('../src/printer/manager');
    manager.printerStates['7'] = { id: '7', name: 'HT机', status: '空闲', model: 'X1C' };
    // 快照：无闸 → holdAt null
    let snap = dispatcher.getQueueSnapshot();
    let row = snap.find((x) => x.recordId === 'R-HT-7');
    assert.ok(row, '排队单在快照中');
    assert.ok('holdAt' in row, 'holdAt 字段存在（E-4）');
    assert.strictEqual(row.holdAt, null, '无闸 → null');
    // 挂闸后 → holdAt 为时间戳
    dispatcher._gateSet('7', 'R-OTHER-1');
    const holdAt0 = dispatcher.receiptHoldAt.get('7');
    assert.ok(Number.isFinite(holdAt0), '闸挂置时刻已登记');
    snap = dispatcher.getQueueSnapshot();
    row = snap.find((x) => x.recordId === 'R-HT-7');
    assert.strictEqual(row.holdAt, holdAt0, '持闸单 holdAt=receiptHoldAt');
    assert.deepStrictEqual(
      Object.keys(row),
      ['position', 'applicationNo', 'fileName', 'materialType', 'color', 'isUrgent', 'applicant', 'recordId', 'assignedPrinter', 'remaining', 'estMinutes', 'holdAt'],
      '只加 holdAt 字段不改既有字段'
    );
    // 清理
    dispatcher._gateClear('7');
    dispatcher.queue = dispatcher.queue.filter((t) => t.recordId !== 'R-HT-7');
    delete manager.printerStates['7'];
  });

  for (const [name, fn] of checks) {
    try { await fn(); console.log(`✓ ${name}`); pass++; }
    catch (err) { console.error(`✗ ${name}\n  ${err.message}`); fail++; }
  }
  console.log(`\nhistory 类型化单测: ${pass} 通过 / ${fail} 失败`);
  if (fail) process.exit(1);
}
main().catch((err) => { console.error(err); process.exit(1); });
