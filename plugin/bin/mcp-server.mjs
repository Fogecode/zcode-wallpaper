#!/usr/bin/env node
/**
 * zcode-wallpaper MCP server（零依赖 · stdio JSON-RPC）
 * ------------------------------------------------------------
 * 提供：
 *   · 工具：list_wallpapers / set_wallpaper / get_status
 *   · 资源：ui://wallpaper/panel.html（侧栏面板）
 *
 * 面板页面通过 http://127.0.0.1:8892 与本地服务通信，
 * 因此本 server 不依赖 @modelcontextprotocol 的任何 SDK。
 *
 * 约定：stdout 只输出协议消息，日志一律写 stderr。
 */

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { detectRoots, scan } from './we.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

/* 【重要】config 必须和 panel-server / 注入器用同一份。
   插件目录里那份是打包时的快照，和 scripts 里的真源会漂移 ——
   以前 get_status 读到旧的 we:ID、实际生效的却是另一个，很迷惑。
   优先用工作间那份（ZW_SCRIPTS 可覆盖），没有才退回插件自带的。 */
const WORKSPACE_DIR =
  process.env.ZW_SCRIPTS || HERE;
const RUNTIME_DIR = existsSync(join(WORKSPACE_DIR, 'start.mjs')) ? WORKSPACE_DIR : HERE;
const CONFIG = join(RUNTIME_DIR, 'config.json');

/* 版本号从插件清单读，别硬编码（以前写死 0.3.0，早就不对了） */
let VERSION = '0.0.0';
try {
  const mf = join(HERE, '..', '.zcode-plugin', 'plugin.json');
  VERSION = JSON.parse(readFileSync(mf, 'utf8')).version || VERSION;
} catch {
  /* 读不到就保持默认 */
}
const PANEL_HTML = join(HERE, '..', 'ui', 'panel.html');
const PANEL_PORT = 8892;
const PANEL_ORIGIN = `http://127.0.0.1:${PANEL_PORT}`;

const log = (s) => process.stderr.write(`[wallpaper-mcp] ${s}\n`);

/* -------------------------------------------------- 自动拉起面板服务 */

/** 面板页要显示缩略图，必须有人提供 /thumb；这里保证 8892 活着。
 *  只应该在「面板真的被打开」时调用（见 resources/read），
 *  否则用户根本没打开面板也会白跑一个服务 + 一轮 ffmpeg。 */
let panelSpawned = false;
async function ensurePanelService() {
  try {
    await fetch(`${PANEL_ORIGIN}/api/status`, { signal: AbortSignal.timeout(1200) });
    log('面板服务已在运行');
    return;
  } catch {
    /* 没跑，拉起来 */
  }
  if (panelSpawned) return; // 同一会话只尝试一次，避免反复 spawn
  panelSpawned = true;
  try {
    const child = spawn(process.execPath, [join(HERE, 'panel-server.mjs')], {
      /* cwd 绝不能用 HERE：Windows 下进程工作目录会锁住整个插件目录，
         插件市场更新时改名 <version> → <version>.backup 就会 EPERM。
         用运行目录（工作间）/ 临时目录都行 —— panel-server 自己按路径找文件。 */
      cwd: existsSync(RUNTIME_DIR) ? RUNTIME_DIR : tmpdir(),
      stdio: 'ignore',
      windowsHide: true,
      // 不再 detached + unref：那样 ZCode 关了它还活着，会越积越多。
      // 现在它绑在 MCP server 的生命周期上，panel-server 自己也会检测父进程存活。
    });
    child.on('error', (e) => log(`面板服务启动失败：${e.message}`));
    child.on('exit', (code) => {
      log(`面板服务已退出（code ${code}）`);
      panelSpawned = false;
    });
    log(`面板服务已拉起（pid ${child.pid}, :${PANEL_PORT}）`);
  } catch (e) {
    log(`拉起面板服务失败：${e.message}`);
  }
}

/* -------------------------------------------------- 自动拉起注入器
 * ZCode 带调试端口启动时，插件一加载就把壁纸注进去 —— 用户不用再点 launch.bat。
 * 端口不通（ZCode 没带 --remote-debugging-port）就安静跳过。
 *
 * 【为什么不能 detached】
 *   Node 的 windowsHide 在 detached:true 时【无效】（官方文档写明不支持），
 *   于是 node 会裸奔一个黑窗口；detached 还要单独分配 console，
 *   在资源紧张时会直接 0x800700e8 (ERROR_NO_SYSTEM_RESOURCES) 起不来。
 *   不 detached 则：窗口被隐藏 + 生命周期挂在本 MCP server 上（ZCode 关了它跟着走）。
 */
let injectorChild = null;
let injectorTried = false;
let injectorRetries = 0;

/** 等调试端口就绪。
 *  不硬套很长的时间：先 300ms 快探 10 次（前 3 秒基本能覆盖 Electron 端口监听），
 *  之后放慢到 800ms。总上限 10 秒 —— 超了就说明 ZCode 压根没带端口，再等也没用。
 *  每次成功都记录实测耗时，方便按真实数据校准。 */
async function waitCdpPort(port, totalMs = 10000) {
  const t0 = Date.now();
  let n = 0;
  while (Date.now() - t0 < totalMs) {
    n += 1;
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/list`, {
        signal: AbortSignal.timeout(1000),
      });
      if (r.ok) {
        log(`调试端口 ${port} 就绪：${Date.now() - t0}ms（第 ${n} 次探测）`);
        return true;
      }
    } catch {
      /* 还没起来 */
    }
    await new Promise((s) => setTimeout(s, n < 10 ? 300 : 800));
  }
  return false;
}

function spawnInjector(cdpPort) {
  try {
    injectorChild = spawn(
      process.execPath,
      [join(RUNTIME_DIR, 'start.mjs'), '--config', join(RUNTIME_DIR, 'config.json')],
      { cwd: RUNTIME_DIR, stdio: 'ignore', windowsHide: true },
    );
    const pid = injectorChild.pid;
    log(`注入器已拉起（pid ${pid}, cdp:${cdpPort}）`);

    let startedAt = Date.now();
    injectorChild.on('exit', (code) => {
      const lived = Date.now() - startedAt;
      log(`注入器已退出（code ${code}，存活 ${Math.round(lived / 1000)}s）`);
      injectorChild = null;
      /* 秒退（<8s）通常是「页面还没加载完 / 端口刚断」这类瞬时问题，重试两次 */
      if (lived < 8000 && injectorRetries < 2) {
        injectorRetries += 1;
        log(`注入器秒退，第 ${injectorRetries} 次重试…`);
        setTimeout(async () => {
          const ok = await waitCdpPort(cdpPort, 6000);
          if (ok) spawnInjector(cdpPort);
          else log('重试时端口仍不可用，放弃');
        }, 2000);
      }
    });
    injectorChild.on('error', (e) => log(`注入器进程错误：${e.message}`));
  } catch (e) {
    log(`拉起注入器失败：${e.message}`);
  }
}

function ensureInjector() {
  if (injectorTried) return; // 一个会话只走一次流程（内部自带重试）
  injectorTried = true;

  const cfg = readCfg();
  const cdpPort = Number(cfg.cdpPort || 9222);

  waitCdpPort(cdpPort) // 默认 10 秒，自适应间隔
    .then((ok) => {
      if (!ok) {
        log(`调试端口 ${cdpPort} 10 秒内没就绪（ZCode 没带 --remote-debugging-port），跳过自动注入`);
        return;
      }
      spawnInjector(cdpPort);
    })
    .catch((e) => log(`自动注入流程异常：${e.message}`));
}

/** ZCode 关掉时，MCP server 会被宿主结束 —— 这里把注入器一起收掉，不留孤儿 */
function shutdownInjector() {
  try {
    injectorChild?.kill();
  } catch {
    /* 已经没了 */
  }
}
process.on('exit', shutdownInjector);
process.on('SIGINT', () => {
  shutdownInjector();
  process.exit(0);
});
process.on('SIGTERM', () => {
  shutdownInjector();
  process.exit(0);
});

/** 等本地面板服务就绪（刚被 spawn 起来需要 1~2 秒） */
async function waitPanelReady(totalMs = 6000) {
  const t0 = Date.now();
  while (Date.now() - t0 < totalMs) {
    try {
      const r = await fetch(`${PANEL_ORIGIN}/api/status`, { signal: AbortSignal.timeout(1000) });
      if (r.ok) return true;
    } catch {
      /* 还没起来 */
    }
    await new Promise((s) => setTimeout(s, 250));
  }
  return false;
}

/* ------------------------------------------------------------ 配置 */

function readCfg() {
  try {
    return Object.fromEntries(
      Object.entries(JSON.parse(readFileSync(CONFIG, 'utf8'))).filter(([k]) => !k.startsWith('_')),
    );
  } catch {
    return {};
  }
}

function writeCfg(patch) {
  let orig = {};
  try {
    orig = JSON.parse(readFileSync(CONFIG, 'utf8'));
  } catch {
    /* 忽略 */
  }
  writeFileSync(CONFIG, JSON.stringify({ ...orig, ...patch }, null, 2) + '\n', 'utf8');
}

/* ------------------------------------------------------------ 壁纸库 */

let cache = { at: 0, items: [] };

function wallpapers() {
  if (Date.now() - cache.at < 60000 && cache.items.length) return cache.items;
  const items = [];
  for (const r of detectRoots(readCfg().weRoot)) items.push(...scan(r));
  cache = { at: Date.now(), items };
  return items;
}

/* -------------------------------------------------------------- 工具 */

const TOOLS = [
  {
    name: 'list_wallpapers',
    description:
      '列出本机 Wallpaper Engine 工坊壁纸，可按关键词过滤标题或工坊 ID。kind：video=原片直放、scene=实时渲染、image=预览图近似。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '标题或工坊 ID 关键词' },
        limit: { type: 'number', description: '最多返回条数（默认 50）' },
      },
    },
  },
  {
    name: 'set_wallpaper',
    description:
      '把某张工坊壁纸设为 ZCode 背景：写入 config.json（scene 类会自动走实时渲染）。改完需重启注入器（launch.bat 或面板「应用」）。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '工坊 ID，例如 3790716675' },
        veil: { type: 'number', description: '遮罩浓度 0-100，越高字越清楚' },
        panel: { type: 'number', description: '面板不透明度 0-100，越低越透' },
        mode: { type: 'string', enum: ['auto', 'css', 'scene'], description: '壁纸模式' },
        fps: { type: 'number', description: '实时渲染帧率上限' },
      },
      required: ['id'],
    },
  },
  {
    name: 'apply_wallpaper',
    description:
      '应用壁纸：写 config.json，然后优先热切换（注入器不重启、不闪），失败才重启注入器。面板「应用」按钮走这个工具——因为面板 iframe 的 CSP 可能不允许直接 fetch 本地面板服务。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '工坊 ID，例如 3790716675' },
        veil: { type: 'number', description: '遮罩浓度 0-100' },
        panel: { type: 'number', description: '面板不透明度 0-100' },
        blur: { type: 'number', description: '壁纸模糊 0-40 px' },
        dim: { type: 'number', description: '壁纸亮度 20-150（100=原亮度）' },
        accentLight: { type: 'string', description: '强调色 #rrggbb' },
        fps: { type: 'number', description: 'scene 实时渲染帧率上限' },
        mode: { type: 'string', enum: ['auto', 'css', 'scene'], description: '壁纸模式' },
      },
      required: ['id'],
    },
  },
  {
    name: 'restyle_wallpaper',
    description:
      '只改外观（遮罩/面板透明度/模糊/亮度），不动壁纸素材、不重启注入器。面板拖动滑块时走这个工具，所以能实时生效——面板 iframe 的 CSP 可能不允许直接 fetch 本地面板服务。',
    inputSchema: {
      type: 'object',
      properties: {
        veil: { type: 'number', description: '遮罩浓度 0-100' },
        panel: { type: 'number', description: '面板不透明度 0-100' },
        blur: { type: 'number', description: '壁纸模糊 0-40 px' },
        dim: { type: 'number', description: '壁纸亮度 20-150（100=原亮度）' },
        accentLight: { type: 'string', description: '强调色 #rrggbb（暗色主题的派生色会自动算）' },
        fps: { type: 'number', description: 'scene 实时渲染帧率上限（就地生效，不重挂）' },
      },
    },
  },
  {
    name: 'remove_wallpaper',
    description: '移除壁纸（结束注入器，ZCode 恢复原样）。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'get_status',
    description: '读取当前壁纸配置。',
    inputSchema: { type: 'object', properties: {} },
  },
];

async function callTool(name, args = {}) {
  if (name === 'list_wallpapers') {
    const q = String(args.query || '').toLowerCase();
    const limit = Number(args.limit || 50);
    let items = wallpapers();
    if (q) items = items.filter((w) => w.title.toLowerCase().includes(q) || w.id.includes(q));
    const rows = items.slice(0, limit).map((w) => ({
      id: w.id,
      title: w.title,
      type: w.type,
      kind: w.kind,
      note: w.note,
    }));
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({ total: items.length, returned: rows.length, items: rows }, null, 2),
        },
      ],
    };
  }

  if (name === 'set_wallpaper') {
    const id = String(args.id || '').replace(/^we:/, '').trim();
    if (!id) throw new Error('缺少 id');
    const hit = wallpapers().find((w) => w.id === id);
    if (!hit) throw new Error(`工坊里没有 ID ${id}`);
    if (hit.kind === 'none') throw new Error(`「${hit.title}」不可用：${hit.note}`);

    writeCfg({
      wallpaper: `we:${id}`,
      ...(args.veil != null ? { veil: Number(args.veil) } : {}),
      ...(args.panel != null ? { panelOpacity: Number(args.panel) } : {}),
      ...(args.mode ? { mode: String(args.mode) } : {}),
      ...(args.fps != null ? { sceneFps: Number(args.fps) } : {}),
    });

    return {
      content: [
        {
          type: 'text',
          text: `已设置「${hit.title}」（${hit.type}，${hit.note}）。配置已写入；重启注入器后生效（双击 launch.bat，或在面板里点「应用」）。`,
        },
      ],
    };
  }

  if (name === 'apply_wallpaper') {
    const id = String(args.id || '').replace(/^we:/, '').trim();
    if (!id) throw new Error('缺少 id');

    writeCfg({
      wallpaper: `we:${id}`,
      ...(args.veil != null ? { veil: Number(args.veil) } : {}),
      ...(args.panel != null ? { panelOpacity: Number(args.panel) } : {}),
      ...(args.blur != null ? { blur: Number(args.blur) } : {}),
      ...(args.dim != null ? { dim: Number(args.dim) } : {}),
      ...(args.fps != null ? { sceneFps: Number(args.fps) } : {}),
      ...(args.mode ? { mode: String(args.mode) } : {}),
    });

    /* 交给 panel-server 执行：它内部先试热切，失败才重启注入器，并把错误原样返回 */
    await ensurePanelService();
    const ok = await waitPanelReady();
    if (!ok) throw new Error('本地面板服务（8892）没起来，无法应用');

    const r = await fetch(`${PANEL_ORIGIN}/api/apply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        id,
        veil: args.veil,
        panel: args.panel,
        blur: args.blur,
        dim: args.dim,
        accentLight: args.accentLight,
        fps: args.fps,
        mode: args.mode,
      }),
      signal: AbortSignal.timeout(30000),
    });
    const d = await r.json();
    return { content: [{ type: 'text', text: JSON.stringify(d) }] };
  }

  if (name === 'restyle_wallpaper') {
    writeCfg({
      ...(args.veil != null ? { veil: Number(args.veil) } : {}),
      ...(args.panel != null ? { panelOpacity: Number(args.panel) } : {}),
      ...(args.blur != null ? { blur: Number(args.blur) } : {}),
      ...(args.dim != null ? { dim: Number(args.dim) } : {}),
      ...(args.fps != null ? { sceneFps: Number(args.fps) } : {}),
    });

    await ensurePanelService();
    const ok = await waitPanelReady();
    if (!ok) throw new Error('本地面板服务（8892）没起来，无法改外观');

    const r = await fetch(`${PANEL_ORIGIN}/api/restyle`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        veil: args.veil,
        panel: args.panel,
        blur: args.blur,
        dim: args.dim,
        fps: args.fps,
        accentLight: args.accentLight,
      }),
      signal: AbortSignal.timeout(8000),
    });
    const d = await r.json();
    return { content: [{ type: 'text', text: JSON.stringify(d) }] };
  }

  if (name === 'remove_wallpaper') {
    await ensurePanelService();
    const ok = await waitPanelReady();
    if (!ok) throw new Error('本地面板服务（8892）没起来，无法移除');
    const r = await fetch(`${PANEL_ORIGIN}/api/stop`, {
      method: 'POST',
      signal: AbortSignal.timeout(20000),
    });
    const d = await r.json();
    return { content: [{ type: 'text', text: JSON.stringify(d) }] };
  }

  if (name === 'get_status') {
    return { content: [{ type: 'text', text: JSON.stringify(readCfg(), null, 2) }] };
  }

  throw new Error(`未知工具：${name}`);
}

/* -------------------------------------------------------------- 资源 */

const PANEL_URI = 'ui://wallpaper/panel.html';

function readPanel() {
  try {
    return readFileSync(PANEL_HTML, 'utf8');
  } catch {
    return `<!doctype html><meta charset="utf-8"><body style="font:14px sans-serif;padding:20px;color:#eee;background:#111">面板资源缺失：${PANEL_HTML}</body>`;
  }
}

/* ------------------------------------------------------------ 协议层 */

const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');

async function handle(req) {
  const { id, method, params } = req;
  if (method === 'notifications/initialized' || method === 'notifications/cancelled') return;

  const reply = (result) => id != null && send({ jsonrpc: '2.0', id, result });
  const fail = (code, message) =>
    id != null && send({ jsonrpc: '2.0', id, error: { code, message } });

  try {
    switch (method) {
      case 'initialize':
        return reply({
          protocolVersion: params?.protocolVersion || '2024-11-05',
          capabilities: { tools: {}, resources: {} },
          serverInfo: { name: 'zcode-wallpaper', version: VERSION },
        });

      case 'tools/list':
        return reply({ tools: TOOLS });

      case 'tools/call':
        try {
          return reply(await callTool(params?.name, params?.arguments || {}));
        } catch (e) {
          return reply({
            content: [{ type: 'text', text: `错误：${e.message}` }],
            isError: true,
          });
        }

      case 'resources/list':
        return reply({
          resources: [
            {
              uri: PANEL_URI,
              name: '壁纸面板',
              description: 'Wallpaper Engine 壁纸库与外观参数',
              mimeType: 'text/html',
              _meta: {
                ui: {
                  csp: {
                    connectDomains: [PANEL_ORIGIN],
                    resourceDomains: [PANEL_ORIGIN],
                  },
                },
              },
            },
          ],
        });

      case 'resources/read':
        if (params?.uri !== PANEL_URI) return fail(-32602, `未知资源：${params?.uri}`);
        /* 面板真的被打开时才拉起本地服务；不 await，避免拖慢握手 */
        ensurePanelService();
        return reply({
          contents: [
            {
              uri: PANEL_URI,
              mimeType: 'text/html',
              text: readPanel(),
              _meta: {
                ui: {
                  csp: {
                    connectDomains: [PANEL_ORIGIN],
                    resourceDomains: [PANEL_ORIGIN],
                  },
                },
              },
            },
          ],
        });

      case 'ping':
        return reply({});

      default:
        return fail(-32601, `未实现的方法：${method}`);
    }
  } catch (e) {
    return fail(-32603, e?.message || String(e));
  }
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const s = line.trim();
  if (!s) return;
  let req;
  try {
    req = JSON.parse(s);
  } catch {
    log(`无法解析：${s.slice(0, 80)}`);
    return;
  }
  Array.isArray(req) ? req.forEach(handle) : handle(req);
});

log('MCP server 已启动（stdio）');

/* 两个常驻备胎（都不弹窗口、都不预跑 ffmpeg）：
   ① 注入器  —— 点 ZCode 就有壁纸
   ② 面板服务 :8892 —— 网页版控制台（备用通道）随时可用 */
ensureInjector();
ensurePanelService().catch(() => {});
