export const AE_MOTION_CONTEXTS = ['overview-edit', 'playing', 'static-output', 'standalone'] as const;
export type AeMotionContext = (typeof AE_MOTION_CONTEXTS)[number];

export const BUNDLED_VENDOR_LIB_IDS = ['motion', 'gsap', 'paper-shaders'] as const;
export const DOWNLOADABLE_VENDOR_LIB_IDS = ['three'] as const;
export const VENDOR_MOTION_LIB_IDS = [...BUNDLED_VENDOR_LIB_IDS, ...DOWNLOADABLE_VENDOR_LIB_IDS] as const;

export type BundledVendorLibId = (typeof BUNDLED_VENDOR_LIB_IDS)[number];
export type DownloadableVendorLibId = (typeof DOWNLOADABLE_VENDOR_LIB_IDS)[number];
export type VendorMotionLibId = BundledVendorLibId | DownloadableVendorLibId;
export type VendorLibTier = 'bundled' | 'downloadable';

export const AE_CANVAS_BRIDGE_SCRIPT_ID = 'ae-canvas' as const;
export const AE_CANVAS_BRIDGE_FILENAME = 'ae-canvas.js' as const;
export type VendorScriptEndpointId = VendorMotionLibId | typeof AE_CANVAS_BRIDGE_SCRIPT_ID;

export interface VendorLibCatalogEntry {
  id: VendorMotionLibId;
  name: string;
  tier: VendorLibTier;
  version: string;
  globalName: string;
  fileName: string;
  license: string;
  licenseUrl: string;
  licenseNote?: string;
  approxBytes: number;
  downloadUrls?: readonly string[];
  sha256?: string;
  description: string;
}

export interface VendorLibStatus {
  id: VendorMotionLibId;
  name?: string;
  tier: VendorLibTier;
  version: string;
  globalName?: string;
  installed: boolean;
  approxBytes: number;
  license: string;
  sha256?: string;
}

export const VENDOR_LIB_CATALOG: Readonly<Record<VendorMotionLibId, VendorLibCatalogEntry>> = {
  motion: {
    id: 'motion',
    name: 'Motion',
    tier: 'bundled',
    version: '15.0.3',
    globalName: 'Motion',
    fileName: 'motion.js',
    license: 'MIT',
    licenseUrl: 'https://github.com/motiondivision/motion/blob/main/LICENSE.md',
    approxBytes: 118_000,
    description: 'Motion vanilla JS animations, spring physics, and FLIP layout transitions (window.Motion).',
  },
  gsap: {
    id: 'gsap',
    name: 'GSAP Core',
    tier: 'bundled',
    version: '3.15.1',
    globalName: 'gsap',
    fileName: 'gsap.js',
    license: 'GSAP Standard No-Charge License',
    licenseUrl: 'https://gsap.com/standard-license/',
    licenseNote: 'Pre-release gate: verify GSAP Standard No-Charge License competitive-tool terms before public distribution.',
    approxBytes: 72_000,
    description: 'GSAP Core timeline and complex choreography engine (window.gsap).',
  },
  'paper-shaders': {
    id: 'paper-shaders',
    name: 'Paper Shaders',
    tier: 'bundled',
    version: '0.0.84',
    globalName: 'PaperShaders',
    fileName: 'paper-shaders.js',
    license: 'Apache-2.0',
    licenseUrl: 'https://www.apache.org/licenses/LICENSE-2.0',
    approxBytes: 145_000,
    description: '@paper-design/shaders vanilla WebGL dynamic material & shader mounts (window.PaperShaders).',
  },
  three: {
    id: 'three',
    name: 'Three.js',
    tier: 'downloadable',
    version: '0.160.0',
    globalName: 'THREE',
    fileName: 'three.js',
    license: 'MIT',
    licenseUrl: 'https://github.com/mrdoob/three.js/blob/r160/LICENSE',
    approxBytes: 669_884,
    downloadUrls: [
      'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.min.js',
      'https://unpkg.com/three@0.160.0/build/three.min.js',
      'https://cdnjs.cloudflare.com/ajax/libs/three.js/0.160.0/three.min.js',
    ],
    sha256: '170c6789f43217c96b3170f4b42fafe135de7f7cd48497a4218f9757ee1d49fa',
    description: 'Three.js 3D WebGL renderer and scene graph (window.THREE), click-to-download cached on demand.',
  },
};

const VALID_VENDOR_LIB_SET = new Set<string>(VENDOR_MOTION_LIB_IDS);

export function isVendorMotionLibId(value: string): value is VendorMotionLibId {
  return VALID_VENDOR_LIB_SET.has(value);
}

function stripHtmlCommentsOutsideScripts(html: string): string {
  if (!html || !html.includes('<!--')) return html;
  const scripts: string[] = [];
  const masked = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, (b) => `__AE_S_${scripts.push(b) - 1}__`);
  return masked.replace(/<!--[\s\S]*?-->/g, '').replace(/__AE_S_(\d+)__/g, (_m, i) => scripts[Number(i)] ?? '');
}

export function extractDeclaredMotionLibs(html: string): VendorMotionLibId[] {
  if (!html) return [];
  const cleaned = stripHtmlCommentsOutsideScripts(html);
  const found: VendorMotionLibId[] = [];
  const seen = new Set<VendorMotionLibId>();
  const scriptTagRe = /<script\b([^>]*)>/gi;
  let match: RegExpExecArray | null;
  while ((match = scriptTagRe.exec(cleaned)) !== null) {
    const libMatch = (match[1] ?? '').match(/\bdata-ae-lib\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i);
    if (!libMatch) continue;
    const rawId = (libMatch[1] ?? libMatch[2] ?? libMatch[3] ?? '').trim().toLowerCase();
    if (isVendorMotionLibId(rawId) && !seen.has(rawId)) {
      seen.add(rawId);
      found.push(rawId);
    }
  }
  return found;
}

export function needsAeCanvasBridge(html: string): boolean {
  if (!html) return false;
  const cleaned = stripHtmlCommentsOutsideScripts(html);
  return (
    /\baeCanvas\b/.test(cleaned) ||
    /\bdata-ae-(?:canvas-bridge|enter|reveal)\b/i.test(cleaned) ||
    /<script\b[^>]*\bdata-ae-lib\b/i.test(cleaned)
  );
}

export function buildAeCanvasBridgeScript(): string {
  return `(function () {
  if (typeof window === 'undefined' || (window.aeCanvas && window.aeCanvas.__aeBridgeVersion === 1)) return;
  var VALID_CONTEXTS = { 'overview-edit': 1, 'playing': 1, 'static-output': 1, 'standalone': 1 };
  var pendingTasks = Object.create(null), pendingCount = 0, nextTaskSeq = 1;
  var readyListeners = [], readyCheckScheduled = false;

  (function ensureStaticStyle() {
    if (typeof document === 'undefined' || !document.createElement) return;
    var root = document.head || document.documentElement;
    if (!root || (root.querySelector && root.querySelector('style[data-ae-canvas-bridge-style="1"]'))) return;
    var st = document.createElement('style');
    st.setAttribute('data-ae-canvas-bridge-style', '1');
    st.textContent = 'html[data-ae-context="static-output"] [data-ae-enter],html[data-ae-context="static-output"] [data-ae-reveal]{opacity:1 !important;visibility:visible !important;transform:none !important;animation:none !important;transition:none !important;}';
    root.appendChild(st);
  })();

  function closestOf(el, sel) { return el && typeof el.closest === 'function' ? el.closest(sel) : null; }
  function resolveEl(ref) {
    if (!ref || typeof document === 'undefined') return null;
    if (typeof ref === 'string') {
      var safe = ref.replace(/"/g, '\\\\"');
      return (document.querySelector && document.querySelector('[data-ae-frame="' + safe + '"]')) ||
        (document.getElementById && document.getElementById(ref)) ||
        (document.querySelector && document.querySelector(ref));
    }
    return typeof ref === 'object' && ref.nodeType === 1 ? ref : null;
  }

  function getContext(el) {
    if (window.__AE_STATIC_OUTPUT__ === true) return 'static-output';
    var docEl = typeof document !== 'undefined' ? document.documentElement : null;
    var docCtx = docEl && docEl.getAttribute ? docEl.getAttribute('data-ae-context') : null;
    if (docCtx === 'static-output') return 'static-output';
    var target = resolveEl(el);
    var fb = closestOf(target, '.ae-frame-body');
    if (fb && fb.getAttribute) {
      var fbCtx = fb.getAttribute('data-ae-frame-context');
      if (fbCtx && VALID_CONTEXTS[fbCtx]) return fbCtx;
      if (fb.getAttribute('data-playing') === '1') return 'playing';
    }
    if (docCtx && VALID_CONTEXTS[docCtx]) {
      if (docCtx === 'overview-edit' && !target && typeof document !== 'undefined' && document.getElementById && document.getElementById('ae-full-stage')) return 'playing';
      return docCtx;
    }
    if (typeof document !== 'undefined') {
      if (document.getElementById && document.getElementById('ae-full-stage')) return 'playing';
      if (document.getElementById && document.getElementById('ae-canvas-stage')) {
        return !target && document.querySelector && document.querySelector('.ae-frame-body[data-playing="1"]') ? 'playing' : 'overview-edit';
      }
    }
    return 'standalone';
  }

  function isStaticOutput(el) { return getContext(el) === 'static-output'; }
  function prefersReducedMotion() {
    if (typeof window.matchMedia !== 'function') return false;
    var mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    return Boolean(mq && mq.matches);
  }

  function getScrollHost(el) {
    if (typeof document === 'undefined') return window;
    var target = resolveEl(el);
    var direct = closestOf(target, '[data-ae-scroll-host="1"]');
    if (direct) return direct;
    if (!target && document.querySelector) {
      var active = (document.getElementById && document.getElementById('ae-full-stage')) ||
        document.querySelector('.ae-frame-body[data-playing="1"][data-ae-scroll-host="1"]') ||
        document.querySelector('[data-ae-scroll-host="1"]');
      if (active) return active;
    }
    var full = document.getElementById && document.getElementById('ae-full-stage');
    if (full) return full;
    return closestOf(target, '.ae-frame-body[data-playing="1"]') || window;
  }

  function offsetTopRel(target, stopHost) {
    var top = 0, node = target, guard = 0;
    var hostEl = stopHost && stopHost !== window && stopHost.nodeType === 1 ? stopHost : null;
    while (node && node.nodeType === 1 && node !== hostEl && (typeof document === 'undefined' || (node !== document.body && node !== document.documentElement)) && guard++ < 64) {
      top += node.offsetTop || 0;
      var next = node.offsetParent;
      if (hostEl && next && hostEl !== next && typeof hostEl.contains === 'function' && !hostEl.contains(next)) {
        top -= offsetTopRel(hostEl, next);
        break;
      }
      node = next;
    }
    return top;
  }

  function clamp01(v) { return !isFinite(v) || v <= 0 ? 0 : v >= 1 ? 1 : v; }

  function observeScrollProgress(el, cb) {
    var target = resolveEl(el);
    if (!target || typeof cb !== 'function') return function () {};
    var disposed = false;
    function measure() {
      if (disposed) return;
      var host = getScrollHost(target);
      var docEl = typeof document !== 'undefined' ? document.documentElement : null;
      var st = host === window ? (window.pageYOffset || window.scrollY || (docEl && docEl.scrollTop) || 0) : (host.scrollTop || 0);
      var vh = host === window ? (window.innerHeight || (docEl && docEl.clientHeight) || 900) : (host.clientHeight || 900);
      var et = offsetTopRel(target, host), eh = target.offsetHeight || 0, span = eh - vh;
      var stickyP = span > 0 ? clamp01((st - et) / span) : clamp01((st - et) / Math.max(1, vh));
      var enterP = clamp01((st + vh - et) / Math.max(1, vh + eh));
      cb({ progress: span > 0 ? stickyP : enterP, stickyProgress: stickyP, enterProgress: enterP, scrollTop: st, viewportHeight: vh, elementTop: et, elementHeight: eh, inView: st + vh > et && st < et + Math.max(1, eh), host: host });
    }
    if (typeof window.addEventListener === 'function') {
      window.addEventListener('scroll', measure, { passive: true });
      window.addEventListener('resize', measure);
      window.addEventListener('antielement:playmode', measure);
      window.addEventListener('antielement:replay', measure);
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('scroll', measure, { capture: true, passive: true });
    }
    measure();
    var raf = typeof window.requestAnimationFrame === 'function' ? window.requestAnimationFrame(measure) : 0;
    return function () {
      disposed = true;
      if (raf && typeof window.cancelAnimationFrame === 'function') window.cancelAnimationFrame(raf);
      if (typeof window.removeEventListener === 'function') {
        window.removeEventListener('scroll', measure);
        window.removeEventListener('resize', measure);
        window.removeEventListener('antielement:playmode', measure);
        window.removeEventListener('antielement:replay', measure);
      }
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') document.removeEventListener('scroll', measure, true);
    };
  }

  function onEntranceReady(frameOrEl, cb) {
    var fn = typeof frameOrEl === 'function' ? frameOrEl : cb;
    var target = typeof frameOrEl === 'function' ? null : resolveEl(frameOrEl);
    if (typeof fn !== 'function' || isStaticOutput(target)) return function () {};
    var fired = false, obs = null;
    function fire() { if (!fired) { fired = true; if (obs) { obs.disconnect(); obs = null; } fn(); } }
    var fb = closestOf(target, '.ae-frame-body');
    if (fb && fb.getAttribute && fb.getAttribute('data-loaded') === '0' && typeof MutationObserver === 'function') {
      obs = new MutationObserver(function () { if (fb.getAttribute('data-loaded') !== '0') fire(); });
      obs.observe(fb, { attributes: true, attributeFilter: ['data-loaded'] });
      return function () { fired = true; if (obs) { obs.disconnect(); obs = null; } };
    }
    if (typeof document !== 'undefined' && document.readyState === 'loading' && typeof document.addEventListener === 'function') {
      var onDom = function () { document.removeEventListener('DOMContentLoaded', onDom); fire(); };
      document.addEventListener('DOMContentLoaded', onDom);
      return function () { fired = true; document.removeEventListener('DOMContentLoaded', onDom); };
    }
    fire();
    return function () { fired = true; };
  }

  function onReplay(frameOrEl, cb) {
    var fn = typeof frameOrEl === 'function' ? frameOrEl : cb;
    var target = typeof frameOrEl === 'function' ? null : resolveEl(frameOrEl);
    if (typeof fn !== 'function') return function () {};
    var frameEl = closestOf(target, '[data-ae-frame]') || (target && target.getAttribute && target.getAttribute('data-ae-frame') ? target : null);
    var fb = closestOf(target, '.ae-frame-body');
    var scopedId = frameEl && frameEl.getAttribute ? frameEl.getAttribute('data-ae-frame') : null;
    if (frameEl && frameEl.setAttribute) frameEl.setAttribute('data-ae-replay-managed', '1');
    if (fb && fb.setAttribute) fb.setAttribute('data-ae-replay-managed', '1');
    if (!frameEl && !fb && typeof document !== 'undefined' && document.documentElement && document.documentElement.setAttribute) {
      document.documentElement.setAttribute('data-ae-replay-managed', '1');
    }
    function handler(ev) {
      var d = (ev && ev.detail) || {};
      if (d.frameId && scopedId && d.frameId !== scopedId) return;
      fn({ frameId: d.frameId || scopedId || null, preserveState: d.preserveState !== false });
    }
    if (typeof window.addEventListener === 'function') window.addEventListener('antielement:replay', handler);
    return function () { if (typeof window.removeEventListener === 'function') window.removeEventListener('antielement:replay', handler); };
  }

  function replayCss(root, selector) {
    var sel = selector || '[data-ae-enter]';
    var scope = resolveEl(root) || (typeof document !== 'undefined' ? document : null);
    if (!scope || typeof scope.querySelectorAll !== 'function') return 0;
    var list = Array.prototype.slice.call(scope.querySelectorAll(sel));
    if (scope.matches && scope.matches(sel)) list.unshift(scope);
    var saved = [];
    for (var i = 0; i < list.length; i++) {
      var el = list[i];
      if (!el || !el.style) continue;
      var cur = el.style.animation || '';
      var prev = cur === 'none' ? (el.__aeOrigInlineAnim || '') : cur;
      el.__aeOrigInlineAnim = prev;
      saved.push({ el: el, prev: prev });
      el.style.animation = 'none';
    }
    for (var j = 0; j < saved.length; j++) void saved[j].el.offsetWidth;
    for (var k = 0; k < saved.length; k++) saved[k].el.style.animation = saved[k].prev;
    return saved.length;
  }

  function notifyStaticReady() {
    window.__aeStaticReady = true;
    var copy = readyListeners.splice(0, readyListeners.length);
    for (var i = 0; i < copy.length; i++) copy[i]({ ready: true, timedOut: false, pendingCount: 0 });
    if (typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent('antielement:static-ready', { detail: { pendingCount: 0 } }));
    }
  }

  function scheduleStaticReadyCheck() {
    if (pendingCount > 0) { window.__aeStaticReady = false; return; }
    if (readyCheckScheduled) return;
    readyCheckScheduled = true;
    Promise.resolve().then(function () {
      readyCheckScheduled = false;
      if (pendingCount > 0) return;
      if (typeof document !== 'undefined' && document.readyState === 'loading' && typeof document.addEventListener === 'function') {
        document.addEventListener('DOMContentLoaded', function onL() { document.removeEventListener('DOMContentLoaded', onL); scheduleStaticReadyCheck(); });
        return;
      }
      var fontsP = typeof document !== 'undefined' && document.fonts && document.fonts.ready && typeof document.fonts.ready.then === 'function'
        ? Promise.race([document.fonts.ready.catch(function () {}), new Promise(function (r) { setTimeout(r, 300); })])
        : Promise.resolve();
      fontsP.then(function () { if (pendingCount === 0) notifyStaticReady(); });
    });
  }

  function registerPendingTask(label) {
    var id = String(nextTaskSeq++) + (label ? ':' + label : ''), done = false;
    pendingTasks[id] = true;
    pendingCount++;
    window.__aeStaticReady = false;
    return function () {
      if (done) return;
      done = true;
      if (pendingTasks[id]) { delete pendingTasks[id]; pendingCount = Math.max(0, pendingCount - 1); }
      if (pendingCount === 0) scheduleStaticReadyCheck();
    };
  }

  function readyAfter(promise, label) {
    if (!promise || typeof promise.then !== 'function') return Promise.resolve(promise);
    var done = registerPendingTask(label);
    promise.then(function () { done(); }, function () { done(); });
    return promise;
  }

  function waitStaticReady(options) {
    var ms = options && typeof options.timeoutMs === 'number' && options.timeoutMs >= 0 ? options.timeoutMs : 1200;
    if (pendingCount === 0 && window.__aeStaticReady === true) return Promise.resolve({ ready: true, timedOut: false, pendingCount: 0 });
    scheduleStaticReadyCheck();
    return new Promise(function (resolve) {
      var fin = false;
      var timer = setTimeout(function () {
        if (fin) return;
        fin = true;
        var idx = readyListeners.indexOf(onR);
        if (idx !== -1) readyListeners.splice(idx, 1);
        resolve({ ready: false, timedOut: true, pendingCount: pendingCount });
      }, ms);
      function onR(res) { if (!fin) { fin = true; clearTimeout(timer); resolve(res); } }
      readyListeners.push(onR);
    });
  }

  function onActiveChange(frameOrEl, cb) {
    var fn = typeof frameOrEl === 'function' ? frameOrEl : cb;
    var target = typeof frameOrEl === 'function' ? null : resolveEl(frameOrEl);
    if (typeof fn !== 'function') return function () {};
    var docEl = typeof document !== 'undefined' ? document.documentElement : null;
    var fb = closestOf(target, '.ae-frame-body'), last = null, obs = [];
    function emit(force) {
      var ctx = getContext(target);
      var hidden = Boolean(typeof document !== 'undefined' && document.hidden);
      var panning = Boolean(docEl && docEl.getAttribute && (docEl.getAttribute('data-ae-panning') === '1' || docEl.getAttribute('data-ae-canvas-interacting') === '1'));
      var inView = !(fb && fb.getAttribute && fb.getAttribute('data-ae-in-viewport') === '0');
      var active = ctx !== 'static-output' && !hidden && inView && !(panning && ctx === 'overview-edit');
      if (force || active !== last) { last = active; fn(active, { context: ctx, inViewport: inView, panning: panning, hidden: hidden }); }
    }
    var onEvt = function () { emit(false); };
    if (typeof MutationObserver === 'function') {
      if (docEl) { var o1 = new MutationObserver(onEvt); o1.observe(docEl, { attributes: true, attributeFilter: ['data-ae-context', 'data-ae-panning', 'data-ae-canvas-interacting'] }); obs.push(o1); }
      if (fb) { var o2 = new MutationObserver(onEvt); o2.observe(fb, { attributes: true, attributeFilter: ['data-ae-in-viewport', 'data-playing', 'data-ae-frame-context'] }); obs.push(o2); }
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') document.addEventListener('visibilitychange', onEvt);
    if (typeof window.addEventListener === 'function') {
      window.addEventListener('antielement:playmode', onEvt);
      window.addEventListener('antielement:activechange', onEvt);
    }
    emit(true);
    return function () {
      for (var i = 0; i < obs.length; i++) obs[i].disconnect();
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') document.removeEventListener('visibilitychange', onEvt);
      if (typeof window.removeEventListener === 'function') {
        window.removeEventListener('antielement:playmode', onEvt);
        window.removeEventListener('antielement:activechange', onEvt);
      }
    };
  }

  scheduleStaticReadyCheck();
  window.__aeWaitStaticReady = waitStaticReady;
  window.aeCanvas = {
    __aeBridgeVersion: 1,
    getContext: getContext,
    isStaticOutput: isStaticOutput,
    prefersReducedMotion: prefersReducedMotion,
    getScrollHost: getScrollHost,
    observeScrollProgress: observeScrollProgress,
    onEntranceReady: onEntranceReady,
    onReplay: onReplay,
    replayCss: replayCss,
    registerPendingTask: registerPendingTask,
    readyAfter: readyAfter,
    onActiveChange: onActiveChange
  };
})();`;
}
