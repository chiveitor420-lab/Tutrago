// TuTrago POS service worker: deja la app usable sin Internet una vez cargada.
const CACHE = 'tutrago-pos-v4';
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
  // la API siempre va a la red (datos vivos: pagos, pedidos, panel)
  if (url.pathname.startsWith('/api/')) return;
  if (req.mode === 'navigate') {
    // red primero con 3 s de tope (señal mala de festival): si no, la copia guardada
    e.respondWith(
      (async () => {
        const cached = () => caches.match('/index.html');
        try {
          const res = await Promise.race([fetch(req), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 3000))]);
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put('/index.html', copy));
            return res;
          }
          return (await cached()) || res;
        } catch {
          return (await cached()) || Response.error();
        }
      })()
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
