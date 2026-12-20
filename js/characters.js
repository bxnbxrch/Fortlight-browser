// Animated character models and procedural weapon models.
// Characters are Quaternius "Ultimate Modular" outfits (CC0): every outfit shares one skeleton and animation set
// (Idle, Idle_Gun, Walk, Run, Run_Back/Left/Right, Run_Shoot, Roll, Death...). Falls back to the three.js soldier.
import * as THREE from 'three';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { G, RARITY, CONSUMABLES } from './config.js';

// Quaternius outfits face +Z; our yaw convention looks down -Z, so turn them around.
export let MODEL_YAW_OFFSET = Math.PI;

// outfits: [{ key, name, scene, clips }]
export const OUTFITS = [];
export function setCharacterSources(list, fallback) {
  OUTFITS.length = 0;
  for (const { key, name, gltf } of list) {
    if (!gltf) continue;
    const clips = {};
    for (const c of gltf.animations) clips[c.name.split('|').pop()] = c;
    // The outfits ship half-metallic, which reads almost black without reflections: make them matte cloth/skin,
    // and use the cheaper Lambert material on the non-PBR presets.
    const conv = new Map();
    gltf.scene.traverse(m => {
      if (!m.isMesh) return;
      const fix = (x) => {
        if (conv.has(x)) return conv.get(x);
        let y;
        if (G.q && G.q.pbr) { y = x; y.metalness = 0; y.roughness = /Eye/.test(x.name) ? 0.3 : 0.75; }
        else y = new THREE.MeshLambertMaterial({ color: x.color, name: x.name });
        conv.set(x, y); return y;
      };
      m.material = Array.isArray(m.material) ? m.material.map(fix) : fix(m.material);
    });
    splitClips(clips);
    OUTFITS.push({ key, name, scene: gltf.scene, clips });
  }
  if (!OUTFITS.length && fallback) { // the three.js soldier already faces -Z
    const clips = {}; for (const c of fallback.animations) clips[c.name] = c;
    splitClips(clips);
    OUTFITS.push({ key: 'soldier', name: 'Soldier', scene: fallback.scene, clips });
    MODEL_YAW_OFFSET = 0;
  }
}
export const outfitIndex = (key) => Math.max(0, OUTFITS.findIndex(o => o.key === key));

function fallbackBody(color) {
  const g = new THREE.Group();
  const m = new THREE.MeshLambertMaterial({ color });
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.32, 0.9, 4, 8), m); body.position.y = 0.95; g.add(body);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.2, 12, 10), new THREE.MeshLambertMaterial({ color: 0xe0b89a })); head.position.y = 1.68; g.add(head);
  return g;
}

// Bones from the torso up play the "upper" layer; hips and legs play the "lower" layer. Splitting lets a character
// run or strafe with its legs while the upper body aims, shoots, reloads or swings.
const UPPER_BONE = /^(Torso|Chest|Neck|Head|Shoulder|UpperArm|LowerArm|Wrist|Index|Middle|Ring|Pinky|Thumb)|mixamorig(Spine1|Spine2|Neck|Head|.*Shoulder|.*Arm|.*Hand)/;
function splitClips(clips) {
  for (const name of Object.keys(clips)) {
    const c = clips[name];
    const isUp = (t) => UPPER_BONE.test(t.name.split('.')[0]);
    clips[name + '@U'] = new THREE.AnimationClip(name + '@U', c.duration, c.tracks.filter(isUp));
    clips[name + '@L'] = new THREE.AnimationClip(name + '@L', c.duration, c.tracks.filter(t => !isUp(t)));
  }
}

const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _axis = new THREE.Vector3(), _m = new THREE.Matrix4();
export class CharacterModel {
  // outfit: index into OUTFITS (wraps), tint: optional colour multiply (used only when there is a single outfit)
  constructor(scene, { tint = null, shadows = false, outfit = 0 } = {}) {
    this.root = new THREE.Group();
    this.actions = {}; this.dead = false;
    this.lower = { name: null, action: null }; this.upper = { name: null, action: null };
    this.upperBase = null;     // persistent upper-body pose (null = follow the legs)
    this.shot = null;          // one-shot upper-body clip { name, until }
    this.t = 0; this.current = null; this.emote = null;
    const o = OUTFITS.length ? OUTFITS[((outfit % OUTFITS.length) + OUTFITS.length) % OUTFITS.length] : null;
    this.outfit = o ? o.key : null;
    if (o) {
      this.model = SkeletonUtils.clone(o.scene);
      const tintIt = tint && OUTFITS.length === 1;
      this.model.traverse(m => {
        if (m.isMesh) {
          m.castShadow = shadows; m.frustumCulled = false; // skinned bounds don't follow the animation
          if (tintIt) { m.material = m.material.clone(); m.material.color = new THREE.Color(tint); }
        }
      });
      this.mixer = new THREE.AnimationMixer(this.model);
      for (const name in o.clips) this.actions[name] = this.mixer.clipAction(o.clips[name]);
      for (const n of ['Death@L', 'Death@U']) if (this.actions[n]) { this.actions[n].setLoop(THREE.LoopOnce, 1); this.actions[n].clampWhenFinished = true; }
      this.hand = this.model.getObjectByName('WristR') || this.model.getObjectByName('mixamorigRightHand');
      this.torso = this.model.getObjectByName('Torso') || this.model.getObjectByName('mixamorigSpine1');
      this.chest = this.model.getObjectByName('Chest') || this.model.getObjectByName('mixamorigSpine2');
      this.play('Idle');
    } else {
      this.model = fallbackBody(tint || 0x4a6a8a);
    }
    this.model.rotation.y = MODEL_YAW_OFFSET;
    // tilt pivots around the hips for skydiving / falling over
    this.tilt = new THREE.Group(); this.tilt.position.y = 1.0; this.model.position.y = -1.0;
    this.tilt.add(this.model);
    this.root.add(this.tilt);
    this.gun = null; this.gunKey = null;
    scene.add(this.root);
    this._v = new THREE.Vector3();
    this.calibrateMelee();
  }
  get armed() { return !!this.gunKey && !this.gunKey.startsWith('pickaxe'); }
  has(name) { return !!this.actions[name + '@L']; }
  resolve(name) {
    if (name === 'Run_Shoot' && !this.armed) return 'Run';
    if (!this.has(name)) return name.startsWith('Run') ? 'Run' : name.startsWith('Walk') ? 'Walk' : 'Idle';
    return name;
  }
  // cross-fade one layer to clip `name` (a base clip name; the layer suffix is added here)
  fadeLayer(layer, name, suffix, timeScale, fade, restart = false) {
    const a = this.actions[name + suffix]; if (!a) return;
    a.timeScale = timeScale;
    if (layer.name === name && !restart) return;
    const prev = layer.action;
    a.reset().setEffectiveWeight(1).play();
    if (prev && prev !== a) prev.crossFadeTo(a, fade, false);
    layer.name = name; layer.action = a;
  }
  // legs (and, unless overridden, the upper body too) play this locomotion clip
  play(name, timeScale = 1, fade = 0.2) {
    if (this.dead || !this.mixer) return;
    if (this.emote) { if (name === 'Idle') return; this.emote = null; }
    name = this.resolve(name);
    this.fadeLayer(this.lower, name, '@L', timeScale, fade);
    this.current = name;
    this.lowerScale = timeScale;
  }
  // persistent upper-body pose: e.g. 'Idle_Gun' (carry), 'Idle_Gun_Pointing' (aim), 'Interact' (reload / heal), null = follow legs
  setUpper(name) { this.upperBase = name && this.has(name) ? name : null; }
  // one-shot upper-body action (shoot, swing, flinch); `len` seconds, or the clip length at this speed
  fire(name, timeScale = 1, len = 0, priority = 1) {
    if (this.dead || !this.has(name)) return;
    if (this.emote) this.stopEmote();
    if (this.shot && this.shot.until > this.t && this.shot.priority > priority) return;
    const dur = len || this.actions[name + '@U']._clip.duration / timeScale;
    this.shot = { name, until: this.t + dur, priority };
    this.fadeLayer(this.upper, name, '@U', timeScale, 0.06, true);
  }
  // full-body emote that plays until the character moves or acts
  playEmote(name) {
    if (this.dead || !this.has(name)) return;
    this.emote = name; this.shot = null;
    this.fadeLayer(this.lower, name, '@L', 1, 0.3, true); this.fadeLayer(this.upper, name, '@U', 1, 0.3, true);
    this.current = name;
  }
  stopEmote() { if (this.emote) { this.emote = null; this.lower.name = null; this.play('Idle'); } }
  updateUpper() {
    if (this.dead || this.emote || !this.mixer) return;
    if (this.shot && this.shot.until > this.t) return;
    this.shot = null;
    const want = this.upperBase || this.lower.name;
    if (!want) return;
    if (want === this.lower.name) {
      this.fadeLayer(this.upper, want, '@U', this.lowerScale || 1, 0.18);
      // keep arms in step with the legs when both play the same clip
      if (this.upper.action && this.lower.action && Math.abs(this.upper.action.time - this.lower.action.time) > 0.05) this.upper.action.time = this.lower.action.time;
    } else this.fadeLayer(this.upper, want, '@U', 1, 0.15);
  }
  // death: the Death clip on both layers if there is one, otherwise tip over. Returns true while it should keep animating.
  die(deathT) {
    if (this.has('Death')) {
      if (!this.dead) { this.emote = null; this.shot = null; this.fadeLayer(this.lower, 'Death', '@L', 1, 0.15, true); this.fadeLayer(this.upper, 'Death', '@U', 1, 0.15, true); this.current = 'Death'; this.dead = true; }
      this.tilt.rotation.x = 0;
      return true;
    }
    this.dead = true;
    this.tilt.rotation.x = Math.min(1.45, deathT * 4);
    return false;
  }
  revive() {
    if (!this.dead) return;
    this.dead = false; this.shot = null; this.emote = null;
    if (this.mixer) { this.mixer.stopAllAction(); this.lower = { name: null, action: null }; this.upper = { name: null, action: null }; }
    this.tilt.rotation.x = 0; this.play('Idle', 1, 0);
  }
  // Work out how the pickaxe sits in the hand: pose the sword idle, then find the rotation that makes the handle
  // point up and forward. During swings the pickaxe then follows the hand bone exactly.
  calibrateMelee() {
    if (!this.hand || !this.has('Idle_Sword')) return;
    const a = this.actions['Idle_Sword@U'], b = this.actions['Idle_Sword@L'];
    a.reset().play(); b.reset().play(); a.setEffectiveWeight(1); b.setEffectiveWeight(1);
    const saveL = this.lower.action, saveU = this.upper.action;
    if (saveL) saveL.stop(); if (saveU) saveU.stop();
    this.mixer.update(0);
    this.root.updateMatrixWorld(true);
    const handQ = this.hand.getWorldQuaternion(new THREE.Quaternion());
    const rootQ = this.root.getWorldQuaternion(new THREE.Quaternion());
    const local = rootQ.invert().multiply(handQ);                                   // hand in root space
    const want = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.55, 0, 0));  // handle up, head tipped forward
    this.meleeOffset = local.invert().multiply(want);
    a.stop(); b.stop();
    this.lower = { name: null, action: null }; this.upper = { name: null, action: null };
    this.play('Idle', 1, 0);
  }
  setWeapon(key, rarity = 0) {
    const id = key ? key + ':' + rarity : null;
    if (id === this.gunKey) return;
    if (this.gun) { this.root.remove(this.gun); }
    this.gun = key ? makeWeaponModel(key, rarity) : null;
    this.gunKey = id;
    if (this.gun) this.root.add(this.gun);
  }
  // yaw = facing, aimPitch = where the character looks (bends the spine when armed), kick = recoil 0..1
  update(dt, pos, yaw, aimPitch = 0, animate = true, kick = 0) {
    this.root.position.copy(pos);
    this.root.rotation.y = yaw;
    if (this.mixer && animate) {
      this.t += dt;
      this.updateUpper();
      // undo last frame's spine bend first: clips that don't key these bones would otherwise let it pile up
      if (this.bent) { for (const [bone, q] of this.bent) bone.quaternion.copy(q); this.bent = null; }
      this.mixer.update(dt);
      // bend the spine to look up and down (split across torso and chest), in character space
      if (this.torso && !this.dead && !this.emote) {
        const bend = clampN(aimPitch, -1.1, 1.1) * (this.armed || this.upperBase ? 1 : 0.5);
        this.root.updateMatrixWorld(true);
        _axis.set(1, 0, 0).applyQuaternion(this.root.quaternion);              // character's right, in world space
        this.bent = [];
        for (const bone of [this.torso, this.chest]) {
          if (!bone) continue;
          this.bent.push([bone, bone.quaternion.clone()]);
          bone.parent.getWorldQuaternion(_q2);
          _q.setFromAxisAngle(_axis, bend * 0.5);
          // local' = parentWorld^-1 * Q * parentWorld * local
          bone.quaternion.premultiply(_q2.clone().invert().multiply(_q).multiply(_q2));
          bone.updateMatrixWorld(true);
        }
      }
    }
    if (this.gun) {
      if (this.hand) {
        this.root.updateMatrixWorld(true);
        this.hand.getWorldPosition(this._v);
        this.root.worldToLocal(this._v);
        this.gun.position.copy(this._v);
      } else this.gun.position.set(0.3, 1.25, -0.2);
      if (this.gun.userData.melee && this.hand && this.meleeOffset) {
        // pickaxe follows the hand bone so swings and runs move it naturally
        this.hand.getWorldQuaternion(_q); this.root.getWorldQuaternion(_q2);
        this.gun.quaternion.copy(_q2.invert().multiply(_q).multiply(this.meleeOffset));
      } else {
        // guns stay pointed where the character aims, with a little kick back
        this.gun.rotation.set(aimPitch + kick * 0.25, 0, 0);
        if (kick) this.gun.position.addScaledVector(new THREE.Vector3(0, Math.sin(aimPitch), Math.cos(aimPitch)), kick * 0.08);
      }
    }
  }
  muzzleWorld(out) {
    if (this.gun && this.gun.userData.muzzle) return this.gun.userData.muzzle.getWorldPosition(out);
    return out.copy(this.root.position).add(new THREE.Vector3(0, 1.4, 0));
  }
  dispose(scene) { scene.remove(this.root); }
}
const clampN = (v, a, b) => Math.max(a, Math.min(b, v));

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
  if (item.kind === 'mat') {
    const c = { wood: 0x9a6a3a, stone: 0x9a9088, metal: 0xc0c8d0 }[item.mat];
    for (let i = 0; i < 3; i++) box(g, 0.34, 0.08, 0.2, 0, 0.05 + i * 0.09, 0, mat(c, { metalness: item.mat === 'metal' ? 0.7 : 0.05, roughness: item.mat === 'metal' ? 0.35 : 0.85 })).rotation.y = i * 0.4;
    return g;
  }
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
