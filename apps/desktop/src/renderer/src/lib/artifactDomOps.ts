export interface HtmlTextNode {
  kind: 'text';
  text: string;
  startOffset: number;
  endOffset: number;
}

export interface HtmlElementNode {
  kind: 'element';
  tag: string;
  attrs: Record<string, string>;
  attrOrder: string[];
  children: HtmlNode[];
  parent: HtmlElementNode | null;
  startOffset: number;
  endOffset: number;
  innerStartOffset: number;
  innerEndOffset: number;
}

export type HtmlNode = HtmlElementNode | HtmlTextNode;

export interface CopiedFramePayload {
  isIframeBundle: boolean;
  blockHtml: string;
  sourceFrameId: string;
  title?: string;
}

const VOID_ELEMENTS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

const RAW_TEXT_ELEMENTS = new Set(['script', 'style']);
const NON_VISUAL_WRAP_TAGS = new Set(['script', 'style', 'link', 'meta', 'noscript', 'template']);

function decodeBasicEntities(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function parseTagAttributes(attrSlice: string): {
  attrs: Record<string, string>;
  attrOrder: string[];
  selfClosing: boolean;
} {
  const attrs: Record<string, string> = {};
  const attrOrder: string[] = [];
  let i = 0;
  const len = attrSlice.length;

  while (i < len) {
    while (i < len && /\s/.test(attrSlice[i]!)) {
      i++;
    }
    if (i >= len) break;
    if (attrSlice[i] === '/') {
      const rest = attrSlice.slice(i + 1).trim();
      if (!rest) {
        return { attrs, attrOrder, selfClosing: true };
      }
      i++;
      continue;
    }

    const nameStart = i;
    while (i < len && !/[\s=/>]/.test(attrSlice[i]!)) {
      i++;
    }
    const rawName = attrSlice.slice(nameStart, i).toLowerCase();
    if (!rawName) {
      i++;
      continue;
    }

    while (i < len && /\s/.test(attrSlice[i]!)) {
      i++;
    }

    let val = '';
    if (i < len && attrSlice[i] === '=') {
      i++;
      while (i < len && /\s/.test(attrSlice[i]!)) {
        i++;
      }
      if (i < len && (attrSlice[i] === '"' || attrSlice[i] === "'")) {
        const quote = attrSlice[i]!;
        i++;
        const valStart = i;
        while (i < len && attrSlice[i] !== quote) {
          i++;
        }
        val = decodeBasicEntities(attrSlice.slice(valStart, i));
        if (i < len && attrSlice[i] === quote) {
          i++;
        }
      } else {
        const valStart = i;
        while (i < len && !/[\s>]/.test(attrSlice[i]!)) {
          i++;
        }
        val = decodeBasicEntities(attrSlice.slice(valStart, i));
      }
    }

    if (!(rawName in attrs)) {
      attrOrder.push(rawName);
    }
    attrs[rawName] = val;
  }

  return { attrs, attrOrder, selfClosing: false };
}

function findTagClose(html: string, start: number): { end: number; selfClosing: boolean } {
  let quote: '"' | "'" | null = null;
  for (let i = start; i < html.length; i++) {
    const ch = html[i]!;
    if (quote) {
      if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      let j = i - 1;
      while (j >= start && /\s/.test(html[j]!)) {
        j--;
      }
      return { end: i, selfClosing: j >= start && html[j] === '/' };
    }
  }
  return { end: html.length - 1, selfClosing: false };
}

export function parseHtmlFragment(html: string): HtmlElementNode {
  const root: HtmlElementNode = {
    kind: 'element',
    tag: '#document',
    attrs: {},
    attrOrder: [],
    children: [],
    parent: null,
    startOffset: 0,
    endOffset: html.length,
    innerStartOffset: 0,
    innerEndOffset: html.length,
  };

  let current = root;
  let pos = 0;
  const len = html.length;

  while (pos < len) {
    const lt = html.indexOf('<', pos);
    if (lt === -1) {
      const text = html.slice(pos);
      if (text) {
        current.children.push({ kind: 'text', text, startOffset: pos, endOffset: len });
      }
      break;
    }

    if (lt > pos) {
      current.children.push({ kind: 'text', text: html.slice(pos, lt), startOffset: pos, endOffset: lt });
    }

    if (html.startsWith('<!--', lt)) {
      const commentEnd = html.indexOf('-->', lt + 4);
      pos = commentEnd === -1 ? len : commentEnd + 3;
      continue;
    }

    if (html[lt + 1] === '!' || html[lt + 1] === '?') {
      const declEnd = html.indexOf('>', lt + 2);
      pos = declEnd === -1 ? len : declEnd + 1;
      continue;
    }

    if (html[lt + 1] === '/') {
      const closeGt = html.indexOf('>', lt + 2);
      const rawTag = (closeGt === -1 ? html.slice(lt + 2) : html.slice(lt + 2, closeGt))
        .trim()
        .toLowerCase()
        .split(/\s+/)[0];
      const nextPos = closeGt === -1 ? len : closeGt + 1;
      if (rawTag) {
        let match: HtmlElementNode | null = current;
        while (match && match !== root && match.tag !== rawTag) {
          match = match.parent;
        }
        if (match && match !== root) {
          let cursor: HtmlElementNode | null = current;
          while (cursor && cursor !== root) {
            cursor.innerEndOffset = lt;
            cursor.endOffset = cursor === match ? nextPos : lt;
            if (cursor === match) {
              current = match.parent ?? root;
              break;
            }
            cursor = cursor.parent;
          }
        }
      }
      pos = nextPos;
      continue;
    }

    const nameMatch = /^<([a-zA-Z][a-zA-Z0-9:-]*)/.exec(html.slice(lt));
    if (!nameMatch) {
      current.children.push({ kind: 'text', text: '<', startOffset: lt, endOffset: lt + 1 });
      pos = lt + 1;
      continue;
    }

    const tag = nameMatch[1]!.toLowerCase();
    const attrStart = lt + 1 + nameMatch[1]!.length;
    const { end: tagEnd, selfClosing: slashClose } = findTagClose(html, attrStart);
    const attrSlice = html.slice(attrStart, slashClose ? Math.max(attrStart, tagEnd) : tagEnd);
    const parsedAttrs = parseTagAttributes(attrSlice);
    const isVoid = VOID_ELEMENTS.has(tag) || slashClose || parsedAttrs.selfClosing;
    const afterOpen = Math.min(len, tagEnd + 1);

    const el: HtmlElementNode = {
      kind: 'element',
      tag,
      attrs: parsedAttrs.attrs,
      attrOrder: parsedAttrs.attrOrder,
      children: [],
      parent: current,
      startOffset: lt,
      endOffset: afterOpen,
      innerStartOffset: afterOpen,
      innerEndOffset: afterOpen,
    };
    current.children.push(el);

    if (isVoid) {
      pos = afterOpen;
      continue;
    }

    if (RAW_TEXT_ELEMENTS.has(tag)) {
      const closeRe = new RegExp(`</${tag}\\s*>`, 'i');
      const rest = html.slice(afterOpen);
      const closeMatch = closeRe.exec(rest);
      if (closeMatch) {
        const innerEnd = afterOpen + closeMatch.index;
        const closeEnd = innerEnd + closeMatch[0].length;
        const rawText = html.slice(afterOpen, innerEnd);
        if (rawText) {
          el.children.push({ kind: 'text', text: rawText, startOffset: afterOpen, endOffset: innerEnd });
        }
        el.innerEndOffset = innerEnd;
        el.endOffset = closeEnd;
        pos = closeEnd;
      } else {
        const rawText = html.slice(afterOpen);
        if (rawText) {
          el.children.push({ kind: 'text', text: rawText, startOffset: afterOpen, endOffset: len });
        }
        el.innerEndOffset = len;
        el.endOffset = len;
        pos = len;
      }
      continue;
    }

    current = el;
    pos = afterOpen;
  }

  let cursor: HtmlElementNode | null = current;
  while (cursor && cursor !== root) {
    cursor.innerEndOffset = len;
    cursor.endOffset = len;
    cursor = cursor.parent;
  }

  return root;
}

function walkElements(node: HtmlElementNode, visit: (el: HtmlElementNode) => boolean | void): boolean {
  for (const child of node.children) {
    if (child.kind !== 'element') continue;
    if (visit(child) === false) return false;
    if (walkElements(child, visit) === false) return false;
  }
  return true;
}

function isIframeBundleElement(el: HtmlElementNode): boolean {
  if (el.tag !== 'script' || !('data-ae-frame' in el.attrs)) return false;
  const cls = (el.attrs.class ?? '').split(/\s+/);
  return cls.includes('ae-iframe-frame');
}

interface ParsedFrameEntry {
  frameId: string;
  isIframeBundle: boolean;
  el: HtmlElementNode;
}

function collectFrames(html: string): {
  root: HtmlElementNode;
  isIframeBundleDoc: boolean;
  frames: ParsedFrameEntry[];
} {
  const root = parseHtmlFragment(html);
  const iframeFrames: ParsedFrameEntry[] = [];
  const nativeFrames: ParsedFrameEntry[] = [];

  walkElements(root, (el) => {
    const fid = el.attrs['data-ae-frame'];
    if (typeof fid !== 'string' || !fid.trim()) return;
    if (isIframeBundleElement(el)) {
      iframeFrames.push({ frameId: fid, isIframeBundle: true, el });
    } else if (el.tag !== 'script' && el.tag !== 'style') {
      nativeFrames.push({ frameId: fid, isIframeBundle: false, el });
    }
  });

  if (iframeFrames.length > 0) {
    return { root, isIframeBundleDoc: true, frames: iframeFrames };
  }
  return { root, isIframeBundleDoc: false, frames: nativeFrames };
}

function findBodyOrRoot(root: HtmlElementNode): HtmlElementNode {
  let found: HtmlElementNode | null = null;
  walkElements(root, (el) => {
    if (el.tag === 'body') {
      found = el;
      return false;
    }
    return true;
  });
  return found ?? root;
}

function updateOpeningTagAttrs(
  openTagHtml: string,
  updates: Record<string, string | null | undefined>,
): string {
  let next = openTagHtml;
  for (const [attr, val] of Object.entries(updates)) {
    if (val === undefined) continue;
    const escapedAttr = attr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const attrRe = new RegExp(`(\\s+${escapedAttr})(?:=(?:"[^"]*"|'[^']*'|[^\\s>]+))?`, 'i');
    if (val === null) {
      next = next.replace(attrRe, '');
      continue;
    }
    const escapedVal = escapeHtmlAttr(val);
    if (attrRe.test(next)) {
      next = next.replace(attrRe, `$1="${escapedVal}"`);
    } else {
      const insertAt = next.endsWith('/>') ? next.length - 2 : next.length - 1;
      next = `${next.slice(0, insertAt)} ${attr}="${escapedVal}"${next.slice(insertAt)}`;
    }
  }
  return next;
}

function makeUniqueId(base: string, existing: Set<string>): string {
  const cleanBase = base.replace(/-copy(?:-\d+)?$/, '') || 'item';
  let candidate = `${cleanBase}-copy`;
  let n = 2;
  while (existing.has(candidate)) {
    candidate = `${cleanBase}-copy-${n}`;
    n += 1;
  }
  existing.add(candidate);
  return candidate;
}

function collectExistingIdsAndDcIds(root: HtmlElementNode): {
  ids: Set<string>;
  dcIds: Set<string>;
} {
  const ids = new Set<string>();
  const dcIds = new Set<string>();
  walkElements(root, (el) => {
    if (el.attrs.id) ids.add(el.attrs.id);
    if (el.attrs['data-dc-id']) dcIds.add(el.attrs['data-dc-id']);
  });
  return { ids, dcIds };
}

function uniquifySnippetIds(
  snippetHtml: string,
  existingIds: Set<string>,
  existingDcIds: Set<string>,
): string {
  const root = parseHtmlFragment(snippetHtml);
  const replacements: Array<{ start: number; end: number; text: string }> = [];

  walkElements(root, (el) => {
    const updates: Record<string, string | null | undefined> = {};
    let changed = false;
    if (el.attrs.id && existingIds.has(el.attrs.id)) {
      updates.id = makeUniqueId(el.attrs.id, existingIds);
      changed = true;
    } else if (el.attrs.id) {
      existingIds.add(el.attrs.id);
    }

    if (el.attrs['data-dc-id'] && existingDcIds.has(el.attrs['data-dc-id'])) {
      updates['data-dc-id'] = makeUniqueId(el.attrs['data-dc-id'], existingDcIds);
      changed = true;
    } else if (el.attrs['data-dc-id']) {
      existingDcIds.add(el.attrs['data-dc-id']);
    }

    if (changed) {
      const openEnd = el.children.length > 0 || el.innerStartOffset < el.endOffset
        ? el.innerStartOffset
        : el.endOffset;
      const openTag = snippetHtml.slice(el.startOffset, openEnd);
      const nextOpen = updateOpeningTagAttrs(openTag, updates);
      replacements.push({ start: el.startOffset, end: openEnd, text: nextOpen });
    }
  });

  if (replacements.length === 0) {
    return snippetHtml;
  }

  let out = snippetHtml;
  replacements.sort((a, b) => b.start - a.start);
  for (const r of replacements) {
    out = out.slice(0, r.start) + r.text + out.slice(r.end);
  }
  return out;
}

export function listFrameIdsInHtml(html: string): string[] {
  return collectFrames(html).frames.map((f) => f.frameId);
}

export function extractFrameBlock(html: string, frameId: string): CopiedFramePayload | null {
  const { frames } = collectFrames(html);
  const match = frames.find((f) => f.frameId === frameId);
  if (!match) return null;
  const title =
    match.el.attrs['data-ae-title'] || match.el.attrs['data-title'] || match.frameId;
  return {
    isIframeBundle: match.isIframeBundle,
    blockHtml: html.slice(match.el.startOffset, match.el.endOffset),
    sourceFrameId: match.frameId,
    title,
  };
}

function retargetFrameBlock(
  blockHtml: string,
  existingFrameIds: Set<string>,
  copySuffix = 'Copy',
): { blockHtml: string; newFrameId: string } {
  const parsed = parseHtmlFragment(blockHtml);
  const el = parsed.children.find((c): c is HtmlElementNode => c.kind === 'element');
  if (!el) {
    const newId = makeUniqueId('frame', existingFrameIds);
    return { blockHtml, newFrameId: newId };
  }

  const oldFrameId = el.attrs['data-ae-frame'] || 'frame';
  const newFrameId = makeUniqueId(oldFrameId, existingFrameIds);
  const openTag = blockHtml.slice(el.startOffset, el.innerStartOffset);

  const rawTitle = el.attrs['data-ae-title'] || el.attrs['data-title'];
  const nextTitle = rawTitle
    ? rawTitle.endsWith(`(${copySuffix})`)
      ? rawTitle
      : `${rawTitle} (${copySuffix})`
    : undefined;

  const updates: Record<string, string | null | undefined> = {
    'data-ae-frame': newFrameId,
    id: el.attrs.id ? null : undefined,
  };

  if ('data-ae-title' in el.attrs && nextTitle) {
    updates['data-ae-title'] = nextTitle;
  } else if ('data-title' in el.attrs && nextTitle) {
    updates['data-title'] = nextTitle;
  }

  if (isIframeBundleElement(el) && 'data-ae-x' in el.attrs) {
    const curX = Number(el.attrs['data-ae-x']);
    const curW = Number(el.attrs['data-ae-width'] || el.attrs['data-width'] || 1440);
    if (Number.isFinite(curX)) {
      const step = Number.isFinite(curW) && curW > 0 ? curW + 80 : 1520;
      updates['data-ae-x'] = String(Math.round(curX + step));
    }
  }

  const nextOpenTag = updateOpeningTagAttrs(openTag, updates);
  const closeTag = blockHtml.slice(el.innerEndOffset, el.endOffset);
  let inner = blockHtml.slice(el.innerStartOffset, el.innerEndOffset);

  if (isIframeBundleElement(el)) {
    try {
      const json = JSON.parse(inner) as Record<string, unknown>;
      if (nextTitle && typeof json.title === 'string') {
        json.title = nextTitle;
      }
      inner = JSON.stringify(json).replace(/</g, '\\u003c');
    } catch {
      // Keep original JSON text if malformed.
    }
  } else {
    const { ids, dcIds } = collectExistingIdsAndDcIds(el);
    inner = uniquifySnippetIds(inner, ids, dcIds);
  }

  return {
    blockHtml: nextOpenTag + inner + closeTag,
    newFrameId,
  };
}

export function duplicateFrameInHtml(
  html: string,
  frameId: string,
  copySuffix = 'Copy',
): { ok: true; html: string; newFrameId: string } | { ok: false; reason: string } {
  const { frames } = collectFrames(html);
  const target = frames.find((f) => f.frameId === frameId);
  if (!target) {
    return { ok: false, reason: 'not-found' };
  }
  const existingIds = new Set(frames.map((f) => f.frameId));
  const rawBlock = html.slice(target.el.startOffset, target.el.endOffset);
  const { blockHtml, newFrameId } = retargetFrameBlock(rawBlock, existingIds, copySuffix);

  const nextHtml =
    html.slice(0, target.el.endOffset) + '\n' + blockHtml + html.slice(target.el.endOffset);
  return { ok: true, html: nextHtml, newFrameId };
}

export function pasteFrameBlockInHtml(
  html: string,
  afterFrameId: string | null,
  copied: CopiedFramePayload,
  copySuffix = 'Copy',
): { ok: true; html: string; newFrameId: string } | { ok: false; reason: string } {
  const { isIframeBundleDoc, frames } = collectFrames(html);
  if (frames.length > 0 && isIframeBundleDoc !== copied.isIframeBundle) {
    return { ok: false, reason: 'format-mismatch' };
  }
  const existingIds = new Set(frames.map((f) => f.frameId));
  const { blockHtml, newFrameId } = retargetFrameBlock(
    copied.blockHtml,
    existingIds,
    copySuffix,
  );

  const anchor =
    (afterFrameId ? frames.find((f) => f.frameId === afterFrameId) : undefined) ??
    frames[frames.length - 1];
  if (anchor) {
    const nextHtml =
      html.slice(0, anchor.el.endOffset) + '\n' + blockHtml + html.slice(anchor.el.endOffset);
    return { ok: true, html: nextHtml, newFrameId };
  }

  const closeBodyIdx = html.lastIndexOf('</body>');
  if (closeBodyIdx !== -1) {
    return {
      ok: true,
      html: html.slice(0, closeBodyIdx) + blockHtml + '\n' + html.slice(closeBodyIdx),
      newFrameId,
    };
  }
  return { ok: true, html: html + '\n' + blockHtml, newFrameId };
}

export function deleteFrameInHtml(
  html: string,
  frameId: string,
): { ok: true; html: string } | { ok: false; reason: 'last-frame' | 'not-found' } {
  const { frames } = collectFrames(html);
  if (frames.length <= 1) {
    return { ok: false, reason: 'last-frame' };
  }
  const target = frames.find((f) => f.frameId === frameId);
  if (!target) {
    return { ok: false, reason: 'not-found' };
  }
  let start = target.el.startOffset;
  let end = target.el.endOffset;
  if (html[end] === '\r' && html[end + 1] === '\n') {
    end += 2;
  } else if (html[end] === '\n') {
    end += 1;
  } else if (start > 0 && html[start - 1] === '\n') {
    start -= 1;
  }
  return { ok: true, html: html.slice(0, start) + html.slice(end) };
}

export function moveFrameInHtml(
  html: string,
  frameId: string,
  position: 'first' | 'last',
): { ok: true; html: string; changed: boolean } | { ok: false; reason: 'not-found' } {
  const { frames } = collectFrames(html);
  const idx = frames.findIndex((f) => f.frameId === frameId);
  if (idx === -1) {
    return { ok: false, reason: 'not-found' };
  }
  const targetIdx = position === 'first' ? 0 : frames.length - 1;
  if (idx === targetIdx || frames.length <= 1) {
    return { ok: true, html, changed: false };
  }

  const originalSlots = frames.map((f) => ({
    start: f.el.startOffset,
    end: f.el.endOffset,
    block: html.slice(f.el.startOffset, f.el.endOffset),
  }));
  const reorderedBlocks = originalSlots.map((s) => s.block);
  const [moved] = reorderedBlocks.splice(idx, 1);
  if (position === 'first') {
    reorderedBlocks.unshift(moved!);
  } else {
    reorderedBlocks.push(moved!);
  }

  let out = '';
  let cursor = 0;
  for (let i = 0; i < originalSlots.length; i++) {
    const slot = originalSlots[i]!;
    out += html.slice(cursor, slot.start) + reorderedBlocks[i]!;
    cursor = slot.end;
  }
  out += html.slice(cursor);

  return { ok: true, html: out, changed: true };
}

function buildWrapperOpenTag(layout: 'flex' | 'grid', scope: 'frame' | 'element'): string {
  if (layout === 'flex') {
    const style =
      scope === 'frame'
        ? 'display: flex; flex-direction: column; gap: 16px;'
        : 'display: flex; gap: 12px; align-items: center;';
    return `<div data-ae-wrapper="flex" style="${style}">`;
  }
  const gap = scope === 'frame' ? '16px' : '12px';
  return `<div data-ae-wrapper="grid" style="display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: ${gap};">`;
}

function wrapContainerInner(containerHtml: string, containerEl: HtmlElementNode, layout: 'flex' | 'grid'): string {
  const innerStart = containerEl.innerStartOffset;
  const innerEnd = containerEl.innerEndOffset;
  const leadingNonVisual: string[] = [];
  const trailingNonVisual: string[] = [];
  const visualPieces: string[] = [];

  let seenVisual = false;
  let pendingNonVisual: string[] = [];

  for (const child of containerEl.children) {
    if (child.kind === 'text') {
      const slice = containerHtml.slice(child.startOffset, child.endOffset);
      if (!seenVisual) {
        if (slice.trim().length > 0) {
          seenVisual = true;
          visualPieces.push(slice);
        } else {
          leadingNonVisual.push(slice);
        }
      } else {
        pendingNonVisual.push(slice);
      }
      continue;
    }

    const slice = containerHtml.slice(child.startOffset, child.endOffset);
    if (NON_VISUAL_WRAP_TAGS.has(child.tag)) {
      if (!seenVisual) {
        leadingNonVisual.push(slice);
      } else {
        pendingNonVisual.push(slice);
      }
    } else {
      if (pendingNonVisual.length > 0) {
        visualPieces.push(...pendingNonVisual);
        pendingNonVisual = [];
      }
      seenVisual = true;
      visualPieces.push(slice);
    }
  }

  trailingNonVisual.push(...pendingNonVisual);

  const openWrapper = buildWrapperOpenTag(layout, 'frame');
  const wrappedInner =
    leadingNonVisual.join('') +
    (visualPieces.length > 0 ? `${openWrapper}${visualPieces.join('')}</div>` : `${openWrapper}</div>`) +
    trailingNonVisual.join('');

  return (
    containerHtml.slice(0, innerStart) + wrappedInner + containerHtml.slice(innerEnd)
  );
}

export function wrapFrameContentsInHtml(
  html: string,
  frameId: string,
  layout: 'flex' | 'grid',
): { ok: true; html: string } | { ok: false; reason: 'not-found' } {
  const { root, frames } = collectFrames(html);
  const target = frames.find((f) => f.frameId === frameId);
  if (!target) {
    if (frames.length === 0 && frameId === 'main') {
      const body = findBodyOrRoot(root);
      return { ok: true, html: wrapContainerInner(html, body, layout) };
    }
    return { ok: false, reason: 'not-found' };
  }

  if (target.isIframeBundle) {
    const inner = html.slice(target.el.innerStartOffset, target.el.innerEndOffset);
    try {
      const parsed = JSON.parse(inner) as Record<string, unknown>;
      if (typeof parsed.html !== 'string') {
        return { ok: false, reason: 'not-found' };
      }
      const docRoot = parseHtmlFragment(parsed.html);
      const body = findBodyOrRoot(docRoot);
      const updatedDoc = wrapContainerInner(parsed.html, body, layout);
      const encoded = JSON.stringify({ ...parsed, html: updatedDoc }).replace(/</g, '\\u003c');
      return {
        ok: true,
        html:
          html.slice(0, target.el.innerStartOffset) +
          encoded +
          html.slice(target.el.innerEndOffset),
      };
    } catch {
      return { ok: false, reason: 'not-found' };
    }
  }

  return { ok: true, html: wrapContainerInner(html, target.el, layout) };
}

interface SelectorSegment {
  tag?: string;
  id?: string;
  dcId?: string;
  nthOfType?: number;
}

function splitSelectorChain(selector: string): string[] {
  const parts: string[] = [];
  let buf = '';
  let quote: '"' | "'" | null = null;
  let bracketDepth = 0;
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i]!;
    if (quote) {
      buf += ch;
      if (ch === quote && selector[i - 1] !== '\\') {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      buf += ch;
      continue;
    }
    if (ch === '[') bracketDepth++;
    else if (ch === ']' && bracketDepth > 0) bracketDepth--;

    if (ch === '>' && bracketDepth === 0) {
      if (buf.trim()) parts.push(buf.trim());
      buf = '';
      continue;
    }
    buf += ch;
  }
  if (buf.trim()) parts.push(buf.trim());
  return parts;
}

function parseSelectorSegment(seg: string): SelectorSegment {
  const dcMatch = seg.match(/^\[data-dc-id=(?:"((?:\\.|[^"])*)"|'((?:\\.|[^'])*)')\]$/);
  if (dcMatch) {
    const raw = (dcMatch[1] ?? dcMatch[2] ?? '').replace(/\\"/g, '"').replace(/\\'/g, "'");
    return { dcId: raw };
  }

  const out: SelectorSegment = {};
  let rest = seg.trim();

  const nthMatch = rest.match(/:nth-of-type\((\d+)\)$/);
  if (nthMatch) {
    out.nthOfType = Number(nthMatch[1]);
    rest = rest.slice(0, nthMatch.index);
  }

  const idIdx = rest.indexOf('#');
  if (idIdx !== -1) {
    const tagPart = rest.slice(0, idIdx).trim().toLowerCase();
    const idPart = rest.slice(idIdx + 1).trim();
    if (tagPart) out.tag = tagPart;
    if (idPart) out.id = idPart;
    return out;
  }

  if (rest) {
    out.tag = rest.toLowerCase();
  }
  return out;
}

function matchesSingleSegment(el: HtmlElementNode, seg: SelectorSegment): boolean {
  if (seg.dcId !== undefined) {
    return el.attrs['data-dc-id'] === seg.dcId;
  }
  if (seg.id !== undefined && el.attrs.id !== seg.id) {
    return false;
  }
  if (seg.tag && el.tag !== seg.tag) {
    return false;
  }
  if (seg.nthOfType !== undefined) {
    const parent = el.parent;
    if (!parent) return false;
    const siblings = parent.children.filter(
      (c): c is HtmlElementNode => c.kind === 'element' && c.tag === el.tag,
    );
    return siblings.indexOf(el) + 1 === seg.nthOfType;
  }
  return true;
}

function matchChainFromNode(startNode: HtmlElementNode, segments: SelectorSegment[]): HtmlElementNode | null {
  let curr: HtmlElementNode = startNode;
  for (const seg of segments) {
    const child = curr.children.find(
      (c): c is HtmlElementNode => c.kind === 'element' && matchesSingleSegment(c, seg),
    );
    if (!child) return null;
    curr = child;
  }
  return curr;
}

function resolveSelectorNode(rootEl: HtmlElementNode, selector: string): HtmlElementNode | null {
  const trimmed = selector.trim();
  if (!trimmed || trimmed === 'frame') {
    return rootEl;
  }
  const segments = splitSelectorChain(trimmed).map(parseSelectorSegment);
  if (segments.length === 0) return null;

  const first = segments[0]!;
  if (first.dcId !== undefined || first.id !== undefined) {
    let anchor: HtmlElementNode | null = null;
    walkElements(rootEl, (el) => {
      if (matchesSingleSegment(el, first)) {
        anchor = el;
        return false;
      }
      return true;
    });
    if (!anchor) return null;
    return segments.length === 1 ? anchor : matchChainFromNode(anchor, segments.slice(1));
  }

  const directMatch = matchChainFromNode(rootEl, segments);
  if (directMatch) return directMatch;

  // Fallback for truncated selectors (>12 depth) by locating any descendant matching the first segment.
  let fallbackMatch: HtmlElementNode | null = null;
  walkElements(rootEl, (el) => {
    if (matchesSingleSegment(el, first)) {
      const candidate = segments.length === 1 ? el : matchChainFromNode(el, segments.slice(1));
      if (candidate) {
        fallbackMatch = candidate;
        return false;
      }
    }
    return true;
  });
  return fallbackMatch;
}

function withFrameScopeDoc(
  html: string,
  frameId: string,
  fn: (scopeHtml: string, frameRoot: HtmlElementNode) => { ok: true; nextScopeHtml: string } | { ok: false; reason: string },
): { ok: true; html: string } | { ok: false; reason: string } {
  const { root, frames } = collectFrames(html);
  const target = frames.find((f) => f.frameId === frameId);
  if (!target) {
    if (frames.length === 0 && frameId === 'main') {
      const body = findBodyOrRoot(root);
      const res = fn(html, body);
      if (!res.ok) return res;
      return { ok: true, html: res.nextScopeHtml };
    }
    return { ok: false, reason: 'not-found' };
  }

  if (target.isIframeBundle) {
    const inner = html.slice(target.el.innerStartOffset, target.el.innerEndOffset);
    try {
      const parsed = JSON.parse(inner) as Record<string, unknown>;
      if (typeof parsed.html !== 'string') {
        return { ok: false, reason: 'not-found' };
      }
      const docRoot = parseHtmlFragment(parsed.html);
      const body = findBodyOrRoot(docRoot);
      const res = fn(parsed.html, body);
      if (!res.ok) return res;
      const encoded = JSON.stringify({ ...parsed, html: res.nextScopeHtml }).replace(/</g, '\\u003c');
      return {
        ok: true,
        html:
          html.slice(0, target.el.innerStartOffset) +
          encoded +
          html.slice(target.el.innerEndOffset),
      };
    } catch {
      return { ok: false, reason: 'not-found' };
    }
  }

  const res = fn(html, target.el);
  if (!res.ok) return res;
  return { ok: true, html: res.nextScopeHtml };
}

export function extractElementOuterHtml(
  html: string,
  frameId: string,
  selector: string,
): string | null {
  let extracted: string | null = null;
  withFrameScopeDoc(html, frameId, (scopeHtml, frameRoot) => {
    const node = resolveSelectorNode(frameRoot, selector);
    if (!node) return { ok: false, reason: 'not-found' };
    extracted = scopeHtml.slice(node.startOffset, node.endOffset);
    return { ok: true, nextScopeHtml: scopeHtml };
  });
  return extracted;
}

export function deleteElementInHtml(
  html: string,
  frameId: string,
  selector: string,
): { ok: true; html: string } | { ok: false; reason: 'not-found' | 'root-element' } {
  if (!selector || selector === 'frame') {
    return { ok: false, reason: 'root-element' };
  }
  const res = withFrameScopeDoc(html, frameId, (scopeHtml, frameRoot) => {
    const node = resolveSelectorNode(frameRoot, selector);
    if (!node) return { ok: false, reason: 'not-found' };
    if (node === frameRoot) return { ok: false, reason: 'root-element' };
    const nextScopeHtml = scopeHtml.slice(0, node.startOffset) + scopeHtml.slice(node.endOffset);
    return { ok: true, nextScopeHtml };
  });
  return res as { ok: true; html: string } | { ok: false; reason: 'not-found' | 'root-element' };
}

export function duplicateElementInHtml(
  html: string,
  frameId: string,
  selector: string,
): { ok: true; html: string } | { ok: false; reason: 'not-found' | 'root-element' } {
  if (!selector || selector === 'frame') {
    return { ok: false, reason: 'root-element' };
  }
  const res = withFrameScopeDoc(html, frameId, (scopeHtml, frameRoot) => {
    const node = resolveSelectorNode(frameRoot, selector);
    if (!node) return { ok: false, reason: 'not-found' };
    if (node === frameRoot) return { ok: false, reason: 'root-element' };
    const rawSnippet = scopeHtml.slice(node.startOffset, node.endOffset);
    const { ids, dcIds } = collectExistingIdsAndDcIds(frameRoot);
    const clone = uniquifySnippetIds(rawSnippet, ids, dcIds);
    const nextScopeHtml =
      scopeHtml.slice(0, node.endOffset) + clone + scopeHtml.slice(node.endOffset);
    return { ok: true, nextScopeHtml };
  });
  return res as { ok: true; html: string } | { ok: false; reason: 'not-found' | 'root-element' };
}

export function pasteElementInHtml(
  html: string,
  frameId: string,
  targetSelector: string,
  snippetHtml: string,
): { ok: true; html: string } | { ok: false; reason: 'not-found' } {
  const res = withFrameScopeDoc(html, frameId, (scopeHtml, frameRoot) => {
    const { ids, dcIds } = collectExistingIdsAndDcIds(frameRoot);
    const prepared = uniquifySnippetIds(snippetHtml, ids, dcIds);

    if (!targetSelector || targetSelector === 'frame') {
      const nextScopeHtml =
        scopeHtml.slice(0, frameRoot.innerEndOffset) +
        prepared +
        scopeHtml.slice(frameRoot.innerEndOffset);
      return { ok: true, nextScopeHtml };
    }

    const node = resolveSelectorNode(frameRoot, targetSelector);
    if (!node) return { ok: false, reason: 'not-found' };

    if (node === frameRoot) {
      const nextScopeHtml =
        scopeHtml.slice(0, frameRoot.innerEndOffset) +
        prepared +
        scopeHtml.slice(frameRoot.innerEndOffset);
      return { ok: true, nextScopeHtml };
    }

    const nextScopeHtml =
      scopeHtml.slice(0, node.endOffset) + prepared + scopeHtml.slice(node.endOffset);
    return { ok: true, nextScopeHtml };
  });
  return res as { ok: true; html: string } | { ok: false; reason: 'not-found' };
}

export function moveElementInHtml(
  html: string,
  frameId: string,
  selector: string,
  position: 'first' | 'last',
): { ok: true; html: string; changed: boolean } | { ok: false; reason: 'not-found' | 'root-element' } {
  if (!selector || selector === 'frame') {
    return { ok: false, reason: 'root-element' };
  }
  let changed = false;
  const res = withFrameScopeDoc(html, frameId, (scopeHtml, frameRoot) => {
    const node = resolveSelectorNode(frameRoot, selector);
    if (!node) return { ok: false, reason: 'not-found' };
    if (node === frameRoot || !node.parent) return { ok: false, reason: 'root-element' };

    const siblingEls = node.parent.children.filter(
      (c): c is HtmlElementNode => c.kind === 'element' && !NON_VISUAL_WRAP_TAGS.has(c.tag),
    );
    const idx = siblingEls.indexOf(node);
    const targetIdx = position === 'first' ? 0 : siblingEls.length - 1;
    if (idx === -1 || siblingEls.length <= 1 || idx === targetIdx) {
      changed = false;
      return { ok: true, nextScopeHtml: scopeHtml };
    }

    const slots = siblingEls.map((el) => ({
      start: el.startOffset,
      end: el.endOffset,
      html: scopeHtml.slice(el.startOffset, el.endOffset),
    }));
    const reordered = slots.map((s) => s.html);
    const [moved] = reordered.splice(idx, 1);
    if (position === 'first') {
      reordered.unshift(moved!);
    } else {
      reordered.push(moved!);
    }

    let out = '';
    let cursor = 0;
    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i]!;
      out += scopeHtml.slice(cursor, slot.start) + reordered[i]!;
      cursor = slot.end;
    }
    out += scopeHtml.slice(cursor);
    changed = true;
    return { ok: true, nextScopeHtml: out };
  });

  if (!res.ok) {
    return res as { ok: false; reason: 'not-found' | 'root-element' };
  }
  return { ok: true, html: res.html, changed };
}

export function wrapElementInHtml(
  html: string,
  frameId: string,
  selector: string,
  layout: 'flex' | 'grid',
): { ok: true; html: string } | { ok: false; reason: 'not-found' | 'root-element' } {
  if (!selector || selector === 'frame') {
    return { ok: false, reason: 'root-element' };
  }
  const res = withFrameScopeDoc(html, frameId, (scopeHtml, frameRoot) => {
    const node = resolveSelectorNode(frameRoot, selector);
    if (!node) return { ok: false, reason: 'not-found' };
    if (node === frameRoot) return { ok: false, reason: 'root-element' };
    const snippet = scopeHtml.slice(node.startOffset, node.endOffset);
    const openWrapper = buildWrapperOpenTag(layout, 'element');
    const nextScopeHtml =
      scopeHtml.slice(0, node.startOffset) +
      `${openWrapper}${snippet}</div>` +
      scopeHtml.slice(node.endOffset);
    return { ok: true, nextScopeHtml };
  });
  return res as { ok: true; html: string } | { ok: false; reason: 'not-found' | 'root-element' };
}
