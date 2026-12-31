const PROBE = '__studio_preview_ping';

// Executed only in the interactive sandbox. Reply on the supplied port so that
// an old document can never mark its replacement responsive.
export const PREVIEW_PROBE_RUNTIME = `
window.addEventListener('message', function(event) {
  if (event.source === window.parent && event.data === '${PROBE}' && event.ports[0]) {
    event.ports[0].postMessage(true);
    event.ports[0].close();
  }
});
`;

// Run in the workbench, including before iframe.onload (startup scripts can
// stall too). Count unanswered probes, not elapsed time across sleep or hide.
export function watchPreview(target: Window, onStall: (stalled: boolean) => void) {
  let pending: MessagePort | null = null;
  let missed = 0;
  let stalled = false;
  function report(next: boolean) {
    if (next === stalled) return;
    stalled = next;
    onStall(next);
  }
  function reset() {
    pending?.close();
    pending = null;
    missed = 0;
  }
  function probe() {
    if (document.hidden) return;
    if (pending) {
      pending.close();
      if (++missed === 3) report(true);
    }
    const { port1, port2 } = new MessageChannel();
    pending = port1;
    port1.onmessage = () => {
      if (pending !== port1) return;
      report(false);
      reset();
    };
    target.postMessage(PROBE, '*', [port2]);
  }
  const timer = window.setInterval(probe, 1500);
  document.addEventListener('visibilitychange', reset);
  return () => {
    window.clearInterval(timer);
    document.removeEventListener('visibilitychange', reset);
    reset();
  };
}
