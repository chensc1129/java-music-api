const APP_CACHE = "java-music-app-66228622dc67";
const DATA_CACHE = "java-music-data-v1";
const SAMPLE_CACHE = "java-music-samples-v1";

const APP_SHELL_URLS = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./manifest.webmanifest",
  "./keepalive.mp3",
  "./sdk/music-api.js",
  "./sdk/piano-player.js",
  "./sdk/player/constants.js",
  "./sdk/player/dsp.js",
  "./sdk/player/pcm-worker.js",
  "./sdk/player/synthesizer.js",
  "./sdk/player/music-player.js",
  "./icons/icon-180.png",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png",
];

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(APP_CACHE).then((cache) =>
      Promise.allSettled(
        APP_SHELL_URLS.map((url) =>
          cache.add(new Request(url, { cache: "reload" }))
        )
      )
    )
  );
});

self.addEventListener("activate", (event) => {
  const validCaches = new Set([APP_CACHE, DATA_CACHE, SAMPLE_CACHE]);
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.map((key) => (validCaches.has(key) ? null : caches.delete(key)))
        )
      )
      .then(() => self.clients.claim())
  );
});

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) return cached;

  const response = await fetch(request);
  if (response && (response.ok || response.type === "opaque")) {
    cache.put(request, response.clone()).catch(() => {});
  }
  return response;
}

async function networkFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    const response = await fetch(request);
    if (response && response.ok) {
      cache.put(request, response.clone()).catch(() => {});
    }
    return response;
  } catch (err) {
    const cached = await cache.match(request);
    if (cached) return cached;
    if (request.mode === "navigate") {
      const shell = await cache.match("./index.html");
      if (shell) return shell;
    }
    throw err;
  }
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.hostname === "purge.jsdelivr.net") return;

  // Yamaha C5 鋼琴取樣走 Cache-First（30 組 MP3 永久快取，節省手機流量）
  if (
    url.hostname === "tonejs.github.io" &&
    url.pathname.includes("/audio/salamander/")
  ) {
    event.respondWith(cacheFirst(request, SAMPLE_CACHE));
    return;
  }

  if (url.origin === self.location.origin) {
    if (url.pathname.endsWith("/keepalive.mp3")) {
      event.respondWith(cacheFirst(request, APP_CACHE));
      return;
    }

    if (url.pathname.includes("/icons/")) {
      event.respondWith(cacheFirst(request, APP_CACHE));
      return;
    }

    // 曲庫資料（JSON API 與完整壓縮檔 songs_java.bin.gz）獨立存入 DATA_CACHE
    if (
      url.pathname.includes("/api/v1/") ||
      url.pathname.endsWith("/songs_java.bin.gz")
    ) {
      event.respondWith(networkFirst(request, DATA_CACHE));
      return;
    }

    // App Shell（主頁、樣式、腳本、SDK、Manifest）走 Network-First，斷網回退本地快取
    if (
      request.mode === "navigate" ||
      url.pathname.endsWith("/") ||
      url.pathname.endsWith("/index.html") ||
      url.pathname.endsWith("/styles.css") ||
      url.pathname.endsWith("/app.js") ||
      url.pathname.endsWith("/manifest.webmanifest") ||
      url.pathname.includes("/sdk/")
    ) {
      event.respondWith(networkFirst(request, APP_CACHE));
    }
  }
});