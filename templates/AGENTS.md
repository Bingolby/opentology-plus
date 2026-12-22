<!-- opentology-plus:start -->
## Code Navigation (OpenTology-Plus)

- Use the single unified entry point `opentology_locate` (MCP tool) or `opentology-plus locate "<target>"` (CLI) for symbol, dotted method (`Class.method`), route (`/api/...`), header, intent, and literal/UI-text lookups — do not choose separately between `grep` and graph queries.
- It automatically returns exact `file:line` matches, stays compact (`direct` mode) for clean hits, and attaches deduplicated `ISOLATE` / `GRAPH` notes (`enriched` mode) only when mirrors, generated bundles, unreferenced duplicates, cross-language links, or upstream/2-hop callers matter.
- Do not edit files listed under `ISOLATE` (`_uat` / `_bak` mirrors, generated bundles, or unreferenced copies) unless explicitly requested.
- After `opentology_locate` returns exact line numbers (or `Lstart-end (N sites)` spans), slice-read only the needed line range (±15 lines via `offset`/`limit` or `sed -n`) instead of reading entire large files (>200 LOC). For pinpoint edits (≤3 sites), pass `contextLines: 2` to inspect surrounding lines in one call.
<!-- opentology-plus:end -->
