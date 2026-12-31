import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { buildBundledBuiltinFontFaceCss } from './builtinFontsRuntime';
import { planCanvasPatch } from './canvasPatch';
import { injectSingleCanvasRuntime } from './singleCanvasRuntime';

interface PreviewConfig {
  artifactId: string;
  isDesignSystem: boolean;
  vendorScripts?: Record<string, string>;
  vendorScriptsReady: boolean;
}

type InitialState = Pick<NonNullable<Parameters<typeof injectSingleCanvasRuntime>[1]>,
  'initialViewport' | 'i18n' | 'workspaceFontCss' | 'stylesheetUrls'>;

// Keep the original srcDoc stable while the sandbox applies confirmed edits.
// A new document gets a fresh key even when restoring the initial HTML.
export function useCanvasSource(
  iframe: RefObject<HTMLIFrameElement | null>,
  html: string,
  incremental: boolean,
  { artifactId, isDesignSystem, vendorScripts, vendorScriptsReady }: PreviewConfig,
  initial: InitialState,
  onReload: () => void,
) {
  const config = useMemo(
    () => ({ artifactId, isDesignSystem, vendorScripts, vendorScriptsReady }),
    [artifactId, isDesignSystem, vendorScripts, vendorScriptsReady],
  );
  const [mounted, setMounted] = useState({ html, key: 0, config });
  const fontFaceCss = useMemo(() => buildBundledBuiltinFontFaceCss(), []);
  // Viewport, fonts and locale are live state. Sample them once per mount so
  // changes never replace the iframe while a user is interacting with it.
  const srcDoc = useMemo(() => {
    if (!mounted.html || !mounted.config.vendorScriptsReady) return '';
    return injectSingleCanvasRuntime(mounted.html, {
      ...initial,
      fontFaceCss,
      isDesignSystem: mounted.config.isDesignSystem,
      vendorScripts: mounted.config.vendorScripts,
    });
  }, [mounted, fontFaceCss]);
  const applied = useRef<string | null>(html);
  const ready = useRef(false);
  const pending = useRef<(() => void) | null>(null);
  const awaitingPaint = useRef(0);
  const latest = useRef<(() => void) | null>(null);

  useLayoutEffect(() => () => pending.current?.(), []);

  // Recovery must also discard any unacknowledged patch and mount the latest
  // saved source, even if earlier changes were applied in place.
  function reload() {
    pending.current?.();
    ready.current = false;
    applied.current = html;
    setMounted(prev => ({ html, key: prev.key + 1, config }));
    onReload();
  }

  useLayoutEffect(() => {
    // Keep one message in flight. Additional renders replace the queued
    // snapshot. Only diff it after the sandbox confirms its actual version.
    latest.current = () => {
      if (pending.current || (html === applied.current && mounted.config === config)) return;
      const win = iframe.current?.contentWindow;
      if (!win || !ready.current || !applied.current || !incremental ||
          mounted.config !== config) return reload();
      const changes = planCanvasPatch(applied.current, html);
      if (!changes) return reload();

      const { port1, port2 } = new MessageChannel();
      const timeout = window.setTimeout(() => finish(false), 1000);
      pending.current = () => {
        window.clearTimeout(timeout);
        port1.onmessage = null;
        port1.close();
        pending.current = null;
      };
      function finish(ok: boolean) {
        pending.current?.();
        applied.current = ok ? html : null;
        // ACK confirms the DOM write. A screenshot also needs a paint.
        if (ok) {
          const ticket = ++awaitingPaint.current;
          requestAnimationFrame(() => requestAnimationFrame(() => {
            if (ticket === awaitingPaint.current) awaitingPaint.current = 0;
          }));
        }
        latest.current?.();
      }
      port1.onmessage = event => finish(event.data === true);
      win.postMessage({ type: '__studio_patch_canvas', changes }, '*', [port2]);
    };
    latest.current();
  }, [html, iframe, incremental, config, mounted, onReload]);

  const isReady = useCallback((paint = false) => ready.current && !pending.current &&
    applied.current === html && (!paint || !awaitingPaint.current), [html]);
  return { key: mounted.key, srcDoc, reload, isReady, onLoad: () => { ready.current = true; } };
}
