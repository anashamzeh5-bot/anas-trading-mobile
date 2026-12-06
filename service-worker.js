// ANAS Trading PWA - app-shell cache.
// Live data (feed, commands, ledger) always goes to the network -
// never cache those, or the app could show stale prices/positions.
//
// Strategy: network-first for the app shell itself, falling back to the
// cached copy only when offline. This is what makes app.js/index.html/
// styles.css updates show up right away on reload instead of waiting for
// the browser's own (unreliable, sometimes hours-later) service-worker
// update check. Bump CACHE_NAME any time you want to force every phone
// to drop its old cache immediately (this bump, v1 -> v2, does that now).

const CACHE_NAME = 'anas-trading-shell-v2';
const SHELL_FILES = [
  './index.html',
  './styles.css',
  './app.js',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_FILES)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((names) =>
      Promise.all(names.filter((n) => n !== CACHE_NAME).map((n) => caches.delete(n)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  // Only handle the app shell itself, and only same-origin GETs.
  // Everything else (the relay, any API) always goes straight to the network
  // and is never touched here.
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;

  event.respondWith(
    fetch(event.request)
      .then((fresh) => {
        caches.open(CACHE_NAME).then((cache) => cache.put(event.request, fresh.clone()));
        return fresh;
      })
      .catch(() => caches.match(event.request))
  );
});
