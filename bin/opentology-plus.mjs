#!/usr/bin/env node
import { writeIndex } from '../src/indexer.mjs'
import { queryIndex } from '../src/query.mjs'
import { initProject } from '../src/init.mjs'
import { locateCode } from '../src/locate.mjs'

const [cmd, ...args] = process.argv.slice(2)

function printUsage() {
  console.error(
    'Usage:\n' +
      '  opentology-plus locate <query> [--root dir] [--index path] [--budget 1800] [--context 0] [--include-isolated] [--json]\n' +
      '  opentology-plus scan <dir> -o <index.json>\n' +
      '  opentology-plus query <index.json> <keywords> [--budget 3600]\n' +
      '  opentology-plus init [dir] [--agents] [--skill] [--mcp] [--all] [--no-scan] [--skill-dir .agents/skills] [--local-path]',
  )
}

function parseLocateArgs(rest) {
  let root = '.'
  let indexPath = ''
  let budget = 1800
  let contextLines = 0
  let includeIsolated = false
  let asJson = false
  const queryParts = []

  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]
    if (a === '--root' && rest[i + 1]) root = rest[++i]
    else if (a.startsWith('--root=')) root = a.slice('--root='.length)
    else if (a === '--index' && rest[i + 1]) indexPath = rest[++i]
    else if (a.startsWith('--index=')) indexPath = a.slice('--index='.length)
    else if (a === '--budget' && rest[i + 1]) budget = Number(rest[++i])
    else if (a.startsWith('--budget=')) budget = Number(a.slice('--budget='.length))
    else if ((a === '--context' || a === '-C') && rest[i + 1]) contextLines = Number(rest[++i])
    else if (a.startsWith('--context=')) contextLines = Number(a.slice('--context='.length))
    else if (a === '--include-isolated') includeIsolated = true
    else if (a === '--json') asJson = true
    else queryParts.push(a)
  }
  return { root, indexPath, budget, contextLines, includeIsolated, asJson, query: queryParts.join(' ').trim() }
}

function parseInitArgs(rest) {
  let dir = '.'
  const opts = {}
  let dirSet = false

  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]
    if (a === '--agents') opts.agents = true
    else if (a === '--skill') opts.skill = true
    else if (a === '--mcp') opts.mcp = true
    else if (a === '--all') opts.all = true
    else if (a === '--no-scan') opts.scan = false
    else if (a === '--local-path') opts.localPath = true
    else if (a === '--skill-dir' && rest[i + 1]) opts.skillDir = rest[++i]
    else if (a.startsWith('--skill-dir=')) opts.skillDir = a.slice('--skill-dir='.length)
    else if (!a.startsWith('-') && !dirSet) {
      dir = a
      dirSet = true
    } else {
      printUsage()
      process.exit(1)
    }
  }
  return { dir, opts }
}

if (cmd === 'locate') {
  const { root, indexPath, budget, contextLines, includeIsolated, asJson, query } = parseLocateArgs(args)
  if (!query) {
    printUsage()
    process.exit(1)
  }
  const res = locateCode(root, query, {
    indexPath: indexPath || undefined,
    budget,
    contextLines,
    includeIsolated,
  })
  console.log(asJson ? JSON.stringify(res, null, 2) : res.text)
} else if (cmd === 'scan') {
  const dir = args[0] || '.'
  const outIdx = args.indexOf('-o')
  const outPath = outIdx >= 0 ? args[outIdx + 1] : '.opentology-plus/index.json'
  const idx = writeIndex(dir, outPath)
  console.log(JSON.stringify({ ok: true, outPath, stats: idx.stats }))
} else if (cmd === 'query') {
  const indexPath = args[0]
  const budgetIdx = args.indexOf('--budget')
  const budget = budgetIdx >= 0 ? Number(args[budgetIdx + 1]) : 3600
  const qParts = args.slice(1).filter((a, i) => {
    const absIdx = i + 1
    return absIdx !== budgetIdx && absIdx !== budgetIdx + 1
  })
  console.log(queryIndex(indexPath, qParts.join(' '), { budget }))
} else if (cmd === 'init') {
  const { dir, opts } = parseInitArgs(args)
  console.log(JSON.stringify(initProject(dir, opts), null, 2))
} else {
  printUsage()
  process.exit(1)
}
