// Offline cache for the app shell. Plan data is never fetched over the network:
// it lives in the phone's local storage only.
// The build (vite.config.ts) puts its hash and the list of hashed files in place of the two markers below.
// All of them are cached on install: the app must open offline right after an update, even if
// the phone never opened the new version online (before, the JS was cached only on first use
// and could be lost with the old cache, leaving the app on the splash).
const BUILD = '__BUILD__';
const ASSETS = [/*__ASSETS__*/];
const CACHE = 'reefer-check-' + BUILD;
const SHELL = ['./', './index.html', './manifest.webmanifest', './icon-192.png', './icon-512.png', './splash.webp', './splash-glow.webp'];

self.addEventListener('install', event => {
  // cache: 'reload' skips the HTTP cache, so an old index.html cannot pair with new files
  event.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.concat(ASSETS).map(u => new Request(u, { cache: 'reload' })))));
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE && k !== 'reefer-shared').map(k => caches.delete(k))))
  );
  self.clients.claim();
});

self.addEventListener('fetch', event => {
  const req = event.request;
  const url = new URL(req.url);

  // Android Share > Reefer Check (manifest share_target): park the files, open the app; the Plan tab takes them
  if (req.method === 'POST' && url.origin === self.location.origin && url.pathname.endsWith('/share-target')) {
    event.respondWith((async () => {
      try {
        const form = await req.formData();
        const cache = await caches.open('reefer-shared');
        let i = 0;
        for (const f of form.getAll('file')) {
          if (typeof f === 'string') continue;
          await cache.put(new Request(`./shared/${Date.now()}-${i++}`), new Response(f, {
            headers: { 'Content-Type': f.type || 'application/octet-stream', 'X-File-Name': encodeURIComponent(f.name || 'shared-file') },
          }));
        }
      } catch (e) { /* the app says nothing was received */ }
      return Response.redirect(new URL('./?shared=1', self.registration.scope).href, 303);
    })());
    return;
  }

  if (req.method !== 'GET' || url.origin !== self.location.origin) return;

  if (req.mode === 'navigate') {
    // network first so a new version is picked up when online; cached page offline or when the network is slow
    // (weak signal on deck: a hanging fetch kept the app on the system splash)
    const net = fetch(req).then(res => {
      if (res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put('./index.html', copy));
      }
      return res;
    });
    event.waitUntil(net.catch(() => {}));
    event.respondWith((async () => {
      const cached = await caches.match('./index.html', { ignoreVary: true });
      if (!cached) return net;
      const slow = new Promise(resolve => setTimeout(() => resolve(cached), 2000));
      return Promise.race([net.catch(() => cached), slow]);
    })());
    return;
  }

  // hashed assets: cache first (ignoreVary: a 'Vary: Origin' header must not hide a cached file)
  event.respondWith(
    caches.match(req, { ignoreVary: true }).then(hit => hit || fetch(req).then(res => {
      if (res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put(req, copy));
      }
      return res;
    }))
  );
});
