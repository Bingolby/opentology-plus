# OpenTology-Plus (`v0.5.0`)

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
- **Fan-in aware ranking & compact budget** — prevents bloated duplicate or `_uat` mirrors from outranking lean production modules and keeps responses tight (`2400` chars default).

## Quick Start

```bash
# Scan a repository (TypeScript / JavaScript / Python)
node bin/opentology-plus.mjs scan /path/to/repo -o .opentology-plus/index.json

# Query the index
node bin/opentology-plus.mjs query .opentology-plus/index.json "GetEmbedding jlInterface"
node bin/opentology-plus.mjs query .opentology-plus/index.json "/asr/transcriptions X-JMC-Trace-ID"

# Run unit tests
node --test test/*.test.mjs
```

## Empirical Benchmarks (`v0.5.1` vs `v0.5.0` vs OpenTology `0.4.1`)

- **Lingbot Call-Chain Benchmark (`C01`–`C06`, Pi Agent + DeepSeek V4.1 Flash, 12 runs/arm)**:
  - `Bare Agent`: `47.9s` mean (`46.4s` median), `33,615` net tokens, `12/12` pass
  - `OpenTology 0.4.1`: `56.6s` mean (`56.0s` median), `36,032` net tokens, `12/12` pass
  - `OpenTology-Plus 0.5.0`: `52.9s` mean (`52.4s` median), `36,125` net tokens, `12/12` pass
  - **`OpenTology-Plus 0.5.1`**: **`45.2s` median** (`44.6s` mean excl. 1 API latency spike; `58.0s` raw mean), **`32,582` net tokens (`-3.1%` vs Bare, `-9.6%` vs `0.4.1`)**, `12/12` pass, `1.83` queries/run — **first tool to beat Bare Agent on both median latency and net tokens**.
- **`jmc-diagnosis-ai` v2 Clean 5-Arm Benchmark (`D01`–`D05`, 151 Python files / 191 duplicate symbols, Trae CLI + DeepSeek V4.1 Flash, 10 runs/arm, 50 runs total)**:
  - **`OpenTology-Plus 0.5.1`**: **`10/10` first-pass**, **`52.4s` mean (`51.6s` median)**, **`334,009` net tokens** — **#1 overall among all knowledge tools** (beats `OpenTology 0.4.1` `56.7s / 366k` by **`-7.6%` time / `-8.9%` net tokens / `-17.3%` median time**, beats `Archify` `343k` and `Graphify` `378k` on net tokens; saves **`-21.2%` net tokens** on `D01` duplicate-copy disambiguation and wins **`D04`** outright at `47.9s / 345k`).

## License

MIT
