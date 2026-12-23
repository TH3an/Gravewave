/* ============================================================
   GRAVEWAVE — browser zombie wave FPS
   Single-file engine on top of three.js (r149, vendored UMD)
   ============================================================ */
'use strict';

/* ---------------- utils ---------------- */
const rand   = (a, b) => a + Math.random() * (b - a);
const randi  = (a, b) => Math.floor(rand(a, b + 1));
const clamp  = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp   = (a, b, t) => a + (b - a) * t;
const $      = id => document.getElementById(id);
const pad2   = n => String(n).padStart(2, '0');
const fmt    = n => Math.round(n).toLocaleString('en-US');

const ARENA_HALF = 30;

// smoothstep value between sorted [progress, value] keyframes
function keyframe(p, pts) {
  if (p <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    if (p <= pts[i][0]) {
      const [p0, v0] = pts[i - 1], [p1, v1] = pts[i];
      const t = clamp((p - p0) / (p1 - p0), 0, 1);
      return v0 + (v1 - v0) * t * t * (3 - 2 * t);
    }
  }
  return pts[pts.length - 1][1];
}

// jump physics: gravity 18 m/s², takeoff 6.6 m/s -> ~1.2 m apex, ~0.73 s airtime
// (high enough to vault jersey barriers and low cover, not full crates)
const JUMP = { gravity: 18, velocity: 6.6, airControl: 0.35 };
const COYOTE_TIME = 0.1;

// reload animation curves, keyed on normalized progress 0..1
const RELOAD_POSE = {
  dip:  [[0, 0], [0.10, 0.35], [0.20, 0.75], [0.40, 0.95], [0.55, 0.85], [0.75, 0.45], [0.92, 0.12], [1, 0]],
  cant: [[0, 0], [0.10, 0.30], [0.22, 0.55], [0.45, 0.55], [0.62, 0.42], [0.80, 0.18], [1, 0]],
  tilt: [[0, 0], [0.10, 0.15], [0.22, 0.32], [0.40, 0.28], [0.44, 0.38], [0.50, 0.24],
         [0.72, 0.20], [0.76, 0.30], [0.82, 0.12], [1, 0]],
  bolt: [[0, 0], [0.70, 0], [0.74, 1], [0.80, 1], [0.84, 0], [1, 0]],
};

/* ============================================================
   AUDIO — procedural WebAudio, no assets
   ============================================================ */
const AudioSys = {
  ctx: null, master: null, vol: 0.33, muted: false, noiseBuf: null,
  init() {
    if (this.ctx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    this.master = this.ctx.createGain();
    this.master.gain.value = this.muted ? 0 : this.vol;
    this.master.connect(this.ctx.destination);
    // 1s white noise buffer
    const len = this.ctx.sampleRate;
    this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  },
  resume() { if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume(); },
  setVol(v) { this.vol = v; if (this.master) this.master.gain.value = this.muted ? 0 : v; },
  toggleMute() {
    this.muted = !this.muted;
    if (this.master) this.master.gain.value = this.muted ? 0 : this.vol;
    return this.muted;
  },
  ok() { return this.ctx && this.ctx.state === 'running'; }
};

function aEnv(g, t0, peak, attack, decay) {
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.linearRampToValueAtTime(peak, t0 + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + attack + decay);
}
function aNoise(t0, dur, peak, filterType, freq, q) {
  const c = AudioSys.ctx;
  const src = c.createBufferSource(); src.buffer = AudioSys.noiseBuf; src.loop = true;
  const f = c.createBiquadFilter(); f.type = filterType; f.frequency.value = freq; if (q) f.Q.value = q;
  const g = c.createGain(); aEnv(g, t0, peak, 0.004, dur);
  src.connect(f).connect(g).connect(AudioSys.master);
  src.start(t0); src.stop(t0 + dur + 0.05);
  return { f, g };
}
function aTone(t0, dur, peak, type, f0, f1) {
  const c = AudioSys.ctx;
  const o = c.createOscillator(); o.type = type;
  o.frequency.setValueAtTime(f0, t0);
  if (f1) o.frequency.exponentialRampToValueAtTime(f1, t0 + dur);
  const g = c.createGain(); aEnv(g, t0, peak, 0.005, dur);
  o.connect(g).connect(AudioSys.master);
  o.start(t0); o.stop(t0 + dur + 0.05);
}

const SFX = {
  shoot()      { if (!AudioSys.ok()) return; const t = AudioSys.ctx.currentTime;
                 aNoise(t, 0.07, 0.5, 'highpass', 900); aTone(t, 0.09, 0.55, 'sine', 150, 45); },
  click()      { if (!AudioSys.ok()) return; aNoise(AudioSys.ctx.currentTime, 0.03, 0.25, 'bandpass', 2400, 4); },
  // full reload sequence, scheduled sample-accurately across the animation
  reloadSeq(dur) {
    if (!AudioSys.ok()) return;
    const t = AudioSys.ctx.currentTime;
    // mag release click
    aNoise(t + 0.03, 0.04, 0.25, 'bandpass', 2100, 5); aTone(t + 0.03, 0.05, 0.10, 'square', 900, 500);
    // magazine rattles out
    aNoise(t + dur * 0.18, 0.10, 0.22, 'bandpass', 1300, 3);
    aNoise(t + dur * 0.24, 0.07, 0.16, 'lowpass', 800);
    // fresh mag slapped home
    aNoise(t + dur * 0.42, 0.05, 0.34, 'lowpass', 700); aTone(t + dur * 0.42, 0.07, 0.24, 'square', 300, 140);
    // bolt released
    aNoise(t + dur * 0.72, 0.04, 0.30, 'bandpass', 2600, 6);
    aNoise(t + dur * 0.78, 0.05, 0.26, 'bandpass', 1800, 5);
  },
  land(v)      { if (!AudioSys.ok()) return; const t = AudioSys.ctx.currentTime;
                 aNoise(t, 0.08, 0.30 * v, 'lowpass', 240); aTone(t, 0.09, 0.22 * v, 'sine', 110, 42); },
  whoosh()     { if (!AudioSys.ok()) return; const t = AudioSys.ctx.currentTime;
                 aNoise(t, 0.16, 0.20, 'bandpass', 800, 1.1); aNoise(t + 0.02, 0.10, 0.10, 'highpass', 1800); },
  flesh()      { if (!AudioSys.ok()) return; aNoise(AudioSys.ctx.currentTime, 0.09, 0.5, 'lowpass', 500); },
  headshot()   { if (!AudioSys.ok()) return; const t = AudioSys.ctx.currentTime;
                 aNoise(t, 0.09, 0.55, 'lowpass', 500); aTone(t, 0.12, 0.18, 'square', 880, 1300); },
  splat()      { if (!AudioSys.ok()) return; const t = AudioSys.ctx.currentTime;
                 aNoise(t, 0.22, 0.5, 'lowpass', 300); aTone(t, 0.15, 0.2, 'sine', 180, 60); },
  hurt()       { if (!AudioSys.ok()) return; const t = AudioSys.ctx.currentTime;
                 aTone(t, 0.16, 0.5, 'sawtooth', 130, 55); aNoise(t, 0.1, 0.3, 'lowpass', 400); },
  groan(vol, pan) {
    if (!AudioSys.ok() || vol <= 0.01) return;
    const c = AudioSys.ctx, t = c.currentTime;
    const o = c.createOscillator(); o.type = 'sawtooth';
    const f0 = rand(55, 95); o.frequency.setValueAtTime(f0, t);
    o.frequency.linearRampToValueAtTime(f0 * rand(0.7, 0.9), t + 0.7);
    const lfo = c.createOscillator(); lfo.frequency.value = rand(4, 7);
    const lfoG = c.createGain(); lfoG.gain.value = 14;
    lfo.connect(lfoG).connect(o.frequency);
    const flt = c.createBiquadFilter(); flt.type = 'lowpass'; flt.frequency.value = 320;
    const g = c.createGain(); aEnv(g, t, 0.30 * vol, 0.12, 0.65);
    let node = g;
    if (c.createStereoPanner) { const p = c.createStereoPanner(); p.pan.value = clamp(pan, -1, 1); g.connect(p); node = p; }
    o.connect(flt).connect(g); node.connect(AudioSys.master);
    o.start(t); o.stop(t + 0.9); lfo.start(t); lfo.stop(t + 0.9);
  },
  roar(vol)    { if (!AudioSys.ok()) return; const c = AudioSys.ctx, t = c.currentTime;
                 const o = c.createOscillator(); o.type = 'sawtooth';
                 o.frequency.setValueAtTime(120, t); o.frequency.exponentialRampToValueAtTime(38, t + 0.9);
                 const flt = c.createBiquadFilter(); flt.type = 'lowpass'; flt.frequency.value = 500;
                 const g = c.createGain(); aEnv(g, t, 0.55 * (vol || 1), 0.05, 0.95);
                 o.connect(flt).connect(g).connect(AudioSys.master);
                 o.start(t); o.stop(t + 1.1);
                 aNoise(t, 0.7, 0.25, 'lowpass', 240); },
  horn()       { if (!AudioSys.ok()) return; const t = AudioSys.ctx.currentTime;
                 aTone(t, 0.85, 0.3, 'sawtooth', 58); aTone(t, 0.85, 0.3, 'sawtooth', 58 * 1.007); },
  pickup()     { if (!AudioSys.ok()) return; const t = AudioSys.ctx.currentTime;
                 aTone(t, 0.1, 0.3, 'sine', 520, 780); aTone(t + 0.07, 0.12, 0.3, 'sine', 780, 1150); },
  upgrade()    { if (!AudioSys.ok()) return; const t = AudioSys.ctx.currentTime;
                 aTone(t, 0.14, 0.3, 'square', 220); aTone(t + 0.09, 0.14, 0.3, 'square', 330);
                 aTone(t + 0.18, 0.2, 0.3, 'square', 440); },
  spit()       { if (!AudioSys.ok()) return; aNoise(AudioSys.ctx.currentTime, 0.18, 0.3, 'bandpass', 700, 2); },
  step()       { if (!AudioSys.ok()) return; aNoise(AudioSys.ctx.currentTime, 0.045, 0.07, 'lowpass', 260); },
};

/* ============================================================
   DOM refs
   ============================================================ */
const canvas   = $('game');
const hudEl    = $('hud');
const ui = {
  hpFill: $('hp-fill'), hpNum: $('hp-num'),
  mag: $('mag-num'), reserve: $('reserve-num'), ammoCount: $('ammo-count'), reloadHint: $('reload-hint'),
  ammoLabel: $('ammo-label'), fps: $('fps'), fpsToggle: $('fps-toggle'),
  waveNum: $('wave-num'), waveRem: $('wave-remaining'),
  score: $('score-num'),
  bossBar: $('boss-bar'), bossFill: $('boss-fill'), bossName: $('boss-name'),
  feed: $('feed'), vignette: $('vignette'),
  annMain: $('ann-main'), annSub: $('ann-sub'), annBox: $('announcer'),
  countdown: $('countdown'),
  crosshair: $('crosshair'), hitmarker: $('hitmarker'),
  menu: $('menu'), deploy: $('deploy'), bestScore: $('best-score'),
  sens: $('sens-slider'), vol: $('vol-slider'),
  upgradePanel: $('upgrade-panel'), interWave: $('inter-wave'), cards: $('cards'), skipBtn: $('skip-upgrade'),
  interTimer: $('inter-timer'), interSecs: $('inter-timer-secs'), interFill: $('inter-timer-fill'),
  pause: $('pause'), resume: $('btn-resume'), quit: $('btn-quit'), pauseNote: null,
  over: $('gameover'), goWave: $('go-wave'), goKills: $('go-kills'), goHead: $('go-head'),
  goAcc: $('go-acc'), goScore: $('go-score'), goBest: $('go-best'), goNew: $('go-newbest'),
  again: $('btn-again'), toMenu: $('btn-menu'), deathfade: $('deathfade'),
  lockHint: $('lock-hint'),
};
ui.pauseNote = document.createElement('p');
ui.pauseNote.className = 'setting-note';
ui.pauseNote.textContent = 'Pointer lock blocked? The mouse still aims (window edges keep turning), and ARROW KEYS work too. WASD moves, click fires.';
ui.pause.querySelector('.screen-inner').appendChild(ui.pauseNote);

/* ============================================================
   THREE — core setup
   ============================================================ */
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
} catch (e) {
  document.body.innerHTML = '<div style="color:#d9d8cb;font-family:sans-serif;padding:3rem">'
    + '<h2>WebGL is not available in this browser.</h2><p>GRAVEWAVE needs WebGL to run.</p></div>';
  throw e;
}
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputEncoding = THREE.sRGBEncoding;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x070a08);
scene.fog = new THREE.FogExp2(0x070a08, 0.021);

const camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.08, 400);
camera.rotation.order = 'YXZ';
scene.add(camera);

const hemi = new THREE.HemisphereLight(0x33403a, 0x0a0c0a, 0.7);
scene.add(hemi);
const moonLight = new THREE.DirectionalLight(0x9db8ff, 0.5);
moonLight.position.set(-40, 60, -30);
scene.add(moonLight);

/* ---------------- procedural textures ---------------- */
function makeCanvas(size) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  return [c, c.getContext('2d')];
}
function tex(c) {
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
  return t;
}

function groundTexture() {
  const [c, x] = makeCanvas(512);
  x.fillStyle = '#141719'; x.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 9000; i++) {
    x.fillStyle = `rgba(${randi(10, 44)},${randi(14, 48)},${randi(12, 40)},${rand(0.04, 0.16)})`;
    x.fillRect(rand(0, 512), rand(0, 512), rand(1, 2.4), rand(1, 2.4));
  }
  x.strokeStyle = 'rgba(2,4,3,.55)'; x.lineWidth = 1.6;
  for (let i = 0; i < 14; i++) {
    x.beginPath();
    let px = rand(0, 512), py = rand(0, 512);
    x.moveTo(px, py);
    for (let s = 0; s < 6; s++) { px += rand(-70, 70); py += rand(-70, 70); x.lineTo(px, py); }
    x.stroke();
  }
  for (let i = 0; i < 26; i++) {
    x.fillStyle = `rgba(46,66,42,${rand(0.03, 0.1)})`;
    x.beginPath(); x.ellipse(rand(0, 512), rand(0, 512), rand(8, 42), rand(6, 30), rand(0, 3), 0, 7); x.fill();
  }
  x.strokeStyle = 'rgba(30,36,38,.8)'; x.lineWidth = 2;
  for (let i = 0; i <= 8; i++) {
    x.beginPath(); x.moveTo(i * 64, 0); x.lineTo(i * 64, 512); x.stroke();
    x.beginPath(); x.moveTo(0, i * 64); x.lineTo(512, i * 64); x.stroke();
  }
  return tex(c);
}
function wallTexture() {
  const [c, x] = makeCanvas(256);
  x.fillStyle = '#22282a'; x.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 2600; i++) {
    x.fillStyle = `rgba(${randi(8, 60)},${randi(10, 66)},${randi(10, 62)},${rand(0.03, 0.12)})`;
    x.fillRect(rand(0, 256), rand(0, 256), rand(1, 3), rand(1, 3));
  }
  x.fillStyle = 'rgba(10,12,10,.5)';
  for (let r = 0; r < 4; r++) x.fillRect(0, r * 64 + randi(40, 56), 256, randi(3, 8));
  x.fillStyle = 'rgba(120,60,30,.12)';
  for (let i = 0; i < 12; i++) { x.beginPath(); x.ellipse(rand(0, 256), rand(120, 256), rand(4, 26), rand(10, 60), 0, 0, 7); x.fill(); }
  return tex(c);
}
function crateTexture() {
  const [c, x] = makeCanvas(128);
  x.fillStyle = '#4a3826'; x.fillRect(0, 0, 128, 128);
  for (let p = 0; p < 4; p++) {
    x.fillStyle = `rgba(30,20,10,${rand(0.25, 0.4)})`; x.fillRect(0, p * 32, 128, 3);
    x.fillStyle = `rgba(255,220,150,${rand(0.03, 0.06)})`; x.fillRect(0, p * 32 + 3, 128, 2);
  }
  for (let i = 0; i < 700; i++) {
    x.fillStyle = `rgba(${randi(20, 90)},${randi(14, 66)},${randi(8, 40)},${rand(0.04, 0.12)})`;
    x.fillRect(rand(0, 128), rand(0, 128), 1.5, 1.5);
  }
  x.strokeStyle = 'rgba(20,12,6,.9)'; x.lineWidth = 6; x.strokeRect(3, 3, 122, 122);
  x.fillStyle = 'rgba(15,10,5,.8)';
  for (let i = 0; i < 5; i++) { x.beginPath(); x.arc(rand(12, 116), rand(12, 116), rand(1.5, 3.4), 0, 7); x.fill(); }
  return tex(c);
}
function metalTexture() {
  const [c, x] = makeCanvas(128);
  x.fillStyle = '#26332b'; x.fillRect(0, 0, 128, 128);
  for (let i = 0; i < 16; i++) {
    x.fillStyle = i % 2 ? 'rgba(255,255,255,.05)' : 'rgba(0,0,0,.28)';
    x.fillRect(i * 8, 0, 4, 128);
  }
  for (let i = 0; i < 600; i++) {
    x.fillStyle = `rgba(${randi(90, 140)},${randi(45, 70)},${randi(20, 40)},${rand(0.05, 0.2)})`;
    x.fillRect(rand(0, 128), rand(0, 128), rand(1, 4), rand(1, 4));
  }
  x.fillStyle = 'rgba(0,0,0,.5)'; x.fillRect(0, 0, 128, 6); x.fillRect(0, 122, 128, 6);
  return tex(c);
}
function radialTexture(inner, mid, size) {
  const [c, x] = makeCanvas(size || 128);
  const g = x.createRadialGradient(64, 64, 2, 64, 64, 62);
  g.addColorStop(0, inner); g.addColorStop(0.45, mid); g.addColorStop(1, 'rgba(0,0,0,0)');
  x.fillStyle = g; x.fillRect(0, 0, 128, 128);
  return tex(c);
}
function bloodTexture() {
  const [c, x] = makeCanvas(128);
  x.clearRect(0, 0, 128, 128);
  for (let i = 0; i < 42; i++) {
    const a = rand(0, Math.PI * 2), r = rand(0, 44);
    x.fillStyle = `rgba(${randi(52, 92)},${randi(6, 14)},${randi(6, 14)},${rand(0.25, 0.6)})`;
    x.beginPath(); x.arc(64 + Math.cos(a) * r, 64 + Math.sin(a) * r, rand(3, 16), 0, 7); x.fill();
  }
  for (let i = 0; i < 10; i++) {
    const a = rand(0, Math.PI * 2), r = rand(38, 58);
    x.fillStyle = 'rgba(70,10,10,.5)';
    x.beginPath(); x.arc(64 + Math.cos(a) * r, 64 + Math.sin(a) * r, rand(1.5, 4), 0, 7); x.fill();
  }
  return tex(c);
}
function flashTexture() {
  const [c, x] = makeCanvas(128);
  const g = x.createRadialGradient(64, 64, 1, 64, 64, 62);
  g.addColorStop(0, 'rgba(255,255,230,1)');
  g.addColorStop(0.25, 'rgba(255,210,120,.85)');
  g.addColorStop(1, 'rgba(255,140,40,0)');
  x.fillStyle = g; x.fillRect(0, 0, 128, 128);
  x.strokeStyle = 'rgba(255,235,180,.9)'; x.lineWidth = 5;
  for (let i = 0; i < 4; i++) {
    x.save(); x.translate(64, 64); x.rotate(i * Math.PI / 4 + 0.4);
    x.beginPath(); x.moveTo(-58, 0); x.lineTo(58, 0); x.stroke();
    x.restore();
  }
  return tex(c);
}

const TEX = {
  ground: groundTexture(), wall: wallTexture(), crate: crateTexture(),
  metal: metalTexture(), blood: bloodTexture(), flash: flashTexture(),
  glow: radialTexture('rgba(255,255,255,.9)', 'rgba(255,255,255,.25)'),
  blob: radialTexture('rgba(0,0,0,.5)', 'rgba(0,0,0,.28)'),
  moon: radialTexture('rgba(225,235,255,.95)', 'rgba(160,190,235,.35)'),
};

/* ============================================================
   ENVIRONMENT
   ============================================================ */
const solidMeshes = [];   // bullets / spit line-of-sight blockers
const obstacles = [];     // AABBs for movement {minX,maxX,minZ,maxZ}

function addAABB(cx, cz, sx, sz, pad, height) {
  const p = pad || 0;
  obstacles.push({
    minX: cx - sx / 2 - p, maxX: cx + sx / 2 + p,
    minZ: cz - sz / 2 - p, maxZ: cz + sz / 2 + p,
    height: height || 4.6,
  });
}

function buildEnvironment() {
  // ground
  const gt = TEX.ground; gt.repeat.set(9, 9);
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(64, 64),
    new THREE.MeshLambertMaterial({ map: gt }));
  ground.rotation.x = -Math.PI / 2;
  scene.add(ground);

  // perimeter walls
  const wt = TEX.wall; wt.repeat.set(10, 1);
  const wallMat = new THREE.MeshLambertMaterial({ map: wt });
  const wallDefs = [
    [0, -30.75, 62, 1.5], [0, 30.75, 62, 1.5], [-30.75, 0, 1.5, 62], [30.75, 0, 1.5, 62],
  ];
  for (const [x, z, sx, sz] of wallDefs) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(sx, 4.6, sz), wallMat);
    m.position.set(x, 2.3, z);
    scene.add(m); solidMeshes.push(m);
  }
  // corner pillars
  const concMat = new THREE.MeshLambertMaterial({ map: TEX.wall });
  for (const [x, z] of [[-30.5, -30.5], [30.5, -30.5], [-30.5, 30.5], [30.5, 30.5]]) {
    const p = new THREE.Mesh(new THREE.BoxGeometry(2.4, 5.4, 2.4), concMat);
    p.position.set(x, 2.7, z); scene.add(p); solidMeshes.push(p);
  }

  // containers
  const ct = TEX.metal; ct.repeat.set(2, 1);
  const containerMat = new THREE.MeshLambertMaterial({ map: ct });
  function container(x, z, sx, sz, rotY) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(sx, 2.7, sz), containerMat);
    m.position.set(x, 1.35, z);
    m.rotation.y = rotY || 0;
    scene.add(m); solidMeshes.push(m);
    addAABB(x, z, sx + 0.1, sz + 0.1, 0.05, 2.7);
    return m;
  }
  container(-14, -8, 2.6, 6.5);
  container(13, 10, 2.6, 6);
  container(2, 18, 2.4, 5.5);
  container(20, -20, 5.8, 2.5);

  // crates
  const crateMat = new THREE.MeshLambertMaterial({ map: TEX.crate });
  function crate(x, z, s, y) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(s, s, s), crateMat);
    m.position.set(x, (y || 0) + s / 2, z);
    m.rotation.y = rand(-0.09, 0.09);
    scene.add(m); solidMeshes.push(m);
    if (!y) addAABB(x, z, s, s, 0.08, s);
    return m;
  }
  crate(-6.2, 6, 1.5); crate(-4.8, 6.9, 1.2); crate(-6.0, 6.2, 1.0, 1.5);
  crate(9.3, -9, 1.6); crate(10.6, -8.2, 1.2); crate(9.3, -9.1, 0.9, 1.6);
  crate(-20.5, -2.5, 1.8); crate(-22, -3.6, 1.4);
  crate(16, 16, 1.5); crate(14.8, 17.3, 1.1);
  crate(-9, -16, 1.4); crate(-10.4, -15.2, 1.1);

  // jersey barriers (low cover)
  const barrierMat = new THREE.MeshLambertMaterial({ map: TEX.wall });
  function barrier(x, z, sx, sz) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(sx, 1.05, sz), barrierMat);
    m.position.set(x, 0.52, z);
    scene.add(m); solidMeshes.push(m);
    addAABB(x, z, sx, sz, 0.05, 1.05);
  }
  barrier(0, -3, 7, 0.6);
  barrier(0, 9, 0.6, 5);
  barrier(-16, 12, 6, 0.6);

  // concrete pillars
  for (const [x, z] of [[8, 2], [-10, -13], [12, -2]]) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(1.15, 4.6, 1.15), concMat);
    m.position.set(x, 2.3, z);
    scene.add(m); solidMeshes.push(m);
    addAABB(x, z, 1.15, 1.15, 0.06, 4.6);
  }

  // barrels
  const barrelMat = new THREE.MeshLambertMaterial({ color: 0x4a5a48 });
  const barrelTop = new THREE.MeshLambertMaterial({ color: 0x39463a });
  function barrels(x, z, n) {
    const g = new THREE.Group();
    let minX = 99, maxX = -99, minZ = 99, maxZ = -99;
    for (let i = 0; i < n; i++) {
      const bx = rand(-0.8, 0.8), bz = rand(-0.8, 0.8);
      const m = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 1.15, 10), barrelMat);
      m.position.set(bx, 0.575, bz);
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.43, 0.43, 0.08, 10), barrelTop);
      cap.position.set(bx, 1.19, bz);
      g.add(m); g.add(cap);
      minX = Math.min(minX, bx - 0.45); maxX = Math.max(maxX, bx + 0.45);
      minZ = Math.min(minZ, bz - 0.45); maxZ = Math.max(maxZ, bz + 0.45);
    }
    g.position.set(x, 0, z);
    scene.add(g);
    // register individual cylinders as solids
    g.children.forEach(m => solidMeshes.push(m));
    obstacles.push({ minX: x + minX - 0.1, maxX: x + maxX + 0.1, minZ: z + minZ - 0.1, maxZ: z + maxZ + 0.1, height: 1.15 });
  }
  barrels(-16.5, 10.5, 3);
  barrels(18, -14, 3);
  barrels(4.5, -13, 2);

  // light poles
  poleLights = [];
  for (const [x, z] of [[-22, -22], [22, -22], [-22, 22], [22, 22]]) {
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.12, 5, 8),
      new THREE.MeshLambertMaterial({ color: 0x23272a }));
    pole.position.set(x, 2.5, z); scene.add(pole);
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.22, 0.5),
      new THREE.MeshLambertMaterial({ color: 0x2c3134 }));
    head.position.set(x, 5.05, z); scene.add(head);
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.11, 8, 8),
      new THREE.MeshBasicMaterial({ color: 0xffc27a }));
    bulb.position.set(x, 4.92, z); scene.add(bulb);
    const light = new THREE.PointLight(0xffb066, 0.85, 20, 1.6);
    light.position.set(x, 4.7, z);
    scene.add(light);
    poleLights.push({ light, bulb, base: 0.85, flicker: Math.random() < 0.4, seed: rand(0, 10) });
  }

  // sky: stars + moon
  const starGeo = new THREE.BufferGeometry();
  const starPos = new Float32Array(340 * 3);
  for (let i = 0; i < 340; i++) {
    const a = rand(0, Math.PI * 2), e = rand(0.12, 1.35), r = 150;
    starPos[i * 3] = Math.cos(a) * Math.cos(e) * r;
    starPos[i * 3 + 1] = Math.sin(e) * r;
    starPos[i * 3 + 2] = Math.sin(a) * Math.cos(e) * r;
  }
  starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
  const stars = new THREE.Points(starGeo,
    new THREE.PointsMaterial({ color: 0xbfd0ff, size: 1.6, sizeAttenuation: false, fog: false, transparent: true, opacity: 0.85 }));
  scene.add(stars);
  const moonSprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: TEX.moon, fog: false, transparent: true, depthWrite: false }));
  moonSprite.position.set(-70, 62, -95); moonSprite.scale.set(17, 17, 1);
  scene.add(moonSprite);
}
let poleLights = [];

/* ============================================================
   GUN (view model)
   ============================================================ */
const BASE_GUN = { dmg: 26, headMul: 2.6, rpm: 700, mag: 30, magMax: 30, reloadT: 1.9, range: 150 };
const gun = Object.assign({}, BASE_GUN);
gun.ammo = gun.mag; gun.reserve = 150; gun.reserveMax = 150;

const HIP_POS = new THREE.Vector3(0.27, -0.25, -0.55);
const ADS_POS = new THREE.Vector3(0, -0.077, -0.42);

let gunGroup, muzzleFlashSprite, muzzleLight, ejectPoint;
const gunParts = {};
function buildGun() {
  gunGroup = new THREE.Group();
  const dark = new THREE.MeshLambertMaterial({ color: 0x24282c });
  const darker = new THREE.MeshLambertMaterial({ color: 0x17191c });
  const accent = new THREE.MeshBasicMaterial({ color: 0x86ff4d });
  function part(mat, sx, sy, sz, x, y, z, rx) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), mat);
    m.position.set(x, y, z);
    if (rx) m.rotation.x = rx;
    gunGroup.add(m); return m;
  }
  part(dark, 0.075, 0.115, 0.42, 0, 0, 0);                       // receiver
  part(darker, 0.05, 0.05, 0.3, 0, 0.012, -0.33);                // barrel
  part(darker, 0.062, 0.062, 0.055, 0, 0.012, -0.5);             // muzzle brake
  part(dark, 0.066, 0.082, 0.2, 0, -0.004, -0.19);               // handguard
  part(accent, 0.014, 0.01, 0.16, 0, 0.045, -0.19);              // glow stripe
  gunParts.mag = part(darker, 0.052, 0.18, 0.095, 0, -0.14, 0.02, 0.14); // magazine
  gunParts.magHome = gunParts.mag.position.clone();
  gunParts.bolt = part(darker, 0.03, 0.022, 0.05, 0.042, 0.062, 0.1);    // charging handle
  gunParts.boltHomeZ = gunParts.bolt.position.z;
  part(darker, 0.05, 0.13, 0.07, 0, -0.11, 0.16, 0.35);         // grip
  part(dark, 0.06, 0.1, 0.2, 0, 0.005, 0.3);                     // stock
  part(darker, 0.05, 0.032, 0.03, 0, 0.082, 0.09);              // rear sight
  part(darker, 0.018, 0.04, 0.02, 0, 0.082, -0.42);              // front sight
  part(accent, 0.013, 0.013, 0.013, 0, 0.085, -0.43);            // front dot

  muzzleFlashSprite = new THREE.Sprite(new THREE.SpriteMaterial({
    map: TEX.flash, color: 0xffe6b0, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending
  }));
  muzzleFlashSprite.position.set(0, 0.012, -0.56);
  muzzleFlashSprite.scale.set(0.28, 0.28, 1);
  muzzleFlashSprite.visible = false;
  gunGroup.add(muzzleFlashSprite);

  muzzleLight = new THREE.PointLight(0xffb36b, 0, 7, 2);
  muzzleLight.position.set(0, 0.02, -0.6);
  gunGroup.add(muzzleLight);

  ejectPoint = new THREE.Object3D();
  ejectPoint.position.set(0.05, 0.06, -0.08);
  gunGroup.add(ejectPoint);

  // gloved left hand that works the magazine during reloads
  gunParts.hand = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.055, 0.11),
    new THREE.MeshLambertMaterial({ color: 0x2c3128 }));
  gunParts.hand.position.set(-0.02, -0.28, 0.02);
  gunParts.hand.visible = false;
  gunGroup.add(gunParts.hand);

  gunGroup.position.copy(HIP_POS);
  camera.add(gunGroup);
}
buildGun();

// dropped magazines (physics props)
const magProps = [];
function spawnMagProp() {
  let p = magProps.find(m => m.t <= 0);
  if (!p) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.052, 0.18, 0.095),
      new THREE.MeshLambertMaterial({ color: 0x17191c }));
    scene.add(mesh);
    p = { mesh, t: 0, vel: new THREE.Vector3() };
    magProps.push(p);
  }
  gunParts.mag.getWorldPosition(p.mesh.position);
  gunParts.mag.getWorldQuaternion(p.mesh.quaternion);
  p.vel.set(rand(-0.35, 0.35), -0.9, rand(-0.35, 0.35));
  p.t = 1.3;
}
function updateMagProps(dt) {
  for (const p of magProps) {
    if (p.t <= 0) continue;
    p.t -= dt;
    p.vel.y -= 9.8 * dt;
    p.mesh.position.addScaledVector(p.vel, dt);
    p.mesh.rotation.x += dt * 7;
    p.mesh.rotation.z += dt * 3.5;
    if (p.mesh.position.y < 0.09 || p.t <= 0) { p.t = 0; p.mesh.position.y = -10; }
  }
}

/* ---------------- KNIFE (secondary weapon) - karambit ---------------- */
let knifeGroup;
function buildKnife() {
  knifeGroup = new THREE.Group();
  const steel    = new THREE.MeshPhongMaterial({ color: 0xaeb8bd, specular: 0xffffff, shininess: 110 });
  const edgeMat  = new THREE.MeshPhongMaterial({ color: 0xf2f7f7, specular: 0xffffff, shininess: 150 });
  const gripMat  = new THREE.MeshLambertMaterial({ color: 0x23282a });
  const wrapMat  = new THREE.MeshLambertMaterial({ color: 0x3c4a33 });
  const ringMat  = new THREE.MeshPhongMaterial({ color: 0x9aa4a8, specular: 0xffffff, shininess: 90 });
  const gloveMat = new THREE.MeshLambertMaterial({ color: 0x2c3128 });
  const accentMat = new THREE.MeshBasicMaterial({ color: 0x86ff4d });

  // claw silhouette: concave cutting edge sweeping to a hooked tip, thick spine
  const edgePts  = [[0, 0], [0.07, -0.008], [0.14, 0.004], [0.19, 0.035], [0.212, 0.082]];
  const spinePts = [[0.178, 0.098], [0.115, 0.078], [0.05, 0.06], [0, 0.05]];
  const bladeShape = new THREE.Shape();
  bladeShape.moveTo(edgePts[0][0], edgePts[0][1]);
  for (let i = 1; i < edgePts.length; i++) bladeShape.lineTo(edgePts[i][0], edgePts[i][1]);
  for (const p of spinePts) bladeShape.lineTo(p[0], p[1]);
  bladeShape.closePath();

  const bladeGeo = new THREE.ExtrudeGeometry(bladeShape, {
    depth: 0.006, bevelEnabled: true, bevelThickness: 0.0018, bevelSize: 0.0014, bevelSegments: 2,
  });
  const blade = new THREE.Mesh(bladeGeo, steel);
  blade.rotation.y = Math.PI / 2;   // +X -> -Z (pointing forward)
  blade.position.set(0, 0.012, -0.02);
  knifeGroup.add(blade);

  // bright edge rim: same silhouette, slightly larger, thinner
  const edge = new THREE.Mesh(bladeGeo, edgeMat);
  edge.rotation.copy(blade.rotation);
  edge.position.copy(blade.position);
  edge.scale.set(1.012, 1.012, 0.55);
  edge.position.x -= 0.001;
  knifeGroup.add(edge);

  // guard
  const guard = new THREE.Mesh(new THREE.BoxGeometry(0.026, 0.075, 0.02), gripMat);
  guard.position.set(0, 0.022, 0.006);
  guard.rotation.x = -0.12;
  knifeGroup.add(guard);

  // angled grip dropping toward the camera
  const grip = new THREE.Group();
  grip.position.set(0, 0.01, 0.02);
  grip.rotation.x = 0.62;
  knifeGroup.add(grip);

  const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.019, 0.1, 8), gripMat);
  handle.rotation.x = Math.PI / 2;
  handle.position.z = 0.05;
  grip.add(handle);
  for (let i = 0; i < 4; i++) {
    const band = new THREE.Mesh(new THREE.CylinderGeometry(0.0205, 0.0205, 0.008, 8), wrapMat);
    band.rotation.x = Math.PI / 2;
    band.position.z = 0.022 + i * 0.021;
    grip.add(band);
  }
  const accent = new THREE.Mesh(new THREE.TorusGeometry(0.019, 0.0025, 5, 12), accentMat);
  accent.position.z = 0.095;
  grip.add(accent);

  // signature karambit finger ring at the pommel
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.028, 0.0065, 6, 16), ringMat);
  ring.position.z = 0.125;
  grip.add(ring);

  // gloved fist around the grip
  const fist = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.062, 0.09), gloveMat);
  fist.position.set(0.004, 0.002, 0.05);
  grip.add(fist);
  const thumb = new THREE.Mesh(new THREE.BoxGeometry(0.026, 0.028, 0.042), gloveMat);
  thumb.position.set(-0.036, 0.026, 0.036);
  thumb.rotation.z = 0.45;
  grip.add(thumb);

  knifeGroup.position.set(0.23, -0.24, -0.46);
  knifeGroup.visible = false;
  camera.add(knifeGroup);
}
buildKnife();

/* ============================================================
   FX POOLS — particles, tracers, decals, casings
   ============================================================ */
const P_MAX = 700;
const pGeo = new THREE.BufferGeometry();
const pPos = new Float32Array(P_MAX * 3).fill(-999);
const pCol = new Float32Array(P_MAX * 3);
pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
pGeo.setAttribute('color', new THREE.BufferAttribute(pCol, 3));
const pVel = new Float32Array(P_MAX * 3);
const pLife = new Float32Array(P_MAX);
const pNext = { i: 0 };
const points = new THREE.Points(pGeo, new THREE.PointsMaterial({
  size: 0.11, vertexColors: true, transparent: true, opacity: 0.95, depthWrite: false
}));
points.frustumCulled = false;
scene.add(points);

const _c = new THREE.Color();
function spawnParticles(pos, count, color, speed, up, spread) {
  _c.set(color);
  for (let n = 0; n < count; n++) {
    const i = pNext.i; pNext.i = (pNext.i + 1) % P_MAX;
    const a = rand(0, Math.PI * 2), e = rand(-0.25, 1) * (spread || 1);
    const s = speed * rand(0.35, 1);
    pPos[i * 3] = pos.x + rand(-0.1, 0.1);
    pPos[i * 3 + 1] = pos.y + rand(-0.1, 0.1);
    pPos[i * 3 + 2] = pos.z + rand(-0.1, 0.1);
    pVel[i * 3] = Math.cos(a) * s;
    pVel[i * 3 + 1] = (up || 2) * rand(0.4, 1.3);
    pVel[i * 3 + 2] = Math.sin(a) * s;
    const v = rand(0.65, 1);
    pCol[i * 3] = _c.r * v; pCol[i * 3 + 1] = _c.g * v; pCol[i * 3 + 2] = _c.b * v;
    pLife[i] = rand(0.4, 0.85);
  }
}
function updateParticles(dt) {
  let any = false;
  for (let i = 0; i < P_MAX; i++) {
    if (pLife[i] <= 0) continue;
    any = true;
    pLife[i] -= dt;
    if (pLife[i] <= 0) { pPos[i * 3 + 1] = -999; continue; }
    pVel[i * 3 + 1] -= 9.5 * dt;
    pPos[i * 3] += pVel[i * 3] * dt;
    pPos[i * 3 + 1] += pVel[i * 3 + 1] * dt;
    pPos[i * 3 + 2] += pVel[i * 3 + 2] * dt;
    if (pPos[i * 3 + 1] < 0.02) { pPos[i * 3 + 1] = 0.02; pVel[i * 3 + 1] *= -0.3; }
  }
  if (any) pGeo.attributes.position.needsUpdate = true;
  pGeo.attributes.color.needsUpdate = true;
}

// tracers
const tracers = [];
for (let i = 0; i < 10; i++) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(0.016, 0.016, 1),
    new THREE.MeshBasicMaterial({ color: 0xd8ffb0, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
  m.visible = false; scene.add(m);
  tracers.push({ mesh: m, t: 0 });
}
function fireTracer(from, to) {
  const tr = tracers.find(t => t.t <= 0) || tracers[0];
  const m = tr.mesh;
  const len = from.distanceTo(to);
  m.position.copy(from).add(to).multiplyScalar(0.5);
  m.lookAt(to);
  m.scale.set(1, 1, len);
  m.visible = true;
  m.material.opacity = 0.85;
  tr.t = 0.09;
}
function updateTracers(dt) {
  for (const tr of tracers) {
    if (tr.t <= 0) continue;
    tr.t -= dt;
    tr.mesh.material.opacity = Math.max(0, tr.t / 0.09) * 0.85;
    if (tr.t <= 0) tr.mesh.visible = false;
  }
}

// blood decals
const decals = [];
for (let i = 0; i < 22; i++) {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 1.5),
    new THREE.MeshBasicMaterial({ map: TEX.blood, transparent: true, opacity: 0, depthWrite: false }));
  m.rotation.x = -Math.PI / 2;
  m.position.y = -10;
  scene.add(m);
  decals.push({ mesh: m, t: 0 });
}
let decalIdx = 0;
function placeDecal(x, z) {
  const d = decals[decalIdx]; decalIdx = (decalIdx + 1) % decals.length;
  d.mesh.position.set(x, 0.02 + Math.random() * 0.005, z);
  d.mesh.rotation.z = rand(0, Math.PI * 2);
  d.mesh.scale.setScalar(rand(0.8, 1.5));
  d.mesh.material.opacity = 0.85;
  d.t = 14;
}
function updateDecals(dt) {
  for (const d of decals) {
    if (d.t <= 0) continue;
    d.t -= dt;
    if (d.t < 3) d.mesh.material.opacity = Math.max(0, d.t / 3) * 0.85;
    if (d.t <= 0) d.mesh.position.y = -10;
  }
}

// shell casings
const casings = [];
for (let i = 0; i < 14; i++) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.045, 0.014),
    new THREE.MeshBasicMaterial({ color: 0xc9a227, fog: false }));
  m.visible = false; scene.add(m);
  casings.push({ mesh: m, t: 0, vel: new THREE.Vector3(), rot: new THREE.Vector3() });
}
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3();
function ejectCasing() {
  const c = casings.find(c => c.t <= 0);
  if (!c) return;
  ejectPoint.getWorldPosition(c.mesh.position);
  camera.getWorldDirection(_v1);
  _v2.crossVectors(_v1, camera.up).normalize(); // right
  c.vel.copy(_v2).multiplyScalar(rand(1.4, 2.4));
  c.vel.y = rand(1.8, 2.8);
  c.rot.set(rand(-14, 14), rand(-14, 14), rand(-14, 14));
  c.mesh.visible = true; c.t = 1.0;
}
function updateCasings(dt) {
  for (const c of casings) {
    if (c.t <= 0) continue;
    c.t -= dt;
    if (c.t <= 0) { c.mesh.visible = false; continue; }
    c.vel.y -= 12 * dt;
    c.mesh.position.addScaledVector(c.vel, dt);
    c.mesh.rotation.x += c.rot.x * dt;
    c.mesh.rotation.y += c.rot.y * dt;
    c.mesh.rotation.z += c.rot.z * dt;
  }
}

/* ============================================================
   ZOMBIES — 8 distinct types with unique models
   ============================================================ */
const TYPES = {
  walker:    { key: 'walker',    name: 'SHAMBLER',    hp: 100,   speed: 2.6, dmg: 10,  score: 100,  color: 0x6b8a5a, eye: 0x9eff3f, scale: 1.0,   attackCd: 1.1, radius: 0.5,  bulk: 1.0 },
  runner:    { key: 'runner',    name: 'SPRINTER',    hp: 60,    speed: 5.5, dmg: 8,   score: 150,  color: 0xb8957a, eye: 0xff5544, scale: 0.9,   attackCd: 0.8, radius: 0.4,  bulk: 0.8 },
  crawler:   { key: 'crawler',   name: 'CRAWLER',     hp: 40,    speed: 4.2, dmg: 7,   score: 130,  color: 0x8e9a45, eye: 0xffdd33, scale: 0.95,  attackCd: 0.8, radius: 0.5,  bulk: 0.9, low: true },
  spitter:   { key: 'spitter',   name: 'SPITTER',     hp: 85,    speed: 2.0, dmg: 14,  score: 220,  color: 0x94c436, eye: 0xd8ff38, scale: 1.05,  attackCd: 2.4, radius: 0.55, bulk: 1.1, ranged: true },
  brute:     { key: 'brute',     name: 'BRUTE',       hp: 420,   speed: 1.9, dmg: 28,  score: 550,  color: 0x854535, eye: 0xff3322, scale: 1.4,   attackCd: 1.5, radius: 0.75, bulk: 1.5 },
  screamer:  { key: 'screamer',  name: 'SCREAMER',    hp: 55,    speed: 3.2, dmg: 6,   score: 200,  color: 0xc89a5a, eye: 0xff88aa, scale: 0.95,  attackCd: 1.8, radius: 0.6,  bulk: 0.9, screamer: true },
  stalker:   { key: 'stalker',   name: 'STALKER',     hp: 75,    speed: 3.8, dmg: 12,  score: 280,  color: 0x5a7a8a, eye: 0x88ffee, scale: 0.98,  attackCd: 1.2, radius: 0.5,  bulk: 0.95, stealth: true },
  bloater:   { key: 'bloater',   name: 'BLOATER',     hp: 180,   speed: 1.6, dmg: 18,  score: 350,  color: 0x7a6a4a, eye: 0xffcc44, scale: 1.2,   attackCd: 2.0, radius: 0.65, bulk: 1.2, exploder: true },
  boss:      { key: 'boss',      name: 'ABOMINATION', hp: 1200,  speed: 2.2, dmg: 42,  score: 2800, color: 0x653a80, eye: 0xff33ee, scale: 2.0,   attackCd: 1.6, radius: 1.05, bulk: 1.7, boss: true },
};

const zombies = [];
const hitMeshes = [];
const zombieGeoCache = {};
function zGeo(key, w, h, d, pivotTop) {
  const id = key + w.toFixed(2) + h.toFixed(2) + d.toFixed(2) + (pivotTop ? 'T' : '');
  if (!zombieGeoCache[id]) {
    const g = new THREE.BoxGeometry(w, h, d);
    if (pivotTop) g.translate(0, -h / 2, 0);
    zombieGeoCache[id] = g;
  }
  return zombieGeoCache[id];
}
const SHADOW_GEO = new THREE.PlaneGeometry(1.45, 1.45);
zombieGeoCache.__shadow = SHADOW_GEO;
const SHADOW_MAT = new THREE.MeshBasicMaterial({ map: TEX.blob, transparent: true, depthWrite: false, opacity: 0.55 });
function makeShadowBlob() {
  const m = new THREE.Mesh(SHADOW_GEO, SHADOW_MAT);
  m.rotation.x = -Math.PI / 2;
  m.position.y = 0.03;
  return m;
}

/* ---- per-type model builders ---- */
function buildWalker(T, c, bodyMat, clothMat, eyeMat, B, s) {
  const g = new THREE.Group();
  const dirtyCloth = clothMat.clone(); dirtyCloth.color.multiplyScalar(0.45);
  // legs
  const legL = new THREE.Mesh(zGeo('leg', 0.16, 0.84, 0.16, true), dirtyCloth);
  legL.position.set(-0.13, 0.84, 0);
  const legR = legL.clone(); legR.position.x = 0.13;
  // torso (tattered shirt)
  const torso = new THREE.Mesh(zGeo('torso', 0.48, 0.68, 0.28, false), dirtyCloth);
  torso.position.y = 1.18;
  // head
  const head = new THREE.Mesh(zGeo('head', 0.34, 0.36, 0.32, false), bodyMat);
  head.position.y = 1.72;
  // jaw
  const jaw = new THREE.Mesh(zGeo('jaw', 0.28, 0.09, 0.1, false), bodyMat);
  jaw.position.set(0, 1.58, 0.21);
  // eyes
  const eyeL = new THREE.Mesh(zGeo('eye', 0.05, 0.04, 0.028, false), eyeMat);
  eyeL.position.set(-0.085, 1.75, 0.165);
  const eyeR = eyeL.clone(); eyeR.position.x = 0.085;
  // arms
  const armL = new THREE.Mesh(zGeo('arm', 0.13, 0.7, 0.13, true), bodyMat);
  armL.position.set(-0.31, 1.45, 0);
  const armR = armL.clone(); armR.position.x = 0.31;
  // bloody tears
  const tear1 = new THREE.Mesh(zGeo('tear', 0.04, 0.12, 0.02, false), new THREE.MeshBasicMaterial({ color: 0x8b1a1a }));
  tear1.position.set(-0.12, 1.65, 0.17); tear1.rotation.x = -0.3;
  const tear2 = tear1.clone(); tear2.position.set(0.1, 1.6, 0.175); tear2.rotation.x = -0.25;

  g.add(legL, legR, torso, head, jaw, eyeL, eyeR, armL, armR, tear1, tear2);
  return { group: g, parts: { legL, legR, armL, armR, head, torso, jaw }, hitParts: [head, eyeL, eyeR, jaw, torso, legL, legR, armL, armR] };
}

function buildRunner(T, c, bodyMat, clothMat, eyeMat, B, s) {
  const g = new THREE.Group();
  const paleSkin = bodyMat.clone(); paleSkin.color.setHex(0xd8c8b8);
  const shirtMat = new THREE.MeshLambertMaterial({ color: 0x2a3a2a });
  // athletic legs
  const legL = new THREE.Mesh(zGeo('rleg', 0.13, 0.9, 0.13, true), paleSkin);
  legL.position.set(-0.11, 0.9, 0);
  const legR = legL.clone(); legR.position.x = 0.11;
  // lean torso
  const torso = new THREE.Mesh(zGeo('rtorso', 0.42, 0.6, 0.22, false), shirtMat);
  torso.position.y = 1.2;
  // head (snapped back)
  const head = new THREE.Mesh(zGeo('rhead', 0.3, 0.32, 0.28, false), paleSkin);
  head.position.set(0, 1.68, 0.02);
  head.rotation.x = -0.1;
  const eyeL = new THREE.Mesh(zGeo('eye', 0.045, 0.04, 0.025, false), eyeMat);
  eyeL.position.set(-0.075, 1.71, 0.145);
  const eyeR = eyeL.clone(); eyeR.position.x = 0.075;
  // arms (pumped)
  const armL = new THREE.Mesh(zGeo('rarm', 0.11, 0.75, 0.11, true), paleSkin);
  armL.position.set(-0.27, 1.42, 0);
  armL.rotation.x = -0.15;
  const armR = armL.clone(); armR.position.x = 0.27;
  // torn sleeves
  const sleeveL = new THREE.Mesh(zGeo('sleeve', 0.13, 0.22, 0.13, true), shirtMat);
  sleeveL.position.set(-0.27, 1.1, 0);
  const sleeveR = sleeveL.clone(); sleeveR.position.x = 0.27;

  g.add(legL, legR, torso, head, eyeL, eyeR, armL, armR, sleeveL, sleeveR);
  return { group: g, parts: { legL, legR, armL, armR, head, torso }, hitParts: [head, eyeL, eyeR, torso, legL, legR, armL, armR] };
}

function buildCrawler(T, c, bodyMat, clothMat, eyeMat, B, s) {
  const g = new THREE.Group();
  const goreMat = bodyMat.clone(); goreMat.color.multiplyScalar(0.7);
  // torso dragged along ground
  const torso = new THREE.Mesh(zGeo('ctorso', 0.5, 0.3, 0.35, false), goreMat);
  torso.position.y = 0.3;
  // head tilted up
  const head = new THREE.Mesh(zGeo('chead', 0.32, 0.3, 0.28, false), goreMat);
  head.position.set(0, 0.52, -0.05);
  head.rotation.x = -0.4;
  const jaw = new THREE.Mesh(zGeo('cjaw', 0.26, 0.08, 0.08, false), goreMat);
  jaw.position.set(0, 0.42, 0.16);
  const eyeL = new THREE.Mesh(zGeo('eye', 0.05, 0.04, 0.025, false), eyeMat);
  eyeL.position.set(-0.08, 0.58, 0.14);
  const eyeR = eyeL.clone(); eyeR.position.x = 0.08;
  // arms (the legs)
  const armL = new THREE.Mesh(zGeo('carm', 0.14, 0.6, 0.14, true), goreMat);
  armL.position.set(-0.28, 0.45, -0.1);
  const armR = armL.clone(); armR.position.x = 0.28;
  // exposed spine
  const spine = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.02, 0.35, 6), bodyMat);
  spine.position.set(0, 0.42, -0.05);
  spine.rotation.x = 0.2;
  // trailing intestines
  const gut = new THREE.Mesh(new THREE.SphereGeometry(0.06, 6, 5), new THREE.MeshLambertMaterial({ color: 0x8a3a3a }));
  gut.position.set(0.05, 0.28, -0.08); gut.scale.set(1, 0.6, 0.8);

  g.add(torso, head, jaw, eyeL, eyeR, armL, armR, spine, gut);
  return { group: g, parts: { legL: armL, legR: armR, armL, armR, head, torso, jaw }, hitParts: [head, eyeL, eyeR, jaw, torso, armL, armR] };
}

function buildSpitter(T, c, bodyMat, clothMat, eyeMat, B, s) {
  const g = new THREE.Group();
  const sickSkin = bodyMat.clone(); sickSkin.color.setHex(0x7a9a3a);
  const vestMat = new THREE.MeshLambertMaterial({ color: 0x1a2a1a });
  // legs
  const legL = new THREE.Mesh(zGeo('leg', 0.17, 0.82, 0.17, true), sickSkin);
  legL.position.set(-0.14, 0.82, 0);
  const legR = legL.clone(); legR.position.x = 0.14;
  // torso with bloated sac
  const torso = new THREE.Mesh(zGeo('storso', 0.55, 0.7, 0.35, false), vestMat);
  torso.position.y = 1.15;
  // neck/throat sac
  const sac = new THREE.Mesh(new THREE.SphereGeometry(0.18, 10, 8), sickSkin);
  sac.position.set(0, 1.55, 0.05);
  sac.scale.set(1.1, 1.0, 1.3);
  // head
  const head = new THREE.Mesh(zGeo('shead', 0.36, 0.38, 0.34, false), sickSkin);
  head.position.y = 1.7;
  const jaw = new THREE.Mesh(zGeo('sjaw', 0.3, 0.1, 0.12, false), sickSkin);
  jaw.position.set(0, 1.56, 0.22);
  jaw.rotation.x = 0.15; // mouth open
  const eyeL = new THREE.Mesh(zGeo('eye', 0.055, 0.045, 0.03, false), eyeMat);
  eyeL.position.set(-0.09, 1.73, 0.17);
  const eyeR = eyeL.clone(); eyeR.position.x = 0.09;
  // arms
  const armL = new THREE.Mesh(zGeo('sarm', 0.14, 0.7, 0.14, true), sickSkin);
  armL.position.set(-0.32, 1.4, 0);
  armL.rotation.x = 0.2;
  const armR = armL.clone(); armR.position.x = 0.32;
  // throat glow
  const glow = new THREE.Mesh(new THREE.SphereGeometry(0.12, 8, 6), new THREE.MeshBasicMaterial({ color: 0xaaff22, transparent: true, opacity: 0.6 }));
  glow.position.set(0, 1.55, 0.05);

  g.add(legL, legR, torso, sac, head, jaw, eyeL, eyeR, armL, armR, glow);
  return { group: g, parts: { legL, legR, armL, armR, head, torso, jaw }, hitParts: [head, eyeL, eyeR, jaw, torso, legL, legR, armL, armR, sac] };
}

function buildBrute(T, c, bodyMat, clothMat, eyeMat, B, s) {
  const g = new THREE.Group();
  const thickSkin = bodyMat.clone(); thickSkin.color.multiplyScalar(1.15);
  const armorMat = new THREE.MeshLambertMaterial({ color: 0x3a2a20 });
  // massive legs
  const legL = new THREE.Mesh(zGeo('bleg', 0.22, 0.95, 0.22, true), thickSkin);
  legL.position.set(-0.19, 0.95, 0);
  const legR = legL.clone(); legR.position.x = 0.19;
  // barrel chest
  const torso = new THREE.Mesh(zGeo('btorso', 0.75, 0.85, 0.45, false), thickSkin);
  torso.position.y = 1.25;
  // metal plates
  const plate = new THREE.Mesh(zGeo('bplate', 0.6, 0.3, 0.04, false), armorMat);
  plate.position.set(0, 1.35, 0.24);
  const plate2 = plate.clone(); plate2.position.y = 1.65;
  // head (small on huge body)
  const head = new THREE.Mesh(zGeo('bhead', 0.38, 0.38, 0.36, false), thickSkin);
  head.position.y = 1.85;
  const jaw = new THREE.Mesh(zGeo('bjaw', 0.32, 0.12, 0.1, false), thickSkin);
  jaw.position.set(0, 1.72, 0.23);
  const eyeL = new THREE.Mesh(zGeo('eye', 0.06, 0.05, 0.03, false), eyeMat);
  eyeL.position.set(-0.1, 1.88, 0.18);
  const eyeR = eyeL.clone(); eyeR.position.x = 0.1;
  // huge arms
  const armL = new THREE.Mesh(zGeo('barm', 0.2, 0.9, 0.2, true), thickSkin);
  armL.position.set(-0.48, 1.6, 0);
  armL.rotation.x = -0.05;
  const armR = armL.clone(); armR.position.x = 0.48;
  // shoulder pauldrons
  for (const sx of [-1, 1]) {
    const pauldron = new THREE.Mesh(new THREE.SphereGeometry(0.18, 8, 6), armorMat);
    pauldron.position.set(sx * 0.45, 1.7, 0);
    pauldron.scale.set(1, 0.7, 1.2);
    g.add(pauldron);
  }
  // spinal ridges
  for (let i = 0; i < 4; i++) {
    const ridge = new THREE.Mesh(new THREE.ConeGeometry(0.05, 0.12, 4), thickSkin);
    ridge.position.set(0, 1.3 + i * 0.15, -0.22);
    ridge.rotation.x = Math.PI;
    g.add(ridge);
  }

  g.add(legL, legR, torso, plate, plate2, head, jaw, eyeL, eyeR, armL, armR);
  return { group: g, parts: { legL, legR, armL, armR, head, torso, jaw }, hitParts: [head, eyeL, eyeR, jaw, torso, legL, legR, armL, armR, plate, plate2] };
}

function buildScreamer(T, c, bodyMat, clothMat, eyeMat, B, s) {
  const g = new THREE.Group();
  const paleSkin = bodyMat.clone(); paleSkin.color.setHex(0xe8d8c8);
  const gownMat = new THREE.MeshLambertMaterial({ color: 0x2a1a2a });
  // legs
  const legL = new THREE.Mesh(zGeo('leg', 0.14, 0.8, 0.14, true), paleSkin);
  legL.position.set(-0.11, 0.8, 0);
  const legR = legL.clone(); legR.position.x = 0.11;
  // torso (hospital gown)
  const torso = new THREE.Mesh(zGeo('storso2', 0.45, 0.62, 0.25, false), gownMat);
  torso.position.y = 1.12;
  // elongated neck
  const neck = new THREE.Mesh(zGeo('neck', 0.1, 0.25, 0.1, false), paleSkin);
  neck.position.y = 1.45;
  // head (mouth wide)
  const head = new THREE.Mesh(zGeo('screamerhead', 0.32, 0.4, 0.35, false), paleSkin);
  head.position.y = 1.68;
  const jaw = new THREE.Mesh(zGeo('screamerjaw', 0.28, 0.15, 0.12, false), paleSkin);
  jaw.position.set(0, 1.53, 0.22);
  jaw.rotation.x = 0.35; // mouth wide open
  const eyeL = new THREE.Mesh(zGeo('eye', 0.06, 0.05, 0.03, false), eyeMat);
  eyeL.position.set(-0.085, 1.72, 0.17);
  const eyeR = eyeL.clone(); eyeR.position.x = 0.085;
  // arms (clawed)
  const armL = new THREE.Mesh(zGeo('screamerarm', 0.12, 0.65, 0.12, true), paleSkin);
  armL.position.set(-0.29, 1.38, 0);
  armL.rotation.x = 0.3;
  const armR = armL.clone(); armR.position.x = 0.29; armR.rotation.x = 0.3;
  // throat sac
  const sac = new THREE.Mesh(new THREE.SphereGeometry(0.14, 10, 8), new THREE.MeshBasicMaterial({ color: 0xff66aa, transparent: true, opacity: 0.5 }));
  sac.position.set(0, 1.5, 0.03);

  g.add(legL, legR, torso, neck, head, jaw, eyeL, eyeR, armL, armR, sac);
  return { group: g, parts: { legL, legR, armL, armR, head, torso, jaw }, hitParts: [head, eyeL, eyeR, jaw, torso, legL, legR, armL, armR, sac] };
}

function buildStalker(T, c, bodyMat, clothMat, eyeMat, B, s) {
  const g = new THREE.Group();
  const camoSkin = bodyMat.clone(); camoSkin.color.setHex(0x4a6a5a);
  const suitMat = new THREE.MeshLambertMaterial({ color: 0x1a2a2a });
  // legs
  const legL = new THREE.Mesh(zGeo('sleg', 0.13, 0.85, 0.13, true), suitMat);
  legL.position.set(-0.11, 0.85, 0);
  const legR = legL.clone(); legR.position.x = 0.11;
  // torso (tactical gear)
  const torso = new THREE.Mesh(zGeo('storso3', 0.42, 0.6, 0.24, false), suitMat);
  torso.position.y = 1.1;
  // vest plates
  const vest = new THREE.Mesh(zGeo('vest', 0.38, 0.25, 0.03, false), new THREE.MeshLambertMaterial({ color: 0x2a3a3a }));
  vest.position.set(0, 1.25, 0.13);
  // head (hooded)
  const head = new THREE.Mesh(zGeo('stalkerhead', 0.3, 0.38, 0.3, false), camoSkin);
  head.position.y = 1.62;
  const eyeL = new THREE.Mesh(zGeo('eye', 0.05, 0.045, 0.025, false), eyeMat);
  eyeL.position.set(-0.07, 1.68, 0.15);
  const eyeR = eyeL.clone(); eyeR.position.x = 0.07;
  // arms
  const armL = new THREE.Mesh(zGeo('stalkerarm', 0.11, 0.7, 0.11, true), suitMat);
  armL.position.set(-0.27, 1.38, 0);
  armL.rotation.x = -0.1;
  const armR = armL.clone(); armR.position.x = 0.27; armR.rotation.x = -0.1;
  // knife on belt
  const knife = new THREE.Mesh(zGeo('bknife', 0.02, 0.18, 0.01, true), new THREE.MeshLambertMaterial({ color: 0x2a2a2a }));
  knife.position.set(0.22, 1.0, 0.13);
  knife.rotation.z = -0.5;

  g.add(legL, legR, torso, vest, head, eyeL, eyeR, armL, armR, knife);
  return { group: g, parts: { legL, legR, armL, armR, head, torso }, hitParts: [head, eyeL, eyeR, torso, legL, legR, armL, armR, vest] };
}

function buildBloater(T, c, bodyMat, clothMat, eyeMat, B, s) {
  const g = new THREE.Group();
  const bloatedSkin = bodyMat.clone(); bloatedSkin.color.setHex(0x8a7a4a);
  const ragsMat = new THREE.MeshLambertMaterial({ color: 0x2a2a1a });
  // short thick legs
  const legL = new THREE.Mesh(zGeo('blleg', 0.18, 0.7, 0.18, true), bloatedSkin);
  legL.position.set(-0.16, 0.7, 0);
  const legR = legL.clone(); legR.position.x = 0.16;
  // huge bloated torso
  const torso = new THREE.Mesh(new THREE.SphereGeometry(0.55, 14, 10), bloatedSkin);
  torso.position.y = 1.0;
  torso.scale.set(1.0, 1.1, 1.15);
  // gas pockets
  for (let i = 0; i < 5; i++) {
    const pocket = new THREE.Mesh(new THREE.SphereGeometry(rand(0.08, 0.14), 8, 6), new THREE.MeshBasicMaterial({ color: 0xffdd44, transparent: true, opacity: 0.5 }));
    pocket.position.set(rand(-0.4, 0.4), rand(0.6, 1.3), rand(-0.4, 0.4));
    g.add(pocket);
  }
  // head sunken into shoulders
  const head = new THREE.Mesh(zGeo('bloaterhead', 0.3, 0.28, 0.3, false), bloatedSkin);
  head.position.y = 1.35;
  const eyeL = new THREE.Mesh(zGeo('eye', 0.045, 0.04, 0.025, false), eyeMat);
  eyeL.position.set(-0.07, 1.38, 0.15);
  const eyeR = eyeL.clone(); eyeR.position.x = 0.07;
  // tiny arms
  const armL = new THREE.Mesh(zGeo('blarm', 0.1, 0.45, 0.1, true), bloatedSkin);
  armL.position.set(-0.35, 1.1, 0);
  const armR = armL.clone(); armR.position.x = 0.35;
  // rupture vents
  for (let i = 0; i < 3; i++) {
    const vent = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.05, 0.08, 6), new THREE.MeshBasicMaterial({ color: 0xffaa22, transparent: true, opacity: 0.7 }));
    vent.position.set(rand(-0.2, 0.2), rand(1.0, 1.3), rand(-0.2, 0.2));
    g.add(vent);
  }

  g.add(legL, legR, torso, head, eyeL, eyeR, armL, armR);
  return { group: g, parts: { legL, legR, armL, armR, head, torso }, hitParts: [head, eyeL, eyeR, torso, legL, legR, armL, armR] };
}

function buildBoss(T, c, bodyMat, clothMat, eyeMat, B, s) {
  const g = new THREE.Group();
  const bossSkin = bodyMat.clone(); bossSkin.color.setHex(0x552a75);
  const armorMat = new THREE.MeshLambertMaterial({ color: 0x1a0a2a });
  // massive legs
  const legL = new THREE.Mesh(zGeo('bosleg', 0.32, 1.3, 0.32, true), bossSkin);
  legL.position.set(-0.28, 1.3, 0);
  const legR = legL.clone(); legR.position.x = 0.28;
  // huge torso
  const torso = new THREE.Mesh(zGeo('bostorso', 1.1, 1.4, 0.7, false), bossSkin);
  torso.position.y = 1.8;
  // fused armor plates
  for (let i = 0; i < 4; i++) {
    const plate = new THREE.Mesh(zGeo('bosplate', 0.9, 0.25, 0.05, false), armorMat);
    plate.position.set(0, 1.1 + i * 0.3, 0.38);
    g.add(plate);
  }
  // head (multiple faces)
  const head = new THREE.Mesh(zGeo('boshead', 0.55, 0.5, 0.5, false), bossSkin);
  head.position.y = 2.65;
  const jaw = new THREE.Mesh(zGeo('bosjaw', 0.45, 0.18, 0.15, false), bossSkin);
  jaw.position.set(0, 2.45, 0.33);
  // three eyes
  const eyeL = new THREE.Mesh(zGeo('eye', 0.09, 0.07, 0.04, false), eyeMat);
  eyeL.position.set(-0.15, 2.72, 0.25);
  const eyeR = eyeL.clone(); eyeR.position.x = 0.15;
  const eyeC = new THREE.Mesh(zGeo('eye', 0.07, 0.06, 0.035, false), eyeMat);
  eyeC.position.set(0, 2.55, 0.26);
  // massive arms
  const armL = new THREE.Mesh(zGeo('bosarm', 0.3, 1.4, 0.3, true), bossSkin);
  armL.position.set(-0.75, 2.2, 0);
  armL.rotation.x = -0.1;
  const armR = armL.clone(); armR.position.x = 0.75;
  // shoulder horns
  for (const sx of [-1, 1]) {
    const horn = new THREE.Mesh(new THREE.ConeGeometry(0.12, 0.5, 6), armorMat);
    horn.position.set(sx * 0.6, 2.4, 0);
    horn.rotation.z = sx * -0.4;
    g.add(horn);
  }
  // spinal column
  for (let i = 0; i < 6; i++) {
    const vert = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 0.18, 6), armorMat);
    vert.position.set(0, 1.2 + i * 0.22, -0.35);
    vert.rotation.x = Math.PI;
    g.add(vert);
  }
  // trailing flesh
  const tail = new THREE.Mesh(new THREE.ConeGeometry(0.15, 0.8, 8), bossSkin);
  tail.position.set(0, 0.8, -0.6);
  tail.rotation.x = -0.3;
  g.add(tail);

  g.add(legL, legR, torso, head, jaw, eyeL, eyeR, eyeC, armL, armR);
  return { group: g, parts: { legL, legR, armL, armR, head, torso, jaw }, hitParts: [head, eyeL, eyeR, eyeC, jaw, torso, legL, legR, armL, armR] };
}

/* ---- dispatch builder ---- */
function buildZombieModel(T) {
  const g = new THREE.Group();
  const c = new THREE.Color(T.color);
  c.offsetHSL(rand(-0.03, 0.03), rand(-0.08, 0.08), rand(-0.05, 0.05));
  const bodyMat = new THREE.MeshLambertMaterial({ color: c });
  const clothMat = new THREE.MeshLambertMaterial({ color: c.clone().multiplyScalar(0.55) });
  const eyeMat = new THREE.MeshBasicMaterial({ color: T.eye });
  const B = T.bulk;
  const s = T.scale * rand(0.95, 1.06);

  let model;
  switch (T.key) {
    case 'walker':   model = buildWalker(T, c, bodyMat, clothMat, eyeMat, B, s); break;
    case 'runner':   model = buildRunner(T, c, bodyMat, clothMat, eyeMat, B, s); break;
    case 'crawler':  model = buildCrawler(T, c, bodyMat, clothMat, eyeMat, B, s); break;
    case 'spitter':  model = buildSpitter(T, c, bodyMat, clothMat, eyeMat, B, s); break;
    case 'brute':    model = buildBrute(T, c, bodyMat, clothMat, eyeMat, B, s); break;
    case 'screamer': model = buildScreamer(T, c, bodyMat, clothMat, eyeMat, B, s); break;
    case 'stalker':  model = buildStalker(T, c, bodyMat, clothMat, eyeMat, B, s); break;
    case 'bloater':  model = buildBloater(T, c, bodyMat, clothMat, eyeMat, B, s); break;
    case 'boss':     model = buildBoss(T, c, bodyMat, clothMat, eyeMat, B, s); break;
    default:         model = buildWalker(T, c, bodyMat, clothMat, eyeMat, B, s);
  }

  g.add(model.group);
  const sFinal = T.scale * rand(0.95, 1.06);
  g.scale.setScalar(sFinal);
  if (T.low) g.scale.y *= 0.55;
  const shadow = makeShadowBlob();
  g.add(shadow);

  // merge materials for disposal
  const allMats = [bodyMat, clothMat, eyeMat];
  return { group: g, parts: model.parts, hitParts: model.hitParts, bodyMat, clothMat, eyeMat, scale: sFinal, shadow, allMats };
}

function waveScaling(w) {
  return {
    hp: 1 + (w - 1) * 0.13,
    dmg: 1 + (w - 1) * 0.07,
    speed: 1 + Math.min(0.55, (w - 1) * 0.035),
  };
}

function spawnZombie(typeKey, wave) {
  const T = TYPES[typeKey];
  const sc = waveScaling(wave);
  const model = buildZombieModel(T);

  // spawn point: ring near walls, away from player
  let sx = 0, sz = 0, ok = false;
  for (let tries = 0; tries < 14 && !ok; tries++) {
    const a = rand(0, Math.PI * 2);
    const r = rand(24, 28.5);
    sx = clamp(Math.cos(a) * r, -28, 28);
    sz = clamp(Math.sin(a) * r, -28, 28);
    if (Math.hypot(sx - player.pos.x, sz - player.pos.z) > 11) ok = true;
  }
  model.group.position.set(sx, -1.35, sz);

  const hp = T.hp * sc.hp * (T.boss ? 1 + (wave / 12) * 0.5 : 1);
  const Z = {
    type: T, group: model.group, parts: model.parts, hitParts: model.hitParts,
    bodyMat: model.bodyMat, eyeMat: model.eyeMat, scale: model.scale,
    hp, maxHp: hp,
    speed: T.speed * sc.speed * rand(0.9, 1.1),
    dmg: T.dmg * sc.dmg,
    radius: T.radius,
    alive: true, deadT: 0, spawnT: 1, phase: rand(0, 6),
    attackCd: rand(0.2, 0.8), lungeT: 0, flashT: 0, spitCd: rand(1, 2.5),
    enraged: false, fallDir: Math.random() < 0.5 ? 1 : -1,
    zigT: rand(0, 6), announced: false, shadow: model.shadow, clothMat: model.clothMat,
  };
  for (const m of Z.hitParts) {
    m.userData.zombie = Z;
    m.userData.isHead = (m === Z.parts.head || m === Z.parts.eyeL || m === Z.parts.eyeR || m === Z.parts.jaw);
  }
  hitMeshes.push(...Z.hitParts);
  zombies.push(Z);
  scene.add(Z.group);

  if (T.boss) { announce('ABOMINATION', 'something huge approaches', true); SFX.roar(1); shake(0.5); }
  return Z;
}

function disposeZombie(Z) {
  scene.remove(Z.group);
  Z.group.traverse(o => {
    if (o.isMesh && o.geometry && !Object.values(zombieGeoCache).includes(o.geometry)) o.geometry.dispose();
  });
  if (Z.allMats) {
    for (const m of Z.allMats) m.dispose();
  } else {
    Z.bodyMat.dispose(); Z.eyeMat.dispose();
    if (Z.clothMat) Z.clothMat.dispose();
  }
  Z.hitParts = null;
}

function killZombie(Z, headshot) {
  Z.alive = false;
  Z.deadT = 0.0001;
  if (Z.shadow) Z.shadow.visible = false;
  game.kills++;
  if (headshot) game.headshots++;
  const base = Z.type.score;
  const pts = Math.round(base * (headshot ? 1.5 : 1) / 10) * 10;
  game.score += pts;
  feed(`+${pts} ${Z.type.name}${headshot ? ' — HEADSHOT' : ''}`, headshot ? 'gold' : '');
  SFX.splat();
  const p = Z.group.position;
  spawnParticles(_v1.set(p.x, 0.9 * Z.scale, p.z), headshot ? 26 : 18, 0x8f1414, 3.2, 2.6);
  placeDecal(p.x, p.z);

  // bloater explosion on death
  if (Z.type.exploder) {
    const exP = p.clone(); exP.y = 0.5;
    spawnParticles(exP, 40, 0xffaa22, 5, 4);
    spawnParticles(exP, 20, 0x8f1414, 4, 3);
    SFX.roar(0.5);
    // damage player
    const pd = exP.distanceTo(player.pos);
    if (pd < 5) hurtPlayer(35 * (1 - pd / 5), false);
    // damage nearby zombies
    for (const O of zombies) {
      if (O.alive && O !== Z) {
        const od = exP.distanceTo(O.group.position);
        if (od < 4) O.hp -= 80;
      }
    }
    feed('BLOATER RUPTURES!', 'red');
  }

  // drops
  if (Z.type.boss) { spawnPickup('ammo', p.x + 0.8, p.z); spawnPickup('med', p.x - 0.8, p.z); }
  else if (Z.type.key === 'brute') { spawnPickup(Math.random() < 0.6 ? 'ammo' : 'med', p.x, p.z); }
  else {
    if (Math.random() < 0.08 * game.dropMul) spawnPickup('ammo', p.x, p.z);
    else if (Math.random() < 0.045 * game.dropMul) spawnPickup('med', p.x, p.z);
  }
}

/* ---- zombie update ---- */
const _zv = new THREE.Vector3();
function updateZombies(dt) {
  const px = player.pos.x, pz = player.pos.z;
  for (let i = zombies.length - 1; i >= 0; i--) {
    const Z = zombies[i];
    const g = Z.group;
    // spawn rise
    if (Z.spawnT > 0) {
      Z.spawnT -= dt;
      g.position.y = -1.35 * Math.max(0, Z.spawnT);
      if (Z.spawnT <= 0) g.position.y = 0;
    }
    // death
    if (!Z.alive) {
      Z.deadT += dt;
      const t = Math.min(1, Z.deadT / 0.4);
      g.rotation.x = Z.fallDir * -Math.PI / 2 * t;
      g.rotation.z = Z.fallDir * 0.3 * t;
      if (Z.deadT > 1.1) g.position.y = -(Z.deadT - 1.1) * 0.9;
      if (Z.deadT > 2.4) {
        for (const m of Z.hitParts) { const idx = hitMeshes.indexOf(m); if (idx >= 0) hitMeshes.splice(idx, 1); }
        disposeZombie(Z);
        zombies.splice(i, 1);
      }
      continue;
    }

    const dx = px - g.position.x, dz = pz - g.position.z;
    const dist = Math.hypot(dx, dz);
    const T = Z.type;
    const headH = (T.low ? 0.55 : 1.68) * Z.scale;

    // face player
    const targetYaw = Math.atan2(dx, dz);
    let dYaw = targetYaw - g.rotation.y;
    while (dYaw > Math.PI) dYaw -= Math.PI * 2;
    while (dYaw < -Math.PI) dYaw += Math.PI * 2;
    g.rotation.y += clamp(dYaw, -4 * dt, 4 * dt);

    // move intent
    let mvx = 0, mvz = 0;
    let spd = Z.speed;
    const canAct = Z.spawnT <= 0;

    if (T.ranged) {
      if (dist < 4.5) { mvx = -dx / dist; mvz = -dz / dist; }              // retreat
      else if (dist > 13) { mvx = dx / dist; mvz = dz / dist; }            // approach
      else { mvx = dx / dist; mvz = dz / dist; }                            // close the gap
      if (canAct && dist < 26 && dist > 5) {
        Z.spitCd -= dt;
        if (Z.spitCd <= 0 && hasLOS(g.position.x, headH, g.position.z, px, 1.55, pz)) {
          fireSpit(g.position.x, headH, g.position.z);
          Z.spitCd = T.attackCd * rand(0.85, 1.3);
        }
      }
    } else {
      let swvx = 0, swvz = 0;
      if (T.key === 'runner') { // serpentine
        Z.zigT += dt * 3;
        const px2 = -dz / dist, pz2 = dx / dist;
        const sw = Math.sin(Z.zigT) * 0.55;
        swvx = px2 * sw; swvz = pz2 * sw;
      }
      mvx = dx / dist + swvx; mvz = dz / dist + swvz;
      const ml = Math.hypot(mvx, mvz) || 1;
      mvx /= ml; mvz /= ml;
    }

    // brute enrage
    if ((T.key === 'brute' || T.boss) && !Z.enraged && Z.hp < Z.maxHp * 0.3) {
      Z.enraged = true; Z.speed *= 1.3;
      Z.eyeMat.color.setHex(0xff1111);
      if (T.key === 'brute') feed('BRUTE ENRAGED', 'red');
      SFX.roar(0.5);
    }

    // stalker stealth: invisible when player not looking at it
    if (T && T.stealth) {
      const toZombie = _v1.set(g.position.x - px, 0, g.position.z - pz).normalize();
      const playerFacing = _v2.set(-Math.sin(player.yaw), 0, -Math.cos(player.yaw));
      const dot = toZombie.dot(playerFacing);
      const observed = dot > 0.7 && dist < 25;
      if (!observed) {
        Z.stealthT = (Z.stealthT || 0) + dt;
        if (Z.stealthT > 1.0) {
          g.traverse(m => { if (m.isMesh && m.material) m.material.transparent = true, m.material.opacity = 0.15; });
          Z.stealthed = true;
          spd *= 1.4;
        }
      } else {
        if (Z.stealthed) {
          g.traverse(m => { if (m.isMesh && m.material) m.material.transparent = false, m.material.opacity = 1; });
          Z.stealthed = false;
        }
        Z.stealthT = 0;
      }
    }

    // screamer: periodically screams, calls nearby zombies
    if (T.screamer) {
      Z.screamCd = (Z.screamCd || 8) - dt;
      if (Z.screamCd <= 0 && dist < 30) {
        Z.screamCd = rand(7, 12);
        SFX.roar(0.4);
        // speed boost nearby zombies
        for (const O of zombies) {
          if (O.alive && O !== Z) {
            const od = Math.hypot(O.group.position.x - g.position.x, O.group.position.z - g.position.z);
            if (od < 15) O.speed *= 1.25;
          }
        }
        feed('SCREAMER CALLS THE HORDE', 'red');
      }
    }

    // bloater: death explosion
    // (handled in killZombie)

    // attack
    if (canAct && dist < Z.radius + 1.15) {
      mvx = mvz = 0;
      Z.attackCd -= dt;
      if (Z.attackCd <= 0) {
        Z.attackCd = T.attackCd;
        Z.lungeT = 0.3;
        hurtPlayer(Z.dmg, Z.boss);
      }
    }

    // move & collide
    if (canAct && (mvx || mvz) && Z.lungeT <= 0) {
      g.position.x += mvx * spd * dt;
      g.position.z += mvz * spd * dt;
    }
    // separation from other zombies
    for (let j = 0; j < zombies.length; j++) {
      if (j === i) continue;
      const O = zombies[j];
      if (!O.alive || O.spawnT > 0) continue;
      const ox = g.position.x - O.group.position.x;
      const oz = g.position.z - O.group.position.z;
      const rr = Z.radius + O.radius;
      const d2 = ox * ox + oz * oz;
      if (d2 > 0.0001 && d2 < rr * rr) {
        const d = Math.sqrt(d2);
        const push = (rr - d) * 0.5;
        g.position.x += ox / d * push;
        g.position.z += oz / d * push;
      }
    }
    // obstacles (zombies always ground-level)
    resolveCircle(g.position, Z.radius, 0);

    // animation
    const moving = (mvx || mvz) ? 1 : 0;
    Z.phase += dt * (2.2 + spd * 1.6) * (moving || T.ranged ? 1 : 0.15);
    const sw = Math.sin(Z.phase);
    const P = Z.parts;

    switch (T.key) {
      case 'crawler': {
        // drag with arms, torso low
        P.armL.rotation.x = -1.35 + Math.sin(Z.phase * 2.1) * 0.8;
        P.armR.rotation.x = -1.35 - Math.sin(Z.phase * 2.1) * 0.8;
        P.legL.rotation.x = 1.2; P.legR.rotation.x = 1.2; // arms act as legs
        if (P.torso) P.torso.rotation.x = 0.2;
        break;
      }
      case 'runner': {
        P.armL.rotation.x = 0.6 + sw * 0.6; P.armR.rotation.x = 0.6 - sw * 0.6;
        P.legL.rotation.x = sw * 1.2; P.legR.rotation.x = -sw * 1.2;
        if (P.torso) P.torso.rotation.x = 0.4;
        break;
      }
      case 'spitter': {
        // hunched, throat pulsing
        const pulse = Math.sin(Z.phase * 2.5) * 0.08;
        P.armL.rotation.x = -1.1 + sw * 0.2; P.armR.rotation.x = -1.1 - sw * 0.2;
        P.legL.rotation.x = sw * 0.5; P.legR.rotation.x = -sw * 0.5;
        if (P.torso) P.torso.scale.set(1 + pulse, 1 + pulse * 0.5, 1 + pulse);
        if (P.head) P.head.rotation.x = -0.15 + pulse * 2;
        break;
      }
      case 'brute': {
        // heavy, slow swing
        P.armL.rotation.x = -1.15 + sw * 0.25; P.armR.rotation.x = -1.15 - sw * 0.25;
        P.legL.rotation.x = sw * 0.5; P.legR.rotation.x = -sw * 0.5;
        if (P.torso) P.torso.rotation.x = 0.15;
        break;
      }
      case 'screamer': {
        // arched back, throat expanded
        P.armL.rotation.x = -0.5 + sw * 0.3; P.armR.rotation.x = -0.5 - sw * 0.3;
        P.legL.rotation.x = sw * 0.6; P.legR.rotation.x = -sw * 0.6;
        if (P.torso) P.torso.rotation.x = -0.2;
        if (P.head) P.head.rotation.x = -0.3;
        break;
      }
      case 'stalker': {
        // crouched, ready to pounce
        const crouch = moving ? 0.3 : 0.1;
        P.armL.rotation.x = -0.8 + sw * 0.2; P.armR.rotation.x = -0.8 - sw * 0.2;
        P.legL.rotation.x = sw * 0.7 + crouch; P.legR.rotation.x = -sw * 0.7 + crouch;
        if (P.torso) P.torso.rotation.x = 0.25;
        break;
      }
      case 'bloater': {
        // waddle, gas pockets pulse
        const pulse = Math.sin(Z.phase * 1.8) * 0.1;
        P.armL.rotation.x = -0.6 + sw * 0.15; P.armR.rotation.x = -0.6 - sw * 0.15;
        P.legL.rotation.x = sw * 0.35; P.legR.rotation.x = -sw * 0.35;
        if (P.torso) { P.torso.scale.set(1 + pulse, 1 + pulse, 1 + pulse * 0.5); }
        break;
      }
      case 'boss': {
        // massive, deliberate
        P.armL.rotation.x = -1.1 + sw * 0.18; P.armR.rotation.x = -1.1 - sw * 0.18;
        P.legL.rotation.x = sw * 0.45; P.legR.rotation.x = -sw * 0.45;
        if (P.torso) P.torso.rotation.x = 0.18;
        break;
      }
      default: { // walker
        const armBase = -1.25;
        P.armL.rotation.x = armBase + sw * 0.16;
        P.armR.rotation.x = armBase - sw * 0.16;
        P.legL.rotation.x = sw * 0.62; P.legR.rotation.x = -sw * 0.62;
        if (P.torso) P.torso.rotation.x = 0.08;
      }
    }

    // common head bob
    if (P.head) P.head.rotation.z = Math.sin(Z.phase * 0.7) * 0.09;

    // lunge
    if (Z.lungeT > 0) {
      Z.lungeT -= dt;
      const l = Math.sin((1 - Z.lungeT / 0.3) * Math.PI);
      if (P.armL) P.armL.rotation.x = -1.25 - l * 1.1;
      if (P.armR) P.armR.rotation.x = -1.25 - l * 1.1;
      g.rotation.x = -l * 0.14;
    } else if (g.rotation.x) g.rotation.x = 0;

    // hit flash
    if (Z.flashT > 0) {
      Z.flashT -= dt;
      Z.bodyMat.emissive.setRGB(0.55 * (Z.flashT / 0.12), 0.05, 0.02);
      if (Z.flashT <= 0) Z.bodyMat.emissive.setRGB(0, 0, 0);
    }
  }
}

/* line of sight check (solid meshes only) */
const losRay = new THREE.Raycaster();
function hasLOS(x1, y1, z1, x2, y2, z2) {
  _v1.set(x1, y1, z1);
  _v2.set(x2, y2, z2).sub(_v1);
  const d = _v2.length();
  losRay.set(_v1, _v2.normalize());
  losRay.far = d;
  const hits = losRay.intersectObjects(solidMeshes, false);
  return hits.length === 0;
}

/* ---- spit projectiles ---- */
const spits = [];
function fireSpit(x, y, z) {
  _v1.set(x, y, z);
  _v2.copy(camera.position).sub(_v1);
  const d = _v2.length();
  _v2.normalize().multiplyScalar(Math.min(13, 6 + d * 0.35));
  _v2.y += 1.6 + d * 0.05;
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.1, 8, 8),
    new THREE.MeshBasicMaterial({ color: 0xa4ff3f }));
  mesh.position.copy(_v1);
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({
    map: TEX.glow, color: 0x7dff2d, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending
  }));
  glow.scale.set(0.55, 0.55, 1);
  mesh.add(glow);
  scene.add(mesh);
  spits.push({ mesh, vel: _v2.clone(), t: 4 });
  SFX.spit();
}
function updateSpits(dt) {
  for (let i = spits.length - 1; i >= 0; i--) {
    const s = spits[i];
    s.t -= dt;
    s.vel.y -= 6.5 * dt;
    s.mesh.position.addScaledVector(s.vel, dt);
    const p = s.mesh.position;
    const dp = Math.hypot(p.x - player.pos.x, p.z - player.pos.z);
    const hitPlayer = dp < 0.75 && Math.abs(p.y - (camera.position.y)) < 1.6;
    if (hitPlayer || p.y < 0.06 || s.t <= 0) {
      if (hitPlayer) hurtPlayer(14 * waveScaling(game.wave).dmg, false);
      else if (dp < 2.4 && p.y < 0.5) hurtPlayer(10 * waveScaling(game.wave).dmg, false);
      spawnParticles(p, 14, 0x86c22e, 2.4, 1.6);
      scene.remove(s.mesh);
      s.mesh.geometry.dispose(); s.mesh.material.dispose();
      spits.splice(i, 1);
    }
  }
}

/* ============================================================
   PICKUPS
   ============================================================ */
const pickups = [];
function spawnPickup(kind, x, z) {
  const g = new THREE.Group();
  if (kind === 'ammo') {
    const box = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.22, 0.24),
      new THREE.MeshLambertMaterial({ color: 0x1f2c1f }));
    const top = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.05, 0.16),
      new THREE.MeshBasicMaterial({ color: 0x86ff4d }));
    top.position.y = 0.14;
    g.add(box, top);
  } else {
    const box = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.24, 0.26),
      new THREE.MeshLambertMaterial({ color: 0xd8d4c8 }));
    const c1 = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.015, 0.06), new THREE.MeshBasicMaterial({ color: 0xd22 }));
    c1.position.y = 0.125;
    const c2 = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.015, 0.22), new THREE.MeshBasicMaterial({ color: 0xd22 }));
    c2.position.y = 0.125;
    g.add(box, c1, c2);
  }
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({
    map: TEX.glow, color: kind === 'ammo' ? 0x86ff4d : 0xff5a4d,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0.55
  }));
  glow.scale.set(1.1, 1.1, 1);
  g.add(glow);
  g.position.set(clamp(x, -27, 27), 0.35, clamp(z, -27, 27));
  scene.add(g);
  pickups.push({ g, kind, t: 24, bob: rand(0, 6) });
}
function updatePickups(dt) {
  for (let i = pickups.length - 1; i >= 0; i--) {
    const p = pickups[i];
    p.t -= dt;
    p.bob += dt * 3;
    p.g.position.y = 0.4 + Math.sin(p.bob) * 0.09;
    p.g.rotation.y += dt * 2.2;
    const glow = p.g.children[p.g.children.length - 1];
    glow.material.opacity = p.t < 5 ? (Math.sin(p.bob * 6) * 0.5 + 0.5) * 0.55 : 0.55;
    const d = Math.hypot(p.g.position.x - player.pos.x, p.g.position.z - player.pos.z);
    if (d < 1.6) {
      if (p.kind === 'ammo') { gun.reserve = Math.min(gun.reserveMax, gun.reserve + 45); feed('+45 AMMO', 'gold'); }
      else { player.hp = Math.min(player.maxHp, player.hp + 30); feed('+30 HEALTH', 'gold'); }
      SFX.pickup();
      removePickup(p, i); continue;
    }
    if (p.t <= 0) removePickup(p, i);
  }
}
function removePickup(p, i) {
  scene.remove(p.g);
  p.g.traverse(o => { if (o.isMesh) { o.geometry.dispose(); o.material.dispose(); } });
  pickups.splice(i, 1);
}

/* ============================================================
   PLAYER
   ============================================================ */
const player = {
  pos: new THREE.Vector3(0, 0, 20),
  yaw: Math.PI, pitch: 0,
  vy: 0, jumpY: 0, onGround: true, jumpLatch: false, coyote: 0,
  hp: 100, maxHp: 100,
  speedMul: 1, regen: 5, lastHurt: 99,
  bobT: 0,
};
const keys = {};
let firing = false, adsHeld = false, reloading = false, reloadT = 0, reloadFlags = {}, landDip = 0;
let swapT = 0, knifeSwingT = 0, knifeCd = 0, knifeImpactT = 0;
let fireTimer = 0, bloom = 0, muzzleT = 0, shakeT = 0, vignetteT = 0;
let emptyClickDone = false;
let fovTarget = 75;

function shake(v) { shakeT = Math.max(shakeT, v); }

function hurtPlayer(dmg, boss) {
  if (game.phase === 'over') return;
  player.hp -= dmg;
  player.lastHurt = 0;
  vignetteT = 1;
  shake(boss ? 0.55 : 0.3);
  SFX.hurt();
  if (player.hp <= 0) { player.hp = 0; die(); }
}

function die() {
  game.phase = 'over';
  firing = false;
  if (game.upgradeOpen) closeUpgradePicker();
  game.expectUnlock = true;
  document.exitPointerLock && document.exitPointerLock();
  ui.deathfade.style.opacity = 1;
  setTimeout(showGameOver, 1500);
}

// highest surface under the player that their feet can reach
function groundHeightAt(x, z, feetY) {
  let h = 0;
  for (const o of obstacles) {
    if (o.height > feetY + 0.25) continue; // too high to stand on from here
    if (x > o.minX - 0.15 && x < o.maxX + 0.15 && z > o.minZ - 0.15 && z < o.maxZ + 0.15) {
      if (o.height > h) h = o.height;
    }
  }
  return h;
}

function resolveCircle(pos, r, feetY) {
  const fy = feetY || 0;
  for (const o of obstacles) {
    if (o.height <= fy + 0.25) continue; // feet above it: pass over
    if (pos.x > o.minX - r && pos.x < o.maxX + r && pos.z > o.minZ - r && pos.z < o.maxZ + r) {
      const dl = pos.x - (o.minX - r); // push left
      const dr = (o.maxX + r) - pos.x; // push right
      const db = pos.z - (o.minZ - r);
      const df = (o.maxZ + r) - pos.z;
      const m = Math.min(dl, dr, db, df);
      if (m === dl) pos.x = o.minX - r;
      else if (m === dr) pos.x = o.maxX + r;
      else if (m === db) pos.z = o.minZ - r;
      else pos.z = o.maxZ + r;
    }
  }
  const lim = ARENA_HALF - 0.8 - r;
  pos.x = clamp(pos.x, -lim, lim);
  pos.z = clamp(pos.z, -lim, lim);
}

function updatePlayer(dt) {
  const live = (game.phase === 'combat' || game.phase === 'countdown' || game.phase === 'cleared') && !game.paused;
  const sens = game.sens * (adsHeld ? 0.65 : 1);

  if (live) {
    // mouse-look fallback: without pointer lock the cursor stops at window edges,
    // so keep turning while it rests near one
    if (game.lockUnavailable && document.pointerLockElement !== canvas) {
      const EDGE = 110, W = window.innerWidth, H = window.innerHeight;
      let tx = 0, ty = 0;
      if (mousePos.x < EDGE) tx = (EDGE - mousePos.x) / EDGE;
      else if (mousePos.x > W - EDGE) tx = -(mousePos.x - (W - EDGE)) / EDGE;
      if (mousePos.y < EDGE) ty = (EDGE - mousePos.y) / EDGE;
      else if (mousePos.y > H - EDGE) ty = -(mousePos.y - (H - EDGE)) / EDGE;
      player.yaw += tx * 2.6 * dt;
      player.pitch = clamp(player.pitch + ty * 1.7 * dt, -1.45, 1.45);
    }

    // movement (KeyZ covers AZERTY; Q is reserved for weapon swap)
    let mx = 0, mz = 0;
    if (keys.KeyW || keys.KeyZ) mz -= 1;
    if (keys.KeyS) mz += 1;
    if (keys.KeyA) mx -= 1;
    if (keys.KeyD) mx += 1;
    const sprint = keys.ShiftLeft || keys.ShiftRight;
    const moving = mx || mz;
    let speed = 6 * player.speedMul * (sprint ? 1.45 : 1) * (adsHeld ? 0.6 : 1);
    if (!player.onGround) speed *= JUMP.airControl; // limited air control
    if (moving) {
      const l = Math.hypot(mx, mz);
      mx /= l; mz /= l;
      // camera basis on the ground plane: forward = (-sin, -cos), right = (cos, -sin)
      const sin = Math.sin(player.yaw), cos = Math.cos(player.yaw);
      player.pos.x += (mx * cos + mz * sin) * speed * dt;
      player.pos.z += (-mx * sin + mz * cos) * speed * dt;
      player.bobT += dt * (sprint ? 11 : 8);
      if (player.onGround && Math.sin(player.bobT * 0.5) > 0.96) SFX.step();
    }
    resolveCircle(player.pos, 0.45, player.jumpY);

    // jump & gravity with height-aware platforms
    const support = groundHeightAt(player.pos.x, player.pos.z, player.jumpY);
    if (player.onGround) {
      if (player.jumpY > support + 0.02) {   // walked off an edge
        player.onGround = false;
        player.vy = 0;
        player.coyote = COYOTE_TIME;
      } else {
        player.jumpY = support;
        player.coyote = COYOTE_TIME;
      }
    }
    // edge-triggered jump (no bunny-hop while Space is held), with coyote grace
    if (keys.Space && !player.jumpLatch && (player.onGround || player.coyote > 0)) {
      player.vy = JUMP.velocity;
      player.onGround = false;
      player.jumpLatch = true;
      player.coyote = 0;
    }
    if (!keys.Space) player.jumpLatch = false;
    if (!player.onGround) {
      player.coyote = Math.max(0, player.coyote - dt);
      player.jumpY += player.vy * dt;
      player.vy -= JUMP.gravity * dt;
      const landing = groundHeightAt(player.pos.x, player.pos.z, player.jumpY);
      if (player.vy <= 0 && player.jumpY <= landing) {
        const impact = Math.max(0, -player.vy);
        player.jumpY = landing; player.onGround = true; player.vy = 0;
        landDip = Math.min(0.16, impact * 0.022);
        SFX.land(clamp(impact / 6, 0.15, 1));
      }
      if (player.jumpY < 0) player.jumpY = 0;
    }
    landDip = lerp(landDip, 0, 1 - Math.exp(-dt * 13));

    // regen
    player.lastHurt += dt;
    if (player.lastHurt > 6 && player.hp < player.maxHp) {
      player.hp = Math.min(player.maxHp, player.hp + player.regen * dt);
    }

    // fire
    fireTimer -= dt;
    if (firing && !reloading && game.weapon === 'rifle') {
      if (gun.ammo > 0) {
        while (fireTimer <= 0) { shoot(); fireTimer += 60 / gun.rpm; }
      } else {
        if (!emptyClickDone) { SFX.click(); emptyClickDone = true; startReload(); }
      }
    } else if (fireTimer < 0) fireTimer = 0;

    // reload
    if (reloading) {
      reloadT -= dt;
      const rp = clamp(1 - reloadT / gun.reloadT, 0, 1);
      if (!reloadFlags.magOut && rp >= 0.21) { reloadFlags.magOut = true; spawnMagProp(); }
      if (reloadT <= 0) {
        const need = gun.mag - gun.ammo;
        const take = Math.min(need, gun.reserve);
        gun.ammo += take; gun.reserve -= take;
        reloading = false;
      }
    }
  }

  // camera
  const bobAmt = (keys.KeyW || keys.KeyS || keys.KeyA || keys.KeyD) && player.onGround ? 1 : 0;
  const bobY = Math.sin(player.bobT * 2) * 0.02 * bobAmt * (adsHeld ? 0.3 : 1);
  camera.position.set(player.pos.x, 1.7 + player.jumpY + bobY - landDip, player.pos.z);
  camera.rotation.y = player.yaw;
  camera.rotation.x = player.pitch;
  camera.rotation.z = 0;
  if (shakeT > 0) {
    shakeT -= dt * 2.2;
    camera.position.x += rand(-1, 1) * shakeT * 0.09;
    camera.position.y += rand(-1, 1) * shakeT * 0.09;
    camera.rotation.z += rand(-1, 1) * shakeT * 0.02;
  }
  if (game.phase === 'over') {
    camera.rotation.z = lerp(camera.rotation.z, 0.55, dt * 2);
    camera.position.y = lerp(camera.position.y, 0.9, dt * 1.2);
  }

  // fov
  const sprintNow = (keys.ShiftLeft || keys.ShiftRight) && (keys.KeyW || keys.KeyA || keys.KeyS || keys.KeyD);
  fovTarget = 75 + (sprintNow ? 7 : 0) - (adsHeld ? 22 : 0);
  if (Math.abs(camera.fov - fovTarget) > 0.05) {
    camera.fov = lerp(camera.fov, fovTarget, 1 - Math.exp(-dt * 12));
    camera.updateProjectionMatrix();
  }

  // gun pose
  const target = adsHeld ? ADS_POS : HIP_POS;
  const kick = muzzleT / 0.06;
  _v1.copy(target);
  _v1.x += Math.cos(player.bobT) * 0.008 * bobAmt * (adsHeld ? 0.2 : 1);
  _v1.y += Math.sin(player.bobT * 2) * 0.01 * bobAmt * (adsHeld ? 0.2 : 1) - landDip * 0.6;
  _v1.z += kick * 0.07;
  gunGroup.position.lerp(_v1, 1 - Math.exp(-dt * 16));
  let grx = kick * 0.09, grz = 0, gry = 0;
  if (reloading) {
    // phased reload: cant the gun, swap the mag by hand, tap the bolt
    const p = clamp(1 - reloadT / gun.reloadT, 0, 1);
    const dip  = keyframe(p, RELOAD_POSE.dip);
    const cant = keyframe(p, RELOAD_POSE.cant);
    const tilt = keyframe(p, RELOAD_POSE.tilt);
    grx -= tilt; grz += cant; gry += cant * 0.5;
    _v2.copy(target);
    _v2.y -= dip * 0.13;
    _v2.x += cant * 0.05;
    gunGroup.position.lerp(_v2, 1 - Math.exp(-dt * 14));

    // magazine: slide out, vanish, then a fresh one rises in
    const mag = gunParts.mag;
    if (p < 0.12) {
      mag.visible = true; mag.position.copy(gunParts.magHome);
    } else if (p < 0.22) {
      mag.visible = true;
      mag.position.copy(gunParts.magHome);
      mag.position.y -= (p - 0.12) / 0.10 * 0.18;
    } else if (p < 0.38) {
      mag.visible = false;
    } else {
      mag.visible = true;
      const q = clamp((p - 0.38) / 0.08, 0, 1);
      mag.position.copy(gunParts.magHome);
      mag.position.y -= (1 - q) * 0.30;
    }

    // gloved hand works the magwell
    const handQ = clamp((p - 0.10) / 0.08, 0, 1) * clamp((0.52 - p) / 0.06, 0, 1);
    gunParts.hand.visible = handQ > 0.01;
    if (gunParts.hand.visible) {
      gunParts.hand.position.set(-0.02, -0.30 + handQ * 0.10, 0.02 + Math.sin(handQ * Math.PI) * 0.05);
    }

    // charging handle pulls back near the end
    gunParts.bolt.position.z = gunParts.boltHomeZ + keyframe(p, RELOAD_POSE.bolt) * 0.07;
  } else {
    gunParts.mag.visible = true;
    gunParts.mag.position.copy(gunParts.magHome);
    gunParts.hand.visible = false;
    gunParts.bolt.position.z = gunParts.boltHomeZ;
  }
  gunGroup.rotation.x = lerp(gunGroup.rotation.x, grx, 0.5);
  gunGroup.rotation.y = lerp(gunGroup.rotation.y, gry, 0.5);
  gunGroup.rotation.z = lerp(gunGroup.rotation.z, grz, 0.5);

  updateKnifePose(dt, bobAmt);

  // muzzle flash + light
  if (muzzleT > 0) {
    muzzleT -= dt;
    const k = Math.max(0, muzzleT / 0.06);
    muzzleFlashSprite.visible = k > 0.35;
    muzzleFlashSprite.material.rotation = rand(0, Math.PI * 2);
    muzzleLight.intensity = k * 2.4;
    if (muzzleT <= 0) { muzzleFlashSprite.visible = false; muzzleLight.intensity = 0; }
  }

  // bloom & crosshair
  bloom = Math.max(0, bloom - dt * 0.045);
  const chGap = adsHeld ? 4 : 7 + bloom * 900 + (bobAmt ? 2 : 0) + (!player.onGround ? 5 : 0);
  ui.crosshair.style.setProperty('--gap', chGap + 'px');

  // vignette
  if (vignetteT > 0) vignetteT = Math.max(0, vignetteT - dt * 1.4);
  let lowPulse = 0;
  if (player.hp < 30 && game.phase !== 'over') lowPulse = (Math.sin(performance.now() * 0.006) * 0.5 + 0.5) * 0.3;
  ui.vignette.style.opacity = Math.min(0.95, vignetteT * 0.75 + lowPulse);
}

/* ---------------- shooting ---------------- */
const shootRay = new THREE.Raycaster();
shootRay.far = gun.range;
const _ndc = new THREE.Vector2();
const _muzzle = new THREE.Vector3();

function shoot() {
  gun.ammo--;
  game.shotsFired++;
  muzzleT = 0.06;
  bloom = Math.min(0.03, bloom + 0.0055);
  // recoil
  player.pitch -= 0.0042 * (adsHeld ? 0.6 : 1);
  player.yaw += rand(-1, 1) * 0.0012;
  ejectCasing();
  SFX.shoot();

  // spread
  const spreadRad = (0.0035 + bloom + (player.onGround ? 0 : 0.01)) * (adsHeld ? 0.35 : 1);
  _ndc.set(rand(-spreadRad, spreadRad) * 1.4, rand(-spreadRad, spreadRad) * 1.4);
  shootRay.setFromCamera(_ndc, camera);
  shootRay.far = gun.range;

  const zHits = shootRay.intersectObjects(hitMeshes, false);
  const bHits = shootRay.intersectObjects(solidMeshes, false);
  let zHit = null;
  for (const h of zHits) {
    const Z = h.object.userData.zombie;
    if (Z && Z.alive && Z.spawnT <= 0) { zHit = h; break; }
  }
  const bHit = bHits.length ? bHits[0] : null;

  muzzleFlashSprite.getWorldPosition(_muzzle);
  let end;

  if (zHit && (!bHit || zHit.distance < bHit.distance)) {
    end = zHit.point;
    const Z = zHit.object.userData.zombie;
    const head = zHit.object.userData.isHead;
    const dmg = gun.dmg * (head ? gun.headMul : 1);
    Z.hp -= dmg;
    Z.flashT = 0.12;
    game.shotsHit++;
    // knockback
    const kb = Z.type.boss ? 0.02 : Z.type.key === 'brute' ? 0.05 : 0.14;
    _v1.subVectors(Z.group.position, player.pos); _v1.y = 0; _v1.normalize();
    Z.group.position.addScaledVector(_v1, kb);
    spawnParticles(zHit.point, head ? 14 : 8, 0x8f1414, 2.6, 1.8);
    hitmarker(head);
    if (Z.hp <= 0) { killZombie(Z, head); SFX.headshot(); }
    else SFX.flesh();
  } else if (bHit) {
    end = bHit.point;
    spawnParticles(bHit.point, 5, 0xcfc5a0, 1.8, 1.2);
  } else {
    end = _v1.copy(camera.position)
      .add(_v2.copy(camera.getWorldDirection(_v3)).multiplyScalar(gun.range));
  }
  fireTracer(_muzzle, end);
}

function hitmarker(head) {
  ui.hitmarker.classList.toggle('head', !!head);
  ui.hitmarker.classList.remove('show');
  void ui.hitmarker.offsetWidth;
  ui.hitmarker.classList.add('show');
}

function startReload() {
  if (game.weapon !== 'rifle') return;
  if (reloading || gun.ammo >= gun.mag || gun.reserve <= 0) return;
  reloading = true;
  reloadT = gun.reloadT;
  reloadFlags = {};
  SFX.reloadSeq(gun.reloadT);
  feed('RELOADING', '');
}

/* ---------------- weapon switching + knife combat ---------------- */
function equipWeapon(w) {
  if (!isPlaying() || swapT > 0 || game.weapon === w) return;
  game.weapon = w;
  swapT = 0.28;
  firing = false;
  adsHeld = false;
  reloading = false;
  SFX.click();
}

function knifeAttack() {
  if (swapT > 0 || knifeCd > 0 || !isPlaying()) return;
  knifeCd = 0.5;
  knifeSwingT = 0.30;
  knifeImpactT = 0.11;
  SFX.whoosh();
}

function knifeHit() {
  _ndc.set(0, 0);
  camera.updateMatrixWorld(true);
  shootRay.setFromCamera(_ndc, camera);
  shootRay.far = 2.2;
  const hits = shootRay.intersectObjects(hitMeshes, false);
  for (const h of hits) {
    const Z = h.object.userData.zombie;
    if (!Z || !Z.alive || Z.spawnT > 0) continue;
    const head = h.object.userData.isHead;
    Z.hp -= 130 * (head ? 2 : 1);
    Z.flashT = 0.12;
    const kb = Z.type.boss ? 0.06 : Z.type.key === 'brute' ? 0.12 : 0.35;
    _v1.subVectors(Z.group.position, player.pos); _v1.y = 0; _v1.normalize();
    Z.group.position.addScaledVector(_v1, kb);
    spawnParticles(h.point, head ? 18 : 12, 0x8f1414, 3, 2);
    hitmarker(head);
    SFX.flesh();
    if (Z.hp <= 0) killZombie(Z, head);
    break;
  }
}

function updateKnifePose(dt, bobAmt) {
  if (knifeCd > 0) knifeCd -= dt;
  if (swapT > 0) swapT = Math.max(0, swapT - dt);
  if (knifeSwingT > 0) knifeSwingT = Math.max(0, knifeSwingT - dt);
  if (knifeImpactT > 0) { knifeImpactT -= dt; if (knifeImpactT <= 0) knifeHit(); }

  let kx = 0.23, ky = -0.24, kz = -0.46;
  let krx = 0.12, kry = 0.25, krz = -0.22;
  kx += Math.cos(player.bobT) * 0.008 * bobAmt;
  ky += Math.sin(player.bobT * 2) * 0.012 * bobAmt;

  if (knifeSwingT > 0) {
    const p = 1 - knifeSwingT / 0.30;
    const wind  = keyframe(p, [[0, 0], [0.25, 1], [0.40, 1], [0.75, 0], [1, 0]]);
    const slash = keyframe(p, [[0, 0], [0.35, 0], [0.55, 1], [0.80, 0.35], [1, 0]]);
    // hooking arc: cocked back-right, then rip across to the left
    krx += wind * 0.30 - slash * 0.55;
    kry += wind * 0.45 - slash * 1.05;
    krz += wind * 0.35 - slash * 0.85;
    kx += wind * 0.05 - slash * 0.18;
    ky += wind * 0.06 - slash * 0.09;
    kz += slash * 0.12 - wind * 0.03;
  }
  if (swapT > 0) ky -= 0.4 * (swapT / 0.28);

  knifeGroup.position.lerp(_v1.set(kx, ky, kz), 1 - Math.exp(-dt * 20));
  knifeGroup.rotation.x = lerp(knifeGroup.rotation.x, krx, 1 - Math.exp(-dt * 22));
  knifeGroup.rotation.y = lerp(knifeGroup.rotation.y, kry, 1 - Math.exp(-dt * 22));
  knifeGroup.rotation.z = lerp(knifeGroup.rotation.z, krz, 1 - Math.exp(-dt * 22));
}

/* ============================================================
   WAVES
   ============================================================ */
const game = {
  phase: 'idle', wave: 0, score: 0, kills: 0, headshots: 0,
  shotsFired: 0, shotsHit: 0,
  queue: [], spawnTimer: 0, countdownT: 0, clearedT: 0,
  paused: false, sens: 0.0022, best: 0, dropMul: 1,
  upgradesTaken: {}, expectUnlock: false, lockUnavailable: false, wasLocked: false,
  interTimer: 0, interPicks: [], upgradeOpen: false, weapon: 'rifle', showFps: false,
  groanT: 2,
};

function waveComposition(w) {
  const q = [];
  const add = (t, n) => { for (let i = 0; i < Math.max(0, Math.round(n)); i++) q.push(t); };
  add('walker', Math.min(28, 5 + w * 2.6));
  if (w >= 2) add('runner', Math.min(12, (w - 1) * 1.6));
  if (w >= 3) add('crawler', Math.min(10, (w - 2) * 1.4));
  if (w >= 3) add('spitter', 1 + Math.floor((w - 3) / 2));
  if (w >= 4) add('brute', Math.floor((w - 2) / 2));
  if (w >= 4) add('screamer', Math.floor((w - 3) / 3));
  if (w >= 5) add('stalker', Math.floor((w - 4) / 3));
  if (w >= 6) add('bloater', Math.floor((w - 5) / 4));
  if (w % 5 === 0) add('boss', 1 + Math.floor(w / 12));
  // shuffle
  for (let i = q.length - 1; i > 0; i--) {
    const j = randi(0, i);
    [q[i], q[j]] = [q[j], q[i]];
  }
  return q;
}

function startNextWave() {
  game.wave++;
  game.queue = waveComposition(game.wave);
  game.spawnTimer = 0.5;
  game.countdownT = 3.2;
  game.phase = 'countdown';
  ui.bossBar.classList.add('hidden');
  const subs = ['they smell you', 'the horde thickens', 'hold the line', 'they keep coming', 'outpost 13 is yours'];
  announce('WAVE ' + pad2(game.wave), subs[game.wave % subs.length], false);
  SFX.horn();
}

function aliveCount() {
  let n = 0;
  for (const z of zombies) if (z.alive) n++;
  return n;
}

function updateWaves(dt) {
  if (game.phase === 'countdown') {
    game.countdownT -= dt;
    ui.countdown.textContent = Math.max(1, Math.ceil(game.countdownT));
    if (game.countdownT <= 0) {
      game.phase = 'combat';
      ui.countdown.textContent = '';
      feed('CONTACT', 'red');
    }
  } else if (game.phase === 'combat') {
    const cap = 26;
    if (game.queue.length) {
      game.spawnTimer -= dt;
      if (game.spawnTimer <= 0 && aliveCount() < cap) {
        spawnZombie(game.queue.pop(), game.wave);
        game.spawnTimer = Math.max(0.28, 0.95 - game.wave * 0.045);
      }
    } else if (aliveCount() === 0) {
      game.phase = 'cleared';
      game.clearedT = 1.6;
      const bonus = 250 * game.wave;
      game.score += bonus;
      player.hp = Math.min(player.maxHp, player.hp + 15);
      gun.reserve = gun.reserveMax;
      announce('WAVE ' + pad2(game.wave) + ' CLEARED', `bonus +${fmt(bonus)} — vitals restored`, false);
      SFX.upgrade();
    }
  } else if (game.phase === 'cleared') {
    game.clearedT -= dt;
    if (game.clearedT <= 0) {
      // the next wave begins immediately; upgrades are chosen on the fly
      openUpgradePicker();
      startNextWave();
    }
  }

  // upgrade picker countdown (runs during gameplay, independent of the wave phase)
  if (game.upgradeOpen) {
    game.interTimer -= dt;
    ui.interSecs.textContent = Math.max(0, Math.ceil(game.interTimer));
    ui.interFill.style.width = (clamp(game.interTimer, 0, 30) / 30 * 100) + '%';
    ui.upgradePanel.classList.toggle('urgent', game.interTimer <= 5);
    if (game.interTimer <= 0 && game.interPicks.length) {
      chooseUpgrade(game.interPicks[randi(0, game.interPicks.length - 1)], true);
    }
  }

  // ambient groans
  game.groanT -= dt;
  if (game.groanT <= 0) {
    game.groanT = rand(1.4, 3.2);
    const alive = zombies.filter(z => z.alive);
    if (alive.length) {
      const z = alive[randi(0, alive.length - 1)];
      const d = Math.hypot(z.group.position.x - player.pos.x, z.group.position.z - player.pos.z);
      const vol = clamp(1 - d / 34, 0.05, 0.8);
      _v1.subVectors(z.group.position, camera.position).normalize();
      camera.getWorldDirection(_v2);
      _v3.crossVectors(_v2, camera.up).normalize();
      SFX.groan(vol, -_v3.dot(_v1));
    }
  }
}

/* ============================================================
   UPGRADES
   ============================================================ */
const UPGRADES = [
  { id: 'dmg',    name: 'HOLLOW POINTS', desc: '+15% weapon damage, forever.',       fn: () => gun.dmg *= 1.15 },
  { id: 'rate',   name: 'RAPID CYCLE',   desc: '+12% fire rate. The trigger likes you.', fn: () => gun.rpm = Math.min(1100, gun.rpm * 1.12) },
  { id: 'mag',    name: 'EXTENDED MAG',  desc: '+6 rounds per magazine, topped up now.', fn: () => { gun.mag += 6; gun.ammo += 6; } },
  { id: 'reload', name: 'FAST HANDS',    desc: 'Reload 20% faster.',                fn: () => gun.reloadT *= 0.8 },
  { id: 'hp',     name: 'BODY ARMOR',    desc: '+25 max health, heals the same.',    fn: () => { player.maxHp += 25; player.hp += 25; } },
  { id: 'speed',  name: 'LIGHT BOOTS',   desc: '+8% movement speed.',               fn: () => player.speedMul *= 1.08 },
  { id: 'regen',  name: 'NANO MEDS',     desc: '+60% health regeneration.',         fn: () => player.regen *= 1.6 },
  { id: 'scav',   name: 'SCAVENGER',     desc: 'Supplies drop 50% more often.',     fn: () => game.dropMul += 0.5 },
];

function openUpgradePicker() {
  game.upgradeOpen = true;
  ui.interWave.textContent = pad2(game.wave);
  // pick 3 random distinct
  const pool = [...UPGRADES];
  const picks = [];
  while (picks.length < 3 && pool.length) picks.push(pool.splice(randi(0, pool.length - 1), 1)[0]);
  ui.cards.innerHTML = '';
  for (const u of picks) {
    const el = document.createElement('button');
    el.className = 'card';
    el.type = 'button';
    el.innerHTML = `<span class="lv">LV ${game.upgradesTaken[u.id] || 0}</span>
      <h3>${u.name}</h3><p>${u.desc}</p>`;
    el.addEventListener('click', () => chooseUpgrade(u));
    ui.cards.appendChild(el);
  }
  game.interPicks = picks;
  game.interTimer = 30;
  ui.upgradePanel.classList.remove('urgent');
  ui.interSecs.textContent = '30';
  ui.interFill.style.width = '100%';
  ui.upgradePanel.classList.remove('hidden');
}

function chooseUpgrade(u, auto) {
  if (!game.upgradeOpen || !u) return;
  u.fn();
  game.upgradesTaken[u.id] = (game.upgradesTaken[u.id] || 0) + 1;
  SFX.pickup();
  if (auto) feed('AUTO-SELECTED: ' + u.name, 'gold');
  closeUpgradePicker();
}

function closeUpgradePicker() {
  game.upgradeOpen = false;
  game.interPicks = [];
  ui.upgradePanel.classList.add('hidden');
}

/* ============================================================
   UI helpers
   ============================================================ */
function announce(main, sub, red) {
  ui.annMain.textContent = main;
  ui.annMain.classList.toggle('red', !!red);
  ui.annSub.textContent = sub || '';
  ui.annSub.classList.toggle('red', !!red);
  ui.annBox.classList.remove('show');
  void ui.annBox.offsetWidth;
  ui.annBox.classList.add('show');
}
function feed(msg, cls) {
  const el = document.createElement('div');
  el.className = 'feed-msg' + (cls ? ' ' + cls : '');
  el.textContent = msg;
  ui.feed.prepend(el);
  while (ui.feed.children.length > 6) ui.feed.lastChild.remove();
  setTimeout(() => el.remove(), 3400);
}

let lastHud = {};
function updateHUD() {
  const hpPct = clamp(player.hp / player.maxHp, 0, 1);
  if (lastHud.hp !== hpPct) {
    ui.hpFill.style.width = (hpPct * 100) + '%';
    ui.hpFill.classList.toggle('low', hpPct < 0.32);
    ui.hpNum.textContent = Math.ceil(player.hp);
    lastHud.hp = hpPct;
  }
  const isKnife = game.weapon === 'knife';
  if (lastHud.weapon !== game.weapon) {
    ui.ammoLabel.textContent = isKnife ? 'COMBAT KNIFE' : 'MK-4 CARBINE';
    lastHud.weapon = game.weapon;
    lastHud.ammo = -1; // force the ammo block to refresh
  }
  if (lastHud.ammo !== gun.ammo || lastHud.res !== gun.reserve) {
    ui.mag.textContent = isKnife ? '--' : gun.ammo;
    ui.reserve.textContent = isKnife ? '' : '/ ' + gun.reserve;
    ui.ammoCount.classList.toggle('empty', !isKnife && gun.ammo === 0);
    ui.reloadHint.classList.toggle('hidden', isKnife || !(gun.ammo <= 6 && gun.reserve > 0 && !reloading));
    lastHud.ammo = gun.ammo; lastHud.res = gun.reserve;
  }
  if (lastHud.score !== game.score) { ui.score.textContent = fmt(game.score); lastHud.score = game.score; }
  const rem = game.queue.length + aliveCount();
  if (lastHud.wave !== game.wave || lastHud.rem !== rem) {
    ui.waveNum.textContent = 'WAVE ' + pad2(game.wave);
    ui.waveRem.textContent = game.phase === 'combat' || game.phase === 'countdown' ? 'REMAINING ' + pad2(rem) : '';
    lastHud.wave = game.wave; lastHud.rem = rem;
  }
  // boss bar
  let boss = null;
  for (const z of zombies) if (z.alive && z.type.boss) { boss = z; break; }
  if (boss) {
    ui.bossBar.classList.remove('hidden');
    ui.bossFill.style.width = (clamp(boss.hp / boss.maxHp, 0, 1) * 100) + '%';
  } else ui.bossBar.classList.add('hidden');
}

/* ============================================================
   SCREENS / FLOW
   ============================================================ */
function isPlaying() {
  return (game.phase === 'combat' || game.phase === 'countdown' || game.phase === 'cleared') && !game.paused;
}

function onLockFail() {
  if (game.lockUnavailable) return;
  game.lockUnavailable = true;
  game.expectUnlock = false;
  ui.lockHint.classList.remove('hidden');
  feed('POINTER LOCK BLOCKED — MOUSE AIM ACTIVE', 'gold');
  if (game.paused) unpauseGame();
}

function requestLock() {
  game.expectUnlock = false;
  if (!canvas.requestPointerLock) { onLockFail(); return; }
  if (game.lockUnavailable) return; // preview sandbox refuses the lock; mouse fallback is on
  try {
    const p = canvas.requestPointerLock();
    if (p && p.catch) p.catch(onLockFail);
  } catch (e) { onLockFail(); }
}

function startGame() {
  AudioSys.init(); AudioSys.resume();
  // reset state
  for (let i = zombies.length - 1; i >= 0; i--) {
    for (const m of zombies[i].hitParts) { const idx = hitMeshes.indexOf(m); if (idx >= 0) hitMeshes.splice(idx, 1); }
    disposeZombie(zombies[i]);
    zombies.splice(i, 1);
  }
  for (let i = pickups.length - 1; i >= 0; i--) removePickup(pickups[i], i);
  for (let i = spits.length - 1; i >= 0; i--) {
    scene.remove(spits[i].mesh); spits.splice(i, 1);
  }
  for (const d of decals) { d.t = 0; d.mesh.position.y = -10; }
  Object.assign(gun, { dmg: BASE_GUN.dmg, headMul: BASE_GUN.headMul, rpm: BASE_GUN.rpm, mag: BASE_GUN.mag, magMax: BASE_GUN.mag, reloadT: BASE_GUN.reloadT, ammo: BASE_GUN.mag, reserve: 150, reserveMax: 150 });
  Object.assign(player, { hp: 100, maxHp: 100, speedMul: 1, regen: 5, lastHurt: 99, vy: 0, jumpY: 0, onGround: true, jumpLatch: false, bobT: 0 });
  player.pos.set(4, 0, 22); player.yaw = 0; player.pitch = 0; // face the arena with a clear path in
  Object.assign(game, { phase: 'idle', wave: 0, score: 0, kills: 0, headshots: 0, shotsFired: 0, shotsHit: 0, queue: [], paused: false, dropMul: 1, upgradesTaken: {}, groanT: 2, interTimer: 0, interPicks: [], upgradeOpen: false });
  firing = adsHeld = reloading = false;
  for (const k in keys) keys[k] = false;
  bloom = shakeT = vignetteT = landDip = 0;
  swapT = knifeSwingT = knifeCd = knifeImpactT = 0;
  game.weapon = 'rifle';
  reloadFlags = {};
  gunParts.mag.visible = true; gunParts.mag.position.copy(gunParts.magHome);
  gunParts.hand.visible = false; gunParts.bolt.position.z = gunParts.boltHomeZ;
  camera.rotation.z = 0;
  ui.deathfade.style.opacity = 0;
  ui.feed.innerHTML = '';
  lastHud = {};

  ui.menu.classList.add('hidden');
  ui.over.classList.add('hidden');
  ui.pause.classList.add('hidden');
  ui.upgradePanel.classList.add('hidden');
  hudEl.classList.remove('hidden');

  requestLock();
  startNextWave();
}

function showGameOver() {
  ui.over.classList.remove('hidden');
  ui.goWave.textContent = game.wave;
  ui.goKills.textContent = game.kills;
  ui.goHead.textContent = game.headshots;
  ui.goAcc.textContent = game.shotsFired ? Math.round(100 * game.shotsHit / game.shotsFired) + '%' : '0%';
  ui.goScore.textContent = fmt(game.score);
  const newBest = game.score > game.best;
  if (newBest) {
    game.best = game.score;
    try { localStorage.setItem('gravewave_best', String(game.best)); } catch (e) {}
    refreshBest();
  }
  ui.goBest.textContent = fmt(game.best);
  ui.goNew.classList.toggle('hidden', !newBest);
}

function toMenu() {
  game.phase = 'idle';
  game.expectUnlock = true;
  document.exitPointerLock && document.exitPointerLock();
  hudEl.classList.add('hidden');
  ui.pause.classList.add('hidden');
  ui.over.classList.add('hidden');
  ui.upgradePanel.classList.add('hidden');
  game.upgradeOpen = false;
  ui.menu.classList.remove('hidden');
  ui.deathfade.style.opacity = 0;
  // clear entities for the menu flyby
  for (let i = zombies.length - 1; i >= 0; i--) {
    for (const m of zombies[i].hitParts) { const idx = hitMeshes.indexOf(m); if (idx >= 0) hitMeshes.splice(idx, 1); }
    disposeZombie(zombies[i]); zombies.splice(i, 1);
  }
  for (let i = pickups.length - 1; i >= 0; i--) removePickup(pickups[i], i);
}

function pauseGame(fromLockExit) {
  if (game.phase !== 'combat' && game.phase !== 'countdown' && game.phase !== 'cleared') return;
  game.paused = true;
  firing = false;
  ui.pause.classList.remove('hidden');
}
function unpauseGame() {
  game.paused = false;
  ui.pause.classList.add('hidden');
}

function refreshBest() {
  try { game.best = parseInt(localStorage.getItem('gravewave_best') || '0', 10) || 0; } catch (e) { game.best = game.best || 0; }
  ui.bestScore.innerHTML = game.best > 0 ? `BEST SCORE&nbsp; <b>${fmt(game.best)}</b>` : '';
}

/* ============================================================
   INPUT
   ============================================================ */
function applySettings() {
  try {
    localStorage.setItem('gravewave_sens', ui.sens.value);
    localStorage.setItem('gravewave_vol', ui.vol.value);
  } catch (e) {}
  game.sens = 0.0009 + parseInt(ui.sens.value, 10) * 0.00042;
  AudioSys.setVol(parseInt(ui.vol.value, 10) / 10 * 0.55);
}
ui.sens.addEventListener('input', applySettings);
ui.vol.addEventListener('input', applySettings);

function applyFpsSetting(show, persist) {
  game.showFps = show;
  ui.fps.classList.toggle('hidden', !show);
  ui.fpsToggle.checked = show;
  if (persist) { try { localStorage.setItem('gravewave_fps', show ? '1' : '0'); } catch (e) {} }
}
ui.fpsToggle.addEventListener('change', () => applyFpsSetting(ui.fpsToggle.checked, true));

document.addEventListener('keydown', e => {
  if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
  if (e.repeat) return;
  keys[e.code] = true;

  // keyboard navigation for the overlays
  if (game.phase === 'idle' && (e.code === 'Enter' || e.code === 'NumpadEnter' || e.code === 'Space')) { startGame(); return; }
  if (game.phase === 'over' && !ui.over.classList.contains('hidden')) {
    if (e.code === 'Enter' || e.code === 'NumpadEnter') { startGame(); return; }
    if (e.code === 'Escape') { toMenu(); return; }
  }
  if (game.upgradeOpen) {
    const idx = ['Digit1', 'Digit2', 'Digit3'].indexOf(e.code);
    if (idx >= 0 && ui.cards.children[idx]) { ui.cards.children[idx].click(); return; }
  }
  if (game.paused && (e.code === 'Escape' || e.code === 'Enter')) { ui.resume.click(); return; }

  if (e.code === 'KeyR' && !game.paused) startReload();
  if (e.code === 'KeyF') applyFpsSetting(!game.showFps, true);
  if (isPlaying()) {
    if (!game.upgradeOpen) {
      if (e.code === 'Digit1') equipWeapon('rifle');
      if (e.code === 'Digit2') equipWeapon('knife');
    }
    if (e.code === 'KeyV' || e.code === 'KeyQ') equipWeapon(game.weapon === 'knife' ? 'rifle' : 'knife');
  }
  if (e.code === 'KeyM') {
    AudioSys.init();
    const m = AudioSys.toggleMute();
    feed(m ? 'MUTED' : 'UNMUTED', '');
  }
  if (e.code === 'Escape' && !document.pointerLockElement && !game.paused
      && (game.phase === 'combat' || game.phase === 'countdown' || game.phase === 'cleared')) {
    pauseGame();
  }
});
document.addEventListener('keyup', e => { keys[e.code] = false; });

const mousePos = { x: window.innerWidth / 2, y: window.innerHeight / 2 };
document.addEventListener('mousemove', e => {
  if (e.clientX !== undefined) { mousePos.x = e.clientX; mousePos.y = e.clientY; }
  const locked = document.pointerLockElement === canvas;
  const fallback = !locked && game.lockUnavailable; // no pointer lock (e.g. sandboxed preview)
  if ((locked || fallback) && isPlaying()) {
    const s = game.sens * (adsHeld ? 0.6 : 1) * (fallback ? 1.15 : 1);
    player.yaw -= (e.movementX || 0) * s;
    player.pitch = clamp(player.pitch - (e.movementY || 0) * s, -1.45, 1.45);
  }
});

document.addEventListener('mousedown', e => {
  const playing = (game.phase === 'combat' || game.phase === 'countdown' || game.phase === 'cleared') && !game.paused;
  if (!playing) return;
  if (e.button === 0) {
    if (game.weapon === 'knife') knifeAttack();
    else { firing = true; emptyClickDone = false; }
  }
  if (e.button === 2 && game.weapon === 'rifle') adsHeld = true;
});
document.addEventListener('mouseup', e => {
  if (e.button === 0) firing = false;
  if (e.button === 2) adsHeld = false;
});
document.addEventListener('contextmenu', e => e.preventDefault());

canvas.addEventListener('click', () => {
  if (game.paused) { ui.resume.click(); return; }
  const playing = game.phase === 'combat' || game.phase === 'countdown' || game.phase === 'cleared';
  if (playing && document.pointerLockElement !== canvas) requestLock();
});

// clicking anywhere on the pause backdrop (except Abandon) resumes
ui.pause.addEventListener('click', e => {
  if (!e.target.closest('#btn-quit')) ui.resume.click();
});

document.addEventListener('pointerlockchange', () => {
  const locked = document.pointerLockElement === canvas;
  if (locked) {
    game.wasLocked = true;
    if (game.paused) unpauseGame();
  } else {
    // Only pause when the lock was actually engaged and the user released it (Esc).
    if (game.wasLocked && !game.expectUnlock && !game.lockUnavailable
        && (game.phase === 'combat' || game.phase === 'countdown' || game.phase === 'cleared')) {
      pauseGame(true);
    }
    game.wasLocked = false;
  }
  game.expectUnlock = false;
});
document.addEventListener('pointerlockerror', onLockFail);

document.addEventListener('visibilitychange', () => {
  if (document.hidden && (game.phase === 'combat' || game.phase === 'countdown' || game.phase === 'cleared')) {
    game.expectUnlock = false;
    pauseGame();
  }
});

ui.deploy.addEventListener('click', startGame);
ui.again.addEventListener('click', startGame);
ui.toMenu.addEventListener('click', toMenu);
ui.resume.addEventListener('click', () => { requestLock(); unpauseGame(); });
ui.quit.addEventListener('click', toMenu);
ui.skipBtn.addEventListener('click', closeUpgradePicker);

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

/* arrow-key look fallback */
function arrowLook(dt) {
  if (game.paused || !(game.phase === 'combat' || game.phase === 'countdown' || game.phase === 'cleared')) return;
  const r = 2.2 * dt;
  if (keys.ArrowLeft) player.yaw += r;
  if (keys.ArrowRight) player.yaw -= r;
  if (keys.ArrowUp) player.pitch = clamp(player.pitch + r * 0.7, -1.45, 1.45);
  if (keys.ArrowDown) player.pitch = clamp(player.pitch - r * 0.7, -1.45, 1.45);
}

/* ============================================================
   BOOT + MAIN LOOP
   ============================================================ */
buildEnvironment();
refreshBest();
try {
  ui.sens.value = localStorage.getItem('gravewave_sens') || '3';
  ui.vol.value = localStorage.getItem('gravewave_vol') || '6';
  applyFpsSetting(localStorage.getItem('gravewave_fps') === '1', false);
} catch (e) {}
applySettings();

const clock = new THREE.Clock();
let menuT = 0;
let fpsFrames = 0, fpsAcc = 0;

function animate() {
  requestAnimationFrame(animate);
  const rawDt = clock.getDelta();
  const dt = Math.min(0.05, rawDt);
  const t = clock.elapsedTime;

  // fps readout (rolling average, refreshed twice a second)
  if (game.showFps) {
    fpsFrames++; fpsAcc += rawDt;
    if (fpsAcc >= 0.5) {
      const v = Math.round(fpsFrames / fpsAcc);
      ui.fps.textContent = v + ' FPS';
      ui.fps.classList.toggle('slow', v < 40);
      fpsFrames = 0; fpsAcc = 0;
    }
  }

  // flicker poles
  for (const p of poleLights) {
    if (p.flicker) {
      const f = Math.sin(t * 13 + p.seed) * Math.sin(t * 7.3 + p.seed * 2);
      const on = f > -0.3;
      p.light.intensity = on ? p.base * (0.7 + 0.3 * Math.abs(f)) : 0.05;
      p.bulb.material.color.setHex(on ? 0xffc27a : 0x442200);
    }
  }
  // boss tint
  const bossAlive = zombies.some(z => z.alive && z.type.boss);
  hemi.color.lerp(bossAlive ? _c.setHex(0x4a2028) : _c.setHex(0x33403a), 1 - Math.exp(-dt * 3));

  if (game.phase === 'idle') {
    // menu flyby
    menuT += dt * 0.09;
    camera.position.set(Math.sin(menuT) * 23, 8.5 + Math.sin(menuT * 1.7) * 1.5, Math.cos(menuT) * 23);
    camera.lookAt(0, 1.2, 0);
    gunGroup.visible = false;
    knifeGroup.visible = false;
  } else {
    gunGroup.visible = game.phase !== 'over' && game.weapon === 'rifle';
    knifeGroup.visible = game.phase !== 'over' && game.weapon === 'knife';
    arrowLook(dt);
    if (!game.paused && game.phase !== 'over') {
      updateWaves(dt);
      updateZombies(dt);
      updateSpits(dt);
      updatePickups(dt);
    }
    if (!game.paused) {
      updatePlayer(dt);
      updateHUD();
    }
  }
  updateParticles(dt);
  updateTracers(dt);
  updateDecals(dt);
  updateCasings(dt);
  updateMagProps(dt);

  renderer.render(scene, camera);
}
animate();
