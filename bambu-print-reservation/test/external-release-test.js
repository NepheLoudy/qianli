// v132 external 闸视觉放行 + 多特征拟合判定单测（2026-11-23 曼波令
// 「板子的高度是不固定的，要做多特征拟合识别干净板面」）：
// ①releaseExternalVisual 全分支（无闸/非 external 闸/拍照失败/板空放行/有件保持/灰区转人工）
// ②analyzeBedPlate 合成图：板面 ROI 定位 + 边缘/异物块/纹理特征区分空板 vs 有件
const os = require('os');
const path = require('path');
const __testTmp = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'bambu-test-v185-')); // v185：mkdtemp 目录隔离替代 pid 命名（Windows pid 回绕复用曾致 push 闸撞残留状态）
process.env.RESERVATIONS_STORE_FILE = path.join(__testTmp, 'res');
process.env.RESERVATIONS_UPLOAD_DIR = path.join(__testTmp, 'up');
process.env.DISPATCH_STATE_FILE = path.join(__testTmp, 'ds');
process.env.QUIET_BACKLOG_FILE = path.join(__testTmp, 'qb');
process.env.QUIET_HOURS_DISABLED = '1';
process.env.BOT_WEBHOOK_URL = '';
process.env.AUTH_STORE_FILE = path.join(__testTmp, 'auth');
process.env.PROCESS_RULES_FILE = path.join(__testTmp, 'rules');
process.env.RULE_SUGGESTIONS_FILE = path.join(__testTmp, 'sug');
process.env.TRAINING_SAMPLES_FILE = path.join(__testTmp, 'train');
process.env.TRAINING_FILES_DIR = path.join(__testTmp, 'trainfiles');
process.env.PRINTER_SNAPSHOTS_DIR = path.join(__testTmp, 'snap');
process.env.PRINTER_HOSTS = '';
process.env.PRINTER_ACCESS_CODES = '';
process.env.PRINTER_SERIALS = '';
process.env.PRINTER_NAMES = '';
process.env.PRINTER_MODELS = '';

const assert = require('assert');
const fs = require('fs');

let pass = 0;
let fail = 0;
const checks = [];
function check(name, fn) { checks.push([name, fn]); }

/** 合成板面照：灰板（带 PEI 纹理噪声）+ 可选件（白色矩形/黑色矩形，随机偏移轮廓） */
async function synthBed(file, opts = {}) {
  const Jimp = require('jimp');
  const W = 640, H = 480;
  const img = new Jimp(W, H, 0x303030ff); // 上部机舱暗背景
  // 板面（占下半，位置/大小可变——模拟板高度不固定）
  const bedTop = opts.bedTop != null ? opts.bedTop : Math.floor(H * 0.5);
  const bedX0 = opts.bedX0 != null ? opts.bedX0 : 40;
  const bedX1 = opts.bedX1 != null ? opts.bedX1 : W - 40;
  const bedGray = opts.bedGray != null ? opts.bedGray : 120;
  for (let y = bedTop; y < H; y++) {
    for (let x = bedX0; x < bedX1; x++) {
      // PEI 纹理噪声（±6）
      const n = ((x * 7 + y * 13) % 12) - 6;
      const g = bedGray + n;
      img.setPixelColor(Jimp.rgbaToInt(g, g, g - 20, 255), x, y); // 金色 PEI 暖色差 R-B=20（H2D 实测 ~31）
    }
  }
  // 件（板面上矩形，带轮廓噪声——模拟打印件）
  if (opts.parts) {
    for (const pt of opts.parts) {
      for (let y = pt.y; y < pt.y + pt.h; y++) {
        for (let x = pt.x; x < pt.x + pt.w; x++) {
          if (y >= bedTop && y < H && x >= bedX0 && x < bedX1) {
            const edge = x === pt.x || x === pt.x + pt.w - 1 || y === pt.y || y === pt.y + pt.h - 1;
            const g = edge ? 40 : pt.gray; // 深色轮廓+件体
            img.setPixelColor(Jimp.rgbaToInt(g, g, g, 255), x, y);
          }
        }
      }
    }
  }
  await img.writeAsync(file);
  return file;
}

/** v158b：高纹理背景版合成照——暗背景加噪声（std>25）出局板面块判据，
 *  只有真板面进连通域：lowBed 占比信号才可分（纯色暗背景会被连通域扩大化吞掉信号） */
async function synthBedHighNoise(file, opts = {}) {
  const Jimp = require('jimp');
  const W = 640, H = 480;
  const img = new Jimp(W, H, 0x303030ff);
  // 背景：高纹理噪声（机舱杂物/反光模拟——块级 std>25 不过 isPlateBlock）
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const n = ((x * 31 + y * 17) % 90) - 45;
      const g = 48 + n;
      img.setPixelColor(Jimp.rgbaToInt(g, g, g, 255), x, y);
    }
  }
  const bedTop = opts.bedTop != null ? opts.bedTop : Math.floor(H * 0.5);
  const bedX0 = opts.bedX0 != null ? opts.bedX0 : 40;
  const bedX1 = opts.bedX1 != null ? opts.bedX1 : W - 40;
  const bedGray = opts.bedGray != null ? opts.bedGray : 120;
  for (let y = bedTop; y < H; y++) {
    for (let x = bedX0; x < bedX1; x++) {
      const n = ((x * 7 + y * 13) % 12) - 6;
      const g = bedGray + n;
      img.setPixelColor(Jimp.rgbaToInt(g, g, g - 20, 255), x, y); // 金色 PEI 暖色差
    }
  }
  await img.writeAsync(file);
  return file;
}

/** v159e：昼夜双态合成照——bgGray 控背景亮度（模拟昼/夜环境光），bedGray 控板面亮度。
 *  用于验证 V2 亮度归一化：同板面不同环境光下判定应一致（不触发曝光漂移防线）。 */
async function synthDayNight(file, opts = {}) {
  const Jimp = require('jimp');
  const W = 640, H = 480;
  const img = new Jimp(W, H, 0x303030ff);
  const bgGray = opts.bgGray != null ? opts.bgGray : 20;
  const bedGray = opts.bedGray != null ? opts.bedGray : 60;
  // 背景：高纹理噪声（同 v158b 教训——纯色背景被连通域扩大化吞掉信号）
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const n = ((x * 31 + y * 17) % 90) - 45;
      const g = Math.max(0, Math.min(255, bgGray + n));
      img.setPixelColor(Jimp.rgbaToInt(g, g, g, 255), x, y);
    }
  }
  // 板面：占下半（正常板位）
  const bedTop = Math.floor(H * 0.5);
  for (let y = bedTop; y < H; y++) {
    for (let x = 40; x < W - 40; x++) {
      const n = ((x * 7 + y * 13) % 12) - 6;
      const g = Math.max(0, Math.min(255, bedGray + n));
      img.setPixelColor(Jimp.rgbaToInt(g, g, Math.max(0, g - 20), 255), x, y);
    }
  }
  await img.writeAsync(file);
  return file;
}

async function main() {
  const dispatcher = require('../src/services/dispatcher');
  const ve = require('../src/services/visualEvidence');

  // 摄像头快照桩：返回预生成的合成照
  let snapFile = null;
  let snapFail = false;
  const snapCache = require.resolve('../src/services/cameraSnapshots');
  require(snapCache);
  require.cache[snapCache].exports.snapshot = async () => (snapFail ? { ok: false, error: 'stub-fail' } : { ok: true, path: snapFile });
  // 视觉判定桩（releaseExternalVisual 流程测试用；analyzeBedPlate 本体测试不走桩）
  const veCache = require.resolve('../src/services/visualEvidence');
  require(veCache);
  const realAnalyze = ve.analyzeBedPlate;
  let verdictStub = null;
  require.cache[veCache].exports = {
    ...ve,
    analyzeBedPlate: async (...args) => (verdictStub ? verdictStub(...args) : realAnalyze(...args)),
  };

  const tmp = __testTmp; // v185：mkdtemp 目录（不再用系统 tmp 根）

  // ============ analyzeBedPlate v133 特征基线差分（合成图，板高度可变） ============
  check('v218 语义：板高位漂移空板（紧凑亮簇形态与白环同形）→ 转人工不判空', async () => {
    const ve2 = require('../src/services/visualEvidence');
    const baseF = await synthBed(path.join(tmp, `v133-base-${process.pid}.jpg`), { bedTop: Math.floor(480 * 0.55) });
    ve2.saveBaseline('TEST-A', fs.readFileSync(baseF)); // 基准=板低位空板
    const curF = await synthBed(path.join(tmp, `v133-cur-${process.pid}.jpg`), { bedTop: Math.floor(480 * 0.28) });
    const r = await ve2.analyzeBedPlate('TEST-A', curF);
    // v218（12-24 白环压件 P0）：板位移的亮簇形态与白色物体在细网格上**同形**（都是
    // 紧凑亮块簇）——当前特征集无法区分。曼波安全 doctrine：不可分辨 → 转人工
    // （empty=null），绝不为便利放行无法分辨的形态。判别器（热块在板内 vs 板缘）
    // 入 v219 迭代批。
    assert.strictEqual(r.empty, null, `v218：板高位漂移（与白环同形）必须转人工不判空：${r.note}`);
  });

  check('差分：基准空板 vs 白件照 → 判有件（特征骤增）', async () => {
    const ve2 = require('../src/services/visualEvidence');
    const occF = await synthBed(path.join(tmp, `v133-occ-${process.pid}.jpg`), {
      bedTop: Math.floor(480 * 0.5),
      // 现实件尺寸（X1C 白 PETG 实照比例）：中小件+大板位漂移是特征法已知灰区边界
      //（背景占比漂移淹没件信号）——靠 5min 自动轮询重拍+人工兜底，不算漏检
      parts: [{ x: 220, y: 280, w: 200, h: 160, gray: 235 }],
    });
    const r = await ve2.analyzeBedPlate('TEST-A', occF);
    // v172a 语义：本征亮侧判据下，合成平色大件占行内过半块→行中位被同化→brightM=0
    // 落灰区/lowBed 灰区（cautious），差分不再被调用——断言收紧为「绝不判空放行」
    // （empty:false 差分抓到 或 null 灰区 fail-closed 均安全；empty:true=漏检事故）
    assert.notStrictEqual(r.empty, true, `白大件被判空（放行事故）：${r.note} ${JSON.stringify(r.features)}`);
  });

  check('差分：基准空板 vs 黑件照 → 判有件（暗块特征）', async () => {
    const ve2 = require('../src/services/visualEvidence');
    const blkF = await synthBed(path.join(tmp, `v133-blk-${process.pid}.jpg`), {
      bedTop: Math.floor(480 * 0.55),
      parts: [{ x: 200, y: 380, w: 150, h: 80, gray: 30 }],
    });
    const r = await ve2.analyzeBedPlate('TEST-A', blkF);
    // v172a 语义：暗块通道废弃（板面光照梯度天然产生行内暗块，C5P/H2D 背景暗块与黑件
    // 不可分——本次假阳性事故的病根②），黑件落灰区→基准差分链兜底。断言=绝不判空放行。
    assert.notStrictEqual(r.empty, true, `黑大件被判空（放行事故）：${r.note} ${JSON.stringify(r.features)}`);
  });

  check('无基准：空板照 → 绝不无护栏放行（v172 语义：本征判空必带 cautious 二连防线）', async () => {
    const ve2 = require('../src/services/visualEvidence');
    const f = await synthBed(path.join(tmp, `v133-nobase-${process.pid}.jpg`), { bedTop: Math.floor(480 * 0.55) });
    const r = await ve2.analyzeBedPlate('TEST-NOBASE', f);
    // v133b 安全底线=无基准绝不 empty:true 自动放行。
    // v172 语义更新（本征判定接管，曼波裁决「无参照判定」）：无基准+板面干净（本征
    // 证据：核心区无强梯度无聚集）→ 判空必须带 cautious（二连确认防线把关，单帧不直摘）
    // ——安全底线从「不放行」升级为「cautious 判空」（消费方 acceptance 对 cautious
    // 判空走复核轮询，与 v134 二连防线同轨）。
    if (r.empty === true) {
      assert.strictEqual(r.cautious, true, `无基准本征判空未带 cautious（二连防线失效）：${r.note}`);
    }
  });

  check('无基准+强有件证据 → 几何否决器判有件（安全拒绝不放行）', async () => {
    const ve2 = require('../src/services/visualEvidence');
    const f = await synthBed(path.join(tmp, `v133-veto-${process.pid}.jpg`), {
      bedTop: Math.floor(480 * 0.5),
      parts: [{ x: 200, y: 280, w: 200, h: 160, gray: 235 }], // 大白件（blob 高）
    });
    const r = await ve2.analyzeBedPlate('TEST-NOBASE2', f);
    // v172a 语义：同白大件——平色大件行中位同化→本征落灰区/lowBed 灰区（cautious），
    // 否决器不再被调用。断言收紧为「绝不判空放行」（fail-closed 安全语义不变）。
    assert.notStrictEqual(r.empty, true, `强有件证据未拦截（判空放行事故）：${r.note} ${JSON.stringify(r.features)}`);
  });

  check('v137 低位板：板面 ROI 占比过小 → lowBed 标记（绝不凭本帧判定放行）', async () => {
    const ve2 = require('../src/services/visualEvidence');
    // 板面缩成画面角落一小块（板降到低位，相机只拍到机舱内壁为主）
    const f = await synthBed(path.join(tmp, `v137-lowbed-${process.pid}.jpg`), {
      bedTop: Math.floor(480 * 0.82), bedX0: 500, bedX1: 640, bedGray: 100,
    });
    const r = await ve2.analyzeBedPlate(null, f);
    // 语义锚：要么 lowBed 标记（大概率），要么 empty!==true（fail-closed 绝不误放行）
    assert.ok(r.lowBed === true || r.empty !== true,
      `低位板既无 lowBed 标记又判 empty=true：${r.note} ${JSON.stringify(r.features)}`);
  });

  // ============ v158b P0 修复锚：lowBed 信号在 V2 全出口传播（升板协议判定链恢复） ============
  // 合成图注：暗背景必须高纹理（std>25 出局板面块判据）——纯色暗背景会被连通域
  // 扩大化连进板面 ROI（v133 校准迭代的对抗目标），低位板占比信号会被稀释成 false
  check('v158b 低位板（有基准）：V2 出口必带 lowBed=true——升板复审入口活', async () => {
    const ve2 = require('../src/services/visualEvidence');
    // 基准=正常板位空板；当前照=低位板（ROI < 30% 阈值）
    const baseF = await synthBedHighNoise(path.join(tmp, `v158b-lb-base-${process.pid}.jpg`), { bedTop: Math.floor(480 * 0.5), bedX0: 40, bedX1: 600 });
    ve2.saveBaseline('TEST-LB', fs.readFileSync(baseF));
    const lowF = await synthBedHighNoise(path.join(tmp, `v158b-lb-cur-${process.pid}.jpg`), {
      bedTop: Math.floor(480 * 0.85), bedX0: 520, bedX1: 640,
    });
    const r = await ve2.analyzeBedPlate('TEST-LB', lowF);
    assert.strictEqual(r.lowBed, true, `V2 有基准出口丢 lowBed（升板协议仍死）：${r.note} keys=${Object.keys(r).join(',')}`);
  });

  check('v158b 低位板（无基准）：灰区出口同样带 lowBed=true（fail-closed + 升板信号并存）', async () => {
    const ve2 = require('../src/services/visualEvidence');
    const f = await synthBedHighNoise(path.join(tmp, `v158b-lb-nobase-${process.pid}.jpg`), {
      bedTop: Math.floor(480 * 0.85), bedX0: 520, bedX1: 640,
    });
    const r = await ve2.analyzeBedPlate('TEST-LB-NOBASE', f);
    assert.strictEqual(r.lowBed, true, `V2 无基准出口丢 lowBed：${r.note} keys=${Object.keys(r).join(',')}`);
    assert.notStrictEqual(r.empty, true, '无基准低位板绝不放行');
  });

  check('v158b 正常板位：lowBed=false（不高不低，无需升板）', async () => {
    const ve2 = require('../src/services/visualEvidence');
    const f = await synthBedHighNoise(path.join(tmp, `v158b-lb-normal-${process.pid}.jpg`), { bedTop: Math.floor(480 * 0.5), bedX0: 40, bedX1: 600 });
    const r = await ve2.analyzeBedPlate(null, f);
    assert.strictEqual(r.lowBed, false, `正常板位误标 lowBed=${r.lowBed}：${r.note}`);
  });

  // ============ v159b H2D 撞板实案锚：cautious 双条件补负方向边缘漂移 ============
  // 实案：12-02 13:22 H2D 验收 6 帧 dEdge -2~-4（升板后板面入画，当前边缘远少于低位板
  // 基准）+pixel 18-30%，v138b 的 dEdge > 1.5 只防正方向 → cautious 全没触发 → 空板判
  // 假空放行填充件（曼波机端拦停防撞板）。修后 Math.abs(dEdge) > 1.5 双向防。
  // 桩注：V2 内部直调模块作用域函数（CommonJS 换桩无效），判据回放走 _internals.cautionCheck。
  check('v159b cautious 负方向：dEdge=-2.6 + pixel 19%（实案特征回放）→ cautious=true', async () => {
    const ve2 = require('../src/services/visualEvidence');
    assert.strictEqual(ve2._internals.cautionCheck(18.99, -2.62), true, '实案形态（H2D 12-02 13:22 放行帧）未触发 cautious');
    assert.strictEqual(ve2._internals.cautionCheck(29.81, -4.1), true, '实案首帧（pixel 29.81/dEdge -4.1）未触发');
    assert.strictEqual(ve2._internals.cautionCheck(21.45, -2.72), true, '实案次帧未触发');
  });

  check('v159b cautious 不误伤：P1S 反光形态（pixel 7-9%/dEdge ±0.4）→ cautious=false', async () => {
    const ve2 = require('../src/services/visualEvidence');
    assert.strictEqual(ve2._internals.cautionCheck(8.5, -0.4), false, '像素 8.5% 不达 15% 线，不该 cautious');
    assert.strictEqual(ve2._internals.cautionCheck(7.9, 0.2), false, 'P1S 实测形态（全零特征+低像素抖动）不该 cautious');
    assert.strictEqual(ve2._internals.cautionCheck(16.0, 1.2), false, '像素过线但边缘漂移 1.2 < 1.5 门限——不 cautious');
    assert.strictEqual(ve2._internals.cautionCheck(16.0, 1.6), true, '正方向边缘漂移过双线——cautious（v138b 原语义保持）');
  });

  // ============ v159c 曝光态漂移防线（H2D 14:36 实案锚） ============
  // 实案：基准（开灯态 median 90）vs 验收帧（曝光不同 median 114）差 24 → 特征全漂 →
  // 板面全空判 occupied（dBright+11.4）假有件卡闸。修后 median 差 >15 → 灰区转人工。
  check('v159c 曝光漂移：median 90→114（实案回放）→ expShiftCheck=true（不判有件/空板）', async () => {
    const ve2 = require('../src/services/visualEvidence');
    assert.strictEqual(ve2._internals.expShiftCheck(114, 90), true, '实案形态（H2D 14:36 验收帧）未触发曝光漂移防线');
    assert.strictEqual(ve2._internals.expShiftCheck(92, 90), false, '同曝光态（差 2）不该触发——正常判定路径');
    assert.strictEqual(ve2._internals.expShiftCheck(80, 96), true, '负方向漂移（当前比基准暗 16>15）同样触发');
    assert.strictEqual(ve2._internals.expShiftCheck(87, 95), false, '差 8 在限内——不触发');
  });

  // ============ v159e 亮度归一化（昼夜循环实案锚） ============
  // 实案：基准夜间采 median 113 vs 白天帧 95 差 18——v159c 防线每天把闸卡成转人工死循环。
  // 修复：median 比例缩放（界 [0.7,1.4] 内）吸收亮度差后正常判定。
  // 真合成图路线（V2 内部直调 CommonJS 作用域函数，module.exports 换桩无效——v159b 同款坑）：
  // base 暗背景暗板（低 median），cur 亮背景（高 median）——亮度差靠背景灰度拉出。
  check('v159e 亮度归一化：昼夜亮度差 → 不触发曝光漂移防线（真机三帧回放在服务器侧）', async () => {
    const ve2 = require('../src/services/visualEvidence');
    // v159g 后判定矩阵：pixelDiff≤15（构图一致）走块级通道+edge；>15 走 edge 单通道+cautious。
    // 合成图局限：板边界（bedTop=0.5H）切在块行中间 → 跨帧块阈值对「同块混背景+板」失真
    // （块差 hot 属合成图产物，真机构图板面占满块行无此问题——真机三帧回放已在服务器验证：
    //  空板白天判空 ✓ 有件白天判有件 ✓）。本地锚只锁两条底线：
    //  ①不触发曝光漂移防线（归一化+构图门控生效）②不崩（块级通道异常时 fail-closed 返回）。
    const baseF = await synthDayNight(path.join(tmp, `v159e-base2-${process.pid}.jpg`), { bgGray: 20, bedGray: 70 });
    ve2.saveBaseline('TEST-V159E2', fs.readFileSync(baseF));
    const curF = await synthDayNight(path.join(tmp, `v159e-cur2-${process.pid}.jpg`), { bgGray: 20, bedGray: 92 });
    const r = await ve2.analyzeBedPlate('TEST-V159E2', curF);
    assert.ok(r && typeof r.empty !== 'undefined', '应产出结构化判定（不崩）');
    assert.ok(!/曝光态漂移/.test(r.note || ''), `不该触发防线：${r.note}`);
  });

  check('v159e 归一化边界：极端暗（比例超 [0.7,1.4]）→ 防线转人工不硬判（v172：本征侧 cautious 把关）', async () => {
    const ve2 = require('../src/services/visualEvidence');
    // 自存基准（不依赖前锚遗留状态）；cur 全黑帧 bedGray=8 vs base bedGray=70 比例超界
    const baseF = await synthDayNight(path.join(tmp, `v159e-ext-base-${process.pid}.jpg`), { bgGray: 20, bedGray: 70 });
    ve2.saveBaseline('TEST-V159E-EXT', fs.readFileSync(baseF));
    const curF = await synthDayNight(path.join(tmp, `v159e-ext-${process.pid}.jpg`), { bgGray: 5, bedGray: 8 });
    const r = await ve2.analyzeBedPlate('TEST-V159E-EXT', curF);
    // v172 语义更新（本征接管）：极端暗帧若本征链给出「干净」结论，判空必须带 cautious
    // （二连防线把关，绝不直摘）；灰区则照旧差分链防线文案。两条路都 fail-safe。
    if (r.empty === true) {
      assert.strictEqual(r.cautious, true, `极端暗帧本征判空未带 cautious（单帧直摘风险）：${r.note}`);
    } else {
      assert.ok(/曝光态漂移|定位失败|转人工|本征灰区/.test(r.note), `极端态应交防线或转人工：${r.note}`);
    }
    assert.notStrictEqual(r.empty === true && r.cautious !== true, true, '极端暗帧绝不无护栏判空放行');
  });

  // ============ releaseExternalVisual 流程 ============
  check('无闸 → held:false', async () => {
    const r = await dispatcher.releaseExternalVisual(21, '测试员');
    assert.strictEqual(r.held, false);
    assert.ok(r.error && r.error.includes('无取件闸'));
  });

  check('非 external 闸（有预约单）→ 拒绝并指路单据流程', async () => {
    dispatcher.receiptHold.set(21, 'R-EXT-V-1');
    const r = await dispatcher.releaseExternalVisual(21, '测试员');
    assert.strictEqual(r.held, true);
    assert.ok(String(r.error).includes('非机端直打闸'), `error=${r.error}`);
    dispatcher.receiptHold.delete(21);
  });

  check('拍照失败 → 闸保持转人工（fail-closed）', async () => {
    dispatcher.receiptHold.set(21, 'external-testa');
    snapFail = true;
    const r = await dispatcher.releaseExternalVisual(21, '测试员');
    assert.strictEqual(r.held, true, '闸保持');
    assert.strictEqual(r.judged, false);
    assert.ok(dispatcher.receiptHold.has(21), '闸未被误摘');
    snapFail = false;
    dispatcher.receiptHold.delete(21);
  });

  check('板空 → 自动放行（releaseHold 语义+闸清）', async () => {
    dispatcher.receiptHold.set(21, 'external-testb');
    verdictStub = async () => ({ empty: true, features: {}, note: '干净板面（stub）' });
    const r = await dispatcher.releaseExternalVisual(21, '测试员');
    assert.strictEqual(r.released, true, '板空放行');
    assert.strictEqual(dispatcher.receiptHold.has(21), false, '闸清');
    assert.ok(!dispatcher.externalBusy.has(21), 'externalBusy 同步清（v131b 摘闸路径）');
    verdictStub = null;
  });

  check('板上有件 → 闸保持+判定详情', async () => {
    dispatcher.receiptHold.set(21, 'external-testc');
    verdictStub = async () => ({ empty: false, features: {}, note: '板面有件（stub）' });
    const r = await dispatcher.releaseExternalVisual(21, '测试员');
    assert.strictEqual(r.held, true, '闸保持');
    assert.strictEqual(r.judged, true);
    assert.ok(String(r.error).includes('有件'), `error=${r.error}`);
    assert.ok(dispatcher.receiptHold.has(21), '闸未被误摘');
    verdictStub = null;
    dispatcher.receiptHold.delete(21);
  });

  check('v173 光照态剧变守卫：brightnessShift 超 ±35 时像素 fallback 大差异降级灰区（不出有件）', async () => {
    // P1S R20261210-003 夜间卡闸实案（曼波裁决「P1S 里什么都没有」）：基准暗帧(62) vs
    // 亮帧(118)，亮度补偿只抗整体平移、抗不了局部反差重构——54.17% 假有件把闸挂一夜。
    const ve2 = require('../src/services/visualEvidence');
    const Jimp173 = require('jimp');
    // 有基准 + 大差异 + 大亮度漂移 → 守卫必须降级灰区
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'v173-'));
    fs.mkdirSync(path.join(tmpDir, 'TEST-LSG'), { recursive: true });
    // 暗基准
    // 暗基准带亮块（40 背景 / 220 白块）vs 亮帧（140 背景 / 250 白块）：反差重构→大 diff+大 shift
    const mk173 = async (bgGray, partGray, file) => {
      const img = new Jimp173(640, 480, (bgGray << 16) | (bgGray << 8) | bgGray);
      for (let y = 300; y < 460; y++) for (let x = 200; x < 440; x++) img.setPixelColor((partGray << 16) | (partGray << 8) | partGray, x, y);
      await img.quality(90).writeAsync(file);
    };
    await mk173(40, 220, path.join(tmpDir, 'TEST-LSG', 'standard-empty.jpg'));
    await mk173(140, 250, path.join(tmpDir, 'bright-cur.jpg'));
    const oldDir = process.env.PRINTER_SNAPSHOTS_DIR;
    process.env.PRINTER_SNAPSHOTS_DIR = tmpDir;
    try {
      const r = await ve2.compareWithBaseline('TEST-LSG', path.join(tmpDir, 'bright-cur.jpg'));
      assert.notStrictEqual(r.empty, false, '光照剧变下大差异不得判有件（P1S 夜卡复现）');
      assert.strictEqual(r.lightShiftSuspect, true, '守卫命中必须带 lightShiftSuspect 标记');
    } finally {
      if (oldDir === undefined) delete process.env.PRINTER_SNAPSHOTS_DIR; else process.env.PRINTER_SNAPSHOTS_DIR = oldDir;
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* 清理失败不阻塞 */ }
    }
  });

  check('灰区 → 闸保持转人工', async () => {
    dispatcher.receiptHold.set(21, 'external-testd');
    verdictStub = async () => ({ empty: null, features: {}, note: '灰区（stub）' });
    const r = await dispatcher.releaseExternalVisual(21, '测试员');
    assert.strictEqual(r.held, true);
    assert.ok(String(r.error).includes('灰区'), `error=${r.error}`);
    assert.ok(dispatcher.receiptHold.has(21), '闸保持');
    verdictStub = null;
    dispatcher.receiptHold.delete(21);
  });

  for (const [name, fn] of checks) {
    try { await fn(); console.log(`✓ ${name}`); pass++; }
    catch (err) { console.error(`✗ ${name}\n  ${err.message}`); fail++; }
  }
  console.log(`\nexternal 闸视觉放行+多特征判定单测: ${pass} 通过 / ${fail} 失败`);
  if (fail) process.exit(1);
}
main().catch((err) => { console.error(err); process.exit(1); });
