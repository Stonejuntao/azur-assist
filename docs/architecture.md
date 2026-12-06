# 架构说明

## 一句话

App 负责「看」和「动」，大脑负责「想」。

```
┌──────────────┐   /frame.jpg 抓到的帧     ┌──────────────┐
│  悬浮 App     │ ───────────────────────▶ │   视觉大脑    │
│ com.dsh.azur │   /tap 点击坐标            │ brain.py     │
│  :8520       │ ◀─────────────────────── │  :8521       │
└──────┬───────┘                          └──────────────┘
       │
       ├─ MediaProjection → VirtualDisplay → ImageReader → JPEG 缓存
       └─ AccessibilityService.dispatchGesture(x, y)
```

## 端口

| 端口 | 谁开 | 用途 |
|---|---|---|
| 8520 | App | `GET /frame.jpg` 当前帧（优先投影缓存，退回无障碍截图）<br>`GET /screen` 分辨率 / 抓帧尺寸 / 帧率 / 前台包名<br>`POST /tap {"x","y"}` 点一下 |
| 8521 | 大脑 | `POST /start {"routine":"battle\|story"}`<br>`POST /stop`<br>`GET /status` 状态、页面、统计、最近日志 |

都只绑 `127.0.0.1`。App 需要 `usesCleartextTraffic`，否则 Android 9+ 会拒绝明文 HTTP。

## 坐标系

- 大脑拿到的帧可能被缩放（投影默认宽 1280）；
- `/screen` 同时返回真实分辨率 `w/h` 和帧尺寸 `pw/ph`；
- 大脑把 OCR 框坐标乘 `w/pw` 换回真实屏幕坐标再点击；
- 战斗按钮用相对比例（0–1），App 按真实分辨率换算。

## 状态机

```python
def classify(ocr_items, frame):
    if '开始游戏' in texts:            return 'launcher'
    if '再次挑战' in texts or '挑战成功' in texts: return 'result'
    if '领取' in texts or '确定' in texts:         return 'popup'
    if '星轨旅录' in texts:            return 'menu'
    if '编队' in texts or 'UID:' in texts:         return 'world'
    return 'unknown'
```

动作表见 README。`BattleRoutine` 在 `result` 页点「再次挑战」，在 `popup` 点「领取」，
其他状态按 普攻→技能→大招→闪避 的节奏输出。

## 抓帧细节

- `MediaProjection` 拿 `VirtualDisplay`，尺寸限制到宽 ≤1280；
- 屏幕旋转时按新宽高重建（每 800ms 检查一次）；
- 每帧 `ImageReader` → `Bitmap` → JPEG（质量 68，最多约 14fps）存入内存；
- 大脑每帧只跑一次 OCR，多个关键词复用结果。

## 安全边界

- 只读屏幕、只点坐标，不读写游戏数据包；
- 每次点击前检查前台包名是不是 `com.manjuu.promilia.cloud`，不是就停；
- 本地接口无鉴权，属于「同机可信」模型，不要在共享设备上使用。

## 分辨率与版本适配

- `find_template` 在 0.5–1.5 之间逐档缩放模板，取最高相似度，所以同一张按钮图能适配不同分辨率；
- 战斗按钮不写死坐标：用「普攻」图标做锚点，按 `height/1133` 等比缩放偏移量
  （`CLUSTER_OFFSETS`：技能 -196/-91、大招 +233/+11、闪避 +25/+249），推算整套按钮；
- 认游戏包名用子串匹配（`promilia` / `manjuu` / `azurpromilia`），云版、完整版、国际版都覆盖，
  可用 `AZUR_PKGS` 环境变量补充；
- App 的悬浮面板用 dp 布局，点击坐标按当前真实分辨率换算，横竖屏切换时投影自动重建。

## 模板与匹配顺序

战斗按钮用独立的小图模板（`brain/templates/*.png`），运行时只在右下角 ROI 里找：

1. 先找 `attack.png`（全尺度 0.5–1.5），拿到锚点和缩放；
2. 其余按钮在锚点缩放 ±0.15 的窗口里找，命中就用命中的位置；
3. 没命中的用锚点加固定偏移推算（`CLUSTER_OFFSETS`）；
4. 还没有就用相对比例兜底。

加一个新按钮：截一张游戏画面，`python3 tools/crop_template.py 图名 名字 中心x 中心y 边长`。
