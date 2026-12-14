#!/usr/bin/env node
import { writeIndex } from '../src/indexer.mjs'
import { queryIndex } from '../src/query.mjs'
import { computeImpact, impactIndex } from '../src/impact.mjs'

const [cmd, ...args] = process.argv.slice(2)

function printUsage() {
  console.error(
    'Usage:\n' +
      '  opentology-plus scan <dir> -o <index.json>\n' +
      '  opentology-plus query <index.json> <keywords> [--budget 3600]\n' +
      '  opentology-plus impact <index.json> <target...> [--root dir] [--budget 3000] [--include-mirrors] [--json]',
  )
}

function parseImpactArgs(rest) {
  const targets = []
  const opts = {}
  let json = false
  let stopFlags = false

  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]
    if (!stopFlags && a === '--') {
      stopFlags = true
      continue
    }
    if (!stopFlags && a === '--include-mirrors') {
      opts.includeMirrors = true
    } else if (!stopFlags && a === '--json') {
      json = true
    } else if (!stopFlags && a === '--root') {
      opts.root = rest[++i]
    } else if (!stopFlags && a.startsWith('--root=')) {
      opts.root = a.slice('--root='.length)
    } else if (!stopFlags && a === '--budget') {
      opts.budget = Number(rest[++i])
    } else if (!stopFlags && a.startsWith('--budget=')) {
      opts.budget = Number(a.slice('--budget='.length))
    } else if (!stopFlags && a === '--hops') {
      opts.hops = Number(rest[++i])
    } else if (!stopFlags && a.startsWith('--hops=')) {
      opts.hops = Number(a.slice('--hops='.length))
    } else {
      targets.push(a)
    }
  }
  return { targets, opts, json }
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
} else if (cmd === 'impact') {
  const indexPath = args[0]
  const { targets, opts, json } = parseImpactArgs(args.slice(1))
  if (!indexPath || targets.length === 0) {
    printUsage()
    process.exit(1)
  }
  if (json) {
    console.log(JSON.stringify(computeImpact(indexPath, targets, opts), null, 2))
  } else {
    console.log(impactIndex(indexPath, targets, opts))
  }
} else {
  printUsage()
  process.exit(1)
}
