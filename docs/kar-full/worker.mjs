// Offline all-agency K.A.R. search worker. Compact citation metadata loads
// first; only enabled agency gzip files are decompressed for full-text search.
// Exact K.A.R. citations resolve from the global metadata index even when an
// agency is disabled; enabledAgencies=null explicitly searches all agencies.
let baseUrl = ''
let cacheName = ''
let manifest = null
let meta = null
let metaByCode = new Map()
let records = null
let recordsKey = ''
let loadingPromise = null
let loadingKey = ''

const STOP = new Set(['the', 'a', 'an', 'of', 'to', 'and', 'or', 'in', 'on', 'for', 'with', 'by', 'from', 'at', 'as', 'is', 'are', 'was', 'were', 'be', 'been', 'that', 'this', 'it', 'not', 'no', 'any', 'all', 'shall', 'may', 'under', 'into', 'upon', 'such', 'which', 'who', 'than', 'then', 'there', 'their', 'its', 'if', 'but', 'other', 'person'])

function post(msg) { self.postMessage(msg) }
function resolve(url) { return new URL(url, baseUrl).href }
function normCode(q) {
  return String(q ?? '').toLowerCase()
    .replace(/k\.?\s*a\.?\s*r\.?/gi, '')
    .replace(/[\s,]/g, '')
    .replace(/^§+/, '')
    .replace(/[.;:]+$/g, '')
}
function normText(s) { return String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() }
function tokensOf(s) { return normText(s).split(' ').filter((t) => t && t.length > 1 && !STOP.has(t)) }
function codeKeys(raw) {
  const code = normCode(raw)
  const base = code.replace(/\([^)]*\)\s*$/g, '')
  return [...new Set([code, base].filter(Boolean))]
}
async function gunzip(buffer) {
  if (typeof DecompressionStream !== 'undefined') {
    const stream = new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip'))
    return await new Response(stream).text()
  }
  throw new Error('This browser cannot decompress the offline KAR dataset')
}
async function cacheNames() {
  const names = []
  if (!cacheName || typeof caches === 'undefined') return names
  for (const name of [cacheName, `${cacheName}-staging`]) {
    try { if (await caches.has(name)) names.push(name) } catch {}
  }
  return names
}
async function fetchCached(url) {
  const abs = resolve(url)
  try {
    const res = await fetch(abs, { cache: 'no-cache' })
    if (res.ok) {
      if (cacheName && typeof caches !== 'undefined') {
        try {
          const c = await caches.open(cacheName)
          const buf = await res.clone().arrayBuffer()
          await c.put(abs, new Response(buf, { headers: { 'Content-Type': res.headers.get('Content-Type') || 'application/octet-stream' } }))
        } catch {}
      }
      return res
    }
  } catch {}
  for (const name of await cacheNames()) {
    try {
      const c = await caches.open(name)
      const hit = await c.match(abs)
      if (hit) return hit
    } catch {}
  }
  throw new Error('offline and not downloaded: ' + url)
}
async function fetchAgency(id) {
  const entry = manifest.agencies.find((a) => String(a.id) === String(id))
  if (!entry) throw new Error(`K.A.R. agency ${id} not in manifest`)
  const url = resolve(entry.file)
  for (const name of await cacheNames()) {
    try {
      const hit = await (await caches.open(name)).match(url)
      if (hit) return JSON.parse(await gunzip(await hit.arrayBuffer()))
    } catch {}
  }
  const res = await fetch(url, { cache: 'no-cache' })
  if (!res.ok) throw new Error(`K.A.R. agency ${id} HTTP ${res.status}`)
  const buf = await res.arrayBuffer()
  try {
    if (cacheName && typeof caches !== 'undefined') {
      const cache = await caches.open(cacheName)
      await cache.put(url, new Response(buf.slice(0), { headers: { 'Content-Type': 'application/gzip', 'X-Dataset-Bytes': String(buf.byteLength) } }))
    }
  } catch {}
  return JSON.parse(await gunzip(buf))
}
async function loadAgencies(agencies, onProgress) {
  const key = agencies.join(',')
  if (records && recordsKey === key) return records
  if (loadingPromise && loadingKey === key) return loadingPromise
  loadingKey = key
  loadingPromise = (async () => {
    const byAgency = new Map()
    let cursor = 0
    let done = 0
    await Promise.all(Array.from({ length: Math.min(4, agencies.length) }, async () => {
      while (true) {
        const i = cursor++
        if (i >= agencies.length) break
        const id = agencies[i]
        const payload = await fetchAgency(id)
        byAgency.set(String(id), payload.records || [])
        done++
        if (onProgress && (done % 4 === 0 || done === agencies.length)) onProgress(done, agencies.length)
      }
    }))
    const out = []
    for (const id of agencies) {
      for (const r of byAgency.get(String(id)) ?? []) {
        const textNorm = normText(`${r.citation} ${r.title} ${r.agencyName} ${r.articleName} ${r.text}`)
        const titleNorm = normText(`${r.citation} ${r.title} ${r.agencyName} ${r.articleName}`)
        out.push({ r, textNorm, titleNorm, code: r.citation })
      }
    }
    return out
  })()
  try {
    const docs = await loadingPromise
    records = docs
    recordsKey = key
    return docs
  } finally {
    loadingPromise = null
    loadingKey = ''
  }
}
function scoreDoc(doc, qTokens, qNorm) {
  let titleHits = 0
  for (const t of qTokens) if (doc.titleNorm.includes(t)) titleHits++
  let hitTokens = 0
  let occurrences = 0
  for (const t of qTokens) {
    const idx = doc.textNorm.indexOf(t)
    if (idx >= 0) {
      hitTokens++
      let pos = idx, c = 0
      while (pos >= 0 && c < 6) { c++; pos = doc.textNorm.indexOf(t, pos + t.length) }
      occurrences += c
    }
  }
  const coverage = hitTokens / qTokens.length
  const titleCoverage = titleHits / qTokens.length
  const phrase = qNorm.length > 2 && doc.textNorm.includes(qNorm) ? 1 : 0
  return { coverage, titleCoverage, phrase, score: coverage * 1000 + titleCoverage * 350 + phrase * 180 + Math.min(60, occurrences) }
}
function snippetFor(doc, qTokens) {
  const raw = String(doc.r.text ?? '').replace(/\s+/g, ' ').trim()
  const lower = raw.toLowerCase()
  let at = -1
  for (const t of qTokens) { const i = lower.indexOf(t); if (i >= 0 && (at < 0 || i < at)) at = i }
  const start = Math.max(0, at - 170)
  const piece = raw.slice(start, start + 440)
  return `${start > 0 ? '…' : ''}${piece}${start + 440 < raw.length ? '…' : ''}`
}
function publicRecord(r, withText, snippet = '') {
  return {
    id: r.id, citation: r.citation, title: r.title, agency: r.agency, agencyName: r.agencyName, articleId: r.articleId,
    articleName: r.articleName, effectiveStatus: r.effectiveStatus, effectiveStart: r.effectiveStart, effectiveEnd: r.effectiveEnd,
    sourceUrl: r.sourceUrl, contentUrl: r.contentUrl, contentHashSha256: r.contentHashSha256, fetchedAt: r.fetchedAt,
    text: withText ? r.text : '', history: '', snippet, score: 0,
  }
}

async function search(q, limit = 40, opts = {}) {
  const raw = String(q ?? '').trim()
  const totalAgencies = manifest.agencies.length
  if (!raw) return { type: 'result', id: 0, results: [], mode: 'empty', counts: meta?.counts ?? null, totalAgencies }
  const keys = codeKeys(raw)
  if (keys.length && metaByCode.has(keys[0])) {
    const matches = []
    for (const key of keys) for (const m of metaByCode.get(key) ?? []) if (!matches.some((x) => x.i === m.i)) matches.push(m)
    const out = []
    for (const m of matches.slice(0, 8)) {
      const payload = await fetchAgency(m.a)
      const found = (payload.records || []).find((r) => r.id === m.i || normCode(r.citation) === normCode(m.c))
      if (found) { const rec = publicRecord(found, true, String(found.text ?? '').slice(0, 440)); rec.score = 1e6; out.push(rec) }
    }
    if (out.length) return { type: 'result', id: 0, results: out, mode: 'exact', counts: meta.counts, exactGlobal: true, totalAgencies }
  }
  const qTokens = [...new Set(tokensOf(raw))]
  if (!qTokens.length) return { type: 'result', id: 0, results: [], mode: 'empty', counts: meta.counts, totalAgencies }
  const allAgencies = manifest.agencies.map((a) => String(a.id))
  const valid = new Set(allAgencies)
  const enabled = Array.isArray(opts.enabledAgencies)
    ? allAgencies.filter((id) => opts.enabledAgencies.map(String).includes(id) && valid.has(id))
    : allAgencies
  const restricted = enabled.length < allAgencies.length
  if (!enabled.length) {
    return { type: 'result', id: 0, results: [], mode: 'restricted', counts: meta.counts, restricted: true, searchedAgencies: 0, totalAgencies, totalMatches: 0 }
  }
  const docs = await loadAgencies(enabled, (done, total) => post({ type: 'progress', loaded: done, total }))
  const qNorm = normText(raw)
  const scored = []
  for (const doc of docs) {
    const s = scoreDoc(doc, qTokens, qNorm)
    if (s.coverage < 0.6 || (qTokens.length > 1 && s.coverage < 1 && s.titleCoverage === 0)) continue
    scored.push({ doc, s })
  }
  scored.sort((a, b) => b.s.score - a.s.score || String(a.doc.r.citation).localeCompare(String(b.doc.r.citation), undefined, { numeric: true }))
  const top = scored.slice(0, Math.max(1, Math.min(limit, 50)))
  return {
    type: 'result', id: 0, mode: 'fulltext', counts: meta.counts, totalMatches: scored.length,
    restricted, searchedAgencies: enabled.length, totalAgencies, searchedRecords: docs.length,
    results: top.map(({ doc, s }, idx) => {
      const rec = publicRecord(doc.r, idx < 10, snippetFor(doc, qTokens))
      rec.score = s.score
      return rec
    }),
  }
}

self.onmessage = async (event) => {
  const msg = event.data
  if (!msg || typeof msg !== 'object') return
  if (msg.type === 'init') {
    try {
      baseUrl = msg.baseUrl
      cacheName = msg.cacheName || ''
      manifest = await (await fetchCached('manifest.json')).json()
      const metaRes = await fetchCached(manifest.metaFile)
      meta = JSON.parse(await gunzip(await metaRes.arrayBuffer()))
      metaByCode = new Map()
      for (const m of meta.records || []) {
        const key = normCode(m.c)
        if (!key) continue
        if (!metaByCode.has(key)) metaByCode.set(key, [])
        metaByCode.get(key).push(m)
      }
      post({ type: 'ready', counts: meta.counts, manifest: { agencies: manifest.agencies.length, bytes: manifest.bytes, version: manifest.version } })
    } catch (err) {
      post({ type: 'unavailable', reason: String(err?.message ?? err) })
    }
    return
  }
  if (msg.type === 'search') {
    if (!meta) { post({ type: 'unavailable', id: msg.id, reason: 'not ready' }); return }
    try {
      const out = await search(msg.q, msg.limit ?? 40, { exactOnly: !!msg.exactOnly, enabledAgencies: msg.enabledAgencies ?? null })
      post({ ...out, id: msg.id })
    } catch (err) {
      post({ type: 'search-error', id: msg.id, reason: String(err?.message ?? err) })
    }
  }
}
