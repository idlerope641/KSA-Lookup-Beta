// Offline full-KSA search worker. Loads compact metadata first for exact
// citations/titles, then lazily loads compressed chapter datasets for
// full-text search. Deterministic lexical matching only; no AI or network
// inference. Chapter gzip files are cached in the environment-scoped cache.
let baseUrl = ''
let cacheName = ''
let manifest = null
let meta = null
let metaByCode = new Map()
let records = null
let loadingPromise = null
let loadedChapters = 0

const STOP = new Set(['the', 'a', 'an', 'of', 'to', 'and', 'or', 'in', 'on', 'for', 'with', 'by', 'from', 'at', 'as', 'is', 'are', 'was', 'were', 'be', 'been', 'that', 'this', 'it', 'not', 'no', 'any', 'all', 'shall', 'may', 'under', 'into', 'upon', 'such', 'which', 'who', 'than', 'then', 'there', 'their', 'its', 'if', 'but', 'not', 'other', 'person'])

function post(msg) { self.postMessage(msg) }
function resolve(url) { return new URL(url, baseUrl).href }
function normCode(q) {
  return String(q ?? '').toLowerCase().replace(/\b(?:k\.?\s*s\.?\s*a\.?)\b/gi, '').replace(/[\s,]/g, '').replace(/\.+$/g, '')
}
function normText(s) {
  return String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
}
function tokensOf(s) {
  return normText(s).split(' ').filter((t) => t && t.length > 1 && !STOP.has(t))
}
function normQueryCode(q) {
  const m = String(q ?? '').trim().match(/^(?:k\.?\s*s\.?\s*a\.?\s*)?(\d{1,3}[a-z]?)\s*[-\u2010-\u2015]\s*([0-9][0-9,]*[a-z]?(?:\s*\([a-z0-9]+\))*)$/i)
  return m ? normCode(`${m[1]}-${m[2]}`) : ''
}
async function fetchCached(url) {
  const abs = resolve(url)
  try {
    const res = await fetch(abs, { cache: 'no-cache' })
    if (res.ok) {
      if (cacheName && typeof caches !== 'undefined') {
        try { const c = await caches.open(cacheName); const buf = await res.clone().arrayBuffer(); await c.put(abs, new Response(buf, { headers: { 'Content-Type': res.headers.get('Content-Type') || 'application/octet-stream' } })) } catch {}
      }
      return res
    }
  } catch {}
  if (cacheName && typeof caches !== 'undefined') {
    const c = await caches.open(cacheName)
    const hit = await c.match(abs)
    if (hit) return hit
  }
  throw new Error('offline and not downloaded: ' + url)
}
async function gunzip(buffer) {
  if (typeof DecompressionStream !== 'undefined') {
    const stream = new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip'))
    return await new Response(stream).text()
  }
  throw new Error('This browser cannot decompress the offline KSA dataset')
}
async function fetchChapter(ch) {
  const url = resolve(`ch${ch}.json.gz`)
  try {
    if (cacheName && typeof caches !== 'undefined') {
      const cache = await caches.open(cacheName)
      const hit = await cache.match(url)
      if (hit) return JSON.parse(await gunzip(await hit.arrayBuffer()))
    }
  } catch {}
  const res = await fetch(url, { cache: 'no-cache' })
  if (!res.ok) throw new Error(`KSA chapter ${ch} HTTP ${res.status}`)
  const buf = await res.arrayBuffer()
  try {
    if (cacheName && typeof caches !== 'undefined') {
      const cache = await caches.open(cacheName)
      await cache.put(url, new Response(buf.slice(0), { headers: { 'Content-Type': 'application/gzip' } }))
    }
  } catch {}
  return JSON.parse(await gunzip(buf))
}
async function loadAll(onProgress) {
  if (records) return records
  if (loadingPromise) return loadingPromise
  loadingPromise = (async () => {
    const byChapter = new Map()
    const chapters = manifest.chapters.map((c) => c.chapter)
    let cursor = 0
    let done = 0
    const out = []
    await Promise.all(Array.from({ length: Math.min(6, chapters.length) }, async () => {
      while (true) {
        const i = cursor++
        if (i >= chapters.length) break
        const ch = chapters[i]
        const payload = await fetchChapter(ch)
        byChapter.set(ch, payload.records || [])
        done++
        loadedChapters = done
        if (onProgress && (done % 3 === 0 || done === chapters.length)) onProgress(done, chapters.length)
      }
    }))
    const list = []
    for (const [ch, recs] of byChapter) {
      for (const r of recs) {
        if (r.status !== 'active') continue
        const textNorm = normText(`${r.title} ${r.text}`)
        list.push({ ch, r, textNorm, titleNorm: normText(r.title), code: r.code, tokens: null })
      }
    }
    records = list
    return records
  })()
  return loadingPromise
}
function scoreDoc(doc, qTokens, qNorm) {
  let titleHits = 0
  for (const t of qTokens) if (doc.titleNorm.includes(t)) titleHits++
  let hitTokens = 0
  let occurrences = 0
  for (const t of qTokens) {
    const idx = doc.textNorm.indexOf(t)
    if (idx >= 0) { hitTokens++; let pos = idx; let c = 0; while (pos >= 0 && c < 6) { c++; pos = doc.textNorm.indexOf(t, pos + t.length) } occurrences += c }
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
  const start = Math.max(0, at - 160)
  const piece = raw.slice(start, start + 420)
  return `${start > 0 ? '…' : ''}${piece}${start + 420 < raw.length ? '…' : ''}`
}
function serializeHit(doc, score, withText) {
  const r = doc.r
  return {
    code: r.code, title: r.title, chapter: r.chapter, status: r.status, sourceUrl: r.sourceUrl, history: withText ? r.history : '', text: withText ? r.text : '', snippet: snippetFor(doc, tokensOf('')), hash: r.hash, fetchedAt: r.fetchedAt, score,
  }
}

async function search(q, limit = 40, exactOnly = false) {
  const raw = String(q ?? '').trim()
  if (!raw) return { type: 'result', id: 0, results: [], mode: 'empty', counts: meta?.counts ?? null }
  const code = normQueryCode(raw)
  if (code) {
    const metaHits = metaByCode.get(code) ?? []
    const out = []
    for (const m of metaHits.slice(0, 6)) {
      try {
        const payload = await fetchChapter(m.ch)
        const found = (payload.records || []).find((r) => r.code === m.c)
        if (found) out.push({ code: found.code, title: found.title, chapter: found.chapter, status: found.status, sourceUrl: found.sourceUrl, history: found.history, text: found.text, snippet: String(found.text ?? '').slice(0, 420), hash: found.hash, fetchedAt: found.fetchedAt, score: 1e6 })
      } catch (err) {
        // Offline without that chapter downloaded: citation metadata still resolves.
        out.push({ code: m.c, title: m.t, chapter: m.ch, status: m.s, sourceUrl: m.u, history: '', text: '', snippet: 'Chapter text is not downloaded on this device. Download the full KSA offline dataset in Settings while online to view full text offline.', hash: '', fetchedAt: '', score: 1e6 })
      }
    }
    return { type: 'result', id: 0, results: out, mode: 'exact', counts: meta.counts }
  }
  if (exactOnly) return { type: 'result', id: 0, results: [], mode: 'exact-only', counts: meta.counts }
  const qTokens = [...new Set(tokensOf(raw))]
  if (!qTokens.length) return { type: 'result', id: 0, results: [], mode: 'empty', counts: meta.counts }
  const docs = await loadAll((done, total) => post({ type: 'progress', loaded: done, total }))
  const qNorm = normText(raw)
  const scored = []
  for (const doc of docs) {
    const s = scoreDoc(doc, qTokens, qNorm)
    if (s.coverage < 0.6 || (qTokens.length > 1 && s.coverage < 1 && s.titleCoverage === 0)) continue
    scored.push({ doc, s })
  }
  scored.sort((a, b) => b.s.score - a.s.score || a.doc.code.localeCompare(b.doc.code, undefined, { numeric: true }))
  const top = scored.slice(0, Math.max(1, Math.min(limit, 50)))
  return {
    type: 'result', id: 0, mode: 'fulltext', counts: meta.counts, totalMatches: scored.length,
    results: top.map(({ doc, s }, idx) => ({
      code: doc.code, title: doc.r.title, chapter: doc.r.chapter, status: doc.r.status, sourceUrl: doc.r.sourceUrl,
      history: idx < 10 ? doc.r.history : '', text: idx < 10 ? doc.r.text : '', snippet: snippetFor(doc, qTokens),
      hash: doc.r.hash, fetchedAt: doc.r.fetchedAt, score: s.score,
    })),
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
      const buf = await metaRes.arrayBuffer()
      meta = JSON.parse(await gunzip(buf))
      metaByCode = new Map()
      for (const m of meta.records || []) {
        const keys = [normCode(m.c)]
        if (!metaByCode.has(keys[0])) metaByCode.set(keys[0], [])
        metaByCode.get(keys[0]).push(m)
      }
      post({ type: 'ready', counts: meta.counts, manifest: { chapters: manifest.chapters.length, bytes: manifest.bytes } })
    } catch (err) {
      post({ type: 'unavailable', reason: String(err?.message ?? err) })
    }
    return
  }
  if (msg.type === 'search') {
    if (!meta) { post({ type: 'unavailable', id: msg.id, reason: 'not ready' }); return }
    try {
      const out = await search(msg.q, msg.limit ?? 40, !!msg.exactOnly)
      post({ ...out, id: msg.id })
    } catch (err) {
      post({ type: 'search-error', id: msg.id, reason: String(err?.message ?? err) })
    }
  }
}
