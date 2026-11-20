#!/usr/bin/env node
/**
 * ZCode 壁纸面板（本地网页控制台）
 * ------------------------------------------------------------
 * 浏览器打开 http://127.0.0.1:8892/
 *   · 左：壁纸库网格（工坊 262 个，缩略图即点即用）
 *   · 右：遮罩 / 面板透明度 / 帧率 / 模式
 *   · 点「应用」→ 写 config.json → 重启注入器
 *
 * 只监听 127.0.0.1；不改 ZCode 安装目录。
 *
 * 用法：node panel-server.mjs [--port 8892]
 */

import { createServer } from 'node:http';
import { readFileSync, writeFileSync, existsSync, createReadStream, statSync, mkdirSync } from 'node:fs';
import { join, dirname, basename, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execSync, execFileSync, execFile } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import { detectRoots, scan } from './we.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const getArg = (n, d) => {
  const i = argv.indexOf('--' + n);
  const v = i >= 0 ? argv[i + 1] : undefined;
  return v && !v.startsWith('--') ? v : d;
};

const PORT = Number(getArg('port', 8892));

/* 运行时脚本与配置优先用工作间那份（改了就生效），没有才用插件自带。
   这样面板和 launch.bat 永远操作同一套 config / 同一份代码。 */
const WORKSPACE_DIR =
  process.env.ZW_SCRIPTS || HERE;
const RUNTIME_DIR = existsSync(join(WORKSPACE_DIR, 'start.mjs')) ? WORKSPACE_DIR : HERE;
const CONFIG_PATH = join(RUNTIME_DIR, 'config.json');

/* ------------------------------------------------------------ 配置读写 */

function readCfg() {
  try {
    const raw = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'));
    return Object.fromEntries(Object.entries(raw).filter(([k]) => !k.startsWith('_')));
  } catch {
    return {};
  }
}

/** 保留原有的 _说明 键，只覆盖配置项 */
function writeCfg(patch) {
  let original = {};
  try {
    original = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'));
  } catch {
    /* 忽略 */
  }
  const next = { ...original, ...patch };
  writeFileSync(CONFIG_PATH, JSON.stringify(next, null, 2) + '\n', 'utf8');
}

/* ------------------------------------------------------------ 强调色 */

/** 只接受 #rrggbb（顺手转小写），别把奇怪字符串塞进 CSS */
function normHex(v) {
  const s = String(v ?? '').trim();
  return /^#[0-9a-f]{6}$/i.test(s) ? s.toLowerCase() : null;
}

/** 由主色推出「暗色主题」用的一档：HSL 提亮 18%、略加饱和，保证深底上够清楚 */
function deriveAccentDark(hex) {
  const n = parseInt(hex.slice(1), 16);
  let r = ((n >> 16) & 255) / 255;
  let g = ((n >> 8) & 255) / 255;
  let b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  let l = (max + min) / 2;
  const d = max - min;
  if (d) {
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
    else if (max === g) h = ((b - r) / d + 2) / 6;
    else h = ((r - g) / d + 4) / 6;
  }
  l = Math.min(0.86, l + 0.18);
  s = Math.min(1, s + 0.05);

  const hue2rgb = (p, q, t) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  let R;
  let G;
  let B;
  if (!s) {
    R = G = B = l;
  } else {
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    R = hue2rgb(p, q, h + 1 / 3);
    G = hue2rgb(p, q, h);
    B = hue2rgb(p, q, h - 1 / 3);
  }
  const to = (x) => Math.round(x * 255).toString(16).padStart(2, '0');
  return '#' + to(R) + to(G) + to(B);
}

/**
 * 把请求里的 accentLight 归一化，并补齐 accentDark（改的是同一个对象）。
 * 主色没变时优先沿用 config 里已经调好的暗色，免得每次 Restyle 都重新派生、
 * 把设计好的配色悄悄挪走。
 */
function normalizeAccent(src, current = null) {
  const al = normHex(src?.accentLight);
  if (!al) return null;
  src.accentLight = al;
  const cur = current || {};
  const sameAsCurrent = String(cur.accentLight || '').toLowerCase() === al;
  src.accentDark = normHex(src?.accentDark) || (sameAsCurrent ? normHex(cur.accentDark) : null) || deriveAccentDark(al);
  return src.accentLight;
}

/* -------------------------------------------------------------- 壁纸库 */

let cache = { at: 0, items: [] };

function wallpapers() {
  // 60 秒缓存，避免每次请求都扫 262 个 json
  if (Date.now() - cache.at < 60000 && cache.items.length) return cache.items;
  const roots = detectRoots(readCfg().weRoot);
  const items = [];
  for (const r of roots) items.push(...scan(r));
  cache = { at: Date.now(), items };
  return items;
}

/* ------------------------------------------------------ 注入器进程管理 */

/**
 * 移除壁纸前，先让每个活着的注入器把页面还原（样式表 / 视频 / scene canvas / 主题标记）。
 * 顺序很重要：先杀进程就再没人执行还原脚本了，页面上会留一层死样式（要刷新才消失）。
 * 旧版注入器不认 cleanup，问过 /ping 就跳过 —— 否则它会把 payload 当成"换壁纸"又注一次。
 */
async function tryCleanup() {
  const out = [];
  for (const ctl of liveEntries()) {
    try {
      let features = [];
      try {
        const ping = await fetch(`http://127.0.0.1:${ctl.port}/ping`, {
          signal: AbortSignal.timeout(1500),
        });
        if (ping.ok) features = (await ping.json())?.features || [];
      } catch {
        out.push({ port: ctl.port, ok: false, reason: 'unreachable' });
        continue;
      }
      if (!features.includes('cleanup')) {
        out.push({ port: ctl.port, ok: false, reason: 'old-injector' });
        continue;
      }
      const r = await fetch(`http://127.0.0.1:${ctl.port}/apply`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cleanup: true }),
        signal: AbortSignal.timeout(4000),
      });
      const d = await r.json().catch(() => null);
      out.push({ port: ctl.port, ok: !!(d && d.ok), applied: d?.applied ?? null });
    } catch {
      out.push({ port: ctl.port, ok: false, reason: 'cleanup-failed' });
    }
  }
  return out;
}

function killInjectors() {
  try {
    if (process.platform === 'win32') {
      /* 只杀本插件的注入器：命令行里必须同时出现 zcode-wallpaper 和注入器脚本名。
         以前只匹配 inject.mjs / start.mjs，会把别的项目里同名的启动脚本一起杀掉。 */
      execSync(
        `powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \\"Name='node.exe'\\" | Where-Object { $_.CommandLine -match 'zcode-wallpaper.*(inject(-scene)?\\.mjs|start\\.mjs)' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"`,
        { stdio: 'ignore', timeout: 15000 },
      );
    }
  } catch {
    /* 没有进程也没关系 */
  }
}

let injector = null;

/* -------------------------------------------------- 热切换（不重启注入器）
 * 注入器活着时会在系统 temp 下写 control.json（pid + 随机端口）。
 * 这里读到就直接 POST 过去换素材 —— 进程不动、壁纸不闪。
 * 失败（scene 壁纸 / 注入器没起 / 端口不通）再退回「重启注入器」。
 */
const CONTROL_FILE = join(tmpdir(), 'zcode-wallpaper-control.json');

function readControlEntries() {
  try {
    const raw = JSON.parse(readFileSync(CONTROL_FILE, 'utf8'));
    if (Array.isArray(raw?.entries)) return raw.entries;
    if (raw?.pid && raw?.port) return [raw];
    return [];
  } catch {
    return [];
  }
}

/** 活着、且属于当前 cdpPort 的注入器（真机 9222 / 测试 9333 互不干扰） */
function liveEntries() {
  const wantCdp = Number(readCfg().cdpPort || 9222);
  return readControlEntries().filter((e) => {
    if (!e?.port || !e?.pid) return false;
    try {
      process.kill(e.pid, 0);
    } catch {
      return false; // 写这条记录的注入器已经没了
    }
    return e.cdpPort == null || Number(e.cdpPort) === wantCdp;
  });
}

async function tryHotApply(b) {
  const entries = liveEntries();
  if (!entries.length) return null;

  for (const ctl of entries) {
    try {
      const r = await fetch(`http://127.0.0.1:${ctl.port}/apply`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          id: String(b.id).replace(/^we:/, ''),
          veil: b.veil,
          panel: b.panel,
          blur: b.blur,
          dim: b.dim,
          fps: b.fps,
          accentLight: b.accentLight,
          accentDark: b.accentDark,
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (!r.ok) continue;
      const d = await r.json();
      if (d?.ok) return d;
      /* 明确报错（比如"这张壁纸不可用"）就如实往上抛，别静默走重启 */
      if (d?.error) return { __error: d.error };
      /* needsRestart 之类 → 试下一条，最后走重启注入器 */
    } catch {
      /* 这条不通，试下一条 */
    }
  }
  return null;
}

/**
 * 只改外观（veil / panel / blur / dim）：注入器活着就直接改页面里的样式，
 * 素材不重载、进程不重启。注入器没跑就返回 null —— 调用方不要为此重启它，
 * 因为用户拖滑块时重启才是真正的卡顿来源。
 */
async function tryRestyle(b) {
  const entries = liveEntries();
  if (!entries.length) return null;

  for (const ctl of entries) {
    try {
      /* 先问能力：旧版注入器不认 restyle，会把 payload 当成换壁纸（重载素材、卡一下）。
         宁可不生效，也不要在用户拖滑块时把壁纸重载一遍。 */
      let features = [];
      try {
        const ping = await fetch(`http://127.0.0.1:${ctl.port}/ping`, {
          signal: AbortSignal.timeout(1500),
        });
        if (ping.ok) features = (await ping.json())?.features || [];
      } catch {
        continue;
      }
      if (!features.includes('restyle')) return { __stale: true };

      const r = await fetch(`http://127.0.0.1:${ctl.port}/apply`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          restyle: true,
          veil: b.veil,
          panel: b.panel,
          blur: b.blur,
          dim: b.dim,
          fps: b.fps,
          accentLight: b.accentLight,
          accentDark: b.accentDark,
        }),
        signal: AbortSignal.timeout(4000),
      });
      if (!r.ok) continue;
      const d = await r.json();
      if (d?.ok) return d;
    } catch {
      /* 这条不通，试下一条 */
    }
  }
  return null;
}

function launchInjector() {
  killInjectors();
  /* 不要 detached：detached 时 windowsHide 无效（会弹黑窗），还可能 0x800700e8。
     stdio:'ignore' + windowsHide 才真正静默。 */
  const child = spawn(
    process.execPath,
    [join(RUNTIME_DIR, 'start.mjs'), '--config', CONFIG_PATH],
    {
      cwd: RUNTIME_DIR,
      stdio: 'ignore',
      windowsHide: true,
    },
  );
  child.on('exit', (code) => {
    console.log(`[panel] 注入器已退出（code ${code}）`);
    if (injector && injector.pid === child.pid) injector = null;
  });
  injector = { pid: child.pid, at: Date.now() };
  return child.pid;
}

/* 网页版面板：直接用和侧边栏同一份 HTML（真源在 scripts/panel.html）。
   以前这里内嵌了另一套简化版，两边参数和长相都不一样 —— 现在统一。 */
const PANEL_HTML = join(RUNTIME_DIR, 'panel.html');

function readPanelHtml() {
  try {
    return readFileSync(PANEL_HTML, 'utf8');
  } catch {
    /* 文件没了才用内置兜底 */
    return PAGE;
  }
}

const PAGE = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>ZCode 壁纸</title>
<style>
  :root{
    --bg:#0f1117; --panel:#171a22; --line:#252a36; --fg:#e6e8ee; --dim:#8b93a7;
    --accent:#a78bfa; --accent2:#7c3aed;
  }
  *{box-sizing:border-box}
  body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.5 "Segoe UI","Microsoft YaHei",system-ui,sans-serif;height:100vh;display:flex;flex-direction:column}
  header{padding:14px 18px;border-bottom:1px solid var(--line);display:flex;align-items:center;gap:14px;flex:0 0 auto}
  header h1{font-size:15px;margin:0;font-weight:600}
  header .badge{font-size:11px;color:var(--dim);border:1px solid var(--line);padding:2px 7px;border-radius:99px}
  header input{margin-left:auto;width:240px;background:var(--panel);border:1px solid var(--line);color:var(--fg);border-radius:8px;padding:7px 10px;outline:none}
  header input:focus{border-color:var(--accent)}
  main{flex:1;display:flex;min-height:0}
  .lib{flex:1;overflow:auto;padding:14px}
  .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(168px,1fr));gap:12px}
  .card{background:var(--panel);border:1px solid var(--line);border-radius:10px;overflow:hidden;cursor:pointer;transition:.15s}
  .card:hover{border-color:var(--accent);transform:translateY(-2px)}
  .card.active{border-color:var(--accent);box-shadow:0 0 0 2px color-mix(in oklab,var(--accent) 40%,transparent)}
  .card img{width:100%;aspect-ratio:16/9;object-fit:cover;display:block;background:#000}
  .card .meta{padding:7px 9px}
  .card .t{font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .card .s{font-size:10.5px;color:var(--dim);margin-top:2px}
  .tag{display:inline-block;font-size:10px;padding:1px 5px;border-radius:4px;margin-right:4px}
  .tag.v{background:#065f46;color:#a7f3d0}
  .tag.sc{background:#4c1d95;color:#ddd6fe}
  .side{width:280px;border-left:1px solid var(--line);padding:16px;overflow:auto;flex:0 0 auto}
  .side h2{font-size:12px;text-transform:uppercase;letter-spacing:.08em;color:var(--dim);margin:0 0 10px}
  .row{margin-bottom:16px}
  .row label{display:flex;justify-content:space-between;font-size:12px;margin-bottom:6px}
  .row label b{color:var(--accent);font-weight:600}
  input[type=range]{width:100%;accent-color:var(--accent2)}
  select{width:100%;background:var(--panel);border:1px solid var(--line);color:var(--fg);border-radius:8px;padding:7px 9px}
  button{width:100%;border:0;border-radius:9px;padding:11px;font-size:13px;font-weight:600;cursor:pointer;background:var(--accent2);color:#fff}
  button:hover{filter:brightness(1.12)}
  button.ghost{background:transparent;border:1px solid var(--line);color:var(--dim);margin-top:8px;font-weight:400}
  .status{font-size:11.5px;color:var(--dim);margin-top:12px;min-height:32px;line-height:1.5;word-break:break-all}
  .cur{margin-top:4px;font-size:11.5px;color:var(--accent)}
</style>
</head>
<body>
<header>
  <h1>ZCode 壁纸</h1>
  <span class="badge" id="count">…</span>
  <input id="q" placeholder="搜索标题 / 工坊 ID">
</header>
<main>
  <div class="lib"><div class="grid" id="grid"></div></div>
  <aside class="side">
    <h2>外观</h2>
    <div class="row">
      <label>遮罩浓度 <b><span id="veilV">25</span></b></label>
      <input type="range" id="veil" min="0" max="100" value="25">
    </div>
    <div class="row">
      <label>面板不透明度 <b><span id="panelV">58</span></b></label>
      <input type="range" id="panel" min="0" max="100" value="58">
    </div>
    <div class="row">
      <label>实时帧率上限 <b><span id="fpsV">30</span></b></label>
      <input type="range" id="fps" min="10" max="60" value="30">
    </div>
    <div class="row">
      <label>模式</label>
      <select id="mode">
        <option value="auto">自动（scene 走实时渲染）</option>
        <option value="css">只用 CSS 层</option>
        <option value="scene">强制实时渲染</option>
      </select>
    </div>
    <button id="apply">应用</button>
    <button class="ghost" id="stop">移除壁纸</button>
    <div class="status" id="status"></div>
    <div class="cur" id="cur"></div>
  </aside>
</main>
<script>
let all = [], picked = null, cfg = {};

async function load() {
  const r = await fetch('/api/wallpapers');
  const d = await r.json();
  all = d.items || [];
  document.getElementById('count').textContent = all.length + ' 个壁纸';
  render();
}
function render() {
  const q = document.getElementById('q').value.trim().toLowerCase();
  const list = q ? all.filter(w => w.title.toLowerCase().includes(q) || w.id.includes(q)) : all;
  document.getElementById('grid').innerHTML = list.slice(0, 400).map(w => \`
    <div class="card \${picked === w.id ? 'active' : ''}" data-id="\${w.id}" data-type="\${w.type}" data-kind="\${w.kind}">
      <img loading="lazy" src="/thumb/\${w.id}" alt="">
      <div class="meta">
        <div class="t" title="\${esc(w.title)}">\${esc(w.title)}</div>
        <div class="s">
          \${w.kind === 'video' ? '<span class="tag v">视频</span>' : w.kind === 'scene' ? '<span class="tag sc">场景·实时</span>' : '<span class="tag">预览图</span>'}
          \${w.id}
        </div>
      </div>
    </div>\`).join('');
  document.querySelectorAll('.card').forEach(el => el.onclick = () => {
    picked = el.dataset.id;
    render();
    document.getElementById('cur').textContent = '已选：' + el.querySelector('.t').textContent;
    if (el.dataset.type === 'scene') document.getElementById('mode').value = 'auto';
  });
}
function esc(s) { return String(s).replace(/[<>&"]/g, c => ({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;'}[c])); }

async function apply() {
  if (!picked) return setStatus('先选一张壁纸喵');
  setStatus('应用中…');
  const body = {
    id: picked,
    veil: +document.getElementById('veil').value,
    panel: +document.getElementById('panel').value,
    fps: +document.getElementById('fps').value,
    mode: document.getElementById('mode').value,
  };
  const r = await fetch('/api/apply', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const d = await r.json();
  setStatus(d.ok ? '已应用（注入器已重启）' : '失败：' + d.error);
}

async function stopAll() {
  setStatus('移除中…');
  const r = await fetch('/api/stop', { method: 'POST' });
  const d = await r.json();
  setStatus(d.ok ? '已移除' : '失败：' + d.error);
}

function setStatus(s) { document.getElementById('status').textContent = s; }

['veil','panel','fps'].forEach(k => {
  const el = document.getElementById(k);
  const out = document.getElementById(k + 'V');
  el.oninput = () => { out.textContent = el.value; };
});

document.getElementById('apply').onclick = apply;
document.getElementById('stop').onclick = stopAll;
document.getElementById('q').oninput = () => render();

(async () => {
  const s = await (await fetch('/api/status')).json();
  cfg = s.config || {};
  if (cfg.veil != null) { document.getElementById('veil').value = cfg.veil; document.getElementById('veilV').textContent = cfg.veil; }
  if (cfg.panelOpacity != null) { document.getElementById('panel').value = cfg.panelOpacity; document.getElementById('panelV').textContent = cfg.panelOpacity; }
  if (cfg.sceneFps != null) { document.getElementById('fps').value = cfg.sceneFps; document.getElementById('fpsV').textContent = cfg.sceneFps; }
  if (cfg.mode) document.getElementById('mode').value = cfg.mode;
  const cur = String(cfg.wallpaper || '').replace(/^we:/, '');
  if (cur) picked = cur;
  document.getElementById('cur').textContent = cur ? '当前：' + cur : '';
  await load();
})();
</script>
</body></html>`;

/* ---------------------------------------------------------------- 服务 */

const MIME = { '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif' };

/* ------------------------------------------------------ 缩略图（服务端缩放） */

const THUMB_DIR = join(HERE, 'cache', 'thumbs');
const THUMB_W = 180;

let FFMPEG; // undefined = 还没探测

function findFfmpeg() {
  const cands = [
    join(homedir(), '.dsh-wallpaper-engine', 'ffmpeg', 'ffmpeg.exe'),
    'ffmpeg',
  ];
  for (const c of cands) {
    try {
      execFileSync(c, ['-version'], { stdio: 'ignore', timeout: 3000 });
      return c;
    } catch {
      /* 试下一个 */
    }
  }
  return null;
}

/** 生成或复用缩略图；没有 ffmpeg 就直接返回原图 */
function smallThumb(id, src) {
  const cached = join(THUMB_DIR, id + '.jpg');
  if (existsSync(cached)) return cached;
  if (FFMPEG === undefined) FFMPEG = findFfmpeg();
  if (!FFMPEG) return src;
  try {
    mkdirSync(THUMB_DIR, { recursive: true });
    execFileSync(
      FFMPEG,
      ['-y', '-loglevel', 'error', '-i', src, '-vf', `scale=${THUMB_W}:-2`, '-q:v', '7', cached],
      { timeout: 20000, stdio: 'ignore' },
    );
    return existsSync(cached) ? cached : src;
  } catch {
    return src;
  }
}

/** 一个项目的源预览图 */
function srcOf(w) {
  const cands = [];
  if (w.preview) cands.push(w.preview);
  if (w.dir) cands.push(join(w.dir, 'preview.jpg'), join(w.dir, 'preview.png'));
  return cands.find((f) => f && existsSync(f)) || null;
}

/** 后台预热缩略图：2 并发慢慢生成，不阻塞请求 */
function warmThumbs() {
  if (FFMPEG === undefined) FFMPEG = findFfmpeg();
  if (!FFMPEG) {
    console.log('[panel] 没有 ffmpeg，跳过缩略图预热（会直接使用原图）');
    return;
  }
  const list = wallpapers();
  mkdirSync(THUMB_DIR, { recursive: true });
  let idx = 0;
  let done = 0;
  let skipped = 0;
  let finished = false;
  const CONC = 2;
  const step = () => {
    if (idx >= list.length) {
      /* CONC 个并发各自都会递归到底，只让第一个报完成 */
      if (!finished && done + skipped === list.length) {
        finished = true;
        console.log(`[panel] 缩略图预热完成：生成 ${done} / 已有 ${skipped}`);
      }
      return;
    }
    const w = list[idx];
    idx += 1;
    const cached = join(THUMB_DIR, w.id + '.jpg');
    if (existsSync(cached)) {
      skipped += 1;
      return step();
    }
    const src = srcOf(w);
    if (!src) {
      skipped += 1;
      return step();
    }
    execFile(
      FFMPEG,
      ['-y', '-loglevel', 'error', '-i', src, '-vf', `scale=${THUMB_W}:-2`, '-q:v', '7', cached],
      { timeout: 20000 },
      () => {
        done += 1;
        if (done % 40 === 0) console.log(`[panel] 缩略图预热 ${done}/${list.length}`);
        step();
      },
    );
  };
  for (let i = 0; i < CONC; i += 1) step();
}

/* 缩略图只在「真的有人打开面板」时才预热。
   否则 mcp-server 一启动就会凭空跑一轮 ffmpeg —— 这是之前进程堆积的直接来源之一。 */
let warmStarted = false;
function warmOnce() {
  if (warmStarted) return;
  warmStarted = true;
  setTimeout(warmThumbs, 300);
}

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const p = decodeURIComponent(url.pathname);

  /* 【关键】CORS 预检。
     面板跑在 zcode-sandbox:// 这个自定义 origin 里，POST + content-type:application/json
     会先发 OPTIONS 预检。以前这里没处理 OPTIONS，预检拿到 404 →
     浏览器直接拒发 POST → 面板「应用」永远失败（但 GET 是简单请求，不受影响，
     所以缩略图能显示、列表能加载，唯独点应用没反应）。 */
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'content-type',
      'Access-Control-Max-Age': '86400',
    });
    res.end();
    return;
  }

  if (p === '/' || p === '/index.html') {
    warmOnce(); // 真的有人打开面板了，才值得生成缩略图
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(readPanelHtml());
  }

  if (p === '/api/wallpapers') {
    warmOnce();
    return json(res, 200, { items: wallpapers() });
  }

  if (p === '/api/status') {
    return json(res, 200, { config: readCfg(), injector });
  }

  if (p.startsWith('/thumb/')) {
    const id = basename(p.slice('/thumb/'.length)).replace(/[^\w-]/g, '');
    const hit = wallpapers().find((w) => w.id === id);
    // 优先用 project.json 声明的 preview（视频项目常是 .gif），再退回 preview.jpg
    const candidates = [];
    if (hit && hit.preview) candidates.push(hit.preview);
    if (hit && hit.dir) candidates.push(join(hit.dir, 'preview.jpg'), join(hit.dir, 'preview.png'));
    const src = candidates.find((f) => f && existsSync(f));
    if (!src) {
      res.writeHead(404).end('no thumb');
      return;
    }
    // 有缩图缓存就用缓存；还没有就先给原图（后台预热会补上）
    const cachedThumb = join(THUMB_DIR, id + '.jpg');
    const file = existsSync(cachedThumb) ? cachedThumb : src;
    const st = statSync(file);
    res.writeHead(200, {
      'Content-Type': MIME[extname(file).toLowerCase()] || 'image/jpeg',
      'Content-Length': st.size,
      'Cache-Control': 'max-age=3600',
    });
    return createReadStream(file).pipe(res);
  }

  if (p === '/api/apply' && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => {
      body += c;
      if (body.length > 1e5) req.destroy();
    });
    req.on('end', async () => {
      try {
        const b = JSON.parse(body || '{}');
        if (!b.id) return json(res, 400, { ok: false, error: '缺少 id' });
        normalizeAccent(b, readCfg());
        writeCfg({
          wallpaper: `we:${String(b.id).replace(/^we:/, '')}`,
          veil: Number(b.veil ?? 10),
          panelOpacity: Number(b.panel ?? 30),
          sceneFps: Number(b.fps ?? 30),
          mode: String(b.mode || 'auto'),
          ...(b.blur != null ? { blur: Number(b.blur) } : {}),
          ...(b.dim != null ? { dim: Number(b.dim) } : {}),
          ...(b.accentLight ? { accentLight: b.accentLight, accentDark: b.accentDark } : {}),
        });

        /* 1) 先试热切换：注入器活着就直接换素材，不重启、不闪 */
        const hot = await tryHotApply(b);
        if (hot?.ok) return json(res, 200, { ok: true, hot: true, kind: hot.kind });
        if (hot?.__error) return json(res, 200, { ok: false, error: hot.__error });

        /* 2) 不行（scene 壁纸 / 注入器没起）→ 退回重启注入器 */
        const pid = launchInjector();
        return json(res, 200, { ok: true, hot: false, pid });
      } catch (e) {
        return json(res, 500, { ok: false, error: e.message });
      }
    });
    return;
  }

  /* 只改外观：滑块实时生效走这里。注入器没跑就是「记下来、下次启动生效」，
     绝不为了改一个透明度去重启注入器（那才叫卡）。 */
  if (p === '/api/restyle' && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => {
      body += c;
      if (body.length > 1e5) req.destroy();
    });
    req.on('end', async () => {
      try {
        const b = JSON.parse(body || '{}');
        const patch = {};
        if (b.veil != null) patch.veil = Number(b.veil);
        if (b.panel != null) patch.panelOpacity = Number(b.panel);
        if (b.blur != null) patch.blur = Number(b.blur);
        if (b.dim != null) patch.dim = Number(b.dim);
        if (b.fps != null) patch.sceneFps = Number(b.fps);
        if (normalizeAccent(b, readCfg())) {
          patch.accentLight = b.accentLight;
          patch.accentDark = b.accentDark;
        }
        if (Object.keys(patch).length) writeCfg(patch);

        const r = await tryRestyle(b);
        if (r?.ok) return json(res, 200, { ok: true, hot: true, restyle: true });
        return json(res, 200, { ok: false, reason: r?.__stale ? 'old-injector' : 'no-injector' });
      } catch (e) {
        return json(res, 500, { ok: false, error: e.message });
      }
    });
    return;
  }

  if (p === '/api/stop' && req.method === 'POST') {
    /* 1) 先还原页面（样式/video/canvas/主题标记），2) 再杀注入器。
       顺序反了就没人执行还原脚本，页面会留一层死样式。 */
    const cleaned = await tryCleanup();
    killInjectors();
    return json(res, 200, { ok: true, cleaned });
  }

  res.writeHead(404).end('not found');
});

server.listen(PORT, '127.0.0.1', () => {
  console.log('┌────────────────────────────────────────────┐');
  console.log('│ ZCode 壁纸面板                              │');
  console.log(`│ http://127.0.0.1:${PORT}/                          │`);
  console.log('└────────────────────────────────────────────┘');
  const n = wallpapers().length;
  console.log(`[panel] 壁纸库：${n} 个（缩略图在首次打开面板后才生成）`);
  console.log('[panel] Ctrl+C 停止');
});

/* 父进程（mcp-server / 启动它的壳）退出后自己退出，避免成为孤儿进程。
   之前 detached + unref 的组合导致 ZCode 关了它还活着，越积越多。 */
const PARENT = process.ppid;
if (PARENT && PARENT > 1) {
  setInterval(() => {
    try {
      process.kill(PARENT, 0);
    } catch {
      console.log('[panel] 父进程已退出，面板服务随之退出');
      process.exit(0);
    }
  }, 5000).unref();
}
