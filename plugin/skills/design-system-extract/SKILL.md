---
name: design-system-extract
description: >-
  Scan an existing codebase, CSS tokens, Tailwind config, or user brand brief to
  generate or update a dual-layer DESIGN.md contract (YAML tokens + Markdown
  aesthetic philosophy and anti-slop rules) via the studio MCP server.
---

# Design System Extract

Create a **dual-layer `DESIGN.md`** that serves as the single source of truth for every Artifact in the project. Never guess visual tokens when concrete codebase evidence exists.

## 1. Evidence Gathering

When a local repository (`workspacePath` or active workspace) is available:
1. Search for CSS variables (`:root`, `@theme`), Tailwind configs (`tailwind.config.*`), design token files, and base typography/layout components.
2. Extract real colors, font families, spacing units, border radii, elevation/shadows, and dark/light surface conventions.
3. If no codebase exists, derive an intentional, domain-appropriate visual identity from the user's brief (never fall back to generic purple/indigo SaaS defaults).

## 2. Dual-Layer `DESIGN.md` Format

Persist via `upsert_design_system` using YAML front-matter + concise Markdown:

```markdown
---
name: "<Project Name>"
tokens:
  colors:
    surface: "oklch(0.985 0.005 85)"
    surfaceElevated: "#ffffff"
    ink: "oklch(0.18 0.01 60)"
    muted: "oklch(0.48 0.01 60)"
    accent: "oklch(0.64 0.16 38)"
    border: "rgba(22, 21, 19, 0.12)"
  typography:
    display: "'Newsreader', Georgia, serif"
    sans: "'Inter', system-ui, sans-serif"
    mono: "'JetBrains Mono', monospace"
    scale: [12, 14, 16, 20, 28, 44]
  spacingBase: 4
  radius: 10
  density: "comfortable"
---

# <Project Name> Design System

## Aesthetic Direction
- Voice, contrast model, surface hierarchy, and 1440px desktop / 390px mobile grid discipline.

## Component & Layout Rules
- Primary action hierarchy, form density, table/data scanability, and interactive states.

## Do's & Don'ts (Anti-Slop Guardrails)
- **Do**: ...
- **Don't**: No generic SaaS purple-blue gradients, no decorative emoji cards, no repetitive 3-column filler grids.
```

## 3. Handoff Back to Orchestrator

Confirm the extracted tokens and aesthetic direction briefly to the user, then proceed with `design-options` or `frontend-prototype`.
