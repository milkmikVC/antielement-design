<div align="center">
  <img src="apps/desktop/build/icon.svg" alt="Antielement Design" width="84" height="84" />
  <h1>Antielement Design</h1>
  <p>
    Local-first visual design studio for <strong>Antigravity</strong> — pairing a multi-artboard Electron canvas with live design tweaks, inline pin comments, and <code>DESIGN.md</code> workflows.
  </p>
  <p>
    <img src="https://img.shields.io/badge/version-0.1.0-111318?style=flat-square" alt="Version 0.1.0" />
    <img src="https://img.shields.io/badge/platform-macOS%20arm64-374151?style=flat-square" alt="Platform macOS arm64" />
    <img src="https://img.shields.io/badge/license-GPL--3.0-c86446?style=flat-square" alt="License GPL-3.0" />
  </p>
</div>

**Antielement Design** turns AI-generated UI work from isolated chat code blocks into an interactive, local-first design workspace. Instead of embedding a second LLM chat box or custom API keys inside the canvas app, **Antigravity acts as the sole AI brain**, local HTML/JSON/Markdown **Artifacts** act as the single source of truth on disk, and the standalone desktop studio provides a fast, zero-latency canvas for exploration, tuning, review, and export.

> [!NOTE]
> Release `0.1.0` targets **macOS (Apple Silicon / `arm64`)**. Cross-platform packaging for additional platforms is planned for a future release.

## Key Capabilities

- **Single AI Brain Architecture**: Keep Antigravity as your only AI interface. The desktop app focuses purely on visual canvas manipulation, side-by-side inspection, and review—with no duplicate chat UI or separate model keys.
- **Canvas Overview & Prototype View**: Switch seamlessly between a pan-and-zoom multi-artboard overview and a focused single-page **Prototype View** (`Fill` / `Fit`) with artboard switching and interactive **Play** mode.
- **Zero-Token Live Tweaks (`EDITMODE`)**: Adjust typography, spacing, colors, and `/*EDITMODE-BEGIN*/` parameters directly in the studio; changes update the live sandboxed DOM immediately and write back cleanly to local HTML without spending tokens.
- **Pinned Canvas Comments Loop**: Drop pin comments anchored to specific artboards and `data-dc-id` elements, sync them to Antigravity via `comments.json` or the MCP App preview pane, and resolve them with `/design-comments`.
- **Native Offscreen Export**: Export single artboards as **PNG (`1x` / `2x`)**, **PDF**, or standalone **HTML**, or export multi-artboard **PDF** / **PNG `.zip`** / full artifact source bundles including `DESIGN.md`.
- **Claude Design Bundle Import**: Drag and drop or import `.html`, `.zip`, or bundle directories with automatic inline asset resolution and optional `DESIGN.md` extraction.
- **Local-First Storage**: All projects, `DESIGN.md` contracts, artboard HTML, and comments live under `~/.antielement-design/` so your application repository stays clean.

## Architecture

```mermaid
flowchart LR
  subgraph AGY["Antigravity Host"]
    Plugin["AGY Plugin<br/>(skills + studio MCP)"]
    Pane["MCP App Aux Pane<br/>(studio-pane.html)"]
  end

  subgraph Core["Local Core (~/.antielement-design)"]
    Daemon["Local Daemon<br/>(HTTP API + WebSocket)"]
    Store[("Artifact Store<br/>DESIGN.md · index.html · comments.json")]
  end

  subgraph App["macOS Desktop App (Electron)"]
    Canvas["Canvas Overview · Prototype View<br/>Live Tweaks · Pin Comments · Native Export"]
  end

  Plugin <-- "stdio MCP" --> Daemon
  Plugin -. "ui://antielement/studio-pane.html" .-> Pane
  Daemon <--> Store
  Daemon <-- "HTTP + WS" --> Canvas
```

See [docs/architecture/overview.md](docs/architecture/overview.md) and [docs/architecture/artifact-and-protocol.md](docs/architecture/artifact-and-protocol.md) for system boundaries, protocol contracts, and Architecture Decision Records.

## Quick Start (macOS)

### Option 1: Packaged Desktop App (`.dmg`)

1. Download and mount the macOS `arm64` `.dmg`, then drag **Antielement Design.app** into **Applications**.
2. Launch **Antielement Design**.
3. Click **Start from Antigravity** in the top bar and select **Install Plugin** to copy the bundled zero-dependency plugin into `~/.gemini/config/plugins/antielement-design`.

> [!IMPORTANT]
> **Restart Antigravity** (or open a fresh window) after installing or updating the plugin so Antigravity loads the `studio` MCP server and design skills.

### Option 2: Run from Source

**Prerequisites:**

- macOS (`arm64` recommended)
- Node.js `22+`
- `pnpm@11` (matching `packageManager` in `package.json`)

```bash
git clone git@github.com:milkmikVC/antielement-design.git
cd antielement-design

pnpm install
pnpm build
pnpm dev:desktop
```

When running from source, you can still use **Start from Antigravity -> Install Plugin** inside the Electron app to install the built plugin bundle (`plugin/`) into `~/.gemini/config/plugins/antielement-design`.

## Using with Antigravity

Once the plugin is installed and connected, Antigravity exposes the `studio` MCP tools alongside five specialized design skills:

| Skill | Purpose |
| --- | --- |
| `design-orchestrator` | Coordinates design system checks, multi-direction exploration, prototyping, comment iteration, and opening the Studio pane |
| `design-system-extract` | Scans an existing codebase or brief and saves a dual-layer `DESIGN.md` contract |
| `design-options` | Places 2–3 distinct `1440px` / `390px` layout directions side by side on one artifact canvas |
| `frontend-prototype` | Authors high-craft single-layer HTML artifacts with `/*EDITMODE-BEGIN*/` defaults and `data-dc-id` anchors |
| `design-comments` | Inspects open pinned comments on the active artifact, updates HTML surgically, and resolves addressed comments |

> [!TIP]
> Try starting an Antigravity conversation with one of these prompts:
> - `Call get_daemon_status and list_projects first, then use design-options to explore 2 contrasting 1440px directions for a settings dashboard.`
> - `Extract a dual-layer DESIGN.md design system from this repository and save it via upsert_design_system.`
> - `/design-comments Inspect and resolve all open comments on the active Artifact.`

## Project Structure & Local Data Layout

### Monorepo Layout

| Path | Responsibility |
| --- | --- |
| `apps/desktop` | Electron main process, native offscreen exporter, thumbnail cache, and React/Tailwind renderer (`electron-vite` + `electron-builder`) |
| `packages/daemon` | Local HTTP + WebSocket daemon, filesystem artifact store, Claude Design bundle importer, and `EDITMODE` patcher |
| `packages/shared` | Shared TypeScript types, `~/.antielement-design` path helpers, `EDITMODE` parser, and browser-safe `APP_VERSION` / changelog module |
| `plugin/` | Antigravity plugin manifest, `start-mcp.sh` launcher, `skills/`, bundled standalone `mcp-server` (`esbuild`), and `studio-pane.html` |
| `scripts/` | Single-source-of-truth version & changelog synchronization (`version-manager.mjs`) |
| `docs/` | Product vision, architecture overview, protocol contracts, ADRs, and implementation status ([docs/README.md](docs/README.md)) |

### Local Storage Layout

```text
~/.antielement-design/
├── daemon.json                         # Active daemon host, port, and PID
├── cache/
│   └── thumbnails/                     # Disk-cached static artboard thumbnails (LRU)
└── projects/
    └── <project-id>/
        ├── manifest.json               # Project metadata, optional workspacePath, artifact index
        ├── DESIGN.md                   # Project design system tokens & aesthetic rules
        └── artifacts/
            └── <artifact-id>/
                ├── index.html          # Single-layer HTML canvas with <section data-ae-frame> frames
                └── comments.json       # Pinned inline comments queue
```

## Development & Release Workflow

| Command | Description |
| --- | --- |
| `pnpm build` | Build `@antielement/shared`, `@antielement/daemon`, `@antielement/mcp-server` (server + UI), and `@antielement/desktop` |
| `pnpm typecheck` | Run strict TypeScript typechecking across all workspace packages |
| `pnpm test` | Run all Vitest unit and end-to-end integration suites |
| `pnpm dev:desktop` | Launch Electron desktop studio in development mode |
| `pnpm dev:daemon` | Run the local daemon standalone with `tsx` |
| `pnpm version:sync` | Sync root `package.json` version and `CHANGELOG.md` across all manifests and `@antielement/shared/version` |
| `pnpm version:check` | Verify zero version/changelog drift across packages and plugin manifests (enforced before packaging) |
| `pnpm release:prepare <semver>` | Bump version, promote `CHANGELOG.md` release notes, and run `version:sync` |
| `pnpm dist:mac` | Verify version sync, build all packages, and create the macOS `arm64` `.dmg` in `apps/desktop/release/` |
