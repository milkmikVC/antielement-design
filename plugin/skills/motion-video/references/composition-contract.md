# HyperFrames Composition & Deterministic Timeline Contract

Every `kind: "motion"` artifact in **vibit** is a real HTML/CSS/JS HyperFrames project on disk. Because frames are captured non-linearly across headless worker threads and scrubbed interactively in `MotionWorkbench`, **every rule in this file is load-bearing**—violating any of them causes blank renders, desynced audio, frozen loops, or broken timeline dragging.

---

## 1. Root vs. Sub-Composition Markup Structure

### Root Composition (`index.html`)

**Standalone root files (`index.html`) MUST NOT wrap their composition in `<template>`**—putting `<template>` in `index.html` hides all DOM nodes from the browser and produces a blank canvas. Place the root `<div data-composition-id="root">` directly inside `<body>`:

```html
<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <title>vibit Asset Filtering Launch</title>
    <link rel="stylesheet" href="assets/brand/brand-tokens.css" />
    <style>
      html, body {
        margin: 0;
        padding: 0;
        width: 100%;
        height: 100%;
        overflow: hidden;
        background: var(--brand-surface, #0c0d10);
      }
      [data-composition-id="root"] {
        position: relative;
        width: 1920px;
        height: 1080px;
        overflow: hidden;
        background: var(--brand-surface, #0c0d10);
        color: var(--brand-fg, #f5f6f8);
        font-family: var(--brand-font-sans, "Plus Jakarta Sans", "MiSans", sans-serif);
      }
    </style>
  </head>
  <body>
    <div
      id="root"
      data-hf-id="root"
      data-composition-id="root"
      data-start="0"
      data-duration="18"
      data-width="1920"
      data-height="1080"
    >
      <!-- Audio tracks: always separate <audio> clips -->
      <audio
        id="vo-main"
        data-hf-id="vo-main"
        src="assets/media/vo-main-4c19e2.wav"
        data-start="0"
        data-duration="18"
        data-track-index="0"
        data-volume="1"
      ></audio>

      <!-- Scene sub-compositions -->
      <div
        id="clip-scene-01"
        data-hf-id="clip-scene-01"
        data-composition-id="scene-01-hook"
        data-composition-src="compositions/scene-01-hook.html"
        data-start="0"
        data-duration="6"
        data-track-index="1"
        data-width="1920"
        data-height="1080"
      ></div>

      <div
        id="clip-scene-02"
        data-hf-id="clip-scene-02"
        data-composition-id="scene-02-demo"
        data-composition-src="compositions/scene-02-demo.html"
        data-start="6"
        data-duration="12"
        data-track-index="1"
        data-width="1920"
        data-height="1080"
      ></div>

      <!-- Optional parallel captions sub-composition -->
      <div
        id="clip-captions"
        data-hf-id="clip-captions"
        data-composition-id="captions-overlay"
        data-composition-src="compositions/captions-overlay.html"
        data-start="0"
        data-duration="18"
        data-track-index="2"
        data-width="1920"
        data-height="1080"
        style="z-index: 50; pointer-events: none;"
      ></div>

      <script src="assets/vendor/gsap.min.js"></script>
      <script>
        window.__timelines = window.__timelines || {};
        const tl = gsap.timeline({ paused: true });
        // Root-level transition tweens (if orchestrating scene containers) go here.
        // Framework auto-nests sub-composition timelines — NEVER manually tl.add() them!
        window.__timelines["root"] = tl;
      </script>
    </div>
  </body>
</html>
```

### Sub-Compositions (`compositions/*.html`)

Every external sub-composition loaded via `data-composition-src` **MUST** wrap its root `<div data-composition-id="...">` inside a `<template>`, declare `data-start="0"` and explicit `data-duration="<beat_seconds>"`, scope all CSS to `[data-composition-id="<id>"]`, and reference project assets via `../assets/...` (offline local files only—never remote CDNs):

```html
<template id="scene-01-hook-template">
  <div
    id="scene-01-root"
    data-hf-id="scene-01-root"
    data-composition-id="scene-01-hook"
    data-start="0"
    data-duration="6"
    data-width="1920"
    data-height="1080"
  >
    <div class="scene-bg" data-layout-ignore>
      <div id="s1-glow" data-hf-id="s1-glow" class="radial-glow"></div>
    </div>

    <div class="scene-content">
      <span id="s1-eyebrow" data-hf-id="s1-eyebrow" class="eyebrow">ASSET LIBRARY 2.0</span>
      <h1 id="s1-title" data-hf-id="s1-title" class="title">三秒筛出核心资产</h1>
      <p id="s1-subtitle" data-hf-id="s1-subtitle" class="subtitle">
        同一套设计系统，从交互画布直达成片交付。
      </p>
    </div>

    <style>
      [data-composition-id="scene-01-hook"] {
        position: relative;
        width: 100%;
        height: 100%;
        overflow: hidden;
        background: var(--brand-surface, #0c0d10);
      }
      [data-composition-id="scene-01-hook"] .scene-bg {
        position: absolute;
        inset: 0;
        pointer-events: none;
        z-index: 0;
      }
      [data-composition-id="scene-01-hook"] .scene-content {
        position: relative;
        z-index: 1;
        display: flex;
        flex-direction: column;
        justify-content: center;
        align-items: flex-start;
        width: 100%;
        height: 100%;
        padding: 120px 160px;
        gap: 24px;
        box-sizing: border-box;
      }
      [data-composition-id="scene-01-hook"] .eyebrow {
        font-size: 20px;
        font-weight: 600;
        letter-spacing: 0.14em;
        color: var(--brand-accent, #e07a5f);
      }
      [data-composition-id="scene-01-hook"] .title {
        margin: 0;
        max-width: 1280px;
        font-size: 104px;
        font-weight: 800;
        line-height: 1.06;
        letter-spacing: -0.03em;
      }
      [data-composition-id="scene-01-hook"] .subtitle {
        margin: 0;
        max-width: 960px;
        font-size: 36px;
        font-weight: 350;
        line-height: 1.4;
        color: rgba(245, 246, 248, 0.78);
      }
    </style>

    <script src="../assets/vendor/gsap.min.js"></script>
    <script>
      window.__timelines = window.__timelines || {};
      const tl = gsap.timeline({ paused: true });

      const S1_EYEBROW_IN = 0.15;
      const S1_TITLE_IN = 0.28;
      const S1_SUBTITLE_IN = 0.45;

      // Standalone tweens per id/data-hf-id -> Level A Direct Visual Editability
      tl.fromTo("#s1-eyebrow", { opacity: 0, x: -24 }, { opacity: 1, x: 0, duration: 0.4, ease: "expo.out" }, S1_EYEBROW_IN);
      tl.fromTo("#s1-title", { opacity: 0, y: 52 }, { opacity: 1, y: 0, duration: 0.65, ease: "power3.out" }, S1_TITLE_IN);
      tl.fromTo("#s1-subtitle", { opacity: 0, y: 32 }, { opacity: 1, y: 0, duration: 0.5, ease: "power2.out" }, S1_SUBTITLE_IN);
      tl.fromTo("#s1-glow", { scale: 0.92, opacity: 0.45 }, { scale: 1.06, opacity: 0.75, duration: 2.0, yoyo: true, repeat: 2, ease: "sine.inOut" }, 0);

      window.__timelines["scene-01-hook"] = tl;
    </script>
  </div>
</template>
```

### Standard `data-*` Attributes

| Attribute | Required | Purpose & Rules |
| --- | --- | --- |
| `id` & `data-hf-id` | **Yes** (all clips & editable elements) | Stable kebab-case identifier used for stage `pickAt`, timeline retiming, locks (`compositionId:hfId`), and spatiotemporal comment anchors |
| `data-composition-id` | **Yes** (composition roots & sub-comp slots) | Unique composition ID; must match `window.__timelines["<id>"]` |
| `data-composition-src` | Sub-comp host slots | Relative path from `index.html` (e.g. `compositions/scene-01-hook.html`) |
| `data-start` | **Yes** (all clips & composition roots) | Seconds (e.g. `"0"`, `"6.5"`) or clip ref (`"clip-scene-01"`). Composition roots always use `"0"` |
| `data-duration` | **Yes** (`div`, `img`, compositions) | Explicit duration in seconds (overrides GSAP timeline length; never use dummy empty tweens to pad duration) |
| `data-track-index` | **Yes** (all timed clips) | Integer lane index. **Same-track clips must never overlap in time.** Does NOT control visual stacking—use CSS `z-index` for visual layering |
| `data-width` / `data-height` | **Yes** (compositions) | Canvas dimensions in px (`1920`×`1080` landscape, `1080`×`1920` portrait, `1080`×`1080` square) |
| `data-media-start` | Optional (`video`/`audio`) | Source trim offset in seconds |
| `data-volume` | Optional (`audio`) | `0`–`1` gain (default `1`) |
| `data-layout-allow-overflow` | Optional | Marks intentional off-edge bleed during entrance/exit so `inspect_motion_artifact` does not flag false overflow |
| `data-layout-ignore` | Optional | Excludes decorative background layers from layout overflow audits |

**Banned attributes**: Never use `data-layer` (use `data-track-index`) or `data-end` (use `data-duration`).

---

## 2. Layout Before Animation (Hero-Frame First)

Always author the **static end-state (hero frame)** in HTML + CSS *before* adding any animation:

1. **Identify the hero frame**: Pick the moment in the beat (`~40–70%` through the scene) when all primary elements have finished entering and coexist on screen.
2. **Use Flexbox + Padding on `.scene-content`, never `position: absolute` content wrappers**:
   - `.scene-content` MUST fill the composition (`width: 100%; height: 100%; box-sizing: border-box; display: flex; flex-direction: column; padding: <Y>px <X>px; gap: <G>px;`).
   - **NEVER** position primary content containers with `position: absolute; top: 200px; left: 160px; width: 1920px; height: 1080px;`—fixed offsets overflow silently whenever copy wraps. Reserve `position: absolute` strictly for background decoratives (`.scene-bg`), floating badges with `data-layout-ignore`, and full-width bottom caption rails.
3. **NEVER center animated elements with CSS `transform: translate(-50%, -50%)`** (`translateX` / `translateY`): GSAP writes inline `transform`, overwriting your CSS centering and flinging the element offscreen (`gsap_css_transform_conflict`). Always center via Flexbox/Grid on a parent container (`display: flex; align-items: center; justify-content: center;`).
4. **No `<br>` in flowing copy**: Forced `<br>` tags collide with natural font wrapping and cause vertical overlap. Constrain line width with `max-width` instead (exception: intentional 2–3 line ultra-large display stacks).
5. **No `<iframe>` embeds**: Embedded iframes cannot scrub deterministically with the capture clock and render blank or frozen. Use captured images/layers from `capture_live_page` or native HTML/CSS components.
6. **H.264 Dark-Gradient & Video Sizing Guardrails**:
   - Never apply full-screen linear gradients across dark backgrounds (causes severe 8-bit H.264 banding); use a solid tinted dark surface plus localized radial glows and subtle grain.
   - Use video-scale typography (`60px+` headlines, `20px+` body, `16px+` labels—never `12–14px` web body sizes) and `font-variant-numeric: tabular-nums` on counters/metrics.

---

## 3. Deterministic Synchronous Timeline Contract (Non-Negotiable)

1. **Always start paused**: `const tl = gsap.timeline({ paused: true });`. Never call `tl.play()`—`<hyperframes-player>` and Producer drive exact frame seeks.
2. **Synchronous registration**: Register `window.__timelines["<composition-id>"] = tl` synchronously during top-level `<script>` execution. **NEVER** build or register timelines inside `async`/`await`, `fetch().then(...)`, `Promise`, `setTimeout`, `requestAnimationFrame`, or `document.fonts.ready`. The capture engine snapshots `window.__timelines` immediately after script evaluation.
3. **Zero randomness or wallclock APIs**: Never call `Math.random()`, `Date.now()`, or `performance.now()`. Every seek to frame `f` across multiple worker processes must produce pixel-identical output. For organic scatter/particles, use a deterministic seeded PRNG (`mulberry32`):
   ```js
   function mulberry32(seed) {
     return function () {
       let t = (seed += 0x6d2b79f5);
       t = Math.imul(t ^ (t >>> 15), t | 1);
       t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
       return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
     };
   }
   const rand = mulberry32(20261229);
   ```
4. **Finite repeats only (`repeat: -1` is banned)**: Infinite repeats (`repeat: -1`) report `Infinity` duration and hang frame capture (`gsap_infinite_repeat`). Always compute exact cycles from the composition's `data-duration` and attach ambient motion to `tl` (never bare standalone `gsap.to()`, which runs on wallclock time and vanishes in renders):
   ```js
   const sceneDuration = 6;
   const cycleDuration = 1.5;
   tl.to("#s1-glow", {
     scale: 1.06,
     duration: cycleDuration,
     yoyo: true,
     repeat: Math.max(0, Math.ceil(sceneDuration / cycleDuration) - 1),
     ease: "sine.inOut",
   }, 0);
   ```
5. **`tl.set()` at clip start instead of top-level `gsap.set()` on later clips**: Timed clips with `data-start > 0` are not mounted in the DOM at `t = 0`, so top-level `gsap.set("#later-clip-el", ...)` silently misses them. Schedule initial state on the timeline at or after `clipStart` (`tl.set("#later-clip-el", vars, clipStart)`), and **prefer `tl.fromTo()` over `tl.from()`** inside timed `.clip` scenes so `immediateRender: true` never leaks start states across non-linear seeks.
6. **Deterministic hard-kill after mid-scene exits**: Whenever an element (such as a caption group or transient callout) fades out before its host composition ends, follow the fade tween with a hard kill so non-linear backward/forward seeks never leave ghost opacity:
   ```js
   tl.to("#callout-1", { opacity: 0, y: -12, duration: 0.2, ease: "power2.in" }, 3.8);
   tl.set("#callout-1", { opacity: 0, visibility: "hidden" }, 4.0);
   ```
7. **Visual properties only**: Animate `opacity`/`autoAlpha`, `x`, `y`, `scale`, `rotation`, `clipPath`, `filter`, colors, SVG `strokeDashoffset`, and CSS custom properties. Never animate `display` or call `.play()` / `.pause()` / `.currentTime` on media tags.

---

## 4. Video & Audio Separation Contract

- **Every `<video>` MUST have `muted playsinline`** and carry video visuals only.
- **Every audible stream MUST be a separate `<audio>` element** with explicit `data-start`, `data-duration`, `data-track-index`, and `data-volume` (pointing to an extracted `.wav`/`.mp3` or the media file). `manage_motion_media` prepares dual-track metadata and `assets/waveforms/*.peaks.json` automatically on import.
- **Never nest a timed `<video>` inside another timed `<div>`, and never animate `<video>` width/height directly**: Wrap the timed `<video>` inside a **non-timed** wrapper `<div>` (no `data-start` on the wrapper) and animate the wrapper's transform/bounds for Picture-in-Picture or device-frame zooms:

```html
<!-- Non-timed wrapper receives transform/size animation -->
<div id="demo-frame" data-hf-id="demo-frame" class="device-frame">
  <video
    id="demo-video"
    data-hf-id="demo-video"
    src="../assets/media/screen-filter-7f3a9c.mp4"
    data-start="0"
    data-duration="8"
    data-media-start="1.2"
    data-track-index="0"
    muted
    playsinline
  ></video>
</div>
```

- **No duplicate media discovery**: Never place two `<img>` or `<video>` tags with the exact same `src`, `data-start`, and `data-duration` (`duplicate_media_discovery_risk`).

---

## 5. vibit Level A Standalone-Tween Pattern (Avoiding `animationsLeftBehind`)

When a user drags a clip's `data-start` or trims `data-duration` on the **vibit** timeline, `@hyperframes/sdk` rewrites matching tweens via `retimeClipTweensInScript` and checks `tweensLeftBehind`. Keep every user-facing element at **Level A**:

```js
// ❌ BAD (Level B/C — triggers animationsLeftBehind on timeline drag!):
// 1. Multi-selector shared tween couples title with background decoration
tl.from("#s2-title, #s2-subtitle, #s2-grid-lines", { opacity: 0, y: 40, stagger: 0.12 }, 0.2);
// 2. Two conflicting transform tweens stacked on the same element
tl.from("#s2-shot", { y: 48, opacity: 0, duration: 0.5 }, 0.3);
tl.to("#s2-shot", { scale: 1.04, duration: 6 }, 0.3);

// ✅ GOOD (Level A — 100% independently retimable on vibit timeline!):
const S2_TITLE_IN = 0.2;
const S2_SUBTITLE_IN = 0.34;
const S2_SHOT_IN = 0.42;

tl.fromTo("#s2-title", { opacity: 0, y: 44 }, { opacity: 1, y: 0, duration: 0.55, ease: "power3.out" }, S2_TITLE_IN);
tl.fromTo("#s2-subtitle", { opacity: 0, y: 28 }, { opacity: 1, y: 0, duration: 0.45, ease: "power2.out" }, S2_SUBTITLE_IN);
// Entrance on outer wrapper (#s2-shot-frame), slow Ken Burns drift on inner image (#s2-shot-img)
tl.fromTo("#s2-shot-frame", { opacity: 0, y: 48 }, { opacity: 1, y: 0, duration: 0.6, ease: "expo.out" }, S2_SHOT_IN);
tl.fromTo("#s2-shot-img", { scale: 1.0 }, { scale: 1.04, duration: 5.5, ease: "none" }, S2_SHOT_IN);
tl.fromTo("#s2-grid-lines", { opacity: 0 }, { opacity: 0.25, duration: 0.8, ease: "sine.out" }, 0.1);
```

---

## 6. Multi-Scene Transition Rules (Non-Negotiable)

1. **Always transition intentionally between scenes**: No accidental jump cuts (use cohesive CSS or WebGL shader transitions, reserving tempo-matched smash cuts strictly for rapid percussive sequences).
2. **Every scene animates its elements IN**: Offset the first entrance `0.1–0.3s` after scene start (`t = 0.15` rather than `t = 0`) and stagger elements IN via `tl.fromTo()` / `tl.from()`. No scene pops on fully formed.
3. **NEVER animate scene elements OUT before a transition**: Do **not** add `tl.to("#s1-title", { opacity: 0, y: -40 }, 5.5)` at the end of Scene 1 before a `6.0s` transition. Fading elements out empties the outgoing frame before the transition blends or wipes it! **The scene transition itself IS the exit**; outgoing content must remain visible and alive until the transition completes. *(Note: only when implementing a container-level velocity-matched CSS camera cut does the whole `.scene-container` accelerate/blur into the cut—individual child headlines/cards still never fade out early.)*
4. **Final scene exception**: Only the closing scene of the entire video may fade elements out (e.g. holding the brand logo and fading to black at the end).
