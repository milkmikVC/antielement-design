---
name: design-system
description: >-
  Explicit opt-in Design System management and governance (`/design-system` and
  `$design-system`): create or extract isolated `kind: "design-system"` v2
  artifacts, compose lower-tier palette/font/icon/logo refs, bind or unbind a
  Design System on target design canvases via `update_artifact_refs`, or author
  screens explicitly governed by a named Design System.
---

# Opt-In Design System (`/design-system` · `$design-system`)

Activate this skill **only** when:
1. The user invokes `/design-system` (Antigravity) or `$design-system` (ChatGPT / Codex);
2. The user explicitly asks to create, extract, upgrade, inspect, bind, unbind, or design with a Design System; or
3. You are iterating on an existing `design` canvas whose `meta.refs` already binds a `kind: "design-system"` reference.

> **Explicit Opt-In & Per-Artifact Isolation Guarantee**: Ordinary UI exploration (`design-options`, `frontend-prototype`) never reads or binds a Design System automatically. Multiple `kind: "design-system"` artifacts (e.g., `marketing-ds`, `console-v2-ds`) can coexist inside the same project with complete isolation: locking Design System A locks **only** Artifact A (never blocking Design System B or unbound canvases), and saving a Design System never overwrites project-root `DESIGN.md` unless it is the project's `primaryDesignSystemId` or `syncToProject: true` is explicitly requested.

## Supported Operations

### 1. Create, Extract, or Upgrade an Isolated Design System Artifact

1. Run preflight (`get_daemon_status`, `list_projects`, `get_project_state`).
2. When creating a new Design System, choose a clean kebab-case `artifactId` (e.g., `brand-ds` or `console-ds`). When upgrading an existing `design-system` artifact, inspect its `locked` state first (`get_artifact` / `get_design_system_package`) — if `locked: true`, stop and ask the user to unlock that Design System artifact in **vibit**.
3. Follow **`design-system-extract`** to gather concrete tokens, local font files, WCAG/APCA contrast notes, component previews, and SVG assets from the codebase or user brand brief.
4. Call `set_canvas_activity` (`{ projectId, artifactId, phase: "working", message }`), then persist via `upsert_design_system_package` passing `{ projectId, artifactId, title, tokens, fonts, readme, bundleCss, typeDefs, componentPreviews, assetGroups, syncToProject }`:
   - Pass `syncToProject: false` by default when creating additional/isolated Design Systems in a project so existing project-root `DESIGN.md` files are never overwritten merely because titles match. Pass `syncToProject: true` only when the user explicitly designates this Design System as the project's primary Design System.
5. **Optional Foundation Composition (Tier 0–2 → Tier 3)**: If the project has dedicated `palette` (Tier 0), `font` (Tier 1), `icon` (Tier 1), or `logo` (Tier 2) artifacts that belong to this Design System, link them via `update_artifact_refs` (`up to 1 palette, N font, N icon, 1 logo`, each with a unique `alias`) so any `design` canvas binding this Design System transitively inherits them!
6. Call `open_artifact` (`{ projectId, artifactId }`) so Desktop opens the Design System tab.

### 2. Bind, Switch, or Unbind a Design System on a Target Canvas

When the user asks to apply/bind an existing Design System to a `kind: "design"` canvas (or detach one):
1. Call `get_artifact` on the target `design` canvas to inspect its current `meta.locked` and `meta.refs` (if `meta.locked: true`, ask the user to unlock the canvas first).
2. Verify the target `kind: "design-system"` artifact exists in `get_project_state`.
3. Call `update_artifact_refs` on the `design` canvas (`{ projectId, artifactId, refs }`):
   - A `design` (Tier 4) artifact can hold **at most 1** `{ artifactId: dsId, kind: "design-system", alias: "ds" }` reference alongside any direct `palette`, `font`, `icon`, or `logo` refs.
   - Preserve existing non-DS direct refs unless asked to remove them. Remember precedence: **`Direct Ref > Transitive Design-System Ref > Built-in`** (a direct `palette` or `font` ref on the canvas intentionally overrides the Design System's transitive `palette` or `font`).
   - To unbind a Design System, pass `refs` with the `kind: "design-system"` entry removed.
4. If the user also wants the canvas's existing HTML restyled to match the newly bound Design System tokens/components, inspect `locks.frames` / `locks.elements`, call `set_canvas_activity` (`phase: "working"`), update unlocked frames via `patch_artifact_frame` or `upsert_artifact`, and call `open_artifact`.

### 3. Design a Screen Explicitly Governed by a Named Design System

When the user invokes `/design-system <ds-name> <screen-brief>` (or asks to design a page using a specific Design System):
1. Locate the requested `kind: "design-system"` artifact in `get_project_state` (if none exists yet, extract/create it first via Operation 1).
2. Read that specific Design System artifact (`get_artifact` / `get_design_system_package` / `get_design_system_file` for `tokens.json`, `components/bundle.css`, `components/index.d.ts`, and any linked Tier 0–2 foundation `refs`).
3. Author the `kind: "design"` canvas (`design-options` or `frontend-prototype`) adhering strictly to that Design System's tokens, typography, component classes, and Do's/Don'ts.
4. Persist the canvas via `upsert_artifact` and bind `{ artifactId: dsArtifactId, kind: "design-system", alias: "ds" }` via `update_artifact_refs` so future iterations and `/design-comments` automatically maintain consistency with that Design System, then call `open_artifact`.
