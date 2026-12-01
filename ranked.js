// Ranked service for ประลองทัพ: asynchronous PvP. Players upload their drafted team (a "ghost"), the server
// hands out ghosts near a player's rating, and reported duel results move the ratings (Elo).
//
//   POST /ranked/ghost        {id,name,rating,snap}            -> {ok:true}
//   GET  /ranked/opponents    ?id=..&rating=..&n=3             -> [{id,name,rating,snap}]
//   POST /ranked/result       {id,name,rating,results:[{opp,rating,won,bot}]} -> {rating}
//   GET  /ranked/leaderboard                                    -> [{name,rating,wins,losses}]
//
// Honest limits: results are reported by the client (the simulation runs on the phone), so a determined cheater
// could lie. Ratings are therefore only soft-protected (caps per request, rate limits). Storage is a JSON file
// that survives restarts but not a redeploy on a free Render disk; move it to a database for a real launch.
const fs = require('fs');
const path = require('path');

const FILE = process.env.RANKED_FILE || path.join(__dirname, 'ranked-data.json');
const MAX_GHOSTS = 5000;
const MAX_BODY = 16 * 1024;
const players = new Map();   // id -> {name, rating, wins, losses, updated}
const ghosts = new Map();    // id -> {id, name, rating, snap, updated}
const hits = new Map();      // ip -> [timestamps]
let dirty = false;

try {
  const d = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  for (const [k, v] of Object.entries(d.players || {})) players.set(k, v);
  for (const [k, v] of Object.entries(d.ghosts || {})) ghosts.set(k, v);
} catch { /* first start */ }

function save() {
  if (!dirty) return;
  dirty = false;
  try {
    fs.writeFileSync(FILE, JSON.stringify({ players: Object.fromEntries(players), ghosts: Object.fromEntries(ghosts) }));
  } catch (e) { console.log('ranked save failed', e.message); }
}
setInterval(save, 30000).unref();

const clean = (s, n) => String(s || '').replace(/[\u0000-\u001f<>]/g, '').slice(0, n);
const okId = (s) => /^[A-Za-z0-9_-]{6,40}$/.test(String(s || ''));

// a snapshot must look like the game's own: a short list of units and small dictionaries
function validSnap(s) {
  if (!s || typeof s !== 'object') return false;
  if (!Array.isArray(s.units) || s.units.length < 1 || s.units.length > 8) return false;
  for (const u of s.units) {
    if (!u || typeof u.type !== 'string' || u.type.length > 40) return false;
  }
  if (s.augs && Object.keys(s.augs).length > 12) return false;
  if (s.specials && (!Array.isArray(s.specials) || s.specials.length > 3)) return false;
  return JSON.stringify(s).length < 6000;
}

function limited(ip) {
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter((t) => now - t < 60000);
  arr.push(now);
  hits.set(ip, arr);
  if (hits.size > 5000) hits.clear();
  return arr.length > 60;
}

function elo(my, opp, win, k = 28) {
  const expected = 1 / (1 + Math.pow(10, (opp - my) / 400));
  return Math.round(k * ((win ? 1 : 0) - expected));
}

function send(res, code, obj) {
  res.writeHead(code, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
  res.end(JSON.stringify(obj));
}

function readBody(req, cb) {
  let size = 0;
  const chunks = [];
  req.on('data', (c) => {
    size += c.length;
    if (size > MAX_BODY) { req.destroy(); return; }
    chunks.push(c);
  });
  req.on('end', () => {
    try { cb(JSON.parse(Buffer.concat(chunks).toString() || '{}')); } catch { cb(null); }
  });
}

// returns true when the request was handled here
function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  if (!url.pathname.startsWith('/ranked/')) return false;
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  if (limited(ip)) { send(res, 429, { error: 'slow_down' }); return true; }

  if (req.method === 'GET' && url.pathname === '/ranked/opponents') {
    const id = url.searchParams.get('id') || '';
    const rating = Number(url.searchParams.get('rating')) || 1000;
    const n = Math.min(5, Math.max(1, Number(url.searchParams.get('n')) || 3));
    const pool = [...ghosts.values()].filter((g) => g.id !== id);
    pool.sort((a, b) => Math.abs(a.rating - rating) - Math.abs(b.rating - rating));
    const near = pool.slice(0, Math.max(n * 3, 6));
    const out = [];
    while (out.length < n && near.length) out.push(near.splice(Math.floor(Math.random() * near.length), 1)[0]);
    send(res, 200, out.map((g) => ({ id: g.id, name: g.name, rating: g.rating, snap: g.snap })));
    return true;
  }
  if (req.method === 'GET' && url.pathname === '/ranked/leaderboard') {
    const top = [...players.values()].sort((a, b) => b.rating - a.rating).slice(0, 50)
      .map((p) => ({ name: p.name, rating: p.rating, wins: p.wins, losses: p.losses }));
    send(res, 200, top);
    return true;
  }
  if (req.method !== 'POST') { send(res, 405, { error: 'method' }); return true; }

  readBody(req, (b) => {
    if (!b || !okId(b.id)) return send(res, 400, { error: 'bad_request' });
    const name = clean(b.name, 20) || 'ผู้เล่น';
    if (url.pathname === '/ranked/ghost') {
      if (!validSnap(b.snap)) return send(res, 400, { error: 'bad_team' });
      let p = players.get(b.id);
      if (!p) { p = { name, rating: 1000, wins: 0, losses: 0, updated: Date.now() }; players.set(b.id, p); }
      p.name = name;
      ghosts.set(b.id, { id: b.id, name, rating: p.rating, snap: b.snap, updated: Date.now() });
      if (ghosts.size > MAX_GHOSTS) {
        const oldest = [...ghosts.values()].sort((a, c) => a.updated - c.updated)[0];
        ghosts.delete(oldest.id);
      }
      dirty = true;
      return send(res, 200, { ok: true, rating: p.rating });
    }
    if (url.pathname === '/ranked/result') {
      let p = players.get(b.id);
      if (!p) { p = { name, rating: 1000, wins: 0, losses: 0, updated: Date.now() }; players.set(b.id, p); }
      const results = Array.isArray(b.results) ? b.results.slice(0, 3) : [];
      for (const r of results) {
        const known = players.get(String(r.opp || ''));
        const oppRating = known ? known.rating : Math.min(2400, Math.max(400, Number(r.rating) || 1000));
        const win = !!r.won;
        const d = elo(p.rating, oppRating, win);
        p.rating = Math.max(100, p.rating + Math.max(-40, Math.min(40, d)));
        if (win) p.wins++; else p.losses++;
        if (known && !r.bot && known !== p) {   // the ghost's owner gains or loses a little too, at half weight
          known.rating = Math.max(100, known.rating + Math.round(elo(known.rating, p.rating, !win, 14)));
          const g = ghosts.get(String(r.opp));
          if (g) g.rating = known.rating;
        }
      }
      p.name = name;
      p.updated = Date.now();
      const g2 = ghosts.get(b.id);
      if (g2) g2.rating = p.rating;
      dirty = true;
      return send(res, 200, { rating: p.rating });
    }
    return send(res, 404, { error: 'not_found' });
  });
  return true;
}

module.exports = { handle, _players: players, _ghosts: ghosts, _save: save };
