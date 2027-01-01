// D 线路由拆分第一步（2026-12-05 G 工位）：printers 路由组——原 index.js 全部
// /api/printers/* 端点整体迁入（32 个），index.js 只留一行挂载。
//
// ⚠️ 组内纪律（历史事故锚，DEVLOG:14）：/api/printers/available 曾被 /:id 遮蔽——
//    **字面路径（available/history/ams-sync…）永远排在 :id 路由之前**。
//    Express 按注册序匹配，本文件内路由顺序即匹配顺序，新增字面路径必须插到
//    第一条 :id 路由之前，不得追加到文件尾部。
//
// ⚠️ 挂载顺序：index.js 的 app.use('/api/printers', …) 必须保持在原 :id 路由
//    所在的相对位置（reservations 路由之后、dispatch 路由之前）——见 index.js 挂载点注释。
//
// 辅助函数纪律：findApiPrinter/getSliceLayers 从 ./shared 导入（index.js 留守的
// WS upgrade 与预约端点共用同一份），禁止在本文件复制第二份。
const express = require('express');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { requireUser } = require('../auth');
const { requirePrinterPerm, requirePrinterPermAuto, filterFleetForUser } = require('./permGuard');
const permStore = require('../services/permStore'); // v220 可见性过滤
const config = require('../config');
const dispatcher = require('../services/dispatcher');
const reservationService = require('../services/reservation');
const printerManager = require('../printer/manager');
const { BAMBU_FILAMENT_PRESETS, amsHasFilament } = require('../printer/client');
const FlashforgeClient = require('../printer/flashforge');
const { findApiPrinter, getSliceLayers } = require('./shared');
const { STATE_SETS } = require('../printer/capabilities');

const router = express.Router();

// ---------- 字面路径段（:id 之前——遮蔽事故防线，见文件头纪律） ----------

// 机队清单（登录即可）
router.get('/', requireUser(), (req, res) => {
  try {
    const printers = printerManager.getApiStates();
    // v220 机队可见性过滤（曼波令「账号权限架构隔离」）：受控机（有授权涉及的打印机）
    // 仅对被授权用户可见；非受控机维持现状全可见。admin/api-token 全可见。
    const __visIds = permStore.visiblePrinterIds(req.user, printers.map((p) => p.id));
    const __fleet = __visIds === null ? printers : printers.filter((p) => __visIds.has(Number(p.id)));
    res.json(__fleet);
  } catch (err) {
    console.error('获取打印机状态失败:', err);
    res.status(500).json({ error: err.message });
  }
});

// 可用机清单（曾被 /:id 遮蔽的字面路径——DEVLOG:14 历史事故，永远在 :id 前）
router.get('/available', requireUser(), (req, res) => {
  try {
    const printersAll = printerManager.getAvailablePrinters();
    const __visIds = permStore.visiblePrinterIds(req.user, printersAll.map((p) => p.id));
    const printers = __visIds === null ? printersAll : printersAll.filter((p) => __visIds.has(Number(p.id)));
    // v240：getAvailablePrinters 是内部口径（原始对象含凭证）——出口剥 accessCode/serial
    res.json(printers.map(printerManager.toPublicDto));
  } catch (err) {
    console.error('获取可用打印机失败:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// 温度历史（v64 生命体征面板数据源）：全机队一次拉走（内存环形缓冲 ≈30 分钟 @5s 采样）
router.get('/history', requireUser(), (req, res) => {
  res.json(printerManager.getTempHistory());
});

// AMS 手动同步（v82 曼波令「ams 数据同步能力差」）：向全部在线拓竹机发 pushall 触发
// 全量重推（料盘/温度/任务），换料后不用等自然轮询；闪铸 HTTP 轮询本就准实时无需此操作
router.post('/ams-sync', requireUser(), async (req, res) => {
  try {
    res.json({ results: await printerManager.refreshAllAms() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// v181 全机型视频流监听归档：录像段索引尾部 200 条 + 本地缓冲/NAS 目录统计（reviewer+）——
// 板面视觉协作者按 机名/日期/档位(print|timelapse) 定位录像段。NAS 统计走 ssh du（10s 超时，
// NAS 掉线回 ok:false 不挂端点）；录像本体在 NAS（visual-archive/<机名>/<日期>/），本地仅缓冲。
router.get('/visual-archive/segments', requireUser('reviewer'), async (req, res) => {
  try {
    const summary = await require('../services/visualRecorder').getArchiveSummary();
    res.json(summary);
  } catch (err) {
    console.error('录像归档索引读取失败:', err);
    res.status(500).json({ error: err.message });
  }
});

// ---------- :id 路由段（字面路径已全部声明完毕，以下才允许 :id） ----------
// v220 打印机级权限闸（曼波令「账号权限架构隔离」）：/:id 及其全部子路径——
// GET=observe（无 observe=404 不泄露存在性），写操作=settings（无=403）。
// 非受控机（无授权涉及）维持现状放行；受控机走 resolvePrinterPerms 判定。
// ⚠ 与「板高位漂移转人工」（v218b）的交互：未标定机+板位漂移 → 转人工（安全优先）。
// v240 审查修复（架构工位 P0，01-01）：闸前补 requireUser()——req.user 只由 requireUser 赋值，
// 原挂法先于各路由的 requireUser 执行 → req.user 恒 undefined → 受控机对所有人（含 admin/
// api-token）一律 404 =「一设授权整机消失」（生产 perm-groups 已有 P1S 分组，一旦加 grant 即触发）。
// 同批：special-slots 两条 :id 路由原注册在闸之前（受控机名可读、写操作不吃机级 settings），
// 按「:id 路由全在闸后」口径下移。
router.use('/:id', requireUser(), requirePrinterPermAuto());

// v124 AMS 特种槽位隔离（曼波令）：观察台设置某机的隔离槽清单——自动分发永不碰，
// 仅提单「特种耗材开关」手动指定可入。GET=机队坞/观察台渲染，POST=admin 全量覆盖
router.get('/:id/special-slots', requireUser(), (req, res) => {
  try {
    const pr = (printerManager.getApiStates().find((p) => String(p.id) === String(req.params.id))
      || config.printers.find((p) => String(p.id) === String(req.params.id)));
    if (!pr) return res.status(404).json({ error: '打印机不存在' });
    res.json({ printer: pr.name, specialSlots: require('../services/specialSlotsStore').get(pr.name) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
router.post('/:id/special-slots', requireUser('admin'), (req, res) => {
  try {
    const pr = (printerManager.getApiStates().find((p) => String(p.id) === String(req.params.id))
      || config.printers.find((p) => String(p.id) === String(req.params.id)));
    if (!pr) return res.status(404).json({ error: '打印机不存在' });
    const slots = (req.body || {}).slots;
    // v240 审查修复（UI 工位 P1 D4）：畸形 body 不得落到 store.set 的「非数组=空清单=删键」——
    // 一次错请求清空整机隔离（fail-open）。必须显式传字符串数组；空数组=明确清空（合法）。
    if (!Array.isArray(slots) || slots.some((s) => typeof s !== 'string' || !s.trim())) {
      return res.status(400).json({ error: 'slots 必须是槽位名字符串数组（清空请传 []）' });
    }
    res.json(require('../services/specialSlotsStore').set(pr.name, slots));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// v186 状态机提示：指定机料位覆盖预检——文件用料逐条对该机实时料池（pure.materialCover，
// 内走 candidateTrays 单一真源）匹配。只读；提单/审批台选中指定机时前端据此弹「分发时会按
// 材料不匹配拒收」（指定机料不够=dispatcher err.rejection 确定性拒收+残件闸）。
// query types=逗号分隔用料类型（PETG-CF,PLA）；不可信态（失联/无料位）回 trusted:false
router.get('/:id/material-cover', requireUser(), (req, res) => {
  const st = printerManager.getApiStates().find((p) => String(p.id) === String(req.params.id));
  if (!st) return res.status(404).json({ error: '打印机不存在' });
  res.json(require('../services/dispatch/pure').materialCover(st, String(req.query.types || ''), String(req.query.exclude || '')));
});

// v135 当前件切片预览（曼波令「切片图像预览也要在状态页看到」）：找该机在打任务对应的
// 预约单（dispatch printing 池按 printerId 反查 recordId → 单据；机端直打/历史单无单据
// 时按 subtaskName 文件名匹配最近单）→ 复用切片分层链返回 层元数据+缩略图地址。
// 权限 reviewer+（切片链既有口径：/slice-layers、/thumbnail 同门槛）
router.get('/:id/job-preview', requireUser('reviewer'), async (req, res) => {
  try {
    const printerId = Number(req.params.id);
    const state = printerManager.getPrinterState(printerId);
    if (!state) return res.status(404).json({ error: '打印机不存在' });
    // ①在册任务直查（printing 池 → recordId）
    let recordId = null;
    try {
      const snap = dispatcher.getPrintingSnapshot();
      const hit = snap.find((t) => t.printer === state.name);
      if (hit) recordId = hit.recordId || null;
    } catch { /* 快照失败走文件名匹配 */ }
    // ②快照 DTO 无 recordId（getPrintingSnapshot 未透出）→ 状态层补查
    if (!recordId) {
      try {
        const printing = [...dispatcher.printing.entries()].find(([pid]) => String(pid) === String(printerId));
        if (printing) recordId = printing[1].recordId;
      } catch { /* 引擎内部态不可达 */ }
    }
    // ③文件名匹配兜底（机端直打/续打残留）：按 subtaskName/currentJob 匹配最近单据
    const wantFile = String(state.subtaskName || state.currentJob || '').trim();
    if (!recordId && wantFile) {
      const store = require('../services/reservationStore');
      const recs = store.list().filter((r) => (r.fileName || '').trim() === wantFile);
      if (recs.length) recordId = recs[recs.length - 1].id; // 最近一单
    }
    if (!recordId) return res.json({ printer: state.name, available: false, reason: '当前任务无对应预约单（机端直打或非系统派单）' });
    const rec = await reservationService.getReservationById(recordId);
    if (!rec) return res.json({ printer: state.name, available: false, reason: `单据 ${recordId} 不存在` });
    const layers = getSliceLayers(rec);
    const thumbOk = !rec.fileCleaned && rec.filePath && /\.3mf$/i.test(rec.fileName || '');
    if (!layers && !thumbOk) return res.json({ printer: state.name, available: false, reason: '单据文件不可读（已清理或非切片产物）' });
    const bounds = layers && layers.length ? layers.reduce((acc, l) => {
      const [a, b, c, d] = l.bounds;
      return [Math.min(acc[0], a), Math.min(acc[1], b), Math.max(acc[2], c), Math.max(acc[3], d)];
    }, [Infinity, Infinity, -Infinity, -Infinity]) : null;
    res.json({
      printer: state.name,
      available: true,
      recordId,
      applicationNo: rec.applicationNo || recordId,
      fileName: rec.fileName,
      thumbnail: thumbOk ? `/api/reservations/${encodeURIComponent(recordId)}/thumbnail` : null,
      count: layers ? layers.length : 0,
      bounds,
      layerNum: Number(state.layerNum) || 0,
      totalLayers: Number(state.totalLayers) || (layers ? layers.length : 0),
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 真机联调核对面（admin）：raw state 报文全量 + 连接/新鲜度元信息——AMS 报文形状、
// gcodeState 序列等「待真机核对」假设出错时，用它区分「报文假设错了」还是「解析错了」
router.get('/:id/debug', requireUser('admin'), (req, res) => {
  const debug = printerManager.getPrinterDebug(parseInt(req.params.id));
  if (!debug) return res.status(404).json({ error: '打印机不存在' });
  res.json(debug);
});

router.get('/:id', requireUser(), (req, res) => {
  try {
    const { id } = req.params;
    const printer = printerManager.getPrinterState(parseInt(id));
    if (!printer) {
      return res.status(404).json({ error: '打印机不存在' });
    }
    // v240：getPrinterState 是内部口径（原始对象含凭证）——出口剥 accessCode/serial
    res.json(printerManager.toPublicDto(printer));
  } catch (err) {
    console.error('获取打印机状态失败:', err);
    res.status(500).json({ error: err.message });
  }
});

// 打印机控制端点分级（2026-10-15 观察台 v55，曼波拍板）：
//   低危（暂停/恢复/灯/速度/风扇）= reviewer+；危险（停止/gcode/动机械）= admin
//   「动机械」（回原点/轴移动/校准/退料）另有状态门控：仅空闲/完成/故障态可发（canJogMachine）

// 动机械门控前置校验：非空闲态 409（前端按钮置灰为第一道，这里硬校验兜底）。
// v167 B 线迁移②：空闲集合改读 capabilities.STATE_SETS.idleOnly（单一事实源，
// 与 manager.canJogMachine 同源——此前两处各写一份字面数组）。409 语义与文案不变。
function requireIdleForMachine(printerId, res) {
  const st = printerManager.getPrinterState(printerId);
  if (!STATE_SETS.idleOnly.includes(String((st && st.gcodeState) || '').toUpperCase())) {
    res.status(409).json({ error: `打印机非空闲态（${st ? st.status : '未知'}），禁止动机械指令` });
    return false;
  }
  return true;
}

// v163 B 线死链退役（2026-12-05）：POST /:id/print（裸 gcode 文件直接开打）已删——
// 全仓 grep 实锤零前端/测试调用方，且裸 gcode 提交口 2026-11-06 已封死；其调用链
// manager.startPrintOnPrinter → 拓竹 client.startPrint 三层同批退役（manager/client
// 各留退役注释）。开打入口=分发引擎（提单）或 POST /:id/print-sdcard（admin+空闲门控）。

router.post('/:id/pause', requireUser('reviewer'), async (req, res) => {
  try {
    const { id } = req.params;
    // v240：记操作人——paused 事件据此识别「本系统下发的暂停」，不按机端自动暂停群播/熔断
    await printerManager.pausePrintOnPrinter(parseInt(id), { by: (req.user && (req.user.displayName || req.user.username)) || 'API', via: 'status-page' });
    res.json({ success: true });
  } catch (err) {
    console.error('暂停打印失败:', err);
    res.status(500).json({ error: err.message });
  }
});

router.post('/:id/resume', requireUser('reviewer'), async (req, res) => {
  try {
    const { id } = req.params;
    await printerManager.resumePrintOnPrinter(parseInt(id));
    res.json({ success: true });
  } catch (err) {
    console.error('恢复打印失败:', err);
    res.status(500).json({ error: err.message });
  }
});

// 停止打印（admin，2026-10-16 曼波真单批）：下发后**验证机器是否真的离开打印态**——
// 「指令被收下但机器没停」此前是黑盒（stop 回执 success 不等于停机）；按机器实际状态
// 如实回报（stopped/state/note），前端按结果提示，不再一律显示「已下发」
router.post('/:id/stop', requireUser('admin'), async (req, res) => {
  const id = parseInt(req.params.id);
  console.log(`[停止] 收到停止请求 printer=${id}`);
  try {
    const gone = ['PRINTING', 'RUNNING', 'PAUSE', 'PREPARE', 'RESUME'];
    const readState = () => {
      const st = printerManager.getPrinterState(id);
      return st ? String(st.gcodeState || '').toUpperCase() : '';
    };
    const before = readState();
    const tracked = dispatcher.hasPrintingTask(id);
    if (!gone.includes(before) && !tracked) {
      return res.json({ success: true, wasPrinting: false, stopped: true, state: printerManager.getPrinterState(id)?.status || '', note: '机器当前未处于打印状态，无需停止' });
    }
    // 人工停机意图：系统停止没有 0300-400C 码，标记后 failed/idle 事件按「已取消」收尾
    dispatcher.markHumanStop(id, '控制台停止');
    let stopResult = null;
    try {
      stopResult = await printerManager.stopPrintOnPrinter(id);
    } catch (err) {
      dispatcher.clearHumanStop(id); // 指令没发出去，别把后续真实失败误判成人工取消
      throw err;
    }
    // 状态验证：≤10s 内离开打印/暂停/准备态视为已停止（H2 状态转换慢是已知特性）。
    // 闪铸（热修45）：两步式停止要 pause 停稳再 cancel，且 canceling 归一 IDLE——
    // 判停口径改「到 IDLE」、窗口放宽 30s（PAUSE 只是两步式的中间态，不算停成）
    const isFf = (printerManager.getPrinterState(id) || {}).brand === 'flashforge';
    let stopped = false;
    for (let i = 0; i < (isFf ? 15 : 5); i++) {
      await new Promise((r) => setTimeout(r, 2000));
      if (isFf ? readState() === 'IDLE' : !gone.includes(readState())) { stopped = true; break; }
    }
    if (!stopped) dispatcher.clearHumanStop(id); // 机器未响应停止，撤销意图
    const st = printerManager.getPrinterState(id);
    // 停止确认生效 → 立即按人工取消落「已取消」（不等后续 failed/idle 事件）
    const cancelledRecordId = stopped ? await dispatcher.finalizeHumanStop(id, '控制台停止') : null;
    res.json({
      success: true,
      wasPrinting: true,
      stopped,
      state: st ? st.status : '',
      cancelled: Boolean(cancelledRecordId),
      recordId: cancelledRecordId || undefined,
      note: stopped ? undefined
        : (stopResult && stopResult.cancelSent === false
          ? '固件未响应暂停指令，已跳过取消（该固件对运行中任务直接取消会触发重打）——请到打印机屏幕上停止'
          : '指令被机器受理但状态未变化——请查看机器屏幕（固件可能未响应停止指令）'),
    });
  } catch (err) {
    console.error('停止打印失败:', err);
    res.status(400).json({ error: err.message });
  }
});

// 清除任务错误残留（admin，2026-10-16 曼波真单批）：H2 固件取消/失败后残留 FAILED
// 会挡住分发匹配——本端点发 clean_print_error（停止态等价屏幕按掉报错，无物理动作）；
// 状态门沿用动机械口径（空闲/完成/故障放行，打印中/暂停/准备中一律拒绝）。
// 闪铸（2026-10-16 按钮批）：对应物=stateCtrl_cmd setClearPlatform——打印完成/取消后的
// 屏幕弹窗会挡住灯/暂停等控制，清屏等价屏幕上点掉弹窗（闪铸不做状态验证，如实标注）
router.post('/:id/clear-error', requireUser('admin'), async (req, res) => {
  const id = parseInt(req.params.id);
  // 请求可见性（2026-10-16：状态验证链最长约 1 分钟，防「点了没反应」无从排查）
  console.log(`[清残留] 收到清除请求 printer=${id}`);
  if (!requireIdleForMachine(id, res)) return;
  const st = printerManager.getPrinterState(id);
  const isFf = st && st.brand === 'flashforge';
  try {
    const r = await printerManager.cleanPrintErrorOnPrinter(id);
    if (isFf) {
      return res.json({
        success: true,
        screen: true, // 前端区分文案：闪铸=清屏弹窗（无状态验证）
        state: st.status,
        note: '已发送清屏指令（闪铸机型不做状态验证——屏幕弹窗是否已关闭以机器屏幕为准）',
      });
    }
    res.json({
      success: true,
      ...(r || {}),
      note: r && r.cleared === false
        ? '指令被机器受理但状态未变化：可在打印机屏幕处理该任务，或重启打印机电源'
        : undefined,
    });
  } catch (err) {
    console.error('清除打印错误失败:', err);
    res.status(400).json({ error: err.message });
  }
});

// 灯控（reviewer+）：body {on, lamp: 'chamber'|'work'}，缺省腔灯（闪铸忽略 lamp）
router.post('/:id/light', requireUser('reviewer'), async (req, res) => {
  try {
    const body = req.body || {};
    const on = Boolean(body.on);
    const lamp = body.lamp === 'work' ? 'work_light' : 'chamber_light';
    await printerManager.lightControlOnPrinter(parseInt(req.params.id), on, lamp);
    // 闪铸只控腔灯（flashforge.lightControl 无工作灯概念）——回执如实反映，不回一个机端没执行的 lamp
    const isFf = ((printerManager.getPrinterState(parseInt(req.params.id)) || {}).brand === 'flashforge');
    res.json({ success: true, light: on ? 'on' : 'off', lamp: isFf ? 'chamber_light' : lamp,
      ...(isFf && lamp !== 'chamber_light' ? { note: '闪铸仅腔灯，lamp 参数已忽略' } : {}) });
  } catch (err) {
    console.error('灯控失败:', err);
    res.status(500).json({ error: err.message });
  }
});

// 料信息写入选项（观察台编辑弹窗用）：拓竹=预设码表；C5P=21 料/24 色盘；AD5M 无料站
router.get('/:id/ams-options', requireUser(), (req, res) => {
  const pid = parseInt(req.params.id);
  const p = findApiPrinter(pid);
  if (!p) return res.status(404).json({ error: '打印机不存在' });
  if (p.brand === 'flashforge') {
    const station = String(p.model || '').toUpperCase().includes('CREATOR');
    return res.json({
      supported: station,
      materials: station ? FlashforgeClient.FILAMENT_MATERIALS : [],
      colors: station ? FlashforgeClient.FILAMENT_COLORS : null,
      note: station
        ? 'Creator 5 料站调色板（远程写入打印机本地；固件 1.9.9 实测该命令暂空转，成败以状态回读为准）'
        : 'AD5M 系列打印机没有料站/料信息字段（仅左右进料口），无处可写',
    });
  }
  return res.json({
    supported: true,
    materials: Object.keys(BAMBU_FILAMENT_PRESETS),
    colors: null,
    note: '拓竹 AMS/外挂槽位——远程写入打印机本地（回执 + 状态回读双重验证）',
  });
});

// 实时轴坐标（v163 D 工位接线，reviewer+）：闪铸 8899 ~M114 查询（已验证协议：
// ~ 前缀必须/免认证/一查询一连接）；拓竹暂无对应通道（MQTT 报文无坐标字段）
// v178 P0 修复：原 requireUser({role:'reviewer'}) 对象形态——allowedRoles.includes(user.role)
// 拿字符串找对象恒 false，reviewer 全 403 死给 admin（审查复现「需要 [object Object]」）
router.get('/:id/position', requireUser('reviewer'), async (req, res) => {
  try {
    const pos = printerManager.queryPrinterPosition(parseInt(req.params.id));
    res.json(pos);
  } catch (err) {
    const msg = String(err.message || err);
    res.status(msg.includes('不支持') || msg.includes('未注册') ? 400 : 500).json({ error: msg, ok: false });
  }
});

router.post('/:id/ams-setting', requireUser('admin'), async (req, res) => {
  try {
    const pid = parseInt(req.params.id);
    const p = findApiPrinter(pid);
    if (!p) return res.status(404).json({ error: '打印机不存在' });
    const body = req.body || {};
    const slot = typeof body.slot === 'string' ? body.slot.trim() : '';
    const type = typeof body.type === 'string' ? body.type.trim() : '';
    const hex = String(body.colorHex || '').replace(/^#/, '').toUpperCase();
    if (!slot) return res.status(400).json({ error: 'slot 必填（槽位名）' });
    if (!type) return res.status(400).json({ error: '料名必填' });
    if (!/^[0-9A-F]{6}$/.test(hex)) return res.status(400).json({ error: '颜色须为 6 位十六进制' });
    const result = await printerManager.setAmsFilament(pid, slot, type, hex);
    console.log(`[料信息] ${p.name} 槽「${slot}」→ ${type}/${hex} 回读${result.reflected ? '确认' : '未确认'}${result.noAck ? '（无回执）' : ''}`);
    res.json({ success: true, slot, type, colorHex: hex, reflected: result.reflected, noAck: result.noAck });
  } catch (err) {
    console.error('料信息写入失败:', err.message);
    res.status(400).json({ error: err.message });
  }
});

// 速度档（reviewer+）：body {level: 1-4}
router.post('/:id/speed', requireUser('reviewer'), async (req, res) => {
  try {
    await printerManager.setSpeedOnPrinter(parseInt(req.params.id), (req.body || {}).level);
    res.json({ success: true });
  } catch (err) {
    console.error('速度档下发失败:', err);
    res.status(400).json({ error: err.message });
  }
});

// 风扇（reviewer+）：body {kind: part|aux|chamber, speed: 0-255}
router.post('/:id/fan', requireUser('reviewer'), async (req, res) => {
  try {
    const { kind, speed } = req.body || {};
    await printerManager.setFanSpeedOnPrinter(parseInt(req.params.id), kind, speed);
    res.json({ success: true });
  } catch (err) {
    console.error('风扇下发失败:', err);
    res.status(400).json({ error: err.message });
  }
});

// gcode 直控（admin，危险面——页面有红色警示与确认）
router.post('/:id/gcode', requireUser('admin'), async (req, res) => {
  try {
    await printerManager.sendGcodeOnPrinter(parseInt(req.params.id), (req.body || {}).line);
    res.json({ success: true });
  } catch (err) {
    console.error('gcode 下发失败:', err);
    res.status(400).json({ error: err.message });
  }
});

// 回原点（admin + 仅空闲）
router.post('/:id/home', requireUser('admin'), async (req, res) => {
  const id = parseInt(req.params.id);
  if (!requireIdleForMachine(id, res)) return;
  try {
    await printerManager.homeOnPrinter(id);
    res.json({ success: true });
  } catch (err) {
    console.error('回原点失败:', err);
    res.status(400).json({ error: err.message });
  }
});

// 轴移动（admin + 仅空闲）：body {axis: x|y|z, distance: mm 带符号}
router.post('/:id/move', requireUser('admin'), async (req, res) => {
  const id = parseInt(req.params.id);
  if (!requireIdleForMachine(id, res)) return;
  try {
    const { axis, distance } = req.body || {};
    await printerManager.moveAxisOnPrinter(id, axis, distance);
    res.json({ success: true });
  } catch (err) {
    console.error('轴移动失败:', err);
    res.status(400).json({ error: err.message });
  }
});

// 校准（admin + 仅空闲）：body {type: 'full'|'level'|'vib'}，缺省全量
router.post('/:id/calibrate', requireUser('admin'), async (req, res) => {
  const id = parseInt(req.params.id);
  if (!requireIdleForMachine(id, res)) return;
  try {
    const type = (req.body || {}).type;
    if (type !== undefined && !['full', 'level', 'vib'].includes(type)) {
      return res.status(400).json({ error: '校准类型必须是 full/level/vib' });
    }
    // v196（12-21 P1S 实案）：全机校准（full）被固件拒，回包只有乱码 reason="error string"
    // ——实测 **AMS 槽全空时固件拒 full**（trays:{} existBits:"0"），而 level（自动调平）
    // 与 full 无关因此能过（P1S 上 level HTTP 200 成功、机器进 RUNNING 执行校准）。
    // 前置校验：full 且 AMS 无料时**提前**给人话错误（说明外挂料架不参与供料标定），
    // 别发出去等固件回乱码。**只在 AMS 槽位为空时拦**，不猜别的固件条件。
    // v225（12-27 曼波「这些交互按钮又坏了」）：v196 的预检读 st.raw.ams.trays——但
    // printerStates 上从无 raw 字段（raw 只在 client.getState()）→ trays 恒 {} →
    // amsEmpty 恒 true → 全量校准被 409 死锁（H2D/X1C AMS 满料照样弹「AMS 槽位为空」）。
    // 改读归一化 st.ams（= client.getAmsTrays()，v223 已剔幽灵外挂位）判有没有非外挂在料槽。
    const effType = type || 'full';
    if (effType === 'full') {
      try {
        const st = printerManager.getPrinterState(id) || {};
        const amsEmpty = !amsHasFilament(st);
        if (amsEmpty) {
          return res.status(409).json({
            error: '全机校准需要 AMS 内有料（固件用 AMS 供料路径标定）——当前 AMS 槽位为空。'
              + '请先把料装进 AMS 槽位再校准；只想做自动调平可改用 type=level。',
            amsEmpty: true,
            suggestion: 'type=level（自动调平，不需 AMS）',
          });
        }
      } catch (err) {
        // 取不到 AMS 信息不拦——放行让固件自己判（宁可试错也不要凭空拒绝）
      }
    }
    await printerManager.calibrationOnPrinter(id, type);
    res.json({ success: true, type: effType });
  } catch (err) {
    console.error('校准失败:', err);
    res.status(400).json({ error: err.message });
  }
});

// 退料（admin + 仅空闲）
router.post('/:id/unload', requireUser('admin'), async (req, res) => {
  const id = parseInt(req.params.id);
  if (!requireIdleForMachine(id, res)) return;
  try {
    await printerManager.unloadFilamentOnPrinter(id);
    res.json({ success: true });
  } catch (err) {
    console.error('退料失败:', err);
    res.status(400).json({ error: err.message });
  }
});

// ---------- 设备化扩展（v56）：温度 / AMS / 文件管理 ----------

// 目标温度（reviewer+，打印中可调）：body {kind: 'nozzle'|'bed', deg}
router.post('/:id/temp', requireUser('reviewer'), async (req, res) => {
  try {
    const { kind, deg } = req.body || {};
    if (kind === 'nozzle') await printerManager.setNozzleTempOnPrinter(parseInt(req.params.id), deg);
    else if (kind === 'bed') await printerManager.setBedTempOnPrinter(parseInt(req.params.id), deg);
    else return res.status(400).json({ error: 'kind 必须是 nozzle/bed' });
    res.json({ success: true, kind, deg: Number(deg) });
  } catch (err) {
    console.error('温度下发失败:', err);
    res.status(400).json({ error: err.message });
  }
});

// ============ 闪铸专属三命令（v163 B 线机会③，2026-12-05 端点接入）============
// 品牌守卫在 manager._flashforgeClient（拓竹调这三个人话拒绝）；回读验证 reflected
// 由协议层完成——端点如实透传，reflected:false 时 HTTP 202（受理未确认，客户端 UI
// 自行降级展示，不得当成功撒花——灯控「受理≠动作」前车之鉴）。
router.post('/:id/ff/speed', requireUser('reviewer'), async (req, res) => {
  try {
    const out = await printerManager.setFlashforgeSpeedOnPrinter(parseInt(req.params.id), (req.body || {}).mag);
    res.status(out.reflected ? 200 : 202).json(out);
  } catch (err) {
    console.error('闪铸速度下发失败:', err);
    res.status(400).json({ error: err.message });
  }
});

// body {percent: 0-100, kind: cooling|chamber|both（默认 cooling）}
router.post('/:id/ff/fan', requireUser('reviewer'), async (req, res) => {
  try {
    const { percent, kind } = req.body || {};
    const out = await printerManager.setFlashforgeFanSpeedOnPrinter(parseInt(req.params.id), percent, kind);
    res.status(out.reflected ? 200 : 202).json(out);
  } catch (err) {
    console.error('闪铸风扇下发失败:', err);
    res.status(400).json({ error: err.message });
  }
});

// body {nozzle?, bed?} 至少一项；deg=0 关闭该加热器
router.post('/:id/ff/temp', requireUser('reviewer'), async (req, res) => {
  try {
    const { nozzle, bed } = req.body || {};
    const out = await printerManager.setFlashforgeTempOnPrinter(parseInt(req.params.id), nozzle, bed);
    res.status(out.reflected ? 200 : 202).json(out);
  } catch (err) {
    console.error('闪铸温度下发失败:', err);
    res.status(400).json({ error: err.message });
  }
});

// AMS 切槽进料（reviewer+ + 仅空闲——进退料动机械）：body {amsId, trayId}
router.post('/:id/ams/switch', requireUser('reviewer'), async (req, res) => {
  const id = parseInt(req.params.id);
  if (!requireIdleForMachine(id, res)) return;
  try {
    const { amsId, trayId } = req.body || {};
    await printerManager.amsChangeFilamentOnPrinter(id, amsId, trayId);
    res.json({ success: true });
  } catch (err) {
    console.error('AMS 切槽失败:', err);
    res.status(400).json({ error: err.message });
  }
});

// /sdcard 文件清单（admin，拓竹 X1/H2D SFTP 通道）
router.get('/:id/files', requireUser('admin'), async (req, res) => {
  try {
    const files = await printerManager.listSdcardFilesOnPrinter(parseInt(req.params.id));
    res.json(files);
  } catch (err) {
    console.error('文件列表失败:', err);
    res.status(400).json({ error: err.message });
  }
});

// 删除 /sdcard 文件（admin，危险面）
router.post('/:id/files/delete', requireUser('admin'), async (req, res) => {
  try {
    const result = await printerManager.deleteSdcardFileOnPrinter(parseInt(req.params.id), (req.body || {}).name);
    res.json({ success: true, ...result });
  } catch (err) {
    console.error('文件删除失败:', err);
    res.status(400).json({ error: err.message });
  }
});

// /sdcard 文件直接开打（admin + 仅空闲）：body {fileName}——project_file 帧切片参数随文件
router.post('/:id/print-sdcard', requireUser('admin'), async (req, res) => {
  const id = parseInt(req.params.id);
  if (!requireIdleForMachine(id, res)) return;
  try {
    const { fileName } = req.body || {};
    const name = String(fileName || '');
    if (!name || /[\\/]/.test(name) || !/\.(3mf|gcode|gx|g)$/i.test(name)) {
      return res.status(400).json({ error: '非法文件名' });
    }
    await printerManager.startProjectOnPrinter(id, name, name);
    res.json({ success: true });
  } catch (err) {
    console.error('sdcard 开打失败:', err);
    res.status(400).json({ error: err.message });
  }
});

// ---------- 打印机画面通道（2026-10-14 纯内网批：观察台画面区） ----------
// 4A 拔线后打印机在 192.168.2.x，主网设备没有 31→2 静态路由的（手机等）看不了
// 直连流——统一走本服务代理，任何 31.x 设备都能看。登录可见（不放匿名面）。
// （WS upgrade 的 H.264 中继 handleCameraUpgrade 留守 index.js——upgrade 不走 express 路由）

// 闪铸 MJPEG 代理（v194 共享上游 fan-out）：闪铸固件 8080 摄像头流**只允许一个 TCP 客户端**
//（第二个连接被 RST，ffmpeg 报 End of file）。旧实现每客户端一条上游——观看台与录像
//（经本代理）尚可各占各的时机，但 2026-12-19 A5P 004 取件闸挂 9.8h 暴露第三类消费方：
// 视觉验收拍照（cameraSnapshots 直连 8080）被录像占位 RST，摘闸刚需被饿死。
// v194 改为 **per-printer 一条上游 + 多下游订阅者扇出**，全部消费方共享固件唯一名额：
//   · 背压：逐订阅者 throttled 标志，write 返回 false 即只丢该订阅者的帧——**绝不 pause
//     上游**（慢下游不得拖快下游，更不得拖录像的 -framerate F 自校准节拍，见 visualRecorder
//     头注；对齐 WS 中继 bufferedAmount 丢帧口径与拓竹分支的 drain 口径）；
//   · 保活：订阅者清零不立即关流——保活窗口内相机保持开（录像每 10 分钟一段、段间 ~5s
//     间隙会让旧「观看计数」瞬时归零误关流，拍照恰在间隙连入就没帧，12-19 事故族根因）；
//     窗口过后才关（省摄像头常开）；
//   · 重连：上游断开 → 结束全部订阅者（未发头 502 / 已发头 end，与旧口径一致，不挂死）→
//     指数退避自动重连、连上即清零、超次数上限即整会话放弃（v192 教训：紧循环重轰对
//     失联链路是持续加害；放弃后下一个订阅者重新冷启）；
//   · 开流解耦：相机开流（streamCtrl_cmd open/close，2026-10-16 实证 5M Pro 需显式开流）
//     与上游 TCP 分离——会话冷启开流一次 + 800ms 缓冲窗，窗口内重复订阅不重复开关。
const MJPEG_KEEPALIVE_MS = Number(process.env.MJPEG_KEEPALIVE_MS || 90 * 1000); // 保活窗口：≥录像段间隙与验收拍照节拍之和，env 可调
const MJPEG_WARMUP_MS = Number(process.env.MJPEG_WARMUP_MS || 800); // 冷启开流后的缓冲窗（沿 2026-10-16 实证口径）
const MJPEG_IDLE_TIMEOUT_MS = Number(process.env.MJPEG_IDLE_TIMEOUT_MS || 30 * 1000); // 上游空闲超时：30s 无帧=相机死流，按断开自愈
const MJPEG_RECONNECT_BASE_MS = Number(process.env.MJPEG_RECONNECT_BASE_MS || 2 * 1000); // 重连退避起步
const MJPEG_RECONNECT_MAX_MS = Number(process.env.MJPEG_RECONNECT_MAX_MS || 60 * 1000); // 重连退避封顶
const MJPEG_RECONNECT_MAX_ATTEMPTS = Number(process.env.MJPEG_RECONNECT_MAX_ATTEMPTS || 5); // 重连次数上限（2+4+8+16+32s≈1min，覆盖相机重启量级的恢复窗）
const MJPEG_FALLBACK_CT = 'multipart/x-mixed-replace; boundary=frame'; // 上游缺 Content-Type 时的兜底（旧口径）
const mjpegHubs = new Map(); // printerId → 共享会话（v194）

/**
 * 单台闪铸的 MJPEG 共享会话（纯状态机——建连/开关流经参数注入，纯逻辑单测不碰网络）。
 * 生命周期：首个订阅者触发 open()（开流→缓冲→建上游）→ 订阅者清零起保活倒计时（窗口内
 * 新订阅者即挂即收）→ 到点整会话拆除；上游断开全员结束 + 退避重连，超次拆除。dead 置位后
 * 一切动作静默（拆除竞态防重入）。
 */
function createMjpegHub(opts) {
  const {
    pid, name, connect, startStream, stopStream, persistent = false,
    keepAliveMs = MJPEG_KEEPALIVE_MS, warmupMs = MJPEG_WARMUP_MS,
    reconnectBaseMs = MJPEG_RECONNECT_BASE_MS, reconnectMaxMs = MJPEG_RECONNECT_MAX_MS,
    reconnectMaxAttempts = MJPEG_RECONNECT_MAX_ATTEMPTS,
  } = opts;
  const tag = `[画面] ${name}`;
  const hub = {
    pid, name, persistent, subscribers: new Set(), upstream: null, contentType: null,
    keepAliveTimer: null, reconnectTimer: null, reconnectAttempt: 0,
    opened: false, dead: false,
  };

  const clearReconnectTimer = () => {
    if (hub.reconnectTimer) { clearTimeout(hub.reconnectTimer); hub.reconnectTimer = null; }
  };
  const cancelKeepalive = () => {
    if (hub.keepAliveTimer) { clearTimeout(hub.keepAliveTimer); hub.keepAliveTimer = null; }
  };
  /** 订阅者清零 → 起保活倒计时（已有表在走则不动——续表语义由订阅方先 cancelKeepalive） */
  const maybeStartKeepalive = () => {
    // v235（2026-12-29 曼波「继续修相机链路」）：persistent 会话（Creator 5 系）无订阅者也
    // 不拆上游——C5P 相机 8080 单客户端，任何「断开/销毁上游」都可能把固件相机流挂死（历史
    // 反复「只活一会儿就死」的嫌疑）；保持一条上游常连，快照/观看共用扇出，断开只影响订阅者
    // 不碰相机。上游断线重连仍走退避，超次才 teardown（下次订阅冷启）。
    if (persistent) return;
    if (hub.dead || hub.subscribers.size > 0 || hub.keepAliveTimer) return;
    hub.keepAliveTimer = setTimeout(() => teardown('保活窗口已过，无订阅者'), keepAliveMs);
    if (hub.keepAliveTimer.unref) hub.keepAliveTimer.unref(); // 服务停机不被空会话吊住
  };

  /** 结束单个订阅者：未发头 502（错误文案沿旧口径）/ 已发头 end——上游断了不能挂死 */
  const endSubscriber = (sub, err) => {
    if (sub.ended) return;
    sub.ended = true;
    hub.subscribers.delete(sub);
    try {
      if (sub.started) sub.res.end();
      else sub.res.status(502).json({ error: `画面拉流失败（${name}）: ${err && err.message ? err.message : '上游断开'}` });
    } catch { /* 客户端已断——写响应失败无需处理 */ }
    maybeStartKeepalive();
  };

  /** 整会话拆除：摘注册表、关流、毁上游、结束残余订阅者（保活到期/重连放弃两路共用） */
  const teardown = (reason) => {
    if (hub.dead) return;
    hub.dead = true;
    cancelKeepalive();
    clearReconnectTimer();
    mjpegHubs.delete(pid); // 工厂与会话同文件——直接摘表（不在表里时 delete 幂等）
    for (const sub of [...hub.subscribers]) endSubscriber(sub, new Error(reason));
    const conn = hub.upstream;
    hub.upstream = null;
    if (conn) { try { conn.handle.destroy(); } catch { /* 已毁 */ } }
    if (stopStream) stopStream().catch(() => { /* 关流失败不影响下次冷启 */ });
    console.log(`${tag} 会话关闭：${reason}`);
  };

  /** 指数退避重连：min(base×2^(n-1), max)；超上限整会话放弃，等下一个订阅者重新冷启 */
  const scheduleReconnect = (err) => {
    if (hub.dead) return;
    hub.reconnectAttempt += 1;
    if (hub.reconnectAttempt > reconnectMaxAttempts) {
      teardown(`上游断开重连 ${reconnectMaxAttempts} 次未恢复（${err && err.message}）`);
      return;
    }
    const delay = Math.min(reconnectBaseMs * 2 ** (hub.reconnectAttempt - 1), reconnectMaxMs);
    console.warn(`${tag} 上游断开（${err && err.message}）——${Math.round(delay / 1000)}s 后重连（第 ${hub.reconnectAttempt}/${reconnectMaxAttempts} 次）`);
    hub.reconnectTimer = setTimeout(connectNow, delay);
    if (hub.reconnectTimer.unref) hub.reconnectTimer.unref();
  };

  const handleUpstreamDrop = (err) => {
    for (const sub of [...hub.subscribers]) endSubscriber(sub, err); // 全员结束，不挂死
    scheduleReconnect(err); // 会话保活期内自愈重连（0 订阅者时为下一位订阅者预热）
  };

  /** 建上游：conn.alive 幂等闸防「响应 error + end」双报文重复触发；同步抛错同路径收口 */
  function connectNow() {
    if (hub.dead) return;
    clearReconnectTimer();
    const conn = { alive: true, handle: null };
    hub.upstream = conn;
    const onDrop = (err) => {
      if (!conn.alive) return;
      conn.alive = false;
      if (hub.upstream !== conn) return; // teardown 已摘走/新连接已顶上——此报文作废
      hub.upstream = null;
      handleUpstreamDrop(err);
    };
    try {
      conn.handle = connect({
        onOpen: (ct) => {
          if (!conn.alive || hub.upstream !== conn) return;
          if (ct) hub.contentType = ct; // 缓存给后挂订阅者补头
          hub.reconnectAttempt = 0; // 连上即清零——下次断开从头退避
          // v235：上游流接通即刷新相机健康（清掉「📷 相机无响应·需现场断电重启」死标——
          // 相机恢复不需要等下一次视觉快照才发现）
          try { require('../services/cameraHealth').reportOk(name); } catch { /* 健康账失败不阻塞 */ }
        },
        onData: (chunk) => {
          if (!conn.alive || hub.upstream !== conn) return;
          fanOut(chunk);
        },
        onDrop,
      });
    } catch (err) {
      // 建连同步抛错（URL 非法等）：open() 是 fire-and-forget，不走这条收口就是
      // unhandledRejection 崩进程（v62 同类教训）
      conn.alive = false;
      hub.upstream = null;
      handleUpstreamDrop(err);
    }
  }

  /** 帧扇出：逐订阅者写；拥塞者只丢自己的帧——绝不 pause 上游（见块头注背压口径） */
  function fanOut(chunk) {
    for (const sub of hub.subscribers) {
      if (sub.ended || sub.throttled) continue;
      sub.start();
      let ok = true;
      try { ok = sub.res.write(chunk); } catch { endSubscriber(sub, new Error('下游写入失败')); continue; }
      if (ok === false) sub.throttled = true; // 等 drain 恢复，期间该订阅者丢帧
    }
  }

  /** 订阅：首个数据块到达即补头发帧（后挂者从当前帧起收——MJPEG 由 ffmpeg SOI 标记重同步） */
  hub.subscribe = (res) => {
    if (hub.dead) return false;
    const sub = { res, started: false, throttled: false, ended: false };
    sub.start = () => {
      if (sub.started || sub.ended) return;
      sub.started = true;
      try {
        res.setHeader('Content-Type', hub.contentType || MJPEG_FALLBACK_CT);
        res.setHeader('Cache-Control', 'no-cache');
      } catch { /* 头已发出——按已发头口径继续走 */ }
    };
    res.on('drain', () => { sub.throttled = false; }); // 拥塞恢复
    res.on('close', () => { // 客户端断开/响应收尾——末位摘除起保活
      if (sub.ended) return;
      sub.ended = true;
      hub.subscribers.delete(sub);
      maybeStartKeepalive();
    });
    hub.subscribers.add(sub);
    cancelKeepalive(); // 有人回来看——保活倒计时取消
    return true;
  };

  /** 会话冷启（首个订阅者触发，fire-and-forget，内部自捕获）：开流指令→缓冲窗→建上游。
   *  开流失败 fail-open 继续直连试（基础款 5M 无摄像头属预期，沿旧口径）；重连路径不走
   *  warmup（会话保活期内相机 believed 已开）。 */
  hub.open = async () => {
    if (hub.dead || hub.opened) return;
    hub.opened = true;
    try {
      if (startStream) await startStream();
    } catch (err) {
      console.warn(`${tag} 开流指令失败（继续尝试上游直连）:`, err.message);
    }
    await new Promise((r) => setTimeout(r, warmupMs));
    if (hub.dead) return; // 缓冲窗里会话被拆（末位订阅者秒断+保活过期竞态）——不再建连
    connectNow();
  };

  return hub;
}

/** 生产建连器：http.request 直连 8080 multipart 流（空闲超时→毁连接按断开处理——相机死流自愈出口） */
function httpUpstreamConnect(cameraUrl, idleTimeoutMs, h) {
  const req = http.request(cameraUrl, { timeout: idleTimeoutMs }, (up) => {
    h.onOpen(up.headers['content-type'] || null);
    up.on('data', h.onData);
    up.on('error', h.onDrop); // 毁连接后 end/err 双报文由 hub 侧幂等闸收口
    up.on('end', () => h.onDrop(new Error('上游流结束')));
  });
  req.on('timeout', () => req.destroy(new Error('上游空闲超时')));
  req.on('error', h.onDrop);
  req.end();
  return { destroy: () => req.destroy() };
}

/** 路由侧入口：取/建会话并订阅（建会话是同步段——并发请求不会各建一份互相顶名额） */
function subscribeMjpeg(p, res) {
  if (!p.cameraUrl) {
    // 客户端不在场（离线/半死）时 cameraUrl 为 null——直连必败，别进会话白挨 5 轮退避
    return res.status(502).json({ error: `画面拉流失败（${p.name}）: 无摄像头上游地址（打印机客户端不在线）` });
  }
  let hub = mjpegHubs.get(p.id);
  if (!hub) {
    const client = printerManager.getClient(p.id);
    // v227（手册核对，曼波 12-28「相机模块我觉得是你代码问题，从手册里看下」）：Creator 5 系列
    // 手册明确 streamCtrl_cmd 全系 no-op、8080 MJPEG 流常开 API 关不掉——该系列不发开/关流
    // 指令，直连 8080 取流；5M 系（A5P 需显式 open）保留原语义。
    const skipStreamCtrl = FlashforgeClient.isCreator5Model(p.model);
    hub = createMjpegHub({
      pid: p.id,
      name: p.name,
      connect: (h) => httpUpstreamConnect(p.cameraUrl, MJPEG_IDLE_TIMEOUT_MS, h),
      startStream: !skipStreamCtrl && client && typeof client.startCameraStream === 'function' ? () => client.startCameraStream() : null,
      stopStream: !skipStreamCtrl && client && typeof client.stopCameraStream === 'function' ? () => client.stopCameraStream() : null,
      // v235：Creator 5 系（常开流、单客户端）用持久上游——无订阅者也不拆连接（防断开把固件相机流挂死）
      persistent: skipStreamCtrl,
    });
    mjpegHubs.set(p.id, hub);
    hub.open().catch(() => { /* open 内部已自捕获——兜底防未处理拒绝 */ });
  }
  if (!hub.subscribe(res)) {
    // 极小竞态：会话恰在同步段内被拆（如重连放弃）——按无上游应答，客户端重试即冷启
    return res.status(502).json({ error: '画面会话不可用，请重试' });
  }
}

router.get('/:id/camera/mjpeg', requireUser(), async (req, res) => {
  // 审查修复（v62）：整段兜底——本 handler 是全仓唯一没有顶层 catch 的 async 路由，
  // tls.connect 配置异常等同步抛错会成 unhandledRejection 直接崩进程（同 WS upgrade 的教训）
  try {
  const pid = parseInt(req.params.id);
  const p = findApiPrinter(pid);
  if (!p) return res.status(404).json({ error: '打印机不存在' });
  if (p.camera !== 'mjpeg') return res.status(400).json({ error: `该机型画面通道为「${p.camera || '无'}」，不走 MJPEG` });
  if (p.brand === 'flashforge') {
    // v194：闪铸走共享会话 fan-out（见上方 createMjpegHub）——观看台/录像/视觉验收拍照
    // 共用同一条上游，不再每客户端一条互抢固件唯一的 8080 名额；订阅即返回，帧由会话推送
    subscribeMjpeg(p, res);
    return;
  }
  if (p.brand !== 'flashforge') {
    // 拓竹 P1/A1 摄像头（2026-10-17 A1 mini 实机新增）：6000 TLS+认证包 JPEG 帧流 →
    // 服务端重封装 multipart MJPEG（前端与闪铸同走 <img> 直显；~0.5fps 为机器实际出帧
    // 节拍）。每观看客户端独立上游连接，断开即销毁
    const camClient = printerManager.getClient(pid);
    if (!camClient || typeof camClient.openCameraJpegStream !== 'function') {
      return res.status(400).json({ error: `该机型（${p.model}）未实现 6000 帧流通道` });
    }
    let started = false;
    // 背压（审查修复 v62）：write 返回 false = 内核缓冲满（慢客户端）——实时流丢帧
    // 等待 drain，不在服务端内存堆积帧（对齐 WS 中继的 bufferedAmount 闸口径）
    let throttled = false;
    res.on('drain', () => { throttled = false; });
    const camStream = camClient.openCameraJpegStream(
      (jpeg) => {
        if (res.writableEnded || throttled) return;
        if (!started) {
          started = true;
          res.setHeader('Content-Type', 'multipart/x-mixed-replace; boundary=bambuframe');
          res.setHeader('Cache-Control', 'no-cache');
        }
        res.write(`--bambuframe\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpeg.length}\r\n\r\n`);
        res.write(jpeg);
        res.write('\r\n');
        throttled = res.writableNeedDrain === true;
      },
      (err) => {
        if (!started) res.status(502).json({ error: `画面拉流失败（${p.name}）: ${err.message}` });
        else res.end();
      }
    );
    req.on('close', () => { try { camStream.close(); } catch { /* 已关 */ } });
    return;
  }
  // （原「每客户端一条上游」的 http.request 直管道随 v194 共享会话退役——闪铸是唯一
  //  会流到此处的分支，已提前 return 走 subscribeMjpeg；拓竹帧流走上方分支，其余机型
  //  早经 400/404 拦截）
  } catch (err) {
    console.error(`[画面] mjpeg 通道异常:`, err.message);
    if (!res.headersSent) res.status(502).json({ error: `画面通道异常: ${err.message}` });
    else res.end();
  }
});

// v127 空板基准照（视觉自动判定的参照）：admin 采集当前板面为「空板基准」——
// 拍当前照存 standard-empty.jpg；判定板空时自校准更新。GET=基准状态（有无/时间）
// v155c/v155f 基准采集协议（H2D 脏基准+曝光漂移+板位低三实案）：统一走 _snapBestView——
// 带腔灯+1.5s 曝光稳定+黑帧拒收+lowBed 抬 Z 取最完全帧+精确归位，与验收帧同曝光同几何态。
// 此前裸拍不控灯不控时序：基准里带过件（白件实案）、基准曝光态漂离验收帧
// → dBright 爆炸假「有件」——基准质量=判定质量的地基
//
// v163 P1-7 采集防呆（2026-12-05）：此前采集无「板上真的没件」校验——对着带件板面
// 点采集=脏基准入库，后续全部「板空」判定以脏板为参照 → 系统性撞板。防呆层级：
//   ①有基准可比（重采）→ analyzeBedPlate 特征差分主判据——判有件/灰区/cautious 均
//     409 拒采（fail-closed：基准是地基，存疑宁可拒收）；
//   ②首采无基准 → analyzeBedPlate 内建的全画幅强有件否决器（绝对特征保守门：
//     edge≥15&blob≥15 / blob≥25 才拒，真空板不误伤——v133b 校准阈值），
//     另加 lowBed（板面在画面占比过小=盲区件看不见）护栏；黑帧护栏沿用下方 luma 检查；
//   ③lowBed 两态同拒（部分视野基准=盲区异物永久不可见）；
//   ④判定链异常 → 409 fail-closed。
// 运维强制口：body {"force":true}（兼容旧 {"force":"1"}）跳过防呆与暗帧拒收——本端点
// 本就 requireUser('admin')，force=纯 admin 口。
router.post('/:id/empty-baseline', requireUser('admin'), async (req, res) => {
  try {
    const fleet = printerManager.getApiStates().find((p) => String(p.id) === String(req.params.id));
    if (!fleet) return res.status(404).json({ error: '打印机不存在' });
    const forced = (() => { const f = (req.body || {}).force; return f === true || f === 1 || f === '1'; })();
    const r = await dispatcher._snapBestView(fleet.id, fleet.name, 'standard-empty-capture');
    if (!r.ok) return res.status(400).json({ error: r.error });
    // v158b P2-5：暗基准拒收——基准亮度 <60/255 会把黑帧护栏的相对门限拉到地板
    // （darkLimit=max(30, base×0.55)，P1S 暗基准 62.7 实案门限仅剩 34.5），护栏灵敏度报废
    // （v155e 在册未闭环项）。X1C 曝光补偿机型正常亮度 ~63-75，60 以下=真暗帧/灯控异常。
    // v171a（曼波令）：暗帧拒收改为**绝对**——force 亦不可跳（暗基准=护栏数学报废，
    // 不是「现场确认」能兜底的判定分歧；与 v171 统一守卫第①判据同口径）。
    const luma = await dispatcher._meanLuma(r.path).catch(() => null);
    const DARK_BASELINE_LIMIT = Number(process.env.VISUAL_BASELINE_MINLUMA || 60);
    const darkBaseline = luma != null && luma < DARK_BASELINE_LIMIT;
    if (darkBaseline) {
      return res.status(400).json({
        error: `基准照过暗（亮度 ${luma.toFixed(0)}/255 < ${DARK_BASELINE_LIMIT}）——黑帧护栏门限会被拉低报废，暗帧拒收不可跳（force 亦不收录）。请检查腔灯/曝光后重采`,
      });
    }
    // ---- P1-7 防呆：入库前先确认「板上真的没件」（照搬 dispatcher 系拍照→判定调用方式）----
    const ve = require('../services/visualEvidence');
    let verdict = null;
    let verdictErr = null;
    if (!forced) {
      try { verdict = await ve.analyzeBedPlate(fleet.name, r.path); }
      catch (err) { verdictErr = err; }
    }
    const hasBase = ve.hasBaseline(fleet.name);
    const judgeNote = forced
      ? '已跳过（force 强制口）'
      : (verdict && verdict.note) || `判定链异常：${verdictErr ? verdictErr.message : '无返回'}`;
    if (!forced) {
      const reject = (reason) => res.status(409).json({
        error: reason,
        judge: judgeNote,
        features: (verdict && verdict.features) || null,
      });
      if (verdictErr || !verdict) {
        // 判定链异常 fail-closed：链不可信时无从确认板空——脏基准=系统性撞板地基
        return reject(`板面判定链异常（${verdictErr ? verdictErr.message : '判定无返回'}）——无法确认板上没件，fail-closed 拒绝采集。现场确认干净后传 {"force":true} 强采`);
      }
      if (verdict.empty === false) {
        return reject('板面判定有件——拒绝采集基准（脏基准会让后续全部「板空」判定失真=系统性撞板）。请取件/清板后重采');
      }
      if (verdict.lowBed) {
        return reject('板面在画面中占比过低（lowBed，抬 Z 后仍不可见）——盲区里的件采不进基准，拒绝采集。请检查板位/相机视角后重采');
      }
      if (verdict.empty === true && verdict.cautious) {
        return reject('判空但构图大变/局部异常（cautious）——单帧可信度不足，拒绝采集。请等光照/板位稳定后重采，或现场确认后 {"force":true}');
      }
      if (verdict.empty === null) {
        if (hasBase) {
          return reject('板面无法自动确认干净（灰区/曝光漂移/基准可疑）——重采走 fail-closed 拒绝。请重试；现场确认干净后可 {"force":true} 强采');
        }
        // 首采：灰区是预期态（无基准可比，V2 判定器只回强有件否决）——保守门（否决器）
        // 未命中且板面可见即放行；能力所及的护栏（否决器/lowBed/黑帧）已全部走完
      }
    }
    // v171a 统一重采守卫（三口同规收口）：暗帧/带件强证据**绝对拒**（force 亦不可跳——
    // 带件板 luma 再高也不能进基准库）；软判据（cautious/光照降级/lowBed/门态/取件闸）
    // force 口跳过保留既有强采语义。非 force 口的防呆块已先行把关（守卫复查同帧判定，
    // 不重复差分）；首采灰区放行语义经 firstBaseline 透传保留。force 口守卫自查判定
    // 专为拿「带件强证据」——灰区/链异常仍按 force 语义放行。
    const guard = await dispatcher._guardBaselineCapture(fleet.name, r.path, forced ? null : verdict, {
      forced,
      firstBaseline: !hasBase,
      printerId: fleet.id,
    }).catch(() => ({ ok: false, reason: '守卫链异常（fail-closed 拒采）' }));
    if (!guard.ok) {
      return res.status(409).json({
        error: `基准守卫拒绝：${guard.reason}`,
        judge: judgeNote,
        features: (verdict && verdict.features) || null,
      });
    }
    // v171c：入库统一走 _commitBaseline（多域基准库扩域只改该方法，调用方不动）
    const { saved } = dispatcher._commitBaseline(fleet.name, r.path);
    // v200：板位档案与基准照同帧同源（曼波 12-21「所有机子的定制板位是你应该做的」）
    const bedProfile = await dispatcher._writeBedProfile(fleet.name, r.path, { source: 'manual-baseline-capture' });
    res.json({
      ok: true, printer: fleet.name, baseline: saved,
      bedProfile: bedProfile ? bedProfile.bed : null,
      luma: luma != null ? Math.round(luma) : null, darkWarning: darkBaseline,
      forced, firstBaseline: !hasBase, judge: judgeNote,
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
router.get('/:id/empty-baseline', requireUser(), (req, res) => {
  try {
    const fleet = printerManager.getApiStates().find((p) => String(p.id) === String(req.params.id))
      || config.printers.find((p) => String(p.id) === String(req.params.id));
    if (!fleet) return res.status(404).json({ error: '打印机不存在' });
    const ve = require('../services/visualEvidence');
    const file = ve.baselinePath(fleet.name);
    const exists = fs.existsSync(file);
    res.json({ printer: fleet.name, hasBaseline: exists, at: exists ? fs.statSync(file).mtime.toISOString() : null });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ---------- v240 视觉诊断面板数据口（曼波 01-01「管理系统 ui 继续设计和迭代 ui 并创造新功能落地」） ----------
// GET /:id/visual-status ——观察台「🔬 视觉诊断」面板一次拉齐（只读）：
//   plan      = 该机升板计划（dispatch/lift-config 真源；定高机 calibrated=true）
//   baseline  = 空板基准 provenance（拍摄协议/时间/来源）+ stale（协议与当前计划不一致）
//               ——01-01 X1C 误拦 7.5h 实案：基准=首拍高位帧、验收=完件后升板帧，不同 Z → 33% 像素差 + 细网格否决
//   lastVerdict   = 最近一次板面判定（visualEvidence 内存留痕，服务重启即清）
//   cameraHealth  = 相机通道健康度（v226）
//   receiptHold   = 取件闸（v99 三层语义）
//   directOut     = 直出模式（v237 env HOLD_AUTO_RELEASE_MS_<机名归一>：取件闸超时自动放行、无板面确认）
// 写操作走既有端点：重定基准 POST /:id/empty-baseline（admin，带板空防呆守卫）、立即巡检走既有巡检端点（admin，本文件 :id 路由段）。
// （注释里不写巡检端点字面路径——h2d-lift-config-test 用 indexOf 截取该路由段源码做锚）
router.get('/:id/visual-status', requireUser(), (req, res) => {
  try {
    const fleet = printerManager.getApiStates().find((p) => String(p.id) === String(req.params.id))
      || config.printers.find((p) => String(p.id) === String(req.params.id));
    if (!fleet) return res.status(404).json({ error: '打印机不存在' });
    const ve = require('../services/visualEvidence');
    const { resolveLiftPlan } = require('../services/dispatch/lift-config');
    const plan = resolveLiftPlan(fleet);
    const file = ve.baselinePath(fleet.name);
    const exists = fs.existsSync(file);
    // 键算法与 acceptance sweep（v237）/ manager getApiStates（v240 holdAutoReleaseMs）同口径
    const pKey = String(fleet.name || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const autoMs = Number(process.env['HOLD_AUTO_RELEASE_MS_' + pKey] || 0);
    const directOn = Number.isFinite(autoMs) && autoMs > 0;
    let hold = null;
    try { hold = require('../services/dispatcher').listReceiptHold().find((h) => String(h.printerId) === String(fleet.id)) || null; } catch { hold = null; }
    res.json({
      printer: fleet.name,
      plan: { key: ve.liftPlanKey(plan), desc: plan.desc, calibrated: plan.calibrated === true, dir: plan.dir, stepMm: plan.stepMm, steps: plan.steps },
      baseline: {
        exists,
        at: exists ? fs.statSync(file).mtime.toISOString() : null,
        provenance: exists ? ve.readBaselineProvenance(fleet.name) : null,
        stale: exists ? ve.baselineProvenanceStale(fleet.name, plan) : null,
      },
      lastVerdict: ve.getLastVerdict(fleet.name),
      cameraHealth: fleet.cameraHealth || null,
      receiptHold: hold,
      directOut: { enabled: directOn, autoReleaseMs: directOn ? autoMs : null },
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ---------- v200 板位档案端点（曼波 12-21「所有机子的定制板位是你应该做的」） ----------
// GET  /:id/bed-profile ——读该机板位档案 + 当前生效容差 + 与最近一帧的比对结果
// POST /:id/bed-profile ——重新标定该机板位（现拍一帧 → 写档案）
//   ⚠ 标定语义：档案描述「该机空板时板面在画面里的几何」。板被挪动/重装/翘起后，
//     必须重标——否则板位闸会一直判「构图不可比」把判空全封锁（保守方向，不会撞板，
//     但单会一直挂闸）。标定前请确认板上无件、且板位已回到正常状态。
router.get('/:id/bed-profile', requireUser('admin'), async (req, res) => {
  try {
    const fleet = printerManager.getApiStates().find((p) => String(p.id) === String(req.params.id))
      || config.printers.find((p) => String(p.id) === String(req.params.id));
    if (!fleet) return res.status(404).json({ error: '打印机不存在' });
    const bp = require('../services/bedProfile');
    const ve = require('../services/visualEvidence');
    const profile = bp.readBedProfile(fleet.name);
    const tol = bp.tolerancesFor(fleet.name);
    // 最近一帧的比对（用快照目录里最新的一张 .jpg）
    let current = null;
    let cmp = null;
    try {
      const dir = path.dirname(ve.baselinePath(fleet.name));
      const files = fs.existsSync(dir)
        ? fs.readdirSync(dir).filter((f) => f.endsWith('.jpg') && f !== 'standard-empty.jpg')
          .map((f) => ({ f, m: fs.statSync(path.join(dir, f)).mtimeMs }))
          .sort((a, b) => b.m - a.m)
        : [];
      if (files.length) {
        const bed = await ve.bedGeometry(path.join(dir, files[0].f));
        current = { file: files[0].f, bed };
        if (profile && bed) cmp = bp.compareBedPosition(profile, bed, fleet.name);
      }
    } catch (err) { current = { error: err.message }; }
    res.json({
      printer: fleet.name,
      hasProfile: Boolean(profile),
      profile: profile ? profile.bed : null,
      savedAt: profile ? profile.savedAt : null,
      source: profile ? profile.source : null,
      // v201 窗口通道逐机阈值（无 calib = 该机窗口通道未启用 → 判定与 v199 一致）
      calib: profile && profile.calib ? profile.calib : null,
      windowChannelEnabled: Boolean(profile && profile.calib
        && (profile.calib.occDark || profile.calib.occEdge || profile.calib.occChroma)),
      // 板位漂移闸状态（默认关——实测同机合法漂移 ≥ 事故漂移，见 bedProfile.js 头注）
      bedGateEnabled: bp.gateEnabled(fleet.name),
      tolerance: tol,
      current,
      compare: cmp,
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
router.post('/:id/bed-profile', requireUser('admin'), async (req, res) => {
  try {
    const fleet = printerManager.getApiStates().find((p) => String(p.id) === String(req.params.id));
    if (!fleet) return res.status(404).json({ error: '打印机不存在' });
    const WORKING = ['打印中', '暂停', '准备中', '切片中'];
    if (WORKING.includes(fleet.status)) {
      return res.status(409).json({ error: `${fleet.name} 当前 ${fleet.status}——在打机不标定板位` });
    }
    const dispatcher = require('../services/dispatcher');
    const r = await dispatcher._snapBestView(fleet.id, fleet.name, 'bed-profile-capture');
    if (!r.ok) return res.status(400).json({ error: r.error });
    const profile = await dispatcher._writeBedProfile(fleet.name, r.path, { source: 'manual-bed-profile' });
    if (!profile) {
      return res.status(409).json({ error: '板面定位失败（该帧画面无足够均质区域）——无法标定板位，请检查相机视角/照明后重试' });
    }
    res.json({ ok: true, printer: fleet.name, profile: profile.bed, savedAt: profile.savedAt, snap: r.path });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ---------- 视觉巡检端点（v179 曼波令「巡检视觉模块+跑通升板回板策略」） ----------
// GET /:id/visual-inspect?lift=0|1（admin）——无副作用巡检：带灯快照+亮度+判定链全景，
// 零入库/零摘闸/零验收语义。默认**不动机械**（lift=0：lowBed 时只走软复审/原帧）；
// lift=1 且拓竹系+canJogMachine 合法态才允许 _snapBestView 真升板（按机型配置的
// 方向/步长梯度带灯重拍+精确归位——v195 H2D 负方向标定）——升板回板全链的真机验证
// 入口。v195 门禁三分支：挂闸机（板面待确认语义）可抬板复查，manual- 运维闸与
// 在打机一律拒绝。在打机（打印中/暂停/准备中/切片中）整体拒绝（巡检开灯/拍照
// 不打架原则，灯常闭策略）。
router.get('/:id/visual-inspect', requireUser('admin'), async (req, res) => {
  try {
    const fleet = printerManager.getApiStates().find((p) => String(p.id) === String(req.params.id));
    if (!fleet) return res.status(404).json({ error: '打印机不存在' });
    const lift = req.query.lift === '1' || req.query.lift === 'true';
    const WORKING = ['打印中', '暂停', '准备中', '切片中'];
    if (WORKING.includes(fleet.status)) {
      return res.status(409).json({ error: `${fleet.name} 当前 ${fleet.status}——在打机不巡检（曼波令），等工作态结束再来` });
    }
    const ve = require('../services/visualEvidence');
    const dispatcher = require('../services/dispatcher');
    const { canLiftForInspect } = require('../services/dispatch/lift-config');
    const st = printerManager.getPrinterState(fleet.id) || fleet;
    // v195（003 卡单链路）门禁修订：「挂闸机不抬 Z」放宽为三分支——闸语义=板面待确认，
    // 升板复查正是确认手段（闸状态不变、拍完精确归位），闸机（单据/external/recover-）
    // 允许抬板；在打机（canJogMachine 只放 IDLE/FINISH/FAILED）与 manual- 运维闸仍拒绝
    // （撞板风险与运维意图优先，绝不放宽）。判定收编 lift-config.js 纯函数（单测覆盖）。
    const canLift = lift && canLiftForInspect({
      brand: st.brand,
      jogOk: printerManager.canJogMachine(st.gcodeState),
      gate: dispatcher.receiptHold.get(Number(fleet.id)) || null,
    });
    // ① 首拍（带灯+黑帧护栏）——lift 走 _snapBestView（内含 lowBed 梯度抬 Z+精确归位）；
    //    默认路径用 _snapWithLight 单拍（零机械动作），lowBed 时软复审/原帧
    const snap = canLift
      ? await dispatcher._snapBestView(fleet.id, fleet.name, 'inspect')
      : await dispatcher._snapWithLight(fleet.id, fleet.name, 'inspect');
    const out = {
      printer: fleet.name, brand: st.brand, gcodeState: st.gcodeState || null,
      status: fleet.status, receiptHold: dispatcher.receiptHold.get(Number(fleet.id)) || null,
      snap: { ok: !!snap.ok, error: snap.error || null, path: snap.ok ? snap.path : null },
      lift: { requested: lift, allowed: canLift, executed: canLift && snap.ok },
    };
    if (!snap.ok) return res.json({ ...out, verdict: null, note: `拍照失败：${snap.error}` });
    // ② 亮度+判定链全景（V2 本征+基准差分+软复审采信）
    out.snap.luma = await dispatcher._meanLuma(snap.path).catch(() => null);
    let verdict = null;
    try { verdict = await ve.analyzeBedPlate(fleet.name, snap.path); } catch (err) { verdict = { error: err.message }; }
    if (!verdict && snap.softVerdict) verdict = snap.softVerdict;
    // v180 门态标注（v179 疏漏补）：门开时画面含舱外景物，本征/差分结论都不可信
    // （v170p 门态护栏同源语义——验收链有护栏，巡检端点此前漏挂）
    out.doorOpen = st.doorOpen === true ? true : (st.doorOpen === false ? false : null);
    out.verdict = verdict ? {
      empty: verdict.empty, cautious: verdict.cautious || false, lowBed: verdict.lowBed || false,
      note: verdict.note || null, intrinsic: verdict.intrinsic || null,
      features: verdict.features ? {
        pixelDiff: verdict.features.pixelDiff, dEdge: verdict.features.dEdge,
        dBright: verdict.features.dBright, dDark: verdict.features.dDark,
      } : null,
    } : null;
    if (out.doorOpen === true && out.verdict) {
      out.verdict.doorOpenCaveat = '门开——画面含舱外景物，本帧判定不可信（v170p 同源）';
    }
    if (snap.softVerdict && verdict !== snap.softVerdict) out.softVerdict = { empty: snap.softVerdict.empty, note: snap.softVerdict.note };
    // ③ 基准状态（老化面）
    const bFile = ve.baselinePath(fleet.name);
    const bExists = fs.existsSync(bFile);
    out.baseline = {
      exists: bExists,
      ageHours: bExists ? Math.round((Date.now() - fs.statSync(bFile).mtime.getTime()) / 360000) / 10 : null,
    };
    res.json(out);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 防护②（D 线三件套之二）：启动时路由表自检——遍历本 router 注册序，任何字面路径
// 落在同方法首条 :id 路由之后即 fail-fast（require 时抛错进程起不来，比路由遮蔽静默回退
// 好排查：DEVLOG:14 /available 被 /:id 吞的事故形态不会再无声上线）。
// 注：遮蔽只发生在同 HTTP 方法内（Express 按方法×路径注册序匹配）——按方法分组比对
// （与 routes/reservations.js 同款自检，D 线第二步 2026-12-05 升级为方法敏感版）
  (function assertLiteralBeforeParam() {
    const routes = router.stack.filter((l) => l.route).map((l) => l.route);
    for (const method of ['get', 'post', 'put', 'delete']) {
      const paths = routes.filter((r) => r.methods[method]).map((r) => r.path);
      const firstParam = paths.findIndex((p) => p.startsWith('/:'));
      if (firstParam < 0) continue;
      const offenders = paths.slice(firstParam + 1).filter((p) => !p.startsWith('/:'));
      if (offenders.length) {
        throw new Error(`[printers 路由组] ${method.toUpperCase()} 字面路径 ${JSON.stringify(offenders)} 注册在 :id 之后——会被 :id 遮蔽（DEVLOG:14 事故形态），必须移到第一条 :id 路由之前`);
      }
    }
  })();

module.exports = router;

// 纯逻辑单测锚（test/mjpeg-fanout-test.js）：fan-out 会话状态机不连打印机——建连/开关流
// 经 createMjpegHub 参数注入，生产实现见上方 httpUpstreamConnect / subscribeMjpeg
module.exports._test = { createMjpegHub, mjpegHubs, MJPEG_KEEPALIVE_MS };
