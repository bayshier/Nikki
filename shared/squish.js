/* ============================================================
   Nikki · squish.js —— 软体凹陷引擎(「解压撸撸」系列共用)
   灵感:X 上那篇"真实触感小游戏合集"(撸猫 / 撸鱼糕 / 捏捏面包 / 果冻君…),核心手感都一样:
   摸哪儿哪儿凹下去(へこみ)、松手弹回来、没有胜负。

   做法edium:一张带 alpha 的抠图 → 从中心沿 N 个方向找最远的不透明像素,得到轮廓半径 →
   每个边界点一根弹簧。手指在主体里滑动 = 把附近的边界往里按;按住边缘往外拖 = 拎起来拽。
   绘制:裁到变形后的轮廓里画原图,凹处沿轮廓补一圈内阴影,再拿原图的 alpha 当蒙版,
   所以阴影只会落在主体上。可选:沿轮廓长一圈毛,手指经过时毛跟着倒、再弹回来。
   音效全部 WebAudio 合成(squish / purr / pop / crackle),零资源。
   ============================================================ */
const Squish = (() => {
  const TAU = Math.PI * 2;

  /* ---------- 轮廓采样:沿 alpha 找每个方向最远的不透明像素 ----------
     缩到 128² 再采样,几毫秒搞定。凹形(耳朵之间)会被当凸形填平,但那里图片本身是透明的,
     画出来什么都没有,不影响 */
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
    let ac = null, master = null, purr = null, noiseBuf = null;
    function ctx() {
      if (!ac) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        ac = new AC(); master = ac.createGain(); master.gain.value = 0.5; master.connect(ac.destination);
        noiseBuf = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
        const ch = noiseBuf.getChannelData(0);
        for (let i = 0; i < ch.length; i++) ch[i] = Math.random() * 2 - 1;
      }
      if (ac.state === 'suspended') ac.resume();
      return ac;
    }
    function unlock() { ctx(); }
    /* 捏 / 戳:一段带音高扫频的噪声 + 低频"boing",intensity 0..1 */
    function squish(intensity = 0.6, pitch = 1) {
      const a = ctx(); if (!a) return;
      const t = a.currentTime, k = Math.max(0.15, Math.min(1, intensity));
      const src = a.createBufferSource(); src.buffer = noiseBuf;
      const lp = a.createBiquadFilter(); lp.type = 'lowpass';
      lp.frequency.setValueAtTime(900 * pitch, t); lp.frequency.exponentialRampToValueAtTime(180 * pitch, t + 0.16);
      const g = a.createGain(); g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.35 * k, t + 0.012); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
      src.connect(lp); lp.connect(g); g.connect(master); src.start(t); src.stop(t + 0.22);
      const o = a.createOscillator(); o.type = 'sine';
      o.frequency.setValueAtTime(220 * pitch, t); o.frequency.exponentialRampToValueAtTime(70 * pitch, t + 0.14);
      const og = a.createGain(); og.gain.setValueAtTime(0.0001, t);
      og.gain.exponentialRampToValueAtTime(0.22 * k, t + 0.01); og.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
      o.connect(og); og.connect(master); o.start(t); o.stop(t + 0.18);
    }
    /* 呼噜声:持续开着,靠 gain 控制大小(撸得越欢越响) */
    function setPurr(level) {
      if (!ac) return;                                     // 还没碰过屏幕就别建 AudioContext(浏览器会报自动播放警告)
      const a = ctx(); if (!a) return;
      if (!purr) {
        const o = a.createOscillator(); o.type = 'sawtooth'; o.frequency.value = 27;
        const lp = a.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 140;
        const g = a.createGain(); g.gain.value = 0;
        const lfo = a.createOscillator(); lfo.frequency.value = 23; const lg = a.createGain(); lg.gain.value = 0.5;
        lfo.connect(lg); lg.connect(g.gain);
        o.connect(lp); lp.connect(g); g.connect(master); o.start(); lfo.start();
        purr = { g };
      }
      purr.g.gain.setTargetAtTime(Math.max(0, Math.min(1, level)) * 0.55, a.currentTime, 0.08);
    }
    function pop(pitch = 1) {
      const a = ctx(); if (!a) return;
      const t = a.currentTime, o = a.createOscillator(); o.type = 'sine';
      o.frequency.setValueAtTime(520 * pitch, t); o.frequency.exponentialRampToValueAtTime(880 * pitch, t + 0.06);
      const g = a.createGain(); g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.3, t + 0.005); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
      o.connect(g); g.connect(master); o.start(t); o.stop(t + 0.13);
    }
    /* 撕 / 脱皮的"咔嚓":几粒很短的高通噪声 */
    function crackle(n = 4) {
      const a = ctx(); if (!a) return;
      for (let i = 0; i < n; i++) {
        const t = a.currentTime + i * 0.045 + Math.random() * 0.02;
        const src = a.createBufferSource(); src.buffer = noiseBuf; src.playbackRate.value = 1.5 + Math.random();
        const hp = a.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 1800;
        const g = a.createGain(); g.gain.setValueAtTime(0.25, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
        src.connect(hp); hp.connect(g); g.connect(master); src.start(t); src.stop(t + 0.06);
      }
    }
    return { unlock, squish, setPurr, pop, crackle, get ctx() { return ac; } };
  })();

  /* ---------- 软体主体 ----------
     create(canvas, img, opts) → body;每帧 body.update()(固定步长)、body.draw(ctx)。
     opts:N 边界点数 / k 弹簧刚度 / d 阻尼 / push 按压力度 / fur 毛配置 / scale 显示缩放 */
  function create(canvas, img, opts = {}) {
    const N = opts.N || 72;
    const sil = silhouette(img, N);
    const o = Object.assign({ k: 140, d: 9, push: 5.5, grab: 18, win: 0.55, scale: 1, fur: null, shadow: 0.22, highlight: true, tearAt: 0.45 }, opts);
    const imgS = 1 / sil.sc;                                    // 采样单位 → 原图像素
    const r0 = new Float32Array(N), r = new Float32Array(N), v = new Float32Array(N);
    for (let i = 0; i < N; i++) { r0[i] = r[i] = sil.r[i] * imgS; }
    const ang = i => i / N * TAU;
    // 主体中心(画布坐标)与"拎起来"的高度(>0 表示被拖离支撑面,松手会掉下来)
    const b = { cx: 0, cy: 0, lift: 0, liftV: 0, wobble: 0, wobbleV: 0, img, N, r0, r, v, ang,
                pointer: { x: 0, y: 0, down: false, inside: false, px: 0, py: 0, vx: 0, vy: 0, mode: null, startR: 0 },
                onStroke: null, onSquish: null, onDrop: null, onLand: null, enabled: true, scale: o.scale };
    let hairState = null;
    function place(cx, cy, scale) { b.cx = cx; b.cy = cy; b.scale = scale; }
    function radiusAt(a) { const i = ((Math.round(a / TAU * N) % N) + N) % N; return r0[i]; }

    /* 指针:坐标一律先换算到主体自身的坐标系(中心为原点、单位 = 原图像素 × scale) */
    function toLocal(x, y) { return { x: (x - b.cx) / b.scale, y: (y - b.cy - b.lift) / b.scale }; }
    function down(x, y) {
      Sfx.unlock();
      const p = b.pointer; p.x = p.px = x; p.y = p.py = y; p.down = true; p.startY = y;
      const l = toLocal(x, y), dist = Math.hypot(l.x, l.y), rr = radiusAt(Math.atan2(l.y, l.x));
      p.inside = dist < rr * 1.05;
      p.mode = dist > rr * 0.72 ? 'grab' : 'dent';
      p.startR = dist;
    }
    function move(x, y) {
      const p = b.pointer; p.vx = x - p.x; p.vy = y - p.y; p.x = x; p.y = y;
      const l = toLocal(x, y), dist = Math.hypot(l.x, l.y);
      p.inside = dist < radiusAt(Math.atan2(l.y, l.x)) * 1.08;
    }
    function up() { const p = b.pointer; p.down = false; p.mode = null; p.vx = p.vy = 0; }

    /* 每帧:指针施力 → 弹簧回弹 → 邻居耦合(让凹陷圆滑) → 拎着的高度 / 整体晃动 */
    function update(dt) {
      const p = b.pointer;
      let stroke = 0;
      if (p.down) {
        const l = toLocal(p.x, p.y), dist = Math.hypot(l.x, l.y), pa = Math.atan2(l.y, l.x);
        const speed = Math.hypot(p.vx, p.vy);
        for (let i = 0; i < N; i++) {
          let da = Math.abs(ang(i) - pa) % TAU; if (da > Math.PI) da = TAU - da;
          if (da > o.win) continue;
          const fall = 1 - da / o.win;                      // 离手指方向越近越用力
          // 硬约束:边界直接跟到目标位置(按之前用速度冲量,稳态下被弹簧抵消,实际只能凹进去 1%);
          // 跟随的快慢按离手指的远近衰减,松手后弹簧才接管 → 回弹
          if (p.mode === 'dent') {
            // 手指往主体中心压:边界被拉到手指附近,但最多只能凹进去 45%(手指没那么深)
            const target = Math.min(r0[i], Math.max(r0[i] * 0.55, dist + r0[i] * 0.12));
            if (target < r[i]) { const nr = r[i] + (target - r[i]) * Math.min(1, 0.55 * fall); v[i] += (nr - r[i]) * 12; r[i] = nr; }
          } else {
            // 拎着边缘拽:边界跟着手指走,能拉出去也能按进来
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
        if (r[i] < r0[i] * 0.3) { r[i] = r0[i] * 0.3; v[i] *= -0.3; }   // 不能凹穿到中心
        if (r[i] > r0[i] * 1.6) { r[i] = r0[i] * 1.6; v[i] *= -0.3; }   // 也不能拽成面条
      }
      // 拎着边缘往上拖 = 整个身体离开支撑面(松手后掉回去,落地时"啪叽"压扁一下);
      // 高处摔下来会通过 onLand(速度) 告诉游戏,果冻君那款靠这个判"摔晕"
      if (p.down && p.mode === 'grab') { b.lift = Math.min(0, p.y - p.startY); b.liftV = 0; }
      else { b.liftV -= 1800 * dt; b.lift += b.liftV * dt; if (b.lift < 0) { if (b.liftV < -300 && b.onLand) b.onLand(-b.liftV); b.lift = 0; b.liftV = 0; } }
      // 拎着拽得太狠(边界被拉长超过 45%):算一次"撕",交给游戏处理(撕软糖 / 拽面包用)
      let maxStretch = 0;
      for (let i = 0; i < N; i++) maxStretch = Math.max(maxStretch, (r[i] - r0[i]) / Math.max(1, r0[i]));
      if (maxStretch > o.tearAt && !b._tore) { b._tore = true; if (b.onTear) b.onTear(maxStretch); }
      if (maxStretch < o.tearAt * 0.5) b._tore = false;
      b.wobbleV += -b.wobble * 160 * dt; b.wobbleV *= Math.max(0, 1 - 6 * dt); b.wobble += b.wobbleV * dt;
      if (stroke > 0 && b.onStroke) b.onStroke(stroke, deep);
      return { stroke, deep };
    }
    function deepest() { let m = 0; for (let i = 0; i < N; i++) m = Math.max(m, (r0[i] - r[i]) / Math.max(1, r0[i])); return m; }
    /* 撕掉一块 / 被吃一口:整体按比例缩小。只改显示缩放(轮廓半径是原图像素,跟着一起缩,图不会被裁) */
    function setRest(scale) { b.scale *= scale; }
    // 指针相对主体的位置(换算到 128 盒子的 alpha 图上),给"碰到哪里"判定用
    function hitAlpha(x, y) {
      const l = toLocal(x, y); const S = 128;
      const px = (l.x * sil.sc) + sil.cx, py = (l.y * sil.sc) + sil.cy;
      return { inside: px >= 0 && py >= 0 && px < S && py < S, px, py };
    }

    /* ---------- 绘制 ---------- */
    const off = document.createElement('canvas'); off.width = img.width; off.height = img.height;
    const og = off.getContext('2d');
    const alphaCache = (() => { const c = document.createElement('canvas'); c.width = c.height = 128; return c; })();
    function draw(ctx) {
      const s = b.scale * (1 + b.wobble * 0.18), sy = b.scale * (1 - b.wobble * 0.22);   // 落地压扁:横宽纵扁
      const cx = b.cx, cy = b.cy + b.lift;
      const ix = img.width, iy = img.height;
      // 原图左上角与"轮廓中心"在原图里的位置
      const ccx = sil.cx / sil.sc, ccy = sil.cy / sil.sc;
      // 1) 离屏:裁到变形轮廓 → 画原图 → 沿轮廓画一圈内阴影 → 用原图 alpha 当蒙版
      og.setTransform(1, 0, 0, 1, 0, 0); og.clearRect(0, 0, ix, iy);
      og.save(); og.beginPath();
      for (let i = 0; i <= N; i++) { const k = i % N, a = ang(k); const px = ccx + Math.cos(a) * r[k], py = ccy + Math.sin(a) * r[k]; i ? og.lineTo(px, py) : og.moveTo(px, py); }
      og.closePath(); og.clip();
      og.drawImage(img, 0, 0);
      if (o.shadow > 0) {                                  // 内阴影:粗描边被裁掉外半边,只剩主体内一圈
        og.lineJoin = 'round'; og.lineWidth = Math.max(18, r0[0] * 0.35);
        og.strokeStyle = `rgba(70,40,50,${o.shadow * 0.35})`;
        og.stroke();
        og.lineWidth = Math.max(8, r0[0] * 0.14); og.strokeStyle = `rgba(70,40,50,${o.shadow})`; og.stroke();
      }
      og.globalCompositeOperation = 'destination-in';
      og.drawImage(img, 0, 0);                             // 只保留原图不透明的部分
      og.globalCompositeOperation = 'source-over';
      og.restore();
      // 2) 画到主画布(整体压扁 / 拉高)
      ctx.save(); ctx.translate(cx, cy); ctx.scale(s, sy); ctx.translate(-ccx, -ccy);
      ctx.shadowColor = 'rgba(80,40,60,0.25)'; ctx.shadowBlur = 18; ctx.shadowOffsetY = 14 / s;   // 地面投影
      ctx.drawImage(off, 0, 0);
      ctx.restore();
      // 3) 毛:沿轮廓朝外长,手指经过时跟着倒
      if (o.fur) drawFur(ctx, cx, cy, s, sy, ccx, ccy);
    }
    function drawFur(ctx, cx, cy, s, sy, ccx, ccy) {
      const M = o.fur.count || 90, L = o.fur.len || 22, col = o.fur.color || '#fff';
      if (!hairState) { hairState = []; for (let k = 0; k < M; k++) hairState.push({ a: k / M * TAU, bend: 0, bv: 0, jitter: (Math.random() - 0.5) * 0.5, len: L * (0.7 + Math.random() * 0.6) }); }
      const p = b.pointer;
      ctx.lineCap = 'round'; ctx.lineWidth = o.fur.width || 2.2; ctx.strokeStyle = col;
      for (const h of hairState) {
        const i = ((Math.round(h.a / TAU * N) % N) + N) % N;
        const rr = r[i] * 0.985;
        if (r0[i] <= 0) continue;
        const bx = cx + (ccx + Math.cos(h.a) * rr - ccx) * s, by = cy + (ccy + Math.sin(h.a) * rr - ccy) * sy;
        // 手指在毛附近滑过 → 毛往手指运动的方向倒
        const dx = p.x - bx, dy = p.y - by, dd = Math.hypot(dx, dy);
        if (p.down && dd < 70) { h.bv += (p.vx * 0.05 + (dx / (dd || 1)) * 1.2) * 0.3; h.bv += (p.vy * 0.05) * 0.1; }
        h.bv += -h.bend * 90 / 60; h.bv *= 0.86; h.bend += h.bv; h.bend = Math.max(-1.4, Math.min(1.4, h.bend));
        const dir = h.a + h.jitter + h.bend;
        const ex = bx + Math.cos(dir) * h.len * s, ey = by + Math.sin(dir) * h.len * sy;
        const mx = bx + Math.cos(dir + 0.35 * Math.sign(h.jitter)) * h.len * 0.55 * s, my = by + Math.sin(dir + 0.35 * Math.sign(h.jitter)) * h.len * 0.55 * sy;
        ctx.globalAlpha = 0.85; ctx.beginPath(); ctx.moveTo(bx, by); ctx.quadraticCurveTo(mx, my, ex, ey); ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }

    /* ---------- 事件绑定(坐标换算到画布内;画布在页面里有偏移) ---------- */
    const rel = e => { const rc = canvas.getBoundingClientRect(); return [e.clientX - rc.left, e.clientY - rc.top]; };
    canvas.addEventListener('pointerdown', e => { e.preventDefault(); canvas.setPointerCapture && canvas.setPointerCapture(e.pointerId); const [x, y] = rel(e); down(x, y); });
    canvas.addEventListener('pointermove', e => { const [x, y] = rel(e); if (b.pointer.down) move(x, y); else { const l = toLocal(x, y); b.pointer.inside = Math.hypot(l.x, l.y) < radiusAt(Math.atan2(l.y, l.x)) * 1.08; b.pointer.x = x; b.pointer.y = y; } });
    canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
    canvas.style.touchAction = 'none';

    b.place = place; b.update = update; b.draw = draw; b.deepest = deepest; b.setRest = setRest; b.toLocal = toLocal; b.radiusAt = radiusAt; b.hitAlpha = hitAlpha;
    b.restCenter = { x: sil.cx / sil.sc, y: sil.cy / sil.sc };
    return b;
  }

  /* 把一张图片等比放进 [w,h] 的盒子,返回缩放倍数 */
  function fit(img, w, h) {
    return { scale: Math.min(w / img.width, h / img.height) };
  }
  return { create, Sfx, fit };
})();
