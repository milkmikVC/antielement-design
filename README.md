<div align="center">
  <img src="apps/desktop/build/icon.svg" alt="Antielement Design" width="84" height="84" />
  <h1>Antielement Design</h1>
  <p>
    <strong>Claude Design for Antigravity</strong> — a minimalist, local-first visual design studio.
  </p>
  <p>
    <img src="https://img.shields.io/badge/version-0.1.2-111318?style=flat-square" alt="Version 0.1.2" />
    <img src="https://img.shields.io/badge/platform-macOS%20arm64-374151?style=flat-square" alt="Platform macOS arm64" />
    <img src="https://img.shields.io/badge/license-GPL--3.0-c86446?style=flat-square" alt="License GPL-3.0" />
  </p>
  <p>
    <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a>
  </p>
</div>

**Antielement Design** brings the **Claude Design** workflow to **Antigravity** — inspired by Claude Design and open-source local-first studio tools, stripped down to a quiet, distraction-free macOS canvas.

Instead of trapping UI concepts inside chat code blocks or building a second AI chat window with separate API keys inside your design tool, **Antigravity stays your sole AI brain**. Every layout, design system package, and comment lives as plain local files on your machine, ready to inspect, lock, tweak, and ship.

<p align="center">
  <img src="docs/assets/screenshot-canvas.png" alt="Antielement Design minimalist multi-artboard canvas" width="100%" />
</p>

## Why Antielement Design

- **Minimalist Canvas & Bilingual UI**: A calm light-mode studio available in **English** and **Simplified Chinese** with one-click switching — keeping focus on the work with a floating control capsule, 50-step Undo/Redo (`⌘Z` / `⇧⌘Z`), and fluid GPU-accelerated pan & zoom.
- **Side-by-Side Exploration & Interactive Play**: Compare full-resolution `1440px` desktop or `390px` mobile directions on one dot-grid canvas, switch to distraction-free **Single-Page View** (`Fill` / `Fit`), or launch interactive **Play** mode directly from any artboard header.
- **Right-Click Context Menu & Direct Style Tweaks**: Right-click any frame or element to **Copy as PNG**, **Copy HTML**, **Copy / Paste properties**, reorder, flip, wrap in flex/grid, or lock — and edit typography, spacing, colors, and layout parameters straight back to HTML with zero AI tokens spent.
- **Structured Design Systems (`DESIGN.md` + Visual Tokens)**: Inspect extracted color palettes, type scales, spacing/radius tokens, component previews, and markdown specs in a dedicated **Design System Sidebar**, and live-edit foundational tokens when unlocked.
- **4-Layer Lock Governance**: Protect entire Design Systems, Artifacts, individual Artboards, or specific Elements from unintended edits (enforced both in the desktop UI and by the local daemon / MCP server).
- **Pin Comments & In-App Updates**: Drop pin comments anywhere on the canvas and run `/design-comments` in Antigravity for surgical updates that preserve manual tweaks, drop in `.html` / `.zip` Claude Design bundles, export `1x`/`2x` PNG, PDF, or HTML, and check or install macOS updates right inside the app.

<p align="center">
  <img src="docs/assets/screenshot-design-system.png" alt="Antielement Design structured Design System sidebar and token canvas" width="100%" />
</p>

<p align="center">
  <img src="docs/assets/screenshot-home.png" alt="Antielement Design distraction-free home gallery" width="100%" />
</p>

## How It Flows

1. **Prompt in Antigravity** — Ask Antigravity to extract a structured Design System from your codebase or explore 2–3 contrasting directions. The desktop studio opens automatically to your new canvas.
2. **Refine & Lock on the Canvas** — Pan across options side by side, adjust styles directly with zero tokens, right-click to copy assets or transform layout, lock finished frames/elements, or pin comments wherever structural rework is needed.
3. **Iterate & Ship** — Run `/design-comments` in Antigravity to resolve pinned feedback cleanly without touching locked areas, then export assets or bring the finalized HTML/CSS straight into production.

## Quick Start (macOS)

> [!NOTE]
> Release `0.1.2` targets **macOS (Apple Silicon / `arm64`)**. Cross-platform builds are planned for future releases.

### Desktop App (`.dmg`)

1. Download and open `Antielement Design-0.1.2-arm64.dmg` from [GitHub Releases](https://github.com/milkmikVC/antielement-design/releases/latest), then drag **Antielement Design.app** into **Applications**.
2. Launch **Antielement Design**. Future updates can be checked and applied directly inside the app via **Check for Updates**.
3. Click **Start from Antigravity** in the top bar and choose **Install Plugin** to install the bundled zero-dependency plugin into `~/.gemini/config/plugins/antielement-design`.

> [!NOTE]
> The macOS `.dmg` is locally ad-hoc signed (not notarized with a paid Apple Developer ID), so on first launch macOS may block it as from an unidentified developer. Open **System Settings → Privacy & Security** and click **Open Anyway**, or run `xattr -dr com.apple.quarantine "/Applications/Antielement Design.app"`.

> [!IMPORTANT]
> **Restart Antigravity** (or open a new window) after installing or updating the plugin so Antigravity loads the `studio` MCP tools and design skills.

### Run from Source

Requires macOS (`arm64` recommended), Node.js `22+`, and `pnpm@11`.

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
<summary>For Developers — Skills, Architecture & Workspace Commands</summary>

### Bundled Antigravity Skills

| Skill | Purpose |
| --- | --- |
| `design-orchestrator` | Coordinates design system checks, multi-direction exploration, prototyping, comment iteration, lock awareness, and opening the Studio pane |
| `design-system-extract` | Scans an existing codebase or brief and saves a structured Design System v2 package + `DESIGN.md` contract |
| `design-options` | Places 2–3 distinct `1440px` / `390px` layout directions side by side on one artifact canvas |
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
    └── artifacts/<artifact-id>/
        ├── index.html                  # Single-layer canvas (<section data-ae-frame>)
        ├── locks.json                  # Frame & element lock state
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
| `pnpm dist:mac` | Verify version sync, build all packages, and package macOS `arm64` `.dmg`, `.zip`, and `checksums.sha256` |

See [docs/architecture/overview.md](docs/architecture/overview.md) and [docs/README.md](docs/README.md) for architecture boundaries, protocol contracts, and ADRs.

</details>
