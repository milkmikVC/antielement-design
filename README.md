<div align="center">
  <img src="apps/desktop/build/icon.svg" alt="Antielement Design" width="84" height="84" />
  <h1>Antielement Design</h1>
  <p>
    <strong>Claude Design for Antigravity</strong> — a minimalist, local-first visual design studio.
  </p>
  <p>
    <img src="https://img.shields.io/badge/version-0.1.1-111318?style=flat-square" alt="Version 0.1.1" />
    <img src="https://img.shields.io/badge/platform-macOS%20arm64-374151?style=flat-square" alt="Platform macOS arm64" />
    <img src="https://img.shields.io/badge/license-GPL--3.0-c86446?style=flat-square" alt="License GPL-3.0" />
  </p>
</div>

**Antielement Design** brings the **Claude Design** workflow to **Antigravity** — inspired by Claude Design and open-source local-first studio tools, stripped down to a quiet, distraction-free macOS canvas.

Instead of trapping UI concepts inside chat code blocks or building a second AI chat window with separate API keys inside your design tool, **Antigravity stays your sole AI brain**. Every layout, design system, and comment lives as plain local files on your machine, ready to inspect, tweak, and ship.

<p align="center">
  <img src="docs/assets/screenshot-canvas.png" alt="Antielement Design minimalist multi-artboard canvas" width="100%" />
</p>

## Why Antielement Design

- **Radical Minimalism, Zero Clutter**: A calm light-mode workspace with no bloated sidebars, nested chrome, or duplicate chat drawers — just a single floating capsule (`Cursor / Hand / Comment`) and total focus on the work.
- **Side-by-Side Exploration & Prototype Play**: Compare full-resolution `1440px` desktop or `390px` mobile directions on one dot-grid canvas, or switch to distraction-free **Prototype View** (`Fill` / `Fit`) and interactive **Play** mode in a single click.
- **Instant Visual Tweaks, Zero Tokens**: Click any element on the canvas to fine-tune typography, spacing, colors, and layout parameters directly — changes apply immediately and write straight back to local HTML without spending a single token.
- **Pin Comments, Iterate with Antigravity**: Drop pin comments onto any artboard element and run `/design-comments` in Antigravity for surgical updates that preserve your manual visual tweaks.
- **Drop-In Import & One-Click Export**: Drag and drop Claude Design `.html` or `.zip` bundles into your studio, or export crisp `1x`/`2x` PNGs, PDFs, and standalone HTML packages in one click.
- **Local-First by Design**: Your `DESIGN.md` tokens, HTML artboards, and comments stay readable and versionable under `~/.antielement-design/` — no cloud lock-in, and your app repository stays clean.

<p align="center">
  <img src="docs/assets/screenshot-home.png" alt="Antielement Design distraction-free home gallery" width="100%" />
</p>

## How It Flows

1. **Prompt in Antigravity** — Ask Antigravity to extract a `DESIGN.md` from your codebase or explore 2–3 contrasting directions. The desktop studio opens automatically to your new canvas.
2. **Refine on the Canvas** — Pan across options side by side, adjust spacing or typography directly with zero tokens, or pin comments wherever something needs structural rework.
3. **Iterate & Ship** — Run `/design-comments` in Antigravity to resolve pinned feedback cleanly, then export assets or bring the finalized HTML/CSS straight into production.

## Quick Start (macOS)

> [!NOTE]
> Release `0.1.1` targets **macOS (Apple Silicon / `arm64`)**. Cross-platform builds are planned for future releases.

### Desktop App (`.dmg`)

1. Download and open the macOS `arm64` `.dmg`, then drag **Antielement Design.app** into **Applications**.
2. Launch **Antielement Design**.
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
> - `Extract a DESIGN.md design system from this repository and save it to Antielement Design.`
> - `/design-comments Inspect and resolve all open comments on the active Artifact.`

<details>
<summary>For Developers — Skills, Architecture & Workspace Commands</summary>

### Bundled Antigravity Skills

| Skill | Purpose |
| --- | --- |
| `design-orchestrator` | Coordinates design system checks, multi-direction exploration, prototyping, comment iteration, and opening the Studio pane |
| `design-system-extract` | Scans an existing codebase or brief and saves a dual-layer `DESIGN.md` contract |
| `design-options` | Places 2–3 distinct `1440px` / `390px` layout directions side by side on one artifact canvas |
| `frontend-prototype` | Authors high-craft single-layer HTML artifacts with `/*EDITMODE-BEGIN*/` defaults and `data-dc-id` anchors |
| `design-comments` | Inspects open pinned comments on the active artifact, updates HTML surgically, and resolves addressed comments |

### Local Storage Layout

```text
~/.antielement-design/
├── daemon.json                         # Active daemon host, port, and PID
├── cache/thumbnails/                   # Disk-cached static artboard thumbnails (LRU)
└── projects/<project-id>/
    ├── manifest.json                   # Project metadata & artifact index
    ├── DESIGN.md                       # Design system tokens & aesthetic rules
    └── artifacts/<artifact-id>/
        ├── index.html                  # Single-layer canvas (<section data-ae-frame>)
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
