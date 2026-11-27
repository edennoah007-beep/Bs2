// Gemfall Arena — tile map editor (walls, bushes, water, spawns, breakables, jump pads, objectives, GLB decorations).
import { ModelStore } from './brawler-editor.js';
import { saveDownload } from './multiplayer.js';
const S = window.BrawlSim;
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const TOOLS = [
  ['.', 'Floor', '#e9c98f'], ['#', 'Wall', '#8a5a3c'], ['B', 'Bush', '#3fae4a'], ['~', 'Water', '#3f8ee8'], ['X', 'Crate (breakable)', '#c7883e'],
  ['C', 'Power-cube box', '#5bd16a'], ['J', 'Jump pad', '#ff5ec4'], ['1', 'Team 1 spawn', '#3fa9ff'], ['2', 'Team 2 spawn', '#ff4d6d'], ['P', 'Showdown spawn', '#ffd23d'],
  ['g', 'Gem mine', '#b46bff'], ['b', 'Ball', '#ffffff'], ['O', 'Team 1 goal', '#7cc8ff'], ['o', 'Team 2 goal', '#ff9aa9'], ['S', 'Team 1 safe', '#2e6fd1'], ['s', 'Team 2 safe', '#c92a46'], ['deco', '3D decoration', '#999']
];
const COLOR = Object.fromEntries(TOOLS.map((t) => [t[0], t[2]]));
const SWAP = { '1': '2', '2': '1', S: 's', s: 'S', O: 'o', o: 'O' };

export class MapEditor {
  constructor(app, el) { this.app = app; this.el = el; this.tool = '#'; this.mirror = true; this.map = null; }
  open(map) {
    const base = map || { id: 'map_' + Date.now().toString(36), name: 'My Arena', mode: 'gemgrab', rows: S.MAPS.crystal_canyon.rows.slice(), deco: [] };
    this.map = JSON.parse(JSON.stringify(base)); this.map.deco = this.map.deco || [];
    this.grid = this.map.rows.map((r) => r.split(''));
    this.el.innerHTML = `<div class="ed-wrap"><div class="ed-top"><button class="btn small" data-me="close">← Back</button><b>Map Editor</b>
      <input type="text" id="meName" maxlength="30" value="${esc(this.map.name)}"><select id="meMode">${Object.keys(S.MODES).map((k) => `<option value="${k}" ${k === this.map.mode ? 'selected' : ''}>${S.MODES[k].name}</option>`).join('')}</select>
      <label class="hint"><input type="checkbox" id="meMirror" ${this.mirror ? 'checked' : ''}> Mirror</label></div>
      <div class="me-body"><div class="me-tools">${TOOLS.map((t) => `<button class="tool ${t[0] === this.tool ? 'on' : ''}" data-me="tool" data-t="${t[0]}"><i style="background:${t[2]}"></i>${t[1]}</button>`).join('')}</div>
      <div class="me-canvas"><canvas id="meCanvas"></canvas></div>
      <div class="me-side"><div class="sl"><span>Size</span><input type="number" id="meW" min="9" max="45" value="${this.grid[0].length}"> × <input type="number" id="meH" min="9" max="45" value="${this.grid.length}"><button class="chip" data-me="resize">Apply</button></div>
        <label class="btn small">Upload GLB decoration<input type="file" id="meDeco" accept=".glb" hidden></label><div class="hint" id="meDecoInfo">${this.map.deco.length} decorations. Select "3D decoration" then tap the map to place.</div>
        <div id="meMsg" class="hint"></div>
        <button class="btn" data-me="test">▶ Test play</button><button class="btn" data-me="save">💾 Save on device</button><button class="btn" data-me="share">☁️ Share (get code)</button>
        <div class="sl"><input type="text" id="meCode" placeholder="Map code" maxlength="8"><button class="chip" data-me="loadcode">Load</button></div>
        <button class="btn small" data-me="export">⬇ Export</button><label class="btn small">⬆ Import<input type="file" id="meImport" accept=".json" hidden></label>
        <div class="box"><b>Saved maps</b><div class="mini-list">${this.app.customMaps.map((m) => `<button class="chip" data-me="load" data-id="${esc(m.id)}">${esc(m.name)}</button>`).join('') || '<span class="hint">None yet</span>'}</div>
        <b>Built-in</b><div class="mini-list">${Object.values(S.MAPS).map((m) => `<button class="chip" data-me="builtin" data-id="${m.id}">${esc(m.name)}</button>`).join('')}</div></div></div></div></div>`;
    this.el.classList.add('show');
    this.cv = this.el.querySelector('#meCanvas'); this.ctx = this.cv.getContext('2d');
    this.el.onclick = (e) => this.onClick(e);
    this.el.onchange = (e) => this.onChange(e);
    let painting = false;
    const paint = (e) => { const r = this.cv.getBoundingClientRect(); const c = Math.floor((e.clientX - r.left) / this.cell), rr = Math.floor((e.clientY - r.top) / this.cell); this.paint(c, rr, e.type === 'pointerdown'); };
    this.cv.onpointerdown = (e) => { painting = true; this.cv.setPointerCapture(e.pointerId); paint(e); };
    this.cv.onpointermove = (e) => { if (painting && this.tool !== 'deco') paint(e); };
    this.cv.onpointerup = () => { painting = false; };
    this.ro = new ResizeObserver(() => this.draw()); this.ro.observe(this.el.querySelector('.me-canvas'));
    this.draw();
  }
  close() { if (this.ro) this.ro.disconnect(); this.el.classList.remove('show'); this.el.innerHTML = ''; }
  paint(c, r, first) {
    const H = this.grid.length, W = this.grid[0].length; if (c < 0 || r < 0 || c >= W || r >= H) return;
    if (this.tool === 'deco') { if (!first) return; if (!this.pendingDeco) return this.msg('Upload a GLB decoration first'); this.map.deco.push({ url: this.pendingDeco, x: c + 0.5, y: r + 0.5, scale: 1, rot: 0 }); this.msg('Decoration placed (visual only)'); return this.draw(); }
    const t = this.tool; this.grid[r][c] = t;
    if (this.mirror && this.map.mode !== 'showdown' && this.map.mode !== 'duoshowdown' && this.map.mode !== 'training') this.grid[H - 1 - r][W - 1 - c] = SWAP[t] || t;
    else if (this.mirror && (this.map.mode === 'showdown' || this.map.mode === 'duoshowdown')) { this.grid[H - 1 - r][W - 1 - c] = t; this.grid[r][W - 1 - c] = t; this.grid[H - 1 - r][c] = t; }
    this.draw();
  }
  draw() {
    const box = this.el.querySelector('.me-canvas'); if (!box) return; const H = this.grid.length, W = this.grid[0].length;
    this.cell = Math.max(6, Math.floor(Math.min(box.clientWidth / W, box.clientHeight / H))); this.cv.width = W * this.cell; this.cv.height = H * this.cell;
    const x = this.ctx; const s = this.cell;
    for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) { const ch = this.grid[r][c]; x.fillStyle = (r + c) % 2 ? '#e9c98f' : '#e2bf83'; x.fillRect(c * s, r * s, s, s); if (ch !== '.') { x.fillStyle = COLOR[ch] || '#000'; x.fillRect(c * s + 1, r * s + 1, s - 2, s - 2); if ('12PgbOoSs'.includes(ch)) { x.fillStyle = '#000'; x.font = `bold ${s * 0.6}px sans-serif`; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(ch, c * s + s / 2, r * s + s / 2); } } }
    x.fillStyle = 'rgba(0,0,0,.55)'; for (const d of this.map.deco) { x.beginPath(); x.arc(d.x * s, d.y * s, s * 0.35, 0, 7); x.fill(); }
  }
  current() { this.map.name = this.el.querySelector('#meName').value || 'My Arena'; this.map.mode = this.el.querySelector('#meMode').value; this.map.rows = this.grid.map((r) => r.join('')); return this.map; }
  msg(t) { const m = this.el.querySelector('#meMsg'); if (m) m.textContent = t; }
  validate() { const v = S.validateMap(this.current()); this.msg(v.ok ? '✓ Map is valid' : '✗ ' + v.errors.join('; ')); return v; }
  async onChange(e) {
    const t = e.target;
    if (t.id === 'meMirror') this.mirror = t.checked;
    if (t.id === 'meMode') { this.map.mode = t.value; this.validate(); }
    if (t.id === 'meDeco' && t.files[0]) { const f = t.files[0]; if (f.size > 15 * 1048576) return this.msg('Max 15 MB'); const id = 'deco_' + Date.now().toString(36); await ModelStore.put(id, f); this.pendingDeco = 'idb:' + id; this.tool = 'deco'; this.msg('Decoration ready — tap the map to place it'); for (const b of this.el.querySelectorAll('.tool')) b.classList.toggle('on', b.dataset.t === 'deco'); }
    if (t.id === 'meImport' && t.files[0]) { try { const m = JSON.parse(await t.files[0].text()); this.open(m.map || m); } catch (er) { this.msg('Import failed'); } }
  }
  async onClick(e) {
    const b = e.target.closest('[data-me]'); if (!b) return; const a = b.dataset.me;
    if (a === 'close') return this.close();
    if (a === 'tool') { this.tool = b.dataset.t; for (const x of this.el.querySelectorAll('.tool')) x.classList.toggle('on', x === b); return; }
    if (a === 'resize') { const W = Math.max(9, Math.min(45, +this.el.querySelector('#meW').value | 0)), H = Math.max(9, Math.min(45, +this.el.querySelector('#meH').value | 0)); const g = []; for (let r = 0; r < H; r++) { g.push([]); for (let c = 0; c < W; c++) g[r].push((this.grid[r] && this.grid[r][c]) || '.'); } this.grid = g; return this.draw(); }
    if (a === 'test') { const v = this.validate(); if (!v.ok) return; this.close(); return this.app.startLocal(v.map.mode, { map: v.map, label: v.map.name }); }
    if (a === 'save') { const v = this.validate(); if (!v.ok) return; v.map.id = this.map.id; v.map.deco = this.map.deco; this.app.saveMapLocal(v.map); return this.msg('Saved on this device'); }
    if (a === 'share') {
      const v = this.validate(); if (!v.ok) return; if (!this.app.loggedIn()) return this.msg('Log in to share maps');
      try {
        for (const d of v.map.deco) if (d.url.startsWith('idb:')) { const blob = await ModelStore.get(d.url.slice(4)); if (blob) d.url = (await this.app.net.upload(blob, 'deco.glb')).url; }
        v.map.deco = v.map.deco.filter((d) => d.url.startsWith('/api/'));
        const r = await this.app.net.api('/api/maps', { map: v.map }); this.msg('Shared! Map code: ' + r.code + ' — use it in a private room.'); this.app.saveMapLocal(Object.assign(r.map, { code: r.code }));
      } catch (er) { this.msg(er.message); }
      return;
    }
    if (a === 'loadcode') { try { const r = await this.app.net.api('/api/maps?code=' + encodeURIComponent(this.el.querySelector('#meCode').value.trim().toUpperCase())); this.open(r.map); } catch (er) { this.msg(er.message); } return; }
    if (a === 'export') { const m = this.current(); await saveDownload(m.name.replace(/\W+/g, '_') + '.map.json', new Blob([JSON.stringify({ format: 'gemfall-map-1', map: m })], { type: 'application/json' })); this.msg('Exported'); return; }
    if (a === 'load') { const m = this.app.customMaps.find((x) => x.id === b.dataset.id); if (m) this.open(m); return; }
    if (a === 'builtin') { const m = S.MAPS[b.dataset.id]; this.open({ id: 'map_' + Date.now().toString(36), name: m.name + ' (copy)', mode: m.mode, rows: m.rows.slice(), deco: [] }); }
  }
}
