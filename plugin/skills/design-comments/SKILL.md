---
name: design-comments
description: >-
  Inspect and resolve open pinned comments on the currently active Antielement
  Design Artifact (or the specified projectId/artifactId), apply surgical
  visual/HTML updates while preserving EDITMODE tweaks and manual style
  overrides, hot-reload Electron, and mark addressed comments resolved. Trigger
  on `/design-comments`, `$design-comments`, or requests to apply canvas
  comments.
---

# Design Comments (`/design-comments` · `$design-comments`)

Use this workflow whenever the user invokes `/design-comments`, `$design-comments`, pastes copied comments from Antielement Design, or asks to inspect and handle comments on the currently open Artifact in Antielement Design.

## Procedure

1. **Resolve the target Artifact & open comments**
   - First check `get_daemon_status` (or handle Daemon unavailability cleanly if `get_active_artifact` reports the Daemon is offline — tell the user to open **Antielement Design** and stop).
   - If the user explicitly passed a `projectId`/`artifactId` (for example `/design-comments nora onboarding`), call `list_comments` with `{ projectId, artifactId, status: "open" }`.
   - Otherwise (default `/design-comments` with no target specified), call `get_active_artifact`:
     - Prefer `source: "electron-active"` (whatever Artifact the user currently has open in Electron).
     - If `source: "latest-open-comments"` **and** `otherArtifactsWithOpenComments` is non-empty (meaning Electron is currently on Home or closed, and multiple Artifacts have pending comments), briefly list those Artifacts with counts and ask the user which one to process before editing — unless the prompt already makes the choice unambiguous.

2. **Handle empty / nothing-to-do state**
   - If `source === "none"` or `openComments.length === 0`, tell the user clearly which Artifact was inspected (or that no open comments exist across projects) and stop without modifying files.

3. **Read latest Artifact source & locks on disk**
   - Call `get_artifact` with `{ projectId, artifactId }`.
   - Check `meta.locked`, `locks.frames`, and `locks.elements`. If the Artifact is locked, or if an open comment targets a locked frame or locked element, do not attempt to modify that locked target (the Daemon blocks locked writes)—report clearly to the user which locked Artifact/page/element needs to be unlocked in **Antielement Design** and leave its comment open.
   - Respect any user-tuned `/*EDITMODE-BEGIN*/{...}/*EDITMODE-END*/` values and manual element `styleOverrides` (`<style id="ae-style-overrides" data-ae-overrides="1">`) already saved in `html`; never reset or drop them unless a comment explicitly requests changing that exact property (and if it does, update/remove that rule in `<style data-ae-overrides="1">` so it takes effect cleanly).
   - Call `get_design_system` (`{ projectId }`) if style changes should stay aligned with `DESIGN.md` (and note whether the Design System is `locked`).

4. **Signal live progress & apply surgical edits per open comment**
   - Call `set_canvas_activity` (`{ projectId, artifactId, frameId?, phase: "working", message }`) with a short user-language note before generating edits so the user sees live progress on the canvas.
   - Use each comment's `anchor.frameId`, `anchor.dcId`, `anchor.selector`, `anchor.xRatio`/`anchor.yRatio`, and `body` to locate the exact section/element.
   - Update only what the comments ask for inside unlocked targets, keeping layout responsive (`100%` fluid containers) and all `data-ae-frame` / `data-dc-id` / `EDITMODE` markers intact.
   - **Single-frame changes or Artifacts with locked sibling frames**: prefer `patch_artifact_frame` (`{ projectId, artifactId, frameId, html }`) so untouched/locked frames and `/*EDITMODE-BEGIN*/` defaults stay byte-for-byte intact.
   - **Imported multi-artboard bundles** (`<script type="application/json" class="ae-iframe-frame">`): `patch_artifact_frame` automatically updates only the target frame JSON and escapes `<` as `\u003c`; if using `upsert_artifact`, keep `<script id="ae-bundle-assets">` and untouched frames verbatim.

5. **Persist, hot-reload, open canvas, and mark resolved**
   - Call `patch_artifact_frame` (for single-frame edits) or `upsert_artifact` with `{ projectId, artifactId, html }` so the Daemon writes atomically and hot-reloads the open Electron canvas at once.
   - Call `resolve_comment` with `{ projectId, artifactId, commentId, status: "resolved" }` for every comment that was addressed (do not mark a comment resolved if a lock or blocker prevented applying it).
   - Call `open_artifact` with `{ projectId, artifactId }` (plus `frameId` if a single frame was targeted) so the Electron desktop app navigates directly to the updated Artifact if the user isn't currently viewing it (if the user is already viewing it, navigation is skipped automatically without resetting canvas state).

6. **Report concisely in user-friendly language**
   - Reply in the user's language, summarizing each addressed piece of feedback by its human-readable page/area name and the concrete visual adjustments made.
   - **Avoid internal implementation details**: never mention internal comment IDs (e.g., `cmt_...`), internal element anchors/slugs (`data-dc-id`, `opt-a-topbar`), MCP tool names (`upsert_artifact`, `patch_artifact_frame`, `resolve_comment`), `EDITMODE`, or technical phrasing like "热重载桌面端" / "hot-reloaded Electron".
   - If the project Design System is unlocked (`locked: false`) and the changes introduced meaningful new visual tokens or reusable patterns, briefly ask if the user would like to sync those into the Design System as well.
   - End by telling the user they can view the updated result directly in the canvas (e.g. in Chinese: `你现在可以在 Antielement Design 画布中查看更新后的效果。`).
