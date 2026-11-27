// Plays a full online Knockout match (2 idle humans + AI bots) and checks server-side rewards & progression persist.
const { spawn } = require('child_process'); const path = require('path'); const fs = require('fs'); const os = require('os'); const WebSocket = require('ws');
const PORT = 19000 + Math.floor(Math.random() * 900); const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gf-'));
const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: Object.assign({}, process.env, { PORT, DATA_DIR: dataDir, JWT_SECRET: 't', BOT_FILL_SECONDS: '1', DATABASE_URL: '' }), stdio: 'ignore' });
const base = 'http://127.0.0.1:' + PORT; const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const api = async (p, b, t) => (await fetch(base + p, { method: b ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (t || '') }, body: b ? JSON.stringify(b) : undefined })).json();
(async () => {
  for (let i = 0; i < 50; i++) { try { await fetch(base + '/api/ping'); break; } catch (e) { await sleep(100); } }
  const users = [await api('/api/register', { username: 'kim', password: 'secret12' }), await api('/api/register', { username: 'lee', password: 'secret12' })];
  const ends = await Promise.all(users.map((u, i) => new Promise((res, rej) => {
    const ws = new WebSocket(base.replace('http', 'ws') + '/ws'); let started = false;
    ws.on('open', () => ws.send(JSON.stringify({ t: 'auth', token: u.token })));
    ws.on('message', (d) => { const m = JSON.parse(d); if (m.t === 'hello') ws.send(JSON.stringify({ t: 'queue', mode: 'knockout', brawler: i ? 'comet' : 'brick' })); if (m.t === 'start') started = m.matchId; if (m.t === 'end') { ws.close(); res({ started, m }); } });
    setTimeout(() => rej(new Error('match did not finish')), 200000);
  })));
  const [a, b] = ends; console.log('same match:', a.started === b.started, '| reason:', a.m.result.reason, '| winner team:', a.m.result.winner, '| duration:', a.m.result.duration + 's');
  for (let i = 0; i < 2; i++) { const me = ends[i].m.result.players.find((p) => p.id === users[i].userId); console.log(users[i].profile.username, 'outcome', me.outcome, 'rewards', JSON.stringify(ends[i].m.rewards)); }
  const p = (await api('/api/me', null, users[0].token)).profile; console.log('persisted: trophies', p.trophies, 'coins', p.coins, 'matches', p.stats.matches, 'history', p.history.length, 'quest progress', p.quests.daily.map((q) => q.k + ':' + q.p).join(','), 'passXp', p.pass.xp);
  srv.kill(); process.exit(0);
})().catch((e) => { console.error(e); srv.kill(); process.exit(1); });
