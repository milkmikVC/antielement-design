// Diff the two *saved* documents. The running iframe can contain form values,
// animation state and user changes which must never be serialized as source.
interface Target {
  frame: string;
  id?: string;
  path: number[];
  tag: string;
}

type Change =
  | { kind: 'css'; before: string; after: string }
  | { kind: 'attribute'; target: Target; name: string; before: string | null; after: string | null }
  | { kind: 'text'; target: Target; index: number; before: string; after: string }
  | { kind: 'children'; target: Target; index: number; count: number; remove: number;
      before: string; after: string };

const requiresLoad = 'script, template, iframe, object, embed, noscript, base, link, meta, [data-ae-annotation]';

function serialize(nodes: ChildNode[]) {
  const container = nodes[0]?.ownerDocument?.createElement('template');
  if (!container) return '';
  for (const node of nodes) container.content.append(node.cloneNode(true));
  return container.innerHTML;
}

function attrsEqual(a: Element, b: Element) {
  return a.attributes.length === b.attributes.length &&
    a.getAttributeNames().every(name => a.getAttribute(name) === b.getAttribute(name));
}

// In a mixed edit, changed keyed siblings can still be matched even when
// another block is inserted or removed in the same list.
function sameChild(a: ChildNode, b: ChildNode) {
  if (a.isEqualNode(b)) return true;
  if (!(a instanceof Element) || !(b instanceof Element) || a.tagName !== b.tagName) return false;
  const id = a.getAttribute('data-dc-id');
  return !!id && id === b.getAttribute('data-dc-id');
}

/**
 * Only native frame content and existing styles can change in place. Reject
 * changes to program code, template definitions and the frame layout itself.
 */
export function planCanvasPatch(before: string, after: string): Change[] | null {
  const parser = new DOMParser();
  const previous = parser.parseFromString(before, 'text/html');
  const next = parser.parseFromString(after, 'text/html');
  // Template contents live outside childNodes and isEqualNode ignores them.
  const templates = next.querySelectorAll('template');
  const oldTemplates = previous.querySelectorAll('template');
  if (oldTemplates.length !== templates.length ||
      [...oldTemplates].some((el, i) => el.outerHTML !== templates[i]?.outerHTML)) return null;

  const changes: Change[] = [];
  function visit(a: Element, b: Element, parent?: Target, index = 0): boolean {
    if (a.isEqualNode(b)) return true;
    if (a.tagName !== b.tagName || a.namespaceURI !== b.namespaceURI ||
        a.matches(requiresLoad) || b.matches(requiresLoad)) return false;
    if (a.tagName === 'STYLE') {
      if (!attrsEqual(a, b) || a.hasAttribute('data-ae-overrides')) return false;
      changes.push({ kind: 'css', before: a.textContent ?? '', after: b.textContent ?? '' });
      return true;
    }
    const frame = a.getAttribute('data-ae-frame');
    const id = a.getAttribute('data-dc-id');
    if (frame !== b.getAttribute('data-ae-frame') || id !== b.getAttribute('data-dc-id')) return false;
    let target: Target | undefined;
    if (frame) {
      if (parent || !attrsEqual(a, b)) return false;
      target = { frame, path: [], tag: a.tagName };
    } else if (parent) {
      target = id ? { frame: parent.frame, id, path: [], tag: a.tagName }
        : { ...parent, path: [...parent.path, index], tag: a.tagName };
    }
    if (!attrsEqual(a, b)) {
      if (!target) return false;
      for (const name of new Set([...a.getAttributeNames(), ...b.getAttributeNames()])) {
        const oldValue = a.getAttribute(name);
        const newValue = b.getAttribute(name);
        if (oldValue === newValue) continue;
        if (/^(on|srcdoc$|data-ae-|xmlns|is$)/i.test(name) || name.includes(':')) return false;
        changes.push({ kind: 'attribute', target, name, before: oldValue, after: newValue });
      }
    }
    const left = [...a.childNodes], right = [...b.childNodes];
    if (left.length === right.length && left.every((n, i) => n.nodeName === right[i]?.nodeName)) {
      return left.every((n, i) => {
        const other = right[i]!;
        if (n.isEqualNode(other)) return true;
        if (n instanceof Element && other instanceof Element) return visit(n, other, target, i);
        if (!target || n.nodeType !== Node.TEXT_NODE) return false;
        changes.push({ kind: 'text', target, index: i, before: n.nodeValue!, after: other.nodeValue! });
        return true;
      });
    }
    if (!target) return false;
    let first = 0, end = left.length, nextEnd = right.length;
    while (first < end && first < nextEnd && sameChild(left[first]!, right[first]!)) {
      const n = left[first]!, other = right[first]!;
      if (n instanceof Element && other instanceof Element && !visit(n, other, target, first)) return false;
      first++;
    }
    while (end > first && nextEnd > first && sameChild(left[end - 1]!, right[nextEnd - 1]!)) {
      end--;
      nextEnd--;
      const n = left[end]!, other = right[nextEnd]!;
      if (n instanceof Element && other instanceof Element && !visit(n, other, target, end)) return false;
    }
    const removed = left.slice(first, end), added = right.slice(first, nextEnd);
    const special = requiresLoad + ', [data-ae-frame]';
    if ([...removed, ...added].some(n =>
      n instanceof Element && (n.matches(special) || n.querySelector(special)),
    )) return false;
    changes.push({ kind: 'children', target, index: first, count: left.length,
      remove: removed.length, before: serialize(removed), after: serialize(added) });
    return true;
  }
  return previous.doctype?.name === next.doctype?.name &&
    visit(previous.documentElement, next.documentElement) && changes.length ? changes : null;
}

// Embedded in the sandbox runtime. Validate the entire batch against the
// current DOM before touching any node. A mismatch asks the host to reload.
export const APPLY_CANVAS_PATCH = String.raw`
  function applyCanvasPatch(changes) {
    function only(nodes) { return nodes.length === 1 ? nodes[0] : null; }
    var writes = [];
    for (const op of changes) {
      if (op.kind === 'css') {
        const sheet = only(Array.from(document.querySelectorAll('style')).filter(s => s.textContent === op.before));
        if (!sheet) return false;
        writes.push(() => { sheet.textContent = op.after; });
        continue;
      }
      const t = op.target;
      const frame = only(document.querySelectorAll('.ae-frame-body > [data-ae-frame="' + CSS.escape(t.frame) + '"]'));
      if (!frame) return false;
      let node = t.id ? only(frame.querySelectorAll('[data-dc-id="' + CSS.escape(t.id) + '"]')) : frame;
      for (const i of t.path) node = node && node.childNodes[i];
      if (!node || node.tagName !== t.tag) return false;
      if (op.kind === 'attribute') {
        if (node.getAttribute(op.name) !== op.before) return false;
        writes.push(() => op.after === null ? node.removeAttribute(op.name) : node.setAttribute(op.name, op.after));
      } else if (op.kind === 'text') {
        const text = node.childNodes[op.index];
        if (!text || text.nodeType !== Node.TEXT_NODE || text.nodeValue !== op.before) return false;
        writes.push(() => { text.nodeValue = op.after; });
      } else if (op.kind === 'children') {
        if (node.childNodes.length !== op.count) return false;
        const range = document.createRange();
        range.setStart(node, op.index);
        range.setEnd(node, op.index + op.remove);
        const snapshot = document.createElement('template');
        snapshot.content.append(range.cloneContents());
        if (snapshot.innerHTML !== op.before) return false;
        const fragment = range.createContextualFragment(op.after);
        if (fragment.querySelector('script, template, iframe, object, embed')) return false;
        writes.push(() => {
          range.deleteContents();
          range.insertNode(fragment);
        });
      } else return false;
    }
    writes.forEach(write => write());
    renderPins();
    if (selectedTarget && selectedTarget.kind === 'native' && selectedTarget.el.isConnected) {
      // Inserting siblings can change nth-of-type, and edited text can change
      // the inspector label. Recompute the selector against the same element.
      const el = selectedTarget.el;
      const rect = el.getBoundingClientRect();
      selectNativeElement(selectedTarget.frameBody, el, rect.left + rect.width / 2, rect.top + rect.height / 2);
    } else {
      updateSelectionBoxRect(true);
    }
    return true;
  }`;
