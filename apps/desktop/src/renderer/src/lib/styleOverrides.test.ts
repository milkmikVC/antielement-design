import { describe, expect, it } from 'vitest';
import {
  parseOverrideRules,
  rgbToHex,
  upsertStyleOverrideInArtifactHtml,
} from './styleOverrides.js';

describe('styleOverrides', () => {
  it('normalizes rgb, rgba, and shorthand hex colors accurately', () => {
    expect(rgbToHex('rgb(26, 25, 22)')).toBe('#1a1916');
    expect(rgbToHex('rgba(0, 0, 0, 0)')).toBe('transparent');
    expect(rgbToHex('#FFF')).toBe('#ffffff');
    expect(rgbToHex('#1A1916')).toBe('#1a1916');
  });

  it('upserts, merges, and resets style overrides cleanly in native HTML artifacts', () => {
    const base = '<!doctype html><html><head><title>Native</title></head><body><section data-ae-frame="hero"><h1>Hi</h1></section></body></html>';
    const step1 = upsertStyleOverrideInArtifactHtml(base, 'hero', 'h1', {
      color: '#2563eb',
      fontSize: '28px',
    });
    expect(step1).toContain('data-ae-overrides="1"');
    expect(step1).toContain('[data-ae-frame="hero"] h1');
    expect(step1).toContain('color: #2563eb !important;');
    expect(step1).toContain('font-size: 28px !important;');

    const step2 = upsertStyleOverrideInArtifactHtml(step1, 'hero', 'h1', {
      fontSize: '32px',
      color: null,
    });
    expect(step2).not.toContain('color: #2563eb');
    expect(step2).toContain('font-size: 32px !important;');

    const reset = upsertStyleOverrideInArtifactHtml(step2, 'hero', 'h1', {}, { reset: true });
    expect(reset).not.toContain('data-ae-overrides="1"');
  });

  it('upserts and resets overrides inside a targeted ae-iframe-frame bundle without touching siblings or assets', () => {
    const assetsJson = JSON.stringify({
      '_runtime/support.js': { kind: 'text', text: 'window.__keep = "</script>";' },
    }).replace(/</g, '\\u003c');
    const frame1Json = JSON.stringify({
      html: '<!doctype html><html><head></head><body><h1>First</h1></body></html>',
    }).replace(/</g, '\\u003c');
    const frame2Json = JSON.stringify({
      html: '<!doctype html><html><head></head><body><h1>Second</h1></body></html>',
    }).replace(/</g, '\\u003c');

    const bundle = `<!doctype html><html><body>
      <script type="application/json" id="ae-bundle-assets">${assetsJson}</script>
      <script type="application/json" class="ae-iframe-frame" data-ae-frame="1-a">${frame1Json}</script>
      <script type="application/json" class="ae-iframe-frame" data-ae-frame="2-b">${frame2Json}</script>
    </body></html>`;

    const updated = upsertStyleOverrideInArtifactHtml(bundle, '2-b', 'body > h1', {
      backgroundColor: '#f5f5f5',
      borderRadius: '12px',
    });

    expect(updated).toContain(assetsJson);
    expect(updated).toContain(frame1Json);

    const f2Match = updated.match(
      /<script\b[^>]*data-ae-frame="2-b"[^>]*>([\s\S]*?)<\/script>/,
    );
    expect(f2Match?.[1]).toBeTruthy();
    const parsed2 = JSON.parse(f2Match![1]!) as { html: string };
    const styleMatch = parsed2.html.match(
      /<style\b[^>]*data-ae-overrides="1"[^>]*>([\s\S]*?)<\/style>/,
    );
    expect(styleMatch?.[1]).toBeTruthy();
    const rules = parseOverrideRules(styleMatch![1]!);
    expect(rules['body > h1']).toEqual({
      'background-color': '#f5f5f5',
      'border-radius': '12px',
    });

    const reset = upsertStyleOverrideInArtifactHtml(updated, '2-b', 'body > h1', {}, { reset: true });
    const f2Reset = reset.match(/<script\b[^>]*data-ae-frame="2-b"[^>]*>([\s\S]*?)<\/script>/);
    const parsedReset = JSON.parse(f2Reset![1]!) as { html: string };
    expect(parsedReset.html).not.toContain('data-ae-overrides="1"');
  });
});
