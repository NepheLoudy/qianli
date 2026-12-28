'use strict';
/* v229 全量校准结束后自动 G28 归零（曼波 12-28「我发现板面是不是太高了，为什么系统没有处理 z 轴」）
   12-28 H2D 全量校准（auto_cali_for_user_param.gcode）后定高拍摄构图漂偏：
   板面 19 列/171 块 vs 基准 11 列/99 块 → 空板本征假阳性「有件」→ 取件闸摘不掉/卡单。
   病根：定高拍摄是相对位移（G1 Z−40×N），全量校准把 Z 停在非标准高度——起点漂了整帧就漂；
   Bambu 报文无 Z 坐标可读 → 唯一确定性归一化=校准收尾（空板安全窗口）自动 G28 归零。 */
process.env.PRINTER_HOSTS = '';
process.env.PRINTER_ACCESS_CODES = '';
process.env.PRINTER_SERIALS = '';
process.env.PRINTER_NAMES = '';
process.env.PRINTER_MODELS = '';
process.env.PRINTER_SNAPSHOTS_DIR = require('os').tmpdir() + '/v229-nosnap';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { installVisualChain } = require('../src/services/dispatch/visual-chain');

let pass = 0, fail = 0;
const t = async (name, fn) => {
  try { await fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + '  ← ' + e.message); }
};

(async () => {
  console.log('— v229 全量校准结束后自动 G28 归零 —');
  const chainSrc = fs.readFileSync(path.join(__dirname, '../src/services/dispatch/visual-chain.js'), 'utf8');
  const dispSrc = fs.readFileSync(path.join(__dirname, '../src/services/dispatcher.js'), 'utf8');

  await t('静态锚：dispatcher finish 分支区分校准件并触发 _restoreZAfterCalibration', () => {
    const i = dispSrc.indexOf('else if (isCalibrationPrint(printer.subtaskName)) {');
    assert.ok(i > 0, 'finish 分支有校准件特判');
    const seg = dispSrc.slice(i, i + 420);
    assert.ok(seg.includes('this._restoreZAfterCalibration(printer)'), '调用归零方法');
    assert.ok(seg.includes('v229'), 'v229 注释在位');
  });

  await t('静态锚：_restoreZAfterCalibration 实现（仅 bambu / 延迟 / 静止+无在册任务门 / G28+清残留账）', () => {
    const i = chainSrc.indexOf('proto._restoreZAfterCalibration = async function');
    assert.ok(i > 0, '方法定义在位');
    const seg = chainSrc.slice(i, i + 2400);
    assert.ok(seg.includes("String((printer && printer.brand) || '') !== 'bambu'"), '仅 bambu 机执行');
    assert.ok(seg.includes('VISUAL_POST_CALI_HOME_DELAY_MS'), '延迟可调 env');
    assert.ok(seg.includes("['IDLE', 'FINISH', 'FAILED'].includes(gc)"), '静止态门');
    assert.ok(seg.includes('this.printing && this.printing.has(pid)'), '有在册任务不归零（防新任务接手时 G28）');
    assert.ok(seg.includes('this.externalBusy && this.externalBusy.has(pid)'), '有直打登记不归零');
    assert.ok(seg.includes('printerManager.homeOnPrinter(pid)'), '发 G28 归零');
    assert.ok(seg.includes('this._zResidualSet(pid, 0)'), '归零清 Z 残留账');
    assert.ok(seg.includes('校准归零'), 'plaza 留痕');
  });

  await t('非 bambu 机直接返回（不触达 homeOnPrinter）', async () => {
    const proto = {};
    installVisualChain(proto, {});
    await proto._restoreZAfterCalibration({ id: 5, name: '闪铸C5P', brand: 'flashforge' });
  });

  await t('无效 printer 入参安全返回', async () => {
    const proto = {};
    installVisualChain(proto, {});
    await proto._restoreZAfterCalibration({ id: NaN, name: 'x', brand: 'bambu' });
    await proto._restoreZAfterCalibration(null);
  });

  console.log(`\n— v229 全量校准结束后自动 G28 归零：${pass} 通过 / ${fail} 失败 —`);
  process.exit(fail ? 1 : 0);
})();
