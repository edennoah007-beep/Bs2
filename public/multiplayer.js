// Gemfall Arena — networking client (REST + WebSocket) and offline local-match transport.
const S = window.BrawlSim;

const LS = {
  get(k, d) { try { const v = localStorage.getItem('gf_' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('gf_' + k, JSON.stringify(v)); } catch (e) { console.warn('storage full', e); } }
};
export { LS };

/** Default server = the origin that served the page (works for Render/Docker/self-host).
 *  When the frontend is on Vercel, set window.GEMFALL_SERVER in config.js or pick a server in Settings. */
export function defaultServers() {
  const list = [];
  const cfg = window.GEMFALL_SERVERS || [];
  for (const s of cfg) list.push(s);
  if (!list.length && location.protocol.startsWith('http') && !window.GEMFALL_APP) list.push({ id: 'this', name: 'This server', url: location.origin });
  for (const s of LS.get('servers', [])) if (!list.find((x) => x.url === s.url)) list.push(s);
  return list;
}

export class Net {
  constructor() {
    this.servers = defaultServers();
    const saved = LS.get('server', null);
    this.server = this.servers.find((s) => s.url === saved) || this.servers[0] || null;
    this.token = LS.get('token_' + (this.server ? this.server.url : ''), null);
    this.ws = null; this.handlers = {}; this.ping = null; this.connected = false; this.authed = false; this.userId = null; this.retry = 0; this.wantOpen = false;
  }
  get base() { return this.server ? this.server.url.replace(/\/$/, '') : ''; }
  on(t, fn) { (this.handlers[t] = this.handlers[t] || []).push(fn); }
  emit(t, m) { for (const fn of this.handlers[t] || []) try { fn(m); } catch (e) { console.error(e); } for (const fn of this.handlers['*'] || []) fn(m); }
  setServer(url) { this.close(); this.server = this.servers.find((s) => s.url === url) || { id: 'custom', name: url, url }; LS.set('server', this.server.url); this.token = LS.get('token_' + this.server.url, null); this.emit('server', this.server); }
  addServer(name, url) { url = url.replace(/\/$/, ''); const list = LS.get('servers', []); if (!list.find((s) => s.url === url)) list.push({ id: 'c' + Date.now(), name, url }); LS.set('servers', list); this.servers = defaultServers(); }
  async api(p, body, method) {
    if (!this.base) throw new Error('No server configured — add one in Settings');
    const r = await fetch(this.base + p, { method: method || (body !== undefined ? 'POST' : 'GET'), headers: Object.assign({ 'Content-Type': 'application/json' }, this.token ? { Authorization: 'Bearer ' + this.token } : {}), body: body !== undefined ? JSON.stringify(body) : undefined });
    let j = {}; try { j = await r.json(); } catch (e) { /* not json */ }
    if (!r.ok) { if (r.status === 401 && this.token && !/login|register/.test(p)) this.logout(true); throw new Error(j.error || 'Request failed (' + r.status + ')'); }
    return j;
  }
  async upload(blob, filename) {
    const r = await fetch(this.base + '/api/models', { method: 'POST', headers: { Authorization: 'Bearer ' + this.token, 'X-Filename': filename }, body: blob });
    const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'Upload failed'); return j;
  }
  async status() { const t0 = performance.now(); const s = await this.api('/api/status'); s.rtt = Math.round(performance.now() - t0); return s; }
  async measure(url) { const t0 = performance.now(); try { await fetch(url.replace(/\/$/, '') + '/api/ping', { cache: 'no-store' }); return Math.round(performance.now() - t0); } catch (e) { return null; } }
  async login(username, password, register) {
    const j = await this.api(register ? '/api/register' : '/api/login', { username, password });
    this.token = j.token; this.userId = j.userId; LS.set('token_' + this.server.url, j.token); this.connect(); return j;
  }
  logout(expired) { this.token = null; LS.set('token_' + (this.server ? this.server.url : ''), null); this.close(); this.emit('logout', { expired }); }
  connect() {
    if (!this.base || !this.token) return; this.wantOpen = true;
    if (this.ws && (this.ws.readyState === 0 || this.ws.readyState === 1)) return;
    const ws = new WebSocket(this.base.replace(/^http/, 'ws') + '/ws'); this.ws = ws;
    ws.onopen = () => { this.connected = true; this.retry = 0; ws.send(JSON.stringify({ t: 'auth', token: this.token })); this.emit('open', {}); };
    ws.onmessage = (e) => {
      let m; try { m = JSON.parse(e.data); } catch (er) { return; }
      if (m.t === 'pong') { this.ping = Date.now() - m.c; this.emit('ping', this.ping); return; }
      if (m.t === 'hello') { this.authed = true; this.userId = m.userId; }
      this.emit(m.t, m);
    };
    ws.onclose = () => {
      this.connected = false; this.authed = false; this.emit('close', {});
      if (this.wantOpen && this.token) { const d = Math.min(10000, 500 * Math.pow(2, this.retry++)); setTimeout(() => this.connect(), d); }
    };
    ws.onerror = () => {};
    if (!this.pingTimer) this.pingTimer = setInterval(() => { if (this.connected) this.send({ t: 'ping', c: Date.now() }); }, 2000);
  }
  close() { this.wantOpen = false; if (this.ws) try { this.ws.close(); } catch (e) { /* */ } this.ws = null; this.connected = false; this.authed = false; }
  send(m) { if (this.ws && this.ws.readyState === 1) { this.ws.send(JSON.stringify(m)); return true; } return false; }
}

/** Offline match: runs the same simulation in the browser (training + bot matches). */
export class LocalMatch {
  constructor(opts, onMsg) {
    this.onMsg = onMsg; this.youId = 'you';
    this.st = S.createMatch({ mode: opts.mode, map: opts.map, players: opts.players, seed: (Math.random() * 1e9) | 0 });
    this.timer = null; this.ended = false;
  }
  start() {
    this.onMsg({ t: 'start', matchId: 'local', kind: 'offline', init: S.initPayload(this.st, this.youId) });
    let last = performance.now(), acc = 0;
    this.timer = setInterval(() => {
      const now = performance.now(); acc += (now - last) / 1000; last = now; let n = 0;
      while (acc >= S.TICK && n++ < 5) {
        acc -= S.TICK; S.step(this.st);
        this.onMsg({ t: 's', d: S.snapshot(this.st, this.youId) });
        if (this.st.over && !this.ended) { this.ended = true; setTimeout(() => this.onMsg({ t: 'end', matchId: 'local', result: this.st.result, rewards: null, kind: 'offline' }), 400); }
      }
      if (acc > 1) acc = 0;
    }, 1000 / 40);
  }
  send(m) {
    if (m.t === 'in') S.setInput(this.st, this.youId, { mx: m.mx, my: m.my, seq: m.sq, act: m.act, ax: m.ax, ay: m.ay, auto: m.auto });
    if (m.t === 'leave_match') this.stop();
  }
  stop() { clearInterval(this.timer); this.timer = null; }
}

/** Guest (offline) economy — mirrors the server rules so the game is playable without an account. */
export function guestProfile() {
  let p = LS.get('guest', null);
  if (!p) { p = { username: 'Guest', guest: true, gems: 10000, coins: 2000, powerPoints: 500, trophies: 0, rankPoints: 0, xp: 0, level: 1, favorite: 'volt', brawlers: { volt: { unlocked: true, level: 1, trophies: 0, skin: 0, skins: [0] } }, titles: [], pins: [], stats: { matches: 0, wins: 0, kills: 0, damage: 0, healed: 0 }, history: [] }; LS.set('guest', p); }
  return p;
}
export function saveGuest(p) { LS.set('guest', p); }
export const UPGRADE_COST = (lvl) => ({ pp: Math.round(20 * Math.pow(lvl, 1.6)), coins: Math.round(25 * lvl * lvl) });
export const SKINS = [{ id: 0, name: 'Classic' }, { id: 1, name: 'Neon' }, { id: 2, name: 'Golden' }, { id: 3, name: 'Shadow' }, { id: 4, name: 'Candy' }, { id: 5, name: 'Frostbite' }];

/** Save a file: Android app → Downloads folder via the native bridge; browser → normal download. */
export async function saveDownload(name, blob) {
  if (window.AndroidBridge && window.AndroidBridge.saveFile) {
    const buf = new Uint8Array(await blob.arrayBuffer()); let bin = '';
    for (let i = 0; i < buf.length; i += 32768) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 32768));
    window.AndroidBridge.saveFile(name, btoa(bin), blob.type || 'application/octet-stream'); return;
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
