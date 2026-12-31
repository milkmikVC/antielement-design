---
name: design-orchestrator
description: >-
  Coordinate visual design workflows for vibit across 7 polymorphic Artifact
  kinds (design, design-system, icon, font, palette, logo, motion): verify local Daemon
  status, inspect workspaceMotionProfile, apply the Explicit Opt-In Design
  System policy, manage O(1) tiered acyclic refs, route cause-and-effect
  interactive prototyping (window.aeCanvas + 3-layer Tweaks) and foundation
  workbenches, route video production to motion-video, resolve polymorphic comments surgically, and enforce honest
  codebase handoff.
---

# Design Orchestrator

You are coordinating **vibit**, a local-first visual design studio powered by your connected AI host (Antigravity, ChatGPT / Codex, etc.) and backed by the `studio` MCP server.

## 1. Preflight & Project Selection

1. Call `get_daemon_status` first.
   - If `ok: false`, tell the user to open the **vibit** desktop app (which auto-starts the local Daemon) and stop rather than writing orphan files.
2. Call `list_projects` (passing `workspacePath` set to the active codebase or Git worktree root when a repository is open — the Daemon automatically matches across the main repository and all sibling Git worktrees via shared `gitCommonDir`).
3. Match the current request to the matched/existing `projectId` or call `create_project` with a clean kebab-case `id`, `name`, and `workspacePath` (when a code repo is open).
4. Inspect `get_active_artifact` and `get_project_state` (which also returns `workspaceMotionProfile`: a read-only scan of the linked repo's `package.json` detecting `motion`, `framer-motion`, `gsap`, `@paper-design/shaders`, `three`, and Tailwind/CSS animation plugins alongside `recommendedHandoffMode`) to see whether Desktop already has a relevant artifact tab focused or whether the project contains existing artifacts, then follow **Artifact Ownership Policy** below.

## 2. Explicit Opt-In Design System Policy (No Mandatory Gate, Zero Unsolicited Prompts)

- **Default behavior — Free exploration & authoring**: Creating or exploring UI screens (`design-options`, `frontend-prototype`, `capture_live_page`) or foundation assets (`palette`, `font`, `icon`, `logo`) does **NOT** read, reference, bind, or extract a Design System by default.
- **Never interrupt to ask about Design Systems**: Do **NOT** ask *"Do you want to reference an existing Design System?"* or auto-run `get_design_system` / `design-system-extract` on ordinary design requests.
- **Only read or apply a `kind: "design-system"` Artifact in three explicit opt-in cases**:
  1. The user **explicitly asks in their prompt** to use, create, or extract a Design System;
  2. The user invokes **`/design-system`** (or **`$design-system`** in Codex) — route immediately to **`design-system`**;
  3. You are **iterating or resolving comments (`/design-comments`) on an existing canvas whose `meta.refs` ALREADY contains a `kind: "design-system"` reference** (including legacy `meta.designSystemId` normalized into `meta.refs`).
- **Per-artifact isolation & lock rules when a `design-system` IS explicitly active/bound**:
  - Multiple `kind: "design-system"` artifacts can coexist in one project without polluting each other or overwriting project-root `DESIGN.md` (project-root sync only happens for `manifest.primaryDesignSystemId` or explicit `syncToProject: true`).
  - Locking Design System Artifact A **only** locks Artifact A and never blocks unlocked Design System Artifact B or unbound `design` canvases.
  - When working on a canvas explicitly bound to a `design-system` ref: if that bound DS artifact has `locked: true`, treat its tokens (including `DesignSystemTokens.motion`) and component contracts as frozen and never propose updating it; if `locked: false` and the iteration introduces meaningful new foundational tokens or reusable components, you may briefly ask after delivering the canvas whether to sync them back into that bound Design System artifact (never overwrite silently).

## 3. Polymorphic 7-Kind Artifacts & Tiered Acyclic `refs[]`

vibit supports **7 first-class `ArtifactKind`s** organized into a strict O(1) acyclic tier hierarchy (`sourceTier > targetTier` enforced by `update_artifact_refs`):

| Tier | `ArtifactKind` | Storage & Desktop Surface | Allowed Outbound `refs[]` (`update_artifact_refs`) | Consumption in Higher Tiers |
| --- | --- | --- | --- | --- |
| **Tier 0** | `palette` | `palette-artifact.json` (`PaletteWorkbench`) | None | **Live dynamic injection** (`<style id="ae-linked-palettes">`, static CSS inline on export) |
| **Tier 1** | `font` | `font-artifact.json` + `files/` (`FontWorkbench`) | None | **Live dynamic injection** (`@font-face`, base64 data-URI inline on offline export) |
| **Tier 1** | `icon` | `icon-artifact.json` + `versions/` (`IconWorkbench`) | Up to `1` `palette` | **Inline SVG snapshot** (`<span data-ae-icon="@alias/name">`) + **atomic `423`-guarded sync** (`lastSyncedRevision`) |
| **Tier 2** | `logo` | `logo-artifact.json` + `versions/` (`LogoWorkbench`) | Up to `1` `palette` + `1` `font` | **Inline SVG snapshot** (`<span data-ae-logo="@alias/lockup">`) + **atomic `423`-guarded sync** (`lastSyncedRevision`) |
| **Tier 3** | `design-system` | `index.html` + `design-system/` v2 package | Up to `1` `palette`, `N` `font`, `N` `icon`, `1` `logo` | Opt-in binding on `design` canvases via `meta.refs` |
| **Tier 4** | `design` | `index.html` single-layer `[data-ae-frame]` canvas | Up to `1` `design-system` + `N` `palette`/`font`/`icon`/`logo` | Top-level interactive product screens & explorations |
| **Tier 4** | `motion` | Standard HyperFrames HTML project + `motion.vibit.json` (`MotionWorkbench`) | Up to `1` `design-system` + `N` `palette`/`font`/`icon`/`logo` | Top-level video compositions, demos & exports (`assets/brand/` offline snapshot) |

- **Effective Precedence (`resolveEffectiveArtifactRefs`)**: **`Direct Ref > Transitive Design-System Ref > Built-in`** — a `design` canvas's direct `palette`, `font`, `icon`, or `logo` ref overrides any same-kind/alias ref inherited through its bound `design-system`, which in turn overrides built-in defaults (12 curated EN/ZH fonts and built-in Lucide/Heroicons).
- **Write & Lifecycle Guards**:
  - HTML write tools (`upsert_artifact`, `patch_artifact_frame`, `patch_artifact_element`, `update_canvas_elements`, `patch_artifact_source`, `patch_artifact_editmode`) and the `window.aeCanvas` / `_vendor/` interactive motion runtime apply **only** to `design` and `design-system` (non-HTML kinds return `400 UNSUPPORTED_ARTIFACT_KIND` and never receive canvas motion runtime injection) and preserve `meta.refs` / `summary`.
  - For the four foundation asset kinds, use `font_artifact_op`, `icon_artifact_op`, `palette_artifact_op` or `logo_artifact_op` with the same project and artifact throughout. Domain operations persist their own results. Use `upsert_typed_artifact` only for an intentional full JSON replacement after reading the latest state. Send `expectedUpdatedAt` and preserve locked items.
  - Use `duplicate_artifact` to clone an entire artifact directory within a project (preserving outbound `refs`, `tweaks.json`, and `_vendor/`), and `move_artifact` to move across projects (`409 ARTIFACT_HAS_REFERENCES` blocks moving artifacts that have outbound or inbound refs; `409 ARTIFACT_REFERENCED_BY_OTHERS` blocks deleting or archiving any artifact referenced by active or archived artifacts).

## 3.1 Incremental canvas editing

- For an existing HTML canvas, call `inspect_artifact_outline` first. Use `frameId` and `dcId` for a small region or `sourceQuery` with a visible phrase to find its exact source, including CSS, templates and JavaScript. For source matches use `contextLines`, optional `caseSensitive: false` or `regex: true`, then read just the relevant 1-based `startLine`–`endLine` range. Use `owner` with optional `include` to read related blocks. When preserving behavior, request the component and its handler together before editing: pass `frameId`, `dcId`, `owner` (same as the component ID) and `include: ["script"]` in that outline call. If missing, search for the handler as needed. Resume truncated reads with `sourceOffset: nextOffset` and the same filters. Avoid paging through entire files. Preserve locks, manual style edits, tweaks, refs and stable IDs. Reserve `get_artifact` for an intentional full read.
- For plain text, inline CSS and duplication on stable saved nodes, use a single `update_canvas_elements` batch per frame. Set `duplicateAs` on the source item to create a sibling copy with a fresh ID. Text or style on that item changes the copy only. Check the returned ID map and preserve delegated behavior.
- For a live check on an open design, include `verify` in the final `update_canvas_elements`, `patch_artifact_element` or `patch_artifact_source` call. For example, for a requested visual check pass `verify: {"dcId":"card","screenshot":true}` using the actual containing component ID. Source patches also require `frameId` inside `verify`. A unique new visible `textQuery` (including an input placeholder) can replace `dcId`. Omit screenshots when only node details or computed styles are needed. Avoid unrelated regions and user data.
- Review the returned `verification` and optional image. If they cover the requested changes, finish without repeating the screenshot or rereading the same code. `observed` means the saved revision was inspected. Check visibility, clipping and the actual result. A screenshot cannot prove interaction. Test dynamic UI when possible. If `unavailable`, the edit is already saved. Never repeat it to get a screenshot. Use `inspect_canvas_view` for another region, a changed view or an outstanding check. If the desktop is unavailable, state what could not be verified.
- For exact source edits use `patch_artifact_source` with unique literal `before` and `after` fragments from the same revision. If a script fills or replaces an empty container, edit the template or generating source. Never resend abbreviated HTML or put unrelated scripts and styles into a toolbar. For regions use `patch_artifact_element`, for whole screens use `patch_artifact_frame`, for parameter changes use `patch_artifact_editmode`.
- For a new multi-region screen call `upsert_artifact` with a valid, styled first region, shared CSS and stable `data-dc-id` slots inside `section[data-ae-frame]`. Immediately `open_artifact` so the user can see it. Then build each remaining meaningful region in order with `patch_artifact_element` (append or replace_inner). Keep each save usable. Group related controls into one call. Keep dynamic markup in named `<template data-dc-id="…">` elements and label associated styles and scripts with the same `data-ae-owner`. Wire event delegation on a stable ancestor before inserting controls, or save the controls and their behavior together. Never show an enabled button that does nothing.
- Send one fresh `editGroupId` across consecutive writes for this request. For existing content pass the last `updatedAt` as `expectedUpdatedAt`, then use each write’s `meta.updatedAt` for the next. On conflict inspect the latest target and reapply only outstanding work. Verify related changes in one targeted check when possible. Avoid repeated reads per label or reopening the same canvas. Test dynamic UI after reopening the affected component when available. Stop on locked targets.

## 4. Workflow Routing

Each `kind: "design"` Artifact is **one complete single-layer canvas** (`upsert_artifact`) containing labeled `<section data-ae-frame="..." data-title="..." data-note="..." data-width="1440" data-height="900">` frames (`width: 100%` fluid responsive internals, `1440`/`900` desktop or `390`/`844` mobile nominal viewport attributes, cause-and-effect interactive feedback, `window.aeCanvas` context/replay/static hooks, and 3-layer `/*EDITMODE-BEGIN*/` Tweaks):

| User Intent | Action |
| --- | --- |
| **Explicit Design System request or `/design-system` (`$design-system`)** ("extract a design system", "bind Brand DS to this canvas", "design a billing page using Nora DS") | Activate **`design-system`** (delegating codebase/brief extraction—including `DesignSystemTokens.motion`—to **`design-system-extract`** when creating or upgrading a `kind: "design-system"` artifact, and calling `update_artifact_refs` when binding to a target canvas) |
| **Partial redesign / upgrade on an existing running app or codebase page** ("keep existing layout, add charts/cards to this section") | Follow **Section 4.1 Existing UI Live Capture & Surgical Redesign**: `capture_live_page` -> `inspect_artifact_outline` -> `patch_artifact_element` with real workspace Tailwind classes -> `open_artifact` |
| **Ambiguous redesign / rework of an existing codebase page** ("重做现有的看板界面", "redesign the current dashboard") | Ask **one concise scope question** comparing: (1) 1:1 live capture keeping existing shell/navigation while reworking content, (2) 1:1 live capture with surgical module edits (`Section 4.1`), or (3) 2–3 fresh from-scratch `design-options` directions. Dynamically recommend the best-fitting option with a one-line reason (no hardcoded default; never bundle unsolicited DS questions). |
| **Greenfield multi-direction or interaction-feel exploration** ("explore 3 directions for a settings dashboard", "compare instant vs trajectory card filter") | Activate **`design-options`**, call `set_canvas_activity` (`phase: "working"`), build 2–3 labeled frames with `window.aeCanvas` + Tweaks in one `design` artifact following §3.1 (without reading/asking for a DS unless explicitly requested), then call `open_artifact` |
| **Specific single screen or interactive flow** | Activate **`frontend-prototype`** (designing cause-and-effect feedback without robotic stagger-all slop, wiring `window.aeCanvas` for `static-output` / `onReplay` / `getScrollHost`, and declaring optional `<script data-ae-lib="...">` only on demand), call `set_canvas_activity` (`phase: "working"`), build visible regions in order following §3.1 |
| **Follow-up revision on an existing canvas** | Keep the same artifact ID. Follow §3.1 with `inspect_artifact_outline`, `set_canvas_activity` and the smallest matching patch. Preserve user overrides and open the result with `open_artifact`. |
| **Translate / hand off approved canvas design into codebase source files** | Follow **Section 4.3 Honest Codebase Handoff Contract** using `workspaceMotionProfile` from `get_project_state` |
| **Color ramps, semantic light/dark tokens, or WCAG / APCA contrast audit** | Activate **`custom-palette`** (`kind: "palette"` Tier 0 artifact via `upsert_typed_artifact` + `open_artifact`) |
| **Custom copyright-clean AI display typeface or imported font specimen** | Activate **`custom-font`** (`kind: "font"` Tier 1 artifact + `font_artifact_op` + `open_artifact`) |
| **Bespoke icon set generation, candidate review, or `@alias/name` canvas sync** | Activate **`custom-icons`** (`kind: "icon"` Tier 1 artifact + `icon_artifact_op` + `open_artifact`) |
| **Apply a vibit icon set to project code or refresh existing icons** | Follow **`custom-icons` §5** to integrate the requested icons using the project's conventions. |
| **Brand logomark / wordmark / lockup matrix & Brand Kit (`.svg`/`.ico`/`.png`)** | Activate **`custom-logo`** (`kind: "logo"` Tier 2 artifact + `logo_artifact_op` + `open_artifact`) |
| **Video / motion composition, product promo, demo reel, dynamic title card, transparent WebM transition, caption-synced cut, or `/motion-video` (`$motion-video`)** ("让观众在 30 秒内看懂" — creator controls time, pacing, audio, transitions) | Activate **`motion-video`** (`kind: "motion"` Tier 4 artifact via `upsert_motion_artifact` / `patch_motion_composition` -> `inspect_motion_artifact` -> `open_artifact`; run `render_motion_artifact` only on explicit export requests) |
| **Pinned comments across HTML canvases or custom workbenches (`/design-comments` · `$design-comments`)** | Activate **`design-comments`** (polymorphic `element`, `glyph`, `icon`, `swatch`, `logo-variant`, and spatiotemporal `motion` comment resolution preserving locks, `styleOverrides`, and `tweakState.userOverrides`) |
| **Open host side pane / thread tab (Antigravity & Codex)** | Call `open_studio_pane` with `{ projectId, artifactId }` |

### 4.1 Existing UI Live Capture & Surgical Redesign (Large Codebase Workflow)

When redesigning or augmenting **part of an existing app** (React / Vue / Next.js + Tailwind CSS + shadcn/ui), never hand-copy the whole screen from source:

1. **Link `workspacePath` & respect Desktop Tailwind trust**: Match or update (`update_project`) `workspacePath` to the repo root. Workspace Tailwind compilation executes only after the user authorizes that repo in **vibit** (`··· → Linked repos → Allow Tailwind`); unauthorized workspaces still capture and patch cleanly with captured CSS intact plus a clear warning.
2. **Capture 1:1 (`capture_live_page`)**: Call `capture_live_page` (`{ projectId, artifactId, url, title, createProposalFrame: true, lockBaseline: true }`).
   - **Mode 1 — Direct Headless Capture**: Isolated ephemeral browser for public/no-auth local pages.
   - **Mode 2 — Source-Driven `mockRoutes` + `localStorage`**: When `authRequired: true`, inspect frontend auth/API types to seed `localStorage` and `mockRoutes` (preferring safe local dev fixtures/DB samples over generic placeholders). If mocking is uncertain or blocked, briefly offer: (1) isolated headless + `mockRoutes`, (2) `127.0.0.1` loopback push from the user's logged-in browser via **Capture** Bookmarklet / MV3 Extension (`packages/browser-extension`) / `capture-client.js`, or (3) explicit `cdpUrl`.
3. **Inspect target slot only**: Call `inspect_artifact_outline` with `{ projectId, artifactId, frameId: "proposal", query }` and then `{ ..., dcId }` to read only the target subtree.
4. **Patch surgically**: Call `patch_artifact_element` (`replace_inner`, `replace_outer`, `insert_before`, `insert_after`, `append`, `prepend`, `remove`) with the codebase's real Tailwind classes & tokens, then call `open_artifact` (`{ projectId, artifactId, frameId: "proposal" }`).

### 4.2 Artifact Ownership Policy

- **Reuse existing `artifactId` directly (no question)** only for clear continuations: same-conversation iterations, `/design-comments`, an explicitly named artifact, or the currently active same-topic tab in Desktop (`get_active_artifact`).
- **Create a new independent `artifactId` (leave existing artifacts untouched)** when starting a fresh page/stage in a new conversation, creating a separate `design-system` / `palette` / `font` / `icon` / `logo` artifact, or when existing canvases are external imports or large multi-frame collections.
- **Ask one concise ownership question when ambiguous**: If Desktop is on `home` (or an unrelated tab) and existing related artifacts could plausibly be continued, briefly ask whether to **create a new artifact** or **continue on the existing one** with a dynamic, context-based recommendation — **never** ask whether to reference a Design System unless the user brought it up.

### 4.3 Honest Codebase Handoff Contract (Canvas → Production Repository)

When implementing a canvas prototype in a linked `workspacePath`, follow **`custom-icons` §5** for screens with vibit icons. Use the approved artwork as local project assets.

1. **Inspect `workspaceMotionProfile` & user-tuned `tweakState` first**: Read `workspaceMotionProfile` from `get_project_state` (`hasMotion`, `hasFramerMotion`, `hasGsap`, `hasPaperShaders`, `hasThree`, `hasCssAnimationPlugin`, `recommendedHandoffMode`), `tweakState.effectiveValues` from `get_artifact`, and `DesignSystemTokens.motion` if a Design System is bound.
2. **Zero new dependencies for standard interactive transitions (`recommendedHandoffMode: "css-only"`)**: When the target repo does not have `motion` / `framer-motion` / `gsap` installed—even if the canvas prototype used `data-ae-lib="motion"` during exploration—implement button/switch feedback, menus expanding (`~160ms` or user-tuned Tweaks duration) from trigger `transform-origin`, drawers (`~220ms`), fades, and clean mid-transition interruption recovery directly with the project's existing CSS / Tailwind utilities (`0` new packages added to `package.json`).
3. **Explicit dependency trade-off for complex cross-container reflow**: For effects like filtering 9 cards down to 3 while preserving spatial movement trajectories across layout containers, explicitly state the options and trade-offs (native View Transitions API / lightweight vanilla FLIP with `0` dependencies vs. installing `motion` with user consent), then implement the chosen working solution in the repo. **Never** silently drop interactive behavior to deliver a dead static screen, and **never** sneak unapproved dependencies into `package.json`.

### 4.4 Motion Video Workbench Routing (`kind: "motion"`, Tier 4)

- **Time-ownership split (never conflate with `kind: "design"` interactive canvases)**:
  - **`"让观众在 30 秒内看懂"` -> `kind: "motion"` (`motion-video`)**: Route product launch promos, feature walkthrough videos, screen-recording demos, kinetic title cards, transparent `webm-alpha` overlays/transitions, voiceover/caption-synced cuts, website-to-video builds, and `/motion-video` (`$motion-video`) to **`motion-video`**.
  - **`"让我点一下试试"` -> `kind: "design"` (`frontend-prototype` / `design-options`)**: Keep interactive UI screens, clickable flows, hover/scroll prototypes, and `EDITMODE` tweakable canvases on `kind: "design"`.
- **Dedicated Motion MCP tools & explicit opt-in brand snapshots**:
  - Never call HTML canvas write tools (`upsert_artifact`, `patch_artifact_frame`, `patch_artifact_element`) on `kind: "motion"`; use `get_motion_artifact`, `upsert_motion_artifact`, `patch_motion_composition`, `inspect_motion_artifact`, `manage_motion_media`, `render_motion_artifact` (only when the user explicitly requests video export; on `428 RUNTIME_NOT_INSTALLED`, guide the user to click **Install** in **vibit** or confirm `motion_doctor({ install: true })`), and `motion_doctor`.
  - Materialize linked Tier 0–3 brand assets into offline `assets/brand/` (`preview_brand_sync` -> `sync_brand_assets` only on explicit user opt-in so historical videos and pinned `releases/` never silently mutate), enforce Level A standalone tweens per `#id` / `data-hf-id`, and pass `expectedRevision` (`409`) while respecting multi-layer `motionLocks` (`423`).
