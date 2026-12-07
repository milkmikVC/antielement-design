import { describe, expect, it } from 'vitest';
import {
  deleteElementInHtml,
  deleteFrameInHtml,
  duplicateElementInHtml,
  duplicateFrameInHtml,
  extractElementOuterHtml,
  extractFrameBlock,
  listFrameIdsInHtml,
  moveElementInHtml,
  moveFrameInHtml,
  pasteElementInHtml,
  pasteFrameBlockInHtml,
  wrapElementInHtml,
  wrapFrameContentsInHtml,
} from './artifactDomOps.js';
import {
  computeSwapFillAndStrokePatch,
  computeToggleFlipPatch,
  extractCopyableStyleProperties,
  parseTransformFlipState,
  type ComputedElementStyles,
} from './styleOverrides.js';

const NATIVE_DOC = `<!doctype html>
<html>
<head><title>Test</title></head>
<body>
<section data-ae-frame="hero" data-title="Hero Page">
  <div class="stack">
    <h1 data-dc-id="hero-title">Welcome</h1>
    <p id="lead-copy">First paragraph</p>
    <p>Second paragraph</p>
  </div>
</section>
<section data-ae-frame="pricing" data-title="Pricing Page">
  <div data-dc-id="price-card"><span>$19</span></div>
</section>
<script>const TWEAKS = /*EDITMODE-BEGIN*/{"radius":12}/*EDITMODE-END*/;</script>
</body>
</html>`;

function makeBundleDoc(): string {
  const frameA = {
    html: '<!doctype html><html><body><main><div data-dc-id="card-1">Card 1</div><div id="box-2">Box 2</div></main></body></html>',
    title: 'Screen A',
  };
  const frameB = {
    html: '<!doctype html><html><body><section><button data-dc-id="cta">Go</button></section></body></html>',
    title: 'Screen B',
  };
  return `<!doctype html><html><body>
<script type="application/json" class="ae-iframe-frame" data-ae-frame="screen-a" data-ae-title="Screen A" data-ae-width="1440" data-ae-x="0" data-ae-y="0">${JSON.stringify(frameA).replace(/</g, '\\u003c')}</script>
<script type="application/json" class="ae-iframe-frame" data-ae-frame="screen-b" data-ae-title="Screen B" data-ae-width="1440" data-ae-x="1520" data-ae-y="0">${JSON.stringify(frameB).replace(/</g, '\\u003c')}</script>
</body></html>`;
}

describe('artifactDomOps - frame operations', () => {
  it('duplicates and pastes native frames while preserving EDITMODE and unique IDs', () => {
    expect(listFrameIdsInHtml(NATIVE_DOC)).toEqual(['hero', 'pricing']);

    const dup = duplicateFrameInHtml(NATIVE_DOC, 'hero', 'Copy');
    expect(dup.ok).toBe(true);
    if (!dup.ok) return;

    expect(dup.newFrameId).toBe('hero-copy');
    expect(listFrameIdsInHtml(dup.html)).toEqual(['hero', 'hero-copy', 'pricing']);
    expect(dup.html).toContain('/*EDITMODE-BEGIN*/{"radius":12}/*EDITMODE-END*/');
    expect(dup.html).toContain('data-title="Hero Page (Copy)"');
    expect(dup.html).toContain('data-dc-id="hero-title-copy"');
    expect(dup.html).toContain('id="lead-copy-2"');

    const copied = extractFrameBlock(NATIVE_DOC, 'pricing');
    expect(copied).not.toBeNull();
    const pasted = pasteFrameBlockInHtml(dup.html, 'hero-copy', copied!, 'Copy');
    expect(pasted.ok).toBe(true);
    if (!pasted.ok) return;
    expect(listFrameIdsInHtml(pasted.html)).toEqual([
      'hero',
      'hero-copy',
      'pricing-copy',
      'pricing',
    ]);
  });

  it('prevents deleting the last frame and deletes non-last frames cleanly', () => {
    const delOne = deleteFrameInHtml(NATIVE_DOC, 'hero');
    expect(delOne.ok).toBe(true);
    if (!delOne.ok) return;
    expect(listFrameIdsInHtml(delOne.html)).toEqual(['pricing']);

    const delLast = deleteFrameInHtml(delOne.html, 'pricing');
    expect(delLast).toEqual({ ok: false, reason: 'last-frame' });
  });

  it('moves frames to first and last positions cleanly', () => {
    const dup = duplicateFrameInHtml(NATIVE_DOC, 'hero', 'Copy');
    expect(dup.ok).toBe(true);
    if (!dup.ok) return;

    const movedFirst = moveFrameInHtml(dup.html, 'pricing', 'first');
    expect(movedFirst.ok).toBe(true);
    if (!movedFirst.ok) return;
    expect(movedFirst.changed).toBe(true);
    expect(listFrameIdsInHtml(movedFirst.html)).toEqual(['pricing', 'hero', 'hero-copy']);

    const movedLast = moveFrameInHtml(movedFirst.html, 'pricing', 'last');
    expect(movedLast.ok).toBe(true);
    if (!movedLast.ok) return;
    expect(listFrameIdsInHtml(movedLast.html)).toEqual(['hero', 'hero-copy', 'pricing']);
  });

  it('wraps native and bundle frame contents in flex and grid wrappers', () => {
    const flexNative = wrapFrameContentsInHtml(NATIVE_DOC, 'hero', 'flex');
    expect(flexNative.ok).toBe(true);
    if (!flexNative.ok) return;
    expect(flexNative.html).toContain('data-ae-wrapper="flex"');

    const bundle = makeBundleDoc();
    const gridBundle = wrapFrameContentsInHtml(bundle, 'screen-a', 'grid');
    expect(gridBundle.ok).toBe(true);
    if (!gridBundle.ok) return;
    expect(gridBundle.html).toContain('data-ae-wrapper=\\"grid\\"');
  });

  it('duplicates and offsets spatial coordinates on ae-iframe-frame bundles', () => {
    const bundle = makeBundleDoc();
    const dup = duplicateFrameInHtml(bundle, 'screen-a', 'Copy');
    expect(dup.ok).toBe(true);
    if (!dup.ok) return;
    expect(dup.newFrameId).toBe('screen-a-copy');
    expect(listFrameIdsInHtml(dup.html)).toEqual(['screen-a', 'screen-a-copy', 'screen-b']);
    expect(dup.html).toContain('data-ae-x="1520"');
    expect(dup.html).toContain('data-ae-title="Screen A (Copy)"');
  });
});

describe('artifactDomOps - element operations', () => {
  it('supports extract, duplicate, paste, move, wrap, and delete on native elements', () => {
    const outer = extractElementOuterHtml(NATIVE_DOC, 'hero', '[data-dc-id="hero-title"]');
    expect(outer).toBe('<h1 data-dc-id="hero-title">Welcome</h1>');

    const dupEl = duplicateElementInHtml(NATIVE_DOC, 'hero', '[data-dc-id="hero-title"]');
    expect(dupEl.ok).toBe(true);
    if (!dupEl.ok) return;
    expect(dupEl.html).toContain('<h1 data-dc-id="hero-title">Welcome</h1><h1 data-dc-id="hero-title-copy">Welcome</h1>');

    const moved = moveElementInHtml(NATIVE_DOC, 'hero', 'div > p:nth-of-type(2)', 'first');
    expect(moved.ok).toBe(true);
    if (!moved.ok) return;
    expect(moved.changed).toBe(true);
    expect(moved.html.indexOf('<p>Second paragraph</p>')).toBeLessThan(
      moved.html.indexOf('<h1 data-dc-id="hero-title">Welcome</h1>'),
    );

    const wrapped = wrapElementInHtml(NATIVE_DOC, 'hero', 'p#lead-copy', 'flex');
    expect(wrapped.ok).toBe(true);
    if (!wrapped.ok) return;
    expect(wrapped.html).toContain('<div data-ae-wrapper="flex"');
    expect(wrapped.html).toContain('<p id="lead-copy">First paragraph</p></div>');

    const pasted = pasteElementInHtml(NATIVE_DOC, 'pricing', '[data-dc-id="price-card"]', outer!);
    expect(pasted.ok).toBe(true);
    if (!pasted.ok) return;
    expect(pasted.html).toContain('<div data-dc-id="price-card"><span>$19</span></div><h1 data-dc-id="hero-title">Welcome</h1>');

    const deleted = deleteElementInHtml(NATIVE_DOC, 'hero', 'p#lead-copy');
    expect(deleted.ok).toBe(true);
    if (!deleted.ok) return;
    expect(deleted.html).not.toContain('id="lead-copy"');
  });

  it('supports element operations inside ae-iframe-frame bundles', () => {
    const bundle = makeBundleDoc();
    const dupEl = duplicateElementInHtml(bundle, 'screen-a', 'main > div#box-2');
    expect(dupEl.ok).toBe(true);
    if (!dupEl.ok) return;
    expect(dupEl.html).toContain('id=\\"box-2-copy\\"');

    const moved = moveElementInHtml(bundle, 'screen-a', '[data-dc-id="card-1"]', 'last');
    expect(moved.ok).toBe(true);
    if (!moved.ok) return;
    expect(moved.changed).toBe(true);
    expect(moved.html.indexOf('box-2')).toBeLessThan(moved.html.indexOf('card-1'));
  });
});

describe('styleOverrides helpers', () => {
  const baseStyles: ComputedElementStyles = {
    fontFamily: 'Google Sans',
    fontWeight: '500',
    fontSize: '16px',
    lineHeight: '1.4',
    letterSpacing: '0em',
    color: '#111318',
    textAlign: 'left',
    fontStyle: 'normal',
    textDecoration: 'none',
    backgroundColor: '#2563eb',
    borderWidth: '0px',
    borderColor: '#111318',
    borderRadius: '8px',
    padding: '12px',
    margin: '0px',
    width: '200px',
    height: '44px',
    opacity: '1',
    display: 'flex',
    gap: '8px',
    transform: 'none',
    borderStyle: 'none',
  };

  it('toggles horizontal and vertical flips cleanly', () => {
    expect(computeToggleFlipPatch('none', 'horizontal')).toEqual({ transform: 'scaleX(-1)' });
    expect(computeToggleFlipPatch('matrix(-1, 0, 0, 1, 0, 0)', 'horizontal')).toEqual({
      transform: null,
    });
    expect(computeToggleFlipPatch('matrix(-1, 0, 0, 1, 0, 0)', 'vertical')).toEqual({
      transform: 'scale(-1, -1)',
    });
    expect(parseTransformFlipState('matrix(1, 0, 0, -1, 0, 0)')).toEqual({
      flipX: false,
      flipY: true,
    });
  });

  it('swaps fill and stroke including zero-border initialization', () => {
    expect(computeSwapFillAndStrokePatch(baseStyles)).toEqual({
      backgroundColor: 'transparent',
      borderColor: '#2563eb',
      borderWidth: '1px',
      borderStyle: 'solid',
    });

    expect(
      computeSwapFillAndStrokePatch({
        ...baseStyles,
        backgroundColor: 'transparent',
        borderWidth: '2px',
        borderColor: '#c86446',
        borderStyle: 'solid',
      }),
    ).toEqual({
      backgroundColor: '#c86446',
      borderColor: 'transparent',
      borderWidth: '0px',
    });
  });

  it('extracts copyable properties without empty keys', () => {
    const props = extractCopyableStyleProperties(baseStyles);
    expect(props.backgroundColor).toBe('#2563eb');
    expect(props.fontFamily).toBe('Google Sans');
    expect(props.gap).toBe('8px');
  });
});
