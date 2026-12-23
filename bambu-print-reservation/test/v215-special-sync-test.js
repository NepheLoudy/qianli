/**
 * v215 特种槽同步巡检（曼波令「耗材标签状态应当与耗材存在状态同步，有发现某槽被取出
 * 就洗掉特种和标记」）：
 *   ①机端 type 空 + 新鲜报文 + 连续 2 轮 → 洗特种标记
 *   ②断链（stateStale）不洗；槽不在报文（AMS 离线）不洗；有料不洗且清计数
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');

// 隔离：manager 0 台 + 特种槽文件走临时路径（store 在 require 时读 env，须前置）
process.env.PLAZA_BITABLE_TABLE_ID = '';
process.env.PRINTER_HOSTS = '';
const TMP_STORE = path.join(os.tmpdir(), 'v215-special-slots-' + Date.now() + '.json');
process.env.PRINTER_SPECIAL_SLOTS_FILE = TMP_STORE;

const checks = [];
function check(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => { checks.push(`✓ ${name}`); })
    .catch((e) => { checks.push(`✗ ${name} — ${e.message}`); });
}

(async () => {
  const store = require('../src/services/specialSlotsStore');
  const dispatcher = require('../src/services/dispatcher');
  const printerManager = require('../src/printer/manager');

  const mkPrinter = (name, trays, stale) => {
    printerManager.printerStates['t-' + name] = {
      id: 't-' + name, name, brand: 'bambu', status: '空闲', gcodeState: 'IDLE',
      model: 'X1C', ams: trays, autoDispatch: true,
    };
    printerManager.clients['t-' + name] = { isStateStale: () => Boolean(stale), serviceHalfDead: false, lastStateAt: Date.now(), getCameraUrl: () => null };
  };

  await check('行为：新鲜报文 + type 空连续 2 轮 → 特种标记洗掉', async () => {
    store.set('同步机', ['AMS 0']);
    mkPrinter('同步机', [{ slot: 'AMS 0', type: '', colorHex: '', external: false }], false);
    await dispatcher.sweepSpecialSlotSync();
    assert.deepStrictEqual(store.get('同步机'), ['AMS 0'], '第 1 轮只确认不洗');
    await dispatcher.sweepSpecialSlotSync();
    assert.deepStrictEqual(store.get('同步机'), [], '第 2 轮洗掉');
  });

  await check('护栏①：断链机（stateStale）不判定不洗', async () => {
    store.set('断链机', ['AMS 0']);
    mkPrinter('断链机', [{ slot: 'AMS 0', type: '', colorHex: '', external: false }], true);
    await dispatcher.sweepSpecialSlotSync();
    await dispatcher.sweepSpecialSlotSync();
    assert.deepStrictEqual(store.get('断链机'), ['AMS 0'], '断链不洗配置');
  });

  await check('护栏②：槽不在报文里（AMS 离线）不洗', async () => {
    store.set('离线机', ['AMS 0']);
    mkPrinter('离线机', [{ slot: 'AMS 1', type: 'PLA', colorHex: 'F72323', external: false }], false);
    await dispatcher.sweepSpecialSlotSync();
    await dispatcher.sweepSpecialSlotSync();
    assert.deepStrictEqual(store.get('离线机'), ['AMS 0'], '缺报文≠取出');
  });

  await check('行为：槽有料 → 不洗且清确认计数', async () => {
    store.set('有料机', ['AMS 0']);
    mkPrinter('有料机', [{ slot: 'AMS 0', type: '', colorHex: '', external: false }], false);
    await dispatcher.sweepSpecialSlotSync(); // 第 1 轮空：计数 1
    printerManager.printerStates['t-有料机'].ams = [{ slot: 'AMS 0', type: 'PETG', colorHex: 'C1C1C1', external: false }]; // 料回来了
    await dispatcher.sweepSpecialSlotSync(); // 有料：清计数
    printerManager.printerStates['t-有料机'].ams = [{ slot: 'AMS 0', type: '', colorHex: '', external: false }]; // 又空
    await dispatcher.sweepSpecialSlotSync(); // 计数重新从 1 开始
    assert.deepStrictEqual(store.get('有料机'), ['AMS 0'], '计数被清，不应洗');
  });

  await check('静态锚：巡检接线 receiptTtlTimer + 双护栏词在位', () => {
    const disp = fs.readFileSync(path.join(__dirname, '../src/services/dispatcher.js'), 'utf8');
    assert.ok(disp.includes('this.sweepSpecialSlotSync()'), '巡检接线在位');
    const acc = fs.readFileSync(path.join(__dirname, '../src/services/dispatch/acceptance.js'), 'utf8');
    const at = acc.indexOf('proto.sweepSpecialSlotSync');
    const seg = acc.slice(at, at + 1600);
    assert.ok(seg.includes('stateStale') , '护栏①断链不判定');
    assert.ok(seg.includes('seen + 1 >= 2'), '护栏③连续两轮确认');
    assert.ok(seg.includes('slots.filter((s) => s !== slot)'), '洗=从清单移除该槽');
  });

  try { fs.unlinkSync(TMP_STORE); } catch { /* 清理 */ }
  console.log(`\nv215 特种槽同步巡检: ${checks.filter((c) => c.startsWith('✓')).length} 通过 / ${checks.filter((c) => c.startsWith('✗')).length} 失败 —`);
  for (const c of checks) console.log('  ' + c);
  if (checks.some((c) => c.startsWith('✗'))) process.exit(1);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
