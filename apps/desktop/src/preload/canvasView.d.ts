import type { CanvasRect, CanvasViewRequest, CanvasViewResult } from '@antielement/shared';

/** Internal measurements stay on the trusted desktop side of the bridge. */
export interface CanvasViewSnapshot {
  view: Omit<CanvasViewResult, 'capture'>;
  instance: number;
  capture?: {
    /** CSS pixels relative to the top-level web contents. */
    bounds: CanvasRect;
    /** Same area in artboard coordinates. */
    rect: CanvasRect;
    clipped: boolean;
  };
}

export type CanvasViewHandler = (request: CanvasViewRequest) => Promise<CanvasViewSnapshot>;
