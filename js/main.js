// Bootstrap: renderer, asset loading, input, main loop.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { G, QUALITY, ASSETS, PH_NAMES, phUrl, CHARACTERS } from './config.js';
import { buildWorld } from './world.js';
import { setCharacterSources, OUTFITS } from './characters.js';
import * as Game from './game.js';
import * as UI from './ui.js';
import { isTouch, initTouch, enterMobileMode, updateTouch } from './touch.js';

const qKey = localStorage.getItem('fl_quality') || 'low';
G.q = QUALITY[qKey] || QUALITY.low;
const sens = +(localStorage.getItem('fl_sens') || 1);
Game.input.sens = 0.0022 * sens;

const renderer = new THREE.WebGLRenderer({ antialias: G.q.aa, powerPreference: 'high-performance' });
renderer.setPixelRatio(G.q.pixelRatio);
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.85;
renderer.shadowMap.enabled = G.q.shadows;
renderer.shadowMap.type = qKey === 'high' || qKey === 'ultra' ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
document.getElementById('game').appendChild(renderer.domElement);
const canvas = renderer.domElement;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(72, innerWidth / innerHeight, 0.1, G.q.view * 1.7);
G.scene = scene; G.camera = camera; G.renderer = renderer; G.time = 0;
window.__fl = { G, Game }; // handy for poking at the game from the dev console

// Ultra: ambient occlusion + subtle bloom + SMAA. Any pass that fails to start is skipped.
let composer = null;
function setupPost() {
  if (!G.q.post) return;
  try {
    composer = new EffectComposer(renderer);
    composer.addPass(new RenderPass(scene, camera));
    try {
      const ao = new GTAOPass(scene, camera, innerWidth, innerHeight);
      ao.updateGtaoMaterial({ radius: 0.6, distanceExponent: 1.5, thickness: 1.5, scale: 1.2, samples: 12 });
      ao.blendIntensity = 0.85;
      // AO renders depth/normals with an override material that ignores transparency and alpha-tested
      // cut-outs, so sprites (clouds, glows), leaf/grass cards and the storm wall would come out as solid
      // dark quads. Hide them for the AO pass only.
      const aoRender = ao.render.bind(ao), hidden = [];
      ao.render = (...args) => {
        scene.traverseVisible(o => {
          const m = o.material;
          if (o.isSprite || o.userData.noAO || (m && !Array.isArray(m) && (m.transparent || m.alphaTest > 0))) hidden.push(o);
        });
        for (const o of hidden) o.visible = false;
        try { aoRender(...args); } finally { for (const o of hidden) o.visible = true; hidden.length = 0; }
      };
      composer.addPass(ao);
    } catch (e) { console.warn('AO unavailable', e); }
    composer.addPass(new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.22, 0.45, 0.92));
    const pr = renderer.getPixelRatio();
    composer.addPass(new SMAAPass(innerWidth * pr, innerHeight * pr));
    composer.addPass(new OutputPass()); // tone mapping + sRGB last, as in the three.js SMAA example
  } catch (e) { console.warn('post-processing disabled', e); composer = null; }
}

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
  if (composer) composer.setSize(innerWidth, innerHeight);
});

// ---------------------------------------------------------------- loading
async function load() {
  const manager = new THREE.LoadingManager();
  // Poly Haven keeps a model's textures in a different folder than its .gltf expects
  manager.setURLModifier(url => url.replace(/Models\/gltf\/1k\/([^/]+)\/textures\//, 'Models/jpg/1k/$1/'));
  manager.onProgress =(_url, loaded, total) => UI.setLoading(loaded / total * 0.85, `Loading assets ${loaded}/${total}`);
  const tl = new THREE.TextureLoader(manager);
  const gl = new GLTFLoader(manager);
  const tex = (url) => new Promise(res => tl.load(url, res, undefined, () => { console.warn('texture failed', url); res(null); }));
  const gltf = (url) => new Promise(res => gl.load(url, res, undefined, () => { console.warn('model failed', url); res(null); }));
  const names = Object.keys(ASSETS.tex);
  const res = G.q.texRes || '1k';
  const colorUrl = (n) => (res !== '1k' && PH_NAMES[n] ? phUrl(n, 'diff', res) : ASSETS.tex[n]);
  const nrmNames = G.q.pbr ? Object.keys(PH_NAMES) : [];
  // Low loads four outfits (bots reuse them); higher presets load the whole wardrobe
  const skin = localStorage.getItem('fl_skin') || CHARACTERS[0].key;
  let wanted = qKey === 'low' ? CHARACTERS.slice(0, 4) : CHARACTERS;
  if (!wanted.some(c => c.key === skin)) wanted = [CHARACTERS.find(c => c.key === skin) || CHARACTERS[0], ...wanted.slice(0, 3)];
  const [texs, nrms, chars, rock] = await Promise.all([
    Promise.all(names.map(n => tex(colorUrl(n)))),
    Promise.all(nrmNames.map(n => tex(phUrl(n, 'nor_gl', res)))),
    Promise.all(wanted.map(c => gltf(c.url))), gltf(ASSETS.rock)]);
  const soldier = chars.some(Boolean) ? null : await gltf(ASSETS.soldier);
  G.tex = {}; names.forEach((n, i) => (G.tex[n] = texs[i]));
  G.nrm = {}; nrmNames.forEach((n, i) => (G.nrm[n] = nrms[i]));
  UI.setLoading(0.9, 'Building the island…');
  await new Promise(r => setTimeout(r, 30));
  buildWorld(scene, G.q, rock);
  setCharacterSources(wanted.map((c, i) => ({ key: c.key, name: c.name, gltf: chars[i] })), soldier);
  Game.initGame();
  Game.initNet();
  setupPost();
  renderer.compile(scene, camera);
  UI.setLoading(1, 'Ready');
  UI.showMenu();
}

// ---------------------------------------------------------------- input
const locked = () => isTouch || document.pointerLockElement === canvas; // phones have no pointer lock
const lock = () => { if (isTouch) { enterMobileMode(); return; } try { const p = canvas.requestPointerLock(); if (p && p.catch) p.catch(() => {}); } catch { /* ignore */ } };
const I = Game.input;
addEventListener('keydown', (e) => {
  if (['Space', 'Tab'].includes(e.code) && locked()) e.preventDefault();
  if (!e.repeat) I.pressed.add(e.code);
  I.keys[e.code] = true;
  if (e.code === 'KeyM' && G.match && G.match.running) UI.toggleMap();
});
addEventListener('keyup', (e) => { I.keys[e.code] = false; });
canvas.addEventListener('mousedown', (e) => {
  if (!G.match || !G.match.running) return;
  if (!locked()) { lock(); return; }
  if (e.button === 0) { I.lmb = true; I.lmbPressed = true; }
  if (e.button === 2) { I.rmb = true; I.rmbPressed = true; }
});
addEventListener('mouseup', (e) => { if (e.button === 0) I.lmb = false; if (e.button === 2) I.rmb = false; });
addEventListener('mousemove', (e) => { if (!isTouch && locked()) Game.onMouseMove(e.movementX, e.movementY); });
addEventListener('wheel', (e) => { if (locked()) I.wheel += Math.sign(e.deltaY); }, { passive: true });
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
document.addEventListener('pointerlockchange', () => { if (!locked()) { I.lmb = I.rmb = false; } });

initTouch();
UI.init({
  quality: qKey,
  sens,
  play: () => { if (Game.Net.connected && !Game.Net.host) return; Game.hostStart(); lock(); },
  again: () => { Game.hostStart(); lock(); },
  resume: () => lock(),
  join: (id) => Game.joinPeer(id),
  setQuality: (q) => { localStorage.setItem('fl_quality', q); location.reload(); },
  setSkin: (k) => { localStorage.setItem('fl_skin', k); if (OUTFITS.some(o => o.key === k)) Game.setSkin(k); else location.reload(); },
  skins: CHARACTERS, skin: localStorage.getItem('fl_skin') || CHARACTERS[0].key,
  setSens: (s) => { localStorage.setItem('fl_sens', s); Game.input.sens = 0.0022 * s; },
});

// ---------------------------------------------------------------- loop
let last = performance.now(), fpsT = 0, fpsN = 0;
const fpsEl = document.getElementById('fps');
function loop(now) {
  requestAnimationFrame(loop);
  const dt = Math.min(0.05, (now - last) / 1000); last = now;
  if (!G.player) return;
  G.time += dt;
  Game.update(dt);
  const running = G.match.running;
  if (!running) {
    // slow orbit over the island behind the menu
    const a = G.time * 0.04;
    camera.position.set(Math.cos(a) * 260, 120, Math.sin(a) * 260);
    camera.lookAt(0, 10, 0);
    if (G.sky) G.sky.position.copy(camera.position);
  } else {
    UI.update(dt, { alive: Game.countAlive(), outside: G.storm && Game.outside(G.player.pos) });
  }
  UI.setPaused(running && !G.match.over && !locked() && document.getElementById('endScreen').classList.contains('hidden') && document.getElementById('menu').classList.contains('hidden'));
  updateTouch();
  if (composer) composer.render(dt); else renderer.render(scene, camera);
  fpsN++; fpsT += dt;
  if (fpsT > 0.5) { fpsEl.textContent = Math.round(fpsN / fpsT) + ' FPS'; fpsN = 0; fpsT = 0; }
}
requestAnimationFrame(loop);
load().catch(e => { console.error(e); UI.setLoading(0, 'Failed to load: ' + e.message); });
