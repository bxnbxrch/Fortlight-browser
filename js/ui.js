// DOM HUD: bars, hotbar, minimap, compass, kill feed, prompts, menus.
import * as THREE from 'three';
import { G, WEAPONS, CONSUMABLES, RARITY, AMMO_TYPES, AMMO_LABEL, WORLD, BUILD_MATS, MAT_KEYS, clamp } from './config.js';
import { POIS } from './world.js';

const $ = (id) => document.getElementById(id);
let handlers = {};

export function init(h) {
  handlers = h;
  $('playBtn').onclick = () => handlers.play();
  $('joinBtn').onclick = () => handlers.join($('joinId').value);
  $('copyId').onclick = () => { navigator.clipboard && navigator.clipboard.writeText($('myId').textContent); toast('ID copied'); };
  $('quality').value = handlers.quality;
  $('quality').onchange = (e) => handlers.setQuality(e.target.value);
  $('sens').value = handlers.sens;
  $('skin').innerHTML = handlers.skins.map(c => `<option value="${c.key}">${c.name}</option>`).join('');
  $('skin').value = handlers.skin;
  $('skin').onchange = (e) => handlers.setSkin(e.target.value);
  $('sens').oninput = (e) => handlers.setSens(+e.target.value);
  $('againBtn').onclick = () => handlers.again();
  $('menuBtn').onclick = () => { $('endScreen').classList.add('hidden'); showMenu(); };
  $('pause').onclick = () => handlers.resume();
  // compass strip
  const strip = $('compassStrip');
  const labels = { 0: 'N', 45: 'NE', 90: 'E', 135: 'SE', 180: 'S', 225: 'SW', 270: 'W', 315: 'NW' };
  let html = '';
  for (let k = -1; k <= 1; k++) for (let d = 0; d < 360; d += 15) {
    const x = (d + k * 360) * 4;
    html += `<span class="${labels[d] ? 'major' : ''}" style="left:${x}px">${labels[d] || d}</span>`;
  }
  strip.innerHTML = html;
}

export function setLoading(p, text) { $('loadFill').style.width = Math.round(p * 100) + '%'; if (text) $('loadText').textContent = text; }
export function showMenu() {
  $('menu').classList.remove('hidden'); $('loading').classList.add('hidden'); $('menuMain').classList.remove('hidden');
  $('hud').classList.add('hidden'); $('pause').classList.add('hidden');
  document.exitPointerLock && document.exitPointerLock();
}
export function showHUD() {
  $('menu').classList.add('hidden'); $('endScreen').classList.add('hidden'); $('hud').classList.remove('hidden');
  $('killfeed').innerHTML = '';
}
export function setMyId(id) { $('myId').textContent = id; }
export function setPeerStatus(s) { $('peerStatus').textContent = s; }
export function setPlayEnabled(on) { $('playBtn').disabled = !on; $('playBtn').textContent = on ? 'PLAY' : 'WAITING FOR HOST'; }
export function setPaused(on) { $('pause').classList.toggle('hidden', !on); }

let toastT = null;
export function toast(s) {
  const t = $('toast'); t.textContent = s; t.classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 2600);
}
export function feed(s) {
  const f = $('killfeed'); const d = document.createElement('div'); d.textContent = s; f.prepend(d);
  while (f.children.length > 5) f.lastChild.remove();
  setTimeout(() => d.classList.add('fade'), 5000); setTimeout(() => d.remove(), 6000);
}
let hmT = null;
export function hitmarker(head, kill) {
  const h = $('hitmarker'); h.className = 'show' + (head ? ' head' : '') + (kill ? ' kill' : '');
  clearTimeout(hmT); hmT = setTimeout(() => (h.className = ''), 140);
}
const dmgNums = [];
export function damageNumber(pos, dmg, head, kind = '') {
  const el = document.createElement('div'); el.className = 'dmgnum' + (head ? ' head' : '') + (kind ? ' ' + kind : ''); el.textContent = dmg;
  $('dmgNums').appendChild(el);
  dmgNums.push({ el, pos: pos.clone().add(new THREE.Vector3((Math.random() - 0.5) * 0.4, 0.3, 0)), t: 0 });
}
// "ELIMINATED <name>" in the middle of the screen, with your running count
let elimT = null;
export function elimBanner(name, n) {
  const e = $('elimBanner');
  e.innerHTML = `<small>ELIMINATED</small>${name.toUpperCase()}<em>${n} ELIM${n === 1 ? '' : 'S'}</em>`;
  e.classList.remove('show'); void e.offsetWidth; e.classList.add('show');
  clearTimeout(elimT); elimT = setTimeout(() => e.classList.remove('show'), 2600);
}
let stormT = null;
export function stormBanner(S) {
  const e = $('stormBanner');
  const txt = S.state === 'shrink' ? 'THE STORM IS CLOSING IN' : S.state === 'wait' ? `STORM EYE SHRINKS IN ${fmt(S.left)}` : 'FINAL CIRCLE';
  e.textContent = txt; e.classList.remove('show'); void e.offsetWidth; e.classList.add('show');
  clearTimeout(stormT); stormT = setTimeout(() => e.classList.remove('show'), 3500);
}
let placeT = null;
export function placeBanner(name) {
  const e = $('placeBanner'); e.innerHTML = `<small>ENTERING</small>${name.toUpperCase()}`;
  e.classList.remove('show'); void e.offsetWidth; e.classList.add('show');
  clearTimeout(placeT); placeT = setTimeout(() => e.classList.remove('show'), 3200);
}
export function matPulse(m) { const e = $('m_' + m); if (!e) return; e.classList.remove('pulse'); void e.offsetWidth; e.classList.add('pulse'); }
export function damageFlash(a) { const d = $('damageOverlay'); d.style.opacity = a; setTimeout(() => (d.style.opacity = 0), 160); }
export function damageDirection(worldAngle) {
  const rel = worldAngle - Math.atan2(-Math.sin(G.player.yaw), -Math.cos(G.player.yaw));
  const el = document.createElement('div'); el.className = 'dmgdir'; el.style.transform = `translate(-50%,-50%) rotate(${-rel}rad)`;
  $('hud').appendChild(el); setTimeout(() => el.remove(), 900);
}
export function endScreen({ win, place, kills, guest, dmg = 0, harvested = 0, built = 0, time = 0, headshots = 0 }) {
  document.exitPointerLock && document.exitPointerLock();
  $('endTitle').innerHTML = win ? '<span class="big">#1</span>VICTORY' : `<span class="big">#${place}</span>ELIMINATED`;
  $('endTitle').className = win ? 'win' : '';
  const stat = (l, v) => `<div><b>${v}</b><span>${l}</span></div>`;
  $('endStats').innerHTML = stat('Placed', '#' + place) + stat('Eliminations', kills) + stat('Damage dealt', dmg) + stat('Headshots', headshots) +
    stat('Materials gathered', harvested) + stat('Pieces built', built) + stat('Time survived', fmt(Math.max(0, time)));
  $('againBtn').disabled = guest; $('againBtn').textContent = guest ? 'HOST STARTS NEXT ROUND' : 'PLAY AGAIN';
  $('endScreen').classList.remove('hidden');
}

const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
let lastHotbar = '';
export function update(dt, extra) {
  const P = G.player; if (!P) return;
  $('healthFill').style.width = clamp(P.hp, 0, 100) + '%'; $('healthNum').textContent = Math.ceil(P.hp);
  $('shieldFill').style.width = clamp(P.shield, 0, 100) + '%'; $('shieldNum').textContent = Math.ceil(P.shield);
  for (const m of MAT_KEYS) {
    const e = $('m_' + m); e.lastChild.textContent = P.mats[m];
    e.classList.toggle('sel', !!P.build && P.bmat === m);
  }
  $('aliveCount').textContent = extra.alive; $('killCount').textContent = P.kills;
  // storm
  const S = G.storm;
  if (S) {
    const out = extra.outside;
    $('stormText').innerHTML = (S.state === 'wait' ? `Storm eye shrinks in <b>${fmt(S.left)}</b>` : S.state === 'shrink' ? `Storm closing · <b>${fmt(S.left)}</b>` : 'Final circle');
    $('stormOverlay').style.opacity = out && P.alive && !P.onBarge && !P.skydive ? 1 : 0; // no storm tint while still in the air
  }
  // hotbar
  const it = P.inv[P.slot];
  const sig = JSON.stringify(P.inv) + P.slot + (P.build || '') + P.bmat;
  if (sig !== lastHotbar) {
    lastHotbar = sig;
    $('hotbar').innerHTML = P.inv.map((s, i) => {
      if (!s) return `<div class="slot ${i === P.slot ? 'sel' : ''}"><b>${i + 1}</b></div>`;
      const color = s.kind === 'weapon' ? RARITY[s.rarity].color : CONSUMABLES[s.key].color;
      const name = s.kind === 'weapon' ? WEAPONS[s.key].name : CONSUMABLES[s.key].name;
      const sub = s.kind === 'weapon' ? (WEAPONS[s.key].kind === 'gun' ? `${s.inMag}` : '') : `×${s.count}`;
      return `<div class="slot ${i === P.slot && !P.build ? 'sel' : ''}" style="--rc:${color}"><b>${i + 1}</b><span class="nm">${name}</span><span class="sub">${sub}</span></div>`;
    }).join('');
    $('buildBar').classList.toggle('hidden', !P.build);
    for (const k of ['wall', 'floor', 'ramp', 'cone']) $('b_' + k).classList.toggle('on', P.build === k);
    $('b_mat').innerHTML = `<i style="background:${BUILD_MATS[P.bmat].icon}"></i>${BUILD_MATS[P.bmat].name}`;
  }
  const w = it && it.kind === 'weapon' ? WEAPONS[it.key] : null;
  if (w && w.kind === 'gun' && !P.build) {
    $('ammoBox').classList.remove('hidden');
    $('magNum').textContent = it.inMag; $('reserveNum').textContent = P.ammo[w.ammo];
    $('ammoName').textContent = `${RARITY[it.rarity].name} ${w.name}`; $('ammoName').style.color = RARITY[it.rarity].color;
  } else $('ammoBox').classList.add('hidden');
  $('ammoList').innerHTML = AMMO_TYPES.map(t => `<span>${AMMO_LABEL[t]} <b>${P.ammo[t]}</b></span>`).join('');
  // crosshair
  const spread = w && w.kind === 'gun' ? (w.spreadHip + (w.spreadAim - w.spreadHip) * P.aimT + P.bloom) : 0.01;
  const px = 6 + spread * 420;
  $('crosshair').style.setProperty('--gap', px + 'px');
  $('crosshair').classList.toggle('hidden', G.scoped || !P.alive);
  $('scope').classList.toggle('hidden', !G.scoped);
  // progress bar (reload / using)
  const prog = P.reload ? { t: P.reload.t / P.reload.total, l: 'Reloading' } : P.use ? { t: P.use.t / P.use.total, l: P.use.name } : null;
  $('useBar').classList.toggle('hidden', !prog);
  if (prog) { $('useFill').style.width = prog.t * 100 + '%'; $('useLabel').textContent = prog.l; }
  // interact prompt
  const ia = G.interact;
  if (ia && P.alive) {
    $('prompt').classList.remove('hidden');
    if (ia.chest) $('prompt').innerHTML = '<kbd>E</kbd> Open chest';
    else if (ia.drop) $('prompt').innerHTML = '<kbd>E</kbd> Open <span style="color:#58b8ff">supply drop</span>';
    else if (ia.abox) $('prompt').innerHTML = '<kbd>E</kbd> Open ammo box';
    else {
      const l = ia.loot.item;
      const nm = l.kind === 'weapon' ? `<span style="color:${RARITY[l.rarity].color}">${RARITY[l.rarity].name} ${WEAPONS[l.key].name}</span>` : `${CONSUMABLES[l.key].name} ×${l.count}`;
      $('prompt').innerHTML = `<kbd>E</kbd> Pick up ${nm}`;
    }
  } else $('prompt').classList.add('hidden');
  $('skyHint').classList.toggle('hidden', !P.skydive && !P.onBarge);
  if (P.onBarge) $('skyHint').innerHTML = document.body.classList.contains('touch') ? 'Riding the Skybarge · tap <kbd>JUMP</kbd> to leap off' : 'Riding the Skybarge · <kbd>Space</kbd> jump off · mouse to look around';
  else if (P.skydive) $('skyHint').innerHTML = P.glider ? 'Gliding · <kbd>WASD</kbd> steer' : `Altitude ${Math.round(P.pos.y)}m · <kbd>Space</kbd> deploy glider`;
  // compass
  const heading = ((-P.yaw * 180 / Math.PI) % 360 + 360) % 360;
  $('compassStrip').style.transform = `translateX(${-(heading + 360) * 4}px)`;
  $('compassDeg').textContent = Math.round(heading) + '°';
  // damage numbers
  const cam = G.camera, v = new THREE.Vector3();
  for (let i = dmgNums.length - 1; i >= 0; i--) {
    const d = dmgNums[i]; d.t += dt; d.pos.y += dt * 0.8;
    v.copy(d.pos).project(cam);
    if (d.t > 0.9 || v.z > 1) { d.el.remove(); dmgNums.splice(i, 1); continue; }
    d.el.style.transform = `translate(${(v.x * 0.5 + 0.5) * innerWidth}px,${(-v.y * 0.5 + 0.5) * innerHeight}px) translate(-50%,-50%)`;
    d.el.style.opacity = 1 - d.t / 0.9;
  }
  drawMinimap();
  if (!$('fullmap').classList.contains('hidden')) drawFullMap();
}

// ---------------------------------------------------------------- maps
const w2m = (x) => (x + WORLD.half) / WORLD.size;
function drawMinimap() {
  const c = $('minimap'), g = c.getContext('2d'), P = G.player, N = c.width;
  const range = 180; // metres across
  const img = G.mapImage, s = img.width / WORLD.size;
  g.save();
  g.clearRect(0, 0, N, N);
  g.beginPath(); g.arc(N / 2, N / 2, N / 2 - 2, 0, Math.PI * 2); g.clip();
  g.fillStyle = '#1d4a5a'; g.fillRect(0, 0, N, N);
  const sx = (P.pos.x + WORLD.half - range / 2) * s, sz = (P.pos.z + WORLD.half - range / 2) * s;
  g.drawImage(img, sx, sz, range * s, range * s, 0, 0, N, N);
  const k = N / range, toMap = (x, z) => [(x - P.pos.x) * k + N / 2, (z - P.pos.z) * k + N / 2];
  drawStorm(g, toMap, k, N);
  for (const ch of G.chests) if (!ch.opened && ch.pos.distanceTo(P.pos) < 60) { const [x, y] = toMap(ch.pos.x, ch.pos.z); g.fillStyle = '#ffc845'; g.fillRect(x - 2, y - 2, 4, 4); }
  drawDrops(g, toMap);
  if (G.remote && G.remote.alive && G.match.running) { const [x, y] = toMap(G.remote.pos.x, G.remote.pos.z); dot(g, x, y, '#6dff9a'); }
  g.restore();
  arrow(g, N / 2, N / 2, P.yaw, '#fff');
  g.strokeStyle = 'rgba(255,255,255,0.5)'; g.lineWidth = 2; g.beginPath(); g.arc(N / 2, N / 2, N / 2 - 2, 0, Math.PI * 2); g.stroke();
  g.fillStyle = '#ffb238'; g.font = 'bold 13px Rajdhani, sans-serif'; g.textAlign = 'center'; g.fillText('N', N / 2, 14);
}
function drawStorm(g, toMap, k, N) {
  const S = G.storm; if (!S) return;
  const [cx, cy] = toMap(S.cur.x, S.cur.z);
  g.save();
  g.fillStyle = 'rgba(140,60,230,0.42)';
  g.beginPath(); g.rect(-10, -10, N * 4 + 20, N * 4 + 20); g.arc(cx, cy, S.cur.r * k, 0, Math.PI * 2, true); g.fill('evenodd');
  g.strokeStyle = '#b77bff'; g.lineWidth = 2; g.beginPath(); g.arc(cx, cy, S.cur.r * k, 0, Math.PI * 2); g.stroke();
  if (S.next) { const [nx, ny] = toMap(S.next.x, S.next.z); g.strokeStyle = '#ffffff'; g.setLineDash([5, 4]); g.beginPath(); g.arc(nx, ny, Math.max(S.next.r * k, 1), 0, Math.PI * 2); g.stroke(); g.setLineDash([]); }
  g.restore();
}
function drawDrops(g, toMap) {
  for (const d of G.drops || []) {
    if (d.opened) continue;
    const [x, y] = toMap(d.pos.x, d.pos.z);
    g.fillStyle = '#58b8ff'; g.strokeStyle = '#002'; g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(x, y - 6); g.lineTo(x + 6, y); g.lineTo(x, y + 6); g.lineTo(x - 6, y); g.closePath(); g.fill(); g.stroke();
  }
}
function dot(g, x, y, c) { g.fillStyle = c; g.strokeStyle = '#000'; g.lineWidth = 1.5; g.beginPath(); g.arc(x, y, 4, 0, Math.PI * 2); g.fill(); g.stroke(); }
function arrow(g, x, y, yaw, c) {
  g.save(); g.translate(x, y); g.rotate(-yaw);
  g.fillStyle = c; g.strokeStyle = '#000'; g.lineWidth = 1.5;
  g.beginPath(); g.moveTo(0, -8); g.lineTo(6, 6); g.lineTo(0, 3); g.lineTo(-6, 6); g.closePath(); g.fill(); g.stroke();
  g.restore();
}
export function toggleMap(force) {
  const m = $('fullmap'); const show = force !== undefined ? force : m.classList.contains('hidden');
  m.classList.toggle('hidden', !show);
}
function drawFullMap() {
  const c = $('fullmapCanvas'), g = c.getContext('2d'), N = c.width, P = G.player;
  g.drawImage(G.mapImage, 0, 0, N, N);
  const k = N / WORLD.size, toMap = (x, z) => [w2m(x) * N, w2m(z) * N];
  drawStorm(g, toMap, k, N);
  g.textAlign = 'center';
  for (const p of POIS) {
    const [x, y] = toMap(p.x, p.z);
    g.font = 'bold 15px Rajdhani, sans-serif'; g.lineWidth = 3; g.strokeStyle = 'rgba(0,0,0,0.75)'; g.fillStyle = '#fff';
    g.strokeText(p.name.toUpperCase(), x, y); g.fillText(p.name.toUpperCase(), x, y);
  }
  drawDrops(g, toMap);
  if (G.remote && G.remote.alive && G.match.running) { const [x, y] = toMap(G.remote.pos.x, G.remote.pos.z); dot(g, x, y, '#6dff9a'); }
  const [px, py] = toMap(P.pos.x, P.pos.z); arrow(g, px, py, P.yaw, '#ffb238');
  // grid
  g.strokeStyle = 'rgba(255,255,255,0.12)'; g.lineWidth = 1;
  for (let i = 1; i < 8; i++) { g.beginPath(); g.moveTo(i * N / 8, 0); g.lineTo(i * N / 8, N); g.moveTo(0, i * N / 8); g.lineTo(N, i * N / 8); g.stroke(); }
}
