<div align="center">
  <img src="apps/desktop/build/icon.svg" alt="vibit" width="84" height="84" />
  <h1>vibit</h1>
  <p>
    <strong>Design — <em>just vibe it.</em></strong><br />
    <strong>Your own style, one touch away.</strong> An open-source, local-first AI design canvas for <strong>Codex</strong> &amp; <strong>Antigravity</strong> on macOS &amp; Windows.
  </p>
  <p>
    <a href="https://vibit.design/"><img src="https://img.shields.io/badge/website-vibit.design-2d63eb?style=flat-square" alt="Website" /></a>
    <a href="https://github.com/milkmikVC/antielement-design/releases/latest"><img src="https://img.shields.io/github/v/release/milkmikVC/antielement-design?label=release&color=111318&style=flat-square" alt="Latest Release" /></a>
    <img src="https://img.shields.io/badge/platform-macOS%20arm64%20%7C%20Windows%20x64-374151?style=flat-square" alt="Platform macOS arm64 | Windows x64" />
    <img src="https://img.shields.io/badge/license-GPL--3.0-16804d?style=flat-square" alt="License GPL-3.0" />
  </p>
  <p>
    <a href="https://vibit.design/">vibit.design</a> ·
    <a href="https://vibit.design/#i-why">Interactive Demo</a> ·
    <a href="https://github.com/milkmikVC/antielement-design/releases/latest">Download</a> ·
    <strong>English</strong> ·
    <a href="README.zh-CN.md">简体中文</a>
  </p>
</div>

**vibit** *(formerly Antielement Design)* is a whole new way to design, built for real style. Connected natively to **Codex** (`ChatGPT / Codex` desktop, CLI, and IDE extension) and **Antigravity**, it lets you compare multiple prototypes on one canvas, craft custom **`.ttf` / `.woff2` display fonts** and **full SVG / 3D icon sets** tailored to your app, and move freely **from first spark to canvas, to code, and back**.

No second AI chat box, no cloud lock-in, and no BYOK API keys or third-party relays — **your connected AI host stays your sole brain**, powered by the subscription and image generation you already use. Everyday typography, color, spacing, and layout tweaks write straight back to local HTML at **zero token cost** (and keep working offline), while every artboard, design token, custom font, icon history, and comment lives as plain local files under your full control — **GPL-3.0 open source, zero sign-in, and 100% local privacy**.

> [!TIP]
> Experience **Explore**, **Font Forge**, **Icon Forge**, and the **Canvas ↔ Code** interactive showcase live at **[vibit.design](https://vibit.design/#i-why)**.

## Highlights

- **One Idea, Multiple Directions on One Canvas**: Start blank for clean, ready-to-use UI, or drop in references to explore a distinct aesthetic. Compare 2–3 contrasting `1440px` desktop or `390px` mobile artboards side by side with GPU-smooth pan & zoom, **Single Artboard View** (`Fill` / `Fit`), interactive **Play** mode, 50-step Undo/Redo, and host-tagged live Agent animations that preserve your viewport, manual style tweaks, and unopened historical canvases.
- **Font Forge — Bespoke Display Typefaces (`.ttf` + `.woff2`)**: Pair your host's image generation (best with Nano Banana 3) with vibit's built-in local slicing and vectorization pipeline (zero Python dependencies) to compile real `.ttf` and `.woff2` display fonts from SIL OFL open-source skeletons with built-in commercial license risk checks. Forge English display alphabets (`A–Z & !`, expandable to `a–z` / `0–9`) or on-demand Chinese Hero title subsets (`8–16` chars per batch, auto-merged across batches), hot-inject them live alongside **12 curated built-in EN/ZH fonts**, and export ready-to-ship `.ttf` + `.woff2` + CSS + license ZIP bundles.
- **Icon Forge — Custom Icon Sets & Single-Icon Refinement *(New in v0.3.0)***: Create an original icon set, extend approved project icons in matching stroke weight and visual language, or build on built-in **Lucide** and **Heroicons** libraries across **5 styles** — **Outline**, **Chunky**, **Solid**, **Duotone**, and **3D Clay** — across both Codex and Antigravity. Compare candidates side by side with the original at `16`, `20`, `24`, and `48 px` on light and dark backgrounds without touching your canvas, update every matching `data-ae-icon` slot across a design at once, roll back individual icons independently, and export approved `SVG` (or transparent `PNG` for 3D clay) ZIP bundles with manifest and license notices.
- **From Canvas to Code, and Back — 1:1 Capture & Surgical Tailwind Redesign**: Agents connect design tokens, styles, and components bidirectionally between canvas and codebase. Capture any running page 1:1 via built-in headless capture, source-driven mock capture (previewing auth-gated routes without touching credentials), a drag-and-drop **Bookmarklet**, or the bundled open-source **Chrome / Edge Extension** (`activeTab`-only). Compare a locked 1:1 `baseline` next to an editable `proposal`, link multiple repositories (with automatic Git worktree matching and explicit per-repo build authorization), and update target sections using your real local Tailwind classes.
- **Native Codex & Antigravity Plugin Hub**: Connect **Codex** (`@vibit`) and **Antigravity** as equal peers in one click from **AI Connections**. Both hosts use native Agent Plugin protocols to manage Skills and MCP centrally — zero edits to your global `AGENTS.md`, zero version drift, and zero interference with unrelated projects — while sharing the same local projects, fonts, icons, and locks.
- **Structured Design Systems, 4-Layer Locks & Comment Loop**: Extract palettes, type scales, tokens, component previews, and `DESIGN.md` contracts into a dedicated **Design System Sidebar** with visual token editors. Lock entire Design Systems, Artifacts, Artboards, or individual Elements (enforced across UI and MCP), drop pinned comments anywhere (with `$design-comments` / `/design-comments` or one-click **Copy prompt for AI**), archive inactive designs, import external `.html` / `.zip` bundles, export `1x`/`2x` PNG, PDF, HTML, or ZIP, and update in-app on macOS and Windows.

## Core Workflows

| Workflow | How It Works |
| --- | --- |
| **One Idea, Three Directions** | Describe your app to Codex or Antigravity, compare 2–3 distinct `1440px` / `390px` prototypes on one canvas, fine-tune styles locally at zero token cost, and lock finished sections. |
| **Forge Custom Display Fonts** | Generate an original English display cut or Chinese Hero title subset from SIL OFL skeletons, preview live across artboards, and export a `.ttf` + `.woff2` + CSS + license package from **Font Picker**. |
| **Craft & Extend Icon Sets** | Propose variants for a single icon or extend a full set in Outline, Chunky, Solid, Duotone, or 3D Clay; inspect `16–48 px` light/dark previews non-destructively, sync all matching canvas slots, and export `SVG` / `PNG` ZIP bundles. |
| **Canvas ↔ Code Round-Trip** | Capture a running `localhost` or logged-in page 1:1 against a locked baseline, authorize local Tailwind compilation in **Linked repos**, and let your agent surgically evolve components between canvas and codebase. |
| **Design Systems & Comment Loop** | Scan a codebase or brief into a structured Design System v2 + `DESIGN.md`, and pin inline notes on elements for surgical revisions via `$design-comments`, `/design-comments`, or **Copy prompt for AI**. |

## Quick Start

### 1. Install the Desktop App

- **macOS (Apple Silicon / `arm64`)**: Download `vibit-<version>-arm64.dmg` from [vibit.design](https://vibit.design/) or [GitHub Releases](https://github.com/milkmikVC/antielement-design/releases/latest) and drag **vibit.app** into **Applications**.
- **Windows (`x64`)**: Download `vibit-Setup-<version>-x64.exe` from [vibit.design](https://vibit.design/) or [GitHub Releases](https://github.com/milkmikVC/antielement-design/releases/latest) and run the installer.

> [!NOTE]
> - **Upgrading from Antielement Design**: Existing projects, Design Systems, fonts, and designs under `~/.antielement-design/` open directly in **vibit** without migration.
> - **macOS**: Builds are locally ad-hoc signed (not notarized with a paid Apple Developer ID). On first launch, open **System Settings → Privacy & Security → Open Anyway**, or run `xattr -dr com.apple.quarantine "/Applications/vibit.app"`.
> - **Windows**: Builds are currently unsigned, so Windows Defender SmartScreen may show an unknown publisher prompt on first run — click **More info → Run anyway**. Subsequent updates can be checked and applied in-app on both platforms.

### 2. Connect Codex or Antigravity

Launch **vibit** and click **Connect AI** (or **AI Hosts**) in the top bar:

- **ChatGPT (Codex)**: Open the **ChatGPT (Codex)** tab and click **Install Plugin** to register the native local Codex plugin (works across ChatGPT / Codex desktop, Codex CLI, and IDE extensions without modifying `~/.codex/AGENTS.md`), then start a new chat and mention `@vibit`.
- **Antigravity**: Open the **Antigravity** tab and click **Install Plugin** to install the bundled plugin into `~/.gemini/config/plugins/antielement-design` (`%USERPROFILE%\.gemini\config\plugins\antielement-design` on Windows), then **restart Antigravity** (or open a new window).

> [!IMPORTANT]
> After installing or updating a plugin, **start a new Codex chat** (and type `@vibit`) or **restart Antigravity** so your host loads the latest `studio` MCP tools and skills.

### 3. Optional: Capture Live & Logged-In Pages from Your Browser

Click **Capture** on the Home toolbar to push any open webpage straight to your local canvas over `127.0.0.1`:

- **Bookmarklet**: Drag **Capture to vibit** to your bookmarks bar for one-click capture on `localhost` dev servers.
- **Chrome / Edge Extension**: Click **Open folder** to load the bundled open-source MV3 extension (`activeTab`-only, zero remote telemetry) via `chrome://extensions` → **Developer mode** → **Load unpacked** — works on HTTPS and strict-CSP logged-in pages.

> [!TIP]
> Ready-to-try prompts (prefix with `@vibit` in ChatGPT / Codex):
> - `Explore 3 contrasting mobile homepage directions for a trail running app on one vibit canvas.`
> - `Forge a custom racing italic display font for our hero headline and apply it across the artboards.`
> - `Show me three calendar icons that match the stroke weight of the other sidebar icons, and compare them at 16–48px on light and dark backgrounds.`
> - `Capture http://localhost:3000 1:1 in vibit and redesign only the product card section using our local Tailwind tokens.`
> - `$design-comments` *(Codex)* or `/design-comments` *(Antigravity)* — `Inspect and resolve all open pinned comments on the active canvas.`

### Run from Source

Requires macOS (`arm64` recommended) or Windows (`x64`), Node.js `22+`, and `pnpm@11`.

```bash
git clone git@github.com:milkmikVC/vibit.git
cd vibit
pnpm install
pnpm dev:desktop
```

<details>
<summary>For Developers — Bundled Skills, Local Storage &amp; Workspace Commands</summary>

### Bundled AI Host Skills (Shared by Codex &amp; Antigravity)

| Skill | Purpose |
| --- | --- |
| `design-orchestrator` | Coordinates daemon checks, multi-repo / Git worktree project matching, Design System gates, 1:1 live capture &amp; surgical redesign, canvas ownership rules, comment loops, and Studio pane navigation |
| `design-options` | Places 2–3 distinct `1440px` / `390px` artboard directions side by side on one artifact canvas |
| `frontend-prototype` | Authors responsive single-layer HTML artboards with `/*EDITMODE-BEGIN*/` defaults and `data-dc-id` anchors |
| `custom-font` | Designs, license-audits, slices, vectorizes, and hot-injects copyright-clean AI display fonts (`.ttf` + `.woff2`) |
| `custom-icons` | Creates or extends project icon sets across 5 styles, previews multi-size light/dark candidates non-destructively, updates matching `data-ae-icon` slots, rolls back individual icons, and exports `SVG` / `PNG` ZIP bundles |
| `design-system-extract` | Scans an existing codebase or brief and saves a structured Design System v2 package + dual-layer `DESIGN.md` contract |
| `design-comments` | Inspects open pinned comments on the active artifact, updates unlocked HTML surgically while preserving manual style overrides, and resolves addressed comments |

### Local Storage Layout

To preserve seamless backward compatibility with existing installations and connected plugins, local studio files remain stored under `~/.antielement-design/`:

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
    ├── icons/                          # Icon jobs, candidate & approved versions, previews & ZIP exports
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
| `pnpm dev:desktop` | Build the desktop's workspace dependencies, motion engine and MCP server, then start Electron in development mode |
| `pnpm dev:daemon` | Run the local daemon standalone with `tsx` |
| `pnpm version:check` | Verify zero version/changelog drift across all packages, browser extension, and plugin manifests |
| `pnpm dist:mac` | Build and package macOS `arm64` `.dmg`, `.zip`, and `checksums.sha256` |
| `pnpm dist:win` | Build and package Windows `x64` NSIS `.exe` installer and checksum manifest |

See [docs/README.md](docs/README.md), [docs/product/vision.md](docs/product/vision.md), [docs/architecture/overview.md](docs/architecture/overview.md), and [packages/browser-extension/README.md](packages/browser-extension/README.md) for product boundaries, architecture, ADRs, and extension permission details.

</details>
