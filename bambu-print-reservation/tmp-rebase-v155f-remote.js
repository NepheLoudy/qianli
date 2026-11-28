// 临时（服务器端）：v155f 协议重采 P1S+X1C 空板基准（曼波确认 P1S 板面干净；
// X1C 此前增强帧人眼验证空）——走 dispatcher._snapBestView 完整生产协议
const path = require('path');
process.chdir('C:/qianli/opt/bambu-print-server');
const fs = require('fs');
const pm = require('./src/printer/manager');
const dispatcher = require('./src/services/dispatcher');
const vs = require('./src/services/visualEvidence');

function meanLuma(p) {
  return require('jimp').read(p).then((img) => {
    let sum = 0, n = 0;
    img.scan(0, 0, img.bitmap.width, img.bitmap.height, function (x, y, idx) {
      sum += 0.299 * this.bitmap.data[idx] + 0.587 * this.bitmap.data[idx + 1] + 0.114 * this.bitmap.data[idx + 2];
      n++;
    });
    return n ? sum / n : null;
  });
}

async function rebase(name) {
  const st = pm.getApiStates().find((p) => p.name === name);
  if (!st) { console.log(`${name} NO-STATE`); return; }
  let client = null;
  try { client = pm.getClient(st.id); } catch { client = null; }
  if (!client || !client.connected) { console.log(`${name} 未连接`); return; }
  const oldBase = vs.baselinePath(name);
  if (fs.existsSync(oldBase)) fs.copyFileSync(oldBase, oldBase.replace('.jpg', `.pre-v155f-20261129.jpg`));
  const snap = await dispatcher._snapBestView(st.id, name, 'rebaseline-v155f');
  if (!snap.ok) { console.log(`${name} SNAP FAIL ${snap.error}`); return; }
  const luma = await meanLuma(snap.path);
  console.log(`${name} 新基准亮度: ${luma && luma.toFixed(1)} | ${snap.path}`);
  vs.saveBaseline(name, fs.readFileSync(snap.path));
  console.log(`${name} 基准已落（旧备份 .pre-v155f-20261129）`);
  const v = await vs.analyzeBedPlate(name, snap.path);
  console.log(`${name} 复判: ${JSON.stringify({ empty: v.empty, cautious: v.cautious, note: v.note, lowBed: v.lowBed || false })}`);
}

(async () => {
  try {
    pm.ensureAllConnections && pm.ensureAllConnections();
    for (let i = 0; i < 40; i++) {
      const need = ['P1S', 'X1C'].map((n) => pm.getApiStates().find((p) => p.name === n)).filter(Boolean);
      const ok = need.filter((st) => { try { const c = pm.getClient(st.id); return c && c.connected; } catch { return false; } });
      if (ok.length >= 2) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    await rebase('P1S');
    await rebase('X1C');
  } catch (e) { console.log('ERR', e.message); }
  setTimeout(() => process.exit(0), 1500);
})();
