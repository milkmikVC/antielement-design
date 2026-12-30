import fs from 'node:fs/promises';
import path from 'node:path';
import { getArtifactTweaksPath, getArtifactVendorDir } from '@antielement/shared';

export const DEFAULT_STATIC_READY_TIMEOUT_MS = 1200;

export interface StaticMotionSettleOptions { readyTimeoutMs?: number; fallbackHeight?: number; outerTimeoutMs?: number; }
export interface StaticAnimationSettleSummary { settledFinite: number; settledInfinite: number; skipped: number; }
export interface StaticCaptureSettleResult extends StaticAnimationSettleSummary { ready: boolean; timedOut: boolean; scrollHeight: number; }
export interface StaticCaptureWindowLike {
  isDestroyed(): boolean;
  webContents: { executeJavaScript(code: string, userGesture?: boolean): Promise<unknown> };
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out after ${ms}ms during ${label}`)), ms);
    promise.then(
      (val) => { clearTimeout(timer); resolve(val); },
      (err) => { clearTimeout(timer); reject(err); },
    );
  });
}

const STATIC_SETTLE_CORE_JS = `
function isElementHiddenForStaticSettle(el, doc, win) {
  var curr = el, stop = doc && doc.documentElement ? doc.documentElement : null, guard = 0;
  while (curr && curr.nodeType === 1 && guard++ < 64) {
    if (curr.hidden === true) return true;
    if (typeof curr.getAttribute === 'function') {
      if (curr.getAttribute('aria-hidden') === 'true' || curr.getAttribute('data-state') === 'closed') return true;
    }
    if (curr.tagName && String(curr.tagName).toUpperCase() === 'DIALOG' && !curr.open) return true;
    if (win && typeof win.getComputedStyle === 'function') {
      try {
        var cs = win.getComputedStyle(curr);
        if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return true;
      } catch (_e) {}
    }
    if (curr === stop) break;
    curr = curr.parentElement;
  }
  return false;
}

function isPositiveEntranceAnimation(anim, targetEl) {
  if (targetEl && typeof targetEl.hasAttribute === 'function' && targetEl.hasAttribute('data-ae-enter')) return true;
  var effect = anim && anim.effect;
  if (!effect || typeof effect.getKeyframes !== 'function') return false;
  try {
    var frames = effect.getKeyframes();
    if (!Array.isArray(frames) || frames.length < 2) return false;
    var first = frames[0] || {}, last = frames[frames.length - 1] || {};
    var hasFirstOp = first.opacity !== undefined && first.opacity !== null && String(first.opacity).trim() !== '';
    var hasLastOp = last.opacity !== undefined && last.opacity !== null && String(last.opacity).trim() !== '';
    if (!hasFirstOp && !hasLastOp) return false;
    var startOp = hasFirstOp ? Number(first.opacity) : 1;
    var endOp = hasLastOp ? Number(last.opacity) : 1;
    return isFinite(startOp) && isFinite(endOp) && endOp >= 0.9 && endOp >= startOp;
  } catch (_e) {
    return false;
  }
}

function settleRunningAnimations(doc, win) {
  var settledFinite = 0, settledInfinite = 0, skipped = 0, anims = [];
  try { anims = doc && typeof doc.getAnimations === 'function' ? doc.getAnimations() : []; } catch (_e) { anims = []; }
  for (var i = 0; i < anims.length; i++) {
    var a = anims[i];
    if (!a || a.playState !== 'running') { skipped++; continue; }
    var targetEl = a.effect && a.effect.target && a.effect.target.nodeType === 1 ? a.effect.target : null;
    if (targetEl && isElementHiddenForStaticSettle(targetEl, doc, win)) { skipped++; continue; }
    var timing = null;
    try {
      timing = a.effect && typeof a.effect.getComputedTiming === 'function'
        ? a.effect.getComputedTiming()
        : (a.effect && typeof a.effect.getTiming === 'function' ? a.effect.getTiming() : null);
    } catch (_e2) {}
    var iters = timing && typeof timing.iterations === 'number' ? timing.iterations : 1;
    if (!isFinite(iters) || iters === Infinity) {
      var posterHost = targetEl && typeof targetEl.hasAttribute === 'function' && targetEl.hasAttribute('data-ae-poster-time')
        ? targetEl
        : (targetEl && typeof targetEl.closest === 'function' ? targetEl.closest('[data-ae-poster-time]') : null);
      var rawPoster = posterHost && typeof posterHost.getAttribute === 'function' ? posterHost.getAttribute('data-ae-poster-time') : null;
      var parsedPoster = rawPoster !== null && rawPoster.trim() !== '' ? Number(rawPoster) : NaN;
      var dur = timing && typeof timing.duration === 'number' && isFinite(timing.duration) ? timing.duration : 0;
      try {
        var targetPosterTime = isFinite(parsedPoster) && parsedPoster >= 0 ? parsedPoster : (dur > 0 ? Math.round(dur * 0.35) : 0);
        if (typeof a.pause === 'function') a.pause();
        a.currentTime = targetPosterTime;
        settledInfinite++;
      } catch (_e3) { skipped++; }
      continue;
    }
    if (isPositiveEntranceAnimation(a, targetEl)) {
      try { if (typeof a.finish === 'function') a.finish(); settledFinite++; } catch (_e4) { skipped++; }
    } else {
      skipped++;
    }
  }
  return { settledFinite: settledFinite, settledInfinite: settledInfinite, skipped: skipped };
}`;

export function runStaticAnimationSettleInContext(
  doc: unknown,
  win?: unknown,
): StaticAnimationSettleSummary {
  const runner = new Function(
    'doc',
    'win',
    `${STATIC_SETTLE_CORE_JS}\nreturn settleRunningAnimations(doc, win);`,
  ) as (d: unknown, w: unknown) => StaticAnimationSettleSummary;
  return runner(doc, win);
}

export function buildStaticMotionSettleScript(options?: StaticMotionSettleOptions): string {
  const readyTimeoutMs = Math.max(0, Math.round(options?.readyTimeoutMs ?? DEFAULT_STATIC_READY_TIMEOUT_MS));
  const fallbackHeight = Math.max(100, Math.round(options?.fallbackHeight ?? 900));

  return `(async function () {
    ${STATIC_SETTLE_CORE_JS}
    try {
      if (document.documentElement && document.documentElement.setAttribute) {
        document.documentElement.setAttribute('data-ae-context', 'static-output');
      }
      window.__AE_STATIC_OUTPUT__ = true;
      var root = document.head || document.documentElement;
      if (root && root.querySelector && !root.querySelector('style[data-ae-static-settle-style="1"]')) {
        var st = document.createElement('style');
        st.setAttribute('data-ae-static-settle-style', '1');
        st.textContent = 'html[data-ae-context="static-output"] [data-ae-enter],html[data-ae-context="static-output"] [data-ae-reveal]{opacity:1 !important;visibility:visible !important;transform:none !important;animation:none !important;transition:none !important;}';
        root.appendChild(st);
      }
    } catch (_e0) {}

    try {
      if (document.fonts && document.fonts.ready) {
        await Promise.race([document.fonts.ready, new Promise(function (r) { setTimeout(r, 800); })]);
      }
    } catch (_e1) {}

    if (document.querySelector && document.querySelector('x-dc') && !document.getElementById('dc-root')) {
      var deadline = Date.now() + 1500;
      while (Date.now() < deadline && !document.getElementById('dc-root')) {
        await new Promise(function (r) { setTimeout(r, 40); });
      }
    }

    var imgs = Array.prototype.slice.call(document.images || []);
    await Promise.all(imgs.map(function (img) {
      if (img.complete) return Promise.resolve();
      return new Promise(function (resolve) {
        var timer = setTimeout(resolve, 800);
        img.addEventListener('load', function () { clearTimeout(timer); resolve(); }, { once: true });
        img.addEventListener('error', function () { clearTimeout(timer); resolve(); }, { once: true });
      });
    }));

    var readyInfo = { ready: true, timedOut: false };
    if (typeof window.__aeWaitStaticReady === 'function') {
      try {
        var res = await Promise.race([
          Promise.resolve(window.__aeWaitStaticReady({ timeoutMs: ${readyTimeoutMs} })),
          new Promise(function (r) { setTimeout(function () { r({ ready: false, timedOut: true }); }, ${readyTimeoutMs + 150}); })
        ]);
        if (res && typeof res === 'object') readyInfo = { ready: Boolean(res.ready), timedOut: Boolean(res.timedOut) };
      } catch (_e2) { readyInfo = { ready: false, timedOut: false }; }
    }

    var settled = settleRunningAnimations(document, window);
    await Promise.race([
      new Promise(function (r) { requestAnimationFrame(function () { requestAnimationFrame(function () { setTimeout(r, 30); }); }); }),
      new Promise(function (r) { setTimeout(r, 180); })
    ]);

    var rawH = Math.max(${fallbackHeight}, document.documentElement ? document.documentElement.scrollHeight : 0, document.body ? document.body.scrollHeight : 0);
    return {
      ready: readyInfo.ready,
      timedOut: readyInfo.timedOut,
      settledFinite: settled.settledFinite,
      settledInfinite: settled.settledInfinite,
      skipped: settled.skipped,
      scrollHeight: Math.min(12000, Math.max(100, Math.ceil(rawH)))
    };
  })();`;
}

export async function settleForStaticCapture(
  win: StaticCaptureWindowLike,
  options?: StaticMotionSettleOptions,
): Promise<StaticCaptureSettleResult> {
  const fallbackHeight = Math.max(100, Math.round(options?.fallbackHeight ?? 900));
  if (win.isDestroyed()) {
    return { ready: false, timedOut: false, settledFinite: 0, settledInfinite: 0, skipped: 0, scrollHeight: fallbackHeight };
  }
  const raw = (await withTimeout(
    win.webContents.executeJavaScript(buildStaticMotionSettleScript(options)),
    options?.outerTimeoutMs ?? 12_000,
    'static motion settle',
  )) as Partial<StaticCaptureSettleResult> | null;

  return {
    ready: Boolean(raw?.ready),
    timedOut: Boolean(raw?.timedOut),
    settledFinite: Number(raw?.settledFinite ?? 0),
    settledInfinite: Number(raw?.settledInfinite ?? 0),
    skipped: Number(raw?.skipped ?? 0),
    scrollHeight: typeof raw?.scrollHeight === 'number' && Number.isFinite(raw.scrollHeight) ? raw.scrollHeight : fallbackHeight,
  };
}

export async function settleAndMeasureForStaticExport(
  win: StaticCaptureWindowLike,
  fallbackHeight: number,
  options?: Omit<StaticMotionSettleOptions, 'fallbackHeight'>,
): Promise<number> {
  const result = await settleForStaticCapture(win, { ...options, fallbackHeight, outerTimeoutMs: options?.outerTimeoutMs ?? 15_000 });
  return Number.isFinite(result.scrollHeight) ? result.scrollHeight : fallbackHeight;
}

async function collectDirFilesRecursive(absDir: string, zipPrefix: string, out: Record<string, Uint8Array>): Promise<void> {
  const entries = await fs.readdir(absDir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const absPath = path.join(absDir, entry.name);
    const relZipPath = `${zipPrefix}/${entry.name}`;
    if (entry.isDirectory()) {
      await collectDirFilesRecursive(absPath, relZipPath, out);
    } else if (entry.isFile()) {
      const buf = await fs.readFile(absPath).catch(() => null);
      if (buf) out[relZipPath] = new Uint8Array(buf);
    }
  }
}

export async function collectArtifactMotionZipEntries(
  projectId: string,
  artifactId: string,
  homeDir?: string,
): Promise<Record<string, Uint8Array>> {
  const entries: Record<string, Uint8Array> = {};
  if (!projectId || !artifactId) return entries;
  try {
    const tweaksBuf = await fs.readFile(getArtifactTweaksPath(projectId, artifactId, homeDir)).catch(() => null);
    if (tweaksBuf) entries['tweaks.json'] = new Uint8Array(tweaksBuf);
    await collectDirFilesRecursive(getArtifactVendorDir(projectId, artifactId, homeDir), '_vendor', entries);
  } catch {
    // Ignore non-standard IDs or absent optional files.
  }
  return entries;
}
