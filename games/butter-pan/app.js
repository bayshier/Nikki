// ============================================================================
// app.js —— 平底锅黄油 涂满计时挑战
// 拖动屏幕倾斜锅子，黄油滑动融化涂满锅底；圆 → 方 → 心 三口锅，总时长定胜负
// 调试钩子 window.BPApp.{state,tilt,butter,cov,progress,level,time,phase,skip}
// ============================================================================
(function () {
  'use strict';
  // 启动期错误兜底：boot 断在哪里直接可见（正式保留，方便真机排查）
  window.__bpErr = [];
  window.addEventListener('error', function (e) {
    window.__bpErr.push((e.message || 'err') + ' @' + (e.filename || '').split('/').pop() + ':' + e.lineno);
  });

  // ---- 常量 ------------------------------------------------------------------
  var MAX_TILT = 0.22;        // 锅最大倾角（弧度）——太大时黄油甩荡跟不上手势
  var TILT_K = 0.0042;        // 拖动像素 → 倾角
  var GRAV = 8.5;             // 有效重力（世界单位/s²）——加快滑动响应
  var DRY_FRIC = 3.0;         // 干锅面线性阻尼（未涂处拖底，稳态 ~0.6）
  var WET_FRIC = 0.75;        // 油膜面线性阻尼（稳态 ~2.5，涂过的地方明显更快）
  var RESTIT = 0.22;          // 撞壁反弹
  var BUTTER_SIZE = 0.21;     // 黄油块边长
  var STAMP_R = 0.165;        // 涂抹章半径（世界单位）
  var DONE_COV = 0.90;        // 判过关的覆盖率（剩量提示会引导玩家继续涂）
  var HINT_COV = 0.78;        // 剩量提示的覆盖率门槛
  var HINT_IDLE = 1.6;        // 停止新增涂抹多久后提示（秒）
  var STUCK_IDLE = 5.0;       // 软锁保护：覆盖率 ≥ DONE_COV-5% 且停手这么久，直接判过（秒）
  var SWAP_T = 0.9;           // 换锅闪光时长（秒）
  var PAN_LABELS = ['圆锅', '方锅', '心形锅'];

  // ---- 全局状态 ----------------------------------------------------------------
  var canvas, renderer, scene, camera;
  var panGroup;               // 锅（地板+壁+柄），倾斜就转它
  var panFloorMesh, panWallMesh, panHandleMesh, flashRing;
  var butterMesh, butterCore; // 黄油组 + 内芯（缩放做融化）
  var floorPaint = null;      // {tex, roughTex, paint}
  var coat = null;            // BPCoat
  var dirBall = null;         // 方向指示球（HUD，屏幕空间不随锅转）
  var dirCanvas, dirCtx;      // 指示器 2D 画布
  var state = {
    phase: 'title',           // title | play | swap | done
    level: 0,
    t: 0,                     // 计时（秒）
    started: false,
    swapT: 0,
    // 倾斜
    tiltX: 0, tiltZ: 0, tgtX: 0, tgtZ: 0,
    dragId: null, dragX: 0, dragY: 0,
    keyL: false, keyR: false, keyU: false, keyD: false,
    // 黄油（锅本地 XZ；形状坐标 sy = -z）
    bx: 0, bz: 0, vx: 0, vz: 0,
    prevSX: 0, prevSZ: 0,     // 上一帧形状坐标（盖章插值）
    speed: 0,
    lastCoatT: -10,
    hintOn: false,
    spin: 0,
    squash: 0,                // 撞壁压扁量（0-1，弹性回弹）
    newCoat: 0,               // 新鲜涂抹量（驱动滋滋声与油迹高亮）
    panTimes: [],             // 每口锅用时（秒，结算展示）
    melt: 1                   // 黄油剩余量 1→0.35（随覆盖率融化）
  };
  var best = null;
  var audio = null;

  // ---- 启动 --------------------------------------------------------------------
  function boot() {
    canvas = document.getElementById('cv');
    try {
      renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: true, alpha: false });
    } catch (e) {
      document.getElementById('fallback').classList.add('show');
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputEncoding = THREE.sRGBEncoding;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.92;
    scene = new THREE.Scene();
    scene.background = new THREE.Color(0xdfd8ce);
    camera = new THREE.PerspectiveCamera(38, 1, 0.1, 40);
    camera.position.set(0, 5.55, 3.45);
    camera.lookAt(0, -0.1, 0.1);

    buildScene();
    window.PWPlatform.init(function () {
      window.PWPlatform.load('bp_best', null, function (v) {
        if (typeof v === 'number' && v > 0) {
          best = v;
          var row = document.getElementById('bestRow');
          var bt = document.getElementById('bestTimeTitle');
          if (row) row.style.display = '';
          if (bt) bt.textContent = fmt(best / 1000);
        }
      });
      // 平台按钮只在能力存在时显示:浏览器 / 低版本里不画,免得出现点了没反应的按钮
      // (版本号是异步解析出来的,所以要等 init 回调再判)
      gatePlatformButton('btnFollow', window.PWPlatform.canFollow && window.PWPlatform.canFollow());
      gatePlatformButton('btnShare', window.PWPlatform.canShare());
      gatePlatformButton('btnReward', window.PWPlatform.canReward());
    });

    bindInput();
    window.addEventListener('resize', resize);
    resize();
    showTitle();
    requestAnimationFrame(loop);
  }

  // ---- 环境贴图：程序化厨房 PMREM（金属锅体/黄油光泽的反射来源） ----------------
  function buildEnvMap() {
    var sc = document.createElement('canvas');
    sc.width = 128; sc.height = 64;
    var g = sc.getContext('2d');
    // 上亮下暗的厨房渐变 + 几个「窗光」亮斑，给金属拉出可读的高光
    var grad = g.createLinearGradient(0, 0, 0, 64);
    grad.addColorStop(0, '#fffdf6');
    grad.addColorStop(0.5, '#e8e2d8');
    grad.addColorStop(1, '#8a8478');
    g.fillStyle = grad;
    g.fillRect(0, 0, 128, 64);
    g.fillStyle = 'rgba(255,255,255,0.95)';
    g.fillRect(16, 6, 26, 14);
    g.fillRect(84, 10, 20, 10);
    g.fillStyle = 'rgba(255,214,140,0.6)';
    g.fillRect(48, 30, 32, 10);
    var tex = new THREE.CanvasTexture(sc);
    tex.mapping = THREE.EquirectangularReflectionMapping;
    tex.encoding = THREE.sRGBEncoding;
    var pmrem = new THREE.PMREMGenerator(renderer);
    var envRT = pmrem.fromEquirectangular(tex);
    pmrem.dispose();
    tex.dispose();
    return envRT.texture;
  }

  // ---- 场景 --------------------------------------------------------------------
  function buildScene() {
    var amb = new THREE.AmbientLight(0xffffff, 0.52);
    scene.add(amb);
    var sun = new THREE.DirectionalLight(0xfff4e0, 0.95);
    sun.position.set(2.4, 6.5, 2.2);
    scene.add(sun);
    var warm = new THREE.PointLight(0xffd9a0, 0.5, 12);
    warm.position.set(-1.6, 3.4, 1.4);
    scene.add(warm);
    // 冷补光：给金属锅壁另一侧拉出高光条
    var fill = new THREE.DirectionalLight(0xdce8ff, 0.35);
    fill.position.set(-3, 4.5, -1.5);
    scene.add(fill);

    var env = buildEnvMap();
    scene.environment = env;

    // 瓷砖墙
    var wall = new THREE.Mesh(
      new THREE.PlaneGeometry(16, 9),
      new THREE.MeshStandardMaterial({ map: window.BPTextures.tileWall(), roughness: 0.9 })
    );
    wall.position.set(0, 2.2, -4.4);
    scene.add(wall);

    // 木台面 + 黑色玻璃灶面板（台面材质色压一点暖,不然贴图经 ACES 会发白）
    var table = new THREE.Mesh(
      new THREE.BoxGeometry(9, 0.5, 6),
      new THREE.MeshStandardMaterial({ map: window.BPTextures.wood(), color: 0xe2ccb0, roughness: 0.82 })
    );
    table.position.set(0, -0.56, 0.6);
    scene.add(table);
    var stove = new THREE.Mesh(
      new THREE.BoxGeometry(3.2, 0.07, 2.7),
      new THREE.MeshStandardMaterial({ color: 0x141517, roughness: 0.28, metalness: 0.55 })
    );
    stove.position.set(0, -0.275, 0.05);
    scene.add(stove);

    // 灶架：圆环 + 三根短柱
    var grateMat = new THREE.MeshStandardMaterial({ color: 0x3c3f42, roughness: 0.5, metalness: 0.6 });
    var ring = new THREE.Mesh(new THREE.TorusGeometry(1.32, 0.05, 10, 40), grateMat);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = -0.16;
    scene.add(ring);
    for (var i = 0; i < 3; i++) {
      var a = (i / 3) * Math.PI * 2 + 0.5;
      var leg = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.045, 0.1, 8), grateMat);
      leg.position.set(Math.cos(a) * 1.0, -0.22, Math.sin(a) * 1.0);
      scene.add(leg);
    }

    // 锅影：灶面上的暗圆（不随锅转——锅倾斜时影子不动=强倾斜暗示）。
    // 用径向渐变做软边,以前是硬边圆片,像贴了张黑纸
    var shC = document.createElement('canvas'); shC.width = shC.height = 128;
    var shX = shC.getContext('2d');
    var grad = shX.createRadialGradient(64, 64, 10, 64, 64, 64);
    grad.addColorStop(0, 'rgba(0,0,0,0.55)');
    grad.addColorStop(0.55, 'rgba(0,0,0,0.38)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    shX.fillStyle = grad; shX.fillRect(0, 0, 128, 128);
    var shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(2.9, 2.9),
      new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(shC), transparent: true, depthWrite: false })
    );
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.set(0, -0.235, 0.02);
    shadow.scale.set(1, 0.86, 1);
    scene.add(shadow);

    panGroup = new THREE.Group();
    scene.add(panGroup);
    butterMesh = makeButter(env);
    panGroup.add(butterMesh);
    flashRing = new THREE.Mesh(
      new THREE.RingGeometry(0.9, 1.0, 48),
      new THREE.MeshBasicMaterial({ color: 0xfff2c0, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false })
    );
    flashRing.rotation.x = -Math.PI / 2;
    flashRing.position.y = 0.3;
    flashRing.renderOrder = 5;
    panGroup.add(flashRing);

    loadPan(0);
  }

  // ---- 黄油块：圆角长方体 ---------------------------------------------------------
  // 用带斜角的挤出几何做真正的圆角(以前是普通 Box,看着像一块黄肥皂);表面低粗糙度 +
  // 一点自发光,像刚从冰箱拿出来开始发亮的那种润
  function makeButter(env) {
    var S = BUTTER_SIZE, H = S * 0.62, R = S * 0.2, B = S * 0.07, hw = S / 2 - B;
    var sh = new THREE.Shape();
    sh.moveTo(-hw + R, -hw);
    sh.lineTo(hw - R, -hw); sh.quadraticCurveTo(hw, -hw, hw, -hw + R);
    sh.lineTo(hw, hw - R); sh.quadraticCurveTo(hw, hw, hw - R, hw);
    sh.lineTo(-hw + R, hw); sh.quadraticCurveTo(-hw, hw, -hw, hw - R);
    sh.lineTo(-hw, -hw + R); sh.quadraticCurveTo(-hw, -hw, -hw + R, -hw);
    var g = new THREE.ExtrudeGeometry(sh, {
      depth: H - 2 * B, bevelEnabled: true, bevelThickness: B, bevelSize: B - 0.002,
      bevelSegments: 5, curveSegments: 8
    });
    g.rotateX(-Math.PI / 2);               // 挤出方向转到 Y 轴,块躺平
    g.translate(0, H / 2, 0);              // 几何中心落到原点
    var m = new THREE.MeshStandardMaterial({
      color: 0xf39a14,                  // 深一档的奶黄:ACES 色调映射会把亮色冲白,起点要够饱和
      roughness: 0.16,
      metalness: 0.0,
      envMap: env,
      envMapIntensity: 0.3,
      emissive: 0x5c3a00,
      emissiveIntensity: 0.22
    });
    var mesh = new THREE.Mesh(g, m);       // 几何中心在原点,离地高度由 update 按融化程度摆(app.js 稍后)
    var grp = new THREE.Group();
    butterCore = mesh;
    grp.add(mesh);
    return grp;
  }

  // 装第 level 口锅：重建地板/锅壁/柄/涂抹掩膜
  function loadPan(level) {
    var shape = window.BPShapes.entries[level];
    _dyn.coat = null; _dyn.melt = -1; _dyn.pts = null;   // 动态轮廓缓存失效
    while (panGroup.children.length) {
      var c = panGroup.children.pop();
      if (c.geometry) c.geometry.dispose();
    }
    panGroup.add(butterMesh);
    panGroup.add(flashRing);

    coat = new window.BPCoat(shape);
    // 锅底：ShapeGeometry + 自定义 UV 对齐掩膜画布
    var pts = shape.pts;
    var shp = new THREE.Shape();
    var b = shape.bounds;
    for (var i = 0; i < pts.length; i++) {
      if (i === 0) shp.moveTo(pts[i][0], pts[i][1]);
      else shp.lineTo(pts[i][0], pts[i][1]);
    }
    var floorGeo = new THREE.ShapeGeometry(shp, 24);
    var uv = floorGeo.attributes.uv;
    var pos = floorGeo.attributes.position;
    for (i = 0; i < uv.count; i++) {
      uv.setXY(i, 0.5 + pos.getX(i) / (2 * b.half), 0.5 + pos.getY(i) / (2 * b.half));
    }
    var floorMat = new THREE.MeshStandardMaterial({
      map: null, roughnessMap: null, roughness: 1.0, metalness: 0.42,
      envMapIntensity: 0.75,
      emissive: 0xffffff, emissiveIntensity: 0
    });
    floorPaint = window.BPTextures.panFloor(coat);
    floorMat.map = floorPaint.tex;
    floorMat.roughnessMap = floorPaint.roughTex;
    floorMat.emissiveMap = floorPaint.tex;
    panFloorMesh = new THREE.Mesh(floorGeo, floorMat);
    panFloorMesh.rotation.x = -Math.PI / 2;   // 形状 y → 世界 -z
    panGroup.add(panFloorMesh);

    // 锅壁：外轮廓扩 5% 为外形，内轮廓为孔，挤出 0.14（亮钢外圈）
    var outer = scaledPts(pts, shape.wallScale);
    var wallShape = new THREE.Shape(outer.map(function (p) { return new THREE.Vector2(p[0], p[1]); }));
    var holePath = new THREE.Path(pts.map(function (p) { return new THREE.Vector2(p[0], p[1]); }));
    wallShape.holes.push(holePath);
    var wallGeo = new THREE.ExtrudeGeometry(wallShape, { depth: 0.14, bevelEnabled: false, curveSegments: 6 });
    var wallMat = new THREE.MeshStandardMaterial({
      color: 0x3a3d40, roughness: 0.24, metalness: 0.92,
      envMapIntensity: 1.15
    });
    panWallMesh = new THREE.Mesh(wallGeo, wallMat);
    panWallMesh.rotation.x = -Math.PI / 2;
    panWallMesh.position.y = 0.01;
    panGroup.add(panWallMesh);

    // 锅沿亮钢圈：轮廓再外扩一点压扁的环形 lip（Real pan 的卷边）
    var lipOuter = scaledPts(pts, shape.wallScale * 1.035);
    var lipShape = new THREE.Shape(lipOuter.map(function (p) { return new THREE.Vector2(p[0], p[1]); }));
    var lipHole = new THREE.Path(outer.map(function (p) { return new THREE.Vector2(p[0], p[1]); }));
    lipShape.holes.push(lipHole);
    var lipGeo = new THREE.ExtrudeGeometry(lipShape, { depth: 0.035, bevelEnabled: true, bevelThickness: 0.02, bevelSize: 0.02, bevelSegments: 2, curveSegments: 6 });
    var lipMat = new THREE.MeshStandardMaterial({
      color: 0xd9dde2, roughness: 0.16, metalness: 1.0,
      envMapIntensity: 1.5
    });
    var lip = new THREE.Mesh(lipGeo, lipMat);
    lip.rotation.x = -Math.PI / 2;
    lip.position.y = 0.145;
    panGroup.add(lip);

    // 柄：黑电木 + 金属座 + 两颗铆钉，朝镜头（世界 +z = 形状 -y 的 min 侧）
    var handleZ = -b.minY + 0.55;
    var handleGrp = new THREE.Group();
    var handle = new THREE.Mesh(
      new THREE.BoxGeometry(0.185, 0.05, 1.05),
      new THREE.MeshStandardMaterial({ color: 0x17181b, roughness: 0.38, metalness: 0.35, envMapIntensity: 0.6 })
    );
    handle.position.set(0, 0.055, handleZ);
    handleGrp.add(handle);
    // 柄根部的金属三角座（接锅壁）
    var mount = new THREE.Mesh(
      new THREE.BoxGeometry(0.22, 0.075, 0.3),
      new THREE.MeshStandardMaterial({ color: 0xb9bec4, roughness: 0.22, metalness: 1.0, envMapIntensity: 1.4 })
    );
    mount.position.set(0, 0.06, -b.minY + 0.14);
    handleGrp.add(mount);
    // 两颗铆钉
    for (i = 0; i < 2; i++) {
      var rivet = new THREE.Mesh(
        new THREE.CylinderGeometry(0.022, 0.022, 0.025, 10),
        new THREE.MeshStandardMaterial({ color: 0xe4e8ec, roughness: 0.14, metalness: 1.0, envMapIntensity: 1.6 })
      );
      rivet.position.set(i === 0 ? -0.05 : 0.05, 0.085, -b.minY + 0.09);
      handleGrp.add(rivet);
    }
    panHandleMesh = handleGrp;
    panGroup.add(handleGrp);

    // 黄油归位（倾角也回平，保证每口锅从水平开局；黄油恢复满块）
    state.bx = 0; state.bz = 0; state.vx = 0; state.vz = 0;
    state.prevSX = 0; state.prevSZ = 0;
    state.tiltX = 0; state.tiltZ = 0; state.tgtX = 0; state.tgtZ = 0;
    state.dragId = null;
    state.hintOn = false;
    state.lastCoatT = -10;
    state.melt = 1;
    butterMesh.visible = true;
    butterMesh.position.set(0, 0, 0);
    butterMesh.rotation.y = 0;
    if (butterCore) { butterCore.scale.set(1, 1, 1); }

    var el = document.getElementById('panLabel');
    if (el) el.textContent = PAN_LABELS[level];
  }

  function scaledPts(pts, k) {
    var cx = 0, cy = 0, i;
    for (i = 0; i < pts.length; i++) { cx += pts[i][0]; cy += pts[i][1]; }
    cx /= pts.length; cy /= pts.length;
    var out = [];
    for (i = 0; i < pts.length; i++) out.push([cx + (pts[i][0] - cx) * k, cy + (pts[i][1] - cy) * k]);
    return out;
  }

  // 锅外轮廓（含壁厚）沿锅本地方向 (dx,dz) 的支撑半径：轮廓点到锅心的最远投影。
  // 形状点 (sx,sy) 在锅本地是 (sx,-sy)；低侧方向 = (-tz, tx)/|t|（tiltZ>0 → -x，tiltX>0 → +z）
  function outlineSupport(dx, dz) {
    var shape = window.BPShapes.entries[state.level];
    var k = shape.wallScale;
    var r = 0;
    for (var i = 0; i < shape.pts.length; i++) {
      var d = (shape.pts[i][0] * dx - shape.pts[i][1] * dz) * k;
      if (d > r) r = d;
    }
    return r;
  }
  function rimRadiusLow(tz, tx) {
    var m = Math.sqrt(tz * tz + tx * tx);
    return outlineSupport(-tz / m, tx / m);
  }

  // ---- 输入 --------------------------------------------------------------------
  function bindInput() {
    canvas.addEventListener('pointerdown', function (e) {
      unlockAudio();
      if (state.phase !== 'play') return;
      state.dragId = e.pointerId;
      state.dragX = e.clientX; state.dragY = e.clientY;
      startTimer();
      if (canvas.setPointerCapture) { try { canvas.setPointerCapture(e.pointerId); } catch (err) {} }
    });
    canvas.addEventListener('pointermove', function (e) {
      if (e.pointerId !== state.dragId || state.phase !== 'play') return;
      var dx = e.clientX - state.dragX, dy = e.clientY - state.dragY;
      state.dragX = e.clientX; state.dragY = e.clientY;
      state.tgtZ = clamp(state.tgtZ - dx * TILT_K, MAX_TILT);   // 右拖 → 向 +x 滚（rotZ 负）
      state.tgtX = clamp(state.tgtX + dy * TILT_K, MAX_TILT);   // 下拖 → 向镜头滚（rotX 正）
      startTimer();
    });
    function endDrag(e) {
      if (e.pointerId !== state.dragId) return;
      state.dragId = null;
      state.tgtX = 0; state.tgtZ = 0;
    }
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
    window.addEventListener('keydown', function (e) {
      var k = e.key;
      if (k === 'ArrowLeft') { state.keyL = true; startTimer(); }
      if (k === 'ArrowRight') { state.keyR = true; startTimer(); }
      if (k === 'ArrowUp') { state.keyU = true; startTimer(); }
      if (k === 'ArrowDown') { state.keyD = true; startTimer(); }
      unlockAudio();
    });
    window.addEventListener('keyup', function (e) {
      if (e.key === 'ArrowLeft') state.keyL = false;
      if (e.key === 'ArrowRight') state.keyR = false;
      if (e.key === 'ArrowUp') state.keyU = false;
      if (e.key === 'ArrowDown') state.keyD = false;
    });
  }

  function clamp(v, m) { return v < -m ? -m : (v > m ? m : v); }

  function startTimer() {
    if (!state.started && state.phase === 'play') {
      state.started = true;
      window.PWPlatform.keepScreenOn(true);
    }
  }

  // ---- 音效（WebAudio 合成：煎滋声 + 过关叮） ---------------------------------
  function unlockAudio() {
    if (audio) { if (audio.ctx.state === 'suspended') audio.ctx.resume(); return; }
    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    var ctx = new Ctx();
    // 滋滋声：噪声 → 带通 → 增益随速度
    var len = ctx.sampleRate * 1.2;
    var buf = ctx.createBuffer(1, len, ctx.sampleRate);
    var d = buf.getChannelData(0);
    for (var i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    var src = ctx.createBufferSource();
    src.buffer = buf; src.loop = true;
    var bp = ctx.createBiquadFilter();
    bp.type = 'bandpass'; bp.frequency.value = 5200; bp.Q.value = 0.6;
    var lp = ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 6800;
    var gain = ctx.createGain();
    gain.gain.value = 0;
    src.connect(bp); bp.connect(lp); lp.connect(gain); gain.connect(ctx.destination);
    src.start();
    audio = { ctx: ctx, gain: gain };
  }

  function ding() {
    if (!audio) return;
    var ctx = audio.ctx, t = ctx.currentTime;
    [880, 1318.5].forEach(function (f, i) {
      var o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'sine'; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t + i * 0.09);
      g.gain.exponentialRampToValueAtTime(0.22, t + i * 0.09 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.09 + 0.7);
      o.connect(g); g.connect(ctx.destination);
      o.start(t + i * 0.09); o.stop(t + i * 0.09 + 0.75);
    });
  }

  // 撞壁咚声：低频正弦快速衰减（软碰闷响）
  function thud(strength) {
    if (!audio) return;
    var ctx = audio.ctx, t = ctx.currentTime;
    var o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(160, t);
    o.frequency.exponentialRampToValueAtTime(70, t + 0.09);
    var v = 0.08 + 0.16 * Math.min(1, strength);
    g.gain.setValueAtTime(v, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.11);
    o.connect(g); g.connect(ctx.destination);
    o.start(t); o.stop(t + 0.12);
  }

  // ---- 物理与涂抹 ----------------------------------------------------------------
  var _probe = [0, 0];
  // 动态物理轮廓：内缩量随黄油融化收缩（黄油变小→中心能贴更近锅壁，
  // 油膜才爬得到锅沿；固定 0.095 时融化后的黄油够不着壁，锅沿留一圈亮缝）。
  // 轮廓随 melt 单调扩大，黄油位置始终在旧（更小）轮廓内 → 不会突然出界
  var _dyn = { coat: null, melt: -1, pts: null };
  function physContour() {
    if (_dyn.coat !== coat || Math.abs(state.melt - _dyn.melt) > 0.04) {
      var margin = Math.max(0.035, 0.095 * state.melt);
      _dyn.pts = window.BPShapes.shrinkPts(coat.shape.pts, margin);
      _dyn.coat = coat; _dyn.melt = state.melt;
    }
    return _dyn.pts;
  }
  // 物理坐标 (x, z) → 形状坐标判定：约定 sy = -z（锅底 UV 同款翻转）。
  // 不翻转的话心形锅碰撞轮廓上下颠倒，可到区域与锅形错位
  function insideAt(x, z) {
    return window.BPShapes.pinPoly(physContour(), x, -z);
  }
  // 中心意外出界（数值误差/换锅瞬间）：拉回内缩轮廓内最近的点（沿质心方向）
  function pullBack() {
    if (insideAt(state.bx, state.bz)) return;
    var pts = coat.shape.physPts;
    var cx = 0, cy = 0;
    for (var i = 0; i < pts.length; i++) { cx += pts[i][0]; cy += pts[i][1]; }
    cx /= pts.length; cy /= pts.length;
    var cz = -cy;                                 // 质心的物理 z（形状 sy = -z）
    var dx = state.bx - cx, dz = state.bz - cz;
    var len = Math.sqrt(dx * dx + dz * dz) || 1;
    // 二分找边界内最大步长
    var lo = 0, hi = len;
    for (var it = 0; it < 14; it++) {
      var mid = (lo + hi) / 2;
      if (insideAt(cx + dx / len * mid, cz + dz / len * mid)) lo = mid; else hi = mid;
    }
    state.bx = cx + dx / len * lo;
    state.bz = cz + dz / len * lo;
    state.vx = 0; state.vz = 0;
  }

  function stepButter(dt) {
    // 键盘倾斜：方向键 = 向该方向拖动（tgt 语义与 pointer 一致）
    if (anyKey()) {
      var kt = 0.16;
      if (state.keyL) state.tgtZ = clamp(state.tgtZ + kt, MAX_TILT);     // 左拖 → 左低
      if (state.keyR) state.tgtZ = clamp(state.tgtZ - kt, MAX_TILT);
      if (state.keyD) state.tgtX = clamp(state.tgtX + kt, MAX_TILT);     // 下拖 → 镜头侧低
      if (state.keyU) state.tgtX = clamp(state.tgtX - kt, MAX_TILT);
    }
    // 倾角弹簧回中（松手回水平）
    var k = Math.min(1, dt * 11);
    if (state.dragId === null && !anyKey()) { state.tgtX *= Math.max(0, 1 - dt * 9); state.tgtZ *= Math.max(0, 1 - dt * 9); }
    state.tiltX += (state.tgtX - state.tiltX) * k;
    state.tiltZ += (state.tgtZ - state.tiltZ) * k;
    // 倾角语义（锅本地系）：tiltZ>0 = 锅向 -x 侧下沉（低侧在左），tiltX>0 = 锅向 +z（镜头侧）下沉。
    // 视觉必须与物理同向：rotZ 正 = -x 侧抬起 +x 侧下沉……推导：
    //   绕 z 轴转 rotZ>0 时，本地 +x 轴向上抬 → +x 侧高、-x 侧低。
    //   要求 tiltZ>0（左低）→ rotZ = +tiltZ。
    //   绕 x 轴转 rotX>0 时，本地 +z 轴向下沉（朝镜头低头）。
    //   要求 tiltX>0（镜头侧低）→ rotX = +tiltX。
    panGroup.rotation.z = state.tiltZ;
    panGroup.rotation.x = state.tiltX;
    // 抬锅：真实倒锅是「绕低侧锅沿」的支点动作——低沿贴住灶面、锅身抬起。
    // 不抬的话最大倾角下低侧锅沿/柄下探 0.25~0.47，直接沉进黑灶台穿模
    var tMag = Math.sqrt(state.tiltX * state.tiltX + state.tiltZ * state.tiltZ);
    var lift = tMag > 1e-4 ? Math.sin(tMag) * rimRadiusLow(state.tiltZ, state.tiltX) : 0;
    // 下倾（tiltX>0）时柄尖伸出锅沿很远，再补一点抬升防止柄戳进灶台
    if (state.tiltX > 0.02 && coat) {
      var tip = -coat.shape.bounds.minY + 0.55 + 0.525;
      var extra = Math.sin(state.tiltX) * (tip - outlineSupport(0, 1)) - 0.25;
      if (extra > 0) lift += extra;
    }
    panGroup.position.y = lift > 0 ? lift + 0.01 : 0;
    // 相机随倾角反向轻移：锅向左低（tiltZ>0）→ 相机向右移一点 → 视差强化「锅往左倒」
    if (camera) {
      camera.position.x = -state.tiltZ * 1.15;
      camera.position.y = 5.55 + state.tiltX * 0.5;
      camera.lookAt(state.tiltZ * 0.35, -0.1, 0.1);
    }

    if (state.phase !== 'play') { state.speed = 0; return; }

    // 锅面重力分量：黄油滑向「低侧」。
    // 锅本地 +x 抬起角 = rotZ（tiltZ>0 → +x 抬起 → 黄油滑向 -x）→ ax = -GRAV*sin(tiltZ)
    // 锅本地 +z 下沉角 = rotX（tiltX>0 → +z 低 → 黄油滑向 +z）→ az = +GRAV*sin(tiltX)
    var ax = -GRAV * Math.sin(state.tiltZ);
    var az = GRAV * Math.sin(state.tiltX);
    var vx = state.vx + ax * dt;
    var vz = state.vz + az * dt;
    // 表面摩擦：黄油正下方的油膜厚度决定阻力——涂过的地方滑，干锅面拖底
    var film = 0;
    coat.indexOf(state.bx, -state.bz, _probe);
    if (_probe[0] >= 0) film = coat.data[_probe[1] * coat.res + _probe[0]] / 255;
    var fric = DRY_FRIC + (WET_FRIC - DRY_FRIC) * film;
    var damp = Math.exp(-fric * dt);
    vx *= damp; vz *= damp;
    var sp = Math.sqrt(vx * vx + vz * vz);
    if (sp > 3.4) { vx *= 3.4 / sp; vz *= 3.4 / sp; }

    // 轴分离移动 + 内壁碰撞（黄油中心限制在动态内缩轮廓内）
    var nx = state.bx + vx * dt;
    if (insideAt(nx, state.bz)) state.bx = nx;
    else {
      if (Math.abs(vx) > 0.55) state.squash = Math.min(1, Math.abs(vx) / 2.2);
      vx = -vx * RESTIT;
    }
    var nz = state.bz + vz * dt;
    if (insideAt(state.bx, nz)) state.bz = nz;
    else {
      if (Math.abs(vz) > 0.55) state.squash = Math.min(1, Math.abs(vz) / 2.2);
      vz = -vz * RESTIT;
    }
    pullBack();
    state.vx = vx; state.vz = vz;
    state.speed = Math.sqrt(vx * vx + vz * vz);

    // 涂抹：沿路径按步长盖章；油膜随速度扩散（快甩涂得宽，也符合「晃锅涂满」玩法）
    var dxs = state.bx - state.prevSX, dzs = state.bz - state.prevSZ;
    var dist = Math.sqrt(dxs * dxs + dzs * dzs);
    var spdK = Math.min(1, state.speed / 1.6);            // 1.6 以上满扩散
    // 章半径随黄油融化缩小（黄油小了拖痕就该窄），速度仍加宽
    var rWorld = STAMP_R * (0.35 + 0.65 * state.melt) * (1 + 0.65 * spdK);
    var rPx = Math.max(4, Math.round(rWorld * coat.res / (2 * coat.shape.bounds.half)));
    if (dist > 0.004) {
      var steps = Math.max(1, Math.ceil(dist / 0.055));
      for (var i = 1; i <= steps; i++) {
        // 物理 z → 形状 sy = -z：油迹必须落在黄油正下方（漏翻转曾致油迹前后镜像）
        coat.stamp(state.prevSX + dxs * i / steps, -(state.prevSZ + dzs * i / steps), rPx);
      }
      state.prevSX = state.bx; state.prevSZ = state.bz;
      state.lastCoatT = state.t;
      state.hintOn = false;
      state.newCoat = Math.min(1, state.newCoat + dist * 2.2);   // 新鲜涂抹积累（声音/高亮）
    }
    coat.recount();
    // 融化扩散：每 0.4s 让油膜向未涂缝隙渗透（流淌自愈，消除轨迹间细缝）
    state.difT = (state.difT || 0) + dt;
    var diffused = false;
    if (state.difT >= 0.4) { state.difT = 0; coat.diffuse(); diffused = true; }
    // 锅底画布实时重绘（盖章或扩散后）；hint 开启时保留红色提示
    if ((dist > 0.004 || diffused) && floorPaint) {
      floorPaint.hint = state.hintOn;
      floorPaint.paint();
    }

    // 黄油块姿态跟随（锅本地系已随组旋转，y 保持贴面）
    butterMesh.position.x = state.bx;
    butterMesh.position.z = state.bz;
    state.spin += state.speed * dt * 2.4;
    butterMesh.rotation.y = state.spin;
    // 融化：随覆盖率缩水（1→0.4 倍）+ 高度塌得更狠（摊成薄片）；快速滑动时轻微抖动
    var cov = coat.coverage();
    var targetMelt = 1 - cov * 0.6;                    // 1 → 0.4
    state.melt += (targetMelt - state.melt) * Math.min(1, dt * 3);
    var wob = state.speed > 0.8 ? Math.sin(state.t * 30) * 0.04 * Math.min(1, state.speed / 2) : 0;
    // 撞壁压扁：沿速度方向压、横向鼓（squash 弹性回弹）
    state.squash = Math.max(0, state.squash - dt * 3.2);
    var sq = state.squash * 0.45;
    var sxx = state.melt * (1 + wob), szz = state.melt * (1 - wob);
    if (Math.abs(vx) > Math.abs(vz)) { sxx *= (1 - sq); szz *= (1 + sq); }
    else { szz *= (1 - sq); sxx *= (1 + sq); }
    if (butterCore) {
      butterCore.scale.set(sxx, (0.35 + state.melt * 0.65) * (1 - sq * 0.6), szz);
      // 材质随融化更油亮（未化 0.26 → 全化 0.14）
      butterCore.material.roughness = 0.14 + (1 - state.melt) * 0.12;
    }
    // 贴地：锅倾斜时黄油 y 要贴着倾斜的锅面（本地系下沿 = 组旋转后的面）
    butterMesh.position.y = BUTTER_SIZE * 0.31 * (0.35 + state.melt * 0.65) * (1 - sq * 0.6) + 0.012;
    // 新鲜涂抹衰减（驱动滋滋声渐弱）
    state.newCoat = Math.max(0, state.newCoat - dt * 1.4);
  }

  function anyKey() { return state.keyL || state.keyR || state.keyU || state.keyD; }

  // ---- 流程 --------------------------------------------------------------------
  function updatePhase(dt) {
    if (state.phase === 'play' && state.started) state.t += dt;

    // 剩量提示：涂得多且停手 2 秒 → 未涂处标色
    if (state.phase === 'play' && coat) {
      var cov = coat.coverage();
      if (!state.hintOn && cov >= HINT_COV && state.t - state.lastCoatT > HINT_IDLE) {
        state.hintOn = true;
        repaintFloor(true);
      }
      if (cov >= DONE_COV) completePan();
      // 软锁保护：已经涂到 85% 以上、停手 5 秒还没涂满（剩下的多半是够不到的死角），直接判过。
      // 卡在"看起来涂满了却不过关"比宽松通关伤人得多
      else if (cov >= DONE_COV - 0.05 && state.t - state.lastCoatT > STUCK_IDLE) completePan();
    }

    if (state.phase === 'swap') {
      state.swapT += dt;
      var p = state.swapT / SWAP_T;
      // 闪光：前 0.35s 亮起后衰减 + 光环扩散
      var e = p < 0.4 ? p / 0.4 : Math.max(0, 1 - (p - 0.4) / 0.6);
      panFloorMesh.material.emissiveIntensity = e * 1.15;
      panWallMesh.material.emissiveIntensity = e * 0.8;
      flashRing.material.opacity = e * 0.85;
      flashRing.scale.setScalar(1 + p * 0.8);
      if (state.swapT >= SWAP_T) {
        panFloorMesh.material.emissiveIntensity = 0;
        panWallMesh.material.emissiveIntensity = 0;
        flashRing.material.opacity = 0;
        flashRing.scale.setScalar(1);
        var nxt = state.level + 1;
        if (nxt >= window.BPShapes.entries.length) finishGame();
        else {
          state.level = nxt;
          loadPan(nxt);
          state.phase = 'play';
        }
      }
    }
  }

  function completePan() {
    if (state.phase !== 'play') return;
    // 视觉兜底：达标瞬间把剩余像素全部涂满（rinse），画面与「涂满」一致
    var d = coat.data, ins = coat.inside;
    for (var i = 0; i < d.length; i++) if (ins[i]) d[i] = 255;
    repaintFloor(false);
    state.panTimes.push(state.t - (state.panStartTime || 0));
    state.panStartTime = state.t;      // 下一锅从现在起算
    state.phase = 'swap';
    state.swapT = 0;
    state.tgtX = 0; state.tgtZ = 0;
    ding();
    window.PWPlatform.vibrate(false);
  }

  function finishGame() {
    state.phase = 'done';
    butterMesh.visible = false;
    var ms = Math.round(state.t * 1000);
    var isBest = best === null || ms < best;
    if (isBest) { best = ms; window.PWPlatform.save('bp_best', ms); }
    var el = document.getElementById('finalTime');
    if (el) el.textContent = fmt(state.t);
    // 分锅小字：圆 8.2 · 方 6.5 · 心 9.0
    var pel = document.getElementById('panTimes');
    if (pel) {
      var names = ['圆', '方', '心'];
      var parts = [];
      for (var i = 0; i < state.panTimes.length; i++) {
        parts.push(names[i] + ' ' + fmt(state.panTimes[i]));
      }
      pel.textContent = parts.join(' · ');
    }
    var bel = document.getElementById('bestTime');
    if (bel) bel.textContent = best === null ? '--' : fmt(best / 1000);
    var tag = document.getElementById('bestTag');
    if (tag) tag.style.display = isBest ? '' : 'none';
    var modal = document.getElementById('doneModal');
    if (modal) modal.classList.add('show');
    window.PWPlatform.retention(true);
  }

  function showTitle() {
    state.phase = 'title';
    var modal = document.getElementById('doneModal');
    if (modal) modal.classList.remove('show');
    var title = document.getElementById('titleCard');
    if (title) title.classList.add('show');
  }

  function startGame() {
    var title = document.getElementById('titleCard');
    if (title) title.classList.remove('show');
    var modal = document.getElementById('doneModal');
    if (modal) modal.classList.remove('show');
    state.level = 0;
    state.t = 0;
    state.started = false;
    state.panTimes = [];
    state.panStartTime = 0;
    state.newCoat = 0;
    loadPan(0);
    state.phase = 'play';
    // 首局教学：提示绕圈晃锅（原作核心技巧，5s 后淡出）
    var tip = document.getElementById('orbitTip');
    if (tip) {
      tip.classList.add('show');
      setTimeout(function () { tip.classList.remove('show'); }, 5000);
    }
    window.PWPlatform.keepScreenOn(true);
  }

  function fmt(sec) {
    var s = Math.floor(sec);
    var cs = Math.floor((sec - s) * 100);
    return s + '.' + (cs < 10 ? '0' + cs : cs);
  }

  // ---- 画布重绘 ----------------------------------------------------------------
  // 每帧全量重绘（192² putImageData 便宜，实测 <1ms）；hint=true 时未涂处标红
  function repaintFloor(hint) {
    if (!floorPaint || !coat) return;
    floorPaint.hint = !!hint;
    floorPaint.paint();
  }

  // ---- 主循环 --------------------------------------------------------------------
  var lastT = 0;
  function loop(ts) {
    requestAnimationFrame(loop);
    var dt = Math.min(0.05, (ts - lastT) / 1000 || 0.016);
    lastT = ts;
    stepButter(dt);
    updatePhase(dt);
    if (audio) {
      // 滋滋声 = 基础速度 + 新鲜涂抹加成（刚涂上时油最吵，渐干变安静）
      var g = state.phase === 'play' ? Math.min(0.3, state.speed * 0.06 + state.newCoat * 0.16) : 0;
      audio.gain.gain.value += (g - audio.gain.gain.value) * 0.25;
    }
    var tel = document.getElementById('timer');
    if (tel) tel.textContent = fmt(state.t);
    var lel = document.getElementById('levelTag');
    if (lel) lel.textContent = (state.level + 1) + '/3';
    // 进度条：当前锅覆盖率（细条，贴 HUD 下方）
    var bar = document.getElementById('covFill');
    if (bar) {
      var c = coat ? coat.coverage() : 0;
      bar.style.width = (c * 100).toFixed(1) + '%';
      var done = c >= DONE_COV;
      bar.parentNode.classList.toggle('full', done);
    }
    updateDirPad();
    renderer.render(scene, camera);
  }

  // ---- 方向指示盘：黄点滑向锅的低侧（屏幕语义：上=远端 下=近端） ----------------
  function updateDirPad() {
    if (!dirCtx) {
      var cv = document.getElementById('dirpad-cv');
      if (!cv) return;
      dirCtx = cv.getContext('2d');
    }
    var pad = document.getElementById('dirpad');
    var active = state.phase === 'play' && (Math.abs(state.tiltX) > 0.02 || Math.abs(state.tiltZ) > 0.02);
    if (pad) pad.classList.toggle('show', active);
    if (!active) return;
    var ctx = dirCtx;
    var W = 88, C = W / 2;
    ctx.clearRect(0, 0, W, W);
    // 外圈细环
    ctx.strokeStyle = 'rgba(60,55,45,0.35)';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(C, C, C - 3, 0, Math.PI * 2); ctx.stroke();
    // 黄点位置 = 低侧方向（tiltZ>0=左低 → 点在左；tiltX>0=近端低 → 点在下）
    var px = C - state.tiltZ / MAX_TILT * (C - 12);
    var py = C + state.tiltX / MAX_TILT * (C - 12);
    var pr = 9 + 5 * Math.min(1, Math.sqrt(state.tiltX * state.tiltX + state.tiltZ * state.tiltZ) / MAX_TILT);
    var grd = ctx.createRadialGradient(px - pr * 0.3, py - pr * 0.35, pr * 0.2, px, py, pr);
    grd.addColorStop(0, '#ffe98c');
    grd.addColorStop(1, '#f0b428');
    ctx.fillStyle = grd;
    ctx.beginPath(); ctx.arc(px, py, pr, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(150,100,10,0.55)';
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(px, py, pr, 0, Math.PI * 2); ctx.stroke();
  }

  function resize() {
    var w = window.innerWidth, h = window.innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }

  // ---- 调试钩子 --------------------------------------------------------------------
  window.BPApp = {
    state: function () { return state; },
    cov: function () { return coat ? coat.coverage() : 0; },
    coat: function () { return coat; },
    level: function () { return state.level; },
    time: function () { return state.t; },
    phase: function () { return state.phase; },
    butter: function () { return { x: state.bx, z: state.bz, vx: state.vx, vz: state.vz }; },
    // 测试：模拟把当前锅涂满（走正式结算通道）
    progress: function () {
      if (!coat) return;
      var d = coat.data, ins = coat.inside;
      for (var i = 0; i < d.length; i++) if (ins[i]) d[i] = 255;
      coat.recount();
      if (state.phase === 'play') { repaintFloor(false); completePan(); }
    },
    skip: function () { state.hintOn = false; if (coat) { var d = coat.data, ins = coat.inside; for (var i = 0; i < d.length; i++) if (ins[i]) d[i] = 255; coat.recount(); } if (state.phase === 'play') completePan(); }
  };

  // ---- 结算按钮 --------------------------------------------------------------------
  function gatePlatformButton(id, ok) {
    var el = document.getElementById(id);
    if (el && !ok) el.style.display = 'none';
  }
  document.addEventListener('DOMContentLoaded', function () {
    var b1 = document.getElementById('btnRetry');
    if (b1) b1.addEventListener('click', startGame);
    var b2 = document.getElementById('btnStart');
    if (b2) b2.addEventListener('click', function () { unlockAudio(); startGame(); });
    var b3 = document.getElementById('btnShare');
    if (b3) b3.addEventListener('click', function () { window.PWPlatform.share(); });
    var b4 = document.getElementById('btnReward');
    if (b4) b4.addEventListener('click', function () { window.PWPlatform.reward(); });
    var b5 = document.getElementById('btnFollow');
    if (b5) b5.addEventListener('click', function () { window.PWPlatform.follow(); });
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
