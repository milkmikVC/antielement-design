import { describe, expect, it } from 'vitest';
import {
  extractStyleOverridesFromHtml,
  preserveStyleOverridesInHtml,
} from './styleOverrides.js';

describe('shared styleOverrides helpers', () => {
  it('extracts scoped manual style overrides from native artifact HTML', () => {
    const html = `<!doctype html><html><head>
<style id="ae-style-overrides" data-ae-overrides="1">
[data-ae-frame="hero"] [data-dc-id="title"] {
  font-size: 42px !important;
  color: #c86446 !important;
}
[data-ae-frame="hero"] {
  background-color: #faf9f7 !important;
}
</style>
</head><body><section data-ae-frame="hero"><h1 data-dc-id="title">Hi</h1></section></body></html>`;

    const rules = extractStyleOverridesFromHtml(html);
    expect(rules).toEqual([
      {
        frameId: 'hero',
        selector: '[data-dc-id="title"]',
        cssSelector: '[data-ae-frame="hero"] [data-dc-id="title"]',
        properties: { 'font-size': '42px', color: '#c86446' },
      },
      {
        frameId: 'hero',
        selector: 'frame',
        cssSelector: '[data-ae-frame="hero"]',
        properties: { 'background-color': '#faf9f7' },
      },
    ]);
  });

  it('extracts and preserves manual overrides in native HTML when omitted by agent rewrite', () => {
    const oldHtml = `<!doctype html><html><head>
<style id="ae-style-overrides" data-ae-overrides="1">
[data-ae-frame="hero"] [data-dc-id="cta"] {
  border-radius: 999px !important;
}
</style>
</head><body><section data-ae-frame="hero"><button data-dc-id="cta">Go</button></section></body></html>`;

    const rewrittenWithoutOverrides = `<!doctype html><html><head><title>New</title></head><body><section data-ae-frame="hero"><button data-dc-id="cta">Start Now</button></section></body></html>`;

    const merged = preserveStyleOverridesInHtml(oldHtml, rewrittenWithoutOverrides);
    expect(merged.preservedCount).toBe(1);
    expect(merged.html).toContain('data-ae-overrides="1"');
    expect(merged.html).toContain('border-radius: 999px !important;');
    expect(merged.html).toContain('Start Now');

    // When agent explicitly provides its own data-ae-overrides block, keep agent's block as-is
    const rewrittenWithExplicitOverrides = `<!doctype html><html><head>
<style id="ae-style-overrides" data-ae-overrides="1">
[data-ae-frame="hero"] [data-dc-id="cta"] {
  border-radius: 8px !important;
}
</style>
</head><body><section data-ae-frame="hero"><button data-dc-id="cta">Start</button></section></body></html>`;
    const kept = preserveStyleOverridesInHtml(oldHtml, rewrittenWithExplicitOverrides);
    expect(kept.preservedCount).toBe(0);
    expect(kept.html).toContain('border-radius: 8px !important;');
    expect(kept.html).not.toContain('999px');
  });

  it('extracts and preserves manual overrides inside .ae-iframe-frame bundle payloads', () => {
    const oldFrameDoc = `<!doctype html><html><head><style id="ae-style-overrides" data-ae-overrides="1">
h1 {
  color: #c86446 !important;
}
body {
  padding: 24px !important;
}
</style></head><body><h1>Old</h1></body></html>`;
    const newFrameDoc = `<!doctype html><html><head></head><body><h1>New</h1></body></html>`;

    const wrap = (doc: string) =>
      `<!doctype html><html><body><script type="application/json" class="ae-iframe-frame" data-ae-frame="landing">${JSON.stringify({ html: doc }).replace(/</g, '\\u003c')}</script></body></html>`;

    const oldBundle = wrap(oldFrameDoc);
    const newBundle = wrap(newFrameDoc);

    expect(extractStyleOverridesFromHtml(oldBundle)).toEqual([
      {
        frameId: 'landing',
        selector: 'h1',
        cssSelector: 'h1',
        properties: { color: '#c86446' },
      },
      {
        frameId: 'landing',
        selector: 'frame',
        cssSelector: 'body',
        properties: { padding: '24px' },
      },
    ]);

    const merged = preserveStyleOverridesInHtml(oldBundle, newBundle, { targetFrameId: 'landing' });
    expect(merged.preservedCount).toBe(2);
    expect(extractStyleOverridesFromHtml(merged.html)).toHaveLength(2);
  });
});
