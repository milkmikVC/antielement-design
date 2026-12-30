/** Sandbox inspection is read-only. Logical rectangles use the frame's own coordinates. */
export interface CanvasRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CanvasViewRequest {
  projectId: string;
  artifactId: string;
  frameId: string;
  dcId?: string;
  /** Unique rendered text or input placeholder within the requested frame. */
  textQuery?: string;
  screenshot?: boolean;
  /** Optional subregion in frame coordinates. */
  rect?: CanvasRect;
  maxDepth?: number;
  expectedUpdatedAt?: string;
}

export interface CanvasViewNode {
  tag: string;
  dcId?: string;
  ancestorDcId?: string;
  text?: string;
  placeholder?: string;
  rect: CanvasRect;
  styles: Record<string, string>;
  childCount: number;
  children?: CanvasViewNode[];
  truncated?: boolean;
  visible: boolean;
}

export interface CanvasViewResult {
  updatedAt: string;
  frameId: string;
  node: CanvasViewNode;
  /** Actual capture in logical frame coordinates, plus dimensions in pixels. */
  capture?: { rect: CanvasRect; clipped: boolean; width: number; height: number; pngBase64: string };
}
