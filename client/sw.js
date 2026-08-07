// JARVIS service worker (Phase 24) — offline-capable app shell.
// vendor/fonts/assets: cache-first (immutable, versioned by CACHE bump).
// app code: network-first so development and updates stay fresh.
const CACHE = "jarvis-v3"; // v3: ironman.glb replaced with 2.2M-tri Mark 85 (old model -> ironman_action.glb)
const PRECACHE = [
  "/", "/manifest.webmanifest",
  "/vendor/three/three.module.js",
  "/vendor/mediapipe/tasks-vision/vision_bundle.mjs",
  "/assets/fonts/Orbitron-700.woff2",
  "/assets/fonts/Rajdhani-400.woff2",
  "/assets/fonts/ShareTechMono-400.woff2",
  "/assets/icon.svg",
];

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.pathname.startsWith("/ws") || url.pathname.startsWith("/api")) return;

  // The custom-model manifest is editable content, not an immutable asset:
  // it must go network-first or a dropped-in .glb would never be discovered.
  const immutable =
    /^\/(vendor|assets)\//.test(url.pathname) &&
    url.pathname !== "/assets/models/custom/index.json";
  if (immutable) {
    e.respondWith(
      caches.match(e.request).then(
        (hit) => hit || fetch(e.request).then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
          return res;
        })
      )
    );
  } else {
    e.respondWith(
      fetch(e.request)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
          return res;
        })
        .catch(() => caches.match(e.request))
    );
  }
});
