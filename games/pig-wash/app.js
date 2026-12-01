// ============================================================================
// app.js —— 洗猪模拟器主程序（three.js r128 渲染层，经典脚本，ES2017）
// 加载顺序：three.min.js → gl.js → pig.js → mud.js → shaders.js → platform.js → app.js
// ============================================================================
(function () {
  'use strict';
  var GLU = window.PWGL, SH = window.PWShaders;
  var THREE = window.THREE;

  // ---- 常量 -----------------------------------------------------------------
  var CAM_DIST = 4.2;
  var CAM_ELEV = 0.28;
  var FOV = 40;                       // 度
  var SPRAY_RADIUS = 0.26;
  var SPRAY_STRENGTH = 0.6;
  var DONE_THRESHOLD = 0.03;      // 泥量占比阈值
  var WORST_MAX = 130;            // 最重残泥阈值（0-255）：明显深斑尽量让玩家自己洗掉；
                                  // 认真扫洗的边缘残留实测 ~70-120，由结算 rinse 兜底冲净
  var LOW_GRACE = 1.5;            // 泥量达标后深斑还在的宽限秒数：超过就照样判洗净（防"洗满了却不结算"）
  var LIGHT_DIR = new THREE.Vector3(0.45, 0.85, 0.55).normalize();
  var STREAM_SEG = 14;
  var SPARKS = 48;

  var canvas = document.getElementById('cv');
  var renderer = null, scene = null, camera = null;
  var pigMesh = null, pigGroup = null, mudTex = null, pigMat = null;
  var gunGroup = null;
  var streamMesh = null, streamGeo = null, streamPos = null, streamCol = null;
  var sparkMesh = null, sparkGeo = null, sparkPos = null, sparkCol = null;
  var mud = null;
  var pigCenter = new THREE.Vector3();   // 猪 mesh 局部包围盒中心（泥方向键参考原点）
  var raycaster = new THREE.Raycaster();
  var ndc = new THREE.Vector2();

  // 法线平滑：按顶点位置焊接（扫描件 UV 接缝处顶点重复、法线断裂 → 面片感）
  // 索引/非索引通吃：把平均法线写回每个重复顶点
  function smoothNormals(geo) {
    var pos = geo.attributes.position, nrm = geo.attributes.normal;
    if (!pos || !nrm) return;
    var map = {}, keys = new Float32Array(pos.count * 3), sum = {};
    var i, key;
    for (i = 0; i < pos.count; i++) {
      var x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      keys[i * 3] = x; keys[i * 3 + 1] = y; keys[i * 3 + 2] = z;
      // 位置量化到 1e-4 当 key（浮点重复顶点位置完全一致）
      key = Math.round(x * 10000) + ',' + Math.round(y * 10000) + ',' + Math.round(z * 10000);
      if (!sum[key]) sum[key] = [0, 0, 0, 0];
      var s = sum[key];
      s[0] += nrm.getX(i); s[1] += nrm.getY(i); s[2] += nrm.getZ(i); s[3]++;
    }
    for (i = 0; i < pos.count; i++) {
      key = Math.round(keys[i * 3] * 10000) + ',' + Math.round(keys[i * 3 + 1] * 10000) + ',' + Math.round(keys[i * 3 + 2] * 10000);
      var s2 = sum[key];
      var l = Math.sqrt(s2[0] * s2[0] + s2[1] * s2[1] + s2[2] * s2[2]) || 1;
      nrm.setXYZ(i, s2[0] / l, s2[1] / l, s2[2] / l);
    }
    nrm.needsUpdate = true;
  }

  function showFallback() {
    var f = document.getElementById('fallback');
    if (f) f.className = 'fallback show';
  }

  // ---- DPR 预算：min(dpr, 1.5)，总像素 ≤ 200 万（规范 performance-budget §4） ----
  function budgetPixelRatio() {
    var cssW = window.innerWidth || 1, cssH = window.innerHeight || 1;
    var dpr = window.devicePixelRatio || 1;
    var r = Math.min(dpr, 1.5, Math.sqrt(2000000 / (cssW * cssH)));
    return r < 1 ? 1 : r;
  }

  // ---- 几何构建 ---------------------------------------------------------------
  function pushTri(arr, p0, p1, p2, col) {
    arr.push(p0[0], p0[1], p0[2], col[0], col[1], col[2], col[3]);
    arr.push(p1[0], p1[1], p1[2], col[0], col[1], col[2], col[3]);
    arr.push(p2[0], p2[1], p2[2], col[0], col[1], col[2], col[3]);
  }
  function pushBox(arr, c, h, col) {
    var x0 = c[0] - h[0], x1 = c[0] + h[0], y0 = c[1] - h[1], y1 = c[1] + h[1], z0 = c[2] - h[2], z1 = c[2] + h[2];
    var v = [
      [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
      [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]
    ];
    var f = [[0, 1, 2, 3], [5, 4, 7, 6], [4, 0, 3, 7], [1, 5, 6, 2], [3, 2, 6, 7], [4, 5, 1, 0]];
    for (var i = 0; i < f.length; i++) {
      var q = f[i];
      pushTri(arr, v[q[0]], v[q[1]], v[q[2]], col);
      pushTri(arr, v[q[0]], v[q[2]], v[q[3]], col);
    }
  }

  function buildGun() {
    // 局部 +Y 为喷射方向：玩具电水枪造型（参考商品图）
    // 枪身主体 + 顶部透明水鼓 + 握把（带扳机护圈）+ 前伸枪管 + 枪口
    var g = new THREE.Group();
    function part(geo, color, x, y, z, rx, ry, rz) {
      var m = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color: color }));
      m.position.set(x, y, z);
      if (rx || ry || rz) m.rotation.set(rx || 0, ry || 0, rz || 0);
      g.add(m);
      return m;
    }
    var CYL = function (rt, rb, h, seg) { return new THREE.CylinderGeometry(rt, rb, h, seg || 14); };
    // 枪身：圆角长条（沿 +Y 喷射方向）
    part(CYL(0.085, 0.085, 0.42, 14), 0x2f7fd0, 0, 0.16, 0);                 // 中段圆筒
    part(new THREE.BoxGeometry(0.17, 0.34, 0.13), 0x2a72bd, 0, 0.14, 0);     // 机身方块
    // 顶部水鼓：透明圆筒 + 蓝 盖
    part(CYL(0.075, 0.075, 0.20, 12), 0x9fd8f0, 0.13, 0.38, 0, Math.PI / 2, 0, 0);
    part(CYL(0.035, 0.035, 0.05, 10), 0x2a72bd, 0.24, 0.38, 0, 0, 0, Math.PI / 2);
    // 枪管：前伸细管（银灰）+ 枪口环
    part(CYL(0.038, 0.042, 0.24, 10), 0xc7ccd1, 0, 0.52, 0);
    part(CYL(0.052, 0.052, 0.05, 10), 0x2a72bd, 0, 0.62, 0);
    // 握把：下后方斜握把 + 扳机护圈（环面近似：小盒挖不了洞，用弯盒表示）
    part(new THREE.BoxGeometry(0.11, 0.30, 0.10), 0x245f9e, 0, -0.18, -0.03, 0.35, 0, 0);
    part(new THREE.TorusGeometry(0.05, 0.012, 8, 14), 0x245f9e, 0, -0.015, 0.02, Math.PI / 2 * 0.5, 0, 0);
    return g;
  }

  // ---- 养猪场房间背景 ----------------------------------------------------------------
  // 竖屏时相机距离最远 ~9.3（updateCamera 反推），墙必须放 ±10 之外才不挡视线
  var FARM_WALL = 10;        // 内墙面
  var FLOOR_Y = -1.06;       // 地板（猪脚 -1.05 踩在上面）
  var WALL_H = 3.4;          // 墙高（天花板下沿 = FLOOR_Y + WALL_H）
  // 相机最高只能到这里：再高就穿到天花板上面，整屏只剩天花板的背面（竖屏黑屏的病根）
  var CAM_MAX_Y = FLOOR_Y + WALL_H - 0.38;
  // 内嵌贴图（tex-data.js 提供 window.PW_TEX = { barn: 谷仓红板墙, floor: 泥地, wood: 栏木 }）。
  // 小工具规范禁止一切网络请求，图片只能 base64 内嵌；解码是异步的：先按纯色渲染，
  // 图一到就换上并 needsUpdate。没提供的图保持纯色，零图片也能跑。
  // tint：贴图自带颜色，材质色当"调色滤镜"用（白 = 原色，灰 = 压暗）
  function texMat(color, texName, rx, ry, tint) {
    var mat = new THREE.MeshLambertMaterial({ color: color });
    var src = window.PW_TEX && window.PW_TEX[texName];
    if (!src) return mat;
    var im = new Image();
    im.onload = function () {
      var tex = new THREE.Texture(im);
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.repeat.set(rx, ry);
      tex.anisotropy = 4;
      tex.needsUpdate = true;                 // r128 的构造函数不会自动置位,不写这行贴图永远不上传(采样全黑)
      mat.map = tex;
      mat.color.setHex(tint == null ? 0xffffff : tint);
      mat.needsUpdate = true;
    };
    im.src = src;
    return mat;
  }
  function buildFarm() {
    var g = new THREE.Group();
    // 栏木 / 柱子：同一张木纹，柱子压暗一档区分层次
    var wood = texMat(0x8a6a48, 'wood', 3, 1);
    var woodDark = texMat(0x6e5438, 'wood', 3, 1, 0x9a8a7c);
    var wallRed = texMat(0xa6544c, 'barn', 6, 1);
    var trim = new THREE.MeshLambertMaterial({ color: 0xd8d2c4 });
    var floorMat = texMat(0x8f7f6a, 'floor', 6, 6);
    var strawMat = new THREE.MeshLambertMaterial({ color: 0xd0a95c });
    var puddleMat = new THREE.MeshLambertMaterial({ color: 0x57432a });
    var metal = new THREE.MeshLambertMaterial({ color: 0x9aa1a8 });
    var shadowMat = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.15, depthWrite: false });
    var bulbMat = new THREE.MeshBasicMaterial({ color: 0xffe2a8 });   // 无光照=灯泡自发光感

    function put(geo, mat, x, y, z, ry, rx) {
      var m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      if (ry) m.rotation.y = ry;
      if (rx) m.rotation.x = rx;
      g.add(m);
      return m;
    }

    // 地板 + 猪打过滚的泥坑 + 猪身投影
    put(new THREE.PlaneGeometry(FARM_WALL * 2 + 1, FARM_WALL * 2 + 1), floorMat, 0, FLOOR_Y, 0, 0, -Math.PI / 2);
    var puddleGeo = new THREE.CircleGeometry(1.5, 22);
    var pd = put(puddleGeo, puddleMat, 0, FLOOR_Y + 0.004, 0, 0, -Math.PI / 2); pd.scale.set(1.3, 0.85, 1);
    var pd2 = put(new THREE.CircleGeometry(0.9, 18), puddleMat, 1.45, FLOOR_Y + 0.003, -0.95, 0, -Math.PI / 2); pd2.scale.set(1.15, 0.9, 1);
    var sh = put(new THREE.CircleGeometry(1.35, 20), shadowMat, 0, FLOOR_Y + 0.01, 0, 0, -Math.PI / 2); sh.scale.set(1.15, 0.9, 1);

    // 猪栏：12 根立柱围一圈，背弧 240° 双横杆（正面朝相机开口，不挡猪）
    var R = 2.45, postGeo = new THREE.CylinderGeometry(0.05, 0.055, 0.95, 8);
    var railGeo = new THREE.BoxGeometry(2 * R * Math.sin(Math.PI / 12) + 0.1, 0.06, 0.05);
    var i, a;
    for (i = 0; i < 12; i++) {
      a = (i / 12) * Math.PI * 2;
      put(postGeo, woodDark, Math.sin(a) * R, FLOOR_Y + 0.475, Math.cos(a) * R);
    }
    for (i = 0; i < 12; i++) {
      var am = (i + 0.5) / 12 * Math.PI * 2;
      var deg = am * 180 / Math.PI;
      if (Math.abs(deg) > 60 && Math.abs(deg) < 300) {   // 只装背弧，正面开口
        var rc = R * Math.cos(Math.PI / 12);
        put(railGeo, wood, Math.sin(am) * rc, FLOOR_Y + 0.45, Math.cos(am) * rc, am);
        put(railGeo, wood, Math.sin(am) * rc, FLOOR_Y + 0.8, Math.cos(am) * rc, am);
      }
    }

    // 谷仓墙 ×4 + 白踢脚 + 角柱 + 房梁（顶不封，光从上进来）
    var wallSpan = FARM_WALL * 2 + 0.6, WH = WALL_H;
    var wallGeo = new THREE.BoxGeometry(wallSpan, WH, 0.3);
    put(wallGeo, wallRed, 0, FLOOR_Y + WH / 2, -FARM_WALL - 0.15);
    put(wallGeo, wallRed, 0, FLOOR_Y + WH / 2, FARM_WALL + 0.15);
    var wallGeoZ = new THREE.BoxGeometry(0.3, WH, wallSpan);
    put(wallGeoZ, wallRed, -FARM_WALL - 0.15, FLOOR_Y + WH / 2, 0);
    put(wallGeoZ, wallRed, FARM_WALL + 0.15, FLOOR_Y + WH / 2, 0);
    var trimGeoX = new THREE.BoxGeometry(wallSpan - 0.4, 0.5, 0.08);
    var trimGeoZ = new THREE.BoxGeometry(0.08, 0.5, wallSpan - 0.4);
    put(trimGeoX, trim, 0, FLOOR_Y + 0.25, -FARM_WALL + 0.16);
    put(trimGeoX, trim, 0, FLOOR_Y + 0.25, FARM_WALL - 0.16);
    put(trimGeoZ, trim, -FARM_WALL + 0.16, FLOOR_Y + 0.25, 0);
    put(trimGeoZ, trim, FARM_WALL - 0.16, FLOOR_Y + 0.25, 0);
    var pillarGeo = new THREE.BoxGeometry(0.3, WH + 0.2, 0.3);
    put(pillarGeo, woodDark, -FARM_WALL, FLOOR_Y + (WH + 0.2) / 2, -FARM_WALL);
    put(pillarGeo, woodDark, FARM_WALL, FLOOR_Y + (WH + 0.2) / 2, -FARM_WALL);
    put(pillarGeo, woodDark, -FARM_WALL, FLOOR_Y + (WH + 0.2) / 2, FARM_WALL);
    put(pillarGeo, woodDark, FARM_WALL, FLOOR_Y + (WH + 0.2) / 2, FARM_WALL);
    var beamGeo = new THREE.BoxGeometry(wallSpan, 0.18, 0.18);
    put(beamGeo, wood, 0, FLOOR_Y + WH - 0.1, -3);
    put(beamGeo, wood, 0, FLOOR_Y + WH - 0.1, 0);
    put(beamGeo, wood, 0, FLOOR_Y + WH - 0.1, 3);
    // 天花板（封顶成房间内部；无阴影贴图，不影响地面照明）。
    // 底面朝下照不到灯,用纯深色会成一块黑板压在竖屏顶上;加自发光提成暖色木板
    var ceilingMat = new THREE.MeshLambertMaterial({ color: 0xc9a878, emissive: 0x6a4e30 });
    put(new THREE.BoxGeometry(wallSpan, 0.16, wallSpan), ceilingMat, 0, FLOOR_Y + WH + 0.08, 0);

    // 吊灯（猪头上方）
    put(new THREE.CylinderGeometry(0.015, 0.015, 0.5, 6), woodDark, 0.55, FLOOR_Y + WH - 0.35, 0);
    put(new THREE.ConeGeometry(0.3, 0.24, 12), new THREE.MeshLambertMaterial({ color: 0x3c4650 }), 0.55, FLOOR_Y + WH - 0.72, 0);
    put(new THREE.SphereGeometry(0.1, 10, 8), bulbMat, 0.55, FLOOR_Y + WH - 0.82, 0);

    // 角落道具：草料堆 + 水桶 ×2
    put(new THREE.BoxGeometry(1.3, 0.28, 1.0), strawMat, -2.7, FLOOR_Y + 0.14, -2.4, 0.35);
    put(new THREE.BoxGeometry(1.0, 0.26, 0.8), strawMat, -2.75, FLOOR_Y + 0.4, -2.42, 0.6);
    put(new THREE.BoxGeometry(0.7, 0.24, 0.6), strawMat, -2.8, FLOOR_Y + 0.65, -2.44, 0.9);
    put(new THREE.CylinderGeometry(0.24, 0.19, 0.32, 12), metal, 2.0, FLOOR_Y + 0.16, 1.5);
    put(new THREE.CylinderGeometry(0.18, 0.14, 0.24, 12), metal, 2.3, FLOOR_Y + 0.12, 1.85);

    // 稻草屑散落
    var strawGeo = new THREE.BoxGeometry(0.3, 0.025, 0.07);
    for (i = 0; i < 16; i++) {
      a = 2.8 + (i % 8) * 0.55 + (i % 3) * 0.2;
      var rad = 2.9 + (i % 5) * 0.7;
      put(strawGeo, strawMat, Math.sin(a) * rad, FLOOR_Y + 0.02, Math.cos(a) * rad, i * 1.7);
    }
    return g;
  }

  // 水流 / 水花：预分配缓冲，每帧只改数据
  function makeRibbonMesh(maxVerts) {
    var geo = new THREE.BufferGeometry();
    var pos = new Float32Array(maxVerts * 3);
    var col = new Float32Array(maxVerts * 4);
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aColor', new THREE.BufferAttribute(col, 4));
    var mat = new THREE.ShaderMaterial({
      vertexShader: SH.unlitVS, fragmentShader: SH.unlitFS,
      transparent: true, depthWrite: false
    });
    var mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    return { mesh: mesh, geo: geo, pos: pos, col: col };
  }

  // ---- 状态 -------------------------------------------------------------------
  var state = {
    yaw: 0.6, pitch: 0.0,
    spraying: false, rotating: false,
    lastX: 0, lastY: 0,
    hitLocal: null, hitWorld: null, hitNormal: null,
    done: false, seed: 1, washed: 0,
    hinted: false            // 本头猪是否已经弹过"翻面冲肚子"的卡关提示
  };

  // ---- 拾取：屏幕点 → three Raycaster → 猪表面（局部坐标 + 法线） ---------------
  var _v = new THREE.Vector3();
  function pick(px, py) {
    if (!pigMesh) return null;   // 真猪模型尚未装载完
    ndc.x = (px / (window.innerWidth || 1)) * 2 - 1;
    ndc.y = 1 - (py / (window.innerHeight || 1)) * 2;
    raycaster.setFromCamera(ndc, camera);
    var hits = raycaster.intersectObject(pigMesh, false);
    if (!hits.length) return null;
    var h = hits[0];
    var local = pigMesh.worldToLocal(h.point.clone());
    var nrm = h.face.normal.clone().applyMatrix3(new THREE.Matrix3().getNormalMatrix(pigMesh.matrixWorld)).normalize();
    return { local: [local.x, local.y, local.z], normal: [nrm.x, nrm.y, nrm.z], world: [h.point.x, h.point.y, h.point.z] };
  }

  // ---- 水花粒子池 ---------------------------------------------------------------
  var sparks = [];
  function initSparks() {
    sparks.length = 0;
    for (var i = 0; i < SPARKS; i++) sparks.push({ life: 0, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 });
  }
  function emitSparks(p, n, normal) {
    var made = 0;
    for (var i = 0; i < SPARKS && made < n; i++) {
      var s = sparks[i];
      if (s.life > 0) continue;
      s.life = 0.35 + Math.random() * 0.3;
      s.x = p[0]; s.y = p[1]; s.z = p[2];
      var sp = 1.2 + Math.random() * 1.6;
      s.vx = (normal[0] * 0.6 + (Math.random() - 0.5)) * sp;
      s.vy = (normal[1] * 0.6 + (Math.random() - 0.5) + 0.6) * sp;
      s.vz = (normal[2] * 0.6 + (Math.random() - 0.5)) * sp;
      made++;
    }
  }

  // ---- 交互 ---------------------------------------------------------------------
  function onDown(x, y) {
    ensureAudio();
    state.lastX = x; state.lastY = y;
    var hit = pick(x, y);
    if (hit) {
      state.spraying = true;
      applyHit(hit);
      sprayOn();
    } else {
      state.rotating = true;
    }
  }
  function onMove(x, y) {
    if (state.rotating) {
      state.yaw += (x - state.lastX) * 0.011;
      state.pitch += (y - state.lastY) * 0.008;
      if (state.pitch > 1.1) state.pitch = 1.1;
      if (state.pitch < -1.1) state.pitch = -1.1;
      state.lastX = x; state.lastY = y;
      return;
    }
    if (state.spraying) {
      state.lastX = x; state.lastY = y;   // 打空时要按当前触点方向射出（不能停在按下点）
      var hit = pick(x, y);
      if (hit) applyHit(hit);
      else { state.hitLocal = null; state.hitWorld = null; }   // 拖出猪身：水柱延伸远方
    }
  }
  function onUp() {
    state.spraying = false;
    state.rotating = false;
    sprayOff();
  }
  function applyHit(hit) {
    state.hitLocal = hit.local;
    state.hitNormal = hit.normal;
    state.hitWorld = hit.world;
    washAt(hit.local);
    emitSparks(hit.world, 2, hit.normal);
    if (Math.random() < 0.12) PWPlatform.vibrate(false);
  }
  // 泥方向键以几何包围盒中心为原点（与 aOcta / calibrate 同一参考系）
  // 可选传 ang/strength 覆盖（连续冲刷用小半径低强度）
  function washAt(local, ang, strength) {
    var wx = local[0] - pigCenter.x, wy = local[1] - pigCenter.y, wz = local[2] - pigCenter.z;
    var len = Math.sqrt(wx * wx + wy * wy + wz * wz) || 1;
    mud.wash([wx / len, wy / len, wz / len],
             ang !== undefined ? ang : SPRAY_RADIUS,
             strength !== undefined ? strength : SPRAY_STRENGTH);
  }

  // ---- 音效：WebAudio 实时合成 -----------------------------------------------------
  var audioCtx = null, noiseBuf = null;
  function ensureAudio() {
    if (audioCtx) { if (audioCtx.state === 'suspended') { try { audioCtx.resume(); } catch (e) {} } return; }
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    try { audioCtx = new AC(); } catch (e) { return; }
    var len = audioCtx.sampleRate;
    noiseBuf = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
    var d = noiseBuf.getChannelData(0);
    for (var i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  }
  var sprayNode = null, sprayGain = null;
  function sprayOn() {
    if (!audioCtx || !noiseBuf || sprayNode) return;
    try {
      sprayNode = audioCtx.createBufferSource();
      sprayNode.buffer = noiseBuf; sprayNode.loop = true;
      var bp = audioCtx.createBiquadFilter();
      bp.type = 'bandpass'; bp.frequency.value = 2600; bp.Q.value = 0.8;
      sprayGain = audioCtx.createGain(); sprayGain.gain.value = 0;
      sprayNode.connect(bp); bp.connect(sprayGain); sprayGain.connect(audioCtx.destination);
      sprayNode.start(0);
      sprayGain.gain.linearRampToValueAtTime(0.16, audioCtx.currentTime + 0.06);
    } catch (e) { sprayNode = null; }
  }
  function sprayOff() {
    if (!sprayNode) return;
    try {
      sprayGain.gain.linearRampToValueAtTime(0, audioCtx.currentTime + 0.08);
      var n = sprayNode;
      setTimeout(function () { try { n.stop(); } catch (e) {} }, 150);
    } catch (e) { /* 忽略 */ }
    sprayNode = null; sprayGain = null;
  }
  function blip(freq, dur, type, vol) {
    if (!audioCtx) return;
    try {
      var o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.type = type || 'sine'; o.frequency.value = freq;
      g.gain.value = vol || 0.12;
      g.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + dur);
      o.connect(g); g.connect(audioCtx.destination);
      o.start(0); o.stop(audioCtx.currentTime + dur);
    } catch (e) { /* 忽略 */ }
  }

  // ---- 场景搭建 -------------------------------------------------------------------
  function buildScene() {
    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 50);

    scene.add(new THREE.AmbientLight(0xffffff, 0.55));
    var dl = new THREE.DirectionalLight(0xfff6ea, 0.85);
    dl.position.copy(LIGHT_DIR);
    scene.add(dl);

    // 泥遮罩（先建好，真猪模型装载后按顶点局部方向生成 aOcta 属性）
    mud = new window.PWMud();
    mud.generate(state.seed);
    mudTex = new THREE.DataTexture(mud.data, mud.size, mud.size, THREE.LuminanceFormat, THREE.UnsignedByteType);
    mudTex.minFilter = THREE.LinearFilter;
    mudTex.magFilter = THREE.LinearFilter;
    mudTex.wrapS = THREE.ClampToEdgeWrapping;
    mudTex.wrapT = THREE.ClampToEdgeWrapping;
    mudTex.needsUpdate = true;

    pigMat = new THREE.ShaderMaterial({
      vertexShader: SH.pigVS, fragmentShader: SH.pigFS,
      uniforms: {
        uMud: { value: mudTex },
        uSkin: { value: new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat, THREE.UnsignedByteType) },   // 占位白，装载后替换
        uLightDir: { value: LIGHT_DIR },
        uEyeWorld: { value: new THREE.Vector3() },
        uHit: { value: new THREE.Vector4(0, 0, 0, 0) },
        uCenter: { value: pigCenter }
      }
    });

    pigGroup = new THREE.Group();
    pigGroup.rotation.order = 'YXZ';
    pigMesh = null;    // 真猪模型装载后赋值（异步）
    scene.add(pigGroup);

    window.PWAssets.loadPig(function (pigRoot) {
      // 扫描猪：多 mesh 可能；统一换 shader、按「局部方向」生成 aOcta 泥 UV、抽贴图
      // 关键：aOcta 必须用 mesh 自身几何坐标（与 pick 返回的 local 同一坐标系），
      // 否则 mud.wash(局部方向) 与 shader 查遮罩的键对不上（差一层父级旋转）。
      var gotMap = null;
      pigRoot.updateMatrixWorld(true);
      pigRoot.traverse(function (node) {
        if (!node.isMesh) return;
        var g = node.geometry;
        // mesh 局部包围盒中心（几何坐标，不含父级变换）
        g.computeBoundingBox();
        var c = g.boundingBox.getCenter(new THREE.Vector3());
        pigCenter.copy(c);          // 泥方向键参考原点（wash/uCenter/标定共用）
        var posAttr = g.attributes.position;
        // 平滑法线：扫描件 UV 接缝顶点重复、法线面片化 → 按位置焊接求平均（光滑猪身）
        if (g.attributes.normal) smoothNormals(g);
        var octa = new Float32Array(posAttr.count * 2);
        for (var vi = 0; vi < posAttr.count; vi++) {
          var dx = posAttr.getX(vi) - c.x, dy = posAttr.getY(vi) - c.y, dz = posAttr.getZ(vi) - c.z;
          var len = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
          dx /= len; dy /= len; dz /= len;
          var sum = Math.abs(dx) + Math.abs(dy) + Math.abs(dz);
          var ux = dx / sum, uy = dy / sum;
          if (dz < 0) {
            var ax = ux, ay = uy;
            ux = (1 - Math.abs(ay)) * (ax >= 0 ? 1 : -1);
            uy = (1 - Math.abs(ax)) * (ay >= 0 ? 1 : -1);
          }
          octa[vi * 2] = ux * 0.5 + 0.5;
          octa[vi * 2 + 1] = uy * 0.5 + 0.5;
        }
        g.setAttribute('aOcta', new THREE.BufferAttribute(octa, 2));
        // 记住 GLTF 材质的 baseColor 贴图（image 可能异步未就绪，轮询补挂）
        if (!gotMap && node.material && node.material.map) gotMap = node.material.map;
        node.material = pigMat;
        if (!pigMesh) pigMesh = node;   // 拾取主 mesh
      });
      pigGroup.add(pigRoot);
      pigRoot.updateMatrixWorld(true);
      // 交互可达标定：用与玩家完全一致的方式（限幅内姿态扫描 + 屏幕射线拾取）
      // 收集「真洗得到的方向」，只有它们参与 coverage 分母与 worst 结算闸。
      // 表面几何可达 ≠ 交互可达：肚皮正下方等极区几何上有表面，但真人很难把猪
      // 翻到极限角再瞄准小投影区，留着会永远卡结算。
      (function calibrate() {
        if (!pigMesh || !camera) { setTimeout(calibrate, 120); return; }
        var dirs = [];
        var YAWS = 20, PITCHES = 10, GRID = 10;
        var w = window.innerWidth || 1, h = window.innerHeight || 1;
        for (var yi = 0; yi < YAWS; yi++) {
          state.yaw = (yi / YAWS) * Math.PI * 2;
          for (var pi = 0; pi < PITCHES; pi++) {
            state.pitch = -1.1 + (pi / (PITCHES - 1)) * 2.2;   // 与游戏拖动限幅一致
            pigGroup.rotation.y = state.yaw;
            pigGroup.rotation.x = state.pitch;
            pigGroup.updateMatrixWorld(true);
            for (var sy = 0; sy < GRID; sy++) for (var sx = 0; sx < GRID; sx++) {
              var hit = pick(((sx + 0.5) / GRID) * w, ((sy + 0.5) / GRID) * h);
              if (!hit) continue;
              var l = hit.local;
              var wx = l[0] - pigCenter.x, wy = l[1] - pigCenter.y, wz = l[2] - pigCenter.z;
              var len = Math.sqrt(wx * wx + wy * wy + wz * wz) || 1;
              dirs.push([wx / len, wy / len, wz / len]);
            }
          }
        }
        state.yaw = 0.6; state.pitch = 0;   // 恢复默认姿态
        pigGroup.rotation.y = state.yaw; pigGroup.rotation.x = state.pitch;
        pigGroup.updateMatrixWorld(true);
        mud.calibrate(dirs);
        calibDirs = dirs;
        mudTex.needsUpdate = true;
        lastCov = mud.coverage();
        if (barFill) barFill.style.width = Math.round((1 - lastCov) * 100) + '%';
      })();
      // 轮询等贴图 image 解码完成 → 挂到 uSkin
      (function pollTex() {
        if (gotMap && gotMap.image && gotMap.image.width > 4) {
          pigMat.uniforms.uSkin.value = gotMap;
          pigMat.uniforms.uSkin.value.needsUpdate = true;
          return;
        }
        setTimeout(pollTex, 120);
      })();
    }, function (err) {
      // 真模型装载失败 → 回落程序化猪（保持游戏可玩）
      var mesh = window.PWPig.build();
      var geo = new THREE.BufferGeometry();
      var nV = mesh.vtx.length / 6;
      var pos = new Float32Array(nV * 3), nrm = new Float32Array(nV * 3), octa = new Float32Array(nV * 2);
      for (var i = 0; i < nV; i++) {
        var x = mesh.vtx[i * 6], y = mesh.vtx[i * 6 + 1], z = mesh.vtx[i * 6 + 2];
        pos[i * 3] = x; pos[i * 3 + 1] = y; pos[i * 3 + 2] = z;
        nrm[i * 3] = mesh.vtx[i * 6 + 3]; nrm[i * 3 + 1] = mesh.vtx[i * 6 + 4]; nrm[i * 3 + 2] = mesh.vtx[i * 6 + 5];
        var l = Math.sqrt(x * x + y * y + z * z) || 1;
        var sum = (Math.abs(x) + Math.abs(y) + Math.abs(z)) / l;
        var ux = x / l / sum, uy = y / l / sum;
        var fz = z / l;
        if (fz < 0) {
          var ax = ux, ay = uy;
          ux = (1 - Math.abs(ay)) * (ax >= 0 ? 1 : -1);
          uy = (1 - Math.abs(ax)) * (ay >= 0 ? 1 : -1);
        }
        octa[i * 2] = ux * 0.5 + 0.5;
        octa[i * 2 + 1] = uy * 0.5 + 0.5;
      }
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
      geo.setAttribute('aOcta', new THREE.BufferAttribute(octa, 2));
      geo.setIndex(new THREE.BufferAttribute(mesh.idx, 1));
      geo.computeBoundingSphere();
      pigMesh = new THREE.Mesh(geo, pigMat);
      pigGroup.add(pigMesh);
    });

    scene.add(pigGroup);

    // 水枪（真模型，异步；失败回落 buildGun 程序化枪）
    gunGroup = buildGun();
    scene.add(gunGroup);
    window.PWAssets.loadGun(function (gunRoot) {
      scene.remove(gunGroup);
      gunGroup = gunRoot;
      scene.add(gunGroup);
    });

    // 水流 / 水花
    var sr = makeRibbonMesh((STREAM_SEG + 1) * 2 * 4 * 3);   // 每段双轴各 4 三角（横向渐变）
    streamMesh = sr.mesh; streamGeo = sr.geo; streamPos = sr.pos; streamCol = sr.col;
    scene.add(streamMesh);
    var sp = makeRibbonMesh(SPARKS * 6);
    sparkMesh = sp.mesh; sparkGeo = sp.geo; sparkPos = sp.pos; sparkCol = sp.col;
    scene.add(sparkMesh);
    initSparks();

    // 养猪场房间（地板/猪栏/谷仓墙/吊灯/道具）
    scene.add(buildFarm());
  }

  function resize() {
    var w = window.innerWidth || 1, h = window.innerHeight || 1;
    canvas.style.width = w + 'px';
    canvas.style.height = h + 'px';
    renderer.setPixelRatio(budgetPixelRatio());
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }

  function updateCamera() {
    var aspect = camera.aspect;
    // 竖屏时水平视场是瓶颈：按水平半角反推距离，保证猪身完整入画
    var vFov = FOV * Math.PI / 180;
    var hFovHalf = Math.atan(Math.tan(vFov / 2) * aspect);
    var dist = 1.55 / Math.tan(hFovHalf);   // 猪身加长后留 10% 余量
    if (dist < CAM_DIST) dist = CAM_DIST;
    // 距离越远相机越高（固定仰角）。竖屏（宽高比 < 0.59）时会升到 2.6 以上，
    // 而天花板下沿在 2.34 —— 相机穿到天花板上面，看到的只有天花板背面。
    // 修法：高度封顶在天花板下方，仰角随之压低，但相机到猪的距离不变（猪看着一样大）。
    var camY = Math.min(Math.sin(CAM_ELEV) * dist + 0.1, CAM_MAX_Y);
    var hz = Math.sqrt(Math.max(0.5, dist * dist - (camY - 0.1) * (camY - 0.1)));
    camera.position.set(0, camY, hz);
    camera.lookAt(0, -0.05, 0);
    camera.updateMatrixWorld();
  }

  // ---- 每帧更新水流 / 水花几何 ------------------------------------------------------
  var _right = new THREE.Vector3(), _up = new THREE.Vector3(), _fwd = new THREE.Vector3();
  var _anchor = new THREE.Vector3(), _aim = new THREE.Vector3(), _q = new THREE.Quaternion();
  var _Y = new THREE.Vector3(0, 1, 0);
  var _nozzle = new THREE.Vector3(), _p0 = new THREE.Vector3(), _p1 = new THREE.Vector3(), _p2 = new THREE.Vector3();
  var _ray = new THREE.Raycaster(), _ndc2 = new THREE.Vector2();

  function updateGunAndStream() {
    var e = camera.matrixWorld.elements;
    _right.set(e[0], e[1], e[2]);
    _up.set(e[4], e[5], e[6]);
    _fwd.set(-e[8], -e[9], -e[10]);
    // 锚点：视空间底部中央（握把探出画面下缘）
    _anchor.copy(camera.position)
      .addScaledVector(_up, -0.55)
      .addScaledVector(_fwd, 2.55);
    // 瞄准点：命中猪则打命中点；没命中则沿触点射线打到房间（地板/墙）上
    var hitValid = !!state.hitWorld;
    if (hitValid) _p2.set(state.hitWorld[0], state.hitWorld[1], state.hitWorld[2]);
    else {
      var lx = state.lastX !== undefined ? state.lastX : window.innerWidth / 2;
      var ly = state.lastY !== undefined ? state.lastY : window.innerHeight / 2;
      _ray.setFromCamera(_ndc2.set((lx / window.innerWidth) * 2 - 1, 1 - (ly / window.innerHeight) * 2), camera);
      var o = _ray.ray.origin, dd = _ray.ray.direction;
      var t = 12, hitY = 0;
      // 地板
      if (dd.y < -1e-4) {
        var tf = (FLOOR_Y - o.y) / dd.y;
        if (tf > 0 && tf < t) {
          var hx = o.x + dd.x * tf, hz = o.z + dd.z * tf;
          if (Math.abs(hx) < FARM_WALL - 0.1 && Math.abs(hz) < FARM_WALL - 0.1) { t = tf; hitY = FLOOR_Y; }
        }
      }
      // 四面墙（内表面）
      var WI = FARM_WALL - 0.16;
      if (dd.x > 1e-4) { var t1 = (WI - o.x) / dd.x; if (t1 > 0 && t1 < t) { t = t1; hitY = 1; } }
      if (dd.x < -1e-4) { var t2 = (-WI - o.x) / dd.x; if (t2 > 0 && t2 < t) { t = t2; hitY = 1; } }
      if (dd.z > 1e-4) { var t3 = (WI - o.z) / dd.z; if (t3 > 0 && t3 < t) { t = t3; hitY = 1; } }
      if (dd.z < -1e-4) { var t4 = (-WI - o.z) / dd.z; if (t4 > 0 && t4 < t) { t = t4; hitY = 1; } }
      _p2.copy(o).addScaledVector(dd, Math.min(t, 12));
      if (_p2.y < FLOOR_Y + 0.03) _p2.y = FLOOR_Y + 0.03;
      // 打在地板/墙上：偶发水花
      if (state.spraying && Math.random() < 0.3) {
        emitSparks([_p2.x, _p2.y, _p2.z], 1, [0, hitY > 0 ? 0.4 : 0.9, 0]);
      }
    }
    _aim.subVectors(_p2, _anchor);
    if (_aim.lengthSq() < 1e-8) _aim.set(0, 1, 0);
    _aim.normalize();
    gunGroup.position.copy(_anchor);
    _q.setFromUnitVectors(_Y, _aim);
    gunGroup.quaternion.copy(_q);
    gunGroup.scale.setScalar(0.75);
    // 出水口：真枪模型的实测枪口（wrapper 局部 → 世界）；回落枪用轴向近似
    if (gunGroup.userData && gunGroup.userData.muzzle) {
      _nozzle.copy(gunGroup.userData.muzzle);
      gunGroup.localToWorld(_nozzle);
    } else {
      _nozzle.copy(_anchor).addScaledVector(_aim, 0.26 * 0.75);
    }

    // 水流条带（十字双带）：命中猪打猪身，打空时射向空中并受重力下坠、远端散成水雾
    // 横截面用「左透明-中亮-右透明」三顶点渐变，避免激光线感
    var n = 0;
    if (state.spraying) {
      var now = (typeof performance !== 'undefined' ? performance.now() : Date.now()) * 0.001;
      _p0.copy(_nozzle);
      _p1.copy(_p0).add(_p2).multiplyScalar(0.5);
      if (hitValid) {
        _p1.y += 0.30;                     // 打中猪：轻微上抛弧
      } else {
        _p1.y += 0.06;
        _p2.y -= 0.35;                     // 打空：末端受重力下坠
      }
      var prevR = null, prevU = null;
      for (var i = 0; i <= STREAM_SEG; i++) {
        var t = i / STREAM_SEG, mt = 1 - t;
        var x = mt * mt * _p0.x + 2 * mt * t * _p1.x + t * t * _p2.x;
        var y = mt * mt * _p0.y + 2 * mt * t * _p1.y + t * t * _p2.y;
        var z = mt * mt * _p0.z + 2 * mt * t * _p1.z + t * t * _p2.z;
        // 湍流：两路正弦叠加，越远抖动越明显（水柱散开感）
        var wob = (hitValid ? 0.004 : 0.007) + (hitValid ? 0.009 : 0.020) * t;
        var ox = (Math.sin(now * 10.5 + t * 9.0) + 0.5 * Math.sin(now * 17.3 + t * 23.0)) * wob;
        var oy = (Math.cos(now * 9.1 + t * 8.0) + 0.5 * Math.sin(now * 13.7 + t * 19.0)) * wob;
        x += _right.x * ox + _up.x * oy;
        y += _right.y * ox + _up.y * oy;
        z += _right.z * ox + _up.z * oy;
        var w = (hitValid ? 0.011 : 0.013) + (hitValid ? 0.016 : 0.030) * t;
        var a = 0.55 * (1 - t * 0.45);
        if (!hitValid) a = 0.50 * (1 - t) * (1 - t * 0.35);          // 打空：远端淡出（水雾化）
        else a *= 0.88 + 0.12 * Math.sin(now * 21 + t * 37);          // 命中：轻微流动闪烁
        var cMid = [0.85, 0.93, 1.0, a];
        var cEdge = [0.85, 0.93, 1.0, 0];
        var mid = [x, y, z];
        var rNow = {
          L: [x - _right.x * w, y - _right.y * w, z - _right.z * w],
          R: [x + _right.x * w, y + _right.y * w, z + _right.z * w],
          C: mid
        };
        var uNow = {
          L: [x - _up.x * w, y - _up.y * w, z - _up.z * w],
          R: [x + _up.x * w, y + _up.y * w, z + _up.z * w],
          C: mid
        };
        if (prevR) {
          // 沿 right 轴的横向带
          n = pushTri(n, prevR.L, prevR.C, rNow.C, cEdge, cMid, cMid);
          n = pushTri(n, prevR.L, rNow.C, rNow.L, cEdge, cMid, cEdge);
          n = pushTri(n, prevR.C, prevR.R, rNow.R, cMid, cEdge, cEdge);
          n = pushTri(n, prevR.C, rNow.R, rNow.C, cMid, cEdge, cMid);
          // 沿 up 轴的纵向带
          n = pushTri(n, prevU.L, prevU.C, uNow.C, cEdge, cMid, cMid);
          n = pushTri(n, prevU.L, uNow.C, uNow.L, cEdge, cMid, cEdge);
          n = pushTri(n, prevU.C, prevU.R, uNow.R, cMid, cEdge, cEdge);
          n = pushTri(n, prevU.C, uNow.R, uNow.C, cMid, cEdge, cMid);
        }
        prevR = rNow; prevU = uNow;
      }
    }
    zeroRest(streamPos, streamCol, n);
    streamGeo.attributes.position.needsUpdate = true;
    streamGeo.attributes.aColor.needsUpdate = true;
    streamGeo.setDrawRange(0, n / 3);
  }
  // 三顶点各自带色（水柱横截面渐变用）
  function pushTri(n, p1, p2, p3, c1, c2, c3) {
    var P = streamPos, C = streamCol;
    var pts = [p1, p2, p3], cols = [c1, c2, c3];
    for (var k = 0; k < 3; k++) {
      P[n] = pts[k][0]; P[n + 1] = pts[k][1]; P[n + 2] = pts[k][2];
      var o = (n / 3) * 4;
      C[o] = cols[k][0]; C[o + 1] = cols[k][1]; C[o + 2] = cols[k][2]; C[o + 3] = cols[k][3];
      n += 3;
    }
    return n;
  }
  function zeroRest(P, C, n) {
    for (var i = n; i < P.length; i += 3) { P[i] = 0; P[i + 1] = -99; P[i + 2] = 0; }
    for (var j = (n / 3) * 4; j < C.length; j += 4) C[j + 3] = 0;
  }

  function updateSparks(dt) {
    var n = 0;
    for (var i = 0; i < SPARKS; i++) {
      var s = sparks[i];
      if (s.life <= 0) continue;
      s.life -= dt;
      if (s.life <= 0) continue;
      s.vy -= 6.5 * dt;
      s.x += s.vx * dt; s.y += s.vy * dt; s.z += s.vz * dt;
      var a = Math.min(1, s.life * 3) * 0.8;
      var sz = 0.022;
      var c = [0.85, 0.94, 1.0, a];
      n = pushSpark(n, [s.x - sz, s.y - sz, s.z], [s.x + sz, s.y - sz, s.z], [s.x + sz, s.y + sz, s.z], c);
      n = pushSpark(n, [s.x - sz, s.y - sz, s.z], [s.x + sz, s.y + sz, s.z], [s.x - sz, s.y + sz, s.z], c);
    }
    zeroRest(sparkPos, sparkCol, n);
    sparkGeo.attributes.position.needsUpdate = true;
    sparkGeo.attributes.aColor.needsUpdate = true;
    sparkGeo.setDrawRange(0, n / 3);
  }
  function pushSpark(n, a, b, c, col) {
    var P = sparkPos, C = sparkCol;
    var pts = [a, b, c];
    for (var k = 0; k < 3; k++) {
      P[n] = pts[k][0]; P[n + 1] = pts[k][1]; P[n + 2] = pts[k][2];
      C[(n / 3) * 4] = col[0]; C[(n / 3) * 4 + 1] = col[1]; C[(n / 3) * 4 + 2] = col[2]; C[(n / 3) * 4 + 3] = col[3];
      n += 3;
    }
    return n;
  }

  // ---- 主循环 -----------------------------------------------------------------------
  var lastT = 0, rafId = 0, running = false, lastDt = 0.016;
  var barFill = document.getElementById('barFill');
  var doneModal = document.getElementById('doneModal');
  var doneText = document.getElementById('doneText');
  var lastCov = 1;

  // 进度条刷新 + 结算判定（帧循环与自动化测试共用）
  // 结算双闸：泥量占比 < 3% 且最重残泥 < WORST_MAX（深色斑尽量让玩家自己洗掉）；
  // 达标瞬间 rinse 冲掉可达薄膜，让画面与「洗得真干净」一致。
  // 但深斑闸不能是死门槛：深斑常藏在肚皮 / 下巴底下，正面怎么冲都够不到，玩家"明明洗满了
  // 却不结算"。所以泥量达标后再给 LOW_GRACE 秒宽限，深斑还在也照样判洗净（rinse 会把它一起冲掉）
  var lowT = 0;                 // 泥量低于阈值后累计的秒数
  function updateProgressAndDone() {
    if (state.done) return;    // 已结算:进度条停在 100%,别再被 rinse 后的 0 泥量刷成 99%
    var cov = mud.coverage();
    if (Math.abs(cov - lastCov) > 0.002) {
      lastCov = cov;
      // 结算前封顶 99%：还有深色残泥时进度条不能先满，避免「满了却不结算」的困惑
      var pct = Math.round((1 - cov) * 100);
      if (barFill) barFill.style.width = Math.min(99, pct) + '%';
    }
    // 卡关提示:泥量已经很少、但还有深斑没洗掉 —— 多半在肚子 / 下巴底下,正面怎么冲都够不到。
    // 实测通关卡在这里最容易让人以为"坏了",所以覆盖率一低就提醒翻面,给玩家机会自己冲掉
    if (!state.hinted && cov < 0.08 && mud.worst() >= WORST_MAX) {
      state.hinted = true;
      setTip('还有一块深色泥斑！翻个面，把肚子和下巴底下也冲冲', true);
    }
    if (cov < DONE_THRESHOLD) {
      lowT += lastDt;
      if (mud.worst() < WORST_MAX || lowT > LOW_GRACE) {
        mud.rinse();
        mudTex.needsUpdate = true;
        if (barFill) barFill.style.width = '100%';
        onWashed();
      }
    } else {
      lowT = 0;
    }
  }

  var tipEl = document.getElementById('tip');
  var TIP_DEFAULT = tipEl ? tipEl.textContent : '';
  function setTip(text, hot) {
    if (!tipEl) return;
    tipEl.textContent = text;
    tipEl.className = hot ? 'tip hot' : 'tip';
  }

  function frame(t) {
    if (!running) return;
    rafId = requestAnimationFrame(frame);
    var dt = Math.min(0.05, (t - lastT) / 1000 || 0.016);
    lastT = t; lastDt = dt;

    pigGroup.rotation.y = state.yaw;
    pigGroup.rotation.x = state.pitch;
    pigGroup.updateMatrixWorld(true);
    updateCamera();

    // 真猪模型尚未装载完：渲染场景但跳过泥逻辑
    if (!pigMesh) {
      updateGunAndStream();
      updateSparks(dt);
      renderer.render(scene, camera);
      return;
    }

    if (state.spraying && state.hitLocal) {
      washAt(state.hitLocal, SPRAY_RADIUS * 0.8, SPRAY_STRENGTH * dt * 22);
    }
    if (mud.dirty.x1 >= 0) mudTex.needsUpdate = true;
    updateProgressAndDone();

    pigMat.uniforms.uEyeWorld.value.copy(camera.position);
    var u = pigMat.uniforms.uHit.value;
    if (state.spraying && state.hitLocal) { u.set(state.hitLocal[0], state.hitLocal[1], state.hitLocal[2], 1); }
    else u.w = 0;

    updateGunAndStream();
    updateSparks(dt);
    renderer.render(scene, camera);
  }

  function onWashed() {
    state.done = true;
    state.spraying = false;
    sprayOff();
    state.washed++;
    PWPlatform.vibrate(true);
    blip(660, 0.18, 'sine', 0.14);
    setTimeout(function () { blip(880, 0.25, 'sine', 0.12); }, 140);
    if (doneText) doneText.textContent = '第 ' + state.washed + ' 头小猪焕然一新。';
    if (doneModal) doneModal.className = 'modal show';
    PWPlatform.retention(true);
    PWPlatform.save('washed', state.washed);
  }

  var calibDirs = null;   // 可达性标定方向集（loadPig 后缓存，nextPig 复用）

  function nextPig() {
    state.seed++;
    state.done = false;
    state.hinted = false;
    lowT = 0;
    setTip(TIP_DEFAULT, false);
    state.hitLocal = null; state.hitWorld = null;
    mud.generate(state.seed);
    if (calibDirs) { mud.calibrate(calibDirs); }
    mudTex.needsUpdate = true;
    lastCov = mud.coverage();
    if (barFill) barFill.style.width = Math.round((1 - lastCov) * 100) + '%';
    if (doneModal) doneModal.className = 'modal';
    PWPlatform.retention(false);
  }

  // ---- 启动 -------------------------------------------------------------------------
  function start() {
    if (!THREE) { showFallback(); return; }
    try {
      renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: true, alpha: true });
    } catch (e) { showFallback(); return; }
    if (!renderer.getContext()) { showFallback(); return; }
    renderer.setClearColor(0x000000, 0);

    buildScene();
    resize();
    updateCamera();

    canvas.addEventListener('pointerdown', function (e) { e.preventDefault(); onDown(e.clientX, e.clientY); });
    window.addEventListener('pointermove', function (e) { onMove(e.clientX, e.clientY); });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    window.addEventListener('resize', resize);

    var btnNext = document.getElementById('btnNext');
    if (btnNext) btnNext.addEventListener('click', nextPig);
    var btnShare = document.getElementById('btnShare');
    if (btnShare) btnShare.addEventListener('click', function () { PWPlatform.share(); });
    var btnReward = document.getElementById('btnReward');
    if (btnReward) btnReward.addEventListener('click', function () { PWPlatform.reward(); });
    var btnFollow = document.getElementById('btnFollow');
    if (btnFollow) btnFollow.addEventListener('click', function () { PWPlatform.follow(); });

    document.addEventListener('visibilitychange', function () {
      if (document.hidden) {
        running = false;
        if (rafId) cancelAnimationFrame(rafId);
        sprayOff();
        PWPlatform.keepScreenOn(false);
      } else {
        lastT = performance.now();
        running = true;
        rafId = requestAnimationFrame(frame);
        PWPlatform.keepScreenOn(true);
      }
    });

    canvas.addEventListener('webglcontextlost', function (e) {
      e.preventDefault();
      running = false;
      if (rafId) cancelAnimationFrame(rafId);
      showFallback();
    });

    PWPlatform.init(function () {
      PWPlatform.keepScreenOn(true);
      PWPlatform.load('washed', 0, function (n) { state.washed = n || 0; });
      // 平台按钮只在能力存在时显示:浏览器 / 低版本里不画,免得出现点了没反应的按钮
      var bf = document.getElementById('btnFollow');
      if (bf && !PWPlatform.canFollow()) bf.style.display = 'none';
      var br = document.getElementById('btnReward');
      if (br && !PWPlatform.canReward()) br.style.display = 'none';
      var bs = document.getElementById('btnShare');
      if (bs && !PWPlatform.canShare()) bs.style.display = 'none';
    });

    running = true;
    lastT = performance.now();
    rafId = requestAnimationFrame(frame);
  }

  // 调试钩子：自动化测试用（pick/泥遮罩/姿态/相机），不影响正式逻辑
  window.PWApp = {
    start: start,
    pick: function (px, py) { return pick(px, py); },
    mud: function () { return mud; },
    state: function () { return state; },
    camera: function () { return camera; },
    pig: function () { return pigGroup; },
    progress: updateProgressAndDone,
    project: function (local) {
      var v = new THREE.Vector3(local[0], local[1], local[2]);
      pigGroup.localToWorld(v);
      v.project(camera);
      return [Math.round((v.x * 0.5 + 0.5) * (window.innerWidth || 1)),
              Math.round((1 - (v.y * 0.5 + 0.5)) * (window.innerHeight || 1))];
    }
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
