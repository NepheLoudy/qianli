// 临时（服务器端）：三合一——探针2终态 + 队列状态 + P1S 空闲态 MQTT 灯控复验（on→拍→off→拍）
const path = require('path');
process.chdir('C:/qianli/opt/bambu-print-server');
const pm = require('./src/printer/manager');
const cs = require('./src/services/cameraSnapshots');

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

async function lumaSnap(st, client, tag) {
  const s = await cs.snapshot({ name: st.name, host: st.host, accessCode: st.accessCode, camera: st.camera, brand: st.brand }, `${tag}-${Date.now().toString(36)}`, client);
  if (!s.ok) return { luma: null, err: s.error };
  return { luma: await meanLuma(s.path), path: s.path };
}

(async () => {
  try {
    // 1) 队列快照
    const d = JSON.parse(require('fs').readFileSync('C:/home/qianli/bambu-data/reservations.json', 'utf8'));
    for (const r of d.records.filter((x) => ['排队中', '打印中'].includes(x.status))) {
      console.log('QUEUE', r.id, r.status, r.printer || '-', r.fileName.slice(0, 14));
    }
    pm.ensureAllConnections && pm.ensureAllConnections();
    for (let i = 0; i < 30; i++) {
      const st = pm.getApiStates().find((p) => p.name === 'P1S');
      const c = st && (() => { try { return pm.getClient(st.id); } catch { return null; } })();
      if (st && c && c.connected) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    const st = pm.getApiStates().find((p) => p.name === 'P1S');
    const client = st && (() => { try { return pm.getClient(st.id); } catch { return null; } })();
    if (!st || !client || !client.connected) { console.log('P1S 未连接'); process.exit(0); }
    console.log('P1S 打印态:', st.gcodeState || '?', 'lights:', JSON.stringify(st.lights));

    // 2) 关灯基线帧
    await client.lightControl(false, 'chamber_light');
    await new Promise((r) => setTimeout(r, 4000));
    const off = await lumaSnap(st, client, 'p1s-l-off');
    console.log('P1S 关灯帧:', off.luma && off.luma.toFixed(1), off.path || off.err);

    // 3) 开灯帧（空闲态 MQTT 灯控）
    await client.lightControl(true, 'chamber_light');
    await new Promise((r) => setTimeout(r, 2500));
    const cur = pm.getApiStates().find((p) => p.name === 'P1S');
    const on = await lumaSnap(st, client, 'p1s-l-on');
    console.log('P1S 开灯帧:', on.luma && on.luma.toFixed(1), '| 回执:', JSON.stringify(cur.lights), on.path || on.err);

    // 4) 收尾关灯
    await client.lightControl(false, 'chamber_light');
    console.log('P1S 已关灯收尾');
  } catch (e) { console.log('ERR', e.message); }
  setTimeout(() => process.exit(0), 1500);
})();
