/* Gemfall Arena — shared, deterministic game simulation.
 * The SAME file runs on the server (authoritative online matches) and in the
 * browser (offline training / bot matches). All damage, healing, scoring and
 * win conditions are decided here, never by the client renderer.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BrawlSim = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const TICK = 1 / 20;
  const PI = Math.PI;
  const T = { FLOOR: 0, WALL: 1, BUSH: 2, WATER: 3, BOX: 4, JUMP: 5, CUBEBOX: 6, SAFE: 7, GOAL0: 8, GOAL1: 9 };
  const CHAR2T = { '.': 0, '#': 1, B: 2, '~': 3, X: 4, J: 5, C: 6, S: 7, s: 7, O: 8, o: 9 };
  const T2CHAR = ['.', '#', 'B', '~', 'X', 'J', 'C', 'S', 'O', 'o'];
  const MARKERS = '12PgbSs';

  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const r2 = (v) => Math.round(v * 100) / 100;
  const num = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);

  function rng(seed) {
    let a = seed >>> 0 || 1;
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /* ------------------------------------------------------------------ */
  /* Ability effect specs: drive the visual ability editor + validation  */
  /* ------------------------------------------------------------------ */
  // param: [min, max, default, step] or {choices:[..], def}
  const EFFECT_SPECS = {
    projectile: { label: 'Projectile', icon: '🔹', params: { damage: [100, 5000, 1000, 50], count: [1, 10, 1, 1], spread: [0, 90, 0, 1], speed: [3, 25, 12, 0.5], range: [1, 14, 7, 0.5], radius: [0.1, 1.2, 0.25, 0.05], pierce: [0, 1, 0, 1], stun: [0, 2, 0, 0.1], slow: [0, 3, 0, 0.1], knock: [0, 4, 0, 0.1], explode: [0, 3, 0, 0.1] } },
    area: { label: 'Area attack', icon: '💥', params: { at: { choices: ['aim', 'self'], def: 'aim' }, castRange: [0, 12, 6, 0.5], damage: [0, 4000, 800, 50], heal: [0, 3000, 0, 50], radius: [0.5, 5, 1.8, 0.1], duration: [0, 8, 0, 0.5], stun: [0, 2, 0, 0.1], slow: [0, 3, 0, 0.1] } },
    dash: { label: 'Dash', icon: '💨', params: { distance: [1, 10, 4, 0.5], damage: [0, 4000, 600, 50], radius: [0.5, 2.5, 1, 0.1], knock: [0, 4, 1, 0.1] } },
    teleport: { label: 'Teleport', icon: '🌀', params: { distance: [1, 12, 6, 0.5] } },
    heal: { label: 'Healing', icon: '💚', params: { amount: [100, 5000, 1500, 50], radius: [0, 5, 0, 0.5] } },
    shield: { label: 'Shield', icon: '🛡️', params: { amount: [100, 6000, 1500, 50], duration: [0.5, 8, 3, 0.5] } },
    summon: { label: 'Summon bot', icon: '🤖', params: { kind: { choices: ['turret', 'minion'], def: 'turret' }, hp: [500, 6000, 2500, 100], damage: [100, 1500, 350, 25], duration: [3, 20, 10, 1], count: [1, 3, 1, 1] } },
    transform: { label: 'Transformation', icon: '✨', params: { duration: [1, 12, 6, 0.5], damageMult: [1, 2.5, 1.4, 0.05], speedMult: [0.5, 2, 1.1, 0.05], sizeMult: [0.5, 2.5, 1.4, 0.05], hpBonus: [0, 5000, 1500, 100] } },
    speed: { label: 'Speed boost', icon: '⚡', params: { mult: [1, 2.5, 1.5, 0.05], duration: [0.5, 8, 3, 0.5] } },
    stun: { label: 'Stun', icon: '💫', params: { at: { choices: ['aim', 'self'], def: 'aim' }, castRange: [0, 12, 6, 0.5], radius: [0.5, 4, 1.5, 0.1], duration: [0.2, 3, 1, 0.1], damage: [0, 3000, 500, 50] } }
  };
  const PASSIVES = {
    none: { label: 'None', range: [0, 0] },
    regen: { label: 'Fast regeneration (+% max HP/s)', range: [0, 15] },
    thorns: { label: 'Thorns (% damage reflected)', range: [0, 40] },
    lifesteal: { label: 'Lifesteal (% of damage dealt)', range: [0, 40] },
    bushSpeed: { label: 'Bush speed (+% speed in bushes)', range: [0, 50] },
    lowHpDamage: { label: 'Rage (+% damage under 50% HP)', range: [0, 50] },
    armor: { label: 'Armor (% damage reduction)', range: [0, 30] }
  };
  const RARITIES = ['Common', 'Rare', 'Super Rare', 'Epic', 'Mythic', 'Legendary', 'Custom'];
  const STAT_SPECS = { hp: [1000, 12000, 4000, 100], speed: [1.5, 4.5, 2.6, 0.05], reload: [0.4, 4, 1.5, 0.05], ammo: [1, 6, 3, 1], superCost: [1000, 8000, 3200, 100] };

  function effectDefaults(type) {
    const sp = EFFECT_SPECS[type]; const e = { type };
    for (const k in sp.params) { const v = sp.params[k]; e[k] = Array.isArray(v) ? v[2] : v.def; }
    return e;
  }
  function sanitizeEffect(e) {
    if (!e || !EFFECT_SPECS[e.type]) return null;
    const sp = EFFECT_SPECS[e.type].params; const out = { type: e.type };
    for (const k in sp) {
      const s = sp[k];
      if (Array.isArray(s)) out[k] = clamp(num(Number(e[k]), s[2]), s[0], s[1]);
      else out[k] = s.choices.indexOf(e[k]) >= 0 ? e[k] : s.def;
    }
    if (out.count !== undefined) out.count = Math.round(out.count);
    if (out.pierce !== undefined) out.pierce = out.pierce >= 0.5 ? 1 : 0;
    return out;
  }
  const sanEffects = (list, max) => (Array.isArray(list) ? list : []).slice(0, max).map(sanitizeEffect).filter(Boolean);
  const str = (v, d, n) => (typeof v === 'string' ? v : d).replace(/[<>]/g, '').slice(0, n);

  /* --------------------------- Built-in brawlers ----------------------- */
  // All characters are original designs for Gemfall Arena.
  const P = (o) => Object.assign(effectDefaults('projectile'), o);
  const BUILTIN_BRAWLERS = [
    { id: 'volt', name: 'Volt', rarity: 'Common', role: 'Blaster', color: '#3fa9ff', look: { body: 'round', hat: 'antenna', weapon: 'blaster' },
      stats: { hp: 3800, speed: 2.7, reload: 1.4, ammo: 3, superCost: 3000 },
      attack: [P({ damage: 1050, speed: 15, range: 8, radius: 0.22 })],
      super: [P({ damage: 520, count: 7, spread: 40, speed: 14, range: 8, radius: 0.25, knock: 1 })],
      gadget: { uses: 3, cooldown: 6, effects: [effectDefaults('speed')] },
      passive: { type: 'none', value: 0 }, hyper: { duration: 5, speedMult: 1.25, damageMult: 1.25, superBoost: 1.3 } },
    { id: 'brick', name: 'Brick', rarity: 'Rare', role: 'Tank', color: '#ff8a3d', look: { body: 'block', hat: 'helmet', weapon: 'fists' },
      stats: { hp: 6400, speed: 2.6, reload: 1.6, ammo: 3, superCost: 3200 },
      attack: [P({ damage: 380, count: 5, spread: 30, speed: 11, range: 4.5, radius: 0.25 })],
      super: [Object.assign(effectDefaults('dash'), { distance: 5, damage: 1400, radius: 1.3, knock: 2.5 })],
      gadget: { uses: 3, cooldown: 8, effects: [Object.assign(effectDefaults('shield'), { amount: 1800, duration: 3 })] },
      passive: { type: 'armor', value: 10 }, hyper: { duration: 5, speedMult: 1.25, damageMult: 1.25, superBoost: 1.3 } },
    { id: 'lumi', name: 'Lumi', rarity: 'Super Rare', role: 'Healer', color: '#7dff9b', look: { body: 'round', hat: 'halo', weapon: 'wand' },
      stats: { hp: 3600, speed: 2.6, reload: 1.5, ammo: 3, superCost: 2800 },
      attack: [P({ damage: 900, speed: 11, range: 7.5, radius: 0.35, pierce: 1 })],
      super: [Object.assign(effectDefaults('area'), { at: 'aim', castRange: 7, damage: 0, heal: 700, radius: 2.6, duration: 4 })],
      gadget: { uses: 3, cooldown: 8, effects: [Object.assign(effectDefaults('heal'), { amount: 1500, radius: 3 })] },
      passive: { type: 'regen', value: 6 }, hyper: { duration: 5, speedMult: 1.25, damageMult: 1.25, superBoost: 1.3 } },
    { id: 'shade', name: 'Shade', rarity: 'Epic', role: 'Assassin', color: '#a35cff', look: { body: 'slim', hat: 'hood', weapon: 'blades' },
      stats: { hp: 3500, speed: 3.0, reload: 1.1, ammo: 3, superCost: 2600 },
      attack: [P({ damage: 950, count: 2, spread: 22, speed: 16, range: 2.8, radius: 0.4 })],
      super: [Object.assign(effectDefaults('teleport'), { distance: 7 }), Object.assign(effectDefaults('area'), { at: 'self', damage: 1500, radius: 1.6, duration: 0 })],
      gadget: { uses: 3, cooldown: 6, effects: [Object.assign(effectDefaults('speed'), { mult: 1.6, duration: 2.5 })] },
      passive: { type: 'bushSpeed', value: 25 }, hyper: { duration: 5, speedMult: 1.3, damageMult: 1.25, superBoost: 1.3 } },
    { id: 'frost', name: 'Frost', rarity: 'Mythic', role: 'Controller', color: '#9ef0ff', look: { body: 'round', hat: 'crown', weapon: 'staff' },
      stats: { hp: 3700, speed: 2.6, reload: 1.6, ammo: 3, superCost: 3000 },
      attack: [P({ damage: 900, speed: 12, range: 7.5, radius: 0.3, slow: 0.8 })],
      super: [Object.assign(effectDefaults('stun'), { at: 'aim', castRange: 7, radius: 2.2, duration: 1.5, damage: 1100 })],
      gadget: { uses: 3, cooldown: 8, effects: [Object.assign(effectDefaults('area'), { at: 'self', damage: 300, radius: 2.5, slow: 2, duration: 0 })] },
      passive: { type: 'none', value: 0 }, hyper: { duration: 5, speedMult: 1.25, damageMult: 1.25, superBoost: 1.3 } },
    { id: 'gizmo', name: 'Gizmo', rarity: 'Epic', role: 'Summoner', color: '#ffd23d', look: { body: 'block', hat: 'goggles', weapon: 'wrench' },
      stats: { hp: 3900, speed: 2.6, reload: 1.3, ammo: 3, superCost: 3000 },
      attack: [P({ damage: 640, count: 2, spread: 10, speed: 13, range: 7, radius: 0.22 })],
      super: [Object.assign(effectDefaults('summon'), { kind: 'turret', hp: 3000, damage: 380, duration: 12, count: 1 })],
      gadget: { uses: 3, cooldown: 10, effects: [Object.assign(effectDefaults('summon'), { kind: 'minion', hp: 1500, damage: 400, duration: 8, count: 2 })] },
      passive: { type: 'none', value: 0 }, hyper: { duration: 5, speedMult: 1.25, damageMult: 1.25, superBoost: 1.3 } },
    { id: 'titan', name: 'Titan', rarity: 'Legendary', role: 'Bruiser', color: '#ff4d6d', look: { body: 'block', hat: 'horns', weapon: 'hammer' },
      stats: { hp: 5200, speed: 2.6, reload: 1.7, ammo: 3, superCost: 3400 },
      attack: [Object.assign(effectDefaults('area'), { at: 'aim', castRange: 2.2, damage: 1300, radius: 1.5, duration: 0 })],
      super: [Object.assign(effectDefaults('transform'), { duration: 7, damageMult: 1.5, speedMult: 1.15, sizeMult: 1.5, hpBonus: 2000 })],
      gadget: { uses: 3, cooldown: 8, effects: [Object.assign(effectDefaults('stun'), { at: 'self', radius: 2, duration: 0.8, damage: 400 })] },
      passive: { type: 'lowHpDamage', value: 20 }, hyper: { duration: 5, speedMult: 1.25, damageMult: 1.25, superBoost: 1.3 } },
    { id: 'comet', name: 'Comet', rarity: 'Legendary', role: 'Sniper', color: '#ffe8a3', look: { body: 'slim', hat: 'visor', weapon: 'rifle' },
      stats: { hp: 3000, speed: 2.6, reload: 2.0, ammo: 3, superCost: 3000 },
      attack: [P({ damage: 1650, speed: 20, range: 10.5, radius: 0.2, pierce: 1 })],
      super: [P({ damage: 2400, speed: 16, range: 10.5, radius: 0.4, explode: 2 })],
      gadget: { uses: 3, cooldown: 7, effects: [Object.assign(effectDefaults('dash'), { distance: 4, damage: 0, radius: 0.5, knock: 0 })] },
      passive: { type: 'none', value: 0 }, hyper: { duration: 5, speedMult: 1.25, damageMult: 1.25, superBoost: 1.3 } }
  ];

  function defaultBrawlerTemplate() {
    const b = JSON.parse(JSON.stringify(BUILTIN_BRAWLERS[0]));
    b.id = 'custom_' + Math.random().toString(36).slice(2, 10); b.name = 'My Brawler'; b.rarity = 'Custom'; b.custom = true;
    b.model = { type: 'builtin', url: '', format: '', scale: 1, rotY: 0, texture: '', autoAnimate: true, clips: {}, animStyle: { bounce: 1, swing: 1, speed: 1 } };
    b.sounds = {};
    return b;
  }

  /* ------------------------------ Validation --------------------------- */
  function effectValue(e) {
    switch (e.type) {
      case 'projectile': return e.damage * Math.pow(e.count, 0.85) * (1 + e.pierce * 0.3) * (1 + e.stun * 0.6 + e.slow * 0.15 + e.knock * 0.05 + e.explode * 0.35) * Math.pow(e.range / 7, 0.5) * (0.8 + e.radius * 0.6);
      case 'area': return (e.damage + e.heal * 0.7) * (1 + e.duration * 0.7) * Math.pow(e.radius / 1.5, 0.7) * (1 + e.stun * 0.6 + e.slow * 0.15);
      case 'dash': return 600 + e.damage * Math.pow(e.radius, 0.5) + e.distance * 80;
      case 'teleport': return 500 + e.distance * 90;
      case 'heal': return e.amount * (e.radius > 0 ? 1.3 : 0.9);
      case 'shield': return e.amount * 0.8 * Math.min(1, e.duration / 3) + 200;
      case 'summon': return (e.hp * 0.3 + e.damage * 3 * e.duration) * e.count * 0.5;
      case 'transform': return e.duration * 250 * (e.damageMult + e.speedMult - 1) + e.hpBonus * 0.6;
      case 'speed': return (e.mult - 1) * e.duration * 900;
      case 'stun': return (e.damage + e.duration * 1100) * Math.pow(e.radius / 1.5, 0.7);
    }
    return 0;
  }
  const listValue = (l) => l.reduce((s, e) => s + effectValue(e), 0);

  function validateBrawler(def) {
    const errors = [];
    if (!def || typeof def !== 'object') return { ok: false, errors: ['Not a brawler object'], score: 0, balanced: false };
    const b = {};
    b.id = str(def.id, 'custom_' + Math.random().toString(36).slice(2, 10), 48).replace(/[^\w-]/g, '');
    b.name = str(def.name, 'Custom', 24).trim() || 'Custom';
    b.rarity = RARITIES.indexOf(def.rarity) >= 0 ? def.rarity : 'Custom';
    b.role = str(def.role, 'Custom', 20);
    b.color = /^#[0-9a-f]{6}$/i.test(def.color) ? def.color : '#cccccc';
    const lk = def.look || {};
    b.look = { body: str(lk.body, 'round', 12), hat: str(lk.hat, 'none', 12), weapon: str(lk.weapon, 'blaster', 12) };
    const s = def.stats || {}; b.stats = {};
    for (const k in STAT_SPECS) { const sp = STAT_SPECS[k]; b.stats[k] = clamp(num(Number(s[k]), sp[2]), sp[0], sp[1]); }
    b.stats.ammo = Math.round(b.stats.ammo);
    b.attack = sanEffects(def.attack, 4); if (!b.attack.length) { errors.push('Attack needs at least one effect'); b.attack = [effectDefaults('projectile')]; }
    b.super = sanEffects(def.super, 5); if (!b.super.length) b.super = [effectDefaults('projectile')];
    const g = def.gadget || {};
    b.gadget = { uses: clamp(Math.round(num(Number(g.uses), 3)), 0, 5), cooldown: clamp(num(Number(g.cooldown), 6), 2, 30), effects: sanEffects(g.effects, 4) };
    const pa = def.passive || {}; const pt = PASSIVES[pa.type] ? pa.type : 'none';
    b.passive = { type: pt, value: clamp(num(Number(pa.value), 0), PASSIVES[pt].range[0], PASSIVES[pt].range[1]) };
    const h = def.hyper || {};
    b.hyper = { duration: clamp(num(Number(h.duration), 5), 1, 10), speedMult: clamp(num(Number(h.speedMult), 1.25), 1, 2), damageMult: clamp(num(Number(h.damageMult), 1.25), 1, 2), superBoost: clamp(num(Number(h.superBoost), 1.3), 1, 2) };
    const m = def.model || {};
    b.model = { type: m.type === 'custom' ? 'custom' : 'builtin', url: str(m.url, '', 300), format: str(m.format, '', 6), texture: str(m.texture, '', 300),
      scale: clamp(num(Number(m.scale), 1), 0.1, 5), rotY: clamp(num(Number(m.rotY), 0), -360, 360), autoAnimate: m.autoAnimate !== false,
      clips: {}, animStyle: { bounce: clamp(num(Number((m.animStyle || {}).bounce), 1), 0, 3), swing: clamp(num(Number((m.animStyle || {}).swing), 1), 0, 3), speed: clamp(num(Number((m.animStyle || {}).speed), 1), 0.3, 3) } };
    if (m.clips && typeof m.clips === 'object') for (const k of ['idle', 'run', 'attack', 'super', 'victory', 'hit']) if (typeof m.clips[k] === 'string') b.model.clips[k] = m.clips[k].slice(0, 64);
    if (b.model.url && !/^(\/api\/models\/[\w-]+|https:\/\/[^\s"'<>]+|blob:[^\s"'<>]+|idb:[\w-]+)$/.test(b.model.url)) { errors.push('Model URL not allowed'); b.model.url = ''; b.model.type = 'builtin'; }
    b.sounds = {};
    const snd = def.sounds || {};
    for (const k of ['attack', 'super', 'hit', 'death', 'gadget']) if (typeof snd[k] === 'string' && /^(data:audio\/[\w.+-]+;base64,[A-Za-z0-9+/=]+|\/api\/models\/[\w-]+)$/.test(snd[k]) && snd[k].length < 700000) b.sounds[k] = snd[k];
    b.custom = !!def.custom;
    // ---- power score ----
    const st = b.stats;
    const hpS = st.hp / 4000, spS = Math.pow(st.speed / 2.6, 1.6);
    const atkS = (listValue(b.attack) / st.reload) * Math.pow(st.ammo / 3, 0.35) / 750;
    const supS = listValue(b.super) * (3000 / st.superCost) / 3500;
    const gadS = b.gadget.uses ? listValue(b.gadget.effects) * Math.sqrt(b.gadget.uses / 3) * (6 / b.gadget.cooldown) / 1500 : 0;
    const pasS = b.passive.value / 15;
    const hypS = (b.hyper.duration / 5) * (b.hyper.speedMult + b.hyper.damageMult + b.hyper.superBoost - 2) / 1.8;
    const score = Math.round(100 * (0.32 * hpS * atkS + 0.18 * hpS + 0.2 * spS + 0.14 * supS + 0.06 * gadS + 0.05 * pasS + 0.05 * hypS));
    const balanced = score <= 135 && errors.length === 0;
    return { ok: errors.length === 0, errors, score, balanced, brawler: b };
  }

  /* -------------------------------- Maps ------------------------------- */
  const SWAP = { '1': '2', '2': '1', S: 's', s: 'S', O: 'o', o: 'O' };
  function mirror(top, mid) {
    const w = mid.length;
    const fix = (r) => (r + '.'.repeat(w)).slice(0, w);
    const t = top.map(fix);
    const bottom = t.slice().reverse().map((r) => r.split('').reverse().map((c) => SWAP[c] || c).join(''));
    return t.concat([fix(mid)], bottom);
  }
  function genShowdown(seed, n) {
    const R = rng(seed); const h = 16; const q = [];
    for (let r = 0; r < h; r++) { const row = []; for (let c = 0; c < h; c++) row.push('.'); q.push(row); }
    const blob = (ch, cnt, sz) => { for (let i = 0; i < cnt; i++) { let c = 1 + Math.floor(R() * (h - 3)), r = 1 + Math.floor(R() * (h - 3)); for (let k = 0; k < sz; k++) { q[r][c] = ch; if (R() < 0.5) c = clamp(c + (R() < 0.5 ? -1 : 1), 0, h - 1); else r = clamp(r + (R() < 0.5 ? -1 : 1), 0, h - 1); } } };
    blob('B', 7, 6); blob('#', 6, 4); blob('~', 2, 5);
    for (let i = 0; i < 6; i++) q[2 + Math.floor(R() * 12)][2 + Math.floor(R() * 12)] = 'C';
    q[h - 3][h - 3] = 'J';
    const full = [];
    for (let r = 0; r < h * 2 - 1; r++) { const rr = r < h ? r : 2 * h - 2 - r; let row = ''; for (let c = 0; c < h * 2 - 1; c++) { const cc = c < h ? c : 2 * h - 2 - c; row += q[rr][cc]; } full.push(row.split('')); }
    const W = h * 2 - 1, mid = (W - 1) / 2;
    for (let i = 0; i < n; i++) { const a = (i / n) * PI * 2; const c = Math.round(mid + Math.cos(a) * (mid - 2)), r = Math.round(mid + Math.sin(a) * (mid - 2)); for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) full[r + dr][c + dc] = '.'; full[r][c] = 'P'; }
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) full[mid + dr][mid + dc] = dr || dc ? 'C' : '.';
    return full.map((r) => r.join(''));
  }

  const MAPS = {
    crystal_canyon: { id: 'crystal_canyon', name: 'Crystal Canyon', mode: 'gemgrab', rows: mirror([
      'BBB......222......BBB', 'BB.................BB', 'B....##.......##....B', '.....##..XXX..##.....', '.....................',
      '~~~....BBB.BBB....~~~', '~~~....BBB.BBB....~~~', '......#.......#......', '..J...#..###..#...J..', 'BB.................BB',
      'BBB...XX.....XX...BBB', '......#.......#......', '...#.....BBB.....#...', '...#....BBBBB....#...', '.........B.B.........'],
      '###.......g.......###') },
    sunset_pitch: { id: 'sunset_pitch', name: 'Sunset Pitch', mode: 'brawlball', rows: mirror([
      '#######ooooooo#######', 'BB.....#.....#.....BB', 'BB.......222.......BB', '....##.........##....', '....##..XXXXX..##....',
      '.....................', 'BBB...~~~...~~~...BBB', 'BBB...............BBB', '......#..B.B..#......', '..XX..#..BBB..#..XX..',
      '.....................', 'BB....###...###....BB'], '..........b..........') },
    vault_rush: { id: 'vault_rush', name: 'Vault Rush', mode: 'heist', rows: mirror([
      'BB........s........BB', 'BB....###...###....BB', '.........222.........', '...XX...........XX...', '.....................',
      '~~...##.......##...~~', '~~...##..BBB..##...~~', '.........BBB.........', 'BBB....#.....#....BBB', 'BBB....#..J..#....BBB',
      '.....................', '..###...XXXXX...###..'], '.....................') },
    cactus_ring: { id: 'cactus_ring', name: 'Cactus Ring', mode: 'knockout', rows: mirror([
      'BB......222......BB', 'BB...............BB', '....##.......##....', '....##..BBB..##....', '........BBB........',
      '~~~.............~~~', '...XX...###...XX...', '...................', 'BB.....#...#.....BB', 'BBB...#.....#...BBB'],
      '......J.....J......') },
    wild_wastes: { id: 'wild_wastes', name: 'Wild Wastes', mode: 'showdown', rows: genShowdown(7, 10) },
    training_yard: { id: 'training_yard', name: 'Training Yard', mode: 'training', rows: [
      '.....................', '....2.....2.....2....', '.....................', '..###...........###..', '..#...............#..',
      '.....................', '....BBB.......XXX....', '....BBB.......XXX....', '.....................', '~~~~~.....J.....~~~~~',
      '.....................', '..#......###......#..', '..#...............#..', '.......BB...BB.......', '.....................',
      '..........1..........', '.....................'] }
  };

  const MODES = {
    gemgrab: { name: 'Gem Grab', teams: 2, size: 3, time: 150, respawn: 3, map: 'crystal_canyon' },
    showdown: { name: 'Solo Showdown', teams: 10, size: 1, time: 240, respawn: 0, map: 'wild_wastes' },
    duoshowdown: { name: 'Duo Showdown', teams: 5, size: 2, time: 240, respawn: 10, map: 'wild_wastes' },
    brawlball: { name: 'Brawl Ball', teams: 2, size: 3, time: 150, respawn: 3, map: 'sunset_pitch' },
    knockout: { name: 'Knockout', teams: 2, size: 3, time: 300, respawn: 0, map: 'cactus_ring' },
    heist: { name: 'Heist', teams: 2, size: 3, time: 150, respawn: 3, map: 'vault_rush' },
    training: { name: 'Training Arena', teams: 2, size: 3, time: 0, respawn: 2, map: 'training_yard' }
  };

  function validateMap(m) {
    const errors = [];
    if (!m || !Array.isArray(m.rows)) return { ok: false, errors: ['No rows'] };
    const h = clamp(m.rows.length, 0, 60); const w = clamp(Math.max(...m.rows.map((r) => String(r).length)), 0, 60);
    if (h < 9 || w < 9) errors.push('Map must be at least 9×9');
    const rows = m.rows.slice(0, 60).map((r) => (String(r).replace(/[^.#B~XJCSsOo12Pgb]/g, '.') + '.'.repeat(w)).slice(0, w));
    const mode = MODES[m.mode] ? m.mode : 'gemgrab';
    const all = rows.join('');
    const cnt = (ch) => all.split(ch).length - 1;
    if (mode === 'showdown' || mode === 'duoshowdown') { if (cnt('P') < 2) errors.push('Showdown needs at least 2 P spawns'); }
    else if (mode !== 'training' && (cnt('1') < 1 || cnt('2') < 1)) errors.push('Need spawns for team 1 and team 2');
    if (mode === 'training' && cnt('1') < 1) errors.push('Need a player spawn (1)');
    if (mode === 'gemgrab' && cnt('g') < 1) errors.push('Gem Grab needs a gem mine (g)');
    if (mode === 'brawlball' && (cnt('b') < 1 || cnt('o') < 1 || cnt('O') < 1)) errors.push('Brawl Ball needs a ball (b) and both goals (O, o)');
    if (mode === 'heist' && (cnt('S') < 1 || cnt('s') < 1)) errors.push('Heist needs both safes (S, s)');
    const deco = Array.isArray(m.deco) ? m.deco.slice(0, 20).map((d) => ({ url: str(d.url, '', 300), x: clamp(num(+d.x, 0), 0, w), y: clamp(num(+d.y, 0), 0, h), scale: clamp(num(+d.scale, 1), 0.1, 10), rot: num(+d.rot, 0) })).filter((d) => /^(\/api\/models\/[\w-]+|idb:[\w-]+)$/.test(d.url)) : [];
    return { ok: errors.length === 0, errors, map: { id: str(m.id, 'map_' + Date.now().toString(36), 40).replace(/[^\w-]/g, ''), name: str(m.name, 'Custom map', 30), mode, rows, deco, custom: true } };
  }

  /* ----------------------------- Grid helpers -------------------------- */
  function parseMap(map) {
    const rows = map.rows; const h = rows.length, w = rows[0].length;
    const grid = new Uint8Array(w * h); const markers = { '1': [], '2': [], P: [], g: [], b: [], S: [], s: [] };
    for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
      const ch = rows[r][c] || '.';
      if (MARKERS.indexOf(ch) >= 0) { markers[ch].push({ x: c + 0.5, y: r + 0.5 }); grid[r * w + c] = ch === 'S' || ch === 's' ? T.SAFE : T.FLOOR; }
      else grid[r * w + c] = CHAR2T[ch] !== undefined ? CHAR2T[ch] : 0;
    }
    return { w, h, grid, markers };
  }
  const tileAt = (st, c, r) => (c < 0 || r < 0 || c >= st.w || r >= st.h ? T.WALL : st.grid[r * st.w + c]);
  const blocksMove = (t) => t === T.WALL || t === T.WATER || t === T.BOX || t === T.CUBEBOX || t === T.SAFE;
  const blocksShot = (t) => t === T.WALL || t === T.BOX || t === T.CUBEBOX || t === T.SAFE;
  const walkable = (st, c, r) => !blocksMove(tileAt(st, c, r));

  function resolveCircle(st, e, rad) {
    if (e.x < rad) e.x = rad; if (e.y < rad) e.y = rad;
    if (e.x > st.w - rad) e.x = st.w - rad; if (e.y > st.h - rad) e.y = st.h - rad;
    const c0 = Math.floor(e.x - rad), c1 = Math.floor(e.x + rad), q0 = Math.floor(e.y - rad), q1 = Math.floor(e.y + rad);
    for (let r = q0; r <= q1; r++) for (let c = c0; c <= c1; c++) {
      if (!blocksMove(tileAt(st, c, r))) continue;
      const nx = clamp(e.x, c, c + 1), ny = clamp(e.y, r, r + 1);
      const dx = e.x - nx, dy = e.y - ny, d2 = dx * dx + dy * dy;
      if (d2 < rad * rad) {
        if (d2 > 1e-8) { const d = Math.sqrt(d2); e.x += (dx / d) * (rad - d); e.y += (dy / d) * (rad - d); }
        else { const l = e.x - c, rr = c + 1 - e.x, t = e.y - r, b = r + 1 - e.y; const m = Math.min(l, rr, t, b);
          if (m === l) e.x = c - rad; else if (m === rr) e.x = c + 1 + rad; else if (m === t) e.y = r - rad; else e.y = r + 1 + rad; }
      }
    }
  }
  function moveCircle(st, e, dx, dy, rad) {
    const dist = Math.hypot(dx, dy); const n = Math.max(1, Math.ceil(dist / 0.2));
    for (let i = 0; i < n; i++) { e.x += dx / n; e.y += dy / n; resolveCircle(st, e, rad); }
  }
  function lineOfSight(st, x0, y0, x1, y1) {
    const d = Math.hypot(x1 - x0, y1 - y0); const n = Math.ceil(d / 0.25);
    for (let i = 1; i < n; i++) { const t = i / n; if (blocksShot(tileAt(st, Math.floor(x0 + (x1 - x0) * t), Math.floor(y0 + (y1 - y0) * t)))) return false; }
    return true;
  }
  function nearestWalkable(st, x, y) {
    const c0 = Math.floor(x), r0 = Math.floor(y);
    for (let rad = 0; rad < 8; rad++) for (let dr = -rad; dr <= rad; dr++) for (let dc = -rad; dc <= rad; dc++) {
      if (Math.max(Math.abs(dr), Math.abs(dc)) !== rad) continue;
      if (walkable(st, c0 + dc, r0 + dr)) return { x: c0 + dc + 0.5, y: r0 + dr + 0.5 };
    }
    return { x, y };
  }

  /* ------------------------------ A* path ------------------------------ */
  function findPath(st, sx, sy, tx, ty) {
    const w = st.w, h = st.h; const s = Math.floor(sy) * w + Math.floor(sx);
    let goal = nearestWalkable(st, tx, ty); const g = Math.floor(goal.y) * w + Math.floor(goal.x);
    if (s === g) return [goal];
    const gs = new Float32Array(w * h).fill(1e9), from = new Int32Array(w * h).fill(-1), closed = new Uint8Array(w * h);
    const heap = []; const push = (n, f) => { heap.push([f, n]); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
    const pop = () => { const top = heap[0]; const last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top[1]; };
    const gx = g % w, gy = (g / w) | 0; const hf = (n) => { const dx = Math.abs((n % w) - gx), dy = Math.abs(((n / w) | 0) - gy); return dx + dy - 0.6 * Math.min(dx, dy); };
    gs[s] = 0; push(s, hf(s)); let iter = 0;
    while (heap.length && iter++ < 4000) {
      const n = pop(); if (closed[n]) continue; closed[n] = 1; if (n === g) break;
      const cx = n % w, cy = (n / w) | 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue; const nx = cx + dx, ny = cy + dy;
        if (!walkable(st, nx, ny)) continue;
        if (dx && dy && (!walkable(st, cx + dx, cy) || !walkable(st, cx, cy + dy))) continue;
        const m = ny * w + nx; const t = tileAt(st, nx, ny);
        const cost = gs[n] + (dx && dy ? 1.414 : 1) + (t === T.BUSH ? 0.1 : 0);
        if (cost < gs[m]) { gs[m] = cost; from[m] = n; push(m, cost + hf(m)); }
      }
    }
    if (from[g] < 0) return null;
    const path = []; let n = g; while (n !== s && n >= 0) { path.push({ x: (n % w) + 0.5, y: ((n / w) | 0) + 0.5 }); n = from[n]; }
    path.reverse(); return path;
  }

  /* ---------------------------- Match creation ------------------------- */
  const BOT_DIFF = {
    easy: { react: 0.6, aimErr: 0.45, dodge: 0.1, lead: 0, keepAmmo: 0, fireChance: 0.5 },
    normal: { react: 0.35, aimErr: 0.22, dodge: 0.35, lead: 0.5, keepAmmo: 0, fireChance: 0.75 },
    hard: { react: 0.2, aimErr: 0.1, dodge: 0.65, lead: 0.85, keepAmmo: 0, fireChance: 0.9 },
    expert: { react: 0.1, aimErr: 0.04, dodge: 0.9, lead: 1, keepAmmo: 1, fireChance: 1 }
  };

  function createMatch(opts) {
    const mode = MODES[opts.mode] ? opts.mode : 'training';
    const md = MODES[mode];
    const map = opts.map && opts.map.rows ? opts.map : MAPS[md.map];
    const pm = parseMap(map);
    const st = { mode, md, map: { id: map.id, name: map.name, rows: map.rows, deco: map.deco || [] }, w: pm.w, h: pm.h, grid: pm.grid, markers: pm.markers,
      tileHp: {}, time: 0, tick: 0, players: [], projectiles: [], areas: [], pickups: [], events: [], nextId: 1, R: rng(opts.seed || 12345),
      over: false, result: null, maxTime: md.time, score: [0, 0], countdown: null, gemTimer: 2, ball: null, safes: [], gas: null,
      round: 1, roundWins: [0, 0], pause: 0, elimOrder: [], teams: md.teams, opts: opts.options || {} };
    if (mode === 'brawlball' && pm.markers.b.length) { const b = pm.markers.b[0]; st.ball = { x: b.x, y: b.y, vx: 0, vy: 0, carrier: null, lastKicker: null, kickT: 0, hx: b.x, hy: b.y }; }
    if (mode === 'heist') { for (const m of pm.markers.S) st.safes.push({ team: 0, x: m.x, y: m.y, hp: 80000, maxHp: 80000 }); for (const m of pm.markers.s) st.safes.push({ team: 1, x: m.x, y: m.y, hp: 80000, maxHp: 80000 }); }
    if (mode === 'showdown' || mode === 'duoshowdown' || mode === 'knockout') st.gas = { start: mode === 'knockout' ? 45 : 25, end: mode === 'knockout' ? 75 : 150, inset: 0 };
    { const cx = pm.w / 2, cy = pm.h / 2; pm.markers.P.sort((u, v) => Math.atan2(u.y - cy, u.x - cx) - Math.atan2(v.y - cy, v.x - cx)); }
    const counters = {};
    for (const info of opts.players) {
      let team = info.team | 0;
      if (mode === 'showdown') team = st.players.filter((p) => !p.summon).length;
      if (mode === 'duoshowdown') team = Math.floor(st.players.filter((p) => !p.summon).length / 2);
      const p = makePlayer(st, info, team);
      const sp = spawnFor(st, p, counters); p.x = p.spawnX = sp.x; p.y = p.spawnY = sp.y;
      st.players.push(p);
    }
    return st;
  }
  function spawnFor(st, p, counters) {
    const m = st.markers; let list;
    if (st.mode === 'showdown' || st.mode === 'duoshowdown') list = m.P.length ? m.P : m['1'];
    else list = p.team === 0 ? m['1'] : m['2'].length ? m['2'] : m['1'];
    if (!list.length) list = [{ x: st.w / 2, y: st.h / 2 }];
    const key = st.mode === 'duoshowdown' ? 't' + p.team : st.mode === 'showdown' ? 'all' : 't' + p.team;
    const i = (counters[key] = (counters[key] || 0) + 1) - 1;
    if (st.mode === 'duoshowdown') { const base = list[(p.team * 2) % list.length]; return { x: base.x + (i % 2 ? 0.8 : -0.8), y: base.y }; }
    const s = list[i % list.length];
    return { x: s.x + (list.length < 3 ? (i - 1) * 1.2 : 0), y: s.y };
  }
  function makePlayer(st, info, team) {
    const b = info.brawler; const lvl = clamp(info.level | 0 || 1, 1, 11); const lm = 1 + (lvl - 1) * 0.05;
    const hp = Math.round(b.stats.hp * lm);
    return { id: info.id, name: String(info.name || 'Player').slice(0, 20), team, isBot: !!info.isBot, diff: BOT_DIFF[info.difficulty] ? info.difficulty : 'normal', b, level: lvl, lm, skin: info.skin || 0,
      x: 0, y: 0, r: 0.38, ang: team === 0 ? -PI / 2 : PI / 2, maxHp: hp, baseMaxHp: hp, hp, ammo: b.stats.ammo, reloadT: 0, atkCd: 0, superC: 0, hyperC: 0,
      gadgets: b.gadget ? b.gadget.uses : 0, gadgetCd: 0, hyperT: 0, shield: 0, shieldT: 0, stunT: 0, slowT: 0, slowMul: 1, speedT: 0, speedMul: 1, trans: null, transT: 0,
      revealT: 0, lastHurt: -99, lastAtk: -99, dead: false, respawnT: 0, gems: 0, cubes: 0, kills: 0, deaths: 0, dmg: 0, healed: 0, air: null, input: { mx: 0, my: 0 }, queue: [],
      lastSeq: 0, place: 0, spawnX: 0, spawnY: 0, summon: null, owner: null, ttl: 0, ai: { t: 0, path: null, pathT: 0, goal: null, strafe: 1, target: null }, vx: 0, vy: 0, dummy: !!info.dummy, disconnected: false };
  }

  /* ------------------------------- Inputs ------------------------------ */
  function setInput(st, id, inp) {
    const p = st.players.find((q) => q.id === id); if (!p) return;
    let mx = num(+inp.mx, 0), my = num(+inp.my, 0); const l = Math.hypot(mx, my); if (l > 1) { mx /= l; my /= l; }
    p.input.mx = mx; p.input.my = my;
    if (typeof inp.seq === 'number') p.lastSeq = Math.max(p.lastSeq, inp.seq | 0);
    if (inp.act && p.queue.length < 4 && ['attack', 'super', 'gadget', 'hyper'].indexOf(inp.act) >= 0) {
      let ax = num(+inp.ax, 0), ay = num(+inp.ay, 0); const al = Math.hypot(ax, ay); if (al > 1) { ax /= al; ay /= al; }
      p.queue.push({ act: inp.act, ax, ay, auto: !!inp.auto || al < 0.15 });
    }
  }

  /* ------------------------------ Combat ------------------------------- */
  const alive = (p) => !p.dead;
  const enemies = (a, b) => a.team !== b.team;
  function dmgMul(p) {
    let m = p.lm * (1 + 0.1 * p.cubes);
    if (p.trans) m *= p.trans.damageMult;
    if (p.hyperT > 0) m *= p.b.hyper.damageMult;
    if (p.b.passive.type === 'lowHpDamage' && p.hp < p.maxHp * 0.5) m *= 1 + p.b.passive.value / 100;
    return m;
  }
  function inBush(st, p) { return tileAt(st, Math.floor(p.x), Math.floor(p.y)) === T.BUSH; }
  function hiddenFrom(st, p, team) {
    if (p.team === team || p.dead || !inBush(st, p) || p.revealT > 0) return false;
    for (const q of st.players) if (q.team === team && !q.dead && Math.hypot(q.x - p.x, q.y - p.y) < 2.3) return false;
    return true;
  }
  function ev(st, e) { st.events.push(e); if (st.events.length > 200) st.events.shift(); }

  function hurt(st, src, t, amount, o) {
    if (t.dead || amount <= 0 || st.pause > 0) return;
    if (t.air) return;
    let a = amount;
    if (t.b.passive.type === 'armor') a *= 1 - t.b.passive.value / 100;
    if (t.shield > 0) { const s = Math.min(t.shield, a); t.shield -= s; a -= s; }
    a = Math.round(a);
    t.hp -= a; t.lastHurt = st.time; t.revealT = Math.max(t.revealT, 0.6);
    if (src) {
      src.dmg += a;
      if (src.summon && src.owner) { const o2 = st.players.find((q) => q.id === src.owner); if (o2) o2.dmg += a; }
      if (o && o.charge && !src.summon) src.superC = Math.min(1, src.superC + a / src.b.stats.superCost);
      if (!src.summon && src.hyperT <= 0) src.hyperC = Math.min(1, src.hyperC + a / (src.b.stats.superCost * 3.5));
      if (src.b.passive.type === 'lifesteal' && !src.dead) heal(st, src, a * src.b.passive.value / 100, true);
      if (t.b.passive.type === 'thorns' && !src.dead && Math.hypot(src.x - t.x, src.y - t.y) < 3.5) hurt(st, null, src, a * t.b.passive.value / 100);
    }
    ev(st, { k: 'hit', id: t.id, x: r2(t.x), y: r2(t.y), d: a, by: src ? src.id : 0 });
    if (o && o.stun) { t.stunT = Math.max(t.stunT, o.stun); }
    if (o && o.slow) { t.slowT = Math.max(t.slowT, o.slow); t.slowMul = 0.55; }
    if (o && o.knock && o.ang !== undefined) moveCircle(st, t, Math.cos(o.ang) * o.knock, Math.sin(o.ang) * o.knock, t.r);
    if (t.hp <= 0) kill(st, src, t);
  }
  function heal(st, p, amt, silent) {
    if (p.dead || amt <= 0) return; const before = p.hp; p.hp = Math.min(p.maxHp, p.hp + amt); const h = p.hp - before;
    if (h > 0 && !silent) ev(st, { k: 'heal', id: p.id, x: r2(p.x), y: r2(p.y), d: Math.round(h) });
  }
  function kill(st, src, t) {
    t.hp = 0; t.dead = true; t.deaths++; t.queue.length = 0; t.air = null;
    ev(st, { k: 'death', id: t.id, x: r2(t.x), y: r2(t.y), by: src ? src.id : 0 });
    if (t.summon) { st.players.splice(st.players.indexOf(t), 1); return; }
    let killer = src; if (killer && killer.summon) killer = st.players.find((q) => q.id === killer.owner) || null;
    if (killer && killer !== t) { killer.kills++; if (st.mode === 'showdown' || st.mode === 'duoshowdown') { /* power cubes from victim */ for (let i = 0; i < Math.max(1, t.cubes); i++) dropPickup(st, 'cube', t.x, t.y, 0.8); } }
    if (t.gems > 0) { for (let i = 0; i < t.gems; i++) dropPickup(st, 'gem', t.x, t.y, 1.2); t.gems = 0; }
    if (st.ball && st.ball.carrier === t.id) { st.ball.carrier = null; st.ball.vx = st.ball.vy = 0; }
    t.cubes = 0; t.trans = null; t.transT = 0; t.hyperT = 0; t.maxHp = t.baseMaxHp;
    const md = st.md;
    if (st.mode === 'duoshowdown') {
      const mate = st.players.find((q) => q !== t && q.team === t.team && !q.summon);
      if (mate && !mate.dead) t.respawnT = md.respawn; else { t.respawnT = 0; eliminateTeam(st, t.team); if (mate) mate.respawnT = 0; }
    } else if (st.mode === 'showdown') { eliminateTeam(st, t.team); }
    else if (st.mode === 'knockout') { t.respawnT = 0; }
    else t.respawnT = md.respawn || 2;
    // remove owned summons
    for (let i = st.players.length - 1; i >= 0; i--) if (st.players[i].owner === t.id) st.players.splice(i, 1);
  }
  function eliminateTeam(st, team) {
    if (st.elimOrder.indexOf(team) >= 0) return;
    const aliveTeams = new Set(st.players.filter((p) => !p.summon && (!p.dead || p.respawnT > 0)).map((p) => p.team)); aliveTeams.delete(team);
    const place = aliveTeams.size + 1; st.elimOrder.push(team);
    for (const p of st.players) if (p.team === team && !p.summon) p.place = place;
    ev(st, { k: 'elim', team, place });
  }
  function dropPickup(st, kind, x, y, spread) {
    const a = st.R() * PI * 2, d = 0.3 + st.R() * spread; const pos = { x: x + Math.cos(a) * d, y: y + Math.sin(a) * d };
    resolveCircle(st, pos, 0.25);
    st.pickups.push({ id: st.nextId++, kind, x: pos.x, y: pos.y });
  }

  function autoAimTarget(st, p, range) {
    let best = null, bd = 1e9;
    for (const q of st.players) {
      if (q.dead || !enemies(p, q) || hiddenFrom(st, q, p.team)) continue;
      const d = Math.hypot(q.x - p.x, q.y - p.y); if (d > range + 0.5) continue;
      const score = d + (lineOfSight(st, p.x, p.y, q.x, q.y) ? 0 : 5) + (q.summon ? 1.5 : 0);
      if (score < bd) { bd = score; best = q; }
    }
    if (!best && st.safes.length) for (const s of st.safes) if (s.team !== p.team && s.hp > 0 && Math.hypot(s.x - p.x, s.y - p.y) < range + 1) best = s;
    return best;
  }
  function effRange(list) { let r = 0; for (const e of list) { if (e.type === 'projectile') r = Math.max(r, e.range); else if (e.castRange !== undefined && e.at === 'aim') r = Math.max(r, e.castRange + (e.radius || 0) * 0.5); else if (e.type === 'dash' || e.type === 'teleport') r = Math.max(r, e.distance); } return r || 4; }

  function doAction(st, p, a) {
    if (p.dead || p.stunT > 0 || p.air) return;
    if (a.act === 'hyper') { if (p.hyperC >= 1 && p.hyperT <= 0) { p.hyperC = 0; p.hyperT = p.b.hyper.duration; ev(st, { k: 'fx', t: 'hyper', id: p.id, x: r2(p.x), y: r2(p.y) }); } return; }
    let list, src;
    if (a.act === 'attack') {
      if (st.ball && st.ball.carrier === p.id) { kickBall(st, p, a, 13); return; }
      if (p.ammo < 1 || p.atkCd > 0) return; p.ammo -= 1; p.atkCd = 0.35; list = p.b.attack; src = 'attack';
    } else if (a.act === 'super') {
      if (p.superC < 1) return;
      if (st.ball && st.ball.carrier === p.id) { p.superC = 0; kickBall(st, p, a, 19); return; }
      p.superC = 0; list = p.b.super; src = 'super';
    } else if (a.act === 'gadget') {
      if (p.gadgets <= 0 || p.gadgetCd > 0 || !p.b.gadget.effects.length) return; p.gadgets--; p.gadgetCd = p.b.gadget.cooldown; list = p.b.gadget.effects; src = 'gadget';
    } else return;
    const range = effRange(list);
    let ang, frac;
    if (a.auto) {
      const t = autoAimTarget(st, p, range);
      if (t) {
        const vx = t.vx || 0, vy = t.vy || 0; const d0 = Math.hypot(t.x - p.x, t.y - p.y); const sp = (list[0] && list[0].speed) || 12;
        const tt = d0 / sp; const tx = t.x + vx * tt * 0.7, ty = t.y + vy * tt * 0.7;
        ang = Math.atan2(ty - p.y, tx - p.x); frac = clamp(Math.hypot(tx - p.x, ty - p.y) / range, 0.1, 1);
      } else { ang = p.ang; frac = 1; }
    } else { ang = Math.atan2(a.ay, a.ax); frac = clamp(Math.hypot(a.ax, a.ay), 0.1, 1); }
    p.ang = ang; p.lastAtk = st.time; if (inBush(st, p)) p.revealT = 1;
    ev(st, { k: 'cast', id: p.id, s: src, a: r2(ang) });
    applyEffects(st, p, list, ang, frac, src);
  }

  function applyEffects(st, p, list, ang, frac, src) {
    const dm = dmgMul(p); const boost = src === 'super' && p.hyperT > 0 ? p.b.hyper.superBoost : 1; const charge = src === 'attack';
    for (const e of list) {
      switch (e.type) {
        case 'projectile': {
          const n = Math.max(1, Math.round(e.count * (boost > 1 ? 1 + (boost - 1) : 1)));
          const spread = (e.spread * PI) / 180;
          for (let i = 0; i < n; i++) {
            const off = n > 1 ? -spread / 2 + (spread * i) / (n - 1) : 0; const a = ang + off;
            st.projectiles.push({ id: st.nextId++, x: p.x + Math.cos(a) * 0.4, y: p.y + Math.sin(a) * 0.4, vx: Math.cos(a) * e.speed, vy: Math.sin(a) * e.speed, r: e.radius * (boost > 1 ? 1.15 : 1),
              dmg: e.damage * dm, left: e.range, owner: p.id, team: p.team, pierce: !!e.pierce, hit: [], stun: e.stun, slow: e.slow, knock: e.knock, explode: e.explode * boost, charge, src, color: p.b.color });
          }
          break;
        }
        case 'area': case 'stun': {
          const d = e.at === 'aim' ? e.castRange * frac : 0;
          let x = p.x + Math.cos(ang) * d, y = p.y + Math.sin(ang) * d;
          if (e.at === 'aim') { const q = { x, y }; resolveCircle(st, q, 0.05); x = q.x; y = q.y; }
          if (e.type === 'stun') { areaHit(st, p, x, y, e.radius * boost, e.damage * dm, { stun: e.duration, charge }); ev(st, { k: 'fx', t: 'stun', x: r2(x), y: r2(y), r: e.radius * boost }); }
          else if (e.duration > 0) st.areas.push({ id: st.nextId++, x, y, r: e.radius * boost, dmg: e.damage * dm, heal: e.heal * p.lm * boost, t: e.duration, tick: 0, owner: p.id, team: p.team, stun: e.stun, slow: e.slow, charge, color: p.b.color });
          else { areaHit(st, p, x, y, e.radius * boost, e.damage * dm, { stun: e.stun, slow: e.slow, charge }); if (e.heal) areaHeal(st, p, x, y, e.radius, e.heal * p.lm); ev(st, { k: 'fx', t: 'blast', x: r2(x), y: r2(y), r: e.radius * boost, c: p.b.color }); }
          break;
        }
        case 'dash': {
          const dist = e.distance * Math.max(0.4, frac) * boost; const sx = p.x, sy = p.y; const n = Math.ceil(dist / 0.25); const hit = [];
          for (let i = 0; i < n; i++) {
            moveCircle(st, p, Math.cos(ang) * (dist / n), Math.sin(ang) * (dist / n), p.r);
            for (const q of st.players) if (!q.dead && enemies(p, q) && hit.indexOf(q) < 0 && Math.hypot(q.x - p.x, q.y - p.y) < e.radius + q.r) { hit.push(q); hurt(st, p, q, e.damage * dm, { charge, knock: e.knock, ang }); }
            hitSafes(st, p, p.x, p.y, e.radius, e.damage * dm * 0.5);
          }
          ev(st, { k: 'fx', t: 'dash', x: r2(sx), y: r2(sy), x2: r2(p.x), y2: r2(p.y), c: p.b.color });
          break;
        }
        case 'teleport': {
          const dist = e.distance * frac * boost; const sx = p.x, sy = p.y;
          for (let d = dist; d >= 0; d -= 0.25) { const tx = p.x + Math.cos(ang) * d, ty = p.y + Math.sin(ang) * d; if (walkable(st, Math.floor(tx), Math.floor(ty))) { p.x = tx; p.y = ty; resolveCircle(st, p, p.r); break; } }
          ev(st, { k: 'fx', t: 'tele', x: r2(sx), y: r2(sy), x2: r2(p.x), y2: r2(p.y), c: p.b.color });
          break;
        }
        case 'heal': {
          if (e.radius > 0) areaHeal(st, p, p.x, p.y, e.radius, e.amount * p.lm * boost); else heal(st, p, e.amount * p.lm * boost);
          ev(st, { k: 'fx', t: 'healburst', x: r2(p.x), y: r2(p.y), r: e.radius || 1 });
          break;
        }
        case 'shield': p.shield = Math.max(p.shield, e.amount * p.lm * boost); p.shieldT = e.duration; ev(st, { k: 'fx', t: 'shield', id: p.id, x: r2(p.x), y: r2(p.y) }); break;
        case 'speed': p.speedMul = Math.max(p.speedT > 0 ? p.speedMul : 1, e.mult); p.speedT = Math.max(p.speedT, e.duration * boost); ev(st, { k: 'fx', t: 'speed', id: p.id, x: r2(p.x), y: r2(p.y) }); break;
        case 'transform': {
          if (p.trans) { p.maxHp -= p.trans.hpBonus; }
          p.trans = { damageMult: e.damageMult, speedMult: e.speedMult, sizeMult: e.sizeMult, hpBonus: Math.round(e.hpBonus * p.lm) }; p.transT = e.duration * boost;
          p.maxHp += p.trans.hpBonus; p.hp += p.trans.hpBonus; ev(st, { k: 'fx', t: 'transform', id: p.id, x: r2(p.x), y: r2(p.y) }); break;
        }
        case 'summon': {
          const own = st.players.filter((q) => q.owner === p.id); while (own.length + e.count > 3) { const o = own.shift(); st.players.splice(st.players.indexOf(o), 1); }
          for (let i = 0; i < e.count; i++) {
            const a = ang + (i - (e.count - 1) / 2) * 0.8; const pos = { x: p.x + Math.cos(a) * 1.2, y: p.y + Math.sin(a) * 1.2 }; resolveCircle(st, pos, 0.4);
            const s = makePlayer(st, { id: 'sm' + st.nextId++, name: e.kind === 'turret' ? 'Turret' : 'Minion', brawler: p.b, level: p.level }, p.team);
            s.summon = { kind: e.kind, dmg: e.damage * dm, cd: 0.5 }; s.owner = p.id; s.ttl = e.duration * boost; s.x = pos.x; s.y = pos.y; s.maxHp = s.hp = s.baseMaxHp = Math.round(e.hp * p.lm); s.r = e.kind === 'turret' ? 0.45 : 0.3;
            st.players.push(s);
          }
          ev(st, { k: 'fx', t: 'summon', x: r2(p.x), y: r2(p.y) });
          break;
        }
      }
    }
  }
  function areaHit(st, p, x, y, r, dmg, o) {
    for (const q of st.players) if (!q.dead && enemies(p, q) && Math.hypot(q.x - x, q.y - y) < r + q.r * 0.5) hurt(st, p, q, dmg, Object.assign({ ang: Math.atan2(q.y - y, q.x - x) }, o));
    hitTiles(st, p, x, y, r, dmg); hitSafes(st, p, x, y, r, dmg);
  }
  function areaHeal(st, p, x, y, r, amt) { for (const q of st.players) if (!q.dead && q.team === p.team && Math.hypot(q.x - x, q.y - y) < r + q.r) { const b = q.hp; heal(st, q, amt); p.healed += q.hp - b; } }
  function hitSafes(st, p, x, y, r, dmg) { for (const s of st.safes) if (s.team !== p.team && s.hp > 0 && Math.hypot(s.x - x, s.y - y) < r + 0.9) damageSafe(st, p, s, dmg); }
  function damageSafe(st, p, s, dmg) { const a = Math.round(dmg); s.hp = Math.max(0, s.hp - a); if (p) { p.dmg += a; if (!p.summon) p.superC = Math.min(1, p.superC + a / p.b.stats.superCost * 0.5); } ev(st, { k: 'hit', safe: s.team, x: r2(s.x), y: r2(s.y), d: a }); }
  function hitTiles(st, p, x, y, r, dmg) {
    for (let rr = Math.floor(y - r); rr <= Math.floor(y + r); rr++) for (let c = Math.floor(x - r); c <= Math.floor(x + r); c++) {
      const t = tileAt(st, c, rr); if ((t === T.BOX || t === T.CUBEBOX) && Math.hypot(c + 0.5 - x, rr + 0.5 - y) < r + 0.5) damageTile(st, c, rr, dmg);
    }
  }
  function damageTile(st, c, r, dmg) {
    const k = r * st.w + c; const t = st.grid[k];
    if (t !== T.BOX && t !== T.CUBEBOX) return;
    if (st.tileHp[k] === undefined) st.tileHp[k] = t === T.BOX ? 3000 : 4200;
    st.tileHp[k] -= dmg;
    if (st.tileHp[k] <= 0) { st.grid[k] = T.FLOOR; delete st.tileHp[k]; ev(st, { k: 'tile', c, r, v: 0 }); if (t === T.CUBEBOX) dropPickup(st, 'cube', c + 0.5, r + 0.5, 0.1); }
  }
  function kickBall(st, p, a, power) {
    const b = st.ball; let ang;
    if (a.auto) { const goalTile = p.team === 0 ? T.GOAL1 : T.GOAL0; const g = findTile(st, goalTile); ang = g ? Math.atan2(g.y - p.y, g.x - p.x) : p.ang; }
    else ang = Math.atan2(a.ay, a.ax);
    b.carrier = null; b.vx = Math.cos(ang) * power; b.vy = Math.sin(ang) * power; b.lastKicker = p.id; b.kickT = 0.5; b.x = p.x + Math.cos(ang) * 0.5; b.y = p.y + Math.sin(ang) * 0.5; b.kickTeam = p.team;
    p.lastAtk = st.time; p.ang = ang; ev(st, { k: 'fx', t: 'kick', x: r2(p.x), y: r2(p.y) });
  }
  function findTile(st, tt) { let sx = 0, sy = 0, n = 0; for (let i = 0; i < st.grid.length; i++) if (st.grid[i] === tt) { sx += (i % st.w) + 0.5; sy += ((i / st.w) | 0) + 0.5; n++; } return n ? { x: sx / n, y: sy / n } : null; }

  /* ------------------------------ Bot AI ------------------------------- */
  function botThink(st, p) {
    const D = BOT_DIFF[p.diff]; const ai = p.ai;
    if (p.dummy) { p.input.mx = Math.sin(st.time * 0.7 + p.x) * 0.6; p.input.my = 0; return; }
    const range = effRange(p.b.attack);
    // choose target
    let target = null, td = 1e9;
    for (const q of st.players) {
      if (q.dead || !enemies(p, q) || hiddenFrom(st, q, p.team)) continue;
      const d = Math.hypot(q.x - p.x, q.y - p.y); const s = d * (q.summon ? 1.6 : 1) * (0.6 + q.hp / q.maxHp * 0.4) + (st.ball && st.ball.carrier === q.id ? -4 : 0);
      if (d < 11 && s < td) { td = s; target = q; }
    }
    ai.target = target ? target.id : null;
    const mates = st.players.filter((q) => q.team === p.team && !q.summon && !q.dead);
    const myIdx = mates.indexOf(p);
    let goal = null; let engage = !!target;
    const lowHp = p.hp < p.maxHp * 0.35;
    const home = { x: p.spawnX, y: p.spawnY };
    switch (st.mode) {
      case 'gemgrab': {
        const mine = st.markers.g[0] || { x: st.w / 2, y: st.h / 2 };
        const myGems = mates.reduce((s, q) => s + q.gems, 0);
        let near = null, nd = 1e9; for (const g of st.pickups) { const d = Math.hypot(g.x - p.x, g.y - p.y); if (g.kind === 'gem' && d < nd) { nd = d; near = g; } }
        if (myGems >= 10 && p.gems > 0) { goal = home; engage = target && td < range * 0.8; }
        else if (near && (myIdx === 0 || nd < 4)) { goal = near; engage = target && td < range * 0.6; }
        else goal = mine;
        if (lowHp && p.gems >= 3) { goal = home; engage = false; }
        break;
      }
      case 'brawlball': {
        const b = st.ball; const enemyGoal = findTile(st, p.team === 0 ? T.GOAL1 : T.GOAL0) || { x: st.w / 2, y: 0 };
        if (b.carrier === p.id) {
          goal = enemyGoal; engage = false;
          const dg = Math.hypot(enemyGoal.x - p.x, enemyGoal.y - p.y);
          if (dg < 6 && lineOfSight(st, p.x, p.y, enemyGoal.x, enemyGoal.y)) { const err = (st.R() - 0.5) * D.aimErr; const a = Math.atan2(enemyGoal.y - p.y, enemyGoal.x - p.x) + err; p.queue.push({ act: p.superC >= 1 ? 'super' : 'attack', ax: Math.cos(a), ay: Math.sin(a), auto: false }); }
        } else if (!b.carrier) {
          let closest = null, cd = 1e9; for (const q of mates) { const d = Math.hypot(q.x - b.x, q.y - b.y) + (q.isBot ? 0 : 0.5); if (d < cd) { cd = d; closest = q; } }
          goal = closest === p || Math.hypot(b.x - p.x, b.y - p.y) < 3 ? b : { x: (b.x + enemyGoal.x) / 2, y: (b.y + enemyGoal.y) / 2 };
          engage = target && td < range * 0.7;
        } else {
          const c = st.players.find((q) => q.id === b.carrier);
          if (c && c.team === p.team) goal = { x: (c.x + enemyGoal.x) / 2 + (myIdx - 1) * 3, y: (c.y + enemyGoal.y) / 2 }; else if (c) { goal = c; engage = true; target = c; }
        }
        break;
      }
      case 'heist': {
        const es = st.safes.find((s) => s.team !== p.team); const ms = st.safes.find((s) => s.team === p.team);
        if (myIdx === 2 && ms) { goal = { x: ms.x, y: ms.y + (p.team === 0 ? -2.5 : 2.5) }; engage = target && td < range * 1.1; }
        else if (es) { goal = es; if (!target || td > range * 1.2) { target = es; engage = true; } }
        break;
      }
      case 'showdown': case 'duoshowdown': {
        let near = null, nd = 1e9;
        for (const g of st.pickups) { const d = Math.hypot(g.x - p.x, g.y - p.y); if (g.kind === 'cube' && d < nd) { nd = d; near = g; } }
        if (near && nd < 9) goal = near;
        else {
          let box = null, bd = 1e9;
          for (let i = 0; i < st.grid.length; i++) if (st.grid[i] === T.CUBEBOX) { const x = (i % st.w) + 0.5, y = ((i / st.w) | 0) + 0.5; const d = Math.hypot(x - p.x, y - p.y); if (d < bd) { bd = d; box = { x, y, box: true }; } }
          if (box && bd < 10 && !target) { goal = box; if (bd < range * 0.9 && lineOfSight(st, p.x, p.y, box.x, box.y)) { target = box; engage = true; } }
          else goal = { x: st.w / 2, y: st.h / 2 };
        }
        if (st.mode === 'duoshowdown') { const mate = mates.find((q) => q !== p); if (mate && Math.hypot(mate.x - p.x, mate.y - p.y) > 6 && !target) goal = mate; }
        if (st.gas && gasActive(st)) { const g = gasRect(st); if (p.x < g.x0 + 2 || p.x > g.x1 - 2 || p.y < g.y0 + 2 || p.y > g.y1 - 2) { goal = { x: st.w / 2, y: st.h / 2 }; } }
        break;
      }
      case 'knockout': goal = target || { x: st.w / 2, y: st.h / 2 }; break;
      case 'training': { if (!target) { let nd = 1e9; for (const q of st.players) if (!q.dead && enemies(p, q)) { const d = Math.hypot(q.x - p.x, q.y - p.y); if (d < nd) { nd = d; goal = q; } } } else goal = target; if (!goal) goal = home; break; }
    }
    if (lowHp && st.mode !== 'showdown' && st.mode !== 'knockout' && !(st.ball && st.ball.carrier === p.id)) { goal = home; engage = target && td < range * 0.7; }
    if (lowHp && (st.mode === 'showdown' || st.mode === 'knockout') && target && td < range) { const a = Math.atan2(p.y - target.y, p.x - target.x); goal = nearestWalkable(st, p.x + Math.cos(a) * 3, p.y + Math.sin(a) * 3); }
    // movement intent
    let mvGoal = goal;
    if (engage && target && !target.box && target.team !== undefined) {
      const d = Math.hypot(target.x - p.x, target.y - p.y); const want = range * (p.b.stats.hp > 5000 ? 0.4 : 0.72);
      if (d > want || !lineOfSight(st, p.x, p.y, target.x, target.y)) mvGoal = target;
      else if (d < want * 0.6) { const a = Math.atan2(p.y - target.y, p.x - target.x); mvGoal = { x: p.x + Math.cos(a) * 2, y: p.y + Math.sin(a) * 2 }; }
      else { if (st.R() < 0.15) ai.strafe = -ai.strafe; const a = Math.atan2(target.y - p.y, target.x - p.x) + (PI / 2) * ai.strafe; mvGoal = { x: p.x + Math.cos(a) * 1.5, y: p.y + Math.sin(a) * 1.5 }; }
    }
    ai.goal = mvGoal;
    if (mvGoal) {
      const gk = Math.floor(mvGoal.x) + ',' + Math.floor(mvGoal.y);
      if (!ai.path || ai.gk !== gk || st.time - ai.pathT > 1.2) { ai.path = findPath(st, p.x, p.y, mvGoal.x, mvGoal.y); ai.gk = gk; ai.pathT = st.time; }
    }
    // attack decisions
    if (target && !p.stunT) {
      const tx = target.x, ty = target.y; const d = Math.hypot(tx - p.x, ty - p.y);
      const los = lineOfSight(st, p.x, p.y, tx, ty);
      const sp = (p.b.attack[0] && p.b.attack[0].speed) || 12; const lead = D.lead * (d / sp);
      const ax = tx + (target.vx || 0) * lead, ay = ty + (target.vy || 0) * lead;
      const a = Math.atan2(ay - p.y, ax - p.x) + (st.R() - 0.5) * 2 * D.aimErr;
      const frac = clamp(Math.hypot(ax - p.x, ay - p.y) / range, 0.1, 1);
      if (los && d < range * 0.95 && p.ammo >= 1 + D.keepAmmo * (p.ammo < p.b.stats.ammo ? 1 : 0) * 0 && st.R() < D.fireChance && !(st.ball && st.ball.carrier === p.id))
        p.queue.push({ act: 'attack', ax: Math.cos(a) * frac, ay: Math.sin(a) * frac, auto: false });
      if (p.superC >= 1 && !(st.ball && st.ball.carrier === p.id)) {
        const sr = effRange(p.b.super); const types = p.b.super.map((e) => e.type);
        const selfish = types.indexOf('transform') >= 0 || types.indexOf('shield') >= 0 || types.indexOf('summon') >= 0 || types.indexOf('speed') >= 0;
        const healer = p.b.super.some((e) => e.heal > 0 || e.type === 'heal');
        if ((healer && (p.hp < p.maxHp * 0.6 || mates.some((m) => m.hp < m.maxHp * 0.5))) ) { const m = mates.reduce((a2, m2) => (m2.hp / m2.maxHp < a2.hp / a2.maxHp ? m2 : a2), p); const aa = Math.atan2(m.y - p.y, m.x - p.x); const f = clamp(Math.hypot(m.x - p.x, m.y - p.y) / sr, 0.1, 1); p.queue.push({ act: 'super', ax: Math.cos(aa) * f, ay: Math.sin(aa) * f, auto: false }); }
        else if (!healer && (selfish ? d < range * 1.2 : d < sr * 0.95 && los)) p.queue.push({ act: 'super', ax: Math.cos(a) * clamp(d / sr, 0.1, 1), ay: Math.sin(a) * clamp(d / sr, 0.1, 1), auto: false });
      }
      if (p.hyperC >= 1 && d < range * 1.2) p.queue.push({ act: 'hyper', ax: 0, ay: 0, auto: true });
    }
    if (p.gadgets > 0 && p.gadgetCd <= 0 && (p.hp < p.maxHp * 0.45 || (target && st.R() < 0.05))) {
      const a = target ? Math.atan2(target.y - p.y, target.x - p.x) : p.ang; p.queue.push({ act: 'gadget', ax: Math.cos(a), ay: Math.sin(a), auto: false });
    }
    if (p.queue.length > 4) p.queue.length = 4;
  }
  function botSteer(st, p) {
    const ai = p.ai; let mx = 0, my = 0;
    if (ai.path && ai.path.length) {
      let n = ai.path[0]; while (n && Math.hypot(n.x - p.x, n.y - p.y) < 0.35) { ai.path.shift(); n = ai.path[0]; }
      if (n) { const d = Math.hypot(n.x - p.x, n.y - p.y); mx = (n.x - p.x) / d; my = (n.y - p.y) / d; }
    }
    // dodge
    const D = BOT_DIFF[p.diff];
    if (!ai.dodgeRoll || st.time - ai.dodgeRoll > 0.5) { ai.dodgeRoll = st.time; ai.willDodge = st.R() < D.dodge; }
    if (ai.willDodge) for (const pr of st.projectiles) {
      if (pr.team === p.team) continue; const rx = p.x - pr.x, ry = p.y - pr.y; const sp = Math.hypot(pr.vx, pr.vy); const t = (rx * pr.vx + ry * pr.vy) / (sp * sp);
      if (t < 0 || t > 0.6) continue; const cx = pr.x + pr.vx * t - p.x, cy = pr.y + pr.vy * t - p.y;
      if (Math.hypot(cx, cy) < p.r + pr.r + 0.3) { const px = -pr.vy / sp, py = pr.vx / sp; const s = px * -cx + py * -cy > 0 ? 1 : -1; mx = px * s; my = py * s; break; }
    }
    p.input.mx = mx; p.input.my = my;
  }

  /* ------------------------------ Summons ------------------------------ */
  function summonStep(st, p, dt) {
    p.ttl -= dt; if (p.ttl <= 0) { st.players.splice(st.players.indexOf(p), 1); return; }
    p.summon.cd -= dt;
    const t = autoAimTarget(st, p, p.summon.kind === 'turret' ? 7 : 9);
    if (p.summon.kind === 'minion' && t) {
      const d = Math.hypot(t.x - p.x, t.y - p.y);
      if (d > 0.9) { const s = 2.6 * dt; moveCircle(st, p, ((t.x - p.x) / d) * s, ((t.y - p.y) / d) * s, p.r); p.ang = Math.atan2(t.y - p.y, t.x - p.x); }
      else if (p.summon.cd <= 0) { p.summon.cd = 0.8; if (t.team !== undefined && t.b) hurt(st, p, t, p.summon.dmg); else if (t.maxHp) damageSafe(st, p, t, p.summon.dmg); ev(st, { k: 'cast', id: p.id, s: 'attack', a: r2(p.ang) }); }
    } else if (t && p.summon.cd <= 0 && lineOfSight(st, p.x, p.y, t.x, t.y)) {
      p.summon.cd = 0.8; const a = Math.atan2(t.y - p.y, t.x - p.x); p.ang = a;
      st.projectiles.push({ id: st.nextId++, x: p.x, y: p.y, vx: Math.cos(a) * 13, vy: Math.sin(a) * 13, r: 0.18, dmg: p.summon.dmg, left: 7.5, owner: p.id, team: p.team, pierce: false, hit: [], stun: 0, slow: 0, knock: 0, explode: 0, charge: false, src: 'summon', color: p.b.color });
      ev(st, { k: 'cast', id: p.id, s: 'attack', a: r2(a) });
    }
  }

  /* --------------------------------- Gas ------------------------------- */
  function gasActive(st) { return st.gas && (st.mode === 'knockout' ? st.roundTime : st.time) > st.gas.start; }
  function gasRect(st) {
    const t = st.mode === 'knockout' ? st.roundTime : st.time; const k = clamp((t - st.gas.start) / (st.gas.end - st.gas.start), 0, 1);
    const maxIn = Math.min(st.w, st.h) / 2 - 2; const inset = k * maxIn;
    return { x0: inset, y0: inset * (st.h / st.w), x1: st.w - inset, y1: st.h - inset * (st.h / st.w), k };
  }

  /* ------------------------------- Step -------------------------------- */
  function step(st, dt) {
    dt = dt || TICK;
    st.events.length = 0;
    if (st.over) return;
    st.time += dt; st.tick++; st.roundTime = (st.roundTime || 0) + dt;
    if (st.pause > 0) { st.pause -= dt; if (st.pause <= 0 && st.pendingReset) { st.pendingReset(); st.pendingReset = null; } return; }
    // bots
    for (const p of st.players) {
      if (p.summon || p.dead) continue;
      if (p.isBot || p.disconnected) { p.ai.t -= dt; if (p.ai.t <= 0) { p.ai.t = BOT_DIFF[p.diff].react * (0.8 + st.R() * 0.4); botThink(st, p); } botSteer(st, p); }
    }
    // players
    for (let i = st.players.length - 1; i >= 0; i--) {
      const p = st.players[i];
      if (p.summon) { summonStep(st, p, dt); continue; }
      if (p.dead) {
        if (p.respawnT > 0) { p.respawnT -= dt; if (p.respawnT <= 0) respawn(st, p); }
        continue;
      }
      p.atkCd = Math.max(0, p.atkCd - dt); p.gadgetCd = Math.max(0, p.gadgetCd - dt); p.revealT = Math.max(0, p.revealT - dt);
      if (p.stunT > 0) p.stunT -= dt; if (p.slowT > 0) { p.slowT -= dt; if (p.slowT <= 0) p.slowMul = 1; }
      if (p.speedT > 0) { p.speedT -= dt; if (p.speedT <= 0) p.speedMul = 1; }
      if (p.shieldT > 0) { p.shieldT -= dt; if (p.shieldT <= 0) p.shield = 0; }
      if (p.hyperT > 0) p.hyperT -= dt;
      if (p.transT > 0) { p.transT -= dt; if (p.transT <= 0 && p.trans) { p.maxHp -= p.trans.hpBonus; p.hp = Math.min(p.hp, p.maxHp); p.trans = null; } }
      if (p.ammo < p.b.stats.ammo) { p.reloadT += dt * (p.hyperT > 0 ? 1.25 : 1); if (p.reloadT >= p.b.stats.reload) { p.reloadT = 0; p.ammo = Math.min(p.b.stats.ammo, p.ammo + 1); } } else p.reloadT = 0;
      // regen
      if (st.time - p.lastHurt > 3 && st.time - p.lastAtk > 3 && p.hp < p.maxHp) { const extra = p.b.passive.type === 'regen' ? p.b.passive.value / 100 : 0; heal(st, p, p.maxHp * (0.13 + extra) * dt, true); }
      // actions
      while (p.queue.length) doAction(st, p, p.queue.shift());
      if (p.dead) continue;
      // movement
      const ox = p.x, oy = p.y;
      if (p.air) {
        const a = p.air; a.t += dt; const k = Math.min(1, a.t / a.dur); p.x = a.sx + (a.ex - a.sx) * k; p.y = a.sy + (a.ey - a.sy) * k;
        if (k >= 1) { p.air = null; const w = nearestWalkable(st, p.x, p.y); if (!walkable(st, Math.floor(p.x), Math.floor(p.y))) { p.x = w.x; p.y = w.y; } }
      } else if (p.stunT <= 0) {
        let sp = p.b.stats.speed * p.slowMul * p.speedMul * (p.trans ? p.trans.speedMult : 1) * (p.hyperT > 0 ? p.b.hyper.speedMult : 1);
        if (p.b.passive.type === 'bushSpeed' && inBush(st, p)) sp *= 1 + p.b.passive.value / 100;
        const mx = p.input.mx, my = p.input.my;
        if (mx || my) { moveCircle(st, p, mx * sp * dt, my * sp * dt, p.r * (p.trans ? Math.min(1.3, p.trans.sizeMult) : 1)); if (st.time - p.lastAtk > 0.4) p.ang = Math.atan2(my, mx); }
        const tt = tileAt(st, Math.floor(p.x), Math.floor(p.y));
        if (tt === T.JUMP) { const l = Math.hypot(mx, my); const a = l > 0.1 ? Math.atan2(my, mx) : p.ang; const ex = p.x + Math.cos(a) * 6, ey = p.y + Math.sin(a) * 6; const land = { x: clamp(ex, 0.5, st.w - 0.5), y: clamp(ey, 0.5, st.h - 0.5) }; p.air = { t: 0, dur: 0.75, sx: p.x, sy: p.y, ex: land.x, ey: land.y }; ev(st, { k: 'fx', t: 'jump', x: r2(p.x), y: r2(p.y) }); }
      }
      p.vx = (p.x - ox) / dt; p.vy = (p.y - oy) / dt;
      // pickups
      for (let j = st.pickups.length - 1; j >= 0; j--) {
        const g = st.pickups[j]; if (Math.hypot(g.x - p.x, g.y - p.y) > 0.75) continue;
        if (g.kind === 'gem' && st.mode === 'gemgrab') { p.gems++; st.pickups.splice(j, 1); ev(st, { k: 'pick', id: p.id, t: 'gem' }); }
        else if (g.kind === 'cube') { p.cubes++; p.maxHp += 400; p.baseMaxHp += 400; p.hp += 400; st.pickups.splice(j, 1); ev(st, { k: 'pick', id: p.id, t: 'cube' }); }
      }
    }
    // projectiles
    for (let i = st.projectiles.length - 1; i >= 0; i--) {
      const pr = st.projectiles[i]; const sp = Math.hypot(pr.vx, pr.vy); const stepLen = sp * dt; const n = Math.max(1, Math.ceil(stepLen / 0.2)); let dead = false;
      const owner = st.players.find((q) => q.id === pr.owner) || { id: pr.owner, team: pr.team, b: { stats: { superCost: 3000 }, passive: { type: 'none' } }, dmg: 0, superC: 0, hyperC: 0, hyperT: 0, summon: true, dead: true };
      for (let s = 0; s < n && !dead; s++) {
        pr.x += pr.vx * dt / n; pr.y += pr.vy * dt / n; pr.left -= stepLen / n;
        const c = Math.floor(pr.x), r = Math.floor(pr.y); const t = tileAt(st, c, r);
        if (blocksShot(t)) {
          if (t === T.BOX || t === T.CUBEBOX) damageTile(st, c, r, pr.dmg);
          if (t === T.SAFE) { const sf = st.safes.find((q) => Math.floor(q.x) === c && Math.floor(q.y) === r); if (sf && sf.team !== pr.team) damageSafe(st, owner, sf, pr.dmg); }
          dead = true; break;
        }
        for (const q of st.players) {
          if (q.dead || q.team === pr.team || q.air || pr.hit.indexOf(q.id) >= 0) continue;
          if (Math.hypot(q.x - pr.x, q.y - pr.y) < q.r + pr.r) {
            pr.hit.push(q.id); hurt(st, owner, q, pr.dmg, { charge: pr.charge, stun: pr.stun, slow: pr.slow, knock: pr.knock, ang: Math.atan2(pr.vy, pr.vx) });
            if (!pr.pierce) { dead = true; break; }
          }
        }
        if (pr.left <= 0) dead = true;
      }
      if (dead) {
        if (pr.explode > 0) { areaHit(st, owner, pr.x, pr.y, pr.explode, pr.dmg * 0.6, { charge: false }); ev(st, { k: 'fx', t: 'blast', x: r2(pr.x), y: r2(pr.y), r: pr.explode, c: pr.color }); }
        else ev(st, { k: 'fx', t: 'pop', x: r2(pr.x), y: r2(pr.y), c: pr.color });
        st.projectiles.splice(i, 1);
      }
    }
    // areas
    for (let i = st.areas.length - 1; i >= 0; i--) {
      const a = st.areas[i]; a.t -= dt; a.tick -= dt;
      if (a.tick <= 0) {
        a.tick = 0.5; const owner = st.players.find((q) => q.id === a.owner);
        if (owner) { if (a.dmg) areaHit(st, owner, a.x, a.y, a.r, a.dmg * 0.5, { stun: a.stun, slow: a.slow, charge: a.charge }); if (a.heal) areaHeal(st, owner, a.x, a.y, a.r, a.heal * 0.5); }
      }
      if (a.t <= 0) st.areas.splice(i, 1);
    }
    // gas
    if (st.gas && gasActive(st)) {
      const g = gasRect(st);
      for (const p of st.players) if (!p.dead && (p.x < g.x0 || p.x > g.x1 || p.y < g.y0 || p.y > g.y1)) { p.gasT = (p.gasT || 0) - dt; if (p.gasT <= 0) { p.gasT = 1; hurt(st, null, p, 1000 + 400 * g.k); } }
    }
    modeStep(st, dt);
  }
  function respawn(st, p) {
    p.dead = false; p.hp = p.maxHp = p.baseMaxHp; p.ammo = p.b.stats.ammo; p.x = p.spawnX; p.y = p.spawnY; p.stunT = p.slowT = p.speedT = 0; p.slowMul = p.speedMul = 1; p.shield = 0; p.lastHurt = -99;
    if (st.mode === 'duoshowdown') { const m = st.players.find((q) => q !== p && q.team === p.team && !q.summon && !q.dead); if (m) { const w = nearestWalkable(st, m.x + 1, m.y); p.x = w.x; p.y = w.y; } }
    ev(st, { k: 'spawn', id: p.id, x: r2(p.x), y: r2(p.y) });
  }

  function finish(st, winner, reason) {
    if (st.over) return;
    st.over = true;
    const players = st.players.filter((p) => !p.summon).map((p) => {
      let outcome;
      if (st.mode === 'showdown' || st.mode === 'duoshowdown') outcome = p.place === 1 || (p.team === winner) ? 'win' : p.place <= (st.mode === 'showdown' ? 4 : 2) ? 'top' : 'loss';
      else if (st.mode === 'training') outcome = 'none';
      else outcome = winner < 0 ? 'draw' : p.team === winner ? 'win' : 'loss';
      if ((st.mode === 'showdown' || st.mode === 'duoshowdown') && p.team === winner) p.place = 1;
      return { id: p.id, name: p.name, team: p.team, isBot: p.isBot, brawler: p.b.id, outcome, place: p.place, kills: p.kills, deaths: p.deaths, damage: Math.round(p.dmg), healed: Math.round(p.healed) };
    });
    st.result = { mode: st.mode, winner, reason, score: st.score.slice(), roundWins: st.roundWins.slice(), duration: Math.round(st.time), players };
    ev(st, { k: 'end', winner, reason });
  }

  function modeStep(st, dt) {
    const humans = st.players.filter((p) => !p.summon);
    if (st.maxTime && st.mode !== 'knockout' && st.time >= st.maxTime) {
      if (st.mode === 'gemgrab') { const c = teamGems(st); finish(st, c[0] === c[1] ? -1 : c[0] > c[1] ? 0 : 1, 'time'); }
      else if (st.mode === 'brawlball') finish(st, st.score[0] === st.score[1] ? -1 : st.score[0] > st.score[1] ? 0 : 1, 'time');
      else if (st.mode === 'heist') { const s0 = st.safes.find((s) => s.team === 0), s1 = st.safes.find((s) => s.team === 1); const d0 = s1 ? s1.maxHp - s1.hp : 0, d1 = s0 ? s0.maxHp - s0.hp : 0; finish(st, d0 === d1 ? -1 : d0 > d1 ? 0 : 1, 'time'); }
      else { const aliveT = [...new Set(humans.filter((p) => !p.dead).map((p) => p.team))]; finish(st, aliveT.length === 1 ? aliveT[0] : -1, 'time'); }
      return;
    }
    switch (st.mode) {
      case 'gemgrab': {
        st.gemTimer -= dt;
        if (st.gemTimer <= 0 && st.pickups.length < 29 && st.markers.g.length) { st.gemTimer = 7; const m = st.markers.g[0]; dropPickup(st, 'gem', m.x, m.y, 1.0); ev(st, { k: 'fx', t: 'gemspawn', x: m.x, y: m.y }); }
        const c = teamGems(st); st.score = c;
        let lead = -1; if (c[0] >= 10 && c[0] > c[1]) lead = 0; else if (c[1] >= 10 && c[1] > c[0]) lead = 1;
        if (lead < 0) st.countdown = null;
        else if (!st.countdown || st.countdown.team !== lead) st.countdown = { team: lead, t: 15 };
        else { st.countdown.t -= dt; if (st.countdown.t <= 0) finish(st, lead, 'gems'); }
        break;
      }
      case 'brawlball': {
        const b = st.ball; if (!b) break; b.kickT -= dt;
        if (b.carrier) { const c = st.players.find((q) => q.id === b.carrier); if (!c || c.dead || c.stunT > 0) b.carrier = null; else { b.x = c.x + Math.cos(c.ang) * 0.45; b.y = c.y + Math.sin(c.ang) * 0.45; b.vx = b.vy = 0; } }
        if (!b.carrier) {
          const nx = b.x + b.vx * dt, ny = b.y + b.vy * dt;
          const bl = (x, y) => { const t = tileAt(st, Math.floor(x), Math.floor(y)); return t === T.WALL || t === T.BOX || t === T.SAFE; };
          if (bl(nx, b.y)) b.vx = -b.vx * 0.6; else b.x = nx;
          if (bl(b.x, ny)) b.vy = -b.vy * 0.6; else b.y = ny;
          const f = Math.exp(-1.6 * dt); b.vx *= f; b.vy *= f;
          for (const p of st.players) if (!p.dead && !p.summon && !p.air && p.stunT <= 0 && Math.hypot(p.x - b.x, p.y - b.y) < 0.7 && !(p.id === b.lastKicker && b.kickT > 0)) { b.carrier = p.id; ev(st, { k: 'pick', id: p.id, t: 'ball' }); break; }
        }
        const t = tileAt(st, Math.floor(b.x), Math.floor(b.y));
        if (t === T.GOAL0 || t === T.GOAL1) {
          const scorer = t === T.GOAL1 ? 0 : 1; st.score[scorer]++; ev(st, { k: 'goal', team: scorer });
          if (st.score[scorer] >= 2) { finish(st, scorer, 'goals'); break; }
          st.pause = 3; st.pendingReset = () => { b.x = b.hx; b.y = b.hy; b.vx = b.vy = 0; b.carrier = null; for (const p of humans) { p.x = p.spawnX; p.y = p.spawnY; if (p.dead) respawn(st, p); p.hp = p.maxHp; } st.projectiles.length = 0; };
          b.carrier = null; b.vx = b.vy = 0;
        }
        break;
      }
      case 'heist': {
        for (const s of st.safes) if (s.hp <= 0) { finish(st, 1 - s.team, 'safe'); break; }
        break;
      }
      case 'showdown': case 'duoshowdown': {
        const aliveTeams = new Set(humans.filter((p) => !p.dead || p.respawnT > 0).map((p) => p.team));
        if (aliveTeams.size <= 1) finish(st, aliveTeams.size ? [...aliveTeams][0] : -1, 'last');
        break;
      }
      case 'knockout': {
        const a0 = humans.some((p) => p.team === 0 && !p.dead), a1 = humans.some((p) => p.team === 1 && !p.dead);
        if (!a0 || !a1) {
          const w = a0 ? 0 : a1 ? 1 : -1; if (w >= 0) st.roundWins[w]++; ev(st, { k: 'round', winner: w, round: st.round });
          if (w >= 0 && st.roundWins[w] >= 2) { finish(st, w, 'rounds'); break; }
          if (st.round >= 5) { finish(st, st.roundWins[0] === st.roundWins[1] ? -1 : st.roundWins[0] > st.roundWins[1] ? 0 : 1, 'rounds'); break; }
          st.round++; st.pause = 3;
          st.pendingReset = () => { st.roundTime = 0; st.projectiles.length = 0; st.areas.length = 0; for (let i = st.players.length - 1; i >= 0; i--) if (st.players[i].summon) st.players.splice(i, 1); for (const p of humans) { respawn(st, p); p.superC = Math.min(p.superC, 0.5); p.x = p.spawnX; p.y = p.spawnY; } };
        }
        st.score = st.roundWins.slice();
        break;
      }
      case 'training': {
        for (const p of humans) if (p.dead && p.respawnT <= 0) p.respawnT = 2;
        break;
      }
    }
  }
  function teamGems(st) { const c = [0, 0]; for (const p of st.players) if (!p.summon && !p.dead && p.team < 2) c[p.team] += p.gems; return c; }

  /* --------------------------- Serialization --------------------------- */
  function snapshot(st, viewerId) {
    const viewer = st.players.find((p) => p.id === viewerId); const vt = viewer ? viewer.team : -1;
    const pl = [];
    for (const p of st.players) {
      if (vt >= 0 && hiddenFrom(st, p, vt)) continue;
      let f = 0;
      if (p.dead) f |= 1; if (inBush(st, p)) f |= 2; if (p.stunT > 0) f |= 4; if (p.shield > 0) f |= 8; if (p.hyperT > 0) f |= 16; if (p.trans) f |= 32;
      if (st.ball && st.ball.carrier === p.id) f |= 64; if (p.slowT > 0) f |= 128; if (p.speedT > 0) f |= 256; if (p.air) f |= 512; if (p.disconnected) f |= 1024;
      const o = { i: p.id, x: r2(p.x), y: r2(p.y), a: r2(p.ang), h: Math.round(p.hp), m: p.maxHp, f };
      if (p.air) o.z = r2(Math.sin(Math.min(1, p.air.t / p.air.dur) * PI) * 2.5);
      if (p.trans) o.sz = p.trans.sizeMult;
      if (p.summon) { o.sm = p.summon.kind; o.o = p.owner; o.t = p.team; o.c = p.b.color; }
      if (p.gems) o.g = p.gems; if (p.cubes) o.cb = p.cubes; if (p.dead && p.respawnT > 0) o.rt = r2(p.respawnT);
      if (p.team === vt) { o.am = r2(p.ammo + p.reloadT / p.b.stats.reload); o.s = r2(p.superC); o.hc = r2(p.hyperC); o.gd = p.gadgets; o.gc = r2(p.gadgetCd); }
      if (p.id === viewerId) o.sq = p.lastSeq;
      pl.push(o);
    }
    const snap = { tk: st.tick, tm: r2(st.time), p: pl,
      pr: st.projectiles.map((q) => ({ i: q.id, x: r2(q.x), y: r2(q.y), vx: r2(q.vx), vy: r2(q.vy), r: q.r, t: q.team, c: q.color, s: q.src })),
      ar: st.areas.map((a) => ({ i: a.id, x: r2(a.x), y: r2(a.y), r: a.r, t: a.team, h: a.heal > 0 ? 1 : 0, c: a.color })),
      pk: st.pickups.map((g) => ({ i: g.id, k: g.kind, x: r2(g.x), y: r2(g.y) })),
      ev: st.events.slice(), sc: st.score.slice(), ps: st.pause > 0 ? r2(st.pause) : 0 };
    if (st.ball) snap.b = { x: r2(st.ball.x), y: r2(st.ball.y), c: st.ball.carrier };
    if (st.safes.length) snap.sf = st.safes.map((s) => ({ t: s.team, h: s.hp, m: s.maxHp }));
    if (st.countdown) snap.cd = { t: st.countdown.team, s: r2(st.countdown.t) };
    if (st.gas && gasActive(st)) { const g = gasRect(st); snap.gs = [r2(g.x0), r2(g.y0), r2(g.x1), r2(g.y1)]; }
    if (st.mode === 'knockout') snap.rd = st.round;
    if (st.maxTime) snap.tl = Math.max(0, Math.round(st.maxTime - st.time));
    if (st.mode === 'showdown' || st.mode === 'duoshowdown') snap.al = new Set(st.players.filter((p) => !p.summon && (!p.dead || p.respawnT > 0)).map((p) => p.team)).size;
    if (st.over) snap.res = st.result;
    return snap;
  }
  function currentRows(st) { const rows = []; for (let r = 0; r < st.h; r++) { let s = ''; for (let c = 0; c < st.w; c++) { const t = st.grid[r * st.w + c]; const o = (st.map.rows[r] || '')[c]; s += o && MARKERS.indexOf(o) >= 0 && (t === T.FLOOR || t === T.SAFE) ? o : T2CHAR[t]; } rows.push(s); } return rows; }
  function initPayload(st, viewerId) {
    const v = st.players.find((p) => p.id === viewerId);
    return { mode: st.mode, modeName: st.md.name, map: { id: st.map.id, name: st.map.name, rows: currentRows(st), deco: st.map.deco }, you: viewerId, team: v ? v.team : 0, maxTime: st.maxTime,
      players: st.players.filter((p) => !p.summon).map((p) => ({ id: p.id, name: p.name, team: p.team, isBot: p.isBot, diff: p.isBot ? p.diff : undefined, brawler: p.b, level: p.level, skin: p.skin, dummy: p.dummy })) };
  }

  return { TICK, T, CHAR2T, T2CHAR, EFFECT_SPECS, PASSIVES, RARITIES, STAT_SPECS, BUILTIN_BRAWLERS, MAPS, MODES, BOT_DIFF,
    effectDefaults, defaultBrawlerTemplate, validateBrawler, validateMap, createMatch, setInput, step, snapshot, initPayload,
    moveCircle, resolveCircle, tileAt, blocksMove, findPath, parseMap, lineOfSight, effRange, mirror };
});
