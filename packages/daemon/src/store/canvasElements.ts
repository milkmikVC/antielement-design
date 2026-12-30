import {
  CANVAS_MAX_CHANGES, extractStyleOverridesFromHtml, StoreError,
  type ArtifactLocks, type CanvasElementChange, type PatchArtifactElementsInput,
  type PatchArtifactElementsResult, type StyleOverrideRule,
} from '@antielement/shared';
import {
  extractFrames, findElementInFrame, matchesElementPath, transformFrameDocument,
  updateOpeningTagAttrs, walkElements, type HtmlElementNode,
} from '../lockGuard.js';

type Node = HtmlElementNode;
type Duplicate = PatchArtifactElementsResult['duplicates'][number];
type Edit = { start: number; end: number; value: string };

function replaceRanges(source: string, edits: Edit[], start = 0, end = source.length): string {
  let result = '';
  for (const edit of edits.sort((a, b) => a.start - b.start || a.end - b.end)) {
    if (edit.start < start || edit.end > end) throw new StoreError(409, 'Overlapping element edits.');
    result += source.slice(start, edit.start) + edit.value;
    start = edit.end;
  }
  return result + source.slice(start, end);
}

function contains(root: Node, node: Node): boolean {
  return root.startOffset <= node.startOffset && root.endOffset >= node.endOffset;
}

function validateChange(change: CanvasElementChange): void {
  if (typeof change?.dcId !== 'string' || !change.dcId.trim() ||
      (change.text !== undefined && typeof change.text !== 'string') ||
      (change.duplicateAs !== undefined && (typeof change.duplicateAs !== 'string' ||
        !/^[\w.-]+$/.test(change.duplicateAs))) ||
      (change.style !== undefined && (!change.style || typeof change.style !== 'object' ||
        Array.isArray(change.style) || !Object.keys(change.style).length)) ||
      (change.text === undefined && !change.style && !change.duplicateAs)) {
    throw new StoreError(400, 'Expected a dcId and text, style, or a new duplicateAs ID.');
  }
  for (const [property, value] of Object.entries(change.style ?? {})) {
    if (!/^(?:-?[a-z][a-z0-9-]*|--[\w-]+)$/.test(property) ||
        typeof value !== 'string' || !value.trim() || /[;{}<>!\x00-\x1f]|\/\*/.test(value)) {
      throw new StoreError(400, 'Use a kebab-case CSS property and a single CSS value without !important.');
    }
  }
}

// Preserve existing declarations, including semicolons in data URLs and quoted strings.
function declarations(css: string): string[] {
  const result: string[] = [];
  let start = 0;
  let depth = 0;
  let quote = '';
  for (let i = 0; i < css.length; i++) {
    const ch = css[i]!;
    if (ch === '\\') i++;
    else if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      if (end < 0) throw new StoreError(400, 'Cannot safely change an unterminated CSS comment.');
      i = end + 1;
    } else if (ch === '(') depth++;
    else if (ch === ')') {
      if (--depth < 0) throw new StoreError(400, 'Unbalanced inline style.');
    } else if (!depth && ch === ';') {
      result.push(css.slice(start, i));
      start = i + 1;
    }
  }
  if (depth || quote) throw new StoreError(400, 'Unbalanced inline style.');
  result.push(css.slice(start));
  return result;
}

function mergeStyle(css: string, style: Record<string, string>): string {
  const kept = declarations(css).map(part => part.trim()).filter(part => {
    if (!part) return false;
    const name = part.split(':', 1)[0]!.trim();
    return !Object.hasOwn(style, name.startsWith('--') ? name : name.toLowerCase());
  });
  for (const [name, value] of Object.entries(style)) {
    declarations(value);
    kept.push(name + ': ' + value.trim());
  }
  return kept.join('; ') + ';';
}

function checkOverrides(node: Node, style: Record<string, string>, rules: StyleOverrideRule[]): void {
  for (const { selector, properties } of rules) {
    if (!matchesElementPath(node, selector)) continue;
    for (const name of Object.keys(style)) {
      // Also protect e.g. a manually adjusted margin-left against a margin shorthand.
      if (Object.keys(properties).some(key => key === 'all' || name === 'all' || key === name ||
          key.startsWith(name + '-') || name.startsWith(key + '-'))) {
        throw new StoreError(423, 'Cannot change ' + name + ' on ' + selector + ': manual style override.');
      }
    }
  }
}

const ID_REFS = new Set([
  'for', 'list', 'headers', 'form', 'itemref', 'popovertarget', 'commandfor',
  'aria-activedescendant', 'aria-controls', 'aria-describedby', 'aria-details',
  'aria-errormessage', 'aria-flowto', 'aria-labelledby', 'aria-owns',
]);
const URL_REFS = new Set([
  'style', 'fill', 'stroke', 'filter', 'clip-path', 'mask', 'cursor', 'marker',
  'marker-start', 'marker-mid', 'marker-end',
]);

function remapReferences(name: string, value: string, ids: Map<string, string>): string {
  if (ID_REFS.has(name)) return value.replace(/\S+/g, id => ids.get(id) ?? id);
  if ((name === 'href' || name === 'xlink:href') && value.startsWith('#')) {
    return '#' + (ids.get(value.slice(1)) ?? value.slice(1));
  }
  if (URL_REFS.has(name)) {
    return value.replace(/url\(\s*(["']?)#([^\s"')]+)\1\s*\)/gi, (ref, _quote, id) =>
      ids.has(id) ? 'url(#' + ids.get(id) + ')' : ref);
  }
  return value;
}

function createCopy(
  root: Node, duplicateAs: string, usedDcIds: Set<string>, usedIds: Set<string>,
  ambiguousIds: Set<string>, rules: StyleOverrideRule[],
): { duplicate: Duplicate; attributes: Map<Node, Record<string, string>>; ids: Map<string, string> } {
  const nodes = [root];
  walkElements(root, node => nodes.push(node));
  const dcIds = new Map<string, string>();
  const ids = new Map<string, string>();
  for (const node of nodes) {
    const { attrs, tag } = node;
    if (/^(?:script|style|iframe|template|object|embed|form|link|base|meta|animate|set)$/.test(tag) ||
        node.attrOrder.some(name => /^on|^data-ae-(?:frame|owner)$/.test(name)) ||
        (tag === 'input' && attrs.type?.toLowerCase() === 'radio' && attrs.name)) {
      throw new StoreError(400, 'Cannot safely duplicate embedded code, managed components or grouped controls.');
    }
    if (rules.some(rule => matchesElementPath(node, rule.selector) && /#|\[data-dc-id|:nth-/.test(rule.selector))) {
      throw new StoreError(423, 'Copying would detach a manual style override.');
    }
    const dc = attrs['data-dc-id']?.trim();
    if (dc) {
      const next = node === root ? duplicateAs : duplicateAs + '-' + dc;
      if (usedDcIds.has(next)) throw new StoreError(409, 'Duplicate data-dc-id: ' + next);
      usedDcIds.add(next);
      dcIds.set(dc, next);
    }
    const id = attrs.id;
    if (id) {
      const next = duplicateAs + '-' + id;
      if (!/^[\w.:-]+$/.test(id)) throw new StoreError(400, 'Unsupported local ID in copy: ' + id);
      if (ambiguousIds.has(id) || usedIds.has(next)) throw new StoreError(409, 'Ambiguous or duplicate HTML id: ' + id);
      usedIds.add(next);
      ids.set(id, next);
    }
  }
  const attributes = new Map<Node, Record<string, string>>();
  for (const node of nodes) {
    const updates: Record<string, string> = {};
    for (const [name, value] of Object.entries(node.attrs)) {
      const next = name === 'data-dc-id' ? dcIds.get(value.trim()) :
        name === 'id' ? ids.get(value) : remapReferences(name, value, ids);
      if (next !== undefined && next !== value) updates[name] = next;
    }
    if (Object.keys(updates).length) attributes.set(node, updates);
  }
  return {
    duplicate: {
      dcId: root.attrs['data-dc-id']!.trim(), duplicateAs,
      dcIds: Object.fromEntries(dcIds), ids: Object.fromEntries(ids),
    },
    attributes, ids,
  };
}

function textEdit(source: string, node: Node, text: string): Edit {
  const start = node.innerStartOffset;
  const end = node.innerEndOffset;
  if (node.endOffset === end || node.tag === 'template' || source.slice(start, end).includes('<')) {
    throw new StoreError(400, 'Only plain text elements can be edited. Target a text leaf to preserve markup.');
  }
  return { start, end, value: text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') };
}

export function applyCanvasElementChanges(
  html: string, locks: ArtifactLocks, { changes, frameId }: PatchArtifactElementsInput,
): { html: string; duplicates: Duplicate[] } {
  if (typeof frameId !== 'string' || !frameId.trim() ||
      !Array.isArray(changes) || !changes.length || changes.length > CANVAS_MAX_CHANGES) {
    throw new StoreError(400, 'Expected a frameId and 1 to ' + CANVAS_MAX_CHANGES + ' element changes.');
  }
  changes.forEach(validateChange);
  const parsed = extractFrames(html);
  const frame = parsed.frames.get(frameId);
  if (!frame) throw new StoreError(404, 'Frame not found: ' + frameId);
  if (locks.frames.includes(frameId)) throw new StoreError(423, 'Frame is locked: ' + frameId);
  walkElements(parsed.root, node => {
    if (node !== frame.frameEl && node.attrs['data-ae-frame']?.trim() === frameId) {
      throw new StoreError(409, 'Ambiguous frame: ' + frameId);
    }
  });
  const locked = locks.elements.filter(entry => entry.frameId === frameId)
    .map(entry => findElementInFrame(frame, entry));
  const rules = extractStyleOverridesFromHtml(html).filter(rule => !rule.frameId || rule.frameId === frameId);
  const positionTargets = rules.filter(rule => rule.selector.includes(':nth-of-type('))
    .map(rule => findElementInFrame(frame, rule));
  const targets = new Map<string, Node | null>();
  const usedDcIds = new Set<string>();
  const usedIds = new Set<string>();
  const ambiguousIds = new Set<string>();
  let doc = frame.contentRoot;
  while (doc.parent) doc = doc.parent;
  walkElements(doc, node => {
    const id = node.attrs.id;
    if (id) {
      if (usedIds.has(id)) ambiguousIds.add(id);
      usedIds.add(id);
    }
    const dc = node.attrs['data-dc-id']?.trim();
    if (!dc) return;
    usedDcIds.add(dc);
    if (contains(frame.contentRoot, node)) targets.set(dc, targets.has(dc) ? null : node);
  });

  const duplicates: Duplicate[] = [];
  const patched = transformFrameDocument(html, frame, source => {
    const edits: Edit[] = [];
    const changed = new Set<Node>();
    for (const { dcId, text, style, duplicateAs } of changes) {
      const node = targets.get(dcId);
      if (node === undefined) throw new StoreError(404, 'Element not found in frame: ' + dcId);
      if (!node || (!duplicateAs && changed.has(node))) throw new StoreError(409, 'Ambiguous or repeated target: ' + dcId);
      if (node === frame.contentRoot || /^(?:script|style|iframe|link|meta|base)$/.test(node.tag)) {
        throw new StoreError(400, 'Select a content element inside the frame.');
      }
      if (locked.some(lock => lock && (contains(lock, node) || (duplicateAs && contains(node, lock))))) {
        throw new StoreError(423, 'Locked element or subtree: ' + dcId);
      }
      if (duplicateAs) {
        for (let target of positionTargets) {
          while (target && target.parent !== node.parent) target = target.parent;
          if (target?.tag === node.tag && target.startOffset > node.startOffset) {
            throw new StoreError(423, 'Copying would shift a sibling with a manual style override.');
          }
        }
      }
      const copy = duplicateAs ? createCopy(node, duplicateAs, usedDcIds, usedIds, ambiguousIds, rules) : null;
      const attributes = copy?.attributes ?? new Map<Node, Record<string, string>>();
      const local: Edit[] = [];
      if (text !== undefined) local.push(textEdit(source, node, text));
      if (style) {
        checkOverrides(node, style, rules);
        const attrs = attributes.get(node) ?? {};
        const merged = mergeStyle(node.attrs.style ?? '', style);
        attrs.style = copy ? remapReferences('style', merged, copy.ids) : merged;
        attributes.set(node, attrs);
      }
      for (const [el, updates] of attributes) {
        const start = el.startOffset;
        const end = el.innerStartOffset;
        local.push({ start, end, value: updateOpeningTagAttrs(source.slice(start, end), updates) });
      }
      if (copy) {
        const value = replaceRanges(source, local, node.startOffset, node.endOffset);
        edits.push({ start: node.endOffset, end: node.endOffset, value });
        duplicates.push(copy.duplicate);
      } else {
        changed.add(node);
        edits.push(...local);
      }
    }
    return replaceRanges(source, edits);
  });
  if (patched === null) throw new StoreError(400, 'Invalid iframe bundle.');
  return { html: patched, duplicates };
}
