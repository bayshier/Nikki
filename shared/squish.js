/* ============================================================
   Nikki · squish.js v2 —— 软体凹陷引擎(「解压撸撸」系列共用)
   灵感:X 上那篇"真实触感小游戏合集"(撸猫 / 撸鱼糕 / 捏捏面包 / 果冻君…),核心手感都一样:
   摸哪儿哪儿凹下去(へこみ)、松手弹回来、没有胜负。

   做法:一张带 alpha 的抠图 → 从中心沿 N 个方向找最远的不透明像素,得到轮廓半径 →
   每个边界点一根弹簧。手指在主体里滑动 = 把附近的边界往里按(硬约束,松手弹簧接管);
   按住边缘往外拖 = 拎起来(松手掉落 onLand);拽太狠触发 onTear。
   v2 新增:手指处的内部凹陷阴影、面部表情系统(开心眯眼 / 晕 / 害怕)、呼吸、手指轨迹、
   一整套合成音效(汪 / 叮咚 / 响鼻 / 吱 / 气泡 / 吱呀 / 金属叮 / 水花)。
   ============================================================ */
const Squish = (() => {
  const TAU = Math.PI * 2;

  /* ---------- 轮廓采样:沿 alpha 找每个方向最远的不透明像素 ---------- */
  function silhouette(img, N) {
    const S = 128, c = document.createElement('canvas');
    c.width = c.height = S;
    const g = c.getContext('2d', { willReadFrequently: true });
    const sc = Math.min(S / img.width, S / img.height), dw = img.width * sc, dh = img.height * sc;
    g.drawImage(img, (S - dw) / 2, (S - dh) / 2, dw, dh);
    const d = g.getImageData(0, 0, S, S).data;
    let cx = 0, cy = 0, n = 0;
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) if (d[(y * S + x) * 4 + 3] > 40) { cx += x; cy += y; n++; }
    cx /= n || 1; cy /= n || 1;
    const r = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const a = i / N * TAU; let best = 0;
      for (let t = 1; t < 95; t += 0.5) {
        const x = cx + Math.cos(a) * t, y = cy + Math.sin(a) * t;
        if (x < 0 || y < 0 || x >= S || y >= S) break;
        if (d[((y | 0) * S + (x | 0)) * 4 + 3] > 40) best = t;
      }
      r[i] = best;
    }
    return { r, cx, cy, sc };          // 半径单位 = 128 盒子里的像素;换算成原图像素要 /sc
  }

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
    /* 简易封装:一个带音高扫频的振荡器 + 包络 */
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
    /* 捏 / 戳:一段低通噪声 + 低频"boing" */
    const squish = (intensity = 0.6, pitch = 1) => { const k = Math.max(0.15, Math.min(1, intensity)); noise(0.2, 0.35 * k, 0, { type: 'lowpass', freq: 900 * pitch }); tone('sine', 220 * pitch, 70 * pitch, 0.16, 0.22 * k); };
    function setPurr(level) {
      if (!ac) return;                                     // 还没碰过屏幕就别建 AudioContext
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
    /* 一段"汪":两声短促的中音,第二声高一点 */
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

  /* ---------- 软体主体 ----------
     create(canvas, img, opts) → body;每帧 body.update(dt)、body.draw(ctx)。
     opts:N 边界点数 / k 弹簧刚度 / d 阻尼 / fur 毛配置 / face 脸配置 / shadow 内阴影强度 / trail 手指轨迹 / breath 呼吸 */
  function create(canvas, img, opts = {}) {
    const N = opts.N || 72;
    const sil = silhouette(img, N);
    const o = Object.assign({ k: 140, d: 9, win: 0.55, scale: 1, fur: null, face: null, shadow: 0.22, tearAt: 0.45, trail: true, breath: true }, opts);
    const imgS = 1 / sil.sc;
    const r0 = new Float32Array(N), r = new Float32Array(N), v = new Float32Array(N);
    for (let i = 0; i < N; i++) { r0[i] = r[i] = sil.r[i] * imgS; }
    const ang = i => i / N * TAU;
    const b = { cx: 0, cy: 0, lift: 0, liftV: 0, wobble: 0, wobbleV: 0, img, N, r0, r, v, ang,
                pointer: { x: 0, y: 0, down: false, inside: false, vx: 0, vy: 0, mode: null, startY: 0 },
                faceState: 'idle', faceT: 0, trail: [],
                onStroke: null, onLand: null, onTear: null, scale: o.scale };
    const ccx = sil.cx / sil.sc, ccy = sil.cy / sil.sc;     // 轮廓中心在原图里的位置
    let hairState = null, breathT = 0;
    function place(cx, cy, scale) { b.cx = cx; b.cy = cy; b.scale = scale; }
    function radiusAt(a) { const i = ((Math.round(a / TAU * N) % N) + N) % N; return r0[i]; }
    const toLocal = (x, y) => ({ x: (x - b.cx) / b.scale, y: (y - b.cy - b.lift) / b.scale });

    function down(x, y) {
      Sfx.unlock();
      const p = b.pointer; p.x = x; p.y = y; p.down = true; p.startY = y;
      const l = toLocal(x, y), dist = Math.hypot(l.x, l.y), rr = radiusAt(Math.atan2(l.y, l.x));
      p.inside = dist < rr * 1.05;
      p.mode = dist > rr * 0.72 ? 'grab' : 'dent';
    }
    function move(x, y) {
      const p = b.pointer; p.vx = x - p.x; p.vy = y - p.y; p.x = x; p.y = y;
      const l = toLocal(x, y), dist = Math.hypot(l.x, l.y);
      p.inside = dist < radiusAt(Math.atan2(l.y, l.x)) * 1.08;
      if (p.down && p.inside) b.trail.push({ x, y, t: 0 });                 // 手指轨迹
    }
    const up = () => { const p = b.pointer; p.down = false; p.mode = null; p.vx = p.vy = 0; };
    /* 表情:state = idle | happy | dizzy | scared,持续 sec 秒后自动回到 idle */
    function setFace(state, sec = 1.5) { b.faceState = state; b.faceT = sec; }

    function update(dt) {
      const p = b.pointer;
      let stroke = 0;
      if (p.down) {
        const l = toLocal(p.x, p.y), dist = Math.hypot(l.x, l.y), pa = Math.atan2(l.y, l.x);
        for (let i = 0; i < N; i++) {
          let da = Math.abs(ang(i) - pa) % TAU; if (da > Math.PI) da = TAU - da;
          if (da > o.win) continue;
          const fall = 1 - da / o.win;
          if (p.mode === 'dent') {
            // 硬约束:边界直接跟到手指附近,最多凹进去 45%(手指没那么深)
            const target = Math.min(r0[i], Math.max(r0[i] * 0.55, dist + r0[i] * 0.12));
            if (target < r[i]) { const nr = r[i] + (target - r[i]) * Math.min(1, 0.55 * fall); v[i] += (nr - r[i]) * 12; r[i] = nr; }
          } else {
            const target = dist - r0[i] * 0.06;
            const nr = r[i] + (target - r[i]) * Math.min(1, 0.5 * fall); v[i] += (nr - r[i]) * 10; r[i] = nr;
          }
        }
        if (p.mode === 'dent' && p.inside) stroke = Math.hypot(p.vx, p.vy);
      }
      const deep = deepest();
      for (let i = 0; i < N; i++) {
        v[i] += -(r[i] - r0[i]) * o.k * dt;                   // 弹簧
        v[i] *= Math.max(0, 1 - o.d * dt);                    // 阻尼
        const L = r[(i + N - 1) % N], R = r[(i + 1) % N];     // 邻居耦合:凹陷边缘变圆滑
        v[i] += ((L + R) / 2 - r[i]) * o.k * 0.35 * dt;
        r[i] += v[i] * dt;
        if (r[i] < r0[i] * 0.3) { r[i] = r0[i] * 0.3; v[i] *= -0.3; }
        if (r[i] > r0[i] * 1.6) { r[i] = r0[i] * 1.6; v[i] *= -0.3; }
      }
      // lift ≤ 0:负数 = 离地的高度。松手后重力把它拉回 0(落地),速度大于 300 才算"摔"
      if (p.down && p.mode === 'grab') { b.lift = Math.min(0, p.y - p.startY); b.liftV = 0; }
      else if (b.lift < 0) { b.liftV += 1800 * dt; b.lift += b.liftV * dt; if (b.lift >= 0) { if (b.liftV > 300 && b.onLand) b.onLand(b.liftV); b.lift = 0; b.liftV = 0; } }
      let maxStretch = 0;
      for (let i = 0; i < N; i++) maxStretch = Math.max(maxStretch, (r[i] - r0[i]) / Math.max(1, r0[i]));
      if (maxStretch > o.tearAt && !b._tore) { b._tore = true; if (b.onTear) b.onTear(maxStretch); }
      if (maxStretch < o.tearAt * 0.5) b._tore = false;
      b.wobbleV += -b.wobble * 160 * dt; b.wobbleV *= Math.max(0, 1 - 6 * dt); b.wobble += b.wobbleV * dt;
      breathT += dt;
      for (let i = b.trail.length - 1; i >= 0; i--) { if ((b.trail[i].t += dt) > 0.35) b.trail.splice(i, 1); }
      if (b.faceT > 0) { b.faceT -= dt; if (b.faceT <= 0) b.faceState = 'idle'; }
      if (stroke > 0 && b.onStroke) b.onStroke(stroke, deep);
      return { stroke, deep };
    }
    function deepest() { let m = 0; for (let i = 0; i < N; i++) m = Math.max(m, (r0[i] - r[i]) / Math.max(1, r0[i])); return m; }
    const setRest = scale => { b.scale *= scale; };        // 撕掉一块 / 被吃一口:整体缩小

    /* ---------- 绘制 ---------- */
    const off = document.createElement('canvas'); off.width = img.width; off.height = img.height;
    const og = off.getContext('2d');
    function faceImg() {                                     // 脸的坐标(归一化 0..1)→ 原图像素
      const f = o.face; if (!f) return null;
      const s = (f.size || 0.05) * img.width;
      return { eyes: f.eyes.map(([x, y]) => [x * img.width, y * img.height]), mouth: f.mouth ? [f.mouth[0] * img.width, f.mouth[1] * img.height] : null, s, color: f.color || '#3b2a33', patch: f.patch || null, tongue: f.tongue || '#ff7aa8', eyesAlways: !!f.eyesAlways };
    }
    function drawFace(g) {
      const f = faceImg(); if (!f) return;
      const st = b.faceState;
      g.save(); g.lineCap = 'round'; g.lineJoin = 'round';
      for (const [ex, ey] of f.eyes) {
        if (f.patch && st !== 'idle') { g.fillStyle = f.patch; g.beginPath(); g.ellipse(ex, ey, f.s * 1.25, f.s * 1.1, 0, 0, TAU); g.fill(); }   // 先盖掉原图的眼睛
        if (st === 'happy') {                                 // 眯眼:两个上拱
          g.strokeStyle = f.color; g.lineWidth = f.s * 0.32; g.beginPath(); g.arc(ex, ey + f.s * 0.35, f.s * 0.8, Math.PI * 1.15, Math.PI * 1.85); g.stroke();
        } else if (st === 'dizzy') {                          // 晕:螺旋
          g.strokeStyle = f.color; g.lineWidth = f.s * 0.22; g.beginPath();
          for (let t = 0; t < 3.2 * Math.PI; t += 0.2) { const rr = f.s * 0.15 + t * f.s * 0.08; const px = ex + Math.cos(t) * rr, py = ey + Math.sin(t) * rr; if (t) g.lineTo(px, py); else g.moveTo(px, py); }
          g.stroke();
        } else if (st === 'scared') {                         // 害怕:瞪大的白眼 + 小瞳孔
          g.fillStyle = '#fff'; g.strokeStyle = f.color; g.lineWidth = f.s * 0.15; g.beginPath(); g.arc(ex, ey, f.s * 0.85, 0, TAU); g.fill(); g.stroke();
          g.fillStyle = f.color; g.beginPath(); g.arc(ex, ey, f.s * 0.3, 0, TAU); g.fill();
        } else if (f.patch || f.eyesAlways) {                 // idle 且原图没有脸(patch = 用身体色当底):画一对睁开的眼睛
          g.fillStyle = f.color; g.beginPath(); g.arc(ex, ey, f.s * 0.5, 0, TAU); g.fill();
          g.fillStyle = '#fff'; g.beginPath(); g.arc(ex - f.s * 0.15, ey - f.s * 0.18, f.s * 0.17, 0, TAU); g.fill();
        }
      }
      if (f.mouth) {
        const [mx, my] = f.mouth; g.strokeStyle = f.color; g.fillStyle = f.color; g.lineWidth = f.s * 0.22;
        if (st === 'happy') { g.beginPath(); g.arc(mx, my, f.s * 0.55, 0.05 * Math.PI, 0.95 * Math.PI); g.closePath(); g.fill(); g.fillStyle = f.tongue; g.beginPath(); g.ellipse(mx, my + f.s * 0.3, f.s * 0.3, f.s * 0.2, 0, 0, TAU); g.fill(); }
        else if (st === 'dizzy') { g.beginPath(); for (let i = 0; i <= 8; i++) { const px = mx - f.s * 0.6 + i * f.s * 0.15, py = my + (i % 2 ? -1 : 1) * f.s * 0.12; if (i) g.lineTo(px, py); else g.moveTo(px, py); } g.stroke(); }
        else if (st === 'scared') { g.beginPath(); g.arc(mx, my, f.s * 0.3, 0, TAU); g.fill(); }
        else { g.beginPath(); g.arc(mx - f.s * 0.22, my, f.s * 0.22, 0.1 * Math.PI, 0.9 * Math.PI); g.stroke(); g.beginPath(); g.arc(mx + f.s * 0.22, my, f.s * 0.22, 0.1 * Math.PI, 0.9 * Math.PI); g.stroke(); }   // ω
      }
      g.restore();
    }
    function draw(ctx) {
      const br = (o.breath && b.lift === 0) ? 1 + Math.sin(breathT * 2.4) * 0.012 : 1;   // 呼吸
      const s = b.scale * (1 + b.wobble * 0.18) * br, sy = b.scale * (1 - b.wobble * 0.22) / br;
      const cx = b.cx, cy = b.cy + b.lift;
      const ix = img.width, iy = img.height;
      og.setTransform(1, 0, 0, 1, 0, 0); og.clearRect(0, 0, ix, iy);
      og.save(); og.beginPath();
      for (let i = 0; i <= N; i++) { const k = i % N, a = ang(k); const px = ccx + Math.cos(a) * r[k], py = ccy + Math.sin(a) * r[k]; if (i) og.lineTo(px, py); else og.moveTo(px, py); }
      og.closePath(); og.clip();
      og.drawImage(img, 0, 0);
      // 手指处的内部凹陷阴影:中心深、往外散,让"按下去"不只是轮廓在动
      const p = b.pointer;
      if (p.down && p.inside) {
        const l = toLocal(p.x, p.y), R = Math.max(20, radiusAt(Math.atan2(l.y, l.x)) * 0.55);
        const gr = og.createRadialGradient(ccx + l.x, ccy + l.y, 2, ccx + l.x, ccy + l.y, R);
        gr.addColorStop(0, `rgba(70,40,50,${0.3 * o.shadow + 0.08})`); gr.addColorStop(1, 'rgba(70,40,50,0)');
        og.fillStyle = gr; og.beginPath(); og.arc(ccx + l.x, ccy + l.y, R, 0, TAU); og.fill();
      }
      drawFace(og);
      if (o.shadow > 0) {                                  // 内阴影:粗描边被裁掉外半边,只剩主体内一圈
        og.lineJoin = 'round'; og.lineWidth = Math.max(18, r0[0] * 0.35); og.strokeStyle = `rgba(70,40,50,${o.shadow * 0.35})`; og.stroke();
        og.lineWidth = Math.max(8, r0[0] * 0.14); og.strokeStyle = `rgba(70,40,50,${o.shadow})`; og.stroke();
      }
      og.globalCompositeOperation = 'destination-in';
      og.drawImage(img, 0, 0);                             // 只保留原图不透明的部分
      og.globalCompositeOperation = 'source-over';
      og.restore();
      ctx.save(); ctx.translate(cx, cy); ctx.scale(s, sy); ctx.translate(-ccx, -ccy);
      ctx.shadowColor = 'rgba(80,40,60,0.25)'; ctx.shadowBlur = 18; ctx.shadowOffsetY = 14 / s;
      ctx.drawImage(off, 0, 0);
      ctx.restore();
      if (o.fur) drawFur(ctx, cx, cy, s, sy, ccx, ccy);
      if (o.trail) {                                       // 手指轨迹:一圈淡白色的小圆点,边走边消
        for (const t of b.trail) { const a = 1 - t.t / 0.35; ctx.fillStyle = `rgba(255,255,255,${a * 0.3})`; ctx.beginPath(); ctx.arc(t.x, t.y, 3 + a * 6, 0, TAU); ctx.fill(); }
      }
    }
    function drawFur(ctx, cx, cy, s, sy, ccx, ccy) {
      const M = o.fur.count || 90, L = o.fur.len || 22, col = o.fur.color || '#fff';
      if (!hairState) { hairState = []; for (let k = 0; k < M; k++) hairState.push({ a: k / M * TAU, bend: 0, bv: 0, jitter: (Math.random() - 0.5) * 0.5, len: L * (0.7 + Math.random() * 0.6) }); }
      const p = b.pointer;
      ctx.lineCap = 'round'; ctx.lineWidth = o.fur.width || 2.2; ctx.strokeStyle = col;
      for (const h of hairState) {
        const i = ((Math.round(h.a / TAU * N) % N) + N) % N;
        if (r0[i] <= 0) continue;
        const rr = r[i] * 0.985;
        const bx = cx + (ccx + Math.cos(h.a) * rr - ccx) * s, by = cy + (ccy + Math.sin(h.a) * rr - ccy) * sy;
        const dx = p.x - bx, dy = p.y - by, dd = Math.hypot(dx, dy);
        if (p.down && dd < 70) { h.bv += (p.vx * 0.05 + (dx / (dd || 1)) * 1.2) * 0.3 + p.vy * 0.005; }
        h.bv += -h.bend * 1.5; h.bv *= 0.86; h.bend += h.bv; h.bend = Math.max(-1.4, Math.min(1.4, h.bend));
        const dir = h.a + h.jitter + h.bend;
        const ex = bx + Math.cos(dir) * h.len * s, ey = by + Math.sin(dir) * h.len * sy;
        const mx = bx + Math.cos(dir + 0.35 * Math.sign(h.jitter)) * h.len * 0.55 * s, my = by + Math.sin(dir + 0.35 * Math.sign(h.jitter)) * h.len * 0.55 * sy;
        ctx.globalAlpha = 0.85; ctx.beginPath(); ctx.moveTo(bx, by); ctx.quadraticCurveTo(mx, my, ex, ey); ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }

    /* ---------- 事件绑定(坐标换算到画布内) ---------- */
    const rel = e => { const rc = canvas.getBoundingClientRect(); return [e.clientX - rc.left, e.clientY - rc.top]; };
    canvas.addEventListener('pointerdown', e => { e.preventDefault(); canvas.setPointerCapture && canvas.setPointerCapture(e.pointerId); const [x, y] = rel(e); down(x, y); });
    canvas.addEventListener('pointermove', e => { const [x, y] = rel(e); if (b.pointer.down) move(x, y); else { const l = toLocal(x, y); b.pointer.inside = Math.hypot(l.x, l.y) < radiusAt(Math.atan2(l.y, l.x)) * 1.08; b.pointer.x = x; b.pointer.y = y; } });
    canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
    canvas.style.touchAction = 'none';

    b.place = place; b.update = update; b.draw = draw; b.deepest = deepest; b.setRest = setRest; b.setFace = setFace; b.toLocal = toLocal; b.radiusAt = radiusAt;
    b.restCenter = { x: ccx, y: ccy };
    return b;
  }
  const fit = (img, w, h) => ({ scale: Math.min(w / img.width, h / img.height) });
  return { create, Sfx, fit };
})();
