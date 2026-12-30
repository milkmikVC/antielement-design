import {
  CANVAS_MAX_CHANGES,
  CANVAS_MAX_GROUP_ID,
  extractEditModeDefaults,
  extractStyleOverridesFromHtml,
  StoreError,
  type ArtifactDetail,
  type ArtifactLocks,
  type ArtifactOutlineNode,
  type ArtifactOutlineResponse,
  type CanvasEdit,
  type CanvasEditOptions,
  type CanvasOutlineOptions,
  type PatchArtifactSourceInput,
} from '@antielement/shared';
import { INLINE_ASSET, includeSource } from './canvasSource.js';
import { parseHtmlFragment, type HtmlElementNode } from '../lockGuard.js';

// A live read must be able to distinguish two saves in the same millisecond.
export function nextCanvasRevision(previous?: string): string {
  const now = Date.now();
  const prev = previous ? Date.parse(previous) : NaN;
  return new Date(now <= prev ? prev + 1 : now).toISOString();
}

export function canvasEdit(baseUpdatedAt: string, { editGroupId }: CanvasEditOptions): CanvasEdit {
  if (editGroupId === undefined) return { baseUpdatedAt };
  if (typeof editGroupId !== 'string' || !editGroupId.trim() || editGroupId.length > CANVAS_MAX_GROUP_ID) {
    throw new StoreError(400, 'Invalid canvas editGroupId.');
  }
  return { baseUpdatedAt, editGroupId: editGroupId.trim() };
}

/** Keep raw outline callers compatible; the agent normally requests a compact snapshot. */
export async function describeCanvas(
  result: ArtifactOutlineResponse,
  detail: ArtifactDetail,
  options: CanvasOutlineOptions,
): Promise<ArtifactOutlineResponse> {
  const { html, meta } = detail;
  result.updatedAt = meta.updatedAt;
  await includeSource(result, html, options);
  if (!options.compact) return result;

  const limit = <T>(items: T[], chars: number): T[] => {
    const selected = [];
    for (const item of items) {
      chars -= JSON.stringify(item).length;
      if (chars < 0) {
        result.outlineTruncated = true;
        break;
      }
      selected.push(item);
    }
    return selected;
  };
  result.refs = limit(meta.refs ?? [], 2400);
  result.locks = detail.locks;
  result.vendorLibs = detail.vendorLibs;
  result.styleOverrides = limit(detail.styleOverrides ?? [], 3200);
  result.comments = limit(detail.comments.filter(c => c.status === 'open').map(c => {
    const body = c.body.replace(INLINE_ASSET, '[inline asset]').slice(0, 240);
    if (body !== c.body) result.outlineTruncated = true;
    const { id, artifactId, anchor, status, createdAt, updatedAt } = c;
    return { id, artifactId, anchor, status, createdAt, updatedAt, body };
  }), 2800);
  if (JSON.stringify(detail.tweakState ?? null).length <= 3200) {
    result.tweakState = detail.tweakState;
  } else {
    result.outlineTruncated = true;
  }
  // Omit duplicate markup, bound large targets, and tell the agent when a snippet is not complete.
  if (result.element) {
    const el = result.element;
    delete el.innerHtml;
    const text = el.outerHtml.replace(INLINE_ASSET, '[inline asset]').slice(0, 4000);
    if (text !== el.outerHtml) el.truncated = true;
    el.outerHtml = text;
  }
  let remaining = 80;
  function trimNodes(nodes: ArtifactOutlineNode[]): ArtifactOutlineNode[] {
    const kept = [];
    for (const node of nodes) {
      if (remaining <= 0) {
        result.outlineTruncated = true;
        break;
      }
      remaining--;
      if (node.children) node.children = trimNodes(node.children);
      kept.push(node);
    }
    return kept;
  }
  for (const frame of result.frames) frame.nodes = trimNodes(frame.nodes);
  return result;
}

function protectedCode(html: string): string[] {
  const blocks: string[] = [];
  function visit(node: HtmlElementNode) {
    if (node.tag === 'script' || node.tag === 'style') {
      blocks.push(html.slice(node.startOffset, node.endOffset));
      return;
    }
    for (const child of node.children) if (child.kind === 'element') visit(child);
  }
  visit(parseHtmlFragment(html));
  return blocks;
}

function verifySourceEdit(before: string, after: string, locks: ArtifactLocks): void {
  if (!after.trim()) throw new StoreError(400, 'Cannot empty a canvas with a source patch.');
  // Scripts and styles can affect locked siblings even if their source markup remains intact.
  if ((locks.frames.length || locks.elements.length) &&
      JSON.stringify(protectedCode(before)) !== JSON.stringify(protectedCode(after))) {
    throw new StoreError(423, 'Cannot edit shared scripts or styles while frames or elements are locked.');
  }
  if (JSON.stringify(extractStyleOverridesFromHtml(before)) !== JSON.stringify(extractStyleOverridesFromHtml(after))) {
    throw new StoreError(423, 'Source edits cannot replace manual style overrides.');
  }
  let changed: boolean;
  try {
    changed = JSON.stringify(extractEditModeDefaults(before)) !== JSON.stringify(extractEditModeDefaults(after));
  } catch {
    throw new StoreError(400, 'Invalid EDITMODE block in canvas source.');
  }
  if (changed) throw new StoreError(400, 'Use patch_artifact_editmode to change EDITMODE values.');
}

export function applyCanvasSourceChanges(
  html: string, locks: ArtifactLocks, changes: PatchArtifactSourceInput['changes'],
): string {
  if (!Array.isArray(changes) || !changes.length || changes.length > CANVAS_MAX_CHANGES) {
    throw new StoreError(400, `Expected 1 to ${CANVAS_MAX_CHANGES} source changes.`);
  }
  const edits = changes.map((change, index) => {
    if (!change || typeof change.before !== 'string' || !change.before.trim() ||
        typeof change.after !== 'string' || change.before === change.after) {
      throw new StoreError(400, `Invalid source change ${index + 1}.`);
    }
    const { before, after } = change;
    const start = html.indexOf(before);
    if (start < 0 || html.indexOf(before, start + 1) >= 0) {
      throw new StoreError(409, `Source change ${index + 1} ${start < 0 ? 'did not match' : 'is ambiguous'}. Search again and supply unique surrounding text.`, 'SOURCE_MISMATCH');
    }
    return { start, end: start + before.length, after };
  }).sort((a, b) => a.start - b.start);

  let cursor = 0;
  let patched = '';
  for (const edit of edits) {
    if (edit.start < cursor) throw new StoreError(409, 'Source changes overlap.', 'SOURCE_MISMATCH');
    patched += html.slice(cursor, edit.start) + edit.after;
    cursor = edit.end;
  }
  patched += html.slice(cursor);
  verifySourceEdit(html, patched, locks);
  return patched;
}
