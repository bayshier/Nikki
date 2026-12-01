// ============================================================================
// coat.js —— 锅底涂抹掩膜：一张 RES² 的 Uint8「已涂」图（0 未涂 / 255 已涂）
// 黄油块滑动时按速度间隔盖章（soft stamp，边缘半透明过渡），coverage 达标过关
// 形状坐标 → 掩膜像素：掩膜覆盖形状 bounds.half*2 见方，z = -y 翻转与三维对齐
// ============================================================================
(function () {
  'use strict';
  var RES = 192;

  function Coat(shape) {
    this.shape = shape;
    this.res = RES;
    this.data = new Uint8Array(RES * RES);
    // 光栅化形状掩膜：只在内壁轮廓内的像素才参与记账与判定
    this.inside = new Uint8Array(RES * RES);
    var b = shape.bounds;
    var total = 0;
    for (var j = 0; j < RES; j++) {
      for (var i = 0; i < RES; i++) {
        var sx = (i / (RES - 1) - 0.5) * 2 * b.half;
        var sy = (0.5 - j / (RES - 1)) * 2 * b.half;
        if (window.BPShapes.pinPoly(shape.pts, sx, sy)) { this.inside[j * RES + i] = 1; total++; }
      }
    }
    // 贴边 1px 膨胀：多边形边缘外半像素的 texel 若不算 inside，油膜永远铺不到
    // 锅壁根部，沿壁留一圈亮色细缝；膨胀让最外圈 texel 可涂（画到锅壁根）。
    // 必须按"膨胀前的快照"判邻居:以前边扫边改同一个数组,刚加进来的像素立刻成了
    // 后一个像素的邻居,膨胀沿每一行一路级联到画布边缘 —— 圆锅的四个方块角全被算成
    // "锅内",多出 7000 多个永远涂不到的像素,覆盖率上限 85%,永远过不了 90% 的判定线
    var base = this.inside.slice();
    for (j = 0; j < RES; j++) {
      for (i = 0; i < RES; i++) {
        var idx = j * RES + i;
        if (base[idx]) continue;
        var near = (i > 0 && base[idx - 1]) || (i < RES - 1 && base[idx + 1]) ||
                   (j > 0 && base[idx - RES]) || (j < RES - 1 && base[idx + RES]);
        if (near) { this.inside[idx] = 1; total++; }
      }
    }
    this.total = total || 1;
    // 新鲜层：刚盖章/渗出的像素短时高亮（更亮更泽），随 diffuse 衰减 → 油迹「渐干」观感
    this.fresh = new Uint8Array(RES * RES);
    this.freshCount = 0;
    this.cov = 0;            // 已涂像素数（≥ COV_AT 记满格）
    this.dirty = { x0: RES, y0: RES, x1: -1, y1: -1 };
  }

  // 形状坐标 → 掩膜下标（out[0]=i, out[1]=j）；超出画布返回 -1
  Coat.prototype.indexOf = function (sx, sy, out) {    var b = this.shape.bounds;
    var u = sx / (2 * b.half) + 0.5;
    var v = 0.5 - sy / (2 * b.half);
    var i = Math.round(u * (RES - 1)), j = Math.round(v * (RES - 1));
    if (i < 0 || i > RES - 1 || j < 0 || j > RES - 1) { out[0] = -1; return out; }
    out[0] = i; out[1] = j;
    return out;
  };

  // 在形状坐标 (sx, sy) 盖一个软章：半径 rPx 像素，中心满强度向外衰减
  // 返回本次新增的已涂量（像素当量）；coverage 由 recount() 每帧统一重算
  Coat.prototype.stamp = function (sx, sy, rPx) {
    var b = this.shape.bounds;
    var u = sx / (2 * b.half) + 0.5;
    var v = 0.5 - sy / (2 * b.half);
    var px = u * (RES - 1), py = v * (RES - 1);
    var x0 = Math.max(0, Math.floor(px - rPx)), x1 = Math.min(RES - 1, Math.ceil(px + rPx));
    var y0 = Math.max(0, Math.floor(py - rPx)), y1 = Math.min(RES - 1, Math.ceil(py + rPx));
    var d = this.data, added = 0;
    for (var j = y0; j <= y1; j++) {
      for (var i = x0; i <= x1; i++) {
        var idx = j * RES + i;
        if (!this.inside[idx]) continue;
        var dx = i - px, dy = j - py;
        var dist = Math.sqrt(dx * dx + dy * dy);
        if (dist > rPx) continue;
        // 软边：中心 1，只在最外 25% 半径快速衰减（黄油过处基本涂实，缝隙少）
        var q = dist / rPx;
        var nv = Math.max(d[idx], q < 0.75 ? 255 : Math.round(255 * (1 - (q - 0.75) * 4 * (q - 0.75) * 4)));
        if (nv !== d[idx]) { added += nv - d[idx]; d[idx] = nv; }
        if (this.fresh[idx] === 0) this.freshCount++;
        this.fresh[idx] = 255;
        if (i < this.dirty.x0) this.dirty.x0 = i;
        if (j < this.dirty.y0) this.dirty.y0 = j;
        if (i > this.dirty.x1) this.dirty.x1 = i;
        if (j > this.dirty.y1) this.dirty.y1 = j;
      }
    }
    return added;
  };

  // 全量重算 coverage（≥120 记为已涂：章软边摸过就算，膜薄厚只影响观感）。
  // 阈值 200 会让锅最外圈 4% 环带永远涂不满（黄油中心到不了几何轮廓）。192² 每帧一次很便宜
  Coat.prototype.recount = function () {
    var d = this.data, c = 0;
    for (var k = 0; k < d.length; k++) if (this.inside[k] && d[k] >= 120) c++;
    this.cov = c;
  };

  Coat.prototype.coverage = function () {
    return this.cov / this.total;
  };

  // 未涂像素：把「内壁内但未涂」的像素位置倒出来（剩量提示用，最多 maxN 个）
  // 返回形状坐标 [[sx,sy],...]，按与 (refX,refY) 的距离排序可选
  Coat.prototype.uncoated = function (maxN) {
    var out = [];
    var b = this.shape.bounds;
    for (var j = 0; j < RES; j++) {
      for (var i = 0; i < RES; i++) {
        var idx = j * RES + i;
        if (this.inside[idx] && this.data[idx] < 120) {
          out.push([(i / (RES - 1) - 0.5) * 2 * b.half, (0.5 - j / (RES - 1)) * 2 * b.half]);
          if (out.length >= maxN) return out;
        }
      }
    }
    return out;
  };

  // 融化扩散：油膜从厚处向未涂邻居渗透（每 0.4s 调一次；缝隙自愈，符合「融化流淌」）
  // 同时衰减新鲜层（-36/次 ≈ 2.8s 渐干）
  Coat.prototype.diffuse = function () {
    var d = this.data, ins = this.inside, n = RES * RES;
    var fr = this.fresh;
    for (var f = 0; f < n; f++) {
      if (fr[f] === 0) continue;
      fr[f] = fr[f] > 36 ? fr[f] - 36 : 0;
      if (fr[f] === 0) this.freshCount--;
    }
    var add = [];
    for (var k = 0; k < n; k++) {
      if (!ins[k] || d[k] < 200) continue;
      var i = k % RES, j = (k / RES) | 0;
      // 四邻居中未涂(<120)的内壁像素记录待渗
      if (i > 0 && ins[k - 1] && d[k - 1] < 120) add.push(k - 1, 90);
      if (i < RES - 1 && ins[k + 1] && d[k + 1] < 120) add.push(k + 1, 90);
      if (j > 0 && ins[k - RES] && d[k - RES] < 120) add.push(k - RES, 90);
      if (j < RES - 1 && ins[k + RES] && d[k + RES] < 120) add.push(k + RES, 90);
    }
    for (var a = 0; a < add.length; a += 2) {
      var idx = add[a];
      if (d[idx] < 120) {
        d[idx] = Math.min(255, 90 + Math.max(d[idx], 60));
        if (d[idx] >= 120) this.cov++;
        if (fr[idx] === 0) this.freshCount++;
        fr[idx] = Math.max(fr[idx], 150);      // 渗出的油也新鲜
      }
      if (idx < this.dirty.x0) this.dirty.x0 = idx % RES;
      if (idx > this.dirty.x1) this.dirty.x1 = idx % RES;
      var jj = (idx / RES) | 0;
      if (jj < this.dirty.y0) this.dirty.y0 = jj;
      if (jj > this.dirty.y1) this.dirty.y1 = jj;
    }
  };

  Coat.prototype.reset = function () {
    this.data.fill(0);
    this.fresh.fill(0);
    this.freshCount = 0;
    this.cov = 0;
    this.dirty = { x0: RES, y0: RES, x1: -1, y1: -1 };
  };

  window.BPCoat = Coat;
  window.BPCoat.RES = RES;
})();
