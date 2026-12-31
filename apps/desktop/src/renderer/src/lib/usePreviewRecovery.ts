import { useLayoutEffect, useState, type RefObject } from 'react';
import { watchPreview } from './previewHealth';

export function usePreviewRecovery(
  iframe: RefObject<HTMLIFrameElement | null>,
  documentKey: number | string | null,
  resetPreview: () => void,
) {
  const [stopped, setStopped] = useState(false);
  const [stalled, setStalled] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useLayoutEffect(() => {
    setStalled(false);
    const target = iframe.current?.contentWindow;
    if (!target || stopped || documentKey === null) return;
    return watchPreview(target, setStalled);
  }, [iframe, documentKey, stopped, attempt]);

  // Never restart an unresponsive document automatically. A script can hang
  // on first load, and a slow preview may recover without losing any state.
  const status = stopped ? 'stopped' as const : stalled ? 'unresponsive' as const : null;
  return {
    stopped,
    recovery: status && {
      status,
      onWait: () => setAttempt(n => n + 1),
      onStop: () => { setStopped(true); resetPreview(); },
      onReload: () => { setStopped(false); resetPreview(); },
    },
  };
}
