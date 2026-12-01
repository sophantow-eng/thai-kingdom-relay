// Room relay for the Thai Kingdom Strategy game (ศึกอาณาจักร).
//
// The game itself runs on the host's phone (host-authoritative lockstep). This server only lets
// friends find the host by a short room code and forwards packets, so play works over the internet
// without port forwarding.
//
// Protocol (one WebSocket per player):
//   text  -> {"op":"host"}                 <- {"op":"hosted","room":"ABCDE","id":1}
//   text  -> {"op":"join","room":"ABCDE"}  <- {"op":"joined","room":"ABCDE","id":N}
//   text  <- {"op":"peer_join","id":N} / {"op":"peer_leave","id":N}   (host gets both, clients get leave of 1)
//   text  -> {"op":"kick","id":N}          (host only)
//   text  -> {"op":"open","open":false}    (host only: stop accepting new players)
//   text  -> {"op":"leave"}                (anyone: leaving now; a dropped socket is also noticed by ping)
//   text  <- {"op":"error","msg":"no_room"|"full"|"closed"|"bad_request"}
//   binary-> [int32 LE target][payload]    target: >0 one peer, 0 everyone, <0 everyone except -target
//                                          (clients may only send to the host, id 1)
//   binary<- [int32 LE source][payload]
const http = require('http');
const { WebSocketServer } = require('ws');

const MAX_PLAYERS = 10;
const MAX_ROOMS = 500;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const rooms = new Map(); // code -> { peers: Map<id, ws>, next: number, open: boolean, created: number }

const ranked = require('./ranked');
const server = http.createServer((req, res) => {
  if (ranked.handle(req, res)) return;
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ ok: true, service: 'thai-kingdom-relay', rooms: rooms.size }));
});
const wss = new WebSocketServer({ server, maxPayload: 8 * 1024 * 1024 });

function newCode() {
  let c;
  do {
    c = '';
    for (let i = 0; i < 5; i++) c += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  } while (rooms.has(c));
  return c;
}

function sendJson(ws, obj) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
}

function control(ws, m) {
  if (m.op === 'leave') { drop(ws); return ws.close(1000, 'bye'); }
  if (m.op === 'host' && !ws.room) {
    if (rooms.size >= MAX_ROOMS) return sendJson(ws, { op: 'error', msg: 'full' });
    const code = newCode();
    rooms.set(code, { peers: new Map([[1, ws]]), next: 2, open: true, created: Date.now() });
    ws.room = code;
    ws.pid = 1;
    return sendJson(ws, { op: 'hosted', room: code, id: 1 });
  }
  if (m.op === 'join' && !ws.room) {
    const code = String(m.room || '').toUpperCase().trim();
    const r = rooms.get(code);
    if (!r) return sendJson(ws, { op: 'error', msg: 'no_room' });
    if (!r.open) return sendJson(ws, { op: 'error', msg: 'closed' });
    if (r.peers.size >= MAX_PLAYERS) return sendJson(ws, { op: 'error', msg: 'full' });
    const id = r.next++;
    r.peers.set(id, ws);
    ws.room = code;
    ws.pid = id;
    sendJson(ws, { op: 'joined', room: code, id });
    return sendJson(r.peers.get(1), { op: 'peer_join', id });
  }
  const r = rooms.get(ws.room);
  if (!r || ws.pid !== 1) return;
  if (m.op === 'kick') {
    const t = r.peers.get(Number(m.id));
    if (t && t !== ws) t.close(4000, 'kicked');
  } else if (m.op === 'open') {
    r.open = !!m.open;
  }
}

function relay(ws, data) {
  const r = rooms.get(ws.room);
  if (!r || data.length < 4) return;
  const target = data.readInt32LE(0);
  const out = Buffer.allocUnsafe(data.length);
  out.writeInt32LE(ws.pid, 0);
  data.copy(out, 4, 4);
  if (ws.pid !== 1) {
    const host = r.peers.get(1);
    if (host && host.readyState === 1) host.send(out);
    return;
  }
  if (target > 0) {
    const t = r.peers.get(target);
    if (t && t !== ws && t.readyState === 1) t.send(out);
    return;
  }
  for (const [id, t] of r.peers) {
    if (id !== 1 && id !== -target && t.readyState === 1) t.send(out);
  }
}

wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', (data, isBinary) => {
    if (isBinary) return relay(ws, data);
    let m;
    try { m = JSON.parse(data.toString()); } catch { return sendJson(ws, { op: 'error', msg: 'bad_request' }); }
    if (m && typeof m === 'object') control(ws, m);
  });
  ws.on('close', () => drop(ws));
});

// Removes a player from its room (idempotent: runs on an explicit leave and again on close).
function drop(ws) {
  if (ws.dropped) return;
  ws.dropped = true;
  {
    const r = rooms.get(ws.room);
    if (!r) return;
    if (ws.pid === 1) {
      for (const [id, t] of r.peers) {
        if (id !== 1) { sendJson(t, { op: 'peer_leave', id: 1 }); t.close(4001, 'host_left'); }
      }
      rooms.delete(ws.room);
    } else {
      r.peers.delete(ws.pid);
      sendJson(r.peers.get(1), { op: 'peer_leave', id: ws.pid });
    }
  }
}

// keep connections alive through proxies and drop dead ones
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 25000);

const PORT = Number(process.env.PORT) || 10000;
server.listen(PORT, () => console.log('thai-kingdom-relay listening on', PORT));
