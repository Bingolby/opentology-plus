<!-- opentology-plus:start -->
## Code Navigation (OpenTology-Plus)

- Use the single unified entry point `opentology_locate` (MCP tool) or `opentology-plus locate "<target>"` (CLI) for symbol, dotted method (`Class.method`), route (`/api/...`), header, intent, and literal/UI-text lookups — do not choose separately between `grep` and graph queries.
- It automatically returns exact `file:line` matches, stays compact (`direct` mode) for clean hits, and attaches deduplicated `ISOLATE` / `GRAPH` notes (`enriched` mode) only when mirrors, generated bundles, unreferenced duplicates, cross-language links, or upstream/2-hop callers matter.
- Do not edit files listed under `ISOLATE` (`_uat` / `_bak` mirrors, generated bundles, or unreferenced copies) unless explicitly requested.
- After `opentology_locate` returns exact line numbers, read and edit directly without extra search round trips; only slice-read the returned line range (or `Lstart-end` span) on very large files (>500 LOC) to save context without adding extra turns.
<!-- opentology-plus:end -->
