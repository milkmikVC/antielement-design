import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fetchVendorScript,
  inlineVendorScriptsForStandaloneHtml,
  invalidateVendorScriptCache,
  peekCachedVendorScript,
  resolveVendorScriptsForHtml,
} from './vendorScriptCache.js';

describe('vendorScriptCache', () => {
  beforeEach(() => {
    invalidateVendorScriptCache();
  });

  it('fetches and caches vendor scripts by baseUrl|libId and passes X-Antielement-Token when provided', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      return new Response(`window.__loaded_${url.split('/').at(-2)} = true;`, { status: 200 });
    }) as unknown as typeof fetch;

    const first = await fetchVendorScript('http://127.0.0.1:47821/', 'motion', 'tok-123', mockFetch);
    const second = await fetchVendorScript('http://127.0.0.1:47821', 'motion', 'tok-123', mockFetch);
    const bridge = await fetchVendorScript('http://127.0.0.1:47821', 'ae-canvas', undefined, mockFetch);

    expect(first).toBe('window.__loaded_motion = true;');
    expect(second).toBe(first);
    expect(bridge).toBe('window.__loaded_ae-canvas = true;');
    expect(calls).toHaveLength(2);
    expect(calls[0]?.url).toBe('http://127.0.0.1:47821/api/vendor-libs/motion/script');
    expect(calls[0]?.init?.headers).toEqual({ 'X-Antielement-Token': 'tok-123' });
    expect(calls[1]?.url).toBe('http://127.0.0.1:47821/api/vendor-libs/ae-canvas/script');
    expect(calls[1]?.init?.headers).toBeUndefined();
    expect(peekCachedVendorScript('http://127.0.0.1:47821', 'motion')).toBe(first);
  });

  it('gracefully returns null on 404 for uninstalled Tier 2 three and supports targeted cache invalidation', async () => {
    let threeInstalled = false;
    let fetchCount = 0;
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      fetchCount += 1;
      const url = String(input);
      if (url.includes('/three/script')) {
        return threeInstalled
          ? new Response('window.THREE = { REVISION: "160" };', { status: 200 })
          : new Response('Not installed', { status: 404 });
      }
      if (url.includes('/gsap/script')) {
        return new Response(`window.gsap = { count: ${fetchCount} };`, { status: 200 });
      }
      return new Response('window.Motion = {};', { status: 200 });
    }) as unknown as typeof fetch;

    const html = `
      <!doctype html>
      <html>
        <head>
          <script data-ae-lib="motion" src="./_vendor/motion.js"></script>
          <script data-ae-lib="gsap" src="./_vendor/gsap.js"></script>
          <script data-ae-lib="three" src="./_vendor/three.js"></script>
        </head>
        <body></body>
      </html>
    `;

    const beforeInstall = await resolveVendorScriptsForHtml(
      'http://127.0.0.1:47821',
      html,
      'sec',
      mockFetch,
    );
    expect(Object.keys(beforeInstall)).toEqual(['motion', 'gsap']);
    expect(beforeInstall.three).toBeUndefined();

    // After installing three, re-resolving picks up three while reusing cached motion & gsap.
    threeInstalled = true;
    invalidateVendorScriptCache('three');
    const afterInstall = await resolveVendorScriptsForHtml(
      'http://127.0.0.1:47821',
      html,
      'sec',
      mockFetch,
    );
    expect(Object.keys(afterInstall)).toEqual(['motion', 'gsap', 'three']);
    expect(afterInstall.three).toContain('window.THREE');
    expect(afterInstall.gsap).toBe(beforeInstall.gsap);

    // Invalidating a single lib refreshes only that lib.
    invalidateVendorScriptCache('gsap');
    expect(peekCachedVendorScript('http://127.0.0.1:47821', 'gsap')).toBeUndefined();
    expect(peekCachedVendorScript('http://127.0.0.1:47821', 'motion')).toBe('window.Motion = {};');
  });

  it('discovers declared motion libs inside imported ae-iframe-frame bundles', async () => {
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/paper-shaders/script')) {
        return new Response('window.PaperShaders = {};', { status: 200 });
      }
      return new Response('', { status: 404 });
    }) as unknown as typeof fetch;

    const bundleHtml = `<!doctype html><html><body>
      <script type="application/json" class="ae-iframe-frame" data-ae-frame="hero">${JSON.stringify({
        html: '<!doctype html><html><head><script data-ae-lib="paper-shaders"></script></head><body></body></html>',
      }).replace(/</g, '\\u003c')}</script>
    </body></html>`;

    const scripts = await resolveVendorScriptsForHtml(
      'http://127.0.0.1:47821',
      bundleHtml,
      undefined,
      mockFetch,
    );
    expect(scripts).toEqual({ 'paper-shaders': 'window.PaperShaders = {};' });
  });

  it('inlines ae-canvas bridge and vendor scripts safely for standalone HTML export without corrupting $& or </script>', () => {
    const trickyMotionJs = `window.Motion = { tpl: "$& and $' and </script>" };`;
    const diskHtml = `<!doctype html>
<html>
  <head>
    <script data-ae-canvas-bridge="1" src="./_vendor/ae-canvas.js"></script>
    <script data-ae-lib="motion" src="./_vendor/motion.js"></script>
  </head>
  <body><div data-ae-enter>Card</div></body>
</html>`;

    const standalone = inlineVendorScriptsForStandaloneHtml(diskHtml, {
      motion: trickyMotionJs,
    });

    expect(standalone).not.toContain('./_vendor/ae-canvas.js');
    expect(standalone).not.toContain('./_vendor/motion.js');
    expect(standalone).toContain('<script data-ae-canvas-bridge="1">');
    expect(standalone).toContain('window.aeCanvas');
    expect(standalone).toContain('<script data-ae-lib="motion">');
    expect(standalone).toContain(`$& and $' and <\\/script>`);

    // Pure CSS + aeCanvas artifact with no data-ae-lib still gets window.aeCanvas inlined!
    const pureCssMotionHtml = `<!doctype html><html><head></head><body><div data-ae-enter>Hero</div><script>window.aeCanvas.onReplay(() => {});</script></body></html>`;
    const pureStandalone = inlineVendorScriptsForStandaloneHtml(pureCssMotionHtml, {});
    expect(pureStandalone).toContain('<script data-ae-canvas-bridge="1">');
    expect(pureStandalone.indexOf('data-ae-canvas-bridge="1"')).toBeLessThan(
      pureStandalone.indexOf('window.aeCanvas.onReplay'),
    );

    // Plain static HTML with no aeCanvas or motion attributes stays untouched.
    const staticPoster = '<!doctype html><html><head></head><body><h1>Static Poster</h1></body></html>';
    expect(inlineVendorScriptsForStandaloneHtml(staticPoster, {})).toBe(staticPoster);
  });
});
