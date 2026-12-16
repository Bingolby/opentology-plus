---
name: opentology-plus
description: Query the OpenTology-Plus code knowledge graph before multi-file refactors, call-chain tracing, or route/env/header lookups.
---

# OpenTology-Plus Workflow

Use OpenTology-Plus to map definitions, exact line numbers, `imported by` callers, `2-hop callers`, `spawns` edges, and route/env/header anchors before reading or editing multiple files.

## 1. Query First

- **Via MCP** (preferred when configured): call `opentology_query` with short space-separated English symbols, module names, routes, env vars, or HTTP headers (for example `"GetEmbedding jlInterface"` or `"/asr/transcriptions X-JMC-Trace-ID"`). It auto-scans `.opentology-plus/index.json` if missing.
- **Via CLI**:
  ```bash
  opentology-plus query .opentology-plus/index.json "MysqlLib chedulingJobProd"
  ```
  If `.opentology-plus/index.json` does not exist yet or many files changed, build/refresh it first:
  ```bash
  opentology-plus scan . -o .opentology-plus/index.json
  ```

## 2. How to Read Results

- **`defs: Name:line (Kind)`**: exact file and line of symbol definitions.
- **`imported by (N)` / `2-hop callers (N)` / `spawned by`**: real callers and script dispatchers. Trace these before editing shared utilities or changing signatures.
- **`calls`**: add the word `calls` to your query when you need per-line call sites across multiple files.
- **Duplicate & Mirror Isolation**: when multiple files share the same symbol name, prefer files with active `imported by` callers; avoid `_uat`, `_bak`, or unreferenced duplicate directories unless the user explicitly asks to edit them.
