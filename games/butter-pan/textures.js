// ============================================================================
// textures.js —— 程序化 CanvasTexture：瓷砖墙 / 木纹台面 / 锅底（颜色+粗糙度双图）
// 锅底画布与 coat 掩膜同分辨率（192²），像素一一对应；paint() 全量重绘双画布
// 可读性原则（洗猪沉淀）：未涂=亮银拉丝金属，已涂=深琥珀油膜，亮度+色相双对比；
// 粗糙度图让油膜出镜面高光（湿的感觉），倾斜锅子时高光随视角流动
// ============================================================================
(function () {
  'use strict';

  function makeCanvas(w, h) {
    var c = document.createElement('canvas');
    c.width = w; c.height = h;
    return c;
  }

  // 内嵌贴图（tex-data.js 提供 window.BP_TEX = { tiles: 瓷砖墙, wood: 木台面 }）。
  // 小工具规范禁止一切网络请求，图片只能 base64 内嵌。做法：先把程序化版本画好当兜底，
  // 图片解码完成后再整张盖到同一块画布上并 needsUpdate —— 纹理对象不变、材质不用重建，
  // 没提供图片时也零图片可跑。
  function overlayImage(canvas, tex, name) {
    var src = window.BP_TEX && window.BP_TEX[name];
    if (!src) return;
    var im = new Image();
    im.onload = function () {
      var c = canvas.getContext('2d');
      c.clearRect(0, 0, canvas.width, canvas.height);
      c.drawImage(im, 0, 0, canvas.width, canvas.height);
      tex.needsUpdate = true;
    };
    im.src = src;
  }

  // ---- 白色 Subway 瓷砖墙 ----------------------------------------------------
  function tileWall() {
    var c = makeCanvas(512, 512), ctx = c.getContext('2d');
    ctx.fillStyle = '#f4f2ee';
    ctx.fillRect(0, 0, 512, 512);
    var tw = 128, th = 64, gap = 5;
    for (var row = 0; row < 8; row++) {
      var off = (row % 2) * (tw / 2);
      for (var col = -1; col < 5; col++) {
        var x = col * tw + off + gap / 2, y = row * th + gap / 2;
        var v = 244 + Math.floor(Math.sin(row * 7.3 + col * 13.1) * 6);
        ctx.fillStyle = 'rgb(' + v + ',' + (v - 2) + ',' + (v - 6) + ')';
        ctx.fillRect(x, y, tw - gap, th - gap);
        ctx.fillStyle = 'rgba(120,120,118,0.18)';
        ctx.fillRect(x, y + th - gap - 3, tw - gap, 3);
        ctx.fillStyle = 'rgba(255,255,255,0.5)';
        ctx.fillRect(x, y, tw - gap, 2);
      }
    }
    var tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(5, 2.8);                 // 16×9 的墙,一块砖约 0.55 宽
    tex.encoding = THREE.sRGBEncoding;
    overlayImage(c, tex, 'tiles');
    return tex;
  }

  // ---- 木纹台面 ---------------------------------------------------------------
  function wood() {
    var c = makeCanvas(512, 512), ctx = c.getContext('2d');
    ctx.fillStyle = '#c98a3e';
    ctx.fillRect(0, 0, 512, 512);
    for (var p = 0; p < 6; p++) {
      var y0 = p * 86;
      var tone = 196 + Math.floor(Math.sin(p * 5.1) * 14);
      ctx.fillStyle = 'rgb(' + tone + ',' + Math.floor(tone * 0.62) + ',' + Math.floor(tone * 0.3) + ')';
      ctx.fillRect(0, y0, 512, 82);
      ctx.fillStyle = 'rgba(90,50,15,0.5)';
      ctx.fillRect(0, y0 + 82, 512, 4);
      for (var g = 0; g < 26; g++) {
        var gy = y0 + Math.random() * 78;
        ctx.strokeStyle = 'rgba(120,70,25,' + (0.06 + Math.random() * 0.1) + ')';
        ctx.lineWidth = 1 + Math.random() * 1.6;
        ctx.beginPath();
        ctx.moveTo(0, gy);
        for (var x = 0; x <= 512; x += 64) {
          ctx.lineTo(x, gy + Math.sin(x * 0.02 + g) * 3);
        }
        ctx.stroke();
      }
    }
    var tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(2, 2);
    tex.encoding = THREE.sRGBEncoding;
    overlayImage(c, tex, 'wood');
    return tex;
  }

  function hash1(n) {
    var h = Math.sin(n * 12.9898) * 43758.5453;
    return h - Math.floor(h);
  }

  // ---- 锅底画布：颜色图 + 粗糙度图（GL 灰度） ---------------------------------
  // 未涂：深色不粘锅底（L≈56，冷调细条纹）—— 深底才衬得出金黄的油
  // 已涂：金黄油膜（薄处琥珀 → 厚处亮金），像融化的黄油轨迹
  // 粗糙度：未涂 0.62（半哑光不粘层）→ 已涂 0.16（油亮镜面）；锅倾斜时油膜高光流动
  // hint=true：未涂像素警示红
  function panFloor(coat) {
    var RES = coat.res;
    var cc = makeCanvas(RES, RES), cctx = cc.getContext('2d');
    var rc = makeCanvas(RES, RES), rctx = rc.getContext('2d');
    var cimg = cctx.createImageData(RES, RES);
    var rimg = rctx.createImageData(RES, RES);
    var cd = cimg.data, rd = rimg.data;
    // 预计算每像素到轮廓的距离（8 级 BFS，做内圈阴影）
    var dist = new Uint8Array(RES * RES);
    var i, j;
    for (i = 0; i < RES * RES; i++) dist[i] = coat.inside[i] ? 255 : 0;
    for (var it = 0; it < 8; it++) {
      for (j = 0; j < RES; j++) {
        for (i = 0; i < RES; i++) {
          var idx = j * RES + i;
          if (dist[idx] !== 255) continue;
          var near = 255;
          if (i > 0 && dist[idx - 1] === it) near = it;
          if (i < RES - 1 && dist[idx + 1] === it) near = it;
          if (j > 0 && dist[idx - RES] === it) near = it;
          if (j < RES - 1 && dist[idx + RES] === it) near = it;
          if (near === it) dist[idx] = it + 1;
        }
      }
    }
    var outC = [0, 0, 0];
    function px(idx, oC, oR, hintMode) {
      var v = coat.data[idx] / 255;
      var t = v * v * (3 - 2 * v);
      var dg = dist[idx];
      var edge = dg <= 8 ? (dg - 1) / 7 : 1;     // 0 贴边 → 1 内部
      var n = hash1(idx);
      var n2 = hash1(idx * 1.7 + 13.7);
      // 拉丝条纹（沿 x 方向细纹理）
      var streak = Math.sin(idx % RES * 0.9 + n2 * 40) * 4;
      // 未涂基底：深色不粘锅底（炭灰带一点冷调），贴边一圈更暗（内壁阴影）。
      // 以前是亮灰铝底(108)，和琥珀色油迹亮度太接近,一眼看不出哪涂了哪没涂
      var b0 = 56 + n * 7 + streak * 0.8 - (1 - edge) * 22;
      var br = b0, bg = b0 + 2, bb = b0 + 6;
      // 已涂油膜：薄处琥珀(边缘) → 厚处金黄(核心),在深锅底上像融化的黄油轨迹。
      // 颜色故意写得偏深偏饱和:渲染走 ACES 色调映射,太亮的黄会被冲成奶油白
      var er = 214 - (1 - edge) * 26, eg = 128 - (1 - edge) * 20, eb = 36 - (1 - edge) * 10;
      var cr = 246 + n * 3, cg = 170 - n * 10, cb = 46 - n * 6;
      // 新鲜层：刚涂上的油更亮更黄（像刚融化的热油），随 diffuse 衰减「渐干」
      var fr = coat.fresh ? coat.fresh[idx] / 255 : 0;
      if (fr > 0) {
        er += (255 - er) * fr * 0.5; eg += (196 - eg) * fr * 0.5; eb += (80 - eb) * fr * 0.5;
        cr += (255 - cr) * fr * 0.5; cg += (206 - cg) * fr * 0.5; cb += (84 - cb) * fr * 0.5;
      }
      var r = br + (er + (cr - er) * t - br) * t;
      var g = bg + (eg + (cg - eg) * t - bg) * t;
      var b = bb + (eb + (cb - eb) * t - bb) * t;
      var unpainted = coat.inside[idx] && coat.data[idx] < 120;
      if (hintMode && unpainted) { r = 235 + n * 18; g = 72 + n * 14; b = 58; }
      oC[0] = Math.round(r); oC[1] = Math.round(g); oC[2] = Math.round(b);
      // 粗糙度：不粘锅半哑光 158 → 油亮 42；新鲜油更镜面（湿亮）
      oR[0] = Math.round(158 - 116 * t - fr * 30 + n * 10);
    }
    var outR = [0];
    function paint() {
      var hint = !!obj.hint;
      for (var k = 0; k < RES * RES; k++) {
        px(k, outC, outR, hint);
        var o = k * 4;
        cd[o] = outC[0]; cd[o + 1] = outC[1]; cd[o + 2] = outC[2]; cd[o + 3] = 255;
        rd[o] = outR[0]; rd[o + 1] = outR[0]; rd[o + 2] = outR[0]; rd[o + 3] = 255;
      }
      cctx.putImageData(cimg, 0, 0);
      rctx.putImageData(rimg, 0, 0);
      tex.needsUpdate = true;
      rtex.needsUpdate = true;
    }
    var tex = new THREE.CanvasTexture(cc);
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.encoding = THREE.sRGBEncoding;
    var rtex = new THREE.CanvasTexture(rc);
    rtex.minFilter = THREE.LinearFilter;
    rtex.magFilter = THREE.LinearFilter;
    var obj = { canvas: cc, tex: tex, roughCanvas: rc, roughTex: rtex, paint: paint, hint: false };
    paint();
    return obj;
  }

  window.BPTextures = { tileWall: tileWall, wood: wood, panFloor: panFloor };
})();
