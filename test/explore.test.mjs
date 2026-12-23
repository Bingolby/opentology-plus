import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { locateCode, createLocateSession } from '../src/locate.mjs'
import { handleRpcMessage } from '../src/mcp.mjs'

function makeFixtureRepo() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'opentology-explore-'))
  mkdirSync(path.join(dir, 'src'), { recursive: true })
  mkdirSync(path.join(dir, 'tests'), { recursive: true })

  writeFileSync(
    path.join(dir, 'src/server.js'),
    [
      "import { handlePipeline } from './pipeline.js'",
      'export function startServer(req) {',
      '  const parsed = req.body',
      '  return handlePipeline(parsed)',
      '}',
    ].join('\n'),
  )
  writeFileSync(
    path.join(dir, 'src/pipeline.js'),
    [
      "import { transcribeAudio } from './asr.js'",
      'export function handlePipeline(input) {',
      '  if (input.audio) return transcribeAudio(input.audio)',
      '  return input.text',
      '}',
    ].join('\n'),
  )
  writeFileSync(
    path.join(dir, 'src/asr.js'),
    [
      'export function transcribeAudio(buf) {',
      '  return `transcript:${buf.length}`',
      '}',
    ].join('\n'),
  )
  writeFileSync(
    path.join(dir, 'tests/pipeline.test.js'),
    "import { handlePipeline } from '../src/pipeline.js'\nconsole.log(handlePipeline({ text: 'ok' }))\n",
  )
  return dir
}

test('explore mode returns FLOW GRAPH, cat -n verbatim source, excludes tests, and deduplicates across session', () => {
  const dir = makeFixtureRepo()
  try {
    const session = createLocateSession()
    const r1 = locateCode(dir, 'server pipeline audio transcribe', { mode: 'explore', session })
    assert.equal(r1.mode, 'explore')
    assert.match(r1.text, /FLOW GRAPH/)
    assert.match(r1.text, /src\/server\.js -> src\/pipeline\.js/)
    assert.match(r1.text, /src\/pipeline\.js -> src\/asr\.js/)
    assert.match(r1.text, /1\timport \{ handlePipeline \}/)
    assert.match(r1.text, /treat it as already Read/)
    assert.doesNotMatch(r1.text, /### tests\/pipeline\.test\.js/)

    // Second call in same session deduplicates already-emitted files
    const r2 = locateCode(dir, 'server pipeline', { mode: 'explore', session })
    assert.match(r2.text, /already shown verbatim earlier in this session/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('MCP opentology_locate accepts mode="explore" and handles mixed CJK/ASCII queries', () => {
  const dir = makeFixtureRepo()
  try {
    const res = handleRpcMessage(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'opentology_locate',
          arguments: { query: '音频transcribeAudio流程', mode: 'explore' },
        },
      },
      { defaultRoot: dir },
    )
    assert.equal(res.result.isError, undefined)
    const text = res.result.content[0].text
    assert.match(text, /src\/asr\.js/)
    assert.match(text, /transcribeAudio/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
