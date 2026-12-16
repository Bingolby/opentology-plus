<!-- opentology-plus:start -->
## Code Navigation (OpenTology-Plus)

- Before multi-file edits or call-chain tracing, query the OpenTology-Plus index first (`opentology_query` MCP tool, or `opentology-plus query .opentology-plus/index.json "<keywords>"`; run `opentology-plus scan . -o .opentology-plus/index.json` if missing or stale).
- Use short space-separated English symbols, module names, routes, env vars, or headers (e.g. `GetEmbedding jlInterface`, `/asr/transcriptions X-JMC-Trace-ID`).
- Follow `imported by`, `2-hop callers`, and `spawned by` edges to identify every production caller; do not edit `_uat` / `_bak` mirrors or unreferenced duplicate copies unless explicitly requested.
<!-- opentology-plus:end -->
