import type {
  ArtifactFrameOutline,
  ArtifactLocks,
  ArtifactOutlineNode,
  ElementPatchMode,
  LockedElementEntry,
  PatchArtifactElementInput,
  PatchArtifactFrameInput,
} from '@antielement/shared';

export interface HtmlTextNode {
  kind: 'text';
  text: string;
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

const TRANSIENT_RUNTIME_ATTRS = new Set([
  'data-ae-runtime',
  'data-ae-panning',
  'data-ae-marquee',
  'data-ae-theme',
  'data-ae-ds-flag',
  'data-ae-font-style',
  'data-ae-workspace-fonts',
  'data-ae-workspace-font-link',
  'data-ae-preview-overrides',
  'data-ae-fullwindow',
  'data-ae-fullwindow-style',
  'data-ae-thumb-style',
  'data-ae-child-bridge-style',
  'data-ae-tailwind',
  'data-ae-lib',
  'data-ae-canvas-bridge',
  'data-ae-canvas-bridge-style',
  'data-ae-static-flag',
  'data-ae-context',
  'data-ae-frame-context',
  'data-ae-in-viewport',
  'data-ae-canvas-interacting',
]);

const TRANSIENT_RUNTIME_SCRIPT_OR_STYLE_ATTRS = [
  'data-ae-lib',
  'data-ae-canvas-bridge',
  'data-ae-canvas-bridge-style',
  'data-ae-static-flag',
];

const TRANSIENT_RUNTIME_TAG_ATTRS = [
  'data-ae-runtime',
  'data-ae-font-style',
  'data-ae-workspace-fonts',
  'data-ae-workspace-font-link',
  'data-ae-preview-overrides',
  'data-ae-ds-flag',
  'data-ae-fullwindow',
  'data-ae-fullwindow-style',
  'data-ae-thumb-style',
  'data-ae-child-bridge-style',
  'data-ae-overrides',
  'data-ae-tailwind',
];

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

function parseTagAttributes(
  attrSlice: string,
  onAttribute?: (name: string, start: number, end: number) => void,
): {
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
    let attrEnd = i;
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
      attrEnd = i;
    }

    onAttribute?.(rawName, nameStart, attrEnd);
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
        current.children.push({ kind: 'text', text });
      }
      break;
    }

    if (lt > pos) {
      current.children.push({ kind: 'text', text: html.slice(pos, lt) });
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
      current.children.push({ kind: 'text', text: '<' });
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
          el.children.push({ kind: 'text', text: rawText });
        }
        el.innerEndOffset = innerEnd;
        el.endOffset = closeEnd;
        pos = closeEnd;
      } else {
        const rawText = html.slice(afterOpen);
        if (rawText) {
          el.children.push({ kind: 'text', text: rawText });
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

function isTransientRuntimeElement(node: HtmlElementNode): boolean {
  for (const attr of TRANSIENT_RUNTIME_TAG_ATTRS) {
    if (attr in node.attrs) {
      return true;
    }
  }
  if (node.tag === 'script' || node.tag === 'style' || node.tag === 'link') {
    for (const attr of TRANSIENT_RUNTIME_SCRIPT_OR_STYLE_ATTRS) {
      if (attr in node.attrs) {
        return true;
      }
    }
  }
  return false;
}

export function serializeCanonicalNode(node: HtmlNode, insideRawText = false): string {
  if (node.kind === 'text') {
    if (insideRawText) {
      return node.text.trim();
    }
    const trimmed = node.text.trim();
    if (!trimmed) {
      return '';
    }
    return trimmed.replace(/\s+/g, ' ');
  }

  if (isTransientRuntimeElement(node)) {
    return '';
  }

  const attrEntries = Object.entries(node.attrs)
    .filter(([key]) => !TRANSIENT_RUNTIME_ATTRS.has(key))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, val]) => {
      let norm = val;
      if (key === 'class' || key === 'style') {
        norm = norm.trim().replace(/\s+/g, ' ');
      }
      return `${key}=${JSON.stringify(norm)}`;
    });

  const open = attrEntries.length > 0 ? `<${node.tag} ${attrEntries.join(' ')}>` : `<${node.tag}>`;
  if (VOID_ELEMENTS.has(node.tag)) {
    return open;
  }

  const raw = RAW_TEXT_ELEMENTS.has(node.tag);
  const childrenStr = node.children
    .map((child) => serializeCanonicalNode(child, raw))
    .filter((s) => s.length > 0)
    .join('');

  return `${open}${childrenStr}</${node.tag}>`;
}

export function walkElements(root: HtmlElementNode, visitor: (el: HtmlElementNode) => void): void {
  for (const child of root.children) {
    if (child.kind === 'element') {
      visitor(child);
      walkElements(child, visitor);
    }
  }
}

function findFirstByTag(root: HtmlElementNode, tag: string): HtmlElementNode | null {
  for (const child of root.children) {
    if (child.kind === 'element') {
      if (child.tag === tag) return child;
      const found = findFirstByTag(child, tag);
      if (found) return found;
    }
  }
  return null;
}

function getClassList(el: HtmlElementNode): string[] {
  return (el.attrs.class ?? '')
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function isIframeFrameScript(el: HtmlElementNode): boolean {
  return el.tag === 'script' && getClassList(el).includes('ae-iframe-frame');
}

function getRawTextContent(el: HtmlElementNode): string {
  return el.children
    .filter((c): c is HtmlTextNode => c.kind === 'text')
    .map((c) => c.text)
    .join('');
}

interface ExtractedFrame {
  frameId: string;
  isIframeBundle: boolean;
  frameEl: HtmlElementNode;
  contentRoot: HtmlElementNode;
  canonicalFrameSignature: string;
  overrideRules: Record<string, Record<string, string>>;
}

function parseOverrideRulesMap(cssText: string): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = ruleRe.exec(cssText)) !== null) {
    const selector = (m[1] ?? '').trim().replace(/\s+/g, ' ');
    const body = m[2] ?? '';
    if (!selector) continue;
    const decls: Record<string, string> = out[selector] ? { ...out[selector] } : {};
    for (const part of body.split(';')) {
      const idx = part.indexOf(':');
      if (idx === -1) continue;
      const prop = part.slice(0, idx).trim().toLowerCase();
      const val = part
        .slice(idx + 1)
        .replace(/\s*!important\s*$/i, '')
        .trim()
        .replace(/\s+/g, ' ');
      if (prop && val) {
        decls[prop] = val;
      }
    }
    if (Object.keys(decls).length > 0) {
      out[selector] = decls;
    }
  }
  return out;
}

function collectOverrideRules(root: HtmlElementNode): Record<string, Record<string, string>> {
  const merged: Record<string, Record<string, string>> = {};
  walkElements(root, (el) => {
    if (el.tag === 'style' && el.attrs['data-ae-overrides'] === '1') {
      const parsed = parseOverrideRulesMap(getRawTextContent(el));
      for (const [sel, decls] of Object.entries(parsed)) {
        merged[sel] = { ...(merged[sel] ?? {}), ...decls };
      }
    }
  });
  return merged;
}

function normalizeFrameMetaAttrs(el: HtmlElementNode): Record<string, string> {
  const keys = [
    'data-ae-frame',
    'data-title',
    'data-ae-title',
    'data-note',
    'data-ae-note',
    'data-width',
    'data-ae-width',
    'data-height',
    'data-ae-height',
  ];
  const meta: Record<string, string> = {};
  for (const k of keys) {
    if (k in el.attrs) {
      meta[k] = el.attrs[k]!;
    }
  }
  return meta;
}

export function extractFrames(html: string): {
  root: HtmlElementNode;
  frames: Map<string, ExtractedFrame>;
  isIframeBundleDoc: boolean;
  topOverrideRules: Record<string, Record<string, string>>;
} {
  const root = parseHtmlFragment(html);
  const topOverrideRules = collectOverrideRules(root);
  const frames = new Map<string, ExtractedFrame>();
  let isIframeBundleDoc = false;

  walkElements(root, (el) => {
    const fid = el.attrs['data-ae-frame']?.trim();
    if (!fid) return;
    if (isIframeFrameScript(el)) {
      isIframeBundleDoc = true;
      let innerHtml = '';
      try {
        const parsed = JSON.parse(getRawTextContent(el)) as { html?: unknown };
        if (typeof parsed.html === 'string') {
          innerHtml = parsed.html;
        }
      } catch {
        innerHtml = '';
      }
      const innerRoot = parseHtmlFragment(innerHtml);
      const innerBody = findFirstByTag(innerRoot, 'body') ?? innerRoot;
      const innerOverrides = collectOverrideRules(innerRoot);
      const canonicalDoc = serializeCanonicalNode(innerRoot);
      const metaJson = JSON.stringify(normalizeFrameMetaAttrs(el));
      if (!frames.has(fid)) {
        frames.set(fid, {
          frameId: fid,
          isIframeBundle: true,
          frameEl: el,
          contentRoot: innerBody,
          canonicalFrameSignature: `${metaJson}::${canonicalDoc}`,
          overrideRules: innerOverrides,
        });
      }
    } else if (!frames.has(fid)) {
      frames.set(fid, {
        frameId: fid,
        isIframeBundle: false,
        frameEl: el,
        contentRoot: el,
        canonicalFrameSignature: serializeCanonicalNode(el),
        overrideRules: {},
      });
    }
  });

  if (frames.size === 0) {
    const bodyEl = findFirstByTag(root, 'body') ?? root;
    frames.set('main', {
      frameId: 'main',
      isIframeBundle: false,
      frameEl: bodyEl,
      contentRoot: bodyEl,
      canonicalFrameSignature: serializeCanonicalNode(bodyEl),
      overrideRules: {},
    });
  }

  return { root, frames, isIframeBundleDoc, topOverrideRules };
}

function splitSelectorChain(selector: string): string[] {
  const segments: string[] = [];
  let buf = '';
  let bracketDepth = 0;
  let quote: '"' | "'" | null = null;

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
    if (ch === '[') {
      bracketDepth++;
      buf += ch;
      continue;
    }
    if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1);
      buf += ch;
      continue;
    }
    if (bracketDepth === 0 && ch === '>') {
      if (buf.trim()) {
        segments.push(buf.trim());
      }
      buf = '';
      continue;
    }
    buf += ch;
  }

  if (buf.trim()) {
    segments.push(buf.trim());
  }
  return segments;
}

interface ParsedSelectorSegment {
  tag?: string;
  id?: string;
  classes: string[];
  attrs: Array<{ name: string; value?: string }>;
  nthOfType?: number;
}

function parseSelectorSegment(seg: string): ParsedSelectorSegment {
  const parsed: ParsedSelectorSegment = { classes: [], attrs: [] };
  let rest = seg.trim();

  const nthMatch = /:nth-of-type\((\d+)\)\s*$/i.exec(rest);
  if (nthMatch) {
    parsed.nthOfType = Number(nthMatch[1]);
    rest = rest.slice(0, nthMatch.index).trim();
  }

  const attrRe = /\[([a-zA-Z0-9_-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/g;
  rest = rest.replace(attrRe, (_full, name: string, dq?: string, sq?: string, uq?: string) => {
    const value = dq ?? sq ?? uq;
    parsed.attrs.push({
      name: name.toLowerCase(),
      ...(value !== undefined ? { value: value.replace(/\\"/g, '"') } : {}),
    });
    return '';
  });

  const idMatch = /#([A-Za-z_][\w-]*)/.exec(rest);
  if (idMatch) {
    parsed.id = idMatch[1];
    rest = rest.replace(idMatch[0], '');
  }

  const classRe = /\.([A-Za-z_-][\w-]*)/g;
  rest = rest.replace(classRe, (_full, cls: string) => {
    parsed.classes.push(cls);
    return '';
  });

  const tagPart = rest.trim().toLowerCase();
  if (tagPart && tagPart !== '*') {
    parsed.tag = tagPart;
  }

  return parsed;
}

function matchesSegment(el: HtmlElementNode, seg: ParsedSelectorSegment): boolean {
  if (seg.tag && el.tag !== seg.tag) {
    return false;
  }
  if (seg.id && el.attrs.id !== seg.id) {
    return false;
  }
  if (seg.classes.length > 0) {
    const elClasses = new Set(getClassList(el));
    for (const cls of seg.classes) {
      if (!elClasses.has(cls)) return false;
    }
  }
  for (const attr of seg.attrs) {
    if (!(attr.name in el.attrs)) return false;
    if (attr.value !== undefined && el.attrs[attr.name] !== attr.value) return false;
  }
  if (seg.nthOfType !== undefined) {
    const parent = el.parent;
    if (!parent) return false;
    const sameTagSiblings = parent.children.filter(
      (c): c is HtmlElementNode => c.kind === 'element' && c.tag === el.tag,
    );
    const idx = sameTagSiblings.indexOf(el) + 1;
    if (idx !== seg.nthOfType) return false;
  }
  return true;
}

/** Match the same element paths the property panel and locks use. */
export function matchesElementPath(node: HtmlElementNode, selector: string): boolean {
  let cursor: HtmlElementNode | null = node;
  const chain = splitSelectorChain(selector);
  for (const segment of chain.reverse()) {
    if (!cursor || !matchesSegment(cursor, parseSelectorSegment(segment))) return false;
    cursor = cursor.parent;
  }
  return chain.length > 0;
}

function findElementByDcId(root: HtmlElementNode, dcId: string): HtmlElementNode | null {
  if (root.attrs['data-dc-id'] === dcId) {
    return root;
  }
  for (const child of root.children) {
    if (child.kind === 'element') {
      const hit = findElementByDcId(child, dcId);
      if (hit) return hit;
    }
  }
  return null;
}

function findDescendantCandidates(root: HtmlElementNode, seg: ParsedSelectorSegment): HtmlElementNode[] {
  const hits: HtmlElementNode[] = [];
  if (root.tag !== '#document' && matchesSegment(root, seg)) {
    hits.push(root);
  }
  walkElements(root, (el) => {
    if (matchesSegment(el, seg)) {
      hits.push(el);
    }
  });
  return hits;
}

export function findElementInFrame(
  frame: ExtractedFrame,
  entry: Pick<LockedElementEntry, 'dcId' | 'selector'>,
): HtmlElementNode | null {
  if (entry.dcId) {
    const byDc = findElementByDcId(frame.contentRoot, entry.dcId);
    if (byDc) {
      return byDc;
    }
  }

  const rawSelector = entry.selector.trim();
  if (!rawSelector || rawSelector === 'frame') {
    return frame.contentRoot;
  }

  const chain = splitSelectorChain(rawSelector).map(parseSelectorSegment);
  if (chain.length === 0) {
    return null;
  }

  const first = chain[0]!;
  // For root-relative selectors (no dcId/id anchor), prefer direct children of contentRoot first, then descendants.
  const directChildren = frame.contentRoot.children.filter(
    (c): c is HtmlElementNode => c.kind === 'element' && matchesSegment(c, first),
  );
  const candidates =
    !first.id && first.attrs.every((a) => a.name !== 'data-dc-id') && directChildren.length > 0
      ? directChildren
      : findDescendantCandidates(frame.contentRoot, first);

  for (const startNode of candidates) {
    let matches: HtmlElementNode[] = [startNode];
    for (let i = 1; i < chain.length; i++) {
      const seg = chain[i]!;
      const nextMatches: HtmlElementNode[] = [];
      for (const node of matches) {
        for (const child of node.children) {
          if (child.kind === 'element' && matchesSegment(child, seg)) {
            nextMatches.push(child);
          }
        }
      }
      matches = nextMatches;
      if (matches.length === 0) break;
    }
    if (matches.length > 0) {
      return matches[0]!;
    }
  }

  return null;
}

function extractFrameOverrideSignature(
  frame: ExtractedFrame,
  topOverrideRules: Record<string, Record<string, string>>,
): string {
  if (frame.isIframeBundle) {
    const sorted = Object.entries(frame.overrideRules)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([sel, decls]) => [
        sel,
        Object.entries(decls).sort(([a], [b]) => a.localeCompare(b)),
      ]);
    return JSON.stringify(sorted);
  }
  const safeFid = frame.frameId.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const prefix = `[data-ae-frame="${safeFid}"]`;
  const relevant = Object.entries(topOverrideRules)
    .filter(([sel]) => sel === prefix || sel.startsWith(`${prefix} `))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([sel, decls]) => [
      sel,
      Object.entries(decls).sort(([a], [b]) => a.localeCompare(b)),
    ]);
  return JSON.stringify(relevant);
}

function extractElementOverrideSignature(
  frame: ExtractedFrame,
  entry: Pick<LockedElementEntry, 'dcId' | 'selector'>,
  topOverrideRules: Record<string, Record<string, string>>,
): string {
  const matchesTargetSelector = (localSel: string): boolean => {
    if (entry.selector && (localSel === entry.selector || localSel.startsWith(`${entry.selector} `) || localSel.startsWith(`${entry.selector}>`))) {
      return true;
    }
    if (entry.dcId) {
      const safeDc = entry.dcId.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      if (localSel.includes(`[data-dc-id="${safeDc}"]`)) {
        return true;
      }
    }
    return false;
  };

  if (frame.isIframeBundle) {
    const relevant = Object.entries(frame.overrideRules)
      .filter(([sel]) => matchesTargetSelector(sel))
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([sel, decls]) => [
        sel,
        Object.entries(decls).sort(([a], [b]) => a.localeCompare(b)),
      ]);
    return JSON.stringify(relevant);
  }

  const safeFid = frame.frameId.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const prefix = `[data-ae-frame="${safeFid}"]`;
  const relevant = Object.entries(topOverrideRules)
    .filter(([sel]) => {
      if (entry.selector === 'frame' && sel === prefix) {
        return true;
      }
      if (!sel.startsWith(`${prefix} `)) {
        return false;
      }
      const localSel = sel.slice(prefix.length + 1).trim();
      return matchesTargetSelector(localSel);
    })
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([sel, decls]) => [
      sel,
      Object.entries(decls).sort(([a], [b]) => a.localeCompare(b)),
    ]);
  return JSON.stringify(relevant);
}

/**
 * Verifies that all locked frames and locked elements present in `oldHtml`
 * remain intact in `newHtml` (ignoring pure formatting/whitespace/attr-order diffs).
 */
export function assertLocksPreserved(
  oldHtml: string,
  newHtml: string,
  locks: ArtifactLocks,
): { ok: true } | { ok: false; violations: string[] } {
  if (locks.frames.length === 0 && locks.elements.length === 0) {
    return { ok: true };
  }

  const oldParsed = extractFrames(oldHtml);
  const newParsed = extractFrames(newHtml);
  const violations: string[] = [];

  for (const frameId of locks.frames) {
    const oldFrame = oldParsed.frames.get(frameId);
    if (!oldFrame) {
      continue;
    }
    const newFrame = newParsed.frames.get(frameId);
    if (!newFrame) {
      violations.push(`Frame "${frameId}" is locked and cannot be deleted or renamed.`);
      continue;
    }
    const oldOv = extractFrameOverrideSignature(oldFrame, oldParsed.topOverrideRules);
    const newOv = extractFrameOverrideSignature(newFrame, newParsed.topOverrideRules);
    if (oldFrame.canonicalFrameSignature !== newFrame.canonicalFrameSignature || oldOv !== newOv) {
      violations.push(`Frame "${frameId}" is locked and cannot be modified.`);
    }
  }

  for (const entry of locks.elements) {
    const oldFrame = oldParsed.frames.get(entry.frameId);
    if (!oldFrame) {
      continue;
    }
    const oldEl = findElementInFrame(oldFrame, entry);
    if (!oldEl) {
      continue;
    }
    const labelText = entry.label
      ? `"${entry.label}"`
      : entry.dcId
        ? `#${entry.dcId}`
        : `"${entry.selector}"`;
    const newFrame = newParsed.frames.get(entry.frameId);
    if (!newFrame) {
      violations.push(
        `Element ${labelText} in frame "${entry.frameId}" is locked (frame was removed).`,
      );
      continue;
    }
    const newEl = findElementInFrame(newFrame, entry);
    if (!newEl) {
      violations.push(
        `Element ${labelText} in frame "${entry.frameId}" is locked and cannot be deleted or re-anchored.`,
      );
      continue;
    }
    const oldSig = serializeCanonicalNode(oldEl);
    const newSig = serializeCanonicalNode(newEl);
    const oldOv = extractElementOverrideSignature(oldFrame, entry, oldParsed.topOverrideRules);
    const newOv = extractElementOverrideSignature(newFrame, entry, newParsed.topOverrideRules);
    if (oldSig !== newSig || oldOv !== newOv) {
      violations.push(
        `Element ${labelText} in frame "${entry.frameId}" is locked and cannot be modified.`,
      );
    }
  }

  return violations.length === 0 ? { ok: true } : { ok: false, violations };
}

export function updateOpeningTagAttrs(
  openTagHtml: string,
  updates: Record<string, string | undefined>,
): string {
  const entries = Object.entries(updates).filter(([, v]) => v !== undefined) as Array<
    [string, string]
  >;
  if (entries.length === 0) {
    return openTagHtml;
  }

  // Find the actual attributes. Quoted labels can themselves contain e.g. ' id="..."'.
  const start = /^<[^\s/>]+/.exec(openTagHtml)?.[0].length ?? 0;
  const end = openTagHtml.length - (openTagHtml.endsWith('/>') ? 2 : 1);
  const attrs = openTagHtml.slice(start, end);
  const replacements = new Map(entries.map(([name, value]) => [name, name + '="' + escapeHtmlAttr(value) + '"']));
  const found = new Set<string>();
  let next = openTagHtml.slice(0, start);
  let cursor = 0;
  parseTagAttributes(attrs, (name, from, to) => {
    const replacement = replacements.get(name);
    if (!replacement) return;
    next += attrs.slice(cursor, from) + replacement;
    cursor = to;
    found.add(name);
  });
  next += attrs.slice(cursor);
  for (const [name, replacement] of replacements) {
    if (!found.has(name)) next += ' ' + replacement;
  }
  return next + openTagHtml.slice(end);
}

function insertBeforeClosingBody(html: string, snippet: string): string {
  const closeBodyIdx = html.lastIndexOf('</body>');
  if (closeBodyIdx !== -1) {
    return `${html.slice(0, closeBodyIdx)}${snippet}\n${html.slice(closeBodyIdx)}`;
  }
  return `${html}\n${snippet}`;
}

/**
 * Replaces a single `[data-ae-frame]` block (native element or `.ae-iframe-frame` JSON script)
 * or appends a new frame when `createIfMissing` is true, leaving sibling frames and EDITMODE blocks untouched.
 */
export function replaceOrAppendFrameInHtml(
  artifactHtml: string,
  frameId: string,
  input: PatchArtifactFrameInput,
): { html: string; created: boolean } | null {
  const parsed = extractFrames(artifactHtml);
  const existing = parsed.frames.get(frameId);

  if (parsed.isIframeBundleDoc) {
    if (existing && existing.isIframeBundle) {
      const el = existing.frameEl;
      let prevPayload: Record<string, unknown> = {};
      try {
        prevPayload = JSON.parse(getRawTextContent(el)) as Record<string, unknown>;
      } catch {
        prevPayload = {};
      }
      const nextJson = JSON.stringify({ ...prevPayload, html: input.html }).replace(/</g, '\\u003c');
      const openTag = artifactHtml.slice(el.startOffset, el.innerStartOffset);
      const updatedOpenTag = updateOpeningTagAttrs(openTag, {
        ...(input.title !== undefined ? { 'data-ae-title': input.title } : {}),
        ...(input.note !== undefined ? { 'data-ae-note': input.note } : {}),
        ...(input.width !== undefined ? { 'data-ae-width': String(input.width) } : {}),
        ...(input.height !== undefined ? { 'data-ae-height': String(input.height) } : {}),
      });
      const closeTag = artifactHtml.slice(el.innerEndOffset, el.endOffset);
      const nextHtml =
        artifactHtml.slice(0, el.startOffset) +
        updatedOpenTag +
        nextJson +
        closeTag +
        artifactHtml.slice(el.endOffset);
      return { html: nextHtml, created: false };
    }

    if (!input.createIfMissing) {
      return null;
    }

    const encoded = JSON.stringify({ html: input.html }).replace(/</g, '\\u003c');
    const title = input.title ?? frameId;
    const width = input.width ?? 1440;
    const height = input.height ?? (width <= 480 ? 844 : 900);
    const noteAttr = input.note !== undefined ? ` data-ae-note="${escapeHtmlAttr(input.note)}"` : '';
    const scriptTag = `<script type="application/json" class="ae-iframe-frame" data-ae-frame="${escapeHtmlAttr(frameId)}" data-ae-title="${escapeHtmlAttr(title)}"${noteAttr} data-ae-width="${width}" data-ae-height="${height}">${encoded}</script>`;

    let lastIframeEnd = -1;
    for (const frame of parsed.frames.values()) {
      if (frame.isIframeBundle && frame.frameEl.endOffset > lastIframeEnd) {
        lastIframeEnd = frame.frameEl.endOffset;
      }
    }
    if (lastIframeEnd !== -1) {
      return {
        html: `${artifactHtml.slice(0, lastIframeEnd)}\n${scriptTag}${artifactHtml.slice(lastIframeEnd)}`,
        created: true,
      };
    }
    return {
      html: insertBeforeClosingBody(artifactHtml, scriptTag),
      created: true,
    };
  }

  // Native HTML artifact
  const trimmedInput = input.html.trim();
  const inputTree = parseHtmlFragment(trimmedInput);
  const topElements = inputTree.children.filter(
    (c): c is HtmlElementNode => c.kind === 'element',
  );
  const inputHasFullFrameWrapper =
    topElements.length === 1 &&
    topElements[0]!.attrs['data-ae-frame']?.trim() === frameId;

  const hasExplicitFrameEl = Boolean(
    existing && existing.frameEl.attrs['data-ae-frame']?.trim() === frameId,
  );

  if (existing && hasExplicitFrameEl) {
    const el = existing.frameEl;
    if (inputHasFullFrameWrapper) {
      const wrapper = topElements[0]!;
      const wrapperOpen = trimmedInput.slice(wrapper.startOffset, wrapper.innerStartOffset);
      const updatedWrapperOpen = updateOpeningTagAttrs(wrapperOpen, {
        ...(input.title !== undefined ? { 'data-title': input.title } : {}),
        ...(input.note !== undefined ? { 'data-note': input.note } : {}),
        ...(input.width !== undefined ? { 'data-width': String(input.width) } : {}),
        ...(input.height !== undefined ? { 'data-height': String(input.height) } : {}),
      });
      const replacement =
        updatedWrapperOpen + trimmedInput.slice(wrapper.innerStartOffset, wrapper.endOffset);
      return {
        html:
          artifactHtml.slice(0, el.startOffset) +
          replacement +
          artifactHtml.slice(el.endOffset),
        created: false,
      };
    }

    const openTag = artifactHtml.slice(el.startOffset, el.innerStartOffset);
    const updatedOpenTag = updateOpeningTagAttrs(openTag, {
      ...(input.title !== undefined ? { 'data-title': input.title } : {}),
      ...(input.note !== undefined ? { 'data-note': input.note } : {}),
      ...(input.width !== undefined ? { 'data-width': String(input.width) } : {}),
      ...(input.height !== undefined ? { 'data-height': String(input.height) } : {}),
    });
    const closeTag = artifactHtml.slice(el.innerEndOffset, el.endOffset);
    return {
      html:
        artifactHtml.slice(0, el.startOffset) +
        updatedOpenTag +
        input.html +
        closeTag +
        artifactHtml.slice(el.endOffset),
      created: false,
    };
  }

  if (!input.createIfMissing) {
    return null;
  }

  let newFrameSnippet: string;
  if (inputHasFullFrameWrapper) {
    const wrapper = topElements[0]!;
    const wrapperOpen = trimmedInput.slice(wrapper.startOffset, wrapper.innerStartOffset);
    const updatedWrapperOpen = updateOpeningTagAttrs(wrapperOpen, {
      ...(input.title !== undefined ? { 'data-title': input.title } : {}),
      ...(input.note !== undefined ? { 'data-note': input.note } : {}),
      ...(input.width !== undefined ? { 'data-width': String(input.width) } : {}),
      ...(input.height !== undefined ? { 'data-height': String(input.height) } : {}),
    });
    newFrameSnippet =
      updatedWrapperOpen + trimmedInput.slice(wrapper.innerStartOffset, wrapper.endOffset);
  } else {
    const title = input.title ?? frameId;
    const width = input.width ?? 1440;
    const height = input.height ?? (width <= 480 ? 844 : 900);
    const noteAttr = input.note !== undefined ? ` data-note="${escapeHtmlAttr(input.note)}"` : '';
    newFrameSnippet = `<section data-ae-frame="${escapeHtmlAttr(frameId)}" data-title="${escapeHtmlAttr(title)}"${noteAttr} data-width="${width}" data-height="${height}">\n${input.html}\n</section>`;
  }

  // Insert right after the last explicit [data-ae-frame] element if any exist, otherwise before </body>
  let lastNativeEnd = -1;
  for (const frame of parsed.frames.values()) {
    if (
      !frame.isIframeBundle &&
      frame.frameEl.attrs['data-ae-frame'] &&
      frame.frameEl.endOffset > lastNativeEnd
    ) {
      lastNativeEnd = frame.frameEl.endOffset;
    }
  }
  if (lastNativeEnd !== -1) {
    return {
      html: `${artifactHtml.slice(0, lastNativeEnd)}\n${newFrameSnippet}${artifactHtml.slice(lastNativeEnd)}`,
      created: true,
    };
  }

  return {
    html: insertBeforeClosingBody(artifactHtml, newFrameSnippet),
    created: true,
  };
}

function collectVisibleTextPreview(node: HtmlNode, maxChars = 90): string {
  const parts: string[] = [];
  let total = 0;

  const visit = (n: HtmlNode) => {
    if (total >= maxChars) return;
    if (n.kind === 'text') {
      const clean = decodeBasicEntities(n.text).replace(/\s+/g, ' ').trim();
      if (clean) {
        parts.push(clean);
        total += clean.length + 1;
      }
      return;
    }
    if (n.tag === 'style' || n.tag === 'script' || n.tag === 'svg') {
      return;
    }
    for (const child of n.children) {
      visit(child);
      if (total >= maxChars) break;
    }
  };

  visit(node);
  const joined = parts.join(' ').trim();
  if (!joined) return '';
  return joined.length > maxChars ? `${joined.slice(0, maxChars - 1)}…` : joined;
}

function findAllElementsByDcIdInNode(
  root: HtmlElementNode,
  dcId: string,
  acc: HtmlElementNode[] = [],
): HtmlElementNode[] {
  if (root.attrs['data-dc-id']?.trim() === dcId) {
    acc.push(root);
  }
  for (const child of root.children) {
    if (child.kind === 'element') {
      findAllElementsByDcIdInNode(child, dcId, acc);
    }
  }
  return acc;
}

function findElementByDcIdInNode(root: HtmlElementNode, dcId: string): HtmlElementNode | null {
  return findAllElementsByDcIdInNode(root, dcId)[0] ?? null;
}

export class ElementPatchError extends Error {
  readonly statusCode: 400 | 409;

  constructor(statusCode: 400 | 409, message: string) {
    super(message);
    this.name = 'ElementPatchError';
    this.statusCode = statusCode;
  }
}

/**
 * Inspect frames and semantic `data-dc-id` regions inside an Artifact HTML without
 * forcing the caller to load the full raw HTML into context.
 */
export function inspectArtifactHtmlOutline(
  artifactHtml: string,
  locks: ArtifactLocks,
  options: {
    frameId?: string;
    dcId?: string;
    query?: string;
    maxDepth?: number;
  } = {},
): {
  tailwindCompiled: boolean;
  totalHtmlBytes: number;
  frames: ArtifactFrameOutline[];
  element?: {
    frameId: string;
    dcId: string;
    tag: string;
    source?: string;
    locked: boolean;
    outerHtml: string;
    innerHtml: string;
  };
} {
  const parsed = extractFrames(artifactHtml);
  const queryLower = options.query?.trim().toLowerCase() || '';
  const maxDepth = Math.max(1, Math.min(10, options.maxDepth ?? (queryLower ? 8 : 3)));
  const lockedFrames = new Set(locks.frames);
  const lockedElementsByFrame = new Map<string, Set<string>>();
  for (const entry of locks.elements) {
    if (!entry.dcId) continue;
    let set = lockedElementsByFrame.get(entry.frameId);
    if (!set) {
      set = new Set();
      lockedElementsByFrame.set(entry.frameId, set);
    }
    set.add(entry.dcId);
  }

  const matchesQuery = (node: ArtifactOutlineNode): boolean => {
    if (!queryLower) return true;
    return (
      node.dcId.toLowerCase().includes(queryLower) ||
      Boolean(node.source && node.source.toLowerCase().includes(queryLower)) ||
      Boolean(node.textPreview && node.textPreview.toLowerCase().includes(queryLower)) ||
      Boolean(node.classes && node.classes.toLowerCase().includes(queryLower))
    );
  };

  const frames: ArtifactFrameOutline[] = [];
  let requestedElement:
    | {
        frameId: string;
        dcId: string;
        tag: string;
        source?: string;
        locked: boolean;
        outerHtml: string;
        innerHtml: string;
      }
    | undefined;

  for (const [fid, frame] of parsed.frames.entries()) {
    if (options.frameId && fid !== options.frameId) continue;

    const frameEl = frame.frameEl;
    const isFrameLocked = lockedFrames.has(fid);
    const frameLockedDcIds = lockedElementsByFrame.get(fid) ?? new Set<string>();

    const rawFrameSource = frame.isIframeBundle
      ? (() => {
          try {
            const j = JSON.parse(getRawTextContent(frameEl)) as { html?: string };
            return typeof j.html === 'string' ? j.html : '';
          } catch {
            return '';
          }
        })()
      : artifactHtml;

    const collectOutlineChildren = (
      container: HtmlElementNode,
      depth: number,
    ): ArtifactOutlineNode[] => {
      const results: ArtifactOutlineNode[] = [];
      for (const child of container.children) {
        if (child.kind !== 'element') continue;
        if (child.tag === 'script' || child.tag === 'style') continue;

        const childDcId = child.attrs['data-dc-id']?.trim();
        if (childDcId) {
          const nested = depth < maxDepth ? collectOutlineChildren(child, depth + 1) : [];
          const rawClasses = child.attrs['class']?.trim();
          const preview = collectVisibleTextPreview(child, 84);
          const elBytes = Math.max(0, child.endOffset - child.startOffset);
          const node: ArtifactOutlineNode = {
            dcId: childDcId,
            tag: child.tag,
            ...(child.attrs['data-ae-source'] ? { source: child.attrs['data-ae-source'] } : {}),
            ...(rawClasses
              ? { classes: rawClasses.length > 100 ? `${rawClasses.slice(0, 99)}…` : rawClasses }
              : {}),
            ...(preview ? { textPreview: preview } : {}),
            childCount: child.children.filter((c) => c.kind === 'element').length,
            htmlBytes: elBytes,
            ...(isFrameLocked || frameLockedDcIds.has(childDcId) ? { locked: true } : {}),
            ...(nested.length > 0 ? { children: nested } : {}),
          };
          if (!queryLower || matchesQuery(node) || nested.length > 0) {
            results.push(node);
          }
        } else {
          // Pass through anonymous layout wrappers so the outline stays compact and meaningful
          results.push(...collectOutlineChildren(child, depth));
        }
      }
      return results;
    };

    const title =
      frameEl.attrs['data-ae-title'] ||
      frameEl.attrs['data-title'] ||
      fid;
    const note = frameEl.attrs['data-ae-note'] || frameEl.attrs['data-note'];
    const width = Number(frameEl.attrs['data-ae-width'] || frameEl.attrs['data-width']) || 1440;
    const height =
      Number(frameEl.attrs['data-ae-height'] || frameEl.attrs['data-height']) ||
      (width <= 480 ? 844 : 900);
    const capturedFrom = frameEl.attrs['data-ae-captured-url'];

    frames.push({
      frameId: fid,
      title,
      ...(note ? { note } : {}),
      width,
      height,
      locked: isFrameLocked,
      ...(capturedFrom ? { capturedFrom } : {}),
      htmlBytes: Math.max(0, frameEl.endOffset - frameEl.startOffset),
      nodes: collectOutlineChildren(frame.contentRoot, 1),
    });

    if (options.dcId && !requestedElement) {
      const targetEl = findElementByDcIdInNode(frame.contentRoot, options.dcId);
      if (targetEl) {
        const outerHtml = rawFrameSource.slice(targetEl.startOffset, targetEl.endOffset);
        const innerHtml = rawFrameSource.slice(targetEl.innerStartOffset, targetEl.innerEndOffset);
        requestedElement = {
          frameId: fid,
          dcId: options.dcId,
          tag: targetEl.tag,
          ...(targetEl.attrs['data-ae-source'] ? { source: targetEl.attrs['data-ae-source'] } : {}),
          locked: isFrameLocked || frameLockedDcIds.has(options.dcId),
          outerHtml,
          innerHtml,
        };
      }
    }
  }

  return {
    tailwindCompiled: /<style\b[^>]*\bdata-ae-tailwind=["']1["']/i.test(artifactHtml),
    totalHtmlBytes: Buffer.byteLength(artifactHtml, 'utf8'),
    frames,
    ...(requestedElement ? { element: requestedElement } : {}),
  };
}

/**
 * Surgically patch a single `[data-dc-id]` element inside a `[data-ae-frame]` without
 * rewriting the surrounding DOM. Preserves sibling frames, untouched elements, and EDITMODE blocks.
 */
export function patchElementInArtifactHtml(
  artifactHtml: string,
  frameId: string,
  dcId: string,
  input: PatchArtifactElementInput,
): { html: string; mode: ElementPatchMode } | null {
  const parsed = extractFrames(artifactHtml);
  const frame = parsed.frames.get(frameId);
  if (!frame) {
    return null;
  }

  const mode: ElementPatchMode = input.mode ?? 'replace_inner';

  const html = transformFrameDocument(artifactHtml, frame, source =>
    patchElementInRawHtml(source, frame.contentRoot, dcId, mode, input),
  );
  return html === null ? null : { html, mode };
}

export function transformFrameDocument(
  artifactHtml: string,
  frame: ExtractedFrame,
  transform: (source: string) => string | null,
): string | null {
  if (!frame.isIframeBundle) return transform(artifactHtml);
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(getRawTextContent(frame.frameEl)) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (typeof payload?.html !== 'string') return null;
  const html = transform(payload.html);
  if (html === null) return null;
  const nextJson = JSON.stringify({ ...payload, html }).replace(/</g, '\\u003c');
  const el = frame.frameEl;
  return artifactHtml.slice(0, el.innerStartOffset) + nextJson + artifactHtml.slice(el.innerEndOffset);
}

function patchElementInRawHtml(
  sourceHtml: string,
  searchRoot: HtmlElementNode,
  dcId: string,
  mode: ElementPatchMode,
  input: PatchArtifactElementInput,
): string | null {
  const matches = findAllElementsByDcIdInNode(searchRoot, dcId);
  if (matches.length === 0) {
    return null;
  }
  if (matches.length > 1) {
    throw new ElementPatchError(
      409,
      `Ambiguous element target: found ${matches.length} elements with data-dc-id="${dcId}" in the target frame. Disambiguate duplicate data-dc-id values before patching.`,
    );
  }
  const target = matches[0]!;

  const rawHtml = input.html;
  const trimmedHtml = typeof rawHtml === 'string' ? rawHtml.trim() : '';

  if (
    mode === 'replace_outer' ||
    mode === 'insert_before' ||
    mode === 'insert_after' ||
    mode === 'append' ||
    mode === 'prepend'
  ) {
    if (!trimmedHtml) {
      throw new ElementPatchError(
        400,
        `Mode "${mode}" requires a non-empty "html" fragment (use mode "remove" to delete an element).`,
      );
    }
  } else if (mode === 'replace_inner') {
    if (rawHtml === undefined && input.className === undefined) {
      throw new ElementPatchError(
        400,
        'Mode "replace_inner" requires "html" and/or "className".',
      );
    }
  }

  const snippet = rawHtml ?? '';

  if (mode === 'remove') {
    return sourceHtml.slice(0, target.startOffset) + sourceHtml.slice(target.endOffset);
  }

  if (mode === 'insert_before') {
    return `${sourceHtml.slice(0, target.startOffset)}${snippet}\n${sourceHtml.slice(target.startOffset)}`;
  }

  if (mode === 'insert_after') {
    return `${sourceHtml.slice(0, target.endOffset)}\n${snippet}${sourceHtml.slice(target.endOffset)}`;
  }

  if (mode === 'replace_outer') {
    let replacement = trimmedHtml;
    // Auto-preserve data-dc-id on the replacement root element if caller omitted it
    if (replacement) {
      const frag = parseHtmlFragment(replacement);
      const topEls = frag.children.filter((c): c is HtmlElementNode => c.kind === 'element');
      if (topEls.length === 1 && !topEls[0]!.attrs['data-dc-id']) {
        const rootEl = topEls[0]!;
        const openTag = replacement.slice(rootEl.startOffset, rootEl.innerStartOffset);
        const updatedOpen = updateOpeningTagAttrs(openTag, {
          'data-dc-id': dcId,
          ...(target.attrs['data-ae-source'] && !rootEl.attrs['data-ae-source']
            ? { 'data-ae-source': target.attrs['data-ae-source'] }
            : {}),
        });
        replacement = updatedOpen + replacement.slice(rootEl.innerStartOffset);
      }
    }
    return sourceHtml.slice(0, target.startOffset) + replacement + sourceHtml.slice(target.endOffset);
  }

  // Modes that keep the target's own opening/closing tags: replace_inner, append, prepend
  const openTag = sourceHtml.slice(target.startOffset, target.innerStartOffset);
  const updatedOpenTag =
    input.className !== undefined
      ? updateOpeningTagAttrs(openTag, { class: input.className })
      : openTag;
  const closeTag = sourceHtml.slice(target.innerEndOffset, target.endOffset);
  const currentInner = sourceHtml.slice(target.innerStartOffset, target.innerEndOffset);

  let nextInner: string;
  if (mode === 'append') {
    nextInner = `${currentInner}\n${snippet}`;
  } else if (mode === 'prepend') {
    nextInner = `${snippet}\n${currentInner}`;
  } else {
    // replace_inner (or class-only edit when input.html is undefined)
    nextInner = input.html !== undefined ? snippet : currentInner;
  }

  return (
    sourceHtml.slice(0, target.startOffset) +
    updatedOpenTag +
    nextInner +
    closeTag +
    sourceHtml.slice(target.endOffset)
  );
}
