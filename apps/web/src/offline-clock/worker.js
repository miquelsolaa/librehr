const worker = globalThis;
const { Request, Response, URL, fetch } = worker;
// Served by app/offline-clock-sw.js/route.ts, which replaces the placeholder
// with a fingerprint of this file and every asset below. Assets are answered
// cache-first, so the version is what delivers a changed offline clock: a
// new version installs into a new cache and the old ones are deleted.
const CACHE_PREFIX = "librehr-offline-clock-";
const CACHE = CACHE_PREFIX + "__OFFLINE_CLOCK_VERSION__";
const languages = ["ca", "es", "en"];
const screen = (language) => `/offline-clock/screen/${language}.html`;
const assets = [
  "/offline-clock/client.js",
  "/offline-clock/storage.js",
  "/offline-clock/style.css",
  ...languages.map(screen),
];

worker.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await worker.caches.open(CACHE);
      await cache.addAll(
        assets.map(
          (path) =>
            new Request(new URL(path, worker.location.origin), {
              credentials: "omit",
              cache: "reload",
              redirect: "error",
            }),
        ),
      );
      await worker.skipWaiting();
    })(),
  );
});

worker.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await worker.caches.keys();
      await Promise.all(
        names
          .filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE)
          .map((name) => worker.caches.delete(name)),
      );
      await worker.clients.claim();
    })(),
  );
});

worker.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== worker.location.origin || url.search) return;

  if (request.mode === "navigate") {
    // Limit the fallback to application launch and clock entry points.
    const launch = /^\/(ca|es|en)(?:\/(?:home|time))?\/?$/.exec(url.pathname);
    if (!launch && url.pathname !== "/") return;
    event.respondWith(
      (async () => {
        try {
          const response = await fetch(request);
          if (![502, 503, 504].includes(response.status)) return response;
        } catch {
          // A network failure also falls back to the public clock.
        }
        const cache = await worker.caches.open(CACHE);
        return (
          (await cache.match(screen(launch?.[1] ?? "ca"))) ?? Response.error()
        );
      })(),
    );
  } else if (assets.includes(url.pathname)) {
    event.respondWith(
      (async () => {
        const cache = await worker.caches.open(CACHE);
        return (await cache.match(url.pathname)) ?? fetch(request);
      })(),
    );
  }
});
