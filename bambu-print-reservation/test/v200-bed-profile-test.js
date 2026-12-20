'use strict';
/* v200 板位档案单测——床位几何比对 + 闸语义（默认关 / 偏离封锁 / 无档案不干预） */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');

const bp = require('../src/services/bedProfile');
const ve = require('../src/services/visualEvidence');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra ? '  ← ' + extra : '')); }
};

// 用独立快照目录做隔离测试（不碰生产目录）
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'v200-bedprofile-'));
process.env.PRINTER_SNAPSHOTS_DIR = tmp;
const M = 'TEST机';

// ---- 档案写入/读取 ----
const bed = { cols: 20, rows: 12, minR: 4, maxR: 8, minC: 5, maxC: 13, blocks: 25, size: 24 };
const written = bp.writeBedProfile(M, bed, { source: 'unit' });
ok('writeBedProfile 落盘并返回档案', written && written.bed.blocks === 25);
ok('readBedProfile 读回一致', (() => { const r = bp.readBedProfile(M); return r && r.bed.cx === written.bed.cx; })());
ok('hasBedProfile 命中', bp.hasBedProfile(M));
ok('未标定的机 hasBedProfile=false', bp.hasBedProfile('不存在机') === false);
ok('readBedProfile 对未标定机返回 null', bp.readBedProfile('不存在机') === null);

// 归一化几何：cx = (5+13)/2/20 = 0.45；w = 9/20 = 0.45；cy = (4+8)/2/12 = 0.5；h = 5/12
ok('归一化中心 cx 正确', Math.abs(written.bed.cx - 0.45) < 1e-6, String(written.bed.cx));
ok('归一化尺寸 w 正确', Math.abs(written.bed.w - 0.45) < 1e-6, String(written.bed.w));

// ---- 比对判据 ----
const same = bp.compareBedPosition(written, bed, M);
ok('同位置 → ok', same.ok === true, JSON.stringify(same));

// 中心偏移 1 块（在容差 2 内）
const near = { ...bed, minC: 4, maxC: 12 };
const nearCmp = bp.compareBedPosition(written, near, M);
ok('中心偏移 1 块 → 仍在容差内', nearCmp.ok === true, JSON.stringify(nearCmp));

// 中心偏移 5 块 → 超容差
const far = { ...bed, minC: 0, maxC: 8 };
const farCmp = bp.compareBedPosition(written, far, M);
ok('中心偏移 5 块 → 判不可比', farCmp.ok === false && farCmp.reason === 'center-drift', JSON.stringify(farCmp));

// 尺寸比超限
const big = { ...bed, minR: 2, maxR: 10, blocks: 45 };
const bigCmp = bp.compareBedPosition(written, big, M);
ok('尺寸比超限 → 判不可比', bigCmp.ok === false && bigCmp.reason === 'size-drift', JSON.stringify(bigCmp));

// 网格不一致
const gridCmp = bp.compareBedPosition(written, { ...bed, cols: 21 }, M);
ok('网格尺寸不一致 → grid-mismatch', gridCmp.ok === false && gridCmp.reason === 'grid-mismatch');

// 无档案
const noCmp = bp.compareBedPosition(null, bed, M);
ok('无档案 → no-profile', noCmp.ok === false && noCmp.reason === 'no-profile');

// ---- 逐机容差覆盖 ----
process.env.VISUAL_BEDPOS_TOL_BLOCKS_TEST = '6';
ok('逐机容差 env 覆盖生效', bp.tolerancesFor(M).center === 6, JSON.stringify(bp.tolerancesFor(M)));
ok('其他机不受影响', bp.tolerancesFor('别的机').center === 2);
delete process.env.VISUAL_BEDPOS_TOL_BLOCKS_TEST;

// ---- 闸语义 ----
delete process.env.VISUAL_BEDPOS_GATE_TEST;
let g = ve.bedPosGate(M, bed);
ok('闸默认关 → 不封锁判空', g.blocksEmpty === false && g.reason === 'gate-off', JSON.stringify(g));

process.env.VISUAL_BEDPOS_GATE_TEST = '1';
g = ve.bedPosGate(M, bed);
ok('开闸 + 位置一致 → 不封锁', g.blocksEmpty === false && g.reason === 'match', JSON.stringify(g));

g = ve.bedPosGate(M, far);
ok('开闸 + 位置偏离 → 封锁判空', g.blocksEmpty === true && g.reason === 'center-drift', JSON.stringify(g));

g = ve.bedPosGate(M, null);
ok('开闸 + 几何不可得 → 封锁判空', g.blocksEmpty === true && g.reason === 'no-bedpos', JSON.stringify(g));

g = ve.bedPosGate('未标定的机', bed);
ok('无档案 → 不封锁（未标定≠板动了）', g.blocksEmpty === false && g.reason === 'no-profile', JSON.stringify(g));
delete process.env.VISUAL_BEDPOS_GATE_TEST;

// ---- 单向不变量（异源评审 P1-2）：闸只封锁判空，绝不把「判有件」改写 ----
{
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'visualEvidence.js'), 'utf8');
  const intrinsicGate = src.match(/if \(intrinsicBedGate\.blocksEmpty[^)]*\)/);
  ok('本征路径闸有条件判据存在', Boolean(intrinsicGate), intrinsicGate ? intrinsicGate[0] : '未找到');
  ok('本征路径闸只作用于 empty===true（不降级判有件）',
    Boolean(intrinsicGate) && /intrinsicBedGate\.blocksEmpty && intrinsic\.empty === true/.test(src),
    '须为 blocksEmpty && intrinsic.empty === true');
  const diffGate = src.match(/if \(bedGate\.blocksEmpty[^)]*\)/);
  ok('差分路径闸只作用于 empty===true',
    Boolean(diffGate) && /bedGate\.blocksEmpty && empty === true/.test(src),
    diffGate ? diffGate[0] : '未找到');
}

// ---- 板面定位失败时 lowBed 必须为 true（异源评审 P1-1：fail-safe 不丢） ----
{
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'visualEvidence.js'), 'utf8');
  ok('定位失败分支显式置 lowBed=true（升板复审 fail-safe 保留）',
    /curBedPos = loc\.bedPos;[\s\S]{0,600}?\} else \{[\s\S]{0,600}?lowBed = true;/.test(src),
    '须有 else { lowBed = true; }');
}

// ---- 清理 ----
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* 忽略 */ }

console.log(`\n— v200 板位档案：${pass} 通过 / ${fail} 失败 —`);
process.exit(fail ? 1 : 0);
