# Changelog

All notable changes to Antielement Design will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.1] - 2026-12-07

Patch release enabling macOS ad-hoc code signing so downloaded `.dmg` builds can be approved in macOS Privacy & Security, plus refreshed product documentation.

### Fixed
- Enabled explicit macOS ad-hoc code signing (`identity: "-"`, `hardenedRuntime: false`, `timestamp: none`) in `electron-builder` so downloaded `.dmg` bundles pass strict `codesign` verification and can be opened via **System Settings → Privacy & Security → Open Anyway** instead of reporting the app as damaged.

### Changed
- Refreshed `README.md` with product screenshots and first-launch macOS Gatekeeper approval guidance.

## [0.1.0] - 2026-12-07

Initial macOS release pairing the Antielement Design desktop studio with the bundled Antigravity plugin.

### Added
- Multi-artboard canvas overview and focused single-page Prototype View (`Fill` / `Fit`) with artboard switcher and interactive Play mode.
- Native offscreen export for single artboards (`PNG 1x`, `PNG 2x`, `PDF`, `HTML`) and multi-artboard / entire artifact bundles (`.pdf`, `.zip`).
- Live local daemon (`Project -> Artifact -> DESIGN.md`) with WebSocket sync, pinned canvas comments, element style overrides, and `/*EDITMODE-BEGIN*/` writeback.
- Structure-first progressive artboard skeleton loading and universal sanitized error dialogs across startup, daemon, import, export, and save flows.
- Self-contained macOS Antigravity plugin (`studio` MCP server, MCP App preview pane, `assets/logo.svg` plugin icon, and core design skills) bundled inside the desktop `.app` with one-click Install / Update setup.
- Claude Design `.html` / `.zip` / bundle folder import with inline asset resolution and optional `DESIGN.md` extraction.

### Changed
- Standardized all workspace packages, daemon, MCP server, and plugin manifests on unified `0.1.0` version management synced from root `package.json` and `CHANGELOG.md`.
- Updated `design-comments` and `design-orchestrator` skills to summarize visual edits in clear, user-facing language.

### Fixed
- Resolved Play mode iframe interaction blocking and native offscreen artboard export hangs on macOS.
- Fixed export and action popover outside-click and Escape key dismissal over live canvas iframes and Home cards.
