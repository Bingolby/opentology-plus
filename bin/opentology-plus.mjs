#!/usr/bin/env node
import { writeIndex } from '../src/indexer.mjs'
import { queryIndex } from '../src/query.mjs'
import { initProject } from '../src/init.mjs'

const [cmd, ...args] = process.argv.slice(2)

function printUsage() {
  console.error(
    'Usage:\n' +
      '  opentology-plus scan <dir> -o <index.json>\n' +
      '  opentology-plus query <index.json> <keywords> [--budget 3600]\n' +
      '  opentology-plus init [dir] [--agents] [--skill] [--mcp] [--all] [--no-scan] [--skill-dir .agents/skills] [--local-path]',
  )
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

if (cmd === 'scan') {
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
