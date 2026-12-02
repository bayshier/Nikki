/* ============================================================
   Nikki · squish.js v3 —— 真正的二维软体(「解压撸撸」系列共用)
   灵感:X 上那篇"真实触感小游戏合集"。v2 只让轮廓变形、图片内部是刚性的,手指按在
   猫背中间只有远端边在动 —— 不像真的在摸。v3 按原作的做法来:
     · 图片铺在一个 质点网格 上(格子约 22px),每个质点有位置和速度;
     · 质点之间拉 结构 / 剪切 / 弯曲 三种弹簧,力会传给邻居,松手后要晃几下才停;
     · 每个格子保面积:手指把一块压扁,压力会把四周顶起来 —— "软"的来源;
     · 手指是一个有半径的"指腹":按着的质点被吸向指腹中心(压),同时跟着手的速度走(拖);
     · 毛长在网格上:发根跟着网格走,发梢有惯性,会顺着划过的方向倒伏再弹回来;
     · 图片用 three.js 按变形后的网格贴出来(局部真的会变形),压扁处略暗;
     · 脸画进贴图里,跟着网格一起变形。
   依赖:vendor 的 three r160(importmap "three"),页面要写 <script type="importmap">。
   对外 API 不变:Squish.create(canvas, img, opts) → body{ place / update(dt) / draw() / setFace / setRest / deepest / ... }
   ============================================================ */
import * as THREE from 'three';

const TAU = Math.PI * 2;

/* ---------- 音效:全部合成,第一次触碰时才建 AudioContext ---------- */
const Sfx = (() => {
  let ac = null, master = null, purr = null, fizzN = null, noiseBuf = null;
  function ctx() {
    if (!ac) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ac = new AC(); master = ac.createGain(); master.gain.value = 0.5; master.connect(ac.destination);
      noiseBuf = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
      const ch = noiseBuf.getChannelData(0);
      for (let i = 0; i < ch.length; i++) ch[i] = Math.random() * 2 - 1;   // 白噪声(音效用,不是加密用途)
    }
    if (ac.state === 'suspended') ac.resume();
    return ac;
  }
  const unlock = () => { ctx(); };
  function tone(type, f0, f1, dur, vol, t0 = 0, filter) {
    const a = ctx(); if (!a) return;
    const t = a.currentTime + t0, o = a.createOscillator(); o.type = type;
    o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur * 0.9);
    const g = a.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + Math.min(0.02, dur * 0.2)); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    let node = o;
    if (filter) { const f = a.createBiquadFilter(); f.type = filter.type; f.frequency.value = filter.freq; if (filter.Q) f.Q.value = filter.Q; o.connect(f); node = f; }
    node.connect(g); g.connect(master); o.start(t); o.stop(t + dur + 0.02);
  }
  function noise(dur, vol, t0 = 0, filter, rate = 1) {
    const a = ctx(); if (!a) return;
    const t = a.currentTime + t0, src = a.createBufferSource(); src.buffer = noiseBuf; src.playbackRate.value = rate;
    let node = src;
    if (filter) { const f = a.createBiquadFilter(); f.type = filter.type; f.frequency.value = filter.freq; if (filter.Q) f.Q.value = filter.Q; src.connect(f); node = f; }
    const g = a.createGain(); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    node.connect(g); g.connect(master); src.start(t); src.stop(t + dur + 0.02);
  }
  const squish = (intensity = 0.6, pitch = 1) => { const k = Math.max(0.15, Math.min(1, intensity)); noise(0.2, 0.35 * k, 0, { type: 'lowpass', freq: 900 * pitch }); tone('sine', 220 * pitch, 70 * pitch, 0.16, 0.22 * k); };
  function setPurr(level) {
    if (!ac) return;
    const a = ctx(); if (!a) return;
    if (!purr) {
      const o = a.createOscillator(); o.type = 'sawtooth'; o.frequency.value = 27;
      const lp = a.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 140;
      const g = a.createGain(); g.gain.value = 0;
      const lfo = a.createOscillator(); lfo.frequency.value = 23; const lg = a.createGain(); lg.gain.value = 0.5;
      lfo.connect(lg); lg.connect(g.gain); o.connect(lp); lp.connect(g); g.connect(master); o.start(); lfo.start(); purr = { g };
    }
    purr.g.gain.setTargetAtTime(Math.max(0, Math.min(1, level)) * 0.55, a.currentTime, 0.08);
  }
  const pop = (pitch = 1) => tone('sine', 520 * pitch, 880 * pitch, 0.12, 0.3);
  const crackle = (n = 4) => { for (let i = 0; i < n; i++) noise(0.05, 0.25, i * 0.045 + Math.random() * 0.02, { type: 'highpass', freq: 1800 }, 1.5 + Math.random()); };
  const bark = () => { tone('sawtooth', 420, 250, 0.14, 0.22, 0, { type: 'lowpass', freq: 1800 }); noise(0.12, 0.08); tone('sawtooth', 520, 310, 0.14, 0.22, 0.18, { type: 'lowpass', freq: 1800 }); noise(0.12, 0.08, 0.18); };
  const dingDong = () => { tone('sine', 880, 880, 0.6, 0.3); tone('sine', 587, 587, 0.6, 0.3, 0.35); };
  const snort = () => { for (let i = 0; i < 3; i++) noise(0.1, 0.35, i * 0.11, { type: 'bandpass', freq: 700 + i * 200, Q: 1.2 }, 0.8); };
  const squeak = () => tone('sine', 1400, 2200, 0.12, 0.18);
  function setFizz(level) {
    if (!ac) return; const a = ctx(); if (!a) return;
    if (!fizzN) { const src = a.createBufferSource(); src.buffer = noiseBuf; src.loop = true; const hp = a.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 3000; const g = a.createGain(); g.gain.value = 0; src.connect(hp); hp.connect(g); g.connect(master); src.start(); fizzN = { g }; }
    fizzN.g.gain.setTargetAtTime(Math.max(0, Math.min(1, level)) * 0.12, a.currentTime, 0.1);
  }
  const creak = () => tone('sawtooth', 90, 160, 0.55, 0.12, 0, { type: 'lowpass', freq: 600 });
  const clang = () => [2200, 3100, 4600].forEach((f, i) => tone('sine', f, f, 0.35 - i * 0.08, 0.18 / (i + 1)));
  const splash = () => { noise(0.3, 0.3, 0, { type: 'bandpass', freq: 1200, Q: 0.8 }); tone('sine', 300, 120, 0.25, 0.15); };
  return { unlock, squish, setPurr, pop, crackle, bark, dingDong, snort, squeak, setFizz, creak, clang, splash, get ctx() { return ac; } };
})();

/* ---------- 图片的 alpha 图(缩到 128²):判"点在不在主体上"、找轮廓 ---------- */
function alphaMap(img) {
  const S = 128, c = document.createElement('canvas'); c.width = c.height = S;
  const g = c.getContext('2d', { willReadFrequently: true });
  const sc = Math.min(S / img.width, S / img.height), dw = img.width * sc, dh = img.height * sc;
  g.drawImage(img, (S - dw) / 2, (S - dh) / 2, dw, dh);
  const d = g.getImageData(0, 0, S, S).data, a = new Float32Array(S * S);
  let cx = 0, cy = 0, n = 0;
  for (let i = 0; i < S * S; i++) { a[i] = d[i * 4 + 3] / 255; if (a[i] > 0.15) { cx += i % S; cy += (i / S) | 0; n++; } }
  return { S, a, sc, offX: (S - dw) / 2, offY: (S - dh) / 2, cx: cx / (n || 1), cy: cy / (n || 1) };
}
const aAt = (m, x, y) => { const ax = x * m.sc + m.offX, ay = y * m.sc + m.offY, ix = ax | 0, iy = ay | 0; return (ix < 0 || iy < 0 || ix >= m.S || iy >= m.S) ? 0 : m.a[iy * m.S + ix]; };
function silhouette(m, N) {                      // 从中心沿 N 个方向最远的 alpha>0.15 像素(换算成图片像素)
  const r = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const a = i / N * TAU; let best = 0;
    for (let t = 1; t < 95; t += 0.5) { const x = m.cx + Math.cos(a) * t, y = m.cy + Math.sin(a) * t; if (x < 0 || y < 0 || x >= m.S || y >= m.S) break; if (m.a[(y | 0) * m.S + (x | 0)] > 0.15) best = t; }
    r[i] = best / m.sc;
  }
  return r;
}

/* ---------- 脸:画在一张和原图同尺寸的画布上,当贴图用(跟网格一起变形) ---------- */
function makeFaceCanvas(img, face) {
  const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
  const g = c.getContext('2d');
  const f = face ? { eyes: face.eyes.map(([x, y]) => [x * img.width, y * img.height]), mouth: face.mouth ? [face.mouth[0] * img.width, face.mouth[1] * img.height] : null, s: (face.size || 0.05) * img.width, color: face.color || '#3b2a33', patch: face.patch || null, tongue: face.tongue || '#ff7aa8', eyesAlways: !!face.eyesAlways } : null;
  let last = null;
  function draw(state) {
    if (last === state) return false; last = state;
    g.clearRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0);
    if (!f) return true;
    g.save(); g.lineCap = 'round'; g.lineJoin = 'round';
    for (const [ex, ey] of f.eyes) {
      if (f.patch && state !== 'idle') { g.fillStyle = f.patch; g.beginPath(); g.ellipse(ex, ey, f.s * 1.25, f.s * 1.1, 0, 0, TAU); g.fill(); }   // 先盖掉原图的眼睛
      if (state === 'happy') { g.strokeStyle = f.color; g.lineWidth = f.s * 0.32; g.beginPath(); g.arc(ex, ey + f.s * 0.35, f.s * 0.8, Math.PI * 1.15, Math.PI * 1.85); g.stroke(); }
      else if (state === 'dizzy') { g.strokeStyle = f.color; g.lineWidth = f.s * 0.22; g.beginPath(); for (let t = 0; t < 3.2 * Math.PI; t += 0.2) { const rr = f.s * 0.15 + t * f.s * 0.08; const px = ex + Math.cos(t) * rr, py = ey + Math.sin(t) * rr; if (t) g.lineTo(px, py); else g.moveTo(px, py); } g.stroke(); }
      else if (state === 'scared') { g.fillStyle = '#fff'; g.strokeStyle = f.color; g.lineWidth = f.s * 0.15; g.beginPath(); g.arc(ex, ey, f.s * 0.85, 0, TAU); g.fill(); g.stroke(); g.fillStyle = f.color; g.beginPath(); g.arc(ex, ey, f.s * 0.3, 0, TAU); g.fill(); }
      else if (f.patch || f.eyesAlways) { g.fillStyle = f.color; g.beginPath(); g.arc(ex, ey, f.s * 0.5, 0, TAU); g.fill(); g.fillStyle = '#fff'; g.beginPath(); g.arc(ex - f.s * 0.15, ey - f.s * 0.18, f.s * 0.17, 0, TAU); g.fill(); }
    }
    if (f.mouth) {
      const [mx, my] = f.mouth; g.strokeStyle = f.color; g.fillStyle = f.color; g.lineWidth = f.s * 0.22;
      if (state === 'happy') { g.beginPath(); g.arc(mx, my, f.s * 0.55, 0.05 * Math.PI, 0.95 * Math.PI); g.closePath(); g.fill(); g.fillStyle = f.tongue; g.beginPath(); g.ellipse(mx, my + f.s * 0.3, f.s * 0.3, f.s * 0.2, 0, 0, TAU); g.fill(); }
      else if (state === 'dizzy') { g.beginPath(); for (let i = 0; i <= 8; i++) { const px = mx - f.s * 0.6 + i * f.s * 0.15, py = my + (i % 2 ? -1 : 1) * f.s * 0.12; if (i) g.lineTo(px, py); else g.moveTo(px, py); } g.stroke(); }
      else if (state === 'scared') { g.beginPath(); g.arc(mx, my, f.s * 0.3, 0, TAU); g.fill(); }
      else { g.beginPath(); g.arc(mx - f.s * 0.22, my, f.s * 0.22, 0.1 * Math.PI, 0.9 * Math.PI); g.stroke(); g.beginPath(); g.arc(mx + f.s * 0.22, my, f.s * 0.22, 0.1 * Math.PI, 0.9 * Math.PI); g.stroke(); }
    }
    g.restore();
    return true;
  }
  draw._canvas = c;
  return draw;
}

/* ============================================================
   create():WebGL 软体网格
   ============================================================ */
function create(canvas, img, opts = {}) {
  const o = Object.assign({ k: 1, d: 1, scale: 1, fur: null, face: null, tearAt: 0.45, radius: 0.2, press: 0.32, drag: 1, shadow: 0.22, haptics: true }, opts);
  const m = alphaMap(img);
  const iw = img.width, ih = img.height;
  const pad = 24, cell = 22;                               // 格子约 22px,图片外留一圈方便边缘被拽
  const NX = Math.ceil((iw + pad * 2) / cell) + 1, NY = Math.ceil((ih + pad * 2) / cell) + 1;
  const ccx = m.cx / m.sc, ccy = m.cy / m.sc;              // 轮廓中心(图片像素)
  const nv = NX * NY, idx = (i, j) => j * NX + i;
  const px = new Float32Array(nv), py = new Float32Array(nv), vx = new Float32Array(nv), vy = new Float32Array(nv), rx = new Float32Array(nv), ry = new Float32Array(nv), ins = new Float32Array(nv);
  for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) { const k = idx(i, j); rx[k] = -pad + i * cell; ry[k] = -pad + j * cell; px[k] = rx[k]; py[k] = ry[k]; ins[k] = aAt(m, rx[k], ry[k]); }
  // 离主体 2 格以上的点钉死(透明区域不参与);主体附近的透明点保留,拽边缘时它们会被拉伸
  const near = new Uint8Array(nv);
  for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) if (ins[idx(i, j)] > 0.3) for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) { const x = i + di, y = j + dj; if (x >= 0 && y >= 0 && x < NX && y < NY) near[idx(x, y)] = 1; }
  const pinned = k => !near[k];
  const springs = [];
  const addS = (a, b, type) => { if (pinned(a) && pinned(b)) return; springs.push(a, b, Math.hypot(rx[b] - rx[a], ry[b] - ry[a]), type); };
  for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
    const k = idx(i, j);
    if (i + 1 < NX) addS(k, idx(i + 1, j), 0); if (j + 1 < NY) addS(k, idx(i, j + 1), 0);           // 结构
    if (i + 1 < NX && j + 1 < NY) { addS(k, idx(i + 1, j + 1), 1); addS(idx(i + 1, j), idx(i, j + 1), 1); }   // 剪切
    if (i + 2 < NX) addS(k, idx(i + 2, j), 2); if (j + 2 < NY) addS(k, idx(i, j + 2), 2);           // 弯曲
  }
  const NS = springs.length / 4;
  const cells = [];                                        // 保面积的格子
  for (let j = 0; j < NY - 1; j++) for (let i = 0; i < NX - 1; i++) { const a = idx(i, j), bb = idx(i + 1, j), c = idx(i + 1, j + 1), d = idx(i, j + 1); if (!pinned(a) && !pinned(bb) && !pinned(c) && !pinned(d) && (ins[a] + ins[bb] + ins[c] + ins[d]) > 0.6) cells.push(a, bb, c, d, cell * cell / 2); }                 // 注意:更新时算的是三角 a-bb-d 的面积(半格),静止面积也要用半格

  const b = { cx: 0, cy: 0, lift: 0, liftV: 0, wobble: 0, wobbleV: 0, img, N: 72, r0: silhouette(m, 72),
              pointer: { x: 0, y: 0, down: false, inside: false, vx: 0, vy: 0, mode: null, startY: 0 },
              faceState: 'idle', faceT: 0, trail: [], onStroke: null, onLand: null, onTear: null, scale: o.scale, _deep: 0 };
  const toLocal = (x, y) => ({ x: (x - b.cx) / b.scale + ccx, y: (y - b.cy - b.lift) / b.scale + ccy });
  const radiusAt = a => { const i = ((Math.round(a / TAU * 72) % 72) + 72) % 72; return b.r0[i]; };
  function place(cx, cy, scale) { b.cx = cx; b.cy = cy; b.scale = scale; }
  const setFace = (state, sec = 1.5) => { b.faceState = state; b.faceT = sec; };
  const setRest = scale => { b.scale *= scale; };
  const insideAt = (x, y) => aAt(m, x, y) > 0.1 || aAt(m, x + cell, y) > 0.1 || aAt(m, x - cell, y) > 0.1 || aAt(m, x, y + cell) > 0.1 || aAt(m, x, y - cell) > 0.1;

  /* ---------- three.js:贴图网格 + 毛发 ---------- */
  const cv2 = document.createElement('canvas');
  Object.assign(cv2.style, { position: 'absolute', pointerEvents: 'none', borderRadius: '18px' });
  let wrap = canvas.parentElement;
  if (!wrap.classList.contains('squish-stack')) { wrap = document.createElement('div'); wrap.className = 'squish-stack'; Object.assign(wrap.style, { position: 'relative', display: 'inline-block', lineHeight: '0', maxWidth: '100%' }); canvas.parentNode.insertBefore(wrap, canvas); wrap.appendChild(canvas); }
  wrap.appendChild(cv2);
  let renderer;
  try { renderer = new THREE.WebGLRenderer({ canvas: cv2, alpha: true, antialias: true }); }
  catch (e) { cv2.remove(); throw new Error('WebGL unavailable'); }
  renderer.setClearColor(0x000000, 0);
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(0, 100, 0, 100, -100, 100); camera.position.z = 10;
  const drawFace = makeFaceCanvas(img, o.face);     // 原图 + 脸 画在同一张画布上,当贴图
  const faceTexCanvas = drawFace._canvas;
  const tex2 = new THREE.CanvasTexture(faceTexCanvas); tex2.colorSpace = THREE.SRGBColorSpace; tex2.minFilter = THREE.LinearFilter; tex2.magFilter = THREE.LinearFilter; tex2.generateMipmaps = false;
  drawFace('idle'); tex2.needsUpdate = true;
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(nv * 3), col = new Float32Array(nv * 3), uv = new Float32Array(nv * 2), tri = [];
  for (let k = 0; k < nv; k++) { uv[k * 2] = (rx[k] + 0.5) / iw; uv[k * 2 + 1] = 1 - (ry[k] + 0.5) / ih; col[k * 3] = col[k * 3 + 1] = col[k * 3 + 2] = 1; }   // 网格比图片大一圈,uv 按图片范围裁
  for (let j = 0; j < NY - 1; j++) for (let i = 0; i < NX - 1; i++) { const a = idx(i, j), bb = idx(i + 1, j), c = idx(i + 1, j + 1), d = idx(i, j + 1); if (near[a] || near[bb] || near[c] || near[d]) tri.push(a, bb, c, a, c, d); }
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('color', new THREE.BufferAttribute(col, 3)); geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); geo.setIndex(tri);
  const mat = new THREE.MeshBasicMaterial({ map: tex2, transparent: true, vertexColors: true, alphaTest: 0.01, depthWrite: false, side: THREE.DoubleSide });
  const mesh = new THREE.Mesh(geo, mat); mesh.frustumCulled = false; scene.add(mesh);
  // 毛发:每根毛一条细三角带(发根 → 发梢),带透明度渐变
  let fur = null;
  if (o.fur) {
    const M = o.fur.count || 120, L = o.fur.len || 18;
    const base = new THREE.Color(o.fur.color || '#fff');
    const strands = []; let guard = 0;
    while (strands.length < M && guard++ < M * 60) {
      const x = Math.random() * iw, y = Math.random() * ih;
      if (aAt(m, x, y) < 0.5) continue;
      const edge = !aAt(m, x + cell * 1.3, y) || !aAt(m, x - cell * 1.3, y) || !aAt(m, x, y + cell * 1.3) || !aAt(m, x, y - cell * 1.3);
      const ang = edge ? Math.atan2(y - ccy, x - ccx) : (o.fur.angle != null ? o.fur.angle : Math.PI / 2) + (Math.random() - .5) * 0.9;   // 边缘朝外,内部顺着 fur.angle
      const c = base.clone().offsetHSL(0, 0, (Math.random() - .5) * 0.12);
      strands.push({ x, y, dx: Math.cos(ang), dy: Math.sin(ang), len: L * (0.6 + Math.random() * 0.7), w: (o.fur.width || 2.4) * (0.7 + Math.random() * 0.6), tx: 0, ty: 0, tvx: 0, tvy: 0, init: false, r: c.r, g: c.g, bl: c.b });
    }
    const fp = new Float32Array(strands.length * 12), fc = new Float32Array(strands.length * 16), ftri = [];
    strands.forEach((s, n) => { ftri.push(n * 4, n * 4 + 1, n * 4 + 2, n * 4, n * 4 + 2, n * 4 + 3); fc[n * 16 + 3] = fc[n * 16 + 7] = 0.9; });
    const fgeo = new THREE.BufferGeometry();
    fgeo.setAttribute('position', new THREE.BufferAttribute(fp, 3)); fgeo.setAttribute('color', new THREE.BufferAttribute(fc, 4)); fgeo.setIndex(ftri);
    const fmesh = new THREE.Mesh(fgeo, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide })); fmesh.frustumCulled = false; scene.add(fmesh);
    fur = { strands, fp, fc, fgeo, fmesh };
  }
  function fitGL() {
    const w = canvas.clientWidth, h = canvas.clientHeight; if (!w || !h) return;
    cv2.style.left = canvas.clientLeft + 'px'; cv2.style.top = canvas.clientTop + 'px'; cv2.style.width = w + 'px'; cv2.style.height = h + 'px';
    renderer.setSize(w, h, false); camera.right = w; camera.bottom = h; camera.updateProjectionMatrix();
  }
  fitGL(); new ResizeObserver(fitGL).observe(canvas);

  /* ---------- 指针 ---------- */
  const rel = e => { const rc = canvas.getBoundingClientRect(); return [e.clientX - rc.left, e.clientY - rc.top]; };
  function down(x, y) {
    Sfx.unlock();
    const p = b.pointer; p.x = x; p.y = y; p.down = true; p.startY = y; p.vx = p.vy = 0;
    const l = toLocal(x, y); p.inside = insideAt(l.x, l.y);
    const d = Math.hypot(l.x - ccx, l.y - ccy);
    p.mode = (d > radiusAt(Math.atan2(l.y - ccy, l.x - ccx)) * 0.8 && p.inside) ? 'grab' : 'dent';
    if (p.inside && o.haptics && navigator.vibrate) { try { navigator.vibrate(6); } catch (e) {} }   // 真机:碰下去轻轻震一下
  }
  function move(x, y) {
    const p = b.pointer; p.vx = x - p.x; p.vy = y - p.y; p.x = x; p.y = y;
    const l = toLocal(x, y); p.inside = insideAt(l.x, l.y);
    if (p.down && p.inside) b.trail.push({ x, y, t: 0 });
  }
  const up = () => { const p = b.pointer; p.down = false; p.mode = null; p.vx = p.vy = 0; };
  canvas.addEventListener('pointerdown', e => { e.preventDefault(); canvas.setPointerCapture && canvas.setPointerCapture(e.pointerId); const [x, y] = rel(e); down(x, y); });
  canvas.addEventListener('pointermove', e => { const [x, y] = rel(e); if (b.pointer.down) move(x, y); else { b.pointer.x = x; b.pointer.y = y; const l = toLocal(x, y); b.pointer.inside = aAt(m, l.x, l.y) > 0.1; } });
  canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
  canvas.style.touchAction = 'none';

  /* ---------- 物理(每帧 1/60) ---------- */
  // 游戏传的 k / d 沿用老引擎的语义(基准刚度 140、基准阻尼 9),这里换算成倍率,否则 k:120 会把刚度放大 120 倍直接炸
  const kn = (o.k || 140) / 140, dn = (o.d || 9) / 9;
  const K = [900, 520, 260].map(v => v * kn);             // 结构 / 剪切 / 弯曲
  const KP = 2600;                                        // 保面积的压力系数
  const R = o.radius * Math.min(iw, ih);                  // 指腹半径(图片像素)
  let breathT = 0, tore = false;
  function update(dt) {
    const p = b.pointer;
    for (let s = 0; s < NS; s++) {                        // 1) 弹簧:弹力 + 沿弹簧的阻尼
      const a = springs[s * 4], c = springs[s * 4 + 1], rest = springs[s * 4 + 2];
      const dx = px[c] - px[a], dy = py[c] - py[a]; const len = Math.hypot(dx, dy) || 1e-6;
      const f = (len - rest) * K[springs[s * 4 + 3]] + ((vx[c] - vx[a]) * dx + (vy[c] - vy[a]) * dy) / len * 14;
      const fx = dx / len * f * dt, fy = dy / len * f * dt;
      if (!pinned(a)) { vx[a] += fx; vy[a] += fy; } if (!pinned(c)) { vx[c] -= fx; vy[c] -= fy; }
    }
    for (let c = 0; c < cells.length; c += 5) {           // 2) 保面积:格子被压扁 → 四角往外顶
      const a = cells[c], bb = cells[c + 1], cc = cells[c + 2], d = cells[c + 3], A0 = cells[c + 4];
      const A = 0.5 * Math.abs((px[bb] - px[a]) * (py[d] - py[a]) - (px[d] - px[a]) * (py[bb] - py[a]));
      const pr = (A0 - A) / A0 * KP * dt; if (Math.abs(pr) < 1e-4) continue;
      const mx = (px[a] + px[bb] + px[cc] + px[d]) / 4, my = (py[a] + py[bb] + py[cc] + py[d]) / 4;
      for (const q of [a, bb, cc, d]) { if (pinned(q)) continue; vx[q] += (px[q] - mx) / cell * pr; vy[q] += (py[q] - my) / cell * pr; }
    }
    let stroke = 0;
    if (p.down) {                                         // 3) 手指:压(吸向指腹中心)+ 拖(跟着手速);抓边缘时直接跟手指
      const l = toLocal(p.x, p.y), fv = p.mode === 'grab', fvx = p.vx * 60, fvy = p.vy * 60;
      for (let k = 0; k < nv; k++) {
        if (pinned(k)) continue;
        if (!fv && ins[k] < 0.2) continue;              // 按压只作用在主体上的质点;边缘的透明点靠弹簧跟着走(否则会被拽出长长的透明三角)
        const dx = l.x - px[k], dy = l.y - py[k], d = Math.hypot(dx, dy); if (d > R) continue;
        const fall = 1 - d / R;
        if (fv) { vx[k] += dx * 2600 * fall * dt; vy[k] += dy * 2600 * fall * dt; }   // 抓边缘要够硬:否则弹簧把它拉回去,永远撕不开
        else { vx[k] += dx * o.press * 2400 * fall * dt; vy[k] += dy * o.press * 2400 * fall * dt; vx[k] += fvx * o.drag * 14 * fall * dt; vy[k] += fvy * o.drag * 14 * fall * dt; }
      }
      if (p.mode === 'dent' && p.inside) stroke = Math.hypot(p.vx, p.vy);
    }
    for (let k = 0; k < nv; k++) {                        // 4) 积分:阻尼 + 回到静止形状(主体外的点拉得更紧)
      if (pinned(k)) { px[k] = rx[k]; py[k] = ry[k]; vx[k] = vy[k] = 0; continue; }
      const hard = ins[k] < 0.3 ? 12 : 1;
      vx[k] += (rx[k] - px[k]) * 40 * hard * dt; vy[k] += (ry[k] - py[k]) * 40 * hard * dt;
      const damp = Math.max(0, 1 - (5 * dn + (ins[k] < 0.3 ? 10 : 0)) * dt); vx[k] *= damp; vy[k] *= damp;
      const sp = Math.hypot(vx[k], vy[k]); if (sp > 2600) { vx[k] *= 2600 / sp; vy[k] *= 2600 / sp; }
      px[k] += vx[k] * dt; py[k] += vy[k] * dt;
    }
    if (p.down && p.mode === 'grab') { b.lift = Math.min(0, p.y - p.startY); b.liftV = 0; }   // 5) 拎起 / 掉落
    else if (b.lift < 0) { b.liftV += 1800 * dt; b.lift += b.liftV * dt; if (b.lift >= 0) { if (b.liftV > 300 && b.onLand) b.onLand(b.liftV); b.lift = 0; b.liftV = 0; } }
    b.wobbleV += -b.wobble * 160 * dt; b.wobbleV *= Math.max(0, 1 - 6 * dt); b.wobble += b.wobbleV * dt;
    breathT += dt;
    for (let i = b.trail.length - 1; i >= 0; i--) { if ((b.trail[i].t += dt) > 0.35) b.trail.splice(i, 1); }
    if (b.faceT > 0) { b.faceT -= dt; if (b.faceT <= 0) b.faceState = 'idle'; }
    let comp = 0, stretch = 0, stretchAll = 0;           // 6) 压扁量 = 质点位移 / 指腹半径;拉伸量 = 弹簧最长伸长比(撕软糖看含边缘点的,给游戏看的只看主体内的)
    for (let k = 0; k < nv; k++) if (ins[k] > 0.3) comp = Math.max(comp, Math.hypot(px[k] - rx[k], py[k] - ry[k]) / (R * 2.5));   // 校准:实按一下约 0.35,老引擎的阈值(面包 0.22 / 果冻 0.08)继续可用
    for (let s = 0; s < NS; s++) {
      const a = springs[s * 4], c = springs[s * 4 + 1], st = Math.hypot(px[c] - px[a], py[c] - py[a]) / springs[s * 4 + 2] - 1;
      if (ins[a] > 0.3 && ins[c] > 0.3) stretch = Math.max(stretch, st);
      if (ins[a] > 0.3 || ins[c] > 0.3) stretchAll = Math.max(stretchAll, st);
    }
    // 按着的时候读数一定是"压扁"(压的地方周围弹簧会被拉长,但不能因此把这次按压报成负的);松手 / 拽边缘时才报拉伸
    b._deep = (p.down && p.mode === 'dent') ? comp : (comp >= stretch * 0.6 ? comp : -stretch);
    if (stretchAll > o.tearAt && !tore) { tore = true; if (b.onTear) b.onTear(stretchAll); }
    if (stretchAll < o.tearAt * 0.5) tore = false;
    if (stroke > 0 && b.onStroke) b.onStroke(stroke, b._deep);
    return { stroke, deep: b._deep };
  }
  const deepest = () => b._deep;

  /* ---------- 渲染:网格位置 / 明暗 / 毛发写进 GPU ---------- */
  function render() {
    if (drawFace(b.faceState)) tex2.needsUpdate = true;
    const br = 1 + Math.sin(breathT * 2.4) * 0.012;
    const s = b.scale * (1 + b.wobble * 0.18) * br, sy = b.scale * (1 - b.wobble * 0.22) * br;
    mesh.scale.set(s, sy, 1); mesh.position.set(b.cx, b.cy + b.lift, 0);
    for (let k = 0; k < nv; k++) {
      pos[k * 3] = px[k] - ccx; pos[k * 3 + 1] = py[k] - ccy; pos[k * 3 + 2] = 0;
      const dd = Math.min(1, Math.hypot(px[k] - rx[k], py[k] - ry[k]) / (R * 0.8));   // 位移越大越暗(压实处的阴影)
      const sh = 1 - dd * (0.15 + o.shadow * 0.6); col[k * 3] = sh; col[k * 3 + 1] = sh; col[k * 3 + 2] = sh;
    }
    geo.attributes.position.needsUpdate = true; geo.attributes.color.needsUpdate = true;
    if (fur) {
      const p = b.pointer, fvx = p.down ? p.vx * 60 : 0, fvy = p.down ? p.vy * 60 : 0;
      let n = 0;
      for (const st of fur.strands) {
        const gx = (st.x + pad) / cell, gy = (st.y + pad) / cell, i0 = Math.min(NX - 2, Math.max(0, gx | 0)), j0 = Math.min(NY - 2, Math.max(0, gy | 0)), fx = gx - i0, fy = gy - j0;
        const k00 = idx(i0, j0), k10 = idx(i0 + 1, j0), k01 = idx(i0, j0 + 1), k11 = idx(i0 + 1, j0 + 1);   // 发根 = 网格双线性插值
        const bx = (px[k00] * (1 - fx) + px[k10] * fx) * (1 - fy) + (px[k01] * (1 - fx) + px[k11] * fx) * fy;
        const by = (py[k00] * (1 - fx) + py[k10] * fx) * (1 - fy) + (py[k01] * (1 - fx) + py[k11] * fx) * fy;
        if (!st.init) { st.tx = bx + st.dx * st.len; st.ty = by + st.dy * st.len; st.init = true; }
        let ax = (bx + st.dx * st.len - st.tx) * 220, ay = (by + st.dy * st.len - st.ty) * 220;   // 发梢有惯性
        if (p.down) { const ddx = p.x - (b.cx + (bx - ccx) * s), ddy = p.y - (b.cy + b.lift + (by - ccy) * sy), d = Math.hypot(ddx, ddy); if (d < 90) { const f = 1 - d / 90; ax += fvx * 9 * f; ay += fvy * 9 * f; } }   // 被手指扫到 → 顺着倒
        st.tvx = (st.tvx + ax / 60) * 0.82; st.tvy = (st.tvy + ay / 60) * 0.82; st.tx += st.tvx / 60; st.ty += st.tvy / 60;
        const w = st.w, nx = -(st.ty - by), ny = st.tx - bx, nl = Math.hypot(nx, ny) || 1, o0 = n * 12, ox = nx / nl * w / 2, oy = ny / nl * w / 2;
        fur.fp[o0] = bx - ccx - ox; fur.fp[o0 + 1] = by - ccy - oy; fur.fp[o0 + 2] = 0; fur.fp[o0 + 3] = bx - ccx + ox; fur.fp[o0 + 4] = by - ccy + oy; fur.fp[o0 + 5] = 0;
        fur.fp[o0 + 6] = st.tx - ccx; fur.fp[o0 + 7] = st.ty - ccy; fur.fp[o0 + 8] = 0; fur.fp[o0 + 9] = st.tx - ccx; fur.fp[o0 + 10] = st.ty - ccy; fur.fp[o0 + 11] = 0;
        const co = n * 16; for (let q = 0; q < 4; q++) { fur.fc[co + q * 4] = st.r; fur.fc[co + q * 4 + 1] = st.g; fur.fc[co + q * 4 + 2] = st.bl; fur.fc[co + q * 4 + 3] = q < 2 ? 0.9 : 0; }
        n++;
      }
      fur.fmesh.scale.set(s, sy, 1); fur.fmesh.position.set(b.cx, b.cy + b.lift, 0);
      fur.fgeo.attributes.position.needsUpdate = true; fur.fgeo.attributes.color.needsUpdate = true;
    }
    renderer.render(scene, camera);
  }

  b._three = { scene, camera, renderer, mesh, tex: tex2, geo };   // 调试 / 测试用
  b._dbg = { px, py, vx, vy, rx, ry, ins, near, springs, cells, NX, NY, idx };
  b.place = place; b.update = update; b.draw = render; b.render = render; b.deepest = deepest; b.setRest = setRest; b.setFace = setFace; b.toLocal = toLocal; b.radiusAt = radiusAt; b.restCenter = { x: ccx, y: ccy };
  return b;
}

const fit = (img, w, h) => ({ scale: Math.min(w / img.width, h / img.height) });
export const Squish = { create, Sfx, fit };
export default Squish;
