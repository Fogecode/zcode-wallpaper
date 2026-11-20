/**
 * ZCode 壁纸 —— DevTools Console 快速验证版
 * ------------------------------------------------------------
 * 用途：不重启 ZCode，直接在开发者工具里粘贴，立刻看效果。
 *
 * 用法：
 *   1. 在 ZCode 里按 Ctrl+Shift+I（或 F12）打开 DevTools
 *   2. 切到 Console，把本文件**全部内容**粘进去回车
 *   3. 看效果；想撤掉就再粘：window.__zwRemove()
 *
 * 想用自定义图片：
 *   把下面的 WALLPAPER 改成图片的 http(s) 地址，或者 data URL。
 *   （Console 里读不到本地文件，所以这里只接受 URL / data URL；
 *     想直接用本地文件请用 launch.bat + inject.mjs）
 */

(() => {
  // ← 这里填你的图片地址（http(s) 或 data:image/...;base64,xxx）；留空 = 内置渐变
  const WALLPAPER = '';

  const GRADIENT = 'linear-gradient(135deg,#0f172a 0%,#1e1b4b 38%,#312e81 62%,#4c1d95 100%)';

  // 调这几项看效果：veil 遮罩浓度、panel 面板不透明度、blur 壁纸模糊、dim 亮度
  const VEIL = 0.14;
  const PANEL = 0.42;
  const BLUR = 0;
  const DIM = 1;

  // 强调色：哥特小黑猫的紫罗兰（浅色底深一点、暗色底亮一点）
  const ACCENT_LIGHT = '#7c3aed';
  const ACCENT_DARK = '#a78bfa';

  const a = PANEL;
  const aPanel = Math.min(1, a + 0.04);
  const aCard = Math.max(0, a - 0.12);
  const aInput = Math.min(1, a + 0.06);
  const aPopover = Math.min(1, a + 0.04);
  const aSidebar = Math.min(1, a + 0.02);
  const rgb = (r, g, b, alpha) => `rgba(${r},${g},${b},${alpha.toFixed(3)})`;

  const css = `
    html { --zw-veil: rgba(255,255,255,${VEIL}); }
    html[data-zw-theme="dark"], .dark { --zw-veil: rgba(0,0,0,${VEIL * 0.5}); }

    /* 遮罩与壁纸合成同一层；用 body 而非 html —— 根元素的负层级会被画到画布外 */
    body::before {
      content: ""; position: fixed; inset: 0; z-index: -1;
      background-image: linear-gradient(var(--zw-veil), var(--zw-veil)), var(--zw-img, none);
      background-position: center; background-size: cover; background-repeat: no-repeat;
      filter: blur(${BLUR}px) brightness(${DIM});
      transform: scale(1.04);
      pointer-events: none;
    }

    :root[data-zw-theme="light"] {
      --color-background:${rgb(250, 250, 250, a)}!important;
      --color-background-alt:${rgb(245, 245, 245, aPanel)}!important;
      --color-background-win-alt:${rgb(229, 229, 229, aPanel)}!important;
      --color-panel:${rgb(245, 245, 245, aPanel)}!important;
      --color-sidebar:${rgb(245, 245, 245, aSidebar)}!important;
      --color-header:${rgb(245, 245, 245, aPanel)}!important;
      --color-card:${rgb(255, 255, 255, aCard)}!important;
      --color-input:${rgb(255, 255, 255, aInput)}!important;
      --color-popover:${rgb(255, 255, 255, aPopover)}!important;
      --color-terminal-bg:${rgb(250, 250, 250, a)}!important;
      --color-brand:${ACCENT_LIGHT}!important;
      --color-input-border-focused:${ACCENT_LIGHT}!important;
      --color-resize-handle:${ACCENT_LIGHT}!important;
      --color-accent:color-mix(in oklab, ${ACCENT_LIGHT} 12%, transparent)!important;
    }
    :root[data-zw-theme="dark"],
    .dark {
      --color-background:${rgb(23, 23, 23, a)}!important;
      --color-background-alt:${rgb(38, 38, 38, aPanel)}!important;
      --color-background-win-alt:${rgb(38, 38, 38, aPanel)}!important;
      --color-panel:${rgb(23, 23, 23, aPanel)}!important;
      --color-sidebar:${rgb(10, 10, 10, aSidebar)}!important;
      --color-header:${rgb(23, 23, 23, aPanel)}!important;
      --color-card:${rgb(38, 38, 38, Math.max(aCard, .55))}!important;
      --color-input:${rgb(38, 38, 38, Math.max(aInput, .7))}!important;
      --color-popover:${rgb(38, 38, 38, Math.max(aPopover, .8))}!important;
      --color-terminal-bg:${rgb(18, 18, 18, a)}!important;
      --color-brand:${ACCENT_DARK}!important;
      --color-input-border-focused:${ACCENT_DARK}!important;
      --color-resize-handle:${ACCENT_DARK}!important;
      --color-accent:color-mix(in oklab, ${ACCENT_DARK} 18%, transparent)!important;
    }
  `;

  const DE = document.documentElement;

  let style = document.getElementById('zw-style');
  if (!style) {
    style = document.createElement('style');
    style.id = 'zw-style';
    (document.head || DE).appendChild(style);
  }
  style.textContent = css;

  DE.style.setProperty('--zw-img', WALLPAPER ? `url("${WALLPAPER}")` : GRADIENT);

  const syncTheme = () => {
    const dark =
      DE.classList.contains('dark') ||
      DE.getAttribute('data-theme') === 'dark' ||
      DE.getAttribute('data-zcode-browser-theme-surface') === 'dark' ||
      (document.body && document.body.classList.contains('dark')) ||
      !!DE.querySelector('.dark');
    DE.setAttribute('data-zw-theme', dark ? 'dark' : 'light');
  };
  syncTheme();

  if (!window.__zwObserver && typeof MutationObserver === 'function') {
    const mo = new MutationObserver(syncTheme);
    mo.observe(DE, {
      attributes: true,
      attributeFilter: ['class', 'data-theme', 'data-zcode-browser-theme-surface'],
    });
    if (document.body) mo.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    window.__zwObserver = mo;
  }

  // 撤销入口
  window.__zwRemove = () => {
    document.getElementById('zw-style')?.remove();
    document.getElementById('zw-video')?.remove();
    DE.style.removeProperty('--zw-img');
    DE.removeAttribute('data-zw-theme');
    window.__zwObserver?.disconnect();
    delete window.__zwObserver;
    console.log('[zcode-wallpaper] 已撤销');
  };

  console.log('[zcode-wallpaper] 注入完成。撤销请执行：window.__zwRemove()');
})();
