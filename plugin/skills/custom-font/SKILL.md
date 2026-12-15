---
name: custom-font
description: >-
  Design, compile, and inject copyright-clean on-demand custom AI display fonts
  (.ttf + .woff2) for Antielement Design across Antigravity and Codex hosts:
  English display alphabets (A-Z & !, optional a-z/0-9) and 8-16 character
  Chinese Hero title subsets.
---

# Custom AI Display Font Forge (`custom-font`)

Create original, scalable, installable **`.ttf` + `.woff2` display fonts** directly inside Antielement Design without commercial font licensing risk—usable live in HTML/CSS canvases, `FontPicker`, full-window preview, and downloadable as a self-contained font pack.

## Scope & When to Use

- **Great fit**: Hero headlines, brand wordmarks, editorial display titles, poster lockups—either an **English display cut** (`A–Z & !` in 1 batch, optionally adding `a–z` / `0–9`) or an **on-demand Chinese Hero subset** (`8–16` unique characters per `1:1 4×4` batch).
- **Not for**: Full 3,500–6,763 character CJK body fonts or 12–14px UI body copy (keep using Antielement's 12 built-in free curated EN/ZH fonts for body text).

## Mandatory Copyright & Originality Guardrails

1. **Always start from open-source SIL OFL skeletons by default**: Use `prepare_font_grid` with built-in presets (`inter-bold`, `space-grotesk-bold`, `plus-jakarta-sans-bold`, `playfair-display-bold`, `instrument-serif`)—or for Chinese subsets, a verified open-source CJK `.ttf`/`.otf` (`Noto Sans SC`, `MiSans`, `LXGW WenKai`).
2. **Never feed commercial font files or commercial website screenshots**: Never extract `.woff2`/`.ttf` files from commercial sites, and never pass screenshots of commercial typefaces as 1:1 cloning references. If a user supplies a custom local `fontPath`, let `prepare_font_grid` audit its `name` table first; if blocked as `commercial-risk`, explain the risk clearly and recommend switching to an open-source skeleton.
3. **Style-abstraction translation (no trademark cloning)**: When a user references a well-known brand aesthetic (e.g. "warm editorial serif like Brand X"), **never name the trademarked brand or commercial typeface in the image prompt**. Translate the aesthetic into abstract typographic language (genre, stroke contrast, serif/terminal geometry, counter openness, optical rhythm) and deliberately introduce 1–2 original signature details (e.g. distinctive `Q` tail, `R` leg, flared chisel terminals, or bespoke Songti finials) with a completely original `familyName`.

## Multi-Host Execution Protocol (Host-Neutral)

Because Antielement Design runs symmetrically across **Antigravity** and **ChatGPT / Codex** (ADR-0005), dispatch the image-generation step according to the active host's available capabilities:

### Step 1 — Prepare Aligned Skeleton Grid (`prepare_font_grid`)

1. Ensure `projectId` exists (`get_daemon_status` / `list_projects`).
2. Call `prepare_font_grid` with:
   - English uppercase display: `{ projectId, skeletonPreset: "inter-bold", charsetPreset: "latin-upper", styleBrief }` (`3:2`, `7×4`, 28 chars `A–Z & !`).
   - Chinese Hero subset: `{ projectId, fontPath: "<open-source CJK font>", customText: "<exact Hero headline chars>", mode: "cjk", styleBrief }` (`1:1`, `4×4`, max 16 deduplicated chars per batch; split longer headlines into sequential 16-char batches).
3. Inspect the returned `gridInputPath`, `aspectRatio` (`3:2` or `1:1`), `promptTemplate`, and `licenseAudit`.

### Step 2 — Redesign the Grid Image (3-Tier Host Dispatch)

- **Tier 1 — Host with built-in reference-image editor (e.g. Antigravity `image-generator` / Nano Banana 3)**:
  - Invoke the image editor **serially (1 request at a time)** to avoid capacity 503 spikes, passing `gridInputPath`, the exact `aspectRatio` (`3:2` or `1:1`), and the copyright-safe `promptTemplate` (emphasizing flat solid `#000000` fills on `#FFFFFF`, zero gradients/shadows/textures, open counters, and untouched pale-cyan/pale-pink guide lines).
  - Visually inspect the generated grid image before compiling: verify every cell has the right character, no broken/merged strokes, and no glyph crossing cyan cell borders. If 1–2 glyphs have defects, run one focused follow-up refinement on the generated grid image before compiling.
- **Tier 2 — Codex host with a mounted image-editing tool / MCP**:
  - Call the available reference-image editing tool with `gridInputPath`, matching aspect ratio, and `promptTemplate`. `compile_font_from_grid` automatically falls back to whitespace-projection slicing if a non-Nano-Banana model omits cyan guide lines, and reports `alignmentMethod` + `warnings`.
- **Tier 3 — Pure-coding host without any image-editing tool (e.g. Codex CLI without image tools)**:
  - First call `list_fonts`—if a custom font was already forged for this project in Antigravity, reuse it immediately (both hosts share `~/.antielement-design/projects/<projectId>/`).
  - Otherwise, present `gridInputPath` and `promptTemplate` cleanly so the user can generate the redesigned grid externally (e.g. Nano Banana / ChatGPT web) and hand back the saved image path for Step 3.

### Step 3 — Compile & Hot-Inject (`compile_font_from_grid`)

1. Call `set_canvas_activity` (`phase: "working"`) before compiling when actively updating an open canvas.
2. Call `compile_font_from_grid` with `{ projectId, jobId, familyName, styleName?, gridImagePath, scope: "project" | "artifact", artifactId?, mergeMode?: "auto" | "merge" | "replace", styleSummary, autoInject: true }`.
   - Prefer `scope: "project"` by default so both Antigravity and Codex can reuse the font across all canvases in the project.
   - **Multi-batch merging (`mergeMode: "auto"`, default)**: When compiling an additional batch for the same `familyName` + `styleName` (e.g., `latin-lower` after `latin-upper`, or Chinese characters 17–32 after 1–16) — or retrying/refining one batch of an already-merged font — `compile_font_from_grid` automatically preserves all glyphs outside the current batch so both batches stay together in one unified `.ttf` + `.woff2`. Pass `mergeMode: "replace"` only when intentionally clearing and replacing the entire font from scratch.
   - Check `warnings`, `missingChars`, and `alignmentMethod` in the response.
3. Apply the new font immediately in CSS (`font-family: "<familyName>", serif`) inside the target Artifact (`patch_artifact_frame` / `upsert_artifact`) and call `open_artifact`.
   - **Direct workflow**: When designing a page, compile, inject, and apply directly to the Hero/display typography.
   - **Exploration workflow**: When the user asks to explore multiple bespoke brand font directions, forge 2–3 distinct candidate families and present them side by side as live editable specimen frames (`design-options` style) before syncing the winner into `DESIGN.md`.
4. Remind the user they can click the download icon next to the font in Antielement Design's **FontPicker** to export the self-contained `.ttf` + `.woff2` + `LICENSE-OFL-DERIVED.txt` zip package for Figma or production code.

## Iterative Refinement

Every forged job persists `grid_input.png`, revisioned `grid_output-<revision>.<ext>`, `glyphs-<slug>-<revision>.json`, and `grid_spec.json` under `~/.antielement-design/projects/<projectId>/fonts/_forge/<jobId>/`. To refine specific glyphs later (e.g. tweak `Q` tail or adjust weight), edit the latest `grid_output-<revision>.<ext>` and re-run `compile_font_from_grid` with the same `jobId` (and optional `fontId`) to hot-update that batch in place while preserving any other merged batches.
