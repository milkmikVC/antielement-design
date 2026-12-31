import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PREVIEW_PROBE_RUNTIME, watchPreview } from './previewHealth';
import { buildFullWindowHtml, injectSingleCanvasRuntime } from './singleCanvasRuntime';

describe('preview responsiveness', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
    vi.stubGlobal('MessageChannel', class {
      port1 = { onmessage: () => {}, close() {} };
      port2 = { postMessage: () => this.port1.onmessage(), close() {} };
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function setup() {
    const reports = vi.fn();
    const parent = {};
    let receive: (event: unknown) => void;
    new Function('window', PREVIEW_PROBE_RUNTIME)({
      parent,
      addEventListener: (_: string, handler: typeof receive) => { receive = handler; },
    });
    let reply: (source?: object) => void;
    const postMessage = vi.fn((data, _origin, ports) => {
      reply = (source = parent) => receive({ source, data, ports });
    });
    const dispose = watchPreview({ postMessage } as unknown as Window, reports);
    return { reports, dispose, postMessage, reply: () => reply };
  }

  it('warns only after sustained silence, then dismisses on a fresh reply', () => {
    const { reports, dispose, reply } = setup();
    vi.advanceTimersByTime(1500);
    const oldReply = reply();
    oldReply();
    vi.advanceTimersByTime(4500);
    expect(reports).not.toHaveBeenCalled();
    vi.advanceTimersByTime(6000);
    expect(reports.mock.calls).toEqual([[true]]);
    oldReply();
    reply()({}); // A sibling cannot answer for this document.
    expect(reports).toHaveBeenCalledTimes(1);
    reply()();
    expect(reports.mock.calls).toEqual([[true], [false]]);
    dispose();
  });

  it('ignores hidden time and discards outstanding replies on replacement', () => {
    const { reports, dispose, postMessage, reply } = setup();
    vi.advanceTimersByTime(4500);
    Object.assign(document, { hidden: true });
    document.dispatchEvent(new Event('visibilitychange'));
    vi.advanceTimersByTime(60000);
    expect(postMessage).toHaveBeenCalledTimes(3);
    Object.assign(document, { hidden: false });
    document.dispatchEvent(new Event('visibilitychange'));
    vi.advanceTimersByTime(4500);
    expect(reports).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1500);
    dispose();
    reply()();
    expect(reports.mock.calls).toEqual([[true]]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('only instruments interactive documents, including scripts that run before load', () => {
    const html = '<html><head><script>start()</script></head><body></body></html>';
    for (const page of [injectSingleCanvasRuntime(html), buildFullWindowHtml(html, null)]) {
      expect(page).toContain(PREVIEW_PROBE_RUNTIME);
      expect(page.indexOf(PREVIEW_PROBE_RUNTIME)).toBeLessThan(page.indexOf('start()'));
    }
    for (const motionContext of ['static-output', 'standalone'] as const) {
      expect(buildFullWindowHtml(html, null, '', { motionContext })).not.toContain(PREVIEW_PROBE_RUNTIME);
    }
  });
});
