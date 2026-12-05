#!/usr/bin/env node
/**
 * 构建个人插件市场的产物
 * ------------------------------------------------------------
 * 输出：
 *   dist/zcode-wallpaper-<ver>.zip   插件包（zip 顶层目录 = 插件名）
 *   marketplace.json                 市场清单（含 url + sha256）
 *
 * 用法：node build.mjs
 */

import {
  cpSync,
  mkdirSync,
  rmSync,
  readFileSync,
  writeFileSync,
  statSync,
  existsSync,
} from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_NAME = 'zcode-wallpaper';

/** 市场服务的地址（marketplace.json 里的 zip url 用它拼）
    默认 8898：8899 被 Claudecode 的「图表服务」长期占用，撞端口会让市场返回 404。 */
const PORT = Number(process.env.MARKET_PORT || 8898);
const HOST = `http://127.0.0.1:${PORT}`;

/** 插件静态部分（manifest / skill / README / LICENSE）——
 *  两种布局自动探测：
 *    仓库布局  <根>/market/build.mjs + <根>/plugin/
 *    车间布局  <车间>/plugins-market/build.mjs + <车间>/plugins-market/plugin/ */
const LAYOUT_ROOT = dirname(HERE);
const SRC_PLUGIN =
  [join(LAYOUT_ROOT, 'plugin'), join(HERE, 'plugin')].find((p) =>
    existsSync(join(p, '.zcode-plugin', 'plugin.json')),
  ) ?? join(LAYOUT_ROOT, 'plugin');

/** 运行时来源：两种布局自动探测 ——
 *   仓库布局  <根>/market/build.mjs + <根>/runtime/
 *   车间布局  <车间>/plugins-market/build.mjs + <车间>/scripts/zcode-wallpaper/ */
const SRC_RUNTIME =
  [join(LAYOUT_ROOT, 'runtime'), join(LAYOUT_ROOT, 'scripts', 'zcode-wallpaper')]
    .find((p) => existsSync(join(p, 'start.mjs'))) ?? join(LAYOUT_ROOT, 'runtime');
const RUNTIME_FILES = [
  'start.mjs',
  'inject.mjs',
  'inject-scene.mjs',
  'control.mjs',
  'css.mjs',
  'we.mjs',
  'panel-server.mjs',
  'config.json',
  'launch.bat',
  'cleanup.bat',
  '面板.bat',
  '诊断.bat',
  'panel.html',
  'paste-console.js',
];

const BUILD_DIR = join(HERE, '.build');
const DIST = join(HERE, 'dist');

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

function rmrf(p) {
  try {
    rmSync(p, { recursive: true, force: true });
  } catch {
    /* 忽略 */
  }
}

function main() {
  const meta = JSON.parse(readFileSync(join(SRC_PLUGIN, '.zcode-plugin', 'plugin.json'), 'utf8'));
  const ver = meta.version;
  console.log(`[build] ${PLUGIN_NAME}@${ver}`);

  /* 1. 干净的打包目录 */
  rmrf(BUILD_DIR);
  const stage = join(BUILD_DIR, PLUGIN_NAME);
  mkdirSync(stage, { recursive: true });

  /* 2. 插件静态内容（manifest / skill / README） */
  cpSync(SRC_PLUGIN, stage, { recursive: true });
  console.log('[build] 已复制 plugin/');

  /* 3. 运行时脚本 → bin/ */
  const binDir = join(stage, 'bin');
  mkdirSync(binDir, { recursive: true });
  let copied = 0;
  for (const f of RUNTIME_FILES) {
    const from = join(SRC_RUNTIME, f);
    if (!existsSync(from)) {
      console.warn(`[build] ⚠ 缺少运行时文件，已跳过：${f}`);
      continue;
    }
    cpSync(from, join(binDir, f));
    copied += 1;
  }
  console.log(`[build] 已复制 ${copied}/${RUNTIME_FILES.length} 个运行时文件 → bin/`);

  /* 3b. 面板 UI：侧边栏(ui/panel.html) 和网页版(bin/panel.html) 用同一份真源，
         避免以前"两套界面、参数还不一样"的问题。 */
  const panelSrc = join(SRC_RUNTIME, 'panel.html');
  if (existsSync(panelSrc)) {
    mkdirSync(join(stage, 'ui'), { recursive: true });
    cpSync(panelSrc, join(stage, 'ui', 'panel.html'));
    console.log('[build] 已同步 panel.html → ui/（与网页版同一份）');
  }

  /* 3c. 回写存档：plugin/ui/panel.html 是仓库里的那份，构建时同步真源，
         不然它会停在某个历史版本（这次上传前校对就抓到它漂了）。
         we.mjs 一并回写 plugin/bin/ —— mcp-server import './we.mjs'，
         仓库里的 plugin/bin 要能独立解析，别让人 clone 下来看到断链。 */
  if (existsSync(panelSrc)) {
    cpSync(panelSrc, join(SRC_PLUGIN, 'ui', 'panel.html'));
    cpSync(join(SRC_RUNTIME, 'we.mjs'), join(SRC_PLUGIN, 'bin', 'we.mjs'));
    console.log('[build] 已回写 panel.html → plugin/ui/、we.mjs → plugin/bin/（防漂移）');
  }

  /* 4. 打包 zip（PowerShell Compress-Archive：zip 内顶层就是 zcode-wallpaper/） */
  mkdirSync(DIST, { recursive: true });
  const zipPath = join(DIST, `${PLUGIN_NAME}-${ver}.zip`);
  rmrf(zipPath);
  execFileSync(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      `Compress-Archive -Path '${stage}' -DestinationPath '${zipPath}' -Force`,
    ],
    { stdio: 'inherit' },
  );

  const size = statSync(zipPath).size;
  const hash = sha256(readFileSync(zipPath));
  console.log(`[build] zip  : ${zipPath}`);
  console.log(`[build] 体积 : ${(size / 1024).toFixed(1)} KB`);
  console.log(`[build] sha256: ${hash}`);

  /* 5. 生成市场清单 */
  const mp = {
    name: 'personal',
    description: '个人插件源（本地 http 服务）',
    plugins: [
      {
        name: PLUGIN_NAME,
        version: ver,
        description: meta.description,
        description_i18n: meta.description_i18n,
        author: meta.author,
        category: 'utilities',
        source: {
          source: 'url',
          type: 'zip',
          url: `${HOST}/dist/${PLUGIN_NAME}-${ver}.zip`,
          sha256: hash,
          path: PLUGIN_NAME,
        },
      },
    ],
  };
  writeFileSync(join(HERE, 'marketplace.json'), JSON.stringify(mp, null, 2) + '\n', 'utf8');
  console.log('[build] marketplace.json 已生成');

  // 调试时可 KEEP_STAGE=1 保留 .build 目录
  if (!process.env.KEEP_STAGE) rmrf(BUILD_DIR);
  console.log('\n完成。下一步：双击 serve.bat 起本地市场服务，然后到 ZCode「插件市场 → 个人 → 添加」填：');
  console.log(`  ${HOST}/marketplace.json\n`);
}

main();
