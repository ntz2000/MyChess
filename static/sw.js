const cacheName = "quiet-chess-v1.2.0";
const shell = [
  "/", "/static/style.css?v=1.2.0", "/static/app.js?v=1.2.0", "/static/engine.js?v=1.2.0", "/static/board-motion.js?v=1.2.0",
  "/static/board-extras.js?v=1.2.0", "/static/editor.js", "/static/training.js?v=1.2.0", "/static/random-id.js", "/static/vendor/chess.js",
  "/static/manifest.webmanifest", "/static/icon-192.png", "/static/icon-512.png",
  ...[..."wb"].flatMap(side => [..."kqrbnp"].map(piece => "/static/pieces/" + side + piece + ".svg")),
];
const offline = [
  ...shell,
  ...["index", "endgames", "mate1", "mate2", "mate3"].map(name => "/static/data/" + name + ".json"),
  "/static/stockfish/stockfish-17.1-lite-single-03e3232.js",
  "/static/stockfish/stockfish-17.1-lite-single-03e3232.wasm",
];
const known = new Set(offline);
const fresh = request => fetch(request, { cache: "no-cache" });

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await cache.addAll(offline.map(path => new Request(path, { cache: "reload" })));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith("quiet-chess-") && key !== cacheName).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || event.request.method !== "GET" || url.pathname.startsWith("/api/")) return;
  const asset = url.pathname + url.search;
  if (event.request.mode === "navigate") {
    event.respondWith((async () => {
      try {
        const response = await fresh(event.request);
        if (response.ok) return response;
      } catch { /* Serve the installed app offline. */ }
      return (await (await caches.open(cacheName)).match("/")) || Response.error();
    })());
  } else if (known.has(asset)) {
    event.respondWith((async () => {
      const cache = await caches.open(cacheName);
      if (!shell.includes(asset)) {
        return (await cache.match(asset)) || fresh(event.request);
      }
      try {
        const response = await fresh(event.request);
        if (response.ok) return response;
      } catch { /* Serve the installed app offline. */ }
      return (await cache.match(asset)) || Response.error();
    })());
  }
});
