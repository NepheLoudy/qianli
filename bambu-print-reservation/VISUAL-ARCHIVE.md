# 视频流监听归档 · 交付说明（板面视觉架构协作者版）

> 交付物：六机打印全程视频流归档（高质量打印窗口 + 全程延时），存 NAS，供板面视觉模型训练/分析。
> 系统：bambu-print-reservation（:3001）v181+；NAS：qianli-NAS（192.168.31.153）。
> 上线日期：2026-12-14 起（历史快照序列另见 §6）。
> ⚠️ **现状（2026-12-27 v224 起）：录像功能全面暂停**——生产 `VISUAL_ARCHIVE_ENABLED=0`，素材保留不删；本文 NAS 结构/两档语义/帧流特性仍为历史数据取用口径，恢复录像前以 DEVLOG 为准。

## 0. 监听渠道与文件路径全集（v181.1 交接补充）

### 0.1 监听渠道（系统侧如何采集六机画面）

| 机 | 通道 | 采集方式（recorder 实际连接串） |
| --- | --- | --- |
| H2D / X1C | RTSPS 322 直连 | `ffmpeg -rtsp_transport tcp -i rtsps://bblp:<accessCode>@<主机>:322/streaming/live/1`（accessCode 在服务器 `.env` 的 `PRINTER_ACCESS_CODES`） |
| P1S / A1mini | 6000 TLS JPEG 流 → **本地代理** | `ffmpeg -f mjpeg -framerate F -headers "X-API-Token: <TOKEN>\r\n" -i http://127.0.0.1:3001/api/printers/<id>/camera/mjpeg`（F 帧率自校准，Bambu 起步 0.5） |
| 闪铸 A5P / C5P | 8080 MJPEG → **本地代理** | 同上（代理端点内部处理 streamCtrl 开关流） |

- **本地代理端点**：`GET /api/printers/:id/camera/mjpeg`（需 `X-API-Token` 头，server 内部闭环）——统一认证/协议差异/闪铸 streamCtrl，recorder 只吃 localhost。
- **灯策略**：全程**不开灯**（灯常闭政策与视觉判定链共存）——空闲段自然光/夜间近黑帧属正常；打印态机器自带照明，`print` 档可见。
- **NAS 通道**：`qianli@192.168.31.153:2222`（SSH，密钥免密——服务器与本机均已配）。**密码不使用**（台账密码链已断，公钥是唯一且够用的通道）。

### 0.2 文件路径全集

| 位置 | 路径 | 内容 |
| --- | --- | --- |
| **NAS（权威归档）** | `qianli@31.153:/mnt/nas_data/visual-archive/<机名>/<日期>/<HH-MM>_<档位>.mp4` | 全部录像段（10min 分段） |
| 服务器缓冲 | 服务器 `C:/qianli/visual-buffer/<机名>/<日期>/*.mp4`（推完 NAS 即删）+ `index.jsonl` | 录像暂存+推送状态+打印事件（print-start/print-end） |
| 服务器快照（历史单帧） | 服务器 `C:/home/qianli/bambu-data/snapshots/<机名>/*.jpg`（accept/watch/recheck/inspect 等 tag） | 2026-11-23 起约 6000+ 帧 |
| 判定特征档案 | 服务器 `.../snapshots/_samples/<机名>.features.jsonl` | 3500+ 条（特征+verdict） |
| 判定回归帧库 | 仓库 `test/fixtures/replay/`（labels.json=人工真值权威）+ 回放器 `test/visual-replay-test.js` | 19 帧人工标注+六机基准帧 |
| 判定代码 | `src/services/visualEvidence.js`（判定主链）/ `visualIntrinsic.js`（本征）/ `dispatch/visual-chain.js`（拍照链+守卫）/ `visualRecorder.js`（录像） | — |
| 关键配置 | 服务器 `.env`：`VISUAL_ARCHIVE_ENABLED/VISUAL_BUFFER_DIR/VISUAL_NAS_*/VISUAL_MAX_FFMPEG`（录像）+ `VISUAL_INTRINSIC_ROWS_*/COLS_*/EMPTY_TRUST_*/VISUAL_LOWBED_ROI_*`（per-机型判定参数） | .env.example 有全键说明 |

### 0.3 快速上手（协作者三步）

1. **拉录像**：`scp -P 2222 -r qianli@192.168.31.153:/mnt/nas_data/visual-archive/<机名>/<日期> .`（免密已配的机器直接用；首次配密钥找曼波）
2. **对齐打印窗口**：`GET /api/printers/visual-archive/segments`（X-API-Token）或单据 history（「开始打印 →机名」轨迹时刻）
3. **帧真值锚点**：`test/fixtures/replay/labels.json`（19 帧人工标注）+ §6 历史快照序列

## 1. NAS 目录结构

```
qianli@192.168.31.153（SSH 端口 2222，密钥免密已配）
/mnt/nas_data/visual-archive/
  <机名>/                    # 与系统内机名一致（H2D / X1C / P1S / A1mini / 闪铸A5P / 闪铸C5P）
    <YYYY-MM-DD>/
      <HH-MM>_print.mp4      # 打印窗口段（高质量：RTSP 机=原生码流 copy，MJPEG 机=CRF20 原生帧率）
      <HH-MM>_timelapse.mp4  # 空闲延时段（4fps CRF28）
```

- 分段：每 10 分钟一段（`-segment_time 600`），段内时间连续；跨段按文件名时间顺序拼接。
- 机名对照：`闪铸A5P`=Flashforge AD5M Pro、`闪铸C5P`=Creator 5 Pro；拓竹四机名即型号。
- 保留策略：当前全量保留（NAS 19T 可用）；如需清理按目录日期自删即可。

## 2. 两档录制语义（重要——分析时选对段）

| 档位 | 触发 | 质量 | 用途 |
| --- | --- | --- | --- |
| `print` | 该机处于系统打印任务中（含任务结束后 +30min 收尾窗） | 原生码流/CRF20 原生帧率 | 打印过程逐层分析、缺陷帧提取、首末层研究 |
| `timelapse` | 非打印时段 | 4fps CRF28 | 取件行为、板面占用时序、昼夜光照变化 |

**「打印前后 30min」**：打印开始前 30min 由 timelapse 段覆盖；结束后 30min 系统自动保持 `print` 档再切回——即每个任务的高质量窗口 = 任务时长 + 30min，前 30min 查 timelapse。

## 3. 帧流特性（按机型，影响训练采样）

| 机 | 通道 | print 档 | 备注 |
| --- | --- | --- | --- |
| H2D / X1C | RTSPS 322（原生码流 copy） | 相机原生帧率/分辨率 | 画面含玻璃门透光背景（上部 ~40%，H2D）——训练时建议掩码 |
| P1S / A1mini | 本地 MJPEG 代理转编码 | 代理流原生帧率 | A1mini 原生流较慢（~0.5fps）；P1S 板面只露底部（视角见 §7） |
| 闪铸 A5P / C5P | 本地 MJPEG 代理转编码 | 同上 | C5P 板面 ROI 占比 <30%（视角常态） |

- **光照**：灯常闭策略——空闲段自然光（夜间近黑帧属正常）；打印态机器自带照明，print 档可见。
- **已知视角盲区**：X1C 板深部（相机只露底边 ~18%）物理不可判——该区域无视觉真相，模型训练勿用 X1C 帧下「板面全空」结论。

## 4. 打印任务窗口索引

```
<服务器 3001> GET /api/printers/visual-archive/segments   # 需 X-API-Token 头
→ { segments: [...尾部200条 {ts,printer,file,segment,pushed}], buffer: {...}, nas: {...} }
```

- 系统单据侧另有权威窗口：`GET /api/reservations`（history 轨迹含「开始打印 →机名」与「已完成」时刻）——按单对齐录像段的权威锚点。
- 精确对齐示例：取单 R20261213-001 的开始打印时刻 t0 → `print` 段中 [t0-ε, t0+duration] 即该任务全程。

## 5. 本地合成延时视频（ffmpeg，可选）

段文件已是 mp4，可直接读；如需跨段拼接或变速：

```bash
# 拼接同机同日多段（顺序）
cat concat.txt   # 每行 file 'path.mp4'
ffmpeg -f concat -safe 0 -i concat.txt -c copy out.mp4
# timelapse 段加速（4fps→视觉 8x）
ffmpeg -i in.mp4 -vf "setpts=0.125*PTS" out.mp4
```

## 6. 历史快照序列（视频化之前的帧档案）

- 2026-11-23 起的单帧快照序列：NAS 未含——在服务器 `/c/home/qianli/bambu-data/snapshots/<机名>/`（accept/watch/recheck/inspect 等 tag，约 6000+ 帧）与 `_samples/*.features.jsonl`（3500+ 条判定特征+verdict）。
- 判定回归帧库（含人工真值标注 19 帧）：仓库 `test/fixtures/replay/`（labels.json 为真值权威）。

## 7. 六机视角档案（训练数据可用性速查）

| 机 | 板面可见度 | 已知坑 |
| --- | --- | --- |
| A1mini | 最佳（板面占 60%） | 开灯曝光炸白（>205） |
| H2D | 板面全露 | 玻璃门透光（上部 40% 背景动态）；FAILED 挂态 |
| A5P | 好 | 8080 流偶发 EOF（间歇） |
| C5P | 中（色偏蓝紫，ROI<30%） | lowBed 视角常态 |
| X1C | **只露底边 ~18%** | 板深部物理不可判；背光/贴纸反光带 |
| P1S | 只露底边 ~25% | 暗板暗件（判空走差分）；暗基准历史 |

## 8. 联系与变更

- 系统：bambu-print-reservation（qianli 仓）。录像链路代码 `src/services/visualRecorder.js`。
- 目录/帧率/保留策略变更由系统侧统一调整——NAS 侧请勿手工移动文件（索引按路径扫描）。
