// Animated character models (Mixamo-rigged soldier) and procedural weapon models.
import * as THREE from 'three';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { G, RARITY, CONSUMABLES } from './config.js';

// The soldier model already faces -Z, which matches our yaw convention (-sin yaw, 0, -cos yaw).
export const MODEL_YAW_OFFSET = 0;

let base = null, clips = {}, modelScale = 1, modelLift = 0;
export function setCharacterSource(gltf) {
  base = gltf ? gltf.scene : null;
  if (gltf) for (const c of gltf.animations) clips[c.name] = c;
  // The soldier is authored at ~1.75 m with its origin at the feet, so no rescale is needed.
  modelScale = 1; modelLift = 0;
}

function fallbackBody(color) {
  const g = new THREE.Group();
  const m = new THREE.MeshLambertMaterial({ color });
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.32, 0.9, 4, 8), m); body.position.y = 0.95; g.add(body);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.2, 12, 10), new THREE.MeshLambertMaterial({ color: 0xe0b89a })); head.position.y = 1.68; g.add(head);
  return g;
}

export class CharacterModel {
  constructor(scene, { tint = null, shadows = false } = {}) {
    this.root = new THREE.Group();
    this.actions = {}; this.current = null;
    if (base) {
      this.model = SkeletonUtils.clone(base);
      this.model.scale.setScalar(modelScale);
      this.model.traverse(o => {
        if (o.isMesh) {
          o.castShadow = shadows;
          if (tint) { o.material = o.material.clone(); o.material.color = new THREE.Color(tint); }
        }
      });
      this.mixer = new THREE.AnimationMixer(this.model);
      for (const name in clips) this.actions[name] = this.mixer.clipAction(clips[name]);
      this.hand = this.model.getObjectByName('mixamorigRightHand');
      this.play('Idle');
    } else {
      this.model = fallbackBody(tint || 0x4a6a8a);
    }
    this.model.rotation.y = MODEL_YAW_OFFSET;
    // tilt pivots around the hips for skydiving / falling over
    this.tilt = new THREE.Group(); this.tilt.position.y = 1.0; this.model.position.y = -1.0 + (base ? modelLift : 0);
    this.tilt.add(this.model);
    this.root.add(this.tilt);
    this.gun = null; this.gunKey = null;
    scene.add(this.root);
    this._v = new THREE.Vector3();
  }
  play(name, timeScale = 1, fade = 0.2) {
    const a = this.actions[name];
    if (!a) return;
    a.timeScale = timeScale;
    if (this.current === name) return;
    const prev = this.actions[this.current];
    a.reset().setEffectiveWeight(1).play();
    if (prev) prev.crossFadeTo(a, fade, false);
    this.current = name;
  }
  setWeapon(key, rarity = 0) {
    const id = key ? key + ':' + rarity : null;
    if (id === this.gunKey) return;
    if (this.gun) { this.root.remove(this.gun); }
    this.gun = key ? makeWeaponModel(key, rarity) : null;
    this.gunKey = id;
    if (this.gun) this.root.add(this.gun);
  }
  // yaw = facing, aimPitch = weapon pitch
  update(dt, pos, yaw, aimPitch = 0, animate = true) {
    this.root.position.copy(pos);
    this.root.rotation.y = yaw;
    if (this.mixer && animate) this.mixer.update(dt);
    if (this.gun) {
      // keep the weapon in the right hand but always pointed where the character aims
      if (this.hand) {
        this.root.updateMatrixWorld(true);
        this.hand.getWorldPosition(this._v);
        this.root.worldToLocal(this._v);
        this.gun.position.copy(this._v);
      } else this.gun.position.set(0.3, 1.25, -0.2);
      this.gun.rotation.set(aimPitch, 0, 0);
    }
  }
  muzzleWorld(out) {
    if (this.gun && this.gun.userData.muzzle) return this.gun.userData.muzzle.getWorldPosition(out);
    return out.copy(this.root.position).add(new THREE.Vector3(0, 1.4, 0));
  }
  dispose(scene) { scene.remove(this.root); }
}

// ---------------------------------------------------------------- weapon models
const matCache = {};
const mat = (color, opts = {}) => {
  const k = color + JSON.stringify(opts);
  return matCache[k] || (matCache[k] = new THREE.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0.4, ...opts }));
};
function box(g, w, h, d, x, y, z, m) { const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); b.position.set(x, y, z); g.add(b); return b; }
function cyl(g, r, len, x, y, z, m) { const c = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 10), m); c.rotation.x = Math.PI / 2; c.position.set(x, y, z); g.add(c); return c; }

export function makeWeaponModel(key, rarity = 0) {
  const g = new THREE.Group();
  const dark = mat(0x2a2d31), mid = mat(0x4a4f55), wood = mat(0x6b4a2e, { metalness: 0.05, roughness: 0.8 });
  const accent = mat(new THREE.Color(RARITY[rarity].color).getHex(), { emissive: new THREE.Color(RARITY[rarity].color).multiplyScalar(0.35).getHex() });
  let muzzleZ = -0.5;
  if (key === 'pickaxe') {
    const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.03, 0.85, 8), wood);
    handle.position.set(0, 0.25, 0); g.add(handle);
    const head = new THREE.Mesh(new THREE.TorusGeometry(0.22, 0.035, 6, 14, Math.PI * 0.8), mat(0x9aa3ab, { metalness: 0.8, roughness: 0.3 }));
    head.position.set(0, 0.62, 0); head.rotation.z = Math.PI * 0.1; g.add(head);
    box(g, 0.05, 0.08, 0.05, 0, 0.62, 0, accent);
    g.rotation.order = 'YXZ';
    g.userData.melee = true;
    return g;
  }
  if (key === 'pistol') {
    box(g, 0.05, 0.09, 0.24, 0, 0.03, -0.08, dark); box(g, 0.045, 0.14, 0.06, 0, -0.06, 0.01, mid); box(g, 0.052, 0.02, 0.2, 0, 0.085, -0.08, accent); muzzleZ = -0.22;
  } else if (key === 'smg') {
    box(g, 0.06, 0.1, 0.42, 0, 0.02, -0.12, dark); box(g, 0.04, 0.2, 0.05, 0, -0.1, -0.15, mid); box(g, 0.045, 0.12, 0.05, 0, -0.06, 0.03, mid);
    cyl(g, 0.018, 0.14, 0, 0.04, -0.39, mid); box(g, 0.062, 0.025, 0.3, 0, 0.08, -0.1, accent); muzzleZ = -0.46;
  } else if (key === 'ar') {
    box(g, 0.065, 0.11, 0.55, 0, 0.02, -0.18, dark); box(g, 0.05, 0.1, 0.26, 0, 0.0, 0.2, mid); box(g, 0.045, 0.18, 0.06, 0, -0.11, -0.2, mid);
    box(g, 0.045, 0.12, 0.05, 0, -0.07, 0.0, mid); cyl(g, 0.02, 0.3, 0, 0.04, -0.6, dark); box(g, 0.03, 0.05, 0.12, 0, 0.1, -0.1, mid);
    box(g, 0.067, 0.025, 0.4, 0, 0.083, -0.2, accent); muzzleZ = -0.76;
  } else if (key === 'shotgun') {
    box(g, 0.07, 0.1, 0.5, 0, 0.02, -0.15, dark); box(g, 0.055, 0.1, 0.3, 0, -0.02, 0.24, wood); cyl(g, 0.03, 0.55, 0, 0.04, -0.55, mid);
    box(g, 0.07, 0.07, 0.22, 0, -0.04, -0.5, wood); box(g, 0.072, 0.02, 0.3, 0, 0.078, -0.12, accent); muzzleZ = -0.84;
  } else if (key === 'sniper') {
    box(g, 0.065, 0.1, 0.6, 0, 0.02, -0.15, dark); box(g, 0.05, 0.12, 0.32, 0, -0.01, 0.3, wood); cyl(g, 0.02, 0.6, 0, 0.04, -0.75, dark);
    cyl(g, 0.035, 0.3, 0, 0.14, -0.15, mid); box(g, 0.045, 0.14, 0.05, 0, -0.08, -0.05, mid); box(g, 0.067, 0.02, 0.35, 0, 0.073, -0.2, accent); muzzleZ = -1.05;
  }
  const m = new THREE.Object3D(); m.position.set(0, 0.04, muzzleZ); g.add(m);
  g.userData.muzzle = m;
  g.rotation.order = 'YXZ';
  return g;
}

export function makeItemModel(item) {
  if (item.kind === 'weapon') return makeWeaponModel(item.key, item.rarity);
  const g = new THREE.Group();
  if (item.kind === 'ammo') {
    const c = { light: 0xd9c36b, medium: 0x8fbf6b, heavy: 0x6b8fbf, shells: 0xd9734a }[item.type];
    box(g, 0.32, 0.2, 0.22, 0, 0.1, 0, mat(0x3c4a3a, { metalness: 0.2 }));
    box(g, 0.33, 0.05, 0.23, 0, 0.16, 0, mat(c, { emissive: c, emissiveIntensity: 0.3 }));
    return g;
  }
  const c = new THREE.Color(CONSUMABLES[item.key].color).getHex();
  if (item.key === 'shieldS' || item.key === 'shieldL') {
    const s = item.key === 'shieldL' ? 1.4 : 1;
    const bottle = new THREE.Mesh(new THREE.SphereGeometry(0.11 * s, 14, 10), mat(c, { emissive: c, emissiveIntensity: 0.6, transparent: true, opacity: 0.85, roughness: 0.1 }));
    bottle.position.y = 0.12 * s; g.add(bottle);
    cyl(g, 0.03 * s, 0.1 * s, 0, 0.24 * s, 0, mat(0xdddddd)).rotation.x = 0;
  } else if (item.key === 'medkit') {
    box(g, 0.36, 0.22, 0.26, 0, 0.11, 0, mat(0xf2f2f2, { metalness: 0.1 }));
    box(g, 0.1, 0.23, 0.04, 0, 0.11, 0.12, mat(0xe23b3b)); box(g, 0.04, 0.23, 0.1, 0, 0.11, 0.12, mat(0xe23b3b));
  } else {
    const roll = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.14, 12), mat(0xf4f0e6, { metalness: 0 }));
    roll.position.y = 0.08; roll.rotation.z = Math.PI / 2; g.add(roll);
  }
  return g;
}
