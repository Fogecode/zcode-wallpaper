# ZCode Wallpaper

Wallpaper background and frosted-glass panels for ZCode Desktop. **Nothing in the ZCode installation directory is modified** — styles are injected through the Chrome DevTools Protocol.

## Features

- Reads the local Wallpaper Engine workshop library (only `project.json`, hundreds of entries in milliseconds)
- Video wallpapers play as the original file; **scene wallpapers are rendered live** (layers / particles / effects, via the MIT-licensed WebWallGL engine)
- Sidebar panel: browse the library with thumbnails, auto-carousel, kind filters
- **Live appearance tuning** — veil / panel opacity / blur / brightness sliders take effect while you drag (no wallpaper reload, no injector restart)
- **Accent color palette** — pick a color and the whole UI follows instantly; the dark-theme variant is derived automatically
- **Live FPS cap** for scene rendering (engine `setFps`, applied in place)
- **Clean removal** — removing the wallpaper restores the page (style sheet, video, canvas, theme marker) without a reload
- Occlusion pause (minimized window stops rendering) and automatic re-mount after page refresh
- Includes a diagnostic that lists UI regions that are still fully opaque

## Usage

1. Start ZCode with `bin/launch.bat` (it adds the debugging port)
2. Open the wallpaper panel from the sidebar, or edit `bin/config.json` (`"we:<workshopId>"` or a local file path)
3. Or just ask the agent to change the wallpaper

See the bundled `zcode-wallpaper` skill for details.

## Dependencies and side effects

| Item | Notes |
|---|---|
| Network | None (web wallpapers are not supported in this version) |
| Local files | Wallpaper files are read-only; writes stay inside ZCode's own data directory |
| Processes | ZCode must run with `--remote-debugging-port` (localhost only); video wallpapers start a temporary static server bound to 127.0.0.1 |
| Permissions | Read access to the Steam workshop directory |

Scene rendering uses the open-source [webwallgl](https://github.com/oneincase/webwallgl) engine (MIT), loaded from your local install and not bundled. This is an unofficial project, not affiliated with ZCode, Valve or Wallpaper Engine; workshop content is only read locally and never redistributed.

## License

MIT. Wallpaper Engine and its workshop content belong to Valve and their respective authors; this plugin only reads them and never redistributes them.
