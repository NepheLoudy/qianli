// 临时分析工具（轮 2 设计输入）：H2D 透光帧 vs 基准帧的逐行差异带分布
// 产出：每 5% 高度带的差异像素占比——定位透光差异的真实行带 → 决定差分链裁剪窗
const path = require('path');
const Jimp = require('jimp');
const DIR = path.join(__dirname, 'H2D');

(async () => {
  const base = await Jimp.read(path.join(DIR, 'standard-empty.jpg'));
  for (const f of ['inspect-glasslight-1797149171656.jpg', 'inspect-glasslight-1797149210051.jpg']) {
    const cur = await Jimp.read(path.join(DIR, f));
    if (cur.bitmap.width !== base.bitmap.width) cur.resize(base.bitmap.width, base.bitmap.height);
    const W = base.bitmap.width, H = base.bitmap.height;
    const bd = base.bitmap.data, cd = cur.bitmap.data;
    const bands = new Array(20).fill(0); // 20 带 ×5%
    const bandTot = new Array(20).fill(0);
    const TOL = 25;
    for (let y = 0; y < H; y++) {
      const band = Math.min(19, Math.floor((y / H) * 20));
      for (let x = 0; x < W; x += 2) {
        const p = (y * W + x) * 4;
        const bg = (bd[p] + bd[p + 1] + bd[p + 2]) / 3;
        const cg = (cd[p] + cd[p + 1] + cd[p + 2]) / 3;
        bandTot[band]++;
        if (Math.abs(bg - cg) > TOL) bands[band]++;
      }
    }
    console.log(`\n${f}（每 5% 高度带的差异像素占比）：`);
    bands.forEach((d, i) => {
      const pct = bandTot[i] ? ((d / bandTot[i]) * 100).toFixed(1) : '0';
      const bar = '█'.repeat(Math.round(+pct / 4));
      console.log(`  ${String(i * 5).padStart(2)}-${String(i * 5 + 5).padStart(2)}% ${pct.padStart(5)}% ${bar}`);
    });
  }
})();
