// Runs inside the sandbox. Only accept frame/component IDs, never arbitrary
// selectors or code. Report current DOM geometry, not saved HTML attributes.
export const CANVAS_VIEW_RUNTIME = String.raw`
  function measureCanvasView(request) {
    const bodies = [...worldEl.querySelectorAll('.ae-frame-body[data-frame-body]')]
      .filter(body => body.getAttribute('data-frame-body') === request.frameId);
    if (bodies.length !== 1) throw new Error('Frame not found or ambiguous on the active canvas.');
    const body = bodies[0];
    if (body.dataset.isIframe === '1') throw new Error('Embedded document frames cannot be inspected.');
    if (request.waitForFrame) {
      const skeleton = body.querySelector(':scope > .ae-frame-skeleton');
      if (body.dataset.loaded !== '1' || (skeleton && getComputedStyle(skeleton).opacity !== '0')) {
        return { pending: true };
      }
    }
    if (body.dataset.loaded !== '1') throw new Error('Frame is still loading. Retry shortly.');
    const frame = body.querySelector(':scope > [data-ae-frame]');
    if (!frame) throw new Error('The requested artboard no longer exists.');
    const matches = request.dcId
      ? [frame, ...frame.querySelectorAll('[data-dc-id]')].filter(el => el.getAttribute('data-dc-id') === request.dcId)
      : [frame];
    if (matches.length !== 1) throw new Error('Component not found or ambiguous in the requested frame.');
    let target = matches[0];
    const origin = frame.getBoundingClientRect();
    const zoom = viewport.zoom;
    const round = n => Math.round(n * 100) / 100;
    function logical(r) {
      return { x: round((r.left - origin.left) / zoom), y: round((r.top - origin.top) / zoom),
        width: round(r.width / zoom), height: round(r.height / zoom) };
    }
    function intersect(a, b) {
      const x = Math.max(a.left, b.left), y = Math.max(a.top, b.top);
      const width = Math.min(a.right, b.right) - x, height = Math.min(a.bottom, b.bottom) - y;
      return width > 0 && height > 0 ? new DOMRect(x, y, width, height) : null;
    }
    function visibleArea(el) {
      if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return null;
      let area = intersect(el.getBoundingClientRect(), origin);
      for (let parent = el.parentElement; area && parent; parent = parent.parentElement) {
        const cs = getComputedStyle(parent);
        if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') {
          area = intersect(area, parent.getBoundingClientRect());
        }
        if (parent === body) break;
      }
      return area && intersect(area, new DOMRect(0, 0, innerWidth, innerHeight));
    }

    const skip = 'script,style,template,noscript,link,meta,iframe,object,embed';
    const privateText = skip + ',input,textarea,select,[contenteditable],[role="textbox"]';
    function visibleText(el) {
      if (el.closest(privateText)) return '';
      // innerText can include textarea defaults, hidden form options and
      // user-entered editable content. Read only short, rendered text nodes.
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let text = '';
      for (let n = 0; n < 100 && text.length < 200; n++) {
        const leaf = walker.nextNode();
        if (!leaf) break;
        const piece = leaf.nodeValue.slice(0, 240).replace(/\s+/g, ' ').trim();
        if (piece && !leaf.parentElement.closest(privateText) && visibleArea(leaf.parentElement)) {
          text += (text ? ' ' : '') + piece;
        }
      }
      return text.slice(0, 200);
    }

    if (request.textQuery) {
      const needle = request.textQuery.trim().toLowerCase();
      let found;
      for (const el of frame.querySelectorAll('*')) {
        const placeholder = el.matches('input,textarea') ? el.getAttribute('placeholder') : null;
        const hit = placeholder?.toLowerCase().includes(needle) ||
          (!el.closest(privateText) && Array.from(el.childNodes).some(n =>
            n.nodeType === Node.TEXT_NODE && n.nodeValue.toLowerCase().includes(needle)));
        if (!hit || !visibleArea(el)) continue;
        if (found) throw new Error('Multiple visible matches. Use a more specific phrase or dcId.');
        found = el;
      }
      if (!found) throw new Error('No visible text or placeholder matched in this frame.');
      target = found;
    }

    let remaining = 32;
    function describe(el, depth) {
      remaining--;
      const cs = getComputedStyle(el);
      const styles = {};
      for (const key of ['display','position','color','backgroundColor','fontFamily','fontWeight',
          'fontSize','lineHeight','padding','gap','borderRadius','opacity']) {
        styles[key] = cs[key].slice(0, 128);
      }
      const children = [...el.children].filter(c => !c.matches(skip));
      const visible = Boolean(visibleArea(el));
      const item = { tag: el.localName, rect: logical(el.getBoundingClientRect()), styles,
        childCount: children.length, visible };
      const id = el.getAttribute('data-dc-id');
      if (id) item.dcId = id.slice(0, 256);
      const text = visible && visibleText(el);
      if (text) item.text = text;
      if (el.matches('input[placeholder],textarea[placeholder]')) {
        item.placeholder = el.getAttribute('placeholder').slice(0, 200);
      }
      if (children.length && depth > 0) {
        item.children = [];
        for (const child of children) {
          if (!remaining) break;
          item.children.push(describe(child, depth - 1));
        }
      }
      if (children.length > (item.children?.length || 0)) item.truncated = true;
      return item;
    }
    const node = describe(target, Math.min(3, Math.max(0, request.maxDepth ?? 1)));
    const ancestor = target.parentElement?.closest('[data-dc-id]');
    if (!node.dcId && ancestor && frame.contains(ancestor)) node.ancestorDcId = ancestor.dataset.dcId.slice(0, 256);
    if (!request.screenshot) return { node };
    let area = visibleArea(target);
    if (area && request.rect) {
      const r = request.rect;
      area = intersect(area, new DOMRect(origin.x + zoom * r.x, origin.y + zoom * r.y,
        r.width * zoom, r.height * zoom));
    }
    if (!area) throw new Error('Requested region is outside the visible viewport. Pan or zoom to the target first.');
    for (const el of document.querySelectorAll('iframe,object,embed,#ae-back-overview-btn')) {
      if (el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
          intersect(area, el.getBoundingClientRect())) {
        throw new Error('Requested area overlaps an embedded document or a canvas control.');
      }
    }
    return { node, zoom, origin: { x: origin.x, y: origin.y, width: origin.width, height: origin.height },
      area: { x: area.x, y: area.y, width: area.width, height: area.height } };
  }`;
