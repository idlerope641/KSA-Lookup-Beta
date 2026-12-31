// Offline shell: the data is a bundle, so a cached build means a working app
// with no signal. Network first on navigations, cache as the fallback.
//
// Production (/KSA-Lookup/) and beta (/KSA-Lookup-Beta/) share one origin and
// therefore one Cache Storage area. Namespace every cache by environment and
// only delete this environment's caches on activate so the two sites never
// clear each other's offline data.
const SCOPE_PATH = new URL(self.registration.scope).pathname
const ENV = SCOPE_PATH.startsWith('/KSA-Lookup-Beta/') ? 'beta' : 'prod'
const CACHE_PREFIX = `kslaw-${ENV}-`
const CACHE = `${CACHE_PREFIX}v8`
// Pre-isolation workers used unscoped cache names. Each environment owns only
// the legacy caches it actually created; the other environment's are untouched.
// (Beta only ever shipped v3/v4; production shipped v2/v5.)
const LEGACY_CACHES = ENV === 'beta' ? ['kslaw-v3', 'kslaw-v4'] : ['kslaw-v2', 'kslaw-v5']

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
  // Full-KSA search worker. Chapter datasets are not precached; they load on
  // demand and are explicitly managed by the Settings offline controls.
  './ksa-full/worker.mjs',
  './ksa-full/manifest.json',
  './ksa-full/meta.json.gz',
  './kar-full/worker.mjs',
  './kar-full/manifest.json',
  './kar-full/meta.json.gz',
]

// Collect every same-scope asset the app shell references (hashed JS/CSS
// chunks, icons, manifest icons). Precaching these during install means a new
// worker already has a complete offline app before activation deletes the
// previous build's cache, so an existing installed PWA can update and go
// offline immediately without a second online visit.
function addAsset(urls, raw, scope) {
  if (!raw || /^(?:#|data:|blob:|mailto:|tel:|javascript:)/i.test(raw)) return
  try {
    const url = new URL(raw, scope)
    if (url.origin !== self.location.origin || !url.href.startsWith(scope)) return
    url.hash = ''
    urls.add(url.href)
  } catch {}
}

async function precache() {
  const scope = self.registration.scope
  const cache = await caches.open(CACHE)
  const shellUrl = new URL('./index.html', scope).href
  const rootUrl = new URL('./', scope).href
  const shellRes = await fetch(shellUrl, { cache: 'reload' })
  if (!shellRes.ok) throw new Error(`shell HTTP ${shellRes.status}`)
  const shell = await shellRes.text()
  const headers = { 'Content-Type': 'text/html; charset=utf-8' }
  await cache.put(shellUrl, new Response(shell, { status: 200, headers }))
  await cache.put(rootUrl, new Response(shell, { status: 200, headers }))

  const urls = new Set(KEEP.map((u) => new URL(u, scope).href))
  for (const match of shell.matchAll(/(?:src|href)="([^"]+)"/g)) addAsset(urls, match[1], scope)

  try {
    const manifestUrl = new URL('./manifest.webmanifest', scope).href
    const manifestRes = await fetch(manifestUrl, { cache: 'reload' })
    if (manifestRes.ok) {
      const manifest = await manifestRes.json()
      for (const icon of manifest.icons ?? []) addAsset(urls, icon?.src, scope)
    }
  } catch {}

  const pending = [...urls].filter((u) => u !== shellUrl && u !== rootUrl)
  await cache.addAll(pending.map((u) => new Request(u, { cache: 'reload' })))
}

self.addEventListener('install', (event) => {
  self.skipWaiting()
  event.waitUntil(
    precache().catch(async () => {
      // Fallback: at least keep the core shell if parsing/precache fails.
      try {
        const scope = self.registration.scope
        const cache = await caches.open(CACHE)
        await cache.addAll(KEEP.map((u) => new Request(new URL(u, scope).href, { cache: 'reload' })))
      } catch {}
    }),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== CACHE && (k.startsWith(CACHE_PREFIX) || LEGACY_CACHES.includes(k)))
            .map((k) => caches.delete(k)),
        ),
      )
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
        const datasetRequest = /\/(?:ksa-full|kar-full)\//.test(new URL(req.url).pathname)
        if (res && res.ok && !datasetRequest) {
          const copy = res.clone()
          caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => undefined)
        }
        return res
      })
      .catch(async () => {
        // Only read this environment's cache. Never fall through to another
        // environment's cached responses.
        const cache = await caches.open(CACHE)
        const hit = await cache.match(req)
        if (hit) return hit
        // Only navigations fall back to the app shell. Data and worker
        // requests get a network error so callers can fall back cleanly
        // instead of trying to parse HTML as JSON or JavaScript.
        if (req.mode === 'navigate' || req.destination === 'document') {
          const scope = self.registration.scope
          const shell =
            (await cache.match(new URL('./index.html', scope).href)) ??
            (await cache.match(new URL('./', scope).href))
          if (shell) return shell
        }
        return Response.error()
      }),
  )
})
