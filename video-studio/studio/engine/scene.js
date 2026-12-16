// Blockreel scene engine: renders any story spec (timeline.json) frame by frame.
// Everything visual is driven by data: sets, moods, cast, actions, cameras, overlays.
import * as THREE from './three.module.min.js';

const Q = new URLSearchParams(location.search);
const TL = await (await fetch(Q.get('tl') || 'timeline.json')).json();
const STORY = TL.story;
const BW = TL.width, BH = TL.height;
const SCALE = Number(Q.get('scale') || 1);
const W = Math.round(BW * SCALE), H = Math.round(BH * SCALE);
const ASPECT = BW / BH;
const TOON = STORY.style === 'toon';

const wrap = document.getElementById('wrap');
wrap.style.width = W + 'px'; wrap.style.height = H + 'px';
const ui = document.getElementById('ui');
ui.style.width = BW + 'px'; ui.style.height = BH + 'px'; ui.style.transform = `scale(${SCALE})`;

const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(1);
renderer.setSize(W, H);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = TOON ? THREE.NeutralToneMapping : THREE.ACESFilmicToneMapping;
renderer.outputColorSpace = THREE.SRGBColorSpace;
document.getElementById('stage').appendChild(renderer.domElement);
const canvasEl = renderer.domElement;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(40, ASPECT, 0.1, 500);

// ---------------------------------------------------------------- utils
const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const lerp = (a, b, t) => a + (b - a) * t;
const ease = t => { t = clamp(t); return t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; };
const easeOut = t => 1 - Math.pow(1 - clamp(t), 3);
const easeIn = t => Math.pow(clamp(t), 2);
const smooth = t => { t = clamp(t); return t * t * (3 - 2 * t); };
const V = (x, y, z) => new THREE.Vector3(x, y, z);
function rng(seed) { let s = (seed >>> 0) || 1; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
function hashStr(s) { let h = 2166136261; for (const c of String(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }
const $ = id => document.getElementById(id);
const noise1 = (t, s = 0) => Math.sin(t * 1.7 + s) * 0.5 + Math.sin(t * 2.9 + s * 1.3) * 0.3 + Math.sin(t * 5.3 + s * 2.1) * 0.2;

function canvasTex(w, h, draw, repeat) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}
const toonGrad = (() => { const d = new Uint8Array([120, 255, 255]); const t = new THREE.DataTexture(d, 3, 1, THREE.RedFormat); t.minFilter = t.magFilter = THREE.NearestFilter; t.needsUpdate = true; return t; })();
const matCache = {};
function mat(color, opts = {}) {
  const k = String(color) + JSON.stringify(opts);
  if (matCache[k]) return matCache[k];
  let m;
  if (TOON) {
    const o = { color, gradientMap: toonGrad };
    for (const key of ['map', 'emissive', 'emissiveIntensity', 'emissiveMap', 'transparent', 'opacity', 'side']) if (opts[key] !== undefined) o[key] = opts[key];
    m = new THREE.MeshToonMaterial(o);
  } else m = new THREE.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0, ...opts });
  return (matCache[k] = m);
}
function texMat(map, opts = {}) { return TOON ? new THREE.MeshToonMaterial({ map, gradientMap: toonGrad, ...opts }) : new THREE.MeshStandardMaterial({ map, roughness: 0.9, ...opts }); }
const boxGeo = new THREE.BoxGeometry(1, 1, 1);
const outlineMat = new THREE.MeshBasicMaterial({ color: 0x15121a, side: THREE.BackSide });
function box(w, h, d, material, x = 0, y = 0, z = 0, parent = scene, shadow = true, outline = false) {
  const m = new THREE.Mesh(boxGeo, material);
  m.scale.set(w, h, d); m.position.set(x, y, z);
  m.castShadow = shadow; m.receiveShadow = true;
  parent.add(m);
  if (outline && TOON) { const o = new THREE.Mesh(boxGeo, outlineMat); const e = 0.075; o.scale.set(1 + e / w, 1 + e / h, 1 + e / d); m.add(o); }
  return m;
}
function textTex(text, { w = 512, h = 128, bg = '#d62b2b', fg = '#fff', font = 900, border = '#fff', size } = {}) {
  return canvasTex(w, h, (g) => {
    g.fillStyle = bg; g.fillRect(0, 0, w, h);
    if (border) { g.strokeStyle = border; g.lineWidth = Math.max(6, h * 0.06); g.strokeRect(h * 0.07, h * 0.07, w - h * 0.14, h - h * 0.14); }
    g.fillStyle = fg; g.textAlign = 'center'; g.textBaseline = 'middle';
    const lines = String(text).toUpperCase().split('\n');
    let fs = size || h * 0.56 / lines.length;
    g.font = `${font} ${fs}px Inter`;
    while (Math.max(...lines.map(l => g.measureText(l).width)) > w * 0.86 && fs > 8) { fs -= 2; g.font = `${font} ${fs}px Inter`; }
    lines.forEach((l, i) => g.fillText(l, w / 2, h / 2 + (i - (lines.length - 1) / 2) * fs * 1.08 + fs * 0.04));
  });
}

// ---------------------------------------------------------------- lights & moods
const hemi = new THREE.HemisphereLight(0xcfe8ff, 0x8a7f70, 1.1); scene.add(hemi);
const sun = new THREE.DirectionalLight(0xffffff, 2.6);
sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.03;
const sc = sun.shadow.camera; sc.left = -16; sc.right = 16; sc.top = 16; sc.bottom = -16; sc.near = 1; sc.far = 140;
scene.add(sun); scene.add(sun.target);
const fill = new THREE.DirectionalLight(0xffffff, 0.35); scene.add(fill); scene.add(fill.target);
const MOODS = {
  day:     { fill: 0.3, top: '#4f9ff0', mid: '#a9d6ff', bot: '#eaf5ff', sun: 0xfff4e0, si: 2.7, hemiS: 0xcfe8ff, hemiG: 0x8a8070, hi: 1.15, dir: [-14, 26, 16], fog: 0xd8ecff, exp: 1.05, night: 0 },
  morning: { fill: 0.35, top: '#6f9fd8', mid: '#f3c9a8', bot: '#ffe8cf', sun: 0xffd2a0, si: 2.4, hemiS: 0xd9ddf0, hemiG: 0x8a7060, hi: 1.0, dir: [-22, 14, 14], fog: 0xf6dcc4, exp: 1.0, night: 0 },
  golden:  { fill: 0.4, top: '#5c74c4', mid: '#ff9e6e', bot: '#ffd39a', sun: 0xffb070, si: 2.6, hemiS: 0xffd7b8, hemiG: 0x7a5a50, hi: 1.0, dir: [-28, 10, 10], fog: 0xffc49a, exp: 1.02, night: 0.15 },
  tense:   { fill: 0.5, top: '#55709a', mid: '#b3b2c0', bot: '#ddd0c4', sun: 0xf0dcc4, si: 1.9, hemiS: 0xc4cde0, hemiG: 0x6a6460, hi: 1.0, dir: [-22, 14, 14], fog: 0xb9b7bd, exp: 0.92, night: 0 },
  night:   { fill: 0.55, fillC: 0x9fb6ff, top: '#070b22', mid: '#16205a', bot: '#2c3a7c', sun: 0x8fa6ff, si: 0.45, hemiS: 0x3a4f98, hemiG: 0x14122a, hi: 0.42, dir: [18, 30, 10], fog: 0x141c44, exp: 0.95, night: 1 },
  gloomy:  { fill: 0.55, top: '#4c5563', mid: '#8b93a0', bot: '#b9bec6', sun: 0xdfe4ee, si: 1.2, hemiS: 0xb8c0cc, hemiG: 0x5a5a60, hi: 1.05, dir: [-10, 30, 12], fog: 0x9ea5b0, exp: 0.95, night: 0.3 },
};
const skyTex = {};
for (const [k, m] of Object.entries(MOODS)) {
  skyTex[k] = canvasTex(4, 512, (g, w, h) => {
    const gr = g.createLinearGradient(0, 0, 0, h);
    gr.addColorStop(0, m.top); gr.addColorStop(0.55, m.mid); gr.addColorStop(1, m.bot);
    g.fillStyle = gr; g.fillRect(0, 0, w, h);
    if (k === 'night') { const r = rng(9); for (let i = 0; i < 60; i++) { g.fillStyle = `rgba(255,255,255,${0.3 + r() * 0.6})`; g.fillRect(r() * w, r() * h * 0.5, 1, 1); } }
  });
}
scene.fog = new THREE.Fog(0xd8ecff, 45, 160);
const NIGHT_LIGHTS = [];   // emissive mats + point lights that come on at night
function setMood(name, focus) {
  const m = MOODS[name] || MOODS.day;
  scene.background = CUR_SET && CUR_SET.indoor ? new THREE.Color(0x111111) : skyTex[name] || skyTex.day;
  sun.color.set(m.sun); sun.intensity = m.si * (CUR_SET && CUR_SET.indoor ? 0.75 : 1);
  hemi.color.set(m.hemiS); hemi.groundColor.set(m.hemiG); hemi.intensity = m.hi * (CUR_SET && CUR_SET.indoor ? 1.15 : 1);
  scene.fog.color.set(m.fog); renderer.toneMappingExposure = m.exp;
  sun.target.position.copy(focus); sun.position.copy(focus).add(V(...m.dir));
  fill.intensity = m.fill ?? 0.3; fill.color.set(m.fillC || 0xffffff);
  fill.target.position.copy(focus); fill.position.copy(camera.position).add(V(0, 2.5, 0)).sub(focus).normalize().multiplyScalar(10).add(focus);
  for (const L of NIGHT_LIGHTS) L(m.night);
  window.__mood = { name, si: sun.intensity, exp: renderer.toneMappingExposure };
}

// ---------------------------------------------------------------- palettes
const PALETTES = {
  bright: ['#f08a7e', '#7fb3f0', '#f7d36b', '#8fd6a0', '#c6a3ec', '#f7ae6b', '#f2f0e8', '#78d3d6'],
  pastel: ['#f6c1c7', '#bcd8f7', '#fbe6a2', '#c4ecd0', '#ddd0f6', '#fbd1b0', '#f6f3ec', '#bfe9ea'],
  muted:  ['#b9867c', '#7d97b5', '#c7b27a', '#88a68e', '#9a8bb0', '#c09474', '#d9d4c8', '#7fa9ab'],
};
const PAL = PALETTES[STORY.world.palette] || PALETTES.bright;

// ---------------------------------------------------------------- shared props
const poleM = mat(0x4a4e57, { roughness: 0.5, metalness: 0.3 });
function lamp(g, x, z, rot = 0) {
  const L = new THREE.Group(); L.position.set(x, 0, z); L.rotation.y = rot; g.add(L);
  box(0.16, 4.6, 0.16, poleM, 0, 2.3, 0, L);
  box(0.9, 0.12, 0.2, poleM, 0.3, 4.6, 0, L);
  const bm = mat(0xfff6d8, { emissive: 0xffe2a0, emissiveIntensity: 0.25 });
  box(0.4, 0.22, 0.34, bm, 0.6, 4.48, 0, L, false);
  const pl = new THREE.PointLight(0xffc878, 0, 14, 1.4); pl.position.set(0.6, 4.2, 0); L.add(pl);
  NIGHT_LIGHTS.push(n => { bm.emissiveIntensity = 0.25 + n * 2.4; pl.intensity = n * 9; });
}
function tree(g, x, z, s = 1, seed = 1) {
  const r = rng(seed);
  box(0.35 * s, 1.8 * s, 0.35 * s, mat(0x7a5235), x, 0.9 * s, z, g);
  const greens = [0x5fb35a, 0x6cc466, 0x4fa65a, 0x79c96a];
  box(1.8 * s, 1.5 * s, 1.8 * s, mat(greens[Math.floor(r() * 4)]), x, 2.4 * s, z, g);
  box(1.2 * s, 0.9 * s, 1.2 * s, mat(greens[Math.floor(r() * 4)]), x + 0.1, 3.4 * s, z, g);
}
function bench(g, x, z, rot = 0) {
  const B = new THREE.Group(); B.position.set(x, 0, z); B.rotation.y = rot; g.add(B);
  const wood = mat(0xb5793f), dk = mat(0x3d3f46);
  box(2.4, 0.12, 0.7, wood, 0, 0.62, 0, B); box(2.4, 0.5, 0.1, wood, 0, 1.05, -0.33, B);
  for (const dx of [-1, 1]) box(0.1, 0.6, 0.6, dk, dx * 1.05, 0.3, 0, B);
  return B;
}
function signPost(g, x, z, text, rot = 0, color = '#d62b2b') {
  const S = new THREE.Group(); S.position.set(x, 0, z); S.rotation.y = rot; g.add(S);
  box(0.12, 1.9, 0.12, poleM, 0, 0.95, 0, S);
  const sm = texMat(textTex(text, { w: 256, h: 192, bg: color }));
  const side = mat(color);
  box(1.2, 0.9, 0.06, [side, side, side, side, sm, side], 0, 2.1, 0, S);
  return S;
}
function stall(g, x, z, rot, text, col) {
  const S = new THREE.Group(); S.position.set(x, 0, z); S.rotation.y = rot; g.add(S);
  const wood = mat(0xc08a52), dk = mat(0x7a5233);
  box(2.6, 1.0, 1.1, wood, 0, 0.5, 0, S); box(2.7, 0.1, 1.2, dk, 0, 1.02, 0, S);
  for (const dx of [-1.25, 1.25]) box(0.12, 2.3, 0.12, dk, dx, 1.15, -0.45, S);
  for (const dx of [-1.25, 1.25]) box(0.12, 2.3, 0.12, dk, dx, 1.15, 0.5, S);
  const stripe = canvasTex(256, 64, (gg, w, h) => { for (let i = 0; i < 8; i++) { gg.fillStyle = i % 2 ? '#ffffff' : col; gg.fillRect(i * w / 8, 0, w / 8, h); } });
  const aw = box(2.9, 0.12, 1.5, texMat(stripe), 0, 2.4, 0.15, S); aw.rotation.x = 0.18;
  const sm = texMat(textTex(text, { w: 512, h: 112, bg: '#fff8e8', fg: '#2a2230', border: col }));
  const side = mat(0xfff8e8);
  box(2.4, 0.5, 0.06, [side, side, side, side, sm, side], 0, 2.85, -0.4, S);
  const r = rng(hashStr(text));
  for (let i = 0; i < 6; i++) box(0.3, 0.22, 0.3, mat(PAL[Math.floor(r() * PAL.length)]), -1 + i * 0.4, 1.17, 0.1, S);
  return S;
}
function bunting(g, a, b, n = 16, seed = 3) {
  const r = rng(seed);
  for (let i = 0; i <= n; i++) {
    const u = i / n; const p = a.clone().lerp(b, u); p.y -= Math.sin(u * Math.PI) * 0.9;
    const f = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.5, 3), mat(PAL[Math.floor(r() * PAL.length)]));
    f.position.copy(p); f.rotation.x = Math.PI; f.rotation.y = Math.atan2(b.x - a.x, b.z - a.z); f.castShadow = false; g.add(f);
  }
}
const winCache = {};
function wallTex(col, night = false) {
  const key = col + night;
  if (winCache[key]) return winCache[key];
  const t = canvasTex(256, 256, (g, w, h) => {
    if (night) { g.fillStyle = '#000'; g.fillRect(0, 0, w, h); }
    else { g.fillStyle = col; g.fillRect(0, 0, w, h); }
    const dark = '#' + new THREE.Color(col).multiplyScalar(0.72).getHexString();
    if (!night) { g.fillStyle = dark; g.fillRect(0, 0, w, 14); }
    const lit = rng(hashStr(col));
    for (const x of [44, 148]) {
      if (night) { if (lit() < 0.6) { g.fillStyle = '#ffd98a'; g.fillRect(x, 58, 64, 120); } continue; }
      g.fillStyle = dark; g.fillRect(x - 6, 52, 76, 132);
      const gr = g.createLinearGradient(0, 58, 0, 178); gr.addColorStop(0, '#dff1ff'); gr.addColorStop(1, '#8fb6d6');
      g.fillStyle = gr; g.fillRect(x, 58, 64, 120);
      g.fillStyle = 'rgba(255,255,255,.55)'; g.fillRect(x + 6, 64, 14, 108);
      g.fillStyle = dark; g.fillRect(x + 30, 58, 4, 120); g.fillRect(x - 10, 182, 84, 10);
    }
  }, true);
  return (winCache[key] = t);
}
function building(g, x, z, w, h, d, col, rot = 0, signText = null, r = Math.random) {
  const B = new THREE.Group(); B.position.set(x, 0, z); B.rotation.y = rot; g.add(B);
  const t = wallTex(col).clone(); t.needsUpdate = true; t.repeat.set(w / 2.6, h / 2.6);
  const et = wallTex(col, true).clone(); et.needsUpdate = true; et.repeat.set(w / 2.6, h / 2.6);
  const front = texMat(t, { emissive: 0xffffff, emissiveMap: et, emissiveIntensity: 0 });
  NIGHT_LIGHTS.push(n => { front.emissiveIntensity = n * 0.9; });
  const plain = mat(col), top = mat(new THREE.Color(col).multiplyScalar(0.85).getHex());
  const m = new THREE.Mesh(boxGeo, [front, front, top, plain, front, front]); m.scale.set(w, h, d);
  m.position.set(0, h / 2, 0); m.castShadow = m.receiveShadow = true; B.add(m);
  if (TOON) { const o = new THREE.Mesh(boxGeo, outlineMat); o.scale.set(1 + 0.12 / w, 1 + 0.12 / h, 1 + 0.12 / d); m.add(o); }
  box(w + 0.3, 0.4, d + 0.3, top, 0, h + 0.2, 0, B);
  box(1.1, 2.0, 0.12, mat(new THREE.Color(col).multiplyScalar(0.45).getHex()), 0, 1.0, d / 2 + 0.02, B);
  if (signText) {
    const sm = texMat(textTex(signText, { w: 512, h: 128, bg: '#2a2230', fg: '#ffe9a8', border: '#ffe9a8' }), { emissive: 0xffffff, emissiveIntensity: 0 });
    NIGHT_LIGHTS.push(n => { sm.emissiveMap = sm.map; sm.emissiveIntensity = n * 0.8; });
    const sd = mat(0x2a2230);
    box(Math.min(w * 0.85, 4.2), 0.75, 0.12, [sd, sd, sd, sd, sm, sd], 0, 2.85, d / 2 + 0.08, B);
  } else if (r() < 0.6) {
    const a = box(w * 0.8, 0.12, 1.2, mat(PAL[Math.floor(r() * PAL.length)]), 0, 2.6, d / 2 + 0.6, B); a.rotation.x = -0.25;
  }
  return B;
}
function car(g, x, z, rot, col) {
  const C = new THREE.Group(); C.position.set(x, 0, z); C.rotation.y = rot; g.add(C);
  box(3.6, 0.8, 1.7, mat(col), 0, 0.65, 0, C); box(2.0, 0.7, 1.5, mat(col), -0.2, 1.4, 0, C);
  const glass = mat(0x9fd3f2, { roughness: 0.2, metalness: 0.2 });
  box(2.05, 0.5, 1.52, glass, -0.2, 1.42, 0, C, false);
  for (const [dx, dz] of [[-1.15, 0.8], [1.15, 0.8], [-1.15, -0.8], [1.15, -0.8]]) box(0.6, 0.6, 0.25, mat(0x1d1d22), dx, 0.3, dz, C);
  box(0.1, 0.2, 0.4, mat(0xfff3c4, { emissive: 0xfff3c4, emissiveIntensity: 0.4 }), 1.82, 0.75, 0.5, C, false);
  box(0.1, 0.2, 0.4, mat(0xfff3c4, { emissive: 0xfff3c4, emissiveIntensity: 0.4 }), 1.82, 0.75, -0.5, C, false);
  return C;
}
function fountain(g, x, z) {
  const F = new THREE.Group(); F.position.set(x, 0, z); g.add(F);
  const st = mat(0xd9d3c7), wa = mat(0x6cc3f0, { roughness: 0.15, metalness: 0.1 });
  const ring = new THREE.Mesh(new THREE.CylinderGeometry(2.4, 2.6, 0.7, 24), st); ring.position.y = 0.35; ring.castShadow = ring.receiveShadow = true; F.add(ring);
  const w = new THREE.Mesh(new THREE.CylinderGeometry(2.15, 2.15, 0.1, 24), wa); w.position.y = 0.66; F.add(w);
  const col = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.4, 1.6, 12), st); col.position.y = 1.2; col.castShadow = true; F.add(col);
  const bowl = new THREE.Mesh(new THREE.CylinderGeometry(1.0, 0.5, 0.35, 16), st); bowl.position.y = 2.05; bowl.castShadow = true; F.add(bowl);
}

// ---------------------------------------------------------------- sets
// Every set keeps the action stage at the origin; actors stand around z = 0.
// lanes: crowd walking paths [{z, x0, x1}] ; spots: standing spots for crowd [x,z]
const SETS = {};
let CUR_SET = null;
const SET_BUILDERS = {
  street(g) {
    const signs = STORY.world.signs || [];
    const roadTex = canvasTex(256, 256, (gg, w, h) => { gg.fillStyle = '#4d525c'; gg.fillRect(0, 0, w, h); const r = rng(5); for (let i = 0; i < 1600; i++) { gg.fillStyle = `rgba(255,255,255,${r() * .04})`; gg.fillRect(r() * w, r() * h, 2, 2); } }, true);
    roadTex.repeat.set(80, 4);
    const road = new THREE.Mesh(new THREE.PlaneGeometry(320, 7), texMat(roadTex)); road.rotation.x = -Math.PI / 2; road.position.set(0, -0.16, 5.2); road.receiveShadow = true; g.add(road);
    const swTex = canvasTex(256, 256, (gg, w, h) => { gg.fillStyle = '#d9d6d0'; gg.fillRect(0, 0, w, h); gg.strokeStyle = '#bdb8b0'; gg.lineWidth = 4; for (let i = 0; i <= 2; i++) { gg.beginPath(); gg.moveTo(i * 128, 0); gg.lineTo(i * 128, h); gg.stroke(); gg.beginPath(); gg.moveTo(0, i * 128); gg.lineTo(w, i * 128); gg.stroke(); } }, true);
    swTex.repeat.set(160, 2.4);
    for (const [z, d] of [[-0.6, 4.8], [10.8, 4.2]]) { const t = swTex.clone(); t.needsUpdate = true; const sw = new THREE.Mesh(new THREE.BoxGeometry(320, 0.2, d), texMat(t)); sw.position.set(0, -0.1, z); sw.receiveShadow = true; g.add(sw); }
    box(320, 0.22, 0.18, mat(0xa9a59f), 0, -0.1, 1.72, g, false);
    for (let x = -160; x < 160; x += 4) box(2, 0.02, 0.16, mat(0xf2f2ee), x, -0.15, 5.2, g, false);
    for (let i = 0; i < 8; i++) box(0.6, 0.02, 6.6, mat(0xf2f2ee), 14 + i * 1.1, -0.148, 5.2, g, false);
    const r = rng(11); let si = 0;
    for (const side of [-1, 1]) {
      let x = -80;
      while (x < 80) {
        const w = 4 + Math.floor(r() * 4), h = 6 + Math.floor(r() * 7) * 2;
        const sign = (Math.abs(x + w / 2) < 18 && signs.length && r() < 0.6) ? signs[si++ % signs.length] : null;
        if (side < 0) building(g, x + w / 2, -3.0 - 3.5, w, h, 7, PAL[Math.floor(r() * PAL.length)], 0, sign, r);
        else building(g, x + w / 2, 12.9 + 3.5, w, h, 7, PAL[Math.floor(r() * PAL.length)], Math.PI, sign, r);
        x += w + 0.15;
      }
    }
    for (let i = 0; i < 40; i++) { const w = 6 + r() * 8, h = 10 + r() * 24; box(w, h, 6, mat(PAL[i % PAL.length]), -120 + i * 6.3, h / 2, -34 - r() * 20, g, false); }
    for (let x = -72; x < 80; x += 12) { lamp(g, x + 6, -2.75, 0); tree(g, x, -2.6, 0.85, x + 100); }
    for (let x = -66; x < 80; x += 24) car(g, x, 6.9, Math.PI, PAL[(x + 200) % PAL.length]);
    return { bounds: { x: [-70, 70], z: [-2.2, 11.4], y: [0.4, 60] }, lanes: [{ z: -0.2, w: 0.5 }, { z: -1.4, w: 0.4 }, { z: 0.9, w: 0.3 }, { z: -2.2, w: 0.2 }], spots: [[-2.4, -1.4], [2.6, -1.6], [-3.6, -0.9], [3.8, -0.6], [-1.4, -2.2], [1.6, -2.3], [-4.8, -1.8], [5, -1.9], [0, -2.6]], back: -3 };
  },
  plaza(g) {
    const signs = (STORY.world.signs && STORY.world.signs.length) ? STORY.world.signs : ['TOWN FAIR', 'BAKERY', 'GYM'];
    const pv = canvasTex(256, 256, (gg, w, h) => { gg.fillStyle = '#e7dccb'; gg.fillRect(0, 0, w, h); gg.strokeStyle = '#cfc2ad'; gg.lineWidth = 3; for (let i = 0; i <= 4; i++) { gg.beginPath(); gg.moveTo(i * 64, 0); gg.lineTo(i * 64, h); gg.stroke(); gg.beginPath(); gg.moveTo(0, i * 64); gg.lineTo(w, i * 64); gg.stroke(); } }, true);
    pv.repeat.set(40, 40);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(160, 160), texMat(pv)); ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; g.add(ground);
    const r = rng(23); let si = 0;
    // ring of buildings around a 30 x 30 square
    for (const [axis, off, rot] of [['x', -15, 0], ['x', 15, Math.PI], ['z', -15, Math.PI / 2], ['z', 15, -Math.PI / 2]]) {
      let s = -20;
      while (s < 20) {
        const w = 4 + Math.floor(r() * 3), h = 7 + Math.floor(r() * 6) * 2;
        const sign = signs[si++ % signs.length];
        const col = PAL[Math.floor(r() * PAL.length)];
        if (axis === 'x') building(g, s + w / 2, off - (off < 0 ? 3.5 : -3.5), w, h, 7, col, rot, r() < 0.5 ? sign : null, r);
        else building(g, off - (off < 0 ? 3.5 : -3.5), s + w / 2, w, h, 7, col, rot, r() < 0.5 ? sign : null, r);
        s += w + 0.15;
      }
    }
    fountain(g, 0, -7.5);
    stall(g, -7, -4.5, 0.35, signs[0], '#e8434b');
    stall(g, 7.5, -4.2, -0.35, signs[1 % signs.length], '#2f7de1');
    stall(g, -9, 5, 2.6, signs[2 % signs.length], '#f2a93b');
    bunting(g, V(-14, 7.5, -12), V(14, 7.5, -12), 20, 1);
    bunting(g, V(-14, 7.0, -12), V(-4, 6.5, 12), 20, 2);
    bunting(g, V(14, 7.0, -12), V(4, 6.5, 12), 20, 4);
    for (const [x, z] of [[-11, -10], [11, -10], [-11, 10], [11, 10]]) { tree(g, x, z, 1.1, x * 7 + z); lamp(g, x + 1.6, z, 0); }
    for (let i = 0; i < 4; i++) { const bx = -8 + i * 5.3; bench(g, bx, 10.5, Math.PI); }
    return { bounds: { x: [-13.5, 13.5], z: [-13.5, 13.5], y: [0.4, 60] }, lanes: [{ z: -2.2, w: 0.6 }, { z: 1.6, w: 0.6 }, { z: -3.8, w: 0.5 }, { z: 3.4, w: 0.5 }], spots: [[-2.4, -1.6], [2.6, -1.8], [-3.6, -0.6], [3.8, -0.4], [-1.2, -2.6], [1.4, -2.8], [-5, -1.6], [5, -1.4], [0, -3.4], [-2.8, 1.8], [2.8, 2]], back: -6 };
  },
  park(g) {
    const grass = canvasTex(256, 256, (gg, w, h) => { gg.fillStyle = '#86c66a'; gg.fillRect(0, 0, w, h); const r = rng(3); for (let i = 0; i < 2600; i++) { gg.fillStyle = r() < .5 ? 'rgba(60,120,50,.18)' : 'rgba(200,240,150,.15)'; gg.fillRect(r() * w, r() * h, 2, 3); } }, true);
    grass.repeat.set(60, 60);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(240, 240), texMat(grass)); ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; g.add(ground);
    const pathT = canvasTex(256, 64, (gg, w, h) => { gg.fillStyle = '#e4cf9f'; gg.fillRect(0, 0, w, h); const r = rng(8); for (let i = 0; i < 500; i++) { gg.fillStyle = 'rgba(150,120,70,.2)'; gg.fillRect(r() * w, r() * h, 3, 3); } }, true);
    pathT.repeat.set(60, 1);
    const path = new THREE.Mesh(new THREE.PlaneGeometry(240, 3.6), texMat(pathT)); path.rotation.x = -Math.PI / 2; path.position.set(0, 0.01, -0.2); path.receiveShadow = true; g.add(path);
    const pond = new THREE.Mesh(new THREE.CylinderGeometry(6, 6, 0.05, 32), mat(0x58b7e8, { roughness: 0.1, metalness: 0.1 })); pond.position.set(9, 0.02, -9); g.add(pond);
    const r = rng(31);
    for (let i = 0; i < 70; i++) { const x = (r() - 0.5) * 120, z = -4 - r() * 40; if (Math.hypot(x - 9, z + 9) > 7) tree(g, x, z, 0.9 + r() * 0.7, i); }
    for (let i = 0; i < 40; i++) { const x = (r() - 0.5) * 120, z = 6 + r() * 40; tree(g, x, z, 0.9 + r() * 0.6, i + 99); }
    for (let x = -40; x < 40; x += 10) { bench(g, x + 3, -2.6, 0); lamp(g, x, -2.4, 0); }
    for (let i = 0; i < 6; i++) { const hgt = 14 + r() * 10; const hill = new THREE.Mesh(new THREE.SphereGeometry(30, 12, 8), mat(0x6fae5c)); hill.position.set(-90 + i * 36, -18 + hgt * 0.4, -80); g.add(hill); }
    return { bounds: { x: [-80, 80], z: [-3.2, 60], y: [0.4, 60] }, lanes: [{ z: -0.2, w: 0.5 }, { z: 0.9, w: 0.4 }, { z: -1.2, w: 0.3 }], spots: [[-2.4, -1.5], [2.6, -1.6], [-3.8, -0.8], [4, -0.6], [-1.3, -2.4], [1.4, -2.5], [-5.2, -1.6], [5.2, -1.7]], back: -3 };
  },
  room(g) {
    const wallC = STORY.world.wall || '#f1e3cf';
    const floorT = canvasTex(256, 256, (gg, w, h) => { gg.fillStyle = '#b98652'; gg.fillRect(0, 0, w, h); gg.strokeStyle = '#9a6c40'; gg.lineWidth = 4; for (let i = 0; i < 8; i++) { gg.beginPath(); gg.moveTo(0, i * 32); gg.lineTo(w, i * 32); gg.stroke(); } }, true);
    floorT.repeat.set(6, 6);
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(24, 24), texMat(floorT)); floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; g.add(floor);
    const wm = mat(wallC);
    box(24, 7, 0.3, wm, 0, 3.5, -4.2, g); box(0.3, 7, 24, wm, -8, 3.5, 0, g); box(0.3, 7, 24, wm, 8, 3.5, 0, g); box(24, 7, 0.3, wm, 0, 3.5, 12, g);
    box(24, 0.3, 24, mat(0xfaf6ee), 0, 7, 0, g, false);
    box(24, 0.4, 0.34, mat(0xe2d3bd), 0, 0.2, -4.0, g);
    // window with sky
    const winT = canvasTex(256, 256, (gg, w, h) => { const gr = gg.createLinearGradient(0, 0, 0, h); gr.addColorStop(0, '#6fb6f5'); gr.addColorStop(1, '#d9efff'); gg.fillStyle = gr; gg.fillRect(0, 0, w, h); gg.fillStyle = '#9ad08a'; gg.fillRect(0, h * 0.78, w, h); });
    const winM = texMat(winT, { emissive: 0xffffff, emissiveMap: winT, emissiveIntensity: 0.6 });
    NIGHT_LIGHTS.push(n => { winM.emissiveIntensity = 0.6 * (1 - n) + 0.05; winM.color.set(n > 0.5 ? 0x223060 : 0xffffff); });
    box(3.2, 2.4, 0.1, winM, -3.4, 3.6, -4.0, g, false);
    box(3.5, 0.18, 0.3, mat(0xffffff), -3.4, 2.35, -3.95, g); box(0.12, 2.4, 0.14, mat(0xffffff), -3.4, 3.6, -3.93, g, false);
    // picture frame + clock
    const pic = texMat(canvasTex(128, 96, (gg, w, h) => { gg.fillStyle = '#f7d36b'; gg.fillRect(0, 0, w, h); gg.fillStyle = '#e8634b'; gg.beginPath(); gg.arc(64, 50, 26, 0, 7); gg.fill(); }));
    box(1.6, 1.2, 0.08, [mat(0x5a3b22), mat(0x5a3b22), mat(0x5a3b22), mat(0x5a3b22), pic, mat(0x5a3b22)], 2.6, 4.2, -4.0, g);
    // desk + chair + plant + shelf
    box(3.0, 0.14, 1.4, mat(0x8a5a35), 2.8, 1.25, -2.6, g); for (const [dx, dz] of [[-1.35, -0.55], [1.35, -0.55], [-1.35, 0.55], [1.35, 0.55]]) box(0.12, 1.2, 0.12, mat(0x5a3b22), 2.8 + dx, 0.6, -2.6 + dz, g);
    box(1.0, 0.7, 0.08, mat(0x222428), 2.8, 1.75, -3.0, g); box(0.9, 0.55, 0.02, mat(0x5fa3f2, { emissive: 0x5fa3f2, emissiveIntensity: 0.5 }), 2.8, 1.77, -2.95, g, false);
    box(0.7, 0.8, 0.7, mat(0xc9593a), -6.4, 0.4, -3.2, g); box(1.0, 1.2, 1.0, mat(0x5fb35a), -6.4, 1.4, -3.2, g);
    box(2.6, 0.12, 0.6, mat(0x8a5a35), -6.3, 3.4, 0, g).rotation.y = Math.PI / 2;
    const r = rng(4); for (let i = 0; i < 6; i++) box(0.18, 0.5 + r() * 0.3, 0.5, mat(PAL[i % PAL.length]), -6.3, 3.75, -0.9 + i * 0.34, g);
    // ceiling lamp
    const lm = mat(0xfff6d8, { emissive: 0xffe2a0, emissiveIntensity: 0.6 });
    box(1.0, 0.25, 1.0, lm, 0, 6.7, -0.5, g, false);
    const pl = new THREE.PointLight(0xffe0b0, 6, 18, 1.2); pl.position.set(0, 6.2, -0.5); g.add(pl);
    NIGHT_LIGHTS.push(n => { pl.intensity = 6 + n * 26; lm.emissiveIntensity = 0.6 + n * 2; });
    return { bounds: { x: [-7.4, 7.4], z: [-3.7, 11.5], y: [0.4, 6.4] }, lanes: [], spots: [[-2.2, -1.6], [2.2, -1.4], [-3.4, -0.6], [3.6, -0.8]], back: -3.8, indoor: true };
  },
};
function useSet(name) {
  if (!SET_BUILDERS[name]) name = 'street';
  if (!SETS[name]) { const g = new THREE.Group(); scene.add(g); const info = SET_BUILDERS[name](g); SETS[name] = { g, name, ...info }; }
  for (const [k, s] of Object.entries(SETS)) s.g.visible = k === name;
  CUR_SET = SETS[name];
  scene.fog.near = CUR_SET.indoor ? 60 : 45; scene.fog.far = CUR_SET.indoor ? 200 : 160;
  return CUR_SET;
}

// ---------------------------------------------------------------- characters
const faceCache = {};
const EXPRS = ['neutral', 'smile', 'happy', 'shock', 'worried', 'sad', 'angry', 'smug', 'tired', 'soft', 'sleep', 'cry'];
function faceTex(skin, expr, blink, mouth) {
  const k = [skin, expr, blink ? 1 : 0, Math.round(mouth * 4)].join('|');
  if (faceCache[k]) return faceCache[k];
  const t = canvasTex(256, 256, (g) => {
    g.fillStyle = skin; g.fillRect(0, 0, 256, 256);
    const ink = '#1d1a1f';
    g.fillStyle = 'rgba(255,120,120,.22)';
    if (!['tired', 'angry'].includes(expr)) { g.beginPath(); g.ellipse(60, 168, 22, 12, 0, 0, 7); g.fill(); g.beginPath(); g.ellipse(196, 168, 22, 12, 0, 0, 7); g.fill(); }
    const eyeY = 112, ex = [86, 170];
    const rr = (x, y, ww, hh, rad) => { g.beginPath(); g.roundRect(x, y, ww, hh, rad); g.fill(); };
    g.fillStyle = ink;
    const brow = { shock: [-14, 0], sleep: [2, 0], worried: [-6, -14], sad: [-4, -16], soft: [-4, -5], tired: [6, -4], happy: [-8, -4], smile: [-6, -3], angry: [6, 16], smug: [-2, 8], cry: [-6, -16] }[expr] || [0, 0];
    for (let i = 0; i < 2; i++) { g.save(); g.translate(ex[i], 66 + brow[0]); g.rotate((i ? -1 : 1) * brow[1] * 0.02); rr(-24, -6, 48, 12, 6); g.restore(); }
    if (blink || expr === 'sleep') {
      g.lineWidth = 9; g.strokeStyle = ink; g.lineCap = 'round';
      for (const x of ex) { g.beginPath(); g.arc(x, eyeY + (expr === 'sleep' ? -6 : 0), 20, 0.15 * Math.PI, 0.85 * Math.PI); g.stroke(); }
    } else if (expr === 'happy') {
      g.lineWidth = 10; g.strokeStyle = ink; g.lineCap = 'round';
      for (const x of ex) { g.beginPath(); g.arc(x, eyeY + 14, 20, 1.15 * Math.PI, 1.85 * Math.PI); g.stroke(); }
    } else {
      const eh = expr === 'shock' ? 58 : expr === 'smug' ? 30 : 46, ew = expr === 'shock' ? 36 : 30;
      for (const x of ex) {
        g.fillStyle = ink; rr(x - ew / 2, eyeY - eh / 2 + (expr === 'smug' ? 8 : 0), ew, eh, 12);
        g.fillStyle = '#fff'; rr(x - ew / 2 + 6, eyeY - eh / 2 + 7 + (expr === 'smug' ? 8 : 0), 11, 13, 5);
        if (expr === 'tired') { g.fillStyle = skin; g.fillRect(x - ew, eyeY - eh / 2 - 4, ew * 2, eh * 0.42); g.fillStyle = ink; g.fillRect(x - ew / 2 - 2, eyeY - eh / 2 + eh * 0.38, ew + 4, 6); }
      }
      if (expr === 'cry') { g.fillStyle = '#6cc3f5'; for (const x of ex) { rr(x - 7, eyeY + 22, 14, 44, 7); } }
    }
    g.fillStyle = ink; g.strokeStyle = ink; g.lineCap = 'round'; g.lineWidth = 9;
    const my = 186;
    if (mouth > 0.08) {
      const mh = 10 + mouth * 30;
      g.fillStyle = '#5b2430'; g.beginPath(); g.roundRect(106, my - mh / 2, 44, mh, 16); g.fill();
      g.fillStyle = '#e46f7d'; g.beginPath(); g.roundRect(114, my + mh / 2 - 10, 28, 8, 4); g.fill();
    } else if (expr === 'shock') { g.fillStyle = '#5b2430'; g.beginPath(); g.ellipse(128, my, 16, 22, 0, 0, 7); g.fill(); }
    else if (expr === 'smile' || expr === 'happy') { g.fillStyle = '#5b2430'; g.beginPath(); g.moveTo(96, my - 10); g.quadraticCurveTo(128, my + 40, 160, my - 10); g.closePath(); g.fill(); g.fillStyle = '#fff'; g.fillRect(104, my - 10, 48, 7); }
    else if (expr === 'smug') { g.beginPath(); g.moveTo(104, my + 2); g.quadraticCurveTo(140, my + 10, 156, my - 12); g.stroke(); }
    else if (expr === 'soft') { g.beginPath(); g.arc(128, my - 22, 28, 0.25 * Math.PI, 0.75 * Math.PI); g.stroke(); }
    else if (['worried', 'tired', 'sad', 'cry'].includes(expr)) { g.beginPath(); g.arc(128, my + 22, 24, 1.25 * Math.PI, 1.75 * Math.PI); g.stroke(); }
    else if (expr === 'angry') { g.beginPath(); g.moveTo(104, my + 6); g.lineTo(152, my + 6); g.stroke(); g.beginPath(); g.moveTo(104, my + 6); g.lineTo(112, my - 2); g.stroke(); }
    else { g.beginPath(); g.moveTo(108, my); g.lineTo(148, my); g.stroke(); }
  });
  return (faceCache[k] = t);
}
const HAND_PROPS = {
  phone(p) { box(0.2, 0.36, 0.05, mat(0x1d1f26), 0, -0.86, 0.12, p); box(0.17, 0.3, 0.01, mat(0x6fb6f5, { emissive: 0x6fb6f5, emissiveIntensity: 0.6 }), 0, -0.86, 0.15, p, false); },
  coffee(p) { box(0.2, 0.28, 0.2, mat(0xffffff), 0, -0.86, 0.14, p); box(0.21, 0.08, 0.21, mat(0x9a6a3c), 0, -0.8, 0.14, p); },
  bag(p) { box(0.5, 0.5, 0.36, mat(0xd9b26a), 0, -1.05, 0.12, p); const t = texMat(textTex('$', { w: 64, h: 64, bg: '#d9b26a', fg: '#2f6e3a', border: null })); box(0.3, 0.3, 0.01, t, 0, -1.05, 0.31, p, false); },
  cash(p) { for (let i = 0; i < 3; i++) box(0.34, 0.04, 0.18, mat(0x67c46e), 0, -0.86 + i * 0.045, 0.14, p); },
  flower(p) { box(0.04, 0.4, 0.04, mat(0x3f9a46), 0, -0.7, 0.14, p); box(0.18, 0.18, 0.18, mat(0xf05a8a), 0, -0.46, 0.14, p); },
  book(p) { box(0.34, 0.44, 0.1, mat(0xc0392b), 0, -0.86, 0.14, p); },
  briefcase(p) { box(0.56, 0.42, 0.16, mat(0x5a3b22), 0, -1.08, 0.04, p); box(0.2, 0.06, 0.06, mat(0x2a1a10), 0, -0.85, 0.04, p); },
  sandwich(p) { box(0.5, 0.1, 0.36, mat(0xe8b86a), 0, -0.78, 0.12, p); box(0.54, 0.06, 0.4, mat(0x6cc04a), 0, -0.86, 0.12, p); box(0.5, 0.1, 0.36, mat(0xe8b86a), 0, -0.94, 0.12, p); },
  placard(p, text) { box(0.06, 1.2, 0.06, mat(0x8a5a35), 0, -0.4, 0.16, p); const t = texMat(textTex(text || 'HELP', { w: 256, h: 160, bg: '#fff', fg: '#d62b2b', border: '#d62b2b' })); const s = mat(0xffffff); box(1.0, 0.62, 0.04, [s, s, s, s, t, s], 0, 0.35, 0.2, p); },
  key(p) { box(0.08, 0.26, 0.04, mat(0xf2c94c, { metalness: 0.6, roughness: 0.3 }), 0, -0.9, 0.14, p); box(0.16, 0.16, 0.04, mat(0xf2c94c, { metalness: 0.6, roughness: 0.3 }), 0, -0.74, 0.14, p); },
};
class Blocky {
  constructor(o) {
    this.o = Object.assign({ shirt: '#e23b4b', pants: '#2f4b8a', skin: '#f2c39b', hair: '#3a2a20', shoes: '#2a2a30', hairStyle: 'short', hat: 'none', scale: 1, seed: 1, expr: 'neutral', acc: [] }, o);
    const O = this.o, OL = TOON;
    this.root = new THREE.Group(); scene.add(this.root);
    this.root.scale.setScalar(O.scale);
    this.body = new THREE.Group(); this.root.add(this.body);
    const shirt = mat(O.shirt), pants = mat(O.pants), skin = mat(O.skin), hair = mat(O.hair), shoes = mat(O.shoes);
    const mk = (px, py, parent = this.body) => { const g = new THREE.Group(); g.position.set(px, py, 0); parent.add(g); return g; };
    this.legL = mk(-0.2, 0.86); this.legR = mk(0.2, 0.86);
    for (const L of [this.legL, this.legR]) { box(0.36, 0.74, 0.4, pants, 0, -0.37, 0, L, true, OL); box(0.4, 0.16, 0.5, shoes, 0, -0.78, 0.05, L, true, OL); }
    box(0.88, 0.2, 0.46, pants, 0, 0.92, 0, this.body, true, OL);
    this.chest = mk(0, 1.0);
    this.torso = box(0.9, 0.78, 0.46, shirt, 0, 0.4, 0, this.chest, true, OL);
    const acc = Array.isArray(O.acc) ? O.acc : [O.acc];
    if (acc.includes('tie')) box(0.14, 0.5, 0.02, mat(O.tie || '#c0392b'), 0, 0.45, 0.24, this.chest, false);
    if (acc.includes('suit')) { box(0.92, 0.8, 0.02, mat(O.jacket || '#2c2f45'), 0, 0.4, 0.24, this.chest, false); box(0.3, 0.6, 0.03, mat('#f4f1ea'), 0, 0.5, 0.25, this.chest, false); if (acc.includes('tie')) box(0.12, 0.45, 0.02, mat(O.tie || '#c0392b'), 0, 0.5, 0.27, this.chest, false); }
    if (acc.includes('scarf')) box(0.94, 0.18, 0.5, mat(O.scarf || '#e2394a'), 0, 0.78, 0, this.chest, false);
    if (acc.includes('apron')) box(0.7, 0.9, 0.02, mat('#ffffff'), 0, 0.12, 0.24, this.chest, false);
    this.armL = mk(-0.6, 0.72, this.chest); this.armR = mk(0.6, 0.72, this.chest);
    for (const A of [this.armL, this.armR]) { box(0.3, 0.6, 0.34, acc.includes('suit') ? mat(O.jacket || '#2c2f45') : shirt, 0, -0.27, 0, A, true, OL); box(0.28, 0.24, 0.32, skin, 0, -0.68, 0, A, true, OL); }
    this.head = mk(0, 0.8, this.chest);
    this.faceMat = TOON ? new THREE.MeshToonMaterial({ map: faceTex(O.skin, 'neutral', false, 0), gradientMap: toonGrad }) : new THREE.MeshStandardMaterial({ map: faceTex(O.skin, 'neutral', false, 0), roughness: 0.8 });
    const hm = new THREE.Mesh(boxGeo, [skin, skin, skin, skin, this.faceMat, skin]);
    hm.scale.set(0.74, 0.74, 0.74); hm.position.set(0, 0.39, 0); hm.castShadow = true; this.head.add(hm);
    if (TOON) { const ol = new THREE.Mesh(boxGeo, outlineMat); ol.scale.setScalar(1.1); hm.add(ol); }
    const hs = O.hairStyle;
    if (hs !== 'bald') box(0.8, 0.2, 0.8, hair, 0, 0.8, 0, this.head);
    if (['short', 'long', 'bun', 'spiky'].includes(hs)) { box(0.8, 0.5, 0.18, hair, 0, 0.55, -0.32, this.head); box(0.12, 0.3, 0.8, hair, -0.38, 0.62, 0, this.head); box(0.12, 0.3, 0.8, hair, 0.38, 0.62, 0, this.head); box(0.8, 0.12, 0.2, hair, 0, 0.7, 0.33, this.head); }
    if (hs === 'long') { box(0.84, 0.95, 0.2, hair, 0, 0.25, -0.36, this.head); box(0.14, 0.7, 0.4, hair, -0.4, 0.35, -0.15, this.head); box(0.14, 0.7, 0.4, hair, 0.4, 0.35, -0.15, this.head); }
    if (hs === 'bun') box(0.36, 0.3, 0.36, hair, 0, 0.98, -0.15, this.head);
    if (hs === 'spiky') for (let i = 0; i < 4; i++) { const s = box(0.18, 0.3, 0.18, hair, -0.27 + i * 0.18, 0.98, 0.05, this.head); s.rotation.z = (i - 1.5) * 0.25; }
    if (hs === 'gray') { box(0.14, 0.34, 0.6, mat('#d8d8d8'), -0.39, 0.45, -0.05, this.head); box(0.14, 0.34, 0.6, mat('#d8d8d8'), 0.39, 0.45, -0.05, this.head); }
    const hatC = mat(O.hatColor || '#2d6cdf');
    const hatGold = O.hatColor || '#e8b923';
    if (O.hat === 'cap') { box(0.82, 0.22, 0.82, hatC, 0, 0.86, 0, this.head, true, OL); box(0.8, 0.06, 0.4, hatC, 0, 0.78, 0.5, this.head); }
    if (O.hat === 'top') { const gold = mat(hatGold, { metalness: 0.2, roughness: 0.45 }); box(1.05, 0.08, 1.05, gold, 0, 0.82, 0, this.head, true, OL); box(0.66, 0.78, 0.66, gold, 0, 1.24, 0, this.head, true, OL); box(0.68, 0.14, 0.68, mat('#c0392b'), 0, 0.94, 0, this.head); }
    if (O.hat === 'beanie') { box(0.84, 0.3, 0.84, hatC, 0, 0.84, 0, this.head, true, OL); box(0.18, 0.14, 0.18, mat('#ffffff'), 0, 1.05, 0, this.head); }
    if (O.hat === 'crown') { const gold = mat('#f2c94c', { metalness: 0.5, roughness: 0.35 }); box(0.8, 0.22, 0.8, gold, 0, 0.98, 0, this.head); for (const [dx, dz] of [[-0.3, 0.3], [0.3, 0.3], [0, 0.3], [-0.3, -0.3], [0.3, -0.3]]) box(0.14, 0.2, 0.14, gold, dx, 1.16, dz, this.head); }
    if (O.hat === 'chef') { box(0.8, 0.18, 0.8, mat('#ffffff'), 0, 0.88, 0, this.head); box(0.9, 0.5, 0.9, mat('#ffffff'), 0, 1.2, 0, this.head); }
    if (O.hat === 'police') { box(0.86, 0.26, 0.86, mat('#1f2a44'), 0, 0.88, 0, this.head); box(0.86, 0.06, 0.4, mat('#111111'), 0, 0.78, 0.5, this.head); box(0.18, 0.16, 0.02, mat('#f2c94c'), 0, 0.92, 0.44, this.head); }
    if (O.hat === 'bow') { const b = mat(O.hatColor || '#e2394a'); box(0.22, 0.2, 0.12, b, -0.18, 0.95, -0.05, this.head); box(0.22, 0.2, 0.12, b, 0.18, 0.95, -0.05, this.head); box(0.12, 0.14, 0.14, b, 0, 0.95, -0.05, this.head); }
    if (O.hat === 'hood') box(0.86, 0.6, 0.3, shirt, 0, 0.5, -0.42, this.head);
    if (acc.includes('glasses')) {
      const gm = mat('#16141a'), lens = mat('#cfe9ff', { transparent: true, opacity: 0.25, roughness: 0.1 });
      for (const sx of [-0.125, 0.125]) {
        box(0.2, 0.03, 0.02, gm, sx, 0.505, 0.38, this.head, false); box(0.2, 0.03, 0.02, gm, sx, 0.375, 0.38, this.head, false);
        box(0.03, 0.13, 0.02, gm, sx - 0.1, 0.44, 0.38, this.head, false); box(0.03, 0.13, 0.02, gm, sx + 0.1, 0.44, 0.38, this.head, false);
        box(0.18, 0.11, 0.01, lens, sx, 0.44, 0.377, this.head, false);
      }
      box(0.06, 0.025, 0.02, gm, 0, 0.46, 0.38, this.head, false);
    }
    if (acc.includes('shades')) { const gm = mat('#0c0c0e', { roughness: 0.2 }); box(0.62, 0.14, 0.03, gm, 0, 0.45, 0.385, this.head, false); }
    if (acc.includes('mustache')) box(0.3, 0.07, 0.03, mat(O.hair === '#d8d8d8' ? '#bdbdbd' : '#5a5a5a'), 0, 0.27, 0.38, this.head, false);
    if (acc.includes('beard')) box(0.7, 0.22, 0.1, hair, 0, 0.12, 0.34, this.head, false);
    this.hand = new THREE.Group(); this.armR.add(this.hand);
    this.handL = new THREE.Group(); this.armL.add(this.handL);
    if (O.hold && HAND_PROPS[O.hold]) HAND_PROPS[O.hold](this.hand, O.holdText);
    this.expr = O.expr; this.mouth = 0; this.blinkSeed = O.seed * 1.37;
  }
  rest() {
    for (const p of [this.legL, this.legR, this.armL, this.armR, this.head, this.chest]) p.rotation.set(0, 0, 0);
    this.armL.rotation.z = -0.06; this.armR.rotation.z = 0.06;
    this.body.position.set(0, 0, 0); this.body.rotation.set(0, 0, 0);
  }
  walk(phase, amt) {
    const s = Math.sin(phase) * 0.62 * amt;
    this.legL.rotation.x = s; this.legR.rotation.x = -s;
    this.armL.rotation.x = -s * 0.85; this.armR.rotation.x = s * 0.85;
    this.body.position.y = Math.abs(Math.cos(phase)) * 0.06 * amt;
    this.chest.rotation.y = Math.sin(phase) * 0.06 * amt;
    this.head.rotation.z = Math.sin(phase) * 0.02 * amt;
  }
  face(t, expr, mouth = 0) {
    const blink = ((t + this.blinkSeed) % 3.4) < 0.11 && !['shock', 'sleep', 'happy'].includes(expr);
    const tx = faceTex(this.o.skin, expr, blink, mouth);
    if (this.faceMat.map !== tx) { this.faceMat.map = tx; this.faceMat.needsUpdate = true; }
  }
  place(x, z, facing) { this.root.position.set(x, 0, z); this.root.rotation.y = facing; }
  headWorld() { return this.head.localToWorld(V(0, 0.4, 0)); }
  topWorld() { return this.head.localToWorld(V(0, (['top', 'chef'].includes(this.o.hat) ? 1.75 : this.o.hat === 'crown' ? 1.35 : 1.08), 0)); }
  get visible() { return this.root.visible; } set visible(v) { this.root.visible = v; }
}

// cast from story
const SKINS = ['#f6d1ad', '#eab78d', '#c98d5f', '#9b6640', '#6e4a33', '#f2c39b'];
const SHIRTS = ['#e85a5a', '#4b8ef0', '#47c27a', '#f5b942', '#a46ee8', '#f07b3c', '#37bcc9', '#ee6fa8', '#f4f1ea', '#5b6475'];
const PANTS = ['#2f4b8a', '#3a3d47', '#6b5641', '#2f6e59', '#8a8f9a', '#1f2a44'];
const HAIRS = ['#2b1e17', '#4a3222', '#121014', '#a8743a', '#d8b26a', '#6b3f28'];
const HSTYLES = ['short', 'short', 'long', 'bun', 'bald', 'short', 'long', 'spiky'];
const HATS = ['none', 'none', 'none', 'cap', 'none', 'beanie', 'none', 'bow'];
const CAST = {};
let ci = 0;
for (const [id, c] of Object.entries(STORY.cast || {})) {
  CAST[id] = new Blocky({ ...c, seed: 3 + ci * 7, scale: c.kid ? 0.78 : (c.scale || 1) });
  CAST[id].id = id; CAST[id].visible = false; ci++;
}
const crowdR = rng(hashStr(STORY.title || 'town'));
const CROWD = [];
const premise = STORY.world.float || null;
function premiseValue(i) {
  if (!premise) return null;
  if (premise.values && premise.values.length) return premise.values[i % premise.values.length];
  const r = rng(i * 9301 + 17)();
  const lo = premise.min ?? 1, hi = premise.max ?? 9999;
  const v = Math.round(lo * Math.pow(hi / Math.max(1, lo), r ** 1.6));
  return (premise.prefix || '') + v.toLocaleString('en-US') + (premise.suffix || '');
}
for (let i = 0; i < 56; i++) {
  const c = new Blocky({ shirt: SHIRTS[Math.floor(crowdR() * SHIRTS.length)], pants: PANTS[Math.floor(crowdR() * PANTS.length)], skin: SKINS[Math.floor(crowdR() * SKINS.length)], hair: HAIRS[Math.floor(crowdR() * HAIRS.length)], hairStyle: HSTYLES[Math.floor(crowdR() * HSTYLES.length)], hat: HATS[Math.floor(crowdR() * HATS.length)], hatColor: SHIRTS[Math.floor(crowdR() * SHIRTS.length)], seed: 20 + i, scale: crowdR() < 0.12 ? 0.78 : 0.9 + crowdR() * 0.16, acc: crowdR() < 0.15 ? ['glasses'] : [] });
  c.visible = false;
  CROWD.push({ c, ph: crowdR() * 6.28, speed: 1.15 + crowdR() * 0.5, x0: crowdR() * 100 - 50, dir: crowdR() < 0.5 ? 1 : -1, lane: Math.floor(crowdR() * 10), jit: crowdR() - 0.5, stopAt: 0.2 + crowdR() * 2.2, value: premiseValue(i), idx: i });
}

// ---------------------------------------------------------------- floats (labels over heads)
const floatRoot = $('floats');
const floatPool = [];
function floatEl(i) {
  while (floatPool.length <= i) { const d = document.createElement('div'); d.className = 'fl'; floatRoot.appendChild(d); floatPool.push(d); }
  return floatPool[i];
}
let floatN = 0;
function projectPt(v) { const p = v.clone().project(camera); return [(p.x + 1) / 2 * BW, (1 - p.y) / 2 * BH, p.z]; }
function drawFloat(worldPos, text, { color, big = false, alpha = 1, pop = 1 } = {}) {
  if (text == null || text === '') return;
  const [x, y, z] = projectPt(worldPos);
  if (z > 1 || z < -1 || x < -200 || x > BW + 200 || y < -100 || y > BH + 100) return;
  const dist = camera.position.distanceTo(worldPos);
  const s = clamp(5.5 / dist, 0.16, big ? 1.5 : 1.15) * pop;
  if (s < 0.2) return;
  const el = floatEl(floatN++);
  if (el.textContent !== String(text)) el.textContent = text;
  el.className = 'fl' + (big ? ' big' : '');
  el.style.background = color || (premise && premise.color) || '#1fb35c';
  el.style.opacity = alpha;
  el.style.transform = `translate(${x}px,${y}px) translate(-50%,-100%) scale(${s})`;
  el.style.zIndex = Math.round(1000 - dist * 10);
}
function endFloats() { for (let i = floatN; i < floatPool.length; i++) floatPool[i].style.opacity = 0; floatN = 0; }

// ---------------------------------------------------------------- actions
const STRIDE = 1.45;
const SX = ASPECT < 0.8 ? 0.72 : 1;
const SLOT_X = { center: 0, left: -1.3 * SX, right: 1.3 * SX, farleft: -2.6 * SX, farright: 2.6 * SX, back: 0, backleft: -1.5 * SX, backright: 1.5 * SX };
const SLOT_Z = { back: -1.6, backleft: -1.4, backright: -1.4 };
function facingAngle(f, me, others) {
  if (typeof f === 'number') return f * Math.PI / 180;
  switch (f) {
    case 'left': return -Math.PI / 2; case 'right': return Math.PI / 2; case 'back': return Math.PI; case 'cam': case 'front': return 0;
    case 'other': {
      const o = others.find(a => a !== me);
      if (!o) return 0;
      return Math.atan2(o.x - me.x, o.z - me.z);
    }
    default: return 0;
  }
}
// returns world x offset driven by locomotion
function locomotion(a, lt, d) {
  const sp = a.do === 'run' ? 3.4 : 1.3;
  const dir = a.facing === 'left' ? -1 : 1;
  if (a.do === 'walk' || a.do === 'run') { const D = (lt - d * 0.5) * sp; return { dx: dir * D, phase: lt * sp * Math.PI * 2 / STRIDE, amt: a.do === 'run' ? 1.35 : 1 }; }
  if (a.do === 'enter') { const tStop = Math.min(d * 0.55, 2.2); const u = clamp(lt / tStop); const D = -(1 - (1 - u) * (1 - u)) * 0 - (1 - u) ** 2 * tStop * sp * 0.5; const amt = 1 - smooth((lt - tStop + 0.4) / 0.4); return { dx: dir * D, phase: (lt < tStop ? lt : tStop) * sp * Math.PI * 2 / STRIDE, amt: clamp(amt) }; }
  if (a.do === 'exit') { const t0 = Math.min(d * 0.3, 0.8); const D = Math.max(0, lt - t0); return { dx: dir * D * D / (D + 0.6) * sp * 1.2, phase: D * sp * Math.PI * 2 / STRIDE, amt: smooth(D / 0.4) }; }
  if (a.do === 'stop') { const tStop = Math.min(d * 0.6, 2.5); const D = lt < tStop ? lt - tStop : 0; const amt = lt < tStop - 0.6 ? 1 : 1 - smooth((lt - (tStop - 0.6)) / 0.6); return { dx: dir * D * sp * 0.8, phase: Math.min(lt, tStop) * sp * Math.PI * 2 / STRIDE, amt }; }
  return { dx: 0, phase: 0, amt: 0 };
}
function gesture(c, a, lt, d, speaking) {
  const t = lt;
  switch (a.do) {
    case 'talk': case 'explain':
      c.armR.rotation.x = -0.6 - 0.25 * Math.sin(t * 3.1); c.armR.rotation.z = 0.25;
      c.armL.rotation.x = -0.2 - 0.15 * Math.sin(t * 2.3 + 1); c.head.rotation.x = 0.04 * Math.sin(t * 4.3); break;
    case 'wave': c.armR.rotation.z = 2.6 + 0.35 * Math.sin(t * 9); c.armR.rotation.x = 0; c.head.rotation.z = 0.06; break;
    case 'point': { const u = easeOut(t / 0.3); c.armR.rotation.x = -1.5 * u; c.armR.rotation.z = 0.05; break; }
    case 'pointup': { const u = easeOut(t / 0.3); c.armR.rotation.z = 2.9 * u; break; }
    case 'shock': { const u = easeOut(t / 0.25); c.armL.rotation.z = -0.9 * u; c.armR.rotation.z = 0.9 * u; c.armL.rotation.x = c.armR.rotation.x = -0.4 * u; c.body.position.z = -0.25 * u; c.head.rotation.x = -0.12 * u; c.body.position.y = 0.12 * Math.max(0, Math.sin(clamp(t / 0.3) * Math.PI)); break; }
    case 'cheer': { const b = Math.abs(Math.sin(t * 6)); c.armL.rotation.z = -2.7; c.armR.rotation.z = 2.7; c.armL.rotation.x = c.armR.rotation.x = 0.1 * Math.sin(t * 6); c.body.position.y = b * 0.22; c.legL.rotation.x = -b * 0.3; c.legR.rotation.x = -b * 0.3; break; }
    case 'sad': c.head.rotation.x = 0.35; c.chest.rotation.x = 0.12; c.armL.rotation.z = -0.02; c.armR.rotation.z = 0.02; c.body.position.y = -0.04; break;
    case 'cry': c.head.rotation.x = 0.3; c.armL.rotation.x = c.armR.rotation.x = -2.2; c.armL.rotation.z = 0.35; c.armR.rotation.z = -0.35; c.chest.rotation.x = 0.1 + 0.03 * Math.sin(t * 9); break;
    case 'jump': { const p = (t * 1.6) % 1; const h = Math.sin(p * Math.PI); c.body.position.y = h * 0.8; c.armL.rotation.z = -1.4 * h - 0.2; c.armR.rotation.z = 1.4 * h + 0.2; c.legL.rotation.x = c.legR.rotation.x = -0.3 * h; break; }
    case 'shrug': { const u = Math.sin(clamp(t / 0.9) * Math.PI); c.armL.rotation.z = -0.5 * u - 0.1; c.armR.rotation.z = 0.5 * u + 0.1; c.armL.rotation.x = c.armR.rotation.x = -0.9 * u; c.head.rotation.z = 0.15 * u; c.chest.position.y = 1.0 + 0.06 * u; break; }
    case 'dance': { c.body.position.y = Math.abs(Math.sin(t * 5)) * 0.15; c.body.rotation.y = Math.sin(t * 2.5) * 0.4; c.armL.rotation.z = -1.2 - Math.sin(t * 5) * 0.6; c.armR.rotation.z = 1.2 - Math.sin(t * 5) * 0.6; c.legL.rotation.x = Math.sin(t * 5) * 0.3; c.legR.rotation.x = -Math.sin(t * 5) * 0.3; break; }
    case 'look': c.head.rotation.y = Math.sin(t * 1.4) * 0.7; c.head.rotation.x = -0.05; break;
    case 'lookup': c.head.rotation.x = -0.45 * easeOut(t / 0.5); break;
    case 'think': c.armR.rotation.x = -2.2; c.armR.rotation.z = -0.55; c.head.rotation.z = 0.12; c.head.rotation.x = -0.12; break;
    case 'sit': c.legL.rotation.x = c.legR.rotation.x = -1.5; c.body.position.y = -0.3; c.body.position.z = -0.1; c.armL.rotation.x = c.armR.rotation.x = -0.5; break;
    case 'hold': case 'show': c.armR.rotation.x = -1.2 - 0.04 * Math.sin(t * 2); c.armR.rotation.z = 0.1; break;
    case 'count': c.armR.rotation.x = -1.1; c.armL.rotation.x = -1.0; c.armL.rotation.z = 0.35; c.head.rotation.x = 0.28; c.armR.rotation.y = 0.2 * Math.sin(t * 7); break;
    case 'sleep': c.head.rotation.x = 0.25; c.head.rotation.z = 0.15 + 0.04 * Math.sin(t * 2); break;
    case 'angry': c.armL.rotation.z = -0.35; c.armR.rotation.z = 0.35; c.armL.rotation.x = c.armR.rotation.x = -0.3; c.body.position.y = 0.03 * Math.abs(Math.sin(t * 14)); break;
    case 'idle': default:
      c.chest.rotation.x = 0.015 * Math.sin(t * 1.8); c.head.rotation.y = 0.12 * noise1(t * 0.4, c.o.seed); c.head.rotation.x = 0.03 * noise1(t * 0.5, c.o.seed + 2);
      if (speaking) { c.armR.rotation.x = -0.35 - 0.18 * Math.sin(t * 3.1); c.armR.rotation.z = 0.2; }
  }
  if (a.hold && c.o.hold && !['wave', 'cheer', 'pointup'].includes(a.do) && a.do !== 'hold') { c.armR.rotation.x = Math.min(c.armR.rotation.x, -0.5); }
}
const DEFAULT_EXPR = { shock: 'shock', cheer: 'happy', sad: 'sad', cry: 'cry', angry: 'angry', sleep: 'sleep', dance: 'happy', wave: 'smile', think: 'neutral', jump: 'happy', shrug: 'neutral', count: 'smile' };

// ---------------------------------------------------------------- camera
// presets: dist (to focus), pitch, yaw offset, fov, focus height
const CAMS = {
  establish: { dist: 24, pitch: 36, yaw: -58, fov: 48, fy: 0.5 },
  wide:      { dist: 11.5, pitch: 12, yaw: -20, fov: 42, fy: 1.3 },
  medium:    { dist: 7.4, pitch: 5, yaw: 16, fov: 36, fy: 1.55 },
  two:       { dist: 7, pitch: 6, yaw: 0, fov: 36, fy: 1.65 },
  close:     { dist: 6.3, pitch: 3, yaw: 18, fov: 30, fy: 2.0 },
  extreme:   { dist: 4.3, pitch: 1, yaw: 10, fov: 28, fy: 2.15 },
  low:       { dist: 6.6, pitch: -13, yaw: 20, fov: 44, fy: 1.75 },
  high:      { dist: 11, pitch: 55, yaw: 10, fov: 40, fy: 0.8 },
  feet:      { dist: 3.6, pitch: 4, yaw: 70, fov: 30, fy: 0.5 },
  over:      { dist: 3.6, pitch: 6, yaw: 0, fov: 34, fy: 1.95 },
  pov:       { dist: 0, pitch: 0, yaw: 0, fov: 42, fy: 2.1 },
};
function clampToSet(target, pos) {
  const b = CUR_SET && CUR_SET.bounds; if (!b) return pos;
  // walk back along the ray toward the target until the camera is inside the set
  let k = 1;
  for (let i = 0; i < 40; i++) {
    const p = target.clone().lerp(pos, k);
    if (p.x >= b.x[0] && p.x <= b.x[1] && p.z >= b.z[0] && p.z <= b.z[1] && p.y >= b.y[0] && p.y <= b.y[1]) return p;
    k *= 0.93;
  }
  return target.clone().lerp(pos, k);
}
function placeCam(target, dist, yawDeg, pitchDeg, fov) {
  const y = yawDeg * Math.PI / 180, p = pitchDeg * Math.PI / 180;
  const dd = dist * (ASPECT > 1 ? 0.72 : ASPECT > 0.8 ? 0.85 : 1);
  const pos = V(target.x + dd * Math.cos(p) * Math.sin(y), target.y + dd * Math.sin(p), target.z + dd * Math.cos(p) * Math.cos(y));
  camera.position.copy(clampToSet(target, pos));
  camera.fov = ASPECT > 1 ? fov * 0.78 : fov; camera.lookAt(target);
}

// ---------------------------------------------------------------- overlays
let capLast = null;
function drawCaption(T) {
  const capEl = $('cap');
  if (TL.captions_off) { capEl.style.opacity = 0; return; }
  const c = TL.captions.find(c => T >= c.t && T < c.e);
  if (!c) { capEl.style.opacity = 0; return; }
  const shot = TL.shots[c.shot] || TL.shots[0];
  const keys = (shot.keys || []).map(k => k.toUpperCase());
  capEl.style.top = (TL.caption_y || (ASPECT < 0.8 ? 0.64 : 0.8)) * 100 + '%';
  capEl.style.fontSize = (ASPECT < 0.8 ? 92 : 74) + 'px';
  if (capLast !== c) { capEl.innerHTML = c.words.map((w, i) => `<span data-i="${i}" class="${keys.includes(w.w.replace(/[^A-Z0-9'$%]/g, '')) ? 'key' : ''}">${w.w}</span>`).join(''); capLast = c; }
  const age = T - c.t;
  capEl.style.opacity = clamp(age / 0.06);
  capEl.style.transform = `translate(-50%,-50%) scale(${0.86 + 0.14 * easeOut(age / 0.14)})`;
  capEl.querySelectorAll('span').forEach((sp, i) => {
    const w = c.words[i]; const on = T >= w.t - 0.03;
    sp.style.opacity = on ? 1 : 0.55;
    sp.style.transform = `scale(${on ? 1 + 0.1 * Math.max(0, 1 - (T - w.t) / 0.18) : 0.96})`;
  });
}
function wordTime(s, w, def) {
  if (w == null) return def;
  if (typeof w === 'number') return s.words[Math.min(w, s.words.length - 1)]?.t ?? def;
  const W = String(w).toUpperCase(); const x = s.words.find(q => q.w.replace(/[^A-Z0-9'$%]/g, '') === W.replace(/[^A-Z0-9'$%]/g, ''));
  return x ? x.t : def;
}
function fmtCount(from, to, u, tmpl) {
  const v = Math.round(lerp(from, to, u));
  const s = Math.abs(v).toLocaleString('en-US');
  return (tmpl || '{n}').replace('{n}', (v < 0 ? '-' : '') + s);
}
function drawOverlay(sp, s, lt, T) {
  for (const id of ['big', 'chip', 'stamp', 'title', 'z0', 'z1', 'z2']) $(id).style.opacity = 0;
  const o = sp.overlay; if (!o || !o.type) return;
  const t0 = wordTime(s, o.at, s.line_start + 0.2) - s.start - (o.from != null && o.to != null ? 0 : 0.08);
  const u = lt - t0; if (u < 0) return;
  const k = easeOut(u / 0.28);
  const counting = o.from != null && o.to != null;
  const cu = easeOut(u / (o.dur || 1.4));
  const val = counting ? fmtCount(o.from, o.to, cu, o.text && o.text.includes('{n}') ? o.text : (o.prefix || '') + '{n}' + (o.suffix || '')) : (o.text || '');
  if (o.type === 'bignum') { const e = $('big'); e.textContent = val; e.style.opacity = k; e.style.color = o.color || '#fff'; e.style.transform = `translate(-50%,-50%) scale(${1.3 - 0.3 * k})`; e.style.fontSize = (String(val).length > 6 ? 170 : String(val).length > 4 ? 230 : 300) + 'px'; }
  if (o.type === 'chip') { const e = $('chip'); $('chipt').textContent = (o.label || '').toUpperCase(); $('chipv').textContent = val; e.style.opacity = k; e.style.transform = `translate(-50%,0) scale(${0.85 + 0.15 * k})`; }
  if (o.type === 'stamp') { const e = $('stamp'); e.textContent = val.toUpperCase(); const kk = easeOut(u / 0.18); e.style.opacity = kk; e.style.transform = `translate(-50%,-50%) rotate(-8deg) scale(${2.2 - 1.2 * kk})`; if (o.color) { e.style.borderColor = o.color; e.style.color = o.color; } }
  if (o.type === 'title') { const e = $('title'); e.innerHTML = `${val}${o.sub ? `<small>${o.sub}</small>` : ''}`; e.style.opacity = k; e.style.transform = `translate(-50%,-50%) scale(${0.9 + 0.1 * k})`; }
  if (o.type === 'zzz') {
    const who = CAST[o.over] || CAST[sp.focus]; if (!who) return;
    const [hx, hy] = projectPt(who.headWorld());
    for (let i = 0; i < 3; i++) { const z = $('z' + i); const uu = ((lt * 0.7 + i / 3) % 1); z.style.opacity = Math.sin(uu * Math.PI); z.style.transform = `translate(${hx - 40 - uu * 150}px,${hy - 60 - uu * 230}px) translate(-50%,-50%) scale(${0.8 + uu * 0.9}) rotate(${-12 + uu * 18}deg)`; }
  }
}

// ---------------------------------------------------------------- per-shot render
const GRADES = { tense: 'rgba(40,50,90,.35)', night: 'rgba(40,52,140,.42)', gloomy: 'rgba(60,70,90,.25)', golden: 'rgba(255,150,80,.10)' };
function renderShot(si, T) {
  const s = TL.shots[si], sp = STORY.shots[si];
  const lt = T - s.start, d = Math.max(0.1, s.end - s.start);
  const set = useSet(sp.set || STORY.world.set);
  // ---- cast
  for (const c of Object.values(CAST)) c.visible = false;
  const actors = (sp.actors || []).filter(a => CAST[a.who]);
  const placed = actors.map((a, i) => {
    const slot = a.at || (actors.length === 1 ? 'center' : i === 0 ? 'left' : i === 1 ? 'right' : ['backleft', 'backright', 'back'][i % 3]);
    let x = typeof slot === 'number' ? slot : (SLOT_X[slot] ?? 0);
    if (ASPECT < 0.8 && actors.length === 2 && typeof slot !== 'number' && (slot === 'left' || slot === 'right')) x *= 0.78;
    const z = SLOT_Z[slot] ?? 0;
    return { a, c: CAST[a.who], x, z, facing: a.facing || (a.do === 'walk' || a.do === 'run' || a.do === 'enter' || a.do === 'exit' || a.do === 'stop' ? 'right' : (actors.length > 1 ? 'other' : 'cam')) };
  });
  let speakerC = null;
  for (const p of placed) {
    const { a, c } = p;
    const lo = locomotion({ ...a, facing: p.facing }, lt, d);
    p.wx = p.x + lo.dx; p.wz = p.z;
    c.visible = true; c.rest();
    let ang = facingAngle(p.facing, { x: p.wx, z: p.wz }, placed.filter(q => q !== p).map(q => ({ x: q.x, z: q.z })));
    // cheat to camera: people talking to each other open up toward the lens, like on a real set
    if (p.facing === 'other' && ['two', 'medium', 'wide', 'close'].includes(sp.camera)) ang *= 0.62;
    c.place(p.wx, p.wz, ang);
    if (lo.amt > 0.01) c.walk(lo.phase, lo.amt);
    const speaking = s.speaker === a.who && T >= s.line_start && T <= s.line_end + 0.05;
    if (lo.amt < 0.6 || a.do === 'talk') gesture(c, a, lt, d, speaking);
    let mouth = 0;
    if (speaking && s.env) { const fi = Math.floor((T - s.line_start) * TL.fps); const m = s.env[fi] || 0; mouth = m > 0.12 ? m : 0; speakerC = c; }
    const ex = a.expr || DEFAULT_EXPR[a.do] || 'neutral';
    const ex2 = a.expr2 && lt > wordTime(s, a.expr2At, s.line_end) - s.start ? a.expr2 : ex;
    c.face(T, ex2, mouth);
  }
  // ---- focus & camera
  const fp = placed.find(p => p.a.who === sp.focus) || placed[0];
  const camName = CAMS[sp.camera] ? sp.camera : (placed.length ? 'medium' : 'wide');
  const C = CAMS[camName];
  let target;
  if (camName === 'two' && placed.length > 1) { const a = placed[0], b = placed[1]; target = V((a.wx + b.wx) / 2, C.fy, (a.wz + b.wz) / 2); }
  else if (fp && camName !== 'establish') target = V(fp.wx, C.fy * fp.c.o.scale, fp.wz);
  else target = V(0, C.fy, 0);
  let dist = C.dist, yaw = C.yaw + (sp.yaw || 0), pitch = C.pitch, fov = C.fov;
  if (fp && (fp.a.do === 'walk' || fp.a.do === 'run') && camName !== 'establish') yaw += (fp.facing === 'left' ? -1 : 1) * 38;
  if (camName === 'two' && placed.length > 1) {
    if (ASPECT < 0.8 && !sp.yaw) yaw += 30;
    const yr = yaw * Math.PI / 180, dx = placed[0].wx - placed[1].wx, dz = placed[0].wz - placed[1].wz;
    const span = Math.abs(dx * Math.cos(yr) - dz * Math.sin(yr)) + 1.25;
    dist = Math.max(dist * 0.75, span / (2 * Math.tan(fov * Math.PI / 360) * ASPECT));
  }
  const k = ease(lt / d);
  switch (sp.move) {
    case 'push': dist *= lerp(1.18, 0.86, k); break;
    case 'pull': dist *= lerp(0.82, 1.25, k); pitch += 6 * k; break;
    case 'orbit': yaw += lerp(-24, 24, k); break;
    case 'pan': yaw += lerp(-12, 12, k); target.x += lerp(-0.6, 0.6, k); break;
    case 'crane': pitch = lerp(pitch, pitch + 28, k); dist *= lerp(1, 1.8, k); break;
    case 'drop': pitch = lerp(pitch + 30, pitch, easeOut(lt / Math.min(d, 2))); dist *= lerp(1.8, 1, easeOut(lt / Math.min(d, 2))); break;
    case 'zoom': fov *= lerp(1, 0.72, k); break;
    case 'snap': fov *= lt < 0.18 ? lerp(1.35, 1, easeOut(lt / 0.18)) : 1; break;
    default: dist *= lerp(1.03, 0.98, k);
  }
  if (camName === 'over' && placed.length > 1 && fp) {
    const other = placed.find(p => p !== fp);
    const dir = V(fp.wx - other.wx, 0, fp.wz - other.wz).normalize();
    camera.position.set(other.wx - dir.x * 1.4 + dir.z * 0.6, 2.35, other.wz - dir.z * 1.4 - dir.x * 0.6 + 0.4);
    camera.fov = fov; camera.lookAt(V(fp.wx, 1.95 * fp.c.o.scale, fp.wz));
  } else if (camName === 'pov' && placed.length > 1 && fp) {
    const other = placed.find(p => p !== fp); other.c.visible = false;
    camera.position.set(other.wx, 2.3, other.wz + 0.05); camera.fov = fov; camera.lookAt(V(fp.wx, 1.9 * fp.c.o.scale, fp.wz));
  } else placeCam(target, dist, yaw, pitch, fov);
  // organic handheld drift
  const hh = sp.move === 'shake' ? 0.06 : 0.012;
  camera.position.add(V(noise1(T * (sp.move === 'shake' ? 9 : 0.9), 1) * hh * 4, noise1(T * (sp.move === 'shake' ? 11 : 0.7), 5) * hh * 3, 0));
  if (sp.fx && sp.fx.includes('shake')) { const st = wordTime(s, sp.fxAt, s.start + 0.2) - s.start; if (lt > st) { const a = 0.07 * Math.exp(-(lt - st) * 2.5); camera.position.add(V(Math.sin(T * 47) * a, Math.sin(T * 53) * a, 0)); } }
  camera.aspect = ASPECT; camera.updateProjectionMatrix(); camera.updateMatrixWorld();
  window.__cam = { cam: camName, pos: camera.position.toArray().map(v => +v.toFixed(2)), target: target.toArray().map(v => +v.toFixed(2)), fov: camera.fov, dist, set: set.name };
  setMood(sp.mood || 'day', target);
  if (['close', 'extreme', 'over', 'pov'].includes(camName)) fill.intensity *= (sp.mood === 'night' || sp.mood === 'tense') ? 2.0 : 1.3;
  // ---- crowd
  const crowdN = { none: 0, few: 10, some: 22, busy: 44 }[sp.crowd || (set.indoor ? 'none' : 'some')] ?? 22;
  const behave = sp.crowdDo || 'walk';
  const focusW = fp ? V(fp.wx, 1.3, fp.wz) : target;
  let fi = 0;
  const hideZones = placed.map(p => ({ x: p.wx, z: p.wz }));
  for (let i = 0; i < CROWD.length; i++) {
    const P = CROWD[i], c = P.c;
    if (i >= crowdN || (!set.lanes.length && behave === 'walk')) { c.visible = false; continue; }
    c.rest(); c.visible = true;
    let x, z, face, amt = 0, phase = 0;
    const range = 30;
    const center = target.x;
    if (behave === 'walk' || behave === 'stop') {
      const lane = set.lanes[P.lane % set.lanes.length];
      let D = (T + 7) * P.speed;
      if (behave === 'stop') { const st = P.stopAt; const Tl = lt; const u = Math.min(Math.max(0, Tl - st), 0.7); D = (s.start + 7 + Math.min(Tl, st)) * P.speed + (u - u * u / 1.4) * P.speed; amt = Tl < st ? 1 : 1 - u / 0.7; }
      else amt = 1;
      x = P.x0 + P.dir * D; x = ((x - center + range) % (2 * range) + 2 * range) % (2 * range) - range + center;
      z = lane.z + P.jit * lane.w * 2;
      face = P.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
      phase = P.ph + D * Math.PI * 2 / STRIDE;
      // part around actors
      for (const h of hideZones) { const dx = x - h.x; if (Math.abs(z - h.z) < 1.1) z += Math.sign(z - h.z || 1) * Math.exp(-dx * dx / 2.0) * 1.2; }
    } else {
      const spot = set.spots[i % set.spots.length];
      const ring = Math.floor(i / set.spots.length);
      x = target.x + spot[0] * (1 + ring * 0.55) + P.jit * 0.6; z = spot[1] * (1 + ring * 0.5) - ring * 0.6;
      face = Math.atan2(focusW.x - x, focusW.z - z);
    }
    let hidden = false;
    for (const h of hideZones) if (Math.abs(x - h.x) < 0.85 && Math.abs(z - h.z) < 0.85) hidden = true;
    const np = V(x, 1.2, z); const dN = camera.position.distanceTo(np), dF = camera.position.distanceTo(focusW);
    const pr = np.clone().project(camera);
    const tanH = Math.tan(camera.fov * Math.PI / 360) * camera.aspect;
    const halfW = 0.8 / (Math.max(0.3, dN) * tanH);
    if (dN < 1.8 || (dN < dF - 0.6 && Math.abs(pr.x) - halfW < 1.05 && pr.z < 1)) hidden = true;
    c.visible = !hidden;
    if (hidden) continue;
    c.place(x, z, face);
    if (amt > 0.01) c.walk(phase, amt);
    let ex = 'neutral';
    if (behave === 'stare' || behave === 'stop') { ex = sp.crowdExpr || 'shock'; if (amt < 0.9) { const ang = Math.atan2(focusW.x - x, focusW.z - z) - face; c.head.rotation.y = clamp(Math.atan2(Math.sin(ang), Math.cos(ang)), -1.2, 1.2) * (1 - amt); } }
    if (behave === 'cheer') { gesture(c, { do: 'cheer' }, lt + P.ph, d, false); ex = 'happy'; }
    if (behave === 'laugh') { ex = 'happy'; c.chest.rotation.x = -0.1 + 0.05 * Math.sin((lt + P.ph) * 14); }
    if (behave === 'sad') { gesture(c, { do: 'sad' }, lt, d, false); ex = 'sad'; }
    if (sp.crowdExpr) ex = sp.crowdExpr;
    c.face(T + P.ph, ex, 0);
    if (premise && sp.floats !== 'off' && sp.floats !== 'heroes') drawFloat(c.topWorld().add(V(0, 0.25, 0)), P.value, { alpha: 1 });
  }
  // ---- floats over cast
  if (sp.floats !== 'off') {
    for (const p of placed) {
      const ov = (sp.floatText || {})[p.a.who];
      const base = ov != null ? ov : (STORY.cast[p.a.who].float ?? (premise ? premiseValue(hashStr(p.a.who)) : null));
      if (base == null || (p.c === CAST[pov_hidden(placed, camName, fp)])) continue;
      let text = base;
      const cnt = (sp.floatCount || {})[p.a.who];
      if (cnt && cnt.from != null) { const st = wordTime(s, cnt.at, s.start) - s.start; text = fmtCount(cnt.from, cnt.to, easeOut((lt - st) / (cnt.dur || 1.5)), cnt.text || ((premise && premise.prefix) || '') + '{n}' + ((premise && premise.suffix) || '')); }
      const pop = 1 + 0.25 * Math.max(0, 1 - lt / 0.25);
      // a big on-screen number or chip already carries the value: keep the frame clean
      const ovl = sp.overlay;
      if (ovl && ['bignum', 'chip', 'stamp'].includes(ovl.type) && lt > wordTime(s, ovl.at, s.line_start + 0.2) - s.start - 0.1 && (p.a.who === sp.focus || placed.length === 1)) continue;
      if (p.c.visible) drawFloat(p.c.topWorld().add(V(0, 0.25, 0)), text, { big: true, color: (sp.floatColor || {})[p.a.who], pop });
    }
  }
  return { s, sp, lt, d, target };
}
function pov_hidden(placed, camName, fp) { if (camName === 'pov' && placed.length > 1) { const o = placed.find(p => p !== fp); return o ? o.a.who : null; } return null; }

window.renderFrame = (T) => {
  let si = TL.shots.findIndex(s => T >= s.start && T < s.end);
  if (si < 0) si = T < 0 ? 0 : TL.shots.length - 1;
  const r = renderShot(si, T);
  renderer.render(scene, camera);
  endFloats();
  drawCaption(T);
  drawOverlay(r.sp, r.s, r.lt, T);
  // grading & fx
  $('grade').style.background = GRADES[r.sp.mood] || 'transparent';
  $('grade').style.opacity = GRADES[r.sp.mood] ? 1 : 0;
  const fx = r.sp.fx || [];
  const fxT = wordTime(r.s, r.sp.fxAt, r.s.line_start) - r.s.start;
  $('red').style.opacity = fx.includes('alarm') && r.lt > fxT ? (Math.sin((r.lt - fxT) * Math.PI * 4) > 0 ? 0.3 : 0.04) : 0;
  $('white').style.opacity = fx.includes('flash') && r.lt > fxT ? Math.max(0, 1 - (r.lt - fxT) / 0.25) * 0.85 : 0;
  $('bars').style.opacity = fx.includes('bars') ? 1 : 0;
  $('vig').style.opacity = fx.includes('vignette') ? 1.6 : 1;
  // punch-in on every cut
  const pin = r.lt < 0.22 && si > 0 ? 1 + 0.035 * (1 - easeOut(r.lt / 0.22)) : 1;
  canvasEl.style.transform = `scale(${pin})`; canvasEl.style.transformOrigin = '50% 45%';
  const fade = T < 0.4 ? 1 - T / 0.4 : T > TL.total - 1.2 ? clamp((T - (TL.total - 1.2)) / 1.0) : 0;
  $('fade').style.opacity = fade;
  return si;
};
// warm up every set used so textures/shaders compile before frame 0
for (const sp of STORY.shots) useSet(sp.set || STORY.world.set);
useSet(STORY.shots[0]?.set || STORY.world.set);
await document.fonts.ready;
for (const sp of new Set(STORY.shots.map(s => s.set || STORY.world.set))) { useSet(sp); renderer.compile(scene, camera); }
window.__probe = (id) => { const c = CAST[id]; const a = projectPt(c.head.localToWorld(V(0, 0.02, 0))), b = projectPt(c.head.localToWorld(V(0, 0.76, 0))); return { bottom: a, top: b, fov: camera.fov, aspect: camera.aspect, cam: camera.position.toArray(), headW: c.head.localToWorld(V(0, 0.39, 0)).toArray() }; };
window.READY = true;
