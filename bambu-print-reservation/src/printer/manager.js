const config = require('../config');
const PrinterClient = require('./client');
const FlashforgeClient = require('./flashforge');
const bitableApi = require('../feishu/bitable');
const { capabilitiesFor, supports, STATE_SETS, REGISTRY } = require('./capabilities');

/**
 * 机型 → 品牌适配层分派（2026-10-18 P0：能力矩阵统一收编，见 capabilities.js，
 * 业务代码不再自写机型正则）。未知型号默认按拓竹处理（保持老 .env 兼容）。
 */
function brandOf(model) {
  return capabilitiesFor(model).brand;
}

// 判断打印机是否支持自动分发：两条链路就绪后拓竹与闪铸均可（gcode/3mf 文件类型
// 由 dispatcher 按品牌校验）
// v211（审查 A 域 P1-5 实锤：brandOf 永不返回 'unknown'——DEFAULT_CAP brand='bambu'
// 兜底使本判据恒真死条件，未登记机型被当拓竹参与自动分发；工程 3mf v187 豁免链会按
// 拓竹档现场切片下发→废件）。改按 REGISTRY 命中判定；brandOf 的全局兜底语义不动
// （相机/topic/适配层消费方依赖它）。
function isAutoDispatchable(printer) {
  const m = String(printer.model || '').toUpperCase();
  return REGISTRY.some((r) => r.match.test(m));
}

/**
 * 摄像头通道类型（观察台画面区按此选渲染器，2026-10-18 起由能力矩阵给出）：
 *   p1stream = 历史通道（P1/A1 已改走 mjpeg），保留代码不再映射机型
 *   mjpeg    = JPEG 帧流经服务端代理：闪铸 8080 HTTP MJPEG；拓竹 P1/A1 6000 TLS+认证包
 *   rtsp     = 拓竹 X1/H2D 系 RTSPS:322（服务端 WS 中继 + 前端 WebCodecs 解码）
 *   null     = 未知机型
 */
function cameraKind(printer) {
  return capabilitiesFor(printer.model).camera;
}

/**
 * gcodeState 变迁 → jobEvent 判定（纯函数，单测覆盖）。
 * prevState 为空（服务重启/重连后的首个报文）时：完成事件可能落在停机窗口——
 * 打印机实况 FINISH 且引擎仍登记着 activeTask → 补发 finish；实况 IDLE 且有
 * activeTask → 补发 idle（幽灵收尾，走既有失败重排通道）。无任务时首报文不发事件。
 */
function resolveJobEvent(prevState, to, hasActiveTask) {
  if (!prevState) {
    if (to === 'FINISH' && hasActiveTask) return 'finish';
    if (to === 'IDLE' && hasActiveTask) return 'idle';
    return null;
  }
  if (prevState === to) return null;
  // v170h（曼波问「X1C 正常工作为什么播报打印异常」实案）：PAUSE→RUNNING/PRINTING =
  // 机端恢复——此前并入 start（重复触发幂等无害但语义缺失），暂停→恢复的通知链断裂：
  // 申请人只收到「挂起等人工」永远等不到「已恢复」。恢复优先于 start 判定。
  if (prevState === 'PAUSE' && (to === 'PRINTING' || to === 'RUNNING')) return 'resumed';
  // RUNNING = H2 新固件的打印执行态（2026-10-16 实测），与 PRINTING 同义并入 start 判定
  if ((to === 'PRINTING' || to === 'RUNNING') && !['RESUME'].includes(prevState)) return 'start';
  // 注意 FINISH → finish 分支在前，idle 分支不再判 FINISH（否则永不可达）
  if (to === 'FINISH') return 'finish';
  if (to === 'FAILED') return 'failed';
  // v125（曼波令「报错私信和群内通知没有触发」实案 R20261120-001）：机端 HMS 警告触发
  // 自动 PAUSE——此前 PAUSE 不产生任何事件，机端报错暂停对通知链完全不可见（申请人/
  // 群里全无动静，人到了机器旁才知道）。进 PAUSE 瞬间发 'paused' 事件（PAUSE→PAUSE 抑制）
  if (to === 'PAUSE' && prevState !== 'PAUSE') return 'paused';
  // 任何非空闲态 → 空闲 = 「机器恢复可用」信号（2026-10-16 曼波真单卡滞修复）：
  // 此前仅认 PRINTING→IDLE，打印机 FAILED（失败/取消后驻留故障态）→ 屏幕消除 → IDLE
  // 的恢复路径不触发匹配，等待中的队列静默卡死。匹配侧有队列/空闲/槽位多重门控，多余触发幂等无害。
  if (to === 'IDLE') return 'idle';
  return null;
}

/**
 * 「动机械」类远控指令（回原点/轴移动/校准/退料）的状态门控（纯函数，单测覆盖）：
 * 仅空闲/已完成/故障态可点——打印中、暂停、准备中一律拒绝，防手滑毁件毁喷头。
 * 速度/风扇/灯/gcode 打印中可用（调参正是打印中的需求），不走此门。
 */
function canJogMachine(gcodeState) {
  // v167 B 线迁移②：集合收编进 capabilities.STATE_SETS.idleOnly（单一事实源）
  return STATE_SETS.idleOnly.includes(String(gcodeState || '').toUpperCase());
}

/**
 * 残留故障可派单判定（2026-10-16 曼波令·方案B，纯函数单测覆盖）：打印被取消/失败后
 * H2 固件把 gcode_state=FAILED 挂住且**对指令免疫**（clean_print_error/stop 实测全受理
 * 但不生效，屏幕亦无提示），机器实际静止可用。放行「静止残留」参与分发——新任务开打时
 * 固件用新状态顶掉残留（Bambu Studio 同口径）；真故障（有在打痕迹：activeTask/进度>0）
 * 不放行。失联门由调用方（getAvailablePrinters 的报文新鲜度）把守。
 */
function canDispatchResidueFailed(p) {
  if (!p || p.status !== '故障' || String(p.gcodeState || '').toUpperCase() !== 'FAILED' || p.activeTask) return false;
  // v152：progress>0 视为在打痕迹（003 实案：取消后固件不清状态）。
  // v170e 修正（A1mini 12-06 实案）：FINISH→FAILED 粘滞转换后 progress 残留 100
  // 不代表在打——温度证据空闲（喷嘴无加热目标+已冷却）=静止残留，与 external.js
  // 挂态空转探测同口径。真在打（喷嘴有目标/高温）仍排队等恢复。
  if (!(Number(p.progress) > 0)) return true;
  const nozzleCool = Number(p.nozzleTemp) < 50;
  const noTarget = p.nozzleTargetTemp == null || Number(p.nozzleTargetTemp) === 0;
  return nozzleCool && noTarget;
}

class PrinterManager {
  constructor() {
    this.clients = {};
    this.printerStates = {};
    this.listeners = [];
    this.tempHistory = {}; // printerId → 温度采样环形数组（v64 生命体征面板，内存驻留）
    // 状态签名缓存（printerId → 上次写表签名）：60s 轮询此前无条件 upsert，
    // 状态没变化也整行重写（lastUpdate 带时间戳每行必变），白烧写配额并制造
    // 表格变更噪音——签名不变则本轮跳过写表
    this.statusSignatures = new Map();
    this.init();
  }

  async init() {
    for (const printer of config.printers) {
      this.printerStates[printer.id] = {
        ...printer,
        brand: brandOf(printer.model),
        autoDispatch: isAutoDispatchable(printer),
        status: '未连接',
        gcodeState: '',
        currentJob: '',
        progress: 0,
        remainingMinutes: 0,
        nozzleTemp: null,
        bedTemp: null,
        chamberTemp: null,
        nozzleTargetTemp: null,
        bedTargetTemp: null,
        fans: null,
        speedLevel: null,
        lights: null,
        hms: [],
        nozzles: null,
        amsUnits: [],
        layerNum: 0,
        totalLayers: 0,
        subtaskName: '',
        printType: '',
        spdMag: null,
        queueTotal: 0,
        sdcard: false,
        printError: 0,
        failReason: 0,
        deviceInfo: null,
        ams: [],
        // 当前正在执行的任务（dispatcher 写入，用于播报与状态展示）
        activeTask: null,
        lastUpdate: new Date(),
      };

      if (!this.printerStates[printer.id].autoDispatch) {
        console.log(`[打印机管理] ${printer.name}(${printer.model}) 为未知品牌机型，仅登记不参与自动分发`);
        continue;
      }

      // 品牌分派：拓竹=MQTT 长连（bambu-link），闪铸=HTTP 轮询（flashforge）
      const client = this.printerStates[printer.id].brand === 'flashforge'
        ? new FlashforgeClient(printer)
        : new PrinterClient(printer);
      this.clients[printer.id] = client;

      client.on('connect', () => this.handleConnect(printer.id));
      client.on('disconnect', () => this.handleDisconnect(printer.id));
      client.on('state', (state) => this.handleStateChange(printer.id, state));
      client.on('error', (err) => this.handleError(printer.id, err));

      setTimeout(() => this.connectPrinter(printer.id), printer.id * 2000);
    }

    // 2026-10-05 路线 A：打印机状态写多维表格的同步已停用（表格不再是数据面）；
    // syncPrinterStatusToBitable 方法保留备查，不再由 init/定时器调用
  }

  async connectPrinter(printerId) {
    const client = this.clients[printerId];
    if (!client) {
      console.error(`[打印机管理] 未找到打印机 ${printerId}`);
      return;
    }

    try {
      await client.connect();
    } catch (err) {
      console.error(`[打印机管理] 打印机 ${printerId} 连接失败:`, err.message);
      // 2026-10-17 X1C 掉网实案：连接失败 ≠ 机器故障，不写「故障」——链路状态由
      // stateStale 承载（观察台渲染灰「离线」+ 快照），机器故障只认 gcodeState=FAILED
    }
  }

  async disconnectPrinter(printerId) {
    const client = this.clients[printerId];
    if (!client) return;

    await client.disconnect();
  }

  handleConnect(printerId) {
    console.log(`[打印机管理] 打印机 ${printerId} 已连接`);
    // 连接建立后立刻拉一次全量状态（含 AMS），status 由 state 消息刷新
    const client = this.clients[printerId];
    if (client) {
      const state = client.getState();
      if (state) this.handleStateChange(printerId, state);
    }
    this.updateState(printerId, {});
    // v226：回线事件透出（dispatcher 监听——现场断电重启/脱网恢复后清视觉复验退避并
    // 跑一次发单级验收：相机恢复+板空即自动摘取件闸；退避节流在监听方）
    try { this.notifyListeners('printerConnect', this.printerStates[printerId] || { id: printerId }); } catch { /* 监听异常不外抛 */ }
  }

  handleDisconnect(printerId) {
    console.log(`[打印机管理] 打印机 ${printerId} 已断开`);
    this.updateState(printerId, { status: '未连接', gcodeState: '' });
  }

  /**
   * 状态刷新：以 gcodeState 为准映射中文状态；
   * gcodeState 关键变迁发 jobEvent（分发引擎靠它触发匹配与收尾）
   */
  handleStateChange(printerId, state) {
    const client = this.clients[printerId];
    if (!client) return;

    const status = client.getPrintStatus();
    if (!status) return;

    const prev = this.printerStates[printerId];
    const prevState = prev.gcodeState;

    this.updateState(printerId, {
      status: status.status,
      gcodeState: status.gcodeState,
      currentJob: status.currentFile,
      progress: status.progress,
      remainingMinutes: status.remainingMinutes,
      nozzleTemp: status.nozzleTemp,
      bedTemp: status.bedTemp,
      chamberTemp: status.chamberTemp,
      nozzleTargetTemp: status.nozzleTargetTemp,
      bedTargetTemp: status.bedTargetTemp,
      fans: status.fans,
      speedLevel: status.speedLevel,
      lights: status.lights,
      hms: status.hms || [],
      nozzles: status.nozzles || null,
      nozzleDiameters: status.nozzleDiameters || null, // 机端实装喷嘴口径（v97 喷嘴硬校验）
      amsUnits: typeof client.getAmsUnits === 'function' ? client.getAmsUnits() : [],
      layerNum: status.layerNum || 0,
      totalLayers: status.totalLayers || 0,
      subtaskName: status.subtaskName || '',
      printType: status.printType || '',
      spdMag: status.spdMag ?? null,
      queueTotal: status.queueTotal || 0,
      sdcard: Boolean(status.sdcard),
      printError: status.printError || 0,
      failReason: status.failReason || 0,
      doorOpen: status.doorOpen ?? null, // 门传感器（v170p：home_flag/stat bit23 探针，null=无传感器）
      errorCode: status.errorCode || null, // 闪铸故障证据（热修49 失败重排证据门）
      deviceInfo: typeof client.getDeviceInfo === 'function' ? client.getDeviceInfo() : null,
      ams: client.getAmsTrays(),
    });

    // 关键变迁 → jobEvent（dispatcher 用它触发匹配、播报用它与完成/失败）；
    // activeTask 取自引擎写入的 printerState（上方 prev 快照，先于 updateState）——
    // 首报文补收尾事件依赖它判「有无任务在册」
    const event = resolveJobEvent(prevState, status.gcodeState, Boolean(prev.activeTask));
    if (event) {
      console.log(`[打印机管理] ${prev.name} 任务变迁: ${prevState || '(首报文)'} → ${status.gcodeState} (${event})`);
      // rawStatus（热修47）：闪铸机端取消指纹（canceling/cancel）随事件透传给分发引擎
      this.notifyListeners('jobEvent', { printer: this.printerStates[printerId], event, prevState, gcodeState: status.gcodeState, rawStatus: status.rawStatus });
    }
  }

  handleError(printerId, err) {
    console.error(`[打印机管理] 打印机 ${printerId} 错误:`, err.message);
    // 2026-10-17 X1C 掉网实案：连接级错误（重连 ETIMEDOUT 等）一律不覆写 status——
    // 此前误置 status:'故障' 把「离线」渲染成红「故障」（机器其实在照常打印）。
    // 语义分层：机器故障由 gcodeState=FAILED 驱动；链路状态由 stateStale 承载，
    // 观察台据 stateStale 渲染灰「离线」+「快照: 上次状态」。
  }

  updateState(printerId, patch) {
    const prev = this.printerStates[printerId];
    if (!prev) return;
    // 料位变更审计（2026-10-23 热修46，A1mini 换料同步争议）：机端换料→监测台的
    // 时延从此可测——槽位料型/颜色变化打「旧 → 新」日志，双向同步争议一眼定责
    if (Array.isArray(patch.ams) && Array.isArray(prev.ams)) {
      const sig = (t) => `${t.slot}:${t.type || '空'}${t.colorHex ? '/' + String(t.colorHex).slice(0, 6) : ''}`;
      const before = prev.ams.map(sig).join(' | ');
      const after = patch.ams.map(sig).join(' | ');
      if (before !== after) console.log(`[料位] ${prev.name}: ${before || '(空)'} → ${after || '(空)'}`);
    }
    // 温度历史采样（v64 生命体征面板数据源）：状态报文高频到达，限流 ≥5s 一个点；
    // 环形上限 360 点（≈30 分钟 @5s），内存驻留不落盘（重启清空，面板自然重新积累）
    if ((patch.nozzleTemp != null || patch.bedTemp != null)) {
      const hist = this.tempHistory[printerId] || (this.tempHistory[printerId] = []);
      const now = Date.now();
      if (!hist.length || now - hist[hist.length - 1].ts >= 5000) {
        hist.push({
          ts: now,
          nozzle: Number(patch.nozzleTemp ?? prev.nozzleTemp) || null,
          bed: Number(patch.bedTemp ?? prev.bedTemp) || null,
          nozzleTarget: Number(patch.nozzleTargetTemp ?? prev.nozzleTargetTemp) || null,
          bedTarget: Number(patch.bedTargetTemp ?? prev.bedTargetTemp) || null,
        });
        if (hist.length > 360) hist.splice(0, hist.length - 360);
      }
    }
    const next = { ...prev, ...patch, lastUpdate: new Date() };
    // v192（自查抓到的回归修正）：**半死标双写到 printerStates 底层**——
    // v191 把分发层熔断收窄为 `terminated && printer.halfDead`，但分发链上的 printer
    // 对象来自 getAvailablePrinters()（= printerStates 原始对象），而 halfDead 此前
    // **只在 getApiStates() 的派生层附加** → 分发链读到 undefined → 双条件恒 false
    // → **真半死机永远不再熔断**（把 v129 的确定性失败防线修没了）。
    // 修法：半死标在 updateState（printerStates 唯一写入口）同步落一次，
    // getApiStates() 那层保留（派生层再算一次，值同源）。
    const client = this.clients[printerId];
    if (client) next.halfDead = Boolean(client.serviceHalfDead);
    this.printerStates[printerId] = next;
  }

  /** 全机队温度历史（v64 生命体征面板）：{printerId: {points, cap}}——一次请求全部拉走 */
  getTempHistory() {
    const out = {};
    for (const printer of this.printerStates ? Object.values(this.printerStates) : []) {
      out[printer.id] = { points: (this.tempHistory[printer.id] || []).slice(-360), cap: 360 };
    }
    return out;
  }

  /** 全机队 AMS 同步（v82）：逐在线拓竹机发 pushall 触发全量重推（闪铸 HTTP 轮询无此需要） */
  async refreshAllAms() {
    const results = [];
    await Promise.all(Object.entries(this.clients || {}).map(async ([printerId, client]) => {
      const p = this.printerStates[printerId] || {};
      if (p.brand !== 'bambu' || !client) return;
      try {
        await client.refreshPushAll();
        results.push({ id: Number(printerId), name: p.name, ok: true });
      } catch (err) {
        results.push({ id: Number(printerId), name: p.name, ok: false, error: err.message });
      }
    }));
    return results;
  }

  on(event, callback) {
    this.listeners.push({ event, callback });
  }

  off(event, callback) {
    this.listeners = this.listeners.filter(
      (l) => !(l.event === event && l.callback === callback)
    );
  }

  notifyListeners(event, ...args) {
    this.listeners.forEach((l) => {
      if (l.event === event) {
        try {
          l.callback(...args);
        } catch (err) {
          console.error(`[打印机管理] 监听器错误:`, err.message);
        }
      }
    });
  }

  getPrinterState(printerId) {
    return this.printerStates[printerId] || null;
  }

  getAllPrinterStates() {
    return Object.values(this.printerStates);
  }

  /**
   * API 输出形态：附加实时失联标注（stateStale）——status 停留在最后一次报文的
   * 「空闲」而报文早已过期（幽灵空闲）时，页面能看到「失联」警示而非误信空闲
   */
  getApiStates() {
    return Object.values(this.printerStates).map((p) => {
      const client = this.clients[p.id];
      // v114 派生显示态（曼波令「已完成等取件和空闲区分开」）：打完挂取件闸的机器
      // displayStatus='等取件'（黄标）——与「空闲/已完成（可接单）」在 UI 上区分。
      // 状态机本体（p.status）不动：逻辑消费点（候选过滤 ['空闲','已完成']）语义正确。
      // receiptHold 惰性 require 防循环依赖（同下方 receiptHold 字段的既有模式）
      // v203（曼波 12-22「离线机器直接标记为离线」）：失联机 displayStatus 一律「离线」——
      // 此前失联机 status 停留在最后一次报文态（「已完成」「空闲」都出现过），观察台
      // 只有角落一个小「失联」tag，卡片主体颜色还是绿的，一眼看过去像台健康机器。
      // P1S 12-22 实案：lastStateAt 10h 前 stateStale=true，状态仍显「已完成」。
      // 注意顺序：离线判定在「等取件」之前——人要看到的首先是「这机器失联了」，
      // 取件闸的语义（板上有件）在它回线前根本无从执行。
      const stateStaleNow = client ? client.isStateStale() : true;
      const displayStatus = stateStaleNow
        ? '离线'
        : (() => {
          try {
            const hold = require('../services/dispatcher').receiptHold;
            if ((p.status === '已完成' || p.status === '空闲') && hold && hold.has(p.id)) return '等取件';
          } catch (err) {
            // v163 轮1（D 线 P0）：静默吞→记日志——dispatcher require 异常会让「等取件」黄标
            // 整条静默失效，历史「manager require 断链两代上线即死」事故同款形态
            console.warn('[打印机管理] displayStatus 取闸失败（dispatcher require 异常）:', err.message);
          }
          return p.status;
        })();
      // v240 审查修复（架构工位 P0）：accessCode/serial 是 LAN 直连凭证（MQTT 登录名=serial、
      // 密码=accessCode；RTSPS 6000/322 认证同源），不得随 API DTO 下发——此前 {...printer} 进
      // printerStates、这里再 ...p，任意登录成员经 /api/printers、/available、/:id 即可拿到六台机
      // 的凭证绕过本系统 RBAC 直连机器（01-01 生产实测 accessCode/serial 全员可见）。
      // 内部需要凭证的路径读 getPrinterState 原始对象或 config.printers，不走本 DTO。
      const { accessCode: _secretAccessCode, serial: _secretSerial, ...publicFields } = p;
      return {
        ...publicFields,
        displayStatus,
        // v124 特种隔离：该机的隔离槽位名清单（机队坞/观察台 🧪 标记 + 提单侧槽选器标注）
        specialSlots: (() => {
          // v163 轮1（D 线 P0）：catch→[] 会让特种槽隔离静默失效——清单读失败时整机按
          // 「无特种槽」参与匹配，单子会打在特种废料上（真实耗材浪费非纯可观测性）。
          // 区分「无清单」（合法空）与「读失败」（要人知道）
          try { return require('../services/specialSlotsStore').get(p.name); }
          catch (err) {
            console.warn(`[打印机管理] ${p.name} 特种槽清单读取失败（隔离暂按空处理，请检查文件）:`, err.message);
            return [];
          }
        })(),
        stateStale: client ? client.isStateStale() : true,
        // v163 B 线 serviceHalfDead 接线：闪铸 Web 服务半死指纹（err/rawFetch 含
        // terminated 时置位，flashforge.js 只写不读的历史悬空标志）——观察台机队卡
        // 消费（红色「疑似半死·建议断电重启」徽标）；拓竹链路无此字段恒 false
        halfDead: Boolean(client && client.serviceHalfDead),
        // 最后一条 state 报文的毫秒时间戳（0=从未收到）——观察台离线标注展示
        // 「最后 HH:MM」快照时间用（2026-10-17 X1C 掉网案）
        lastStateAt: client ? client.lastStateAt || 0 : 0,
        // 摄像头能力（观察台画面区消费）：拓竹 P1/A1 系=TCP6000 H.264（经 WS 中继）；
        // X1/H2D 系=RTSP 暂不代理；闪铸=HTTP MJPEG 代理。机型不带摄像头则 false
        camera: cameraKind(p),
        cameraUrl: client && typeof client.getCameraUrl === 'function' ? client.getCameraUrl() : null,
        // v226 相机通道健康度（cameraSnapshots 拍照成败累计→dead：连续失败≥阈值）——观察台
        // 机队卡「📷 相机无响应 · 需现场断电重启」徽标消费；null=尚无拍照记录（健康）
        cameraHealth: (() => {
          try { return require('../services/cameraHealth').get(p.name); }
          catch { return null; }
        })(),
        // 打完等回执闸标记（2026-10-29 机队悬浮坞消费）：惰性 require 防循环依赖
        receiptHold: (() => {
          try {
            const hold = require('../services/dispatcher').receiptHold;
            return hold && hold.has(p.id) ? { recordId: hold.get(p.id) } : null;
          } catch (err) { // 第三轮 D 线 P2：与上方 displayStatus 的 v163 修法对称——断链不可静默
            console.warn('[打印机管理] receiptHold 读取失败（悬浮坞等取件标记将缺失）:', err.message);
            return null;
          }
        })(),
        // v240 直出模式数据源（曼波 01-01「管理系统 ui 继续设计和迭代」）：v237 的 env
        // HOLD_AUTO_RELEASE_MS_<机名归一> 只在 acceptance sweep 里读，观察台/队列页此前看不出
        // 这台机是「直出（闸超时自动放行、无板面确认）」还是「视觉确认」。键算法必须与 sweep 同口径
        // （机名大写剔非字母数字）；正数=直出，否则 null。
        holdAutoReleaseMs: (() => {
          const key = String(p.name || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
          const ms = Number(process.env['HOLD_AUTO_RELEASE_MS_' + key] || 0);
          return Number.isFinite(ms) && ms > 0 ? ms : null;
        })(),
      };
    });
  }

  /** 单机客户端取用（摄像头流开关等品牌特有能力；无则 null） */
  getClient(printerId) {
    return this.clients[printerId] || null;
  }

  /**
   * 可承接自动分发的打印机：Bambu 系、空闲/已完成、且 state 报文未失联。
   * 幽灵空闲防护：bambu-link 从不 emit 'disconnect'，打印机断电后 connected 仍为
   * true、状态停在最后一次的「空闲」——超时无报文（client.isStateStale，默认 3 分钟）
   * 的机器视为不可选，避免把任务分发给失联真机
   */
  getAvailablePrinters() {
    return Object.values(this.printerStates).filter((p) => {
      if (!p.autoDispatch) return false;
      // 2026-10-16 方案B：静止的残留故障（指令免疫的 FAILED 挂态）同空闲放行派单
      if (!['空闲', '已完成'].includes(p.status) && !canDispatchResidueFailed(p)) return false;
      const client = this.clients[p.id];
      return Boolean(client) && !client.isStateStale();
    });
  }

  /**
   * 真机联调核对面（v46）：返回打印机 raw state 报文全量 + 连接/新鲜度元信息。
   * AMS 报文形状、gcodeState 序列等「待真机核对」假设出错时，用它一眼区分
   * 「报文假设错了」还是「解析逻辑错了」（admin/token 经 GET /api/printers/:id/debug 消费）
   */
  getPrinterDebug(printerId) {
    const state = this.printerStates[printerId];
    if (!state) return null;
    const client = this.clients[printerId];
    return {
      id: state.id,
      name: state.name,
      model: state.model,
      brand: state.brand || brandOf(state.model),
      camera: cameraKind(state),
      host: state.host,
      autoDispatch: state.autoDispatch,
      connected: Boolean(client && client.connected),
      lastStateAt: client ? client.lastStateAt : null,
      stateStale: client ? client.isStateStale() : true,
      halfDead: Boolean(client && client.serviceHalfDead), // v163：闪铸半死指纹透出（/debug 诊断面）
      status: state.status,
      gcodeState: state.gcodeState,
      activeTask: state.activeTask ? { recordId: state.activeTask.recordId, applicationNo: state.activeTask.applicationNo } : null,
      rawState: client ? client.getState() : null,
    };
  }

  /**
   * 料信息远程写入（2026-10-17 曼波令「编辑=覆盖打印机本地数据」，不做本地显示层遮罩）：
   *   拓竹 → ams_filament_setting（AMS/外挂槽 2026-10-17 真机闭环验证）；
   *   C5P  → msConfig_cmd（实测固件 1.9.9 回 success 但空转——回读不变时如实 reflected:false）；
   *   A5P  → 无料站概念，拒绝（AD5M 无料信息字段）。
   * 成败口径：回执失败即抛错；回执通过仍以状态回读为准（固件可能「受理但忽略」）。
   * @returns {{ reflected: boolean, noAck: boolean }} reflected=状态已体现目标值
   */
  async setAmsFilament(printerId, slot, type, colorHex) {
    const client = this.clients[printerId];
    const st = this.printerStates[printerId];
    if (!client || !st) throw new Error('打印机未注册');
    if (client.isStateStale()) throw new Error('打印机离线/失联——无法写入料信息（先恢复连接）');
    let ack = null;
    if (st.brand === 'flashforge') {
      const m = /^槽(\d+)$/.exec(String(slot || '').trim());
      if (!m) throw new Error(`该闪铸机型无料站槽位「${slot}」（AD5M 系列无料站概念）`);
      if (typeof client.setMatlSlot !== 'function') throw new Error('该机型不支持料信息写入');
      ack = await client.setMatlSlot(Number(m[1]), type, colorHex); // 调色板校验在 client 内
    } else {
      if (typeof client.setAmsFilament !== 'function') throw new Error('该机型不支持料信息写入');
      ack = await client.setAmsFilament({ slot, type, colorHex });
    }
    const reflected = await this._waitTrayReflect(printerId, slot, type, colorHex, 12000);
    return { reflected, noAck: Boolean(ack && ack.noAck) };
  }

  /** 料信息写入回读：轮询状态直到槽位 type/colorHex 与目标一致（或超时） */
  async _waitTrayReflect(printerId, slot, type, colorHex, timeoutMs) {
    const client = this.clients[printerId];
    const norm = (v) => String(v || '').toUpperCase().replace(/[\s_]+/g, '-');
    const wantType = norm(type);
    const wantColor = String(colorHex || '').replace(/^#/, '').toUpperCase().slice(0, 6);
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const tray = client && typeof client.getAmsTrays === 'function'
        ? client.getAmsTrays().find((t) => t.slot === slot)
        : null;
      if (tray
        && norm(tray.type) === wantType
        && String(tray.colorHex || '').toUpperCase().slice(0, 6) === wantColor) {
        return true;
      }
      await new Promise((r) => setTimeout(r, 700));
    }
    return false;
  }

  async uploadFileToPrinter(printerId, buffer, fileName) {
    const client = this.clients[printerId];
    if (!client || !client.connected) {
      throw new Error('打印机未连接');
    }
    // 品牌分派：拓竹推到 /sdcard/（返回远端路径，随后的 project_file 引用它）；
    // 闪铸传 /data（printNow=false 两步式——上传与开打解耦，失败重试不重传文件）
    if (this.printerStates[printerId].brand === 'flashforge') {
      await client.uploadBuffer(Buffer.from(buffer), fileName, { printNow: false });
      return `/data/${fileName}`;
    }
    const remotePath = `/sdcard/${fileName}`;
    await client.uploadBuffer(Buffer.from(buffer), remotePath);
    return remotePath;
  }

  async startProjectOnPrinter(printerId, fileName, subtaskName, useAms = true, prefTray = null, frameOpts = {}) {
    const client = this.clients[printerId];
    if (!client || !client.connected) {
      throw new Error('打印机未连接');
    }
    if (this.printerStates[printerId].brand === 'flashforge') {
      return client.startFile(fileName);
    }
    try {
      await client.startProjectFile(fileName, subtaskName, useAms, prefTray, frameOpts);
    } catch (err) {
      // 回执丢失自愈（2026-10-16 R-008 真单实况）：H2/X1 固件对 project_file 的回执可能
      // 超过 bambu-link 的 10s 等待窗口（按 sequence_id 匹配回执，超时抛
      // 「Command timeout for sequence N」）——但机器实际已在开打。按**状态验证**判定：
      // 短暂轮询进入准备/打印态即按分发成功处理；否则原样抛错（真失败走既有回滚链）。
      // 不做这层自愈的话，「回执超时→回滚重排」会在机器打完后二次开打同一文件
      if (/Command timeout/i.test(String(err.message || ''))) {
        const started = await this._confirmJobStarted(printerId, 20000);
        if (started) {
          console.warn(`[打印机管理] ${this.printerStates[printerId].name} project_file 回执超时但机器已进入打印流程——按分发成功处理（回执丢失自愈）`);
          return { ackLost: true };
        }
      }
      throw err;
    }
  }

  /** 等待机器离开空闲进入开打流程（回执丢失自愈用）：gcodeState 准备/打印系或进度>0 */
  async _confirmJobStarted(printerId, timeoutMs = 20000) {
    const client = this.clients[printerId];
    const startedAt = Date.now();
    const activeStates = ['PREPARE', 'RUNNING', 'PRINTING', 'RESUME', 'SLICING'];
    while (Date.now() - startedAt < timeoutMs) {
      await new Promise((r) => setTimeout(r, 2000));
      if (!client || !client.connected) continue;
      let st = null;
      try { st = typeof client.getPrintStatus === 'function' ? client.getPrintStatus() : null; } catch { st = null; }
      if (!st) continue;
      if (activeStates.includes(String(st.gcodeState || '').toUpperCase())) return true;
      if (Number(st.progress) > 0) return true;
    }
    return false;
  }

  /** 灯控制（观察台指令条；两品牌各走各的协议；lamp 仅拓竹区分腔灯/工作灯） */
  async lightControlOnPrinter(printerId, on, lamp) {
    const client = this.clients[printerId];
    if (!client || !client.connected) {
      throw new Error('打印机未连接');
    }
    return client.lightControl(on, lamp);
  }

  // ============ 全量远控转发（2026-10-15 观察台 v55）============
  // 通用闸门：连接在、命令支持（v167 B 线迁移②起品牌+状态口径走 capabilities
  // 支持矩阵——守卫仍是唯一执行点，只是判定源收编）；状态门控在端点层用 canJogMachine

  _bambuClient(printerId, cmd) {
    const client = this.clients[printerId];
    if (!client || !client.connected) {
      throw new Error('打印机未连接');
    }
    // 品牌谓词收编（v167 B 线迁移②）：品牌→命令的支持判定走 capabilities 支持矩阵
    // （supports 是唯一事实源）。通道身份另有一闸：本守卫只服务拓竹链路方法，
    // 闪铸机打进来按原语义拒绝——速度/风扇/温度三键矩阵里是双品牌共有（拓竹 MQTT
    // 与闪铸 /control 各有实现），通道归属不在矩阵管辖，故保留这一处通道闸。
    const st = this.printerStates[printerId];
    const brand = (st && st.brand) || 'bambu';
    if (brand !== 'bambu') {
      throw new Error('该机型品牌不支持此指令（仅拓竹链路）');
    }
    const verdict = supports(brand, cmd, st && st.gcodeState);
    if (!verdict.ok) {
      throw new Error(verdict.reason);
    }
    return client;
  }

  setSpeedOnPrinter(printerId, level) {
    return this._bambuClient(printerId, 'speed').setSpeed(level);
  }

  setFanSpeedOnPrinter(printerId, kind, speed) {
    return this._bambuClient(printerId, 'fan').setFanSpeed(kind, speed);
  }

  sendGcodeOnPrinter(printerId, line) {
    return this._bambuClient(printerId, 'gcode').sendGcode(line);
  }

  calibrationOnPrinter(printerId, option) {
    return this._bambuClient(printerId, 'calibrate').calibration(option);
  }

  // ============ 闪铸专属直控（2026-12-05 B 线机会③：速度/风扇/温度，协议层） ============
  // _bambuClient 的镜像模式：这三个命令走闪铸 8898 /control（printerCtl_cmd/
  // temperatureCtl_cmd），拓竹 MQTT 链路自有同名实现（上方 setSpeedOnPrinter 等），
  // 两套方法名分开、品牌守卫各自把门。返回值带 reflected 回读判定——端点层（主线接）
  // 不得把「sent 且 reflected:false」当成功播报。

  _flashforgeClient(printerId, cmd) {
    const client = this.clients[printerId];
    if (!client || !client.connected) {
      throw new Error('打印机未连接');
    }
    // 品牌谓词收编（v167 B 线迁移②）：品牌→命令的支持判定走 capabilities 支持矩阵
    // （supports 是唯一事实源）。通道身份另有一闸：本守卫只服务闪铸链路方法，拓竹机
    // 打进来按原语义拒绝——速度/风扇/温度三键矩阵里是双品牌共有，通道归属不在矩阵管辖。
    const st = this.printerStates[printerId];
    const brand = (st && st.brand) || 'bambu';
    if (brand !== 'flashforge') {
      throw new Error('该机型品牌不支持此指令（速度/风扇/温度直控为闪铸专属指令）');
    }
    // v163 打印态守卫（2026-12-05 A5P/C5P 空闲态真机实测）：三命令机端全 ACK
    // {code:0,Success} 但**全字段空转**（速度/风扇/温度一个都不变、喷嘴不加热），
    // 双机一致=固件族共性——非打印态在 manager 层直接人话拒绝、不发包（回读验证
    // 层只能事后发现，白白等 12s 超时回 202）。暂停态放行（暂停中调温合理）。
    // 状态口径：printerStates 归一 gcodeState（requireIdleForMachine 的镜像语义——
    // 那边放行 IDLE/FINISH/FAILED，这边反过来只放 PRINTING/PAUSE）。
    // v167 B 线迁移②：品牌+状态双闸合并为 supports('flashforge', cmd) 单次判定。
    const verdict = supports(brand, cmd, st && st.gcodeState);
    if (!verdict.ok) {
      const gs = String((st && st.gcodeState) || '').toUpperCase();
      throw new Error(`${verdict.reason}——当前「${(st && st.status) || gs || '未知'}」`);
    }
    return client;
  }

  /** 闪铸打印速度倍率（50-150，printerCtl_cmd speed；带回读验证） */
  setFlashforgeSpeedOnPrinter(printerId, mag, opts) {
    return this._flashforgeClient(printerId, 'speed').setSpeed(mag, opts);
  }

  /** 闪铸风扇转速百分比（0-100；kind=cooling/chamber/both，printerCtl_cmd；带回读验证） */
  setFlashforgeFanSpeedOnPrinter(printerId, percent, kind, opts) {
    return this._flashforgeClient(printerId, 'fan').setFanSpeed(percent, kind, opts);
  }

  /** 闪铸目标温度（{nozzle, bed} 至少一项，temperatureCtl_cmd；带回读验证） */
  setFlashforgeTempOnPrinter(printerId, nozzle, bed, opts) {
    return this._flashforgeClient(printerId, 'temp').setTemp(nozzle, bed, opts);
  }

  // 温度/AMS/文件管理（v56 设备化）：温度与 AMS 切槽仅拓竹链路有实现
  setNozzleTempOnPrinter(printerId, deg) {
    return this._bambuClient(printerId, 'temp').setNozzleTemp(deg);
  }

  /**
   * 实时坐标查询（v163 B 线机会①）：闪铸走 8899 TCP `~M114` 通道（免认证、
   * 一连接一查询），拓竹链路无对应通道——直接人话拒绝，不 TypeError。
   * @returns {Promise<{x,y,z,ok,raw?}>}
   */
  async queryPrinterPosition(printerId) {
    const client = this.clients[printerId];
    if (!client) throw new Error('打印机未注册');
    if (this.printerStates[printerId].brand !== 'flashforge') {
      throw new Error('该机型不支持坐标查询（仅闪铸 8899 通道）');
    }
    return client.queryPosition();
  }

  setBedTempOnPrinter(printerId, deg) {
    return this._bambuClient(printerId, 'temp').setBedTemp(deg);
  }

  amsChangeFilamentOnPrinter(printerId, amsId, trayId) {
    return this._bambuClient(printerId, 'ams-switch').amsChangeFilament(amsId, trayId);
  }

  /** 清除任务残留（admin）。拓竹=clean_print_error（多形态组帧见 client.cleanPrintError）；
   *  闪铸=stateCtrl_cmd setClearPlatform——打印完成/取消后的屏幕弹窗会挡后续控制，
   *  等价屏幕上点掉弹窗（2026-10-16 协议实证） */
  cleanPrintErrorOnPrinter(printerId) {
    const client = this.clients[printerId];
    if (!client || !client.connected) {
      throw new Error('打印机未连接');
    }
    if (this.printerStates[printerId].brand === 'flashforge') {
      return client.clearScreenDialog();
    }
    return client.cleanPrintError();
  }

  listSdcardFilesOnPrinter(printerId) {
    return this._bambuClient(printerId, 'gcode').listSdcardFiles();
  }

  deleteSdcardFileOnPrinter(printerId, name) {
    return this._bambuClient(printerId, 'gcode').deleteSdcardFile(name);
  }

  homeOnPrinter(printerId) {
    return this._bambuClient(printerId, 'home').home();
  }

  moveAxisOnPrinter(printerId, axis, distance) {
    return this._bambuClient(printerId, 'move').moveAxis(axis, distance);
  }

  unloadFilamentOnPrinter(printerId) {
    return this._bambuClient(printerId, 'unload').unloadFilament();
  }

  /** 摄像头上游流（拓竹 P1/A1 系 TCP6000；每个观看客户端独立 socket） */
  openCameraStream(printerId) {
    const client = this.clients[printerId];
    if (!client || typeof client.openCameraStream !== 'function') {
      throw new Error('该机型不支持此画面通道');
    }
    return client.openCameraStream();
  }

  // v163 B 线死链退役（2026-12-05）：startPrintOnPrinter 已删——裸 gcode 提交口
  // 2026-11-06 已封死（.gcode 提单拒收），全仓 grep 实锤唯一调用方是 routes 的
  // POST /:id/print 端点（同批退役），而该端点零前端/测试调用方——三层死链
  // （端点→本方法→拓竹 client.startPrint）整链无活消费。开打请走分发引擎或
  // /print-sdcard（admin + 空闲门控）。

  async pausePrintOnPrinter(printerId, meta = null) {
    const client = this.clients[printerId];
    if (!client || !client.connected) {
      throw new Error('打印机未连接');
    }

    await client.pausePrint();
    // v240（01-01 生产实锤：我方 API 发的 pause 被 jobEvent 播成「机端自动暂停：HMS 未知」进群）：
    // 自源暂停标记——dispatcher 的 paused 分支据此区分「本系统下发的暂停」与「机端自动暂停（HMS）」。
    this.selfPauseAt = this.selfPauseAt || new Map();
    this.selfPauseAt.set(Number(printerId), { at: Date.now(), by: (meta && meta.by) || 'API', via: (meta && meta.via) || 'api' });
  }

  /** v240：取走最近 windowMs 内的自源暂停标记（paused 事件消费一次即清；超窗/无标记=null） */
  consumeSelfPause(printerId, windowMs = 60 * 1000) {
    const m = this.selfPauseAt && this.selfPauseAt.get(Number(printerId));
    if (!m) return null;
    this.selfPauseAt.delete(Number(printerId));
    return Date.now() - m.at <= windowMs ? m : null;
  }

  async resumePrintOnPrinter(printerId) {
    const client = this.clients[printerId];
    if (!client || !client.connected) {
      throw new Error('打印机未连接');
    }

    await client.resumePrint();
  }

  async stopPrintOnPrinter(printerId) {
    const client = this.clients[printerId];
    if (!client || !client.connected) {
      throw new Error('打印机未连接');
    }

    return client.stopPrint(); // 闪铸两步式结果（cancelSent/pauseConfirmed）透传给端点
  }

  async syncPrinterStatusToBitable() {
    if (!config.bitable.printerTableId) {
      return; // 未配置打印机表时静默跳过（每 60s 一次，不刷 warn）
    }

    try {
      const existingRecords = await bitableApi.getAllRecords(config.bitable.printerTableId);

      for (const printer of Object.values(this.printerStates)) {
        const existingRecord = existingRecords.find(
          (r) => r.fields.printerName === printer.name
        );

        const fields = {
          printerName: printer.name,
          printerModel: printer.model,
          ipAddress: printer.host,
          status: printer.status,
          currentJob: printer.currentJob || '',
          progress: printer.progress,
          temperature: [
            printer.nozzleTemp ? `喷嘴: ${printer.nozzleTemp}°C` : '',
            printer.bedTemp ? `热床: ${printer.bedTemp}°C` : '',
            printer.chamberTemp ? `腔室: ${printer.chamberTemp}°C` : '',
          ].filter(Boolean).join(' | ') || '',
          lastUpdate: new Date().toISOString(),
        };

        // 状态签名：关键状态字段拼接比较（不含 lastUpdate——它恒变，进了签名
        // 等于永远不等）；签名未变且行已存在时跳过写表，签名随实际写表刷新
        const signature = [
          printer.status,
          printer.currentJob || '',
          printer.progress,
          fields.temperature,
        ].join('|');

        if (existingRecord) {
          if (this.statusSignatures.get(printer.id) === signature) {
            continue; // 状态无变化，不重写（保持表内 lastUpdate = 真实变化时刻）
          }
          await bitableApi.updateRecord(
            config.bitable.printerTableId,
            existingRecord.record_id,
            fields
          );
        } else {
          await bitableApi.createRecord(config.bitable.printerTableId, fields);
        }
        this.statusSignatures.set(printer.id, signature);
      }
    } catch (err) {
      console.error('[打印机管理] 同步打印机状态失败:', err.message);
    }
  }

  async cleanupFileSessions() {
    for (const client of Object.values(this.clients)) {
      // 闪铸 client 无文件长会话（每轮 HTTP 独立），方法缺席即跳过
      if (typeof client.disconnectFileSession === 'function') {
        await client.disconnectFileSession();
      }
    }
  }
}

const printerManager = new PrinterManager();

// 2026-10-05 路线 A：60s 打印机状态 upsert 多维表格的定时器已停用（白耗写配额，
// 且表格不再是数据面）；状态查询走 GET /api/printers（内存态）
// setInterval(() => {
//   printerManager.syncPrinterStatusToBitable();
// }, 60000);

module.exports = printerManager;
module.exports.resolveJobEvent = resolveJobEvent;
module.exports.brandOf = brandOf;
module.exports.cameraKind = cameraKind;
module.exports.canJogMachine = canJogMachine;
module.exports.canDispatchResidueFailed = canDispatchResidueFailed;
/** v240：对外 DTO 剥凭证——getAvailablePrinters()/getPrinterState() 是内部口径（原始对象含凭证），
 *  路由把它们直接 res.json 出去时必须过这一遍（/available、GET /:id）；getApiStates 已内建剥除。 */
function toPublicDto(p) {
  if (!p || typeof p !== 'object') return p;
  const { accessCode: _secretAccessCode, serial: _secretSerial, ...rest } = p;
  return rest;
}
module.exports.toPublicDto = toPublicDto;
