# Antielement Design Plugin Rules

- Route all UI/UX exploration, design system extraction, prototyping, and canvas comment iteration requests through `design-orchestrator` (or `design-comments` when the user invokes `/design-comments` or asks to handle open comments on the current Artifact).
- Keep all generated design artifacts under the global studio directory (`~/.antielement-design/projects/<project-id>/artifacts/<artifact-id>/`) via the `studio` MCP server; never scatter temporary prototype HTML files inside the user's code repository.
- Before generating high-fidelity artifacts, verify a dual-layer `DESIGN.md` contract exists (`get_design_system`) or extract one with `design-system-extract`.
- Every artifact written via `upsert_artifact` represents **one single-layer canvas** containing one or more `<section data-ae-frame="..." data-title="..." data-note="..." data-width="1440">` frames at real web resolution (`1440px` desktop / `390px` mobile, full natural height—never nested studio chrome or cramped fixed boxes).
- Every artifact must also follow `frontend-prototype` conventions: `/*EDITMODE-BEGIN*/{...}/*EDITMODE-END*/` JSON defaults, `window.addEventListener('message', ...)` registered before posting `__edit_mode_available`, `antielement:tweaks` event listener, and stable `data-dc-id` anchors.
