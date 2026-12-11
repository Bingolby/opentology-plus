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

## License

MIT
