import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, type WebSocket } from 'ws';
import { ID, ROOM_CODE, type ClientMsg } from '../shared/protocol';
import { withRetry } from '../shared/aux-core';
import { DeezerCatalog, linkId, MockCatalog, type LookupCatalog } from './catalog';
import { youtubeId } from './youtube';
import { Room } from './room';

const PORT = Number(process.env.PORT ?? 8787);
const DIST = fileURLToPath(new URL('../dist/', import.meta.url));
const catalog: LookupCatalog = process.env.CATALOG === 'mock'
  ? new MockCatalog({ failRate: Number(process.env.MOCK_FAIL_RATE ?? 0) }) : new DeezerCatalog();
const rooms = new Map<string, Room>();

function room(code: string) {
  let r = rooms.get(code);
  if (!r) rooms.set(code, (r = new Room(code, catalog, process.env.CATALOG === 'mock' ? null : youtubeId)));
  return r;
}
// a room nobody has been in for 10 minutes is dropped
setInterval(() => {
  for (const [code, r] of rooms)
    if (r.emptySince !== null && Date.now() - r.emptySince > 10 * 60_000) { r.close(); rooms.delete(code); }
}, 60_000).unref();

// ---- validation at the edge: everything from a socket is untrusted

const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
const id = (v: unknown): v is string => typeof v === 'string' && ID.test(v);

export function parse(raw: string): ClientMsg | null {
  let m: any;
  try { m = JSON.parse(raw); } catch { return null; }
  if (!m || typeof m !== 'object') return null;
  switch (m.type) {
    case 'hello': return id(m.userId) && str(m.name, 64) ? { type: 'hello', userId: m.userId, name: m.name } : null;
    case 'add': return id(m.msgId) && id(m.itemId) && str(m.trackId, 128)
      ? { type: 'add', msgId: m.msgId, itemId: m.itemId, trackId: m.trackId } : null;
    case 'vote': return id(m.msgId) && id(m.itemId) && ['up', 'down', 'clear'].includes(m.dir)
      ? { type: 'vote', msgId: m.msgId, itemId: m.itemId, dir: m.dir } : null;
    case 'skip': return id(m.msgId) && id(m.trackId) ? { type: 'skip', msgId: m.msgId, trackId: m.trackId } : null;
    case 'ping': return Number.isFinite(m.t0) ? { type: 'ping', t0: m.t0 } : null;
  }
  return null;
}
const cleanName = (s: string) => s.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 24) || 'listener';

// ---- http: catalog search and the built client

const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
function json(res: import('node:http').ServerResponse, code: number, body: unknown) {
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  if (url.pathname === '/api/search' || url.pathname === '/api/resolve') {
    const q = (url.searchParams.get(url.pathname === '/api/search' ? 'q' : 'link') ?? '').slice(0, 200);
    try {
      const found = url.pathname === '/api/search' ? await withRetry(() => catalog.search(q))
        : linkId(q) ? [await withRetry(() => catalog.get(linkId(q)!))] : [];
      const tracks = found.filter((t) => t !== null)
        .map(({ id, title, artist, durationMs, energy }) => ({ id, title, artist, durationMs, energy }));
      return json(res, 200, { tracks });
    } catch {
      return json(res, 503, { error: 'The catalog did not answer', retryable: true });
    }
  }
  // static files, and the app's page for every other path (/room/:code included)
  const file = normalize(join(DIST, decodeURIComponent(url.pathname)));
  const path = file.startsWith(DIST) && existsSync(file) && statSync(file).isFile() ? file : join(DIST, 'index.html');
  if (!existsSync(path)) { res.writeHead(404); return res.end('Run `npm run build` first, or use `npm run dev`.'); }
  res.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' });
  createReadStream(path).pipe(res);
});

// ---- websocket: /ws?room=<code>. The first message must be hello.

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 4096 });
wss.on('connection', (ws: WebSocket & { alive?: boolean }, req) => {
  const code = new URL(req.url ?? '', 'http://x').searchParams.get('room') ?? '';
  if (!ROOM_CODE.test(code)) return ws.close(1008, 'bad room code');
  const r = room(code);
  let joined = false;
  let budget = 20; // messages a second, refilled below
  const refill = setInterval(() => { budget = 20; }, 1000);
  const hello = setTimeout(() => !joined && ws.close(1008, 'no hello'), 5000);
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });

  ws.on('message', (data) => {
    if (--budget < 0) return;
    const msg = parse(String(data));
    if (!msg) return ws.send(JSON.stringify({ type: 'error', error: 'bad message' }));
    if (!joined) {
      if (msg.type !== 'hello') return;
      joined = true;
      clearTimeout(hello);
      return r.join(ws, msg.userId, cleanName(msg.name));
    }
    r.handle(ws, msg).catch((e) => console.error('room', code, e));
  });
  ws.on('close', () => { clearInterval(refill); clearTimeout(hello); r.leave(ws); });
});
// drop sockets that stopped answering, so they stop counting as listeners
setInterval(() => {
  for (const ws of wss.clients as Set<WebSocket & { alive?: boolean }>) {
    if (!ws.alive) ws.terminate();
    else { ws.alive = false; ws.ping(); }
  }
}, 20_000).unref();

if (process.argv[1] === fileURLToPath(import.meta.url))
  server.listen(PORT, () => console.log(`queue on http://localhost:${PORT}`));

export { server };
