---
name: motion-video
description: >-
  Create, inspect, refine, comment-resolve, and render `kind: "motion"`
  HyperFrames HTML video compositions in vibit across Antigravity and Codex.
  Use for 产品宣传短片、功能演示视频、动态标题卡、透明通道转场/动效层、音画同步字幕、录屏混剪与网页转视频
  (`/motion-video` · `$motion-video`).
---

# Motion Video (`kind: "motion"`)

Author, refine, and export production-craft HyperFrames HTML video artifacts that play and edit natively inside **vibit**'s `MotionWorkbench` (`<hyperframes-player sandbox-origin="opaque">` + `SealedIframePreviewAdapter`, strict `sandbox="allow-scripts"`).

This skill is host-neutral and shared identically by **Antigravity** (`/motion-video`, `/design-comments`) and **Codex** (`$motion-video`, `$design-comments`) through the `studio` MCP server (with `~/.vibit`-first `studio-cli.mjs` fallback). Never ask the user to run `npx hyperframes preview` or open an external localhost Studio browser tab—**vibit**'s Motion Workbench is the primary delivery and editing surface.

---

## 1. When to Use: Motion Workbench vs. Design Canvas

Route by who controls time and what the user wants to evaluate:

- **`"让观众在 30 秒内看懂"` → `kind: "motion"` (Motion Workbench · this skill)**: The creator owns time, scene pacing, camera motion, transitions, voiceover, music, and captions. Delivers an editable local HyperFrames HTML project on disk plus frame-accurate exports (`mp4`, `webm-alpha`, `mov-prores4444`, `gif`, `png-sequence`).
- **`"让我点一下试试"` → `kind: "design"` (Design Canvas · `frontend-prototype` / `design-options`)**: The viewer owns time by clicking, hovering, filtering, dragging, or scrolling interactive UI states with `EDITMODE` tweaks.

*(Terminology note: **Motion Artifact** (`kind: "motion"`) is vibit's native video artifact kind—distinct from the `motion.dev` JS library used inside interactive `design` canvases and distinct from external products like Claude Motion. In vibit's polymorphic asset hierarchy, `motion` sits alongside `design` at Tier 4 and may acyclically reference `1` `design-system` + `N` `palette`, `font`, `icon`, and `logo` foundation artifacts via `update_artifact_refs`.)*

---

## 2. Explicit Opt-In Design System & Brand Asset Materialization (`assets/brand/`)

Before authoring any composition HTML, establish visual identity from the project—never fall back to generic `#333`, `#3b82f6`, `Roboto`, or purple SaaS gradients:

1. **Inspect project brand foundations**: After `design-orchestrator` preflight (`get_daemon_status` → `list_projects` → `get_active_artifact` / `get_project_state`), read `get_design_system` (`DESIGN.md` / structured `design-system` package) and any active `palette`, `font`, `icon`, or `logo` artifacts in the project. If the project has no visual identity yet, either extract one from `workspacePath` / a target URL (see [references/product-and-website-pipeline.md](references/product-and-website-pipeline.md)) or align on mood, light/dark canvas, palette, and type pair first.
2. **Offline brand snapshot in `assets/brand/`**: Motion compositions run inside an offline-capable `sandbox="allow-scripts"` stage and headless capture worker. Materialize referenced project tokens, `.woff2` fonts, `.svg` icons, and brand logos into the artifact's local **`assets/brand/`** directory (`brand-tokens.css`, `fonts/`, `icons/`, `logos/`). `motion.vibit.json` records the bound upstream brand digest.
3. **Explicit opt-in brand updates & frozen delivery preservation**:
   - Upstream edits to `DESIGN.md`, palettes, fonts, icons, or logos **never silently mutate** existing Motion Artifacts or historical renders.
   - When upstream project brand assets change (for example, brand accent shifts from blue to orange) and the user is iterating on a video, preview the diff with `manage_motion_media` (`action: "preview_brand_sync"`) and sync into `assets/brand/` **only when the user explicitly opts in** (`action: "sync_brand_assets"`).
   - Synced brand files and replaced media always use **immutable content-hashed filenames** (never in-place overwrites), while formal deliveries pinned via `manage_motion_media` (`action: "pin_release"`) into `releases/<release-id>/` keep their exact frozen source HTML, brand assets, and rendered output reproducible forever.

---

## 3. Standard HyperFrames Project Directory Contract

Every `kind: "motion"` artifact root (`~/.vibit/projects/<project-id>/artifacts/<artifact-id>/`) is a standard HyperFrames project (100% round-trip compatible with `npx hyperframes lint | inspect | preview | render`):

```text
<artifact-id>/
├── index.html                  # Root composition (data-composition-id="root", data-start="0", data-duration, data-width, data-height; directly in <body>, NEVER <template>)
├── hyperframes.json            # Standard config: paths for blocks ("compositions"), components ("compositions/components"), assets ("assets")
├── compositions/               # Per-scene sub-compositions (<template><div data-composition-id="..." data-start="0" data-duration="...">...</div></template>)
│   ├── scene-01-hook.html
│   └── components/             # Reusable effect snippets merged into host scenes
├── assets/                     # Relative-path local assets ONLY (immutable hashed filenames; NEVER overwrite files in-place!)
│   ├── media/                  # Screen recordings, video footage, voiceover & music (e.g. demo-7f3a9c.mp4, vo-4c19e2.wav)
│   ├── waveforms/              # Pre-extracted normalized static peaks/bands JSON (<media>.peaks.json)
│   ├── captions/               # Word/phrase timestamps (transcript.json) and imported .srt / .vtt
│   ├── brand/                  # Materialized project brand snapshot (brand-tokens.css, fonts/, icons/, logos/)
│   └── vendor/                 # Local offline animation runtime scripts (zero remote CDN dependencies)
├── BRIEF.md                    # Visual identity & creative brief (optional)
├── SCRIPT.md                   # Spoken narration & pacing backbone (optional)
├── STORYBOARD.md               # Beat-by-beat visual direction, asset audit & timing map (optional)
├── renders/                    # Exported video outputs (e.g. launch_rev12_standard.mp4, transition_alpha.webm)
└── releases/                   # Explicitly pinned formal delivery snapshots (<release-id>/ with frozen source + assets + render)
```

*(Daemon-managed sidecars in the same folder—`motion.vibit.json`, `comments.json`, `locks.json`, and ephemeral `.render-snapshots/`—are owned by the Daemon; never hand-edit or delete them.)*

---

## 4. CRITICAL vibit Editability Rule (Level A Direct Visual Editability)

In **vibit**, users pause at any timestamp (e.g., `8.0s`), click elements directly on the stage (`adapter.pickAt`), edit copy inline, and drag clip `data-start` / `data-duration` handles on the timeline. `@hyperframes/sdk` validates every timing drag with `tweensLeftBehind` (`animationsLeftBehind`) and classifies clips into three tiers:

- **Level A — Direct Visual Editability (Mandatory Target)**: `setTiming` succeeds with **zero `animationsLeftBehind`**. Dragging a clip on the timeline atomically shifts/scales both HTML `data-*` attributes and its GSAP tween timestamps—100% what the user drags is what plays.
- **Level B — Splittable Shared Animation (Avoid Authoring)**: Multi-selector tweens trigger `animationsLeftBehind` and block direct timeline dragging behind a "Split shared animation" confirmation (`splitAnimations`).
- **Level C — Opaque Script Binding**: Loops, procedural Canvas/WebGL shaders, or computed callbacks that cannot be statically retimed; timeline drag handles are disabled with a `Script` badge. Reserve Level C **strictly** for background procedural art or per-frame `tl.call()` audio-reactive samplers—**never** for primary user-facing elements.

### Non-Negotiable Level A Authoring Rules

1. **Stable Element Identity**: Every independently selectable or timed element—**title, subtitle, stat/metric card, UI callout, product frame, logo, CTA button**—MUST carry a unique semantic `id` and matching `data-hf-id` (e.g. `id="s2-hero-title" data-hf-id="s2-hero-title"`).
2. **Standalone Tween per Editable Element (or Top-Level Named Timing Constant)**:
   - Give every editable element **its own standalone tween call** targeting its unique `#id` (`tl.fromTo("#s2-hero-title", ...)`, `tl.from("#s2-hero-title", ...)`, or `const S2_HERO_TITLE_START = 0.25;`).
   - **NEVER group distinct UI, text, or decorative elements into a shared multi-selector tween** (`tl.from("#hero-title, #bg-deco", ...)` or `tl.from(".fade-item", ...)`). Shared selectors cause `animationsLeftBehind`: when the user drags `#hero-title`'s `data-start` by `+0.4s` on the vibit timeline, HTML `data-start` moves to `8.4s` while the shared GSAP tween stays stuck at `8.0s`!
   - **NEVER chain independently retimable elements via fragile relative `"<"` / `">"` offsets** across separate clips—use explicit numeric start times (or dedicated top-level named timing constants) so each element retimes cleanly in isolation.
   - **NEVER stack two separate transform tweens on the same element** (e.g., entrance `y` + continuous `scale` on one `<img>`); combine into a single `tl.fromTo()` or place the entrance on a wrapper `<div>` and ambient drift on the child `<img>`.
3. **Mandatory Pre-Delivery Check**: Always run `inspect_motion_artifact` before delivery; if its Editability Check reports `animationsLeftBehind` on any text, card, logo, or CTA clip, split them into standalone tweens before calling `open_artifact`.

---

## 5. Full MCP Tool Workflow, Locks (`423` / `409`), and Spatiotemporal Comments

### 5.1 Core Creation & Iteration Loop

1. **Signal live workbench activity**: Call `set_canvas_activity` (`{ projectId, artifactId, phase: "working", message }`) with a concise user-language status note before writing or patching files.
2. **Read current state first (for any existing Motion Artifact)**: Call `get_motion_artifact` (`{ projectId, artifactId, compositionId? }`) to read the project outline, target sub-composition source, current `revision`, per-clip editability tier (`Level A / B / C`), brand snapshot digest, and `locks`. (Follow `design-orchestrator`'s Artifact Ownership policy: reuse `artifactId` for continuations/comment resolution; create a new `artifactId` for a distinct new video brief rather than overwriting historical work.)
3. **Prepare media, captions & brand assets**: Call `manage_motion_media` (passing `expectedRevision` from `get_motion_artifact` whenever mutating an existing Motion Artifact) to:
   - Import or replace local video, screen recordings, voiceover, or music into `assets/media/` with immutable content-hashed filenames, automatic muted `<video muted playsinline>` + `<audio>` split metadata, and `assets/waveforms/<file>.peaks.json` (works immediately via Chromium native media probing even when Tier B FFmpeg is not yet installed);
   - Import `.srt` / `.vtt` subtitles into normalized `assets/captions/transcript.json`;
   - Trim/transcode clips, preview/sync `assets/brand/` updates, or pin a finished export into `releases/<release-id>/`.
4. **Author or surgically patch compositions** (following [references/composition-contract.md](references/composition-contract.md) and [references/gsap-and-transitions.md](references/gsap-and-transitions.md)):
   - **`upsert_motion_artifact`**: Use when creating a new Motion Artifact (`expectedRevision` may be omitted ONLY on brand-new creation) or batch-updating multiple files on an existing Motion Artifact (`expectedRevision` from `get_motion_artifact` is **mandatory** on existing artifacts; omitting it fails closed with `409 REVISION_REQUIRED`). Automatically backfills missing `data-hf-id`, materializes initial `assets/brand/` assets, checks `423` locks and `409` `expectedRevision`, and runs static lint + editability checks.
   - **`patch_motion_composition`**: Prefer for targeted revisions—updating copy, shifting/scaling clip & tween timing, splitting a Level B shared tween (`splitAnimations`), swapping a media asset, adjusting `data-volume`, or replacing one sub-composition file (`expectedRevision` is **required** in the schema)—so sibling scenes, user-edited text, and locked elements remain byte-for-byte untouched.
5. **Validate structure, Level A editability & visual layout**: Call `inspect_motion_artifact` (`{ projectId, artifactId, visualSweep?, at?, samples? }`):
   - Always run the instant static lint + Level A Editability Check (requires zero Tier B downloads) and fix all errors or shared-tween coupling warnings.
   - When Tier B headless inspection is available (or on dense multi-scene builds), run `visualSweep: true` across each beat's hero frame (`at: [...]`, ~60–70% into each beat) to catch text overflow, clipped containers, off-canvas bleed, and WCAG AA contrast warnings before delivery.
6. **Deliver in the Motion Workbench**: Call `open_artifact` (`{ projectId, artifactId }`) so **vibit** opens or focuses the live Motion Workbench (and optionally `open_studio_pane` when requested). **Do not auto-render video files during creation/iteration** unless the user explicitly asks to export/render.

### 5.2 On-Demand Video Export & Environment Diagnostics

- **`render_motion_artifact`**: Call **only** on explicit export/render requests ("导出 MP4", "渲染成片", "把转场单独导出透明 WebM"). Supports whole artifact or a single `compositionId`, formats `mp4` (H.264 + AAC), `webm-alpha` (VP9 + true alpha channel), `mov-prores4444` (Apple ProRes 4444 + Alpha, with optional lossless `audioCodec: "pcm_s24le"` remux for NLEs), `gif`, and `png-sequence`, qualities `draft | standard | high`, and `24 | 30 | 60` fps. Renders run asynchronously in an isolated worker process against a frozen CoW `.render-snapshots/<jobId>/` snapshot so the user can keep browsing or editing other artifacts.
- **`motion_doctor`**: Run when diagnosing Tier A / Tier B (`~/.vibit/toolchains/motion`) readiness, hardware encoding support, or checking for stray remote URLs/fonts/scripts that would break offline rendering. If Tier B (managed Headless Browser + FFmpeg) is not yet installed when the user requests video export or `visualSweep`, guide the user to confirm the one-click Tier B download card in **vibit**.

### 5.3 Multi-Layer Locks (`423 Locked`) & Optimistic Concurrency (`409 REVISION_REQUIRED` / `409 VERSION_CONFLICT`)

- **Respect `423 Locked` across all 4 scopes**: Users can lock the entire `artifact`, a sub-composition (`compositions/scene-01.html`), a timeline `track` (e.g. voiceover track), or an individual `compositionId:hfId` element (e.g. brand logo). Never attempt to overwrite locked targets; leave them intact and tell the user which item to unlock in **vibit** if a requested change touches it.
- **Mandatory `expectedRevision` (`409 REVISION_REQUIRED` & `409 VERSION_CONFLICT`)**: For any existing Motion Artifact, always read `revision` via `get_motion_artifact` first and pass `expectedRevision` on `patch_motion_composition`, `upsert_motion_artifact`, and mutating `manage_motion_media` actions. Omitting `expectedRevision` on an existing artifact returns `409 REVISION_REQUIRED`, and a stale `expectedRevision` after manual workbench edits returns `409 VERSION_CONFLICT` with `currentRevision` and `recentUserPatches`. **Never blindly overwrite**—call `get_motion_artifact`, merge the user's manual changes (`recentUserPatches`), and retry with `expectedRevision: currentRevision`. *(Note: `archive` and `move_artifact` also return `409 RENDER_IN_PROGRESS` while an export job is active.)*

### 5.4 Spatiotemporal Comment Resolution (`/design-comments` · `$design-comments`)

When resolving open comments on a `kind: "motion"` artifact (`list_comments` with `status: "open"` + `get_motion_artifact`), inspect each comment's `anchor.motion` (`compositionId`, `compositionSrc`, `clipId`, `hfId`, `createdGlobalTimeSec`, `createdGlobalEndTimeSec`, `localOffsetSec`, `targetLabelSnapshot`) and its dynamic `resolutionStatus`:

1. **`resolved-live`**: Both the scene clip and target `data-hf-id` exist; effective global time dynamically tracks scene shifts as `currentClipStartSec + localOffsetSec` (e.g., inserting a `2.0s` intro automatically shifts an `8.0s` title note to `10.0s`). Apply surgical edits via `patch_motion_composition` using `localOffsetSec` inside the target composition—preserving user-edited copy, locked elements, and unmentioned scenes/audio—then call `resolve_comment` (`status: "resolved"`).
2. **`element-missing`**: The target `compositionId` still exists, but the anchored `hfId` element was deleted (`targetLabelSnapshot` records what it was, e.g. `标题《三秒筛出核心资产》`). Inspect the scene around `localOffsetSec`: only recreate/retarget if the comment explicitly asks to bring that element back; otherwise leave the comment open and concisely ask the user whether to rebind or dismiss it in **vibit**.
3. **`scene-orphaned`**: The entire sub-composition or scene clip was deleted (timestamp falls back to `createdGlobalTimeSec`). Do **not** mutate unrelated scenes or mark the comment resolved—leave it open and report the orphaned scene note (`targetLabelSnapshot` + timestamp) in plain user language.

Summarize resolved changes in natural user language by scene title, timestamp, and concrete visual/timing adjustments—never expose internal IDs (`cmt_...`, `data-hf-id`), status enums (`resolved-live`), or MCP tool names.

---

## 6. References (Load on Demand)

- **[references/composition-contract.md](references/composition-contract.md)** — **Always read before writing HTML/JS**: *Layout Before Animation* hero-frame Flexbox/Padding rules, root vs. `<template>` sub-composition markup, deterministic synchronous `window.__timelines` contract, seeded PRNG, finite repeats, `<video muted playsinline>` + separate `<audio>`, Level A standalone-tween patterns, and non-negotiable scene transition rules.
- **[references/gsap-and-transitions.md](references/gsap-and-transitions.md)** — Read when choreographing motion, typography, captions, highlights, transitions, audio reactivity (`assets/waveforms/*.peaks.json`), or when authoring a 100% MIT/Apache-2.0 pure-WAAPI `FrameAdapter` timeline (`window.__timelines[id] = { duration, seek, pause }`).
- **[references/product-and-website-pipeline.md](references/product-and-website-pipeline.md)** — Read for multi-scene product demos, launch teasers, screen-recording showcases, or website-to-video builds (7-step vibit pipeline from `DESIGN.md` / `capture_live_page` → `SCRIPT.md` → `STORYBOARD.md` → VO/caption sync → sub-compositions → `inspect_motion_artifact` → `open_artifact`).
- **[references/UPSTREAM.md](references/UPSTREAM.md)** — Upstream attribution (`heygen-com/hyperframes` `v0.10.81` & Official Codex Plugin `0.1.2`), Apache-2.0 license notice, and GSAP vs. WAAPI `FrameAdapter` / FFmpeg licensing boundaries.
