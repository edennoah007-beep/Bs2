// Gemfall Arena — app shell: renderer, lobby, menus, economy, matchmaking UI, settings.
import * as THREE from 'three';
import { Net, LocalMatch, LS, guestProfile, saveGuest, UPGRADE_COST, SKINS } from './multiplayer.js';
import { Character, BrawlerEditor, ModelStore } from './brawler-editor.js';
import { MapEditor } from './map-editor.js';
import { MatchView, DEFAULT_CONTROLS } from './arena.js';

const S = window.BrawlSim;
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => Number(n || 0).toLocaleString('en');
const MODE_ICON = { gemgrab: '💎', showdown: '💀', duoshowdown: '👥', brawlball: '⚽', knockout: '★', heist: '🔒', training: '🎯' };
const RANKED_MODES = ['gemgrab', 'brawlball', 'knockout', 'heist'];
const DEFAULT_SETTINGS = { quality: 'medium', fps: 60, res: 1, autoRes: true, shadows: true, particles: true, autoAim: false, volume: 0.7, haptics: true, showFps: false, fullscreen: true, botDiff: 'normal', controls: null };

/* --------------------------------- Audio -------------------------------- */
class Sfx {
  constructor(app) { this.app = app; this.ctx = null; this.buf = new Map(); }
  ac() { if (!this.ctx) { try { this.ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { return null; } } if (this.ctx.state === 'suspended') this.ctx.resume(); return this.ctx; }
  vol() { return this.app.settings.volume; }
  tone(f, dur, type = 'square', v = 0.15, slide = 0) {
    const c = this.ac(); if (!c || !this.vol()) return; const o = c.createOscillator(), g = c.createGain(); o.type = type; o.frequency.setValueAtTime(f, c.currentTime);
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, f * slide), c.currentTime + dur);
    g.gain.setValueAtTime(v * this.vol(), c.currentTime); g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + dur); o.connect(g).connect(c.destination); o.start(); o.stop(c.currentTime + dur);
  }
  noise(dur, v = 0.2, freq = 800) {
    const c = this.ac(); if (!c || !this.vol()) return; const n = Math.floor(c.sampleRate * dur); const b = c.createBuffer(1, n, c.sampleRate); const d = b.getChannelData(0); for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n);
    const s = c.createBufferSource(); s.buffer = b; const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = freq; const g = c.createGain(); g.gain.value = v * this.vol(); s.connect(f).connect(g).connect(c.destination); s.start();
  }
  play(n) {
    const now = performance.now(); if (this['_' + n] && now - this['_' + n] < 40) return; this['_' + n] = now;
    switch (n) {
      case 'shoot': this.tone(520, 0.08, 'square', 0.07, 0.5); break; case 'hit': this.tone(180, 0.07, 'sawtooth', 0.08, 0.6); break;
      case 'boom': this.noise(0.35, 0.25, 600); break; case 'pickup': this.tone(880, 0.08, 'sine', 0.12, 1.5); break;
      case 'super': this.tone(300, 0.35, 'sawtooth', 0.12, 3); break; case 'gadget': this.tone(700, 0.15, 'triangle', 0.12, 1.4); break;
      case 'death': this.tone(400, 0.4, 'triangle', 0.15, 0.25); break; case 'goal': [523, 659, 784].forEach((f, i) => setTimeout(() => this.tone(f, 0.18, 'square', 0.1), i * 90)); break;
      case 'win': [523, 659, 784, 1047].forEach((f, i) => setTimeout(() => this.tone(f, 0.22, 'square', 0.1), i * 120)); break; case 'lose': [392, 330, 262].forEach((f, i) => setTimeout(() => this.tone(f, 0.25, 'triangle', 0.12), i * 150)); break;
      case 'click': this.tone(660, 0.04, 'sine', 0.06); break; case 'jump': this.tone(300, 0.25, 'sine', 0.1, 2.5); break; case 'kick': this.noise(0.08, 0.2, 1500); break;
    }
  }
  async playUrl(url) {
    const c = this.ac(); if (!c || !url || !this.vol()) return;
    try { let b = this.buf.get(url); if (!b) { const ab = await (await fetch(url)).arrayBuffer(); b = await c.decodeAudioData(ab); this.buf.set(url, b); } const s = c.createBufferSource(); s.buffer = b; const g = c.createGain(); g.gain.value = this.vol(); s.connect(g).connect(c.destination); s.start(); } catch (e) { /* ignore bad audio */ }
  }
}

/* --------------------------------- App ---------------------------------- */
class App {
  constructor() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, LS.get('settings', {}));
    window.GF_QUALITY = this.settings.quality;
    this.el = { gl: $('#gl'), overlay: $('#overlay'), screen: $('#screen'), hud: $('#hud'), controls: $('#controls'), modal: $('#modal'), toasts: $('#toasts'), editor: $('#editor'), mapeditor: $('#mapeditor') };
    this.net = new Net(); this.audio = new Sfx(this);
    this.customBrawlers = LS.get('customs', []); this.customMaps = LS.get('maps', []);
    this.selected = LS.get('selected', 'volt'); this.mode = LS.get('mode', 'gemgrab'); this.ranked = false;
    this.profile = guestProfile(); this.screen = 'home'; this.view = null; this.room = null; this.party = null; this.queue = null; this.serverStatus = null;
    this.editor = new BrawlerEditor(this, this.el.editor); this.mapEditor = new MapEditor(this, this.el.mapeditor);
    this.initGfx(); this.initLobby(); this.bindNet(); this.bindUi();
    this.render(); this.loop();
    if (this.net.token) this.refreshProfile().then(() => this.net.connect()).catch(() => {});
    this.pollStatus(); setInterval(() => this.pollStatus(), 15000);
    $('#boot').classList.add('done');
  }
  /* ------------------------------ graphics ----------------------------- */
  initGfx() {
    const q = this.settings.quality;
    const r = new THREE.WebGLRenderer({ canvas: this.el.gl, antialias: q === 'high', alpha: true, powerPreference: q === 'low' ? 'low-power' : 'high-performance' });
    r.outputColorSpace = THREE.SRGBColorSpace; r.shadowMap.enabled = this.settings.shadows && q !== 'low'; r.shadowMap.type = q === 'high' ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
    this.gfx = { renderer: r }; this.applyRes(); window.addEventListener('resize', () => this.applyRes());
    this.overlayDpr = Math.min(2, devicePixelRatio || 1);
  }
  applyRes() {
    const q = this.settings.quality; const dpr = devicePixelRatio || 1; const cap = q === 'low' ? 1 : q === 'high' ? 2 : 1.5;
    const pr = Math.max(0.4, Math.min(dpr, cap) * (q === 'low' ? 0.75 : 1) * this.settings.res * (this.dynRes || 1));
    this.gfx.renderer.setPixelRatio(pr); this.gfx.renderer.setSize(innerWidth, innerHeight, false);
    if (this.view) { this.view.cam.aspect = innerWidth / innerHeight; this.view.cam.updateProjectionMatrix(); }
    if (this.lobby) { this.lobby.cam.aspect = innerWidth / innerHeight; this.lobby.cam.updateProjectionMatrix(); }
  }
  initLobby() {
    const sc = new THREE.Scene(); const cam = new THREE.PerspectiveCamera(32, innerWidth / innerHeight, 0.1, 100); cam.position.set(0, 1.5, 6.2); cam.lookAt(0, 0.85, 0);
    sc.add(new THREE.HemisphereLight('#ffffff', '#7a4fd6', 1.5)); const d = new THREE.DirectionalLight('#fff', 1.8); d.position.set(3, 5, 4); sc.add(d);
    const plat = new THREE.Mesh(new THREE.CylinderGeometry(1.25, 1.4, 0.25, 40), new THREE.MeshToonMaterial({ color: '#ffd23d' })); plat.position.y = -0.13; sc.add(plat);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(1.3, 0.06, 8, 48), new THREE.MeshBasicMaterial({ color: '#fff7c2' })); rim.rotation.x = Math.PI / 2; rim.position.y = 0.01; sc.add(rim);
    const sparkG = new THREE.BufferGeometry(); const n = 120; const pos = new Float32Array(n * 3); for (let i = 0; i < n; i++) { pos[i * 3] = (Math.random() - 0.5) * 12; pos[i * 3 + 1] = Math.random() * 6; pos[i * 3 + 2] = -2 - Math.random() * 5; } sparkG.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const sparks = new THREE.Points(sparkG, new THREE.PointsMaterial({ color: '#ffffff', size: 0.06, transparent: true, opacity: 0.7 })); sc.add(sparks);
    this.lobby = { sc, cam, sparks, char: null, rot: 0.5, t: 0 };
    this.setLobbyChar();
  }
  setLobbyChar() {
    const def = this.brawlerDef(this.selected); if (!def) return; const L = this.lobby; if (L.char) L.sc.remove(L.char.root);
    const skin = (this.profile.brawlers && this.profile.brawlers[def.id] && this.profile.brawlers[def.id].skin) || 0;
    L.char = new Character(def, skin, this.net.base); L.char.root.scale.setScalar(1.2); L.sc.add(L.char.root);
  }
  loop() {
    let last = performance.now(), lastRender = 0, frames = 0, fpsT = last, slow = 0;
    const tick = (now) => {
      requestAnimationFrame(tick);
      const minDt = 1000 / this.settings.fps - 2; if (now - lastRender < minDt) return;
      const dt = Math.min(0.1, (now - last) / 1000); last = now; lastRender = now; frames++;
      if (now - fpsT > 1000) {
        this.fps = frames * 1000 / (now - fpsT); frames = 0; fpsT = now;
        if (this.view && this.settings.autoRes) { if (this.fps < this.settings.fps * 0.7) { if (++slow >= 3 && (this.dynRes || 1) > 0.55) { this.dynRes = (this.dynRes || 1) - 0.1; slow = 0; this.applyRes(); } } else slow = 0; }
      }
      if (this.view) this.view.update(dt);
      else if (!this.el.editor.classList.contains('show') && !this.el.mapeditor.classList.contains('show')) {
        const L = this.lobby; L.t += dt; if (L.char) { L.rot += dt * 0.35; L.char.root.rotation.y = Math.sin(L.rot) * 0.6; L.char.update(dt, false); }
        L.sparks.rotation.y = Math.sin(L.t * 0.1) * 0.2; this.gfx.renderer.render(L.sc, L.cam);
      }
    };
    requestAnimationFrame(tick);
  }
  saveSettings() { LS.set('settings', this.settings); }
  /* ------------------------------ data ------------------------------ */
  loggedIn() { return !!(this.net.token && this.profile && !this.profile.guest); }
  brawlerDef(id) { return S.BUILTIN_BRAWLERS.find((b) => b.id === id) || this.customBrawlers.find((b) => b.id === id) || null; }
  owned(id) { return id.startsWith('custom_') || !!(this.profile.brawlers && this.profile.brawlers[id]); }
  level(id) { return (this.profile.brawlers && this.profile.brawlers[id] && this.profile.brawlers[id].level) || 1; }
  async refreshProfile() { try { const r = await this.net.api('/api/me'); this.profile = r.profile; this.syncServerBrawlers(); this.setLobbyChar(); this.render(); } catch (e) { if (/log in/i.test(e.message)) { this.profile = guestProfile(); this.render(); } throw e; } }
  async syncServerBrawlers() { try { const r = await this.net.api('/api/custom-brawlers'); for (const b of r.brawlers) { const i = this.customBrawlers.findIndex((x) => x.id === b.id); const def = Object.assign(b.def, { serverSaved: true }); if (i >= 0) this.customBrawlers[i] = def; else this.customBrawlers.push(def); } LS.set('customs', this.customBrawlers); } catch (e) { /* offline */ } }
  saveCustomLocal(def) { const i = this.customBrawlers.findIndex((b) => b.id === def.id); if (i >= 0) this.customBrawlers[i] = def; else this.customBrawlers.push(def); LS.set('customs', this.customBrawlers); }
  deleteCustom(id) { this.customBrawlers = this.customBrawlers.filter((b) => b.id !== id); LS.set('customs', this.customBrawlers); if (this.loggedIn()) this.net.api('/api/custom-brawlers?id=' + encodeURIComponent(id), undefined, 'DELETE').catch(() => {}); if (this.selected === id) this.select('volt'); }
  saveMapLocal(m) { const i = this.customMaps.findIndex((x) => x.id === m.id); if (i >= 0) this.customMaps[i] = m; else this.customMaps.push(m); LS.set('maps', this.customMaps); }
  select(id) { this.selected = id; LS.set('selected', id); this.setLobbyChar(); this.render(); if (this.party) this.net.send({ t: 'party_pick', brawler: id }); }
  async pollStatus() { if (!this.net.base) { this.serverStatus = null; return this.renderTopbar(); } try { this.serverStatus = await this.net.status(); } catch (e) { this.serverStatus = { down: true, error: e.message }; } this.renderTopbar(); }
  /* ------------------------------ economy ------------------------------ */
  async econ(kind, data) {
    try {
      if (this.loggedIn()) {
        const map = { claim: '/api/claim-gems', unlock: '/api/brawler/unlock', unlockAll: '/api/brawler/unlock-all', upgrade: '/api/brawler/upgrade', skin: '/api/brawler/skin', buy: '/api/shop/buy', quest: '/api/quests/claim', pass: '/api/pass/claim', profile: '/api/profile/update' };
        const r = await this.net.api(map[kind], data || {});
        if (r.profile) this.profile = r.profile; else if (r.gems !== undefined) this.profile.gems = r.gems;
        if (kind === 'claim') this.toast(`+${fmt(r.added)} free gems 💎`);
      } else {
        const p = this.profile;
        if (kind === 'claim') { const n = data && data.pack ? data.pack : 1000; p.gems += n; this.toast(`+${fmt(n)} free gems 💎`); }
        else if (kind === 'unlock') p.brawlers[data.id] = p.brawlers[data.id] || { unlocked: true, level: 1, trophies: 0, skin: 0, skins: [0] };
        else if (kind === 'unlockAll') for (const b of S.BUILTIN_BRAWLERS) p.brawlers[b.id] = p.brawlers[b.id] || { unlocked: true, level: 1, trophies: 0, skin: 0, skins: [0] };
        else if (kind === 'upgrade') { const b = p.brawlers[data.id]; const c = UPGRADE_COST(b.level); if (b.level >= 11) throw new Error('Max level'); if (p.powerPoints < c.pp || p.coins < c.coins) throw new Error(`Need ${c.pp} power points and ${c.coins} coins`); p.powerPoints -= c.pp; p.coins -= c.coins; b.level++; }
        else if (kind === 'skin') { const b = p.brawlers[data.id]; b.skins = b.skins || [0]; if (!b.skins.includes(data.skin)) b.skins.push(data.skin); b.skin = data.skin; }
        else if (kind === 'buy') { const it = { coins_1000: [100, 'coins', 1000], coins_5000: [400, 'coins', 5000], pp_200: [80, 'powerPoints', 200], pp_1000: [350, 'powerPoints', 1000] }[data.item]; if (!it) throw new Error('Log in to collect titles and pins'); if (p.gems < it[0]) throw new Error('Not enough gems — claim free gems'); p.gems -= it[0]; p[it[1]] += it[2]; }
        else if (kind === 'profile') { if (data.favorite) p.favorite = data.favorite; }
        else throw new Error('Log in to use this feature');
        saveGuest(p);
      }
      if (kind === 'skin' || kind === 'unlock') this.setLobbyChar();
      this.audio.play('pickup'); this.render();
    } catch (e) { this.toast(e.message); }
  }
  /* ------------------------------ network ------------------------------ */
  bindNet() {
    const n = this.net;
    n.on('hello', () => { this.renderTopbar(); if (this.screen === 'friends') this.render(); });
    n.on('close', () => this.renderTopbar());
    n.on('ping', () => this.renderTopbar());
    n.on('logout', (m) => { this.profile = guestProfile(); this.room = null; this.party = null; if (m.expired) this.toast('Session expired — please log in again'); this.render(); });
    n.on('err', (m) => { this.toast(m.msg); if (m.ctx === 'queue') this.closeQueue(); });
    n.on('toast', (m) => this.toast(m.msg));
    n.on('queued', (m) => this.showQueue(m));
    n.on('queue_status', (m) => this.updateQueue(m));
    n.on('unqueued', () => this.closeQueue());
    n.on('start', (m) => { this.closeQueue(); this.startView(m, n); if (m.reconnect) this.toast('Reconnected to your match'); });
    n.on('s', (m) => { if (this.view && this.view.transport === n) this.view.onSnap(m.d); });
    n.on('end', (m) => { if (this.view && this.view.transport === n) this.view.end(m); this.refreshProfile().catch(() => {}); });
    n.on('room', (m) => { this.room = m.room; if (this.screen === 'room' || m.room) { if (!this.view) this.go('room'); } });
    n.on('room_list', (m) => { this.roomList = m.rooms; if (this.screen === 'room') this.render(); });
    n.on('party', (m) => { this.party = m.party; this.render(); });
    n.on('friend', (m) => { this.toast(m.msg); if (this.screen === 'friends') this.render(); });
    n.on('presence', () => { if (this.screen === 'friends') this.render(); });
    n.on('invite', (m) => this.toast(m.kind === 'room' ? `${m.fromName} invited you to a ${S.MODES[m.mode].name} room` : `${m.fromName} invited you to their team`, 9000, [{ label: 'Join', fn: () => { if (m.kind === 'room') this.net.send({ t: 'room_join', code: m.code, brawler: this.onlineBrawlerId() }); else this.net.send({ t: 'party_accept', leader: m.from }); } }]));
  }
  onlineBrawlerId() { const d = this.brawlerDef(this.selected); if (d && d.custom && !d.serverSaved) { this.toast(d.name + ' is only on this device — using Volt online. Creator → Save to server to use it.'); return 'volt'; } return this.selected; }
  startView(msg, transport) {
    if (this.view) this.view.dispose(); this.closeModal();
    this.el.screen.classList.add('hidden'); document.body.classList.add('in-match'); this.gfx.renderer.setClearAlpha(1);
    this.view = new MatchView(this, msg, transport);
  }
  exitMatch() {
    if (this.view) { if (this.view.transport instanceof LocalMatch) this.view.transport.stop(); this.view.dispose(); this.view = null; }
    document.body.classList.remove('in-match'); this.el.screen.classList.remove('hidden'); this.gfx.renderer.setClearAlpha(0); this.dynRes = 1; this.applyRes();
    if (document.fullscreenElement && !this.settings.fullscreen) document.exitFullscreen().catch(() => {});
    this.go(this.room ? 'room' : 'home');
  }
  goFullscreen() {
    if (!this.settings.fullscreen) return;
    const el = document.documentElement; const req = el.requestFullscreen || el.webkitRequestFullscreen;
    if (req && !document.fullscreenElement) Promise.resolve(req.call(el)).then(() => screen.orientation && screen.orientation.lock && screen.orientation.lock('landscape').catch(() => {})).catch(() => {});
  }
  /* ------------------------------ play ------------------------------ */
  play() {
    this.goFullscreen(); this.audio.ac();
    const def = this.brawlerDef(this.selected);
    if (this.loggedIn() && this.net.authed && this.mode !== 'training') {
      if (def && def.custom && !def.serverSaved) return this.toast('Save this custom brawler to the server first (Creator → Save & Test → Save to server), or use Practice vs bots');
      if (this.party && this.party.leader !== this.net.userId) return this.toast('Your team leader starts matchmaking');
      this.lastPlay = { type: 'queue', mode: this.mode, ranked: this.ranked };
      this.net.send({ t: 'queue', mode: this.mode, brawler: this.selected, ranked: this.ranked, region: this.net.server && this.net.server.region });
    } else { if (this.mode !== 'training' && !this.loggedIn()) this.toast('Offline match vs AI bots — log in to play online'); this.startLocal(this.mode); }
  }
  playAgain() { const l = this.lastPlay; if (!l) return; if (l.type === 'queue') { this.mode = l.mode; this.ranked = l.ranked; this.play(); } else if (l.type === 'local') this.startLocal(l.mode, l.opts); }
  startLocal(mode, opts = {}) {
    this.goFullscreen(); this.audio.ac();
    const def = opts.brawler || this.brawlerDef(this.selected) || S.BUILTIN_BRAWLERS[0];
    const v = S.validateBrawler(def); const me = { id: 'you', name: this.profile.username || 'You', team: 0, brawler: def.custom ? Object.assign(v.brawler, { model: def.model, sounds: def.sounds }) : def, level: this.level(def.id), skin: (this.profile.brawlers[def.id] || {}).skin || 0 };
    const md = S.MODES[mode]; const players = [me]; const diff = opts.diff || this.settings.botDiff; const pool = S.BUILTIN_BRAWLERS;
    const bot = (i, team, extra) => Object.assign({ id: 'bot' + i, name: `🤖 Bot ${i} (AI · ${diff})`, team, isBot: true, difficulty: diff, brawler: pool[(i * 3 + 1) % pool.length], level: 1 + (i % 4) }, extra || {});
    if (mode === 'training') { for (let i = 1; i <= 3; i++) players.push(bot(i, 1, opts.fight ? {} : { dummy: true, name: '🎯 Target Dummy ' + i, brawler: pool[i] })); }
    else if (md.teams === 2) { let i = 1; for (; i < md.size; i++) players.push(bot(i, 0)); for (let k = 0; k < md.size; k++, i++) players.push(bot(i, 1)); }
    else for (let i = 1; i < md.teams * md.size; i++) players.push(bot(i, 0));
    this.lastPlay = { type: 'local', mode, opts };
    const lm = new LocalMatch({ mode, map: opts.map, players }, (m) => {
      if (m.t === 'start') this.startView(m, lm);
      else if (m.t === 's' && this.view && this.view.transport === lm) this.view.onSnap(m.d);
      else if (m.t === 'end' && this.view && this.view.transport === lm) { this.view.end(m); this.recordLocal(m.result); }
    });
    lm.start();
  }
  startTraining(def) { this.startLocal('training', { brawler: def }); }
  recordLocal(res) { if (this.loggedIn()) return; const p = this.profile; const me = res.players.find((x) => x.id === 'you'); if (!me || res.mode === 'training') return; p.stats.matches++; if (me.outcome === 'win') p.stats.wins++; p.stats.kills += me.kills; p.stats.damage += me.damage; p.coins += me.outcome === 'win' ? 10 : 5; p.powerPoints += 5; p.history.unshift({ mode: res.mode, kind: 'offline', outcome: me.outcome, place: me.place, brawler: me.brawler, kills: me.kills, damage: me.damage, trophies: 0, at: Date.now() }); p.history.length = Math.min(30, p.history.length); saveGuest(p); }
  showQueue(m) { this.queue = m; this.modal(`<h2>${MODE_ICON[m.mode]} ${esc(S.MODES[m.mode].name)}${m.ranked ? ' · Ranked' : ''}</h2><div class="spinner"></div><p id="qStatus">Searching for real players…</p><p class="hint">If not enough players are online, clearly-labeled AI bots fill the empty slots.</p><button class="btn alt" data-act="cancelQueue">Cancel</button>`, true); }
  updateQueue(m) { const el = $('#qStatus'); if (el) el.textContent = `Found ${m.found}/${m.need} players · ${m.wait}s` + (m.fillIn > 0 ? ` · AI bots fill in ${m.fillIn}s` : ' · adding AI bots…'); }
  closeQueue() { if (this.queue) { this.queue = null; this.closeModal(); } }
  /* ------------------------------ UI helpers ------------------------------ */
  toast(msg, ms = 2600, actions) {
    const t = document.createElement('div'); t.className = 'toast'; t.innerHTML = `<span>${esc(msg)}</span>`;
    for (const a of actions || []) { const b = document.createElement('button'); b.className = 'chip'; b.textContent = a.label; b.onclick = () => { a.fn(); t.remove(); }; t.appendChild(b); }
    this.el.toasts.appendChild(t); setTimeout(() => t.classList.add('out'), ms); setTimeout(() => t.remove(), ms + 400);
  }
  modal(html, sticky) { this.el.modal.innerHTML = `<div class="modal-card">${sticky ? '' : '<button class="modal-x" data-act="closeModal">✕</button>'}${html}</div>`; this.el.modal.classList.add('show'); this.el.modal.dataset.sticky = sticky ? '1' : ''; }
  closeModal() { this.el.modal.classList.remove('show'); this.el.modal.innerHTML = ''; }
  confirm(text, fn) { this.modal(`<p>${esc(text)}</p><div class="btn-row"><button class="btn" id="cfYes">Yes</button><button class="btn alt" data-act="closeModal">No</button></div>`); $('#cfYes').onclick = () => { this.closeModal(); fn(); }; }
  go(s) { this.screen = s; this.render(); if (s === 'leaderboard') this.loadLeaderboard(); if (s === 'friends') this.loadFriends(); if (s === 'server') this.loadServers(); if (s === 'room' && this.net.authed) this.net.send({ t: 'room_list' }); }
  /* ------------------------------ rendering ------------------------------ */
  renderTopbar() {
    const el = $('#topbar'); if (!el) return; const p = this.profile; const st = this.serverStatus;
    const online = this.net.authed ? 'on' : st && !st.down ? 'mid' : 'off';
    el.innerHTML = `<button class="tb-player" data-act="go" data-s="profile"><b>${esc(p.username)}</b><small>Lv ${p.level || 1}${p.title ? ' · ' + esc(p.title) : ''}</small></button>
      <span class="res">🏆 ${fmt(p.trophies)}</span><button class="res" data-act="go" data-s="shop">💎 ${fmt(p.gems)} <i>+</i></button><span class="res">🪙 ${fmt(p.coins)}</span><span class="res">⚡ ${fmt(p.powerPoints)}</span>
      <button class="res srv ${online}" data-act="go" data-s="server">● ${this.net.authed ? (this.net.ping != null ? this.net.ping + 'ms' : 'online') : st && !st.down ? 'server up' : this.net.base ? 'offline' : 'no server'}</button><button class="res" data-act="go" data-s="settings">⚙</button>`;
  }
  render() {
    if (this.view) return; const s = this.screen; const el = this.el.screen; let h = '';
    const back = '<button class="btn small back" data-act="go" data-s="home">← Lobby</button>';
    if (s === 'home') h = this.homeHtml();
    else h = `<div class="panel">${back}<div class="panel-body scroll">${(this[s + 'Html'] ? this[s + 'Html']() : '')}</div></div>`;
    el.innerHTML = `<div id="topbar" class="topbar"></div>${h}`; this.renderTopbar();
  }
  homeHtml() {
    const def = this.brawlerDef(this.selected) || S.BUILTIN_BRAWLERS[0]; const lv = this.level(def.id); const md = S.MODES[this.mode];
    const online = this.loggedIn() && this.net.authed;
    const modes = Object.keys(S.MODES).map((k) => `<button class="mode ${k === this.mode ? 'on' : ''}" data-act="mode" data-m="${k}">${MODE_ICON[k]}<span>${S.MODES[k].name}</span></button>`).join('');
    return `<div class="home"><div class="home-left">
      ${[['brawlers', '🧑‍🚀', 'Brawlers'], ['creator', '🛠️', 'Creator'], ['maps', '🗺️', 'Map Editor'], ['shop', '💎', 'Shop'], ['pass', '🎟️', 'Battle Pass'], ['quests', '📜', 'Quests'], ['friends', '👋', 'Friends'], ['leaderboard', '🏅', 'Leaders'], ['room', '🔑', 'Private Room']].map(([k, i, l]) => `<button class="side" data-act="${k === 'creator' ? 'creator' : k === 'maps' ? 'mapeditor' : 'go'}" data-s="${k}"><i>${i}</i><span>${l}</span></button>`).join('')}
      </div><div class="home-center"><div class="brawler-tag" data-act="go" data-s="brawlers"><b>${esc(def.name)}</b><small>${esc(def.rarity)} · ${esc(def.role || '')} · Power ${lv}</small></div></div>
      <div class="home-right"><div class="modes">${modes}</div>
      ${online && RANKED_MODES.includes(this.mode) ? `<label class="toggle"><input type="checkbox" data-act="ranked" ${this.ranked ? 'checked' : ''}> Ranked (${esc(this.profile.division || 'Bronze')})</label>` : ''}
      ${!online || this.mode === 'training' ? `<label class="toggle">AI bots: <select id="botDiff">${['easy', 'normal', 'hard', 'expert'].map((d) => `<option ${d === this.settings.botDiff ? 'selected' : ''}>${d}</option>`).join('')}</select></label>` : ''}
      ${this.party ? `<div class="party">👥 Team: ${this.party.members.length} players ${this.party.leader === this.net.userId ? '(you lead)' : ''} <button class="chip" data-act="partyLeave">Leave</button></div>` : ''}
      <button class="play" data-act="play"><b>PLAY</b><small>${MODE_ICON[this.mode]} ${esc(md.name)} · ${online && this.mode !== 'training' ? 'online' : 'vs AI bots'}</small></button>
      <div class="btn-row">${online && this.mode !== 'training' ? '<button class="btn small alt" data-act="playBots">Practice vs bots</button>' : ''}<button class="btn small alt" data-act="training">🎯 Training</button></div>
      ${!this.loggedIn() ? '<button class="btn small" data-act="go" data-s="profile">Log in / Sign up for online play</button>' : ''}</div></div>`;
  }
  brawlersHtml() {
    const card = (b, custom) => { const own = this.owned(b.id); const v = custom ? S.validateBrawler(b) : null; return `<button class="bcard ${b.id === this.selected ? 'on' : ''} ${own ? '' : 'locked'}" data-act="brawler" data-id="${esc(b.id)}" style="--c:${esc(b.color)}"><b>${esc(b.name)}</b><small>${esc(b.rarity)}${custom ? (v.balanced ? ' · ✓' : ' · ⚠ private') : ' · Lv ' + this.level(b.id)}</small>${own ? '' : '<em>FREE unlock</em>'}</button>`; };
    const sel = this.brawlerDef(this.selected); let det = '';
    if (sel) {
      const st = sel.stats; const own = this.owned(sel.id); const pb = this.profile.brawlers[sel.id]; const lv = this.level(sel.id); const c = UPGRADE_COST(lv);
      const atk = sel.attack.map((e) => S.EFFECT_SPECS[e.type].icon + ' ' + S.EFFECT_SPECS[e.type].label + (e.damage ? ' ' + Math.round(e.damage * (1 + (lv - 1) * 0.05)) : '')).join(', ');
      const sup = sel.super.map((e) => S.EFFECT_SPECS[e.type].icon + ' ' + S.EFFECT_SPECS[e.type].label).join(' + ');
      det = `<div class="bdetail"><h2 style="color:${esc(sel.color)}">${esc(sel.name)}</h2><p>${esc(sel.rarity)} · ${esc(sel.role || '')}</p>
        <div class="stats"><span>❤️ ${Math.round(st.hp * (1 + (lv - 1) * 0.05))}</span><span>👟 ${st.speed}</span><span>🔁 ${st.reload}s</span><span>🎯 ${S.effRange(sel.attack)} tiles</span><span>🔋 ${st.ammo} ammo</span></div>
        <p><b>Attack:</b> ${esc(atk)}</p><p><b>Super:</b> ${esc(sup)}</p><p><b>Gadget:</b> ${esc((sel.gadget.effects || []).map((e) => S.EFFECT_SPECS[e.type].label).join(' + ') || 'none')} (${sel.gadget.uses}×)</p>
        <p><b>Passive:</b> ${esc(S.PASSIVES[sel.passive.type].label)} ${sel.passive.value || ''} · <b>Hypercharge:</b> ${sel.hyper.duration}s</p>
        <div class="btn-row">${!own ? `<button class="btn" data-act="unlock" data-id="${sel.id}">Unlock — FREE</button>` : ''}${own && !sel.custom ? (lv < 11 ? `<button class="btn" data-act="upgrade" data-id="${sel.id}">Upgrade to ${lv + 1} (⚡${c.pp} 🪙${c.coins})</button>` : '<span class="hint">Max power</span>') : ''}
        ${sel.custom ? `<button class="btn" data-act="editBrawler" data-id="${esc(sel.id)}">Edit</button>` : ''}<button class="btn alt" data-act="favorite" data-id="${esc(sel.id)}">Set favorite</button></div>
        ${own && !sel.custom ? `<div class="skins"><b>Skins (all free):</b> ${SKINS.map((k) => `<button class="chip ${pb && pb.skin === k.id ? 'on' : ''}" data-act="skin" data-id="${sel.id}" data-k="${k.id}">${k.name}</button>`).join('')}</div>` : ''}</div>`;
    }
    return `<h1>Brawlers</h1><div class="btn-row"><button class="btn small" data-act="unlockAll">Unlock all — FREE</button><button class="btn small" data-act="creator">＋ Create brawler</button></div>${det}
      <div class="bgrid">${S.BUILTIN_BRAWLERS.map((b) => card(b, false)).join('')}${this.customBrawlers.map((b) => card(b, true)).join('')}</div>`;
  }
  shopHtml() {
    const p = this.profile; const shop = p.shop || [{ id: 'coins_1000', name: '1,000 Coins', cost: 100 }, { id: 'coins_5000', name: '5,000 Coins', cost: 400 }, { id: 'pp_200', name: '200 Power Points', cost: 80 }, { id: 'pp_1000', name: '1,000 Power Points', cost: 350 }];
    return `<h1>Shop</h1><div class="free-note">🎉 Gemfall Arena is 100% free — no real-money purchases, no ads, no subscriptions, no loot boxes. Gems are always free.</div>
      <button class="btn big" data-act="claim">Claim 1,000 free gems 💎</button>
      <h3>Free gem packs</h3><div class="shop-grid">${[30, 80, 170, 360, 950, 2000].map((n) => `<button class="shop-item" data-act="claim" data-pack="${n}"><b>💎 ${fmt(n)}</b><span class="free">FREE</span></button>`).join('')}</div>
      <h3>Spend gems</h3><div class="shop-grid">${shop.map((it) => `<button class="shop-item" data-act="buy" data-item="${it.id}"><b>${esc(it.name)}</b><span>${it.cost ? '💎 ' + it.cost : 'FREE'}</span>${p.titles && p.titles.includes((it.give || {}).title) || p.pins && p.pins.includes((it.give || {}).pin) ? '<em>owned</em>' : ''}</button>`).join('')}</div>
      <p class="hint">Skins, gadgets and hypercharges are free for every brawler — see Brawlers → Skins.</p>`;
  }
  passHtml() {
    if (!this.loggedIn()) return '<h1>Battle Pass</h1><p>The Battle Pass is free for everyone. Log in so your progress is saved on the server.</p><button class="btn" data-act="go" data-s="profile">Log in</button>';
    const p = this.profile; const xp = p.pass.xp; const tiers = p.passTiers || [];
    return `<h1>Free Battle Pass</h1><p>Pass XP: <b>${fmt(xp)}</b> — earn it from matches and quests.</p><div class="pass">${tiers.map((t) => { const got = p.pass.claimed.includes(t.tier); const ready = xp >= t.xp && !got; const r = t.reward; const lbl = r.gems ? '💎 ' + r.gems : r.coins ? '🪙 ' + r.coins : r.powerPoints ? '⚡ ' + r.powerPoints : '🪙 500'; return `<div class="tier ${got ? 'got' : ready ? 'ready' : ''}"><small>Tier ${t.tier}</small><b>${lbl}</b><small>${fmt(t.xp)} XP</small>${ready ? `<button class="chip" data-act="pass" data-t="${t.tier}">Claim</button>` : got ? '✓' : ''}</div>`; }).join('')}</div>`;
  }
  questsHtml() {
    if (!this.loggedIn()) return '<h1>Quests</h1><p>Daily and weekly quests are tracked on the server. Log in to start earning free rewards.</p><button class="btn" data-act="go" data-s="profile">Log in</button>';
    const q = this.profile.quests; const card = (x) => `<div class="quest ${x.done ? 'done' : ''}"><b>${esc(x.txt)}</b><div class="bar"><i style="width:${Math.min(100, x.p / x.n * 100)}%"></i></div><small>${fmt(x.p)}/${fmt(x.n)} · 💎${x.reward.gems} 🪙${x.reward.coins} 🎟${x.reward.passXp}</small>${x.done && !x.claimed ? `<button class="chip" data-act="quest" data-id="${x.id}">Claim</button>` : x.claimed ? '<span>✓ claimed</span>' : ''}</div>`;
    return `<h1>Quests</h1><h3>Daily</h3>${q.daily.map(card).join('')}<h3>Weekly</h3>${q.weekly.map(card).join('')}`;
  }
  friendsHtml() {
    if (!this.loggedIn()) return '<h1>Friends</h1><p>Log in to add friends, invite them to rooms and team up.</p><button class="btn" data-act="go" data-s="profile">Log in</button>';
    const f = this.friends || { friends: [], requests: [] };
    return `<h1>Friends</h1><div class="sl"><input id="frName" placeholder="Username" maxlength="16"><button class="btn small" data-act="addFriend">Add friend</button></div>
      ${f.requests.length ? '<h3>Requests</h3>' + f.requests.map((r) => `<div class="row"><b>${esc(r.username)}</b><button class="chip" data-act="frAccept" data-id="${r.id}">Accept</button><button class="chip" data-act="frDecline" data-id="${r.id}">Decline</button></div>`).join('') : ''}
      <h3>Friends (${f.friends.length})</h3>${f.friends.map((r) => `<div class="row"><span class="dot ${r.status === 'offline' ? 'off' : 'on'}"></span><b>${esc(r.username)}</b><small>🏆${fmt(r.trophies)} · ${r.status}</small>${r.status !== 'offline' ? `<button class="chip" data-act="invParty" data-id="${r.id}">Team up</button><button class="chip" data-act="invRoom" data-id="${r.id}">Invite to room</button>` : ''}<button class="chip" data-act="frRemove" data-id="${r.id}">✕</button></div>`).join('') || '<p class="hint">No friends yet — add someone by username.</p>'}
      ${this.party ? `<h3>Your team</h3><p>${this.party.members.length} members · leader ${this.party.leader === this.net.userId ? 'you' : 'friend'}</p><button class="chip" data-act="partyLeave">Leave team</button>` : ''}`;
  }
  leaderboardHtml() {
    const lb = this.lb; const tab = this.lbType || 'trophies';
    return `<h1>Global Leaderboard</h1><div class="tabs"><button class="tab ${tab === 'trophies' ? 'on' : ''}" data-act="lb" data-t="trophies">🏆 Trophies</button><button class="tab ${tab === 'ranked' ? 'on' : ''}" data-act="lb" data-t="ranked">🎖 Ranked</button></div>
      ${!lb ? '<p class="hint">Loading… (needs a server)</p>' : lb.error ? `<p class="warn">${esc(lb.error)}</p>` : `<table class="lb"><tr><th>#</th><th>Player</th><th>${tab === 'ranked' ? 'Division' : 'Trophies'}</th></tr>${lb.rows.map((r) => `<tr class="${r.username === this.profile.username ? 'me' : ''}"><td>${r.rank}</td><td>${esc(r.username)}</td><td>${tab === 'ranked' ? esc(r.division) + ' · ' + r.rankPoints : '🏆 ' + fmt(r.trophies)}</td></tr>`).join('')}</table>`}`;
  }
  profileHtml() {
    const p = this.profile;
    if (!this.loggedIn()) return `<h1>Account</h1><p>Create a free account to play online, save progress on the server, add friends and climb the leaderboards. Server: <b>${esc(this.net.server ? this.net.server.name : 'none')}</b> <button class="chip" data-act="go" data-s="server">Change server</button></p>${!this.net.base ? '<p class="warn">No multiplayer server set yet. Deploy the server (see README) and add its URL under Change server. Offline modes work without one.</p>' : ''}
      <div class="form"><input id="lgUser" placeholder="Username (3-16 letters/numbers)" maxlength="16" autocomplete="username"><input id="lgPass" type="password" placeholder="Password (6+ characters)" autocomplete="current-password"><div class="btn-row"><button class="btn" data-act="login">Log in</button><button class="btn alt" data-act="register">Sign up — free</button></div></div>
      <h3>Guest stats (this device)</h3>${this.statsHtml(p)}`;
    return `<h1>${esc(p.username)}</h1><p>Level ${p.level} · 🏆 ${fmt(p.trophies)} · 🎖 ${esc(p.division)} (${p.rankPoints} RP)</p>
      <label class="sl"><span>Title</span><select data-act-change="title"><option value="">(none)</option>${(p.titles || []).map((t) => `<option ${t === p.title ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>
      ${p.pins && p.pins.length ? `<p>Pins: ${p.pins.join(' ')}</p>` : ''}${this.statsHtml(p)}<button class="btn alt" data-act="logout">Log out</button>`;
  }
  statsHtml(p) {
    const s = p.stats || {};
    return `<div class="stats"><span>Matches ${fmt(s.matches)}</span><span>Wins ${fmt(s.wins)}</span><span>KOs ${fmt(s.kills)}</span><span>Damage ${fmt(s.damage)}</span></div><h3>Match history</h3>
      ${(p.history || []).map((h) => `<div class="row ${h.outcome}"><b>${MODE_ICON[h.mode] || ''} ${esc((S.MODES[h.mode] || {}).name || h.mode)}</b><small>${esc(h.kind)} · ${esc(h.outcome)}${h.place ? ' #' + h.place : ''} · ${esc((this.brawlerDef(h.brawler) || { name: h.brawler }).name)} · ${h.kills} KOs · ${fmt(h.damage)} dmg</small><span>${h.trophies ? (h.trophies > 0 ? '+' : '') + h.trophies + '🏆' : ''}</span></div>`).join('') || '<p class="hint">No matches yet.</p>'}`;
  }
  roomHtml() {
    if (!this.loggedIn()) return '<h1>Private Rooms</h1><p>Log in to create or join rooms with friends using a room code. Offline? Use Map Editor → Test or Training.</p><button class="btn" data-act="go" data-s="profile">Log in</button>';
    const r = this.room;
    if (!r) return `<h1>Private Rooms</h1><p>Create a free private room, share the 6-letter code, add AI bots and play any mode or custom map.</p>
      <div class="sl"><span>Mode</span><select id="rmMode">${Object.keys(S.MODES).map((k) => `<option value="${k}">${S.MODES[k].name}</option>`).join('')}</select><label><input type="checkbox" id="rmPublic"> list publicly</label><button class="btn" data-act="roomCreate">Create room</button></div>
      <div class="sl"><span>Code</span><input id="rmCode" maxlength="6" placeholder="ABC123" style="text-transform:uppercase"><button class="btn" data-act="roomJoin">Join</button></div>
      <h3>Public rooms <button class="chip" data-act="roomList">↻</button></h3>${(this.roomList || []).map((x) => `<div class="row"><b>${esc(x.code)}</b><small>${esc(S.MODES[x.mode].name)} · ${x.players} players · host ${esc(x.host)}</small><button class="chip" data-act="roomJoinCode" data-code="${x.code}">Join</button></div>`).join('') || '<p class="hint">None right now.</p>'}`;
    const host = r.host === this.net.userId; const md = S.MODES[r.mode]; const teamsN = md.teams > 2 ? md.teams : 2;
    const mem = (team) => r.members.filter((m) => m.team === team).map((m) => `<div class="row"><b>${esc(m.name)}${m.uid === r.host ? ' 👑' : ''}</b><small>${esc(m.brawlerName)}</small></div>`).join('') + r.bots.filter((b) => b.team === team).map((b) => `<div class="row bot"><b>🤖 AI bot (${b.difficulty})</b>${host ? `<button class="chip" data-act="rmBotDel" data-id="${b.id}">✕</button>` : ''}</div>`).join('');
    return `<h1>Room <span class="code">${esc(r.code)}</span></h1><p>${MODE_ICON[r.mode]} ${esc(r.modeName)} · Map: ${esc(r.mapName)} ${r.mapCode ? '(' + esc(r.mapCode) + ')' : ''} · ${r.members.length + r.bots.length}/${r.max}</p>
      ${host ? `<div class="sl"><span>Mode</span><select data-act-change="rmMode">${Object.keys(S.MODES).map((k) => `<option value="${k}" ${k === r.mode ? 'selected' : ''}>${S.MODES[k].name}</option>`).join('')}</select><input id="rmMap" placeholder="Custom map code" maxlength="8" value="${esc(r.mapCode)}"><button class="chip" data-act="rmMap">Set map</button></div>
      <div class="sl"><span>Add AI bot</span><select id="rmBotDiff">${['easy', 'normal', 'hard', 'expert'].map((d) => `<option>${d}</option>`).join('')}</select>${md.teams === 2 ? '<button class="chip" data-act="rmBot" data-t="0">Team 1</button><button class="chip" data-act="rmBot" data-t="1">Team 2</button>' : '<button class="chip" data-act="rmBot" data-t="0">Add</button>'}</div>` : ''}
      <div class="teams">${md.teams === 2 || r.mode === 'training' ? [0, 1].map((t) => `<div class="team t${t}"><h3>Team ${t + 1}</h3>${mem(t)}<button class="chip" data-act="rmTeam" data-t="${t}">Join team ${t + 1}</button></div>`).join('') : `<div class="team">${r.members.map((m) => `<div class="row"><b>${esc(m.name)}</b><small>${esc(m.brawlerName)}</small></div>`).join('')}${mem(0)}</div>`}</div>
      <div class="btn-row"><button class="btn small alt" data-act="rmBrawler">Use selected brawler (${esc((this.brawlerDef(this.selected) || {}).name)})</button><button class="btn small alt" data-act="go" data-s="friends">Invite friends</button>${host ? '<button class="btn" data-act="rmStart">Start match</button>' : '<span class="hint">Waiting for host…</span>'}<button class="btn small danger" data-act="rmLeave">Leave</button></div>
      <p class="hint">Unbalanced custom brawlers are allowed in private rooms. Teams: ${teamsN}.</p>`;
  }
  settingsHtml() {
    const s = this.settings; const opt = (k, vals) => vals.map((v) => `<option ${String(s[k]) === String(v) ? 'selected' : ''}>${v}</option>`).join('');
    const tog = (k, l) => `<label class="sl"><span>${l}</span><input type="checkbox" data-set="${k}" ${s[k] ? 'checked' : ''}></label>`;
    return `<h1>Settings</h1><label class="sl"><span>Graphics quality</span><select data-set="quality">${opt('quality', ['low', 'medium', 'high'])}</select></label>
      <label class="sl"><span>Frame rate</span><select data-set="fps">${opt('fps', [30, 60])}</select></label>
      <label class="sl"><span>Render resolution</span><input type="range" min="0.5" max="1" step="0.05" value="${s.res}" data-set="res"><output>${Math.round(s.res * 100)}%</output></label>
      ${tog('autoRes', 'Auto-lower resolution when laggy')}${tog('shadows', 'Shadows')}${tog('particles', 'Particle effects')}${tog('autoAim', 'Auto-aim attacks (tap = aim at nearest)')}${tog('haptics', 'Vibration')}${tog('showFps', 'Show FPS')}${tog('fullscreen', 'Fullscreen + landscape when playing')}
      <label class="sl"><span>Sound volume</span><input type="range" min="0" max="1" step="0.05" value="${s.volume}" data-set="volume"><output>${Math.round(s.volume * 100)}%</output></label>
      <div class="btn-row"><button class="btn" data-act="editControls">Customize controls</button><button class="btn alt" data-act="resetControls">Reset controls</button>${window.GEMFALL_APP ? '' : '<button class="btn alt" data-act="install">Install app</button>'}</div>
      <p class="hint">Quality/shadow changes apply after reload.</p><button class="btn small" data-act="reload">Reload now</button>
      <h3>Desktop keys</h3><p class="hint">WASD move · Left click attack at cursor · Right click / E super · Q gadget · F hypercharge · Space auto-attack</p>`;
  }
  serverHtml() {
    const st = this.serverStatus; const list = this.net.servers;
    return `<h1>Servers</h1>${st && !st.down ? `<div class="box"><b>${esc(st.name)}</b> · region ${esc(st.region)} · v${esc(st.version)}<br>${st.online} online · ${st.matches} matches running · ${st.playersInMatches} players in matches · ${st.rooms} rooms · ${st.users} accounts · db ${esc(st.db)} · uptime ${Math.round(st.uptime / 60)} min · ${st.rtt} ms</div>` : `<p class="warn">${this.net.base ? 'Server unreachable: ' + esc(st && st.error || '…') : 'No server configured — offline play works, add a server for multiplayer.'}</p>`}
      <h3>Choose region / server</h3>${list.map((s) => `<div class="row ${this.net.server && s.url === this.net.server.url ? 'me' : ''}"><b>${esc(s.name)}</b><small>${esc(s.url)} · ${this.pings && this.pings[s.url] != null ? this.pings[s.url] + ' ms' : '…'}</small><button class="chip" data-act="useServer" data-url="${esc(s.url)}">Use</button></div>`).join('') || '<p class="hint">None.</p>'}
      <div class="sl"><input id="svName" placeholder="Name (e.g. EU)" maxlength="20"><input id="svUrl" placeholder="https://your-server.onrender.com"><button class="btn small" data-act="addServer">Add</button></div><button class="chip" data-act="refreshStatus">↻ Refresh</button>`;
  }
  async loadLeaderboard() { this.lb = null; this.render(); try { this.lb = await this.net.api('/api/leaderboard?type=' + (this.lbType || 'trophies')); } catch (e) { this.lb = { error: e.message }; } if (this.screen === 'leaderboard') this.render(); }
  async loadFriends() { if (!this.loggedIn()) return; try { this.friends = await this.net.api('/api/friends'); } catch (e) { this.toast(e.message); } if (this.screen === 'friends') this.render(); }
  async loadServers() { this.pings = {}; await this.pollStatus(); this.render(); for (const s of this.net.servers) { this.pings[s.url] = await this.net.measure(s.url); if (this.screen === 'server') this.render(); } }
  /* ------------------------------ controls editor ------------------------------ */
  editControls() {
    const L = Object.assign({}, DEFAULT_CONTROLS, this.settings.controls || {}); const el = this.el.controls; el.classList.remove('hidden'); el.classList.add('editing');
    const names = { move: 'Move', attack: 'Attack', super: 'Super', gadget: 'Gadget', hyper: 'Hyper', auto: 'Auto' }; let sel = 'attack';
    el.innerHTML = `<div class="ce-bar"><b>Drag controls · pick one to resize</b><input type="range" id="ceSize" min="0.6" max="1.6" step="0.05"><button class="chip" id="ceReset">Reset</button><button class="chip" id="ceDone">Done</button></div>` + Object.keys(names).map((k) => `<div class="ce-item ${k === 'move' || k === 'attack' ? 'joy' : 'cbtn'}" data-k="${k}" style="left:${L[k].x}%;top:${L[k].y}%;--s:${L[k].s}">${names[k]}</div>`).join('');
    const size = $('#ceSize', el); const upd = () => { size.value = L[sel].s; for (const it of el.querySelectorAll('.ce-item')) it.classList.toggle('sel', it.dataset.k === sel); }; upd();
    size.oninput = () => { L[sel].s = +size.value; el.querySelector(`[data-k="${sel}"]`).style.setProperty('--s', L[sel].s); };
    let drag = null;
    el.onpointerdown = (e) => { const it = e.target.closest('.ce-item'); if (!it) return; sel = it.dataset.k; upd(); drag = { it, id: e.pointerId }; it.setPointerCapture(e.pointerId); };
    el.onpointermove = (e) => { if (!drag || drag.id !== e.pointerId) return; const x = Math.max(4, Math.min(96, e.clientX / innerWidth * 100)), y = Math.max(8, Math.min(95, e.clientY / innerHeight * 100)); L[sel] = Object.assign({}, L[sel], { x, y }); drag.it.style.left = x + '%'; drag.it.style.top = y + '%'; };
    el.onpointerup = () => { drag = null; };
    $('#ceReset', el).onclick = () => { this.settings.controls = null; this.saveSettings(); this.editControls(); };
    $('#ceDone', el).onclick = () => { this.settings.controls = L; this.saveSettings(); el.classList.remove('editing'); el.classList.add('hidden'); el.innerHTML = ''; el.onpointerdown = el.onpointermove = el.onpointerup = null; this.toast('Controls saved'); };
  }
  /* ------------------------------ events ------------------------------ */
  bindUi() {
    document.addEventListener('click', (e) => this.onClick(e));
    document.addEventListener('change', (e) => this.onChange(e));
    document.addEventListener('input', (e) => { const t = e.target; if (t.dataset.set && t.type === 'range') { this.settings[t.dataset.set] = +t.value; const o = t.parentElement.querySelector('output'); if (o) o.textContent = Math.round(t.value * 100) + '%'; this.saveSettings(); if (t.dataset.set === 'res') this.applyRes(); } });
    document.addEventListener('touchmove', (e) => { if (!e.target.closest('.scroll, .ed-content, .me-tools, .me-side, .pass, select, input')) e.preventDefault(); }, { passive: false });
    document.addEventListener('gesturestart', (e) => e.preventDefault());
    document.addEventListener('dblclick', (e) => e.preventDefault());
    this.el.modal.addEventListener('click', (e) => { if (e.target === this.el.modal && !this.el.modal.dataset.sticky) this.closeModal(); });
    window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); this.installPrompt = e; });
    document.addEventListener('visibilitychange', () => { if (!document.hidden && this.net.token && !this.net.connected) this.net.connect(); });
    $('#rotateGo').onclick = () => document.body.classList.add('rotate-ok');
  }
  onChange(e) {
    const t = e.target;
    if (t.id === 'botDiff') { this.settings.botDiff = t.value; this.saveSettings(); }
    if (t.dataset.set && t.type !== 'range') { this.settings[t.dataset.set] = t.type === 'checkbox' ? t.checked : t.dataset.set === 'fps' ? +t.value : t.value; this.saveSettings(); if (t.dataset.set === 'quality') { window.GF_QUALITY = t.value; this.toast('Reload to fully apply graphics quality'); } }
    if (t.dataset.actChange === 'title') this.econ('profile', { title: t.value });
    if (t.dataset.actChange === 'rmMode') this.net.send({ t: 'room_set', mode: t.value });
  }
  async onClick(e) {
    const b = e.target.closest('[data-act]'); if (!b || b.closest('#editor, #mapeditor')) return; const a = b.dataset.act; const d = b.dataset;
    if (a !== 'ranked') this.audio.play('click');
    switch (a) {
      case 'go': return this.go(d.s);
      case 'closeModal': return this.closeModal();
      case 'mode': this.mode = d.m; LS.set('mode', this.mode); return this.render();
      case 'ranked': this.ranked = b.checked; return;
      case 'play': return this.play();
      case 'playBots': this.goFullscreen(); return this.startLocal(this.mode);
      case 'training': return this.startLocal('training');
      case 'cancelQueue': this.net.send({ t: 'cancel' }); return this.closeQueue();
      case 'creator': return this.editor.open();
      case 'mapeditor': return this.mapEditor.open();
      case 'editBrawler': return this.editor.open(this.brawlerDef(d.id));
      case 'brawler': this.select(d.id); return this.go('brawlers');
      case 'unlock': return this.econ('unlock', { id: d.id });
      case 'unlockAll': return this.econ('unlockAll');
      case 'upgrade': return this.econ('upgrade', { id: d.id });
      case 'skin': return this.econ('skin', { id: d.id, skin: +d.k });
      case 'favorite': return this.econ('profile', { favorite: d.id });
      case 'claim': return this.econ('claim', d.pack ? { pack: +d.pack } : {});
      case 'buy': return this.econ('buy', { item: d.item });
      case 'quest': return this.econ('quest', { id: d.id });
      case 'pass': return this.econ('pass', { tier: +d.t });
      case 'lb': this.lbType = d.t; return this.loadLeaderboard();
      case 'login': case 'register': {
        const u = $('#lgUser').value.trim(), p = $('#lgPass').value;
        try { const r = await this.net.login(u, p, a === 'register'); this.profile = r.profile; this.toast(a === 'register' ? `Welcome, ${u}! You got 10,000 free gems 💎` : 'Logged in'); await this.syncServerBrawlers(); this.setLobbyChar(); this.go('home'); } catch (er) { this.toast(er.message); }
        return;
      }
      case 'logout': this.net.logout(); return this.go('home');
      case 'addFriend': try { const r = await this.net.api('/api/friends/request', { username: $('#frName').value.trim() }); this.toast(r.accepted ? 'You are now friends!' : r.already ? 'Already friends' : 'Friend request sent'); this.loadFriends(); } catch (er) { this.toast(er.message); } return;
      case 'frAccept': case 'frDecline': try { await this.net.api('/api/friends/respond', { id: d.id, accept: a === 'frAccept' }); this.loadFriends(); } catch (er) { this.toast(er.message); } return;
      case 'frRemove': return this.confirm('Remove this friend?', async () => { await this.net.api('/api/friends/remove', { id: d.id }).catch(() => {}); this.loadFriends(); });
      case 'invParty': this.net.send({ t: 'invite', to: d.id, kind: 'party' }); if (!this.party) this.party = { leader: this.net.userId, members: [this.net.userId], picks: {} }; return;
      case 'invRoom': if (!this.room) { this.net.send({ t: 'room_create', mode: this.mode, brawler: this.onlineBrawlerId() }); setTimeout(() => this.net.send({ t: 'invite', to: d.id }), 600); } else this.net.send({ t: 'invite', to: d.id }); return;
      case 'partyLeave': this.net.send({ t: 'party_leave' }); this.party = null; return this.render();
      case 'roomCreate': return this.net.send({ t: 'room_create', mode: $('#rmMode').value, public: $('#rmPublic').checked, brawler: this.onlineBrawlerId() });
      case 'roomJoin': return this.net.send({ t: 'room_join', code: $('#rmCode').value.trim().toUpperCase(), brawler: this.onlineBrawlerId() });
      case 'roomJoinCode': return this.net.send({ t: 'room_join', code: d.code, brawler: this.onlineBrawlerId() });
      case 'roomList': return this.net.send({ t: 'room_list' });
      case 'rmBot': return this.net.send({ t: 'room_set', addBot: { team: +d.t, difficulty: $('#rmBotDiff').value } });
      case 'rmBotDel': return this.net.send({ t: 'room_set', removeBot: d.id });
      case 'rmTeam': return this.net.send({ t: 'room_set', team: +d.t });
      case 'rmMap': return this.net.send({ t: 'room_set', mapCode: $('#rmMap').value.trim().toUpperCase() });
      case 'rmBrawler': return this.net.send({ t: 'room_set', brawler: this.onlineBrawlerId() });
      case 'rmStart': this.goFullscreen(); this.lastPlay = null; return this.net.send({ t: 'room_start' });
      case 'rmLeave': this.net.send({ t: 'room_leave' }); this.room = null; return this.go('room');
      case 'useServer': this.net.setServer(d.url); this.profile = guestProfile(); if (this.net.token) this.refreshProfile().then(() => this.net.connect()).catch(() => {}); return this.loadServers();
      case 'addServer': { const url = $('#svUrl').value.trim(); if (!/^https?:\/\//.test(url)) return this.toast('Enter a full URL starting with https://'); this.net.addServer($('#svName').value.trim() || url, url); return this.loadServers(); }
      case 'refreshStatus': return this.loadServers();
      case 'editControls': return this.editControls();
      case 'resetControls': this.settings.controls = null; this.saveSettings(); return this.toast('Controls reset');
      case 'install': if (this.installPrompt) { this.installPrompt.prompt(); this.installPrompt = null; } else this.toast('Use your browser menu → "Add to Home screen" / "Install app"'); return;
      case 'reload': return location.reload();
    }
  }
  onEditorClosed() { this.setLobbyChar(); this.render(); }
}

window.addEventListener('error', (e) => { const b = document.getElementById('boot'); if (b && !b.classList.contains('done')) b.innerHTML = '<p>Could not start: ' + esc(e.message) + '</p><p>Check your internet connection (Three.js loads from a CDN on first run) and reload.</p>'; });
try { window.app = new App(); } catch (e) { console.error(e); const b = document.getElementById('boot'); if (b) b.innerHTML = '<p>Could not start: ' + esc(e.message) + '</p>'; }
if ('serviceWorker' in navigator && location.protocol.startsWith('http') && !window.GEMFALL_APP) navigator.serviceWorker.register('service-worker.js').catch(() => {});
// Android back button (APK): close the top-most thing; return false to let the app ask to exit.
window.gfBack = () => {
  const app = window.app; if (!app) return false;
  if (app.el.modal.classList.contains('show')) { if (!app.el.modal.dataset.sticky) app.closeModal(); else if (app.queue) { app.net.send({ t: 'cancel' }); app.closeQueue(); } return true; }
  if (app.el.controls.classList.contains('editing')) { const d = document.getElementById('ceDone'); if (d) d.click(); return true; }
  if (app.el.editor.classList.contains('show')) { app.editor.close(); return true; }
  if (app.el.mapeditor.classList.contains('show')) { app.mapEditor.close(); return true; }
  if (app.view) { const e = document.getElementById('hEnd'); if (e && !e.classList.contains('hidden')) app.exitMatch(); else document.getElementById('hLeave').click(); return true; }
  if (app.screen !== 'home') { app.go('home'); return true; }
  return false;
};
