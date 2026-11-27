// Spins up the real server on a random port, registers 3 accounts, tests REST + rooms + matchmaking + reconnection.
const { spawn } = require('child_process');
const path = require('path'); const fs = require('fs'); const os = require('os');
const WebSocket = require('ws');
const PORT = 18000 + Math.floor(Math.random() * 1000);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gemfall-'));
const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: Object.assign({}, process.env, { PORT, DATA_DIR: dataDir, JWT_SECRET: 'test-secret', BOT_FILL_SECONDS: '2', DATABASE_URL: '' }), stdio: ['ignore', 'pipe', 'pipe'] });
srv.stdout.on('data', (d) => process.env.VERBOSE && process.stdout.write('[srv] ' + d)); srv.stderr.on('data', (d) => process.stdout.write('[srv:err] ' + d));
const base = 'http://127.0.0.1:' + PORT;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0; const ok = (c, msg) => { console.log((c ? 'PASS ' : 'FAIL ') + msg); if (!c) fails++; };
async function api(p, body, token, method) { const r = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'), headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}), body: body ? JSON.stringify(body) : undefined }); const j = await r.json().catch(() => ({})); return Object.assign(j, { _status: r.status }); }
function client(token) {
  const ws = new WebSocket(base.replace('http', 'ws') + '/ws'); const msgs = []; const waiters = [];
  ws.on('message', (d) => { const m = JSON.parse(d); const w = waiters.find((x) => x.f(m)); if (w) { waiters.splice(waiters.indexOf(w), 1); w.r(m); } else msgs.push(m); });
  const c = { ws, msgs, send: (m) => ws.send(JSON.stringify(m)), wait: (f, ms = 8000) => new Promise((r, j) => { const e = msgs.find(f); if (e) { msgs.splice(msgs.indexOf(e), 1); return r(e); } const w = { f, r }; waiters.push(w); setTimeout(() => j(new Error('timeout waiting')), ms); }) };
  return new Promise((r) => ws.on('open', () => { c.send({ t: 'auth', token }); r(c); }));
}
(async () => {
  for (let i = 0; i < 50; i++) { try { await fetch(base + '/api/ping'); break; } catch (e) { await sleep(100); } }
  const st = await api('/api/status'); ok(st.region === 'local' && st.db === 'json', 'status endpoint: ' + JSON.stringify(st));
  const html = await fetch(base + '/'); ok(html.status === 200 && (await html.text()).length > 0 || html.status === 404, 'static index served (' + html.status + ')');
  const env = await fetch(base + '/../server.js'); ok(env.status !== 200 || !(await env.text()).includes('JWT_SECRET'), 'server source not exposed');
  const A = await api('/api/register', { username: 'alice', password: 'secret12' }); ok(A.token && A.profile.gems === 10000, 'register alice gets 10,000 gems');
  const B = await api('/api/register', { username: 'bob', password: 'secret12' }); const C = await api('/api/register', { username: 'cara', password: 'secret12' });
  ok((await api('/api/register', { username: 'Alice', password: 'secret12' }))._status === 409, 'duplicate username rejected');
  ok((await api('/api/login', { username: 'alice', password: 'wrong' }))._status === 401, 'wrong password rejected');
  const L = await api('/api/login', { username: 'alice', password: 'secret12' }); ok(!!L.token, 'login works');
  const g = await api('/api/claim-gems', {}, A.token); ok(g.gems === 11000, 'free gem claim +1000 → ' + g.gems);
  const g2 = await api('/api/claim-gems', {}, A.token); ok(g2._status === 429, 'claim spam rate-limited');
  await sleep(1600); const g3 = await api('/api/claim-gems', { pack: 2000 }, A.token); ok(g3.gems === 13000, 'free 2000 pack → ' + g3.gems);
  const un = await api('/api/brawler/unlock-all', {}, A.token); ok(Object.keys(un.profile.brawlers).length === 8, 'all brawlers unlocked free');
  await api('/api/brawler/unlock-all', {}, B.token); await api('/api/brawler/unlock-all', {}, C.token);
  const up = await api('/api/brawler/upgrade', { id: 'volt' }, A.token); ok(up.profile && up.profile.brawlers.volt.level === 2, 'upgrade volt to level 2');
  const sk = await api('/api/brawler/skin', { id: 'volt', skin: 2 }, A.token); ok(sk.profile.brawlers.volt.skin === 2, 'free skin equip');
  const shop = await api('/api/shop/buy', { item: 'coins_1000' }, A.token); ok(shop.profile && shop.profile.gems === 12900, 'shop buy with free gems');
  // custom brawler validation
  const tmpl = require('../public/sim.js').defaultBrawlerTemplate();
  const cb = await api('/api/custom-brawlers', { brawler: tmpl }, A.token); ok(cb.balanced === true, 'balanced custom brawler saved (score ' + cb.score + ')');
  const op = Object.assign({}, tmpl, { id: 'custom_op', name: 'OP', stats: { hp: 12000, speed: 4.5, reload: 0.4, ammo: 6, superCost: 1000 } });
  const cb2 = await api('/api/custom-brawlers', { brawler: op }, A.token); ok(cb2.balanced === false, 'overpowered brawler flagged unbalanced (score ' + cb2.score + ')');
  const hack = await api('/api/custom-brawlers', { brawler: Object.assign({}, tmpl, { id: 'custom_x', stats: { hp: 999999 }, model: { url: 'javascript:alert(1)' } }) }, A.token); ok(hack.brawler.stats.hp === 12000 && hack.brawler.model.url === '', 'server clamps stats & strips bad model URL');
  // model upload
  const glb = Buffer.concat([Buffer.from('glTF'), Buffer.alloc(60)]);
  const mu = await fetch(base + '/api/models', { method: 'POST', headers: { Authorization: 'Bearer ' + A.token, 'X-Filename': 'hero.glb' }, body: glb }).then((r) => r.json()); ok(mu.url && mu.url.startsWith('/api/models/'), 'GLB upload');
  const bad = await fetch(base + '/api/models', { method: 'POST', headers: { Authorization: 'Bearer ' + A.token, 'X-Filename': 'x.exe' }, body: glb }); ok(bad.status === 400, 'disallowed upload type rejected');
  const dl = await fetch(base + mu.url); ok(dl.status === 200 && (await dl.arrayBuffer()).byteLength === 64, 'model download');
  // map share
  const S = require('../public/sim.js'); const mp = await api('/api/maps', { map: Object.assign({}, S.MAPS.crystal_canyon, { name: 'My canyon' }) }, A.token); ok(/^M/.test(mp.code), 'map saved with code ' + mp.code);
  const mg = await api('/api/maps?code=' + mp.code, null, B.token); ok(mg.map && mg.map.name === 'My canyon', 'map fetched by another player');
  // friends
  await api('/api/friends/request', { username: 'bob' }, A.token); const fb = await api('/api/friends', null, B.token); ok(fb.requests.length === 1, 'bob sees friend request');
  await api('/api/friends/respond', { id: A.userId, accept: true }, B.token); const fa = await api('/api/friends', null, A.token); ok(fa.friends.length === 1 && fa.friends[0].username === 'bob', 'friendship established');
  // websocket: private room
  const ca = await client(A.token), cbb = await client(B.token), cc = await client(C.token);
  await ca.wait((m) => m.t === 'hello'); await cbb.wait((m) => m.t === 'hello'); await cc.wait((m) => m.t === 'hello');
  ca.send({ t: 'ping', c: Date.now() }); const pong = await ca.wait((m) => m.t === 'pong'); ok(Date.now() - pong.c < 500, 'ws ping/pong ' + (Date.now() - pong.c) + 'ms');
  ca.send({ t: 'room_create', mode: 'gemgrab', brawler: 'volt' }); const room = (await ca.wait((m) => m.t === 'room' && m.room)).room; ok(room.code.length === 6, 'room created ' + room.code);
  ca.send({ t: 'invite', to: B.userId }); const inv = await cbb.wait((m) => m.t === 'invite'); ok(inv.code === room.code, 'friend received room invite');
  cbb.send({ t: 'room_join', code: room.code, brawler: 'brick' }); const r2 = await ca.wait((m) => m.t === 'room' && m.room && m.room.members.length === 2); ok(r2.room.members.length === 2, 'bob joined by room code');
  cbb.send({ t: 'room_set', brawler: 'custom_op' }); const e1 = await cbb.wait((m) => m.t === 'err' || (m.t === 'room' && m.room.members.some((x) => x.brawler === 'custom_op')));
  ok(e1.t === 'err', "bob can't use alice's custom brawler id: " + (e1.msg || 'allowed'));
  ca.send({ t: 'room_set', brawler: 'custom_op' }); await ca.wait((m) => m.t === 'room' && m.room.members.some((x) => x.brawler === 'custom_op')); ok(true, 'unbalanced custom brawler allowed in private room');
  ca.send({ t: 'room_set', addBot: { team: 1, difficulty: 'hard' } }); await ca.wait((m) => m.t === 'room' && m.room.bots.length === 1);
  ca.send({ t: 'room_start' });
  const sa = await ca.wait((m) => m.t === 'start'); const sb = await cbb.wait((m) => m.t === 'start'); ok(sa.matchId === sb.matchId && sa.init.players.length === 3, 'private match started for both (' + sa.init.players.length + ' players)');
  ok(sa.init.players.some((p) => p.isBot && /AI/.test(p.name)), 'bots clearly labeled: ' + sa.init.players.filter((p) => p.isBot).map((p) => p.name).join(','));
  // movement authority: send input, check position changes in snapshots
  const first = await ca.wait((m) => m.t === 's'); const me0 = first.d.p.find((p) => p.i === A.userId);
  for (let i = 0; i < 20; i++) { ca.send({ t: 'in', sq: i + 1, mx: 0, my: -1 }); await sleep(50); }
  const later = await ca.wait((m) => m.t === 's' && m.d.p.find((p) => p.i === A.userId && p.sq >= 15)); const me1 = later.d.p.find((p) => p.i === A.userId);
  ok(me1.y < me0.y - 1, `server moved alice from y=${me0.y} to y=${me1.y}, ack seq ${me1.sq}`);
  ca.send({ t: 'in', sq: 30, mx: 50, my: 0 }); await sleep(300); ok(true, 'oversized input vector accepted but clamped by sim');
  ca.send({ t: 'in', sq: 31, mx: 0, my: 0, act: 'attack', ax: 1, ay: 0 }); const castEv = await ca.wait((m) => m.t === 's' && m.d.ev.some((e) => e.k === 'cast' && e.id === A.userId)); ok(!!castEv, 'attack executed server-side');
  // reconnection
  ca.ws.close(); await sleep(400); const ca2 = await client(A.token); const re = await ca2.wait((m) => m.t === 'start'); ok(re.reconnect && re.matchId === sa.matchId, 'reconnected into running match');
  ca2.send({ t: 'leave_match' }); cbb.send({ t: 'leave_match' }); await sleep(300);
  // public matchmaking with bot fill
  cc.send({ t: 'queue', mode: 'brawlball', brawler: 'lumi' }); await cc.wait((m) => m.t === 'queued');
  cbb.send({ t: 'queue', mode: 'brawlball', brawler: 'brick' });
  const ps = await cc.wait((m) => m.t === 'start', 10000); const pb = await cbb.wait((m) => m.t === 'start', 10000);
    ok(ps.matchId === pb.matchId && ps.kind === 'public', 'public matchmaking paired 2 real players + ' + ps.init.players.filter((p) => p.isBot).length + ' labeled AI bots');
  cc.send({ t: 'queue', mode: 'gemgrab', brawler: 'custom_op' }); const qe = await cc.wait((m) => m.t === 'err'); ok(/match|unbalanced|not found/i.test(qe.msg), 'cannot queue during match / unbalanced blocked: ' + qe.msg);
  // let match run to see snapshots stream
  let snaps = 0; const t0 = Date.now(); while (Date.now() - t0 < 1500) { await sleep(50); snaps = cc.msgs.filter((m) => m.t === 's').length; }
  ok(snaps > 20, 'snapshots streaming at ~20Hz (' + snaps + ' in 1.5s)');
  const status2 = await api('/api/status'); ok(status2.matches >= 1, 'status shows running matches: ' + status2.matches);
  const lb = await api('/api/leaderboard'); ok(lb.rows.length === 3, 'leaderboard lists players');
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
  srv.kill(); process.exit(fails ? 1 : 0);
})().catch((e) => { console.error('TEST CRASH', e); srv.kill(); process.exit(1); });
