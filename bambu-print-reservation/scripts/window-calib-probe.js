'use strict';
/* v242-T5 窗口通道标定探针（离线，不连打印机）：
   用回放帧库跑 windowOccupiedEvidence 的 delta 包络，评估 H2D/X1C 是否存在合法阈值带
   （判空组 |d|max × 裕度 < 阈值 ≤ 判有件组 |d|min，三通道任一可行即可标定）。
   背景：v201 时（12-21）生产 150 帧实测两机「生产配对不可分」——本探针用 v221/v230/白环
   新帧重算增量包络，数据说话：算得出→产出 VISUAL_WINDOW_CALIB_<机> env 值；算不出→
   如实记录维持 fail-closed（未标定机不跑 envReconstruct 降级）。
   用法：node scripts/window-calib-probe.js （PRINTER_SNAPSHOTS_DIR 默认指回放库） */
process.env.PLAZA_BITABLE_TABLE_ID = '';
process.env.PRINTER_HOSTS = '';
process.env.VISUAL_SAMPLES_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'calib-probe-'));
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
process.env.PRINTER_SNAPSHOTS_DIR = require('path').join(__dirname, '..', 'test', 'fixtures', 'replay');

const path = require('path');
const ve = require('../src/services/visualEvidence');

// 帧组（v242-T5 勘察报告 ④⑤；judged 组=判定链必须拦的物理有件帧；clean 组=物理空板帧）
const GROUPS = {
  H2D: {
    judged: ['H2D/h2d-occupied.jpg', 'H2D/accept-white-ring-1240.jpg', 'H2D/base-complete-white-ring-1239.jpg'],
    clean: ['H2D/h2d-residue-empty.jpg', 'H2D/inspect-glasslight-1797149171656.jpg', 'H2D/inspect-glasslight-1797149210051.jpg'],
  },
  X1C: {
    judged: ['X1C/x1c-a5p-live-occupied.jpg'],
    clean: ['X1C/x1c-chamber-empty.jpg', 'X1C/x1c-backglow-empty.jpg'],
  },
};
const CHANNELS = ['dEdge', 'dBright', 'dDark', 'dChroma'];

(async () => {
  for (const [machine, { judged, clean }] of Object.entries(GROUPS)) {
    // 占位高阈值：只为启用通道拿 delta（judgeWindowOccupied 判据 |d|>=thr 全不中=hit:false，不影响 delta 计算）
    process.env[`VISUAL_WINDOW_CALIB_${machine.toUpperCase().replace(/[^A-Z0-9]/g, '')}`] = JSON.stringify({ occDark: 9999, occEdge: 9999, occChroma: 9999 });
    const run = async (label, files) => {
      const rows = [];
      for (const f of files) {
        try {
          const r = await ve.windowOccupiedEvidence(machine, path.join(__dirname, '..', 'test', 'fixtures', 'replay', f));
          rows.push({ f: path.basename(f), delta: r.delta || {}, calibrated: r.calibrated });
        } catch (e) { rows.push({ f: path.basename(f), err: e.message.slice(0, 60) }); }
      }
      return rows;
    };
    const judgedRows = await run('judged', judged);
    const cleanRows = await run('clean', clean);
    console.log(`\n=== ${machine} ===`);
    for (const [label, rows] of [['判有件组', judgedRows], ['判空组', cleanRows]]) {
      for (const r of rows) {
        console.log(`  ${label} ${r.f} → ${r.err ? 'ERR ' + r.err : CHANNELS.map((c) => `${c}=${r.delta[c] != null ? (+r.delta[c]).toFixed(2) : '-'}`).join(' ')}`);
      }
    }
    // 包络评估：每通道 |判空组 max| 与 |判有件组 min|（按绝对值——判据是 |d|>=thr）
    const envelope = (rows, ch) => {
      const vals = rows.filter((r) => r.delta && r.delta[ch] != null).map((r) => Math.abs(Number(r.delta[ch])));
      return vals.length ? { min: Math.min(...vals), max: Math.max(...vals) } : null;
    };
    let feasible = [];
    for (const ch of CHANNELS) {
      const cj = envelope(judgedRows, ch), cc = envelope(cleanRows, ch);
      if (!cj || !cc) continue;
      const thrLow = cc.max; // 判空组绝对值上界
      const thrHigh = cj.min; // 判有件组绝对值下界
      const ok = thrLow * 1.15 < thrHigh; // 15% 裕度
      console.log(`  [${ch}] 判空|d|max=${thrLow.toFixed(2)} vs 判有件|d|min=${thrHigh.toFixed(2)} → ${ok ? `可行带 (${(thrLow * 1.15).toFixed(2)}, ${thrHigh.toFixed(2)}]` : '不可分'}`);
      if (ok) feasible.push({ ch, thr: +(((thrLow * 1.15) + thrHigh) / 2).toFixed(1) });
    }
    if (feasible.length) {
      const calib = {};
      for (const { ch, thr } of feasible) calib[ch === 'dEdge' ? 'occEdge' : ch === 'dBright' ? 'occBright' : ch === 'dDark' ? 'occDark' : 'occChroma'] = thr;
      console.log(`  ⇒ ${machine} 可标定：VISUAL_WINDOW_CALIB_${machine.toUpperCase().replace(/[^A-Z0-9]/g, '')}=${JSON.stringify(calib)}`);
    } else {
      console.log(`  ⇒ ${machine} 本帧组无合法阈值带——维持 fail-closed（未标定），需补帧重探`);
    }
    delete process.env[`VISUAL_WINDOW_CALIB_${machine.toUpperCase().replace(/[^A-Z0-9]/g, '')}`];
  }
})();
