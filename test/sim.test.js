const S = require('../public/sim.js');
for (const k in S.MAPS) { const m = S.MAPS[k]; const w = m.rows[0].length; const bad = m.rows.filter(r => r.length !== w); const v = S.validateMap(Object.assign({}, m, {mode: m.mode})); console.log('map', k, w + 'x' + m.rows.length, bad.length ? 'BAD ROWS' : 'ok', v.ok ? '' : v.errors); }
for (const b of S.BUILTIN_BRAWLERS) { const v = S.validateBrawler(b); console.log('brawler', b.id, 'score', v.score, v.balanced ? 'balanced' : 'UNBALANCED', v.errors.join(',')); }
const op = S.validateBrawler(Object.assign(S.defaultBrawlerTemplate(), { stats: { hp: 12000, speed: 4.5, reload: 0.4, ammo: 6, superCost: 1000 } }));
console.log('overpowered score', op.score, op.balanced);
const diffs = ['easy','normal','hard','expert'];
for (const mode of Object.keys(S.MODES)) {
  const md = S.MODES[mode]; const n = mode === 'training' ? 4 : md.teams * md.size; const players = [];
  for (let i = 0; i < n; i++) players.push({ id: 'p' + i, name: 'Bot' + i, team: mode==='training' ? (i===0?0:1) : i % 2, isBot: true, difficulty: diffs[i % 4], brawler: S.BUILTIN_BRAWLERS[i % 8], level: 1 + (i % 11) });
  const st = S.createMatch({ mode, players, seed: 42 });
  const t0 = Date.now(); let steps = 0, evs = {};
  while (!st.over && steps < 20 * 360) { S.step(st); steps++; for (const e of st.events) evs[e.k] = (evs[e.k] || 0) + 1; if (steps % 200 === 0) S.snapshot(st, 'p0'); }
  const snap = JSON.stringify(S.snapshot(st, 'p0'));
  console.log(mode.padEnd(12), 'over', st.over, st.result && st.result.reason, 'winner', st.result && st.result.winner, 'time', st.time.toFixed(0) + 's', 'score', st.score, 'ms', Date.now() - t0, 'snapBytes', snap.length, JSON.stringify(evs));
}
