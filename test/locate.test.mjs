import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createLocateSession, locateCode } from '../src/locate.mjs'
import { handleRpcMessage } from '../src/mcp.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const CLI_BIN = path.resolve(HERE, '../bin/opentology-plus.mjs')

test('locate uses compact direct mode with exact lines for clean multi-file symbol hits', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ot-locate-direct-'))
  try {
    mkdirSync(path.join(tmp, 'pkg'), { recursive: true })
    writeFileSync(path.join(tmp, 'pkg/common.py'), `def require_api_key(name):\n    return name\n\ndef other_helper():\n    return 1\n`)
    writeFileSync(path.join(tmp, 'pkg/a.py'), `from common import require_api_key\ndef run():\n    return require_api_key("A")\n`)
    writeFileSync(path.join(tmp, 'pkg/b.py'), `from common import require_api_key\ndef run():\n    return require_api_key("B")\n`)
    writeFileSync(path.join(tmp, 'pkg/c.py'), `from common import require_api_key\ndef run():\n    return require_api_key("C")\n`)
    writeFileSync(path.join(tmp, 'pkg/d.py'), `from common import require_api_key\ndef run():\n    return require_api_key("D")\n`)
    writeFileSync(path.join(tmp, 'pkg/unrelated.py'), `from common import other_helper\ndef run():\n    return other_helper()\n`)

    const res = locateCode(tmp, 'require_api_key')
    assert.equal(res.mode, 'direct')
    assert.equal(res.hits.length, 5)
    assert.equal(res.isolated.length, 0)
    assert.ok(!res.text.includes('ISOLATE'))
    assert.ok(!res.text.includes('GRAPH'))
    assert.ok(!res.text.includes('unrelated.py'))
    assert.ok(res.text.length < 450, `expected compact output, got ${res.text.length} chars:\n${res.text}`)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('locate enriches with ISOLATE and upstream/spawnedBy for mirrors, unreferenced copies, and dispatchers', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ot-locate-enrich-'))
  try {
    mkdirSync(path.join(tmp, 'prod'), { recursive: true })
    mkdirSync(path.join(tmp, 'prod_uat'), { recursive: true })
    mkdirSync(path.join(tmp, 'archive'), { recursive: true })
    writeFileSync(path.join(tmp, 'prod/getEmbedding.py'), `class GetEmbedding:\n    def encode(self, x):\n        return x\n`)
    writeFileSync(path.join(tmp, 'prod_uat/getEmbedding.py'), `class GetEmbedding:\n    def encode(self, x):\n        return x\n`)
    writeFileSync(path.join(tmp, 'archive/getEmbedding.py'), `class GetEmbedding:\n    def encode(self, x):\n        return x\n`)
    writeFileSync(path.join(tmp, 'prod/job.py'), `from getEmbedding import GetEmbedding\ndef run():\n    return GetEmbedding().encode("hi")\n`)
    writeFileSync(path.join(tmp, 'prod/scheduler.py'), `import subprocess\ndef tick():\n    subprocess.run(['python', 'job.py'])\n`)

    const res = locateCode(tmp, 'GetEmbedding')
    assert.equal(res.mode, 'enriched')
    assert.deepEqual(res.hits.map((h) => h.path), ['prod/getEmbedding.py', 'prod/job.py'])
    assert.deepEqual(res.isolated.map((i) => i.path), ['archive/getEmbedding.py', 'prod_uat/getEmbedding.py'])
    assert.match(res.text, /ISOLATE/)
    assert.match(res.text, /mirror\/backup/)
    assert.match(res.text, /unreferenced copy - verify/)
    assert.match(res.text, /scheduler\.py/)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('locate detects cross-language Kotlin+JS routes and isolates generated bundles', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ot-locate-cross-'))
  try {
    mkdirSync(path.join(tmp, 'app/src/main/java/com/demo'), { recursive: true })
    mkdirSync(path.join(tmp, 'server'), { recursive: true })
    mkdirSync(path.join(tmp, 'app/src/main/assets/nodejs-project'), { recursive: true })

    writeFileSync(
      path.join(tmp, 'app/src/main/java/com/demo/Api.kt'),
      `package com.demo\nobject Api {\n    fun songUrl(id: String) = "/api/song/url?id=" + id\n}\n`,
    )
    writeFileSync(
      path.join(tmp, 'server/index.js'),
      `app.get('/api/song/url', (req, res) => res.json({ url: '' }))\n`,
    )
    writeFileSync(
      path.join(tmp, 'app/src/main/assets/nodejs-project/main.js'),
      `app.get('/api/song/url', (req, res) => res.json({ url: '' }))\n`,
    )

    const res = locateCode(tmp, '/api/song/url')
    assert.equal(res.mode, 'enriched')
    assert.equal(res.hits.length, 2)
    assert.deepEqual(res.isolated.map((i) => i.path), ['app/src/main/assets/nodejs-project/main.js'])
    assert.match(res.text, /generated bundle/)
    assert.match(res.text, /cross-lang:.*javascript.*kotlin|cross-lang:.*kotlin.*javascript/)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('locate finds Chinese UI literals directly without returning no-match', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ot-locate-zh-'))
  try {
    mkdirSync(path.join(tmp, 'ui'), { recursive: true })
    writeFileSync(
      path.join(tmp, 'ui/Me.kt'),
      `package ui\nfun TestTools() {\n    KvRow("模拟行车") {}\n}\n`,
    )
    const res = locateCode(tmp, '模拟行车')
    assert.equal(res.hits.length, 1)
    assert.deepEqual(res.hits[0].lines, [3])
    assert.match(res.text, /ui\/Me\.kt: L3/)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('locate deduplicates repeated graph notes within a shared session', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ot-locate-dedup-'))
  try {
    mkdirSync(path.join(tmp, 'app'), { recursive: true })
    writeFileSync(path.join(tmp, 'app/Api.kt'), `package app\nobject Api {\n    fun callA() = "/api/a"\n}\n`)
    writeFileSync(path.join(tmp, 'app/Screen1.kt'), `package app\nfun ScreenOne() { Api.callA() }\n`)
    writeFileSync(path.join(tmp, 'app/Root.kt'), `package app\nfun RootApp() { ScreenOne() }\n`)
    writeFileSync(path.join(tmp, 'app/Shell.kt'), `package app\nfun ShellApp() { RootApp() }\n`)

    const session = createLocateSession()
    const r1 = locateCode(tmp, 'Api.callA', { session })
    assert.equal(r1.mode, 'enriched')
    assert.ok(r1.graphNotes.some((n) => n.startsWith('2-hop')))

    // Second query shares 2-hop note (skipped) and adds only new upstream note
    const r2 = locateCode(tmp, '/api/a', { session })
    assert.equal(r2.mode, 'enriched')
    assert.ok(r2.dedupSkipped >= 1)
    assert.ok(!r2.graphNotes.some((n) => n.startsWith('2-hop')))
    assert.ok(r2.graphNotes.some((n) => n.startsWith('upstream')))

    // Repeating query skips all previously shown graph notes
    const r3 = locateCode(tmp, '/api/a', { session })
    assert.equal(r3.graphNotes.length, 0)
    assert.ok(r3.dedupSkipped >= 2)
    assert.match(r3.text, /already shown earlier in session/)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('locate budget compression always preserves all production hit filenames', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ot-locate-budget-'))
  try {
    mkdirSync(path.join(tmp, 'src'), { recursive: true })
    for (let i = 1; i <= 8; i++) {
      const calls = Array.from({ length: 14 }, (_, k) => `  targetFn(${k})`).join('\n')
      writeFileSync(path.join(tmp, `src/module_${i}.js`), `export function run${i}() {\n${calls}\n}\n`)
    }
    const res = locateCode(tmp, 'targetFn', { budget: 260 })
    assert.equal(res.hits.length, 8)
    for (let i = 1; i <= 8; i++) {
      assert.match(res.text, new RegExp(`src/module_${i}\\.js`))
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('CLI locate --json, MCP opentology_locate, and JSONL telemetry work end-to-end', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ot-locate-e2e-'))
  const tel = path.join(tmp, 'telemetry.jsonl')
  try {
    mkdirSync(path.join(tmp, 'src'), { recursive: true })
    writeFileSync(path.join(tmp, 'src/core.js'), `export function boot() { return 1 }\n`)
    writeFileSync(path.join(tmp, 'src/main.js'), `import { boot } from './core.js'\nboot()\n`)

    const cli = spawnSync(
      process.execPath,
      [CLI_BIN, 'locate', 'boot', '--root', tmp, '--json'],
      { encoding: 'utf8', env: { ...process.env, OPENTOLOGY_TELEMETRY_LOG: tel } },
    )
    assert.equal(cli.status, 0, cli.stderr)
    const parsed = JSON.parse(cli.stdout)
    assert.equal(parsed.hits.length, 2)
    assert.equal(existsSync(tel), true)
    const telEntry = JSON.parse(readFileSync(tel, 'utf8').trim().split('\n')[0])
    assert.equal(telEntry.query, 'boot')
    assert.equal(telEntry.hitFiles, 2)

    const session = createLocateSession()
    const mcpRes = handleRpcMessage(
      {
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: { name: 'opentology_locate', arguments: { query: 'boot' } },
      },
      { defaultRoot: tmp, session },
    )
    assert.equal(mcpRes.result.isError, undefined)
    assert.match(mcpRes.result.content[0].text, /locate \[direct\]: boot/)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('indexer & locate ignore agent/skill/tool dot-directories like .pi and .agents', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ot-ignore-dots-'))
  try {
    mkdirSync(path.join(tmp, 'src'), { recursive: true })
    mkdirSync(path.join(tmp, '.pi/skills/ppt-master/scripts'), { recursive: true })
    mkdirSync(path.join(tmp, '.agents/skills/helper'), { recursive: true })
    writeFileSync(path.join(tmp, 'src/errors.ts'), `export class RuntimeError extends Error {}\n`)
    writeFileSync(path.join(tmp, '.pi/skills/ppt-master/scripts/render.py'), `raise RuntimeError('noise')\n`)
    writeFileSync(path.join(tmp, '.agents/skills/helper/tool.py'), `raise RuntimeError('agent noise')\n`)

    const res = locateCode(tmp, 'RuntimeError')
    assert.deepEqual(res.hits.map((h) => h.path), ['src/errors.ts'])
    assert.doesNotMatch(res.text, /\.pi\/|\.agents\//)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('locate normalizes trailing call parens and declaration keyword prefixes', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ot-locate-norm-'))
  try {
    mkdirSync(path.join(tmp, 'app'), { recursive: true })
    writeFileSync(path.join(tmp, 'app/models.py'), `class AgentEvent:\n    pass\n`)
    writeFileSync(path.join(tmp, 'app/client.py'), `from models import AgentEvent\nasync def process_loop():\n    return AgentEvent(x=1)\n`)
    writeFileSync(path.join(tmp, 'app/other.py'), `class Unrelated:\n    def helper():\n        return 1\n`)

    const r1 = locateCode(tmp, 'AgentEvent(')
    assert.equal(r1.mode, 'direct')
    assert.deepEqual(r1.hits.map((h) => h.path), ['app/models.py', 'app/client.py'])

    const r2 = locateCode(tmp, 'class AgentEvent')
    assert.equal(r2.mode, 'direct')
    assert.deepEqual(r2.hits.map((h) => h.path), ['app/models.py', 'app/client.py'])
    assert.ok(!r2.text.includes('other.py'))

    const r3 = locateCode(tmp, 'async def process_loop')
    assert.equal(r3.mode, 'direct')
    assert.deepEqual(r3.hits.map((h) => h.path), ['app/client.py'])
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('locate groups >=5 hits per file with line-span and supports optional budget-capped contextLines', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ot-locate-ctx-'))
  try {
    mkdirSync(path.join(tmp, 'app'), { recursive: true })
    writeFileSync(
      path.join(tmp, 'app/multi.py'),
      [
        'def emit():',
        '    a = Event(1)',
        '    b = Event(2)',
        '    c = Event(3)',
        '    d = Event(4)',
        '    e = Event(5)',
        '    return [a, b, c, d, e]',
      ].join('\n') + '\n',
    )
    writeFileSync(
      path.join(tmp, 'app/single.py'),
      [
        'def setup():',
        '    x = 1',
        '    return TargetCall(x)',
        '    # done',
      ].join('\n') + '\n',
    )

    const rSpan = locateCode(tmp, 'Event')
    assert.match(rSpan.text, /app\/multi\.py: L2-6 \(5 sites: 2,3,4,5,6\)/)

    const rCtx = locateCode(tmp, 'TargetCall', { contextLines: 1 })
    assert.match(rCtx.text, />\s+3\|     return TargetCall\(x\)/)
    assert.match(rCtx.text, /\s+2\|     x = 1/)

    // Tight budget degrades contextLines gracefully while preserving filename & line
    const rTight = locateCode(tmp, 'TargetCall', { contextLines: 2, budget: 110 })
    assert.match(rTight.text, /app\/single\.py: L3/)
    assert.ok(!rTight.text.includes('x = 1'))

    // MCP forwards contextLines
    const mcpRes = handleRpcMessage(
      {
        jsonrpc: '2.0',
        id: 9,
        method: 'tools/call',
        params: { name: 'opentology_locate', arguments: { query: 'TargetCall', contextLines: 1 } },
      },
      { defaultRoot: tmp },
    )
    assert.equal(mcpRes.result.isError, undefined)
    assert.match(mcpRes.result.content[0].text, />\s+3\|     return TargetCall\(x\)/)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})
