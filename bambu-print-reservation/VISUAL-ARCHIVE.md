# 视频流监听归档 · 交付说明（板面视觉架构协作者版）

> 交付物：六机打印全程视频流归档（高质量打印窗口 + 全程延时），存 NAS，供板面视觉模型训练/分析。
> 系统：bambu-print-reservation（:3001）v181+；NAS：qianli-NAS（192.168.31.153）。
> 上线日期：2026-12-14 起（历史快照序列另见 §6）。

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
