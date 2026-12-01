// Smoke test of the ranked API: RANKED_FILE=/tmp/r.json PORT=10080 node server.js & RELAY=http://127.0.0.1:10080 node test_ranked.js
const BASE = process.env.RELAY || 'http://127.0.0.1:10080';
const snap = (t) => ({ units: [{ type: 'hero_' + t, weapon: '', amulet: '', special: -1 }, { type: 'spearman', weapon: '', amulet: '', special: -1 }], specials: [], augs: {}, hero_xp: {}, founder: t });
async function call(method, path, body) {
  const r = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
}
(async () => {
  let ok = true;
  const check = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); ok = ok && c; };
  let r = await call('POST', '/ranked/ghost', { id: 'playerAAAA', name: 'กอไก่', rating: 1000, snap: snap('hanuman') });
  check(r.status === 200 && r.json.ok, 'upload a ghost');
  r = await call('POST', '/ranked/ghost', { id: 'playerBBBB', name: 'ขอไข่', rating: 1000, snap: snap('garuda') });
  r = await call('POST', '/ranked/ghost', { id: 'playerCCCC', name: 'คอควาย', rating: 1000, snap: snap('khanom_tom') });
  r = await call('GET', '/ranked/opponents?id=playerAAAA&rating=1000&n=3');
  check(r.status === 200 && r.json.length === 2 && r.json.every((g) => g.id !== 'playerAAAA'), 'opponents exclude yourself (' + r.json.length + ' found)');
  check(r.json[0].snap.units.length >= 1, 'opponent comes with its team');
  r = await call('POST', '/ranked/result', { id: 'playerAAAA', name: 'กอไก่', rating: 1000, results: [{ opp: 'playerBBBB', rating: 1000, won: true }, { opp: 'playerCCCC', rating: 1000, won: true }, { opp: 'x', rating: 1000, won: false, bot: true }] });
  check(r.status === 200 && r.json.rating > 1000, 'winning raises the rating (' + (r.json && r.json.rating) + ')');
  r = await call('GET', '/ranked/leaderboard');
  check(r.status === 200 && r.json[0].name === 'กอไก่', 'leaderboard lists the leader first');
  r = await call('POST', '/ranked/ghost', { id: 'bad', name: 'x', snap: snap('a') });
  check(r.status === 400, 'a bad id is refused');
  r = await call('POST', '/ranked/ghost', { id: 'playerDDDD', name: 'x', snap: { units: [] } });
  check(r.status === 400, 'an empty team is refused');
  r = await call('POST', '/ranked/result', { id: 'playerAAAA', name: 'x', results: Array(10).fill({ opp: 'q', rating: 99999, won: true }) });
  check(r.json.rating <= 1000 + 28 * 3 + 40 * 3 + 100, 'a flood of fake wins is capped');
  console.log(ok ? 'ALL OK' : 'FAILED');
  process.exit(ok ? 0 : 1);
})();
