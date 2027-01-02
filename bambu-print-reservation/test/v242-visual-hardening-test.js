'use strict';
/* v242 视觉安全收口批（B 域审查 P1-C/P1-1/P1-4 + v219 T3 热块判别器 + 曼波裁决 T6）
   T1 门态护栏补齐：确认链/external 放行链（此前只有复查链+发单验收链——visual-pose-test 22 断言已覆盖四链，本文件补行为级）
   T2 互证补两档：diff 灰区→本征判空降级灰区（黑中小件盲区）；窗口通道命中→window-hit 强否决
   T3 热块板内/板缘判别器：fineObjectScan 补 bboxPx+plateOverlap；板内维持 veto、板缘位移转升板复审
   T4 白环两帧入回放矩阵（回放器 20/22 已验）
   T6 兜底顺延档：HOLD_AUTO_RELEASE_RECHECK=1 时摘闸前试拍判定，判有件顺延一档（默认关） */
process.env.PLAZA_BITABLE_TABLE_ID = '';
process.env.PRINTER_HOSTS = '';
process.env.API_TOKEN = 'v242-test-token';
const os = require('os');
const fs = require('fs');
const path = require('path');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'v242-'));
process.env.AUTH_STORE_FILE = path.join(TMP, 'auth.json');

const assert = require('assert');
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { const r = fn(); if (r && typeof r.then === 'function') throw new Error('异步断言请用 tAsync'); pass++; console.log(`✓ ${name}`); }
  catch (err) { fail++; console.error(`✗ ${name} — ${err.message}`); }
};
const tAsync = async (name, fn) => {
  try { await fn(); pass++; console.log(`✓ ${name}`); }
  catch (err) { fail++; console.error(`✗ ${name} — ${err.message}`); }
};

console.log('— v242 视觉安全收口批 —');

t('T2 静态锚：互证补两档在位（window-hit 强否决 + diff 灰区降级）', () => {
  const src = read('src/services/visualEvidence.js');
  const at = src.indexOf('const intrinsic =');
  const seg = src.slice(at, at + 9000);
  assert.ok(seg.includes("veto: 'window-hit'"), 'window-hit 否决出口');
  assert.ok(seg.includes('本征判空与基准差分灰区不一致'), '灰区降级出口');
  assert.ok(seg.indexOf('window-hit') < seg.indexOf('本征判空与基准差分灰区不一致'), '强否决先于灰区降级（优先级）');
  assert.ok(seg.includes('降级灰区转二连/人工'), '灰区降级语义文案');
});

t('T3 静态锚：fineObjectScan 补 plateOverlap + 消费端板内/板缘分支', () => {
  const src = read('src/services/visualEvidence.js');
  assert.ok(src.includes('plateOverlap = +(inter / Math.max(1, bboxPx.w * bboxPx.h)).toFixed(2)'), '求交计算在位');
  assert.ok(src.includes("normalizedWindow(bp)") && src.includes('pixelWindow(nwin, cur.W, cur.H)'), '板窗换算走档案（不依赖 calib）');
  assert.ok(src.includes("veto = onPlate ? 'fine-object' : 'fine-object-plate-shift'"), '板内/板缘 veto 分流');
  assert.ok(src.includes('if (!onPlate) lowBed = true;'), '位移形态带 lowBed 走升板复审');
  assert.ok(src.includes('VISUAL_FINE_OBJ_PLATE_OVERLAP'), '阈值 env 可配');
});

t('T6 静态锚：兜底顺延档在位（env 默认关 + 判有件顺延 + 计时锚重置）', () => {
  const src = read('src/services/dispatch/acceptance.js');
  const i = src.indexOf('proto.sweepReceiptHoldTtl');
  const seg = src.slice(i, i + 5200);
  assert.ok(seg.includes("String(process.env.HOLD_AUTO_RELEASE_RECHECK || '') === '1'"), 'env 开关默认关');
  assert.ok(seg.includes('recheckOccupied = !!(rv && rv.empty === false)'), '判有件才顺延（判空/灰区不拦）');
  assert.ok(seg.includes('this.receiptHoldAt.set(pid, now)'), '顺延=计时锚重置');
  assert.ok(seg.includes('兜底顺延'), '顺延留痕文案');
  assert.ok(read('src/services/dispatcher.js').includes('Promise.resolve(this.sweepReceiptHoldTtl()).catch'), '定时器侧 async rejection 接住（dispatcher.js）');
});

t('T1 行为级：确认链门态护栏（doorOpen=true 不判定不直放进复查队列）', () => {
  // 静态行为锚：确认链守卫段在 snap.ok 分支内、hasBaseline 判定之前（先守卫后判定）
  const src = read('src/services/dispatch/acceptance.js');
  const guardAt = src.indexOf('确认链门态护栏');
  const snapOkAt = src.indexOf('if (snap.ok) {', 0);
  const baselineAt = src.indexOf('hasBaseline(printerName)', guardAt);
  assert.ok(guardAt > snapOkAt, '守卫在 snap.ok 分支内');
  assert.ok(baselineAt > guardAt, '守卫先于判定链');
  assert.ok(src.includes('确认链门态护栏') && src.includes('external 放行链门态护栏'), '两新链守卫文案在位');
});

(async () => {
  await tAsync('T6 行为：recheck 开启 + 复拍判有件 → 顺延（闸保持+计时锚重置）', async () => {
    const { installAcceptance } = require('../src/services/dispatch/acceptance');
    const proto = {};
    installAcceptance(proto, { storeSafe: (fn) => { try { fn(); } catch { /* ignore */ } }, notifyUserDm: () => {} });
    const released = [];
    const now = Date.now();
    const self = {
      receiptHold: new Map([[5, 'R20270103-009']]),
      receiptHoldAt: new Map([[5, now - 600000]]),
      releaseHold: (pid) => { released.push(pid); return { recordId: 'x' }; },
      _holdEscalate: new Map(),
      _snapBestView: async () => ({ ok: true, path: '/tmp/fake.jpg' }), // stub 拍照成功
    };
    const pm = require('../src/printer/manager');
    const origStates = pm.getApiStates;
    pm.getApiStates = () => [{ id: 5, name: '闪铸C5P' }];
    const cam = require('../src/services/cameraHealth');
    const origIsDead = cam.isDead;
    cam.isDead = () => true; // 相机 dead（兜底武装前提）
    const ve = require('../src/services/visualEvidence');
    const origAnalyze = ve.analyzeBedPlate;
    ve.analyzeBedPlate = async () => ({ empty: false, note: 'stub-occupied' }); // 复拍判有件
    const origHasBase = ve.hasBaseline;
    ve.hasBaseline = () => true;
    const plaza = require('../src/services/plaza');
    const origPlaza = plaza.append;
    const plazaEv = [];
    plaza.append = (e) => plazaEv.push(e);
    process.env.HOLD_AUTO_RELEASE_MS_C5P = '300000';
    process.env.HOLD_AUTO_RELEASE_RECHECK = '1';
    try {
      await proto.sweepReceiptHoldTtl.call(self);
    } finally {
      pm.getApiStates = origStates; cam.isDead = origIsDead;
      ve.analyzeBedPlate = origAnalyze; ve.hasBaseline = origHasBase;
      plaza.append = origPlaza;
      delete process.env.HOLD_AUTO_RELEASE_MS_C5P; delete process.env.HOLD_AUTO_RELEASE_RECHECK;
    }
    assert.deepStrictEqual(released, [], '复拍判有件 → 不放行');
    assert.ok(self.receiptHold.has(5), '闸保持');
    const newAt = self.receiptHoldAt.get(5);
    assert.ok(Math.abs(newAt - now) < 5000, `计时锚重置=顺延一档（got ${newAt} vs now ${now}）`);
    assert.ok(plazaEv.some((e) => e.event === '兜底顺延'), 'plaza 留痕');
  });

  await tAsync('T6 行为：recheck 开启 + 复拍判空/拍不到 → 照常放行（真 dead 语义不拖工期）', async () => {
    const { installAcceptance } = require('../src/services/dispatch/acceptance');
    const proto = {};
    installAcceptance(proto, { storeSafe: (fn) => { try { fn(); } catch { /* ignore */ } }, notifyUserDm: () => {} });
    const released = [];
    const self = {
      receiptHold: new Map([[5, 'R20270103-010']]),
      receiptHoldAt: new Map([[5, Date.now() - 600000]]),
      releaseHold: (pid) => { released.push(pid); return { recordId: 'x' }; },
      _holdEscalate: new Map(),
      _snapBestView: async () => ({ ok: false, error: 'stub-dead' }), // 拍不到
    };
    const pm = require('../src/printer/manager');
    const origStates = pm.getApiStates;
    pm.getApiStates = () => [{ id: 5, name: '闪铸C5P' }];
    const cam = require('../src/services/cameraHealth');
    const origIsDead = cam.isDead;
    cam.isDead = () => true;
    const plaza = require('../src/services/plaza');
    const origPlaza = plaza.append;
    plaza.append = () => {};
    process.env.HOLD_AUTO_RELEASE_MS_C5P = '300000';
    process.env.HOLD_AUTO_RELEASE_RECHECK = '1';
    try {
      await proto.sweepReceiptHoldTtl.call(self);
    } finally {
      pm.getApiStates = origStates; cam.isDead = origIsDead; plaza.append = origPlaza;
      delete process.env.HOLD_AUTO_RELEASE_MS_C5P; delete process.env.HOLD_AUTO_RELEASE_RECHECK;
    }
    assert.deepStrictEqual(released, [5], '拍不到 → 维持放行（真 dead 语义；releaseHold stub 不清 Map，闸态以 released 为准）');
  });

  await tAsync('T6 默认关：env 未设时 recheck 分支不进（C5P 现状零开销）', async () => {
    const { installAcceptance } = require('../src/services/dispatch/acceptance');
    const proto = {};
    installAcceptance(proto, { storeSafe: (fn) => { try { fn(); } catch { /* ignore */ } }, notifyUserDm: () => {} });
    let snapCalled = 0;
    const self = {
      receiptHold: new Map([[5, 'R20270103-011']]),
      receiptHoldAt: new Map([[5, Date.now() - 600000]]),
      releaseHold: () => ({ recordId: 'x' }),
      _holdEscalate: new Map(),
      _snapBestView: async () => { snapCalled++; return { ok: true, path: '/x' }; },
    };
    const pm = require('../src/printer/manager');
    const origStates = pm.getApiStates;
    pm.getApiStates = () => [{ id: 5, name: '闪铸C5P' }];
    const cam = require('../src/services/cameraHealth');
    const origIsDead = cam.isDead;
    cam.isDead = () => true;
    process.env.HOLD_AUTO_RELEASE_MS_C5P = '300000';
    delete process.env.HOLD_AUTO_RELEASE_RECHECK;
    try {
      await proto.sweepReceiptHoldTtl.call(self);
    } finally {
      pm.getApiStates = origStates; cam.isDead = origIsDead;
      delete process.env.HOLD_AUTO_RELEASE_MS_C5P;
    }
    assert.strictEqual(snapCalled, 0, '默认关=不试拍零开销');
  });

  console.log(`\n— v242 视觉安全收口批：${pass} 通过 / ${fail} 失败 —`);
  process.exit(fail > 0 ? 1 : 0);
})();
