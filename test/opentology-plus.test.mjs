import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildIndex } from '../src/indexer.mjs'
import { queryIndex } from '../src/query.mjs'

test('Python duplicate copies are disambiguated with line numbers and reverse importedBy edges', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ot-plus-py-'))
  try {
    mkdirSync(path.join(tmp, 'api/prod'), { recursive: true })
    mkdirSync(path.join(tmp, 'api/prod_uat'), { recursive: true })
    writeFileSync(path.join(tmp, 'api/prod/getEmbedding.py'), `class GetEmbedding:\n    def encode(self, text):\n        return self.session.post(text)\n`)
    writeFileSync(path.join(tmp, 'api/prod_uat/getEmbedding.py'), `class GetEmbedding:\n    def encode(self, text):\n        return self.session.post(text)\n`)
    writeFileSync(path.join(tmp, 'api/prod/circuit.py'), `from getEmbedding import GetEmbedding\ndef chat():\n    return GetEmbedding().encode("hi")\n`)

    const idx = buildIndex(tmp)
    const out = queryIndex(idx, 'GetEmbedding')
    assert.match(out, /api\/prod\/getEmbedding\.py/)
    assert.match(out, /GetEmbedding:1 \(Class\)/)
    assert.match(out, /imported by \(1\): api\/prod\/circuit\.py/)
    // Production file with active caller must outrank _uat mirror
    assert.ok(out.indexOf('api/prod/getEmbedding.py') < out.indexOf('api/prod_uat/getEmbedding.py'))
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('TypeScript routes, env vars, headers and reverse imports are indexed with line numbers', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ot-plus-ts-'))
  try {
    mkdirSync(path.join(tmp, 'src'), { recursive: true })
    writeFileSync(path.join(tmp, 'src/asr.ts'), `export class AsrClient {\n  async transcribe() {\n    const k = process.env.ASR_SYNC_MODEL\n    return fetch("https://x", { headers: { "X-JMC-Trace-ID": k } })\n  }\n}\n`)
    writeFileSync(path.join(tmp, 'src/server.ts'), `import { AsrClient } from "./asr.js"\napp.post("/internal/agent/v1/asr/transcriptions", async () => new AsrClient().transcribe())\n`)

    const idx = buildIndex(tmp)
    const rRoute = queryIndex(idx, '/asr/transcriptions')
    assert.match(rRoute, /src\/server\.ts/)
    assert.match(rRoute, /\[route\] POST \/internal\/agent\/v1\/asr\/transcriptions \(L2\)/)

    const rHeader = queryIndex(idx, 'X-JMC-Trace-ID')
    assert.match(rHeader, /src\/asr\.ts/)
    assert.match(rHeader, /\[header\] X-JMC-Trace-ID \(L4\)/)
    assert.match(rHeader, /imported by \(1\): src\/server\.ts/)
    assert.ok(!rHeader.includes('[truncated;'))
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('Multi-file query uses compact view without call spam unless requested', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ot-plus-compact-'))
  try {
    for (let i = 1; i <= 5; i++) {
      mkdirSync(path.join(tmp, `pkg${i}`), { recursive: true })
      writeFileSync(path.join(tmp, `pkg${i}/embed.py`), `class GetEmbedding:\n    def encode(self, x):\n        return self.client.post(x)\n`)
    }
    const idx = buildIndex(tmp)
    const compact = queryIndex(idx, 'GetEmbedding')
    assert.ok(!compact.includes('  calls: '))
    assert.ok(!compact.includes('[truncated;'))
    assert.match(compact, /pkg5\/embed\.py/)

    const detailed = queryIndex(idx, 'GetEmbedding calls')
    assert.match(detailed, /  calls: /)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('v0.6.0 groups high fan-in callers without 6-item cap and resolves script spawns + 2-hop callers', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ot-plus-v060-'))
  try {
    mkdirSync(path.join(tmp, 'jobs'), { recursive: true })
    writeFileSync(path.join(tmp, 'jobs/db.py'), `class MysqlLib:\n    def __init__(self, cfg): pass\n`)
    const taskNames = []
    for (let i = 1; i <= 8; i++) {
      const name = `task${i}.py`
      taskNames.push(name)
      writeFileSync(path.join(tmp, `jobs/${name}`), `from db import MysqlLib\ndef run():\n    MysqlLib({})\n`)
    }
    writeFileSync(
      path.join(tmp, 'jobs/scheduler.py'),
      `import subprocess\nSCRIPTS = [${taskNames.map((n) => `'${n}'`).join(', ')}]\ndef run():\n    subprocess.run(['python', 'task1.py'])\n`,
    )
    const idx = buildIndex(tmp)
    const outDb = queryIndex(idx, 'MysqlLib')
    assert.match(outDb, /imported by \(8\): jobs\/\{task1\.py, .*task8\.py\}/)
    assert.match(outDb, /2-hop callers \(1\): jobs\/scheduler\.py/)

    const outSched = queryIndex(idx, 'scheduler')
    assert.match(outSched, /spawns \(8\): jobs\/\{task1\.py, .*task8\.py\}/)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})
