/* MorrisGrad player prototype. No secrets here. */
(() => {
  "use strict";

  const CONFIG = {
    botUsername: "Morris_player_bot",
    botLink: "https://t.me/Morris_player_bot",
    adminId: 726328854,
    shareText: "Музыка МоррисГрада — Lorin Death. Слушай в боте:",
  };

  const LS = {
    fav: "mg.favorites",
    playlists: "mg.playlists",
    artists: "mg.userArtists",
    tracks: "mg.userTracks",
  };

  const IDB_NAME = "morrisgrad";
  const IDB_STORE = "media";

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.prototype.slice.call((root || document).querySelectorAll(sel));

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

  const audio = $("#audio");
  const view = $("#view");
  const telegram = () => window.Telegram && window.Telegram.WebApp;

  let catalog = { artists: [], tracks: [] };
  let route = { name: "home", params: {} };
  let queue = [];
  let qIndex = -1;
  let current = null;
  let objectUrl = null;
  let blobCache = new Map();
  let loadingPlay = false;
  let lyricsOpen = false;
  const seekEl = $("#seek");

  function isAdmin() {
    try {
      const tw = telegram();
      const id = tw && tw.initDataUnsafe && tw.initDataUnsafe.user && tw.initDataUnsafe.user.id;
      return Number(id) === CONFIG.adminId;
    } catch (e) {
      return false;
    }
  }

  function loadJSON(key, fallback) {
    try {
      const v = JSON.parse(localStorage.getItem(key));
      return v == null ? fallback : v;
    } catch (e) {
      return fallback;
    }
  }
  function saveJSON(key, val) {
    localStorage.setItem(key, JSON.stringify(val));
  }

  function idbOpen() {
    return new Promise((resolve, reject) => {
      const r = indexedDB.open(IDB_NAME, 1);
      r.onupgradeneeded = () => {
        if (!r.result.objectStoreNames.contains(IDB_STORE)) r.result.createObjectStore(IDB_STORE);
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  async function idbPut(key, value) {
    const db = await idbOpen();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
  async function idbGet(key) {
    const db = await idbOpen();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readonly");
      const req = tx.objectStore(IDB_STORE).get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function favorites() {
    return loadJSON(LS.fav, []);
  }
  function isFav(id) {
    return favorites().includes(id);
  }
  function toggleFav(id) {
    const f = favorites();
    const i = f.indexOf(id);
    if (i >= 0) f.splice(i, 1);
    else f.push(id);
    saveJSON(LS.fav, f);
    return i < 0;
  }

  function playlists() {
    return loadJSON(LS.playlists, []);
  }
  function savePlaylists(list) {
    saveJSON(LS.playlists, list);
  }
  function uid(prefix) {
    return prefix + "_" + Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-4);
  }

  function allArtists() {
    const built = catalog.artists.slice();
    const extra = loadJSON(LS.artists, []);
    const map = new Map(built.map((a) => [a.id, a]));
    for (const a of extra) map.set(a.id, Object.assign({}, map.get(a.id) || {}, a));
    return [...map.values()];
  }
  function allTracks() {
    const built = catalog.tracks.slice();
    const extra = loadJSON(LS.tracks, []);
    const map = new Map(built.map((t) => [t.id, t]));
    for (const t of extra) map.set(t.id, Object.assign({}, map.get(t.id) || {}, t));
    return [...map.values()];
  }
  function artistById(id) {
    return allArtists().find((a) => a.id === id);
  }
  function trackById(id) {
    return allTracks().find((t) => t.id === id);
  }
  function tracksOfArtist(id) {
    return allTracks().filter((t) => t.artistId === id || (t.featured && t.featured.id === id));
  }
  function artistLine(t) {
    if (t.featured && t.featured.name) return t.artistName + " & " + t.featured.name;
    return t.artistName || "";
  }
  function coverUrl(t) {
    return t.coverObjectUrl || assetUrl(t.cover || "");
  }
  function fmtTime(sec) {
    if (!isFinite(sec) || sec < 0) return "0:00";
    const s = Math.floor(sec % 60);
    const m = Math.floor(sec / 60);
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
    const el = $("#toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.add("hidden"), 1800);
  }

  function shareBot() {
    const url = "https://t.me/share/url?url=" + encodeURIComponent(CONFIG.botLink) + "&text=" + encodeURIComponent(CONFIG.shareText);
    const tw = telegram();
    if (tw && typeof tw.openTelegramLink === "function") tw.openTelegramLink(url);
    else window.open(url, "_blank");
  }

  /* ---------- routing ---------- */
  function parseHash() {
    const raw = (location.hash || "#/").replace(/^#/, "") || "/";
    const parts = raw.split("/").filter(Boolean);
    if (parts.length === 0) return { name: "home", params: {} };
    if (parts[0] === "artists") return { name: "artists", params: {} };
    if (parts[0] === "artist" && parts[1]) return { name: "artist", params: { id: decodeURIComponent(parts[1]) } };
    if (parts[0] === "favorites") return { name: "favorites", params: {} };
    if (parts[0] === "playlists") return { name: "playlists", params: {} };
    if (parts[0] === "playlist" && parts[1]) return { name: "playlist", params: { id: decodeURIComponent(parts[1]) } };
    if (parts[0] === "admin") return { name: "admin", params: {} };
    return { name: "home", params: {} };
  }
  function go(path) {
    if (!path.startsWith("#") && !path.startsWith("/")) path = "/" + path;
    const hash = path.startsWith("#") ? path : "#" + path;
    if (location.hash === hash) render();
    else location.hash = hash;
  }

  /* ---------- telegram ---------- */
  function initTelegram() {
    var tries = 0;
    function attempt() {
    const tg = telegram();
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
      document.documentElement.style.setProperty("--tg-safe-area-inset-top", (tg.safeAreaInset && tg.safeAreaInset.top || 0) + "px");
      document.documentElement.style.setProperty("--tg-safe-area-inset-bottom", (tg.safeAreaInset && tg.safeAreaInset.bottom || 0) + "px");
    } catch (e) { showError("Telegram: " + (e && e.message ? e.message : e)); }
    syncTgButtons();
    }
    attempt();
  }
  function syncTgButtons() {
    const tg = telegram();
    if (!tg) return;
    try {
      const playerOpen = !$("#fullPlayer").classList.contains("hidden");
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
    const playerOpen = !$("#fullPlayer").classList.contains("hidden");
    if (playerOpen) {
      closePlayer();
      return;
    }
    if (route.name === "home") {
      const tw = telegram();
      if (tw && tw.close) tw.close();
      return;
    }
    history.back();
  }

  /* ---------- player ---------- */
  async function resolveAudioBlob(track) {
    if (track.audioIdb) {
      if (blobCache.has(track.audioIdb)) return blobCache.get(track.audioIdb);
      const b = await idbGet(track.audioIdb);
      if (b) blobCache.set(track.audioIdb, b);
      return b;
    }
    if (track.audio) {
      if (blobCache.has(track.audio)) return blobCache.get(track.audio);
      const res = await fetch(assetUrl(track.audio), { cache: "force-cache" });
      if (!res.ok) throw new Error("audio " + res.status);
      const b = await res.blob();
      blobCache.set(track.audio, b);
      return b;
    }
    throw new Error("no audio");
  }

  async function playTrack(track, q) {
    if (!track) return;
    if (q) {
      queue = q;
      qIndex = q.findIndex((t) => t.id === track.id);
      if (qIndex < 0) {
        queue = [track, ...q];
        qIndex = 0;
      }
    } else if (!queue.length) {
      queue = allTracks();
      qIndex = queue.findIndex((t) => t.id === track.id);
    } else {
      const i = queue.findIndex((t) => t.id === track.id);
      if (i >= 0) qIndex = i;
      else {
        queue.splice(qIndex + 1, 0, track);
        qIndex += 1;
      }
    }
    current = track;
    loadingPlay = true;
    updatePlayerChrome();
    try {
      const blob = await resolveAudioBlob(track);
      if (current && current.id !== track.id) return;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      objectUrl = URL.createObjectURL(blob);
      audio.src = objectUrl;
      audio.preload = "auto";
      await audio.play();
      setupMediaSession(track);
    } catch (err) {
      toast("Не удалось запустить трек");
      console.warn(err);
    } finally {
      loadingPlay = false;
      updatePlayerChrome();
    }
  }

  function setupMediaSession(track) {
    if (!("mediaSession" in navigator)) return;
    const art = [];
    const cover = coverUrl(track);
    if (cover && !cover.startsWith("blob:")) {
      const abs = new URL(cover, location.href).href;
      art.push({ src: abs, sizes: "800x800", type: "image/jpeg" });
    }
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title || "",
        artist: artistLine(track),
        album: "МоррисГрад",
        artwork: art,
      });
      navigator.mediaSession.setActionHandler("play", () => audio.play());
      navigator.mediaSession.setActionHandler("pause", () => audio.pause());
      navigator.mediaSession.setActionHandler("previoustrack", () => skip(-1));
      navigator.mediaSession.setActionHandler("nexttrack", () => skip(1));
      navigator.mediaSession.setActionHandler("seekto", (e) => {
        if (e && typeof e.seekTime === "number") audio.currentTime = e.seekTime;
      });
      navigator.mediaSession.setActionHandler("seekbackward", (e) => {
        audio.currentTime = Math.max(0, audio.currentTime - (e && e.seekOffset || 10));
      });
      navigator.mediaSession.setActionHandler("seekforward", (e) => {
        audio.currentTime = Math.min(audio.duration || 0, audio.currentTime + (e && e.seekOffset || 10));
      });
    } catch (e) {}
  }

  function skip(dir) {
    if (!queue.length) return;
    let i = qIndex + dir;
    if (i < 0) i = queue.length - 1;
    if (i >= queue.length) i = 0;
    playTrack(queue[i], queue);
    if (!$("#fullPlayer").classList.contains("hidden")) fillFullPlayer();
  }

  function togglePlay() {
    if (!current) {
      const list = allTracks();
      if (list[0]) playTrack(list[0], list);
      return;
    }
    if (audio.paused) audio.play().catch(() => toast("Нажми ещё раз, чтобы слушать"));
    else audio.pause();
  }

  function updatePlayerChrome() {
    const mini = $("#miniPlayer");
    const has = !!current;
    mini.classList.toggle("hidden", !has);
    view.classList.toggle("has-mini", has);
    if (has) {
      $("#miniCover").style.backgroundImage = coverUrl(current) ? "url(\"" + coverUrl(current) + "\")" : "none";
      $("#miniTitle").textContent = current.title || "";
      $("#miniArtist").textContent = artistLine(current);
    }
    const paused = audio.paused || loadingPlay;
    $$(".i-play").forEach((el) => el.classList.toggle("hidden", !paused && has && !loadingPlay));
    $$(".i-pause").forEach((el) => el.classList.toggle("hidden", paused || !has));
    if (!$("#fullPlayer").classList.contains("hidden") && has) {
      $("#fpHeart").classList.toggle("on", isFav(current.id));
    }
    syncTgButtons();
  }

  function onTime() {
    const d = audio.duration || (current && current.duration) || 0;
    const c = audio.currentTime || 0;
    const p = d ? (c / d) * 100 : 0;
    seekEl.style.setProperty("--p", p + "%");
    if (!seekEl._dragging) seekEl.value = String(Math.round((d ? c / d : 0) * 1000));
    $("#tCur").textContent = fmtTime(c);
    $("#tDur").textContent = fmtTime(d);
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
    $("#lyrics").classList.add("hidden");
    syncTgButtons();
  }
  function fillFullPlayer() {
    if (!current) return;
    const wide = assetUrl(current.coverWide) || coverUrl(current);
    $("#fpBg").style.backgroundImage = wide ? "url(\"" + wide + "\")" : "none";
    $("#fpCover").style.backgroundImage = coverUrl(current) ? "url(\"" + coverUrl(current) + "\")" : "none";
    $("#fpTitle").textContent = current.title || "";
    $("#fpArtist").textContent = artistLine(current);
    $("#fpHeart").classList.toggle("on", isFav(current.id));
    const ly = (current.lyrics || "").trim();
    const box = $("#lyrics");
    box.textContent = ly || "Текст этой песни пока не добавлен.";
    box.classList.toggle("empty-ly", !ly);
    box.classList.toggle("hidden", !lyricsOpen);
    onTime();
    updatePlayerChrome();
  }

  /* ---------- views ---------- */
  function trackRow(t, opts = {}) {
    const heart = isFav(t.id) ? "on" : "";
    const feat = t.featured && t.featured.name ? escapeHtml(t.artistName) + " & " + escapeHtml(t.featured.name) : escapeHtml(t.artistName || "");
    return (
      '<div class="track-row" data-track="' + escapeHtml(t.id) + '">' +
        '<div class="cov" style="background-image:url(\'' + escapeHtml(coverUrl(t)) + "')\"></div>" +
        "<div><div class=\"ttl\">" + escapeHtml(t.title) + "</div><div class=\"art\">" + feat + "</div></div>" +
        '<div class="track-side">' +
          (opts.showDur !== false ? '<span class="dur">' + fmtTime(t.duration || 0) + "</span>" : "") +
          '<button class="heart-btn ' + heart + '" data-fav="' + escapeHtml(t.id) + '" type="button" aria-label="Любимое">♥</button>' +
          '<button class="more-btn" data-more="' + escapeHtml(t.id) + '" type="button" aria-label="Ещё">⋯</button>' +
        "</div>" +
      "</div>"
    );
  }

  function renderHome() {
    const tracks = allTracks();
    return (
      '<section class="hero">' +
        '<div class="kicker">прототип</div>' +
        '<div class="hero-title">МоррисГрад</div>' +
        '<div class="hero-lead">Песни мира, который не отпускает.<br>Слушай здесь — делись только ссылкой на бота.</div>' +
      "</section>" +
      '<div class="section-head"><h2>Треки</h2><span class="linkish">' + tracks.length + "</span></div>" +
      '<div class="track-list">' + tracks.map((t) => trackRow(t)).join("") + "</div>"
    );
  }

  function renderArtists() {
    const artists = allArtists();
    return (
      '<div class="section-head"><h2>Артисты</h2></div>' +
      '<div class="artist-grid">' +
        artists
          .map((a) => {
            const n = tracksOfArtist(a.id).length;
            return (
              '<button class="artist-card" data-go="#/artist/' + encodeURIComponent(a.id) + '" type="button">' +
                '<div class="ava" style="background-image:url(\'' + escapeHtml(assetUrl(a.avatar || "")) + "')\"></div>" +
                "<h3>" + escapeHtml(a.name) + "</h3>" +
                "<p>" + n + " " + plural(n, "трек", "трека", "треков") + "</p>" +
              "</button>"
            );
          })
          .join("") +
      "</div>"
    );
  }

  function renderArtist(id) {
    const a = artistById(id);
    if (!a) return '<div class="empty">Артист не найден.</div>';
    const tracks = tracksOfArtist(a.id);
    return (
      '<div class="artist-hero">' +
        '<div class="banner" style="background-image:url(\'' + escapeHtml(assetUrl(a.banner || a.avatar || "")) + "')\"></div>" +
        '<div class="ava" style="background-image:url(\'' + escapeHtml(assetUrl(a.avatar || "")) + "')\"></div>" +
        "<h1>" + escapeHtml(a.name) + "</h1>" +
        '<div class="bio">' + escapeHtml(a.bio || "") + "</div>" +
      "</div>" +
      '<div class="section-head"><h2>Релизы</h2><span class="linkish">' + tracks.length + "</span></div>" +
      '<div class="track-list">' + tracks.map((t) => trackRow(t)).join("") + "</div>"
    );
  }

  function renderFavorites() {
    const ids = favorites();
    const tracks = ids.map(trackById).filter(Boolean);
    if (!tracks.length) return '<div class="section-head"><h2>Любимое</h2></div><div class="empty">Пока пусто. Нажми сердце на треке — и он останется здесь.</div>';
    return '<div class="section-head"><h2>Любимое</h2></div><div class="track-list">' + tracks.map((t) => trackRow(t)).join("") + "</div>";
  }

  function renderPlaylists() {
    const list = playlists();
    return (
      '<div class="section-head"><h2>Плейлисты</h2></div>' +
      '<button class="action-row primary" id="newPlaylist" type="button">＋  Новый плейлист</button>' +
      (list.length
        ? list
            .map((p) => {
              return (
                '<button class="playlist-row" data-go="#/playlist/' + encodeURIComponent(p.id) + '" type="button">' +
                  '<div class="playlist-ico">¶</div>' +
                  "<div style=\"flex:1;text-align:left\"><div class=\"ttl\" style=\"font-family:Cinzel,serif\">" +
                  escapeHtml(p.name) +
                  "</div><div class=\"art\" style=\"font-family:'Cormorant Garamond',serif;font-style:italic;color:var(--muted);font-size:13px\">" +
                  (p.trackIds || []).length +
                  " " +
                  plural((p.trackIds || []).length, "трек", "трека", "треков") +
                  "</div></div>" +
                "</button>"
              );
            })
            .join("")
        : '<div class="empty">Собери свой первый плейлист.</div>')
    );
  }

  function renderPlaylist(id) {
    const p = playlists().find((x) => x.id === id);
    if (!p) return '<div class="empty">Плейлист не найден.</div>';
    const tracks = (p.trackIds || []).map(trackById).filter(Boolean);
    return (
      '<div class="section-head"><h2>' +
      escapeHtml(p.name) +
      '</h2><button class="linkish" id="renamePl" type="button">переименовать</button></div>' +
      (tracks.length ? '<div class="track-list">' + tracks.map((t) => trackRow(t)).join("") + "</div>" : '<div class="empty">В этом плейлисте пока тихо.</div>')
    );
  }

  function renderAdmin() {
    if (!isAdmin()) return '<div class="empty">Эта комната закрыта.</div>';
    const artists = allArtists();
    const tracks = allTracks();
    const artistOpts = artists.map((a) => '<option value="' + escapeHtml(a.id) + '">' + escapeHtml(a.name) + "</option>").join("");
    return (
      '<div class="section-head"><h2>Админ</h2></div>' +
      '<div class="admin-note">Демо-панель. Проверка — только на этом устройстве по Telegram ID. Настоящая защита будет на сервере (проверка initData). Треки и обложки, которые ты добавишь здесь, живут в браузере, а не в общем каталоге.</div>' +
      "<h3 style=\"margin:8px 0 10px;color:var(--gold-soft);letter-spacing:.08em;text-transform:uppercase;font-size:13px\">Артисты</h3>" +
      '<form id="artistForm">' +
        '<label class="field">Имя<input name="name" required maxlength="80" placeholder="Имя артиста" /></label>' +
        '<label class="field">О себе<textarea name="bio" rows="3" placeholder="Коротко о артисте"></textarea></label>' +
        '<label class="field">Аватар<input name="avatar" type="file" accept="image/*" /></label>' +
        '<button class="btn" type="submit">Сохранить артиста</button>' +
      "</form>" +
      '<div class="admin-list" id="artistAdminList">' +
        artists
          .map((a) => '<div class="row"><span>' + escapeHtml(a.name) + "</span></div>")
          .join("") +
      "</div>" +
      "<h3 style=\"margin:8px 0 10px;color:var(--gold-soft);letter-spacing:.08em;text-transform:uppercase;font-size:13px\">Новый трек</h3>" +
      '<form id="trackForm">' +
        '<label class="field">Название<input name="title" required maxlength="120" /></label>' +
        '<label class="field">Артист<select name="artistId" required>' + artistOpts + "</select></label>" +
        '<label class="field">Обложка<input name="cover" type="file" accept="image/*" /></label>' +
        '<label class="field">Аудио<input name="audio" type="file" accept="audio/*" required /></label>' +
        '<label class="field">Текст песни<textarea name="lyrics" placeholder="Текст…"></textarea></label>' +
        '<button class="btn" type="submit">Добавить трек</button>' +
      "</form>" +
      '<div class="admin-list">' +
        tracks
          .map((t) => '<div class="row"><span>' + escapeHtml(t.title) + " · " + escapeHtml(t.artistName || "") + "</span></div>")
          .join("") +
      "</div>"
    );
  }

  function plural(n, one, few, many) {
    const n10 = n % 10, n100 = n % 100;
    if (n10 === 1 && n100 !== 11) return one;
    if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return few;
    return many;
  }

  function render() {
    route = parseHash();
    if (route.name === "admin" && !isAdmin()) {
      go("/");
      return;
    }
    const map = {
      home: renderHome,
      artists: renderArtists,
      artist: () => renderArtist(route.params.id),
      favorites: renderFavorites,
      playlists: renderPlaylists,
      playlist: () => renderPlaylist(route.params.id),
      admin: renderAdmin,
    };
    const fn = map[route.name] || renderHome;
    view.innerHTML = fn();
    $("#adminTab").classList.toggle("hidden", !isAdmin());
    const tabRoute =
      route.name === "artist" ? "/artists" :
      route.name === "playlist" ? "/playlists" :
      route.name === "admin" ? "/admin" :
      route.name === "home" ? "/" :
      "/" + route.name;
    $$("#tabbar button").forEach((b) => b.classList.toggle("on", b.getAttribute("data-route") === tabRoute));
    const showBack = route.name !== "home";
    $("#navBack").classList.toggle("hidden", !showBack);
    view.scrollTop = 0;
    bindView();
    updatePlayerChrome();
    syncTgButtons();
  }

  function bindView() {
    view.onclick = async (e) => {
      const goBtn = e.target.closest("[data-go]");
      if (goBtn) {
        go(goBtn.getAttribute("data-go"));
        return;
      }
      const fav = e.target.closest("[data-fav]");
      if (fav) {
        e.stopPropagation();
        const on = toggleFav(fav.getAttribute("data-fav"));
        fav.classList.toggle("on", on);
        toast(on ? "В любимом" : "Убрано из любимого");
        if (route.name === "favorites") render();
        updatePlayerChrome();
        return;
      }
      const more = e.target.closest("[data-more]");
      if (more) {
        e.stopPropagation();
        openTrackMenu(more.getAttribute("data-more"));
        return;
      }
      const row = e.target.closest("[data-track]");
      if (row) {
        const t = trackById(row.getAttribute("data-track"));
        const ctx = contextQueue();
        await playTrack(t, ctx);
        openPlayer();
      }
    };
    const np = $("#newPlaylist");
    if (np) np.onclick = () => createPlaylist();
    const rn = $("#renamePl");
    if (rn) rn.onclick = () => renamePlaylist(route.params.id);
    const af = $("#artistForm");
    if (af) af.onsubmit = onSaveArtist;
    const tf = $("#trackForm");
    if (tf) tf.onsubmit = onSaveTrack;
  }

  function contextQueue() {
    if (route.name === "favorites") return favorites().map(trackById).filter(Boolean);
    if (route.name === "artist") return tracksOfArtist(route.params.id);
    if (route.name === "playlist") {
      const p = playlists().find((x) => x.id === route.params.id);
      return p ? (p.trackIds || []).map(trackById).filter(Boolean) : allTracks();
    }
    return allTracks();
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
    const t = trackById(id);
    if (!t) return;
    const pls = playlists();
    const items =
      '<button class="sheet-item" data-act="fav" type="button">' + (isFav(id) ? "Убрать из любимого" : "В любимое") + "</button>" +
      pls.map((p) => '<button class="sheet-item" data-act="add" data-pl="' + escapeHtml(p.id) + '" type="button">Добавить в «' + escapeHtml(p.name) + "»</button>").join("") +
      '<button class="sheet-item" data-act="newpl" type="button">＋ Новый плейлист с этим треком</button>' +
      (route.name === "playlist" ? '<button class="sheet-item" data-act="remove" type="button">Убрать из этого плейлиста</button>' : "");
    openSheet("<h3>" + escapeHtml(t.title) + "</h3>" + items);
    $("#sheetCard").onclick = (e) => {
      const b = e.target.closest("[data-act]");
      if (!b) return;
      const act = b.getAttribute("data-act");
      if (act === "fav") {
        const on = toggleFav(id);
        toast(on ? "В любимом" : "Убрано из любимого");
        closeSheet();
        render();
      } else if (act === "add") {
        addToPlaylist(b.getAttribute("data-pl"), id);
        closeSheet();
      } else if (act === "newpl") {
        closeSheet();
        createPlaylist(id);
      } else if (act === "remove") {
        removeFromPlaylist(route.params.id, id);
        closeSheet();
        render();
      }
    };
  }

  function createPlaylist(firstTrackId) {
    const name = prompt("Название плейлиста", "Мой плейлист");
    if (!name || !name.trim()) return;
    const list = playlists();
    const p = { id: uid("pl"), name: name.trim(), trackIds: firstTrackId ? [firstTrackId] : [], createdAt: Date.now() };
    list.unshift(p);
    savePlaylists(list);
    toast("Плейлист создан");
    go("#/playlist/" + encodeURIComponent(p.id));
  }
  function renamePlaylist(id) {
    const list = playlists();
    const p = list.find((x) => x.id === id);
    if (!p) return;
    const name = prompt("Новое имя", p.name);
    if (!name || !name.trim()) return;
    p.name = name.trim();
    savePlaylists(list);
    render();
  }
  function addToPlaylist(plId, trackId) {
    const list = playlists();
    const p = list.find((x) => x.id === plId);
    if (!p) return;
    p.trackIds = p.trackIds || [];
    if (!p.trackIds.includes(trackId)) p.trackIds.push(trackId);
    savePlaylists(list);
    toast("Добавлено в «" + p.name + "»");
  }
  function removeFromPlaylist(plId, trackId) {
    const list = playlists();
    const p = list.find((x) => x.id === plId);
    if (!p) return;
    p.trackIds = (p.trackIds || []).filter((x) => x !== trackId);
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
  async function fileToJpegBlob(file, size) {
    if (!file) return null;
    const s = size || 800;
    var src = file;
    var bmp = null;
    if (typeof createImageBitmap === "function") {
      try { bmp = await createImageBitmap(file); } catch (e) { bmp = null; }
    }
    if (!bmp) {
      var tmp = URL.createObjectURL(file);
      try { src = await loadImage(tmp); }
      finally { URL.revokeObjectURL(tmp); }
    } else {
      src = bmp;
    }
    const side = Math.min(src.width, src.height);
    const sx = (src.width - side) / 2;
    const sy = (src.height - side) / 2;
    const canvas = document.createElement("canvas");
    canvas.width = s;
    canvas.height = s;
    canvas.getContext("2d").drawImage(src, sx, sy, side, side, 0, 0, s, s);
    if (canvas.toBlob) {
      return await new Promise(function (res) { canvas.toBlob(function (b) { res(b); }, "image/jpeg", 0.86); });
    }
    var data = canvas.toDataURL("image/jpeg", 0.86);
    var bin = atob(data.split(",")[1]);
    var arr = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return new Blob([arr], { type: "image/jpeg" });
  }
  async function blobToObjectUrl(blob) {
    if (!blob) return "";
    return URL.createObjectURL(blob);
  }
  async function onSaveArtist(e) {
    e.preventDefault();
    const fd = new FormData(e.target);
    const name = String(fd.get("name") || "").trim();
    if (!name) return;
    const id = uid("ar");
    let avatar = "";
    const file = fd.get("avatar");
    if (file && file.size) {
      const blob = await fileToJpegBlob(file, 700);
      const key = "ava_" + id;
      await idbPut(key, blob);
      avatar = await blobToObjectUrl(blob);
      // store key so it can be reloaded
      const rec = { id, name, bio: String(fd.get("bio") || "").trim(), avatar, avatarIdb: key, banner: avatar, local: true };
      const list = loadJSON(LS.artists, []);
      list.push(rec);
      saveJSON(LS.artists, list);
    } else {
      const rec = { id, name, bio: String(fd.get("bio") || "").trim(), avatar: "covers/artist-lorin.jpg", banner: "covers/somnitelno-i-pust-wide.jpg", local: true };
      const list = loadJSON(LS.artists, []);
      list.push(rec);
      saveJSON(LS.artists, list);
    }
    toast("Артист сохранён");
    render();
  }
  async function onSaveTrack(e) {
    e.preventDefault();
    const fd = new FormData(e.target);
    const title = String(fd.get("title") || "").trim();
    const artistId = String(fd.get("artistId") || "");
    const art = artistById(artistId);
    if (!title || !art) return;
    const id = uid("tr");
    const rec = {
      id,
      title,
      artistId,
      artistName: art.name,
      featured: null,
      cover: art.avatar || "",
      coverWide: art.banner || "",
      audio: "",
      audioIdb: "aud_" + id,
      duration: 0,
      lyrics: String(fd.get("lyrics") || "").trim(),
      local: true,
    };
    const coverFile = fd.get("cover");
    if (coverFile && coverFile.size) {
      const blob = await fileToJpegBlob(coverFile, 800);
      const key = "cov_" + id;
      await idbPut(key, blob);
      rec.cover = await blobToObjectUrl(blob);
      rec.coverWide = rec.cover;
      rec.coverIdb = key;
    }
    const audioFile = fd.get("audio");
    if (!audioFile || !audioFile.size) {
      toast("Нужен аудиофайл");
      return;
    }
    await idbPut(rec.audioIdb, audioFile);
    try {
      const tmp = URL.createObjectURL(audioFile);
      const dur = await new Promise((resolve) => {
        const a = new Audio();
        a.preload = "metadata";
        a.src = tmp;
        a.onloadedmetadata = () => {
          const d = a.duration;
          URL.revokeObjectURL(tmp);
          resolve(isFinite(d) ? Math.round(d) : 0);
        };
        a.onerror = () => {
          URL.revokeObjectURL(tmp);
          resolve(0);
        };
      });
      rec.duration = dur;
    } catch (e) {}
    const list = loadJSON(LS.tracks, []);
    list.unshift(rec);
    saveJSON(LS.tracks, list);
    toast("Трек добавлен");
    render();
  }

  async function hydrateLocalMedia() {
    const artists = loadJSON(LS.artists, []);
    let changedA = false;
    for (const a of artists) {
      if (a.avatarIdb) {
        const b = await idbGet(a.avatarIdb);
        if (b) {
          a.avatar = URL.createObjectURL(b);
          a.banner = a.banner && !a.banner.startsWith("covers/") ? a.avatar : a.avatar;
          changedA = true;
        }
      }
    }
    if (changedA) saveJSON(LS.artists, artists);
    const tracks = loadJSON(LS.tracks, []);
    let changedT = false;
    for (const t of tracks) {
      if (t.coverIdb) {
        const b = await idbGet(t.coverIdb);
        if (b) {
          t.cover = URL.createObjectURL(b);
          t.coverWide = t.cover;
          changedT = true;
        }
      }
    }
    if (changedT) saveJSON(LS.tracks, tracks);
  }

  /* ---------- events ---------- */
  function on(id, ev, fn) {
    var el = typeof id === "string" ? $(id) : id;
    if (!el) return;
    el.addEventListener(ev, fn);
  }
  function bindGlobal() {
    on("#shareBtn", "click", shareBot);
    $("#fpShare").onclick = shareBot;
    $("#brandHome").onclick = () => go("#/");
    $("#navBack").onclick = onBack;
    $("#miniPlayer").onclick = (e) => {
      if (e.target.closest("#miniPlay")) {
        e.stopPropagation();
        togglePlay();
        return;
      }
      openPlayer();
    };
    $("#fpClose").onclick = closePlayer;
    $("#fpPlay").onclick = togglePlay;
    $("#fpPrev").onclick = () => skip(-1);
    $("#fpNext").onclick = () => skip(1);
    $("#fpHeart").onclick = () => {
      if (!current) return;
      const on = toggleFav(current.id);
      $("#fpHeart").classList.toggle("on", on);
      toast(on ? "В любимом" : "Убрано из любимого");
      if (route.name === "favorites") render();
    };
    $("#fpAdd").onclick = () => {
      if (current) openTrackMenu(current.id);
    };
    $("#fpArtist").onclick = () => {
      if (!current) return;
      closePlayer();
      go("#/artist/" + encodeURIComponent(current.artistId));
    };
    $("#lyricsToggle").onclick = () => {
      lyricsOpen = !lyricsOpen;
      $("#lyrics").classList.toggle("hidden", !lyricsOpen);
    };
    $("#sheetBackdrop").onclick = closeSheet;
    $$("#tabbar button").forEach((b) => {
      b.onclick = () => go("#" + b.getAttribute("data-route"));
    });

    seekEl.addEventListener("input", () => {
      seekEl._dragging = true;
      const d = audio.duration || 0;
      const p = Number(seekEl.value) / 1000;
      seekEl.style.setProperty("--p", p * 100 + "%");
      $("#tCur").textContent = fmtTime(d * p);
    });
    const commitSeek = () => {
      const d = audio.duration || 0;
      audio.currentTime = d * (Number(seekEl.value) / 1000);
      seekEl._dragging = false;
    };
    seekEl.addEventListener("change", commitSeek);
    seekEl.addEventListener("pointerup", commitSeek);

    audio.addEventListener("timeupdate", onTime);
    audio.addEventListener("loadedmetadata", onTime);
    audio.addEventListener("play", updatePlayerChrome);
    audio.addEventListener("pause", updatePlayerChrome);
    audio.addEventListener("ended", () => skip(1));

    document.addEventListener("contextmenu", (e) => e.preventDefault());
    document.addEventListener("dragstart", (e) => e.preventDefault());
    document.addEventListener("keydown", (e) => {
      const tag = (e.target && e.target.tagName) || "";
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.code === "Space") {
        e.preventDefault();
        togglePlay();
      } else if (e.code === "ArrowRight") {
        audio.currentTime = Math.min((audio.duration || 0), audio.currentTime + 5);
      } else if (e.code === "ArrowLeft") {
        audio.currentTime = Math.max(0, audio.currentTime - 5);
      }
    });
    window.addEventListener("hashchange", render);
  }

  async function boot() {
    try { initTelegram(); } catch (e) { showError("Telegram init: " + (e && e.message ? e.message : e)); }
    try { bindGlobal(); } catch (e) { showError("UI: " + (e && e.message ? e.message : e)); }
    try {
      if (window.MG_CATALOG && window.MG_CATALOG.tracks) {
        catalog = window.MG_CATALOG;
      } else {
        const res = await fetch(assetUrl("data/catalog.json") + "?v=20261201c");
        catalog = await res.json();
      }
    } catch (e) {
      showError("Каталог: " + (e && e.message ? e.message : e));
      catalog = { artists: [], tracks: [] };
    }
    try { render(); } catch (e) { showError("Render: " + (e && e.message ? e.message : e)); }
    hydrateLocalMedia()
      .then(function () { try { render(); } catch (e) {} })
      .catch(function (e) { /* local media is optional */ });
  }

  try {
    var bootPromise = boot();
    if (bootPromise && bootPromise.catch) bootPromise.catch(function (e) {
      showError("Boot: " + (e && e.message ? e.message : e));
    });
  } catch (e) {
    showError("Boot: " + (e && e.message ? e.message : e));
  }
})();
