import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { writeIndex } from './indexer.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const AGENTS_START = '<!-- opentology-plus:start -->'
const AGENTS_END = '<!-- opentology-plus:end -->'

function ensureGitignore(absRoot) {
  const giPath = path.join(absRoot, '.gitignore')
  const existing = existsSync(giPath) ? readFileSync(giPath, 'utf8') : ''
  const lines = existing.split(/\r?\n/).map((l) => l.trim())
  if (lines.includes('.opentology-plus/') || lines.includes('.opentology-plus')) {
    return false
  }
  const sep = existing.length === 0 || existing.endsWith('\n') ? '' : '\n'
  writeFileSync(giPath, `${existing}${sep}.opentology-plus/\n`, 'utf8')
  return true
}

function upsertAgentsMd(absRoot) {
  const tpl = readFileSync(path.join(REPO_ROOT, 'templates/AGENTS.md'), 'utf8').trim()
  const targetPath = path.join(absRoot, 'AGENTS.md')
  if (!existsSync(targetPath)) {
    writeFileSync(targetPath, `${tpl}\n`, 'utf8')
    return targetPath
  }

  const existing = readFileSync(targetPath, 'utf8')
  const startIdx = existing.indexOf(AGENTS_START)
  const endIdx = existing.indexOf(AGENTS_END)
  if (startIdx >= 0 && endIdx > startIdx) {
    const before = existing.slice(0, startIdx)
    const after = existing.slice(endIdx + AGENTS_END.length)
    writeFileSync(targetPath, `${before}${tpl}${after}`, 'utf8')
    return targetPath
  }

  const prefix = existing.trimEnd()
  const next = prefix ? `${prefix}\n\n${tpl}\n` : `${tpl}\n`
  writeFileSync(targetPath, next, 'utf8')
  return targetPath
}

function installSkill(absRoot, skillDir) {
  const srcSkill = path.join(REPO_ROOT, 'skills/opentology-plus/SKILL.md')
  const dstDir = path.resolve(absRoot, skillDir, 'opentology-plus')
  mkdirSync(dstDir, { recursive: true })
  const dstSkill = path.join(dstDir, 'SKILL.md')
  copyFileSync(srcSkill, dstSkill)
  return dstSkill
}

function upsertMcpJson(absRoot, localPath) {
  const mcpPath = path.join(absRoot, '.mcp.json')
  let doc = {}
  if (existsSync(mcpPath)) {
    const raw = readFileSync(mcpPath, 'utf8').trim()
    if (raw) doc = JSON.parse(raw)
  }
  const mcpBin = path.join(REPO_ROOT, 'bin/opentology-plus-mcp.mjs')
  const serverCfg = localPath
    ? { command: 'node', args: [mcpBin, '--root', absRoot] }
    : { command: 'opentology-plus-mcp', args: ['--root', '.'] }

  doc.mcpServers = {
    ...(doc.mcpServers || {}),
    'opentology-plus': serverCfg,
  }
  writeFileSync(mcpPath, `${JSON.stringify(doc, null, 2)}\n`, 'utf8')
  return mcpPath
}

/**
 * Initialize OpenTology-Plus deployment assets (index, .gitignore, AGENTS.md, Skill, .mcp.json) in a target repository.
 */
export function initProject(rootDir = '.', opts = {}) {
  const absRoot = path.resolve(rootDir)
  const hasExplicitTarget = Boolean(opts.agents || opts.skill || opts.mcp)
  const enableAll = Boolean(opts.all) || !hasExplicitTarget

  const doAgents = enableAll || Boolean(opts.agents)
  const doSkill = enableAll || Boolean(opts.skill)
  const doMcp = enableAll || Boolean(opts.mcp)
  const doScan = opts.scan !== false
  const skillDir = opts.skillDir || '.agents/skills'
  const localPath = Boolean(opts.localPath)

  const updated = []
  if (ensureGitignore(absRoot)) updated.push('.gitignore')
  if (doAgents) updated.push(path.relative(absRoot, upsertAgentsMd(absRoot)))
  if (doSkill) updated.push(path.relative(absRoot, installSkill(absRoot, skillDir)))
  if (doMcp) updated.push(path.relative(absRoot, upsertMcpJson(absRoot, localPath)))

  let stats = null
  if (doScan) {
    const outPath = path.join(absRoot, '.opentology-plus', 'index.json')
    const idx = writeIndex(absRoot, outPath)
    stats = idx.stats
    updated.push('.opentology-plus/index.json')
  }

  return { ok: true, root: absRoot, updated, stats }
}
