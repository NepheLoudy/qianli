// D 线路由拆分第三步（2026-12-05）：dispatch 路由组——原 index.js 全部 /api/dispatch/*
// 端点（11 个注册）整体迁入，index.js 只留一行挂载。
//
// ⚠️ 组内纪律（同 printers/reservations 组）：字面路径永远排在第一条 :id 路由
//    （POST /queue/:id/nudge）之前——Express 按注册序匹配。搬家说明：原 index.js 里
//    POST /receipt/visual、/hold、/hold/release、/external/visual-release、/manual
//    注册在 :id 端点之后（路径段数不同、无实际遮蔽），按组纪律物理上移到字面段
//    （尾部自检 IIFE 拦任何漂移）；GET 无 :id 路由、原注册序保持不变。
//
// ⚠️ 挂载顺序：index.js 的 app.use('/api/dispatch', …) 必须保持在原注册区的相对位置
//    （printers 组挂载之后）——原 dispatch 端点注册序跨 external-jobs/chat 留守端点
//    穿插，但路径互不相交、无匹配耦合，挂载点取原 dispatch 首端点（queue/:id/nudge）
//    的位置即可；见 index.js 挂载点注释。
//
// 辅助函数纪律：durationBias 计算（v121 校准系数）经 ./shared 的 getDurationBias
// （与 routes/print.js 的 policy 窗口共用同一份），禁止复制第二份。
const express = require('express');
const { requireUser } = require('../auth');
const { checkPrinterPerm } = require('../routes/permGuard'); // v220 打印机级分发权限
const dispatcher = require('../services/dispatcher');
const { getDurationBias } = require('./shared');

const router = express.Router();

// ---------- 字面路径段（:id 之前——遮蔽防线，见文件头纪律） ----------

router.get('/queue', requireUser(), (req, res) => {
  res.json({
    queue: dispatcher.getQueueSnapshot(),
    printing: dispatcher.getPrintingSnapshot(),
    givenUp: dispatcher.listGivenUp(), // 重试耗尽待人工恢复（页面黄条 + 恢复按钮消费）
    receiptHold: dispatcher.listReceiptHold(), // 打完等回执闸（2026-10-28：页面显示「等待取件回执」）
    storageHold: dispatcher.listStorageHold(), // v112 存储熔断清单（审批台排队池 UI 消费）
    // v131 外部占用清单（机端直打感知——曼波令 2026-11-22）：审批台/诊断可见
    externalBusy: [...dispatcher.externalBusy.entries()].map(([pid, info]) => ({ printerId: pid, file: info.file, at: info.at, event: info.event })),
    // v121 抓手③（曼波令）：机×料时长校准系数随队列透出——排队池 ETA 用机校准值
    durationBias: getDurationBias(),
  });
});

// v240 分发流水线（曼波 01-01「管理系统 ui 继续设计和迭代 ui 并创造新功能落地」）：
// 数据看板「🧭 分发流水线」卡片的数据口——「卡在哪、卡了多久、谁被谁挡住」此前要翻
// 队列页/审批台/机队卡三处拼。分桶规则全在纯函数 pure.pipelineStages（单测直测），
// 本端点只负责把三份快照按它要的形状拼起来；字面路径，留在 :id 段之前（组纪律）。
router.get('/pipeline', requireUser(), (req, res) => {
  try {
    const { pipelineStages } = require('../services/dispatch/pure');
    const printerManager = require('../printer/manager');
    // 机队只透出分桶要用的四个字段——不带 host/accessCode/serial（凭证不出服务端）
    // v241 机队可见性过滤（D 域审查 N2，走 permGuard.filterFleetForUser 单一口径）：受控机
    // 相关单据对无 observe 权用户隐藏——与 /api/printers 机队过滤同口径，防 pipeline 侧读出
    // 受控机存在性与在打内容（queue/printing 按机名、holds/storageHold 按 printerId）。
    const fleetFiltered = require('./permGuard').filterFleetForUser(req.user, printerManager.getApiStates());
    const fleet = fleetFiltered.map((p) => ({
      id: p.id, name: p.name, stateStale: !!p.stateStale, holdAutoReleaseMs: p.holdAutoReleaseMs ?? null,
    }));
    const visNames = new Set(fleet.map((p) => String(p.name)));
    const visIds = new Set(fleet.map((p) => Number(p.id)));
    const inFleetByName = (t) => {
      const name = t.assignedPrinter || t.printer; // queue 用 assignedPrinter、printing 用 printer（纯函数注释口径）
      return !name || visNames.has(String(name)); // 未指定机的单不涉受控机信息，放行
    };
    const inFleetById = (t) => !t.printerId || visIds.has(Number(t.printerId));
    const body = pipelineStages({
      now: Date.now(),
      fleet,
      queue: dispatcher.getQueueSnapshot().filter(inFleetByName),
      printing: dispatcher.getPrintingSnapshot().filter(inFleetByName),
      holds: dispatcher.listReceiptHold().filter(inFleetById),
      holdAt: dispatcher.receiptHoldAt,
      visualPending: [...dispatcher.visualPending.keys()],
      storageHold: dispatcher.listStorageHold().filter(inFleetById),
      givenUp: dispatcher.listGivenUp().filter(inFleetByName),
    });
    res.json(Object.assign({ at: Date.now() }, body));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
// app.get('/api/dispatch/queue')——Express 先注册先匹配，第二份恒为死注册，不构成
// 行为差异；D 线拆分照原序搬运，去留待专门批次裁定，此处不得静默合并）
router.get('/queue', requireUser(), (req, res) => {
  res.json({
    queue: dispatcher.getQueueSnapshot(),
    printing: dispatcher.getPrintingSnapshot(),
    givenUp: dispatcher.listGivenUp(), // 重试耗尽待人工恢复（页面黄条 + 恢复按钮消费）
    receiptHold: dispatcher.listReceiptHold(), // 打完等回执闸（2026-10-28：页面显示「等待取件回执」）
    storageHold: dispatcher.listStorageHold(), // v112 存储熔断清单（审批台排队池 UI 消费）
    // v131 外部占用清单（机端直打感知——曼波令 2026-11-22）：审批台/诊断可见
    externalBusy: [...dispatcher.externalBusy.entries()].map(([pid, info]) => ({ printerId: pid, file: info.file, at: info.at, event: info.event })),
    // v121 抓手③（曼波令）：机×料时长校准系数随队列透出——排队池 ETA 用机校准值
    durationBias: getDurationBias(),
  });
});

// v126 视觉取件确认（曼波令「人工视觉双开关」）：判定取件待办的两图对比与裁决
// GET  快照文件（reviewer+）：?file=<绝对路径>——cameraSnapshots 白名单校验（仅 snapshots 目录）
// POST 视觉判定（reviewer+）：{recordId, verdict: 'taken'|'onboard'}——taken 真摘闸/onboard DM 申请人+闸保持
// v127 空板基准照（视觉自动判定的参照）端点已随 printers 路由组迁入 routes/printers.js
router.get('/receipt/snapshot', requireUser('reviewer', 'admin'), (req, res) => {
  try {
    const file = String(req.query.file || '');
    const jpeg = require('../services/cameraSnapshots').readSnapshot(file);
    if (!jpeg) return res.status(404).json({ error: '快照不存在或路径越界' });
    res.type('image/jpeg').send(jpeg);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
router.post('/receipt/visual', requireUser('reviewer', 'admin'), async (req, res) => {
  try {
    const { recordId, verdict } = req.body || {};
    if (!recordId || !['taken', 'onboard'].includes(verdict)) {
      return res.status(400).json({ error: "参数：recordId + verdict('taken'|'onboard')" });
    }
    res.json(await dispatcher.resolveVisual(recordId, verdict, req.user.displayName));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 队列暂停/恢复（admin 运维口，2026-10-28「板上有件先停机」）：人工把某机按入/解除
// 「等待取件」态——清板/取件期间防队列下一件顶上。{printerId, recordId?} / {printerId}
// v217 维护模式总闸（admin）：视觉模块修复验证期间冻结自动派单。{on:true|false}
// v221：开关随 statePayload 落盘（此前仅运行时态——部署重启把 ON 静默重置为 OFF，
// 冻结期内的自动派单在重启后偷偷恢复；恢复打印=显式关）
router.post('/maintenance', requireUser('admin'), (req, res) => {
  const on = Boolean((req.body || {}).on);
  dispatcher.maintenanceMode = on;
  dispatcher.persistState();
  console.log(`[分发] 🔧 维护模式${on ? '开启（自动派单冻结）' : '关闭（恢复自动派单）'}（已落档，重启保持）`);
  res.json({ maintenanceMode: on, queue: dispatcher.queue.length });
});
router.post('/hold', requireUser('admin'), (req, res) => {
  const { printerId, recordId } = req.body || {};
  if (!printerId) return res.status(400).json({ error: 'printerId 不能为空' });
  res.json(dispatcher.holdQueue(printerId, recordId));
});
router.post('/hold/release', requireUser('admin'), (req, res) => {
  const { printerId } = req.body || {};
  if (!printerId) return res.status(400).json({ error: 'printerId 不能为空' });
  res.json(dispatcher.releaseHold(printerId));
});

// v132 external 闸视觉放行（曼波令多特征拟合识别干净板面）：机端直打闸无对应预约单，
// 拍当前板面 → 多特征判定 → 板空自动放行 / 有件保持+详情 / 灰区转人工（fail-closed）
router.post('/external/visual-release', requireUser('reviewer', 'admin'), async (req, res) => {
  try {
    const { printerId } = req.body || {};
    if (!printerId) return res.status(400).json({ error: 'printerId 不能为空' });
    // v220 打印机级分发权限：视觉放行=派单域动作，需对该机有「分发」授权
    const deny = checkPrinterPerm(req.user, printerId, 'dispatch');
    if (deny) return res.status(403).json({ error: deny });
    res.json(await dispatcher.releaseExternalVisual(printerId, req.user.displayName));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/manual', requireUser('reviewer', 'admin'), async (req, res) => {
  const { recordId, printerName } = req.body || {};
  if (!recordId || !printerName) {
    return res.status(400).json({ error: 'recordId 和 printerName 不能为空' });
  }
  // v220 打印机级分发权限：指定机的手动派单需对该机有「分发」授权（非受控机放行）
  const deny = checkPrinterPerm(req.user, printerName, 'dispatch');
  if (deny) return res.status(403).json({ error: deny });
  try {
    const { recordId, printerName } = req.body;
    if (!recordId || !printerName) {
      return res.status(400).json({ error: 'recordId 和 printerName 不能为空' });
    }
    const result = await dispatcher.manualDispatch(recordId, printerName);
    res.json(result);
  } catch (err) {
    console.error('手动分发失败:', err);
    res.status(500).json({ error: err.message });
  }
});

// ---------- :id 路由段（字面路径已全部声明完毕，以下才允许 :id） ----------

// 排队者催办上一单取件人（v163 E-c，登录即可——催自己的排队单）：每单每日 1 次节流；
// 服务端定位阻塞链（闸单→确认人/申请人），固定话术不可自定义（社交护栏）
router.post('/queue/:id/nudge', requireUser(), (req, res) => {
  try {
    const out = dispatcher.nudgeQueueHolder(req.params.id, req.user.id);
    res.json(out);
  } catch (err) {
    const msg = String(err.message || err);
    res.status(/不在排队|没有取件闸|手动压闸|直打件|找不到|催办过了|未指定/.test(msg) ? 400 : 500).json({ error: msg });
  }
});

// v125 排队池手动操作（曼波令）：置顶/取消加急——reviewer+ 可调整排队顺序
router.post('/queue/:id/urgent', requireUser('reviewer', 'admin'), (req, res) => {
  try {
    const urgent = (req.body || {}).urgent !== false;
    res.json(dispatcher.setQueueUrgent(req.params.id, urgent));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
// 取件回执端点已随 reservations 路由组（2026-12-05 G 工位）迁入 routes/reservations.js

// 放弃池人工丢弃（reviewer+，2026-10-24 热修50）：重试耗尽单除「恢复」外新增直接清理——
// 移出放弃池 + 预约单落「已取消」，黄条/列表同步干净
router.post('/given-up/:id/dismiss', requireUser('reviewer', 'admin'), async (req, res) => {
  try {
    const task = await dispatcher.dismissGivenUp(req.params.id);
    res.json({ success: true, recordId: req.params.id, file: task.fileName || '' });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 防护②（D 线三件套之二）：启动时路由表自检——遍历本 router 注册序，任何字面路径
// 落在同方法首条 :id 路由之后即 fail-fast（require 时抛错进程起不来，比路由遮蔽静默
// 回退好排查）。注：遮蔽只发生在同 HTTP 方法内（Express 按方法×路径注册序匹配）。
  (function assertLiteralBeforeParam() {
    const routes = router.stack.filter((l) => l.route).map((l) => l.route);
    for (const method of ['get', 'post', 'put', 'delete']) {
      const paths = routes.filter((r) => r.methods[method]).map((r) => r.path);
      const firstParam = paths.findIndex((p) => p.startsWith('/:'));
      if (firstParam < 0) continue;
      const offenders = paths.slice(firstParam + 1).filter((p) => !p.startsWith('/:'));
      if (offenders.length) {
        throw new Error(`[dispatch 路由组] ${method.toUpperCase()} 字面路径 ${JSON.stringify(offenders)} 注册在 :id 之后——会被 :id 遮蔽，必须移到第一条 :id 路由之前`);
      }
    }
  })();

module.exports = router;
