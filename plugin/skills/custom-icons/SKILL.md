---
name: custom-icons
description: >-
  Create, curate, and evolve first-class `kind: "icon"` (Tier 1) Artifacts and
  project icon sets in vibit: forge multi-style icon grids, review candidates
  with stroke-weight diagnostics, respect per-icon `locks.items`, link `@alias/name`
  slots via `update_artifact_refs` with atomic `423`-guarded canvas sync, and
  export SVG/PNG packs across Antigravity and Codex.
---

# Custom Icons (`kind: "icon"` · Tier 1 Artifact & Forge)

Create and maintain dedicated **`kind: "icon"` Artifacts** (opened in Desktop's native **`IconWorkbench`**) as well as backwards-compatible project icon libraries (`projects/<projectId>/icons/`), using the connected AI host for reference-grid image editing and local Studio tools for deterministic slicing, vectorization, candidate comparison, and atomic canvas sync.

## 1. Artifact Model & Tiered References (`Tier 1`)

- **Dedicated `kind: "icon"` Artifact**:
  - Persists structured `icon-artifact.json` (`style`: `outline | solid | chunky | duotone | clay`, `revision`, icons map with `current`, `previous`, `history`, and pending candidate versions) plus `ArtifactSummary` (`{ kind: "icon", style, count, revision, pendingCandidates?, previewSvgs? }`) via `icon_artifact_op`. Never call HTML-only `upsert_artifact` on an `icon` artifact (`400 UNSUPPORTED_ARTIFACT_KIND`).
  - Non-destructive legacy compatibility: existing `projects/<projectId>/icons/` sets remain intact and can be imported into a first-class `icon` artifact without deleting legacy files.
  - **Outbound `refs` (Tier 1 → Tier 0)**: An `icon` artifact may optionally reference **at most 1** `kind: "palette"` artifact via `update_artifact_refs` (e.g. for duotone `--icon-accent` and primary stroke tokens).
  - **Inbound `refs` (Tier 1 → Tier 3 `design-system` / Tier 4 `design`)**: Link one or more `icon` artifacts (each with a unique `alias`, e.g. `alias: "nav"` or `"brand"`) to a `design-system` or `design` canvas via `update_artifact_refs` (`Direct Ref > Transitive DS Ref > Built-in` Lucide/Heroicons).

## 2. Inspect, Scope & Respect Locks

1. Resolve `projectId` and inspect `get_project_state` / `get_artifact` (when updating an existing `kind: "icon"` artifact) or `icon_artifact_op` with `op: "list"`. Reserve `op: "import-legacy"` for migrating existing project icons.
2. **Per-icon Lock Guard (`locks.items` & `meta.locked`)**:
   - Check `meta.locked` and `locks.items` on the `icon` artifact. Never regenerate, overwrite, or re-select an icon whose `name` is listed in `locks.items` (`423 Locked`); ask the user to unlock that icon in **vibit** `IconWorkbench` first.
3. Name icons consistently (`custom:assistant`, `lucide:calendar`, `heroicons:bell-solid`). In HTML canvases, author managed slots as empty `<span data-ae-icon="@alias/name"></span>` (or `<span data-ae-icon="lucide:calendar"></span>` for unprefixed/built-in icons), sizing via wrapper `font-size` / `color` and `--icon-accent` for duotone secondary layers. Keep accessible labels on interactive buttons.

## 3. Prepare & Forge Candidate Grids

1. Call `set_canvas_activity` (`{ projectId, artifactId, phase: "working", message }`) when actively updating an open workbench or canvas.
2. Call `icon_artifact_op` with `op: "prepare"`, `projectId`, `artifactId`, `style` (`outline`, `chunky`, `solid`, `duotone`, or `clay`), optional `brief`, and row-major `cells` (up to `16` cells, or `9` for `clay`, one style per sheet):
   - **Extending or single-icon `/design-comments` regeneration**: Include `3–4` approved sibling icons with `reference: true` to anchor stroke weight, corner radius, and optical density, followed by only the unlocked target editable icon(s) (or `2–3` repeated cells with contrasting briefs to propose options). Reference cells are excluded from returned candidates.
3. Edit the returned `gridPath` using the current host's reference-image generation tool (Antigravity `image-generator` or Codex image tool) with the returned `prompt`, preserving square dimensions and cell guide lines. If the active CLI session has no image-editing tool, hand `gridPath` and `prompt` cleanly to the user to resume with the same `jobId`—never fabricate or pass back an unedited template.
4. Compile the generated image via `icon_artifact_op` with `op: "compile"`, the same `projectId` and `artifactId`, returned `jobId` and local `imagePath`. Compilation stores candidate versions (plus optional `adjusted` `+addedWidth` stroke-matched variant when median stroke weight drifts `> 10%`) **without** auto-overwriting approved icons.

## 4. Candidate Review, Selection & Atomic `423`-Guarded Canvas Sync

- **Present candidates clearly**: Show compiled preview comparisons (`Current` vs `Candidate Option` vs optional `Heavier +addedWidth` across `16 / 20 / 24 / 48px` on light & dark surfaces) and surface any stroke-weight warnings in the user's language before promoting a choice. Users can also review and approve candidates interactively inside Desktop **`IconWorkbench`**.
- **Approve / Rollback (`icon_artifact_op`)**: Once approved (or when creating a fresh greenfield set requested directly), use `op: "history"` and `name` to inspect stored versions, then `op: "select"` and `changes: [{ name, versionId }]` with `expectedRevision` optimistic concurrency (`409` on stale revision; `null` restores built-in default; prior `versionId` rolls back from `history`), update `icon-artifact.json` + `summary` (`previewSvgs` up to 8 icons), and call `open_artifact` (`{ projectId, artifactId }`).
- **Inline SVG Snapshot & Atomic `423`-Guarded Canvas Sync**:
  - Linked `design` canvases embed self-contained inline SVG snapshots inside `<span data-ae-icon="@alias/name">` at `lastSyncedRevision` so HTML canvases work 100% offline.
  - When an upstream `icon` artifact's `revision` advances, Desktop displays an outdated-ref sync prompt (and you can apply updates via `icon_artifact_op` with `op: "sync-canvas"`, the icon `artifactId`, `targetArtifactId` of the consumer canvas, `expectedRevision` and `expectedUpdatedAt`).
  - **Zero partial sync on locks**: If **any** targeted `[data-ae-icon]` slot on the target `design` canvas resides inside a locked frame (`locks.frames`) or locked element (`locks.elements`), sync aborts **atomically with `423 Locked`** rather than partially mutating the canvas. Report which frame/element is locked and keep the approved icon revision safely stored in the `icon` artifact.
- **Export**: Export approved `.svg`/`.png` packs (`icons.json` + `licenses/`) to ZIP when requested; do not mutate a linked codebase's source files unless explicitly asked.
