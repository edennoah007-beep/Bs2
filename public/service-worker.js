// Gemfall Arena service worker: offline app shell + cached Three.js so training/bot matches work offline.
const VERSION = 'gemfall-v1.0.0';
const SHELL = ['./', './index.html', './style.css', './config.js', './sim.js', './game.js', './arena.js', './multiplayer.js', './brawler-editor.js', './map-editor.js', './manifest.json', './icons/icon-192.png', './icons/icon-512.png'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.pathname.startsWith('/api/') && !url.pathname.startsWith('/api/models/') || url.pathname === '/ws') return;
  const cdn = url.hostname === 'cdn.jsdelivr.net';
  const models = url.pathname.startsWith('/api/models/');
  if (cdn || models) { // cache-first (immutable versioned files)
    e.respondWith(caches.open(VERSION).then(async (c) => { const hit = await c.match(e.request); if (hit) return hit; const r = await fetch(e.request); if (r.ok) c.put(e.request, r.clone()); return r; }));
    return;
  }
  if (url.origin === location.origin) { // network-first so updates arrive, cache fallback offline
    e.respondWith(fetch(e.request).then((r) => { if (r.ok) { const cp = r.clone(); caches.open(VERSION).then((c) => c.put(e.request, cp)); } return r; }).catch(() => caches.match(e.request).then((m) => m || caches.match('./index.html'))));
  }
});
