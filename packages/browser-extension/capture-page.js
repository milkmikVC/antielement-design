/* Antielement Design MV3 Active-Tab Serializer (runs only on explicit user click) */
(function __aeExtensionCapturePage() {
  var EXCLUDE_SELECTORS = [
    'script',
    'noscript',
    '[data-ae-ignore="1"]',
    'vite-error-overlay',
    '.session-watermark',
    '.devtools-protection-overlay',
    '#react-refresh-overlay',
    '#__next-build-watcher',
    'nextjs-portal',
  ];
  var warnings = [];

  function toKebab(str) {
    return String(str || '')
      .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
      .replace(/[^a-zA-Z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .toLowerCase()
      .slice(0, 40);
  }

  function resolveUrl(raw, baseHref) {
    if (!raw) return raw;
    var trimmed = raw.trim();
    if (
      !trimmed ||
      trimmed.startsWith('data:') ||
      trimmed.startsWith('blob:') ||
      trimmed.startsWith('#') ||
      trimmed.startsWith('about:')
    ) {
      return trimmed;
    }
    try {
      return new URL(trimmed, baseHref || window.location.href).href;
    } catch (_e) {
      return trimmed;
    }
  }

  function rewriteCssUrls(cssText, baseHref) {
    return cssText.replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, function (match, _q, rawUrl) {
      var u = (rawUrl || '').trim();
      if (!u || u.startsWith('data:') || u.startsWith('blob:') || u.startsWith('#')) {
        return match;
      }
      var abs = resolveUrl(u, baseHref);
      return 'url("' + abs.replace(/"/g, '\\"') + '")';
    });
  }

  var cssChunks = [];
  var externalStylesheetUrls = [];
  var seenSheets = new Set();

  function collectSheet(sheet) {
    if (!sheet || seenSheets.has(sheet) || sheet.disabled) return;
    seenSheets.add(sheet);
    var baseHref = sheet.href || window.location.href;
    try {
      var rules = sheet.cssRules;
      if (!rules || rules.length === 0) return;
      var chunk = [];
      for (var i = 0; i < rules.length; i++) {
        chunk.push(rules[i].cssText);
      }
      var joined = rewriteCssUrls(chunk.join('\n'), baseHref);
      if (
        sheet.media &&
        sheet.media.mediaText &&
        sheet.media.mediaText !== 'all' &&
        sheet.media.mediaText !== 'screen'
      ) {
        cssChunks.push(
          '/* __AE_SHEET_START__ */\n@media ' +
            sheet.media.mediaText +
            ' {\n' +
            joined +
            '\n}\n/* __AE_SHEET_END__ */',
        );
      } else {
        cssChunks.push('/* __AE_SHEET_START__ */\n' + joined + '\n/* __AE_SHEET_END__ */');
      }
    } catch (_err) {
      if (sheet.href) {
        externalStylesheetUrls.push(sheet.href);
      } else {
        warnings.push('Skipped an inaccessible inline stylesheet.');
      }
    }
  }

  for (var s = 0; s < document.styleSheets.length; s++) {
    collectSheet(document.styleSheets[s]);
  }
  if (document.adoptedStyleSheets && document.adoptedStyleSheets.length > 0) {
    for (var a = 0; a < document.adoptedStyleSheets.length; a++) {
      collectSheet(document.adoptedStyleSheets[a]);
    }
  }

  var SKIP_COMPONENTS = new Set([
    'Fragment', 'StrictMode', 'Suspense', 'Provider', 'Consumer', 'Context',
    'Router', 'Routes', 'Route', 'Outlet', 'Link', 'NavLink', 'Navigate',
    'Slot', 'SlotClone', 'Slottable', 'Primitive', 'Portal', 'FocusScope',
    'Presence', 'DismissableLayer', 'Popper', 'PopperAnchor', 'PopperContent',
    'TooltipProvider', 'MotionConfig', 'AnimatePresence', 'QueryClientProvider',
    'ThemeProvider', 'ErrorBoundary', 'Inner', 'Root', 'Anonymous',
  ]);

  function getReactHint(el) {
    try {
      var keys = Object.keys(el);
      var fiberKey = null;
      for (var k = 0; k < keys.length; k++) {
        if (keys[k].startsWith('__reactFiber$') || keys[k].startsWith('__reactInternalInstance$')) {
          fiberKey = keys[k];
          break;
        }
      }
      if (!fiberKey) return null;
      var fiber = el[fiberKey];
      if (!fiber) return null;

      var parentEl = el.parentElement;
      var parentFiber = parentEl ? parentEl[fiberKey] : null;
      var parentOwner = parentFiber ? parentFiber._debugOwner : null;

      var curr = fiber.return;
      var steps = 0;
      while (curr && steps < 6) {
        if (typeof curr.type === 'function' || (curr.type && typeof curr.type === 'object')) {
          var name =
            (typeof curr.type === 'function' ? curr.type.displayName || curr.type.name : '') ||
            curr.type.displayName ||
            (curr.type.render && (curr.type.render.displayName || curr.type.render.name)) ||
            (curr.type.type && (curr.type.type.displayName || curr.type.type.name)) ||
            '';
          if (name && /^[A-Z]/.test(name) && !SKIP_COMPONENTS.has(name) && !name.startsWith('Primitive.')) {
            if (parentOwner && curr === parentOwner) return null;
            var src = curr._debugSource || fiber._debugSource;
            var sourceLabel = name;
            if (src && src.fileName) {
              var parts = String(src.fileName).replace(/\\/g, '/').split('/');
              sourceLabel = parts.slice(-2).join('/') + (src.lineNumber ? ':' + src.lineNumber : '') + ' (' + name + ')';
            }
            return { name: name, source: sourceLabel };
          }
        }
        if (typeof curr.type === 'string') break;
        curr = curr.return;
        steps++;
      }
    } catch (_e) {}
    return null;
  }

  var targetRoot = document.body;
  var bodyStyleComputed = window.getComputedStyle(document.body);
  var bgColor = bodyStyleComputed.backgroundColor;
  if (!bgColor || bgColor === 'rgba(0, 0, 0, 0)' || bgColor === 'transparent') {
    bgColor = window.getComputedStyle(document.documentElement).backgroundColor || '#ffffff';
  }

  var tempMarkAttr = 'data-ae-cap-idx';
  var liveNodes = [];
  var walker = document.createTreeWalker(targetRoot, NodeFilter.SHOW_ELEMENT);
  var currLive = targetRoot;
  while (currLive) {
    var idx = liveNodes.length;
    liveNodes.push(currLive);
    currLive.setAttribute(tempMarkAttr, String(idx));
    currLive = walker.nextNode();
  }

  var clonedRoot = targetRoot.cloneNode(true);

  var usedDcIds = new Set();
  function allocDcId(base) {
    var clean = toKebab(base) || 'section';
    if (!usedDcIds.has(clean)) {
      usedDcIds.add(clean);
      return clean;
    }
    var n = 2;
    while (usedDcIds.has(clean + '-' + n)) n++;
    var finalId = clean + '-' + n;
    usedDcIds.add(finalId);
    return finalId;
  }

  var SEMANTIC_TAGS = new Set(['header', 'nav', 'main', 'aside', 'section', 'article', 'footer', 'form', 'table']);
  var LANDMARK_ROLES = new Set(['main', 'navigation', 'banner', 'complementary', 'region', 'dialog', 'tablist', 'tabpanel']);

  var nodeMeta = new Map();
  var dcIdCount = 0;
  var sourceMappedCount = 0;
  var maxExpandedScrollHeight = 0;
  var hasVisiblePasswordInput = false;

  // Pre-collect existing data-dc-id values so derived IDs never collide with them
  for (var p = 0; p < liveNodes.length; p++) {
    var preDcId = liveNodes[p].getAttribute('data-dc-id');
    if (preDcId) usedDcIds.add(preDcId);
  }

  for (var i = 0; i < liveNodes.length; i++) {
    var liveEl = liveNodes[i];
    var tag = liveEl.tagName.toLowerCase();
    var meta = {};

    if (tag === 'input') {
      var inputType = (liveEl.getAttribute('type') || liveEl.type || '').toLowerCase();
      if (inputType === 'password') {
        meta.isPasswordInput = true;
        var pwRect = liveEl.getBoundingClientRect();
        if (pwRect.width > 10 && pwRect.height > 10) hasVisiblePasswordInput = true;
      } else {
        meta.inputValue = liveEl.value;
      }
      meta.inputChecked = liveEl.checked;
    } else if (tag === 'textarea') {
      meta.textareaValue = liveEl.value;
    } else if (tag === 'select') {
      meta.selectedIndex = liveEl.selectedIndex;
    } else if (tag === 'canvas') {
      try {
        var rectC = liveEl.getBoundingClientRect();
        meta.canvasDataUrl = liveEl.toDataURL('image/png');
        meta.canvasWidth = Math.round(rectC.width) || liveEl.width || 300;
        meta.canvasHeight = Math.round(rectC.height) || liveEl.height || 150;
      } catch (_e) {
        warnings.push('Could not snapshot a tainted <canvas> element.');
      }
    } else if (tag === 'img' && liveEl.currentSrc) {
      meta.resolvedImgSrc = liveEl.currentSrc;
    }

    var cs = window.getComputedStyle(liveEl);
    var rect = liveEl.getBoundingClientRect();

    if (cs.position === 'fixed' && liveEl !== targetRoot) {
      meta.wasFixed = true;
    }

    if (
      liveEl !== targetRoot &&
      rect.height >= (window.innerHeight || 900) * 0.55 &&
      rect.width >= (window.innerWidth || 1440) * 0.5 &&
      (cs.overflowY === 'auto' ||
        cs.overflowY === 'scroll' ||
        (cs.overflowY === 'hidden' && liveEl.scrollHeight > liveEl.clientHeight + 24))
    ) {
      if (liveEl.scrollHeight > liveEl.clientHeight + 24) {
        meta.scrollExpand = true;
        var expandedBottom = Math.round(rect.top + liveEl.scrollHeight);
        if (expandedBottom > maxExpandedScrollHeight) maxExpandedScrollHeight = expandedBottom;
      } else if (
        Math.abs(rect.height - (window.innerHeight || 900)) <= 8 &&
        (cs.height === (window.innerHeight || 900) + 'px' ||
          (typeof liveEl.className === 'string' && /\bh-(?:screen|dvh|svh)\b/.test(liveEl.className)))
      ) {
        meta.scrollExpand = true;
      }
    }

    if (
      liveEl.classList &&
      (liveEl.classList.contains('recharts-responsive-container') || liveEl.classList.contains('recharts-wrapper')) &&
      rect.height > 20
    ) {
      meta.preserveHeight = Math.round(rect.height) + 'px';
    }

    if (
      cs.pointerEvents === 'none' &&
      parseFloat(cs.opacity) <= 0.05 &&
      rect.width >= window.innerWidth * 0.8 &&
      rect.height >= window.innerHeight * 0.8
    ) {
      meta.stripNode = true;
    }

    var existingDcId = liveEl.getAttribute('data-dc-id');
    var reactHint = getReactHint(liveEl);
    if (reactHint) {
      meta.aeSource = reactHint.source;
      sourceMappedCount++;
    }

    if (existingDcId) {
      usedDcIds.add(existingDcId);
      meta.dcId = existingDcId;
      dcIdCount++;
    } else if (rect.width >= 48 && rect.height >= 24 && cs.display !== 'none' && cs.visibility !== 'hidden') {
      var role = (liveEl.getAttribute('role') || '').toLowerCase();
      var ariaLabel = liveEl.getAttribute('aria-label') || '';
      var testId = liveEl.getAttribute('data-testid') || liveEl.getAttribute('data-slot') || '';
      var isStructural =
        liveEl === targetRoot ||
        SEMANTIC_TAGS.has(tag) ||
        LANDMARK_ROLES.has(role) ||
        Boolean(reactHint) ||
        Boolean(testId) ||
        Boolean(liveEl.id && /^[a-zA-Z][\w-]{1,40}$/.test(liveEl.id)) ||
        (tag === 'div' &&
          rect.width >= 200 &&
          rect.height >= 80 &&
          liveEl.children.length >= 2 &&
          typeof liveEl.className === 'string' &&
          /\b(card|panel|grid|rounded-xl|rounded-2xl|rounded-3xl|border|shadow)\b/.test(liveEl.className));

      if (isStructural) {
        var hintName =
          testId ||
          (reactHint ? reactHint.name : '') ||
          liveEl.id ||
          ariaLabel ||
          (SEMANTIC_TAGS.has(tag) ? tag : '');
        if (!hintName) {
          var heading = liveEl.querySelector(':scope > h1, :scope > h2, :scope > h3, :scope > div > h2, :scope > div > h3');
          if (heading && heading.textContent && heading.textContent.trim().length <= 28) {
            hintName = heading.textContent.trim();
          }
        }
        if (!hintName && tag === 'div') hintName = 'card-block';
        meta.dcId = allocDcId(hintName || tag);
        dcIdCount++;
      }
    }

    nodeMeta.set(String(i), meta);
    liveEl.removeAttribute(tempMarkAttr);
  }

  for (var se = 0; se < liveNodes.length; se++) {
    var seMeta = nodeMeta.get(String(se));
    if (!seMeta || !seMeta.scrollExpand) continue;
    var anc = liveNodes[se].parentElement;
    while (anc && anc !== targetRoot && anc !== document.body && anc !== document.documentElement) {
      var ancIdx = liveNodes.indexOf(anc);
      if (ancIdx >= 0) {
        var ancCs = window.getComputedStyle(anc);
        if (
          ancCs.overflowY === 'hidden' ||
          ancCs.overflowY === 'clip' ||
          ancCs.overflowY === 'auto' ||
          ancCs.overflowY === 'scroll' ||
          (typeof anc.className === 'string' && /\b(h-screen|h-dvh|h-svh|max-h-screen|overflow-hidden)\b/.test(anc.className))
        ) {
          var ancMeta = nodeMeta.get(String(ancIdx));
          if (ancMeta) ancMeta.scrollExpand = true;
        }
      }
      anc = anc.parentElement;
    }
  }

  try {
    var excluded = clonedRoot.querySelectorAll(EXCLUDE_SELECTORS.join(', '));
    for (var ex = 0; ex < excluded.length; ex++) {
      var exEl = excluded[ex];
      if (exEl && exEl !== clonedRoot && exEl.parentNode) exEl.parentNode.removeChild(exEl);
    }
  } catch (_e) {}

  var clonedAll = [clonedRoot].concat(Array.prototype.slice.call(clonedRoot.querySelectorAll('*')));
  for (var c = 0; c < clonedAll.length; c++) {
    var el = clonedAll[c];
    if (!el || !el.getAttribute) continue;
    var key = el.getAttribute(tempMarkAttr);
    el.removeAttribute(tempMarkAttr);
    var m = key !== null ? nodeMeta.get(key) : null;

    if (m && m.stripNode && el !== clonedRoot && el.parentNode) {
      el.parentNode.removeChild(el);
      continue;
    }

    var cTag = el.tagName.toLowerCase();
    if (m) {
      if (m.dcId && !el.getAttribute('data-dc-id')) el.setAttribute('data-dc-id', m.dcId);
      if (m.aeSource) el.setAttribute('data-ae-source', m.aeSource);
      if (m.wasFixed) el.setAttribute('data-ae-was-fixed', '1');
      if (m.scrollExpand) el.setAttribute('data-ae-scroll-expand', '1');
      if (m.preserveHeight) el.style.minHeight = m.preserveHeight;
      if (cTag === 'input') {
        var clonedInputType = (el.getAttribute('type') || '').toLowerCase();
        if (m.isPasswordInput || clonedInputType === 'password') {
          el.removeAttribute('value');
        } else if (typeof m.inputValue === 'string') {
          el.setAttribute('value', m.inputValue);
        }
        if (m.inputChecked) el.setAttribute('checked', '');
        else el.removeAttribute('checked');
      } else if (cTag === 'textarea' && typeof m.textareaValue === 'string') {
        el.textContent = m.textareaValue;
      } else if (cTag === 'select' && typeof m.selectedIndex === 'number') {
        var opts = el.querySelectorAll('option');
        for (var o = 0; o < opts.length; o++) {
          if (o === m.selectedIndex) opts[o].setAttribute('selected', '');
          else opts[o].removeAttribute('selected');
        }
      } else if (cTag === 'canvas' && m.canvasDataUrl && el.parentNode) {
        var img = document.createElement('img');
        img.setAttribute('src', m.canvasDataUrl);
        if (el.getAttribute('class')) img.setAttribute('class', el.getAttribute('class'));
        if (el.getAttribute('style')) img.setAttribute('style', el.getAttribute('style'));
        if (m.dcId) img.setAttribute('data-dc-id', m.dcId);
        img.style.width = m.canvasWidth + 'px';
        img.style.height = m.canvasHeight + 'px';
        el.parentNode.replaceChild(img, el);
        continue;
      } else if (cTag === 'img' && m.resolvedImgSrc) {
        el.setAttribute('src', m.resolvedImgSrc);
        el.removeAttribute('srcset');
      }
    }

    if (cTag === 'img') {
      var rawSrc = el.getAttribute('src');
      if (rawSrc && !rawSrc.startsWith('data:') && !rawSrc.startsWith('blob:')) {
        el.setAttribute('src', resolveUrl(rawSrc, window.location.href));
      }
    }
  }

  var scrollHeight = Math.max(
    document.documentElement.scrollHeight || 0,
    document.body.scrollHeight || 0,
    Math.round(targetRoot.getBoundingClientRect().height || 0),
    maxExpandedScrollHeight,
    window.innerHeight || 900,
  );

  return {
    pageTitle: document.title || '',
    finalUrl: window.location.href,
    viewportWidth: window.innerWidth || 1440,
    viewportHeight: window.innerHeight || 900,
    scrollHeight: scrollHeight,
    htmlClass: document.documentElement.className || '',
    htmlStyle: document.documentElement.getAttribute('style') || '',
    bodyClass: document.body.className || '',
    bodyStyle: document.body.getAttribute('style') || '',
    bodyComputed: {
      backgroundColor: bgColor,
      color: bodyStyleComputed.color || '#111827',
      fontFamily: bodyStyleComputed.fontFamily || 'system-ui, sans-serif',
      fontSize: bodyStyleComputed.fontSize || '14px',
      // Keep unitless line-height relative to each descendant's own font size.
      lineHeight: document.body.computedStyleMap?.().get('line-height')?.toString()
        || bodyStyleComputed.lineHeight,
    },
    capturedCss: cssChunks.join('\n\n'),
    externalStylesheetUrls: externalStylesheetUrls,
    rootHtml: clonedRoot.innerHTML,
    dcIdCount: dcIdCount,
    sourceMappedCount: sourceMappedCount,
    warnings: warnings,
    hasPasswordForm: hasVisiblePasswordInput,
  };
})();
