---
name: zcode-wallpaper
description: 给 ZCode 桌面端换壁纸背景、调毛玻璃透明度、从 Wallpaper Engine 工坊挑壁纸。当用户说"换壁纸""壁纸不好看""太透明/太实了""选一张 WE 的壁纸""改强调色"时使用。
---

# ZCode 壁纸

把图片/视频壁纸铺到 ZCode 背后的毛玻璃层。**不修改 ZCode 安装目录**，靠 CDP 注入 CSS。

脚本目录：`${ZCODE_PLUGIN_ROOT}/bin/`（下文用 `<BIN>` 指代）。

## 前提：ZCode 必须开着调试端口

注入通过 Chrome DevTools Protocol 连渲染进程，ZCode 必须带 `--remote-debugging-port=9222` 启动。

- 用 `<BIN>/launch.bat` 启动最省事（会先检查有没有残留进程）
- ZCode 是**单实例**应用，必须先完全退出，否则新参数会被旧实例吞掉
- 如果用户不想重启，可以先用 `<BIN>/paste-console.js` 在 DevTools Console 里手动验证

## 常用操作

| 目的 | 命令 |
|---|---|
| 列出壁纸库 | `node <BIN>/inject.mjs --list` |
| 按关键词过滤 | `node <BIN>/inject.mjs --list 关键词` |
| 注入当前配置 | `node <BIN>/inject.mjs --port 9222` |
| 常驻（刷新后自动重注） | `node <BIN>/inject.mjs --port 9222 --watch` |
| **统一入口（推荐）** | `node <BIN>/start.mjs`（按 mode 自动选 CSS 层或实时渲染） |
| **scene 实时渲染** | `node <BIN>/inject-scene.mjs --id <工坊ID> --fps 30` |
| **停止实时渲染** | `node <BIN>/inject-scene.mjs --stop` |
| **图形面板** | 双击 `<BIN>/面板.bat` → `http://127.0.0.1:8892/` |
| **只改外观（实时）** | 面板里拖 遮罩/透明度/模糊/亮度 滑块即生效（不换壁纸、不重启注入器） |
| **改强调色（实时）** | 面板「外观」tab 点色板 / 取色器；暗色主题的亮一档会自动派生 |
| 诊断实心块 | `node <BIN>/inject.mjs --port 9222 --probe` |
| 注入后截图 | `node <BIN>/inject.mjs --port 9222 --screenshot <路径>` |
| 只看生成的 CSS | `node <BIN>/inject.mjs --dry-run` |

## 设壁纸

编辑 `<BIN>/config.json`：

```json
{
  "wallpaper": "we:3790716675",
  "veil": 14,
  "panelOpacity": 42,
  "accentLight": "#7c3aed",
  "accentDark": "#a78bfa"
}
```

- `wallpaper`：`"we:<工坊ID>"`、本地图片/视频绝对路径，或留空用渐变
- `weRoot`：Steam 工坊目录，留空自动探测

## 三类壁纸的差异（要如实告诉用户）

| WE 类型 | 效果 |
|---|---|
| video | **原片直放**，和 Wallpaper Engine 一样 |
| scene | **实时渲染**（图层 / 粒子 / 效果 / 骨骼），靠 `inject-scene.mjs` + WebWallGL 引擎。需要 `webwallgl` 包（dsh 壁纸插件里带；没有就退回静态预览图） |
| web / application | 不支持 |

### scene 实时渲染的前提

- 引擎位置：`~/.dsh/profiles/desktop/node_modules/webwallgl/webwallgl.global.min.js`
- 实测：1 秒挂载、canvas 按视口走（约 1870×1239）、`renderer started: 2 layers`
- ZCode 里 `SharedArrayBuffer` 不可用，引擎自动降级（功能正常、性能略降）
- 觉得卡就把 `sceneFps` 降到 24，或把 `mode` 改 `"css"`

## 调参口径

- `veil` 遮罩浓度：越大文字越清楚、壁纸越淡（0–100）
- `panelOpacity` 面板不透明度：越小越透出壁纸（0–100）
- 三档参考：含蓄 `26 / 60`、平衡 `14 / 42`、张扬 `6 / 30`

## 出问题时

1. **连不上端口** → ZCode 不是用 launch.bat 启动的；先完全退出再重启
2. **壁纸看不见** → 多半是 `veil` + `panelOpacity` 叠加把图冲淡了，往下调
3. **某块面板还是实心** → 跑 `--probe`，把输出里的 `cls` / `bg` 报给用户或补进 `inject.mjs` 的 `lightVars`/`darkVars`
4. **大图没反应** → 超过 256KB 的图会自动转 Blob URL；仍失败看 Console 报错

## 边界

- 本插件只做"背景层 + 面板半透明 + 强调色"，**不改变 ZCode 的布局和组件**
- 调试端口只绑 `127.0.0.1`；不用壁纸时用普通快捷方式启动
