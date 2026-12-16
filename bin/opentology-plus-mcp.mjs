#!/usr/bin/env node
import { startMcpServer } from '../src/mcp.mjs'

const args = process.argv.slice(2)
let defaultRoot = process.cwd()

for (let i = 0; i < args.length; i++) {
  if (args[i] === '--root' && args[i + 1]) {
    defaultRoot = args[++i]
  } else if (args[i].startsWith('--root=')) {
    defaultRoot = args[i].slice('--root='.length)
  }
}

startMcpServer({ defaultRoot })
