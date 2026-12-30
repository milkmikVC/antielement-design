---
name: design-comments
description: >-
  Inspect and resolve open comments across all 7 polymorphic vibit Artifact
  kinds (`design`, `design-system`, `icon`, `font`, `palette`, `logo`, `motion`) —
  handling `element`, `glyph`, `icon`, `swatch`, `logo-variant`, and timed `motion` comment
  anchors surgically while preserving locks (`frames`, `elements`, `items`),
  3-layer `tweakState.userOverrides`, `window.aeCanvas` cause-and-effect motion
  hooks, and style overrides. Trigger on `/design-comments`, `$design-comments`,
  or requests to apply artifact comments.
---

# Polymorphic Design Comments (`/design-comments` · `$design-comments`)

Use this workflow whenever the user invokes `/design-comments`, `$design-comments`, pastes copied comments from **vibit**, or asks to inspect and resolve open comments on an active HTML canvas or custom workbench (`icon`, `font`, `palette`, `logo`).

## Procedure

1. **Resolve the target Artifact & open comments**
   - Check `get_daemon_status` (if offline, ask the user to open **vibit** and stop).
   - If the user passed a specific `projectId` / `artifactId`, call `list_comments` with `{ projectId, artifactId, status: "open" }`.
   - Otherwise call `get_active_artifact`:
     - Prefer `source: "electron-active"` (the currently active Artifact tab in Electron).
     - If `source: "latest-open-comments"` **and** `otherArtifactsWithOpenComments` is non-empty (Electron is on the Home tab or closed and multiple Artifacts have pending comments), list those Artifacts with counts and ask which one to process — unless the prompt already disambiguates.
   - If `source === "none"` or `openComments.length === 0`, report clearly which Artifact was checked (or that no open comments exist) and stop without modifying files.

2. **Read latest Artifact state, polymorphic payload, 3-layer Tweaks, `refs`, & locks**
   - For HTML, call `inspect_artifact_outline` with the target frame or `sourceQuery` for the relevant phrase. Read `locked`, `locks`, `refs`, `updatedAt`, `tweakState` and `styleOverrides`. For structured artifacts use `get_artifact`, for motion use `get_motion_artifact`.
   - **Lock enforcement**: If `meta.locked: true`, or if a comment targets a locked frame (`locks.frames`), locked element (`locks.elements`), or locked item (`locks.items` containing `anchor.itemKey`), do **not** modify that locked target (Daemon rejects locked writes with `423 Locked`). Leave locked comments `open` and tell the user clearly which item/frame/artifact needs to be unlocked in **vibit**.
   - **Explicit Opt-In Design System check**: Only inspect a Design System (`get_design_system_package` / `get_artifact`) if the target artifact's `meta.refs` **already** contains a `kind: "design-system"` reference (or if the target artifact itself has `kind: "design-system"`). Never read or apply an unbound Design System or ask whether to bind one during `/design-comments`.

3. **Dispatch surgical edits by Artifact `kind` & `CommentAnchor.kind`**
   Call `set_canvas_activity` (`{ projectId, artifactId, frameId?, phase: "working", message }`) in the user's language before editing, then handle each unlocked comment according to its polymorphic anchor:

   - **`element` (or omitted `anchor.kind` on `kind: "design" | "design-system"` HTML canvases)**:
     - Locate the exact region via `anchor.frameId`, `anchor.dcId`, `anchor.selector`, `anchor.xRatio`/`anchor.yRatio`, and `body`.
     - **Preserve 3-layer `tweakState.userOverrides` & `styleOverrides`**: Keep `meta.refs`, `data-dc-id` anchors, `<style id="ae-style-overrides" data-ae-overrides="1">` (updating/removing an override rule only when a comment explicitly targets that manually-overridden property), and 3-layer `tweakState.userOverrides` (`preserveEditModeTweaks` defaults to `true` on `upsert_artifact`; pass `explicitDesignDefaults` if updating a design default beneath an active user override, or call `patch_artifact_editmode` `{ op: "set" | "reset" | "reset-all" }` when a comment specifically asks to change or reset Tweaks parameters).
     - **Cause-and-effect motion & `window.aeCanvas` integrity**: When a comment asks to add or refine interactive transitions (e.g. menu expand feel, drawer timing, card filter trajectory, tab close refill, chart switch, scroll reveal, or shader feel), follow **`frontend-prototype`** cause-and-effect motion craft (`~160ms` menus from trigger `transform-origin`, `~220ms` drawers, honest same-metric chart transitions without fake cross-metric morphing, zero robotic stagger-all / roll-every-number slop), keep `window.aeCanvas` hooks intact (`isStaticOutput()`, `registerPendingTask` / `readyAfter`, `onReplay` + `[data-ae-enter]`, `getScrollHost`, `onActiveChange`), declare `<script data-ae-lib="motion|gsap|paper-shaders|three"></script>` only on demand, and expose tunable durations/feel in `/*EDITMODE-BEGIN*/`.
     - Follow design-orchestrator §3.1. Check `inspect_canvas_view` with the comment frame and `dcId` or a unique visible `textQuery` (including placeholders). Batch simple text/style changes with `update_canvas_elements`. Prefer `patch_artifact_element` for a region or `patch_artifact_source` for an exact text, style, template or script change. Keep one fresh `editGroupId` for related changes and chain `expectedUpdatedAt`. Use `verify` on the final local edit to inspect the saved version. Confirm dynamic content survives reopening before resolving the comment.
     - **Honest codebase handoff (when a comment asks to sync the approved canvas interaction into the repo)**: Inspect `workspaceMotionProfile` from `get_project_state` first—when the repo lacks `motion`/`gsap` (`recommendedHandoffMode: "css-only"`), implement standard transitions with existing project CSS/Tailwind (`0` new dependencies, honoring user-tuned `tweakState.effectiveValues`), and explicitly explain dependency trade-offs (View Transitions / pure FLIP vs. opt-in `motion`) for complex cross-container card reflow rather than dumping a static screen or sneaking dependencies into `package.json`.

   - **`glyph` (on `kind: "font"` artifacts)**:
     - `anchor.itemKey` identifies the target character (e.g. `"Q"` or `"界"`), and `anchor.variantKey` identifies the style (e.g. `"Regular"` / `"Bold"`).
     - Verify `anchor.itemKey` is **not** in `locks.items`.
     - Follow **`custom-font`** single-character / subset regeneration: prepare a focused skeleton/refinement grid for the unlocked target glyph(s), redesign according to `body`, and compile/merge (`mergeMode: "auto"` / `"merge"`) back into the `font` artifact (`font_artifact_op` with the original `projectId` and `artifactId`) so every untouched glyph and every locked character in `locks.items` stays byte-for-byte preserved.

   - **`icon` (on `kind: "icon"` artifacts)**:
     - `anchor.itemKey` identifies the icon name (e.g. `"lucide:calendar"` or `"custom:assistant"`).
     - Verify `anchor.itemKey` is **not** in `locks.items`.
     - Follow **`custom-icons`** single-icon regeneration: include 3–4 approved sibling icons from the artifact as `reference: true` cells so stroke weight and visual language match, regenerate/compile only the targeted `anchor.itemKey` icon, and update the `icon` artifact (`icon_artifact_op` with the original `projectId` and `artifactId`) without altering sibling icons or `locks.items`.

   - **`swatch` (on `kind: "palette"` artifacts)**:
     - `anchor.itemKey` identifies the ramp, step, or semantic token (e.g. `"primary"`, `"primary.500"`, `"accent"`), with optional `anchor.variantKey` (`"light"` / `"dark"`).
     - Verify `anchor.itemKey` (and its parent ramp key) is **not** in `locks.items`.
     - Follow **`custom-palette`**: adjust the targeted OKLCH seed/ramp/semantic mapping per `body`, re-verify WCAG AA/AAA & APCA `Lc` contrast against paired foreground/background tokens, and persist the updated `palette-artifact.json` payload + `summary` via `upsert_typed_artifact` (never call HTML-only `upsert_artifact` on non-HTML artifacts).

   - **`logo-variant` (on `kind: "logo"` artifacts)**:
     - `anchor.itemKey` identifies the lockup (`mark | wordmark | horizontal | stacked | favicon`) and optional `anchor.variantKey` identifies the colorway (`full | mono-dark | mono-light`).
     - Verify `anchor.itemKey` (and `${itemKey}:${variantKey}`) is **not** in `locks.items`.
     - Follow **`custom-logo`**: refine only the targeted lockup/colorway vector `<svg>` or candidate sheet while preserving clearspace rules, sibling lockups, and `locks.items`, then persist via `logo_artifact_op` with the original `projectId` and `artifactId`.

   - **`motion` (spatiotemporal anchors on `kind: "motion"` video artifacts)**:
     - Call `get_motion_artifact` (`{ projectId, artifactId }`) alongside `list_comments` to inspect `revision`, `outline` (Level A/B/C clip editability), multi-layer `motionLocks` (`artifact`, `compositions`, `elements`, `tracks`), and `resolvedComments` (`[MM:SS.f]` effective timestamp, drift from `createdGlobalTimeSec`, `compositionId`, `hfId`, `targetLabelSnapshot`, and 3-state resolution status).
     - Verify the target is **not** locked in `motionLocks` (`423 Locked`) and always pass `expectedRevision` from `get_motion_artifact` on `patch_motion_composition`, `upsert_motion_artifact` updates, and mutating `manage_motion_media` calls (`409 REVISION_REQUIRED` / `409 VERSION_CONFLICT` protection; if a `409` occurs, re-read `get_motion_artifact`, merge `recentUserPatches`, and retry with `expectedRevision: currentRevision`).
     - Dispatch according to the 3-state spatiotemporal `status`:
       1. **`resolved-live`**: Both the scene clip and target `data-hf-id` exist (`effectiveGlobalTimeSec = currentClipStartSec + localOffsetSec`, automatically tracking upstream scene shifts). Apply surgical edits via `patch_motion_composition` using `localOffsetSec` inside `compositionId` (keeping Level A standalone tweens, user-edited copy, locked items, and sibling scenes/audio untouched), verify with `inspect_motion_artifact`, and call `resolve_comment` (`status: "resolved"`).
       2. **`element-missing`**: The target `compositionId` still exists, but the anchored `hfId` element was deleted (`targetLabelSnapshot` records what it was). Only recreate or retarget if `body` explicitly asks to bring that element back; otherwise leave the comment `open` and concisely ask the user whether to rebind or dismiss it in **vibit**.
       3. **`scene-orphaned`**: The target sub-composition or scene clip was deleted (`effectiveGlobalTimeSec` falls back to `createdGlobalTimeSec`). Do **not** mutate unrelated scenes or mark resolved—leave the comment `open` and report the orphaned scene note (`targetLabelSnapshot` + timestamp) in plain user language.

4. **Mark resolved & focus Desktop tab**
   - Call `resolve_comment` (`{ projectId, artifactId, commentId, status: "resolved" }`) for every comment that was successfully applied (keep locked/blocked comments `open`).
   - Call `open_artifact` (`{ projectId, artifactId }`, plus `frameId` if a single HTML frame was targeted) so Desktop focuses or opens the updated workbench tab without resetting an already-active view.

5. **Report concisely in user-friendly language**
   - Summarize each addressed comment by its human-readable page, glyph, icon, color ramp, or logo lockup name and the concrete visual or interactive change made.
   - **Never leak internal details**: omit internal comment IDs (`cmt_...`), `data-dc-id` slugs, MCP tool names (`upsert_artifact`, `upsert_typed_artifact`, `resolve_comment`), `EDITMODE`, or technical jargon.
   - Only if the artifact is explicitly bound to an unlocked `design-system` ref (`locked: false`) and the changes introduced reusable new tokens/components, briefly ask whether to sync them to that bound Design System.
   - End by letting the user know they can inspect the updated result in **vibit**.
