import {
  CANVAS_MAX_CONTEXT_LINES, CANVAS_MAX_OWNER, CANVAS_MAX_RESULTS, CANVAS_MAX_SOURCE_QUERY,
  CANVAS_MAX_SOURCE_WINDOW, CANVAS_SOURCE_KINDS, StoreError,
  type CanvasOutlineContext, type CanvasOutlineOptions, type CanvasSourceExcerpt, type CanvasSourceKind,
} from '@antielement/shared';
import { parseHtmlFragment, type HtmlElementNode } from '../lockGuard.js';
import { searchSource, type SearchRange } from './canvasSourceSearch.js';

export const INLINE_ASSET = /data:[^\s"'<>,]{0,120};base64,[\w+/=]+/gi;

function validate(options: CanvasOutlineOptions, length: number) {
  const integer = (name: string, value: number | undefined, min: number, max = Number.MAX_SAFE_INTEGER) => {
    if (value !== undefined && (!Number.isSafeInteger(value) || value < min || value > max)) {
      throw new StoreError(400, 'Invalid ' + name + '.');
    }
  };
  integer('sourceOffset', options.sourceOffset, 0, length);
  integer('sourceLimit', options.sourceLimit, 1, CANVAS_MAX_SOURCE_WINDOW);
  integer('startLine', options.startLine, 1);
  integer('endLine', options.endLine, options.startLine ?? 1);
  integer('contextLines', options.contextLines, 0, CANVAS_MAX_CONTEXT_LINES);
  integer('maxResults', options.maxResults, 1, CANVAS_MAX_RESULTS);
  const { sourceQuery, owner, include } = options;
  if (sourceQuery !== undefined && (!sourceQuery || sourceQuery.length > CANVAS_MAX_SOURCE_QUERY)) {
    throw new StoreError(400, 'Invalid sourceQuery length.');
  }
  if (options.regex && !sourceQuery) throw new StoreError(400, 'Regex search requires sourceQuery.');
  if (owner !== undefined && (!owner.trim() || owner.length > CANVAS_MAX_OWNER)) {
    throw new StoreError(400, 'Invalid source owner.');
  }
  if (include && (!include.length || include.length > CANVAS_SOURCE_KINDS.length ||
      include.some(type => !CANVAS_SOURCE_KINDS.includes(type)))) {
    throw new StoreError(400, 'include accepts template, style and script.');
  }
}

/** All coordinates are measured before elision. CRLF counts as one line break. */
function indexLines(html: string) {
  const starts = [0];
  const ends: number[] = [];
  for (const match of html.matchAll(/\r\n|[\r\n]/g)) {
    ends.push(match.index);
    starts.push(match.index + match[0].length);
  }
  ends.push(html.length);
  function lineAt(offset: number) {
    let left = 0;
    let right = starts.length;
    while (left + 1 < right) {
      const mid = (left + right) >>> 1;
      if (starts[mid]! <= offset) left = mid;
      else right = mid;
    }
    return left + 1;
  }
  return { starts, ends, lineAt };
}

interface Block extends SearchRange {
  kind: CanvasSourceKind;
  owner?: string;
}

function componentBlocks(html: string, { owner, include }: CanvasOutlineOptions, scope: SearchRange): Block[] {
  const kinds = new Set<string>(include ?? CANVAS_SOURCE_KINDS);
  const blocks: Block[] = [];
  function visit(node: HtmlElementNode) {
    if (kinds.has(node.tag)) {
      const id = node.attrs[node.tag === 'template' ? 'data-dc-id' : 'data-ae-owner'];
      const start = Math.max(scope.start, node.startOffset);
      const end = Math.min(scope.end, node.endOffset);
      if ((!owner || id === owner) && start < end) {
        blocks.push({ kind: node.tag as CanvasSourceKind, owner: id && id.length <= CANVAS_MAX_OWNER ? id : undefined, start, end });
        // Nested content already appears in the selected outer block.
        return;
      }
    }
    for (const child of node.children) if (child.kind === 'element') visit(child);
  }
  visit(parseHtmlFragment(html));
  return blocks;
}

/** Do not search within an asset or let a match span two disconnected blocks. */
function searchableRanges(scopes: SearchRange[], assets: SearchRange[]) {
  const ranges: (SearchRange & { scope: number })[] = [];
  let index = 0;
  for (const [scope, { start, end }] of scopes.entries()) {
    let cursor = start;
    while (index < assets.length && assets[index]!.end <= start) index++;
    while (index < assets.length && assets[index]!.start < end) {
      const asset = assets[index++]!;
      if (cursor < asset.start) ranges.push({ scope, start: cursor, end: asset.start });
      cursor = asset.end;
    }
    if (cursor < end) ranges.push({ scope, start: cursor, end });
  }
  return ranges;
}

export async function includeSource(
  result: CanvasOutlineContext, html: string, options: CanvasOutlineOptions,
): Promise<void> {
  const { sourceQuery, sourceOffset, sourceLimit, startLine, endLine, contextLines, maxResults = 8 } = options;
  const scoped = options.owner !== undefined || options.include !== undefined;
  const byLine = startLine !== undefined || endLine !== undefined;
  validate(options, html.length);
  if (!scoped && !byLine && !options.regex && sourceQuery === undefined &&
      sourceOffset === undefined && sourceLimit === undefined) return;
  const { starts, ends, lineAt } = indexLines(html);
  result.totalLines = starts.length;
  if (startLine && startLine > starts.length) throw new StoreError(400, 'startLine is beyond the document.');
  const scope = { start: starts[(startLine ?? 1) - 1]!, end: ends[(endLine ?? ends.length) - 1] ?? html.length };
  const offset = Math.max(scope.start, sourceOffset ?? 0);
  const assets = [...html.matchAll(INLINE_ASSET)].map(m => ({ start: m.index, end: m.index + m[0].length }));
  const blocks = scoped ? componentBlocks(html, options, scope) : [];
  let budget = sourceLimit ?? (byLine || scoped || sourceQuery ? CANVAS_MAX_SOURCE_WINDOW : 4000);

  function more(at: number) {
    result.sourceTruncated = true;
    result.nextOffset = at;
  }

  function excerpt(
    from: number, to: number, match?: SearchRange, block?: Block, clipped = false,
  ): CanvasSourceExcerpt {
    // A 500 KB embedded image costs one marker. Continue on the same source line.
    let cursor = from;
    let text = '';
    for (const asset of assets) {
      if (asset.start >= to || asset.start - cursor >= budget - text.length) break;
      if (asset.end <= cursor) continue;
      const start = Math.max(cursor, asset.start);
      text += html.slice(cursor, start);
      cursor = Math.min(asset.end, to);
      // A partial marker must not grow a tiny context and push its match out of view.
      text += '[inline asset]'.length <= Math.min(cursor - start, budget - text.length) ? '[inline asset]' : '…';
      clipped = true;
    }
    const end = Math.min(to, cursor + budget - text.length);
    text += html.slice(cursor, end);
    budget -= text.length;
    const start = match?.start ?? from;
    const line = lineAt(start);
    const truncated = clipped || end < to;
    if (truncated) result.sourceTruncated = true;
    return {
      offset: start, endOffset: match?.end ?? end, line, column: start - starts[line - 1]! + 1,
      startLine: lineAt(from), endLine: lineAt(Math.max(from, end - 1)), text,
      ...(block ? { kind: block.kind, owner: block.owner } : {}),
      ...(truncated ? { truncated } : {}),
    };
  }

  if (sourceQuery) {
    result.sourceMatches = [];
    const ranges = searchableRanges(scoped ? blocks : [scope], assets);
    const hits = await searchSource(
      html, ranges, offset, sourceQuery, options.regex ?? false, options.caseSensitive ?? true, maxResults + 1,
    );
    for (const hit of hits) {
      if (result.sourceMatches.length >= maxResults || budget === 0 ||
          (result.sourceMatches.length && budget < hit.end - hit.start)) {
        more(hit.start);
        break;
      }
      const block = blocks[ranges[hit.index]!.scope];
      const bounds = block ?? scope;
      const before = contextLines === undefined ? hit.start - 180 : starts[lineAt(hit.start) - 1 - contextLines] ?? 0;
      const after = contextLines === undefined ? hit.end + 180 : ends[lineAt(Math.max(hit.end - 1, hit.start)) - 1 + contextLines] ?? html.length;
      const left = Math.max(Math.min(before, hit.start), bounds.start);
      const right = Math.min(Math.max(after, hit.end), bounds.end);
      // Keep the match visible even when one minified line exceeds the entire result budget.
      const width = Math.min(budget, Math.max(2048, hit.end - hit.start));
      const margin = Math.max(0, Math.floor((width - (hit.end - hit.start)) / 2));
      const from = Math.max(left, hit.start - margin);
      const to = Math.min(right, from + width);
      result.sourceMatches.push(excerpt(from, to, hit, block, from > left || to < right));
    }
    return;
  }

  if (scoped) {
    result.sourceBlocks = [];
    for (const block of blocks) {
      if (block.end <= offset) continue;
      const from = Math.max(block.start, offset);
      if (result.sourceBlocks.length >= maxResults || !budget) {
        more(from);
        break;
      }
      const part = excerpt(from, block.end, undefined, block, from !== block.start);
      result.sourceBlocks.push({ ...part, kind: block.kind });
      if (part.endOffset < block.end) {
        more(part.endOffset);
        break;
      }
    }
    return;
  }

  // Raw offset windows retain their legacy character count. For a masked window,
  // skip the remainder of the embedded data rather than paging through opaque bytes.
  const from = Math.min(offset, scope.end);
  const to = byLine ? scope.end : Math.min(scope.end, from + budget);
  const slice = excerpt(from, to);
  if (slice.endOffset < scope.end) {
    const hidden = assets.find(item => item.start < slice.endOffset && item.end > slice.endOffset);
    more(hidden?.end ?? slice.endOffset);
    slice.truncated = true;
  }
  result.sourceSlice = { ...slice, totalChars: html.length };
}
