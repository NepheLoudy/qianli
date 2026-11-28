// 临时（服务器端）：全机拍照体检——逐机带灯抓帧 + 基准照亮度对比（v155d 门限预演）
const path = require('path');
process.chdir('C:/qianli/opt/bambu-print-server');
const fs = require('fs');
const pm = require('./src/printer/manager');
const cs = require('./src/services/cameraSnapshots');
const vs = require('./src/services/visualEvidence');

function meanLuma(p) {
  return require('jimp').read(p).then((img) => {
    let sum = 0, n = 0;
    img.scan(0, 0, img.bitmap.width, img.bitmap.height, function (x, y, idx) {
      sum += 0.299 * this.bitmap.data[idx] + 0.587 * this.bitmap.data[idx + 1] + 0.114 * this.bitmap.data[idx + 2];
      n++;
    });
    return { luma: n ? sum / n : null, w: img.bitmap.width, h: img.bitmap.height };
  }).catch(() => ({ luma: null, w: 0, h: 0 }));
}

(async () => {
  try {
    pm.ensureAllConnections && pm.ensureAllConnections();
    // 等全部连接就绪（最长 40s）
    for (let i = 0; i < 40; i++) {
      const sts = pm.getApiStates();
      const connected = sts.filter((p) => { try { return pm.getClient(p.id) && pm.getClient(p.id).connected; } catch { return false; } });
      if (sts.length === 0 || connected.length >= 4) break; // 拓竹 4 台即够（闪铸可能离线）
      await new Promise((r) => setTimeout(r, 1000));
    }
    const sts = pm.getApiStates();
    console.log('在册', sts.length, '台');
    const report = [];
    for (const st of sts) {
      let client = null;
      try { client = pm.getClient(st.id); } catch { client = null; }
      const row = { name: st.name, brand: st.brand || '?', connected: !!(client && client.connected) };
      // 带灯抓帧（拓竹走 lightControl；闪铸无灯控直拍）
      if (row.connected && (st.brand === 'bambu')) {
        try { await pm.lightControlOnPrinter(st.id, true, 'chamber_light'); await new Promise((r) => setTimeout(r, 1500)); } catch { /* 无灯照拍 */ }
      }
      const snap = await cs.snapshot({ name: st.name, host: st.host, accessCode: st.accessCode, camera: st.camera, brand: st.brand }, `audit-${Date.now().toString(36)}`, client);
      if (row.connected && (st.brand === 'bambu')) { try { await pm.lightControlOnPrinter(st.id, false, 'chamber_light'); } catch { /* 忽略 */ } }
      row.snapOk = snap.ok;
      row.snapErr = snap.ok ? null : snap.error;
      if (snap.ok) {
        const m = await meanLuma(snap.path);
        row.snapFile = snap.path;
        row.luma = m.luma != null ? +m.luma.toFixed(1) : null;
        row.size = `${m.w}x${m.h}`;
      }
      // 基准照
      if (vs.hasBaseline(st.name)) {
        const bp = vs.baselinePath(st.name);
        const bm = await meanLuma(bp);
        row.baseLuma = bm.luma != null ? +bm.luma.toFixed(1) : null;
        row.baseSize = `${bm.w}x${bm.h}`;
        row.v155dLimit = row.baseLuma != null ? +Math.max(30, row.baseLuma * 0.55).toFixed(1) : null;
        row.ratioOk = row.luma != null && row.v155dLimit != null ? row.luma >= row.v155dLimit : null;
      } else { row.base = '无基准'; }
      report.push(row);
      console.log(JSON.stringify(row));
    }
  } catch (e) { console.log('ERR', e.message); }
  setTimeout(() => process.exit(0), 1500);
})();
