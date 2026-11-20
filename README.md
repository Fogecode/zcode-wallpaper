# ZCode Wallpaper

把 Wallpaper Engine 的壁纸铺到 ZCode 背后，面板变成半透明毛玻璃。
**不修改 ZCode 安装目录里的任何文件**——一切通过 Chrome DevTools Protocol 注入，随开随用、关掉即还原。

本插件同时是一个 **MCP 插件**：侧边栏有图形面板选图调参，智能体也可以通过 MCP 工具一句话换壁纸、改外观。

## 功能特性

| 亮点 | 说明 |
|---|---|
| **scene 实时渲染** | 场景壁纸跑的是图层 / 粒子 / 效果，不是预览图（依赖开源引擎 WebWallGL，MIT） |
| **外观实时生效** | 遮罩、面板透明度、模糊、亮度——拖着滑块画面就在变，**不重载壁纸、不重启进程** |
| **强调色统一调整** | 点一下色板，按钮 / 链接 / 焦点环整套跟着变，暗色主题的亮一档自动派生 |
| **帧率实时可调** | scene 渲染上限 10–60 fps 就地生效，可按需降低功耗 |
| **移除即还原** | 点「移除壁纸」把样式、视频、画布、主题标记一并清掉，页面立刻回到原样，不用刷新 |
| **壁纸库快速列出** | 只读工坊的 `project.json`，几百个壁纸毫秒级扫描，缩略图按需预热 |
| **省电** | 窗口最小化自动暂停渲染；页面刷新后自动恢复 |
| **不侵入安装目录** | 不改 ZCode 任何文件；调试端口与面板服务都只监听 `127.0.0.1` |

支持三种壁纸：**视频**（原片直放）、**场景**（实时渲染）、**图片**（预览图）；网页/应用类壁纸不支持。

## 安装

### 方式一：插件市场（推荐）

1. 启动本地市场服务：`market/serve.bat`（首次会自动 `node market/build.mjs` 打包）
2. ZCode → 插件市场 → 添加个人源 → 填入 `http://127.0.0.1:8898/marketplace.json`
3. 安装完成后重启 ZCode，侧边栏出现「壁纸」面板

### 方式二：手动

1. 先把 `runtime/launch.bat` 里的 `ZCODE_EXE` 改成你的 `ZCode.exe` 路径（`NODE_EXE` 在 PATH 里有 node 时不用改）
2. 用 `launch.bat` 启动 ZCode（它会带上 `--remote-debugging-port=9222`）
3. 双击 `runtime/面板.bat`，或 `node runtime/panel-server.mjs`

### 依赖

- Windows（启动脚本是 `.bat`）
- Node.js（插件通过 ZCode 的 Node 运行）
- 可选：[Wallpaper Engine](https://store.steampowered.com/app/431960/) 与 [WebWallGL](https://github.com/oneincase/webwallgl)（scene 实时渲染需要；没有 WE 也能用本地图片/视频壁纸）

## MCP 工具

装好后智能体可直接调用（面板按钮走同一套逻辑）：

| 工具 | 作用 |
|---|---|
| `list_wallpapers` | 列出本机工坊壁纸（可按标题 / ID 过滤） |
| `apply_wallpaper` | 应用某张壁纸：先热切换（不闪），必要时才重启注入器 |
| `restyle_wallpaper` | 只改外观（遮罩 / 透明度 / 模糊 / 亮度 / 强调色 / 帧率），**实时生效** |
| `remove_wallpaper` | 移除壁纸并还原页面 |
| `get_status` | 读取当前配置 |

## 使用方式

- **侧边栏面板**：缩略图浏览、分类过滤、自动轮播、外观调参（拖动即生效）
- **网页控制台**：`http://127.0.0.1:8892/`（浏览器直接打开）
- **对话**：直接说「换壁纸」「太透了」「换个强调色」，内置 skill 会接手

## 工作原理

```
ZCode(CDP:9222) ← 注入器(inject.mjs / inject-scene.mjs)
                     ↑ 控制通道(127.0.0.1 随机端口)
面板(8892)/MCP 服务 ──┘
```

- 注入器往页面塞一张 `<style id="zw-style">`（用 ZCode 自己的 CSS 变量做半透明）+ 一层视频或 scene canvas
- 改外观时只重写样式表内容，素材一个字节都不动 → 所以「实时」且不卡
- 移除时先执行还原脚本（样式/视频/画布/主题标记），再退进程

## 兼容性与限制

- 需要 ZCode 以 `--remote-debugging-port=9222` 启动（`launch.bat` 已内置；用普通快捷方式启动时不生效）
- 调试端口意味着**同机其他程序**理论上能驱动 ZCode 的渲染进程，不用壁纸时用普通方式启动即可
- 壁纸模式切换（CSS ↔ scene）会重启一次注入器，画面闪一下；同模式内切换是热切换
- 仓库中的 `config.json` 是通用默认值，第一次使用请在面板里选一张自己的壁纸

## 第三方与原创声明

- **本项目代码**（注入器、面板服务、MCP 服务、打包脚本、文档）为本项目原创，按 MIT 授权。
- **运行时依赖**：scene 壁纸的实时渲染依赖开源引擎 [webwallgl](https://github.com/oneincase/webwallgl)（MIT，作者 oneincase），
  **不随本仓库分发**，运行时从本机已安装的包加载；其版权与许可证归上游。
- **思路参考**（未复制代码）：[t3code-wallpaper](https://github.com/Sunwood-ai-labs/t3code-wallpaper)、
  [codex-background-lite](https://github.com/killosky/codex-background-lite) —— 同属"往 Electron 渲染进程注入 CSS"的思路。
- **非官方项目**：与 ZCode 官方、Valve、Wallpaper Engine 均无关联；「ZCode」「Wallpaper Engine」等名称仅作描述性指代。
- **壁纸素材**：本仓库**不含任何壁纸素材或截图**；程序只在运行时读取用户本机已安装的工坊文件，绝不复制、分发。

## License

[MIT](LICENSE)。Wallpaper Engine 及其工坊内容是 Valve 与各壁纸作者的作品，本项目只读取本地已安装的工坊文件、不分发。
