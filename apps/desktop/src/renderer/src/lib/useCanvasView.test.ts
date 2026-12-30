import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { inspectCommittedCanvas } from './useCanvasView';
import { CANVAS_VIEW_RUNTIME } from './canvasViewRuntime';

const old = '2026-12-29T01:00:00.000Z';
const saved = '2026-12-29T01:00:00.001Z';
const newer = '2026-12-29T01:00:00.002Z';
const request = { projectId: 'p', artifactId: 'a', frameId: 'f', dcId: 'message', expectedUpdatedAt: saved };
const reply = { node: { dcId: 'message', text: 'new' } };

function setup() {
  const measure = vi.fn<() => unknown>(() => reply);
  const contentWindow = {
    postMessage: (_message: unknown, _origin: string, ports: MessagePort[]) => ports[0]!.postMessage(measure()),
  };
  const iframe = { current: { contentWindow, isConnected: true, checkVisibility: () => true } as unknown as HTMLIFrameElement };
  const view = { instance: 1, updatedAt: saved, isReady: (_paint?: boolean) => true };
  return { iframe, view, measure };
}

describe('inspection immediately after a canvas write', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('MessageChannel', class {
      port1 = { onmessage: (_event: unknown) => {}, close() {} };
      port2 = { postMessage: (data: unknown) => this.port1.onmessage({ data }) };
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('reads the committed state immediately when ready; never waits for an unversioned read', async () => {
    const { iframe, view, measure } = setup();
    const result = await inspectCommittedCanvas(iframe, () => view, request);
    expect(result.view.updatedAt).toBe(saved);
    view.isReady = () => false;
    await expect(inspectCommittedCanvas(iframe, () => view, { ...request, expectedUpdatedAt: undefined }))
      .rejects.toThrow(/not ready/);
    expect(measure).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('waits for the new React commit and sandbox ACK without ever reading the old document', async () => {
    const { iframe, view, measure } = setup();
    let current = { ...view, updatedAt: old };
    const read = inspectCommittedCanvas(iframe, () => current, request);
    await vi.advanceTimersByTimeAsync(50);
    current = { ...view, instance: 2, isReady: () => false };
    await vi.advanceTimersByTimeAsync(100);
    expect(measure).not.toHaveBeenCalled();
    current.isReady = () => true;
    await vi.advanceTimersByTimeAsync(25);
    expect(await read).toMatchObject({ instance: 2, view: { updatedAt: saved, node: reply.node } });
    expect(measure).toHaveBeenCalledTimes(1);
  });

  it('gates screenshots on paint and the actual loading skeleton, without retrying an occlusion', async () => {
    const { iframe, view, measure } = setup();
    const skeleton = { opacity: '0.25' };
    const body = { dataset: { loaded: '1' }, querySelector: () => skeleton };
    const runtime = new Function('worldEl', 'getComputedStyle', 'request',
      CANVAS_VIEW_RUNTIME + '\nreturn measureCanvasView(request);');
    measure.mockImplementationOnce(() => runtime(
      { querySelectorAll: () => [Object.assign(body, { getAttribute: () => request.frameId })] },
      () => skeleton, { ...request, waitForFrame: true },
    )).mockReturnValue({ error: 'Embedded document overlaps region.' });
    view.isReady = paint => !paint;
    const read = inspectCommittedCanvas(iframe, () => view, { ...request, screenshot: true });
    await vi.advanceTimersByTimeAsync(25);
    expect(measure).not.toHaveBeenCalled();
    view.isReady = () => true;
    const failed = expect(read).rejects.toThrow(/Embedded document/);
    await vi.advanceTimersByTimeAsync(50);
    await failed;
    expect(measure).toHaveBeenCalledTimes(2);
  });

  it('rejects an overtaken revision and a closed tab, and caps the wait at one second', async () => {
    const { iframe, view, measure } = setup();
    for (const next of [{ ...view, updatedAt: newer }, null, { ...view, updatedAt: old }]) {
      let current: typeof view | null = { ...view, updatedAt: old };
      const read = inspectCommittedCanvas(iframe, () => current, request);
      current = next;
      const failed = expect(read).rejects.toThrow(!next ? /changed/ : next.updatedAt === newer ? /revision/ : /not ready/);
      await vi.advanceTimersByTimeAsync(next?.updatedAt === old ? 1000 : 25);
      await failed;
    }
    expect(measure).not.toHaveBeenCalled();
  });
});
