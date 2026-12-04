// D 线路由拆分（2026-12-05 G 工位）：index.js 与各路由组共用的辅助——单一来源，
// 禁止在路由文件里复制第二份（历史事故：/available 曾被 /:id 遮蔽，辅助漂移是同类回退源）。
// 注意：本文件被 require 时机在 config 之后（dotenv 已加载），服务模块顶层读 env 不受影响。
const fs = require('fs');

const printerManager = require('../printer/manager');

// 机队档案查找（printers 路由组 + index.js 留守的 WS upgrade 鉴权共用）
function findApiPrinter(id) {
  return printerManager.getApiStates().find((p) => p.id === id) || null;
}

// ---------- 切片预览缓存族（原 index.js 审批台切片预览批，2026-10-18 P0） ----------
// 解析切片产物内嵌 gcode（3mf 的 Metadata/plate_1.gcode / 闪铸单 .gcode），按 Z 层
// 抽出挤出路徑供前端画截面视图；解析结果按文件 mtime+size 缓存（最多 6 份）。
const slicePreviewCache = new Map();
function readGcodeFromRecord(rec) {
  const buf = fs.readFileSync(rec.filePath);
  // 解压炸弹/超大文件护栏：单层预览不需要整份 GB 级 gcode 进内存
  if (/\.gcode$/i.test(rec.fileName || '')) return buf.length <= 128 * 1024 * 1024 ? buf.toString('utf8') : null;
  if (/\.3mf$/i.test(rec.fileName || '')) {
    const AdmZipMod = require('adm-zip');
    const zip = new AdmZipMod(buf);
    const entry = zip.getEntry('Metadata/plate_1.gcode');
    if (!entry || Number((entry.header && entry.header.size) || 0) > 128 * 1024 * 1024) return null;
    return entry.getData().toString('utf8');
  }
  return null;
}
function getSliceLayers(rec) {
  if (!rec || rec.fileCleaned || !rec.filePath) return null;
  const stat = fs.statSync(rec.filePath);
  const key = `${rec.id}:${stat.mtimeMs}:${stat.size}`;
  if (slicePreviewCache.has(key)) return slicePreviewCache.get(key);
  const text = readGcodeFromRecord(rec);
  if (!text) return null;
  const { parseGcodeLayers, compactLayers } = require('../services/gcodeLayers');
  const layers = compactLayers(parseGcodeLayers(text));
  while (slicePreviewCache.size >= 6) slicePreviewCache.delete(slicePreviewCache.keys().next().value);
  slicePreviewCache.set(key, layers);
  return layers;
}

module.exports = { findApiPrinter, getSliceLayers, readGcodeFromRecord };
