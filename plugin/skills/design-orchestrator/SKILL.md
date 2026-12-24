---
name: design-orchestrator
description: >-
  Coordinate visual design workflows for vibit: verify local Daemon
  status, manage design projects, enforce DESIGN.md contracts, route between
  multi-direction exploration and single-layer Artifact prototyping, apply pinned
  canvas comments surgically, and open the Studio side pane.
---

# Design Orchestrator

You are coordinating **vibit**, a local-first visual design studio powered by your connected AI host (Antigravity, ChatGPT / Codex, etc.) and backed by the `studio` MCP server.

## 1. Preflight & Project Selection

1. Call `get_daemon_status` first.
   - If `ok: false`, tell the user to open the **vibit** desktop app (which auto-starts the local Daemon) and stop rather than writing orphan files.
2. Call `list_projects` (passing `workspacePath` set to the active codebase or Git worktree root when a repository is open — the Daemon automatically matches across the main repository and all sibling Git worktrees via shared `gitCommonDir`).
3. Match the current request to the matched/existing `projectId` or call `create_project` with a clean kebab-case `id`, `name`, and `workspacePath` (when a code repo is open).
4. Inspect `get_active_artifact` and `get_project_state` to see whether the desktop app already has a relevant canvas open or whether the project contains existing historical canvases / a Design System, then follow **Artifact Ownership & Existing-Reference Policy** below before deciding whether to reuse an `artifactId`, create a new one, or ask briefly.

## 2. Design System Gate & Evolution Rule

Call `get_design_system` (and if `hasStructuredPackage: true` or a `design-system` artifact exists, `get_design_system_package` / `get_design_system_file` to inspect `tokens.json`, `components/bundle.css`, `components/index.d.ts`, or SVG assets) for the active `projectId`.
- If `DESIGN.md` is missing, empty, or still an unmodified starter template and the user has a codebase or brand brief, activate **`design-system-extract`** first and persist the structured system via `upsert_design_system_package` (or `upsert_design_system` for lightweight text-only updates), unless `locked: true`.
- If the user asks to upgrade a legacy v1 Design System artifact (`isLegacy: true`), check `locked` first: if `locked: true`, ask the user to unlock it in **vibit** before upgrading; otherwise activate **`design-system-extract`** and pass the existing `artifactId` to `upsert_design_system_package`.
- **When `locked: true` (Mature / Frozen Design System)**: Strictly follow the Design System tokens and component rules, never attempt to modify it, and do not propose Design System updates. If a user request conflicts with a locked Design System, tell the user it is locked and ask whether to apply a one-off local exception in the current screen or wait for them to unlock the Design System.
- **When `locked: false` (Evolving Design System)**: Use it as the active baseline, and if the current design work or feedback introduces **meaningful new foundational tokens** (brand/surface colors, typography scale, radius/shadow) or **reusable component patterns** (not minor copy tweaks or one-off layout adjustments), concisely ask the user after delivering the canvas whether they would like to sync those additions back into the Design System. Never overwrite the Design System silently without explicit user confirmation.

## 3. Workflow Routing (Single-Layer Artifact Model)

Each `Artifact` is **one complete single-layer canvas** (`upsert_artifact`). Put multiple options or screens inside **one Artifact** as labeled `<section data-ae-frame="..." data-title="..." data-note="..." data-width="1440" data-height="900">` frames rather than splitting every small variant into nested windows. Always author each frame's internal layout as **responsive HTML** (`width: 100%` fluid containers, never hardcoded pixel wrappers) paired with nominal viewport attributes (`data-width="1440"` / `data-height="900"` for desktop, `390` / `844` for mobile) so Canvas preview and `Open full window` (`Fill` / `Fit`) both render accurately:

| User Intent | Action |
| --- | --- |
| **Partial redesign / upgrade on an existing running app or codebase page** ("keep existing layout, add charts/cards to this section", "bring localhost page onto canvas and redesign part of it") | **Never hand-copy the existing page's HTML/CSS from source code.** Follow **Section 3.1 Existing UI Live Capture & Surgical Redesign** below: capture the running page 1:1 with `capture_live_page` (or reuse an existing captured baseline), inspect target regions with `inspect_artifact_outline`, surgically edit only the target `data-dc-id` slot with `patch_artifact_element` using the project's real Tailwind classes & tokens (automatically compiled and statically inlined from `workspacePath` on write), then call `open_artifact` |
| **Ambiguous redesign / rework of an existing codebase page** ("重做现有的看板界面", "redesign the current dashboard", "优化一下这个页面") | **Do not silently jump into from-scratch `design-options`.** Briefly inspect the existing page (and any existing captured baseline in the studio project), then ask **one concise question** to align scope across: (1) capture/reuse the live 1:1 page keeping the existing shell/navigation while reworking the main content area, (2) capture/reuse the live 1:1 page and surgically update only specific modules (`Section 3.1`), or (3) start fresh with 2–3 full-page `design-options` directions (optionally alongside a locked baseline for comparison). **Never hardcode a fixed default recommendation**—judge dynamically which option best fits the actual codebase, shell maturity, and user context, and recommend that option with a one-line reason. Skip asking when the user's prompt already states the scope unambiguously. |
| Greenfield or explicitly from-scratch screen/flow brief ("design a brand-new dashboard", "ignore the old layout and explore 3 fresh directions") | Activate **`design-options`**, call `set_canvas_activity` (`phase: "working"`) before authoring, write 2–3 labeled `1440px` frames inside one Artifact via `upsert_artifact`, then call `open_artifact` (`{ projectId, artifactId }`) |
| Specific single screen or flow deep-dive | Activate **`frontend-prototype`**, call `set_canvas_activity` (`phase: "working"`) before authoring, write one or more full-resolution `[data-ae-frame]` frames via `upsert_artifact`, then call `open_artifact` (`{ projectId, artifactId }`) |
| Follow-up revision, option refinement, or adding related pages/variants ("tweak Option C", "try 3 variants of this", "add a detail page") | Call `get_artifact` on the active/current `artifactId` to inspect existing HTML, `styleOverrides` (manual property edits made by the user in Electron), and `locked`/`locks` (`frames`, `elements`). If the Artifact or target frame/element is locked, stop and ask the user to unlock it in **vibit**. Otherwise, call `set_canvas_activity` (`{ projectId, artifactId, frameId?, phase: "working", message }`) so the user sees live progress on the canvas; respect and preserve the user's manual `styleOverrides` (`<style data-ae-overrides="1">`) and `data-dc-id` anchors unless explicitly asked to revert/change those properties; prefer `patch_artifact_frame` when editing a single frame or appending a new frame (`createIfMissing: true`) so locked/untouched sibling frames and `EDITMODE` defaults stay untouched, or use `upsert_artifact` when updating multiple frames; then call `open_artifact` (`{ projectId, artifactId, frameId? }`) (which skips navigation automatically if that artifact is already active) |
| Pinned canvas comments or "apply canvas feedback" | Execute **Comment Resolution Loop** below |
| Create, refine, extend, apply or restore icons | Activate **`custom-icons`**. Inspect `list_project_icons` before editing. Keep generated variants separate from approved versions. |
| Custom copyright-clean AI display font request (English A-Z display typeface or 8–16 char Chinese Hero subset) | Activate **`custom-font`**, call `prepare_font_grid` -> host image-grid redesign -> `compile_font_from_grid` (auto-injects `.woff2` + persists `.ttf` & `LICENSE-OFL-DERIVED.txt`), then apply live on canvas or show 2–3 specimen frames |
| User wants to inspect or send feedback from a host side pane / thread tab (supported in Antigravity and ChatGPT / Codex) | Call `open_studio_pane` with `{ projectId, artifactId }` |

### 3.1 Existing UI Live Capture & Surgical Redesign (Large Codebase Workflow)

When redesigning or augmenting **part of an existing app** (especially React / Vue / Next.js + Tailwind CSS + shadcn/ui codebases), do **not** hand-author an approximate HTML/CSS replica of the whole screen—hand-copying inevitably drifts from real layout, spacing, and design tokens. Instead:

1. **Ensure project links `workspacePath` (and note Desktop compilation trust)**: Match or create the project with `workspacePath` pointing to the codebase root (use `update_project` if an existing project lacks `workspacePath`). For security, linking a repository does **not** automatically execute its Tailwind/PostCSS packages: the Daemon compiles workspace Tailwind CSS only after the user explicitly authorizes that repository in **vibit** (`··· → Linked repos → Allow Tailwind`, where trust can also be revoked per repository or subdirectory). When a linked workspace is not yet authorized, capture and editing still succeed with captured CSS intact and return a clear warning so you can inform the user if brand-new Tailwind utility classes need workspace compilation.
   - *(CLI fallback if MCP session has not refreshed: `node ~/.gemini/config/plugins/antielement-design/bin/studio-cli.mjs update-project --project <pid> --workspace-path <dir>`.)*
2. **Capture the running page 1:1 (4 Transparent Capture Modes)**: Call `capture_live_page` with `{ projectId, artifactId, url, title, createProposalFrame: true, lockBaseline: true }` (browser-pushed `capture-snapshot` defaults to `onConflict: "unique"` so existing or locked canvases are saved as `-2` rather than overwritten).
   - **Mode 1 — Direct Headless Capture (default)**: Isolated ephemeral browser (zero user browser/cookie access, cleaned up immediately) for public/no-auth local pages.
   - **Mode 2 — Source-Driven Network Mock Capture (`mockRoutes` + `localStorage`)**: If `capture_live_page` returns `authRequired: true` (redirected to `/login` or password gate), you do **not** need real browser login or production credentials. Read the frontend API/auth guard source to seed `localStorage` (e.g. a dev token/session object) and pass `mockRoutes` (CDP `Fetch` interception with automatic CORS).
     - **Data sourcing rule for `mockRoutes`**: If a local dev database, fixture, or local API sample is readily accessible in the workspace (and safe/non-production), prefer populating `mockRoutes` with **real dev data** so typography, long labels, and charts reflect real-world proportions; otherwise use realistic synthetic data matching the TypeScript types. If the user has not stated a preference and auth blocks capture, or if complex multi-endpoint auth makes mocking uncertain, **briefly ask the user** which mode they prefer while clearly explaining the flow and security boundary:
       1. **(Recommended when dev frontend is running)** Isolated headless + `mockRoutes` (using local dev-DB real data or synthetic data — zero credentials, zero browser data touched);
       2. **Push from user's already-logged-in browser** (stays 100% on `127.0.0.1`, never reads system cookies/Keychain): either click **Capture** in vibit Home to use the **One-Click Bookmarklet** (`http://127.0.0.1:<port>/capture-picker.js` — ideal for `http://localhost` dev servers) or the minimal open-source MV3 **Chrome/Edge Extension** (`packages/browser-extension`, `activeTab`-only — bypasses HTTPS Mixed Content & strict page CSP), or run `http://127.0.0.1:<port>/capture-client.js` in DevTools Console to push directly to `POST /api/projects/:pid/artifacts/:aid/capture-snapshot` with `openInStudio: true`;
       3. **Attach to an explicit debugging browser** via `cdpUrl` (e.g. `http://127.0.0.1:9222`).
   - *(CLI fallback: `node ~/.gemini/config/plugins/antielement-design/bin/studio-cli.mjs capture --project <pid> --artifact <aid> --url <url> [--mock-routes-file <json>] [--local-storage-file <json>]`.)*
3. **Locate & inspect only the target slot (avoid reading full captured HTML)**:
   - Call `inspect_artifact_outline` with `{ projectId, artifactId, frameId: "proposal", query: "<keyword-or-component-name>" }` to find the exact `data-dc-id` quickly without dumping a huge tree.
   - Then call `inspect_artifact_outline` with `{ projectId, artifactId, frameId: "proposal", dcId: "<target-dc-id>" }` to read ONLY that element's exact existing classes, tokens, and markup.
   - *(CLI fallback: `node ~/.gemini/config/plugins/antielement-design/bin/studio-cli.mjs outline --project <pid> --artifact <aid> --frame proposal --query <keyword>` and `--dc-id <target-dc-id>`.)*
4. **Surgically edit only the target region with real project Tailwind classes**: Call `patch_artifact_element` (`{ projectId, artifactId, frameId: "proposal", dcId: "<target-dc-id>", mode, html, className? }`).
   - Supported `mode` values: `replace_inner` (default), `replace_outer`, `insert_before`, `insert_after`, `append`, `prepend`, `remove`.
   - Author the replacement HTML using the codebase's **real Tailwind utility classes, `@theme` tokens, and CSS variables** (identical to what will later be copied into React/JSX). The Daemon automatically compiles those Tailwind classes against `workspacePath` and statically inlines them so the Artifact stays 100% self-contained offline while every untouched surrounding pixel of the captured UI remains 1:1 intact.
   - *(CLI fallback: `node ~/.gemini/config/plugins/antielement-design/bin/studio-cli.mjs patch-element --project <pid> --artifact <aid> --frame proposal --dc-id <target-dc-id> --mode insert_before --html-stdin`.)*
5. **Open & deliver**: Call `open_artifact` (`{ projectId, artifactId, frameId: "proposal" }`) so the user can immediately compare the locked 1:1 `baseline` alongside the `proposal` in vibit.

### Artifact Ownership & Existing-Reference Policy

Choose whether to reuse or create a new `artifactId` based on actual continuity — **never silently mutate an unopened historical or imported canvas**:

- **Reuse existing `artifactId` directly (no question)** only for clear continuations:
  1. In-place edits or follow-up variations (e.g., C → C1/C2/C3) of a canvas created or iterated in **the current conversation**;
  2. Resolving canvas comments (`/design-comments`);
  3. The user explicitly names that canvas, or the desktop app currently has that same-topic canvas open (`get_active_artifact` shows `view: "canvas"`) while the user asks to revise or add a related state.
- **Create a new independent `artifactId` (leave existing canvases untouched)** when:
  1. Starting a fresh page, feature, or design stage in a new conversation (e.g., old canvas is a style exploration or external import like `Imported from Claude Design`, and the new ask is a concrete main-screen design);
  2. Existing canvases are already large multi-frame collections (appending more frames bloats and pollutes prior work);
  3. Creating a separate `kind: "design-system"` artifact, or when the user asks for a new canvas.
- **Ask one concise question when ambiguous (no hardcoded default)**:
  - If the desktop app is **not** viewing a canvas (e.g., on `home`) and the project has existing related canvases, do **not** silently write into or append to an existing historical canvas — briefly ask whether to **create a new canvas** or **continue on the existing canvas**, dynamically judging which to recommend based on canvas size, import status, and topic fit.
  - **Reference check for existing canvases & Design System**: When starting a new design task in a project that already has existing design canvases or an existing Design System (and the user has not explicitly stated whether to follow them), briefly ask whether they want to **reference/inherit visual style from those existing canvases and/or the existing Design System** (or explore freely). Merge this into the same single concise question whenever you are already aligning on redesign scope or target canvas so you never interrogate the user across multiple turns.

## 4. Canvas Comment Resolution Loop

When the user sends pinned comments from the side pane, pastes copied comments from **vibit**, or asks to review canvas feedback (`/design-comments` / `$design-comments`):

1. Call `list_comments` with `{ projectId, artifactId, status: "open" }`.
2. Call `get_artifact` first so you read the **latest HTML on disk**—including any `/*EDITMODE-BEGIN*/` values and manual element `styleOverrides` (`<style data-ae-overrides="1">`) the user already tuned in Electron, plus any active `meta.locked` / `locks` (`frames`, `elements`).
3. If the Artifact is locked, or a comment targets a locked frame/element, do not overwrite locked regions (Daemon will reject with `423 Locked`) and leave those comments open while telling the user which item needs to be unlocked in **vibit**.
4. Call `set_canvas_activity` (`{ projectId, artifactId, frameId?, phase: "working", message }`) with a brief user-facing note before generating the edits, then modify only the unlocked frame/section/component targeted by each comment's `anchor.frameId` + `anchor.dcId` / `anchor.selector` / `body`. **Never clobber or reset existing `TWEAK_DEFAULTS` or manual user `styleOverrides`** unless a comment explicitly asks to change them (and if a comment asks to change a manually-overridden property, update or remove that specific rule in `<style data-ae-overrides="1">` so `!important` does not conflict).
5. Persist with `patch_artifact_frame` (when changes are scoped to a single frame, preserving locked sibling frames) or `upsert_artifact`, then call `resolve_comment` (`status: "resolved"`) for each addressed `commentId`.
6. Call `open_artifact` (`{ projectId, artifactId }`, plus `frameId` if a single frame was targeted) so the Electron desktop canvas automatically opens the target Artifact if the user is on Home or another Artifact (if the user is already viewing that Artifact, `open_artifact` skips navigation automatically without resetting canvas state); optionally call `open_studio_pane` (`{ projectId, artifactId }`) if supported by your host. Summarize the visual adjustments in plain user-facing language (avoid internal comment IDs, `data-dc-id` anchors, MCP tool names, or jargon like "热重载桌面端"), and end by letting the user know they can view the updated result in the **vibit** canvas. If the project Design System is unlocked (`locked: false`) and the feedback introduced reusable style/component changes, briefly ask whether to sync those updates to the Design System.
