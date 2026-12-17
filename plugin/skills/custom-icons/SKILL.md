---
name: custom-icons
description: >-
  Create or extend icon sets in Antielement Design, edit one icon, propose variants,
  apply an approved choice to an artifact, undo individual icons and export SVG or
  transparent PNG files. Use for 图标定制、替换、统一风格、扩充和回退 in Codex and Antigravity.
---

# Custom icons

Use the connected host for image generation and the shared Studio tools for local files. Keep the user in the conversation. Resolve the project and active artifact with the design-orchestrator preflight. Read the design system and existing artifact before editing. Do not create a new project for an iteration.

## Inspect and scope

Call `list_project_icons` with `projectId` and, when editing a canvas, `artifactId`. Keep `revision` and `updatedAt`. Inspect existing HTML and locks. Name icons consistently, e.g. `lucide:calendar`, `heroicons:bell-solid` or `custom:assistant`. An empty `<span data-ae-icon="lucide:calendar"></span>` or `i` with that attribute resolves offline on `upsert_artifact`. Set font size and color on the wrapper, and `--icon-accent` for a second color. Keep accessible names on buttons. Use separate keys when only one use of a repeated icon should change.

For existing unrelated SVGs or icon libraries, identify the intended occurrences first. Convert only the requested occurrences into slots, preserving labels, sizing, controls and locked regions. Use `upsert_artifact` with its expected timestamp and the latest HTML. Never replace the entire set because one icon changed. For a color-only request on a two-layer icon, adjust the scoped CSS variable directly.

## Prepare and generate

1. Call `prepare_icon_grid` with `projectId`, `style`, optional `brief` and row-major `cells`. Choose `outline`, `chunky`, `solid`, `duotone` or `clay`. Up to 16 cells, or 9 for clay. Use one style per sheet. Each cell has `name`, optional `brief` and optionally `source` for a built-in skeleton or `versionId` for a prior candidate. A new custom concept needs a brief or a source. Unused cells stay blank.
2. Reuse the current version by default. When extending a set, include four approved examples with `reference: true`, then up to 12 editable cells. Reference cells are excluded from the returned candidates. For a single edit include a few related references and only the requested editable icon. For three calendar alternatives, repeat the calendar key with three different briefs. To refine a draft without promoting it, use its version ID.
3. Edit the returned `gridPath` as a reference image with the returned `prompt`. Use Codex's built-in image tool or Antigravity's image generation tool in the current host. Retain square dimensions and guide lines. If the host lacks image editing, give the user the grid and prompt for a handoff and resume with the same job ID. Do not invent an image result or pass the unchanged template off as generated work.
4. Call `compile_icon_grid` with `projectId`, `jobId` and the absolute local `imagePath` for the result. If a host returns image bytes, save them in a new local file first. Each compilation preserves prior candidates.

## Show and apply

- Show the compiled preview in chat and describe options by row from top to bottom. The generation sheet can contain extra references and has a different layout. Explain any line weight warning in the user's language before they choose. For a large mismatch, offer to regenerate just that icon against the same references. Keep an intentionally thinner or heavier design available.
- Inspect the returned PNG and share the HTML preview. Show the relevant before and after views in chat. A row compares the input, candidate and optional heavier version on light and dark backgrounds. Check the glyph, cutouts, straight edges, accent location and actual 16/20/24 px appearance. If weight drifts, compare alternatives. Never silently promote an adjusted variant. Match the user’s choice to the one-based `option` shown in the preview. The original `cell` includes reference positions. A heavier variant shares the same option and has `addedWidth`.
- For a preview request stop at candidates. Once the choice is clear, call `select_project_icons` with `expectedRevision` and only the requested `changes`, each containing `name` and `versionId`. For undo, use the previous field or an earlier version ID from history, or null for the built-in default. Do not edit stored files directly.
- To update an existing canvas, call `apply_artifact_icons` with the new revision as `expectedRevision`, the reviewed artifact's `expectedUpdatedAt`, `artifactId`, `projectId` and explicit `names`. All matching managed slots in that artifact change together. Re-read the artifact and verify unrelated icons, then open it. Report selection separately if applying is blocked. Never retry a stale write without comparing the newer versions. Respect locks.
- When asked for files, call `export_project_icons` with `projectId`, `expectedRevision` and optionally `names`. Return the local ZIP path. For an external codebase, use the project's asset conventions and modify only requested mappings, then test its actual UI. The Studio tools update Antielement artifacts and the local icon library. They do not automatically edit a linked codebase.
