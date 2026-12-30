# Choreography, Typography, Captions, Audio Reactivity & Pure-WAAPI `FrameAdapter`

Load this reference when designing motion rhythm, video typography, synced captions, deterministic text highlights, CSS/Shader scene transitions, waveform-driven audio reactivity, or 100% MIT/Apache-2.0 WAAPI timelines.

---

## 1. Easing Signatures & Scene Choreography

### Easing Direction & Variety Rules

- **`.out` for entrances** (`power3.out`, `expo.out`, `back.out(1.6)`): Fast launch, crisp deceleration into the CSS hero position. Never use `.in` eases for entrances (feels sluggish).
- **`.in` for exits / velocity handoffs** (`power2.in`, `power3.in`): Accelerates out of frame.
- **`.inOut` for state shifts & ambient loops** (`sine.inOut`, `power2.inOut`): Smooth repositioning or breathing motion.
- **Anti-monotony guardrails**:
  - Offset the first entrance in a scene by `0.1–0.3s` (never dump everything at `t = 0`).
  - Use **at least 3 distinct eases per scene**—never default every tween to `power2.out`.
  - Vary entrance vectors (vertical rise, horizontal slide, scale reveal, `clipPath` wipe, letter-spacing settle) and speeds (`0.15–0.3s` urgent/snappy, `0.3–0.5s` crisp UI, `0.5–0.8s` weighted/luxury, `0.8–1.6s` cinematic).
  - **Choreography is hierarchy**: Animate the highest-priority semantic element first (not raw DOM order). Overlap staggered entries so multi-item entrances finish their stagger cascade within `~500ms`.

### Build / Breathe / Resolve Scene Arc

1. **Build (`0–30%`)**: Primary focal elements enter into their hero-frame layout.
2. **Breathe (`30–70%`)**: Content stays legible and **alive** with continuous mid-scene motion—Ken Burns drift (`scale: 1 -> 1.035`), stat counter roll-up, subtle floating cards (`y: ±5px`, finite `yoyo: true`), or shimmer sweep. Static images on static backgrounds read as frozen JPEGs.
3. **Resolve (`70–100%`)**: Hold focal clarity into the scene transition (or final-scene fade-out).

### Named Visual Style Signatures (Fallback When No Project `DESIGN.md` Exists)

| Style | Mood & Use Case | Palette Structure | Easing Signature | Primary Transition |
| --- | --- | --- | --- | --- |
| **Swiss Pulse** | Clinical, metrics, SaaS, dev tools | `#1a1a1a`, `#f5f6f8`, 1 electric accent (`#0066ff` / `#ffb300`) | `expo.out`, `power4.out` | Push slide / Cinematic Zoom |
| **Velvet Standard** | Keynote, enterprise, luxury | Deep charcoal, warm ivory, gold/navy accent | `sine.inOut`, `power1.out` | Blur crossfade / Cross-Warp Morph |
| **Deconstructed** | Industrial, security, raw tech | `#1a1a1a`, rust `#d4501e`, raw `#f0f0f0` | `back.out(2.2)`, `steps(8)` | Whip pan / Glitch |
| **Maximalist Type** | High-energy launch, milestone | High-contrast red/yellow/black/white; type fills 60–80% frame | `expo.out`, `back.out(1.8)` | Zoom through / Ridged Burn |
| **Data Drift** | AI, ML, futuristic systems | `#0a0a0a`, `#7c3aed`, `#06b6d4` | `sine.inOut`, `power2.out` | Focus pull / Domain Warp |
| **Soft Signal** | Human-centered, lifestyle, brand story | Cream `#fff8ec`, warm amber, sage, dusty rose | `sine.inOut`, `power1.inOut` | Soft dissolve / Thermal Distortion |
| **Folk Frequency** | Consumer, community, celebratory | Vivid cobalt, emerald, sun yellow, hot pink | `back.out(1.6)`, `elastic.out(1,0.5)` | Circle iris / Ripple Waves |
| **Shadow Cut** | Dramatic reveal, investigative | Near-monochrome `#0a0a0a` + stark white + crimson accent | `power3.out` / `power4.in` | Color dip / Domain Warp |

---

## 2. Video Typography Hierarchy & WCAG Contrast Checks

Video frames are viewed in motion from a distance and compressed by video codecs—never use web page font sizes:

- **Scale & Frame Presence**: Headlines `60px–130px` (filling `60–80%` of frame width, tight tracking `-0.03em` to `-0.05em`); subheadings `32px–48px`; body copy `20px+` minimum; metadata/axis labels `16px+` minimum. Keep on-screen copy scannable in **two-thirds** of its display duration.
- **Font Selection**:
  1. Always prioritize fonts materialized in `assets/brand/fonts/*.woff2` from the project's `DESIGN.md` or custom font artifacts via local `@font-face` (`font-display: block`).
  2. Otherwise use **vibit**'s built-in offline EN/ZH font families (`Plus Jakarta Sans`, `Space Grotesk`, `Instrument Serif`, `Playfair Display`, `JetBrains Mono`, `Google Sans`, `Inter`, `MiSans`, `Noto Sans SC`, `Noto Serif SC`, `LXGW WenKai`, `Smiley Sans Oblique`).
  3. Cross classification boundaries when pairing (serif + sans, or sans + mono) with bold weight contrast (`300/350` vs `800/900`). Never pair two nearly identical sans-serifs, and avoid overused AI cliché display defaults (`Syne`, `Roboto`).
- **Dark-Background Optical Compensation & OpenType**:
  - Light text on dark backgrounds halates and appears heavier: use weight `350` instead of `400` for body copy, add `+0.05–0.1` to `line-height`, and add `+0.01em` tracking on small bright labels.
  - Enable `font-variant-numeric: tabular-nums` on every animated counter, timer, stat column, or comparison bar.
- **Dynamic Overflow Fitting & Contrast Audit**:
  - For variable-length titles or captions, compute exact single-line fit with `window.__hyperframes.fitTextFontSize(text, { maxWidth: 1600, fontFamily, fontWeight, baseFontSize: 78, minFontSize: 42 })` (use `maxWidth: 900` for `1080×1920` portrait).
  - Run `inspect_motion_artifact` (`visualSweep: true`) to verify WCAG AA contrast (`>= 4.5:1` normal text, `>= 3.0:1` large text `24px+` / `19px+` bold) across actual rendered background pixels. Brighten on dark canvases or darken on light canvases within the same hue family until zero contrast warnings remain.

---

## 3. Kinetic Captions (`assets/captions/transcript.json`)

- **Transcription Language Safety**: When generating transcripts from audio, **never** select an English-only `.en` Whisper model unless the user confirmed the audio is English (`.en` models translate non-English speech into English instead of transcribing!). Strip `♪` / `\uFFFD` non-word tokens and sub-`0.1s` filler hallucinations before grouping words.
- **Phrase Grouping & Safe Placement**:
  - Group words by energy: `2–3` words (high-energy promo), `3–5` words (conversational product demo), `4–6` words (calm narrative), breaking on punctuation or `>= 150ms` pauses.
  - Place inside a full-width `position: absolute; left: 0; right: 0; overflow: visible;` rail (`bottom: 96px` on `1920×1080`; `bottom: 620px` on `1080×1920`). Never use `left: 50%; transform: translateX(-50%)` (clips scaled emphasis words at edges). Only **one** caption group may be visible at any instant.
- **Karaoke Activation & Mandatory Hard Kill**:
  - Highlight active words sequentially from `transcript.json` `{ text, start, end }` timestamps, giving brand names, numbers, or emotional keywords an emphasis boost (`scale: 1.08–1.14` or marker highlight).
  - **`textShadow` parent gotcha**: Never set `textShadow` on a caption group container that holds dim (`rgba(255,255,255,0.35)`) inactive word spans—it draws an ugly glow box behind dim words. Apply beat `scale` to the group container, and `textShadow` strictly to the active word `<span>`.
  - **Deterministic hard kill & init self-lint (non-negotiable)**: Every caption group MUST terminate with `tl.set(groupEl, { opacity: 0, visibility: "hidden" }, group.end)` (`caption_exit_missing_hard_kill`), followed by a synchronous seek self-check before registering `window.__timelines`:
    ```js
    tl.to(groupEl, { opacity: 0, scale: 0.96, duration: 0.12, ease: "power2.in" }, group.end - 0.12);
    tl.set(groupEl, { opacity: 0, visibility: "hidden" }, group.end);

    // After building all groups (before window.__timelines[id] = tl):
    GROUPS.forEach((g, i) => {
      const el = document.getElementById(`cg-${i}`);
      if (!el) return;
      tl.seek(g.end + 0.01);
      const cs = getComputedStyle(el);
      if (cs.opacity !== "0" && cs.visibility !== "hidden") {
        console.warn(`[caption-lint] cg-${i} leaked past t=${g.end}`);
      }
    });
    tl.seek(0);
    ```

---

## 4. Deterministic Marker Highlight & Callout Effects

Use pure CSS + SVG + timeline tweens (zero external libraries, 100% seekable) to call out UI controls, metrics, or emphasis words:

1. **Marker Sweep (`scaleX` bar)**: `<span class="hl-wrap"><span id="hl-1" data-hf-id="hl-1" class="hl-bar"></span><span class="hl-text">核心资产</span></span>` where `.hl-bar` sits at `position: absolute; inset: 0 -6px; background: var(--brand-accent); opacity: 0.32; transform: scaleX(0); transform-origin: left center; border-radius: 4px;` → `tl.to("#hl-1", { scaleX: 1, duration: 0.45, ease: "power2.out" }, t)`.
2. **Hand-Drawn Circle (`border-radius: 50%`)**: Absolute ellipse (`width: 135%; height: 165%; border: 3px solid var(--brand-accent); border-radius: 50%;`) centered via Flexbox wrapper, animated with `tl.fromTo("#circle-1", { scale: 0, rotation: -8, opacity: 0 }, { scale: 1, rotation: -3, opacity: 1, duration: 0.5, ease: "back.out(1.7)" }, t)`.
3. **Radiating Burst**: 10–12 thin `3px` rays with varied `--len` (`45px–80px`) and `--angle` (`0deg–330deg`), `transform-origin: bottom center`, animated with `tl.fromTo("#burst-1 .ray", { scaleY: 0, opacity: 0 }, { scaleY: 1, opacity: 1, duration: 0.35, stagger: 0.025, ease: "power2.out" }, t)`.
4. **SVG Scribble / Connector Path Draw**: Measure `const len = path.getTotalLength();` at init, set `strokeDasharray: len, strokeDashoffset: len`, and draw with `tl.to("#scribble-1", { strokeDashoffset: 0, duration: 0.65, ease: "power2.out" }, t)`.
5. **Sketchout Strikethrough (Before → After pricing/metrics)**: Two angled `2px` bars (`rotate(-11deg)` and `rotate(11deg)`) sweeping `scaleX: 0 -> 1` in `0.25s` staggered by `0.12s`.
6. **Deterministic Typewriter / Terminal Input**: Update `el.textContent = text.slice(0, i + 1)` via `tl.call(..., [], start + i / cps)` (`8–12` cps conversational, `15–20` cps code/CLI) with a flush cursor `<span>` using `steps(1)` finite yoyo blink during idle holds and solid opacity while typing.

---

## 5. CSS & WebGL Shader Transitions

Pick **1 primary transition** (`60–70%` of cuts) plus **1–2 accents** (for section shifts or the hero climax). Never pick a random different transition on every scene.

| Energy | Recommended CSS Primary | Recommended `@hyperframes/shader-transitions` | Duration & Ease |
| --- | --- | --- | --- |
| **Calm / Luxury** | Blur crossfade (`8–20px` blur), focus pull, gentle color dip | `crossWarpMorph`, `thermalDistortion`, `lightLeak` | `0.55–0.8s` · `sine.inOut` / `power1.inOut` |
| **Medium / Product SaaS** | Push slide, velocity-matched pan/rise, `clipPath` wipe | `whipPan`, `cinematicZoom`, `sdfIris` | `0.3–0.5s` · `power2.inOut` / `power3.inOut` |
| **High / Launch Teaser** | Zoom through, overexposure flash, staggered shutters | `ridgedBurn`, `glitch`, `chromaticSplit` | `0.15–0.3s` · `power4.inOut` / `expo.inOut` |

- **Velocity-Matched CSS Camera Handoff**: When doing a directional camera cut between two scene containers, accelerate the outgoing container (`y: -140, filter: "blur(24px)", duration: 0.3, ease: "power2.in"`) and decelerate the incoming container (`fromTo` `y: 140, filter: "blur(24px)"` → `y: 0, filter: "blur(0px)", duration: 0.45, ease: "power2.out"`) so peak velocity meets at the cut.
- **Shader-Transition Compatibility Rules (`@hyperframes/shader-transitions`)**:
  - Do **not** mix CSS and WebGL shader transitions in the same composition.
  - Because shader transitions snapshot `.scene` DOM nodes via `html2canvas`: (1) never use the `transparent` keyword in CSS gradients—always write matching zero-alpha RGB `rgba(r,g,b,0)`; (2) avoid gradients on `<4px` lines or `<0.15` opacity; (3) use literal hex/rgb colors rather than `var()` on shader-captured surfaces; (4) mark uncapturable ambient overlays with `data-no-capture`; (5) set identical explicit `background-color` on `.scene` and `bgColor` in shader `init()`.

---

## 6. Deterministic Audio-Reactive Animation (`assets/waveforms/*.peaks.json`)

Drive visual intensity from voiceover cadence or music beats using **pre-extracted static JSON** in `assets/waveforms/<media>.peaks.json` (generated automatically by `manage_motion_media` via Chromium `OfflineAudioContext` or FFmpeg). **Never use runtime Web Audio `AnalyserNode`—it is non-deterministic during headless frame capture.**

- **Synchronous loading**: Inline small JSON objects directly or load `../assets/waveforms/<media>.peaks.json` via synchronous `XMLHttpRequest` (`xhr.open("GET", url, false)`) before building `tl`—**never** `async fetch()`.
- **Content, not clichés**: Audio supplies *timing and intensity*, while the brand supplies *visual form*. Never drop generic rainbow EQ bars, spectrum analyzers, or white beat-strobes into a product video. Keep text/logo pulses subtle (`3–5%` scale) and reserve larger swings (`10–25%` glow/scale) for background auras:

```js
// Synchronous load of pre-extracted waveform peaks/bands
const xhr = new XMLHttpRequest();
xhr.open("GET", "../assets/waveforms/music-8a21f0.peaks.json", false);
xhr.send(null);
const WAVE = JSON.parse(xhr.responseText); // { fps: 30, frames: [{ rms, bands?: [...] }] }

let smoothRms = 0;
const fps = WAVE.fps || 30;
for (let f = 0; f < WAVE.frames.length; f++) {
  const raw = WAVE.frames[f]?.rms ?? WAVE.frames[f] ?? 0;
  smoothRms = smoothRms * 0.25 + raw * 0.75;
  const scaleVal = +(1 + smoothRms * 0.16).toFixed(4);
  const alphaVal = +(0.35 + smoothRms * 0.45).toFixed(3);
  tl.call(
    (s, a) => {
      const aura = document.getElementById("bg-aura");
      if (aura) {
        aura.style.transform = `scale(${s})`;
        aura.style.opacity = String(a);
      }
    },
    [scaleVal, alphaVal],
    f / fps,
  );
}
```

---

## 7. Pure-WAAPI / MIT `FrameAdapter` Pattern (100% MIT/Apache-2.0 Runtime)

When a composition or template requires **zero GSAP dependency** (100% MIT / Apache-2.0 clean runtime), register a lightweight **Web Animations API (WAAPI)** timeline object on `window.__timelines[compositionId]`.

`@hyperframes/core@0.10.81` (`GSAPTimelineLike` & `RuntimeTimelineLike`) requires synchronous `{ duration, totalDuration, seek, pause, time, play, paused }` methods in seconds while WAAPI `Animation.currentTime` operates in milliseconds:

```html
<script>
  function createWaapiTimeline(totalDurationSec) {
    const entries = [];
    let currentSec = 0;

    return {
      /** Register a standalone WAAPI tween for one #id element (Level A isolated) */
      add(selector, keyframes, { start = 0, duration = 0.5, easing = "cubic-bezier(0.22, 1, 0.36, 1)" } = {}) {
        const el = document.querySelector(selector);
        if (!el) return this;
        const anim = el.animate(keyframes, {
          delay: start * 1000,
          duration: duration * 1000,
          easing,
          fill: "both",
        });
        anim.pause();
        anim.currentTime = 0;
        entries.push(anim);
        return this;
      },
      duration() {
        return totalDurationSec;
      },
      totalDuration() {
        return totalDurationSec;
      },
      time() {
        return currentSec;
      },
      paused() {
        return true;
      },
      play() {},
      pause() {
        for (const anim of entries) anim.pause();
      },
      seek(timeSeconds) {
        if (typeof timeSeconds !== "number" || !Number.isFinite(timeSeconds)) return currentSec;
        currentSec = Math.max(0, Math.min(totalDurationSec, timeSeconds));
        const targetMs = currentSec * 1000;
        for (const anim of entries) {
          anim.pause();
          anim.currentTime = targetMs;
        }
        return currentSec;
      },
    };
  }

  window.__timelines = window.__timelines || {};
  const tl = createWaapiTimeline(6)
    .add("#s1-eyebrow", [{ opacity: 0, transform: "translateX(-24px)" }, { opacity: 1, transform: "translateX(0)" }], { start: 0.15, duration: 0.4 })
    .add("#s1-title", [{ opacity: 0, transform: "translateY(48px)" }, { opacity: 1, transform: "translateY(0)" }], { start: 0.28, duration: 0.65 })
    .add("#s1-subtitle", [{ opacity: 0, transform: "translateY(28px)" }, { opacity: 1, transform: "translateY(0)" }], { start: 0.45, duration: 0.5 });

  tl.seek(0);
  window.__timelines["scene-01-hook"] = tl;
</script>
```
