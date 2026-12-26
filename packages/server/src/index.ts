import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { DEFAULT_PORT, TICK_RATE, type ClientMsg } from '@mudrush/shared';
import { Game } from './game';

const PORT = Number(process.env.PORT) || DEFAULT_PORT;
const STATIC_DIR = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../client/dist');

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.json': 'application/json', '.wasm': 'application/wasm',
};

/** Players per team; bots fill empty spots. The first player to join can change it from the lobby. */
const TEAM_SIZE = process.env.TEAM_SIZE !== undefined ? Number(process.env.TEAM_SIZE) : 3;
const game = new Game(TEAM_SIZE);

// Serves the built client (npm run build) so one port hosts the whole game.
const http = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  let path = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '');
  if (path === '' || path.endsWith('/')) path += 'index.html';
  const file = join(STATIC_DIR, path);
  if (!file.startsWith(STATIC_DIR)) { res.writeHead(403).end(); return; }
  try {
    if (!(await stat(file)).isFile()) throw new Error('not a file');
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream' });
    res.end(await readFile(file));
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found. In development, open the Vite dev server (port 5173). For production, run npm run build first.');
  }
});

const wss = new WebSocketServer({ server: http, path: '/ws', maxPayload: 4096 });

wss.on('connection', (ws) => {
  let player: ReturnType<Game['addHuman']> = null;
  ws.on('message', (data) => {
    let msg: ClientMsg;
    try { msg = JSON.parse(String(data)); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    if (msg.t === 'join' && !player) {
      const name = String(msg.name ?? '').replace(/[^\w \-.]/g, '').trim().slice(0, 16) || 'Runner';
      const pref = msg.team === 0 || msg.team === 1 ? msg.team : 'auto';
      const size = typeof msg.teamSize === 'number' ? msg.teamSize : undefined;
      player = game.addHuman(ws, name, pref, size);
      if (!player) { ws.send(JSON.stringify({ t: 'full', reason: 'The field is full. Try again soon.' })); ws.close(); }
      else console.log(`${name} joined ${player.team === 0 ? 'Red' : 'Blue'} (id ${player.id})`);
    } else if (player) game.handleMessage(player, msg);
  });
  ws.on('close', () => {
    if (player) { console.log(`${player.name} left`); game.removePlayer(player.id); }
  });
});

// Fixed-rate simulation loop with catch-up.
const stepMs = 1000 / TICK_RATE;
let next = performance.now();
function loop() {
  const now = performance.now();
  let n = 0;
  while (now >= next && n < 5) { game.step(); next += stepMs; n++; }
  if (now - next > 500) next = now;
  setTimeout(loop, Math.max(0, next - performance.now()));
}
loop();

http.listen(PORT, () => {
  console.log(`MudRush server on http://localhost:${PORT} (ws path /ws), team size ${TEAM_SIZE} (bots fill empty spots)`);
});
