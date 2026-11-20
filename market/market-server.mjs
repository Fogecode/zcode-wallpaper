#!/usr/bin/env node
/**
 * 本地插件市场服务
 * ------------------------------------------------------------
 * 只绑定 127.0.0.1，提供两个路由：
 *   GET /marketplace.json
 *   GET /dist/<name>.zip
 *
 * 给 ZCode「插件市场 → 个人 → 添加」用，地址填：
 *   http://127.0.0.1:8899/marketplace.json
 *
 * 用法：node market-server.mjs            （默认 8899）
 *       MARKET_PORT=9000 node market-server.mjs
 */

import { createServer } from 'node:http';
import { existsSync, createReadStream, statSync } from 'node:fs';
import { join, dirname, basename, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
/* 默认 8898：8899 被 Claudecode 的「图表服务」长期占用，撞端口会让市场返回 404 */
const PORT = Number(process.env.MARKET_PORT || 8898);

const MIME = {
  '.json': 'application/json; charset=utf-8',
  '.zip': 'application/zip',
};

const server = createServer((req, res) => {
  const cors = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': '*',
    'Cache-Control': 'no-store',
  };

  if (req.method === 'OPTIONS') {
    res.writeHead(204, cors);
    res.end();
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, cors);
    res.end('method not allowed');
    return;
  }

  let pathname = '/';
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
  } catch {
    res.writeHead(400, cors);
    res.end('bad request');
    return;
  }

  let file = null;
  if (pathname === '/' || pathname === '/marketplace.json') {
    file = join(HERE, 'marketplace.json');
  } else if (pathname.startsWith('/dist/')) {
    // 只取 basename，杜绝 ../ 穿越
    const name = basename(pathname);
    if (/^[\w.-]+\.zip$/i.test(name)) file = join(HERE, 'dist', name);
  }

  if (!file || !existsSync(file)) {
    res.writeHead(404, cors);
    res.end('not found');
    return;
  }

  let st;
  try {
    st = statSync(file);
  } catch {
    res.writeHead(404, cors);
    res.end('not found');
    return;
  }

  res.writeHead(200, {
    ...cors,
    'Content-Type': MIME[extname(file).toLowerCase()] || 'application/octet-stream',
    'Content-Length': st.size,
  });

  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  createReadStream(file).pipe(res);
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`[market] ✖ 端口 ${PORT} 已被占用，换一个：MARKET_PORT=9000 node market-server.mjs`);
  } else {
    console.error('[market] ✖', err.message);
  }
  process.exit(1);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log('┌───────────────────────────────────────────────┐');
  console.log(`│ 本地插件市场已启动                            │`);
  console.log(`│ ${`http://127.0.0.1:${PORT}/marketplace.json`.padEnd(45)} │`);
  console.log('└───────────────────────────────────────────────┘');
  console.log('在 ZCode：插件市场 → 个人 → 右上「添加」，填上面这个地址');
  console.log('Ctrl+C 停止服务');
});
