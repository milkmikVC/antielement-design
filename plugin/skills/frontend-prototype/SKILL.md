---
name: frontend-prototype
description: >-
  Author self-contained, high-craft single-layer HTML Artifacts at full 1440px /
  390px web resolution with cause-and-effect interactive motion, decoupled
  window.aeCanvas lifecycle, on-demand offline vendor libs, 3-layer
  /*EDITMODE-BEGIN*/ tweaks, data-dc-id anchors, and honest codebase handoff.
---

# Frontend Prototype

Build production-craft interactive HTML Artifacts that run cleanly inside a strict `sandbox="allow-scripts"` iframe across all four studio contexts (`overview-edit`, `playing`, `static-output`, and `standalone`).

## 1. Frame Structure & Resolution Discipline

- **Always wrap each page/screen in `<section data-ae-frame="..." data-title="..." data-note="..." data-width="1440">`** (use `data-width="390"` for mobile screens). Even for a single page, include `data-ae-frame` with a clear `data-title` and `data-note` so the canvas labels it cleanly and supports instant inspection.
- **Responsive-first artboard authoring & clean labels**: Make inner page wrappers fluid (`width: 100%; min-height: 100%`) rather than hardcoding fixed `width: 1440px; height: 900px;`. On the Canvas and in `Open full window -> Fit`, `data-width="1440"` defines the nominal viewport width; in `Open full window -> Fill`, fluid wrappers expand edge-to-edge across the full window. **Never display pixel resolutions (e.g. `1440px`, `1440×900`, `1728×1080`) in visible `data-title`, `data-note`, or page labels**—keep `data-width` / `data-height` strictly as hidden nominal viewport attributes. Use comfortable desktop typography (`14px–15px` body copy, `34px–36px` controls, `18px–24px` headings).
- **Scope CSS to `[data-ae-frame]` / class selectors**: Avoid styling `body { display: flex; overflow: hidden; }` directly because the studio canvas stage mounts all `[data-ae-frame]` sections inside `#ae-canvas-stage`. Style the frame container (e.g., `[data-ae-frame="main"] { background: ...; }`) and let it expand to its full natural height. Never set `overflow: hidden` on ancestors of `position: sticky` elements, and size full-screen sticky sections with `var(--ae-viewport-h, 100vh)`.
- **Project icons**: In `upsert_artifact` use empty `<span data-ae-icon="lucide:calendar"></span>` or `<i data-ae-icon="heroicons:bell-solid"></i>` slots for offline icons. Style the wrapper with font size, color and optional `--icon-accent`. Keep existing generated markup when iterating. Use `custom-icons` for edits, new concepts and selected replacements.
- **Self-contained offline execution**: Inline all authored CSS and JS in the HTML document. Never rely on external `<script src="https://...">` CDNs or external CSS files—strict iframe CSP blocks external network scripts/styles. For motion and dynamic materials, use the studio's decoupled `window.aeCanvas` bridge and optional `<script data-ae-lib="..."></script>` offline libraries (Section 3).
- **Workspace Tailwind Compilation (for linked codebases)**: When the project manifest sets `workspacePath` pointing to a Tailwind CSS (v3/v4) codebase, you may author markup directly with the project's real Tailwind utility classes and `@theme` / CSS variable tokens—the Local Daemon automatically compiles used Tailwind classes against the workspace's CSS entry on write and statically inlines `<style id="ae-workspace-tailwind" data-ae-tailwind="1">`. When redesigning part of an existing live page, prefer `capture_live_page` + `inspect_artifact_outline` + `patch_artifact_element` over hand-copying the entire existing page.
- **Built-in curated fonts ready out-of-the-box**: Reference any of the 12 built-in EN/ZH font families directly in CSS `font-family` without adding `<link>` tags or calling `inject_fonts`:
  - English (offline): `Google Sans`, `Inter`, `Plus Jakarta Sans`, `Space Grotesk`, `Playfair Display`, `Instrument Serif`, `JetBrains Mono`
  - Chinese (auto on-demand sliced CDN): `MiSans`, `Noto Sans SC`, `Noto Serif SC`, `LXGW WenKai`, `Smiley Sans Oblique`

## 2. Visual & Cause-and-Effect Motion Craft (Anti-Slop Discipline)

- **Commit to an intentional aesthetic**: When a Design System is explicitly opted in or already bound in `meta.refs`, honor its tokens (`oklch()` / hex, font voice, spacing scale, and `DesignSystemTokens.motion`); otherwise craft a cohesive, self-contained palette, typography, spacing, and timing scale tailored to the brief without auto-reading project `DESIGN.md`. Never default to generic Tailwind indigo buttons, glowing purple SaaS gradients, decorative emoji cards, or symmetric 3-column feature card walls.
- **Design cause and effect into interactive controls by default**: Motion must help people understand what changed and why. Even when the user does not explicitly say "add animation", interactive UI controls should carry crisp, proportional feedback—while static posters, print layouts, reference snapshots, and explicitly static designs stay quiet:
  - **Tools, workspaces & dashboards**: Popovers and menus expand (`~160ms`) from near their trigger (`transform-origin` anchored to the entry button); drawers and side sheets open/close (`~220ms`); switches and segmented controls transition state (`~140ms`); filtering a grid (e.g. 9 cards down to 3) preserves surviving cards' spatial trajectories so the user immediately sees which items remained; closing a tab lets neighboring tabs smoothly refill the gap; switching charts across the **same statistical metric/unit** animates the changed series/bars, whereas switching across **incompatible statistical metrics/units** must swap cleanly—**never** use continuous SVG/bar morphing to imply a false numerical relationship across different metrics.
  - **Mobile prototypes**: Press feedback, swipe/drag tracking, and bottom sheets follow finger momentum; mid-gesture release or sudden directional reversal must continue naturally from the current interpolated position rather than snapping to `0` or locking input.
  - **Marketing & product showcases**: Use layered entrance choreography, scroll-linked storytelling (`aeCanvas.observeScrollProgress`), and dynamic materials (flowing gradients, dot matrices, grain, 3D) only where they direct focus to a concrete creative idea.
- **Anti-Motion-Slop Guardrails**:
  - **Forbid robotic stagger-everything templates**: Never make every card stagger up identically from `translateY(24px)` and never make every number on a screen roll up from `0` on load—that immediately creates a repetitive template feel.
  - Always respect `window.aeCanvas?.prefersReducedMotion()` (and `@media (prefers-reduced-motion: reduce)`), keeping essential state feedback while skipping large spatial sweeps.

## 3. Four Motion Contexts, Decoupled `window.aeCanvas` & On-Demand Offline Libraries

Every HTML canvas runs across four host contexts (`AeMotionContext`):
1. `overview-edit`: Default multi-frame overview & single-frame edit surface (stable selection/commenting; initial entrance may preview once after reveal, while offscreen frames and active pan/zoom pause background loops).
2. `playing`: Canvas `▶ Play` (both Overview and Single-page views support native vertical scrolling via `[data-ae-scroll-host="1"]`) and `FullWindowView`, with state-preserving `↻ Replay`.
3. `static-output`: Home cover thumbnails, PNG, PDF, and clipboard captures (`data-ae-context="static-output"` and `window.__AE_STATIC_OUTPUT__ = true` are injected before the first `<script>`).
4. `standalone`: Opening `index.html` directly from disk or exported HTML/ZIP outside vibit.

### 3.1 Decoupled `window.aeCanvas` Bridge (Works With Pure CSS + Vanilla JS)

Whenever your HTML references `aeCanvas`, `data-ae-enter`, `data-ae-reveal`, or any `data-ae-lib`, the Daemon independently persists `_vendor/ae-canvas.js` (and inlines it on single-file HTML export) even if zero third-party animation libraries are used. Plain static pages that reference none of these get zero `_vendor/` files.

Use `window.aeCanvas` for context-aware authoring:
- **Static output readiness (`isStaticOutput`, `registerPendingTask`, `readyAfter`)**:
  - Check `const isStatic = Boolean(window.aeCanvas?.isStaticOutput());` at initialization. When `isStatic` is true, render the complete readable state immediately: populate counters with their final target number (e.g. `88`, never `0`), render charts at full values, keep below-the-fold `[data-ae-reveal]` sections visible, render dynamic shaders/canvases at a representative single frame without starting an infinite `rAF` loop, and keep closed modals/menus hidden.
  - If static rendering needs async work (e.g. WebGL shader frame or async canvas draw), call `const done = window.aeCanvas.registerPendingTask('chart'); ... done();` or `window.aeCanvas.readyAfter(drawPromise)` so the exporter's bounded wait (`__aeWaitStaticReady`) captures the finished frame.
- **Declarative entrance & state-preserving `↻ Replay` (`[data-ae-enter]`, `onEntranceReady`, `onReplay`, `replayCss`)**:
  - Add `data-ae-enter` to pure CSS `@keyframes` entrance elements (and optional `data-ae-poster-time="420"` in ms on infinite CSS loops if a specific poster timestamp is preferred over the default `35%` cycle frame).
  - Use `window.aeCanvas?.onEntranceReady(frameEl, () => { ... })` to trigger JS/Motion/GSAP entrance choreography once the frame's loading mask reveals (`data-loaded="1"`; automatically skipped in `static-output`).
  - Register `window.aeCanvas?.onReplay(frameEl, ({ frameId, preserveState }) => { window.aeCanvas?.replayCss(frameEl); /* replay JS counters / Motion / GSAP entrance */ })`. Calling `onReplay` marks `data-ae-replay-managed="1"` so clicking `↻ Replay` resets scroll to top and replays entrance choreography **without** reloading the iframe, clearing `<input>` / filter selections / `tweakState`, or accidentally re-triggering button hover / open menu `CSSTransition`s.
- **Zoom-safe scroll host & active loop energy saving (`getScrollHost`, `observeScrollProgress`, `onActiveChange`)**:
  - Use `window.aeCanvas?.getScrollHost(frameEl)` and `window.aeCanvas?.observeScrollProgress(sectionEl, ({ progress, stickyProgress, enterProgress, inView }) => { ... })` instead of hardcoding `window.scrollY` or `getBoundingClientRect()` (which breaks in Overview `▶ Play`, Single `▶ Play`, and `Fit` zoom).
  - Wrap continuous `requestAnimationFrame` / WebGL / Three.js loops in `window.aeCanvas?.onActiveChange(frameEl, (active) => { ... })` so loops pause automatically when offscreen, during canvas pan/zoom in `overview-edit`, or in `static-output`.

### 3.2 On-Demand Offline Motion & Dynamic Material Libraries (`data-ae-lib`)

Simple hover, focus, menu (`~160ms`), and drawer (`~220ms`) transitions should use clean CSS directly. Reach for mature offline libraries when designing spring physics, interruptible gestures, FLIP layout reflow, multi-step timelines, or dynamic shader/3D materials by placing `<script data-ae-lib="..."></script>` in `<head>` (only declare libraries the prototype actually uses):

- **Tier 1 — Bundled Offline (zero download, works immediately)**:
  - `<script data-ae-lib="motion"></script>` → `window.Motion` (`MIT` — `animate`, `spring`, `stagger`, interruptible gestures, and FLIP layout transitions).
  - `<script data-ae-lib="gsap"></script>` → `window.gsap` (`GSAP Standard No-Charge License` — multi-stage timelines and coordinated choreography).
  - `<script data-ae-lib="paper-shaders"></script>` → `window.PaperShaders` (`Apache-2.0` — `@paper-design/shaders` WebGL dynamic materials; expose meaningful parameters like speed, amplitude, and colors to Tweaks).
- **Tier 2 — On-Demand Click-to-Download (`SHA-256` verified cache)**:
  - `<script data-ae-lib="three"></script>` → `window.THREE` (`MIT`, `~660 KB`). vibit never silently downloads Tier 2 libraries; if not yet cached, Desktop shows a 1-click install banner (`MissingVendorLibBanner`) and hot-reloads on completion. Always guard `if (window.THREE)` with a clean CSS/SVG fallback so the artboard remains usable before installation.

## 4. Mandatory 3-Layer `EDITMODE` Tweaks + Motion Schema Protocol

Every Artifact exposing visual, motion, or shader parameters **must** embed a valid JSON object inside `/*EDITMODE-BEGIN*/.../*EDITMODE-END*/` and register the `message` listener **before** posting `__edit_mode_available`. Expose meaningful feel parameters (durations, spring bounce, transition mode, shader speed/amplitude/colors) alongside visual tokens, and pass an optional `schema` map on `__edit_mode_available` so Desktop `TweaksPanel` renders grouped sliders, units (`ms`), switches, and selects:

```html
<script>
  const TWEAK_DEFAULTS = /*EDITMODE-BEGIN*/{
    "accentColor": "#d97757",
    "radius": 10,
    "menuDurationMs": 160,
    "drawerDurationMs": 220,
    "filterMode": "trajectory",
    "shaderSpeed": 0.55
  }/*EDITMODE-END*/;

  const TWEAK_SCHEMA = {
    accentColor: { kind: 'color', label: 'Accent', group: 'Visual' },
    radius: { kind: 'range', label: 'Corner Radius', group: 'Visual', min: 0, max: 24, step: 1, unit: 'px' },
    menuDurationMs: { kind: 'range', label: 'Menu Expand', group: 'Motion', min: 80, max: 360, step: 10, unit: 'ms' },
    drawerDurationMs: { kind: 'range', label: 'Drawer Slide', group: 'Motion', min: 120, max: 420, step: 10, unit: 'ms' },
    filterMode: {
      kind: 'select',
      label: 'Filter Feel',
      group: 'Motion',
      options: [
        { label: 'Trajectory FLIP', value: 'trajectory' },
        { label: 'Instant Crossfade', value: 'instant' }
      ]
    },
    shaderSpeed: { kind: 'range', label: 'Material Speed', group: 'Material', min: 0, max: 2, step: 0.05 }
  };

  const tweakState = Object.assign({}, TWEAK_DEFAULTS);

  function applyTweaks() {
    const root = document.documentElement;
    root.style.setProperty('--accent', String(tweakState.accentColor || '#d97757'));
    root.style.setProperty('--radius', `${Number(tweakState.radius ?? 10)}px`);
    root.style.setProperty('--menu-dur', `${Number(tweakState.menuDurationMs ?? 160)}ms`);
    root.style.setProperty('--drawer-dur', `${Number(tweakState.drawerDurationMs ?? 220)}ms`);
  }

  // 1. Register listener BEFORE announcing availability
  window.addEventListener('message', (event) => {
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === '__activate_edit_mode' || msg.type === '__deactivate_edit_mode') {
      // Optional in-frame HUD
    }
  });

  // 2. React immediately when the Electron Tweaks drawer pushes deltas
  window.addEventListener('antielement:tweaks', (event) => {
    Object.assign(tweakState, event.detail || {});
    applyTweaks();
  });

  // 3. Notify host that Tweaks & optional schema are ready
  window.parent.postMessage({ type: '__edit_mode_available', schema: TWEAK_SCHEMA }, '*');
  applyTweaks();
</script>
```

- **3-Layer Tweaks Truth (`designDefaults` + `userOverrides` → `effectiveValues`)**: On disk, `tweaks.json` stores `designDefaults` and `userOverrides` separately while `/*EDITMODE-BEGIN*/` holds `effectiveValues` so standalone HTML runs with the user's tuned values directly. When iterating (`get_artifact`), inspect `tweakState`: keep `preserveEditModeTweaks: true` (default on `upsert_artifact`) so user-tuned values survive while untouched `designDefaults` update freely; pass `explicitDesignDefaults` if changing a design default beneath an active `userOverride`; only pass `preserveEditModeTweaks: false` (or `patch_artifact_editmode` `{ op: "reset" | "reset-all" }`) when the user explicitly asks to reset their manual Tweaks.

## 5. Mandatory `data-dc-id` Anchors, Iteration Safety & Honest Codebase Handoff

- Place stable kebab-case `data-dc-id` attributes on major regions and interactive controls (e.g., `data-dc-id="top-nav"`, `data-dc-id="new-asset-menu"`, `data-dc-id="asset-card-grid"`).
- Follow **design-orchestrator §3.1**. For a new multi-region canvas, save a styled first region and open it immediately. Populate named regions progressively with `patch_artifact_element` using one fresh `editGroupId` and chain `expectedUpdatedAt` from each save. Keep each intermediate HTML runnable.
- Keep editable UI in source, including dynamic content in named `<template data-dc-id="…">` blocks. Group associated styles and scripts by region with `data-ae-owner` and use event delegation. Avoid initializing a screen by overwriting a whole editable frame.
- For a continuation, keep the active `artifactId`, call `inspect_artifact_outline` first and preserve locks, refs, `styleOverrides`, `tweakState.userOverrides` and IDs. For plain text, styles and copies, batch related changes with `update_canvas_elements`. Include `verify` on the final local edit for live styles or a requested component screenshot. Reuse its result. Use `inspect_canvas_view` for outstanding checks. For generated content or shared CSS, find a unique fragment with `sourceQuery` and use `patch_artifact_source`. On older prototypes a later renderer may overwrite an earlier one. Confirm that the fragment belongs to the visible component and verify it after reopening. A unique string can still be dead code. Call `set_canvas_activity` before authoring and `open_artifact` after saving.
- **Honest Codebase Handoff Contract (`workspaceMotionProfile`)**:
  - When implementing a screen with vibit icons in project code, follow **`custom-icons` §5** for the approved artwork and local imports.
  - Before translating an approved canvas prototype into linked project source files, inspect `workspaceMotionProfile` from `get_project_state` (and any bound `DesignSystemTokens.motion`):
    1. **When the target repo lacks `motion` / `framer-motion` / `gsap` (`recommendedHandoffMode: "css-only"`)**: implement standard transitions—button press feedback, menus expanding (`~160ms` or user-tuned `tweakState.effectiveValues`) from trigger `transform-origin`, drawers (`~220ms`), fades, and clean mid-transition interruption recovery—directly with the repository's existing CSS / Tailwind (`0` new dependencies added to `package.json`).
    2. **For complex cross-container layout reflow (e.g. filtering 9 cards down to 3 while preserving spatial trajectories)**: explicitly present the implementation trade-off (native View Transitions API / compact vanilla FLIP with `0` dependencies vs. installing `motion` with user approval), implement the chosen working behavior cleanly, **never** silently hand off a lifeless static page, and **never** sneak unapproved animation dependencies into `package.json`.
