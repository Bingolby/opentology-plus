import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import posixpath from 'node:path/posix'
import { writeIndex } from './indexer.mjs'
import { formatCompactPaths } from './query.mjs'
import { exploreCode } from './explore.mjs'

const MIRROR_RE = /(?:_uat|_bak|_old|_copy|_backup)\b/i
const MIRROR_DIR_RE = /(?:^|\/)(?:bak|backup|old|deprecated|legacy)(?:\/|$)/i
const BUNDLE_DIR_RE = /(?:^|\/)(?:assets\/nodejs-project|dist|build|bundle|bundles|generated)(?:\/|$)/i
const TEST_RE = /(?:^|\/)(?:test|tests|__tests__|androidtest)(?:\/|$)|(?:^|\/)test_|\.test\.|\.spec\.|test\.kt$/i
const COMMENT_ONLY_RE = /^\s*(?:#|\/\/|\*|\/\*)/
const STOP_TOKENS = new Set(['the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'how', 'where', 'what', 'which'])

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function createLocateSession() {
  return {
    seenGraphNotes: new Set(),
    calls: 0,
  }
}

function isMirrorPath(rel) {
  return MIRROR_RE.test(rel) || MIRROR_DIR_RE.test(rel)
}

function isBundlePath(rel, fileEntry) {
  if (BUNDLE_DIR_RE.test(rel)) return true
  if (
    fileEntry &&
    (fileEntry.loc || 0) >= 5000 &&
    (fileEntry.imports || []).length === 0 &&
    (fileEntry.importedBy || []).length === 0
  ) {
    return true
  }
  return false
}

function isTestPath(rel) {
  return TEST_RE.test(rel)
}

function hasNonAscii(s) {
  return /[^\x00-\x7F]/.test(s)
}

function stripOuterQuotes(s) {
  const t = s.trim()
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1)
  }
  return t
}

function classifyQuery(rawQuery) {
  let q = stripOuterQuotes(rawQuery.trim())
  if (!q) return { raw: q, kind: 'empty', tokens: [], literal: false }

  // Normalize common declaration prefixes (e.g. "class AgentEvent", "async def process_loop")
  // and trailing call parens (e.g. "AgentEvent(", "AgentEvent()", "App.run(") into clean symbols.
  const declMatch = q.match(
    /^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:class|def|function|fn|fun|interface|type|struct|enum|const|let|var|object|trait|protocol)\s+([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?)\s*(?:\(\s*\)|\(|:)?$/i,
  )
  if (declMatch) {
    q = declMatch[1]
  } else {
    const callMatch = q.match(/^([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?)\s*(?:\(\s*\)|\(|:)$/)
    if (callMatch) q = callMatch[1]
  }

  const qLow = q.toLowerCase()
  if (!q) return { raw: q, kind: 'empty', tokens: [], literal: false }

  if (/^[A-Za-z_$][\w$]*$/.test(q)) {
    return {
      raw: q,
      kind: 'ident',
      tokens: [q],
      literal: false,
      re: new RegExp(`(?<![A-Za-z0-9_$])${escapeRegExp(q)}(?![A-Za-z0-9_$])`),
    }
  }

  const dotMatch = q.match(/^([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)$/)
  if (dotMatch) {
    const [, lhs, rhs] = dotMatch
    return {
      raw: q,
      kind: 'dotted',
      lhs,
      rhs,
      tokens: [lhs, rhs],
      literal: false,
      re: new RegExp(`(?<![A-Za-z0-9_$])${escapeRegExp(lhs)}\\.${escapeRegExp(rhs)}(?![A-Za-z0-9_$])`),
      rhsRe: new RegExp(`\\.${escapeRegExp(rhs)}(?![A-Za-z0-9_$])`),
      lhsRe: new RegExp(`(?<![A-Za-z0-9_$])${escapeRegExp(lhs)}(?![A-Za-z0-9_$])`),
    }
  }

  if (/[\/\-:]/.test(q) || hasNonAscii(q)) {
    return {
      raw: q,
      kind: 'literal',
      needle: qLow,
      tokens: [q],
      literal: true,
    }
  }

  const tokens = [...new Set(
    q.split(/\s+/)
      .map((t) => t.replace(/^['"`(]+|['"`(),;:]+$/g, ''))
      .filter((t) => t.length >= 2 && !STOP_TOKENS.has(t.toLowerCase())),
  )].slice(0, 12)

  return {
    raw: q,
    kind: tokens.length === 1 ? 'ident' : 'multi',
    tokens,
    needle: qLow,
    literal: false,
    re: tokens.length === 1
      ? new RegExp(`(?<![A-Za-z0-9_$])${escapeRegExp(tokens[0])}(?![A-Za-z0-9_$])`)
      : null,
    tokenRes: tokens.map((t) => ({
      token: t,
      re: hasNonAscii(t) || /[\/\-:]/.test(t)
        ? null
        : new RegExp(`(?<![A-Za-z0-9_$])${escapeRegExp(t)}(?![A-Za-z0-9_$])`, 'i'),
      low: t.toLowerCase(),
    })),
  }
}

function getSymbolDefLines(fileEntry, parsed) {
  const defs = []
  const qLow = parsed.raw.toLowerCase()
  for (const s of fileEntry.symbols || []) {
    const nLow = s.name.toLowerCase()
    const shortLow = nLow.split('.').pop() || nLow
    if (parsed.kind === 'ident') {
      if (nLow === qLow || shortLow === qLow) defs.push({ name: s.name, kind: s.kind, line: s.line })
    } else if (parsed.kind === 'dotted') {
      if (nLow === qLow || nLow.endsWith(`.${parsed.rhs.toLowerCase()}`)) {
        if (nLow === qLow || s.name.startsWith(`${parsed.lhs}.`)) {
          defs.push({ name: s.name, kind: s.kind, line: s.line })
        }
      }
    } else if (parsed.kind === 'literal') {
      if (nLow.includes(qLow)) defs.push({ name: s.name, kind: s.kind, line: s.line })
    } else if (parsed.kind === 'multi') {
      for (const t of parsed.tokens) {
        const tl = t.toLowerCase()
        if (tl.length >= 3 && (nLow === tl || shortLow === tl)) {
          defs.push({ name: s.name, kind: s.kind, line: s.line })
          break
        }
      }
    }
  }
  return defs
}

function getAnchorMatches(fileEntry, parsed) {
  const hits = []
  const qLow = parsed.raw.toLowerCase()
  for (const a of fileEntry.anchors || []) {
    const vLow = (a.value || '').toLowerCase()
    if (parsed.kind === 'literal' || parsed.kind === 'ident') {
      if (vLow === qLow || vLow.includes(qLow)) hits.push(a)
    } else if (parsed.kind === 'multi') {
      if (parsed.tokens.some((t) => t.length >= 3 && vLow.includes(t.toLowerCase()))) hits.push(a)
    }
  }
  return hits
}

function loadIndexForLocate(absRoot, opts) {
  if (opts.index) return { index: opts.index, indexPath: opts.indexPath || null }
  const indexPath = opts.indexPath
    ? path.resolve(opts.indexPath)
    : path.join(absRoot, '.opentology-plus', 'index.json')
  if (!existsSync(indexPath)) {
    if (opts.autoScan === false) {
      throw new Error(`Index not found: ${indexPath}`)
    }
    return { index: writeIndex(absRoot, indexPath), indexPath }
  }
  return { index: JSON.parse(readFileSync(indexPath, 'utf8')), indexPath }
}

function scanLineHits(absRoot, index, parsed) {
  const fileEntries = index.files || []
  const byPath = new Map(fileEntries.map((f) => [f.path, f]))

  // For dotted A.b queries, check whether A is a defined Class/Object/Interface in index
  let lhsDefFiles = new Set()
  let lhsIsType = false
  if (parsed.kind === 'dotted') {
    for (const f of fileEntries) {
      for (const s of f.symbols || []) {
        if (s.name === parsed.lhs && ['Class', 'Object', 'Interface', 'Type'].includes(s.kind)) {
          lhsIsType = true
          lhsDefFiles.add(f.path)
        }
      }
    }
  }

  let degraded = false
  let usedGraphFallback = false
  const rawMatches = []

  const readLinesSafe = (rel) => {
    try {
      const full = path.join(absRoot, rel)
      return readFileSync(full, 'utf8').split(/\r?\n/)
    } catch {
      degraded = true
      return null
    }
  }

  const runPass = (mode) => {
    rawMatches.length = 0
    for (const f of fileEntries) {
      const lines = readLinesSafe(f.path)
      const defLines = getSymbolDefLines(f, parsed)
      const anchorHits = getAnchorMatches(f, parsed)
      const matchedLines = []
      let snippet = ''

      if (lines) {
        let importsLhsDef = false
        let mentionsLhs = false
        if (mode === 'dotted' && lhsIsType) {
          importsLhsDef = (f.imports || []).some((imp) => lhsDefFiles.has(imp)) || lhsDefFiles.has(f.path)
          if (!importsLhsDef) {
            mentionsLhs = lines.some((l) => !COMMENT_ONLY_RE.test(l) && parsed.lhsRe.test(l))
          }
        }

        for (let i = 0; i < lines.length; i++) {
          const line = lines[i]
          const isComment = COMMENT_ONLY_RE.test(line)
          if (mode === 'ident') {
            if (isComment) continue
            if (parsed.re.test(line)) {
              matchedLines.push(i + 1)
              if (!snippet) snippet = line.trim().slice(0, 96)
            }
          } else if (mode === 'dotted') {
            if (isComment) continue
            const hit = parsed.re.test(line) || (lhsIsType && (importsLhsDef || mentionsLhs) && parsed.rhsRe.test(line))
            if (hit) {
              matchedLines.push(i + 1)
              if (!snippet) snippet = line.trim().slice(0, 96)
            }
          } else if (mode === 'literal') {
            if (line.toLowerCase().includes(parsed.needle)) {
              matchedLines.push(i + 1)
              if (!snippet) snippet = line.trim().slice(0, 96)
            }
          } else if (mode === 'multi') {
            const low = line.toLowerCase()
            const allowComments = parsed.tokenRes.some((t) => hasNonAscii(t.token))
            if (!allowComments && isComment) continue
            const hit = parsed.tokenRes.some((t) => (t.re ? t.re.test(line) : low.includes(t.low)))
            if (hit) {
              matchedLines.push(i + 1)
              if (!snippet) snippet = line.trim().slice(0, 96)
            }
          }
        }
      } else {
        // Fallback to indexed data if source file unreadable
        const fallbackSet = new Set()
        for (const d of defLines) fallbackSet.add(d.line)
        for (const a of anchorHits) fallbackSet.add(a.line)
        const qLow = parsed.raw.toLowerCase()
        for (const c of f.calls || []) {
          if (`${c.caller} ${c.callee}`.toLowerCase().includes(qLow)) fallbackSet.add(c.line)
        }
        matchedLines.push(...[...fallbackSet].sort((a, b) => a - b))
      }

      if (matchedLines.length > 0 || (lines === null && (defLines.length > 0 || anchorHits.length > 0))) {
        rawMatches.push({
          file: f,
          path: f.path,
          lang: f.lang,
          lines: matchedLines,
          sites: matchedLines.length,
          defs: defLines,
          anchors: anchorHits,
          snippet,
          score: defLines.length * 10 + anchorHits.length * 8 + Math.min(matchedLines.length, 6),
        })
      }
    }
  }

  if (parsed.kind === 'ident') {
    runPass('ident')
  } else if (parsed.kind === 'dotted') {
    runPass('dotted')
  } else if (parsed.kind === 'literal') {
    runPass('literal')
    // Fallback: if exact literal with punctuation had 0 hits, try stripped tokens via graph/text
    if (rawMatches.length === 0) {
      const subTokens = parsed.raw.split(/[^a-zA-Z0-9_\u4e00-\u9fff]+/).filter((t) => t.length >= 2)
      if (subTokens.length >= 2) {
        parsed.tokenRes = subTokens.map((t) => ({
          token: t,
          re: hasNonAscii(t) ? null : new RegExp(`(?<![A-Za-z0-9_$])${escapeRegExp(t)}(?![A-Za-z0-9_$])`, 'i'),
          low: t.toLowerCase(),
        }))
        runPass('multi')
        if (rawMatches.length > 0) usedGraphFallback = true
      }
    }
  } else if (parsed.kind === 'multi') {
    runPass('multi')
  }

  // Last-resort graph index fallback if source scan returned 0
  if (rawMatches.length === 0 && parsed.tokens.length > 0) {
    const lowTerms = parsed.tokens.map((t) => t.toLowerCase()).filter((t) => t.length >= 2)
    for (const f of fileEntries) {
      const pLow = f.path.toLowerCase()
      const defs = (f.symbols || []).filter((s) => lowTerms.some((t) => s.name.toLowerCase().includes(t)))
      const anchors = (f.anchors || []).filter((a) => lowTerms.some((t) => (a.value || '').toLowerCase().includes(t)))
      const pathHit = lowTerms.some((t) => pLow.includes(t))
      if (defs.length > 0 || anchors.length > 0 || pathHit) {
        const lineSet = new Set([...defs.map((d) => d.line), ...anchors.map((a) => a.line)])
        rawMatches.push({
          file: f,
          path: f.path,
          lang: f.lang,
          lines: [...lineSet].sort((a, b) => a - b),
          sites: lineSet.size,
          defs,
          anchors,
          snippet: '',
          score: defs.length * 10 + anchors.length * 8 + (pathHit ? 4 : 0),
        })
      }
    }
    if (rawMatches.length > 0) usedGraphFallback = true
  }

  return { rawMatches, byPath, degraded, usedGraphFallback }
}

function classifyMatches(rawMatches, byPath, parsed, includeIsolated) {
  const qLow = parsed.raw.toLowerCase()
  const explicitIsolated =
    includeIsolated || /\b(?:uat|bak|backup|old|bundle|assets|generated)\b/i.test(qLow)
  const explicitTest = includeIsolated || /\btest(?:s)?\b/i.test(qLow)

  const hits = []
  const isolated = []
  const tests = []

  for (const m of rawMatches) {
    if (isMirrorPath(m.path) && !explicitIsolated) {
      isolated.push({ ...m, reason: 'mirror/backup' })
    } else if (isBundlePath(m.path, m.file) && !explicitIsolated) {
      isolated.push({ ...m, reason: 'generated bundle' })
    } else if (isTestPath(m.path) && !explicitTest) {
      tests.push(m)
    } else {
      hits.push(m)
    }
  }

  // Disambiguate unreferenced duplicate definitions among production hits
  if (!explicitIsolated && hits.length >= 2) {
    const defHits = hits.filter((m) => m.defs.length > 0)
    const groups = new Map()
    for (const m of defHits) {
      const defNames = [...new Set(m.defs.map((d) => d.name.split('.').pop()))]
      for (const dn of defNames) {
        const key = `${posixpath.basename(m.path)}::${dn}`
        if (!groups.has(key)) groups.set(key, [])
        groups.get(key).push(m)
      }
    }
    const demote = new Set()
    const hitPathSet = new Set(hits.map((m) => m.path))
    for (const members of groups.values()) {
      if (members.length < 2) continue
      const isLive = (m) => {
        const inEdges = (m.file.importedBy || []).length + (m.file.spawnedBy || []).length
        if (inEdges > 0) return true
        // Or imported by another production hit file
        return (m.file.importedBy || []).some((imp) => hitPathSet.has(imp) && !isMirrorPath(imp) && !isBundlePath(imp, byPath.get(imp)))
      }
      const liveMembers = members.filter(isLive)
      const deadMembers = members.filter((m) => !isLive(m))
      if (liveMembers.length > 0 && deadMembers.length > 0) {
        for (const dm of deadMembers) demote.add(dm.path)
      }
    }
    if (demote.size > 0) {
      const remaining = []
      for (const m of hits) {
        if (demote.has(m.path)) isolated.push({ ...m, reason: 'unreferenced copy - verify' })
        else remaining.push(m)
      }
      hits.length = 0
      hits.push(...remaining)
    }
  }

  // Sort: definitions first, then higher score, then path
  hits.sort((a, b) => {
    const da = a.defs.length > 0 ? 1 : 0
    const db = b.defs.length > 0 ? 1 : 0
    return db - da || b.score - a.score || a.path.localeCompare(b.path)
  })
  isolated.sort((a, b) => a.path.localeCompare(b.path))
  tests.sort((a, b) => a.path.localeCompare(b.path))

  return { hits, isolated, tests }
}

function buildGraphNotes(hits, isolated, tests, byPath, parsed, usedGraphFallback, session) {
  const hitPaths = new Set(hits.map((h) => h.path))
  const langs = [...new Set(hits.map((h) => h.lang).filter(Boolean))]
  const defHits = hits.filter((h) => h.defs.length > 0 || h.anchors.length > 0)
  const anchorFilesCount = hits.filter((h) => h.anchors.length > 0).length

  const hasIsolated = isolated.length > 0
  const hasCrossLang = langs.length >= 2 || (parsed.kind === 'literal' && anchorFilesCount >= 2)
  const hasMultiDef = hits.filter((h) => h.defs.length > 0).length >= 2

  const upstream = new Set()
  const hop2 = new Set()
  const spawnedBy = new Set()
  const spawns = new Set()

  for (const h of defHits) {
    const f = h.file
    for (const p of f.spawnedBy || []) {
      if (!hitPaths.has(p) && !isMirrorPath(p) && !isBundlePath(p, byPath.get(p)) && !isTestPath(p)) {
        spawnedBy.add(p)
      }
    }
    for (const p of f.spawns || []) {
      if (!hitPaths.has(p) && !isMirrorPath(p) && !isBundlePath(p, byPath.get(p)) && !isTestPath(p)) {
        spawns.add(p)
      }
    }
    for (const p of f.importedBy || []) {
      if (!hitPaths.has(p) && !isMirrorPath(p) && !isBundlePath(p, byPath.get(p)) && !isTestPath(p)) {
        upstream.add(p)
      }
    }
  }
  // 2-hop callers from any hit file's unseen 1-hop upstream or spawn edges
  for (const p1 of [...upstream, ...spawnedBy, ...hits.slice(0, 6).map((h) => h.path)]) {
    const f1 = byPath.get(p1)
    if (!f1) continue
    for (const p2 of [...(f1.importedBy || []), ...(f1.spawnedBy || [])]) {
      if (!hitPaths.has(p2) && !upstream.has(p2) && !spawnedBy.has(p2) && !isMirrorPath(p2) && !isBundlePath(p2, byPath.get(p2)) && !isTestPath(p2)) {
        hop2.add(p2)
      }
    }
  }

  // Anti-noise gate: avoid flooding shared utility renames (e.g., 12 direct call sites in Lingbot S09)
  // with unrelated importers of other functions in the same defining file.
  const allowUpstreamNotes =
    hits.length <= 3 || spawnedBy.size > 0 || hasIsolated || hasCrossLang || hasMultiDef || usedGraphFallback
  const filteredUpstream = allowUpstreamNotes ? [...upstream].sort() : []
  const filteredHop2 = allowUpstreamNotes ? [...hop2].sort() : []

  const shouldEnrich =
    hasIsolated ||
    hasCrossLang ||
    hasMultiDef ||
    usedGraphFallback ||
    spawnedBy.size > 0 ||
    (hits.length <= 3 && (filteredUpstream.length > 0 || filteredHop2.length > 0))

  if (!shouldEnrich) {
    return {
      mode: 'direct',
      notes: [],
      dedupSkipped: 0,
      signals: { hasIsolated, hasCrossLang, hasMultiDef, usedGraphFallback, langs },
    }
  }

  // Session-level dedup: emit only graph note lines not already shown in this session
  const candidateNotes = []
  if (langs.length >= 2) {
    candidateNotes.push(`cross-lang: ${langs.join(' + ')} (${hits.length} prod files)`)
  }
  if (spawnedBy.size > 0) {
    candidateNotes.push(`spawned by (${spawnedBy.size}): ${formatCompactPaths([...spawnedBy].sort(), 12)}`)
  }
  if (spawns.size > 0) {
    candidateNotes.push(`spawns (${spawns.size}): ${formatCompactPaths([...spawns].sort(), 12)}`)
  }
  if (filteredUpstream.length > 0) {
    candidateNotes.push(`upstream (${filteredUpstream.length}): ${formatCompactPaths(filteredUpstream, 16)}`)
  }
  if (filteredHop2.length > 0) {
    candidateNotes.push(`2-hop (${filteredHop2.length}): ${formatCompactPaths(filteredHop2, 12)}`)
  }

  const seen = session?.seenGraphNotes || new Set()
  const notes = []
  let dedupSkipped = 0
  for (const line of candidateNotes) {
    if (seen.has(line)) {
      dedupSkipped += 1
    } else {
      notes.push(line)
      seen.add(line)
    }
  }

  if (session) session.calls += 1

  return {
    mode: 'enriched',
    notes,
    dedupSkipped,
    signals: { hasIsolated, hasCrossLang, hasMultiDef, usedGraphFallback, langs },
  }
}

function buildContextBlocks(absRoot, hits, contextLines, maxTotalWindows = 6) {
  if (!contextLines || contextLines <= 0) return
  let remaining = maxTotalWindows
  for (const h of hits) {
    if (remaining <= 0 || !h.lines || h.lines.length === 0) continue
    let lines
    try {
      lines = readFileSync(path.join(absRoot, h.path), 'utf8').split(/\r?\n/)
    } catch {
      continue
    }
    const hitSet = new Set(h.lines)
    const windows = []
    for (const ln of h.lines) {
      const start = Math.max(1, ln - contextLines)
      const end = Math.min(lines.length, ln + contextLines)
      const prev = windows[windows.length - 1]
      if (prev && start <= prev.end + 1) {
        prev.end = Math.max(prev.end, end)
      } else {
        if (windows.length >= remaining) break
        windows.push({ start, end })
      }
    }
    if (windows.length === 0) continue
    remaining -= windows.length
    h.contextBlocks = windows.map(({ start, end }) => {
      const rendered = []
      for (let ln = start; ln <= end; ln++) {
        const mark = hitSet.has(ln) ? '>' : ' '
        rendered.push(`    ${mark}${String(ln).padStart(4)}| ${(lines[ln - 1] || '').slice(0, 120)}`)
      }
      return { start, end, text: rendered.join('\n') }
    })
  }
}

export function formatLocateResult(res, { budget = 1800 } = {}) {
  const { query, mode, hits, isolated, tests, graphNotes, dedupSkipped, degraded, usedGraphFallback } = res
  const totalSites = hits.reduce((s, h) => s + h.sites, 0)
  const metaParts = [`${hits.length} files / ${totalSites} sites`]
  if (isolated.length > 0) metaParts.push(`isolate ${isolated.length}`)
  if (tests.length > 0) metaParts.push(`tests ${tests.length}`)
  if (degraded) metaParts.push('degraded')
  if (usedGraphFallback) metaParts.push('graph-fallback')

  const header = `locate [${mode}]: ${query} | ${metaParts.join(' · ')}`
  if (hits.length === 0 && isolated.length === 0 && tests.length === 0) {
    return `${header}\nNo matches found in ${res.indexedFiles} indexed files.`
  }

  const render = ({ maxLines, includeContext, includeSnippets, includeGraph, includeIsolateDetail, fileOnly }) => {
    const out = [header]
    if (hits.length > 0) {
      out.push('HITS')
      for (const h of hits) {
        if (fileOnly) {
          out.push(`  ${h.path} (${h.sites})`)
          continue
        }
        const shown = h.lines.slice(0, maxLines)
        const extra = h.lines.length > maxLines ? `+${h.lines.length - maxLines}` : ''
        let linePart
        if (shown.length > 0) {
          if (h.lines.length >= 5) {
            const firstLn = h.lines[0]
            const lastLn = h.lines[h.lines.length - 1]
            linePart = `L${firstLn}-${lastLn} (${h.lines.length} sites: ${shown.join(',')}${extra})`
          } else {
            linePart = `L${shown.join(',')}${extra}`
          }
        } else {
          linePart = `${h.sites} match`
        }
        const defTag = h.defs.length > 0 ? ` [def L${h.defs[0].line}]` : ''
        const snip = includeSnippets && !includeContext && h.snippet ? `  // ${h.snippet}` : ''
        out.push(`  ${h.path}: ${linePart}${defTag}${snip}`)
        if (includeContext && h.contextBlocks && h.contextBlocks.length > 0) {
          for (const blk of h.contextBlocks) {
            out.push(blk.text)
          }
        }
      }
    }

    if (isolated.length > 0) {
      if (includeIsolateDetail) {
        const byReason = new Map()
        for (const it of isolated) {
          if (!byReason.has(it.reason)) byReason.set(it.reason, [])
          byReason.get(it.reason).push(it.path)
        }
        out.push(`ISOLATE - do not edit unless asked (${isolated.length})`)
        for (const [reason, paths] of byReason) {
          out.push(`  [${reason}] ${formatCompactPaths(paths, 10)}`)
        }
      } else {
        out.push(`ISOLATE (${isolated.length}): ${formatCompactPaths(isolated.map((x) => x.path), 8)}`)
      }
    }

    if (tests.length > 0) {
      out.push(`TESTS (${tests.length}): ${formatCompactPaths(tests.map((x) => x.path), 10)}`)
    }

    if (mode === 'enriched' && includeGraph) {
      if (graphNotes.length > 0) {
        out.push('GRAPH')
        for (const n of graphNotes) out.push(`  ${n}`)
      } else if (dedupSkipped > 0) {
        out.push('GRAPH: (graph notes already shown earlier in session)')
      }
    }

    return out.join('\n')
  }

  const hasContext = hits.some((h) => h.contextBlocks && h.contextBlocks.length > 0)
  const allowSnippets = hits.length <= 4 && totalSites <= 12
  const levels = [
    ...(hasContext
      ? [{ maxLines: 10, includeContext: true, includeSnippets: false, includeGraph: true, includeIsolateDetail: true, fileOnly: false }]
      : []),
    { maxLines: 10, includeContext: false, includeSnippets: allowSnippets, includeGraph: true, includeIsolateDetail: true, fileOnly: false },
    { maxLines: 10, includeContext: false, includeSnippets: false, includeGraph: true, includeIsolateDetail: true, fileOnly: false },
    { maxLines: 10, includeContext: false, includeSnippets: false, includeGraph: false, includeIsolateDetail: false, fileOnly: false },
    { maxLines: 4, includeContext: false, includeSnippets: false, includeGraph: false, includeIsolateDetail: false, fileOnly: false },
    { maxLines: 0, includeContext: false, includeSnippets: false, includeGraph: false, includeIsolateDetail: false, fileOnly: true },
  ]

  let best = ''
  for (const lvl of levels) {
    best = render(lvl)
    if (best.length <= budget) return best
  }
  return best
}

function writeTelemetry(telemetryPath, payload) {
  if (!telemetryPath) return
  try {
    mkdirSync(path.dirname(path.resolve(telemetryPath)), { recursive: true })
    appendFileSync(telemetryPath, JSON.stringify(payload) + '\n', 'utf8')
  } catch {
    // Telemetry must never break code localization.
  }
}

/**
 * Single-entry code localization combining line-accurate source search with
 * automatic, deduplicated graph enrichment (no repo-size hard cutoff).
 */
export function locateCode(rootDir, query, opts = {}) {
  const t0 = Date.now()
  const absRoot = path.resolve(rootDir)
  const rawQuery = typeof query === 'string' ? query.trim() : ''
  if (!rawQuery) {
    throw new Error('query must be a non-empty string')
  }
  const budget = Number.isFinite(Number(opts.budget)) && Number(opts.budget) > 0 ? Number(opts.budget) : 1800
  const rawCtx = Number(opts.contextLines)
  const contextLines = Number.isFinite(rawCtx) && rawCtx > 0 ? Math.min(5, Math.floor(rawCtx)) : 0
  const session = opts.session || null
  const { index } = loadIndexForLocate(absRoot, opts)
  if (opts.mode === 'explore') {
    const expBudget = Number.isFinite(Number(opts.budget)) && Number(opts.budget) > 0 ? Number(opts.budget) : undefined
    const exp = exploreCode(absRoot, index, rawQuery, {
      budget: expBudget,
      includeIsolated: Boolean(opts.includeIsolated),
      session,
    })
    const telemetryPath = opts.telemetryPath || process.env.OPENTOLOGY_TELEMETRY_LOG || ''
    writeTelemetry(telemetryPath, {
      ts: new Date().toISOString(),
      root: absRoot,
      query: rawQuery,
      mode: 'explore',
      hitFiles: exp.hitFiles,
      chars: exp.text.length,
      ms: Date.now() - t0,
    })
    return exp
  }
  const parsed = classifyQuery(rawQuery)

  const { rawMatches, byPath, degraded, usedGraphFallback } = scanLineHits(absRoot, index, parsed)
  const { hits, isolated, tests } = classifyMatches(rawMatches, byPath, parsed, Boolean(opts.includeIsolated))
  if (contextLines > 0) {
    buildContextBlocks(absRoot, hits, contextLines)
  }
  const { mode, notes, dedupSkipped, signals } = buildGraphNotes(
    hits, isolated, tests, byPath, parsed, usedGraphFallback, session,
  )

  const res = {
    query: rawQuery,
    mode,
    indexedFiles: (index.files || []).length,
    totalSites: hits.reduce((s, h) => s + h.sites, 0),
    hits: hits.map(({ file, ...rest }) => rest),
    isolated: isolated.map(({ file, ...rest }) => rest),
    tests: tests.map(({ file, ...rest }) => rest),
    graphNotes: notes,
    dedupSkipped,
    signals,
    degraded,
    usedGraphFallback,
  }

  const text = formatLocateResult(res, { budget })
  res.text = text

  const telemetryPath = opts.telemetryPath || process.env.OPENTOLOGY_TELEMETRY_LOG || ''
  writeTelemetry(telemetryPath, {
    ts: new Date().toISOString(),
    root: absRoot,
    query: rawQuery,
    mode,
    hitFiles: res.hits.length,
    hitSites: res.totalSites,
    isolatedFiles: res.isolated.length,
    testFiles: res.tests.length,
    graphEmitted: notes.length,
    dedupSkipped,
    chars: text.length,
    ms: Date.now() - t0,
  })

  return res
}
