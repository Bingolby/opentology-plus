# OpenTology-Plus (`v0.6.0`)

A lightweight, actively maintained successor to **OpenTology 0.4.1**, engineered from empirical multi-repo coding-agent benchmarks (`Lingbot` TypeScript + `jmc-diagnosis-ai` 151-file Python).

## Why OpenTology-Plus?

In controlled benchmarks comparing Bare Agent vs. Graphify, OpenTology 0.4.1, and Archify, OpenTology 0.4.1 exhibited four structural bottlenecks:

1. **Missing line numbers** — returned `file + symbol` without line offsets, forcing an extra `rg`/read round.
2. **Name collision across duplicate copies** — `Method calls (names only)` merged same-named classes/methods across duplicate directories (e.g. `ai_chat/getEmbedding.py` vs. `jlInterface/getEmbedding.py` vs. `jlInterface_uat/getEmbedding.py`) into one bucket, causing wrong-file edits.
3. **Dropped cross-directory Python imports & missing `imported by`** — failed to resolve non-package Python imports and omitted reverse caller edges.
4. **Blind to routes, env vars, and HTTP headers + noisy built-in calls** — couldn't match Express/Flask routes, `process.env.*`, or `X-JMC-Trace-ID`, while flooding context with `RegExp.test` / `String.trim`.

## What OpenTology-Plus v0.5.0 Fixes

- **Exact line numbers** on every symbol definition, call site, and anchor (`path:line`).
- **File-qualified call edges + built-in noise filtering** — eliminates cross-file symbol collision and strips stdlib noise.
- **Bidirectional dependency graph (`imports` + `imported by`)** — resolves TypeScript `.js -> .ts` imports and legacy/cross-directory Python imports accurately.
- **Route / Env / Header anchor index** — indexes Express & Flask routes, `process.env` / `os.getenv`, and custom HTTP headers.
- **Fan-in aware ranking & compact budget** — prevents bloated duplicate or `_uat` mirrors from outranking lean production modules and keeps responses tight (`3600` chars default).
- **Grouped high fan-in listing + implicit script-spawn edges + 2-hop caller neighborhood (`v0.6.0`)** — compresses same-directory callers into `dir/{a.py, b.py, ...}` (up to 24 callers without 6-item truncation), resolves `subprocess`/path script dispatch edges (`spawns` / `spawned by`), and expands 2-hop callers on top hits.

## Quick Start

```bash
# Unified single-entry code localization (exact lines + automatic graph enrichment, auto-scans if missing)
node bin/opentology-plus.mjs locate "GetEmbedding" --root /path/to/repo
node bin/opentology-plus.mjs locate "/api/song/url" --root /path/to/repo

# Scan a repository (TypeScript / JavaScript / Python / Kotlin)
node bin/opentology-plus.mjs scan /path/to/repo -o .opentology-plus/index.json

# Query the index
node bin/opentology-plus.mjs query .opentology-plus/index.json "GetEmbedding jlInterface"
node bin/opentology-plus.mjs query .opentology-plus/index.json "/asr/transcriptions X-JMC-Trace-ID"

# Run unit tests
node --test test/*.test.mjs
```

## Team Deployment (`init` / `AGENTS.md` / Skill / MCP)

To deploy OpenTology-Plus into a target repository so coding agents use it automatically:

```bash
# One-command setup in a target repo:
# builds .opentology-plus/index.json, updates .gitignore,
# injects AGENTS.md snippet, installs Skill, and writes .mcp.json
node bin/opentology-plus.mjs init /path/to/target-repo

# Or choose specific targets / local checkout path for MCP:
node bin/opentology-plus.mjs init /path/to/target-repo --agents --skill --no-scan
node bin/opentology-plus.mjs init /path/to/target-repo --mcp --local-path
```

- **`AGENTS.md` template** (`templates/AGENTS.md`): idempotently injected between `<!-- opentology-plus:start -->` and `<!-- opentology-plus:end -->` markers so agents query the index before multi-file edits and avoid `_uat` / unreferenced duplicates.
- **Agent Skill** (`skills/opentology-plus/SKILL.md`): installed to `.agents/skills/opentology-plus/SKILL.md` (customizable via `--skill-dir`, e.g. `.claude/skills`).
- **Lightweight stdio MCP Server** (`bin/opentology-plus-mcp.mjs`, template in `templates/mcp.json`): zero-dependency JSON-RPC 2.0 server exposing three tools:
  - `opentology_locate(query, root?, budget?, includeIsolated?)` — **recommended single entry point**: combines line-accurate search with automatic, session-deduplicated graph enrichment (`direct` vs `enriched`, mirror/bundle/duplicate isolation, optional JSONL telemetry via `OPENTOLOGY_TELEMETRY_LOG`).
  - `opentology_query(query, root?, budget?)` — auto-scans `.opentology-plus/index.json` if missing, then returns `queryIndex(...)`.
  - `opentology_scan(root?, outPath?)` — builds or refreshes `.opentology-plus/index.json`.
- **Git hygiene**: commit `AGENTS.md`, the Skill file, and `.mcp.json`; keep `.opentology-plus/` in `.gitignore` (index rebuilds locally in < 1s).

## Empirical Benchmarks (`v0.5.1` vs `v0.5.0` vs OpenTology `0.4.1`)

- **Lingbot Call-Chain Benchmark (`C01`–`C06`, Pi Agent + DeepSeek V4.1 Flash, 12 runs/arm)**:
  - `Bare Agent`: `47.9s` mean (`46.4s` median), `33,615` net tokens, `12/12` pass
  - `OpenTology 0.4.1`: `56.6s` mean (`56.0s` median), `36,032` net tokens, `12/12` pass
  - `OpenTology-Plus 0.5.0`: `52.9s` mean (`52.4s` median), `36,125` net tokens, `12/12` pass
  - **`OpenTology-Plus 0.5.1`**: **`45.2s` median** (`44.6s` mean excl. 1 API latency spike; `58.0s` raw mean), **`32,582` net tokens (`-3.1%` vs Bare, `-9.6%` vs `0.4.1`)**, `12/12` pass, `1.83` queries/run — **first tool to beat Bare Agent on both median latency and net tokens**.
- **`jmc-diagnosis-ai` v2 Clean 5-Arm Benchmark (`D01`–`D05`, 151 Python files / 191 duplicate symbols, Trae CLI + DeepSeek V4.1 Flash, 10 runs/arm, 50 runs total)**:
  - **`OpenTology-Plus 0.5.1`**: **`10/10` first-pass**, **`52.4s` mean (`51.6s` median)**, **`334,009` net tokens** — **#1 overall among all knowledge tools** (beats `OpenTology 0.4.1` `56.7s / 366k` by **`-7.6%` time / `-8.9%` net tokens / `-17.3%` median time**, beats `Archify` `343k` and `Graphify` `378k` on net tokens; saves **`-21.2%` net tokens** on `D01` duplicate-copy disambiguation and wins **`D04`** outright at `47.9s / 345k`).

- **`jmc-diagnosis-ai` Impact-Scope Multi-File Refactoring Benchmark (`G01`–`G03`, 4–14 files per task, Trae CLI + DeepSeek V4.1 Flash, 6 runs/arm, all 100% first-pass)**:
  - `Bare Agent`: `120.8s` mean (`136.1s` median), `1,115,882` net tokens
  - `Archify`: `109.2s` mean (`-9.6%`), `1,167,653` net tokens
  - `OpenTology 0.4.1`: `101.9s` mean (`-15.6%`), `924,586` net tokens
  - `Graphify`: `92.4s` mean (`-23.5%`), `850,561` net tokens
  - `OpenTology-Plus 0.5.1`: `121.1s` mean, `1,147,168` net tokens (bottlenecked by 6-item fan-in cap)
  - **`OpenTology-Plus 0.6.0`**: **`86.9s` mean (`-28.1%` vs Bare, `-28.2%` vs `v0.5.1`, #1 overall)**, **`84.9s` median (`-37.6%`)**, **`930,550` net tokens (`-16.6%` vs Bare)**, `2.33` queries/run — dominates the 14-file 2-hop intersection refactor (`G03`) at **`84.9s / 622k`** (`-37.9%` time / `-32.2%` net tokens vs Bare).

## License

MIT
