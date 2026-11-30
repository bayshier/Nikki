// ============================================================================
// 拖鞋大作战 SLIPPER CLUB —— 游戏核心（平台无关，微信小游戏 / H5 共用）
// 纯 Canvas 2D 程序化绘制：无图片素材，小强/拖鞋/武器全部代码绘制
//
// 平台注入接口（由各平台入口提供）：
//   G.canvas   : 类 HTMLCanvas 对象（有 width/height、getContext）
//   G.audio    : { play(name) } 音效播放器
//   G.storage  : { get(key, def), set(key, val) } 持久化
//   G.raf(fn)  : requestAnimationFrame
//   G.now()    : 毫秒时间戳
//   G.onTouch(handler(type, x, y))  注册触控/点击
// ============================================================================
(function (_host) {
  'use strict';

  // 平台接口在运行期解析：入口脚本都是先加载 core、后注入 globalThis.G，
  // 因此不能在加载期捕获，统一延迟到 boot() 时绑定。
  var G;

  // ---------------------------------------------------------------- 版本门控
  // EDITION: 'free' 免费试玩版 / 'paid' 付费完整版
  // 免费版：解锁前 2 关；付费版：全 4 关 + 无限复活
  // 由打包脚本在 window.SB_EDITION 注入，缺省为 paid（仓库直跑=完整体验）
  var EDITION = (typeof _host.SB_EDITION === 'string' && _host.SB_EDITION === 'free') ? 'free' : 'paid';
  var FREE_LEVEL_LIMIT = 2;

  // ---------------------------------------------------------------- 常量与状态
  var WEAPONS = [
    { id: 'slipper', name: '人字拖', range: 110, cd: 350,  power: 1 },
    { id: 'spray',   name: '杀虫剂', range: 160, cd: 800,  power: 2, aoe: true },
    { id: 'zap',     name: '电击枪', range: 130, cd: 600,  power: 3, chain: true },
    { id: 'trap',    name: '粘虫板', range: 140, cd: 900,  power: 5, place: true }
  ];
  var SLIPPER_UPGRADES = [ // 升级拖鞋：级别 → 伤害倍率与简介
    { name: '人字拖 · 地摊款', mult: 1,   cost: 0 },
    { name: '人字拖 · 加厚款', mult: 1.6, cost: 80 },
    { name: '人字拖 · 钢头款', mult: 2.4, cost: 200 },
    { name: '黄金拖鞋 · 传说', mult: 4,   cost: 500 }
  ];
  var LEVELS = [
    { name: '厨房遭遇战',  quota: 10, spawnMs: 1400, speed: 60,  hp: 1, budget: 0 },
    { name: '深夜卫生间',  quota: 15, spawnMs: 1100, speed: 80,  hp: 2, budget: 0 },
    { name: '客厅总攻',    quota: 20, spawnMs: 900,  speed: 100, hp: 3, budget: 0 },
    { name: '小强帝国',    quota: 30, spawnMs: 700,  speed: 130, hp: 4, budget: 0 }
  ];
  var ROACH_R = 26;          // 小强半径（命中判定）
  var GAME_SECONDS = 45;     // 每关限时

  var state = {
    scene: 'menu',           // menu | playing | result | upgrading
    level: 0,
    score: 0,                // 本局击杀数
    diamonds: 0,
    kills: 0,                // 累计击杀（成就感）
    weaponIdx: 0,
    slipperLv: 0,
    timeLeft: GAME_SECONDS,
    roaches: [],
    effects: [],             // 拍击/死亡/道具特效
    drops: [],               // 掉落钻石
    spawnT: 0, lastT: 0, started: false,
    resultWin: false,
    combo: 0, comboT: 0, bestCombo: 0
  };

  function loadSave() {
    state.diamonds = G.storage.get('diamonds', 0) | 0;
    state.slipperLv = Math.min(G.storage.get('slipperLv', 0) | 0, SLIPPER_UPGRADES.length - 1);
    state.kills = G.storage.get('kills', 0) | 0;
  }
  function save() {
    G.storage.set('diamonds', state.diamonds);
    G.storage.set('slipperLv', state.slipperLv);
    G.storage.set('kills', state.kills);
  }

  // ---------------------------------------------------------------- 小强
  function Roach(x, y, hp, speed, big) {
    this.x = x; this.y = y;
    this.hp = hp; this.maxHp = hp;
    this.speed = speed * (0.8 + Math.random() * 0.5);
    this.angle = Math.random() * Math.PI * 2;
    this.turnT = 0;
    this.big = big; // 大王级：更大更肉
    this.r = big ? ROACH_R * 1.5 : ROACH_R;
    this.legPhase = Math.random() * Math.PI * 2;
    this.wobble = Math.random() * Math.PI * 2;
    this.alive = true;
  }
  Roach.prototype.update = function (dt, W, H) {
    this.turnT -= dt;
    if (this.turnT <= 0) { // 随机折返，模拟小强乱窜
      this.turnT = 0.3 + Math.random() * 0.8;
      this.angle += (Math.random() - 0.5) * 2.4;
    }
    var sp = this.speed * (this.big ? 0.7 : 1);
    this.x += Math.cos(this.angle) * sp * dt;
    this.y += Math.sin(this.angle) * sp * dt;
    var m = this.r + 8;
    if (this.x < m) { this.x = m; this.angle = Math.PI - this.angle; }
    if (this.x > W - m) { this.x = W - m; this.angle = Math.PI - this.angle; }
    if (this.y < m + 120) { this.y = m + 120; this.angle = -this.angle; }
    if (this.y > H - m - 30) { this.y = H - m - 30; this.angle = -this.angle; }
    this.legPhase += dt * 22;
    this.wobble += dt * 6;
  };

  // ---------------------------------------------------------------- 特效
  function Effect(type, x, y, t) {
    this.type = type; this.x = x; this.y = y; this.t = 0; this.life = t;
  }
  Effect.prototype.update = function (dt) { this.t += dt; };
  Effect.prototype.done = function () { return this.t >= this.life; };

  // 掉落钻石
  function Drop(x, y) { this.x = x; this.y = y; this.t = 0; this.vy = -60; }
  Drop.prototype.update = function (dt) {
    this.t += dt; this.vy += 300 * dt; this.y += this.vy * dt;
    if (this.y > G.H - 40) { this.y = G.H - 40; this.vy = 0; }
  };
  Drop.prototype.done = function () { return this.t > 6; };

  // ---------------------------------------------------------------- 战斗
  function weaponPower() {
    var w = WEAPONS[state.weaponIdx];
    var mult = w.id === 'slipper' ? SLIPPER_UPGRADES[state.slipperLv].mult : 1;
    return { w: w, dmg: w.power * mult };
  }

  var lastHitT = 0; // 武器冷却

  function spawnRoach() {
    var lv = LEVELS[state.level];
    var W = G.W, H = G.H;
    var edge = Math.random();
    var x, y;
    if (edge < 0.5) { x = 30 + Math.random() * (W - 60); y = 120 + Math.random() * 80; }
    else if (edge < 0.75) { x = 30; y = 140 + Math.random() * (H - 220); }
    else { x = W - 30; y = 140 + Math.random() * (H - 220); }
    var big = state.level >= 2 && Math.random() < 0.15;
    state.roaches.push(new Roach(x, y, lv.hp + (big ? 2 : 0), lv.speed, big));
  }

  function hitAt(x, y) {
    var now = G.now();
    var wp = weaponPower();
    var w = wp.w;
    if (now - lastHitT < w.cd) return;
    lastHitT = now;

    if (w.place) {
      // 粘虫板：放置陷阱，靠近的小强逐秒掉血
      state.effects.push(new Effect('trap', x, y, 8));
      G.audio.play('trap');
      return;
    }

    var hitAny = false;
    var range = w.range;
    for (var i = state.roaches.length - 1; i >= 0; i--) {
      var r = state.roaches[i];
      var d = Math.hypot(r.x - x, r.y - y);
      if (d < range + r.r) {
        hitAny = true;
        damage(i, wp.dmg, x, y);
        if (!w.aoe && !w.chain) break; // 拖鞋只拍一只
        if (w.chain) { // 电击枪连锁：跳到最近一只
          var best = -1, bd = 1e9;
          for (var j = 0; j < state.roaches.length; j++) {
            if (j === i) continue;
            var d2 = Math.hypot(state.roaches[j].x - r.x, state.roaches[j].y - r.y);
            if (d2 < 180 && d2 < bd) { bd = d2; best = j; }
          }
          if (best >= 0) damage(best, wp.dmg, x, y);
        }
      }
    }
    if (w.aoe && !hitAny) state.effects.push(new Effect('mist', x, y, 0.8));
    if (hitAny) {
      G.audio.play(w.id === 'slipper' ? 'slap' : w.id === 'zap' ? 'zap' : 'spray');
      // 平台触感反馈（小红书 §3.13；其他端 G.platform 不存在则跳过）
      if (G.platform && G.platform.vibrate) G.platform.vibrate(w.id === 'slipper');
      state.combo++; state.comboT = 2;
      if (state.combo > state.bestCombo) state.bestCombo = state.combo;
    } else if (w.id === 'slipper') {
      state.combo = 0;
      state.effects.push(new Effect('miss', x, y, 0.5));
    }
  }

  function damage(idx, dmg, hx, hy) {
    var r = state.roaches[idx];
    r.hp -= dmg;
    if (r.hp > 0) {
      state.effects.push(new Effect('hit', r.x, r.y, 0.3));
      return;
    }
    state.roaches.splice(idx, 1);
    state.score++;
    state.kills++;
    state.diamonds += r.big ? 5 : 1;
    G.audio.play('squish');
    G.audio.play('coin');
    state.effects.push(new Effect('dead', r.x, r.y, 0.6));
    state.effects.push(new Effect('poof', r.x, r.y, 0.5));
    if (Math.random() < 0.35) state.drops.push(new Drop(r.x, r.y - 10));
    if (state.score >= LEVELS[state.level].quota) finish(true);
  }

  function finish(win) {
    state.scene = 'result';
    state.resultWin = win;
    state.combo = 0;
    if (!win) G.audio.play('fail');
    else G.audio.play('levelup');
    // 失败保留 30% 钻石收益，胜利全额 + 通关奖励
    if (!win) state.diamonds = Math.max(0, state.diamonds - Math.floor(state.diamonds * 0.7));
    else state.diamonds += 20 + state.level * 10;
    // 通关时平台钩子：赞赏 + 关注引导（小红书内测能力，其他端自动跳过）
    if (win && G.platform) {
      if (G.platform.follow) G.platform.follow();
      if (G.platform.reward) G.platform.reward();
    }
    save();
  }

  function startLevel() {
    // 免费版关卡门控：超过解锁上限时回退到最后一关（理论上入口已拦，双保险）
    if (EDITION === 'free' && state.level >= FREE_LEVEL_LIMIT) state.level = FREE_LEVEL_LIMIT - 1;
    var lv = LEVELS[state.level];
    state.scene = 'playing';
    state.score = 0;
    state.timeLeft = GAME_SECONDS;
    state.roaches = [];
    state.effects = [];
    state.drops = [];
    state.spawnT = 0;
    state.combo = 0;
    state.bestCombo = 0;
    state.started = false;
  }

  // ---------------------------------------------------------------- 更新
  function update(dt) {
    if (state.scene !== 'playing') return;
    if (!state.started) { // “预备…拍!” 提示期间不计时
      return;
    }
    state.timeLeft -= dt;
    if (state.comboT > 0) { state.comboT -= dt; if (state.comboT <= 0) state.combo = 0; }
    var lv = LEVELS[state.level];
    state.spawnT -= dt;
    if (state.spawnT <= 0 && state.roaches.length < 14) {
      spawnRoach();
      state.spawnT = lv.spawnMs / 1000 * (0.7 + Math.random() * 0.6);
    }
    var W = G.W, H = G.H, i;
    for (i = state.roaches.length - 1; i >= 0; i--) state.roaches[i].update(dt, W, H);
    for (i = state.effects.length - 1; i >= 0; i--) {
      var e = state.effects[i];
      e.update(dt);
      if (e.type === 'trap') { // 粘虫板持续伤害
        for (var j = state.roaches.length - 1; j >= 0; j--) {
          var r = state.roaches[j];
          if (Math.hypot(r.x - e.x, r.y - e.y) < 90) {
            r.hp -= dt * 3;
            if (r.hp <= 0) damage(j, 1, e.x, e.y);
          }
        }
      }
      if (e.done()) state.effects.splice(i, 1);
    }
    for (i = state.drops.length - 1; i >= 0; i--) {
      var d = state.drops[i];
      d.update(dt);
      if (Math.hypot(d.x - W / 2, d.y - (H - 60)) < 70) { // 靠近底部自动吸收
        state.diamonds += 1;
        G.audio.play('coin');
        state.drops.splice(i, 1);
        save();
      } else if (d.done()) state.drops.splice(i, 1);
    }
    if (state.timeLeft <= 0) finish(false);
  }

  // ---------------------------------------------------------------- 绘制
  var ctx = null;

  function rr(x, y, w, h, r) { // 圆角矩形路径
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function drawKitchen() { // 深青厨房背景（程序化，参考原作色调）
    var W = G.W, H = G.H;
    var g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, '#0e3a38');
    g.addColorStop(0.6, '#134744');
    g.addColorStop(1, '#0a2e2c');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    // 格纹地砖
    var tw = W / 5;
    for (var i = 0; i < 5; i++) {
      for (var j = 0; j < 4; j++) {
        if ((i + j) % 2 === 0) {
          ctx.fillStyle = 'rgba(255,255,255,0.045)';
          ctx.fillRect(i * tw, H * 0.52 + j * (H * 0.48 / 4), tw, H * 0.48 / 4);
        }
      }
    }
    // 橱柜剪影
    ctx.fillStyle = 'rgba(30,90,80,0.55)';
    rr(0, 60, W * 0.34, H * 0.4, 12); ctx.fill();
    ctx.fillStyle = 'rgba(212,175,55,0.25)';
    for (var k = 0; k < 3; k++) { ctx.beginPath(); ctx.arc(W * 0.28, 100 + k * 70, 5, 0, 7); ctx.fill(); }
    // 盆栽剪影
    ctx.fillStyle = 'rgba(46,110,70,0.5)';
    ctx.beginPath(); ctx.ellipse(W * 0.9, 120, 46, 60, 0, 0, 7); ctx.fill();
    ctx.fillRect(W * 0.9 - 26, 150, 52, 46);
    ctx.fillStyle = 'rgba(30,90,80,0.55)';
    rr(W * 0.72, H * 0.32, W * 0.3, H * 0.3, 12); ctx.fill();
  }

  function drawRoach(r) {
    ctx.save();
    ctx.translate(r.x, r.y);
    ctx.rotate(r.angle);
    var s = r.r / ROACH_R;
    ctx.scale(s, s);
    var wig = Math.sin(r.legPhase) * 0.5;
    // 六条腿
    ctx.strokeStyle = '#3a2416';
    ctx.lineWidth = 4; ctx.lineCap = 'round';
    for (var i = 0; i < 6; i++) {
      var side = i < 3 ? 1 : -1;
      var k = i % 3;
      var lx = -10 + k * 10;
      var spread = Math.sin(r.legPhase + k * 2.1) * 5;
      ctx.beginPath();
      ctx.moveTo(lx, 0);
      ctx.lineTo(lx - 6, side * (14 + spread));
      ctx.lineTo(lx - 12, side * (22 + spread));
      ctx.stroke();
    }
    // 身体（油亮棕色椭圆）
    var bg = ctx.createRadialGradient(-4, -6, 3, 0, 0, 26);
    bg.addColorStop(0, '#8a5a2e');
    bg.addColorStop(0.7, '#5c3a1c');
    bg.addColorStop(1, '#3a2416');
    ctx.fillStyle = bg;
    ctx.beginPath(); ctx.ellipse(0, 0, 22, 13, 0, 0, 7); ctx.fill();
    // 头与触角
    ctx.fillStyle = '#4a2e18';
    ctx.beginPath(); ctx.ellipse(20, 0, 8, 6.5, 0, 0, 7); ctx.fill();
    ctx.strokeStyle = '#3a2416'; ctx.lineWidth = 2;
    for (var a = -1; a <= 1; a += 2) {
      ctx.beginPath();
      ctx.moveTo(26, a * 3);
      ctx.quadraticCurveTo(36, a * 8, 42, a * 4 + Math.sin(r.wobble) * 3);
      ctx.stroke();
    }
    // 翅膀中线高光
    ctx.strokeStyle = 'rgba(255,220,160,0.25)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(-18, 0); ctx.lineTo(12, 0); ctx.stroke();
    ctx.restore();
    // 血条（受伤时）
    if (r.hp < r.maxHp) {
      var bw = r.r * 1.6;
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      rr(r.x - bw / 2, r.y - r.r - 12, bw, 5, 2.5); ctx.fill();
      ctx.fillStyle = '#e5484d';
      rr(r.x - bw / 2, r.y - r.r - 12, bw * (r.hp / r.maxHp), 5, 2.5); ctx.fill();
    }
  }

  function drawSlipperAt(x, y, press) { // 跟随手指的人字拖
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(-0.5);
    var s = press ? 0.92 : 1;
    ctx.scale(s, s);
    // 鞋底
    var g = ctx.createLinearGradient(-40, -70, 40, 70);
    g.addColorStop(0, '#e8d9b8'); g.addColorStop(1, '#c9b48c');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.ellipse(0, 0, 46, 72, 0, 0, 7); ctx.fill();
    // 鞋面（青绿色）
    ctx.fillStyle = '#1f8f88';
    ctx.beginPath(); ctx.ellipse(0, -6, 40, 62, 0, 0, 7); ctx.fill();
    // 防滑点阵
    ctx.fillStyle = 'rgba(255,255,255,0.18)';
    for (var i = -2; i <= 2; i++) for (var j = -3; j <= 3; j++) {
      if ((i + j) % 2 === 0) { ctx.beginPath(); ctx.arc(i * 13, j * 15, 2.6, 0, 7); ctx.fill(); }
    }
    // 橙色绑带 V 字
    ctx.strokeStyle = '#e8862a'; ctx.lineWidth = 13; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(-24, 34); ctx.lineTo(0, -2); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(24, 34); ctx.lineTo(0, -2); ctx.stroke();
    ctx.restore();
  }

  function drawWeaponCursor(x, y, press) {
    var id = WEAPONS[state.weaponIdx].id;
    if (id === 'slipper') { drawSlipperAt(x, y, press); return; }
    ctx.save();
    ctx.translate(x, y);
    if (id === 'spray') {
      ctx.fillStyle = '#4a8a3a';
      rr(-14, -34, 28, 52, 8); ctx.fill();
      ctx.fillStyle = '#2e5e22';
      rr(-10, -52, 20, 18, 6); ctx.fill();
      ctx.fillStyle = '#d4af37';
      ctx.font = 'bold 12px sans-serif'; ctx.textAlign = 'center';
      ctx.fillText('杀', 0, -6);
    } else if (id === 'zap') {
      ctx.strokeStyle = '#7ad7ff'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(-12, -40); ctx.lineTo(-4, -12); ctx.lineTo(-12, -12);
      ctx.lineTo(0, 16); ctx.stroke();
      ctx.fillStyle = '#3486c8'; rr(-10, 10, 20, 34, 6); ctx.fill();
    } else if (id === 'trap') {
      ctx.fillStyle = 'rgba(230,120,60,0.85)';
      rr(-38, -30, 76, 60, 8); ctx.fill();
      ctx.fillStyle = 'rgba(255,200,120,0.5)';
      for (var i = 0; i < 10; i++) {
        ctx.beginPath(); ctx.arc(-28 + i * 6, -20 + (i % 3) * 16, 4, 0, 7); ctx.fill();
      }
    }
    ctx.restore();
  }

  function fmt(n) { return String(n); }

  function drawHud() {
    var W = G.W, H = G.H;
    // 顶部栏
    ctx.fillStyle = 'rgba(10,30,28,0.6)';
    rr(12, 12, W - 24, 56, 14); ctx.fill();
    ctx.fillStyle = '#f5e9c8';
    ctx.font = 'bold 17px sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillText(LEVELS[state.level].name, 26, 40);
    // 钻石
    ctx.textAlign = 'right';
    ctx.fillStyle = '#d4af37';
    ctx.beginPath(); ctx.arc(W - 92, 40, 9, 0, 7); ctx.fill();
    ctx.fillStyle = '#b8860b';
    ctx.beginPath(); ctx.moveTo(W - 92, 34); ctx.lineTo(W - 85, 40); ctx.lineTo(W - 92, 46); ctx.lineTo(W - 99, 40); ctx.fill();
    ctx.fillStyle = '#f5e9c8';
    ctx.fillText(fmt(state.diamonds), W - 30, 40);
    // 进度条
    var q = LEVELS[state.level].quota;
    var p = Math.min(1, state.score / q);
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    rr(12, 74, W - 24, 10, 5); ctx.fill();
    ctx.fillStyle = '#57c7a8';
    rr(12, 74, (W - 24) * p, 10, 5); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.font = '12px sans-serif'; ctx.textAlign = 'center';
    ctx.fillText('小强 ' + state.score + ' / ' + q, W / 2, 104);
    // 倒计时
    var tCol = state.timeLeft < 10 ? '#e5484d' : '#f5e9c8';
    ctx.fillStyle = tCol;
    ctx.font = 'bold 26px sans-serif'; ctx.textAlign = 'right';
    ctx.fillText(Math.ceil(state.timeLeft) + 's', W - 26, 130);
    // 连击
    if (state.combo >= 3) {
      ctx.textAlign = 'center';
      ctx.fillStyle = 'rgba(232,134,42,' + Math.min(1, state.comboT) + ')';
      var cs = 22 + Math.min(14, state.combo);
      ctx.font = 'bold ' + cs + 'px sans-serif';
      ctx.fillText(state.combo + ' 连杀!', W / 2, 150);
    }
    // 底部武器栏
    var bw = 66, gap = 10;
    var total = WEAPONS.length * bw + (WEAPONS.length - 1) * gap;
    var x0 = (W - total) / 2;
    for (var i = 0; i < WEAPONS.length; i++) {
      var x = x0 + i * (bw + gap);
      var sel = i === state.weaponIdx;
      ctx.fillStyle = sel ? 'rgba(87,199,168,0.25)' : 'rgba(10,30,28,0.55)';
      rr(x, H - 74, bw, 56, 12); ctx.fill();
      if (sel) { ctx.strokeStyle = '#57c7a8'; ctx.lineWidth = 2; rr(x, H - 74, bw, 56, 12); ctx.stroke(); }
      ctx.fillStyle = sel ? '#f5e9c8' : 'rgba(245,233,200,0.6)';
      ctx.font = 'bold 15px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(WEAPONS[i].name, x + bw / 2, H - 46);
    }
  }

  function drawDrops() {
    for (var i = 0; i < state.drops.length; i++) {
      var d = state.drops[i];
      var bob = Math.sin(d.t * 6) * 3;
      ctx.save();
      ctx.translate(d.x, d.y + bob);
      ctx.fillStyle = '#d4af37';
      ctx.beginPath(); ctx.moveTo(0, -10); ctx.lineTo(8, 0); ctx.lineTo(0, 10); ctx.lineTo(-8, 0); ctx.closePath(); ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.5)';
      ctx.beginPath(); ctx.moveTo(0, -10); ctx.lineTo(4, 0); ctx.lineTo(0, 10); ctx.fill();
      ctx.restore();
    }
  }

  function drawEffects() {
    for (var i = 0; i < state.effects.length; i++) {
      var e = state.effects[i];
      var p = e.t / e.life;
      ctx.save();
      if (e.type === 'trap') {
        ctx.globalAlpha = Math.min(1, (1 - p) * 2);
        ctx.fillStyle = 'rgba(230,120,60,0.55)';
        rr(e.x - 40, e.y - 28, 80, 56, 8); ctx.fill();
        ctx.fillStyle = 'rgba(255,200,120,0.4)';
        for (var k = 0; k < 8; k++) { ctx.beginPath(); ctx.arc(e.x - 30 + k * 8, e.y - 16 + (k % 3) * 14, 3.5, 0, 7); ctx.fill(); }
      } else if (e.type === 'mist') {
        ctx.globalAlpha = (1 - p) * 0.5;
        var mg = ctx.createRadialGradient(e.x, e.y, 10, e.x, e.y, 120);
        mg.addColorStop(0, 'rgba(180,230,150,0.8)'); mg.addColorStop(1, 'rgba(180,230,150,0)');
        ctx.fillStyle = mg;
        ctx.beginPath(); ctx.arc(e.x, e.y, 120, 0, 7); ctx.fill();
      } else if (e.type === 'hit' || e.type === 'miss') {
        ctx.globalAlpha = 1 - p;
        ctx.strokeStyle = e.type === 'hit' ? '#ffd93d' : 'rgba(255,255,255,0.5)';
        ctx.lineWidth = 4;
        ctx.beginPath(); ctx.arc(e.x, e.y, 20 + p * 30, 0, 7); ctx.stroke();
        if (e.type === 'miss') {
          ctx.fillStyle = 'rgba(255,255,255,0.7)';
          ctx.font = 'bold 14px sans-serif'; ctx.textAlign = 'center';
          ctx.fillText('没拍到!', e.x, e.y - 40);
        }
      } else if (e.type === 'poof') {
        ctx.globalAlpha = (1 - p) * 0.9;
        ctx.fillStyle = '#e8d9b8';
        for (var s = 0; s < 6; s++) {
          var a = s * 1.05, d2 = p * 50;
          ctx.beginPath();
          ctx.arc(e.x + Math.cos(a) * d2, e.y + Math.sin(a) * d2, 8 * (1 - p) + 2, 0, 7);
          ctx.fill();
        }
      } else if (e.type === 'dead') {
        ctx.globalAlpha = 1 - p;
        ctx.fillStyle = '#e5484d';
        ctx.font = 'bold 20px sans-serif'; ctx.textAlign = 'center';
        ctx.fillText('+拍扁!', e.x, e.y - 30 - p * 30);
      }
      ctx.restore();
    }
  }

  function drawPlaying() {
    drawKitchen();
    // 粘虫板垫底
    var i, e;
    for (i = 0; i < state.effects.length; i++) if (state.effects[i].type === 'trap') { drawEffectsOne(state.effects[i]); }
    for (i = 0; i < state.roaches.length; i++) drawRoach(state.roaches[i]);
    drawDrops();
    drawEffects();
    drawHud();
    // 触点武器（触控时才显示）
    if (touch.active) drawWeaponCursor(touch.x, touch.y, touch.pressed);
    // 开局提示
    if (!state.started) {
      ctx.fillStyle = 'rgba(8,25,23,0.55)';
      ctx.fillRect(0, 0, G.W, G.H);
      ctx.fillStyle = '#f5e9c8';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.font = 'bold 30px sans-serif';
      ctx.fillText('瞄准小强，一拍解压', G.W / 2, G.H / 2 - 30);
      ctx.font = '17px sans-serif';
      ctx.fillStyle = 'rgba(245,233,200,0.8)';
      ctx.fillText('点按任意位置开拍 · 底部可切换武器', G.W / 2, G.H / 2 + 16);
      ctx.font = 'bold 22px sans-serif';
      ctx.fillStyle = '#57c7a8';
      ctx.fillText('— 轻触屏幕开始 —', G.W / 2, G.H / 2 + 66);
    }
  }

  function drawEffectsOne(e) { var old = state.effects; state.effects = [e]; drawEffects(); state.effects = old; }

  function bigTitle() {
    var W = G.W;
    ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    // SLIPPER CLUB 副标
    ctx.fillStyle = '#57c7a8';
    ctx.font = 'bold 14px sans-serif';
    ctx.fillText('S L I P P E R   C L U B', W / 2, G.H * 0.20);
    // 主标题：黄字描边（参考原作）
    ctx.font = 'bold 64px sans-serif';
    ctx.lineWidth = 8; ctx.strokeStyle = '#0a2e2c';
    ctx.strokeText('拖鞋大作战', W / 2, G.H * 0.30);
    ctx.fillStyle = '#f0c532';
    ctx.fillText('拖鞋大作战', W / 2, G.H * 0.30);
    ctx.font = '15px sans-serif';
    ctx.fillStyle = 'rgba(245,233,200,0.75)';
    ctx.fillText('瞄准小强，一拍解压。', W / 2, G.H * 0.345);
  }

  function drawMenu() {
    drawKitchen();
    bigTitle();
    var W = G.W, H = G.H;
    // 中景大拖鞋
    drawSlipperAt(W / 2, H * 0.52, false);
    // 一只小强在拖鞋下逃窜
    var rx = W / 2 - 120 + Math.sin(G.now() / 400) * 30;
    var ry = H * 0.66 + Math.cos(G.now() / 300) * 8;
    var demo = new Roach(rx, ry, 1, 0, false);
    demo.angle = Math.PI;
    drawRoach(demo);
    // 统计
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(245,233,200,0.7)';
    ctx.font = '13px sans-serif';
    ctx.fillText('累计拍扁 ' + state.kills + ' 只 · 钻石 ' + state.diamonds, W / 2, H * 0.72);
    // 按钮：开始游戏 / 升级拖鞋
    var bw = W * 0.42, bh = 54, y = H * 0.78;
    var x1 = W * 0.06, x2 = W - W * 0.06 - bw;
    ctx.fillStyle = '#f0c532';
    rr(x1, y, bw, bh, 12); ctx.fill();
    ctx.fillStyle = '#1c2b28';
    ctx.font = 'bold 19px sans-serif';
    ctx.fillText('▶ 开始游戏', x1 + bw / 2, y + bh / 2 + 1);
    ctx.strokeStyle = '#57c7a8'; ctx.lineWidth = 2;
    rr(x2, y, bw, bh, 12); ctx.stroke();
    ctx.fillStyle = '#57c7a8';
    ctx.fillText('升级拖鞋 Lv.' + (state.slipperLv + 1), x2 + bw / 2, y + bh / 2 + 1);
    // 已解锁关卡
    if (EDITION === 'free') {
      // 免费版：解锁进度紧贴按钮，导流条置于其下
      ctx.fillStyle = 'rgba(245,233,200,0.6)';
      ctx.font = '13px sans-serif';
      ctx.fillText('已解锁 ' + FREE_LEVEL_LIMIT + ' / ' + LEVELS.length + ' 关', W / 2, y + bh + 18);
      var barY2 = y + bh + 34;
      ctx.fillStyle = 'rgba(240,197,50,0.16)';
      rr(W * 0.1, barY2, W * 0.8, 40, 10); ctx.fill();
      ctx.strokeStyle = '#f0c532'; ctx.lineWidth = 1.5;
      rr(W * 0.1, barY2, W * 0.8, 40, 10); ctx.stroke();
      ctx.fillStyle = '#f0c532';
      ctx.font = 'bold 14px sans-serif';
      ctx.fillText('★ 解锁完整版 · 全关卡 + 无限复活', W / 2, barY2 + 21);
    } else {
      ctx.fillStyle = 'rgba(245,233,200,0.6)';
      ctx.font = '13px sans-serif';
      ctx.fillText('已解锁 ' + LEVELS.length + ' / ' + LEVELS.length + ' 关', W / 2, y + bh + 28);
    }
  }

  function drawUpgrade() {
    drawKitchen();
    bigTitle();
    var W = G.W, H = G.H;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (var i = 0; i < SLIPPER_UPGRADES.length; i++) {
      var u = SLIPPER_UPGRADES[i];
      var y = H * 0.42 + i * 68;
      var owned = i <= state.slipperLv;
      var canBuy = i === state.slipperLv + 1 && state.diamonds >= u.cost;
      ctx.fillStyle = owned ? 'rgba(87,199,168,0.2)' : 'rgba(10,30,28,0.55)';
      rr(W * 0.08, y, W * 0.84, 56, 12); ctx.fill();
      if (i === state.slipperLv) { ctx.strokeStyle = '#57c7a8'; ctx.lineWidth = 2; rr(W * 0.08, y, W * 0.84, 56, 12); ctx.stroke(); }
      ctx.textAlign = 'left';
      ctx.fillStyle = owned ? '#f5e9c8' : 'rgba(245,233,200,0.6)';
      ctx.font = 'bold 16px sans-serif';
      ctx.fillText(u.name, W * 0.12, y + 28);
      ctx.textAlign = 'right';
      if (owned) { ctx.fillStyle = '#57c7a8'; ctx.font = '13px sans-serif'; ctx.fillText(owned ? (i === state.slipperLv ? '装备中' : '已拥有') : '', W * 0.88, y + 28); }
      else {
        ctx.fillStyle = canBuy ? '#f0c532' : 'rgba(229,72,77,0.8)';
        ctx.font = 'bold 15px sans-serif';
        ctx.fillText('◆ ' + u.cost, W * 0.88, y + 28);
      }
    }
    // 返回按钮
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(10,30,28,0.7)';
    rr(W * 0.3, H - 90, W * 0.4, 50, 12); ctx.fill();
    ctx.fillStyle = '#f5e9c8';
    ctx.font = 'bold 17px sans-serif';
    ctx.fillText('返回主界面', W / 2, H - 64);
  }

  function drawResult() {
    drawKitchen();
    var W = G.W, H = G.H;
    ctx.fillStyle = 'rgba(8,25,23,0.6)';
    ctx.fillRect(0, 0, W, H);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = 'bold 44px sans-serif';
    if (state.resultWin) {
      ctx.fillStyle = '#57c7a8';
      ctx.fillText('关卡通过!', W / 2, H * 0.3);
    } else {
      ctx.fillStyle = '#e5484d';
      ctx.fillText('小强跑了…', W / 2, H * 0.3);
    }
    ctx.fillStyle = '#f5e9c8';
    ctx.font = '18px sans-serif';
    ctx.fillText('拍扁小强 ' + state.score + ' 只 · 最高连杀 ' + state.bestCombo, W / 2, H * 0.4);
    ctx.fillText('钻石 ◆ ' + state.diamonds, W / 2, H * 0.46);
    // 免费版通关最后一关：切到付费导流结算页
    var freeCapReached = EDITION === 'free' && state.resultWin && state.level >= FREE_LEVEL_LIMIT - 1;
    if (freeCapReached) { drawUpgradeCta(W, H); return; }
    var bw = W * 0.5, bh = 54;
    ctx.fillStyle = '#f0c532';
    rr(W * 0.25, H * 0.58, bw, bh, 12); ctx.fill();
    ctx.fillStyle = '#1c2b28';
    ctx.font = 'bold 19px sans-serif';
    ctx.fillText(state.resultWin && state.level < LEVELS.length - 1 ? '下一关 ▶' : '再来一局', W / 2, H * 0.58 + bh / 2 + 1);
    ctx.fillStyle = 'rgba(10,30,28,0.8)';
    rr(W * 0.25, H * 0.58 + bh + 16, bw, bh, 12); ctx.fill();
    ctx.strokeStyle = '#57c7a8'; ctx.lineWidth = 2;
    rr(W * 0.25, H * 0.58 + bh + 16, bw, bh, 12); ctx.stroke();
    ctx.fillStyle = '#f5e9c8';
    ctx.fillText('回主界面', W / 2, H * 0.58 + bh + 16 + bh / 2 + 1);
  }

  // 免费版封顶结算页：付费导流 CTA（按钮由平台 navigateToMiniTool 接管）
  function drawUpgradeCta(W, H) {
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = 'bold 22px sans-serif';
    ctx.fillStyle = '#f0c532';
    ctx.fillText('🎉 前 2 关已通关!', W / 2, H * 0.52);
    ctx.font = '15px sans-serif';
    ctx.fillStyle = 'rgba(245,233,200,0.85)';
    ctx.fillText('完整版解锁：小强帝国 + 客厅总攻 · 无限复活', W / 2, H * 0.57);
    var bw = W * 0.6, bh = 56, by = H * 0.63;
    var canPay = G.platform && G.platform.canNavigatePaid && G.platform.canNavigatePaid() === 'supported';
    if (canPay) {
      ctx.fillStyle = '#f0c532';
      rr(W * 0.2, by, bw, bh, 14); ctx.fill();
      ctx.fillStyle = '#1c2b28';
      ctx.font = 'bold 19px sans-serif';
      ctx.fillText('解锁完整版 ▶', W / 2, by + bh / 2 + 1);
    } else {
      ctx.fillStyle = 'rgba(10,30,28,0.8)';
      rr(W * 0.2, by, bw, bh, 14); ctx.fill();
      ctx.strokeStyle = '#57c7a8'; ctx.lineWidth = 2;
      rr(W * 0.2, by, bw, bh, 14); ctx.stroke();
      ctx.fillStyle = '#f5e9c8';
      ctx.font = 'bold 16px sans-serif';
      ctx.fillText('完整版敬请期待', W / 2, by + bh / 2 + 1);
    }
    ctx.fillStyle = 'rgba(10,30,28,0.8)';
    rr(W * 0.25, by + bh + 16, W * 0.5, 50, 12); ctx.fill();
    ctx.fillStyle = '#f5e9c8';
    ctx.font = 'bold 16px sans-serif';
    ctx.fillText('重玩免费关卡', W / 2, by + bh + 16 + 26);
  }

  // ---------------------------------------------------------------- 输入
  var touch = { x: 0, y: 0, active: false, pressed: false };

  function inRect(px, py, x, y, w, h) { return px >= x && px <= x + w && py >= y && py <= y + h; }

  function onTap(x, y) {
    var W = G.W, H = G.H;
    if (state.scene === 'menu') {
      var bw = W * 0.42, bh = 54, y0 = H * 0.78;
      var x1 = W * 0.06, x2 = W - W * 0.06 - bw;
      if (inRect(x, y, x1, y0, bw, bh)) {
        G.audio.play('click');
        // 免费版：入口落在锁定的关卡时回退
        if (EDITION === 'free' && state.level >= FREE_LEVEL_LIMIT) state.level = FREE_LEVEL_LIMIT - 1;
        startLevel();
        return;
      }
      if (inRect(x, y, x2, y0, bw, bh)) { G.audio.play('click'); state.scene = 'upgrading'; return; }
      // 免费版主界面付费导流条（"已解锁 4/4 关"文案下方）
      if (EDITION === 'free') {
        var barY = y0 + bh + 12, barH = 40;
        if (inRect(x, y, W * 0.1, barY, W * 0.8, barH)) {
          G.audio.play('click');
          if (G.platform && G.platform.canNavigatePaid && G.platform.canNavigatePaid() === 'supported') {
            G.platform.navigateToPaid({ entry: 'menu-bar' });
          }
          return;
        }
      }
    } else if (state.scene === 'upgrading') {
      for (var i = 0; i < SLIPPER_UPGRADES.length; i++) {
        var u = SLIPPER_UPGRADES[i];
        var yy = H * 0.42 + i * 68;
        if (inRect(x, y, W * 0.08, yy, W * 0.84, 56)) {
          if (i === state.slipperLv + 1 && state.diamonds >= u.cost) {
            state.diamonds -= u.cost;
            state.slipperLv = i;
            G.audio.play('levelup');
            save();
          } else G.audio.play('fail');
          return;
        }
      }
      if (inRect(x, y, W * 0.3, H - 90, W * 0.4, 50)) { G.audio.play('click'); state.scene = 'menu'; }
    } else if (state.scene === 'playing') {
      if (!state.started) { state.started = true; return; }
      var bw2 = 66, gap = 10;
      var total = WEAPONS.length * bw2 + (WEAPONS.length - 1) * gap;
      var x0 = (W - total) / 2;
      if (inRect(x, y, x0, H - 74, total, 56)) { // 点武器栏只切换，不开火
        var idx = Math.floor((x - x0) / (bw2 + gap));
        if (idx >= 0 && idx < WEAPONS.length && x <= x0 + total) {
          state.weaponIdx = idx;
          G.audio.play('click');
        }
        return;
      }
      hitAt(x, y);
    } else if (state.scene === 'result') {
      // 免费版封顶页：付费 CTA 与重玩按钮
      var freeCap = EDITION === 'free' && state.resultWin && state.level >= FREE_LEVEL_LIMIT - 1;
      if (freeCap) {
        var ctaW = W * 0.6, ctaH = 56, ctaY = H * 0.63;
        var canPay = G.platform && G.platform.canNavigatePaid && G.platform.canNavigatePaid() === 'supported';
        if (canPay && inRect(x, y, W * 0.2, ctaY, ctaW, ctaH)) {
          G.audio.play('click');
          G.platform.navigateToPaid({ entry: 'result-cta' });
          return;
        }
        if (inRect(x, y, W * 0.25, ctaY + ctaH + 16, W * 0.5, 50)) {
          G.audio.play('click');
          state.level = 0;
          startLevel();
          return;
        }
        return;
      }
      var bw3 = W * 0.5, bh3 = 54;
      if (inRect(x, y, W * 0.25, H * 0.58, bw3, bh3)) {
        G.audio.play('click');
        if (state.resultWin && state.level < LEVELS.length - 1) state.level++;
        startLevel();
      } else if (inRect(x, y, W * 0.25, H * 0.58 + bh3 + 16, bw3, bh3)) {
        G.audio.play('click');
        if (state.resultWin && state.level < LEVELS.length - 1) state.level++; // 回主界面也记住进度
        state.scene = 'menu';
      }
    }
  }

  function onTouch(type, x, y) {
    if (type === 'down') {
      touch.active = true; touch.pressed = true; touch.x = x; touch.y = y;
      onTap(x, y);
    } else if (type === 'move') {
      touch.x = x; touch.y = y;
    } else if (type === 'up') {
      touch.pressed = false;
      // 拖动松手也结算一次（快速滑动拍击）
      if (state.scene === 'playing' && state.started) hitAt(x, y);
    }
  }

  // ---------------------------------------------------------------- 主循环
  function frame() {
    var now = G.now();
    var dt = Math.min(0.05, (now - state.lastT) / 1000);
    state.lastT = now;
    update(dt);
    ctx = G.ctx;
    ctx.clearRect(0, 0, G.W, G.H);
    if (state.scene === 'menu') drawMenu();
    else if (state.scene === 'upgrading') drawUpgrade();
    else if (state.scene === 'playing') drawPlaying();
    else if (state.scene === 'result') drawResult();
    G.raf(frame);
  }

  function boot() {
    G = (_host && _host.G) ? _host.G : _host; // globalThis.G 注入式，或宿主直接就是平台对象
    if (!G || !G.storage || !G.raf) throw new Error('platform G not injected');
    loadSave();
    state.lastT = G.now();
    G.raf(frame);
  }

  // 导出（供平台入口调用：注入平台接口后 boot）
  var exportHost = typeof globalThis !== 'undefined' ? globalThis : _host;
  exportHost.game = {
    WEAPONS: WEAPONS,
    touch: onTouch,
    boot: boot,
    state: state
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);