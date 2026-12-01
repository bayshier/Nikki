// ============================================================================
// platform.js —— 小红书平台 JS API 适配层（window.xhs.miniTool）
// 依据在线文档（2026-11-23）：§3.1 调用约定 / §3.6 版本判断 / §3.7 存储 /
//   §3.13 振动 / §3.17 分享 / §3.18 赞赏 / §3.19 挽留 / §3.20 屏幕常亮
// 全部逐级判空 + 版本门控；能力缺失时静默降级，不影响核心玩法
// ============================================================================
(function () {
  'use strict';

  var MIN = { storage: 9460, vibrate: 9500, follow: 9510, share: 9530, reward: 9533, keepScreenOn: 9550 };

  var buildVersion = null;      // 7 位原始值；null = 版本未知
  var versionResolved = false;

  function readBuildVersion(launchOptions) {
    var env = launchOptions && launchOptions.miniToolEnv;
    var v = env && env.buildVersion;
    if (typeof v !== 'number' && typeof v !== 'string') return null;
    if (!/^[1-9]\d{6,}$/.test(String(v))) return null;
    var n = Number(v);
    return Number.isSafeInteger ? (Number.isSafeInteger(n) ? n : null) : n;
  }

  // 同步优先，异步兜底；都拿不到 = 版本未知（不得按低版本走浏览器存储回退）
  function resolveVersion(done) {
    if (versionResolved) { done(buildVersion); return; }
    var sync = readBuildVersion(window.xhs && window.xhs.launchOptions);
    if (sync !== null) { buildVersion = sync; versionResolved = true; done(sync); return; }
    var mini = window.xhs && window.xhs.miniTool;
    if (!mini || typeof mini.getLaunchOptions !== 'function') { versionResolved = true; done(null); return; }
    try {
      var p = mini.getLaunchOptions();
      if (p && p.then) {
        p.then(function (o) { buildVersion = readBuildVersion(o); versionResolved = true; done(buildVersion); },
               function () { versionResolved = true; done(null); });
      } else { buildVersion = readBuildVersion(p); versionResolved = true; done(buildVersion); }
    } catch (e) { versionResolved = true; done(null); }
  }

  // 末 3 位是编译序号，比较时去掉：9462004 → 9462 ≥ 9460
  function atLeast(min) {
    if (buildVersion === null) return false;
    return Math.floor(buildVersion / 1000) >= min;
  }
  function mini() { return window.xhs && window.xhs.miniTool; }

  var P = {
    init: function (done) { resolveVersion(done || function () {}); },

    // ---- 存储（§3.7）：容器 Storage 优先；网页端（无容器）回退 localStorage ----
    // （Nikki 合集副本：让浏览器直接打开时也能保存纪录，键名 bp_* 前缀隔离）
    save: function (key, value) {
      var m = mini();
      if (atLeast(MIN.storage) && m && typeof m.setStorage === 'function') {
        var s;
        try { s = JSON.stringify(value); } catch (e) { return; }
        try {
          var r = m.setStorage({ key: key, data: s });
          if (r && r.catch) r.catch(function () {});
        } catch (e) { /* 写入失败不兜底 */ }
        return;
      }
      try { localStorage.setItem('bp_' + key, JSON.stringify(value)); } catch (e) { /* 忽略 */ }
    },
    load: function (key, def, cb) {
      var m = mini();
      if (atLeast(MIN.storage) && m && typeof m.getStorage === 'function') {
        try {
          var p = m.getStorage({ key: key });
          if (p && p.then) {
            p.then(function (res) {
              var raw = res && res.data;
              try { cb(raw ? JSON.parse(raw) : def); } catch (e) { cb(def); }
            }, function () { cb(def); });
          } else { cb(def); }
        } catch (e) { cb(def); }
        return;
      }
      try {
        var raw = localStorage.getItem('bp_' + key);
        cb(raw === null ? def : JSON.parse(raw));
      } catch (e) { cb(def); }
    },

    // ---- 振动（§3.13，9.50+） -------------------------------------------------
    vibrate: function (heavy) {
      if (!atLeast(MIN.vibrate)) return;
      var m = mini();
      if (!m || typeof m.vibrateShort !== 'function') return;
      try {
        var r = m.vibrateShort({ type: heavy ? 'heavy' : 'light' });
        if (r && r.catch) r.catch(function () {});
      } catch (e) { /* 忽略 */ }
    },

    // ---- 关注作者（§3.15，9.51+）：涨粉主入口，结算卡片上给一个红按钮 ---------------
    canFollow: function () { return atLeast(MIN.follow) && !!mini() && typeof mini().followAuthor === 'function'; },
    follow: function () {
      if (!P.canFollow()) return false;
      try {
        var r = mini().followAuthor();
        if (r && r.catch) r.catch(function () {});
        return true;
      } catch (e) { return false; }
    },

    // ---- 分享小工具卡片（§3.17，9.53+）：增长入口 ------------------------------
    canShare: function () { return atLeast(MIN.share) && !!mini() && typeof mini().share === 'function'; },
    share: function () {
      if (!P.canShare()) return false;
      try {
        var r = mini().share({ type: 'card' });
        if (r && r.catch) r.catch(function () {});
        return true;
      } catch (e) { return false; }
    },

    // ---- 赞赏（§3.18，9.53.3+）与挽留（§3.19） ---------------------------------
    canReward: function () { return atLeast(MIN.reward) && !!mini() && typeof mini().rewardAuthor === 'function'; },
    reward: function () {
      if (!P.canReward()) return false;
      try {
        var r = mini().rewardAuthor();
        if (r && r.catch) r.catch(function () {});
        return true;
      } catch (e) { return false; }
    },
    retention: function (on) {
      if (!atLeast(MIN.reward)) return;
      var m = mini();
      if (!m || typeof m.setCloseRetentionEnabled !== 'function') return;
      try {
        var r = m.setCloseRetentionEnabled({ enabled: !!on });
        if (r && r.catch) r.catch(function () {});
      } catch (e) { /* 忽略 */ }
    },

    // ---- 屏幕常亮（§3.20，9.55+）：解压游戏挂着洗很久，值得 ---------------------
    keepScreenOn: function (on) {
      if (!atLeast(MIN.keepScreenOn)) return;
      var m = mini();
      if (!m || typeof m.setKeepScreenOn !== 'function') return;
      try {
        var r = m.setKeepScreenOn({ keepScreenOn: !!on });
        if (r && r.catch) r.catch(function () {});
      } catch (e) { /* 忽略 */ }
    }
  };

  window.PWPlatform = P;
})();
