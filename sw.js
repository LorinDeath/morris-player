/* MorrisGrad player service worker. App shell + audio cache. */
var VERSION = "202612011443a";
var SHELL = "mg-shell-" + VERSION;
var AUDIO = "mg-audio-v1";

var SHELL_URLS = [
  "./",
  "./index.html",
  "./css/style.css?v=" + VERSION,
  "./css/fonts.css?v=" + VERSION,
  "./js/app.js?v=" + VERSION,
  "./js/catalog.js?v=" + VERSION,
  "./assets/favicon.svg",
  "./assets/bg-dome.jpg",
  "./assets/bg-hall.jpg"
];

self.addEventListener("install", function (event) {
  event.waitUntil(
    caches.open(SHELL).then(function (cache) {
      return cache.addAll(SHELL_URLS).catch(function () {
        // some shell assets may fail; still install
        return null;
      });
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        if (k !== SHELL && k !== AUDIO && k.indexOf("mg-") === 0) return caches.delete(k);
        return null;
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

function isAudioRequest(url) {
  return /\/audio\/|\.(mp3|m4a|ogg|wav|aac)(\?|$)/i.test(url.pathname);
}

self.addEventListener("fetch", function (event) {
  var req = event.request;
  if (req.method !== "GET") return;
  var url;
  try { url = new URL(req.url); } catch (e) { return; }
  if (url.origin !== self.location.origin) return;

  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req).then(function (res) {
        var copy = res.clone();
        caches.open(SHELL).then(function (c) { c.put("./index.html", copy); });
        return res;
      }).catch(function () {
        return caches.match("./index.html").then(function (hit) {
          return hit || caches.match("./");
        });
      })
    );
    return;
  }

  if (isAudioRequest(url)) {
    event.respondWith(
      caches.open(AUDIO).then(function (cache) {
        return cache.match(req).then(function (hit) {
          if (hit) return hit;
          return cache.match(url.pathname).then(function (hit2) {
            if (hit2) return hit2;
            return fetch(req);
          });
        });
      })
    );
    return;
  }

  event.respondWith(
    caches.match(req).then(function (hit) {
      if (hit) return hit;
      return fetch(req).then(function (res) {
        return res;
      }).catch(function () {
        return hit || Promise.reject("offline");
      });
    })
  );
});
