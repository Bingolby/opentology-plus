---
name: opentology-plus
description: Unified single-entry code localization (`opentology_locate` / `opentology-plus locate`) combining exact line search with automatic, deduplicated graph context.
---

# OpenTology-Plus Workflow

Use the single entry point **`opentology_locate`** (MCP) or **`opentology-plus locate`** (CLI) instead of choosing between separate `grep` and graph-query steps.

## 1. Choose Mode by Task Intent

- **Architecture Q&A / unfamiliar flows (`mode="explore"`)**: call `opentology_locate(query, mode="explore")` (or `opentology-plus locate "<terms>" --mode explore`) to receive the 1-hop flow graph and verbatim line-numbered source excerpts in 1–2 calls. Treat returned source as already Read.
- **Cross-file editing / unknown callers / mirror isolation (`mode="locate"`, default)**: call `opentology_locate(query)` (or `opentology-plus locate "<target>" --root .`) for compact `file:line` hits, upstream callers, and `ISOLATE` warnings. Avoid `mode="explore"` right before editing to prevent double-reading.
- **Skip when exact paths are already known**: if the user request already specifies the exact file path(s) to edit and no unknown cross-file callers need discovery, read and edit directly without adding extra `locate` round-trips.
- **Lower-level graph view** (optional): `opentology_query` / `opentology-plus query` remains available for broad module-summary inspection.

## 2. How to Read Results

- **`locate [direct]`**: clean match with exact `file:line` sites and no extra graph noise. Edit directly.
- **`locate [enriched]`**: triggered automatically when the match hits mirrors/backups, generated bundles, unreferenced duplicate copies, cross-language callers, or upstream/2-hop dependencies.
- **`ISOLATE - do not edit unless asked`**: `_uat` / `_bak` mirrors, generated bundles (e.g. `dist/`, `assets/nodejs-project/`), or unreferenced copies — skip unless the user asks to edit them.
- **`TESTS`**: test files referencing the target to run/verify after editing.
- **`GRAPH`**: compact `cross-lang`, `upstream`, `2-hop`, and `spawns` / `spawned by` notes (shown once per session per defining/isolated file).

## 3. Read & Edit Efficiently

- **Keep round trips minimal**: once `opentology_locate` returns exact `file:line` sites, read and edit directly—do not split small/medium files (<500 LOC) into multiple slice-read turns.
- **Slice-read only very large files (>500 LOC)**: when a hit lands in a large file or shows a `Lstart-end (N sites)` span, read that span in one pass so all sites are covered without rework.
- **Optional micro-context**: `contextLines` (or `--context 2`) is available when a 1–2 site lookup needs a quick peek without a separate file read.
