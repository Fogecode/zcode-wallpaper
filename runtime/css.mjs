/**
 * 壁纸注入用的样式生成（inject.mjs / inject-scene.mjs 共用）
 * ------------------------------------------------------------
 * 为什么要共用：
 *   scene 模式（WebWallGL）和 CSS 模式（图片/视频）用的是同一个 canvas 层
 *   之外的「面板半透明」机制。如果 scene 模式不注入这套 CSS 变量，
 *   ZCode 的面板就是不透明纯色，会把 z-index:-2 的 canvas 完整盖住 ——
 *   看起来就像"壁纸没生效"。
 */

export const GRADIENT =
  'linear-gradient(135deg,#0f172a 0%,#1e1b4b 38%,#312e81 62%,#4c1d95 100%)';

/**
 * 「移除壁纸」用的还原脚本（inject.mjs / inject-scene.mjs 共用）。
 * 目标：把注入过的一切抹干净 —— 样式表、视频、scene canvas、主题标记、图片变量，
 * 让 ZCode 回到没装壁纸时的样子（不需要刷新页面）。
 */
export const CLEANUP_SOURCE = `(() => {
  try {
    const DE = document.documentElement;

    /* 1) 样式表（面板半透明变量 + 遮罩层都在这里） */
    const style = document.getElementById('zw-style');
    if (style) style.remove();

    /* 2) 视频壁纸 */
    const v = document.getElementById('zw-video');
    if (v) {
      try { v.pause(); } catch {}
      try { v.removeAttribute('src'); v.load && v.load(); } catch {}
      v.remove();
    }

    /* 3) scene（先 release 引擎实例，再摘 canvas） */
    try {
      const inst = window.__zwScene && window.__zwScene.inst;
      if (inst && typeof inst.release === 'function') inst.release();
    } catch {}
    window.__zwScene = null;
    const canvas = document.getElementById('zw-scene-canvas');
    if (canvas) canvas.remove();

    /* 4) 图片/渐变变量 + 主题标记 */
    DE.style.removeProperty('--zw-img');
    DE.removeAttribute('data-zw-theme');

    /* 5) 主题观察器 / 大图 blob / 注入标记 */
    if (window.__zwObserver) {
      try { window.__zwObserver.disconnect(); } catch {}
      window.__zwObserver = null;
    }
    if (window.__zwBlobUrl) {
      try { URL.revokeObjectURL(window.__zwBlobUrl); } catch {}
      window.__zwBlobUrl = null;
    }
    window.__zwInjected = false;

    return 'cleaned';
  } catch (e) {
    return 'err:' + (e && e.message);
  }
})()`;

const rgb = (r, g, b, alpha) => `rgba(${r},${g},${b},${alpha.toFixed(3)})`;

/**
 * 基础层：主题变量 + 遮罩。两种模式都必须注入。
 * @param {{veil:number,panel:number,blur:number,dim:number,accentLight:string,accentDark:string}} o
 */
export function baseCss(o) {
  const {
    veil: VEIL = 0.1,
    panel: PANEL = 0.3,
    accentLight: ACCENT_LIGHT = '#7c3aed',
    accentDark: ACCENT_DARK = '#a78bfa',
  } = o || {};

  const a = PANEL;
  const aPanel = Math.min(1, a + 0.04);
  const aCard = Math.max(0, a - 0.12);
  const aInput = Math.min(1, a + 0.06);
  const aPopover = Math.min(1, a + 0.04);
  const aSidebar = Math.min(1, a + 0.02);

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
    --color-brand:${ACCENT_LIGHT}!important;
    --color-input-border-focused:${ACCENT_LIGHT}!important;
    --color-resize-handle:${ACCENT_LIGHT}!important;
    --color-accent:color-mix(in oklab, ${ACCENT_LIGHT} 12%, transparent)!important;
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
    --color-brand:${ACCENT_DARK}!important;
    --color-input-border-focused:${ACCENT_DARK}!important;
    --color-resize-handle:${ACCENT_DARK}!important;
    --color-accent:color-mix(in oklab, ${ACCENT_DARK} 18%, transparent)!important;
  `;

  return `
    html{ --zw-veil:rgba(255,255,255,${VEIL.toFixed(3)}); }
    html[data-zw-theme="dark"], .dark{ --zw-veil:rgba(0,0,0,${(VEIL * 0.5).toFixed(3)}); }
    html[data-zw-theme="light"]{${lightVars}}
    html[data-zw-theme="dark"], .dark{${darkVars}}
  `;
}

/** 媒体层：图片/渐变的 body::before，或视频的 <video> + 遮罩 */
export function mediaCss(media, { blur: BLUR = 0, dim: DIM = 1 } = {}) {
  if (media.kind === 'video') {
    return `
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
  `;
  }
  if (media.kind === 'scene') {
    /* scene 的 canvas 自己就是 z-index -2，这里只需要一层遮罩压在上面。
       模糊/亮度只在用户真的调过时才输出 filter —— 否则每帧都多一次合成。 */
    const filter =
      BLUR > 0 || DIM !== 1 ? `filter:blur(${BLUR}px) brightness(${DIM});` : '';
    return `
    body::after{
      content:"";position:fixed;inset:0;z-index:-1;
      background:var(--zw-veil);
      pointer-events:none;
    }
    #zw-scene-canvas{ ${filter} }
  `;
  }
  /* image / gradient：遮罩与壁纸合成同一层；用 body 而非 html */
  return `
    body::before{
      content:"";position:fixed;inset:0;z-index:-1;
      background-image:linear-gradient(var(--zw-veil),var(--zw-veil)),var(--zw-img,none);
      background-position:center;background-size:cover;background-repeat:no-repeat;
      filter:blur(${BLUR}px) brightness(${DIM});
      transform:scale(1.04);
      pointer-events:none;
    }
  `;
}

/**
 * 生成可注入的 CSS 全文。
 * @param {{veil,panel,blur,dim,accentLight,accentDark}} opts
 * @param {object|null} media  传 null 表示"只要基础层"（scene 模式用）
 */
export function buildCss(opts, media = null) {
  const base = baseCss(opts);
  if (!media) return `/* ===== zcode-wallpaper（基础层） ===== */\n${base}`;
  return `/* ===== zcode-wallpaper 注入样式 ===== */\n${base}\n${mediaCss(media, opts)}`;
}

/**
 * 生成安装脚本（含 iframe 守卫、DOM 就绪等待、主题跟随）。
 * @param {{css:string, kind:string, url:string|null, applyMedia:boolean}} o
 */
export function buildInstallSource({ css, kind, url = '', applyMedia = true }) {
  return `(() => {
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
  const URL_ = ${JSON.stringify(url ?? '')};
  const APPLY_MEDIA = ${applyMedia ? 'true' : 'false'};
  const GRADIENT = ${JSON.stringify(GRADIENT)};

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

    /* 2) 壁纸素材（scene 模式跳过，canvas 由 inject-scene 负责） */
    if (APPLY_MEDIA) {
      if (KIND === 'image') {
        const applyImg = (u) => DE.style.setProperty('--zw-img', 'url("' + u + '")');
        if (URL_.length > 256 * 1024) {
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

      /* 2b) 清掉上一种模式的残留 */
      if (KIND !== 'video') {
        const stale = document.getElementById('zw-video');
        if (stale) stale.remove();
      } else {
        DE.style.removeProperty('--zw-img');
      }
    } else {
      /* scene 模式：不要残留的图片层/视频层 */
      const staleVid = document.getElementById('zw-video');
      if (staleVid) staleVid.remove();
      DE.style.setProperty('--zw-img', 'none');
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

    /* 遮挡/最小化时暂停渲染（省电）：
       - scene（WebWallGL）走 inst.pause()/resume()
       - video 走 video.pause()/play()
       Electron 最小化窗口时 document.hidden 会变 true；fail-open，异常一律忽略。 */
    const syncVisibility = () => {
      const hidden = document.hidden;
      try {
        const v = document.getElementById('zw-video');
        if (v) {
          if (hidden) v.pause();
          else if (v.paused) v.play().catch(() => {});
        }
      } catch {}
      try {
        const inst = window.__zwScene && window.__zwScene.inst;
        if (inst) {
          if (hidden) inst.pause();
          else inst.resume();
        }
      } catch {}
    };
    if (!window.__zwVisBound) {
      document.addEventListener('visibilitychange', syncVisibility);
      window.__zwVisBound = true;
    }
    syncVisibility();
    /* scene 是稍后才挂上的，2 秒后再同步一次可见性状态 */
    setTimeout(syncVisibility, 2000);

    window.__zwInjected = true;
    return 'ok';
  };

  /* document_start 阶段：根元素可能还不存在 → 等 DOM 解析出来再装 */
  if (!document.documentElement) {
    document.addEventListener('DOMContentLoaded', install, { once: true });
    return 'deferred-until-dom';
  }
  return install();
})()`;
}
