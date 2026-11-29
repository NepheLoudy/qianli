// 临时（服务器端）：X1C 空闲态灯-相机决定性实验——
// 现状（灯物理亮，曼波目击）→ 拍帧 A → MQTT 关灯 → 拍帧 B → 对比 → 按协议重采基准 → 收尾关灯（常闭策略）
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
    return n ? sum / n : null;
  });
}

async function snapNow(st, client, tag) {
  const s = await cs.snapshot({ name: st.name, host: st.host, accessCode: st.accessCode, camera: st.camera, brand: st.brand }, `${tag}-${Date.now().toString(36)}`, client);
  if (!s.ok) return { luma: null, err: s.error, path: null };
  return { luma: await meanLuma(s.path), path: s.path };
}

(async () => {
  try {
    pm.ensureAllConnections && pm.ensureAllConnections();
    let st = null, client = null;
    for (let i = 0; i < 30; i++) {
      st = pm.getApiStates().find((p) => p.name === 'X1C');
      client = st && (() => { try { return pm.getClient(st.id); } catch { return null; } })();
      if (st && client && client.connected) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    if (!st || !client || !client.connected) { console.log('X1C 未连接'); process.exit(0); }
    console.log('X1C 打印态:', st.gcodeState || '?', '| 回执 lights:', JSON.stringify(st.lights), '|', new Date().toISOString());

    // A：现状帧（灯物理亮）
    const a = await snapNow(st, client, 'idle-lightA');
    console.log('A 现状帧（灯亮）:', a.luma && a.luma.toFixed(1), a.path || a.err);

    // MQTT 关灯
    await client.lightControl(false, 'chamber_light');
    await new Promise((r) => setTimeout(r, 3500));
    const curOff = pm.getApiStates().find((p) => p.name === 'X1C');
    const b = await snapNow(st, client, 'idle-lightB');
    console.log('B MQTT关灯后:', b.luma && b.luma.toFixed(1), '| 回执:', JSON.stringify(curOff.lights), b.path || b.err);

    // 判定：A vs B 差值
    if (a.luma != null && b.luma != null) {
      const delta = a.luma - b.luma;
      console.log('DELTA(A-B):', delta.toFixed(1), delta > 15 ? '→ 空闲态相机看得见灯光！打印态恒暗=打印态特性' : '→ 相机仍无感（曝光补偿压光）');
    }

    // 按产线协议重采空闲态基准（_snapWithLight 同款时序：开灯 1.5s 拍）
    const oldBase = vs.baselinePath('X1C');
    if (fs.existsSync(oldBase)) fs.copyFileSync(oldBase, oldBase.replace('.jpg', `.printstate-20261129.jpg`));
    await client.lightControl(true, 'chamber_light');
    await new Promise((r) => setTimeout(r, 1500));
    const nb = await snapNow(st, client, 'rebaseline-idle');
    await client.lightControl(false, 'chamber_light');
    if (nb.luma != null) {
      vs.saveBaseline('X1C', fs.readFileSync(nb.path));
      console.log('空闲态基准已落:', nb.luma.toFixed(1), '| 旧打印态基准备份 .printstate-20261129');
      const v = await vs.analyzeBedPlate('X1C', nb.path);
      console.log('新基准复判:', JSON.stringify({ empty: v.empty, cautious: v.cautious, lowBed: v.lowBed || false, note: v.note }));
    } else { console.log('重采失败', nb.err); }
    console.log('已按常闭策略收尾关灯');
  } catch (e) { console.log('ERR', e.message); }
  setTimeout(() => process.exit(0), 1500);
})();
