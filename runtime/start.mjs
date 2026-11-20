#!/usr/bin/env node
/**
 * ZCode 壁纸统一入口
 * ------------------------------------------------------------
 * 按 config.json 自动选择注入方式：
 *   scene 壁纸            → inject-scene.mjs（WebWallGL 真实时渲染）
 *   视频 / 图片 / 渐变     → inject.mjs --watch（CSS 背景层）
 *
 * launch.bat 只负责把 ZCode 带调试端口拉起来，然后调本脚本。
 *
 * 用法：
 *   node start.mjs
 *   node start.mjs --config other.json
 *
 * config.json 相关字段：
 *   wallpaper   "we:<ID>" 或本地路径
 *   mode        auto | css | scene
 *   sceneFps    实时渲染帧率上限（默认 30）
 *   cdpPort     调试端口（默认 9222）
 */

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { detectRoots, findById } from './we.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const getArg = (n, d) => {
  const i = argv.indexOf('--' + n);
  const v = i >= 0 ? argv[i + 1] : undefined;
  return v && !v.startsWith('--') ? v : d;
};

const CONFIG_PATH = getArg('config', join(HERE, 'config.json'));
let cfg;
try {
  cfg = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'));
} catch (e) {
  console.error(`[start] ✖ 读配置失败：${e.message}`);
  process.exit(1);
}

const mode = String(cfg.mode || 'auto').toLowerCase();
const wallpaper = String(cfg.wallpaper || '').trim();
const port = String(cfg.cdpPort || 9222);
const fps = String(cfg.sceneFps || 30);

/* 判断壁纸类型 */
let sceneId = null;
let sceneDir = null;
if (wallpaper) {
  const m = /^we:(.+)$/i.exec(wallpaper) || (/^\d{6,}$/.test(wallpaper) ? [null, wallpaper] : null);
  if (m) {
    const id = String(m[1]).trim();
    const hit = findById(detectRoots(cfg.weRoot), id);
    if (hit) {
      console.log(`[start] 壁纸：${hit.title}（${hit.type}）— ${hit.note}`);
      /* 用 kind 判定，不再比较 type 字符串（WE 的 project.json 里
         "Scene"/"scene" 大小写混用，之前一类壁纸永远进不了实时渲染）。
         kind === 'scene' 表示目录里确实有 scene.pkg。 */
      if (hit.kind === 'scene') {
        sceneId = id;
        sceneDir = hit.dir;
      }
    } else {
      console.log(`[start] ⚠ 工坊里没找到 ID ${id}`);
    }
  } else {
    console.log(`[start] 壁纸：${wallpaper}`);
  }
} else {
  console.log('[start] 未配置壁纸（将使用渐变占位）');
}

/* 决定用哪套 */
let useScene;
if (mode === 'scene') useScene = true;
else if (mode === 'css') useScene = false;
else useScene = Boolean(sceneId);

if (useScene && !sceneId) {
  console.error('[start] ✖ mode=scene 但当前壁纸不是工坊 scene 项目');
  process.exit(1);
}

const args = useScene
  ? [join(HERE, 'inject-scene.mjs'), '--id', sceneId, '--dir', sceneDir, '--fps', fps, '--port', port]
  : [join(HERE, 'inject.mjs'), '--port', port, '--watch'];

console.log(`[start] 模式：${useScene ? 'scene 实时渲染（WebWallGL）' : 'CSS 壁纸层'}`);
console.log('[start] 启动注入器…\n');

const child = spawn(process.execPath, args, { stdio: 'inherit', windowsHide: true });

child.on('exit', (code, signal) => {
  process.exit(code ?? (signal ? 1 : 0));
});
child.on('error', (err) => {
  console.error('[start] ✖ 启动失败：', err.message);
  process.exit(1);
});

/* Ctrl+C 转发给子进程 */
const forward = () => {
  try {
    child.kill('SIGINT');
  } catch {
    /* 忽略 */
  }
};
process.on('SIGINT', forward);
process.on('SIGTERM', forward);
