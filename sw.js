/**
 * sw.js
 * Service Worker de Atril Digital PWA
 * - Caché versionado con limpieza automática de versiones previas
 * - Estrategia Network-First para .html, .css, .js y /modules/ (garantiza código fresco con fallback offline)
 * - Estrategia Cache-First con actualización en segundo plano para íconos, fuentes y recursos estáticos.
 */

const CACHE_VERSION = 'atril-digital-v2.0.0';
const STATIC_CACHE = `${CACHE_VERSION}-static`;
const RUNTIME_CACHE = `${CACHE_VERSION}-runtime`;

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

const APP_SHELL = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './score-reader.js',
  './modules/music-theory.js',
  './modules/file-readers.js',
  './modules/ocr-engine.js',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(STATIC_CACHE).then((cache) => cache.addAll(APP_SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== STATIC_CACHE && key !== RUNTIME_CACHE)
          .map((oldKey) => caches.delete(oldKey))
      )
    ).then(() => self.clients.claim())
  );
});

function isNetworkFirstAsset(url) {
  const path = url.pathname.toLowerCase();
  if (path === '/' || path.endsWith('/')) return true;
  if (path.includes('/modules/')) return true;
  if (path.endsWith('.html') || path.endsWith('.css') || path.endsWith('.js') || path.endsWith('.webmanifest')) {
    return true;
  }
  return false;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;

  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Nunca cachear llamadas a Cloudflare Pages Functions (/api/*) ni endpoints de Supabase
  if (url.pathname.startsWith('/api/') || url.hostname.includes('supabase.co') || url.hostname.includes('googleapis.com')) {
    return;
  }

  // Estrategia Network-First obligatoria para código de aplicación (.js, /modules/, .css, .html)
  if (url.origin === self.location.origin && isNetworkFirstAsset(url)) {
    event.respondWith(
      fetch(request)
        .then((networkResp) => {
          if (networkResp && networkResp.ok) {
            const copy = networkResp.clone();
            caches.open(STATIC_CACHE).then((cache) => cache.put(request, copy));
          }
          return networkResp;
        })
        .catch(async () => {
          const cached = await caches.match(request);
          if (cached) return cached;
          if (request.mode === 'navigate') {
            return caches.match('./index.html');
          }
          throw new Error('Recurso no disponible sin conexión');
        })
    );
    return;
  }

  // Cache-First con guardado dinámico para íconos, imágenes y librerías auxiliares
  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request)
        .then((resp) => {
          if (resp && (resp.ok || resp.type === 'opaque')) {
            const copy = resp.clone();
            caches.open(RUNTIME_CACHE).then((cache) => cache.put(request, copy));
          }
          return resp;
        })
        .catch(() => cached);
    })
  );
});
