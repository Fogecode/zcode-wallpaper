# ZCode 壁纸

给 ZCode 桌面端加一层壁纸背景 + 毛玻璃面板。**不修改 ZCode 安装目录里的任何文件**，靠 Chrome DevTools Protocol 往渲染进程注入 CSS。

> 本目录的 `preview/` 是本机实测截图，背景含 Wallpaper Engine 工坊壁纸画面（版权归各壁纸作者），
> **不随仓库分发**；如果要给仓库配图，请自己换成本地授权或生成的图。

> 参考思路：[t3code-wallpaper](https://github.com/Sunwood-ai-labs/t3code-wallpaper)、[codex-background-lite](https://github.com/killosky/codex-background-lite)（仅参考注入思路，未复制其代码）。
> ZCode 比它们好注——它的 `html/body/#root` 本来就是透明的（给 Electron acrylic 透出来）。

---

## 为什么能做

ZCode 源码（`zai-org/ZCode`，开源）里写得很明白：

```css
/* packages/ui/src/styles.css */
/* 磨砂玻璃效果：html/body 需要透明背景，让 Electron vibrancy 透出来 */
html, body, #root { background: transparent !important; }
```

主进程用的是：

```js
vibrancy: "under-window"
backgroundMaterial: "acrylic"
```

也就是说窗口底下本来就垫着一层透明/模糊层。我们只要把壁纸层放进 `z-index:-1`，再让面板颜色半透明，就成了。

---

## 用法一：DevTools 里快速验证（不重启）

1. ZCode 里按 `Ctrl+Shift+I`（或 `F12`）打开开发者工具
2. Console 里粘贴 `paste-console.js` 的**全部内容**，回车
3. 立刻看到效果；撤销执行 `window.__zwRemove()`

这版只能用 URL / data URL 当壁纸（Console 读不到本地文件），默认给的是内置渐变，用来**验证配色和透明度**够用。

---

## 用法二：完整版（本地图片/视频，带自动恢复）

### 1. 配置

编辑 `config.json`：

| 键 | 说明 |
|---|---|
| `wallpaper` | 壁纸路径。支持 `jpg/png/webp/gif/avif` 和 `mp4/webm`；留空用渐变 |
| `veil` | 遮罩浓度 0–100。越高字越清楚、壁纸越淡（默认 58） |
| `panelOpacity` | 面板不透明度 0–100。越低越透出壁纸（默认 86） |
| `blur` | 壁纸自身模糊像素（默认 0） |
| `dim` | 壁纸亮度 10–200，100 为原亮度（默认 100） |
| `accentLight` | 浅色底强调色（默认 `#7c3aed` 紫罗兰） |
| `accentDark` | 暗色底强调色（默认 `#a78bfa` 亮紫） |
| `cdpPort` | 调试端口（默认 9222） |

**三档预设**（挑一组填进 `veil` / `panelOpacity`）：

| 风格 | veil | panelOpacity | 观感 |
|---|---|---|---|
| 含蓄 | 26 | 60 | 壁纸若隐若现，文字最稳 |
| **平衡（默认）** | 14 | 42 | 壁纸清楚可见，文字仍好读 |
| 张扬 | 6 | 30 | 壁纸当主角，适合暗色 + 亮图 |

**强调色**默认是「哥特小黑猫的紫罗兰」——浅色底 `#7c3aed`、暗色底 `#a78bfa`（暗色亮一档，深底上才够清楚）。作用范围：按钮、链接、输入框焦点环、拖拽把手。想换回 ZCode 原生的天蓝，两个值都填 `#38bdf8`。

### 2. 启动

双击 `launch.bat`。

它会：
1. 检查 ZCode 是否在跑（在跑就提示你先退出）
2. 用 `--remote-debugging-port=9222` 启动 ZCode
3. 等端口就绪
4. 调用 `inject.mjs --watch` 注入

**ZCode 是单实例应用**，必须先完全退出再运行（否则新参数会被旧实例吞掉）。

### 3. 手动方式

```bat
:: 先退出 ZCode（路径换成你的 ZCode.exe）
start "" "C:\Path\To\ZCode\ZCode.exe" --remote-debugging-port=9222
:: 等窗口出来
node inject.mjs --port 9222 --watch
```

`--watch` 会常驻，页面刷新/跳转后自动重新注入。不加就只注入一次。

---

## 用 Wallpaper Engine 的壁纸库

和 dsh 那个插件一样，直接读本机工坊壁纸（只读 `project.json`，几百个也是秒扫）。

**列出壁纸**

```bat
node inject.mjs --list
node inject.mjs --list 大肥鱼      :: 关键词过滤（匹配标题或 ID）
```

标记含义：

| 标记 | 含义 |
|---|---|
| `✓原片` | 视频壁纸，**原片直放**，效果和 WE 一样 |
| `✓实时` | 场景壁纸，WebWallGL 引擎实时渲染（图层/粒子/效果），不是预览图 |
| `≈近似` | 图片壁纸，用它自带的 `preview.jpg` |
| 不显示 | 网页 / 应用类壁纸，不支持 |

**选中使用**

把 `config.json` 的 `wallpaper` 改成 `"we:<ID>"`：

```json
{ "wallpaper": "we:3790716675" }
```

Steam 装在非常见位置时补 `weRoot`：

```json
{ "weRoot": "F:\\Steam\\steamapps\\workshop\\content\\431960" }
```

> 本机实测：262 个项目中 **73 个可原片直放 / 184 个近似可用 / 5 个不支持**。

---

## 开机自启（可选）

双击 `install-autostart.bat` → 在启动文件夹建一个**最小化**快捷方式（指向 `autostart.bat`）。

登录后它会：
- 端口已开 → 只注入
- ZCode 在跑但没端口 → **静默重启**它（自启场景不弹窗）
- ZCode 没跑 → 带端口启动 + 注入

卸载：双击 `uninstall-autostart.bat`。

> 自启只负责壁纸，不会自动打开面板。要面板也自启，把 `面板.bat` 也拖一份快捷方式进启动文件夹。

## 图形面板（推荐日常使用）

双击 `面板.bat` → 自动打开 `http://127.0.0.1:8892/`

```
┌──────────────────────────────────────┬──────────────┐
│ 搜索框                   262 个壁纸  │  遮罩浓度 25 │
│ ┌────┐ ┌────┐ ┌────┐ ┌────┐         │  ──●─────    │
│ │缩略│ │缩略│ │缩略│ │缩略│  壁纸库 │  面板透明 58 │
│ └────┘ └────┘ └────┘ └────┘         │  ────●───    │
│ ┌────┐ ┌────┐ ┌────┐ ┌────┐         │  帧率上限 30 │
│ │缩略│ │缩略│ │缩略│ │缩略│         │  ──●─────    │
│ └────┘ └────┘ └────┘ └────┘         │  模式 [自动] │
│                                      │  [ 应用 ]    │
└──────────────────────────────────────┴──────────────┘
```

- 缩略图来自各项目的 `preview.jpg` / `.gif`
- 点一张 → 调滑块 → 点「应用」，壁纸 1 秒内切换
- 「移除壁纸」= 关掉注入器

## scene 壁纸实时渲染（可选）

`scene` 类壁纸**可以真正渲染出来**（图层 / 粒子 / 效果 / 骨骼），不是预览图。

- 引擎：`webwallgl@3.0.2`（MIT，npm 公开包，dsh 壁纸插件用的同一个）
- 实现：`inject-scene.mjs` —— 起本地资源服务，通过 CDP 把 canvas + 引擎注入 ZCode 渲染进程
- 自动判断：`config.json` 的 `mode: "auto"` 时，scene 项目自动走实时渲染，视频/图片走 CSS 层
- 可调：`sceneFps`（默认 30，越高越耗电/越吃性能）

> 如果不想用实时渲染，把 `mode` 改成 `"css"`，scene 会退回静态预览图。

---

## 真机首次接入（推荐流程）

1. 填 `config.json` 的 `wallpaper`
2. **完全退出 ZCode**（托盘图标也要退；任务管理器确认没有 `ZCode.exe`）
3. 双击 `launch.bat`
4. 看效果。如果某块面板还是实心的：
   - 双击 `诊断.bat` —— 它会自动注入一次，并列出「面积够大、背景仍完全不透明」的元素（tag / class / 背景色 / 占屏比）
   - 同时截图到 `preview\probe.png`，肉眼一看就知道是哪块
   - 对着 class 里的名字，在 `inject.mjs` 的 `lightVars` / `darkVars` 补一条同名变量覆盖即可

> 诊断脚本输出的 `cls` 字段里如果出现 `bg-xxx` 这种 Tailwind 类，对应变量一般就是 `--color-xxx`。

---

## 文件说明

| 文件 | 作用 |
|---|---|
| `config.json` | 壁纸路径与外观参数 |
| `start.mjs` | 统一入口：按 `mode` 自动选实时渲染或 CSS 层（launch.bat 调它） |
| `inject.mjs` | CSS 层注入器（视频/图片/渐变，零依赖） |
| `inject-scene.mjs` | scene 实时渲染注入器（WebWallGL） |
| `panel-server.mjs` | 图形面板后端（8892）+ 壁纸库 API |
| `面板.bat` | 打开图形面板 |
| `we.mjs` | Wallpaper Engine 壁纸库扫描 / ID 解析 |
| `launch.bat` | 带调试端口启动 ZCode 并注入 |
| `诊断.bat` | 注入后列出仍不透明的大块区域 + 截图（真机排错用） |
| `paste-console.js` | DevTools 手动粘贴版（快速验证 / 撤销） |

---

## 注意

- **launch.bat / 面板.bat / autostart.bat 里的路径要按机器改**：`NODE_EXE` 指向你的 node.exe（PATH 里有 node 可自动探测）、`ZCODE_EXE` 指向你的 ZCode 安装位置（`ZCode.exe`），仓库里是占位值。
- **调试端口只绑 `127.0.0.1`**：同机其他程序理论上能连上并驱动 ZCode 的渲染进程。不用壁纸时用普通快捷方式启动即可。
- **ZCode 更新后**如果页面结构大变，可能要把 CSS 变量名微调一下（变量都在 `packages/ui/src/styles.css`，很好找）。
- **视频壁纸**会起一个临时本地服务（只监听 127.0.0.1，随机端口），进程退出即关闭。
- 想彻底还原：关掉注入进程 → 用普通快捷方式重启 ZCode，一切回到原样（没改任何文件）。
- 撤销 Console 版：`window.__zwRemove()`。

## 排查（实测踩过的坑）

| 现象 | 原因 | 处理 |
|---|---|---|
| 壁纸完全看不见 | 遮罩 + 面板叠加把图冲淡（58% + 86% ≈ 全白） | `veil` 降到 20 上下、`panelOpacity` 降到 55 上下 |
| 大图注入后没动静 | CSS 变量值超长会被浏览器**静默丢弃**（1.6MB 图 → 2.1MB base64） | 脚本已自动转 Blob URL，无需手动处理 |
| 暗色下部分面板还是不透明 | `.dark` 挂在 body 等非 html 元素上，那里的不透明变量在继承链更近 | 脚本已用 `html[data-zw-theme=dark], .dark` 双选择器兜底 |
| 壁纸层被内容盖住 | 用了 `html::before` —— 根元素的负层级会画到画布之外 | 用 `body::before` + `z-index:-1`（当前实现） |
| 某块区域仍是纯色底 | 那块用了别的背景变量 | 开发者工具查它的 `background-color`，再到 `inject.mjs` 的 `lightVars`/`darkVars` 补一条同名变量 |

## 已知限制

- **scene 实时渲染依赖 `webwallgl` 包**（装在 dsh 壁纸插件里：`~/.dsh/profiles/desktop/node_modules/webwallgl`）。没有的话 `mode: auto` 会自动退回静态预览图。
- 实时渲染吃 CPU/GPU：默认限 30fps；觉得卡就把 `sceneFps` 降到 24，或把 `mode` 改 `"css"`。
- ZCode 里 SharedArrayBuffer 不可用，引擎会自动降级（功能正常，性能略降）。
- 不覆盖浮动到窗口外的原生菜单、托盘图标等 Electron 原生 UI。
- `#root` 之外的少量原生层（如部分窗口控制按钮区域）可能仍是不透明底色。
