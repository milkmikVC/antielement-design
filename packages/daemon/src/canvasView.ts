import { randomUUID } from 'node:crypto';
import {
  StoreError, type CanvasViewRequest, type CanvasViewResult, type DaemonWsEvent,
} from '@antielement/shared';

function parseViewRequest(input: Record<string, unknown>): CanvasViewRequest {
  const { projectId, artifactId, frameId, dcId, textQuery, maxDepth = 1, screenshot = false, expectedUpdatedAt, rect } = input;
  if (typeof projectId !== 'string' || !projectId.trim() ||
      typeof artifactId !== 'string' || !artifactId.trim() ||
      typeof frameId !== 'string' || !frameId.trim() ||
      (dcId !== undefined && (typeof dcId !== 'string' || !dcId.trim())) ||
      (textQuery !== undefined && (typeof textQuery !== 'string' || !textQuery.trim() || textQuery.length > 256 || !!dcId)) ||
      typeof screenshot !== 'boolean' || typeof maxDepth !== 'number' ||
      !Number.isInteger(maxDepth) || maxDepth < 0 || maxDepth > 3 ||
      (expectedUpdatedAt !== undefined && typeof expectedUpdatedAt !== 'string')) {
    throw new StoreError(400, 'Invalid canvas view target or depth.');
  }
  const request: CanvasViewRequest = { projectId, artifactId, frameId, dcId, textQuery, screenshot, maxDepth, expectedUpdatedAt };
  if (rect !== undefined) {
    if (dcId || textQuery || !screenshot || !rect || typeof rect !== 'object') {
      throw new StoreError(400, 'Use rect for a frame screenshot without dcId or textQuery.');
    }
    const { x, y, width, height } = rect as Record<string, unknown>;
    if (typeof x !== 'number' || typeof y !== 'number' || typeof width !== 'number' || typeof height !== 'number' ||
        ![x, y, width, height].every(Number.isFinite) || x < 0 || y < 0 || width <= 0 || height <= 0) {
      throw new StoreError(400, 'Invalid frame-relative capture rectangle.');
    }
    request.rect = { x, y, width, height };
  }
  return request;
}

// Requests follow the existing open-artifact channel, including when the desktop
// reuses a standalone daemon. A reply goes only to the original HTTP caller.
export function createCanvasViewReader(broadcast: (event: DaemonWsEvent) => void) {
  const pending = new Map<string, (value: Record<string, unknown>) => void>();
  return {
    async read(body: Record<string, unknown>, connected: boolean): Promise<CanvasViewResult> {
      const request = parseViewRequest(body);
      if (!connected) throw new StoreError(409, 'Open the design in the vibit desktop before inspecting the live canvas.');
      const requestId = randomUUID();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await new Promise<CanvasViewResult>((resolve, reject) => {
          timer = setTimeout(() => reject(new StoreError(409, 'No response from vibit. Check the active design and desktop version.')), 6500);
          pending.set(requestId, reply => {
            const result = reply.result as CanvasViewResult | undefined;
            if (typeof reply.error === 'string') {
              reject(new StoreError(409, reply.error));
            } else if (!result?.node || result.frameId !== request.frameId || !result.updatedAt ||
                Boolean(result.capture) !== request.screenshot ||
                (request.expectedUpdatedAt && request.expectedUpdatedAt !== result.updatedAt)) {
              reject(new StoreError(409, 'The canvas changed. Inspect the current view again.'));
            } else {
              resolve(result);
            }
          });
          broadcast({ type: 'studio.readCanvasView', requestId, request });
        });
      } finally {
        clearTimeout(timer);
        pending.delete(requestId);
      }
    },
    reply(requestId: string, body: Record<string, unknown>) {
      const finish = pending.get(requestId);
      if (!finish) throw new StoreError(404, 'No pending canvas view request.');
      finish(body);
    },
  };
}
