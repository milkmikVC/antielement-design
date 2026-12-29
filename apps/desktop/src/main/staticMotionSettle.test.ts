import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildAeCanvasBridgeScript, getArtifactTweaksPath, getArtifactVendorDir } from '@antielement/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  buildStaticMotionSettleScript,
  collectArtifactMotionZipEntries,
  runStaticAnimationSettleInContext,
  settleAndMeasureForStaticExport,
  settleForStaticCapture,
} from './staticMotionSettle.js';

interface MockElement {
  nodeType: 1;
  tagName: string;
  hidden?: boolean;
  open?: boolean;
  attrs: Record<string, string>;
  style: { display?: string; visibility?: string };
  parentElement: MockElement | null;
  hasAttribute(name: string): boolean;
  getAttribute(name: string): string | null;
  closest(selector: string): MockElement | null;
}

function createMockElement(opts?: {
  tagName?: string;
  hidden?: boolean;
  open?: boolean;
  attrs?: Record<string, string>;
  display?: string;
  visibility?: string;
  parent?: MockElement | null;
}): MockElement {
  const attrs = { ...(opts?.attrs ?? {}) };
  const el: MockElement = {
    nodeType: 1,
    tagName: opts?.tagName ?? 'DIV',
    hidden: opts?.hidden,
    open: opts?.open,
    attrs,
    style: {
      display: opts?.display ?? 'block',
      visibility: opts?.visibility ?? 'visible',
    },
    parentElement: opts?.parent ?? null,
    hasAttribute(name: string) {
      return Object.prototype.hasOwnProperty.call(attrs, name);
    },
    getAttribute(name: string) {
      return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name]! : null;
    },
    closest(selector: string) {
      if (selector === '[data-ae-poster-time]') {
        let curr: MockElement | null = el;
        while (curr) {
          if (curr.hasAttribute('data-ae-poster-time')) return curr;
          curr = curr.parentElement;
        }
      }
      return null;
    },
  };
  return el;
}

describe('staticMotionSettle', () => {
  it('settles unspecified Infinity loops at 35% duration (fixing Number(null) === 0), honors explicit data-ae-poster-time, and never calls finish() on loops', () => {
    const loopNoPosterEl = createMockElement();
    const loopEmptyPosterEl = createMockElement({ attrs: { 'data-ae-poster-time': '   ' } });
    const loopZeroPosterEl = createMockElement({ attrs: { 'data-ae-poster-time': '0' } });
    const loopCustomPosterEl = createMockElement({ attrs: { 'data-ae-poster-time': '640' } });

    const makeInfiniteAnim = (target: MockElement, duration: number) => ({
      playState: 'running',
      currentTime: 0,
      effect: {
        target,
        getComputedTiming: () => ({ duration, iterations: Infinity }),
      },
      pause: vi.fn(),
      finish: vi.fn(() => {
        throw new Error('InvalidStateError: cannot finish infinite animation');
      }),
    });

    const aNoPoster = makeInfiniteAnim(loopNoPosterEl, 2000);
    const aEmptyPoster = makeInfiniteAnim(loopEmptyPosterEl, 1000);
    const aZeroPoster = makeInfiniteAnim(loopZeroPosterEl, 2000);
    const aCustomPoster = makeInfiniteAnim(loopCustomPosterEl, 2000);

    const mockDoc = {
      documentElement: createMockElement({ tagName: 'HTML' }),
      getAnimations: () => [aNoPoster, aEmptyPoster, aZeroPoster, aCustomPoster],
    };
    const mockWin = {
      getComputedStyle: (el: MockElement) => el.style,
    };

    const summary = runStaticAnimationSettleInContext(mockDoc, mockWin);
    expect(summary).toEqual({ settledFinite: 0, settledInfinite: 4, skipped: 0 });

    // Unspecified / blank data-ae-poster-time -> 35% of duration (NOT 0!)
    expect(aNoPoster.currentTime).toBe(700);
    expect(aNoPoster.pause).toHaveBeenCalledTimes(1);
    expect(aNoPoster.finish).not.toHaveBeenCalled();

    expect(aEmptyPoster.currentTime).toBe(350);
    expect(aEmptyPoster.pause).toHaveBeenCalledTimes(1);

    // Explicit "0" and "640" -> respected accurately
    expect(aZeroPoster.currentTime).toBe(0);
    expect(aCustomPoster.currentTime).toBe(640);
  });

  it('finishes ONLY running positive entrance animations ([data-ae-enter] or fade-in >= 0.9) and leaves dormant/paused, fade-out, and hidden modals untouched', () => {
    const enterAttrEl = createMockElement({ attrs: { 'data-ae-enter': '' } });
    const fadeInEl = createMockElement();
    const fadeOutToastEl = createMockElement();
    const dormantExitEl = createMockElement();
    const hiddenModalParent = createMockElement({ display: 'none' });
    const hiddenModalChild = createMockElement({
      attrs: { 'data-ae-enter': '' },
      parent: hiddenModalParent,
    });
    const closedDialogEl = createMockElement({
      tagName: 'DIALOG',
      open: false,
      attrs: { 'data-ae-enter': '' },
    });

    const enterAnim = {
      playState: 'running',
      effect: {
        target: enterAttrEl,
        getComputedTiming: () => ({ duration: 400, iterations: 1 }),
        getKeyframes: () => [{ transform: 'translateY(16px)' }, { transform: 'none' }],
      },
      finish: vi.fn(),
      pause: vi.fn(),
    };

    const fadeInAnim = {
      playState: 'running',
      effect: {
        target: fadeInEl,
        getComputedTiming: () => ({ duration: 500, iterations: 1 }),
        getKeyframes: () => [
          { opacity: '0', transform: 'translateY(12px)' },
          { opacity: '1', transform: 'none' },
        ],
      },
      finish: vi.fn(),
      pause: vi.fn(),
    };

    const fadeOutAnim = {
      playState: 'running',
      effect: {
        target: fadeOutToastEl,
        getComputedTiming: () => ({ duration: 3000, iterations: 1 }),
        getKeyframes: () => [{ opacity: '1' }, { opacity: '0' }],
      },
      finish: vi.fn(),
      pause: vi.fn(),
    };

    const pausedDormantAnim = {
      playState: 'paused',
      effect: {
        target: dormantExitEl,
        getComputedTiming: () => ({ duration: 250, iterations: 1 }),
        getKeyframes: () => [{ opacity: '0' }, { opacity: '1' }],
      },
      finish: vi.fn(),
      pause: vi.fn(),
    };

    const hiddenModalAnim = {
      playState: 'running',
      effect: {
        target: hiddenModalChild,
        getComputedTiming: () => ({ duration: 300, iterations: 1 }),
        getKeyframes: () => [{ opacity: '0' }, { opacity: '1' }],
      },
      finish: vi.fn(),
      pause: vi.fn(),
    };

    const closedDialogAnim = {
      playState: 'running',
      effect: {
        target: closedDialogEl,
        getComputedTiming: () => ({ duration: 220, iterations: 1 }),
        getKeyframes: () => [{ opacity: '0' }, { opacity: '1' }],
      },
      finish: vi.fn(),
      pause: vi.fn(),
    };

    const mockDoc = {
      documentElement: createMockElement({ tagName: 'HTML' }),
      getAnimations: () => [
        enterAnim,
        fadeInAnim,
        fadeOutAnim,
        pausedDormantAnim,
        hiddenModalAnim,
        closedDialogAnim,
      ],
    };
    const mockWin = {
      getComputedStyle: (el: MockElement) => el.style,
    };

    const summary = runStaticAnimationSettleInContext(mockDoc, mockWin);
    expect(summary).toEqual({ settledFinite: 2, settledInfinite: 0, skipped: 4 });

    expect(enterAnim.finish).toHaveBeenCalledTimes(1);
    expect(fadeInAnim.finish).toHaveBeenCalledTimes(1);
    expect(fadeOutAnim.finish).not.toHaveBeenCalled();
    expect(pausedDormantAnim.finish).not.toHaveBeenCalled();
    expect(hiddenModalAnim.finish).not.toHaveBeenCalled();
    expect(closedDialogAnim.finish).not.toHaveBeenCalled();
  });

  it('waits boundedly for window.__aeWaitStaticReady so async counters (88) finish before capture', async () => {
    const script = buildStaticMotionSettleScript({ readyTimeoutMs: 1200, fallbackHeight: 900 });
    expect(script).toContain('window.__aeWaitStaticReady({ timeoutMs: 1200 })');
    expect(() => new Function(script)).not.toThrow();

    // Execute the full aeCanvas bridge + async counter (0 -> 88) + settle script in an isolated VM-like context.
    let counterValue = 0;
    const fakeDoc = {
      readyState: 'complete',
      documentElement: {
        scrollHeight: 1480,
        setAttribute: vi.fn(),
        getAttribute: () => 'static-output',
        querySelector: () => null,
        appendChild: vi.fn(),
      },
      head: {
        querySelector: () => null,
        appendChild: vi.fn(),
      },
      body: { scrollHeight: 1420 },
      fonts: { ready: Promise.resolve() },
      images: [],
      querySelector: () => null,
      createElement: () => ({ setAttribute: vi.fn(), textContent: '' }),
      getAnimations: () => [],
    };
    const fakeWin: Record<string, unknown> = {
      document: fakeDoc,
      requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0),
      cancelAnimationFrame: (id: number) => clearTimeout(id),
      getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
    };

    // Boot aeCanvas bridge inside fakeWin
    new Function('window', 'document', buildAeCanvasBridgeScript())(fakeWin, fakeDoc);
    const aeCanvas = fakeWin.aeCanvas as {
      isStaticOutput(): boolean;
      registerPendingTask(label?: string): () => void;
    };
    expect(aeCanvas).toBeTruthy();

    // Simulate an artifact async counter that renders 88 asynchronously and notifies registerPendingTask
    const markCounterDone = aeCanvas.registerPendingTask('kpi-counter');
    setTimeout(() => {
      counterValue = 88;
      markCounterDone();
    }, 35);

    const mockBrowserWin = {
      isDestroyed: () => false,
      webContents: {
        executeJavaScript: async (code: string) => {
          const fn = new Function(
            'window',
            'document',
            'requestAnimationFrame',
            `return ${code}`,
          ) as (
            w: unknown,
            d: unknown,
            raf: (cb: () => void) => unknown,
          ) => Promise<unknown>;
          return fn(
            fakeWin,
            fakeDoc,
            fakeWin.requestAnimationFrame as (cb: () => void) => unknown,
          );
        },
      },
    };

    const result = await settleForStaticCapture(mockBrowserWin, {
      readyTimeoutMs: 1200,
      fallbackHeight: 900,
    });
    expect(counterValue).toBe(88);
    expect(result.ready).toBe(true);
    expect(result.timedOut).toBe(false);
    expect(result.scrollHeight).toBe(1480);

    const measuredH = await settleAndMeasureForStaticExport(mockBrowserWin, 900, {
      readyTimeoutMs: 1200,
    });
    expect(measuredH).toBe(1480);
  });

  it('packages existing _vendor/* and tweaks.json files from artifact disk directory for artifact-zip export', async () => {
    const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'ae-motion-zip-test-'));
    try {
      const projectId = 'proj_demo';
      const artifactId = 'art_motion';
      const tweaksPath = getArtifactTweaksPath(projectId, artifactId, tmpHome);
      const vendorDir = getArtifactVendorDir(projectId, artifactId, tmpHome);

      await fs.mkdir(vendorDir, { recursive: true });
      const tweaksJson = JSON.stringify({
        schemaVersion: 1,
        designDefaults: { duration: 200 },
        userOverrides: { duration: 240 },
        updatedAt: '2026-12-29T12:00:00.000Z',
      });
      await fs.writeFile(tweaksPath, tweaksJson, 'utf8');
      await fs.writeFile(path.join(vendorDir, 'ae-canvas.js'), 'window.aeCanvas={};', 'utf8');
      await fs.writeFile(path.join(vendorDir, 'motion.js'), 'window.Motion={};', 'utf8');
      await fs.writeFile(
        path.join(vendorDir, 'THIRD_PARTY_NOTICES.txt'),
        'Apache-2.0 / MIT Notices',
        'utf8',
      );

      const entries = await collectArtifactMotionZipEntries(projectId, artifactId, tmpHome);
      const decoder = new TextDecoder();
      expect(Object.keys(entries).sort()).toEqual([
        '_vendor/THIRD_PARTY_NOTICES.txt',
        '_vendor/ae-canvas.js',
        '_vendor/motion.js',
        'tweaks.json',
      ]);
      expect(decoder.decode(entries['tweaks.json'])).toBe(tweaksJson);
      expect(decoder.decode(entries['_vendor/ae-canvas.js'])).toBe('window.aeCanvas={};');
      expect(decoder.decode(entries['_vendor/motion.js'])).toBe('window.Motion={};');
      expect(decoder.decode(entries['_vendor/THIRD_PARTY_NOTICES.txt'])).toBe(
        'Apache-2.0 / MIT Notices',
      );

      // Missing artifact returns empty object cleanly
      const empty = await collectArtifactMotionZipEntries(projectId, 'non_existent', tmpHome);
      expect(empty).toEqual({});
    } finally {
      await fs.rm(tmpHome, { recursive: true, force: true });
    }
  });
});
