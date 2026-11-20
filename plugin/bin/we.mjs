/**
 * Wallpaper Engine 壁纸库扫描
 * ------------------------------------------------------------
 * 只读 project.json，不碰大文件，262 个项目也是毫秒级。
 * 用途：给 inject.mjs 提供「按 ID 选壁纸」和「列出壁纸库」。
 */

import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';

/** 常见 Steam 库位置（workshop/content/431960 是 Wallpaper Engine 的 AppID） */
const COMMON_ROOTS = [
  'D:\\Steam\\steamapps\\workshop\\content\\431960',
  'C:\\Program Files (x86)\\Steam\\steamapps\\workshop\\content\\431960',
  'C:\\Steam\\steamapps\\workshop\\content\\431960',
  'D:\\Program Files (x86)\\Steam\\steamapps\\workshop\\content\\431960',
  'E:\\Steam\\steamapps\\workshop\\content\\431960',
  'F:\\Steam\\steamapps\\workshop\\content\\431960',
];

const VIDEO_EXT = ['.mp4', '.webm', '.m4v'];

function isDir(p) {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/**
 * 找出可用的工坊目录：配置优先，其次常见路径。
 * @param {string} [cfgRoot] config.json 里显式指定的根目录
 */
export function detectRoots(cfgRoot) {
  const cands = [];
  if (cfgRoot) cands.push(cfgRoot);
  cands.push(...COMMON_ROOTS);
  // 从安装目录反推一级（.../steamapps/common/wallpaper_engine → .../steamapps/workshop/...）
  for (const p of [...cands]) {
    const m = p.replace(/[\\/]common[\\/]wallpaper_engine[\\/]?$/i, '');
    if (m !== p) cands.push(join(m, 'steamapps', 'workshop', 'content', '431960'));
  }
  return [...new Set(cands)].filter(isDir);
}

/** 判定一个项目对我们可用到什么程度 */
function classify(meta, dir) {
  const type = String(meta.type || '').toLowerCase();
  const file = String(meta.file || '');
  const filePath = file ? join(dir, file) : null;
  const preview = meta.preview ? join(dir, meta.preview) : null;
  const fext = extname(file).toLowerCase();

  if (type === 'video' || VIDEO_EXT.includes(fext)) {
    if (filePath && existsSync(filePath)) {
      return { kind: 'video', usePath: filePath, note: '原片直放' };
    }
  }
  if (type === 'scene') {
    /* 关键：WE 的 scene 项目真正能渲染的凭据是 scene.pkg（project.json 里
       的 file 字段常写成 "scene.json"，那个文件通常根本不存在，别被它骗）。
       以前这里不看 pkg，导致 180 个可实时渲染的壁纸全被降级成"预览图近似"。 */
    const pkgPath = join(dir, 'scene.pkg');
    const jsonPath = join(dir, 'scene.json');
    const hasPkg =
      existsSync(pkgPath) ||
      existsSync(jsonPath) ||
      Boolean(filePath && fext === '.pkg' && existsSync(filePath));
    if (hasPkg) {
      return { kind: 'scene', usePath: dir, note: '实时渲染（WebWallGL）' };
    }
    if (preview && existsSync(preview)) {
      return { kind: 'image', usePath: preview, note: '近似·用预览图（缺 scene.pkg）' };
    }
    return { kind: 'none', usePath: null, note: '场景壁纸但缺 scene.pkg 与预览图' };
  }
  if (type === 'web') {
    return { kind: 'web', usePath: filePath, note: '暂不支持网页壁纸' };
  }
  if (type === 'application') {
    return { kind: 'none', usePath: null, note: '不支持（要启动第三方程序）' };
  }
  // preset / picture 等：有预览图就先当图用
  if (preview && existsSync(preview)) {
    return { kind: 'image', usePath: preview, note: '近似·预览图' };
  }
  return { kind: 'none', usePath: null, note: '无可直接使用的文件' };
}

/**
 * 扫描一个工坊根目录。
 * @returns {Array<{id,title,type,kind,path,note,tags,rating}>}
 */
export function scan(root) {
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const dir = join(root, ent.name);
    const pj = join(dir, 'project.json');
    if (!existsSync(pj)) continue;
    let meta;
    try {
      meta = JSON.parse(readFileSync(pj, 'utf8'));
    } catch {
      continue;
    }
    const c = classify(meta, dir);
    out.push({
      id: ent.name,
      title: String(meta.title || ent.name),
      // 统一小写：WE 的 project.json 里有的写 "Scene" 有的写 "scene"，
      // 之前直接把原始值透出去，`type === 'scene'` 在部分壁纸上永远不成立。
      type: String(meta.type || '?').toLowerCase(),
      kind: c.kind,
      path: c.usePath,
      // 预览图：project.json 里声明的文件名（视频项目可能是 .gif）
      preview: meta.preview ? join(dir, meta.preview) : null,
      note: c.note,
      tags: Array.isArray(meta.tags) ? meta.tags : [],
      rating: meta.contentrating || '',
      dir,
    });
  }
  return out;
}

/** 在若干根目录里按 ID 找项目 */
export function findById(roots, id) {
  for (const root of roots) {
    const dir = join(root, String(id));
    const pj = join(dir, 'project.json');
    if (!existsSync(pj)) continue;
    let meta;
    try {
      meta = JSON.parse(readFileSync(pj, 'utf8'));
    } catch {
      continue;
    }
    const c = classify(meta, dir);
    return {
      id: String(id),
      title: String(meta.title || id),
      // 统一小写：WE 的 project.json 里有的写 "Scene" 有的写 "scene"，
      // 之前直接把原始值透出去，`type === 'scene'` 在部分壁纸上永远不成立。
      type: String(meta.type || '?').toLowerCase(),
      kind: c.kind,
      path: c.usePath,
      note: c.note,
      dir,
    };
  }
  return null;
}

/** 按标题模糊搜索（大小写不敏感） */
export function search(all, keyword) {
  const k = keyword.toLowerCase();
  return all.filter(
    (w) => w.title.toLowerCase().includes(k) || w.id.includes(keyword),
  );
}
