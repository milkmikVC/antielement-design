import {
  AE_CANVAS_BRIDGE_SCRIPT_ID,
  buildAeCanvasBridgeScript,
  isVendorMotionLibId,
  type AeMotionContext,
  type CommentAnchor,
} from '@antielement/shared';

export interface CanvasRuntimeI18nStrings {
  play: string;
  exitPlay: string;
  replay?: string;
  openFullWindow: string;
  exportArtboard: string;
  backToOverview: string;
  exitPlayAndOverview: string;
  lockPage: string;
  unlockPage: string;
  artifactLocked: string;
  lockedSuffix: string;
  agentWorking?: string;
  agentUpdated?: string;
}

export const DEFAULT_CANVAS_RUNTIME_I18N: CanvasRuntimeI18nStrings = {
  play: 'Play',
  exitPlay: 'Exit Play',
  replay: 'Replay',
  openFullWindow: 'Open full window',
  exportArtboard: 'Export artboard',
  backToOverview: '← Back to Canvas Overview',
  exitPlayAndOverview: '■ Exit Play & Overview (Esc)',
  lockPage: 'Lock artboard',
  unlockPage: 'Unlock artboard',
  artifactLocked: 'Artifact is locked',
  lockedSuffix: ' · Locked',
  agentWorking: 'Agent editing…',
  agentUpdated: 'Updated',
};

export interface CanvasViewportSnapshot {
  x: number;
  y: number;
  zoom: number;
  viewMode: 'overview' | 'single';
  singleFitMode: 'fill' | 'fit';
  focusedFrameId: string | null;
}

export interface CommentVisibility {
  showOpen: boolean;
  showResolved: boolean;
}

export interface StudioCommentPickMessage {
  type: '__studio_comment_pick';
  anchor: CommentAnchor;
  label: string;
  clientX: number;
  clientY: number;
}

export interface StudioViewportStateMessage {
  type: '__studio_viewport_state';
  x: number;
  y: number;
  zoom: number;
  focusedFrameId: string | null;
  viewMode: 'overview' | 'single';
  singleFitMode: 'fill' | 'fit';
  playingFrameId: string | null;
  frames: Array<{ id: string; title: string; width: number; height: number }>;
}

function utf8ToBase64Ts(str: string): string {
  if (typeof TextEncoder === 'function' && typeof btoa === 'function') {
    const bytes = new TextEncoder().encode(str);
    const chunks: string[] = [];
    for (let i = 0; i < bytes.length; i += 0x8000) {
      chunks.push(String.fromCharCode(...Array.from(bytes.subarray(i, i + 0x8000))));
    }
    return btoa(chunks.join(''));
  }
  return btoa(unescape(encodeURIComponent(str)));
}

const CHILD_CANVAS_BRIDGE_JS = `(function () {
  if (window.__aeChildBridgeInit) return;
  window.__aeChildBridgeInit = true;
  var activeMode = 'interact';
  var isPlaying = false;
  var allowScroll = false;
  var disallowRootSelect = false;
  var lockState = { artifactLocked: false, frameLocked: false, lockedElements: [] };
  var activeSelectedEl = null;
  var ptrDown = null;
  var middlePan = null;
  var hoverRafId = 0;
  var lastHoverPtr = null;
  var lastHoverTarget = null;
  var lastHoverSentNull = false;

  (function ensureChildBridgeStyles() {
    if (document.querySelector('style[data-ae-child-bridge-style="1"]')) return;
    var st = document.createElement('style');
    st.setAttribute('data-ae-child-bridge-style', '1');
    st.textContent =
      'html[data-ae-panning="1"], html[data-ae-panning="1"] * { cursor: grabbing !important; user-select: none !important; }\\n' +
      'html[data-ae-marquee="1"], html[data-ae-marquee="1"] * { cursor: default !important; user-select: none !important; }';
    (document.head || document.documentElement).appendChild(st);
  })();

  function rgbToHex(input) {
    var raw = (input || '').trim();
    if (!raw || raw === 'transparent') return 'transparent';
    if (raw.charAt(0) === '#') {
      if (raw.length === 4) {
        return ('#' + raw.charAt(1) + raw.charAt(1) + raw.charAt(2) + raw.charAt(2) + raw.charAt(3) + raw.charAt(3)).toLowerCase();
      }
      return raw.slice(0, 7).toLowerCase();
    }
    var m = raw.match(/^rgba?\\(\\s*([\\d.]+)[,\\s]+([\\d.]+)[,\\s]+([\\d.]+)(?:\\s*[,/]\\s*([\\d.]+))?\\s*\\)$/i);
    if (!m) return raw;
    if (m[4] !== undefined && Number(m[4]) === 0) return 'transparent';
    var h = function (v) {
      return Math.min(255, Math.max(0, Math.round(Number(v)))).toString(16).padStart(2, '0');
    };
    return '#' + h(m[1]) + h(m[2]) + h(m[3]);
  }

  function cleanPx(val, fallback) {
    var num = parseFloat(val);
    if (!Number.isFinite(num)) return fallback || '0px';
    return Number(num.toFixed(1)).toString() + 'px';
  }

  function simplifyBox(t, r, b, l) {
    var pt = cleanPx(t, '0px');
    var pr = cleanPx(r, '0px');
    var pb = cleanPx(b, '0px');
    var pl = cleanPx(l, '0px');
    if (pt === pr && pt === pb && pt === pl) return pt;
    return [pt, pr, pb, pl].join(' ');
  }

  function buildSelector(el) {
    if (!el || el === document.body || el === document.documentElement) return 'frame';
    var parts = [];
    var curr = el;
    var depth = 0;
    while (curr && curr.nodeType === 1 && curr !== document.body && curr !== document.documentElement && depth < 12) {
      var dc = curr.getAttribute('data-dc-id');
      if (dc) {
        parts.unshift('[data-dc-id="' + dc.replace(/"/g, '\\\\"') + '"]');
        break;
      }
      var seg = curr.tagName.toLowerCase();
      if (curr.id && /^[A-Za-z_][\\w-]*$/.test(curr.id)) {
        parts.unshift(seg + '#' + curr.id);
        break;
      }
      var parent = curr.parentElement;
      if (parent) {
        var siblings = Array.prototype.filter.call(parent.children, function (c) {
          return c.tagName === curr.tagName;
        });
        if (siblings.length > 1) {
          seg += ':nth-of-type(' + (siblings.indexOf(curr) + 1) + ')';
        }
      }
      parts.unshift(seg);
      curr = parent;
      depth++;
    }
    return parts.join(' > ') || 'frame';
  }

  function findDcId(el) {
    var curr = el;
    while (curr && curr.nodeType === 1 && curr !== document.documentElement) {
      var dc = curr.getAttribute('data-dc-id');
      if (dc) return dc;
      curr = curr.parentElement;
    }
    return undefined;
  }

  function resolveTarget(x, y) {
    var el = document.elementFromPoint(x, y);
    if (!el || el === document.documentElement) return document.body || el;
    return el;
  }

  function isIgnoredWrapperTag(tag) {
    return /^(script|style|link|meta|noscript|helmet|template)$/i.test(tag || '');
  }

  function isLeafContainerTag(tag) {
    return /^(img|svg|video|canvas|iframe|button|input|textarea|select|a|h1|h2|h3|h4|h5|h6|p|span|hr)$/i.test(tag || '');
  }

  function isOutermostChildContainer(el) {
    if (!el || el === document.documentElement || el === document.body) return true;
    if (!document.body || !document.body.contains(el)) return false;
    var viewW = window.innerWidth || document.documentElement.clientWidth || 1440;
    var viewH = window.innerHeight || document.documentElement.clientHeight || 900;
    var bodyRect = document.body.getBoundingClientRect();
    var refW = Math.max(1, Math.min(bodyRect.width || viewW, viewW));
    var refH = Math.max(1, Math.min(bodyRect.height || viewH, viewH));
    var curr = document.body;
    for (var depth = 0; depth < 5 && curr; depth++) {
      var visibleInFlow = [];
      for (var i = 0; i < curr.children.length; i++) {
        var child = curr.children[i];
        var tag = child.tagName ? child.tagName.toLowerCase() : '';
        if (isIgnoredWrapperTag(tag)) continue;
        var cs = window.getComputedStyle(child);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        if (cs.position === 'fixed' || cs.position === 'absolute') continue;
        var rect = child.getBoundingClientRect();
        if (cs.display !== 'contents' && (rect.width < 2 || rect.height < 2)) continue;
        visibleInFlow.push({ el: child, cs: cs, rect: rect, tag: tag });
        if (visibleInFlow.length > 1) break;
      }
      if (visibleInFlow.length !== 1) break;
      var only = visibleInFlow[0];
      if (only.cs.display === 'contents') {
        if (el === only.el) return true;
        curr = only.el;
        continue;
      }
      if (isLeafContainerTag(only.tag) || only.el.children.length === 0) break;
      if (only.rect.width < refW * 0.94 || only.rect.height < refH * 0.94) break;
      if (el === only.el) return true;
      curr = only.el;
    }
    return false;
  }

  function classifyElement(el, cs) {
    if (!el || el === document.body || el === document.documentElement) return 'box';
    var tag = el.tagName.toLowerCase();
    if (tag === 'img' || tag === 'svg' || tag === 'video' || tag === 'canvas' || tag === 'hr') {
      return 'box';
    }
    var bg = rgbToHex(cs.backgroundColor);
    var bw = parseFloat(cs.borderTopWidth) || parseFloat(cs.borderLeftWidth) || 0;
    var pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingLeft) || 0);
    var rad = parseFloat(cs.borderTopLeftRadius) || 0;
    var hasBoxVisual = (bg && bg !== 'transparent') || bw > 0 || (rad > 0 && pad > 0);
    var directText = '';
    for (var i = 0; i < el.childNodes.length; i++) {
      if (el.childNodes[i].nodeType === 3) {
        directText += el.childNodes[i].nodeValue || '';
      }
    }
    directText = directText.trim();
    var allText = (el.textContent || '').trim();
    var isTextTag = /^(h1|h2|h3|h4|h5|h6|p|span|strong|em|b|i|u|small|label|a|code|li)$/.test(tag);
    if (isTextTag && !hasBoxVisual && allText.length > 0) {
      return 'text';
    }
    if (tag === 'button' || tag === 'input' || tag === 'textarea' || (directText.length > 0 && hasBoxVisual)) {
      return 'text-box';
    }
    if (!hasBoxVisual && directText.length > 0 && el.children.length <= 2) {
      return 'text';
    }
    if (hasBoxVisual && allText.length > 0 && allText.length <= 160 && el.children.length <= 2) {
      return 'text-box';
    }
    return 'box';
  }

  function isPositiveEntranceSample(anim, el) {
    if (el && el.hasAttribute && el.hasAttribute('data-ae-enter')) return true;
    var effect = anim && anim.effect;
    if (!effect || typeof effect.getKeyframes !== 'function') return true;
    try {
      var frames = effect.getKeyframes();
      if (!Array.isArray(frames) || frames.length < 2) return true;
      var first = frames[0] || {};
      var last = frames[frames.length - 1] || {};
      var startOp = first.opacity !== undefined && first.opacity !== '' ? Number(first.opacity) : 1;
      var endOp = last.opacity !== undefined && last.opacity !== '' ? Number(last.opacity) : 1;
      if (isFinite(startOp) && isFinite(endOp)) {
        return endOp >= 0.9 && endOp >= startOp;
      }
    } catch (_e) {}
    return true;
  }

  function withSettledAnimationSample(el, readerFn) {
    if (!el || typeof el.getAnimations !== 'function') {
      return readerFn();
    }
    var running = [];
    try {
      var anims = el.getAnimations();
      for (var i = 0; i < anims.length; i++) {
        var a = anims[i];
        if (!a || a.playState !== 'running') continue;
        var timing = a.effect && typeof a.effect.getComputedTiming === 'function'
          ? a.effect.getComputedTiming()
          : (a.effect && typeof a.effect.getTiming === 'function' ? a.effect.getTiming() : null);
        var prevTime = a.currentTime;
        var delay = timing && typeof timing.delay === 'number' && isFinite(timing.delay) ? timing.delay : 0;
        var dur = timing && typeof timing.duration === 'number' && isFinite(timing.duration) ? timing.duration : 0;
        var iters = timing && typeof timing.iterations === 'number' ? timing.iterations : 1;
        var endTime = timing && typeof timing.endTime === 'number' && isFinite(timing.endTime)
          ? timing.endTime
          : (delay + dur * (isFinite(iters) && iters > 0 ? iters : 1));
        if (typeof a.pause === 'function') a.pause();
        if (isFinite(iters) && endTime > 0 && isPositiveEntranceSample(a, el)) {
          a.currentTime = endTime;
        } else {
          a.currentTime = Math.max(0, delay);
        }
        running.push({ anim: a, prevTime: prevTime });
      }
    } catch (_e) {}
    try {
      return readerFn();
    } finally {
      for (var j = 0; j < running.length; j++) {
        try {
          if (running[j].prevTime !== null && running[j].prevTime !== undefined) {
            running[j].anim.currentTime = running[j].prevTime;
          }
          if (typeof running[j].anim.play === 'function') running[j].anim.play();
        } catch (_e2) {}
      }
    }
  }

  function readComputedStyles(el) {
    return withSettledAnimationSample(el, function () {
      var cs = window.getComputedStyle(el);
      var r = el.getBoundingClientRect();
      var fs = parseFloat(cs.fontSize) || 14;
      var lh = parseFloat(cs.lineHeight);
      var ls = parseFloat(cs.letterSpacing);
      return {
        fontFamily: (cs.fontFamily || 'sans-serif').split(',')[0].replace(/['"]/g, '').trim(),
        fontWeight: String(cs.fontWeight || '400'),
        fontSize: Number(fs.toFixed(1)).toString() + 'px',
        lineHeight: Number.isFinite(lh) ? Number((lh / fs).toFixed(2)).toString() : '1.4',
        letterSpacing: Number.isFinite(ls) ? Number((ls / fs).toFixed(2)).toString() + 'em' : '0em',
        color: rgbToHex(cs.color),
        textAlign: cs.textAlign === 'start' ? 'left' : (cs.textAlign || 'left'),
        fontStyle: cs.fontStyle === 'italic' ? 'italic' : 'normal',
        textDecoration: (cs.textDecorationLine || cs.textDecoration || '').indexOf('underline') !== -1 ? 'underline' : 'none',
        backgroundColor: rgbToHex(cs.backgroundColor),
        borderWidth: cleanPx(cs.borderTopWidth, '0px'),
        borderColor: rgbToHex(cs.borderTopColor),
        borderRadius: cleanPx(cs.borderTopLeftRadius, '0px'),
        padding: simplifyBox(cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft),
        margin: simplifyBox(cs.marginTop, cs.marginRight, cs.marginBottom, cs.marginLeft),
        width: Math.round(r.width) + 'px',
        height: Math.round(r.height) + 'px',
        opacity: String(Number(parseFloat(cs.opacity || '1').toFixed(2))),
        display: cs.display || 'block',
        gap: cs.gap && cs.gap !== 'normal' ? cs.gap : '0px',
        transform: cs.transform || 'none',
        borderStyle: cs.borderTopStyle || 'none'
      };
    });
  }

  function camelToKebab(prop) {
    return prop.replace(/[A-Z]/g, function (m) { return '-' + m.toLowerCase(); });
  }

  function parseOverrideRules(cssText) {
    var out = {};
    var ruleRe = /([^{}]+)\\{([^{}]*)\\}/g;
    var m;
    while ((m = ruleRe.exec(cssText)) !== null) {
      var sel = (m[1] || '').trim();
      var body = m[2] || '';
      if (!sel) continue;
      var decls = out[sel] || {};
      var parts = body.split(';');
      for (var i = 0; i < parts.length; i++) {
        var idx = parts[i].indexOf(':');
        if (idx === -1) continue;
        var k = parts[i].slice(0, idx).trim().toLowerCase();
        var v = parts[i].slice(idx + 1).replace(/\\s*!important\\s*$/i, '').trim();
        if (k && v) decls[k] = v;
      }
      if (Object.keys(decls).length > 0) out[sel] = decls;
    }
    return out;
  }

  function serializeOverrideRules(rules) {
    var blocks = [];
    Object.keys(rules).forEach(function (sel) {
      var decls = rules[sel];
      var lines = [];
      Object.keys(decls).forEach(function (k) {
        if (decls[k]) lines.push('  ' + k + ': ' + decls[k] + ' !important;');
      });
      if (lines.length > 0) blocks.push(sel + ' {\\n' + lines.join('\\n') + '\\n}');
    });
    return blocks.join('\\n');
  }

  function applyStyleOverride(selector, patch, reset) {
    var styleEl = document.querySelector('style[data-ae-overrides="1"]');
    var rules = styleEl ? parseOverrideRules(styleEl.textContent || '') : {};
    var cssSel = selector === 'frame' ? 'body' : selector;
    if (reset) {
      delete rules[cssSel];
    } else {
      var decls = rules[cssSel] || {};
      Object.keys(patch || {}).forEach(function (rawK) {
        var k = camelToKebab(rawK).toLowerCase();
        var v = patch[rawK];
        if (v === null || v === undefined || String(v).trim() === '') delete decls[k];
        else decls[k] = String(v).trim();
      });
      if (Object.keys(decls).length === 0) delete rules[cssSel];
      else rules[cssSel] = decls;
    }
    var css = serializeOverrideRules(rules);
    if (!css) {
      if (styleEl && styleEl.parentNode) styleEl.parentNode.removeChild(styleEl);
    } else {
      if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.id = 'ae-style-overrides';
        styleEl.setAttribute('data-ae-overrides', '1');
        (document.head || document.documentElement).appendChild(styleEl);
      }
      styleEl.textContent = css;
    }
    return Boolean(rules[cssSel]);
  }

  function applyPreviewStyleOverride(selector, patch) {
    var prevEl = document.querySelector('style[data-ae-preview-overrides="1"]');
    if (!patch || typeof patch !== 'object') {
      if (prevEl && prevEl.parentNode) prevEl.parentNode.removeChild(prevEl);
      return;
    }
    var cssSel = selector === 'frame' ? 'body' : selector;
    var decls = {};
    Object.keys(patch).forEach(function (rawK) {
      var k = camelToKebab(rawK).toLowerCase();
      var v = patch[rawK];
      if (v !== null && v !== undefined && String(v).trim() !== '') {
        decls[k] = String(v).trim();
      }
    });
    var rules = {};
    if (Object.keys(decls).length > 0) {
      rules[cssSel] = decls;
    }
    var css = serializeOverrideRules(rules);
    if (!css) {
      if (prevEl && prevEl.parentNode) prevEl.parentNode.removeChild(prevEl);
      return;
    }
    if (!prevEl) {
      prevEl = document.createElement('style');
      prevEl.id = 'ae-style-preview-overrides';
      prevEl.setAttribute('data-ae-preview-overrides', '1');
    }
    prevEl.textContent = css;
    var head = document.head || document.documentElement;
    var baseOverride = document.querySelector('style[data-ae-overrides="1"]');
    if (baseOverride && baseOverride.parentNode === head) {
      if (baseOverride.nextSibling !== prevEl) {
        head.insertBefore(prevEl, baseOverride.nextSibling);
      }
    } else if (prevEl.parentNode !== head) {
      head.appendChild(prevEl);
    }
  }

  function reportChildLoadedFonts() {
    if (!document.fonts || !document.fonts.forEach) return;
    var seen = {};
    var out = [];
    document.fonts.forEach(function (f) {
      if (f.status !== 'loaded') return;
      var fam = String(f.family || '').replace(/['"]/g, '').trim();
      if (!fam || fam === 'Google Sans' || seen[fam]) return;
      seen[fam] = true;
      out.push(fam);
    });
    window.parent.postMessage({ type: '__ae_child_fonts', families: out }, '*');
  }

  function syncChildWorkspaceFonts(fontFaceCss, stylesheetUrls) {
    var head = document.head || document.documentElement;
    if (!head) return;
    var styleEl = document.querySelector('style[data-ae-workspace-fonts="1"]');
    var cssText = String(fontFaceCss || '');
    if (cssText.trim()) {
      if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.setAttribute('data-ae-workspace-fonts', '1');
        head.appendChild(styleEl);
      }
      if (styleEl.textContent !== cssText) styleEl.textContent = cssText;
    } else if (styleEl && styleEl.parentNode) {
      styleEl.parentNode.removeChild(styleEl);
    }
    var urls = Array.isArray(stylesheetUrls) ? stylesheetUrls : [];
    var desired = {};
    for (var i = 0; i < urls.length; i++) {
      if (typeof urls[i] === 'string' && /^https:\\/\\//i.test(urls[i])) desired[urls[i]] = true;
    }
    var existingLinks = document.querySelectorAll('link[data-ae-workspace-font-link="1"]');
    var present = {};
    for (var j = 0; j < existingLinks.length; j++) {
      var ln = existingLinks[j];
      var href = ln.getAttribute('href') || '';
      if (!desired[href]) {
        if (ln.parentNode) ln.parentNode.removeChild(ln);
      } else {
        present[href] = true;
      }
    }
    for (var k = 0; k < urls.length; k++) {
      var u = urls[k];
      if (!desired[u] || present[u]) continue;
      var linkEl = document.createElement('link');
      linkEl.rel = 'stylesheet';
      linkEl.href = u;
      linkEl.setAttribute('data-ae-workspace-font-link', '1');
      head.appendChild(linkEl);
    }
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(reportChildLoadedFonts).catch(function () {});
    }
    reportChildLoadedFonts();
  }

  function buildPickPayload(type, target, clientX, clientY, hasOverrides, isLocked) {
    var viewW = window.innerWidth || document.documentElement.clientWidth || 1440;
    var viewH = window.innerHeight || document.documentElement.clientHeight || 900;
    var r = target.getBoundingClientRect();
    var cs = window.getComputedStyle(target);
    var isRoot = !target || target === document.body || target === document.documentElement;
    var dcId = isRoot ? undefined : findDcId(target);
    var selector = isRoot ? 'frame' : buildSelector(target);
    var text = isRoot ? '' : (target.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 36);
    var xRatio = Math.min(1, Math.max(0, clientX / Math.max(1, viewW)));
    var yRatio = Math.min(1, Math.max(0, clientY / Math.max(1, viewH)));
    return {
      type: type,
      elementKind: classifyElement(target, cs),
      tagName: target.tagName ? target.tagName.toLowerCase() : 'div',
      dcId: dcId,
      selector: selector,
      text: text,
      xRatio: Number(xRatio.toFixed(4)),
      yRatio: Number(yRatio.toFixed(4)),
      innerX: clientX,
      innerY: clientY,
      rect: { left: r.left, top: r.top, width: r.width, height: r.height },
      viewW: viewW,
      viewH: viewH,
      isOutermost: isOutermostChildContainer(target),
      styles: readComputedStyles(target),
      hasOverrides: Boolean(hasOverrides),
      isLocked: Boolean(isLocked)
    };
  }

  function matchesChildLockEntry(el, entry) {
    if (!el || el.nodeType !== 1 || !entry) return false;
    if (entry.dcId) {
      return el.getAttribute('data-dc-id') === entry.dcId;
    }
    var sel = entry.selector || '';
    if (!sel) return false;
    if (sel === 'frame') return el === document.body;
    try {
      if (el.matches && el.matches(sel)) return true;
    } catch (_err) {}
    return buildSelector(el) === sel;
  }

  function findOutermostLockedChildAncestor(el) {
    var entries = lockState.lockedElements || [];
    if (!el || entries.length === 0) return null;
    var curr = el;
    var outermost = null;
    while (curr && curr.nodeType === 1 && curr !== document.documentElement) {
      for (var i = 0; i < entries.length; i++) {
        if (matchesChildLockEntry(curr, entries[i])) {
          outermost = curr;
          break;
        }
      }
      if (curr === document.body) break;
      curr = curr.parentElement;
    }
    return outermost;
  }

  function isInteractiveMode() {
    return !isPlaying && (activeMode === 'comment' || activeMode === 'interact');
  }

  function clearHoverNotification() {
    if (hoverRafId) {
      cancelAnimationFrame(hoverRafId);
      hoverRafId = 0;
    }
    lastHoverTarget = null;
    if (!lastHoverSentNull) {
      lastHoverSentNull = true;
      window.parent.postMessage({ type: '__ae_child_hover', rect: null }, '*');
    }
  }

  function releaseDocPointerCapture(pointerId) {
    if (typeof pointerId !== 'number') return;
    try {
      if (document.documentElement.hasPointerCapture && document.documentElement.hasPointerCapture(pointerId)) {
        document.documentElement.releasePointerCapture(pointerId);
      }
    } catch (_err) {}
  }

  function endMiddlePan() {
    if (!middlePan) return;
    var pid = middlePan.pointerId;
    middlePan = null;
    document.documentElement.removeAttribute('data-ae-panning');
    releaseDocPointerCapture(pid);
    window.parent.postMessage({ type: '__ae_child_pan_end' }, '*');
  }

  function endChildMarquee(clientX, clientY, cancelled) {
    if (!ptrDown) return;
    var down = ptrDown;
    ptrDown = null;
    document.documentElement.removeAttribute('data-ae-marquee');
    releaseDocPointerCapture(down.pointerId);
    if (!down.dragged) return;
    var viewW = window.innerWidth || document.documentElement.clientWidth || 1440;
    var viewH = window.innerHeight || document.documentElement.clientHeight || 900;
    window.parent.postMessage({
      type: '__ae_child_marquee_end',
      curX: typeof clientX === 'number' ? clientX : down.cx,
      curY: typeof clientY === 'number' ? clientY : down.cy,
      viewW: viewW,
      viewH: viewH,
      cancelled: Boolean(cancelled)
    }, '*');
  }

  function isIgnoredMarqueeEl(el) {
    if (!el || el.nodeType !== 1) return true;
    var tag = el.tagName ? el.tagName.toLowerCase() : '';
    return tag === 'script' || tag === 'style' || tag === 'link' || tag === 'meta' || tag === 'noscript';
  }

  function findLowestCommonAncestor(els, rootStop) {
    if (!els || els.length === 0) return rootStop;
    var curr = els[0];
    while (curr && curr !== rootStop) {
      var allInside = true;
      for (var i = 1; i < els.length; i++) {
        if (!curr.contains(els[i])) {
          allInside = false;
          break;
        }
      }
      if (allInside) return curr;
      curr = curr.parentElement;
    }
    return rootStop;
  }

  function pickElementInMarquee(rootEl, rect, excludeOutermost) {
    if (!rootEl) return excludeOutermost ? null : document.body;
    var all = rootEl.querySelectorAll ? Array.prototype.slice.call(rootEl.querySelectorAll('*')) : [];
    var contained = [];
    var tol = 2;
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (isIgnoredMarqueeEl(el)) continue;
      if (excludeOutermost && isOutermostChildContainer(el)) continue;
      var cs = window.getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') === 0) continue;
      var r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      if (
        r.left >= rect.left - tol &&
        r.top >= rect.top - tol &&
        r.right <= rect.right + tol &&
        r.bottom <= rect.bottom + tol
      ) {
        contained.push(el);
      }
    }
    if (contained.length > 0) {
      var topContained = contained.filter(function (el) {
        for (var j = 0; j < contained.length; j++) {
          if (contained[j] !== el && contained[j].contains(el)) return false;
        }
        return true;
      });
      if (topContained.length === 1) return topContained[0];
      if (topContained.length > 1) {
        var lca = findLowestCommonAncestor(topContained, rootEl);
        if (!excludeOutermost || (lca && !isOutermostChildContainer(lca))) return lca;
      }
    }
    var bestEl = null;
    var bestArea = Infinity;
    for (var k = 0; k < all.length; k++) {
      var cand = all[k];
      if (isIgnoredMarqueeEl(cand)) continue;
      if (excludeOutermost && isOutermostChildContainer(cand)) continue;
      var ccs = window.getComputedStyle(cand);
      if (ccs.display === 'none' || ccs.visibility === 'hidden' || parseFloat(ccs.opacity || '1') === 0) continue;
      var cr = cand.getBoundingClientRect();
      if (cr.width < 2 || cr.height < 2) continue;
      if (cr.right >= rect.left && cr.left <= rect.right && cr.bottom >= rect.top && cr.top <= rect.bottom) {
        var area = cr.width * cr.height;
        if (area < bestArea) {
          bestArea = area;
          bestEl = cand;
        }
      }
    }
    return bestEl || (excludeOutermost ? null : rootEl);
  }

  function isChildHiddenOverlayEl(el) {
    var curr = el;
    var guard = 0;
    while (curr && curr.nodeType === 1 && guard++ < 64) {
      if (curr.hidden === true) return true;
      if (curr.getAttribute) {
        if (curr.getAttribute('aria-hidden') === 'true') return true;
        if (curr.getAttribute('data-state') === 'closed') return true;
      }
      if (curr.tagName && curr.tagName.toUpperCase() === 'DIALOG' && !curr.open) return true;
      var cs = window.getComputedStyle ? window.getComputedStyle(curr) : null;
      if (cs) {
        if (cs.display === 'none' || cs.visibility === 'hidden') return true;
        if (cs.pointerEvents === 'none' && parseFloat(cs.opacity || '1') === 0) return true;
      }
      if (curr === document.body || curr === document.documentElement) break;
      curr = curr.parentElement;
    }
    return false;
  }

  function replayChildDocument(frameId) {
    try {
      window.scrollTo(0, 0);
      if (document.scrollingElement) document.scrollingElement.scrollTop = 0;
      var hosts = document.querySelectorAll ? document.querySelectorAll('[data-ae-scroll-host="1"]') : [];
      for (var h = 0; h < hosts.length; h++) hosts[h].scrollTop = 0;
    } catch (_e0) {}

    var docManaged = Boolean(
      (document.documentElement && document.documentElement.getAttribute('data-ae-replay-managed') === '1') ||
      (document.querySelector && document.querySelector('[data-ae-replay-managed="1"], [data-ae-enter]'))
    );
    if (docManaged) {
      if (window.aeCanvas && typeof window.aeCanvas.replayCss === 'function') {
        window.aeCanvas.replayCss(document);
      }
      window.dispatchEvent(new CustomEvent('antielement:replay', {
        detail: { frameId: frameId || null, preserveState: true }
      }));
      return;
    }

    var anims = document.getAnimations ? document.getAnimations() : [];
    for (var i = 0; i < anims.length; i++) {
      var a = anims[i];
      if (!a) continue;
      if (typeof CSSTransition !== 'undefined' && a instanceof CSSTransition) continue;
      if (typeof a.transitionProperty === 'string' || (a.constructor && a.constructor.name === 'CSSTransition')) continue;
      var target = a.effect && a.effect.target;
      if (!target || target.nodeType !== 1) continue;
      if (isChildHiddenOverlayEl(target)) continue;
      var timing = a.effect && typeof a.effect.getComputedTiming === 'function'
        ? a.effect.getComputedTiming()
        : (a.effect && typeof a.effect.getTiming === 'function' ? a.effect.getTiming() : null);
      var iters = timing && typeof timing.iterations === 'number' ? timing.iterations : 1;
      if (!isFinite(iters) || iters === Infinity) continue;
      if (!isPositiveEntranceSample(a, target)) continue;
      try {
        a.cancel();
        a.play();
      } catch (_e1) {}
    }
    window.dispatchEvent(new CustomEvent('antielement:replay', {
      detail: { frameId: frameId || null, preserveState: true }
    }));
  }

  function syncChildInfiniteLoopThrottle(shouldPause) {
    var anims = document.getAnimations ? document.getAnimations() : [];
    for (var i = 0; i < anims.length; i++) {
      var a = anims[i];
      if (!a) continue;
      var timing = a.effect && typeof a.effect.getComputedTiming === 'function'
        ? a.effect.getComputedTiming()
        : (a.effect && typeof a.effect.getTiming === 'function' ? a.effect.getTiming() : null);
      var iters = timing && typeof timing.iterations === 'number' ? timing.iterations : 1;
      if (isFinite(iters) && iters !== Infinity) continue;
      if (shouldPause) {
        if (a.playState === 'running' && !a.__aePausedByHost) {
          a.__aePausedByHost = true;
          try { a.pause(); } catch (_e) {}
        }
      } else if (a.__aePausedByHost) {
        a.__aePausedByHost = false;
        try { a.play(); } catch (_e2) {}
      }
    }
  }

  window.addEventListener('message', function (event) {
    var data = event.data;
    if (!data || typeof data !== 'object') return;
    if (data.type === '__ae_child_set_mode') {
      activeMode = data.mode === 'hand' || data.mode === 'comment' ? data.mode : 'interact';
      isPlaying = Boolean(data.playing);
      allowScroll = Boolean(data.allowScroll);
      disallowRootSelect = Boolean(data.disallowRootSelect);
      if (document.documentElement) {
        document.documentElement.setAttribute('data-ae-context', isPlaying ? 'playing' : 'overview-edit');
      }
      if (ptrDown && ptrDown.dragged) {
        endChildMarquee(ptrDown.cx, ptrDown.cy, true);
      } else {
        ptrDown = null;
      }
      if (disallowRootSelect && activeMode === 'interact' && lastHoverTarget && isOutermostChildContainer(lastHoverTarget)) {
        clearHoverNotification();
      } else {
        lastHoverTarget = null;
      }
      document.documentElement.style.cursor = !isPlaying && activeMode === 'comment'
        ? 'crosshair'
        : (!isPlaying && activeMode === 'interact' ? 'default' : '');
      if (isPlaying || activeMode !== 'interact') {
        activeSelectedEl = null;
      }
      if (isPlaying || activeMode === 'hand') {
        clearHoverNotification();
      }
    } else if (data.type === '__ae_child_clear_active_el') {
      activeSelectedEl = null;
    } else if (data.type === '__ae_child_set_locks') {
      lockState = {
        artifactLocked: Boolean(data.artifactLocked),
        frameLocked: Boolean(data.frameLocked),
        lockedElements: Array.isArray(data.lockedElements) ? data.lockedElements : []
      };
      if (lockState.artifactLocked || lockState.frameLocked) {
        clearHoverNotification();
      } else {
        lastHoverTarget = null;
      }
    } else if (data.type === '__ae_child_marquee_select') {
      if (!isInteractiveMode() || activeMode !== 'interact') return;
      if (lockState.artifactLocked || lockState.frameLocked) {
        window.parent.postMessage({ type: '__ae_child_clear_selection' }, '*');
        return;
      }
      var viewW = window.innerWidth || document.documentElement.clientWidth || 1440;
      var viewH = window.innerHeight || document.documentElement.clientHeight || 900;
      var target = document.body;
      var cx = viewW / 2;
      var cy = viewH / 2;
      if (disallowRootSelect || !data.selectRoot) {
        var x1 = Math.max(0, Math.min(viewW, Number(data.x1Ratio || 0) * viewW));
        var y1 = Math.max(0, Math.min(viewH, Number(data.y1Ratio || 0) * viewH));
        var x2 = Math.max(0, Math.min(viewW, Number(data.x2Ratio || 0) * viewW));
        var y2 = Math.max(0, Math.min(viewH, Number(data.y2Ratio || 0) * viewH));
        var localRect = {
          left: Math.min(x1, x2),
          top: Math.min(y1, y2),
          right: Math.max(x1, x2),
          bottom: Math.max(y1, y2)
        };
        target = pickElementInMarquee(document.body, localRect, disallowRootSelect);
        var mLockedAnc = target ? findOutermostLockedChildAncestor(target) : null;
        if (mLockedAnc) {
          target = mLockedAnc;
        } else if (disallowRootSelect && (!target || isOutermostChildContainer(target))) {
          window.parent.postMessage({ type: '__ae_child_clear_selection' }, '*');
          return;
        }
        target = target || document.body;
        var tr = target.getBoundingClientRect();
        cx = tr.left + tr.width / 2;
        cy = tr.top + tr.height / 2;
      } else {
        var rootLockedAnc = findOutermostLockedChildAncestor(target);
        if (rootLockedAnc) target = rootLockedAnc;
      }
      var finalLockedAnc = findOutermostLockedChildAncestor(target);
      if (finalLockedAnc) target = finalLockedAnc;
      activeSelectedEl = (!target || target === document.body || target === document.documentElement) ? null : target;
      var sel = (!target || target === document.body || target === document.documentElement) ? 'frame' : buildSelector(target);
      var styleEl = document.querySelector('style[data-ae-overrides="1"]');
      var rules = styleEl ? parseOverrideRules(styleEl.textContent || '') : {};
      var hasOv = Boolean(rules[sel === 'frame' ? 'body' : sel]);
      window.parent.postMessage(buildPickPayload('__ae_child_select', target, cx, cy, hasOv, Boolean(finalLockedAnc)), '*');
    } else if (
      data.type === '__ae_child_apply_style' ||
      data.type === '__ae_child_reset_style' ||
      data.type === '__ae_child_refresh_selection'
    ) {
      var isRefresh = data.type === '__ae_child_refresh_selection';
      var reset = data.type === '__ae_child_reset_style';
      var selKey = data.selector || 'frame';
      var hasOv = false;
      if (isRefresh) {
        var curStyleEl = document.querySelector('style[data-ae-overrides="1"]');
        var curRules = curStyleEl ? parseOverrideRules(curStyleEl.textContent || '') : {};
        hasOv = Boolean(curRules[selKey === 'frame' ? 'body' : selKey]);
      } else {
        hasOv = applyStyleOverride(selKey, data.patch || {}, reset);
      }
      var target = data.selector && data.selector !== 'frame'
        ? document.querySelector(data.selector)
        : document.body;
      if (target) {
        var r = target.getBoundingClientRect();
        var viewW = window.innerWidth || document.documentElement.clientWidth || 1440;
        var viewH = window.innerHeight || document.documentElement.clientHeight || 900;
        window.parent.postMessage({
          type: '__ae_child_selection_updated',
          selector: data.selector || 'frame',
          rect: { left: r.left, top: r.top, width: r.width, height: r.height },
          viewW: viewW,
          viewH: viewH,
          styles: readComputedStyles(target),
          hasOverrides: hasOv
        }, '*');
      }
    } else if (data.type === '__ae_child_preview_style') {
      applyPreviewStyleOverride(data.selector || 'frame', data.patch || null);
    } else if (data.type === '__ae_child_sync_fonts') {
      syncChildWorkspaceFonts(data.fontFaceCss || '', data.stylesheetUrls || []);
    } else if (data.type === '__studio_apply_tweaks' && data.edits && typeof data.edits === 'object') {
      var cRootStyle = document.documentElement.style;
      Object.keys(data.edits).forEach(function (k) {
        var v = data.edits[k];
        if (v === null || v === undefined) return;
        var cssV = typeof v === 'number' && /radius|gap|padding|size/i.test(k) ? v + 'px' : String(v);
        cRootStyle.setProperty('--tweak-' + k, cssV);
        cRootStyle.setProperty('--' + k, cssV);
      });
      window.dispatchEvent(new CustomEvent('antielement:tweaks', { detail: data.edits }));
    } else if (data.type === '__ae_child_replay') {
      replayChildDocument(data.frameId);
    } else if (data.type === '__ae_child_set_throttle') {
      if (document.documentElement) {
        document.documentElement.setAttribute('data-ae-in-viewport', data.inViewport === false ? '0' : '1');
        if (data.interacting) {
          document.documentElement.setAttribute('data-ae-canvas-interacting', '1');
        } else {
          document.documentElement.removeAttribute('data-ae-canvas-interacting');
        }
      }
      syncChildInfiniteLoopThrottle(Boolean(data.paused));
    } else if (data.type === '__ae_child_collect_skeleton') {
      var blocks = [];
      try {
        var rootEl = document.body;
        if (rootEl) {
          var viewW = document.documentElement.scrollWidth || window.innerWidth || 1440;
          var viewH = Math.max(document.documentElement.scrollHeight || 0, rootEl.scrollHeight || 0, window.innerHeight || 900);
          var seen = [];
          function overlapsChild(x, y, w, h, kind) {
            for (var si = 0; si < seen.length; si++) {
              var s = seen[si];
              if (s.kind !== kind) continue;
              var ix = Math.max(0, Math.min(x + w, s.x + s.w) - Math.max(x, s.x));
              var iy = Math.max(0, Math.min(y + h, s.y + s.h) - Math.max(y, s.y));
              var inter = ix * iy;
              var minArea = Math.max(1, Math.min(w * h, s.w * s.h));
              if (inter / minArea > 0.55) return true;
            }
            return false;
          }
          function pushChildBlock(kind, x, y, w, h, r) {
            if (blocks.length >= 36 || w < 24 || h < 10) return;
            var rx = Math.round(x), ry = Math.round(y), rw = Math.round(w), rh = Math.round(h);
            if (overlapsChild(rx, ry, rw, rh, kind)) return;
            var b = { kind: kind, x: rx, y: ry, w: rw, h: rh, r: Math.max(4, Math.round(r || 6)) };
            seen.push(b);
            blocks.push(b);
          }
          function emitMacroCardChild(x, y, w, h, rad) {
            pushChildBlock('surface', x, y, w, h, Math.max(8, rad));
            var pad = Math.min(18, Math.max(10, Math.round(Math.min(w, h) * 0.08)));
            var iw = w - pad * 2;
            var ih = h - pad * 2;
            if (iw < 40 || ih < 24) return;
            if (h >= 150) {
              var mediaH = Math.round(ih * 0.58);
              pushChildBlock('media', x + pad, y + pad, iw, mediaH, Math.max(6, rad - 3));
              var ty = y + pad + mediaH + 14;
              if (ty + 14 <= y + h - pad) {
                pushChildBlock('heading', x + pad, ty, Math.round(iw * 0.58), 13, 4);
              }
              if (ty + 32 <= y + h - pad) {
                pushChildBlock('text', x + pad, ty + 22, Math.round(iw * 0.36), 10, 4);
              }
            } else {
              var cy = y + Math.round((h - 12) / 2);
              pushChildBlock('heading', x + pad, cy, Math.round(iw * 0.34), 12, 4);
              if (iw >= 260) {
                pushChildBlock('text', x + pad + Math.round(iw * 0.44), cy + 1, Math.round(iw * 0.22), 10, 4);
                pushChildBlock('control', x + w - pad - Math.min(92, Math.round(iw * 0.16)), cy - 3, Math.min(92, Math.round(iw * 0.16)), 18, 6);
              }
            }
          }
          function walkChild(el, depth) {
            if (!el || el.nodeType !== 1 || blocks.length >= 36 || depth > 8) return;
            var tag = el.tagName ? el.tagName.toLowerCase() : '';
            if (/^(script|style|link|meta|noscript|template|head|br|wbr|option|svg)$/.test(tag)) return;
            var cs = window.getComputedStyle(el);
            if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.05) return;
            var rect = el.getBoundingClientRect();
            var x = rect.left + (window.scrollX || 0);
            var y = rect.top + (window.scrollY || 0);
            var w = rect.width;
            var h = rect.height;
            if (w < 44 || h < 18 || y > viewH + 40 || x > viewW + 40) return;
            var rad = Math.min(Math.round(parseFloat(cs.borderTopLeftRadius) || 0), Math.round(Math.min(w, h) / 2));
            var isFullWrap = w >= viewW * 0.94 && h >= viewH * 0.88;
            var bg = cs.backgroundColor || '';
            var hasBg = Boolean(bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)');
            var hasBorder = (parseFloat(cs.borderTopWidth) || 0) >= 0.5 || (parseFloat(cs.borderBottomWidth) || 0) >= 0.5 || (parseFloat(cs.borderLeftWidth) || 0) >= 0.5;
            var hasShadow = Boolean(cs.boxShadow && cs.boxShadow !== 'none');
            var hasCardLook = hasBg || hasBorder || hasShadow;

            if ((tag === 'header' || tag === 'nav') && w >= viewW * 0.5 && h <= 108) {
              pushChildBlock('surface', x, y, w, h, rad);
              var nh = Math.round((h - 14) / 2);
              pushChildBlock('heading', x + 20, y + nh, Math.min(180, Math.round(w * 0.16)), 14, 5);
              pushChildBlock('control', x + w - 130, y + nh - 2, 108, 18, 6);
              return;
            }
            if (tag === 'aside' && w <= viewW * 0.34 && h >= 240) {
              pushChildBlock('surface', x, y, w, h, rad);
              for (var si = 0; si < 5; si++) {
                var sy = y + 24 + si * 34;
                if (sy + 14 > y + h - 16) break;
                pushChildBlock('text', x + 18, sy, Math.round((w - 36) * (si === 0 ? 0.72 : si % 2 ? 0.84 : 0.62)), 12, 4);
              }
              return;
            }
            if (tag === 'tr' && w >= viewW * 0.45 && h >= 32 && h <= 110) {
              emitMacroCardChild(x, y, w, h, rad || 6);
              return;
            }
            if (!isFullWrap && hasCardLook && w >= 120 && h >= 52 && ((w <= viewW * 0.62 && h <= 460) || (h <= 110 && w <= viewW * 0.96))) {
              emitMacroCardChild(x, y, w, h, rad || 10);
              return;
            }
            if (!isFullWrap && (tag === 'img' || tag === 'video' || tag === 'canvas') && w >= 80 && h >= 60) {
              pushChildBlock('media', x, y, w, h, Math.max(6, rad));
              return;
            }
            if (!isFullWrap && /^h[1-3]$/.test(tag) && w >= 60 && h <= 72) {
              pushChildBlock('heading', x, y + Math.round(h * 0.18), Math.min(w, Math.round(viewW * 0.48)), Math.max(12, Math.min(22, Math.round(h * 0.58))), 5);
              return;
            }
            for (var k = 0; k < el.children.length; k++) {
              walkChild(el.children[k], depth + 1);
            }
          }
          walkChild(rootEl, 0);
        }
      } catch (_e) {}
      window.parent.postMessage({ type: '__ae_child_skeleton_rects', blocks: blocks }, '*');
    }
  });

  function flushChildHover() {
    hoverRafId = 0;
    if (!isInteractiveMode() || !lastHoverPtr) return;
    if (lockState.artifactLocked || lockState.frameLocked) {
      lastHoverTarget = null;
      if (!lastHoverSentNull) {
        lastHoverSentNull = true;
        window.parent.postMessage({ type: '__ae_child_hover', rect: null }, '*');
      }
      return;
    }
    var target = resolveTarget(lastHoverPtr.x, lastHoverPtr.y);
    var lockedAnc = target ? findOutermostLockedChildAncestor(target) : null;
    if (lockedAnc) {
      target = lockedAnc;
    }
    if (!target || (!lockedAnc && disallowRootSelect && activeMode === 'interact' && isOutermostChildContainer(target))) {
      lastHoverTarget = null;
      if (!lastHoverSentNull) {
        lastHoverSentNull = true;
        window.parent.postMessage({ type: '__ae_child_hover', rect: null }, '*');
      }
      return;
    }
    if (target === lastHoverTarget && !lastHoverSentNull) {
      return;
    }
    lastHoverTarget = target;
    lastHoverSentNull = false;
    var r = target.getBoundingClientRect();
    window.parent.postMessage({
      type: '__ae_child_hover',
      rect: { left: r.left, top: r.top, width: r.width, height: r.height },
      viewW: window.innerWidth || document.documentElement.clientWidth || 1440,
      viewH: window.innerHeight || document.documentElement.clientHeight || 900
    }, '*');
  }

  document.addEventListener('pointermove', function (e) {
    if (middlePan) {
      if ((e.buttons & 4) === 0) {
        endMiddlePan();
        return;
      }
      var dx = e.screenX - middlePan.lx;
      var dy = e.screenY - middlePan.ly;
      middlePan.lx = e.screenX;
      middlePan.ly = e.screenY;
      if (dx !== 0 || dy !== 0) {
        window.parent.postMessage({ type: '__ae_child_pan_delta', dx: dx, dy: dy }, '*');
      }
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (!isInteractiveMode()) return;
    if (ptrDown && activeMode === 'interact') {
      if ((e.buttons & 1) === 0) {
        endChildMarquee(e.clientX, e.clientY, false);
        return;
      }
      var viewW = window.innerWidth || document.documentElement.clientWidth || 1440;
      var viewH = window.innerHeight || document.documentElement.clientHeight || 900;
      if (!ptrDown.dragged) {
        var dist = Math.hypot(e.screenX - ptrDown.sx, e.screenY - ptrDown.sy);
        if (dist >= 5) {
          ptrDown.dragged = true;
          clearHoverNotification();
          document.documentElement.setAttribute('data-ae-marquee', '1');
          try {
            document.documentElement.setPointerCapture(ptrDown.pointerId);
          } catch (_err) {}
          window.parent.postMessage({
            type: '__ae_child_marquee_start',
            startX: ptrDown.cx,
            startY: ptrDown.cy,
            curX: e.clientX,
            curY: e.clientY,
            viewW: viewW,
            viewH: viewH
          }, '*');
        }
        return;
      }
      window.parent.postMessage({
        type: '__ae_child_marquee_move',
        curX: e.clientX,
        curY: e.clientY,
        viewW: viewW,
        viewH: viewH
      }, '*');
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    lastHoverPtr = { x: e.clientX, y: e.clientY };
    if (!hoverRafId) {
      hoverRafId = requestAnimationFrame(flushChildHover);
    }
  }, true);

  document.addEventListener('pointerleave', function () {
    if (!isInteractiveMode() || middlePan || (ptrDown && ptrDown.dragged)) return;
    lastHoverPtr = null;
    clearHoverNotification();
  }, true);

  document.addEventListener('pointerdown', function (e) {
    if (e.button !== 2) {
      window.parent.postMessage({ type: '__ae_child_dismiss_context_menu' }, '*');
    }
    if (e.button === 1) {
      e.preventDefault();
      e.stopPropagation();
      clearHoverNotification();
      if (ptrDown && ptrDown.dragged) {
        endChildMarquee(e.clientX, e.clientY, true);
      } else {
        ptrDown = null;
      }
      middlePan = {
        pointerId: e.pointerId,
        lx: e.screenX,
        ly: e.screenY
      };
      document.documentElement.setAttribute('data-ae-panning', '1');
      try {
        document.documentElement.setPointerCapture(e.pointerId);
      } catch (_err) {}
      window.parent.postMessage({ type: '__ae_child_pan_start' }, '*');
      return;
    }
    if (!isInteractiveMode()) return;
    if (e.button === 0) {
      ptrDown = {
        pointerId: e.pointerId,
        sx: e.screenX,
        sy: e.screenY,
        cx: e.clientX,
        cy: e.clientY,
        dragged: false
      };
    }
    e.preventDefault();
    e.stopPropagation();
  }, true);

  document.addEventListener('mousedown', function (e) {
    if (e.button === 1) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (!isInteractiveMode()) return;
    e.preventDefault();
    e.stopPropagation();
  }, true);

  document.addEventListener('auxclick', function (e) {
    if (e.button === 1) {
      e.preventDefault();
      e.stopPropagation();
    }
  }, true);

  document.addEventListener('pointerup', function (e) {
    if (middlePan && (e.button === 1 || e.pointerId === middlePan.pointerId)) {
      e.preventDefault();
      e.stopPropagation();
      endMiddlePan();
      return;
    }
    if (!isInteractiveMode() || e.button !== 0) return;
    var down = ptrDown;
    e.preventDefault();
    e.stopPropagation();
    if (!down) return;
    if (down.dragged) {
      endChildMarquee(e.clientX, e.clientY, false);
      return;
    }
    ptrDown = null;
    var target = resolveTarget(e.clientX, e.clientY);
    if (!target) return;
    if (activeMode === 'comment') {
      if (lockState.artifactLocked || lockState.frameLocked) {
        window.parent.postMessage({
          type: '__ae_child_lock_blocked',
          scope: lockState.artifactLocked ? 'artifact' : 'frame'
        }, '*');
        return;
      }
      var commentLockedAnc = findOutermostLockedChildAncestor(target);
      if (commentLockedAnc) {
        window.parent.postMessage({
          type: '__ae_child_lock_blocked',
          scope: 'element'
        }, '*');
        return;
      }
      window.parent.postMessage(buildPickPayload('__ae_child_pick', target, e.clientX, e.clientY, false, false), '*');
    } else if (activeMode === 'interact') {
      if (lockState.artifactLocked || lockState.frameLocked) {
        window.parent.postMessage({ type: '__ae_child_clear_selection' }, '*');
        return;
      }
      var lockedAnc = findOutermostLockedChildAncestor(target);
      if (lockedAnc) {
        target = lockedAnc;
      } else if (disallowRootSelect && isOutermostChildContainer(target)) {
        activeSelectedEl = null;
        window.parent.postMessage({ type: '__ae_child_clear_selection' }, '*');
        return;
      }
      activeSelectedEl = (!target || target === document.body || target === document.documentElement) ? null : target;
      var sel = (!target || target === document.body || target === document.documentElement) ? 'frame' : buildSelector(target);
      var styleEl = document.querySelector('style[data-ae-overrides="1"]');
      var rules = styleEl ? parseOverrideRules(styleEl.textContent || '') : {};
      var hasOv = Boolean(rules[sel === 'frame' ? 'body' : sel]);
      window.parent.postMessage(buildPickPayload('__ae_child_select', target, e.clientX, e.clientY, hasOv, Boolean(lockedAnc)), '*');
    }
  }, true);

  document.addEventListener('contextmenu', function (e) {
    if (isPlaying || activeMode !== 'interact') return;
    e.preventDefault();
    e.stopPropagation();
    var viewW = window.innerWidth || document.documentElement.clientWidth || 1440;
    var viewH = window.innerHeight || document.documentElement.clientHeight || 900;
    var frameStyles = document.body ? readComputedStyles(document.body) : undefined;
    if (lockState.artifactLocked || lockState.frameLocked) {
      activeSelectedEl = null;
      window.parent.postMessage({
        type: '__ae_child_context_menu',
        targetKind: lockState.artifactLocked ? 'artifact' : 'frame',
        frameStyles: frameStyles,
        innerX: e.clientX,
        innerY: e.clientY,
        viewW: viewW,
        viewH: viewH
      }, '*');
      return;
    }
    var target = resolveTarget(e.clientX, e.clientY);
    if (
      activeSelectedEl &&
      activeSelectedEl.isConnected &&
      activeSelectedEl !== document.body &&
      activeSelectedEl !== document.documentElement &&
      target &&
      (activeSelectedEl === target || activeSelectedEl.contains(target))
    ) {
      var chosen = activeSelectedEl;
      var lockedAnc = findOutermostLockedChildAncestor(chosen);
      if (lockedAnc) {
        chosen = lockedAnc;
      }
      var sel = (!chosen || chosen === document.body || chosen === document.documentElement) ? 'frame' : buildSelector(chosen);
      var styleEl = document.querySelector('style[data-ae-overrides="1"]');
      var rules = styleEl ? parseOverrideRules(styleEl.textContent || '') : {};
      var hasOv = Boolean(rules[sel === 'frame' ? 'body' : sel]);
      window.parent.postMessage({
        type: '__ae_child_context_menu',
        targetKind: 'element',
        pick: buildPickPayload('__ae_child_select', chosen, e.clientX, e.clientY, hasOv, Boolean(lockedAnc)),
        canMoveFirst: Boolean(chosen.previousElementSibling),
        canMoveLast: Boolean(chosen.nextElementSibling),
        outerHtml: chosen.outerHTML,
        innerX: e.clientX,
        innerY: e.clientY,
        viewW: viewW,
        viewH: viewH
      }, '*');
      return;
    }
    activeSelectedEl = null;
    window.parent.postMessage({
      type: '__ae_child_context_menu',
      targetKind: 'frame',
      frameStyles: frameStyles,
      innerX: e.clientX,
      innerY: e.clientY,
      viewW: viewW,
      viewH: viewH
    }, '*');
  }, true);

  document.addEventListener('pointercancel', function (e) {
    if (middlePan && e.pointerId === middlePan.pointerId) {
      endMiddlePan();
    }
    if (ptrDown && ptrDown.pointerId === e.pointerId) {
      if (ptrDown.dragged) {
        endChildMarquee(e.clientX, e.clientY, true);
      } else {
        ptrDown = null;
      }
    }
  }, true);

  window.addEventListener('blur', function () {
    endMiddlePan();
    if (ptrDown) {
      if (ptrDown.dragged) {
        endChildMarquee(ptrDown.cx, ptrDown.cy, true);
      } else {
        ptrDown = null;
      }
    }
  });

  document.addEventListener('click', function (e) {
    if (!isInteractiveMode()) return;
    e.preventDefault();
    e.stopPropagation();
  }, true);

  function canChildScrollInDirection(startEl, deltaX, deltaY) {
    var el = startEl && startEl.nodeType === 1 ? startEl : (startEl && startEl.parentElement ? startEl.parentElement : null);
    var scrollEl = document.scrollingElement || document.documentElement || document.body;
    while (el) {
      var isRootScrollEl = el === scrollEl || el === document.documentElement || el === document.body;
      var cs = window.getComputedStyle ? window.getComputedStyle(el) : null;
      var oy = cs ? cs.overflowY : '';
      var ox = cs ? cs.overflowX : '';
      var allowY = isRootScrollEl
        ? (oy !== 'hidden' && oy !== 'clip')
        : (oy === 'auto' || oy === 'scroll' || oy === 'overlay');
      var allowX = isRootScrollEl
        ? (ox !== 'hidden' && ox !== 'clip')
        : (ox === 'auto' || ox === 'scroll' || ox === 'overlay');
      if (allowY && Math.abs(deltaY) > 0 && el.scrollHeight > el.clientHeight + 1) {
        if (deltaY > 0 && el.scrollTop + el.clientHeight < el.scrollHeight - 1) return true;
        if (deltaY < 0 && el.scrollTop > 1) return true;
      }
      if (allowX && Math.abs(deltaX) > 0 && el.scrollWidth > el.clientWidth + 1) {
        if (deltaX > 0 && el.scrollLeft + el.clientWidth < el.scrollWidth - 1) return true;
        if (deltaX < 0 && el.scrollLeft > 1) return true;
      }
      if (el === scrollEl) break;
      el = el.parentElement;
    }
    return false;
  }

  document.addEventListener('wheel', function (e) {
    var dx = Number(e.deltaX || 0);
    var dy = Number(e.deltaY || 0);
    if (isPlaying) {
      if (!e.ctrlKey && !e.metaKey && canChildScrollInDirection(e.target, dx, dy)) {
        window.parent.postMessage({ type: '__ae_child_dismiss_context_menu' }, '*');
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      window.parent.postMessage({
        type: '__ae_child_wheel',
        deltaX: dx,
        deltaY: dy,
        ctrlKey: Boolean(e.ctrlKey),
        metaKey: Boolean(e.metaKey),
        innerX: e.clientX,
        innerY: e.clientY,
        viewW: window.innerWidth || document.documentElement.clientWidth || 1440,
        viewH: window.innerHeight || document.documentElement.clientHeight || 900
      }, '*');
      return;
    }
    if (!isInteractiveMode()) return;
    if (allowScroll && !e.ctrlKey && !e.metaKey) {
      lastHoverTarget = null;
      window.parent.postMessage({ type: '__ae_child_dismiss_context_menu' }, '*');
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    window.parent.postMessage({
      type: '__ae_child_wheel',
      deltaX: dx,
      deltaY: dy,
      ctrlKey: Boolean(e.ctrlKey),
      metaKey: Boolean(e.metaKey),
      innerX: e.clientX,
      innerY: e.clientY,
      viewW: window.innerWidth || document.documentElement.clientWidth || 1440,
      viewH: window.innerHeight || document.documentElement.clientHeight || 900
    }, '*');
  }, { capture: true, passive: false });

  function matchChildCanvasShortcut(e) {
    var activeEl = document.activeElement;
    var tag = activeEl && activeEl.tagName ? activeEl.tagName.toLowerCase() : '';
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || (activeEl && activeEl.isContentEditable)) {
      return null;
    }
    var mod = Boolean(e.metaKey || e.ctrlKey);
    var shift = Boolean(e.shiftKey);
    var alt = Boolean(e.altKey);
    var code = e.code || '';
    if (mod && alt && !shift) {
      if (code === 'KeyC') return 'copy-properties';
      if (code === 'KeyV') return 'paste-properties';
    }
    if (mod && shift && !alt && code === 'KeyC') return 'copy-png';
    if (mod && shift && !alt && code === 'KeyZ') return 'redo';
    if (mod && !shift && !alt) {
      if (code === 'KeyZ') return 'undo';
      if (code === 'KeyY') return 'redo';
      if (code === 'KeyX') return 'cut';
      if (code === 'KeyC') return 'copy';
      if (code === 'KeyV') return 'paste';
      if (code === 'KeyD') return 'duplicate';
      if (code === 'KeyL') return 'toggle-lock';
    }
    if (!mod && !alt && shift) {
      if (code === 'KeyH') return 'flip-h';
      if (code === 'KeyV') return 'flip-v';
      if (code === 'KeyX') return 'swap-fill-stroke';
      if (code === 'KeyA') return 'wrap-flex';
    }
    if (!mod && !alt && !shift) {
      if (code === 'BracketRight' || e.key === ']') return 'move-last';
      if (code === 'BracketLeft' || e.key === '[') return 'move-first';
      if (e.key === 'Backspace' || e.key === 'Delete') return 'delete';
    }
    return null;
  }

  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      window.parent.postMessage({ type: '__ae_child_escape' }, '*');
      return;
    }
    if (e.code === 'Space' && isInteractiveMode()) {
      e.preventDefault();
      window.parent.postMessage({ type: '__ae_child_space', down: true }, '*');
      return;
    }
    if (!isPlaying && activeMode === 'interact') {
      var action = matchChildCanvasShortcut(e);
      if (action) {
        e.preventDefault();
        e.stopPropagation();
        window.parent.postMessage({ type: '__ae_child_shortcut', action: action }, '*');
      }
    }
  });
  window.addEventListener('keyup', function (e) {
    if (e.code === 'Space') {
      window.parent.postMessage({ type: '__ae_child_space', down: false }, '*');
    }
  });
  window.parent.postMessage({ type: '__ae_child_ready' }, '*');
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(reportChildLoadedFonts).catch(function () {});
  }

  (function notifyRendered() {
    var done = false;
    var emit = function () {
      if (done) return;
      done = true;
      window.parent.postMessage({ type: '__ae_child_rendered' }, '*');
    };
    var finish = function () {
      var settled = false;
      var timer = setTimeout(function () {
        if (!settled) { settled = true; emit(); }
      }, 350);
      requestAnimationFrame(function () {
        requestAnimationFrame(function () {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            emit();
          }
        });
      });
    };
    var hasDc = Boolean(document.querySelector('x-dc'));
    if (hasDc && !document.getElementById('dc-root')) {
      var deadline = Date.now() + 2200;
      var poll = function () {
        if (document.getElementById('dc-root') || Date.now() >= deadline) {
          finish();
          return;
        }
        setTimeout(poll, 35);
      };
      setTimeout(poll, 25);
    } else if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', finish, { once: true });
      setTimeout(finish, 900);
    } else {
      finish();
    }
  })();
})();`;

const CHILD_COMMENT_BRIDGE_URI =
  'data:text/javascript;charset=utf-8;base64,' + utf8ToBase64Ts(CHILD_CANVAS_BRIDGE_JS);

const RUNTIME_SCRIPT = `<style data-ae-runtime-style="1">
  html, body {
    margin: 0 !important;
    padding: 0 !important;
    width: 100% !important;
    height: 100% !important;
    overflow: hidden !important;
  }
  #ae-canvas-stage {
    position: fixed !important;
    inset: 0 !important;
    overflow: hidden !important;
    background-color: #f4f4f6 !important;
    background-image: radial-gradient(rgba(17, 19, 24, 0.1) 1px, transparent 1px) !important;
    background-size: 24px 24px !important;
    font-family: 'Google Sans', -apple-system, BlinkMacSystemFont, 'SF Pro Text', sans-serif !important;
  }
  #ae-canvas-stage[data-mode="hand"] {
    cursor: grab !important;
  }
  #ae-canvas-stage[data-mode="hand"] .ae-frame-body,
  #ae-canvas-stage[data-mode="hand"] .ae-frame-body * {
    cursor: grab !important;
  }
  #ae-canvas-stage[data-mode="comment"],
  #ae-canvas-stage[data-mode="comment"] * {
    cursor: crosshair !important;
  }
  #ae-canvas-world {
    position: absolute !important;
    top: 0 !important;
    left: 0 !important;
    transform-origin: 0 0 !important;
    display: flex !important;
    flex-direction: column !important;
    align-items: flex-start !important;
    gap: 88px !important;
    padding: 48px !important;
  }
  .ae-frame-row {
    display: flex !important;
    flex-direction: row !important;
    align-items: flex-start !important;
    gap: 96px !important;
  }
  .ae-frame-col {
    display: flex !important;
    flex-direction: column !important;
    flex-shrink: 0 !important;
  }
  .ae-frame-header {
    display: flex !important;
    align-items: flex-end !important;
    justify-content: space-between !important;
    gap: 16px !important;
    margin-bottom: 14px !important;
    color: #111318 !important;
    user-select: none !important;
  }
  .ae-frame-title-wrap {
    display: flex !important;
    flex-direction: column !important;
    gap: 3px !important;
    flex: 1 1 0 !important;
    min-width: 0 !important;
  }
  .ae-frame-title {
    font-size: 18px !important;
    font-weight: 600 !important;
    letter-spacing: -0.015em !important;
    color: #111318 !important;
  }
  .ae-frame-note {
    font-size: 14px !important;
    color: #5e6573 !important;
  }
  .ae-frame-actions {
    display: flex !important;
    align-items: center !important;
    gap: 6px !important;
    flex-shrink: 0 !important;
  }
  .ae-play-btn {
    box-sizing: border-box !important;
    display: inline-flex !important;
    align-items: center !important;
    height: 22px !important;
    gap: 5px !important;
    border: 1px solid rgba(17, 19, 24, 0.15) !important;
    background: transparent !important;
    color: #555965 !important;
    border-radius: 6px !important;
    padding: 0 10px !important;
    font-size: 11.5px !important;
    font-weight: 500 !important;
    line-height: 1 !important;
    letter-spacing: -0.01em !important;
    box-shadow: none !important;
    cursor: pointer !important;
    transition: background 120ms ease, border-color 120ms ease, color 120ms ease !important;
  }
  .ae-play-btn svg {
    width: 11px !important;
    height: 11px !important;
    flex-shrink: 0 !important;
  }
  .ae-play-btn:hover {
    background: rgba(17, 19, 24, 0.05) !important;
    border-color: rgba(17, 19, 24, 0.28) !important;
    color: #111318 !important;
  }
  .ae-icon-btn {
    width: 32px !important;
    height: 32px !important;
    padding: 0 !important;
    border: none !important;
    background: transparent !important;
    color: #555965 !important;
    border-radius: 8px !important;
    display: inline-flex !important;
    align-items: center !important;
    justify-content: center !important;
    cursor: pointer !important;
    transition: background 120ms ease, color 120ms ease !important;
  }
  .ae-icon-btn:hover {
    background: rgba(17, 19, 24, 0.08) !important;
    color: #111318 !important;
  }
  .ae-lock-btn[data-locked="1"] {
    color: #d97706 !important;
    background: rgba(217, 119, 6, 0.12) !important;
  }
  .ae-lock-btn[data-locked="1"]:hover {
    background: rgba(217, 119, 6, 0.2) !important;
    color: #b45309 !important;
  }
  .ae-lock-btn:disabled {
    opacity: 0.45 !important;
    cursor: default !important;
  }
  .ae-frame-col[data-frame-locked="1"] .ae-frame-title::after {
    content: var(--ae-locked-suffix, ' · Locked');
    font-size: 12px;
    font-weight: 500;
    color: #d97706;
  }
  #ae-canvas-stage[data-artifact-locked="1"] .ds-px-input {
    pointer-events: none !important;
    opacity: 0.65 !important;
  }
  #ae-canvas-stage[data-artifact-locked="1"] [data-ds-token-edit] {
    cursor: default !important;
  }
  .ae-play-btn[data-playing="1"] {
    border-color: rgba(200, 100, 70, 0.35) !important;
    background: rgba(200, 100, 70, 0.1) !important;
    color: #c86446 !important;
  }
  .ae-play-btn[data-playing="1"]:hover {
    border-color: rgba(200, 100, 70, 0.5) !important;
    background: rgba(200, 100, 70, 0.16) !important;
    color: #b85638 !important;
  }
  .ae-frame-body {
    position: relative !important;
    border-radius: 10px !important;
    overflow: hidden !important;
    isolation: isolate !important;
    container-type: inline-size !important;
    container-name: ae-viewport !important;
    contain: layout style !important;
    display: flex !important;
    flex-direction: column !important;
    background: #ffffff;
    box-shadow: 0 20px 54px rgba(17, 19, 24, 0.12) !important;
    border: 1px solid rgba(17, 19, 24, 0.1) !important;
  }
  #ae-canvas-stage[data-zooming="1"] #ae-canvas-world,
  #ae-canvas-stage[data-panning="1"] #ae-canvas-world,
  #ae-canvas-stage[data-wheel-panning="1"] #ae-canvas-world,
  #ae-canvas-stage[data-child-panning="1"] #ae-canvas-world {
    will-change: transform !important;
    backface-visibility: hidden !important;
  }
  #ae-canvas-stage[data-zooming="1"] .ae-frame-body,
  #ae-canvas-stage[data-zooming="1"] .ae-frame-iframe,
  #ae-canvas-stage[data-panning="1"] .ae-frame-iframe {
    pointer-events: none !important;
  }
  #ae-canvas-stage[data-zooming="1"] .ae-frame-body {
    box-shadow: 0 10px 24px rgba(17, 19, 24, 0.08) !important;
  }
  .ae-frame-body > [data-ae-frame] {
    width: 100% !important;
    flex: 1 0 auto !important;
    border-radius: inherit;
  }
  #ae-canvas-stage[data-mode="hand"] .ae-frame-body > [data-ae-frame] {
    pointer-events: none !important;
    user-select: none !important;
  }
  #ae-canvas-stage[data-mode="interact"] .ae-frame-body:not([data-playing="1"]) > [data-ae-frame] {
    pointer-events: auto !important;
    user-select: none !important;
    cursor: default !important;
  }
  #ae-canvas-stage[data-ds="1"][data-mode="interact"] .ae-frame-body:not([data-playing="1"]) .ds-px-input {
    user-select: text !important;
    cursor: text !important;
  }
  .ae-frame-body:not([data-playing="1"]) iframe.ds-card-frame {
    pointer-events: none !important;
  }
  .ae-frame-body[data-playing="1"] iframe.ds-card-frame {
    pointer-events: auto !important;
  }
  .ae-pin-layer {
    position: absolute !important;
    inset: 0 !important;
    pointer-events: none !important;
    z-index: 2147483640 !important;
  }
  .ae-comment-pin {
    position: absolute !important;
    transform: translate(-50%, -50%) !important;
    width: 26px !important;
    height: 26px !important;
    border-radius: 999px 999px 999px 3px !important;
    border: 2px solid #ffffff !important;
    background: #d97757 !important;
    color: #ffffff !important;
    font-size: 11px !important;
    font-weight: 700 !important;
    display: flex !important;
    align-items: center !important;
    justify-content: center !important;
    cursor: pointer !important;
    pointer-events: auto !important;
    box-shadow: 0 6px 16px rgba(0, 0, 0, 0.36) !important;
  }
  .ae-comment-pin[data-status="resolved"] {
    background: #52525b !important;
    opacity: 0.72 !important;
  }
  .ae-comment-pin[data-status="resolved"][data-active="1"] {
    opacity: 1 !important;
  }
  .ae-comment-pin[data-active="1"] {
    transform: translate(-50%, -50%) scale(1.18) !important;
    box-shadow: 0 0 0 4px rgba(217, 119, 87, 0.45) !important;
  }
  #ae-back-overview-btn {
    position: fixed !important;
    left: 20px !important;
    bottom: 20px !important;
    z-index: 2147483645 !important;
    border: 1px solid rgba(17, 19, 24, 0.14) !important;
    background: rgba(255, 255, 255, 0.92) !important;
    color: #111318 !important;
    border-radius: 999px !important;
    padding: 8px 14px !important;
    font-size: 12px !important;
    font-weight: 500 !important;
    cursor: pointer !important;
    backdrop-filter: blur(10px) !important;
    display: none !important;
    box-shadow: 0 10px 28px rgba(17, 19, 24, 0.14) !important;
  }
  #ae-back-overview-btn[data-visible="1"] {
    display: inline-flex !important;
    align-items: center !important;
    gap: 6px !important;
  }
  #ae-canvas-stage[data-ae-theme="dark"] {
    background-color: #0b0c0f !important;
    background-image: radial-gradient(rgba(255, 255, 255, 0.08) 1px, transparent 1px) !important;
  }
  #ae-canvas-stage[data-ae-theme="dark"] .ae-frame-title {
    color: #f4f4f6 !important;
  }
  #ae-canvas-stage[data-ae-theme="dark"] .ae-frame-note {
    color: #9398a6 !important;
  }
  #ae-canvas-stage[data-ae-theme="dark"] .ae-play-btn {
    border: 1px solid rgba(255, 255, 255, 0.18) !important;
    background: transparent !important;
    color: #a4a9b6 !important;
  }
  #ae-canvas-stage[data-ae-theme="dark"] .ae-play-btn:hover {
    border-color: rgba(255, 255, 255, 0.32) !important;
    background: rgba(255, 255, 255, 0.08) !important;
    color: #f4f4f6 !important;
  }
  #ae-canvas-stage[data-ae-theme="dark"] .ae-icon-btn {
    color: #a4a9b6 !important;
  }
  #ae-canvas-stage[data-ae-theme="dark"] .ae-icon-btn:hover {
    background: rgba(255, 255, 255, 0.1) !important;
    color: #f4f4f6 !important;
  }
  #ae-canvas-stage[data-ae-theme="dark"] .ae-play-btn[data-playing="1"] {
    border-color: rgba(217, 119, 87, 0.45) !important;
    background: rgba(217, 119, 87, 0.18) !important;
    color: #e88e72 !important;
  }
  #ae-canvas-stage[data-ae-theme="dark"] .ae-frame-body {
    box-shadow: 0 24px 64px rgba(0, 0, 0, 0.48) !important;
    border-color: rgba(255, 255, 255, 0.1) !important;
  }
  #ae-canvas-stage .ae-frame-body[data-playing="1"] {
    border-color: #c86446 !important;
    outline: 2px solid #c86446 !important;
    outline-offset: -1px !important;
    box-shadow: 0 24px 64px rgba(17, 19, 24, 0.16) !important;
  }
  #ae-canvas-stage[data-ae-theme="dark"] .ae-frame-body[data-playing="1"] {
    border-color: #c86446 !important;
    outline: 2px solid #c86446 !important;
    outline-offset: -1px !important;
    box-shadow: 0 24px 64px rgba(0, 0, 0, 0.52) !important;
  }
  #ae-canvas-stage[data-view="single"] .ae-frame-body[data-playing="1"][data-is-iframe="0"],
  #ae-canvas-stage .ae-frame-body[data-playing="1"][data-ae-scroll-host="1"],
  .ae-frame-body[data-playing="1"][data-ae-scroll-host="1"] {
    overflow-x: hidden !important;
    overflow-y: auto !important;
    overscroll-behavior: contain !important;
    contain: style !important;
  }
  #ae-canvas-stage[data-ae-theme="dark"] #ae-back-overview-btn {
    border-color: rgba(255, 255, 255, 0.18) !important;
    background: rgba(20, 21, 26, 0.92) !important;
    color: #f4f4f6 !important;
    box-shadow: 0 10px 28px rgba(0, 0, 0, 0.4) !important;
  }
  #ae-canvas-world[data-spatial="1"] {
    display: block !important;
    padding: 0 !important;
  }
  #ae-canvas-world[data-spatial="1"] .ae-frame-col {
    position: absolute !important;
  }
  #ae-canvas-world[data-spatial="1"] .ae-frame-header {
    height: 64px !important;
    margin-bottom: 18px !important;
    align-items: center !important;
  }
  #ae-canvas-world[data-spatial="1"] .ae-frame-title {
    font-size: 36px !important;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  #ae-canvas-world[data-spatial="1"] .ae-play-btn {
    height: 30px !important;
    padding: 0 14px !important;
    font-size: 16px !important;
    border-radius: 8px !important;
    border-width: 1.5px !important;
    gap: 6px !important;
  }
  #ae-canvas-world[data-spatial="1"] .ae-play-btn svg {
    width: 15px !important;
    height: 15px !important;
  }
  #ae-canvas-world[data-spatial="1"] .ae-icon-btn {
    width: 48px !important;
    height: 48px !important;
    border-radius: 12px !important;
  }
  #ae-canvas-world[data-spatial="1"] .ae-icon-btn svg {
    width: 26px !important;
    height: 26px !important;
  }
  .ae-canvas-annotation {
    position: absolute !important;
    color: #181a20 !important;
    font-weight: 700 !important;
    letter-spacing: -0.02em !important;
    line-height: 1.2 !important;
    pointer-events: none !important;
    user-select: none !important;
    white-space: nowrap !important;
    font-size: 48px !important;
  }
  .ae-canvas-annotation[data-kind="title1"] {
    font-size: 68px !important;
  }
  .ae-canvas-annotation[data-kind="title2"] {
    font-size: 48px !important;
  }
  #ae-canvas-stage[data-ae-theme="dark"] .ae-canvas-annotation {
    color: #f4f4f6 !important;
  }
  #ae-canvas-stage[data-view="single"] .ae-canvas-annotation,
  #ae-canvas-stage[data-view="single"] .ae-frame-header,
  #ae-canvas-stage[data-view="single"] #ae-back-overview-btn {
    display: none !important;
  }
  #ae-canvas-stage[data-view="single"] .ae-frame-col:not([data-single-active="1"]) {
    display: none !important;
  }
  #ae-canvas-stage[data-view="single"] .ae-frame-row:not(:has(.ae-frame-col[data-single-active="1"])) {
    display: none !important;
  }
  #ae-canvas-stage[data-view="single"] .ae-frame-row {
    gap: 0 !important;
  }
  #ae-canvas-stage[data-view="single"] #ae-canvas-world {
    padding: 0 !important;
    gap: 0 !important;
    width: auto !important;
    height: auto !important;
  }
  #ae-canvas-stage[data-view="single"] .ae-frame-col[data-single-active="1"] {
    position: static !important;
    left: auto !important;
    top: auto !important;
  }
  #ae-canvas-stage[data-view="single"][data-fit="fill"] {
    background-image: none !important;
    background-color: #ffffff !important;
  }
  #ae-canvas-stage[data-view="single"][data-fit="fill"][data-ae-theme="dark"] {
    background-color: #0b0c0f !important;
  }
  #ae-canvas-stage[data-view="single"][data-fit="fill"] .ae-frame-body {
    border-radius: 0 !important;
    border: none !important;
    box-shadow: none !important;
  }
  #ae-canvas-stage[data-view="single"][data-fit="fill"] .ae-frame-body[data-playing="1"] {
    border-color: transparent !important;
    outline: 2px solid rgba(26, 115, 232, 0.35) !important;
    outline-offset: -2px !important;
    box-shadow: none !important;
  }
  #ae-canvas-stage[data-view="single"][data-fit="fit"] {
    background-image: none !important;
    background-color: #f3f4f6 !important;
  }
  #ae-canvas-stage[data-view="single"][data-fit="fit"][data-ae-theme="dark"] {
    background-color: #0f1014 !important;
  }
  .ae-frame-iframe {
    width: 100% !important;
    height: 100% !important;
    border: 0 !important;
    border-radius: inherit !important;
    display: block !important;
    background: #ffffff;
  }
  #ae-canvas-stage[data-mode="hand"] .ae-frame-iframe {
    pointer-events: none !important;
  }
  #ae-canvas-stage[data-mode="interact"] .ae-frame-iframe {
    pointer-events: auto !important;
    cursor: default !important;
  }
  #ae-canvas-stage[data-mode="comment"] .ae-frame-iframe {
    pointer-events: auto !important;
    cursor: crosshair !important;
  }
  #ae-canvas-stage .ae-frame-body[data-playing="1"] .ae-frame-iframe,
  #ae-canvas-stage .ae-frame-body[data-playing="1"] > [data-ae-frame] {
    pointer-events: auto !important;
    user-select: auto !important;
    cursor: auto !important;
  }
  #ae-canvas-stage[data-mode="comment"] .ae-frame-body[data-playing="1"],
  #ae-canvas-stage[data-mode="comment"] .ae-frame-body[data-playing="1"] * {
    cursor: auto !important;
  }
  html[data-ae-panning="1"],
  html[data-ae-panning="1"] *,
  #ae-canvas-stage[data-panning="1"],
  #ae-canvas-stage[data-panning="1"] *,
  #ae-canvas-stage[data-panning="1"] .ae-frame-body > [data-ae-frame],
  #ae-canvas-stage[data-panning="1"] .ae-frame-body[data-playing="1"] > [data-ae-frame],
  #ae-canvas-stage[data-panning="1"] .ae-frame-body:not([data-playing="1"]) > [data-ae-frame],
  #ae-canvas-stage[data-child-panning="1"],
  #ae-canvas-stage[data-child-panning="1"] *,
  #ae-canvas-stage[data-child-panning="1"] .ae-frame-body > [data-ae-frame],
  #ae-canvas-stage[data-child-panning="1"] .ae-frame-body[data-playing="1"] > [data-ae-frame],
  #ae-canvas-stage[data-child-panning="1"] .ae-frame-body:not([data-playing="1"]) > [data-ae-frame] {
    cursor: grabbing !important;
    user-select: none !important;
  }
  #ae-canvas-stage[data-panning="1"] .ae-frame-iframe,
  #ae-canvas-stage[data-panning="1"] .ae-frame-body > [data-ae-frame],
  #ae-canvas-stage[data-panning="1"] .ae-frame-body[data-playing="1"] .ae-frame-iframe,
  #ae-canvas-stage[data-panning="1"] .ae-frame-body[data-playing="1"] > [data-ae-frame] {
    pointer-events: none !important;
  }
  #ae-canvas-stage[data-marquee="1"],
  #ae-canvas-stage[data-marquee="1"] *,
  #ae-canvas-stage[data-marquee="1"] .ae-frame-body > [data-ae-frame],
  #ae-canvas-stage[data-child-marquee="1"],
  #ae-canvas-stage[data-child-marquee="1"] *,
  #ae-canvas-stage[data-child-marquee="1"] .ae-frame-body > [data-ae-frame] {
    cursor: default !important;
    user-select: none !important;
  }
  #ae-canvas-stage[data-marquee="1"] .ae-frame-iframe,
  #ae-canvas-stage[data-marquee="1"] .ae-frame-body > [data-ae-frame] {
    pointer-events: none !important;
  }
  #ae-marquee-box {
    position: fixed;
    left: 0;
    top: 0;
    pointer-events: none;
    z-index: 2147483644;
    border: 1px solid #2563eb;
    background: rgba(37, 99, 235, 0.1);
    border-radius: 2px;
    box-sizing: border-box;
    display: none;
  }
  .ae-multi-sel-box {
    position: fixed;
    left: 0;
    top: 0;
    pointer-events: none;
    z-index: 2147483642;
    border: 1.5px solid #2563eb;
    background: rgba(37, 99, 235, 0.04);
    box-sizing: border-box;
  }
  #ae-selection-box {
    position: fixed;
    left: 0;
    top: 0;
    pointer-events: none;
    z-index: 2147483643;
    border: 1.5px solid #2563eb;
    box-sizing: border-box;
    will-change: transform;
    display: none;
  }
  #ae-selection-box[data-locked="1"] {
    border-color: #d97706;
    border-style: dashed;
    background: rgba(217, 119, 6, 0.04);
  }
  #ae-selection-box[data-locked="1"] .ae-sel-handle {
    display: none;
  }
  .ae-sel-handle {
    position: absolute;
    width: 8px;
    height: 8px;
    background: #ffffff;
    border: 1.5px solid #2563eb;
    box-sizing: border-box;
    border-radius: 1.5px;
  }
  .ae-sel-tl { left: -4px; top: -4px; }
  .ae-sel-tr { right: -4px; top: -4px; }
  .ae-sel-bl { left: -4px; bottom: -4px; }
  .ae-sel-br { right: -4px; bottom: -4px; }
  @keyframes ae-frame-shimmer {
    0% { background-position: 200% 0; }
    100% { background-position: -200% 0; }
  }
  .ae-frame-body .ae-frame-iframe {
    opacity: 0 !important;
    transition: opacity 260ms ease-out !important;
  }
  .ae-frame-body[data-loaded="1"] .ae-frame-iframe {
    opacity: 1 !important;
  }
  .ae-frame-body[data-is-iframe="0"][data-loading="1"] > [data-ae-frame] {
    opacity: 0 !important;
  }
  .ae-frame-body[data-is-iframe="0"] > [data-ae-frame] {
    transition: opacity 240ms ease-out !important;
  }
  .ae-frame-body[data-is-iframe="0"][data-loaded="1"] > [data-ae-frame] {
    opacity: 1 !important;
  }
  .ae-frame-skeleton {
    position: absolute !important;
    inset: 0 !important;
    z-index: 2 !important;
    pointer-events: none !important;
    display: flex !important;
    flex-direction: column !important;
    gap: 18px !important;
    padding: 28px !important;
    background: #ffffff !important;
    opacity: 1 !important;
    visibility: visible !important;
    transition: opacity 240ms ease-out, visibility 240ms ease-out !important;
    box-sizing: border-box !important;
    overflow: hidden !important;
  }
  .ae-frame-body[data-loaded="1"] > .ae-frame-skeleton {
    opacity: 0 !important;
    visibility: hidden !important;
  }
  .ae-frame-sk {
    border-radius: 10px !important;
    background-color: rgba(17, 19, 24, 0.055) !important;
    background-image: linear-gradient(90deg, rgba(17, 19, 24, 0) 0%, rgba(255, 255, 255, 0.72) 50%, rgba(17, 19, 24, 0) 100%) !important;
    background-size: 200% 100% !important;
    animation: ae-frame-shimmer 1.55s cubic-bezier(0.4, 0, 0.2, 1) infinite !important;
  }
  .ae-frame-sk-row {
    display: flex !important;
    align-items: center !important;
    justify-content: space-between !important;
    gap: 12px !important;
  }
  .ae-frame-sk-grid {
    display: flex !important;
    gap: 20px !important;
    flex: 1 1 auto !important;
    min-height: 0 !important;
  }
  .ae-frame-sk-sidebar {
    width: 22% !important;
    display: flex !important;
    flex-direction: column !important;
    gap: 12px !important;
  }
  .ae-frame-sk-main {
    flex: 1 1 auto !important;
    display: flex !important;
    flex-direction: column !important;
    gap: 16px !important;
  }
  .ae-frame-sk-cards {
    display: flex !important;
    gap: 16px !important;
    flex: 1 1 auto !important;
  }
  #ae-canvas-stage[data-ae-theme="dark"] .ae-frame-skeleton {
    background: #14161d !important;
  }
  #ae-canvas-stage[data-ae-theme="dark"] .ae-frame-sk {
    background-color: rgba(255, 255, 255, 0.06) !important;
    background-image: linear-gradient(90deg, rgba(255, 255, 255, 0) 0%, rgba(255, 255, 255, 0.09) 50%, rgba(255, 255, 255, 0) 100%) !important;
  }
  @property --ae-orbit-angle {
    syntax: '<angle>';
    inherits: false;
    initial-value: 0deg;
  }
  @keyframes ae-agent-orbit {
    from { --ae-orbit-angle: 0deg; }
    to { --ae-orbit-angle: 360deg; }
  }
  @keyframes ae-agent-sk-breathe {
    0%, 100% { opacity: 0.48; }
    50% { opacity: 0.96; }
  }
  @keyframes ae-agent-done-ring {
    0% {
      box-shadow: 0 0 0 2px rgba(22, 128, 77, 0.68), 0 12px 32px rgba(17, 19, 24, 0.07);
    }
    100% {
      box-shadow: 0 0 0 1px rgba(22, 128, 77, 0), 0 12px 32px rgba(17, 19, 24, 0.06);
    }
  }
  .ae-frame-body[data-agent-state="working"] {
    box-shadow: 0 0 0 1px rgba(200, 100, 70, 0.16), 0 14px 36px rgba(17, 19, 24, 0.07) !important;
  }
  .ae-frame-body[data-agent-state="working"] > [data-ae-frame],
  .ae-frame-body[data-agent-state="working"] > .ae-frame-iframe {
    opacity: 0 !important;
    transition: opacity 220ms ease !important;
  }
  .ae-frame-body[data-agent-state="done"] {
    animation: ae-agent-done-ring 1.1s cubic-bezier(0.22, 1, 0.36, 1) forwards !important;
  }
  .ae-frame-agent-veil {
    position: absolute !important;
    inset: 0 !important;
    z-index: 2147483000 !important;
    pointer-events: none !important;
    overflow: hidden !important;
    border-radius: inherit !important;
    opacity: 0 !important;
    visibility: hidden !important;
    transition: opacity 320ms cubic-bezier(0.22, 1, 0.36, 1), visibility 320ms ease !important;
  }
  .ae-frame-body[data-agent-state="working"] > .ae-frame-agent-veil {
    opacity: 1 !important;
    visibility: visible !important;
  }
  .ae-frame-body[data-agent-state="done"] > .ae-frame-agent-veil {
    opacity: 0 !important;
    visibility: hidden !important;
  }
  .ae-frame-agent-orbit {
    position: absolute !important;
    inset: 0 !important;
    z-index: 3 !important;
    border-radius: inherit !important;
    padding: 3px !important;
    pointer-events: none !important;
    background: conic-gradient(
      from var(--ae-orbit-angle),
      rgba(200, 100, 70, 0.08) 0deg,
      rgba(200, 100, 70, 0.1) 210deg,
      rgba(200, 100, 70, 0.45) 285deg,
      rgba(200, 100, 70, 0.88) 334deg,
      rgba(232, 152, 124, 0.96) 352deg,
      rgba(200, 100, 70, 0.08) 360deg
    ) !important;
    -webkit-mask:
      linear-gradient(#fff 0 0) content-box,
      linear-gradient(#fff 0 0) !important;
    -webkit-mask-composite: xor !important;
    mask:
      linear-gradient(#fff 0 0) content-box,
      linear-gradient(#fff 0 0) !important;
    mask-composite: exclude !important;
    animation: ae-agent-orbit 2.8s linear infinite !important;
  }
  #ae-canvas-stage[data-ae-theme="dark"] .ae-frame-agent-orbit {
    background: conic-gradient(
      from var(--ae-orbit-angle),
      rgba(217, 119, 87, 0.1) 0deg,
      rgba(217, 119, 87, 0.12) 210deg,
      rgba(217, 119, 87, 0.48) 285deg,
      rgba(217, 119, 87, 0.9) 334deg,
      rgba(244, 174, 148, 0.98) 352deg,
      rgba(217, 119, 87, 0.1) 360deg
    ) !important;
  }
  .ae-frame-agent-skeleton {
    position: absolute !important;
    inset: 0 !important;
    box-sizing: border-box !important;
    background: #f5f6f8 !important;
  }
  #ae-canvas-stage[data-ae-theme="dark"] .ae-frame-agent-skeleton {
    background: #13151b !important;
  }
  .ae-frame-agent-sk-node {
    position: absolute !important;
    box-sizing: border-box !important;
    animation: ae-agent-sk-breathe 2.1s ease-in-out infinite !important;
    will-change: opacity !important;
  }
  .ae-frame-agent-sk-node[data-kind="surface"] {
    background: rgba(255, 255, 255, 0.72) !important;
    border: 1px solid rgba(17, 19, 24, 0.075) !important;
    animation: none !important;
  }
  .ae-frame-agent-sk-node[data-kind="media"] {
    background: rgba(17, 19, 24, 0.065) !important;
    border: 1px solid rgba(17, 19, 24, 0.045) !important;
  }
  .ae-frame-agent-sk-node[data-kind="heading"] {
    background: rgba(17, 19, 24, 0.115) !important;
  }
  .ae-frame-agent-sk-node[data-kind="text"] {
    background: rgba(17, 19, 24, 0.07) !important;
  }
  .ae-frame-agent-sk-node[data-kind="control"] {
    background: rgba(17, 19, 24, 0.085) !important;
    border: 1px solid rgba(17, 19, 24, 0.055) !important;
  }
  #ae-canvas-stage[data-ae-theme="dark"] .ae-frame-agent-sk-node[data-kind="surface"] {
    background: rgba(255, 255, 255, 0.03) !important;
    border-color: rgba(255, 255, 255, 0.07) !important;
  }
  #ae-canvas-stage[data-ae-theme="dark"] .ae-frame-agent-sk-node[data-kind="media"] {
    background: rgba(255, 255, 255, 0.055) !important;
    border-color: rgba(255, 255, 255, 0.045) !important;
  }
  #ae-canvas-stage[data-ae-theme="dark"] .ae-frame-agent-sk-node[data-kind="heading"] {
    background: rgba(255, 255, 255, 0.115) !important;
  }
  #ae-canvas-stage[data-ae-theme="dark"] .ae-frame-agent-sk-node[data-kind="text"] {
    background: rgba(255, 255, 255, 0.065) !important;
  }
  #ae-canvas-stage[data-ae-theme="dark"] .ae-frame-agent-sk-node[data-kind="control"] {
    background: rgba(255, 255, 255, 0.08) !important;
    border-color: rgba(255, 255, 255, 0.055) !important;
  }
  .ae-frame-agent-sk-fallback {
    position: absolute !important;
    inset: 0 !important;
    display: flex !important;
    flex-direction: column !important;
    gap: 20px !important;
    padding: 32px !important;
    box-sizing: border-box !important;
  }
  .ae-frame-agent-sk-fallback[data-mobile="1"] {
    padding: 20px !important;
    gap: 14px !important;
  }
  .ae-frame-agent-sk-fb {
    border-radius: 10px !important;
    background: rgba(17, 19, 24, 0.075) !important;
    animation: ae-agent-sk-breathe 2.1s ease-in-out infinite !important;
  }
  #ae-canvas-stage[data-ae-theme="dark"] .ae-frame-agent-sk-fb {
    background: rgba(255, 255, 255, 0.07) !important;
  }
  @media (prefers-reduced-motion: reduce) {
    .ae-frame-sk,
    .ae-frame-agent-orbit,
    .ae-frame-agent-sk-node,
    .ae-frame-agent-sk-fb,
    .ae-frame-body[data-agent-state="done"] {
      animation: none !important;
    }
  }
</style>
<script data-ae-runtime="1">
(function () {
  if (window.__aeRuntimeInitialized) return;
  window.__aeRuntimeInitialized = true;

  var MIN_ZOOM = 0.08;
  var MAX_ZOOM = 2.0;
  var isDesignSystemArtifact = Boolean(window.__AE_IS_DESIGN_SYSTEM__ || document.querySelector('[data-ds-token-edit]'));
  var mode = 'interact';
  var spaceHeld = false;
  var viewport = { x: 48, y: 36, zoom: 1 };
  var focusedFrameId = null;
  var playingFrameId = null;
  var canvasViewMode = 'overview';
  var singleFitMode = 'fill';
  var activeSingleFrameId = null;
  var hoverBox = null;
  var selectionBox = null;
  var marqueeBox = null;
  var multiSelectionLayer = null;
  var multiSelectedFrames = [];
  var activeParentMarquee = null;
  var activeChildMarquee = null;
  var selectedTarget = null;
  var currentComments = [];
  var highlightedCommentId = null;
  var commentVisibility = { showOpen: true, showResolved: false };
  var artifactLocked = false;
  var currentLocks = { frames: [], elements: [] };
  var childIframes = [];
  var bundleAssetsMap = null;
  var currentWorkspaceFonts = { fontFaceCss: '', stylesheetUrls: [] };
  var latestTweakEdits = null;
  var childFontFamiliesMap = {};
  var cachedFramesSummary = null;
  var frameIntersectionObserver = null;
  var i18nStrings = Object.assign(${JSON.stringify(DEFAULT_CANVAS_RUNTIME_I18N)}, window.__AE_I18N__ || {});
  var transformRafId = 0;
  var stateReportTimer = 0;
  var lastStateReportAt = 0;
  var lastReportedKey = '';
  var lastBgZoom = -1;
  var isZooming = false;
  var isWheelPanning = false;
  var isPointerPanning = false;
  var zoomSettleTimer = 0;
  var wheelPanSettleTimer = 0;
  var transformActivePosted = false;
  var cachedSelectedWorldRect = null;
  var contextMenuMaybeOpen = false;
  var outerHoverRafId = 0;
  var outerLastHoverPtr = null;
  var outerLastHoverTarget = null;
  var CHILD_BRIDGE_URI = ${JSON.stringify(CHILD_COMMENT_BRIDGE_URI)};

  var ICON_PLAY = '<svg width="12" height="12" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path d="M6.3 2.84A1.5 1.5 0 0 0 4 4.11v11.78a1.5 1.5 0 0 0 2.3 1.27l9.344-5.891a1.5 1.5 0 0 0 0-2.538L6.3 2.841Z"></path></svg>';
  var ICON_STOP = '<svg width="12" height="12" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><rect x="4.5" y="4.5" width="11" height="11" rx="1.75"></rect></svg>';
  var ICON_REPLAY = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"></path><path d="M3 3v5h5"></path></svg>';
  var ICON_FULLSCREEN = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3.75h5.25V9m0-5.25L14.25 9.75M9 20.25H3.75V15m0 5.25 6-6"></path></svg>';
  var ICON_DOWNLOAD = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5M16.5 12 12 16.5m0 0L7.5 12m4.5 4.5V3"></path></svg>';
  var ICON_LOCK = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="11" x="3" y="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>';
  var ICON_UNLOCK = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="11" x="3" y="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 9.9-1"></path></svg>';

  function isFrameLocked(frameId) {
    if (artifactLocked) return true;
    var list = (currentLocks && currentLocks.frames) || [];
    return list.indexOf(frameId) !== -1;
  }

  function getLockedElementsForFrame(frameId) {
    var list = (currentLocks && currentLocks.elements) || [];
    return list.filter(function (item) {
      return item && item.frameId === frameId;
    });
  }

  function clampZoom(z) {
    return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
  }

  function normalizeAssetPath(basePath, rawRef) {
    if (!rawRef) return null;
    var clean = rawRef.split('#')[0].split('?')[0].trim();
    if (!clean || /^(https?:|data:|blob:|mailto:|tel:|javascript:)/i.test(clean)) return null;
    if (clean.charAt(0) === '/') {
      clean = clean.slice(1);
    } else {
      var slash = basePath ? basePath.lastIndexOf('/') : -1;
      var baseDir = slash >= 0 ? basePath.slice(0, slash + 1) : '';
      clean = baseDir + clean.replace(/^(\\.\\/)+/, '');
    }
    var parts = clean.split('/');
    var stack = [];
    for (var i = 0; i < parts.length; i++) {
      var seg = parts[i];
      if (!seg || seg === '.') continue;
      if (seg === '..') stack.pop();
      else stack.push(seg);
    }
    return stack.join('/');
  }

  function lookupAsset(basePath, rawRef, assetsMap) {
    if (!assetsMap || !rawRef) return null;
    var norm = normalizeAssetPath(basePath, rawRef);
    if (norm && assetsMap[norm]) return assetsMap[norm];
    var clean = rawRef.split('#')[0].split('?')[0].trim().replace(/^(\\.\\/|\\/)+/, '');
    return assetsMap[clean] || null;
  }

  function utf8ToBase64(str) {
    if (typeof btoa !== 'function') return '';
    if (typeof TextEncoder === 'function') {
      var bytes = new TextEncoder().encode(str);
      var chunks = [];
      for (var i = 0; i < bytes.length; i += 0x8000) {
        chunks.push(String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)));
      }
      return btoa(chunks.join(''));
    }
    return btoa(unescape(encodeURIComponent(str)));
  }

  function hydrateBundleHtml(rawHtml, basePath, assetsMap) {
    if (!assetsMap) return rawHtml;
    var scriptCloseTag = '<' + '/script>';
    var scriptSrcRe = new RegExp('<script\\\\b([^>]*)\\\\bsrc=(["\\x27])([^"\\x27]+)\\\\2([^>]*)>\\\\s*<' + '/script>', 'gi');
    var out = rawHtml.replace(scriptSrcRe, function (full, before, _q, srcVal, after) {
      var entry = lookupAsset(basePath, srcVal, assetsMap);
      if (!entry || entry.kind !== 'text') return full;
      if (!entry._b64) {
        entry._b64 = utf8ToBase64(entry.text || '');
      }
      return '<script' + before + 'src="data:text/javascript;charset=utf-8;base64,' + entry._b64 + '"' + after + '>' + scriptCloseTag;
    });
    out = out.replace(/<link\\b([^>]*\\brel=["']stylesheet["'][^>]*)>/gi, function (full, attrs) {
      var m = attrs.match(/\\bhref=(["'])([^"']+)\\1/i);
      if (!m || !m[2]) return full;
      var entry = lookupAsset(basePath, m[2], assetsMap);
      if (!entry || entry.kind !== 'text') return full;
      if (!entry._b64) {
        entry._b64 = utf8ToBase64(entry.text || '');
      }
      return '<link' + attrs.replace(/\\bhref=(["'])([^"']+)\\1/i, 'href="data:text/css;charset=utf-8;base64,' + entry._b64 + '"') + '>';
    });
    out = out.replace(/\\b(src|poster)=(["'])([^"']+)\\2/gi, function (full, attr, q, ref) {
      var entry = lookupAsset(basePath, ref, assetsMap);
      if (!entry || entry.kind !== 'dataUri') return full;
      return attr + '=' + q + entry.uri + q;
    });
    out = out.replace(/url\\(\\s*(['"]?)([^'")]+)\\1\\s*\\)/gi, function (full, q, ref) {
      var entry = lookupAsset(basePath, ref, assetsMap);
      if (!entry || entry.kind !== 'dataUri') return full;
      return 'url(' + (q || '"') + entry.uri + (q || '"') + ')';
    });
    return out;
  }

  function injectChildCommentBridge(htmlDoc) {
    var tag = '<script src="' + CHILD_BRIDGE_URI + '"><' + '/script>';
    var closeBody = htmlDoc.lastIndexOf('</body>');
    if (closeBody !== -1) {
      return htmlDoc.slice(0, closeBody) + tag + '\\n' + htmlDoc.slice(closeBody);
    }
    return htmlDoc + '\\n' + tag;
  }

  function createArtboardSkeleton(isMobile) {
    var wrap = document.createElement('div');
    wrap.className = 'ae-frame-skeleton';
    wrap.setAttribute('aria-hidden', 'true');

    var topRow = document.createElement('div');
    topRow.className = 'ae-frame-sk-row';
    var tl = document.createElement('div');
    tl.className = 'ae-frame-sk';
    tl.style.cssText = 'height:22px;width:' + (isMobile ? '48%' : '22%') + ';';
    var tr = document.createElement('div');
    tr.className = 'ae-frame-sk';
    tr.style.cssText = 'height:22px;width:' + (isMobile ? '22%' : '14%') + ';';
    topRow.appendChild(tl);
    topRow.appendChild(tr);
    wrap.appendChild(topRow);

    if (isMobile) {
      var heroM = document.createElement('div');
      heroM.className = 'ae-frame-sk';
      heroM.style.cssText = 'height:160px;width:100%;';
      wrap.appendChild(heroM);
      for (var mi = 0; mi < 3; mi++) {
        var cardM = document.createElement('div');
        cardM.className = 'ae-frame-sk';
        cardM.style.cssText = 'flex:1 1 0;width:100%;min-height:90px;';
        wrap.appendChild(cardM);
      }
      return wrap;
    }

    var grid = document.createElement('div');
    grid.className = 'ae-frame-sk-grid';

    var side = document.createElement('div');
    side.className = 'ae-frame-sk-sidebar';
    for (var si = 0; si < 5; si++) {
      var sItem = document.createElement('div');
      sItem.className = 'ae-frame-sk';
      sItem.style.cssText = 'height:18px;width:' + (si === 0 ? '85%' : si % 2 === 0 ? '72%' : '92%') + ';';
      side.appendChild(sItem);
    }
    grid.appendChild(side);

    var main = document.createElement('div');
    main.className = 'ae-frame-sk-main';
    var hero = document.createElement('div');
    hero.className = 'ae-frame-sk';
    hero.style.cssText = 'height:28%;min-height:140px;width:100%;';
    main.appendChild(hero);

    var cards = document.createElement('div');
    cards.className = 'ae-frame-sk-cards';
    for (var ci = 0; ci < 2; ci++) {
      var card = document.createElement('div');
      card.className = 'ae-frame-sk';
      card.style.cssText = 'flex:1 1 0;height:100%;';
      cards.appendChild(card);
    }
    main.appendChild(cards);
    grid.appendChild(main);
    wrap.appendChild(grid);
    return wrap;
  }

  function markFrameLoaded(bodyEl) {
    if (!bodyEl || bodyEl.getAttribute('data-loaded') === '1') return;
    bodyEl.removeAttribute('data-loading');
    bodyEl.setAttribute('data-loaded', '1');
  }

  function hydrateChildEntry(entry) {
    if (!entry || entry.hydrated) return;
    entry.hydrated = true;
    var resolvedHtml = injectChildCommentBridge(
      hydrateBundleHtml(entry.innerHtml || '', entry.basePath || '', bundleAssetsMap)
    );
    entry.iframe.addEventListener('load', function () {
      try {
        if (entry.iframe.contentWindow) {
          entry.iframe.contentWindow.postMessage({
            type: '__ae_child_set_mode',
            mode: effectiveMode(),
            playing: Boolean(playingFrameId && playingFrameId === entry.frameId),
            allowScroll: Boolean(canvasViewMode === 'single' && singleFitMode === 'fill' && viewport.zoom <= 1.001),
            disallowRootSelect: isFillViewMode()
          }, '*');
          entry.iframe.contentWindow.postMessage({
            type: '__ae_child_set_locks',
            artifactLocked: artifactLocked,
            frameLocked: isFrameLocked(entry.frameId),
            lockedElements: getLockedElementsForFrame(entry.frameId)
          }, '*');
          if (currentWorkspaceFonts.fontFaceCss || currentWorkspaceFonts.stylesheetUrls.length > 0) {
            entry.iframe.contentWindow.postMessage({
              type: '__ae_child_sync_fonts',
              fontFaceCss: currentWorkspaceFonts.fontFaceCss,
              stylesheetUrls: currentWorkspaceFonts.stylesheetUrls
            }, '*');
          }
          if (latestTweakEdits) {
            entry.iframe.contentWindow.postMessage({
              type: '__studio_apply_tweaks',
              edits: latestTweakEdits
            }, '*');
          }
        }
      } catch (_e) {
        // Ignore cross-frame timing errors.
      }
      setTimeout(function () {
        markFrameLoaded(entry.body);
      }, 900);
    }, { once: true });
    setTimeout(function () {
      markFrameLoaded(entry.body);
    }, 3200);
    entry.iframe.srcdoc = resolvedHtml;
  }

  function startProgressiveHydration() {
    var pending = childIframes.filter(function (entry) { return !entry.hydrated; });
    if (pending.length === 0) return;
    var cursor = 0;
    var pump = function () {
      var batch = 0;
      while (cursor < pending.length && batch < 2) {
        hydrateChildEntry(pending[cursor]);
        cursor++;
        batch++;
      }
      if (cursor < pending.length) {
        setTimeout(pump, 45);
      }
    };
    pump();
  }

  function setupSingleLayerStage() {
    var existingStage = document.getElementById('ae-canvas-stage');
    if (existingStage) return existingStage;

    var assetsEl = document.getElementById('ae-bundle-assets');
    var assetsMap = null;
    if (assetsEl) {
      try {
        assetsMap = JSON.parse(assetsEl.textContent || '{}');
      } catch (_err) {
        assetsMap = null;
      }
      if (assetsEl.parentNode) assetsEl.parentNode.removeChild(assetsEl);
    }
    bundleAssetsMap = assetsMap;

    var rawAnnotations = Array.prototype.slice.call(document.querySelectorAll('[data-ae-annotation]'));
    var rawFrames = Array.prototype.slice.call(document.querySelectorAll('[data-ae-frame]'));
    var scriptsAndStyles = [];
    if (rawFrames.length === 0) {
      var wrapper = document.createElement('section');
      wrapper.setAttribute('data-ae-frame', 'main');
      wrapper.setAttribute('data-title', document.title || 'Design Page');
      wrapper.setAttribute('data-width', '1440');
      var children = Array.prototype.slice.call(document.body.childNodes);
      children.forEach(function (node) {
        if (node.nodeType === 1) {
          var tag = node.tagName.toLowerCase();
          if (tag === 'script' || (tag === 'style' && node.hasAttribute('data-ae-runtime-style'))) {
            scriptsAndStyles.push(node);
            return;
          }
        }
        wrapper.appendChild(node);
      });
      rawFrames = [wrapper];
    }

    var stage = document.createElement('div');
    stage.id = 'ae-canvas-stage';
    stage.setAttribute('data-mode', 'interact');
    stage.setAttribute('data-ds', isDesignSystemArtifact ? '1' : '0');

    var world = document.createElement('div');
    world.id = 'ae-canvas-world';

    var rowMap = {};
    var rowOrder = [];
    var descriptors = [];
    var hasSpatial = false;

    rawFrames.forEach(function (frameEl, idx) {
      var frameId = frameEl.getAttribute('data-ae-frame') || ('frame-' + (idx + 1));
      var title = frameEl.getAttribute('data-ae-title') || frameEl.getAttribute('data-title') || frameId;
      var note = frameEl.getAttribute('data-ae-note') || frameEl.getAttribute('data-note') || '';
      var widthNum = Number(frameEl.getAttribute('data-ae-width') || frameEl.getAttribute('data-width')) || 1440;
      var heightNum = Number(frameEl.getAttribute('data-ae-height') || frameEl.getAttribute('data-height')) || (widthNum <= 480 ? 844 : Math.round((widthNum * 900) / 1440));
      var rowKey = frameEl.getAttribute('data-ae-row') || '1';
      var rawX = frameEl.getAttribute('data-ae-x');
      var rawY = frameEl.getAttribute('data-ae-y');
      var hasCoords = rawX !== null && rawY !== null && rawX !== '' && rawY !== '';
      var xNum = hasCoords ? Number(rawX) : 0;
      var yNum = hasCoords ? Number(rawY) : 0;
      if (hasCoords) hasSpatial = true;
      var isIframeFrame = Boolean(frameEl.classList && frameEl.classList.contains('ae-iframe-frame'));
      var basePath = frameEl.getAttribute('data-ae-base-path') || '';

      var col = document.createElement('div');
      col.className = 'ae-frame-col';
      col.setAttribute('data-frame-col', frameId);

      var header = document.createElement('div');
      header.className = 'ae-frame-header';
      header.addEventListener('dblclick', function () {
        if (focusedFrameId === frameId) {
          fitAll();
        } else {
          focusFrame(frameId);
        }
      });

      var titleWrap = document.createElement('div');
      titleWrap.className = 'ae-frame-title-wrap';
      var titleEl = document.createElement('div');
      titleEl.className = 'ae-frame-title';
      titleEl.textContent = title;
      titleWrap.appendChild(titleEl);
      if (note) {
        var noteEl = document.createElement('div');
        noteEl.className = 'ae-frame-note';
        noteEl.textContent = note;
        titleWrap.appendChild(noteEl);
      }

      var actions = document.createElement('div');
      actions.className = 'ae-frame-actions';

      var playBtn = document.createElement('button');
      playBtn.type = 'button';
      playBtn.className = 'ae-play-btn';
      playBtn.setAttribute('data-play-btn', frameId);
      playBtn.innerHTML = ICON_PLAY + '<span></span>';
      var playBtnSpan = playBtn.querySelector('span');
      if (playBtnSpan) playBtnSpan.textContent = i18nStrings.play;
      playBtn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        setPlayingFrame(playingFrameId === frameId ? null : frameId);
      });

      var fullBtn = document.createElement('button');
      fullBtn.type = 'button';
      fullBtn.className = 'ae-icon-btn';
      fullBtn.setAttribute('data-ae-full-btn', '1');
      fullBtn.title = i18nStrings.openFullWindow;
      fullBtn.setAttribute('aria-label', i18nStrings.openFullWindow);
      fullBtn.innerHTML = ICON_FULLSCREEN;
      fullBtn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        window.parent.postMessage({
          type: '__studio_open_full_window',
          frameId: frameId,
          title: title,
          width: widthNum,
          height: heightNum
        }, '*');
      });

      var dlBtn = document.createElement('button');
      dlBtn.type = 'button';
      dlBtn.className = 'ae-icon-btn';
      dlBtn.setAttribute('data-ae-dl-btn', '1');
      dlBtn.title = i18nStrings.exportArtboard;
      dlBtn.setAttribute('aria-label', i18nStrings.exportArtboard);
      dlBtn.innerHTML = ICON_DOWNLOAD;
      dlBtn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        var btnRect = dlBtn.getBoundingClientRect();
        window.parent.postMessage({
          type: '__studio_download_artifact',
          frameId: frameId,
          title: title,
          width: widthNum,
          height: heightNum,
          clientX: btnRect.right,
          clientY: btnRect.bottom
        }, '*');
      });

      var replayBtn = document.createElement('button');
      replayBtn.type = 'button';
      replayBtn.className = 'ae-icon-btn ae-replay-btn';
      replayBtn.setAttribute('data-ae-replay-btn', frameId);
      replayBtn.title = i18nStrings.replay || 'Replay';
      replayBtn.setAttribute('aria-label', i18nStrings.replay || 'Replay');
      replayBtn.innerHTML = ICON_REPLAY;
      replayBtn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        replayFrame(frameId);
      });

      if (!isDesignSystemArtifact) {
        var lockBtn = document.createElement('button');
        lockBtn.type = 'button';
        lockBtn.className = 'ae-icon-btn ae-lock-btn';
        lockBtn.setAttribute('data-lock-btn', frameId);
        lockBtn.setAttribute('data-locked', isFrameLocked(frameId) ? '1' : '0');
        var lockBtnLabel = artifactLocked
          ? i18nStrings.artifactLocked
          : (isFrameLocked(frameId) ? i18nStrings.unlockPage : i18nStrings.lockPage);
        lockBtn.title = lockBtnLabel;
        lockBtn.setAttribute('aria-label', lockBtnLabel);
        lockBtn.innerHTML = isFrameLocked(frameId) ? ICON_LOCK : ICON_UNLOCK;
        lockBtn.addEventListener('click', function (ev) {
          ev.stopPropagation();
          window.parent.postMessage({
            type: '__studio_toggle_frame_lock',
            frameId: frameId
          }, '*');
        });
        actions.appendChild(lockBtn);
      }
      actions.appendChild(fullBtn);
      actions.appendChild(dlBtn);
      actions.appendChild(replayBtn);
      actions.appendChild(playBtn);
      header.appendChild(titleWrap);
      header.appendChild(actions);

      var body = document.createElement('div');
      body.className = 'ae-frame-body';
      body.setAttribute('data-frame-body', frameId);
      body.setAttribute('data-frame-height', String(heightNum));
      body.setAttribute('data-orig-width', String(widthNum));
      body.setAttribute('data-orig-height', String(heightNum));
      body.setAttribute('data-is-iframe', isIframeFrame ? '1' : '0');
      body.setAttribute('data-ae-frame-context', 'overview-edit');
      body.setAttribute('data-ae-in-viewport', '1');
      body.setAttribute('data-loading', '1');
      body.style.width = widthNum + 'px';
      body.style.minHeight = heightNum + 'px';
      var skeletonOverlay = createArtboardSkeleton(widthNum < 600);

      if (isIframeFrame) {
        body.style.height = heightNum + 'px';
        var innerHtml = '';
        try {
          var parsedFrame = JSON.parse(frameEl.textContent || '{}');
          innerHtml = parsedFrame && parsedFrame.html ? parsedFrame.html : '';
        } catch (_err) {
          innerHtml = '';
        }
        if (frameEl.parentNode) {
          frameEl.parentNode.removeChild(frameEl);
        }
        var childIframe = document.createElement('iframe');
        childIframe.className = 'ae-frame-iframe';
        childIframe.setAttribute('sandbox', 'allow-scripts allow-forms allow-modals allow-popups');
        childIframe.setAttribute('title', title);
        childIframes.push({
          frameId: frameId,
          iframe: childIframe,
          body: body,
          innerHtml: innerHtml,
          basePath: basePath,
          hydrated: false,
          width: widthNum,
          height: heightNum
        });
        body.appendChild(childIframe);
        body.appendChild(skeletonOverlay);
      } else {
        if (frameEl.parentNode) {
          frameEl.parentNode.removeChild(frameEl);
        }
        body.appendChild(frameEl);
        body.appendChild(skeletonOverlay);
        (function (nativeBody, nativeFrameEl) {
          var imgs = Array.prototype.slice.call(nativeFrameEl.querySelectorAll ? nativeFrameEl.querySelectorAll('img') : []);
          var pendingImgs = imgs.filter(function (im) { return !im.complete; });
          var settleNative = function () {
            requestAnimationFrame(function () {
              markFrameLoaded(nativeBody);
            });
          };
          if (pendingImgs.length === 0) {
            settleNative();
          } else {
            var remaining = pendingImgs.length;
            var fallbackTimer = setTimeout(settleNative, 380);
            var onOneDone = function () {
              remaining--;
              if (remaining <= 0) {
                clearTimeout(fallbackTimer);
                settleNative();
              }
            };
            pendingImgs.forEach(function (im) {
              im.addEventListener('load', onOneDone, { once: true });
              im.addEventListener('error', onOneDone, { once: true });
            });
          }
        })(body, frameEl);
      }

      var pinLayer = document.createElement('div');
      pinLayer.className = 'ae-pin-layer';
      pinLayer.setAttribute('data-pin-layer', frameId);
      body.appendChild(pinLayer);

      col.appendChild(header);
      col.appendChild(body);
      col.style.width = widthNum + 'px';

      descriptors.push({
        col: col,
        rowKey: rowKey,
        x: xNum,
        y: yNum,
        width: widthNum,
        height: heightNum,
        hasCoords: hasCoords
      });
    });

    if (hasSpatial) {
      var minX = Infinity;
      var minY = Infinity;
      var maxX = -Infinity;
      var maxY = -Infinity;
      var headerTotalH = 82;

      descriptors.forEach(function (d) {
        minX = Math.min(minX, d.x);
        minY = Math.min(minY, d.y - headerTotalH);
        maxX = Math.max(maxX, d.x + d.width);
        maxY = Math.max(maxY, d.y + d.height);
      });

      var annDescriptors = rawAnnotations.map(function (annEl) {
        var ax = Number(annEl.getAttribute('data-ae-x')) || 0;
        var ay = Number(annEl.getAttribute('data-ae-y')) || 0;
        var aMaxW = Number(annEl.getAttribute('data-ae-max-w')) || 1200;
        var aKind = annEl.getAttribute('data-ae-kind') || 'title1';
        var aText = annEl.textContent || '';
        if (annEl.parentNode) annEl.parentNode.removeChild(annEl);
        minX = Math.min(minX, ax);
        minY = Math.min(minY, ay);
        maxX = Math.max(maxX, ax + Math.min(aMaxW, 1200));
        maxY = Math.max(maxY, ay + 100);
        return { x: ax, y: ay, kind: aKind, text: aText };
      });

      if (!isFinite(minX)) {
        minX = 0;
        minY = 0;
        maxX = 1440;
        maxY = 900;
      }

      var padX = 80;
      var padY = 80;
      world.setAttribute('data-spatial', '1');
      world.style.width = Math.max(800, maxX - minX + padX * 2) + 'px';
      world.style.height = Math.max(600, maxY - minY + padY * 2) + 'px';

      annDescriptors.forEach(function (ann) {
        var annNode = document.createElement('div');
        annNode.className = 'ae-canvas-annotation';
        annNode.setAttribute('data-kind', ann.kind);
        annNode.textContent = ann.text;
        annNode.style.left = (ann.x - minX + padX) + 'px';
        annNode.style.top = (ann.y - minY + padY) + 'px';
        world.appendChild(annNode);
      });

      descriptors.forEach(function (d) {
        d.col.style.left = (d.x - minX + padX) + 'px';
        d.col.style.top = (d.y - minY + padY - headerTotalH) + 'px';
        world.appendChild(d.col);
      });
    } else {
      rawAnnotations.forEach(function (annEl) {
        if (annEl.parentNode) annEl.parentNode.removeChild(annEl);
      });
      descriptors.forEach(function (d) {
        if (!rowMap[d.rowKey]) {
          var rowEl = document.createElement('div');
          rowEl.className = 'ae-frame-row';
          rowEl.setAttribute('data-frame-row', d.rowKey);
          rowMap[d.rowKey] = rowEl;
          rowOrder.push(rowEl);
        }
        rowMap[d.rowKey].appendChild(d.col);
      });
      rowOrder.forEach(function (rowEl) {
        world.appendChild(rowEl);
      });
    }

    stage.appendChild(world);

    var backBtn = document.createElement('button');
    backBtn.id = 'ae-back-overview-btn';
    backBtn.type = 'button';
    backBtn.textContent = i18nStrings.backToOverview;
    backBtn.addEventListener('click', function () {
      fitAll();
    });

    document.body.insertBefore(stage, document.body.firstChild);
    document.body.appendChild(backBtn);
    scriptsAndStyles.forEach(function (n) {
      if (!n.parentNode) document.body.appendChild(n);
    });

    return stage;
  }

  var stageEl = setupSingleLayerStage();
  var worldEl = document.getElementById('ae-canvas-world');
  var backBtnEl = document.getElementById('ae-back-overview-btn');

  function getFramesSummary() {
    return Array.prototype.slice.call(document.querySelectorAll('.ae-frame-col')).map(function (col) {
      var id = col.getAttribute('data-frame-col') || '';
      var titleEl = col.querySelector('.ae-frame-title');
      var bodyEl = col.querySelector('.ae-frame-body');
      var origW = Number(bodyEl && bodyEl.getAttribute('data-orig-width'));
      var origH = Number(bodyEl && bodyEl.getAttribute('data-orig-height'));
      return {
        id: id,
        title: titleEl ? titleEl.textContent : id,
        width: origW || (bodyEl ? bodyEl.offsetWidth : 1440),
        height: origH || Number(bodyEl && bodyEl.getAttribute('data-frame-height')) || 900
      };
    });
  }

  function restoreFrameOrigDimensions(col) {
    if (!col) return;
    var body = col.querySelector('.ae-frame-body');
    if (!body) return;
    var origW = Number(body.getAttribute('data-orig-width')) || 1440;
    var origH = Number(body.getAttribute('data-orig-height')) || 900;
    var isIframe = body.getAttribute('data-is-iframe') === '1';
    col.style.width = origW + 'px';
    body.style.width = origW + 'px';
    body.style.minHeight = origH + 'px';
    body.style.height = isIframe ? (origH + 'px') : '';
    body.style.maxHeight = '';
    body.removeAttribute('data-ae-scroll-host');
    body.style.removeProperty('--ae-viewport-h');
    body.scrollTop = 0;
  }

  function getActiveSingleFrameElements() {
    if (!activeSingleFrameId) return null;
    var col = document.querySelector('[data-frame-col="' + activeSingleFrameId + '"]');
    if (!col) return null;
    var body = col.querySelector('.ae-frame-body');
    if (!body) return null;
    return {
      col: col,
      body: body,
      origW: Number(body.getAttribute('data-orig-width')) || 1440,
      origH: Number(body.getAttribute('data-orig-height')) || 900,
      isIframe: body.getAttribute('data-is-iframe') === '1'
    };
  }

  function clampSingleViewport() {
    if (canvasViewMode !== 'single') return;
    var info = getActiveSingleFrameElements();
    if (!info) return;
    var sw = stageEl.clientWidth || window.innerWidth || 1280;
    var sh = stageEl.clientHeight || window.innerHeight || 800;
    var padX = singleFitMode === 'fit' ? Math.min(24, Math.floor(sw / 4)) : 0;
    var padY = singleFitMode === 'fit' ? Math.min(24, Math.floor(sh / 4)) : 0;
    var contentW = Math.max(info.col.offsetWidth || info.origW, 1) * viewport.zoom;
    var contentH = Math.max(info.body.offsetHeight || info.col.offsetHeight || info.origH, 1) * viewport.zoom;
    var nx = viewport.x;
    var ny = viewport.y;
    if (contentW <= sw - padX * 2 + 1) {
      nx = Math.round((sw - contentW) / 2);
    } else {
      nx = Math.min(padX, Math.max(sw - padX - contentW, nx));
    }
    if (contentH <= sh - padY * 2 + 1) {
      ny = Math.round((sh - contentH) / 2);
    } else {
      ny = Math.min(padY, Math.max(sh - padY - contentH, ny));
    }
    viewport.x = nx;
    viewport.y = ny;
  }

  function syncOverviewPlayScrollHosts() {
    if (canvasViewMode !== 'overview') return;
    Array.prototype.slice.call(document.querySelectorAll('.ae-frame-col')).forEach(function (col) {
      var body = col.querySelector('.ae-frame-body');
      if (!body || body.getAttribute('data-is-iframe') === '1') return;
      var fid = body.getAttribute('data-frame-body');
      var isPlaying = Boolean(playingFrameId && fid === playingFrameId);
      if (isPlaying) {
        var origH = Number(body.getAttribute('data-orig-height')) || Number(body.getAttribute('data-frame-height')) || 900;
        body.style.setProperty('--ae-viewport-h', origH + 'px');
        var frameRoot = body.querySelector(':scope > [data-ae-frame]') || body;
        var contentH = Math.max(
          body.scrollHeight || 0,
          body.offsetHeight || 0,
          frameRoot ? (frameRoot.scrollHeight || 0) : 0,
          frameRoot ? (frameRoot.offsetHeight || 0) : 0
        );
        if (contentH > origH + 1) {
          body.style.height = origH + 'px';
          body.style.maxHeight = origH + 'px';
          body.setAttribute('data-ae-scroll-host', '1');
        } else {
          body.style.height = '';
          body.style.maxHeight = '';
          body.removeAttribute('data-ae-scroll-host');
        }
      } else if (
        body.getAttribute('data-ae-scroll-host') === '1' ||
        body.style.maxHeight ||
        body.style.getPropertyValue('--ae-viewport-h')
      ) {
        restoreFrameOrigDimensions(col);
      }
    });
  }

  function syncPlayState() {
    if (document.documentElement) {
      document.documentElement.setAttribute('data-ae-context', playingFrameId ? 'playing' : 'overview-edit');
    }
    Array.prototype.slice.call(document.querySelectorAll('.ae-frame-body')).forEach(function (body) {
      var fid = body.getAttribute('data-frame-body');
      if (playingFrameId && fid === playingFrameId) {
        body.setAttribute('data-playing', '1');
        body.setAttribute('data-ae-frame-context', 'playing');
      } else {
        body.removeAttribute('data-playing');
        body.setAttribute('data-ae-frame-context', 'overview-edit');
      }
    });
    syncOverviewPlayScrollHosts();
    Array.prototype.slice.call(document.querySelectorAll('.ae-play-btn')).forEach(function (btn) {
      var fid = btn.getAttribute('data-play-btn');
      var active = Boolean(playingFrameId && fid === playingFrameId);
      btn.setAttribute('data-playing', active ? '1' : '0');
      btn.innerHTML = (active ? ICON_STOP : ICON_PLAY) + '<span></span>';
      var labelEl = btn.querySelector('span');
      if (labelEl) {
        labelEl.textContent = active ? i18nStrings.exitPlay : i18nStrings.play;
      }
    });
    if (backBtnEl) {
      backBtnEl.textContent = playingFrameId
        ? i18nStrings.exitPlayAndOverview
        : i18nStrings.backToOverview;
      backBtnEl.setAttribute('data-visible', (canvasViewMode !== 'single' && (focusedFrameId || playingFrameId)) ? '1' : '0');
    }
    syncChildModes();
    syncInfiniteLoopThrottling();
  }

  function applyI18nStrings() {
    if (stageEl) {
      stageEl.style.setProperty('--ae-locked-suffix', JSON.stringify(i18nStrings.lockedSuffix || ' · Locked'));
    }
    Array.prototype.slice.call(document.querySelectorAll('[data-ae-full-btn="1"]')).forEach(function (btn) {
      btn.title = i18nStrings.openFullWindow;
      btn.setAttribute('aria-label', i18nStrings.openFullWindow);
    });
    Array.prototype.slice.call(document.querySelectorAll('[data-ae-dl-btn="1"]')).forEach(function (btn) {
      btn.title = i18nStrings.exportArtboard;
      btn.setAttribute('aria-label', i18nStrings.exportArtboard);
    });
    Array.prototype.slice.call(document.querySelectorAll('[data-ae-replay-btn]')).forEach(function (btn) {
      var replayLabel = i18nStrings.replay || 'Replay';
      btn.title = replayLabel;
      btn.setAttribute('aria-label', replayLabel);
    });
    syncLockVisuals();
    syncPlayState();
  }

  function notifyPlayModeScrollChange(playing, frameId) {
    var fire = function () {
      try {
        window.dispatchEvent(new Event('resize'));
      } catch (_e) {}
      try {
        window.dispatchEvent(new CustomEvent('antielement:playmode', {
          detail: { playing: Boolean(playing), frameId: frameId || null }
        }));
      } catch (_e2) {}
    };
    fire();
    requestAnimationFrame(fire);
  }

  function setPlayingFrame(frameId) {
    var prevPlayingId = playingFrameId;
    var prevInfo = canvasViewMode === 'single' ? getActiveSingleFrameElements() : null;
    var enteringNativePlay = Boolean(
      !prevPlayingId &&
      frameId &&
      canvasViewMode === 'single' &&
      prevInfo &&
      !prevInfo.isIframe &&
      frameId === activeSingleFrameId
    );
    var exitingNativePlay = Boolean(
      prevPlayingId &&
      !frameId &&
      canvasViewMode === 'single' &&
      prevInfo &&
      !prevInfo.isIframe
    );
    var preservedPanY = enteringNativePlay
      ? Math.max(0, Math.round(-viewport.y / Math.max(viewport.zoom || 1, 0.01)))
      : 0;
    var preservedScrollTop = exitingNativePlay
      ? (prevInfo.body.scrollTop || 0)
      : 0;

    playingFrameId = frameId || null;
    if (playingFrameId) {
      mode = 'interact';
      spaceHeld = false;
      stageEl.setAttribute('data-mode', 'interact');
      clearSelection();
    }
    if (canvasViewMode === 'single') {
      if (playingFrameId && playingFrameId !== activeSingleFrameId) {
        enterSingleView(playingFrameId, singleFitMode);
        notifyPlayModeScrollChange(true, playingFrameId);
        return;
      }
      applySingleLayout(Boolean(playingFrameId));
      var curInfo = getActiveSingleFrameElements();
      if (enteringNativePlay && curInfo && curInfo.body && preservedPanY > 0) {
        curInfo.body.scrollTop = preservedPanY;
      } else if (exitingNativePlay && curInfo && curInfo.body && preservedScrollTop > 0) {
        viewport.y = -Math.round(preservedScrollTop * (viewport.zoom || 1));
        applyTransform({ syncState: false, immediateReport: true, includeFrames: false });
      }
      notifyPlayModeScrollChange(Boolean(playingFrameId), playingFrameId);
      return;
    }
    syncPlayState();
    if (playingFrameId) {
      focusFrame(playingFrameId);
    } else {
      applyTransform({ syncState: true, immediateReport: true, includeFrames: true });
    }
    notifyPlayModeScrollChange(Boolean(playingFrameId), playingFrameId);
  }

  function getCachedFramesSummary() {
    if (!cachedFramesSummary) {
      cachedFramesSummary = getFramesSummary();
    }
    return cachedFramesSummary;
  }

  function emitViewportState(includeFrames) {
    var focusedId = canvasViewMode === 'single' ? activeSingleFrameId : focusedFrameId;
    var zoomPct = Math.round(viewport.zoom * 100);
    var posX = Math.round(viewport.x / 2);
    var posY = Math.round(viewport.y / 2);
    var stateKey = zoomPct + '|' + posX + '|' + posY + '|' + (focusedId || '') + '|' + canvasViewMode + '|' + singleFitMode + '|' + (playingFrameId || '');
    lastStateReportAt = Date.now();
    lastReportedKey = stateKey;
    var payload = {
      type: '__studio_viewport_state',
      x: Number(viewport.x.toFixed(2)),
      y: Number(viewport.y.toFixed(2)),
      zoom: Number(viewport.zoom.toFixed(4)),
      focusedFrameId: focusedId,
      viewMode: canvasViewMode,
      singleFitMode: singleFitMode,
      playingFrameId: playingFrameId
    };
    if (includeFrames || !cachedFramesSummary) {
      payload.frames = getCachedFramesSummary();
    }
    window.parent.postMessage(payload, '*');
  }

  function postContextMenu(payload) {
    contextMenuMaybeOpen = true;
    window.parent.postMessage(payload, '*');
  }

  function dismissContextMenuIfOpen() {
    if (!contextMenuMaybeOpen) return;
    contextMenuMaybeOpen = false;
    window.parent.postMessage({ type: '__studio_dismiss_context_menu' }, '*');
  }

  function isTransformGestureActive() {
    return isZooming || isWheelPanning || isPointerPanning;
  }

  function updateFrameViewportVisibility() {
    var sw = stageEl.clientWidth || window.innerWidth || 1280;
    var sh = stageEl.clientHeight || window.innerHeight || 800;
    var margin = 120;
    Array.prototype.slice.call(document.querySelectorAll('.ae-frame-body')).forEach(function (body) {
      var fid = body.getAttribute('data-frame-body') || '';
      if (canvasViewMode === 'single') {
        body.setAttribute('data-ae-in-viewport', fid === activeSingleFrameId ? '1' : '0');
        return;
      }
      var r = body.getBoundingClientRect();
      var visible = r.width > 0 && r.height > 0 &&
        r.right >= -margin && r.left <= sw + margin &&
        r.bottom >= -margin && r.top <= sh + margin;
      body.setAttribute('data-ae-in-viewport', visible ? '1' : '0');
    });
  }

  function syncInfiniteLoopThrottling() {
    var gestureActive = isTransformGestureActive() || Boolean(document.hidden);
    Array.prototype.slice.call(document.querySelectorAll('.ae-frame-body')).forEach(function (body) {
      var fid = body.getAttribute('data-frame-body') || '';
      var inView = body.getAttribute('data-ae-in-viewport') !== '0';
      var shouldPause = !inView || gestureActive;
      if (body.getAttribute('data-is-iframe') === '1') {
        var cEntry = findChildEntryByFrameId(fid);
        if (cEntry && cEntry.hydrated && cEntry.iframe && cEntry.iframe.contentWindow) {
          var throttleKey = (shouldPause ? '1' : '0') + ':' + (inView ? '1' : '0') + ':' + (gestureActive ? '1' : '0');
          if (cEntry._lastThrottleKey !== throttleKey) {
            cEntry._lastThrottleKey = throttleKey;
            try {
              cEntry.iframe.contentWindow.postMessage({
                type: '__ae_child_set_throttle',
                paused: shouldPause,
                inViewport: inView,
                interacting: gestureActive
              }, '*');
            } catch (_e) {}
          }
        }
        return;
      }
      var frameRoot = body.querySelector(':scope > [data-ae-frame]');
      if (!frameRoot) return;
      var anims = typeof frameRoot.getAnimations === 'function'
        ? frameRoot.getAnimations({ subtree: true })
        : (typeof document.getAnimations === 'function'
            ? document.getAnimations().filter(function (a) {
                var t = a && a.effect && a.effect.target;
                return Boolean(t && frameRoot.contains(t));
              })
            : []);
      for (var i = 0; i < anims.length; i++) {
        var a = anims[i];
        if (!a) continue;
        var tEl = a.effect && a.effect.target;
        if (tEl && tEl.closest && tEl.closest('.ae-frame-skeleton, .ae-frame-agent-veil, .ae-pin-layer')) continue;
        var timing = a.effect && typeof a.effect.getComputedTiming === 'function'
          ? a.effect.getComputedTiming()
          : (a.effect && typeof a.effect.getTiming === 'function' ? a.effect.getTiming() : null);
        var iters = timing && typeof timing.iterations === 'number' ? timing.iterations : 1;
        if (isFinite(iters) && iters !== Infinity) continue;
        if (shouldPause) {
          if (a.playState === 'running' && !a.__aePausedByHost) {
            a.__aePausedByHost = true;
            try { a.pause(); } catch (_e1) {}
          }
        } else if (a.__aePausedByHost) {
          a.__aePausedByHost = false;
          try { a.play(); } catch (_e2) {}
        }
      }
    });
  }

  function initFrameViewportObserver() {
    if (frameIntersectionObserver || typeof IntersectionObserver !== 'function') {
      updateFrameViewportVisibility();
      syncInfiniteLoopThrottling();
      return;
    }
    frameIntersectionObserver = new IntersectionObserver(function (entries) {
      var changed = false;
      for (var i = 0; i < entries.length; i++) {
        var entry = entries[i];
        var nextVal = entry.isIntersecting ? '1' : '0';
        if (canvasViewMode === 'single') {
          var efid = entry.target.getAttribute('data-frame-body') || '';
          nextVal = efid === activeSingleFrameId ? '1' : '0';
        }
        if (entry.target.getAttribute('data-ae-in-viewport') !== nextVal) {
          entry.target.setAttribute('data-ae-in-viewport', nextVal);
          changed = true;
        }
      }
      if (changed) {
        syncInfiniteLoopThrottling();
      }
    }, { root: stageEl, rootMargin: '120px', threshold: 0 });
    Array.prototype.slice.call(document.querySelectorAll('.ae-frame-body')).forEach(function (body) {
      frameIntersectionObserver.observe(body);
    });
  }

  function isHiddenNativeOverlayEl(el, stopEl) {
    var curr = el;
    var guard = 0;
    while (curr && curr.nodeType === 1 && guard++ < 64) {
      if (curr.hidden === true) return true;
      if (curr.getAttribute) {
        if (curr.getAttribute('aria-hidden') === 'true') return true;
        if (curr.getAttribute('data-state') === 'closed') return true;
      }
      if (curr.tagName && curr.tagName.toUpperCase() === 'DIALOG' && !curr.open) return true;
      var cs = window.getComputedStyle ? window.getComputedStyle(curr) : null;
      if (cs) {
        if (cs.display === 'none' || cs.visibility === 'hidden') return true;
        if (cs.pointerEvents === 'none' && parseFloat(cs.opacity || '1') === 0) return true;
      }
      if (curr === stopEl || curr === document.body || curr === document.documentElement) break;
      curr = curr.parentElement;
    }
    return false;
  }

  function isPositiveNativeEntrance(anim, el) {
    if (el && el.hasAttribute && el.hasAttribute('data-ae-enter')) return true;
    var effect = anim && anim.effect;
    if (!effect || typeof effect.getKeyframes !== 'function') return true;
    try {
      var frames = effect.getKeyframes();
      if (!Array.isArray(frames) || frames.length < 2) return true;
      var first = frames[0] || {};
      var last = frames[frames.length - 1] || {};
      var startOp = first.opacity !== undefined && first.opacity !== '' ? Number(first.opacity) : 1;
      var endOp = last.opacity !== undefined && last.opacity !== '' ? Number(last.opacity) : 1;
      if (isFinite(startOp) && isFinite(endOp)) {
        return endOp >= 0.9 && endOp >= startOp;
      }
    } catch (_e) {}
    return true;
  }

  function replayFrame(frameId) {
    var targetId = frameId || playingFrameId || activeSingleFrameId || focusedFrameId;
    if (!targetId) {
      var firstSummary = getCachedFramesSummary()[0];
      targetId = firstSummary ? firstSummary.id : null;
    }
    if (!targetId) return;

    var childEntry = findChildEntryByFrameId(targetId);
    if (childEntry && childEntry.iframe && childEntry.iframe.contentWindow) {
      try {
        childEntry.iframe.contentWindow.postMessage({
          type: '__ae_child_replay',
          frameId: targetId
        }, '*');
      } catch (_e) {}
      return;
    }

    var col = document.querySelector('[data-frame-col="' + targetId + '"]');
    var body = col ? col.querySelector('.ae-frame-body') : null;
    var frameRoot = (body && body.querySelector(':scope > [data-ae-frame]')) || body;
    if (!frameRoot) return;

    if (body && body.getAttribute('data-ae-scroll-host') === '1') {
      body.scrollTop = 0;
    }
    if (window.aeCanvas && typeof window.aeCanvas.getScrollHost === 'function') {
      var scrollHost = window.aeCanvas.getScrollHost(frameRoot);
      if (scrollHost && scrollHost !== window && typeof scrollHost.scrollTop === 'number') {
        scrollHost.scrollTop = 0;
      }
    }

    var isManaged = Boolean(
      (document.documentElement && document.documentElement.getAttribute('data-ae-replay-managed') === '1') ||
      (body && body.getAttribute('data-ae-replay-managed') === '1') ||
      (frameRoot.getAttribute && (frameRoot.getAttribute('data-ae-replay-managed') === '1' || frameRoot.hasAttribute('data-ae-enter'))) ||
      (frameRoot.querySelector && frameRoot.querySelector('[data-ae-replay-managed="1"], [data-ae-enter]'))
    );

    if (isManaged) {
      if (window.aeCanvas && typeof window.aeCanvas.replayCss === 'function') {
        window.aeCanvas.replayCss(frameRoot);
      }
      window.dispatchEvent(new CustomEvent('antielement:replay', {
        detail: { frameId: targetId, preserveState: true }
      }));
      return;
    }

    var anims = typeof frameRoot.getAnimations === 'function'
      ? frameRoot.getAnimations({ subtree: true })
      : (typeof document.getAnimations === 'function'
          ? document.getAnimations().filter(function (a) {
              var t = a && a.effect && a.effect.target;
              return Boolean(t && frameRoot.contains(t));
            })
          : []);
    for (var i = 0; i < anims.length; i++) {
      var a = anims[i];
      if (!a) continue;
      if (typeof CSSTransition !== 'undefined' && a instanceof CSSTransition) continue;
      if (typeof a.transitionProperty === 'string' || (a.constructor && a.constructor.name === 'CSSTransition')) continue;
      var target = a.effect && a.effect.target;
      if (!target || target.nodeType !== 1) continue;
      if (target.closest && target.closest('.ae-frame-skeleton, .ae-frame-agent-veil, .ae-pin-layer')) continue;
      if (isHiddenNativeOverlayEl(target, frameRoot)) continue;
      var timing = a.effect && typeof a.effect.getComputedTiming === 'function'
        ? a.effect.getComputedTiming()
        : (a.effect && typeof a.effect.getTiming === 'function' ? a.effect.getTiming() : null);
      var iters = timing && typeof timing.iterations === 'number' ? timing.iterations : 1;
      if (!isFinite(iters) || iters === Infinity) continue;
      if (!isPositiveNativeEntrance(a, target)) continue;
      try {
        a.cancel();
        a.play();
      } catch (_e2) {}
    }
    window.dispatchEvent(new CustomEvent('antielement:replay', {
      detail: { frameId: targetId, preserveState: true }
    }));
  }

  function setTransformActiveFlag(active) {
    var next = Boolean(active);
    if (document.documentElement) {
      if (next) {
        document.documentElement.setAttribute('data-ae-canvas-interacting', '1');
      } else {
        document.documentElement.removeAttribute('data-ae-canvas-interacting');
      }
    }
    if (!next) {
      updateFrameViewportVisibility();
    }
    syncInfiniteLoopThrottling();
    if (next === transformActivePosted) return;
    transformActivePosted = next;
    window.parent.postMessage({ type: '__studio_viewport_transform_active', active: next }, '*');
  }

  function cacheSelectedWorldRect() {
    if (!selectedTarget || cachedSelectedWorldRect) return;
    var r = null;
    if (selectedTarget.kind === 'child') {
      r = computeChildScreenRect(selectedTarget);
    } else if (selectedTarget.kind === 'frame-container' && selectedTarget.frameBody && selectedTarget.frameBody.isConnected) {
      var fr = selectedTarget.frameBody.getBoundingClientRect();
      r = { left: fr.left, top: fr.top, width: Math.max(2, fr.width), height: Math.max(2, fr.height) };
    } else if (selectedTarget.el && selectedTarget.el.isConnected) {
      var nr = selectedTarget.el.getBoundingClientRect();
      r = { left: nr.left, top: nr.top, width: Math.max(2, nr.width), height: Math.max(2, nr.height) };
    }
    if (!r) return;
    var z = viewport.zoom || 1;
    cachedSelectedWorldRect = {
      x: (r.left - viewport.x) / z,
      y: (r.top - viewport.y) / z,
      w: r.width / z,
      h: r.height / z
    };
  }

  function syncBackgroundGrid(forceSize) {
    if (forceSize || Math.abs(viewport.zoom - lastBgZoom) > 0.0005) {
      var step = Math.max(12, 24 * viewport.zoom);
      stageEl.style.backgroundSize = step + 'px ' + step + 'px';
      lastBgZoom = viewport.zoom;
    }
    stageEl.style.backgroundPosition = viewport.x + 'px ' + viewport.y + 'px';
  }

  function finishTransformGestureIfIdle() {
    if (isTransformGestureActive()) return;
    cachedSelectedWorldRect = null;
    setTransformActiveFlag(false);
    syncBackgroundGrid(true);
    if (selectedTarget) {
      updateSelectionBoxRect(true);
    }
    if (multiSelectedFrames.length > 0) {
      updateMultiSelectionBoxes();
    }
    reportViewportState(true, false);
  }

  function beginZoomGesture() {
    cacheSelectedWorldRect();
    if (!isZooming) {
      isZooming = true;
      stageEl.setAttribute('data-zooming', '1');
      outerLastHoverTarget = null;
      if (hoverBox) hoverBox.style.display = 'none';
      setTransformActiveFlag(true);
    }
    if (zoomSettleTimer) {
      clearTimeout(zoomSettleTimer);
    }
    zoomSettleTimer = setTimeout(function () {
      zoomSettleTimer = 0;
      isZooming = false;
      stageEl.removeAttribute('data-zooming');
      finishTransformGestureIfIdle();
    }, 140);
  }

  function beginWheelPanGesture() {
    cacheSelectedWorldRect();
    if (!isWheelPanning) {
      isWheelPanning = true;
      stageEl.setAttribute('data-wheel-panning', '1');
      outerLastHoverTarget = null;
      if (hoverBox) hoverBox.style.display = 'none';
      setTransformActiveFlag(true);
    }
    if (wheelPanSettleTimer) {
      clearTimeout(wheelPanSettleTimer);
    }
    wheelPanSettleTimer = setTimeout(function () {
      wheelPanSettleTimer = 0;
      isWheelPanning = false;
      stageEl.removeAttribute('data-wheel-panning');
      finishTransformGestureIfIdle();
    }, 120);
  }

  function beginPointerPanGesture() {
    cacheSelectedWorldRect();
    isPointerPanning = true;
    setTransformActiveFlag(true);
  }

  function endPointerPanGesture() {
    if (!isPointerPanning) return;
    isPointerPanning = false;
    finishTransformGestureIfIdle();
  }

  function reportViewportState(immediate, includeFrames) {
    var focusedId = canvasViewMode === 'single' ? activeSingleFrameId : focusedFrameId;
    var zoomPct = Math.round(viewport.zoom * 100);
    var posX = Math.round(viewport.x / 2);
    var posY = Math.round(viewport.y / 2);
    var stateKey = zoomPct + '|' + posX + '|' + posY + '|' + (focusedId || '') + '|' + canvasViewMode + '|' + singleFitMode + '|' + (playingFrameId || '');
    if (!immediate && !includeFrames && stateKey === lastReportedKey) {
      return;
    }
    if (immediate || includeFrames) {
      if (stateReportTimer) {
        clearTimeout(stateReportTimer);
        stateReportTimer = 0;
      }
      emitViewportState(includeFrames);
      return;
    }
    var interval = isTransformGestureActive() ? 160 : 80;
    var elapsed = Date.now() - lastStateReportAt;
    if (elapsed >= interval) {
      if (stateReportTimer) {
        clearTimeout(stateReportTimer);
        stateReportTimer = 0;
      }
      emitViewportState(false);
    } else if (!stateReportTimer) {
      stateReportTimer = setTimeout(function () {
        stateReportTimer = 0;
        emitViewportState(false);
      }, Math.max(16, interval - elapsed));
    }
  }

  function applyTransform(opts) {
    var syncState = Boolean(opts && opts.syncState);
    var immediateReport = Boolean(opts && opts.immediateReport);
    var includeFrames = Boolean(opts && opts.includeFrames);
    if (canvasViewMode === 'single') {
      clampSingleViewport();
    }
    worldEl.style.transform = 'translate3d(' + viewport.x + 'px, ' + viewport.y + 'px, 0) scale(' + viewport.zoom + ')';
    if (!isZooming) {
      syncBackgroundGrid(false);
    }
    if (syncState) {
      cachedFramesSummary = getFramesSummary();
      updateFrameViewportVisibility();
      syncPlayState();
    }
    var activeGesture = isTransformGestureActive();
    if (selectedTarget) {
      if (activeGesture && cachedSelectedWorldRect && selectionBox && effectiveMode() === 'interact' && !playingFrameId) {
        selectionBox.style.display = 'block';
        selectionBox.style.transform = 'translate3d(' + (viewport.x + cachedSelectedWorldRect.x * viewport.zoom) + 'px, ' + (viewport.y + cachedSelectedWorldRect.y * viewport.zoom) + 'px, 0)';
        selectionBox.style.width = Math.max(2, cachedSelectedWorldRect.w * viewport.zoom) + 'px';
        selectionBox.style.height = Math.max(2, cachedSelectedWorldRect.h * viewport.zoom) + 'px';
      } else if (!activeGesture) {
        updateSelectionBoxRect(true);
      }
    }
    if (multiSelectedFrames.length > 0 && !activeGesture) {
      updateMultiSelectionBoxes();
    }
    reportViewportState(immediateReport || syncState, includeFrames || syncState);
  }

  function scheduleTransformFrame() {
    if (transformRafId) return;
    transformRafId = requestAnimationFrame(function () {
      transformRafId = 0;
      applyTransform();
    });
  }

  function applySingleLayout(resetViewport) {
    if (canvasViewMode !== 'single') return;
    var sw = stageEl.clientWidth || window.innerWidth || 1280;
    var sh = stageEl.clientHeight || window.innerHeight || 800;
    var cols = Array.prototype.slice.call(document.querySelectorAll('.ae-frame-col'));
    cols.forEach(function (col) {
      var fid = col.getAttribute('data-frame-col');
      if (fid === activeSingleFrameId) {
        col.setAttribute('data-single-active', '1');
      } else {
        col.removeAttribute('data-single-active');
        restoreFrameOrigDimensions(col);
      }
    });
    var info = getActiveSingleFrameElements();
    if (!info) return;

    stageEl.setAttribute('data-view', 'single');
    stageEl.setAttribute('data-fit', singleFitMode);

    var isNativePlaying = Boolean(!info.isIframe && playingFrameId && playingFrameId === activeSingleFrameId);
    var prevScrollTop = isNativePlaying ? (info.body.scrollTop || 0) : 0;

    if (singleFitMode === 'fill') {
      info.col.style.width = sw + 'px';
      info.body.style.width = sw + 'px';
      info.body.style.minHeight = sh + 'px';
      if (isNativePlaying) {
        info.body.style.height = sh + 'px';
        info.body.style.maxHeight = sh + 'px';
        info.body.setAttribute('data-ae-scroll-host', '1');
        info.body.style.setProperty('--ae-viewport-h', sh + 'px');
        viewport = { zoom: 1, x: 0, y: 0 };
      } else {
        info.body.style.height = info.isIframe ? (sh + 'px') : 'auto';
        info.body.style.maxHeight = '';
        info.body.removeAttribute('data-ae-scroll-host');
        info.body.style.removeProperty('--ae-viewport-h');
        info.body.scrollTop = 0;
        if (resetViewport) {
          viewport = { zoom: 1, x: 0, y: 0 };
        }
      }
    } else {
      restoreFrameOrigDimensions(info.col);
      var actualH = info.isIframe
        ? info.origH
        : Math.max(info.origH, info.body.offsetHeight || info.origH);
      var fitPad = Math.min(24, Math.floor(Math.min(sw, sh) / 4));
      var pad = fitPad * 2;
      var fitZoom = actualH <= 1400
        ? clampZoom(Math.min(1, (sw - pad) / info.origW, (sh - pad) / actualH))
        : clampZoom(Math.min(1, (sw - pad) / info.origW));
      var fitViewportH = Math.max(320, Math.floor((sh - pad) / Math.max(fitZoom, 0.1)));
      if (isNativePlaying && actualH > fitViewportH + 1) {
        info.body.style.height = fitViewportH + 'px';
        info.body.style.maxHeight = fitViewportH + 'px';
        info.body.setAttribute('data-ae-scroll-host', '1');
        info.body.style.setProperty('--ae-viewport-h', fitViewportH + 'px');
        if (resetViewport) {
          viewport = {
            zoom: fitZoom,
            x: Math.round((sw - info.origW * fitZoom) / 2),
            y: Math.max(fitPad, Math.round((sh - fitViewportH * fitZoom) / 2))
          };
        }
      } else if (resetViewport) {
        var scaledH = actualH * fitZoom;
        viewport = {
          zoom: fitZoom,
          x: Math.round((sw - info.origW * fitZoom) / 2),
          y: scaledH <= sh - pad ? Math.round((sh - scaledH) / 2) : fitPad
        };
      }
    }

    applyTransform({ syncState: true, immediateReport: true, includeFrames: true });

    if (isNativePlaying && prevScrollTop > 0) {
      info.body.scrollTop = prevScrollTop;
    }

    if (singleFitMode === 'fill') {
      outerLastHoverTarget = null;
      if (hoverBox) hoverBox.style.display = 'none';
      if (selectedTarget) {
        var isRootSelected = selectedTarget.kind === 'child'
          ? Boolean(selectedTarget.selector === 'frame' || selectedTarget.isOutermost)
          : isOutermostNativeContainer(selectedTarget.el, selectedTarget.frameBody, selectedTarget.frameRoot);
        if (isRootSelected) {
          clearSelection();
        }
      }
    }

    if (selectedTarget && selectedTarget.kind === 'child' && selectedTarget.entry && selectedTarget.entry.iframe && selectedTarget.entry.iframe.contentWindow) {
      requestAnimationFrame(function () {
        try {
          if (selectedTarget && selectedTarget.kind === 'child' && selectedTarget.entry.iframe.contentWindow) {
            selectedTarget.entry.iframe.contentWindow.postMessage({
              type: '__ae_child_refresh_selection',
              selector: selectedTarget.selector || 'frame'
            }, '*');
          }
        } catch (_e) {}
      });
    }
  }

  function enterSingleView(frameId, fitMode) {
    var summaries = getFramesSummary();
    var targetId = frameId || activeSingleFrameId || focusedFrameId || (summaries[0] && summaries[0].id) || null;
    if (!targetId) return;
    if (selectedTarget) {
      var selFid = selectedTarget.kind === 'child'
        ? selectedTarget.entry.frameId
        : (selectedTarget.frameBody && selectedTarget.frameBody.getAttribute('data-frame-body'));
      if (selFid !== targetId) {
        clearSelection(true);
      }
    }
    if (playingFrameId && playingFrameId !== targetId) {
      playingFrameId = null;
    }
    if (activeSingleFrameId && activeSingleFrameId !== targetId) {
      var prevCol = document.querySelector('[data-frame-col="' + activeSingleFrameId + '"]');
      restoreFrameOrigDimensions(prevCol);
    }
    canvasViewMode = 'single';
    activeSingleFrameId = targetId;
    focusedFrameId = targetId;
    if (fitMode === 'fill' || fitMode === 'fit') {
      singleFitMode = fitMode;
    }
    var targetChild = findChildEntryByFrameId(targetId);
    if (targetChild && !targetChild.hydrated) {
      hydrateChildEntry(targetChild);
    }
    applySingleLayout(true);
  }

  function exitSingleView() {
    var wasPlaying = Boolean(playingFrameId);
    canvasViewMode = 'overview';
    activeSingleFrameId = null;
    playingFrameId = null;
    stageEl.removeAttribute('data-view');
    stageEl.removeAttribute('data-fit');
    Array.prototype.slice.call(document.querySelectorAll('.ae-frame-col')).forEach(function (col) {
      col.removeAttribute('data-single-active');
      restoreFrameOrigDimensions(col);
    });
    fitAll();
    if (wasPlaying) {
      notifyPlayModeScrollChange(false, null);
    }
  }

  function fitAll() {
    if (canvasViewMode === 'single') {
      exitSingleView();
      return;
    }
    var wasPlaying = Boolean(playingFrameId);
    focusedFrameId = null;
    playingFrameId = null;
    var sw = stageEl.clientWidth || window.innerWidth || 1280;
    var sh = stageEl.clientHeight || window.innerHeight || 800;
    var cols = Array.prototype.slice.call(document.querySelectorAll('.ae-frame-col'));
    if (cols.length === 1) {
      focusFrame(cols[0].getAttribute('data-frame-col'), true);
      focusedFrameId = null;
      applyTransform({ syncState: true, immediateReport: true, includeFrames: true });
      if (wasPlaying) notifyPlayModeScrollChange(false, null);
      return;
    }
    var worldW = Math.max(1, worldEl.scrollWidth);
    var worldH = Math.max(1, worldEl.scrollHeight);
    var pad = 40;
    var zoom = clampZoom(Math.min((sw - pad * 2) / worldW, (sh - pad * 2) / worldH, 1));
    viewport = {
      zoom: zoom,
      x: Math.round((sw - worldW * zoom) / 2),
      y: Math.max(24, Math.round((sh - worldH * zoom) / 2))
    };
    applyTransform({ syncState: true, immediateReport: true, includeFrames: true });
    if (wasPlaying) notifyPlayModeScrollChange(false, null);
  }

  function focusFrame(frameId, keepOverviewFlag) {
    var col = document.querySelector('[data-frame-col="' + frameId + '"]');
    if (!col) return;
    var sw = stageEl.clientWidth || window.innerWidth || 1280;
    var sh = stageEl.clientHeight || window.innerHeight || 800;
    var colW = col.offsetWidth || 1440;
    var colH = col.offsetHeight || 900;
    var zoomX = (sw - 64) / colW;
    var zoomY = colH <= 1300 ? (sh - 56) / colH : 1;
    var zoom = clampZoom(Math.min(1, zoomX, zoomY));
    var colLeft = col.offsetLeft;
    var colTop = col.offsetTop;
    focusedFrameId = keepOverviewFlag ? null : frameId;
    viewport = {
      zoom: zoom,
      x: Math.round((sw - colW * zoom) / 2 - colLeft * zoom),
      y: Math.max(16, Math.round((sh - colH * zoom) / 2 - colTop * zoom))
    };
    applyTransform({ syncState: true, immediateReport: true, includeFrames: true });
  }

  function zoomAt(factor, cx, cy, immediate) {
    var nextZoom = clampZoom(viewport.zoom * factor);
    if (nextZoom === viewport.zoom) return;
    if (!immediate) {
      beginZoomGesture();
    }
    var wx = (cx - viewport.x) / viewport.zoom;
    var wy = (cy - viewport.y) / viewport.zoom;
    viewport = {
      zoom: nextZoom,
      x: cx - wx * nextZoom,
      y: cy - wy * nextZoom
    };
    if (immediate) {
      cachedSelectedWorldRect = null;
      applyTransform({ immediateReport: true });
    } else {
      scheduleTransformFrame();
    }
  }

  function renderPins() {
    var layers = Array.prototype.slice.call(document.querySelectorAll('.ae-pin-layer'));
    layers.forEach(function (layer) {
      layer.textContent = '';
    });
    currentComments.forEach(function (comment, idx) {
      var isResolved = comment.status === 'resolved';
      if (isResolved ? !commentVisibility.showResolved : !commentVisibility.showOpen) {
        return;
      }
      var targetFrameId = (comment.anchor && comment.anchor.frameId) || null;
      var layer = targetFrameId
        ? document.querySelector('.ae-pin-layer[data-pin-layer="' + targetFrameId + '"]')
        : layers[0];
      if (!layer) return;
      var pin = document.createElement('button');
      pin.type = 'button';
      pin.className = 'ae-comment-pin';
      pin.setAttribute('data-status', comment.status || 'open');
      pin.setAttribute('data-active', comment.id === highlightedCommentId ? '1' : '0');
      pin.style.left = (comment.anchor.xRatio * 100) + '%';
      pin.style.top = (comment.anchor.yRatio * 100) + '%';
      pin.textContent = String(idx + 1);
      pin.title = comment.body || '';
      pin.addEventListener('click', function (ev) {
        ev.stopPropagation();
        window.parent.postMessage({
          type: '__studio_pin_click',
          commentId: comment.id
        }, '*');
      });
      layer.appendChild(pin);
    });
  }

  function ensureHoverBox() {
    if (!hoverBox) {
      hoverBox = document.createElement('div');
      hoverBox.style.cssText =
        'position:fixed;left:0;top:0;pointer-events:none;z-index:2147483644;border:1.5px solid rgba(37,99,235,0.65);background:rgba(37,99,235,0.04);border-radius:2px;display:none;box-sizing:border-box;will-change:transform;';
      document.body.appendChild(hoverBox);
    }
    if (effectiveMode() === 'comment') {
      hoverBox.style.border = '2px dashed #d97757';
      hoverBox.style.background = 'rgba(217,119,87,0.12)';
      hoverBox.style.borderRadius = '4px';
    } else {
      hoverBox.style.border = '1.5px solid rgba(37,99,235,0.65)';
      hoverBox.style.background = 'rgba(37,99,235,0.04)';
      hoverBox.style.borderRadius = '2px';
    }
  }

  function ensureSelectionBox() {
    if (!selectionBox) {
      selectionBox = document.createElement('div');
      selectionBox.id = 'ae-selection-box';
      ['tl', 'tr', 'bl', 'br'].forEach(function (corner) {
        var h = document.createElement('span');
        h.className = 'ae-sel-handle ae-sel-' + corner;
        selectionBox.appendChild(h);
      });
      document.body.appendChild(selectionBox);
    }
    return selectionBox;
  }

  function isFillViewMode() {
    return canvasViewMode === 'single' && singleFitMode === 'fill';
  }

  function effectiveMode() {
    return spaceHeld ? 'hand' : mode;
  }

  function syncChildModes() {
    var eff = effectiveMode();
    var disallowRoot = isFillViewMode();
    for (var i = 0; i < childIframes.length; i++) {
      try {
        var entry = childIframes[i];
        var win = entry.iframe.contentWindow;
        if (win) {
          win.postMessage({
            type: '__ae_child_set_mode',
            mode: eff,
            playing: Boolean(playingFrameId && playingFrameId === entry.frameId),
            allowScroll: Boolean(canvasViewMode === 'single' && singleFitMode === 'fill' && viewport.zoom <= 1.001),
            disallowRootSelect: disallowRoot
          }, '*');
        }
      } catch (_e) {
        // Ignore detached child iframes.
      }
    }
  }

  function syncModeAttr() {
    var eff = effectiveMode();
    stageEl.setAttribute('data-mode', eff);
    outerLastHoverTarget = null;
    if (outerHoverRafId) {
      cancelAnimationFrame(outerHoverRafId);
      outerHoverRafId = 0;
    }
    if (hoverBox) {
      hoverBox.style.display = 'none';
    }
    if (selectionBox) {
      selectionBox.style.display = (eff === 'interact' && selectedTarget) ? 'block' : 'none';
    }
    if (multiSelectedFrames.length > 0) {
      updateMultiSelectionBoxes();
    }
    syncChildModes();
  }

  function findChildEntry(sourceWin) {
    if (!sourceWin) return null;
    for (var i = 0; i < childIframes.length; i++) {
      if (childIframes[i].iframe.contentWindow === sourceWin) {
        return childIframes[i];
      }
    }
    return null;
  }

  function findChildEntryByFrameId(frameId) {
    for (var i = 0; i < childIframes.length; i++) {
      if (childIframes[i].frameId === frameId) {
        return childIframes[i];
      }
    }
    return null;
  }

  function rgbToHex(input) {
    var raw = (input || '').trim();
    if (!raw || raw === 'transparent') return 'transparent';
    if (raw.charAt(0) === '#') {
      if (raw.length === 4) {
        return ('#' + raw.charAt(1) + raw.charAt(1) + raw.charAt(2) + raw.charAt(2) + raw.charAt(3) + raw.charAt(3)).toLowerCase();
      }
      return raw.slice(0, 7).toLowerCase();
    }
    var m = raw.match(/^rgba?\\(\\s*([\\d.]+)[,\\s]+([\\d.]+)[,\\s]+([\\d.]+)(?:\\s*[,/]\\s*([\\d.]+))?\\s*\\)$/i);
    if (!m) return raw;
    if (m[4] !== undefined && Number(m[4]) === 0) return 'transparent';
    var h = function (v) {
      return Math.min(255, Math.max(0, Math.round(Number(v)))).toString(16).padStart(2, '0');
    };
    return '#' + h(m[1]) + h(m[2]) + h(m[3]);
  }

  function cleanPx(val, fallback) {
    var num = parseFloat(val);
    if (!Number.isFinite(num)) return fallback || '0px';
    return Number(num.toFixed(1)).toString() + 'px';
  }

  function simplifyBox(t, r, b, l) {
    var pt = cleanPx(t, '0px');
    var pr = cleanPx(r, '0px');
    var pb = cleanPx(b, '0px');
    var pl = cleanPx(l, '0px');
    if (pt === pr && pt === pb && pt === pl) return pt;
    return [pt, pr, pb, pl].join(' ');
  }

  function classifyElement(el, stopEl) {
    if (!el || el === stopEl) return 'box';
    var tag = el.tagName.toLowerCase();
    if (tag === 'img' || tag === 'svg' || tag === 'video' || tag === 'canvas' || tag === 'hr') return 'box';
    var cs = window.getComputedStyle(el);
    var bg = rgbToHex(cs.backgroundColor);
    var bw = parseFloat(cs.borderTopWidth) || parseFloat(cs.borderLeftWidth) || 0;
    var pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingLeft) || 0);
    var rad = parseFloat(cs.borderTopLeftRadius) || 0;
    var hasBoxVisual = (bg && bg !== 'transparent') || bw > 0 || (rad > 0 && pad > 0);
    var directText = '';
    for (var i = 0; i < el.childNodes.length; i++) {
      if (el.childNodes[i].nodeType === 3) directText += el.childNodes[i].nodeValue || '';
    }
    directText = directText.trim();
    var allText = (el.textContent || '').trim();
    var isTextTag = /^(h1|h2|h3|h4|h5|h6|p|span|strong|em|b|i|u|small|label|a|code|li)$/.test(tag);
    if (isTextTag && !hasBoxVisual && allText.length > 0) return 'text';
    if (tag === 'button' || tag === 'input' || tag === 'textarea' || (directText.length > 0 && hasBoxVisual)) return 'text-box';
    if (!hasBoxVisual && directText.length > 0 && el.children.length <= 2) return 'text';
    if (hasBoxVisual && allText.length > 0 && allText.length <= 160 && el.children.length <= 2) return 'text-box';
    return 'box';
  }

  function withSettledNativeStyleSample(el, readerFn) {
    if (!el || typeof el.getAnimations !== 'function') {
      return readerFn();
    }
    var running = [];
    try {
      var anims = el.getAnimations();
      for (var i = 0; i < anims.length; i++) {
        var a = anims[i];
        if (!a || a.playState !== 'running') continue;
        var timing = a.effect && typeof a.effect.getComputedTiming === 'function'
          ? a.effect.getComputedTiming()
          : (a.effect && typeof a.effect.getTiming === 'function' ? a.effect.getTiming() : null);
        var prevTime = a.currentTime;
        var delay = timing && typeof timing.delay === 'number' && isFinite(timing.delay) ? timing.delay : 0;
        var dur = timing && typeof timing.duration === 'number' && isFinite(timing.duration) ? timing.duration : 0;
        var iters = timing && typeof timing.iterations === 'number' ? timing.iterations : 1;
        var endTime = timing && typeof timing.endTime === 'number' && isFinite(timing.endTime)
          ? timing.endTime
          : (delay + dur * (isFinite(iters) && iters > 0 ? iters : 1));
        if (typeof a.pause === 'function') a.pause();
        if (isFinite(iters) && endTime > 0 && isPositiveNativeEntrance(a, el)) {
          a.currentTime = endTime;
        } else {
          a.currentTime = Math.max(0, delay);
        }
        running.push({ anim: a, prevTime: prevTime });
      }
    } catch (_e) {}
    try {
      return readerFn();
    } finally {
      for (var j = 0; j < running.length; j++) {
        try {
          if (running[j].prevTime !== null && running[j].prevTime !== undefined) {
            running[j].anim.currentTime = running[j].prevTime;
          }
          if (typeof running[j].anim.play === 'function') running[j].anim.play();
        } catch (_e2) {}
      }
    }
  }

  function readComputedStyles(el) {
    return withSettledNativeStyleSample(el, function () {
      var cs = window.getComputedStyle(el);
      var r = el.getBoundingClientRect();
      var z = viewport.zoom || 1;
      var fs = parseFloat(cs.fontSize) || 14;
      var lh = parseFloat(cs.lineHeight);
      var ls = parseFloat(cs.letterSpacing);
      return {
        fontFamily: (cs.fontFamily || 'sans-serif').split(',')[0].replace(/['"]/g, '').trim(),
        fontWeight: String(cs.fontWeight || '400'),
        fontSize: Number(fs.toFixed(1)).toString() + 'px',
        lineHeight: Number.isFinite(lh) ? Number((lh / fs).toFixed(2)).toString() : '1.4',
        letterSpacing: Number.isFinite(ls) ? Number((ls / fs).toFixed(2)).toString() + 'em' : '0em',
        color: rgbToHex(cs.color),
        textAlign: cs.textAlign === 'start' ? 'left' : (cs.textAlign || 'left'),
        fontStyle: cs.fontStyle === 'italic' ? 'italic' : 'normal',
        textDecoration: (cs.textDecorationLine || cs.textDecoration || '').indexOf('underline') !== -1 ? 'underline' : 'none',
        backgroundColor: rgbToHex(cs.backgroundColor),
        borderWidth: cleanPx(cs.borderTopWidth, '0px'),
        borderColor: rgbToHex(cs.borderTopColor),
        borderRadius: cleanPx(cs.borderTopLeftRadius, '0px'),
        padding: simplifyBox(cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft),
        margin: simplifyBox(cs.marginTop, cs.marginRight, cs.marginBottom, cs.marginLeft),
        width: Math.round(r.width / z) + 'px',
        height: Math.round(r.height / z) + 'px',
        opacity: String(Number(parseFloat(cs.opacity || '1').toFixed(2))),
        display: cs.display || 'block',
        gap: cs.gap && cs.gap !== 'normal' ? cs.gap : '0px',
        transform: cs.transform || 'none',
        borderStyle: cs.borderTopStyle || 'none'
      };
    });
  }

  function camelToKebab(prop) {
    return prop.replace(/[A-Z]/g, function (m) { return '-' + m.toLowerCase(); });
  }

  function parseOverrideRules(cssText) {
    var out = {};
    var ruleRe = /([^{}]+)\\{([^{}]*)\\}/g;
    var m;
    while ((m = ruleRe.exec(cssText)) !== null) {
      var sel = (m[1] || '').trim();
      var body = m[2] || '';
      if (!sel) continue;
      var decls = out[sel] || {};
      var parts = body.split(';');
      for (var i = 0; i < parts.length; i++) {
        var idx = parts[i].indexOf(':');
        if (idx === -1) continue;
        var k = parts[i].slice(0, idx).trim().toLowerCase();
        var v = parts[i].slice(idx + 1).replace(/\\s*!important\\s*$/i, '').trim();
        if (k && v) decls[k] = v;
      }
      if (Object.keys(decls).length > 0) out[sel] = decls;
    }
    return out;
  }

  function serializeOverrideRules(rules) {
    var blocks = [];
    Object.keys(rules).forEach(function (sel) {
      var decls = rules[sel];
      var lines = [];
      Object.keys(decls).forEach(function (k) {
        if (decls[k]) lines.push('  ' + k + ': ' + decls[k] + ' !important;');
      });
      if (lines.length > 0) blocks.push(sel + ' {\\n' + lines.join('\\n') + '\\n}');
    });
    return blocks.join('\\n');
  }

  function applyNativeStyleOverride(frameId, selector, patch, reset) {
    var styleEl = document.querySelector('style[data-ae-overrides="1"]');
    var rules = styleEl ? parseOverrideRules(styleEl.textContent || '') : {};
    var safeFid = String(frameId || '').replace(/\\\\/g, '\\\\\\\\').replace(/"/g, '\\\\"');
    var scoped = selector === 'frame'
      ? '[data-ae-frame="' + safeFid + '"]'
      : '[data-ae-frame="' + safeFid + '"] ' + selector;
    if (reset) {
      delete rules[scoped];
    } else {
      var decls = rules[scoped] || {};
      Object.keys(patch || {}).forEach(function (rawK) {
        var k = camelToKebab(rawK).toLowerCase();
        var v = patch[rawK];
        if (v === null || v === undefined || String(v).trim() === '') delete decls[k];
        else decls[k] = String(v).trim();
      });
      if (Object.keys(decls).length === 0) delete rules[scoped];
      else rules[scoped] = decls;
    }
    var css = serializeOverrideRules(rules);
    if (!css) {
      if (styleEl && styleEl.parentNode) styleEl.parentNode.removeChild(styleEl);
    } else {
      if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.id = 'ae-style-overrides';
        styleEl.setAttribute('data-ae-overrides', '1');
        (document.head || document.body).appendChild(styleEl);
      }
      styleEl.textContent = css;
    }
    return Boolean(rules[scoped]);
  }

  function applyNativePreviewOverride(frameId, selector, patch) {
    var prevEl = document.querySelector('style[data-ae-preview-overrides="1"]');
    if (!patch || typeof patch !== 'object') {
      if (prevEl && prevEl.parentNode) prevEl.parentNode.removeChild(prevEl);
      return;
    }
    var safeFid = String(frameId || '').replace(/\\\\/g, '\\\\\\\\').replace(/"/g, '\\\\"');
    var scoped = selector === 'frame'
      ? '[data-ae-frame="' + safeFid + '"]'
      : '[data-ae-frame="' + safeFid + '"] ' + selector;
    var decls = {};
    Object.keys(patch).forEach(function (rawK) {
      var k = camelToKebab(rawK).toLowerCase();
      var v = patch[rawK];
      if (v !== null && v !== undefined && String(v).trim() !== '') {
        decls[k] = String(v).trim();
      }
    });
    var rules = {};
    if (Object.keys(decls).length > 0) {
      rules[scoped] = decls;
    }
    var css = serializeOverrideRules(rules);
    if (!css) {
      if (prevEl && prevEl.parentNode) prevEl.parentNode.removeChild(prevEl);
      return;
    }
    if (!prevEl) {
      prevEl = document.createElement('style');
      prevEl.id = 'ae-style-preview-overrides';
      prevEl.setAttribute('data-ae-preview-overrides', '1');
    }
    prevEl.textContent = css;
    var container = document.head || document.body;
    var baseOverride = document.querySelector('style[data-ae-overrides="1"]');
    if (baseOverride && baseOverride.parentNode === container) {
      if (baseOverride.nextSibling !== prevEl) {
        container.insertBefore(prevEl, baseOverride.nextSibling);
      }
    } else if (prevEl.parentNode !== container) {
      container.appendChild(prevEl);
    }
  }

  function reportPageFonts() {
    var seen = {};
    var out = [];
    var addFam = function (raw) {
      var fam = String(raw || '').replace(/['"]/g, '').trim();
      if (!fam || fam === 'Google Sans' || seen[fam]) return;
      seen[fam] = true;
      out.push(fam);
    };
    if (document.fonts && document.fonts.forEach) {
      document.fonts.forEach(function (f) {
        if (f.status === 'loaded') addFam(f.family);
      });
    }
    Object.keys(childFontFamiliesMap).forEach(function (fid) {
      var list = childFontFamiliesMap[fid];
      if (Array.isArray(list)) {
        for (var i = 0; i < list.length; i++) addFam(list[i]);
      }
    });
    window.parent.postMessage({ type: '__studio_page_fonts', families: out }, '*');
  }

  function syncOuterWorkspaceFonts(fontFaceCss, stylesheetUrls) {
    currentWorkspaceFonts = {
      fontFaceCss: String(fontFaceCss || ''),
      stylesheetUrls: Array.isArray(stylesheetUrls) ? stylesheetUrls : []
    };
    var head = document.head || document.body;
    if (head) {
      var styleEl = document.querySelector('style[data-ae-workspace-fonts="1"]');
      if (currentWorkspaceFonts.fontFaceCss.trim()) {
        if (!styleEl) {
          styleEl = document.createElement('style');
          styleEl.setAttribute('data-ae-workspace-fonts', '1');
          head.appendChild(styleEl);
        }
        if (styleEl.textContent !== currentWorkspaceFonts.fontFaceCss) {
          styleEl.textContent = currentWorkspaceFonts.fontFaceCss;
        }
      } else if (styleEl && styleEl.parentNode) {
        styleEl.parentNode.removeChild(styleEl);
      }
      var desired = {};
      for (var i = 0; i < currentWorkspaceFonts.stylesheetUrls.length; i++) {
        var u = currentWorkspaceFonts.stylesheetUrls[i];
        if (typeof u === 'string' && /^https:\\/\\//i.test(u)) desired[u] = true;
      }
      var existingLinks = document.querySelectorAll('link[data-ae-workspace-font-link="1"]');
      var present = {};
      for (var j = 0; j < existingLinks.length; j++) {
        var ln = existingLinks[j];
        var href = ln.getAttribute('href') || '';
        if (!desired[href]) {
          if (ln.parentNode) ln.parentNode.removeChild(ln);
        } else {
          present[href] = true;
        }
      }
      for (var k = 0; k < currentWorkspaceFonts.stylesheetUrls.length; k++) {
        var nextU = currentWorkspaceFonts.stylesheetUrls[k];
        if (!desired[nextU] || present[nextU]) continue;
        var linkEl = document.createElement('link');
        linkEl.rel = 'stylesheet';
        linkEl.href = nextU;
        linkEl.setAttribute('data-ae-workspace-font-link', '1');
        head.appendChild(linkEl);
      }
    }
    for (var c = 0; c < childIframes.length; c++) {
      var entry = childIframes[c];
      if (entry && entry.hydrated && entry.iframe && entry.iframe.contentWindow) {
        try {
          entry.iframe.contentWindow.postMessage({
            type: '__ae_child_sync_fonts',
            fontFaceCss: currentWorkspaceFonts.fontFaceCss,
            stylesheetUrls: currentWorkspaceFonts.stylesheetUrls
          }, '*');
        } catch (_e) {}
      }
    }
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(reportPageFonts).catch(function () {});
    }
    reportPageFonts();
  }

  function clearMultiSelection() {
    multiSelectedFrames = [];
    if (multiSelectionLayer) {
      multiSelectionLayer.textContent = '';
      multiSelectionLayer.style.display = 'none';
    }
  }

  function updateMultiSelectionBoxes() {
    if (!multiSelectedFrames.length || effectiveMode() !== 'interact' || playingFrameId) {
      if (multiSelectionLayer) {
        multiSelectionLayer.style.display = 'none';
      }
      return;
    }
    if (!multiSelectionLayer) {
      multiSelectionLayer = document.createElement('div');
      multiSelectionLayer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483642;';
      document.body.appendChild(multiSelectionLayer);
    }
    multiSelectionLayer.textContent = '';
    var hasVisible = false;
    for (var i = 0; i < multiSelectedFrames.length; i++) {
      var fb = multiSelectedFrames[i];
      if (!fb || !fb.isConnected) continue;
      var col = fb.closest ? fb.closest('.ae-frame-col') : null;
      if (col && window.getComputedStyle(col).display === 'none') continue;
      var r = fb.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      var box = document.createElement('div');
      box.className = 'ae-multi-sel-box';
      box.style.transform = 'translate3d(' + r.left + 'px, ' + r.top + 'px, 0)';
      box.style.width = r.width + 'px';
      box.style.height = r.height + 'px';
      multiSelectionLayer.appendChild(box);
      hasVisible = true;
    }
    multiSelectionLayer.style.display = hasVisible ? 'block' : 'none';
  }

  function ensureMarqueeBox() {
    if (!marqueeBox) {
      marqueeBox = document.createElement('div');
      marqueeBox.id = 'ae-marquee-box';
      document.body.appendChild(marqueeBox);
    }
    return marqueeBox;
  }

  function updateMarqueeBox(x1, y1, x2, y2) {
    var box = ensureMarqueeBox();
    var left = Math.min(x1, x2);
    var top = Math.min(y1, y2);
    var width = Math.max(1, Math.abs(x2 - x1));
    var height = Math.max(1, Math.abs(y2 - y1));
    box.style.display = 'block';
    box.style.transform = 'translate3d(' + left + 'px, ' + top + 'px, 0)';
    box.style.width = width + 'px';
    box.style.height = height + 'px';
    return { left: left, top: top, right: left + width, bottom: top + height, width: width, height: height };
  }

  function hideMarqueeBox() {
    if (marqueeBox) {
      marqueeBox.style.display = 'none';
    }
  }

  function notifyChildClearActiveEl() {
    for (var i = 0; i < childIframes.length; i++) {
      try {
        var win = childIframes[i].iframe.contentWindow;
        if (win) win.postMessage({ type: '__ae_child_clear_active_el' }, '*');
      } catch (_e) {}
    }
  }

  function clearSelection(silent) {
    selectedTarget = null;
    clearMultiSelection();
    notifyChildClearActiveEl();
    if (selectionBox) selectionBox.style.display = 'none';
    if (!silent) {
      window.parent.postMessage({ type: '__studio_element_selected', selection: null }, '*');
      window.parent.postMessage({ type: '__studio_frame_selected', frameId: null }, '*');
    }
  }

  function getFrameOrderInfo(frameId) {
    var summaries = getCachedFramesSummary();
    var idx = -1;
    for (var i = 0; i < summaries.length; i++) {
      if (summaries[i].id === frameId) {
        idx = i;
        break;
      }
    }
    return {
      frameIndex: idx,
      totalFrames: summaries.length
    };
  }

  function getFrameTitleById(frameId, frameBody) {
    var col = frameBody && frameBody.closest ? frameBody.closest('.ae-frame-col') : null;
    var titleNode = col && col.querySelector('.ae-frame-title');
    return (titleNode && titleNode.textContent) || frameId;
  }

  function selectFrameContainer(frameBody, frameStyles) {
    if (!frameBody) return;
    clearMultiSelection();
    notifyChildClearActiveEl();
    var fid = frameBody.getAttribute('data-frame-body') || 'main';
    var fTitle = getFrameTitleById(fid, frameBody);
    var frameRoot = frameBody.querySelector('[data-ae-frame]') || frameBody;
    var locked = isFrameLocked(fid);
    var styles = frameStyles || (frameBody.getAttribute('data-is-iframe') === '1' ? undefined : readComputedStyles(frameRoot));
    selectedTarget = {
      kind: 'frame-container',
      frameId: fid,
      frameBody: frameBody,
      frameRoot: frameRoot,
      el: frameBody,
      isLocked: locked
    };
    updateSelectionBoxRect(false);
    window.parent.postMessage({ type: '__studio_element_selected', selection: null }, '*');
    window.parent.postMessage({
      type: '__studio_frame_selected',
      frameId: fid,
      frameTitle: fTitle,
      isLocked: locked,
      styles: styles
    }, '*');
  }

  function computeChildScreenRect(targetObj) {
    var ir = targetObj.entry.iframe.getBoundingClientRect();
    var sx = ir.width / Math.max(1, Number(targetObj.lastViewW) || targetObj.entry.width);
    var sy = ir.height / Math.max(1, Number(targetObj.lastViewH) || targetObj.entry.height);
    var r = targetObj.lastRect;
    return {
      left: ir.left + Number(r.left || 0) * sx,
      top: ir.top + Number(r.top || 0) * sy,
      width: Math.max(2, Number(r.width || 0) * sx),
      height: Math.max(2, Number(r.height || 0) * sy)
    };
  }

  function updateSelectionBoxRect(postUpdate, styles, hasOverrides) {
    if (!selectedTarget) {
      if (selectionBox) selectionBox.style.display = 'none';
      return null;
    }
    var rect = null;
    if (selectedTarget.kind === 'child') {
      rect = computeChildScreenRect(selectedTarget);
    } else if (selectedTarget.kind === 'frame-container' && selectedTarget.frameBody && selectedTarget.frameBody.isConnected) {
      var fr = selectedTarget.frameBody.getBoundingClientRect();
      rect = {
        left: fr.left,
        top: fr.top,
        width: Math.max(2, fr.width),
        height: Math.max(2, fr.height)
      };
    } else if (selectedTarget.el && selectedTarget.el.isConnected) {
      var nr = selectedTarget.el.getBoundingClientRect();
      rect = {
        left: nr.left,
        top: nr.top,
        width: Math.max(2, nr.width),
        height: Math.max(2, nr.height)
      };
    } else {
      clearSelection();
      return null;
    }
    var box = ensureSelectionBox();
    var selLocked = Boolean(selectedTarget.isLocked);
    box.setAttribute('data-locked', selLocked ? '1' : '0');
    if (effectiveMode() === 'interact' && !playingFrameId) {
      box.style.display = 'block';
      box.style.transform = 'translate3d(' + rect.left + 'px, ' + rect.top + 'px, 0)';
      box.style.width = rect.width + 'px';
      box.style.height = rect.height + 'px';
    } else {
      box.style.display = 'none';
    }
    if (postUpdate) {
      window.parent.postMessage({
        type: '__studio_selection_rect',
        rect: rect,
        styles: styles || undefined,
        hasOverrides: hasOverrides
      }, '*');
    }
    return rect;
  }

  function buildSelector(el, stopEl) {
    if (!el || el === stopEl) return 'frame';
    var parts = [];
    var curr = el;
    var depth = 0;
    while (curr && curr.nodeType === 1 && curr !== stopEl && depth < 12) {
      var dc = curr.getAttribute('data-dc-id');
      if (dc) {
        parts.unshift('[data-dc-id="' + dc.replace(/"/g, '\\\\"') + '"]');
        break;
      }
      var seg = curr.tagName.toLowerCase();
      if (curr.id && /^[A-Za-z_][\\w-]*$/.test(curr.id)) {
        parts.unshift(seg + '#' + curr.id);
        break;
      }
      var parent = curr.parentElement;
      if (parent) {
        var siblings = Array.prototype.filter.call(parent.children, function (c) {
          return c.tagName === curr.tagName;
        });
        if (siblings.length > 1) {
          seg += ':nth-of-type(' + (siblings.indexOf(curr) + 1) + ')';
        }
      }
      parts.unshift(seg);
      curr = parent;
      depth++;
    }
    return parts.join(' > ') || 'frame';
  }

  function findDcId(el, stopEl) {
    var curr = el;
    while (curr && curr.nodeType === 1 && curr !== stopEl) {
      var dc = curr.getAttribute('data-dc-id');
      if (dc) return dc;
      curr = curr.parentElement;
    }
    return undefined;
  }

  function isIgnoredNativeWrapperTag(tag) {
    return /^(script|style|link|meta|noscript|helmet|template)$/i.test(tag || '');
  }

  function isNativeLeafContainerTag(tag) {
    return /^(img|svg|video|canvas|iframe|button|input|textarea|select|a|h1|h2|h3|h4|h5|h6|p|span|hr)$/i.test(tag || '');
  }

  function isOutermostNativeContainer(el, frameBody, frameRoot) {
    var root = frameRoot || (frameBody && frameBody.querySelector ? frameBody.querySelector('[data-ae-frame]') : null) || frameBody;
    if (!el || !frameBody || el === frameBody || el === root) return true;
    if (!root || !root.contains || !root.contains(el)) return false;
    var rootRect = root.getBoundingClientRect();
    var stageH = stageEl ? (stageEl.clientHeight || window.innerHeight || 800) : (window.innerHeight || 800);
    var scaledStageH = stageH * Math.max(0.1, viewport.zoom || 1);
    var refW = Math.max(1, rootRect.width);
    var refH = Math.max(1, Math.min(rootRect.height || scaledStageH, scaledStageH));
    var curr = root;
    for (var depth = 0; depth < 5 && curr; depth++) {
      var visibleInFlow = [];
      for (var i = 0; i < curr.children.length; i++) {
        var child = curr.children[i];
        var tag = child.tagName ? child.tagName.toLowerCase() : '';
        if (isIgnoredNativeWrapperTag(tag)) continue;
        if (child.classList && (child.classList.contains('ae-pin-layer') || child.classList.contains('ae-frame-skeleton') || child.classList.contains('ae-frame-agent-veil'))) continue;
        var cs = window.getComputedStyle(child);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        if (cs.position === 'fixed' || cs.position === 'absolute') continue;
        var rect = child.getBoundingClientRect();
        if (cs.display !== 'contents' && (rect.width < 2 || rect.height < 2)) continue;
        visibleInFlow.push({ el: child, cs: cs, rect: rect, tag: tag });
        if (visibleInFlow.length > 1) break;
      }
      if (visibleInFlow.length !== 1) break;
      var only = visibleInFlow[0];
      if (only.cs.display === 'contents') {
        if (el === only.el) return true;
        curr = only.el;
        continue;
      }
      if (isNativeLeafContainerTag(only.tag) || only.el.children.length === 0) break;
      if (only.rect.width < refW * 0.94 || only.rect.height < refH * 0.94) break;
      if (el === only.el) return true;
      curr = only.el;
    }
    return false;
  }

  function matchesNativeLockEntry(el, entry, frameRoot) {
    if (!el || el.nodeType !== 1 || !entry) return false;
    if (entry.dcId) {
      return el.getAttribute('data-dc-id') === entry.dcId;
    }
    var sel = entry.selector || '';
    if (!sel) return false;
    if (sel === 'frame') return el === frameRoot;
    try {
      if (el.matches && el.matches(sel)) return true;
    } catch (_err) {}
    return buildSelector(el, frameRoot) === sel;
  }

  function findOutermostLockedNativeAncestor(el, frameBody, frameRoot, frameId) {
    var entries = getLockedElementsForFrame(frameId);
    if (!el || entries.length === 0) return null;
    var stop = frameRoot || frameBody;
    var curr = el;
    var outermost = null;
    while (curr && curr.nodeType === 1 && curr !== document.documentElement) {
      for (var i = 0; i < entries.length; i++) {
        if (matchesNativeLockEntry(curr, entries[i], stop)) {
          outermost = curr;
          break;
        }
      }
      if (curr === stop || curr === frameBody) break;
      curr = curr.parentElement;
    }
    return outermost;
  }

  function syncChildLocks() {
    for (var i = 0; i < childIframes.length; i++) {
      try {
        var entry = childIframes[i];
        var win = entry.iframe.contentWindow;
        if (win) {
          win.postMessage({
            type: '__ae_child_set_locks',
            artifactLocked: artifactLocked,
            frameLocked: isFrameLocked(entry.frameId),
            lockedElements: getLockedElementsForFrame(entry.frameId)
          }, '*');
        }
      } catch (_e) {}
    }
  }

  function syncLockVisuals() {
    stageEl.setAttribute('data-artifact-locked', artifactLocked ? '1' : '0');
    Array.prototype.slice.call(document.querySelectorAll('.ae-frame-col')).forEach(function (col) {
      var fid = col.getAttribute('data-frame-col') || '';
      var frameExplicitLocked = Boolean(currentLocks.frames && currentLocks.frames.indexOf(fid) !== -1);
      col.setAttribute('data-frame-locked', frameExplicitLocked ? '1' : '0');
    });
    Array.prototype.slice.call(document.querySelectorAll('.ae-lock-btn')).forEach(function (btn) {
      var fid = btn.getAttribute('data-lock-btn') || '';
      var locked = isFrameLocked(fid);
      btn.setAttribute('data-locked', locked ? '1' : '0');
      btn.disabled = artifactLocked;
      btn.innerHTML = locked ? ICON_LOCK : ICON_UNLOCK;
      var label = artifactLocked
        ? i18nStrings.artifactLocked
        : (locked ? i18nStrings.unlockPage : i18nStrings.lockPage);
      btn.title = label;
      btn.setAttribute('aria-label', label);
    });
    syncChildLocks();
  }

  function selectNativeElement(frameBody, target, clientX, clientY) {
    clearMultiSelection();
    var frameId = frameBody.getAttribute('data-frame-body') || 'main';
    if (isFrameLocked(frameId)) {
      clearSelection();
      return;
    }
    var frameRoot = frameBody.querySelector('[data-ae-frame]') || frameBody;
    var el = (!target || target === frameBody) ? frameRoot : target;
    var lockedAnc = findOutermostLockedNativeAncestor(el, frameBody, frameRoot, frameId);
    if (lockedAnc) {
      el = lockedAnc;
    } else if (isFillViewMode() && isOutermostNativeContainer(el, frameBody, frameRoot)) {
      clearSelection();
      return;
    }
    var isRoot = el === frameRoot;
    var bodyRect = frameBody.getBoundingClientRect();
    var xRatio = Math.min(1, Math.max(0, (clientX - bodyRect.left) / Math.max(bodyRect.width, 1)));
    var yRatio = Math.min(1, Math.max(0, (clientY - bodyRect.top) / Math.max(bodyRect.height, 1)));
    var dcId = isRoot ? undefined : findDcId(el, frameBody);
    var selector = isRoot ? 'frame' : buildSelector(el, frameRoot);
    var text = isRoot ? '' : (el.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 36);
    var label = frameId + ' · ' + (dcId ? '#' + dcId : text || (selector !== 'frame' ? selector : Math.round(xRatio * 100) + '%,' + Math.round(yRatio * 100) + '%'));
    var styleEl = document.querySelector('style[data-ae-overrides="1"]');
    var rules = styleEl ? parseOverrideRules(styleEl.textContent || '') : {};
    var safeFid = String(frameId || '').replace(/\\\\/g, '\\\\\\\\').replace(/"/g, '\\\\"');
    var scoped = selector === 'frame'
      ? '[data-ae-frame="' + safeFid + '"]'
      : '[data-ae-frame="' + safeFid + '"] ' + selector;
    selectedTarget = {
      kind: 'native',
      frameId: frameId,
      frameBody: frameBody,
      frameRoot: frameRoot,
      el: el,
      selector: selector,
      dcId: dcId,
      isLocked: Boolean(lockedAnc)
    };
    var rect = updateSelectionBoxRect(false);
    window.parent.postMessage({
      type: '__studio_element_selected',
      selection: {
        frameId: frameId,
        selector: selector,
        dcId: dcId,
        tagName: el.tagName ? el.tagName.toLowerCase() : 'div',
        elementKind: classifyElement(el, frameBody),
        text: text,
        label: label,
        anchor: {
          frameId: frameId,
          dcId: dcId,
          selector: selector,
          xRatio: Number(xRatio.toFixed(4)),
          yRatio: Number(yRatio.toFixed(4))
        },
        rect: rect,
        styles: readComputedStyles(el),
        hasOverrides: Boolean(rules[scoped]),
        isLocked: Boolean(lockedAnc)
      }
    }, '*');
  }

  function isIgnoredNativeMarqueeEl(el) {
    if (!el || el.nodeType !== 1) return true;
    var tag = el.tagName ? el.tagName.toLowerCase() : '';
    return tag === 'script' || tag === 'style' || tag === 'link' || tag === 'meta' || tag === 'noscript';
  }

  function findNativeLowestCommonAncestor(els, rootStop) {
    if (!els || els.length === 0) return rootStop;
    var curr = els[0];
    while (curr && curr !== rootStop) {
      var allInside = true;
      for (var i = 1; i < els.length; i++) {
        if (!curr.contains(els[i])) {
          allInside = false;
          break;
        }
      }
      if (allInside) return curr;
      curr = curr.parentElement;
    }
    return rootStop;
  }

  function pickNativeElementInMarquee(frameRoot, rect, excludeOutermost, frameBody) {
    if (!frameRoot) return null;
    var all = frameRoot.querySelectorAll ? Array.prototype.slice.call(frameRoot.querySelectorAll('*')) : [];
    var contained = [];
    var tol = 2;
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (isIgnoredNativeMarqueeEl(el)) continue;
      if (excludeOutermost && isOutermostNativeContainer(el, frameBody, frameRoot)) continue;
      var cs = window.getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') === 0) continue;
      var r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      if (
        r.left >= rect.left - tol &&
        r.top >= rect.top - tol &&
        r.right <= rect.right + tol &&
        r.bottom <= rect.bottom + tol
      ) {
        contained.push(el);
      }
    }
    if (contained.length > 0) {
      var topContained = contained.filter(function (el) {
        for (var j = 0; j < contained.length; j++) {
          if (contained[j] !== el && contained[j].contains(el)) return false;
        }
        return true;
      });
      if (topContained.length === 1) return topContained[0];
      if (topContained.length > 1) {
        var lca = findNativeLowestCommonAncestor(topContained, frameRoot);
        if (!excludeOutermost || (lca && !isOutermostNativeContainer(lca, frameBody, frameRoot))) return lca;
      }
    }
    var bestEl = null;
    var bestArea = Infinity;
    for (var k = 0; k < all.length; k++) {
      var cand = all[k];
      if (isIgnoredNativeMarqueeEl(cand)) continue;
      if (excludeOutermost && isOutermostNativeContainer(cand, frameBody, frameRoot)) continue;
      var ccs = window.getComputedStyle(cand);
      if (ccs.display === 'none' || ccs.visibility === 'hidden' || parseFloat(ccs.opacity || '1') === 0) continue;
      var cr = cand.getBoundingClientRect();
      if (cr.width < 2 || cr.height < 2) continue;
      if (cr.right >= rect.left && cr.left <= rect.right && cr.bottom >= rect.top && cr.top <= rect.bottom) {
        var area = cr.width * cr.height;
        if (area < bestArea) {
          bestArea = area;
          bestEl = cand;
        }
      }
    }
    return bestEl || (excludeOutermost ? null : frameRoot);
  }

  function finishMarqueeSelection(rect) {
    if (!rect || rect.width < 2 || rect.height < 2) {
      return;
    }
    var bodies = Array.prototype.slice.call(document.querySelectorAll('.ae-frame-body'));
    var intersecting = [];
    for (var i = 0; i < bodies.length; i++) {
      var fb = bodies[i];
      if (fb.getAttribute('data-playing') === '1') continue;
      var fbId = fb.getAttribute('data-frame-body') || 'main';
      if (isFrameLocked(fbId)) continue;
      var col = fb.closest ? fb.closest('.ae-frame-col') : null;
      if (col && window.getComputedStyle(col).display === 'none') continue;
      var fr = fb.getBoundingClientRect();
      if (fr.width <= 0 || fr.height <= 0) continue;
      if (fr.right >= rect.left && fr.left <= rect.right && fr.bottom >= rect.top && fr.top <= rect.bottom) {
        intersecting.push({ body: fb, rect: fr });
      }
    }
    if (intersecting.length === 0) {
      clearSelection();
      return;
    }
    if (intersecting.length > 1) {
      clearSelection();
      multiSelectedFrames = intersecting.map(function (item) { return item.body; });
      updateMultiSelectionBoxes();
      return;
    }
    var hit = intersecting[0];
    var fBody = hit.body;
    var fRect = hit.rect;
    var ix1 = Math.max(fRect.left, rect.left);
    var iy1 = Math.max(fRect.top, rect.top);
    var ix2 = Math.min(fRect.right, rect.right);
    var iy2 = Math.min(fRect.bottom, rect.bottom);
    var interArea = Math.max(0, ix2 - ix1) * Math.max(0, iy2 - iy1);
    var frameArea = Math.max(1, fRect.width * fRect.height);
    var coverage = interArea / frameArea;
    var isIframe = fBody.getAttribute('data-is-iframe') === '1';
    if (isIframe) {
      var fid = fBody.getAttribute('data-frame-body') || '';
      var cEntry = findChildEntryByFrameId(fid);
      if (cEntry && cEntry.iframe && cEntry.iframe.contentWindow) {
        var ir = cEntry.iframe.getBoundingClientRect();
        var w = Math.max(1, ir.width);
        var h = Math.max(1, ir.height);
        cEntry.iframe.contentWindow.postMessage({
          type: '__ae_child_marquee_select',
          x1Ratio: Math.max(0, Math.min(1, (rect.left - ir.left) / w)),
          y1Ratio: Math.max(0, Math.min(1, (rect.top - ir.top) / h)),
          x2Ratio: Math.max(0, Math.min(1, (rect.right - ir.left) / w)),
          y2Ratio: Math.max(0, Math.min(1, (rect.bottom - ir.top) / h)),
          selectRoot: !isFillViewMode() && coverage >= 0.85
        }, '*');
      }
      return;
    }
    var frameRoot = fBody.querySelector('[data-ae-frame]') || fBody;
    var nativeFrameId = fBody.getAttribute('data-frame-body') || 'main';
    var disallowFillRoot = isFillViewMode();
    if (!disallowFillRoot && coverage >= 0.85) {
      selectNativeElement(fBody, fBody, fRect.left + fRect.width / 2, fRect.top + fRect.height / 2);
      return;
    }
    var pickedEl = pickNativeElementInMarquee(frameRoot, rect, disallowFillRoot, fBody);
    var mLockedAnc = pickedEl ? findOutermostLockedNativeAncestor(pickedEl, fBody, frameRoot, nativeFrameId) : null;
    if (mLockedAnc) {
      pickedEl = mLockedAnc;
    } else if (disallowFillRoot && (!pickedEl || isOutermostNativeContainer(pickedEl, fBody, frameRoot))) {
      clearSelection();
      return;
    }
    pickedEl = pickedEl || frameRoot;
    var pr = pickedEl.getBoundingClientRect();
    selectNativeElement(fBody, pickedEl, pr.left + pr.width / 2, pr.top + pr.height / 2);
  }

  function releaseStagePointerCapture(pointerId) {
    if (typeof pointerId !== 'number') return;
    try {
      if (stageEl.hasPointerCapture && stageEl.hasPointerCapture(pointerId)) {
        stageEl.releasePointerCapture(pointerId);
      }
    } catch (_err) {}
  }

  function cancelActiveParentMarquee() {
    if (activeParentMarquee) {
      activeParentMarquee.cancel();
      activeParentMarquee = null;
    }
  }

  stageEl.addEventListener('mousedown', function (e) {
    if (e.button === 1) {
      e.preventDefault();
      e.stopPropagation();
    }
  }, true);

  stageEl.addEventListener('auxclick', function (e) {
    if (e.button === 1) {
      e.preventDefault();
      e.stopPropagation();
    }
  }, true);

  stageEl.addEventListener('pointerdown', function (e) {
    var headerEl = e.target && e.target.closest ? e.target.closest('.ae-frame-header') : null;
    var pinEl = e.target && e.target.closest ? e.target.closest('.ae-comment-pin') : null;
    var frameBody = e.target && e.target.closest ? e.target.closest('.ae-frame-body') : null;
    var playingBody = e.target && e.target.closest ? e.target.closest('.ae-frame-body[data-playing="1"]') : null;
    var eff = effectiveMode();

    if (playingBody && e.button === 0 && !spaceHeld) {
      return;
    }

    if (e.button === 1 || (e.button === 0 && eff === 'hand' && !headerEl && !pinEl && !playingBody)) {
      e.preventDefault();
      e.stopPropagation();
      cancelActiveParentMarquee();
      if (hoverBox) hoverBox.style.display = 'none';
      beginPointerPanGesture();
      stageEl.setAttribute('data-panning', '1');
      document.documentElement.setAttribute('data-ae-panning', '1');
      outerLastHoverTarget = null;
      var isMiddle = e.button === 1;
      var panPointerId = e.pointerId;
      releaseStagePointerCapture(panPointerId);
      try {
        stageEl.setPointerCapture(panPointerId);
      } catch (_err) {}
      var sx = e.clientX;
      var sy = e.clientY;
      var ox = viewport.x;
      var oy = viewport.y;
      var cleanupPan = function () {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        window.removeEventListener('blur', onUp);
        stageEl.removeAttribute('data-panning');
        document.documentElement.removeAttribute('data-ae-panning');
        releaseStagePointerCapture(panPointerId);
        if (transformRafId) {
          cancelAnimationFrame(transformRafId);
          transformRafId = 0;
          applyTransform();
        }
        endPointerPanGesture();
      };
      var onMove = function (me) {
        if (typeof me.buttons === 'number' && (me.buttons & (isMiddle ? 4 : 1)) === 0) {
          cleanupPan();
          return;
        }
        viewport.x = ox + (me.clientX - sx);
        viewport.y = oy + (me.clientY - sy);
        scheduleTransformFrame();
      };
      var onUp = function () {
        cleanupPan();
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
      window.addEventListener('blur', onUp);
      return;
    }

    if (e.button === 0 && eff === 'interact' && !isDesignSystemArtifact && !headerEl && !pinEl && !playingBody) {
      e.preventDefault();
      cancelActiveParentMarquee();
      var startX = e.clientX;
      var startY = e.clientY;
      var mPointerId = e.pointerId;
      var moved = false;
      var currentRect = null;
      var cleanupMarquee = function () {
        window.removeEventListener('pointermove', onInteractMove);
        window.removeEventListener('pointerup', onInteractUp);
        window.removeEventListener('pointercancel', onInteractCancel);
        window.removeEventListener('blur', onInteractCancel);
        stageEl.removeAttribute('data-marquee');
        hideMarqueeBox();
        releaseStagePointerCapture(mPointerId);
        activeParentMarquee = null;
      };
      var onInteractMove = function (me) {
        if (typeof me.buttons === 'number' && (me.buttons & 1) === 0) {
          onInteractUp(me);
          return;
        }
        var dx = me.clientX - startX;
        var dy = me.clientY - startY;
        if (!moved && Math.hypot(dx, dy) >= 5) {
          moved = true;
          stageEl.setAttribute('data-marquee', '1');
          outerLastHoverTarget = null;
          if (hoverBox) hoverBox.style.display = 'none';
          try {
            stageEl.setPointerCapture(mPointerId);
          } catch (_err) {}
        }
        if (moved) {
          currentRect = updateMarqueeBox(startX, startY, me.clientX, me.clientY);
        }
      };
      var onInteractUp = function (ue) {
        var wasMoved = moved;
        var finalRect = currentRect;
        cleanupMarquee();
        if (wasMoved) {
          if (finalRect) {
            finishMarqueeSelection(finalRect);
          }
          return;
        }
        var picked = document.elementFromPoint(ue.clientX, ue.clientY);
        var bodyTarget = picked && picked.closest ? picked.closest('.ae-frame-body') : frameBody;
        if (bodyTarget) {
          selectNativeElement(bodyTarget, picked, ue.clientX, ue.clientY);
        } else {
          clearSelection();
        }
      };
      var onInteractCancel = function () {
        cleanupMarquee();
      };
      activeParentMarquee = { cancel: cleanupMarquee };
      window.addEventListener('pointermove', onInteractMove);
      window.addEventListener('pointerup', onInteractUp);
      window.addEventListener('pointercancel', onInteractCancel);
      window.addEventListener('blur', onInteractCancel);
    }
  });

  document.addEventListener('pointerdown', function (e) {
    if (e.button !== 2) {
      dismissContextMenuIfOpen();
    }
  }, true);

  function canScrollElementInDirection(startEl, stopEl, deltaX, deltaY) {
    var el = startEl && startEl.nodeType === 1 ? startEl : (startEl && startEl.parentElement ? startEl.parentElement : null);
    while (el && el !== stopEl) {
      var cs = window.getComputedStyle ? window.getComputedStyle(el) : null;
      var oy = cs ? cs.overflowY : '';
      var ox = cs ? cs.overflowX : '';
      if ((oy === 'auto' || oy === 'scroll' || oy === 'overlay') && Math.abs(deltaY) > 0 && el.scrollHeight > el.clientHeight + 1) {
        if (deltaY > 0 && el.scrollTop + el.clientHeight < el.scrollHeight - 1) return true;
        if (deltaY < 0 && el.scrollTop > 1) return true;
      }
      if ((ox === 'auto' || ox === 'scroll' || ox === 'overlay') && Math.abs(deltaX) > 0 && el.scrollWidth > el.clientWidth + 1) {
        if (deltaX > 0 && el.scrollLeft + el.clientWidth < el.scrollWidth - 1) return true;
        if (deltaX < 0 && el.scrollLeft > 1) return true;
      }
      el = el.parentElement;
    }
    return false;
  }

  stageEl.addEventListener('wheel', function (e) {
    dismissContextMenuIfOpen();
    var playingBody = e.target && e.target.closest ? e.target.closest('.ae-frame-body[data-playing="1"]') : null;
    if (playingFrameId && playingBody && !e.ctrlKey && !e.metaKey) {
      var dx = Number(e.deltaX || 0);
      var dy = Number(e.deltaY || 0);
      if (
        canScrollElementInDirection(e.target, playingBody, dx, dy) ||
        (playingBody.getAttribute('data-ae-scroll-host') === '1' &&
          canScrollElementInDirection(playingBody, playingBody.parentElement, dx, dy))
      ) {
        return;
      }
    }
    e.preventDefault();
    outerLastHoverTarget = null;
    if (e.ctrlKey || e.metaKey) {
      var dy = Math.max(-120, Math.min(120, Number(e.deltaY || 0)));
      var factor = Math.exp(-dy * 0.004);
      zoomAt(factor, e.clientX, e.clientY, false);
      return;
    }
    beginWheelPanGesture();
    viewport.x -= e.deltaX;
    viewport.y -= e.deltaY;
    scheduleTransformFrame();
  }, { passive: false });

  function isStageBusy() {
    return (
      isZooming ||
      isWheelPanning ||
      stageEl.getAttribute('data-panning') === '1' ||
      stageEl.getAttribute('data-child-panning') === '1' ||
      stageEl.getAttribute('data-marquee') === '1' ||
      stageEl.getAttribute('data-child-marquee') === '1'
    );
  }

  function flushOuterHover() {
    outerHoverRafId = 0;
    var eff = effectiveMode();
    if ((eff !== 'comment' && (eff !== 'interact' || isDesignSystemArtifact)) || !outerLastHoverPtr) return;
    if (isStageBusy()) return;
    ensureHoverBox();
    var target = document.elementFromPoint(outerLastHoverPtr.x, outerLastHoverPtr.y);
    var frameBody = target && target.closest ? target.closest('.ae-frame-body') : null;
    var hoverFid = frameBody ? (frameBody.getAttribute('data-frame-body') || 'main') : '';
    var hoverFrameRoot = frameBody ? (frameBody.querySelector('[data-ae-frame]') || frameBody) : null;
    var hoverLockedAnc = (frameBody && eff === 'interact' && !isFrameLocked(hoverFid))
      ? findOutermostLockedNativeAncestor(target, frameBody, hoverFrameRoot, hoverFid)
      : null;
    if (hoverLockedAnc) {
      target = hoverLockedAnc;
    }
    if (
      !frameBody ||
      isFrameLocked(hoverFid) ||
      (playingFrameId && frameBody.getAttribute('data-playing') === '1') ||
      target === hoverBox ||
      target === selectionBox ||
      target === marqueeBox ||
      target.classList.contains('ae-comment-pin') ||
      target.classList.contains('ae-frame-iframe') ||
      (!hoverLockedAnc && eff === 'interact' && isFillViewMode() && isOutermostNativeContainer(target, frameBody))
    ) {
      outerLastHoverTarget = null;
      hoverBox.style.display = 'none';
      return;
    }
    if (target === outerLastHoverTarget && hoverBox.style.display === 'block') {
      return;
    }
    outerLastHoverTarget = target;
    var rect = target.getBoundingClientRect();
    hoverBox.style.display = 'block';
    hoverBox.style.transform = 'translate3d(' + rect.left + 'px, ' + rect.top + 'px, 0)';
    hoverBox.style.width = rect.width + 'px';
    hoverBox.style.height = rect.height + 'px';
  }

  document.addEventListener('pointermove', function (e) {
    var eff = effectiveMode();
    if (eff !== 'comment' && (eff !== 'interact' || isDesignSystemArtifact)) return;
    if (isStageBusy()) return;
    outerLastHoverPtr = { x: e.clientX, y: e.clientY };
    if (!outerHoverRafId) {
      outerHoverRafId = requestAnimationFrame(flushOuterHover);
    }
  }, true);

  document.addEventListener('click', function (e) {
    var eff = effectiveMode();
    var target = document.elementFromPoint(e.clientX, e.clientY);
    if (!target || target.classList.contains('ae-comment-pin')) return;
    var frameBody = target.closest ? target.closest('.ae-frame-body') : null;
    if (!frameBody) return;
    if (frameBody.getAttribute('data-playing') === '1') return;
    if (eff === 'interact') {
      if (isDesignSystemArtifact) return;
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (eff !== 'comment') return;
    e.preventDefault();
    e.stopPropagation();

    var frameId = frameBody.getAttribute('data-frame-body') || 'main';
    if (isFrameLocked(frameId)) {
      window.parent.postMessage({
        type: '__studio_lock_blocked',
        scope: artifactLocked ? 'artifact' : 'frame',
        frameId: frameId
      }, '*');
      return;
    }
    var nativeFrameRoot = frameBody.querySelector('[data-ae-frame]') || frameBody;
    var commentLockedAnc = findOutermostLockedNativeAncestor(target, frameBody, nativeFrameRoot, frameId);
    if (commentLockedAnc) {
      window.parent.postMessage({
        type: '__studio_lock_blocked',
        scope: 'element',
        frameId: frameId
      }, '*');
      return;
    }
    var rect = frameBody.getBoundingClientRect();
    var xRatio = Math.min(1, Math.max(0, (e.clientX - rect.left) / Math.max(rect.width, 1)));
    var yRatio = Math.min(1, Math.max(0, (e.clientY - rect.top) / Math.max(rect.height, 1)));
    var dcId = target === frameBody ? undefined : findDcId(target, frameBody);
    var selector = target === frameBody ? 'frame' : buildSelector(target, frameBody);
    var text = target === frameBody ? '' : (target.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 36);
    var label = frameId + ' · ' + (dcId ? '#' + dcId : text || (selector !== 'frame' ? selector : Math.round(xRatio * 100) + '%,' + Math.round(yRatio * 100) + '%'));

    window.parent.postMessage({
      type: '__studio_comment_pick',
      anchor: {
        frameId: frameId,
        dcId: dcId,
        selector: selector,
        xRatio: Number(xRatio.toFixed(4)),
        yRatio: Number(yRatio.toFixed(4))
      },
      label: label,
      clientX: e.clientX,
      clientY: e.clientY
    }, '*');
  }, true);

  stageEl.addEventListener('contextmenu', function (e) {
    if (playingFrameId || effectiveMode() !== 'interact') return;
    var target = e.target;
    var headerEl = target && target.closest ? target.closest('.ae-frame-header') : null;
    if (headerEl) {
      e.preventDefault();
      e.stopPropagation();
      var colEl = headerEl.closest ? headerEl.closest('.ae-frame-col') : null;
      var fidH = (colEl && colEl.getAttribute('data-frame-col')) || 'main';
      var titleNodeH = colEl && colEl.querySelector('.ae-frame-title');
      var fTitleH = (titleNodeH && titleNodeH.textContent) || fidH;
      var frameBodyH = colEl && colEl.querySelector ? colEl.querySelector('.ae-frame-body') : null;
      var orderH = getFrameOrderInfo(fidH);
      var fRootH = frameBodyH && (frameBodyH.querySelector('[data-ae-frame]') || frameBodyH);
      var fStylesH = fRootH && frameBodyH.getAttribute('data-is-iframe') !== '1' ? readComputedStyles(fRootH) : undefined;
      if (!artifactLocked && frameBodyH) {
        selectFrameContainer(frameBodyH, fStylesH);
      }
      postContextMenu({
        type: '__studio_context_menu',
        targetKind: artifactLocked ? 'artifact' : 'frame',
        frameId: fidH,
        frameTitle: fTitleH,
        frameIndex: orderH.frameIndex,
        totalFrames: orderH.totalFrames,
        styles: fStylesH,
        isLocked: isFrameLocked(fidH),
        frameLocked: isFrameLocked(fidH),
        artifactLocked: artifactLocked,
        clientX: e.clientX,
        clientY: e.clientY
      });
      return;
    }
    if (artifactLocked) {
      e.preventDefault();
      e.stopPropagation();
      postContextMenu({
        type: '__studio_context_menu',
        targetKind: 'artifact',
        artifactLocked: true,
        clientX: e.clientX,
        clientY: e.clientY
      });
      return;
    }
    var frameBody = target && target.closest ? target.closest('.ae-frame-body') : null;
    if (!frameBody) {
      dismissContextMenuIfOpen();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    var fid = frameBody.getAttribute('data-frame-body') || 'main';
    var fTitle = getFrameTitleById(fid, frameBody);
    var order = getFrameOrderInfo(fid);
    var frameRoot = frameBody.querySelector('[data-ae-frame]') || frameBody;
    var fStyles = readComputedStyles(frameRoot);
    if (isDesignSystemArtifact || isFrameLocked(fid)) {
      selectFrameContainer(frameBody, fStyles);
      postContextMenu({
        type: '__studio_context_menu',
        targetKind: 'frame',
        frameId: fid,
        frameTitle: fTitle,
        frameIndex: order.frameIndex,
        totalFrames: order.totalFrames,
        styles: fStyles,
        isLocked: isFrameLocked(fid),
        frameLocked: isFrameLocked(fid),
        artifactLocked: false,
        clientX: e.clientX,
        clientY: e.clientY
      });
      return;
    }
    if (
      selectedTarget &&
      selectedTarget.kind === 'native' &&
      selectedTarget.frameId === fid &&
      selectedTarget.selector !== 'frame' &&
      selectedTarget.el &&
      selectedTarget.el.isConnected &&
      (selectedTarget.el === target || selectedTarget.el.contains(target))
    ) {
      var chosen = selectedTarget.el;
      var sel = selectedTarget.selector || buildSelector(chosen, frameRoot);
      var dcId = selectedTarget.dcId || findDcId(chosen, frameBody);
      var text = (chosen.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 36);
      var label = fid + ' · ' + (dcId ? '#' + dcId : text || sel);
      var br = frameBody.getBoundingClientRect();
      var er = chosen.getBoundingClientRect();
      var baseW = Number(frameBody.getAttribute('data-frame-width')) || frameRoot.offsetWidth || br.width || 1440;
      var scale = br.width > 0 ? br.width / baseW : 1;
      postContextMenu({
        type: '__studio_context_menu',
        targetKind: 'element',
        frameId: fid,
        frameTitle: fTitle,
        frameIndex: order.frameIndex,
        totalFrames: order.totalFrames,
        selector: sel,
        dcId: dcId,
        label: label,
        styles: readComputedStyles(chosen),
        elementRect: {
          x: Math.max(0, (er.left - br.left) / scale),
          y: Math.max(0, (er.top - br.top) / scale),
          width: Math.max(1, er.width / scale),
          height: Math.max(1, er.height / scale)
        },
        outerHtml: chosen.outerHTML,
        canMoveFirst: Boolean(chosen.previousElementSibling),
        canMoveLast: Boolean(chosen.nextElementSibling),
        isLocked: Boolean(selectedTarget.isLocked),
        frameLocked: false,
        artifactLocked: false,
        clientX: e.clientX,
        clientY: e.clientY
      });
      return;
    }
    selectFrameContainer(frameBody, fStyles);
    postContextMenu({
      type: '__studio_context_menu',
      targetKind: 'frame',
      frameId: fid,
      frameTitle: fTitle,
      frameIndex: order.frameIndex,
      totalFrames: order.totalFrames,
      styles: fStyles,
      isLocked: false,
      frameLocked: false,
      artifactLocked: false,
      clientX: e.clientX,
      clientY: e.clientY
    });
  }, true);

  function matchParentCanvasShortcut(e) {
    var activeEl = document.activeElement;
    var tag = activeEl && activeEl.tagName ? activeEl.tagName.toLowerCase() : '';
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || (activeEl && activeEl.isContentEditable)) {
      return null;
    }
    var mod = Boolean(e.metaKey || e.ctrlKey);
    var shift = Boolean(e.shiftKey);
    var alt = Boolean(e.altKey);
    var code = e.code || '';
    if (mod && alt && !shift) {
      if (code === 'KeyC') return 'copy-properties';
      if (code === 'KeyV') return 'paste-properties';
    }
    if (mod && shift && !alt && code === 'KeyC') return 'copy-png';
    if (mod && shift && !alt && code === 'KeyZ') return 'redo';
    if (mod && !shift && !alt) {
      if (code === 'KeyZ') return 'undo';
      if (code === 'KeyY') return 'redo';
      if (code === 'KeyX') return 'cut';
      if (code === 'KeyC') return 'copy';
      if (code === 'KeyV') return 'paste';
      if (code === 'KeyD') return 'duplicate';
      if (code === 'KeyL') return 'toggle-lock';
    }
    if (!mod && !alt && shift) {
      if (code === 'KeyH') return 'flip-h';
      if (code === 'KeyV') return 'flip-v';
      if (code === 'KeyX') return 'swap-fill-stroke';
      if (code === 'KeyA') return 'wrap-flex';
    }
    if (!mod && !alt && !shift) {
      if (code === 'BracketRight' || e.key === ']') return 'move-last';
      if (code === 'BracketLeft' || e.key === '[') return 'move-first';
      if (e.key === 'Backspace' || e.key === 'Delete') return 'delete';
    }
    return null;
  }

  window.addEventListener('keydown', function (e) {
    var activeEl = document.activeElement;
    var tag = activeEl && activeEl.tagName ? activeEl.tagName.toLowerCase() : '';
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || (activeEl && activeEl.isContentEditable)) return;
    if (e.key === 'Escape') {
      dismissContextMenuIfOpen();
      if (activeParentMarquee || activeChildMarquee) {
        e.preventDefault();
        cancelActiveParentMarquee();
        activeChildMarquee = null;
        stageEl.removeAttribute('data-child-marquee');
        hideMarqueeBox();
        return;
      }
      if (playingFrameId) {
        e.preventDefault();
        setPlayingFrame(null);
        return;
      }
      if (selectedTarget || multiSelectedFrames.length > 0) {
        e.preventDefault();
        clearSelection();
        return;
      }
    }
    if (e.code === 'Space' && !playingFrameId) {
      e.preventDefault();
      spaceHeld = true;
      syncModeAttr();
      return;
    }
    if (!playingFrameId && effectiveMode() === 'interact') {
      var shortcutAction = matchParentCanvasShortcut(e);
      if (
        shortcutAction &&
        (shortcutAction === 'undo' ||
          shortcutAction === 'redo' ||
          selectedTarget ||
          multiSelectedFrames.length > 0)
      ) {
        e.preventDefault();
        e.stopPropagation();
        window.parent.postMessage({ type: '__studio_canvas_shortcut', action: shortcutAction }, '*');
      }
    }
  });

  window.addEventListener('blur', function () {
    if (spaceHeld) {
      spaceHeld = false;
      syncModeAttr();
    }
    cancelActiveParentMarquee();
    activeChildMarquee = null;
    stageEl.removeAttribute('data-child-marquee');
    stageEl.removeAttribute('data-child-panning');
    document.documentElement.removeAttribute('data-ae-panning');
    hideMarqueeBox();
  });

  window.addEventListener('keyup', function (e) {
    if (e.key === 'Escape' && playingFrameId) {
      e.preventDefault();
      setPlayingFrame(null);
      return;
    }
    if (e.code === 'Space') {
      spaceHeld = false;
      syncModeAttr();
    }
  });

  window.addEventListener('message', function (event) {
    var data = event.data;
    if (!data || typeof data !== 'object') return;
    var childEntry = findChildEntry(event.source);
    if (childEntry) {
      var ir = childEntry.iframe.getBoundingClientRect();
      var sx = ir.width / Math.max(1, Number(data.viewW) || childEntry.width);
      var sy = ir.height / Math.max(1, Number(data.viewH) || childEntry.height);
      if (data.type === '__ae_child_hover') {
        ensureHoverBox();
        var eff = effectiveMode();
        if ((eff !== 'comment' && eff !== 'interact') || !data.rect) {
          hoverBox.style.display = 'none';
          return;
        }
        var rawLeft = ir.left + Number(data.rect.left || 0) * sx;
        var rawTop = ir.top + Number(data.rect.top || 0) * sy;
        var rawRight = rawLeft + Number(data.rect.width || 0) * sx;
        var rawBottom = rawTop + Number(data.rect.height || 0) * sy;
        var left = Math.max(ir.left, rawLeft);
        var top = Math.max(ir.top, rawTop);
        var right = Math.min(ir.right, rawRight);
        var bottom = Math.min(ir.bottom, rawBottom);
        if (right <= left || bottom <= top) {
          hoverBox.style.display = 'none';
          return;
        }
        hoverBox.style.display = 'block';
        hoverBox.style.transform = 'translate3d(' + left + 'px, ' + top + 'px, 0)';
        hoverBox.style.width = (right - left) + 'px';
        hoverBox.style.height = (bottom - top) + 'px';
      } else if (data.type === '__ae_child_pick') {
        if (effectiveMode() !== 'comment') return;
        var cx = ir.left + Number(data.innerX || 0) * sx;
        var cy = ir.top + Number(data.innerY || 0) * sy;
        var dcId = data.dcId || undefined;
        var selector = data.selector || 'frame';
        var text = data.text || '';
        var xRatio = Number(data.xRatio || 0);
        var yRatio = Number(data.yRatio || 0);
        var label = childEntry.frameId + ' · ' + (dcId ? '#' + dcId : text || (selector !== 'frame' ? selector : Math.round(xRatio * 100) + '%,' + Math.round(yRatio * 100) + '%'));
        window.parent.postMessage({
          type: '__studio_comment_pick',
          anchor: {
            frameId: childEntry.frameId,
            dcId: dcId,
            selector: selector,
            xRatio: xRatio,
            yRatio: yRatio
          },
          label: label,
          clientX: cx,
          clientY: cy
        }, '*');
      } else if (data.type === '__ae_child_lock_blocked') {
        window.parent.postMessage({
          type: '__studio_lock_blocked',
          scope: data.scope || 'element',
          frameId: childEntry.frameId
        }, '*');
      } else if (data.type === '__ae_child_context_menu') {
        if (playingFrameId || effectiveMode() !== 'interact') return;
        var cmx = ir.left + Number(data.innerX || 0) * sx;
        var cmy = ir.top + Number(data.innerY || 0) * sy;
        var cTitle = getFrameTitleById(childEntry.frameId, childEntry.body);
        var cOrder = getFrameOrderInfo(childEntry.frameId);
        if (
          data.targetKind === 'element' &&
          !artifactLocked &&
          !isDesignSystemArtifact &&
          !isFrameLocked(childEntry.frameId) &&
          selectedTarget &&
          selectedTarget.kind === 'child' &&
          selectedTarget.entry === childEntry &&
          selectedTarget.selector !== 'frame' &&
          data.pick
        ) {
          var pick = data.pick;
          var pSel = selectedTarget.selector || pick.selector || 'frame';
          var pDcId = selectedTarget.dcId || pick.dcId || undefined;
          var pText = pick.text || '';
          var pXRatio = Number(pick.xRatio || 0);
          var pYRatio = Number(pick.yRatio || 0);
          var pLabel = childEntry.frameId + ' · ' + (pDcId ? '#' + pDcId : pText || (pSel !== 'frame' ? pSel : Math.round(pXRatio * 100) + '%,' + Math.round(pYRatio * 100) + '%'));
          var pLocked = Boolean(selectedTarget.isLocked || pick.isLocked);
          var erChild = pick.rect || { left: 0, top: 0, width: childEntry.width, height: childEntry.height };
          postContextMenu({
            type: '__studio_context_menu',
            targetKind: 'element',
            frameId: childEntry.frameId,
            frameTitle: cTitle,
            frameIndex: cOrder.frameIndex,
            totalFrames: cOrder.totalFrames,
            selector: pSel,
            dcId: pDcId,
            label: pLabel,
            styles: pick.styles,
            elementRect: {
              x: Math.max(0, Number(erChild.left || 0)),
              y: Math.max(0, Number(erChild.top || 0)),
              width: Math.max(1, Number(erChild.width || 1)),
              height: Math.max(1, Number(erChild.height || 1))
            },
            outerHtml: typeof data.outerHtml === 'string' ? data.outerHtml : undefined,
            canMoveFirst: Boolean(data.canMoveFirst),
            canMoveLast: Boolean(data.canMoveLast),
            isLocked: pLocked,
            frameLocked: false,
            artifactLocked: false,
            clientX: cmx,
            clientY: cmy
          });
          return;
        }
        if (!artifactLocked && childEntry.body) {
          selectFrameContainer(childEntry.body, data.frameStyles);
        }
        postContextMenu({
          type: '__studio_context_menu',
          targetKind: artifactLocked ? 'artifact' : 'frame',
          frameId: childEntry.frameId,
          frameTitle: cTitle,
          frameIndex: cOrder.frameIndex,
          totalFrames: cOrder.totalFrames,
          styles: data.frameStyles,
          isLocked: isFrameLocked(childEntry.frameId),
          frameLocked: isFrameLocked(childEntry.frameId),
          artifactLocked: artifactLocked,
          clientX: cmx,
          clientY: cmy
        });
      } else if (data.type === '__ae_child_shortcut') {
        if (!playingFrameId && effectiveMode() === 'interact' && typeof data.action === 'string') {
          window.parent.postMessage({ type: '__studio_canvas_shortcut', action: data.action }, '*');
        }
      } else if (data.type === '__ae_child_clear_selection') {
        if (effectiveMode() === 'interact') {
          clearSelection();
        }
      } else if (data.type === '__ae_child_select') {
        if (effectiveMode() !== 'interact') return;
        if (isFrameLocked(childEntry.frameId)) {
          clearSelection();
          return;
        }
        var sSelector = data.selector || 'frame';
        var sOutermost = Boolean(data.isOutermost || sSelector === 'frame');
        var sLocked = Boolean(data.isLocked);
        if (!sLocked && isFillViewMode() && sOutermost) {
          clearSelection();
          return;
        }
        clearMultiSelection();
        if (hoverBox) hoverBox.style.display = 'none';
        var sDcId = data.dcId || undefined;
        var sText = data.text || '';
        var sXRatio = Number(data.xRatio || 0);
        var sYRatio = Number(data.yRatio || 0);
        var sLabel = childEntry.frameId + ' · ' + (sDcId ? '#' + sDcId : sText || (sSelector !== 'frame' ? sSelector : Math.round(sXRatio * 100) + '%,' + Math.round(sYRatio * 100) + '%'));
        selectedTarget = {
          kind: 'child',
          entry: childEntry,
          selector: sSelector,
          dcId: sDcId,
          isOutermost: sOutermost,
          isLocked: sLocked,
          lastRect: data.rect || { left: 0, top: 0, width: childEntry.width, height: childEntry.height },
          lastViewW: Number(data.viewW) || childEntry.width,
          lastViewH: Number(data.viewH) || childEntry.height
        };
        var selRect = updateSelectionBoxRect(false);
        window.parent.postMessage({
          type: '__studio_element_selected',
          selection: {
            frameId: childEntry.frameId,
            selector: sSelector,
            dcId: sDcId,
            tagName: data.tagName || 'div',
            elementKind: data.elementKind || 'box',
            text: sText,
            label: sLabel,
            anchor: {
              frameId: childEntry.frameId,
              dcId: sDcId,
              selector: sSelector,
              xRatio: sXRatio,
              yRatio: sYRatio
            },
            rect: selRect,
            styles: data.styles,
            hasOverrides: Boolean(data.hasOverrides),
            isLocked: sLocked
          }
        }, '*');
      } else if (data.type === '__ae_child_selection_updated') {
        if (selectedTarget && selectedTarget.kind === 'child' && selectedTarget.entry === childEntry) {
          if (data.rect) selectedTarget.lastRect = data.rect;
          if (data.viewW) selectedTarget.lastViewW = Number(data.viewW);
          if (data.viewH) selectedTarget.lastViewH = Number(data.viewH);
          updateSelectionBoxRect(true, data.styles, Boolean(data.hasOverrides));
        } else if (
          selectedTarget &&
          selectedTarget.kind === 'frame-container' &&
          selectedTarget.frameId === childEntry.frameId &&
          data.styles
        ) {
          updateSelectionBoxRect(false);
          window.parent.postMessage({
            type: '__studio_frame_styles_updated',
            frameId: childEntry.frameId,
            styles: data.styles
          }, '*');
        }
      } else if (data.type === '__ae_child_pan_start') {
        outerLastHoverTarget = null;
        if (hoverBox) hoverBox.style.display = 'none';
        beginPointerPanGesture();
        stageEl.setAttribute('data-child-panning', '1');
        document.documentElement.setAttribute('data-ae-panning', '1');
      } else if (data.type === '__ae_child_pan_end') {
        stageEl.removeAttribute('data-child-panning');
        document.documentElement.removeAttribute('data-ae-panning');
        if (transformRafId) {
          cancelAnimationFrame(transformRafId);
          transformRafId = 0;
          applyTransform();
        }
        endPointerPanGesture();
      } else if (data.type === '__ae_child_pan_delta') {
        viewport.x += Number(data.dx || 0);
        viewport.y += Number(data.dy || 0);
        scheduleTransformFrame();
      } else if (data.type === '__ae_child_marquee_start') {
        if (effectiveMode() !== 'interact') return;
        outerLastHoverTarget = null;
        if (hoverBox) hoverBox.style.display = 'none';
        var msx = ir.left + Number(data.startX || 0) * sx;
        var msy = ir.top + Number(data.startY || 0) * sy;
        var mcx = ir.left + Number(data.curX || 0) * sx;
        var mcy = ir.top + Number(data.curY || 0) * sy;
        activeChildMarquee = { entry: childEntry, startX: msx, startY: msy };
        stageEl.setAttribute('data-child-marquee', '1');
        updateMarqueeBox(msx, msy, mcx, mcy);
      } else if (data.type === '__ae_child_marquee_move') {
        if (!activeChildMarquee || activeChildMarquee.entry !== childEntry) return;
        var mmx = ir.left + Number(data.curX || 0) * sx;
        var mmy = ir.top + Number(data.curY || 0) * sy;
        updateMarqueeBox(activeChildMarquee.startX, activeChildMarquee.startY, mmx, mmy);
      } else if (data.type === '__ae_child_marquee_end') {
        var cMarquee = activeChildMarquee;
        activeChildMarquee = null;
        stageEl.removeAttribute('data-child-marquee');
        hideMarqueeBox();
        if (!data.cancelled && cMarquee && cMarquee.entry === childEntry && effectiveMode() === 'interact') {
          var mex = ir.left + Number(data.curX || 0) * sx;
          var mey = ir.top + Number(data.curY || 0) * sy;
          var finalChildRect = {
            left: Math.min(cMarquee.startX, mex),
            top: Math.min(cMarquee.startY, mey),
            right: Math.max(cMarquee.startX, mex),
            bottom: Math.max(cMarquee.startY, mey),
            width: Math.abs(mex - cMarquee.startX),
            height: Math.abs(mey - cMarquee.startY)
          };
          finishMarqueeSelection(finalChildRect);
        }
      } else if (data.type === '__ae_child_wheel') {
        dismissContextMenuIfOpen();
        var wcx = ir.left + Number(data.innerX || 0) * sx;
        var wcy = ir.top + Number(data.innerY || 0) * sy;
        if (data.ctrlKey || data.metaKey) {
          var cdy = Math.max(-120, Math.min(120, Number(data.deltaY || 0)));
          var factor = Math.exp(-cdy * 0.004);
          zoomAt(factor, wcx, wcy, false);
        } else {
          beginWheelPanGesture();
          viewport.x -= Number(data.deltaX || 0);
          viewport.y -= Number(data.deltaY || 0);
          scheduleTransformFrame();
        }
      } else if (data.type === '__ae_child_space') {
        spaceHeld = Boolean(data.down);
        syncModeAttr();
      } else if (data.type === '__ae_child_dismiss_context_menu') {
        dismissContextMenuIfOpen();
      } else if (data.type === '__ae_child_escape') {
        dismissContextMenuIfOpen();
        if (playingFrameId) setPlayingFrame(null);
        else if (selectedTarget) clearSelection();
      } else if (data.type === '__ae_child_ready') {
        try {
          if (childEntry.iframe.contentWindow) {
            childEntry.iframe.contentWindow.postMessage({
              type: '__ae_child_set_mode',
              mode: effectiveMode(),
              playing: Boolean(playingFrameId && playingFrameId === childEntry.frameId),
              allowScroll: Boolean(canvasViewMode === 'single' && singleFitMode === 'fill' && viewport.zoom <= 1.001),
              disallowRootSelect: isFillViewMode()
            }, '*');
            childEntry.iframe.contentWindow.postMessage({
              type: '__ae_child_set_locks',
              artifactLocked: artifactLocked,
              frameLocked: isFrameLocked(childEntry.frameId),
              lockedElements: getLockedElementsForFrame(childEntry.frameId)
            }, '*');
            if (currentWorkspaceFonts.fontFaceCss || currentWorkspaceFonts.stylesheetUrls.length > 0) {
              childEntry.iframe.contentWindow.postMessage({
                type: '__ae_child_sync_fonts',
                fontFaceCss: currentWorkspaceFonts.fontFaceCss,
                stylesheetUrls: currentWorkspaceFonts.stylesheetUrls
              }, '*');
            }
            if (latestTweakEdits) {
              childEntry.iframe.contentWindow.postMessage({
                type: '__studio_apply_tweaks',
                edits: latestTweakEdits
              }, '*');
            }
          }
        } catch (_e) {}
      } else if (data.type === '__edit_mode_available') {
        var childAvail = { type: '__edit_mode_available', frameId: childEntry.frameId };
        if (data.schema && typeof data.schema === 'object') {
          childAvail.schema = data.schema;
        }
        window.parent.postMessage(childAvail, '*');
      } else if (data.type === '__edit_mode_set_keys') {
        var childEdits = (data.edits && typeof data.edits === 'object')
          ? data.edits
          : ((data.keys && typeof data.keys === 'object') ? data.keys : null);
        if (childEdits) {
          window.parent.postMessage({
            type: '__edit_mode_set_keys',
            frameId: childEntry.frameId,
            edits: childEdits,
            keys: childEdits
          }, '*');
        }
      } else if (data.type === '__ae_child_fonts') {
        childFontFamiliesMap[childEntry.frameId] = Array.isArray(data.families) ? data.families : [];
        reportPageFonts();
      } else if (data.type === '__ae_child_rendered') {
        markFrameLoaded(childEntry.body);
      } else if (data.type === '__ae_child_skeleton_rects' && Array.isArray(data.blocks)) {
        var cBody = childEntry.body;
        var cVeil = cBody && cBody.querySelector(':scope > .ae-frame-agent-veil');
        var cSk = cVeil && cVeil.querySelector(':scope > .ae-frame-agent-skeleton');
        if (cSk && data.blocks.length >= 3) {
          cSk.innerHTML = '';
          data.blocks.forEach(function (b) {
            var n = document.createElement('div');
            n.className = 'ae-frame-agent-sk-node';
            n.setAttribute('data-kind', b.kind || 'text');
            var delay = Math.min(720, Math.max(0, Math.round((b.y || 0) * 0.45)));
            n.style.cssText = 'left:' + b.x + 'px;top:' + b.y + 'px;width:' + b.w + 'px;height:' + b.h + 'px;border-radius:' + (b.r || 4) + 'px;' + (b.kind === 'surface' ? '' : 'animation-delay:' + delay + 'ms;');
            cSk.appendChild(n);
          });
        }
      }
      return;
    }
    if (data.type === '__studio_set_mode') {
      var nextMode = data.mode === 'hand' || data.mode === 'comment' ? data.mode : 'interact';
      var exitPlay = nextMode !== 'interact' && Boolean(playingFrameId);
      mode = nextMode;
      if (exitPlay) {
        playingFrameId = null;
      }
      if (mode !== 'interact' && selectedTarget) {
        clearSelection(true);
      }
      syncModeAttr();
      if (exitPlay) {
        applyTransform({ syncState: true, immediateReport: true, includeFrames: true });
        notifyPlayModeScrollChange(false, null);
      }
    } else if (data.type === '__studio_set_theme') {
      stageEl.setAttribute('data-ae-theme', data.theme === 'light' ? 'light' : 'dark');
    } else if (data.type === '__studio_set_i18n' && data.strings && typeof data.strings === 'object') {
      i18nStrings = Object.assign({}, i18nStrings, data.strings);
      applyI18nStrings();
    } else if (data.type === '__studio_clear_selection') {
      clearSelection(true);
    } else if (data.type === '__studio_apply_element_style' || data.type === '__studio_reset_element_style') {
      var isReset = data.type === '__studio_reset_element_style';
      var cEntry = findChildEntryByFrameId(data.frameId);
      if (cEntry && cEntry.iframe.contentWindow) {
        cEntry.iframe.contentWindow.postMessage({
          type: isReset ? '__ae_child_reset_style' : '__ae_child_apply_style',
          selector: data.selector || 'frame',
          patch: data.patch || {}
        }, '*');
      } else {
        var hasNativeOv = applyNativeStyleOverride(data.frameId, data.selector || 'frame', data.patch || {}, isReset);
        if (selectedTarget && selectedTarget.kind === 'native' && selectedTarget.el && selectedTarget.el.isConnected) {
          updateSelectionBoxRect(true, readComputedStyles(selectedTarget.el), hasNativeOv);
        } else if (
          selectedTarget &&
          selectedTarget.kind === 'frame-container' &&
          selectedTarget.frameId === data.frameId &&
          selectedTarget.frameRoot &&
          selectedTarget.frameRoot.isConnected
        ) {
          updateSelectionBoxRect(false);
          window.parent.postMessage({
            type: '__studio_frame_styles_updated',
            frameId: data.frameId,
            styles: readComputedStyles(selectedTarget.frameRoot)
          }, '*');
        }
      }
    } else if (data.type === '__studio_preview_element_style') {
      var pEntry = findChildEntryByFrameId(data.frameId);
      if (pEntry && pEntry.iframe.contentWindow) {
        pEntry.iframe.contentWindow.postMessage({
          type: '__ae_child_preview_style',
          selector: data.selector || 'frame',
          patch: data.patch || null
        }, '*');
      } else {
        applyNativePreviewOverride(data.frameId, data.selector || 'frame', data.patch || null);
      }
    } else if (data.type === '__studio_sync_fonts') {
      syncOuterWorkspaceFonts(data.fontFaceCss || '', data.stylesheetUrls || []);
    } else if (data.type === '__studio_apply_tweaks' && data.edits) {
      latestTweakEdits = Object.assign({}, latestTweakEdits || {}, data.edits);
      var rootStyle = document.documentElement.style;
      Object.keys(data.edits).forEach(function (k) {
        var v = data.edits[k];
        if (v === null || v === undefined) return;
        var cssV = typeof v === 'number' && /radius|gap|padding|size/i.test(k) ? v + 'px' : String(v);
        rootStyle.setProperty('--tweak-' + k, cssV);
        rootStyle.setProperty('--' + k, cssV);
      });
      window.dispatchEvent(new CustomEvent('antielement:tweaks', { detail: data.edits }));
      for (var ti = 0; ti < childIframes.length; ti++) {
        var tEntry = childIframes[ti];
        if (tEntry && tEntry.hydrated && tEntry.iframe && tEntry.iframe.contentWindow) {
          try {
            tEntry.iframe.contentWindow.postMessage({
              type: '__studio_apply_tweaks',
              edits: data.edits
            }, '*');
          } catch (_e) {}
        }
      }
    } else if (data.type === '__activate_edit_mode' || data.type === '__deactivate_edit_mode') {
      for (var ei = 0; ei < childIframes.length; ei++) {
        var eEntry = childIframes[ei];
        if (eEntry && eEntry.hydrated && eEntry.iframe && eEntry.iframe.contentWindow) {
          try {
            eEntry.iframe.contentWindow.postMessage({ type: data.type }, '*');
          } catch (_e) {}
        }
      }
    } else if (data.type === '__edit_mode_available' && event.source === window && window.parent && window.parent !== window) {
      var selfAvail = { type: '__edit_mode_available' };
      if (data.schema && typeof data.schema === 'object') {
        selfAvail.schema = data.schema;
      }
      window.parent.postMessage(selfAvail, '*');
    } else if (data.type === '__edit_mode_set_keys' && event.source === window && window.parent && window.parent !== window) {
      var selfEdits = (data.edits && typeof data.edits === 'object')
        ? data.edits
        : ((data.keys && typeof data.keys === 'object') ? data.keys : null);
      if (selfEdits) {
        window.parent.postMessage({
          type: '__edit_mode_set_keys',
          edits: selfEdits,
          keys: selfEdits
        }, '*');
      }
    } else if (data.type === '__studio_sync_comments') {
      currentComments = Array.isArray(data.comments) ? data.comments : [];
      highlightedCommentId = data.highlightedCommentId || null;
      if (data.visibility && typeof data.visibility === 'object') {
        commentVisibility = {
          showOpen: data.visibility.showOpen !== false,
          showResolved: Boolean(data.visibility.showResolved)
        };
      }
      renderPins();
    } else if (data.type === '__studio_sync_locks') {
      artifactLocked = Boolean(data.artifactLocked);
      currentLocks = (data.locks && typeof data.locks === 'object') ? data.locks : { frames: [], elements: [] };
      syncLockVisuals();
      if (artifactLocked && hoverBox) {
        hoverBox.style.display = 'none';
        outerLastHoverTarget = null;
      }
      if (selectedTarget) {
        var activeSelFid = selectedTarget.kind === 'child'
          ? selectedTarget.entry.frameId
          : selectedTarget.frameId;
        if (selectedTarget.kind === 'frame-container') {
          if (artifactLocked) {
            clearSelection();
          } else {
            selectedTarget.isLocked = isFrameLocked(activeSelFid);
            updateSelectionBoxRect(false);
            window.parent.postMessage({
              type: '__studio_frame_selected',
              frameId: selectedTarget.frameId,
              frameTitle: getFrameTitleById(selectedTarget.frameId, selectedTarget.frameBody),
              isLocked: selectedTarget.isLocked
            }, '*');
          }
        } else if (isFrameLocked(activeSelFid)) {
          clearSelection();
        } else {
          var nextLocked = false;
          if (selectedTarget.kind === 'native' && selectedTarget.el && selectedTarget.el.isConnected) {
            nextLocked = Boolean(findOutermostLockedNativeAncestor(
              selectedTarget.el,
              selectedTarget.frameBody,
              selectedTarget.frameRoot,
              activeSelFid
            ));
          } else if (selectedTarget.kind === 'child') {
            var fLocks = getLockedElementsForFrame(activeSelFid);
            nextLocked = fLocks.some(function (le) {
              return (le.dcId && selectedTarget.dcId && le.dcId === selectedTarget.dcId) ||
                (le.selector && selectedTarget.selector && le.selector === selectedTarget.selector);
            });
          }
          selectedTarget.isLocked = nextLocked;
          updateSelectionBoxRect(false);
          window.parent.postMessage({
            type: '__studio_selection_lock_state',
            isLocked: nextLocked
          }, '*');
        }
      }
    } else if (data.type === '__studio_agent_activity') {
      var act = data.activity && typeof data.activity === 'object' ? data.activity : null;
      var actPhase = act && typeof act.phase === 'string' ? act.phase : null;
      var actFrameId = act && typeof act.frameId === 'string' && act.frameId.trim() ? act.frameId.trim() : null;
      var actMessage = act && typeof act.message === 'string' && act.message.trim() ? act.message.trim() : '';
      var allCols = Array.prototype.slice.call(document.querySelectorAll('.ae-frame-col'));
      var matchingCols = actFrameId
        ? allCols.filter(function (c) { return c.getAttribute('data-frame-col') === actFrameId; })
        : [];
      var targetCols = matchingCols.length > 0
        ? matchingCols
        : allCols.filter(function (c) {
            var fid = c.getAttribute('data-frame-col') || '';
            return !artifactLocked && !isFrameLocked(fid);
          });
      var targetSet = new Set(targetCols);
      var stateAttr = actPhase === 'working' || actPhase === 'applying'
        ? 'working'
        : actPhase === 'done'
          ? 'done'
          : '';

      function extractNativeSkeletonBlocks(body) {
        var frameRoot = body.querySelector(':scope > [data-ae-frame]');
        if (!frameRoot) return [];
        var bodyRect = body.getBoundingClientRect();
        var bodyW = body.offsetWidth || 1440;
        var bodyH = body.offsetHeight || 900;
        var scaleX = bodyRect.width > 1 ? bodyRect.width / bodyW : (viewport.zoom || 1);
        var scaleY = bodyRect.height > 1 ? bodyRect.height / bodyH : scaleX;
        var blocks = [];
        var seen = [];
        function overlaps(x, y, w, h, kind) {
          for (var si = 0; si < seen.length; si++) {
            var s = seen[si];
            if (s.kind !== kind) continue;
            var ix = Math.max(0, Math.min(x + w, s.x + s.w) - Math.max(x, s.x));
            var iy = Math.max(0, Math.min(y + h, s.y + s.h) - Math.max(y, s.y));
            var inter = ix * iy;
            var minArea = Math.max(1, Math.min(w * h, s.w * s.h));
            if (inter / minArea > 0.55) return true;
          }
          return false;
        }
        function pushBlock(kind, x, y, w, h, r) {
          if (blocks.length >= 36 || w < 24 || h < 10) return;
          var rx = Math.round(x), ry = Math.round(y), rw = Math.round(w), rh = Math.round(h);
          if (overlaps(rx, ry, rw, rh, kind)) return;
          var b = { kind: kind, x: rx, y: ry, w: rw, h: rh, r: Math.max(4, Math.round(r || 6)) };
          seen.push(b);
          blocks.push(b);
        }
        function emitMacroCard(x, y, w, h, rad) {
          pushBlock('surface', x, y, w, h, Math.max(8, rad));
          var pad = Math.min(18, Math.max(10, Math.round(Math.min(w, h) * 0.08)));
          var iw = w - pad * 2;
          var ih = h - pad * 2;
          if (iw < 40 || ih < 24) return;
          if (h >= 150) {
            var mediaH = Math.round(ih * 0.58);
            pushBlock('media', x + pad, y + pad, iw, mediaH, Math.max(6, rad - 3));
            var ty = y + pad + mediaH + 14;
            if (ty + 14 <= y + h - pad) {
              pushBlock('heading', x + pad, ty, Math.round(iw * 0.58), 13, 4);
            }
            if (ty + 32 <= y + h - pad) {
              pushBlock('text', x + pad, ty + 22, Math.round(iw * 0.36), 10, 4);
            }
          } else {
            var cy = y + Math.round((h - 12) / 2);
            pushBlock('heading', x + pad, cy, Math.round(iw * 0.34), 12, 4);
            if (iw >= 260) {
              pushBlock('text', x + pad + Math.round(iw * 0.44), cy + 1, Math.round(iw * 0.22), 10, 4);
              pushBlock('control', x + w - pad - Math.min(92, Math.round(iw * 0.16)), cy - 3, Math.min(92, Math.round(iw * 0.16)), 18, 6);
            }
          }
        }
        function walk(el, depth) {
          if (!el || el.nodeType !== 1 || blocks.length >= 36 || depth > 8) return;
          if (el.classList && (el.classList.contains('ae-frame-agent-veil') || el.classList.contains('ae-frame-skeleton') || el.classList.contains('ae-pin-layer'))) return;
          var tag = el.tagName ? el.tagName.toLowerCase() : '';
          if (/^(script|style|link|meta|noscript|template|br|wbr|option|svg)$/.test(tag)) return;
          var cs = window.getComputedStyle(el);
          if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.05) return;
          var r = el.getBoundingClientRect();
          var x = (r.left - bodyRect.left) / scaleX;
          var y = (r.top - bodyRect.top) / scaleY;
          var w = r.width / scaleX;
          var h = r.height / scaleY;
          if (w < 44 || h < 18 || y > bodyH + 40 || x > bodyW + 40 || x + w < -20 || y + h < -20) return;
          var rad = Math.min(Math.round(parseFloat(cs.borderTopLeftRadius) || 0), Math.round(Math.min(w, h) / 2));
          var isFullWrap = el === frameRoot || (w >= bodyW * 0.94 && h >= bodyH * 0.88);
          var bg = cs.backgroundColor || '';
          var hasBg = Boolean(bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)');
          var hasBorder = (parseFloat(cs.borderTopWidth) || 0) >= 0.5 || (parseFloat(cs.borderBottomWidth) || 0) >= 0.5 || (parseFloat(cs.borderLeftWidth) || 0) >= 0.5;
          var hasShadow = Boolean(cs.boxShadow && cs.boxShadow !== 'none');
          var hasCardLook = hasBg || hasBorder || hasShadow;

          if ((tag === 'header' || tag === 'nav') && w >= bodyW * 0.5 && h <= 108) {
            pushBlock('surface', x, y, w, h, rad);
            var nh = Math.round((h - 14) / 2);
            pushBlock('heading', x + 20, y + nh, Math.min(180, Math.round(w * 0.16)), 14, 5);
            pushBlock('control', x + w - 130, y + nh - 2, 108, 18, 6);
            return;
          }
          if (tag === 'aside' && w <= bodyW * 0.34 && h >= 240) {
            pushBlock('surface', x, y, w, h, rad);
            for (var si = 0; si < 5; si++) {
              var sy = y + 24 + si * 34;
              if (sy + 14 > y + h - 16) break;
              pushBlock('text', x + 18, sy, Math.round((w - 36) * (si === 0 ? 0.72 : si % 2 ? 0.84 : 0.62)), 12, 4);
            }
            return;
          }
          if (tag === 'tr' && w >= bodyW * 0.45 && h >= 32 && h <= 110) {
            emitMacroCard(x, y, w, h, rad || 6);
            return;
          }
          if (!isFullWrap && hasCardLook && w >= 120 && h >= 52 && ((w <= bodyW * 0.62 && h <= 460) || (h <= 110 && w <= bodyW * 0.96))) {
            emitMacroCard(x, y, w, h, rad || 10);
            return;
          }
          if (!isFullWrap && (tag === 'img' || tag === 'video' || tag === 'canvas') && w >= 80 && h >= 60) {
            pushBlock('media', x, y, w, h, Math.max(6, rad));
            return;
          }
          if (!isFullWrap && /^h[1-3]$/.test(tag) && w >= 60 && h <= 72) {
            pushBlock('heading', x, y + Math.round(h * 0.18), Math.min(w, Math.round(bodyW * 0.48)), Math.max(12, Math.min(22, Math.round(h * 0.58))), 5);
            return;
          }
          for (var k = 0; k < el.children.length; k++) {
            walk(el.children[k], depth + 1);
          }
        }
        walk(frameRoot, 0);
        return blocks;
      }

      function populateSkeletonLayer(skEl, body, fid) {
        skEl.innerHTML = '';
        var blocks = extractNativeSkeletonBlocks(body);
        if (blocks.length >= 3) {
          blocks.forEach(function (b) {
            var n = document.createElement('div');
            n.className = 'ae-frame-agent-sk-node';
            n.setAttribute('data-kind', b.kind);
            var delay = Math.min(720, Math.max(0, Math.round(b.y * 0.45)));
            n.style.cssText = 'left:' + b.x + 'px;top:' + b.y + 'px;width:' + b.w + 'px;height:' + b.h + 'px;border-radius:' + b.r + 'px;' + (b.kind === 'surface' ? '' : 'animation-delay:' + delay + 'ms;');
            skEl.appendChild(n);
          });
          return;
        }
        var childEntry = findChildEntryByFrameId(fid);
        if (childEntry && childEntry.iframe && childEntry.iframe.contentWindow) {
          try {
            childEntry.iframe.contentWindow.postMessage({ type: '__ae_child_collect_skeleton' }, '*');
          } catch (_e) {}
        }
        var isMobile = (body.offsetWidth || 1440) <= 520;
        var fb = document.createElement('div');
        fb.className = 'ae-frame-agent-sk-fallback';
        if (isMobile) fb.setAttribute('data-mobile', '1');
        var heights = isMobile ? [24, 150, 100, 100, 100] : [32, 200, 160, 160];
        heights.forEach(function (hh, idx) {
          var bar = document.createElement('div');
          bar.className = 'ae-frame-agent-sk-fb';
          bar.style.cssText = 'height:' + hh + 'px;width:' + (idx === 0 ? '36%' : '100%') + ';animation-delay:' + (idx * 140) + 'ms;';
          fb.appendChild(bar);
        });
        skEl.appendChild(fb);
      }

      allCols.forEach(function (col) {
        var body = col.querySelector('.ae-frame-body');
        var fid = col.getAttribute('data-frame-col') || '';
        if (!body) return;
        if (stateAttr && targetSet.has(col)) {
          var veil = body.querySelector(':scope > .ae-frame-agent-veil');
          if (!veil) {
            veil = document.createElement('div');
            veil.className = 'ae-frame-agent-veil';
            veil.setAttribute('aria-hidden', 'true');
            var skLayer = document.createElement('div');
            skLayer.className = 'ae-frame-agent-skeleton';
            var orbit = document.createElement('div');
            orbit.className = 'ae-frame-agent-orbit';
            veil.appendChild(skLayer);
            veil.appendChild(orbit);
            body.appendChild(veil);
          }
          if (stateAttr === 'working' && body.getAttribute('data-agent-state') !== 'working') {
            var sk = veil.querySelector(':scope > .ae-frame-agent-skeleton');
            if (sk) {
              populateSkeletonLayer(sk, body, fid);
            }
          }
          if (stateAttr === 'done') {
            body.removeAttribute('data-agent-state');
            void body.offsetWidth;
          }
          body.setAttribute('data-agent-state', stateAttr);
        } else {
          body.removeAttribute('data-agent-state');
        }
      });
    } else if (data.type === '__studio_canvas_cmd') {
      var sw = stageEl.clientWidth || window.innerWidth || 1280;
      var sh = stageEl.clientHeight || window.innerHeight || 800;
      var summaryFrames = getCachedFramesSummary();
      var fallbackFid = activeSingleFrameId || focusedFrameId || (summaryFrames[0] && summaryFrames[0].id) || null;
      if (data.cmd === 'fit') {
        exitSingleView();
      } else if (data.cmd === 'set-view-mode') {
        if (data.viewMode === 'single') {
          enterSingleView(data.frameId || fallbackFid, data.fitMode);
        } else {
          exitSingleView();
        }
      } else if (data.cmd === 'set-single-fit') {
        singleFitMode = data.fitMode === 'fit' ? 'fit' : 'fill';
        if (canvasViewMode === 'single') {
          applySingleLayout(true);
        } else {
          enterSingleView(data.frameId || fallbackFid, singleFitMode);
        }
      } else if (data.cmd === 'select-frame' && data.frameId) {
        if (canvasViewMode === 'single') {
          enterSingleView(data.frameId, singleFitMode);
        } else {
          focusFrame(data.frameId);
        }
      } else if (data.cmd === 'toggle-play') {
        var playTarget = data.frameId || fallbackFid;
        if (playTarget) {
          setPlayingFrame(playingFrameId === playTarget ? null : playTarget);
        }
      } else if (data.cmd === 'replay-frame' || data.cmd === 'replay') {
        var replayTarget = data.frameId || playingFrameId || fallbackFid;
        if (replayTarget) {
          replayFrame(replayTarget);
        }
      } else if (data.cmd === 'zoom-100') {
        enterSingleView(fallbackFid, singleFitMode);
      } else if (data.cmd === 'zoom-actual') {
        if (viewport.zoom !== 1) {
          zoomAt(1 / viewport.zoom, sw / 2, sh / 2, true);
        }
      } else if (data.cmd === 'zoom-in') {
        zoomAt(1.2, sw / 2, sh / 2, true);
      } else if (data.cmd === 'zoom-out') {
        zoomAt(1 / 1.2, sw / 2, sh / 2, true);
      } else if (data.cmd === 'focus-frame' && data.frameId) {
        if (canvasViewMode === 'single') {
          enterSingleView(data.frameId, singleFitMode);
        } else {
          focusFrame(data.frameId);
        }
      }
    }
  });

  if (typeof ResizeObserver !== 'undefined') {
    var stageRo = new ResizeObserver(function () {
      if (canvasViewMode === 'single') {
        applySingleLayout(singleFitMode === 'fit' || viewport.zoom <= 1.001);
      } else {
        updateSelectionBoxRect(true);
        if (multiSelectedFrames.length > 0) updateMultiSelectionBoxes();
      }
    });
    stageRo.observe(stageEl);
  } else {
    window.addEventListener('resize', function () {
      if (canvasViewMode === 'single') {
        applySingleLayout(singleFitMode === 'fit' || viewport.zoom <= 1.001);
      } else {
        updateSelectionBoxRect(true);
        if (multiSelectedFrames.length > 0) updateMultiSelectionBoxes();
      }
    });
  }

  requestAnimationFrame(function () {
    var initVp = window.__AE_INITIAL_VIEWPORT__;
    var restored = false;
    if (
      initVp &&
      typeof initVp === 'object' &&
      typeof initVp.zoom === 'number' &&
      isFinite(initVp.zoom) &&
      initVp.zoom > 0
    ) {
      var initFrames = getFramesSummary();
      if (initVp.viewMode === 'single') {
        var targetSingle =
          initVp.focusedFrameId &&
          initFrames.some(function (f) { return f.id === initVp.focusedFrameId; })
            ? initVp.focusedFrameId
            : (initFrames[0] && initFrames[0].id) || null;
        if (targetSingle) {
          enterSingleView(targetSingle, initVp.singleFitMode === 'fit' ? 'fit' : 'fill');
          if (
            typeof initVp.x === 'number' &&
            isFinite(initVp.x) &&
            typeof initVp.y === 'number' &&
            isFinite(initVp.y)
          ) {
            viewport = { x: initVp.x, y: initVp.y, zoom: clampZoom(initVp.zoom) };
            applyTransform({ syncState: true, immediateReport: true, includeFrames: true });
          }
          restored = true;
        }
      } else if (
        typeof initVp.x === 'number' &&
        isFinite(initVp.x) &&
        typeof initVp.y === 'number' &&
        isFinite(initVp.y)
      ) {
        focusedFrameId =
          initVp.focusedFrameId &&
          initFrames.some(function (f) { return f.id === initVp.focusedFrameId; })
            ? initVp.focusedFrameId
            : null;
        viewport = { x: initVp.x, y: initVp.y, zoom: clampZoom(initVp.zoom) };
        applyTransform({ syncState: true, immediateReport: true, includeFrames: true });
        restored = true;
      }
    }
    if (!restored) {
      fitAll();
    }
    initFrameViewportObserver();
    updateFrameViewportVisibility();
    syncInfiniteLoopThrottling();
    requestAnimationFrame(startProgressiveHydration);
  });
  document.addEventListener('visibilitychange', function () {
    syncInfiniteLoopThrottling();
  });
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(reportPageFonts).catch(function () {});
  }
})();
</script>`;

function buildInjectedFontBlock(
  fontFaceCss?: string,
  workspaceFontCss?: string,
  stylesheetUrls?: string[],
): string {
  const parts: string[] = [];
  if (fontFaceCss) {
    parts.push(`<style data-ae-font-style="1">${fontFaceCss}</style>\n`);
  }
  if (workspaceFontCss) {
    parts.push(`<style data-ae-workspace-fonts="1">${workspaceFontCss}</style>\n`);
  }
  if (Array.isArray(stylesheetUrls)) {
    const seen = new Set<string>();
    for (const url of stylesheetUrls) {
      if (typeof url !== 'string' || !/^https:\/\//i.test(url) || seen.has(url)) continue;
      seen.add(url);
      const safeHref = url
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
      parts.push(`<link rel="stylesheet" data-ae-workspace-font-link="1" href="${safeHref}">\n`);
    }
  }
  return parts.join('');
}

function escapeInlineMotionScript(code: string): string {
  return code.replace(/<\/script/gi, '<\\/script');
}

const STATIC_OUTPUT_FLAG_TAG =
  `<script data-ae-static-flag="1">document.documentElement.setAttribute('data-ae-context','static-output');window.__AE_STATIC_OUTPUT__=true;</script>`;

const STATIC_OUTPUT_STYLE_TAG =
  `<style data-ae-static-style="1">html[data-ae-context="static-output"] [data-ae-enter],html[data-ae-context="static-output"] [data-ae-reveal]{opacity:1 !important;visibility:visible !important;transform:none !important;animation:none !important;transition:none !important;}</style>`;

function ensureHtmlContextAttr(html: string, motionContext: AeMotionContext): string {
  return html.replace(/<html\b([^>]*)>/i, (_full, attrs: string) => {
    if (/\bdata-ae-context\s*=/i.test(attrs)) {
      return `<html${attrs.replace(/\bdata-ae-context\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i, `data-ae-context="${motionContext}"`)}>`;
    }
    return `<html${attrs} data-ae-context="${motionContext}">`;
  });
}

function prepareMotionDocumentHtml(
  rawHtml: string,
  options: {
    motionContext: AeMotionContext;
    vendorScripts?: Record<string, string>;
    allowDeferredFragmentBridge?: boolean;
  },
): { html: string; deferredPrefix: string } {
  const { motionContext, vendorScripts, allowDeferredFragmentBridge } = options;
  const bridgeRaw = vendorScripts?.[AE_CANVAS_BRIDGE_SCRIPT_ID] || buildAeCanvasBridgeScript();
  const contextInitJs =
    motionContext !== 'static-output'
      ? `if(typeof document!=='undefined'&&document.documentElement){document.documentElement.setAttribute('data-ae-context',${JSON.stringify(motionContext)});}\n`
      : '';
  const bridgeInlineTag = `<script data-ae-canvas-bridge="1">${contextInitJs}${escapeInlineMotionScript(bridgeRaw)}</script>`;

  let out = ensureHtmlContextAttr(rawHtml, motionContext);

  let hadBridgeTag = false;
  out = out.replace(/<script\b[^>]*\bdata-ae-canvas-bridge\b[^>]*>[\s\S]*?<\/script>/gi, () => {
    hadBridgeTag = true;
    return bridgeInlineTag;
  });

  out = out.replace(
    /<script\b([^>]*)\bdata-ae-lib\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))([^>]*)>([\s\S]*?)<\/script>/gi,
    (full, before, q1, q2, q3, after, body) => {
      const libId = String(q1 ?? q2 ?? q3 ?? '')
        .trim()
        .toLowerCase();
      if (!isVendorMotionLibId(libId)) {
        return full;
      }
      const scriptText = vendorScripts?.[libId];
      if (typeof scriptText === 'string' && scriptText.length > 0) {
        return `<script data-ae-lib="${libId}">${escapeInlineMotionScript(scriptText)}</script>`;
      }
      const hasExternalSrc = /\bsrc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i.test(
        `${String(before)} ${String(after)}`,
      );
      if (hasExternalSrc && !String(body ?? '').trim()) {
        return `<script data-ae-lib="${libId}" data-ae-lib-missing="1"></script>`;
      }
      return full;
    },
  );

  if (out.includes('ae-iframe-frame')) {
    out = out.replace(
      /(<script\b[^>]*class=["'][^"']*\bae-iframe-frame\b[^"']*["'][^>]*>)([\s\S]*?)(<\/script>)/gi,
      (full, openTag, jsonBody, closeTag) => {
        try {
          const parsed = JSON.parse(String(jsonBody)) as { html?: string } & Record<string, unknown>;
          if (typeof parsed.html !== 'string' || !parsed.html.trim()) {
            return full;
          }
          const innerPrepared = prepareMotionDocumentHtml(parsed.html, {
            motionContext,
            vendorScripts,
            allowDeferredFragmentBridge: false,
          });
          const serialized = JSON.stringify({ ...parsed, html: innerPrepared.html }).replace(
            /</g,
            '\\u003c',
          );
          return `${openTag}${serialized}${closeTag}`;
        } catch {
          return full;
        }
      },
    );
  }

  const headPrefix =
    (motionContext === 'static-output' ? `${STATIC_OUTPUT_FLAG_TAG}${STATIC_OUTPUT_STYLE_TAG}` : '') +
    (!hadBridgeTag ? bridgeInlineTag : '');

  if (!headPrefix) {
    return { html: out, deferredPrefix: '' };
  }

  const headMatch = /<head\b[^>]*>/i.exec(out);
  if (headMatch) {
    const idx = headMatch.index + headMatch[0].length;
    return { html: `${out.slice(0, idx)}${headPrefix}${out.slice(idx)}`, deferredPrefix: '' };
  }

  const htmlMatch = /<html\b[^>]*>/i.exec(out);
  if (htmlMatch) {
    const idx = htmlMatch.index + htmlMatch[0].length;
    return { html: `${out.slice(0, idx)}${headPrefix}${out.slice(idx)}`, deferredPrefix: '' };
  }

  const firstScriptMatch = /<script\b/i.exec(out);
  if (firstScriptMatch) {
    const idx = firstScriptMatch.index;
    return { html: `${out.slice(0, idx)}${headPrefix}${out.slice(idx)}`, deferredPrefix: '' };
  }

  if (allowDeferredFragmentBridge && motionContext !== 'static-output') {
    return { html: out, deferredPrefix: headPrefix };
  }

  return { html: `${headPrefix}${out}`, deferredPrefix: '' };
}

/**
 * Injects the single-layer Artifact Canvas runtime in-memory into iframe srcDoc
 * without touching disk HTML or EDITMODE blocks.
 */
export function injectSingleCanvasRuntime(
  html: string,
  options?: {
    fontFaceCss?: string;
    workspaceFontCss?: string;
    stylesheetUrls?: string[];
    isDesignSystem?: boolean;
    i18n?: Partial<CanvasRuntimeI18nStrings>;
    initialViewport?: CanvasViewportSnapshot | null;
    vendorScripts?: Record<string, string>;
    motionContext?: AeMotionContext;
  },
): string {
  if (html.includes('data-ae-runtime="1"')) {
    return html;
  }
  const motionContext: AeMotionContext = options?.motionContext ?? 'overview-edit';
  const prepared = prepareMotionDocumentHtml(html, {
    motionContext,
    vendorScripts: options?.vendorScripts,
    allowDeferredFragmentBridge: true,
  });
  const preparedHtml = prepared.html;
  const fontBlock = buildInjectedFontBlock(
    options?.fontFaceCss,
    options?.workspaceFontCss,
    options?.stylesheetUrls,
  );
  const dsFlagBlock = options?.isDesignSystem
    ? `<script data-ae-ds-flag="1">window.__AE_IS_DESIGN_SYSTEM__=true;</script>\n`
    : '';
  const i18nBlock = options?.i18n
    ? `<script data-ae-i18n="1">window.__AE_I18N__=${JSON.stringify({
        ...DEFAULT_CANVAS_RUNTIME_I18N,
        ...options.i18n,
      })};</script>\n`
    : '';
  const initialViewportBlock = options?.initialViewport
    ? `<script data-ae-initial-viewport="1">window.__AE_INITIAL_VIEWPORT__=${JSON.stringify(
        options.initialViewport,
      )};</script>\n`
    : '';
  const payload =
    (prepared.deferredPrefix ? `${prepared.deferredPrefix}\n` : '') +
    fontBlock +
    dsFlagBlock +
    i18nBlock +
    initialViewportBlock +
    RUNTIME_SCRIPT;
  const closeBodyIndex = preparedHtml.lastIndexOf('</body>');
  if (closeBodyIndex !== -1) {
    return (
      preparedHtml.slice(0, closeBodyIndex) +
      payload +
      '\n' +
      preparedHtml.slice(closeBodyIndex)
    );
  }
  return preparedHtml + '\n' + payload;
}

interface BundleAssetItem {
  kind: 'text' | 'dataUri';
  text?: string;
  uri?: string;
  _b64?: string;
}

function normalizeRelAssetTs(basePath: string, rawRef: string): string | null {
  const clean = rawRef.split('#')[0]?.split('?')[0]?.trim() ?? '';
  if (!clean || /^(https?:|data:|blob:|mailto:|tel:|javascript:)/i.test(clean)) {
    return null;
  }
  let joined = clean;
  if (joined.startsWith('/')) {
    joined = joined.slice(1);
  } else {
    const slash = basePath.lastIndexOf('/');
    const baseDir = slash >= 0 ? basePath.slice(0, slash + 1) : '';
    joined = baseDir + joined.replace(/^(\.\/)+/, '');
  }
  const stack: string[] = [];
  for (const seg of joined.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') stack.pop();
    else stack.push(seg);
  }
  return stack.join('/');
}

function lookupBundleAssetTs(
  basePath: string,
  rawRef: string,
  assetsMap: Record<string, BundleAssetItem>,
): BundleAssetItem | null {
  const norm = normalizeRelAssetTs(basePath, rawRef);
  if (norm && assetsMap[norm]) {
    return assetsMap[norm]!;
  }
  const clean = (rawRef.split('#')[0]?.split('?')[0]?.trim() ?? '').replace(/^(\.\/|\/)+/, '');
  return assetsMap[clean] ?? null;
}

function hydrateBundleHtmlTs(
  rawHtml: string,
  basePath: string,
  assetsMap: Record<string, BundleAssetItem> | null,
): string {
  if (!assetsMap) {
    return rawHtml;
  }
  let out = rawHtml.replace(
    /<script\b([^>]*)\bsrc=(["'])([^"']+)\2([^>]*)>\s*<\/script>/gi,
    (full, before, _q, srcVal, after) => {
      const entry = lookupBundleAssetTs(basePath, String(srcVal), assetsMap);
      if (!entry || entry.kind !== 'text' || typeof entry.text !== 'string') {
        return full;
      }
      if (!entry._b64) {
        entry._b64 = utf8ToBase64Ts(entry.text);
      }
      return `<script${before}src="data:text/javascript;charset=utf-8;base64,${entry._b64}"${after}></script>`;
    },
  );
  out = out.replace(/<link\b([^>]*\brel=["']stylesheet["'][^>]*)>/gi, (full, attrs) => {
    const m = String(attrs).match(/\bhref=(["'])([^"']+)\1/i);
    if (!m?.[2]) return full;
    const entry = lookupBundleAssetTs(basePath, m[2], assetsMap);
    if (!entry || entry.kind !== 'text' || typeof entry.text !== 'string') return full;
    if (!entry._b64) {
      entry._b64 = utf8ToBase64Ts(entry.text);
    }
    return `<link${String(attrs).replace(/\bhref=(["'])([^"']+)\1/i, `href="data:text/css;charset=utf-8;base64,${entry._b64}"`)}>`;
  });
  out = out.replace(/\b(src|poster)=(["'])([^"']+)\2/gi, (full, attr, q, ref) => {
    const entry = lookupBundleAssetTs(basePath, String(ref), assetsMap);
    if (!entry || entry.kind !== 'dataUri' || typeof entry.uri !== 'string') return full;
    return `${attr}=${q}${entry.uri}${q}`;
  });
  out = out.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (full, q, ref) => {
    const entry = lookupBundleAssetTs(basePath, String(ref), assetsMap);
    if (!entry || entry.kind !== 'dataUri' || typeof entry.uri !== 'string') return full;
    return `url(${q || '"'}${entry.uri}${q || '"'})`;
  });
  return out;
}

function extractAttr(attrs: string, name: string): string | null {
  const re = new RegExp(`\\b${name}=(["'])([\\s\\S]*?)\\1`, 'i');
  const m = attrs.match(re);
  if (!m?.[2]) return null;
  return m[2].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&amp;/g, '&');
}

interface ParsedBundleFrames {
  assetsMap: Record<string, BundleAssetItem> | null;
  firstEntry: { fid: string | null; attrs: string; body: string } | null;
  byFrameId: Map<string, { fid: string | null; attrs: string; body: string }>;
}

function parseBundleData(html: string): ParsedBundleFrames | null {
  if (!html.includes('class="ae-iframe-frame"')) {
    return null;
  }
  let assetsMap: Record<string, BundleAssetItem> | null = null;
  const assetsMatch = html.match(/<script\b[^>]*\bid=["']ae-bundle-assets["'][^>]*>([\s\S]*?)<\/script>/i);
  if (assetsMatch?.[1]) {
    try {
      assetsMap = JSON.parse(assetsMatch[1]) as Record<string, BundleAssetItem>;
    } catch {
      assetsMap = null;
    }
  }

  const frameRe = /<script\b([^>]*class=["'][^"']*\bae-iframe-frame\b[^"']*["'][^>]*)>([\s\S]*?)<\/script>/gi;
  let firstEntry: { fid: string | null; attrs: string; body: string } | null = null;
  const byFrameId = new Map<string, { fid: string | null; attrs: string; body: string }>();
  let m: RegExpExecArray | null;
  while ((m = frameRe.exec(html)) !== null) {
    const attrs = m[1] ?? '';
    const fid = extractAttr(attrs, 'data-ae-frame');
    const candidate = { fid, attrs, body: m[2] ?? '' };
    if (!firstEntry) firstEntry = candidate;
    if (fid && !byFrameId.has(fid)) {
      byFrameId.set(fid, candidate);
    }
  }
  return { assetsMap, firstEntry, byFrameId };
}

export interface FullWindowBuildOptions {
  workspaceFontCss?: string;
  stylesheetUrls?: string[];
  vendorScripts?: Record<string, string>;
  motionContext?: AeMotionContext;
}

const FULL_WINDOW_INTERACTIVE_HOST_JS = `
  function replayFullWindowStage(fid) {
    var scrollHost = document.getElementById('ae-full-stage') || document.scrollingElement;
    if (scrollHost && typeof scrollHost.scrollTop === 'number') {
      scrollHost.scrollTop = 0;
    }
    try { window.scrollTo(0, 0); } catch (_e0) {}
    var root = document.getElementById('ae-full-stage') || document;
    var isManaged = Boolean(
      (document.documentElement && document.documentElement.getAttribute('data-ae-replay-managed') === '1') ||
      (root.querySelector && root.querySelector('[data-ae-replay-managed="1"], [data-ae-enter]'))
    );
    if (isManaged) {
      if (window.aeCanvas && typeof window.aeCanvas.replayCss === 'function') {
        window.aeCanvas.replayCss(root);
      }
      window.dispatchEvent(new CustomEvent('antielement:replay', {
        detail: { frameId: fid || null, preserveState: true }
      }));
      return;
    }
    var anims = document.getAnimations ? document.getAnimations() : [];
    for (var i = 0; i < anims.length; i++) {
      var a = anims[i];
      if (!a) continue;
      if (typeof CSSTransition !== 'undefined' && a instanceof CSSTransition) continue;
      if (typeof a.transitionProperty === 'string' || (a.constructor && a.constructor.name === 'CSSTransition')) continue;
      var t = a.effect && a.effect.target;
      if (!t || t.nodeType !== 1) continue;
      var curr = t, hidden = false, g = 0;
      while (curr && curr.nodeType === 1 && g++ < 64) {
        if (curr.hidden === true || (curr.getAttribute && (curr.getAttribute('aria-hidden') === 'true' || curr.getAttribute('data-state') === 'closed'))) { hidden = true; break; }
        if (curr.tagName && curr.tagName.toUpperCase() === 'DIALOG' && !curr.open) { hidden = true; break; }
        var cs = window.getComputedStyle ? window.getComputedStyle(curr) : null;
        if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || (cs.pointerEvents === 'none' && parseFloat(cs.opacity || '1') === 0))) { hidden = true; break; }
        if (curr === document.body || curr === document.documentElement) break;
        curr = curr.parentElement;
      }
      if (hidden) continue;
      var timing = a.effect && typeof a.effect.getComputedTiming === 'function'
        ? a.effect.getComputedTiming()
        : (a.effect && typeof a.effect.getTiming === 'function' ? a.effect.getTiming() : null);
      var iters = timing && typeof timing.iterations === 'number' ? timing.iterations : 1;
      if (!isFinite(iters) || iters === Infinity) continue;
      try { a.cancel(); a.play(); } catch (_e1) {}
    }
    window.dispatchEvent(new CustomEvent('antielement:replay', {
      detail: { frameId: fid || null, preserveState: true }
    }));
  }

  window.addEventListener('message', function (event) {
    var data = event.data;
    if (!data || typeof data !== 'object') return;
    if (data.type === '__studio_canvas_cmd' && (data.cmd === 'replay-frame' || data.cmd === 'replay')) {
      replayFullWindowStage(data.frameId || null);
    } else if (data.type === '__studio_apply_tweaks' && data.edits && typeof data.edits === 'object') {
      var rootStyle = document.documentElement.style;
      Object.keys(data.edits).forEach(function (k) {
        var v = data.edits[k];
        if (v === null || v === undefined) return;
        var cssV = typeof v === 'number' && /radius|gap|padding|size/i.test(k) ? v + 'px' : String(v);
        rootStyle.setProperty('--tweak-' + k, cssV);
        rootStyle.setProperty('--' + k, cssV);
      });
      window.dispatchEvent(new CustomEvent('antielement:tweaks', { detail: data.edits }));
    }
  });
`;

function buildFullWindowFromParsed(
  html: string,
  frameId: string | null,
  fontBlock: string,
  parsedBundle: ParsedBundleFrames | null,
  motionOptions?: { motionContext?: AeMotionContext; vendorScripts?: Record<string, string> },
): string {
  const motionContext: AeMotionContext = motionOptions?.motionContext ?? 'playing';
  const isStaticOutput = motionContext === 'static-output';

  if (parsedBundle) {
    const target = (frameId ? parsedBundle.byFrameId.get(frameId) : undefined) ?? parsedBundle.firstEntry;
    if (target) {
      try {
        const parsed = JSON.parse(target.body) as { html?: string };
        const basePath = extractAttr(target.attrs, 'data-ae-base-path') ?? '';
        if (typeof parsed.html === 'string' && parsed.html.trim()) {
          const assetHydrated = hydrateBundleHtmlTs(parsed.html, basePath, parsedBundle.assetsMap);
          let hydrated = prepareMotionDocumentHtml(assetHydrated, {
            motionContext,
            vendorScripts: motionOptions?.vendorScripts,
            allowDeferredFragmentBridge: false,
          }).html;
          if (fontBlock) {
            const headClose = hydrated.lastIndexOf('</head>');
            hydrated =
              headClose !== -1
                ? hydrated.slice(0, headClose) + fontBlock + hydrated.slice(headClose)
                : fontBlock + hydrated;
          }
          if (!isStaticOutput) {
            const hostBridge = `<script data-ae-fullwindow-host="1">(function(){${FULL_WINDOW_INTERACTIVE_HOST_JS}})();</script>`;
            const closeBodyBundle = hydrated.lastIndexOf('</body>');
            hydrated =
              closeBodyBundle !== -1
                ? hydrated.slice(0, closeBodyBundle) + hostBridge + '\n' + hydrated.slice(closeBodyBundle)
                : hydrated + '\n' + hostBridge;
          }
          return hydrated;
        }
      } catch {
        // Fall through to inline wrapper if malformed.
      }
    }
  }

  const preparedOuter = prepareMotionDocumentHtml(html, {
    motionContext,
    vendorScripts: motionOptions?.vendorScripts,
    allowDeferredFragmentBridge: false,
  }).html;

  const safeFrameJson = JSON.stringify(frameId ?? '');
  const playmodeDispatchJs = isStaticOutput
    ? ''
    : `
    try {
      window.dispatchEvent(new CustomEvent('antielement:playmode', {
        detail: { playing: true, frameId: targetId || null, fullWindow: true }
      }));
    } catch (_e2) {}`;
  const interactiveHostJs = isStaticOutput ? '' : FULL_WINDOW_INTERACTIVE_HOST_JS;

  const fullScript = `${fontBlock}<style data-ae-fullwindow-style="1">
  html, body {
    margin: 0 !important;
    padding: 0 !important;
    width: 100% !important;
    height: 100% !important;
    background: #ffffff !important;
  }
  #ae-full-stage {
    position: fixed !important;
    inset: 0 !important;
    overflow: auto !important;
    display: flex !important;
    flex-direction: column !important;
    background: #ffffff !important;
    --ae-viewport-h: 100vh;
  }
  #ae-full-stage > [data-ae-frame] {
    width: 100% !important;
    min-height: 100% !important;
    flex: 1 0 auto !important;
    max-width: none !important;
    display: flex;
    flex-direction: column;
  }
</style>
<script data-ae-fullwindow="1">
(function () {
  if (window.__aeFullWindowInit) return;
  window.__aeFullWindowInit = true;
  var targetId = ${safeFrameJson};
  var frames = Array.prototype.slice.call(document.querySelectorAll('[data-ae-frame]'));
  var chosen = frames.find(function (el) { return el.getAttribute('data-ae-frame') === targetId; }) || frames[0] || null;
  var stage = document.createElement('div');
  stage.id = 'ae-full-stage';
  stage.setAttribute('data-ae-scroll-host', '1');

  var innerRoot = null;
  if (chosen) {
    frames.forEach(function (el) {
      if (el !== chosen && el.parentNode) el.parentNode.removeChild(el);
    });
    if (chosen.parentNode) chosen.parentNode.removeChild(chosen);
    stage.appendChild(chosen);
    if (chosen.children.length === 1) {
      innerRoot = chosen.children[0];
    }
  } else {
    Array.prototype.slice.call(document.body.childNodes).forEach(function (n) {
      if (n.nodeType === 1) {
        var t = n.tagName.toLowerCase();
        if (t === 'script' || t === 'style') return;
      }
      stage.appendChild(n);
    });
  }

  document.body.insertBefore(stage, document.body.firstChild);

  function ensureFluidRoot() {
    if (!innerRoot) return;
    var cs = window.getComputedStyle(innerRoot);
    var stageW = stage.clientWidth || window.innerWidth;
    var rectW = innerRoot.getBoundingClientRect().width;
    if (Math.abs(rectW - stageW) > 2 || cs.maxWidth !== 'none') {
      innerRoot.style.width = '100%';
      innerRoot.style.maxWidth = 'none';
    }
    var rectH = innerRoot.getBoundingClientRect().height;
    if (rectH > 0 && rectH <= 1300) {
      innerRoot.style.height = '100%';
      innerRoot.style.minHeight = '100%';
    } else {
      innerRoot.style.minHeight = '100%';
    }
  }

  function notifyFullStageReady() {
    try {
      window.dispatchEvent(new Event('resize'));
    } catch (_e) {}${playmodeDispatchJs}
  }
${interactiveHostJs}
  window.addEventListener('resize', ensureFluidRoot);
  notifyFullStageReady();
  requestAnimationFrame(function () {
    ensureFluidRoot();
    notifyFullStageReady();
  });
})();
</script>`;

  const closeBody = preparedOuter.lastIndexOf('</body>');
  if (closeBody !== -1) {
    return preparedOuter.slice(0, closeBody) + fullScript + '\n' + preparedOuter.slice(closeBody);
  }
  return preparedOuter + '\n' + fullScript;
}

/**
 * Isolates a target [data-ae-frame] so it renders natively at 100% × 100%
 * of the hosting iframe's real CSS viewport (controlled by FullWindowView for Fill vs Fit).
 */
export function buildFullWindowHtml(
  html: string,
  frameId: string | null,
  fontFaceCss?: string,
  options?: FullWindowBuildOptions,
): string {
  const fontBlock = buildInjectedFontBlock(
    fontFaceCss,
    options?.workspaceFontCss,
    options?.stylesheetUrls,
  );
  const parsedBundle = parseBundleData(html);
  return buildFullWindowFromParsed(html, frameId, fontBlock, parsedBundle, {
    motionContext: options?.motionContext,
    vendorScripts: options?.vendorScripts,
  });
}

/**
 * Batch-builds isolated full-window HTML for multiple artboards while parsing
 * ae-bundle-assets and base64-encoding shared assets only once.
 */
export function buildFullWindowHtmlBatch(
  html: string,
  frameIds: string[],
  fontFaceCss?: string,
  options?: FullWindowBuildOptions,
): Map<string, string> {
  const fontBlock = buildInjectedFontBlock(
    fontFaceCss,
    options?.workspaceFontCss,
    options?.stylesheetUrls,
  );
  const parsedBundle = parseBundleData(html);
  const results = new Map<string, string>();
  for (const frameId of frameIds) {
    results.set(
      frameId,
      buildFullWindowFromParsed(html, frameId, fontBlock, parsedBundle, {
        motionContext: options?.motionContext,
        vendorScripts: options?.vendorScripts,
      }),
    );
  }
  return results;
}

export interface ThumbnailPreviewPayload {
  html: string;
  width: number;
  height: number;
}

/**
 * Extracts and prepares the primary artboard of an Artifact for non-interactive
 * thumbnail card rendering, hiding scrollbars and isolating the first frame.
 */
export function buildThumbnailHtml(
  html: string,
  fontFaceCss?: string,
  options?: FullWindowBuildOptions,
): ThumbnailPreviewPayload {
  let width = 1440;
  let height = 900;

  const firstFrameTag = html.match(
    /<(?:section|div|main|article|script)\b([^>]*\bdata-ae-frame=["'][^"']*["'][^>]*)>/i,
  );
  if (firstFrameTag?.[1]) {
    const attrs = firstFrameTag[1];
    const rawW = Number(extractAttr(attrs, 'data-ae-width') ?? extractAttr(attrs, 'data-width'));
    const rawH = Number(extractAttr(attrs, 'data-ae-height') ?? extractAttr(attrs, 'data-height'));
    if (Number.isFinite(rawW) && rawW > 0) {
      width = Math.min(1920, Math.max(320, Math.round(rawW)));
    }
    if (Number.isFinite(rawH) && rawH > 0) {
      height = Math.min(1400, Math.max(320, Math.round(rawH)));
    } else {
      height = width <= 480 ? 844 : Math.round((width * 10) / 16);
    }
  }

  const thumbCss = `<style data-ae-thumb-style="1">
  html, body, #ae-full-stage {
    overflow: hidden !important;
    scrollbar-width: none !important;
    pointer-events: none !important;
    user-select: none !important;
  }
  ::-webkit-scrollbar {
    display: none !important;
    width: 0 !important;
    height: 0 !important;
  }
</style>`;

  const isolated = buildFullWindowHtml(html, null, fontFaceCss, {
    ...options,
    motionContext: 'static-output',
  });
  const closeBody = isolated.lastIndexOf('</body>');
  const thumbHtml =
    closeBody !== -1
      ? isolated.slice(0, closeBody) + thumbCss + '\n' + isolated.slice(closeBody)
      : isolated + '\n' + thumbCss;

  return {
    html: thumbHtml,
    width,
    height,
  };
}
