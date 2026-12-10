<div align="center">
  <img src="apps/desktop/build/icon.svg" alt="Antielement Design" width="84" height="84" />
  <h1>Antielement Design</h1>
  <p>
    <strong>From Claude Design. More than Claude Design.</strong><br />
    A dedicated, open-source, local-first visual design canvas for <strong>Antigravity</strong> on macOS &amp; Windows.
  </p>
  <p>
    <a href="https://antielement-design.com/"><img src="https://img.shields.io/badge/website-antielement--design.com-c86446?style=flat-square" alt="Website" /></a>
    <a href="https://github.com/milkmikVC/antielement-design/releases/latest"><img src="https://img.shields.io/github/v/release/milkmikVC/antielement-design?label=release&color=111318&style=flat-square" alt="Latest Release" /></a>
    <img src="https://img.shields.io/badge/platform-macOS%20arm64%20%7C%20Windows%20x64-374151?style=flat-square" alt="Platform macOS arm64 | Windows x64" />
    <img src="https://img.shields.io/badge/license-GPL--3.0-16804d?style=flat-square" alt="License GPL-3.0" />
  </p>
  <p>
    <a href="https://antielement-design.com/">Website</a> ·
    <a href="https://github.com/milkmikVC/antielement-design/releases/latest">Download</a> ·
    <strong>English</strong> ·
    <a href="README.zh-CN.md">简体中文</a>
  </p>
</div>

**Antielement Design** brings the **Claude Design** workflow into a dedicated, local-first desktop canvas built for **Antigravity** — available for **Apple Silicon macOS** and **Windows**.

No second AI chat box, no extra design subscriptions, no BYOK API keys, and no sketchy third-party relays. **Antigravity stays your sole AI brain**, running directly on your existing Google subscription. Everyday spacing, font, color, and layout tweaks execute locally with **zero quota spent**, while every artboard, design system, and comment stays strictly as plain files on your machine — **GPL-3.0 open source, zero sign-in, and 100% local privacy**.

<p align="center">
  <img src="docs/assets/screenshot-canvas.png" alt="Antielement Design minimalist multi-artboard canvas" width="100%" />
</p>

## Why Antielement Design

- **Runs Directly on Your Antigravity Quota — Goodbye BYOK**: Powered by your existing Google subscription with no API keys or extra software plans. Routine typography, color, spacing, and radius adjustments save straight back to local HTML instantly with zero token cost.
- **Curated Claude Design Specs & Built-In Skills**: Ships with curated anti-slop design craft guidelines and progressive skills so your Gemini models understand real visual hierarchy, typography, and design-system contracts — continuously refined by your canvas feedback.
- **Instant Multi-Artboard Canvas & Live Agent Collaboration**: Compare `1440px` desktop or `390px` mobile artboards side by side with GPU-smooth pan & zoom, 50-step Undo/Redo, right-click actions (**Copy as PNG**, **Copy HTML**, copy/paste styles, reorder, wrap), **Single Artboard View** (`Fill` / `Fit`), and interactive **Play** mode. AI iterations display live Agent progress and target artboard skeleton animations while preserving your viewport and manual style tweaks.
- **12 Curated Built-In Fonts + Workspace Font Injection**: Ready-to-use live searchable font picker with 7 bundled offline English fonts (`Google Sans`, `Inter`, `Plus Jakarta Sans`, `Space Grotesk`, `Playfair Display`, `Instrument Serif`, `JetBrains Mono`) and 5 on-demand Chinese fonts (`MiSans`, `Noto Sans SC`, `Noto Serif SC`, `LXGW WenKai`, `Smiley Sans`), plus project/artifact font injection via MCP with instant hover preview.
- **Structured Design Systems & 4-Layer Lock Governance**: Browse extracted palettes, type scales, tokens, component previews, and `DESIGN.md` specs in a dedicated **Design System Sidebar** with visual token editing. Lock entire Design Systems, Artifacts, Artboards, or individual Elements — enforced in both the desktop UI and the local daemon / MCP server.
- **Pinned Comments, Compressed Archiving & Native Export**: Drop pin comments anywhere (resolved comments auto-hide with quick visibility toggles) and run `/design-comments` in Antigravity for surgical updates. Compress inactive artifacts to save disk space, drop in Claude Design `.html` / `.zip` bundles, export `1x`/`2x` PNG, PDF, HTML, or ZIP archives, and update in-app on both macOS and Windows.
- **Open Source, Zero Sign-In, 100% Local Privacy**: GPL-3.0 open source with no paywalls, no account registration, and no cloud workspace lock-in — your designs never leave your computer.

<p align="center">
  <img src="docs/assets/screenshot-design-system.png" alt="Antielement Design structured Design System sidebar and token canvas" width="100%" />
</p>

<p align="center">
  <img src="docs/assets/screenshot-home.png" alt="Antielement Design distraction-free home gallery" width="100%" />
</p>

## How It Flows

1. **Prompt in Antigravity** — Ask Antigravity to extract a structured Design System from your codebase or explore 2–3 contrasting artboards. The desktop canvas opens automatically and streams live Agent editing states.
2. **Refine & Lock on the Canvas** — Compare directions side by side, tweak fonts, spacing, and colors locally with zero quota spent, lock finished artboards or elements, and pin comments wherever structural rework is needed.
3. **Iterate & Ship** — Run `/design-comments` in Antigravity to resolve pinned feedback cleanly without touching locked areas or overwriting manual style tweaks, then export assets or ship the finalized HTML/CSS directly to production.

## Quick Start

### macOS (Apple Silicon / `arm64`)

1. Download the `.dmg` installer from [GitHub Releases](https://github.com/milkmikVC/antielement-design/releases/latest) (or [antielement-design.com](https://antielement-design.com/)) and drag **Antielement Design.app** into **Applications**.
2. Launch **Antielement Design**, click **Start from Antigravity** in the top bar, and choose **Install Plugin** to install the bundled zero-dependency plugin into `~/.gemini/config/plugins/antielement-design`.

> [!NOTE]
> macOS builds are locally ad-hoc signed (not notarized with a paid Apple Developer ID). On first launch, open **System Settings → Privacy & Security** and click **Open Anyway**, or run:
> ```bash
> xattr -dr com.apple.quarantine "/Applications/Antielement Design.app"
> ```

### Windows (`x64`)

1. Download `Antielement-Design-Setup-<version>-x64.exe` from [GitHub Releases](https://github.com/milkmikVC/antielement-design/releases/latest) (or [antielement-design.com](https://antielement-design.com/)) and run the installer.
2. Launch **Antielement Design**, click **Start from Antigravity** in the top bar, and choose **Install Plugin** to install the bundled plugin into `%USERPROFILE%\.gemini\config\plugins\antielement-design`.

> [!NOTE]
> Windows builds are currently unsigned, so Windows Defender SmartScreen may warn about an unknown publisher on first run — click **More info → Run anyway** to proceed. Future updates can be checked and applied directly inside the app.

> [!IMPORTANT]
> **Restart Antigravity** (or open a new window) after installing or updating the plugin so Antigravity loads the latest `studio` MCP tools and design skills.

### Run from Source

Requires macOS (`arm64` recommended) or Windows (`x64`), Node.js `22+`, and `pnpm@11`.

```bash
git clone git@github.com:milkmikVC/antielement-design.git
cd antielement-design
pnpm install && pnpm build
pnpm dev:desktop
```

> [!TIP]
> Try starting an Antigravity session with one of these prompts:
> - `Explore 2 contrasting 1440px directions for a calm SaaS billing page in Antielement Design.`
> - `Extract a structured Design System from this repository and save it to Antielement Design.`
> - `/design-comments Inspect and resolve all open comments on the active Artifact.`

<details>
<summary>For Developers — Skills, Local Storage &amp; Workspace Commands</summary>

### Bundled Antigravity Skills

| Skill | Purpose |
| --- | --- |
| `design-orchestrator` | Coordinates design system checks, multi-direction exploration, prototyping, comment iteration, lock awareness, and opening the Studio pane |
| `design-system-extract` | Scans an existing codebase or brief and saves a structured Design System v2 package + `DESIGN.md` contract |
| `design-options` | Places 2–3 distinct `1440px` / `390px` artboard directions side by side on one artifact canvas |
| `frontend-prototype` | Authors high-craft single-layer HTML artifacts with `/*EDITMODE-BEGIN*/` defaults and `data-dc-id` anchors |
| `design-comments` | Inspects open pinned comments on the active artifact, updates unlocked HTML surgically, and resolves addressed comments |

### Local Storage Layout

```text
~/.antielement-design/
├── daemon.json                         # Active daemon host, port, and PID
├── settings.json                       # Global studio settings (e.g. locale preference)
├── cache/thumbnails/                   # Disk-cached static artboard thumbnails (LRU)
└── projects/<project-id>/
    ├── manifest.json                   # Project metadata, locks & artifact index
    ├── DESIGN.md                       # Design system tokens & aesthetic rules
    ├── design-system/                  # Structured Design System v2 package (tokens, specs, assets)
    ├── fonts/                          # Project-scoped injected workspace fonts
    ├── archives/                       # Compressed archived artifact bundles
    └── artifacts/<artifact-id>/
        ├── index.html                  # Single-layer canvas (<section data-ae-frame>)
        ├── locks.json                  # Artboard & element lock state
        └── comments.json               # Pinned inline comments queue
```

### Monorepo Commands

| Command | Description |
| --- | --- |
| `pnpm build` | Build `@antielement/shared`, `@antielement/daemon`, `@antielement/mcp-server`, and `@antielement/desktop` |
| `pnpm typecheck` | Run strict TypeScript typechecking across all workspace packages |
| `pnpm test` | Run all Vitest unit and end-to-end integration suites |
| `pnpm dev:desktop` | Launch the Electron desktop studio in development mode |
| `pnpm dev:daemon` | Run the local daemon standalone with `tsx` |
| `pnpm version:check` | Verify zero version/changelog drift across packages and plugin manifests |
| `pnpm dist:mac` | Build and package macOS `arm64` `.dmg`, `.zip`, and `checksums.sha256` |
| `pnpm dist:win` | Build and package Windows `x64` NSIS `.exe` installer and checksum manifest |

See [docs/architecture/overview.md](docs/architecture/overview.md) and [docs/README.md](docs/README.md) for architecture boundaries, protocol contracts, and ADRs.

</details>
