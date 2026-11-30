// ============================================================================
// pig.js —— 程序化小猪 v3（写实比例：长桶身、前伸长吻、半立尖耳、细长腿、小眼）
// 约定：猪身轴向 = X（+X 为头），Y 向上，Z 为左右；单位约等于米
// 腿融入身体表面（shape 函数向下延伸），无接缝；
// 眼睛/鼻孔为独立深色部件：build() 返回锚点 features，由 app.js 渲染（不沾泥）
// ============================================================================
(function () {
  'use strict';

  var clamp = function (v, a, b) { return v < a ? a : (v > b ? b : v); };
  var smooth = function (a, b, x) {
    var t = clamp((x - a) / (b - a), 0, 1);
    return t * t * (3 - 2 * t);
  };

  // 身体半径轮廓：x ∈ [-1, 1]，-1 臀 → +1 额头（写实：身长/身高 ≈ 1.8，头窄于身）
  function bodyRadius(x) {
    var r = 0.97;
    r *= 1 - 0.30 * (1 - smooth(-1.0, -0.6, x));  // 臀部收圆
    r *= 1 - 0.14 * smooth(0.45, 0.68, x);        // 肩→头 收窄（显出头部）
    r *= 1 - 0.38 * smooth(0.82, 1.0, x);         // 额头收到吻根
    var cr = (x - 0.40) / 0.11;                   // 颈褶：肩头交界一道浅压痕
    r *= 1 - 0.045 * Math.exp(-cr * cr);
    return r;
  }

  // 四条腿（单位球参数空间位置）：前腿靠肩、后腿靠臀，窄踏步
  var LEGS = [
    { x: 0.40, z: 0.58 }, { x: 0.40, z: -0.58 },
    { x: -0.48, z: 0.58 }, { x: -0.48, z: -0.58 }
  ];

  // 经纬度网格生成器。shape(sx, sy, sz) 输入单位球坐标，返回局部坐标
  function lathe(segU, segV, shape) {
    var pos = [], idx = [];
    var i, j, p;
    for (i = 0; i <= segU; i++) {
      var u = i / segU, phi = u * Math.PI, sx = Math.cos(phi), sr = Math.sin(phi);
      for (j = 0; j <= segV; j++) {
        var v = j / segV, th = v * 2 * Math.PI;
        p = shape(sx, sr * Math.cos(th), sr * Math.sin(th));
        pos.push(p[0], p[1], p[2]);
      }
    }
    var row = segV + 1;
    for (i = 0; i < segU; i++) for (j = 0; j < segV; j++) {
      var a = i * row + j, b = a + row, c = b + 1, d = a + 1;
      idx.push(a, b, d, b, c, d);
    }
    return { pos: pos, idx: idx };
  }

  // 按三角形累加面积加权法线；零向量回退为「从中心 c 指向顶点」
  function computeNormals(pos, idx, c) {
    var n = pos.length / 3;
    var nrm = new Float32Array(n * 3);
    for (var t = 0; t < idx.length; t += 3) {
      var a = idx[t] * 3, b = idx[t + 1] * 3, c2 = idx[t + 2] * 3;
      var abx = pos[b] - pos[a], aby = pos[b + 1] - pos[a + 1], abz = pos[b + 2] - pos[a + 2];
      var acx = pos[c2] - pos[a], acy = pos[c2 + 1] - pos[a + 1], acz = pos[c2 + 2] - pos[a + 2];
      var nx = aby * acz - abz * acy, ny = abz * acx - abx * acz, nz = abx * acy - aby * acx;
      nrm[a] += nx; nrm[a + 1] += ny; nrm[a + 2] += nz;
      nrm[b] += nx; nrm[b + 1] += ny; nrm[b + 2] += nz;
      nrm[c2] += nx; nrm[c2 + 1] += ny; nrm[c2 + 2] += nz;
    }
    for (var i = 0; i < n; i++) {
      var x = nrm[i * 3], y = nrm[i * 3 + 1], z = nrm[i * 3 + 2];
      var l = Math.sqrt(x * x + y * y + z * z);
      if (l < 1e-6) {
        x = pos[i * 3] - c[0]; y = pos[i * 3 + 1] - c[1]; z = pos[i * 3 + 2] - c[2];
        l = Math.sqrt(x * x + y * y + z * z) || 1;
      }
      nrm[i * 3] = x / l; nrm[i * 3 + 1] = y / l; nrm[i * 3 + 2] = z / l;
    }
    return nrm;
  }

  // 身体：长桶形（写实：截面近圆、腹线略垂），腿为独立锥台圆柱部件
  function bodyShape(sx, sy, sz) {
    var R = bodyRadius(sx);
    var px = sx * 1.18, py = sy * R * 0.64, pz = sz * R * 0.55;
    var mid = (1 - smooth(0.35, 0.70, sx)) * (1 - smooth(-0.35, -0.75, sx));
    py -= 0.06 * mid * smooth(0.15, -0.50, sy);
    return [px, py, pz];
  }

  // 腿：沿 Y 的锥台圆柱（顶圈埋进身体内，底圈带蹄盖）；法线朝外
  function legCylinder(cx, cz, yTop, yBot, rTop, rBot) {
    var rings = 5, segU = 14;
    var pos = [], idx = [], i, k;
    for (i = 0; i <= rings; i++) {
      var t = i / rings, y = yTop + (yBot - yTop) * t, r = rTop + (rBot - rTop) * t;
      for (k = 0; k < segU; k++) {
        var a = k / segU * Math.PI * 2;
        pos.push(cx + Math.cos(a) * r, y, cz + Math.sin(a) * r);
      }
    }
    for (i = 0; i < rings; i++) for (k = 0; k < segU; k++) {
      var a = i * segU + k, b = i * segU + (k + 1) % segU,
          c = (i + 1) * segU + (k + 1) % segU, d = (i + 1) * segU + k;
      idx.push(a, b, d, b, c, d);
    }
    var center = pos.length / 3;              // 底盖（法线 -Y）
    pos.push(cx, yBot, cz);
    for (k = 0; k < segU; k++) idx.push(center, rings * segU + k, rings * segU + (k + 1) % segU);
    return { pos: pos, idx: idx };
  }

  // 身体内部测试（眼睛锚点 marching 用）
  function insideBody(p) {
    var sx = p[0] / 1.18;
    if (sx < -1 || sx > 1) return false;
    var R = bodyRadius(sx);
    var ny = p[1] / (R * 0.64), nz = p[2] / (R * 0.55);
    return ny * ny + nz * nz <= 1;
  }
  // 从猪中心沿方向 d 外推，返回身体表面点（眼睛锚点）
  function surfPoint(d) {
    var last = 0.05;
    for (var t = 0.05; t <= 1.6; t += 0.01) {
      if (insideBody([d[0] * t, d[1] * t, d[2] * t])) last = t; else break;
    }
    return [d[0] * last, d[1] * last, d[2] * last];
  }

  // 椭球部件（耳），tiltX 绕 X 轴（外倾），tiltZ 绕 Z 轴（后仰）
  function ellipsoid(cx, cy, cz, rx, ry, rz, segU, segV, tiltZ, tiltX) {
    var cz2 = Math.cos(tiltZ || 0), sz2 = Math.sin(tiltZ || 0);
    var cx0 = Math.cos(tiltX || 0), sx0 = Math.sin(tiltX || 0);
    return lathe(segU, segV, function (sx, sy, sz) {
      var x = sx * rx, y = sy * ry, z = sz * rz;
      var y1 = y * cx0 - z * sx0, z1 = y * sx0 + z * cx0;    // Rx
      var x2 = x * cz2 - y1 * sz2, y2 = x * sz2 + y1 * cz2;  // Rz
      return [cx + x2, cy + y2, cz + z1];
    });
  }

  // 长吻：圆管（根部埋进头部渐细处）+ 端面圆盘（写实猪吻：略喇叭口、末端平）
  // 管壁叠加环状褶皱（真猪吻部一圈圈横褶）：每 1/3 段一道，半径 ±3mm
  function snoutTube() {
    var seg = 24, ring = 18, x0 = 1.06, x1 = 1.48, yC = -0.045;
    var pos = [], idx = [], i, k;
    function rAt(t) {
      var r = 0.165 + 0.030 * smooth(0.0, 0.75, t) - 0.025 * smooth(0.75, 1.0, t);
      for (var f = 1; f <= 3; f++) {          // 环状褶皱
        var c = (t - f / 4.5) / 0.045;
        r += 0.013 * Math.exp(-c * c);
      }
      return r;
    }
    for (i = 0; i <= seg; i++) {
      var t = i / seg, x = x0 + (x1 - x0) * t, r = rAt(t);
      for (k = 0; k < ring; k++) {
        var a = k / ring * Math.PI * 2;
        pos.push(x, yC + Math.cos(a) * r, Math.sin(a) * r);
      }
    }
    var row = ring;
    for (i = 0; i < seg; i++) for (k = 0; k < ring; k++) {
      // 「沿轴向」管的朝外绕序是 (a,d,b)+(d,c,b)（与身体 lathe 相反，推导见提交记录）
      var a = i * row + k, b = (i + 1) * row + k,
          c = (i + 1) * row + (k + 1) % ring, d = i * row + (k + 1) % ring;
      idx.push(a, d, b, d, c, b);
    }
    var center = pos.length / 3;   // 端面圆盘（从 +X 看逆时针 → 法线朝 +X）
    pos.push(x1, yC, 0);
    for (k = 0; k < ring; k++) {
      var p0 = seg * row + k, p1 = seg * row + (k + 1) % ring;
      idx.push(center, p0, p1);
    }
    return { pos: pos, idx: idx };
  }

  // 卷尾：细螺旋管（根在臀后上方，伸出体外）
  function tailTube() {
    var seg = 44, ring = 6, turns = 2.2, tubeR = 0.026;
    var pos = [], idx = [], i, k;
    for (i = 0; i <= seg; i++) {
      var t = i / seg;
      var ang = t * Math.PI * 2 * turns + 0.55;
      var r = 0.085 * (1 - 0.55 * t);
      var cx = -1.20 - 0.16 * t;
      var cy = 0.34 + r * Math.cos(ang);
      var cz = r * Math.sin(ang);
      var rad = [0, Math.cos(ang), Math.sin(ang)];
      var ex = 0.7;
      for (k = 0; k < ring; k++) {
        var a2 = k / ring * Math.PI * 2;
        var ca = Math.cos(a2), sa = Math.sin(a2);
        pos.push(cx + tubeR * (ca * ex + sa * rad[0]),
                 cy + tubeR * (sa * rad[1]),
                 cz + tubeR * (sa * rad[2]));
      }
    }
    var row = ring;
    for (i = 0; i < seg; i++) for (k = 0; k < ring; k++) {
      var a = i * row + k, b = (i + 1) * row + k,
          c = (i + 1) * row + (k + 1) % ring, d = i * row + (k + 1) % ring;
      idx.push(a, d, b, d, c, b);
    }
    return { pos: pos, idx: idx };
  }

  function norm3(v) {
    var l = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]) || 1;
    return [v[0] / l, v[1] / l, v[2] / l];
  }

  window.PWPig = {
    build: function () {
      var i, parts = [{ m: lathe(72, 56, bodyShape), c: [0, 0, 0] }];
      // 四条腿：独立锥台圆柱（顶埋进身体，直筒不糊）
      for (i = 0; i < LEGS.length; i++) {
        var L = LEGS[i];
        parts.push({ m: legCylinder(L.x * 1.18, L.z * 0.55, -0.28, -1.06, 0.115, 0.085), c: [L.x * 1.18, -0.6, L.z * 0.55] });
      }
      // 半立耳：宽薄叶状（不是羊角），根埋头顶、尖向外后
      parts.push({ m: ellipsoid(0.72, 0.56, 0.30, 0.16, 0.22, 0.030, 10, 14, 0.45, 0.35), c: [0.72, 0.56, 0.30] });
      parts.push({ m: ellipsoid(0.72, 0.56, -0.30, 0.16, 0.22, 0.030, 10, 14, 0.45, -0.35), c: [0.72, 0.56, -0.30] });
      // 长吻 + 卷尾
      parts.push({ m: snoutTube(), c: [1.27, -0.045, 0] });
      parts.push({ m: tailTube(), c: [-1.28, 0.34, 0] });

      var nV = 0, nI = 0, i;
      for (i = 0; i < parts.length; i++) { nV += parts[i].m.pos.length / 3; nI += parts[i].m.idx.length; }
      var vtx = new Float32Array(nV * 6);
      var idx = new Uint16Array(nI);
      var vo = 0, io = 0;
      for (i = 0; i < parts.length; i++) {
        var m = parts[i].m, n = m.pos.length / 3;
        var nrm = computeNormals(m.pos, m.idx, parts[i].c);
        for (var v = 0; v < n; v++) {
          var o = (vo + v) * 6;
          vtx[o] = m.pos[v * 3]; vtx[o + 1] = m.pos[v * 3 + 1]; vtx[o + 2] = m.pos[v * 3 + 2];
          vtx[o + 3] = nrm[v * 3]; vtx[o + 4] = nrm[v * 3 + 1]; vtx[o + 5] = nrm[v * 3 + 2];
        }
        for (var k = 0; k < m.idx.length; k++) idx[io + k] = m.idx[k] + vo;
        vo += n; io += m.idx.length;
      }

      // 五官锚点：小眼（头前侧表面点，微嵌入）+ 鼻孔（吻端圆盘上）
      var eyes = [], nostrils = [];
      var eyeDirL = norm3([0.86, 0.30, 0.42]), eyeDirR = norm3([0.86, 0.30, -0.42]);
      var eL = surfPoint(eyeDirL), eR = surfPoint(eyeDirR);
      eyes.push([eL[0] * 0.97, eL[1] * 0.97, eL[2] * 0.97]);
      eyes.push([eR[0] * 0.97, eR[1] * 0.97, eR[2] * 0.97]);
      nostrils.push([1.455, -0.030, 0.078]);
      nostrils.push([1.455, -0.030, -0.078]);

      return { vtx: vtx, idx: idx, features: { eyes: eyes, nostrils: nostrils } };
    }
  };
})();
