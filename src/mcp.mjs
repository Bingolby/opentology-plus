import { existsSync } from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { writeIndex } from './indexer.mjs'
import { queryIndex } from './query.mjs'
import { createLocateSession, locateCode } from './locate.mjs'

const TOOLS = [
  {
    name: 'opentology_locate',
    description: 'Unified code navigation tool with two modes: (1) mode="locate" (default) for cross-file editing, caller discovery, and mirror/UAT isolation (compact file:line + graph notes; batch parallel reads/edits across returned files to minimize turns); (2) mode="explore" for architecture Q&A and unfamiliar end-to-end flows (returns 1-hop dependency flow + verbatim line-numbered source in 1-2 calls, replacing Read). Auto-scans if index is missing.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Identifier, dotted symbol (Class.method), route (/api/...), header, intent, or literal text (including non-ASCII/UI text).',
        },
        root: {
          type: 'string',
          description: 'Repository root directory (defaults to server --root).',
        },
        budget: {
          type: 'number',
          description: 'Max output character budget (default 1800).',
        },
        contextLines: {
          type: 'number',
          description: 'Optional surrounding source lines (1-5, default 0) to include around hit lines within budget.',
        },
        includeIsolated: {
          type: 'boolean',
          description: 'Include mirror/backup/bundle/test files in primary HITS (default false).',
        },
        mode: {
          type: 'string',
          enum: ['locate', 'explore'],
          description: 'Use "locate" (default) for exact symbol/line localization, or "explore" for graph-guided architectural chain + verbatim source excerpts.',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'opentology_query',
    description: 'Query OpenTology-Plus code graph (defs, line numbers, imports, imported by, 2-hop callers, spawns, routes/env/headers). Auto-scans if index is missing.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Short English symbols, module names, routes, env vars, or headers separated by spaces.',
        },
        root: {
          type: 'string',
          description: 'Repository root directory (defaults to server --root).',
        },
        budget: {
          type: 'number',
          description: 'Max output character budget (default 3600).',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'opentology_scan',
    description: 'Build or refresh the OpenTology-Plus index for a repository.',
    inputSchema: {
      type: 'object',
      properties: {
        root: {
          type: 'string',
          description: 'Repository root directory (defaults to server --root).',
        },
        outPath: {
          type: 'string',
          description: 'Optional output path for index.json (defaults to <root>/.opentology-plus/index.json).',
        },
      },
    },
  },
]

function callTool(name, args, defaultRoot, session) {
  const rootDir = path.resolve(args?.root || defaultRoot)

  if (name === 'opentology_locate') {
    const q = typeof args?.query === 'string' ? args.query.trim() : ''
    if (!q) {
      return {
        content: [{ type: 'text', text: 'Error: query must be a non-empty string' }],
        isError: true,
      }
    }
    const mode = args?.mode === 'explore' ? 'explore' : 'locate'
    const rawBudget = Number(args?.budget)
    const budget = Number.isFinite(rawBudget) && rawBudget > 0 ? rawBudget : (mode === 'explore' ? undefined : 1800)
    const rawCtx = Number(args?.contextLines)
    const contextLines = Number.isFinite(rawCtx) && rawCtx > 0 ? Math.min(5, Math.floor(rawCtx)) : 0
    const res = locateCode(rootDir, q, {
      budget,
      contextLines,
      includeIsolated: Boolean(args?.includeIsolated),
      mode,
      session,
    })
    return { content: [{ type: 'text', text: res.text }] }
  }

  if (name === 'opentology_query') {
    const q = typeof args?.query === 'string' ? args.query.trim() : ''
    if (!q) {
      return {
        content: [{ type: 'text', text: 'Error: query must be a non-empty string' }],
        isError: true,
      }
    }
    const indexPath = path.join(rootDir, '.opentology-plus', 'index.json')
    if (!existsSync(indexPath)) {
      writeIndex(rootDir, indexPath)
    }
    const rawBudget = Number(args?.budget)
    const budget = Number.isFinite(rawBudget) && rawBudget > 0 ? rawBudget : 3600
    const text = queryIndex(indexPath, q, { budget })
    return { content: [{ type: 'text', text }] }
  }

  if (name === 'opentology_scan') {
    const outPath = args?.outPath
      ? path.resolve(rootDir, String(args.outPath))
      : path.join(rootDir, '.opentology-plus', 'index.json')
    const idx = writeIndex(rootDir, outPath)
    return {
      content: [{ type: 'text', text: JSON.stringify({ ok: true, outPath, stats: idx.stats }) }],
    }
  }

  return {
    content: [{ type: 'text', text: `Unknown tool: ${name}` }],
    isError: true,
  }
}

/**
 * Handle a single JSON-RPC 2.0 request/notification for the OpenTology-Plus MCP server.
 */
export function handleRpcMessage(msg, { defaultRoot = process.cwd(), session = null } = {}) {
  if (!msg || typeof msg !== 'object') {
    return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } }
  }

  const { id, method, params } = msg
  if (id === undefined || method === 'notifications/initialized') {
    return null
  }

  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: params?.protocolVersion || '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'opentology-plus', version: '0.6.0' },
      },
    }
  }

  if (method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} }
  }

  if (method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: TOOLS } }
  }

  if (method === 'tools/call') {
    try {
      const result = callTool(params?.name, params?.arguments || {}, defaultRoot, session || createLocateSession())
      return { jsonrpc: '2.0', id, result }
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
          isError: true,
        },
      }
    }
  }

  return {
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Method not found: ${method}` },
  }
}

/**
 * Start a newline-delimited JSON-RPC stdio MCP server.
 */
export function startMcpServer({ defaultRoot = process.cwd() } = {}) {
  const session = createLocateSession()
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
  rl.on('line', (line) => {
    const trimmed = line.trim()
    if (!trimmed) return
    let msg
    try {
      msg = JSON.parse(trimmed)
    } catch {
      process.stdout.write(
        JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n',
      )
      return
    }
    const res = handleRpcMessage(msg, { defaultRoot, session })
    if (res !== null) {
      process.stdout.write(JSON.stringify(res) + '\n')
    }
  })
}
