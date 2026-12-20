// Shared constants, tuning tables and the global game-state object.
export const G = {};

export const WORLD = { size: 800, half: 400, water: 0 };
export const CELL = 4;        // build grid cell size (m)
export const LEVEL_H = 3.5;   // build grid level height (m)
export const PLAYER_R = 0.4;  // character collision radius
export const CONE_H = 1.6;    // height of a cone build piece (m)

export const QUALITY = {
  // Low: for weak laptops and phones. Lower render resolution, coarser terrain, fewer objects, no shadows/clouds.
  low:    { label: 'Low', potato: true,    pixelRatio: 0.7, aa: false, shadows: false, shadowSize: 0,    terrainSeg: 128, trees: 380,  rocks: 16, view: 230, bots: 12, clouds: 0, rockKeep: 0.07 },
  medium: { label: 'Medium', pixelRatio: 1,   aa: false, shadows: true,  shadowSize: 1024, terrainSeg: 200, trees: 850,  rocks: 42, view: 340, bots: 20, clouds: 14 },
  high:   { label: 'High',   pixelRatio: Math.min(window.devicePixelRatio || 1, 1.5), aa: true, shadows: true, shadowSize: 2048, terrainSeg: 256, trees: 1300, rocks: 64, view: 480, bots: 24, clouds: 20, pbr: true },
  // Ultra: native resolution up to 4K, 2K PBR textures, reflective water, AO + bloom + SMAA. For high-end GPUs.
  ultra:  { label: 'Ultra',  pixelRatio: Math.min(window.devicePixelRatio || 1, 2), aa: false, shadows: true, shadowSize: 4096, shadowBox: 70, terrainSeg: 384, trees: 2200, rocks: 110, view: 900, bots: 24, clouds: 28,
            pbr: true, texRes: '2k', reflections: true, post: true, rockKeep: 0.6, bladeGrass: true },
};

// Poly Haven assets are CC0. Characters are Quaternius "Ultimate Modular" outfits (CC0), served by Poly Pizza.
// The three.js example soldier is only a fallback if none of them load.
const PP = 'https://static.poly.pizza/';
export const CHARACTERS = [
  { key: 'adventurer', name: 'Adventurer', url: PP + '69689495-028d-4b81-8678-792338a5693e.glb' },
  { key: 'hoodie',     name: 'Hoodie',     url: PP + 'bcd66ec5-5e81-4901-a222-47abc875fe2a.glb' },
  { key: 'punk',       name: 'Punk',       url: PP + 'e56f23b5-3270-406f-8924-f77cad980c43.glb' },
  { key: 'swat',       name: 'Tactical',   url: PP + '713f6535-f4f3-4367-a4c6-ced126ae0936.glb' },
  { key: 'scout',      name: 'Scout',      url: PP + 'ba7a1955-ea51-4cb9-a561-188bdef0a6c7.glb' },
  { key: 'casual',     name: 'Casual',     url: PP + '90a9e2d4-053f-42f1-99a2-8f5e1180ea7f.glb' },
  { key: 'worker',     name: 'Worker',     url: PP + '3a5f3056-ffe6-42eb-bd52-122afcbd22b2.glb' },
  { key: 'business',   name: 'Business',   url: PP + 'e599abbe-7d73-488c-9d7e-3ead281e705c.glb' },
];
const PH = 'https://dl.polyhaven.org/file/ph-assets/Textures/jpg/';
const ph = (n) => `${PH}1k/${n}/${n}_diff_1k.jpg`;
// Poly Haven texture names behind each material key (used for higher-res color and normal maps)
export const PH_NAMES = { grass: 'leafy_grass', rock: 'rocky_terrain_02', sand: 'coast_sand_01', bark: 'bark_brown_02', planks: 'wood_planks', build: 'brown_planks_05',
  brick: 'red_brick_03', plaster: 'plastered_wall', roof: 'roof_tiles', concrete: 'concrete_wall_004', metal: 'metal_plate' };
export const phUrl = (key, kind, res) => `${PH}${res}/${PH_NAMES[key]}/${PH_NAMES[key]}_${kind}_${res}.jpg`;
export const ASSETS = {
  soldier: 'https://threejs.org/examples/models/gltf/Soldier.glb',
  rock: 'https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_09/rock_09_1k.gltf',
  tex: {
    grass: ph('leafy_grass'),
    rock: ph('rocky_terrain_02'),
    sand: ph('coast_sand_01'),
    bark: ph('bark_brown_02'),
    planks: ph('wood_planks'),
    build: ph('brown_planks_05'),
    brick: ph('red_brick_03'),
    plaster: ph('plastered_wall'),
    roof: ph('roof_tiles'),
    concrete: ph('concrete_wall_004'),
    metal: ph('metal_plate'),
    water: 'https://threejs.org/examples/textures/waternormals.jpg',
  },
};

// Deterministic RNG so both multiplayer clients generate the same world.
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const RARITY = [
  { name: 'Common',    color: '#a7b0ba', mult: 1.00 },
  { name: 'Uncommon',  color: '#5ad16f', mult: 1.06 },
  { name: 'Rare',      color: '#3ea4ff', mult: 1.12 },
  { name: 'Epic',      color: '#c26bff', mult: 1.18 },
  { name: 'Legendary', color: '#ffb238', mult: 1.25 },
];

export const WEAPONS = {
  pickaxe: { name: 'Pickaxe',       kind: 'melee', dmg: 20,  rate: 1.8, range: 2.8 },
  pistol:  { name: 'Sidearm',       kind: 'gun', ammo: 'light',  dmg: 24,  rate: 6,    mag: 16, reload: 1.4, spreadHip: 0.035, spreadAim: 0.016, range: 150, pellets: 1, head: 1.6, zoom: 1.2, recoil: 0.012 },
  smg:     { name: 'Hornet SMG',    kind: 'gun', ammo: 'light',  dmg: 17,  rate: 11,   mag: 30, reload: 2.0, spreadHip: 0.06,  spreadAim: 0.03,  range: 120, pellets: 1, head: 1.5, zoom: 1.25, recoil: 0.006 },
  ar:      { name: 'Ranger AR',     kind: 'gun', ammo: 'medium', dmg: 30,  rate: 5.5,  mag: 30, reload: 2.2, spreadHip: 0.045, spreadAim: 0.012, range: 300, pellets: 1, head: 1.5, zoom: 1.5, recoil: 0.01 },
  shotgun: { name: 'Breacher Pump', kind: 'gun', ammo: 'shells', dmg: 11,  rate: 1.0,  mag: 5,  reload: 4.0, spreadHip: 0.09,  spreadAim: 0.07,  range: 45,  pellets: 9, head: 1.6, zoom: 1.2, recoil: 0.05 },
  sniper:  { name: 'Longshot',      kind: 'gun', ammo: 'heavy',  dmg: 105, rate: 0.45, mag: 1,  reload: 2.6, spreadHip: 0.09,  spreadAim: 0.0,   range: 600, pellets: 1, head: 2.0, zoom: 4.0, recoil: 0.06 },
};

export const CONSUMABLES = {
  bandage: { name: 'Bandages',     time: 3.5, heal: 15,   cap: 75,  stack: 15, color: '#f1f1f1' },
  medkit:  { name: 'Medkit',       time: 7,   heal: 100,  cap: 100, stack: 3,  color: '#ff5d5d' },
  shieldS: { name: 'Small Shield', time: 2,   shield: 25, cap: 50,  stack: 6,  color: '#6fd3ff' },
  shieldL: { name: 'Shield Flask', time: 5,   shield: 50, cap: 100, stack: 3,  color: '#3b8cff' },
};

// Build materials: wood goes up fast but is weak; stone is the middle ground; metal is slow but tough.
// hp: finished health, start: share of health a piece has the moment it is placed, time: seconds to finish.
export const BUILD_MATS = {
  wood:  { name: 'Wood',  hp: 150, start: 0.6,  time: 2.5, tex: 'build',    color: '#8a6a48', icon: 'linear-gradient(135deg,#c08a52,#6b4422)' },
  stone: { name: 'Stone', hp: 300, start: 0.3,  time: 6,   tex: 'brick',    color: '#9a8478', icon: 'linear-gradient(135deg,#c9c0b4,#6c625a)' },
  metal: { name: 'Metal', hp: 500, start: 0.15, time: 9,   tex: 'metal',    color: '#8d969e', icon: 'linear-gradient(135deg,#dfe6ec,#5d6872)' },
};
export const MAT_KEYS = ['wood', 'stone', 'metal'];
export const MAT_CAP = 999;

export const AMMO_TYPES =['light', 'medium', 'heavy', 'shells'];
export const AMMO_LABEL = { light: 'Light', medium: 'Medium', heavy: 'Heavy', shells: 'Shells' };

export const BOT_NAMES = ['Rook', 'Vesper', 'Talon', 'Juniper', 'Moss', 'Quill', 'Ember', 'Drift', 'Cobalt', 'Wren', 'Sable', 'Onyx',
  'Pike', 'Lumen', 'Haze', 'Kit', 'Bramble', 'Flint', 'Nova', 'Rune', 'Saffron', 'Thistle', 'Volt', 'Marrow'];

export const STORM_PHASES = [
  { wait: 70, shrink: 45, r: 230, dps: 1 },
  { wait: 50, shrink: 40, r: 140, dps: 2 },
  { wait: 40, shrink: 35, r: 80,  dps: 4 },
  { wait: 30, shrink: 30, r: 40,  dps: 7 },
  { wait: 25, shrink: 25, r: 14,  dps: 10 },
  { wait: 20, shrink: 20, r: 0,   dps: 14 },
];

export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
