---
name: opentology-plus
description: Unified single-entry code localization (`opentology_locate` / `opentology-plus locate`) combining exact line search with automatic, deduplicated graph context.
---

# OpenTology-Plus Workflow

Use the single entry point **`opentology_locate`** (MCP) or **`opentology-plus locate`** (CLI) instead of choosing between separate `grep` and graph-query steps.

## 1. Locate First

- **Via MCP** (preferred): call `opentology_locate` with a symbol, `Class.method`, route (`/api/...`), header, intent, or literal/UI string. It auto-scans `.opentology-plus/index.json` if missing and deduplicates repeated graph notes within the session.
- **Via CLI**:
  ```bash
  opentology-plus locate "GetEmbedding" --root .
  opentology-plus locate "/api/song/url" --root .
  ```
- **Lower-level graph view** (optional): `opentology_query` / `opentology-plus query` remains available when you specifically want broad keyword exploration across module summaries.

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
