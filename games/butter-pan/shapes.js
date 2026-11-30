// ============================================================================
// shapes.js —— 三口锅的内壁轮廓（多边形点集是唯一事实来源）
// 物理内壁判定（点在多边形内）、涂抹掩膜光栅化、锅底/锅壁几何体都由它生成
// 形状坐标约定：x 右正，y「指向锅远端为正」；落到世界平面时 z = -y
// ============================================================================
(function () {
  'use strict';

  // 圆：均匀采样
  function arcPts(r, n) {
    var pts = [];
    for (var i = 0; i < n; i++) {
      var a = (i / n) * Math.PI * 2;
      pts.push([Math.cos(a) * r, Math.sin(a) * r]);
    }
    return pts;
  }

  // 圆角方块：四个 90° 圆弧首尾相接（CCW）
  function roundedRectPts(half, corner, n) {
    var pts = [];
    var cs = [
      [half - corner, half - corner, 0],
      [-half + corner, half - corner, Math.PI / 2],
      [-half + corner, -half + corner, Math.PI],
      [half - corner, -half + corner, Math.PI * 1.5]
    ];
    for (var k = 0; k < 4; k++) {
      var c = cs[k];
      for (var i = 0; i <= n; i++) {
        var a = c[2] + (i / n) * Math.PI / 2;
        pts.push([c[0] + Math.cos(a) * corner, c[1] + Math.sin(a) * corner]);
      }
    }
    return pts;
  }

  // 心形：three.js 经典贝塞尔心形采样成点集，y 取反（尖头朝镜头 +Z，凹口朝远端）
  function heartPts(scale, n) {
    function bez(p0, p1, p2, p3, t) {
      var u = 1 - t;
      return [
        u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
        u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1]
      ];
    }
    var segs = [
      [[5, 5], [5, 5], [4, 0], [0, 0]],
      [[0, 0], [-6, 0], [-6, 7], [-6, 7]],
      [[-6, 7], [-6, 11], [-3, 15.4], [5, 19]],
      [[5, 19], [12, 15.4], [16, 11], [16, 7]],
      [[16, 7], [16, 7], [16, 0], [10, 0]],
      [[10, 0], [7, 0], [5, 5], [5, 5]]
    ];
    var raw = [], s, i;
    for (s = 0; s < segs.length; s++) {
      var g = segs[s];
      for (i = 0; i < n; i++) raw.push(bez(g[0], g[1], g[2], g[3], i / n));
    }
    var minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;
    for (i = 0; i < raw.length; i++) {
      if (raw[i][0] < minX) minX = raw[i][0];
      if (raw[i][0] > maxX) maxX = raw[i][0];
      if (raw[i][1] < minY) minY = raw[i][1];
      if (raw[i][1] > maxY) maxY = raw[i][1];
    }
    var cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
    var pts = [];
    for (i = 0; i < raw.length; i++) {
      pts.push([(raw[i][0] - cx) * scale, -(raw[i][1] - cy) * scale]);
    }
    return pts;
  }

  function boundsOf(pts) {
    var minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;
    for (var i = 0; i < pts.length; i++) {
      if (pts[i][0] < minX) minX = pts[i][0];
      if (pts[i][0] > maxX) maxX = pts[i][0];
      if (pts[i][1] < minY) minY = pts[i][1];
      if (pts[i][1] > maxY) maxY = pts[i][1];
    }
    var w = maxX - minX, h = maxY - minY;
    return {
      minX: minX, maxX: maxX, minY: minY, maxY: maxY,
      cx: (minX + maxX) / 2, cy: (minY + maxY) / 2,
      half: Math.max(w, h) / 2 * 1.03
    };
  }

  // 偶奇规则点在多边形内（含边界附近近似）。pts: [[x,y],...] 形状坐标
  function pinPoly(pts, x, y) {
    var inside = false, n = pts.length;
    for (var i = 0, j = n - 1; i < n; j = i++) {
      var xi = pts[i][0], yi = pts[i][1], xj = pts[j][0], yj = pts[j][1];
      if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) inside = !inside;
    }
    return inside;
  }

  var entries = [
    { name: 'round', label: '圆锅', pts: arcPts(1.05, 72), wallScale: 1.081 },
    { name: 'square', label: '方锅', pts: roundedRectPts(0.95, 0.16, 10), wallScale: 1.07 },
    { name: 'heart', label: '心形锅', pts: heartPts(0.115, 24), wallScale: 1.07 }
  ];
  for (var i = 0; i < entries.length; i++) entries[i].bounds = boundsOf(entries[i].pts);

  // 物理内缩轮廓：黄油中心的活动范围 = 内壁轮廓向内缩 margin（黄油块半径）
  // 简单可靠的做法：每个顶点沿「向质心方向」平移 margin；对凸/近凸轮廓（本游戏三种）足够
  // 内缩轮廓也用于碰撞判定，黄油中心永不越过它 → 不会出现「中心出界后轴分离锁死」
  function shrinkPts(pts, margin) {
    var cx = 0, cy = 0, i;
    for (i = 0; i < pts.length; i++) { cx += pts[i][0]; cy += pts[i][1]; }
    cx /= pts.length; cy /= pts.length;
    var out = [];
    for (i = 0; i < pts.length; i++) {
      var dx = pts[i][0] - cx, dy = pts[i][1] - cy;
      var len = Math.sqrt(dx * dx + dy * dy) || 1;
      out.push([pts[i][0] - dx / len * margin, pts[i][1] - dy / len * margin]);
    }
    return out;
  }

  for (i = 0; i < entries.length; i++) {
    entries[i].physPts = shrinkPts(entries[i].pts, 0.095);  // 略小于黄油半宽：油膜能爬满锅壁
  }

  window.BPShapes = { entries: entries, pinPoly: pinPoly, shrinkPts: shrinkPts };
})();
