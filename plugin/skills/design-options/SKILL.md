---
name: design-options
description: >-
  Place 2 to 3 genuinely distinct UI, layout, and interaction-feel directions
  side by side on a single Artifact canvas as labeled 1440px (or 390px) frames
  wired with window.aeCanvas and 3-layer Tweaks for live Play comparison, 1:1
  inspection, and honest codebase handoff.
---

# Design Options (Single-Layer Multi-Direction & Interaction-Feel Exploration)

Before committing to a single direction on open-ended requests, place **2 to 3 genuinely different directions side by side inside ONE Artifact** so the user can compare structure, density, visual voice, and **live interaction feel** on a single-layer canvas in Overview `▶ Play` or `1:1 Focus` + `Tweaks`.

## 1. Diverge Meaningfully in Layout & Cause-and-Effect Interaction Feel

Each option must differ in **information architecture, layout topology, or interaction choreography** (and when a Design System is explicitly opted in or already bound in `meta.refs`, honor its tokens including `DesignSystemTokens.motion` — never auto-read or prompt for a Design System by default):

- **Option A — Editorial / Focused**: Generous whitespace, clear 1–2 column reading hierarchy, progressive disclosure with crisp `~160ms` trigger-anchored popovers and quiet, distraction-free transitions.
- **Option B — Compact Power-User / Workbench**: High information density, split-pane navigation, inline filterable tables/grids with **trajectory-preserving layout reflow** (e.g. filtering 9 cards to 3 or closing tabs with neighbor refill) so users can judge spatial continuity directly.
- **Option C — Asymmetric / Spatial**: Bold typographic anchor paired with a sticky scroll-linked inspector (`aeCanvas.observeScrollProgress`) or `~220ms` detail sheet/drawer choreography.

- **Compare interaction feel when the brief centers on behavior**: Even when two options share a domain layout, they can contrast genuinely different cause-and-effect motion models—for example, **instant state switch with crisp `140ms` micro-feedback** vs. **spatial FLIP trajectory preservation (`data-ae-lib="motion"`)**—so the designer can test both hands-on in `▶ Play`, hit `↻ Replay`, and tune speed/bounce/intensity live in `TweaksPanel` without regenerating the page.
- **Anti-Motion-Slop**: Design cause-and-effect transitions (menus from trigger `transform-origin`, honest same-metric chart transitions, interruption-safe drawers); never pad options with robotic "every card staggers up + every number rolls from 0" boilerplate, and never morph charts continuously across incompatible statistical metrics.

## 2. Frame Markup, `window.aeCanvas` & Live Tweaks Rules

Place each option inside `<body>` as a `<section data-ae-frame>` element—the studio canvas runtime lays them out horizontally with clear text headings above each frame, and Overview `▶ Play` gives overflowing frames native vertical scrolling (`[data-ae-scroll-host="1"]`):

```html
<section
  data-ae-frame="option-a-direct"
  data-title="Option A · Crisp Direct Switch"
  data-note="Editorial grid with 160ms trigger-origin menus and instant crossfade filter"
  data-width="1440"
>
  <!-- Fluid responsive page layout; wire [data-ae-enter] & aeCanvas.onReplay('option-a-direct', ...) -->
</section>

<section
  data-ae-frame="option-b-trajectory"
  data-title="Option B · Spatial Trajectory Filter"
  data-note="Dense asset workbench preserving card trajectories on 9-to-3 filter"
  data-width="1440"
>
  <!-- Fluid responsive page layout -->
</section>
```

- **Standard widths & fluid internals (no visible resolutions)**: Use `data-width="1440"` for desktop web pages (or `data-width="390"` for mobile views) on `<section data-ae-frame>`, while keeping inner page containers fluid (`width: 100%; min-height: 100%`) so `Open full window -> Fill` stretches cleanly across wide screens and `Fit` preserves the nominal viewport proportion. **Never put pixel resolutions (`1440px`, `1440×900`) in `data-title`, `data-note`, or UI copy.** Use comfortable `14px–15px` desktop typography and natural full page height.
- **Single-layer discipline**: Never draw simulated studio toolbars, nested frames, or fake window chrome inside a page unless the user literally asked to design an IDE/studio tool.
- **Wire `window.aeCanvas` & 3-Layer `/*EDITMODE-BEGIN*/` Tweaks**: Author every option strictly using **`frontend-prototype`** standards:
  - Check `window.aeCanvas?.isStaticOutput()` so thumbnails and PNG/PDF exports render complete final numbers, charts, and representative shader frames (`registerPendingTask` / `readyAfter` for async draws);
  - Scope `window.aeCanvas?.onReplay('option-a-direct', ...)` and `[data-ae-enter]` per frame so `↻ Replay` replays that frame's entrance without clearing active filter selections, inputs, or `tweakState`;
  - Use `window.aeCanvas?.getScrollHost(frameEl)` / `observeScrollProgress` for sticky/scroll behaviors and `onActiveChange` to pause background loops offscreen;
  - Expose shared or comparative motion/material parameters (e.g. `menuDurationMs`, `filterSpringBounce`, `shaderSpeed`) in `/*EDITMODE-BEGIN*/.../*EDITMODE-END*/` (with optional `schema` on `__edit_mode_available`) and persist via **`upsert_artifact`**.

## 3. Iterative Refinement & 3-Layer Tweaks Preservation

When the user responds in the current iteration with feedback on an option or wants follow-up variations (for example, refining Option B into B1, B2, and B3), reuse that active `artifactId` rather than creating duplicate v2/v3 canvases (while never silently appending to an unrelated or unopened historical/imported canvas from a different task):

1. Call `get_artifact` on the current `artifactId` first to read the latest HTML, `meta.locked`, `locks` (`frames`, `elements`), `styleOverrides` (user manual element edits), 3-layer `tweakState` (`designDefaults`, `userOverrides`, `effectiveValues`), and `vendorLibs` status metadata. Respect any locked frames/elements and preserve both `styleOverrides` and user-tuned `tweakState.userOverrides` (`preserveEditModeTweaks: true` by default) unless explicitly asked to change or reset them.
2. Call `set_canvas_activity` (`{ projectId, artifactId, frameId?, phase: "working", message }`), then prefer `patch_artifact_frame` to update a single unlocked `<section data-ae-frame>` or append a new variation frame (`createIfMissing: true`) without touching locked/untouched sibling frames; or use `upsert_artifact` when revising multiple unlocked frames together.
3. Persist via `patch_artifact_frame` or `upsert_artifact` using the **same `artifactId`**.

## 4. Present Comparison & Honest Codebase Handoff

Call `open_artifact` (`{ projectId, artifactId }`) so the Electron desktop canvas opens this Artifact if it isn't active yet, optionally call `open_studio_pane`, and give a concise 3-bullet comparison highlighting the layout and interaction-feel trade-offs of each option (noting which Tweaks sliders or `▶ Play` actions to try).

When the user selects a winning option to bring back into a linked repository, inspect `workspaceMotionProfile` from `get_project_state` first: explore boldly on canvas, then implement standard transitions (`~160ms` trigger-origin menus, `~220ms` drawers, button/switch feedback, user-tuned `tweakState.effectiveValues` durations) with existing project CSS/Tailwind (`0` new dependencies) when `motion`/`gsap` is absent, and explicitly present dependency trade-offs (View Transitions / pure FLIP vs. opt-in `motion`) for complex cross-container card reflow—never silently drop the interaction into a static screen or sneak dependencies into `package.json`.
