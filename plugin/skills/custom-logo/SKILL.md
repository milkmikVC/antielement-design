---
name: custom-logo
description: >-
  Design, vectorize, and manage first-class `kind: "logo"` (Tier 2) Artifacts in
  vibit across Antigravity and Codex: forge or author crisp multi-color cubic
  Bezier SVG brand marks across 5 Lockups (mark, wordmark, horizontal, stacked,
  favicon) and 3 Colorways (full, mono-dark, mono-light), sync `@alias/lockup`
  slots atomically, and export full Brand Kits (.svg, .ico, .png).
---

# Custom Brand Logo & Lockup Forge (`kind: "logo"` · Tier 2 Artifact)

Create production-grade vector **`kind: "logo"` Artifacts** (opened in Desktop's native **`LogoWorkbench`**) spanning complete **`Lockups × Colorways`** systems with clearspace geometry, real-world browser-tab / squircle-icon / navbar context previews, and self-contained Brand Kit exports (`.svg`, multi-size binary `favicon.ico`, `180×180` `apple-touch-icon.png`, and `512×512` PNG).

## 1. Tier 2 Artifact Model & Reference Rules

- **First-class `kind: "logo"` Artifact**:
  - Persists structured `logo-artifact.json` (`lockups`: `mark | wordmark | horizontal | stacked | favicon`, `colorways`: `full | mono-dark | mono-light`, SVG variants, candidate history, `clearspaceRatio`, `revision`) plus `summary: { kind: "logo", lockups, colorways, primarySvg?, revision }` via `upsert_typed_artifact` and logo domain tools. Never call HTML-only `upsert_artifact` on a `logo` artifact (`400 UNSUPPORTED_ARTIFACT_KIND`).
- **Outbound `refs` (Tier 2 → Tier 0/1)**:
  - A `logo` artifact may optionally reference **at most 1 `palette`** (Tier 0, for canonical brand ink & accent colors) and **at most 1 `font`** (Tier 1, for custom SIL OFL-derived or brand wordmark typography) via `update_artifact_refs`.
- **Inbound `refs` & Atomic `423`-Guarded Canvas Sync (Tier 2 → Tier 3/4)**:
  - Link a `logo` artifact (`{ artifactId, kind: "logo", alias: "brand" }`) to a `design-system` (at most `1` `logo`) or `design` canvas via `update_artifact_refs` (`Direct Ref > Transitive DS Ref > Built-in`).
  - In HTML canvases, place `<span data-ae-logo="@brand/horizontal"></span>` (or `@brand/mark`, `@brand/wordmark`) — storing a self-contained inline SVG snapshot at `lastSyncedRevision`.
  - Syncing a newer logo `revision` into a `design` canvas checks `locks.frames` and `locks.elements` first: if **any** targeted `[data-ae-logo]` slot sits inside a locked frame or locked element, sync aborts **atomically with `423 Locked`** (zero partial sync).

## 2. Two High-Craft Vector Paths (Choose What Fits Best)

Unlike `24×24` UI icons, brand marks demand expressive silhouette, optical balance from `16×16` favicons up to hero headers, and zero uniform stroke-clamping:

1. **Path A — High-Resolution Multi-Host Vector Forge (`1024×1024` or `2×2` Candidate Sheet)**:
   - Best for organic emblems, monograms, sculptural symbols, or exploring 4 distinct mark concepts side by side.
   - Prepare a logo forge sheet (`1024×1024` single mark or `2×2` 4-candidate grid) and generate via the host's image tool (Tier 1 Antigravity `image-generator`, Tier 2 Codex image tool, or Tier 3 external handoff):
     - **Strict Vector-Ready Prompting**: Demand **flat, razor-sharp solid fills (`1–4` distinct colors max) on a pure uniform `#FFFFFF` ground** — **zero** gradients, drop shadows, 3D mockups, photographic textures, bevels, or micro-hairlines thinner than `3%` of mark width (so `16×16` `favicon` remains legible). Never copy trademarked commercial logos.
   - Compile via the high-res Logo Engine (k-means palette quantization + sub-pixel cubic Bezier contour vectorization **without** 24px icon stroke clamping), review candidates with the user, and promote the chosen mark.
2. **Path B — Precision Geometric SVG & Linked Wordmark Construction**:
   - Best for architectural geometric marks, grid-constructed symbols, and clean `wordmark` / `horizontal` / `stacked` lockups pairing the `mark` with custom vector letterforms or a linked Tier 1 `font` artifact.
   - Author clean, minimal `<svg viewBox="...">` paths with explicit optical alignment, balanced mark-to-wordmark gap (`0.4×–0.6×` mark height), and a simplified high-contrast `favicon` cut (stripping sub-pixel details or taglines below `24px`).

## 3. Lockups × Colorways Matrix & Iteration Discipline

1. **Inspect Locks First**: When updating an existing `logo` artifact (or resolving `/design-comments` `CommentAnchor` `kind: "logo-variant"`, `itemKey: lockup`, `variantKey: colorway`), call `get_artifact` first and check `meta.locked` and **`locks.items`**. Never overwrite any lockup or `lockup:colorway` entry listed in `locks.items` (`423 Locked` — ask the user to unlock it in **vibit** `LogoWorkbench`).
2. **Complete Colorway Adaptation**:
   - `full`: Primary brand colorway on light surfaces.
   - `mono-dark`: Single-ink dark monochrome (`#111318` or `currentColor`) for print, stamps, and high-contrast light headers.
   - `mono-light`: Reversed light monochrome (`#FFFFFF`) tuned optically so negative-space cutouts never invert awkwardly on dark surfaces.
3. **Clearspace & Delivery**:
   - Set an intentional `clearspaceRatio` (e.g. `0.25` = `0.25×` mark height safe zone on all four sides).
   - Call `set_canvas_activity` (`phase: "working"`), persist via `logo_artifact_op` (`import-svg` or `prepare`, `compile` and `select` on the same project and artifact), optionally link via `update_artifact_refs`, and call `open_artifact` (`{ projectId, artifactId }`) so the user can inspect the `Lockups × Colorways` matrix, live browser-tab / app-icon / navbar mockups, and one-click **Export Brand Kit ZIP** in **`LogoWorkbench`**.
