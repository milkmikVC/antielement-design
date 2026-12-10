---
name: design-system-extract
description: >-
  Scan an existing codebase, CSS tokens, Tailwind config, or user brand brief to
  generate or upgrade a structured Design System v2 package (tokens, README
  engineering specs, component previews, SVG assets) + dual-layer DESIGN.md via
  the studio MCP server.
---

# Design System Extract (v2)

Create or upgrade a **structured Design System v2** that serves as the single source of truth for every Artifact in the project. Never guess visual tokens when concrete codebase evidence exists.

> **Lock Gate**: Before modifying or upgrading a project's Design System (`upsert_design_system_package` / `upsert_design_system`), check `locked` from `get_design_system` or `get_design_system_package`. If `locked: true`, stop and ask the user to unlock the Design System in **Antielement Design** first—never overwrite a locked Design System. When `locked: false`, only update the Design System on explicit user request or after proposing updates and receiving user confirmation.

## 1. Evidence Gathering

When a local repository (`workspacePath` or active workspace) is available:
1. Search for CSS variables (`:root`, `@theme`), Tailwind configs (`tailwind.config.*`), shadow/elevation constants, typography scale definitions, layout width constants, motion/easing tokens, icon/SVG assets, and reusable UI primitives.
2. **Mandatory Font Discovery & Bundling**:
   - Search for `@font-face` declarations, `*.woff2` / `*.woff` / `*.ttf` / `*.otf` font files in the repo (e.g. `src/assets/fonts/`, `public/fonts/`), or `@fontsource*` packages in `node_modules/`.
   - Always pass discovered local font files via `fonts: [{ family, sourcePath, weight, style, unicodeRange }]` to `upsert_design_system_package` so real fonts are bundled into `design-system/fonts/` and embedded as `@font-face` in `tokens.css` (never omit font files when they exist locally; if fonts come only from an external CDN or system stack, document that in `readme` under Known Caveats / Out-of-Sync).
3. Audit **WCAG contrast** where foreground/background pairs are tightly defined, and record real usage notes (`usage`) on color, typography, spacing, radius, shadow, and layout tokens.
4. Inspect codebase localization/copy rules, interactive states (`hover`, `focus-visible`, `disabled`), icon library rules, and code import conventions so they are captured cleanly in `readme` (not pasted as prose walls onto the visual canvas).
5. If no codebase exists, derive an intentional, domain-appropriate visual identity from the user's brief (never fall back to generic purple/indigo SaaS defaults).

## 2. Structured Design System v2 Schema (`upsert_design_system_package`)

Prefer `upsert_design_system_package` over raw `upsert_design_system` whenever creating or upgrading a Design System so both the project contract (`DESIGN.md` + `design-system/`) and the visual Design System canvas Artifact stay in sync:

1. **`tokens` (`DesignSystemTokens`)**:
   - `color.tokens`: `[{ name, value, usage, theme? }]` covering surfaces, text/ink, borders, brand/accent/focus, semantic status, and chart/dark tokens.
   - `type`: `families` (`{ display?, sans, mono }`) + `groups` (`[{ name, family, note, styles: [{ name, fontSize, lineHeight, fontWeight, letterSpacing, sample, usage }] }]`).
   - `spacing`, `radius`, `shadow`, `squircle` (optional), `layout`, `motion`: each `{ note?, tokens: [{ name, value, usage }] }`.
   - `meta`: optional codebase真源 paths (`paths`, `components`, `synced`).
2. **`readme` (Markdown — displayed in the Desktop Specs & Guidelines reader, kept off the Canvas)**:
   - Product positioning & codebase source-of-truth paths
   - Content & copy/i18n principles
   - Visual foundations (Color + contrast notes, Typography, Shape, Elevation/Shadows, Surface hierarchy, Dimensions/Spacing, Motion/Easing, Interactive States)
   - Iconography & Asset rules
   - Usage in code (`@/components/*`, CSS layers, token classes)
   - Do's & Don'ts table (Anti-Slop Guardrails)
   - Known out-of-sync / caveat notes
3. **`componentPreviews` + `bundleCss` + `typeDefs` (when UI primitives exist)**:
   - Include `bundleCss` (component CSS classes) and `typeDefs` (`index.d.ts` public component props).
   - Provide `componentPreviews`: `[{ name, group, subtitle, height, html, readme }]` with standalone preview HTML snippets using the system's CSS variables & classes (each preview automatically receives synthesized `tokens.css` + `bundle.css`), grouped cleanly (`Actions`, `Forms`, `Surfaces`, `Navigation`, `Status`, `Data`, `Overlays`, `Patterns`).
4. **`assetGroups` (optional SVG logos/icons/brand marks)**:
   - `{ Logos: { name: "Logos", tile: "l", readme, files: [{ name, content, encoding: "utf8", mimeType: "image/svg+xml" }] }, Icons: ... }`.

## 3. Upgrading a Legacy v1 Design System Artifact

When asked to upgrade a legacy v1 Design System artifact (identified by `get_design_system_package` returning `isLegacy: true`):
1. Read the existing `DESIGN.md` (`get_design_system`), the existing artifact HTML (`get_artifact`), and any linked repository (`workspacePath`).
2. Extract all tokens, guidelines, component previews, and assets into the structured v2 schema.
3. Call `set_canvas_activity` (`{ projectId, artifactId, phase: "working", message }`), then call `upsert_design_system_package` passing the **existing `artifactId`** so the artifact is upgraded in place (`designSystemVersion: 2`) while preserving its ID and comments.
4. Call `open_artifact` (`{ projectId, artifactId }`) so Electron opens the Design System canvas if the user isn't already viewing it.

## 4. Handoff Back to Orchestrator

Summarize the extracted tokens, component count, and key aesthetic guardrails briefly to the user, then proceed with `design-options` or `frontend-prototype` (or call `open_artifact` if updating the Design System itself was the goal).
