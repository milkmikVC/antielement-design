---
name: design-options
description: >-
  Place 2 to 3 genuinely distinct UI/layout directions side by side on a single
  Artifact canvas as labeled 1440px (or 390px) frames for rapid comparison and
  1:1 inspection before committing to one direction.
---

# Design Options (Single-Layer Multi-Direction Exploration)

Before committing to a single direction on open-ended requests, place **2 to 3 genuinely different directions side by side inside ONE Artifact** so the user can compare structure, density, and visual voice on a single-layer canvas and click **1:1 Focus** on any option.

## 1. Diverge Meaningfully (Never Just Color Swaps)

Each option must differ in **information architecture and layout topology**, while honoring the project's `DESIGN.md` brand contract:

- **Option A — Editorial / Focused**: Generous whitespace, clear single-column or 2-column reading hierarchy, progressive disclosure for secondary controls.
- **Option B — Compact Power-User / Workbench**: High information density, split-pane or multi-rail navigation, visible keyboard shortcuts, inline status tables.
- **Option C — Asymmetric / Spatial**: Bold typographic anchor paired with a sticky inspector or modular grid.

## 2. Frame Markup & Resolution Rules

Place each option inside `<body>` as a `<section data-ae-frame>` element—the studio canvas runtime lays them out horizontally with clear text headings above each frame:

```html
<section
  data-ae-frame="option-a-editorial"
  data-title="Option A · Editorial"
  data-note="Whitespace-driven landing page with clear reading flow"
  data-width="1440"
>
  <!-- Fluid responsive page layout; never wrap inside another studio sidebar/chrome -->
</section>

<section
  data-ae-frame="option-b-workbench"
  data-title="Option B · Dense Workbench"
  data-note="Split navigation + telemetry table for power users"
  data-width="1440"
>
  <!-- Fluid responsive page layout -->
</section>
```

- **Standard widths & fluid internals (no visible resolutions)**: Use `data-width="1440"` for desktop web pages (or `data-width="390"` for mobile views) on `<section data-ae-frame>`, while keeping inner page containers fluid (`width: 100%; min-height: 100%`) so `Open full window -> Fill` stretches cleanly across wide screens and `Fit` preserves the nominal viewport proportion. **Never put pixel resolutions (`1440px`, `1440×900`) in `data-title`, `data-note`, or UI copy.** Never shrink desktop designs to cramped `1200×780` boxes, and use comfortable `14px–15px` desktop typography.
- **Natural height**: Let pages flow to their authentic full height; never clip content at `780px`.
- **Single-layer discipline**: Never draw simulated studio toolbars, nested frames, or fake window chrome inside a page unless the user literally asked to design an IDE/studio tool.
- Author every option strictly using **`frontend-prototype`** standards (`/*EDITMODE-BEGIN*/` defaults, `postMessage` handshake, `antielement:tweaks`, `data-dc-id` anchors) and persist via **`upsert_artifact`**.

## 3. Present Comparison

Call `open_studio_pane` if helpful, and give a concise 3-bullet comparison highlighting the tradeoff of each option so the user can inspect `1:1 Focus` in Electron or pin comments directly on any frame.
