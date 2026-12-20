// Gameplay: player, camera, combat, bots, building, loot, storm and two-player co-op.
import * as THREE from 'three';
import { G, WEAPONS, CONSUMABLES, RARITY, BOT_NAMES, STORM_PHASES, CELL, LEVEL_H, CONE_H, PLAYER_R, WORLD, BUILD_MATS, MAT_KEYS, MAT_CAP, rng, clamp, lerp } from './config.js';
import { gridAdd, gridRemove, destroyProp, resetProps, terrainHeight, groundHeight, resolveCollisions, raycast, setTreeAlive, glowTexture, POIS, updateGrass, ensureTex, rampHeight, surfaceMat } from './world.js';
import { CharacterModel, makeItemModel, OUTFITS, outfitIndex } from './characters.js';
import * as UI from './ui.js';

const V3 = THREE.Vector3;
const UP = new V3(0, 1, 0);
const BASE_FOV = 72;

export const input = { keys: {}, pressed: new Set(), lmb: false, lmbPressed: false, rmb: false, rmbPressed: false, wheel: 0, sens: 0.0022,
  ax: 0, ay: 0, sprint: false }; // ax/ay: analog stick (touch), -1..1

// ---------------------------------------------------------------- audio (synthesized, no downloads)
let actx = null, noiseBuf = null, master = null, verb = null;
function audio() {
  if (!actx) {
    try { actx = new (window.AudioContext || window.webkitAudioContext)(); } catch { return null; }
    noiseBuf = actx.createBuffer(1, actx.sampleRate * 0.6, actx.sampleRate);
    const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    master = actx.createDynamicsCompressor(); master.threshold.value = -14; master.ratio.value = 6; master.connect(actx.destination);
    // short synthetic reverb so shots ring out across the island
    try {
      // Low: a short mono tail, the convolver is the costliest node in the graph
      const nch = G.q.potato ? 1 : 2, len = actx.sampleRate * (G.q.potato ? 0.7 : 1.6), ir = actx.createBuffer(nch, len, actx.sampleRate);
      for (let ch = 0; ch < nch; ch++) { const c = ir.getChannelData(ch); for (let i = 0; i < len; i++) c[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3.2); }
      verb = actx.createConvolver(); verb.buffer = ir; const vg = actx.createGain(); vg.gain.value = 0.32; verb.connect(vg); vg.connect(master);
    } catch { verb = null; }
  }
  if (actx.state === 'suspended') actx.resume();
  return actx;
}
function noise(a, t, dur, type, freq, q, vol, dest, attack = 0.002) {
  const src = a.createBufferSource(); src.buffer = noiseBuf; src.playbackRate.value = 0.8 + Math.random() * 0.4;
  const f = a.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
  const g = a.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + attack); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(f); f.connect(g); g.connect(dest); src.start(t); src.stop(t + dur + 0.02);
  return f;
}
function tone(a, t, dur, type, f0, f1, vol, dest) {
  const o = a.createOscillator(); o.type = type; o.frequency.setValueAtTime(f0, t); if (f1) o.frequency.exponentialRampToValueAtTime(f1, t + dur);
  const g = a.createGain(); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g); g.connect(dest); o.start(t); o.stop(t + dur + 0.02);
}
// dist: metres from the listener; far shots arrive late (speed of sound) and lose their high end
export function sfx(type, vol = 1, key = '', dist = 0) {
  const a = audio(); if (!a || vol <= 0.01) return;
  const t = a.currentTime + (dist > 0 ? Math.min(dist / 343, 0.6) : 0);
  const out = a.createGain(); out.gain.value = 1; out.connect(master);
  if (verb && (type === 'shot' || type === 'break' || type === 'fall')) { const s = a.createGain(); s.gain.value = clamp(0.4 + dist / 120, 0.4, 1.4); out.connect(s); s.connect(verb); }
  const far = clamp(1 - dist / 220, 0.15, 1);
  if (type === 'shot') {
    const spec = { sniper: [2200, 0.7, 70], shotgun: [1500, 0.5, 80], ar: [3400, 0.22, 110], smg: [4400, 0.14, 140], pistol: [3800, 0.18, 120] }[key] || [3000, 0.2, 110];
    noise(a, t, spec[1], 'lowpass', spec[0] * far, 0.7, 0.55 * vol, out);                 // blast
    noise(a, t, spec[1] * 0.5, 'highpass', 2500, 0.5, 0.18 * vol * far, out);            // crack
    tone(a, t, 0.16, 'sine', spec[2], 35, 0.55 * vol, out);                               // thump
    if (key === 'shotgun' || key === 'sniper') setTimeout(() => sfx('rack', vol * 0.6), key === 'sniper' ? 420 : 350);
  } else if (type === 'rack') {
    noise(a, t, 0.05, 'bandpass', 2200, 4, 0.25 * vol, out); noise(a, t + 0.11, 0.06, 'bandpass', 1600, 4, 0.28 * vol, out);
  } else if (type === 'step') {
    noise(a, t, 0.07, 'lowpass', key === 'build' ? 900 : key === 'water' ? 1400 : 520, 1, 0.16 * vol, out, 0.004);
  } else if (type === 'land') {
    noise(a, t, 0.18, 'lowpass', 300, 1, 0.5 * vol, out); tone(a, t, 0.15, 'sine', 90, 40, 0.3 * vol, out);
  } else if (type === 'clang') {
    tone(a, t, 0.35, 'triangle', 1180, 900, 0.12 * vol, out); tone(a, t, 0.28, 'square', 1730, 1500, 0.04 * vol, out); noise(a, t, 0.05, 'highpass', 3000, 1, 0.2 * vol, out);
  } else if (type === 'chop') {
    noise(a, t, 0.1, 'bandpass', 700, 2, 0.45 * vol, out); tone(a, t, 0.08, 'square', 220, 120, 0.06 * vol, out);
  } else if (type === 'fall') {
    noise(a, t, 1.2, 'lowpass', 400, 1, 0.5 * vol, out, 0.3); tone(a, t + 0.9, 0.4, 'sine', 70, 35, 0.5 * vol, out);
  } else if (type === 'build') {
    const f = key === 'metal' ? 1600 : key === 'stone' ? 500 : 900;
    noise(a, t, 0.12, 'bandpass', f, 3, 0.4 * vol, out); tone(a, t, 0.1, 'triangle', key === 'metal' ? 420 : 160, 90, 0.18 * vol, out);
  } else if (type === 'break') {
    noise(a, t, 0.45, 'lowpass', key === 'metal' ? 2400 : key === 'stone' ? 800 : 1400, 1, 0.6 * vol, out);
    if (key === 'metal') tone(a, t, 0.4, 'triangle', 700, 300, 0.12 * vol, out);
  } else if (type === 'edit') {
    noise(a, t, 0.06, 'bandpass', 1800, 6, 0.25 * vol, out); tone(a, t, 0.08, 'sine', 900, 1400, 0.08 * vol, out);
  } else if (type === 'shieldhit') {
    tone(a, t, 0.12, 'sine', 1600, 2600, 0.12 * vol, out); noise(a, t, 0.08, 'highpass', 5000, 1, 0.1 * vol, out);
  } else if (type === 'broke') { // enemy shield broken
    tone(a, t, 0.25, 'triangle', 2400, 600, 0.18 * vol, out); noise(a, t, 0.2, 'highpass', 4000, 1, 0.2 * vol, out);
  } else if (type === 'drop') {
    tone(a, t, 0.6, 'sine', 440, 660, 0.15 * vol, out); tone(a, t + 0.25, 0.6, 'sine', 660, 880, 0.12 * vol, out);
  } else {
    const spec = { hit: [880, 0.06, 'square', 0.08], head: [1320, 0.09, 'square', 0.1], kill: [520, 0.3, 'triangle', 0.2],
      pick: [660, 0.1, 'sine', 0.2], chest: [990, 0.35, 'sine', 0.2], hurt: [160, 0.12, 'sawtooth', 0.12], reload: [400, 0.05, 'square', 0.06] }[type] || [440, 0.1, 'sine', 0.1];
    const up = type === 'pick' || type === 'chest' ? 1.6 : type === 'kill' ? 2 : 0;
    tone(a, t, spec[1], spec[2], spec[0], up ? spec[0] * up : 0, spec[3] * vol, out);
  }
}
const volAt = (p) => clamp(1 - G.camera.position.distanceTo(p) / 240, 0, 1);
const distTo = (p) => G.camera.position.distanceTo(p);

// looping wind while skydiving / gliding, and a low rumble near the storm wall
let windNode = null;
function updateAmbience() {
  const a = actx; if (!a) return;
  if (!windNode) {
    const src = a.createBufferSource(); src.buffer = noiseBuf; src.loop = true;
    const f = a.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 500; f.Q.value = 0.6;
    const g = a.createGain(); g.gain.value = 0;
    src.connect(f); f.connect(g); g.connect(master); src.start();
    windNode = { f, g };
  }
  const P = G.player, run = G.match.running && P.alive;
  const spd = run && (P.skydive || P.onBarge) ? P.vel.length() : 0;
  let storm = 0;
  if (run && G.storm) { const d = Math.abs(Math.hypot(P.pos.x - G.storm.cur.x, P.pos.z - G.storm.cur.z) - G.storm.cur.r); storm = clamp(1 - d / 40, 0, 1) * 0.12 + (outside(P.pos) ? 0.1 : 0); }
  const target = run ? Math.max(P.onBarge ? 0.05 : spd / 42 * 0.35, storm) : 0;
  windNode.g.gain.setTargetAtTime(target, a.currentTime, 0.3);
  windNode.f.frequency.setTargetAtTime(storm > spd / 120 ? 220 : 380 + spd * 18, a.currentTime, 0.3);
}

// ---------------------------------------------------------------- effects
const fx = [];
const tracerGeo = new THREE.CylinderGeometry(0.018, 0.018, 1, 4, 1, true);
const tracerMats = {};
function tracerMat(c) { return tracerMats[c] || (tracerMats[c] = new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false, fog: false })); }
export function tracer(a, b, color = 0xffe7a0) {
  const len = a.distanceTo(b); if (len < 0.3) return;
  const m = new THREE.Mesh(tracerGeo, tracerMat(color));
  m.position.copy(a).lerp(b, 0.5); m.scale.set(1, len, 1);
  m.quaternion.setFromUnitVectors(UP, new V3().subVectors(b, a).normalize());
  G.scene.add(m); fx.push({ obj: m, t: 0, life: 0.06 });
}
const spriteMats = {};
function puff(p, color = 0xffffff, size = 0.6, life = 0.18) {
  const mat = spriteMats[color] || (spriteMats[color] = new THREE.SpriteMaterial({ map: glowTexture(), color, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
  const s = new THREE.Sprite(mat); s.position.copy(p); s.scale.setScalar(size);
  G.scene.add(s); fx.push({ obj: s, t: 0, life, grow: size * 2 });
}
// dust that drifts up and fades (normal blending, so it reads as smoke rather than light)
const dustMats = {};
function dust(p, color = 0xb8a890, size = 1.2, life = 0.9, n = 1) {
  const mat = dustMats[color] || (dustMats[color] = new THREE.SpriteMaterial({ map: glowTexture(), color, transparent: true, depthWrite: false, opacity: 0.5 }));
  if (G.q.potato) n = Math.min(n, 2);
  for (let i = 0; i < n; i++) {
    const s = new THREE.Sprite(mat.clone()); s.position.copy(p).add(new V3((Math.random() - 0.5) * size, Math.random() * 0.3, (Math.random() - 0.5) * size));
    s.scale.setScalar(size * (0.6 + Math.random() * 0.6));
    G.scene.add(s); fx.push({ obj: s, t: 0, life: life * (0.7 + Math.random() * 0.6), grow: size * 0.9, rise: 0.6, fade: 0.5 });
  }
}
// small physical chunks: wood chips, stone grit, metal sparks
const chipGeo = new THREE.BoxGeometry(1, 1, 1);
const chipMats = {};
const MAX_CHIPS = 160; // Low uses a third of this (see chips)
let chipCount = 0;
function chips(p, dir, color, n = 6, size = 0.07, speed = 4) {
  const mat = chipMats[color] || (chipMats[color] = new THREE.MeshLambertMaterial({ color }));
  if (G.q.potato) n = Math.ceil(n / 2);
  const cap = G.q.potato ? 50 : MAX_CHIPS;
  for (let i = 0; i < n && chipCount < cap; i++) {
    const m = new THREE.Mesh(chipGeo, mat); m.position.copy(p);
    m.scale.set(size * (0.6 + Math.random()), size * (0.5 + Math.random() * 0.8), size * (0.6 + Math.random()));
    m.rotation.set(Math.random() * 6, Math.random() * 6, Math.random() * 6);
    const v = new V3((Math.random() - 0.5) * 2, Math.random() * 1.4 + 0.4, (Math.random() - 0.5) * 2).multiplyScalar(speed);
    if (dir) v.addScaledVector(dir, -speed * 0.6);
    G.scene.add(m); chipCount++;
    fx.push({ obj: m, t: 0, life: 0.9 + Math.random() * 0.7, vel: v, spin: new V3(Math.random() * 12, Math.random() * 12, 0), chip: true });
  }
}
function debris(p, mat) {
  const color = mat === 'metal' ? 0x9aa4ac : mat === 'stone' ? 0x8c7c70 : 0x8a6236;
  chips(p, null, color, 16, 0.28, 5);
  dust(p, mat === 'metal' ? 0x9a9a9a : 0xa89880, 2.6, 1.3, 4);
}
// muzzle flash: one shared light, flicked on for a frame or two
let flashLight = null, flashT = 0;
function muzzleFlash(p) {
  if (G.q.potato) return;
  if (!flashLight) { flashLight = new THREE.PointLight(0xffc070, 0, 9, 2); G.scene.add(flashLight); }
  flashLight.position.copy(p); flashLight.intensity = G.q.pbr ? 30 : 6; flashT = 0.05;
}
// camera shake (trauma model: offset grows with the square of trauma)
export function shake(a) { G.shakeT = Math.min(1, (G.shakeT || 0) + a); }
function updateFx(dt) {
  if (flashLight && flashT > 0) { flashT -= dt; if (flashT <= 0) flashLight.intensity = 0; }
  for (let i = fx.length - 1; i >= 0; i--) {
    const f = fx[i]; f.t += dt;
    if (f.grow) f.obj.scale.setScalar(f.obj.scale.x + f.grow * dt);
    if (f.rise) f.obj.position.y += f.rise * dt;
    if (f.fade) f.obj.material.opacity = f.fade * (1 - f.t / f.life);
    if (f.vel) {
      f.vel.y -= 18 * dt; f.obj.position.addScaledVector(f.vel, dt);
      f.obj.rotation.x += f.spin.x * dt; f.obj.rotation.y += f.spin.y * dt;
      const g = terrainHeight(f.obj.position.x, f.obj.position.z);
      if (f.obj.position.y < g + 0.03) { f.obj.position.y = g + 0.03; f.vel.multiplyScalar(0.35); f.vel.y = Math.abs(f.vel.y) * 0.3; f.spin.multiplyScalar(0.5); }
    }
    if (f.t >= f.life) { G.scene.remove(f.obj); if (f.chip) chipCount--; else if (f.fade) f.obj.material.dispose(); fx.splice(i, 1); }
  }
}

// ---------------------------------------------------------------- networking (PeerJS, two players, co-op)
export const Net = { peer: null, conn: null, host: false, connected: false, myId: null };
export function initNet() {
  if (typeof Peer === 'undefined') { UI.setPeerStatus('Multiplayer unavailable (PeerJS failed to load)'); return; }
  const peer = new Peer();
  Net.peer = peer;
  peer.on('open', id => { Net.myId = id; UI.setMyId(id); });
  peer.on('connection', c => { if (Net.conn) { c.close(); return; } Net.host = true; attachConn(c); });
  peer.on('error', e => UI.setPeerStatus('Connection error: ' + e.type));
}
export function joinPeer(id) {
  if (!Net.peer || !id) return;
  Net.host = false;
  UI.setPeerStatus('Connecting…');
  attachConn(Net.peer.connect(id.trim(), { reliable: true }));
}
function attachConn(c) {
  Net.conn = c;
  c.on('open', () => {
    Net.connected = true;
    UI.setPeerStatus(Net.host ? 'Friend joined. Press Play to drop in together.' : 'Connected. Waiting for your friend to press Play…');
    UI.setPlayEnabled(Net.host);
    ensureRemote();
  });
  c.on('data', onNet);
  c.on('close', () => {
    Net.connected = false; Net.conn = null; Net.host = false;
    UI.setPeerStatus('Friend disconnected'); UI.setPlayEnabled(true);
    if (G.remote) { G.remote.alive = false; G.remote.model.root.visible = false; }
  });
}
function send(m) { if (Net.connected && Net.conn) { try { Net.conn.send(m); } catch { /* ignore */ } } }
const isGuest = () => Net.connected && !Net.host;

function ensureRemote() {
  if (G.remote) return;
  G.remote = { name: 'Friend', pos: new V3(0, -50, 0), target: new V3(0, -50, 0), yaw: 0, pitch: 0, alive: false, anim: 'Idle', isRemote: true,
    skin: null, model: new CharacterModel(G.scene, { tint: 0x9dffb8, shadows: G.q.shadows, outfit: 1 }) };
  G.remote.model.root.visible = false;
}

function onNet(m) {
  switch (m.t) {
    case 'start': startMatch(m.seed); break;
    case 'st': {
      ensureRemote(); const r = G.remote;
      if (m.sk2 && m.sk2 !== r.skin && OUTFITS.some(o => o.key === m.sk2)) { r.skin = m.sk2; const vis = r.model.root.visible; r.model.dispose(G.scene); r.model = new CharacterModel(G.scene, { shadows: G.q.shadows, outfit: outfitIndex(m.sk2) }); r.model.root.visible = vis; }
      r.target.fromArray(m.p); if (!r.alive && m.al) { r.pos.copy(r.target); r.model.revive(); }
      r.yaw = m.y; r.pitch = m.pi; r.anim = m.a; r.upper = m.ub || null; r.alive = m.al; r.skydive = m.sk; r.onBarge = m.ob;
      r.model.setWeapon(m.w, m.r); r.model.root.visible = G.match && G.match.running;
      break;
    }
    case 'shot': { if (G.remote) G.remote.model.fire(m.k === 'pickaxe' ? 'Sword_Slash' : 'Idle_Gun_Shoot', m.k === 'pickaxe' ? 2.3 : 1.8, m.k === 'pickaxe' ? 0 : 0.3); if (m.k === 'pickaxe') break; const a = new V3().fromArray(m.a); for (const e of m.e) tracer(a, new V3().fromArray(e)); sfx('shot', volAt(a) * 0.8, m.k, distTo(a)); break; }
    case 'build': placePiece(m.type, m.cx, m.cz, m.y0, m.dir, null, false, m.m || 'wood'); break;
    case 'pedit': { const p = G.pieces.get(m.k); if (p) editPiece(p, m.e, false); break; }
    case 'sdrop': spawnSupplyDrop(m.x, m.z, m.id, false); break;
    case 'sopen': { const d = G.drops.find(x => x.id === m.id); if (d) openSupplyDrop(d, false); break; }
    case 'prop': { const p = G.props[m.id]; if (p && p.alive) { p.hp = 0.01; damageProp(p, 1, false); } break; }
    case 'abox': { const b = G.ammoBoxes[m.id]; if (b) openAmmoBox(b, false); break; }
    case 'pdmg': { const p = G.pieces.get(m.k); if (p) { p.hp = m.hp; tintPiece(p); } break; }
    case 'pdel': { const p = G.pieces.get(m.k); if (p) removePiece(p, false); break; }
    case 'chest': { const c = G.chests[m.id]; if (c) openChest(c, false); break; }
    case 'pick': { const l = G.loot.find(x => x.id === m.id); if (l) removeLoot(l); break; }
    case 'drop': spawnLoot(m.item, new V3().fromArray(m.p), m.id); break;
    case 'tree': { const t = G.trees[m.i]; if (t && t.alive) setTreeAlive(t, false); break; }
    case 'bots': for (const s of m.b) { const b = G.bots[s[0]]; if (b) applyBotState(b, s); } break;
    case 'bhit': { const b = G.bots[m.i]; if (b && b.alive) damageBot(b, m.d, G.remote, m.h); break; }
    case 'dmg': damagePlayer(m.d, { name: m.by }); break;
    case 'bshot': { const bb = G.bots[m.i]; if (bb) bb.model.fire('Idle_Gun_Shoot', 1.8, 0.3); const a = new V3().fromArray(m.a), e = new V3().fromArray(m.e); tracer(a, e, 0xff9a7a); sfx('shot', volAt(a) * 0.7, m.k, distTo(a)); break; }
    case 'feed': UI.feed(m.s); break;
    case 'kill': G.player.kills++; UI.elimBanner(m.n || 'an opponent', G.player.kills); break;
    case 'win': if (G.match && !G.match.over) endMatch(true); break;
  }
}

// ---------------------------------------------------------------- player
function newPlayer() {
  return {
    name: 'You', pos: new V3(), vel: new V3(), yaw: 0, pitch: 0, onGround: false, hp: 100, shield: 0, alive: true, kills: 0,
    skydive: false, glider: false, swimming: false, onBarge: false,
    inv: [{ kind: 'weapon', key: 'pickaxe', rarity: 0 }, null, null, null, null, null], slot: 0,
    ammo: { light: 0, medium: 0, heavy: 0, shells: 0 }, mats: { wood: 100, stone: 0, metal: 0 }, bmat: 'wood',
    build: null, aimT: 0, nextFire: 0, reload: null, use: null, bloom: 0, swing: 0, faceYaw: 0, lastShotT: -10, deathT: 0,
    kick: 0, airPeak: 0, mantle: null, stepT: 0, killer: null,
    stats: { dmg: 0, harvested: 0, built: 0, start: 0, headshots: 0 },
  };
}

// ---------------------------------------------------------------- match lifecycle
// swap the player's outfit from the menu
export function setSkin(key) {
  const P = G.player; if (!P || P.model.outfit === key) return;
  const vis = P.model.root.visible;
  P.model.dispose(G.scene);
  P.model = new CharacterModel(G.scene, { shadows: G.q.shadows, outfit: outfitIndex(key) });
  P.model.root.visible = vis;
}

export function initGame() {
  G.pieces = new Map(); G.loot = []; G.bots = []; G.building = []; G.drops = [];
  makeAmmoBoxes();
  G.player = newPlayer();
  G.player.model = new CharacterModel(G.scene, { shadows: G.q.shadows, outfit: outfitIndex(localStorage.getItem('fl_skin')) });
  G.player.model.root.visible = false;
  G.match = { running: false, over: false };
  // storm wall
  const c = document.createElement('canvas'); c.width = 64; c.height = 256;
  const g = c.getContext('2d'); const gr = g.createLinearGradient(0, 0, 0, 256);
  gr.addColorStop(0, 'rgba(170,90,255,0)'); gr.addColorStop(0.35, 'rgba(150,70,240,0.45)'); gr.addColorStop(1, 'rgba(90,30,170,0.9)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 256);
  for (let i = 0; i < 90; i++) { g.fillStyle = `rgba(${200 + Math.random() * 55 | 0},170,255,${Math.random() * 0.3})`; g.fillRect(Math.random() * 64, Math.random() * 256, 1 + Math.random() * 2, 20 + Math.random() * 80); }
  const tex = new THREE.CanvasTexture(c); tex.wrapS = THREE.RepeatWrapping; tex.repeat.set(30, 1);
  const wall = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 96, 1, true),
    new THREE.MeshBasicMaterial({ map: tex, transparent: true, side: THREE.DoubleSide, depthWrite: false, fog: false, opacity: 0.75 }));
  wall.scale.set(420, 320, 420); wall.position.y = 100; wall.visible = false;
  G.scene.add(wall); G.stormWall = wall;
  // build ghost
  G.ghost = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: 0x5ad0ff, transparent: true, opacity: 0.35, depthWrite: false }));
  G.ghost.visible = false; G.scene.add(G.ghost);
  G.ghostCone = new THREE.Mesh(coneGeometry(), G.ghost.material);
  G.ghostCone.visible = false; G.scene.add(G.ghostCone);
  G.barge = { mesh: makeSkybarge(), active: false };
  G.barge.mesh.visible = false; G.scene.add(G.barge.mesh);
  // harvesting weak spot: an amber ring that doubles damage and materials when hit
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.13, 0.22, 28),
    new THREE.MeshBasicMaterial({ color: 0xffb238, transparent: true, opacity: 0.95, depthTest: false, fog: false, side: THREE.DoubleSide }));
  ring.renderOrder = 10; ring.visible = false; G.scene.add(ring);
  G.weak = { mesh: ring, ref: null, t: 0 };
}

// ---------------------------------------------------------------- Skybarge (the drop airship)
function makeSkybarge() {
  const g = new THREE.Group();
  const lam = (c) => (G.q.pbr ? new THREE.MeshStandardMaterial({ color: c, roughness: 0.6 }) : new THREE.MeshLambertMaterial({ color: c }));
  // striped canvas envelope in the game's amber/teal colours
  const c = document.createElement('canvas'); c.width = 256; c.height = 64; const x = c.getContext('2d');
  for (let i = 0; i < 8; i++) { x.fillStyle = i % 2 ? '#ffb238' : '#f4ead8'; x.fillRect(i * 32, 0, 32, 64); }
  x.fillStyle = '#39e0c6'; x.fillRect(0, 28, 256, 8);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  const envMat = G.q.pbr ? new THREE.MeshStandardMaterial({ map: tex, roughness: 0.55 }) : new THREE.MeshLambertMaterial({ map: tex });
  const env = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), envMat);
  env.scale.set(6.5, 6, 17); env.position.y = 7; g.add(env);
  // tail fins
  const finMat = lam(0x1f7f72);
  for (let i = 0; i < 4; i++) {
    const fin = new THREE.Mesh(new THREE.BoxGeometry(0.25, 4.2, 4.5), finMat);
    const a = i * Math.PI / 2; fin.position.set(Math.sin(a) * 4.2, 7 + Math.cos(a) * 4.2, -14.5); fin.rotation.z = -a; g.add(fin);
  }
  // wooden gondola hanging underneath, with a rail and lanterns
  const wood = surfaceMat('planks', '#8a6a48');
  const hull = new THREE.Mesh(new THREE.BoxGeometry(4, 1.6, 10), wood); hull.position.y = -1.4; g.add(hull);
  const keel = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 2, 2.2, 4, 1), wood); keel.rotation.set(-Math.PI / 2, Math.PI / 4, 0); keel.position.set(0, -1.4, 6.1); g.add(keel);
  const rail = lam(0x5a3d26);
  for (const sx of [-1.9, 1.9]) { const r = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.12, 10), rail); r.position.set(sx, -0.1, 0); g.add(r); }
  const rope = lam(0x3a2c20);
  for (const [sx, sz] of [[-1.8, -4.5], [1.8, -4.5], [-1.8, 4.5], [1.8, 4.5], [-1.8, 0], [1.8, 0]]) {
    const r = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 2.6, 4), rope); r.position.set(sx * 1.25, 1.2, sz); r.rotation.z = sx * 0.12; g.add(r);
  }
  const lamp = new THREE.MeshBasicMaterial({ color: 0xffc865 });
  for (const sz of [-4.6, 4.6]) { const l = new THREE.Mesh(new THREE.SphereGeometry(0.22, 8, 6), lamp); l.position.set(0, -0.2, sz); g.add(l); }
  // propeller at the stern
  const prop = new THREE.Group(); prop.position.set(0, -1.4, -5.4); g.add(prop);
  for (let i = 0; i < 3; i++) { const b = new THREE.Mesh(new THREE.BoxGeometry(0.35, 2.6, 0.08), rail); b.rotation.z = i * Math.PI * 2 / 3; b.position.y = 0; prop.add(b); }
  g.userData.prop = prop;
  g.traverse(o => { if (o.isMesh) o.castShadow = false; });
  return g;
}
function bargePos(t, out = new V3()) {
  const b = G.barge, k = clamp((t - b.t0) / b.dur, 0, 1);
  return out.copy(b.a).lerp(b.b, k);
}
function updateBarge(dt) {
  const b = G.barge; if (!b.active) return;
  const k = (G.time - b.t0) / b.dur;
  bargePos(G.time, b.mesh.position);
  b.mesh.position.y += Math.sin(G.time * 0.8) * 0.6;
  b.mesh.rotation.z = Math.sin(G.time * 0.6) * 0.03;
  b.mesh.userData.prop.rotation.z += dt * 14;
  if (k >= 1) { b.active = false; b.mesh.visible = false; }
}
function leaveBarge(P, auto) {
  P.onBarge = false; P.skydive = true; P.glider = false;
  P.pos.y -= 3.5;
  P.vel.copy(G.barge.dir).multiplyScalar(G.barge.speed * 0.35); P.vel.y = -4;
  UI.toast(auto ? 'Last stop! Everyone off.' : 'Jumped! Steer toward a landing spot.');
  sfx('build', 0.6);
}

function resetMatch() {
  for (const b of G.bots) b.model.dispose(G.scene);
  G.bots = [];
  for (const l of G.loot) G.scene.remove(l.group);
  G.loot = [];
  for (const p of G.pieces.values()) G.scene.remove(p.mesh);
  G.pieces.clear();
  for (const c of G.colliders) if (c.kind === 'piece') { c.dead = true; gridRemove(c); }
  G.colliders = G.colliders.filter(c => c.kind !== 'piece');
  G.ramps = G.ramps.filter(r => !r.piece); // keep building stairs
  resetProps();
  for (const c of G.chests) { c.opened = false; c.band.visible = true; c.glow.visible = true; }
  for (const t of G.trees) if (!t.alive) { t.hp = 100; setTreeAlive(t, true); }
  for (const f of fx) G.scene.remove(f.obj);
  fx.length = 0; chipCount = 0;
  G.building = [];
  for (const d of G.drops) G.scene.remove(d.group);
  G.drops = [];
  for (const b of G.ammoBoxes) { b.opened = false; b.lid.visible = true; b.glow.visible = true; }
  const model = G.player.model;
  Object.assign(G.player, newPlayer(), { model });
  model.tilt.rotation.set(0, 0, 0); model.revive(); model.stopEmote();
  if (G.remote) { G.remote.alive = false; }
  G.lastDropPhase = 0; G.shakeT = 0;
}

export function hostStart() {
  const seed = (Math.random() * 1e9) | 0;
  if (Net.connected && Net.host) send({ t: 'start', seed });
  startMatch(seed);
}

export function startMatch(seed) {
  resetMatch();
  G.matchSeed = seed;
  G.match = { running: true, over: false, start: G.time, endAt: 0 };
  const R = rng(seed);
  // everyone boards the Skybarge, which crosses the island on a random line
  const P = G.player, b = G.barge;
  const ang = R() * Math.PI * 2, off = (R() - 0.5) * 220;
  const dir = new V3(Math.cos(ang), 0, Math.sin(ang)), side = new V3(-dir.z, 0, dir.x);
  b.dir = dir; b.speed = 24;
  b.a = side.clone().multiplyScalar(off).addScaledVector(dir, -WORLD.half * 1.15).setY(190);
  b.b = side.clone().multiplyScalar(off).addScaledVector(dir, WORLD.half * 1.15).setY(190);
  b.t0 = G.time; b.dur = b.a.distanceTo(b.b) / b.speed;
  b.active = true; b.mesh.visible = true;
  b.mesh.rotation.set(0, Math.atan2(dir.x, dir.z), 0);
  updateBarge(0);
  P.onBarge = true; P.skydive = false; P.glider = false; P.vel.set(0, 0, 0);
  P.pos.copy(b.mesh.position).add(new V3(isGuest() ? 1 : -1, -1, 0));
  P.yaw = Math.atan2(-dir.x, -dir.z) + 0.6; P.pitch = -0.25;
  P.model.root.visible = true;
  P.model.setWeapon('pickaxe');
  spawnBots(seed);
  spawnFloorLoot(seed);
  initStorm(seed);
  P.stats.start = G.time;
  UI.showHUD();
  UI.toast(document.body.classList.contains('touch') ? 'All aboard the Skybarge! Tap JUMP to leap off.' : 'All aboard the Skybarge! Press Space to jump.');
}

function endMatch(win) {
  if (G.match.over) return;
  G.match.over = true;
  const alive = countAlive();
  const place = win ? 1 : alive + 1;
  const P = G.player, st = P.stats;
  if (win && P.alive) { P.model.playEmote('Wave'); P.emoting = true; }
  setTimeout(() => UI.endScreen({ win, place, kills: P.kills, guest: isGuest(), dmg: Math.round(st.dmg), harvested: st.harvested, built: st.built,
    time: (P.alive ? G.time : P.deathT0 || G.time) - st.start, headshots: st.headshots, killer: P.killer }), win ? 900 : 2600);
}

export function countAlive() {
  let n = G.bots.filter(b => b.alive).length + (G.player.alive ? 1 : 0);
  if (Net.connected && G.remote && G.remote.alive) n++;
  return n;
}

// ---------------------------------------------------------------- items
const WEAPON_POOL = ['pistol', 'smg', 'smg', 'ar', 'ar', 'ar', 'shotgun', 'shotgun', 'sniper'];
function rollRarity(R, bonus = 0) { const r = R() + bonus; return r < 0.42 ? 0 : r < 0.7 ? 1 : r < 0.88 ? 2 : r < 0.97 ? 3 : 4; }
function weaponItem(key, rarity) { return { kind: 'weapon', key, rarity, inMag: WEAPONS[key].mag }; }
function ammoItem(type) { return { kind: 'ammo', type, count: { light: 36, medium: 30, heavy: 6, shells: 10 }[type] }; }
function consumableItem(R) {
  const k = ['bandage', 'bandage', 'medkit', 'shieldS', 'shieldS', 'shieldL'][Math.floor(R() * 6)];
  return { kind: 'item', key: k, count: { bandage: 5, medkit: 1, shieldS: 3, shieldL: 1 }[k] };
}

let lootSeq = 0;
function spawnLoot(item, pos, id) {
  id = id || (Net.host ? 'h' : isGuest() ? 'g' : 's') + (lootSeq++);
  const g = new THREE.Group();
  const m = makeItemModel(item); m.scale.setScalar(item.kind === 'weapon' ? 1.25 : 1.6); g.add(m);
  const color = item.kind === 'weapon' ? RARITY[item.rarity].color : item.kind === 'ammo' ? '#d9d2a0' : item.kind === 'mat' ? BUILD_MATS[item.mat].color : CONSUMABLES[item.key].color;
  const beam = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0.7 }));
  beam.scale.set(0.9, item.kind === 'weapon' ? 2.6 : 1.4, 1); beam.position.y = item.kind === 'weapon' ? 0.7 : 0.3;
  g.add(beam);
  const y = groundHeight(pos.x, pos.z, pos.y + 1.5, 0.6);
  g.position.set(pos.x, y + 0.35, pos.z);
  G.scene.add(g);
  const l = { id, item, group: g, model: m, pos: g.position, spin: Math.random() * 6 };
  G.loot.push(l);
  return l;
}
function dropLoot(item, pos) {
  const l = spawnLoot(item, pos);
  send({ t: 'drop', id: l.id, item, p: pos.toArray() });
}
function removeLoot(l) { G.scene.remove(l.group); const i = G.loot.indexOf(l); if (i >= 0) G.loot.splice(i, 1); }

function spawnFloorLoot(seed) {
  const R = rng(seed ^ 0xF100);
  for (const b of G.buildings) {
    if (R() > 0.7) continue;
    if (!b.spots.length) continue;
    const r = R(), spot = b.spots[Math.floor(R() * b.spots.length)];
    const item = r < 0.5 ? weaponItem(WEAPON_POOL[Math.floor(R() * WEAPON_POOL.length)], rollRarity(R)) : r < 0.8 ? consumableItem(R) : ammoItem(['light', 'medium', 'heavy', 'shells'][Math.floor(R() * 4)]);
    const l = spawnLoot(item, spot.clone().setY(spot.y + 0.3), 'f' + b.x.toFixed(1) + ',' + b.z.toFixed(1));
    if (item.kind === 'weapon') spawnLoot(ammoItem(WEAPONS[item.key].ammo), spot.clone().add(new V3(0.8, 0.3, 0.4)), l.id + 'a');
  }
}

function openChest(c, broadcast = true) {
  if (c.opened) return;
  c.opened = true; c.band.visible = false; c.glow.visible = false;
  sfx('chest', volAt(c.pos));
  if (broadcast) send({ t: 'chest', id: c.id });
  // every client spawns the same contents with the same ids
  const R = rng((G.matchSeed ^ (c.id * 7919)) >>> 0);
  const key = WEAPON_POOL[Math.floor(R() * WEAPON_POOL.length)];
  const items = [weaponItem(key, rollRarity(R, 0.15)), ammoItem(WEAPONS[key].ammo), consumableItem(R)];
  if (R() < 0.5) items.push(ammoItem(['light', 'medium', 'heavy', 'shells'][Math.floor(R() * 4)]));
  items.forEach((it, i) => {
    const a = i * 1.7 + c.group.rotation.y;
    spawnLoot(it, new V3(c.pos.x + Math.cos(a) * 1.3, c.pos.y + 1.5, c.pos.z + Math.sin(a) * 1.3), 'c' + c.id + '_' + i);
  });
}

function pickup(l) {
  const P = G.player, it = l.item;
  if (it.kind === 'ammo') { P.ammo[it.type] += it.count; }
  else if (it.kind === 'mat') { P.mats[it.mat] = Math.min(MAT_CAP, P.mats[it.mat] + it.count); UI.matPulse(it.mat); }
  else if (it.kind === 'item') {
    const def = CONSUMABLES[it.key];
    let left = it.count;
    for (let i = 1; i < 6 && left > 0; i++) {
      const s = P.inv[i];
      if (s && s.kind === 'item' && s.key === it.key && s.count < def.stack) { const add = Math.min(left, def.stack - s.count); s.count += add; left -= add; }
    }
    if (left > 0) {
      const empty = P.inv.findIndex((s, i) => i > 0 && !s);
      if (empty > 0) P.inv[empty] = { ...it, count: left };
      else if (P.slot > 0) { dropLoot(P.inv[P.slot], P.pos.clone()); P.inv[P.slot] = { ...it, count: left }; }
      else { UI.toast('Inventory full'); return; }
    }
  } else {
    const empty = P.inv.findIndex((s, i) => i > 0 && !s);
    if (empty > 0) { P.inv[empty] = { ...it }; if (P.slot === 0 || !P.inv[P.slot]) selectSlot(empty); }
    else { const s = P.slot > 0 ? P.slot : 1; dropLoot(P.inv[s], P.pos.clone()); P.inv[s] = { ...it }; selectSlot(s); }
  }
  sfx('pick', 0.8);
  send({ t: 'pick', id: l.id });
  removeLoot(l);
}

// ---------------------------------------------------------------- inventory / weapons
export function selectSlot(i) {
  const P = G.player;
  if (i < 0 || i > 5) return;
  if (i > 0 && !P.inv[i]) return;
  P.slot = i; P.reload = null; P.use = null; P.build = null;
  P.nextFire = Math.max(P.nextFire, G.time + 0.2);
}
const curItem = () => G.player.inv[G.player.slot];
export function curWeaponDef() { const it = curItem(); return it && it.kind === 'weapon' ? WEAPONS[it.key] : null; }

function startReload() {
  const P = G.player, it = curItem(), w = curWeaponDef();
  if (!w || w.kind !== 'gun' || P.reload || it.inMag >= w.mag || P.ammo[w.ammo] <= 0) return;
  P.reload = { t: 0, total: w.reload }; sfx('reload', 0.6);
}

function camDir(spread = 0) {
  const d = new V3(); G.camera.getWorldDirection(d);
  if (spread > 0) {
    const r = new V3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize().multiplyScalar(Math.random() * spread);
    d.add(r).normalize();
  }
  return d;
}
const shootTargets = () => G.bots.filter(b => b.alive);

function playerFire() {
  const P = G.player, it = curItem();
  if (!it || P.reload || P.use) return;
  if (it.kind === 'item') { startUse(); return; }
  const w = WEAPONS[it.key];
  if (G.time < P.nextFire) return;
  if (w.kind === 'melee') {
    P.nextFire = G.time + 1 / w.rate; P.swing = 1;
    P.model.fire('Sword_Slash', 1.29 * w.rate * 1.1, 0, 2); send({ t: 'shot', a: [0, 0, 0], e: [], k: 'pickaxe' });
    // swing toward what the crosshair is on (the camera sits over the shoulder, so aim from the camera first)
    const origin = P.pos.clone().add(new V3(0, 1.5, 0)), cd = camDir(), camPos = G.camera.position;
    const aim = raycast(camPos.clone().addScaledVector(cd, camPos.distanceTo(origin)), cd, w.range + 1, shootTargets());
    const d = aim.point.clone().sub(origin).normalize();
    const hit = raycast(origin, d, w.range, shootTargets());
    const mat = harvestMat(hit);
    const crit = !!mat && weakSpotHit(hit, d);
    if (mat) shake(0.05);
    if (hit.type === 'tree') {
      const t = hit.ref; t.hp -= crit ? 50 : 25; gainMats(P, crit ? 24 : 12, crit, 'wood'); sfx('chop', crit ? 1.3 : 1); puff(hit.point, 0xc9a26b, crit ? 0.9 : 0.5);
      chips(hit.point, d, 0x8a6236, crit ? 10 : 6);
      if (t.hp <= 0) { setTreeAlive(t, false); send({ t: 'tree', i: t.id }); G.weak.ref = null; G.weak.mesh.visible = false; sfx('fall', 1); }
    } else if (mat) {
      const n = mat === 'wood' ? 7 : mat === 'stone' ? 6 : 5;
      gainMats(P, crit ? n * 2 : n, crit, mat); sfx(mat === 'metal' ? 'clang' : 'chop', crit ? 1.1 : 0.8);
      if (hit.type === 'prop') damageProp(hit.ref, crit ? 50 : 25, true);
      puff(hit.point, crit ? 0xffd27a : 0xcccccc, crit ? 0.7 : 0.4);
      chips(hit.point, d, mat === 'wood' ? 0x8a6236 : mat === 'stone' ? 0x8c8378 : 0xb8c2ca, crit ? 9 : 5);
    }
    else if (hit.type === 'piece') { damagePiece(hit.ref, 50); sfx(hit.ref.mat === 'metal' ? 'clang' : 'chop', 1); chips(hit.point, d, 0x8a6236, 5); }
    else if (hit.type === 'char') hitChar(hit.ref, w.dmg, false, hit.point);
    return;
  }
  if (it.inMag <= 0) { startReload(); return; }
  if (!(it.key === 'ar' || it.key === 'smg') && !input.lmbPressed) return; // semi-auto
  P.nextFire = G.time + 1 / w.rate; it.inMag--; P.lastShotT = G.time;
  const moving = Math.hypot(P.vel.x, P.vel.z) > 1;
  const spread = lerp(w.spreadHip, w.spreadAim, P.aimT) + P.bloom + (moving ? 0.012 : 0) + (P.onGround ? 0 : 0.04);
  const muzzle = P.model.muzzleWorld(new V3());
  const camPos = G.camera.position;
  const ends = [];
  let shotDmg = 0, shotHead = false, shotChar = null, shotHit = null;
  const mult = RARITY[it.rarity].mult;
  for (let k = 0; k < w.pellets; k++) {
    const d = camDir(spread);
    const skip = camPos.distanceTo(P.pos.clone().add(new V3(0, 1.5, 0)));
    const start = camPos.clone().addScaledVector(d, skip);
    const aim = raycast(start, d, w.range, shootTargets());
    const dir2 = aim.point.clone().sub(muzzle); const L = dir2.length(); dir2.normalize();
    const hit = raycast(muzzle, dir2, L + 0.3, shootTargets());
    ends.push(hit.point.toArray());
    tracer(muzzle, hit.point);
    let dmg = w.dmg * mult;
    if (w.pellets > 1 || it.key === 'smg') dmg *= clamp(1 - (hit.dist - w.range * 0.35) / w.range, 0.35, 1);
    // shotgun pellets add up into one damage number, like other shooters do
    if (hit.type === 'char') { shotDmg += dmg * (hit.head ? w.head : 1); shotHead = shotHead || hit.head; shotChar = hit.ref; shotHit = hit.point; }
    else impact(hit, dir2, dmg);
  }
  if (shotChar) hitChar(shotChar, shotDmg, shotHead, shotHit);
  puff(muzzle, 0xffd27a, 0.5, 0.05); muzzleFlash(muzzle);
  P.model.fire('Idle_Gun_Shoot', it.key === 'sniper' || it.key === 'shotgun' ? 1.2 : 1.8, Math.min(0.6, 1 / w.rate + 0.12), 2);
  shake(it.key === 'sniper' ? 0.35 : it.key === 'shotgun' ? 0.3 : 0.06);
  sfx('shot', 1, it.key);
  send({ t: 'shot', a: muzzle.toArray(), e: ends, k: it.key });
  P.bloom = Math.min(0.06, P.bloom + (it.key === 'sniper' ? 0.05 : 0.012));
  // visual kick that recovers on its own, plus a little real drift you have to pull down
  P.kick = Math.min(0.12, P.kick + w.recoil * (0.9 + Math.random() * 0.5));
  P.pitch = clamp(P.pitch + w.recoil * 0.25 * (0.6 + Math.random() * 0.4), -1.3, 1.3);
  P.yaw += (Math.random() - 0.5) * w.recoil * 0.4;
  if (it.inMag <= 0) startReload();
}

// Harvesting weak spot: after the first swing at something, a ring appears near the impact. Hitting the ring
// doubles damage and materials and moves it; it fades if you stop harvesting.
function weakSpotHit(hit, dir) {
  const W = G.weak, inside = W.ref === hit.ref && W.mesh.visible && W.mesh.position.distanceTo(hit.point) < 0.42;
  if (W.ref !== hit.ref || inside || !W.mesh.visible) {
    // place (or move) the ring on the surface near the impact, facing the player
    // trunks are thin, so keep the ring near the middle sideways and move it mostly up/down
    const up = new V3(0, 1, 0), side = new V3().crossVectors(dir, up).normalize();
    const sideMax = hit.type === 'tree' ? Math.min(0.2, (hit.ref.r || 0.3) * 0.5) : 0.5;
    const sx = (Math.random() * 2 - 1) * sideMax, sy = (Math.random() < 0.5 ? -1 : 1) * (0.3 + Math.random() * 0.35);
    W.mesh.position.copy(hit.point).addScaledVector(dir, -0.04).addScaledVector(side, sx).addScaledVector(up, sy);
    W.mesh.lookAt(W.mesh.position.clone().sub(dir));
    W.mesh.visible = true; W.ref = hit.ref;
  }
  W.t = G.time;
  return inside;
}
function damageProp(p, dmg, broadcast) {
  if (!p || !p.alive) return;
  p.hp -= dmg;
  if (p.hp <= 0) {
    destroyProp(p);
    const c = new V3(p.x, p.y + 1, p.z);
    chips(c, null, 0x9aa4ac, 18, 0.3, 6); dust(c, 0x8a8a8a, 3, 1.4, 5); sfx('break', volAt(c), 'metal'); shake(0.15 * volAt(c));
    if (broadcast) send({ t: 'prop', id: p.id });
  }
}

// Which build material a harvestable surface gives (null = not harvestable)
function harvestMat(hit) {
  if (hit.type === 'tree' || hit.type === 'crate') return 'wood';
  if (hit.type === 'rock') return 'stone';
  if (hit.type === 'building' && hit.ref) return { cabin: 'wood', house: 'stone', brick: 'stone', block: 'stone', warehouse: 'metal' }[hit.ref.type] || 'stone';
  if (hit.type === 'prop' && hit.ref) return hit.ref.mat || 'metal';
  return null;
}
function gainMats(P, n, crit, mat = 'wood') {
  const add = Math.min(MAT_CAP - P.mats[mat], n); P.mats[mat] += add; P.stats.harvested += add;
  if (add > 0) UI.damageNumber(G.weak.mesh.visible ? G.weak.mesh.position.clone() : P.pos.clone().add(new V3(0, 2, 0)), '+' + add, crit, 'mat');
  UI.matPulse(mat);
}

// bullet hitting the world: sparks on metal, chips on wood, dust on ground
function impact(hit, dir, dmg) {
  if (hit.type === 'none') return;
  if (hit.type === 'piece') {
    damagePiece(hit.ref, dmg);
    const m = hit.ref.mat;
    if (m === 'metal') { puff(hit.point, 0xffd08a, 0.35, 0.08); chips(hit.point, dir, 0xffc860, 3, 0.03, 6); }
    else chips(hit.point, dir, m === 'stone' ? 0x8c7c70 : 0x8a6236, 3, 0.06);
    return;
  }
  if (hit.type === 'tree') { hit.ref.hp -= dmg * 0.2; chips(hit.point, dir, 0x8a6236, 3, 0.05); return; }
  const mat = harvestMat(hit);
  if (hit.type === 'prop') damageProp(hit.ref, dmg * 0.3, true);
  if (mat === 'metal') { puff(hit.point, 0xffd08a, 0.3, 0.08); chips(hit.point, dir, 0xffc860, 3, 0.03, 6); }
  else if (hit.type === 'terrain') { dust(hit.point, 0x9a8a6a, 0.5, 0.6, 1); chips(hit.point, dir, 0x6b5a40, 2, 0.04, 3); }
  else { puff(hit.point, 0xdddddd, 0.3); chips(hit.point, dir, 0x8c8378, 2, 0.04, 3); }
}

function hitChar(ent, dmg, head, point) {
  dmg = Math.round(dmg);
  if (head) G.player.stats.headshots++;
  sfx(head ? 'head' : 'hit', 0.7);
  if (ent.isBot) {
    const hadShield = ent.shield > 0;
    // blue numbers for shield damage, white for health, yellow for headshots
    UI.damageNumber(point, dmg, head, hadShield ? 'shield' : '');
    if (hadShield) sfx('shieldhit', 0.6);
    if (isGuest()) { send({ t: 'bhit', i: ent.id, d: dmg, h: head }); UI.hitmarker(head, false); G.player.stats.dmg += dmg; }
    else {
      G.player.stats.dmg += Math.min(dmg, ent.hp + ent.shield);
      const killed = damageBot(ent, dmg, G.player, head);
      if (hadShield && ent.shield <= 0 && !killed) { sfx('broke', 0.8); UI.damageNumber(point.clone().add(new V3(0, 0.4, 0)), 'SHIELD BROKEN', false, 'shield'); }
      UI.hitmarker(head, killed);
    }
  } else UI.damageNumber(point, dmg, head);
}

function startUse() {
  const P = G.player, it = curItem(), def = CONSUMABLES[it.key];
  if (def.heal && P.hp >= def.cap) { UI.toast('Health is already full'); P.nextFire = G.time + 0.5; return; }
  if (def.shield && P.shield >= def.cap) { UI.toast('Shield is already full'); P.nextFire = G.time + 0.5; return; }
  P.use = { t: 0, total: def.time, slot: P.slot, name: def.name };
}
function finishUse() {
  const P = G.player, it = P.inv[P.use.slot], def = CONSUMABLES[it.key];
  if (def.heal) P.hp = Math.min(def.cap, Math.max(P.hp, P.hp + def.heal));
  if (def.shield) P.shield = Math.min(def.cap, Math.max(P.shield, P.shield + def.shield));
  it.count--; if (it.count <= 0) { P.inv[P.use.slot] = null; P.slot = 0; }
  P.use = null; sfx('pick', 0.6);
}

// ---------------------------------------------------------------- damage
export function damagePlayer(dmg, attacker) {
  const P = G.player;
  if (!P.alive || G.match.over) return;
  if (attacker !== 'storm' && attacker !== 'fall' && P.shield > 0) { const s = Math.min(P.shield, dmg); P.shield -= s; dmg -= s; }
  P.hp -= dmg;
  UI.damageFlash(attacker === 'storm' ? 0.25 : 0.6);
  sfx('hurt', 0.5);
  if (attacker !== 'storm') { shake(clamp(dmg / 60, 0.08, 0.4)); P.model.fire(Math.random() < 0.5 ? 'HitRecieve' : 'HitRecieve_2', 1.6, 0, 0); }
  if (attacker && attacker.pos) UI.damageDirection(Math.atan2(attacker.pos.x - P.pos.x, attacker.pos.z - P.pos.z));
  if (P.hp <= 0) {
    P.hp = 0; P.alive = false; P.deathT = 0; P.build = null; P.use = null; P.deathT0 = G.time;
    const by = attacker === 'storm' ? 'the storm' : attacker === 'fall' ? 'a long fall' : (attacker && attacker.name) || 'someone';
    P.killer = attacker && attacker.isBot ? attacker : null;
    P.killerName = by;
    const msg = `${by === 'the storm' ? 'The storm' : by} eliminated ${Net.connected ? (Net.host ? 'Host' : 'Friend') : 'You'}`;
    UI.feed(attacker === 'storm' ? 'You were lost to the storm' : attacker === 'fall' ? 'You fell to your death' : `${by} eliminated You`);
    send({ t: 'feed', s: msg });
    // drop inventory
    for (let i = 1; i < 6; i++) if (P.inv[i]) { dropLoot(P.inv[i], P.pos.clone().add(new V3(Math.cos(i) * 1.2, 1, Math.sin(i) * 1.2))); P.inv[i] = null; }
    if (!(Net.connected && G.remote && G.remote.alive)) endMatch(false);
    else { UI.toast('You are out. Your friend is still in the fight.'); setTimeout(() => { if (!G.match.over) endMatch(false); }, 4000); }
  }
}

function damageBot(b, dmg, attacker, head) {
  if (!b.alive) return false;
  if (b.shield > 0) { const s = Math.min(b.shield, dmg); b.shield -= s; dmg -= s; }
  b.hp -= dmg; b.lastHurt = G.time; b.attacker = attacker;
  if (attacker !== 'storm') b.model.fire(Math.random() < 0.5 ? 'HitRecieve' : 'HitRecieve_2', 1.6, 0, 0);
  if (attacker && attacker !== 'storm' && attacker.pos && (!b.target || Math.random() < 0.5)) { b.target = attacker; b.lastSeen = G.time; }
  if (b.hp <= 0) { killBot(b, attacker); return true; }
  return false;
}

function killBot(b, attacker) {
  b.alive = false; b.deathT = 0;
  const byName = attacker === 'storm' ? null : attacker === G.player ? 'You' : attacker === G.remote ? 'Friend' : attacker ? attacker.name : null;
  const msg = byName ? `${byName} eliminated ${b.name}` : `${b.name} was lost to the storm`;
  UI.feed(msg);
  send({ t: 'feed', s: byName === 'You' ? `Host eliminated ${b.name}` : byName === 'Friend' ? `You eliminated ${b.name}` : msg });
  if (attacker === G.player) { G.player.kills++; sfx('kill', 0.6); UI.elimBanner(b.name, G.player.kills); }
  if (attacker === G.remote) send({ t: 'kill', n: b.name });
  b.kills = b.kills || 0; if (attacker && attacker.isBot) attacker.kills = (attacker.kills || 0) + 1;
  if (!isGuest()) {
    dropLoot({ ...b.weapon, inMag: WEAPONS[b.weapon.key].mag }, b.pos.clone().add(new V3(0.6, 1, 0)));
    dropLoot(ammoItem(WEAPONS[b.weapon.key].ammo), b.pos.clone().add(new V3(-0.6, 1, 0.4)));
    if (Math.random() < 0.5) dropLoot(consumableItem(Math.random), b.pos.clone().add(new V3(0, 1, -0.7)));
    checkVictory();
  }
}

function checkVictory() {
  if (G.match.over) return;
  if (G.bots.some(b => b.alive)) return;
  if (G.player.alive || (Net.connected && G.remote && G.remote.alive)) { send({ t: 'win' }); endMatch(true); }
}

// ---------------------------------------------------------------- building
// Pieces come in three materials (see BUILD_MATS). A new piece starts with part of its health and grows to full
// over the material's build time, so wood is the quick panic wall and metal the slow fortress.
const DIRS = { E: [1, 0], W: [-1, 0], S: [0, 1], N: [0, -1] };
const RAMP_ROT = { N: 0, E: -Math.PI / 2, W: Math.PI / 2, S: Math.PI };
const COST = 10;
// Wall edits, as boxes in wall-local coordinates: u along the wall (-2..2), v up from the base (0..LEVEL_H)
const H_ = LEVEL_H;
const WALL_EDITS = [
  { name: 'Wall',      parts: [[-2, 2, 0, H_]] },
  { name: 'Door',      parts: [[-2, -0.7, 0, H_], [0.7, 2, 0, H_], [-0.7, 0.7, 2.4, H_]] },
  { name: 'Window',    parts: [[-2, -0.8, 0, H_], [0.8, 2, 0, H_], [-0.8, 0.8, 0, 1.1], [-0.8, 0.8, 2.3, H_]] },
  { name: 'Half wall', parts: [[-2, 2, 0, H_ / 2]] },
  { name: 'Arch',      parts: [[-2, -1.5, 0, H_], [1.5, 2, 0, H_], [-1.5, 1.5, 2.6, H_]] },
];

function pieceKey(type, cx, cz, y0, dir) {
  const yk = Math.round(y0 * 2);
  if (type === 'wall') {
    if (dir === 'E') return `w:x:${cx + 1}:${cz}:${yk}`;
    if (dir === 'W') return `w:x:${cx}:${cz}:${yk}`;
    if (dir === 'S') return `w:z:${cx}:${cz + 1}:${yk}`;
    return `w:z:${cx}:${cz}:${yk}`;
  }
  return `${type[0]}:${cx}:${cz}:${yk}`;
}

function pieceUnder(pos) {
  for (const r of G.ramps) {
    if (r.dead) continue;
    if (r.piece && pos.x >= r.minX && pos.x <= r.maxX && pos.z >= r.minZ && pos.z <= r.maxZ && Math.abs(rampHeight(r, pos.x, pos.z) - pos.y) < 0.35) return r.piece;
  }
  for (const c of G.colliders) {
    if (c.kind !== 'piece' || c.ref.type !== 'floor' || c.dead) continue;
    if (pos.x >= c.minX && pos.x <= c.maxX && pos.z >= c.minZ && pos.z <= c.maxZ && Math.abs(c.maxY - pos.y) < 0.3) return c.ref;
  }
  return null;
}

function buildTarget(type, ent = G.player) {
  const fx = -Math.sin(ent.yaw), fz = -Math.cos(ent.yaw);
  const dir = Math.abs(fx) > Math.abs(fz) ? (fx > 0 ? 'E' : 'W') : (fz > 0 ? 'S' : 'N');
  const pcx = Math.floor(ent.pos.x / CELL), pcz = Math.floor(ent.pos.z / CELL);
  const under = pieceUnder(ent.pos);
  let base;
  if (under && under.type === 'ramp') {
    const t = clamp(((ent.pos.x - (under.cx * CELL + 2)) * DIRS[under.dir][0] + (ent.pos.z - (under.cz * CELL + 2)) * DIRS[under.dir][1]) / CELL + 0.5, 0, 1);
    base = under.dir === dir ? under.y0 + LEVEL_H : under.y0 + (t > 0.5 ? LEVEL_H : 0);
  } else if (under) base = under.y0;
  else base = Math.floor(ent.pos.y * 4) / 4 - 0.15;
  const pitch = ent.pitch || 0;
  if (type === 'wall') return { type, cx: pcx, cz: pcz, y0: base + (pitch > 0.55 ? LEVEL_H : 0), dir };
  const [sx, sz] = DIRS[dir];
  if (type === 'floor' || type === 'cone') return { type, cx: pcx + sx, cz: pcz + sz, y0: base + (pitch > 0.35 ? LEVEL_H : 0), dir };
  return { type, cx: pcx + sx, cz: pcz + sz, y0: base, dir };
}

function pieceTransform(type, cx, cz, y0, dir) {
  // returns {pos, size, rotY, rampTilt} in world units
  if (type === 'wall') {
    const ex = dir === 'E' ? cx + 1 : cx, ez = dir === 'S' ? cz + 1 : cz;
    if (dir === 'E' || dir === 'W') return { pos: new V3(ex * CELL, y0 + LEVEL_H / 2, cz * CELL + CELL / 2), size: new V3(0.25, LEVEL_H, CELL), alongZ: true };
    return { pos: new V3(cx * CELL + CELL / 2, y0 + LEVEL_H / 2, ez * CELL), size: new V3(CELL, LEVEL_H, 0.25) };
  }
  if (type === 'floor') return { pos: new V3(cx * CELL + CELL / 2, y0 - 0.125, cz * CELL + CELL / 2), size: new V3(CELL, 0.25, CELL) };
  if (type === 'cone') return { pos: new V3(cx * CELL + CELL / 2, y0 + CONE_H / 2, cz * CELL + CELL / 2), size: new V3(CELL, CONE_H, CELL) };
  const L = Math.hypot(CELL, LEVEL_H);
  return { pos: new V3(cx * CELL + CELL / 2, y0 + LEVEL_H / 2, cz * CELL + CELL / 2), size: new V3(CELL, 0.25, L), rotY: RAMP_ROT[dir], tilt: Math.atan2(LEVEL_H, CELL) };
}

function pieceValid(t) {
  if (G.pieces.has(pieceKey(t.type, t.cx, t.cz, t.y0, t.dir))) return false;
  const tr = pieceTransform(t.type, t.cx, t.cz, t.y0, t.dir);
  for (const c of G.colliders) if (c.kind === 'building' && tr.pos.x > c.minX && tr.pos.x < c.maxX && tr.pos.z > c.minZ && tr.pos.z < c.maxZ && tr.pos.y < c.maxY) return false;
  return true;
}

const boxGeoCache = {};
function coneGeometry() { // square pyramid filling one build cell
  if (boxGeoCache.cone) return boxGeoCache.cone;
  const g = new THREE.ConeGeometry(CELL / Math.SQRT2, CONE_H, 4, 1);
  g.rotateY(Math.PI / 4);
  const uv = g.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 2, uv.getY(i));
  return (boxGeoCache.cone = g);
}
function pieceGeometry(type, size) {
  if (type === 'cone') return coneGeometry();
  const k = size.x.toFixed(2) + ':' + size.y.toFixed(2) + ':' + size.z.toFixed(2);
  if (boxGeoCache[k]) return boxGeoCache[k];
  const g = new THREE.BoxGeometry(size.x, size.y, size.z);
  const uv = g.attributes.uv;
  const dims = [[size.z, size.y], [size.z, size.y], [size.x, size.z], [size.x, size.z], [size.x, size.y], [size.x, size.y]];
  for (let f = 0; f < 6; f++) for (let v = 0; v < 4; v++) { const i = f * 4 + v; uv.setXY(i, uv.getX(i) * dims[f][0] / 2, uv.getY(i) * dims[f][1] / 2); }
  return (boxGeoCache[k] = g);
}

// World-space boxes {pos, size} making up a wall with its current edit
function wallBoxes(p) {
  const tr = pieceTransform('wall', p.cx, p.cz, p.y0, p.dir);
  const base = tr.pos.y - LEVEL_H / 2;
  return WALL_EDITS[p.edit || 0].parts.map(([u0, u1, v0, v1]) => {
    const u = (u0 + u1) / 2, len = u1 - u0, v = (v0 + v1) / 2, h = v1 - v0;
    return tr.alongZ
      ? { pos: new V3(tr.pos.x, base + v, tr.pos.z + u), size: new V3(0.25, h, len) }
      : { pos: new V3(tr.pos.x + u, base + v, tr.pos.z), size: new V3(len, h, 0.25) };
  });
}

function pieceMaterial(mat) {
  G.pieceMats = G.pieceMats || {};
  if (!G.pieceMats[mat]) { const d = BUILD_MATS[mat]; G.pieceMats[mat] = surfaceMat(d.tex, d.color, mat === 'metal' ? { roughness: 0.5, metalness: 0.6 } : {}); }
  const m = G.pieceMats[mat].clone(); m.transparent = true; m.opacity = 0.5;
  return m;
}

// (Re)creates a piece's meshes and colliders, e.g. after an edit
function buildPieceBody(p) {
  if (p.mesh) G.scene.remove(p.mesh);
  for (const c of p.cols) { c.dead = true; gridRemove(c); const i = G.colliders.indexOf(c); if (i >= 0) G.colliders.splice(i, 1); }
  p.cols = [];
  const tr = pieceTransform(p.type, p.cx, p.cz, p.y0, p.dir);
  let obj;
  if (p.type === 'wall') {
    obj = new THREE.Group();
    for (const b of wallBoxes(p)) {
      const m = new THREE.Mesh(pieceGeometry('wall', b.size), p.material); m.position.copy(b.pos); obj.add(m);
      p.cols.push({ minX: b.pos.x - b.size.x / 2, maxX: b.pos.x + b.size.x / 2, minY: b.pos.y - b.size.y / 2, maxY: b.pos.y + b.size.y / 2,
        minZ: b.pos.z - b.size.z / 2, maxZ: b.pos.z + b.size.z / 2, kind: 'piece', ref: p });
    }
  } else {
    const mesh = new THREE.Mesh(pieceGeometry(p.type, tr.size), p.material);
    obj = mesh;
    if (p.type === 'ramp') { obj = new THREE.Group(); mesh.rotation.x = tr.tilt; obj.add(mesh); obj.rotation.y = tr.rotY; }
    obj.position.copy(tr.pos);
    if (p.type === 'floor') p.cols.push({ minX: tr.pos.x - tr.size.x / 2, maxX: tr.pos.x + tr.size.x / 2, minY: tr.pos.y - tr.size.y / 2, maxY: tr.pos.y + tr.size.y / 2,
      minZ: tr.pos.z - tr.size.z / 2, maxZ: tr.pos.z + tr.size.z / 2, kind: 'piece', ref: p });
  }
  obj.traverse(o => { if (o.isMesh) o.castShadow = o.receiveShadow = G.q.shadows; });
  G.scene.add(obj);
  p.mesh = obj; p.center = tr.pos.clone();
  for (const c of p.cols) { G.colliders.push(c); gridAdd(c); }
}

export function placePiece(type, cx, cz, y0, dir, owner, broadcast = true, mat = 'wood') {
  const key = pieceKey(type, cx, cz, y0, dir);
  if (G.pieces.has(key)) return null;
  const tr = pieceTransform(type, cx, cz, y0, dir);
  const def = BUILD_MATS[mat] || BUILD_MATS.wood;
  const p = { key, type, cx, cz, y0, dir, mat, maxHp: def.hp, hp: def.hp * def.start, grow: def.hp * (1 - def.start) / def.time, growLeft: def.hp * (1 - def.start),
    buildT: 0, buildTime: def.time, edit: 0, cols: [], mesh: null, owner };
  p.material = pieceMaterial(mat);
  buildPieceBody(p);
  if (type === 'cone') {
    p.ramp = { piece: p, cone: true, cx: tr.pos.x, cz: tr.pos.z, y0, minX: cx * CELL, maxX: cx * CELL + CELL, minZ: cz * CELL, maxZ: cz * CELL + CELL };
    G.ramps.push(p.ramp);
  } else if (type === 'ramp') {
    const [dx, dz] = DIRS[dir];
    p.ramp = { piece: p, cx: tr.pos.x, cz: tr.pos.z, dx, dz, y0, minX: cx * CELL, maxX: cx * CELL + CELL, minZ: cz * CELL, maxZ: cz * CELL + CELL };
    G.ramps.push(p.ramp);
  }
  G.pieces.set(key, p);
  G.building.push(p);
  sfx('build', volAt(tr.pos), mat);
  if (broadcast) send({ t: 'build', type, cx, cz, y0, dir, m: mat });
  return p;
}
// wall-edit cycling (F): Wall -> Door -> Window -> Half wall -> Arch -> Wall
export function editPiece(p, e, broadcast = true) {
  if (!p || p.type !== 'wall' || p.dead) return;
  p.edit = e;
  buildPieceBody(p);
  sfx('edit', volAt(p.center));
  if (broadcast) send({ t: 'pedit', k: p.key, e });
}
function tintPiece(p) {
  const k = 0.5 + 0.5 * (p.hp / p.maxHp);
  p.material.color.setRGB(k, k, k);
}
// grow freshly placed pieces toward full health; they fade from translucent to solid while building
function updatePieces(dt) {
  for (let i = G.building.length - 1; i >= 0; i--) {
    const p = G.building[i];
    if (p.dead) { G.building.splice(i, 1); continue; }
    p.buildT += dt;
    const g = Math.min(p.growLeft, p.grow * dt); p.hp += g; p.growLeft -= g;
    const k = clamp(p.buildT / p.buildTime, 0, 1);
    p.material.opacity = 0.5 + 0.5 * k;
    if (k >= 1) { p.material.opacity = 1; p.material.transparent = false; p.material.needsUpdate = true; G.building.splice(i, 1); }
    tintPiece(p);
  }
}
function damagePiece(p, dmg) {
  if (p.dead) return;
  p.hp -= dmg;
  if (p.hp <= 0) removePiece(p, true);
  else { tintPiece(p); send({ t: 'pdmg', k: p.key, hp: p.hp }); }
}
function removePiece(p, broadcast) {
  if (p.dead) return;
  p.dead = true;
  G.scene.remove(p.mesh); G.pieces.delete(p.key);
  for (const c of p.cols) { c.dead = true; gridRemove(c); const i = G.colliders.indexOf(c); if (i >= 0) G.colliders.splice(i, 1); }
  if (p.ramp) { p.ramp.dead = true; G.ramps.splice(G.ramps.indexOf(p.ramp), 1); }
  debris(p.center, p.mat);
  sfx('break', volAt(p.center), p.mat);
  if (broadcast) send({ t: 'pdel', k: p.key });
}

function updateBuild() {
  const P = G.player, gh = G.ghost;
  if (!P.build || !P.alive) { gh.visible = false; G.ghostCone.visible = false; return; }
  // right click (or B) swaps material, like the build menu in other battle royales
  if (input.rmbPressed || input.pressed.has('KeyB')) {
    P.bmat = MAT_KEYS[(MAT_KEYS.indexOf(P.bmat) + 1) % MAT_KEYS.length];
    UI.toast(`${BUILD_MATS[P.bmat].name} · ${P.mats[P.bmat]}`); sfx('reload', 0.5);
  }
  const t = buildTarget(P.build);
  const tr = pieceTransform(t.type, t.cx, t.cz, t.y0, t.dir);
  G.ghostCone.visible = t.type === 'cone';
  if (t.type === 'cone') { gh.visible = false; G.ghostCone.position.copy(tr.pos); }
  else { gh.visible = true; gh.position.copy(tr.pos); gh.scale.copy(tr.size); }
  gh.rotation.set(0, 0, 0);
  if (t.type === 'ramp') { gh.rotation.order = 'YXZ'; gh.rotation.set(tr.tilt, tr.rotY, 0); }
  const enough = P.mats[P.bmat] >= COST;
  const ok = pieceValid(t) && enough;
  gh.material.color.setHex(ok ? 0x5ad0ff : 0xff5a5a);
  if (input.lmbPressed && !enough) UI.toast(`Out of ${BUILD_MATS[P.bmat].name.toLowerCase()} · right-click to switch`);
  if (input.lmb && ok) {
    const k = pieceKey(t.type, t.cx, t.cz, t.y0, t.dir);
    if (k !== P.lastPlaced || input.lmbPressed) {
      if (placePiece(t.type, t.cx, t.cz, t.y0, t.dir, P, true, P.bmat)) { P.mats[P.bmat] -= COST; P.lastPlaced = k; P.stats.built++; }
    }
  }
}

// the piece the crosshair is on, within edit reach
function aimedPiece(reach = 6) {
  const cd = camDir(), cam = G.camera.position, P = G.player;
  const skip = cam.distanceTo(P.pos.clone().add(new V3(0, 1.5, 0)));
  const hit = raycast(cam.clone().addScaledVector(cd, Math.max(0, skip - 0.5)), cd, reach + 1, []);
  return hit.type === 'piece' && hit.ref && hit.ref.type === 'wall' ? hit.ref : null;
}

// ---------------------------------------------------------------- supply drops & ammo boxes
// A supply drop floats down under a balloon at the start of each storm phase, inside the next safe zone,
// with high-rarity loot. Ammo boxes sit beside buildings and refill ammo.
let dropSeq = 0;
function makeDropMesh() {
  const g = new THREE.Group();
  const lam = (c, e = 0) => (G.q.pbr ? new THREE.MeshStandardMaterial({ color: c, roughness: 0.5, metalness: 0.3, emissive: e }) : new THREE.MeshLambertMaterial({ color: c, emissive: e }));
  const crate = new THREE.Group(); g.add(crate);
  const body = new THREE.Mesh(new THREE.BoxGeometry(1.4, 1.1, 1.4), lam(0x2d6fd0)); body.position.y = 0.55; crate.add(body);
  const trim = lam(0xffd45a, 0x4a3000);
  for (const y of [0.08, 1.02]) { const t = new THREE.Mesh(new THREE.BoxGeometry(1.46, 0.12, 1.46), trim); t.position.y = y; crate.add(t); }
  for (const [x, z] of [[-0.68, -0.68], [0.68, -0.68], [-0.68, 0.68], [0.68, 0.68]]) { const p = new THREE.Mesh(new THREE.BoxGeometry(0.12, 1.1, 0.12), trim); p.position.set(x, 0.55, z); crate.add(p); }
  const lightMat = new THREE.MeshBasicMaterial({ color: 0x7fd8ff });
  const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.12, 10, 8), lightMat); lamp.position.y = 1.18; crate.add(lamp);
  // balloon on four ropes
  const balloon = new THREE.Group(); g.add(balloon);
  const env = new THREE.Mesh(new THREE.SphereGeometry(1.6, 20, 14), lam(0x45a8ff, 0x0a2040)); env.scale.y = 1.25; env.position.y = 6; balloon.add(env);
  const rope = new THREE.LineBasicMaterial({ color: 0x222222 });
  for (const [x, z] of [[-0.6, -0.6], [0.6, -0.6], [-0.6, 0.6], [0.6, 0.6]]) {
    const geo = new THREE.BufferGeometry().setFromPoints([new V3(x, 1.1, z), new V3(x * 0.6, 4.3, z * 0.6)]);
    balloon.add(new THREE.Line(geo, rope));
  }
  // tall blue beam so you can spot it from across the island
  const beam = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: 0x58b8ff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0.55, fog: false }));
  beam.scale.set(2.2, 60, 1); beam.position.y = 30; g.add(beam);
  g.traverse(o => { if (o.isMesh) o.castShadow = G.q.shadows; });
  g.userData = { crate, balloon, beam };
  return g;
}
export function spawnSupplyDrop(x, z, id, broadcast = true) {
  if (G.drops.some(d => d.id === id)) return;
  const group = makeDropMesh();
  const ground = groundHeight(x, z, 400);
  group.position.set(x, ground + 110, z);
  G.scene.add(group);
  const d = { id, group, pos: group.position, ground, landed: false, opened: false };
  G.drops.push(d);
  sfx('drop', 0.9);
  UI.toast('Supply drop incoming! Look for the blue beam.');
  UI.feed('A supply drop is coming down');
  if (broadcast) send({ t: 'sdrop', x, z, id });
}
function updateDrops(dt) {
  for (const d of G.drops) {
    const u = d.group.userData;
    u.beam.material.opacity = d.opened ? 0 : 0.45 + Math.sin(G.time * 3) * 0.12;
    if (!d.landed) {
      d.pos.y -= 4.2 * dt;
      d.group.rotation.y += dt * 0.3;
      u.crate.rotation.z = Math.sin(G.time * 1.3) * 0.06;
      if (d.pos.y <= d.ground) { d.pos.y = d.ground; d.landed = true; u.crate.rotation.z = 0; u.balloon.visible = false; dust(d.pos, 0xb8a890, 2.4, 1.2, 5); sfx('land', volAt(d.pos)); }
    }
  }
}
export function openSupplyDrop(d, broadcast = true) {
  if (d.opened) return;
  d.opened = true; d.group.userData.beam.visible = false;
  sfx('chest', volAt(d.pos)); sfx('drop', volAt(d.pos) * 0.5);
  if (broadcast) send({ t: 'sopen', id: d.id });
  const R = rng((G.matchSeed ^ (d.id * 31337)) >>> 0);
  const key = ['ar', 'ar', 'sniper', 'shotgun', 'smg'][Math.floor(R() * 5)];
  const items = [weaponItem(key, R() < 0.5 ? 4 : 3), ammoItem(WEAPONS[key].ammo), ammoItem(WEAPONS[key].ammo), { kind: 'item', key: 'shieldL', count: 2 },
    { kind: 'mat', mat: 'wood', count: 60 }, { kind: 'mat', mat: 'stone', count: 60 }, { kind: 'mat', mat: 'metal', count: 60 }];
  items.forEach((it, i) => {
    const a = i / items.length * Math.PI * 2;
    spawnLoot(it, new V3(d.pos.x + Math.cos(a) * 1.6, d.pos.y + 1.5, d.pos.z + Math.sin(a) * 1.6), 'd' + d.id + '_' + i);
  });
}
// host: drop one at the start of each storm phase after the first
function maybeSupplyDrop() {
  if (isGuest() || !G.storm) return;
  const S = G.storm;
  if (S.phase === G.lastDropPhase || S.state !== 'wait' || S.phase < 1 || S.phase > 4) return;
  G.lastDropPhase = S.phase;
  const n = S.next || S.cur, R = Math.random;
  for (let tries = 0; tries < 20; tries++) {
    const a = R() * Math.PI * 2, r = Math.sqrt(R()) * n.r * 0.7, x = n.x + Math.cos(a) * r, z = n.z + Math.sin(a) * r;
    if (terrainHeight(x, z) > 1.5 && !insideBuilding(x, z)) { spawnSupplyDrop(x, z, ++dropSeq + (Net.host ? 1000 : 0)); return; }
  }
}

function makeAmmoBoxes() {
  G.ammoBoxes = [];
  const R = rng(4242);
  const body = new THREE.BoxGeometry(0.9, 0.45, 0.5), lidG = new THREE.BoxGeometry(0.94, 0.1, 0.54);
  const bm = G.q.pbr ? new THREE.MeshStandardMaterial({ color: 0x4a5a3a, roughness: 0.7, metalness: 0.3 }) : new THREE.MeshLambertMaterial({ color: 0x4a5a3a });
  const lm = new THREE.MeshStandardMaterial({ color: 0x7fd36a, emissive: 0x1f5a10, metalness: 0.4, roughness: 0.4 });
  for (const b of G.buildings) {
    if (R() > 0.55) continue;
    const p = new V3(b.x - (b.side.x - b.x), 0, b.z - (b.side.z - b.z));
    if (terrainHeight(p.x, p.z) < 0.5) continue;
    const y = groundHeight(p.x, p.z, terrainHeight(p.x, p.z) + 1);
    const g = new THREE.Group(); g.position.set(p.x, y, p.z); g.rotation.y = R() * 6.28;
    const m = new THREE.Mesh(body, bm); m.position.y = 0.22; g.add(m);
    const lid = new THREE.Mesh(lidG, lm); lid.position.y = 0.48; g.add(lid);
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: 0x8aff6a, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0.5 }));
    glow.scale.set(1.6, 1.6, 1); glow.position.y = 0.4; g.add(glow);
    G.scene.add(g);
    G.ammoBoxes.push({ id: G.ammoBoxes.length, pos: g.position, group: g, lid, glow, opened: false });
  }
}
export function openAmmoBox(b, broadcast = true) {
  if (b.opened) return;
  b.opened = true; b.lid.visible = false; b.glow.visible = false;
  sfx('pick', volAt(b.pos)); sfx('reload', volAt(b.pos));
  if (broadcast) send({ t: 'abox', id: b.id });
  const R = rng((G.matchSeed ^ (b.id * 4099 + 17)) >>> 0);
  for (let i = 0; i < 2; i++) {
    const type = ['light', 'medium', 'heavy', 'shells'][Math.floor(R() * 4)];
    spawnLoot(ammoItem(type), new V3(b.pos.x + (i ? 0.8 : -0.8), b.pos.y + 1, b.pos.z + 0.4), 'a' + b.id + '_' + i);
  }
}

// ---------------------------------------------------------------- storm
function initStorm(seed) {
  const R = rng((seed ^ 0x5eed) >>> 0);
  let cx = 0, cz = 0, r = 420;
  const circles = [];
  for (const ph of STORM_PHASES) {
    let nx = cx, nz = cz, tries = 0;
    do { const a = R() * Math.PI * 2, d = R() * Math.max(0, r - ph.r) * 0.85; nx = cx + Math.cos(a) * d; nz = cz + Math.sin(a) * d; }
    while (terrainHeight(nx, nz) < 2 && tries++ < 40);
    circles.push({ x: nx, z: nz, r: ph.r }); cx = nx; cz = nz; r = ph.r;
  }
  G.storm = { circles, cur: { x: 0, z: 0, r: 420 }, next: circles[0], state: 'wait', left: 0, dps: 1, tick: 0, phase: 0 };
  G.stormWall.visible = true;
}
function updateStorm(dt) {
  const S = G.storm; if (!S) return;
  let t = G.time - G.match.start;
  let from = { x: 0, z: 0, r: 420 }, dps = 1;
  S.state = 'final';
  for (let i = 0; i < STORM_PHASES.length; i++) {
    const ph = STORM_PHASES[i], to = S.circles[i];
    if (t < ph.wait) { S.cur = { ...from }; S.state = 'wait'; S.left = ph.wait - t; S.next = to; S.phase = i; break; }
    t -= ph.wait;
    if (t < ph.shrink) { const k = t / ph.shrink; S.cur = { x: lerp(from.x, to.x, k), z: lerp(from.z, to.z, k), r: lerp(from.r, to.r, k) }; S.state = 'shrink'; S.left = ph.shrink - t; S.next = to; S.phase = i; dps = ph.dps; break; }
    t -= ph.shrink; from = to; dps = ph.dps; S.cur = { ...to }; S.next = null;
  }
  S.dps = dps;
  const sig = S.phase + S.state;
  if (S.sig !== sig) { if (S.sig !== undefined) UI.stormBanner(S); S.sig = sig; }
  G.stormWall.position.set(S.cur.x, 100, S.cur.z);
  G.stormWall.scale.set(Math.max(S.cur.r, 0.1), 320, Math.max(S.cur.r, 0.1));
  // the wall is a dense purple curtain up close and a faint haze from across the island
  const dWall = Math.abs(Math.hypot(G.camera.position.x - S.cur.x, G.camera.position.z - S.cur.z) - S.cur.r);
  G.stormWall.material.opacity = lerp(0.85, 0.22, clamp((dWall - 15) / 220, 0, 1));
  G.stormWall.material.map.offset.x += dt * 0.01; G.stormWall.material.map.offset.y = (G.stormWall.material.map.offset.y - dt * 0.05) % 1;
  S.tick += dt;
  if (S.tick >= 1) {
    S.tick -= 1;
    const P = G.player;
    if (P.alive && !P.skydive && !P.onBarge && outside(P.pos)) damagePlayer(dps, 'storm');
    if (!isGuest()) for (const b of G.bots) if (b.alive && !b.drop && outside(b.pos)) damageBot(b, dps, 'storm');
  }
}
export const outside = (p) => G.storm && Math.hypot(p.x - G.storm.cur.x, p.z - G.storm.cur.z) > G.storm.cur.r;

// ---------------------------------------------------------------- bots
const BOT_TINTS = [0xffd0b0, 0xb8c8ff, 0xffb0b0, 0xd8b8ff, 0xfff0a0, 0xb0f0ff, 0xe0e0e0, 0xffc8e8];
const PREF_DIST = { pistol: 16, smg: 12, ar: 28, shotgun: 6, sniper: 70 };
const ANIMS = ['Idle', 'Walk', 'Run', 'Run_Left', 'Run_Right', 'Run_Back', 'Run_Shoot'];

function spawnBots(seed) {
  const R = rng((seed ^ 0xB075) >>> 0);
  const n = G.q.bots;
  for (let i = 0; i < n; i++) {
    let x, z, tries = 0;
    do {
      if (R() < 0.6) { const p = POIS[Math.floor(R() * POIS.length)]; const a = R() * 6.28, d = R() * p.r; x = p.x + Math.cos(a) * d; z = p.z + Math.sin(a) * d; }
      else { x = (R() * 2 - 1) * 320; z = (R() * 2 - 1) * 320; }
    } while ((terrainHeight(x, z) < 1.5 || insideBuilding(x, z)) && tries++ < 50);
    const key = WEAPON_POOL[Math.floor(R() * WEAPON_POOL.length)];
    // ride the Skybarge and jump off at the point of its route closest to the landing spot
    const B = G.barge, L = B.a.distanceTo(B.b);
    const along = clamp(((x - B.a.x) * B.dir.x + (z - B.a.z) * B.dir.z) / L, 0.06, 0.9);
    const drop = { phase: 1, jumpT: B.t0 + along * B.dur + 1.5 + R() * 2.5, land: new V3(x, 0, z) };
    const b = {
      isBot: true, id: i, name: BOT_NAMES[i % BOT_NAMES.length], pos: B.mesh.position.clone(), drop, vel: new V3(), yaw: R() * 6.28, aimPitch: 0,
      hp: 100, shield: R() < 0.4 ? 50 : 0, alive: true, weapon: weaponItem(key, rollRarity(R)),
      target: null, goal: null, think: R(), nextShot: 0, strafe: 1, lastSeen: -10, canSee: false, onGround: true, deathT: 0, lastBuild: -10, lastHurt: -10,
      stuck: 0, anim: 'Idle', netPos: null,
      model: new CharacterModel(G.scene, { tint: BOT_TINTS[i % BOT_TINTS.length], shadows: false, outfit: i + 1 }),
    };
    b.inMag = WEAPONS[key].mag;
    b.model.setWeapon(key, b.weapon.rarity);
    G.bots.push(b);
  }
}
function insideBuilding(x, z) { return G.buildings.some(b => Math.abs(x - b.x) < b.W / 2 + 1 && Math.abs(z - b.z) < b.D / 2 + 1); }

function botCandidates(b) {
  const list = [];
  const P = G.player;
  if (P.alive && !P.onBarge && !(P.skydive && P.pos.y - terrainHeight(P.pos.x, P.pos.z) > 25)) list.push(P);
  if (Net.connected && G.remote && G.remote.alive && !G.remote.skydive && !G.remote.onBarge) list.push(G.remote);
  for (const o of G.bots) if (o !== b && o.alive && !o.drop) list.push(o);
  return list;
}
function canSee(b, t) {
  const eye = b.pos.clone().add(new V3(0, 1.55, 0));
  const tp = t.pos.clone().add(new V3(0, 1.2, 0));
  const d = tp.clone().sub(eye); const L = d.length(); d.normalize();
  const hit = raycast(eye, d, L, []);
  return hit.dist >= L - 0.6;
}
function botThink(b) {
  const range = b.weapon.key === 'sniper' ? 130 : 75;
  let best = null, bestD = range;
  for (const c of botCandidates(b)) {
    const d = c.pos.distanceTo(b.pos);
    if (d < bestD && (c === b.target || d < range * 0.85)) { best = c; bestD = d; }
  }
  b.canSee = false;
  if (best && canSee(b, best)) {
    if (b.target !== best) b.nextShot = Math.max(b.nextShot, G.time + 0.9 + Math.random() * 0.9); // reaction time
    b.target = best; b.lastSeen = G.time; b.canSee = true;
  }
  else if (b.target && (!b.target.alive || G.time - b.lastSeen > 4)) b.target = null;
  if (b.target && b.target.alive && b.target !== best && G.time - b.lastSeen < 4 && b.target.pos.distanceTo(b.pos) < range) b.canSee = canSee(b, b.target);
  if (Math.random() < 0.3) b.strafe *= -1;
  // get out of the storm / roam
  const S = G.storm;
  if (!b.target) {
    const safe = S && S.next ? S.next : S ? S.cur : null;
    const outsideNext = safe && Math.hypot(b.pos.x - safe.x, b.pos.z - safe.z) > safe.r * 0.9;
    if (outsideNext && (!b.goal || b.goal.storm !== true)) {
      const a = Math.random() * 6.28, d = Math.random() * safe.r * 0.6;
      b.goal = { x: safe.x + Math.cos(a) * d, z: safe.z + Math.sin(a) * d, storm: true };
    } else if (!b.goal || Math.hypot(b.goal.x - b.pos.x, b.goal.z - b.pos.z) < 3) {
      if (Math.random() < 0.35) { b.goal = null; return; }
      const a = Math.random() * 6.28, d = 20 + Math.random() * 60;
      b.goal = { x: clamp(b.pos.x + Math.cos(a) * d, -360, 360), z: clamp(b.pos.z + Math.sin(a) * d, -360, 360) };
    }
  }
  // panic-build a wall toward whoever is hurting them
  if (b.attacker && b.attacker.pos && G.time - b.lastHurt < 0.6 && G.time - b.lastBuild > 5 && Math.random() < 0.45) {
    b.lastBuild = G.time;
    const ent = { pos: b.pos, yaw: Math.atan2(-(b.attacker.pos.x - b.pos.x), -(b.attacker.pos.z - b.pos.z)), pitch: 0 };
    const t = buildTarget('wall', ent);
    if (pieceValid(t)) placePiece('wall', t.cx, t.cz, t.y0, t.dir, b, true, Math.random() < 0.6 ? 'wood' : Math.random() < 0.6 ? 'stone' : 'metal');
  }
}

function botShoot(b) {
  const w = WEAPONS[b.weapon.key], t = b.target;
  if (b.inMag <= 0) { b.inMag = w.mag; b.nextShot = G.time + w.reload; return; }
  b.inMag--;
  b.nextShot = G.time + (1 / w.rate) * (1.8 + Math.random() * 1.4) + (w.rate > 5 && Math.random() < 0.15 ? 0.9 : 0);
  const muzzle = b.model.muzzleWorld(new V3());
  const dist = t.pos.distanceTo(b.pos);
  const moving = t.vel ? Math.hypot(t.vel.x, t.vel.z) > 3 : false;
  const acc = clamp(0.45 - dist / (w.range * 0.8), 0.04, 0.4) * (moving ? 0.65 : 1);
  const chars = [t];
  let endFirst = null;
  for (let k = 0; k < w.pellets; k++) {
    const aim = t.pos.clone().add(new V3(0, Math.random() < 0.12 ? 1.65 : 1.1, 0));
    if (Math.random() > acc) aim.add(new V3((Math.random() - 0.5) * 3, (Math.random() - 0.2) * 2, (Math.random() - 0.5) * 3));
    const d = aim.sub(muzzle); const L = d.length() + 2; d.normalize();
    const hit = raycast(muzzle, d, Math.min(L, w.range), chars);
    if (!endFirst) endFirst = hit.point;
    if (k < 3) tracer(muzzle, hit.point, 0xff9a7a);
    let dmg = w.dmg * RARITY[b.weapon.rarity].mult * 0.55;
    if (w.pellets > 1) dmg *= clamp(1 - (hit.dist - w.range * 0.35) / w.range, 0.35, 1);
    if (hit.type === 'char') {
      dmg *= hit.head ? w.head : 1;
      if (hit.ref === G.player) damagePlayer(Math.round(dmg), b);
      else if (hit.ref === G.remote) send({ t: 'dmg', d: Math.round(dmg), by: b.name });
    } else if (hit.type === 'piece') damagePiece(hit.ref, dmg);
    else if (k === 0 && hit.dist < 60 && distTo(hit.point) < 40) impact(hit, d, 0);
  }
  // bots also hurt each other when they fight
  if (t.isBot && Math.random() < acc) damageBot(t, w.dmg * w.pellets * 0.35 * RARITY[b.weapon.rarity].mult, b, false);
  sfx('shot', volAt(muzzle) * 0.8, b.weapon.key, distTo(muzzle));
  if (endFirst) send({ t: 'bshot', i: b.id, a: muzzle.toArray(), e: endFirst.toArray(), k: b.weapon.key });
  b.model.fire('Idle_Gun_Shoot', 1.8, Math.min(0.35, 1 / w.rate + 0.1));
}

function updateBot(b, dt, frame) {
  const camD = b.pos.distanceTo(G.camera.position);
  const visible = camD < G.q.view;
  b.model.root.visible = visible || !b.alive && b.deathT < 3;
  if (!b.alive) {
    b.deathT += dt;
    const an = b.model.die(b.deathT);
    b.model.update(dt, b.pos, b.yaw, 0, an && visible);
    if (b.deathT > 4) b.model.root.visible = false;
    return;
  }
  if (b.drop || (isGuest() && b.netDrop)) { updateBotDrop(b, dt, visible); return; }
  if (isGuest()) {
    if (b.netPos) b.pos.lerp(b.netPos, Math.min(1, dt * 12));
  } else {
    b.think -= dt;
    if (b.think <= 0) { b.think = 0.28 + Math.random() * 0.2; botThink(b); }
    const wish = new V3();
    let speed = 4.6;
    if (b.target && b.target.alive) {
      const to = b.target.pos.clone().sub(b.pos); to.y = 0; const dist = to.length(); to.normalize();
      const pref = PREF_DIST[b.weapon.key];
      if (!b.canSee || dist > pref * 1.25) wish.add(to); else if (dist < pref * 0.6) wish.sub(to);
      wish.addScaledVector(new V3(-to.z, 0, to.x), b.strafe * 0.9);
      b.yaw = Math.atan2(-to.x, -to.z);
      b.aimPitch = Math.atan2(b.target.pos.y - b.pos.y, dist);
      speed = 3.6;
      if (b.canSee && G.time >= b.nextShot && dist < WEAPONS[b.weapon.key].range) botShoot(b);
    } else if (b.goal) {
      wish.set(b.goal.x - b.pos.x, 0, b.goal.z - b.pos.z);
      b.aimPitch = 0;
    }
    if (wish.lengthSq() > 0.01) {
      wish.normalize();
      if (!b.target) b.yaw = Math.atan2(-wish.x, -wish.z);
    }
    b.vel.x = lerp(b.vel.x, wish.x * speed, Math.min(1, dt * 8));
    b.vel.z = lerp(b.vel.z, wish.z * speed, Math.min(1, dt * 8));
    const before = b.pos.clone();
    stepBody(b, dt);
    const moved = Math.hypot(b.pos.x - before.x, b.pos.z - before.z);
    if (wish.lengthSq() > 0.01 && moved < speed * dt * 0.3) { b.stuck += dt; if (b.stuck > 0.6) { b.stuck = 0; if (b.onGround) b.vel.y = 7; b.goal = null; b.strafe *= -1; } }
    else b.stuck = 0;
  }
  // animation
  const hs = isGuest() ? (b.netAnim || 0) : Math.hypot(b.vel.x, b.vel.z);
  let anim;
  if (isGuest()) anim = ANIMS[b.netAnim || 0];
  else if (hs < 0.5) anim = 'Idle';
  else {
    // legs follow the actual movement relative to where the bot faces: strafe, backpedal or run-and-gun
    const fx = -Math.sin(b.yaw), fz = -Math.cos(b.yaw), along = (b.vel.x * fx + b.vel.z * fz) / hs, side = (b.vel.x * -fz + b.vel.z * fx) / hs;
    anim = along < -0.5 ? 'Run_Back' : Math.abs(side) > 0.7 ? (side > 0 ? 'Run_Right' : 'Run_Left') : b.target ? 'Run_Shoot' : 'Run';
  }
  b.anim = anim;
  b.model.play(anim, hs > 0.5 ? clamp(hs / 4.6, 0.6, 1.3) : 1);
  b.model.setUpper(b.target ? 'Idle_Gun_Pointing' : 'Idle_Gun');
  const animate = visible && (camD < 60 || frame % 3 === b.id % 3);
  b.model.update(animate && camD >= 60 ? dt * 3 : dt, b.pos, b.yaw, b.aimPitch, animate);
}

function updateBotDrop(b, dt, visible) {
  const d = b.drop;
  if (isGuest()) { // the host simulates the drop; follow it
    if (b.netPos) b.pos.lerp(b.netPos, Math.min(1, dt * 12));
    const ph = b.netDrop;
    b.model.root.visible = visible && (ph === 2 || ph === 3);
    b.model.play('Idle');
    b.model.tilt.rotation.x = ph === 3 ? -0.3 : -1.25;
    b.model.update(dt, b.pos, b.yaw, 0, visible);
    if (ph === 0) b.drop = null; // landed on the host (undefined = no update yet)
    return;
  }
  if (d.phase === 1) { // aboard
    b.pos.copy(G.barge.mesh.position).add(new V3(0, -1, 0));
    b.model.root.visible = false;
    if (G.time >= d.jumpT || !G.barge.active) {
      d.phase = 2; b.pos.y -= 3.5;
      b.vel.copy(G.barge.dir).multiplyScalar(G.barge.speed * 0.35); b.vel.y = -4;
    }
    return;
  }
  // freefall, then glider: steer toward the landing spot
  const groundH = terrainHeight(b.pos.x, b.pos.z);
  if (d.phase === 2 && b.pos.y - groundH < 50 + (b.id % 5) * 4) d.phase = 3;
  const to = new V3(d.land.x - b.pos.x, 0, d.land.z - b.pos.z), dist = to.length();
  const hs = d.phase === 3 ? 13 : 9;
  const want = dist > 2 ? to.multiplyScalar(Math.min(hs, dist) / dist) : to.set(0, 0, 0);
  b.vel.x = lerp(b.vel.x, want.x, Math.min(1, dt * 2));
  b.vel.z = lerp(b.vel.z, want.z, Math.min(1, dt * 2));
  b.vel.y = d.phase === 3 ? lerp(b.vel.y, -6, Math.min(1, dt * 3)) : Math.max(b.vel.y - 25 * dt, -42);
  if (Math.hypot(b.vel.x, b.vel.z) > 0.5) b.yaw = Math.atan2(-b.vel.x, -b.vel.z);
  b.pos.addScaledVector(b.vel, dt);
  const g = groundHeight(b.pos.x, b.pos.z, b.pos.y + 1);
  if (b.pos.y <= g || b.pos.y < WORLD.water - 1.2) { // landed
    b.pos.y = Math.max(g, WORLD.water - 1.2); b.vel.set(0, 0, 0); b.onGround = true; b.drop = null;
    b.model.tilt.rotation.x = 0; b.nextShot = G.time + 1.5;
    return;
  }
  b.model.root.visible = visible;
  b.model.play('Idle');
  b.model.tilt.rotation.x = lerp(b.model.tilt.rotation.x, d.phase === 3 ? -0.3 : -1.25, Math.min(1, dt * 5));
  b.model.update(dt, b.pos, b.yaw, 0, visible);
}

function applyBotState(b, s) {
  // [id, x, y, z, yaw, anim, alive, pitch, dropPhase (0 landed, 1 aboard, 2 freefall, 3 glider)]
  if (!b.netPos) b.netPos = new V3();
  b.netPos.set(s[1], s[2], s[3]); b.yaw = s[4]; b.netAnim = s[5]; b.aimPitch = s[7]; b.netDrop = s[8] || 0;
  if (b.alive && !s[6]) { b.alive = false; b.deathT = 0; }
}
let botSendT = 0;
function sendBots(dt) {
  if (!(Net.connected && Net.host)) return;
  botSendT += dt; if (botSendT < 0.1) return; botSendT = 0;
  send({ t: 'bots', b: G.bots.map(b => [b.id, +b.pos.x.toFixed(2), +b.pos.y.toFixed(2), +b.pos.z.toFixed(2), +b.yaw.toFixed(2), ANIMS.indexOf(b.anim), b.alive, +b.aimPitch.toFixed(2), b.drop ? b.drop.phase : 0]) });
}

// shared character physics for bots
function stepBody(e, dt) {
  const prevY = e.pos.y;
  e.vel.y -= 22 * dt;
  e.pos.addScaledVector(e.vel, dt);
  resolveCollisions(e.pos, PLAYER_R);
  const g = groundHeight(e.pos.x, e.pos.z, Math.max(prevY, e.pos.y));
  if (e.pos.y <= g) { e.pos.y = g; e.vel.y = 0; e.onGround = true; }
  else if (e.onGround && e.pos.y - g < 0.5 && e.vel.y <= 0) { e.pos.y = g; e.vel.y = 0; }
  else e.onGround = false;
  if (e.pos.y < WORLD.water - 1.2) { e.pos.y = WORLD.water - 1.2; e.vel.y = 0; e.onGround = true; }
}

// ---------------------------------------------------------------- player update
function updatePlayer(dt) {
  const P = G.player, K = input.keys;
  if (!P.alive) {
    P.deathT += dt;
    const an = P.model.die(P.deathT);
    P.model.update(dt, P.pos, P.faceYaw, 0, an);
    return;
  }
  // slots & actions
  for (let i = 1; i <= 6; i++) if (input.pressed.has('Digit' + i)) selectSlot(i - 1);
  if (input.wheel) {
    let s = P.slot; for (let k = 0; k < 6; k++) { s = (s + Math.sign(input.wheel) + 6) % 6; if (s === 0 || P.inv[s]) break; }
    selectSlot(s); input.wheel = 0;
  }
  if (input.pressed.has('KeyQ')) P.build = P.build === 'wall' ? null : 'wall';
  if (input.pressed.has('KeyC')) P.build = P.build === 'floor' ? null : 'floor';
  if (input.pressed.has('KeyV')) P.build = P.build === 'ramp' ? null : 'ramp';
  if (input.pressed.has('KeyG')) P.build = P.build === 'cone' ? null : 'cone';
  if (P.build) { P.reload = null; P.use = null; }
  // F: edit the wall in front of you (cycles Wall, Door, Window, Half wall, Arch)
  if (input.pressed.has('KeyF')) {
    const p = aimedPiece();
    if (p) { const e = (p.edit + 1) % WALL_EDITS.length; editPiece(p, e); UI.toast(`Edit: ${WALL_EDITS[e].name}`); }
    else UI.toast('Aim at a wall to edit it');
  }
  if (input.pressed.has('KeyR')) startReload();

  // movement
  const fwd = new V3(-Math.sin(P.yaw), 0, -Math.cos(P.yaw)), right = new V3(Math.cos(P.yaw), 0, -Math.sin(P.yaw));
  const mz = clamp((K.KeyW ? 1 : 0) - (K.KeyS ? 1 : 0) + input.ay, -1, 1), mx = clamp((K.KeyD ? 1 : 0) - (K.KeyA ? 1 : 0) + input.ax, -1, 1);
  const wish = fwd.clone().multiplyScalar(mz).addScaledVector(right, mx);
  if (wish.lengthSq() > 1) wish.normalize(); // keep analog stick magnitude
  const prevY = P.pos.y;
  if (P.onBarge) {
    const b = G.barge;
    P.pos.copy(b.mesh.position).add(new V3(0, -1, 0)); P.vel.set(0, 0, 0);
    const k = (G.time - b.t0) / b.dur;
    // jump when asked (after a moment so the start tap doesn't trigger it), or automatically near the far coast
    if ((input.pressed.has('Space') && G.time - b.t0 > 1.2) || k > 0.92) leaveBarge(P, k > 0.92);
    P.build = null; G.ghost.visible = false; G.ghostCone.visible = false;
    P.model.update(dt, P.pos, P.faceYaw, 0);
    return;
  }
  if (P.mantle) {
    // climb over a ledge: rise up the face first, then step forward onto the top
    const M = P.mantle; M.t += dt / 0.42;
    const k = Math.min(1, M.t), up = Math.min(1, k / 0.65), fw = clamp((k - 0.55) / 0.45, 0, 1);
    P.pos.set(lerp(M.from.x, M.to.x, fw), lerp(M.from.y, M.to.y, 1 - (1 - up) * (1 - up)), lerp(M.from.z, M.to.z, fw));
    P.vel.set(0, 0, 0);
    if (k >= 1) { P.mantle = null; P.onGround = true; }
  } else {
    if (P.skydive) {
      if (!P.glider && (P.pos.y - terrainHeight(P.pos.x, P.pos.z) < 55 || (input.pressed.has('Space') && P.pos.y - terrainHeight(P.pos.x, P.pos.z) < 140))) { P.glider = true; UI.toast('Glider deployed'); }
      const hs = P.glider ? 13 : 9;
      P.vel.x = lerp(P.vel.x, wish.x * hs, Math.min(1, dt * 2));
      P.vel.z = lerp(P.vel.z, wish.z * hs, Math.min(1, dt * 2));
      P.vel.y = P.glider ? lerp(P.vel.y, -6, Math.min(1, dt * 3)) : Math.max(P.vel.y - 25 * dt, -42);
    } else {
      const sprint = (K.ShiftLeft || input.sprint) && mz > 0 && P.aimT < 0.3 && !P.use;
      let speed = sprint ? 6.8 : 4.6;
      if (P.aimT > 0.5) speed = 3.2;
      if (P.use) speed = 2.4;
      if (P.swimming) speed *= 0.6;
      const acc = P.onGround ? 14 : 3;
      P.vel.x = lerp(P.vel.x, wish.x * speed, Math.min(1, dt * acc));
      P.vel.z = lerp(P.vel.z, wish.z * speed, Math.min(1, dt * acc));
      if (input.pressed.has('Space') && (P.onGround || P.swimming)) { P.vel.y = 7.6; P.onGround = false; }
      P.vel.y -= 22 * dt;
    }
    P.pos.addScaledVector(P.vel, dt);
    resolveCollisions(P.pos, PLAYER_R);
    // ceiling
    if (P.vel.y > 0) for (const c of G.colliders) {
      if (c.dead || (c.kind !== 'piece' && c.kind !== 'building')) continue;
      if (P.pos.x > c.minX && P.pos.x < c.maxX && P.pos.z > c.minZ && P.pos.z < c.maxZ && P.pos.y + 1.85 > c.minY && prevY + 1.85 <= c.minY + 0.05) { P.pos.y = c.minY - 1.86; P.vel.y = 0; }
    }
    const g = groundHeight(P.pos.x, P.pos.z, Math.max(prevY, P.pos.y));
    P.swimming = false;
    if (P.pos.y <= g) {
      const landV = -P.vel.y;
      P.pos.y = g;
      if (P.vel.y < 0) P.vel.y = 0;
      if (!P.onGround && !P.skydive) landed(P, landV);
      P.onGround = true;
      if (P.skydive) { P.skydive = false; P.glider = false; UI.toast('Landed. Loot up, the storm is coming.'); }
    } else if (P.onGround && P.pos.y - g < 0.5 && P.vel.y <= 0) { P.pos.y = g; P.vel.y = 0; }
    else P.onGround = false;
    if (P.pos.y < WORLD.water - 1.2) { P.pos.y = WORLD.water - 1.2; P.vel.y = Math.max(P.vel.y, 0); P.onGround = false; P.swimming = true; if (P.skydive) { P.skydive = false; P.glider = false; } }
    // start a mantle when jumping into a ledge up to about chest-and-a-half high
    if (!P.onGround && !P.skydive && !P.swimming && K.Space && P.vel.y < 4 && wish.lengthSq() > 0.1) {
      const f = wish.clone().normalize(), ax = P.pos.x + f.x * 0.75, az = P.pos.z + f.z * 0.75;
      const top = groundHeight(ax, az, P.pos.y + 2.0, 0);
      if (top > P.pos.y + 0.6 && top <= P.pos.y + 2.0 && groundHeight(ax, az, top + 1.9, 0) - top < 0.05 && !ceilingAt(ax, az, top)) {
        P.mantle = { t: 0, from: P.pos.clone(), to: new V3(ax, top, az) }; sfx('step', 1.2); sfx('land', 0.3);
      }
    }
  }
  // facing: toward camera when aiming/shooting/building, else toward movement
  const combat = P.aimT > 0.1 || G.time - P.lastShotT < 1.2 || P.build || input.lmb;
  const hs = Math.hypot(P.vel.x, P.vel.z);
  let targetYaw = P.faceYaw;
  if (combat || P.skydive) targetYaw = P.yaw;
  else if (hs > 0.5) targetYaw = Math.atan2(-P.vel.x, -P.vel.z);
  let dy = ((targetYaw - P.faceYaw + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
  P.faceYaw += dy * Math.min(1, dt * 12);

  // entering a named place
  if (!P.onBarge) {
    let here = null;
    for (const poi of POIS) if (Math.hypot(P.pos.x - poi.x, P.pos.z - poi.z) < poi.r) { here = poi; break; }
    if (here !== P.place) { if (here && (!P.skydive || P.pos.y - terrainHeight(P.pos.x, P.pos.z) < 60)) UI.placeBanner(here.name); P.place = here; }
  }
  // footsteps
  if (P.onGround && !P.skydive && hs > 1.2) {
    P.stepT += dt * hs / 1.7;
    if (P.stepT >= 1) { P.stepT -= 1; sfx('step', hs > 6 ? 1 : 0.7, P.swimming ? 'water' : pieceUnder(P.pos) ? 'build' : ''); }
  }
  // actions
  P.bloom = Math.max(0, P.bloom - dt * 0.08);
  if (P.reload) { P.reload.t += dt; if (P.reload.t >= P.reload.total) { const it = curItem(), w = curWeaponDef(); if (it && w && w.kind === 'gun') { const take = Math.min(w.mag - it.inMag, P.ammo[w.ammo]); it.inMag += take; P.ammo[w.ammo] -= take; } P.reload = null; } }
  if (P.use) { P.use.t += dt; if (input.pressed.has('Digit' + (P.slot + 1)) && false) P.use = null; if (P.use && P.use.t >= P.use.total) finishUse(); }
  if (P.build) updateBuild();
  else { G.ghost.visible = false; if (input.lmb && !P.skydive) playerFire(); }

  // interact
  const near = nearestInteract();
  G.interact = near;
  if (near && input.pressed.has('KeyE')) { if (near.chest) openChest(near.chest); else if (near.drop) openSupplyDrop(near.drop); else if (near.abox) openAmmoBox(near.abox); else pickup(near.loot); }
  // auto-pickup ammo
  for (const l of G.loot) if ((l.item.kind === 'ammo' || l.item.kind === 'mat') && l.pos.distanceTo(P.pos) < 1.7) { pickup(l); break; }

  // animation
  const it = curItem();
  P.model.setWeapon(P.build ? null : it && it.kind === 'weapon' ? it.key : null, it && it.rarity);
  let anim = 'Idle', ts = 1;
  if (P.skydive) anim = 'Idle';
  else if (hs > 0.4) {
    const along = (P.vel.x * -Math.sin(P.faceYaw) + P.vel.z * -Math.cos(P.faceYaw)) / hs;
    const side = (P.vel.x * Math.cos(P.faceYaw) - P.vel.z * Math.sin(P.faceYaw)) / hs;
    if (hs < 2.2) { anim = 'Walk'; ts = along < -0.3 ? -1 : 1.1; }
    else if (along < -0.5) { anim = 'Run_Back'; ts = hs / 5; }
    else if (Math.abs(side) > 0.7) { anim = side > 0 ? 'Run_Right' : 'Run_Left'; ts = hs / 5; }
    else if (P.aimT > 0.5 || (combat && G.time - P.lastShotT < 0.6)) { anim = 'Run_Shoot'; ts = hs / 5.5; }
    else if (hs < 3.5) { anim = 'Walk'; ts = 1.1; }
    else { anim = 'Run'; ts = hs / 6.2; }
  }
  // emote (T): full-body wave until you move or act
  if (input.pressed.has('KeyT') && P.onGround && !P.build) { P.model.playEmote('Wave'); P.emoting = true; }
  if (P.emoting && (hs > 0.4 || input.lmb || P.build || !P.onGround)) { P.model.stopEmote(); P.emoting = false; }
  if (!P.emoting) P.model.play(anim, ts);
  // upper body: reload / heal reach, aim or carry the gun, ready the pickaxe
  const armed = it && it.kind === 'weapon' && WEAPONS[it.key].kind === 'gun' && !P.build;
  P.model.setUpper(P.skydive ? null : (P.reload || P.use) ? 'Interact' : armed ? (P.aimT > 0.3 || G.time - P.lastShotT < 1.5 ? 'Idle_Gun_Pointing' : 'Idle_Gun')
    : it && it.key === 'pickaxe' && !P.build && hs < 0.4 ? 'Idle_Sword' : null);
  P.model.tilt.rotation.x = lerp(P.model.tilt.rotation.x, P.skydive ? (P.glider ? -0.3 : -1.25) : P.mantle ? -0.35 : 0, Math.min(1, dt * 5));
  // pickaxe swing animation
  P.swing = Math.max(0, P.swing - dt * 4);
  P.model.update(dt, P.pos, P.faceYaw, P.skydive ? 0 : P.pitch, true, clamp(P.kick * 10, 0, 1));
  updateGrass(P.pos.x, P.pos.z);
}

// a solid build or building directly above (x, top) within head height
function ceilingAt(x, z, top) {
  for (const c of G.colliders) {
    if (c.dead) continue;
    if (x > c.minX - 0.3 && x < c.maxX + 0.3 && z > c.minZ - 0.3 && z < c.maxZ + 0.3 && c.minY > top + 0.05 && c.minY < top + 1.85) return true;
  }
  return false;
}
// landing: thud, dust and fall damage past about three storeys
function landed(P, v) {
  if (v > 9) { sfx('land', clamp(v / 20, 0.3, 1)); dust(P.pos, 0xb8a890, 1, 0.7, v > 16 ? 3 : 1); P.landDip = clamp(v / 25, 0.1, 0.5); }
  if (v > 18 && !P.swimming && P.pos.y > WORLD.water - 1) {
    const dmg = Math.round((v - 18) * 6.5);
    damagePlayer(dmg, 'fall'); shake(0.3);
    UI.damageNumber(P.pos.clone().add(new V3(0, 1.8, 0)), dmg, false, 'self');
  }
}

function nearestInteract() {
  const P = G.player; let best = null, bd = 2.6;
  for (const c of G.chests) { if (c.opened) continue; const d = c.pos.distanceTo(P.pos); if (d < bd) { bd = d; best = { chest: c }; } }
  for (const d of G.drops) { if (d.opened || !d.landed) continue; const dd = d.pos.distanceTo(P.pos); if (dd < 2.8 && dd < bd) { bd = dd; best = { drop: d }; } }
  for (const b of G.ammoBoxes) { if (b.opened) continue; const d = b.pos.distanceTo(P.pos); if (d < bd) { bd = d; best = { abox: b }; } }
  if (best) return best;
  bd = 2.3;
  for (const l of G.loot) { if (l.item.kind === 'ammo' || l.item.kind === 'mat') continue; const d = l.pos.distanceTo(P.pos); if (d < bd) { bd = d; best = { loot: l }; } }
  return best;
}

// ---------------------------------------------------------------- remote player
function updateRemote(dt) {
  const r = G.remote; if (!r) return;
  r.model.root.visible = Net.connected && G.match.running && !r.onBarge && (r.alive || r.deathT < 4);
  if (!r.alive) { r.deathT = (r.deathT || 0) + dt; const an = r.model.die(r.deathT); r.model.update(dt, r.pos, r.yaw, 0, an); return; }
  r.deathT = 0;
  r.vel = r.target.clone().sub(r.pos).multiplyScalar(10);
  r.pos.lerp(r.target, Math.min(1, dt * 12));
  if (r.anim && r.anim === 'Wave' && r.model.emote !== 'Wave') r.model.playEmote('Wave'); else if (r.anim !== 'Wave') r.model.play(r.anim || 'Idle');
  r.model.setUpper(r.upper);
  r.model.tilt.rotation.x = r.skydive ? -1.0 : 0;
  r.model.update(dt, r.pos, r.yaw, r.pitch);
}
let stateT = 0;
function sendState(dt) {
  stateT += dt; if (stateT < 0.066 || !Net.connected) return; stateT = 0;
  const P = G.player, it = curItem();
  send({ t: 'st', p: [+P.pos.x.toFixed(2), +P.pos.y.toFixed(2), +P.pos.z.toFixed(2)], y: +P.faceYaw.toFixed(3), pi: +P.pitch.toFixed(2), a: P.model.current || 'Idle',
    w: P.build ? null : it && it.kind === 'weapon' ? it.key : null, r: it && it.rarity || 0, al: P.alive, sk: P.skydive, ob: P.onBarge, sk2: P.model.outfit, ub: P.model.upperBase });
}

// ---------------------------------------------------------------- camera
const _camHit = new V3();
function updateCamera(dt) {
  const P = G.player, cam = G.camera, w = curWeaponDef();
  const aiming = input.rmb && P.alive && !P.skydive && w && w.kind === 'gun' && !P.build && !P.reload;
  P.aimT = clamp(P.aimT + (aiming ? 1 : -1) * dt * 7, 0, 1);
  const zoom = w && w.zoom ? lerp(1, w.zoom, P.aimT) : 1;
  // widen a little while sprinting or diving for a sense of speed
  const fast = P.alive && !P.skydive && P.onGround && Math.hypot(P.vel.x, P.vel.z) > 5.5 ? 1 : P.skydive && !P.glider ? 1.4 : 0;
  P.fovBoost = lerp(P.fovBoost || 0, fast * 7, Math.min(1, dt * 5));
  const fov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad((BASE_FOV + P.fovBoost) / 2)) / zoom));
  if (Math.abs(cam.fov - fov) > 0.01) { cam.fov = fov; cam.updateProjectionMatrix(); }
  P.kick *= Math.exp(-dt * 9);
  P.landDip = Math.max(0, (P.landDip || 0) - dt * 1.6);
  const dist = P.onBarge ? 30 : P.skydive ? 7.5 : P.alive ? lerp(3.6, 2.3, P.aimT) : 5;
  const shoulder = P.skydive || P.onBarge ? 0 : lerp(0.85, 0.95, P.aimT);
  // after being eliminated, watch whoever got you
  const spec = !P.alive && P.killer && P.killer.alive && P.deathT > 1.2 ? P.killer : null;
  const ePitch = clamp(P.pitch + P.kick, -1.4, 1.4);
  const cp = Math.cos(ePitch);
  const fwd = new V3(-Math.sin(P.yaw) * cp, Math.sin(ePitch), -Math.cos(P.yaw) * cp);
  const right = new V3(Math.cos(P.yaw), 0, -Math.sin(P.yaw));
  const pivot = (spec ? spec.pos : P.pos).clone().add(new V3(0, lerp(1.75, 1.7, P.aimT) - P.landDip * 0.5, 0)).addScaledVector(right, shoulder);
  const back = fwd.clone().negate();
  const hit = P.onBarge ? { dist: 1e9 } : raycast(pivot, back, dist + 0.3, [], { noTrees: true });
  const d = Math.max(0.25, Math.min(dist, hit.dist - 0.3));
  cam.position.copy(pivot).addScaledVector(back, d);
  const th = terrainHeight(cam.position.x, cam.position.z) + 0.3;
  if (cam.position.y < th) cam.position.y = th;
  cam.lookAt(_camHit.copy(pivot).addScaledVector(fwd, 30));
  // trauma-style shake
  G.shakeT = Math.max(0, (G.shakeT || 0) - dt * 1.8);
  if (G.shakeT > 0) {
    const s2 = G.shakeT * G.shakeT, tt = G.time * 40;
    cam.rotateX(Math.sin(tt * 1.1) * 0.03 * s2); cam.rotateY(Math.sin(tt * 0.9 + 1.3) * 0.03 * s2); cam.rotateZ(Math.sin(tt * 1.3 + 2.1) * 0.04 * s2);
  }
  const scoped = w && P.inv[P.slot].key === 'sniper' && P.aimT > 0.85;
  P.model.root.visible = d > 0.7 && !scoped && !P.onBarge;
  G.scoped = scoped;
  // keep the sun's shadow box around the player
  if (G.sunLight.castShadow) {
    G.sunLight.position.copy(P.pos).addScaledVector(G.sunDir, 120);
    G.sunLight.target.position.copy(P.pos);
  }
  if (G.sky) G.sky.position.copy(cam.position);
  // push fog back while high in the air so the island is visible on the drop
  const alt = Math.max(0, cam.position.y - 40);
  G.scene.fog.near = G.fogBase[0] + alt * 1.2; G.scene.fog.far = G.fogBase[1] + alt * 2;
  if (cam.far < G.scene.fog.far + 50) { cam.far = G.scene.fog.far + 50; cam.updateProjectionMatrix(); }
}

// ---------------------------------------------------------------- main update
let frame = 0;
export function update(dt) {
  frame++;
  updateFx(dt);
  if (G.water && G.water.material.uniforms && G.water.material.uniforms.time) G.water.material.uniforms.time.value += dt * 0.6;
  else if (G.water && G.water.material.normalMap) { G.water.material.normalMap.offset.x += dt * 0.012; G.water.material.normalMap.offset.y += dt * 0.007; }
  for (const c of G.chests) if (!c.opened) c.glow.material.opacity = 0.55 + Math.sin(G.time * 3 + c.id) * 0.25;
  for (const l of G.loot) { l.spin += dt; l.model.rotation.y = l.spin; l.model.position.y = Math.sin(l.spin * 2) * 0.06; }
  updateBarge(dt);
  updatePieces(dt);
  updateDrops(dt);
  updateAmbience();
  for (const b of G.ammoBoxes) if (!b.opened) b.glow.material.opacity = 0.35 + Math.sin(G.time * 3 + b.id) * 0.15;
  if (G.weak.mesh.visible) {
    const age = G.time - G.weak.t;
    G.weak.mesh.material.opacity = 0.95 * clamp(1 - (age - 2.5) / 0.6, 0, 1) * (0.8 + 0.2 * Math.sin(G.time * 10));
    if (age > 3.1 || curItem() == null || curItem().key !== 'pickaxe') { G.weak.mesh.visible = false; G.weak.ref = null; }
  }
  if (G.match.running) {
    updatePlayer(dt);
    for (const b of G.bots) updateBot(b, dt, frame);
    updateRemote(dt);
    if (!isGuest()) checkVictory();
    updateStorm(dt);
    maybeSupplyDrop();
    sendState(dt); sendBots(dt);
  }
  updateCamera(dt);
  input.pressed.clear(); input.lmbPressed = false; input.rmbPressed = false;
}

export function onMouseMove(dx, dy) {
  const P = G.player; if (!P) return;
  const zoom = curWeaponDef() && curWeaponDef().zoom ? lerp(1, curWeaponDef().zoom, P.aimT) : 1;
  P.yaw -= dx * input.sens / zoom;
  P.pitch = clamp(P.pitch - dy * input.sens / zoom, -1.3, 1.3);
}
