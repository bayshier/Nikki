// ============================================================================
// mud.js —— 泥遮罩：一张 256² 的 LUMINANCE 贴图，按八面体映射记录每个方向的泥量
// CPU 擦除（水柱打中处清零）→ 每帧只上传变化的矩形区域 → shader 采样决定泥/粉皮肤
// ============================================================================
(function () {
  'use strict';
  var SIZE = 256;
  var GL = window.PWGL;

  function Mud() {
    this.size = SIZE;
    this.data = new Uint8Array(SIZE * SIZE);
    this.tex = null;
    this.dirty = { x0: SIZE, y0: SIZE, x1: -1, y1: -1 }; // 待上传区域
    this.total = 1;      // 初始泥像素数（用于算覆盖率）
    this.remaining = 0;  // 剩余泥像素数
    this.touchMask = null;   // 可达像素掩膜（calibrate 生成，rinse 用）
    this.alias = null;       // 不可达像素 → 最近可达像素（视觉连续用）
    this._e = [0, 0];
  }

  // 生成一层泥：低频决定厚薄分布，中频制造斑块边界，再用阈值切出“干净小岛”
  // 记账单位统一为「泥量」（Σ value/255），total / remaining 同口径，coverage 才准确
  Mud.prototype.generate = function (seed) {
    var d = this.data, i, j, sum = 0;
    var sx = seed * 13.7, sy = seed * 7.3, sz = seed * 3.1;
    for (j = 0; j < SIZE; j++) {
      for (i = 0; i < SIZE; i++) {
        var dec = GL.octaDecode(i / (SIZE - 1), j / (SIZE - 1));
        var x = dec[0], y = dec[1], z = dec[2];
        var n = GL.fbm3(x * 3.2 + sx, y * 3.2 + sy, z * 3.2 + sz);
        var m = GL.vnoise3(x * 7 + 31 + sx, y * 7 + sy, z * 7 + sz);
        // 初始整头都是泥：基线抬高，噪声只做厚薄变化，不露干净斑
        var v = 0.82 + (n - 0.5) * 1.1 + (m - 0.5) * 0.15;
        v = v < 0 ? 0 : (v > 1 ? 1 : v);
        d[j * SIZE + i] = Math.round(v * 255);
        sum += v;
      }
    }
    this.total = sum || 1;
    this.remaining = sum;
    this.touchMask = null;   // 新泥层：可达掩膜待 calibrate 重建
    this.alias = null;
    this.dirty = { x0: 0, y0: 0, x1: SIZE - 1, y1: SIZE - 1 };
    return this;
  };

  // 在方向 dir（单位向量）周围、角半径 ang（弧度）内擦泥
  Mud.prototype.wash = function (dir, ang, strength) {
    var cx = dir[0], cy = dir[1], cz = dir[2];
    var cosA = Math.cos(ang);
    // 该方向在贴图上的位置与近似像素半径（赤道附近补偿面积压缩）
    var e = GL.octaEncode(cx, cy, cz, this._e);
    var px = e[0] * (SIZE - 1), py = e[1] * (SIZE - 1);
    // 面积补偿：赤道(|z|≈0)方向每像素覆盖更多球面，需要更大的像素半径
    var lat = Math.abs(cz);
    var comp = 1.0 + 0.9 * (1 - lat) * (1 - lat);
    var rPx = Math.max(2, Math.round(ang * SIZE * 0.5 * comp));
    var x0 = Math.max(0, Math.floor(px - rPx)), x1 = Math.min(SIZE - 1, Math.ceil(px + rPx));
    var y0 = Math.max(0, Math.floor(py - rPx)), y1 = Math.min(SIZE - 1, Math.ceil(py + rPx));
    // 八面体折叠区（z<0）一个方向对应左右两个镜像像素：两处都要擦，否则永远留残泥
    var mX0 = x0, mX1 = x1, hasMirror = false;
    if (cz < 0) {
      var px2 = (1 - e[0]) * (SIZE - 1);
      var mx = Math.round(px2);
      mX0 = Math.max(0, Math.floor(mx - rPx));
      mX1 = Math.min(SIZE - 1, Math.ceil(mx + rPx));
      hasMirror = true;
    }
    var d = this.data, removed = 0, dec;
    var m = this.touchMask;   // 不可达像素（calibrate 填 255 的背景泥）不参与冲刷与记账
    var doPixel = function (i, j) {
      var idx = j * SIZE + i;
      if (m && !m[idx]) return;
      var cur = d[idx];
      if (cur === 0) return;
      dec = GL.octaDecode(i / (SIZE - 1), j / (SIZE - 1));
      var dot = dec[0] * cx + dec[1] * cy + dec[2] * cz;
      if (dot < cosA) return;
      // 距离衰减：中心擦得干净，边缘留一点残泥（形成自然的过渡边）。
      // 0.45 起步（原 0.35）：扫洗路径的缝隙像素两遍内基本擦净，避免「认真洗了却结算不了」
      var t = (dot - cosA) / (1 - cosA);          // 0 边缘 → 1 中心
      var cut = strength * (0.45 + 0.55 * t * t);
      var nb = cur - Math.round(255 * cut);
      if (nb < 0) nb = 0;
      if (nb !== cur) { d[idx] = nb; removed += cur - nb; }
    };
    for (var j = y0; j <= y1; j++) {
      for (var i = x0; i <= x1; i++) doPixel(i, j);
      if (hasMirror) for (var i2 = mX0; i2 <= mX1; i2++) doPixel(i2, j);
    }
    // 不可达像素跟随洗净：全图同步（极区像素可能不在擦除框内，按框同步会漏）。
    // 别名直达最近可达像素（BFS 保证），一次全图对齐 ~0.3ms
    if (removed > 0 && this.alias) this.syncAliases(0, 0, SIZE - 1, SIZE - 1);
    if (removed > 0) {
      if (mX0 < this.dirty.x0) this.dirty.x0 = mX0;
      if (y0 < this.dirty.y0) this.dirty.y0 = y0;
      if (x1 > this.dirty.x1) this.dirty.x1 = x1;
      if (mX1 > this.dirty.x1) this.dirty.x1 = mX1;
      if (y1 > this.dirty.y1) this.dirty.y1 = y1;
      this.remaining -= removed / 255;
    }
    return removed;
  };

  Mud.prototype.coverage = function () {
    var c = this.remaining / this.total;
    return c < 0 ? 0 : (c > 1 ? 1 : c);
  };

  // 最重残泥（可达像素的最大值 0-255）。总量 coverage 对小面积深色泥斑不敏感
  // （下巴/腋下一小块重泥只占总量零点几 percent），结算前必须用它把关：
  // 深色斑要玩家自己洗掉，薄膜才交给 rinse。
  Mud.prototype.worst = function () {
    var d = this.data, m = this.touchMask, w = 0;
    if (!m) { for (var i = 0; i < d.length; i++) if (d[i] > w) w = d[i]; return w; }
    for (var j = 0; j < d.length; j++) if (m[j] && d[j] > w) w = d[j];
    return w;
  };

  // 可达性标定：游戏开始前用「表面方向集」做标记洗，被碰到的像素记为可达；
  // 不可达像素（真猪凹处/凸包外方向）从 total 剔除。
  // 注意：标记半径必须明显小于 wash 的「全强度擦净半径」——wash 有边缘衰减
  // （0.35+0.65t²），边缘像素被碰到但洗不掉；若标定半径 ≥ wash 半径，
  // 这些洗不掉的像素会被误判为可达，结算永远到不了。
  Mud.prototype.calibrate = function (dirs) {
    var d = this.data, i, k;
    var touched = new Uint8Array(SIZE * SIZE);
    var ANG = 0.11;                                          // ≈ wash 全强度区
    var rPx = Math.max(1, Math.round(ANG * SIZE * 0.5));
    var cosA = Math.cos(ANG);
    for (k = 0; k < dirs.length; k++) {
      var cx = dirs[k][0], cy = dirs[k][1], cz = dirs[k][2];
      var e = GL.octaEncode(cx, cy, cz, this._e);
      var px = Math.round(e[0] * (SIZE - 1)), py = Math.round(e[1] * (SIZE - 1));
      var x0 = Math.max(0, px - rPx), x1 = Math.min(SIZE - 1, px + rPx);
      var y0 = Math.max(0, py - rPx), y1 = Math.min(SIZE - 1, py + rPx);
      var mX0 = -1, mX1 = -1;
      if (cz < 0) {
        var mx = Math.round((1 - e[0]) * (SIZE - 1));
        mX0 = Math.max(0, mx - rPx); mX1 = Math.min(SIZE - 1, mx + rPx);
      }
      for (var j = y0; j <= y1; j++) {
        for (var ii = x0; ii <= x1; ii++) {
          var dec = GL.octaDecode(ii / (SIZE - 1), j / (SIZE - 1));
          if (dec[0] * cx + dec[1] * cy + dec[2] * cz < cosA) continue;
          touched[j * SIZE + ii] = 1;
        }
        for (var i2 = mX0; i2 <= mX1; i2++) {
          var dec2 = GL.octaDecode(i2 / (SIZE - 1), j / (SIZE - 1));
          if (dec2[0] * cx + dec2[1] * cy + dec2[2] * cz < cosA) continue;
          touched[j * SIZE + i2] = 1;
        }
      }
    }
    // 不可达像素：不参与 coverage（total/remaining 只计可达像素），
    // 也不参与 worst 结算闸。视觉上用「别名」跟随最近可达像素（见下），
    // 既不会在开局露出白斑，也会随周围洗净而变干净，不会留下永久泥块。
    var sum = 0, unreachable = 0;
    for (i = 0; i < SIZE * SIZE; i++) {
      if (touched[i]) sum += d[i];
      else unreachable += d[i];
    }
    this.touchMask = touched;   // 留存：rinse 只冲可达像素
    this.total = sum / 255 || 1;
    this.remaining = sum / 255;
    // 别名表：每个不可达像素 → 最近可达像素（BFS 多源距离场）
    var alias = new Int32Array(SIZE * SIZE);
    var queue = new Int32Array(SIZE * SIZE);
    var qh = 0, qt = 0, p, pxc, pyc;
    for (i = 0; i < SIZE * SIZE; i++) {
      if (touched[i]) { alias[i] = i; queue[qt++] = i; } else alias[i] = -1;
    }
    while (qh < qt) {
      p = queue[qh++];
      pxc = p % SIZE; pyc = (p / SIZE) | 0;
      if (pxc > 0 && alias[p - 1] === -1) { alias[p - 1] = alias[p]; queue[qt++] = p - 1; }
      if (pxc < SIZE - 1 && alias[p + 1] === -1) { alias[p + 1] = alias[p]; queue[qt++] = p + 1; }
      if (pyc > 0 && alias[p - SIZE] === -1) { alias[p - SIZE] = alias[p]; queue[qt++] = p - SIZE; }
      if (pyc < SIZE - 1 && alias[p + SIZE] === -1) { alias[p + SIZE] = alias[p]; queue[qt++] = p + SIZE; }
    }
    this.alias = alias;
    // 初始同步：不可达像素取最近可达像素的值（开局视觉连续，无白斑无悬空泥）
    this.syncAliases(0, 0, SIZE - 1, SIZE - 1);
    this.dirty = { x0: 0, y0: 0, x1: SIZE - 1, y1: SIZE - 1 };
    return unreachable / 255;
  };

  // 不可达像素 = 最近可达像素的值（矩形区域内同步；洗擦后调用保证视觉连续）
  Mud.prototype.syncAliases = function (x0, y0, x1, y1) {
    if (!this.alias) return;
    var d = this.data, m = this.touchMask, al = this.alias;
    x0 = Math.max(0, x0); y0 = Math.max(0, y0);
    x1 = Math.min(SIZE - 1, x1); y1 = Math.min(SIZE - 1, y1);
    for (var j = y0; j <= y1; j++) {
      var row = j * SIZE;
      for (var i = x0; i <= x1; i++) {
        var idx = row + i;
        if (!m[idx] && al[idx] >= 0) d[idx] = d[al[idx]];
      }
    }
  };

  // 结算前的一次性冲净：可达像素残泥清零，不可达像素经别名跟随归零
  // （画面整体干净）。触发时机=双闸达标，此时薄泥膜与「洗得真干净」文案不符，冲掉它。
  Mud.prototype.rinse = function () {
    var d = this.data, m = this.touchMask;
    if (!m) return 0;
    var removed = 0;
    for (var i = 0; i < SIZE * SIZE; i++) {
      if (!m[i]) continue;
      removed += d[i];
      d[i] = 0;
    }
    this.syncAliases(0, 0, SIZE - 1, SIZE - 1);   // 不可达区跟随清零
    this.remaining = 0;
    this.dirty = { x0: 0, y0: 0, x1: SIZE - 1, y1: SIZE - 1 };
    return removed / 255;
  };

  // 创建/更新 GPU 纹理（仅上传脏矩形）
  Mud.prototype.upload = function (gl) {
    if (!this.tex) {
      this.tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, SIZE, SIZE, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, this.data);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this.dirty = { x0: SIZE, y0: SIZE, x1: -1, y1: -1 };
      return;
    }
    var dr = this.dirty;
    if (dr.x1 < 0) return;
    var w = dr.x1 - dr.x0 + 1, h = dr.y1 - dr.y0 + 1;
    // 提取子矩形
    var sub = new Uint8Array(w * h);
    for (var j = 0; j < h; j++) {
      sub.set(this.data.subarray((dr.y0 + j) * SIZE + dr.x0, (dr.y0 + j) * SIZE + dr.x0 + w), j * w);
    }
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, dr.x0, dr.y0, w, h, gl.LUMINANCE, gl.UNSIGNED_BYTE, sub);
    this.dirty = { x0: SIZE, y0: SIZE, x1: -1, y1: -1 };
  };

  Mud.prototype.dispose = function (gl) {
    if (this.tex) { gl.deleteTexture(this.tex); this.tex = null; }
  };

  window.PWMud = Mud;
})();
