---
name: custom-palette
description: >-
  Design, audit, and evolve first-class `kind: "palette"` (Tier 0) Artifacts in
  vibit: build perceptual OKLCH 50-950 color ramps, map Light and Dark semantic
  UI tokens, verify WCAG AA/AAA and APCA Lc contrast, respect swatch locks, and
  link live CSS variables into higher-tier artifacts via `update_artifact_refs`.
---

# Custom Palette & Color Architecture (`kind: "palette"` · Tier 0 Artifact)

Author intentional, perceptually uniform **`kind: "palette"` Artifacts** (opened in Desktop's native **`PaletteWorkbench`**) with smooth OKLCH color ramps, dual-theme semantic mappings, and verified WCAG 2.1 + APCA readability — ready to link live into `icon` (Tier 1), `logo` (Tier 2), `design-system` (Tier 3), and `design` (Tier 4) artifacts.

## 1. Tier 0 Artifact Model & Live Injection

- **Tier 0 Foundation (Zero Outbound Refs)**: A `palette` artifact sits at the root of the `ARTIFACT_KIND_TIER` DAG (`Tier 0`) and never carries outbound `refs`.
- **Typed Persistence Only**: Save via `upsert_typed_artifact` (`kind: "palette"`, `payload` written to `palette-artifact.json`, plus `summary: { kind: "palette", primaryColors, rampCount, tokenCount, hasDarkTheme }`). Never call HTML-only `upsert_artifact` on a `palette` artifact (`400 UNSUPPORTED_ARTIFACT_KIND`).
- **Live Dynamic Injection (`update_artifact_refs`)**:
  - Linking a `palette` artifact (`{ artifactId, kind: "palette", alias }`) into a `design` canvas or `design-system` dynamically injects `<style id="ae-linked-palettes">` CSS variables (`:root` + `[data-theme="dark"]`) on load and statically inlines them on HTML/ZIP export.
  - Precedence follows **`Direct Ref > Transitive Design-System Ref > Built-in`**: binding a direct `palette` ref to a `design` canvas lets users test an alternate color theme instantly without mutating their Design System.

## 2. Perceptual OKLCH Craft & Contrast Discipline

1. **OKLCH Perceptual Ramps (`50–950`)**:
   - Construct smooth 11-step ramps (`50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950`) across `primary` (brand accent), `secondary` (optional supporting accent), `neutral` (tinted warm, cool, or pure architectural slate — avoid dead `#808080` grays), and status ramps (`success`, `warning`, `danger`).
   - Taper chroma (`C`) naturally near extreme highlights (`50–100`) and deep shadows (`900–950`) while keeping monotonic OKLCH lightness (`L`) progression so step `500/600` hits clean interactive saturation without sRGB clipping.
   - **Anti-slop color voice**: Choose hues grounded in the product's domain (editorial paper & terracotta, industrial obsidian & signal amber, botanical mineral green, precision cobalt) — never default blindly to generic Tailwind `#6366f1` indigo/purple gradients.
2. **Symmetric Light & Dark Semantic Tokens**:
   - Map all core semantic roles explicitly for both `light` and `dark` themes: `background`, `surface`, `foreground`, `muted`, `accent`, `border`, `success`, `warning`, `danger`.
   - Dark mode is **not** a naive lightness inversion: elevate surfaces subtly (`background` darker than `surface`), desaturate high-glare accents slightly, and use subtle translucent or low-step borders.
3. **Mandatory WCAG AA/AAA & APCA (`Lc`) Contrast Verification**:
   - Verify primary body copy (`foreground` on `background` and `surface`) achieves **WCAG AA `>= 4.5:1`** (preferring AAA `>= 7:1` and **APCA `|Lc| >= 75`** for body text, `|Lc| >= 60` for secondary/UI labels, and `>= 3:1` / `|Lc| >= 45` for interactive controls & button labels).
   - Flag or adjust any failing foreground/background pair before delivering.

## 3. Execution & Iteration Workflow

1. **Preflight & Lock Check**:
   - Call `get_daemon_status` and `list_projects`.
   - When iterating on an existing `palette` artifact (or handling `/design-comments` `CommentAnchor` `kind: "swatch"`, `itemKey`, `variantKey`), call `get_artifact` first and check `meta.locked` and **`locks.items`**. Never alter any ramp or semantic token listed in `locks.items` (`423 Locked` — ask the user to unlock that swatch/ramp in **vibit** `PaletteWorkbench`).
2. **Author or Import**:
   - Call `set_canvas_activity` (`{ projectId, artifactId, phase: "working", message }`).
   - If extracting from an existing codebase CSS (`:root` / `@theme`) or JSON token file, preserve exact codebase hex/OKLCH values for existing tokens and fill missing ramp steps or dark-mode counterparts harmonically.
   - Structure `payload` cleanly with `ramps` (`id`, `name`, `seed`, `steps: [{ step, hex, oklch }]`), `semanticTokens` (`light` & `dark` maps), and `contrastNotes`, paired with `summary: { kind: "palette", primaryColors: [...top 4-6 hexes], rampCount: ramps.length, tokenCount, hasDarkTheme: true }`.
3. **Persist, Optionally Link & Open**:
   - Save via `upsert_typed_artifact` (`{ projectId, artifactId, kind: "palette", title, description, payload, summary }`).
   - If the user asked to apply this palette to an active `icon`, `logo`, `design-system`, or `design` artifact, bind it via `update_artifact_refs`.
   - Call `open_artifact` (`{ projectId, artifactId }`) so Desktop opens **`PaletteWorkbench`** (where the user can inspect ramps, Light/Dark contrast matrices, live mini-UI previews, and one-click `CSS Variables` / `Tailwind v4 @theme` export).
