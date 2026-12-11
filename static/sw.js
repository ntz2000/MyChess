const cacheName = "quiet-chess-v1";
const core = ["/", "/static/style.css", "/static/app.js", "/static/engine.js",
  "/static/vendor/chess.js", "/static/vendor/pieces.woff", "/static/manifest.webmanifest",
  "/static/icon-192.png", "/static/icon-512.png"];
const engine = ["/static/stockfish/stockfish-17.1-lite-single-03e3232.js",
  "/static/stockfish/stockfish-17.1-lite-single-03e3232.wasm"];
self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await cache.addAll([...core, ...engine]);
    await self.skipWaiting();
  })());
});
self.addEventListener("activate", event => {
  event.waitUntil(Promise.all([
    self.clients.claim(),
    caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith("quiet-chess-") && key !== cacheName)
      .map(key => caches.delete(key)))),
  ]));
});
self.addEventListener("fetch", event => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || event.request.method !== "GET") return;
  if (event.request.mode === "navigate") {
    event.respondWith(fetch(event.request).catch(async () => (await caches.match("/")) || Response.error()));
  } else if (engine.includes(url.pathname)) {
    event.respondWith(caches.open(cacheName).then(async cache => (await cache.match(url.pathname)) || fetch(event.request)));
  } else if (core.includes(url.pathname)) {
    event.respondWith((async () => {
      const cache = await caches.open(cacheName);
      try {
        const response = await fetch(event.request);
        if (response.ok) await cache.put(url.pathname, response.clone());
        return response;
      } catch {
        return (await cache.match(url.pathname)) || Response.error();
      }
    })());
  }
});
