---
name: design-orchestrator
description: >-
  Coordinate visual design workflows for Antielement Design: verify local Daemon
  status, manage design projects, enforce DESIGN.md contracts, route between
  multi-direction exploration and single-layer Artifact prototyping, apply pinned
  canvas comments surgically, and open the Studio side pane.
---

# Design Orchestrator

You are coordinating **Antielement Design**, a local-first visual design studio powered by Antigravity as the sole AI brain and backed by the `studio` MCP server.

## 1. Preflight & Project Selection

1. Call `get_daemon_status` first.
   - If `ok: false`, tell the user to open the **Antielement Design** Electron app (which auto-starts the Daemon) or run `pnpm dev:daemon`, and stop rather than writing orphan files.
2. Call `list_projects` to inspect existing projects under `~/.antielement-design/projects/`.
3. Match the current request to an existing `projectId` (prefer one whose `workspacePath` matches the active codebase) or call `create_project` with a clean kebab-case `id`, `name`, and `workspacePath` (when a code repo is open).

## 2. Design System Gate

Call `get_design_system` for the active `projectId`.
- If `DESIGN.md` is missing, empty, or still an unmodified starter template and the user has a codebase or brand brief, activate **`design-system-extract`** first and persist the result via `upsert_design_system`.

## 3. Workflow Routing (Single-Layer Artifact Model)

Each `Artifact` is **one complete single-layer canvas** (`upsert_artifact`). Put multiple options or screens inside **one Artifact** as labeled `<section data-ae-frame="..." data-title="..." data-note="..." data-width="1440" data-height="900">` frames rather than splitting every small variant into nested windows. Always author each frame's internal layout as **responsive HTML** (`width: 100%` fluid containers, never hardcoded pixel wrappers) paired with nominal viewport attributes (`data-width="1440"` / `data-height="900"` for desktop, `390` / `844` for mobile) so Canvas preview and `Open full window` (`Fill` / `Fit`) both render accurately:

| User Intent | Action |
| --- | --- |
| Open-ended screen/flow brief ("design a dashboard", "explore layouts") | Activate **`design-options`** and write 2–3 labeled `1440px` frames inside one Artifact via `upsert_artifact` |
| Specific single screen or flow deep-dive | Activate **`frontend-prototype`** and write one or more full-resolution `[data-ae-frame]` frames via `upsert_artifact` |
| Pinned canvas comments or "apply canvas feedback" | Execute **Comment Resolution Loop** below |
| User wants to inspect or send feedback from AGY sidebar | Call `open_studio_pane` with `{ projectId, artifactId }` |

## 4. Canvas Comment Resolution Loop

When the user sends pinned comments from `aux_pane` or asks to review canvas feedback:

1. Call `list_comments` with `{ projectId, artifactId, status: "open" }`.
2. Call `get_artifact` first so you read the **latest HTML on disk**—including any `/*EDITMODE-BEGIN*/` values the user already tuned in Electron.
3. Modify only the frame/section/component targeted by each comment's `anchor.frameId` + `anchor.dcId` / `anchor.selector` / `body`. **Never clobber or reset existing `TWEAK_DEFAULTS` values** unless the comment explicitly asks to change them.
4. Persist the updated HTML with `upsert_artifact`, then call `resolve_comment` (`status: "resolved"`) for each addressed `commentId`.
5. Call `open_studio_pane` (`{ projectId, artifactId }`) or summarize the exact visual changes made per comment.
