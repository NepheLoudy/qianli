// 临时（服务器端）：孤儿 3mf+step 文件体检——能否正常解析
const path = require('path');
process.chdir('C:/qianli/opt/bambu-print-server');
const fs = require('fs');
const mf = require('./src/services/modelFeatures');

(async () => {
  try {
    const trio = [
      'C:/home/qianli/bambu-data/uploads/1795960413117-483436.3mf',
      'C:/home/qianli/bambu-data/uploads/1795960417455-608038.step',
    ];
    for (const f of trio) {
      const buf = fs.readFileSync(f);
      console.log('FILE', path.basename(f), Math.round(buf.length / 1024) + 'KB');
      if (/\.3mf$/i.test(f)) {
        try {
          const zip = new (require('adm-zip'))(buf);
          const names = zip.getEntries().map((e) => e.entryName);
          console.log('  3mf 条目数:', names.length, '| 有 plate_1.gcode:', names.includes('Metadata/plate_1.gcode'), '| 有 3dmodel:', names.some((n) => /3dmodel/i.test(n)));
          const plate = mf.parseSliceObjects(buf);
          console.log('  plate_1.json 实体:', plate.length, plate.slice(0, 4).map((o) => o.name).join(','));
          const ex = (() => { try { return require('./slicerExtract').extractFrom3mf(buf); } catch (e) { return { error: e.message }; } })();
          console.log('  内嵌参数提取:', ex && ex.params ? 'OK ' + Object.keys(ex.params).length + ' 项' : (ex && ex.error) || '无');
        } catch (e) { console.log('  3mf 解析失败:', e.message); }
      } else {
        try {
          const a = await mf.analyzeStep(buf, path.basename(f));
          console.log('  step 分析:', a && a.ok ? 'OK bbox ' + JSON.stringify(a.bbox || {}).slice(0, 60) : 'fail ' + ((a && a.reason) || '?'));
        } catch (e) { console.log('  step 分析异常:', e.message); }
      }
    }
  } catch (e) { console.log('ERR', e.message); }
  setTimeout(() => process.exit(0), 800);
})();
