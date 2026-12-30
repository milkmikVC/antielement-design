import type { CanvasEditOptions } from './canvasEditing.js';
import type { ArtifactMeta } from './types.js';

export interface CanvasElementChange {
  dcId: string;
  /** Only plain text leaves can be replaced. */
  text?: string;
  /** CSS property names in kebab-case, with inline values. */
  style?: Record<string, string>;
  /** Insert a copy immediately after this element and apply edits to the copy. */
  duplicateAs?: string;
}

export interface PatchArtifactElementsInput extends CanvasEditOptions {
  expectedUpdatedAt: string;
  frameId: string;
  changes: CanvasElementChange[];
}

export interface PatchArtifactElementsResult {
  meta: ArtifactMeta;
  frameId: string;
  changedCount: number;
  duplicates: {
    dcId: string;
    duplicateAs: string;
    /** Original → copied data-dc-id and HTML id values. */
    dcIds: Record<string, string>;
    ids: Record<string, string>;
  }[];
}
