# 视觉判定回归帧库（v180 轮 1 · 曼波令「结构发散落地并迭代 ≥5 轮，治今天能用明天用不了」）

## 目录结构
```
test/fixtures/replay/
  labels.json               # 帧真值标注（回放验证器的唯一权威）
  <机名>/                   # 与生产 snapshots/<机名> 同名
    *.jpg                   # 实案帧（文件名带场景 tag+来源 epoch）
    standard-empty.jpg      # 该机基准帧（差分通道依赖——回放器注入基准）
```

## labels.json 契约
```json
{
  "<机名>/<帧文件名>": {
    "expect": "empty" | "occupied" | "gray",
    "note": "场景描述+来源实案（evt/DEVLOG 锚）",
    "scene": "透光|残痕|暗件|升板|基准|正常|...",
    "addedRound": 1
  }
}
```
- `expect` = 物理真相（人工目视/现场确认/实案定标），不是「当前判定输出」
- 回放器输出 per-帧判定 verdict vs expect 的矩阵——FAIL 行=待修复项，PASS 行=回归锚
- **任何判定链改动必须全帧库回放：新实案帧从 FAIL 修到 PASS，且既有 PASS 行零回归**

## 种子帧来源
- test/fixtures/intrinsic/ 18 张（v172 定标集，labels 从 visual-intrinsic-test 断言提取）
- 2026-12-13 H2D 玻璃透光实案 4 帧（板空真相：曼波现场确认+目视仲裁——当前判定假有件，轮 2 修复目标）
- 2026-12-13 P1S 白件实案帧（判有件正确——occupied 回归锚）

## 纪律
- 新实案帧必须当轮入库打标（v159g/v171 定标脚本零沉淀的教训——结论不能只活在 DEVLOG 文字里）
- 帧库文件进 git（小图 jpg 可接受；基准帧同）
