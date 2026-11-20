#!/usr/bin/env node
/**
 * ZCode Scene 壁纸注入器（WebWallGL 实时渲染）
 * ------------------------------------------------------------
 * 把 Wallpaper Engine 的 scene.pkg 真正渲染出来（图层/粒子/效果），
 * 渲染引擎是 MIT 开源的 npm 包 `webwallgl`（dsh 那套用的同一个）。
 *
 * 用法：
 *   node inject-scene.mjs                        # 用 config/默认 ID 注入
 *   node inject-scene.mjs --id 1577720896        # 指定工坊 ID
 *   node inject-scene.mjs --fps 24               # 限帧（默认 30）
 *   node inject-scene.mjs --stop                 # 移除 scene 层，恢复 CSS 壁纸
 *
 * 前置：ZCode 带 --remote-debugging-port 启动（见 launch.bat）
 */

import { createServer } from 'node:http';
import { existsSync, createReadStream, statSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join, dirname, extname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { startControlServer as startCtl, clearControl as clearCtl } from './control.mjs';
import { buildCss, buildInstallSource, CLEANUP_SOURCE } from './css.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const getArg = (n, d) => {
  const i = argv.indexOf('--' + n);
  const v = i >= 0 ? argv[i + 1] : undefined;
  return v && !v.startsWith('--') ? v : d;
};
const hasFlag = (n) => argv.includes('--' + n);

const CDP_PORT = Number(getArg('port', 9222));
const WE_ID = String(getArg('id', '1577720896')).replace(/^we:/, '').trim();
const SERVICE_PORT = Number(getArg('service-port', 8891));
/* 帧率上限：挂载时用，运行中可通过 restyle（面板 fps 滑块）热改 —— 所以是 let */
let FPS = Number(getArg('fps', 30));
const STOP = hasFlag('stop');

/* 引擎目录：--engine > 环境变量 > dsh 默认位置 */
const ENGINE_DIR = String(
  getArg('engine', process.env.WEBWALLGL_DIR || join(homedir(), '.dsh/profiles/desktop/node_modules/webwallgl')),
);
/* 壁纸目录：start.mjs 会传 --dir（来自 we.mjs 的真实扫描结果）；直跑时用
   环境变量 ZW_WALL_DIR 或必须显式 --dir —— 不再内置任何具体机器路径。 */
const WALL_DIR_ARG = String(getArg('dir', process.env.ZW_WALL_DIR || ''));
if (!STOP && !WALL_DIR_ARG) {
  die('缺少壁纸目录：请用 start.mjs 启动（自动探测），或传 --dir <工坊项目目录>');
}
const WALL_DIR = String(getArg('dir', null) || WALL_DIR_ARG);
/* 工坊根目录：热切换时要能指向任意项目（/wall/<id>/<file>） */
const WALL_ROOT = String(getArg('wall-root', null) || dirname(WALL_DIR));

/* ---------------------------------------------------------------- 外观参数
 * scene 模式同样需要这套参数：面板半透明变量不注入的话，ZCode 面板是实心
 * 纯色，会把 z-index:-2 的 canvas 完整盖住 —— 看起来就像"壁纸没生效"。
 */
const CONFIG_PATH = join(HERE, 'config.json');
let CFG = {};
try {
  CFG = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'));
} catch {
  /* 没 config 也能跑，用默认值 */
}
const clampN = (n, lo, hi) => Math.min(hi, Math.max(lo, Number.isFinite(+n) ? +n : lo));
/* 只接受 #rrggbb */
const normColor = (v) => {
  const s = String(v ?? '').trim();
  return /^#[0-9a-f]{6}$/i.test(s) ? s.toLowerCase() : null;
};

const OPTS = {
  veil: clampN(getArg('veil', CFG.veil ?? 10), 0, 100) / 100,
  panel: clampN(getArg('panel', CFG.panelOpacity ?? 30), 0, 100) / 100,
  blur: clampN(getArg('blur', CFG.blur ?? 0), 0, 60),
  dim: clampN(getArg('dim', CFG.dim ?? 100), 10, 200) / 100,
  accentLight: String(CFG.accentLight || '#7c3aed').trim(),
  accentDark: String(CFG.accentDark || '#a78bfa').trim(),
};

/** 生成并注入「面板半透明 + 遮罩」那层 CSS（不含媒体，scene 的媒体是 canvas） */
function buildSceneCssSource() {
  const css = buildCss(OPTS, { kind: 'scene' });
  return buildInstallSource({ css, kind: 'scene', applyMedia: false });
}

const log = (s) => console.log(`[scene] ${s}`);
const die = (s) => {
  console.error(`[scene] ✖ ${s}`);
  process.exit(1);
};

/* ---------------------------------------------------------------- 单实例锁
 * 与 inject.mjs 共用 cache/inject.lock —— 任何模式都只允许一个注入器。
 * --stop / --no-lock 不参与加锁。
 */
if (!STOP && !hasFlag('no-lock')) {
  const LOCK_FILE = join(HERE, 'cache', 'inject.lock');
  const readPid = () => {
    try {
      const pid = Number(readFileSync(LOCK_FILE, 'utf8').trim());
      return Number.isFinite(pid) && pid > 0 ? pid : null;
    } catch {
      return null;
    }
  };
  const alive = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (err) {
      return err.code === 'EPERM';
    }
  };
  const held = readPid();
  if (held && held !== process.pid && alive(held)) {
    console.error(`[scene] 已有注入器在运行（pid ${held}），本次不重复启动。`);
    console.error('  强制多开请加 --no-lock');
    process.exit(0);
  }
  try {
    mkdirSync(join(HERE, 'cache'), { recursive: true });
    writeFileSync(LOCK_FILE, String(process.pid), 'utf8');
  } catch {
    /* 写不进锁也不阻止运行 */
  }
  const release = () => {
    try {
      if (readPid() === process.pid) rmSync(LOCK_FILE, { force: true });
    } catch {
      /* 忽略 */
    }
  };
  process.on('exit', release);
  process.on('SIGINT', release);
  process.on('SIGTERM', release);
}

/* ------------------------------------------------------------ 资源服务 */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.pkg': 'application/octet-stream',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.tex': 'application/octet-stream',
};

function sendFile(res, file, req) {
  if (!existsSync(file)) {
    res.writeHead(404).end('not found');
    return;
  }
  const st = statSync(file);
  const headers = {
    'Content-Type': MIME[extname(file).toLowerCase()] || 'application/octet-stream',
    'Content-Length': st.size,
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store',
  };
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  createReadStream(file).pipe(res);
}

function startService() {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      let p = '/';
      try {
        p = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
      } catch {
        res.writeHead(400).end('bad');
        return;
      }
      if (p === '/engine/webwallgl.global.min.js') {
        return sendFile(res, join(ENGINE_DIR, 'webwallgl.global.min.js'), req);
      }
      if (p.startsWith('/wall/')) {
        /* /wall/<id>/<file>：热切换时要能指向任意工坊项目 */
        const parts = p.slice('/wall/'.length).split('/');
        if (parts.length === 2) {
          const pid = basename(parts[0]);
          const file = basename(parts[1]);
          return sendFile(res, join(WALL_ROOT, pid, file), req);
        }
      }
      res.writeHead(404).end('not found');
    });
    server.on('error', (err) => {
      if (err.code === 'EADDRINUSE') reject(new Error(`端口 ${SERVICE_PORT} 被占用`));
      else reject(err);
    });
    server.listen(SERVICE_PORT, '127.0.0.1', () => resolve(server));
  });
}

/* ---------------------------------------------------------------- CDP */

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.handlers = new Map();
    ws.addEventListener('message', (ev) => {
      let m;
      try {
        m = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (m.id && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id);
        this.pending.delete(m.id);
        if (m.error) reject(new Error(m.error.message));
        else resolve(m.result);
        return;
      }
      if (m.method) {
        const hs = this.handlers.get(m.method);
        if (hs) for (const h of hs) h(m.params);
      }
    });
    ws.addEventListener('close', () => {
      for (const { reject } of this.pending.values()) reject(new Error('CDP 已关闭'));
      this.pending.clear();
    });
  }

  on(method, handler) {
    if (!this.handlers.has(method)) this.handlers.set(method, new Set());
    this.handlers.get(method).add(handler);
  }

  static async open(url) {
    const ws = new WebSocket(url);
    await new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('连接超时')), 8000);
      ws.addEventListener('open', () => {
        clearTimeout(t);
        res();
      });
      ws.addEventListener('error', () => {
        clearTimeout(t);
        rej(new Error('WebSocket 错误'));
      });
    });
    return new CDP(ws);
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* 忽略 */
    }
  }
}

async function pickTarget() {
  /* 端口已由上游等过，这里只等页面出现 —— 5 秒足够，前 5 次 300ms、之后 800ms */
  const t0 = Date.now();
  const TOTAL = 5000;
  let lastErr = '';
  let attempt = 0;

  while (Date.now() - t0 < TOTAL) {
    attempt += 1;
    let list = null;
    try {
      const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`, {
        signal: AbortSignal.timeout(3000),
      });
      if (r.ok) list = await r.json();
      else lastErr = `HTTP ${r.status}`;
    } catch (e) {
      lastErr = e.message;
    }

    const pages = (Array.isArray(list) ? list : []).filter(
      (t) => t.type === 'page' && t.webSocketDebuggerUrl,
    );

    if (pages.length) {
      const score = (t) => {
        const hay = `${t.title || ''} ${t.url || ''}`.toLowerCase();
        let s = 0;
        if (hay.includes('zcode')) s += 10;
        if ((t.url || '').includes('app.asar')) s += 8;
        if ((t.url || '').startsWith('devtools://')) s -= 100;
        return s;
      };
      pages.sort((a, b) => score(b) - score(a));
      log(`目标：${(pages[0].url || '').slice(0, 70)}（${Date.now() - t0}ms，第 ${attempt} 次探测）`);
      return pages[0];
    }

    await new Promise((r) => setTimeout(r, attempt < 5 ? 300 : 800));
  }

  die(
    `5 秒内没找到可注入的页面${lastErr ? `（最后错误：${lastErr}）` : ''}。\n` +
      `  请确认 ZCode 带 --remote-debugging-port=${CDP_PORT} 启动。`,
  );
}

/* ------------------------------------------------------------ 注入脚本 */

function buildMountSource(base, id = WE_ID) {
  return `(async () => {
  const ENGINE = ${JSON.stringify(base + '/engine/webwallgl.global.min.js')};
  const WALL = ${JSON.stringify(base + '/wall/' + id)};
  const DE = document.documentElement;

  // 1. 关掉 CSS 壁纸图（保留 body::before 的遮罩层）
  DE.style.setProperty('--zw-img', 'none');

  // 2. 移除可能存在的旧 scene / 旧视频壁纸（视频是 -1，会盖住 -2 的 canvas）
  const oldVid = document.getElementById('zw-video');
  if (oldVid) oldVid.remove();
  const old = document.getElementById('zw-scene-canvas');
  if (old) old.remove();
  if (window.__zwScene && window.__zwScene.inst) {
    try { window.__zwScene.inst.release(); } catch {}
  }

  // 3. canvas：z-index -2，遮罩（body::before，-1）会压在上面
  const canvas = document.createElement('canvas');
  canvas.id = 'zw-scene-canvas';
  canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;z-index:-2;pointer-events:none;display:block;background:transparent';
  document.body.prepend(canvas);

  // 4. 加载引擎（UMD → window.WebWallGL）
  if (!window.WebWallGL) {
    const src = await (await fetch(ENGINE)).text();
    new Function(src)();
  }
  if (!window.WebWallGL) throw new Error('引擎未能挂载到 window.WebWallGL');

  const { createScene, httpSource } = window.WebWallGL;

  // 5. 创建并加载场景
  const inst = createScene(canvas, {
    fit: 'cover',
    fps: ${FPS},
    onDiagnostic: (m) => { window.__zwSceneLog = (window.__zwSceneLog || []).concat(String(m).slice(0, 200)).slice(-40); },
  });
  await inst.load(httpSource(WALL));

  window.__zwScene = { inst, canvas };
  return JSON.stringify({ ok: true, w: canvas.width, h: canvas.height, dpr: devicePixelRatio });
})()`;
}

const STOP_SOURCE = `(() => {
  const c = document.getElementById('zw-scene-canvas');
  if (c) c.remove();
  if (window.__zwScene && window.__zwScene.inst) {
    try { window.__zwScene.inst.release(); } catch {}
  }
  window.__zwScene = null;
  // 恢复 CSS 壁纸（交给 inject.mjs 的 --watch 重注入，或手动跑一次）
  document.documentElement.style.removeProperty('--zw-img');
  return 'scene-stopped';
})()`;

/* --------------------------------------------------------------- 主流程 */

async function main() {
  const target = await pickTarget();
  log(`目标：${(target.url || '').slice(0, 80)}`);
  const cdp = await CDP.open(target.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');

  if (STOP) {
    const r = await cdp.send('Runtime.evaluate', { expression: STOP_SOURCE, returnByValue: true });
    log(`已移除：${r.result?.value ?? 'ok'}（重新跑 inject.mjs 可恢复 CSS 壁纸）`);
    cdp.close();
    return;
  }

  /* 检查资源 */
  if (!existsSync(join(ENGINE_DIR, 'webwallgl.global.min.js'))) {
    die(`找不到引擎：${ENGINE_DIR}\\webwallgl.global.min.js（先装 dsh 壁纸插件，或 npm i webwallgl）`);
  }
  if (!existsSync(join(WALL_DIR, 'scene.pkg')) && !existsSync(join(WALL_DIR, 'scene.json'))) {
    die(`工坊项目 ${WE_ID} 没有 scene.pkg / scene.json：${WALL_DIR}`);
  }

  const server = await startService();
  const base = `http://127.0.0.1:${SERVICE_PORT}`;
  log(`资源服务：${base}`);

  /* 【关键】先注入面板半透明 CSS。
     不做这一步，ZCode 的面板是不透明纯色，会把 z-index:-2 的 canvas 完整盖住，
     用户看到的就是"实时壁纸没生效"。 */
  try {
    await cdp.send('Runtime.evaluate', {
      expression: buildSceneCssSource(),
      returnByValue: true,
    });
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: buildSceneCssSource(),
    });
    log('面板样式已注入（半透明 + 遮罩 + 主题跟随）');
  } catch (e) {
    log(`⚠ 面板样式注入失败：${e.message}（画面可能被面板挡住）`);
  }

  /** 挂载场景：首次和「页面刷新后」共用同一段逻辑 */
  async function remount(reason) {
    try {
      await cdp.send('Runtime.evaluate', { expression: buildSceneCssSource(), returnByValue: true });
    } catch {
      /* CSS 失败不影响挂载 */
    }
    const t0 = Date.now();
    const res = await cdp.send('Runtime.evaluate', {
      expression: buildMountSource(base, WE_ID),
      returnByValue: true,
      awaitPromise: false,
    });
    if (res?.exceptionDetails) {
      const d = res.exceptionDetails;
      log(`⚠ 挂载失败（${reason}）：${(d.text || d.exception?.description || '').slice(0, 200)}`);
      return false;
    }
    /* load() 的 Promise 挂在首帧上不 resolve，所以只能轮询 __zwScene */
    for (let i = 0; i < 30; i += 1) {
      await new Promise((r) => setTimeout(r, 1000));
      const st = await cdp.send('Runtime.evaluate', {
        expression: `JSON.stringify({
          has: !!(window.__zwScene && window.__zwScene.inst),
          canvas: (() => { const c = document.getElementById('zw-scene-canvas'); return c ? c.width + 'x' + c.height : null; })()
        })`,
        returnByValue: true,
      });
      let v = {};
      try {
        v = JSON.parse(st?.result?.value || '{}');
      } catch {
        /* 忽略 */
      }
      if (v.has) {
        log(`场景已挂载（${((Date.now() - t0) / 1000).toFixed(1)}s）：canvas ${v.canvas}　[${reason}]`);
        return true;
      }
    }
    log(`⚠ ${reason}：30 秒内没等到 __zwScene，请看屏幕确认`);
    return false;
  }

  await remount('首次挂载');

  /* 刷新/导航后自动重挂 —— 否则用户一刷新 ZCode，canvas 就没了 */
  try {
    await cdp.send('Page.enable');
    let lastUrl = '';
    let remounting = false;
    cdp.on('Page.frameNavigated', (params) => {
      if (params?.frame?.parentId) return; // 子 frame 不管
      const url = params?.frame?.url || '';
      if (!url || url === lastUrl) return;
      lastUrl = url;
      if (remounting) return;
      remounting = true;
      log('主框架导航 → 1.5 秒后重挂场景…');
      setTimeout(async () => {
        try {
          await remount('刷新后重挂');
        } finally {
          remounting = false;
        }
      }, 1500);
    });
    /* 连接断开（ZCode 关了）就退出，不留孤儿 */
    cdp.on('Page.frameDetached', () => {});
  } catch (e) {
    log(`⚠ 无法监听页面导航：${e.message}`);
  }

  /* ---- 热切换：scene → scene（面板点「应用」走这里，不重启进程） ---- */
  const applyScene = async (payload) => {
    /* ---- 移除壁纸：先还原页面（样式/canvas/主题标记），调用方随后杀进程 ---- */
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
      log(`页面已还原：${applied}`);
      return { ok: true, cleanup: true, applied };
    }

    /* ---- 只改样式：面板拖 veil / panel / blur / dim 滑块走这里 ----
       场景 canvas 不重挂，只重写面板透明度/遮罩/滤镜那层 CSS。 */
    if (payload?.restyle) {
      if (payload.veil != null) OPTS.veil = clampN(payload.veil, 0, 100) / 100;
      if (payload.panel != null) OPTS.panel = clampN(payload.panel, 0, 100) / 100;
      if (payload.blur != null) OPTS.blur = clampN(payload.blur, 0, 60);
      if (payload.dim != null) OPTS.dim = clampN(payload.dim, 10, 200) / 100;
      const al = normColor(payload.accentLight);
      if (al) OPTS.accentLight = al;
      const ad = normColor(payload.accentDark);
      if (ad) OPTS.accentDark = ad;

      /* 帧率：引擎实例有 setFps()，就地生效、不重挂载 */
      let fpsApplied = null;
      if (payload.fps != null) {
        FPS = Math.round(clampN(payload.fps, 1, 120));
        try {
          const r = await cdp.send('Runtime.evaluate', {
            returnByValue: true,
            expression: `(()=>{const i=window.__zwScene&&window.__zwScene.inst;
              if(!i||typeof i.setFps!=='function')return 'no-inst';
              i.setFps(${FPS});return 'ok';})()`,
          });
          fpsApplied = r?.result?.value ?? null;
        } catch {
          /* 页面正在跳转，帧率下次挂载生效 */
        }
      }

      try {
        await cdp.send('Runtime.evaluate', {
          expression: buildSceneCssSource(),
          returnByValue: true,
        });
        return { ok: true, hot: true, restyle: true, kind: 'scene', fps: FPS, fpsApplied };
      } catch (err) {
        return { ok: false, error: err?.message || 'restyle failed' };
      }
    }

    const id = String(payload?.id ?? '')
      .replace(/^we:/, '')
      .trim();
    if (!id) return { ok: false, error: 'missing id' };

    const dir = join(WALL_ROOT, id);
    const hasPkg = existsSync(join(dir, 'scene.pkg')) || existsSync(join(dir, 'scene.json'));
    if (!hasPkg) {
      /* 不是 scene 壁纸 → 让调用方换成 CSS 注入器 */
      return { ok: false, needsRestart: true, reason: 'not-a-scene' };
    }

    /* 先卸旧的（release + 移除 canvas） */
    try {
      await cdp.send('Runtime.evaluate', { expression: STOP_SOURCE, returnByValue: true });
    } catch {
      /* 页面正在跳转 */
    }

    /* 参数可能跟着变：重新注入面板样式 */
    if (payload?.veil != null) OPTS.veil = clampN(payload.veil, 0, 100) / 100;
    if (payload?.panel != null) OPTS.panel = clampN(payload.panel, 0, 100) / 100;
    const pal = normColor(payload?.accentLight);
    if (pal) OPTS.accentLight = pal;
    const pad = normColor(payload?.accentDark);
    if (pad) OPTS.accentDark = pad;
    if (payload?.fps != null) FPS = Math.round(clampN(payload.fps, 1, 120));
    try {
      await cdp.send('Runtime.evaluate', { expression: buildSceneCssSource(), returnByValue: true });
    } catch {
      /* 忽略 */
    }

    /* 再挂新的 */
    const res = await cdp.send('Runtime.evaluate', {
      expression: buildMountSource(base, id),
      returnByValue: true,
      awaitPromise: false,
    });
    if (res?.exceptionDetails) {
      return { ok: false, error: res.exceptionDetails.text || 'mount failed' };
    }

    /* 轮询确认（最多 20 秒） */
    for (let i = 0; i < 20; i += 1) {
      await new Promise((r) => setTimeout(r, 1000));
      const st = await cdp.send('Runtime.evaluate', {
        expression: `JSON.stringify({
          has: !!(window.__zwScene && window.__zwScene.inst),
          canvas: (() => { const c = document.getElementById('zw-scene-canvas'); return c ? c.width + 'x' + c.height : null; })()
        })`,
        returnByValue: true,
      });
      let v = {};
      try {
        v = JSON.parse(st.result?.value || '{}');
      } catch {
        /* 忽略 */
      }
      if (v.has) {
        log(`热切换 → scene ${id}（${v.canvas}）`);
        return { ok: true, hot: true, kind: 'scene', canvas: v.canvas };
      }
    }
    log(`热切换 ${id} 已下发，20 秒内没等到挂载确认`);
    return { ok: true, hot: true, kind: 'scene', pending: true };
  };

  const ctl = await startCtl({ handler: applyScene, mode: 'scene', cdpPort: CDP_PORT });
  if (ctl) log(`控制通道 127.0.0.1:${ctl.port}（scene 热切换可用）`);

  /* CDP 心跳：ZCode 关掉后连接断，连续 3 次失联就自己退出，不留孤儿 */
  let missCount = 0;
  const heartbeat = setInterval(async () => {
    try {
      await cdp.send('Runtime.evaluate', { expression: '1', returnByValue: true });
      missCount = 0;
    } catch {
      missCount += 1;
      if (missCount >= 3) {
        clearInterval(heartbeat);
        log('CDP 连续失联 3 次，scene 注入器自动退出（ZCode 应该已经关了）');
        clearCtl(process.pid);
        try { server.close(); } catch {}
        process.exit(0);
      }
    }
  }, 10000);

  // 挂在进程上，Ctrl+C 时收尾
  const shutdown = () => {
    log('收尾…');
    clearCtl(process.pid);
    cdp.close();
    server.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  log('scene 已在运行。保持这个窗口别关（Ctrl+C 停掉并关闭资源服务）。');
  log('想移除：node inject-scene.mjs --stop');
}

main().catch((e) => die(e?.message ?? String(e)));
