const { BambuLink } = require('bambu-link');
// v163 B 线退役：ssh2 已随 sftpPut 一并删除（SSH 22 真机全关、零活调用方，仅测试桩
// 以实例覆写形式引用——覆写残留属性无害）；package.json 的 ssh2 依赖待运维择机移除
const ftp = require('ftp');
const { Client: FTPSClient } = require('basic-ftp');
const tls = require('tls');
const { capabilitiesFor } = require('./capabilities');
const { Readable } = require('stream');
const RtpsSession = require('./rtsps');

// 拓竹 AMS/外挂料信息写入预设表（2026-10-17 曼波令「编辑料信息=远程写打印机」）：
// ams_filament_setting 的 tray_info_idx 必须是有效预设 id（固件按预设取名称/温度），
// 通用 99 系为社区实绩（GFL99/GFG99/GFB99/GFU99/GFC99/GFS99/GFL98/GFB98），
// PETG-CF 用 GFG50（X1C 外挂槽实机观察值）。未知料型直接拒绝，避免固件侧错档。
const BAMBU_FILAMENT_PRESETS = {
  PLA: { idx: 'GFL99', min: 190, max: 230 },
  'PLA-CF': { idx: 'GFL98', min: 190, max: 230 },
  PETG: { idx: 'GFG99', min: 220, max: 260 },
  'PETG-CF': { idx: 'GFG50', min: 240, max: 270 },
  ABS: { idx: 'GFB99', min: 240, max: 270 },
  ASA: { idx: 'GFB98', min: 240, max: 270 },
  TPU: { idx: 'GFU99', min: 200, max: 250 },
  PC: { idx: 'GFC99', min: 250, max: 270 },
  PVA: { idx: 'GFS99', min: 190, max: 230 },
};

function normalizeFilamentType(type) {
  return String(type || '').toUpperCase().replace(/[\s_]+/g, '-').replace(/-+/g, '-');
}
function resolveFilamentPreset(type) {
  const key = normalizeFilamentType(type);
  return BAMBU_FILAMENT_PRESETS[key] ? { key, ...BAMBU_FILAMENT_PRESETS[key] } : null;
}

// gcodeState（打印机上报的 gcode_state）→ 统一中文状态
// RUNNING 是 H2 新固件的「打印执行中」态（2026-10-16 真机实测：H2D 打print时上报 RUNNING
// 而非 PRINTING；此前未收录被兜底成「空闲」——会把正在打印的机器误标为空闲/可派单）
const GCODE_STATE_MAP = {
  PRINTING: '打印中',
  RUNNING: '打印中',
  RESUME: '打印中',
  PAUSE: '暂停',
  FINISH: '已完成',
  FAILED: '故障',
  PREPARE: '准备中',
  SLICING: '切片中',
  IDLE: '空闲',
};

// 喷嘴温度解码（2026-10-16 热修·打印中打包值实锤）：H2 新固件**打印中**把
// device.extruder.info[].temp 改为 (target<<16)|current 打包值（实测：raw 14418139→14418140，
// 低 16 位=实时当前 219→220 随温度递增、高 16 位=打印目标 220 恒定；空闲态该字段为普通数值）。
// 大于 1000 的读数按打包解码，普通值原样返回——兼容两种固件形态
function decodeNozzleTemp(raw) {
  if (raw === null || raw === undefined || raw === '') return { current: null, target: null };
  const n = Number(raw);
  if (!Number.isFinite(n)) return { current: null, target: null };
  if (n > 1000) return { current: n & 0xFFFF, target: n >>> 16 };
  return { current: n, target: null };
}

// 外挂虚拟位槽位名（v223，曼波 12-27「你看清楚哪边外挂，右边就不应该有外挂命中，那里是 AMS」）：
// 方位命名跟**机载事实**走——哪路挤出机接着这个外挂位，就用那路挤出机的方位（id0=右、id1=左，
// 与 nozzles[].side 同口径）。旧名「外挂料盘·左/·右」拿登记 id（254/255）臆造方位，把 X1C 唯一
// 外挂位叫成「右」、把 H2D 的残留登记位 255 叫成「右外挂」——正是曼波质问的「哪来的右外挂」。
// 机载报不出归属时退机端登记 id 原值（事实，不臆造）；单外挂位机不标方位。
// 老单据 prefTray 里存着的旧名由 reservation.js resolveTray 侧别名兜底解析。
function extSlotName(vid, opt = {}) {
  if (opt.side) return `外挂料盘（${opt.side}）`;
  return opt.multi ? `外挂料盘 ${vid}` : '外挂料盘';
}

/** 挤出机当前料源解码（v223，曼波 12-27「h2d ams 和喷嘴对应有问题，一切以目前机载事实为准」）。
 *  机载 device.extruder.info[].snow / spre / star = 当前 / 上一次 / 目标料源，16 位值：
 *  高字节 = AMS 单元号或外挂虚拟位号（254/255，与开打帧 ams_id 同值），低字节 = 单元内槽位。
 *  2026-12-27 实测帧：X1C 空闲无装载 snow=0xFFFF（255=不存在）；H2D 挤出机 id0 吃 AMS 槽 0
 *  打印时 snow=0x0000；挤出机 id1 挂着外挂 PETG-CF 时 snow=0xFE00（star/spre=0xFEFF=外挂组
 *  无具体槽）。另收旧形态纯值 254（2026-10-16 实测注记）；纯值 255 在 X1C 上是「无」不是位 255。
 *  @param {number|string|null} snow device.extruder.info[].snow 原值
 *  @param {{multi?: boolean, side?: string}} [opt] multi=多外挂位机、side=接着的挤出机方位
 *         （id0=右、id1=左，与 nozzles[].side 同口径）——label 的人话名用
 *  @returns {{kind:'ams'|'ext'|'none', amsId:number|null, trayId:number|null, label:string}|null}
 *           null=报文缺字段（未知不臆断） */
function decodeExtruderSource(snow, opt = {}) {
  if (snow === null || snow === undefined || snow === '' || !Number.isFinite(Number(snow))) return null;
  const n = Number(snow) & 0xFFFF;
  const hi = (n >>> 8) & 0xFF;
  const lo = n & 0xFF;
  if (n === 254) return { kind: 'ext', amsId: 254, trayId: 0, label: extSlotName(254, { multi: Boolean(opt.multi) }) };
  if (hi >= 254) {
    // 虚拟位：低字节 0 = 挂在该外挂位上；255 = 该组无具体槽（不算挂着料）
    if (lo === 0) return { kind: 'ext', amsId: hi, trayId: 0, label: extSlotName(hi, { multi: Boolean(opt.multi) }) };
    return { kind: 'none', amsId: null, trayId: null, label: '无料' };
  }
  if (lo === 255) return { kind: 'none', amsId: null, trayId: null, label: '无料' };
  const label = hi === 0 ? `AMS ${lo}` : `AMS ${hi}-${lo}`;
  return { kind: 'ams', amsId: hi, trayId: lo, label };
}

// 全机校准前置判据（v225，曼波 12-27「这些交互按钮又坏了」）：AMS 内是否有料——
// 非外挂槽位（external=false）且料型非空才算有料（外挂料架不参与固件供料标定）。
// 输入为 manager 的归一化打印机状态（printerStates[id]，其 ams = client.getAmsTrays()）。
// ⚠ v196 预检读 st.raw.ams.trays，但 printerStates 上从无 raw 字段（raw 只在
// client.getState()）→ trays 恒 {} → amsEmpty 恒 true → 全量校准被 409 死锁，
// H2D/X1C AMS 满料照样被告「AMS 槽位为空」。改读归一化 st.ams（v223 已剔除幽灵外挂位）。
function amsHasFilament(state) {
  const trays = state && Array.isArray(state.ams) ? state.ams : [];
  return trays.some((t) => t && !t.external && t.type);
}

// 板型：切片产物 curr_bed_type（显示名）→ 开打帧 bed_type token（2026-10-16 曼波真单批）。
// 必须与切片一致：错配触发 H2 板检测警告/暂停（[0500-8051]，textured_plate 硬编码教训）；
// token 从 OrcaSlicer.dll 实锤：cool_plate / hot_plate / textured_plate / supertack_plate；
// 「Smooth PEI Plate」为高温板新名，同 hot_plate
const BED_TYPE_TOKENS = {
  'Textured PEI Plate': 'textured_plate',
  'High Temp Plate': 'hot_plate',
  'Smooth PEI Plate': 'hot_plate',
  'Cool Plate': 'cool_plate',
  'Cool Plate SuperTack': 'supertack_plate',
  'Supertack Plate': 'supertack_plate',
  'Engineering Plate': 'engineering_plate',
};

// 文件传输超时：挂起的上传会把分发引擎的串行匹配段永久卡死
// （v163：SFTP_TIMEOUT_MS 已随 sftpPut 退役删除——SSH 22 真机全关）
const FTP_TIMEOUT_MS = 60 * 1000;
// 外圈总超时 vs 控制通道空闲超时（2026-10-19 自动切片上传实锤）：basic-ftp 的
// Client(timeout) 是**控制通道**超时，传输期间固件可能几十秒不吭声——原 15s 会把
// 2.37MB 的自动切片 3mf（实测上传 29.6s）误判为 Timeout (control socket)。
// 控制通道放宽到 120s，外圈总超时 300s 兜住超大件/多份盘。
const FTPS_TIMEOUT_MS = Number(process.env.FTPS_UPLOAD_TIMEOUT_MS || 300 * 1000);
const FTPS_CONTROL_TIMEOUT_MS = Number(process.env.FTPS_CONTROL_TIMEOUT_MS || 120 * 1000);

// 失联判定窗口（PRINTER_STATE_STALE_MS 可配，默认 3 分钟）：超过该时长未收到任何
// state 报文即视为失联。幽灵空闲防护——bambu-link 从不 emit 'disconnect'，
// connected 置 true 后永不回落，打印机断电/断网后仍按最后一条 state 显示「空闲」，
// 分发引擎会继续选中它空跑分发；必须以报文新鲜度兜底，不依赖库的断开事件
const STATE_STALE_MS = Number(process.env.PRINTER_STATE_STALE_MS || 3 * 60 * 1000);

class PrinterClient {
  constructor(printerConfig) {
    this.config = printerConfig;
    this.client = null;
    this.state = null;
    this.connected = false;
    this.connecting = false;
    // 最近一次收到 state 报文的时间戳（失联判定依据，见 isStateStale）
    this.lastStateAt = 0;
    this.listeners = [];
    this.ftpClient = null;
    this.ftpsClient = null;
    // 最近一次含 device 域的全量片段缓存（2026-10-16 双喷头）：device.extruder/nozzle
    // 只在低频全量报文中出现，state.raw 仅存最后一条增量——必须累存，否则增量一到就丢
    this.lastDevice = null;
    // AMS 原始域缓存（2026-10-16 数据面全量排查）：ams[].{humidity,temp,dry_time,dry_setting}
    // 等单元级字段不在归一化产物里，同样累存原始结构
    this.lastAms = null;
    // v204 双态隔离：最近一条**原始报文**的外挂域快照（不累积——累积即病灶）。
    // null = 最近全量报文没报外挂域 = 外挂盘不在机（拔了/没插）。
    this.lastExternalReport = null;
    // project_file 命令的序号从高段位起，避免与 bambu-link 内部序号撞车
    this.projectSeq = 10000 + Math.floor(Math.random() * 1000);
  }

  /** device/ams 域累存（增量报文携带片段时刷新缓存） */
  _cacheDevice(msg) {
    try {
      const dev = msg && msg.print && msg.print.device;
      if (dev && typeof dev === 'object') {
        this.lastDevice = { ...(this.lastDevice || {}), ...dev };
      }
      const ams = msg && msg.print && msg.print.ams;
      if (ams && typeof ams === 'object') {
        this.lastAms = ams; // ams 整体替换（数组结构，逐键合并会错位）
      }
      // v204 双态隔离（曼波 12-23 物理判据）：**外挂盘的「在不在机器上」必须由原始报文判**，
      // 不能用 state.raw（bambu-link 的 mergeDefined 是浅合并累积——拔盘前的旧
      // vir_slot/vt_tray 会永远留在累积态里 → 拔盘后系统仍以为外挂盘在机且登记着
      // PETG-CF → 单喷嘴互斥把候选池收窄到只剩外挂 → CF 单确定性映射到送不出料的
      // 外挂盘 → 开打 275 秒 PAUSE progress=0 → 熔断当「文件级失败」取消，单白跑
      // （X1C R20261222-009 实案）。
      //
      // 判据：**最近一条原始报文里带没带外挂域**——机端在盘插进机器时才报
      // print.vir_slot（H2 新世代）/ print.vt_tray（老世代）；拔盘后机端不再报该域。
      // 这里只记「最近一条报文的外挂域快照」，**不累积**（累积正是病灶本身）。
      // 报文形态两种都收：state（全量）与 stateUpdate（增量补丁）——增量里带就是带。
      //
      // ⚠ v205 修正（C 域审查 P1-1 实锤）：「不在场」的判据**必须覆盖机端的空值形态**
      //   ——机端拔盘后可能报 `vir_slot: []`（空数组）、`{}`（空对象）、或直接省略该键。
      //   `Boolean([])` 是 **truthy** → 空数组会被判成「外挂在场」→ 12-23 病灶根本没堵住。
      //   正解：**按「域内有没有实体条目」判**，不看域本身是否 truthy：
      //     数组 → 至少一条 id≥254（vir_slot 口径）的条目；vt_tray → 有 type/id 的对象。
      //
      // ⚠ v222 勘正（2026-12-27 X1C 实测）：本判据对**老世代单外挂机（X1/P1）不成立**——
      //   X1C 固件在 12-22 拔盘之后仍每帧照报 vir_slot/vt_tray 登记条目（id=255），即
      //   externalPresent 恒 true，区分不了「登记着」与「接着」。它对 H2 新世代（真会撤域）
      //   保留；单喷嘴机的料路占用判据改读机器自己的装载态 tray_now（见 getAmsTrays extLoaded）。
      const p = msg && msg.print;
      if (p && typeof p === 'object') {
        // 域「实体条目」提取（空数组/空对象/无 type 的占位都不算实体）
        const virEntries = Array.isArray(p.vir_slot)
          ? p.vir_slot.filter((v) => v && Number(v.id) >= 254 && (v.tray_type || (Array.isArray(v.cols) && v.cols[0])))
          : [];
        const vtEntry = p.vt_tray && typeof p.vt_tray === 'object' && (p.vt_tray.type || p.vt_tray.id != null)
          ? p.vt_tray : null;
        // 域「出现过」= 键在报文里（哪怕值为空）——用于区分「机端报了空域（拔盘）」与
        // 「增量报文没带该域（没变化）」。键在但无实体 = 明确不在场。
        const virKeyPresent = Object.prototype.hasOwnProperty.call(p, 'vir_slot');
        const vtKeyPresent = Object.prototype.hasOwnProperty.call(p, 'vt_tray');
        if (virKeyPresent || vtKeyPresent) {
          this.lastExternalReport = {
            present: virEntries.length > 0 || Boolean(vtEntry),
            at: Date.now(),
          };
        } else if (this.lastExternalReport) {
          // 本条报文**没有**外挂域键：机端当前不报外挂 → 盘不在机（拔了/没插）。
          // 但增量报文常常只带变化片段（vir_slot 没变就不带）——不能凭「没带」就判不在场。
          // 因此只在**全量报文**里判「不在场」（带 ams/device 等整体域），
          // 增量报文不参与判定（保守：增量不改变上一结论）。
          const isFull = Boolean(p.ams || p.device);
          if (isFull) this.lastExternalReport = { present: false, at: Date.now() };
        }
      }
    } catch { /* 忽略 */ }
  }

  /**
   * AMS 单元级数据（2026-10-16 数据面全量排查）：湿度双值/AMS 内温/烘干状态与设置。
   * 返回 [{id, humidity, humidityRaw, temp, dryTime, drySetting}]——单 AMS 或空数组
   */
  getAmsUnits() {
    const amsRoot = this.lastAms || (this.getState()?.raw?.print?.ams);
    const units = amsRoot && Array.isArray(amsRoot.ams) ? amsRoot.ams : [];
    return units.map((u) => ({
      id: Number(u.id) || 0,
      humidity: u.humidity != null ? Number(u.humidity) || null : null,       // 档位 1-5
      humidityRaw: u.humidity_raw != null ? Number(u.humidity_raw) || null : null, // 原始 %
      temp: u.temp != null ? Number(u.temp) : null,                           // AMS 内温 °C
      dryTime: u.dry_time != null ? Number(u.dry_time) || 0 : 0,              // 烘干剩余（分钟）
      drySetting: u.dry_setting || null,                                      // {dry_duration, dry_filament, dry_temperature}
    }));
  }

  /**
   * 命令 topic 按机型修正（2026-10-15 H2D 真机实锤，全链最后一公里）：
   * H2 系新固件只处理 device/{SN}/request 上的命令——发到 report 的命令被静默忽略
   * （只回显不执行，把「echo 回包」伪装成成功；灯控/温度/开打全中招）。
   * P1/A1 老固件 report 单 topic 收发（既有验证保持）。X1 未实测按新一代处理。
   * 注意时序：必须在 MQTT 订阅建立（BambuLink connect 完成）之后再 patch——
   * dataUpdateTopic 同时管订阅与发布，早改会订错 topic。
   */
  _patchCommandTopic() {
    // 能力矩阵唯一口径（2026-10-18 P0）：新世代（H2/X1）命令走 device/{SN}/request，
    // 老世代（P1/A1）维持 report 单 topic，闪铸走 HTTP（不经本函数）
    if (capabilitiesFor(this.config.model).commandTopic !== 'request') return;
    try {
      const mqttClient = this.client.getMqttClient();
      mqttClient.dataUpdateTopic = `device/${this.config.serial}/request`;
      console.log(`[打印机] ${this.config.name}（${this.config.model}）命令通道切 request topic（新固件口径）`);
    } catch (err) {
      console.warn(`[打印机] ${this.config.name} 命令 topic 修正失败:`, err.message);
    }
  }

  /**
   * 统一命令发送 + 回包 result 校验（2026-10-15 H2 真机实锤）：
   * 打印机对失败命令回 {"result":"fail"/"FAIL","reason":"..."}（system 域小写、print 域大写），
   * 而 bambu-link sendCommand 只按 sequence 匹配就 resolve——不校验 result 就会重演
   * 「echo 伪装成功」（UI 显示已下发、打印机实际未执行）。
   * opts.stringSeq：system 域（ledctrl）新世代要求字符串 sequence_id；print 域用数字。
   */
  async _sendChecked(payload, sequenceId, opts = {}) {
    const seqForSend = opts.stringSeq ? String(sequenceId) : sequenceId;
    const resp = await this.client.getMqttClient().sendCommand(JSON.stringify(payload), seqForSend, true);
    const r = (resp && (resp.print || resp.system)) || {};
    if (String(r.result || '').toUpperCase() === 'FAIL') {
      const reason = String(r.reason || '未知原因');
      // v160d（H2D 12-03 实案：RUNNING 17% 切速度被拒 ERROR STATE）：固件异常残留态
      // （与 FAILED/失联翻转同族）拒绝一切控制命令。ERROR STATE = 需要【屏幕确认清错】
      // 或重启——不是本命令的问题，重试也没用。报错文案直说人话+可执行动作。
      if (reason === 'ERROR STATE') {
        throw new Error(`打印机内部错误状态（ERROR STATE）拒绝控制命令（${r.command || '?'}）——固件异常残留（打印可能还在继续），需要到打印机屏幕确认/清除错误后重试；如持续拒绝请重启打印机`);
      }
      // v196（12-21 P1S 全机校准实案）：固件把**整段回包**塞进 reason 字段时，
      // 形如 reason="error string"、command 也="error string"（固件未给真实原因）——
      // 原实现把 command 当命令名拼进文案，输出「打印机拒绝命令（error string）: error string」
      // 这种双重乱码，用户看不出是哪台机、哪个命令、该做什么。
      // 修：①命令名取**我们自己要发的**命令（payload.print.command），不取回包里的；
      //   ②固件没给可读原因时给出「固件未给原因」+ 可执行动作清单，而不是把乱码原样抛出。
      const cmdName = String((payload && payload.print && payload.print.command) || r.command || '?');
      const reasonIsGarbage = /^(error string|error|unknown|null|undefined)$/i.test(reason.trim())
        || reason.trim() === String(r.command || '').trim();
      if (reasonIsGarbage) {
        throw new Error(
          `打印机拒绝了「${cmdName}」指令，但固件未给出可读原因（回包 reason=${JSON.stringify(reason)}）——` +
          '常见原因：①该指令的前置条件不满足（如全机校准需要 AMS 内有料、外挂料架不参与供料标定）' +
          '②打印机内部状态异常（屏幕上可能有未确认的弹窗/错误）——建议：先在打印机屏幕上确认无弹窗与错误，' +
          '再确认 AMS 内有料（外挂料架不满足全机校准的供料条件），然后重试；' +
          '若只是想做自动调平，可用「校准 level」（不依赖 AMS 供料路径）'
        );
      }
      throw new Error(`打印机拒绝命令（${cmdName}）: ${reason}`);
    }
    return resp;
  }

  async connect() {
    if (this.connecting) return;
    if (this.connected) return;

    this.connecting = true;

    try {
      // connectTimeout 显式 10s（2026-11-05 P2 审查）：不传时吃 mqtt.js 默认 30s——
      // 与全仓出站超时口径（10s）对齐，失联机的连接失败反馈提早 20s 到位。
      // 重连策略不动（bambu-link 内置 reconnectPeriod 5s 照旧）
      this.client = new BambuLink(
        this.config.accessCode,
        this.config.host,
        0,
        8883,
        this.config.serial,
        { connectTimeout: 10000 }
      );

      this.client.on('connect', () => {
        this.connected = true;
        this.connecting = false;
        console.log(`[打印机] ${this.config.name} 已连接`);
        this._patchCommandTopic();
        this.notifyListeners('connect');
      });

      this.client.on('disconnect', () => {
        this.connected = false;
        console.log(`[打印机] ${this.config.name} 已断开连接`);
        this.notifyListeners('disconnect');
      });

      this.client.on('state', (state) => {
        this.lastStateAt = Date.now();
        this.state = state;
        this._cacheDevice(state);
        this.notifyListeners('state', state);
      });

      this.client.on('stateUpdate', (patch, previousState) => {
        // 增量报文同样证明连接存活，一并刷新新鲜度
        this.lastStateAt = Date.now();
        this._cacheDevice(patch);
        this.notifyListeners('stateUpdate', patch, previousState);
      });

      this.client.on('error', (err) => {
        // 认证类错误的诊断提示（2026-10-15 实案：Access Code 轮换致 MQTT/RTSPS 同拒）
        const authHint = /not author|unauthor|401/i.test(err.message || '')
          ? '——凭据被拒：Access Code 可能已轮换/失效，请到打印机屏幕「设置→网络」抄新码并更新 .env 后重启'
          : '';
        console.error(`[打印机] ${this.config.name} 错误:${err.message}${authHint}`);
        this.notifyListeners('error', err);
      });

      await this.client.connect();
    } catch (err) {
      this.connecting = false;
      console.error(`[打印机] ${this.config.name} 连接失败:`, err.message);
      throw err;
    }
  }

  async disconnect() {
    if (this.client) {
      try {
        await this.client.disconnect();
      } catch (err) {
        console.error(`[打印机] ${this.config.name} 断开连接失败:`, err.message);
      }
    }
    this.connected = false;
    this.client = null;
    await this.disconnectFileSession();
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
          console.error(`[打印机] 监听器错误:`, err.message);
        }
      }
    });
  }

  getState() {
    if (!this.client) return null;
    return this.client.getFullState();
  }

  getPrinterInfo() {
    return this.config;
  }

  /**
   * 是否失联：超过 STATE_STALE_MS 未收到任何 state 报文（含从未收到过）。
   * bambu-link 无可靠的 disconnect 事件，选机与状态展示以此兜底判定
   */
  isStateStale() {
    return this.lastStateAt <= 0 || Date.now() - this.lastStateAt > STATE_STALE_MS;
  }

  /**
   * 触发机器全量重推（v82 AMS 手动同步）：复用 bambu-link 的 pushall 指令——
   * 机器会重发完整 report（含 AMS 料盘/温度/任务），换料后不用等下一轮自然轮询。
   * 推送经 report topic 回来走既有状态处理链，本方法只负责「让机器重新说话」。
   */
  refreshPushAll() {
    const mqtt = this.client && this.client.getMqttClient && this.client.getMqttClient();
    if (!mqtt) throw new Error('MQTT 未连接——无法触发 AMS 同步');
    // sequence 计数器在 bambu-link 实例上（pushall 与其 initialMessage 同序列空间）
    const seq = ++this.client.sequenceIdCounter;
    return mqtt.sendCommand(JSON.stringify({
      pushing: { sequence_id: seq, command: 'pushall', version: 1, push_target: 1 },
    }), seq, false);
  }

  /**
   * 归一化打印状态：以 gcode_state 为准（job.stage 是数值型 mc_print_stage，判不准）
   */
  getPrintStatus() {
    const state = this.getState();
    if (!state) return null;

    const job = state.job || {};
    const temps = state.temps || {};
    const gcodeState = String(state.gcodeState || 'IDLE').toUpperCase();
    // spd_lvl 不在 bambu-link 的归一化字段里，从原始报文取（"1"~"4"）
    const spdRaw = state.raw && state.raw.print ? state.raw.print.spd_lvl : null;
    const speedLevel = spdRaw != null ? Number(spdRaw) || null : null;

    return {
      gcodeState,
      status: GCODE_STATE_MAP[gcodeState] || '空闲',
      progress: job.percent || 0,
      // mc_remaining_time 单位是分钟（bambu-link 误命名为 remainingSeconds，勿再除以 60）
      remainingMinutes: job.remainingSeconds || 0,
      currentFile: job.file || '',
      nozzleTemp: temps.nozzle || null,
      bedTemp: temps.bed || null,
      chamberTemp: temps.chamber || null,
      // 目标温度/风扇/速度档/灯：全量报文才带，增量报文里是 undefined → 保持 null
      nozzleTargetTemp: temps.nozzleTarget ?? null,
      bedTargetTemp: temps.bedTarget ?? null,
      fans: state.fans ? { part: state.fans.part ?? null, aux: state.fans.aux ?? null, chamber: state.fans.chamber ?? null } : null,
      speedLevel,
      lights: state.lights ? { chamber: state.lights.chamber || null, work: state.lights.work || null } : null,
      // 机器助手报错事件（2026-10-15 曼波令上界面）：HMS 硬件通知 + 打印错误/失败码
      // （原始码展示；HMS 码文本映射见前端 HMS_KNOWN 表，未知码引导看屏）。
      // 审查修复（v62）：hms 是累积列表（停机不清空、新条目追加在尾部）——slice(0,6)
      // 取的是最旧 6 条，历史超 6 条的机器上新故障证据全被截掉，freshHmsCount 恒 0
      // 把真故障误判成人为终止；改取尾部（最新）6 条
      hms: Array.isArray(state.raw?.print?.hms) ? state.raw.print.hms.slice(-6) : [],
      // 门传感器（v170p 观察项联动：X1C 门关玻璃反光/H2D 门开背景透入两例视觉误判实案）：
      // 无门态 JSON 字段——X1/X1C/X1E 编码在 home_flag bit23（0x00800000，官方员工论坛实锤
      // +homebridge 真机验证）；新固件/H2D 可能移到 stat bit23（0x8051 前缀形态值 46A58000
      // open / 46258000 closed，论坛 7 楼）。P1/A1 无门传感器恒 0。两通道都探，命中即真。
      // null=无传感器/字段缺失（不参与门态判定，不误杀）
      doorOpen: (() => {
        const p = state.raw && state.raw.print ? state.raw.print : {};
        const homeFlag = Number(p.home_flag) || 0;
        if (homeFlag) return Boolean(homeFlag & 0x00800000);
        const stat = Number(p.stat) || 0;
        if (stat) return Boolean(stat & 0x00800000);
        return null;
      })(),
      // 多喷头（2026-10-16 曼波令；H2D 双喷头真机形态：device.extruder.info 各喷头温度、
      // device.nozzle.info 规格、device.nozzle.tar_id 活动喷头）——单喷头机型为 null
      nozzles: (() => {
        const dev = this.lastDevice || (state.raw?.print?.device) || {}; // 累存优先（增量不含 device）
        const exs = dev.extruder?.info || [];
        if (!Array.isArray(exs) || exs.length === 0) return null;
        const specs = dev.nozzle?.info || [];
        // 活动喷头判定（2026-10-16 修正）：顶层 print.nozzle_temper/target 始终跟随**实际打印喷头**
        // （实测打印中 tar_id 指向冷喷头=不可靠、顶层 220° 与热喷头一致）——按各喷头实温与顶层
        // 值最近者判活动，无法比对时退回 tar_id
        const activeId = (() => {
          const top = Number(temps.nozzle);
          if (Number.isFinite(top)) {
            let best = null;
            let bestD = Infinity;
            for (const e of exs) {
              const c = decodeNozzleTemp(e.temp).current;
              if (c === null) continue;
              const d = Math.abs(c - top);
              if (d < bestD) { bestD = d; best = Number(e.id); }
            }
            if (best !== null) return best;
          }
          return Number(dev.nozzle?.tar_id ?? NaN);
        })();
        return exs.map((e) => {
          const spec = specs.find((n) => Number(n.id) === Number(e.id)) || {};
          const isActive = Number(e.id) === activeId;
          const dec = decodeNozzleTemp(e.temp);
          return {
            id: Number(e.id),
            temp: dec.current,
            // 目标温度：活动喷头取顶层独立上报（权威单值）；副喷头用打包值内的目标（打印中才有）
            target: isActive ? (temps.nozzleTarget ?? dec.target) : dec.target,
            diameter: Number(spec.diameter) || null,
            type: spec.type || null,
            active: isActive,
            // 左右喷嘴语义（2026-10-16 实机实证修正，旧映射作废）：**extruder 1 = 左喷嘴、
            // extruder 0 = 右喷嘴**——依据：运行中打印的热喷头=id1 且其料位指向外挂（snow=254）、
            // 用户口径「左喷嘴是外挂料盘」双重印证（旧 Orca 机档数组顺序推导有误）；单喷头机型不标。
            // v223（曼波 12-27「你看清楚哪边外挂，右边就不应该有外挂命中，那里是 AMS」）：
            // side=方位是**固定机架属性**；但「哪边是外挂/哪边是 AMS」不再写死——由机器自报的
            // 每路当前料源决定（下方 source：挤出机 id0 snow=0x0000=AMS 槽、id1 snow=0xFE00=
            // 外挂位 254），展示层标签按它渲染（extSlotName 归属命名 + UI 按 source 标料源）。
            side: exs.length >= 2 ? (Number(e.id) === 0 ? 'right' : Number(e.id) === 1 ? 'left' : null) : null,
            // v223：机器自报的本路当前料源（AMS 槽 / 外挂虚拟位 / 无料），展示层据此标料源
            source: decodeExtruderSource(e.snow, { multi: exs.length >= 2 }),
          };
        });
      })(),
      // 机端实装喷嘴口径（v97 喷嘴硬校验数据源，去重升序）：双喷头（H2D）取 device.nozzle.info
      // 规格（与上方 nozzles 同源）；单喷头（X1/P1/A1）取 print.nozzle_diameter（"0.4" 形态，
      // 兼容逗号分隔多值）。缺报文/字段 → 空数组（校验侧对未知实装不拦）
      nozzleDiameters: (() => {
        const dev = this.lastDevice || (state.raw?.print?.device) || {};
        const specs = Array.isArray(dev.nozzle?.info) ? dev.nozzle.info : [];
        const dual = specs.map((s) => Number(s.diameter)).filter((d) => Number.isFinite(d) && d > 0);
        const src = dual.length ? dual
          : String(state.raw?.print?.nozzle_diameter || '').split(',').map((s) => Number(String(s).trim()));
        return [...new Set(src.filter((d) => Number.isFinite(d) && d > 0))].sort((a, b) => a - b);
      })(),
      printError: Number(state.raw?.print?.print_error) || 0,
      failReason: Number(state.raw?.print?.fail_reason) || 0,
      // ---- 数据面全量排查批（2026-10-16 曼波令：打印机与 AMS 全部数据接入）----
      layerNum: Number(state.raw?.print?.layer_num) || 0,          // 当前层
      totalLayers: Number(state.raw?.print?.total_layer_num) || 0, // 总层数
      subtaskName: state.raw?.print?.subtask_name || '',           // 任务名（比 gcode 文件名友好）
      printType: state.raw?.print?.print_type || '',               // local | cloud | system（维护任务）
      spdMag: state.raw?.print?.spd_mag != null ? Number(state.raw.print.spd_mag) || null : null, // 速度倍率 %
      queueTotal: Number(state.raw?.print?.queue_total) || 0,      // 机内队列长度
      sdcard: state.raw?.print?.sdcard === true,                   // 存储在线
      // 失联标注：true 表示该状态来自过期报文（幽灵空闲防护，选机侧会过滤）
      stateStale: this.isStateStale(),
    };
  }

  /**
   * AMS + 外部料架的耗材清单
   * @returns {Array<{slot: string, type: string, colorHex: string, active: boolean, external: boolean}>}
   */
  getAmsTrays() {
    const state = this.getState();
    if (!state) return [];

    const trays = [];
    const ams = state.ams;
    const trayNow = ams ? ams.trayNow : null;

    if (ams && ams.trays) {
      for (const tray of Object.values(ams.trays)) {
        if (!tray) continue;
        // 254=外部料架（vt_tray，bambu-link 解析里 external: tid === 254），
        // 不在 4 位位图内，由下方 vtTray 分支单独处理
        if (Number(tray.id) === 254) continue;
        // existBits（ams_exist_bits）标记各槽是否实际插着料盒，'1111' 从左到右。
        // 槽位 0 基（0..3）：bambu-link 直接以打印机上报的 tray.id 作键（0..3），
        // 位图第 N 位即 tray.id=N，故直接 charAt(tray.id)，勿再减 1
        const installed = ams.existBits
          ? String(ams.existBits).charAt(tray.id) !== '0'
          : true;
        if (!installed) continue;
        trays.push({
          slot: `AMS ${tray.id}`,
          type: tray.type || '',
          colorHex: tray.colorHex ? String(tray.colorHex).slice(0, 6) : '',
          active: trayNow === tray.id,
          external: false,
          amsId: 0,     // AMS 单元 id（开打帧 ams_mapping2 用；单台 AMS 恒 0）
          trayId: tray.id, // 单元内槽位（0..3）
          remain: tray.remain ?? null, // 剩余料量（百分比，AMS UI 显示）
        });
      }
    }

// H2 新世代外部料位（2026-10-16 曼波令）：不在 AMS 域，走 print.vir_slot——
    // 登记条目只带 id（254/255 等），机端**不分左右**（v223 勘正：旧注「254=左/255=右」是系统
    // 臆造的方位）；老世代（X1/P1）单外部料架仍在 ams 域 vt_tray，保留兜底
    const vir = state.raw && state.raw.print ? state.raw.print.vir_slot : null;
    // v204 双态隔离（曼波 12-23 物理判据）：**外挂盘的「在不在机器上」与「登记着什么料」
    //   是两件事**——
    //   - 登记态 = 机端料位登记（外挂盘上记着什么料，可能是很久以前的）；
    //   - 实装态 = 盘**此刻在不在机器上**（外挂装填/卸载必须人工，没人做就等于没插）。
    // 判据：**最近一条原始报文里有没有外挂域**（机端在盘插进机器时才报
    //   print.vir_slot / print.vt_tray；拔盘后机端不再报该域）。
    //   ⚠ 不能用 state.raw 判——bambu-link 的 mergeDefined 是浅合并累积，拔盘前的
    //   旧 vir_slot/vt_tray 永远留在累积态里（X1C 12-22 实测：raw.print=null 但
    //   manager 快照仍挂着「外挂料盘·右 PETG-CF」）。
    //   保守口径：**从未见过外挂域的机器**（无 lastExternalReport）= 判定为在场
    //   （老机器/旧固件不报该域，不能因此误杀正常外挂打印）。
    //   ⚠ v222 勘正：X1C（老世代）拔盘后照报登记条目，本判据在其上恒 true——料路占用
    //   改读机器装载态 tray_now（下方 extLoaded），externalPresent 仅作「报文没报该域」的剔除。
    const extRep = this.lastExternalReport;
    const externalPresent = extRep
      ? Boolean(extRep.present) // v205：按「域内有实体条目」判（空数组/空对象=不在场）
      : true; // 无观测记录 → 保守视为在场（不因缺域误杀外挂打印）
    // v222 机器识别的装载态（曼波 12-27：「接外挂还是接 AMS 应该是机器自己识别，不要问人」）：
    // tray_now 是机器自己报的「此刻装在挤出机里的料来自哪个槽」——255=无装载（两路都没进
    // 喷嘴；X1C/H2D 空闲实测同值）、0..15=AMS 槽、≥253=外挂位（老世代 X1/P1 单外挂=254）。
    // 外挂登记条目（vir_slot/vt_tray）的 id **不是**它：X1C 登记条目 id=255，且拔盘后照报
    // （12-22 曼波拔外挂后 12-27 实测条目仍在）——拿登记 id 当槽号判「在用」= 读反：
    // 空闲无料时外挂被标「在用」，真用外挂打 CF 时反而标「没在用」（material-ledger 12 月全月）。
    const trayNowN = trayNow != null && Number.isFinite(Number(trayNow)) ? Number(trayNow) : null;
    const extLoaded = trayNowN !== null && trayNowN >= 253 && trayNowN !== 255;
    const virCount = Array.isArray(vir)
      ? vir.filter((v) => {
        const i = Number(v && v.id);
        return Number.isFinite(i) && i >= 254 && (v.tray_type || (Array.isArray(v.cols) && v.cols[0]));
      }).length
      : 0;
    let extFound = false;
    // v223 多外挂位机（H2D vir_slot 两条）逐位实装态：登记条目只是料位登记，哪个位**真能送出料**
    // 由机器自报的挤出机当前料源决定——某路挤出机 snow 指向哪个虚拟位，哪个位才有路（同日实测：
    // 挤出机 id1 snow=0xFE00 → 位 254 挂着 PETG-CF；位 255 没有任何挤出机指向 = 残留登记，
    // 台账实锤映射到 255 的 6 张单全败——曼波：「哪来的右外挂」）。device 域缺报文时
    // 归属未知（undefined），不剔除（保守不误杀真外挂）。
    const devForExt = this.lastDevice || (state.raw && state.raw.print && state.raw.print.device) || {};
    const exsForExt = devForExt && Array.isArray(devForExt.extruder && devForExt.extruder.info)
      ? devForExt.extruder.info
      : null;
    const attachedBy = new Map(); // 虚拟位 id → 指向它的挤出机 id
    if (exsForExt) {
      for (const e of exsForExt) {
        const src = decodeExtruderSource(e && e.snow, { multi: true });
        if (src && src.kind === 'ext' && !attachedBy.has(src.amsId)) attachedBy.set(src.amsId, Number(e.id));
      }
    }
    if (Array.isArray(vir)) {
      for (const v of vir) {
        const vid = Number(v && v.id);
        if (!Number.isFinite(vid) || vid < 254) continue;
        const cols = Array.isArray(v.cols) && v.cols[0] ? String(v.cols[0]).slice(0, 6) : '';
        if (!v.tray_type && !cols) continue; // 空位不展示
        const multiExt = virCount > 1;
        // v223 残留登记不进清单：多外挂位机上**没有任何挤出机指向**的位 = 幽灵位——
        // 送不出料（台账实锤：H2D 映射到位 255 的 6 张单全败，位 254 的单成功），
        // 展示与候选池都不再出现（曼波 12-27「哪来的右外挂」）。device 域缺报文时
        // 归属未知（undefined）不剔除——保守不误杀真外挂。
        if (multiExt && exsForExt && !attachedBy.has(vid)) continue;
        extFound = true;
        const attExt = multiExt && exsForExt ? attachedBy.get(vid) : undefined;
        // 方位命名跟机载归属走：接着本位的挤出机在哪一侧（id0=右、id1=左）
        const extSide = attExt === 0 ? '右' : attExt === 1 ? '左' : null;
        trays.push({
          slot: extSlotName(vid, { multi: multiExt, side: extSide }),
          type: v.tray_type || '',
          colorHex: cols,
          // 在用=机器报的装载态。单外挂位机（X1C：vir_slot 只有一条且同报 vt_tray）外挂位
          // 唯一，落在区间即本盘；多外挂位机（H2D）按 tray_now 逐位相等判（无实证不做推断）。
          active: virCount === 1 ? extLoaded : (vid !== 255 && trayNow === vid),
          external: true,
          externalPresent, // v204 双态：实装态判据（原始报文外挂域在场）
          extLoaded, // v222：机器识别的外挂装载态（candidateTrays 互斥方向判据；单喷嘴机用）
          // v223：多外挂位机——机端哪路挤出机的当前料源指向本位（挤出机 id）；
          // undefined=单外挂位机或 device 域缺报文（归属未知，纯函数层不剔除）
          extAttached: attExt === undefined ? undefined : attExt,
          amsId: vid, // 开打帧虚拟料位 id（vir_slot 登记位 id 原值）
          trayId: 0,
          remain: Number.isFinite(Number(v.remain)) && Number(v.remain) > 0 ? Number(v.remain) : null,
        });
      }
    }
    const vt = state.vtTray;
    if (!extFound && vt && vt.type) {
      trays.push({
        slot: '外部料架',
        type: vt.type || '',
        colorHex: vt.colorHex ? String(vt.colorHex).slice(0, 6) : '',
        active: extLoaded,
        external: true,
        externalPresent, // v204 双态：实装态判据（原始报文外挂域在场）
        extLoaded, // v222：机器识别的外挂装载态
        amsId: 254, // 老世代外部料架按虚拟料位 254 映射
        trayId: 0,
      });
    }

    // v204 双态：AMS 域里若带了外挂虚拟槽（254/255 出现在 ams.trays 的老世代形态），
    // 同样标 externalPresent —— 判据统一为「当前报文是否报了该外挂域」。
    for (const t of trays) {
      if (t.external && t.externalPresent === undefined) t.externalPresent = externalPresent;
    }

    return trays;
  }

  // ============ 打印控制 ============
  // v163 B 线死链退役：startPrint(filePath)（printGcode_file 裸 gcode 直打）已删——
  // 提交口 2026-11-06 封死裸 gcode 后零活调用方（唯一链路 routes POST /:id/print →
  // manager.startPrintOnPrinter → 本方法，三层同批退役）。开打走 startProjectFile
  // （project_file，切片参数随文件）——分发引擎与 /print-sdcard 共用此口。

  /**
   * 直接下发 3mf 打印任务（切片参数随文件）。
   * 双口径（2026-10-15 H2D 真机实锤）：
   *   新世代 H2/X1：url=ftp:///<name>（FTPS 根）、完整字段集（file/bed_type/校准标志/
   *     ams_mapping2 等），命令走 request topic（_patchCommandTopic）
   *   老世代 P1/A1：url=ftp:///sdcard/<name>、简版帧、report 单 topic
   */
  async startProjectFile(fileName, subtaskName, useAms = true, prefTray = null, frameOpts = {}) {
    if (!this.client || !this.connected) {
      throw new Error('打印机未连接');
    }
    // 2026-11-06 曼波令：纯 .gcode 提交口已拒收（拓竹机 project_file 对裸 gcode 秒
    // FAILED 84033581——Metadata 与 file:/// 两种 param 形态实发皆拒，gcode_file 通道
    // 未及验证即废弃）——到达本函数的 fileName 恒为 3mf 或系统切片产物，param 固定
    const isNewGen = capabilitiesFor(this.config.model).generation === 'new'; // 能力矩阵唯一口径（2026-10-18 P0）
    // 审批分发指定槽位（2026-10-16 曼波令）：ams_mapping2 指向指定 AMS/槽位——
    // 未指定时维持默认 [{ams_id:0, slot_id:0}]（打印机按切片/自动映射）
    const mapAms = prefTray && Number.isInteger(prefTray.amsId) && Number.isInteger(prefTray.trayId)
      ? { ams_id: prefTray.amsId, slot_id: prefTray.trayId }
      : { ams_id: 0, slot_id: 0 };
    // 开打参数（2026-10-16 曼波真单批）：bed_type 取切片 curr_bed_type 映射（板型与切片
    // 一致是硬要求）；ams_mapping2 支持逐用料映射（dispatcher 按文件用料清单算出，见 buildAmsMapping）
    const bedTok = BED_TYPE_TOKENS[String(frameOpts.bedTypeName || '').trim()] || null;
    if (frameOpts.bedTypeName && !bedTok) {
      console.warn(`[打印机] 未知板型「${frameOpts.bedTypeName}」——按 textured_plate 下发，可能触发板检测提示`);
    }
    const mapping2 = Array.isArray(frameOpts.amsMapping2) && frameOpts.amsMapping2.length
      ? frameOpts.amsMapping2
      : [mapAms];
    const legacyMap = Array.isArray(frameOpts.amsMapping) && frameOpts.amsMapping.length
      ? frameOpts.amsMapping
      : mapping2.map((m) => (m.ams_id >= 254 ? m.ams_id : m.ams_id * 4 + m.slot_id));
    const sequenceId = ++this.projectSeq;
    // v170n（R20261207-007/002 实案）：多板切片产物刀轨可能在 plate_2——param 按实际
    // 板路径下发（extractFrom3mf.plateGcodePath 随 frameOpts 透传），硬编码 plate_1 时
    // 机端找不到任务数据 0x0500-4003 解析失败熔断
    const plateParam = String(frameOpts.plateGcodePath || '').trim() || 'Metadata/plate_1.gcode';
    const payload = isNewGen
      ? {
          print: {
            sequence_id: sequenceId,
            command: 'project_file',
            param: plateParam, // 3mf 包内任务数据路径（裸 gcode 无此结构，提交口已拒收）
            url: `ftp:///${fileName}`,
            file: fileName,
            md5: '',
            // 板型必须与切片产物 curr_bed_type 一致（错配在 H2 上触发板检测
            // [0500-8051] 暂停——2026-10-15 真机实锤；2026-10-16 起按文件动态取，
            // 硬编码仅作无元数据兜底）
            bed_type: bedTok || 'textured_plate',
            timelapse: false,
            bed_leveling: true,
            auto_bed_leveling: 1,
            flow_cali: false,
            vibration_cali: true,
            layer_inspect: false,
            use_ams: useAms,
            cfg: '0',
            extrude_cali_flag: 2,
            extrude_cali_manual_mode: 0,
            nozzle_offset_cali: 2,
            subtask_name: subtaskName || fileName,
            profile_id: '0',
            project_id: String(sequenceId),
            subtask_id: String(sequenceId),
            task_id: String(sequenceId),
            ams_mapping: legacyMap,
            ams_mapping2: mapping2,
          },
        }
      : {
          print: {
            sequence_id: sequenceId,
            command: 'project_file',
            param: '',
            // 2026-10-18 P1S 实证修正：老世代 SD 卡同样暴露在 FTPS 根、URL 按根路径
            // 引用（`ftp:///sdcard/...` 指向不存在的目录）——与上传路径同口径改根
            url: `ftp:///${fileName}`,
            subtask_name: subtaskName || fileName,
            use_ams: useAms,
            // 老世代同样吃 ams_mapping（0 基全局槽号；Bambu Studio P1/A1 帧口径）——
            // 只给 use_ams 不给映射时多料件可能按 AMS0 槽 0 乱取料（2026-10-18 审查）
            ams_mapping: legacyMap,
            md5: '',
          },
        };
    return this._sendChecked(payload, sequenceId);
  }

  async pausePrint() {
    if (!this.client || !this.connected) throw new Error('打印机未连接');
    const sequenceId = ++this.projectSeq;
    return this._sendChecked({ print: { sequence_id: sequenceId, command: 'pause', param: '' } }, sequenceId);
  }

  async resumePrint() {
    if (!this.client || !this.connected) throw new Error('打印机未连接');
    const sequenceId = ++this.projectSeq;
    return this._sendChecked({ print: { sequence_id: sequenceId, command: 'resume', param: '' } }, sequenceId);
  }

  async stopPrint() {
    if (!this.client || !this.connected) throw new Error('打印机未连接');
    const sequenceId = ++this.projectSeq;
    return this._sendChecked({ print: { sequence_id: sequenceId, command: 'stop', param: '' } }, sequenceId);
  }

  /**
   * 写 AMS/外挂槽料信息到打印机本地（2026-10-17 曼波令：编辑=远程覆盖打印机数据，
   * 不是本地显示层遮罩）。协议：print.ams_filament_setting（OpenBambuAPI + 社区实绩），
   * 2026-10-17 X1C/H2D 真机闭环验证（写入→回执 success→状态回读→还原）：
   *   - **必带 slot_id**：缺了它外挂槽「无回执且不生效」（AMS 槽侥幸生效——本轮实锤）；
   *   - 槽位映射：AMS 槽 = ams_id 单元/tray_id 槽位/slot_id 同 tray_id；单外挂机型
   *     = ams_id 255 / tray_id 254（全局索引）；H2D 双外挂 = 各为独立虚拟单元
   *     （vir_slot id 254/255 → ams_id 同值、tray_id 0，Bambuddy 抓包口径）；
   *   - tray_color 必须大写 RRGGBBAA（小写会被固件清零且回 success）；
   *   - 回执 result=fail 会由 _sendChecked 抛错；回执丢失按超时返回 noAck，
   *     交由调用方以状态回读判定（固件可能「受理但忽略」）。
   */
  async setAmsFilament({ slot, type, colorHex }) {
    if (!this.client || !this.connected) throw new Error('打印机未连接');
    const tray = this.getAmsTrays().find((t) => t.slot === slot);
    if (!tray) throw new Error(`未找到槽位「${slot}」`);
    const preset = resolveFilamentPreset(type);
    if (!preset) {
      throw new Error(`不支持的料类型「${type}」——可选：${Object.keys(BAMBU_FILAMENT_PRESETS).join(' / ')}`);
    }
    const hex = String(colorHex || '').replace(/^#/, '').toUpperCase();
    if (!/^[0-9A-F]{6}$/.test(hex)) throw new Error('颜色须为 6 位十六进制');
    let amsId;
    let trayId;
    let slotId;
    if (tray.external) {
      const vir = this.state && this.state.raw && this.state.raw.print ? this.state.raw.print.vir_slot : null;
      if (Array.isArray(vir) && vir.length > 1) {
        // H2D 多外挂位：每个外挂槽是独立虚拟单元（vir_slot 登记位 id 原值 → ams_id 同值、tray_id 0）
        amsId = Number(tray.amsId) >= 254 ? Number(tray.amsId) : 254;
        trayId = 0;
      } else {
        // 单外挂（X1C/P1S/A1）：全局 tray_id=254
        amsId = 255;
        trayId = 254;
      }
      slotId = 0;
    } else {
      amsId = Number(tray.amsId) || 0;
      trayId = Number(tray.trayId) || 0;
      slotId = trayId;
    }
    const sequenceId = ++this.projectSeq;
    const payload = {
      print: {
        sequence_id: sequenceId,
        command: 'ams_filament_setting',
        ams_id: amsId,
        tray_id: trayId,
        slot_id: slotId,
        tray_info_idx: preset.idx,
        tray_type: preset.key,
        tray_sub_brands: '',
        tray_color: `${hex}FF`,
        nozzle_temp_min: preset.min,
        nozzle_temp_max: preset.max,
      },
    };
    try {
      await this._sendChecked(payload, sequenceId);
      return { ack: true };
    } catch (err) {
      // 回执超时（bambu-link 10s）不算失败：部分固件不回执，交由状态回读判定
      if (/timeout/i.test(err.message || '')) return { ack: false, noAck: true };
      throw err;
    }
  }

  /**
   * 清除打印错误残留（2026-10-16 曼波真单批，v2 状态验证链）：H2 固件在打印被取消/失败后
   * 会把 gcode_state=FAILED + task_id/fail_reason 挂住（屏幕首页无报错也照样回传）——
   * 该残留会挡住分发匹配（白名单仅空闲/已完成）。
   * 教训（Bambuddy 同源事故 #2598）：`result: success` 只代表指令被机器收下，**不代表状态
   * 变化**——必须用 gcodeState 实际离开 FAILED 判定（2026-10-16 实测：clean_print_error 与
   * stop 均回执 success 但状态纹丝不动，单发试不出对错，必须逐候选验证）。
   * 候选按「真实失败码 → 0 值 → 仅 subtask_id → stop」逐发，每发后轮询状态 ≤12s；
   * 全无效再等 20s 复查（H2 状态转换慢是已知特性）。机器已停止时各指令均无物理动作；
   * 调用方须先过状态门（打印中/暂停/准备中禁止）。
   * @returns {Promise<{cleared:boolean, command:string|null, fields:string[], state:string, tried:string[]}>}
   */
  async cleanPrintError() {
    if (!this.client || !this.connected) throw new Error('打印机未连接');
    const raw = (this.getState() && this.getState().raw && this.getState().raw.print) || {};
    const subtaskId = String(raw.subtask_id || raw.task_id || '');
    const failCode = Number(raw.fail_reason) || Number(raw.print_error) || 0;
    const candidates = [
      { command: 'clean_print_error', body: { subtask_id: subtaskId, print_error: failCode } },
      { command: 'clean_print_error', body: { subtask_id: subtaskId, print_error: 0 } },
      { command: 'clean_print_error', body: { subtask_id: subtaskId } },
      { command: 'stop', body: {} },
    ];
    const stateNow = () => {
      const s = this.getPrintStatus();
      return s ? s.gcodeState : '';
    };
    const tried = [];
    const pollOut = async (maxPolls) => {
      for (let i = 0; i < maxPolls; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        if (stateNow() !== 'FAILED') return true;
      }
      return false;
    };
    for (const cand of candidates) {
      const sequenceId = ++this.projectSeq;
      const tag = `${cand.command}${Object.keys(cand.body).length ? ' ' + JSON.stringify(cand.body) : ''}`;
      try {
        await this._sendChecked({ print: { sequence_id: sequenceId, command: cand.command, ...cand.body } }, sequenceId);
        tried.push(`${tag}→受理`);
      } catch (err) {
        tried.push(`${tag}→拒收(${String(err.message).slice(0, 40)})`);
        continue; // 拒收直接换下一形态
      }
      if (await pollOut(6)) {
        console.log(`[打印机] 清错误残留成功（${tag}）→ ${stateNow()}`);
        return { cleared: true, command: cand.command, fields: Object.keys(cand.body), state: stateNow(), tried };
      }
    }
    // 慢转换兜底：全部形态发完后再等 20s 复查（H2 状态转换慢）
    if (await pollOut(10)) {
      console.log('[打印机] 清错误残留成功（延迟生效）');
      return { cleared: true, command: '（延迟生效）', fields: [], state: stateNow(), tried };
    }
    console.warn(`[打印机] 清错误残留未生效：${tried.join('；')}`);
    return { cleared: false, command: null, fields: [], state: stateNow(), tried };
  }

  /**
   * 灯控制（观察台指令条）。
   * 双口径（2026-10-15 H2 真机实测实锤，全部格式矩阵扫过）：
   *   H2/X1 新世代：**字符串 sequence_id**、时间字段四件套 led_on_time/led_off_time/
   *     loop_times/interval_time——旧格式（数字 seq + led_time）一律回
   *     {"result":"fail","reason":"json wrong format"}
   *   P1/A1 老世代：数字 seq、led_time（既有验证保持）
   * 节点名按机型（2026-10-16 X1C 真机实证）：**chamber_light2 是 H2D 专用副腔灯节点**，
   * X1C 只有 chamber_light / work_light——旧代码把 X1 也发 chamber_light2 被拒
   * 「did not find the valid led: chamber_light2」（生产错误日志实锤）。
   */
  async lightControl(on, lamp = 'chamber_light') {
    if (!this.client || !this.connected) {
      throw new Error('打印机未连接');
    }
    const model = String(this.config.model || '').toUpperCase();
    const isNewGen = capabilitiesFor(this.config.model).generation === 'new'; // 能力矩阵唯一口径（2026-10-18 P0）
    const sequenceId = ++this.projectSeq;
    if (isNewGen) {
      // H2D 三灯节点：chamber_light（主腔灯）/ work_light（工作灯）/ chamber_light2（副腔灯）
      // 端点「腔灯」= H2D 的 chamber_light2、X1C 的 chamber_light（2026-10-15 H2D 节点-响应
      // 对照实测 + 2026-10-16 X1C lights_report 实证）；工作灯两机同 name
      const node = lamp === 'work_light' ? 'work_light' : (/^H2/.test(model) ? 'chamber_light2' : 'chamber_light');
      return this._sendChecked({
        system: {
          sequence_id: String(sequenceId),
          command: 'ledctrl',
          led_node: node,
          led_mode: on ? 'on' : 'off',
          led_on_time: 1000,
          led_off_time: 1000,
          loop_times: 1,
          interval_time: 1000,
        },
      }, sequenceId, { stringSeq: true });
    }
    const node = lamp === 'work_light' ? 'work_light' : 'chamber_light';
    return this._sendChecked({
      system: {
        sequence_id: sequenceId,
        command: 'ledctrl',
        led_node: node,
        led_mode: on ? 'on' : 'off',
        led_time: 600,
      },
    }, sequenceId);
  }

  // ============ 全量远控（2026-10-15 观察台 v55；v56 复查批统一自组帧+回包校验）============
  // 全部走 _sendChecked（request topic + result 校验）；参数校验前置（未连接也先报参数错，
  // 前端 400/409 语义区分）。危险面（轴动/回原点/校准/退料）的状态门控在 manager/端点层。

  /** 打印速度档：1 静默 / 2 标准 / 3 竞速 / 4 疯狂 */
  async setSpeed(level) {
    const n = Number(level);
    if (!Number.isInteger(n) || n < 1 || n > 4) {
      throw new Error('速度档必须是 1-4 的整数');
    }
    if (!this.client || !this.connected) throw new Error('打印机未连接');
    const sequenceId = ++this.projectSeq;
    // v172g（P1S 实案 2026-12-10：「已下发」200 但 spd_lvl/spd_mag 纹丝不动，对照实验
    // chamber 灯 off/on 双向生效=命令通道活性正常）——命令名错了：拓竹 LAN 协议的速度
    // 命令是 `print_speed`（param 为字符串 "1"~"4"），`speed` 不是有效命令名，机端
    // 不报错直接吞（sendCommand 等的 sequence 回执是 MQTT 网关层受理，非固件执行确认）。
    // 协议依据：bambu-controller PROTOCOL.md（decompile 口）+ Bambu 官方论坛速度控制帖。
    return this._sendChecked({ print: { sequence_id: sequenceId, command: 'print_speed', param: String(n) } }, sequenceId);
  }

  /** 风扇速度：kind = PART(模型扇 P1) / AUX(辅助扇 P2) / CHAMBER(腔室扇 P3)，0-255 */
  async setFanSpeed(kind, speed) {
    const K = String(kind || '').toUpperCase();
    if (!['PART', 'AUX', 'CHAMBER'].includes(K)) {
      throw new Error('风扇类型必须是 part/aux/chamber');
    }
    const s = Number(speed);
    if (!Number.isInteger(s) || s < 0 || s > 255) {
      throw new Error('风扇速度必须是 0-255 的整数');
    }
    if (!this.client || !this.connected) throw new Error('打印机未连接');
    const fans = { PART: 1, AUX: 2, CHAMBER: 3 };
    const sequenceId = ++this.projectSeq;
    return this._sendChecked({
      print: { sequence_id: sequenceId, command: 'gcode_line', param: `M106 P${fans[K]} S${s}\n` },
    }, sequenceId);
  }

  /** gcode 直控：单条（可多行）原始 G-code 下发 */
  async sendGcode(line) {
    const g = String(line || '').trim();
    if (!g) throw new Error('gcode 不能为空');
    if (g.length > 800) throw new Error('gcode 过长（>800 字符）');
    if (!this.client || !this.connected) throw new Error('打印机未连接');
    const sequenceId = ++this.projectSeq;
    return this._sendChecked({
      print: { sequence_id: sequenceId, command: 'gcode_line', param: g.endsWith('\n') ? g : g + '\n' },
    }, sequenceId);
  }

  /** 校准：full=全量；level=自动调平、vib=振动补偿（option 位 1/2） */
  async calibration(option) {
    if (!this.client || !this.connected) throw new Error('打印机未连接');
    const sequenceId = ++this.projectSeq;
    if (option === undefined || option === null || option === 'full') {
      return this._sendChecked({ print: { sequence_id: sequenceId, command: 'calibration', param: '' } }, sequenceId);
    }
    const OPT = { level: 1, vib: 2 };
    const v = OPT[option];
    if (!v) throw new Error('校准类型必须是 full/level/vib');
    return this._sendChecked({ print: { sequence_id: sequenceId, command: 'calibration', option: v } }, sequenceId);
  }

  async home() {
    if (!this.client || !this.connected) throw new Error('打印机未连接');
    const sequenceId = ++this.projectSeq;
    return this._sendChecked({ print: { sequence_id: sequenceId, command: 'gcode_line', param: 'G28\n' } }, sequenceId);
  }

  /** 轴相对移动：axis X/Y/Z，distance mm（带符号）；Z 轴限低速防撞 */
  async moveAxis(axis, distance) {
    const A = String(axis || '').toUpperCase();
    if (!['X', 'Y', 'Z'].includes(A)) {
      throw new Error('轴必须是 x/y/z');
    }
    const d = Number(distance);
    if (!Number.isFinite(d) || d === 0) {
      throw new Error('移动距离必须是非 0 数字');
    }
    if (Math.abs(d) > 100) {
      throw new Error('单次移动距离不能超过 100mm');
    }
    if (!this.client || !this.connected) throw new Error('打印机未连接');
    const sequenceId = ++this.projectSeq;
    const gcode = `M211 S ; save soft endstop flag\nM211 X1 Y1 Z1 ; turn on soft endstop\nM1002 push_ref_mode\nG91\nG1 ${A}${d} F${A === 'Z' ? 1200 : 9000}\nM1002 pop_ref_mode\nM211 R ; restore soft endstop flag\n`;
    return this._sendChecked({ print: { sequence_id: sequenceId, command: 'gcode_line', param: gcode } }, sequenceId);
  }

  async unloadFilament() {
    if (!this.client || !this.connected) throw new Error('打印机未连接');
    const sequenceId = ++this.projectSeq;
    return this._sendChecked({ print: { sequence_id: sequenceId, command: 'unload_filament', param: '' } }, sequenceId);
  }

  // ============ 设备化扩展（2026-10-15 观察台 v56：温度/AMS/文件管理/校准细分）============

  /** 喷嘴目标温度（M104，不等待升温）。H2D 高温喷嘴上限 350，保守取同值 */
  async setNozzleTemp(deg) {
    const d = Number(deg);
    if (!Number.isInteger(d) || d < 0 || d > 350) {
      throw new Error('喷嘴温度必须是 0-350 的整数');
    }
    if (!this.client || !this.connected) throw new Error('打印机未连接');
    return this.sendGcode(`M104 S${d}`);
  }

  /** 热床目标温度（M140，不等待升温） */
  async setBedTemp(deg) {
    const d = Number(deg);
    if (!Number.isInteger(d) || d < 0 || d > 120) {
      throw new Error('热床温度必须是 0-120 的整数');
    }
    if (!this.client || !this.connected) throw new Error('打印机未连接');
    return this.sendGcode(`M140 S${d}`);
  }

  /**
   * AMS 切槽进料（空闲态换料）：ams_change_filament，目标槽先退旧料再进新料。
   * 帧格式为社区口径（OpenBambuAPI），v56 真机 H2D 校准
   */
  async amsChangeFilament(amsId, trayId) {
    const a = Number(amsId);
    const t = Number(trayId);
    const extSlot = a === 254 || a === 255;
    if (!Number.isInteger(a) || a < 0 || (a > 3 && !extSlot)) {
      throw new Error('AMS 单元号必须是 0-3（254/255=外挂虚拟位，id 取机端 vir_slot 登记位原值）');
    }
    if (!Number.isInteger(t) || t < 0 || t > 3 || (extSlot && t !== 0)) {
      throw new Error('AMS 槽位必须是 0-3（外挂料位固定槽 0）');
    }
    if (!this.client || !this.connected) throw new Error('打印机未连接');
    const sequenceId = ++this.projectSeq;
    const payload = {
      print: {
        sequence_id: sequenceId,
        command: 'ams_change_filament',
        ams_id: a,
        tray_id: t,
      },
    };
    return this._sendChecked(payload, sequenceId);
  }

  /**
   * 设备全景（raw 补充字段）：喷嘴规格/WiFi 信号/固件版本/AMS 湿度
   */
  getDeviceInfo() {
    const state = this.getState();
    if (!state) return null;
    const amsRaw = state.raw && state.raw.print ? state.raw.print.ams : null;
    return {
      nozzleDiameter: state.nozzleDiameter ?? null,
      nozzleType: state.nozzleType || null,
      wifiDbm: state.wifiSignalDbm ?? null,
      fwVersion: state.upgrade ? (state.upgrade.currentVersion || null) : null,
      amsHumidity: amsRaw && amsRaw.humidity != null ? (Number(amsRaw.humidity) || null) : null,
    };
  }

  /** FTPS 会话（990 implicit TLS，懒建 + 复用，出错置空强制重连） */
  async withFtps(fn) {
    // v178 P1（审查工位D P1-3）：per-printer 串行互斥——原两并发调用共享 this.ftpsClient
    // 时，先完成的一方 finally disconnectFTPS() 会关掉另一方正在用的控制通道
    // （SD 清单与分发上传并发到达同一台机的实案面），后者在死连接上失败。
    // 一机一条 promise 队列，「用完即关」语义保持不变
    const prev = this._ftpsQueueTail || Promise.resolve();
    const run = prev.catch(() => {}).then(() => this._withFtpsLocked(fn));
    this._ftpsQueueTail = run.catch(() => {}); // 队尾吞错防 unhandled，真实错误经 run 透传
    return run;
  }

  async _withFtpsLocked(fn) {
    let client = this.ftpsClient || (await this.connectFTPS());
    try {
      return await fn(client);
    } finally {
      // 用完即关（2026-10-19）：P1/A1 嵌入式 FTP 对空闲控制连接不友好（会静默失效），
      // 复用旧连接会让下一次操作先空等一个控制超时；每次重连 ~1s 可接受
      this.disconnectFTPS();
    }
  }

  /** 切片文件清单（按修改时间倒序）——FTPS 990；两世代 FTP 根均为 SD 卡根
   *  （2026-10-18 P1S 实证：老世代不存在 /sdcard 目录，直接列根） */
  async listSdcardFiles() {
    const dir = '/';
    return this.withFtps(async (client) => {
      const list = await client.list(dir);
      return list
        .filter((e) => !e.isDirectory)
        .filter((e) => /\.(3mf|gcode|gx|g)$/i.test(e.name))
        .map((e) => ({ name: e.name, size: e.size, mtime: e.modifiedAt ? new Date(e.modifiedAt).getTime() : 0 }))
        .sort((a, b) => b.mtime - a.mtime)
        .slice(0, 200);
    });
  }

  /** 删除文件（文件名白名单校验，禁路径穿越）——FTPS 990；新世代 USB 根 /，老世代 /sdcard */
  async deleteSdcardFile(name) {
    const n = String(name || '');
    if (!n || /[\\/]/.test(n) || n.includes('..') || !/\.(3mf|gcode|gx|g)$/i.test(n)) {
      throw new Error('非法文件名');
    }
    const full = `/${n}`; // 两世代 FTP 根=SD 卡根（2026-10-18 P1S 实证，/sdcard 不存在）
    return this.withFtps(async (client) => {
      await client.remove(full);
      return { deleted: n };
    });
  }

  /**
   * 本地摄像头流（WS 中继消费——每个观看客户端独立一路，断开即销毁，不在 client 内长驻）：
   *   X1/H2D 系 = RTSPS :322（RTSP over TLS，digest 认证，RTP interleaved，
   *               rtsps.js 还原成同款 Annex-B 字节流）
   *   P1/A1 系 = 见 openCameraJpegStream（2026-10-17 实证：非本通道）
   */
  openCameraStream() {
    const model = String(this.config.model || '').toUpperCase();
    if (model.includes('X1') || model.includes('H2D')) {
      return new RtpsSession({ host: this.config.host, password: this.config.accessCode }).connect();
    }
    // v163 死代码清理：原「P1/A1 = TCP6000 裸 H.264」兜底分支已删——2026-10-17 A1 mini
    // 实机证伪（裸连零字节，实为 TLS+认证包的 JPEG 帧流，见 openCameraJpegStream），
    // P1/A1 早已改走 MJPEG 通道，该分支不可达（返回裸 socket 还会让消费方拿到非会话对象）。
    // 现仅 H2/X1 判定通过，其余机型直接抛不支持
    throw new Error('该机型不支持 RTSP 画面通道（P1/A1 系走 MJPEG，机型判定异常请查 capabilities 配置）');
  }

  /**
   * 拓竹 P1/A1 摄像头帧流（2026-10-17 A1 mini 真机实证；协议档案 OpenBambuAPI video.md）：
   * TCP 6000 先 TLS（自签证书不校验），secureConnect 后即发 80 字节认证包——
   *   16B 头（payloadSize=0x40 LE / type=0x3000 LE / 0 / 0）+ 32B "bblp" + 32B accessCode
   *   （均 ASCII 右补 0x00）；此后为 JPEG 帧流：每帧 16B 头（payloadSize LE / itrack 0 /
   *   flags 1 / 0）+ payloadSize 字节 JPEG（FFD8…FFD9，实拍校验）。
   * A1 mini 实测出帧节拍约 0.45fps（每帧 ~180KB 720p）——是机器实际速率，非限流。
   * @param {(jpeg: Buffer) => void} onFrame 完整 JPEG 帧
   * @param {(err: Error) => void} onError 一次即终结（后续不再回调）
   * @returns {{ close(): void }} 观看结束调 close 释放上游连接
   */
  openCameraJpegStream(onFrame, onError) {
    let closed = false;
    let buf = Buffer.alloc(0);
    const sock = tls.connect({ host: this.config.host, port: 6000, rejectUnauthorized: false, timeout: 8000 });
    const fail = (err) => {
      if (closed) return;
      closed = true;
      try { sock.destroy(); } catch { /* 已关 */ }
      if (onError) onError(err);
    };
    sock.on('secureConnect', () => {
      const pkt = Buffer.alloc(80);
      pkt.writeUInt32LE(0x40, 0);
      pkt.writeUInt32LE(0x3000, 4);
      pkt.write('bblp', 16, 'ascii');
      pkt.write(String(this.config.accessCode || ''), 48, 'ascii');
      sock.write(pkt);
      // v194（12-20 P1S 段超时 50 次实锤）：**连上之后必须显式设空闲超时**——
      // `tls.connect({timeout})` 的 timeout 选项**只覆盖连接建立阶段**，连接建立后
      // 不再自动发 'timeout' 事件（除非调 sock.setTimeout）。原实现靠 'timeout' 兜底
      // 拉流挂死 → 实测挂死后既不报错也不结束（'timeout' 永不触发、'close' 也未必来）
      // → 代理端点的 onError 永不触发 → HTTP 响应挂着不结束 → 录像 ffmpeg 一直等 →
      // 段看门狗 690s 杀进程（12-20 P1S 挂死 50 次，全走这条路）。
      // 修：secureConnect 后 setTimeout(空闲超时) —— 任何一段静默超过阈值即判挂死并 fail，
      // 让代理端点立刻 502/end，ffmpeg 立刻拿到 EOF，段快速失败走退避，而不是耗满 690s。
      // 阈值取 30s（P1/A1 实测出帧 ~0.45fps，即每帧 ~2.2s；30s 静默=机器早该出帧了）。
      const idleMs = Number(process.env.CAMERA_IDLE_TIMEOUT_MS || 30 * 1000);
      sock.setTimeout(idleMs);
      // setTimeout 设的是「socket 空闲超时」——socket 活跃（有数据）时自动重置；
      // 挂死时触发 'timeout' → fail → 上层立刻收尾。
      sock.on('timeout', () => fail(new Error(`拉流挂死（${idleMs / 1000}s 无数据）`)));
    });
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 16) {
        const size = buf.readUInt32LE(0);
        if (size <= 0 || size > 4 * 1024 * 1024) return fail(new Error(`帧头异常（size=${size}）`));
        if (buf.length < 16 + size) break;
        const jpeg = buf.subarray(16, 16 + size);
        buf = buf.subarray(16 + size);
        if (!closed) onFrame(jpeg);
      }
    });
    // v194：'timeout' 处理器已移到 secureConnect 内（连上后 setTimeout 设空闲超时）——
    // 挂在这里的旧处理器只在「连接建立阶段」触发，连上后永不生效（tls.connect 的 timeout
    // 选项语义所限），留着会给人「已有超时保护」的错觉。'error'/'close' 仍是兜底。
    sock.on('error', (err) => fail(err));
    sock.on('close', () => fail(new Error('连接被打印机关闭')));
    return { close() { closed = true; try { sock.destroy(); } catch { /* 已关 */ } } };
  }

  // ============ 文件传输（FTPS 优先，FTP 兜底） ============

  /**
   * 上传 Buffer 到打印机存储。
   * 2026-10-15 真机 H2D 实测：22/21 全关（ECONNREFUSED），FTPS 990 唯一通道；
   * 且 H2 系 FTPS **只暴露外置 USB**（挂载在 FTPS 根——/sdcard 前缀会 553），
   * 故新世代把 remotePath 的 /sdcard/ 前缀剥掉直写根；P1/A1 保持 /sdcard/
   */
  async uploadBuffer(buffer, remotePath) {
    // 2026-10-18 P1S 实证：老世代 P1/A1 的 FTPS 根目录同样是 **SD 卡根**（P1S `/` 直列
    // sdcard 内容、不存在 `/sdcard` 目录——直接 550）；两世代统一剥前缀写根，URL 同口径
    // 按文件名引用（Bambuddy 同款：「files by name only, must be in the root」）
    const target = String(remotePath).replace(/^\/sdcard\//, '/');
    let ftpsErr = null;
    try {
      return await this.ftpsPut(buffer, target);
    } catch (err) {
      ftpsErr = err;
    }
    try {
      return await this.ftpPut(buffer, target);
    } catch (err) {
      // 存储离线诊断（2026-10-26 X1C 553 实案：SD 卡掉卡两天，sdcard 位一直如实上报
      // false 却没人读，三连挂只吐裸 553）——错误信息直接给出人话指引
      let sdOffline = false;
      // 审查修复（v62）：sdcard 位在原始报文 raw.print.sdcard——bambu-link 归一化状态
      // 没有该字段，原读法恒 undefined、掉卡人话提示从未出现过
      try { sdOffline = this.getState()?.raw?.print?.sdcard === false; } catch { /* 未连接不猜 */ }
      const e = new Error(
        `FTPS(990) 上传失败（${ftpsErr ? ftpsErr.message : '未知'}），FTP(21) 回退也失败（${err.message}）`
        + (sdOffline ? '；机端存储离线（sdcard=false）——请检查打印机 SD 卡/USB 盘是否在位' : '')
      );
      // v112 存储熔断标记（曼波令）：553+sdcard=false=存储掉挂载（U 盘被拔/卡掉挂）——
      // 确定性失败，重试必败。分发引擎 catch 识别此标记 → 熔断该机停派+播报，任务安全
      // 回队列等重连（机器重启=恢复信号）自动恢复
      if (sdOffline) e.storageOffline = true;
      throw e;
    }
  }

  async connectFTPS() {
    const client = new FTPSClient(FTPS_CONTROL_TIMEOUT_MS);
    // P1/A1 老固件 PASV 主机修补（P1S 实锤，2026-10-18 R20261018-003 上传失败根因）：
    // 老固件的嵌入式 FTP 在 PASV 应答里把数据连接主机写成 0,0,0,0（"与控制连接同一主机"
    // 的旧写法），basic-ftp 的严格比对（FTP bounce 防护）会因此拒绝数据连接 →
    // 「PASV returned another host (0.0.0.0)」上传必败。这里仅把 0,0,0,0 改写为控制
    // 连接的实际地址（数据连接仍只发往我们连接的那台打印机本身，不扩大信任面）；
    // 其他跨主机应答继续走库内严格比对拒绝。
    // 仅真实 basic-ftp Client（含 ftp 上下文）时启用修补；测试桩/降级实现缺省跳过
    const origRequest = client.ftp && typeof client.ftp.request === 'function'
      ? client.ftp.request.bind(client.ftp)
      : null;
    if (origRequest) {
      client.ftp.request = async (cmd) => {
        const res = await origRequest(cmd);
        if (String(cmd || '').toUpperCase() === 'PASV' && /\b0,0,0,0\b/.test(String(res && res.message))) {
          const ctlHost = String((client.ftp.socket && client.ftp.socket.remoteAddress) || '').replace(/^::ffff:/i, '');
          const m = /(\d{1,3},\d{1,3},\d{1,3},\d{1,3}),(\d+),(\d+)/.exec(String(res.message));
          if (ctlHost && m) {
            res.message = String(res.message).replace(m[0], `${ctlHost.split('.').join(',')},${m[2]},${m[3]}`);
          }
        }
        return res;
      };
    }
    try {
      await client.access({
        host: this.config.host,
        port: 990,
        user: 'bblp',
        password: this.config.accessCode,
        secure: 'implicit',
        secureOptions: { rejectUnauthorized: false }, // 打印机自签证书（BBL CA）
      });
    } catch (err) {
      try { client.close(); } catch (e) { /* ignore */ }
      throw err;
    }
    this.ftpsClient = client;
    return client;
  }

  disconnectFTPS() {
    if (this.ftpsClient) {
      try { this.ftpsClient.close(); } catch (e) { /* ignore */ }
      this.ftpsClient = null;
    }
  }

  /** v178 P1（审查工位D P1-3）：ftpsPut 与 withFtps 同队列串行——原 ftpsPut 自管连接
   *  不在互斥队列内，分发上传（本方法=主链）与 SD 清单（withFtps）并发到达同一台机时
   *  先完成方 finally 关掉共享 this.ftpsClient，另一方在死连接上失败 */
  ftpsPut(buffer, remotePath) {
    const prev = this._ftpsQueueTail || Promise.resolve();
    const run = prev.catch(() => {}).then(() => this._ftpsPutLocked(buffer, remotePath));
    this._ftpsQueueTail = run.catch(() => {});
    return run;
  }

  async _ftpsPutLocked(buffer, remotePath) {
    let client = this.ftpsClient;
    if (!client) {
      client = await this.connectFTPS();
    }
    const t0 = Date.now();
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error(`FTPS 上传超时（${FTPS_TIMEOUT_MS / 1000}s）: ${remotePath}`));
        }, FTPS_TIMEOUT_MS);
        // basic-ftp uploadFrom 只接受 Readable | 本地路径字符串——传 Buffer 会报
        // 「source.once is not a function」静默炸整条分发链（2026-10-15 真机首验实锤，
        // 此前上传通道从无真机验证，桩测试mock掉了这层）
        client.uploadFrom(Readable.from(Buffer.from(buffer)), remotePath).then(
          () => { clearTimeout(timer); resolve(); },
          (err) => { clearTimeout(timer); reject(err); }
        );
      });
      console.log(`[打印机] ${this.config.name} FTPS 上传完成 ${Math.round(buffer.length / 1024)}KB / ${((Date.now() - t0) / 1000).toFixed(1)}s → ${remotePath}`);
    } finally {
      // 用完即关（2026-10-19）：避免空闲控制连接被固件静默丢弃后复用空等
      this.disconnectFTPS();
    }
  }

  // v163 B 线退役（2026-12-05）：sftpPut 已删——SSH 22 真机全关（2026-10-15 H2D
  // 实测 ECONNREFUSED），上传通道自 v56 起全机型统一 FTPS(990) 优先 + FTP(21) 回退，
  // 生产链零调用方（仅 printer-upload-channel-test 以实例覆写断言「uploadBuffer 不碰
  // SFTP」，覆写保留即该断言永久成立）。**ssh2 依赖不可移除**：push.js:15 require('ssh2')
  // 是部署链活消费（conn.sftp）——按「失去消费点」删依赖则 npm run push 直接断（第三轮 B 线 P1 纠正）。

  async disconnectFileSession() {
    this.disconnectFTPS();
    if (this.ftpClient) {
      await this.disconnectFTP();
    }
  }

  connectFTP() {
    return new Promise((resolve, reject) => {
      const client = new ftp();
      this.ftpClient = client;

      client.on('ready', () => {
        resolve();
      });

      client.on('error', (err) => {
        // 连接失败/中途掉线后残留死客户端，会让后续操作永远挂在坏连接上：置空强制下轮重连
        if (this.ftpClient === client) this.ftpClient = null;
        reject(err);
      });

      client.connect({
        host: this.config.host,
        user: 'bblp',
        password: this.config.accessCode,
        port: 21,
        connTimeout: 30000,
        pasvTimeout: 30000,
      });
    });
  }

  async disconnectFTP() {
    if (this.ftpClient) {
      return new Promise((resolve) => {
        this.ftpClient.end(() => {
          this.ftpClient = null;
          resolve();
        });
      });
    }
  }

  async ftpPut(buffer, remotePath) {
    if (!this.ftpClient) {
      await this.connectFTP();
    }

    const client = this.ftpClient;
    return new Promise((resolve, reject) => {
      const fail = (err) => {
        // 出错视为连接已坏：置空强制下轮重连，并显式销毁 socket 防泄漏
        if (this.ftpClient === client) this.ftpClient = null;
        try { client.destroy(); } catch (e) { /* ignore */ }
        reject(err);
      };
      const timer = setTimeout(() => {
        fail(new Error(`FTP 上传超时（${FTP_TIMEOUT_MS / 1000}s）: ${remotePath}`));
      }, FTP_TIMEOUT_MS);
      client.put(Buffer.from(buffer), remotePath, (err) => {
        clearTimeout(timer);
        if (err) {
          fail(err);
        } else {
          resolve();
        }
      });
    });
  }
}

module.exports = PrinterClient;
module.exports.GCODE_STATE_MAP = GCODE_STATE_MAP;
module.exports.decodeNozzleTemp = decodeNozzleTemp;
module.exports.decodeExtruderSource = decodeExtruderSource;
module.exports.extSlotName = extSlotName;
module.exports.amsHasFilament = amsHasFilament;
module.exports.BAMBU_FILAMENT_PRESETS = BAMBU_FILAMENT_PRESETS;
module.exports.resolveFilamentPreset = resolveFilamentPreset;
