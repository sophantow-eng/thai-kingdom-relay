// Smoke test: host + 2 friends through a local relay. Run: PORT=10077 node server.js & node test.js
const WebSocket = require('ws');
const URL = process.env.RELAY || 'ws://127.0.0.1:10077';
const SLOW = URL.startsWith('wss://') ? 6 : 1;   // over the internet allow more time
const wait = (ms) => new Promise((r) => setTimeout(r, ms * SLOW));
const open = (u) => new Promise((res, rej) => { const w = new WebSocket(u); w.on('open', () => res(w)); w.on('error', rej); });
function inbox(ws) {
  const q = [];
  ws.on('message', (d, bin) => q.push(bin ? { from: d.readInt32LE(0), body: d.subarray(4).toString() } : JSON.parse(d.toString())));
  return q;
}
const pkt = (target, s) => { const b = Buffer.alloc(4 + s.length); b.writeInt32LE(target, 0); b.write(s, 4); return b; };

(async () => {
  let ok = true;
  const check = (c, msg) => { console.log((c ? 'ok   ' : 'FAIL ') + msg); ok = ok && c; };
  const h = await open(URL); const hq = inbox(h);
  h.send(JSON.stringify({ op: 'host' })); await wait(200);
  const code = hq.find((m) => m.op === 'hosted').room;
  check(/^[A-Z0-9]{5}$/.test(code), 'host gets a room code ' + code);
  const a = await open(URL); const aq = inbox(a);
  const b = await open(URL); const bq = inbox(b);
  a.send(JSON.stringify({ op: 'join', room: code.toLowerCase() })); await wait(150);
  b.send(JSON.stringify({ op: 'join', room: code })); await wait(200);
  check(aq[0].op === 'joined' && aq[0].id === 2 && bq[0].id === 3, 'friends join with ids 2 and 3');
  check(hq.filter((m) => m.op === 'peer_join').length === 2, 'host sees both friends');
  a.send(pkt(3, 'hello host')); await wait(150);
  const got = hq.filter((m) => m.from === 2);
  check(got.length === 1 && got[0].body === 'hello host' && !bq.some((m) => m.from === 2), 'client packets go only to the host');
  h.send(pkt(0, 'all')); h.send(pkt(-2, 'not a')); h.send(pkt(3, 'only b')); await wait(150);
  check(aq.filter((m) => m.from === 1).map((m) => m.body).join() === 'all', 'broadcast and exclusion (a)');
  check(bq.filter((m) => m.from === 1).map((m) => m.body).join() === 'all,not a,only b', 'broadcast, exclusion and direct (b)');
  const c = await open(URL); const cq = inbox(c);
  c.send(JSON.stringify({ op: 'join', room: 'ZZZZZ' })); await wait(150);
  check(cq[0].op === 'error' && cq[0].msg === 'no_room', 'wrong code is refused');
  a.send(JSON.stringify({ op: 'leave' })); await wait(800);
  check(hq.some((m) => m.op === 'peer_leave' && m.id === 2), 'host is told when a friend leaves');
  h.send(JSON.stringify({ op: 'leave' })); await wait(1200);
  check(bq.some((m) => m.op === 'peer_leave' && m.id === 1), 'friends are told when the host leaves');
  c.close();
  console.log(ok ? 'ALL OK' : 'FAILED');
  process.exit(ok ? 0 : 1);
})();
