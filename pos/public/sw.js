// TuTrago POS service worker: deja la app usable sin Internet una vez cargada.
const CACHE = 'tutrago-pos-v1';
self.addEventListener('install', (e) => {
  // precache del shell + los assets con hash que referencia index.html
  e.waitUntil(
    (async () => {
      const c = await caches.open(CACHE);
      const res = await fetch('/index.html', { cache: 'no-store' });
      const html = await res.clone().text();
      await c.put('/index.html', res);
      const assets = [...html.matchAll(/(?:src|href)="(\/[^"]+)"/g)].map((m) => m[1]);
      await c.addAll([...new Set(['/manifest.webmanifest', '/icon.svg', ...assets])]);
    })()
  );
  self.skipWaiting();
});
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())
  );
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (req.mode === 'navigate') {
    // red primero (para tomar actualizaciones), cache si no hay red
    e.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put('/index.html', copy));
          return res;
        })
        .catch(() => caches.match('/index.html'))
    );
    return;
  }
  // assets con hash: cache primero
  e.respondWith(
    caches.match(req).then(
      (hit) =>
        hit ||
        fetch(req).then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy));
          }
          return res;
        })
    )
  );
});
