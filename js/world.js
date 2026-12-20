// Terrain, water, sky, vegetation, rocks, buildings, chests and world queries (height, collision, raycast).
import * as THREE from 'three';
import { ImprovedNoise } from 'three/addons/math/ImprovedNoise.js';
import { Sky } from 'three/addons/objects/Sky.js';
import { Water } from 'three/addons/objects/Water.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { SimplifyModifier } from 'three/addons/modifiers/SimplifyModifier.js';
import { G, WORLD, rng, LEVEL_H, CELL, CONE_H, sstep, clamp } from './config.js';

const V3 = THREE.Vector3;
const perlin = new ImprovedNoise();
const nz = (x, z, o = 0) => perlin.noise(x, z, 13.37 + o);
function fbm(x, z, oct, o = 0) {
  let a = 1, f = 1, s = 0, t = 0;
  for (let i = 0; i < oct; i++) { s += a * nz(x * f, z * f, o + i * 1.7); t += a; a *= 0.5; f *= 2.03; }
  return s / t;
}

// Named places on the map (all original).
export const POIS = [
  { name: 'Copperfield',     x: 0,    z: 20,   r: 55, style: 'town' },
  { name: 'Pinecrest',       x: -190, z: -160, r: 42, style: 'cabin' },
  { name: 'Saltmarsh Docks', x: 225,  z: 200,  r: 42, style: 'warehouse' },
  { name: 'Old Quarry',      x: 180,  z: -170, r: 45, style: 'quarry' },
  { name: 'Lantern Row',     x: -205, z: 150,  r: 45, style: 'town' },
  { name: 'Mossy Mill',      x: -55,  z: -250, r: 36, style: 'cabin' },
  { name: 'Hollow Ridge',    x: 95,   z: 140,  r: 36, style: 'cabin' },
  { name: 'Sunken Fort',     x: -285, z: -10,  r: 40, style: 'warehouse' },
  { name: 'Dustbowl',        x: 275,  z: -20,  r: 40, style: 'quarry' },
];

function baseHeight(x, z) {
  const d = Math.hypot(x, z) / WORLD.half;
  let h = 7 + fbm(x * 0.0045, z * 0.0045, 5) * 34;
  const m = Math.max(0, fbm(x * 0.0022 + 3.1, z * 0.0022 - 1.7, 4, 11));
  h += Math.pow(m * 1.8, 2) * 55;
  h += fbm(x * 0.03, z * 0.03, 2, 5) * 1.2; // small bumps
  const isl = 1 - sstep(0.72, 0.98, d);
  return h * isl - (1 - isl) * 14;
}
for (const p of POIS) p.h = Math.max(baseHeight(p.x, p.z), 3.5);

function analyticHeight(x, z) {
  let h = baseHeight(x, z);
  for (const p of POIS) {
    const d = Math.hypot(x - p.x, z - p.z);
    if (d < p.r * 1.7) { const t = sstep(p.r * 1.7, p.r, d); h += (p.h - h) * t; }
  }
  return h;
}

let SEG = 0, CW = 1, HEIGHTS = null, GRASSW = null;
export function terrainHeight(x, z) {
  const fx = (x + WORLD.half) / CW, fz = (z + WORLD.half) / CW;
  const i = Math.floor(fx), j = Math.floor(fz);
  if (i < 0 || j < 0 || i >= SEG || j >= SEG) return -20;
  const u = fx - i, v = fz - j, W = SEG + 1;
  const h00 = HEIGHTS[j * W + i], h10 = HEIGHTS[j * W + i + 1], h01 = HEIGHTS[(j + 1) * W + i], h11 = HEIGHTS[(j + 1) * W + i + 1];
  if (u + v <= 1) return h00 + (h10 - h00) * u + (h01 - h00) * v;
  return h11 + (h01 - h11) * (1 - u) + (h10 - h11) * (1 - v);
}
export function terrainSlopeY(x, z) {
  const e = 1.5;
  const hx = terrainHeight(x + e, z) - terrainHeight(x - e, z);
  const hz = terrainHeight(x, z + e) - terrainHeight(x, z - e);
  return (2 * e) / Math.hypot(hx, 2 * e, hz);
}

// ---------------------------------------------------------------- textures
export function prepTex(t, repeat = 1) {
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  t.repeat.set(repeat, repeat);
  return t;
}
function fallbackTex(color) {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d'); g.fillStyle = color; g.fillRect(0, 0, 64, 64);
  for (let i = 0; i < 400; i++) { g.fillStyle = `rgba(0,0,0,${Math.random() * 0.15})`; g.fillRect(Math.random() * 64, Math.random() * 64, 2, 2); }
  return new THREE.CanvasTexture(c);
}
export function ensureTex(t, color) { return prepTex(t || fallbackTex(color)); }
export function prepNormal(t, repeat = 1) {
  if (!t) return null;
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8; t.repeat.set(repeat, repeat);
  return t; // normal maps stay in linear color space
}
// Standard (PBR) material with a scanned normal map on High/Ultra, cheap Lambert otherwise.
export function surfaceMat(key, color, opts = {}) {
  const map = ensureTex(G.tex[key], color);
  if (!G.q.pbr) return new THREE.MeshLambertMaterial({ map, color: opts.color ?? 0xffffff });
  return new THREE.MeshStandardMaterial({ map, normalMap: prepNormal(G.nrm && G.nrm[key]), roughness: 0.85, metalness: 0, ...opts });
}

// ---------------------------------------------------------------- terrain
function buildTerrain(scene, q) {
  SEG = q.terrainSeg; CW = WORLD.size / SEG; const W = SEG + 1;
  HEIGHTS = new Float32Array(W * W);
  const pos = new Float32Array(W * W * 3);
  for (let j = 0; j < W; j++) for (let i = 0; i < W; i++) {
    const x = -WORLD.half + i * CW, z = -WORLD.half + j * CW, h = analyticHeight(x, z), k = j * W + i;
    HEIGHTS[k] = h; pos[k * 3] = x; pos[k * 3 + 1] = h; pos[k * 3 + 2] = z;
  }
  const idx = new Uint32Array(SEG * SEG * 6); let n = 0;
  for (let j = 0; j < SEG; j++) for (let i = 0; i < SEG; i++) {
    const a = j * W + i, b = a + 1, c = a + W, d = c + 1;
    idx[n++] = a; idx[n++] = c; idx[n++] = b;
    idx[n++] = b; idx[n++] = c; idx[n++] = d;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeVertexNormals();
  const nrm = geo.attributes.normal.array;
  const splat = new Float32Array(W * W * 3);
  for (let k = 0; k < W * W; k++) {
    const ny = nrm[k * 3 + 1], h = HEIGHTS[k];
    let rock = clamp(sstep(0.88, 0.72, ny) + sstep(50, 70, h), 0, 1);
    let sand = sstep(3.4, 1.4, h) * (1 - rock);
    let grass = Math.max(0, 1 - rock - sand);
    splat[k * 3] = grass; splat[k * 3 + 1] = rock; splat[k * 3 + 2] = sand;
  }
  GRASSW = new Float32Array(W * W); for (let k = 0; k < W * W; k++) GRASSW[k] = splat[k * 3];
  geo.setAttribute('splat', new THREE.BufferAttribute(splat, 3));

  const T = G.tex;
  const tG = ensureTex(T.grass, '#5d7a3a'), tR = ensureTex(T.rock, '#7a746c'), tS = ensureTex(T.sand, '#c9b48a');
  const pbr = q.pbr && G.nrm && G.nrm.grass && G.nrm.rock && G.nrm.sand;
  let mat;
  if (pbr) {
    // world-space uv so the normal-map tangent frame lines up with our splat sampling
    const uvs = new Float32Array(W * W * 2);
    for (let k = 0; k < W * W; k++) { uvs[k * 2] = pos[k * 3]; uvs[k * 2 + 1] = pos[k * 3 + 2]; }
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.92, metalness: 0, normalMap: prepNormal(G.nrm.grass) });
  } else mat = new THREE.MeshLambertMaterial({ color: 0xffffff });
  const nG = pbr && prepNormal(G.nrm.grass), nR = pbr && prepNormal(G.nrm.rock), nS = pbr && prepNormal(G.nrm.sand);
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.tG = { value: tG }; sh.uniforms.tR = { value: tR }; sh.uniforms.tS = { value: tS };
    if (pbr) {
      sh.uniforms.nG = { value: nG }; sh.uniforms.nR = { value: nR }; sh.uniforms.nS = { value: nS };
      sh.fragmentShader = 'uniform sampler2D nG;\nuniform sampler2D nR;\nuniform sampler2D nS;\n' +
        sh.fragmentShader.replace('#include <normal_fragment_maps>', `
          vec3 n1 = texture2D(nG, vTUv * 0.12).xyz * 2.0 - 1.0;
          vec3 n2 = texture2D(nR, vTUv * 0.07).xyz * 2.0 - 1.0;
          vec3 n3 = texture2D(nS, vTUv * 0.09).xyz * 2.0 - 1.0;
          vec3 mapN = normalize(n1 * vSplat.x + n2 * vSplat.y + n3 * vSplat.z + vec3(0.0, 0.0, 0.001));
          mapN.xy *= normalScale;
          normal = normalize(tbn * mapN);`);
    }
    sh.vertexShader = 'attribute vec3 splat;\nvarying vec3 vSplat;\nvarying vec2 vTUv;\n' +
      sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvSplat = splat; vTUv = position.xz;');
    sh.fragmentShader = 'uniform sampler2D tG;\nuniform sampler2D tR;\nuniform sampler2D tS;\nvarying vec3 vSplat;\nvarying vec2 vTUv;\n' +
      sh.fragmentShader.replace('#include <map_fragment>', `
        vec3 cg = ${grassGreen('mix(texture2D(tG, vTUv * 0.12).rgb, texture2D(tG, vTUv * 0.023).rgb, 0.5)')};
        vec3 cr = mix(texture2D(tR, vTUv * 0.07).rgb, texture2D(tR, vTUv * 0.016).rgb, 0.4);
        vec3 cs = texture2D(tS, vTUv * 0.09).rgb;
${q.bladeGrass ? '        cg *= mix(0.55, 1.0, smoothstep(40.0, 170.0, distance(vTUv, cameraPosition.xz))); // shaded soil under the blade field\n' : ''}        diffuseColor.rgb *= cg * vSplat.x + cr * vSplat.y + cs * vSplat.z;`);
  };
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = q.shadows;
  scene.add(mesh);
  G.terrain = mesh;
}

// ---------------------------------------------------------------- sky / water / light
function buildSky(scene, q) {
  const sky = new Sky(); sky.scale.setScalar(10000); scene.add(sky);
  const u = sky.material.uniforms;
  // three's Sky is calibrated for exposure ~0.5; our scene runs at 0.85, which bleached the sky white.
  // Dim only the visible sky dome (the lighting environment keeps full strength).
  const skyFrag = 'gl_FragColor = vec4( retColor, 1.0 );';
  if (sky.material.fragmentShader.includes(skyFrag)) {
    sky.material.uniforms.skyGain = { value: 0.55 };
    sky.material.fragmentShader = 'uniform float skyGain;\n' + sky.material.fragmentShader.replace(skyFrag, 'gl_FragColor = vec4( retColor * skyGain, 1.0 );');
  }
  u.turbidity.value = 2.6; u.rayleigh.value = 2.2; u.mieCoefficient.value = 0.0035; u.mieDirectionalG.value = 0.86;
  const sun = new V3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(56), THREE.MathUtils.degToRad(135));
  u.sunPosition.value.copy(sun);
  G.sunDir = sun.clone();
  G.sky = sky;

  if (q.pbr && G.renderer) {
    // image-based lighting: bake the sky into an environment map for realistic PBR reflections
    const envScene = new THREE.Scene(); const envSky = new Sky(); envSky.scale.setScalar(1000);
    for (const k in u) if (envSky.material.uniforms[k]) envSky.material.uniforms[k].value = u[k].value;
    envScene.add(envSky);
    const pm = new THREE.PMREMGenerator(G.renderer);
    scene.environment = pm.fromScene(envScene).texture;
    pm.dispose();
    scene.environmentIntensity = 0.55; // r163+; harmless on r160
  }
  scene.add(new THREE.HemisphereLight(0xc8dcff, 0x4d5536, q.pbr ? 0.6 : 1.1));
  const dl = new THREE.DirectionalLight(0xffe9cc, 2.8);
  dl.position.copy(sun).multiplyScalar(100);
  if (q.shadows) {
    dl.castShadow = true;
    dl.shadow.mapSize.set(q.shadowSize, q.shadowSize);
    const sb = q.shadowBox || 45; const c = dl.shadow.camera; c.left = c.bottom = -sb; c.right = c.top = sb; c.near = 1; c.far = 300;
    dl.shadow.bias = -0.0006; dl.shadow.normalBias = 0.04;
  }
  scene.add(dl); scene.add(dl.target);
  G.sunLight = dl;
  scene.fog = new THREE.Fog(0xa9c2dc, q.view * 0.35, q.view);
  G.fogBase = [q.view * 0.35, q.view];

  // cumulus clouds: several cloud textures with bright tops and grey bases, kept high and toward the horizon
  const cloudTex = (seed) => {
    const c = document.createElement('canvas'); c.width = 256; c.height = 128;
    const g = c.getContext('2d'); const R = rng(seed);
    const puffs = [];
    for (let i = 0; i < 22; i++) {
      const x = 40 + R() * 176, r = 14 + R() * 26 * (1 - Math.abs(x - 128) / 150);
      puffs.push([x, 92 - r * (0.4 + R() * 0.6), r]);
    }
    for (const [x, y, r] of puffs) { // grey underside pass
      const gr = g.createRadialGradient(x, y + r * 0.35, 0, x, y + r * 0.35, r);
      gr.addColorStop(0, 'rgba(178,188,204,0.9)'); gr.addColorStop(1, 'rgba(178,188,204,0)');
      g.fillStyle = gr; g.beginPath(); g.arc(x, y + r * 0.35, r, 0, 7); g.fill();
    }
    for (const [x, y, r] of puffs) { // sunlit tops
      const gr = g.createRadialGradient(x - r * 0.2, y - r * 0.3, 0, x, y, r);
      gr.addColorStop(0, 'rgba(255,255,255,0.95)'); gr.addColorStop(0.6, 'rgba(244,247,252,0.7)'); gr.addColorStop(1, 'rgba(240,244,250,0)');
      g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
    }
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
  };
  const cmats = [0, 1, 2].map(i => new THREE.SpriteMaterial({ map: cloudTex(900 + i), fog: false, depthWrite: false, transparent: true, opacity: 0.92 }));
  const R = rng(4242);
  G.clouds = [];
  for (let i = 0; i < q.clouds; i++) {
    const s = new THREE.Sprite(cmats[i % 3]);
    // stay inside the camera's far plane (view * 1.7) on every preset
    const a = R() * Math.PI * 2, d = q.view * (0.45 + R() * 0.85);
    const w = q.view * (0.35 + R() * 0.3);
    s.position.set(Math.cos(a) * d, 180 + R() * q.view * 0.25, Math.sin(a) * d);
    s.scale.set(w, w * 0.5, 1);
    scene.add(s); G.clouds.push(s);
  }
}

function buildWater(scene) {
  const wn = G.tex.water;
  if (G.q.reflections && wn) {
    wn.wrapS = wn.wrapT = THREE.RepeatWrapping;
    const water = new Water(new THREE.PlaneGeometry(3000, 3000), {
      textureWidth: 1024, textureHeight: 1024, waterNormals: wn, sunDirection: G.sunDir.clone(),
      sunColor: 0xfff1dc, waterColor: 0x1d5568, distortionScale: 2.2, fog: true,
    });
    water.material.uniforms.size.value = 6;
    water.rotation.x = -Math.PI / 2; water.position.y = WORLD.water;
    scene.add(water);
    G.water = water;
    return;
  }
  const mat = new THREE.MeshPhongMaterial({ color: 0x2b6e84, specular: 0x9fc4d4, shininess: 90, transparent: true, opacity: 0.86 });
  if (wn) {
    wn.wrapS = wn.wrapT = THREE.RepeatWrapping; wn.repeat.set(80, 80);
    mat.normalMap = wn; mat.normalScale = new THREE.Vector2(0.5, 0.5);
  }
  const water = new THREE.Mesh(new THREE.PlaneGeometry(3000, 3000), mat);
  water.rotation.x = -Math.PI / 2; water.position.y = WORLD.water;
  scene.add(water);
  G.water = water;
}

// ---------------------------------------------------------------- vegetation
function leafTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d'); const R = rng(77);
  for (let i = 0; i < 1100; i++) {
    const a = R() * Math.PI * 2, r = Math.pow(R(), 0.55) * 114;
    const x = 128 + Math.cos(a) * r, y = 128 + Math.sin(a) * r * 0.92;
    const light = 14 + (1 - y / 256) * 18 + R() * 14;
    g.fillStyle = `hsl(${84 + R() * 34},${38 + R() * 26}%,${light}%)`;
    g.save(); g.translate(x, y); g.rotate(R() * Math.PI * 2);
    g.beginPath(); g.ellipse(0, 0, 5 + R() * 5, 2.4 + R() * 2.6, 0, 0, Math.PI * 2); g.fill();
    g.restore();
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
function pineTexture() {
  // atlas: left half = a single branch card, right half = whole-tree silhouette
  const c = document.createElement('canvas'); c.width = 512; c.height = 256;
  const g = c.getContext('2d'); const R = rng(91);
  g.lineCap = 'round';
  const needle = (x, y, ang, len, l) => {
    g.strokeStyle = `hsl(${128 + R() * 22},${30 + R() * 18}%,${l}%)`;
    g.lineWidth = 1.6 + R() * 1.4;
    g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len); g.stroke();
  };
  g.strokeStyle = '#4a3423'; g.lineWidth = 5;
  g.beginPath(); g.moveTo(2, 128); g.quadraticCurveTo(130, 126, 250, 140); g.stroke();
  for (let i = 0; i < 1500; i++) {
    const t = R(); const x = 4 + t * 244, y = 128 + t * t * 12;
    const side = R() < 0.5 ? -1 : 1, len = (30 - t * 16) * (0.5 + R() * 0.7);
    needle(x, y, side * (0.6 + R() * 0.8) + (R() - 0.5) * 0.3, len, 12 + R() * 16);
  }
  for (let i = 0; i < 3200; i++) {
    const y = 4 + R() * 250; const hw = (y / 256) * 112 + 6;
    const x = 384 + (R() * 2 - 1) * hw * Math.sqrt(R());
    needle(x, y, Math.PI / 2 + (x < 384 ? 0.5 : -0.5) + (R() - 0.5) * 0.6, 10 + R() * 14, 10 + R() * 15 + (1 - y / 256) * 6);
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
function setFoliageNormals(geo, cy) {
  const p = geo.attributes.position, n = geo.attributes.normal, v = new V3();
  for (let i = 0; i < p.count; i++) {
    v.set(p.getX(i), (p.getY(i) - cy) * 0.8 + 1.2, p.getZ(i)).normalize();
    n.setXYZ(i, v.x, v.y, v.z);
  }
}
function broadleafGeo() {
  const parts = [], R = rng(5), o = new THREE.Object3D();
  for (let k = 0; k < 34; k++) {
    const p = new V3(R() * 2 - 1, R() * 2 - 1, R() * 2 - 1).normalize().multiply(new V3(2.5, 1.9, 2.5)).multiplyScalar(0.5 + R() * 0.5);
    const q = new THREE.PlaneGeometry(2.9, 2.9);
    o.position.copy(p); o.lookAt(p.clone().multiplyScalar(2)); o.rotateZ(R() * 6.28); o.updateMatrix();
    q.applyMatrix4(o.matrix); parts.push(q);
  }
  const g = mergeGeometries(parts); setFoliageNormals(g, 0); g.translate(0, 5.6, 0); return g;
}
function pineGeo() {
  const parts = [], R = rng(9);
  for (let k = 0; k < 3; k++) {
    const q = new THREE.PlaneGeometry(6.4, 9.2); q.translate(0, 1.6 + 4.6, 0); q.rotateY(k * Math.PI / 3);
    const uv = q.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setX(i, 0.5 + uv.getX(i) * 0.5);
    parts.push(q);
  }
  for (let L = 0; L < 7; L++) {
    const t = L / 6, y = 2.0 + t * 7.2, r = 3.5 * (1 - t) + 0.8, count = 6;
    for (let k = 0; k < count; k++) {
      const q = new THREE.PlaneGeometry(r, r * 0.75);
      q.translate(r / 2, 0, 0); q.rotateX(-Math.PI / 2); q.rotateZ(-0.38);
      q.rotateY(k * Math.PI * 2 / count + L * 0.55 + R() * 0.3); q.translate(0, y, 0);
      const uv = q.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setX(i, uv.getX(i) * 0.5);
      parts.push(q);
    }
  }
  const g = mergeGeometries(parts); setFoliageNormals(g, 5); return g;
}

function buildTrees(scene, q) {
  const R = rng(2024);
  const trees = [];
  const occupied = new Set();
  let tries = 0;
  while (trees.length < q.trees && tries++ < q.trees * 40) {
    const x = (R() * 2 - 1) * WORLD.half * 0.92, z = (R() * 2 - 1) * WORLD.half * 0.92;
    const h = terrainHeight(x, z);
    if (h < 2.2 || h > 72) continue;
    if (terrainSlopeY(x, z) < 0.8) continue;
    const forest = nz(x * 0.012, z * 0.012, 40);
    if (R() > 0.18 + forest * 1.5) continue;
    let nearPoi = false;
    for (const p of POIS) if (Math.hypot(x - p.x, z - p.z) < p.r * 0.95) { nearPoi = true; break; }
    if (nearPoi) continue;
    let onRoad = false;
    for (let ox = -1; ox <= 1 && !onRoad; ox++) for (let oz = -1; oz <= 1; oz++) if (G.roadCells.has((Math.floor(x / 4) + ox) + ',' + (Math.floor(z / 4) + oz))) { onRoad = true; break; }
    if (onRoad) continue;
    const key = Math.floor(x / 4) + ',' + Math.floor(z / 4);
    if (occupied.has(key)) continue; occupied.add(key);
    const type = (h > 20 || nz(x * 0.02, z * 0.02, 77) > 0.12) ? 'pine' : 'leaf';
    const s = 0.8 + R() * 0.65;
    trees.push({ x, z, y: h, s, type, rot: R() * Math.PI * 2, hp: 100, alive: true, r: 0.34 * s, h: (type === 'pine' ? 10 : 7.5) * s });
  }
  const barkTex = ensureTex(G.tex.bark, '#5a4632').clone(); barkTex.needsUpdate = true; barkTex.repeat.set(1, 3);
  const barkMat = q.pbr
    ? new THREE.MeshStandardMaterial({ map: barkTex, roughness: 0.95, normalMap: G.nrm && G.nrm.bark ? (() => { const n = prepNormal(G.nrm.bark).clone(); n.needsUpdate = true; n.repeat.set(1, 3); return n; })() : null })
    : new THREE.MeshLambertMaterial({ map: barkTex });
  const leafMat = noBackfaceFlip(new THREE.MeshLambertMaterial({ map: leafTexture(), alphaTest: 0.5, side: THREE.DoubleSide }));
  const pineMat = noBackfaceFlip(new THREE.MeshLambertMaterial({ map: pineTexture(), alphaTest: 0.5, side: THREE.DoubleSide }));
  const trunkGeo = new THREE.CylinderGeometry(0.15, 0.3, 1, 7, 1, true); trunkGeo.translate(0, 0.5, 0);
  const pines = trees.filter(t => t.type === 'pine'), leafs = trees.filter(t => t.type === 'leaf');
  const mk = (list, folGeo, folMat, trunkH) => {
    const trunk = new THREE.InstancedMesh(trunkGeo, barkMat, list.length);
    const fol = new THREE.InstancedMesh(folGeo, folMat, list.length);
    const m = new THREE.Matrix4(), qt = new THREE.Quaternion(), col = new THREE.Color();
    list.forEach((t, i) => {
      qt.setFromAxisAngle(new V3(0, 1, 0), t.rot);
      m.compose(new V3(t.x, t.y - 0.3, t.z), qt, new V3(t.s, t.s * trunkH, t.s)); trunk.setMatrixAt(i, m);
      m.compose(new V3(t.x, t.y - 0.3, t.z), qt, new V3(t.s, t.s, t.s)); fol.setMatrixAt(i, m);
      col.setHSL(0.25 + (R() - 0.5) * 0.06, 0.35 + R() * 0.2, 0.42 + R() * 0.2); fol.setColorAt(i, col);
      t.mesh = [trunk, fol]; t.idx = i; t.trunkH = trunkH;
    });
    trunk.castShadow = fol.castShadow = q.shadows;
    scene.add(trunk); scene.add(fol);
  };
  mk(pines, pineGeo(), pineMat, 9.5);
  mk(leafs, broadleafGeo(), leafMat, 5.2);
  G.trees = trees;
  G.treeGrid = new Map();
  trees.forEach((t, i) => { t.id = i; const k = gridKey(t.x, t.z); if (!G.treeGrid.has(k)) G.treeGrid.set(k, []); G.treeGrid.get(k).push(t); });
}
const gridKey = (x, z) => Math.floor(x / 8) + ',' + Math.floor(z / 8);
export function nearbyTrees(x, z, out = []) {
  out.length = 0; const cx = Math.floor(x / 8), cz = Math.floor(z / 8);
  for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
    const l = G.treeGrid.get((cx + a) + ',' + (cz + b)); if (l) for (const t of l) if (t.alive) out.push(t);
  }
  return out;
}
export function setTreeAlive(t, alive) {
  t.alive = alive;
  const m = new THREE.Matrix4(), qt = new THREE.Quaternion().setFromAxisAngle(new V3(0, 1, 0), t.rot);
  const s = alive ? t.s : 0.0001;
  m.compose(new V3(t.x, t.y - 0.3, t.z), qt, new V3(s, s * t.trunkH, s)); t.mesh[0].setMatrixAt(t.idx, m);
  m.compose(new V3(t.x, t.y - 0.3, t.z), qt, new V3(s, s, s)); t.mesh[1].setMatrixAt(t.idx, m);
  t.mesh[0].instanceMatrix.needsUpdate = t.mesh[1].instanceMatrix.needsUpdate = true;
}

// Grass cards that follow the player (medium/high only).
// Lambert lights the back of a double-sided card from below, which turns leaf/grass cards black when seen
// from behind. Cards should light the same from both sides.
export function noBackfaceFlip(mat) {
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (sh, r) => {
    if (prev) prev(sh, r);
    // includes are not expanded yet at this point, so swap in a patched copy of the chunk
    sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_begin>',
      THREE.ShaderChunk.normal_fragment_begin.replace('float faceDirection = gl_FrontFacing ? 1.0 : - 1.0;', 'float faceDirection = 1.0;'));
  };
  // distinct cache key per patched material, so three.js never reuses another material's program
  const key = 'nbf:' + (prev ? prev.toString() : '');
  mat.customProgramCacheKey = () => key;
  return mat;
}

// ---------------------------------------------------------------- grass
// GPU grass in the style of modern open-world games: every blade is real geometry placed by the vertex
// shader on a world-anchored grid that follows the camera (blades never move or pop as you walk). Two
// levels of detail: dense thin blades near the camera, then sparser, wider, camera-facing blades out to
// 50-150 m. Blades take their colour from the ground texture underneath, so the far field fades into the
// terrain with no visible edge. Height and grass coverage are read from a baked copy of the terrain.
// pull the scanned ground colour toward a healthy green; used by both the terrain and the blades
const GRASS_TINT = 'vec3(0.86, 1.04, 0.70)';
const grassGreen = (c) => `mix(${c} * ${GRASS_TINT}, vec3(0.13, 0.23, 0.05), 0.5)`;
// Ultra only: near: [spacing m, radius m, segments]   far: [spacing m, radius m]
const GRASS_LOD = { near: [0.12, 38, 5], far: [0.4, 170] };
const grassMats = [];
function bladeGeometry(segs, count) {
  const pos = [], idx = [];
  for (let k = 0; k < segs; k++) { const t = k / segs, w = Math.pow(1 - t, 0.7); pos.push(-0.5 * w, t, 0, 0.5 * w, t, 0); }
  pos.push(0, 1, 0);
  for (let k = 0; k < segs - 1; k++) { const a = k * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  const a = (segs - 1) * 2; idx.push(a, a + 1, segs * 2);
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(pos.map((_, i) => (i % 3 === 2 ? 1 : 0)), 3));
  geo.setIndex(idx);
  geo.instanceCount = count;
  geo.boundingSphere = new THREE.Sphere(new V3(), 1e5);
  return geo;
}
function grassMaskTexture() {
  // 0 under buildings and crates, so blades never poke through floors
  const R = 1024, d = new Uint8Array(R * R).fill(255), k = R / WORLD.size;
  for (const c of G.colliders) {
    if (c.kind !== 'building' && c.kind !== 'crate') continue;
    const x0 = Math.max(0, Math.floor((c.minX - 0.5 + WORLD.half) * k)), x1 = Math.min(R - 1, Math.ceil((c.maxX + 0.5 + WORLD.half) * k));
    const z0 = Math.max(0, Math.floor((c.minZ - 0.5 + WORLD.half) * k)), z1 = Math.min(R - 1, Math.ceil((c.maxZ + 0.5 + WORLD.half) * k));
    for (let z = z0; z <= z1; z++) d.fill(0, z * R + x0, z * R + x1 + 1);
  }
  const t = new THREE.DataTexture(d, R, R, THREE.RedFormat, THREE.UnsignedByteType);
  t.minFilter = t.magFilter = THREE.NearestFilter; t.needsUpdate = true;
  return t;
}
function terrainDataTexture() {
  const W = SEG + 1, d = new Float32Array(W * W * 2);
  for (let k = 0; k < W * W; k++) { d[k * 2] = HEIGHTS[k]; d[k * 2 + 1] = GRASSW[k]; }
  const t = new THREE.DataTexture(d, W, W, THREE.RGFormat, THREE.FloatType);
  t.minFilter = t.magFilter = THREE.NearestFilter; t.needsUpdate = true;
  return t;
}
const GRASS_VERT_HEAD = /* glsl */`
uniform sampler2D gH; uniform sampler2D gMask; uniform sampler2D gTex;
uniform float gRes, gCell, gSide, gSpacing, gTime, gFar;
uniform vec2 gSize; uniform vec4 gFade;
varying vec3 vGCol;
float gHash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
vec2 gHash2(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * vec3(.1031, .1030, .0973)); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.xx + p3.yz) * p3.zy); }
vec2 gTerrain(vec2 xz) { // same triangle interpolation as terrainHeight() in JS
  vec2 f = (xz + ${WORLD.half.toFixed(1)}) / gCell; vec2 c = floor(f); vec2 uv = f - c;
  if (c.x < 0.0 || c.y < 0.0 || c.x > gRes - 2.0 || c.y > gRes - 2.0) return vec2(-20.0, 0.0);
  ivec2 i = ivec2(c);
  vec2 a = texelFetch(gH, i, 0).rg, b = texelFetch(gH, i + ivec2(1, 0), 0).rg;
  vec2 e = texelFetch(gH, i + ivec2(0, 1), 0).rg, d = texelFetch(gH, i + ivec2(1, 1), 0).rg;
  if (uv.x + uv.y <= 1.0) return a + (b - a) * uv.x + (e - a) * uv.y;
  return d + (e - d) * (1.0 - uv.x) + (b - d) * (1.0 - uv.y);
}
`;
const GRASS_VERT_MAIN = /* glsl */`
  vec3 gPos = vec3(0.0, -2000.0, 0.0); // culled blades collapse to a point and draw nothing
  vec3 gN = vec3(0.0, 1.0, 0.0);
  vGCol = vec3(0.0);
  {
    float id = float(gl_InstanceID);
    vec2 cell = floor(cameraPosition.xz / gSpacing) + vec2(mod(id, gSide), floor(id / gSide)) - floor(gSide * 0.5);
    vec2 root = (cell + gHash2(cell + 0.17)) * gSpacing;
    float r1 = gHash(cell * 1.37 + 5.1);
    vec3 toCam3 = cameraPosition - vec3(root.x, cameraPosition.y, root.y);
    float dist = length(cameraPosition.xz - root);
    float dens = smoothstep(gFade.x, gFade.y, dist) * (1.0 - smoothstep(gFade.z, gFade.w, dist));
    if (r1 < dens) {
      vec2 ter = gTerrain(root);
      float camH = cameraPosition.y - ter.x;
      float mask = texelFetch(gMask, ivec2(clamp((root + ${WORLD.half.toFixed(1)}) * ${(1024 / WORLD.size).toFixed(4)}, 0.0, 1023.0)), 0).r;
      float cover = smoothstep(0.4, 0.8, ter.y) * mask * (1.0 - smoothstep(60.0, 110.0, camH));
      vec4 clip = projectionMatrix * viewMatrix * vec4(root.x, ter.x + 0.3, root.y, 1.0);
      bool inView = clip.w > -1.5 && abs(clip.x) < clip.w * 1.15 + 1.5 && abs(clip.y) < clip.w * 1.15 + 1.5;
      if (inView && ter.x > 1.2 && gHash(cell * 2.71 + 1.3) < cover) {
        float r3 = gHash(cell * 0.73 + 9.2), r4 = gHash(cell * 3.1 + 2.2);
        float clump = gHash(floor(root / 2.7));
        float yaw = r3 * 6.2832;
        vec2 face = vec2(cos(yaw), sin(yaw));
        vec2 toCam = normalize(cameraPosition.xz - root + 1e-4);
        face = normalize(mix(face, toCam * sign(dot(face, toCam) + 1e-3), gFar * 0.9)); // far blades face the camera
        vec2 right = vec2(-face.y, face.x);
        float edge = smoothstep(gFade.z, gFade.w, dist);
        float hgt = gSize.y * (0.55 + 0.7 * r4) * (0.75 + 0.5 * clump) * (1.0 - 0.75 * edge) * mix(0.5, 1.0, cover);
        float wid = gSize.x * (0.7 + 0.6 * r3) * (1.0 + 0.6 * smoothstep(gFade.y, gFade.w, dist) * gFar);
        float t = position.y, bend = t * t;
        vec2 wdir = vec2(0.87, 0.49);
        float gust = 0.5 + 0.5 * sin(dot(root, wdir) * 0.16 - gTime * 1.4 + sin(dot(root, vec2(-0.3, 0.9)) * 0.07) * 2.0);
        float sway = 0.12 + 0.5 * gust * gust + 0.06 * sin(gTime * 3.3 + r3 * 40.0);
        vec2 off = (face * (r4 - 0.35) * 0.55 + wdir * sway) * hgt * bend;
        float y = t * hgt * (1.0 - 0.3 * bend * min(1.0, length(off) / max(hgt, 1e-3)));
        gPos = vec3(root.x, ter.x - 0.03, root.y) + vec3(right.x, 0.0, right.y) * position.x * wid + vec3(off.x, y, off.y);
        vec3 f3 = vec3(face.x, 0.0, face.y), r3v = vec3(right.x, 0.0, right.y);
        gN = normalize(mix(normalize(f3 + r3v * position.x * 1.6), vec3(0.0, 1.0, 0.0), 0.55 + 0.35 * gFar));
        // colour from the ground texture under the blade (same blend as the terrain shader)
        vec3 ground = ${grassGreen('mix(textureLod(gTex, root * 0.12, 4.0).rgb, textureLod(gTex, root * 0.023, 2.0).rgb, 0.5)')};
        ground = mix(ground, ground * vec3(1.15, 1.0, 0.6), clump * 0.35);
        vec3 base = ground * mix(0.5, 0.85, gFar), tip = ground * vec3(1.1, 1.42, 0.92);
        vGCol = mix(base, tip, smoothstep(0.0, 1.0, t)) * (0.88 + 0.24 * r3);
      }
    }
  }
`;
function grassLayer(scene, q, lod, far, data) {
  const [spacing, radius] = far ? lod.far : lod.near;
  const side = Math.ceil((2 * radius) / spacing) + 1;
  const geo = bladeGeometry(far ? 1 : lod.near[2], side * side);
  const nearR = lod.near[1];
  const fade = far ? new THREE.Vector4(nearR * 0.55, nearR * 0.95, radius * 0.55, radius) : new THREE.Vector4(-2, -1, nearR * 0.6, nearR);
  const u = {
    gH: { value: data.h }, gMask: { value: data.mask }, gTex: { value: ensureTex(G.tex.grass, '#5d7a3a') },
    gRes: { value: SEG + 1 }, gCell: { value: CW }, gSide: { value: side }, gSpacing: { value: spacing },
    gTime: { value: 0 }, gFar: { value: far ? 1 : 0 },
    gSize: { value: new THREE.Vector2(far ? 0.13 : 0.05, 0.48) }, gFade: { value: fade },
  };
  const mat = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide });
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u);
    sh.vertexShader = GRASS_VERT_HEAD + sh.vertexShader
      .replace('#include <beginnormal_vertex>', GRASS_VERT_MAIN + '\nvec3 objectNormal = gN;')
      .replace('#include <begin_vertex>', 'vec3 transformed = gPos;');
    sh.fragmentShader = 'varying vec3 vGCol;\n' + sh.fragmentShader.replace('#include <color_fragment>', 'diffuseColor.rgb *= vGCol;');
  };
  noBackfaceFlip(mat);
  mat.customProgramCacheKey = () => 'grass-gpu';
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false; mesh.receiveShadow = !!q.shadows; mesh.userData.noAO = true;
  mesh.onBeforeRender = () => { u.gTime.value = performance.now() / 1000; };
  scene.add(mesh);
  grassMats.push(mat);
}
function buildGrass(scene, q) {
  if (!q.bladeGrass) return; // too heavy for Low/Medium/High; their ground texture carries the look
  const lod = GRASS_LOD;
  const data = { h: terrainDataTexture(), mask: grassMaskTexture() };
  grassLayer(scene, q, lod, false, data);
  grassLayer(scene, q, lod, true, data);
}
export function updateGrass() { /* blades follow the camera on the GPU */ }

// ---------------------------------------------------------------- rocks
function buildRocks(scene, q, rockGltf) {
  let geo, mat;
  if (rockGltf) {
    rockGltf.scene.updateMatrixWorld(true);
    rockGltf.scene.traverse(o => { if (o.isMesh && !geo) { geo = o.geometry.clone().applyMatrix4(o.matrixWorld); mat = o.material; } });
    if (geo) {
      // the scan is ~12k triangles; decimate it so dozens of instances stay cheap
      const keep = q.rockKeep || { 160: 0.11, 200: 0.2, 256: 0.4 }[q.terrainSeg] || 0.15;
      try {
        for (const k of Object.keys(geo.attributes)) if (!['position', 'normal', 'uv'].includes(k)) geo.deleteAttribute(k);
        geo = new SimplifyModifier().modify(geo, Math.floor(geo.attributes.position.count * (1 - keep)));
        geo.computeVertexNormals();
      } catch (e) { console.warn('rock simplify failed', e); }
    }
  }
  if (!geo) {
    geo = new THREE.IcosahedronGeometry(1, 3);
    const p = geo.attributes.position, v = new V3();
    for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i); v.multiplyScalar(1 + nz(v.x * 1.7, v.y * 1.7, v.z) * 0.35); p.setXYZ(i, v.x, v.y * 0.7, v.z); }
    geo.computeVertexNormals();
    mat = new THREE.MeshLambertMaterial({ map: ensureTex(G.tex.rock, '#777') });
  }
  geo.computeBoundingSphere(); const bs = geo.boundingSphere;
  geo.translate(-bs.center.x, -bs.center.y, -bs.center.z); geo.scale(1 / bs.radius, 1 / bs.radius, 1 / bs.radius);
  const R = rng(777), rocks = [];
  let tries = 0;
  while (rocks.length < q.rocks && tries++ < 4000) {
    const x = (R() * 2 - 1) * WORLD.half * 0.9, z = (R() * 2 - 1) * WORLD.half * 0.9, h = terrainHeight(x, z);
    if (h < 0.5) continue;
    let ok = true; for (const p of POIS) if (Math.hypot(x - p.x, z - p.z) < p.r * 0.9 && p.style !== 'quarry') ok = false;
    if (!ok) continue;
    const s = 1.2 + Math.pow(R(), 2) * 4;
    rocks.push({ x, y: h - s * 0.25, z, r: s * 0.85, s, rot: R() * 6.28 });
  }
  const im = new THREE.InstancedMesh(geo, mat, rocks.length);
  const m = new THREE.Matrix4(), e = new THREE.Euler();
  rocks.forEach((r, i) => { e.set(R() * 0.4, r.rot, R() * 0.4); m.compose(new V3(r.x, r.y, r.z), new THREE.Quaternion().setFromEuler(e), new V3(r.s, r.s * 0.8, r.s)); im.setMatrixAt(i, m); });
  im.castShadow = im.receiveShadow = q.shadows;
  scene.add(im);
  G.rocks = rocks;
}

// ---------------------------------------------------------------- buildings
function uvBox(w, h, d, ts = 2.5) {
  const g = new THREE.BoxGeometry(w, h, d); const uv = g.attributes.uv;
  const dims = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
  for (let f = 0; f < 6; f++) for (let v = 0; v < 4; v++) { const i = f * 4 + v; uv.setXY(i, uv.getX(i) * dims[f][0] / ts, uv.getY(i) * dims[f][1] / ts); }
  return g;
}
function gableEnds(w, d, rh) {
  // two triangles closing the ends of a gable roof (roof ridge runs along x)
  const x = w / 2;
  const pos = [ -x, 0, -d / 2,  -x, 0, d / 2,  -x, rh, 0,    x, 0, -d / 2,  x, rh, 0,  x, 0, d / 2 ];
  const nrm = [ -1, 0, 0, -1, 0, 0, -1, 0, 0,  1, 0, 0, 1, 0, 0, 1, 0, 0 ];
  const uv = [ 0, 0, d / 2.5, 0, d / 5, rh / 2.5,  0, 0, d / 5, rh / 2.5, d / 2.5, 0 ];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex([0, 1, 2, 3, 4, 5]);
  return g;
}

function buildBuildings(scene, q) {
  const R = rng(99);
  const bucket = {};
  const T = 0.25;          // wall thickness
  const SH = LEVEL_H;      // storey height (matches the build grid, so stairs reuse the ramp code)
  // local -> world for building b (rotation is 0 or 90 degrees)
  const toWorld = (lx, lz, b) => ({ x: b.x + lx * Math.cos(b.rot) + lz * Math.sin(b.rot), z: b.z - lx * Math.sin(b.rot) + lz * Math.cos(b.rot) });
  const add = (key, geo, lx, ly, lz, b) => {
    geo.translate(lx, ly, lz); geo.rotateY(b.rot); geo.translate(b.x, b.y, b.z);
    (bucket[key] = bucket[key] || []).push(geo);
  };
  // a textured box in building-local space; optionally solid (collider kind 'building' or 'crate')
  const box = (key, b, lx, ly, lz, sx, sy, sz, kind = 'building', ts = 2.5) => {
    if (sx <= 0.01 || sy <= 0.01 || sz <= 0.01) return;
    add(key, uvBox(sx, sy, sz, ts), lx, ly + sy / 2, lz, b);
    if (!kind) return;
    const c = toWorld(lx, lz, b), rx = b.rot ? sz : sx, rz = b.rot ? sx : sz;
    G.colliders.push({ minX: c.x - rx / 2, maxX: c.x + rx / 2, minY: b.y + ly, maxY: b.y + ly + sy, minZ: c.z - rz / 2, maxZ: c.z + rz / 2, kind, ref: b });
  };
  // a wall along local x (axis 'x', at z = at) or local z (axis 'z', at x = at), from a0 to a1, with openings
  // [{ u0, u1, v0, v1, glass }] in wall coordinates (u along the wall, v up from base y0)
  const wall = (key, b, axis, at, a0, a1, y0, h, openings = []) => {
    const piece = (u0, u1, v0, v1) => {
      const u = (u0 + u1) / 2, len = u1 - u0;
      if (axis === 'x') box(key, b, u, y0 + v0, at, len, v1 - v0, T); else box(key, b, at, y0 + v0, u, T, v1 - v0, len);
    };
    // split the wall into columns at every opening edge, then fill each column around the openings in it
    const xs = [a0, a1];
    for (const o of openings) xs.push(clamp(o.u0, a0, a1), clamp(o.u1, a0, a1));
    const cols = [...new Set(xs.map(v => +v.toFixed(3)))].sort((p, r) => p - r);
    for (let i = 0; i < cols.length - 1; i++) {
      const u0 = cols[i], u1 = cols[i + 1], mid = (u0 + u1) / 2;
      if (u1 - u0 < 0.01) continue;
      const holes = openings.filter(o => o.u0 <= mid && o.u1 >= mid).sort((p, r) => p.v0 - r.v0);
      let v = 0;
      for (const o of holes) { if (o.v0 > v) piece(u0, u1, v, o.v0); v = Math.max(v, o.v1); }
      if (v < h) piece(u0, u1, v, h);
    }
    for (const o of openings) {
      if (!o.glass) continue;
      const u = (o.u0 + o.u1) / 2, len = o.u1 - o.u0, vh = o.v1 - o.v0;
      if (axis === 'x') add('glass', new THREE.BoxGeometry(len, vh, 0.04), u, y0 + o.v0 + vh / 2, at, b);
      else add('glass', new THREE.BoxGeometry(0.04, vh, len), at, y0 + o.v0 + vh / 2, u, b);
      // frame: sill, head and jambs
      const fr = (lu, lv, su, sv) => { if (axis === 'x') add('trim', new THREE.BoxGeometry(su, sv, T + 0.12), lu, y0 + lv, at, b); else add('trim', new THREE.BoxGeometry(T + 0.12, sv, su), at, y0 + lv, lu, b); };
      fr(u, o.v0 - 0.04, len + 0.2, 0.08); fr(u, o.v1 + 0.04, len + 0.2, 0.08);
      fr(o.u0 - 0.04, o.v0 + vh / 2, 0.08, vh); fr(o.u1 + 0.04, o.v0 + vh / 2, 0.08, vh);
      fr(u, o.v0 + vh / 2, 0.05, vh); // mullion
    }
  };
  // windows spread along a wall of length len, skipping a door gap around u = 0 if asked
  const windowsFor = (len, storey, skipDoor, high = false) => { // skipDoor: half-width of a door gap to keep clear (0 = none)
    const out = [], n = Math.max(1, Math.floor(len / 3.2));
    for (let i = 0; i < n; i++) {
      const u = -len / 2 + (i + 0.5) * (len / n);
      if (skipDoor && Math.abs(u) < skipDoor + 0.8) continue;
      if (Math.abs(u) > len / 2 - 0.9) continue;
      out.push({ u0: u - 0.6, u1: u + 0.6, v0: storey * SH + (high ? 2.0 : 1.0), v1: storey * SH + (high ? 2.9 : 2.3), glass: true });
    }
    return out;
  };
  // floor slab over a region with an optional rectangular hole (for stairs)
  const slab = (key, b, x0, x1, z0, z1, y, hole, kind = 'building') => {
    const rect = (a0, a1, c0, c1) => box(key, b, (a0 + a1) / 2, y - 0.25, (c0 + c1) / 2, a1 - a0, 0.25, c1 - c0, kind, 3);
    if (!hole) { rect(x0, x1, z0, z1); return; }
    rect(x0, hole.x0, z0, z1); rect(hole.x1, x1, z0, z1);
    rect(hole.x0, hole.x1, z0, hole.z0); rect(hole.x0, hole.x1, hole.z1, z1);
  };
  // stairs: a solid stepped block whose walkable surface is a ramp (reuses the build-ramp collision)
  const stairs = (key, b, x0, z0, z1, yBase) => {
    const x1 = x0 + CELL, steps = 12;
    for (let i = 0; i < steps; i++) box(key, b, x0 + (i + 0.5) * CELL / steps, yBase, (z0 + z1) / 2, CELL / steps, (i + 1) * SH / steps, z1 - z0, null);
    // invisible step colliders keep you from walking into the side of the stairs (each < step-up height)
    for (let i = 0; i < 8; i++) {
      const c = toWorld(x0 + (i + 0.5) * CELL / 8, (z0 + z1) / 2, b), hx = b.rot ? (z1 - z0) / 2 : CELL / 16, hz = b.rot ? CELL / 16 : (z1 - z0) / 2;
      G.colliders.push({ minX: c.x - hx, maxX: c.x + hx, minY: b.y + yBase - 0.2, maxY: b.y + yBase + i * SH / 8, minZ: c.z - hz, maxZ: c.z + hz, kind: 'building', ref: b });
    }
    const c = toWorld((x0 + x1) / 2, (z0 + z1) / 2, b);
    const dx = Math.cos(b.rot), dz = -Math.sin(b.rot);
    const a = toWorld(x0, z0, b), e = toWorld(x1, z1, b);
    G.ramps.push({ building: b, cx: c.x, cz: c.z, dx: Math.round(dx), dz: Math.round(dz), y0: b.y + yBase,
      minX: Math.min(a.x, e.x), maxX: Math.max(a.x, e.x), minZ: Math.min(a.z, e.z), maxZ: Math.max(a.z, e.z) });
    return { x0, x1, z0, z1 };
  };

  const buildings = [];
  const overlaps = (x, z, w, d) => buildings.some(o => Math.abs(o.x - x) < (o.W + w) / 2 + 5 && Math.abs(o.z - z) < (o.D + d) / 2 + 5);
  const gable = (b, w, h, d, roofMat, endMat) => {
    const a = 0.52, rh = (d / 2) * Math.tan(a), L = (d / 2) / Math.cos(a) + 0.55;
    for (const s of [-1, 1]) {
      const g = uvBox(w + 0.8, 0.22, L, 2);
      g.rotateX(s * a);
      add(roofMat, g, 0, h + rh / 2 + 0.1, s * d / 4, b);
    }
    add(endMat, gableEnds(w, d, rh), 0, h, 0, b);
    // rough stepped collision so you can stand on the roof
    box(roofMat, b, 0, h, 0, w, rh * 0.35, d * 0.75, 'building'); bucket[roofMat].pop();
    box(roofMat, b, 0, h, 0, w, rh * 0.8, d * 0.3, 'building'); bucket[roofMat].pop();
    return rh;
  };
  const furniture = (b, storey, w, d, avoid) => {
    // a table and a shelf per floor: cover inside rooms, and wood to harvest
    const y = storey * SH;
    const tx = (R() - 0.5) * (w - 4), tz = (R() - 0.2) * (d - 4) * 0.5;
    if (!avoid || tx < avoid.x0 - 1 || tx > avoid.x1 + 1 || tz > avoid.z1 + 1) {
      box('planks', b, tx, y + 0.72, tz, 1.6, 0.08, 0.9, null);
      for (const [lx, lz] of [[-0.7, -0.35], [0.7, -0.35], [-0.7, 0.35], [0.7, 0.35]]) box('planks', b, tx + lx, y, tz + lz, 0.08, 0.72, 0.08, null);
      const c = toWorld(tx, tz, b), hx = b.rot ? 0.45 : 0.8, hz = b.rot ? 0.8 : 0.45;
      G.colliders.push({ minX: c.x - hx, maxX: c.x + hx, minY: b.y + y, maxY: b.y + y + 0.8, minZ: c.z - hz, maxZ: c.z + hz, kind: 'crate' });
    }
    box('planks', b, -w / 2 + T + 0.3, y, (R() - 0.5) * (d - 3), 0.5, 1.9, 1.4, 'crate', 1.5);
  };

  const make = (type, x, z, rot, yOverride) => {
    let w, d, storeys, wallMat, roof;
    if (type === 'cabin') { w = 7 + R() * 3; d = 6.5 + R() * 2; storeys = 1; wallMat = 'planks'; roof = 'gable'; }
    else if (type === 'house') { w = 9 + R() * 3; d = 7.5 + R() * 2; storeys = R() < 0.4 ? 2 : 1; wallMat = 'plaster'; roof = 'gable'; }
    else if (type === 'brick') { w = 10 + R() * 3; d = 8.5 + R() * 2; storeys = 2; wallMat = 'brick'; roof = 'flat'; }
    else if (type === 'warehouse') { w = 16 + R() * 4; d = 12 + R() * 3; storeys = 2; wallMat = 'metal'; roof = 'flat'; }
    else { w = 8.5 + R() * 4; d = 8.5 + R() * 3; storeys = R() < 0.5 ? 2 : 1; wallMat = 'concrete'; roof = 'flat'; } // concrete block
    const h = storeys * SH;
    const W = rot ? d : w, D = rot ? w : d;
    if (overlaps(x, z, W, D)) return null;
    let y = yOverride;
    if (y === undefined) { y = Infinity; for (const sx of [-1, 1]) for (const sz of [-1, 1]) y = Math.min(y, terrainHeight(x + sx * W / 2, z + sz * D / 2)); }
    const b = { type, x, y, z, rot: rot ? Math.PI / 2 : 0, w, d, h, W, D, storeys, spots: [] };
    // foundation (its top is the ground floor)
    box('concrete', b, 0, -3.2, 0, w + 0.4, 3.2, d + 0.4);
    const hw = w / 2, hd = d / 2;
    const bigDoor = type === 'warehouse';
    const door = bigDoor ? { u0: -2.2, u1: 2.2, v0: 0, v1: 4.2 } : { u0: -0.75, u1: 0.75, v0: 0, v1: 2.4 };
    const backDoor = { u0: hw * 0.35 - 0.7, u1: hw * 0.35 + 0.7, v0: 0, v1: 2.4 };
    // outer walls: front (+z) has the main door, back (-z) a back door; windows on every floor
    const frontO = [door], backO = R() < 0.6 ? [backDoor] : [], sideL = [], sideR = [];
    for (let s = 0; s < storeys; s++) {
      const high = bigDoor && s === 0;
      if (!(bigDoor && s === 0)) frontO.push(...windowsFor(w - 2 * T, s, s === 0 || bigDoor ? door.u1 : 0, false));
      backO.push(...windowsFor(w - 2 * T, s, false, high).filter(o => !backO.some(p => p.v0 === 0 && o.u1 > p.u0 - 0.3 && o.u0 < p.u1 + 0.3)));
      sideL.push(...windowsFor(d - 2 * T, s, false, high)); sideR.push(...windowsFor(d - 2 * T, s, false, high));
    }
    wall(wallMat, b, 'x', hd - T / 2, -hw, hw, 0, h, frontO);
    wall(wallMat, b, 'x', -hd + T / 2, -hw, hw, 0, h, backO);
    wall(wallMat, b, 'z', -hw + T / 2, -hd + T, hd - T, 0, h, sideL);
    wall(wallMat, b, 'z', hw - T / 2, -hd + T, hd - T, 0, h, sideR);
    // door frames
    add('trim', new THREE.BoxGeometry(door.u1 - door.u0 + 0.3, 0.15, T + 0.12), 0, door.v1 + 0.07, hd - T / 2, b);
    // stairs along the back wall, and the upper floor with a hole above them
    let st = null;
    const ix0 = -hw + T, ix1 = hw - T, iz0 = -hd + T, iz1 = hd - T;
    if (storeys > 1) {
      st = stairs(type === 'brick' || type === 'block' ? 'concrete' : 'planks', b, ix1 - 0.2 - CELL, iz0 + 0.05, iz0 + 1.75, 0);
      const hole = { x0: st.x0 - 0.1, x1: ix1, z0: iz0, z1: st.z1 + 0.15 };
      // warehouses get a mezzanine over the back half only
      slab('planks', b, ix0, ix1, iz0, bigDoor ? 0 : iz1, SH, hole);
    }
    // ceiling / roof
    let top = h;
    if (roof === 'gable') {
      slab(wallMat === 'planks' ? 'planks' : 'plaster', b, -hw, hw, -hd, hd, h + 0.2, null);
      top = h + gable(b, w, h, d, 'roof', wallMat);
      if (type === 'cabin') box('brick', b, hw - 1.2, h + 0.4, -d / 4, 0.9, 2.4, 0.9);
    } else {
      box(wallMat === 'metal' ? 'metal' : 'concrete', b, 0, h, 0, w + 0.3, 0.3, d + 0.3, 'building', 3);
      // parapet you can take cover behind on the roof
      for (const s of [-1, 1]) { box('concrete', b, 0, h + 0.3, s * (hd + 0.0), w + 0.3, 0.8, 0.3); box('concrete', b, s * (hw + 0.0), h + 0.3, 0, 0.3, 0.8, d - 0.3); }
      if (type === 'block') box('metal', b, w * 0.15, h + 0.3, -d * 0.1, w * 0.3, 1.2, d * 0.3); // roof vent
      top = h + 0.3;
    }
    // furniture and loot spots on every floor
    for (let s = 0; s < storeys; s++) {
      if (bigDoor && s === 1) continue;
      furniture(b, s, w, d, st);
      for (let k = 0; k < 3; k++) {
        const lx = (R() - 0.5) * (w - 3), lz = (R() * 0.5 + (s === 0 ? -0.1 : 0.05)) * (d - 3) * (R() < 0.5 ? 1 : 0.6);
        if (st && lx > st.x0 - 0.8 && lz < st.z1 + 0.8) continue;
        const p = toWorld(lx, lz, b); b.spots.push(new V3(p.x, y + s * SH, p.z));
      }
    }
    if (bigDoor) { // mezzanine loot
      const p = toWorld(-hw * 0.5, -hd * 0.5, b); b.spots.push(new V3(p.x, y + SH, p.z));
      for (let k = 0; k < 4; k++) box('planks', b, -hw + 2 + k * 2.2, 0, hd * 0.45, 1.4, 1.4, 1.4, 'crate', 1.4); // crate stack by the door
    }
    // where things go outside: in front of the door and beside the building
    const fr = toWorld(0, hd + 1.6, b), sd = toWorld(hw + 1.4, -d / 4, b);
    b.front = new V3(fr.x, 0, fr.z); b.side = new V3(sd.x, 0, sd.z);
    b.top = y + top;
    buildings.push(b);
    return b;
  };

  const styleTypes = { town: ['brick', 'house', 'brick', 'house', 'block'], cabin: ['cabin', 'cabin', 'house'], warehouse: ['warehouse', 'warehouse', 'block'], quarry: ['block', 'block', 'warehouse'] };
  for (const p of POIS) {
    const want = p.style === 'town' ? 7 : 5; let made = 0, tries = 0;
    while (made < want && tries++ < 80) {
      const a = R() * Math.PI * 2, r = Math.sqrt(R()) * p.r * 0.75;
      const types = styleTypes[p.style];
      if (make(types[made % types.length], p.x + Math.cos(a) * r, p.z + Math.sin(a) * r, R() < 0.5, p.h)) made++;
    }
  }
  // scattered cabins
  let extra = 0, tries = 0;
  while (extra < 10 && tries++ < 400) {
    const x = (R() * 2 - 1) * 330, z = (R() * 2 - 1) * 330, h = terrainHeight(x, z);
    if (h < 3 || h > 40 || terrainSlopeY(x, z) < 0.93) continue;
    if (POIS.some(p => Math.hypot(x - p.x, z - p.z) < p.r * 1.8)) continue;
    if (make(R() < 0.6 ? 'cabin' : 'house', x, z, R() < 0.5)) extra++;
  }

  // crates as cover outside
  for (const b of buildings) {
    if (R() < 0.55) {
      const c = b.side.clone().add(new V3((R() - 0.5) * 2, 0, (R() - 0.5) * 2));
      const y = terrainHeight(c.x, c.z);
      const cb = { x: c.x, y, z: c.z, rot: 0 };
      add('planks', uvBox(1.4, 1.4, 1.4, 1.4), 0, 0.7, 0, cb);
      G.colliders.push({ minX: c.x - 0.7, maxX: c.x + 0.7, minY: y - 0.5, maxY: y + 1.4, minZ: c.z - 0.7, maxZ: c.z + 0.7, kind: 'crate' });
    }
  }

  const pbr = q.pbr;
  const mats = {
    planks: surfaceMat('planks', '#8a6a48'),
    plaster: surfaceMat('plaster', '#d8d2c4', { roughness: 0.95, color: 0xcfc5b2 }),
    brick: surfaceMat('brick', '#8b4a3a', { roughness: 0.9 }),
    roof: surfaceMat('roof', '#6b3a2e', { roughness: 0.8 }),
    concrete: surfaceMat('concrete', '#9a9a96', { roughness: 0.95 }),
    metal: surfaceMat('metal', '#7d8790', { color: 0xb8c4cc, roughness: 0.45, metalness: 0.7 }),
    glass: pbr ? new THREE.MeshStandardMaterial({ color: 0x9cc8e0, roughness: 0.05, metalness: 0.6, transparent: true, opacity: 0.45, depthWrite: false, emissive: 0x1a3040 })
               : new THREE.MeshPhongMaterial({ color: 0x9cc8e0, specular: 0xffffff, shininess: 140, transparent: true, opacity: 0.45, depthWrite: false, emissive: 0x1a3040 }),
    trim: pbr ? new THREE.MeshStandardMaterial({ color: 0xc9c3b6, roughness: 0.7 }) : new THREE.MeshLambertMaterial({ color: 0xc9c3b6 }),
    door: surfaceMat('planks', '#5a4030', { color: 0x8a6a55 }),
  };
  for (const k in bucket) {
    if (!bucket[k].length) continue;
    // interior walls need both sides lit; the merged mesh is one draw call per material
    const mesh = new THREE.Mesh(mergeGeometries(bucket[k]), mats[k]);
    mesh.castShadow = q.shadows && k !== 'glass' && k !== 'trim'; mesh.receiveShadow = q.shadows;
    if (k === 'glass') mesh.renderOrder = 2;
    scene.add(mesh);
  }
  G.buildings = buildings;
  G.buildMats = mats;
}

// ---------------------------------------------------------------- roads
// Dirt/asphalt ribbons laid over the terrain, joining the named places (a minimum spanning tree plus a loop).
function buildRoads(scene, q) {
  const pts = POIS.map(p => ({ x: p.x, z: p.z }));
  const edges = [], inTree = [0];
  while (inTree.length < pts.length) {
    let best = null;
    for (const i of inTree) for (let j = 0; j < pts.length; j++) {
      if (inTree.includes(j)) continue;
      const d = Math.hypot(pts[i].x - pts[j].x, pts[i].z - pts[j].z);
      if (!best || d < best.d) best = { i, j, d };
    }
    edges.push(best); inTree.push(best.j);
  }
  edges.push({ i: 1, j: 5 }, { i: 2, j: 8 }); // a couple of extra links so it isn't a pure tree
  const W = 5.5, pos = [], uv = [], idx = [];
  G.roads = []; G.roadCells = new Set();
  for (const e of edges) {
    const a = pts[e.i], b = pts[e.j];
    const L = Math.hypot(b.x - a.x, b.z - a.z), n = Math.ceil(L / 3);
    // gentle S-bend so roads don't look ruled
    const nx = -(b.z - a.z) / L, nz = (b.x - a.x) / L, bend = (e.i * 7 + e.j * 3) % 2 ? 1 : -1;
    const line = [];
    for (let k = 0; k <= n; k++) {
      const t = k / n, off = Math.sin(t * Math.PI) * 18 * bend + Math.sin(t * Math.PI * 3) * 5;
      line.push({ x: a.x + (b.x - a.x) * t + nx * off, z: a.z + (b.z - a.z) * t + nz * off });
    }
    G.roads.push(line);
    for (const p of line) G.roadCells.add(Math.floor(p.x / 4) + ',' + Math.floor(p.z / 4));
    let v = 0;
    for (let k = 0; k <= n; k++) {
      const p = line[k], pn = line[Math.min(n, k + 1)], pp = line[Math.max(0, k - 1)];
      let tx = pn.x - pp.x, tz = pn.z - pp.z; const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
      const base = pos.length / 3;
      for (const s of [-1, 1]) {
        const x = p.x - tz * s * W / 2, z = p.z + tx * s * W / 2;
        pos.push(x, terrainHeight(x, z) + 0.06, z); uv.push(s < 0 ? 0 : 1, v);
      }
      v += 3 / 6;
      const under = terrainHeight(p.x, p.z) < 0.6;
      if (k > 0 && !under) idx.push(base - 2, base - 1, base, base - 1, base + 1, base);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx); geo.computeVertexNormals();
  // packed dirt with tyre ruts, drawn on a canvas
  const c = document.createElement('canvas'); c.width = 64; c.height = 128; const g = c.getContext('2d');
  g.fillStyle = '#7d6a4e'; g.fillRect(0, 0, 64, 128);
  for (let i = 0; i < 900; i++) { g.fillStyle = `rgba(${Math.random() < 0.5 ? '40,30,20' : '190,170,130'},${Math.random() * 0.25})`; g.fillRect(Math.random() * 64, Math.random() * 128, 2, 2); }
  g.fillStyle = 'rgba(60,45,30,0.35)'; g.fillRect(14, 0, 8, 128); g.fillRect(42, 0, 8, 128);
  const grad = g.createLinearGradient(0, 0, 64, 0); grad.addColorStop(0, 'rgba(90,110,50,0.9)'); grad.addColorStop(0.12, 'rgba(90,110,50,0)'); grad.addColorStop(0.88, 'rgba(90,110,50,0)'); grad.addColorStop(1, 'rgba(90,110,50,0.9)');
  g.fillStyle = grad; g.fillRect(0, 0, 64, 128);
  const tex = new THREE.CanvasTexture(c); tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
  const mat = new THREE.MeshLambertMaterial({ map: tex, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  const mesh = new THREE.Mesh(geo, mat); mesh.receiveShadow = q.shadows; mesh.userData.noAO = true;
  scene.add(mesh);
}

// ---------------------------------------------------------------- props: cars and shipping containers
// Solid cover you can harvest for metal; they break apart once harvested out.
function buildProps(scene, q) {
  const R = rng(2024);
  G.props = [];
  const lam = (c, o = {}) => (q.pbr ? new THREE.MeshStandardMaterial({ color: c, roughness: 0.5, metalness: 0.3, ...o }) : new THREE.MeshLambertMaterial({ color: c, ...o }));
  const dark = lam(0x1d2024), glass = lam(0x22303a, q.pbr ? { roughness: 0.1, metalness: 0.6 } : {}), chrome = lam(0xb8bcc0, q.pbr ? { metalness: 0.9, roughness: 0.25 } : {});
  const lightM = new THREE.MeshBasicMaterial({ color: 0xfff2c0 }), tailM = new THREE.MeshBasicMaterial({ color: 0xb02020 });
  const carCols = [0xc23b2e, 0x2e6fc2, 0xe0c04a, 0x3a9a5a, 0xe8e8e8, 0x6a4a8a, 0x2a2a2a, 0xd8742a];
  const wheelGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.26, 14); wheelGeo.rotateZ(Math.PI / 2);
  const free = (x, z, r) => terrainHeight(x, z) > 1 && !G.buildings.some(b => Math.abs(x - b.x) < b.W / 2 + r && Math.abs(z - b.z) < b.D / 2 + r) &&
    !G.props.some(p => Math.hypot(p.x - x, p.z - z) < r + p.r);
  const addProp = (group, x, z, rot, hx, hz, h, mat, hp, r) => {
    // sit on the average height of the four corners; give up on slopes where it would float or sink
    const cs = Math.cos(rot), sn = Math.sin(rot), hs = [];
    for (const [a, c] of [[-hx, -hz], [hx, -hz], [-hx, hz], [hx, hz]]) hs.push(terrainHeight(x + a * cs + c * sn, z - a * sn + c * cs));
    if (Math.max(...hs) - Math.min(...hs) > 0.9) return false;
    const y = hs.reduce((p, v) => p + v, 0) / 4 - 0.08;
    // merge the parts per material: a car is ~15 boxes but only needs 5 draw calls
    const byMat = new Map();
    for (const o of group.children) { o.updateMatrix(); const g = o.geometry.clone().applyMatrix4(o.matrix); (byMat.get(o.material) || byMat.set(o.material, []).get(o.material)).push(g); }
    group.clear();
    for (const [m, list] of byMat) group.add(new THREE.Mesh(mergeGeometries(list.map(g => g.index ? g.toNonIndexed() : g)), m));
    group.position.set(x, y, z); group.rotation.y = rot;
    group.traverse(o => { if (o.isMesh) { o.castShadow = q.shadows; o.receiveShadow = q.shadows; } });
    scene.add(group);
    const swap = Math.abs(Math.sin(rot)) > 0.7, ex = swap ? hz : hx, ez = swap ? hx : hz;
    const p = { id: G.props.length, x, z, y, r, mesh: group, mat, hp, maxHp: hp, alive: true };
    p.col = { minX: x - ex, maxX: x + ex, minY: y - 0.3, maxY: y + h, minZ: z - ez, maxZ: z + ez, kind: 'prop', ref: p };
    G.colliders.push(p.col); G.props.push(p);
    return true;
  };
  const makeCar = (x, z, rot) => {
    const g = new THREE.Group(), body = lam(carCols[Math.floor(R() * carCols.length)]);
    const mk = (geo, m, px, py, pz) => { const o = new THREE.Mesh(geo, m); o.position.set(px, py, pz); g.add(o); return o; };
    mk(new THREE.BoxGeometry(1.8, 0.7, 4.2), body, 0, 0.75, 0);                 // body
    mk(new THREE.BoxGeometry(1.6, 0.6, 2.1), body, 0, 1.4, -0.25);              // cabin
    mk(new THREE.BoxGeometry(1.62, 0.46, 1.7), glass, 0, 1.42, -0.25);           // windows
    mk(new THREE.BoxGeometry(1.84, 0.18, 4.3), dark, 0, 0.42, 0);                // skirt
    mk(new THREE.BoxGeometry(1.7, 0.12, 0.1), chrome, 0, 0.62, 2.12);            // bumper
    for (const sx of [-0.6, 0.6]) { mk(new THREE.BoxGeometry(0.3, 0.14, 0.05), lightM, sx, 0.86, 2.11); mk(new THREE.BoxGeometry(0.3, 0.14, 0.05), tailM, sx, 0.86, -2.11); }
    for (const [wx, wz] of [[-0.86, 1.35], [0.86, 1.35], [-0.86, -1.35], [0.86, -1.35]]) mk(wheelGeo, dark, wx, 0.36, wz);
    return addProp(g, x, z, rot, 0.95, 2.15, 1.75, 'metal', 300, 2.6);
  };
  const ccols = [0xb4472e, 0x2f6a9a, 0x3c8a4a, 0xd19a2a, 0x7a7a80];
  const makeContainer = (x, z, rot, stackY = 0) => {
    const g = new THREE.Group(), m = lam(ccols[Math.floor(R() * ccols.length)]);
    const shell = new THREE.Mesh(new THREE.BoxGeometry(2.45, 2.6, 6.1), m); shell.position.y = 1.3 + stackY; g.add(shell);
    // corrugation ribs
    if (!q.potato) for (let i = -2.8; i <= 2.8; i += 0.35) for (const s of [-1, 1]) { const rib = new THREE.Mesh(new THREE.BoxGeometry(0.06, 2.4, 0.12), m); rib.position.set(s * 1.24, 1.3 + stackY, i); g.add(rib); }
    const end = new THREE.Mesh(new THREE.BoxGeometry(2.3, 2.45, 0.08), dark); end.position.set(0, 1.3 + stackY, 3.06); g.add(end);
    return addProp(g, x, z, rot, 1.25, 3.05, 2.6 + stackY, 'metal', 600, 3.4);
  };
  // cars parked along roads and near houses
  let made = 0;
  const maxCars = q.potato ? 12 : 26;
  for (const line of G.roads || []) {
    for (let k = 4; k < line.length - 4 && made < maxCars; k += 9 + Math.floor(R() * 14)) {
      const p = line[k], pn = line[k + 1], yaw = Math.atan2(pn.x - p.x, pn.z - p.z);
      const side = R() < 0.5 ? -1 : 1, x = p.x + Math.cos(yaw) * side * 4.4, z = p.z - Math.sin(yaw) * side * 4.4;
      if (R() < 0.55 && free(x, z, 2.6) && makeCar(x, z, yaw + (R() - 0.5) * 0.3)) made++;
    }
  }
  for (const b of G.buildings) if ((b.type === 'house' || b.type === 'brick') && R() < (q.potato ? 0.2 : 0.45)) {
    const p = b.front.clone().add(new V3((R() - 0.5) * 6, 0, (R() - 0.5) * 6));
    if (free(p.x, p.z, 2.6)) makeCar(p.x, p.z, R() * 6.28);
  }
  // container yards at the docks, warehouses and quarries
  for (const P of POIS) {
    if (P.style !== 'warehouse' && P.style !== 'quarry') continue;
    let n = 0;
    for (let t = 0; t < 40 && n < 7; t++) {
      const a = R() * 6.28, r = P.r * (0.4 + R() * 0.7), x = P.x + Math.cos(a) * r, z = P.z + Math.sin(a) * r;
      if (!free(x, z, 3.6)) continue;
      const rot = R() < 0.5 ? 0 : Math.PI / 2;
      if (!makeContainer(x, z, rot)) continue;
      n++;
      if (R() < 0.35) makeContainer(x, z, rot, 2.6); // stacked (the stack shares the footprint)
    }
  }
}
export function destroyProp(p) {
  if (!p.alive) return;
  p.alive = false; p.mesh.visible = false; p.col.dead = true;
  const i = G.colliders.indexOf(p.col); if (i >= 0) G.colliders.splice(i, 1);
}
export function resetProps() {
  for (const p of G.props) if (!p.alive) { p.alive = true; p.hp = p.maxHp; p.mesh.visible = true; p.col.dead = false; G.colliders.push(p.col); }
}

// ---------------------------------------------------------------- chests
function buildChests(scene) {
  const R = rng(31);
  const spots = [];
  for (const b of G.buildings) {
    if (R() < 0.85 && b.spots.length) spots.push(b.spots[Math.floor(R() * b.spots.length)].clone());   // inside
    if (b.storeys > 1 && R() < 0.5) { const up = b.spots.filter(p => p.y > b.y + 1); if (up.length) spots.push(up[Math.floor(R() * up.length)].clone()); }
  }
  spots.forEach(p => (p.inside = true));
  let tries = 0;
  while (spots.length < G.buildings.length + 14 && tries++ < 500) {
    const x = (R() * 2 - 1) * 340, z = (R() * 2 - 1) * 340;
    if (terrainHeight(x, z) > 2) spots.push(new V3(x, 0, z));
  }
  const bodyGeo = uvBox(1.1, 0.6, 0.65, 0.8);
  const bandGeo = new THREE.BoxGeometry(1.14, 0.12, 0.69);
  const bodyMat = new THREE.MeshLambertMaterial({ map: G.buildMats.planks.map, color: 0x9a6a3a });
  const bandMat = new THREE.MeshStandardMaterial({ color: 0xffc845, emissive: 0x8a5a00, emissiveIntensity: 0.9, metalness: 0.6, roughness: 0.35 });
  const glow = glowTexture();
  G.chests = spots.map((p, i) => {
    const y = p.inside ? p.y : terrainHeight(p.x, p.z);
    const g = new THREE.Group();
    const body = new THREE.Mesh(bodyGeo, bodyMat); body.position.y = 0.3; g.add(body);
    const band = new THREE.Mesh(bandGeo, bandMat); band.position.y = 0.5; g.add(band);
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow, color: 0xffcf5a, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0.8 }));
    s.scale.set(2.6, 2.6, 1); s.position.y = 0.5; g.add(s);
    g.position.set(p.x, y, p.z); g.rotation.y = R() * Math.PI * 2;
    scene.add(g);
    return { id: i, pos: new V3(p.x, y, p.z), group: g, band, glow: s, opened: false };
  });
}
let _glow;
export function glowTexture() {
  if (_glow) return _glow;
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d'); const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.35, 'rgba(255,255,255,0.35)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  _glow = new THREE.CanvasTexture(c); return _glow;
}

// ---------------------------------------------------------------- minimap image
function buildMapImage() {
  const N = 512, c = document.createElement('canvas'); c.width = c.height = N;
  const g = c.getContext('2d'); const img = g.createImageData(N, N);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const x = -WORLD.half + (i + 0.5) / N * WORLD.size, z = -WORLD.half + (j + 0.5) / N * WORLD.size;
    const h = terrainHeight(x, z), hs = terrainHeight(x - 2, z - 2);
    let r, gg, b;
    if (h < WORLD.water) { const dd = clamp(-h / 14, 0, 1); r = 40 - dd * 20; gg = 110 - dd * 40; b = 150 - dd * 30; }
    else if (h < 2.2) { r = 205; gg = 190; b = 140; }
    else if (h > 55) { r = 140; gg = 136; b = 128; }
    else { const t = h / 55; r = 78 + t * 40; gg = 128 + t * 10; b = 64 + t * 30; }
    const shade = clamp(1 + (h - hs) * 0.08, 0.7, 1.25);
    const k = (j * N + i) * 4;
    img.data[k] = r * shade; img.data[k + 1] = gg * shade; img.data[k + 2] = b * shade; img.data[k + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  // forests
  g.fillStyle = 'rgba(30,70,35,0.55)';
  for (const t of G.trees) { const i = (t.x + WORLD.half) / WORLD.size * N, j = (t.z + WORLD.half) / WORLD.size * N; g.fillRect(i - 1, j - 1, 2.5, 2.5); }
  g.strokeStyle = 'rgba(150,120,80,0.9)'; g.lineWidth = 2.2; g.lineCap = 'round';
  for (const line of G.roads || []) { g.beginPath(); line.forEach((p, k) => { const i = (p.x + WORLD.half) / WORLD.size * N, j = (p.z + WORLD.half) / WORLD.size * N; k ? g.lineTo(i, j) : g.moveTo(i, j); }); g.stroke(); }
  g.fillStyle = 'rgba(80,80,90,0.9)';
  for (const p of G.props || []) { const i = (p.x + WORLD.half) / WORLD.size * N, j = (p.z + WORLD.half) / WORLD.size * N; g.fillRect(i - 1, j - 1, 2, 2); }
  g.fillStyle = 'rgba(40,40,46,0.9)';
  for (const b of G.buildings) {
    const i = (b.x - b.W / 2 + WORLD.half) / WORLD.size * N, j = (b.z - b.D / 2 + WORLD.half) / WORLD.size * N;
    g.fillRect(i, j, b.W / WORLD.size * N, b.D / WORLD.size * N);
  }
  G.mapImage = c;
}

// ---------------------------------------------------------------- build entry
export function buildWorld(scene, q, rockGltf) {
  G.colliders = []; G.ramps = [];
  buildTerrain(scene, q);
  buildSky(scene, q);
  buildWater(scene);
  buildRoads(scene, q);
  buildTrees(scene, q);
  buildRocks(scene, q, rockGltf);
  buildBuildings(scene, q);
  buildProps(scene, q);
  buildGrass(scene, q);
  buildChests(scene);
  buildMapImage();
  buildGrid();
}

// ---------------------------------------------------------------- collider grid
// Colliders are bucketed into 12 m cells (padded by half a metre) so point and ray queries only test nearby boxes.
const GS = 12, GN = Math.ceil(WORLD.size / GS);
let CGRID = null, stamp = 1;
const cellOf = (v) => clamp(Math.floor((v + WORLD.half) / GS), 0, GN - 1);
export function gridAdd(c) {
  if (!CGRID) return;
  for (let i = cellOf(c.minX - 0.5); i <= cellOf(c.maxX + 0.5); i++) for (let j = cellOf(c.minZ - 0.5); j <= cellOf(c.maxZ + 0.5); j++) CGRID[j * GN + i].push(c);
}
export function gridRemove(c) {
  if (!CGRID) return;
  for (let i = cellOf(c.minX - 0.5); i <= cellOf(c.maxX + 0.5); i++) for (let j = cellOf(c.minZ - 0.5); j <= cellOf(c.maxZ + 0.5); j++) {
    const a = CGRID[j * GN + i], k = a.indexOf(c); if (k >= 0) a.splice(k, 1);
  }
}
function buildGrid() {
  CGRID = Array.from({ length: GN * GN }, () => []);
  for (const c of G.colliders) gridAdd(c);
}
const cellAt = (x, z) => CGRID ? CGRID[cellOf(z) * GN + cellOf(x)] : G.colliders;
// walk the grid cells a ray passes through, in order (2D DDA); visit(cell, tEnter) returns false to stop
function rayCells(o, d, maxT, visit) {
  let i = cellOf(o.x), j = cellOf(o.z);
  const si = d.x > 0 ? 1 : -1, sj = d.z > 0 ? 1 : -1;
  const bx = (i + (d.x > 0 ? 1 : 0)) * GS - WORLD.half, bz = (j + (d.z > 0 ? 1 : 0)) * GS - WORLD.half;
  let tx = Math.abs(d.x) > 1e-9 ? (bx - o.x) / d.x : Infinity, tz = Math.abs(d.z) > 1e-9 ? (bz - o.z) / d.z : Infinity;
  const dx = Math.abs(d.x) > 1e-9 ? GS / Math.abs(d.x) : Infinity, dz = Math.abs(d.z) > 1e-9 ? GS / Math.abs(d.z) : Infinity;
  let t = 0;
  for (let n = 0; n < 4 * GN && t <= maxT; n++) {
    if (visit(CGRID[j * GN + i], t) === false) return;
    if (tx < tz) { t = tx; tx += dx; i += si; } else { t = tz; tz += dz; j += sj; }
    if (i < 0 || j < 0 || i >= GN || j >= GN) return;
  }
}

// ---------------------------------------------------------------- queries
// Highest walkable surface at (x,z) that is no higher than feetY + step.
export function groundHeight(x, z, feetY, step = 0.6) {
  let g = terrainHeight(x, z);
  const lim = feetY + step;
  for (const c of cellAt(x, z)) {
    if (c.dead) continue;
    if (x > c.minX - 0.15 && x < c.maxX + 0.15 && z > c.minZ - 0.15 && z < c.maxZ + 0.15 && c.maxY <= lim && c.maxY > g) g = c.maxY;
  }
  for (const r of G.ramps) {
    if (r.dead) continue;
    if (x >= r.minX && x <= r.maxX && z >= r.minZ && z <= r.maxZ) {
      const h = rampHeight(r, x, z);
      if (h <= lim && h > g) g = h;
    }
  }
  return g;
}
export function rampHeight(r, x, z) {
  if (r.cone) return r.y0 + CONE_H * (1 - Math.max(Math.abs(x - r.cx), Math.abs(z - r.cz)) / (CELL / 2));
  const t = clamp(((x - r.cx) * r.dx + (z - r.cz) * r.dz) / CELL + 0.5, 0, 1);
  return r.y0 + t * LEVEL_H;
}

// Push a circle of radius rad at feet height y out of solid things. Mutates pos.
const _tl = [];
export function resolveCollisions(pos, rad, height = 1.8) {
  const y = pos.y;
  for (const c of cellAt(pos.x, pos.z)) {
    if (c.dead) continue;
    if (c.maxY <= y + 0.55 || c.minY >= y + height) continue;
    const cx = clamp(pos.x, c.minX, c.maxX), cz = clamp(pos.z, c.minZ, c.maxZ);
    let dx = pos.x - cx, dz = pos.z - cz; const d2 = dx * dx + dz * dz;
    if (d2 >= rad * rad) continue;
    if (d2 > 1e-8) { const d = Math.sqrt(d2); pos.x = cx + dx / d * rad; pos.z = cz + dz / d * rad; }
    else {
      const pen = [pos.x - c.minX, c.maxX - pos.x, pos.z - c.minZ, c.maxZ - pos.z]; const m = Math.min(...pen);
      if (m === pen[0]) pos.x = c.minX - rad; else if (m === pen[1]) pos.x = c.maxX + rad; else if (m === pen[2]) pos.z = c.minZ - rad; else pos.z = c.maxZ + rad;
    }
  }
  for (const t of nearbyTrees(pos.x, pos.z, _tl)) {
    const dx = pos.x - t.x, dz = pos.z - t.z, rr = rad + t.r, d2 = dx * dx + dz * dz;
    if (d2 < rr * rr && d2 > 1e-6) { const d = Math.sqrt(d2); pos.x = t.x + dx / d * rr; pos.z = t.z + dz / d * rr; }
  }
  for (const r of G.rocks) {
    if (Math.abs(pos.x - r.x) > r.r + 2 || Math.abs(pos.z - r.z) > r.r + 2) continue;
    if (y > r.y + r.r * 0.6) continue;
    const dx = pos.x - r.x, dz = pos.z - r.z, rr = rad + r.r * 0.8, d2 = dx * dx + dz * dz;
    if (d2 < rr * rr && d2 > 1e-6) { const d = Math.sqrt(d2); pos.x = r.x + dx / d * rr; pos.z = r.z + dz / d * rr; }
  }
  const lim = WORLD.half - 3;
  pos.x = clamp(pos.x, -lim, lim); pos.z = clamp(pos.z, -lim, lim);
}

// ---------------------------------------------------------------- raycast
function slabT(oo, dd, mn, mx, r) {
  if (Math.abs(dd) < 1e-9) return oo >= mn && oo <= mx;
  let t1 = (mn - oo) / dd, t2 = (mx - oo) / dd; if (t1 > t2) { const k = t1; t1 = t2; t2 = k; }
  if (t1 > r[0]) r[0] = t1; if (t2 < r[1]) r[1] = t2;
  return r[0] <= r[1];
}
const _r = [0, 0];
function rayAABB(o, d, c, maxT) {
  _r[0] = 0; _r[1] = maxT;
  if (!slabT(o.x, d.x, c.minX, c.maxX, _r) || !slabT(o.z, d.z, c.minZ, c.maxZ, _r) || !slabT(o.y, d.y, c.minY, c.maxY, _r)) return null;
  return _r[0];
}
function rayTerrain(o, d, maxT) {
  const step = 1.5; let prev = 0;
  if (o.y < terrainHeight(o.x, o.z)) return 0;
  for (let t = step; t <= maxT + step; t += step) {
    const tt = Math.min(t, maxT);
    const y = o.y + d.y * tt;
    if (y < terrainHeight(o.x + d.x * tt, o.z + d.z * tt)) {
      let a = prev, b = tt;
      for (let i = 0; i < 8; i++) { const m = (a + b) / 2; if (o.y + d.y * m < terrainHeight(o.x + d.x * m, o.z + d.z * m)) b = m; else a = m; }
      return b;
    }
    if (o.y + d.y * tt > 160 && d.y > 0) return Infinity;
    prev = tt;
    if (tt === maxT) break;
  }
  return Infinity;
}
// closest approach between ray and vertical segment; returns t along ray or null
function rayCapsule(o, d, px, y0, y1, pz, rad, maxT) {
  // sample-based closest point: solve in 2D first
  const ox = o.x - px, oz = o.z - pz;
  const a = d.x * d.x + d.z * d.z, b = 2 * (ox * d.x + oz * d.z), c = ox * ox + oz * oz - rad * rad;
  if (a < 1e-8) { if (c > 0) return null; const t = (o.y > y1 ? o.y - y1 : y0 - o.y) / Math.abs(d.y); return t >= 0 && t < maxT ? t : null; }
  const disc = b * b - 4 * a * c; if (disc < 0) return null;
  const s = Math.sqrt(disc); const t1 = (-b - s) / (2 * a), t2 = (-b + s) / (2 * a);
  for (const t of [t1, t2]) {
    if (t < 0 || t > maxT) continue;
    const y = o.y + d.y * t; if (y >= y0 && y <= y1) return t;
  }
  return null;
}
// Returns {dist, point, type, ref, head}. chars: [{pos, alive, ref}] to test.
export function raycast(o, d, maxDist, chars = [], opts = {}) {
  let best = { dist: maxDist, type: 'none', ref: null };
  const td = rayTerrain(o, d, maxDist); if (td < best.dist) best = { dist: td, type: 'terrain' };
  if (CGRID) {
    const s = ++stamp;
    rayCells(o, d, best.dist, (cell, tEnter) => {
      if (tEnter > best.dist) return false;
      for (const c of cell) {
        if (c.dead || c._s === s) continue; c._s = s;
        const t = rayAABB(o, d, c, best.dist); if (t !== null && t < best.dist) best = { dist: t, type: c.kind, ref: c.ref || c };
      }
    });
  } else for (const c of G.colliders) {
    if (c.dead) continue;
    const t = rayAABB(o, d, c, best.dist); if (t !== null && t < best.dist) best = { dist: t, type: c.kind, ref: c.ref || c };
  }
  for (const r of G.ramps) {
    if (r.dead) continue;
    if (r.cone) { // march through the cone's bounding box until the ray dips under the pyramid surface
      const box = { minX: r.minX, maxX: r.maxX, minY: r.y0, maxY: r.y0 + CONE_H, minZ: r.minZ, maxZ: r.maxZ };
      const t0 = rayAABB(o, d, box, best.dist);
      if (t0 === null) continue;
      for (let k = 0; k <= 24; k++) {
        const t = t0 + k * 0.12; if (t >= best.dist) break;
        const x = o.x + d.x * t, y = o.y + d.y * t, z = o.z + d.z * t;
        if (x < r.minX || x > r.maxX || z < r.minZ || z > r.maxZ) continue;
        if (y <= rampHeight(r, x, z) + 0.05) { best = { dist: t, type: 'piece', ref: r.piece }; break; }
      }
      continue;
    }
    const k = LEVEL_H / CELL;
    const denom = d.y - k * (d.x * r.dx + d.z * r.dz);
    if (Math.abs(denom) < 1e-6) continue;
    const t = (r.y0 + k * ((o.x - r.cx) * r.dx + (o.z - r.cz) * r.dz + CELL / 2) - o.y) / denom;
    if (t < 0 || t >= best.dist) continue;
    const x = o.x + d.x * t, z = o.z + d.z * t;
    if (x >= r.minX && x <= r.maxX && z >= r.minZ && z <= r.maxZ) best = r.piece ? { dist: t, type: 'piece', ref: r.piece } : { dist: t, type: 'building', ref: r.building };
  }
  if (!opts.noTrees) {
    for (const t of G.trees) {
      if (!t.alive) continue;
      const dx = t.x - o.x, dz = t.z - o.z; if (dx * dx + dz * dz > (best.dist + 3) * (best.dist + 3)) continue;
      const hit = rayCapsule(o, d, t.x, t.y - 1, t.y + t.h * 0.75, t.z, t.r + 0.1, best.dist);
      if (hit !== null && hit < best.dist) best = { dist: hit, type: 'tree', ref: t };
    }
  }
  for (const r of G.rocks) {
    const ox = o.x - r.x, oy = o.y - r.y, oz = o.z - r.z, rr = r.r * 0.8;
    const b = ox * d.x + oy * d.y + oz * d.z, c = ox * ox + oy * oy + oz * oz - rr * rr, disc = b * b - c;
    if (disc < 0) continue; const t = -b - Math.sqrt(disc);
    if (t > 0 && t < best.dist) best = { dist: t, type: 'rock', ref: r };
  }
  for (const ch of chars) {
    if (!ch.alive) continue;
    const p = ch.pos;
    const body = rayCapsule(o, d, p.x, p.y + 0.1, p.y + 1.45, p.z, 0.42, best.dist);
    const head = rayCapsule(o, d, p.x, p.y + 1.45, p.y + 1.85, p.z, 0.26, best.dist);
    if (head !== null && (body === null || head <= body) && head < best.dist) best = { dist: head, type: 'char', ref: ch, head: true };
    else if (body !== null && body < best.dist) best = { dist: body, type: 'char', ref: ch, head: false };
  }
  best.point = o.clone().addScaledVector(d, Math.min(best.dist, maxDist));
  return best;
}
