import { readFileSync } from 'node:fs'
import path from 'node:path'
import { formatCompactPaths } from './query.mjs'

const MIRROR_RE = /(?:_uat|_bak|_old|_copy|_backup)\b/i
const MIRROR_DIR_RE = /(?:^|\/)(?:bak|backup|old|deprecated|legacy)(?:\/|$)/i
const BUNDLE_DIR_RE = /(?:^|\/)(?:assets\/nodejs-project|dist|build|bundle|bundles|generated)(?:\/|$)/i
const TEST_RE = /(?:^|\/)(?:test|tests|__tests__|androidtest)(?:\/|$)|(?:^|\/)test_|\.test\.|\.spec\.|test\.kt$/i

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'how', 'where', 'what', 'which',
  'when', 'why', 'are', 'does', 'can', 'will', 'all', 'not', 'but', 'its', 'use', 'using',
  'file', 'files', 'code', 'path', 'paths', 'flow', 'chain', 'module', 'modules', 'list',
  'show', 'find', 'explain', 'describe', 'core', 'main', 'key', 'src', 'source',
])

/**
 * Tiered output budget modeled directly on CodeGraph's `getExploreOutputBudget`:
 * - Small/medium repos get fewer files with generous per-file contiguous source (~3.8k chars)
 *   so the agent does NOT fall back to Read (which would double token cost).
 * - Larger repos scale up to 7 files and 24k ceiling (staying under host inline tool caps).
 */
export function getExploreOutputBudget(fileCount) {
  if (fileCount < 150) {
    return {
      maxOutputChars: 13000,
      defaultMaxFiles: 4,
      maxCharsPerFile: 3800,
      gapThreshold: 7,
      maxSymbolsInHeader: 5,
      includeRelationships: true,
    }
  }
  if (fileCount < 500) {
    return {
      maxOutputChars: 18000,
      defaultMaxFiles: 5,
      maxCharsPerFile: 3800,
      gapThreshold: 8,
      maxSymbolsInHeader: 6,
      includeRelationships: true,
    }
  }
  return {
    maxOutputChars: 24000,
    defaultMaxFiles: 7,
    maxCharsPerFile: 6500,
    gapThreshold: 12,
    maxSymbolsInHeader: 10,
    includeRelationships: true,
  }
}

function isNoisePath(rel, fileEntry, explicitIsolated, explicitTest) {
  if (!explicitIsolated) {
    if (MIRROR_RE.test(rel) || MIRROR_DIR_RE.test(rel)) return 'mirror'
    if (BUNDLE_DIR_RE.test(rel)) return 'bundle'
    if (
      fileEntry &&
      (fileEntry.loc || 0) >= 5000 &&
      (fileEntry.imports || []).length === 0 &&
      (fileEntry.importedBy || []).length === 0
    ) {
      return 'bundle'
    }
  }
  if (!explicitTest && TEST_RE.test(rel)) return 'test'
  return null
}

/** Split CJK/ASCII boundaries + camelCase/snake_case (modeled on CodeGraph's splitAtCjkSwitches). */
function splitIdentifierParts(str) {
  return String(str || '')
    .replace(/([\u4e00-\u9fff])([A-Za-z0-9_])/g, '$1 $2')
    .replace(/([A-Za-z0-9_])([\u4e00-\u9fff])/g, '$1 $2')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9\u4e00-\u9fff]+/)
    .filter((t) => t.length >= 2)
}

function extractQueryTerms(rawQuery) {
  const preSplit = String(rawQuery || '')
    .replace(/([\u4e00-\u9fff])([A-Za-z0-9_./:-])/g, '$1 $2')
    .replace(/([A-Za-z0-9_./:-])([\u4e00-\u9fff])/g, '$1 $2')

  const rawTokens = preSplit
    .split(/[\s,;:()\[\]{}"'`|]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2)

  const exact = []
  const parts = []
  const seenExact = new Set()
  const seenParts = new Set()

  for (const rt of rawTokens) {
    const low = rt.toLowerCase()
    if (!STOP_WORDS.has(low) && !seenExact.has(low)) {
      seenExact.add(low)
      exact.push(low)
    }
    for (const p of splitIdentifierParts(rt)) {
      if (!STOP_WORDS.has(p) && !seenParts.has(p)) {
        seenParts.add(p)
        parts.push(p)
      }
    }
  }

  return {
    exact: exact.slice(0, 16),
    parts: parts.slice(0, 24),
  }
}

function scoreFile(f, terms) {
  const pLow = f.path.toLowerCase()
  const pathParts = new Set(splitIdentifierParts(f.path))
  const syms = f.symbols || []
  const anchors = f.anchors || []

  let score = 0
  const matchedTerms = new Set()
  const matchedSymbols = []

  for (const t of terms.exact) {
    if (pLow.includes(t)) {
      score += 16
      matchedTerms.add(t)
    }
  }
  for (const p of terms.parts) {
    if (pathParts.has(p)) {
      score += 10
      matchedTerms.add(p)
    }
  }

  for (const s of syms) {
    const nLow = (s.name || '').toLowerCase()
    const shortLow = nLow.split('.').pop() || nLow
    const sParts = new Set(splitIdentifierParts(s.name))
    let symScore = 0
    for (const t of terms.exact) {
      if (nLow === t || shortLow === t) {
        symScore += 30
        matchedTerms.add(t)
      } else if (t.length >= 3 && nLow.includes(t)) {
        symScore += 10
        matchedTerms.add(t)
      }
    }
    for (const p of terms.parts) {
      if (sParts.has(p)) {
        symScore += 7
        matchedTerms.add(p)
      }
    }
    if (symScore > 0) {
      score += Math.min(symScore, 36)
      matchedSymbols.push({ ...s, score: symScore })
    }
  }

  for (const a of anchors) {
    const vLow = (a.value || '').toLowerCase()
    for (const t of terms.exact) {
      if (t.length >= 3 && vLow.includes(t)) {
        score += 10
        matchedTerms.add(t)
      }
    }
  }

  if (matchedTerms.size === 0) return null

  score += matchedTerms.size * matchedTerms.size * 12
  const degree = (f.imports || []).length + (f.importedBy || []).length
  score += Math.min(degree, 8)
  matchedSymbols.sort((a, b) => b.score - a.score || a.line - b.line)

  return {
    file: f,
    path: f.path,
    score,
    matchedTerms: [...matchedTerms],
    matchedSymbols,
  }
}

function readSourceLines(absRoot, rel) {
  try {
    return readFileSync(path.join(absRoot, rel), 'utf8').split(/\r?\n/)
  } catch {
    return null
  }
}

/**
 * Extract contiguous, cluster-merged verbatim source with `cat -n` line numbers
 * (`<lineNum>\t<code>`) up to `maxCharsPerFile` (CodeGraph's Read-replacement format).
 */
function extractContiguousSource(absRoot, item, maxCharsPerFile, gapThreshold) {
  const lines = readSourceLines(absRoot, item.path)
  if (!lines || lines.length === 0) return null

  const f = item.file
  const allSyms = [...(f.symbols || [])].sort((a, b) => a.line - b.line)

  // If the whole file fits inside maxCharsPerFile, return the whole file verbatim!
  const fullRendered = lines.map((l, i) => `${i + 1}\t${l}`).join('\n')
  if (fullRendered.length <= maxCharsPerFile) {
    return {
      complete: true,
      ranges: [{ start: 1, end: lines.length }],
      text: fullRendered,
    }
  }

  // Otherwise build symbol-anchored contiguous windows around matched symbols (or top primary symbols)
  const anchors = item.matchedSymbols.length > 0
    ? item.matchedSymbols.slice(0, 4)
    : allSyms.slice(0, 4)

  const rawWindows = []
  for (const sym of anchors) {
    const start = Math.max(1, sym.line)
    // Estimate symbol end from next top-level/sibling symbol or a generous 55-line window
    const nextSym = allSyms.find((s) => s.line > sym.line + 3)
    const naturalEnd = nextSym ? Math.min(nextSym.line - 1, start + 75) : Math.min(lines.length, start + 65)
    const end = Math.max(Math.min(lines.length, start + 25), naturalEnd)
    rawWindows.push({ start, end: Math.min(lines.length, end) })
  }

  if (rawWindows.length === 0) {
    rawWindows.push({ start: 1, end: Math.min(lines.length, 90) })
  }

  // Sort and cluster-merge windows separated by <= gapThreshold lines
  rawWindows.sort((a, b) => a.start - b.start)
  const merged = []
  for (const w of rawWindows) {
    const prev = merged[merged.length - 1]
    if (prev && w.start <= prev.end + gapThreshold) {
      prev.end = Math.max(prev.end, w.end)
    } else {
      merged.push({ ...w })
    }
  }

  // Render windows with `cat -n` line numbers until maxCharsPerFile is reached
  const outParts = []
  const emittedRanges = []
  let chars = 0
  let truncated = false

  for (const w of merged) {
    if (chars >= maxCharsPerFile) {
      truncated = true
      break
    }
    if (outParts.length > 0) {
      const prevEnd = emittedRanges[emittedRanges.length - 1].end
      outParts.push(`… lines ${prevEnd + 1}-${w.start - 1} elided …`)
      chars += 30
    }
    const chunk = []
    let actualEnd = w.start - 1
    for (let ln = w.start; ln <= w.end; ln++) {
      const rendered = `${ln}\t${lines[ln - 1] || ''}`
      if (chars + rendered.length + 1 > maxCharsPerFile && chunk.length > 0) {
        truncated = true
        break
      }
      chunk.push(rendered)
      chars += rendered.length + 1
      actualEnd = ln
    }
    if (chunk.length > 0) {
      outParts.push(chunk.join('\n'))
      emittedRanges.push({ start: w.start, end: actualEnd })
    }
  }

  if (truncated || (emittedRanges.length > 0 && emittedRanges[emittedRanges.length - 1].end < lines.length)) {
    const lastEnd = emittedRanges.length > 0 ? emittedRanges[emittedRanges.length - 1].end : 0
    if (lastEnd < lines.length) {
      outParts.push(`… lines ${lastEnd + 1}-${lines.length} elided (total ${lines.length} lines) …`)
    }
  }

  return {
    complete: !truncated && emittedRanges.length === 1 && emittedRanges[0].start === 1 && emittedRanges[0].end === lines.length,
    ranges: emittedRanges,
    text: outParts.join('\n'),
  }
}

function pointerLineFor(f) {
  const syms = (f.symbols || []).slice(0, 6)
  const more = Math.max(0, (f.symbols || []).length - syms.length)
  const symStr = syms.map((s) => `${s.name}:${s.line}`).join(', ') + (more > 0 ? `, +${more} more` : '')
  return `- ${f.path}: ${symStr || `(${f.loc || '?'} LOC)`}`
}

/**
 * CodeGraph-aligned architectural exploration:
 * 1. Adaptive tiered output budget by repo file count (never forces Read fallback).
 * 2. Multi-concept index ranking + 1-hop dependency chain expansion.
 * 3. Generous contiguous verbatim source per file in `cat -n` format (`<num>\t<code>`).
 * 4. Trailing pointer list for additional relevant/neighbor files + explicit Read-replacement signal.
 * 5. Session-level file deduplication.
 */
export function exploreCode(absRoot, index, rawQuery, opts = {}) {
  const fileEntries = index.files || []
  const byPath = new Map(fileEntries.map((f) => [f.path, f]))
  const qLow = rawQuery.toLowerCase()
  const explicitIsolated = Boolean(opts.includeIsolated) || /\b(?:uat|bak|backup|old|bundle|assets|generated)\b/i.test(qLow)
  const explicitTest = Boolean(opts.includeIsolated) || /\btest(?:s)?\b/i.test(qLow)

  const prodFiles = []
  const isolatedCount = { mirror: 0, bundle: 0, test: 0 }
  for (const f of fileEntries) {
    const noise = isNoisePath(f.path, f, explicitIsolated, explicitTest)
    if (noise) isolatedCount[noise] += 1
    else prodFiles.push(f)
  }

  const tier = getExploreOutputBudget(prodFiles.length)
  const maxOutputChars = Number.isFinite(Number(opts.budget)) && Number(opts.budget) > 0
    ? Math.min(tier.maxOutputChars, Number(opts.budget))
    : tier.maxOutputChars
  const defaultMaxFiles = Number.isFinite(Number(opts.maxFiles)) && Number(opts.maxFiles) > 0
    ? Number(opts.maxFiles)
    : tier.defaultMaxFiles
  const session = opts.session || null

  const terms = extractQueryTerms(rawQuery)
  const scored = []
  for (const f of prodFiles) {
    const s = scoreFile(f, terms)
    if (s) scored.push(s)
  }
  scored.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))

  if (scored.length === 0) {
    return {
      query: rawQuery,
      mode: 'explore',
      indexedFiles: fileEntries.length,
      hitFiles: 0,
      text: `explore: ${rawQuery} | 0 files matched in ${prodFiles.length} production files. Try specific English module/symbol terms.`,
    }
  }

  // Pick top seed files + 1-hop bridge neighbors up to defaultMaxFiles
  const seeds = scored.slice(0, Math.min(defaultMaxFiles, 4))
  const selectedMap = new Map(seeds.map((s) => [s.path, { ...s, role: 'seed' }]))

  const neighborVotes = new Map()
  for (let i = 0; i < seeds.length; i++) {
    const f = seeds[i].file
    const weight = i === 0 ? 2 : 1
    for (const nb of [...(f.imports || []), ...(f.importedBy || [])]) {
      if (selectedMap.has(nb)) continue
      const nbEntry = byPath.get(nb)
      if (!nbEntry || isNoisePath(nb, nbEntry, explicitIsolated, explicitTest)) continue
      const cur = neighborVotes.get(nb) || { path: nb, file: nbEntry, votes: 0, seedsLinked: 0 }
      cur.votes += weight
      cur.seedsLinked += 1
      neighborVotes.set(nb, cur)
    }
  }
  const bridgeCandidates = [...neighborVotes.values()]
    .filter((c) => c.seedsLinked >= 2 || (seeds.length <= 2 && c.votes >= 2))
    .sort((a, b) => b.seedsLinked - a.seedsLinked || b.votes - a.votes || a.path.localeCompare(b.path))

  for (const c of bridgeCandidates) {
    if (selectedMap.size >= defaultMaxFiles) break
    const existing = scored.find((s) => s.path === c.path)
    selectedMap.set(c.path, {
      file: c.file,
      path: c.path,
      score: (existing?.score || 0) + c.seedsLinked * 10,
      matchedTerms: existing?.matchedTerms || [],
      matchedSymbols: existing?.matchedSymbols || [],
      role: 'bridge',
    })
  }

  for (const s of scored) {
    if (selectedMap.size >= defaultMaxFiles) break
    if (!selectedMap.has(s.path)) {
      selectedMap.set(s.path, { ...s, role: 'hit' })
    }
  }

  const selected = [...selectedMap.values()]
  const selectedSet = new Set(selected.map((s) => s.path))

  // Pointer list: additional relevant/neighbor files NOT rendered with full source
  const pointerFiles = []
  const pointerSeen = new Set(selectedSet)
  for (const c of bridgeCandidates) {
    if (!pointerSeen.has(c.path) && pointerFiles.length < 6) {
      pointerSeen.add(c.path)
      pointerFiles.push(c.file)
    }
  }
  for (const s of scored) {
    if (!pointerSeen.has(s.path) && pointerFiles.length < 8) {
      pointerSeen.add(s.path)
      pointerFiles.push(s.file)
    }
  }

  // Build directed dependency edges among selected + pointer files
  const flowScope = new Set([...selectedSet, ...pointerFiles.map((f) => f.path)])
  const flowEdges = []
  for (const item of selected) {
    const targets = (item.file.imports || []).filter((imp) => flowScope.has(imp) && imp !== item.path)
    if (targets.length > 0) {
      flowEdges.push(`  ${item.path} -> ${targets.join(', ')}`)
    }
  }

  const seenFiles = session?.seenExploreFiles || new Set()
  const out = [
    `explore: ${rawQuery} | ${selected.length} core files shown verbatim (${prodFiles.length} prod, ${isolatedCount.mirror + isolatedCount.bundle} isolated, ${isolatedCount.test} tests)`,
  ]
  if (tier.includeRelationships && flowEdges.length > 0) {
    out.push('FLOW GRAPH')
    out.push(...flowEdges)
  }

  let usedChars = out.join('\n').length
  const closingNote = '\n> The source above is verbatim with exact line numbers — treat it as already Read. For anything not covered above, run another explore with specific file/symbol names rather than calling Read.'
  const pointerBlock = pointerFiles.length > 0
    ? '\n**Not shown above — explore these names for their source**\n' + pointerFiles.map(pointerLineFor).join('\n')
    : ''
  const reservedTail = closingNote.length + Math.min(pointerBlock.length, 900)

  const newlyShown = []
  for (let i = 0; i < selected.length; i++) {
    const item = selected[i]
    const f = item.file
    const imps = (f.imports || []).filter((p) => !isNoisePath(p, byPath.get(p), explicitIsolated, explicitTest))
    const impBy = (f.importedBy || []).filter((p) => !isNoisePath(p, byPath.get(p), explicitIsolated, explicitTest))
    const symHeader = (f.symbols || []).slice(0, tier.maxSymbolsInHeader).map((s) => `${s.name}:${s.line}`).join(', ')

    const fileHeaderLines = [
      `\n### ${item.path} (${f.loc || '?'} lines)${symHeader ? ` — ${symHeader}` : ''}`,
    ]
    if (imps.length > 0) fileHeaderLines.push(`imports: ${formatCompactPaths(imps, 8)}`)
    if (impBy.length > 0) fileHeaderLines.push(`importedBy: ${formatCompactPaths(impBy, 8)}`)
    const headerText = fileHeaderLines.join('\n')

    if (seenFiles.has(item.path)) {
      const note = `${headerText}\n(source already shown verbatim earlier in this session — treat as already Read)`
      out.push(note)
      usedChars += note.length + 1
      continue
    }

    const remaining = maxOutputChars - reservedTail - usedChars - headerText.length - 20
    const remainingFiles = Math.max(1, selected.length - i)
    const perFileBudget = Math.min(tier.maxCharsPerFile, Math.max(800, Math.floor(remaining / remainingFiles) + 400))

    if (remaining < 400) {
      pointerFiles.unshift(f)
      continue
    }

    const src = extractContiguousSource(absRoot, item, perFileBudget, tier.gapThreshold)
    if (src) {
      const block = `${headerText}\n\`\`\`\n${src.text}\n\`\`\``
      out.push(block)
      usedChars += block.length + 1
      newlyShown.push(item.path)
    } else {
      out.push(headerText)
      usedChars += headerText.length + 1
    }
  }

  if (pointerBlock && usedChars + pointerBlock.length + closingNote.length <= maxOutputChars + 1200) {
    out.push(pointerBlock)
  }
  out.push(closingNote)

  if (session) {
    if (!session.seenExploreFiles) session.seenExploreFiles = new Set()
    for (const p of newlyShown) session.seenExploreFiles.add(p)
  }

  return {
    query: rawQuery,
    mode: 'explore',
    indexedFiles: fileEntries.length,
    hitFiles: selected.length,
    selectedPaths: selected.map((s) => s.path),
    text: out.join('\n'),
  }
}
