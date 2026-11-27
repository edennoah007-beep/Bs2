// Gemfall Arena — characters (built-in + imported models), Auto-Animate AI rigging, and the custom brawler editor.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { saveDownload } from './multiplayer.js';

const S = window.BrawlSim;
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const MAX_FILE = 15 * 1024 * 1024;

/* ============================ Model storage ============================ */
export const ModelStore = {
  db: null, urls: {},
  open() {
    if (this.db) return Promise.resolve(this.db);
    return new Promise((res, rej) => { const r = indexedDB.open('gemfall', 1); r.onupgradeneeded = () => r.result.createObjectStore('blobs'); r.onsuccess = () => { this.db = r.result; res(this.db); }; r.onerror = () => rej(r.error); });
  },
  async put(id, blob) { const db = await this.open(); return new Promise((res, rej) => { const tx = db.transaction('blobs', 'readwrite'); tx.objectStore('blobs').put(blob, id); tx.oncomplete = () => res(id); tx.onerror = () => rej(tx.error); }); },
  async get(id) { const db = await this.open(); return new Promise((res) => { const tx = db.transaction('blobs', 'readonly'); const q = tx.objectStore('blobs').get(id); q.onsuccess = () => res(q.result || null); q.onerror = () => res(null); }); },
  async url(id) { if (this.urls[id]) return this.urls[id]; const b = await this.get(id); if (!b) return null; return (this.urls[id] = URL.createObjectURL(b)); }
};
export async function resolveUrl(url, base) {
  if (!url) return null;
  if (url.startsWith('idb:')) return ModelStore.url(url.slice(4));
  if (url.startsWith('/api/')) return (base || '') + url;
  return url;
}

/* ============================ Model loading ============================ */
const gltfCache = new Map();
const gltfLoader = new GLTFLoader();
export function loadGLTF(url) {
  if (!gltfCache.has(url)) gltfCache.set(url, new Promise((res, rej) => gltfLoader.load(url, res, undefined, rej)));
  return gltfCache.get(url);
}
/** Import user files (GLB/GLTF/FBX/OBJ + optional bin/textures). Returns {scene, animations}. */
export async function importFiles(files) {
  const list = [...files];
  for (const f of list) if (f.size > MAX_FILE) throw new Error(`${f.name} is larger than 15 MB`);
  const main = list.find((f) => /\.(glb|gltf|fbx|obj)$/i.test(f.name));
  const tex = list.find((f) => /\.(png|jpe?g)$/i.test(f.name));
  const blobMap = {}; for (const f of list) blobMap[f.name.toLowerCase()] = URL.createObjectURL(f);
  const manager = new THREE.LoadingManager();
  manager.setURLModifier((u) => { const name = decodeURIComponent(u.split('/').pop().split('?')[0]).toLowerCase(); return blobMap[name] || u; });
  if (!main) { if (tex) return { textureOnly: blobMap[tex.name.toLowerCase()], textureFile: tex }; throw new Error('Choose a GLB, GLTF, FBX or OBJ file (and optional PNG textures)'); }
  const ext = main.name.split('.').pop().toLowerCase(); const url = blobMap[main.name.toLowerCase()];
  let scene, animations = [];
  if (ext === 'glb' || ext === 'gltf') { const g = await new Promise((res, rej) => new GLTFLoader(manager).load(url, res, undefined, rej)); scene = g.scene; animations = g.animations; }
  else if (ext === 'fbx') { const { FBXLoader } = await import('three/addons/loaders/FBXLoader.js'); scene = await new Promise((res, rej) => new FBXLoader(manager).load(url, res, undefined, rej)); animations = scene.animations || []; }
  else { const { OBJLoader } = await import('three/addons/loaders/OBJLoader.js'); scene = await new Promise((res, rej) => new OBJLoader(manager).load(url, res, undefined, rej)); }
  if (tex) {
    const t = await new THREE.TextureLoader().loadAsync(blobMap[tex.name.toLowerCase()]); t.colorSpace = THREE.SRGBColorSpace; t.flipY = ext === 'glb' || ext === 'gltf' ? false : true;
    scene.traverse((o) => { if (o.isMesh) { const mats = Array.isArray(o.material) ? o.material : [o.material]; o.material = mats.map((m) => { const n = new THREE.MeshStandardMaterial({ map: t, roughness: 0.8 }); return n; }); if (o.material.length === 1) o.material = o.material[0]; } });
  }
  scene.traverse((o) => { if (o.isMesh && o.material) { const mats = Array.isArray(o.material) ? o.material : [o.material]; for (const m of mats) if (m.map) m.map.colorSpace = THREE.SRGBColorSpace; } });
  return { scene, animations, ext, name: main.name };
}
/** Convert any imported model to a single GLB blob so every player only needs GLTFLoader. */
export function exportGLB(scene, animations) {
  return new Promise((res, rej) => new GLTFExporter().parse(scene, (r) => res(new Blob([r], { type: 'model/gltf-binary' })), rej, { binary: true, animations: animations || [], onlyVisible: true, maxTextureSize: 1024 }));
}

/* ============================ Auto-Animate AI ============================
 * Scans the skeleton (bone names first, geometry as fallback), classifies
 * hips/spine/head/arms/legs and procedurally generates idle, run, attack,
 * super, hit and victory motion. Meshes without bones get body-level motion.
 * Runs entirely on-device — no paid AI API.
 */
const SIDE = (n) => { const s = n.toLowerCase().replace(/mixamorig\d*:?|bip\d*|def[-_]|armature/g, ''); if (/left/.test(s)) return 'L'; if (/right/.test(s)) return 'R'; const tk = s.split(/[\s_.:\-|]+/); if (tk.includes('l')) return 'L'; if (tk.includes('r')) return 'R'; if (/(^|[^a-z])l[a-z]/.test(s) && /^l(?=[A-Z_])/.test(n)) return 'L'; if (/^r(?=[A-Z_])/.test(n)) return 'R'; return ''; };
const ROLE = (n) => {
  const s = n.toLowerCase().replace(/mixamorig\d*:?/g, '');
  if (/fore.?arm|lower.?arm|elbow/.test(s)) return 'forearm';
  if (/hand|wrist|finger|thumb|index|pinky|ring|middle/.test(s)) return 'hand';
  if (/up.?leg|thigh|upper.?leg/.test(s)) return 'thigh';
  if (/calf|shin|knee|lower.?leg/.test(s) || /(^|[^p])leg/.test(s)) return 'shin';
  if (/foot|ankle|toe/.test(s)) return 'foot';
  if (/clavicle|shoulder|collar/.test(s)) return 'shoulder';
  if (/upper.?arm|arm/.test(s)) return 'arm';
  if (/head/.test(s)) return 'head';
  if (/neck/.test(s)) return 'neck';
  if (/spine|chest|torso|abdomen|back/.test(s)) return 'spine';
  if (/hip|pelvis|root/.test(s)) return 'hips';
  return '';
};
export class AutoAnimator {
  constructor(model, style) {
    this.model = model; this.style = Object.assign({ bounce: 1, swing: 1, speed: 1 }, style || {}); this.rig = {}; this.mode = 'body'; this.report = '';
    this.analyze();
  }
  analyze() {
    const bones = []; this.model.traverse((o) => { if (o.isBone) bones.push(o); });
    if (bones.length < 3) { this.mode = 'body'; this.report = 'No skeleton found → body motion (bounce, lean, squash & stretch).'; return; }
    this.model.updateWorldMatrix(true, true);
    const box = new THREE.Box3().setFromObject(this.model); const H = Math.max(0.001, box.max.y - box.min.y); const inv = new THREE.Matrix4().copy(this.model.matrixWorld).invert();
    const pos = new Map(); for (const b of bones) pos.set(b, new THREE.Vector3().setFromMatrixPosition(b.matrixWorld).applyMatrix4(inv));
    const minY = Math.min(...[...pos.values()].map((p) => p.y));
    const rig = { arm: {}, forearm: {}, thigh: {}, shin: {} }; let byName = 0;
    for (const b of bones) {
      const r = ROLE(b.name); const sd = SIDE(b.name);
      if (['arm', 'forearm', 'thigh', 'shin'].includes(r) && sd) { if (!rig[r][sd]) { rig[r][sd] = b; byName++; } }
      else if (['hips', 'spine', 'head', 'neck'].includes(r) && !rig[r]) { rig[r] = b; byName++; }
    }
    // geometric fallback for unnamed rigs
    const rel = (b) => { const p = pos.get(b); return { x: p.x, y: (p.y - minY) / H }; };
    if (!rig.thigh.L || !rig.thigh.R) {
      const cand = bones.filter((b) => { const r = rel(b); return r.y > 0.25 && r.y < 0.62 && Math.abs(r.x) > 0.02 * H && b.children.some((c) => c.isBone && rel(c).y < r.y - 0.1); });
      for (const sd of ['L', 'R']) { const side = cand.filter((b) => (rel(b).x > 0) === (sd === 'L')).sort((a, b) => Math.abs(rel(a).y - 0.5) - Math.abs(rel(b).y - 0.5)); if (side[0] && !rig.thigh[sd]) { rig.thigh[sd] = side[0]; rig.shin[sd] = side[0].children.find((c) => c.isBone); } }
    }
    if (!rig.arm.L || !rig.arm.R) {
      const cand = bones.filter((b) => { const r = rel(b); return r.y > 0.5 && r.y < 0.92 && Math.abs(r.x) > 0.08 * H && b.children.some((c) => c.isBone && Math.abs(rel(c).x) > Math.abs(r.x)); });
      for (const sd of ['L', 'R']) { const side = cand.filter((b) => (rel(b).x > 0) === (sd === 'L')).sort((a, b) => Math.abs(rel(a).x) - Math.abs(rel(b).x)); if (side[0] && !rig.arm[sd]) { rig.arm[sd] = side[0]; rig.forearm[sd] = side[0].children.find((c) => c.isBone); } }
    }
    if (!rig.head) rig.head = bones.slice().sort((a, b) => pos.get(b).y - pos.get(a).y)[0];
    if (!rig.hips) rig.hips = bones.find((b) => b.children.filter((c) => c.isBone).length >= 3) || bones[0];
    this.rig = rig; this.mode = 'bones';
    this.rest = new Map(); for (const b of bones) this.rest.set(b, b.quaternion.clone());
    // detect T-pose arms (arm direction near horizontal) so we can lower them
    this.armDown = {};
    for (const sd of ['L', 'R']) { const a = rig.arm[sd], f = rig.forearm[sd]; if (a && f) { const d = pos.get(f).clone().sub(pos.get(a)).normalize(); this.armDown[sd] = Math.abs(d.y) < 0.55 ? -Math.sign(d.x || 1) * 1.15 : 0; } }
    const found = ['hips', 'spine', 'head'].filter((k) => rig[k]).length + ['arm', 'thigh'].reduce((s, k) => s + Object.keys(rig[k]).length, 0);
    this.report = `AI rig scan: ${bones.length} bones → found ${found} key joints (${rig.thigh.L && rig.thigh.R ? 'legs ✓' : 'legs ✗'}, ${rig.arm.L && rig.arm.R ? 'arms ✓' : 'arms ✗'}, ${rig.head ? 'head ✓' : 'head ✗'}) using ${byName >= 4 ? 'bone names' : 'body geometry'}. Generated: idle, run, attack, super, hit, victory.`;
  }
  rotate(bone, axisLocal, angle, extra) {
    if (!bone || !bone.parent) return;
    const rest = this.rest.get(bone); if (!rest) return;
    const cq = this._cq || (this._cq = new THREE.Quaternion()); this.model.parent.getWorldQuaternion(cq);
    const R = new THREE.Quaternion().setFromAxisAngle(axisLocal.clone().applyQuaternion(cq), angle);
    if (extra) R.multiply(new THREE.Quaternion().setFromAxisAngle(extra.axis.clone().applyQuaternion(cq), extra.angle));
    const pw = new THREE.Quaternion(); bone.parent.getWorldQuaternion(pw);
    bone.quaternion.copy(pw.clone().invert().multiply(R).multiply(pw)).multiply(rest);
  }
  update(dt, st, inner) {
    const s = this.style; const t = st.t * s.speed; const mv = st.moving ? 1 : 0;
    const phase = st.phase; const sw = Math.sin(phase) * 0.75 * s.swing * mv;
    const atk = st.attackT > 0 ? Math.sin((1 - st.attackT / 0.3) * Math.PI) : 0;
    const sup = st.superT > 0 ? 1 - st.superT / 0.6 : 0;
    const vic = st.victory ? 1 : 0; const hit = st.hitT > 0 ? st.hitT / 0.25 : 0;
    // body-level motion (always)
    inner.position.y = (mv ? Math.abs(Math.sin(phase)) * 0.09 : Math.sin(t * 2) * 0.012) * s.bounce + (vic ? Math.abs(Math.sin(t * 5)) * 0.35 : 0);
    inner.rotation.x = mv * 0.12 * s.swing - hit * 0.35 + atk * 0.15;
    inner.rotation.z = this.mode === 'body' ? Math.sin(phase) * 0.12 * s.swing * mv : 0;
    inner.rotation.y = sup > 0 ? sup * Math.PI * 2 : vic ? t * 2 : 0;
    const sq = this.mode === 'body' ? 1 + (mv ? Math.sin(phase * 2) * 0.05 : Math.sin(t * 2) * 0.02) * s.bounce + atk * 0.08 : 1;
    inner.scale.set(1 / Math.sqrt(sq), sq, 1 / Math.sqrt(sq));
    if (this.mode !== 'bones') return;
    const X = new THREE.Vector3(1, 0, 0), Z = new THREE.Vector3(0, 0, 1), Y = new THREE.Vector3(0, 1, 0);
    const r = this.rig;
    if (r.hips) this.rotate(r.hips, Y, Math.sin(phase) * 0.12 * mv);
    if (r.spine) this.rotate(r.spine, X, mv * 0.1 + Math.sin(t * 2) * 0.03 - hit * 0.3 + atk * 0.2);
    if (r.head) this.rotate(r.head, Y, Math.sin(t * 0.7) * 0.15 * (1 - mv));
    for (const sd of ['L', 'R']) {
      const sg = sd === 'L' ? 1 : -1;
      this.rotate(r.thigh[sd], X, sw * sg * 0.9);
      this.rotate(r.shin[sd], X, mv * Math.max(0, Math.sin(phase + (sg > 0 ? 0 : Math.PI) - 0.6)) * 0.9 * s.swing);
      const down = this.armDown[sd] || 0; const lower = down ? { axis: Z, angle: down * (1 - vic * 1.6) } : null;
      let armA = -sw * sg * 0.8;
      if (sd === 'R') armA -= atk * 1.5 + sup * 2.5;
      if (vic) armA = -2.6;
      this.rotate(r.arm[sd], X, armA, lower);
      this.rotate(r.forearm[sd], X, -0.3 - mv * 0.3 - (sd === 'R' ? atk * 0.4 : 0));
    }
  }
}

/* ============================ Characters ============================ */
const SKIN_TINT = [null, { c: '#39ffea', e: 0.55 }, { c: '#ffcc33', e: 0.1, metal: 0.8 }, { c: '#2c2340', e: 0.35, ec: '#b26bff' }, { c: '#ff9ad5', e: 0.05 }, { c: '#bfeeff', e: 0.25, ec: '#7fd8ff' }];
function mat(color, opt = {}) {
  const q = window.GF_QUALITY || 'medium';
  const m = q === 'low' ? new THREE.MeshLambertMaterial({ color }) : new THREE.MeshToonMaterial({ color });
  if (opt.emissive) { m.emissive = new THREE.Color(opt.emissive); m.emissiveIntensity = opt.ei || 0.4; }
  return m;
}
function buildBuiltin(def, skin) {
  const look = def.look || {}; const tint = SKIN_TINT[skin] || null;
  const main = tint ? tint.c : def.color; const g = new THREE.Group(); const mats = [];
  const M = (c, o) => { const m = mat(c, o); mats.push(m); return m; };
  const bodyM = M(main, tint && tint.e ? { emissive: tint.ec || main, ei: tint.e } : {});
  const darkM = M(new THREE.Color(main).multiplyScalar(0.55)); const skinM = M('#ffe0bd'); const whiteM = M('#ffffff'); const blackM = M('#1a1a2a'); const accM = M(tint && tint.ec ? tint.ec : '#ffffff');
  const body = new THREE.Group(); g.add(body);
  let torso;
  if (look.body === 'block') torso = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.62, 0.55), bodyM);
  else if (look.body === 'slim') torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.24, 0.42, 4, 10), bodyM);
  else torso = new THREE.Mesh(new THREE.SphereGeometry(0.38, 16, 12), bodyM);
  torso.position.y = 0.62; torso.castShadow = true; body.add(torso);
  const head = new THREE.Group(); head.position.y = 1.05; body.add(head);
  const skull = new THREE.Mesh(new THREE.SphereGeometry(0.3, 16, 12), skinM); skull.castShadow = true; head.add(skull);
  for (const sx of [-0.11, 0.11]) { const e = new THREE.Mesh(new THREE.SphereGeometry(0.075, 10, 8), whiteM); e.position.set(sx, 0.04, 0.25); head.add(e); const p = new THREE.Mesh(new THREE.SphereGeometry(0.04, 8, 6), blackM); p.position.set(sx, 0.04, 0.315); head.add(p); }
  const hat = look.hat;
  if (hat === 'antenna') { const s = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.3), darkM); s.position.y = 0.4; head.add(s); const b = new THREE.Mesh(new THREE.SphereGeometry(0.07, 8, 6), M('#fff36b', { emissive: '#fff36b', ei: 0.8 })); b.position.y = 0.57; head.add(b); }
  else if (hat === 'helmet') { const h = new THREE.Mesh(new THREE.SphereGeometry(0.33, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), darkM); h.position.y = 0.04; head.add(h); }
  else if (hat === 'halo') { const h = new THREE.Mesh(new THREE.TorusGeometry(0.22, 0.035, 6, 20), M('#fff7a8', { emissive: '#fff7a8', ei: 0.9 })); h.rotation.x = Math.PI / 2; h.position.y = 0.45; head.add(h); }
  else if (hat === 'hood') { const h = new THREE.Mesh(new THREE.ConeGeometry(0.36, 0.55, 12), darkM); h.position.y = 0.2; h.rotation.x = -0.25; head.add(h); }
  else if (hat === 'crown') { const h = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.17, 0.16, 8, 1, true), M('#bff4ff', { emissive: '#9ef0ff', ei: 0.6 })); h.position.y = 0.33; head.add(h); }
  else if (hat === 'goggles') { const h = new THREE.Mesh(new THREE.TorusGeometry(0.29, 0.05, 6, 20), darkM); h.position.y = 0.1; head.add(h); for (const sx of [-0.11, 0.11]) { const l = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.06, 12), M('#6be3ff', { emissive: '#6be3ff', ei: 0.5 })); l.rotation.x = Math.PI / 2; l.position.set(sx, 0.12, 0.27); head.add(l); } }
  else if (hat === 'horns') { for (const sx of [-1, 1]) { const h = new THREE.Mesh(new THREE.ConeGeometry(0.07, 0.3, 8), whiteM); h.position.set(sx * 0.2, 0.28, 0); h.rotation.z = -sx * 0.5; head.add(h); } }
  else if (hat === 'visor') { const h = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.1, 0.2), M('#ff5d5d', { emissive: '#ff5d5d', ei: 0.6 })); h.position.set(0, 0.06, 0.2); head.add(h); }
  const limb = (x, y, len, m, r = 0.09) => { const pivot = new THREE.Group(); pivot.position.set(x, y, 0); const l = new THREE.Mesh(new THREE.CapsuleGeometry(r, len, 3, 8), m); l.position.y = -len / 2 - r * 0.5; l.castShadow = true; pivot.add(l); body.add(pivot); return pivot; };
  const armL = limb(0.42, 0.85, 0.32, bodyM, 0.085), armR = limb(-0.42, 0.85, 0.32, bodyM, 0.085);
  const legL = limb(0.16, 0.36, 0.2, darkM, 0.1), legR = limb(-0.16, 0.36, 0.2, darkM, 0.1);
  const weapon = new THREE.Group(); weapon.position.set(0, -0.45, 0.1); armR.add(weapon);
  const wm = M('#5a5f73'), wa = accM; const wt = look.weapon;
  const add = (geo, m, x, y, z, rx = 0) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); o.rotation.x = rx; weapon.add(o); return o; };
  if (wt === 'blaster') { add(new THREE.BoxGeometry(0.14, 0.14, 0.42), wm, 0, 0, 0.18); add(new THREE.CylinderGeometry(0.05, 0.05, 0.1), M('#6be3ff', { emissive: '#6be3ff', ei: 1 }), 0, 0, 0.42, Math.PI / 2); }
  else if (wt === 'fists') { add(new THREE.SphereGeometry(0.15, 10, 8), M('#ffb347'), 0, 0.05, 0.05); }
  else if (wt === 'wand') { add(new THREE.CylinderGeometry(0.025, 0.025, 0.55), M('#8b5a2b'), 0, 0, 0.2, Math.PI / 2); add(new THREE.OctahedronGeometry(0.09), M('#7dff9b', { emissive: '#7dff9b', ei: 1 }), 0, 0, 0.5); }
  else if (wt === 'blades') { add(new THREE.BoxGeometry(0.04, 0.08, 0.55), M('#d8d8ff', { emissive: '#a35cff', ei: 0.4 }), 0, 0, 0.3); }
  else if (wt === 'staff') { add(new THREE.CylinderGeometry(0.03, 0.03, 0.9), M('#7aa7c7'), 0, 0.2, 0.1); add(new THREE.IcosahedronGeometry(0.11), M('#bff4ff', { emissive: '#9ef0ff', ei: 1 }), 0, 0.66, 0.1); }
  else if (wt === 'wrench') { add(new THREE.BoxGeometry(0.06, 0.06, 0.5), wm, 0, 0, 0.22); add(new THREE.TorusGeometry(0.08, 0.03, 6, 10, Math.PI * 1.5), wm, 0, 0, 0.5); }
  else if (wt === 'hammer') { add(new THREE.CylinderGeometry(0.03, 0.03, 0.6), M('#8b5a2b'), 0, 0, 0.2, Math.PI / 2); add(new THREE.BoxGeometry(0.3, 0.2, 0.2), M('#ff4d6d'), 0, 0, 0.5); }
  else if (wt === 'rifle') { add(new THREE.BoxGeometry(0.08, 0.1, 0.8), wm, 0, 0, 0.3); add(new THREE.CylinderGeometry(0.04, 0.04, 0.18), M('#ffe8a3', { emissive: '#ffe8a3', ei: 0.6 }), 0, 0.09, 0.25, Math.PI / 2); }
  else add(new THREE.BoxGeometry(0.12, 0.12, 0.35), wm, 0, 0, 0.15);
  weapon.traverse((o) => { if (o.isMesh) o.castShadow = true; });
  return { group: g, parts: { body, head, armL, armR, legL, legR, weapon }, mats };
}
function animateBuiltin(parts, st, inner) {
  const mv = st.moving ? 1 : 0; const ph = st.phase; const sw = Math.sin(ph) * 0.8 * mv;
  const atk = st.attackT > 0 ? Math.sin((1 - st.attackT / 0.3) * Math.PI) : 0; const sup = st.superT > 0 ? 1 - st.superT / 0.6 : 0; const vic = st.victory ? 1 : 0; const hit = st.hitT > 0 ? st.hitT / 0.25 : 0;
  parts.legL.rotation.x = sw; parts.legR.rotation.x = -sw;
  parts.armL.rotation.x = -sw * 0.8; parts.armR.rotation.x = vic ? -2.8 : -(Math.PI / 2.2) * (0.35 + atk * 0.65) + sw * 0.3 * (1 - atk);
  if (vic) parts.armL.rotation.x = -2.8;
  parts.armL.rotation.z = vic ? 0.3 : 0.15; parts.armR.rotation.z = -0.15;
  parts.body.position.y = (mv ? Math.abs(Math.sin(ph)) * 0.08 : Math.sin(st.t * 2) * 0.015) + (vic ? Math.abs(Math.sin(st.t * 5)) * 0.35 : 0);
  parts.head.rotation.y = mv ? 0 : Math.sin(st.t * 0.8) * 0.25;
  inner.rotation.x = mv * 0.1 - hit * 0.35; inner.rotation.y = sup > 0 ? sup * Math.PI * 2 : vic ? st.t * 2 : 0;
}

export class Character {
  constructor(def, skin = 0, base = '') {
    this.def = def; this.skin = skin; this.root = new THREE.Group(); this.inner = new THREE.Group(); this.root.add(this.inner);
    this.st = { t: Math.random() * 10, phase: 0, moving: false, attackT: 0, superT: 0, hitT: 0, victory: false };
    this.flashT = 0; this.mats = []; this.mixer = null; this.actions = {}; this.auto = null;
    this.useBuiltin();
    if (def.model && def.model.type === 'custom' && def.model.url) this.ready = this.loadCustom(base).catch((e) => console.warn('model load failed, using built-in look', e));
    else this.ready = Promise.resolve();
  }
  useBuiltin() {
    const b = buildBuiltin(this.def, this.skin); this.clearInner(); this.inner.add(b.group); this.parts = b.parts; this.mats = b.mats; this.kind = 'builtin';
    if (this.def.model && this.def.model.texture && this.def.model.type !== 'custom') resolveUrl(this.def.model.texture).then((u) => u && new THREE.TextureLoader().loadAsync(u).then((t) => { t.colorSpace = THREE.SRGBColorSpace; for (const m of this.mats.slice(0, 1)) { m.map = t; m.color.set('#ffffff'); m.needsUpdate = true; } }));
  }
  clearInner() { while (this.inner.children.length) this.inner.remove(this.inner.children[0]); if (this.mixer) this.mixer.stopAllAction(); this.mixer = null; this.auto = null; }
  async loadCustom(base) { const url = await resolveUrl(this.def.model.url, base); if (!url) return; const g = await loadGLTF(url); this.setModel(SkeletonUtils.clone(g.scene), g.animations); }
  setModel(obj, animations) {
    const m = this.def.model || {}; this.clearInner();
    const holder = new THREE.Group(); holder.add(obj);
    obj.updateWorldMatrix(true, true);
    const box = new THREE.Box3().setFromObject(obj); const size = box.getSize(new THREE.Vector3()); const h = Math.max(size.y, 0.0001);
    const k = (1.35 * (m.scale || 1)) / h; obj.scale.multiplyScalar(k);
    obj.updateWorldMatrix(true, true); const box2 = new THREE.Box3().setFromObject(obj); const c = box2.getCenter(new THREE.Vector3());
    obj.position.x -= c.x; obj.position.z -= c.z; obj.position.y -= box2.min.y;
    holder.rotation.y = ((m.rotY || 0) * Math.PI) / 180;
    this.mats = [];
    obj.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.frustumCulled = false; const ms = Array.isArray(o.material) ? o.material : [o.material]; o.material = ms.map((x) => { const n = x.clone(); this.mats.push(n); return n; }); if (o.material.length === 1) o.material = o.material[0]; } });
    this.inner.add(holder); this.kind = 'custom'; this.parts = null; this.clips = (animations || []).map((a) => a.name);
    const map = Object.assign({}, m.clips || {});
    const guess = (re) => (animations || []).find((a) => re.test(a.name));
    for (const [slot, re] of [['idle', /idle|stand|breath/i], ['run', /run|walk|jog|move|sprint/i], ['attack', /attack|shoot|punch|slash|fire|cast/i], ['victory', /victory|win|dance|cheer|celebrat/i], ['hit', /hit|hurt|damage/i]]) if (!map[slot]) { const a = guess(re); if (a) map[slot] = a.name; }
    const useClips = animations && animations.length && (map.run || map.idle) && m.autoAnimate === false;
    if (useClips || (animations && animations.length && m.autoAnimate === false)) {
      this.mixer = new THREE.AnimationMixer(obj);
      for (const slot in map) { const clip = animations.find((a) => a.name === map[slot]); if (clip) { const act = this.mixer.clipAction(clip); if (slot === 'attack' || slot === 'hit') { act.setLoop(THREE.LoopOnce, 1); act.clampWhenFinished = false; } this.actions[slot] = act; } }
      this.cur = null; this.play(this.actions.idle ? 'idle' : 'run');
    }
    if (!this.mixer) this.auto = new AutoAnimator(obj, m.animStyle);
    this.holder = holder;
    return this.auto ? this.auto.report : 'Using the model\'s own animation clips: ' + Object.keys(this.actions).join(', ');
  }
  play(slot) { const a = this.actions[slot]; if (!a || this.cur === slot) return; const prev = this.cur && this.actions[this.cur]; a.reset().fadeIn(0.15).play(); if (prev) prev.fadeOut(0.15); this.cur = slot; }
  trigger(kind) {
    if (kind === 'attack') this.st.attackT = 0.3; else if (kind === 'super') this.st.superT = 0.6; else if (kind === 'hit') { this.st.hitT = 0.25; this.flashT = 0.12; } else if (kind === 'victory') this.st.victory = true;
    if (this.mixer && this.actions[kind]) { const a = this.actions[kind]; a.reset().play(); }
  }
  update(dt, moving, speed = 1) {
    const st = this.st; st.t += dt; st.moving = moving; st.phase += dt * (moving ? 11 * speed : 0) * ((this.def.model && this.def.model.animStyle && this.def.model.animStyle.speed) || 1);
    st.attackT = Math.max(0, st.attackT - dt); st.superT = Math.max(0, st.superT - dt); st.hitT = Math.max(0, st.hitT - dt);
    if (this.mixer) { this.play(st.victory && this.actions.victory ? 'victory' : moving && this.actions.run ? 'run' : this.actions.idle ? 'idle' : 'run'); this.mixer.update(dt); if (!this.actions.idle && !moving && this.actions.run) this.actions.run.timeScale = 0.2; else if (this.actions.run) this.actions.run.timeScale = 1; this.inner.rotation.y = st.superT > 0 ? (1 - st.superT / 0.6) * Math.PI * 2 : 0; }
    else if (this.auto) this.auto.update(dt, st, this.inner);
    else if (this.parts) animateBuiltin(this.parts, st, this.inner);
    if (this.flashT > 0 || this._flashing) { this.flashT -= dt; const on = this.flashT > 0; this._flashing = on; for (const m of this.mats) { if (!m.emissive) continue; if (on) { if (m.userData.e0 === undefined) { m.userData.e0 = m.emissive.getHex(); m.userData.ei0 = m.emissiveIntensity; } m.emissive.set('#ffffff'); m.emissiveIntensity = 0.8; } else if (m.userData.e0 !== undefined) { m.emissive.setHex(m.userData.e0); m.emissiveIntensity = m.userData.ei0; delete m.userData.e0; } } }
  }
  setOpacity(o) { for (const m of this.mats) { m.transparent = o < 1; m.opacity = o; } }
}

/* ============================ Editor UI ============================ */
const LOOKS = { body: ['round', 'block', 'slim'], hat: ['none', 'antenna', 'helmet', 'halo', 'hood', 'crown', 'goggles', 'horns', 'visor'], weapon: ['blaster', 'fists', 'wand', 'blades', 'staff', 'wrench', 'hammer', 'rifle'] };
const getPath = (o, p) => p.split('.').reduce((a, k) => (a == null ? a : a[k]), o);
const setPath = (o, p, v) => { const ks = p.split('.'); let a = o; for (let i = 0; i < ks.length - 1; i++) a = a[ks[i]]; a[ks[ks.length - 1]] = v; };

export class BrawlerEditor {
  constructor(app, el) { this.app = app; this.el = el; this.tab = 'model'; this.def = null; this.preview = null; this.files = null; this.importScene = null; }
  open(def) {
    this.def = JSON.parse(JSON.stringify(def || S.defaultBrawlerTemplate()));
    if (!this.def.model) this.def.model = S.defaultBrawlerTemplate().model; if (!this.def.sounds) this.def.sounds = {}; this.def.custom = true;
    if (!String(this.def.id).startsWith('custom_')) this.def.id = 'custom_' + Math.random().toString(36).slice(2, 10);
    this.el.innerHTML = `<div class="ed-wrap"><div class="ed-top"><button class="btn small" data-ed="close">← Back</button><b>Brawler Creator</b><span class="ed-score" id="edScore"></span></div>
      <div class="ed-body"><div class="ed-preview"><canvas id="edCanvas"></canvas><div class="ed-anim">${['idle', 'run', 'attack', 'super', 'hit', 'victory'].map((a) => `<button class="chip" data-ed="anim" data-a="${a}">${a}</button>`).join('')}</div><div class="ed-report" id="edReport"></div></div>
      <div class="ed-panel"><div class="tabs">${[['model', 'Model'], ['stats', 'Stats'], ['attack', 'Attack'], ['super', 'Super'], ['gadget', 'Gadget'], ['passive', 'Passive+Hyper'], ['sounds', 'Sounds'], ['save', 'Save & Test']].map(([k, l]) => `<button class="tab" data-ed="tab" data-t="${k}">${l}</button>`).join('')}</div><div class="ed-content" id="edContent"></div></div></div></div>`;
    this.el.classList.add('show');
    this.el.onclick = (e) => this.onClick(e); this.el.oninput = (e) => this.onInput(e); this.el.onchange = (e) => this.onChange(e);
    this.startPreview(); this.renderTab(); this.refreshScore();
  }
  close() { this.el.classList.remove('show'); this.stopPreview(); this.el.innerHTML = ''; this.app.onEditorClosed && this.app.onEditorClosed(); }
  startPreview() {
    const cv = this.el.querySelector('#edCanvas'); const r = new THREE.WebGLRenderer({ canvas: cv, antialias: true, alpha: true }); r.setPixelRatio(Math.min(2, devicePixelRatio)); r.outputColorSpace = THREE.SRGBColorSpace;
    const sc = new THREE.Scene(); const cam = new THREE.PerspectiveCamera(35, 1, 0.1, 50); cam.position.set(0, 1.25, 5.4); cam.lookAt(0, 0.62, 0);
    sc.add(new THREE.HemisphereLight('#ffffff', '#6a5acd', 1.4)); const d = new THREE.DirectionalLight('#ffffff', 1.6); d.position.set(2, 4, 3); sc.add(d);
    const plat = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 1.2, 0.15, 32), new THREE.MeshToonMaterial({ color: '#ffd23d' })); plat.position.y = -0.08; sc.add(plat);
    this.preview = { r, sc, cam, rotY: 0.4, last: performance.now(), demo: null, demoT: 0 }; this.rebuildChar();
    const loop = () => {
      if (!this.preview) return; const p = this.preview; const now = performance.now(); const dt = Math.min(0.05, (now - p.last) / 1000); p.last = now;
      const w = cv.clientWidth, h = cv.clientHeight; if (cv.width !== Math.floor(w * r.getPixelRatio()) || cv.height !== Math.floor(h * r.getPixelRatio())) { r.setSize(w, h, false); cam.aspect = w / Math.max(1, h); cam.updateProjectionMatrix(); }
      if (p.char) { p.rotY += dt * 0.5; p.char.root.rotation.y = p.rotY; p.demoT -= dt; if (p.demoT <= 0 && p.demo && p.demo !== 'run' && p.demo !== 'idle') { p.char.st.victory = false; p.demo = 'idle'; } p.char.update(dt, p.demo === 'run'); }
      r.render(sc, cam); this.raf = requestAnimationFrame(loop);
    };
    loop();
  }
  stopPreview() { cancelAnimationFrame(this.raf); if (this.preview) { this.preview.r.dispose(); this.preview = null; } }
  async rebuildChar() {
    const p = this.preview; if (!p) return; if (p.char) p.sc.remove(p.char.root);
    const c = new Character(this.def, 0, this.app.net.base); p.char = c; p.sc.add(c.root);
    if (this.importScene) { const rep = c.setModel(SkeletonUtils.clone(this.importScene.scene), this.importScene.animations); this.report(rep); }
    else { await c.ready; if (p.char === c) this.report(c.auto ? c.auto.report : c.kind === 'custom' ? 'Using model animation clips.' : 'Built-in look — upload a model to use your own character.'); }
  }
  report(t) { const el = this.el.querySelector('#edReport'); if (el) el.textContent = t || ''; }
  refreshScore() {
    const v = S.validateBrawler(this.def); const el = this.el.querySelector('#edScore');
    if (el) el.innerHTML = `Power <b>${v.score}</b>/135 · ${v.balanced ? '<span class="ok">Balanced — public & ranked OK</span>' : '<span class="warn">Unbalanced — private/custom/training only</span>'}`;
    return v;
  }
  slider(path, spec, label) {
    const v = getPath(this.def, path); const [mn, mx, , st] = spec;
    return `<label class="sl"><span>${esc(label)}</span><input type="range" min="${mn}" max="${mx}" step="${st}" value="${v}" data-path="${path}"><output>${v}</output></label>`;
  }
  select(path, choices, label) { const v = getPath(this.def, path); return `<label class="sl"><span>${esc(label)}</span><select data-path="${path}">${choices.map((c) => `<option ${c === v ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>`; }
  blocks(listPath, title) {
    const list = getPath(this.def, listPath) || [];
    let h = `<div class="blk-title">${esc(title)} — stack ability blocks (they run top to bottom)</div>`;
    list.forEach((e, i) => {
      const sp = S.EFFECT_SPECS[e.type];
      h += `<div class="blk"><div class="blk-h"><span>${sp.icon} ${esc(sp.label)}</span><span><button class="chip" data-ed="blk-up" data-l="${listPath}" data-i="${i}">↑</button><button class="chip" data-ed="blk-del" data-l="${listPath}" data-i="${i}">✕</button></span></div>`;
      for (const k in sp.params) { const s = sp.params[k]; h += Array.isArray(s) ? this.slider(`${listPath}.${i}.${k}`, s, k) : this.select(`${listPath}.${i}.${k}`, s.choices, k); }
      h += '</div>';
    });
    h += `<div class="blk-add">${Object.keys(S.EFFECT_SPECS).map((t) => `<button class="chip" data-ed="blk-add" data-l="${listPath}" data-type="${t}">+ ${S.EFFECT_SPECS[t].icon} ${S.EFFECT_SPECS[t].label}</button>`).join('')}</div>`;
    return h;
  }
  renderTab() {
    for (const b of this.el.querySelectorAll('.tab')) b.classList.toggle('on', b.dataset.t === this.tab);
    const d = this.def; const c = this.el.querySelector('#edContent'); let h = '';
    if (this.tab === 'model') {
      h += `<label class="sl"><span>Name</span><input type="text" maxlength="24" value="${esc(d.name)}" data-path="name"></label>
        ${this.select('rarity', S.RARITIES, 'Rarity')}<label class="sl"><span>Role</span><input type="text" maxlength="20" value="${esc(d.role || '')}" data-path="role"></label>
        <label class="sl"><span>Color</span><input type="color" value="${esc(d.color)}" data-path="color"></label>
        <div class="box"><b>3D model</b><p class="hint">Upload GLB, GLTF (+ .bin/textures), FBX or OBJ, plus optional PNG textures. Max 15 MB each. Models are converted to GLB on your device.</p>
        <input type="file" id="edFile" multiple accept=".glb,.gltf,.fbx,.obj,.bin,.png,.jpg,.jpeg"><div id="edFileStatus" class="hint">${d.model.type === 'custom' ? (d.model.url.startsWith('/api') ? '✓ Custom model (saved on server)' : '✓ Custom model (saved on this device)') : 'Using built-in look'}</div>
        ${d.model.type === 'custom' ? '<button class="btn small" data-ed="rmmodel">Use built-in look instead</button>' : ''}
        ${this.slider('model.scale', [0.3, 3, 1, 0.05], 'Model size')}${this.slider('model.rotY', [-180, 180, 0, 5], 'Model rotation °')}</div>
        <div class="box"><b>Built-in look</b> (used when no model is uploaded)${this.select('look.body', LOOKS.body, 'Body')}${this.select('look.hat', LOOKS.hat, 'Headwear')}${this.select('look.weapon', LOOKS.weapon, 'Weapon')}</div>
        <div class="box"><b>🤖 Auto-Animate AI</b><p class="hint">Scans your model's skeleton and creates idle / run / attack / super / hit / victory animations automatically. Turn off to use the model's own clips.</p>
        <label class="sl"><span>Auto-Animate</span><input type="checkbox" data-path="model.autoAnimate" ${d.model.autoAnimate !== false ? 'checked' : ''}></label>
        ${this.slider('model.animStyle.bounce', [0, 3, 1, 0.1], 'Bounce')}${this.slider('model.animStyle.swing', [0, 3, 1, 0.1], 'Limb swing')}${this.slider('model.animStyle.speed', [0.3, 3, 1, 0.1], 'Anim speed')}
        ${this.clipSelects()}</div>`;
    } else if (this.tab === 'stats') {
      const L = { hp: 'Health', speed: 'Movement speed (tiles/s)', reload: 'Reload time (s per ammo)', ammo: 'Ammo capacity', superCost: 'Damage needed to charge super' };
      for (const k in S.STAT_SPECS) h += this.slider('stats.' + k, S.STAT_SPECS[k], L[k]);
      h += '<p class="hint">Attack damage, range and projectile speed are set per block in the Attack tab.</p>';
    } else if (this.tab === 'attack') h = this.blocks('attack', 'Main attack');
    else if (this.tab === 'super') h = this.blocks('super', 'Super ability');
    else if (this.tab === 'gadget') h = this.slider('gadget.uses', [0, 5, 3, 1], 'Uses per match') + this.slider('gadget.cooldown', [2, 30, 6, 0.5], 'Cooldown (s)') + this.blocks('gadget.effects', 'Gadget');
    else if (this.tab === 'passive') {
      h += `<label class="sl"><span>Passive</span><select data-path="passive.type">${Object.keys(S.PASSIVES).map((k) => `<option value="${k}" ${k === d.passive.type ? 'selected' : ''}>${esc(S.PASSIVES[k].label)}</option>`).join('')}</select></label>`;
      const pr = S.PASSIVES[d.passive.type].range; h += this.slider('passive.value', [pr[0], pr[1], 0, 1], 'Passive strength');
      h += '<div class="box"><b>Hypercharge</b>' + this.slider('hyper.duration', [1, 10, 5, 0.5], 'Duration (s)') + this.slider('hyper.speedMult', [1, 2, 1.25, 0.05], 'Speed ×') + this.slider('hyper.damageMult', [1, 2, 1.25, 0.05], 'Damage ×') + this.slider('hyper.superBoost', [1, 2, 1.3, 0.05], 'Super boost ×') + '</div>';
    } else if (this.tab === 'sounds') {
      h += '<p class="hint">Upload short sounds (MP3/WAV/OGG, under 500 KB). Empty = built-in synth sounds.</p>';
      for (const k of ['attack', 'super', 'hit', 'death', 'gadget']) h += `<div class="sl"><span>${k}</span><input type="file" accept="audio/*" data-snd="${k}"><button class="chip" data-ed="sndplay" data-k="${k}" ${d.sounds[k] ? '' : 'disabled'}>▶</button><button class="chip" data-ed="sndclr" data-k="${k}">✕</button></div>`;
    } else if (this.tab === 'save') {
      const v = S.validateBrawler(d);
      h += `<div class="box"><b>Server validation preview</b><p>Power score <b>${v.score}</b> (budget 135). ${v.balanced ? '✅ Balanced: allowed in public matchmaking and ranked.' : '⚠️ Unbalanced: allowed only in private rooms, custom matches and training.'}</p>${v.errors.length ? '<p class="warn">' + v.errors.map(esc).join('<br>') + '</p>' : ''}<p class="hint">The server re-checks this every time the brawler is used.</p></div>
        <div class="btn-row"><button class="btn" data-ed="save">💾 Save on device</button><button class="btn" data-ed="test">🎯 Test in Training</button><button class="btn" data-ed="publish">☁️ Save to server</button></div>
        <div class="btn-row"><button class="btn small" data-ed="export">⬇ Export file</button><label class="btn small">⬆ Import file<input type="file" id="edImport" accept=".json,.gfbrawler" hidden></label><button class="btn small" data-ed="new">＋ New</button><button class="btn small danger" data-ed="delete">Delete</button></div>
        <div class="box"><b>My brawlers</b><div class="mini-list">${this.app.customBrawlers.map((b) => `<button class="chip" data-ed="load" data-id="${esc(b.id)}">${esc(b.name)}${b.model && b.model.url && b.model.url.startsWith('/api') ? ' ☁️' : ''}</button>`).join('') || '<span class="hint">None yet</span>'}</div></div>`;
    }
    c.innerHTML = h;
  }
  clipSelects() {
    const p = this.preview && this.preview.char; const clips = (p && p.clips) || (this.importScene ? this.importScene.animations.map((a) => a.name) : []);
    if (!clips.length) return '<p class="hint">This model has no animation clips — Auto-Animate will animate it.</p>';
    return '<p class="hint">Model clips (used when Auto-Animate is off):</p>' + ['idle', 'run', 'attack', 'victory', 'hit'].map((s) => `<label class="sl"><span>${s}</span><select data-clip="${s}"><option value="">(auto-detect)</option>${clips.map((c) => `<option ${this.def.model.clips[s] === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>`).join('');
  }
  onInput(e) {
    const t = e.target; const path = t.dataset.path; if (!path) return;
    let v = t.type === 'checkbox' ? t.checked : t.type === 'range' ? parseFloat(t.value) : t.value;
    setPath(this.def, path, v); const out = t.parentElement.querySelector('output'); if (out) out.textContent = v;
    this.refreshScore();
    if (/^(color|look\.|model\.(scale|rotY|autoAnimate))/.test(path)) { clearTimeout(this._rb); this._rb = setTimeout(() => this.rebuildChar(), 250); }
    if (/^model\.animStyle/.test(path) && this.preview && this.preview.char && this.preview.char.auto) this.preview.char.auto.style = this.def.model.animStyle;
    if (path === 'passive.type') { this.def.passive.value = Math.min(this.def.passive.value, S.PASSIVES[v].range[1]); this.renderTab(); }
  }
  async onChange(e) {
    const t = e.target;
    if (t.dataset.clip !== undefined) { if (t.value) this.def.model.clips[t.dataset.clip] = t.value; else delete this.def.model.clips[t.dataset.clip]; this.rebuildChar(); return; }
    if (t.id === 'edFile' && t.files.length) return this.handleFiles(t.files);
    if (t.id === 'edImport' && t.files[0]) return this.importFile(t.files[0]);
    if (t.dataset.snd && t.files[0]) {
      const f = t.files[0]; if (f.size > 500 * 1024) return this.app.toast('Sound must be under 500 KB');
      const url = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(f); });
      if (!/^data:audio\//.test(url)) return this.app.toast('Not an audio file');
      this.def.sounds[t.dataset.snd] = url; this.renderTab(); this.app.toast('Sound added');
    }
  }
  async handleFiles(files) {
    const st = this.el.querySelector('#edFileStatus'); st.textContent = 'Loading model…';
    try {
      const r = await importFiles(files);
      if (r.textureOnly) { const id = 'tex_' + Date.now().toString(36); await ModelStore.put(id, r.textureFile); this.def.model.texture = 'idb:' + id; st.textContent = 'Texture applied to the built-in look.'; this.importScene = null; this.rebuildChar(); return; }
      this.importScene = r; st.textContent = `Loaded ${r.name}. Converting to GLB…`;
      const blob = await exportGLB(r.scene, r.animations);
      if (blob.size > MAX_FILE) throw new Error('Converted model is over 15 MB — try a smaller model');
      const id = 'mdl_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); await ModelStore.put(id, blob);
      this.def.model.type = 'custom'; this.def.model.url = 'idb:' + id; this.def.model.format = 'glb'; this.def.model.clips = {};
      st.textContent = `✓ ${r.name} ready (${(blob.size / 1048576).toFixed(1)} MB GLB, ${r.animations.length} clips). Saved on this device.`;
      await this.rebuildChar(); this.renderTab();
    } catch (err) { console.error(err); st.textContent = '✗ ' + (err.message || 'Could not load this model'); }
  }
  async importFile(f) {
    try {
      const j = JSON.parse(await f.text()); const def = j.brawler || j;
      if (j.modelBase64) { const bin = Uint8Array.from(atob(j.modelBase64), (c) => c.charCodeAt(0)); const id = 'mdl_' + Date.now().toString(36); await ModelStore.put(id, new Blob([bin], { type: 'model/gltf-binary' })); def.model.url = 'idb:' + id; def.model.type = 'custom'; }
      def.id = 'custom_' + Math.random().toString(36).slice(2, 10); this.importScene = null; this.open(def); this.app.toast('Imported ' + (def.name || 'brawler'));
    } catch (e) { this.app.toast('Import failed: ' + e.message); }
  }
  async onClick(e) {
    const b = e.target.closest('[data-ed]'); if (!b) return; const a = b.dataset.ed; const d = this.def;
    switch (a) {
      case 'close': return this.close();
      case 'tab': this.tab = b.dataset.t; return this.renderTab();
      case 'anim': { const p = this.preview; if (!p || !p.char) return; p.demo = b.dataset.a; p.demoT = 1.2; p.char.st.victory = false; if (['attack', 'super', 'hit', 'victory'].includes(p.demo)) p.char.trigger(p.demo); if (p.demo === 'victory') p.demoT = 2.5; return; }
      case 'blk-add': { const list = getPath(d, b.dataset.l); if (list.length >= 5) return this.app.toast('Max 5 blocks'); list.push(S.effectDefaults(b.dataset.type)); this.renderTab(); return this.refreshScore(); }
      case 'blk-del': { const list = getPath(d, b.dataset.l); list.splice(+b.dataset.i, 1); this.renderTab(); return this.refreshScore(); }
      case 'blk-up': { const list = getPath(d, b.dataset.l); const i = +b.dataset.i; if (i > 0) [list[i - 1], list[i]] = [list[i], list[i - 1]]; return this.renderTab(); }
      case 'rmmodel': d.model.type = 'builtin'; d.model.url = ''; this.importScene = null; this.rebuildChar(); return this.renderTab();
      case 'sndplay': return this.app.audio.playUrl(d.sounds[b.dataset.k]);
      case 'sndclr': delete d.sounds[b.dataset.k]; return this.renderTab();
      case 'save': { const v = S.validateBrawler(d); this.def = Object.assign(v.brawler, { custom: true, serverSaved: false }); this.app.saveCustomLocal(this.def); this.app.toast('Saved on this device'); return this.renderTab(); }
      case 'test': { const v = S.validateBrawler(d); this.app.saveCustomLocal(v.brawler); this.close(); return this.app.startTraining(v.brawler); }
      case 'publish': {
        if (!this.app.loggedIn()) return this.app.toast('Log in (Profile) to save brawlers to the server');
        try {
          b.disabled = true; b.textContent = 'Uploading…';
          if (d.model.type === 'custom' && d.model.url.startsWith('idb:')) { const blob = await ModelStore.get(d.model.url.slice(4)); if (!blob) throw new Error('Model file missing on this device — upload it again'); const up = await this.app.net.upload(blob, d.name.replace(/\W+/g, '_') + '.glb'); d.model.url = up.url; }
          if (d.model.texture && d.model.texture.startsWith('idb:')) { const blob = await ModelStore.get(d.model.texture.slice(4)); if (blob) { const up = await this.app.net.upload(blob, 'texture.png'); d.model.texture = up.url; } }
          for (const k in d.sounds) if (d.sounds[k].length > 690000) delete d.sounds[k];
          const r = await this.app.net.api('/api/custom-brawlers', { brawler: d });
          this.def = Object.assign(r.brawler, { serverSaved: true }); this.app.saveCustomLocal(this.def); this.app.toast(r.balanced ? 'Saved to server — usable in public & ranked!' : 'Saved to server — unbalanced, private matches only');
        } catch (err) { this.app.toast(err.message); }
        return this.renderTab();
      }
      case 'export': {
        const out = { format: 'gemfall-brawler-1', brawler: d };
        if (d.model.type === 'custom' && d.model.url.startsWith('idb:')) { const blob = await ModelStore.get(d.model.url.slice(4)); if (blob) { const buf = new Uint8Array(await blob.arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 32768) s += String.fromCharCode.apply(null, buf.subarray(i, i + 32768)); out.modelBase64 = btoa(s); } }
        await saveDownload(d.name.replace(/\W+/g, '_') + '.gfbrawler.json', new Blob([JSON.stringify(out)], { type: 'application/json' })); this.app.toast('Exported ' + d.name); return;
      }
      case 'new': this.importScene = null; return this.open();
      case 'delete': this.app.deleteCustom(d.id); this.app.toast('Deleted'); return this.open();
      case 'load': { const def = this.app.customBrawlers.find((x) => x.id === b.dataset.id); this.importScene = null; if (def) this.open(def); return; }
    }
  }
}
