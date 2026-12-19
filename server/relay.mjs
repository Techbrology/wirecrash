// WIRECRASH relay server: players who can't connect to each other directly all connect here instead,
// and it passes their messages around the room. It runs no game logic: each player still simulates
// their own car, the room's host still runs the AI. Run it with: node relay.mjs  (port 8787, or PORT=...)
import http from 'node:http';
import { WebSocketServer } from 'ws';

const PORT = +(process.env.PORT || 8787);
const MAX_ROOM = 8;
const MAX_MSG = 256 * 1024;
const rooms = new Map(); // room key -> Map(id -> ws)
let nextId = 1;

const server = http.createServer((req, res) => {
  // a health check (also what you see if you open the address in a browser)
  let players = 0; for (const r of rooms.values()) players += r.size;
  res.writeHead(200, { 'content-type': 'text/plain', 'access-control-allow-origin': '*' });
  res.end(`wirecrash relay ok · ${rooms.size} room(s) · ${players} player(s)\n`);
});
const wss = new WebSocketServer({ server, maxPayload: MAX_MSG });

const text = (ws, m) => { if (ws.readyState === 1) ws.send(JSON.stringify(m)); };
// binary message: [u8 header length][header JSON][payload]
function packBin(header, payload) {
  const h = Buffer.from(JSON.stringify(header));
  return Buffer.concat([Buffer.from([h.length]), h, payload]);
}
function unpackBin(buf) {
  const n = buf[0];
  if (buf.length < 1 + n) return null;
  try { return { header: JSON.parse(buf.subarray(1, 1 + n).toString()), payload: buf.subarray(1 + n) }; } catch { return null; }
}

wss.on('connection', (ws, req) => {
  const id = 'R' + (nextId++).toString(36) + Math.random().toString(36).slice(2, 6);
  let room = null, key = null;
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  const deliver = (to, fn) => {
    if (!room) return;
    if (to) { const t = room.get(to); if (t) fn(t); return; }
    for (const [pid, t] of room) if (pid !== id) fn(t);
  };
  ws.on('message', (data, isBinary) => {
    if (isBinary) {
      const m = unpackBin(data);
      if (!m || !room) return;
      const out = packBin({ name: String(m.header.name || ''), from: id }, m.payload);
      deliver(m.header.to, (t) => t.readyState === 1 && t.send(out));
      return;
    }
    let m; try { m = JSON.parse(data.toString()); } catch { return; }
    if (m.type === 'join' && !room) {
      key = `${m.v}:${String(m.room || '').slice(0, 24)}`;
      if (!rooms.has(key)) rooms.set(key, new Map());
      const r = rooms.get(key);
      if (r.size >= MAX_ROOM) { text(ws, { type: 'full' }); ws.close(); return; }
      text(ws, { type: 'welcome', id, peers: [...r.keys()] });
      for (const t of r.values()) text(t, { type: 'join', id });
      r.set(id, ws); room = r;
      console.log(new Date().toISOString(), 'join', key, id, `(${r.size} in room)`, req.headers['cf-connecting-ip'] || req.socket.remoteAddress);
    } else if (m.type === 'act' && room) {
      const out = JSON.stringify({ type: 'act', name: m.name, from: id, data: m.data });
      deliver(m.to, (t) => t.readyState === 1 && t.send(out));
    }
  });
  ws.on('close', () => {
    if (!room) return;
    room.delete(id);
    for (const t of room.values()) text(t, { type: 'leave', id });
    if (!room.size) rooms.delete(key);
    console.log(new Date().toISOString(), 'leave', key, id);
  });
});

// drop connections that went silent (phone locked, wifi gone)
setInterval(() => { for (const ws of wss.clients) { if (!ws.isAlive) { ws.terminate(); continue; } ws.isAlive = false; ws.ping(); } }, 10000);

server.listen(PORT, () => console.log(`wirecrash relay listening on http://localhost:${PORT}`));
