/* Service worker: офлайн-кэш приложения и обновление по сети. */
const CACHE_NAME = 'circuit-pwa-v7';
const IMAGE_CACHE = 'circuit-images-v1';
const IMAGE_CACHE_LIMIT = 120;

const APP_SHELL = [
  './',
  './index.html',
  './styles.css?v=7',
  './app.js?v=7',
  './plan.js?v=7',
  './exercise-details.js?v=7',
  './manifest.webmanifest',
  './icons/favicon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/maskable-512.png',
  './icons/apple-touch-icon.png',
  './illustrations/burpee-1.svg',
  './illustrations/burpee-2.svg',
  './illustrations/jumping-jack-1.svg',
  './illustrations/jumping-jack-2.svg',
  './illustrations/shadow-box-1.svg',
  './illustrations/shadow-box-2.svg',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('circuit-pwa-') && key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

function trimImageCache(cache) {
  return cache.keys().then((keys) => {
    if (keys.length <= IMAGE_CACHE_LIMIT) return;
    return Promise.all(keys.slice(0, keys.length - IMAGE_CACHE_LIMIT).map((key) => cache.delete(key)));
  });
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  /* Фотографии упражнений: кэшируем по мере просмотра. */
  if (url.hostname === 'raw.githubusercontent.com' && request.destination === 'image') {
    event.respondWith(
      caches.open(IMAGE_CACHE).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) return cached;

        const response = await fetch(request);
        if (response.ok || response.type === 'opaque') {
          cache.put(request, response.clone()).then(() => trimImageCache(cache));
        }
        return response;
      }).catch(() => caches.match(request))
    );
    return;
  }

  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request, { cache: 'no-store' })
        .then((response) => {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put('./index.html', copy));
          return response;
        })
        .catch(() => caches.match('./index.html'))
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        }
        return response;
      });
    })
  );
});
