// Gemfall Arena — in-match 3D view: arena rendering, interpolation, client prediction, touch controls, HUD, effects.
import * as THREE from 'three';
import { Character, loadGLTF, resolveUrl } from './brawler-editor.js';
const S = window.BrawlSim;
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const lerp = (a, b, k) => a + (b - a) * k;
const lerpAng = (a, b, k) => { let d = b - a; while (d > Math.PI) d -= Math.PI * 2; while (d < -Math.PI) d += Math.PI * 2; return a + d * k; };
const TEAM_COL = ['#3fa9ff', '#ff4d6d', '#ffd23d', '#7dff9b', '#c77dff', '#ff9f43', '#48dbfb', '#ff6b81', '#1dd1a1', '#feca57'];

/* ------------------------------- Particles ------------------------------ */
class Particles {
  constructor(scene, max) {
    this.max = max; this.n = 0;
    this.pos = new Float32Array(max * 3); this.col = new Float32Array(max * 3); this.vel = new Float32Array(max * 3); this.life = new Float32Array(max); this.maxLife = new Float32Array(max);
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3)); g.setAttribute('color', new THREE.BufferAttribute(this.col, 3));
    this.pts = new THREE.Points(g, new THREE.PointsMaterial({ size: 0.22, vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true }));
    this.pts.frustumCulled = false; scene.add(this.pts); this.c = new THREE.Color();
    for (let i = 0; i < max; i++) this.pos[i * 3 + 1] = -100;
  }
  burst(x, y, z, color, count, speed = 3, life = 0.6, up = 2) {
    this.c.set(color);
    for (let k = 0; k < count; k++) {
      const i = this.n = (this.n + 1) % this.max; const a = Math.random() * Math.PI * 2, s = speed * (0.3 + Math.random() * 0.7);
      this.pos[i * 3] = x; this.pos[i * 3 + 1] = z; this.pos[i * 3 + 2] = y;
      this.vel[i * 3] = Math.cos(a) * s; this.vel[i * 3 + 1] = up * (0.5 + Math.random()); this.vel[i * 3 + 2] = Math.sin(a) * s;
      this.col[i * 3] = this.c.r; this.col[i * 3 + 1] = this.c.g; this.col[i * 3 + 2] = this.c.b; this.life[i] = this.maxLife[i] = life * (0.6 + Math.random() * 0.6);
    }
  }
  update(dt) {
    for (let i = 0; i < this.max; i++) {
      if (this.life[i] <= 0) continue; this.life[i] -= dt;
      if (this.life[i] <= 0) { this.pos[i * 3 + 1] = -100; continue; }
      this.vel[i * 3 + 1] -= 6 * dt; this.pos[i * 3] += this.vel[i * 3] * dt; this.pos[i * 3 + 1] = Math.max(0.02, this.pos[i * 3 + 1] + this.vel[i * 3 + 1] * dt); this.pos[i * 3 + 2] += this.vel[i * 3 + 2] * dt;
      const f = this.life[i] / this.maxLife[i]; this.col[i * 3] *= 0.98 + f * 0.02; this.col[i * 3 + 1] *= 0.98 + f * 0.02; this.col[i * 3 + 2] *= 0.98 + f * 0.02;
    }
    this.pts.geometry.attributes.position.needsUpdate = true; this.pts.geometry.attributes.color.needsUpdate = true;
  }
}

/* -------------------------------- Controls ------------------------------ */
export const DEFAULT_CONTROLS = { move: { x: 15, y: 72, s: 1 }, attack: { x: 85, y: 70, s: 1 }, super: { x: 72, y: 82, s: 1 }, gadget: { x: 72, y: 56, s: 1 }, hyper: { x: 92, y: 40, s: 1 }, auto: { x: 60, y: 90, s: 1 } };
export class Controls {
  constructor(el, settings, handlers) {
    this.el = el; this.settings = settings; this.h = handlers; this.ptrs = new Map(); this.move = { x: 0, y: 0 }; this.aim = null; this.keys = {};
    const L = Object.assign({}, DEFAULT_CONTROLS, settings.controls || {});
    el.innerHTML = `<div class="joy" id="cMove"><div class="knob"></div></div><div class="joy atk" id="cAttack"><div class="knob"></div></div>
      <button class="cbtn super" id="cSuper"><svg viewBox="0 0 36 36"><circle cx="18" cy="18" r="16" class="ring-bg"/><circle cx="18" cy="18" r="16" class="ring" id="cSuperRing"/></svg><span>★</span></button>
      <button class="cbtn gadget" id="cGadget"><span>⚙</span><em id="cGadgetN">3</em></button>
      <button class="cbtn hyper" id="cHyper"><svg viewBox="0 0 36 36"><circle cx="18" cy="18" r="16" class="ring-bg"/><circle cx="18" cy="18" r="16" class="ring" id="cHyperRing"/></svg><span>⚡</span></button>
      <button class="cbtn auto ${settings.autoAim ? 'on' : ''}" id="cAuto">AUTO<br>AIM</button>`;
    this.els = { move: el.querySelector('#cMove'), attack: el.querySelector('#cAttack'), super: el.querySelector('#cSuper'), gadget: el.querySelector('#cGadget'), hyper: el.querySelector('#cHyper'), auto: el.querySelector('#cAuto') };
    this.layout(L);
    this.onDown = (e) => this.down(e); this.onMoveE = (e) => this.pmove(e); this.onUp = (e) => this.up(e);
    el.addEventListener('pointerdown', this.onDown); window.addEventListener('pointermove', this.onMoveE); window.addEventListener('pointerup', this.onUp); window.addEventListener('pointercancel', this.onUp);
    this.kd = (e) => { if (e.repeat) return; this.keys[e.code] = true; if (e.code === 'KeyE') this.h.action('super', null); if (e.code === 'KeyQ') this.h.action('gadget', null); if (e.code === 'KeyF') this.h.action('hyper', null); if (e.code === 'Space') this.h.action('attack', null); };
    this.ku = (e) => { this.keys[e.code] = false; };
    window.addEventListener('keydown', this.kd); window.addEventListener('keyup', this.ku);
    this.mouse = (e) => { if (e.pointerType !== 'mouse' || e.target.closest('.cbtn,.joy,.hud-btn')) return; this.h.mouseAction(e.button === 2 ? 'super' : 'attack', e.clientX, e.clientY); };
    this.ctx = (e) => e.preventDefault();
    el.addEventListener('pointerdown', this.mouse); el.addEventListener('contextmenu', this.ctx);
  }
  layout(L) {
    this.L = L;
    for (const k in this.els) { const c = L[k] || DEFAULT_CONTROLS[k]; const e = this.els[k]; e.style.left = c.x + '%'; e.style.top = c.y + '%'; e.style.setProperty('--s', c.s); }
  }
  radius() { return 60 * (this.L.move.s || 1); }
  down(e) {
    if (e.pointerType === 'mouse' && !e.target.closest('.cbtn,.joy')) return;
    e.preventDefault();
    const btn = e.target.closest('.cbtn');
    let kind;
    if (btn) kind = btn.id === 'cSuper' ? 'super' : btn.id === 'cGadget' ? 'gadget' : btn.id === 'cHyper' ? 'hyper' : 'auto';
    else kind = e.clientX < innerWidth * 0.45 ? 'move' : 'attack';
    for (const p of this.ptrs.values()) if (p.kind === kind) return;
    let cx = e.clientX, cy = e.clientY;
    if (kind === 'attack') { const r = this.els.attack.getBoundingClientRect(); const bx = r.left + r.width / 2, by = r.top + r.height / 2; if (Math.hypot(cx - bx, cy - by) < r.width) { cx = bx; cy = by; } }
    if (kind === 'super') { const r = btn.getBoundingClientRect(); cx = r.left + r.width / 2; cy = r.top + r.height / 2; }
    const p = { kind, cx, cy, x: e.clientX, y: e.clientY, t0: performance.now(), max: 0 };
    this.ptrs.set(e.pointerId, p);
    if (kind === 'move') { this.els.move.classList.add('active'); this.els.move.style.left = cx + 'px'; this.els.move.style.top = cy + 'px'; }
    if (kind === 'attack') { this.els.attack.classList.add('active'); this.els.attack.style.left = cx + 'px'; this.els.attack.style.top = cy + 'px'; }
    if (kind === 'gadget' || kind === 'hyper') { this.h.action(kind, null); this.ptrs.delete(e.pointerId); }
    if (kind === 'auto') { this.settings.autoAim = !this.settings.autoAim; this.els.auto.classList.toggle('on', this.settings.autoAim); this.h.saveSettings(); this.ptrs.delete(e.pointerId); }
    if (navigator.vibrate && this.settings.haptics && kind !== 'move') navigator.vibrate(8);
  }
  pmove(e) {
    const p = this.ptrs.get(e.pointerId); if (!p) return; e.preventDefault(); p.x = e.clientX; p.y = e.clientY;
    const R = this.radius(); let dx = (p.x - p.cx) / R, dy = (p.y - p.cy) / R; const m = Math.hypot(dx, dy); if (m > 1) { dx /= m; dy /= m; } p.max = Math.max(p.max, Math.min(1, m));
    const knob = this.els[p.kind === 'super' ? 'super' : p.kind].querySelector('.knob');
    if (p.kind === 'move') { this.move.x = dx; this.move.y = dy; }
    if (knob) knob.style.transform = `translate(${dx * R * 0.6}px, ${dy * R * 0.6}px)`;
    if (p.kind === 'attack' || p.kind === 'super') this.aim = { kind: p.kind, x: dx, y: dy, active: Math.hypot(dx, dy) > 0.2 };
  }
  up(e) {
    const p = this.ptrs.get(e.pointerId); if (!p) return; this.ptrs.delete(e.pointerId);
    const R = this.radius(); let dx = (p.x - p.cx) / R, dy = (p.y - p.cy) / R; const m = Math.hypot(dx, dy); if (m > 1) { dx /= m; dy /= m; }
    const knob = this.els[p.kind] && this.els[p.kind].querySelector('.knob'); if (knob) knob.style.transform = '';
    if (p.kind === 'move') { this.move.x = this.move.y = 0; this.els.move.classList.remove('active'); this.layout(this.L); }
    if (p.kind === 'attack' || p.kind === 'super') {
      if (p.kind === 'attack') { this.els.attack.classList.remove('active'); this.layout(this.L); }
      this.aim = null; const quick = performance.now() - p.t0 < 350 && p.max < 0.3;
      if (quick || this.settings.autoAim && m < 0.2) this.h.action(p.kind, null);
      else if (m >= 0.2) this.h.action(p.kind, { x: dx, y: dy });
    }
  }
  keyMove() { const k = this.keys; let x = (k.KeyD || k.ArrowRight ? 1 : 0) - (k.KeyA || k.ArrowLeft ? 1 : 0), y = (k.KeyS || k.ArrowDown ? 1 : 0) - (k.KeyW || k.ArrowUp ? 1 : 0); const m = Math.hypot(x, y); return m ? { x: x / m, y: y / m } : null; }
  destroy() {
    this.el.removeEventListener('pointerdown', this.onDown); this.el.removeEventListener('pointerdown', this.mouse); this.el.removeEventListener('contextmenu', this.ctx);
    window.removeEventListener('pointermove', this.onMoveE); window.removeEventListener('pointerup', this.onUp); window.removeEventListener('pointercancel', this.onUp); window.removeEventListener('keydown', this.kd); window.removeEventListener('keyup', this.ku);
    this.el.innerHTML = '';
  }
}

/* -------------------------------- MatchView ------------------------------ */
export class MatchView {
  constructor(app, msg, transport) {
    this.app = app; this.init = msg.init; this.kind = msg.kind; this.matchId = msg.matchId; this.transport = transport;
    this.you = this.init.you; this.team = this.init.team; this.mode = this.init.mode;
    this.flip = S.MODES[this.mode].teams === 2 && this.team === 1 && this.mode !== 'training';
    this.info = new Map(this.init.players.map((p) => [p.id, p]));
    this.youInfo = this.info.get(this.you);
    this.snaps = []; this.latest = null; this.seq = 0; this.history = []; this.pred = null; this.predPrev = null; this.predT = 0; this.offset = { x: 0, y: 0 };
    this.ents = new Map(); this.proj = new Map(); this.areas = new Map(); this.picks = new Map(); this.dmgNums = []; this.rings = []; this.ended = false; this.t = 0;
    this.grid = S.parseMap(this.init.map); this.gridSt = { w: this.grid.w, h: this.grid.h, grid: this.grid.grid };
    this.build();
    this.controls = new Controls(app.el.controls, app.settings, { action: (k, v) => this.action(k, v), mouseAction: (k, x, y) => this.mouseAction(k, x, y), saveSettings: () => app.saveSettings() });
    this.buildHud();
    this.inputTimer = setInterval(() => this.sendInput(), 50);
    app.el.controls.classList.remove('hidden'); app.el.hud.classList.remove('hidden');
  }
  /* ------------------------------ scene ------------------------------ */
  build() {
    const q = this.app.settings; const sc = this.scene = new THREE.Scene(); const W = this.grid.w, H = this.grid.h;
    sc.background = new THREE.Color('#5ec2ff'); sc.fog = new THREE.Fog('#5ec2ff', 30, 70);
    this.cam = new THREE.PerspectiveCamera(42, innerWidth / innerHeight, 0.1, 200);
    sc.add(new THREE.HemisphereLight('#ffffff', '#8a6a4a', 1.25));
    const sun = this.sun = new THREE.DirectionalLight('#fff4dd', 1.8); sun.position.set(W / 2 + 8, 22, H / 2 + 6); sun.target.position.set(W / 2, 0, H / 2); sc.add(sun, sun.target);
    if (q.shadows && q.quality !== 'low') { sun.castShadow = true; const s = q.quality === 'high' ? 2048 : 1024; sun.shadow.mapSize.set(s, s); const c = sun.shadow.camera; const ext = Math.max(W, H) * 0.75; c.left = -ext; c.right = ext; c.top = ext; c.bottom = -ext; c.near = 1; c.far = 60; sun.shadow.bias = -0.0015; }
    // floor checker texture
    const cv = document.createElement('canvas'); const px = 16; cv.width = W * px; cv.height = H * px; const x = cv.getContext('2d');
    const theme = { gemgrab: ['#e9c98f', '#e2bf83'], brawlball: ['#8fd46b', '#82c95f'], heist: ['#d9b48a', '#cfa97d'], knockout: ['#f0d29a', '#e6c78e'], showdown: ['#c9b37a', '#bfa86f'], duoshowdown: ['#c9b37a', '#bfa86f'], training: ['#c8d6e5', '#b9c8d8'] }[this.mode] || ['#e9c98f', '#e2bf83'];
    for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) { x.fillStyle = (r + c) % 2 ? theme[0] : theme[1]; x.fillRect(c * px, r * px, px, px); }
    const rows = this.init.map.rows;
    for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) { const ch = rows[r][c]; if (ch === 'O' || ch === 'o') { x.fillStyle = ch === 'O' ? 'rgba(63,169,255,.55)' : 'rgba(255,77,109,.55)'; x.fillRect(c * px, r * px, px, px); } }
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.magFilter = THREE.NearestFilter;
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(W, H), new THREE.MeshLambertMaterial({ map: tex })); floor.rotation.x = -Math.PI / 2; floor.position.set(W / 2, 0, H / 2); floor.receiveShadow = true; sc.add(floor);
    const outer = new THREE.Mesh(new THREE.PlaneGeometry(W + 40, H + 40), new THREE.MeshLambertMaterial({ color: '#4a8f3c' })); outer.rotation.x = -Math.PI / 2; outer.position.set(W / 2, -0.02, H / 2); sc.add(outer);
    // fence
    const fm = new THREE.MeshLambertMaterial({ color: '#6b4a32' });
    for (const [fx, fz, fw, fd] of [[W / 2, -0.25, W + 1, 0.5], [W / 2, H + 0.25, W + 1, 0.5], [-0.25, H / 2, 0.5, H], [W + 0.25, H / 2, 0.5, H]]) { const f = new THREE.Mesh(new THREE.BoxGeometry(fw, 0.6, fd), fm); f.position.set(fx, 0.3, fz); sc.add(f); }
    // tiles
    const counts = {}; for (let i = 0; i < this.grid.grid.length; i++) counts[this.grid.grid[i]] = (counts[this.grid.grid[i]] || 0) + 1;
    const T = S.T; const m4 = new THREE.Matrix4(); const toon = (c) => (q.quality === 'low' ? new THREE.MeshLambertMaterial({ color: c }) : new THREE.MeshToonMaterial({ color: c }));
    const inst = (geo, matl, n) => { const im = new THREE.InstancedMesh(geo, matl, Math.max(1, n)); im.count = 0; im.frustumCulled = false; im.castShadow = true; im.receiveShadow = true; sc.add(im); return im; };
    const walls = inst(new THREE.BoxGeometry(1, 1.2, 1), toon('#a8714a'), counts[T.WALL] || 0); const tops = inst(new THREE.BoxGeometry(1.02, 0.18, 1.02), toon('#d39a63'), counts[T.WALL] || 0);
    const bushes = this.bushMesh = inst(new THREE.IcosahedronGeometry(0.62, 0), toon('#3fae4a'), (counts[T.BUSH] || 0) * 2);
    const water = inst(new THREE.BoxGeometry(1, 0.1, 1), new THREE.MeshLambertMaterial({ color: '#3f8ee8', transparent: true, opacity: 0.85 }), counts[T.WATER] || 0); water.castShadow = false; this.waterMat = water.material;
    this.tileMeshes = new Map(); const crateM = toon('#c7883e'), cubeM = toon('#5bd16a'), jumpM = new THREE.MeshLambertMaterial({ color: '#ff5ec4', emissive: '#ff5ec4', emissiveIntensity: 0.4 }), safeM = [toon('#2e6fd1'), toon('#c92a46')];
    const crateG = new THREE.BoxGeometry(0.92, 0.92, 0.92), jumpG = new THREE.CylinderGeometry(0.42, 0.46, 0.12, 16);
    for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
      const t = this.grid.grid[r * W + c]; const X = c + 0.5, Z = r + 0.5;
      if (t === T.WALL) { m4.makeTranslation(X, 0.6, Z); walls.setMatrixAt(walls.count++, m4); m4.makeTranslation(X, 1.25, Z); tops.setMatrixAt(tops.count++, m4); }
      else if (t === T.BUSH) { for (let k = 0; k < 2; k++) { const s = 0.85 + ((c * 7 + r * 3 + k) % 5) * 0.06; m4.compose(new THREE.Vector3(X + (k ? 0.12 : -0.1), 0.45 + k * 0.18, Z + (k ? -0.1 : 0.12)), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, (c + r + k) * 1.3, 0)), new THREE.Vector3(s, s * 0.95, s)); bushes.setMatrixAt(bushes.count++, m4); } }
      else if (t === T.WATER) { m4.makeTranslation(X, 0.03, Z); water.setMatrixAt(water.count++, m4); }
      else if (t === T.BOX || t === T.CUBEBOX) { const mm = new THREE.Mesh(crateG, t === T.BOX ? crateM : cubeM); mm.position.set(X, 0.46, Z); mm.castShadow = mm.receiveShadow = true; if (t === T.CUBEBOX) { const e = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.4, 0.4), new THREE.MeshBasicMaterial({ color: '#b9ffbf' })); e.position.y = 0.5; e.rotation.set(0.6, 0.6, 0); mm.add(e); } sc.add(mm); this.tileMeshes.set(r * W + c, mm); }
      else if (t === T.JUMP) { const mm = new THREE.Mesh(jumpG, jumpM); mm.position.set(X, 0.06, Z); sc.add(mm); }
      else if (t === T.SAFE) { const team = this.grid.markers.S.some((m) => Math.floor(m.x) === c && Math.floor(m.y) === r) ? 0 : 1; const mm = new THREE.Mesh(new THREE.BoxGeometry(1.4, 1.3, 1.4), safeM[team]); mm.position.set(X, 0.65, Z); mm.castShadow = true; const dial = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.25, 0.08, 16), new THREE.MeshLambertMaterial({ color: '#ffd23d' })); dial.rotation.x = Math.PI / 2; dial.position.set(0, 0.1, team === 0 ? -0.72 : 0.72); mm.add(dial); sc.add(mm); this.tileMeshes.set('safe' + team, mm); }
    }
    for (const im of [walls, tops, bushes, water]) im.instanceMatrix.needsUpdate = true;
    for (const g of this.grid.markers.g) { const d = new THREE.Mesh(new THREE.CylinderGeometry(0.8, 0.9, 0.08, 20), new THREE.MeshLambertMaterial({ color: '#5a2d82' })); d.position.set(g.x, 0.04, g.y); sc.add(d); }
    // goals frames
    for (const tt of [T.GOAL0, T.GOAL1]) { let sx = 0, sz = 0, n = 0, mnx = 1e9, mxx = -1e9; for (let i = 0; i < this.grid.grid.length; i++) if (this.grid.grid[i] === tt) { const cx = i % W; sx += cx + 0.5; sz += Math.floor(i / W) + 0.5; n++; mnx = Math.min(mnx, cx); mxx = Math.max(mxx, cx + 1); } if (n) { const gm = new THREE.MeshLambertMaterial({ color: tt === T.GOAL0 ? '#3fa9ff' : '#ff4d6d' }); for (const gx of [mnx, mxx]) { const post = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 1.4), gm); post.position.set(gx, 0.7, sz / n); sc.add(post); } const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, mxx - mnx), gm); bar.rotation.z = Math.PI / 2; bar.position.set((mnx + mxx) / 2, 1.4, sz / n); sc.add(bar); } }
    // deco models
    for (const d of this.init.map.deco || []) resolveUrl(d.url, this.app.net.base).then((u) => u && loadGLTF(u)).then((g) => { if (!g || this.disposed) return; const o = g.scene.clone(); const b = new THREE.Box3().setFromObject(o); const k = d.scale / Math.max(0.01, b.getSize(new THREE.Vector3()).y); o.scale.setScalar(k); o.position.set(d.x, 0, d.y); o.rotation.y = d.rot || 0; sc.add(o); }).catch(() => {});
    // gas
    this.gas = []; const gm = new THREE.MeshBasicMaterial({ color: '#4cff7a', transparent: true, opacity: 0.32, depthWrite: false });
    for (let i = 0; i < 4; i++) { const g = new THREE.Mesh(new THREE.BoxGeometry(1, 1.6, 1), gm); g.visible = false; sc.add(g); this.gas.push(g); }
    // dynamic meshes
    this.projGeo = new THREE.SphereGeometry(1, 10, 8); this.pickGem = new THREE.OctahedronGeometry(0.22); this.pickCube = new THREE.BoxGeometry(0.32, 0.32, 0.32);
    this.ringGeo = new THREE.RingGeometry(0.85, 1, 40); this.areaGeo = new THREE.CircleGeometry(1, 40);
    if (this.mode === 'brawlball') { this.ball = new THREE.Mesh(new THREE.SphereGeometry(0.28, 16, 12), new THREE.MeshToonMaterial({ color: '#ffffff' })); this.ball.castShadow = true; const st = new THREE.Mesh(new THREE.TorusGeometry(0.28, 0.04, 6, 20), new THREE.MeshBasicMaterial({ color: '#ff4d6d' })); this.ball.add(st); sc.add(this.ball); }
    this.particles = new Particles(sc, !q.particles ? 60 : q.quality === 'low' ? 150 : q.quality === 'high' ? 900 : 400);
    // aim indicator
    this.aimLine = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.35, depthWrite: false })); this.aimLine.rotation.x = -Math.PI / 2; this.aimLine.visible = false; this.aimLine.renderOrder = 5;
    this.aimPivot = new THREE.Group(); this.aimPivot.add(this.aimLine); sc.add(this.aimPivot);
    this.aimCircle = new THREE.Mesh(this.ringGeo, new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.6, side: THREE.DoubleSide, depthWrite: false })); this.aimCircle.rotation.x = -Math.PI / 2; this.aimCircle.visible = false; sc.add(this.aimCircle);
    this.youRing = new THREE.Mesh(new THREE.RingGeometry(0.42, 0.52, 32), new THREE.MeshBasicMaterial({ color: '#7dff9b', transparent: true, opacity: 0.8, side: THREE.DoubleSide })); this.youRing.rotation.x = -Math.PI / 2; sc.add(this.youRing);
    // players
    for (const p of this.init.players) this.addPlayer(p);
  }
  addPlayer(p) {
    const ch = new Character(p.brawler, p.skin || 0, this.app.net.base);
    const shadow = new THREE.Mesh(new THREE.CircleGeometry(0.42, 20), new THREE.MeshBasicMaterial({ color: '#000', transparent: true, opacity: 0.25, depthWrite: false })); shadow.rotation.x = -Math.PI / 2; shadow.position.y = 0.02;
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.4, 0.47, 28), new THREE.MeshBasicMaterial({ color: p.id === this.you ? '#7dff9b' : p.team === this.team ? '#3fa9ff' : '#ff4d6d', side: THREE.DoubleSide })); ring.rotation.x = -Math.PI / 2; ring.position.y = 0.03;
    const g = new THREE.Group(); g.add(ch.root, shadow, ring); g.visible = false; this.scene.add(g);
    ch.root.scale.setScalar(1.1);
    this.ents.set(p.id, { info: p, ch, g, ring, x: 0, y: 0, a: 0, vis: false, lastHp: null, sum: false });
  }
  summonEnt(o) {
    const g = new THREE.Group(); const col = o.t === this.team ? '#3fa9ff' : '#ff4d6d';
    const m = new THREE.MeshToonMaterial({ color: o.c || '#999' });
    if (o.sm === 'turret') { const base = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.42, 0.4, 10), m); base.position.y = 0.2; const head = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.3, 0.55), new THREE.MeshToonMaterial({ color: '#5a5f73' })); head.position.set(0, 0.55, 0.1); g.add(base, head); }
    else { const body = new THREE.Mesh(new THREE.SphereGeometry(0.28, 12, 8), m); body.position.y = 0.35; const eye = new THREE.Mesh(new THREE.SphereGeometry(0.08, 8, 6), new THREE.MeshBasicMaterial({ color: '#fff36b' })); eye.position.set(0, 0.42, 0.24); g.add(body, eye); }
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.33, 0.39, 24), new THREE.MeshBasicMaterial({ color: col, side: THREE.DoubleSide })); ring.rotation.x = -Math.PI / 2; ring.position.y = 0.03; g.add(ring);
    this.scene.add(g);
    const e = { info: { id: o.i, name: o.sm === 'turret' ? 'Turret' : 'Minion', team: o.t }, ch: null, g, x: o.x, y: o.y, a: 0, vis: true, sum: true }; this.ents.set(o.i, e); return e;
  }
  /* ------------------------------ HUD ------------------------------ */
  buildHud() {
    const hud = this.app.el.hud;
    hud.innerHTML = `<div class="hud-top"><button class="hud-btn" id="hLeave">✕</button><div class="hud-mode"><b>${esc(this.init.modeName)}</b><span id="hTimer"></span></div><div class="hud-score" id="hScore"></div><div class="hud-net" id="hNet"></div></div>
      <div class="hud-banner" id="hBanner"></div><div class="hud-center" id="hCenter"></div><div class="hud-end hidden" id="hEnd"></div>`;
    hud.querySelector('#hLeave').onclick = () => this.app.confirm(this.kind === 'offline' ? 'Leave this match?' : 'Leave match? An AI will take over your brawler.', () => this.leave());
    this.hEls = { timer: hud.querySelector('#hTimer'), score: hud.querySelector('#hScore'), net: hud.querySelector('#hNet'), banner: hud.querySelector('#hBanner'), center: hud.querySelector('#hCenter'), end: hud.querySelector('#hEnd') };
    this.overlay = this.app.el.overlay; this.octx = this.overlay.getContext('2d');
  }
  banner(text, ms = 1500, cls = '') { const b = this.hEls.banner; b.textContent = text; b.className = 'hud-banner show ' + cls; clearTimeout(this._bt); this._bt = setTimeout(() => { b.className = 'hud-banner'; }, ms); }
  updateHud(d) {
    const e = this.hEls; const mine = d.p.find((p) => p.i === this.you);
    if (d.tl !== undefined) { const m = Math.floor(d.tl / 60), s = d.tl % 60; e.timer.textContent = `${m}:${String(s).padStart(2, '0')}`; } else e.timer.textContent = d.rd ? 'Round ' + d.rd : '';
    const my = this.team, op = 1 - this.team; let sc = '';
    if (this.mode === 'gemgrab') sc = `<span class="t0">💎 ${d.sc[my]}</span><span class="t1">💎 ${d.sc[op]}</span>` + (d.cd ? `<span class="cd ${d.cd.t === my ? 't0' : 't1'}">${Math.ceil(d.cd.s)}</span>` : '');
    else if (this.mode === 'brawlball') sc = `<span class="t0">⚽ ${d.sc[my]}</span><span class="t1">⚽ ${d.sc[op]}</span>`;
    else if (this.mode === 'knockout') sc = `<span class="t0">★ ${d.sc[my]}</span><span class="t1">★ ${d.sc[op]}</span>`;
    else if (this.mode === 'heist' && d.sf) { const a = d.sf.find((s) => s.t === my), b = d.sf.find((s) => s.t === op); sc = `<span class="t0">🔒 ${a ? Math.round(a.h / a.m * 100) : 0}%</span><span class="t1">🔒 ${b ? Math.round(b.h / b.m * 100) : 0}%</span>`; }
    else if (d.al !== undefined) sc = `<span>👥 ${d.al} left</span>` + (mine && mine.cb ? `<span class="cube">⬛ ${mine.cb}</span>` : '');
    else if (this.mode === 'training') sc = '<span>Training — practice freely</span>';
    if (sc !== this._sc) { e.score.innerHTML = sc; this._sc = sc; }
    const ping = this.kind === 'offline' ? 'offline' : (this.app.net.ping != null ? this.app.net.ping + ' ms' : '…');
    e.net.textContent = (this.app.settings.showFps ? Math.round(this.app.fps) + ' fps · ' : '') + ping;
    if (mine) {
      const c = this.controls; const ring = (el, v) => { el.style.strokeDashoffset = String(100.5 * (1 - Math.min(1, v || 0))); };
      ring(c.el.querySelector('#cSuperRing'), mine.s); ring(c.el.querySelector('#cHyperRing'), mine.hc);
      c.els.super.classList.toggle('ready', mine.s >= 1); c.els.hyper.classList.toggle('ready', mine.hc >= 1); c.els.hyper.classList.toggle('active', !!(mine.f & 16));
      c.el.querySelector('#cGadgetN').textContent = mine.gd || 0; c.els.gadget.classList.toggle('empty', !mine.gd || mine.gc > 0);
      const dead = mine.f & 1; e.center.textContent = dead ? (mine.rt ? `Respawning in ${Math.ceil(mine.rt)}…` : this.mode.includes('showdown') ? 'You were defeated — spectating' : 'Waiting for next round…') : d.ps ? 'Get ready…' : '';
    }
  }
  /* ------------------------------ input ------------------------------ */
  toSim(v) { return this.flip ? { x: -v.x, y: -v.y } : { x: v.x, y: v.y }; }
  sendInput() {
    if (this.ended) return;
    const km = this.controls.keyMove(); const mv = this.toSim(km || this.controls.move);
    this.seq++; this.history.push({ sq: this.seq, mx: mv.x, my: mv.y }); if (this.history.length > 60) this.history.shift();
    this.transport.send({ t: 'in', sq: this.seq, mx: +mv.x.toFixed(3), my: +mv.y.toFixed(3) });
    this.stepPred(mv.x, mv.y);
  }
  action(kind, v) {
    if (this.ended) return; const auto = !v || (this.app.settings.autoAim && kind === 'attack' && !v);
    const s = v ? this.toSim(v) : { x: 0, y: 0 };
    this.transport.send({ t: 'in', sq: this.seq, mx: 0, my: 0, act: kind, ax: +s.x.toFixed(3), ay: +s.y.toFixed(3), auto: !!auto });
    const me = this.ents.get(this.you); if (me && me.ch && (kind === 'attack' || kind === 'super')) { const ok = this.latest && this.latest.p.find((p) => p.i === this.you); if (ok && (kind === 'super' ? ok.s >= 1 : ok.am >= 1)) { me.ch.trigger(kind); if (v) me.a = Math.atan2(s.y, s.x); } }
  }
  mouseAction(kind, sx, sy) {
    const me = this.renderPos(); if (!me) return;
    const ndc = new THREE.Vector2((sx / innerWidth) * 2 - 1, -(sy / innerHeight) * 2 + 1); const rc = new THREE.Raycaster(); rc.setFromCamera(ndc, this.cam);
    const pt = new THREE.Vector3(); rc.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), pt);
    const list = kind === 'super' ? this.youInfo.brawler.super : this.youInfo.brawler.attack; const range = S.effRange(list);
    let dx = pt.x - me.x, dy = pt.z - me.y; const d = Math.hypot(dx, dy) || 1; const m = Math.min(1, d / range);
    const v = { x: (dx / d) * m, y: (dy / d) * m }; this.action(kind, this.flip ? { x: -v.x, y: -v.y } : v);
  }
  predSpeed(o) {
    const b = this.youInfo.brawler; let s = b.stats.speed;
    if (o.f & 128) s *= 0.55; if (o.f & 256) { const e = [...b.attack, ...b.super, ...(b.gadget.effects || [])].find((x) => x.type === 'speed'); s *= e ? e.mult : 1.5; }
    if (o.f & 16) s *= b.hyper.speedMult; if (o.f & 32) { const e = b.super.find((x) => x.type === 'transform'); if (e) s *= e.speedMult; }
    if ((o.f & 2) && b.passive.type === 'bushSpeed') s *= 1 + b.passive.value / 100;
    return s;
  }
  stepPred(mx, my) {
    if (!this.pred || !this.predOk) return;
    this.predPrev = { x: this.pred.x, y: this.pred.y }; this.predT = performance.now();
    S.moveCircle(this.gridSt, this.pred, mx * this.predSpd * S.TICK, my * this.predSpd * S.TICK, 0.38);
  }
  /* ---------------------------- snapshots ---------------------------- */
  onSnap(d) {
    const now = performance.now(); this.snaps.push({ t: now, d }); if (this.snaps.length > 30) this.snaps.shift(); this.latest = d;
    if (this.snaps.length > 2) { const n = this.snaps.length; this.snapDt = (this.snapDt || 50) * 0.9 + (this.snaps[n - 1].t - this.snaps[n - 2].t) * 0.1; }
    const mine = d.p.find((p) => p.i === this.you);
    if (mine) {
      this.predSpd = this.predSpeed(mine); const ok = !(mine.f & (1 | 4 | 512)) && !d.ps;
      const before = this.renderPos();
      const base = { x: mine.x, y: mine.y };
      if (ok) { for (const h of this.history) if (h.sq > (mine.sq || 0)) S.moveCircle(this.gridSt, base, h.mx * this.predSpd * S.TICK, h.my * this.predSpd * S.TICK, 0.38); }
      this.history = this.history.filter((h) => h.sq > (mine.sq || 0));
      const wasOk = this.predOk; this.predOk = ok; this.pred = base; this.predPrev = { x: base.x, y: base.y }; this.predT = now;
      if (before && wasOk && ok) { const ox = before.x - base.x, oy = before.y - base.y; if (Math.hypot(ox, oy) < 2) { this.offset.x = ox; this.offset.y = oy; } else this.offset.x = this.offset.y = 0; } else this.offset.x = this.offset.y = 0;
    }
    for (const e of d.ev) this.onEvent(e);
    this.updateHud(d);
    for (const o of d.p) if (o.sm && !this.ents.has(o.i)) this.summonEnt(o);
    if (d.res && !this.resultShown) { /* final result arrives via 'end' message */ }
  }
  onEvent(e) {
    const A = this.app.audio; const P = this.particles;
    switch (e.k) {
      case 'hit': {
        const ent = e.id && this.ents.get(e.id); if (ent && ent.ch) ent.ch.trigger('hit');
        this.dmgNums.push({ x: e.x, y: e.y, z: 2.6, t: 0.9, txt: String(e.d), col: e.id === this.you ? '#ff6b6b' : e.by === this.you ? '#ffffff' : '#ffd6a5' });
        P.burst(e.x, e.y, 0.8, '#ffdf6b', 6, 2.5, 0.35, 1.5);
        if (e.by === this.you || e.id === this.you) { A.play('hit'); const ow = this.info.get(e.by); if (ow && ow.brawler.sounds && ow.brawler.sounds.hit) A.playUrl(ow.brawler.sounds.hit); if (e.id === this.you && navigator.vibrate && this.app.settings.haptics) navigator.vibrate(15); }
        break;
      }
      case 'heal': this.dmgNums.push({ x: e.x, y: e.y, z: 1.6, t: 0.9, txt: '+' + e.d, col: '#7dff9b' }); P.burst(e.x, e.y, 0.6, '#7dff9b', 5, 1, 0.6, 2); break;
      case 'death': { const ent = this.ents.get(e.id); P.burst(e.x, e.y, 0.6, ent && ent.info.brawler ? ent.info.brawler.color : '#ffffff', 28, 4, 0.9, 3); A.play('death'); if (ent && ent.info.brawler && ent.info.brawler.sounds && ent.info.brawler.sounds.death) A.playUrl(ent.info.brawler.sounds.death);
        if (e.id === this.you) this.banner('Defeated!', 1500, 'bad'); else if (e.by === this.you && ent && !ent.sum) this.banner('Takedown!', 1100, 'good'); break; }
      case 'cast': { const ent = this.ents.get(e.id); if (!ent) break; if (ent.ch && e.id !== this.you) ent.ch.trigger(e.s === 'super' ? 'super' : 'attack'); if (e.id === this.you || this.dist(ent) < 12) { A.play(e.s === 'super' ? 'super' : e.s === 'gadget' ? 'gadget' : 'shoot'); const snd = ent.info.brawler && ent.info.brawler.sounds && ent.info.brawler.sounds[e.s]; if (snd) A.playUrl(snd); } break; }
      case 'fx': this.fx(e); break;
      case 'tile': { const k = e.r * this.grid.w + e.c; const m = this.tileMeshes.get(k); if (m) { this.scene.remove(m); this.tileMeshes.delete(k); } this.grid.grid[k] = e.v; P.burst(e.c + 0.5, e.r + 0.5, 0.5, '#c7883e', 18, 3, 0.7, 3); A.play('boom'); break; }
      case 'pick': if (e.id === this.you) A.play('pickup'); break;
      case 'goal': this.banner(e.team === this.team ? 'GOAL! ⚽' : 'They scored…', 2500, e.team === this.team ? 'good' : 'bad'); A.play('goal'); break;
      case 'round': this.banner(e.winner === this.team ? 'Round won! ★' : e.winner < 0 ? 'Round draw' : 'Round lost', 2500, e.winner === this.team ? 'good' : 'bad'); break;
      case 'elim': if (this.mode.includes('showdown') && e.team === this.team) this.banner('#' + e.place, 2500); break;
      case 'spawn': P.burst(e.x, e.y, 0.3, '#ffffff', 12, 2, 0.5, 2); break;
    }
  }
  fx(e) {
    const P = this.particles; const c = e.c || '#ffffff';
    if (e.t === 'blast') { this.ring(e.x, e.y, e.r, c, 0.4); P.burst(e.x, e.y, 0.4, c, 20, e.r * 3, 0.5, 2); this.app.audio.play('boom'); }
    else if (e.t === 'stun') { this.ring(e.x, e.y, e.r, '#9ef0ff', 0.6); P.burst(e.x, e.y, 0.6, '#9ef0ff', 24, e.r * 2, 0.7, 2); }
    else if (e.t === 'healburst') { this.ring(e.x, e.y, Math.max(1, e.r), '#7dff9b', 0.6); P.burst(e.x, e.y, 0.4, '#7dff9b', 20, 2, 0.8, 3); }
    else if (e.t === 'dash' || e.t === 'tele') { const n = 8; for (let i = 0; i <= n; i++) P.burst(lerp(e.x, e.x2, i / n), lerp(e.y, e.y2, i / n), 0.5, c, 3, 0.6, 0.5, 1); if (e.t === 'tele') { this.ring(e.x, e.y, 0.8, c, 0.4); this.ring(e.x2, e.y2, 0.8, c, 0.4); } }
    else if (e.t === 'pop') P.burst(e.x, e.y, 0.5, c, 4, 1.5, 0.25, 1);
    else if (e.t === 'jump') { P.burst(e.x, e.y, 0.1, '#ff5ec4', 14, 2, 0.5, 3); this.app.audio.play('jump'); }
    else if (e.t === 'hyper') { this.ring(e.x, e.y, 1.5, '#c77dff', 0.6); P.burst(e.x, e.y, 0.8, '#c77dff', 30, 3, 0.8, 3); this.app.audio.play('super'); }
    else if (e.t === 'shield' || e.t === 'speed' || e.t === 'transform' || e.t === 'summon') { this.ring(e.x, e.y, 1, e.t === 'shield' ? '#6be3ff' : e.t === 'speed' ? '#ffd23d' : '#ff9f43', 0.5); P.burst(e.x, e.y, 0.6, '#ffffff', 12, 1.5, 0.5, 2); }
    else if (e.t === 'gemspawn') P.burst(e.x, e.y, 0.3, '#c77dff', 8, 1.5, 0.5, 2);
    else if (e.t === 'kick') this.app.audio.play('kick');
  }
  ring(x, y, r, color, dur) { const m = new THREE.Mesh(this.ringGeo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false })); m.rotation.x = -Math.PI / 2; m.position.set(x, 0.08, y); m.scale.setScalar(0.2); this.scene.add(m); this.rings.push({ m, r, t: 0, dur }); }
  dist(ent) { const me = this.renderPos(); return me ? Math.hypot(ent.x - me.x, ent.y - me.y) : 0; }
  renderPos() {
    if (!this.pred) return null; if (!this.predOk) { const e = this.ents.get(this.you); return e ? { x: e.x, y: e.y } : this.pred; }
    const k = Math.min(1, (performance.now() - this.predT) / 50); const pp = this.predPrev || this.pred;
    return { x: lerp(pp.x, this.pred.x, k) + this.offset.x, y: lerp(pp.y, this.pred.y, k) + this.offset.y };
  }
  /* ------------------------------ frame ------------------------------ */
  update(dt) {
    if (this.disposed) return; this.t += dt; const now = performance.now();
    this.offset.x *= Math.pow(0.0005, dt); this.offset.y *= Math.pow(0.0005, dt);
    const delay = Math.min(250, Math.max(60, (this.snapDt || 50) * 1.6 + 15)); const rt = now - delay;
    let a = null, b = null; for (let i = this.snaps.length - 1; i >= 0; i--) { if (this.snaps[i].t <= rt) { a = this.snaps[i]; b = this.snaps[i + 1] || a; break; } }
    if (!a && this.snaps.length) a = b = this.snaps[0];
    if (!a) { this.render(); return; }
    const k = b === a ? 1 : Math.min(1, (rt - a.t) / Math.max(1, b.t - a.t)); const pa = new Map(a.d.p.map((p) => [p.i, p]));
    const seen = new Set();
    for (const ob of b.d.p) {
      const ent = this.ents.get(ob.i); if (!ent) continue; seen.add(ob.i);
      const oa = pa.get(ob.i) || ob; let x = lerp(oa.x, ob.x, k), y = lerp(oa.y, ob.y, k); let ang = lerpAng(oa.a, ob.a, k);
      if (ob.i === this.you) { this.youRing.visible = !(ob.f & 1); const latestMe = this.latest.p.find((p) => p.i === this.you); if (this.predOk && latestMe) { const rp = this.renderPos(); x = rp.x; y = rp.y; ang = latestMe.a; } }
      const moved = Math.hypot(x - ent.x, y - ent.y); ent.moving = moved > dt * 0.5; ent.x = x; ent.y = y;
      ent.a = lerpAng(ent.a, ang, Math.min(1, dt * 18));
      const dead = ob.f & 1; ent.g.visible = !dead; ent.vis = !dead;
      ent.g.position.set(x, ob.z ? lerp(oa.z || 0, ob.z, k) : 0, y);
      if (ent.ch) { ent.ch.root.rotation.y = Math.PI / 2 - ent.a; const sz = (ob.sz || 1) * 1.1; ent.ch.root.scale.setScalar(lerp(ent.ch.root.scale.x, sz, Math.min(1, dt * 6))); ent.ch.update(dt, ent.moving, 1); ent.ch.setOpacity(ob.f & 2 ? (ent.info.team === this.team ? 0.5 : 0.75) : 1); }
      else ent.g.rotation.y = Math.PI / 2 - ent.a;
      ent.hp = ob.h; ent.m = ob.m; ent.f = ob.f; ent.o = ob;
    }
    for (const [id, ent] of this.ents) if (!seen.has(id)) { if (ent.sum) { this.scene.remove(ent.g); this.ents.delete(id); } else { ent.g.visible = false; ent.vis = false; } }
    // projectiles (extrapolated from latest)
    const L = this.snaps[this.snaps.length - 1]; const ex = Math.min(0.15, (now - L.t) / 1000); const live = new Set();
    for (const p of L.d.pr) {
      let m = this.proj.get(p.i);
      if (!m) { m = new THREE.Mesh(this.projGeo, new THREE.MeshBasicMaterial({ color: p.c || (p.t === this.team ? '#6be3ff' : '#ff6b6b') })); m.scale.setScalar(Math.max(0.12, p.r)); this.scene.add(m); this.proj.set(p.i, m); }
      m.position.set(p.x + p.vx * ex, 0.75, p.y + p.vy * ex); live.add(p.i);
      if (this.app.settings.particles && Math.random() < 0.3) this.particles.burst(m.position.x, m.position.z, 0.75, p.c || '#ffffff', 1, 0.2, 0.25, 0.1);
    }
    for (const [id, m] of this.proj) if (!live.has(id)) { this.scene.remove(m); m.material.dispose(); this.proj.delete(id); }
    // areas
    const liveA = new Set();
    for (const ar of L.d.ar) { let m = this.areas.get(ar.i); if (!m) { m = new THREE.Mesh(this.areaGeo, new THREE.MeshBasicMaterial({ color: ar.h ? '#7dff9b' : ar.c || '#ff9f43', transparent: true, opacity: 0.3, depthWrite: false })); m.rotation.x = -Math.PI / 2; this.scene.add(m); this.areas.set(ar.i, m); } m.position.set(ar.x, 0.05, ar.y); m.scale.setScalar(ar.r); m.material.opacity = 0.22 + Math.sin(this.t * 8) * 0.08; liveA.add(ar.i); }
    for (const [id, m] of this.areas) if (!liveA.has(id)) { this.scene.remove(m); this.areas.delete(id); }
    // pickups
    const liveP = new Set();
    for (const pk of L.d.pk) { let m = this.picks.get(pk.i); if (!m) { m = new THREE.Mesh(pk.k === 'gem' ? this.pickGem : this.pickCube, new THREE.MeshLambertMaterial({ color: pk.k === 'gem' ? '#c77dff' : '#5bd16a', emissive: pk.k === 'gem' ? '#7b2cff' : '#1f8f2f', emissiveIntensity: 0.6 })); this.scene.add(m); this.picks.set(pk.i, m); } m.position.set(pk.x, 0.45 + Math.sin(this.t * 3 + pk.i) * 0.1, pk.y); m.rotation.y += dt * 2; liveP.add(pk.i); }
    for (const [id, m] of this.picks) if (!liveP.has(id)) { this.scene.remove(m); this.picks.delete(id); }
    // ball
    if (this.ball && b.d.b) { const ba = a.d.b || b.d.b; this.ball.position.set(lerp(ba.x, b.d.b.x, k), b.d.b.c ? 0.55 : 0.28, lerp(ba.y, b.d.b.y, k)); this.ball.rotation.x += dt * 4; }
    // safes hp shake
    // gas
    const gs = L.d.gs; for (const g of this.gas) g.visible = !!gs;
    if (gs) { const [x0, y0, x1, y1] = gs; const W = this.grid.w, H = this.grid.h; const set = (g, cx, cz, w, d) => { g.position.set(cx, 0.8, cz); g.scale.set(Math.max(0.01, w), 1, Math.max(0.01, d)); }; set(this.gas[0], W / 2, y0 / 2, W, y0); set(this.gas[1], W / 2, (y1 + H) / 2, W, H - y1); set(this.gas[2], x0 / 2, H / 2, x0, H); set(this.gas[3], (x1 + W) / 2, H / 2, W - x1, H); }
    // rings
    for (let i = this.rings.length - 1; i >= 0; i--) { const r = this.rings[i]; r.t += dt; const f = r.t / r.dur; r.m.scale.setScalar(0.2 + f * r.r); r.m.material.opacity = 0.9 * (1 - f); if (f >= 1) { this.scene.remove(r.m); r.m.material.dispose(); this.rings.splice(i, 1); } }
    this.particles.update(dt);
    this.waterMat.color.setHSL(0.58, 0.75, 0.55 + Math.sin(this.t * 1.5) * 0.04);
    // camera
    const me = this.ents.get(this.you); const fx = me ? me.x : this.grid.w / 2, fz = me ? me.y : this.grid.h / 2;
    const camX = Math.max(4, Math.min(this.grid.w - 4, fx)); const camZ = fz; const f = this.flip ? -1 : 1;
    const pos = new THREE.Vector3(camX, 11.5, camZ + f * 7.2);
    if (!this.camInit) { this.cam.position.copy(pos); this.camInit = true; } else this.cam.position.lerp(pos, Math.min(1, dt * 6));
    this.cam.lookAt(this.cam.position.x, 0, this.cam.position.z - f * 6.4);
    if (me) { this.youRing.position.set(me.x, 0.04, me.y); this.youRing.rotation.z = this.t; }
    this.updateAim(me);
    this.render();
    this.drawOverlay();
  }
  updateAim(me) {
    const aim = this.controls.aim; this.aimLine.visible = this.aimCircle.visible = false; if (!aim || !aim.active || !me || !me.vis) return;
    const b = this.youInfo.brawler; const list = aim.kind === 'super' ? b.super : b.attack; const range = S.effRange(list); const v = this.toSim(aim);
    const ang = Math.atan2(v.y, v.x); const mag = Math.min(1, Math.hypot(v.x, v.y)); const col = aim.kind === 'super' ? '#ffd23d' : '#ffffff';
    const first = list[0] || {};
    if (first.type === 'projectile' || first.type === 'dash' || first.type === 'teleport') {
      const len = first.type === 'teleport' || first.type === 'dash' ? (first.distance || range) * Math.max(0.4, mag) : range; const w = first.type === 'projectile' ? Math.max(0.35, first.radius * 2 + Math.tan((first.spread || 0) * Math.PI / 360) * len) : 0.6;
      this.aimPivot.position.set(me.x, 0.06, me.y); this.aimPivot.rotation.y = -ang; this.aimLine.scale.set(len, w, 1); this.aimLine.position.set(len / 2, 0, 0); this.aimLine.material.color.set(col); this.aimLine.visible = true;
    } else { const r = first.radius || 1.5; const d = first.at === 'aim' ? (first.castRange || 0) * Math.max(0.1, mag) : 0; this.aimCircle.position.set(me.x + Math.cos(ang) * d, 0.07, me.y + Math.sin(ang) * d); this.aimCircle.scale.setScalar(r); this.aimCircle.material.color.set(col); this.aimCircle.visible = true; }
  }
  render() { const g = this.app.gfx; g.renderer.render(this.scene, this.cam); }
  drawOverlay() {
    const cv = this.overlay, x = this.octx; const dpr = this.app.overlayDpr; if (cv.width !== Math.round(innerWidth * dpr)) { cv.width = Math.round(innerWidth * dpr); cv.height = Math.round(innerHeight * dpr); }
    x.setTransform(dpr, 0, 0, dpr, 0, 0); x.clearRect(0, 0, innerWidth, innerHeight);
    const v = new THREE.Vector3(); const proj = (px, py, pz) => { v.set(px, pz, py).project(this.cam); return { x: (v.x * 0.5 + 0.5) * innerWidth, y: (-v.y * 0.5 + 0.5) * innerHeight, ok: v.z < 1 }; };
    x.textAlign = 'center'; x.font = 'bold 11px system-ui, sans-serif';
    for (const [id, e] of this.ents) {
      if (!e.vis || e.hp == null) continue; const s = proj(e.x, e.y, e.sum ? 1.1 : 2.35 + (e.o && e.o.z ? e.o.z : 0) + (e.o && e.o.sz ? (e.o.sz - 1) * 1.4 : 0)); if (!s.ok) continue;
      const mine = id === this.you; const ally = e.info.team === this.team; const w = e.sum ? 34 : 54;
      const bh = e.sum ? 5 : 11; x.fillStyle = 'rgba(0,0,0,.6)'; x.fillRect(s.x - w / 2 - 2, s.y - 2, w + 4, bh + 4);
      x.fillStyle = mine ? '#4fdc7f' : ally ? '#3fa9ff' : '#ff4d6d'; x.fillRect(s.x - w / 2, s.y, w * Math.max(0, Math.min(1, e.hp / e.m)), bh);
      if (e.f & 8) { x.fillStyle = '#6be3ff'; x.fillRect(s.x - w / 2, s.y + bh - 2, w, 2); }
      if (!e.sum) {
        x.fillStyle = '#fff'; x.strokeStyle = 'rgba(0,0,0,.7)'; x.lineWidth = 3; const nm = (e.info.isBot ? '🤖 ' : '') + e.info.name.replace(/^🤖\s*/, '') + (e.f & 1024 ? ' (AI)' : '');
        x.strokeText(nm, s.x, s.y - 5); x.fillText(nm, s.x, s.y - 5);
        x.font = 'bold 10px system-ui'; x.lineWidth = 2.5; x.strokeText(String(e.hp), s.x, s.y + 9.5); x.fillText(String(e.hp), s.x, s.y + 9.5); x.font = 'bold 11px system-ui';
        if (mine && e.o && e.o.am !== undefined) { const n = this.youInfo.brawler.stats.ammo; const sw = (w - (n - 1) * 2) / n; for (let i = 0; i < n; i++) { const fill = Math.max(0, Math.min(1, e.o.am - i)); x.fillStyle = 'rgba(0,0,0,.5)'; x.fillRect(s.x - w / 2 + i * (sw + 2), s.y + 14, sw, 4); x.fillStyle = fill >= 1 ? '#ff9f43' : '#a86a2c'; x.fillRect(s.x - w / 2 + i * (sw + 2), s.y + 14, sw * fill, 4); } }
        if (e.o && e.o.g) { x.fillStyle = '#c77dff'; x.strokeText('💎' + e.o.g, s.x, s.y - 18); x.fillText('💎' + e.o.g, s.x, s.y - 18); }
        if (e.f & 4) { x.fillText('💫', s.x + w / 2 + 8, s.y + 4); }
        if (e.f & 64) { x.fillText('⚽', s.x - w / 2 - 9, s.y + 4); }
      }
    }
    // safes
    if (this.latest && this.latest.sf) for (const sf of this.latest.sf) { const m = this.tileMeshes.get('safe' + sf.t); if (!m) continue; const s = proj(m.position.x, m.position.z, 1.8); const w = 70; x.fillStyle = 'rgba(0,0,0,.55)'; x.fillRect(s.x - w / 2 - 2, s.y - 2, w + 4, 9); x.fillStyle = sf.t === this.team ? '#3fa9ff' : '#ff4d6d'; x.fillRect(s.x - w / 2, s.y, w * sf.h / sf.m, 5); }
    // damage numbers
    x.font = 'bold 15px system-ui, sans-serif';
    for (let i = this.dmgNums.length - 1; i >= 0; i--) { const d = this.dmgNums[i]; d.t -= 1 / 60; d.z += 0.02; if (d.t <= 0) { this.dmgNums.splice(i, 1); continue; } const s = proj(d.x, d.y, d.z); x.globalAlpha = Math.min(1, d.t * 2); x.strokeStyle = 'rgba(0,0,0,.8)'; x.lineWidth = 3; x.strokeText(d.txt, s.x, s.y); x.fillStyle = d.col; x.fillText(d.txt, s.x, s.y); x.globalAlpha = 1; }
  }
  /* ------------------------------ end ------------------------------ */
  end(m) {
    if (this.resultShown) return; this.resultShown = true; this.ended = true;
    const res = m.result; const me = res.players.find((p) => p.id === this.you) || {}; const rw = m.rewards;
    const title = res.reason === 'abandoned' ? 'Match ended' : me.outcome === 'win' ? (this.mode.includes('showdown') ? '#1 VICTORY!' : 'VICTORY!') : me.outcome === 'draw' ? 'DRAW' : me.outcome === 'top' ? `#${me.place} — Nice!` : me.outcome === 'none' ? 'Training complete' : this.mode.includes('showdown') ? `#${me.place}` : 'DEFEAT';
    const meEnt = this.ents.get(this.you); if (meEnt && meEnt.ch && (me.outcome === 'win' || me.outcome === 'top')) meEnt.ch.trigger('victory');
    this.app.audio.play(me.outcome === 'win' || me.outcome === 'top' ? 'win' : 'lose');
    const rows = res.players.slice().sort((p, q) => (p.team === this.team ? -1 : 1) - (q.team === this.team ? -1 : 1) || (p.place || 0) - (q.place || 0)).map((p) => `<tr class="${p.team === this.team ? 'ally' : 'enemy'} ${p.id === this.you ? 'me' : ''}"><td>${esc(p.name)}${p.isBot ? ' <small>AI</small>' : ''}</td><td>${esc((S.BUILTIN_BRAWLERS.find((b) => b.id === p.brawler) || { name: (this.info.get(p.id) || { brawler: { name: p.brawler } }).brawler.name }).name)}</td><td>${p.kills}</td><td>${p.damage}</td><td>${p.place || ''}</td></tr>`).join('');
    const rew = rw ? `<div class="rewards"><span>🏆 ${rw.trophies >= 0 ? '+' : ''}${rw.trophies}</span>${rw.rankPoints ? `<span>🎖 ${rw.rankPoints > 0 ? '+' : ''}${rw.rankPoints} RP</span>` : ''}<span>🪙 +${rw.coins}</span><span>⚡ +${rw.powerPoints}</span><span>🎟 +${rw.passXp} pass XP</span></div>` : this.kind === 'private' ? '<div class="hint">Private match — no trophies</div>' : this.kind === 'offline' ? '<div class="hint">Offline match — log in and play online to earn trophies</div>' : '';
    const e = this.hEls.end; e.innerHTML = `<div class="end-card"><h1 class="${me.outcome === 'win' || me.outcome === 'top' ? 'good' : me.outcome === 'loss' ? 'bad' : ''}">${title}</h1>${rew}<table><tr><th>Player</th><th>Brawler</th><th>KOs</th><th>Damage</th><th>#</th></tr>${rows}</table><div class="btn-row"><button class="btn" id="endAgain">Play again</button><button class="btn alt" id="endLobby">Lobby</button></div></div>`;
    setTimeout(() => { e.classList.remove('hidden'); }, 900);
    e.querySelector('#endLobby').onclick = () => this.app.exitMatch();
    e.querySelector('#endAgain').onclick = () => { this.app.exitMatch(); this.app.playAgain(); };
  }
  leave() { this.transport.send({ t: 'leave_match' }); this.app.exitMatch(); }
  dispose() {
    this.disposed = true; clearInterval(this.inputTimer); this.controls.destroy(); this.app.el.controls.classList.add('hidden'); this.app.el.hud.classList.add('hidden'); this.app.el.hud.innerHTML = '';
    this.octx.clearRect(0, 0, this.overlay.width, this.overlay.height);
    this.scene.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => { if (m.map) m.map.dispose(); m.dispose(); }); });
  }
}
