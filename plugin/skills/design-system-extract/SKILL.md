---
name: design-system-extract
description: >-
  Scan an existing codebase, CSS/Tailwind tokens, motion tokens &
  workspaceMotionProfile, or user brand brief on explicit opt-in request (or
  via `/design-system` / `$design-system`) to generate or upgrade an isolated
  structured Design System v2 package (including DesignSystemTokens.motion,
  README specs, interactive component previews, and SVG assets) via the studio
  MCP server.
---

# Design System Extract (v2 · Explicit Opt-In & Isolated)

Create or upgrade a **structured Design System v2** (`kind: "design-system"` Artifact, Tier 3) **only** when explicitly requested by the user or routed from **`design-system`** (`/design-system` · `$design-system`). Never run extraction as an unsolicited preflight gate during ordinary UI prototyping, and never guess tokens when concrete codebase evidence exists.

> **Per-Artifact Lock & Isolation Gate**:
> - Before updating an existing `design-system` artifact (`upsert_design_system_package` / `upsert_design_system`), inspect that specific artifact's `locked` status (`get_artifact` / `get_design_system_package`). If `locked: true`, stop and ask the user to unlock that Design System artifact in **vibit** first.
> - Multiple `kind: "design-system"` artifacts can coexist in the same project independently: locking Design System A never blocks creating or editing Design System B.
> - **Root `DESIGN.md` isolation**: Pass `syncToProject: false` unless updating the project's designated `primaryDesignSystemId` or the user explicitly asked to set/sync the project-root `DESIGN.md`. Never overwrite project-root `DESIGN.md` merely because titles match.

## 1. Evidence Gathering (Visual + Motion Tokens & `workspaceMotionProfile`)

When a local repository (`workspacePath` or active workspace) is available:
1. Search for CSS variables (`:root`, `[data-theme="dark"]`, `@theme`), Tailwind configs (`tailwind.config.*`), shadow/elevation constants, typography scale definitions, layout width constants, icon/SVG assets, and reusable UI primitives.
2. **Mandatory Motion Token & Stack Discovery (`DesignSystemTokens.motion` + `workspaceMotionProfile`)**:
   - Inspect `workspaceMotionProfile` from `get_project_state` (`installedPackages`, `hasMotion`, `hasFramerMotion`, `hasGsap`, `hasPaperShaders`, `hasThree`, `hasCssAnimationPlugin`, `recommendedHandoffMode`).
   - Scan codebase CSS transition durations/easings (`--duration-*`, `--ease-*`, `transitionDuration`, `transitionTimingFunction`, `@keyframes`, `tailwindcss-animate` / `tw-animate-css` classes, or Framer/Motion spring constants) to extract authentic cause-and-effect motion tokens into `tokens.motion` (e.g. `duration-fast: "140ms"` switch/press feedback, `duration-menu: "160ms"` trigger-origin popover/menu expansion, `duration-drawer: "220ms"` drawer/sheet slide, `ease-out-standard`, spring stiffness/damping).
3. **Mandatory Font Discovery & Bundling**:
   - Search for `@font-face` declarations, `*.woff2` / `*.woff` / `*.ttf` / `*.otf` font files in the repo (e.g. `src/assets/fonts/`, `public/fonts/`), or `@fontsource*` packages in `node_modules/`.
   - Always pass discovered local font files via `fonts: [{ family, sourcePath, weight, style, unicodeRange }]` to `upsert_design_system_package` so real fonts are bundled into the artifact's `design-system/fonts/` directory and embedded as `@font-face` in `tokens.css` (document external-CDN-only or system stacks in `readme` under Known Caveats).
4. Audit **WCAG AA/AAA & perceptual contrast** where foreground/background pairs are defined, and record concrete usage notes (`usage`) on color, typography, spacing, radius, shadow, layout, and motion tokens.
5. Inspect codebase localization/copy rules, interactive states (`hover`, `focus-visible`, `active`, `disabled`, mid-gesture interruption recovery), icon library conventions, and import paths so they are documented cleanly in `readme` (not pasted as prose walls onto the visual canvas).
6. If no codebase exists, derive an intentional, domain-appropriate visual identity and cause-and-effect motion scale (`140ms` micro-controls, `160ms` menus, `220ms` drawers; zero robotic stagger-all slop) from the user's brief.

## 2. Structured Design System v2 Schema (`upsert_design_system_package`)

Prefer `upsert_design_system_package` over raw `upsert_design_system` so the isolated `kind: "design-system"` artifact (`artifacts/<artifactId>/design-system/` + visual showcase `index.html`, including Desktop's interactive `ds-motion` preview bar) stays structured and inspectable:

1. **`tokens` (`DesignSystemTokens`)**:
   - `color.tokens`: `[{ name, value, usage, theme? }]` covering surfaces, text/ink, borders, brand/accent/focus, semantic status, and dark-theme tokens.
   - `type`: `families` (`{ display?, sans, mono }`) + `groups` (`[{ name, family, note, styles: [{ name, fontSize, lineHeight, fontWeight, letterSpacing, sample, usage }] }]`).
   - `spacing`, `radius`, `shadow`, `squircle` (optional), `layout`: each `{ note?, tokens: [{ name, value, usage }] }`.
   - `motion`: `{ note?, tokens: [{ name, value, usage }] }` — always populate concrete duration and easing/spring tokens with cause-and-effect `usage` notes (e.g. menu expand from trigger `transform-origin`, drawer open/close, switch toggle, trajectory-preserving filter reflow) so both `ds-motion` live previews and bound `design` canvases share one timing contract.
   - `meta`: optional codebase source-of-truth paths (`paths`, `components`, `motionStack: workspaceMotionProfile?.recommendedHandoffMode`, `synced`).
2. **`readme` (Markdown — rendered in Desktop Specs & Guidelines reader, kept off the Canvas)**:
   - Product positioning & codebase source-of-truth paths
   - Content & copy/i18n principles
   - Visual foundations (Color + contrast notes, Typography, Shape, Elevation/Shadows, Surface hierarchy, Dimensions/Spacing)
   - **Motion, Easing & Honest Handoff Contract**: cause-and-effect rules (`~160ms` trigger-origin menus, `~220ms` drawers, same-metric chart transitions without fake cross-metric morphing, anti-motion-slop ban on staggering every card / rolling every number from `0`), plus codebase handoff guidance matching `workspaceMotionProfile` (`0` new dependencies using CSS/Tailwind when `motion`/`gsap` is absent; explicit trade-off discussion before adding `motion` for complex cross-container FLIP reflow)
   - Iconography & Asset rules, Usage in code (`@/components/*`, CSS layers, token classes), Do's & Don'ts table, and Known Caveats
3. **`componentPreviews` + `bundleCss` + `typeDefs` (when UI primitives exist)**:
   - Include `bundleCss` (component CSS classes) and `typeDefs` (`index.d.ts` public component props).
   - Provide `componentPreviews`: `[{ name, group, subtitle, height, html, readme }]` grouped cleanly (`Actions`, `Forms`, `Surfaces`, `Navigation`, `Status`, `Data`, `Overlays`, `Patterns`), using `tokens.motion` CSS variables and `window.aeCanvas?.isStaticOutput()` safety if any preview runs scripted counters or animations.
4. **`assetGroups` & Tier 0–2 Foundation `refs[]`**:
   - Embed lightweight static SVG groups in `assetGroups` (`Logos`, `Icons`), OR when dedicated first-class `palette` (Tier 0), `font` (Tier 1), `icon` (Tier 1), or `logo` (Tier 2) artifacts exist in the project, link them to this `design-system` (Tier 3) artifact via `update_artifact_refs` (`up to 1 palette, N font, N icon, 1 logo`) so bound `design` canvases inherit them transitively.

## 3. Upgrading a Legacy v1 Design System Artifact

When asked to upgrade a legacy v1 Design System artifact (`isLegacy: true`):
1. Read the existing artifact (`get_artifact` / `get_design_system_package`, preserving any `tweakState.userOverrides`) and any linked repository (`workspacePath` + `get_project_state` `workspaceMotionProfile`), checking `locked` first.
2. Extract all visual and `motion` tokens, guidelines, component previews, and assets into the structured v2 schema.
3. Call `set_canvas_activity` (`{ projectId, artifactId, phase: "working", message }`), then call `upsert_design_system_package` passing the **existing `artifactId`** (`designSystemVersion: 2`) while preserving its ID, `refs`, and comments.
4. Call `open_artifact` (`{ projectId, artifactId }`).

## 4. Handoff

Summarize the extracted token groups (including `motion` tokens and detected `workspaceMotionProfile` handoff stack), component count, and any linked foundation `refs` concisely, call `open_artifact` (`{ projectId, artifactId }`), and if the user asked to govern a specific `design` canvas with this Design System, bind it explicitly via `update_artifact_refs` (`design-system` skill).
