import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import posixpath from 'node:path/posix'
import { formatCompactPaths } from './query.mjs'

const VERSION = '0.7.0'
const MIRROR_PATH_RE = /(?:_uat|_bak|_old|_copy|_backup)(?![a-z])/i
const MIRROR_DIRS = new Set(['bak', 'backup', 'old', 'deprecated', 'legacy'])
const TEST_DIRS = new Set(['test', 'tests', '__tests__', 'spec', 'specs'])
const TEST_FILE_RE = /^(?:test_.*|.*(?:_test|_spec|\.(?:test|spec))\.(?:py|tsx?|mts|jsx?|mjs)|conftest\.py)$/i

function isMirrorPath(relPath) {
  if (MIRROR_PATH_RE.test(relPath)) return true
  const parts = relPath.split('/')
  for (let i = 0; i < parts.length - 1; i++) {
    if (MIRROR_DIRS.has(parts[i].toLowerCase())) return true
  }
  return false
}

function isTestPath(relPath) {
  const parts = relPath.split('/')
  for (let i = 0; i < parts.length - 1; i++) {
    if (TEST_DIRS.has(parts[i].toLowerCase())) return true
  }
  return TEST_FILE_RE.test(parts[parts.length - 1])
}

function isCommentLine(line) {
  const trimmed = line.trimStart()
  if (!trimmed) return true
  if (trimmed.startsWith('#') || trimmed.startsWith('//') || trimmed.startsWith('*')) return true
  if (trimmed.startsWith('/*') && (!trimmed.includes('*/') || trimmed.endsWith('*/'))) return true
  return false
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function isTsLike(lang) {
  return lang === 'typescript' || lang === 'javascript'
}

function makeWordRegex(token, lang) {
  const esc = escapeRegex(token)
  // JS/TS identifiers may contain `$`; built-in `\b` does not treat `$` as a word char.
  return isTsLike(lang)
    ? new RegExp(`(?<![\\w$])${esc}(?![\\w$])`)
    : new RegExp(`(?<!\\w)${esc}(?!\\w)`)
}

function isReadableDir(dirPath) {
  try {
    return Boolean(dirPath) && statSync(dirPath).isDirectory()
  } catch {
    return false
  }
}

function canReadIndexedSources(rootDir, files) {
  if (!isReadableDir(rootDir)) return false
  if (files.length === 0) return true
  for (const f of files) {
    try {
      if (statSync(path.join(rootDir, f.path)).isFile()) return true
    } catch {
      // keep checking in case a single indexed file was removed
    }
  }
  return false
}

function loadIndexAndRoot(indexOrPath, explicitRoot) {
  let indexPath = null
  let index
  if (typeof indexOrPath === 'string') {
    indexPath = path.resolve(indexOrPath)
    index = JSON.parse(readFileSync(indexPath, 'utf8'))
  } else {
    index = indexOrPath
  }
  const files = index?.files || []

  if (explicitRoot !== undefined && explicitRoot !== null && String(explicitRoot).trim() !== '') {
    const candidate = path.resolve(String(explicitRoot))
    if (canReadIndexedSources(candidate, files)) {
      return { index, resolvedRoot: candidate, degraded: false }
    }
    return { index, resolvedRoot: null, degraded: true }
  }

  if (index?.root) {
    const candidate = path.resolve(String(index.root))
    if (canReadIndexedSources(candidate, files)) {
      return { index, resolvedRoot: candidate, degraded: false }
    }
  }

  if (indexPath) {
    const indexDir = path.dirname(indexPath)
    const dirName = path.basename(indexDir)
    if (dirName === '.opentology-plus' || dirName === '.opentology') {
      const candidate = path.dirname(indexDir)
      if (canReadIndexedSources(candidate, files)) {
        return { index, resolvedRoot: candidate, degraded: false }
      }
    }
  }

  return { index, resolvedRoot: null, degraded: true }
}

function normalizeTargets(targets) {
  if (Array.isArray(targets)) {
    return [...new Set(targets.map((t) => String(t ?? '').trim()).filter(Boolean))]
  }
  if (typeof targets === 'string') {
    const trimmed = targets.trim()
    return trimmed ? [...new Set(trimmed.split(/[\s,]+/).filter(Boolean))] : []
  }
  return []
}

function buildClassDefMap(files) {
  const map = new Map()
  for (const f of files) {
    for (const s of f.symbols || []) {
      if (s.kind === 'Class') {
        if (!map.has(s.name)) map.set(s.name, new Set())
        map.get(s.name).add(f.path)
      }
    }
  }
  return map
}

function parseTarget(raw, classDefFilesByName) {
  if (raw.includes('/') || raw.includes('-')) {
    return { raw, kind: 'literal' }
  }

  if (/^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)+$/.test(raw)) {
    const dotIdx = raw.lastIndexOf('.')
    const head = raw.slice(0, dotIdx)
    const member = raw.slice(dotIdx + 1)
    if (!head.includes('.') && classDefFilesByName.has(head)) {
      return {
        raw,
        kind: 'classMethod',
        className: head,
        methodName: member,
        classDefFiles: classDefFilesByName.get(head),
        memberTs: new RegExp(`\\.${escapeRegex(member)}(?![\\w$])`),
        memberPy: new RegExp(`\\.${escapeRegex(member)}(?!\\w)`),
        refTs: makeWordRegex(head, 'typescript'),
        refPy: makeWordRegex(head, 'python'),
      }
    }
    return {
      raw,
      kind: 'dottedLiteral',
      reTs: makeWordRegex(raw, 'typescript'),
      rePy: makeWordRegex(raw, 'python'),
    }
  }

  if (/^[A-Za-z_$][\w$]*$/.test(raw)) {
    return {
      raw,
      kind: 'identifier',
      reTs: makeWordRegex(raw, 'typescript'),
      rePy: makeWordRegex(raw, 'python'),
    }
  }

  return { raw, kind: 'literal' }
}

function qualifiesForClassMethod(fileEntry, lines, target) {
  if (target.classDefFiles.has(fileEntry.path)) return true
  if ((fileEntry.imports || []).some((imp) => target.classDefFiles.has(imp))) return true
  if ((fileEntry.symbols || []).some((s) => s.name === target.className || s.name.startsWith(`${target.className}.`))) {
    return true
  }
  if ((fileEntry.calls || []).some((c) => c.callee === target.className || c.callee.startsWith(`${target.className}.`))) {
    return true
  }
  if (lines) {
    const refRe = isTsLike(fileEntry.lang) ? target.refTs : target.refPy
    for (const line of lines) {
      if (isCommentLine(line)) continue
      if (refRe.test(line)) return true
    }
  }
  return false
}

function symbolMatchesTarget(sym, target) {
  if (target.kind === 'identifier') {
    return sym.name === target.raw || sym.name.split('.').pop() === target.raw
  }
  return sym.name === target.raw
}

function lineMatchesTarget(line, target, lang) {
  if (target.kind === 'literal') return line.includes(target.raw)
  if (target.kind === 'classMethod') {
    return (isTsLike(lang) ? target.memberTs : target.memberPy).test(line)
  }
  return (isTsLike(lang) ? target.reTs : target.rePy).test(line)
}

function callMatchesTarget(call, target, lang) {
  const callee = call.callee || ''
  if (target.kind === 'literal') return callee.includes(target.raw)
  if (target.kind === 'classMethod') {
    const dotRe = isTsLike(lang) ? target.memberTs : target.memberPy
    return callee === target.raw || dotRe.test(`.${callee.split('.').pop()}`) && callee.includes('.')
  }
  return (isTsLike(lang) ? target.reTs : target.rePy).test(callee)
}

function anchorMatchesTarget(anchor, target, lang) {
  const val = anchor.value || ''
  if (target.kind === 'literal') return val.includes(target.raw)
  if (target.kind === 'classMethod') return false
  return (isTsLike(lang) ? target.reTs : target.rePy).test(val)
}

function readSourceLines(resolvedRoot, relPath) {
  if (!resolvedRoot) return null
  try {
    return readFileSync(path.join(resolvedRoot, relPath), 'utf8').split(/\r?\n/)
  } catch {
    return null
  }
}

function scanFileMatches(fileEntry, lines, parsedTargets) {
  const qualifiesMap = new Map()
  for (const t of parsedTargets) {
    if (t.kind === 'classMethod') {
      qualifiesMap.set(t, qualifiesForClassMethod(fileEntry, lines, t))
    }
  }

  const matchedSyms = []
  const defLineSet = new Set()
  for (const s of fileEntry.symbols || []) {
    if (parsedTargets.some((t) => symbolMatchesTarget(s, t))) {
      matchedSyms.push(s)
      defLineSet.add(s.line)
    }
  }

  const usageLineSet = new Set()
  if (lines) {
    for (let i = 0; i < lines.length; i++) {
      const lineNo = i + 1
      if (defLineSet.has(lineNo)) continue
      const line = lines[i]
      if (isCommentLine(line)) continue
      for (const t of parsedTargets) {
        if (t.kind === 'classMethod' && !qualifiesMap.get(t)) continue
        if (lineMatchesTarget(line, t, fileEntry.lang)) {
          usageLineSet.add(lineNo)
          break
        }
      }
    }
  } else {
    for (const c of fileEntry.calls || []) {
      if (defLineSet.has(c.line)) continue
      for (const t of parsedTargets) {
        if (t.kind === 'classMethod' && !qualifiesMap.get(t)) continue
        if (callMatchesTarget(c, t, fileEntry.lang)) {
          usageLineSet.add(c.line)
          break
        }
      }
    }
    for (const a of fileEntry.anchors || []) {
      if (defLineSet.has(a.line)) continue
      for (const t of parsedTargets) {
        if (anchorMatchesTarget(a, t, fileEntry.lang)) {
          usageLineSet.add(a.line)
          break
        }
      }
    }
  }

  const usageLines = [...usageLineSet].sort((a, b) => a - b)
  const allMatchedLines = [...new Set([...defLineSet, ...usageLineSet])].sort((a, b) => a - b)
  return { matchedSyms, usageLines, allMatchedLines }
}

function disambiguateDuplicates(candidateDefines, editEntries, includeMirrors) {
  const byBasename = new Map()
  for (const cand of candidateDefines) {
    const bn = posixpath.basename(cand.path)
    if (!byBasename.has(bn)) byBasename.set(bn, [])
    byBasename.get(bn).push(cand)
  }

  const liveDefines = []
  const unreferencedIsolates = []

  const isLive = (cand) => {
    const hasImportedBy = (cand.file.importedBy || []).some((p) => !isMirrorPath(p) || includeMirrors)
    const hasSpawnedBy = (cand.file.spawnedBy || []).some((p) => !isMirrorPath(p) || includeMirrors)
    if (hasImportedBy || hasSpawnedBy) return true
    return editEntries.some(
      (e) => (e.file.imports || []).includes(cand.path) || (e.file.spawns || []).includes(cand.path),
    )
  }

  for (const group of byBasename.values()) {
    if (group.length <= 1) {
      liveDefines.push(...group)
      continue
    }
    const liveGroup = group.filter(isLive)
    if (liveGroup.length === 0) {
      // When no duplicate copy has any incoming reference, keep all in DEFINE without guessing.
      liveDefines.push(...group)
      continue
    }
    liveDefines.push(...liveGroup)
    for (const cand of group) {
      if (!liveGroup.includes(cand)) {
        unreferencedIsolates.push({
          path: cand.path,
          lines: cand.allMatchedLines,
          sites: cand.allMatchedLines.length,
          reason: 'unreferenced copy - verify',
        })
      }
    }
  }

  return { liveDefines, unreferencedIsolates }
}

function computeUpstreamHops(definePaths, editPaths, isolatePaths, testPaths, fileByPath, hops, includeMirrors) {
  const visited = new Set([...definePaths, ...editPaths, ...isolatePaths, ...testPaths])
  let frontier = [...new Set([...definePaths, ...editPaths])]
  const upstreamHops = []

  for (let h = 1; h <= hops; h++) {
    const nextSet = new Set()
    for (const p of frontier) {
      const f = fileByPath.get(p)
      if (!f) continue
      for (const caller of [...(f.importedBy || []), ...(f.spawnedBy || [])]) {
        if (visited.has(caller)) continue
        if (!includeMirrors && isMirrorPath(caller)) continue
        visited.add(caller)
        nextSet.add(caller)
      }
    }
    const sorted = [...nextSet].sort()
    upstreamHops.push(sorted)
    frontier = sorted
    if (frontier.length === 0) break
  }

  return upstreamHops
}

/**
 * Compute structured impact scope for one or more targets against an OpenTology-Plus index.
 */
export function computeImpact(indexOrPath, targets, opts = {}) {
  const targetList = normalizeTargets(targets)
  const includeMirrors = Boolean(opts?.includeMirrors) || targetList.some((t) => /uat|bak/i.test(t))
  const hops = Number.isFinite(Number(opts?.hops)) ? Math.max(0, Number(opts.hops)) : 2
  const { index, resolvedRoot, degraded } = loadIndexAndRoot(indexOrPath, opts?.root)
  const files = index?.files || []
  const fileByPath = new Map(files.map((f) => [f.path, f]))

  if (targetList.length === 0) {
    return {
      version: VERSION,
      targets: [],
      root: resolvedRoot,
      degraded,
      includeMirrors,
      hops,
      summary: { define: 0, editFiles: 0, editSites: 0, isolate: 0, tests: 0, upstream: 0 },
      define: [],
      edit: [],
      isolate: [],
      tests: [],
      upstream: { hop1: [], hop2: [], hops: [] },
    }
  }

  const classDefFilesByName = buildClassDefMap(files)
  const parsedTargets = targetList.map((raw) => parseTarget(raw, classDefFilesByName))

  const candidateDefines = []
  const rawEditEntries = []
  const isolateEntries = []
  const testEntries = []

  for (const f of files) {
    const lines = degraded ? null : readSourceLines(resolvedRoot, f.path)
    const { matchedSyms, usageLines, allMatchedLines } = scanFileMatches(f, lines, parsedTargets)
    if (matchedSyms.length === 0 && usageLines.length === 0) continue

    if (isMirrorPath(f.path) && !includeMirrors) {
      isolateEntries.push({
        path: f.path,
        lines: allMatchedLines,
        sites: allMatchedLines.length,
        reason: 'mirror',
      })
    } else if (isTestPath(f.path)) {
      testEntries.push({
        path: f.path,
        lines: allMatchedLines,
        sites: allMatchedLines.length,
      })
    } else if (matchedSyms.length > 0) {
      candidateDefines.push({ path: f.path, file: f, matchedSyms, usageLines, allMatchedLines })
    } else {
      rawEditEntries.push({ path: f.path, file: f, lines: usageLines, sites: usageLines.length })
    }
  }

  const { liveDefines, unreferencedIsolates } = disambiguateDuplicates(
    candidateDefines,
    rawEditEntries,
    includeMirrors,
  )
  isolateEntries.push(...unreferencedIsolates)

  const defineEntries = []
  const editEntries = [...rawEditEntries]
  for (const d of liveDefines) {
    for (const s of d.matchedSyms) {
      defineEntries.push({ path: d.path, line: s.line, name: s.name, kind: s.kind })
    }
    if (d.usageLines.length > 0) {
      editEntries.push({ path: d.path, file: d.file, lines: d.usageLines, sites: d.usageLines.length })
    }
  }

  defineEntries.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line || a.name.localeCompare(b.name))
  const cleanEdit = editEntries
    .map(({ path: p, lines: ls, sites }) => ({ path: p, lines: ls, sites }))
    .sort((a, b) => a.path.localeCompare(b.path))
  isolateEntries.sort((a, b) => a.path.localeCompare(b.path))
  testEntries.sort((a, b) => a.path.localeCompare(b.path))

  const definePaths = new Set(defineEntries.map((d) => d.path))
  const editPaths = new Set(cleanEdit.map((e) => e.path))
  const isolatePaths = new Set(isolateEntries.map((i) => i.path))
  const testPaths = new Set(testEntries.map((t) => t.path))

  const upstreamHops = computeUpstreamHops(
    definePaths,
    editPaths,
    isolatePaths,
    testPaths,
    fileByPath,
    hops,
    includeMirrors,
  )

  const totalEditSites = cleanEdit.reduce((s, e) => s + e.sites, 0)
  const totalUpstream = upstreamHops.reduce((s, arr) => s + arr.length, 0)

  return {
    version: VERSION,
    targets: targetList,
    root: resolvedRoot,
    degraded,
    includeMirrors,
    hops,
    summary: {
      define: definePaths.size,
      editFiles: cleanEdit.length,
      editSites: totalEditSites,
      isolate: isolateEntries.length,
      tests: testEntries.length,
      upstream: totalUpstream,
    },
    define: defineEntries,
    edit: cleanEdit,
    isolate: isolateEntries,
    tests: testEntries,
    upstream: {
      hop1: upstreamHops[0] || [],
      hop2: upstreamHops[1] || [],
      hops: upstreamHops,
    },
  }
}

function formatLineNumbers(lines, maxLines) {
  if (lines.length <= maxLines) return `L${lines.join(',')}`
  return `L${lines.slice(0, maxLines).join(',')} +${lines.length - maxLines}`
}

function plural(n, word) {
  return `${n} ${n === 1 ? word : `${word}s`}`
}

function renderUpstreamLine(upstreamHops, mode) {
  const nonEmpty = upstreamHops
    .map((arr, idx) => ({ hop: idx + 1, files: arr }))
    .filter((x) => x.files.length > 0)
  if (nonEmpty.length === 0) return null

  if (mode === 'counts') {
    return 'UPSTREAM ' + nonEmpty.map((x) => `${x.hop}-hop: ${plural(x.files.length, 'file')}`).join(' | ')
  }
  const limit = mode === 'compact' ? 6 : 24
  return 'UPSTREAM ' + nonEmpty.map((x) => `${x.hop}-hop (${x.files.length}): ${formatCompactPaths(x.files, limit)}`).join(' | ')
}

function renderImpactTier(result, { upstreamMode, maxLines, lineCountsOnly, compactSide }) {
  const { summary, targets, degraded, define, edit, isolate, tests, upstream } = result
  const degradedTag = degraded ? ' (degraded: source unreadable, using index)' : ''
  const header =
    `OpenTology-Plus ${result.version} impact${degradedTag}: ${targets.join(', ')} | ` +
    `define ${summary.define} · edit ${summary.editFiles} files/${summary.editSites} sites · ` +
    `isolate ${summary.isolate} · tests ${summary.tests} · upstream ${summary.upstream}`

  const lines = [header]

  if (
    define.length === 0 &&
    edit.length === 0 &&
    isolate.length === 0 &&
    tests.length === 0 &&
    summary.upstream === 0
  ) {
    lines.push('NEXT: no matching files found in index.')
    return lines.join('\n')
  }

  if (define.length > 0) {
    lines.push('DEFINE')
    for (const d of define) {
      lines.push(`  ${d.path}:${d.line} ${d.name} (${d.kind})`)
    }
  }

  if (edit.length > 0) {
    lines.push(`EDIT (${plural(edit.length, 'file')}, ${plural(summary.editSites, 'site')})`)
    for (const e of edit) {
      if (lineCountsOnly) {
        lines.push(`  ${e.path} (${plural(e.sites, 'site')})`)
      } else {
        lines.push(`  ${e.path}: ${formatLineNumbers(e.lines, maxLines)}`)
      }
    }
  }

  if (isolate.length > 0) {
    if (compactSide) {
      const tagged = isolate.map((i) =>
        i.reason === 'unreferenced copy - verify' ? `${i.path} [${i.reason}]` : i.path,
      )
      lines.push(`ISOLATE - mirror/backup copies (${plural(isolate.length, 'file')}): ${formatCompactPaths(tagged, 8)}`)
    } else {
      lines.push(`ISOLATE - mirror/backup copies, do not edit unless asked (${plural(isolate.length, 'file')})`)
      for (const i of isolate) {
        const note = i.reason === 'unreferenced copy - verify' ? ` (${i.reason})` : ''
        if (lineCountsOnly) {
          lines.push(`  ${i.path} (${plural(i.sites, 'site')})${note}`)
        } else {
          lines.push(`  ${i.path}: ${formatLineNumbers(i.lines, maxLines)}${note}`)
        }
      }
    }
  }

  if (tests.length > 0) {
    const totalTestSites = tests.reduce((s, t) => s + t.sites, 0)
    if (compactSide) {
      lines.push(`TESTS (${plural(tests.length, 'file')}): ${formatCompactPaths(tests.map((t) => t.path), 8)}`)
    } else {
      lines.push(`TESTS (${plural(tests.length, 'file')}, ${plural(totalTestSites, 'site')})`)
      for (const t of tests) {
        if (lineCountsOnly) {
          lines.push(`  ${t.path} (${plural(t.sites, 'site')})`)
        } else {
          lines.push(`  ${t.path}: ${formatLineNumbers(t.lines, maxLines)}`)
        }
      }
    }
  }

  const upLine = renderUpstreamLine(upstream.hops, upstreamMode)
  if (upLine) lines.push(upLine)

  if (edit.length > 0) {
    lines.push('NEXT: edit the EDIT lines above directly; no further repo-wide search needed.')
  } else {
    lines.push('NEXT: inspect the DEFINE / UPSTREAM locations above; no direct EDIT call sites found.')
  }

  return lines.join('\n')
}

/**
 * Format compact impact analysis text within a target character budget while never truncating EDIT files.
 */
export function impactIndex(indexOrPath, targets, opts = {}) {
  const result = computeImpact(indexOrPath, targets, opts)
  if (result.targets.length === 0) {
    return `OpenTology-Plus ${result.version} impact: no target specified.`
  }

  const rawBudget = opts?.budget
  const budget = rawBudget !== undefined && rawBudget !== null && Number.isFinite(Number(rawBudget))
    ? Math.max(0, Number(rawBudget))
    : 3000

  const tiers = [
    { upstreamMode: 'full', maxLines: 12, lineCountsOnly: false, compactSide: false },
    { upstreamMode: 'compact', maxLines: 12, lineCountsOnly: false, compactSide: false },
    { upstreamMode: 'counts', maxLines: 12, lineCountsOnly: false, compactSide: false },
    { upstreamMode: 'counts', maxLines: 4, lineCountsOnly: false, compactSide: false },
    { upstreamMode: 'counts', maxLines: 0, lineCountsOnly: true, compactSide: false },
    { upstreamMode: 'counts', maxLines: 0, lineCountsOnly: true, compactSide: true },
  ]

  let rendered = ''
  for (const tier of tiers) {
    rendered = renderImpactTier(result, tier)
    if (rendered.length <= budget) return rendered
  }
  return rendered
}
