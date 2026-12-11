#!/usr/bin/env node
import { writeIndex } from '../src/indexer.mjs'
import { queryIndex } from '../src/query.mjs'

const [cmd, ...args] = process.argv.slice(2)

if (cmd === 'scan') {
  const dir = args[0] || '.'
  const outIdx = args.indexOf('-o')
  const outPath = outIdx >= 0 ? args[outIdx + 1] : '.opentology-plus/index.json'
  const idx = writeIndex(dir, outPath)
  console.log(JSON.stringify({ ok: true, outPath, stats: idx.stats }))
} else if (cmd === 'query') {
  const indexPath = args[0]
  const budgetIdx = args.indexOf('--budget')
  const budget = budgetIdx >= 0 ? Number(args[budgetIdx + 1]) : 3200
  const qParts = args.slice(1).filter((a, i) => {
    const absIdx = i + 1
    return absIdx !== budgetIdx && absIdx !== budgetIdx + 1
  })
  console.log(queryIndex(indexPath, qParts.join(' '), { budget }))
} else {
  console.error('Usage:\n  opentology-plus scan <dir> -o <index.json>\n  opentology-plus query <index.json> <keywords> [--budget 2400]')
  process.exit(1)
}
