import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
  VENDOR_LIB_CATALOG,
  buildAeCanvasBridgeScript,
  extractDeclaredMotionLibs,
  needsAeCanvasBridge,
} from './index.js';

interface MockElement {
  nodeType: 1;
  tagName: string;
  id: string;
  attrs: Record<string, string>;
  style: Record<string, string>;
  parentElement: MockElement | null;
  offsetParent: MockElement | null;
  offsetTop: number;
  offsetHeight: number;
  scrollTop: number;
  clientHeight: number;
  offsetWidthReads: number;
  readonly offsetWidth: number;
  children: MockElement[];
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  hasAttribute: (k: string) => boolean;
  removeAttribute: (k: string) => void;
  appendChild: (child: MockElement) => MockElement;
  contains: (other: MockElement | null) => boolean;
  matches: (sel: string) => boolean;
  closest: (sel: string) => MockElement | null;
  querySelector: (sel: string) => MockElement | null;
  querySelectorAll: (sel: string) => MockElement[];
}

function matchesSimpleSelector(el: MockElement, selector: string): boolean {
  const trimmed = selector.trim();
  if (trimmed.startsWith('#')) {
    return el.id === trimmed.slice(1);
  }
  if (trimmed === '.ae-frame-body') {
    return (el.attrs.class ?? '').split(/\s+/).includes('ae-frame-body');
  }
  if (trimmed === '.ae-frame-body[data-playing="1"]') {
    return (
      (el.attrs.class ?? '').split(/\s+/).includes('ae-frame-body') &&
      el.attrs['data-playing'] === '1'
    );
  }
  if (trimmed === '.ae-frame-body[data-playing="1"][data-ae-scroll-host="1"]') {
    return (
      (el.attrs.class ?? '').split(/\s+/).includes('ae-frame-body') &&
      el.attrs['data-playing'] === '1' &&
      el.attrs['data-ae-scroll-host'] === '1'
    );
  }
  const attrEq = trimmed.match(/^\[([a-zA-Z0-9_-]+)="([^"]*)"\]$/);
  if (attrEq) {
    return el.attrs[attrEq[1]!] === attrEq[2];
  }
  const attrHas = trimmed.match(/^\[([a-zA-Z0-9_-]+)\]$/);
  if (attrHas) {
    return Object.prototype.hasOwnProperty.call(el.attrs, attrHas[1]!);
  }
  const tagAttr = trimmed.match(/^([a-zA-Z0-9]+)\[([a-zA-Z0-9_-]+)="([^"]*)"\]$/);
  if (tagAttr) {
    return (
      el.tagName.toLowerCase() === tagAttr[1]!.toLowerCase() &&
      el.attrs[tagAttr[2]!] === tagAttr[3]
    );
  }
  return el.tagName.toLowerCase() === trimmed.toLowerCase();
}

function createMockDom(options?: { reducedMotion?: boolean; staticFlag?: boolean }) {
  const mutationObservers: Array<{
    target: MockElement;
    filter?: string[];
    cb: () => void;
  }> = [];

  function makeEl(tagName: string, attrs: Record<string, string> = {}): MockElement {
    let widthReads = 0;
    const el: MockElement = {
      nodeType: 1,
      tagName: tagName.toUpperCase(),
      id: attrs.id ?? '',
      attrs: { ...attrs },
      style: {},
      parentElement: null,
      offsetParent: null,
      offsetTop: 0,
      offsetHeight: 0,
      scrollTop: 0,
      clientHeight: 900,
      get offsetWidthReads() {
        return widthReads;
      },
      set offsetWidthReads(v: number) {
        widthReads = v;
      },
      get offsetWidth() {
        widthReads += 1;
        return 320;
      },
      children: [],
      setAttribute(k, v) {
        el.attrs[k] = String(v);
        if (k === 'id') {
          el.id = String(v);
        }
        for (const obs of mutationObservers) {
          if (obs.target === el && (!obs.filter || obs.filter.includes(k))) {
            obs.cb();
          }
        }
      },
      getAttribute(k) {
        return Object.prototype.hasOwnProperty.call(el.attrs, k) ? el.attrs[k]! : null;
      },
      hasAttribute(k) {
        return Object.prototype.hasOwnProperty.call(el.attrs, k);
      },
      removeAttribute(k) {
        delete el.attrs[k];
        for (const obs of mutationObservers) {
          if (obs.target === el && (!obs.filter || obs.filter.includes(k))) {
            obs.cb();
          }
        }
      },
      appendChild(child) {
        child.parentElement = el;
        if (!child.offsetParent) {
          child.offsetParent = el;
        }
        el.children.push(child);
        return child;
      },
      contains(other) {
        let cur = other;
        while (cur) {
          if (cur === el) {
            return true;
          }
          cur = cur.parentElement;
        }
        return false;
      },
      matches(sel) {
        return matchesSimpleSelector(el, sel);
      },
      closest(sel) {
        let cur: MockElement | null = el;
        while (cur) {
          if (matchesSimpleSelector(cur, sel)) {
            return cur;
          }
          cur = cur.parentElement;
        }
        return null;
      },
      querySelector(sel) {
        return el.querySelectorAll(sel)[0] ?? null;
      },
      querySelectorAll(sel) {
        const out: MockElement[] = [];
        function walk(node: MockElement) {
          for (const child of node.children) {
            if (matchesSimpleSelector(child, sel)) {
              out.push(child);
            }
            walk(child);
          }
        }
        walk(el);
        return out;
      },
    };
    return el;
  }

  const docEl = makeEl('html');
  const head = makeEl('head');
  const body = makeEl('body');
  docEl.appendChild(head);
  docEl.appendChild(body);

  const winListeners = new Map<string, Set<(ev: unknown) => void>>();
  const docListeners = new Map<string, Set<(ev: unknown) => void>>();

  class MockCustomEvent {
    type: string;
    detail: unknown;
    constructor(type: string, init?: { detail?: unknown }) {
      this.type = type;
      this.detail = init?.detail;
    }
  }

  class MockMutationObserver {
    private cb: () => void;
    private record: { target: MockElement; filter?: string[]; cb: () => void } | null = null;
    constructor(cb: () => void) {
      this.cb = cb;
    }
    observe(target: MockElement, opts?: { attributeFilter?: string[] }) {
      this.record = { target, filter: opts?.attributeFilter, cb: this.cb };
      mutationObservers.push(this.record);
    }
    disconnect() {
      if (this.record) {
        const idx = mutationObservers.indexOf(this.record);
        if (idx !== -1) {
          mutationObservers.splice(idx, 1);
        }
        this.record = null;
      }
    }
  }

  const documentObj = {
    documentElement: docEl,
    head,
    body,
    readyState: 'complete',
    hidden: false,
    fonts: { ready: Promise.resolve() },
    createElement: (tag: string) => makeEl(tag),
    getElementById: (id: string) => docEl.querySelector(`#${id}`),
    querySelector: (sel: string) => docEl.querySelector(sel),
    querySelectorAll: (sel: string) => docEl.querySelectorAll(sel),
    addEventListener(type: string, fn: (ev: unknown) => void) {
      if (!docListeners.has(type)) {
        docListeners.set(type, new Set());
      }
      docListeners.get(type)!.add(fn);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev: { type: string }) {
      for (const fn of Array.from(docListeners.get(ev.type) ?? [])) {
        fn(ev);
      }
    },
  };

  const windowObj: Record<string, unknown> = {
    __AE_STATIC_OUTPUT__: options?.staticFlag === true ? true : undefined,
    innerHeight: 900,
    scrollY: 0,
    pageYOffset: 0,
    document: documentObj,
    CustomEvent: MockCustomEvent,
    MutationObserver: MockMutationObserver,
    Promise,
    setTimeout,
    clearTimeout,
    matchMedia: () => ({ matches: Boolean(options?.reducedMotion) }),
    addEventListener(type: string, fn: (ev: unknown) => void) {
      if (!winListeners.has(type)) {
        winListeners.set(type, new Set());
      }
      winListeners.get(type)!.add(fn);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      winListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev: { type: string; detail?: unknown }) {
      for (const fn of Array.from(winListeners.get(ev.type) ?? [])) {
        fn(ev);
      }
    },
  };
  windowObj.window = windowObj;
  windowObj.globalThis = windowObj;

  vm.runInNewContext(buildAeCanvasBridgeScript(), windowObj);

  return {
    windowObj: windowObj as Record<string, any>,
    documentObj,
    docEl,
    head,
    body,
    makeEl,
    MockCustomEvent,
  };
}

describe('motionBridge catalog, HTML scanners, and aeCanvas runtime', () => {
  it('exposes accurate vendor library catalog metadata, licenses, and pinned Three.js SHA-256', () => {
    expect(VENDOR_LIB_CATALOG.motion.tier).toBe('bundled');
    expect(VENDOR_LIB_CATALOG.motion.license).toBe('MIT');

    expect(VENDOR_LIB_CATALOG.gsap.tier).toBe('bundled');
    expect(VENDOR_LIB_CATALOG.gsap.license).toBe('GSAP Standard No-Charge License');

    expect(VENDOR_LIB_CATALOG['paper-shaders'].tier).toBe('bundled');
    expect(VENDOR_LIB_CATALOG['paper-shaders'].license).toBe('Apache-2.0');

    expect(VENDOR_LIB_CATALOG.three.tier).toBe('downloadable');
    expect(VENDOR_LIB_CATALOG.three.license).toBe('MIT');
    expect(VENDOR_LIB_CATALOG.three.version).toBe('0.160.0');
    expect(VENDOR_LIB_CATALOG.three.approxBytes).toBeGreaterThan(500_000);
    expect(VENDOR_LIB_CATALOG.three.downloadUrls?.length).toBeGreaterThanOrEqual(2);
    expect(VENDOR_LIB_CATALOG.three.sha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it('extracts declared motion libs in order, deduplicated, ignoring HTML comments and unknown libs', () => {
    const html = `
      <!doctype html>
      <html>
        <head>
          <!-- <script data-ae-lib="three"></script> -->
          <script data-ae-lib="gsap"></script>
          <script src="./_vendor/motion.js" DATA-AE-LIB='motion' defer></script>
          <script data-ae-lib="unknown-lib"></script>
          <script data-ae-lib="gsap"></script>
          <script data-ae-lib=paper-shaders></script>
        </head>
      </html>
    `;
    expect(extractDeclaredMotionLibs(html)).toEqual(['gsap', 'motion', 'paper-shaders']);
    expect(extractDeclaredMotionLibs('<html><body>Static</body></html>')).toEqual([]);
  });

  it('detects needsAeCanvasBridge independently from third-party motion libraries', () => {
    expect(needsAeCanvasBridge('<html><body><!-- aeCanvas --><h1>Poster</h1></body></html>')).toBe(
      false,
    );
    expect(
      needsAeCanvasBridge('<html><body><div data-ae-enter class="card">Hi</div></body></html>'),
    ).toBe(true);
    expect(
      needsAeCanvasBridge('<html><body><section data-ae-reveal="1"></section></body></html>'),
    ).toBe(true);
    expect(
      needsAeCanvasBridge('<script>window.aeCanvas?.onReplay(() => {});</script>'),
    ).toBe(true);
    expect(
      needsAeCanvasBridge('<script data-ae-canvas-bridge="1" src="./_vendor/ae-canvas.js"></script>'),
    ).toBe(true);
    expect(needsAeCanvasBridge('<script data-ae-lib="motion"></script>')).toBe(true);
  });

  it('resolves all 4 contexts, static style injection, scroll host, and scale-immune offsetTop scroll progress', () => {
    const { windowObj, documentObj, docEl, head, body, makeEl } = createMockDom({
      reducedMotion: true,
    });
    const aeCanvas = windowObj.aeCanvas;

    expect(head.querySelector('style[data-ae-canvas-bridge-style="1"]')).not.toBeNull();
    expect(aeCanvas.prefersReducedMotion()).toBe(true);
    expect(aeCanvas.getContext()).toBe('standalone');
    expect(aeCanvas.isStaticOutput()).toBe(false);

    const stage = makeEl('div', { id: 'ae-canvas-stage' });
    const col = makeEl('div', { class: 'ae-frame-col' });
    const header = makeEl('div', { class: 'ae-frame-header' });
    header.offsetHeight = 64;
    const frameBody = makeEl('div', {
      class: 'ae-frame-body',
      'data-ae-in-viewport': '1',
    });
    // Non-positioned frameBody whose offsetTop inside col is 82px (header + margin)
    frameBody.offsetTop = 82;
    frameBody.offsetParent = col;
    frameBody.clientHeight = 900;

    const frame = makeEl('section', { 'data-ae-frame': 'hero' });
    frame.offsetTop = 82;
    frame.offsetParent = col;

    const stickySection = makeEl('div', { id: 'showcase' });
    // Inside frame, showcase starts 300px down -> 382px relative to col, 300px relative to frameBody!
    stickySection.offsetTop = 300;
    stickySection.offsetParent = frame;
    stickySection.offsetHeight = 2700; // stickySpan = 2700 - 900 = 1800

    body.appendChild(stage);
    stage.appendChild(col);
    col.appendChild(header);
    col.appendChild(frameBody);
    frameBody.appendChild(frame);
    frame.appendChild(stickySection);

    expect(aeCanvas.getContext(frame)).toBe('overview-edit');

    // Enter Play mode on frameBody with scroll host
    frameBody.setAttribute('data-playing', '1');
    frameBody.setAttribute('data-ae-scroll-host', '1');
    expect(aeCanvas.getContext(frame)).toBe('playing');
    expect(aeCanvas.getScrollHost(stickySection)).toBe(frameBody);

    const snapshots: Array<{ progress: number; elementTop: number; scrollTop: number }> = [];
    const unsub = aeCanvas.observeScrollProgress(stickySection, (info: any) => {
      snapshots.push({
        progress: info.progress,
        elementTop: info.elementTop,
        scrollTop: info.scrollTop,
      });
    });

    expect(snapshots[0]).toEqual({ progress: 0, elementTop: 300, scrollTop: 0 });

    // Scroll halfway through the 1800px sticky span (300 + 900 = 1200)
    frameBody.scrollTop = 1200;
    documentObj.dispatchEvent({ type: 'scroll' });
    expect(snapshots.at(-1)?.elementTop).toBe(300);
    expect(snapshots.at(-1)?.progress).toBeCloseTo(0.5, 5);

    unsub();

    // Static output overrides everything
    docEl.setAttribute('data-ae-context', 'static-output');
    expect(aeCanvas.getContext(frame)).toBe('static-output');
    expect(aeCanvas.isStaticOutput(frame)).toBe(true);
  });

  it('handles scoped onReplay, reflow-restarted replayCss, onEntranceReady, and onActiveChange', () => {
    const { windowObj, body, docEl, makeEl, MockCustomEvent } = createMockDom();
    const aeCanvas = windowObj.aeCanvas;

    const fbA = makeEl('div', {
      class: 'ae-frame-body',
      'data-loaded': '0',
      'data-ae-in-viewport': '1',
    });
    const frameA = makeEl('section', { 'data-ae-frame': 'frame-a' });
    const card1 = makeEl('div', { 'data-ae-enter': '1' });
    const card2 = makeEl('div', { 'data-ae-enter': '1' });
    card2.style.animation = 'fadeIn 300ms ease both';
    frameA.appendChild(card1);
    frameA.appendChild(card2);
    fbA.appendChild(frameA);

    const fbB = makeEl('div', { class: 'ae-frame-body' });
    const frameB = makeEl('section', { 'data-ae-frame': 'frame-b' });
    fbB.appendChild(frameB);
    body.appendChild(fbA);
    body.appendChild(fbB);

    docEl.setAttribute('data-ae-context', 'overview-edit');

    // onEntranceReady waits until data-loaded flips from "0" to "1"
    let entranceFired = 0;
    aeCanvas.onEntranceReady(frameA, () => {
      entranceFired += 1;
    });
    expect(entranceFired).toBe(0);
    fbA.setAttribute('data-loaded', '1');
    expect(entranceFired).toBe(1);

    // onReplay stamps data-ae-replay-managed="1" and scopes events by frameId
    const replayedA: Array<{ frameId: string | null; preserveState: boolean }> = [];
    const replayedB: Array<{ frameId: string | null; preserveState: boolean }> = [];
    aeCanvas.onReplay(frameA, (detail: any) => replayedA.push(detail));
    aeCanvas.onReplay(frameB, (detail: any) => replayedB.push(detail));

    expect(frameA.getAttribute('data-ae-replay-managed')).toBe('1');
    expect(fbA.getAttribute('data-ae-replay-managed')).toBe('1');

    windowObj.dispatchEvent(
      new MockCustomEvent('antielement:replay', {
        detail: { frameId: 'frame-a', preserveState: true },
      }),
    );
    expect(replayedA).toEqual([{ frameId: 'frame-a', preserveState: true }]);
    expect(replayedB).toEqual([]);

    // replayCss forces reflow and restores original inline animation without sticking "none"
    const count = aeCanvas.replayCss(frameA);
    expect(count).toBe(2);
    expect(card1.offsetWidthReads).toBeGreaterThanOrEqual(1);
    expect(card2.offsetWidthReads).toBeGreaterThanOrEqual(1);
    expect(card1.style.animation).toBe('');
    expect(card2.style.animation).toBe('fadeIn 300ms ease both');

    // Double replay keeps original inline animation intact
    aeCanvas.replayCss(frameA);
    expect(card2.style.animation).toBe('fadeIn 300ms ease both');

    // onActiveChange pauses when offscreen or panning in overview-edit
    const activeLog: boolean[] = [];
    const unsubActive = aeCanvas.onActiveChange(frameA, (active: boolean) => {
      activeLog.push(active);
    });
    expect(activeLog).toEqual([true]);

    docEl.setAttribute('data-ae-panning', '1');
    expect(activeLog).toEqual([true, false]);

    docEl.setAttribute('data-ae-panning', '0');
    expect(activeLog).toEqual([true, false, true]);

    fbA.setAttribute('data-ae-in-viewport', '0');
    expect(activeLog).toEqual([true, false, true, false]);
    unsubActive();
  });

  it('coordinates async static-output readiness via registerPendingTask, readyAfter, and __aeWaitStaticReady', async () => {
    const { windowObj } = createMockDom({ staticFlag: true });
    const aeCanvas = windowObj.aeCanvas;

    const doneCounter = aeCanvas.registerPendingTask('counter-88');
    expect(windowObj.__aeStaticReady).toBe(false);

    let delayedResolved = false;
    const chartPromise = new Promise<string>((resolve) => {
      setTimeout(() => {
        delayedResolved = true;
        resolve('chart-drawn');
      }, 25);
    });
    aeCanvas.readyAfter(chartPromise, 'chart');

    const waitPromise = windowObj.__aeWaitStaticReady({ timeoutMs: 1000 });
    // Calling doneCounter twice is idempotent and must not mark ready before chartPromise finishes
    doneCounter();
    doneCounter();
    expect(delayedResolved).toBe(false);

    const settled = await waitPromise;
    expect(delayedResolved).toBe(true);
    expect(settled).toEqual({ ready: true, timedOut: false, pendingCount: 0 });
    expect(windowObj.__aeStaticReady).toBe(true);

    // Timeout path when a pending task hangs beyond budget
    const neverDone = aeCanvas.registerPendingTask('hung-shader');
    const timedOut = await windowObj.__aeWaitStaticReady({ timeoutMs: 20 });
    expect(timedOut).toEqual({ ready: false, timedOut: true, pendingCount: 1 });
    neverDone();
  });
});
