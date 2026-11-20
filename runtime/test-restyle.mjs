#!/usr/bin/env node
/**
 * 一次性回归：外观滑块「实时生效」通道
 * ------------------------------------------------------------
 * 完全隔离：
 *   - 测试用 Chromium 跑 9333，不碰真机 9222
 *   - 测试用面板服务跑 8893 + 临时运行目录，不碰真机 8892 / config.json
 *
 * 验的内容：
 *   1. injector /apply {restyle:true} 只改 #zw-style，不动 --zw-img
 *   2. 改后的 CSS 里 veil / blur / dim 数值正确
 *   3. panel-server /api/restyle 能转发到注入器，且写的是测试 config
 */

import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';

const HERE = dirname(fileURLToPath(import.meta.url));
/* 被测源码 = 本文件所在目录（跨机器可用），可用环境变量 ZW_SRC 覆盖 */
const SRC = process.env.ZW_SRC || HERE;
/* 临时运行目录放系统 temp —— 以前放在真源目录下的 rt/，测试残留会污染仓库 */
const RT = join(tmpdir(), 'zw-restyle-test-rt');
const CHROME = join(
  process.env.LOCALAPPDATA,
  'ms-playwright/chromium-1248/chrome-win64/chrome.exe',
);
const CDP = 9333;
const PANEL = 8893;

const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

const procs = [];
let LAST_INJ_OUT = '';
function killAll() {
  for (const p of procs) {
    try { p.kill(); } catch {}
  }
}

async function cdpEval(wsUrl, expression) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = (e) => rej(new Error('ws error: ' + (e?.message || 'unknown')));
  });
  const id = 1;
  const done = new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('cdp timeout')), 8000);
    ws.onmessage = (ev) => {
      let m;
      try { m = JSON.parse(ev.data); } catch { return; }
      if (m.id === id) {
        clearTimeout(t);
        res(m);
      }
    };
  });
  ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
  const m = await done;
  ws.close();
  if (m.error) throw new Error(m.error.message);
  if (m.result?.exceptionDetails) throw new Error(m.result.exceptionDetails.text || 'exception');
  return m.result?.result?.value;
}

async function waitJson(url, ms = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (r.ok) return await r.json();
    } catch {}
    await sleep(250);
  }
  throw new Error('timeout waiting ' + url);
}

async function main() {
  const realCfg = join(SRC, 'config.json');
  const realHash = sha(realCfg);

  /* ---------- 准备临时运行目录（面板服务用，避免写真实 config） */
  rmSync(RT, { recursive: true, force: true });
  mkdirSync(RT, { recursive: true });
  for (const f of [
    'panel-server.mjs', 'panel.html', 'inject.mjs', 'inject-scene.mjs', 'control.mjs',
    'css.mjs', 'we.mjs', 'start.mjs',
  ]) cpSync(join(SRC, f), join(RT, f));

  const testCfg = {
    cdpPort: CDP,
    wallpaper: '',
    veil: 10,
    panelOpacity: 30,
    blur: 0,
    dim: 100,
    sceneFps: 30,
    mode: 'auto',
    /* 留空走 we.mjs 的常见路径自动探测；也可以用环境变量 STEAM_WE_ROOT 指定 */
    weRoot: process.env.STEAM_WE_ROOT || '',
  };
  writeFileSync(join(RT, 'config.json'), JSON.stringify(testCfg, null, 2));

  /* ---------- Chromium（headless，9333） */
  const profile = join(tmpdir(), 'zw-restyle-profile');
  rmSync(profile, { recursive: true, force: true });
  const chrome = spawn(
    CHROME,
    ['--headless=new', `--remote-debugging-port=${CDP}`, `--user-data-dir=${profile}`,
      '--no-first-run', '--no-default-browser-check', 'about:blank'],
    { stdio: 'ignore', windowsHide: true },
  );
  procs.push(chrome);

  const list = await waitJson(`http://127.0.0.1:${CDP}/json/list`);
  const page = list.find((t) => t.type === 'page');
  if (!page) throw new Error('没有可注入的页面');
  check('Chromium 目标页就绪', true, page.url);

  /* ---------- 注入器（9333，--no-lock，gradient 占位） */
  const inj = spawn(
    process.execPath,
    [join(SRC, 'inject.mjs'), '--config', join(RT, 'config.json'), '--port', String(CDP), '--no-lock', '--watch'],
    { cwd: SRC, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
  );
  procs.push(inj);
  inj.stdout.on('data', (d) => { LAST_INJ_OUT += d; });
  inj.stderr.on('data', (d) => { LAST_INJ_OUT += d; });

  /* 等控制通道登记（只认活着的 pid —— 控制文件里可能留着上一轮的死条目） */
  const ctlFile = join(tmpdir(), 'zcode-wallpaper-control.json');
  const alive = (pid) => {
    try { process.kill(pid, 0); return true; } catch { return false; }
  };
  let ctl = null;
  for (let i = 0; i < 60 && !ctl; i += 1) {
    await sleep(250);
    try {
      const raw = JSON.parse(readFileSync(ctlFile, 'utf8'));
      const entries = Array.isArray(raw?.entries) ? raw.entries : raw?.port ? [raw] : [];
      ctl = entries.find((e) => Number(e.cdpPort) === CDP && alive(e.pid));
    } catch {}
    if (inj.exitCode != null && inj.exitCode !== 0) break;
  }
  if (!ctl) {
    console.log('--- 注入器输出 ---\n' + injOut.slice(-3000));
    throw new Error('注入器没登记控制通道');
  }
  check('注入器控制通道登记', true, `port ${ctl.port}`);

  /* 等首次注入完成 */
  await sleep(1500);
  const style0 = await cdpEval(page.webSocketDebuggerUrl, `document.getElementById('zw-style')?.textContent || ''`);
  check('样式已注入', style0.includes('zcode-wallpaper'), `${style0.length} 字节`);
  check('初始 veil=0.100', style0.includes('rgba(255,255,255,0.100)'));
  const img0 = await cdpEval(page.webSocketDebuggerUrl, `document.documentElement.style.getPropertyValue('--zw-img')`);
  check('素材层 --zw-img 已设置', !!img0, img0.slice(0, 40));

  /* ---------- restyle */
  const r1 = await fetch(`http://127.0.0.1:${ctl.port}/apply`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ restyle: true, veil: 55, panel: 70, blur: 8, dim: 80 }),
  });
  const d1 = await r1.json();
  check('restyle 接口返回 ok', !!d1.ok && d1.restyle === true, JSON.stringify(d1));

  const style1 = await cdpEval(page.webSocketDebuggerUrl, `document.getElementById('zw-style')?.textContent || ''`);
  check('veil 已改 0.550', style1.includes('rgba(255,255,255,0.550)'));
  check('blur/brightness 已改 8px/0.8', style1.includes('blur(8px) brightness(0.8)'));
  check('面板透明度已改 0.700', style1.includes('rgba(23,23,23,0.700)'));

  const img1 = await cdpEval(page.webSocketDebuggerUrl, `document.documentElement.style.getPropertyValue('--zw-img')`);
  check('restyle 未动素材层', img1 === img0, `前后一致=${img1 === img0}`);

  /* ---------- panel-server /api/restyle */
  const panel = spawn(
    process.execPath,
    [join(RT, 'panel-server.mjs'), '--port', String(PANEL)],
    { cwd: RT, env: { ...process.env, ZW_SCRIPTS: RT }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
  );
  procs.push(panel);
  let panelOut = '';
  panel.stdout.on('data', (d) => { panelOut += d; });
  panel.stderr.on('data', (d) => { panelOut += d; });
  await sleep(1200);

  const r2 = await fetch(`http://127.0.0.1:${PANEL}/api/restyle`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'zcode-sandbox://x' },
    body: JSON.stringify({ veil: 22, panel: 44, blur: 3, dim: 120 }),
  });
  const d2 = await r2.json();
  check('面板 /api/restyle 转发成功', r2.ok && d2.ok === true, JSON.stringify(d2));

  const style2 = await cdpEval(page.webSocketDebuggerUrl, `document.getElementById('zw-style')?.textContent || ''`);
  check('面板改的 veil=0.220 已生效', style2.includes('rgba(255,255,255,0.220)'));
  check('面板改的 dim=1.2 已生效', style2.includes('brightness(1.2)'));

  const rtCfg = JSON.parse(readFileSync(join(RT, 'config.json'), 'utf8'));
  check('测试 config 已记录滑块值', rtCfg.veil === 22 && rtCfg.panelOpacity === 44 && rtCfg.blur === 3 && rtCfg.dim === 120, JSON.stringify({ veil: rtCfg.veil, panel: rtCfg.panelOpacity, blur: rtCfg.blur, dim: rtCfg.dim }));

  /* ---------- 强调色（主色 + 自动派生暗色） ---------- */
  const r3 = await fetch(`http://127.0.0.1:${PANEL}/api/restyle`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'zcode-sandbox://x' },
    body: JSON.stringify({ accentLight: '#10b981' }),
  });
  const d3 = await r3.json();
  check('面板强调色转发成功', d3.ok === true, JSON.stringify(d3));

  const style3 = await cdpEval(page.webSocketDebuggerUrl, `document.getElementById('zw-style')?.textContent || ''`);
  check('浅色强调色 #10b981 生效', style3.includes('--color-brand:#10b981!important'));

  const rtCfg2 = JSON.parse(readFileSync(join(RT, 'config.json'), 'utf8'));
  check(
    'cfg 记录 accentLight + 派生 accentDark',
    rtCfg2.accentLight === '#10b981' && /^#[0-9a-f]{6}$/.test(String(rtCfg2.accentDark || '')),
    JSON.stringify({ light: rtCfg2.accentLight, dark: rtCfg2.accentDark }),
  );
  check('暗色派生色与主色不同（提亮）', rtCfg2.accentDark !== '#10b981');
  check('暗色主题块用了派生色', style3.includes(`--color-brand:${rtCfg2.accentDark}!important`));

  /* 同一个主色再设一次：不能把已经定好的暗色重新派生（会悄悄漂移） */
  await fetch(`http://127.0.0.1:${PANEL}/api/restyle`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ accentLight: '#10b981' }),
  });
  const rtCfg3 = JSON.parse(readFileSync(join(RT, 'config.json'), 'utf8'));
  check('同色重复设置不漂移', rtCfg3.accentDark === rtCfg2.accentDark, `${rtCfg2.accentDark} → ${rtCfg3.accentDark}`);

  /* 非法颜色必须被拒（不能拼进 CSS） */
  const r4 = await fetch(`http://127.0.0.1:${PANEL}/api/restyle`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ accentLight: 'red;background:url(evil)' }),
  });
  const d4 = await r4.json();
  const style4 = await cdpEval(page.webSocketDebuggerUrl, `document.getElementById('zw-style')?.textContent || ''`);
  check('非法颜色被忽略（CSS 未被污染）', !style4.includes('evil') && d4.ok === true, JSON.stringify(d4));

  /* ---------- 预检（CORS）也要通 */
  const pre = await fetch(`http://127.0.0.1:${PANEL}/api/restyle`, {
    method: 'OPTIONS',
    headers: { origin: 'zcode-sandbox://x', 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' },
  });
  check('CORS 预检 204', pre.status === 204, `status ${pre.status}`);

  /* ---------- 移除壁纸：页面必须还原干净 ---------- */
  const r5 = await fetch(`http://127.0.0.1:${ctl.port}/apply`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ cleanup: true }),
  });
  const d5 = await r5.json();
  check('cleanup 返回 ok', !!d5.ok && d5.cleanup === true, JSON.stringify(d5));

  const state = JSON.parse(
    await cdpEval(page.webSocketDebuggerUrl, `JSON.stringify({
      style: !!document.getElementById('zw-style'),
      video: !!document.getElementById('zw-video'),
      canvas: !!document.getElementById('zw-scene-canvas'),
      img: document.documentElement.style.getPropertyValue('--zw-img'),
      theme: document.documentElement.getAttribute('data-zw-theme'),
      injected: !!window.__zwInjected
    })`),
  );
  check('样式表已移除', state.style === false);
  check('素材变量 --zw-img 已清空', state.img === '');
  check('主题标记已移除', state.theme === null);
  check('注入标记已复位', state.injected === false);
  check('无残留视频/画布', state.video === false && state.canvas === false);

  /* 真实流程是「先还原、再杀注入器」：CDP 会话一断，注册的自动注入也会一起失效。
     所以这里也先杀掉测试注入器，再刷新验证不会自己回来。 */
  inj.kill();
  await new Promise((r) => { inj.once('exit', r); setTimeout(r, 3000); });
  await sleep(400);
  await cdpEval(page.webSocketDebuggerUrl, `location.reload()`);
  await sleep(1800);
  const revived = await cdpEval(page.webSocketDebuggerUrl, `!!document.getElementById('zw-style')`);
  check('移除后刷新不会自己回来', revived === false);

  const realAfter = sha(realCfg);
  check('真实 config.json 未被改动', realAfter === realHash);
}

main()
  .catch((e) => {
    console.error('\n✖ 测试异常：' + (e?.stack || e));
    results.push({ name: 'harness', ok: false, detail: String(e?.message || e) });
  })
  .finally(async () => {
    killAll();
    await sleep(400);
    const bad = results.filter((r) => !r.ok);
    console.log(`\n${results.length - bad.length}/${results.length} 通过`);
    process.exit(bad.length ? 1 : 0);
  });
