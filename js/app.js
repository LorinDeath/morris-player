/* MorrisGrad player prototype. No secrets here. */
(function () {
  "use strict";

  var CACHE_VER = "202612011443a";
  var AUDIO_CACHE = "mg-audio-v1";

  var CONFIG = {
    botUsername: "Morris_player_bot",
    botLink: "https://t.me/Morris_player_bot",
    adminId: 726328854,
    shareText: "Музыка МоррисГрада — Lorin Death. Слушай в боте:"
  };

  var LS = {
    fav: "mg.favorites",
    playlists: "mg.playlists",
    artists: "mg.userArtists",
    tracks: "mg.userTracks",
    shuffle: "mg.shuffle",
    repeat: "mg.repeat",
    onboard: "mg.onboarded",
    downloaded: "mg.downloaded"
  };

  var IDB_NAME = "morrisgrad";
  var IDB_STORE = "media";

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  function appBase() {
    var path = location.pathname || "/";
    if (path.charAt(path.length - 1) !== "/") {
      if (/\.[a-zA-Z0-9]+$/.test(path)) path = path.substring(0, path.lastIndexOf("/") + 1);
      else path = path + "/";
    }
    return path;
  }
  function assetUrl(rel) {
    if (!rel) return "";
    if (/^(https?:|data:|blob:)/i.test(rel)) return rel;
    return appBase() + String(rel).replace(/^\//, "");
  }
  function showError(msg) {
    if (typeof window.__mgError === "function") window.__mgError(msg);
    else if (window.console && console.warn) console.warn(msg);
  }

  var audio = $("#audio");
  var view = $("#view");
  function telegram() { return window.Telegram && window.Telegram.WebApp; }

  var catalog = { artists: [], tracks: [] };
  var route = { name: "home", params: {} };
  var queue = [];
  var linearQueue = [];
  var qIndex = -1;
  var current = null;
  var loadingPlay = false;
  var lyricsOpen = false;
  var shuffleOn = false;
  var repeatMode = "off";
  var seekEl = $("#seek");
  var localAudioUrls = {};
  var cacheUrls = {};
  var downloadState = {};
  var downloadedIds = [];

  try { shuffleOn = localStorage.getItem(LS.shuffle) === "1"; } catch (e) {}
  try {
    var rm = localStorage.getItem(LS.repeat);
    if (rm === "all" || rm === "one" || rm === "off") repeatMode = rm;
  } catch (e) {}
  try { downloadedIds = JSON.parse(localStorage.getItem(LS.downloaded) || "[]") || []; } catch (e2) { downloadedIds = []; }

  function isAdmin() {
    try {
      var tw = telegram();
      var id = tw && tw.initDataUnsafe && tw.initDataUnsafe.user && tw.initDataUnsafe.user.id;
      return Number(id) === CONFIG.adminId;
    } catch (e) { return false; }
  }

  function loadJSON(key, fallback) {
    try {
      var v = JSON.parse(localStorage.getItem(key));
      return v == null ? fallback : v;
    } catch (e) { return fallback; }
  }
  function saveJSON(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) {}
  }

  function idbOpen() {
    return new Promise(function (resolve, reject) {
      if (!window.indexedDB) { reject(new Error("no idb")); return; }
      var r = indexedDB.open(IDB_NAME, 1);
      r.onupgradeneeded = function () {
        if (!r.result.objectStoreNames.contains(IDB_STORE)) r.result.createObjectStore(IDB_STORE);
      };
      r.onsuccess = function () { resolve(r.result); };
      r.onerror = function () { reject(r.error); };
    });
  }
  function idbPut(key, value) {
    return idbOpen().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(IDB_STORE, "readwrite");
        tx.objectStore(IDB_STORE).put(value, key);
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { reject(tx.error); };
      });
    });
  }
  function idbGet(key) {
    return idbOpen().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(IDB_STORE, "readonly");
        var req = tx.objectStore(IDB_STORE).get(key);
        req.onsuccess = function () { resolve(req.result); };
        req.onerror = function () { reject(req.error); };
      });
    });
  }

  function favorites() { return loadJSON(LS.fav, []); }
  function isFav(id) { return favorites().indexOf(id) >= 0; }
  function toggleFav(id) {
    var f = favorites();
    var i = f.indexOf(id);
    if (i >= 0) f.splice(i, 1); else f.push(id);
    saveJSON(LS.fav, f);
    return i < 0;
  }
  function playlists() { return loadJSON(LS.playlists, []); }
  function savePlaylists(list) { saveJSON(LS.playlists, list); }
  function uid(prefix) { return prefix + "_" + Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-4); }

  function allArtists() {
    var built = catalog.artists.slice();
    var extra = loadJSON(LS.artists, []);
    var map = {};
    var i, a;
    for (i = 0; i < built.length; i++) map[built[i].id] = built[i];
    for (i = 0; i < extra.length; i++) {
      a = extra[i];
      map[a.id] = Object.assign({}, map[a.id] || {}, a);
    }
    var out = [];
    for (var k in map) if (Object.prototype.hasOwnProperty.call(map, k)) out.push(map[k]);
    return out;
  }
  function allTracks() {
    var built = catalog.tracks.slice();
    var extra = loadJSON(LS.tracks, []);
    var map = {};
    var order = [];
    var i, t;
    for (i = 0; i < built.length; i++) { map[built[i].id] = built[i]; order.push(built[i].id); }
    for (i = 0; i < extra.length; i++) {
      t = extra[i];
      if (!map[t.id]) order.push(t.id);
      map[t.id] = Object.assign({}, map[t.id] || {}, t);
    }
    var out = [];
    for (i = 0; i < order.length; i++) out.push(map[order[i]]);
    return out;
  }
  function artistById(id) {
    var a = allArtists();
    for (var i = 0; i < a.length; i++) if (a[i].id === id) return a[i];
    return null;
  }
  function trackById(id) {
    var a = allTracks();
    for (var i = 0; i < a.length; i++) if (a[i].id === id) return a[i];
    return null;
  }
  function tracksOfArtist(id) {
    return allTracks().filter(function (t) { return t.artistId === id; });
  }
  function artistLine(t) {
    if (t.featured && t.featured.name) return (t.artistName || "Lorin Death") + " & " + t.featured.name;
    return t.artistName || "Lorin Death";
  }
  function coverUrl(t) { return t.coverObjectUrl || assetUrl(t.cover || ""); }
  function fmtTime(sec) {
    if (!isFinite(sec) || sec < 0) return "0:00";
    var s = Math.floor(sec % 60);
    var m = Math.floor(sec / 60);
    return m + ":" + String(s).padStart(2, "0");
  }
  function escapeHtml(s) {
    return String(s != null ? s : "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
  function toast(msg) {
    var el = $("#toast");
    if (!el) return;
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { el.classList.add("hidden"); }, 2200);
  }
  function shareBot() {
    var url = "https://t.me/share/url?url=" + encodeURIComponent(CONFIG.botLink) + "&text=" + encodeURIComponent(CONFIG.shareText);
    var tw = telegram();
    if (tw && typeof tw.openTelegramLink === "function") tw.openTelegramLink(url);
    else window.open(url, "_blank");
  }
  function plural(n, one, few, many) {
    var n10 = n % 10, n100 = n % 100;
    if (n10 === 1 && n100 !== 11) return one;
    if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return few;
    return many;
  }

  /* ---------- routing ---------- */
  function parseHash() {
    var raw = (location.hash || "#/").replace(/^#/, "") || "/";
    var parts = raw.split("/").filter(Boolean);
    if (parts.length === 0) return { name: "home", params: {} };
    if (parts[0].indexOf("tgWebApp") === 0) return { name: "home", params: {} };
    if (parts[0] === "artists") return { name: "artists", params: {} };
    if (parts[0] === "artist" && parts[1]) return { name: "artist", params: { id: decodeURIComponent(parts[1]) } };
    if (parts[0] === "favorites") return { name: "favorites", params: {} };
    if (parts[0] === "playlists") return { name: "playlists", params: {} };
    if (parts[0] === "playlist" && parts[1]) return { name: "playlist", params: { id: decodeURIComponent(parts[1]) } };
    if (parts[0] === "downloaded") return { name: "downloaded", params: {} };
    if (parts[0] === "admin") return { name: "admin", params: {} };
    return { name: "home", params: {} };
  }
  function go(path) {
    if (path.indexOf("#") !== 0 && path.indexOf("/") !== 0) path = "/" + path;
    var hash = path.indexOf("#") === 0 ? path : "#" + path;
    if (location.hash === hash) render();
    else location.hash = hash;
  }

  /* ---------- telegram ---------- */
  function initTelegram() {
    var tries = 0;
    function attempt() {
      var tg = telegram();
      if (!tg) {
        if (tries++ < 25) setTimeout(attempt, 100);
        return;
      }
      try {
        tg.ready();
        tg.expand();
        if (tg.setHeaderColor) tg.setHeaderColor("#070305");
        if (tg.setBackgroundColor) tg.setBackgroundColor("#070305");
        if (tg.setBottomBarColor) tg.setBottomBarColor("#090305");
        if (typeof tg.disableVerticalSwipes === "function") tg.disableVerticalSwipes();
        document.documentElement.style.setProperty("--tg-safe-area-inset-top", ((tg.safeAreaInset && tg.safeAreaInset.top) || 0) + "px");
        document.documentElement.style.setProperty("--tg-safe-area-inset-bottom", ((tg.safeAreaInset && tg.safeAreaInset.bottom) || 0) + "px");
      } catch (e) { showError("Telegram: " + (e && e.message ? e.message : e)); }
      syncTgButtons();
    }
    attempt();
  }
  function syncTgButtons() {
    var tg = telegram();
    if (!tg) return;
    try {
      var playerOpen = !$("#fullPlayer").classList.contains("hidden");
      if (tg.BackButton) {
        if (playerOpen || route.name !== "home") tg.BackButton.show();
        else tg.BackButton.hide();
        tg.BackButton.onClick(onBack);
      }
      if (tg.MainButton) {
        if (playerOpen) tg.MainButton.hide();
        else {
          tg.MainButton.setText("Поделиться ботом");
          tg.MainButton.color = "#8a0c1c";
          tg.MainButton.textColor = "#f0dfb0";
          tg.MainButton.show();
          tg.MainButton.onClick(shareBot);
        }
      }
    } catch (e) {}
  }
  function onBack() {
    var playerOpen = !$("#fullPlayer").classList.contains("hidden");
    if (playerOpen) { closePlayer(); return; }
    if (!$("#onboard").classList.contains("hidden")) { return; }
    if (route.name === "home") {
      var tw = telegram();
      if (tw && tw.close) tw.close();
      return;
    }
    history.back();
  }

  /* ---------- queue / shuffle / repeat ---------- */
  function shuffledCopy(arr, firstId) {
    var copy = arr.slice();
    var first = null;
    var i, j, tmp;
    if (firstId) {
      for (i = 0; i < copy.length; i++) {
        if (copy[i].id === firstId) { first = copy.splice(i, 1)[0]; break; }
      }
    }
    for (i = copy.length - 1; i > 0; i--) {
      j = Math.floor(Math.random() * (i + 1));
      tmp = copy[i]; copy[i] = copy[j]; copy[j] = tmp;
    }
    if (first) copy.unshift(first);
    return copy;
  }
  function setQueueFrom(tracks, startId) {
    linearQueue = (tracks && tracks.length) ? tracks.slice() : allTracks();
    queue = shuffleOn ? shuffledCopy(linearQueue, startId) : linearQueue.slice();
    qIndex = -1;
    if (startId) {
      for (var i = 0; i < queue.length; i++) if (queue[i].id === startId) { qIndex = i; break; }
    }
    if (qIndex < 0 && queue.length) qIndex = 0;
  }
  function applyShuffle(on) {
    shuffleOn = !!on;
    try { localStorage.setItem(LS.shuffle, shuffleOn ? "1" : "0"); } catch (e) {}
    var id = current && current.id;
    var base = linearQueue.length ? linearQueue : (queue.length ? queue : allTracks());
    if (shuffleOn) queue = shuffledCopy(base, id);
    else {
      queue = base.slice();
      qIndex = -1;
      if (id) for (var i = 0; i < queue.length; i++) if (queue[i].id === id) { qIndex = i; break; }
    }
    if (qIndex < 0) qIndex = 0;
    updateModeButtons();
  }
  function cycleRepeat() {
    repeatMode = repeatMode === "off" ? "all" : repeatMode === "all" ? "one" : "off";
    try { localStorage.setItem(LS.repeat, repeatMode); } catch (e) {}
    updateModeButtons();
    toast(repeatMode === "off" ? "Повтор выключен" : repeatMode === "all" ? "Повтор списка" : "Повтор трека");
  }
  function updateModeButtons() {
    var sh = $("#fpShuffle");
    var rp = $("#fpRepeat");
    if (sh) sh.classList.toggle("on", shuffleOn);
    if (rp) {
      rp.classList.toggle("on", repeatMode !== "off");
      rp.classList.toggle("one", repeatMode === "one");
    }
    if (current) updateDownloadButtons(current.id);
  }

  /* ---------- playback (sync play inside the tap) ---------- */
  function mediaSrcFor(track) {
    if (!track) return "";
    if (localAudioUrls[track.id]) return localAudioUrls[track.id];
    var offline = (typeof navigator.onLine === "boolean" && !navigator.onLine);
    if (offline && cacheUrls[track.id]) return cacheUrls[track.id];
    if (track.audio) return assetUrl(track.audio);
    if (cacheUrls[track.id]) return cacheUrls[track.id];
    return "";
  }

  function playTrack(track, q, keepQueue) {
    if (!track) return;
    if (!keepQueue && q) setQueueFrom(q, track.id);
    else if (!keepQueue && !queue.length) setQueueFrom(allTracks(), track.id);
    else {
      var found = -1, i;
      for (i = 0; i < queue.length; i++) if (queue[i].id === track.id) { found = i; break; }
      if (found >= 0) qIndex = found;
      else {
        queue.splice(qIndex + 1, 0, track);
        linearQueue.push(track);
        qIndex += 1;
      }
    }

    if (current && current.id === track.id && audio.src) {
      current = track;
      if (audio.paused) {
        var p0 = audio.play();
        if (p0 && p0.catch) p0.catch(function (err) { toast("Не удалось запустить: " + (err && err.message ? err.message : "ошибка")); });
      }
      setupMediaSession(track);
      updatePlayerChrome();
      if (!$("#fullPlayer").classList.contains("hidden")) fillFullPlayer();
      return;
    }

    current = track;
    var src = mediaSrcFor(track);
    if (!src) {
      toast("Нет аудиофайла у этого трека");
      updatePlayerChrome();
      return;
    }
    try {
      audio.preload = "metadata";
      audio.src = src;
      var p = audio.play();
      if (p && p.catch) {
        p.catch(function (err) {
          tryPlayFromCache(track, err);
        });
      }
    } catch (err) {
      toast("Не удалось запустить: " + (err && err.message ? err.message : "ошибка"));
    }
    setupMediaSession(track);
    updatePlayerChrome();
    if (!$("#fullPlayer").classList.contains("hidden")) fillFullPlayer();
  }

  function tryPlayFromCache(track, err) {
    if (!window.caches) {
      toast("Не удалось запустить: " + (err && err.message ? err.message : "ошибка"));
      return;
    }
    caches.open(AUDIO_CACHE).then(function (cache) {
      var url = assetUrl(track.audio);
      return cache.match(url).then(function (hit) { return hit || (url ? cache.match(new Request(url)) : null); });
    }).then(function (res) {
      if (!res) {
        toast("Не удалось запустить: " + (err && err.message ? err.message : "нет сети"));
        return null;
      }
      return res.blob();
    }).then(function (blob) {
      if (!blob) return;
      if (!current || current.id !== track.id) return;
      if (cacheUrls[track.id]) try { URL.revokeObjectURL(cacheUrls[track.id]); } catch (e) {}
      cacheUrls[track.id] = URL.createObjectURL(blob);
      audio.src = cacheUrls[track.id];
      var p = audio.play();
      if (p && p.catch) p.catch(function (e2) {
        toast("Не удалось запустить: " + (e2 && e2.message ? e2.message : "ошибка"));
      });
    }).catch(function (e3) {
      toast("Не удалось запустить: " + (e3 && e3.message ? e3.message : "ошибка"));
    });
  }

  function setupMediaSession(track) {
    if (!("mediaSession" in navigator)) return;
    var art = [];
    var cover = coverUrl(track);
    if (cover && cover.indexOf("blob:") !== 0) {
      try { art.push({ src: new URL(cover, location.href).href, sizes: "800x800", type: "image/jpeg" }); }
      catch (e) {}
    }
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title || "",
        artist: artistLine(track),
        album: "МоррисГрад",
        artwork: art
      });
      navigator.mediaSession.setActionHandler("play", function () { audio.play(); });
      navigator.mediaSession.setActionHandler("pause", function () { audio.pause(); });
      navigator.mediaSession.setActionHandler("previoustrack", function () { skip(-1); });
      navigator.mediaSession.setActionHandler("nexttrack", function () { skip(1); });
      navigator.mediaSession.setActionHandler("seekto", function (e) {
        if (e && typeof e.seekTime === "number") audio.currentTime = e.seekTime;
      });
      navigator.mediaSession.setActionHandler("seekbackward", function (e) {
        audio.currentTime = Math.max(0, audio.currentTime - ((e && e.seekOffset) || 10));
      });
      navigator.mediaSession.setActionHandler("seekforward", function (e) {
        audio.currentTime = Math.min(audio.duration || 0, audio.currentTime + ((e && e.seekOffset) || 10));
      });
    } catch (e) {}
  }

  function skip(dir, fromEnded) {
    if (!queue.length) return;
    if (fromEnded && repeatMode === "one") {
      try {
        audio.currentTime = 0;
        var p = audio.play();
        if (p && p.catch) p.catch(function (err) { toast("Не удалось запустить: " + (err && err.message ? err.message : "ошибка")); });
      } catch (e) {}
      return;
    }
    var i = qIndex + dir;
    if (fromEnded && i >= queue.length) {
      if (repeatMode === "all") i = 0;
      else {
        try { audio.pause(); } catch (e2) {}
        updatePlayerChrome();
        return;
      }
    }
    if (i < 0) i = queue.length - 1;
    if (i >= queue.length) i = 0;
    playTrack(queue[i], null, true);
    if (!$("#fullPlayer").classList.contains("hidden")) fillFullPlayer();
  }

  function togglePlay() {
    if (!current) {
      var list = allTracks();
      if (list[0]) playTrack(list[0], list);
      return;
    }
    if (audio.paused) {
      var p = audio.play();
      if (p && p.catch) p.catch(function () { toast("Нажми ещё раз, чтобы слушать"); });
    } else audio.pause();
  }

  function updatePlayerChrome() {
    var mini = $("#miniPlayer");
    var has = !!current;
    if (mini) mini.classList.toggle("hidden", !has);
    if (view) view.classList.toggle("has-mini", has);
    if (has) {
      if ($("#miniCover")) $("#miniCover").style.backgroundImage = coverUrl(current) ? "url(\"" + coverUrl(current) + "\")" : "none";
      if ($("#miniTitle")) $("#miniTitle").textContent = current.title || "";
      if ($("#miniArtist")) $("#miniArtist").textContent = artistLine(current);
    }
    var paused = !has || audio.paused;
    $$(".i-play").forEach(function (el) { el.classList.toggle("hidden", !paused && has); });
    $$(".i-pause").forEach(function (el) { el.classList.toggle("hidden", paused || !has); });
    if (!$("#fullPlayer").classList.contains("hidden") && has) {
      if ($("#fpHeart")) $("#fpHeart").classList.toggle("on", isFav(current.id));
      updateDownloadButtons(current.id);
    }
    updateModeButtons();
    syncTgButtons();
  }

  function onTime() {
    var d = audio.duration || (current && current.duration) || 0;
    var c = audio.currentTime || 0;
    var p = d ? (c / d) * 100 : 0;
    if (seekEl) {
      seekEl.style.setProperty("--p", p + "%");
      if (!seekEl._dragging) seekEl.value = String(Math.round((d ? c / d : 0) * 1000));
    }
    if ($("#tCur")) $("#tCur").textContent = fmtTime(c);
    if ($("#tDur")) $("#tDur").textContent = fmtTime(d);
    if ("mediaSession" in navigator && d) {
      try {
        navigator.mediaSession.setPositionState({ duration: d, playbackRate: audio.playbackRate || 1, position: c });
      } catch (e) {}
    }
  }

  function openPlayer() {
    if (!current) return;
    fillFullPlayer();
    $("#fullPlayer").classList.remove("hidden");
    $("#fullPlayer").setAttribute("aria-hidden", "false");
    syncTgButtons();
  }
  function closePlayer() {
    $("#fullPlayer").classList.add("hidden");
    $("#fullPlayer").setAttribute("aria-hidden", "true");
    lyricsOpen = false;
    if ($("#lyrics")) $("#lyrics").classList.add("hidden");
    syncTgButtons();
  }
  function fillFullPlayer() {
    if (!current) return;
    var wide = assetUrl(current.coverWide) || coverUrl(current);
    if ($("#fpBg")) $("#fpBg").style.backgroundImage = wide ? "url(\"" + wide + "\")" : "none";
    if ($("#fpCover")) $("#fpCover").style.backgroundImage = coverUrl(current) ? "url(\"" + coverUrl(current) + "\")" : "none";
    if ($("#fpTitle")) $("#fpTitle").textContent = current.title || "";
    if ($("#fpArtist")) $("#fpArtist").textContent = artistLine(current);
    if ($("#fpHeart")) $("#fpHeart").classList.toggle("on", isFav(current.id));
    var ly = (current.lyrics || "").trim();
    var box = $("#lyrics");
    if (box) {
      box.textContent = ly || "Текст этой песни пока не добавлен.";
      box.classList.toggle("empty-ly", !ly);
      box.classList.toggle("hidden", !lyricsOpen);
    }
    onTime();
    updatePlayerChrome();
  }

  /* ---------- offline downloads ---------- */
  function isDownloaded(id) { return downloadedIds.indexOf(id) >= 0; }
  function markDownloaded(id, on) {
    var i = downloadedIds.indexOf(id);
    if (on && i < 0) downloadedIds.push(id);
    if (!on && i >= 0) downloadedIds.splice(i, 1);
    saveJSON(LS.downloaded, downloadedIds);
  }
  function cacheKeyFor(track) { return assetUrl(track.audio); }

  function refreshDownloadedFromCache() {
    if (!window.caches) return Promise.resolve();
    return caches.open(AUDIO_CACHE).then(function (cache) {
      return cache.keys().then(function (reqs) {
        var urls = {};
        reqs.forEach(function (r) { urls[r.url] = true; try { urls[new URL(r.url).pathname] = true; } catch (e) {} });
        var tracks = allTracks();
        var next = [];
        for (var i = 0; i < tracks.length; i++) {
          var u = cacheKeyFor(tracks[i]);
          var abs = "";
          try { abs = new URL(u, location.href).href; } catch (e2) { abs = u; }
          var path = "";
          try { path = new URL(abs).pathname; } catch (e3) {}
          if (urls[abs] || urls[u] || (path && urls[path])) next.push(tracks[i].id);
        }
        downloadedIds = next;
        saveJSON(LS.downloaded, downloadedIds);
      });
    }).catch(function () {});
  }

  function warmCacheUrls() {
    if (!window.caches) return Promise.resolve();
    return caches.open(AUDIO_CACHE).then(function (cache) {
      var tracks = allTracks().filter(function (t) { return isDownloaded(t.id) && t.audio; });
      var chain = Promise.resolve();
      tracks.forEach(function (t) {
        chain = chain.then(function () {
          return cache.match(cacheKeyFor(t)).then(function (res) {
            if (!res) return null;
            return res.blob().then(function (blob) {
              if (cacheUrls[t.id]) try { URL.revokeObjectURL(cacheUrls[t.id]); } catch (e) {}
              cacheUrls[t.id] = URL.createObjectURL(blob);
            });
          });
        });
      });
      return chain;
    }).catch(function () {});
  }

  function updateDownloadButtons(id) {
    var done = isDownloaded(id);
    var st = downloadState[id] || {};
    $$("[data-dl=\"" + id + "\"], #fpDownload").forEach(function (el) {
      if (el.id === "fpDownload" || el.getAttribute("data-dl") === id || el === $("#fpDownload")) {
        el.classList.toggle("on", !!done && st.status !== "busy");
        el.classList.toggle("busy", st.status === "busy");
        var pct = el.querySelector(".dl-pct") || (el.id === "fpDownload" ? $("#fpDlPct") : null);
        if (st.status === "busy") {
          if (pct) pct.textContent = String(Math.round((st.p || 0) * 100)) + "%";
          if (!pct && el.getAttribute("data-dl")) el.textContent = String(Math.round((st.p || 0) * 100)) + "%";
        } else if (el.getAttribute("data-dl")) {
          el.textContent = done ? "✓" : "↓";
        }
        if (pct && st.status !== "busy") pct.textContent = "";
      }
    });
  }

  function startDownload(id) {
    var track = trackById(id);
    if (!track || !track.audio) { toast("Нечего скачивать"); return; }
    if (isDownloaded(id) && !(downloadState[id] && downloadState[id].status === "busy")) {
      toast("Уже в «Скачанных»");
      return;
    }
    if (!window.caches) { toast("Этот браузер не умеет скрытый кэш"); return; }
    downloadState[id] = { status: "busy", p: 0 };
    updateDownloadButtons(id);
    var url = cacheKeyFor(track);
    downloadWithProgress(url, function (p) {
      downloadState[id] = { status: "busy", p: p };
      updateDownloadButtons(id);
    }).then(function (blob) {
      return caches.open(AUDIO_CACHE).then(function (cache) {
        var res = new Response(blob, { headers: { "Content-Type": blob.type || "audio/mpeg" } });
        return cache.put(url, res).then(function () { return blob; });
      });
    }).then(function (blob) {
      if (cacheUrls[id]) try { URL.revokeObjectURL(cacheUrls[id]); } catch (e) {}
      cacheUrls[id] = URL.createObjectURL(blob);
      if (track.cover) {
        caches.open(AUDIO_CACHE).then(function (c) { c.add(coverUrl(track)).catch(function () {}); });
      }
      downloadState[id] = { status: "done", p: 1 };
      markDownloaded(id, true);
      updateDownloadButtons(id);
      toast("Сохранено в «Скачанные»");
      if (route.name === "downloaded") render();
    }).catch(function (err) {
      downloadState[id] = { status: "err", p: 0 };
      updateDownloadButtons(id);
      toast("Не удалось скачать: " + (err && err.message ? err.message : "ошибка"));
    });
  }

  function downloadWithProgress(url, onProg) {
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      xhr.open("GET", url);
      xhr.responseType = "blob";
      xhr.onprogress = function (e) {
        if (e.lengthComputable && onProg) onProg(e.loaded / e.total);
      };
      xhr.onload = function () {
        if (xhr.status >= 200 && xhr.status < 300) resolve(xhr.response);
        else reject(new Error("HTTP " + xhr.status));
      };
      xhr.onerror = function () { reject(new Error("сеть")); };
      xhr.send();
    });
  }

  function removeDownload(id) {
    var track = trackById(id);
    var p = Promise.resolve();
    if (window.caches && track && track.audio) {
      p = caches.open(AUDIO_CACHE).then(function (cache) { return cache.delete(cacheKeyFor(track)); });
    }
    return p.then(function () {
      markDownloaded(id, false);
      if (cacheUrls[id]) { try { URL.revokeObjectURL(cacheUrls[id]); } catch (e) {} delete cacheUrls[id]; }
      updateDownloadButtons(id);
      toast("Удалено из «Скачанных»");
      if (route.name === "downloaded") render();
    });
  }

  /* ---------- views ---------- */
  function dlButton(t) {
    var done = isDownloaded(t.id);
    var st = downloadState[t.id] || {};
    var cls = "dl-btn" + (st.status === "busy" ? " busy" : done ? " on" : "");
    var label = st.status === "busy" ? (Math.round((st.p || 0) * 100) + "%") : done ? "✓" : "↓";
    return '<button class="' + cls + '" data-dl="' + escapeHtml(t.id) + '" type="button" aria-label="Скачать">' + label + "</button>";
  }
  function trackRow(t) {
    var heart = isFav(t.id) ? "on" : "";
    var feat = escapeHtml(artistLine(t));
    return (
      '<div class="track-row" data-track="' + escapeHtml(t.id) + '">' +
        '<div class="cov" style="background-image:url(\'' + escapeHtml(coverUrl(t)) + "')\"></div>" +
        "<div><div class=\"ttl\">" + escapeHtml(t.title) + "</div><div class=\"art\">" + feat + "</div></div>" +
        '<div class="track-side">' +
          '<span class="dur">' + fmtTime(t.duration || 0) + "</span>" +
          dlButton(t) +
          '<button class="heart-btn ' + heart + '" data-fav="' + escapeHtml(t.id) + '" type="button" aria-label="Любимое">♥</button>' +
          '<button class="more-btn" data-more="' + escapeHtml(t.id) + '" type="button" aria-label="Ещё">⋯</button>' +
        "</div>" +
      "</div>"
    );
  }

  function renderHome() {
    var tracks = allTracks();
    return (
      '<section class="hero">' +
        '<div class="kicker">плеер</div>' +
        '<div class="hero-title">МоррисГрад</div>' +
        '<div class="hero-lead">Песни мира, который не отпускает.<br>Слушай здесь — делись только ссылкой на бота.</div>' +
      "</section>" +
      '<div class="section-head"><h2>Треки</h2><span class="linkish">' + tracks.length + "</span></div>" +
      '<div class="track-list">' + tracks.map(trackRow).join("") + "</div>"
    );
  }
  function renderArtists() {
    var artists = allArtists();
    return (
      '<div class="section-head"><h2>Артисты</h2></div>' +
      '<div class="artist-grid">' +
        artists.map(function (a) {
          var n = tracksOfArtist(a.id).length;
          return (
            '<button class="artist-card" data-go="#/artist/' + encodeURIComponent(a.id) + '" type="button">' +
              '<div class="ava" style="background-image:url(\'' + escapeHtml(assetUrl(a.avatar || "")) + "')\"></div>" +
              "<h3>" + escapeHtml(a.name) + "</h3>" +
              "<p>" + n + " " + plural(n, "трек", "трека", "треков") + "</p>" +
            "</button>"
          );
        }).join("") +
      "</div>"
    );
  }
  function renderArtist(id) {
    var a = artistById(id);
    if (!a) return '<div class="empty">Артист не найден.</div>';
    var tracks = tracksOfArtist(a.id);
    return (
      '<div class="artist-hero">' +
        '<div class="banner" style="background-image:url(\'' + escapeHtml(assetUrl(a.banner || a.avatar || "")) + "')\"></div>" +
        '<div class="ava" style="background-image:url(\'' + escapeHtml(assetUrl(a.avatar || "")) + "')\"></div>" +
        "<h1>" + escapeHtml(a.name) + "</h1>" +
        '<div class="bio">' + escapeHtml(a.bio || "") + "</div>" +
      "</div>" +
      '<div class="section-head"><h2>Релизы</h2><span class="linkish">' + tracks.length + "</span></div>" +
      '<div class="track-list">' + tracks.map(trackRow).join("") + "</div>"
    );
  }
  function renderFavorites() {
    var tracks = favorites().map(trackById).filter(Boolean);
    if (!tracks.length) return '<div class="section-head"><h2>Любимое</h2></div><div class="empty">Пока пусто. Нажми сердце на треке — и он останется здесь.</div>';
    return '<div class="section-head"><h2>Любимое</h2></div><div class="track-list">' + tracks.map(trackRow).join("") + "</div>";
  }
  function renderDownloaded() {
    var tracks = downloadedIds.map(trackById).filter(Boolean);
    var note = (typeof navigator.onLine === "boolean" && !navigator.onLine)
      ? '<div class="online-note">Сейчас нет сети — играют только эти треки.</div>'
      : '<div class="online-note">Скрытый кэш приложения. Отсюда можно слушать без сети.</div>';
    if (!tracks.length) return '<div class="section-head"><h2>Скачанные</h2></div>' + note + '<div class="empty">Пока пусто. Нажми ↓ на треке — он останется здесь, без выгрузки файлом.</div>';
    return '<div class="section-head"><h2>Скачанные</h2></div>' + note + '<div class="track-list">' + tracks.map(trackRow).join("") + "</div>";
  }
  function renderPlaylists() {
    var list = playlists();
    return (
      '<div class="section-head"><h2>Плейлисты</h2></div>' +
      '<button class="action-row primary" id="newPlaylist" type="button">＋  Новый плейлист</button>' +
      (list.length
        ? list.map(function (p) {
            return (
              '<button class="playlist-row" data-go="#/playlist/' + encodeURIComponent(p.id) + '" type="button">' +
                '<div class="playlist-ico">¶</div>' +
                "<div style=\"flex:1;text-align:left\"><div class=\"ttl\" style=\"font-family:Cinzel,serif\">" +
                escapeHtml(p.name) +
                "</div><div class=\"art\" style=\"font-family:'Cormorant Garamond',serif;font-style:italic;color:var(--muted);font-size:13px\">" +
                (p.trackIds || []).length + " " + plural((p.trackIds || []).length, "трек", "трека", "треков") +
                "</div></div></button>"
            );
          }).join("")
        : '<div class="empty">Собери свой первый плейлист.</div>')
    );
  }
  function renderPlaylist(id) {
    var list = playlists();
    var p = null, i;
    for (i = 0; i < list.length; i++) if (list[i].id === id) p = list[i];
    if (!p) return '<div class="empty">Плейлист не найден.</div>';
    var tracks = (p.trackIds || []).map(trackById).filter(Boolean);
    return (
      '<div class="section-head"><h2>' + escapeHtml(p.name) + '</h2><button class="linkish" id="renamePl" type="button">переименовать</button></div>' +
      (tracks.length ? '<div class="track-list">' + tracks.map(trackRow).join("") + "</div>" : '<div class="empty">В этом плейлисте пока тихо.</div>')
    );
  }
  function renderAdmin() {
    if (!isAdmin()) return '<div class="empty">Эта комната закрыта.</div>';
    var artists = allArtists();
    var tracks = allTracks();
    var artistOpts = artists.map(function (a) {
      return '<option value="' + escapeHtml(a.id) + '">' + escapeHtml(a.name) + "</option>";
    }).join("");
    return (
      '<div class="section-head"><h2>Админ</h2></div>' +
      '<div class="admin-note">Демо-панель на этом устройстве. Настоящие новые треки лучше присылать боту в Telegram — они появятся у всех.</div>' +
      "<h3 style=\"margin:8px 0 10px;color:var(--gold-soft);letter-spacing:.08em;text-transform:uppercase;font-size:13px\">Артисты</h3>" +
      '<form id="artistForm">' +
        '<label class="field">Имя<input name="name" required maxlength="80" placeholder="Имя артиста" /></label>' +
        '<label class="field">О себе<textarea name="bio" rows="3" placeholder="Коротко о артисте"></textarea></label>' +
        '<label class="field">Аватар<input name="avatar" type="file" accept="image/*" /></label>' +
        '<button class="btn" type="submit">Сохранить артиста</button></form>' +
      '<div class="admin-list">' + artists.map(function (a) { return '<div class="row"><span>' + escapeHtml(a.name) + "</span></div>"; }).join("") + "</div>" +
      "<h3 style=\"margin:8px 0 10px;color:var(--gold-soft);letter-spacing:.08em;text-transform:uppercase;font-size:13px\">Новый трек</h3>" +
      '<form id="trackForm">' +
        '<label class="field">Название<input name="title" required maxlength="120" /></label>' +
        '<label class="field">Артист<select name="artistId" required>' + artistOpts + "</select></label>" +
        '<label class="field">Обложка<input name="cover" type="file" accept="image/*" /></label>' +
        '<label class="field">Аудио<input name="audio" type="file" accept="audio/*" required /></label>' +
        '<label class="field">Текст песни<textarea name="lyrics" placeholder="Текст…"></textarea></label>' +
        '<button class="btn" type="submit">Добавить трек</button></form>' +
      '<div class="admin-list">' + tracks.map(function (t) { return '<div class="row"><span>' + escapeHtml(t.title) + " · " + escapeHtml(t.artistName || "") + "</span></div>"; }).join("") + "</div>"
    );
  }

  function render() {
    route = parseHash();
    if (route.name === "admin" && !isAdmin()) { go("/"); return; }
    var html = "";
    if (route.name === "artists") html = renderArtists();
    else if (route.name === "artist") html = renderArtist(route.params.id);
    else if (route.name === "favorites") html = renderFavorites();
    else if (route.name === "playlists") html = renderPlaylists();
    else if (route.name === "playlist") html = renderPlaylist(route.params.id);
    else if (route.name === "downloaded") html = renderDownloaded();
    else if (route.name === "admin") html = renderAdmin();
    else html = renderHome();
    view.innerHTML = html;
    if ($("#adminTab")) $("#adminTab").classList.toggle("hidden", !isAdmin());
    var tabRoute = route.name === "artist" ? "/artists" :
      route.name === "playlist" ? "/playlists" :
      route.name === "admin" ? "/admin" :
      route.name === "home" ? "/" : "/" + route.name;
    $$("#tabbar button").forEach(function (b) { b.classList.toggle("on", b.getAttribute("data-route") === tabRoute); });
    if ($("#navBack")) $("#navBack").classList.toggle("hidden", route.name === "home");
    view.scrollTop = 0;
    bindView();
    updatePlayerChrome();
    syncTgButtons();
  }

  function contextQueue() {
    if (route.name === "favorites") return favorites().map(trackById).filter(Boolean);
    if (route.name === "artist") return tracksOfArtist(route.params.id);
    if (route.name === "downloaded") return downloadedIds.map(trackById).filter(Boolean);
    if (route.name === "playlist") {
      var list = playlists();
      for (var i = 0; i < list.length; i++) if (list[i].id === route.params.id) return (list[i].trackIds || []).map(trackById).filter(Boolean);
    }
    return allTracks();
  }

  function bindView() {
    view.onclick = function (e) {
      var goBtn = e.target.closest("[data-go]");
      if (goBtn) { go(goBtn.getAttribute("data-go")); return; }
      var dl = e.target.closest("[data-dl]");
      if (dl) {
        e.stopPropagation();
        var id = dl.getAttribute("data-dl");
        if (isDownloaded(id) && route.name === "downloaded") removeDownload(id);
        else startDownload(id);
        return;
      }
      var fav = e.target.closest("[data-fav]");
      if (fav) {
        e.stopPropagation();
        var on = toggleFav(fav.getAttribute("data-fav"));
        fav.classList.toggle("on", on);
        toast(on ? "В любимом" : "Убрано из любимого");
        if (route.name === "favorites") render();
        updatePlayerChrome();
        return;
      }
      var more = e.target.closest("[data-more]");
      if (more) { e.stopPropagation(); openTrackMenu(more.getAttribute("data-more")); return; }
      var row = e.target.closest("[data-track]");
      if (row) {
        var t = trackById(row.getAttribute("data-track"));
        playTrack(t, contextQueue());
        openPlayer();
      }
    };
    var np = $("#newPlaylist");
    if (np) np.onclick = function () { createPlaylist(); };
    var rn = $("#renamePl");
    if (rn) rn.onclick = function () { renamePlaylist(route.params.id); };
    var af = $("#artistForm");
    if (af) af.onsubmit = onSaveArtist;
    var tf = $("#trackForm");
    if (tf) tf.onsubmit = onSaveTrack;
  }

  /* ---------- sheets / playlists ---------- */
  function openSheet(html) {
    $("#sheetCard").innerHTML = html;
    $("#sheet").classList.remove("hidden");
    $("#sheet").setAttribute("aria-hidden", "false");
  }
  function closeSheet() {
    $("#sheet").classList.add("hidden");
    $("#sheet").setAttribute("aria-hidden", "true");
    $("#sheetCard").innerHTML = "";
  }
  function openTrackMenu(id) {
    var t = trackById(id);
    if (!t) return;
    var pls = playlists();
    var items =
      '<button class="sheet-item" data-act="fav" type="button">' + (isFav(id) ? "Убрать из любимого" : "В любимое") + "</button>" +
      '<button class="sheet-item" data-act="dl" type="button">' + (isDownloaded(id) ? "Удалить из «Скачанных»" : "Скачать для офлайна") + "</button>" +
      pls.map(function (p) {
        return '<button class="sheet-item" data-act="add" data-pl="' + escapeHtml(p.id) + '" type="button">Добавить в «' + escapeHtml(p.name) + "»</button>";
      }).join("") +
      '<button class="sheet-item" data-act="newpl" type="button">＋ Новый плейлист с этим треком</button>' +
      (route.name === "playlist" ? '<button class="sheet-item" data-act="remove" type="button">Убрать из этого плейлиста</button>' : "");
    openSheet("<h3>" + escapeHtml(t.title) + "</h3>" + items);
    $("#sheetCard").onclick = function (e) {
      var b = e.target.closest("[data-act]");
      if (!b) return;
      var act = b.getAttribute("data-act");
      if (act === "fav") { toggleFav(id); closeSheet(); render(); }
      else if (act === "dl") {
        closeSheet();
        if (isDownloaded(id)) removeDownload(id); else startDownload(id);
      } else if (act === "add") { addToPlaylist(b.getAttribute("data-pl"), id); closeSheet(); }
      else if (act === "newpl") { closeSheet(); createPlaylist(id); }
      else if (act === "remove") { removeFromPlaylist(route.params.id, id); closeSheet(); render(); }
    };
  }
  function createPlaylist(firstTrackId) {
    var name = prompt("Название плейлиста", "Мой плейлист");
    if (!name || !name.trim()) return;
    var list = playlists();
    var p = { id: uid("pl"), name: name.trim(), trackIds: firstTrackId ? [firstTrackId] : [], createdAt: Date.now() };
    list.unshift(p);
    savePlaylists(list);
    toast("Плейлист создан");
    go("#/playlist/" + encodeURIComponent(p.id));
  }
  function renamePlaylist(id) {
    var list = playlists();
    var p = null, i;
    for (i = 0; i < list.length; i++) if (list[i].id === id) p = list[i];
    if (!p) return;
    var name = prompt("Новое имя", p.name);
    if (!name || !name.trim()) return;
    p.name = name.trim();
    savePlaylists(list);
    render();
  }
  function addToPlaylist(plId, trackId) {
    var list = playlists();
    var p = null, i;
    for (i = 0; i < list.length; i++) if (list[i].id === plId) p = list[i];
    if (!p) return;
    p.trackIds = p.trackIds || [];
    if (p.trackIds.indexOf(trackId) < 0) p.trackIds.push(trackId);
    savePlaylists(list);
    toast("Добавлено в «" + p.name + "»");
  }
  function removeFromPlaylist(plId, trackId) {
    var list = playlists();
    var p = null, i;
    for (i = 0; i < list.length; i++) if (list[i].id === plId) p = list[i];
    if (!p) return;
    p.trackIds = (p.trackIds || []).filter(function (x) { return x !== trackId; });
    savePlaylists(list);
    toast("Убрано из плейлиста");
  }

  /* ---------- admin saves ---------- */
  function loadImage(url) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { reject(new Error("image")); };
      img.src = url;
    });
  }
  function fileToJpegBlob(file, size) {
    if (!file) return Promise.resolve(null);
    var s = size || 800;
    var ready = (typeof createImageBitmap === "function")
      ? createImageBitmap(file).catch(function () { return null; })
      : Promise.resolve(null);
    return ready.then(function (bmp) {
      if (bmp) return bmp;
      var tmp = URL.createObjectURL(file);
      return loadImage(tmp).then(function (img) {
        URL.revokeObjectURL(tmp);
        return img;
      });
    }).then(function (src) {
      var side = Math.min(src.width, src.height);
      var sx = (src.width - side) / 2;
      var sy = (src.height - side) / 2;
      var canvas = document.createElement("canvas");
      canvas.width = s; canvas.height = s;
      canvas.getContext("2d").drawImage(src, sx, sy, side, side, 0, 0, s, s);
      if (canvas.toBlob) {
        return new Promise(function (res) { canvas.toBlob(function (b) { res(b); }, "image/jpeg", 0.86); });
      }
      var data = canvas.toDataURL("image/jpeg", 0.86);
      var bin = atob(data.split(",")[1]);
      var arr = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      return new Blob([arr], { type: "image/jpeg" });
    });
  }
  function onSaveArtist(e) {
    e.preventDefault();
    var fd = new FormData(e.target);
    var name = String(fd.get("name") || "").trim();
    if (!name) return;
    var id = uid("ar");
    var file = fd.get("avatar");
    var rec = { id: id, name: name, bio: String(fd.get("bio") || "").trim(), avatar: "covers/artist-lorin.jpg", banner: "covers/somnitelno-i-pust-wide.jpg", local: true };
    var done = function () {
      var list = loadJSON(LS.artists, []);
      list.push(rec);
      saveJSON(LS.artists, list);
      toast("Артист сохранён");
      render();
    };
    if (file && file.size) {
      fileToJpegBlob(file, 700).then(function (blob) {
        var key = "ava_" + id;
        return idbPut(key, blob).then(function () {
          rec.avatar = URL.createObjectURL(blob);
          rec.banner = rec.avatar;
          rec.avatarIdb = key;
          done();
        });
      }).catch(function () { toast("Не удалось сохранить аватар"); });
    } else done();
  }
  function onSaveTrack(e) {
    e.preventDefault();
    var fd = new FormData(e.target);
    var title = String(fd.get("title") || "").trim();
    var artistId = String(fd.get("artistId") || "");
    var art = artistById(artistId);
    if (!title || !art) return;
    var id = uid("tr");
    var rec = {
      id: id, title: title, artistId: artistId, artistName: art.name, featured: null,
      cover: art.avatar || "", coverWide: art.banner || "", audio: "", audioIdb: "aud_" + id,
      duration: 0, lyrics: String(fd.get("lyrics") || "").trim(), local: true
    };
    var coverFile = fd.get("cover");
    var audioFile = fd.get("audio");
    if (!audioFile || !audioFile.size) { toast("Нужен аудиофайл"); return; }
    var prep = Promise.resolve();
    if (coverFile && coverFile.size) {
      prep = fileToJpegBlob(coverFile, 800).then(function (blob) {
        var key = "cov_" + id;
        return idbPut(key, blob).then(function () {
          rec.cover = URL.createObjectURL(blob);
          rec.coverWide = rec.cover;
          rec.coverIdb = key;
        });
      });
    }
    prep.then(function () { return idbPut(rec.audioIdb, audioFile); }).then(function () {
      localAudioUrls[id] = URL.createObjectURL(audioFile);
      var tmp = localAudioUrls[id];
      return new Promise(function (resolve) {
        var a = new Audio();
        a.preload = "metadata";
        a.src = tmp;
        a.onloadedmetadata = function () { rec.duration = isFinite(a.duration) ? Math.round(a.duration) : 0; resolve(); };
        a.onerror = function () { resolve(); };
      });
    }).then(function () {
      var list = loadJSON(LS.tracks, []);
      list.unshift(rec);
      saveJSON(LS.tracks, list);
      toast("Трек добавлен");
      render();
    }).catch(function () { toast("Не удалось сохранить трек"); });
  }

  function hydrateLocalMedia() {
    var artists = loadJSON(LS.artists, []);
    var tracks = loadJSON(LS.tracks, []);
    var chain = Promise.resolve();
    artists.forEach(function (a) {
      if (!a.avatarIdb) return;
      chain = chain.then(function () {
        return idbGet(a.avatarIdb).then(function (b) {
          if (b) a.avatar = URL.createObjectURL(b);
        }).catch(function () {});
      });
    });
    tracks.forEach(function (t) {
      if (t.coverIdb) {
        chain = chain.then(function () {
          return idbGet(t.coverIdb).then(function (b) {
            if (b) { t.cover = URL.createObjectURL(b); t.coverWide = t.cover; }
          }).catch(function () {});
        });
      }
      if (t.audioIdb) {
        chain = chain.then(function () {
          return idbGet(t.audioIdb).then(function (b) {
            if (b) localAudioUrls[t.id] = URL.createObjectURL(b);
          }).catch(function () {});
        });
      }
    });
    return chain;
  }

  /* ---------- onboarding ---------- */
  var onboardStep = 0;
  function showOnboarding() {
    var el = $("#onboard");
    if (!el) return;
    onboardStep = 0;
    paintOnboard();
    el.classList.remove("hidden");
    el.setAttribute("aria-hidden", "false");
  }
  function paintOnboard() {
    $$(".onboard-slide").forEach(function (s) {
      s.classList.toggle("hidden", Number(s.getAttribute("data-slide")) !== onboardStep);
    });
    $$("#onboardDots i").forEach(function (d, i) { d.classList.toggle("on", i === onboardStep); });
    var btn = $("#onboardNext");
    if (btn) btn.textContent = onboardStep >= 2 ? "Начать слушать" : "Далее";
  }
  function advanceOnboard() {
    if (onboardStep >= 2) {
      try { localStorage.setItem(LS.onboard, "1"); } catch (e) {}
      $("#onboard").classList.add("hidden");
      $("#onboard").setAttribute("aria-hidden", "true");
      return;
    }
    onboardStep += 1;
    paintOnboard();
  }

  /* ---------- events ---------- */
  function on(id, ev, fn) {
    var el = typeof id === "string" ? $(id) : id;
    if (!el) return;
    el.addEventListener(ev, fn);
  }
  function bindGlobal() {
    on("#shareBtn", "click", shareBot);
    on("#fpShare", "click", shareBot);
    on("#brandHome", "click", function () { go("#/"); });
    on("#navBack", "click", onBack);
    on("#miniPlayer", "click", function (e) {
      if (e.target.closest("#miniPlay")) { e.stopPropagation(); togglePlay(); return; }
      openPlayer();
    });
    on("#fpClose", "click", closePlayer);
    on("#fpPlay", "click", togglePlay);
    on("#fpPrev", "click", function () { skip(-1); });
    on("#fpNext", "click", function () { skip(1); });
    on("#fpHeart", "click", function () {
      if (!current) return;
      var onn = toggleFav(current.id);
      $("#fpHeart").classList.toggle("on", onn);
      toast(onn ? "В любимом" : "Убрано из любимого");
      if (route.name === "favorites") render();
    });
    on("#fpAdd", "click", function () { if (current) openTrackMenu(current.id); });
    on("#fpArtist", "click", function () {
      if (!current) return;
      closePlayer();
      go("#/artist/" + encodeURIComponent(current.artistId || "lorin-death"));
    });
    on("#fpShuffle", "click", function () {
      applyShuffle(!shuffleOn);
      toast(shuffleOn ? "Перемешивание включено" : "Перемешивание выключено");
    });
    on("#fpRepeat", "click", cycleRepeat);
    on("#fpDownload", "click", function () {
      if (!current) return;
      if (isDownloaded(current.id)) removeDownload(current.id);
      else startDownload(current.id);
    });
    on("#lyricsToggle", "click", function () {
      lyricsOpen = !lyricsOpen;
      $("#lyrics").classList.toggle("hidden", !lyricsOpen);
    });
    on("#sheetBackdrop", "click", closeSheet);
    on("#onboardNext", "click", advanceOnboard);
    $$("#tabbar button").forEach(function (b) {
      b.onclick = function () { go("#" + b.getAttribute("data-route")); };
    });

    if (seekEl) {
      seekEl.addEventListener("input", function () {
        seekEl._dragging = true;
        var d = audio.duration || 0;
        var p = Number(seekEl.value) / 1000;
        seekEl.style.setProperty("--p", p * 100 + "%");
        if ($("#tCur")) $("#tCur").textContent = fmtTime(d * p);
      });
      var commitSeek = function () {
        var d = audio.duration || 0;
        audio.currentTime = d * (Number(seekEl.value) / 1000);
        seekEl._dragging = false;
      };
      seekEl.addEventListener("change", commitSeek);
      seekEl.addEventListener("pointerup", commitSeek);
    }

    audio.addEventListener("timeupdate", onTime);
    audio.addEventListener("loadedmetadata", onTime);
    audio.addEventListener("play", updatePlayerChrome);
    audio.addEventListener("pause", updatePlayerChrome);
    audio.addEventListener("ended", function () { skip(1, true); });
    audio.addEventListener("error", function () {
      var err = audio.error;
      var map = { 1: "прервано", 2: "сеть", 3: "файл повреждён", 4: "нет источника" };
      toast("Ошибка воспроизведения" + (err ? " (" + (map[err.code] || err.code) + ")" : ""));
    });

    document.addEventListener("contextmenu", function (e) { e.preventDefault(); });
    document.addEventListener("dragstart", function (e) { e.preventDefault(); });
    document.addEventListener("keydown", function (e) {
      var tag = (e.target && e.target.tagName) || "";
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.code === "Space") { e.preventDefault(); togglePlay(); }
      else if (e.code === "ArrowRight") audio.currentTime = Math.min(audio.duration || 0, audio.currentTime + 5);
      else if (e.code === "ArrowLeft") audio.currentTime = Math.max(0, audio.currentTime - 5);
    });
    window.addEventListener("hashchange", render);
  }

  function registerSW() {
    if (!("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("sw.js?v=" + CACHE_VER).catch(function () {});
  }

  function boot() {
    try { initTelegram(); } catch (e) { showError("Telegram init: " + (e && e.message ? e.message : e)); }
    try { bindGlobal(); } catch (e) { showError("UI: " + (e && e.message ? e.message : e)); }
    try {
      if (window.MG_CATALOG && window.MG_CATALOG.tracks) catalog = window.MG_CATALOG;
    } catch (e) { showError("Каталог: " + (e && e.message ? e.message : e)); }
    try { render(); } catch (e) { showError("Render: " + (e && e.message ? e.message : e)); }
    try {
      if (!localStorage.getItem(LS.onboard)) showOnboarding();
    } catch (e) { showOnboarding(); }
    registerSW();
    hydrateLocalMedia().then(function () { try { render(); } catch (e) {} }).catch(function () {});
    refreshDownloadedFromCache().then(function () { return warmCacheUrls(); }).then(function () {
      if (route.name === "downloaded") try { render(); } catch (e) {}
      updatePlayerChrome();
    }).catch(function () {});
  }

  try { boot(); }
  catch (e) { showError("Boot: " + (e && e.message ? e.message : e)); }
})();
