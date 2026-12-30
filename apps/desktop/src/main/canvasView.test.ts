import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import type { BrowserWindow } from 'electron';
import type { CanvasViewSnapshot } from '../preload/canvasView';
import { readCanvasView } from './canvasView';

vi.mock('electron', () => ({
  MessageChannelMain: class {
    port1 = Object.assign(new EventEmitter(), { start() {}, close() {} });
    port2 = { postMessage: (data: unknown) => this.port1.emit('message', { data }) };
  },
}));

const request = { projectId: 'p', artifactId: 'a', frameId: 'f', screenshot: true };

function setup() {
  const rect = { x: 0, y: 0, width: 160, height: 80 };
  const snapshot: CanvasViewSnapshot = {
    instance: 11,
    view: {
      updatedAt: 'v1', frameId: 'f',
      node: { tag: 'section', childCount: 0, visible: true, styles: {}, rect },
    },
    capture: { bounds: { x: 10.4, y: 20.25, width: 80.9, height: 40.5 }, rect, clipped: true },
  };
  const png = Buffer.alloc(24);
  png.writeUInt32BE(202, 16);
  png.writeUInt32BE(98, 20);
  const capturePage = vi.fn(async () => ({ isEmpty: () => false, toPNG: () => png }));
  const win = {
    isDestroyed: () => false, isVisible: () => true, isMinimized: () => false,
    getContentSize: () => [1024, 768],
    webContents: {
      isDestroyed: () => false, getZoomFactor: () => 1.25, capturePage,
      postMessage: vi.fn((_channel: string, _request: unknown, ports: MessagePort[]) => {
        ports[0]!.postMessage({ snapshot: structuredClone(snapshot) });
      }),
    },
  } as unknown as BrowserWindow;
  return { win, snapshot, capturePage, png };
}

describe('active canvas capture', () => {
  it('reads the target without capturing when screenshots are not requested', async () => {
    const { win, snapshot, capturePage } = setup();
    expect(await readCanvasView(win, { ...request, screenshot: false })).toEqual(snapshot.view);
    expect(capturePage).not.toHaveBeenCalled();
  });

  it('captures only the inward-rounded rectangle at window zoom, reporting actual PNG dimensions', async () => {
    const { win, capturePage, png } = setup();
    const result = await readCanvasView(win, request);
    expect(capturePage).toHaveBeenCalledExactlyOnceWith({ x: 13, y: 26, width: 101, height: 49 });
    expect(result.capture).toMatchObject({ clipped: true, width: 202, height: 98, pngBase64: png.toString('base64') });
    expect(win.webContents.postMessage).toHaveBeenCalledTimes(2);
  });

  it('never passes an empty, non-finite, out-of-window or wrong-target request to capturePage', async () => {
    const { win, snapshot, capturePage } = setup();
    await expect(readCanvasView(win, { ...request, expectedUpdatedAt: 'stale' })).rejects.toThrow(/changed/);
    await expect(readCanvasView(win, { ...request, frameId: 'wrong' })).rejects.toThrow(/changed/);
    for (const width of [0, 0.1, Number.NaN, Infinity, 2000]) {
      snapshot.capture!.bounds.width = width;
      await expect(readCanvasView(win, request)).rejects.toThrow(/outside/);
    }
    expect(capturePage).not.toHaveBeenCalled();
  });

  it('discards a capture when the tab, document or layout changed while waiting', async () => {
    for (const key of ['instance', 'updatedAt', 'bounds']) {
      const { win, snapshot, capturePage, png } = setup();
      capturePage.mockImplementation(async () => {
        if (key === 'instance') snapshot.instance++;
        if (key === 'updatedAt') snapshot.view.updatedAt = 'v2';
        if (key === 'bounds') snapshot.capture!.bounds.x++;
        return { isEmpty: () => false, toPNG: () => png };
      });
      await expect(readCanvasView(win, request)).rejects.toThrow(/changed during capture/);
    }
  });
});
