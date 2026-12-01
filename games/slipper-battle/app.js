// ============================================================================
// 拖鞋大作战 —— 小红书小工具适配层
// 依据官方《小工具能力清单》：
//  §2.3 数据存储：localStorage 可用（按小工具独立隔离）→ 存档直接用
//  §2.2 媒体：<audio> 标签播放支持本地资源 → 音效改用 Audio 元素池（禁 fetch/XHR）
//  §2.5/§3.1：禁止内联脚本/行内事件 → 全部 addEventListener
//  §3.2：禁止一切网络请求 → 全离线，资源全部包内相对路径
//  无 eval/new Function/Worker/WASM/iframe → core.js 天然合规
// ============================================================================
(function () {
  'use strict';
  var cv = document.getElementById('cv');
  var ctx = cv.getContext('2d');

  // ---- 视口适配 -------------------------------------------------------------
  var G = {
    W: window.innerWidth,
    H: window.innerHeight,
    ctx: ctx,
    canvas: cv
  };

  function resize() {
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    G.W = window.innerWidth;
    G.H = window.innerHeight;
    cv.width = G.W * dpr;
    cv.height = G.H * dpr;
    cv.style.width = G.W + 'px';
    cv.style.height = G.H + 'px';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  window.addEventListener('resize', resize);
  resize();

  // ---- 安全区:刘海 / 底部指示条。env() 的值读不出来,借一个探针元素的 内边距 拿 ----
  var safeProbe = document.createElement('div');
  safeProbe.style.cssText = 'position:fixed;left:0;top:0;visibility:hidden;pointer-events:none;' +
    'padding-top:env(safe-area-inset-top);padding-bottom:env(safe-area-inset-bottom)';
  document.body.appendChild(safeProbe);
  function readSafe() {
    var cs = getComputedStyle(safeProbe);
    G.safeTop = parseFloat(cs.paddingTop) || 0;
    G.safeBottom = parseFloat(cs.paddingBottom) || 0;
  }
  readSafe();
  window.addEventListener('resize', readSafe);

  // ---- 美术:base64 内嵌(art-data.js 提供 window.SB_ART = { 名称: 'data:image/png;base64,…' }) ----
  // 规范禁止一切网络请求,所以图片不能当文件加载,只能内嵌;解码完成前 core.js 用代码绘制兜底。
  // 源图与提示词见合集 tools/artgen.py 的 XHS 清单。
  var imgs = {};
  var ART = window.SB_ART || {};
  Object.keys(ART).forEach(function (name) {
    var im = new Image();
    im.onload = function () { imgs[name] = im; };
    im.src = ART[name];
  });
  G.img = imgs;

  // ---- 音效：WebAudio 解码 base64（官方白名单无音频文件类型，服务端实测拒绝 wav）----
  // audio-data.js（打包脚本生成）提供 window.SB_AUDIO_B64 = { slap: '<base64>', ... }
  // AudioContext + decodeAudioData 全本地解码，无网络请求；无 SB_AUDIO_B64 时回退包内 wav（本地开发）
  var NAMES = ['slap', 'squish', 'spray', 'zap', 'trap', 'click', 'coin', 'fail', 'levelup', 'tick'];
  var audioCtx = null;
  var buffers = {};   // AudioContext 模式：解码后的 AudioBuffer
  var pool = {};      // Audio 元素回退模式
  var MODE = (typeof window.SB_AUDIO_B64 === 'object' && window.SB_AUDIO_B64) ? 'webaudio' : 'element';

  function b64ToArrayBuffer(b64) {
    var byteStr = atob(b64);
    var bytes = new Uint8Array(byteStr.length);
    for (var i = 0; i < byteStr.length; i++) bytes[i] = byteStr.charCodeAt(i);
    return bytes.buffer;
  }

  function ensureCtx() {
    if (!audioCtx) {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      audioCtx = new AC();
    }
    if (audioCtx.state === 'suspended') { try { audioCtx.resume(); } catch (e) {} }
    return audioCtx;
  }

  function decodeAll() {
    var ctx = ensureCtx();
    if (!ctx) return;
    var b64map = window.SB_AUDIO_B64;
    NAMES.forEach(function (n) {
      if (buffers[n] || !b64map[n]) return;
      try {
        var p = ctx.decodeAudioData(b64ToArrayBuffer(b64map[n]), function (buf) { buffers[n] = buf; });
        if (p && p.then) p.then(function (buf) { buffers[n] = buf; }).catch(function () {});
      } catch (e) { /* 忽略单个失败 */ }
    });
  }
  decodeAll();

  var B64_SRC = MODE === 'webaudio' ? window.SB_AUDIO_B64 : null;
  // Audio 元素回退模式才去拿包内 wav。webaudio 模式下别创建 —— 以前无条件创建,
  // 浏览器会去请求 20 个并不存在的 wav(各 404 一条控制台报错)
  if (MODE === 'element') NAMES.forEach(function (n) {
    // 回退模式：包内 wav（本地开发用）；每音效 2 实例轮换避免连发打断
    pool[n] = [0, 1].map(function () {
      var a = new Audio('assets/audio/' + n + '.wav');
      a.preload = 'auto';
      return a;
    });
    pool[n]._i = 0;
  });

  function playElement(name) {
    var arr = pool[name];
    if (!arr) return;
    var a = arr[arr._i];
    arr._i = (arr._i + 1) % arr.length;
    try {
      a.currentTime = 0;
      var p = a.play();
      if (p && p.catch) p.catch(function () { /* 首次交互前自动播放被拦，忽略 */ });
    } catch (e) { /* 忽略 */ }
  }

  function playBuffer(name) {
    var ctx = ensureCtx();
    if (!ctx || !buffers[name]) return; // 解码未就绪时该次静默，不影响游戏
    try {
      var src = ctx.createBufferSource();
      src.buffer = buffers[name];
      var gain = ctx.createGain ? ctx.createGain() : null;
      if (gain) { gain.gain.value = 0.9; src.connect(gain); gain.connect(ctx.destination); }
      else src.connect(ctx.destination);
      src.start(0);
    } catch (e) { /* 忽略 */ }
  }

  G.audio = {
    play: function (name) {
      if (MODE === 'webaudio') playBuffer(name);
      else playElement(name);
    }
  };

  // ---- 小红书平台 API 探针（§3.x，能力缺失/低版本自动降级） -------------------
  // 平台对象：window.xhs.miniTool；本作接入：振动反馈(§3.13)/赞赏(§3.19)/关注作者(§3.15)
  // 以及付费导流 navigateToMiniTool（免费版 → 高级版，官方付费能力内测）
  var mini = (window.xhs && window.xhs.miniTool) || null;
  // 付费版 appId：高级版上架后填入此处并重新提审免费版（调价仅原价±50%，首价建议留空间）
  var PAID_APP_ID = ''; // 例: 'xhs9AbC123xyz'
  var _payBtnDisabled = false;
  G.platform = {
    hasMini: !!mini,
    // 拍击时短振动（heavy 拍扁 / light 普通节拍）；无平台或低版本静默跳过
    vibrate: function (heavy) {
      if (!mini || typeof mini.vibrateShort !== 'function') return;
      try {
        var r = mini.vibrateShort({ type: heavy ? 'heavy' : 'light' });
        if (r && r.catch) r.catch(function () {});
      } catch (e) { /* 忽略 */ }
    },
    // 通关结算页调起赞赏（内测能力，9.53.3+；未开通赞赏能力时平台自动失败，无害）
    reward: function () {
      if (!P.canReward()) return false;
      try {
        var r = mini.rewardAuthor();
        if (r && r.catch) r.catch(function () {});
        return true;
      } catch (e) { return false; }
    },
    // 结算页要不要画「关注 / 赞赏」按钮:平台能力存在才画(浏览器里不画,免得出现点了没反应的按钮)
    canFollow: function () { return !!(mini && typeof mini.followAuthor === 'function'); },
    canReward: function () { return !!(mini && typeof mini.rewardAuthor === 'function'); },
    // 主界面/结算页引导关注作者（涨粉主入口，9.51+）
    follow: function () {
      if (!P.canFollow()) return false;
      try {
        var r = mini.followAuthor();
        if (r && r.catch) r.catch(function () {});
        return true;
      } catch (e) { return false; }
    },
    // 付费导流：能力探测 + 同作者服务端校验（官方《付费功能指南》契约）
    // 返回 'supported' | 'unsupported' | 'no-appid'
    canNavigatePaid: function () {
      if (typeof (mini && mini.navigateToMiniTool) !== 'function') return 'unsupported';
      if (!PAID_APP_ID) return 'no-appid';
      return 'supported';
    },
    navigateToPaid: function (extra) {
      if (this.canNavigatePaid() !== 'supported' || _payBtnDisabled) return Promise.resolve(false);
      _payBtnDisabled = true;
      var done = function () { _payBtnDisabled = false; };
      try {
        var r = mini.navigateToMiniTool({ appId: PAID_APP_ID, extraData: extra || { entry: 'upgrade' } });
        if (r && r.then) return r.then(function () { done(); return true; }, function (err) { done(); G._payErr = err; return false; });
        done();
        return Promise.resolve(true);
      } catch (e) {
        done();
        G._payErr = e;
        return Promise.resolve(false);
      }
    }
  };

  // ---- 存档 -----------------------------------------------------------------
  G.storage = {
    get: function (k, def) {
      try {
        var v = localStorage.getItem('sb_' + k);
        return v === null ? def : JSON.parse(v);
      } catch (e) { return def; }
    },
    set: function (k, v) {
      try { localStorage.setItem('sb_' + k, JSON.stringify(v)); } catch (e) { /* 存储异常忽略 */ }
    }
  };

  // ---- 主循环与触控 ---------------------------------------------------------
  G.raf = function (fn) { requestAnimationFrame(fn); };
  G.now = function () { return performance.now(); };
  G.onTouch = function (handler) {
    function pos(e) {
      var t = e.changedTouches ? e.changedTouches[0] : e;
      return [t.clientX, t.clientY];
    }
    cv.addEventListener('mousedown', function (e) { var p = pos(e); handler('down', p[0], p[1]); });
    cv.addEventListener('mousemove', function (e) { var p = pos(e); handler('move', p[0], p[1]); });
    cv.addEventListener('mouseup', function (e) { var p = pos(e); handler('up', p[0], p[1]); });
    cv.addEventListener('touchstart', function (e) { e.preventDefault(); var p = pos(e); handler('down', p[0], p[1]); }, { passive: false });
    cv.addEventListener('touchmove', function (e) { e.preventDefault(); var p = pos(e); handler('move', p[0], p[1]); }, { passive: false });
    cv.addEventListener('touchend', function (e) { e.preventDefault(); var p = pos(e); handler('up', p[0], p[1]); }, { passive: false });
  };

  // ---- 注入平台接口并启动（core.js 在 boot() 时读取 globalThis.G） ----------
  window.G = G;
  G.onTouch(window.game.touch);
  window.game.boot();
})();
