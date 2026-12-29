# Third-Party Notices — vibit Motion Runtime & Video Workbench

**vibit** (`antielement-design`) is distributed under the **GNU General Public License v3.0 only (`GPL-3.0-only`)** (see [LICENSE](./LICENSE)).

This file documents the third-party open-source packages, adapted skill references, on-demand managed media toolchains, and animation runtime licensing boundaries used by **vibit**'s Motion Video Workbench (`packages/motion-engine`, `Resources/motion-engine`, and `plugin/skills/motion-video`).

---

## 1. HyperFrames Runtime Packages (`@hyperframes/*@0.10.81`) — Apache License 2.0

**vibit** integrates the following packages from the open-source **HyperFrames** project by **HeyGen, Inc.** (`https://github.com/heygen-com/hyperframes`), each licensed under the **Apache License, Version 2.0** (`Apache-2.0`, one-way compatible with `GPL-3.0-only`):

- `@hyperframes/core@0.10.81`
- `@hyperframes/engine@0.10.81`
- `@hyperframes/lint@0.10.81`
- `@hyperframes/parsers@0.10.81`
- `@hyperframes/player@0.10.81`
- `@hyperframes/producer@0.10.81`
- `@hyperframes/sdk@0.10.81`
- `@hyperframes/shader-transitions@0.10.81`
- `@hyperframes/studio@0.10.81` (`timeline-model` and `captions-model` headless modules)

### Externalized `Resources/motion-engine` Packaging Notice

In packaged desktop distributions, `@antielement/motion-engine` and `@hyperframes/{producer,engine,core,lint,parsers,shader-transitions}@0.10.81` are materialized outside `app.asar` via `scripts/materialize-motion-engine.mjs` (pruning non-runtime `.d.ts` / `.map` / `__test_utils__` and cyclic pnpm self-symlinks) and staged prior to code signing by `apps/desktop/scripts/after-pack.mjs` under `Contents/Resources/motion-engine/` (macOS) or `resources/motion-engine/` (Windows/Linux), preserving and build-time-verifying all 6 `@hyperframes/producer/dist/` companion assets (`hyperframe.manifest.json`, `hyperframe.runtime.iife.js`, `compileWorker.js`, `hyperframeLintWorker.js`, `healthWorkerThread.js`, and `shaderTransitionWorker.js`) alongside upstream `LICENSE` files and a copy of this `THIRD_PARTY_NOTICES.md`.

Empirical `darwin-arm64` packaged build footprint measurements (`@hyperframes/*@0.10.81`):
- **Tier A Renderer Imports** (`@hyperframes/player` + `createSealedIframePreviewAdapter` + `timeline-model` + `captions-model`, tree-shaken ESM): `1.54 MiB` minified (`524.0 KiB` gzipped, `401.9 KiB` brotli; `0 B` `@phosphor-icons/react`).
- **Daemon-Hosted Preview Runtime** (`hyperframe.runtime.iife.js`): `882.9 KiB` raw (`293.9 KiB` gzipped).
- **Externalized `Resources/motion-engine/`** (pruned runtime-only): `4,841` files, `91.33 MiB` logical (`34.81 MiB` / `4,060` non-runtime files pruned; `~28.2 MiB` `.tar.gz`, `~33.4 MiB` `.zip`).

---

## 2. HyperFrames Official Codex Plugin (`0.1.2`) — Apache License 2.0

`plugin/skills/motion-video/` adapts composition authoring methodology, layout-before-animation rules, deterministic capture invariants, caption/transition patterns, and website-to-video pipeline guidance from:

- **Upstream Repository**: [`heygen-com/hyperframes`](https://github.com/heygen-com/hyperframes) (`v0.10.81`, `skills/`)
- **Upstream Official Codex Plugin**: **HyperFrames by HeyGen** (`hyperframes` Codex Plugin **`0.1.2`**, `https://hyperframes.heygen.com`, `hyperframes@heygen.com`), covering upstream skills `hyperframes`, `hyperframes-cli`, `hyperframes-registry`, `gsap`, and `website-to-hyperframes`.

### Summary of Modifications (Apache-2.0 Section 4(b))

In compliance with Section 4(b) of the Apache License, Version 2.0, upstream skill documentation was modified and reorganized for **vibit**:

1. Replaced terminal-only `npx hyperframes preview` / localhost Studio instructions with **vibit**'s shared multi-host MCP toolset (`get_motion_artifact`, `upsert_motion_artifact`, `patch_motion_composition`, `inspect_motion_artifact`, `manage_motion_media`, `render_motion_artifact`, `motion_doctor`, `open_artifact`) for both **Antigravity** and **OpenAI Codex**.
2. Adapted asset loading for **vibit**'s strict `sandbox="allow-scripts"` `SealedIframePreviewAdapter` (`assets/vendor/` offline scripts, immutable content-hashed `assets/media/`, materialized `assets/brand/`, and frozen `releases/<release-id>/` delivery snapshots).
3. Added mandatory **Level A Direct Visual Editability** standalone-tween and stable `id` / `data-hf-id` rules aligned with `@hyperframes/sdk@0.10.81` (`animationsLeftBehind`).
4. Integrated `423 Locked` multi-layer locks, `409 VERSION_CONFLICT` optimistic concurrency, and three-state spatiotemporal comment resolution (`resolved-live`, `element-missing`, `scene-orphaned`).
5. Added a 100% MIT / Apache-2.0 pure Web Animations API (`WAAPI`) `FrameAdapter` option (`window.__timelines`).

### Apache License, Version 2.0 Notice

```text
Copyright 2026 HeyGen, Inc. (https://hyperframes.heygen.com · hyperframes@heygen.com)
Modifications Copyright 2026 vibit / Antielement Design Contributors

Licensed under the Apache License, Version 2.0 (the "License");
you may not use the upstream HyperFrames packages or skill materials except in
compliance with the License. You may obtain a copy of the License at:

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
```

---

## 3. FFmpeg / FFprobe Managed Tier B Toolchain Legal Compliance Checklist

**vibit**'s Tier A desktop installer does **not** silently embed hidden FFmpeg binaries (`0 B` bundled in installer). When a user invokes Tier B video export (`mp4`, `webm-alpha`, `mov-prores4444`, `gif`, `png-sequence`) or FFmpeg media transcoding, `ManagedToolchainManager` resolves or downloads pinned upstream platform-matched `ffmpeg` and `ffprobe` archives (`DEFAULT_MOTION_TOOLCHAIN_MANIFEST` `version: "2026.12.1"`, overrideable via `VIBIT_MOTION_TOOLCHAIN_MANIFEST_URL` for enterprise/offline mirrors) on demand into `~/.vibit/toolchains/motion/2026.12.1/` via atomic staging with mandatory 64-character SHA-256 verification:

- **`darwin-arm64`**: `@ffmpeg-installer/darwin-arm64@4.1.5` (`FFmpeg 4.4`, `15,712,439 B`, SHA-256 `8a4306e64ed3ba3cb5e51093266c8c72f65314bec146c899a50426f21aaa0f44`) + `@ffprobe-installer/darwin-arm64@5.0.1` (`FFprobe 4.4.1`, `8,398,999 B`, SHA-256 `27069fc32879761968823c3ce5353d3c6573f5df7d83d40b60bc2d878e886d39`)
- **`darwin-x64`**: `@ffmpeg-installer/darwin-x64@4.1.0` (`22,361,696 B`, SHA-256 `4f22b9ce0c0507e3f4cd6e822fb23214abc5fb70d48eb046ff94a1484299cdbf`) + `@ffprobe-installer/darwin-x64@5.1.0` (`24,997,148 B`, SHA-256 `efe50b1fc86deb59a0263013a3f2c08ad5771ad1258a436e117e44b75ec8bd47`)
- **`win32-x64`**: `@ffmpeg-installer/win32-x64@4.1.0` (`22,202,240 B`, SHA-256 `2aa313be3585994d710197bc4196f5fcbb6a1469be1013b24d200e45d773592f`) + `@ffprobe-installer/win32-x64@5.1.0` (`28,822,426 B`, SHA-256 `97992b5e3b651c7df625831fd369eecc5ec0e9532ac98921138b1c4fbc8de96e`)
- **`linux-x64`**: `@ffmpeg-installer/linux-x64@4.1.0` (`23,070,854 B`, SHA-256 `b836abe532912ae6c3388dbe713952af293a3d005fc9e4d34d52f14da99dda71`) + `@ffprobe-installer/linux-x64@5.2.0` (`28,996,468 B`, SHA-256 `8b6b2e34bad5ea7cfbe1914185145f514f620f24203a1a421e8d00a698bf8e61`)

In compliance with the [FFmpeg Legal Checklist](https://www.ffmpeg.org/legal.html):

1. **Clear License Identification & GPL Compatibility**:
   - **vibit** itself is licensed under **`GPL-3.0-only`**, which is compatible with both `LGPL-2.1-or-later` and `GPL-3.0-or-later` FFmpeg builds (including builds configured with `--enable-gpl` and `libx264`).
   - Required codecs verified by `ManagedToolchainManager`: `libx264`, `libvpx-vp9` (encoder & RGBA alpha decoder), `prores_ks`, `aac`, and `pcm_s24le`.
2. **On-Disk License, Receipt & Build Configuration Persistence (`LICENSES/` & `receipt.json`)**:
   - Every managed toolchain installation persists `receipt.json` plus the following files in both `~/.vibit/toolchains/motion/<version>/LICENSES/` and `~/.vibit/toolchains/motion/LICENSES/`:
     - `FFMPEG-LICENSE.txt` — exact `GPL-3.0-or-later` license notice and attribution for the installed FFmpeg/FFprobe binaries;
     - `ffmpeg-buildconf.txt` — exact `ffmpeg -version` and `ffmpeg -buildconf` configure flags of the installed binary;
     - `CHROMIUM-LICENSE.txt` — exact upstream `LICENSE.headless_shell` / `BSD-3-Clause` Chromium notice extracted from the Chrome Headless Shell archive;
     - `SOURCES.json` — exact upstream source archive URLs (`https://ffmpeg.org/releases/ffmpeg-4.4.1.tar.xz` and `https://chromium.googlesource.com/chromium/src/+/refs/tags/159.0.8154.112`), manifest version (`2026.12.1`), download URLs, and verified SHA-256 digests of all installed components.
3. **Corresponding Source Availability**:
   - Official upstream FFmpeg source tarballs are referenced directly at `https://ffmpeg.org/releases/ffmpeg-4.4.1.tar.xz` in `DEFAULT_MOTION_TOOLCHAIN_MANIFEST` and `SOURCES.json`. Any custom mirror configured via `VIBIT_MOTION_TOOLCHAIN_MANIFEST_URL` hosting precompiled `ffmpeg` / `ffprobe` binaries MUST publish and retain the exact matching FFmpeg source tarball for at least three (3) years in accordance with GPLv3 Section 6.
4. **Trademark Attribution**:
   - FFmpeg is a trademark of Fabrice Bellard, originator of the FFmpeg project (`https://www.ffmpeg.org/`).

---

## 4. Headless Browser (Google Chrome for Testing `chrome-headless-shell`) Notice

Tier B headless frame capture and `visualSweep` layout inspection use pinned **Google Chrome for Testing (`159.0.8154.112`) `chrome-headless-shell`** archives (`https://storage.googleapis.com/chrome-for-testing-public/159.0.8154.112/<platform>/chrome-headless-shell-<platform>.zip`, invoked as a separate OS child process via `puppeteer-core`; system `.app/Contents/MacOS/` browser fallback when enabled preserves full macOS CFBundle / Seatbelt bundle hierarchy):

- **`darwin-arm64` (`mac-arm64`)**: `105,866,992 B`, SHA-256 `8f64b835cbc04ab0a6f6cf014fcf5b1acd97bc386045e96d5e3d8fddc9714a54`
- **`darwin-x64` (`mac-x64`)**: `112,225,692 B`, SHA-256 `07deeee4d25bd2e561f7c5c215dd777e0d691f2088956f73d473323a8d3075a8`
- **`win32-x64` (`win64`)**: `130,120,919 B`, SHA-256 `7ad3b156ffc0c19e6cb6ecb2767c00b4d97496425d1792688e1a98bed58e8ccd`
- **`linux-x64` (`linux64`)**: `131,970_436 B` (`131,970,436 B`), SHA-256 `698e182d4e1144476a76e1453057a7cd8b4a5532270ff8813942df620b02a802`
- Copyright The Chromium Authors. Licensed under the **BSD-3-Clause** license (`LICENSE.headless_shell` / `https://chromium.googlesource.com/chromium/src/+/main/LICENSE`, source tag `https://chromium.googlesource.com/chromium/src/+/refs/tags/159.0.8154.112`), extracted and persisted in `~/.vibit/toolchains/motion/<version>/LICENSES/CHROMIUM-LICENSE.txt` and `~/.vibit/toolchains/motion/LICENSES/CHROMIUM-LICENSE.txt`.

---

## 5. GSAP Standard "No Charge" License vs. MIT / Apache-2.0 WAAPI `FrameAdapter` Notice

### 5.1 GSAP Standard "No Charge" License Boundary

**GSAP** (GreenSock / Webflow) is governed by the **GSAP Standard "No Charge" License** (`https://gsap.com/community/standard-license/`). While free for end-user web sites, video compositions, and AI-generated project code, the GSAP Standard License restricts embedding GSAP inside **visual no-code animation editors or website builders that compete with Webflow's visual no-code animation building capabilities** without prior written permission from GreenSock / Webflow.

### 5.2 vibit Product, Code & Open `FrameAdapter` Guardrails

1. **No Embedded GSAP in Core Distribution & Clear Editing Boundary**:
   - **vibit** does **not** bundle `gsap` as a runtime dependency of `@antielement/motion-engine`, `@antielement/daemon`, or `@antielement/desktop`, and **vibit** is not a no-code keyframe website builder.
   - By default, `MotionWorkbench` edits **standard HyperFrames HTML timeline attributes** (`data-start`, `data-duration`, `data-track-index`, media trim offsets, audio volume, caption cues, text content, and CSS custom properties) and records spatiotemporal comments; expressive choreography and code-level animation scripts live in the user's local project directory and are authored by the user's external AI coding host (Antigravity or OpenAI Codex).
2. **100% MIT / Apache-2.0 `FrameAdapter` Alternative (Pure WAAPI / MIT Engines)**:
   - `@hyperframes/core@0.10.81` decouples deterministic frame scrubbing through its open `FrameAdapter` / `window.__timelines` contract (`{ duration(), seek(timeSeconds, suppressEvents), pause() }`).
   - Both `<hyperframes-player>` and `@hyperframes/producer` render compositions authored with a **zero-dependency pure Web Animations API (`WAAPI`) `window.__timelines` adapter** (or 100% MIT-licensed engines such as Anime.js v4 or Motion wrapped in `{ duration, seek, pause }`), documented in `plugin/skills/motion-video/references/gsap-and-transitions.md`.
3. **Commercial Distribution Gate**:
   - Prior to enabling or commercially distributing any bundled visual GSAP AST keyframe-authoring capability, verify applicability against the active GSAP / Webflow license terms or obtain written confirmation from GreenSock / Webflow.
