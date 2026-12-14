import { readFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import posixpath from 'node:path/posix'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const IGNORE_DIRS = new Set([
  '.git', 'node_modules', '__pycache__', '.pytest_cache', 'dist', 'build',
  'vendor', 'graphify-out', '.opentology', 'archify-out', '.venv', 'venv',
])

const TS_NOISE = new Set([
  'trim', 'toLowerCase', 'toUpperCase', 'split', 'join', 'replace', 'replaceAll',
  'slice', 'startsWith', 'endsWith', 'includes', 'match', 'test', 'exec',
  'map', 'filter', 'reduce', 'forEach', 'find', 'some', 'every', 'push', 'pop',
  'keys', 'values', 'entries', 'fromEntries', 'assign', 'stringify', 'parse',
  'resolve', 'reject', 'all', 'catch', 'then', 'finally', 'log', 'info', 'warn', 'error',
  'isArray', 'isFinite', 'isInteger', 'now', 'toISOString', 'toString', 'has', 'get', 'set', 'delete',
])

function walkFiles(rootDir) {
  const out = []
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (IGNORE_DIRS.has(entry.name)) continue
      if (entry.isSymbolicLink()) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase()
        if (['.ts', '.tsx', '.mts', '.js', '.jsx', '.mjs', '.py'].includes(ext)) {
          const st = statSync(full)
          if (st.size > 0 && st.size < 2 * 1024 * 1024) {
            out.push(path.relative(rootDir, full).split(path.sep).join('/'))
          }
        }
      }
    }
  }
  walk(rootDir)
  return out.sort()
}

function scanTsJsFile(rootDir, rel) {
  const text = readFileSync(path.join(rootDir, rel), 'utf8')
  const lines = text.split(/\r?\n/)
  const symbols = []
  const calls = []
  const rawImports = []
  const anchors = []

  let currentClass = null
  let currentFn = null
  let braceDepth = 0
  let classBraceDepth = -1
  let fnBraceDepth = -1

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1
    const line = lines[i]

    // Imports
    for (const m of line.matchAll(/(?:\bfrom\s+|\bimport\s*\(?|\brequire\s*\()\s*['"](\.[^'"\r\n]+)['"]/g)) {
      rawImports.push(m[1])
    }

    // Anchors: Express routes, process.env, custom HTTP headers
    const routeMatch = line.match(/\b(?:app|router)\.(get|post|put|delete|patch)\s*\(\s*(?:`([^`]+)`|['"]([^'"]+)['"]|\[\s*`([^`]+)`)/i)
    if (routeMatch) {
      const rawRoute = (routeMatch[2] || routeMatch[3] || routeMatch[4] || '').replace(/\$\{[^}]+\}/g, '')
      if (rawRoute) anchors.push({ kind: 'route', value: `${routeMatch[1].toUpperCase()} ${rawRoute}`, line: lineNo })
    }
    for (const m of line.matchAll(/process\.env\.([A-Z][A-Z0-9_]{2,})/g)) {
      anchors.push({ kind: 'env', value: m[1], line: lineNo })
    }
    for (const m of line.matchAll(/['"](X-[A-Za-z0-9-]+|x-request-id|idempotency-key)['"]/g)) {
      anchors.push({ kind: 'header', value: m[1], line: lineNo })
    }

    // Class / Function / Exported const / Interface / Type declarations
    const clsM = line.match(/^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/)
    const fnM = line.match(/^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/)
    const typeM = line.match(/^\s*export\s+(?:interface|type|enum)\s+([A-Za-z_$][\w$]*)/)
    const constM = line.match(/^\s*export\s+const\s+([A-Za-z_$][\w$]*)/)

    if (clsM) {
      symbols.push({ name: clsM[1], kind: 'Class', line: lineNo })
      currentClass = clsM[1]
      classBraceDepth = braceDepth
    } else if (fnM) {
      symbols.push({ name: fnM[1], kind: 'Function', line: lineNo })
      currentFn = fnM[1]
      fnBraceDepth = braceDepth
    } else if (typeM) {
      symbols.push({ name: typeM[1], kind: 'Type', line: lineNo })
    } else if (constM) {
      symbols.push({ name: constM[1], kind: 'Const', line: lineNo })
    } else if (currentClass && braceDepth === classBraceDepth + 1) {
      const methM = line.match(/^\s*(?:public\s+|private\s+|protected\s+|static\s+|override\s+|readonly\s+|async\s+|get\s+|set\s+)*([a-zA-Z_$][\w$]*)\s*\([^;]*\)\s*(?::[^{]+)?\{/)
      if (methM && !['if', 'for', 'while', 'switch', 'catch', 'constructor'].includes(methM[1])) {
        const qname = `${currentClass}.${methM[1]}`
        symbols.push({ name: qname, kind: 'Method', line: lineNo })
        currentFn = qname
        fnBraceDepth = braceDepth
      }
    }

    // Lightweight call extraction within named functions/methods (skip declaration lines themselves)
    if (currentFn && !clsM && !fnM && lineNo !== (symbols[symbols.length - 1]?.line ?? -1)) {
      for (const m of line.matchAll(/\b((?:this\.)?[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?)\s*\(/g)) {
        const callee = m[1]
        const tail = callee.split('.').pop()
        if (['if', 'for', 'while', 'switch', 'catch', 'return', 'new', 'typeof', 'await', 'function', 'super'].includes(callee)) continue
        if (TS_NOISE.has(callee) || TS_NOISE.has(tail)) continue
        if (callee === currentFn || tail === currentFn.split('.').pop()) continue
        calls.push({ caller: currentFn, callee, line: lineNo })
      }
    }

    // Track brace depth roughly
    const opens = (line.match(/\{/g) || []).length
    const closes = (line.match(/\}/g) || []).length
    braceDepth += opens - closes
    if (currentFn && braceDepth <= fnBraceDepth) {
      currentFn = null
      fnBraceDepth = -1
    }
    if (currentClass && braceDepth <= classBraceDepth) {
      currentClass = null
      classBraceDepth = -1
    }
  }

  // Deduplicate calls & anchors
  const seenCalls = new Set()
  const dedupCalls = calls.filter((c) => {
    const k = `${c.caller}->${c.callee}`
    if (seenCalls.has(k)) return false
    seenCalls.add(k)
    return true
  }).slice(0, 60)

  const seenAnchors = new Set()
  const dedupAnchors = anchors.filter((a) => {
    const k = `${a.kind}:${a.value}:${a.line}`
    if (seenAnchors.has(k)) return false
    seenAnchors.add(k)
    return true
  }).slice(0, 50)

  return {
    path: rel,
    lang: rel.endsWith('.ts') || rel.endsWith('.tsx') || rel.endsWith('.mts') ? 'typescript' : 'javascript',
    loc: lines.length,
    symbols,
    calls: dedupCalls,
    raw_imports: [...new Set(rawImports)],
    anchors: dedupAnchors,
  }
}

function resolveTsImport(fromFile, spec, fileSet) {
  const base = posixpath.dirname(fromFile)
  const joined = posixpath.normalize(posixpath.join(base, spec))
  const candidates = [
    joined,
    joined.replace(/\.js$/, '.ts'),
    joined.replace(/\.mjs$/, '.mts'),
    joined + '.ts',
    joined + '.tsx',
    joined + '.js',
    joined + '/index.ts',
    joined + '/index.js',
  ]
  for (const c of candidates) {
    if (fileSet.has(c) && c !== fromFile) return c
  }
  return null
}

function resolvePyImport(fromFile, imp, fileSet, pyRoots) {
  const results = new Set()
  const fromDir = posixpath.dirname(fromFile)
  const modPath = (imp.module || '').replace(/\./g, '/')

  const tryBase = (baseDir, stem) => {
    if (!stem) return null
    for (const suffix of ['.py', '/__init__.py']) {
      const cand = posixpath.normalize(baseDir ? `${baseDir}/${stem}${suffix}` : `${stem}${suffix}`)
      if (fileSet.has(cand) && cand !== fromFile) return cand
    }
    return null
  }

  if (imp.level > 0) {
    let base = fromDir
    for (let i = 1; i < imp.level; i++) base = posixpath.dirname(base)
    if (base === '.') base = ''
    const hit = tryBase(base, modPath)
    if (hit) results.add(hit)
    for (const name of imp.names || []) {
      const sub = tryBase(base, modPath ? `${modPath}/${name}` : name)
      if (sub) results.add(sub)
    }
    return [...results]
  }

  // Absolute or sys.path-relative Python import: check (1) same dir, (2) parent dirs up to repo root, (3) repo root
  const searchBases = []
  let cur = fromDir === '.' ? '' : fromDir
  while (true) {
    searchBases.push(cur)
    if (!cur) break
    const parent = posixpath.dirname(cur)
    cur = parent === '.' || parent === cur ? '' : parent
  }
  for (const r of pyRoots) {
    if (!searchBases.includes(r)) searchBases.push(r)
  }

  for (const base of searchBases) {
    const hit = tryBase(base, modPath)
    if (hit) {
      results.add(hit)
      break
    }
    let foundSub = false
    for (const name of imp.names || []) {
      const sub = tryBase(base, modPath ? `${modPath}/${name}` : name)
      if (sub) {
        results.add(sub)
        foundSub = true
      }
    }
    if (foundSub) break
  }
  return [...results]
}

export function buildIndex(rootDir) {
  const absRoot = path.resolve(rootDir)
  const files = walkFiles(absRoot)
  const fileSet = new Set(files)
  const pyFiles = files.filter((f) => f.endsWith('.py'))
  const tsFiles = files.filter((f) => !f.endsWith('.py'))

  const records = []
  for (const rel of tsFiles) {
    records.push(scanTsJsFile(absRoot, rel))
  }

  if (pyFiles.length > 0) {
    const pyScript = path.join(HERE, 'py_ast_scan.py')
    const r = spawnSync('python3', ['-B', pyScript, absRoot], {
      input: JSON.stringify(pyFiles),
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    })
    if (r.status !== 0) {
      throw new Error(`Python AST scan failed: ${r.stderr}`)
    }
    records.push(...JSON.parse(r.stdout))
  }

  // Collect candidate Python package roots (top-level directories)
  const pyRoots = [...new Set(pyFiles.map((f) => (f.includes('/') ? f.split('/')[0] : '')).filter(Boolean))]

  // Resolve forward & reverse import edges + implicit script dispatch edges (spawns / spawnedBy)
  const importsMap = Object.fromEntries(files.map((f) => [f, new Set()]))
  const importedByMap = Object.fromEntries(files.map((f) => [f, new Set()]))
  const spawnsMap = Object.fromEntries(files.map((f) => [f, new Set()]))
  const spawnedByMap = Object.fromEntries(files.map((f) => [f, new Set()]))

  const byBasename = new Map()
  for (const f of files) {
    const bn = posixpath.basename(f)
    if (!byBasename.has(bn)) byBasename.set(bn, [])
    byBasename.get(bn).push(f)
  }

  for (const rec of records) {
    if (rec.lang === 'python') {
      for (const imp of rec.raw_imports) {
        for (const target of resolvePyImport(rec.path, imp, fileSet, pyRoots)) {
          importsMap[rec.path].add(target)
          importedByMap[target].add(rec.path)
        }
      }
      const fromDir = posixpath.dirname(rec.path)
      for (const ref of rec.script_refs || []) {
        const cleanRef = ref.replace(/^\.\//, '')
        const sameDirCand = fromDir === '.' ? cleanRef : posixpath.normalize(`${fromDir}/${cleanRef}`)
        let target = null
        if (fileSet.has(sameDirCand) && sameDirCand !== rec.path) target = sameDirCand
        else if (fileSet.has(cleanRef) && cleanRef !== rec.path) target = cleanRef
        else {
          const matches = (byBasename.get(posixpath.basename(cleanRef)) || []).filter((p) => p !== rec.path)
          if (matches.length === 1) target = matches[0]
        }
        if (target) {
          spawnsMap[rec.path].add(target)
          spawnedByMap[target].add(rec.path)
        }
      }
    } else {
      for (const spec of rec.raw_imports) {
        const target = resolveTsImport(rec.path, spec, fileSet)
        if (target) {
          importsMap[rec.path].add(target)
          importedByMap[target].add(rec.path)
        }
      }
    }
    delete rec.raw_imports
    delete rec.script_refs
  }

  const fileEntries = records
    .sort((a, b) => a.path.localeCompare(b.path))
    .map((rec) => ({
      ...rec,
      imports: [...importsMap[rec.path]].sort(),
      importedBy: [...importedByMap[rec.path]].sort(),
      spawns: [...spawnsMap[rec.path]].sort(),
      spawnedBy: [...spawnedByMap[rec.path]].sort(),
    }))

  const stats = {
    files: fileEntries.length,
    symbols: fileEntries.reduce((s, f) => s + f.symbols.length, 0),
    calls: fileEntries.reduce((s, f) => s + f.calls.length, 0),
    anchors: fileEntries.reduce((s, f) => s + f.anchors.length, 0),
    importEdges: fileEntries.reduce((s, f) => s + f.imports.length, 0),
    spawnEdges: fileEntries.reduce((s, f) => s + f.spawns.length, 0),
  }

  return {
    version: '0.7.0',
    engine: 'opentology-plus',
    root: absRoot,
    stats,
    files: fileEntries,
  }
}

export function writeIndex(rootDir, outPath) {
  const index = buildIndex(rootDir)
  mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true })
  writeFileSync(outPath, JSON.stringify(index, null, 2), 'utf8')
  return index
}
