<!-- opentology-plus:start -->
## Code Navigation (OpenTology-Plus)

Use `opentology_locate` (MCP) or `opentology-plus locate` (CLI) according to task intent:
- **Architecture Q&A / unfamiliar end-to-end flows**: call `opentology_locate(query, mode="explore")` to get the dependency flow graph + line-numbered verbatim source in 1–2 calls; treat returned source as already Read and avoid redundant `Read`/`Grep` loops.
- **Cross-file edits / impact analysis / mirror isolation**: call default `opentology_locate(query, mode="locate")` to get compact `file:line` hits, upstream callers, and `ISOLATE` warnings; do not use `mode="explore"` right before editing (prevents double-reading).
- **Known exact file paths**: if the request already names the exact file path(s) to edit and no unknown callers need discovery, read and edit directly without extra `opentology_locate` round-trips.
- **Safety**: never edit files under `ISOLATE` (`_uat` / `_bak` mirrors, generated bundles, or unreferenced copies) unless explicitly requested.
<!-- opentology-plus:end -->
