/* ============================================================
   Nikki · chill.js ——「解压撸撸」系列的页面胶水
   画布自适应(DPR + 撑满 HUD 以下的剩余高度)、图片加载(没图时用代码画的兜底 blob,
   引擎照样能跑)、HUD 小工具、toast、以及合集公共层(最佳成绩 / 每日挑战 / 金币)的统一接法。
   ============================================================ */
const Chill = (() => {
  /* 画布:宽度撑满(≤520),高度 = 视口剩下的部分;窗口变化时重算 */
  function canvas(cv, opt = {}) {
    const ctx = cv.getContext('2d');
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const st = { W: 0, H: 0, ctx, dpr };
    function resize() {
      const top = cv.getBoundingClientRect().top;
      const W = Math.max(240, Math.min(window.innerWidth - 32, opt.maxW || 520));
      const H = Math.max(240, Math.min(window.innerHeight - top - (opt.reserve || 64), opt.maxH || 760));
      st.W = W; st.H = H;
      cv.style.width = W + 'px'; cv.style.height = H + 'px';
      cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (st.onResize) st.onResize(W, H);
    }
    window.addEventListener('resize', () => { const w0 = st.W, h0 = st.H; resize(); if (st.W === w0 && st.H === h0) return; });
    st.resize = resize;
    resize(); requestAnimationFrame(resize);                 // 先量一次,布局稳定后再量一次(字体加载会改高度)
    // 后台标签 rAF 不跑、字体晚到、软体引擎把画布包进容器 —— 这些都会改尺寸,再盯两处
    window.addEventListener('load', resize);
    if (window.ResizeObserver) new ResizeObserver(() => resize()).observe(document.body);
    return st;
  }
  /* 图片:成功就返回 Image;失败(文件缺)就画一个椭圆 blob 当主体,游戏照样能玩 */
  function loadImage(src, fallback) {
    return new Promise(resolve => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = () => {
        const c = document.createElement('canvas'); c.width = c.height = 256;
        const g = c.getContext('2d');
        if (fallback) fallback(g); else {
          g.fillStyle = '#fff'; g.strokeStyle = '#3b2a33'; g.lineWidth = 8;
          g.beginPath(); g.ellipse(128, 140, 100, 80, 0, 0, 7); g.fill(); g.stroke();
          g.fillStyle = '#3b2a33'; g.beginPath(); g.arc(98, 128, 9, 0, 7); g.arc(158, 128, 9, 0, 7); g.fill();
        }
        const im2 = new Image(); im2.onload = () => resolve(im2); im2.src = c.toDataURL();
      };
      im.src = src;
    });
  }
  const $ = id => document.getElementById(id);
  function toast(text, ms = 1200) {
    let el = $('toast');
    if (!el) { el = document.createElement('div'); el.id = 'toast'; el.className = 'toast'; document.body.appendChild(el); }
    el.textContent = text; el.classList.add('show');
    clearTimeout(el._t); el._t = setTimeout(() => el.classList.remove('show'), ms);
  }
  function meter(el, frac) { if (el) el.style.width = Math.round(Math.max(0, Math.min(1, frac)) * 100) + '%'; }
  /* 合集公共层:独立运行(没有 common.js)时 Nikki 不存在,静默跳过 */
  const has = typeof Nikki !== 'undefined';
  function best(key, def) { return has ? Nikki.jget(key, def) : def; }
  function setBest(key, v) { if (has) Nikki.jset(key, v); }
  function daily(id, metrics) { try { return has ? Nikki.Daily.report(id, metrics) : null; } catch (e) { return null; } }
  function coins(n) { try { return has ? Nikki.Wallet.add(n) : n; } catch (e) { return n; } }
  function hitStop(n) { try { if (has) Nikki.Feel.hitStop(n); } catch (e) {} }
  function shake(v) { try { if (has) Nikki.Feel.shake(v); } catch (e) {} }
  function offset(x, y) { try { return has ? Nikki.Feel.offset(x, y) : [0, 0]; } catch (e) { return [0, 0]; } }
  /* 固定步长:合集的 Feel.play 不给 update 传 dt(约定 update 里写每 tick 常量),
     软体物理需要秒,这里统一喂 1/60 —— 高刷屏也不会加速 */
  function play(update, draw) {
    const DT = 1 / 60;
    // 测试钩子:后台标签 rAF 被节流时,测试脚本用 __chill.step(n) 手动推 n 帧(逻辑 + 渲染)
    window.__chill = { step(n = 1) { for (let i = 0; i < n; i++) { update(DT); } draw(); } };
    if (has) Nikki.Feel.play(() => update(DT), draw);
    else { let last = performance.now(); const loop = t => { const dt = Math.min(0.05, (t - last) / 1000) || DT; last = t; update(dt); draw(); requestAnimationFrame(loop); }; requestAnimationFrame(loop); }
  }
  /* 粒子:飘字 / 爱心 / 闪光,各游戏共用 */
  function particles() {
    const list = [];
    return {
      add(x, y, text, color) { list.push({ x, y, text, color: color || '#ff4d88', t: 0, vx: (Math.random() - .5) * 40, vy: -60 - Math.random() * 40, r: Math.random() * 6 }); },
      update(dt) { for (let i = list.length - 1; i >= 0; i--) { const p = list[i]; p.t += dt; p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 30 * dt; if (p.t > 1.1) list.splice(i, 1); } },
      draw(ctx) {
        for (const p of list) {
          const a = 1 - p.t / 1.1; ctx.save(); ctx.globalAlpha = a; ctx.translate(p.x, p.y); ctx.rotate(p.r * p.t * 3);
          ctx.font = '800 22px Nunito, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.strokeText(p.text, 0, 0); ctx.fillStyle = p.color; ctx.fillText(p.text, 0, 0);
          ctx.restore();
        }
      },
      get n() { return list.length; }
    };
  }
  /* 背景:有图就 cover-fit 铺满(整张,居中),没图走 fallback 画法。返回一个 draw(ctx, W, H) */
  function background(src, fallback) {
    const st = { img: null, ready: false };
    const im = new Image(); im.onload = () => { st.img = im; st.ready = true; }; im.onerror = () => {}; im.src = src;
    return (ctx, W, H) => {
      if (st.ready) { const k = Math.max((W + 28) / st.img.width, (H + 28) / st.img.height); const iw = st.img.width * k, ih = st.img.height * k; ctx.drawImage(st.img, (W - iw) / 2, (H - ih) / 2, iw, ih); }
      else fallback(ctx, W, H);
    };
  }
  return { canvas, loadImage, toast, meter, best, setBest, daily, coins, hitStop, shake, offset, play, particles, background, $, has };
})();
