// ============================================================================
// 拖鞋大作战 SLIPPER CLUB —— 游戏核心（平台无关，微信小游戏 / H5 共用）
// Canvas 2D:精灵与背景优先用平台注入的图片(G.img),没图时退回代码绘制,
// 所以「零图片也能跑」「有图立刻变好看」两种状态都成立。
//
// 平台注入接口（由各平台入口提供）：
//   G.canvas   : 类 HTMLCanvas 对象（有 width/height、getContext）
//   G.audio    : { play(name) } 音效播放器
//   G.storage  : { get(key, def), set(key, val) } 持久化
//   G.raf(fn)  : requestAnimationFrame
//   G.now()    : 毫秒时间戳
//   G.onTouch(handler(type, x, y))  注册触控/点击
//   G.img      : { kitchen, roach, 'roach-flat', slipper, 'wp-spray', 'wp-zap', 'wp-trap' } 可选图片
//   G.safeTop / G.safeBottom : 刘海 / 底部指示条的安全区高度（像素，可缺省）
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
  // 注意 IIFE 是空参调用，_host 为 undefined：读属性前必须先判空，否则整个 core.js 加载即崩；
  // 实际的注入值在全局 globalThis 上，要两处都查
  var ROOT = typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : null);
  var EDITION_SRC = (_host && typeof _host.SB_EDITION === 'string') ? _host.SB_EDITION : (ROOT && typeof ROOT.SB_EDITION === 'string') ? ROOT.SB_EDITION : '';
  var EDITION = EDITION_SRC === 'free' ? 'free' : 'paid';
  var FREE_LEVEL_LIMIT = 2;

  // ---------------------------------------------------------------- 常量与状态
  // ammo:每关限量(-1 = 无限)。特殊武器有限量,「无限用的拖鞋 + 花钻石升级拖鞋」
  // 这条成长线才立得住 —— 否则电击枪又强又无限,没人会用拖鞋
  var WEAPONS = [
    { id: 'slipper', name: '人字拖', range: 110, cd: 340,  power: 1, ammo: -1, tip: '无限使用 · 钻石升级加伤害' },
    { id: 'spray',   name: '杀虫剂', range: 150, cd: 700,  power: 2, aoe: true,  ammo: 4, tip: '一片全灭 · 每关 4 罐' },
    { id: 'zap',     name: '电击枪', range: 130, cd: 520,  power: 3, chain: true, ammo: 3, tip: '连锁跳 3 只 · 每关 3 发' },
    { id: 'trap',    name: '粘虫板', range: 140, cd: 800,  power: 5, place: true, ammo: 2, tip: '踩上持续掉血 · 每关 2 张' }
  ];
  var SLIPPER_UPGRADES = [ // 升级拖鞋：级别 → 伤害倍率与简介
    { name: '人字拖 · 地摊款', mult: 1,   cost: 0 },
    { name: '人字拖 · 加厚款', mult: 1.6, cost: 80 },
    { name: '人字拖 · 钢头款', mult: 2.4, cost: 200 },
    { name: '黄金拖鞋 · 传说', mult: 4,   cost: 500 }
  ];
  var LEVELS = [
    { name: '厨房遭遇战',  quota: 10, spawnMs: 1400, speed: 60,  hp: 1 },
    { name: '深夜卫生间',  quota: 15, spawnMs: 1100, speed: 80,  hp: 2 },
    { name: '客厅总攻',    quota: 20, spawnMs: 900,  speed: 100, hp: 3 },
    { name: '小强帝国',    quota: 30, spawnMs: 700,  speed: 130, hp: 4 }
  ];
  var ROACH_R = 26;          // 小强半径（命中判定）
  var GAME_SECONDS = 45;     // 每关限时
  var HIT_STOP = 0.07;       // 拍扁瞬间的顿帧（秒）:世界冻住一下,手感才"实"
  var MAX_SPLATS = 40;       // 地上最多留多少个拍扁印子

  var state = {
    scene: 'menu',           // menu | playing | result | upgrading
    level: 0,
    score: 0,                // 本关击杀数
    diamonds: 0,
    kills: 0,                // 累计击杀（成就感）
    weaponIdx: 0,
    slipperLv: 0,
    timeLeft: GAME_SECONDS,
    roaches: [],
    effects: [],             // 拍击/死亡/道具特效
    drops: [],               // 掉落钻石
    splats: [],              // 拍扁的小强印子(留在地上直到本关结束)
    floaters: [],            // 飘字(+1 / 连杀)
    ammo: {},                // 本关特殊武器余量
    spawnT: 0, lastT: 0, started: false,
    resultWin: false,
    combo: 0, comboT: 0, bestCombo: 0,
    shake: 0,                // 屏震强度 0..1
    hitStop: 0,              // 顿帧剩余秒数
    slipAnim: 0,             // 拖鞋下拍动画 0..1
    tickAt: 99,              // 最后一次读秒的整秒(最后 5 秒滴答)
    toast: '', toastT: 0,    // 切换武器时的一句说明
    btns: {}                 // 绘制时记下的按钮区域,点击时拿来判定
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
    this.spawn = 0;          // 0→1:出生时从小弹到正常大小
    this.flash = 0;          // 受击白闪剩余秒数
    this.alive = true;
  }
  Roach.prototype.update = function (dt, box) {
    this.spawn = Math.min(1, this.spawn + dt * 5);
    if (this.flash > 0) this.flash -= dt;
    this.turnT -= dt;
    if (this.turnT <= 0) { // 随机折返，模拟小强乱窜
      this.turnT = 0.3 + Math.random() * 0.8;
      this.angle += (Math.random() - 0.5) * 2.4;
    }
    var sp = this.speed * (this.big ? 0.7 : 1);
    this.x += Math.cos(this.angle) * sp * dt;
    this.y += Math.sin(this.angle) * sp * dt;
    var m = this.r + 8;
    if (this.x < box.x0 + m) { this.x = box.x0 + m; this.angle = Math.PI - this.angle; }
    if (this.x > box.x1 - m) { this.x = box.x1 - m; this.angle = Math.PI - this.angle; }
    if (this.y < box.y0 + m) { this.y = box.y0 + m; this.angle = -this.angle; }
    if (this.y > box.y1 - m) { this.y = box.y1 - m; this.angle = -this.angle; }
    this.legPhase += dt * 22;
    this.wobble += dt * 6;
  };

  // ---------------------------------------------------------------- 特效
  function Effect(type, x, y, t, angle) {
    this.type = type; this.x = x; this.y = y; this.t = 0; this.life = t;
    this.angle = angle || 0;
    this.seeds = [Math.random(), Math.random(), Math.random()];
  }
  Effect.prototype.update = function (dt) { this.t += dt; };
  Effect.prototype.done = function () { return this.t >= this.life; };

  // 掉落钻石
  function Drop(x, y) { this.x = x; this.y = y; this.t = 0; this.vy = -60; }
  Drop.prototype.update = function (dt) {
    this.t += dt; this.vy += 300 * dt; this.y += this.vy * dt;
    // 落地在活动区底边,不能压到武器栏上(以前按 G.H-40 算,钻石会停在武器栏里)
    var floorY = G.H - BOT - 110;
    if (this.y > floorY) { this.y = floorY; this.vy = 0; }
  };
  Drop.prototype.done = function () { return this.t > 6; };

  // 飘字:得分 / 连杀,往上飘并淡出
  function Floater(x, y, text, kind) { this.x = x; this.y = y; this.text = text; this.kind = kind || 'score'; this.t = 0; }
  Floater.prototype.done = function () { return this.t > 0.75; };

  // ---------------------------------------------------------------- 战斗
  function weaponPower() {
    var w = WEAPONS[state.weaponIdx];
    var mult = w.id === 'slipper' ? SLIPPER_UPGRADES[state.slipperLv].mult : 1;
    return { w: w, dmg: w.power * mult };
  }

  // 小强可以活动的范围(让开顶部 HUD 和底部武器栏)
  function playBox() {
    return { x0: 12, x1: G.W - 12, y0: TOP + 118, y1: G.H - BOT - 92 };
  }

  var lastHitT = 0; // 武器冷却

  function spawnRoach() {
    var lv = LEVELS[state.level];
    var box = playBox();
    var W = box.x1, H = box.y1, x, y, edge = Math.random();
    if (edge < 0.55) { x = box.x0 + 40 + Math.random() * (W - box.x0 - 80); y = box.y0 + Math.random() * 70; }
    else if (edge < 0.78) { x = box.x0 + 30; y = box.y0 + 60 + Math.random() * (H - box.y0 - 120); }
    else { x = W - 30; y = box.y0 + 60 + Math.random() * (H - box.y0 - 120); }
    var big = state.level >= 2 && Math.random() < 0.15;
    state.roaches.push(new Roach(x, y, lv.hp + (big ? 2 : 0), lv.speed, big));
  }

  // 用一次特殊武器的弹药;无限用的返回 true,没弹药返回 false(不动状态)
  function useAmmo(w) {
    if (w.ammo < 0) return true;
    if ((state.ammo[w.id] | 0) <= 0) return false;
    state.ammo[w.id]--;
    return true;
  }

  // 距 (x,y) 最近的小强下标,没有返回 -1
  function nearestTo(x, y, maxD) {
    var best = -1, bd = maxD * maxD;
    for (var j = 0; j < state.roaches.length; j++) {
      var r = state.roaches[j];
      var d2 = (r.x - x) * (r.x - x) + (r.y - y) * (r.y - y);
      if (d2 < bd) { bd = d2; best = j; }
    }
    return best;
  }

  function hitAt(x, y) {
    if (state.hitStop > 0.03) return;          // 顿帧最紧的那一小段不响应(后半段可以预输入)
    var now = G.now();
    var wp = weaponPower(), w = wp.w;
    if (now - lastHitT < w.cd) return;

    if (w.place) {
      // 粘虫板：放置陷阱，靠近的小强逐秒掉血
      if (!useAmmo(w)) { G.audio.play('fail'); showToast(w.name + '用完了'); return; }
      lastHitT = now;
      state.effects.push(new Effect('trap', x, y, 8));
      state.effects.push(new Effect('slam', x, y, 0.25));
      G.audio.play('trap');
      if (G.platform && G.platform.vibrate) G.platform.vibrate(false);
      return;
    }

    // 范围内的目标,按离拍击点的距离从近到远
    var order = [], i;
    for (i = 0; i < state.roaches.length; i++) {
      var r = state.roaches[i];
      if (Math.hypot(r.x - x, r.y - y) < w.range + r.r) order.push(i);
    }
    if (!order.length) {
      if (w.id === 'slipper') {                 // 拍空:连击断,提示"没拍到"
        state.combo = 0;
        state.effects.push(new Effect('miss', x, y, 0.5));
        state.effects.push(new Effect('slam', x, y, 0.22));
      } else if (w.aoe) {
        state.effects.push(new Effect('mist', x, y, 0.8));
      }
      lastHitT = now;
      return;
    }
    order.sort(function (a, b) {
      var ra = state.roaches[a], rb = state.roaches[b];
      return ((ra.x - x) * (ra.x - x) + (ra.y - y) * (ra.y - y)) - ((rb.x - x) * (rb.x - x) + (rb.y - y) * (rb.y - y));
    });
    if (w.id !== 'slipper' && !useAmmo(w)) { G.audio.play('fail'); showToast(w.name + '用完了'); return; }
    lastHitT = now;

    var first = state.roaches[order[0]];
    var px = first.x, py = first.y;             // 记住第一只的位置(连锁 / 特效都以它为准)
    var dmg = wp.dmg;
    damage(order[0], dmg, x, y);
    if (w.aoe) {
      // 范围:其余目标全部命中(倒序删,下标不乱)
      for (i = order.length - 1; i >= 1; i--) damage(order[i], dmg, x, y);
      state.effects.push(new Effect('mist', px, py, 0.8));
    } else if (w.chain) {
      // 连锁:从上一只的位置找最近的下一只,最多再跳 2 只
      for (var hop = 0; hop < 2; hop++) {
        var j = nearestTo(px, py, 170);
        if (j < 0) break;
        px = state.roaches[j].x; py = state.roaches[j].y;
        state.effects.push(new Effect('zap', x, y, 0.18, 0)); // 简化:电弧落在目标处
        state.effects[state.effects.length - 1].x = px;
        state.effects[state.effects.length - 1].y = py;
        damage(j, dmg, x, y);
      }
    }

    G.audio.play(w.id === 'slipper' ? 'slap' : w.id === 'zap' ? 'zap' : 'spray');
    // 平台触感反馈（小红书 §3.13；其他端 G.platform 不存在则跳过）
    if (G.platform && G.platform.vibrate) G.platform.vibrate(w.id === 'slipper');
    state.combo++; state.comboT = 2;
    if (state.combo > state.bestCombo) state.bestCombo = state.combo;
    if (state.combo >= 3) {
      state.floaters.push(new Floater(px, py - 34, state.combo + ' 连杀', 'combo'));
    }
  }

  function damage(idx, dmg, hx, hy) {
    var r = state.roaches[idx];
    if (!r) return;
    r.hp -= dmg;
    if (r.hp > 0) {
      r.flash = 0.12;                           // 没拍死:白闪一下 + 小击退
      var len = Math.hypot(r.x - hx, r.y - hy) || 1;
      r.x += (r.x - hx) / len * 14;
      r.y += (r.y - hy) / len * 14;
      state.effects.push(new Effect('hit', r.x, r.y, 0.3));
      return;
    }
    // 拍扁:一顿一震,地上留下印子,飘得分
    state.roaches.splice(idx, 1);
    state.score++;
    state.kills++;
    var gain = r.big ? 5 : 1;
    state.diamonds += gain;
    state.splats.push({ x: r.x, y: r.y, a: r.angle, t: 0, big: r.big });
    if (state.splats.length > MAX_SPLATS) state.splats.shift();
    state.floaters.push(new Floater(r.x, r.y - 12, '+' + gain, 'score'));
    state.effects.push(new Effect('burst', r.x, r.y, 0.4, r.angle));
    state.effects.push(new Effect('poof', r.x, r.y, 0.5));
    state.shake = Math.min(1, state.shake + (r.big ? 0.6 : 0.34));
    state.hitStop = Math.max(state.hitStop, HIT_STOP);
    G.audio.play('squish');
    G.audio.play('coin');
    if (Math.random() < 0.35) state.drops.push(new Drop(r.x, r.y - 10));
    if (state.score >= LEVELS[state.level].quota) finish(true);
  }

  function finish(win) {
    state.scene = 'result';
    state.resultWin = win;
    state.combo = 0;
    state.shake = 0;
    state.hitStop = 0;
    if (!win) G.audio.play('fail');
    else G.audio.play('levelup');
    // 失败保留 30% 钻石收益，胜利全额 + 通关奖励
    if (!win) state.diamonds = Math.max(0, state.diamonds - Math.floor(state.diamonds * 0.7));
    else state.diamonds += 20 + state.level * 10;
    // 关注 / 赞赏不再在通关瞬间自动连弹两个窗口 —— 改成结算页上由玩家自己点的按钮
    save();
  }

  function startLevel() {
    // 免费版关卡门控：超过解锁上限时回退到最后一关（理论上入口已拦，双保险）
    if (EDITION === 'free' && state.level >= FREE_LEVEL_LIMIT) state.level = FREE_LEVEL_LIMIT - 1;
    state.scene = 'playing';
    state.score = 0;
    state.timeLeft = GAME_SECONDS;
    state.roaches = [];
    state.effects = [];
    state.drops = [];
    state.splats = [];
    state.floaters = [];
    state.ammo = {};
    for (var i = 0; i < WEAPONS.length; i++) if (WEAPONS[i].ammo > 0) state.ammo[WEAPONS[i].id] = WEAPONS[i].ammo;
    state.spawnT = -1;                           // 开局第一帧就刷,不用干等
    state.combo = 0;
    state.bestCombo = 0;
    state.started = false;
    state.shake = 0;
    state.hitStop = 0;
    state.tickAt = 99;
    state.toastT = 0;
    // 上局用的是特殊武器且本关没有弹药 → 回到拖鞋
    if (WEAPONS[state.weaponIdx].ammo > 0) state.weaponIdx = 0;
  }

  function showToast(text) { state.toast = text; state.toastT = 1.8; }

  // ---------------------------------------------------------------- 更新
  function update(dt) {
    if (state.toastT > 0) state.toastT -= dt;
    // 飘字与印子在任何场景都走(结算页上还能看到最后的余韵)
    var i;
    for (i = state.floaters.length - 1; i >= 0; i--) { state.floaters[i].t += dt; if (state.floaters[i].done()) state.floaters.splice(i, 1); }
    for (i = 0; i < state.splats.length; i++) state.splats[i].t += dt;
    if (state.scene !== 'playing') return;
    if (!state.started) return;                  // “预备…拍!” 提示期间不计时
    if (state.hitStop > 0) { state.hitStop -= dt; return; }   // 顿帧:世界冻一下

    state.timeLeft -= dt;
    // 最后 5 秒读秒
    var sec = Math.ceil(state.timeLeft);
    if (sec <= 5 && sec >= 1 && sec !== state.tickAt) { state.tickAt = sec; G.audio.play('tick'); }
    if (state.comboT > 0) { state.comboT -= dt; if (state.comboT <= 0) state.combo = 0; }
    var lv = LEVELS[state.level];
    state.spawnT -= dt;
    if (state.spawnT <= 0 && state.roaches.length < 14) {
      spawnRoach();
      // 关卡越往后刷得越密;开局前 3 秒额外多刷两只,别让玩家干等
      if (state.timeLeft > GAME_SECONDS - 3 && Math.random() < 0.5) spawnRoach();
      state.spawnT = lv.spawnMs / 1000 * (0.7 + Math.random() * 0.6);
    }
    var box = playBox();
    for (i = state.roaches.length - 1; i >= 0; i--) state.roaches[i].update(dt, box);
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
      if (Math.hypot(d.x - G.W / 2, d.y - (G.H - 60)) < 70) { // 靠近底部自动吸收
        state.diamonds += 1;
        state.floaters.push(new Floater(d.x, d.y - 8, '+1', 'score'));
        G.audio.play('coin');
        state.drops.splice(i, 1);
        save();
      } else if (d.done()) state.drops.splice(i, 1);
    }
    if (state.timeLeft <= 0) finish(false);
  }

  // ---------------------------------------------------------------- 输入
  var touch = { x: 0, y: 0, x0: 0, y0: 0, active: false, pressed: false };

  function inRect(px, py, b) { return b && px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h; }
  function hitBtn(group, x, y) {
    var list = state.btns[group] || [];
    for (var i = 0; i < list.length; i++) if (inRect(x, y, list[i])) return list[i];
    return null;
  }

  function onTap(x, y) {
    var W = G.W, H = G.H;
    if (state.scene === 'menu') {
      var b = hitBtn('menu', x, y);
      if (b) {
        G.audio.play('click');
        if (b.id === 'start') {
          // 免费版：入口落在锁定的关卡时回退
          if (EDITION === 'free' && state.level >= FREE_LEVEL_LIMIT) state.level = FREE_LEVEL_LIMIT - 1;
          startLevel();
        } else if (b.id === 'upgrade') {
          state.scene = 'upgrading';
        } else if (b.id === 'paid') {
          // 免费版主界面付费导流条
          if (G.platform && G.platform.canNavigatePaid && G.platform.canNavigatePaid() === 'supported') {
            G.platform.navigateToPaid({ entry: 'menu-bar' });
          }
        }
      }
    } else if (state.scene === 'upgrading') {
      var i, u;
      for (i = 0; i < SLIPPER_UPGRADES.length; i++) {
        u = SLIPPER_UPGRADES[i];
        if (inRect(x, y, state.btns['up' + i])) {
          if (i === state.slipperLv + 1 && state.diamonds >= u.cost) {
            state.diamonds -= u.cost;
            state.slipperLv = i;
            G.audio.play('levelup');
            if (G.platform && G.platform.vibrate) G.platform.vibrate(true);
            save();
          } else G.audio.play('fail');
          return;
        }
      }
      if (inRect(x, y, state.btns.upBack)) { G.audio.play('click'); state.scene = 'menu'; }
    } else if (state.scene === 'playing') {
      if (!state.started) { state.started = true; return; }
      var wb = state.btns.wbar;
      if (inRect(x, y, wb)) {                     // 点武器栏只切换，不开火
        var idx = -1, k;
        for (k = 0; k < WEAPONS.length; k++) if (inRect(x, y, state.btns['wp' + k])) idx = k;
        if (idx >= 0 && idx !== state.weaponIdx) {
          state.weaponIdx = idx;
          var w = WEAPONS[idx];
          var left = w.ammo < 0 ? '' : ' · 剩 ' + (state.ammo[w.id] | 0);
          showToast(w.name + ':' + w.tip.replace(/ · 每关.*$/, '') + left);
          G.audio.play('click');
        }
        return;
      }
      hitAt(x, y);
    } else if (state.scene === 'result') {
      var rb = hitBtn('result', x, y);
      if (!rb) return;
      G.audio.play('click');
      if (rb.id === 'paid') { G.platform.navigateToPaid({ entry: 'result-cta' }); return; }
      if (rb.id === 'follow') { if (G.platform.follow) G.platform.follow(); return; }
      if (rb.id === 'reward') { if (G.platform.reward) G.platform.reward(); return; }
      if (rb.id === 'replay') { state.level = 0; startLevel(); return; }        // 免费版封顶页的"重玩免费关卡"
      if (rb.id === 'next') {
        if (state.resultWin && state.level < LEVELS.length - 1) state.level++;
        startLevel();
      } else if (rb.id === 'home') {
        if (state.resultWin && state.level < LEVELS.length - 1) state.level++;   // 回主界面也记住进度
        state.scene = 'menu';
      }
    }
  }

  function onTouch(type, x, y) {
    if (type === 'down') {
      touch.active = true; touch.pressed = true;
      touch.x = touch.x0 = x; touch.y = touch.y0 = y;
      state.slipAnim = 1;                        // 按下 = 拖鞋举起来准备拍
      onTap(x, y);
    } else if (type === 'move') {
      touch.x = x; touch.y = y;
    } else if (type === 'up') {
      touch.pressed = false;
      touch.active = false;                      // 松手后拖鞋淡出,不挡视线
      // 拖动松手也结算一次(快速滑动拍击);原地按下松开不算,免得一次点击拍两下
      if (state.scene === 'playing' && state.started && Math.hypot(x - touch.x0, y - touch.y0) > 14) hitAt(x, y);
    }
  }

  // ---------------------------------------------------------------- 绘制
  var ctx = null;
  var TOP = 0, BOT = 0;                         // 顶部 / 底部安全区(每帧从平台读,避开刘海和指示条)

  function rr(x, y, w, h, r) { // 圆角矩形路径
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
  function easeOutCubic(t) { t = Math.min(1, Math.max(0, t)); return 1 - Math.pow(1 - t, 3); }
  function easeOutBack(t) { t = Math.min(1, Math.max(0, t)); var c = 1.70158; return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2); }
  function img(name) {                          // 已解码完成的图片,没加载到 / 没提供 → null
    var im = G.img && G.img[name];
    return (im && im.complete && im.naturalWidth) ? im : null;
  }

  function drawKitchen() {
    var W = G.W, H = G.H;
    var bg = img('kitchen');
    if (bg) {
      // 铺满并居中裁切(cover):四周多画 24px,屏震时不露边
      var k = Math.max((W + 48) / bg.naturalWidth, (H + 48) / bg.naturalHeight);
      var dw = bg.naturalWidth * k, dh = bg.naturalHeight * k;
      ctx.drawImage(bg, (W - dw) / 2, (H - dh) / 2, dw, dh);
      return;
    }
    // 没有背景图:深青厨房(程序化)
    var g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, '#0e3a38');
    g.addColorStop(0.6, '#134744');
    g.addColorStop(1, '#0a2e2c');
    ctx.fillStyle = g;
    ctx.fillRect(-24, -24, W + 48, H + 48);
    var tw = W / 5;
    for (var i = 0; i < 5; i++) {
      for (var j = 0; j < 4; j++) {
        if ((i + j) % 2 === 0) {
          ctx.fillStyle = 'rgba(255,255,255,0.045)';
          ctx.fillRect(i * tw, H * 0.52 + j * (H * 0.48 / 4), tw, H * 0.48 / 4);
        }
      }
    }
    ctx.fillStyle = 'rgba(30,90,80,0.55)';
    rr(0, 60, W * 0.34, H * 0.4, 12); ctx.fill();
    rr(W * 0.72, H * 0.32, W * 0.3, H * 0.3, 12); ctx.fill();
  }

  // ---- 小强 ------------------------------------------------------------------
  function drawRoachBodyFallback() {            // 代码画的小强(原点在身体中心,朝 +x)
    var wig = Math.sin(this && this.legPhase || 0) * 0.5;
    ctx.strokeStyle = '#3a2416';
    ctx.lineWidth = 4; ctx.lineCap = 'round';
    for (var i = 0; i < 6; i++) {
      var side = i < 3 ? 1 : -1;
      var k = i % 3;
      var lx = -10 + k * 10;
      var spread = Math.sin((this ? this.legPhase : 0) + k * 2.1) * 5;
      ctx.beginPath();
      ctx.moveTo(lx, 0);
      ctx.lineTo(lx - 6, side * (14 + spread));
      ctx.lineTo(lx - 12, side * (22 + spread));
      ctx.stroke();
    }
    var bg = ctx.createRadialGradient(-4, -6, 3, 0, 0, 26);
    bg.addColorStop(0, '#8a5a2e');
    bg.addColorStop(0.7, '#5c3a1c');
    bg.addColorStop(1, '#3a2416');
    ctx.fillStyle = bg;
    ctx.beginPath(); ctx.ellipse(0, 0, 22, 13, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#4a2e18';
    ctx.beginPath(); ctx.ellipse(20, 0, 8, 6.5, 0, 0, 7); ctx.fill();
    ctx.strokeStyle = '#3a2416'; ctx.lineWidth = 2;
    for (var a = -1; a <= 1; a += 2) {
      ctx.beginPath();
      ctx.moveTo(26, a * 3);
      ctx.quadraticCurveTo(36, a * 8, 42, a * 4 + Math.sin(this ? this.wobble : 0) * 3);
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(255,220,160,0.25)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(-18, 0); ctx.lineTo(12, 0); ctx.stroke();
  }

  function drawRoach(r) {
    var s = r.r * 3.1;                          // 精灵含腿和触须,画得比碰撞半径大
    var k = r.spawn < 1 ? Math.max(0.05, easeOutBack(r.spawn)) : 1;   // 出生:从小弹到正常大小
    ctx.save();
    ctx.translate(r.x, r.y);
    ctx.rotate(r.angle);
    ctx.fillStyle = 'rgba(25,30,25,0.20)';      // 影子
    ctx.beginPath(); ctx.ellipse(4, 6, r.r * 1.15, r.r * 0.78, 0, 0, 7); ctx.fill();
    // 只有一帧精灵:靠呼吸式的缩放和一点点摆头做出爬行感
    var bob = 1 + Math.sin(r.legPhase) * 0.045;
    ctx.scale(k * bob, k * (2 - bob));
    ctx.rotate(Math.sin(r.wobble) * 0.05);
    var im = img('roach');
    if (im) ctx.drawImage(im, -s / 2, -s / 2, s, s);
    else drawRoachBodyFallback.call(r);
    if (r.flash > 0) {                           // 受击白闪
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = Math.min(1, r.flash / 0.12) * 0.8;
      if (im) ctx.drawImage(im, -s / 2, -s / 2, s, s);
      else { ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.ellipse(0, 0, 22, 13, 0, 0, 7); ctx.fill(); }
    }
    ctx.restore();
    if (r.hp < r.maxHp) {                       // 血条（受伤时）
      var bw = r.r * 1.6;
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      rr(r.x - bw / 2, r.y - r.r - 12, bw, 5, 2.5); ctx.fill();
      ctx.fillStyle = '#e5484d';
      rr(r.x - bw / 2, r.y - r.r - 12, bw * Math.max(0, r.hp / r.maxHp), 5, 2.5); ctx.fill();
    }
  }

  // 拍扁的印子:先"啪"地压大再回弹定格,留在地上直到本关结束。
  // 出的图本身是一只完整小强(带绿浆),直接贴在地上和活小强分不出来 —— 所以纵向压扁 +
  // 降饱和压暗,再垫一摊绿浆,一眼就是"尸体"而不是活物。
  function drawSplats() {
    var im = img('roach-flat');
    for (var i = 0; i < state.splats.length; i++) {
      var sp = state.splats[i];
      var st = Math.min(1, sp.t / 0.14);
      var sc = 1.45 - 0.45 * easeOutCubic(st);
      var size = ROACH_R * 3.1 * (sp.big ? 1.5 : 1) * 0.96;
      ctx.save();
      ctx.globalAlpha = 0.35 + 0.6 * st;
      ctx.translate(sp.x, sp.y);
      ctx.rotate(sp.a);
      ctx.scale(sc, sc);
      // 绿浆:印子的"底座",三块椭圆错开,边缘不规则
      ctx.fillStyle = 'rgba(128,196,38,0.55)';
      ctx.beginPath();
      ctx.ellipse(-size * 0.12, size * 0.05, size * 0.36, size * 0.17, 0.3, 0, 7);
      ctx.ellipse(size * 0.1, -size * 0.04, size * 0.3, size * 0.14, -0.2, 0, 7);
      ctx.ellipse(0, size * 0.08, size * 0.22, size * 0.1, 0, 0, 7);
      ctx.fill();
      ctx.scale(1, 0.62);                         // 纵向压扁:俯视看就是"被拍平了"
      if (im) {
        try { ctx.filter = 'saturate(0.55) brightness(0.8)'; } catch (e) { /* 老内核不支持 filter,原样画 */ }
        ctx.drawImage(im, -size / 2, -size / 2, size, size);
        try { ctx.filter = 'none'; } catch (e) { /* 忽略 */ }
      } else {
        ctx.fillStyle = 'rgba(74,46,24,0.75)';
        ctx.beginPath(); ctx.ellipse(0, 0, 27, 15, 0, 0, 7); ctx.fill();
        ctx.strokeStyle = 'rgba(58,36,22,0.7)'; ctx.lineWidth = 3; ctx.lineCap = 'round';
        for (var k = 0; k < 6; k++) {
          var side = k < 3 ? 1 : -1;
          ctx.beginPath(); ctx.moveTo(-12 + (k % 3) * 12, 0); ctx.lineTo(-18 + (k % 3) * 14, side * 24); ctx.stroke();
        }
      }
      ctx.restore();
    }
  }

  // ---- 拖鞋与武器 --------------------------------------------------------------
  var SLIP_W = 150;                             // 拖鞋精灵的绘制边长
  function drawSlipperAt(x, y, press) {
    var k = press || 0;                          // 0..1:下拍动画
    var im = img('slipper');
    ctx.save();
    ctx.translate(x + k * 6, y + k * 10);
    ctx.rotate(-0.5 + k * 0.5);
    var sc = 1 - k * 0.16;
    // 影子
    ctx.save();
    ctx.translate(6, 12);
    ctx.scale(sc, sc);
    if (im) { ctx.globalAlpha = 0.22; ctx.drawImage(im, -SLIP_W / 2, -SLIP_W / 2, SLIP_W, SLIP_W); }
    else { ctx.fillStyle = 'rgba(0,0,0,0.2)'; ctx.beginPath(); ctx.ellipse(0, 0, 46, 72, 0, 0, 7); ctx.fill(); }
    ctx.restore();
    ctx.scale(sc, sc);
    if (im) ctx.drawImage(im, -SLIP_W / 2, -SLIP_W / 2, SLIP_W, SLIP_W);
    else {
      var g = ctx.createLinearGradient(-40, -70, 40, 70);
      g.addColorStop(0, '#e8d9b8'); g.addColorStop(1, '#c9b48c');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.ellipse(0, 0, 46, 72, 0, 0, 7); ctx.fill();
      ctx.fillStyle = '#1f8f88';
      ctx.beginPath(); ctx.ellipse(0, -6, 40, 62, 0, 0, 7); ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.18)';
      for (var i = -2; i <= 2; i++) for (var j = -3; j <= 3; j++) {
        if ((i + j) % 2 === 0) { ctx.beginPath(); ctx.arc(i * 13, j * 15, 2.6, 0, 7); ctx.fill(); }
      }
      ctx.strokeStyle = '#e8862a'; ctx.lineWidth = 13; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(-24, 34); ctx.lineTo(0, -2); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(24, 34); ctx.lineTo(0, -2); ctx.stroke();
    }
    ctx.restore();
  }

  // 武器造型(原点在握持处):有图用图,没图用代码画
  function drawWeaponGlyph(id, x, y, k) {
    if (id === 'slipper') {
      ctx.save(); ctx.translate(x, y); ctx.rotate(0.45); ctx.scale(k, k);   // 竖着放正一点
      var im0 = img('slipper');
      if (im0) ctx.drawImage(im0, -SLIP_W / 2, -SLIP_W / 2, SLIP_W, SLIP_W);
      else {
        ctx.fillStyle = '#c9b48c'; ctx.beginPath(); ctx.ellipse(0, 0, 46, 72, 0, 0, 7); ctx.fill();
        ctx.fillStyle = '#1f8f88'; ctx.beginPath(); ctx.ellipse(0, -6, 40, 62, 0, 0, 7); ctx.fill();
        ctx.strokeStyle = '#e8862a'; ctx.lineWidth = 13; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(-24, 34); ctx.lineTo(0, -2); ctx.lineTo(24, 34); ctx.stroke();
      }
      ctx.restore();
      return;
    }
    var im = img('wp-' + id);
    ctx.save();
    ctx.translate(x, y);
    if (im) {
      var s = 104 * k;
      ctx.rotate(id === 'spray' ? 0.5 : -0.5);
      ctx.drawImage(im, -s / 2, -s / 2, s, s);
      ctx.restore();
      return;
    }
    ctx.scale(k, k);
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

  function drawWeaponCursor(x, y, press) {
    var id = WEAPONS[state.weaponIdx].id;
    if (id === 'slipper') { drawSlipperAt(x, y, press); return; }
    var k = press || 0;
    ctx.save();
    ctx.translate(x, y + k * 6);
    ctx.scale(1 - k * 0.12, 1 - k * 0.12);
    drawWeaponGlyph(id, 0, 0, 1);
    ctx.restore();
  }

  function drawDiamond(x, y, r) {
    ctx.fillStyle = '#d4af37';
    ctx.beginPath(); ctx.moveTo(x, y - r); ctx.lineTo(x + r * 0.8, y); ctx.lineTo(x, y + r); ctx.lineTo(x - r * 0.8, y); ctx.closePath(); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    ctx.beginPath(); ctx.moveTo(x, y - r); ctx.lineTo(x + r * 0.35, y); ctx.lineTo(x, y + r); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = 'rgba(120,85,10,0.8)'; ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.moveTo(x, y - r); ctx.lineTo(x + r * 0.8, y); ctx.lineTo(x, y + r); ctx.lineTo(x - r * 0.8, y); ctx.closePath(); ctx.stroke();
  }

  // ---- HUD --------------------------------------------------------------------
  function drawHud() {
    var W = G.W;
    var px = 12, py = TOP + 10, pw = W - 24, ph = 50;
    ctx.save();
    // 顶部信息板:左=关卡名 中=倒计时 右=钻石
    ctx.fillStyle = 'rgba(10,30,28,0.74)'; rr(px, py, pw, ph, 16); ctx.fill();
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#f5e9c8'; ctx.font = 'bold 17px sans-serif'; ctx.textAlign = 'left';
    ctx.fillText(LEVELS[state.level].name, px + 16, py + ph / 2);
    var low = state.timeLeft < 10;
    var pulse = low ? 1 + 0.14 * Math.max(0, (state.timeLeft % 1) - 0.6) / 0.4 : 1;
    ctx.fillStyle = low ? '#ff7b7b' : '#ffffff';
    ctx.font = 'bold ' + Math.round(24 * pulse) + 'px sans-serif'; ctx.textAlign = 'center';
    ctx.fillText(Math.max(0, Math.ceil(state.timeLeft)) + 's', W / 2, py + ph / 2);
    drawDiamond(W - 78, py + ph / 2, 9);
    ctx.fillStyle = '#f5e9c8'; ctx.font = 'bold 17px sans-serif'; ctx.textAlign = 'right';
    ctx.fillText(String(state.diamonds), W - 24, py + ph / 2);
    // 进度条(文字压在条上)
    var q = LEVELS[state.level].quota;
    var p = Math.min(1, state.score / q);
    var by = py + ph + 8, bw = W - 24;
    ctx.fillStyle = 'rgba(10,30,28,0.6)'; rr(px, by, bw, 14, 7); ctx.fill();
    if (p > 0) {
      var g = ctx.createLinearGradient(px, 0, px + bw, 0);
      g.addColorStop(0, '#57c7a8'); g.addColorStop(1, '#f0c532');
      ctx.fillStyle = g; rr(px, by, Math.max(14, bw * p), 14, 7); ctx.fill();
    }
    ctx.fillStyle = '#ffffff'; ctx.font = 'bold 12px sans-serif'; ctx.textAlign = 'center';
    ctx.shadowColor = 'rgba(0,0,0,0.55)'; ctx.shadowBlur = 3;
    ctx.fillText('小强 ' + state.score + ' / ' + q, W / 2, by + 7);
    ctx.shadowBlur = 0;
    // 连杀
    if (state.combo >= 3) {
      var pop = state.comboT > 1.85 ? 1 + 0.45 * (state.comboT - 1.85) / 0.15 : 1;
      ctx.save();
      ctx.translate(W / 2, TOP + 132);
      ctx.scale(pop, pop);
      ctx.globalAlpha = Math.min(1, state.comboT * 2);
      ctx.font = 'bold ' + (22 + Math.min(14, state.combo)) + 'px sans-serif';
      ctx.lineWidth = 5; ctx.strokeStyle = '#5a2a08'; ctx.strokeText(state.combo + ' 连杀', 0, 0);
      ctx.fillStyle = '#ffb347'; ctx.fillText(state.combo + ' 连杀', 0, 0);
      ctx.restore();
    }
    // 切换武器的一句说明
    if (state.toastT > 0 && state.toast) {
      ctx.globalAlpha = Math.min(1, state.toastT * 2.5);
      ctx.font = '13px sans-serif';
      var tw = ctx.measureText(state.toast).width + 28;
      ctx.fillStyle = 'rgba(10,30,28,0.86)'; rr(W / 2 - tw / 2, TOP + 136, tw, 30, 15); ctx.fill();
      ctx.fillStyle = '#f5e9c8'; ctx.textAlign = 'center';
      ctx.fillText(state.toast, W / 2, TOP + 151);
    }
    ctx.restore();
  }

  function drawWeaponBar() {
    var W = G.W, H = G.H;
    var gap = 8, bh = 60;
    var byy = H - BOT - 14 - bh;
    var bw = Math.min(86, (W - 24 - gap * 3) / 4);
    var total = WEAPONS.length * bw + (WEAPONS.length - 1) * gap;
    var x0 = (W - total) / 2;
    state.btns.wbar = { x: x0, y: byy, w: total, h: bh };
    ctx.save();
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (var i = 0; i < WEAPONS.length; i++) {
      var x = x0 + i * (bw + gap);
      var sel = i === state.weaponIdx;
      var w = WEAPONS[i];
      var left = w.ammo < 0 ? -1 : (state.ammo[w.id] | 0);
      var empty = left === 0;
      state.btns['wp' + i] = { x: x, y: byy, w: bw, h: bh };
      ctx.globalAlpha = empty ? 0.45 : 1;
      ctx.fillStyle = sel ? 'rgba(87,199,168,0.95)' : 'rgba(10,30,28,0.74)';
      rr(x, byy, bw, bh, 14); ctx.fill();
      if (sel) { ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2; rr(x + 2, byy + 2, bw - 4, bh - 4, 12); ctx.stroke(); }
      drawWeaponGlyph(w.id, x + bw / 2, byy + 23, w.id === 'slipper' ? 0.3 : 0.4);
      ctx.fillStyle = sel ? '#0f2a26' : 'rgba(245,233,200,0.92)';
      ctx.font = 'bold 12px sans-serif';
      ctx.fillText(w.name, x + bw / 2, byy + bh - 11);
      if (left >= 0) {                            // 余量角标
        ctx.fillStyle = empty ? '#e5484d' : '#f0c532';
        ctx.beginPath(); ctx.arc(x + bw - 4, byy + 5, 10, 0, 7); ctx.fill();
        ctx.fillStyle = '#1c2b28'; ctx.font = 'bold 12px sans-serif';
        ctx.fillText(String(left), x + bw - 4, byy + 6);
      } else {
        // 拖鞋无限用,没有余量角标;等级做成黄底小牌贴在按钮右上角,和余量角标同一套视觉
        var lt = 'Lv' + (state.slipperLv + 1);
        ctx.font = 'bold 11px sans-serif'; ctx.textAlign = 'center';
        var lw = ctx.measureText(lt).width + 10;
        ctx.fillStyle = '#f0c532'; rr(x + bw - lw - 3, byy - 2, lw, 15, 7); ctx.fill();
        ctx.fillStyle = '#1c2b28';
        ctx.fillText(lt, x + bw - 3 - lw / 2, byy + 6);
      }
    }
    ctx.restore();
  }

  // ---- 掉落 / 特效 / 飘字 --------------------------------------------------------
  function drawDrops() {
    for (var i = 0; i < state.drops.length; i++) {
      var d = state.drops[i];
      drawDiamond(d.x, d.y + Math.sin(d.t * 6) * 3, 11);
    }
  }

  function drawEffects() {
    for (var i = 0; i < state.effects.length; i++) {
      var e = state.effects[i];
      var p = e.t / e.life;
      ctx.save();
      if (e.type === 'trap') {
        ctx.globalAlpha = Math.min(1, (1 - p) * 2.5);
        ctx.rotate(0);
        ctx.translate(e.x, e.y);
        var tim = img('wp-trap');
        if (tim) { ctx.globalAlpha *= 0.92; ctx.drawImage(tim, -52, -44, 104, 88); }
        else {
          ctx.fillStyle = 'rgba(230,120,60,0.62)';
          rr(-40, -28, 80, 56, 8); ctx.fill();
          ctx.fillStyle = 'rgba(255,220,150,0.5)';
          for (var k = 0; k < 8; k++) { ctx.beginPath(); ctx.arc(-30 + k * 8, -16 + (k % 3) * 16, 3.5, 0, 7); ctx.fill(); }
        }
      } else if (e.type === 'mist') {
        ctx.globalAlpha = (1 - p) * 0.55;
        var mg = ctx.createRadialGradient(e.x, e.y, 10, e.x, e.y, 140);
        mg.addColorStop(0, 'rgba(190,235,160,0.9)'); mg.addColorStop(1, 'rgba(190,235,160,0)');
        ctx.fillStyle = mg;
        ctx.beginPath(); ctx.arc(e.x, e.y, 140, 0, 7); ctx.fill();
      } else if (e.type === 'hit' || e.type === 'miss') {
        ctx.globalAlpha = 1 - p;
        ctx.strokeStyle = e.type === 'hit' ? '#ffd93d' : 'rgba(255,255,255,0.6)';
        ctx.lineWidth = 4;
        ctx.beginPath(); ctx.arc(e.x, e.y, 20 + p * 30, 0, 7); ctx.stroke();
        if (e.type === 'miss') {
          ctx.fillStyle = 'rgba(255,255,255,0.85)';
          ctx.font = 'bold 14px sans-serif'; ctx.textAlign = 'center';
          ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(20,40,35,0.7)';
          ctx.strokeText('没拍到!', e.x, e.y - 40); ctx.fillText('没拍到!', e.x, e.y - 40);
        }
      } else if (e.type === 'poof') {
        ctx.globalAlpha = (1 - p) * 0.9;
        ctx.fillStyle = '#fff3d6';
        for (var s = 0; s < 6; s++) {
          var a = s * 1.05 + e.seeds[0], d2 = p * (46 + e.seeds[1] * 20);
          ctx.beginPath();
          ctx.arc(e.x + Math.cos(a) * d2, e.y + Math.sin(a) * d2, 8 * (1 - p) + 2, 0, 7);
          ctx.fill();
        }
      } else if (e.type === 'burst') {
        // 漫画式爆裂:放射的短线条 + 扩散的白圈
        ctx.globalAlpha = (1 - p);
        ctx.strokeStyle = '#fff7c8'; ctx.lineWidth = 3; ctx.lineCap = 'round';
        for (var n = 0; n < 10; n++) {
          var ang = e.angle + n * 0.628 + e.seeds[n % 3] * 0.3;
          var r0 = 14 + p * 46, r1 = r0 + 16 * (1 - p) + 6;
          ctx.beginPath();
          ctx.moveTo(e.x + Math.cos(ang) * r0, e.y + Math.sin(ang) * r0);
          ctx.lineTo(e.x + Math.cos(ang) * r1, e.y + Math.sin(ang) * r1);
          ctx.stroke();
        }
        ctx.strokeStyle = 'rgba(255,255,255,0.7)'; ctx.lineWidth = 3 * (1 - p);
        ctx.beginPath(); ctx.arc(e.x, e.y, 12 + p * 70, 0, 7); ctx.stroke();
      } else if (e.type === 'slam') {
        // 拍击落点的一圈尘土
        ctx.globalAlpha = (1 - p) * 0.5;
        ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 3;
        ctx.beginPath(); ctx.ellipse(e.x, e.y + 8, 10 + p * 54, (10 + p * 54) * 0.45, 0, 0, 7); ctx.stroke();
      } else if (e.type === 'zap') {
        ctx.globalAlpha = 1 - p;
        ctx.strokeStyle = '#9fe8ff'; ctx.lineWidth = 3;
        for (var z = 0; z < 3; z++) {
          var za = z * 2.1 + e.seeds[z] * 6.28;
          ctx.beginPath();
          ctx.moveTo(e.x + Math.cos(za) * 34, e.y + Math.sin(za) * 34);
          ctx.lineTo(e.x + Math.cos(za + 0.5) * 16, e.y + Math.sin(za + 0.5) * 16);
          ctx.lineTo(e.x + Math.cos(za - 0.3) * 4, e.y + Math.sin(za - 0.3) * 4);
          ctx.stroke();
        }
      }
      ctx.restore();
    }
  }
  var _effectsSaved = null;
  function drawEffectsOne(e) { _effectsSaved = state.effects; state.effects = [e]; drawEffects(); state.effects = _effectsSaved; }

  function drawFloaters() {
    ctx.save();
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (var i = 0; i < state.floaters.length; i++) {
      var f = state.floaters[i];
      var p = Math.min(1, f.t / 0.75);
      var pop = 1 + 0.4 * (1 - Math.min(1, f.t / 0.12));
      ctx.save();
      ctx.translate(f.x, f.y - 46 * easeOutCubic(p));
      ctx.scale(pop, pop);
      ctx.globalAlpha = 1 - p * p;
      ctx.font = 'bold ' + (f.kind === 'combo' ? 20 : 18) + 'px sans-serif';
      ctx.lineWidth = 4; ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(40,24,8,0.85)';
      ctx.strokeText(f.text, 0, 0);
      ctx.fillStyle = f.kind === 'combo' ? '#ffb347' : '#ffe066';
      ctx.fillText(f.text, 0, 0);
      ctx.restore();
    }
    ctx.restore();
  }

  // ---- 各场景 ------------------------------------------------------------------
  function drawPlaying() {
    drawKitchen();
    var i;
    for (i = 0; i < state.effects.length; i++) if (state.effects[i].type === 'trap') drawEffectsOne(state.effects[i]);
    drawSplats();                                 // 印子压在粘虫板上、活小强下
    for (i = 0; i < state.roaches.length; i++) drawRoach(state.roaches[i]);
    drawDrops();
    drawEffects();
    drawFloaters();
    drawHud();
    drawWeaponBar();
    if (touch.active) drawWeaponCursor(touch.x, touch.y, touch.pressed ? 1 : 0);
    if (!state.started) {
      ctx.fillStyle = 'rgba(8,25,23,0.5)';
      ctx.fillRect(-24, -24, G.W + 48, G.H + 48);
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.font = 'bold 30px sans-serif';
      ctx.lineWidth = 6; ctx.strokeStyle = 'rgba(10,30,28,0.8)';
      ctx.strokeText('瞄准小强，一拍解压', G.W / 2, G.H / 2 - 30);
      ctx.fillStyle = '#fff6dc'; ctx.fillText('瞄准小强，一拍解压', G.W / 2, G.H / 2 - 30);
      ctx.font = '15px sans-serif';
      ctx.fillStyle = 'rgba(255,246,220,0.9)';
      ctx.fillText('点哪儿拍哪儿 · 底部切换武器 · ' + GAME_SECONDS + ' 秒内拍够 ' + LEVELS[state.level].quota + ' 只', G.W / 2, G.H / 2 + 16);
      var blink = 0.65 + 0.35 * Math.sin(G.now() / 220);
      ctx.globalAlpha = blink;
      ctx.font = 'bold 22px sans-serif';
      ctx.lineWidth = 5; ctx.strokeStyle = 'rgba(10,30,28,0.8)';
      ctx.strokeText('— 轻触屏幕开始 —', G.W / 2, G.H / 2 + 66);
      ctx.fillStyle = '#7fe3c4'; ctx.fillText('— 轻触屏幕开始 —', G.W / 2, G.H / 2 + 66);
    }
  }

  function bigTitle() {
    var W = G.W;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    // SLIPPER CLUB 副标:垫深色药丸底。竖屏时它压在厨房吊柜(深色)上还看得见,
    // 横屏时背景裁切后这一行落在浅色瓷砖上,浅字直接消失
    ctx.font = 'bold 14px sans-serif';
    var tag = 'S L I P P E R   C L U B', tw = ctx.measureText(tag).width, ty = TOP + 92;
    ctx.fillStyle = 'rgba(10,46,44,0.78)';
    rr(W / 2 - tw / 2 - 12, ty - 12, tw + 24, 24, 12); ctx.fill();
    ctx.fillStyle = '#9fe8d8';
    ctx.fillText(tag, W / 2, ty + 1);
    ctx.textBaseline = 'alphabetic';
    ctx.font = 'bold 64px sans-serif';           // 主标题:黄字描边
    ctx.lineWidth = 8; ctx.strokeStyle = '#0a2e2c'; ctx.lineJoin = 'round';
    ctx.strokeText('拖鞋大作战', W / 2, TOP + 164);
    ctx.fillStyle = '#f0c532';
    ctx.fillText('拖鞋大作战', W / 2, TOP + 164);
    ctx.font = '15px sans-serif';
    ctx.fillStyle = 'rgba(255,246,220,0.9)';
    ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(10,46,44,0.7)';
    ctx.strokeText('瞄准小强，一拍解压。', W / 2, TOP + 192);
    ctx.fillText('瞄准小强，一拍解压。', W / 2, TOP + 192);
  }

  function drawMenu() {
    drawKitchen();
    bigTitle();
    var W = G.W, H = G.H;
    var now = G.now();
    var demo = new Roach(0, 0, 1, 0, false);
    // 两只小强绕着大拖鞋逃窜(主界面的活气)
    for (var i = 0; i < 2; i++) {
      demo.spawn = 1;
      demo.x = W / 2 + Math.cos(now / 520 + i * 2.6) * W * 0.36;
      demo.y = H * 0.56 + Math.sin(now / 430 + i * 1.9) * 46;
      demo.angle = Math.atan2(Math.cos(now / 430 + i * 1.9) * 46 / 430, -Math.sin(now / 520 + i * 2.6) * W * 0.36 / 520);
      demo.legPhase = now / 40;
      drawRoach(demo);
    }
    // 中景大拖鞋:轻轻晃
    ctx.save();
    ctx.translate(W / 2, H * 0.47 + Math.sin(now / 600) * 6);
    ctx.rotate(Math.sin(now / 900) * 0.12 - 0.5);
    var im = img('slipper');
    if (im) ctx.drawImage(im, -95, -95, 190, 190);
    ctx.restore();
    if (!im) drawSlipperAt(W / 2, H * 0.47, 0);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(20,40,36,0.78)';        // 统计:一行小胶囊
    var stat = '累计拍扁 ' + state.kills + ' 只 · 钻石 ' + state.diamonds;
    ctx.font = '13px sans-serif';
    var sw = ctx.measureText(stat).width + 28;
    rr(W / 2 - sw / 2, H * 0.63, sw, 28, 14); ctx.fill();
    ctx.fillStyle = '#f5e9c8';
    ctx.fillText(stat, W / 2, H * 0.63 + 14);
    // 按钮:开始游戏 / 升级拖鞋
    var bh = 56;
    var by = Math.min(H * 0.78, H - BOT - 150);
    var bwd = W * 0.42;
    var x1 = W * 0.06, x2 = W - W * 0.06 - bwd;
    state.btns.menu = [{ id: 'start', x: x1, y: by, w: bwd, h: bh }, { id: 'upgrade', x: x2, y: by, w: bwd, h: bh }];
    ctx.fillStyle = '#f0c532'; rr(x1, by, bwd, bh, 14); ctx.fill();
    ctx.fillStyle = '#1c2b28'; ctx.font = 'bold 19px sans-serif';
    ctx.fillText('▶ 开始游戏', x1 + bwd / 2, by + bh / 2 + 1);
    // 升级按钮:深青实底 + 薄荷字。以前是透明底浅字,横屏时落在浅色瓷砖上看不见
    ctx.fillStyle = '#1f6f60'; rr(x2, by, bwd, bh, 14); ctx.fill();
    ctx.strokeStyle = '#9fe8d8'; ctx.lineWidth = 2; rr(x2, by, bwd, bh, 14); ctx.stroke();
    ctx.fillStyle = '#d8fff2';
    ctx.fillText('升级拖鞋 Lv.' + (state.slipperLv + 1), x2 + bwd / 2, by + bh / 2 + 1);
    // 已解锁关卡
    ctx.font = '13px sans-serif';
    if (EDITION === 'free') {
      darkPill('已解锁 ' + FREE_LEVEL_LIMIT + ' / ' + LEVELS.length + ' 关', W / 2, by + bh + 20);
      var barY2 = by + bh + 38;
      var paid = G.platform && G.platform.canNavigatePaid && G.platform.canNavigatePaid() === 'supported';
      if (paid) { ctx.fillStyle = 'rgba(240,197,50,0.92)'; rr(W * 0.1, barY2, W * 0.8, 40, 10); ctx.fill(); }
      else { ctx.fillStyle = 'rgba(240,197,50,0.14)'; rr(W * 0.1, barY2, W * 0.8, 40, 10); ctx.fill(); }
      // 没配付费 appId 时只是个"敬请期待"的描边条:黄字压在浅色地面上看不见,改深金
      ctx.strokeStyle = paid ? '#f0c532' : '#b8921a'; ctx.lineWidth = 1.5; rr(W * 0.1, barY2, W * 0.8, 40, 10); ctx.stroke();
      ctx.fillStyle = paid ? '#1c2b28' : '#8a6a10';
      ctx.font = 'bold 14px sans-serif';
      ctx.fillText('★ 解锁完整版 · 全关卡 + 无限复活', W / 2, barY2 + 20);
      state.btns.menu.push({ id: 'paid', x: W * 0.1, y: barY2, w: W * 0.8, h: 40 });
    } else {
      darkPill('已解锁 ' + LEVELS.length + ' / ' + LEVELS.length + ' 关', W / 2, by + bh + 28);
    }
  }

  // 浅色地面上的一行小字:垫一块深色药丸底再写白字。
  // 以前直接用奶油色字压在米色瓷砖上,对比度不到 2:1,基本看不见
  function darkPill(text, cx, cy) {
    var tw = ctx.measureText(text).width;
    var pw = tw + 22, ph = 24;
    ctx.fillStyle = 'rgba(14,40,36,0.72)';
    rr(cx - pw / 2, cy - ph / 2, pw, ph, ph / 2); ctx.fill();
    ctx.fillStyle = '#fff6dc';
    ctx.fillText(text, cx, cy + 1);
  }

  function drawUpgrade() {
    drawKitchen();
    bigTitle();
    var W = G.W, H = G.H;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    var top = TOP + 226;
    ctx.font = '13px sans-serif';
    darkPill('钻石 ◆ ' + state.diamonds + ' · 拍扁小强可以攒钻石', W / 2, top);
    for (var i = 0; i < SLIPPER_UPGRADES.length; i++) {
      var u = SLIPPER_UPGRADES[i];
      var y = top + 22 + i * 66;
      var owned = i <= state.slipperLv;
      var canBuy = i === state.slipperLv + 1 && state.diamonds >= u.cost;
      var equipped = i === state.slipperLv;
      state.btns['up' + i] = { x: W * 0.08, y: y, w: W * 0.84, h: 54 };
      // 装备中 = 实心薄荷底 + 深色字;其余行一律深底浅字(以前"已拥有"是浅底浅字,看不清)
      ctx.fillStyle = equipped ? 'rgba(159,232,216,0.96)' : 'rgba(10,30,28,0.7)';
      rr(W * 0.08, y, W * 0.84, 54, 12); ctx.fill();
      if (equipped) { ctx.strokeStyle = '#1c3b34'; ctx.lineWidth = 2; rr(W * 0.08, y, W * 0.84, 54, 12); ctx.stroke(); }
      ctx.textAlign = 'left';
      ctx.fillStyle = equipped ? '#14302b' : '#f5e9c8';
      ctx.font = 'bold 15px sans-serif';
      ctx.fillText(u.name, W * 0.12, y + 19);
      ctx.font = '12px sans-serif'; ctx.fillStyle = equipped ? 'rgba(20,48,43,0.75)' : 'rgba(255,246,220,0.7)';
      ctx.fillText('伤害 ×' + u.mult, W * 0.12, y + 38);
      ctx.textAlign = 'right';
      ctx.font = 'bold 15px sans-serif';
      if (equipped) { ctx.fillStyle = '#14302b'; ctx.fillText('装备中', W * 0.88, y + 27); }
      else if (owned) { ctx.fillStyle = 'rgba(127,227,196,0.9)'; ctx.fillText('已拥有', W * 0.88, y + 27); }
      else {
        ctx.fillStyle = canBuy ? '#f0c532' : 'rgba(229,72,77,0.85)';
        ctx.fillText('◆ ' + u.cost, W * 0.88, y + 27);
      }
    }
    state.btns.upBack = { x: W * 0.3, y: H - BOT - 78, w: W * 0.4, h: 50 };   // 返回按钮
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(10,30,28,0.8)'; rr(W * 0.3, H - BOT - 78, W * 0.4, 50, 12); ctx.fill();
    ctx.fillStyle = '#f5e9c8'; ctx.font = 'bold 17px sans-serif';
    ctx.fillText('返回主界面', W / 2, H - BOT - 52);
  }

  function canFollow() { return !!(G.platform && G.platform.canFollow && G.platform.canFollow()); }
  function canReward() { return !!(G.platform && G.platform.canReward && G.platform.canReward()); }

  // 圆角按钮:返回区域(绘制的同时记下可点击范围)
  function button(id, group, x, y, w, h, fill, textFill, text, size) {
    state.btns[group].push({ id: id, x: x, y: y, w: w, h: h });
    ctx.fillStyle = fill; rr(x, y, w, h, 14); ctx.fill();
    ctx.fillStyle = textFill; ctx.font = 'bold ' + (size || 18) + 'px sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(text, x + w / 2, y + h / 2 + 1);
  }

  function drawResult() {
    drawKitchen();
    var W = G.W, H = G.H;
    ctx.fillStyle = 'rgba(8,25,23,0.62)';
    ctx.fillRect(-24, -24, W + 48, H + 48);
    state.btns.result = [];
    // 免费版通关最后一关：切到付费导流结算页
    var freeCap = EDITION === 'free' && state.resultWin && state.level >= FREE_LEVEL_LIMIT - 1;
    var cw = Math.min(W - 32, 340), cx = (W - cw) / 2;
    var lines = 2 + (canFollow() ? 1 : 0) + (canReward() ? 1 : 0);
    var ch = freeCap ? 300 : 168 + lines * 62;
    var cy = Math.max(TOP + 40, (H - BOT - ch) / 2 - 10);
    ctx.fillStyle = 'rgba(255,252,244,0.96)'; rr(cx, cy, cw, ch, 22); ctx.fill();   // 结算卡片
    var bw = cw - 48, bx = cx + 24;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    if (!freeCap) {
      var win = state.resultWin;
      ctx.font = 'bold 30px sans-serif';
      ctx.fillStyle = win ? '#1f9a7a' : '#d9484d';
      ctx.fillText(win ? '关卡通过!' : '小强跑了…', W / 2, cy + 46);
      ctx.font = '15px sans-serif'; ctx.fillStyle = '#3d4a48';
      ctx.fillText('拍扁 ' + state.score + ' 只 · 最高 ' + state.bestCombo + ' 连杀', W / 2, cy + 80);
      ctx.fillStyle = '#8a6a10';
      ctx.fillText('钻石 ◆ ' + state.diamonds + (win ? '(含通关奖励)' : '(失败只留三成)'), W / 2, cy + 102);
      var y0 = cy + 128;
      var hasNext = win && state.level < LEVELS.length - 1;
      button('next', 'result', bx, y0, bw, 50, '#f0c532', '#1c2b28', hasNext ? '下一关 ▶' : '再来一局', 19);
      var yy = y0 + 62;
      if (canFollow()) { button('follow', 'result', bx, yy, bw, 50, '#ff2442', '#ffffff', '+ 关注作者 · 新作先玩', 16); yy += 62; }
      if (canReward()) { button('reward', 'result', bx, yy, bw, 50, '#ffffff', '#8a6a10', '◆ 赞赏作者', 16); yy += 62; }
      button('home', 'result', bx, yy, bw, 50, '#eef1f4', '#4a5563', '回主界面', 16);
      return;
    }
    ctx.font = 'bold 22px sans-serif'; ctx.fillStyle = '#d99413';
    ctx.fillText('前 ' + FREE_LEVEL_LIMIT + ' 关已通关!', W / 2, cy + 48);
    ctx.font = '14px sans-serif'; ctx.fillStyle = '#5b6663';
    ctx.fillText('完整版解锁:小强帝国 + 客厅总攻 · 无限复活', W / 2, cy + 80);
    var canPay = G.platform && G.platform.canNavigatePaid && G.platform.canNavigatePaid() === 'supported';
    if (canPay) button('paid', 'result', bx, cy + 110, bw, 54, '#f0c532', '#1c2b28', '解锁完整版 ▶', 19);
    else {
      state.btns.result.push({ id: 'noop', x: bx, y: cy + 110, w: bw, h: 54 });
      button('noop2', 'result', bx, cy + 110, bw, 54, '#eef1f4', '#7a8583', '完整版敬请期待', 16);
    }
    button('replay', 'result', bx, cy + 180, bw, 50, '#eef1f4', '#4a5563', '重玩免费关卡', 16);
  }

  // ---------------------------------------------------------------- 主循环
  function frame() {
    var now = G.now();
    var dt = Math.min(0.05, (now - state.lastT) / 1000) || 0.016;
    state.lastT = now;
    TOP = Math.max(0, +G.safeTop || 0);
    BOT = Math.max(0, +G.safeBottom || 0);
    update(dt);
    // 下拍动画与屏震按真实时间衰减(顿帧期间也要走)
    state.slipAnim = Math.max(0, state.slipAnim - dt * 7);
    state.shake = Math.max(0, state.shake - dt * 3.6);
    ctx = G.ctx;
    ctx.clearRect(0, 0, G.W, G.H);
    // 屏震:强度平方后按正弦摆(小拍微震、大王重震);背景多画了一圈,不会露边
    var s = state.shake * state.shake;
    ctx.save();
    ctx.translate(Math.sin(now * 0.11) * 16 * s, Math.cos(now * 0.13) * 12 * s);
    if (state.scene === 'menu') drawMenu();
    else if (state.scene === 'upgrading') drawUpgrade();
    else if (state.scene === 'playing') drawPlaying();
    else if (state.scene === 'result') drawResult();
    ctx.restore();
    G.raf(frame);
  }

  function boot() {
    // 平台对象解析顺序：显式传入的宿主 → 宿主上的 G → 全局 globalThis.G(app.js 走这条)。
    // IIFE 空参调用时 _host 为 undefined，不能直接拿它当兜底，否则 boot() 当场崩掉、画面全黑
    G = (_host && _host.G) ? _host.G : (_host && _host.storage) ? _host : (ROOT && ROOT.G) ? ROOT.G : null;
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
})();
