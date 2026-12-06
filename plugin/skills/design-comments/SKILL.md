---
name: design-comments
description: >-
  Slash command (/design-comments): inspect and resolve open pinned comments on
  the currently active Antielement Design Artifact (or the specified
  projectId/artifactId), apply surgical visual/HTML updates while preserving
  EDITMODE tweaks, hot-reload Electron, and mark addressed comments resolved.
---

# Design Comments (`/design-comments`)

Use this workflow whenever the user invokes `/design-comments` or asks to inspect and handle comments on the currently open Artifact in Antielement Design.

## Procedure

1. **Resolve the target Artifact & open comments**
   - First check `get_daemon_status` (or handle Daemon unavailability cleanly if `get_active_artifact` reports the Daemon is offline — tell the user to open **Antielement Design** and stop).
   - If the user explicitly passed a `projectId`/`artifactId` (for example `/design-comments nora onboarding`), call `list_comments` with `{ projectId, artifactId, status: "open" }`.
   - Otherwise (default `/design-comments` with no target specified), call `get_active_artifact`:
     - Prefer `source: "electron-active"` (whatever Artifact the user currently has open in Electron).
     - If `source: "latest-open-comments"` **and** `otherArtifactsWithOpenComments` is non-empty (meaning Electron is currently on Home or closed, and multiple Artifacts have pending comments), briefly list those Artifacts with counts and ask the user which one to process before editing — unless the prompt already makes the choice unambiguous.

2. **Handle empty / nothing-to-do state**
   - If `source === "none"` or `openComments.length === 0`, tell the user clearly which Artifact was inspected (or that no open comments exist across projects) and stop without modifying files.

3. **Read latest Artifact source on disk**
   - Call `get_artifact` with `{ projectId, artifactId }`.
   - Respect any user-tuned `/*EDITMODE-BEGIN*/{...}/*EDITMODE-END*/` values already saved in `html`; never reset them unless a comment explicitly requests changing a tweak value.
   - Optionally call `get_design_system` (`{ projectId }`) if style changes should stay aligned with `DESIGN.md`.

4. **Apply surgical edits per open comment**
   - Use each comment's `anchor.frameId`, `anchor.dcId`, `anchor.selector`, `anchor.xRatio`/`anchor.yRatio`, and `body` to locate the exact section/element.
   - Update only what the comments ask for, keeping layout responsive (`100%` fluid containers) and all `data-ae-frame` / `data-dc-id` / `EDITMODE` markers intact.
   - **Imported multi-artboard bundles** (`<script type="application/json" class="ae-iframe-frame">`): keep `<script id="ae-bundle-assets">` and untouched frames verbatim; parse only the targeted frame script's JSON `{ "html": "..." }`, modify that HTML, and serialize it back safely (escaping `<` as `\u003c`).

5. **Persist, hot-reload, open canvas, and mark resolved**
   - Call `upsert_artifact` with `{ projectId, artifactId, html }` so the Daemon writes atomically and hot-reloads the open Electron canvas at once.
   - Call `resolve_comment` with `{ projectId, artifactId, commentId, status: "resolved" }` for every comment that was addressed (do not mark a comment resolved if a blocker prevented applying it).
   - Call `open_artifact` with `{ projectId, artifactId }` (plus `frameId` if a single frame was targeted) so the Electron desktop app navigates directly to the updated Artifact if the user isn't currently viewing it.

6. **Report concisely in user-friendly language**
   - Reply in the user's language, summarizing each addressed piece of feedback by its human-readable page/area name and the concrete visual adjustments made.
   - **Avoid internal implementation details**: never mention internal comment IDs (e.g., `cmt_...`), internal element anchors/slugs (`data-dc-id`, `opt-a-topbar`), MCP tool names (`upsert_artifact`, `resolve_comment`), `EDITMODE`, or technical phrasing like "热重载桌面端" / "hot-reloaded Electron".
   - End by telling the user they can view the updated result directly in the canvas (e.g. in Chinese: `你现在可以在 Antielement Design 画布中查看更新后的效果。`).
