---
name: custom-icons
description: >-
  Create and refine vibit icon sets, review candidates, sync `@alias/name`
  canvas slots, and export SVG/PNG packs. Use this skill to integrate approved
  vibit icons into project code or refresh existing local icon components.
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
- **Export**: Export approved `.svg`/`.png` packs (`icons.json` + `licenses/`) to ZIP when requested.

## 5. Apply approved icons to project code

Edit project source only when the user asks to implement a design or apply icons in code. Creation, review, canvas sync and ZIP export alone leave the repository untouched. For code-only requests, read the existing artwork without regenerating, selecting or syncing it.

**Choose the source**

- **Implement an approved screen.** Inspect the selected frame's saved `data-ae-icon` slots. Use the embedded SVG or PNG even if the linked set has advanced. Leave canvas wrappers and tracking attributes out of production code.
- **Import or refresh a set.** Call `icon_artifact_op` with `op: "list"`, `projectId` and the set's `artifactId`. Read approved artwork from `icons[name].svg`. Skip pending `candidates`. Keep names from different sets distinct, e.g. `@nav/search` and `@shop/search`. Report missing artwork instead of substituting a stock icon.

**Integrate locally**

- Inspect existing icon imports and reuse the project's component API or registry. For static icons in Iconify projects, register the needed artwork as a local collection under a distinct prefix.
- Without an existing convention, define each SVG once as a local React or Vue component with inline SVG and import it where used. For standalone HTML, inline the SVG or reuse a local `<symbol>` with `<use>`. Default to zero new packages, no external icon requests and no runtime dependency on vibit.
- Preserve `viewBox`, paths, strokes, fixed colors, `currentColor` and duotone `--icon-accent` where present. Follow project sizing and styling conventions. Treat `data:image/png;base64,...` (including clay icons) as a local image. Hide decorative icons from assistive technology and label icon-only controls.
- Bring over only the requested icons. For repeat imports, keep the source artifact, name and known version ID (`current`) in existing metadata or a short source comment. Update only changed icons, preserving public imports and local edits. Run relevant project checks and compare a rendered use with the approved artwork.

**Preserve motion in the target application**

- Check for motion inside the SVG. Before removing canvas wrappers, inspect the surrounding CSS and event handlers too. For a set, match each requested animation to the selected icon version. Keep static uses static. Report any missing animation and avoid substituting another one.
- Keep distinct actions on one reusable local component. For example, play an entrance once on mount and a separate feedback animation on activation. Bind each action to its intended event or application state. Preserve timing, easing, repeat behavior and the intended end state.
- Prefer inline SVG, CSS and component state. Reuse an installed library such as Motion or GSAP for complex sequences when needed. Avoid conversions to an icon registry, sprite or bitmap that would lose motion. Scope SVG IDs and their references per instance.
- On refresh, compare the motion as well as the artwork. A timing or trigger change can leave the base SVG unchanged.
- Verify the actual control with pointer and keyboard input, including rapid retriggers and two instances of the same icon. Respect `prefers-reduced-motion` by skipping nonessential motion while keeping actions and visible state changes intact.
