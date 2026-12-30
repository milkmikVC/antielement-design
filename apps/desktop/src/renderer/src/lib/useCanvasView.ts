import { useLayoutEffect, useRef, type RefObject } from 'react';
import type { CanvasRect, CanvasViewNode, CanvasViewRequest } from '@antielement/shared';
import type { CanvasViewSnapshot } from '../../../preload/canvasView';

interface Measurement {
  node: CanvasViewNode;
  origin: CanvasRect;
  area: CanvasRect;
  zoom: number;
}

async function inspect(win: Window, request: CanvasViewRequest, timeout: number): Promise<Measurement | null> {
  const { port1, port2 } = new MessageChannel();
  let timer: number | undefined;
  try {
    return await new Promise<Measurement | null>((resolve, reject) => {
      timer = window.setTimeout(() => reject(new Error('Canvas preview is unavailable. Reload the artboard.')), timeout);
      port1.onmessage = ({ data }) => {
        if (data?.pending === true) resolve(null);
        else if (data?.error) reject(new Error(String(data.error).slice(0, 300)));
        else if (!data?.node || (request.dcId && data.node.dcId !== request.dcId)) {
          reject(new Error('Canvas component could not be identified.'));
        } else resolve(data);
      };
      const { frameId, dcId, textQuery, rect, maxDepth, screenshot } = request;
      win.postMessage({
        type: '__studio_measure_canvas',
        request: { frameId, dcId, textQuery, rect, maxDepth, screenshot, waitForFrame: !!request.expectedUpdatedAt },
      }, '*', [port2]);
    });
  } finally {
    window.clearTimeout(timer);
    port1.close();
  }
}

function intersect(a: CanvasRect, b: CanvasRect): CanvasRect | null {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
  const width = Math.min(a.x + a.width, b.x + b.width) - x;
  const height = Math.min(a.y + a.height, b.y + b.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

function captureArea(
  iframe: HTMLIFrameElement,
  { node, origin, area, zoom }: Measurement,
  requested: CanvasRect = node.rect,
): CanvasViewSnapshot['capture'] {
  if (!node.visible || !Number.isFinite(zoom) || zoom <= 0 || !origin || !area) {
    throw new Error('Target is not visible on the active canvas.');
  }
  const target = {
    x: origin.x + requested.x * zoom, y: origin.y + requested.y * zoom,
    width: requested.width * zoom, height: requested.height * zoom,
  };
  // Never allow the sandbox to choose a rectangle outside its own iframe.
  const box = iframe.getBoundingClientRect();
  const inside = intersect(origin, target);
  const visible = inside && intersect(inside, area);
  const windowBox = intersect(box, { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight });
  const bounds = visible && windowBox && intersect(windowBox, {
    ...visible, x: box.x + visible.x, y: box.y + visible.y,
  });
  if (!bounds) throw new Error('Requested region is outside the visible viewport.');
  // capturePage sees the composited UI, including floating host controls.
  // Reject overlaps, even for pointer-events:none banners or dialogs.
  for (const el of document.querySelectorAll('body *')) {
    if (el.contains(iframe) || !intersect(bounds, el.getBoundingClientRect())) continue;
    if (el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) {
      throw new Error('Desktop controls cover the requested area. Close the overlay or move the artboard.');
    }
  }
  return {
    bounds,
    clipped: target.width - bounds.width > 0.05 || target.height - bounds.height > 0.05,
    rect: {
      x: (bounds.x - box.x - origin.x) / zoom, y: (bounds.y - box.y - origin.y) / zoom,
      width: bounds.width / zoom, height: bounds.height / zoom,
    },
  };
}

let instanceId = 0;

interface CommittedView {
  instance: number;
  updatedAt: string | undefined;
  isReady: (paint?: boolean) => boolean;
}

/** The write response can arrive before the WS read, React commit or sandbox ACK. */
export async function inspectCommittedCanvas(
  iframe: RefObject<HTMLIFrameElement | null>,
  current: () => CommittedView | null,
  request: CanvasViewRequest,
): Promise<CanvasViewSnapshot> {
  const expected = request.expectedUpdatedAt;
  const deadline = performance.now() + 1000;
  while (true) {
    const committed = current();
    if (!committed) throw new Error('Active canvas changed during inspection.');
    const { updatedAt, instance, isReady } = committed;
    if (expected && updatedAt && updatedAt !== expected && !(Date.parse(updatedAt) < Date.parse(expected))) {
      throw new Error('Active canvas revision is different. Refresh the outline and retry.');
    }
    const el = iframe.current;
    if (updatedAt && (!expected || updatedAt === expected) && el?.contentWindow &&
        isReady(Boolean(expected && request.screenshot))) {
      if (!el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) {
        throw new Error('The active canvas is not visible.');
      }
      const result = await inspect(el.contentWindow, request, expected ? deadline - performance.now() : 1800);
      if (committed !== current() || el !== iframe.current || !el.isConnected || !isReady()) {
        throw new Error('Active canvas changed during inspection. Retry on the current view.');
      }
      if (result) return {
        view: { updatedAt, frameId: request.frameId, node: result.node },
        instance,
        capture: request.screenshot ? captureArea(el, result, request.rect) : undefined,
      };
    }
    if (!expected || performance.now() + 25 > deadline) {
      throw new Error('Active canvas is not ready. Wait for the latest saved version to load.');
    }
    await new Promise(resolve => window.setTimeout(resolve, 25));
  }
}

export function useCanvasView(
  iframe: RefObject<HTMLIFrameElement | null>,
  artifactKey: string,
  updatedAt: string | undefined,
  sourceKey: number,
  isReady: CommittedView['isReady'],
) {
  const latest = useRef<CommittedView | null>(null);
  useLayoutEffect(() => {
    latest.current = { instance: ++instanceId, updatedAt, isReady };
  }, [isReady, sourceKey, updatedAt]);

  useLayoutEffect(() => {
    let active = true;
    const unsubscribe = window.antielement?.onCanvasView?.(async request => {
      if (artifactKey !== request.projectId + '/' + request.artifactId) {
        throw new Error('Requested project and artifact are not the active canvas. Open the target tab first.');
      }
      return inspectCommittedCanvas(iframe, () => active ? latest.current : null, request);
    });
    return () => { active = false; unsubscribe?.(); };
  }, [artifactKey, iframe]);
}
