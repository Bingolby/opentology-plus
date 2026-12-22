import { readFileSync } from 'node:fs'

const STOP_SUBS = new Set(['id', 'ts', 'js', 'py', 'kt', 'to', 'in', 'of', 'is', 'on', 'or', 'as', 'at', 'by', 'v1', 'v2'])

function tokenize(query) {
  // Preserve route-like tokens, header-like tokens, and standard identifiers
  const raw = query.trim()
  const parts = new Set()
  for (const tok of raw.split(/\s+/)) {
    const clean = tok.replace(/^['"`(]+|['"`),;]+$/g, '')
    if (clean.length >= 2) parts.add(clean.toLowerCase())
    for (const sub of clean.split(/[^a-zA-Z0-9_\u4e00-\u9fff]+/)) {
      const low = sub.toLowerCase()
      if (low.length >= 3 && !STOP_SUBS.has(low)) parts.add(low)
    }
  }
  return [...parts].slice(0, 18)
}

export function formatCompactPaths(paths, limit = 24) {
  const shown = paths.slice(0, limit)
  const groups = new Map()
  for (const p of shown) {
    const idx = p.lastIndexOf('/')
    const dir = idx >= 0 ? p.slice(0, idx) : ''
    const base = idx >= 0 ? p.slice(idx + 1) : p
    if (!groups.has(dir)) groups.set(dir, [])
    groups.get(dir).push(base)
  }
  const parts = []
  for (const [dir, bases] of groups) {
    if (bases.length === 1) parts.push(dir ? `${dir}/${bases[0]}` : bases[0])
    else parts.push(dir ? `${dir}/{${bases.join(', ')}}` : `{${bases.join(', ')}}`)
  }
  const suffix = paths.length > limit ? ` +${paths.length - limit} more` : ''
  return parts.join(', ') + suffix
}

export function queryIndex(indexOrPath, query, { budget = 3600 } = {}) {
  const index = typeof indexOrPath === 'string'
    ? JSON.parse(readFileSync(indexOrPath, 'utf8'))
    : indexOrPath

  const fileByPath = new Map(index.files.map((f) => [f.path, f]))
  const terms = tokenize(query)
  const wantsUat = terms.some((t) => t.includes('uat') || t.includes('bak') || t.includes('test'))
  const wantsCalls = /\b(?:call|calls|caller|callee|->)\b/i.test(query)

  const scoredFiles = []
  for (const f of index.files) {
    const pLow = f.path.toLowerCase()
    const baseLow = pLow.split('/').pop() || pLow

    let pathScore = 0
    for (const t of terms) {
      if (baseLow === t || baseLow === `${t}.py` || baseLow === `${t}.ts` || baseLow === `${t}.kt` || baseLow === `${t}.js`) pathScore += 14
      else if (pLow.includes(t)) pathScore += 5
    }

    const hitSymbols = []
    let symScore = 0
    for (const s of f.symbols) {
      const nLow = s.name.toLowerCase()
      const shortLow = nLow.split('.').pop() || nLow
      let sc = 0
      for (const t of terms) {
        if (nLow === t || shortLow === t) sc += 14
        else if (nLow.includes(t)) sc += 6
      }
      if (sc > 0) {
        hitSymbols.push({ ...s, score: sc })
        symScore += Math.min(sc, 18)
      }
    }
    hitSymbols.sort((a, b) => b.score - a.score || a.line - b.line)

    const hitAnchors = []
    let anchorScore = 0
    for (const a of f.anchors || []) {
      const vLow = a.value.toLowerCase()
      let sc = 0
      for (const t of terms) {
        if (vLow === t) sc += 20
        else if (vLow.includes(t)) sc += 10
      }
      if (sc > 0) {
        hitAnchors.push({ ...a, score: sc })
        anchorScore += Math.min(sc, 24)
      }
    }
    hitAnchors.sort((a, b) => b.score - a.score || a.line - b.line)

    const hitCalls = []
    let callScore = 0
    for (const c of f.calls || []) {
      const pairLow = `${c.caller} ${c.callee}`.toLowerCase()
      let sc = 0
      for (const t of terms) {
        if (pairLow.includes(t)) sc += 4
      }
      if (sc > 0) {
        hitCalls.push({ ...c, score: sc })
        callScore += Math.min(sc, 6)
      }
    }
    hitCalls.sort((a, b) => b.score - a.score || a.line - b.line)

    // Cap symbol accumulation so bloated duplicate copies don't outrank lean production files
    const cappedSymScore = Math.min(symScore, 36)
    const cappedAnchorScore = Math.min(anchorScore, 40)
    const cappedCallScore = Math.min(callScore, 14)
    let total = pathScore + cappedSymScore + cappedAnchorScore + cappedCallScore
    if (total === 0) continue

    // Reward files actively imported by other modules (production call-graph centrality)
    const fanInBoost = Math.min((f.importedBy || []).length * 2.5, 15)
    total += fanInBoost

    // Mildly down-rank _uat / _bak mirror copies unless query explicitly mentions uat/bak/test
    if (!wantsUat && /(?:_uat|_bak|\/test\/|\/androidtest\/|test_|test\.kt$)/.test(pLow)) {
      total *= 0.65
    }

    scoredFiles.push({
      file: f,
      score: total,
      hitSymbols: hitSymbols.slice(0, 6),
      hitAnchors: hitAnchors.slice(0, 5),
      hitCalls: hitCalls.slice(0, 4),
    })
  }

  scoredFiles.sort((a, b) => b.score - a.score || a.file.path.localeCompare(b.file.path))

  const header = `OpenTology-Plus ${index.version} | ${scoredFiles.length} matching files (of ${index.stats.files})`
  if (scoredFiles.length === 0) {
    return `${header}\nNo indexed match; try an English identifier, route path, env var, or module name.`
  }

  const lines = [header]
  const showCalls = wantsCalls || scoredFiles.length <= 3
  for (const item of scoredFiles.slice(0, 10)) {
    const f = item.file
    const block = [`${f.path} (${f.loc}L)`]

    if (item.hitSymbols.length > 0) {
      block.push('  defs: ' + item.hitSymbols.map((s) => `${s.name}:${s.line} (${s.kind})`).join(', '))
    } else if (f.symbols.length > 0) {
      block.push('  defs: ' + f.symbols.slice(0, 4).map((s) => `${s.name}:${s.line}`).join(', '))
    }

    if (item.hitAnchors.length > 0) {
      block.push('  anchors: ' + item.hitAnchors.map((a) => `[${a.kind}] ${a.value} (L${a.line})`).join(', '))
    }

    if (f.importedBy && f.importedBy.length > 0) {
      block.push(`  imported by (${f.importedBy.length}): ${formatCompactPaths(f.importedBy, 24)}`)
    }

    if (f.imports && f.imports.length > 0) {
      block.push(`  imports (${f.imports.length}): ${formatCompactPaths(f.imports, 16)}`)
    }

    if (f.spawns && f.spawns.length > 0) {
      block.push(`  spawns (${f.spawns.length}): ${formatCompactPaths(f.spawns, 24)}`)
    }

    if (f.spawnedBy && f.spawnedBy.length > 0) {
      block.push(`  spawned by (${f.spawnedBy.length}): ${formatCompactPaths(f.spawnedBy, 12)}`)
    }

    // 2-hop neighborhood summary for top 2 files (BFS depth=2 impact scope)
    if (lines.length < 18 && scoredFiles.indexOf(item) < 2) {
      const hop2Callers = new Set()
      for (const callerPath of (f.importedBy || []).slice(0, 20)) {
        const cf = fileByPath.get(callerPath)
        if (!cf) continue
        for (const p2 of [...(cf.importedBy || []), ...(cf.spawnedBy || [])]) {
          if (p2 !== f.path && !(f.importedBy || []).includes(p2)) hop2Callers.add(p2)
        }
      }
      if (hop2Callers.size > 0) {
        block.push(`  2-hop callers (${hop2Callers.size}): ${formatCompactPaths([...hop2Callers].sort(), 16)}`)
      }
    }

    if (showCalls && item.hitCalls.length > 0) {
      block.push('  calls: ' + item.hitCalls.map((c) => `${c.caller} -> ${c.callee} (L${c.line})`).join('; '))
    }

    const candidate = [...lines, ...block].join('\n')
    if (candidate.length > budget && lines.length > 1) {
      break
    }
    lines.push(...block)
  }

  return lines.join('\n').slice(0, budget + 120)
}
