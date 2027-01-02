// ============================================================
// 模型单自动切片（2026-10-18 曼波令「模型勾选了份数就要自动排版」+ P0 切片桥接）
//
// 链路：需求链路单（stl/step）在**分发时刻**按审批勾选的引擎参数自动切片：
//   勾选 → processRules（含材料特性策略）→ 参数档 → Orca CLI（--copies N 盘内排布）
//   → 已切片 3mf → 上传开打。份数语义在此从「串行续打」变为「盘内多件」（一次成型）。
//
// 兼容性（能力矩阵 + 档位解析）：只对拓竹机型；机型 → machine 档、材料 → filament 档
// （统一 @BBL X1C 系，2026-10-18 实机实测 P1S 机器 + X1C 档可切）；无档机型诚实报错。
// 回读校验：产物内嵌参数与引擎参数比对（paramFit v2），拟合度随分发日志输出。
// 复现性：产物按「单号-份数-源文件 mtime/size」缓存，重试不重切。
// ============================================================

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const processRules = require('./processRules');
const paramFit = require('./paramFit');
const slicerExtract = require('./slicerExtract');
const modelOrient = require('./modelOrient');
const orientationPolicyStore = require('./orientationPolicyStore');
const { capabilitiesFor } = require('../printer/capabilities');

const SLICE_DIR = process.env.AUTO_SLICE_DIR || path.join(os.tmpdir(), 'bambu-auto-slices');
const BRIDGE = path.join(__dirname, '..', '..', 'scripts', 'slice-with-engine.js');
const MAX_COPIES = 50; // 单盘份数上限（Orca 自动排布；超过手动切）
const SLICE_TIMEOUT_MS = Number(process.env.AUTO_SLICE_TIMEOUT_MS) > 0
  ? Number(process.env.AUTO_SLICE_TIMEOUT_MS)
  : 10 * 60 * 1000; // 环境变量可缩短：超时路径测试用（v158b）

/** 异步跑切片桥（2026-10-18：**不可用 spawnSync**——分发锁内同步阻塞会让 MQTT 状态处理/
 *  网页请求全部卡死分钟级）
 *  v158b P1 修复（runBridge 超时孤儿进程）：桥内再拉 PowerShell 调 Orca CLI，Windows 上
 *  child.kill() 只杀 node 直子，Orca 成孤儿继续吃 CPU 十分钟级——超时分支改走
 *  taskkill /T /F 整树强杀；非 win32 保持 kill（POSIX 进程组语义下够用） */
function runBridge(args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { windowsHide: true });
    let out = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (process.platform === 'win32' && child.pid) {
          // taskkill 自身退出也可能卡（极端情况），不 await 它——桥 node 死后 PowerShell
          // 失去父进程，整树由 taskkill /T 一并收割；taskkill 意外不可用时兜底单杀
          const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
          killer.on('error', () => { try { child.kill(); } catch { /* 已退出 */ } });
        } else {
          child.kill();
        }
      } catch { /* 已退出 */ }
    }, SLICE_TIMEOUT_MS);
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('error', (err) => { clearTimeout(timer); resolve({ status: -1, out, stderr: stderr + err.message, timedOut }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ status: code, out, stderr, timedOut }); });
  });
}

/** 机型 → 切片桥档位（2026-10-18 档名实核；H2C 无官方档 → H2D 兼容降级并明示） */
const PROFILE_RULES = [
  { match: /H2D|H2S/i, machine: 'Bambu Lab H2D 0.4 nozzle', process: '0.20mm Standard @BBL H2D' },
  // H2C（README 已记录 Orca 2.4.2 未带该机器档）：按 H2D 兼容档切片——同家族运动/挤出结构，
  // 差异（腔体/喷头配置）在产物回读与人工审批里兜底；诚实标注不静默
  { match: /H2C/i, machine: 'Bambu Lab H2D 0.4 nozzle', process: '0.20mm Standard @BBL H2D', note: 'Orca 2.4.2 无 H2C 机器档——按 H2D 兼容档切片，尺寸/挤' },
  { match: /X1/i, machine: 'Bambu Lab X1 Carbon 0.4 nozzle', process: '0.20mm Standard @BBL X1C' },
  { match: /P1/i, machine: 'Bambu Lab P1S 0.4 nozzle', process: '0.20mm Standard @BBL X1C' },
  { match: /A1/i, machine: 'Bambu Lab A1 0.4 nozzle', process: '0.20mm Standard @BBL A1' },
];

// v187（曼波令「自切片产物通吃所有机型」）：闪铸档接入——Orca 2.4.2 自带 Flashforge vendor 档
// （2026-12-19 小电脑实测：AD5M Pro/C5P 机器档、0.20 process、PETG-CF 料档齐全，切片产出
// 含 Metadata/plate_1.gcode 且 M190/M109 温度正确）。登记串 AD5M Pro→Adventurer 5M Pro、
// Creator 5 Pro→Creator 5 Pro（capabilities 已把 A5P/C5P 归 flashforge）。
const FF_PROFILE_RULES = [
  // A5P = Adventurer 5M Pro（机队登记串 AD5M Pro）；C5P = Creator 5 Pro
  { match: /5M\s*PRO|A5P|AD5M/i, machine: 'Flashforge Adventurer 5M Pro 0.4 Nozzle', process: '0.20mm Standard @Flashforge AD5M Pro 0.4 Nozzle' },
  { match: /CREATOR\s*5\s*PRO|C5P/i, machine: 'Flashforge Creator 5 Pro 0.4 nozzle', process: '0.20mm Standard @FF C5' },
  // Creator 5（非 Pro）兜底：同 0.4 档族
  { match: /CREATOR\s*5|C5\b/i, machine: 'Flashforge Creator 5 0.4 nozzle', process: '0.20mm Standard @FF C5' },
  // Adventurer 5M（非 Pro）兜底
  { match: /5M|AD5M/i, machine: 'Flashforge Adventurer 5M 0.4 Nozzle', process: '0.20mm Standard @Flashforge AD5M 0.4 Nozzle' },
];

/** 材料 → 耗材档（统一 @BBL X1C 系，机器档由桥做兼容降级） */
const MATERIAL_PROFILES = {
  PLA: 'Bambu PLA Basic @BBL X1C',
  'PLA-CF': 'Bambu PLA-CF @BBL X1C',
  PETG: 'Bambu PETG Basic @BBL X1C',
  'PETG-CF': 'Bambu PETG-CF @BBL X1C',
  ABS: 'Bambu ABS @BBL X1C',
  ASA: 'Bambu ASA @BBL X1C',
  TPU: 'Bambu TPU 95A @BBL X1C',
  PC: 'Bambu PC @BBL X1C',
  PA: 'Bambu PA-CF @BBL X1C',
  'PA-CF': 'Bambu PA-CF @BBL X1C',
};

// v187：闪铸耗材档（Flashforge vendor 目录，2026-12-19 生产机实测档名——**不照 BBL 表
// 推断同名族**，该批推理曾造出两个不存在的档名致切片必败）。实测存在的通用档：
// Flashforge PLA Basic / PLA Pro / PLA Matte / PLA Metal / PLA Galaxy / PLA Luminous /
// PLA Color Change / PLA-CF / PETG Basic / PETG Pro / PETG Transparent / PETG-CF /
// ABS Basic / ASA Basic / Generic TPU / PA-CF @FF C5P / ASA-CF @FF C5P。
// ⚠ 无通用档的材料（如 PC 只有 FlashForge PC @FF G4/G4P 机后缀档）不进表——
// 落到 v161 CF 纪律分支诚实抛错，不静默回落基材档。
const FF_MATERIAL_PROFILES = {
  PLA: 'Flashforge PLA Basic',
  'PLA-CF': 'Flashforge PLA-CF', // 实测：通用档存在（无 @G3U/@AD5X 机后缀那批才是专用档）
  PETG: 'Flashforge PETG Basic',
  'PETG-CF': 'Flashforge PETG-CF',
  ABS: 'Flashforge ABS Basic',
  ASA: 'Flashforge ASA Basic',
  TPU: 'Flashforge Generic TPU',
  PA: 'Flashforge PA @FF G4', // 实测 PA 通用档不存在（只有 PA @FF G4 机后缀档）——用 PA 专属档而非 CF 档
  'PA-CF': 'Flashforge PA-CF @FF C5P',
  // null = 「该材料在闪铸侧有档但无本机型通用档」——显式占位防回落 PLA 档（出单核查 P1-1 延伸）：
  // PC 只有 FlashForge PC @FF G4/G4P **0.6 nozzle** 档（0.4 机型不适用），静默按 PLA 档切
  // = 用 220/55 打该 250/85 的件=打废。null 触发 normalizeMaterial 诚实抛错（点名材料+去向）。
  PC: null,
};

function normalizeMaterial(materialType, brand) {
  const isFf = brand === 'flashforge';
  const table = isFf ? FF_MATERIAL_PROFILES : MATERIAL_PROFILES;
  const raw = String(materialType || 'PLA').toUpperCase().replace(/\s+/g, '');
  const base = raw.split(/[+＋/、,，]/)[0] || 'PLA';
  // v187：null 占位=该材料有档但无本机型通用档——诚实抛错，绝不静默回落基材档
  // （PC 只有 0.6 喷嘴档，按 PLA 档切=用 220/55 打该 250/85 的件=打废）
  if (Object.prototype.hasOwnProperty.call(table, base) && table[base] === null) {
    throw new Error(
      `材料「${base}」在${isFf ? '闪铸' : '拓竹'}侧无适配本机型的通用切片档` +
      `（PC 仅 FlashForge 0.6 喷嘴档，本机 0.4 不适用）——请预先切好 gcode 提交，勿按基材档自动切片`
    );
  }
  if (table[base]) return { key: base, profile: table[base], note: '' };
  // v161（P1S 打废实案）：-CF 是碳纤维增强材料（硬化喷嘴专用+独立参数档），
  // 不再剥 CF 回落基材档切片——那是给 CF 件打普通料参数，直接打废。
  // 未知 -CF 材料=无独立档，诚实抛错走人工预切片，不静默降级。
  // v187：闪铸侧 Flashforge PETG-CF 等有独立档（table 命中即返回，走不到这），
  // 未知 CF 变体同样抛错不降级。
  if (/(^|[-_])CF([-_]|$)/.test(base)) {
    throw new Error(`材料「${base}」无独立切片档（碳纤维增强需专用参数）——请预先切好 gcode 提交，勿按基材档自动切片`);
  }
  const stripped = base.replace(/-CF$/, '');
  if (stripped !== base && table[stripped]) {
    return { key: stripped, profile: table[stripped], note: `材料 ${base} 无独立档，按 ${stripped} 基材档切片` };
  }
  return { key: 'PLA', profile: table.PLA, note: `材料「${materialType || '(空)'}」未匹配，按 PLA 档切片` };
}

/** 机型/材料 → 档位组（v187 起拓竹+闪铸双支持；未知机型诚实抛错）
 *  返回 vendor（切片桥 profiles 子目录 BBL|Flashforge）与 bedType（闪铸不注拓竹板名，
 *  避免 0500-8051 板型错配族）——sliceModel 透传给桥。 */
function resolveSliceProfiles(model, materialType) {
  const caps = capabilitiesFor(model);
  const brand = caps.brand || 'bambu';
  const m = String(model || '').toUpperCase();
  if (brand === 'flashforge') {
    const hit = FF_PROFILE_RULES.find((r) => r.match.test(m));
    if (!hit) throw new Error(`闪铸机型「${model}」没有对应的 Orca 机器档（自动切片暂不支持该型号）`);
    const mat = normalizeMaterial(materialType, 'flashforge');
    return {
      machine: hit.machine, process: hit.process, filament: mat.profile,
      vendor: 'Flashforge', bedType: '', // 闪铸固件按 gcode 内 M140/M190 温度，不注 Orca 板型名
      notes: [hit.note || '', mat.note].filter(Boolean),
    };
  }
  const hit = PROFILE_RULES.find((r) => r.match.test(m));
  if (!hit) throw new Error(`机型「${model}」没有对应的 Orca 机器档（自动切片暂不支持）`);
  const mat = normalizeMaterial(materialType, 'bambu');
  return {
    machine: hit.machine, process: hit.process, filament: mat.profile,
    vendor: 'BBL', bedType: hit.bedType || 'Textured PEI Plate',
    notes: [hit.note || '', mat.note].filter(Boolean),
  };
}

function clampCopies(quantity) {
  return Math.max(1, Math.min(MAX_COPIES, Math.floor(Number(quantity) || 1)));
}

/**
 * 解析模型 → 自动摆向 → 临时 STL（Orca CLI 对 CAD 格式支持不稳，统一走网格）。
 * 摆向规则（2026-10-19 曼波实锤补全 directionStrategy）：
 *   · 用户放置过（placement 四元数）→ 按用户朝向烘焙，不再自动改向；
 *   · directionStrategy=keep → 保持原朝向；
 *   · 其余（auto/avoid-z-load）→ 24 轴向搜索接触/支撑最优摆向；
 *   · 原始 STL 且无需改向 → 直接复用源文件，不无谓重写。
 * @returns {{path:string, orientation:object|null}}
 */
async function prepareModelPath(sourcePath, fileName, params = {}, placement = null, policy = null) {
  let parsed;
  if (/\.3mf$/i.test(fileName || '')) {
    // v64 工程 3mf 自解析分支：无 plate gcode 的工程件（Bambu Studio/MakerWorld 保存）
    // 从 3D/Objects 跨文件解出合并网格走摆向——切片直通产物不会进本链（直通单参数内嵌直发）
    const eng = require('../utils/engine3mf').parseEngineering3mf(fs.readFileSync(sourcePath));
    if (!eng.ok) throw new Error(`工程 3mf 解析失败：${eng.error || eng.reason}${eng.parts ? `（工程含 ${eng.parts} 个实体，复杂装配请预先切片后提交）` : ''}`);
    parsed = eng.mesh;
  } else if (/\.(step|stp)$/i.test(fileName || '')) {
    parsed = await require('../utils/stepMesh').parseCadToParsed(fs.readFileSync(sourcePath), fileName);
    if (parsed.error) throw new Error(`STEP 解析失败：${parsed.error}`);
    // 审查修复（v62）：摆向搜索前补三角数防线（48→24 候选 × 全顶点变换 × 逐面法线，
    // 复杂 CAD 网格化后无护栏会占死分发线程分钟级）
    if (Number(parsed.triangles) > 600 * 1000) throw new Error(`STEP 网格 ${parsed.triangles} 面片超过切片上限 600000——请在 CAD 里降低细分精度导出`);
  } else if (/\.stl$/i.test(fileName || '')) {
    parsed = require('./modelFeatures').parseStl(fs.readFileSync(sourcePath));
    if (parsed.error) throw new Error(`STL 解析失败：${parsed.error}`);
  } else {
    return { path: sourcePath, orientation: null }; // obj 等格式直通（由桥自行处理）
  }
  let orientation;
  if (Array.isArray(placement) && placement.length === 4) {
    parsed = modelOrient.applyQuaternion(parsed, placement);
    orientation = { changed: true, placement: true, note: '按用户放置朝向切片（尊重手动摆向）' };
  } else {
    orientation = modelOrient.chooseOrientation(parsed, { strategy: params.directionStrategy, policy });
    if (orientation.changed) parsed = modelOrient.applyOrientation(parsed, orientation);
  }
  if (/\.stl$/i.test(fileName || '') && !orientation.changed) {
    return { path: sourcePath, orientation };
  }  const normalized = modelOrient.normalize(parsed);
  fs.mkdirSync(SLICE_DIR, { recursive: true });
  const out = path.join(SLICE_DIR, `oriented-${Date.now()}-${Math.round(Math.random() * 1e6)}.stl`);
  modelOrient.writeBinaryStl(normalized, out);
  return { path: out, orientation };
}

/** 产物元信息：盘内 object 数（= 份数）+ 内嵌切片参数提取 */
function inspectOutput(outPath) {
  const AdmZip = require('adm-zip');
  const buf = fs.readFileSync(outPath);
  const zip = new AdmZip(buf);
  const si = zip.getEntry('Metadata/slice_info.config');
  // v241（C 域审查 B）：解压闸对齐 slicerExtract（8MB）——v240b 只补了闪铸直通链，
  // 损坏/伪造 3mf 高压缩比声明条目在此全量解压进内存打爆进程
  const siOk = si && Number((si.header && si.header.size) || 0) <= 8 * 1024 * 1024;
  const objects = siOk ? (si.getData().toString('utf8').match(/<object[^>]*/g) || []).length : 0;
  let extraction = null;
  try { extraction = slicerExtract.extractFrom3mf(buf); } catch { /* 提取失败不阻塞分发 */ }
  return { objects, extraction };
}

/**
 * 切片一次（模型单自动切片核心）。份数 = 盘内件数（Orca 原生排布）。
 * @returns {{ok, outPath, copies, objects, fit, profiles, log}}
 */
async function sliceModel({ sourcePath, fileName, model, materialType, selection, params, quantity, outDir, placement = null }) {
  const profiles = resolveSliceProfiles(model, materialType);
  const applied = params ? { params, blocked: false, errors: [] } : processRules.applyRules(selection || {}, { material: materialType || '' });
  if (applied.blocked) throw new Error(`勾选存在硬冲突，无法自动切片：${(applied.errors || []).join('；')}`);
  const copies = clampCopies(quantity);
  const dir = outDir || SLICE_DIR;
  fs.mkdirSync(dir, { recursive: true });
  const outPath = path.join(dir, `${Date.now()}-${Math.round(Math.random() * 1e6)}.gcode.3mf`);
  // 摆向策略：审批快照里显式携带优先，其次已采纳的学习策略，最后冷启动启发式
  const activePolicy = (applied.params && applied.params.orientationPolicy) || orientationPolicyStore.getActive();
  const prepared = await prepareModelPath(sourcePath, fileName, applied.params || {}, placement, activePolicy);
  if (prepared.orientation && prepared.orientation.note) profiles.notes.push(prepared.orientation.note);
  const args = [BRIDGE, prepared.path, outPath,
    '--machine', profiles.machine,
    '--process', profiles.process,
    '--filament', profiles.filament,
    '--vendor', profiles.vendor || 'BBL', // v187：profiles 子目录按品牌（BBL|Flashforge）
    '--bed-type', profiles.bedType != null ? profiles.bedType : 'Textured PEI Plate', // 闪铸传空串跳过注入
    '--params', JSON.stringify(applied.params || {}),
    '--copies', String(copies)];
  let r;
  try {
    r = await runBridge(args);
  } finally {
    if (prepared.path !== sourcePath) { try { fs.unlinkSync(prepared.path); } catch { /* 已不存在 */ } }
  }
  const log = `${r.out}${r.stderr}`.trim();
  // v158b P1 修复：超时/失败分支清半截产物——桥被强杀/非零退出时 Orca 可能已落了
  // 半截 gcode.3mf（export 中断件），躺在切片目录会被误当有效产物（此前只成功后清）
  let objects = 0;
  let extraction = null;
  try {
    if (r.timedOut) throw new Error(`自动切片超时（${Math.round(SLICE_TIMEOUT_MS / 60000)} 分钟）`);
    if (!fs.existsSync(outPath) || fs.statSync(outPath).size === 0) {
      throw new Error(`自动切片失败（桥退出 ${r.status}）：${log.split('\n').slice(-3).join(' | ') || '无输出'}`);
    }
    ({ objects, extraction } = inspectOutput(outPath));
    // 件数核对（2026-10-18 审查）：产物 object 数必须等于请求份数——排布失败时
    // Orca 可能只打 1 件，静默放行会让「4 份单」实际只出 1 件。读不出 object 数
    // （老切片器/异常产物）才降级放行，由回读拟合与人工预览兜底
    if (objects > 0 && objects !== copies) {
      throw new Error(`自动切片排布核对失败：请求 ${copies} 件/盘，产物只有 ${objects} 件（切片器未正确复制排盘）——请人工切片后上传 gcode.3mf`);
    }
  } catch (err) {
    try { fs.unlinkSync(outPath); } catch { /* 本就不存在 */ }
    throw err;
  }
  const fit = extraction && extraction.params ? paramFit.compare(applied.params || {}, extraction.params) : null;
  // 切片预估时长/申报耗材量（2026-10-27 特征标签批：打印完成后作 sliceStats 标签回填）
  const estMinutes = extraction && extraction.estMinutes > 0 ? extraction.estMinutes : null;
  const filamentGrams = extraction && Array.isArray(extraction.filaments)
    ? Math.round(extraction.filaments.reduce((a, f) => a + (Number(f.usedG) || 0), 0) * 10) / 10
    : null;
  return { ok: true, outPath, copies, objects, fit, profiles, orientation: prepared.orientation, estMinutes, filamentGrams, log };
}

/** 分发链入口：按任务份数切片（盘内多件），产物缓存（同单同份数同源文件同参数复用，重试不重切） */
async function ensureSliced(task, printer) {
  const copies = clampCopies((Number(task.remaining) || 0) + 1);
  // 审批快照优先（2026-10-18 审查）：规则库演进不应改变已审批单的切片口径；
  // 老单无快照才现算规则。快照参数同时进缓存签名——参数一变缓存自然失效
  let params = task.processParams || null;
  if (!params) {
    // 审查修复（v62）：回退路径补 feat 派生——带 feat.* 条件的学习规则（候选规则引用
    // 孔数/悬垂等）在无快照老单上此前静默失效（applyRules 没拿到 feat 字典）
    const feat = require('./featureDerive').deriveFeatures(task.spatial || [], task.modelFeatures || null, task.selection || {});
    const applied = processRules.applyRules(task.selection || {}, { material: task.materialType || '', feat });
    if (applied.blocked) throw new Error(`勾选存在硬冲突，无法自动切片：${(applied.errors || []).join('；')}`);
    params = applied.params;
  }
  const signature = crypto.createHash('md5')
    .update(JSON.stringify({
      model: printer.model,
      material: task.materialType || '',
      selection: task.selection || {},
      params: params || {},
      placement: task.placement || null,
      orient: 'v3', // 摆向算法版本——v62 修复镜像候选（48→24 正当旋转），旧缓存全失效
      policy: ((params && params.orientationPolicy) || orientationPolicyStore.getActive() || {}).version || 'cold-start',
      bridge: fs.statSync(BRIDGE).mtimeMs, // 切片桥脚本 mtime——桥升级后旧产物不再复用（审查修复 v62）
    }))
    .digest('hex')
    .slice(0, 10);
  fs.mkdirSync(SLICE_DIR, { recursive: true });
  const cachePath = path.join(SLICE_DIR, `${task.recordId}-x${copies}-${signature}.gcode.3mf`);
  const metaPath = cachePath + '.meta.json';
  const stat = fs.statSync(task.filePath);
  if (fs.existsSync(cachePath) && fs.existsSync(metaPath)) {
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      if (meta.sourceMtimeMs === stat.mtimeMs && meta.sourceSize === stat.size
        && meta.copies === copies && meta.signature === signature) {
        console.log(`[自动切片] ${task.recordId} 复用缓存（${meta.copies} 件/盘，${meta.objects} object）`);
        return {
          buffer: fs.readFileSync(cachePath), copies: meta.copies, objects: meta.objects,
          fit: meta.fit, orientation: meta.orientation || null,
          estMinutes: meta.estMinutes || null, filamentGrams: meta.filamentGrams || null,
        };
      }
    } catch { /* 缓存损坏 → 重切 */ }
  }
  const result = await sliceModel({
    sourcePath: task.filePath,
    fileName: task.fileName,
    model: printer.model,
    materialType: task.materialType,
    selection: task.selection || {},
    params,
    quantity: copies,
    outDir: SLICE_DIR,
    placement: task.placement || null,
  });
  fs.copyFileSync(result.outPath, cachePath);
  fs.writeFileSync(metaPath, JSON.stringify({
    savedAt: new Date().toISOString(),
    copies: result.copies,
    objects: result.objects,
    fit: result.fit,
    orientation: result.orientation || null, // 实际生效摆向（自举标签源，2026-10-27 特征标签批）
    estMinutes: result.estMinutes || null,
    filamentGrams: result.filamentGrams || null,
    signature,
    machine: printer.model,
    materialType: task.materialType || '',
    sourceMtimeMs: stat.mtimeMs,
    sourceSize: stat.size,
  }, null, 2));
  try { fs.unlinkSync(result.outPath); } catch { /* 已不存在 */ }
  return {
    buffer: fs.readFileSync(cachePath), copies: result.copies, objects: result.objects,
    fit: result.fit, orientation: result.orientation || null,
    estMinutes: result.estMinutes || null, filamentGrams: result.filamentGrams || null,
  };
}

// ============================================================
// 切片缓存维护（v158b P2-1：SLICE_DIR 只进不出，长跑数月盘满）
// 产物按「单号-份数-签名」缓存（重试不重切），但**没有任何过期回收**——分发成功后
// 缓存已失去复用价值（单终态），失败重试窗口也只有分钟级。此处提供超龄清理：
//   · 依据 meta.json.savedAt（无 meta/损坏按文件 mtime）判超龄；
//   · .gcode.3mf 与 .meta.json 成对清（孤儿 meta 一并扫掉，非本对形态的文件跳过）；
//   · index.js 的挂接留给主会话收编——本模块只导出，不自动调度。
// ============================================================

/** 默认缓存保留期：7 天（重试窗口分钟级，7 天绰绰有余；分发成功/单终态后即失效） */
const SLICE_CACHE_MAX_AGE_MS = 7 * 24 * 3600 * 1000;

/** 清理 SLICE_DIR 超龄缓存产物（幂等，目录不存在/为空返回零）
 * @param {number} [maxAgeMs] 超龄阈值（默认 7 天）
 * @returns {{removed:number, skipped:number}} removed=删掉的文件数（3mf+meta 都计），skipped=保留数 */
function cleanupStaleSliceCache(maxAgeMs = SLICE_CACHE_MAX_AGE_MS) {
  const cutoff = Date.now() - Math.max(0, Number(maxAgeMs) || SLICE_CACHE_MAX_AGE_MS);
  let removed = 0;
  let skipped = 0;
  let entries;
  try {
    entries = fs.readdirSync(SLICE_DIR);
  } catch {
    return { removed, skipped }; // 目录不存在（从未切过片）→ 无事可做
  }
  const ageOf = (p, meta) => {
    if (meta && Number.isFinite(meta.savedAtMs)) return meta.savedAtMs;
    if (meta && meta.savedAt) { const t = Date.parse(meta.savedAt); if (Number.isFinite(t)) return t; }
    try { return fs.statSync(p).mtimeMs; } catch { return Infinity; } // stat 失败按未超龄跳过（fail-safe 不误删）
  };
  for (const name of entries) {
    const p = path.join(SLICE_DIR, name);
    let stat;
    try { stat = fs.statSync(p); } catch { continue; }
    if (stat.isDirectory()) { skipped++; continue; } // preview/ 等子目录不碰（另有口径）
    if (!/\.gcode\.3mf$/i.test(name) && !/\.meta\.json$/i.test(name)) { skipped++; continue; }
    let meta = null;
    if (/\.meta\.json$/i.test(name)) {
      try {
        const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
        const t = Date.parse(raw.savedAt || '');
        meta = { savedAtMs: Number.isFinite(t) ? t : null, savedAt: raw.savedAt || null };
      } catch { meta = null; } // 损坏 meta → 按 mtime 兜底
    }
    if (ageOf(p, meta) < cutoff) {
      try { fs.unlinkSync(p); removed++; } catch { skipped++; } // 删不掉（占用等）跳过下轮再试
    } else {
      skipped++;
    }
  }
  return { removed, skipped };
}

module.exports = { sliceModel, ensureSliced, resolveSliceProfiles, normalizeMaterial, clampCopies, MAX_COPIES, SLICE_DIR, cleanupStaleSliceCache, SLICE_CACHE_MAX_AGE_MS, _runBridge: runBridge };
