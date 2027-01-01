// Offline Web Worker for Smart Lookup. Loads the prebuilt index, verifies its
// version against the app bundle, and runs deterministic keyword, fuzzy,
// synonym and citation ranking off the main thread. No models, no network
// inference, no external services: once the index is cached, search is fully
// offline. If the worker or index is unavailable the page falls back to the
// conventional in-page search.
import { buildEngine } from './engine.mjs'

let engine = null
let dataVersion = null
let baseUrl = null
let latestRequest = 0

function post(msg) {
  self.postMessage(msg)
}

function resolve(url, fallback) {
  try {
    return new URL(url ?? fallback, baseUrl ?? self.location.href).href
  } catch {
    return url ?? fallback
  }
}

function runQuery(job) {
  if (!engine) return null
  if (job.id !== latestRequest) return null // outdated request cancelled
  const res = engine.search(job.q, { filter: job.filter, favorites: job.favorites, scope: job.scope })
  return { type: 'result', id: job.id, ...res }
}

self.onmessage = async (event) => {
  const msg = event.data
  if (!msg || typeof msg !== 'object') return
  if (msg.type === 'init') {
    try {
      baseUrl = msg.baseUrl ?? null
      const res = await fetch(resolve(msg.indexUrl), { cache: 'no-cache' })
      if (!res.ok) throw new Error(`index HTTP ${res.status}`)
      const index = await res.json()
      if (index.dataVersion !== msg.expectedVersion) {
        post({
          type: 'unavailable',
          reason: 'version-mismatch',
          got: index.dataVersion ?? null,
          expected: msg.expectedVersion ?? null,
        })
        return
      }
      dataVersion = index.dataVersion
      engine = buildEngine(index)
      post({
        type: 'ready',
        dataVersion,
        docs: engine.docs.length,
        stats: engine.stats,
      })
    } catch (err) {
      post({ type: 'unavailable', reason: String(err?.message ?? err) })
    }
    return
  }
  if (msg.type === 'search') {
    if (!engine) {
      post({ type: 'unavailable', id: msg.id, reason: 'worker-not-ready' })
      return
    }
    try {
      const job = {
        id: msg.id,
        q: msg.q,
        filter: msg.filter ?? 'All',
        favorites: msg.favorites ?? [],
        scope: msg.scope ?? null,
      }
      latestRequest = Math.max(latestRequest, msg.id ?? 0)
      const out = runQuery(job)
      // If a newer request arrived while this search was executing, never post
      // the outdated result.
      if (out && job.id === latestRequest) post(out)
    } catch (err) {
      post({ type: 'search-error', id: msg.id, reason: String(err?.message ?? err) })
    }
    return
  }
  if (msg.type === 'cancel') {
    latestRequest = Math.max(latestRequest, msg.id ?? 0)
    return
  }
}
