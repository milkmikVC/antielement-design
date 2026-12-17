<div align="center">
  <img src="apps/desktop/build/icon.svg" alt="Antielement Design" width="84" height="84" />
  <h1>Antielement Design</h1>
  <p>
    <strong>From Claude Design. More than Claude Design.</strong><br />
    A dedicated, open-source, local-first visual design studio for <strong>Antigravity</strong> &amp; <strong>ChatGPT (Codex)</strong> on macOS &amp; Windows.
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

**Antielement Design** brings the **Claude Design** multi-artboard workflow into a fast, local-first desktop canvas built for **Antigravity** and **ChatGPT (Codex)** — native to **Apple Silicon macOS** and **Windows**.

No second AI chat box, no extra design subscriptions, no BYOK API keys, and no third-party relays. **Your existing AI host stays your sole AI brain**, powered directly by the Google or OpenAI subscription you already use. Everyday typography, color, spacing, and layout tweaks save straight to local HTML with **zero token cost**, while every artboard, design system, custom font, and comment lives strictly as plain files on your machine — **GPL-3.0 open source, zero sign-in, and 100% local privacy**.

<p align="center">
  <img src="docs/assets/screenshot-canvas.png" alt="Antielement Design multi-artboard visual canvas" width="100%" />
</p>

## Highlights

- **Dual AI Host Native Support (Antigravity + ChatGPT / Codex) — Zero BYOK**: Connect **Antigravity** and/or **ChatGPT (Codex)** (desktop app, CLI, and IDE extension) with one click from **AI Connections** — zero edits to your global `AGENTS.md`. Both hosts share the same local projects, Design Systems, custom fonts, and 4-layer locks, with side-pane integration, host-tagged live editing badges, and one-click **Copy prompt for AI** from canvas comments.
- **1:1 Live Webpage Capture & Surgical Tailwind Redesign**: Stop hand-copying existing apps into mockups. Capture any running page 1:1 via built-in headless capture, source-driven mock capture (previewing auth-gated pages without touching real credentials), a drag-and-drop **Bookmarklet**, or the bundled open-source **Chrome / Edge Extension** (`activeTab`-only). Compare a locked 1:1 `baseline` alongside an editable `proposal`, surgically update target sections using your codebase's real Tailwind classes (with explicit per-repo build authorization), and link multiple repos with automatic Git worktree matching.
- **On-Demand AI Display Font Forge (`.ttf` + `.woff2`)**: Forge copyright-clean display typefaces — English display alphabets (`A–Z & !`, expandable to `a–z` / `0–9`) and on-demand Chinese Hero title subsets (`8–16` chars per batch, auto-merged across batches) — starting from verified SIL OFL open-source skeletons with built-in commercial license risk checks. Compiles locally with zero Python dependencies, hot-injects straight into your canvas, and exports ready-to-use `.ttf` + `.woff2` + CSS + license bundles in one click.
- **High-Craft Multi-Artboard Canvas & Live Collaboration**: Compare `1440px` desktop or `390px` mobile artboards side by side with GPU-smooth pan & zoom, 50-step Undo/Redo, right-click actions (**Copy as PNG**, **Copy HTML**, copy/paste styles, reorder, wrap), **Single Artboard View** (`Fill` / `Fit`), and interactive **Play** mode. AI updates show real-time Agent progress and skeleton animations while preserving your viewport, manual style tweaks, and unopened historical canvases.
- **12 Curated Built-In Fonts + Live Searchable Font Picker**: Ships ready with 7 offline English fonts (`Google Sans`, `Inter`, `Plus Jakarta Sans`, `Space Grotesk`, `Playfair Display`, `Instrument Serif`, `JetBrains Mono`) and 5 on-demand Chinese fonts (`MiSans`, `Noto Sans SC`, `Noto Serif SC`, `LXGW WenKai`, `Smiley Sans`), unified with workspace-injected, AI-forged, and system fonts with hover preview.
- **Structured Design Systems & 4-Layer Lock Governance**: Extract palettes, type scales, tokens, component previews, and `DESIGN.md` contracts into a dedicated **Design System Sidebar** with visual token editors. Lock entire Design Systems, Artifacts, Artboards, or individual Elements — enforced across both the desktop UI and AI host writes.
- **Pinned Comments, Compressed Archiving & Native Export**: Drop pin comments anywhere (resolved notes auto-hide with quick visibility toggles), compress inactive designs to save disk space, import Claude Design `.html` / `.zip` bundles, export `1x`/`2x` PNG, PDF, HTML, or ZIP archives, and update in-app on both macOS and Windows.

<p align="center">
  <img src="docs/assets/screenshot-design-system.png" alt="Antielement Design structured Design System sidebar and token canvas" width="100%" />
</p>

<p align="center">
  <img src="docs/assets/screenshot-home.png" alt="Antielement Design home gallery" width="100%" />
</p>

## Core Workflows

| Workflow | How It Works |
| --- | --- |
| **Explore New Directions** | Ask Antigravity or Codex to generate 2–3 contrasting `1440px` / `390px` artboards inside one canvas, compare side by side, tweak styles locally at zero token cost, and lock finished sections. |
| **Redesign Existing Apps 1:1** | Capture your live localhost or logged-in page via MCP or **Home → Capture** (Bookmarklet / Chrome Extension), link your repository in **Linked repos**, and let AI surgically edit target sections using your real Tailwind tokens against a locked 1:1 baseline. |
| **Extract & Evolve Design Systems** | Scan an existing codebase or brand brief into a structured Design System v2 package + `DESIGN.md`, visually fine-tune tokens in the sidebar, and lock it once finalized. |
| **Forge Custom Hero Fonts** | Ask AI to craft an original English display cut or Chinese Hero title subset from SIL OFL skeletons, preview live on the canvas, and export the `.ttf` + `.woff2` + license package directly from **Font Picker**. |
| **Close the Loop with Comments** | Pin comments directly on elements, then run `/design-comments` (Antigravity), `$design-comments` (Codex), or click **Copy prompt for AI** in the Notes drawer for surgical revisions without overwriting manual edits. |

## Quick Start

### 1. Install the Desktop App

- **macOS (Apple Silicon / `arm64`)**: Download the `.dmg` from [GitHub Releases](https://github.com/milkmikVC/antielement-design/releases/latest) (or [antielement-design.com](https://antielement-design.com/)) and drag **Antielement Design.app** into **Applications**.
- **Windows (`x64`)**: Download `Antielement-Design-Setup-<version>-x64.exe` from [GitHub Releases](https://github.com/milkmikVC/antielement-design/releases/latest) (or [antielement-design.com](https://antielement-design.com/)) and run the installer.

> [!NOTE]
> - **macOS**: Builds are locally ad-hoc signed (not notarized with a paid Apple Developer ID). On first launch, open **System Settings → Privacy & Security → Open Anyway**, or run `xattr -dr com.apple.quarantine "/Applications/Antielement Design.app"`.
> - **Windows**: Builds are currently unsigned, so Windows Defender SmartScreen may show an unknown publisher warning on first run — click **More info → Run anyway**. Subsequent updates can be checked and applied in-app on both platforms.

### 2. Connect Your AI Host(s)

Launch **Antielement Design** and click **Connect AI** (or **AI Hosts**) in the top bar:

- **Antigravity**: Open the **Antigravity** tab and click **Install Plugin** to install the bundled plugin into `~/.gemini/config/plugins/antielement-design` (`%USERPROFILE%\.gemini\config\plugins\antielement-design` on Windows), then **restart Antigravity** (or open a new window).
- **ChatGPT (Codex)**: Open the **ChatGPT (Codex)** tab and click **Install Plugin** to register the native local Codex plugin (supports ChatGPT/Codex desktop, Codex CLI, and IDE extension without modifying `~/.codex/AGENTS.md`), then start a new thread and mention `@Antielement Design`.

> [!IMPORTANT]
> After installing or auto-updating a plugin, **restart Antigravity** or **start a new Codex thread** so your AI host loads the latest `studio` MCP tools and skills.

### 3. Optional: Capture Logged-In Pages from Your Browser

Click **Capture** on the Home toolbar to send any open webpage straight to your local canvas over `127.0.0.1`:

- **Bookmarklet**: Drag **Capture to Antielement** to your bookmarks bar for instant one-click capture on `localhost` dev servers.
- **Chrome / Edge Extension**: Click **Open folder** to load the bundled open-source MV3 extension (`activeTab`-only, zero remote telemetry) via `chrome://extensions` → **Developer mode** → **Load unpacked** — works on HTTPS and strict-CSP logged-in pages.

> [!TIP]
> Ready-to-try prompts (prefix with `@Antielement Design` in ChatGPT / Codex):
> - `Explore 2 contrasting 1440px directions for a calm SaaS billing page in Antielement Design.`
> - `Capture http://localhost:3000 1:1 in Antielement Design and redesign only the top metrics section using our Tailwind tokens.`
> - `Forge a custom high-contrast serif display font for our landing page hero headline and apply it on the canvas.`
> - `/design-comments` *(Antigravity)* or `$design-comments` *(Codex)* — `Inspect and resolve all open comments on the active Artifact.`

### Run from Source

Requires macOS (`arm64` recommended) or Windows (`x64`), Node.js `22+`, and `pnpm@11`.

```bash
git clone git@github.com:milkmikVC/antielement-design.git
cd antielement-design
pnpm install && pnpm build
pnpm dev:desktop
```

<details>
<summary>For Developers — Bundled Skills, Local Storage &amp; Workspace Commands</summary>

### Bundled AI Host Skills (Shared by Antigravity &amp; Codex)

| Skill | Purpose |
| --- | --- |
| `design-orchestrator` | Coordinates daemon checks, multi-repo / worktree project matching, Design System gates, 1:1 live capture &amp; surgical redesign, canvas ownership rules, comment loops, and opening the Studio pane |
| `design-system-extract` | Scans an existing codebase or brief and saves a structured Design System v2 package + `DESIGN.md` contract |
| `design-options` | Places 2–3 distinct `1440px` / `390px` artboard directions side by side on one artifact canvas |
| `frontend-prototype` | Authors responsive single-layer HTML artboards with `/*EDITMODE-BEGIN*/` defaults and `data-dc-id` anchors |
| `design-comments` | Inspects open pinned comments on the active artifact, updates unlocked HTML surgically while preserving manual style overrides, and resolves addressed comments |
| `custom-font` | Designs, license-audits, compiles, and hot-injects copyright-clean AI display fonts (`.ttf` + `.woff2`) across Antigravity and Codex |
| `custom-icons` | Create and refine project icons, select individual versions, apply them to a canvas and export named SVG or PNG files |

### Local Storage Layout

```text
~/.antielement-design/
├── daemon.json                         # Public daemon discovery metadata (host, port, PID, protocol)
├── daemon-control.json                 # Local-only control secret (0600, never exposed to AI hosts)
├── daemon.lock                         # Exclusive startup lock preventing split-brain daemons
├── settings.json                       # Global studio settings & per-repo Tailwind build trust
├── runtime/                            # Host-agnostic shared Studio MCP runtime
├── codex-marketplace/                  # Local native Codex plugin marketplace
├── cache/thumbnails/                   # Disk-cached static artboard thumbnails (LRU)
└── projects/<project-id>/
    ├── manifest.json                   # Project metadata, linked repos/worktrees, locks & index
    ├── DESIGN.md                       # Design system tokens & aesthetic rules
    ├── design-system/                  # Structured Design System v2 package (tokens, specs, assets)
    ├── fonts/                          # Injected & AI-forged workspace fonts (+ _forge/ job artifacts)
    ├── icons/                          # Icon jobs, approved versions, previews and ZIP exports
    ├── archives/                       # Compressed archived artifact bundles
    └── artifacts/<artifact-id>/
        ├── index.html                  # Single-layer canvas (<section data-ae-frame>)
        ├── locks.json                  # Artboard & element lock state
        └── comments.json               # Pinned inline comments queue
```

### Monorepo Commands

| Command | Description |
| --- | --- |
| `pnpm build` | Build `@antielement/shared`, `@antielement/font-forge`, `@antielement/icon-forge`, `@antielement/daemon`, `@antielement/mcp-server`, and `@antielement/desktop` |
| `pnpm typecheck` | Run strict TypeScript typechecking across all workspace packages |
| `pnpm test` | Run all Vitest unit and end-to-end integration suites |
| `pnpm dev:desktop` | Launch the Electron desktop studio in development mode |
| `pnpm dev:daemon` | Run the local daemon standalone with `tsx` |
| `pnpm version:check` | Verify zero version/changelog drift across all packages, browser extension, and plugin manifests |
| `pnpm dist:mac` | Build and package macOS `arm64` `.dmg`, `.zip`, and `checksums.sha256` |
| `pnpm dist:win` | Build and package Windows `x64` NSIS `.exe` installer and checksum manifest |

See [docs/architecture/overview.md](docs/architecture/overview.md), [docs/README.md](docs/README.md), and [packages/browser-extension/README.md](packages/browser-extension/README.md) for architecture boundaries, ADRs, and security details.

</details>
