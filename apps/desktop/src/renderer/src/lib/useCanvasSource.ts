import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { planCanvasPatch } from './canvasPatch';

// Keep the original srcDoc stable while the sandbox applies confirmed edits.
// A new document gets a fresh key even when restoring the initial HTML.
export function useCanvasSource<Config>(
  iframe: RefObject<HTMLIFrameElement | null>,
  html: string,
  incremental: boolean,
  config: Config,
  onReload: () => void,
) {
  const [mounted, setMounted] = useState({ html, key: 0, config });
  const applied = useRef<string | null>(html);
  const ready = useRef(false);
  const pending = useRef<(() => void) | null>(null);
  const awaitingPaint = useRef(0);
  const latest = useRef<(() => void) | null>(null);

  useLayoutEffect(() => () => pending.current?.(), []);

  useLayoutEffect(() => {
    function reload() {
      ready.current = false;
      applied.current = html;
      setMounted(prev => ({ html, key: prev.key + 1, config }));
      onReload();
    }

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
  return { ...mounted, isReady, onLoad: () => { ready.current = true; } };
}
