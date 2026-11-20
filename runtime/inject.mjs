#!/usr/bin/env node
/**
 * ZCode 壁纸注入器（零依赖，Node >= 22）
 * ------------------------------------------------------------
 * 通过 Chrome DevTools Protocol 向正在运行的 ZCode 渲染进程注入壁纸层与毛玻璃样式。
 * 不修改 ZCode 安装目录里的任何文件，ZCode 更新后样式依然可用（只可能微调选择器）。
 *
 * 用法：
 *   node inject.mjs                 # 注入一次
 *   node inject.mjs --watch         # 常驻，页面刷新后自动重新注入
 *   node inject.mjs --port 9222     # 指定调试端口（默认取 config.json 的 cdpPort）
 *   node inject.mjs --config xxx.json
 *
 * 前置：ZCode 必须以 --remote-debugging-port=<port> 启动（见 launch.bat）。
 */

import {
  readFileSync,
  existsSync,
  statSync,
  createReadStream,
  writeFileSync,
  appendFileSync,
  mkdirSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { dirname, join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { startControlServer as startCtl, clearControl as clearCtl } from './control.mjs';
import { CLEANUP_SOURCE } from './css.mjs';
import { detectRoots, scan, findById } from './we.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

/* ---------------------------------------------------------------- 参数 */

const argv = process.argv.slice(2);
const getArg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  const v = i >= 0 ? argv[i + 1] : undefined;
  return v && !v.startsWith('--') ? v : fallback;
};
const hasFlag = (name) => argv.includes(`--${name}`);

const CONFIG_PATH = getArg('config', join(HERE, 'config.json'));

/* ---------------------------------------------------------------- 日志
 * 治刷屏的根本手段：终端只显示「状态变化」，细节一律落文件。
 * 即使 CDP 事件每秒触发上百次，命令行也不会滚动。
 *   --verbose / --debug  才把细节也打到终端（排查时用）
 */
const LOG_DIR = join(HERE, 'logs');
const LOG_FILE = join(LOG_DIR, 'inject.log');
const LOG_MAX = 2 * 1024 * 1024;

function fileLog(level, msg) {
  try {
    mkdirSync(LOG_DIR, { recursive: true });
    if (existsSync(LOG_FILE) && statSync(LOG_FILE).size > LOG_MAX) {
      renameSync(LOG_FILE, `${LOG_FILE}.1`);
    }
    appendFileSync(LOG_FILE, `${new Date().toISOString()} [${level}] ${msg}\n`);
  } catch {
    /* 日志写不进去不能影响注入 */
  }
}

const VERBOSE = hasFlag('verbose') || hasFlag('debug');

function log(msg) {
  fileLog('INFO', msg);
  if (VERBOSE) console.log(`[zcode-wallpaper] ${msg}`);
}
function debug(msg) {
  fileLog('DEBUG', msg);
  if (VERBOSE) console.log(`[zcode-wallpaper] · ${msg}`);
}
function warn(msg) {
  fileLog('WARN', msg);
  console.error(`[zcode-wallpaper] ⚠ ${msg}`);
}

/* 只允许「状态真的变了」时调用；相同状态 30 秒内不重复 */
let lastStatus = { text: '', at: 0 };
function status(text) {
  const now = Date.now();
  if (lastStatus.text === text && now - lastStatus.at < 30000) return;
  lastStatus = { text, at: now };
  console.log(`[zcode-wallpaper] ${text}`);
}

function die(msg) {
  fileLog('ERROR', msg);
  console.error(`[zcode-wallpaper] ✖ ${msg}`);
  process.exit(1);
}

/* ---------------------------------------------------------------- 配置 */

if (!existsSync(CONFIG_PATH)) die(`找不到配置文件：${CONFIG_PATH}`);

let cfg;
try {
  const raw = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'));
  // 丢掉以下划线开头的说明键，避免误传进注入参数
  cfg = Object.fromEntries(Object.entries(raw).filter(([k]) => !k.startsWith('_')));
} catch (err) {
  die(`配置解析失败：${err.message}`);
}

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, Number.isFinite(+n) ? +n : lo));
/* 只接受 #rrggbb，避免把奇怪字符串塞进 CSS */
const normColor = (v) => {
  const s = String(v ?? '').trim();
  return /^#[0-9a-f]{6}$/i.test(s) ? s.toLowerCase() : null;
};

const PORT = clamp(getArg('port', cfg.cdpPort ?? 9222), 1, 65535);
/* 命令行参数优先于 config.json，方便临时试效果：--veil 20 --panel 50 */
/* 外观参数：热切换会改这几个，所以放进一个可变对象（命令行优先于 config） */
const OPTS = {
  veil: clamp(getArg('veil', cfg.veil ?? 58), 0, 100) / 100,
  panel: clamp(getArg('panel', cfg.panelOpacity ?? 86), 0, 100) / 100,
  blur: clamp(getArg('blur', cfg.blur ?? 0), 0, 60),
  dim: clamp(getArg('dim', cfg.dim ?? 100), 10, 200) / 100,
};

/* 强调色：浅色底用深紫保对比度，深色底用亮紫。哥特小黑猫的紫罗兰。 */
const ACCENT_LIGHT = String(cfg.accentLight || '#7c3aed').trim();
const ACCENT_DARK = String(cfg.accentDark || '#a78bfa').trim();
const WATCH = hasFlag('watch');
const SCREENSHOT = getArg('screenshot', null);
const PROBE = hasFlag('probe');
const LIST_MODE = argv.includes('--list');
const LIST_FILTER = getArg('list', '');

/* ---------------------------------------------------------------- 单实例锁
 * 重复双击 launch.bat 会让多份 --watch 同时注入（双倍日志、双倍视频流）。
 * 用 pid 锁文件拦住。残留锁会自动识别（进程不在了就覆盖）。
 *   --no-lock  强制多开（调试用）
 */
const LOCK_FILE = join(HERE, 'cache', 'inject.lock');

function readLockPid() {
  try {
    const pid = Number(readFileSync(LOCK_FILE, 'utf8').trim());
    return Number.isFinite(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM'; // 存在但无权限 → 也算活着
  }
}

const NEED_LOCK = !LIST_MODE && !hasFlag('dry-run') && !hasFlag('no-lock');

if (NEED_LOCK) {
  const held = readLockPid();
  if (held && held !== process.pid && pidAlive(held)) {
    console.error(`[zcode-wallpaper] 已有注入器在运行（pid ${held}），本次不重复启动。`);
    console.error('  强制多开请加 --no-lock；细节见 logs/inject.log');
    process.exit(0);
  }
  try {
    mkdirSync(join(HERE, 'cache'), { recursive: true });
    writeFileSync(LOCK_FILE, String(process.pid), 'utf8');
  } catch {
    /* 写不了锁也不该阻止注入 */
  }
  const releaseLock = () => {
    try {
      if (readLockPid() === process.pid) rmSync(LOCK_FILE, { force: true });
    } catch {
      /* 忽略 */
    }
  };
  process.on('exit', releaseLock);
  process.on('SIGINT', releaseLock);
  process.on('SIGTERM', releaseLock);
}

/* ------------------------------------------------------------ 壁纸资源 */

const IMAGE_MIME = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
};
const VIDEO_MIME = {
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.m4v': 'video/mp4',
};

/** 内置渐变占位：没有配壁纸时也能看到毛玻璃结构 */
const GRADIENT =
  'linear-gradient(135deg,#0f172a 0%,#1e1b4b 38%,#312e81 62%,#4c1d95 100%)';

function prepareWallpaper(skipData = false, override = null) {
  /* 覆盖优先级：热切换 payload > 命令行 --we/--wallpaper > config.json */
  const ovWe = override?.we ?? getArg('we', null);
  const ovWall = override?.wallpaper ?? getArg('wallpaper', null);
  let p = ovWe
    ? String(ovWe).startsWith('we:')
      ? String(ovWe)
      : `we:${ovWe}`
    : ovWall || cfg.wallpaper || '';
  p = String(p).trim();
  if (!p) {
    log('未配置壁纸，使用内置渐变占位');
    return { kind: 'gradient', url: GRADIENT };
  }

  /* 支持 we:<工坊ID> 或纯数字 ID —— 自动去 Wallpaper Engine 壁纸库里解析 */
  const weMatch = /^we:(.+)$/i.exec(p) || (/^\d{6,}$/.test(p) ? [null, p] : null);
  if (weMatch) {
    const id = String(weMatch[1]).trim();
    const roots = detectRoots(cfg.weRoot);
    if (!roots.length) die('没找到 Wallpaper Engine 工坊目录，请在 config.json 里设 weRoot');
    const hit = findById(roots, id);
    if (!hit) die(`工坊里没有 ID ${id} 这个壁纸`);
    if (hit.kind === 'none') die(`「${hit.title}」无法使用：${hit.note}`);
    if (hit.kind === 'web') die(`「${hit.title}」是网页壁纸，暂不支持`);
    log(`WE 壁纸：${hit.title}（${hit.type}）— ${hit.note}`);
    if (hit.kind === 'scene') {
      /* CSS 层渲染不了 scene.pkg。直接跑 inject.mjs 时降级用预览图；
         想要真·实时渲染请走 start.mjs（mode=auto 或 scene）。 */
      warn(`「${hit.title}」带 scene.pkg，CSS 层只能用预览图近似；实时渲染请用 start.mjs`);
      p = hit.preview && existsSync(hit.preview) ? hit.preview : '';
    } else {
      p = hit.path;
    }
  }

  if (!p || !existsSync(p)) {
    warn(`壁纸文件不存在：${p}（改用渐变占位）`);
    return { kind: 'gradient', url: GRADIENT };
  }

  const ext = extname(p).toLowerCase();
  const size = statSync(p).size;

  if (IMAGE_MIME[ext]) {
    if (skipData) {
      log(`图片：${p}（${(size / 1048576).toFixed(2)}MB，dry-run 不读取内容）`);
      return { kind: 'image', url: `data:${IMAGE_MIME[ext]};base64,<省略>`, size };
    }
    if (size > 20 * 1024 * 1024) {
      warn(`图片 ${(size / 1048576).toFixed(1)}MB 偏大，注入可能变慢；建议压到 8MB 以内`);
    }
    const b64 = readFileSync(p).toString('base64');
    log(`图片已读取：${p}（${(size / 1048576).toFixed(2)}MB）`);
    return { kind: 'image', url: `data:${IMAGE_MIME[ext]};base64,${b64}` };
  }

  if (VIDEO_MIME[ext]) {
    log(`视频壁纸：${p}（将临时起本地静态服务）`);
    return { kind: 'video', path: p, mime: VIDEO_MIME[ext] };
  }

  warn(`不支持的扩展名 ${ext}，改用渐变占位`);
  return { kind: 'gradient', url: GRADIENT };
}

/** 视频需要能通过 http 被渲染进程读到，起一个只监听 127.0.0.1 的最小静态服务 */
function serveVideo(path, mime) {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      try {
        const size = statSync(path).size;
        res.writeHead(200, {
          'Content-Type': mime,
          'Content-Length': size,
          'Cache-Control': 'no-store',
          'Access-Control-Allow-Origin': '*',
        });
        createReadStream(path).pipe(res);
      } catch (err) {
        res.writeHead(500).end(String(err.message));
      }
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, url: `http://127.0.0.1:${port}/wallpaper${extname(path)}` });
    });
  });
}

/* ------------------------------------------------------------- CDP 客户端 */

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();

    ws.addEventListener('message', (ev) => {
      let msg;
      try {
        msg = JSON.parse(typeof ev.data === 'string' ? ev.data : '');
      } catch {
        return;
      }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.error.message} (${msg.error.code})`));
        else resolve(msg.result);
        return;
      }
      if (msg.method) {
        const hs = this.listeners.get(msg.method);
        if (hs) for (const h of hs) h(msg.params);
      }
    });

    ws.addEventListener('close', () => {
      for (const { reject } of this.pending.values()) reject(new Error('CDP 连接已关闭'));
      this.pending.clear();
      this.listeners.forEach((hs) => hs.forEach((h) => h(null)));
    });
  }

  static async open(wsUrl) {
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('连接调试端口超时')), 8000);
      ws.addEventListener('open', () => {
        clearTimeout(t);
        resolve();
      });
      ws.addEventListener('error', (ev) => {
        clearTimeout(t);
        reject(new Error(`WebSocket 错误：${ev?.message ?? '未知'}`));
      });
    });
    return new CDP(ws);
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  on(method, handler) {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set());
    this.listeners.get(method).add(handler);
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* 忽略 */
    }
  }
}

/* 列出可注入的页面目标；ZCode 可能同时开着内嵌浏览器等页面。
 * 端口已由上游等过，这里只等「页面出现」：5 秒上限，前 5 次 300ms、之后 800ms。 */
async function pickTarget() {
  /* 端口已经由上游（mcp-server / launch.bat）等过了，这里只需要等「页面出现」。
     target 一般在窗口创建瞬间就有，所以 5 秒足够；探查间隔前 5 次 300ms、之后 800ms。 */
  const t0 = Date.now();
  const TOTAL = 5000;
  let lastErr = '';
  let attempt = 0;

  while (Date.now() - t0 < TOTAL) {
    attempt += 1;
    let list = null;
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/list`, {
        signal: AbortSignal.timeout(3000),
      });
      if (res.ok) list = await res.json();
      else lastErr = `HTTP ${res.status}`;
    } catch (err) {
      lastErr = err.message;
    }

    const pages = (Array.isArray(list) ? list : []).filter(
      (t) => t.type === 'page' && t.webSocketDebuggerUrl,
    );

    if (pages.length) {
      const score = (t) => {
        const hay = `${t.title ?? ''} ${t.url ?? ''}`.toLowerCase();
        let s = 0;
        if (hay.includes('zcode')) s += 10;
        if ((t.url ?? '').startsWith('devtools://')) s -= 100;
        if ((t.url ?? '').startsWith('file://')) s += 2;
        return s;
      };
      pages.sort((a, b) => score(b) - score(a));
      const picked = pages[0];
      log(
        `注入目标：${picked.title || '(无标题)'}（${Date.now() - t0}ms，第 ${attempt} 次探测）  ${picked.url}`,
      );
      return picked;
    }

    debug(`还没等到页面（第 ${attempt} 次）${lastErr ? '：' + lastErr : ''}`);
    await new Promise((r) => setTimeout(r, attempt < 5 ? 300 : 800));
  }

  die(
    `5 秒内没找到可注入的页面${lastErr ? `（最后错误：${lastErr}）` : ''}。\n` +
      `  请确认 ZCode 是用 launch.bat 或带 --remote-debugging-port=${PORT} 的快捷方式启动的。`,
  );
}

/* ------------------------------------------------------- 生成注入脚本 */

function buildSource(media, videoUrl, opts = OPTS) {
  const { veil: VEIL, panel: PANEL, blur: BLUR, dim: DIM } = opts;
  /* 强调色放进 opts 才支持热改（OPTS.accentLight 会被 restyle 覆盖） */
  const AL = String(opts?.accentLight || ACCENT_LIGHT).trim();
  const AD = String(opts?.accentDark || ACCENT_DARK).trim();
  const a = PANEL;
  const aPanel = Math.min(1, a + 0.04);
  const aCard = Math.max(0, a - 0.12);
  const aInput = Math.min(1, a + 0.06);
  const aPopover = Math.min(1, a + 0.04);
  const aSidebar = Math.min(1, a + 0.02);

  const rgb = (r, g, b, alpha) => `rgba(${r},${g},${b},${alpha.toFixed(3)})`;

  const lightVars = `
    --color-background:${rgb(250, 250, 250, a)}!important;
    --color-background-alt:${rgb(245, 245, 245, aPanel)}!important;
    --color-background-win-alt:${rgb(229, 229, 229, aPanel)}!important;
    --color-panel:${rgb(245, 245, 245, aPanel)}!important;
    --color-sidebar:${rgb(245, 245, 245, aSidebar)}!important;
    --color-header:${rgb(245, 245, 245, aPanel)}!important;
    --color-card:${rgb(255, 255, 255, aCard)}!important;
    --color-input:${rgb(255, 255, 255, aInput)}!important;
    --color-input-focused:${rgb(250, 250, 250, aInput)}!important;
    --color-popover:${rgb(255, 255, 255, aPopover)}!important;
    --color-popover-header:${rgb(245, 245, 245, aPanel)}!important;
    --color-terminal-bg:${rgb(250, 250, 250, a)}!important;
    /* 强调色：按钮 / 链接 / 焦点环 / 拖拽把手 */
    --color-brand:${AL}!important;
    --color-input-border-focused:${AL}!important;
    --color-resize-handle:${AL}!important;
    --color-accent:color-mix(in oklab, ${AL} 12%, transparent)!important;
  `;

  const darkVars = `
    --color-background:${rgb(23, 23, 23, a)}!important;
    --color-background-alt:${rgb(38, 38, 38, aPanel)}!important;
    --color-background-win-alt:${rgb(38, 38, 38, aPanel)}!important;
    --color-panel:${rgb(23, 23, 23, aPanel)}!important;
    --color-sidebar:${rgb(10, 10, 10, aSidebar)}!important;
    --color-header:${rgb(23, 23, 23, aPanel)}!important;
    --color-card:${rgb(38, 38, 38, Math.max(aCard, 0.55))}!important;
    --color-input:${rgb(38, 38, 38, Math.max(aInput, 0.7))}!important;
    --color-input-focused:${rgb(45, 45, 45, Math.max(aInput, 0.75))}!important;
    --color-popover:${rgb(38, 38, 38, Math.max(aPopover, 0.8))}!important;
    --color-popover-header:${rgb(30, 30, 30, Math.max(aPanel, 0.8))}!important;
    --color-terminal-bg:${rgb(18, 18, 18, a)}!important;
    /* 强调色：暗色下用更亮一档的紫，保证在深底上够清楚 */
    --color-brand:${AD}!important;
    --color-input-border-focused:${AD}!important;
    --color-resize-handle:${AD}!important;
    --color-accent:color-mix(in oklab, ${AD} 18%, transparent)!important;
  `;

  const wallpaperCss =
    media.kind === 'video'
      ? `
    body::after{
      content:"";position:fixed;inset:0;z-index:-1;
      background:var(--zw-veil);
      pointer-events:none;
    }
    #zw-video{
      position:fixed;inset:0;width:100%;height:100%;object-fit:cover;
      z-index:-1;pointer-events:none;
      filter:blur(${BLUR}px) brightness(${DIM});
      transform:scale(1.04);
    }
  `
      : `
    /* 遮罩与壁纸合成同一层；用 body 而非 html —— 根元素的负层级会被画到画布外 */
    body::before{
      content:"";position:fixed;inset:0;z-index:-1;
      background-image:linear-gradient(var(--zw-veil),var(--zw-veil)),var(--zw-img,none);
      background-position:center;background-size:cover;background-repeat:no-repeat;
      filter:blur(${BLUR}px) brightness(${DIM});
      transform:scale(1.04);
      pointer-events:none;
    }
  `;

  const css = `
    /* ===== zcode-wallpaper 注入样式 ===== */
    html{ --zw-veil:rgba(255,255,255,${VEIL.toFixed(3)}); }
    html[data-zw-theme="dark"], .dark{ --zw-veil:rgba(0,0,0,${(VEIL * 0.5).toFixed(3)}); }

    ${wallpaperCss}
    html[data-zw-theme="light"]{${lightVars}}
    html[data-zw-theme="dark"], .dark{${darkVars}}
  `;

  const mediaUrl = media.kind === 'image' ? media.url : videoUrl ?? '';
  const kind = media.kind;
  const gradient = GRADIENT;

  const source = `(() => {
  /* 【关键】只在主框架执行。
     这段脚本通过 Page.addScriptToEvaluateOnNewDocument 注册，默认会注入到
     每一个 frame（插件面板、Artifact 预览、内嵌浏览器……）。在 iframe 里
     既没有意义，还会在 document_start 阶段因 documentElement 为 null 崩溃。 */
  try {
    if (window.top !== window) return 'skip-child-frame';
  } catch {
    return 'skip-child-frame';
  }

  const CSS = ${JSON.stringify(css)};
  const KIND = ${JSON.stringify(kind)};
  const URL_ = ${JSON.stringify(mediaUrl)};
  const GRADIENT = ${JSON.stringify(gradient)};

  /* 真正的安装逻辑。抽成函数是因为「刷新后的自动注入」发生在 document_start
     —— 那一刻连 <html> 都还没解析出来，直接干会拿到 null 的 documentElement。 */
  const install = () => {
    const STYLE_ID = 'zw-style';
    const DE = document.documentElement;
    if (!DE) return 'no-document-element';

    /* 1) 样式表 */
    let el = document.getElementById(STYLE_ID);
    if (!el) {
      el = document.createElement('style');
      el.id = STYLE_ID;
      (document.head || DE).appendChild(el);
    }
    el.textContent = CSS;

    /* 2) 壁纸素材 */
    if (KIND === 'image') {
      const applyImg = (u) => DE.style.setProperty('--zw-img', 'url("' + u + '")');
      if (URL_.length > 256 * 1024) {
        /* 大图：CSS 变量值过长会被浏览器静默丢弃，先转成 Blob URL（短地址） */
        fetch(URL_)
          .then((r) => r.blob())
          .then((b) => {
            if (window.__zwBlobUrl) {
              try { URL.revokeObjectURL(window.__zwBlobUrl); } catch {}
            }
            window.__zwBlobUrl = URL.createObjectURL(b);
            applyImg(window.__zwBlobUrl);
          })
          .catch(() => applyImg(URL_));
      } else {
        applyImg(URL_);
      }
    } else if (KIND === 'gradient') {
      DE.style.setProperty('--zw-img', GRADIENT);
    } else if (KIND === 'video') {
      let v = document.getElementById('zw-video');
      if (!v) {
        v = document.createElement('video');
        v.id = 'zw-video';
        v.muted = true;
        v.loop = true;
        v.playsInline = true;
        v.autoplay = true;
        (document.body || DE).prepend(v);
      }
      if (v.src !== URL_) v.src = URL_;
      v.play().catch(() => {});
    }

    /* 2b) 清掉上一种模式的残留 —— 热切换在 video / image 之间互切时会留垃圾 */
    if (KIND !== 'video') {
      const stale = document.getElementById('zw-video');
      if (stale) stale.remove();
    } else {
      DE.style.removeProperty('--zw-img');
    }

    /* 3) 主题跟随：不依赖 ZCode 的 dark class 挂在哪一层 */
    const syncTheme = () => {
      const dark =
        DE.classList.contains('dark') ||
        DE.getAttribute('data-theme') === 'dark' ||
        DE.getAttribute('data-zcode-browser-theme-surface') === 'dark' ||
        (document.body && document.body.classList.contains('dark')) ||
        !!DE.querySelector('.dark');
      const next = dark ? 'dark' : 'light';
      if (DE.getAttribute('data-zw-theme') !== next) DE.setAttribute('data-zw-theme', next);
    };
    syncTheme();

    if (!window.__zwObserver && typeof MutationObserver === 'function') {
      const mo = new MutationObserver(syncTheme);
      mo.observe(DE, { attributes: true, attributeFilter: ['class', 'data-theme', 'data-zcode-browser-theme-surface'] });
      if (document.body) {
        mo.observe(document.body, { attributes: true, attributeFilter: ['class'] });
      }
      window.__zwObserver = mo;
    }

    window.__zwInjected = true;
    return 'ok';
  };

  /* document_start 阶段（刷新/导航后由 addScriptToEvaluateOnNewDocument 触发）：
     根元素可能还不存在 → 等 DOM 解析出来再装，否则整段注入直接失效。 */
  if (!document.documentElement) {
    document.addEventListener('DOMContentLoaded', install, { once: true });
    return 'deferred-until-dom';
  }
  return install();
})()`;

  return { css, source };
}

/* ------------------------------------------------------- 不透明区域探测 */

/** 注入后扫描：找出面积够大、背景仍完全不透明的元素（这些就是"实心块"，要补变量） */
function buildProbeSource() {
  return `(() => {
  const vw = innerWidth, vh = innerHeight;
  const total = vw * vh || 1;
  const rows = [];
  document.querySelectorAll('body *').forEach((el) => {
    const cs = getComputedStyle(el);
    const bg = cs.backgroundColor;
    if (!bg || bg === 'rgba(0, 0, 0, 0)' || bg === 'transparent') return;
    const m = bg.match(/rgba?\\(([^)]+)\\)/);
    if (!m) return;
    const p = m[1].split(',').map((s) => parseFloat(s));
    const alpha = p.length > 3 ? p[3] : 1;
    if (alpha < 0.98) return;                       /* 已是半透明，好 */
    const r = el.getBoundingClientRect();
    if (r.width < 40 || r.height < 24) return;      /* 小控件不管 */
    const ratio = (r.width * r.height) / total;
    if (ratio < 0.015) return;                      /* 面积太小不管 */
    rows.push({
      tag: el.tagName.toLowerCase(),
      cls: String(el.className || '').slice(0, 90),
      bg,
      pct: +(ratio * 100).toFixed(1),
    });
  });
  rows.sort((a, b) => b.pct - a.pct);
  const seen = new Set();
  const out = rows.filter((r) => {
    const k = r.tag + '|' + r.cls + '|' + r.bg;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  }).slice(0, 20);
  return JSON.stringify({ count: rows.length, top: out }, null, 1);
})()`;
}

/* ------------------------------------------------------- 热切换控制通道
 * 实现在 control.mjs（inject-scene.mjs 共用一份），这里只负责起服务 + 处理 /apply。
 */

/* --------------------------------------------------------------- 主流程 */

let videoServer = null;
let currentVideoUrl = null;

async function main() {
  /* 列出本机 Wallpaper Engine 壁纸库 */
  if (LIST_MODE) {
    const roots = detectRoots(cfg.weRoot);
    if (!roots.length) die('没找到 Wallpaper Engine 工坊目录，请在 config.json 里设 weRoot');
    const all = [];
    for (const r of roots) {
      log(`扫描：${r}`);
      all.push(...scan(r));
    }
    const cVideo = all.filter((w) => w.kind === 'video').length;
    const cScene = all.filter((w) => w.kind === 'scene').length;
    const cImage = all.filter((w) => w.kind === 'image').length;
    const cNone = all.length - cVideo - cScene - cImage;
    console.log(
      `\n共 ${all.length} 个壁纸：${cVideo} 视频原片 / ${cScene} 实时渲染 / ${cImage} 预览图近似 / ${cNone} 不支持`,
    );

    let rows = all.filter((w) => w.kind !== 'none' && w.kind !== 'web');
    if (LIST_FILTER) {
      const k = LIST_FILTER.toLowerCase();
      rows = rows.filter((w) => w.title.toLowerCase().includes(k) || w.id.includes(LIST_FILTER));
    }
    rows.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'video' ? -1 : 1;
      return a.title.localeCompare(b.title, 'zh');
    });

    if (!rows.length) {
      console.log('没有匹配的壁纸。');
      return;
    }

    console.log('\n  标记   ID          类型     标题');
    console.log('  ' + '-'.repeat(62));
    for (const w of rows.slice(0, 300)) {
      const mark = w.kind === 'video' ? '✓原片' : w.kind === 'scene' ? '✓实时' : '≈近似';
      console.log(`  ${mark}  ${w.id.padEnd(11)} ${w.type.padEnd(8)} ${w.title}`);
    }
    if (rows.length > 300) console.log(`  …还有 ${rows.length - 300} 个未显示`);
    console.log(
      '\n用法：把 config.json 的 wallpaper 改成 "we:<ID>"，例如 "we:' + rows[0].id + '"\n',
    );
    return;
  }

  // 只看生成的样式，不连接、不注入
  if (hasFlag('dry-run')) {
    const media = prepareWallpaper(true);
    const videoUrl =
      media.kind === 'video' ? `http://127.0.0.1:0/wallpaper${extname(media.path)}` : null;
    const { css } = buildSource(media, videoUrl);
    console.log(
      `--- 壁纸：${media.kind}` +
        (media.kind === 'image' ? `（约 ${(media.size / 1048576).toFixed(2)}MB）` : ''),
    );
    console.log('--- 生成的 CSS ---');
    console.log(css);
    return;
  }

  const media = prepareWallpaper();
  /* 热切换后当前实际在放的素材：restyle（拖滑块）只换样式，必须知道它是什么类型 */
  let curMedia = media;
  let videoUrl = null;

  if (media.kind === 'video') {
    const served = await serveVideo(media.path, media.mime);
    videoServer = served.server;
    videoUrl = served.url;
    currentVideoUrl = served.url;
    log(`视频服务：${videoUrl}`);
  }

  const target = await pickTarget();
  const cdp = await CDP.open(target.webSocketDebuggerUrl);

  await cdp.send('Page.enable');

  const { source } = buildSource(media, videoUrl);

  // 刷新后自动重新注入（只保留最新一份注册，避免拖滑块时越堆越多）
  let autoInjectId = null;
  const registerAuto = async (src) => {
    if (autoInjectId) {
      try {
        await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: autoInjectId });
      } catch {
        /* 旧的可能已经不在了 */
      }
      autoInjectId = null;
    }
    try {
      const r = await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: src });
      autoInjectId = r?.identifier ?? null;
    } catch (err) {
      warn(`注册「刷新后自动注入」失败（不影响本次注入）：${err.message}`);
    }
  };
  await registerAuto(source);

  const inject = async (reason) => {
    const { result } = await cdp.send('Runtime.evaluate', {
      expression: source,
      returnByValue: true,
      awaitPromise: false,
    });
    const value = result?.value ?? 'ok';
    log(`注入（${reason}）：${value}`);
    return value;
  };

  await inject('首次注入');
  const KIND_CN = { video: '视频', image: '图片', gradient: '渐变' };
  status(`壁纸已注入（${KIND_CN[media.kind] || media.kind}）`);

  /* ---- 热切换：进程不重启，直接把新素材 evaluate 进页面 ---- */
  const applyHot = async (payload) => {
    /* ---- 移除壁纸：先把页面还原干净，调用方随后再杀进程 ----
       反过来的话（先杀）就没机会执行这段脚本了，样式会留在页面上。 */
    if (payload?.cleanup) {
      let applied = null;
      try {
        const r = await cdp.send('Runtime.evaluate', {
          expression: CLEANUP_SOURCE,
          returnByValue: true,
        });
        applied = r?.result?.value ?? null;
      } catch (err) {
        return { ok: false, error: err?.message || 'cleanup failed' };
      }
      /* 摘掉「刷新后自动注入」，否则用户一刷新壁纸又回来了 */
      if (autoInjectId) {
        try {
          await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: autoInjectId });
        } catch {
          /* 已经没了 */
        }
        autoInjectId = null;
      }
      try { videoServer?.close(); } catch {}
      videoServer = null;
      currentVideoUrl = null;
      status('壁纸已移除（页面已还原）');
      return { ok: true, cleanup: true, applied };
    }

    /* ---- 只改样式：面板拖 veil / panel / blur / dim 滑块走这里 ----
       不碰视频、图片、canvas，只重写 #zw-style 的内容，
       所以既不会闪一下，也不用重新加载素材。 */
    if (payload?.restyle) {
      if (payload.veil != null) OPTS.veil = clamp(payload.veil, 0, 100) / 100;
      if (payload.panel != null) OPTS.panel = clamp(payload.panel, 0, 100) / 100;
      if (payload.blur != null) OPTS.blur = clamp(payload.blur, 0, 60);
      if (payload.dim != null) OPTS.dim = clamp(payload.dim, 10, 200) / 100;
      const al = normColor(payload.accentLight);
      if (al) OPTS.accentLight = al;
      const ad = normColor(payload.accentDark);
      if (ad) OPTS.accentDark = ad;

      const built = buildSource(curMedia, currentVideoUrl, OPTS);
      const r = await cdp.send('Runtime.evaluate', {
        expression: `(()=>{const el=document.getElementById('zw-style');if(!el)return 'no-style';el.textContent=${JSON.stringify(
          built.css,
        )};return 'ok';})()`,
        returnByValue: true,
      });
      await registerAuto(built.source);
      return { ok: true, hot: true, restyle: true, applied: r?.result?.value };
    }

    const wantId = payload?.id != null ? String(payload.id).replace(/^we:/, '').trim() : null;
    const wantWe = wantId ? `we:${wantId}` : undefined;

    /* 【关键】先用 findById 判真实类型。
       prepareWallpaper 会把 scene 壁纸降级成预览图（或渐变），
       所以不能靠它返回的 kind 来决定「要不要换注入器」——
       否则点 scene 壁纸会被当成"热切成功"，实际切到一张空图。 */
    if (wantId) {
      const hit = findById(detectRoots(cfg.weRoot), wantId);
      if (hit?.kind === 'scene') {
        return { ok: false, needsRestart: true, reason: 'scene-wallpaper' };
      }
      if (hit?.kind === 'none' || hit?.kind === 'web') {
        return { ok: false, error: `「${hit.title}」不可用：${hit.note}` };
      }
    }

    const next = prepareWallpaper(false, { we: wantWe, wallpaper: payload?.wallpaper });
    if (next.kind === 'scene') {
      /* 兜底：正常走不到，findById 已经拦在前面了 */
      return { ok: false, needsRestart: true, reason: 'scene-wallpaper' };
    }
    /* 用户明确点了某张，却解析成了渐变 → 这不是成功，要如实报错 */
    if ((wantId || payload?.wallpaper) && next.kind === 'gradient') {
      return { ok: false, error: '这张壁纸没有可用的图像文件（可能是 scene 且缺预览图）' };
    }

    if (next.kind === 'video') {
      try { videoServer?.close(); } catch {}
      const served = await serveVideo(next.path, next.mime);
      videoServer = served.server;
      currentVideoUrl = served.url;
    } else {
      try { videoServer?.close(); } catch {}
      videoServer = null;
      currentVideoUrl = null;
    }

    if (payload?.veil != null) OPTS.veil = clamp(payload.veil, 0, 100) / 100;
    if (payload?.panel != null) OPTS.panel = clamp(payload.panel, 0, 100) / 100;
    if (payload?.blur != null) OPTS.blur = clamp(payload.blur, 0, 60);
    if (payload?.dim != null) OPTS.dim = clamp(payload.dim, 10, 200) / 100;
    const pal = normColor(payload?.accentLight);
    if (pal) OPTS.accentLight = pal;
    const pad = normColor(payload?.accentDark);
    if (pad) OPTS.accentDark = pad;

    const built = buildSource(next, currentVideoUrl, OPTS);
    await cdp.send('Runtime.evaluate', {
      expression: built.source,
      returnByValue: true,
      awaitPromise: false,
    });
    /* 让「刷新后自动注入」也用上新素材（旧的注册会被替换，不会累积） */
    await registerAuto(built.source);
    curMedia = next;

    log(`热切换 → ${next.kind}`);
    status(`壁纸已切换（${KIND_CN[next.kind] || next.kind}）`);
    return { ok: true, hot: true, kind: next.kind };
  };

  if (PROBE) {
    const { result } = await cdp.send('Runtime.evaluate', {
      expression: buildProbeSource(),
      returnByValue: true,
    });
    console.log('\n===== 仍为不透明底的大块元素（这些就是要补变量的地方）=====');
    console.log(result?.value ?? '(探测返回空)');
    console.log('提示：把上面 cls 里的类名/变量发我，我给您补对应覆盖喵。\n');
  }

  if (SCREENSHOT) {
    // 大图走 Blob 转换是异步的，截图前给它一点时间
    await new Promise((r) => setTimeout(r, 800));
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(SCREENSHOT, Buffer.from(data, 'base64'));
    log(`截图已保存：${SCREENSHOT}`);
  }

  if (!WATCH) {
    // 非 watch 模式：给渲染器一点时间跑完首帧，再断开
    await new Promise((r) => setTimeout(r, 600));
    cdp.close();
    videoServer?.close();
    status('完成（刷新页面后需重新运行，或改用 --watch）');
    return;
  }

  status('常驻中（Ctrl+C 退出）；细节日志在 logs/inject.log');

  /* CDP 心跳：ZCode 关掉后连接会断，这里连续 3 次失联（约 30 秒）就自己退出，
     避免变成没人管的孤儿进程（关机/重启 ZCode 后桌上不会堆一堆 node）。 */
  let missCount = 0;
  const heartbeat = setInterval(async () => {
    try {
      await cdp.send('Runtime.evaluate', { expression: '1', returnByValue: true });
      missCount = 0;
    } catch {
      missCount += 1;
      debug(`CDP 心跳失败 ${missCount}/3`);
      if (missCount >= 3) {
        clearInterval(heartbeat);
        log('CDP 连续失联 3 次，注入器自动退出（ZCode 应该已经关了）');
        clearCtl(process.pid);
        try { videoServer?.close(); } catch {}
        process.exit(0);
      }
    }
  }, 10000);

  /* 热切换控制通道：面板「应用」先走这里，不行才退回重启注入器 */
  const ctl = await startCtl({ handler: applyHot, mode: 'css', cdpPort: PORT });
  if (ctl) log(`控制通道 127.0.0.1:${ctl.port}（热切换可用）`);
  else warn('控制通道没起来，切换壁纸将退回「重启注入器」');

  /* 兜底重注入：正常情况下 addScriptToEvaluateOnNewDocument 会在每个新
     document 自动执行，我们不需要插手；这里只防「脚本没注册上」的情况。 */
  let lastInjectAt = 0;
  const reinject = async (reason) => {
    const now = Date.now();
    if (now - lastInjectAt < 10000) return;
    lastInjectAt = now;
    try {
      await inject(reason);
    } catch (err) {
      warn(`重注入失败：${err.message}`);
    }
  };

  /* 导航：不重注入、不打状态行，只写 debug 日志。
     延迟 1.5 秒做一次「样式在不在」的兜底检查（10 秒节流）。 */
  let lastUrl = '';
  cdp.on('Page.frameNavigated', (params) => {
    if (params?.frame?.parentId) return;      // 子 frame 完全不管
    const url = params?.frame?.url || '';
    if (!url || url === lastUrl) return;      // 同 URL 不重复处理
    lastUrl = url;
    debug(`主框架导航 → ${url.slice(0, 120)}`);
    setTimeout(async () => {
      try {
        const { result } = await cdp.send('Runtime.evaluate', {
          expression: "!!document.getElementById('zw-style')",
          returnByValue: true,
        });
        if (result?.value) return;            // 自动注入已生效，什么都不做
        await reinject('导航后兜底');
      } catch {
        /* 页面正在跳转，等下一次 */
      }
    }, 1500);
  });

  /* 不再监听 Page.loadEventFired：
     它会被「每一个 iframe 的加载」触发，每触发一次就是一次 CDP 往返，
     纯属浪费；而且新 document 靠 addScriptToEvaluateOnNewDocument 就够了。 */

  const shutdown = () => {
    log('正在退出…');
    clearCtl(process.pid);
    cdp.close();
    videoServer?.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  videoServer?.close();
  die(err?.message ?? String(err));
});
