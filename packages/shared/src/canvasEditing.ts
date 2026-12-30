import type {
  ArtifactLocks, ArtifactMeta, ArtifactRef, ArtifactTweakState, CommentItem,
  StyleOverrideRule, VendorLibStatus,
} from './types.js';

export const CANVAS_MAX_SOURCE_QUERY = 512;
export const CANVAS_MAX_SOURCE_WINDOW = 12_000;
export const CANVAS_MAX_CONTEXT_LINES = 8;
export const CANVAS_MAX_RESULTS = 32;
export const CANVAS_MAX_OWNER = 256;
export const CANVAS_SOURCE_KINDS = ['template', 'style', 'script'] as const;
export type CanvasSourceKind = typeof CANVAS_SOURCE_KINDS[number];
export const CANVAS_MAX_CHANGES = 32;
export const CANVAS_MAX_GROUP_ID = 128;

/** The daemon reports the revision it actually edited, including for legacy callers. */
export interface CanvasEdit {
  baseUpdatedAt: string;
  editGroupId?: string;
}

export interface CanvasEditOptions {
  expectedUpdatedAt?: string;
  editGroupId?: string;
}

export interface CanvasOutlineOptions {
  frameId?: string;
  dcId?: string;
  query?: string;
  maxDepth?: number;
  compact?: boolean;
  /** Search includes scripts and styles, independent of the structural frame filter. */
  sourceQuery?: string;
  /** UTF-16 offset within the saved HTML. */
  sourceOffset?: number;
  sourceLimit?: number;
  /** Inclusive, 1-based line range. */
  startLine?: number;
  endLine?: number;
  contextLines?: number;
  caseSensitive?: boolean;
  maxResults?: number;
  regex?: boolean;
  owner?: string;
  include?: CanvasSourceKind[];
}

export interface CanvasSourceExcerpt {
  /** Match or block range, UTF-16, zero-based, end exclusive. */
  offset: number;
  endOffset: number;
  /** Match or block start, 1-based. */
  line: number;
  column: number;
  /** Displayed context, inclusive, 1-based. */
  startLine: number;
  endLine: number;
  text: string;
  truncated?: boolean;
  kind?: CanvasSourceKind;
  owner?: string;
}

export interface CanvasOutlineContext {
  updatedAt?: string;
  refs?: ArtifactRef[];
  locks?: ArtifactLocks;
  comments?: CommentItem[];
  styleOverrides?: StyleOverrideRule[];
  tweakState?: ArtifactTweakState | null;
  vendorLibs?: VendorLibStatus[];
  /** Offset of the match, with surrounding text for disambiguation. */
  sourceMatches?: CanvasSourceExcerpt[];
  sourceSlice?: CanvasSourceExcerpt & { totalChars: number };
  sourceBlocks?: (CanvasSourceExcerpt & { kind: CanvasSourceKind })[];
  totalLines?: number;
  /** Pass back as sourceOffset with the same filters to resume. */
  nextOffset?: number;
  sourceTruncated?: boolean;
  outlineTruncated?: boolean;
}

export interface PatchArtifactSourceInput extends CanvasEditOptions {
  expectedUpdatedAt: string;
  /** Exact, unique and disjoint matches against a single revision. */
  changes: { before: string; after: string }[];
}

export interface PatchArtifactSourceResult {
  meta: ArtifactMeta;
  changedCount: number;
}
