// ============================================================================
// gl.js —— 裸 WebGL 1 迷你工具层（零依赖，ES2017；矩阵为列主序）
// ============================================================================
(function () {
  'use strict';
  var GL = {};

  function compile(gl, type, src) {
    var sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      var log = gl.getShaderInfoLog(sh);
      gl.deleteShader(sh);
      throw new Error('shader compile failed: ' + log);
    }
    return sh;
  }

  // 编译 + 链接，失败抛错（由调用方进入降级界面）
  GL.program = function (gl, vsSrc, fsSrc) {
    var p = gl.createProgram();
    gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vsSrc));
    gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fsSrc));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      throw new Error('program link failed: ' + gl.getProgramInfoLog(p));
    }
    return p;
  };

  // 一次性收集 attribute / uniform 位置，避免每帧查询
  GL.reflect = function (gl, prog) {
    var r = { attribs: {}, uniforms: {} };
    var n = gl.getProgramParameter(prog, gl.ACTIVE_ATTRIBUTES);
    for (var i = 0; i < n; i++) {
      var a = gl.getActiveAttrib(prog, i);
      r.attribs[a.name] = gl.getAttribLocation(prog, a.name);
    }
    n = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS);
    for (var j = 0; j < n; j++) {
      var u = gl.getActiveUniform(prog, j).name.replace(/\[0\]$/, '');
      r.uniforms[u] = gl.getUniformLocation(prog, u);
    }
    return r;
  };

  // ---- 4x4 矩阵 -------------------------------------------------------------
  var M4 = GL.m4 = {};

  M4.identity = function (o) {
    o = o || new Float32Array(16);
    o.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    return o;
  };

  var _t = new Float32Array(16); // multiply 的暂存，支持 out 与入参重叠

  // out = a * b
  M4.multiply = function (out, a, b) {
    for (var c = 0; c < 4; c++) {
      var k = c * 4, b0 = b[k], b1 = b[k + 1], b2 = b[k + 2], b3 = b[k + 3];
      _t[k]     = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
      _t[k + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
      _t[k + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
      _t[k + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
    }
    out.set(_t);
    return out;
  };

  M4.perspective = function (o, fovy, aspect, near, far) {
    var f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
    o[0] = f / aspect; o[1] = 0;  o[2] = 0;                  o[3] = 0;
    o[4] = 0;          o[5] = f;  o[6] = 0;                  o[7] = 0;
    o[8] = 0;          o[9] = 0;  o[10] = (far + near) * nf; o[11] = -1;
    o[12] = 0;         o[13] = 0; o[14] = 2 * far * near * nf; o[15] = 0;
    return o;
  };

  M4.lookAt = function (o, eye, c, up) {
    var zx = eye[0] - c[0], zy = eye[1] - c[1], zz = eye[2] - c[2];
    var len = Math.sqrt(zx * zx + zy * zy + zz * zz) || 1;
    zx /= len; zy /= len; zz /= len;
    var xx = up[1] * zz - up[2] * zy, xy = up[2] * zx - up[0] * zz, xz = up[0] * zy - up[1] * zx;
    len = Math.sqrt(xx * xx + xy * xy + xz * xz) || 1;
    xx /= len; xy /= len; xz /= len;
    var yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
    o[0] = xx; o[1] = yx; o[2] = zx; o[3] = 0;
    o[4] = xy; o[5] = yy; o[6] = zy; o[7] = 0;
    o[8] = xz; o[9] = yz; o[10] = zz; o[11] = 0;
    o[12] = -(xx * eye[0] + xy * eye[1] + xz * eye[2]);
    o[13] = -(yx * eye[0] + yy * eye[1] + yz * eye[2]);
    o[14] = -(zx * eye[0] + zy * eye[1] + zz * eye[2]);
    o[15] = 1;
    return o;
  };

  M4.rotationY = function (o, rad) {
    o = o || new Float32Array(16);
    var c = Math.cos(rad), s = Math.sin(rad);
    o[0] = c; o[1] = 0; o[2] = -s; o[3] = 0;
    o[4] = 0; o[5] = 1; o[6] = 0;  o[7] = 0;
    o[8] = s; o[9] = 0; o[10] = c; o[11] = 0;
    o[12] = 0; o[13] = 0; o[14] = 0; o[15] = 1;
    return o;
  };

  M4.rotationX = function (o, rad) {
    o = o || new Float32Array(16);
    var c = Math.cos(rad), s = Math.sin(rad);
    o[0] = 1; o[1] = 0; o[2] = 0;  o[3] = 0;
    o[4] = 0; o[5] = c; o[6] = s;  o[7] = 0;
    o[8] = 0; o[9] = -s; o[10] = c; o[11] = 0;
    o[12] = 0; o[13] = 0; o[14] = 0; o[15] = 1;
    return o;
  };

  // 纯旋转矩阵的逆 = 左上 3x3 转置（CPU 侧拾取用）
  M4.transposeRot = function (o, m) {
    o[0] = m[0]; o[1] = m[4]; o[2] = m[8];   o[3] = 0;
    o[4] = m[1]; o[5] = m[5]; o[6] = m[9];   o[7] = 0;
    o[8] = m[2]; o[9] = m[6]; o[10] = m[10]; o[11] = 0;
    o[12] = 0;   o[13] = 0;   o[14] = 0;     o[15] = 1;
    return o;
  };

  // 透视除法后的点变换
  M4.transformPoint = function (m, x, y, z, out) {
    out = out || [0, 0, 0];
    var w = m[3] * x + m[7] * y + m[11] * z + m[15];
    out[0] = (m[0] * x + m[4] * y + m[8] * z + m[12]) / w;
    out[1] = (m[1] * x + m[5] * y + m[9] * z + m[13]) / w;
    out[2] = (m[2] * x + m[6] * y + m[10] * z + m[14]) / w;
    return out;
  };

  // ---- 八面体映射：单位方向 ↔ [0,1]^2（泥遮罩的贴图坐标） --------------------
  // 选它而非经纬度：无极点奇点、方形贴图利用率 100%、接缝只有 z<0 的对角线
  GL.octaEncode = function (x, y, z, out) {
    var s = 1 / (Math.abs(x) + Math.abs(y) + Math.abs(z));
    var u, v;
    if (z < 0) {
      u = (1 - Math.abs(y * s)) * (x < 0 ? -1 : 1);
      v = (1 - Math.abs(x * s)) * (y < 0 ? -1 : 1);
    } else { u = x * s; v = y * s; }
    out[0] = (u + 1) * 0.5; out[1] = (v + 1) * 0.5;
    return out;
  };
  GL.octaDecode = function (u, v, out) {
    out = out || [0, 0, 0];
    var x = u * 2 - 1, y = v * 2 - 1, z;
    if (Math.abs(x) + Math.abs(y) > 1) {
      var ox = x, oy = y;
      x = (1 - Math.abs(oy)) * (ox < 0 ? -1 : 1);
      y = (1 - Math.abs(ox)) * (oy < 0 ? -1 : 1);
      z = 1 - Math.abs(ox) - Math.abs(oy);
    } else z = 1 - Math.abs(x) - Math.abs(y);
    var l = Math.sqrt(x * x + y * y + z * z) || 1;
    out[0] = x / l; out[1] = y / l; out[2] = z / l;
    return out;
  };

  // 3D 值噪声（纯 JS，用于生成泥斑）。hash 基于 sin 的伪随机，视觉用途足够
  GL.hash3 = function (x, y, z) {
    var h = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453;
    return h - Math.floor(h);
  };
  GL.vnoise3 = function (x, y, z) {
    var xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
    var xf = x - xi, yf = y - yi, zf = z - zi;
    var u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf), w = zf * zf * (3 - 2 * zf);
    function h(a, b, c) { return GL.hash3(a, b, c); }
    var n000 = h(xi, yi, zi),     n100 = h(xi + 1, yi, zi);
    var n010 = h(xi, yi + 1, zi), n110 = h(xi + 1, yi + 1, zi);
    var n001 = h(xi, yi, zi + 1), n101 = h(xi + 1, yi, zi + 1);
    var n011 = h(xi, yi + 1, zi + 1), n111 = h(xi + 1, yi + 1, zi + 1);
    var nx00 = n000 + (n100 - n000) * u, nx10 = n010 + (n110 - n010) * u;
    var nx01 = n001 + (n101 - n001) * u, nx11 = n011 + (n111 - n011) * u;
    var nxy0 = nx00 + (nx10 - nx00) * v, nxy1 = nx01 + (nx11 - nx01) * v;
    return nxy0 + (nxy1 - nxy0) * w;
  };
  // 分形噪声（3 个八度）
  GL.fbm3 = function (x, y, z) {
    return GL.vnoise3(x, y, z) * 0.55 +
           GL.vnoise3(x * 2.1 + 5.2, y * 2.1 + 1.3, z * 2.1 + 7.7) * 0.3 +
           GL.vnoise3(x * 4.3 + 11.1, y * 4.3 + 3.4, z * 4.3 + 2.9) * 0.15;
  };

  window.PWGL = GL;
})();
