---
name: frontend-prototype
description: >-
  Author self-contained, high-craft single-layer HTML Artifacts at full 1440px /
  390px web resolution with anti-slop discipline, /*EDITMODE-BEGIN*/ tweaks,
  postMessage handshake, and data-dc-id comment anchors.
---

# Frontend Prototype

Build production-craft interactive HTML Artifacts that run cleanly inside a strict `sandbox="allow-scripts"` iframe on the studio's single-layer canvas.

## 1. Frame Structure & Resolution Discipline

- **Always wrap each page/screen in `<section data-ae-frame="..." data-title="..." data-note="..." data-width="1440">`** (use `data-width="390"` for mobile screens). Even for a single page, include `data-ae-frame` with a clear `data-title` and `data-note` so the canvas labels it cleanly and supports instant inspection.
- **Responsive-first artboard authoring & clean labels**: Make inner page wrappers fluid (`width: 100%; min-height: 100%`) rather than hardcoding fixed `width: 1440px; height: 900px;`. On the Canvas and in `Open full window -> Fit`, `data-width="1440"` defines the nominal viewport width; in `Open full window -> Fill`, fluid wrappers expand edge-to-edge across the full window like Claude Design. **Never display pixel resolutions (e.g. `1440px`, `1440×900`, `1728×1080`) in visible `data-title`, `data-note`, or page labels**—keep `data-width` / `data-height` strictly as hidden nominal viewport attributes. Use comfortable desktop typography (`14px–15px` body copy, `34px–36px` controls, `18px–24px` headings).
- **Scope CSS to `[data-ae-frame]` / class selectors**: Avoid styling `body { display: flex; overflow: hidden; }` directly because the studio canvas stage mounts all `[data-ae-frame]` sections inside `#ae-canvas-stage`. Style the frame container (e.g., `[data-ae-frame="main"] { background: ...; }`) and let it expand to its full natural height.
- **Project icons**: In `upsert_artifact` use empty `<span data-ae-icon="lucide:calendar"></span>` or `<i data-ae-icon="heroicons:bell-solid"></i>` slots for offline icons. Style the wrapper with font size, color and optional `--icon-accent`. Keep existing generated markup when iterating. Use `custom-icons` for edits, new concepts and selected replacements.
- **Self-contained only**: Inline all CSS and JS in a single HTML document. Never rely on external `<script src>` CDNs or external CSS files—strict iframe CSP blocks external network scripts/styles. Inline SVG icons are welcome.
- **Workspace Tailwind Compilation (for linked codebases)**: When the project manifest sets `workspacePath` pointing to a Tailwind CSS (v3/v4) codebase, you may author markup directly with the project's real Tailwind utility classes and `@theme` / CSS variable tokens—the Local Daemon automatically compiles used Tailwind classes against the workspace's CSS entry on write and statically inlines `<style id="ae-workspace-tailwind" data-ae-tailwind="1">` so the Artifact stays 100% offline self-contained. When redesigning part of an existing live page, prefer `capture_live_page` + `inspect_artifact_outline` + `patch_artifact_element` over hand-copying the entire existing page.
- **Built-in curated fonts ready out-of-the-box**: Reference any of the 12 built-in EN/ZH font families directly in CSS `font-family` without adding `<link>` tags or calling `inject_fonts` (vibit loads them automatically for canvas, full-window preview, thumbnails, and exports):
  - English (offline): `Google Sans`, `Inter`, `Plus Jakarta Sans`, `Space Grotesk`, `Playfair Display`, `Instrument Serif`, `JetBrains Mono`
  - Chinese (auto on-demand sliced CDN): `MiSans`, `Noto Sans SC`, `Noto Serif SC`, `LXGW WenKai`, `Smiley Sans Oblique`

## 2. Anti-Slop Craft

- **Commit to an intentional aesthetic**: When a Design System is explicitly opted in or already bound in `meta.refs`, honor its tokens (`oklch()` / hex, font voice, spacing scale); otherwise craft a cohesive, self-contained palette, typography, and spacing scale tailored to the brief without auto-reading project `DESIGN.md`. Never default to generic Tailwind indigo buttons, glowing purple SaaS gradients, decorative emoji cards, or symmetric 3-column feature card walls.
- **Real content & realistic states**: Use domain-authentic copy, plausible data, and interactive states (tabs, filters, modals, hover/focus states, empty/error states where relevant).

## 3. Mandatory `EDITMODE` + `postMessage` Protocol

Every Artifact exposing visual parameters **must** embed a valid JSON object inside `/*EDITMODE-BEGIN*/.../*EDITMODE-END*/` and register the `message` listener **before** posting `__edit_mode_available`:

```html
<script>
  const TWEAK_DEFAULTS = /*EDITMODE-BEGIN*/{
    "accentColor": "#d97757",
    "radius": 10,
    "density": 1,
    "dark": false
  }/*EDITMODE-END*/;

  const tweakState = Object.assign({}, TWEAK_DEFAULTS);

  function applyTweaks() {
    const root = document.documentElement;
    root.style.setProperty('--accent', String(tweakState.accentColor || '#d97757'));
    root.style.setProperty('--radius', `${Number(tweakState.radius ?? 10)}px`);
    root.style.setProperty('--density', String(tweakState.density ?? 1));
    root.setAttribute('data-dark', tweakState.dark ? 'true' : 'false');
  }

  // 1. Register listener BEFORE announcing availability
  window.addEventListener('message', (event) => {
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === '__activate_edit_mode') {
      // Optional in-frame HUD
    } else if (msg.type === '__deactivate_edit_mode') {
      // Optional in-frame HUD
    }
  });

  // 2. React immediately when the Electron Tweaks drawer pushes deltas
  window.addEventListener('antielement:tweaks', (event) => {
    Object.assign(tweakState, event.detail || {});
    applyTweaks();
  });

  // 3. Notify host that Tweaks are ready
  window.parent.postMessage({ type: '__edit_mode_available' }, '*');
  applyTweaks();
</script>
```

## 4. Mandatory `data-dc-id` Anchors & Iteration Safety

- Place stable kebab-case `data-dc-id` attributes on major regions and interactive controls (e.g., `data-dc-id="top-nav"`, `data-dc-id="hero-cta"`, `data-dc-id="pricing-tier-pro"`).
- When continuing an active design in the same iteration (revising a frame, branching option variants, or resolving comments on the currently open/named canvas), **reuse that `artifactId`**: call `get_artifact` first to inspect `meta.locked`, `locks.frames`, `locks.elements`, `styleOverrides` (manual property edits made by the user in Electron), and existing `TWEAK_DEFAULTS` inside `/*EDITMODE-BEGIN*/.../*EDITMODE-END*/`. Respect and preserve the user's manual `styleOverrides` (`<style id="ae-style-overrides" data-ae-overrides="1">`) and `data-dc-id` anchors unless explicitly asked to change/reset those properties. Never modify locked artifacts, locked frames, or locked elements (ask the user to unlock them in **vibit** if edits are needed). Prefer `patch_artifact_frame` when editing a single frame or appending a new frame (`createIfMissing: true`) so locked/untouched sibling frames stay intact, or use `upsert_artifact` when updating multiple frames. Conversely, when starting a fresh screen/stage in a new conversation and existing canvases are unopened historical/imported collections, follow `design-orchestrator`'s Artifact Ownership policy (create a new `artifactId` or confirm briefly instead of silently modifying an old canvas).
- Before authoring or revising HTML, call `set_canvas_activity` (`{ projectId, artifactId, frameId?, phase: "working", message }`) so the desktop canvas shows a live working indicator while you design.
- After `upsert_artifact` or `patch_artifact_frame`, call `open_artifact` (`{ projectId, artifactId }`, plus optional `frameId`) as the final step so the desktop app opens directly on the updated canvas if the user isn't already viewing it (and leaves canvas state untouched if already viewing it).
