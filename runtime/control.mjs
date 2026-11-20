/**
 * 热切换控制通道（inject.mjs / inject-scene.mjs 共用）
 * ------------------------------------------------------------
 * 每个注入器在 --watch / 常驻时起一个只监听 127.0.0.1 的小 HTTP 服务，
 * 并把 {pid, port, mode, cdpPort} 追加进系统 temp 的一个 JSON 里。
 *
 * panel-server 拿到这份清单后，直接 POST /apply 就能换壁纸，
 * 不需要把注入器杀掉重开。
 *
 * 用「列表」而不是单条：真机注入器(:9222) 和测试注入器(:9333) 可能同时
 * 在跑，按 cdpPort 各取所需，互不覆盖。
 */

import { readFileSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';

export const CONTROL_FILE = join(tmpdir(), 'zcode-wallpaper-control.json');

export function readControlList() {
  try {
    const raw = JSON.parse(readFileSync(CONTROL_FILE, 'utf8'));
    if (Array.isArray(raw?.entries)) return raw.entries;
    if (raw?.pid && raw?.port) return [raw]; // 兼容最早的单条格式
    return [];
  } catch {
    return [];
  }
}

export function saveControlList(list) {
  try {
    if (!list.length) {
      rmSync(CONTROL_FILE, { force: true });
      return;
    }
    mkdirSync(dirname(CONTROL_FILE), { recursive: true });
    writeFileSync(CONTROL_FILE, JSON.stringify({ entries: list }, null, 2), 'utf8');
  } catch {
    /* 写不了就退化成「每次重启注入器」，不影响注入本身 */
  }
}

const pidAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  };
};

/** 登记自己；顺手清掉已经死掉的旧记录 */
export function writeControl({ pid, port, mode, cdpPort }) {
  const list = readControlList().filter((e) => e.pid !== pid && pidAlive(e.pid));
  list.push({ pid, port, mode, cdpPort, at: Date.now() });
  saveControlList(list);
}

/** 退出时抹掉自己的那条 */
export function clearControl(pid) {
  saveControlList(readControlList().filter((e) => e.pid !== pid));
}

/**
 * 起控制服务。
 * @param {(payload: object) => Promise<object>} handler  POST /apply 的处理函数
 * @param {'css'|'scene'} mode
 * @param {number} cdpPort 这个注入器连的调试端口（用来让 panel-server 挑对人）
 * @returns {Promise<{server: import('node:http').Server, port: number} | null>}
 */
export function startControlServer({ handler, mode, cdpPort }) {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      const reply = (code, obj) => {
        try {
          res.writeHead(code, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(obj));
        } catch {
          /* 连接已断 */
        }
      };
      try {
        const url = new URL(req.url, 'http://127.0.0.1');

        if (url.pathname === '/ping') {
          /* features 让调用方先确认能力：
             - 旧版注入器收到 restyle 会当成"换壁纸"，每次都重载素材
             - 旧版注入器不认 cleanup，先杀进程就再没机会还原页面
             所以面板必须先问一句再发。 */
          return reply(200, {
            ok: true,
            pid: process.pid,
            mode,
            cdpPort,
            features: ['restyle', 'cleanup'],
          });
        }
        if (url.pathname !== '/apply' || req.method !== 'POST') {
          res.writeHead(404).end('not found');
          return;
        }

        let body = '';
        req.on('data', (c) => {
          body += c;
          if (body.length > 65536) req.destroy();
        });
        req.on('end', async () => {
          let payload = {};
          try {
            payload = JSON.parse(body || '{}');
          } catch {
            return reply(400, { ok: false, error: 'bad json' });
          }
          try {
            reply(200, await handler(payload));
          } catch (err) {
            reply(500, { ok: false, error: err?.message || String(err) });
          }
        });
      } catch {
        reply(500, { ok: false, error: 'internal' });
      }
    });

    server.on('error', () => resolve(null));
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      writeControl({ pid: process.pid, port, mode, cdpPort });
      resolve({ server, port });
    });
  });
}
