// Offline shell: the data is a bundle, so a cached build means a working app
// with no signal. Network first on navigations, cache as the fallback.
const CACHE = 'kslaw-v4'
const KEEP = [
  './',
  './index.html',
  './manifest.webmanifest',
  // Smart Lookup deterministic search assets are small and precached so
  // keyword, citation, fuzzy and synonym search works offline right after the
  // first visit. No model files exist.
  './smart-index.json',
  './smart/worker.mjs',
  './smart/engine.mjs',
  './smart/lexicon.mjs',
]

self.addEventListener('install', (event) => {
  self.skipWaiting()
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(KEEP)).catch(() => undefined))
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting()
})

self.addEventListener('fetch', (event) => {
  const req = event.request
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone()
          caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => undefined)
        }
        return res
      })
      .catch(async () => {
        const hit = await caches.match(req)
        if (hit) return hit
        // Only navigations fall back to the app shell. Data and worker
        // requests get a network error so callers can fall back cleanly
        // instead of trying to parse HTML as JSON or JavaScript.
        if (req.mode === 'navigate' || req.destination === 'document') {
          const shell = (await caches.match('./index.html')) ?? (await caches.match('./'))
          if (shell) return shell
        }
        return Response.error()
      }),
  )
})
