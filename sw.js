// Service worker: guarda la app en el iPad para abrirla sin conexión.
// Solo se registra en la versión publicada (https), no en el Mac.
// Estrategia: primero la red (así siempre llega la última versión) y, si no
// hay conexión, la copia guardada. Los vídeos no pasan por aquí: se abren
// desde Archivos (blob:), no desde la web.
const CACHE = 'vp-v12';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      // cache: 'no-cache' = preguntar siempre al servidor si hay versión nueva. Sin esto, el
      // navegador puede dar un fichero viejo (GitHub dice «guárdalo 10 min») junto a otros
      // nuevos, y la app se rompe a medias tras publicar.
      const res = await fetch(req, { cache: 'no-cache' });
      if (res.ok && res.status === 200) cache.put(req, res.clone());
      return res;
    } catch (err) {
      const hit = await cache.match(req, { ignoreSearch: true });
      if (hit) return hit;
      throw err;
    }
  })());
});
