// 提交域：3D 工况标注/工况摘要/切片件锁定/特种槽/色板/CAD 配对/提交通道
// v176 前端拆分：自 index.html 内联块迁出（纯全局作用域、加载顺序=原相对顺序，
// 函数互调语义不变；顶层 let/const 已转 var 保证跨文件可见）
// ---------- 参数中文名表（列表参数快照渲染用；学习链路 UI 已于 v56 退役） ----------

var PARAM_LABELS = { layerHeight: '层高', wallLoops: '墙数', topShellLayers: '顶面层', bottomShellLayers: '底面层', infillDensity: '填充%', infillPattern: '填充图案', speedProfile: '速度档', supportType: '支撑', supportThresholdAngle: '支撑阈值°', supportDensity: '支撑密度%', seamPosition: '接缝', directionStrategy: '朝向策略', ironing: '熨烫', brim: '裙边', brimWidth: '裙边mm', xyHoleComp: '孔补偿', xyContourComp: '轮廓补偿', temperatureDelta: '热床Δ°', nozzleTempDelta: '喷嘴Δ°' };

// ---------- 3D 工况标注（v56 自训练工坊迁入：载荷/支撑/受弯/接触面/外观面） ----------
// shape: point=点标注 / axis2=两面交线受弯轴线 / support_region=支撑标注（悬垂检出）/
//        axis_region=面区域统一逻辑（受压区/接触面/外观面）/ circle=识别孔口环确认
var SPATIAL_TOOLS = [
  { id: 'support_need', label: '🔴 悬空需支撑', color: '#e74c3c', shape: 'support_region' },
  { id: 'bending_zone', label: '🟠 受弯轴线', color: '#e67e22', shape: 'axis2' },
  { id: 'hole_rim', label: '🟡 通孔标注', color: '#f1c40f', shape: 'circle' },
  { id: 'load', label: '📥 载荷标注', color: '#2980b9', shape: 'load' },
  { id: 'compression_zone', label: '🔵 受压区', color: '#3b7dd8', shape: 'axis_region' },
  { id: 'contact_surface', label: '🟣 接触面', color: '#8e44ad', shape: 'axis_region' },
  { id: 'appearance_face', label: '🟢 外观面', color: '#27ae60', shape: 'axis_region' },
  { id: 'pin', label: '⚪ 自由标注', color: '#7f8c8d', shape: 'point' },
];
var ANNOTATOR = null;
var currentTool = SPATIAL_TOOLS[0].id;

function initAnnotatorTools() {
  const row = $('toolRow');
  row.innerHTML = SPATIAL_TOOLS.filter((t) => t.shape !== 'circle').map((t) => {
    const suffix = t.shape === 'axis2' ? '（两面交线）' : t.shape === 'support_region' ? '（点面染悬垂）' : t.shape === 'axis_region' ? '（选面染实体）' : '';
    return `<button class="mini toolBtn" data-tool="${t.id}" data-color="${t.color}" style="border-color:${t.color};color:${t.color}" onclick="pickTool('${t.id}')">${t.label}${suffix}</button>`;
  }).join('');
  pickTool(SPATIAL_TOOLS[0].id);
}
function pickTool(id) {
  currentTool = id;
  if (ANNOTATOR) ANNOTATOR.setTool(id);
  const ltr = document.getElementById('loadTypeRow');
  if (ltr) ltr.style.display = id === 'load' ? 'block' : 'none'; // 载荷工况选择器仅载荷工具激活时展开
  document.querySelectorAll('.toolBtn').forEach((b) => {
    const on = b.dataset.tool === id;
    b.style.background = on ? b.dataset.color : '#eef2f6';
    b.style.color = on ? '#fff' : b.dataset.color;
  });
}
var LOAD_TYPE_LABEL = { compression: '受压', tension: '受拉', shear: '剪切', bending: '弯曲', torsion: '扭转', contact: '滚压接触' };
var NATURE_LABEL = { static: '静载', fatigue: '动载疲劳', impact: '冲击', vibration: '振动' };
var MAG_LABEL = { light: '轻载', medium: '中载', heavy: '重载' };
function dominantAxis(dir) {
  const abs = dir.map((v) => Math.abs(v));
  const i = abs[0] >= abs[1] && abs[0] >= abs[2] ? 0 : abs[1] >= abs[2] ? 1 : 2;
  return ['X', 'Y', 'Z'][i];
}
function spatialLabel(a) {
  const t = SPATIAL_TOOLS.find((x) => x.id === a.tool) || { label: a.tool };
  if (a.type === 'load') return `${t.label}·${LOAD_TYPE_LABEL[a.loadType] || a.loadType}载荷` +
    `${a.loadNature && NATURE_LABEL[a.loadNature] ? '·' + NATURE_LABEL[a.loadNature] : ''}` +
    `${a.loadMagnitude && MAG_LABEL[a.loadMagnitude] ? '·' + MAG_LABEL[a.loadMagnitude] : ''}` +
    ` @ (${a.pos.join(', ')})（${dominantAxis([-a.dir[0], -a.dir[1], -a.dir[2]])} 向）`;
  if (a.type === 'survey') return `${t.label}：全模型悬垂 ${a.faces.length} 面`;
  if (a.type === 'axis') return `${t.label}：(${a.a.join(', ')}) → (${a.b.join(', ')})`;
  if (a.type === 'circle') return `${t.label}：r${a.r}mm @ (${a.c.join(', ')})`;
  if (a.type === 'region' && a.supportFaces) return `${t.label}：悬垂 ${a.supportFaces.length} / 共 ${a.faces.length} 面染色${a.shift ? '（含同特征）' : ''}`;
  if (a.type === 'region') return `${t.label}：${a.faces.length} 面染色`;
  return `${t.label} @ (${a.pos.join(', ')})${a.note ? ' — ' + a.note : ''}`;
}
function updateLoadBtnColor() {
  const btn = document.querySelector('.toolBtn[data-tool=load]');
  if (!btn) return;
  const c = { compression: '#3b7dd8', tension: '#e74c3c', shear: '#e67e22', bending: '#8e44ad', torsion: '#27ae60', contact: '#f39c12' }[$('loadTypeSel').value] || '#2980b9';
  btn.style.background = c;
  btn.style.borderColor = c;
}
/** 载荷箭头 → 隐藏工况勾选组（load_*）联动：载荷工况不再手勾，由 3D 标注驱动，
 *  与训练工坊同一套折算口径（同一条拟合链进 applyRules）。
 *  工况界限重整（2026-10-15 曼波令）：全部空间工具的联动都在此——
 *    load 箭头 → load_*（覆盖语义：该组完全由标注驱动）
 *    appearance_face → 外观件（只增不减，不夺用户手勾）
 *    hole_rim → 通孔补偿（同上）
 *    support_need → 重悬空（同上）
 *    bending_zone → load_type 受弯（受弯轴线的空间表达并入载荷类型）
 */
function syncLoadsToSelection() {
  const anns = ANNOTATOR ? ANNOTATOR.getAnnotations() : [];
  const loads = anns.filter((a) => a.type === 'load');
  const dirs = new Set(), types = new Set();
  for (const L of loads) {
    dirs.add(dominantAxis([-L.dir[0], -L.dir[1], -L.dir[2]])); // 力压入面 = -法向 → 受力方向取主轴
    types.add(L.loadType);
  }
  // 受弯轴线标注 → 载荷类型并入「受弯」
  if (anns.some((a) => a.tool === 'bending_zone')) types.add('bending');
  const sync = (fieldId, values) => {
    document.querySelectorAll('.opt[data-field=' + fieldId + ']').forEach((label) => {
      const on = values.includes(label.dataset.opt);
      label.querySelector('input').checked = on;
      label.classList.toggle('on', on);
    });
  };
  /** 只增不减联动：标注存在→勾上；不存在不动（不夺用户手勾） */
  const syncAdd = (fieldId, opt) => {
    document.querySelectorAll('.opt[data-field=' + fieldId + ']').forEach((label) => {
      if (label.dataset.opt !== opt) return;
      label.querySelector('input').checked = true;
      label.classList.add('on');
    });
  };
  sync('load_direction', [...dirs]);
  sync('load_type', [...types]);
  if (loads.length) {
    sync('load_nature', [...new Set(loads.map((L) => L.loadNature).filter(Boolean))]);
    const mags = loads.map((L) => L.loadMagnitude).filter(Boolean);
    sync('load_magnitude', mags.length ? [mags[0]] : []);
  }
  // 空间标注 → 属性类勾选的只增联动（工况界限重整：能在 3D 标的都自动带出勾选）
  if (anns.some((a) => a.tool === 'appearance_face')) syncAdd('appearance', '__bool_on');
  // 孔标注 → 通孔补偿（2026-10-16 轴向拆分）：标注层不带轴向细分，默认勾 Z 向（竖直孔为常见孔位）；
  // 水平孔请在 XY 向项手动补勾（或等几何体检按孔口法向自动判别）
  if (anns.some((a) => a.tool === 'hole_rim')) syncAdd('hole_comp_z', '__bool_on');
  if (anns.some((a) => a.tool === 'support_need')) syncAdd('overhang_heavy', '__bool_on');
  renderLoadSummary(loads);
  // v184：标注折算改的是 checkbox 程序态（不冒事件），组计数与 D 徽标在此手动同步
  if (typeof updateGroupCounts === 'function') updateGroupCounts();
  if (typeof updateSecBadges === 'function') updateSecBadges();
}
/** 载荷工况只读摘要（手勾区已退役） */
function renderLoadSummary(loads) {
  const el = $('loadSummary');
  if (!el) return;
  if (!loads.length) {
    el.className = 'hint';
    el.textContent = '📥 载荷工况：尚未标注——3D 视图选「📥 载荷标注」点击受力面（无载荷要求可不标）';
    return;
  }
  const parts = loads.map((L) => `${LOAD_TYPE_LABEL[L.loadType] || L.loadType}（${dominantAxis([-L.dir[0], -L.dir[1], -L.dir[2]])} 向${L.loadNature ? '，' + (NATURE_LABEL[L.loadNature] || L.loadNature) : ''}${L.loadMagnitude ? '，' + (MAG_LABEL[L.loadMagnitude] || L.loadMagnitude) : ''}）`);
  el.className = 'hint';
  el.style.color = 'var(--accent)';
  el.textContent = `📥 载荷工况（由 3D 标注自动确定 ${loads.length} 项）：` + parts.join('；');
}
function onAnnotationsChange(anns) {
  const list = $('annoList');
  list.innerHTML = anns.length
    ? anns.map((a) => `• ${esc(spatialLabel(a))}`).join('<br>') + `<br><span class="sumClear" onclick="undoLast()">↩ 撤销</span> <span class="sumClear" onclick="redoLast()">↪ 重做</span> <span class="sumClear" onclick="clearAnnotations()">✕ 清空全部</span>`
    : '尚未标注——选工具后点击模型表面';
  syncLoadsToSelection();
}
function clearAnnotations() { if (ANNOTATOR) { ANNOTATOR.clearAnnotations(); onAnnotationsChange([]); } }
function undoLast() { if (ANNOTATOR) ANNOTATOR.undo(); }

// ---------- 放置平面（2026-10-16 曼波令：同切片软件 Place on Face） ----------
// 进入模式 → 悬停高亮面 → 点击该面朝下贴盘；标注随模型同步旋转；提交时随单存档四元数
function togglePlacementMode() {
  if (!ANNOTATOR) return;
  if (ANNOTATOR.isPlacementArmed()) ANNOTATOR.cancelPlacement();
  else ANNOTATOR.armPlacement();
}
function resetPlacementMode() {
  if (!ANNOTATOR) return;
  if (!ANNOTATOR.resetPlacement()) toast('还没有放置过，无需复位');
}
function onPlacementChanged() {
  const rb = document.getElementById('placeResetBtn');
  if (rb) rb.style.display = (ANNOTATOR && ANNOTATOR.hasPlacement()) ? '' : 'none';
}
function onPlacementModeArmed(armed) {
  const b = document.getElementById('placeBtn');
  if (!b) return;
  b.textContent = armed ? '⬇ 点一个面…（Esc 取消）' : '⬇ 放置平面';
  b.style.background = armed ? 'var(--ok)' : '';
}
function redoLast() { if (ANNOTATOR) ANNOTATOR.redo(); }
function flipLastLoad() { if (ANNOTATOR && ANNOTATOR.flipLastLoad()) { syncLoadsToSelection(); toast('⇆ 最后一支载荷箭头已翻转'); } else toast('没有可翻转的载荷箭头'); }
function clearSel() { if (ANNOTATOR) ANNOTATOR.selectNone(); }
var SEL_AID = null;
function renderSelPanelPage(a) {
  SEL_AID = a && a._aid ? a._aid : null;
  const panel = $('selPanel');
  if (!SEL_AID) { panel.style.display = 'none'; return; }
  const t = SPATIAL_TOOLS.find((x) => x.id === a.tool) || { label: a.tool };
  let ctrl = '';
  if (a.type === 'load') {
    const opts = [['compression', '受压'], ['tension', '受拉'], ['shear', '剪切'], ['bending', '弯曲'], ['torsion', '扭转'], ['contact', '滚压接触']];
    ctrl = '受力类型：<select onchange="updateSelField(\'loadType\', this.value)">' +
      opts.map((o) => '<option value="' + o[0] + '"' + (a.loadType === o[0] ? ' selected' : '') + '>' + o[1] + '</option>').join('') + '</select>' +
      ' <button class="mini" onclick="flipSelDir()">⇆ 翻转方向</button>';
  }
  $('selPanel').innerHTML = '<b>✎ ' + esc(t.label) + '</b>' +
    (ctrl ? '<div style="margin-top:4px">' + ctrl + '</div>' : '') +
    '<div style="margin-top:4px">备注：<input onchange="updateSelNote(this.value)" value="' + esc(a.note || '') + '" style="width:55%"> <button class="bad" onclick="deleteSel()">删除此标注</button></div>';
  panel.style.display = 'block';
}
function updateSelField(field, value) {
  if (!SEL_AID || !ANNOTATOR) return;
  const updated = ANNOTATOR.updateAnnotation(SEL_AID, setObj(field, value));
  if (updated) { toast('✅ 已更新'); renderSelPanelPage(updated); }
}
function updateSelNote(v) {
  if (!SEL_AID || !ANNOTATOR) return;
  const updated = ANNOTATOR.updateAnnotation(SEL_AID, { note: v });
  if (updated) toast('✅ 备注已更新');
}
function setObj(k, v) { const o = {}; o[k] = v; return o; }
function flipSelDir() {
  if (!SEL_AID || !ANNOTATOR) return;
  const updated = ANNOTATOR.updateAnnotation(SEL_AID, { dirFlip: true });
  if (updated) { toast('⇆ 方向已翻转'); renderSelPanelPage(updated); }
}
function deleteSel() {
  if (!SEL_AID || !ANNOTATOR) return;
  if (!confirm('删除这条标注？')) return;
  ANNOTATOR.deleteAnnotation(SEL_AID);
  SEL_AID = null;
  renderSelPanelPage(null);
  toast('已删除');
}

/** STL 选定后装载 3D 标注视图：体检（model-features）+ 抽稀网格（training/mesh）。
 *  step/obj 等不可解析格式不显示 3D 区（载荷手勾组自动回退可见） */
async function loadAnnotator() {
  const file = $('file').files[0];
  const box = $('anno3dBox');
  const meshCapable = !!file && /\.(stl|step|stp)$/i.test(file.name) && !isSlicedFile();
  // 录入台常显（v56 复查批）：需求链路模式下区块永远可见，按状态给引导——
  // 入口不可见=「找不到标注在哪」的直接根源
  box.style.display = isSlicedFile() ? 'none' : 'block';
  // 非静默：明确告诉用户 3D 标注的启用条件——
  // 提示写进独立元素，绝不 innerHTML 覆盖工具行/画布（否则换 STL 后标注区报废）
  const hint = $('anno3dHint');
  $('toolRow').style.display = meshCapable ? 'flex' : 'none';
  const csb = $('clearSelBtn');
  if (csb) csb.style.display = meshCapable ? '' : 'none';
  document.getElementById('annoCanvasWrap').style.display = meshCapable ? 'block' : 'none';
  if (!file) {
    hint.style.display = 'block';
    hint.innerHTML = '📐 选择 <b>.stl / .step / .stp</b> 模型后，此处出现 3D 标注视图——载荷/悬垂支撑/受弯轴线/接触面/外观面点选即标，自动折算工况并定档。';
    $('annoList').textContent = '';
    updateLoadGroupMode();
    syncLoadsToSelection();
    return;
  }
  if (!isSlicedFile() && !/\.(stl|step|stp)$/i.test(file.name)) {
    hint.style.display = 'block';
    hint.innerHTML = '📐 3D 工况标注支持 <b>.stl / .step / .stp</b>（当前 ' + esc(file.name) + '）——obj 等可用切片软件另存 STL/STEP，或直接在下方手勾工况（载荷组已展开回退）。';
    $('loadTypeRow').style.display = 'none';
    $('annoList').textContent = '';
    updateLoadGroupMode();
    syncLoadsToSelection();
    return;
  }
  hint.style.display = 'none';
  $('loadTypeRow').style.display = 'none';
  updateLoadGroupMode();
  if (!meshCapable) { syncLoadsToSelection(); return; }
  initAnnotatorTools();
  // 画布尺寸要在容器可见后量（隐藏容器 clientWidth=0），否则 WebGL 视口错
  const canvas = $('annoCanvas');
  const w = canvas.clientWidth || 600, h = canvas.clientHeight || 380;
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  try {
    const fd = new FormData(); fd.append('file', file);
    const res = await fetch('/api/training/mesh', { method: 'POST', body: fd });
    const mesh = await res.json();
    if (!res.ok) { $('toolRow').innerHTML = '<span class="hint">网格下发失败：' + esc(mesh.error || '') + '</span>'; return; }
    if (!ANNOTATOR) {
      ANNOTATOR = MeshAnnotator($('annoCanvas'), $('annoOverlay'), {
        tools: SPATIAL_TOOLS.filter((t) => t.shape !== 'circle'),
        onChange: onAnnotationsChange,
        onSelect: (a) => renderSelPanelPage(a),
        getLoadType: () => $('loadTypeSel').value,
        getLoadDir: () => $('loadDirSel').value,
        getLoadNature: () => $('loadNatureSel').value,
        getLoadMagnitude: () => $('loadMagnitudeSel').value,
        onHint: (t) => toast(t),
        onPlacement: onPlacementChanged,          // 放置平面（2026-10-16）
        onPlacementMode: onPlacementModeArmed,
      });
    }
    // 识别→标注直通：几何体检的孔口圆投给 3D 视图做候选环（单零件文件）
    let circleCandidates = [];
    if (MODEL_FEATURES && MODEL_FEATURES.ok && !MODEL_FEATURES.objects && MODEL_FEATURES.holes.circles) {
      circleCandidates = MODEL_FEATURES.holes.circles;
    } else if (MODEL_FEATURES && MODEL_FEATURES.ok && MODEL_FEATURES.objects && MODEL_FEATURES.objects.length === 1) {
      circleCandidates = (MODEL_FEATURES.objects[0].holes && MODEL_FEATURES.objects[0].holes.circles) || [];
    }
    ANNOTATOR.loadMesh(mesh);
    ANNOTATOR.setCircleCandidates(circleCandidates);
    onAnnotationsChange(ANNOTATOR.getAnnotations());
    if (mesh.decimated) toast(`模型 ${mesh.originalFaceCount} 面，标注视图抽稀至 ${mesh.faceCount} 面`);
    if (circleCandidates.length) toast(`🔍 识别到 ${circleCandidates.length} 个孔口——点击黄色虚线环即可确认为通孔标注`);
  } catch (err) { $('toolRow').innerHTML = '<span class="hint">3D 标注初始化失败：' + esc(err.message) + '</span>'; }
}

/** 载荷手勾组**永久退役**（2026-10-15 曼波令：与 3D 标注重叠）——载荷工况全部由
 *  3D 标注驱动（stl/step 皆可标注；obj 需另存）；load_* 数据机制保留（标注折算照写），
 *  仅手勾 UI 永不再现（曾有的「不可标注格式回退手勾」已删——那是手勾组复活的根源） */
function updateLoadGroupMode() {
  const g = document.getElementById('group_load');
  if (g) g.style.display = 'none';
}

// ---------- 训练样本库 JS 已迁回录入台（train.html，v56 复查批） ----------
// ---------- 提交与列表 ----------

/** 勾选记忆：上次的选择自动恢复，只改不同的（高频提交效率） */
function saveSelMemory() {
  try { localStorage.setItem('bambu-sel-memory', JSON.stringify(collectSelection())); } catch { /* 隐私模式忽略 */ }
}
function restoreSelMemory() {
  try {
    const saved = JSON.parse(localStorage.getItem('bambu-sel-memory') || 'null');
    if (!saved) return;
    document.querySelectorAll('.opt input').forEach(inp => {
      const label = inp.closest('.opt');
      const f = label.dataset.field, o = label.dataset.opt, t = label.dataset.type;
      const want = t === 'bool' ? saved[f] === true : t === 'multi' ? (saved[f] || []).includes(o) : saved[f] === o;
      inp.checked = want;
      label.classList.toggle('on', want);
    });
    document.querySelectorAll('input[type=range][data-field]').forEach(r => {
      const v = saved[r.dataset.field];
      r.value = typeof v === 'number' ? v : 0;
      document.getElementById('scaleVal_' + r.dataset.field).textContent = r.value;
    });
    renderSelSummary(); // 恢复的勾选同步到已选摘要
  } catch { /* 忽略 */ }
}

async function loadTaxonomy() {
  try {
    const res = await fetch('/api/print/taxonomy');
    // v193（12-20 演示站实看抓到的诊断误导）：**404 与 500 的用户动作完全不同**——
    // 404 = 路由不存在（部署缺文件/版本不匹配，重试无用，找管理员）；
    // 5xx = 服务端异常（可能重试自愈）；网络错 = 连不上。
    // 原实现一律抛「接口返回异常（HTTP N）」，把「HTTP 200」这种反直觉值（演示站静态
    // 服务器把 404 兜底成 200）当成失败原因抛给用户，看不出该找谁。
    if (!res.ok) {
      const kind = res.status === 404
        ? '接口不存在（HTTP 404）——部署缺文件或版本不匹配，重试无用，请联系管理员核对部署版本'
        : (res.status >= 500
          ? '服务端异常（HTTP ' + res.status + '）——可能是临时故障，可稍后刷新重试'
          : '请求被拒（HTTP ' + res.status + '）');
      throw new Error(kind);
    }
    TAXONOMY = await res.json();
    if (!TAXONOMY || !Array.isArray(TAXONOMY.groups)) {
      throw new Error('返回内容格式异常（缺 groups 字段）——请刷新重试；持续失败联系管理员查服务日志');
    }
  } catch (err) {
    // 静默异步失败=「工况区消失」这类事故的根源（v56 复查批教训）：失败必须可见
    const box = $('taxonomy');
    box.innerHTML = '<div class="hint bad">⛔ 工况加载失败：' + esc(err.message) + '</div>';
    console.error('[taxonomy] 加载失败:', err);
    return;
  }
  $('convention').textContent = 'ℹ️ ' + TAXONOMY.convention;
  const box = $('taxonomy');
  for (const g of TAXONOMY.groups) {
    const div = document.createElement('div');
    // v184 大类默认折叠（曼波令）：手填分块折叠后，组标题计数徽标给「里面选了多少」的仪表读数；
    // load 组保持原样不加（它本就永久 display:none，手勾已退役）
    div.className = g.id === 'load' ? 'group' : 'group collapsed';
    div.id = 'group_' + g.id;
    // 载荷组永久隐藏（2026-10-15 曼波令）：手勾与 3D 标注重叠，彻底退役——
    // 全部由 3D 标注驱动折算（load_* 数据机制保留，仅 UI 不现）
    if (g.id === 'load') div.style.display = 'none';
    const opts = g.fields.map(f => {
      if (f.type === 'scale') {
        // 标尺滑块（-3~+3，0=常规不偏重）；两端文案取字段自带 minLabel/maxLabel
        return `<div><div class="gtitle" title="${(f.tooltip || '').replace(/"/g, '&quot;')}">${f.title}</div>
          <div class="scaleRow" data-scale="${f.id}">
            <span class="scaleHint">${f.minLabel || f.min}</span>
            <input type="range" min="${f.min}" max="${f.max}" step="1" value="0" data-field="${f.id}">
            <span class="scaleHint">${f.maxLabel || f.max}</span>
            <span class="scaleVal" id="scaleVal_${f.id}">0</span>
          </div></div>`;
      }
      const optHtml = (f.options || [{ id: '__bool_on', label: f.title }]).map(o =>
        `<label class="opt" title="${(f.tooltip || '').replace(/"/g, '&quot;')}" data-field="${f.id}" data-opt="${o.id}" data-type="${f.type}">
           <input type="checkbox" value="${o.id}">${o.label}</label>`).join('');
      const desc = f.id === 'load_type' ? '<div class="typedesc" id="loadTypeDesc"></div>' : '';
      return `<div><div class="gtitle" title="${(f.tooltip || '').replace(/"/g, '&quot;')}">${f.title}</div><div class="opts">${optHtml}</div>${desc}</div>`;
    }).join('');
    div.innerHTML = `<div class="gtitle" title="${(g.tooltip || '').replace(/"/g, '&quot;')}" onclick="toggleGroup('${g.id}')">${g.title}<span class="gCount" id="gcount_${g.id}"></span></div><div class="gdesc">${g.tooltip || ''}</div>${opts}`;
    box.appendChild(div);
  }
  updateGroupCounts(); // v184：初始计数（默认全空 → 徽标隐藏）
  // 事件委托:勾选 chip 视觉态 .on 跟随 checkbox 实际状态(此前缺这步,点选永远无反馈)
  box.addEventListener('change', (e) => {
    const label = e.target.closest('.opt');
    if (label) label.classList.toggle('on', e.target.checked);
    updateLoadTypeDesc();
    updateGroupCounts(); // v184：组内勾选变化同步标题计数
    collectSelection(); preflight(); saveSelMemory(); renderSelSummary();
  });
  // 标尺滑块实时联动
  box.addEventListener('input', (e) => {
    if (e.target.type === 'range') {
      document.getElementById('scaleVal_' + e.target.dataset.field).textContent = e.target.value;
      updateLoadTypeDesc();
      updateGroupCounts(); // v184：非 0 标尺计入已选，滑动同步计数
      collectSelection(); preflight(); saveSelMemory(); renderSelSummary();
    }
  });
}

/** 组折叠（2026-10-08 展示优化）：默认全开（不破坏「默认不勾」动线），组标题点击收起/展开 */
function toggleGroup(groupId) {
  document.getElementById('group_' + groupId).classList.toggle('collapsed');
}

/** v184 大类已选计数（曼波令「大类默认折叠」）：勾选 chip 数 + 非 0 标尺数
 *  （与 collectSelection「非 0 才收集」同一口径），写入组标题徽标；0 时隐藏徽标 */
function updateGroupCounts() {
  document.querySelectorAll('#taxonomy .group').forEach((g) => {
    const badge = document.getElementById('gcount_' + g.id.replace(/^group_/, ''));
    if (!badge) return;
    let n = g.querySelectorAll('.opt input:checked').length;
    g.querySelectorAll('input[type=range][data-field]').forEach((r) => { if (Number(r.value) !== 0) n++; });
    badge.textContent = n ? '已选 ' + n : '';
    badge.style.display = n ? '' : 'none';
  });
}

/** 受力类型 ↔ 方向对应指引（多选多对应） */
function updateLoadTypeDesc() {
  const el = document.getElementById('loadTypeDesc');
  if (!el) return;
  const dirs = (collectSelection().load_direction || []);
  el.textContent = dirs.length
    ? `↳ 已选方向：${dirs.join('、')}——受力类型按各方向工况对应勾选（如 Z 受压 + X 受弯 → 同时勾受压、弯曲）`
    : '';
}

// ---------- 已选工况摘要（2026-10-08 展示优化） ----------

/** fieldId → 中文名、选项 id → 中文 label（从已加载的 TAXONOMY 反查） */
function selectionLabels() {
  const map = {};
  for (const g of (TAXONOMY?.groups || [])) {
    for (const f of g.fields) {
      map[f.id] = { title: f.title, type: f.type, labels: {} };
      for (const o of (f.options || [])) map[f.id].labels[o.id] = o.label;
    }
  }
  return map;
}

/** 已选 N 项 chips 摘要 + 一键清空——勾多了之后一眼看全自己选了什么 */
function renderSelSummary() {
  // v184 钩子：本函数是勾选态变化的中枢（手勾/恢复记忆/清空/体检预勾全走这），
  // 组计数与区块 D 徽标随刷新（程序化勾选不冒事件，委托兜不到，只能挂中枢）
  if (typeof updateGroupCounts === 'function') updateGroupCounts();
  if (typeof updateSecBadges === 'function') updateSecBadges();
  const box = $('selSummary');
  const sel = collectSelection();
  const items = [];
  const dict = selectionLabels();
  for (const [fieldId, v] of Object.entries(sel)) {
    const f = dict[fieldId];
    if (!f) continue;
    let text;
    if (f.type === 'bool') text = ''; // 布尔字段标题即语义，不追加「true」
    else if (f.type === 'multi' && Array.isArray(v)) text = v.map(x => f.labels[x] || x).join('/');
    else if (f.type === 'scale') text = (v > 0 ? '+' : '') + v;
    else text = f.labels[v] || v;
    items.push(`<span class="sumChip">${esc(f.title)}${text ? '：' + esc(text) : ''}</span>`);
  }
  if (!items.length) { box.style.display = 'none'; box.innerHTML = ''; return; }
  box.style.display = 'flex';
  box.innerHTML = `<span class="detail">已选 ${items.length} 项：</span>${items.join('')}<span class="sumClear" onclick="clearSelection()">✕ 清空全部</span>`;
}

/** 一键清空全部勾选（恢复「默认不勾」常规件状态） */
function clearSelection() {
  document.querySelectorAll('.opt input').forEach(inp => { inp.checked = false; inp.closest('.opt').classList.remove('on'); });
  document.querySelectorAll('input[type=range][data-field]').forEach(r => { r.value = 0; const sv = document.getElementById('scaleVal_' + r.dataset.field); if (sv) sv.textContent = '0'; });
  const ltd = document.getElementById('loadTypeDesc'); if (ltd) ltd.textContent = '';
  preflight(); saveSelMemory(); renderSelSummary();
}

/** 双通道模式感知（2026-10-05 曼波定）：3mf=审批直通，stl/step=需求链路；
 *  2026-10-16 修正：直通单**同样收集工况勾选与 3D 标注**（切片参数由工况×几何共同决定，
 *  无标注的纯 3mf 入库训练无意义；直通单的勾选不作定档、仅作样本底料，冲突免检） */
function isSlicedFile() {
  const f = $('file').files[0];
  return !!f && /\.3mf$/i.test(f.name); // 2026-11-06 曼波令终裁:纯 gcode 封死,切片件=3mf 单口径
}
function updateSlicedMode() {
  const f = $('file') && $('file').files[0];
  if (f && /\.(gcode|gx|g)$/i.test(f.name)) {
    toast('不再接受纯 .gcode 文件——请在切片软件完成切片后「导出切片文件」（.gcode.3mf）再提交');
    $('file').value = '';
  }
  const sliced = isSlicedFile();
  $('taxonomy').style.display = 'block';
  $('slicedNotice').style.display = sliced ? 'block' : 'none';
  // v124 特种耗材面板：仅切片件显示（模型直投走自动分发无特种槽概念）；切回模型直投时隐藏并清选择
  updateSpecialTrayPanel();
  // 指定打印机栏常显（2026-11-06 曼波令「交切片文件锁死机型选择」）：切片件按服务端
  // 探测名单锁定（同型号+互打白名单），模型直投给拓竹机（分发时现场切片）。旧版整栏
  // 隐藏（2026-10-28）被探测锁定替代——用户在锁死范围内明确选机，比「交了等审批」直观
  $('assignedPrinterBox').style.display = '';
  if (sliced) { $('conflictHint').textContent = ''; probeSlicedModel(); }
  else { releaseSlicedLocks(); SLICED_PROBE = null; $('assignedPrinter').value = ''; preflight(); refreshPrinterDatalist(); updateAssignedPrinterHint(); }
  updateLoadGroupMode();
}

// ---------- 切片件机型探测与锁定（2026-11-06 曼波令） ----------
// 选切片文件即调 probe-model：服务端从 gcode 头部/3mf 内嵌提取机型 + 互打白名单组，
// 回「允许的登记机名单」——兼容组逻辑只活在后端，前端零机型判断。探测失败/无指纹
// 时前端不猜品牌（给全量+提示转人工），锁死由提交/审批链 fail-closed 兜底。

var SLICED_PROBE = null; // {machineModel, allowedPrinters:[{name,model}], estMinutes}

async function probeSlicedModel() {
  const file = $('file') && $('file').files[0];
  SLICED_PROBE = null;
  if (!file || !isSlicedFile()) { releaseSlicedLocks(); refreshPrinterDatalist(); updateAssignedPrinterHint(); return; }
  const fd = new FormData();
  fd.append('file', file);
  try {
    const r = await fetch('/api/print/probe-model', { method: 'POST', body: fd });
    const j = await r.json();
    if (r.ok && j.ok) { SLICED_PROBE = j; applySlicedLocks(); renderSpecialTraySelect(); slicedAutoDesignate(); } // 探测回名单后补渲染特种槽选器（v124）+ v186 自动指认
    else { releaseSlicedLocks(); console.warn('[机型探测]', j.error || ('HTTP ' + r.status)); }
  } catch (err) { releaseSlicedLocks(); console.warn('[机型探测] 失败:', err.message); }
  refreshPrinterDatalist();
  updateAssignedPrinterHint();
}

/**
 * v186 自动指认（曼波裁决 2026-12-19「申请人指定只有切片文件自动指认的，其他情况默认不填，
 * 若填了则遵从」）：切片件探测回兼容名单后——
 *   名单唯一机 → 直接填入（申请人看到明确机位；该机忙/失联时单子按指定机排队自愈，
 *   比留空转人工「等管理员捞单」更优）；
 *   多台 → 留空交自动选机（就绪度/历史成功率定机，basis 入审计）；
 *   用户已手填 → 绝不覆盖（若填了则遵从，手填即权威）。
 * 填完按当下机队状态告知结局（SMUI ok 级不弹——忙/排队/做不了才弹）。
 */
function slicedAutoDesignate() {
  const ap = $('assignedPrinter');
  if (!ap || !SLICED_PROBE || !SLICED_PROBE.machineModel) return;
  const allowed = Array.isArray(SLICED_PROBE.allowedPrinters) ? SLICED_PROBE.allowedPrinters : [];
  if (!ap.value.trim() && allowed.length === 1) {
    ap.value = allowed[0].name;
    if (typeof updateSecBadges === 'function') updateSecBadges();
  }
  smNotifyCurrent();
}

/** 当前表单的派单结局告知（选中指定机/自动指认共用；SMUI 缺失静默） */
function smNotifyCurrent() {
  if (typeof SMUI === 'undefined') return;
  const chosen = String($('assignedPrinter').value || '').trim();
  const args = smSubmitArgs();
  if (chosen) SMUI.notifyDispatch(Object.assign({ printerName: chosen }, args.dispatch));
  else if (!args.probePending) SMUI.notifyAuto(Object.assign({ candidates: args.auto.candidates, mode: args.auto.mode, noFingerprint: args.auto.noFingerprint }, args.dispatch));
}

/** 提交确认/告知共用参数装配：指定机路径带料位/喷嘴/特种槽；自动路径带候选名单与模式。
 *  出单核查 P2-5：切片件探测在途（SLICED_PROBE 未回）时返回 probePending——调用方跳过
 *  弹窗（此刻给不出可靠结局，误报「机队里没有对应机型」比不弹更糟；后端提交链自有兜底） */
function smSubmitArgs() {
  const common = {
    filaments: slicedFilaments(),
    fileNozzles: (SLICED_PROBE && Array.isArray(SLICED_PROBE.nozzleDiameters)) ? SLICED_PROBE.nozzleDiameters : [],
    prefSlot: ($('specialTrayToggle') && $('specialTrayToggle').checked && $('specialTraySelect').value) || '',
  };
  const sliced = isSlicedFile();
  const probePending = sliced && !SLICED_PROBE;
  // 探测回但无机型指纹（老切片器/提取失败）：后端选机 fail-closed 转人工——弹窗同口径预告
  const noFingerprint = sliced && !probePending && !SLICED_PROBE.machineModel;
  const candidates = sliced
    ? ((SLICED_PROBE && Array.isArray(SLICED_PROBE.allowedPrinters)) ? SLICED_PROBE.allowedPrinters.map((p) => p.name) : [])
    : (window.__printers || []).filter((p) => p.autoDispatch !== false).map((p) => p.name); // v187：模型直投候选含闪铸
  return { dispatch: common, auto: { candidates, mode: sliced ? 'sliced' : 'model', noFingerprint }, probePending };
}

function updateAssignedPrinterHint() {
  const label = document.querySelector('#assignedPrinterBox label');
  if (!label) return;
  if (isSlicedFile() && SLICED_PROBE && SLICED_PROBE.machineModel) {
    const names = (SLICED_PROBE.allowedPrinters || []).map((p) => p.name).join('、') || '（机队暂无此机型——提交后将排队等待该型号机或人工安排）';
    // v97 喷嘴口径对照 + 切片器告警红标（机端实装来自 /api/printers 实时状态；硬拦在提交口初审）
    let extra = '';
    const noz = Array.isArray(SLICED_PROBE.nozzleDiameters) ? SLICED_PROBE.nozzleDiameters : [];
    if (noz.length) {
      const fleet = (window.__printers || []).filter((p) => (SLICED_PROBE.allowedPrinters || []).some((a) => a.name === p.name));
      const known = fleet.filter((p) => Array.isArray(p.nozzleDiameters) && p.nozzleDiameters.length);
      const cover = known.length && known.some((p) => noz.every((d) => p.nozzleDiameters.includes(d)));
      if (known.length && !cover) {
        extra += `<div style="color:#e5484d;font-weight:600">⛔ 喷嘴口径不匹配：切片 ${esc(noz.join('/'))}，机端实装 ${esc(known.map((p) => `${p.name}(${p.nozzleDiameters.join('/')})`).join('、'))}——机端会拒打，请回切片软件切换到 ${esc(known[0].nozzleDiameters.join('/'))} 工艺档重新导出</div>`;
      } else if (known.length) {
        extra += `<div style="color:var(--accent)">切片喷嘴口径：${esc(noz.join('/'))}（机端实装 ${esc(known.map((p) => p.nozzleDiameters.join('/')).join('、'))} ✓）</div>`;
      } else {
        extra += `<div style="color:var(--accent)">切片喷嘴口径：${esc(noz.join('/'))}（机端实装未知，提交时校验）</div>`;
      }
    }
    const warns = Array.isArray(SLICED_PROBE.sliceWarnings) ? SLICED_PROBE.sliceWarnings : [];
    if (warns.length) {
      // v170n 撤回批：1000C001 大字硬拦撤回（零部件34_PETG 实证 M140 S70 正常床温也带
      // 该警告——preset 保守上限误报，硬拦误伤正常件）；建议级展示保留
      extra += `<div style="color:#e5484d">⚠ 切片器告警：${warns.map((w) => esc(w.msg) + (w.errorCode ? `（${esc(w.errorCode)}）` : '')).join('；')}</div>`;
    }
    label.innerHTML = `已识别切片机型：<b>${esc(SLICED_PROBE.modelDisplay || SLICED_PROBE.machineModel)}</b>——可选：${esc(names)}。机型已锁定，跨机型提交会被拒${extra}`;
  } else if (isSlicedFile()) {
    label.innerHTML = '切片文件无法识别内嵌机型（老切片器产物/外来件）——<b>请勿随意选机</b>，选错将被拒；无法确认时留空转人工审批';
  } else {
    // v186 文案随裁决更新（「若填了则遵从」后端已落地——填了不再被选机器覆盖）
    label.innerHTML = '指定打印机（<b>默认留空自动指认</b>——切片件按内嵌机型自动选机，模型直投按就绪度自动匹配；<b>若填了则遵从你的指定</b>，选中时提示该机会不会排队）';
  }
}

/** 指定打印机候选过滤（2026-10-16 品牌过滤 → 2026-11-06 机型锁定改版 → v187 模型直投
 *  放行闪铸）：切片件只给服务端探测名单（内嵌机型+互打组）；模型直投给全部 autoDispatch 机
 *  （v187 起分发时刻按目标机型现场切片：拓竹 BBL 档/闪铸 Flashforge 档，2026-12-19 实测）。
 *  探测失败/无指纹给全量（不按扩展名猜品牌） */
function refreshPrinterDatalist() {
  const el = $('printerNameList');
  if (!el) return;
  const printers = window.__printers || [];
  const file = $('file') && $('file').files[0];
  let list = printers;
  if (file && printers.length) {
    if (isSlicedFile()) {
      if (SLICED_PROBE && SLICED_PROBE.allowedPrinters && SLICED_PROBE.machineModel) {
        const allowed = new Set(SLICED_PROBE.allowedPrinters.map((p) => p.name));
        list = printers.filter((p) => allowed.has(p.name));
      } // 无探测结果：全量 + 提示（不猜）
    } else {
      // v187（曼波令「自切片产物通吃所有机型」）：模型直投不再排除闪铸——分发时刻按
      // 目标机型现场切片（拓竹/闪铸各自 Orca 档，2026-12-19 实测 A5P 档产出正常）
      const filtered = printers.filter((p) => p.autoDispatch !== false);
      if (filtered.length) list = filtered;
    }
  }
  el.innerHTML = list.map((p) => `<option value="${esc(p.name)}">`).join('');
}

// ---------- STL 几何体检（2026-10-11 模型特征自拟合） ----------

var MODEL_FEATURES = null;  // 当前 STL 体检结果（提交随单入档）
var lastAutoChecked = [];   // 上一轮自动预勾选的字段（换文件时先撤掉，只管体检组）

/** 选了 STL 就自动体检：面板展示指标 + 几何体检组自动预勾选（可手动取消） */
async function analyzeModel() {
  const file = $('file').files[0];
  MODEL_FEATURES = null;
  const panel = $('modelPanel');
  if (!file || isSlicedFile() || !/\.(stl|step|stp)$/i.test(file.name)) { panel.style.display = 'none'; panel.innerHTML = ''; return; }
  panel.style.display = 'block';
  panel.innerHTML = '🔍 模型体检中…（几何特征分析）';
  try {
    const fd = new FormData();
    fd.append('file', file);
    const res = await fetch('/api/print/model-features', { method: 'POST', body: fd });
    const data = await res.json();
    if (!res.ok) { panel.innerHTML = '🔍 模型体检不可用：' + esc(data.error || '解析失败'); return; }
    MODEL_FEATURES = data;
    renderModelPanel(data);
    applyAutoSuggestions(data.suggestions);
  } catch { panel.style.display = 'none'; } // 体检挂了不拦提交
}

function renderModelPanel(f) {
  const panel = $('modelPanel');
  if (!f.ok) { panel.innerHTML = '🔍 模型体检跳过：' + esc(f.reason || '未知原因') + '（不影响提交，按勾选走）'; return; }
  const chips = [
    `📐 ${f.bbox.x}×${f.bbox.y}×${f.bbox.z} mm`,
    `🧊 ${f.volumeCm3} cm³`,
    `🔺 ${f.triangles} 面`,
    f.holes.count > 0 ? `🕳 ${f.holes.count} 孔${f.holes.radii[0] !== undefined ? `（最小 r${f.holes.radii[0]}mm）` : ''}` : '🕳 无孔检出',
    `⬇️ 重悬空 ${f.overhang.severePct}%`,
    `📥 贴底 ${f.contact.areaMm2}mm²（${f.contact.footprintPct}%）`,
    `🌀 曲面 ${f.curvedPct}%`,
    f.mesh.closed ? '' : '⚠️ 网格不闭合（孔数可能不准）',
  ].filter(Boolean).map(c => `<span class="mfChip">${c}</span>`).join('');
  const notes = (f.suggestions.notes || []).map(n => `<div>• ${esc(n)}</div>`).join('');
  panel.innerHTML = `<b>🔍 模型体检</b><div class="mfChips">${chips}</div>${notes ? `<div class="mfNotes">${notes}</div>` : '<div class="mfNotes">常规几何，无需特殊处理建议</div>'}<div class="mfFoot">「几何体检（自动检测）」组已按检测结果预勾选——不符合实际请手动取消</div>`;
}

/** 套用预勾选：先撤上一轮自动勾的（体检组语义跟随当前文件），再勾本轮建议 */
function applyAutoSuggestions(sug) {
  for (const fieldId of lastAutoChecked) {
    const label = document.querySelector(`.opt[data-field="${fieldId}"]`);
    if (label) { label.querySelector('input').checked = false; label.classList.remove('on'); }
  }
  lastAutoChecked = [];
  const sel = (sug && sug.selection) || {};
  for (const [fieldId, v] of Object.entries(sel)) {
    if (v !== true) continue;
    const label = document.querySelector(`.opt[data-field="${fieldId}"]`);
    if (label) { label.querySelector('input').checked = true; label.classList.add('on'); lastAutoChecked.push(fieldId); }
  }
  updateLoadTypeDesc();
  collectSelection(); preflight(); saveSelMemory(); renderSelSummary();
}

function collectSelection() {
  const sel = {};
  document.querySelectorAll('.opt.on').forEach(l => {
    const f = l.dataset.field, o = l.dataset.opt, t = l.dataset.type;
    if (t === 'bool') sel[f] = true;
    else if (t === 'multi') (sel[f] = sel[f] || []).push(o);
    else if (t === 'single') sel[f] = o;
  });
  // 标尺：非 0 才收集（0=常规不偏重，等价默认不勾）
  document.querySelectorAll('input[type=range][data-field]').forEach(r => {
    const v = Number(r.value);
    if (v !== 0) sel[r.dataset.field] = v;
  });
  return sel;
}

/** 颜色栏知情提示（2026-10-08）：字典外且非 hex 的色名，选机时按「任意颜色」放行——
 *  当场提示避免「明明选了色却匹配到别的颜色的机器」的静默降级 */
function colorHintCheck() {
  const hint = $('colorHint');
  if (isSlicedFile() && $('color').readOnly) { hint.textContent = ''; return; } // 色板接管时提示由色板区管
  const raw = $('color').value.trim();
  if (!raw) { hint.textContent = ''; return; }
  const bad = raw.split(/[+＋/、,，]/).map(s => s.trim())
    .filter(c => c && !COLORS.includes(c) && !/^#?[0-9a-f]{6}$/i.test(c));
  hint.className = 'hint ' + (bad.length ? 'warn' : '');
  hint.textContent = bad.length ? `⚠️ 「${bad.join('」「')}」不在常用色表（也非 hex），匹配时将按任意颜色处理——建议用标准色名或 #RRGGBB` : '';
}

async function loadColors() {
  try {
    const res = await fetch('/api/print/colors');
    if (!res.ok) return;
    const data = await res.json();
    COLORS = data.colorNames || [];
    COLOR_MAP = data.colorMap || {};
    $('colorList').innerHTML = COLORS.map(c => `<option value="${esc(c)}">`).join('');
    colorHintCheck();
  } catch { /* 字典拉不到则不做前置提示，后端警告兜底 */ }
}

// ---------- v97 切片栏锁死（曼波令：材料/份数随文件锁定，表单只留颜色可指定） ----------

function slicedFilaments() {
  return (SLICED_PROBE && Array.isArray(SLICED_PROBE.filaments)) ? SLICED_PROBE.filaments : [];
}

/** hex 色距（前端近似，与后端 redmean 同量级——只用于色板命名提示，不参与分发判定） */
function colorDistHex(a, b) {
  const n = (h, i) => parseInt(h.slice(i, i + 2), 16);
  return Math.sqrt(2 * (n(a, 0) - n(b, 0)) ** 2 + 4 * (n(a, 2) - n(b, 2)) ** 2 + 3 * (n(a, 4) - n(b, 4)) ** 2);
}

function nearestColorName(hex) {
  let best = null;
  let bestD = Infinity;
  for (const [name, rgb] of Object.entries(COLOR_MAP || {})) {
    if (!Array.isArray(rgb) || rgb.length < 3) continue;
    const h = ((rgb[0] << 16) | (rgb[1] << 8) | rgb[2]).toString(16).padStart(6, '0').toUpperCase();
    const d = colorDistHex(h, hex);
    if (d < bestD) { bestD = d; best = name; }
  }
  return bestD <= 120 ? best : null;
}

/** 切片件锁死材料/份数（probe 成功即调用；file 换掉/探测失败在 releaseSlicedLocks 解锁） */
function applySlicedLocks() {
  const mats = [...new Set(slicedFilaments().map(f => String(f.type || '').trim()).filter(Boolean))];
  const mt = $('materialType');
  mt.value = mats.join('+');
  mt.readOnly = true;
  const q = $('quantity');
  q.value = 1;
  q.readOnly = true;
  $('quantityHint').textContent = '切片件固定 1 份——多份请回切片器排盘，或打完用「复刻」';
  renderColorSwatches();
  if (typeof updateSecBadges === 'function') updateSecBadges(); // v184：材料/份数被锁成内嵌值（探测异步回包），徽标在此刷新
}

function releaseSlicedLocks() {
  $('materialType').readOnly = false;
  const q = $('quantity');
  q.readOnly = false;
  $('quantityHint').textContent = '';
  $('colorSwatchBox').style.display = 'none';
  $('color').readOnly = false;
}

// ---------- v124 特种耗材开关 + 槽选器（曼波令 2026-11-20） ----------
// 机端某些 AMS 槽装着「AMS 未录入的特种耗材」（机端料型只能从预设列表随便选占位——
// 显示 PETG 实际是特种料），观察台已把它们隔离（🧪），自动分发永不使用。提单侧手动
// 指定槽位是唯一入口：勾选开关 → 从锁定机型机队的 AMS 槽里挑一个 → 随单 prefTray 走
// 「指定即权威」通道（审批未显式指定时沿用申请人指定的槽，材料校验跳过）。

/** 特种面板显示条件：切片件（模型直投走自动分发，无手动指定概念）——切回时隐藏并清选择 */
function updateSpecialTrayPanel() {
  const panel = $('specialTrayPanel');
  if (!panel) return;
  const show = isSlicedFile();
  panel.style.display = show ? 'block' : 'none';
  if (!show) specialTrayReset();
  else renderSpecialTraySelect();
}

/** 特种槽选器渲染：锁定机型机队（SLICED_PROBE.allowedPrinters ∩ window.__printers）的
 *  AMS 槽逐项列出；观察台已隔离的特种槽排前面并标 🧪特种。机队 5s 轮询刷新后重渲染
 *  （保留当前选择）。探测结果未回/机队未到时面板常显但选择器给占位行。 */
function renderSpecialTraySelect() {
  const sel = $('specialTraySelect');
  if (!sel) return;
  const allowed = new Set(((SLICED_PROBE && SLICED_PROBE.allowedPrinters) || []).map((p) => p.name));
  const keep = sel.value;
  const opts = [];
  for (const p of (window.__printers || [])) {
    if (!allowed.has(p.name) || !Array.isArray(p.ams)) continue;
    const sp = Array.isArray(p.specialSlots) ? p.specialSlots : [];
    for (const t of p.ams) {
      if (!t.slot) continue;
      opts.push({
        slot: t.slot,
        type: t.type || '空',
        hex: t.colorHex ? '#' + String(t.colorHex).replace('#', '').toUpperCase() : '',
        special: sp.includes(t.slot),
        printer: p.name,
      });
    }
  }
  opts.sort((a, b) => (b.special - a.special) || a.slot.localeCompare(b.slot, 'zh-CN'));
  sel.innerHTML = opts.length
    ? opts.map((o) => `<option value="${esc(o.slot)}"${o.slot === keep ? ' selected' : ''}>${esc(o.slot)}（${esc(o.type)}${o.hex ? ' ' + esc(o.hex) : ''}｜${esc(o.printer)}）${o.special ? ' 🧪特种' : ''}</option>`).join('')
    : '<option value="">（锁定机型机队暂无料站信息——等机队刷新或检查探测结果）</option>';
}

/** 开关切换：勾选展开选择器并渲染最新机队；取消收起并清选择 */
function onSpecialTrayToggle() {
  const on = $('specialTrayToggle').checked;
  $('specialTrayBox').style.display = on ? 'block' : 'none';
  if (on) renderSpecialTraySelect();
  else specialTrayReset();
}

/** 重置开关与选择（提交成功清空文件 / 换文件 / 切回模型直投时调用） */
function specialTrayReset() {
  const t = $('specialTrayToggle');
  const box = $('specialTrayBox');
  const sel = $('specialTraySelect');
  if (t) t.checked = false;
  if (box) box.style.display = 'none';
  if (sel) sel.value = '';
}

/** 机端实时色板（只显示锁定机型机队当前 AMS/外挂装料；料位不可得回退自由输入 fail-open） */
function renderColorSwatches() {
  const box = $('colorSwatchBox');
  const input = $('color');
  const allowed = new Set(((SLICED_PROBE && SLICED_PROBE.allowedPrinters) || []).map(p => p.name));
  const seen = new Set();
  const opts = [];
  const blockedHexes = new Set(); // 被剔除槽的色——若已选命中则清掉重选
  for (const p of (window.__printers || [])) {
    if (!allowed.has(p.name) || !Array.isArray(p.ams)) continue;
    const specialSlots = Array.isArray(p.specialSlots) ? p.specialSlots : [];
    for (const t of p.ams) {
      const hex = String(t.colorHex || '').replace('#', '').slice(0, 6).toUpperCase();
      if (!hex || !t.type || !/^[0-9A-F]{6}$/.test(hex)) continue;
      // 特种隔离槽不进色板（匹配层 candidateTrays 同口径）：特种槽不参与按色匹配，
      // 色板混入=申请人点了特种色、分发却按色距落到普通槽（或匹配失败）；幽灵外挂位
      //（登记残留/盘未实装/无挤出机指向）同剔——与候选池三道过滤对齐
      const isSpecial = specialSlots.includes(t.slot);
      const ghostExt = t.external && (t.externalPresent === false || t.extAttached === null);
      if (isSpecial || ghostExt) { blockedHexes.add(hex); continue; }
      const key = hex + '|' + String(t.type).toUpperCase();
      if (seen.has(key)) continue;
      seen.add(key);
      opts.push({ hex, type: t.type, printer: p.name });
    }
  }
  if (!opts.length) {
    box.style.display = 'none';
    input.readOnly = false;
    $('colorHint').textContent = '机端料位暂不可得——可手输色名或 #RRGGBB，或留空按文件内嵌色分发';
    return;
  }
  // 已选色恰是被剔除槽（特种隔离/幽灵外挂）的色 → 清掉重选（色板锁定态下只能来自旧色板）
  const cur = String(input.value || '').replace('#', '').toUpperCase();
  let blockedNote = '';
  if (/^[0-9A-F]{6}$/.test(cur) && blockedHexes.has(cur)) {
    input.value = '';
    blockedNote = '⚠️ 已选颜色所在槽已变特种隔离/不可用——请重新点选颜色';
  }
  input.readOnly = true;
  box.style.display = 'block';
  const multi = slicedFilaments().length > 1;
  box.innerHTML = `<div class="hint">点选打印颜色（机队 ${esc([...allowed].join('、'))} 当前装料${multi ? '；多用料件对第一条用料生效，其余随切片文件' : ''}——色差超阈值自动降级为最近色并在单据轨迹注明）：</div>`
    + `<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:4px">`
    + opts.map(o => `<span title="${esc(o.type)}｜${esc(o.printer)}" onclick="pickSlicedColor('${o.hex}')" style="cursor:pointer;width:32px;height:22px;border-radius:5px;display:inline-block;background:#${o.hex};border:2px solid ${cur === o.hex ? 'var(--accent)' : 'rgba(255,255,255,.15)'}"></span>`).join('')
    + `</div><div class="hint" id="slicedColorName"></div>`;
  if (blockedNote) $('slicedColorName').textContent = blockedNote;
  else updateSlicedColorName();
}

function pickSlicedColor(hex) {
  $('color').value = '#' + hex;
  renderColorSwatches();
}

function updateSlicedColorName() {
  const el = $('slicedColorName');
  if (!el) return;
  const hex = String($('color').value || '').replace('#', '').toUpperCase();
  if (!/^[0-9A-F]{6}$/.test(hex)) { el.textContent = ''; return; }
  const name = nearestColorName(hex);
  el.textContent = `已选：${name ? name + '（#' + hex + '）' : '#' + hex}——分发按此色匹配机端料槽`;
}

function preflight() {
  if (typeof updateSecBadges === 'function') updateSecBadges(); // v184：换文件清机名/清空等程序赋值链经此刷新区块徽标
  const hint = $('conflictHint');
  const sel = collectSelection();
  // 使用场景必填（2026-10-18 曼波令）：置顶组未勾选即禁提交（3mf 直通单同样要求——
  // 直通单勾选作样本底料，场景是整单上下文）
  const sceneMissing = !Array.isArray(sel.scene_usage) || sel.scene_usage.length === 0;
  const sceneHint = sceneMissing ? '请先勾选「使用场景」（必填——需求标签区最上方）' : '';
  if (isSlicedFile()) { // 3mf 直通:无标签冲突，但场景仍必填
    hint.className = 'hint ' + (sceneMissing ? 'bad' : '');
    hint.textContent = sceneHint;
    $('submitBtn').disabled = sceneMissing;
    return sceneMissing ? [sceneHint] : [];
  }
  const material = $('materialType').value.trim();
  const hits = [];
  for (const c of (TAXONOMY?.conflicts || [])) {
    if (c.level !== 'block') continue;
    const whenOk = Object.entries(c.when).every(([f, cond]) => {
      const v = sel[f];
      if (cond && typeof cond === 'object' && !Array.isArray(cond)) {
        const n = Number(v);
        if (!Number.isFinite(n)) return false;
        if (cond.min !== undefined && n < cond.min) return false;
        if (cond.max !== undefined && n > cond.max) return false;
        return true;
      }
      return Array.isArray(v) ? v.some(x => cond.includes(x)) : cond.includes(v);
    });
    if (!whenOk) continue;
    if (c.materialMatch && (!material || !(new RegExp(c.materialMatch, 'i')).test(material))) continue;
    hits.push(c.message);
  }
  hint.className = 'hint ' + ((hits.length || sceneMissing) ? 'bad' : '');
  hint.textContent = [sceneHint, ...hits].filter(Boolean).join('；');
  $('submitBtn').disabled = hits.length > 0 || sceneMissing;
  return sceneMissing ? [sceneHint, ...hits] : hits;
}

// ---- 切片件 CAD 源文件配对（2026-10-27 曼波令「两个齐活视为一次训练素材」；
//      2026-10-28 改为点击「提交预约」后显式弹窗提醒）----
// 切片导出 3mf 内部无模型网格（几何特征只能 gcode 粗估）；补交 STEP/STL 源文件后
// 训练入库自动配对：真网格特征（源文件）+ 专家切片参数（3mf）一次齐活
var SOURCE_FILE = null;

function clearSourceFile() {
  SOURCE_FILE = null;
  const bar = $('sourceFileBar');
  if (bar) bar.remove();
}

/** 已配对源文件的提示条（提交区展示，可移除）——v79 多源：数组时逐件列出。
 *  v109 P0 修复（曼波实案断案）：原第一行调 clearSourceFile()——把刚选好的 SOURCE_FILE
 *  连数据一起清空，随后 if (!SOURCE_FILE) return → 提示条永不渲染、提交永远不带源文件。
 *  「选择源文件并提交」路径自 2026-10-27 上线起 100% 丢失（全库 0 单配对实锤）。
 *  修正：本函数只管 DOM 提示条重绘，绝不清数据 */
function renderSourceFileBar() {
  const old = $('sourceFileBar');
  if (old) old.remove();
  if (!SOURCE_FILE) return;
  const bar = document.createElement('div');
  bar.id = 'sourceFileBar';
  bar.className = 'detail';
  bar.style.marginTop = '4px';
  const list = Array.isArray(SOURCE_FILE) ? SOURCE_FILE : [SOURCE_FILE];
  const names = list.map((f) => `<b>${esc(f.name)}</b>`).join('、');
  bar.innerHTML = `📚 已配对源文件（${list.length} 个）：${names}（随切片文件一起上传${list.length > 1 ? '，系统按几何指纹自动配对盘内件' : '，训练素材 +1'}） <button class="mini" onclick="clearSourceFile()">移除</button>`;
  $('file').parentElement.appendChild(bar);
}

/**
 * v111 名称对账（曼波令「切片名=本体_材料_时长，源文件往往只差后缀」）：
 * 切片名剥「_材料_时长」尾得本体名，与源文件主体名对照——对上放行；对不上弹确认框
 * （交错了重新选 / 确认就是对上）。多模型兼容：多源时任一源对上即整体放行（一盘多件
 * 源文件名与切片命名（常以首件命名）不同是正常的，几何指纹配对才是主判定）。
 * 材料段必须命中词表（防「Poop-Bucket-Plain-H-Series_5h30m」的本体大写尾巴被误剥）。
 */
var SLICE_MATERIAL_WORDS = ['PLA', 'PETG', 'ABS', 'ASA', 'PA', 'PC', 'TPU', 'PVA', 'HIPS', 'PHA', 'PP', 'PCTG', 'PEI', 'PET',
  'PLA-CF', 'PLA-GF', 'PLA-Aero', 'PLA-HF', 'PLA-WF', 'PETG-CF', 'PETG-GF', 'PETG-HF', 'PETG-Armor', 'PA-CF', 'PA-GF', 'PAHT-CF', 'PPA-CF', 'PPA-GF'];
function parseSliceBase(sliceName) {
  let n = String(sliceName || '').trim();
  n = n.replace(/\.(gcode\.3mf|3mf|gcode)$/i, ''); // 双扩展/单扩展
  const tail = new RegExp(`[_\\- ](${SLICE_MATERIAL_WORDS.join('|')})[_\\- ](?:\\d+[hms])+$`, 'i').exec(n);
  return tail ? n.slice(0, tail.index).trim() : null; // 无规范尾巴（不合命名）→ null=无从对照，放行
}
function nameMatchLevel(base, sourceFileName) {
  if (!base) return 'unknown';
  const sn = String(sourceFileName || '').replace(/\.[^.]+$/, '').trim().toLowerCase();
  const bn = String(base || '').trim().toLowerCase();
  if (!sn || !bn) return 'unknown';
  if (sn === bn) return 'exact';
  if (sn.includes(bn) || bn.includes(sn)) return 'loose'; // 版本号/括号等差异
  return 'mismatch';
}
/** 多模型兼容：单源逐个对照；多源任一 match（exact/loose）即整体放行 */
function verifySourceNames(sources, sliceName) {
  const base = parseSliceBase(sliceName);
  if (!base) return []; // 无从对照
  const list = Array.isArray(sources) ? sources : [sources];
  const levels = list.map((f) => nameMatchLevel(base, f.name));
  if (list.length >= 2 && levels.some((l) => l === 'exact' || l === 'loose')) return []; // 多源任一对上=放行
  return list.filter((f, i) => levels[i] === 'mismatch');
}
/** 对不上确认框：交错了重新选 / 确认就是对上继续 */
function confirmSourceMismatch(mismatches, sliceName, onKeep, onRetry) {
  const dlg = document.createElement('dialog');
  dlg.addEventListener('close', () => dlg.remove());
  const rows = mismatches.map((f) => `<li>${esc(f.name)}</li>`).join('');
  dlg.innerHTML = `<h3 style="font-size:14px;margin-bottom:8px">⚠️ 源文件与切片名称对不上——是不是提交错了？</h3>
    <div class="detail" style="margin-bottom:8px">切片文件：<b>${esc(sliceName)}</b><br>对不上的源文件：<ul style="margin:4px 0;padding-left:18px">${rows}</ul>
    名称对照规则：切片名「本体_材料_时长」的本体段 vs 源文件名。如果你们内部命名不同但确认是同一个件，可以继续。</div>
    <div class="actions" style="margin-top:10px">
      <button class="ok" id="srcMismatchKeep">确认就是对上，继续提交</button>
      <button class="mini" id="srcMismatchRetry">交错了，重新选择源文件</button>
    </div>`;
  document.body.appendChild(dlg);
  dlg.querySelector('#srcMismatchKeep').onclick = () => { dlg.close(); onKeep(); };
  dlg.querySelector('#srcMismatchRetry').onclick = () => { dlg.close(); onRetry(); };
  dlg.showModal();
}

/**
 * 提交预约时的显式配对提醒（曼波 2026-10-28：点击提交后单独弹窗）——
 * 切片直通件且未配对源文件时拦截一次：配对 → 自动继续提交；跳过 → 原样提交。
 * 模型直投单（STEP/STL）或已配对则不弹。
 */
function askSourceFileThenSubmit(file) {
  const dlg = document.createElement('dialog');
  dlg.addEventListener('close', () => dlg.remove());
  // v108 文案重排（曼波 2026-11-14「提交链路有大问题」实案复盘）：原问句弹窗的
  // 「没有，直接提交」按钮被当成确认提交的继续按钮顺路点掉——上线以来 0 单配对成功
  // （全库 sourceFile=null、uploads 零新 STEP）。主次颠倒修正：选源文件=主按钮（推荐），
  // 跳过降级并把代价写明（特征降级为时长估计）
  dlg.innerHTML = `<h3 style="font-size:14px;margin-bottom:8px">📚 交切片前，先补上 STEP/STL 源文件（推荐）</h3>
    <div class="detail" style="margin-bottom:8px">你交的是切片文件（<b>${esc(file.name)}</b>）——它本身没有模型网格，学习库只能拿粗特征。两份一起交的话：<br>
    ✅ <b>源文件</b> → 真几何特征（悬空/接触/曲率全自动分析）<br>
    ✅ <b>切片文件</b> → 专家切片参数、预估时长、用料清单<br>
    系统自动配对，打印完成后回填真实结果——<b>一次交齐就是一条高质量训练素材</b>（摆向学习、参数拟合都吃它）。<br>
    <b>一盘多件</b>：这份切片切了多个模型？源文件<b>可以多选</b>——系统按几何指纹自动配对「哪个源文件是盘里哪件」，逐件入库。<br>
    <span style="color:var(--warn)">⚠️ 源文件不会被打印，只进训练库——不影响本单分发。</span></div>
    <div class="actions" style="margin-top:10px">
      <button class="ok" id="srcPick">📎 选择 STEP/STL 源文件（推荐）</button>
      <button class="mini" id="srcSkip">跳过——本单特征降级为时长估计</button>
    </div>
    <input type="file" id="srcInput" accept=".step,.stp,.stl,.obj" multiple style="display:none">`;
  document.body.appendChild(dlg);
  dlg.querySelector('#srcSkip').onclick = () => { dlg.close(); smConfirmThenSubmit(); };
  dlg.querySelector('#srcPick').onclick = () => dlg.querySelector('#srcInput').click();
  dlg.querySelector('#srcInput').addEventListener('change', () => {
    const files = Array.from(dlg.querySelector('#srcInput').files || []);
    dlg.close();
    if (files.length) {
      SOURCE_FILE = files.length === 1 ? files[0] : files; // v79 多源：数组形态（提交时逐个 append）
      renderSourceFileBar();
    }
    // v111 名称对账（曼波令）：对不上询问是否提交错——确认对上放行 / 交错了重选
    const mism = verifySourceNames(SOURCE_FILE, file.name);
    if (mism.length) {
      confirmSourceMismatch(mism, file.name,
        () => smConfirmThenSubmit(), // 确认对上：放行提交（v186 状态机确认后）
        () => { clearSourceFile(); askSourceFileThenSubmit(file); }); // 交错了：清掉重走弹窗
      return;
    }
    smConfirmThenSubmit();
  });
  dlg.showModal();
}

/**
 * 主上传框多选分流（v109，曼波实案修复）：此前主框 accept 收 .step 但 submitReservation
 * 只取 files[0]——多选「3mf+STEP」时第二个文件被静默丢弃（不上传不配对，0 痕迹）。
 * 现按扩展名分流：.3mf → 主文件（多份只取一份并提示）；.step/.stp/.stl/.obj → 并入
 * SOURCE_FILE 源文件配对（提交时随单上传）；其余提示忽略。
 */
function splitFileSelection() {
  const input = $('file');
  const files = Array.from(input.files || []);
  if (files.length <= 1) return; // 单选/清空走原路径
  const isSliced = (f) => /\.3mf$/i.test(f.name);
  const isSource = (f) => /\.(step|stp|stl|obj)$/i.test(f.name);
  const mains = files.filter(isSliced);
  const sources = files.filter(isSource);
  const others = files.filter((f) => !isSliced(f) && !isSource(f));
  const pick = mains[0] || files[0];
  const dt = new DataTransfer();
  dt.items.add(pick);
  input.files = dt.files; // 主框只留主文件——杜绝 files[1] 继续静默丢失
  if (mains.length > 1) toast(`多份切片只取「${pick.name}」——一次只交一份切片件`);
  if (sources.length) {
    SOURCE_FILE = SOURCE_FILE ? (Array.isArray(SOURCE_FILE) ? SOURCE_FILE : [SOURCE_FILE]) : [];
    for (const sf of sources) SOURCE_FILE.push(sf);
    renderSourceFileBar();
    toast(`📎 已配对 ${sources.length} 个 STEP/STL 源文件（随切片一起提交入库训练）`);
    // v111 名称对账（主框多选路径）：对不上弹确认（确认对上保留 / 交错了移除重选）
    const mism = verifySourceNames(sources, pick.name);
    if (mism.length) {
      confirmSourceMismatch(mism, pick.name,
        () => { /* 确认对上：保留 */ },
        () => {
          const keep = (Array.isArray(SOURCE_FILE) ? SOURCE_FILE : [SOURCE_FILE]).filter((f) => !mism.includes(f));
          SOURCE_FILE = keep.length ? keep : null;
          renderSourceFileBar();
        });
    }
  }
  if (others.length) toast(`已忽略不支持的文件：${others.map((f) => f.name).join('、')}`);
}

// ---------- v186 状态机提示接线（曼波令「把所有按钮可能的状态机都加入」） ----------
// 自建绑定（不碰 index-fleet.js 的 file change 链）：指定机改选/特种槽切换 → 按当下机队
// 状态告知结局（ok 级 SMUI 内部不弹）；提交链确认见 smConfirmThenSubmit。
(function () {
  function bind() {
    const ap = $('assignedPrinter');
    if (ap) {
      let tm = null;
      ap.addEventListener('change', () => {
        clearTimeout(tm); tm = setTimeout(smNotifyCurrent, 250); // datalist 选择/手打完字停顿即告知
      });
    }
    const tog = $('specialTrayToggle');
    if (tog) tog.addEventListener('change', () => setTimeout(smNotifyCurrent, 100));
    const sel = $('specialTraySelect');
    if (sel) sel.addEventListener('change', () => setTimeout(smNotifyCurrent, 100));
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
  else bind();
})();

function submitReservation() {
  const file = $('file').files[0];
  if (!file) return toast('请选择模型/切片文件');
  const gate = preflight();
  if (gate.length) return toast(gate.join('；'));
  // 切片件机型锁定（2026-11-06 曼波令）：探测名单有指纹时，手打的机名也必须在名单内
  // ——datalist 只是建议，文本框可自由输入，锁死在这里兜住（后端提交/审批链再拦一次）
  if (isSlicedFile() && SLICED_PROBE && SLICED_PROBE.machineModel && (SLICED_PROBE.allowedPrinters || []).length) {
    const chosen = $('assignedPrinter').value.trim();
    if (chosen && !SLICED_PROBE.allowedPrinters.some((p) => p.name === chosen)) {
      return toast(`「${chosen}」与切片机型 ${SLICED_PROBE.machineModel} 不兼容——只能选：${SLICED_PROBE.allowedPrinters.map((p) => p.name).join('、')}`);
    }
  }
  // 显式配对提醒（2026-10-28 曼波令）：切片直通件提交前拦一次问源文件
  if (isSlicedFile() && !SOURCE_FILE) return askSourceFileThenSubmit(file);
  smConfirmThenSubmit();
}

/** v186 提交前状态机确认：指定机/自动指认结局非 ok 时弹窗讲清后果，确认才发请求。
 *  SMUI 不可用（脚本加载失败）静默直提——提示件绝不卡死提交主链。 */
function smConfirmThenSubmit() {
  if (typeof SMUI === 'undefined') return doSubmit();
  const chosen = String($('assignedPrinter').value || '').trim();
  const args = smSubmitArgs();
  // 探测在途且未指定机：无可靠结局可演算——直接提交（后端提交链兜底），不弹误报窗
  if (!chosen && args.probePending) return doSubmit();
  const p = chosen
    ? SMUI.confirmDispatch(Object.assign({ printerName: chosen }, args.dispatch))
    : SMUI.confirmAuto(Object.assign({ candidates: args.auto.candidates, mode: args.auto.mode, noFingerprint: args.auto.noFingerprint }, args.dispatch));
  p.then((go) => { if (go) doSubmit(); });
}

function doSubmit() {
  const file = $('file').files[0];
  if (!file) return toast('请选择模型/切片文件');

  const fd = new FormData();
  fd.append('file', file);
  if (SOURCE_FILE) for (const sf of (Array.isArray(SOURCE_FILE) ? SOURCE_FILE : [SOURCE_FILE])) fd.append('sourceFile', sf); // CAD 源文件配对（2026-10-27；v79 多源逐个 append）
  fd.append('materialType', $('materialType').value.trim());
  fd.append('color', $('color').value.trim());
  fd.append('assignedPrinter', $('assignedPrinter').value.trim());
  fd.append('quantity', $('quantity').value || 1);
  // v124 特种槽手动指定（曼波令）：开关勾选且已选槽时随单下发——后端轻校验（机队存在性）
  // 后存单 prefTray={slot}，审批/分发链「指定即权威」沿用（材料校验跳过）。
  // 注意：/api/reservations 是 multipart 路由（multer 文本字段=纯字符串），后端
  // String(body.prefTray.slot || body.prefTray) 对 JSON 串不解包（'{"slot":"AMS 2"}'.slot
  // = undefined → 整串被当槽名匹配 → 400）——这里直接给纯槽名，走后端 || body.prefTray
  // 兜底分支（实测该形态才能通过机队存在性校验；后端将来补 JSON.parse 亦兼容）
  if ($('specialTrayToggle').checked && $('specialTraySelect').value) {
    fd.append('prefTray', $('specialTraySelect').value);
  }
  // 3mf 直通不提交勾选（切片参数内嵌）；需求链路提交标签
  // 工况勾选与 3D 标注**切片直通单同样提交**（2026-10-16 曼波定：切片参数由工况×几何共同
  // 决定，纯 3mf 无标注入库无意义——直通单的勾选不作定档、仅作样本底料）
  fd.append('selection', JSON.stringify(collectSelection()));
  if (ANNOTATOR) fd.append('spatial', JSON.stringify(ANNOTATOR.getAnnotations()));
  // 放置平面随单存档（2026-10-16）：经「放置平面」调整过则下发四元数——标注坐标在放置后的
  // 朝向帧里，此四元数即两者换算桥（未来切片烘焙用；3mf 直通单文件内已烘朝向，此值仅标注解义用）
  if (ANNOTATOR && ANNOTATOR.getPlacement()) fd.append('placement', JSON.stringify(ANNOTATOR.getPlacement()));
  // STL 体检快照随单入档（学习回路底料；3mf 无此项）
  if (!isSlicedFile() && MODEL_FEATURES && MODEL_FEATURES.ok) fd.append('modelFeatures', JSON.stringify(MODEL_FEATURES));

  const btn = $('submitBtn'); btn.disabled = true; $('submitHint').textContent = '上传中 0%';
  // XHR 而非 fetch：大文件（≤200MB）需要 upload.onprogress 进度条
  const xhr = new XMLHttpRequest();
  xhr.open('POST', '/api/reservations');
  xhr.upload.onprogress = (e) => {
    if (e.lengthComputable) $('submitHint').textContent = `上传中 ${Math.round((e.loaded / e.total) * 100)}%`;
  };
  xhr.onload = () => {
    btn.disabled = false;
    try {
      const data = JSON.parse(xhr.responseText || '{}');
      if (xhr.status === 401) { ME = null; renderIdentity(); $('submitHint').textContent = ''; return toast('登录已过期，请重新登录'); }
      if (xhr.status < 200 || xhr.status >= 300) {
        $('submitHint').textContent = '';
        return toast('❌ ' + (data.details || []).concat([data.error]).filter(Boolean).join('；'));
      }
      toast(`✅ 已提交 ${data.id}${data.queueHint ? '——' + data.queueHint : '，等待审批'}${(data.precheckWarnings || []).length ? '；⚠️ ' + data.precheckWarnings.join('；') : ''}`);
      $('file').value = ''; $('submitHint').textContent = '';
      clearSourceFile();
      specialTrayReset(); // v124 特种开关与选择一并重置（updateSlicedMode 内 isSlicedFile 已为 false 也会兜底）
      updateSlicedMode();
      analyzeModel(); // 文件已清空：收起体检面板、清掉快照（value 置空不触发 change，手动补）
      loadAnnotator(); // 收起 3D 标注区、清标注态
      saveSelMemory();
      loadList();
    } catch { $('submitHint').textContent = ''; toast('❌ 服务响应异常'); }
  };
  xhr.onerror = () => { btn.disabled = false; $('submitHint').textContent = ''; toast('❌ 网络错误，提交失败'); };
  xhr.send(fd);
}

