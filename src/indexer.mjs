import { readFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import posixpath from 'node:path/posix'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const IGNORE_DIRS = new Set([
  '.git', 'node_modules', '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache',
  'dist', 'build', 'coverage', '.next', '.nuxt', '.turbo', '.cache',
  'vendor', 'graphify-out', '.opentology', '.opentology-plus', 'archify-out', '.venv', 'venv',
  '.pi', '.agents', '.claude', '.cursor', '.trae', '.codex', '.windsurf', '.vscode', '.idea',
])

const TS_NOISE = new Set([
  'trim', 'toLowerCase', 'toUpperCase', 'split', 'join', 'replace', 'replaceAll',
  'slice', 'startsWith', 'endsWith', 'includes', 'match', 'test', 'exec',
  'map', 'filter', 'reduce', 'forEach', 'find', 'some', 'every', 'push', 'pop',
  'keys', 'values', 'entries', 'fromEntries', 'assign', 'stringify', 'parse',
  'resolve', 'reject', 'all', 'catch', 'then', 'finally', 'log', 'info', 'warn', 'error',
  'isArray', 'isFinite', 'isInteger', 'now', 'toISOString', 'toString', 'has', 'get', 'set', 'delete',
])

const KT_NOISE = new Set([
  'if', 'for', 'while', 'when', 'catch', 'return', 'throw', 'super', 'this',
  'listOf', 'mutableListOf', 'mapOf', 'mutableMapOf', 'setOf', 'emptyList', 'emptyMap', 'emptySet', 'arrayOf',
  'let', 'run', 'also', 'apply', 'with', 'takeIf', 'takeUnless', 'runCatching',
  'getOrNull', 'getOrDefault', 'getOrElse', 'onFailure', 'onSuccess',
  'map', 'mapNotNull', 'filter', 'forEach', 'any', 'all', 'none', 'first', 'firstOrNull', 'find', 'count',
  'joinToString', 'startsWith', 'endsWith', 'contains', 'replace', 'trim', 'split',
  'isBlank', 'isNotBlank', 'isEmpty', 'isNotEmpty', 'orEmpty',
  'toString', 'toInt', 'toLong', 'toDouble', 'toByteArray',
  'optString', 'optInt', 'optBoolean', 'optLong', 'optJSONObject', 'optJSONArray',
  'put', 'get', 'set', 'add', 'remove', 'clear', 'size', 'length',
  'remember', 'mutableStateOf', 'mutableIntStateOf', 'mutableStateListOf', 'mutableStateMapOf',
  'Color', 'Modifier', 'Box', 'Row', 'Column', 'Spacer', 'Text', 'item', 'items',
  'launch', 'withContext', 'delay', 'repeat', 'require', 'check', 'error', 'println',
  'd', 'e', 'w', 'i', 'v', 'info', 'warn', 'log',
])

const KT_SKIP_EXPORT_NAMES = new Set(['main', 'equals', 'hashCode', 'toString', 'copy', 'component1'])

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
        if (['.ts', '.tsx', '.mts', '.js', '.jsx', '.mjs', '.cjs', '.py', '.kt', '.kts', '.java', '.c', '.cc', '.cpp', '.cxx', '.h', '.hpp', '.proto'].includes(ext)) {
          const st = statSync(full)
          if (st.size > 0 && st.size < 2 * 1024 * 1024) {
            out.push(path.relative(rootDir, full).split(path.sep).join('/'))
          }
        } else if (ext === '.html' || ext === '.htm') {
          const st = statSync(full)
          if (st.size > 0 && st.size < 512 * 1024) {
            const head = readFileSync(full, 'utf8')
            if (/<script\b/i.test(head)) {
              out.push(path.relative(rootDir, full).split(path.sep).join('/'))
            }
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
    for (const m of line.matchAll(/(?:fetch|api|post|get|del|request)\s*\(\s*[`'"](\/api\/[A-Za-z0-9_/:.?=&${}-]+)[`'"]/g)) {
      const cleanRoute = m[1].replace(/\$\{[^}]+\}/g, ':param').split('?')[0]
      if (cleanRoute) anchors.push({ kind: 'route', value: cleanRoute, line: lineNo })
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

function stripKotlinComments(line, state) {
  let noComment = ''
  let codeOnly = ''
  let i = 0
  while (i < line.length) {
    const ch = line[i]
    const next = line[i + 1]

    if (state.inBlockComment) {
      if (ch === '*' && next === '/') {
        state.inBlockComment = false
        i += 2
      } else {
        i += 1
      }
      continue
    }

    if (state.inTripleString) {
      if (ch === '"' && line.slice(i, i + 3) === '"""') {
        state.inTripleString = false
        noComment += '"""'
        codeOnly += '   '
        i += 3
      } else {
        noComment += ch
        codeOnly += ' '
        i += 1
      }
      continue
    }

    if (ch === '/' && next === '*') {
      state.inBlockComment = true
      i += 2
      continue
    }
    if (ch === '/' && next === '/') {
      break
    }

    if (ch === '"' && line.slice(i, i + 3) === '"""') {
      state.inTripleString = true
      noComment += '"""'
      codeOnly += '   '
      i += 3
      continue
    }

    if (ch === '"') {
      noComment += '"'
      codeOnly += ' '
      i += 1
      while (i < line.length) {
        const sc = line[i]
        noComment += sc
        if (sc === '\\' && i + 1 < line.length) {
          noComment += line[i + 1]
          codeOnly += '  '
          i += 2
          continue
        }
        codeOnly += ' '
        i += 1
        if (sc === '"') break
      }
      continue
    }

    if (ch === '\'') {
      noComment += '\''
      codeOnly += ' '
      i += 1
      while (i < line.length) {
        const sc = line[i]
        noComment += sc
        if (sc === '\\' && i + 1 < line.length) {
          noComment += line[i + 1]
          codeOnly += '  '
          i += 2
          continue
        }
        codeOnly += ' '
        i += 1
        if (sc === '\'') break
      }
      continue
    }

    noComment += ch
    codeOnly += ch
    i += 1
  }
  return { noComment, codeOnly }
}

function scanKotlinFile(rootDir, rel) {
  const text = readFileSync(path.join(rootDir, rel), 'utf8')
  const lines = text.split(/\r?\n/)
  const symbols = []
  const calls = []
  const rawImports = []
  const anchors = []
  const exportedSymbols = []
  const idents = new Set()
  let ktPackage = ''

  const state = { inBlockComment: false, inTripleString: false }
  const classStack = [] // [{ name, depth, isCompanion }]
  let pendingType = null // { name, startParen, sawOpenParen, isCompanion }
  let pendingFun = null // { name, startParen, sawOpenParen, line }
  let currentFn = null
  let fnBraceDepth = -1
  let exprFn = null
  let exprParenBase = -1
  let braceDepth = 0
  let parenDepth = 0

  const extractCallsFrom = (snippet, callerName, lineNo, skipDeclLine = false) => {
    if (!callerName || !snippet) return
    const tailSelf = callerName.split('.').pop()
    for (const m of snippet.matchAll(/\b([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?)\s*\(/g)) {
      const callee = m[1]
      const tail = callee.split('.').pop()
      if (KT_NOISE.has(callee) || KT_NOISE.has(tail)) continue
      if (skipDeclLine && (callee === callerName || tail === tailSelf)) continue
      if (callee === callerName || tail === tailSelf) continue
      calls.push({ caller: callerName, callee, line: lineNo })
    }
  }

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1
    const { noComment, codeOnly } = stripKotlinComments(lines[i], state)
    const trimmed = codeOnly.trim()

    // Collect identifiers from non-comment, non-string code for implicit same-package / wildcard resolution
    if (trimmed) {
      for (const m of codeOnly.matchAll(/\b([A-Za-z_]\w{2,})\b/g)) {
        idents.add(m[1])
      }
    }

    // Anchors from non-comment text (includes string literals)
    if (noComment.trim()) {
      for (const m of noComment.matchAll(/@(GET|POST|PUT|DELETE|PATCH|HEAD)\s*\(\s*"([^"]+)"/g)) {
        anchors.push({ kind: 'route', value: `${m[1]} ${m[2]}`, line: lineNo })
      }
      for (const m of noComment.matchAll(/"(\/api\/[^"?\s#]+)/g)) {
        anchors.push({ kind: 'route', value: m[1], line: lineNo })
      }
      for (const m of noComment.matchAll(/"(X-[A-Za-z0-9-]+|x-token|x-request-id|idempotency-key)"/g)) {
        anchors.push({ kind: 'header', value: m[1], line: lineNo })
      }
      for (const m of noComment.matchAll(/"((?:[a-z][a-z0-9_]*\.){2,}[A-Z][A-Z0-9_]{2,})"/g)) {
        anchors.push({ kind: 'intent', value: m[1], line: lineNo })
      }
      for (const m of noComment.matchAll(/System\.getenv\(\s*"([A-Z][A-Z0-9_]{2,})"\s*\)/g)) {
        anchors.push({ kind: 'env', value: m[1], line: lineNo })
      }
    }

    // Package & imports
    if (trimmed) {
      const pkgM = trimmed.match(/^package\s+([A-Za-z_][\w.]*)/)
      if (pkgM && !ktPackage) ktPackage = pkgM[1]

      const impM = trimmed.match(/^import\s+([A-Za-z_][\w.]*?)(\.\*)?(?:\s+as\s+[A-Za-z_]\w*)?\s*;?$/)
      if (impM) {
        rawImports.push({ fqn: impM[1], wildcard: Boolean(impM[2]) })
      }
    }

    const parentEntry = classStack.length > 0 ? classStack[classStack.length - 1] : null
    const atClassTop = parentEntry !== null && braceDepth === parentEntry.depth + 1
    const atFileTop = classStack.length === 0 && !currentFn && braceDepth === 0
    const canDeclareType = atFileTop || atClassTop
    const canDeclareMember = (atFileTop || atClassTop) && !pendingFun

    let declLineMatched = false
    let handledExprLine = false
    let openedTypeThisLine = false

    if (trimmed && !trimmed.startsWith('package ') && !trimmed.startsWith('import ')) {
      // 1) Companion object
      const compM = canDeclareType && codeOnly.match(/^\s*(?:(?:public|private|protected|internal)\s+)?companion\s+object(?:\s+([A-Za-z_]\w*))?/)
      if (compM) {
        declLineMatched = true
        const ownerName = parentEntry ? parentEntry.name : (compM[1] || 'Companion')
        if (codeOnly.includes('{')) {
          classStack.push({ name: ownerName, depth: braceDepth, isCompanion: true })
          openedTypeThisLine = true
          pendingType = null
        } else {
          pendingType = { name: ownerName, startParen: parenDepth, sawOpenParen: false, isCompanion: true }
        }
      }

      // 2) Class / Interface / Object
      const typeM = !declLineMatched && canDeclareType && codeOnly.match(/^\s*(?:@[A-Za-z_][\w.]*(?:\([^)]*\))?\s*)*(?:(public|private|protected|internal|abstract|open|final|sealed|data|enum|value|inline|inner|annotation|expect|actual)\s+)*(class|interface|object)\s+([A-Za-z_]\w*)/)
      if (typeM) {
        declLineMatched = true
        const rawKw = typeM[2]
        const rawName = typeM[3]
        const modPrefix = codeOnly.slice(0, codeOnly.indexOf(rawKw))
        const isPrivate = /\bprivate\b/.test(modPrefix)
        const kind = rawKw === 'interface' ? 'Interface' : rawKw === 'object' ? 'Object' : 'Class'
        const qname = parentEntry ? `${parentEntry.name}.${rawName}` : rawName
        symbols.push({ name: qname, kind, line: lineNo })
        if (!parentEntry && !isPrivate && !KT_SKIP_EXPORT_NAMES.has(rawName)) {
          exportedSymbols.push(rawName)
        }
        const openIdx = codeOnly.indexOf('{')
        const closeIdx = codeOnly.lastIndexOf('}')
        // Only push onto classStack if `{` opens and doesn't close on the exact same line (empty `{}` body)
        if (openIdx >= 0 && (closeIdx < openIdx || (codeOnly.match(/\{/g) || []).length > (codeOnly.match(/\}/g) || []).length)) {
          classStack.push({ name: qname, depth: braceDepth, isCompanion: false })
          openedTypeThisLine = true
          pendingType = null
        } else if (openIdx < 0) {
          const lineOpensP = (codeOnly.match(/\(/g) || []).length
          const lineClosesP = (codeOnly.match(/\)/g) || []).length
          const nextParen = parenDepth + lineOpensP - lineClosesP
          if (lineOpensP > 0 && nextParen > parenDepth) {
            pendingType = { name: qname, startParen: parenDepth, sawOpenParen: true, isCompanion: false }
          } else {
            pendingType = null
          }
        }
      }

      // 3) typealias
      const taM = !declLineMatched && canDeclareType && codeOnly.match(/^\s*(?:(private|internal|public|protected)\s+)?typealias\s+([A-Za-z_]\w*)/)
      if (taM) {
        declLineMatched = true
        const qname = parentEntry ? `${parentEntry.name}.${taM[2]}` : taM[2]
        symbols.push({ name: qname, kind: 'Type', line: lineNo })
        if (!parentEntry && taM[1] !== 'private' && !KT_SKIP_EXPORT_NAMES.has(taM[2])) {
          exportedSymbols.push(taM[2])
        }
      }

      // 4) Function declaration (top-level or class/object member, never local nested fun inside a function body)
      const funM = !declLineMatched && canDeclareMember && codeOnly.match(/^\s*(?:@[A-Za-z_][\w.]*(?:\([^)]*\))?\s*)*(?:(?:public|private|protected|internal|override|open|final|abstract|suspend|inline|infix|operator|tailrec|external|expect|actual)\s+)*fun\s+(?:<[^>]+>\s+)?(?:(?:[A-Za-z_][\w.<>, ?*]*)\.)?([A-Za-z_]\w*)\s*\(/)
      if (funM) {
        declLineMatched = true
        const rawName = funM[1]
        const funPos = codeOnly.search(/\bfun\b/)
        const modPrefix = funPos >= 0 ? codeOnly.slice(0, funPos) : ''
        const isPrivate = /\bprivate\b/.test(modPrefix)
        const owner = parentEntry ? parentEntry.name : null
        const qname = owner ? `${owner}.${rawName}` : rawName
        const kind = owner ? 'Method' : 'Function'
        symbols.push({ name: qname, kind, line: lineNo })
        if (!owner && !isPrivate && !KT_SKIP_EXPORT_NAMES.has(rawName)) {
          exportedSymbols.push(rawName)
        }

        // Determine if body is `{ ... }`, `= expr`, or multi-line signature
        const afterName = codeOnly.slice(codeOnly.indexOf(rawName) + rawName.length)
        const lineOpens = (afterName.match(/\(/g) || []).length
        const lineCloses = (afterName.match(/\)/g) || []).length
        const hasOpenBrace = afterName.includes('{')
        const eqMatch = afterName.match(/\)[^=]*=(?!=)(.*)$/)
        if (hasOpenBrace) {
          const braceOpens = (codeOnly.match(/\{/g) || []).length
          const braceCloses = (codeOnly.match(/\}/g) || []).length
          if (braceOpens > braceCloses) {
            currentFn = qname
            fnBraceDepth = braceDepth
          } else {
            // Single-line block body: fun foo() { bar() }
            const inner = codeOnly.slice(codeOnly.indexOf('{') + 1, codeOnly.lastIndexOf('}'))
            extractCallsFrom(inner, qname, lineNo, true)
          }
          handledExprLine = true
        } else if (eqMatch) {
          const rhs = eqMatch[1]
          extractCallsFrom(rhs, qname, lineNo, true)
          handledExprLine = true
          const nextParen = parenDepth + (codeOnly.match(/\(/g) || []).length - (codeOnly.match(/\)/g) || []).length
          if (nextParen > parenDepth || rhs.trim() === '') {
            exprFn = qname
            exprParenBase = parenDepth
          }
        } else if (lineOpens > lineCloses) {
          pendingFun = { name: qname, startParen: parenDepth, sawOpenParen: true, line: lineNo }
        }
      }

      // 5) Constants (const val anywhere at top/object level, or uppercase top-level val)
      if (!declLineMatched && canDeclareMember) {
        const constValM = codeOnly.match(/^\s*(?:(public|private|protected|internal)\s+)?const\s+val\s+([A-Za-z_]\w*)/)
        const topUpperValM = !constValM && atFileTop && codeOnly.match(/^\s*(?:(public|private|protected|internal)\s+)?val\s+([A-Z][A-Z0-9_]{2,})\b/)
        const cm = constValM || topUpperValM
        if (cm) {
          declLineMatched = true
          const owner = parentEntry ? parentEntry.name : null
          const qname = owner ? `${owner}.${cm[2]}` : cm[2]
          symbols.push({ name: qname, kind: 'Const', line: lineNo })
          if (!owner && cm[1] !== 'private' && !KT_SKIP_EXPORT_NAMES.has(cm[2])) {
            exportedSymbols.push(cm[2])
          }
        }
      }
    }

    // Track multi-line pending type / function headers
    if (!declLineMatched && pendingType) {
      if (codeOnly.includes('(')) pendingType.sawOpenParen = true
      const openIdx = codeOnly.indexOf('{')
      const lineOpensP = (codeOnly.match(/\(/g) || []).length
      const lineClosesP = (codeOnly.match(/\)/g) || []).length
      const nextParen = parenDepth + lineOpensP - lineClosesP
      if (openIdx >= 0 && nextParen <= pendingType.startParen) {
        const braceOpens = (codeOnly.match(/\{/g) || []).length
        const braceCloses = (codeOnly.match(/\}/g) || []).length
        if (braceOpens > braceCloses) {
          classStack.push({ name: pendingType.name, depth: braceDepth, isCompanion: pendingType.isCompanion })
          openedTypeThisLine = true
        }
        pendingType = null
      } else if (nextParen <= pendingType.startParen && !codeOnly.includes('{') && !trimmed.startsWith(':') && !trimmed.endsWith(',')) {
        // Multi-line constructor closed without opening a class body (e.g. bodyless data class)
        if (trimmed && !trimmed.startsWith(')')) pendingType = null
      }
    }

    if (!declLineMatched && pendingFun) {
      const openIdx = codeOnly.indexOf('{')
      const lineOpensP = (codeOnly.match(/\(/g) || []).length
      const lineClosesP = (codeOnly.match(/\)/g) || []).length
      const nextParen = parenDepth + lineOpensP - lineClosesP
      if (openIdx >= 0 && nextParen <= pendingFun.startParen) {
        const braceOpens = (codeOnly.match(/\{/g) || []).length
        const braceCloses = (codeOnly.match(/\}/g) || []).length
        if (braceOpens > braceCloses) {
          currentFn = pendingFun.name
          fnBraceDepth = braceDepth
        }
        pendingFun = null
      } else if (nextParen <= pendingFun.startParen && /=(?!=)/.test(codeOnly)) {
        const eqIdx = codeOnly.indexOf('=')
        extractCallsFrom(codeOnly.slice(eqIdx + 1), pendingFun.name, lineNo, true)
        handledExprLine = true
        if (codeOnly.slice(eqIdx + 1).trim() === '') {
          exprFn = pendingFun.name
          exprParenBase = pendingFun.startParen
        }
        pendingFun = null
      } else if (nextParen <= pendingFun.startParen && trimmed.startsWith(')')) {
        // Wait at most for next line if body opens on following line
      }
    }

    // Call extraction for active block-body or continuation single-expression function
    if (!declLineMatched && !handledExprLine) {
      if (currentFn) {
        extractCallsFrom(codeOnly, currentFn, lineNo, false)
      } else if (exprFn) {
        extractCallsFrom(codeOnly, exprFn, lineNo, false)
      }
    }

    // Update brace/paren depth
    const opensB = (codeOnly.match(/\{/g) || []).length
    const closesB = (codeOnly.match(/\}/g) || []).length
    const opensP = (codeOnly.match(/\(/g) || []).length
    const closesP = (codeOnly.match(/\)/g) || []).length
    braceDepth += opensB - closesB
    parenDepth += opensP - closesP

    if (exprFn && parenDepth <= exprParenBase && !trimmed.endsWith('=')) {
      exprFn = null
      exprParenBase = -1
    }
    if (currentFn && braceDepth <= fnBraceDepth && !declLineMatched) {
      currentFn = null
      fnBraceDepth = -1
    }
    while (classStack.length > 0 && !openedTypeThisLine && braceDepth <= classStack[classStack.length - 1].depth) {
      classStack.pop()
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
    lang: 'kotlin',
    loc: lines.length,
    symbols,
    calls: dedupCalls,
    raw_imports: rawImports,
    anchors: dedupAnchors,
    kt_package: ktPackage,
    kt_exported_symbols: [...new Set(exportedSymbols)],
    kt_idents: idents,
  }
}

function scanHtmlFile(rootDir, rel) {
  const text = readFileSync(path.join(rootDir, rel), 'utf8')
  const lines = text.split(/\r?\n/)
  const symbols = []
  const calls = []
  const rawImports = []
  const anchors = []
  let inScript = false
  let currentFn = null
  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1
    const line = lines[i]
    for (const m of line.matchAll(/<script[^>]*\bsrc=['"]([^'"]+)['"]/gi)) {
      if (!/^https?:\/\//i.test(m[1])) rawImports.push(m[1].startsWith('.') ? m[1] : `./${m[1].replace(/^\/+/, '')}`)
    }
    if (/<script\b(?![^>]*\bsrc=)/i.test(line)) inScript = true
    if (inScript) {
      const fnM = line.match(/^\s*(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/)
      if (fnM) {
        symbols.push({ name: fnM[1], kind: 'Function', line: lineNo })
        currentFn = fnM[1]
      }
      for (const m of line.matchAll(/[`'"](\/api\/[A-Za-z0-9_/:.?=&${}-]+)[`'"]/g)) {
        const cleanRoute = m[1].replace(/\$\{[^}]+\}/g, ':param').split('?')[0]
        if (cleanRoute) anchors.push({ kind: 'route', value: cleanRoute, line: lineNo })
      }
      if (currentFn && !fnM) {
        for (const m of line.matchAll(/\b([A-Za-z_$][\w$]*)\s*\(/g)) {
          const callee = m[1]
          if (['if', 'for', 'while', 'switch', 'catch', 'return', 'new', 'function'].includes(callee) || TS_NOISE.has(callee) || callee === currentFn) continue
          calls.push({ caller: currentFn, callee, line: lineNo })
        }
      }
    }
    const lowLine = line.toLowerCase()
    if (lowLine.includes('</script>') && lowLine.lastIndexOf('</script>') > lowLine.lastIndexOf('<script')) {
      inScript = false; currentFn = null
    }
  }
  const seenA = new Set()
  const dedupAnchors = anchors.filter((a) => { const k = `${a.kind}:${a.value}`; if (seenA.has(k)) return false; seenA.add(k); return true }).slice(0, 40)
  return { path: rel, lang: 'html', loc: lines.length, symbols, calls: calls.slice(0, 80), raw_imports: [...new Set(rawImports)], anchors: dedupAnchors }
}

function scanJavaFile(rootDir, rel) {
  const text = readFileSync(path.join(rootDir, rel), 'utf8')
  const lines = text.split(/\r?\n/)
  const symbols = []; const rawImports = []; const exportedSymbols = []; const idents = new Set()
  let pkg = null; let currentClass = null
  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1; const line = lines[i]
    const pkgM = line.match(/^\s*package\s+([A-Za-z_][\w.]*)\s*;/)
    if (pkgM && !pkg) pkg = pkgM[1]
    const impM = line.match(/^\s*import\s+(?:static\s+)?([A-Za-z_][\w.*]*)\s*;/)
    if (impM) rawImports.push({ fqn: impM[1].replace(/\.\*$/, ''), wildcard: impM[1].endsWith('.*') })
    const clsM = line.match(/^\s*(?:public\s+|protected\s+|private\s+|abstract\s+|final\s+|static\s+)*(?:class|interface|enum)\s+([A-Za-z_][\w]*)/)
    if (clsM) { symbols.push({ name: clsM[1], kind: 'Class', line: lineNo }); exportedSymbols.push(clsM[1]); currentClass = clsM[1] }
    else if (currentClass) {
      const mM = line.match(/^\s*(?:public|protected|private)\s+(?:static\s+|final\s+|synchronized\s+|native\s+)*[A-Za-z0-9_<>\[\], ?]+\s+([a-zA-Z_][\w]*)\s*\(/)
      if (mM && !['if', 'for', 'while', 'switch', 'catch', currentClass].includes(mM[1])) {
        symbols.push({ name: `${currentClass}.${mM[1]}`, kind: 'Method', line: lineNo })
      }
    }
    for (const m of line.matchAll(/\b([A-Za-z_][A-Za-z0-9_]{2,})\b/g)) idents.add(m[1])
  }
  return { path: rel, lang: 'java', loc: lines.length, symbols, calls: [], raw_imports: rawImports, anchors: [], kt_package: pkg, kt_exported_symbols: [...new Set(exportedSymbols)], kt_idents: idents }
}

function scanCppFile(rootDir, rel) {
  const text = readFileSync(path.join(rootDir, rel), 'utf8')
  const lines = text.split(/\r?\n/)
  const symbols = []; const rawImports = []; const anchors = []
  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1; const line = lines[i]
    const incM = line.match(/^\s*#include\s+"([^"]+)"/)
    if (incM) rawImports.push(incM[1].startsWith('.') ? incM[1] : `./${incM[1]}`)
    const clsM = line.match(/^\s*(?:class|struct)\s+([A-Za-z_][\w]*)\b/)
    if (clsM) symbols.push({ name: clsM[1], kind: 'Class', line: lineNo })
    const jniM = line.match(/\b(Java_[A-Za-z0-9_]+)\s*\(/)
    if (jniM) { symbols.push({ name: jniM[1], kind: 'Function', line: lineNo }); anchors.push({ kind: 'jni', value: jniM[1], line: lineNo }) }
    else {
      const fnM = line.match(/^\s*(?:extern\s+"C"\s+)?(?:static\s+|inline\s+|virtual\s+)?[A-Za-z0-9_:*&<> ]+\s+([A-Za-z_][\w:]*)\s*\([^;]*\)\s*(?:const\s*)?\{/)
      if (fnM && !['if', 'for', 'while', 'switch', 'catch'].includes(fnM[1])) symbols.push({ name: fnM[1], kind: 'Function', line: lineNo })
    }
  }
  return { path: rel, lang: 'cpp', loc: lines.length, symbols, calls: [], raw_imports: [...new Set(rawImports)], anchors }
}

function scanProtoFile(rootDir, rel) {
  const text = readFileSync(path.join(rootDir, rel), 'utf8')
  const lines = text.split(/\r?\n/)
  const symbols = []; const rawImports = []
  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1; const line = lines[i]
    const impM = line.match(/^\s*import\s+['"]([^'"]+)['"]\s*;/)
    if (impM) rawImports.push(impM[1].startsWith('.') ? impM[1] : `./${impM[1]}`)
    const m = line.match(/^\s*(service|rpc|message|enum)\s+([A-Za-z_][\w]*)/)
    if (m) symbols.push({ name: m[2], kind: m[1][0].toUpperCase() + m[1].slice(1), line: lineNo })
  }
  return { path: rel, lang: 'proto', loc: lines.length, symbols, calls: [], raw_imports: [...new Set(rawImports)], anchors: [] }
}

export function buildIndex(rootDir) {
  const absRoot = path.resolve(rootDir)
  const files = walkFiles(absRoot)
  const fileSet = new Set(files)
  const pyFiles = files.filter((f) => f.endsWith('.py'))
  const ktFiles = files.filter((f) => f.endsWith('.kt') || f.endsWith('.kts'))
  const javaFiles = files.filter((f) => f.endsWith('.java'))
  const cppFiles = files.filter((f) => /\.(c|cc|cpp|cxx|h|hpp)$/i.test(f))
  const protoFiles = files.filter((f) => f.endsWith('.proto'))
  const htmlFiles = files.filter((f) => /\.html?$/i.test(f))
  const tsFiles = files.filter((f) => /\.(ts|tsx|mts|js|jsx|mjs|cjs)$/i.test(f))

  const records = []
  for (const rel of tsFiles) records.push(scanTsJsFile(absRoot, rel))
  for (const rel of ktFiles) records.push(scanKotlinFile(absRoot, rel))
  for (const rel of javaFiles) records.push(scanJavaFile(absRoot, rel))
  for (const rel of cppFiles) records.push(scanCppFile(absRoot, rel))
  for (const rel of protoFiles) records.push(scanProtoFile(absRoot, rel))
  for (const rel of htmlFiles) records.push(scanHtmlFile(absRoot, rel))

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

  // Build Kotlin symbol/package lookup maps
  const ktSymbolToFiles = new Map()
  const ktPackageToFiles = new Map()
  const addKtSym = (fqn, filePath) => {
    if (!ktSymbolToFiles.has(fqn)) ktSymbolToFiles.set(fqn, new Set())
    ktSymbolToFiles.get(fqn).add(filePath)
  }
  for (const rec of records) {
    if ((rec.lang !== 'kotlin' && rec.lang !== 'java') || !rec.kt_package) continue
    const pkg = rec.kt_package
    for (const sym of rec.kt_exported_symbols || []) {
      addKtSym(`${pkg}.${sym}`, rec.path)
    }
    const stem = posixpath.basename(rec.path).replace(/\.(kts?|java)$/i, '')
    if (stem) addKtSym(`${pkg}.${stem}`, rec.path)
    if (!ktPackageToFiles.has(pkg)) ktPackageToFiles.set(pkg, [])
    ktPackageToFiles.get(pkg).push({
      path: rec.path,
      symbols: (rec.kt_exported_symbols || []).filter((s) => s.length >= 3 && !KT_NOISE.has(s)),
    })
  }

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
    } else if (rec.lang === 'kotlin' || rec.lang === 'java') {
      const idents = rec.kt_idents || new Set()
      // 1) Explicit & wildcard imports
      for (const imp of rec.raw_imports) {
        if (imp.wildcard) {
          const siblings = (ktPackageToFiles.get(imp.fqn) || []).filter((s) => s.path !== rec.path)
          for (const sib of siblings) {
            if (siblings.length === 1 || sib.symbols.some((sym) => idents.has(sym))) {
              importsMap[rec.path].add(sib.path)
              importedByMap[sib.path].add(rec.path)
            }
          }
        } else {
          let targets = ktSymbolToFiles.get(imp.fqn)
          if (!targets || targets.size === 0) {
            const lastDot = imp.fqn.lastIndexOf('.')
            if (lastDot > 0) targets = ktSymbolToFiles.get(imp.fqn.slice(0, lastDot))
          }
          if (targets) {
            for (const target of targets) {
              if (target !== rec.path) {
                importsMap[rec.path].add(target)
                importedByMap[target].add(rec.path)
              }
            }
          }
        }
      }
      // 2) Same-package implicit references
      if (rec.kt_package) {
        const siblings = (ktPackageToFiles.get(rec.kt_package) || []).filter((s) => s.path !== rec.path)
        for (const sib of siblings) {
          if (sib.symbols.some((sym) => idents.has(sym))) {
            importsMap[rec.path].add(sib.path)
            importedByMap[sib.path].add(rec.path)
          }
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
    delete rec.kt_package
    delete rec.kt_exported_symbols
    delete rec.kt_idents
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
    version: '0.6.0',
    engine: 'opentology-plus',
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
