import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { buildIndex, writeIndex } from '../src/indexer.mjs'
import { computeImpact, impactIndex } from '../src/impact.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const BIN_PATH = path.resolve(HERE, '../bin/opentology-plus.mjs')

test('1. Python MysqlLib: exact EDIT lines, comment excluded, _uat isolated, scheduler in UPSTREAM, includeMirrors moves mirror to EDIT', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ot-impact-py-'))
  try {
    mkdirSync(path.join(tmp, 'db'), { recursive: true })
    mkdirSync(path.join(tmp, 'app'), { recursive: true })
    mkdirSync(path.join(tmp, 'app_uat'), { recursive: true })
    mkdirSync(path.join(tmp, 'tests'), { recursive: true })
    mkdirSync(path.join(tmp, 'jobs'), { recursive: true })

    writeFileSync(
      path.join(tmp, 'db/mysql_lib.py'),
      `class MysqlLib:\n    def query(self, sql):\n        return sql\n`,
    )
    writeFileSync(
      path.join(tmp, 'app/service_a.py'),
      [
        'from db.mysql_lib import MysqlLib',
        '# MysqlLib comment should be ignored',
        'def run_a():',
        '    db = MysqlLib()',
        '    return db.query("SELECT 1")',
        'def run_a2():',
        '    return MysqlLib().query("SELECT 2")',
      ].join('\n'),
    )
    writeFileSync(
      path.join(tmp, 'app/service_b.py'),
      [
        'from db.mysql_lib import MysqlLib',
        'def run_b():',
        '    return MysqlLib()',
      ].join('\n'),
    )
    writeFileSync(
      path.join(tmp, 'app/service_c.py'),
      [
        'from db.mysql_lib import MysqlLib',
        'def run_c():',
        '    x = MysqlLib()',
        '    return x',
      ].join('\n'),
    )
    // File with ONLY a comment mentioning MysqlLib must not appear in EDIT
    writeFileSync(
      path.join(tmp, 'app/comment_only.py'),
      '# TODO: replace MysqlLib later\ndef noop():\n    return 1\n',
    )
    // _uat mirror calling MysqlLib
    writeFileSync(
      path.join(tmp, 'app_uat/service_a.py'),
      [
        'from db.mysql_lib import MysqlLib',
        'def run_uat():',
        '    return MysqlLib()',
      ].join('\n'),
    )
    // Test file calling MysqlLib
    writeFileSync(
      path.join(tmp, 'tests/test_mysql.py'),
      [
        'from db.mysql_lib import MysqlLib',
        'def test_conn():',
        '    assert MysqlLib() is not None',
      ].join('\n'),
    )
    // Scheduler importing service_a (1-hop upstream without mentioning MysqlLib)
    writeFileSync(
      path.join(tmp, 'jobs/scheduler.py'),
      'from app import service_a\ndef main():\n    return service_a.run_a()\n',
    )
    // 2-hop cron script spawning scheduler
    writeFileSync(
      path.join(tmp, 'jobs/cron.py'),
      'import subprocess\ndef tick():\n    subprocess.run(["python", "scheduler.py"])\n',
    )

    const idx = buildIndex(tmp)
    assert.equal(idx.version, '0.7.0')
    assert.equal(idx.root, path.resolve(tmp))

    const res = computeImpact(idx, 'MysqlLib')
    assert.equal(res.degraded, false)
    assert.deepEqual(res.define, [{ path: 'db/mysql_lib.py', line: 1, name: 'MysqlLib', kind: 'Class' }])

    const editByPath = Object.fromEntries(res.edit.map((e) => [e.path, e.lines]))
    assert.deepEqual(editByPath['app/service_a.py'], [1, 4, 7]) // line 2 comment excluded
    assert.deepEqual(editByPath['app/service_b.py'], [1, 3])
    assert.deepEqual(editByPath['app/service_c.py'], [1, 3])
    assert.equal(editByPath['app/comment_only.py'], undefined)
    assert.equal(editByPath['app_uat/service_a.py'], undefined)

    assert.deepEqual(
      res.isolate.map((i) => ({ path: i.path, lines: i.lines })),
      [{ path: 'app_uat/service_a.py', lines: [1, 3] }],
    )
    assert.deepEqual(
      res.tests.map((t) => ({ path: t.path, lines: t.lines })),
      [{ path: 'tests/test_mysql.py', lines: [1, 3] }],
    )
    assert.deepEqual(res.upstream.hop1, ['jobs/scheduler.py'])
    assert.deepEqual(res.upstream.hop2, ['jobs/cron.py'])

    const text = impactIndex(idx, 'MysqlLib')
    assert.match(text, /OpenTology-Plus 0\.7\.0 impact: MysqlLib/)
    assert.match(text, /DEFINE\n  db\/mysql_lib\.py:1 MysqlLib \(Class\)/)
    assert.match(text, /app\/service_a\.py: L1,4,7/)
    assert.match(text, /ISOLATE.*\n  app_uat\/service_a\.py: L1,3/)
    assert.match(text, /TESTS.*\n  tests\/test_mysql\.py: L1,3/)
    assert.match(text, /UPSTREAM 1-hop \(1\): jobs\/scheduler\.py \| 2-hop \(1\): jobs\/cron\.py/)

    // With includeMirrors: true, mirror enters EDIT instead of ISOLATE
    const resMirrors = computeImpact(idx, 'MysqlLib', { includeMirrors: true })
    assert.equal(resMirrors.isolate.length, 0)
    assert.ok(resMirrors.edit.some((e) => e.path === 'app_uat/service_a.py'))
    const editMirror = resMirrors.edit.find((e) => e.path === 'app_uat/service_a.py')
    assert.deepEqual(editMirror.lines, [1, 3])
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('2. Duplicate basename disambiguation: 1 live copy stays in DEFINE, 2 unreferenced copies move to ISOLATE', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ot-impact-dup-'))
  try {
    mkdirSync(path.join(tmp, 'live'), { recursive: true })
    mkdirSync(path.join(tmp, 'copy_a'), { recursive: true })
    mkdirSync(path.join(tmp, 'copy_b'), { recursive: true })

    writeFileSync(path.join(tmp, 'live/getEmbedding.py'), 'class GetEmbedding:\n    pass\n')
    writeFileSync(path.join(tmp, 'copy_a/getEmbedding.py'), 'class GetEmbedding:\n    pass\n')
    writeFileSync(path.join(tmp, 'copy_b/getEmbedding.py'), 'class GetEmbedding:\n    pass\n')
    writeFileSync(
      path.join(tmp, 'live/caller.py'),
      'from getEmbedding import GetEmbedding\nGetEmbedding()\n',
    )

    const idx = buildIndex(tmp)
    const res = computeImpact(idx, 'GetEmbedding')
    assert.deepEqual(
      res.define.map((d) => d.path),
      ['live/getEmbedding.py'],
    )
    assert.deepEqual(
      res.isolate.map((i) => ({ path: i.path, reason: i.reason })),
      [
        { path: 'copy_a/getEmbedding.py', reason: 'unreferenced copy - verify' },
        { path: 'copy_b/getEmbedding.py', reason: 'unreferenced copy - verify' },
      ],
    )

    const text = impactIndex(idx, 'GetEmbedding')
    assert.match(text, /copy_a\/getEmbedding\.py: L1 \(unreferenced copy - verify\)/)
    assert.match(text, /copy_b\/getEmbedding\.py: L1 \(unreferenced copy - verify\)/)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('2b. Duplicate basename fallback: when NO copy has incoming edges, keep all in DEFINE', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ot-impact-dup-none-'))
  try {
    mkdirSync(path.join(tmp, 'pkg1'), { recursive: true })
    mkdirSync(path.join(tmp, 'pkg2'), { recursive: true })
    writeFileSync(path.join(tmp, 'pkg1/helper.py'), 'def calc():\n    return 1\n')
    writeFileSync(path.join(tmp, 'pkg2/helper.py'), 'def calc():\n    return 2\n')

    const idx = buildIndex(tmp)
    const res = computeImpact(idx, 'calc')
    assert.deepEqual(
      res.define.map((d) => d.path),
      ['pkg1/helper.py', 'pkg2/helper.py'],
    )
    assert.equal(res.isolate.length, 0)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('3. Dotted class method GetEmbedding.encode matches real calls and excludes unrelated "x".encode()', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ot-impact-method-'))
  try {
    mkdirSync(path.join(tmp, 'embed'), { recursive: true })
    mkdirSync(path.join(tmp, 'app'), { recursive: true })

    writeFileSync(
      path.join(tmp, 'embed/model.py'),
      [
        'class GetEmbedding:',
        '    def encode(self, text):',
        '        return [len(text)]',
      ].join('\n'),
    )
    writeFileSync(
      path.join(tmp, 'app/use_direct.py'),
      [
        'from embed.model import GetEmbedding',
        'def run(txt):',
        '    return GetEmbedding().encode(txt)',
      ].join('\n'),
    )
    writeFileSync(
      path.join(tmp, 'app/use_typed.py'),
      [
        'def handle(client: GetEmbedding):',
        '    # client.encode("commented")',
        '    return client.encode("hello")',
      ].join('\n'),
    )
    // Unrelated file calling str.encode() must NOT match
    writeFileSync(
      path.join(tmp, 'app/unrelated.py'),
      [
        '# GetEmbedding mentioned only in a comment',
        'def to_bytes(s):',
        '    return "x".encode("utf-8")',
      ].join('\n'),
    )

    const idx = buildIndex(tmp)
    const res = computeImpact(idx, 'GetEmbedding.encode')

    assert.deepEqual(res.define, [
      { path: 'embed/model.py', line: 2, name: 'GetEmbedding.encode', kind: 'Method' },
    ])
    const editByPath = Object.fromEntries(res.edit.map((e) => [e.path, e.lines]))
    assert.deepEqual(editByPath['app/use_direct.py'], [3])
    assert.deepEqual(editByPath['app/use_typed.py'], [3])
    assert.equal(editByPath['app/unrelated.py'], undefined)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('4. TS logger.info across 6 files / 39 sites bypasses noise filter & 60-call cap, and tiny budget keeps all 6 filenames', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ot-impact-ts-logger-'))
  try {
    mkdirSync(path.join(tmp, 'src'), { recursive: true })
    // 6 files: 7 + 7 + 7 + 6 + 6 + 6 = 39 logger.info calls
    const counts = [7, 7, 7, 6, 6, 6]
    const fileNames = counts.map((c, idx) => {
      const rel = `src/mod${idx + 1}.ts`
      const body = Array.from({ length: c }, (_, j) => `  logger.info("step ${j + 1}")`).join('\n')
      writeFileSync(
        path.join(tmp, rel),
        `export function fn${idx + 1}(logger: any) {\n${body}\n}\n`,
      )
      return rel
    })

    const idx = buildIndex(tmp)
    // Verify existing indexer indeed strips logger.info via TS_NOISE
    assert.equal(
      idx.files.reduce((s, f) => s + f.calls.length, 0),
      0,
    )

    const res = computeImpact(idx, 'logger.info')
    assert.equal(res.summary.editFiles, 6)
    assert.equal(res.summary.editSites, 39)

    // Tiny budget must compress line numbers to counts, yet keep ALL 6 filenames!
    const compact = impactIndex(idx, 'logger.info', { budget: 120 })
    assert.match(compact, /6 files\/39 sites/)
    for (const rel of fileNames) {
      assert.ok(compact.includes(rel), `Expected ${rel} to remain visible under tiny budget`)
    }

    // Medium budget (< full output, >= 4-line output) triggers 4-line +n compression before dropping lines
    const full = impactIndex(idx, 'logger.info')
    assert.match(full, /L2,3,4,5,6,7,8/)
    const medium = impactIndex(idx, 'logger.info', { budget: full.length - 5 })
    assert.match(medium, /L2,3,4,5 \+3/)
    assert.ok(medium.length <= full.length - 5)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('4b. TS identifiers allow $ in word boundaries', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ot-impact-ts-dollar-'))
  try {
    mkdirSync(path.join(tmp, 'src'), { recursive: true })
    writeFileSync(
      path.join(tmp, 'src/store.ts'),
      [
        'export const $store = { get: () => 1 }',
        'const my$store = 2',
        'const $store2 = 3',
        'export function read() { return $store.get() }',
      ].join('\n'),
    )
    const idx = buildIndex(tmp)
    const res = computeImpact(idx, '$store')
    assert.deepEqual(res.define, [{ path: 'src/store.ts', line: 1, name: '$store', kind: 'Const' }])
    assert.deepEqual(res.edit, [{ path: 'src/store.ts', lines: [4], sites: 1 }])
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('5. Literal substring match for HTTP headers (X-JMC-Trace-ID) and routes, plus multi-target union', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ot-impact-header-'))
  try {
    mkdirSync(path.join(tmp, 'src'), { recursive: true })
    writeFileSync(
      path.join(tmp, 'src/client.ts'),
      [
        'export function sendReq(id: string) {',
        '  // X-JMC-Trace-ID in comment is skipped',
        '  return fetch("/internal/v1/asr", { headers: { "X-JMC-Trace-ID": id } })',
        '}',
      ].join('\n'),
    )
    writeFileSync(
      path.join(tmp, 'src/server.ts'),
      [
        'export function readTrace(req: any) {',
        '  return req.headers["X-JMC-Trace-ID"]',
        '}',
      ].join('\n'),
    )

    const idx = buildIndex(tmp)
    const resHeader = computeImpact(idx, 'X-JMC-Trace-ID')
    assert.deepEqual(resHeader.edit, [
      { path: 'src/client.ts', lines: [3], sites: 1 },
      { path: 'src/server.ts', lines: [2], sites: 1 },
    ])

    const resUnion = computeImpact(idx, ['X-JMC-Trace-ID', '/internal/v1/asr'])
    assert.deepEqual(resUnion.edit, [
      { path: 'src/client.ts', lines: [3], sites: 1 },
      { path: 'src/server.ts', lines: [2], sites: 1 },
    ])
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('6. Degraded mode when root is unreadable, and root inference from <root>/.opentology-plus/index.json', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ot-impact-degraded-'))
  try {
    mkdirSync(path.join(tmp, 'src'), { recursive: true })
    writeFileSync(
      path.join(tmp, 'src/lib.py'),
      'class Engine:\n    pass\n',
    )
    writeFileSync(
      path.join(tmp, 'src/worker.py'),
      'from lib import Engine\ndef run():\n    return Engine()\n',
    )

    const indexPath = path.join(tmp, '.opentology-plus/index.json')
    const idx = writeIndex(tmp, indexPath)

    // Root inference from <root>/.opentology-plus/index.json when index.root is stripped
    const strippedIdx = { ...idx, root: '/nonexistent/old/machine/path' }
    writeFileSync(indexPath, JSON.stringify(strippedIdx, null, 2))
    const inferred = computeImpact(indexPath, 'Engine')
    assert.equal(inferred.degraded, false)
    assert.equal(inferred.root, path.resolve(tmp))

    // Explicit unreadable opts.root triggers degraded mode using symbols + calls
    const degradedByOpt = computeImpact(idx, 'Engine', { root: path.join(tmp, 'missing-dir') })
    assert.equal(degradedByOpt.degraded, true)
    assert.deepEqual(degradedByOpt.define, [{ path: 'src/lib.py', line: 1, name: 'Engine', kind: 'Class' }])
    assert.deepEqual(degradedByOpt.edit, [{ path: 'src/worker.py', lines: [3], sites: 1 }])

    const degradedText = impactIndex(idx, 'Engine', { root: path.join(tmp, 'missing-dir') })
    assert.match(degradedText, /degraded/i)

    // Delete temp source dir completely -> index.root unreadable -> degraded
    rmSync(tmp, { recursive: true, force: true })
    const degradedByMissingSrc = computeImpact(idx, 'Engine')
    assert.equal(degradedByMissingSrc.degraded, true)
    assert.equal(degradedByMissingSrc.edit[0].path, 'src/worker.py')
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('7. CLI smoke test: opentology-plus impact --json produces valid JSON', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ot-impact-cli-'))
  try {
    mkdirSync(path.join(tmp, 'src'), { recursive: true })
    writeFileSync(path.join(tmp, 'src/a.ts'), 'export function ping() { return 1 }\n')
    writeFileSync(path.join(tmp, 'src/b.ts'), 'import { ping } from "./a.js"\nexport const x = ping()\n')
    const indexPath = path.join(tmp, '.opentology-plus/index.json')
    writeIndex(tmp, indexPath)

    const proc = spawnSync(process.execPath, [BIN_PATH, 'impact', indexPath, 'ping', '--json'], {
      encoding: 'utf8',
    })
    assert.equal(proc.status, 0, proc.stderr)
    const parsed = JSON.parse(proc.stdout)
    assert.equal(parsed.version, '0.7.0')
    assert.deepEqual(parsed.targets, ['ping'])
    assert.equal(parsed.summary.define, 1)
    assert.equal(parsed.summary.editFiles, 1)
    assert.deepEqual(parsed.edit[0].lines, [1, 2])

    const textProc = spawnSync(process.execPath, [BIN_PATH, 'impact', indexPath, 'ping', '--budget', '3000'], {
      encoding: 'utf8',
    })
    assert.equal(textProc.status, 0, textProc.stderr)
    assert.match(textProc.stdout, /OpenTology-Plus 0\.7\.0 impact: ping/)
    assert.match(textProc.stdout, /src\/b\.ts: L1,2/)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('8. Progressive budget compresses UPSTREAM before truncating EDIT line numbers, and uat/bak target includes mirrors', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ot-impact-budget-'))
  try {
    mkdirSync(path.join(tmp, 'src'), { recursive: true })
    mkdirSync(path.join(tmp, 'src_uat'), { recursive: true })
    mkdirSync(path.join(tmp, 'jobs'), { recursive: true })

    writeFileSync(path.join(tmp, 'src/core.ts'), 'export function runTask() { return 1 }\n')
    writeFileSync(
      path.join(tmp, 'src/caller.ts'),
      [
        'import { runTask } from "./core.js"',
        ...Array.from({ length: 10 }, () => 'runTask()'),
      ].join('\n'),
    )
    writeFileSync(
      path.join(tmp, 'src_uat/uat_helper.ts'),
      'export function runTask_uat() { return 1 }\nexport const x = runTask_uat()\n',
    )
    for (let i = 1; i <= 8; i++) {
      writeFileSync(
        path.join(tmp, `jobs/long_upstream_worker_name_${i}.ts`),
        'import { caller } from "../src/caller.js"\nexport const w = caller\n',
      )
    }

    const idx = buildIndex(tmp)
    const full = impactIndex(idx, 'runTask')
    assert.match(full, /L1,2,3,4,5,6,7,8,9,10,11/)
    assert.match(full, /long_upstream_worker_name_8\.ts/)

    // Tighter budget compresses UPSTREAM first while keeping all 11 EDIT line numbers intact
    const tier1 = impactIndex(idx, 'runTask', { budget: full.length - 40 })
    assert.match(tier1, /L1,2,3,4,5,6,7,8,9,10,11/)
    assert.ok(!tier1.includes('long_upstream_worker_name_8.ts'))

    // Target containing "uat" automatically includes mirror files in EDIT instead of ISOLATE
    const uatRes = computeImpact(idx, 'runTask_uat')
    assert.equal(uatRes.includeMirrors, true)
    assert.equal(uatRes.isolate.length, 0)
    assert.equal(uatRes.define[0].path, 'src_uat/uat_helper.ts')
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})
