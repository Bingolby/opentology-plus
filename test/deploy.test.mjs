import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { handleRpcMessage } from '../src/mcp.mjs'
import { initProject } from '../src/init.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const CLI_BIN = path.resolve(HERE, '../bin/opentology-plus.mjs')
const MCP_BIN = path.resolve(HERE, '../bin/opentology-plus-mcp.mjs')

test('MCP handleRpcMessage handles initialize, ping, notifications, tools/list, and errors', () => {
  const initRes = handleRpcMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-03-26' },
  })
  assert.equal(initRes.id, 1)
  assert.equal(initRes.result.protocolVersion, '2025-03-26')
  assert.equal(initRes.result.serverInfo.name, 'opentology-plus')
  assert.equal(initRes.result.serverInfo.version, '0.6.0')

  assert.equal(handleRpcMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }), null)
  assert.deepEqual(handleRpcMessage({ jsonrpc: '2.0', id: 2, method: 'ping' }), {
    jsonrpc: '2.0',
    id: 2,
    result: {},
  })

  const listRes = handleRpcMessage({ jsonrpc: '2.0', id: 3, method: 'tools/list' })
  const toolNames = listRes.result.tools.map((t) => t.name)
  assert.deepEqual(toolNames, ['opentology_locate', 'opentology_query', 'opentology_scan'])

  const unknownMethod = handleRpcMessage({ jsonrpc: '2.0', id: 4, method: 'resources/list' })
  assert.equal(unknownMethod.error.code, -32601)

  const unknownTool = handleRpcMessage({
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: { name: 'no_such_tool', arguments: {} },
  })
  assert.equal(unknownTool.result.isError, true)

  const emptyQuery = handleRpcMessage({
    jsonrpc: '2.0',
    id: 6,
    method: 'tools/call',
    params: { name: 'opentology_query', arguments: { query: '   ' } },
  })
  assert.equal(emptyQuery.result.isError, true)
})

test('MCP opentology_query auto-scans fresh repo and opentology_scan refreshes index', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ot-plus-mcp-'))
  try {
    mkdirSync(path.join(tmp, 'src'), { recursive: true })
    writeFileSync(path.join(tmp, 'src/embed.py'), 'class Embedder:\n    def encode(self, x):\n        return x\n')
    writeFileSync(path.join(tmp, 'src/api.py'), 'from embed import Embedder\ndef run():\n    return Embedder().encode("hi")\n')

    assert.equal(existsSync(path.join(tmp, '.opentology-plus/index.json')), false)

    const qRes = handleRpcMessage(
      {
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: { name: 'opentology_query', arguments: { query: 'Embedder' } },
      },
      { defaultRoot: tmp },
    )
    assert.equal(qRes.result.isError, undefined)
    assert.equal(existsSync(path.join(tmp, '.opentology-plus/index.json')), true)
    const text = qRes.result.content[0].text
    assert.match(text, /src\/embed\.py/)
    assert.match(text, /imported by \(1\): src\/api\.py/)

    // Add a new file and verify opentology_scan picks it up
    writeFileSync(path.join(tmp, 'src/worker.py'), 'from embed import Embedder\n')
    const scanRes = handleRpcMessage(
      {
        jsonrpc: '2.0',
        id: 11,
        method: 'tools/call',
        params: { name: 'opentology_scan', arguments: {} },
      },
      { defaultRoot: tmp },
    )
    const scanPayload = JSON.parse(scanRes.result.content[0].text)
    assert.equal(scanPayload.ok, true)
    assert.equal(scanPayload.stats.files, 3)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('MCP stdio subprocess smoke test via bin/opentology-plus-mcp.mjs', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ot-plus-mcp-proc-'))
  try {
    mkdirSync(path.join(tmp, 'src'), { recursive: true })
    writeFileSync(path.join(tmp, 'src/ping.ts'), 'export function pingServer() { return "pong" }\n')

    const input = [
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } }),
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
      JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'opentology_query', arguments: { query: 'pingServer' } } }),
    ].join('\n') + '\n'

    const proc = spawnSync(process.execPath, [MCP_BIN, '--root', tmp], {
      input,
      encoding: 'utf8',
    })
    assert.equal(proc.status, 0, proc.stderr)
    const lines = proc.stdout.trim().split('\n').map((l) => JSON.parse(l))
    assert.equal(lines.length, 3) // notification produces no response
    assert.equal(lines[0].id, 1)
    assert.equal(lines[1].id, 2)
    assert.equal(lines[2].id, 3)
    assert.match(lines[2].result.content[0].text, /src\/ping\.ts/)
    assert.match(lines[2].result.content[0].text, /pingServer:1 \(Function\)/)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('initProject & CLI init create assets cleanly and stay idempotent across re-runs', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ot-plus-init-'))
  try {
    mkdirSync(path.join(tmp, 'src'), { recursive: true })
    writeFileSync(path.join(tmp, 'src/app.ts'), 'export function hello() { return 1 }\n')
    writeFileSync(path.join(tmp, 'AGENTS.md'), '# Existing Rules\n\nKeep tests passing.\n')
    writeFileSync(path.join(tmp, '.gitignore'), 'node_modules/\n')
    writeFileSync(
      path.join(tmp, '.mcp.json'),
      JSON.stringify({ mcpServers: { existing: { command: 'echo', args: ['hi'] } } }, null, 2),
    )

    const proc = spawnSync(process.execPath, [CLI_BIN, 'init', tmp], { encoding: 'utf8' })
    assert.equal(proc.status, 0, proc.stderr)
    const out = JSON.parse(proc.stdout)
    assert.equal(out.ok, true)
    assert.equal(out.stats.files, 1)

    assert.equal(existsSync(path.join(tmp, '.opentology-plus/index.json')), true)
    assert.equal(existsSync(path.join(tmp, '.agents/skills/opentology-plus/SKILL.md')), true)

    const gi = readFileSync(path.join(tmp, '.gitignore'), 'utf8')
    assert.match(gi, /\.opentology-plus\//)

    const agents = readFileSync(path.join(tmp, 'AGENTS.md'), 'utf8')
    assert.match(agents, /# Existing Rules/)
    assert.match(agents, /Keep tests passing\./)
    assert.match(agents, /<!-- opentology-plus:start -->/)
    assert.match(agents, /<!-- opentology-plus:end -->/)

    const mcp = JSON.parse(readFileSync(path.join(tmp, '.mcp.json'), 'utf8'))
    assert.deepEqual(mcp.mcpServers.existing, { command: 'echo', args: ['hi'] })
    assert.deepEqual(mcp.mcpServers['opentology-plus'], {
      command: 'opentology-plus-mcp',
      args: ['--root', '.'],
    })

    // Re-running init must be idempotent
    initProject(tmp)
    const gi2 = readFileSync(path.join(tmp, '.gitignore'), 'utf8')
    assert.equal(gi2.match(/\.opentology-plus\//g)?.length, 1)
    const agents2 = readFileSync(path.join(tmp, 'AGENTS.md'), 'utf8')
    assert.equal(agents2.match(/<!-- opentology-plus:start -->/g)?.length, 1)
    assert.equal(agents2, agents)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('init selective flags: --agents --no-scan and --mcp --local-path and --skill-dir', () => {
  const tmp1 = mkdtempSync(path.join(os.tmpdir(), 'ot-plus-sel1-'))
  const tmp2 = mkdtempSync(path.join(os.tmpdir(), 'ot-plus-sel2-'))
  try {
    const p1 = spawnSync(process.execPath, [CLI_BIN, 'init', tmp1, '--agents', '--no-scan'], { encoding: 'utf8' })
    assert.equal(p1.status, 0, p1.stderr)
    assert.equal(existsSync(path.join(tmp1, 'AGENTS.md')), true)
    assert.equal(existsSync(path.join(tmp1, '.gitignore')), true)
    assert.equal(existsSync(path.join(tmp1, '.mcp.json')), false)
    assert.equal(existsSync(path.join(tmp1, '.agents/skills/opentology-plus/SKILL.md')), false)
    assert.equal(existsSync(path.join(tmp1, '.opentology-plus/index.json')), false)

    const p2 = spawnSync(
      process.execPath,
      [CLI_BIN, 'init', tmp2, '--mcp', '--skill', '--skill-dir', '.claude/skills', '--local-path', '--no-scan'],
      { encoding: 'utf8' },
    )
    assert.equal(p2.status, 0, p2.stderr)
    assert.equal(existsSync(path.join(tmp2, 'AGENTS.md')), false)
    assert.equal(existsSync(path.join(tmp2, '.claude/skills/opentology-plus/SKILL.md')), true)
    const mcp2 = JSON.parse(readFileSync(path.join(tmp2, '.mcp.json'), 'utf8'))
    assert.equal(mcp2.mcpServers['opentology-plus'].command, 'node')
    assert.equal(mcp2.mcpServers['opentology-plus'].args[0], MCP_BIN)
    assert.equal(mcp2.mcpServers['opentology-plus'].args[1], '--root')
    assert.equal(mcp2.mcpServers['opentology-plus'].args[2], path.resolve(tmp2))
  } finally {
    rmSync(tmp1, { recursive: true, force: true })
    rmSync(tmp2, { recursive: true, force: true })
  }
})
