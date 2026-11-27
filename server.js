/* Gemfall Arena — authoritative multiplayer server.
 * Node.js (no framework needed) + ws WebSockets + PostgreSQL/Supabase (or a JSON file store for self-hosting/dev).
 * Every match is simulated here with public/sim.js; clients only send joystick input.
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const Sim = require('./public/sim.js');

try { // tiny .env loader (no dependency)
  const envPath = path.join(__dirname, '.env');
  if (fs.existsSync(envPath)) for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) { const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/); if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, ''); }
} catch (e) { /* ignore */ }

const CFG = {
  port: +process.env.PORT || 8080,
  secret: process.env.JWT_SECRET || '',
  dbUrl: process.env.DATABASE_URL || '',
  dataDir: process.env.DATA_DIR || path.join(__dirname, 'data'),
  region: process.env.REGION || 'local',
  serverName: process.env.SERVER_NAME || 'Gemfall Server',
  cors: (process.env.CORS_ORIGIN || '*').split(',').map((s) => s.trim()).filter(Boolean),
  botFill: +process.env.BOT_FILL_SECONDS || 15,
  rankedBotFill: +process.env.RANKED_BOT_FILL_SECONDS || 45,
  maxUploadMb: +process.env.MAX_UPLOAD_MB || 15,
  maxUserStorageMb: +process.env.MAX_USER_STORAGE_MB || 300,
  startGems: 10000,
  claimGems: +process.env.FREE_GEM_CLAIM || 1000,
  version: '1.0.0'
};
if (!CFG.secret) {
  CFG.secret = crypto.randomBytes(32).toString('hex');
  console.warn('[warn] JWT_SECRET not set — using a random secret (logins reset on restart). Set JWT_SECRET in production.');
}

/* =============================== Storage =============================== */
function jsonStore() {
  fs.mkdirSync(path.join(CFG.dataDir, 'models'), { recursive: true });
  const file = path.join(CFG.dataDir, 'db.json');
  let db = { users: {}, brawlers: {}, maps: {}, models: {}, matches: [] };
  if (fs.existsSync(file)) try { db = Object.assign(db, JSON.parse(fs.readFileSync(file, 'utf8'))); } catch (e) { console.error('db.json unreadable, starting fresh', e.message); }
  let timer = null;
  const persist = () => { if (timer) return; timer = setTimeout(() => { timer = null; const tmp = file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(db)); fs.renameSync(tmp, file); }, 400); };
  const clone = (o) => (o ? JSON.parse(JSON.stringify(o)) : null);
  return {
    kind: 'json',
    async init() {},
    async getUserByName(lc) { const u = Object.values(db.users).find((x) => x.username_lc === lc); return clone(u); },
    async getUser(id) { return clone(db.users[id]); },
    async getUsers(ids) { return ids.map((id) => clone(db.users[id])).filter(Boolean); },
    async createUser(u) { if (Object.values(db.users).some((x) => x.username_lc === u.username_lc)) throw new Error('taken'); db.users[u.id] = clone(u); persist(); },
    async saveProfile(id, profile) { const u = db.users[id]; if (!u) return; u.profile = clone(profile); u.trophies = profile.trophies; u.rank_points = profile.rankPoints; persist(); },
    async top(field, limit) { return Object.values(db.users).sort((a, b) => (b[field] || 0) - (a[field] || 0)).slice(0, limit).map((u) => ({ username: u.username, trophies: u.trophies, rank_points: u.rank_points, level: u.profile.level, fav: u.profile.favorite })); },
    async saveBrawler(owner, def, score, balanced) { db.brawlers[def.id] = { id: def.id, owner_id: owner, name: def.name, def: clone(def), score, balanced, updated: Date.now() }; persist(); },
    async getBrawler(id) { return clone(db.brawlers[id]); },
    async listBrawlers(owner) { return Object.values(db.brawlers).filter((b) => b.owner_id === owner).map(clone); },
    async deleteBrawler(owner, id) { if (db.brawlers[id] && db.brawlers[id].owner_id === owner) { delete db.brawlers[id]; persist(); } },
    async saveMap(owner, code, map) { db.maps[code] = { code, owner_id: owner, name: map.name, data: clone(map) }; persist(); },
    async getMap(code) { return clone(db.maps[code]); },
    async listMaps(owner) { return Object.values(db.maps).filter((m) => m.owner_id === owner).map(clone); },
    async saveModel(id, owner, filename, mime, buf) { fs.writeFileSync(path.join(CFG.dataDir, 'models', id), buf); db.models[id] = { id, owner_id: owner, filename, mime, size: buf.length }; persist(); },
    async getModel(id) { const m = db.models[id]; if (!m) return null; return Object.assign({}, m, { data: fs.readFileSync(path.join(CFG.dataDir, 'models', id)) }); },
    async userStorage(owner) { return Object.values(db.models).filter((m) => m.owner_id === owner).reduce((s, m) => s + m.size, 0); },
    async addMatch(rec) { db.matches.unshift(rec); db.matches.length = Math.min(db.matches.length, 500); persist(); },
    async count() { return Object.keys(db.users).length; }
  };
}

function pgStore() {
  let Pool;
  try { ({ Pool } = require('pg')); } catch (e) { console.error('DATABASE_URL is set but the "pg" package is missing. Run: npm install pg'); process.exit(1); }
  const pool = new Pool({ connectionString: CFG.dbUrl, ssl: /localhost|127\.0\.0\.1/.test(CFG.dbUrl) || process.env.PGSSL === 'off' ? false : { rejectUnauthorized: false }, max: 10 });
  const q = (sql, args) => pool.query(sql, args);
  return {
    kind: 'postgres',
    async init() { await q(fs.readFileSync(path.join(__dirname, 'database.sql'), 'utf8')); },
    async getUserByName(lc) { const r = await q('SELECT * FROM users WHERE username_lc=$1', [lc]); return r.rows[0] || null; },
    async getUser(id) { const r = await q('SELECT * FROM users WHERE id=$1', [id]); return r.rows[0] || null; },
    async getUsers(ids) { if (!ids.length) return []; const r = await q('SELECT * FROM users WHERE id = ANY($1)', [ids]); return r.rows; },
    async createUser(u) { await q('INSERT INTO users (id, username, username_lc, pass_hash, profile, trophies, rank_points) VALUES ($1,$2,$3,$4,$5,0,0)', [u.id, u.username, u.username_lc, u.pass_hash, u.profile]); },
    async saveProfile(id, p) { await q('UPDATE users SET profile=$2, trophies=$3, rank_points=$4, updated_at=now() WHERE id=$1', [id, p, p.trophies | 0, p.rankPoints | 0]); },
    async top(field, limit) { const col = field === 'rank_points' ? 'rank_points' : 'trophies'; const r = await q(`SELECT username, trophies, rank_points, profile->>'level' AS level, profile->>'favorite' AS fav FROM users ORDER BY ${col} DESC LIMIT $1`, [limit]); return r.rows; },
    async saveBrawler(owner, def, score, balanced) { await q('INSERT INTO custom_brawlers (id, owner_id, name, def, score, balanced) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (id) DO UPDATE SET name=$3, def=$4, score=$5, balanced=$6, updated_at=now() WHERE custom_brawlers.owner_id=$2', [def.id, owner, def.name, def, score, balanced]); },
    async getBrawler(id) { const r = await q('SELECT * FROM custom_brawlers WHERE id=$1', [id]); return r.rows[0] || null; },
    async listBrawlers(owner) { const r = await q('SELECT * FROM custom_brawlers WHERE owner_id=$1 ORDER BY updated_at DESC', [owner]); return r.rows; },
    async deleteBrawler(owner, id) { await q('DELETE FROM custom_brawlers WHERE id=$1 AND owner_id=$2', [id, owner]); },
    async saveMap(owner, code, map) { await q('INSERT INTO maps (code, owner_id, name, data) VALUES ($1,$2,$3,$4)', [code, owner, map.name, map]); },
    async getMap(code) { const r = await q('SELECT * FROM maps WHERE code=$1', [code]); return r.rows[0] || null; },
    async listMaps(owner) { const r = await q('SELECT * FROM maps WHERE owner_id=$1 ORDER BY created_at DESC', [owner]); return r.rows; },
    async saveModel(id, owner, filename, mime, buf) { await q('INSERT INTO models (id, owner_id, filename, mime, size, data) VALUES ($1,$2,$3,$4,$5,$6)', [id, owner, filename, mime, buf.length, buf]); },
    async getModel(id) { const r = await q('SELECT * FROM models WHERE id=$1', [id]); return r.rows[0] || null; },
    async userStorage(owner) { const r = await q('SELECT COALESCE(SUM(size),0) AS s FROM models WHERE owner_id=$1', [owner]); return +r.rows[0].s; },
    async addMatch(rec) { await q('INSERT INTO matches (id, mode, kind, region, result) VALUES ($1,$2,$3,$4,$5)', [rec.id, rec.mode, rec.kind, rec.region, rec.result]); },
    async count() { const r = await q('SELECT count(*)::int AS c FROM users'); return r.rows[0].c; }
  };
}
const DB = CFG.dbUrl ? pgStore() : jsonStore();

/* ============================ Auth helpers ============================= */
const b64 = (b) => Buffer.from(b).toString('base64url');
function signToken(uid) { const body = b64(JSON.stringify({ uid, exp: Date.now() + 30 * 864e5 })); return body + '.' + crypto.createHmac('sha256', CFG.secret).update(body).digest('base64url'); }
function verifyToken(t) {
  if (typeof t !== 'string' || t.indexOf('.') < 0) return null;
  const [body, sig] = t.split('.'); const exp = crypto.createHmac('sha256', CFG.secret).update(body).digest('base64url');
  if (sig.length !== exp.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(exp))) return null;
  try { const d = JSON.parse(Buffer.from(body, 'base64url').toString()); return d.exp > Date.now() ? d.uid : null; } catch (e) { return null; }
}
function hashPass(pw) { const salt = crypto.randomBytes(16); const h = crypto.scryptSync(pw, salt, 64); return 'scrypt$' + salt.toString('hex') + '$' + h.toString('hex'); }
function checkPass(pw, stored) { const [, s, h] = String(stored).split('$'); if (!s || !h) return false; const d = crypto.scryptSync(pw, Buffer.from(s, 'hex'), 64); return crypto.timingSafeEqual(d, Buffer.from(h, 'hex')); }
const newId = (n = 12) => crypto.randomBytes(n).toString('base64url').replace(/[^\w]/g, '').slice(0, n);
const roomCode = () => { const a = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; let s = ''; for (let i = 0; i < 6; i++) s += a[crypto.randomInt(a.length)]; return s; };

/* ============================= Progression ============================= */
const DIVISIONS = [['Bronze', 0], ['Silver', 200], ['Gold', 500], ['Diamond', 900], ['Mythic', 1400], ['Legendary', 2000], ['Masters', 2800]];
const division = (rp) => { let d = DIVISIONS[0][0]; for (const [n, v] of DIVISIONS) if (rp >= v) d = n; return d; };
const SKINS = [{ id: 0, name: 'Classic' }, { id: 1, name: 'Neon' }, { id: 2, name: 'Golden' }, { id: 3, name: 'Shadow' }, { id: 4, name: 'Candy' }, { id: 5, name: 'Frostbite' }];
const SHOP = [
  { id: 'coins_1000', name: '1,000 Coins', cost: 100, give: { coins: 1000 } },
  { id: 'coins_5000', name: '5,000 Coins', cost: 400, give: { coins: 5000 } },
  { id: 'pp_200', name: '200 Power Points', cost: 80, give: { powerPoints: 200 } },
  { id: 'pp_1000', name: '1,000 Power Points', cost: 350, give: { powerPoints: 1000 } },
  { id: 'title_champ', name: 'Title: Arena Champ', cost: 0, give: { title: 'Arena Champ' } },
  { id: 'title_gem', name: 'Title: Gem Hoarder', cost: 0, give: { title: 'Gem Hoarder' } },
  { id: 'title_maker', name: 'Title: Brawler Maker', cost: 0, give: { title: 'Brawler Maker' } },
  { id: 'pin_star', name: 'Pin: Star', cost: 0, give: { pin: '⭐' } },
  { id: 'pin_fire', name: 'Pin: Fire', cost: 0, give: { pin: '🔥' } },
  { id: 'pin_gg', name: 'Pin: GG', cost: 0, give: { pin: '🤝' } }
];
const FREE_GEM_PACKS = [30, 80, 170, 360, 950, 2000];
const QUEST_POOL = [
  { k: 'win', n: 2, txt: 'Win {n} matches' }, { k: 'play', n: 3, txt: 'Play {n} matches' }, { k: 'kills', n: 8, txt: 'Defeat {n} enemies' },
  { k: 'damage', n: 30000, txt: 'Deal {n} damage' }, { k: 'heal', n: 8000, txt: 'Heal {n} HP' }, { k: 'mode_gemgrab', n: 2, txt: 'Play {n} Gem Grab matches' },
  { k: 'mode_brawlball', n: 2, txt: 'Play {n} Brawl Ball matches' }, { k: 'mode_showdown', n: 2, txt: 'Play {n} Showdown matches' }
];
const dayKey = () => new Date().toISOString().slice(0, 10);
const weekKey = () => { const d = new Date(); const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())); const day = t.getUTCDay() || 7; t.setUTCDate(t.getUTCDate() + 4 - day); const y = new Date(Date.UTC(t.getUTCFullYear(), 0, 1)); return t.getUTCFullYear() + '-W' + Math.ceil(((t - y) / 864e5 + 1) / 7); };
function genQuests(seedKey, count, mult, weekly) {
  let h = 0; for (const c of seedKey) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const pool = QUEST_POOL.slice(); const out = [];
  for (let i = 0; i < count && pool.length; i++) { const q = pool.splice(h % pool.length, 1)[0]; h = (h * 1103515245 + 12345) >>> 0; out.push({ id: (weekly ? 'w' : 'd') + i, k: q.k, n: q.n * mult, txt: q.txt.replace('{n}', (q.n * mult).toLocaleString('en')), p: 0, done: false, claimed: false, reward: weekly ? { gems: 150, coins: 600, passXp: 800 } : { gems: 40, coins: 150, passXp: 250 } }); }
  return out;
}
function refreshQuests(p) {
  if (!p.quests || p.quests.day !== dayKey()) p.quests = Object.assign(p.quests || {}, { day: dayKey(), daily: genQuests(dayKey(), 3, 1, false) });
  if (p.quests.week !== weekKey()) { p.quests.week = weekKey(); p.quests.weekly = genQuests(weekKey(), 3, 4, true); }
}
function newProfile(username) {
  const p = { username, gems: CFG.startGems, coins: 2000, powerPoints: 500, trophies: 0, rankPoints: 0, xp: 0, level: 1, favorite: 'volt',
    brawlers: { volt: { unlocked: true, level: 1, trophies: 0, skin: 0, skins: [0] } }, titles: [], pins: [], title: '', pass: { xp: 0, claimed: [] },
    stats: { matches: 0, wins: 0, kills: 0, damage: 0, healed: 0, bestTrophies: 0 }, history: [], friends: [], requests: [], lastClaim: 0, totalClaimed: 0, created: Date.now() };
  refreshQuests(p); return p;
}
function ensureProfile(p) {
  p.brawlers = p.brawlers || {}; for (const b of Sim.BUILTIN_BRAWLERS) if (p.brawlers[b.id] && !p.brawlers[b.id].skins) p.brawlers[b.id].skins = [0];
  p.friends = p.friends || []; p.requests = p.requests || []; p.history = p.history || []; p.titles = p.titles || []; p.pins = p.pins || []; p.pass = p.pass || { xp: 0, claimed: [] }; refreshQuests(p); return p;
}
const PASS_TIERS = Array.from({ length: 30 }, (_, i) => ({ tier: i + 1, xp: (i + 1) * 500, reward: i % 5 === 4 ? { gems: 100 } : i % 5 === 1 ? { powerPoints: 100 } : i % 5 === 3 ? { skinToken: 1 } : { coins: 300 } }));
const upgradeCost = (lvl) => ({ pp: Math.round(20 * Math.pow(lvl, 1.6)), coins: Math.round(25 * lvl * lvl) });
function publicProfile(p) {
  const out = JSON.parse(JSON.stringify(p)); out.division = division(p.rankPoints); out.passTiers = PASS_TIERS; out.skinsCatalog = SKINS; out.shop = SHOP; out.freeGemPacks = FREE_GEM_PACKS; out.divisions = DIVISIONS;
  out.upgradeCosts = {}; for (let l = 1; l < 11; l++) out.upgradeCosts[l] = upgradeCost(l); return out;
}

/* ============================== HTTP layer ============================= */
const PUBLIC = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon', '.txt': 'text/plain' };
const UPLOAD_TYPES = { glb: 'model/gltf-binary', gltf: 'model/gltf+json', fbx: 'application/octet-stream', obj: 'text/plain', bin: 'application/octet-stream', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg' };
const buckets = new Map();
function rateOk(key, perMin) { const now = Date.now(); let b = buckets.get(key); if (!b || now - b.t > 60000) { b = { t: now, n: 0 }; buckets.set(key, b); } b.n++; return b.n <= perMin; }
setInterval(() => { const now = Date.now(); for (const [k, b] of buckets) if (now - b.t > 120000) buckets.delete(k); }, 60000).unref();

function cors(req, res) {
  const o = req.headers.origin;
  if (o && (CFG.cors.indexOf('*') >= 0 || CFG.cors.indexOf(o) >= 0)) { res.setHeader('Access-Control-Allow-Origin', o); res.setHeader('Vary', 'Origin'); }
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Filename');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
}
function send(res, code, obj) { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); }
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on('data', (c) => { n += c.length; if (n > limit) { reject(Object.assign(new Error('Payload too large'), { code: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks))); req.on('error', reject);
  });
}
async function readJson(req, limit = 4 * 1024 * 1024) { const b = await readBody(req, limit); try { return b.length ? JSON.parse(b.toString('utf8')) : {}; } catch (e) { throw Object.assign(new Error('Bad JSON'), { code: 400 }); } }
const clientIp = (req) => (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress;

async function authUser(req) { const h = req.headers.authorization || ''; const uid = verifyToken(h.replace(/^Bearer\s+/i, '')); if (!uid) return null; const u = await DB.getUser(uid); if (u) ensureProfile(u.profile); return u; }
function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname); if (rel === '/') rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
  fs.stat(file, (err, s) => {
    if (err || !s.isFile()) { // SPA fallback
      if (!path.extname(rel)) return serveStatic(req, res, '/index.html');
      res.writeHead(404); return res.end('Not found');
    }
    const ext = path.extname(file);
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': ext === '.html' || rel === '/service-worker.js' ? 'no-cache' : 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff' });
    fs.createReadStream(file).pipe(res);
  });
}

const routes = {};
const route = (method, p, fn, opts = {}) => { routes[method + ' ' + p] = { fn, opts }; };

route('GET', '/api/ping', async () => ({ ok: true, t: Date.now(), region: CFG.region }));
route('GET', '/api/status', async () => ({ name: CFG.serverName, region: CFG.region, version: CFG.version, uptime: Math.round(process.uptime()), online: online.size, matches: matches.size,
  playersInMatches: [...matches.values()].reduce((s, m) => s + m.humans.size, 0), queues: Object.fromEntries([...queues].map(([k, v]) => [k, v.length])), rooms: rooms.size, db: DB.kind, users: await DB.count(), tickRate: 1 / Sim.TICK, memoryMb: Math.round(process.memoryUsage().rss / 1048576) }));

route('POST', '/api/register', async (req, body) => {
  const username = String(body.username || '').trim(); const pw = String(body.password || '');
  if (!/^[A-Za-z0-9_]{3,16}$/.test(username)) throw Object.assign(new Error('Username must be 3-16 letters, numbers or _'), { code: 400 });
  if (pw.length < 6 || pw.length > 128) throw Object.assign(new Error('Password must be at least 6 characters'), { code: 400 });
  if (await DB.getUserByName(username.toLowerCase())) throw Object.assign(new Error('Username already taken'), { code: 409 });
  const u = { id: newId(14), username, username_lc: username.toLowerCase(), pass_hash: hashPass(pw), profile: newProfile(username) };
  try { await DB.createUser(u); } catch (e) { throw Object.assign(new Error('Username already taken'), { code: 409 }); }
  return { token: signToken(u.id), userId: u.id, profile: publicProfile(u.profile) };
}, { rate: 10 });
route('POST', '/api/login', async (req, body) => {
  const u = await DB.getUserByName(String(body.username || '').trim().toLowerCase());
  if (!u || !checkPass(String(body.password || ''), u.pass_hash)) throw Object.assign(new Error('Wrong username or password'), { code: 401 });
  ensureProfile(u.profile); return { token: signToken(u.id), userId: u.id, profile: publicProfile(u.profile) };
}, { rate: 20 });
route('GET', '/api/me', async (req, body, u) => ({ userId: u.id, profile: publicProfile(u.profile) }), { auth: true });

route('POST', '/api/claim-gems', async (req, body, u) => {
  const p = u.profile; const now = Date.now();
  const amount = FREE_GEM_PACKS.indexOf(body.pack | 0) >= 0 ? body.pack | 0 : CFG.claimGems;
  if (now - (p.lastClaim || 0) < 1500) throw Object.assign(new Error('Slow down a little — claim again in a second'), { code: 429 });
  p.gems += amount; p.lastClaim = now; p.totalClaimed = (p.totalClaimed || 0) + amount;
  await DB.saveProfile(u.id, p); return { gems: p.gems, added: amount };
}, { auth: true });
route('POST', '/api/shop/buy', async (req, body, u) => {
  const p = u.profile; const item = SHOP.find((s) => s.id === body.item); if (!item) throw Object.assign(new Error('Unknown item'), { code: 404 });
  if (p.gems < item.cost) throw Object.assign(new Error('Not enough gems — claim free gems first'), { code: 400 });
  p.gems -= item.cost; const g = item.give;
  if (g.coins) p.coins += g.coins; if (g.powerPoints) p.powerPoints += g.powerPoints;
  if (g.title && p.titles.indexOf(g.title) < 0) p.titles.push(g.title); if (g.pin && p.pins.indexOf(g.pin) < 0) p.pins.push(g.pin);
  await DB.saveProfile(u.id, p); return { profile: publicProfile(p) };
}, { auth: true });
route('POST', '/api/brawler/unlock', async (req, body, u) => {
  const p = u.profile; const id = String(body.id || '');
  if (!Sim.BUILTIN_BRAWLERS.find((b) => b.id === id)) throw Object.assign(new Error('Unknown brawler'), { code: 404 });
  if (!p.brawlers[id]) p.brawlers[id] = { unlocked: true, level: 1, trophies: 0, skin: 0, skins: [0] };
  await DB.saveProfile(u.id, p); return { profile: publicProfile(p) };
}, { auth: true });
route('POST', '/api/brawler/unlock-all', async (req, body, u) => {
  const p = u.profile; for (const b of Sim.BUILTIN_BRAWLERS) if (!p.brawlers[b.id]) p.brawlers[b.id] = { unlocked: true, level: 1, trophies: 0, skin: 0, skins: [0] };
  await DB.saveProfile(u.id, p); return { profile: publicProfile(p) };
}, { auth: true });
route('POST', '/api/brawler/upgrade', async (req, body, u) => {
  const p = u.profile; const b = p.brawlers[String(body.id || '')]; if (!b) throw Object.assign(new Error('Unlock this brawler first'), { code: 400 });
  if (b.level >= 11) throw Object.assign(new Error('Already max level'), { code: 400 });
  const c = upgradeCost(b.level); if (p.powerPoints < c.pp || p.coins < c.coins) throw Object.assign(new Error(`Need ${c.pp} power points and ${c.coins} coins`), { code: 400 });
  p.powerPoints -= c.pp; p.coins -= c.coins; b.level++; await DB.saveProfile(u.id, p); return { profile: publicProfile(p) };
}, { auth: true });
route('POST', '/api/brawler/skin', async (req, body, u) => {
  const p = u.profile; const b = p.brawlers[String(body.id || '')]; const s = body.skin | 0;
  if (!b || !SKINS.find((k) => k.id === s)) throw Object.assign(new Error('Unknown'), { code: 400 });
  if (b.skins.indexOf(s) < 0) b.skins.push(s); // all skins are free
  b.skin = s; await DB.saveProfile(u.id, p); return { profile: publicProfile(p) };
}, { auth: true });
route('POST', '/api/profile/update', async (req, body, u) => {
  const p = u.profile;
  if (typeof body.favorite === 'string' && (p.brawlers[body.favorite] || body.favorite.startsWith('custom_'))) p.favorite = body.favorite.slice(0, 48);
  if (typeof body.title === 'string' && (body.title === '' || p.titles.indexOf(body.title) >= 0)) p.title = body.title;
  await DB.saveProfile(u.id, p); return { profile: publicProfile(p) };
}, { auth: true });
route('POST', '/api/quests/claim', async (req, body, u) => {
  const p = u.profile; const q = [...p.quests.daily, ...p.quests.weekly].find((x) => x.id === body.id);
  if (!q || !q.done || q.claimed) throw Object.assign(new Error('Quest not ready'), { code: 400 });
  q.claimed = true; p.gems += q.reward.gems; p.coins += q.reward.coins; p.pass.xp += q.reward.passXp; await DB.saveProfile(u.id, p); return { profile: publicProfile(p) };
}, { auth: true });
route('POST', '/api/pass/claim', async (req, body, u) => {
  const p = u.profile; const t = PASS_TIERS.find((x) => x.tier === (body.tier | 0));
  if (!t || p.pass.xp < t.xp || p.pass.claimed.indexOf(t.tier) >= 0) throw Object.assign(new Error('Tier not ready'), { code: 400 });
  p.pass.claimed.push(t.tier); const r = t.reward;
  if (r.gems) p.gems += r.gems; if (r.coins) p.coins += r.coins; if (r.powerPoints) p.powerPoints += r.powerPoints; if (r.skinToken) p.coins += 500;
  await DB.saveProfile(u.id, p); return { profile: publicProfile(p) };
}, { auth: true });
route('GET', '/api/leaderboard', async (req) => {
  const type = new URL(req.url, 'http://x').searchParams.get('type') === 'ranked' ? 'rank_points' : 'trophies';
  const rows = await DB.top(type, 100); return { type, rows: rows.map((r, i) => ({ rank: i + 1, username: r.username, trophies: r.trophies, rankPoints: r.rank_points, division: division(r.rank_points), level: +r.level || 1 })) };
});
route('GET', '/api/history', async (req, body, u) => ({ history: u.profile.history, stats: u.profile.stats }), { auth: true });

// ---- friends ----
route('GET', '/api/friends', async (req, body, u) => {
  const fr = await DB.getUsers(u.profile.friends); const rq = await DB.getUsers(u.profile.requests);
  const st = (id) => (userMatch.has(id) ? 'in match' : online.has(id) ? 'online' : 'offline');
  return { friends: fr.map((f) => ({ id: f.id, username: f.username, trophies: f.trophies, status: st(f.id) })), requests: rq.map((f) => ({ id: f.id, username: f.username })) };
}, { auth: true });
route('POST', '/api/friends/request', async (req, body, u) => {
  const t = await DB.getUserByName(String(body.username || '').toLowerCase()); if (!t) throw Object.assign(new Error('Player not found'), { code: 404 });
  if (t.id === u.id) throw Object.assign(new Error("That's you!"), { code: 400 });
  ensureProfile(t.profile);
  if (u.profile.friends.indexOf(t.id) >= 0) return { ok: true, already: true };
  if (u.profile.requests.indexOf(t.id) >= 0) { // they already asked us: accept
    u.profile.requests.splice(u.profile.requests.indexOf(t.id), 1); u.profile.friends.push(t.id); t.profile.friends.push(u.id);
    await DB.saveProfile(u.id, u.profile); await DB.saveProfile(t.id, t.profile); notify(t.id, { t: 'friend', msg: u.username + ' accepted your friend request' }); return { ok: true, accepted: true };
  }
  if (t.profile.requests.indexOf(u.id) < 0) { t.profile.requests.push(u.id); if (t.profile.requests.length > 100) t.profile.requests.shift(); await DB.saveProfile(t.id, t.profile); }
  notify(t.id, { t: 'friend', msg: u.username + ' sent you a friend request' }); return { ok: true };
}, { auth: true, rate: 30 });
route('POST', '/api/friends/respond', async (req, body, u) => {
  const id = String(body.id || ''); const i = u.profile.requests.indexOf(id); if (i < 0) throw Object.assign(new Error('No such request'), { code: 404 });
  u.profile.requests.splice(i, 1);
  if (body.accept) { const t = await DB.getUser(id); if (t) { ensureProfile(t.profile); if (u.profile.friends.indexOf(id) < 0) u.profile.friends.push(id); if (t.profile.friends.indexOf(u.id) < 0) t.profile.friends.push(u.id); await DB.saveProfile(t.id, t.profile); notify(t.id, { t: 'friend', msg: u.username + ' accepted your friend request' }); } }
  await DB.saveProfile(u.id, u.profile); return { ok: true };
}, { auth: true });
route('POST', '/api/friends/remove', async (req, body, u) => {
  const id = String(body.id || ''); u.profile.friends = u.profile.friends.filter((f) => f !== id); await DB.saveProfile(u.id, u.profile);
  const t = await DB.getUser(id); if (t) { ensureProfile(t.profile); t.profile.friends = t.profile.friends.filter((f) => f !== u.id); await DB.saveProfile(t.id, t.profile); }
  return { ok: true };
}, { auth: true });

// ---- custom brawlers ----
route('GET', '/api/custom-brawlers', async (req, body, u) => ({ brawlers: (await DB.listBrawlers(u.id)).map((b) => ({ id: b.id, name: b.name, score: b.score, balanced: b.balanced, def: b.def })) }), { auth: true });
route('POST', '/api/custom-brawlers', async (req, body, u) => {
  const def = Object.assign({}, body.brawler || {}, { custom: true });
  if (!String(def.id || '').startsWith('custom_')) def.id = 'custom_' + newId(10);
  const v = Sim.validateBrawler(def); if (!v.brawler) throw Object.assign(new Error(v.errors.join(', ')), { code: 400 });
  const ex = await DB.getBrawler(v.brawler.id); if (ex && ex.owner_id !== u.id) v.brawler.id = 'custom_' + newId(10);
  await DB.saveBrawler(u.id, v.brawler, v.score, v.balanced);
  return { brawler: v.brawler, score: v.score, balanced: v.balanced, errors: v.errors };
}, { auth: true, rate: 60 });
route('DELETE', '/api/custom-brawlers', async (req, body, u) => { await DB.deleteBrawler(u.id, String(new URL(req.url, 'http://x').searchParams.get('id') || '')); return { ok: true }; }, { auth: true });
route('GET', '/api/custom-brawlers/share', async (req) => {
  const b = await DB.getBrawler(String(new URL(req.url, 'http://x').searchParams.get('id') || '')); if (!b) throw Object.assign(new Error('Not found'), { code: 404 });
  return { brawler: b.def, score: b.score, balanced: b.balanced };
});

// ---- models (uploads) ----
route('POST', '/api/models', async (req, body, u) => {
  const name = String(req.headers['x-filename'] || 'model.glb').slice(0, 80); const ext = (name.split('.').pop() || '').toLowerCase();
  if (!UPLOAD_TYPES[ext]) throw Object.assign(new Error('File type not allowed'), { code: 400 });
  const buf = await readBody(req, CFG.maxUploadMb * 1048576);
  if (!buf.length) throw Object.assign(new Error('Empty file'), { code: 400 });
  if (ext === 'glb' && buf.slice(0, 4).toString() !== 'glTF') throw Object.assign(new Error('Not a valid GLB file'), { code: 400 });
  if (ext === 'png' && buf.slice(1, 4).toString() !== 'PNG') throw Object.assign(new Error('Not a valid PNG'), { code: 400 });
  if ((await DB.userStorage(u.id)) + buf.length > CFG.maxUserStorageMb * 1048576) throw Object.assign(new Error('Storage limit reached — delete old uploads'), { code: 400 });
  const id = newId(16); await DB.saveModel(id, u.id, name, UPLOAD_TYPES[ext], buf);
  return { id, url: '/api/models/' + id, size: buf.length, format: ext };
}, { auth: true, raw: true, rate: 60 });

// ---- maps ----
route('POST', '/api/maps', async (req, body, u) => {
  const v = Sim.validateMap(body.map); if (!v.ok) throw Object.assign(new Error(v.errors.join(', ')), { code: 400 });
  const code = 'M' + roomCode(); v.map.id = code; await DB.saveMap(u.id, code, v.map); return { code, map: v.map };
}, { auth: true, rate: 30 });
route('GET', '/api/maps', async (req, body, u) => {
  const code = new URL(req.url, 'http://x').searchParams.get('code');
  if (code) { const m = await DB.getMap(String(code).toUpperCase()); if (!m) throw Object.assign(new Error('Map not found'), { code: 404 }); return { map: m.data }; }
  return { maps: (await DB.listMaps(u.id)).map((m) => ({ code: m.code, name: m.name, mode: m.data.mode })) };
}, { auth: true });

const server = http.createServer(async (req, res) => {
  cors(req, res);
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  const url = new URL(req.url, 'http://x');
  if (req.method === 'GET' && url.pathname.startsWith('/api/models/')) {
    const m = await DB.getModel(url.pathname.slice(12).replace(/[^\w-]/g, '')).catch(() => null);
    if (!m) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': m.mime, 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'" });
    return res.end(m.data);
  }
  const r = routes[req.method + ' ' + url.pathname];
  if (!r) { if (url.pathname.startsWith('/api/')) return send(res, 404, { error: 'Not found' }); return serveStatic(req, res, url.pathname); }
  try {
    if (r.opts.rate && !rateOk(url.pathname + clientIp(req), r.opts.rate)) return send(res, 429, { error: 'Too many requests, try again in a minute' });
    let user = null;
    if (r.opts.auth) { user = await authUser(req); if (!user) return send(res, 401, { error: 'Please log in' }); }
    const body = req.method === 'POST' && !r.opts.raw ? await readJson(req) : {};
    send(res, 200, await r.fn(req, body, user));
  } catch (e) { if (!e.code || e.code >= 500) console.error(e); send(res, typeof e.code === 'number' ? e.code : 500, { error: e.code ? e.message : 'Server error' }); }
});

/* ============================ Realtime layer =========================== */
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 16 * 1024 });
const online = new Map(); // userId -> Set(ws)
const userMatch = new Map(); // userId -> matchId
const userRoom = new Map(); // userId -> room code
const userQueue = new Map(); // userId -> queue key
const matches = new Map();
const rooms = new Map();
const queues = new Map();
const parties = new Map(); // leaderId -> {leader, members:Set}
const userParty = new Map();

function sendWs(ws, msg) { if (ws && ws.readyState === 1) ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg)); }
function notify(uid, msg) { const s = online.get(uid); if (s) for (const ws of s) sendWs(ws, msg); }

async function resolveBrawler(user, brawlerId, allowUnbalanced) {
  const id = String(brawlerId || 'volt');
  const builtin = Sim.BUILTIN_BRAWLERS.find((b) => b.id === id);
  if (builtin) { let own = user.profile.brawlers[id]; if (!own) { own = user.profile.brawlers[id] = { unlocked: true, level: 1, trophies: 0, skin: 0, skins: [0] }; await DB.saveProfile(user.id, user.profile); } return { def: builtin, level: own.level, skin: own.skin || 0 }; } // every brawler is free: auto-unlock on first use
  const row = await DB.getBrawler(id); if (!row) throw new Error('Custom brawler not found — save it to the server first');
  if (row.owner_id !== user.id) throw new Error('That custom brawler belongs to another player — import a copy to use it');
  const v = Sim.validateBrawler(row.def); // re-validate on every use (server-side anti-cheat)
  if (!v.balanced && !allowUnbalanced) throw new Error(`"${v.brawler.name}" is unbalanced (power ${v.score}) — only allowed in private/custom matches`);
  return { def: v.brawler, level: 1, skin: 0 };
}

wss.on('connection', (ws, req) => {
  ws.uid = null; ws.alive = true; ws.tokens = 60; ws.strikes = 0; ws.ip = clientIp(req);
  ws.on('pong', () => { ws.alive = true; });
  ws.on('message', async (raw) => {
    ws.tokens -= 1; if (ws.tokens < 0) { if (++ws.strikes > 50) ws.terminate(); return; }
    let m; try { m = JSON.parse(raw.toString()); } catch (e) { if (++ws.strikes > 20) ws.terminate(); return; }
    if (!m || typeof m.t !== 'string') return;
    try { await handleWs(ws, m); } catch (e) { sendWs(ws, { t: 'err', msg: e.message || 'Error', ctx: m.t }); }
  });
  ws.on('close', () => onClose(ws));
});
setInterval(() => { for (const ws of wss.clients) { ws.tokens = Math.min(60, ws.tokens + 30); if (!ws.alive) { ws.terminate(); continue; } ws.alive = false; try { ws.ping(); } catch (e) { /* noop */ } } }, 1000).unref();
// refill ~30 msgs/s, heartbeat each 1s (dead sockets dropped after ~2s of silence)

async function handleWs(ws, m) {
  if (m.t === 'ping') return sendWs(ws, { t: 'pong', c: m.c, s: Date.now() });
  if (m.t === 'auth') {
    const uid = verifyToken(m.token); if (!uid) return sendWs(ws, { t: 'err', msg: 'Session expired, please log in again', ctx: 'auth' });
    const u = await DB.getUser(uid); if (!u) return sendWs(ws, { t: 'err', msg: 'Account not found', ctx: 'auth' });
    ws.uid = uid; ws.username = u.username; if (!online.has(uid)) online.set(uid, new Set()); online.get(uid).add(ws);
    sendWs(ws, { t: 'hello', userId: uid, username: u.username, region: CFG.region, server: CFG.serverName });
    const mid = userMatch.get(uid); const match = mid && matches.get(mid);
    if (match && !match.st.over) { match.reconnect(uid, ws); }
    const code = userRoom.get(uid); if (code && rooms.has(code)) sendWs(ws, { t: 'room', room: roomView(rooms.get(code)) });
    for (const f of u.profile.friends || []) notify(f, { t: 'presence', id: uid, status: 'online' });
    return;
  }
  if (!ws.uid) return sendWs(ws, { t: 'err', msg: 'Not logged in', ctx: m.t });
  const uid = ws.uid;
  switch (m.t) {
    case 'in': { const mid = userMatch.get(uid); const match = mid && matches.get(mid); if (match) match.input(uid, m); return; }
    case 'queue': {
      if (userMatch.has(uid)) throw new Error('Already in a match');
      const mode = Sim.MODES[m.mode] && m.mode !== 'training' ? m.mode : 'gemgrab'; const ranked = !!m.ranked;
      if (ranked && ['gemgrab', 'brawlball', 'knockout', 'heist'].indexOf(mode) < 0) throw new Error('Ranked supports Gem Grab, Brawl Ball, Knockout and Heist');
      const u = await DB.getUser(uid); ensureProfile(u.profile);
      const party = userParty.get(uid) ? parties.get(userParty.get(uid)) : null;
      if (party && party.leader !== uid) throw new Error('Only the team leader can start matchmaking');
      const members = party ? [...party.members] : [uid];
      if (mode === 'showdown' && members.length > 1) throw new Error('Solo Showdown is solo — leave your team first');
      if (members.length > Sim.MODES[mode].size) throw new Error('Team too big for this mode');
      const entries = [];
      for (const mid of members) {
        const mu = mid === uid ? u : await DB.getUser(mid); ensureProfile(mu.profile);
        const pick = mid === uid ? m.brawler : (party.picks && party.picks[mid]) || mu.profile.favorite || 'volt';
        const r = await resolveBrawler(mu, pick, false);
        entries.push({ uid: mid, name: mu.username, trophies: mu.profile.trophies, rp: mu.profile.rankPoints, b: r });
      }
      leaveQueue(uid);
      const key = (String(m.region || CFG.region).slice(0, 20)) + '|' + mode + '|' + (ranked ? 'r' : 'p');
      if (!queues.has(key)) queues.set(key, []);
      queues.get(key).push({ group: entries, since: Date.now(), leader: uid, ranked, mode });
      for (const e of entries) { userQueue.set(e.uid, key); notify(e.uid, { t: 'queued', mode, ranked, key }); }
      return;
    }
    case 'cancel': leaveQueue(uid); return sendWs(ws, { t: 'unqueued' });
    case 'leave_match': { const mid = userMatch.get(uid); const match = mid && matches.get(mid); if (match) match.leave(uid); return; }
    case 'room_create': {
      leaveRoom(uid); leaveQueue(uid);
      let code; do code = roomCode(); while (rooms.has(code));
      const room = { code, host: uid, mode: Sim.MODES[m.mode] ? m.mode : 'gemgrab', mapCode: '', map: null, members: new Map(), bots: [], inMatch: false, public: !!m.public, created: Date.now() };
      rooms.set(code, room); await roomJoin(room, uid, m.brawler); return;
    }
    case 'room_join': { const room = rooms.get(String(m.code || '').toUpperCase().trim()); if (!room) throw new Error('Room not found — check the code'); if (room.inMatch) throw new Error('That room is in a match, try again soon'); leaveRoom(uid); leaveQueue(uid); await roomJoin(room, uid, m.brawler); return; }
    case 'room_list': return sendWs(ws, { t: 'room_list', rooms: [...rooms.values()].filter((r) => r.public && !r.inMatch).slice(0, 30).map((r) => ({ code: r.code, mode: r.mode, players: r.members.size, host: (r.members.get(r.host) || {}).name })) });
    case 'room_leave': leaveRoom(uid); return sendWs(ws, { t: 'room', room: null });
    case 'room_set': {
      const room = rooms.get(userRoom.get(uid)); if (!room) throw new Error('Not in a room'); const me = room.members.get(uid);
      if (m.brawler) { const u = await DB.getUser(uid); ensureProfile(u.profile); me.b = await resolveBrawler(u, m.brawler, true); }
      if (m.team !== undefined) me.team = clampTeam(room, m.team);
      if (uid === room.host) {
        if (m.mode && Sim.MODES[m.mode]) { room.mode = m.mode; room.map = null; room.mapCode = ''; }
        if (m.mapCode !== undefined) { if (!m.mapCode) { room.map = null; room.mapCode = ''; } else { const mp = await DB.getMap(String(m.mapCode).toUpperCase()); if (!mp) throw new Error('Map code not found'); room.map = mp.data; room.mapCode = mp.code; room.mode = mp.data.mode; } }
        if (m.addBot) { const md = Sim.MODES[room.mode]; if (room.members.size + room.bots.length >= md.teams * md.size) throw new Error('Room is full'); const diff = Sim.BOT_DIFF[m.addBot.difficulty] ? m.addBot.difficulty : 'normal'; room.bots.push({ id: 'bot' + newId(6), team: clampTeam(room, m.addBot.team | 0), difficulty: diff, brawler: Sim.BUILTIN_BRAWLERS[crypto.randomInt(Sim.BUILTIN_BRAWLERS.length)].id }); }
        if (m.removeBot) room.bots = room.bots.filter((b) => b.id !== m.removeBot);
        if (m.public !== undefined) room.public = !!m.public;
      }
      return broadcastRoom(room);
    }
    case 'room_start': {
      const room = rooms.get(userRoom.get(uid)); if (!room) throw new Error('Not in a room'); if (room.host !== uid) throw new Error('Only the host can start');
      if (room.members.size + room.bots.length < 2 && room.mode !== 'training') throw new Error('Add another player or a bot first');
      startRoomMatch(room); return;
    }
    case 'invite': {
      const room = rooms.get(userRoom.get(uid)); const u = await DB.getUser(uid);
      const to = String(m.to || ''); if ((u.profile.friends || []).indexOf(to) < 0) throw new Error('You can only invite friends');
      if (m.kind === 'party') { notify(to, { t: 'invite', kind: 'party', from: uid, fromName: ws.username }); }
      else { if (!room) throw new Error('Create a room first'); notify(to, { t: 'invite', kind: 'room', from: uid, fromName: ws.username, code: room.code, mode: room.mode }); }
      return sendWs(ws, { t: 'toast', msg: 'Invite sent' });
    }
    case 'party_accept': {
      const leader = String(m.leader || ''); if (!online.has(leader)) throw new Error('Leader is offline');
      leaveParty(uid); let p = parties.get(userParty.get(leader) || leader);
      if (!p) { p = { leader, members: new Set([leader]), picks: {} }; parties.set(leader, p); userParty.set(leader, leader); }
      if (p.members.size >= 3) throw new Error('Team is full');
      p.members.add(uid); userParty.set(uid, p.leader); broadcastParty(p); return;
    }
    case 'party_pick': { const p = parties.get(userParty.get(uid)); if (p) { p.picks[uid] = String(m.brawler || 'volt'); broadcastParty(p); } return; }
    case 'party_leave': leaveParty(uid); return sendWs(ws, { t: 'party', party: null });
  }
}
function clampTeam(room, t) { const md = Sim.MODES[room.mode]; return Math.max(0, Math.min(md.teams > 2 ? md.teams - 1 : 1, t | 0)); }
async function roomJoin(room, uid, brawler) {
  const md = Sim.MODES[room.mode]; if (room.members.size + room.bots.length >= md.teams * md.size) throw new Error('Room is full');
  const u = await DB.getUser(uid); ensureProfile(u.profile);
  const b = await resolveBrawler(u, brawler || u.profile.favorite, true);
  const counts = [0, 0]; for (const mm of room.members.values()) counts[mm.team & 1]++;
  room.members.set(uid, { uid, name: u.username, team: counts[0] <= counts[1] ? 0 : 1, b });
  userRoom.set(uid, room.code); broadcastRoom(room);
}
function roomView(room) {
  return { code: room.code, host: room.host, mode: room.mode, modeName: Sim.MODES[room.mode].name, mapCode: room.mapCode, mapName: room.map ? room.map.name : Sim.MAPS[Sim.MODES[room.mode].map].name, public: room.public, inMatch: room.inMatch,
    max: Sim.MODES[room.mode].teams * Sim.MODES[room.mode].size, members: [...room.members.values()].map((m) => ({ uid: m.uid, name: m.name, team: m.team, brawler: m.b.def.id, brawlerName: m.b.def.name })), bots: room.bots };
}
function broadcastRoom(room) { const v = roomView(room); for (const id of room.members.keys()) notify(id, { t: 'room', room: v }); }
function leaveRoom(uid) {
  const code = userRoom.get(uid); if (!code) return; userRoom.delete(uid); const room = rooms.get(code); if (!room) return;
  room.members.delete(uid);
  if (!room.members.size) { rooms.delete(code); return; }
  if (room.host === uid) room.host = room.members.keys().next().value;
  broadcastRoom(room);
}
function broadcastParty(p) { const v = { leader: p.leader, members: [...p.members], picks: p.picks }; for (const id of p.members) notify(id, { t: 'party', party: v }); }
function leaveParty(uid) {
  const lid = userParty.get(uid); if (!lid) return; const p = parties.get(lid); userParty.delete(uid); if (!p) return;
  p.members.delete(uid); delete p.picks[uid];
  if (p.leader === uid || p.members.size < 2) { for (const id of p.members) { userParty.delete(id); notify(id, { t: 'party', party: null }); } parties.delete(lid); }
  else broadcastParty(p);
}
function leaveQueue(uid) {
  const key = userQueue.get(uid); if (!key) return; const q = queues.get(key);
  if (q) { const i = q.findIndex((e) => e.group.some((g) => g.uid === uid)); if (i >= 0) { const [e] = q.splice(i, 1); for (const g of e.group) { userQueue.delete(g.uid); if (g.uid !== uid) notify(g.uid, { t: 'unqueued' }); } } if (!q.length) queues.delete(key); }
  userQueue.delete(uid);
}
function onClose(ws) {
  const uid = ws.uid; if (!uid) return; const set = online.get(uid); if (set) { set.delete(ws); if (set.size) return; online.delete(uid); }
  leaveQueue(uid); leaveParty(uid);
  const mid = userMatch.get(uid); const match = mid && matches.get(mid); if (match) match.disconnect(uid);
  const code = userRoom.get(uid); const room = code && rooms.get(code); if (room && !room.inMatch) leaveRoom(uid);
}

/* ----------------------------- Matchmaking ----------------------------- */
const BOT_NAMES = ['Bot Alpha', 'Bot Bravo', 'Bot Cobalt', 'Bot Delta', 'Bot Echo', 'Bot Fern', 'Bot Gale', 'Bot Halo', 'Bot Iris', 'Bot Jinx'];
function botEntry(i, team, diff) { const b = Sim.BUILTIN_BRAWLERS[crypto.randomInt(Sim.BUILTIN_BRAWLERS.length)]; return { id: 'bot_' + newId(6), name: '🤖 ' + BOT_NAMES[i % BOT_NAMES.length] + ' (AI)', team, isBot: true, difficulty: diff, brawler: b, level: 1 + crypto.randomInt(5) }; }
setInterval(() => {
  const now = Date.now();
  for (const [key, q] of queues) {
    if (!q.length) { queues.delete(key); continue; }
    const mode = q[0].mode; const md = Sim.MODES[mode]; const ranked = q[0].ranked; const need = md.teams * md.size;
    const humans = q.reduce((s, e) => s + e.group.length, 0);
    const wait = (now - q[0].since) / 1000;
    const fill = ranked ? wait >= CFG.rankedBotFill && humans >= 2 : wait >= CFG.botFill;
    if (humans < need && !fill) { for (const e of q) for (const g of e.group) notify(g.uid, { t: 'queue_status', found: humans, need, wait: Math.round(wait), fillIn: Math.max(0, Math.round((ranked ? CFG.rankedBotFill : CFG.botFill) - wait)) }); continue; }
    // take groups until full
    const take = []; let n = 0;
    for (let i = 0; i < q.length && n < need;) { if (n + q[i].group.length <= need) { n += q[i].group.length; take.push(q.splice(i, 1)[0]); } else i++; }
    if (!q.length) queues.delete(key);
    // team assignment
    const teamSize = md.size; const teams = Array.from({ length: md.teams }, () => []);
    const groups = take.sort((a, b) => b.group.length - a.group.length || b.group[0].trophies - a.group[0].trophies);
    for (const g of groups) { let best = -1; for (let t = 0; t < teams.length; t++) if (teams[t].length + g.group.length <= teamSize && (best < 0 || teams[t].length < teams[best].length)) best = t; if (best < 0) best = 0; for (const e of g.group) teams[best].push(e); }
    const players = []; let bi = 0;
    const avgT = take.reduce((s, e) => s + e.group[0].trophies, 0) / take.length;
    const diff = avgT > 600 ? 'expert' : avgT > 250 ? 'hard' : avgT > 60 ? 'normal' : 'easy';
    teams.forEach((tm, t) => { for (const e of tm) players.push({ id: e.uid, name: e.name, team: t, brawler: e.b.def, level: e.b.level, skin: e.b.skin }); while (tm.length < teamSize) { tm.push({}); players.push(botEntry(bi++, t, diff)); } });
    for (const e of take) for (const g of e.group) userQueue.delete(g.uid);
    new Match({ mode, players, kind: ranked ? 'ranked' : 'public' });
  }
}, 1000).unref();

function startRoomMatch(room) {
  const md = Sim.MODES[room.mode]; const players = [];
  for (const m of room.members.values()) players.push({ id: m.uid, name: m.name, team: m.team, brawler: m.b.def, level: m.b.level, skin: m.b.skin });
  room.bots.forEach((b, i) => players.push(Object.assign(botEntry(i, b.team, b.difficulty), { brawler: Sim.BUILTIN_BRAWLERS.find((x) => x.id === b.brawler) || Sim.BUILTIN_BRAWLERS[0] })));
  if (room.mode === 'training' && players.length < 2) for (let i = 0; i < 3; i++) players.push(Object.assign(botEntry(i, 1, 'easy'), { dummy: true, name: '🎯 Target Dummy ' + (i + 1) }));
  if (md.teams === 2) for (const p of players) p.team = p.team & 1;
  room.inMatch = true; broadcastRoom(room);
  new Match({ mode: room.mode, players, kind: 'private', map: room.map, room });
}

/* -------------------------------- Match -------------------------------- */
class Match {
  constructor({ mode, players, kind, map, room }) {
    this.id = newId(10); this.kind = kind; this.room = room || null; this.mode = mode;
    this.st = Sim.createMatch({ mode, players, map, seed: crypto.randomInt(1e9) });
    this.humans = new Set(players.filter((p) => !p.isBot).map((p) => p.id)); this.left = new Set();
    this.lastInput = new Map(); this.ended = false;
    matches.set(this.id, this);
    for (const uid of this.humans) { userMatch.set(uid, this.id); leaveQueue(uid); this.sendInit(uid); }
    console.log(`[match ${this.id}] ${kind} ${mode} humans=${this.humans.size} bots=${players.length - this.humans.size}`);
  }
  sendInit(uid) { notify(uid, { t: 'start', matchId: this.id, kind: this.kind, init: Sim.initPayload(this.st, uid) }); }
  input(uid, m) {
    if (this.left.has(uid)) return;
    const p = this.st.players.find((q) => q.id === uid); if (!p) return;
    const now = Date.now(); const li = this.lastInput.get(uid) || { t: 0, n: 0 };
    if (now - li.t < 1000) { if (++li.n > 45) return; } else { li.t = now; li.n = 0; } this.lastInput.set(uid, li);
    if (p.disconnected) p.disconnected = false;
    Sim.setInput(this.st, uid, { mx: m.mx, my: m.my, seq: m.sq, act: m.act, ax: m.ax, ay: m.ay, auto: m.auto });
  }
  reconnect(uid, ws) { const p = this.st.players.find((q) => q.id === uid); if (p) p.disconnected = false; sendWs(ws, { t: 'start', matchId: this.id, kind: this.kind, reconnect: true, init: Sim.initPayload(this.st, uid) }); }
  disconnect(uid) { const p = this.st.players.find((q) => q.id === uid); if (p) { p.disconnected = true; p.input.mx = p.input.my = 0; } }
  leave(uid) { this.disconnect(uid); this.left.add(uid); userMatch.delete(uid); notify(uid, { t: 'left' }); if ([...this.humans].every((h) => this.left.has(h)) && this.kind !== 'ranked') this.st.over || (this.abandon = true); }
  tick() {
    Sim.step(this.st);
    for (const uid of this.humans) { if (this.left.has(uid)) continue; const s = online.get(uid); if (!s) continue; const msg = JSON.stringify({ t: 's', d: Sim.snapshot(this.st, uid) }); for (const ws of s) sendWs(ws, msg); }
    if ((this.st.over || this.abandon) && !this.ended) { this.ended = true; this.finish().catch((e) => console.error('finish error', e)); }
  }
  async finish() {
    const res = this.st.result || { mode: this.mode, winner: -1, reason: 'abandoned', players: [] };
    const rewards = {};
    if (this.kind !== 'private' && res.players.length) {
      for (const pr of res.players) {
        if (pr.isBot || !this.humans.has(pr.id)) continue;
        const u = await DB.getUser(pr.id); if (!u) continue; const p = ensureProfile(u.profile);
        const solo = res.mode === 'showdown' || res.mode === 'duoshowdown';
        let dT; if (solo) { const tbl = res.mode === 'showdown' ? [0, 10, 8, 6, 4, 2, 0, -1, -2, -3, -4] : [0, 9, 6, 2, -2, -4]; dT = tbl[pr.place] !== undefined ? tbl[pr.place] : -2; } else dT = pr.outcome === 'win' ? 8 : pr.outcome === 'loss' ? -4 : 0;
        if (this.left.has(pr.id) && dT > 0) dT = 0;
        const bp = p.brawlers[pr.brawler]; const before = p.trophies;
        p.trophies = Math.max(0, p.trophies + dT); if (bp) bp.trophies = Math.max(0, bp.trophies + dT);
        const won = pr.outcome === 'win';
        const coins = won ? 25 : 12, pp = won ? 15 : 8, xp = won ? 40 : 20, passXp = won ? 120 : 60;
        let dR = 0; if (this.kind === 'ranked') { dR = won ? 25 : pr.outcome === 'loss' ? -15 : 0; p.rankPoints = Math.max(0, p.rankPoints + dR); }
        p.coins += coins; p.powerPoints += pp; p.xp += xp; p.pass.xp += passXp; while (p.xp >= p.level * 150) { p.xp -= p.level * 150; p.level++; p.gems += 20; }
        p.stats.matches++; if (won) p.stats.wins++; p.stats.kills += pr.kills; p.stats.damage += pr.damage; p.stats.healed += pr.healed; p.stats.bestTrophies = Math.max(p.stats.bestTrophies, p.trophies);
        refreshQuests(p);
        for (const q of [...p.quests.daily, ...p.quests.weekly]) {
          if (q.done) continue;
          const inc = q.k === 'win' ? (won ? 1 : 0) : q.k === 'play' ? 1 : q.k === 'kills' ? pr.kills : q.k === 'damage' ? pr.damage : q.k === 'heal' ? pr.healed : q.k === 'mode_' + res.mode || (q.k === 'mode_showdown' && res.mode === 'duoshowdown') ? 1 : 0;
          q.p = Math.min(q.n, q.p + inc); if (q.p >= q.n) q.done = true;
        }
        p.history.unshift({ id: this.id, mode: res.mode, kind: this.kind, outcome: pr.outcome, place: pr.place, brawler: pr.brawler, kills: pr.kills, damage: pr.damage, trophies: dT, at: Date.now() }); p.history.length = Math.min(p.history.length, 30);
        await DB.saveProfile(u.id, p);
        rewards[pr.id] = { trophies: p.trophies - before, trophiesBefore: before, rankPoints: dR, coins, powerPoints: pp, passXp };
      }
    }
    for (const uid of this.humans) { if (!this.left.has(uid)) notify(uid, { t: 'end', matchId: this.id, result: res, rewards: rewards[uid] || null, kind: this.kind }); userMatch.delete(uid); }
    DB.addMatch({ id: this.id, mode: this.mode, kind: this.kind, region: CFG.region, result: res }).catch(() => {});
    if (this.room) { this.room.inMatch = false; for (const uid of [...this.room.members.keys()]) if (!online.has(uid)) leaveRoom(uid); if (rooms.has(this.room.code)) broadcastRoom(this.room); }
    setTimeout(() => matches.delete(this.id), 2000);
  }
}
let lastTick = Date.now(); let tickDebt = 0;
setInterval(() => { // fixed-step loop shared by all matches
  const now = Date.now(); tickDebt += now - lastTick; lastTick = now; let n = 0;
  while (tickDebt >= Sim.TICK * 1000 && n++ < 4) { tickDebt -= Sim.TICK * 1000; for (const m of matches.values()) { try { if (!m.ended) m.tick(); } catch (e) { console.error('[match tick]', e); m.abandon = true; m.ended = true; m.finish().catch(() => {}); } } }
  if (tickDebt > 1000) tickDebt = 0;
}, 10).unref();

/* -------------------------------- Boot --------------------------------- */
DB.init().then(() => {
  server.listen(CFG.port, () => console.log(`Gemfall Arena server "${CFG.serverName}" [${CFG.region}] on :${CFG.port} — db=${DB.kind}`));
}).catch((e) => { console.error('Database init failed:', e.message); process.exit(1); });
process.on('SIGTERM', () => { console.log('shutting down'); server.close(); setTimeout(() => process.exit(0), 500); });
module.exports = { server, CFG };
