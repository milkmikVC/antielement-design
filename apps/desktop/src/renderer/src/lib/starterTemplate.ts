export const STARTER_DESIGN_MD = `---
name: "Atelier SaaS Starter"
tokens:
  colors:
    surface: "#faf9f6"
    elevated: "#ffffff"
    ink: "#151513"
    muted: "#6b6861"
    accent: "#d97757"
    border: "rgba(21, 21, 19, 0.1)"
  typography:
    display: "Georgia, 'Times New Roman', serif"
    sans: "Inter, -apple-system, BlinkMacSystemFont, sans-serif"
    mono: "'JetBrains Mono', ui-monospace, monospace"
  radius: 10
  density: 1
---

# Atelier SaaS Starter Design System

## Aesthetic Direction

- Full-resolution 1440px web layouts with crisp hairline dividers, calm whitespace, and high-contrast typography.
- Avoid repetitive 3-column filler cards, decorative emoji bullets, and generic purple-blue gradients.
`;

export const STARTER_ARTIFACT_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Landing Directions</title>
    <style>
      :root {
        --bg: #faf9f6;
        --surface: #ffffff;
        --ink: #151513;
        --muted: #6b6861;
        --border: rgba(21, 21, 19, 0.11);
        --accent: #d97757;
        --radius: 10px;
        --density: 1;
      }
      [data-ae-frame] {
        background: var(--bg);
        color: var(--ink);
        font-family: 'Google Sans', Inter, -apple-system, BlinkMacSystemFont, sans-serif;
      }
      html[data-dark="true"] [data-ae-frame] {
        --bg: #121211;
        --surface: #1b1b19;
        --ink: #f4f1ea;
        --muted: #a19c91;
        --border: rgba(244, 241, 234, 0.12);
      }
      .wrap {
        max-width: 1200px;
        margin: 0 auto;
        padding: calc(40px * var(--density)) 48px calc(64px * var(--density));
      }
      .topbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding-bottom: 28px;
        border-bottom: 1px solid var(--border);
      }
      .brand {
        font-weight: 700;
        font-size: 16px;
        letter-spacing: -0.02em;
        display: flex;
        align-items: center;
        gap: 10px;
      }
      .dot {
        width: 11px;
        height: 11px;
        border-radius: 999px;
        background: var(--accent);
      }
      .nav-links {
        display: flex;
        gap: 28px;
        font-size: 14px;
        color: var(--muted);
      }
      .hero {
        display: grid;
        grid-template-columns: 1.25fr 1fr;
        gap: 56px;
        padding: calc(64px * var(--density)) 0;
        align-items: center;
      }
      .eyebrow {
        font-size: 12px;
        text-transform: uppercase;
        letter-spacing: 0.12em;
        color: var(--accent);
        font-weight: 600;
        margin-bottom: 14px;
      }
      h1 {
        margin: 0 0 20px;
        font-family: Georgia, 'Times New Roman', serif;
        font-size: 54px;
        line-height: 1.06;
        letter-spacing: -0.02em;
        font-weight: 500;
      }
      .lead {
        margin: 0 0 30px;
        font-size: 18px;
        line-height: 1.6;
        color: var(--muted);
      }
      .cta-row {
        display: flex;
        gap: 12px;
      }
      .btn {
        border: 1px solid var(--border);
        border-radius: var(--radius);
        padding: 12px 22px;
        font-size: 14px;
        font-weight: 600;
        cursor: pointer;
        background: var(--surface);
        color: var(--ink);
      }
      .btn-primary {
        background: var(--accent);
        border-color: transparent;
        color: #fff;
      }
      .spec-panel {
        background: var(--surface);
        border: 1px solid var(--border);
        border-radius: var(--radius);
        padding: 28px;
      }
      .spec-row {
        display: flex;
        justify-content: space-between;
        padding: 12px 0;
        border-bottom: 1px solid var(--border);
        font-size: 14px;
      }
      .spec-row:last-child { border-bottom: 0; }
      .metrics {
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        gap: 20px;
        padding-top: 32px;
        border-top: 1px solid var(--border);
      }
      .metric {
        background: var(--surface);
        border: 1px solid var(--border);
        border-radius: var(--radius);
        padding: 24px;
      }
      .metric-val {
        font-size: 32px;
        font-weight: 700;
        letter-spacing: -0.02em;
      }
      .metric-lbl {
        margin-top: 6px;
        font-size: 13px;
        color: var(--muted);
      }
      /* Option B Split Workbench Layout */
      .wb-grid {
        display: grid;
        grid-template-columns: 280px 1fr;
        min-height: 920px;
      }
      .wb-rail {
        border-right: 1px solid var(--border);
        padding: 28px 24px;
        background: var(--surface);
      }
      .wb-rail h3 {
        margin: 0 0 18px;
        font-size: 14px;
      }
      .wb-item {
        padding: 10px 12px;
        border-radius: var(--radius);
        font-size: 14px;
        margin-bottom: 6px;
        color: var(--muted);
      }
      .wb-item.active {
        background: rgba(217, 119, 87, 0.12);
        color: var(--ink);
        font-weight: 600;
      }
      .wb-main {
        padding: 40px 56px;
      }
    </style>
  </head>
  <body>
    <section
      data-ae-frame="option-a-editorial"
      data-title="Option A · Editorial Landing"
      data-note="High-whitespace storytelling layout — click Play or Open full window to inspect"
      data-width="1440"
      data-height="900"
    >
      <div class="wrap">
        <header class="topbar" data-dc-id="opt-a-nav">
          <div class="brand"><span class="dot"></span>Atelier Field</div>
          <nav class="nav-links">
            <span>Architecture</span>
            <span>Design Tokens</span>
            <span>Changelog</span>
          </nav>
        </header>

        <div class="hero">
          <div data-dc-id="opt-a-hero">
            <div class="eyebrow">Single-Layer Artifact Canvas</div>
            <h1>Full-resolution pages without nested frames.</h1>
            <p class="lead">
              Every screen sits on one crisp dot-grid canvas with responsive layout rules, clean text labels above each option, and full-window inspection.
            </p>
            <div class="cta-row" data-dc-id="opt-a-cta">
              <button class="btn btn-primary" type="button">Start Building</button>
              <button class="btn" type="button">View DESIGN.md</button>
            </div>
          </div>

          <aside class="spec-panel" data-dc-id="opt-a-specs">
            <div class="spec-row"><span>Canvas Model</span><strong>Single Layer</strong></div>
            <div class="spec-row"><span>Layout Engine</span><strong>Responsive Fluid</strong></div>
            <div class="spec-row"><span>Live Tweaks</span><strong>EDITMODE Disk Sync</strong></div>
            <div class="spec-row"><span>Feedback Loop</span><strong>Pinned Comments → AGY</strong></div>
          </aside>
        </div>

        <div class="metrics" data-dc-id="opt-a-metrics">
          <div class="metric">
            <div class="metric-val">1:1</div>
            <div class="metric-lbl">Crisp native pixel focus</div>
          </div>
          <div class="metric">
            <div class="metric-val">0 ms</div>
            <div class="metric-lbl">Zero-token local tweaks</div>
          </div>
          <div class="metric">
            <div class="metric-val">100%</div>
            <div class="metric-lbl">Self-contained HTML artifact</div>
          </div>
        </div>
      </div>
    </section>

    <section
      data-ae-frame="option-b-workbench"
      data-title="Option B · Dense Workbench"
      data-note="Compact power-user dashboard structure on the same single-layer canvas"
      data-width="1440"
      data-height="900"
    >
      <div class="wb-grid">
        <aside class="wb-rail" data-dc-id="opt-b-rail">
          <h3>Workspace Navigation</h3>
          <div class="wb-item active">Overview & Telemetry</div>
          <div class="wb-item">API Keys & Quotas</div>
          <div class="wb-item">Design Tokens</div>
          <div class="wb-item">Team Permissions</div>
        </aside>
        <main class="wb-main" data-dc-id="opt-b-main">
          <div class="eyebrow">Option B · Information-Dense</div>
          <h1 style="font-size:40px;">Structured split-pane layout for power users.</h1>
          <p class="lead">
            Placed side by side with Option A inside the exact same Artifact canvas so you can pan, compare, or jump straight to 1:1 on either page.
          </p>
          <div class="metrics" style="border-top:0;padding-top:12px;">
            <div class="metric"><div class="metric-val">99.98%</div><div class="metric-lbl">Daemon Uptime</div></div>
            <div class="metric"><div class="metric-val">18 ms</div><div class="metric-lbl">Hot Reload</div></div>
            <div class="metric"><div class="metric-val">4</div><div class="metric-lbl">Active Skills</div></div>
          </div>
        </main>
      </div>
    </section>

    <script>
      const TWEAK_DEFAULTS = /*EDITMODE-BEGIN*/{
        "accentColor": "#d97757",
        "radius": 10,
        "density": 1,
        "dark": false
      }/*EDITMODE-END*/;

      const tweakState = Object.assign({}, TWEAK_DEFAULTS);

      function applyTweaks() {
        const root = document.documentElement;
        root.style.setProperty('--accent', String(tweakState.accentColor || '#d97757'));
        root.style.setProperty('--radius', String(Number(tweakState.radius ?? 10)) + 'px');
        root.style.setProperty('--density', String(tweakState.density ?? 1));
        root.setAttribute('data-dark', tweakState.dark ? 'true' : 'false');
      }

      window.addEventListener('message', () => {});
      window.addEventListener('antielement:tweaks', (event) => {
        Object.assign(tweakState, event.detail || {});
        applyTweaks();
      });
      window.parent.postMessage({ type: '__edit_mode_available' }, '*');
      applyTweaks();
    </script>
  </body>
</html>
`;

export const STARTER_DESIGN_SYSTEM_HTML = `<!doctype html>
<html lang="en" data-dark="false">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Core Design System</title>
    <style>
      :root {
        --bg: #f6f7f9;
        --surface: #ffffff;
        --section: #f1f3f5;
        --ink: #111318;
        --muted: #5c6268;
        --border: rgba(17, 19, 24, 0.1);
        --accent: #d97757;
        --radius: 10px;
      }
      * { box-sizing: border-box; }
      [data-ae-frame] {
        width: 100%;
        min-height: 100%;
        background: var(--bg);
        color: var(--ink);
        font-family: 'Google Sans', Inter, -apple-system, BlinkMacSystemFont, sans-serif;
        padding: 36px 40px 44px;
      }
      html[data-dark="true"] [data-ae-frame] {
        --bg: #0f1116;
        --surface: #171920;
        --section: #1e212a;
        --ink: #f3f5f8;
        --muted: #9aa1b0;
        --border: rgba(255, 255, 255, 0.1);
      }
      .ds-head { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 1px solid var(--border); padding-bottom: 16px; margin-bottom: 24px; }
      .ds-kicker { font-size: 11px; font-weight: 700; letter-spacing: 0.08em; color: var(--accent); margin-bottom: 4px; }
      .ds-h { margin: 0; font-size: 24px; font-weight: 700; letter-spacing: -0.02em; }
      .ds-grid-4 { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 14px; }
      .ds-card { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; overflow: hidden; padding: 14px; }
      .ds-swatch { height: 56px; border-radius: 8px; border: 1px solid var(--border); margin-bottom: 10px; }
      .ds-mono { font-family: 'SF Mono', ui-monospace, monospace; font-size: 12px; font-weight: 600; }
      .ds-muted { font-size: 12px; color: var(--muted); margin-top: 4px; }
      .ds-row { display: flex; align-items: center; justify-content: space-between; padding: 14px 16px; border-bottom: 1px solid var(--border); }
      .ds-row:last-child { border-bottom: 0; }
      .ds-btn { height: 38px; padding: 0 14px; border-radius: var(--radius); font-weight: 600; font-size: 13.5px; cursor: pointer; border: 1px solid var(--border); background: var(--surface); color: var(--ink); }
      .ds-btn.primary { background: var(--accent); border-color: transparent; color: #fff; }
    </style>
  </head>
  <body>
    <section data-ae-frame="ds-overview" data-title="Overview" data-note="Design System Starter · Replace via Antigravity design-system-extract" data-width="1040" data-height="360" data-ae-row="1">
      <div data-dc-id="ds-cover" style="display:flex;justify-content:space-between;align-items:center;gap:32px;background:var(--surface);border:1px solid var(--border);border-radius:16px;padding:36px;">
        <div>
          <div class="ds-kicker">DESIGN SYSTEM STARTER</div>
          <h1 style="margin:0;font-size:42px;line-height:1.08;letter-spacing:-0.025em;">Core Design System</h1>
          <p class="ds-muted" style="font-size:15px;margin-top:10px;">Run design-system-extract with Antigravity to populate real tokens, component previews, and assets from your codebase.</p>
        </div>
        <div style="width:180px;height:140px;border-radius:16px;background:var(--accent);flex-shrink:0;"></div>
      </div>
    </section>

    <section data-ae-frame="ds-colors" data-title="Colors" data-note="Core surface, ink, and accent tokens" data-width="1160" data-height="420" data-ae-row="1">
      <div class="ds-head"><div><div class="ds-kicker">FOUNDATIONS</div><h2 class="ds-h">Color Tokens</h2></div></div>
      <div class="ds-grid-4" data-dc-id="ds-colors">
        <div class="ds-card"><div class="ds-swatch" style="background:#faf9f6;"></div><div class="ds-mono">--surface</div><div class="ds-muted">#faf9f6 · Page background</div></div>
        <div class="ds-card"><div class="ds-swatch" style="background:#ffffff;"></div><div class="ds-mono">--elevated</div><div class="ds-muted">#ffffff · Card surface</div></div>
        <div class="ds-card"><div class="ds-swatch" style="background:#151513;"></div><div class="ds-mono">--ink</div><div class="ds-muted">#151513 · Primary ink</div></div>
        <div class="ds-card"><div class="ds-swatch" style="background:#d97757;"></div><div class="ds-mono">--accent</div><div class="ds-muted">#d97757 · Primary action</div></div>
      </div>
    </section>

    <section data-ae-frame="ds-typography" data-title="Typography" data-note="Type scale & specimens" data-width="1160" data-height="420" data-ae-row="2">
      <div class="ds-head"><div><div class="ds-kicker">FOUNDATIONS</div><h2 class="ds-h">Typography</h2></div></div>
      <div class="ds-card" style="padding:0;" data-dc-id="ds-typography">
        <div class="ds-row"><span class="ds-mono">Display · 40/48 · 700</span><span style="font-size:32px;font-weight:700;letter-spacing:-0.02em;">Editorial clarity</span></div>
        <div class="ds-row"><span class="ds-mono">Heading · 20/28 · 600</span><span style="font-size:20px;font-weight:600;">Section overview</span></div>
        <div class="ds-row"><span class="ds-mono">Body · 14/20 · 500</span><span style="font-size:14px;font-weight:500;">Calm hierarchy with crisp tabular metrics.</span></div>
      </div>
    </section>

    <section data-ae-frame="ds-components" data-title="Components" data-note="Action & surface primitives" data-width="1160" data-height="380" data-ae-row="2">
      <div class="ds-head"><div><div class="ds-kicker">COMPONENTS</div><h2 class="ds-h">Core Primitives</h2></div></div>
      <div class="ds-card" style="display:flex;gap:12px;align-items:center;" data-dc-id="ds-components">
        <button class="ds-btn primary" type="button">Primary Action</button>
        <button class="ds-btn" type="button">Secondary</button>
      </div>
    </section>

    <script>
      const TWEAK_DEFAULTS = /*EDITMODE-BEGIN*/{
        "accentColor": "#d97757",
        "radius": 10,
        "dark": false
      }/*EDITMODE-END*/;
      const tweakState = Object.assign({}, TWEAK_DEFAULTS);
      function applyTweaks() {
        const root = document.documentElement;
        root.style.setProperty('--accent', String(tweakState.accentColor || '#d97757'));
        root.style.setProperty('--radius', String(Number(tweakState.radius ?? 10)) + 'px');
        root.setAttribute('data-dark', tweakState.dark ? 'true' : 'false');
      }
      window.addEventListener('message', () => {});
      window.addEventListener('antielement:tweaks', (event) => {
        Object.assign(tweakState, event.detail || {});
        applyTweaks();
      });
      window.parent.postMessage({ type: '__edit_mode_available' }, '*');
      applyTweaks();
    </script>
  </body>
</html>
`;
