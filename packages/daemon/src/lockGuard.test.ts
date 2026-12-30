import { describe, expect, it } from 'vitest';
import { assertLocksPreserved, replaceOrAppendFrameInHtml } from './lockGuard.js';

const SAMPLE_NATIVE_HTML = `<!doctype html>
<html>
<head>
  <style id="ae-style-overrides" data-ae-overrides="1">
[data-ae-frame="home"] [data-dc-id="hero-cta"] {
  background-color: #d97757 !important;
}
  </style>
</head>
<body>
  <section data-ae-frame="home" data-title="Home" data-width="1440" data-height="900">
    <header data-dc-id="top-nav" class="nav   bar">
      <a href="#features">Features</a>
      <button data-dc-id="hero-cta" style="color:  white;">Get Started</button>
    </header>
    <main>
      <div class="card">
        <h2>Welcome</h2>
        <p>Original copy</p>
      </div>
    </main>
  </section>
  <section data-ae-frame="detail" data-title="Detail" data-width="1440" data-height="900">
    <div data-dc-id="detail-body"><p>Detail content</p></div>
  </section>
  <script>
    const TWEAK_DEFAULTS = /*EDITMODE-BEGIN*/{"accentColor":"#d97757"}/*EDITMODE-END*/;
  </script>
</body>
</html>`;

describe('lockGuard', () => {
  it('allows whitespace, indentation, and attribute-order reformatting on a locked frame', () => {
    const reformatted = `<!doctype html>
<html>
<head>
  <style data-ae-overrides="1" id="ae-style-overrides">
    [data-ae-frame="home"] [data-dc-id="hero-cta"] { background-color: #d97757 !important; }
  </style>
</head>
<body>
  <section data-width="1440" data-title="Home" data-ae-frame="home" data-height="900">
    <header class="nav bar" data-dc-id="top-nav">
      <a href="#features">Features</a>
      <button style="color: white;" data-dc-id="hero-cta">
        Get Started
      </button>
    </header>
    <main>
      <div class="card"><h2>Welcome</h2><p>Original copy</p></div>
    </main>
  </section>
  <section data-ae-frame="detail" data-title="Detail" data-width="1440" data-height="900">
    <div data-dc-id="detail-body"><p>Updated detail content!</p></div>
  </section>
</body>
</html>`;

    const res = assertLocksPreserved(SAMPLE_NATIVE_HTML, reformatted, {
      frames: ['home'],
      elements: [],
    });
    expect(res).toEqual({ ok: true });
  });

  it('rejects text, attribute, or child edits on a locked native frame', () => {
    const mutated = SAMPLE_NATIVE_HTML.replace('Original copy', 'Changed copy');
    const res = assertLocksPreserved(SAMPLE_NATIVE_HTML, mutated, {
      frames: ['home'],
      elements: [],
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.violations[0]).toContain('Frame "home"');
    }
  });

  it('rejects deleting a locked native frame', () => {
    const removed = SAMPLE_NATIVE_HTML.replace(
      /<section data-ae-frame="home"[\s\S]*?<\/section>/,
      '',
    );
    const res = assertLocksPreserved(SAMPLE_NATIVE_HTML, removed, {
      frames: ['home'],
      elements: [],
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.violations[0]).toContain('Frame "home"');
    }
  });

  it('validates locked .ae-iframe-frame JSON frames', () => {
    const bundleHtml = `<!doctype html><html><body>
      <script type="application/json" class="ae-iframe-frame" data-ae-frame="f1" data-ae-title="First" data-ae-width="1440" data-ae-height="900">{"html":"<div data-dc-id=\\"nav\\"><span>Logo</span></div>"}</script>
      <script type="application/json" class="ae-iframe-frame" data-ae-frame="f2" data-ae-title="Second" data-ae-width="1440" data-ae-height="900">{"html":"<div><p>Two</p></div>"}</script>
    </body></html>`;

    const siblingEdited = bundleHtml.replace('<p>Two</p>', '<p>Two edited</p>');
    expect(
      assertLocksPreserved(bundleHtml, siblingEdited, { frames: ['f1'], elements: [] }),
    ).toEqual({ ok: true });

    const lockedEdited = bundleHtml.replace('<span>Logo</span>', '<span>Brand</span>');
    const fail = assertLocksPreserved(bundleHtml, lockedEdited, {
      frames: ['f1'],
      elements: [],
    });
    expect(fail.ok).toBe(false);
    if (!fail.ok) {
      expect(fail.violations[0]).toContain('Frame "f1"');
    }
  });

  it('protects locked elements by dcId and fallback CSS selector while allowing sibling edits', () => {
    const siblingOnlyEdited = SAMPLE_NATIVE_HTML.replace('Original copy', 'Updated sibling copy');
    expect(
      assertLocksPreserved(SAMPLE_NATIVE_HTML, siblingOnlyEdited, {
        frames: [],
        elements: [
          {
            frameId: 'home',
            dcId: 'top-nav',
            selector: '[data-dc-id="top-nav"]',
            label: 'Top Nav',
            lockedAt: '2026-12-07T00:00:00Z',
          },
        ],
      }),
    ).toEqual({ ok: true });

    const lockedDcIdEdited = SAMPLE_NATIVE_HTML.replace('Get Started', 'Start Now');
    const dcFail = assertLocksPreserved(SAMPLE_NATIVE_HTML, lockedDcIdEdited, {
      frames: [],
      elements: [
        {
          frameId: 'home',
          dcId: 'top-nav',
          selector: '[data-dc-id="top-nav"]',
          label: 'Top Nav',
          lockedAt: '2026-12-07T00:00:00Z',
        },
      ],
    });
    expect(dcFail.ok).toBe(false);
    if (!dcFail.ok) {
      expect(dcFail.violations[0]).toContain('Top Nav');
    }

    // Fallback selector without dcId
    const fallbackAllowed = SAMPLE_NATIVE_HTML.replace('Features', 'Docs');
    expect(
      assertLocksPreserved(SAMPLE_NATIVE_HTML, fallbackAllowed, {
        frames: [],
        elements: [
          {
            frameId: 'home',
            selector: 'main > div',
            label: 'Welcome Card',
            lockedAt: '2026-12-07T00:00:00Z',
          },
        ],
      }),
    ).toEqual({ ok: true });

    const fallbackBlocked = SAMPLE_NATIVE_HTML.replace('Original copy', 'Changed card');
    const selFail = assertLocksPreserved(SAMPLE_NATIVE_HTML, fallbackBlocked, {
      frames: [],
      elements: [
        {
          frameId: 'home',
          selector: 'main > div',
          label: 'Welcome Card',
          lockedAt: '2026-12-07T00:00:00Z',
        },
      ],
    });
    expect(selFail.ok).toBe(false);
    if (!selFail.ok) {
      expect(selFail.violations[0]).toContain('Welcome Card');
    }
  });

  it('rejects modifying style overrides targeting a locked element', () => {
    const mutatedCss = SAMPLE_NATIVE_HTML.replace('#d97757', '#2563eb');
    const res = assertLocksPreserved(SAMPLE_NATIVE_HTML, mutatedCss, {
      frames: [],
      elements: [
        {
          frameId: 'home',
          dcId: 'hero-cta',
          selector: '[data-dc-id="hero-cta"]',
          label: 'Hero CTA',
          lockedAt: '2026-12-07T00:00:00Z',
        },
      ],
    });
    expect(res.ok).toBe(false);
  });

  it('replaces or appends frames cleanly without touching locked sibling frames or EDITMODE', () => {
    const replacedInner = replaceOrAppendFrameInHtml(SAMPLE_NATIVE_HTML, 'detail', {
      html: '<div data-dc-id="detail-body"><p>New detail!</p></div>',
      title: 'Detail v2',
    });
    expect(replacedInner).not.toBeNull();
    expect(replacedInner!.created).toBe(false);
    expect(replacedInner!.html).toContain('New detail!');
    expect(replacedInner!.html).toContain('data-title="Detail v2"');
    expect(replacedInner!.html).toContain('/*EDITMODE-BEGIN*/{"accentColor":"#d97757"}/*EDITMODE-END*/');
    expect(
      assertLocksPreserved(SAMPLE_NATIVE_HTML, replacedInner!.html, {
        frames: ['home'],
        elements: [],
      }),
    ).toEqual({ ok: true });

    const appended = replaceOrAppendFrameInHtml(SAMPLE_NATIVE_HTML, 'pricing', {
      html: '<div data-dc-id="pricing-grid">Pricing</div>',
      title: 'Pricing',
      width: 1440,
      height: 900,
      createIfMissing: true,
    });
    expect(appended).not.toBeNull();
    expect(appended!.created).toBe(true);
    expect(appended!.html).toContain('data-ae-frame="pricing"');
    expect(appended!.html).toContain('/*EDITMODE-BEGIN*/{"accentColor":"#d97757"}/*EDITMODE-END*/');

    const bundleHtml = `<!doctype html><html><body>
      <script type="application/json" id="ae-bundle-assets">{"a.css":{"kind":"text","text":"body{}"}}</script>
      <script type="application/json" class="ae-iframe-frame" data-ae-frame="f1" data-ae-title="First" data-ae-width="1440" data-ae-height="900">{"html":"<p>Locked</p>"}</script>
      <script type="application/json" class="ae-iframe-frame" data-ae-frame="f2" data-ae-title="Second" data-ae-width="1440" data-ae-height="900">{"html":"<p>Old</p>"}</script>
    </body></html>`;
    const bundlePatched = replaceOrAppendFrameInHtml(bundleHtml, 'f2', {
      html: '<p>Patched <script>alert(1)</script></p>',
    });
    expect(bundlePatched).not.toBeNull();
    expect(bundlePatched!.created).toBe(false);
    expect(bundlePatched!.html).toContain('id="ae-bundle-assets"');
    expect(bundlePatched!.html).toContain('\\u003cscript>alert(1)\\u003c/script>');
    expect(
      assertLocksPreserved(bundleHtml, bundlePatched!.html, { frames: ['f1'], elements: [] }),
    ).toEqual({ ok: true });
  });

  it('treats data-ae-lib, data-ae-canvas-bridge, and data-ae-static-flag as transient runtime tags/attrs without false 423 locks', () => {
    const withMotionRuntimeTags = SAMPLE_NATIVE_HTML.replace(
      '<head>',
      `<head>
  <script data-ae-static-flag="1">window.__AE_STATIC_OUTPUT__ = true;</script>
  <script data-ae-canvas-bridge="1" src="./_vendor/ae-canvas.js"></script>
  <script data-ae-lib="motion" src="./_vendor/motion.js"></script>`,
    ).replace(
      '<h2>Welcome</h2>',
      '<script data-ae-lib="gsap" src="./_vendor/gsap.js"></script><h2 data-ae-canvas-bridge="1" data-ae-static-flag="1">Welcome</h2>',
    );

    expect(
      assertLocksPreserved(SAMPLE_NATIVE_HTML, withMotionRuntimeTags, {
        frames: ['home'],
        elements: [
          {
            frameId: 'home',
            dcId: 'top-nav',
            selector: '[data-dc-id="top-nav"]',
            label: 'Top Nav',
            lockedAt: '2026-12-29T00:00:00Z',
          },
        ],
      }),
    ).toEqual({ ok: true });

    // Actual content mutation inside locked frame is still rejected even when runtime tags change
    const contentMutated = withMotionRuntimeTags.replace('Original copy', 'Tampered copy');
    const rejected = assertLocksPreserved(SAMPLE_NATIVE_HTML, contentMutated, {
      frames: ['home'],
      elements: [],
    });
    expect(rejected.ok).toBe(false);
  });
});
