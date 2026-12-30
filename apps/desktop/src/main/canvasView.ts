import { MessageChannelMain, type BrowserWindow } from 'electron';
import { isDeepStrictEqual } from 'node:util';
import type { CanvasRect, CanvasViewRequest, CanvasViewResult } from '@antielement/shared';
import type { CanvasViewSnapshot } from '../preload/canvasView';

async function measure(win: BrowserWindow, request: CanvasViewRequest): Promise<CanvasViewSnapshot> {
  if (win.isDestroyed() || !win.isVisible() || win.isMinimized() || win.webContents.isDestroyed()) {
    throw new Error('No visible Vibit window. Open the requested canvas first.');
  }
  const { port1, port2 } = new MessageChannelMain();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const snapshot = await new Promise<CanvasViewSnapshot>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Active canvas did not respond. Try again after loading.')), 3000);
      port1.once('message', ({ data }) => {
        if (data?.snapshot) resolve(data.snapshot);
        else reject(new Error(data?.error || 'Active canvas is unavailable.'));
      });
      port1.start();
      win.webContents.postMessage('antielement:measure-canvas-view', request, [port2]);
    });
    if (snapshot.view.frameId !== request.frameId ||
        (request.dcId && snapshot.view.node.dcId !== request.dcId) ||
        (request.expectedUpdatedAt && snapshot.view.updatedAt !== request.expectedUpdatedAt)) {
      throw new Error('Canvas target changed. Refresh the outline and retry.');
    }
    return snapshot;
  } finally {
    clearTimeout(timer);
    port1.close();
  }
}

// Electron uses device-independent pixels. Always round inwards, and never
// submit an empty rectangle (capturePage would capture the entire window).
function captureBounds(win: BrowserWindow, rect: CanvasRect) {
  const zoom = win.webContents.getZoomFactor();
  const [maxW = 0, maxH = 0] = win.getContentSize();
  const x = Math.ceil(rect.x * zoom);
  const y = Math.ceil(rect.y * zoom);
  const width = Math.floor((rect.x + rect.width) * zoom) - x;
  const height = Math.floor((rect.y + rect.height) * zoom) - y;
  if (![x, y, width, height].every(Number.isSafeInteger) ||
      x < 0 || y < 0 || width < 1 || height < 1 || x + width > maxW || y + height > maxH) {
    throw new Error('Capture area is outside the visible canvas or too small. Zoom to the requested region.');
  }
  return { zoom, bounds: { x, y, width, height } };
}

export async function readCanvasView(win: BrowserWindow, request: CanvasViewRequest): Promise<CanvasViewResult> {
  const before = await measure(win, request);
  if (!request.screenshot) return before.view;
  const capture = before.capture;
  if (!capture) throw new Error('The requested canvas area is not visible.');
  const { bounds, zoom } = captureBounds(win, capture.bounds);
  const image = await win.webContents.capturePage(bounds);
  if (image.isEmpty()) throw new Error('The requested canvas area could not be captured.');

  // Discard the bitmap if the user changed tabs, scrolled, zoomed, opened a
  // drawer or edited the document while the compositor was taking the shot.
  const after = await measure(win, request);
  if (before.instance !== after.instance || before.view.updatedAt !== after.view.updatedAt ||
      !after.capture || !isDeepStrictEqual(capture, after.capture) ||
      !isDeepStrictEqual({ bounds, zoom }, captureBounds(win, after.capture.bounds))) {
    throw new Error('Canvas moved or changed during capture. Retry on the current view.');
  }
  const png = image.toPNG();
  const sx = capture.rect.width / (capture.bounds.width * zoom);
  const sy = capture.rect.height / (capture.bounds.height * zoom);
  const round = (n: number) => Math.round(n * 1000) / 1000;
  return {
    ...before.view,
    capture: {
      rect: {
        x: round(capture.rect.x + (bounds.x - capture.bounds.x * zoom) * sx),
        y: round(capture.rect.y + (bounds.y - capture.bounds.y * zoom) * sy),
        width: round(bounds.width * sx),
        height: round(bounds.height * sy),
      },
      clipped: capture.clipped,
      // PNG IHDR reports actual pixel dimensions including device scale.
      width: png.readUInt32BE(16),
      height: png.readUInt32BE(20),
      pngBase64: png.toString('base64'),
    },
  };
}
