# 💎 Gemfall Arena

**Gemfall Arena** is a free 3D multiplayer arena brawler that runs in an Android browser. It is built with HTML5 + Three.js and needs no APK and no PC.
The online server is authoritative: every match is simulated on the server, so clients only send joystick input and the server decides all damage, scoring and rewards.

All characters, maps, UI and sounds are original. No Brawl Stars assets are used. The game is **100% free**: there are no payments, no ads, no subscriptions and no loot boxes.

---

## What's included

| Area | Status |
|---|---|
| Real-time 3D rendering with Three.js r160 (toon shading, shadows, particles, procedural animation) | ✅ |
| Graphics presets (low/medium/high), 30/60 FPS caps, resolution slider, and automatic resolution drop when FPS falls | ✅ |
| Landscape fullscreen mode, a "rotate your phone" prompt, and no accidental scroll or zoom | ✅ |
| Touch controls: floating move joystick, attack joystick (tap = auto-aim, drag = aim), draggable super button, gadget and hypercharge buttons, auto-aim toggle | ✅ |
| Simultaneous multitouch (Pointer Events, one pointer per control) | ✅ |
| Custom control layout (drag + resize, saved per device) | ✅ |
| Desktop keys (WASD, mouse aim, E/Q/F) | ✅ |
| Modes: 3v3 Gem Grab, Solo Showdown (10), Duo Showdown (5×2), Brawl Ball, Knockout (best of 3), Heist, Training Arena | ✅ |
| Custom private rooms (6-letter codes, any mode, custom maps, AI bots, team switching, public room list) | ✅ |
| Ranked matchmaking (Gem Grab, Brawl Ball, Knockout, Heist) with divisions from Bronze to Masters | ✅ |
| 8 original brawlers with attack, super, gadget, passive and hypercharge | ✅ |
| **Brawler Creator**: GLB / GLTF (+bin/textures) / FBX / OBJ / PNG upload, live 3D preview, size and rotation, all stats, visual ability-block editor (10 block types), passives, hypercharge, rarity, custom sounds, animation clip mapping | ✅ |
| **🤖 Auto-Animate AI**: scans an uploaded model's skeleton (bone names first, body geometry as fallback), finds hips/spine/head/arms/legs and generates idle, run, attack, super, hit and victory motion. Models without bones get squash-and-stretch body motion. It runs on the device and uses no paid API | ✅ |
| Save, export, import and test custom brawlers in Training; server-side validation (power score ≤ 135 = public/ranked, above that = private/custom/training only) | ✅ |
| Map editor: walls, bushes, water, crates, power-cube boxes, jump pads, all spawns, gem mine, ball, goals, safes, mirror painting, GLB decorations, save locally, share by code, export/import | ✅ |
| AI bots: easy/normal/hard/expert, A* pathfinding, projectile dodging, aim leading, team roles, ability usage, mode objectives. Always labeled "🤖 … (AI)" | ✅ |
| Accounts (scrypt passwords, signed tokens), friends, online status, room and team invites, parties | ✅ |
| Real-time matchmaking by region and mode, ping display, reconnect into a running match (an AI holds your spot), multiple simultaneous matches | ✅ |
| Anti-cheat: server-authoritative movement, damage and rewards, clamped inputs, rate limits, message size limits, bush-hidden enemies never sent to clients, custom brawlers re-validated on every use | ✅ |
| Economy: 10,000 starting gems, unlimited free gem claims, free gem packs (30 to 2,000), coins, power points, trophies, levels, every brawler, skin, gadget and hypercharge free | ✅ |
| Free Battle Pass (30 tiers), daily and weekly quests, statistics, match history, global trophy and ranked leaderboards. All saved in the database | ✅ |
| PWA: installable to the home screen; offline training and bot matches after the first load | ✅ |

### Honest notes / not finished
- **Not deployed anywhere yet.** No server is live until you deploy it (instructions below).
- **WebGL rendering was not run in a real browser during development.** The build sandbox could not download Three.js, so 3D drawing is untested. What was tested:
  - The simulation: all 7 modes run to completion with bots.
  - The server, end to end: accounts, economy, uploads, maps, friends, rooms, public matchmaking, reconnection, and a full online match with rewards.
  - The whole UI in headless Chrome: two players registering, befriending, matchmaking and playing a private room. Here Three.js was replaced by a stub, so only the 3D drawing itself was skipped.
- The PostgreSQL schema was tested on PostgreSQL 16. The `pg` driver adapter in `server.js` was **not** run, because the package could not be installed in the sandbox. The JSON-file database path is fully tested.
- The backend uses Node's built-in `http` module with a small router instead of **Express**, and `ws` for WebSockets. This means fewer dependencies and faster cold starts on free hosting. Adding Express later is easy if you want it.
- There is no client-side prediction for abilities: dashes and teleports show up after the server confirms them. Movement *is* predicted and reconciled.
- FBX→GLB conversion uses Three's GLTFExporter. Some unusual FBX rigs may lose animations. Auto-Animate still works on them.
- No parental-consent flow, because nothing can be bought. If you ever add payments, you must add age, consent and refund handling first.

---

## Project layout

```
gemfall-arena/
├─ server.js            Node server: REST API, WebSocket realtime, matchmaking, rooms, friends, progression, uploads
├─ database.sql         PostgreSQL/Supabase schema (auto-applied when DATABASE_URL is set)
├─ package.json         deps: ws (required), pg (optional)
├─ Dockerfile, render.yaml, vercel.json, .env.example
├─ public/              ← the whole game client (static files)
│  ├─ index.html        entry; Three.js r160 loaded from jsDelivr via import map
│  ├─ style.css
│  ├─ game.js           app shell: lobby, menus, economy, settings, matchmaking UI
│  ├─ arena.js          in-match 3D renderer, touch controls, prediction/interpolation, HUD, effects
│  ├─ multiplayer.js    REST + WebSocket client, offline LocalMatch, guest economy
│  ├─ brawler-editor.js characters, model import/convert, Auto-Animate AI, Brawler Creator
│  ├─ map-editor.js     map editor
│  ├─ sim.js            shared deterministic game simulation (runs on server AND in browser)
│  ├─ config.js         optional list of server regions
│  ├─ manifest.json, service-worker.js, icons/
└─ test/                sim, multiplayer and full-match tests
```

---

## 📱 Android APK

The `android/` folder is a small native Android app: a full-screen WebView that bundles the whole game *and* Three.js. It needs no internet for offline modes, and has a native file picker for model uploads, saving exports to `Downloads/GemfallArena`, back-button handling, immersive landscape and keep-screen-on.

**GitHub builds it for you.** Every push to `main` runs **Actions → Build Android APK** and publishes `gemfall-arena.apk` on the repo's **Releases** page:
1. On your phone open `github.com/<you>/<repo>/releases` and download `gemfall-arena.apk` from the newest release.
2. Open it, allow *Install unknown apps* for your browser or Files app, and tap Install.
3. Later builds install as updates, because they're all signed with the same shared key in `android/app/gemfall-shared.keystore`.

Optional settings in **Settings → Secrets and variables → Actions**:
- **Variable `GEMFALL_SERVER_URL`** (e.g. `https://gemfall-arena.onrender.com`): bakes your multiplayer server into the APK. Without it, players add a server in ⚙ → Servers.
- **Secrets `KEYSTORE_BASE64`, `KEYSTORE_PASSWORD`, `KEY_ALIAS`, `KEY_PASSWORD`**: sign with your own private key, which you should do before publishing on Google Play. Switching keys requires uninstalling the old build once.

The APK only contains the game client. Multiplayer still needs the server deployed (below), and the server allows the app's origin through `CORS_ORIGIN=*` (the default).

Local build (with the Android SDK installed): `bash android/prepare-web.sh && cd android && gradle assembleRelease`.

## Run it locally (or on an Android phone with Termux)

```bash
npm install
cp .env.example .env      # set JWT_SECRET
npm start                 # → http://localhost:8080
```
Open `http://<your-computer-or-phone-ip>:8080` on phones on the same Wi-Fi and play together.

**Android only (no PC):** install **Termux** from F-Droid, then:
```bash
pkg install nodejs git unzip
unzip gemfall-arena.zip && cd gemfall-arena
npm install && JWT_SECRET=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))") node server.js
```
Open `http://localhost:8080` in Chrome on the same phone. Friends on your Wi-Fi use your phone's IP.

Tests: `npm test` (simulation + multiplayer integration), `npm run test:full` (plays a full online match, about 2 minutes).

---

## Free cloud deployment (works from a phone browser)

### Option A — One service: Render + Supabase (recommended)
The Node server also serves the game client, so you deploy only one thing.

1. **Database (Supabase, free):** create a project at supabase.com. Go to **Project Settings → Database → Connection string → URI** and copy the **Session pooler** URI. Put your password into it. You can optionally paste `database.sql` into the SQL editor; the server also creates the tables automatically.
2. **Code on GitHub:** create a new repo on github.com and upload the unzipped files with **Add file → Upload files**. This works from a phone browser.
3. **Render (free web service):** at render.com choose **New → Web Service**, pick the repo, and set:
   - Build command: `npm install --omit=dev`
   - Start command: `node server.js`
   - Environment variables: `JWT_SECRET` (long random string), `DATABASE_URL` (Supabase URI), `REGION` (e.g. `eu`), `SERVER_NAME`.
   You can also use **New → Blueprint**, which reads `render.yaml`.
4. Open `https://<your-app>.onrender.com`, sign up, and share the link. That's it.

> Render's free tier sleeps after about 15 minutes of inactivity. The first visit wakes it in roughly 30–60 seconds. All data lives in Supabase, so nothing is lost.
> Without `DATABASE_URL` the server uses a JSON file. That works locally, but **Render's free disk is wiped on restart**, so use Supabase there.

### Option B — Frontend on Vercel, backend on Render
1. Deploy the backend as in Option A and set `CORS_ORIGIN=https://<your-vercel-app>.vercel.app`.
2. Edit `public/config.js` and list your servers (one per region):
   ```js
   window.GEMFALL_SERVERS = [{ id: 'eu', name: 'Europe', region: 'eu', url: 'https://gemfall-eu.onrender.com' }];
   ```
3. On vercel.com choose **New Project**, import the repo and set **Root Directory = `public`** (or keep `vercel.json`). No build step is needed.

### Option C — Self-host with Docker (any VPS, Raspberry Pi, home server)
```bash
docker build -t gemfall .
docker run -d -p 8080:8080 -e JWT_SECRET=... -v gemfall-data:/app/data --name gemfall gemfall
# with Postgres: add -e DATABASE_URL=postgres://user:pass@host:5432/db
```
Put it behind HTTPS (Caddy, nginx or Cloudflare Tunnel) so the PWA install and `wss://` work.

### Regions and scaling
- Run one server per region (e.g. Render in Frankfurt and in Oregon) pointing at the **same** Supabase database. Accounts, friends, leaderboards and progression are shared. Matches run on the server players pick in **Settings → Servers**, which shows live ping to each.
- Each process runs many matches at once on one 20 Hz fixed-step loop. A match uses about 2–3 KB per snapshot per player. One small instance comfortably handles dozens of concurrent matches. To scale further, add processes or regions. WebSocket clients stay on the instance they connected to, so use sticky sessions if you put several instances behind one URL.

---

## How to play

- **Left thumb:** move (the joystick appears where you touch).
- **Right thumb:** attack. **Tap** to auto-aim at the nearest enemy; **drag and release** to aim manually.
- **★ Super:** charges as you deal damage. Tap for auto-aim or drag to aim.
- **⚙ Gadget:** 3 uses per match. **⚡ Hypercharge:** charges slowly; boosts speed, damage and your super.
- Hide in bushes. Break crates. Jump pads launch you 6 tiles.
- Customize the layout in **Settings → Customize controls**.

### Making a brawler
**Creator → Model**: upload a GLB/GLTF/FBX/OBJ (≤15 MB). It's converted to GLB on your phone, and Auto-Animate rigs it immediately. You can tune bounce, swing and speed, or turn Auto-Animate off and map the model's own clips.
Build abilities in the **Attack / Super / Gadget** tabs by stacking blocks (Projectile, Area, Dash, Teleport, Heal, Shield, Summon bot, Transformation, Speed boost, Stun).
**Save & Test** shows the power score the server will check:
- ≤135: balanced, usable in public and ranked.
- Above 135: private rooms, custom matches and training only.

Use **Save to server** to play it online.

---

## Security model (anti-cheat)
- Clients never send positions or damage, only a movement vector (clamped to length 1), aim and action requests. The server simulation decides everything.
- Snapshots are filtered per player: enemies hidden in bushes are not sent at all, which prevents wallhacks.
- Rate limits apply to WebSocket messages (about 30/s with strikes), inputs (45/s), auth (per IP) and gem claims. The max WebSocket payload is 16 KB.
- Custom brawlers are sanitized (every number clamped, only safe model/sound URLs) and re-validated whenever they are used. A player can only use their own saved brawlers.
- Uploads go through an extension allow-list with magic-byte checks for GLB and PNG. They are served with `nosniff` and `default-src 'none'`. There are per-file and per-account size limits.
- Passwords are hashed with scrypt. Tokens are HMAC-signed with `JWT_SECRET` and expire after 30 days. No secrets are hardcoded.

## License
MIT for the code. All in-game characters, maps and art are original to this project.
