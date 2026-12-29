---
name: custom-font
description: >-
  Design, compile, import, and manage copyright-clean first-class `kind: "font"`
  (Tier 1) Artifacts (.ttf + .woff2) for vibit across Antigravity and Codex:
  SIL OFL display alphabets (A-Z & !, optional a-z/0-9), 8-16 char Chinese Hero
  subsets, per-glyph `locks.items` protection, and live `@font-face` linking via
  `update_artifact_refs`.
---

# Custom AI Display Font Forge (`kind: "font"` · Tier 1 Artifact)

Create original, scalable, installable **`.ttf` + `.woff2` display typefaces** and manage them as first-class **`kind: "font"` Artifacts** (opened in Desktop's native **`FontWorkbench`** with live editable waterfall specimens, glyph coverage matrices, per-glyph locking, and pinpoint glyph comments) — usable across `logo` (Tier 2), `design-system` (Tier 3), and `design` (Tier 4) artifacts without commercial licensing risk.

## 1. Scope & Artifact Model (`Tier 1`)

- **Great fit**: Hero headlines, brand wordmarks, editorial display titles, poster lockups — either an **English display cut** (`A–Z & !` in 1 batch, optionally adding `a–z` / `0–9`) or an **on-demand Chinese Hero subset** (`8–16` unique characters per `1:1 4×4` batch), as well as curating imported open-source `.ttf`/`.otf`/`.woff2` brand font families in a dedicated specimen workbench.
- **Not for**: Full 3,500–6,763 character CJK body fonts or 12–14px UI body copy (keep using vibit's 12 built-in curated EN/ZH fonts for body text).
- **First-class `kind: "font"` Artifact & Tiered `refs[]`**:
  - Stores `font-artifact.json` (`family`, specimen waterfall config `{ sampleText, waterfallSizes, letterSpacing, lineHeight }`, and `styles[]` referencing `.woff2`, `.ttf`, `glyphs.json`, `LICENSE-OFL-DERIVED.txt`, `coveredChars`, `forgeJobId`, `revision`) + `files/` + `jobs/` under `artifacts/<artifactId>/`, with `summary: { kind: "font", family, styles, glyphCount, sampleText? }` persisted via `upsert_typed_artifact` / font forge tools. Never call HTML-only `upsert_artifact` on a `font` artifact (`400 UNSUPPORTED_ARTIFACT_KIND`).
  - **Zero outbound `refs`** (Tier 1 `font` is self-contained).
  - **Live Dynamic Injection via `update_artifact_refs`**: Linking a `font` artifact into a `logo` (at most 1 `font`), `design-system` (N `font`s), or `design` canvas (N `font`s, `Direct Ref > Transitive DS Ref > Built-in`) automatically injects live `@font-face` rules on canvas load and embeds base64 data-URI `@font-face` CSS on static HTML/ZIP offline export.

## 2. Mandatory Copyright & Originality Guardrails

1. **Always start from open-source SIL OFL skeletons by default**: Use `font_artifact_op` with `op: "prepare"` and built-in presets (`inter-bold`, `space-grotesk-bold`, `plus-jakarta-sans-bold`, `playfair-display-bold`, `instrument-serif`) — or for Chinese subsets, a verified open-source CJK `.ttf`/`.otf` (`Noto Sans SC`, `MiSans`, `LXGW WenKai`).
2. **Never feed commercial font files or commercial screenshots**: Never extract `.woff2`/`.ttf` from commercial websites or pass commercial typeface screenshots as 1:1 cloning references. If a user supplies a custom local `fontPath`, let `font_artifact_op` audit its `name` table first; if flagged `commercial-risk`, explain the risk and recommend an open-source skeleton.
3. **Style-abstraction translation (zero trademark cloning)**: Never name trademarked brands or commercial typefaces in image prompts. Translate desired aesthetics into abstract typographic parameters (genre, stroke contrast, terminal geometry, counter openness, optical rhythm) with 1–2 original signature details (e.g. distinctive `Q` tail, `R` leg, chiselled finials) and an original `familyName`.

## 3. Multi-Host Forge & Glyph-Lock Protocol

### Step 1 — Inspect Locks & Prepare Aligned Skeleton Grid (`font_artifact_op`)

1. Ensure `projectId` exists (`get_daemon_status` / `list_projects`). If updating an existing `kind: "font"` artifact, call `get_artifact` first to inspect `meta.locked` and **`locks.items`** (locked characters, e.g. `["A", "Q", "界"]`).
   - Never overwrite locked characters (`423 Locked` if `mergeMode: "replace"` targets an artifact with locked glyphs; in `auto`/`merge` mode or `/design-comments` single-glyph edits, exclude locked characters from regeneration and preserve their base glyphs intact).
2. Choose the font's `artifactId` once and keep it for all batches. Call `font_artifact_op` with `op: "prepare"`. Save its `jobId`, `gridInputPath` and `promptTemplate`. Use the same project and artifact for compilation.
   - English uppercase display: `{ projectId, artifactId, op: "prepare", skeletonPreset: "inter-bold", charsetPreset: "latin-upper", styleBrief }` (`3:2`, `7×4`, 28 chars `A–Z & !`).
   - Focused single-glyph / subset refinement (e.g. `/design-comments` `CommentAnchor` `kind: "glyph"`, `itemKey: "Q"`): pass `customText` containing only the unlocked target character(s) (optionally alongside unlocked context letters for proportion visual reference).
   - Chinese Hero subset: `{ projectId, artifactId, op: "prepare", fontPath: "<open-source CJK font>", customText: "<exact Hero chars>", mode: "cjk", styleBrief }` (`1:1`, `4×4`, max 16 deduplicated chars per batch).

### Step 2 — Redesign the Grid Image (3-Tier Host Dispatch)

- **Tier 1 — Host with built-in reference-image editor (e.g. Antigravity `image-generator` / Nano Banana 3)**:
  - Invoke **serially (1 request at a time)** passing `gridInputPath`, exact `aspectRatio` (`3:2` or `1:1`), and `promptTemplate` (flat solid `#000000` ink on `#FFFFFF`, zero gradients/shadows/textures, open counters, untouched cyan/pink guide lines). Visually verify all cells before compiling.
- **Tier 2 — Codex host with a mounted image-editing tool / MCP**:
  - Call the reference-image editor with `gridInputPath`, matching aspect ratio, and `promptTemplate` (`font_artifact_op` falls back to whitespace-projection slicing automatically if guide lines are omitted).
- **Tier 3 — Pure-coding host without image tools**:
  - Check `get_project_state` / `get_artifact` first to reuse any `font` artifact already forged in Antigravity; otherwise present `gridInputPath` and `promptTemplate` for external generation and resume at Step 3.

### Step 3 — Compile and verify the font artifact

1. Call `set_canvas_activity` while working.
2. Run `font_artifact_op` with `{ projectId, artifactId, op: "compile", jobId, familyName, styleName, gridImagePath, mergeMode: "auto" }`. Pass the edited image in `gridImagePath`. Keep `styleName` stable across batches. For an existing font file, run `op: "import-file"` with `filePath` instead. Each operation persists files, payload and summary in the font artifact. Use `op: "get"` to verify `payload.styles`, glyph coverage and filenames before opening the workbench. A separate payload replacement would discard this state.
3. If applying the font to a target `logo`, `design-system`, or `design` artifact, bind the `font` artifact in `update_artifact_refs` (`{ artifactId: fontArtifactId, kind: "font", alias }`), reference `font-family: "<familyName>", serif` in CSS, and call `open_artifact` (`{ projectId, artifactId }` — opening `FontWorkbench` when forging a standalone typeface, or the target canvas when designing a screen).
