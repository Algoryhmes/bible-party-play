/* eslint-disable */
/**
 * Offline support — built for a trip with unreliable/expensive data.
 *
 * TWO CACHES, TWO POLICIES:
 *  - APP SHELL (html/js/css): precached on install and served cache-first, so
 *    the game boots with no network at all.
 *  - ART (public/art/*.jpg, ~157 MB all told): NEVER precached — that would be
 *    a ruinous first load on a phone. Instead each plate is cached the first
 *    time it is actually viewed, so the cards you've seen stay available
 *    offline and the ones you haven't cost nothing.
 *
 * Bump CACHE_VERSION to retire old caches on the next visit.
 */
const CACHE_VERSION = 'bible-party-v1';
const SHELL_CACHE = `${CACHE_VERSION}-shell`;
const ART_CACHE = `${CACHE_VERSION}-art`;

// Resolved relative to the SW's own scope, so any host sub-path works.
const SHELL_URLS = ['./', './index.html', './manifest.webmanifest'];

/**
 * The bundles are content-hashed, so their names aren't known here. Read
 * index.html and pull the script/style URLs out of it — otherwise the FIRST
 * visit caches only the shell (the page fetched its JS before this worker
 * installed) and a plane-mode boot would fail until the second visit.
 */
async function precacheBundles(cache) {
  try {
    const res = await fetch('./index.html', { cache: 'reload' });
    if (!res || !res.ok) return;
    const html = await res.text();
    const urls = new Set();
    for (const m of html.matchAll(/<script[^>]+src="([^"]+)"/g)) urls.add(m[1]);
    for (const m of html.matchAll(
      /<link[^>]+rel="(?:stylesheet|modulepreload)"[^>]+href="([^"]+)"/g,
    ))
      urls.add(m[1]);
    await Promise.all([...urls].map((u) => cache.add(u).catch(() => undefined)));
  } catch {
    // best effort — offline is a bonus, never a blocker
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then(async (cache) => {
        await cache.addAll(SHELL_URLS).catch(() => undefined);
        await precacheBundles(cache);
      })
      .catch(() => undefined) // a failed precache must not block activation
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => !k.startsWith(CACHE_VERSION)).map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  // Only handle our own origin; never intercept third parties.
  if (url.origin !== self.location.origin) return;

  // AUDIO IS LEFT ALONE, deliberately. A media element streams with Range
  // requests and the server answers 206 Partial Content — and the Cache API
  // THROWS a TypeError if you hand cache.put() a 206. Intercepting the
  // soundtrack here would spew failed writes for no gain, so let the browser's
  // ordinary HTTP cache handle it (which also serves it back when offline).
  if (/\.(mp3|ogg|m4a|wav)$/i.test(url.pathname) || request.headers.has('range')) return;

  const isArt = /\/art\/.*\.(jpg|jpeg|png)$/i.test(url.pathname);

  if (isArt) {
    // Art: cache-first, then fetch and remember it for next time (offline).
    event.respondWith(
      caches.match(request).then(
        (hit) =>
          hit ||
          fetch(request)
            .then((response) => {
              if (response && response.ok) {
                const copy = response.clone();
                caches.open(ART_CACHE).then((cache) => cache.put(request, copy));
              }
              return response;
            })
            // Offline and never seen: let the game's procedural fallback run.
            .catch(() => Response.error()),
      ),
    );
    return;
  }

  // Everything else (shell + bundles): cache-first with a network refresh, so
  // a plane-mode boot works and a connected boot still picks up new builds.
  event.respondWith(
    caches.match(request).then((hit) => {
      const network = fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(SHELL_CACHE).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => hit);
      return hit || network;
    }),
  );
});
