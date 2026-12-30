# Upstream Attribution & Licensing Notes

## 1. Upstream Attribution (`Apache-2.0`)

`plugin/skills/motion-video/` adapts composition authoring rules, layout-before-animation discipline, deterministic capture constraints, motion design principles, caption/transition patterns, and website-to-video workflow methodology from the open-source **HyperFrames** project by **HeyGen**:

- **Upstream Repository & Runtime Packages**: [`heygen-com/hyperframes`](https://github.com/heygen-com/hyperframes) **`v0.10.81`** (`@hyperframes/core@0.10.81`, `@hyperframes/sdk@0.10.81`, `@hyperframes/player@0.10.81`, `@hyperframes/producer@0.10.81`, `@hyperframes/engine@0.10.81`, `@hyperframes/lint@0.10.81`, `@hyperframes/parsers@0.10.81`, `@hyperframes/studio@0.10.81`, `@hyperframes/shader-transitions@0.10.81`)
- **Upstream Official Codex Plugin**: **HyperFrames by HeyGen** (`hyperframes` Codex Plugin **`0.1.2`**, `https://hyperframes.heygen.com`, `hyperframes@heygen.com`), comprising the five upstream skills mirrored from `heygen-com/hyperframes` (`skills/`):
  1. `hyperframes` (composition authoring, house style, visual styles, typography, motion principles, captions, CSS marker patterns, audio-reactive animation, scene transitions)
  2. `hyperframes-cli` (`init`, `lint`, `validate`, `inspect`, `preview`, `render`, `transcribe`, `tts`, `doctor`)
  3. `hyperframes-registry` (`hyperframes.json`, blocks & components wiring)
  4. `gsap` (timeline sequencing, transform aliases, easing, deterministic typewriter & audio visualizer patterns)
  5. `website-to-hyperframes` (7-step website capture → `DESIGN.md` → `SCRIPT.md` → `STORYBOARD.md` → VO/timing → scene sub-compositions → validation pipeline)

### Summary of vibit Modifications

In accordance with Section 4(b) of the Apache License, Version 2.0, the upstream skill materials have been distilled, reorganized, and modified for **vibit**:

1. **Multi-Host MCP Integration**: Replaced terminal-only `npx hyperframes preview` / localhost Studio handoffs with vibit's shared MCP workflow (`get_motion_artifact`, `upsert_motion_artifact`, `patch_motion_composition`, `inspect_motion_artifact`, `manage_motion_media`, `render_motion_artifact`, `motion_doctor`, `open_artifact`) shared across **Antigravity** and **OpenAI Codex**.
2. **Offline Sandbox & Immutable Brand/Media Snapshots**: Adapted asset loading for vibit's strict `sandbox="allow-scripts"` `SealedIframePreviewAdapter` (`assets/vendor/` offline runtimes, immutable content-hashed `assets/media/`, materialized `assets/brand/`, and frozen `releases/<release-id>/` delivery snapshots).
3. **vibit Level A Direct Visual Editability Contract**: Added mandatory standalone-tween and stable `id` / `data-hf-id` authoring rules aligned with `@hyperframes/sdk@0.10.81` (`tweensLeftBehind` / `animationsLeftBehind`) so timeline drag-retiming in `MotionWorkbench` atomically updates both HTML `data-*` attributes and script timing.
4. **Spatiotemporal Comment & Lock Protocols**: Integrated vibit's `423 Locked` multi-layer locks, `409 VERSION_CONFLICT` optimistic concurrency, and three-state spatiotemporal comment resolution (`resolved-live`, `element-missing`, `scene-orphaned`).
5. **Open `FrameAdapter` / Pure-WAAPI Option**: Added a zero-dependency pure Web Animations API (`WAAPI`) `window.__timelines` pattern alongside GSAP references.

---

## 2. Apache License 2.0 Notice

```text
Copyright HeyGen (https://hyperframes.heygen.com · hyperframes@heygen.com)
Modifications Copyright vibit / Antielement Design Contributors

Licensed under the Apache License, Version 2.0 (the "License");
you may not use the upstream HyperFrames portions except in compliance with
the License. You may obtain a copy of the License at:

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software and
documentation distributed under the License are distributed on an "AS IS"
BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
```

`Apache-2.0` is one-way compatible with this repository's `GPL-3.0-only` license; all upstream copyright and `Apache-2.0` attribution notices are preserved intact in both source distributions and packaged `Resources/motion-engine/` bundles.

---

## 3. GSAP License Boundary & Pure-WAAPI / MIT `FrameAdapter` Notes

### GSAP Standard "No Charge" License Boundary

GSAP (GreenSock / Webflow) is distributed under the **GSAP Standard "No Charge" License**. While free for standard end-user web projects, videos, and AI-authored project code, the license restricts embedding GSAP inside **visual no-code animation builders or website-building tools that compete with Webflow's visual no-code animation building capabilities** without prior written authorization from GreenSock / Webflow.

**vibit Architectural & Compliance Guardrails**:

1. **Product & Editing Boundary**: **vibit** is not a no-code keyframe website builder. By default, `MotionWorkbench` performs direct manipulation on **standard HyperFrames HTML timeline attributes** (`data-start`, `data-duration`, `data-track-index`, media trim offsets, audio volume, caption cues, text copy, and CSS variables) and captures spatiotemporal comments; expressive choreography and code-level animation logic are authored as source code in the user's local project by the user's external AI host (Antigravity or Codex).
2. **Runtime Decoupling via `@hyperframes/core` `FrameAdapter`**:
   - HyperFrames' deterministic engine (`@hyperframes/core@0.10.81` `adapters/gsap.js` & `runtime/types.d.ts`) does not hard-couple compositions to GSAP internals when driving custom timelines: any object registered synchronously on `window.__timelines[compositionId]` that implements the paused seekable contract (`{ duration(), totalDuration(), seek(timeSeconds, suppressEvents), pause(), time() }`) can be scrubbed deterministically frame-by-frame by `<hyperframes-player>` and `@hyperframes/producer`.
   - When a project, template, or enterprise distribution requires a **100% MIT / Apache-2.0 runtime stack** with zero proprietary license constraints, use the pure **Web Animations API (WAAPI)** `window.__timelines` wrapper (or an MIT animation engine such as Anime.js v4 or Motion wrapped in the same `{ duration, seek, pause }` interface) documented in [gsap-and-transitions.md](gsap-and-transitions.md#7-pure-waapi--mit-frameadapter-pattern-100-mitapache-20-runtime).
   - Prior to enabling any bundled GSAP AST keyframe-authoring distribution commercially, verify applicability against the active GSAP/Webflow license terms or obtain written confirmation.

### Managed FFmpeg / FFprobe Toolchain (`~/.vibit/toolchains/motion/`)

Tier B rendering downloads platform-matched `ffmpeg` and `ffprobe` binaries on demand into `~/.vibit/toolchains/motion/`. Per the [FFmpeg Legal Checklist](https://www.ffmpeg.org/legal.html), the exact license text (LGPLv2.1+ or GPLv3 depending on build configuration), `ffmpeg -buildconf` output, and corresponding source code archive URLs are persisted alongside the binaries in `~/.vibit/toolchains/motion/LICENSES/` and surfaced in the Tier B installation dialog.
