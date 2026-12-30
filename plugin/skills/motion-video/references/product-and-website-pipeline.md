# Product Demo & Website-to-Video 7-Step Pipeline (vibit Edition)

Use this 7-step gated workflow whenever the user asks to turn an existing product, vibit design prototype, linked codebase, screen recording, or website URL into a polished multi-scene video (`kind: "motion"`).

### Quick Format & Pacing Matrix

| Video Type | Typical Duration | Beats | Format (`data-width` × `data-height`) | Narration Strategy |
| --- | --- | --- | --- | --- |
| **Social Ad / Hook Reel** | `10–15s` | `3–4` | `1080×1920` (Portrait) or `1080×1080` | Short punchy hook + CTA or music-driven |
| **Feature Announcement** | `15–30s` | `3–5` | `1920×1080` (Landscape) | Concise voiceover + UI focal callouts |
| **Product Demo / Walkthrough** | `30–60s` | `5–8` | `1920×1080` (Landscape) | Full narration driving screen recordings & UI zoom beats |
| **Launch Teaser** | `10–20s` | `2–4` | `1920×1080` or `1080×1920` | Minimal kinetic copy, high-energy transitions |

---

## Step 1: Gather Product Truth, Brand Foundations & Screen Assets

Ground the video in real project artifacts rather than generic mockups:

1. **Reuse existing vibit project assets first**:
   - Inspect `get_design_system` (`DESIGN.md` / structured tokens), foundation artifacts (`palette`, `font`, `icon`, `logo`), and existing `design` prototypes (`get_artifact`) in the active project.
   - If the user provided local screen recordings, product clips, voiceover, or background music, import them via `manage_motion_media` into `assets/media/` (immutable content-hashed filenames + automatic `assets/waveforms/*.peaks.json` extraction).
2. **Capture live UI or external URLs when needed**:
   - For a running local app or live web page, capture real 1:1 visual surfaces and tokens with `capture_live_page` (using `mockRoutes` + `localStorage` or browser-pushed capture if behind auth, per `design-orchestrator` Section 3.1) or import captured screenshots/SVGs into `assets/media/`.
   - Extract real product copy, exact metrics/numbers, key UI components, color tokens, and brand SVGs.
3. **Gate**: Summarize the **Site / Product Brief** (brand palette hex/oklch values, typefaces, 3–5 hero visual assets/recordings, and one-sentence mood) before writing the script.

---

## Step 2: Materialize Brand Identity (`BRIEF.md` & `assets/brand/`)

- **When the project already has `DESIGN.md` / foundation artifacts**: Do **not** overwrite or replace a mature/locked project `DESIGN.md`. Instead, bind the Motion Artifact to those foundation artifacts (`update_artifact_refs`) and materialize an offline brand snapshot into `assets/brand/` (`brand-tokens.css`, `fonts/*.woff2`, `icons/*.svg`, `logos/*.svg`) via `upsert_motion_artifact` / `manage_motion_media`, recording video-specific creative notes in `BRIEF.md`.
- **When starting from an external URL or empty project**: Write a concise `<100`-line brand reference (`BRIEF.md`, plus project `DESIGN.md` via `upsert_design_system` when bootstrapping a new project) with 6 factual sections: `Overview`, `Colors` (exact HEX/OKLCH + roles), `Typography` (families, weights, scale), `Elevation` (borders, glass, glow, shadows), `Components` (named product UI elements), and `Do's and Don'ts`.

---

## Step 3: Write `SCRIPT.md` (Narrative & Timing Backbone)

Scene durations come from narration and reading rhythm—never arbitrary round guesses:

- **Natural speaking pace**: `~2.3–2.5` words/sec in English (`30s ≈ 70–75 words`); `~3.5–4.2` characters/sec in Chinese (`30s ≈ 105–125 字`). Leave deliberate pauses between beats so visuals can breathe.
- **Narrative arc**: **Hook** (first 3 seconds—a bold contrast, provocative question, or concrete pain point; never open with `"Welcome to..."` or `"隆重介绍..."`) → **Story / Action** (what changes on screen and why it matters) → **Proof** (authentic metrics or workflow payoff) → **CTA** (clear closing action).
- **Spoken vs. visual numbers**: If generating TTS audio, write spoken forms in TTS input (`"nearly two trillion dollars"`, `"A P I"`) while displaying crisp visual figures (`$1.9T`, `API`) on screen.

---

## Step 4: Write `STORYBOARD.md` (Beat-by-Beat Creative Direction & Asset Audit)

Before coding any HTML, map every beat and audit every visual asset in `STORYBOARD.md`:

1. **Asset Audit Table**: Map imported screen recordings, UI screenshots, logos, and icons across beats:
   - Brand logo appears in the opening or closing beat (ideally framing both);
   - At least `50%` of captured hero UI assets/recordings appear in the piece;
   - **Never place more than 2 consecutive text-only beats**—beat 1 must include a visual/UI anchor, not floating text on a flat background.
2. **Per-Beat Specification**:
   - **Concept & VO Cue**: What the viewer feels and hears in this beat.
   - **3 Depth Layers**: Background (`BG`: tinted surface, radial glow, subtle grid/grain), Midground (`MG`: device frame, screen recording, stat cards), Foreground (`FG`: focal callout, cursor highlight, badge).
   - **Level A Element & Choreography Table**: List each independently selectable element (`#s2-title`, `#s2-filter-callout`, `#s2-demo-frame`, `#s2-cta`) with its **unique `id` / `data-hf-id`** and specific motion verb (`SLIDES`, `SCALES`, `DRAWS`, `COUNTS UP`, `KEN BURNS`), ensuring every editable element is planned with its own standalone tween!
   - **Transition Handoff**: Cohesive primary CSS/Shader transition (`60–70%` of cuts) + 1–2 accents for climax/topic shift.

---

## Step 5: Sync Voiceover, Audio Waveforms & Caption Timings

1. **Import or generate audio**: Import user narration/music (or local TTS output) via `manage_motion_media` into `assets/media/` so the artifact gets exact `durationSec` and `assets/waveforms/<audio>.peaks.json`.
2. **Word/Phrase Timestamps**: Import `.srt` / `.vtt` via `manage_motion_media` or write/transcribe word-level `{ text, start, end }` cues into `assets/captions/transcript.json` (cleaning any `♪` or garbled tokens).
3. **Lock real beat durations**: Map each beat's start and end in `STORYBOARD.md` and `index.html` (`data-start` / `data-duration`) directly to the real audio timestamps plus `0.3–0.5s` visual breathing room.

---

## Step 6: Build Per-Scene Sub-Compositions (`compositions/scene-XX-*.html`)

Author `index.html`, `hyperframes.json`, and each `compositions/scene-XX-*.html` following [composition-contract.md](composition-contract.md) and [gsap-and-transitions.md](gsap-and-transitions.md):

1. **Hero-frame static layout first** (`.scene-content` Flexbox + padding, zero CSS `transform` centering, `60px+` headlines / `20px+` body, exact `DESIGN.md` / `assets/brand/brand-tokens.css` colors).
2. **Reference local files by relative path (`../assets/...`)**: Never inline huge base64 images or raw SVGs when files exist in `assets/media/` or `assets/brand/`, and **never** load Google Fonts or CDN scripts—use `@font-face` against `../assets/brand/fonts/*.woff2` (or vibit built-in offline fonts) and `../assets/vendor/*`.
3. **Level A standalone tweens**: Bind each `#id` / `data-hf-id` headline, subtitle, card, callout, logo, and CTA to its own standalone tween (`tl.fromTo("#s2-title", ...)`)—never multi-selector group tweens (`tl.from("#s2-title, #s2-deco", ...)`).
4. **Continuous mid-scene life + clean transitions**: Every screenshot/recording gets subtle motion (3D perspective tilt via GSAP `transformPerspective: 1200`, Ken Burns `1 -> 1.04`, focal zoom to a highlighted button, or counter roll); every `<template>` root carries `data-start="0"` and explicit `data-duration`; no pre-transition exit tweens on non-final scenes.
5. *(Context hygiene tip for 5+ beat videos)*: If delegating individual scenes to subagents, pass **relative file paths** (`../assets/media/...`, `BRIEF.md`, and that beat's `STORYBOARD.md` slice)—never paste raw SVG/image bytes into prompts—and persist cleanly via `upsert_motion_artifact` / `patch_motion_composition`.

---

## Step 7: Validate (`inspect_motion_artifact`) & Deliver in `MotionWorkbench`

1. **Signal progress & write**: Persist all files via `upsert_motion_artifact` (or `patch_motion_composition` when iterating on single scenes).
2. **Run `inspect_motion_artifact`**:
   - Pass `visualSweep: true` with `at: [...]` set to each beat's hero-frame midpoint (`~60–70%` into each beat, e.g. `at: [2.4, 8.2, 14.5, 21.0]`) whenever headless inspection is available.
   - Fix **every** static lint error, **every** Level A Editability Check (`animationsLeftBehind`) coupling warning on editable elements, **every** unintended text/box overflow, broken image path, blank frame, and WCAG AA contrast warning before delivering.
3. **Deliver in vibit (`open_artifact`)**:
   - Call `open_artifact` (`{ projectId, artifactId }`) so **vibit** opens the interactive `MotionWorkbench` directly on the finished project.
   - **Do NOT auto-render MP4/WebM at the end of Step 7** unless the user explicitly asked for an exported video file. Let the user scrub the timeline, tweak copy/timing directly on stage, or leave spatiotemporal notes first.
   - When the user explicitly requests final video export (`render_motion_artifact`) and approves a formal delivery version, offer `manage_motion_media` (`action: "pin_release"`) to seal that render and its frozen source/assets under `releases/<release-id>/`.
