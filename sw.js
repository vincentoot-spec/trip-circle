const CACHE_NAME = 'tripcircle-shell-v3-20261229a';
const PRECACHE_URLS = [
  './',
  './index.html',
  './manifest.json',
  './src/icon.svg',
  './src/styles.css?v=20261229a',
  './src/app.mjs?v=20261229a',
  './src/apiClient.mjs?v=20261229a',
  './src/securityUtils.mjs?v=20261229a',
  './src/tripScheduler.mjs?v=20261229a',
  './src/expenseSplitter.mjs?v=20261229a',
  './src/tripTools.mjs?v=20261229a',
  './src/spotImageFinder.mjs?v=20261229a',
  './src/smartClassifier.mjs?v=20261229a',
  './src/itineraryImporter.mjs?v=20261229a',
  './src/fileImporter.mjs?v=20261229a',
  './src/extensions.mjs?v=20261229a',
  './src/retentionTools.mjs?v=20261229a',
  './src/memoryCardCanvas.mjs?v=20261229a',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => Promise.allSettled(PRECACHE_URLS.map((u) => cache.add(u))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // Never cache Apps Script API requests or private credentials
  if (url.hostname === 'script.google.com' || url.hostname.endsWith('.googleusercontent.com')) return;

  event.respondWith(
    fetch(req)
      .then((resp) => {
        const isTrainedData = url.pathname.endsWith('.traineddata.gz') || url.pathname.endsWith('.traineddata');
        const isCacheableHost = (
          url.origin === self.location.origin
          || url.hostname === 'unpkg.com'
          || url.hostname === 'cdn.jsdelivr.net'
          || url.hostname.endsWith('googleapis.com')
        );
        if (resp && resp.ok && isCacheableHost && !isTrainedData) {
          const clone = resp.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)).catch(() => {});
        }
        return resp;
      })
      .catch(async () => {
        const cached = (await caches.match(req)) || (await caches.match(req, { ignoreSearch: true }));
        if (cached) return cached;
        if (req.mode === 'navigate') {
          const shell = await caches.match('./index.html', { ignoreSearch: true });
          if (shell) return shell;
        }
        return new Response('目前處於離線狀態且此資源尚未快取。', {
          status: 503,
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        });
      }),
  );
});
