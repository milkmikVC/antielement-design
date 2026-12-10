import { describe, expect, it } from 'vitest';
import {
  buildFullWindowHtml,
  buildFullWindowHtmlBatch,
  buildThumbnailHtml,
  injectSingleCanvasRuntime,
} from './singleCanvasRuntime.js';

describe('injectSingleCanvasRuntime', () => {
  it('injects runtime before </body> while preserving EDITMODE block intact', () => {
    const html = `<html><body><section data-ae-frame="a">Hi</section><script>const D = /*EDITMODE-BEGIN*/{"radius":10}/*EDITMODE-END*/;</script></body></html>`;
    const result = injectSingleCanvasRuntime(html);

    expect(result).toContain('data-ae-runtime="1"');
    expect(result).toContain('/*EDITMODE-BEGIN*/{"radius":10}/*EDITMODE-END*/');
    expect(result.indexOf('data-ae-runtime="1"')).toBeLessThan(result.lastIndexOf('</body>'));
  });

  it('appends runtime when HTML has no </body> tag and avoids double injection', () => {
    const once = injectSingleCanvasRuntime('<div>Plain Webpage</div>');
    expect(once.startsWith('<div>Plain Webpage</div>')).toBe(true);
    expect(once).toContain('data-ae-runtime="1"');

    const twice = injectSingleCanvasRuntime(once);
    expect(twice).toBe(once);
  });

  it('includes theme synchronization hooks for dark and light canvas stage', () => {
    const html = injectSingleCanvasRuntime('<div>Canvas</div>');
    expect(html).toContain('__studio_set_theme');
    expect(html).toContain('data-ae-theme="dark"');
  });

  it('includes Play mode, multi-row layout, container query viewport, full-window and download hooks', () => {
    const html = injectSingleCanvasRuntime(
      '<section data-ae-frame="a" data-ae-row="2" data-width="1440" data-height="900">A</section>',
    );
    expect(html).toContain('data-ae-row');
    expect(html).toContain('data-playing');
    expect(html).toContain('container-type: inline-size');
    expect(html).toContain('data-frame-height');
    expect(html).toContain('ae-play-btn');
    expect(html).toContain('ae-icon-btn');
    expect(html).toContain('M15 3.75h5.25V9');
    expect(html).toContain('M3 16.5v2.25');
    expect(html).toContain('__studio_open_full_window');
    expect(html).toContain('__studio_download_artifact');
    expect(html).not.toContain('1:1 Focus');
    expect(html).not.toContain('ae-frame-dim');
  });

  it('wraps selected frame cleanly for real-viewport Full Window presentation mode', () => {
    const wrapped = buildFullWindowHtml(
      '<html><body><section data-ae-frame="one">First</section></body></html>',
      'one',
    );
    expect(wrapped).toContain('data-ae-fullwindow="1"');
    expect(wrapped).toContain('#ae-full-stage > [data-ae-frame]');
    expect(wrapped).toContain('ensureFluidRoot');
  });

  it('supports isolated ae-iframe-frame spatial artboards and bundle extraction without breaking outer script tag', () => {
    const bundleHtml = `<!doctype html><html><body>
      <script type="application/json" id="ae-bundle-assets">${JSON.stringify({
        '_runtime/support.js': { kind: 'text', text: 'window.__ok = true;</script>' },
        'assets/hero.png': { kind: 'dataUri', uri: 'data:image/png;base64,AAAA' },
      }).replace(/</g, '\\u003c')}</script>
      <div data-ae-annotation="row1" data-ae-x="0" data-ae-y="-300" data-ae-kind="title1">Group Heading</div>
      <script type="application/json" class="ae-iframe-frame" data-ae-frame="1-main" data-ae-title="Main" data-ae-width="1680" data-ae-height="900" data-ae-x="0" data-ae-y="0" data-ae-base-path="Main.dc.html">${JSON.stringify({
        html: '<!doctype html><html><head><script src="./_runtime/support.js"></script></head><body><img src="assets/hero.png" /></body></html>',
      }).replace(/</g, '\\u003c')}</script>
    </body></html>`;

    const canvasReady = injectSingleCanvasRuntime(bundleHtml);
    const runtimeStart = canvasReady.indexOf('<script data-ae-runtime="1">');
    const runtimeSegment = canvasReady.slice(runtimeStart);
    expect(runtimeSegment.match(/<\/script>/gi)?.length).toBe(1);
    expect(canvasReady).toContain('ae-canvas-annotation');

    const fullHtml = buildFullWindowHtml(bundleHtml, '1-main');
    expect(fullHtml).toContain('data:image/png;base64,AAAA');
    expect(fullHtml).toContain('src="data:text/javascript;charset=utf-8;base64,');
    const fullB64 = fullHtml.match(/src="data:text\/javascript;charset=utf-8;base64,([^"]+)"/)?.[1];
    expect(fullB64).toBeTruthy();
    const decodedFullJs = new TextDecoder().decode(Uint8Array.from(atob(fullB64!), (c) => c.charCodeAt(0)));
    expect(decodedFullJs).toBe('window.__ok = true;</script>');
    expect(fullHtml).not.toContain('ae-bundle-assets');
  });

  it('emits syntactically valid JS in both runtime and full-window scripts and hydrates bundles safely', () => {
    const canvasHtml = injectSingleCanvasRuntime('<section data-ae-frame="a">Hello</section>');
    const runtimeMatch = canvasHtml.match(/<script data-ae-runtime="1">([\s\S]*?)<\/script>/);
    expect(runtimeMatch?.[1]).toBeTruthy();
    const runtimeBody = runtimeMatch![1]!;
    expect(() => new Function(runtimeBody)).not.toThrow();

    const fullHtml = buildFullWindowHtml('<section data-ae-frame="a">Hello</section>', 'a');
    const fullMatch = fullHtml.match(/<script data-ae-fullwindow="1">([\s\S]*?)<\/script>/);
    expect(fullMatch?.[1]).toBeTruthy();
    expect(() => new Function(fullMatch![1]!)).not.toThrow();

    // Extract the asset-hydration helpers from the emitted runtime and exercise them directly.
    const hydrateSliceStart = runtimeBody.indexOf('function normalizeAssetPath');
    const hydrateSliceEnd = runtimeBody.indexOf('function setupSingleLayerStage');
    expect(hydrateSliceStart).toBeGreaterThan(-1);
    expect(hydrateSliceEnd).toBeGreaterThan(hydrateSliceStart);
    const hydrateFactory = new Function(
      `${runtimeBody.slice(hydrateSliceStart, hydrateSliceEnd)}; return hydrateBundleHtml;`,
    );
    const hydrateBundleHtml = hydrateFactory() as (
      rawHtml: string,
      basePath: string,
      assetsMap: Record<string, { kind: 'text' | 'dataUri'; text?: string; uri?: string }>,
    ) => string;

    const trickySupportJs = 'var re = /<!--|<script>/; var label = "诺拉 </script>";';
    const hydrated = hydrateBundleHtml(
      '<!doctype html><html><head><script src="./_runtime/a.js"></script><script src=\'_runtime/b.js\'></script><link rel="stylesheet" href="theme.css"></head><body><img src="assets/hero.png" /></body></html>',
      'Sub/Main.dc.html',
      {
        'Sub/_runtime/a.js': { kind: 'text', text: trickySupportJs },
        'Sub/_runtime/b.js': { kind: 'text', text: 'window.__b = 1;' },
        'Sub/theme.css': { kind: 'text', text: 'body { color: #181a20; }' },
        'Sub/assets/hero.png': { kind: 'dataUri', uri: 'data:image/png;base64,BBBB' },
      },
    );

    const jsMatches = [...hydrated.matchAll(/src="data:text\/javascript;charset=utf-8;base64,([^"]+)"/g)];
    expect(jsMatches.length).toBe(2);
    const decodeB64 = (b64: string) =>
      new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
    expect(decodeB64(jsMatches[0]![1]!)).toBe(trickySupportJs);
    expect(decodeB64(jsMatches[1]![1]!)).toBe('window.__b = 1;');

    const cssMatch = hydrated.match(/href="data:text\/css;charset=utf-8;base64,([^"]+)"/);
    expect(cssMatch?.[1]).toBeTruthy();
    expect(decodeB64(cssMatch![1]!)).toBe('body { color: #181a20; }');

    expect(hydrated).toContain('src="data:image/png;base64,BBBB"');
    expect(hydrated).not.toContain(trickySupportJs);
    expect(hydrated.match(/<\/script>/gi)?.length).toBe(2);
  });

  it('builds thumbnail HTML from the primary artboard with clamped dimensions and hydrated assets', () => {
    const mobileThumb = buildThumbnailHtml(
      '<html><body><section data-ae-frame="mob" data-width="390">Mobile</section><section data-ae-frame="desk" data-width="1440">Desk</section></body></html>',
    );
    expect(mobileThumb.width).toBe(390);
    expect(mobileThumb.height).toBe(844);
    expect(mobileThumb.html).toContain('data-ae-thumb-style="1"');
    expect(mobileThumb.html).toContain('overflow: hidden !important');

    const bundleHtml = `<!doctype html><html><body>
      <script type="application/json" id="ae-bundle-assets">${JSON.stringify({
        'assets/cover.png': { kind: 'dataUri', uri: 'data:image/png;base64,CCCC' },
      }).replace(/</g, '\\u003c')}</script>
      <script type="application/json" class="ae-iframe-frame" data-ae-frame="1-wide" data-ae-width="1680" data-ae-height="900">${JSON.stringify({
        html: '<!doctype html><html><body><img src="./assets/cover.png" /></body></html>',
      }).replace(/</g, '\\u003c')}</script>
    </body></html>`;

    const bundleThumb = buildThumbnailHtml(bundleHtml);
    expect(bundleThumb.width).toBe(1680);
    expect(bundleThumb.height).toBe(900);
    expect(bundleThumb.html).toContain('src="data:image/png;base64,CCCC"');
    expect(bundleThumb.html).toContain('data-ae-thumb-style="1"');
  });

  it('embeds a syntactically valid child-iframe canvas bridge and enables interact & comment pointer events on ae-frame-iframe', () => {
    const canvasHtml = injectSingleCanvasRuntime('<section data-ae-frame="a">Hello</section>');
    expect(canvasHtml).toContain(
      '#ae-canvas-stage[data-mode="comment"] .ae-frame-iframe {\n    pointer-events: auto !important;',
    );
    expect(canvasHtml).toContain(
      '#ae-canvas-stage[data-mode="interact"] .ae-frame-iframe {\n    pointer-events: auto !important;',
    );
    expect(canvasHtml).toContain('#ae-selection-box');

    const runtimeMatch = canvasHtml.match(/<script data-ae-runtime="1">([\s\S]*?)<\/script>/);
    expect(runtimeMatch?.[1]).toBeTruthy();
    const runtimeBody = runtimeMatch![1]!;
    expect(() => new Function(runtimeBody)).not.toThrow();

    const bridgeMatch = runtimeBody.match(
      /var CHILD_BRIDGE_URI = "data:text\/javascript;charset=utf-8;base64,([^"]+)";/,
    );
    expect(bridgeMatch?.[1]).toBeTruthy();
    const decodedBridgeJs = new TextDecoder().decode(
      Uint8Array.from(atob(bridgeMatch![1]!), (c) => c.charCodeAt(0)),
    );
    expect(() => new Function(decodedBridgeJs)).not.toThrow();
    expect(decodedBridgeJs).toContain('__ae_child_set_mode');
    expect(decodedBridgeJs).toContain('__ae_child_hover');
    expect(decodedBridgeJs).toContain('__ae_child_pick');
    expect(decodedBridgeJs).toContain('__ae_child_select');
    expect(decodedBridgeJs).toContain('__ae_child_apply_style');
    expect(decodedBridgeJs).toContain('__ae_child_refresh_selection');
    expect(decodedBridgeJs).toContain('__ae_child_ready');
    expect(decodedBridgeJs).toContain('__ae_child_rendered');
    expect(decodedBridgeJs).toContain('allowScroll');
    expect(canvasHtml).toContain('allow-forms allow-modals allow-popups');
    expect(canvasHtml).toContain('.ae-frame-body[data-playing="1"] .ae-frame-iframe');
    expect(canvasHtml).toContain('.ae-frame-skeleton');
    expect(canvasHtml).toContain('@keyframes ae-frame-shimmer');
    expect(canvasHtml).toContain('hydrateChildEntry');
    expect(canvasHtml).toContain('data-loading');
    expect(canvasHtml).toContain('data-loaded');
  });

  it('supports Single Page Prototype view with Fill/Fit layout rules, original dimension tracking, and toolbar commands', () => {
    const canvasHtml = injectSingleCanvasRuntime(
      '<section data-ae-frame="a" data-width="1440" data-height="900">A</section><section data-ae-frame="b" data-width="390">B</section>',
    );
    expect(canvasHtml).toContain('#ae-canvas-stage[data-view="single"]');
    expect(canvasHtml).toContain('#ae-canvas-stage[data-view="single"][data-fit="fill"]');
    expect(canvasHtml).toContain('#ae-canvas-stage[data-view="single"][data-fit="fit"]');
    expect(canvasHtml).toContain('data-orig-width');
    expect(canvasHtml).toContain('set-view-mode');
    expect(canvasHtml).toContain('set-single-fit');
    expect(canvasHtml).toContain('select-frame');
    expect(canvasHtml).toContain('toggle-play');
    expect(canvasHtml).toContain('zoom-actual');

    const runtimeMatch = canvasHtml.match(/<script data-ae-runtime="1">([\s\S]*?)<\/script>/);
    expect(runtimeMatch?.[1]).toBeTruthy();
    expect(() => new Function(runtimeMatch![1]!)).not.toThrow();
  });

  it('batch-builds multiple bundle artboards consistently with buildFullWindowHtml', () => {
    const bundleHtml = `<!doctype html><html><body>
      <script type="application/json" id="ae-bundle-assets">${JSON.stringify({
        'shared.js': { kind: 'text', text: 'window.__shared = 42;' },
        'theme.css': { kind: 'text', text: 'body{color:#111}' },
      }).replace(/</g, '\\u003c')}</script>
      <script type="application/json" class="ae-iframe-frame" data-ae-frame="a" data-ae-base-path="A.dc.html">${JSON.stringify({
        html: '<!doctype html><html><head><link rel="stylesheet" href="theme.css"><script src="shared.js"></script></head><body>A</body></html>',
      }).replace(/</g, '\\u003c')}</script>
      <script type="application/json" class="ae-iframe-frame" data-ae-frame="b" data-ae-base-path="B.dc.html">${JSON.stringify({
        html: '<!doctype html><html><head><link rel="stylesheet" href="theme.css"><script src="shared.js"></script></head><body>B</body></html>',
      }).replace(/</g, '\\u003c')}</script>
    </body></html>`;

    const batch = buildFullWindowHtmlBatch(bundleHtml, ['a', 'b'], '/*font*/');
    expect(batch.get('a')).toBe(buildFullWindowHtml(bundleHtml, 'a', '/*font*/'));
    expect(batch.get('b')).toBe(buildFullWindowHtml(bundleHtml, 'b', '/*font*/'));
    expect(batch.get('a')).toContain('/*font*/');
  });

  it('uses marquee box-select in interact mode and middle-click grabbing pan across parent & child iframes', () => {
    const canvasHtml = injectSingleCanvasRuntime('<section data-ae-frame="a">Hello</section>');
    const runtimeMatch = canvasHtml.match(/<script data-ae-runtime="1">([\s\S]*?)<\/script>/);
    expect(runtimeMatch?.[1]).toBeTruthy();
    const runtimeBody = runtimeMatch![1]!;
    expect(() => new Function(runtimeBody)).not.toThrow();

    const bridgeMatch = runtimeBody.match(
      /var CHILD_BRIDGE_URI = "data:text\/javascript;charset=utf-8;base64,([^"]+)";/,
    );
    expect(bridgeMatch?.[1]).toBeTruthy();
    const decodedBridgeJs = new TextDecoder().decode(
      Uint8Array.from(atob(bridgeMatch![1]!), (c) => c.charCodeAt(0)),
    );
    expect(() => new Function(decodedBridgeJs)).not.toThrow();

    // Child bridge: middle-click pan in all modes + grabbing cursor + marquee selection
    expect(decodedBridgeJs).not.toContain('if (e.button === 1) return;');
    expect(decodedBridgeJs).toContain('__ae_child_pan_start');
    expect(decodedBridgeJs).toContain('__ae_child_pan_end');
    expect(decodedBridgeJs).toContain('data-ae-panning');
    expect(decodedBridgeJs).toContain('cursor: grabbing !important');
    expect(decodedBridgeJs).toContain('__ae_child_marquee_start');
    expect(decodedBridgeJs).toContain('__ae_child_marquee_move');
    expect(decodedBridgeJs).toContain('__ae_child_marquee_end');
    expect(decodedBridgeJs).toContain('__ae_child_marquee_select');
    expect(decodedBridgeJs).toContain('pickElementInMarquee');
    expect(decodedBridgeJs).not.toContain('if (ptrDown && activeMode === \'interact\') {\n      var dist');

    // Parent runtime: marquee box, multi-frame box, grabbing cursor during parent/child pan
    expect(canvasHtml).toContain('#ae-marquee-box');
    expect(canvasHtml).toContain('.ae-multi-sel-box');
    expect(canvasHtml).toContain('#ae-canvas-stage[data-panning="1"]');
    expect(canvasHtml).toContain('#ae-canvas-stage[data-child-panning="1"]');
    expect(canvasHtml).toContain('#ae-canvas-stage[data-marquee="1"]');
    expect(runtimeBody).toContain('finishMarqueeSelection');
    expect(runtimeBody).toContain("stageEl.setAttribute('data-marquee', '1')");
  });

  it('disables element selection in interact mode when isDesignSystem is true while keeping comment pinning', () => {
    const dsCanvasHtml = injectSingleCanvasRuntime(
      '<section data-ae-frame="ds-colors">Colors</section>',
      { isDesignSystem: true },
    );
    expect(dsCanvasHtml).toContain('window.__AE_IS_DESIGN_SYSTEM__=true');
    const runtimeMatch = dsCanvasHtml.match(/<script data-ae-runtime="1">([\s\S]*?)<\/script>/);
    const runtimeBody = runtimeMatch![1]!;
    expect(() => new Function(runtimeBody)).not.toThrow();
    expect(runtimeBody).toContain("stage.setAttribute('data-ds', isDesignSystemArtifact ? '1' : '0')");
    expect(runtimeBody).toContain('!isDesignSystemArtifact && !headerEl');
    expect(runtimeBody).toContain('if (isDesignSystemArtifact) return;');
  });

  it('prevents hovering and selecting the outermost container in Fill view across parent & child iframes', () => {
    const canvasHtml = injectSingleCanvasRuntime('<section data-ae-frame="a">Hello</section>');
    const runtimeMatch = canvasHtml.match(/<script data-ae-runtime="1">([\s\S]*?)<\/script>/);
    expect(runtimeMatch?.[1]).toBeTruthy();
    const runtimeBody = runtimeMatch![1]!;
    expect(() => new Function(runtimeBody)).not.toThrow();

    const bridgeMatch = runtimeBody.match(
      /var CHILD_BRIDGE_URI = "data:text\/javascript;charset=utf-8;base64,([^"]+)";/,
    );
    expect(bridgeMatch?.[1]).toBeTruthy();
    const decodedBridgeJs = new TextDecoder().decode(
      Uint8Array.from(atob(bridgeMatch![1]!), (c) => c.charCodeAt(0)),
    );
    expect(() => new Function(decodedBridgeJs)).not.toThrow();

    // Parent runtime guards for Fill view outermost container
    expect(runtimeBody).toContain('function isFillViewMode()');
    expect(runtimeBody).toContain('function isOutermostNativeContainer(');
    expect(runtimeBody).toContain('disallowRootSelect: isFillViewMode()');
    expect(runtimeBody).toContain("data.type === '__ae_child_clear_selection'");
    expect(runtimeBody).toContain('else if (isFillViewMode() && isOutermostNativeContainer(el, frameBody, frameRoot))');
    expect(runtimeBody).toContain("eff === 'interact' && isFillViewMode() && isOutermostNativeContainer(target, frameBody)");

    // Child iframe bridge guards for Fill view outermost container
    expect(decodedBridgeJs).toContain('disallowRootSelect');
    expect(decodedBridgeJs).toContain('function isOutermostChildContainer(el)');
    expect(decodedBridgeJs).toContain("window.parent.postMessage({ type: '__ae_child_clear_selection' }, '*')");
    expect(decodedBridgeJs).toContain("disallowRootSelect && activeMode === 'interact' && isOutermostChildContainer(target)");
  });

  it('embeds 4-layer lock synchronization, locked-ancestor promotion, and context menu hooks in parent and child runtimes', () => {
    const canvasHtml = injectSingleCanvasRuntime(
      '<section data-ae-frame="home" data-title="Home">Hello</section>',
    );
    const runtimeMatch = canvasHtml.match(/<script data-ae-runtime="1">([\s\S]*?)<\/script>/);
    expect(runtimeMatch?.[1]).toBeTruthy();
    const runtimeBody = runtimeMatch![1]!;
    expect(() => new Function(runtimeBody)).not.toThrow();

    const bridgeMatch = runtimeBody.match(
      /var CHILD_BRIDGE_URI = "data:text\/javascript;charset=utf-8;base64,([^"]+)";/,
    );
    expect(bridgeMatch?.[1]).toBeTruthy();
    const decodedBridgeJs = new TextDecoder().decode(
      Uint8Array.from(atob(bridgeMatch![1]!), (c) => c.charCodeAt(0)),
    );
    expect(() => new Function(decodedBridgeJs)).not.toThrow();

    expect(canvasHtml).toContain('.ae-lock-btn[data-locked="1"]');
    expect(canvasHtml).toContain('#ae-selection-box[data-locked="1"]');
    expect(runtimeBody).toContain('__studio_sync_locks');
    expect(runtimeBody).toContain('__studio_toggle_frame_lock');
    expect(runtimeBody).toContain('__studio_context_menu');
    expect(runtimeBody).toContain('__studio_lock_blocked');
    expect(runtimeBody).toContain('findOutermostLockedNativeAncestor');

    expect(decodedBridgeJs).toContain('__ae_child_set_locks');
    expect(decodedBridgeJs).toContain('__ae_child_context_menu');
    expect(decodedBridgeJs).toContain('__ae_child_lock_blocked');
    expect(decodedBridgeJs).toContain('findOutermostLockedChildAncestor');
  });

  it('defaults right-click to page container selection while preserving left-selected element right-click and shortcuts', () => {
    const canvasHtml = injectSingleCanvasRuntime(
      '<section data-ae-frame="home" data-title="Home"><button>Action</button></section>',
    );
    const runtimeMatch = canvasHtml.match(/<script data-ae-runtime="1">([\s\S]*?)<\/script>/);
    expect(runtimeMatch?.[1]).toBeTruthy();
    const runtimeBody = runtimeMatch![1]!;
    expect(() => new Function(runtimeBody)).not.toThrow();

    const bridgeMatch = runtimeBody.match(
      /var CHILD_BRIDGE_URI = "data:text\/javascript;charset=utf-8;base64,([^"]+)";/,
    );
    expect(bridgeMatch?.[1]).toBeTruthy();
    const decodedBridgeJs = new TextDecoder().decode(
      Uint8Array.from(atob(bridgeMatch![1]!), (c) => c.charCodeAt(0)),
    );
    expect(() => new Function(decodedBridgeJs)).not.toThrow();

    expect(runtimeBody).toContain('function selectFrameContainer(');
    expect(runtimeBody).toContain("type: '__studio_frame_selected'");
    expect(runtimeBody).toContain("type: '__studio_canvas_shortcut'");
    expect(runtimeBody).toContain("type: '__studio_dismiss_context_menu'");
    expect(runtimeBody).toContain("selectedTarget.kind === 'frame-container'");
    expect(decodedBridgeJs).toContain('activeSelectedEl');
    expect(decodedBridgeJs).toContain('__ae_child_clear_active_el');
    expect(decodedBridgeJs).toContain('__ae_child_shortcut');
    expect(decodedBridgeJs).toContain('__ae_child_dismiss_context_menu');
    expect(decodedBridgeJs).toContain("return 'undo'");
    expect(decodedBridgeJs).toContain("return 'redo'");
    expect(runtimeBody).toContain("return 'undo'");
    expect(runtimeBody).toContain("return 'redo'");
    expect(runtimeBody).toContain('translate3d(');
    expect(runtimeBody).toContain('data-zooming');
    expect(runtimeBody).toContain('__studio_viewport_transform_active');
  });

  it('clips play-mode frame corners cleanly, supports wheel scrolling while playing, and keeps Fit view top/bottom gaps', () => {
    const canvasHtml = injectSingleCanvasRuntime('<section data-ae-frame="a" data-width="1440" data-height="900">Hello</section>');
    const runtimeMatch = canvasHtml.match(/<script data-ae-runtime="1">([\s\S]*?)<\/script>/);
    expect(runtimeMatch?.[1]).toBeTruthy();
    const runtimeBody = runtimeMatch![1]!;
    expect(() => new Function(runtimeBody)).not.toThrow();

    const bridgeMatch = runtimeBody.match(
      /var CHILD_BRIDGE_URI = "data:text\/javascript;charset=utf-8;base64,([^"]+)";/,
    );
    expect(bridgeMatch?.[1]).toBeTruthy();
    const decodedBridgeJs = new TextDecoder().decode(
      Uint8Array.from(atob(bridgeMatch![1]!), (c) => c.charCodeAt(0)),
    );
    expect(() => new Function(decodedBridgeJs)).not.toThrow();

    // 1. Corner clipping & outline ring in light/dark/fill modes
    expect(canvasHtml).toContain('overflow: hidden !important;');
    expect(canvasHtml).toContain('isolation: isolate !important;');
    expect(canvasHtml).toContain('border-radius: inherit !important;');
    expect(canvasHtml).toContain('#ae-canvas-stage .ae-frame-body[data-playing="1"]');
    expect(canvasHtml).toContain('#ae-canvas-stage[data-ae-theme="dark"] .ae-frame-body[data-playing="1"]');
    expect(canvasHtml).toContain('outline: 2px solid #c86446 !important;');

    // 2. Wheel scrolling during Play mode (parent + child iframe bridge) without grabbing cursor
    expect(runtimeBody).toContain('function canScrollElementInDirection(');
    expect(runtimeBody).toContain('canScrollElementInDirection(e.target, playingBody');
    expect(runtimeBody).toContain("stageEl.setAttribute('data-wheel-panning', '1')");
    expect(decodedBridgeJs).toContain('function canChildScrollInDirection(');
    expect(decodedBridgeJs).toContain('if (isPlaying)');
    expect(decodedBridgeJs).toContain("type: '__ae_child_wheel'");

    // 3. Fit view breathing gap preserved in both initial layout and viewport clamp
    expect(runtimeBody).toContain("var padX = singleFitMode === 'fit' ? Math.min(24, Math.floor(sw / 4)) : 0;");
    expect(runtimeBody).toContain("var padY = singleFitMode === 'fit' ? Math.min(24, Math.floor(sh / 4)) : 0;");
    expect(runtimeBody).toContain('scaledH <= sh - pad ? Math.round((sh - scaledH) / 2) : fitPad');
  });

  it('injects initialViewport snapshot for same-artifact reload and handles __studio_agent_activity overlays', () => {
    const htmlWithSnapshot = injectSingleCanvasRuntime(
      '<section data-ae-frame="hero" data-width="1440" data-height="900">Hero</section>',
      {
        initialViewport: {
          x: -120.5,
          y: 48,
          zoom: 1.35,
          viewMode: 'single',
          singleFitMode: 'fit',
          focusedFrameId: 'hero',
        },
      },
    );
    expect(htmlWithSnapshot).toContain('data-ae-initial-viewport="1"');
    expect(htmlWithSnapshot).toContain('"zoom":1.35');
    expect(htmlWithSnapshot).toContain('"focusedFrameId":"hero"');
    expect(htmlWithSnapshot).toContain('window.__AE_INITIAL_VIEWPORT__');
    expect(htmlWithSnapshot).toContain('__studio_agent_activity');
    expect(htmlWithSnapshot).toContain('.ae-frame-agent-veil');
    expect(htmlWithSnapshot).toContain('.ae-frame-agent-skeleton');
    expect(htmlWithSnapshot).toContain('.ae-frame-agent-orbit');
    expect(htmlWithSnapshot).toContain('@keyframes ae-agent-orbit');
    expect(htmlWithSnapshot).toContain('extractNativeSkeletonBlocks');
    expect(htmlWithSnapshot).toContain('__ae_child_collect_skeleton');
    expect(htmlWithSnapshot).toContain('@keyframes ae-agent-sk-breathe');

    const runtimeMatch = htmlWithSnapshot.match(/<script data-ae-runtime="1">([\s\S]*?)<\/script>/);
    expect(runtimeMatch?.[1]).toBeTruthy();
    expect(() => new Function(runtimeMatch![1]!)).not.toThrow();

    const htmlWithoutSnapshot = injectSingleCanvasRuntime(
      '<section data-ae-frame="hero">Hero</section>',
      { initialViewport: null },
    );
    expect(htmlWithoutSnapshot).not.toContain('data-ae-initial-viewport="1"');
  });

  it('enables native viewport-height scroll host and playmode events for single-HTML artifacts in Play mode and FullWindowView', () => {
    const canvasHtml = injectSingleCanvasRuntime(
      '<section data-ae-frame="site" data-width="1440">Site</section>',
    );
    expect(canvasHtml).toContain(
      '#ae-canvas-stage[data-view="single"] .ae-frame-body[data-playing="1"][data-is-iframe="0"]',
    );
    expect(canvasHtml).toContain('overflow-y: auto !important;');

    const runtimeMatch = canvasHtml.match(/<script data-ae-runtime="1">([\s\S]*?)<\/script>/);
    expect(runtimeMatch?.[1]).toBeTruthy();
    const runtimeBody = runtimeMatch![1]!;
    expect(() => new Function(runtimeBody)).not.toThrow();

    expect(runtimeBody).toContain("setAttribute('data-ae-scroll-host', '1')");
    expect(runtimeBody).toContain("'--ae-viewport-h'");
    expect(runtimeBody).toContain('antielement:playmode');
    expect(runtimeBody).toContain("playingBody.getAttribute('data-ae-scroll-host') === '1'");

    const fullHtml = buildFullWindowHtml(
      '<html><body><section data-ae-frame="site">Site</section></body></html>',
      'site',
    );
    const fullMatch = fullHtml.match(/<script data-ae-fullwindow="1">([\s\S]*?)<\/script>/);
    expect(fullMatch?.[1]).toBeTruthy();
    expect(() => new Function(fullMatch![1]!)).not.toThrow();
    expect(fullHtml).toContain('--ae-viewport-h: 100vh;');
    expect(fullHtml).toContain("stage.setAttribute('data-ae-scroll-host', '1')");
    expect(fullHtml).toContain('notifyFullStageReady');
    expect(fullHtml).toContain('antielement:playmode');
  });

  it('auto-hides resolved comment pins by default and supports visibility filtering with stable numbering', () => {
    const canvasHtml = injectSingleCanvasRuntime('<section data-ae-frame="a">Hello</section>');
    const runtimeMatch = canvasHtml.match(/<script data-ae-runtime="1">([\s\S]*?)<\/script>/);
    expect(runtimeMatch?.[1]).toBeTruthy();
    const runtimeBody = runtimeMatch![1]!;
    expect(() => new Function(runtimeBody)).not.toThrow();

    expect(runtimeBody).toContain('var commentVisibility = { showOpen: true, showResolved: false };');
    expect(runtimeBody).toContain(
      "var isResolved = comment.status === 'resolved';",
    );
    expect(runtimeBody).toContain(
      'if (isResolved ? !commentVisibility.showResolved : !commentVisibility.showOpen) {',
    );
    expect(runtimeBody).toContain("if (data.visibility && typeof data.visibility === 'object')");
    expect(canvasHtml).toContain('.ae-comment-pin[data-status="resolved"][data-active="1"]');
  });
});
