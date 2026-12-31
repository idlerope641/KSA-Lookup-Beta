// Smart Lookup engine: deterministic exact-citation, BM25 lexical and
// law-enforcement concept search over verified statutes (with fuzzy matching,
// synonyms and fixed relevance ranking). Pure ESM, no dependencies and no
// DOM/Node APIs: runs in Node tests and in the offline Web Worker.
import {
  CONTRACTIONS,
  STOPWORDS,
  TYPO_HINTS,
  IRREGULAR,
  SYNONYMS,
  CONCEPTS,
  NO_OFFENSE_PATTERNS,
} from './lexicon.mjs'

const CONCEPT_WEIGHT = 2.6
const EXACT_SCORE = 1e6
const DEFAULT_MIN_COVERAGE = 0.55
const DEFAULT_MIN_SCORE = 5.5
const REFERENCE_INTENT_PATTERN = /\b(?:hunt(?:ing)?|fish(?:ing)?|boating?|wildlife|deer|turkey|elk|antelope|quail|pheasant|prairie chicken|rabbit|squirrel|furbear\w*|furharvest\w*|trapping|season|bag limit|creel|possession limit|license|permit|k\.?\s*a\.?\s*r|kar|regulation|administrative|kdwp|kansas department of wildlife|case law|supreme court|court of appeals|published opinion|opinion|docket|appellant|appellee|reporter|state v|federal|u\.s\.c|c\.f\.r|united states code|color of law|deprivation of rights|migratory bird|hobbs act)\b/i

// ---------- text normalisation ------------------------------------------------

export function normalizeText(input) {
  let s = String(input ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u2018\u2019\u02bc`]/g, "'")
    .replace(/[\u2010-\u2015\u2212]/g, '-')
  // Expand contractions and possessives.
  s = s.replace(/[a-z]+(?:'[a-z]+)?/g, (m) => CONTRACTIONS[m] ?? m)
  s = s.replace(/'s\b/g, '')
  s = s.replace(/'/g, '')
  s = s.replace(/[^a-z0-9]+/g, ' ')
  return s.replace(/\s+/g, ' ').trim()
}

export function tokenize(text) {
  const n = normalizeText(text)
  return n ? n.split(' ') : []
}

function rootStem(w) {
  if (w.length <= 3) return w
  if (/([^aeiou])ies$/.test(w)) w = w.slice(0, -3) + 'y'
  else if (/ves$/.test(w)) w = w.slice(0, -3) + 'f'
  else if (/(ss|us|is)$/.test(w)) {
    /* keep */
  } else if (/s$/.test(w)) w = w.slice(0, -1)
  if (/ing$/.test(w) && w.length > 5) {
    w = w.slice(0, -3)
    if (/([b-df-hj-np-tv-z])\1$/.test(w) && !/(ll|ss|zz)$/.test(w)) w = w.slice(0, -1)
  } else if (/ed$/.test(w) && w.length > 4) {
    w = w.slice(0, -2)
    if (/([b-df-hj-np-tv-z])\1$/.test(w) && !/(ll|ss|zz)$/.test(w)) w = w.slice(0, -1)
  } else if (/ly$/.test(w) && w.length > 5) {
    w = w.slice(0, -2)
  }
  if (w.length > 3 && w.endsWith('e')) w = w.slice(0, -1)
  return w
}

export function stem(token) {
  let w = String(token ?? '').toLowerCase()
  if (!w) return w
  for (let depth = 0; depth < 3; depth++) {
    const next = IRREGULAR[w]
    if (!next || next === w) break
    w = next
  }
  if (TYPO_HINTS[w]) w = TYPO_HINTS[w]
  return rootStem(w)
}

function unique(arr) {
  return Array.from(new Set(arr))
}

function normCode(code) {
  return String(code ?? '').toLowerCase().replace(/[\s,]+/g, '')
}

// ---------- Kansas Central date ---------------------------------------------

const CHICAGO_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Chicago',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

export function chicagoToday(now = Date.now()) {
  try {
    return CHICAGO_FMT.format(new Date(now))
  } catch {
    return new Date(now).toISOString().slice(0, 10)
  }
}

export function isFutureEffective(effectiveDate, now = Date.now()) {
  if (!effectiveDate || !/^\d{4}-\d{2}-\d{2}$/.test(effectiveDate)) return false
  return effectiveDate > chicagoToday(now)
}

// ---------- citations -------------------------------------------------------

export function extractCitations(raw) {
  const text = String(raw ?? '')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[’‘]/g, "'")
  const items = []
  const seen = new Set()
  const push = (candidate, prefixed) => {
    const cand = candidate.toLowerCase().replace(/\s+/g, '')
    if (!cand || seen.has(cand)) return
    seen.add(cand)
    items.push({ raw: candidate, candidate: cand, prefixed: !!prefixed })
  }
  // K.S.A. 8-1567, KSA 8-1528, 8-15,110, 21-36(a)06(b)(1), 8-1567(a)(1)
  const re = /\b(?:(?:k\.?\s*s\.?\s*a\.?(?:\s*\.)?|ksa)\s*)?(\d{1,3}[a-z]?)\s*-\s*([0-9][0-9,a-z()]*)/gi
  let m
  while ((m = re.exec(text))) {
    const hasPrefix = /k\.?\s*s\.?\s*a|ksa/i.test(m[0])
    push(`${m[1]}-${m[2]}`, hasPrefix)
  }
  // KSA 8 1567 (space separated) and KSA 8 15 110? handle simple chapter section
  const reSpace = /\b(?:k\.?\s*s\.?\s*a\.?(?:\s*\.)?|ksa)\s+(\d{1,3})\s+(\d{1,5})\b/gi
  while ((m = reSpace.exec(text))) push(`${m[1]}-${m[2]}`, true)
  return items
}

function resolveCitationCandidates(citations, codeMap, docs) {
  const exactDocs = []
  let unknown = false
  for (const c of citations) {
    let cand = c.candidate
    // Strip trailing punctuation that the regex may have swallowed.
    cand = cand.replace(/[.,;:]+$/g, '')
    let subs = []
    let foundCode = null
    // Try the whole token first: 21-36(a)06(b)(1) is itself a known code.
    let trial = normCode(cand)
    if (codeMap.has(trial)) foundCode = codeMap.get(trial)
    while (!foundCode) {
      const mm = trial.match(/^(.*?)(\([a-z0-9]+\))$/)
      if (!mm) break
      subs.unshift(mm[2])
      trial = mm[1]
      if (codeMap.has(trial)) foundCode = codeMap.get(trial)
    }
    if (!foundCode) {
      // A numeral with a dash that isn't in the verified database is an
      // unknown citation, not a keyword to fuzzy-match.
      if (c.prefixed || /^\d{1,3}[a-z]?-\d/.test(cand)) unknown = true
      continue
    }
    const matchedDocs = docs.filter((d) => d.codeNorm === normCode(foundCode) || d.codeNorm === normCode(cand))
    for (const d of matchedDocs) {
      const found = new Set()
      if (subs.length) {
        const label = `${normCode(foundCode)}${subs.map((x) => x.toLowerCase()).join('')}`.toLowerCase()
        for (const sub of d.subsections ?? []) {
          if (sub.label.toLowerCase() === label) found.add(sub.label)
        }
      }
      exactDocs.push({
        docIndex: d.index,
        exact: true,
        exactCitation: foundCode,
        matchedSubsections: found.size ? [...found] : [],
        requestedSubsections: subs.length ? subs : undefined,
        subsectionExists: subs.length ? found.size > 0 : undefined,
      })
    }
  }
  return { exactDocs, unknown }
}

// ---------- subsections -----------------------------------------------------

const LOWER_ROMANS = ['i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x', 'xi', 'xii', 'xiii', 'xiv', 'xv']

function labelStyle(label) {
  if (/^\d+$/.test(label)) return 'digit'
  if (/^[A-Z]$/.test(label)) return 'ualpha'
  if (/^[A-Z]+$/.test(label)) return 'uroman'
  if (/^[a-z]$/.test(label)) return 'lalpha'
  if (/^[a-z]+$/.test(label)) return 'lroman'
  return 'other'
}

function romanIndex(label) {
  return LOWER_ROMANS.indexOf(label)
}

function inferLabelLevel(label, stack) {
  const top = stack.length
  if (!top) return 1
  const style = labelStyle(label)
  // Same style families resume at their existing level.
  if (style === 'digit') {
    for (let i = stack.length - 1; i >= 0; i--) if (stack[i].style === 'digit') return i + 1
    return Math.min(top + 1, 7)
  }
  if (style === 'ualpha') {
    for (let i = stack.length - 1; i >= 0; i--) if (stack[i].style === 'ualpha') return i + 1
    return Math.min(top + 1, 7)
  }
  if (style === 'uroman') {
    for (let i = stack.length - 1; i >= 0; i--) if (stack[i].style === 'uroman') return i + 1
    return Math.min(top + 1, 7)
  }
  if (style === 'lalpha' || style === 'lroman') {
    const idx = romanIndex(label)
    // Lowercase roman numerals nest under an uppercase-letter level.
    if (top >= 4 && stack[3]?.style === 'lroman' && idx >= 0) {
      const prev = romanIndex(stack[3].label)
      if (prev >= 0 ? idx > prev : idx === 0) return 4
    }
    if (top === 3 && stack[2]?.style === 'ualpha' && idx >= 0) return 4
    // A short lowercase letter that continues the root-level (a), (b), (c) list
    // starts a new root subsection even when the previous one ended deep.
    if (label.length === 1 && stack[0]?.style === 'lalpha' && label > stack[0].label) {
      // ... unless it directly continues the current level-5 letter list.
      if (top === 5 && stack[4]?.label && label > stack[4].label && !(stack[4].label > stack[0].label)) return 5
      return 1
    }
    if (top >= 4) return Math.min(top + 1, 7)
    if (top === 3) return 4
    // Under a digit, a lowercase letter is a lettered sub-item.
    if (top === 2) return 3
    return 1
  }
  return Math.min(top + 1, 7)
}

// Kansas statutes use a nested (a)/(1)/(A)/(i) outline. A single source line
// often starts with more than one label, e.g. "(b) (1) Driving under the
// influence is:", so all leading labels are consumed before the body text.
export function parseSubsections(text, code) {
  const lines = String(text ?? '')
    .split(/\r?\n+/)
    .map((l) => l.trim())
    .filter(Boolean)
  const chunks = []
  let stack = []
  let current = null
  const pushCurrent = () => {
    if (current && current.text.trim()) chunks.push(current)
  }
  for (const line of lines) {
    let rest = line
    const labels = []
    for (let i = 0; i < 8; i++) {
      const m = rest.match(/^\(([A-Za-z0-9]+)\)\s*(.*)$/)
      if (!m) break
      labels.push(m[1])
      rest = m[2] ?? ''
    }
    if (labels.length) {
      let prevLevel = 0
      for (const label of labels) {
        const style = labelStyle(label)
        let level = prevLevel ? prevLevel + 1 : inferLabelLevel(label, stack)
        if (level > stack.length + 1) level = stack.length + 1
        stack = stack.slice(0, level - 1)
        stack[level - 1] = { label, style: level >= 4 && style === 'lalpha' ? 'lroman' : style }
        prevLevel = level
      }
      pushCurrent()
      const full = code + stack.filter(Boolean).map((x) => `(${x.label})`).join('')
      const short = `(${stack[stack.length - 1].label})`
      current = { label: full, short, text: rest }
    } else if (current) {
      current.text = current.text ? `${current.text} ${line}` : line
    }
  }
  pushCurrent()
  if (!chunks.length && text) chunks.push({ label: code, short: '', text: String(text) })
  return chunks
}

// ---------- concept matching ------------------------------------------------

function makeConceptMatchers() {
  return CONCEPTS.map((c) => {
    const docStrings = new Set()
    const queryStrings = new Set()
    const docRegexes = []
    const queryRegexes = []
    for (const p of c.docRegex ?? []) docRegexes.push(p)
    for (const p of c.phrases) {
      if (p instanceof RegExp) {
        docRegexes.push(p)
        queryRegexes.push(p)
      } else {
        const n = normalizeText(p)
        if (n) {
          docStrings.add(` ${n} `)
          queryStrings.add(` ${n} `)
        }
      }
    }
    for (const p of c.q ?? []) {
      if (p instanceof RegExp) queryRegexes.push(p)
      else {
        const n = normalizeText(p)
        if (n) queryStrings.add(` ${n} `)
      }
    }
    return {
      id: c.id,
      docStrings: [...docStrings],
      queryStrings: [...queryStrings],
      docRegexes,
      queryRegexes,
    }
  })
}

function matchConcepts(normText, matchers, mode = 'query') {
  const padded = ` ${normText} `
  const out = []
  for (const m of matchers) {
    const strings = mode === 'doc' ? m.docStrings : m.queryStrings
    const regexes = mode === 'doc' ? m.docRegexes : m.queryRegexes
    let hit = false
    for (const s of strings) {
      if (padded.includes(s)) {
        hit = true
        break
      }
    }
    if (!hit) for (const re of regexes) if (re.test(normText)) { hit = true; break }
    if (hit) out.push(m.id)
  }
  return out
}

// ---------- synonym expansion ----------------------------------------------

const SYNONYM_BY_STEM = (() => {
  const map = new Map()
  for (const [k, vals] of Object.entries(SYNONYMS)) {
    const keyTokens = normalizeText(k).split(' ').filter(Boolean)
    if (keyTokens.length !== 1) continue
    const keyStem = stem(keyTokens[0])
    const targets = []
    for (const v of vals) {
      for (const t of normalizeText(v).split(' ').filter(Boolean)) {
        if (!STOPWORDS.has(t)) targets.push(stem(t))
      }
    }
    if (!map.has(keyStem)) map.set(keyStem, new Set())
    const set = map.get(keyStem)
    for (const t of targets) set.add(t)
    // Also make synonyms symmetric for the common one-word cases.
    for (const t of targets) {
      for (const [k2, vals2] of Object.entries(SYNONYMS)) {
        if (normalizeText(k2) !== t && normalizeText(k2) === keyTokens[0]) continue
      }
    }
  }
  // Reverse one-word synonym edges so "battery" expands to nothing extra but
  // "punch" already expands to battery; this keeps expansion conservative.
  return map
})()

// ---------- typo correction ------------------------------------------------

function damerau(a, b, max) {
  const la = a.length
  const lb = b.length
  if (Math.abs(la - lb) > max) return max + 1
  const d = Array.from({ length: la + 1 }, () => new Array(lb + 1).fill(0))
  for (let i = 0; i <= la; i++) d[i][0] = i
  for (let j = 0; j <= lb; j++) d[0][j] = j
  for (let i = 1; i <= la; i++) {
    let rowMin = Infinity
    for (let j = 1; j <= lb; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1)
      if (d[i][j] < rowMin) rowMin = d[i][j]
    }
    if (rowMin > max) return max + 1
  }
  return d[la][lb]
}

function makeTrigramIndex(vocab) {
  const idx = new Map()
  for (const w of vocab) {
    const grams = new Set()
    if (w.length >= 3) {
      for (let i = 0; i <= w.length - 3; i++) grams.add(w.slice(i, i + 3))
    }
    for (const g of grams) {
      if (!idx.has(g)) idx.set(g, [])
      idx.get(g).push(w)
    }
  }
  return idx
}

function fuzzyCandidates(token, vocab, triIdx, limit = 3) {
  if (token.length < 5) return []
  const max = token.length >= 8 ? 2 : 1
  const cands = new Set()
  for (let i = 0; i <= token.length - 3; i++) {
    const list = triIdx.get(token.slice(i, i + 3))
    if (list) for (const w of list) cands.add(w)
  }
  const scored = []
  for (const w of cands) {
    if (Math.abs(w.length - token.length) > max) continue
    const dist = damerau(token, w, max)
    if (dist <= max) scored.push({ w, dist })
  }
  scored.sort((a, b) => a.dist - b.dist || a.w.localeCompare(b.w))
  return scored.slice(0, limit).map((x) => x.w)
}

// ---------- query analysis --------------------------------------------------

function buildQuery(raw, engine) {
  const norm = normalizeText(raw)
  const normPadded = ` ${norm} `
  let concepts = matchConcepts(norm, engine.conceptMatchers, 'query')
  // A distribution/sale query is a different offense family from simple
  // possession; do not let the drug-noun concept split the match in half.
  if (concepts.includes('drug_distribution')) {
    concepts = concepts.filter((c) => c !== 'marijuana' && c !== 'hard_drugs')
  }
  if (concepts.includes('child_seatbelt')) {
    concepts = concepts.filter((c) => c !== 'seatbelt')
  }
  if (concepts.includes('child_restraint')) {
    concepts = concepts.filter((c) => c !== 'seatbelt' && c !== 'child_seatbelt')
  }
  if (concepts.includes('unsafe_speed')) {
    concepts = concepts.filter((c) => c !== 'speeding')
  }
  const rawTokens = norm.split(' ').filter(Boolean)
  const tokens = []
  for (const t of rawTokens) {
    if (STOPWORDS.has(t)) continue
    if (t.length < 2) continue
    if (/^\d+$/.test(t)) continue
    tokens.push(t)
  }
  // Remove citation-like fragments (e.g. the chapter/section leftovers).
  const groups = []
  const corrected = []
  const tokenFixes = new Map()
  for (const rawTok of tokens) {
    let tok = rawTok
    let fixed = rawTok
    let protectedWord = false
    if (TYPO_HINTS[tok]) {
      if (TYPO_HINTS[tok] === tok) protectedWord = true
      tok = TYPO_HINTS[tok]
      fixed = tok
    }
    const primary = stem(tok)
    const variants = new Map([[primary, 1]])
    const syns = SYNONYM_BY_STEM.get(primary)
    if (syns) for (const s of syns) if (!variants.has(s)) variants.set(s, 0.55)
    if (engine.vocabStems.has(primary) || protectedWord) {
      // exact vocabulary hit (or an explicitly protected common word)
    } else {
      const cands = fuzzyCandidates(tok, engine.vocabRaw, engine.trigramIndex)
      for (const c of cands) {
        const s = stem(c)
        if (!variants.has(s)) variants.set(s, 0.68)
        corrected.push({ from: tok, to: c })
      }
      if (cands.length) fixed = cands[0]
    }
    tokenFixes.set(rawTok, fixed)
    groups.push({ kind: 'token', token: tok, variants, weight: 1 })
  }
  const fixedNorm = tokenFixes.size
    ? norm
        .split(' ')
        .map((w) => tokenFixes.get(w) ?? TYPO_HINTS[w] ?? w)
        .join(' ')
    : norm
  if (fixedNorm !== norm) {
    concepts = unique([...concepts, ...matchConcepts(fixedNorm, engine.conceptMatchers, 'query')])
  }
  const conceptGroups = concepts.map((id) => ({ kind: 'concept', id, weight: CONCEPT_WEIGHT }))
  const allGroups = [...groups, ...conceptGroups]
  const totalWeight = allGroups.reduce((a, g) => a + g.weight, 0)
  // Phrase bonus candidates: contiguous normalised content tokens (2-4 words)
  const phrase = tokens.join(' ')
  return {
    norm,
    fixedNorm,
    normPadded,
    tokens,
    groups,
    conceptGroups,
    allGroups,
    totalWeight,
    concepts,
    phrase,
    corrected,
  }
}

// ---------- engine -----------------------------------------------------------

export function buildEngine(index) {
  const conceptMatchers = makeConceptMatchers()
  const statutes = index.statutes ?? {}
  const statutesByNorm = new Map()
  const docsRaw = index.docs ?? []

  // Parse subsections once per statute code.
  const subsectionCache = new Map()
  function subsectionsFor(code, text) {
    if (!code) return []
    if (!subsectionCache.has(code)) {
      const parsed = parseSubsections(text ?? '', code)
      subsectionCache.set(
        code,
        parsed.map((s) => ({
          label: s.label,
          text: s.text,
          stems: new Set(tokenize(s.text).filter((t) => !STOPWORDS.has(t)).map(stem)),
        })),
      )
    }
    return subsectionCache.get(code)
  }

  const docs = docsRaw.map((d, index) => {
    const st = d.ksaCode ? statutes[d.ksaCode] : null
    const sections = d.ksaCode ? subsectionsFor(d.ksaCode, st?.text ?? '') : []
    const fields = {
      title: normalizeText(d.title ?? ''),
      aliases: normalizeText((d.aliases ?? []).join(' . ')),
      elements: normalizeText((d.elements ?? []).join(' . ')),
      notes: normalizeText(d.quickNotes ?? ''),
      sub: normalizeText(d.subCategory ?? ''),
      statuteTitle: normalizeText(st?.title ?? ''),
      statuteText: normalizeText(st?.text ?? ''),
      referenceText: normalizeText(d.referenceText ?? ''),
    }
    const combined = [fields.title, fields.aliases, fields.elements, fields.notes, fields.sub, fields.statuteTitle, fields.statuteText, fields.referenceText].join(' ')
    const normalizedDoc = normalizeText(combined)
    // Concept detection for documents uses the record head (title, aliases,
    // elements, notes, subcategory, statute caption), not the full statutory
    // body: a passing mention deep in an unrelated statute must not turn that
    // statute into a match for the concept.
    const headSource = [fields.title, fields.aliases].join(' ')
    const docConcepts = new Set(matchConcepts(normalizeText(headSource), conceptMatchers, 'doc'))
    const titleStems = new Set(tokenize(fields.title).filter((t) => !STOPWORDS.has(t)).map(stem))
    const aliasStems = new Set(tokenize(fields.aliases).filter((t) => !STOPWORDS.has(t) && t !== '.').map(stem))
    const aliasNorms = (d.aliases ?? []).map((a) => normalizeText(a)).filter(Boolean)

    const addTokens = (text, weight, tf, cap = 4) => {
      if (!text) return
      const counts = new Map()
      for (const t of text.split(' ')) {
        if (!t || STOPWORDS.has(t)) continue
        if (t.length < 2 && !/\d/.test(t)) continue
        const s = stem(t)
        counts.set(s, (counts.get(s) ?? 0) + 1)
      }
      for (const [s, c] of counts) tf.set(s, (tf.get(s) ?? 0) + Math.min(c, cap) * weight)
    }
    const tf = new Map()
    addTokens(fields.title, 3.2, tf)
    addTokens(fields.aliases, 2.6, tf)
    addTokens(fields.elements, 0.8, tf)
    addTokens(fields.notes, 0.9, tf)
    addTokens(fields.sub, 0.45, tf)
    addTokens(fields.statuteTitle, 1.8, tf)
    addTokens(fields.statuteText, 0.65, tf, 3)
    addTokens(fields.referenceText, 0.85, tf, 3)
    let length = 0
    for (const v of tf.values()) length += v

    return {
      index,
      id: d.id,
      doc: d,
      code: d.ksaCode || '',
      codeNorm: normCode(d.ksaCode || d.citySection || ''),
      cityNorm: String(d.citySection ?? '').toLowerCase().replace(/[\s.]+/g, ''),
      cityOrdinanceNorm: String(d.ordinance ?? '').toLowerCase().replace(/[^a-z0-9/]/g, ''),
      tf,
      length,
      fields,
      normalizedDoc,
      paddedDoc: ` ${normalizedDoc} `,
      concepts: docConcepts,
      titleStems,
      aliasStems,
      aliasNorms,
      subsections: sections,
      st,
      ref: statutes[d.ksaCode] ?? null,
    }
  })

  const N = docs.length || 1
  const df = new Map()
  const conceptDf = new Map()
  let totalLength = 0
  for (const d of docs) {
    totalLength += d.length
    for (const term of d.tf.keys()) df.set(term, (df.get(term) ?? 0) + 1)
    for (const c of d.concepts) conceptDf.set(c, (conceptDf.get(c) ?? 0) + 1)
  }
  const avgdl = totalLength / N || 1
  const idf = (term) => {
    const n = df.get(term) ?? 0
    return Math.log(1 + (N - n + 0.5) / (n + 0.5))
  }
  const conceptIdf = (id) => {
    const n = conceptDf.get(id) ?? 0
    return Math.log(1 + (N - n + 0.5) / (n + 0.5))
  }

  // Code lookup maps (normalised full code and base code).
  const codeMap = new Map()
  for (const d of docs) {
    if (!d.doc.ksaCode) continue
    const n = normCode(d.doc.ksaCode)
    if (!codeMap.has(n)) codeMap.set(n, d.doc.ksaCode)
  }
  // Include statute keys not currently tied to an offense card too.
  for (const code of Object.keys(statutes)) {
    const n = normCode(code)
    if (!codeMap.has(n)) codeMap.set(n, code)
  }

  // Vocabulary for typo tolerance (raw words from documents + synonym keys).
  const vocabRawSet = new Set()
  for (const d of docs) {
    for (const text of [d.fields.title, d.fields.aliases, d.fields.elements, d.fields.notes, d.fields.sub, d.fields.statuteTitle, d.fields.statuteText]) {
      for (const t of text.split(' ')) {
        if (t.length >= 4 && !STOPWORDS.has(t) && !/^\d+$/.test(t)) vocabRawSet.add(t)
      }
    }
  }
  for (const k of Object.keys(SYNONYMS)) {
    const n = normalizeText(k)
    if (n && !n.includes(' ') && n.length >= 4) vocabRawSet.add(n)
  }
  for (const k of Object.keys(TYPO_HINTS)) if (k.length >= 3) vocabRawSet.add(k)
  const vocabRaw = vocabRawSet
  const vocabStems = new Set()
  for (const w of vocabRaw) vocabStems.add(stem(w))
  const trigramIndex = makeTrigramIndex(vocabRaw)

  const engine = {
    index,
    docs,
    statutes,
    codeMap,
    conceptMatchers,
    vocabRaw,
    vocabStems,
    trigramIndex,
    stats: { docs: docs.length, terms: df.size, avgdl },
    search(query, opts = {}) {
      return runSearch(query, opts, engine, {
        docs,
        statutes,
        codeMap,
        idf,
        conceptIdf,
        avgdl,
        N,
      })
    },
  }
  return engine
}

// ---------- search ------------------------------------------------------------

function poolPredicate(filter, favorites, favoritesSet, scope) {
  const scoped = !!(scope && !scope.searchAll)
  const chapters = scoped && Array.isArray(scope.chapters) ? new Set(scope.chapters.map(String)) : null
  const agencies = scoped && Array.isArray(scope.agencies) ? new Set(scope.agencies.map(String)) : null
  return (d) => {
    if (filter === 'Favorites' && !favoritesSet.has(d.id)) return false
    else if (filter === 'Traffic' && d.doc.category !== 'Traffic') return false
    else if (filter === 'Criminal' && d.doc.category !== 'Criminal') return false
    else if (filter === 'City Ordinances' && d.doc.subCategory !== 'Atchison City Ordinances') return false
    else if (filter === 'K.A.R.' && d.doc.referenceType !== 'kar') return false
    else if (filter === 'KDWP' && d.doc.referenceType !== 'kdwp') return false
    else if (filter === 'Case Law' && d.doc.referenceType !== 'case_law') return false
    else if (filter === 'Federal' && d.doc.referenceType !== 'federal') return false
    if (chapters && d.doc.ksaCode) {
      const chapter = String(d.doc.ksaCode).toLowerCase().split('-')[0]
      if (!chapters.has(chapter)) return false
    }
    if (agencies && d.doc.referenceType === 'kar') {
      const source = String(d.doc.referenceId ?? d.doc.referenceCitation ?? '')
      const m = source.match(/(\d+)-/) || String(d.doc.referenceCitation ?? '').match(/(?:K\.?\s*A\.?\s*R\.?\s*)?(\d+)-/i)
      if (m && !agencies.has(String(Number.parseInt(m[1], 10)))) return false
    }
    return true
  }
}

function runSearch(rawQuery, opts, engine, ctx) {
  const { docs, codeMap, idf, conceptIdf, avgdl, N } = ctx
  const now = opts.now ?? Date.now()
  const filter = opts.filter ?? 'All'
  const favorites = opts.favorites ?? []
  const favoritesSet = new Set(favorites)
  const raw = String(rawQuery ?? '')
  const trimmed = raw.trim()
  if (!trimmed) {
    return { query: raw, mode: 'empty', natural: false, exactCitation: false, results: [], noRelevant: false, totalConsidered: 0 }
  }

  // Published case-law docket number exact lookup.
  const caseNo = trimmed.match(/^(?:no\.?\s*)?(\d{4,6})\s*\.?$/i)
  if (caseNo) {
    const wantedId = `case:${caseNo[1]}`
    const exactPool = poolPredicate(filter, favorites, favoritesSet)
    const exactCases = docs.filter((d) => d.doc.referenceType === 'case_law' && String(d.doc.referenceId ?? '').toLowerCase() === wantedId && exactPool(d))
    if (exactCases.length) {
      return {
        query: raw, mode: 'exact', natural: false, exactCitation: true,
        results: exactCases.map((d) => ({ id: d.id, code: '', title: d.doc.title, docIndex: d.index, score: EXACT_SCORE, lexicalScore: 0, exact: true, matchedSubsections: [], futureEffective: false, effectiveDate: null, repealed: false })),
        noRelevant: false, totalConsidered: exactCases.length, unknownCitation: false,
      }
    }
  }

  // Administrative regulation exact citation must run before KSA citation
  // parsing, because a K.A.R. number also looks like a dashed numeral.
  const karCite = trimmed.match(/^(?:k\.?\s*a\.?\s*r\.?\s*)?(115-\d+[a-z]?-\d+[a-z]?)\s*\.?$/i)
  if (karCite) {
    const wantedId = `kar:${karCite[1].toLowerCase()}`
    const exactPool = poolPredicate(filter, favorites, favoritesSet)
    const exactRefs = docs.filter((d) => d.doc.referenceType === 'kar' && String(d.doc.referenceId ?? '').toLowerCase() === wantedId && exactPool(d))
    return {
      query: raw,
      mode: 'exact',
      natural: false,
      exactCitation: true,
      results: exactRefs.map((d) => ({
        id: d.id,
        code: '',
        title: d.doc.title,
        docIndex: d.index,
        score: EXACT_SCORE,
        lexicalScore: 0,
        exact: true,
        matchedSubsections: [],
        futureEffective: false,
        effectiveDate: null,
        repealed: false,
      })),
      noRelevant: exactRefs.length === 0,
      totalConsidered: exactRefs.length,
      unknownCitation: false,
    }
  }

  const normalizedForNegation = normalizeText(trimmed)
  if (!extractCitations(trimmed).length && NO_OFFENSE_PATTERNS.some((re) => re.test(normalizedForNegation))) {
    return {
      query: raw,
      mode: 'natural',
      natural: true,
      exactCitation: false,
      results: [],
      noRelevant: true,
      totalConsidered: 0,
      negated: true,
    }
  }

  const citations = extractCitations(trimmed)
  const resolved = resolveCitationCandidates(citations, codeMap, docs)
  const referenceIntent = REFERENCE_INTENT_PATTERN.test(trimmed) || /\b115-\d+[a-z]?-\d+[a-z]?\b/.test(trimmed) || /\b\d{5,6}\b/.test(trimmed)
  const q = buildQuery(trimmed, engine)
  const hasLexical = q.groups.length > 0
  const hasConcepts = q.conceptGroups.length > 0
  const isExactOnly = citations.length > 0 && !hasLexical && !hasConcepts
  const unknownCitation = resolved.unknown && !resolved.exactDocs.length

  if (unknownCitation && !hasLexical && !hasConcepts) {
    return {
      query: raw,
      mode: 'exact',
      natural: false,
      exactCitation: true,
      results: [],
      noRelevant: true,
      unknownCitation: true,
      totalConsidered: 0,
    }
  }

  const exactCitationPool = poolPredicate(filter, favorites, favoritesSet)
  const inPool = poolPredicate(filter, favorites, favoritesSet, opts.scope)
  const results = []
  const resultByIndex = new Map()

  // Exact citation matches always rank first.
  if (resolved.exactDocs.length) {
    // preserve docs order among duplicates but keep requested citation order
    const ordered = [...resolved.exactDocs].sort((a, b) => a.docIndex - b.docIndex)
    for (const e of ordered) {
      const d = docs[e.docIndex]
      if (!exactCitationPool(d)) continue
      const st = d.ref
      const item = {
        id: d.id,
        code: d.code,
        title: d.doc.title,
        docIndex: e.docIndex,
        score: EXACT_SCORE - (e.subsectionExists === false ? 0.5 : 0),
        lexicalScore: 0,
        exact: true,
        matchedSubsections: e.matchedSubsections ?? [],
        requestedSubsections: e.requestedSubsections,
        subsectionExists: e.subsectionExists,
        futureEffective: isFutureEffective(st?.effectiveDate, now) || !!st?.upcoming,
        effectiveDate: st?.effectiveDate ?? null,
        repealed: !!st?.repealed,
      }
      results.push(item)
      resultByIndex.set(e.docIndex, item)
    }
  }

  // Pure citation with no other intent: do not append fuzzy noise.
  if (isExactOnly) {
    return {
      query: raw,
      mode: 'exact',
      natural: false,
      exactCitation: true,
      results: results.sort((a, b) => b.score - a.score || a.docIndex - b.docIndex),
      noRelevant: results.length === 0,
      totalConsidered: results.length,
      unknownCitation: resolved.unknown,
    }
  }

  // City section exact match (e.g. "7/40", "Ord. 6667 12").
  const compactQuery = trimmed.toLowerCase().replace(/[^a-z0-9/]+/g, '')
  if (compactQuery.length <= 24 && q.groups.length <= 1) {
    for (const d of docs) {
      if (!inPool(d) || resultByIndex.has(d.index)) continue
      if (!d.doc.citySection) continue
      const sec = d.cityNorm
      const ord = d.cityOrdinanceNorm
      if (compactQuery === sec || compactQuery === `${ord}${sec}` || compactQuery === `${ord}section${sec}` || compactQuery === `ord${ord}${sec}`) {
        const st = d.ref
        const item = {
          id: d.id,
          code: d.code,
          title: d.doc.title,
          docIndex: d.index,
          score: EXACT_SCORE - 1,
          lexicalScore: 0,
          exact: true,
          matchedSubsections: [],
          futureEffective: isFutureEffective(st?.effectiveDate, now) || !!st?.upcoming,
          effectiveDate: st?.effectiveDate ?? null,
          repealed: !!st?.repealed,
        }
        results.push(item)
        resultByIndex.set(d.index, item)
      }
    }
  }

  const minCoverage = opts.minCoverage ?? DEFAULT_MIN_COVERAGE
  const minScore = opts.minScore ?? DEFAULT_MIN_SCORE
  const k1 = 1.2
  const b = 0.55
  const scored = []
  const queryStems = new Set()
  for (const g of q.groups) for (const v of g.variants.keys()) queryStems.add(v)

  for (const d of docs) {
    if (!inPool(d)) continue
    if (resultByIndex.has(d.index)) continue
    if (d.doc.referenceType && !['K.A.R.', 'KDWP', 'Case Law', 'Federal', 'Favorites'].includes(filter) && !referenceIntent) continue

    let score = 0
    let lex = 0
    let matchedWeight = 0
    let matchedTokens = 0
    let matchedConcepts = 0

    // Token groups
    for (const g of q.groups) {
      let best = 0
      for (const [variant, vw] of g.variants) {
        const tf = d.tf.get(variant)
        if (!tf) continue
        const id = idf(variant)
        if (id <= 0) continue
        const contrib = id * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * d.length) / avgdl))) * vw
        if (contrib > best) best = contrib
      }
      if (best > 0) {
        lex += best
        matchedWeight += g.weight
        matchedTokens++
      }
    }

    // Concept groups
    let conceptScore = 0
    for (const g of q.conceptGroups) {
      if (d.concepts.has(g.id)) {
        const cidf = conceptIdf(g.id)
        conceptScore += g.weight * cidf
        matchedWeight += g.weight
        matchedConcepts++
      }
    }
    lex += conceptScore

    // Phrase bonus for exact contiguous word sequences (2-4 content tokens).
    let phraseBonus = 0
    let phraseHits = 0
    if (q.tokens.length >= 2) {
      const ngrams = []
      for (let n = Math.min(4, q.tokens.length); n >= 2; n--) {
        for (let i = 0; i + n <= q.tokens.length; i++) {
          ngrams.push(q.tokens.slice(i, i + n).join(' '))
        }
      }
      let added = 0
      for (const ng of ngrams) {
        if (added >= 2) break
        if (d.paddedDoc.includes(` ${ng} `)) {
          phraseBonus += 2.5
          added++
          phraseHits++
        }
      }
    }
    // Title / alias proximity bonuses: a record whose own heading or
    // street alias covers the query outranks one that only mentions the
    // words somewhere in the statutory body.
    let titleMatched = 0
    let aliasMatched = 0
    for (const g of q.groups) {
      let inTitle = false
      let inAlias = false
      for (const variant of g.variants.keys()) {
        if (d.titleStems.has(variant)) inTitle = true
        if (d.aliasStems.has(variant)) inAlias = true
      }
      if (inTitle) titleMatched++
      if (inAlias) aliasMatched++
    }
    const titleRatio = q.groups.length ? titleMatched / q.groups.length : 0
    // How much of the record's own title is covered by the query. A short
    // generic heading ("Theft") should beat a long narrow one that happens to
    // contain the same words plus an incidental place or device name.
    let titleCovered = 0
    for (const s of d.titleStems) if (queryStems.has(s)) titleCovered++
    const titlePrecision = d.titleStems.size ? titleCovered / d.titleStems.size : 0
    const titleBonus =
      titleRatio * 5.5 +
      titlePrecision * 5 +
      (q.groups.length > 0 && (d.fields.title === q.norm || d.fields.title === q.fixedNorm) ? 5 : 0)
    const aliasExact = d.aliasNorms.includes(q.norm) || d.aliasNorms.includes(q.fixedNorm)
    const aliasBonus = (aliasExact ? 8 : 0) + (q.groups.length ? (aliasMatched / q.groups.length) * 2.5 : 0)
    const matchedHead = titleMatched > 0 || aliasMatched > 0 || matchedConcepts > 0 || phraseHits > 0
    score = lex + phraseBonus + titleBonus + aliasBonus

    const coverage = q.totalWeight > 0 ? matchedWeight / q.totalWeight : 0

    const allConceptsMatched = q.conceptGroups.length > 0 && matchedConcepts === q.conceptGroups.length
    const qualifies =
      (matchedTokens > 0 || matchedConcepts > 0) &&
      matchedHead &&
      (q.conceptGroups.length === 0 || matchedConcepts > 0) &&
      (coverage >= minCoverage || allConceptsMatched) &&
      score >= minScore
    if (!qualifies) continue

    const st = d.ref
    scored.push({
      id: d.id,
      code: d.code,
      title: d.doc.title,
      docIndex: d.index,
      score,
      lexicalScore: Number(lex.toFixed(3)),
      coverage: Number(coverage.toFixed(3)),
      titleRatio: Number(titleRatio.toFixed(3)),
      exact: false,
      matchedSubsections: [],
      futureEffective: isFutureEffective(st?.effectiveDate, now) || !!st?.upcoming,
      effectiveDate: st?.effectiveDate ?? null,
      repealed: !!st?.repealed,
      _matchedTokens: matchedTokens,
      _matchedConcepts: matchedConcepts,
    })
  }

  if (scored.length) {
    scored.sort((a, b2) => b2.score - a.score || a.docIndex - b2.docIndex)
    const top = scored[0].score
    const cutoff = Math.max(minScore, top * (opts.relativeCutoff ?? 0.65))
    let kept = scored.filter((r) => r.score >= cutoff).slice(0, opts.limit ?? 40)
    // Subsection matching metadata for returned docs.
    for (const r of kept) {
      const d = docs[r.docIndex]
      if (d.subsections.length > 1) {
        const labels = []
        let bestSub = null
        let bestCount = 0
        for (const sub of d.subsections) {
          let count = 0
          for (const g of q.groups) {
            for (const variant of g.variants.keys()) {
              if (sub.stems.has(variant)) {
                count++
                break
              }
            }
          }
          if (count > bestCount) {
            bestCount = count
            bestSub = sub.label
          }
        }
        // Only claim a subsection match when the query actually covers more
        // than a stray word and the subsection shares at least 2 terms (or
        // the whole query is one term).
        if (bestSub && (bestCount >= 2 || (q.groups.length === 1 && bestCount === 1))) {
          labels.push(bestSub)
        }
        // For exact requested subsections already handled above.
        if (r.requestedSubsections?.length && r.matchedSubsections?.length) {
          r.matchedSubsections = unique([...r.matchedSubsections, ...labels])
        } else r.matchedSubsections = labels
      }
      delete r._matchedTokens
      delete r._matchedConcepts
    }
    results.push(...kept)
  }

  results.sort((a, b2) => b2.score - a.score || a.docIndex - b2.docIndex)
  const exactPresent = results.some((r) => r.exact)
  const natural = hasConcepts || q.tokens.length >= 3 || /\b(?:did|does|has|have|was|were|ran|rolled|crossed|punched|stole|driving|someone|driver|vehicle|dog)\b/.test(q.norm) || /[.?!]$/.test(trimmed)
  return {
    query: raw,
    mode: exactPresent ? (isExactOnly ? 'exact' : 'mixed') : 'natural',
    natural: exactPresent && isExactOnly ? false : natural || !exactPresent,
    exactCitation: citations.length > 0,
    results,
    noRelevant: results.length === 0,
    totalConsidered: scored.length + resolved.exactDocs.length,
    correctedTerms: q.corrected,
    concepts: q.concepts,
  }
}

export default { buildEngine, normalizeText, tokenize, stem, extractCitations, parseSubsections, chicagoToday, isFutureEffective }
