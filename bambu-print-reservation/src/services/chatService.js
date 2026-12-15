const config = require('../config');
const reservationService = require('./reservation');
const printerManager = require('../printer/manager');
const dispatcher = require('./dispatcher');

// ============================================================
// 指令服务（2026-09-25 对话铁律收口）：本仓不消费消息事件、不直接回复对话，
// 指令统一由 hub 经 POST /api/chat/command 转发进来（executeCommand 出口）。
// 旧版 processChatMessage 直连链（im.message.receive_v1 → 直接回复）已删除。
// ============================================================

const STATUS_ICONS = {
  '空闲': '🟢', '打印中': '🟠', '准备中': '🟠', '切片中': '🟠',
  '暂停': '🟡', '已完成': '✅', '故障': '🔴', '未连接': '⚫',
};

/** 分钟 → 「Xh Ym」可读形态（ETA 展示；0/空返回空串） */
function fmtMinutes(mins) {
  const m = Number(mins);
  if (!Number.isFinite(m) || m <= 0) return '';
  return m >= 60 ? `${Math.floor(m / 60)}h${m % 60 ? (m % 60) + 'm' : ''}` : `${m}m`;
}

/** 队列/在打 ETA 汇总行（页面与 /print-status 共用口径）：
 *  队列按 3mf 内嵌预估时长求和；在打按打印机实时剩余分钟求和 */
function etaSummary(queue, printing) {
  const queueKnown = queue.filter((t) => Number(t.estMinutes) > 0);
  const queueSum = queueKnown.reduce((s, t) => s + Number(t.estMinutes), 0);
  const unknown = queue.length - queueKnown.length;
  const printSum = printing.reduce((s, p) => s + (Number(p.remainingMinutes) || 0), 0);
  const parts = [];
  if (queue.length > 0) {
    parts.push(`队列预估总时长 ${queueSum > 0 ? '~' + fmtMinutes(queueSum) : '未知'}${unknown > 0 ? `（${unknown} 单无预估）` : ''}`);
  }
  if (printing.length > 0) {
    parts.push(`在打 ${printing.length} 台实时剩余合计 ${printSum > 0 ? '~' + fmtMinutes(printSum) : '未知'}`);
  }
  return parts.join('｜');
}

/** v169 机端报错人话行（/print-status 消费）：HMS 尾条 / print_error 接 errorCodes 翻译——
 *  未收录码给原始码（describeText 同口径）。活跃闸：仅活动打印（打印中/暂停/准备中）或
 *  故障有在打痕迹时报——空闲机的残留码不报（v62 status.html 二次修口径：固件在取消/
 *  失败后不清 print_error，静止机挂着旧码属正常残留，不吓人）。HMS 带 ts 时过 24h 时效。
 */
function hmsFresh(h) {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(String((h && (h.ts_unix || h.ts)) || ''));
  if (!m) return true; // 无时间戳（老固件）——按活跃闸判定，不双杀
  return Date.now() - new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() < 24 * 3600 * 1000;
}

function printerErrLine(printer) {
  const printing = ['打印中', '暂停', '准备中'].includes(printer.status);
  const failedActive = printer.status === '故障' && (printer.activeTask || Number(printer.progress) > 0);
  if (!printing && !failedActive) return '';
  const ec = require('./errorCodes');
  const tail = Array.isArray(printer.hms) && printer.hms.length ? printer.hms[printer.hms.length - 1] : null;
  if (tail && hmsFresh(tail)) {
    const decVal = Number(tail.code) || Number(tail.attr) || 0;
    // v183 全码优先：attr 高 32 位真含模块号时拼 16 位四段全码查 FULL_HMS
    // （0C00-0100-0001-0004=LiDAR 镜头脏类），命中时文案附带全码；attr 高 16 位为 0
    // （半截形态）返回 null 走旧逻辑——单字段十进制拆位仅限大于 0xffff 的位图形态
    // （v155i 实案 131073）；小值 code 走拆位会被 0200 断料段 fallback 误命中
    const fullDesc = ec.describeHmsFull(tail.attr, tail.code);
    if (fullDesc) {
      const fullCode = ec.hmsFullCode(tail.attr, tail.code) || '';
      return `${fullDesc.desc}（HMS 全码 ${fullCode}）${fullDesc.action && /[一-龥]/.test(fullDesc.action) ? `（${fullDesc.action}）` : ''}`;
    }
    const d = ec.describeHms(tail.attr, tail.code) || (decVal > 0xffff ? ec.describeHmsDecimal(decVal) : null);
    if (d) return `${d.desc}${d.action && /[一-龥]/.test(d.action) ? `（${d.action}）` : ''}`;
    return `HMS ${tail.code || tail.attr}（具体原因看打印机屏幕）`;
  }
  const pe = Number(printer.printError) || 0;
  if (pe > 0) {
    const d = ec.describe(pe);
    return d ? `${d.desc}${d.action && /[一-龥]/.test(d.action) ? `（${d.action}）` : ''}` : `错误码 ${pe}（具体原因看打印机屏幕）`;
  }
  return '';
}
async function handleHelpCommand() {
  const botName = config.bot.name || '爆米花机';
  return `🖨️ ${botName} - 3D打印预约指令帮助

打印预约指令：
  /print-help     显示打印相关帮助
  /print-status   查看打印机状态
  /print-ams      查看所有打印机装载的耗材明细
  /print-list     查看预约列表
  /print-pending  查看待审批预约

使用方式：
  • 群聊中请先 @${botName} 再发送指令
  • 示例：@${botName} /print-status`;
}

async function handlePrintHelpCommand() {
  return `🖨️ 3D打印预约系统 - 指令帮助

📋 查询指令（本聊天通道仅保留查看类；提交/审批/人工恢复请用打印预约页面）：
  /print-status    查看打印机状态（含 AMS 耗材与打印队列）
  /print-ams       查看所有打印机装载的耗材明细
  /print-list      查看当前所有预约记录
  /print-pending   查看待审批的预约

📝 预约流程（自建网页提交，2026-10-05 起）：
  • 打开打印预约页面 → 注册/登录账号 → 上传模型并勾选工况需求
  • 审批者在页面审批；通过后自动按 AMS 装料匹配打印`;
}

async function handlePrintStatusCommand() {
  // v169：改取 API 输出形态（getApiStates）——多带 stateStale（失联标注）与 displayStatus，
  // 其余字段与 getAllPrinterStates 同源，现有展示逻辑零变化
  const printers = printerManager.getApiStates();

  if (printers.length === 0) {
    return '🖨️ 暂无配置的打印机';
  }

  const queue = dispatcher.getQueueSnapshot();
  const printing = dispatcher.getPrintingSnapshot();
  const lines = ['🖨️ 打印机状态', ''];

  printers.forEach((printer, i) => {
    // v169 失联标注（观察台 staleIdle 同口径）：报文过期的幽灵空闲不再误信最后的空闲态
    const staleTag = printer.stateStale ? '（数据已过期，可能失联）' : '';
    lines.push(`${i + 1}. ${STATUS_ICONS[printer.status] || '🔵'} ${printer.name} (${printer.model})${staleTag}`);
    if (printer.activeTask) {
      lines.push(`   当前任务: ${printer.activeTask.applicationNo || ''} ${printer.activeTask.fileName || ''}`);
    } else if (printer.currentJob) {
      lines.push(`   当前文件: ${printer.currentJob}`);
    }
    if (printer.status === '打印中' || printer.status === '暂停') {
      // remainingMinutes 本身就是分钟（mc_remaining_time），直接展示
      const remain = printer.remainingMinutes ? `，剩余 ${printer.remainingMinutes} 分钟` : '';
      lines.push(`   进度: ${printer.progress}%${remain}`);
    }
    // v169 机端报错可见性（曼波令「报错码给具体问题描述而不是发个错误码」）
    const errLine = printerErrLine(printer);
    if (errLine) lines.push(`   机端报错: ${errLine}`);
    const ams = (printer.ams || []).filter((t) => t.type);
    if (ams.length > 0) {
      lines.push(`   耗材: ${ams.map((t) => `${t.type}${t.colorHex ? '·' + t.colorHex : ''}${t.active ? '◉' : ''}`).join('、')}`);
    } else if (printer.autoDispatch) {
      lines.push('   耗材: （未获取到 AMS 数据）');
    }
    if (!printer.autoDispatch) {
      lines.push('   ⚙️ 非 Bambu 机型：仅登记，分发需人工（/print-dispatch 指定后手动上传）');
    }
    lines.push('');
  });

  if (queue.length > 0) {
    lines.push(`📋 打印队列（${queue.length} 单待分发）:`);
    queue.slice(0, 5).forEach((t) => {
      lines.push(`  ${t.position}. ${t.applicationNo || ''} ${t.fileName || ''} [${t.materialType || '任意'}×${t.color || '任意'}]${t.isUrgent ? ' ⚡' : ''}（${t.applicant}）`);
    });
    if (queue.length > 5) lines.push(`  …共 ${queue.length} 单`);
  }

  // ETA 汇总（2026-10-08）：回答「几点能来取件」——队列按内嵌预估、在打按实时剩余
  const eta = etaSummary(queue, printing);
  if (eta) lines.push('', `⏱️ ${eta}`);

  return lines.join('\n');
}

async function handlePrintAmsCommand() {
  const printers = printerManager.getAllPrinterStates();
  const lines = ['🧵 打印机耗材总览', ''];

  let any = false;
  for (const printer of printers) {
    const ams = (printer.ams || []).filter((t) => t.type);
    if (!ams.length) continue;
    any = true;
    lines.push(`▸ ${printer.name}（${printer.model}）`);
    ams.forEach((t) => {
      lines.push(`   ${t.slot}: ${t.type} ${t.colorHex || ''}${t.active ? ' ◉在用' : ''}`);
    });
    lines.push('');
  }
  if (!any) lines.push('（暂无 AMS 数据，打印机可能未连接）');

  return lines.join('\n');
}

// 本地化后发起人是字符串（displayName）；旧镜像记录是 {id,name} 对象——双形态兼容
const applicantName = (applicant) =>
  typeof applicant === 'string' ? applicant : applicant?.name || '未知';

async function handlePrintListCommand() {
  const reservations = await reservationService.getAllReservations();

  if (reservations.length === 0) {
    return '📋 暂无打印预约记录';
  }

  const lines = ['📋 打印预约列表', ''];

  // 审查修复（v62）：截断展示——飞书消息有长度上限，单量增长后全量拼接会直接发送失败
  const SHOW = 20;
  reservations.slice(0, SHOW).forEach((res, i) => {
    let statusIcon = '📋';

    switch (res.status) {
      case config.status.PENDING_REVIEW:
        statusIcon = '⏳';
        break;
      case config.status.REVIEW_APPROVED:
        statusIcon = '✅';
        break;
      case config.status.REVIEW_REJECTED:
        statusIcon = '❌';
        break;
      case config.status.QUEUED:
        statusIcon = '📝';
        break;
      case config.status.PRINTING:
        statusIcon = '🖨️';
        break;
      case config.status.COMPLETED:
        statusIcon = '🎉';
        break;
      case config.status.CANCELLED:
        statusIcon = '🚫';
        break;
    }

    lines.push(`${i + 1}. ${statusIcon} ${res.fileName || '未命名文件'}`);
    lines.push(`   发起人: ${applicantName(res.applicant)}`);
    lines.push(`   状态: ${res.status}`);

    if (res.id || res.applicationNo) {
      lines.push(`   单号: ${res.id || res.applicationNo}`);
    }

    const startTime = res.createdAt || res.startTime;
    if (startTime) {
      lines.push(`   发起时间: ${String(startTime).replace('T', ' ').slice(0, 16)}`);
    }

    if (res.isUrgent) {
      lines.push(`   ⚡ 加急`);
    }

    if (res.isInternalProject) {
      lines.push(`   📌 千里内部项目`);
    }

    lines.push('');
  });

  if (reservations.length > SHOW) lines.push(`… 其余 ${reservations.length - SHOW} 条见打印预约页面`);
  return lines.join('\n');
}

async function handlePrintPendingCommand() {
  const reservations = await reservationService.getPendingReviewReservations();

  if (reservations.length === 0) {
    return '✅ 暂无待审批的预约';
  }

  const lines = ['⏳ 待审批预约列表', ''];

  reservations.forEach((res, i) => {
    lines.push(`${i + 1}. 📋 ${res.fileName || '未命名文件'}`);
    lines.push(`   发起人: ${applicantName(res.applicant)}`);
    if (res.id || res.applicationNo) {
      lines.push(`   单号: ${res.id || res.applicationNo}`);
    }
    const startTime = res.createdAt || res.startTime;
    if (startTime) {
      lines.push(`   发起时间: ${String(startTime).replace('T', ' ').slice(0, 16)}`);
    }
    if (res.isUrgent) {
      lines.push(`   ⚡ 加急`);
    }
    lines.push('');
  });

  lines.push('💡 提示：请在打印预约页面登录后审批（审批人账号由管理员开通）');

  return lines.join('\n');
}

/**
 * 飞书自助绑定（2026-10-29）：用户在网页生成 6 位绑定码 → 飞书发「/print-bind 码」→
 * 打印服务按 hub 透传的 senderId（飞书 open_id）把该身份绑到生码账号，之后打印进程
 * 事件即可私信到人。senderId 缺失时给出明确指引（hub 未透传的降级提示）。
 */
async function handlePrintBindCommand(args, ctx) {
  const code = String((args && args[0]) || '').trim();
  if (!/^\d{6}$/.test(code)) {
    return '❌ 用法：/print-bind 六位绑定码\n绑定码在打印预约页面账号区点「生成飞书绑定码」获取（5 分钟内有效）';
  }
  const senderId = (ctx && (ctx.senderId || ctx.openId)) || '';
  if (!senderId) {
    return '❌ 未取到你的飞书身份（对话枢纽未透传 senderId）——请让管理员先在运维台手动绑定，或等 hub 升级后重试';
  }
  try {
    const user = require('./authStore').bindByCode(code, senderId);
    return `✅ 已绑定飞书私信通知：账号「${user.username}」（${user.displayName}）\n今后打印完成/失败/取消/驳回等进程事件会私信到这里`;
  } catch (err) {
    return `❌ ${err.message}`;
  }
}

/**
 * 取件回执（2026-10-29）：打印完成 DM 里带 6 位取件码，申请人直接回 `/print-pickup 码`——
 * 校验归属（账号已绑飞书则必须本人回）→ 单据落回执 → 放行该机队列 → 清机端残留
 * （拓竹 clean_print_error / 闪铸清屏弹窗）。等价于网页「确认取件」按钮。
 */
async function handlePrintPickupCommand(args, ctx) {
  const code = String((args && args[0]) || '').trim();
  if (!/^\d{6}$/.test(code)) {
    return '❌ 用法：/print-pickup 六位取件码\n取件码在「打印完成」的私信里，也可在预约页面点「确认取件」';
  }
  try {
    const dispatcher = require('./dispatcher');
    const senderId = (ctx && (ctx.senderId || ctx.openId)) || '';
    const r = await dispatcher.confirmPickupByCode(code, senderId, (recordId) => {
      const rec = require('./reservationStore').get(recordId);
      if (!rec || !rec.submittedBy) return '';
      const user = require('./authStore').getUserById(rec.submittedBy);
      return (user && user.feishuOpenId) || '';
    });
    const cleanNote = r.cleaned && r.cleaned.error
      ? '（机端残留清理未成功，可在机器屏幕点掉弹窗）'
      : '，机端状态已清理';
    return `✅ 已确认取件 #${r.recordId}${cleanNote}${r.queueResumed ? '\n队列已继续，下一件马上开始打印' : ''}`;
  } catch (err) {
    return `❌ ${err.message}`;
  }
}

/**
 * v158（曼波令「提交人飞书发了已取件就立刻触发放行」）：快捷取件指令——
 * 免取件码免确认，senderId 反查账号，名下所有「已完成无回执」单逐单确认取件；
 * 触发视觉判定（板空即摘闸放行队列）。文案极简：用户发「已取件」即可（hub 侧
 * 自然语言命中转发 /picked）。
 */
async function handlePickedCommand(args, ctx) {
  const senderId = (ctx && (ctx.senderId || ctx.openId)) || '';
  if (!senderId) return '❌ 未取到你的飞书身份——请私聊机器人发送（群聊需 @机器人）';
  const store = require('./reservationStore');
  const authStore = require('./authStore');
  const me = authStore.listUsers().find((u) => u.feishuOpenId === senderId) || null;
  if (!me) return '❌ 未找到绑定账号——先发 /print-bind 绑定后再用「已取件」';
  const mine = store.list().filter((r) => r.submittedBy === me.id
    && r.status === '已完成'
    && !(r.receipt && r.receipt.byId));
  if (!mine.length) {
    // 也许他名下有排队单等待别人取件——如实说
    const queued = store.list().filter((r) => r.submittedBy === me.id && r.status === '排队中');
    return queued.length ? `你名下没有待取件的单（${queued[0].id} 还在排队）。取件确认是给「已完成」单用的——板上如果是别人的件，请帮忙在状态页代点确认。` : '你名下没有待取件的单。';
  }
  const dispatcher = require('./dispatcher');
  const results = [];
  for (const r of mine.slice(0, 6)) {
    try {
      const rec = store.acknowledgeReceipt(r.id, { id: me.id, displayName: me.displayName });
      const ack = await dispatcher.acknowledgeReceipt(r.id);
      // v158b P2-3：acknowledgeReceipt 返回无 released 字段（实为 queueResumed/held）——
      // 原判断恒 false，板空即时放行时用户收不到「队列已继续」反馈
      const resumed = ack.queueResumed === true || (ack.held === false && ack.visualPending === false);
      results.push(`#${r.id}${resumed ? '（闸已放行，队列继续）' : ''}`);
    } catch (err) { results.push(`#${r.id} 失败：${err.message}`); }
  }
  // v158b P3：超 6 单截断如实提示（原静默吞掉剩余单，用户以为全确认了）
  if (mine.length > 6) results.push(`…另有 ${mine.length - 6} 单未确认，请再次发送继续`);
  return `✅ 已取件确认 ${results.length} 单：${results.join('、')}`;
}

const commandHandlers = {
  '/help': handleHelpCommand,
  '/print-help': handlePrintHelpCommand,
  '/print-status': handlePrintStatusCommand,
  '/print-ams': handlePrintAmsCommand,
  '/print-list': handlePrintListCommand,
  '/print-pending': handlePrintPendingCommand,
  '/print-bind': handlePrintBindCommand, // 飞书自助绑定（2026-10-29）
  '/print-pickup': handlePrintPickupCommand, // 取件回执（2026-10-29：DM 取件码回复即回执+清机端）
  '/picked': handlePickedCommand, // v158「已取件」快捷指令（免码，senderId 反查名下待取件单）
  '/已取件': handlePickedCommand, // v158 中文别名
  // /print-dispatch 已移除（2026-10-05 曼波定：聊天通道仅保留查看类指令）——
  // 人工指定分发的管理动作走 HTTP（页面/运维台，reviewer 及以上）
};

/**
 * 统一指令执行入口（hub 经网关 /api/chat/command 转发的唯一对话出口）
 * @param {string} command
 * @param {string[]} args
 * @param {{senderId?:string}} [ctx] 发送者身份（飞书 open_id，hub 透传；2026-10-29）
 * @returns {Promise<string>} 回复文本
 */
async function executeCommand(command, args, ctx) {
  // 审查修复（v62）：hasOwn 防原型链——`/toString`、`/constructor` 这类指令名
  // 会命中 Object.prototype 成员，把函数当 handler 调
  if (!Object.prototype.hasOwnProperty.call(commandHandlers, command)) {
    return `❌ 未知指令：${command}\n发送 /print-help 查看可用指令`;
  }
  const handler = commandHandlers[command];
  return handler(args || [], ctx || {});
}

module.exports = {
  executeCommand,
  handlePrintHelpCommand,
  handlePrintStatusCommand,
  handlePrintAmsCommand,
  handlePrintListCommand,
  handlePrintPendingCommand,
  etaSummary,
  fmtMinutes,
};
