// ============================================================
// 闪铸（FlashForge）打印机客户端 —— 局域网协议适配层（2026-10-14，4A 拔线纯内网批）
//
// 协议来源：社区逆向文档 Parallel-7/flashforge-api-docs（AD5M/5M Pro 固件 3.2.7/5.1.8
// 实测校准）。打印机屏幕上需开启「LAN Only 模式」后端口才开放：
//   - TCP 8898  HTTP REST（/detail 状态、/control 指令、/uploadGcode、/printGcode）
//   - TCP 8080  MJPEG 摄像头流（5M Pro 等带屏机器；/detail 的 cameraStreamUrl 为准）
// 认证：序列号 + 检查码（checkCode，机身标签/屏幕设置页可见）——复用 .env 五件套的
//   PRINTER_SERIALS + PRINTER_ACCESS_CODES 字段（语义=serialNumber/checkCode）。
//
// 与 PrinterClient（拓竹）的接口对齐：connect/disconnect/on/getState/getPrintStatus/
// getAmsTrays/uploadBuffer/pausePrint/resumePrint/stopPrint/isStateStale/connected，
// manager.js 按品牌分派后两条链路共用同一状态机与分发引擎。
//
// 状态值全集（/detail.status）：ready / busy / heating / printing / pausing / pause /
// canceling / cancel / completed / calibrate_doing / downloading / cloud_slicing /
// sending / unzipping / error。
// 注意：Creator 5 Pro（四喷头）已于 2026-10-17 真机校准（SNMUPF9801164@192.168.2.226，
// 固件 1.9.9）——四喷头走 nozzleTemps/nozzleTargetTemps 数组（活动喷头=目标最高者）、
// 料站走 matlStationInfo.slotInfos（四槽）、层数走 printLayer/targetPrintLayer；
// 报文与 5M 系同构，字段差异均已按上口径归一并于 status.html 验证渲染。
// ============================================================

const fs = require('fs');
const net = require('net');

// /detail.status → 拓竹口径 gcodeState（manager.resolveJobEvent 只认这组值）
const STATUS_MAP = {
  printing: 'PRINTING',
  pause: 'PAUSE',
  pausing: 'PAUSE',
  completed: 'FINISH',
  error: 'FAILED',
  // 非打印态全部归 IDLE：ready/busy/heating/调平/下载/取消中——人工取消走
  // PRINTING→IDLE 的 'idle' jobEvent（既有幽灵收尾=失败重排通道），语义正好
  ready: 'IDLE',
  busy: 'IDLE',
  // v178 P1（审查工位D P1-2）：heating 原→IDLE=「空闲可派单」——startFile 后固件预热
  // 窗口机器显示空闲，分发若在此缝隙再选中同机=双派对抗。改 PREPARE（准备中）：
  // getAvailablePrinters 只认 空闲/已完成 → 预热窗不可派单；显示语义 ST 色表已有
  // 「准备中」。busy 保留 IDLE（取消链 canceling→busy→IDLE 与完成弹窗链经过它，
  // 动它有打断收尾链风险，待真机标定 busy 全形态后另行迭代——记档）
  heating: 'PREPARE',
  canceling: 'IDLE',
  cancel: 'IDLE',
  calibrate_doing: 'IDLE',
  downloading: 'IDLE',
  cloud_slicing: 'IDLE',
  sending: 'IDLE',
  unzipping: 'IDLE',
};

// 失联判定窗口（与拓竹侧 STATE_STALE_MS 同语义同默认）：轮询连续失败超时即失联
const STATE_STALE_MS = Number(process.env.PRINTER_STATE_STALE_MS || 3 * 60 * 1000);
// /detail 轮询间隔：状态观察 UI 的数据新鲜度下限（闪铸无推送，只能轮询）
const POLL_MS = Number(process.env.FLASHFORGE_POLL_MS || 5000);
// 单次 HTTP 超时：打印机半死时轮询不能挂死引擎（仅 /detail 等轻请求；上传/开打见下方专用值）
const HTTP_TIMEOUT_MS = 8000;
// 上传/开打专用超时（2026-10-18 A5P `terminated` 实案：1MB gcode 上传被 8s 掐断）
const UPLOAD_TIMEOUT_MS = Number(process.env.FF_UPLOAD_TIMEOUT_MS || 120 * 1000);
const PRINT_TIMEOUT_MS = Number(process.env.FF_PRINT_TIMEOUT_MS || 60 * 1000);
// v208（12-23 C5P 实测取证）：闪铸 uploadGcode 返回 code=2「Printer is busy」= 机端
// 停在「打印完成」弹窗页（status=completed → FINISH），挡住下一单的文件上传。
// 实锤**远程清不掉**：setClearPlatform 返回 code:0 Success 但重传照样 busy；
// 关相机流后同此；printNow=true / jobCtl cancel / 五种 stateCtrl action 全不奏效。
//   → busy 不能靠重试自愈，得上报成「等弹窗」形态走自动恢复链（机端 FINISH→IDLE
//     = 弹窗被点掉 → sweepGivenUpDialogRecovery 自动恢复分发）。
// 载体 = 错误消息里的稳定标记（下游按标记判定，不解析措辞——文案会改，标记不能改）。
// v210（12-23 结案迭代）：「弹窗」归因仅 A5P 系实锤——**C5P 的完成态会自愈**（~3h 无人
// 操作自行回 IDLE，实测），标记语义收窄为「机器处于完成态、等它回 ready 再恢复」；
// A5P 系的弹窗才需要人工点屏幕（勿点再次打印）。
const BUSY_DIALOG_MARKER = '[等弹窗]';

// v191（12-19 晚 P0 实锤）：固件申报料型的「未申报」哨兵值归一——
// 闪铸固件把空申报写成字符串 "None"（Python None 的 JSON 序列化），不是空串。
// 原样采信 = 凭空造出一个叫 "None" 的假料型：分发层 v189 核对会判「申报与用料不符」
// → 任何带材料的闪铸模型直投单被确定性拒收（料位日志「右进料口:None」实证）。
// 归一为空 = 如实表达「机器不知道装的什么」，不臆造。
const DECLARED_TYPE_SENTINELS = new Set(['none', 'null', 'nil', 'undefined', 'n/a', 'na', '-', '--', '未知', 'unknown']);
function normalizeDeclaredType(value) {
  const s = String(value == null ? '' : value).trim();
  if (!s) return '';
  return DECLARED_TYPE_SENTINELS.has(s.toLowerCase()) ? '' : s;
}

// v227（2026-12-28 曼波「相机模块我觉得是你代码问题，从手册里看下」→ 核对 Creator 5 手册）：
// 社区协议手册（Parallel-7/flashforge-api-docs → Creator-5-Series wiki + endpoints_creator5）明确写：
// **streamCtrl_cmd 在整个 Creator 5 系列是 no-op —— 8080 的 MJPEG 流常开、API 无法开关**
// （cameraStreamUrl 恒在；实测 close 回 Success 后 22s 8080 仍在出帧）。本仓 v194 的 MJPEG 代理
// 是按 5M 系（A5P 需显式 streamCtrl open）经验写的：每个会话冷启发 open、teardown 发 close——
// 对 C5 系列这些指令不该发（手册说 no-op；若新固件 1.9.9 上 close 被兑现反而就是把流关死）。
// 5M 系（A5P）保留 open/close 语义；Creator 5 系列直连 8080 取流、不发 streamCtrl。
function isCreator5Model(model) {
  return /^creator\s*5/i.test(String(model || ''));
}

// Creator 5 料站调色板（2026-10-17 官方协议档案实锤，Creator 5 Filament Palette）：
// msConfig_cmd 的 mt 必须逐字命中 21 料名、rgb 必须带 # 且精确匹配 24 色（大小写敏感，
// 不匹配会静默存成 #FFFFFF）——写入前本地校验，避免静默白化。AD5M（A5P）无料站概念。
const FILAMENT_MATERIALS = [
  'PLA', 'PETG', 'PLA-CF', 'PETG-CF', 'ABS', 'ASA', 'SILK', 'PET-CF', 'PAHT-CF', 'S-PAHT',
  'S-Multi', 'PA-CF', 'HIPS', 'PVA', 'TPU-90A', 'TPU-95A', 'TPU-64D', 'PC', 'PA', 'PC-ABS', 'PPS-CF',
];
const FILAMENT_COLORS = [
  '#FFFFFF', '#FFF245', '#DEF578', '#21CC3D', '#167A4B', '#156682', '#24E4A0', '#7BD9F0',
  '#4CAAF8', '#2E54DD', '#48358C', '#A341F7', '#F435F6', '#D5B4DE', '#FA6173', '#F82D29',
  '#805003', '#F9903B', '#FCEBD7', '#D5C5A1', '#B17C38', '#8C8C89', '#BEBEBE', '#1B1B1B',
];

/** 料名/颜色校验并归一为调色板规范串（纯函数，单测覆盖）：mt 原样大写、rgb 取色盘规范大小写 */
function normalizeMatlChoice(type, colorHex) {
  const mt = String(type || '').trim().toUpperCase();
  if (!FILAMENT_MATERIALS.includes(mt)) {
    throw new Error(`料名「${type}」不在 Creator 5 调色板（21 料）：${FILAMENT_MATERIALS.join(' / ')}`);
  }
  const raw = `#${String(colorHex || '').replace(/^#/, '').toUpperCase()}`;
  const rgb = FILAMENT_COLORS.find((c) => c.toUpperCase() === raw);
  if (!rgb) {
    throw new Error(`颜色 ${raw} 不在 Creator 5 调色板（24 色）——固件会把非色盘值静默存成 #FFFFFF，请从色盘选择`);
  }
  return { mt, rgb };
}

class FlashforgeClient {
  constructor(printerConfig) {
    this.config = printerConfig;
    this.state = null;          // 最近一次 /detail 原始报文
    this.connected = false;     // 最近一轮轮询是否成功（有别于失联：5 分钟没轮到也算 stale）
    this.lastStateAt = 0;       // 失联判定依据
    this.listeners = [];
    this.pollTimer = null;
    this.polling = false;
    this.base = `http://${printerConfig.host}:8898`;
    this.auth = { serialNumber: printerConfig.serial || '', checkCode: printerConfig.accessCode || '' };
    this.consecutiveErrors = 0;
    // v194：失败按种类分计数（RST=服务端断开 vs 其它=我方超时/链路抖）——
    // 「半死」判据必须看 RST 指纹（12-20 C5P 实证：刚重启时我方超时连 5 次被误判半死，
    // 而机器照打）。其它类失败只报「响应慢」，不喊断电重启。
    this.consecutiveRstErrors = 0;
    this.consecutiveOtherErrors = 0;
    this.serviceHalfDead = false; // v129 半死指纹（terminated）——v163 B 线接线批起被 manager/观察台消费
  }

  // ---------- 生命周期（轮询驱动，connect 语义=开始轮询） ----------

  async connect() {
    if (this.polling) return;
    if (!this.auth.serialNumber || !this.auth.checkCode) {
      console.warn(`[闪铸] ${this.config.name} 未配置序列号/检查码（PRINTER_SERIALS/PRINTER_ACCESS_CODES），跳过连接`);
      throw new Error('未配置序列号/检查码');
    }
    this.polling = true;
    this.notifyListeners('connecting');
    this.pollTimer = setInterval(() => this.pollOnce(), POLL_MS);
    // 首轮立即拉，不等第一个周期
    this.pollOnce();
  }

  async disconnect() {
    this.polling = false;
    if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null; }
    this.connected = false;
    this.notifyListeners('disconnect');
  }

  on(event, callback) { this.listeners.push({ event, callback }); }
  off(event, callback) { this.listeners = this.listeners.filter((l) => !(l.event === event && l.callback === callback)); }
  notifyListeners(event, ...args) {
    this.listeners.forEach((l) => {
      if (l.event === event) {
        try { l.callback(...args); } catch (err) { console.error('[闪铸] 监听器错误:', err.message); }
      }
    });
  }

  // ---------- 轮询与状态归一 ----------

  async pollOnce() {
    // 重叠护栏（2026-10-18 审查）：/detail 慢于轮询间隔时 setInterval 会叠加请求，
    // N 个慢请求并发排队 → 状态延迟雪崩；一轮未完就跳过本轮
    if (this.pollInFlight) return;
    this.pollInFlight = true;
    try { await this.pollOnceInner(); }
    finally { this.pollInFlight = false; }
  }

  async pollOnceInner() {
    let data = null;
    try {
      data = await this.postJson('/detail', this.auth);
      this.consecutiveErrors = 0;
      // v194：RST/非 RST 两类失败计数各自清零（半死标复位见下）
      this.consecutiveRstErrors = 0;
      this.consecutiveOtherErrors = 0;
      // v163 接线批：轮询成功即摘半死标——只写不清的话徽标会在服务恢复后粘死
      // （原实现仅非 terminated 错误路径复位，成功路径漏了）
      this.serviceHalfDead = false;
      if (!this.connected) {
        this.connected = true;
        console.log(`[闪铸] ${this.config.name} 已连接`);
        this.notifyListeners('connect');
      }
    } catch (err) {
      this.consecutiveErrors += 1;
      if (this.consecutiveErrors === 1) {
        console.error(`[闪铸] ${this.config.name} 轮询失败:`, err.message);
      }
      // v129：半死指纹透传——err.message 带 terminated 时标记服务半死（分发层熔断识别）
      // v178 P1 修复（审查工位D P1-5）：普通 timeout/网络错误不再清位——半死机 8080 RST
      // 与超时交替出现时徽标抖动失真（复位只在轮询成功处，157 行）
      // v194（12-20 实证修正）：**半死判据必须是「服务端 RST 指纹」而非「任意错误」**——
      // 12-20 C5P 刚断电重启后连 5 次 `This operation was aborted`（= 我们自己的 8s
      // HTTP 超时 abort，不是服务端 RST），就被判「疑似半死·建议断电重启」——而这台机
      // 重启后照样开打 002（layer 0→3 正常推进）。**「建议断电重启」这个断言已被证伪两次**
      // （12-19 夜 C5P 自愈连传两次成功；12-20 重启后照打），继续喊会误导人做无效处置。
      // 修：①半死标只在**服务端 RST（terminated）**时置位；②超时/abort 类（我们自己掐的）
      //   不置半死标——那是我们自己的超时，不是机器挂死；③健康告警改口径（见下）。
      const isServerRst = String(err.message || '').includes('terminated');
      if (isServerRst) {
        this.serviceHalfDead = true;
        this.consecutiveRstErrors = (this.consecutiveRstErrors || 0) + 1;
      } else {
        // 非 RST 的失败（超时/abort/网络抖动）单独计数：连成串说明是我们自己的超时
        // 或链路抖，不构成「机器半死」的证据，但值得换措辞报（不喊断电重启）。
        this.consecutiveOtherErrors = (this.consecutiveOtherErrors || 0) + 1;
      }
      // v129 健康告警（曼波令架构修复）：连续 5 次轮询失败 → plaza 播报一次（仅恰好在第 5 次触发，无周期重报；2026-11-25 审查批订正注释与实现一致）
      // v194：措辞按「错误种类」分——RST 连 5 次 = 服务端反复断连（真半死，仍建议断电重启，
      // 这条在 A5P 上有实证）；非 RST 连 5 次 = 我们的超时/链路抖（**不喊断电重启**，
      // C5P 12-20 实证：刚重启时固件起流慢导致我们超时，连喊 5 次半死而机器好着）。
      if (this.consecutiveErrors === 5) {
        const rstRun = this.consecutiveRstErrors || 0;
        const otherRun = this.consecutiveOtherErrors || 0;
        if (rstRun >= 5) {
          console.error(`[闪铸] ⚠️ ${this.config.name} Web 服务连续 ${rstRun} 次被服务端断开（RST 指纹）——疑似半死，建议断电重启`);
          try {
            const plaza = require('../services/plaza'); // 2026-11-25 审查批修 P1：原 './plaza' 解析到 src/printer/plaza.js（不存在），MODULE_NOT_FOUND 被静默吞=死钩子
            plaza.append({ event: '打印机服务异常', title: `${this.config.name} Web 服务反复被服务端断开（RST 指纹）——疑似半死，建议断电重启，恢复后从放弃池恢复任务` });
          } catch { /* 播报失败不阻塞轮询 */ }
        } else {
          console.warn(`[闪铸] ${this.config.name} 连续 ${otherRun} 次轮询超时/链路抖动（我方 HTTP 超时，非服务端 RST）——不判半死；机器可能正在忙（固件起流慢/大文件解析），系统自动继续轮询`);
          try {
            const plaza = require('../services/plaza');
            plaza.append({ event: '打印机响应慢', title: `${this.config.name} 连续 ${otherRun} 次状态轮询超时（我方超时，非服务端断开）——机器可能正忙；系统持续重试，若长时间不恢复请现场查看` });
          } catch { /* 播报失败不阻塞轮询 */ }
        }
      }
      // 从成功转失败即刻对外断开（轮询型连接没有半开态）
      if (this.connected) {
        this.connected = false;
        this.notifyListeners('disconnect');
      }
      return;
    }

    const prevGcodeState = this.state ? this.normalizedGcodeState() : '';
    // 实测真机 /detail 返回信封 {code:0, detail:{...}}（2026-10-16 A5P 真机接入实证）——
    // 此前直接存信封，状态字段全在静默吃默认值（温度/进度/进料口全空、状态兜底 IDLE）；
    // 兼容直接返回内层的固件
    this.state = (data && data.detail && typeof data.detail === 'object') ? data.detail : data;
    this.lastStateAt = Date.now();
    this.notifyListeners('state', data);

    const now = this.normalizedGcodeState();
    if (now !== prevGcodeState) {
      // 对齐拓竹侧语义：gcodeState 变迁对外发 stateUpdate（manager 只在 'state' 上
      // 驱动 jobEvent，闪铸整报文轮询直接走 'state' 通道即可，这里留给观察 UI 用）
      this.notifyListeners('stateUpdate', { gcodeState: now }, { gcodeState: prevGcodeState });
    }
  }

  normalizedGcodeState() {
    if (!this.state) return '';
    return STATUS_MAP[String(this.state.status || '').toLowerCase()] || 'IDLE';
  }

  /** raw state（/debug 用） */
  getState() { return this.state; }

  isStateStale() {
    return this.lastStateAt <= 0 || Date.now() - this.lastStateAt > STATE_STALE_MS;
  }

  /** 与 PrinterClient.getPrintStatus 同形状 */
  getPrintStatus() {
    if (!this.state) return null;
    const gcodeState = this.normalizedGcodeState();
    // 喷嘴取值（2026-10-17 C5P 真机校准）：四喷头机型有 nozzleTemps/nozzleTargetTemps
    // 等长数组，活动喷头 = 目标温度最高者（打印中即热头），全 0 时退当前温度最高者；
    // 无数组机型回 rightTemp 旧口径（A5P 保持）
    const pick = (() => {
      const cur = Array.isArray(this.state.nozzleTemps) ? this.state.nozzleTemps.map(Number) : [];
      const tgt = Array.isArray(this.state.nozzleTargetTemps) ? this.state.nozzleTargetTemps.map(Number) : [];
      if (cur.length) {
        let idx = 0;
        if (tgt.some((t) => t > 0)) idx = tgt.indexOf(Math.max(...tgt));
        else idx = cur.indexOf(Math.max(...cur));
        return {
          temp: Number.isFinite(cur[idx]) ? cur[idx] : null,
          target: Number.isFinite(tgt[idx]) ? tgt[idx] : null,
        };
      }
      return {
        temp: this.state.rightTemp != null ? Number(this.state.rightTemp) : null,
        target: this.state.rightTargetTemp != null ? Number(this.state.rightTargetTemp) : null,
      };
    })();
    return {
      gcodeState,
      status: GCODE_STATE_TEXT[gcodeState] || '空闲',
      // 机端原始态（热修47）：canceling/cancel 是「人在屏幕上取消」的指纹——归一后
      // 已被折进 IDLE，dispatcher 幽灵收尾靠它区分「人工取消」和「断电幽灵」
      rawStatus: String(this.state.status || ''),
      // 机端故障码（热修49）：真实故障非空（如断料/堵料），人工终止为空串——
      // dispatcher 失败重排的证据门（拓竹证据=HMS/print_error，闪铸=errorCode）
      errorCode: String(this.state.errorCode || ''),
      // printProgress 0..1 → 百分比
      progress: Math.round((Number(this.state.printProgress) || 0) * 100),
      // estimatedTime = 剩余秒数
      remainingMinutes: Math.round((Number(this.state.estimatedTime) || 0) / 60),
      currentFile: this.state.printFileName || '',
      subtaskName: this.state.printFileName || '', // 回执丢失自愈对账用（与拓竹 subtask_name 同口径）
      nozzleTemp: pick.temp != null ? Math.round(pick.temp) : null, // 取整显示（真机回浮点 29.7000...）
      bedTemp: this.state.platTemp != null ? Math.round(Number(this.state.platTemp)) : null,
      chamberTemp: Number(this.state.chamberTemp) || null, // C5P 上报腔温（A5P 恒 0 → null 保持旧行为）
      nozzleTargetTemp: pick.target != null ? Math.round(pick.target) : null,
      bedTargetTemp: this.state.platTargetTemp != null ? Math.round(Number(this.state.platTargetTemp)) : null,
      // 层进度/速度倍率/存储在线（2026-10-17 C5P 校准时按 detail 同名字段补齐，A5P 同字段受益）
      layerNum: Number(this.state.printLayer) || 0,
      totalLayers: Number(this.state.targetPrintLayer) || 0,
      spdMag: this.state.printSpeedAdjust != null ? Number(this.state.printSpeedAdjust) || null : null,
      sdcard: this.state.remainingDiskSpace != null ? Number(this.state.remainingDiskSpace) > 0 : undefined,
      stateStale: this.isStateStale(),
    };
  }

  /**
   * 料站信息（前端与拓竹 AMS 盘同渲染）：
   *   C5P 四槽料站（2026-10-17 真机校准）= matlStationInfo.slotInfos → 槽1..槽4 彩色槽位，
   *   活动槽 = currentSlot；5M 系（A5P）= 左/右进料口（单口机型只有 right 字段，槽名落「进料口」）
   */
  getAmsTrays() {
    if (!this.state) return [];
    const ms = this.state.matlStationInfo;
    if (ms && Array.isArray(ms.slotInfos) && ms.slotInfos.length) {
      return ms.slotInfos.map((s) => ({
        slot: `槽${s.slotId}`,
        type: s.hasFilament ? (s.materialName || '未知') : '',
        colorHex: String(s.materialColor || '').replace(/^#/, ''),
        active: Number(ms.currentSlot) === Number(s.slotId),
        external: false,
      }));
    }
    const trays = [];
    // 5M 系余量走独立字段（remainUnit='g'），不冒充材料类型：
    // 此前把「余量约Xg」塞进 type，监测台当料名渲染、分发映射当材料匹配，两处全被污染
    // （2026-10-22 曼波反馈「A5P 没有 AMS」）
    // v189（曼波问「你确定 A5P 里装的是 PLA 吗」实锤）：固件有 left/rightFilamentType
    // 申报字段（屏幕装载耗材时人填，未填=空串）——此前根本没读，白白瞎掉料型感知。
    // 非空即采信进 type（观察台渲染+分发核对用），空=机器不知道装的什么（如实空着不臆造）。
    // v191（12-19 晚 P0 实锤）：固件把「未申报」写成**字符串 "None"**（Python None 的
    // JSON 序列化），不是空串——原样采信会让 type="None" 变成一个「假料型」：
    //   ①分发层 v189 核对：declared=["NONE"]，materialMatch("PLA","NONE")=false
    //     → 判定「申报与用料不符」→ **任何带材料的闪铸模型直投单被确定性拒收**；
    //   ②观察台渲染出「右进料口:None」（料位日志实证）；
    //   ③candidateTrays 池多一个假槽 → materialCover 把"无对应料"误报给用户。
    // 哨兵值一律归一为空（=机器不知道装的什么，如实空着不臆造）。
    const push = (slot, weight, declaredType) => trays.push({
      slot,
      type: normalizeDeclaredType(declaredType),
      colorHex: '',
      active: true,
      external: true,
      remain: weight != null && Number(weight) > 0 ? Math.round(Number(weight)) : null,
      remainUnit: 'g',
    });
    // v203（12-23 曼波「a5p 只有一个进料口」实锤）：**进料口存在性判据不能用 != null**。
    // 固件对不存在的口也上报 0（leftTemp=0 / estimatedLeftWeight=0 是默认值，不是「有值」）
    // → 原判据把两个口都判成存在 → 5M 单口机型（A5P）被造出**两个**槽位：
    //   ①观察台显示「左进料口 + 右进料口」两把料，实际只有一把（且是哪把不确定）；
    //   ②特种槽隔离清单按槽名匹配——标错口 = 隔离了不存在的槽，真料口仍裸奔。
    // 正解：**有证据才算存在**——温度>0（有料在加热）或余量>0（有料）或申报了料型。
    // 无证据 = 该口不存在（A5P 实测：leftTemp=0/leftWeight=0/type="" → 不存在；
    //           rightTemp=23.6 → 存在，槽名落「进料口」）。
    const portExists = (temp, weight, declaredType) => (
      (temp != null && Number(temp) > 0)
      || (weight != null && Number(weight) > 0)
      || Boolean(normalizeDeclaredType(declaredType))
    );
    const hasLeft = portExists(this.state.leftTemp, this.state.estimatedLeftWeight, this.state.leftFilamentType);
    const hasRight = portExists(this.state.rightTemp, this.state.estimatedRightWeight, this.state.rightFilamentType);
    // v203b（12-23 隔离标记静默失效根因）：**槽名必须稳定**。
    // 旧口径的名字跟着「左口是否存在」跳变：同一把物理右口，
    //   左口有值 → 叫「右进料口」；左口无值 → 叫「进料口」。
    // 特种槽隔离清单按**槽名字符串**存（specialSlotsStore.set(printerName, [槽名])），
    // 名字一跳 → 清单里的旧名再也匹配不上 → **隔离静默失效，无告警**（最坏情形：
    // 特种料口裸奔被自动分发选中 = 废件）。
    // 正解：槽名**只由物理位决定**（左口→左进料口 / 右口→右进料口），不再受对端口影响；
    //   单口机（只有右口有值）也一律叫「右进料口」→ 同一台机名字恒定。
    //   展示层要区分「单口机」由前端/文案表达，不靠改名。
    if (hasLeft) push('左进料口', this.state.estimatedLeftWeight, this.state.leftFilamentType);
    if (hasRight) push('右进料口', this.state.estimatedRightWeight, this.state.rightFilamentType);
    return trays;
  }

  /** 设备信息（与 PrinterClient.getDeviceInfo 同形状）
   *  2026-10-16 真机接入修复：manager 的 handleStateChange 会直调本方法，缺失会让
   *  每次状态事件抛 TypeError 被监听层吞掉——整台机器状态永远流不进管理面
   *  2026-10-17 C5P 校准：固件号/喷嘴口径从 detail 直取（A5P 同字段受益；无字段机型保持 null） */
  getDeviceInfo() {
    const s = this.state || {};
    const nozzle = typeof s.nozzleModel === 'string' && s.nozzleModel
      ? s.nozzleModel.split(';')[0].replace(/mm$/i, '')
      : null;
    return {
      nozzleDiameter: nozzle || null,
      nozzleType: null,
      wifiDbm: null,
      fwVersion: s.firmwareVersion || null,
      amsHumidity: null,
    };
  }

  getCameraUrl() {
    return this.state && this.state.cameraStreamUrl
      ? this.state.cameraStreamUrl
      : `http://${this.config.host}:8080/?action=stream`; // 5M Pro 出厂默认；无摄像头机型代理层会 502
  }

  // ---------- 打印控制（/control + cmd/args 信封） ----------

  /**
   * /control 命令信封（2026-10-16 协议实锤）：**必须是 {cmd, args} 结构**——
   * 此前实现的「{命令名:{参数}}」形态被固件当未知命令名**静默忽略**（仍回
   * {"code":0,"message":"Success"}，2026-10-16 真机实证：灯控回 Success 但灯无动作；
   * 文档原话「An unknown command name is ignored and still answers Success」）。
   * 认证失败可区分：错 checkCode 回 {"code":1,"message":"Access code is different"}。
   */
  async sendCommand(cmd, args) {
    return this.postJson('/control', { ...this.auth, payload: JSON.stringify({ cmd, args }) });
  }

  async pausePrint() { return this.sendCommand('jobCtl_cmd', { jobID: '', action: 'pause' }); }
  async resumePrint() { return this.sendCommand('jobCtl_cmd', { jobID: '', action: 'continue' }); }
  /**
   * 停止（2026-10-22 热修45 两步式：先暂停确认再取消）——对运行中任务直接发 cancel 的
   * 固件实测行为（R20261022-007 曼波停机实案 + 同单直发实验）：
   *   预热/调平阶段 → 回 Success 但忽略（打印照旧）；
   *   开打初期     → 回 Success 但**任务从头重打**（printDuration 归零重计）。
   * 两步式：pause → /detail 确认进 PAUSE（≤pauseConfirmMs）→ 才发 cancel。
   * **pause 未确认（仍在 PRINTING）则跳过 cancel**——该固件下那等于触发重打，比不停
   * 更糟；跳过时如实返回 cancelSent=false 供调用方报「请到屏幕操作」。
   * pause 指令本身失败/超时同走跳过路径。每步回执打日志。
   * @returns {{ack: object|null, pauseConfirmed: boolean, cancelSent: boolean, printDurationBefore: number}}
   */
  async stopPrint(opts = {}) {
    const pauseConfirmMs = Number(opts.pauseConfirmMs) || 8000;
    const pollMs = Number(opts.pollMs) || 1500;
    const printDurationBefore = this.state ? Number(this.state.printDuration) || 0 : 0;
    let pauseConfirmed = false;
    let leftPrinting = false;
    try {
      const ack = await this.pausePrint();
      console.log(`[闪铸] ${this.config.name} 停止①pause 回执: ${JSON.stringify(ack).slice(0, 100)}`);
      const deadline = Date.now() + pauseConfirmMs;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, pollMs));
        try {
          // 直接轮 /detail（不依赖 5s 后台轮询缓存——确认延迟要贴着指令走）
          const d = await this.postJson('/detail', this.auth);
          const raw = String((d && d.detail && d.detail.status) || '');
          if (!raw) continue;
          const g = STATUS_MAP[raw];
          if (g === 'PAUSE') { pauseConfirmed = true; break; }
          if (g !== 'PRINTING') { leftPrinting = true; break; } // 已取消/完成——无需②
        } catch { /* 单次状态查询失败继续等 */ }
      }
    } catch (err) {
      console.warn(`[闪铸] ${this.config.name} 停止①pause 失败: ${err.message}`);
    }
    if (!pauseConfirmed && !leftPrinting) {
      console.warn(`[闪铸] ${this.config.name} 停止①pause 未确认且仍在打印——跳过②cancel（该固件直接 cancel 会触发任务重打），请到打印机屏幕操作`);
      return { ack: null, pauseConfirmed, cancelSent: false, printDurationBefore };
    }
    const ack = await this.sendCommand('jobCtl_cmd', { jobID: '', action: 'cancel' });
    console.log(`[闪铸] ${this.config.name} 停止②cancel（pause${pauseConfirmed ? '已确认' : '已离开打印态'}）回执: ${JSON.stringify(ack).slice(0, 100)}`);
    return { ack, pauseConfirmed, cancelSent: true, printDurationBefore };
  }

  /**
   * 写料站槽位料信息（Creator 5 系列 msConfig_cmd，2026-10-17 协议档案线格式：
   * {cmd,args:{slot(1-4), mt(21 料逐字), rgb(# 前缀 24 色精确匹配)}}；调色板校验在
   * normalizeMatlChoice 内。⚠ 实测固件 1.9.9 对该命令「回 Success 但空转」——
   * 调用方必须用 /detail 回读判定成败，不得以回执当真。
   */
  async setMatlSlot(slotId, type, colorHex) {
    const { mt, rgb } = normalizeMatlChoice(type, colorHex);
    await this.sendCommand('msConfig_cmd', { slot: Number(slotId), mt, rgb });
    return { mt, rgb };
  }

  /** 腔灯（5M Pro 内置 LED；基础款 5M 无硬件但同样接受命令） */
  async lightControl(on) {
    return this.sendCommand('lightControl_cmd', { status: on ? 'open' : 'close' });
  }

  /** 清屏弹窗（打印完成/取消后屏幕弹窗会挡后续控制，文档口径）——等价屏幕上点掉弹窗 */
  async clearScreenDialog() {
    return this.sendCommand('stateCtrl_cmd', { action: 'setClearPlatform' });
  }

  /** 摄像头流开关（5M Pro 内置摄像头**需显式开流**：2026-10-16 实证——开流前 8080
   *  端口 TCP 通但 HTTP 零响应；streamCtrl_cmd open 后 MJPEG 正常出帧） */
  async startCameraStream() {
    return this.sendCommand('streamCtrl_cmd', { action: 'open' });
  }

  async stopCameraStream() {
    return this.sendCommand('streamCtrl_cmd', { action: 'close' });
  }

  // ---------- 速度/风扇/温度直控（2026-12-05 B 线机会③，协议层） ----------
  //
  // 协议依据：Parallel-7/flashforge-api-docs endpoints_5m_3.2.7.yaml（社区逆向，
  // 本仓 PRINTER-LAN-API.md §2.2 标注「未逐条核验」——真机核验项见工位 F 报告）：
  //   printerCtl_cmd      args 可部分更新：speed(50-150，固件按 M220 S<val> 映射并钳位) /
  //                       chamberFan(0-100) / coolingFan(0-100) / zAxisCompensation——
  //                       未提及字段按 -200 哨兵处理（=不变），因此**只发要改的字段，
  //                       其余键一律不带**（发 0 会误关风扇）。
  //   temperatureCtl_cmd  args：rightNozzle / platform / leftNozzle / chamber（°C，
  //                       -100=关闭，缺省/-200=不变）。
  // 灯控前车之鉴（2026-10-16 实证：受理≠动作）：三个命令全部带回读验证——命令回执
  // success 后轮询 /detail 比对目标字段，超时未体现如实返回 reflected:false，
  // 不假装成功。风扇用 circulateCtl_cmd 与百分比语义不符（那是 AD5X 内外循环字符串
  // 开关），故风扇统一走 printerCtl_cmd。

  /** 命令后 /detail 回读（stopPrint 的轮询模式抽通用）：matcher 命中即真；超时回 false
   *  并附最后一次 /detail（真机核验用——一眼看固件到底把字段回成了啥） */
  async _waitForDetailReflect(matcher, { timeoutMs = 12000, pollMs = 1500 } = {}) {
    const deadline = Date.now() + timeoutMs;
    let lastDetail = null;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, pollMs));
      try {
        const d = await this.postJson('/detail', this.auth);
        lastDetail = (d && d.detail && typeof d.detail === 'object') ? d.detail : d;
        if (lastDetail && matcher(lastDetail)) return { reflected: true, lastDetail };
      } catch { /* 单次查询失败继续等（与 stopPrint 同口径） */ }
    }
    return { reflected: false, lastDetail };
  }

  /** 回读未体现时的如实注记 + 最后观测值 */
  _notReflected(lastDetail, fields) {
    const observed = {};
    fields.forEach((f) => { observed[f] = lastDetail ? lastDetail[f] : null; });
    return { sent: true, reflected: false, observed, note: '已受理但状态未体现——固件可能空转（受理≠动作）' };
  }

  /**
   * 打印速度倍率（printerCtl_cmd speed）：固件钳位 50-150，请求超界本地先钳并如实标注。
   * 回读 /detail.printSpeedAdjust（spdMag 的机端源字段，getPrintStatus 同源）。
   * 真机实锤（2026-12-05 A5P/C5P）：空闲态 ACK 但空转——回读必 202，属正常；
   * 幂等写（目标=当前值）恒 reflected；非打印态由 manager 守卫前置拦截。
   * @returns {{sent, reflected, applied, clamped, ack, observed?, note?}}
   */
  async setSpeed(mag, opts = {}) {
    const m = Math.round(Number(mag));
    if (!Number.isFinite(m)) throw new Error(`速度倍率必须是数字（50-150），收到「${mag}」`);
    const applied = Math.min(150, Math.max(50, m));
    const ack = await this.sendCommand('printerCtl_cmd', { speed: applied });
    const { reflected, lastDetail } = await this._waitForDetailReflect(
      (d) => d.printSpeedAdjust != null && Math.abs(Number(d.printSpeedAdjust) - applied) <= 1,
      opts
    );
    const out = { sent: true, reflected, applied, clamped: applied !== m, ack };
    if (!reflected) Object.assign(out, this._notReflected(lastDetail, ['printSpeedAdjust']));
    return out;
  }

  /**
   * 风扇转速百分比（printerCtl_cmd coolingFan/chamberFan，0-100）。kind：
   *   'cooling'（默认）= 打印件冷却风扇；'chamber' = 腔风扇；'both' = 两者同值。
   * 回读 /detail.coolingFanSpeed / chamberFanSpeed（±2 容差）。
   * @returns {{sent, reflected, kind, percent, ack, observed?, note?}}
   */
  async setFanSpeed(percent, kind = 'cooling', opts = {}) {
    // 调用形态归一：kind 省略时第二个参就是 opts（对象）——不归一会把 opts 当 kind
    // 拼成 '[object Object]' 拒单
    if (kind && typeof kind === 'object') { opts = kind; kind = 'cooling'; }
    const p = Math.round(Number(percent));
    if (!Number.isFinite(p) || p < 0 || p > 100) {
      throw new Error(`风扇转速必须是 0-100 的整数百分比，收到「${percent}」`);
    }
    const k = String(kind || '').trim().toLowerCase() || 'cooling';
    const args = {};
    if (k === 'cooling' || k === 'both') args.coolingFan = p;
    if (k === 'chamber' || k === 'both') args.chamberFan = p;
    if (!Object.keys(args).length) throw new Error(`风扇类型「${kind}」不认识（可用 cooling/chamber/both）`);
    const ack = await this.sendCommand('printerCtl_cmd', args);
    const want = [];
    if (args.coolingFan != null) want.push(['coolingFanSpeed', args.coolingFan]);
    if (args.chamberFan != null) want.push(['chamberFanSpeed', args.chamberFan]);
    const { reflected, lastDetail } = await this._waitForDetailReflect(
      (d) => want.every(([f, t]) => d[f] != null && Math.abs(Number(d[f]) - t) <= 2),
      opts
    );
    const out = { sent: true, reflected, kind: k, percent: p, ack };
    if (!reflected) Object.assign(out, this._notReflected(lastDetail, want.map(([f]) => f)));
    return out;
  }

  /**
   * 目标温度（temperatureCtl_cmd）：nozzle→rightNozzle（右/主喷嘴）、bed→platform，°C。
   * 0=关闭（发 -100）；只发传入的通道，未传通道不带键（=不变）。C5P 四喷头的
   * leftNozzle/chamber 通道本批不接（B 线只开主喷嘴+热床）。
   * 回读 /detail.rightTargetTemp / platTargetTemp（±2 容差；关闭时固件应回 0）。
   * @returns {{sent, reflected, target:{nozzle,bed}, ack, observed?, note?}}
   */
  async setTemp(nozzle, bed, opts = {}) {
    const args = {};
    const want = [];
    const target = { nozzle: null, bed: null };
    if (nozzle != null && nozzle !== '') {
      const n = Math.round(Number(nozzle));
      if (!Number.isFinite(n) || n < 0 || n > 320) throw new Error(`喷嘴目标温度必须在 0-320°C（0=关闭），收到「${nozzle}」`);
      args.rightNozzle = n > 0 ? n : -100;
      target.nozzle = n > 0 ? n : 0;
      want.push(['rightTargetTemp', target.nozzle]);
    }
    if (bed != null && bed !== '') {
      const b = Math.round(Number(bed));
      if (!Number.isFinite(b) || b < 0 || b > 140) throw new Error(`热床目标温度必须在 0-140°C（0=关闭），收到「${bed}」`);
      args.platform = b > 0 ? b : -100;
      target.bed = b > 0 ? b : 0;
      want.push(['platTargetTemp', target.bed]);
    }
    if (!want.length) throw new Error('setTemp 需要至少一个目标温度（nozzle / bed 至少传一个）');
    const ack = await this.sendCommand('temperatureCtl_cmd', args);
    const { reflected, lastDetail } = await this._waitForDetailReflect(
      (d) => want.every(([f, t]) => d[f] != null && Math.abs(Number(d[f]) - t) <= 2),
      opts
    );
    const out = { sent: true, reflected, target, ack };
    if (!reflected) Object.assign(out, this._notReflected(lastDetail, want.map(([f]) => f)));
    return out;
  }

  // ---------- 文件分发（/uploadGcode + /printGcode） ----------

  /**
   * 上传打印文件到打印机 /data（gcode/gx/3mf）。printNow=false 仅上传，
   * 打印动作走 startFile（分发引擎两步式：先传后打，失败可重试不重传）。
   * 超时（2026-10-18 A5P 实案 `terminated` 修复）：**不能用 8s 轮询超时**——1MB gcode
   * 走嵌式 HTTP 分分钟超过 8s，被 AbortSignal 掐断即报「terminated」、分发失败重试；
   * 上传独立 120s（FF_UPLOAD_TIMEOUT_MS 可调），大文件也有余量
   */
  async uploadBuffer(buffer, fileName, { printNow = false, levelingBeforePrint = false } = {}) {
    const form = new FormData();
    form.append('gcodeFile', new Blob([buffer]), fileName);
    const headers = {
      serialNumber: this.auth.serialNumber,
      checkCode: this.auth.checkCode,
      fileSize: String(buffer.length),
      printNow: printNow ? 'true' : 'false',
      levelingBeforePrint: levelingBeforePrint ? 'true' : 'false',
    };
    const res = await this.rawFetch('/uploadGcode', { method: 'POST', headers, body: form }, UPLOAD_TIMEOUT_MS);
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch { /* 非 JSON 响应按原文报错 */ }
    // code!==0 一律失败（2026-10-18 A5P：busy=code:2，旧判据 >=400 会当成功继续开打）
    if (!res.ok || (data && data.code != null && Number(data.code) !== 0)) {
      const msg = (data && data.message) || text.slice(0, 200);
      // v206（12-23 闪铸C5P 实案：R20261223-002 三次分发全挂在同一前置条件）：
      //   ① uploadGcode 失败(HTTP 200) code=2「Printer is busy」
      //   ② 下一轮 fetch failed（网络）
      //   ③ 再一轮 terminated（连接被掐）
      //   → 分发重试耗尽转人工，单白跑一趟。
      // 真根因 = **上一单打完的屏幕弹窗挡住了下一单上传**（闪铸「打印完成」页不自动清）——
      //   文档口径的解法就是 clearScreenDialog（stateCtrl_cmd setClearPlatform，等价屏幕
      //   点掉弹窗），但此前只在人工端点用，上传链**没有**用它自愈。
      // 修法：code=2（busy）→ 自动清屏一次 → 重传一次。仍 busy 才报错（人工介入）。
      // ⚠ 只对 code=2 生效（明确的 busy 语义）；其他失败码不乱清屏（避免掩盖真故障）。
      // v208（12-23 取证实锤）：**清屏清不掉这个弹窗**——C5P 实测 setClearPlatform 返回
      // code:0 Success，1.5s 后重传照样 code=2 busy；关相机流后同此；试 printNow=true /
      // jobCtl cancel / 五种 stateCtrl action 全不奏效。**「清屏成功」是 ACK 空转**
      // （与 12-07 A5P 实锤同款：远程清不掉，只能人点屏幕「确认」）。
      //   → 因此 busy 不能靠重试自愈，必须**上报成「等弹窗」形态**让分发层走自动恢复链
      //   （sweepGivenUpDialogRecovery：机端 FINISH→IDLE = 弹窗被点掉 → 自动恢复分发）。
      //   载体 = 错误消息里的稳定标记（下游按标记判定，不靠文案措辞）。
      if (data && Number(data.code) === 2) {
        console.warn(`[闪铸] ${this.config.name} uploadGcode 报 busy（屏幕可能在打印完成/弹窗页）→ 自动清屏一次后重传`);
        try {
          await this.clearScreenDialog();
          // 弹窗消失需要时间（固件处理 + 屏幕刷新）——等 1.5s 再重传
          await new Promise((r) => setTimeout(r, 1500));
          const res2 = await this.rawFetch('/uploadGcode', { method: 'POST', headers, body: form }, UPLOAD_TIMEOUT_MS);
          const text2 = await res2.text();
          let data2 = null;
          try { data2 = JSON.parse(text2); } catch { /* 非 JSON */ }
          if (res2.ok && (!data2 || data2.code == null || Number(data2.code) === 0)) {
            console.log(`[闪铸] ${this.config.name} 清屏后重传成功（busy 自愈）`);
            return data2;
          }
          const busy2 = Number(data2 && data2.code) === 2;
          // v208：仍 busy = 弹窗没清掉（清屏 ACK 空转，实锤）——打稳定标记让分发层
          // 走「等弹窗自动恢复」链，而不是拿通用失败文案让人工猜。
          const busyHint2 = busy2
            ? `（打印机忙碌：已自动清屏一次仍 busy${BUSY_DIALOG_MARKER}——请在打印机屏幕上点掉后重试）`
            : '';
          throw new Error(`uploadGcode 失败(HTTP ${res2.status}): ${(data2 && data2.message) || text2.slice(0, 200)}${busyHint2}`);
        } catch (err) {
          if (String(err.message || '').startsWith('uploadGcode 失败')) throw err;
          // 清屏本身失败 → 带上原始 busy 语义报错（不要把清屏异常伪装成上传异常）
          // v208：清屏请求自己被 RST/网络失败 —— 但这**不能**改判「等弹窗」：清屏失败
          // 说明通道问题，不是弹窗。仍按 busy 上报并带标记（保守：宁可多等人点一次屏幕）。
          throw new Error(`uploadGcode 失败(HTTP ${res.status}): ${msg}（打印机忙碌：屏幕可能停在打印完成/弹窗页${BUSY_DIALOG_MARKER}；自动清屏也失败：${err.message}——请在打印机屏幕上点掉后重试）`);
        }
      }
      const busyHint = Number(data && data.code) === 2
        ? `（打印机忙碌：屏幕可能停在打印完成/弹窗页${BUSY_DIALOG_MARKER}——请在打印机屏幕上点掉后重试）`
        : '';
      throw new Error(`uploadGcode 失败(HTTP ${res.status}): ${msg}${busyHint}`);
    }
    return data;
  }

  /** 打印 /data 里已有的文件（分发引擎 uploadBuffer 后调用）——开打指令同样给长超时
   *  （固件要解析 gcode 并启动，8s 轮询口径不够；2026-10-18 A5P 实案） */
  async startFile(fileName, { levelingBeforePrint = false } = {}) {
    return this.postJson('/printGcode', {
      ...this.auth,
      fileName,
      levelingBeforePrint: levelingBeforePrint ? 'true' : 'false',
    }, PRINT_TIMEOUT_MS);
  }

  /** 远端文件清单（/gcodeList，观察台/分发去重用）——清单可能较大，放宽到 20s
   *  v163 备案：暂无调用方（闪铸文件管理 UI 未建），后续接 /gcodeList 端点时启用 */
  async listFiles() {
    const data = await this.postJson('/gcodeList', this.auth, 20000);
    return (data && data.gcodeFileList) || [];
  }

  /**
   * 8899 TCP 实时坐标查询（2026-12-05 DEVLOG v160 已验证协议）：`~M114\n` 回
   * `X:123.45 Y:67.8 Z:9.01 ...` 格式。要点：
   *   - 8899 免认证（不走 serial/checkCode）；`~` 前缀必须——裸命令被固件静默吞；
   *   - 一次查询一连接（net.connect → 发令 → 行缓冲收集 → 用完即关），不复用 8898
   *     轮询通道，也不与既有 /detail 链路互相影响；
   *   - 3s 总超时；解析失败回 { ok:false, raw }，连接/超时错误直接抛给调用方。
   * @returns {Promise<{x: number|null, y: number|null, z: number|null, ok: boolean, raw?: string}>}
   */
  queryPosition() {
    return new Promise((resolve, reject) => {
      const sock = net.connect({ host: this.config.host, port: 8899, timeout: 3000 });
      let buf = '';
      let settled = false;
      const done = (fn, arg) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { sock.destroy(); } catch { /* 已关 */ }
        fn(arg);
      };
      const timer = setTimeout(() => done(reject, new Error(`8899 M114 查询超时（3s）: ${this.config.host}`)), 3000);
      sock.setTimeout(3000, () => done(reject, new Error(`8899 连接空闲超时: ${this.config.host}`)));
      sock.on('error', (err) => done(reject, err));
      sock.on('connect', () => sock.write('~M114\n'));
      sock.on('data', (d) => {
        buf += d.toString('utf8');
        // 行缓冲：M114 回报以换行收尾，凑齐含坐标的完整行才解析
        if (!buf.includes('\n')) return;
        done(resolve, this._parseM114(buf));
      });
      sock.on('close', () => {
        // 服务端先关连接且缓冲里有内容（无换行）也尝试解析一次
        if (!settled && buf.trim()) done(resolve, this._parseM114(buf));
      });
    });
  }

  /** M114 报文 → {x, y, z, ok, raw}（纯函数便于测试）：`X:12.3 Y:4.5 Z:0.0` 冒号+数值 */
  _parseM114(raw) {
    const out = { x: null, y: null, z: null, ok: false, raw: String(raw || '') };
    const text = out.raw;
    const grab = (axis) => {
      const m = new RegExp(`\\b${axis}\\s*:\\s*(-?\\d+(?:\\.\\d+)?)`, 'i').exec(text);
      return m ? Number(m[1]) : null;
    };
    out.x = grab('X');
    out.y = grab('Y');
    out.z = grab('Z');
    out.ok = out.x != null || out.y != null || out.z != null;
    return out;
  }

  // ---------- HTTP 底座 ----------

  async rawFetch(pathname, options = {}, timeoutMs = HTTP_TIMEOUT_MS) {
    const controller = new AbortController();
    // v178 P0 修复（审查工位D P0-2）：timer 原在 finally（fetch resolve=响应头到）即清——
    // 调用方随后的 res.text() 读 body 完全无超时，半死固件滴流响应体可无限挂死
    // postJson/uploadBuffer/_waitForDetailReflect/stopPrint 确认轮询（A5P 8080 半死实案族）。
    // 改为成功路径**不清** timer：signal 作用域覆盖 body 读取，超时 abort 令 text() 抛
    // TimeoutError；对已完成请求的 abort 是 no-op，timer 到期自行回收（每请求最多挂一个）。
    // 失败路径立即清（请求没成，别拖到到期）。
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(this.base + pathname, { ...options, signal: controller.signal });
    } catch (err) {
      clearTimeout(timer);
      // v129：terminated = 服务端中途断开（8080 半死 RST 指纹，区别于超时 abort 的
      // 「TimeoutError」）——透传给分发层做首轮熔断判定
      // v191（12-19 晚 P0 实锤）：**上传/开打通道**的 terminated 不得置「机器半死」标——
      // 12-19 C5P 三连失败实案：/uploadGcode 一次 RST（terminated）就把机器标成半死，
      // 分发层据此判「重试必败」→ 首轮熔断转放弃池 + 群播「建议断电重启」；
      // 而该机事后自愈（8h 后连传两次小文件皆 code:0 Success）、从未断电、从未需要重启——
      // 「断电重启」是我们自己喊错的，且三个本可重试的单被打进放弃池。
      // 真正判据 = **轮询通道**（/detail）连续不通（pollOnceInner 的 catch 处置），
      // 上传通道 RST 只算本次上传失败（可重试），两者不再混同。
      throw err;
    }
  }

  async postJson(pathname, body, timeoutMs = HTTP_TIMEOUT_MS) {
    const res = await this.rawFetch(pathname, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }, timeoutMs);
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch {
      throw new Error(`闪铸 ${pathname} 响应非 JSON (HTTP ${res.status}): ${text.slice(0, 120)}`);
    }
    // 2026-10-18 A5P 实案：闪铸的业务失败码不止 >=400——「Printer is busy」是 **code:2**，
    // 旧判据（>=400）把它当成功放行（上传被拒却继续开打）。一律 code!==0 视为失败，
    // 并给 busy 附人话（固件在「打印完成」页时拒绝上传，屏幕点掉即恢复）
    if (!res.ok || (data && data.code != null && Number(data.code) !== 0)) {
      const msg = (data && data.message) || text.slice(0, 120);
      const busyHint = Number(data && data.code) === 2
        ? '（打印机忙碌：屏幕可能停在打印完成/弹窗页——请在打印机屏幕上点掉后重试）'
        : '';
      throw new Error(`闪铸 ${pathname} 失败 (HTTP ${res.status}): ${msg}${busyHint}`);
    }
    return data;
  }
}

// 拓竹侧 client.js 的 GCODE_STATE_MAP 中文语义，闪铸照抄保持前端一致
const GCODE_STATE_TEXT = {
  PRINTING: '打印中',
  PAUSE: '暂停',
  FINISH: '已完成',
  FAILED: '故障',
  IDLE: '空闲',
};

module.exports = FlashforgeClient;
module.exports.STATUS_MAP = STATUS_MAP;
module.exports.GCODE_STATE_MAP = GCODE_STATE_TEXT;
module.exports.FILAMENT_MATERIALS = FILAMENT_MATERIALS;
module.exports.FILAMENT_COLORS = FILAMENT_COLORS;
module.exports.normalizeMatlChoice = normalizeMatlChoice;
module.exports.isCreator5Model = isCreator5Model;
