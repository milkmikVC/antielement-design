import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import type {
  CaptureCookieInput,
  CaptureLivePageInput,
  CaptureMockRouteInput,
  CaptureSnapshotPayload,
} from '@antielement/shared';

export interface RawCapturedPagePayload extends CaptureSnapshotPayload {
  htmlClass: string;
  htmlStyle: string;
  bodyClass: string;
  bodyStyle: string;
  bodyComputed: {
    backgroundColor: string;
    color: string;
    fontFamily: string;
    fontSize: string;
    lineHeight: string;
  };
  externalStylesheetUrls: string[];
  dcIdCount: number;
  sourceMappedCount: number;
  warnings: string[];
  hasPasswordForm: boolean;
  selectorNotFound?: boolean;
}

export interface CapturedPageBundle {
  payload: RawCapturedPagePayload;
  inlinedCss: string;
  inlinedRootHtml: string;
  warnings: string[];
  mockedRequestCount: number;
  networkDiagnostics?: {
    failedRequests: Array<{ method: string; url: string; reason: string }>;
    unmockedApiRequests?: Array<{
      method: string;
      url: string;
      status?: number;
      reason?: string;
    }>;
    pageErrors: string[];
  };
}

const DEFAULT_EXCLUDE_SELECTORS = [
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

const MAX_INLINE_IMAGE_BYTES = 512 * 1024;
const MAX_INLINE_CSS_ASSET_BYTES = 256 * 1024;
const MAX_TOTAL_INLINE_BYTES = 4 * 1024 * 1024;

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function sanitizeSafeCssForInlineStyle(css: string): string {
  return css.replace(/<\/style/gi, '<\\/style');
}

/**
 * Locate an installed Chromium-based browser binary for headless CDP capture.
 */
export async function findChromeExecutable(): Promise<string | null> {
  const envCandidates = [
    process.env.ANTIELEMENT_CHROME_PATH,
    process.env.CHROME_PATH,
    process.env.CHROMIUM_PATH,
  ].filter((v): v is string => Boolean(v && v.trim()));

  const platformCandidates: string[] = [];
  if (process.platform === 'darwin') {
    platformCandidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    );
  } else if (process.platform === 'win32') {
    const pf = process.env['PROGRAMFILES'] || 'C:\\Program Files';
    const pf86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
    const localAppData = process.env.LOCALAPPDATA || '';
    platformCandidates.push(
      path.win32.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.win32.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      ...(localAppData
        ? [path.win32.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe')]
        : []),
      path.win32.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.win32.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    );
  } else {
    platformCandidates.push(
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/snap/bin/chromium',
    );
  }

  for (const candidate of [...envCandidates, ...platformCandidates]) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // Try next candidate
    }
  }

  // Fallback: check Playwright's cached Chromium if installed on the machine
  const playwrightCacheRoots =
    process.platform === 'darwin'
      ? [path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright')]
      : process.platform === 'win32'
        ? [path.join(process.env.LOCALAPPDATA || os.homedir(), 'ms-playwright')]
        : [path.join(os.homedir(), '.cache', 'ms-playwright')];

  for (const root of playwrightCacheRoots) {
    try {
      const entries = await fs.readdir(root);
      const chromiumDirs = entries
        .filter((name) => name.startsWith('chromium-'))
        .sort()
        .reverse();
      for (const dir of chromiumDirs) {
        const possibleBins =
          process.platform === 'darwin'
            ? [
                path.join(
                  root,
                  dir,
                  'chrome-mac',
                  'Chromium.app',
                  'Contents',
                  'MacOS',
                  'Chromium',
                ),
                path.join(
                  root,
                  dir,
                  'chrome-mac-arm64',
                  'Google Chrome for Testing.app',
                  'Contents',
                  'MacOS',
                  'Google Chrome for Testing',
                ),
              ]
            : process.platform === 'win32'
              ? [path.join(root, dir, 'chrome-win', 'chrome.exe')]
              : [path.join(root, dir, 'chrome-linux', 'chrome')];
        for (const bin of possibleBins) {
          try {
            await fs.access(bin);
            return bin;
          } catch {
            // continue
          }
        }
      }
    } catch {
      // ignore missing cache dir
    }
  }

  return null;
}

/**
 * Pure JavaScript expression evaluated inside the target browser page.
 * Extracts rendered DOM, all stylesheets, live form/canvas/Recharts state,
 * semantic data-dc-id anchors, and React dev Fiber component source hints.
 */
export function buildCaptureBrowserScript(options: {
  selector?: string;
  excludeSelectors?: string[];
}): string {
  const configJson = JSON.stringify({
    selector: options.selector || '',
    excludeSelectors: [...DEFAULT_EXCLUDE_SELECTORS, ...(options.excludeSelectors || [])],
  });

  return `(async function __aeCapturePage() {
    var cfg = ${configJson};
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
      if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('blob:') || trimmed.startsWith('#') || trimmed.startsWith('about:')) {
        return trimmed;
      }
      try {
        return new URL(trimmed, baseHref || window.location.href).href;
      } catch (_e) {
        return trimmed;
      }
    }

    function rewriteCssUrls(cssText, baseHref) {
      return cssText.replace(/url\\(\\s*(['"]?)([^)'"]+)\\1\\s*\\)/gi, function (match, quote, rawUrl) {
        var u = (rawUrl || '').trim();
        if (!u || u.startsWith('data:') || u.startsWith('blob:') || u.startsWith('#')) {
          return match;
        }
        var abs = resolveUrl(u, baseHref);
        return 'url("' + abs.replace(/"/g, '\\\\"') + '")';
      });
    }

    // 1. Collect all active stylesheets (including Vite-injected <style> and adoptedStyleSheets)
    var cssChunks = [];
    var externalStylesheetUrls = [];
    var seenSheets = new Set();

    function collectSheet(sheet) {
      if (!sheet || seenSheets.has(sheet)) return;
      seenSheets.add(sheet);
      if (sheet.disabled) return;
      var baseHref = sheet.href || window.location.href;
      try {
        var rules = sheet.cssRules;
        if (!rules || rules.length === 0) return;
        var chunk = [];
        for (var i = 0; i < rules.length; i++) {
          chunk.push(rules[i].cssText);
        }
        var joined = rewriteCssUrls(chunk.join('\\n'), baseHref);
        if (sheet.media && sheet.media.mediaText && sheet.media.mediaText !== 'all' && sheet.media.mediaText !== 'screen') {
          cssChunks.push('/* __AE_SHEET_START__ */\\n@media ' + sheet.media.mediaText + ' {\\n' + joined + '\\n}\\n/* __AE_SHEET_END__ */');
        } else {
          cssChunks.push('/* __AE_SHEET_START__ */\\n' + joined + '\\n/* __AE_SHEET_END__ */');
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

    // 2. React Fiber introspection (works cleanly in Vite/React dev mode, no-op in prod/non-React)
    var SKIP_COMPONENTS = new Set([
      'Fragment', 'StrictMode', 'Suspense', 'Provider', 'Consumer', 'Context',
      'Router', 'Routes', 'Route', 'Outlet', 'Link', 'NavLink', 'Navigate',
      'Slot', 'SlotClone', 'Slottable', 'Primitive', 'Portal', 'FocusScope',
      'Presence', 'DismissableLayer', 'Popper', 'PopperAnchor', 'PopperContent',
      'TooltipProvider', 'MotionConfig', 'AnimatePresence', 'QueryClientProvider',
      'ThemeProvider', 'ErrorBoundary', 'Inner', 'Root', 'Anonymous'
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

        // Only tag the top DOM element owned by a user component (avoid tagging every child <span>)
        var parentEl = el.parentElement;
        var parentFiber = parentEl ? parentEl[fiberKey] : null;
        var parentOwner = parentFiber ? parentFiber._debugOwner : null;

        var curr = fiber.return;
        var steps = 0;
        while (curr && steps < 6) {
          if (typeof curr.type === 'function' || (curr.type && typeof curr.type === 'object')) {
            var name =
              (typeof curr.type === 'function' ? (curr.type.displayName || curr.type.name) : '') ||
              (curr.type.displayName || (curr.type.render && (curr.type.render.displayName || curr.type.render.name)) || (curr.type.type && (curr.type.type.displayName || curr.type.type.name))) ||
              '';
            if (name && /^[A-Z]/.test(name) && !SKIP_COMPONENTS.has(name) && !name.startsWith('Primitive.')) {
              if (parentOwner && curr === parentOwner) {
                return null;
              }
              var src = curr._debugSource || fiber._debugSource;
              var sourceLabel = name;
              if (src && src.fileName) {
                var parts = String(src.fileName).replace(/\\\\/g, '/').split('/');
                var shortFile = parts.slice(-2).join('/');
                sourceLabel = shortFile + (src.lineNumber ? ':' + src.lineNumber : '') + ' (' + name + ')';
              }
              return { name: name, source: sourceLabel };
            }
          }
          // Stop if we climbed past another host DOM element
          if (typeof curr.type === 'string') break;
          curr = curr.return;
          steps++;
        }
      } catch (_e) {
        // Ignore fiber introspection errors
      }
      return null;
    }

    // 3. Locate root element
    var targetRoot = cfg.selector ? document.querySelector(cfg.selector) : document.body;
    if (!targetRoot) {
      var hasVisiblePw = false;
      var pwNodes = document.querySelectorAll('input[type="password"]');
      for (var pwIdx = 0; pwIdx < pwNodes.length; pwIdx++) {
        var pwR = pwNodes[pwIdx].getBoundingClientRect();
        if (pwR.width > 10 && pwR.height > 10) {
          hasVisiblePw = true;
          break;
        }
      }
      return {
        selectorNotFound: true,
        pageTitle: document.title || '',
        finalUrl: window.location.href,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        scrollHeight: Math.max(
          document.documentElement.scrollHeight || 0,
          document.body ? document.body.scrollHeight : 0,
          window.innerHeight,
        ),
        htmlClass: document.documentElement.getAttribute('class') || '',
        htmlStyle: document.documentElement.getAttribute('style') || '',
        bodyClass: document.body ? (document.body.getAttribute('class') || '') : '',
        bodyStyle: document.body ? (document.body.getAttribute('style') || '') : '',
        bodyComputed: {
          backgroundColor: '#ffffff',
          color: '#111827',
          fontFamily: 'system-ui, sans-serif',
          fontSize: '14px',
          lineHeight: '1.5',
        },
        capturedCss: '',
        externalStylesheetUrls: [],
        rootHtml: (document.body ? document.body.innerHTML : '').slice(0, 8000),
        dcIdCount: 0,
        sourceMappedCount: 0,
        warnings: [],
        hasPasswordForm: hasVisiblePw,
      };
    }

    var bodyStyleComputed = window.getComputedStyle(document.body);
    var rootStyleComputed = window.getComputedStyle(targetRoot);
    var bgColor = rootStyleComputed.backgroundColor;
    if (!bgColor || bgColor === 'rgba(0, 0, 0, 0)' || bgColor === 'transparent') {
      bgColor = bodyStyleComputed.backgroundColor;
    }
    if (!bgColor || bgColor === 'rgba(0, 0, 0, 0)' || bgColor === 'transparent') {
      bgColor = window.getComputedStyle(document.documentElement).backgroundColor || '#ffffff';
    }

    // 4. Annotate live DOM references temporarily, clone cleanly, then clean up temporary markers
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

    // Build metadata map from live nodes BEFORE removing temp attributes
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

    // Pre-collect all pre-existing data-dc-id values so derived IDs never collide with them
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
          if (pwRect.width > 10 && pwRect.height > 10) {
            hasVisiblePasswordInput = true;
          }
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

      // Expand full-viewport internal app scroll shells (e.g. h-screen overflow-y-auto) so artboards
      // never clip tall content or expanded proposals at 900px
      if (
        liveEl !== targetRoot &&
        rect.height >= (window.innerHeight || 900) * 0.55 &&
        rect.width >= (window.innerWidth || 1440) * 0.5 &&
        (cs.overflowY === 'auto' || cs.overflowY === 'scroll' || (cs.overflowY === 'hidden' && liveEl.scrollHeight > liveEl.clientHeight + 24))
      ) {
        if (liveEl.scrollHeight > liveEl.clientHeight + 24) {
          meta.scrollExpand = true;
          var expandedBottom = Math.round(rect.top + liveEl.scrollHeight);
          if (expandedBottom > maxExpandedScrollHeight) {
            maxExpandedScrollHeight = expandedBottom;
          }
        } else if (Math.abs(rect.height - (window.innerHeight || 900)) <= 8 && (cs.height === (window.innerHeight || 900) + 'px' || (typeof liveEl.className === 'string' && /\\bh-(?:screen|dvh|svh)\\b/.test(liveEl.className)))) {
          meta.scrollExpand = true;
        }
      }

      // Preserve Recharts responsive container dimensions so SVG charts never collapse
      if (
        liveEl.classList &&
        (liveEl.classList.contains('recharts-responsive-container') || liveEl.classList.contains('recharts-wrapper')) &&
        rect.height > 20
      ) {
        meta.preserveHeight = Math.round(rect.height) + 'px';
        if (rect.width > 20) {
          meta.preserveMinWidth = Math.round(rect.width) + 'px';
        }
      }

      // Check if hidden full-screen watermark/overlay
      if (cs.pointerEvents === 'none' && parseFloat(cs.opacity) <= 0.05 && rect.width >= window.innerWidth * 0.8 && rect.height >= window.innerHeight * 0.8) {
        meta.stripNode = true;
      }

      // Semantic data-dc-id & React source tagging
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
          Boolean(liveEl.id && /^[a-zA-Z][\\w-]{1,40}$/.test(liveEl.id)) ||
          (tag === 'div' && rect.width >= 200 && rect.height >= 80 && liveEl.children.length >= 2 && (
            liveEl.className && typeof liveEl.className === 'string' && /\\b(card|panel|grid|rounded-xl|rounded-2xl|rounded-3xl|border|shadow)\\b/.test(liveEl.className)
          ));

        if (isStructural) {
          var hintName =
            testId ||
            (reactHint ? reactHint.name : '') ||
            (liveEl.id ? liveEl.id : '') ||
            (ariaLabel ? ariaLabel : '') ||
            (SEMANTIC_TAGS.has(tag) ? tag : '');
          if (!hintName) {
            var heading = liveEl.querySelector(':scope > h1, :scope > h2, :scope > h3, :scope > div > h2, :scope > div > h3');
            if (heading && heading.textContent && heading.textContent.trim().length <= 28) {
              hintName = heading.textContent.trim();
            }
          }
          if (!hintName && tag === 'div') {
            hintName = 'card-block';
          }
          meta.dcId = allocDcId(hintName || tag);
          dcIdCount++;
        }
      }

      nodeMeta.set(String(i), meta);
      liveEl.removeAttribute(tempMarkAttr);
    }

    // Propagate scrollExpand upward to any viewport-clamping ancestors (e.g. #root > div.h-screen.overflow-hidden)
    // so the outer shell doesn't clip expanded inner scroll content at 900px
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
            (typeof anc.className === 'string' && /\\b(h-screen|h-dvh|h-svh|max-h-screen|overflow-hidden)\\b/.test(anc.className))
          ) {
            var ancMeta = nodeMeta.get(String(ancIdx));
            if (ancMeta) ancMeta.scrollExpand = true;
          }
        }
        anc = anc.parentElement;
      }
    }

    // 5. Apply captured metadata & cleanup to cloned DOM
    var excludeSelectorStr = cfg.excludeSelectors.filter(Boolean).join(', ');
    if (excludeSelectorStr) {
      try {
        var excluded = clonedRoot.querySelectorAll(excludeSelectorStr);
        for (var ex = 0; ex < excluded.length; ex++) {
          var exEl = excluded[ex];
          if (exEl && exEl !== clonedRoot && exEl.parentNode) {
            exEl.parentNode.removeChild(exEl);
          }
        }
      } catch (_e) {
        // Ignore invalid user selector
      }
    }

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
        if (m.dcId && !el.getAttribute('data-dc-id')) {
          el.setAttribute('data-dc-id', m.dcId);
        }
        if (m.aeSource) {
          el.setAttribute('data-ae-source', m.aeSource);
        }
        if (m.wasFixed) {
          el.setAttribute('data-ae-was-fixed', '1');
        }
        if (m.scrollExpand) {
          el.setAttribute('data-ae-scroll-expand', '1');
        }
        if (m.preserveHeight) {
          el.style.minHeight = m.preserveHeight;
        }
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

      // Rewrite relative href/src attributes on links/images
      if (cTag === 'img') {
        var rawSrc = el.getAttribute('src');
        if (rawSrc && !rawSrc.startsWith('data:') && !rawSrc.startsWith('blob:')) {
          el.setAttribute('src', resolveUrl(rawSrc, window.location.href));
        }
      }
    }

    var rootHtml = targetRoot === document.body ? clonedRoot.innerHTML : clonedRoot.outerHTML;
    var scrollHeight = Math.max(
      document.documentElement.scrollHeight || 0,
      document.body.scrollHeight || 0,
      Math.round(targetRoot.getBoundingClientRect().height || 0),
      maxExpandedScrollHeight,
      window.innerHeight || 900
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
        // getComputedStyle resolves unitless line-height to the body's pixel height.
        lineHeight: document.body.computedStyleMap?.().get('line-height')?.toString()
          || bodyStyleComputed.lineHeight,
      },
      capturedCss: cssChunks.join('\\n\\n'),
      externalStylesheetUrls: externalStylesheetUrls,
      rootHtml: rootHtml,
      dcIdCount: dcIdCount,
      sourceMappedCount: sourceMappedCount,
      warnings: warnings,
      hasPasswordForm: hasVisiblePasswordInput,
    };
  })()`;
}

class SimpleCdpClient {
  private readonly ws: WebSocket;
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { resolve: (val: unknown) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }
  >();
  private readonly listeners = new Map<string, Set<(params: Record<string, unknown>) => void>>();
  private closed = false;

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(String(raw)) as {
          id?: number;
          method?: string;
          params?: Record<string, unknown>;
          result?: unknown;
          error?: { message?: string };
        };
        if (typeof msg.id === 'number') {
          const entry = this.pending.get(msg.id);
          if (entry) {
            clearTimeout(entry.timer);
            this.pending.delete(msg.id);
            if (msg.error) {
              entry.reject(new Error(msg.error.message || 'CDP command failed'));
            } else {
              entry.resolve(msg.result);
            }
          }
        } else if (msg.method) {
          const set = this.listeners.get(msg.method);
          if (set) {
            for (const fn of set) {
              fn(msg.params ?? {});
            }
          }
        }
      } catch {
        // Ignore malformed messages
      }
    });

    ws.on('close', () => {
      this.closed = true;
      for (const entry of this.pending.values()) {
        clearTimeout(entry.timer);
        entry.reject(new Error('CDP WebSocket closed unexpectedly'));
      }
      this.pending.clear();
    });
  }

  static connect(wsUrl: string, timeoutMs = 10_000): Promise<SimpleCdpClient> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl, { perMessageDeflate: false });
      const timer = setTimeout(() => {
        ws.terminate();
        reject(new Error(`Timed out connecting to CDP at ${wsUrl}`));
      }, timeoutMs);
      ws.once('open', () => {
        clearTimeout(timer);
        resolve(new SimpleCdpClient(ws));
      });
      ws.once('error', (err) => {
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      });
    });
  }

  send<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 20_000,
  ): Promise<T> {
    if (this.closed) {
      return Promise.reject(new Error(`Cannot send CDP "${method}": connection is closed.`));
    }
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP "${method}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => resolve(v as T),
        reject,
        timer,
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  on(method: string, handler: (params: Record<string, unknown>) => void): () => void {
    let set = this.listeners.get(method);
    if (!set) {
      set = new Set();
      this.listeners.set(method, set);
    }
    set.add(handler);
    return () => {
      set?.delete(handler);
    };
  }

  close(): void {
    if (!this.closed) {
      this.closed = true;
      try {
        this.ws.close();
      } catch {
        // ignore
      }
    }
  }
}

async function launchHeadlessChrome(executablePath: string): Promise<{
  proc: ChildProcess;
  browserWsUrl: string;
  userDataDir: string;
}> {
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ae-cdp-'));
  const args = [
    '--headless=new',
    '--remote-debugging-port=0',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-sync',
    '--hide-scrollbars',
    '--mute-audio',
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  ];

  const proc = spawn(executablePath, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const browserWsUrl = await new Promise<string>((resolve, reject) => {
    let stderrBuf = '';
    const timer = setTimeout(() => {
      proc.kill('SIGKILL');
      reject(
        new Error(
          `Timed out waiting for headless browser DevTools endpoint. stderr: ${stderrBuf.slice(-400)}`,
        ),
      );
    }, 15_000);

    const onData = (chunk: Buffer) => {
      stderrBuf += chunk.toString('utf8');
      const match = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match && match[1]) {
        clearTimeout(timer);
        proc.stderr?.off('data', onData);
        resolve(match[1].trim());
      }
    };

    proc.stderr?.on('data', onData);
    proc.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    proc.once('exit', (code) => {
      clearTimeout(timer);
      reject(
        new Error(
          `Headless browser exited prematurely (code=${code}). stderr: ${stderrBuf.slice(-400)}`,
        ),
      );
    });
  });

  return { proc, browserWsUrl, userDataDir };
}

async function resolveExternalCdpBrowserWsUrl(cdpUrl: string): Promise<string> {
  const trimmed = cdpUrl.trim();
  if (trimmed.startsWith('ws://') || trimmed.startsWith('wss://')) {
    return trimmed;
  }
  const base = trimmed.replace(/\/$/, '');
  const res = await fetch(`${base}/json/version`);
  if (!res.ok) {
    throw new Error(`Failed to query CDP endpoint "${base}/json/version" (HTTP ${res.status}).`);
  }
  const info = (await res.json()) as { webSocketDebuggerUrl?: string };
  if (!info.webSocketDebuggerUrl) {
    throw new Error(`CDP endpoint "${base}/json/version" did not return webSocketDebuggerUrl.`);
  }
  return info.webSocketDebuggerUrl;
}

async function fetchUrlAsDataUri(
  url: string,
  maxBytes: number,
  remainingBudget: { bytes: number },
): Promise<string | null> {
  if (remainingBudget.bytes <= 0) return null;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength === 0 || buf.byteLength > maxBytes || buf.byteLength > remainingBudget.bytes) {
      return null;
    }
    remainingBudget.bytes -= buf.byteLength;
    const rawType = (res.headers.get('content-type') || '').split(';')[0]?.trim();
    const mime = rawType || 'application/octet-stream';
    return `data:${mime};base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
}

async function inlineImagesInHtml(
  html: string,
  budget: { bytes: number },
  warnings: string[],
): Promise<string> {
  const imgSrcRe = /(<img\b[^>]*?\bsrc=)(["'])(https?:\/\/[^"']+)\2/gi;
  const matches = Array.from(html.matchAll(imgSrcRe));
  if (matches.length === 0) return html;

  const uniqueUrls = Array.from(new Set(matches.map((m) => m[3]!)));
  const urlToDataUri = new Map<string, string>();

  await Promise.all(
    uniqueUrls.slice(0, 40).map(async (url) => {
      const dataUri = await fetchUrlAsDataUri(url, MAX_INLINE_IMAGE_BYTES, budget);
      if (dataUri) {
        urlToDataUri.set(url, dataUri);
      } else {
        warnings.push(`Could not inline image asset: ${url}`);
      }
    }),
  );

  if (urlToDataUri.size === 0) return html;
  return html.replace(imgSrcRe, (full, prefix: string, quote: string, url: string) => {
    const dataUri = urlToDataUri.get(url);
    return dataUri ? `${prefix}${quote}${dataUri}${quote}` : full;
  });
}

async function inlineCssAssets(
  css: string,
  externalUrls: string[],
  budget: { bytes: number },
  warnings: string[],
): Promise<string> {
  const parts: string[] = [];
  for (const sheetUrl of externalUrls) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const res = await fetch(sheetUrl, { signal: controller.signal });
      clearTimeout(timer);
      if (res.ok) {
        const text = await res.text();
        parts.push(`/* __AE_SHEET_START__ */\n${text}\n/* __AE_SHEET_END__ */`);
      } else {
        warnings.push(`Failed to fetch external stylesheet (${res.status}): ${sheetUrl}`);
      }
    } catch {
      warnings.push(`Failed to fetch external stylesheet: ${sheetUrl}`);
    }
  }
  if (css) {
    parts.push(css);
  }
  let merged = parts.join('\n\n');

  // Inline small local/http image url(...) inside CSS; skip large font binaries to keep artifacts light
  const cssUrlRe = /url\(\s*(['"]?)(https?:\/\/[^)'"]+)\1\s*\)/gi;
  const matches = Array.from(merged.matchAll(cssUrlRe));
  const imageExtRe = /\.(png|jpe?g|gif|webp|svg|ico)(\?.*)?$/i;
  const uniqueAssetUrls = Array.from(
    new Set(matches.map((m) => m[2]!).filter((u) => imageExtRe.test(u))),
  );

  if (uniqueAssetUrls.length > 0) {
    const cache = new Map<string, string>();
    await Promise.all(
      uniqueAssetUrls.slice(0, 30).map(async (u) => {
        const dataUri = await fetchUrlAsDataUri(u, MAX_INLINE_CSS_ASSET_BYTES, budget);
        if (dataUri) cache.set(u, dataUri);
      }),
    );
    merged = merged.replace(cssUrlRe, (full, _quote: string, url: string) => {
      const dataUri = cache.get(url);
      return dataUri ? `url("${dataUri}")` : full;
    });
  }

  return merged;
}

/**
 * Strip `value="..."` attributes from any `<input type="password">` tags in HTML
 * as server-side defense-in-depth so plaintext secrets never enter saved artifacts.
 */
export function redactPasswordInputsInHtml(html: string): string {
  return html.replace(/<input\b[^>]*>/gi, (tag) => {
    if (!/\btype\s*=\s*(?:"password"|'password'|password(?=\s|\/|>))/i.test(tag)) {
      return tag;
    }
    return tag.replace(/\s+\bvalue\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+)/gi, '');
  });
}

/**
 * Rewrite viewport-width `@media` breakpoints (e.g. `@media (min-width: 768px)`,
 * `@media (width >= 48rem)`, `@media screen and (max-width: 640px)`) to CSS
 * `@container` width queries so captured artboards (such as 390px mobile frames
 * rendered inside a 1440px multi-frame canvas stage) evaluate breakpoints against
 * the artboard's own width rather than the outer iframe window width.
 */
export function rewriteViewportMediaQueriesToContainer(css: string): string {
  return css.replace(/@media\s+([^{;]+)\{/gi, (full, rawCondition: string) => {
    const cond = rawCondition.trim();
    // Skip print/speech/reduced-motion/hover/pointer/color-scheme-only media queries
    if (/\b(print|speech)\b/i.test(cond)) {
      return full;
    }
    if (!/\b(?:min-|max-)?width\b/i.test(cond)) {
      return full;
    }
    // Only convert pure width/screen media queries (skip if combined with non-container features like hover/prefers-*/pointer/orientation)
    if (/\b(hover|any-hover|pointer|any-pointer|prefers-|color-scheme|resolution|aspect-ratio|orientation|height|min-height|max-height)\b/i.test(cond)) {
      return full;
    }
    const stripped = cond
      .replace(/^(?:only\s+)?(?:screen|all)\s+and\s+/i, '')
      .replace(/\s+and\s+(?:only\s+)?(?:screen|all)\b/gi, '')
      .trim();
    if (!stripped) {
      return full;
    }
    return `@container ae-artboard ${stripped} {`;
  });
}

/**
 * Neutralize global html/body viewport-lock rules in captured CSS so multi-artboard
 * single-layer canvas scrolling/zooming works cleanly while keeping all variables and component styles.
 */
export function sanitizeCapturedCssForCanvas(css: string): string {
  let cleaned = css;
  // Remove `@import` statements that won't resolve offline inside strict CSP
  cleaned = cleaned.replace(/@import\s+(?:url\([^)]*\)|['"][^'"]*['"])[^;]*;/gi, '');
  cleaned = rewriteViewportMediaQueriesToContainer(cleaned);
  return sanitizeSafeCssForInlineStyle(cleaned);
}

interface CdpCookieRecord {
  name: string;
  value: string;
  domain?: string;
  path?: string;
  secure?: boolean;
  httpOnly?: boolean;
  sameSite?: string;
  expires?: number;
  partitionKey?: unknown;
}

const cdpOriginLocks = new Map<string, Promise<void>>();

/**
 * Derive a canonical lock key for an external Chrome CDP browser session so
 * concurrent captures pointing at the same Chrome instance via different loopback
 * aliases (e.g. `http://localhost:9222` vs `http://127.0.0.1:9222` vs `ws://[::1]:9222/...`)
 * still serialize through a single mutex queue.
 */
export function deriveCdpBrowserLockKey(browserWsUrl: string): string {
  try {
    const parsed = new URL(browserWsUrl);
    const uuidMatch = parsed.pathname.match(/^\/devtools\/browser\/([^/?#]+)$/i);
    if (uuidMatch?.[1]) {
      return `cdp-browser:${uuidMatch[1].toLowerCase()}`;
    }
    const rawHost = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const normalizedHost =
      rawHost === 'localhost' || rawHost === '127.0.0.1' || rawHost === '::1'
        ? 'loopback'
        : rawHost;
    const defaultPort = parsed.protocol === 'wss:' || parsed.protocol === 'https:' ? '443' : '80';
    const port = parsed.port || defaultPort;
    return `cdp-endpoint:${normalizedHost}:${port}${parsed.pathname}`;
  } catch {
    return browserWsUrl.trim().toLowerCase();
  }
}

async function withCdpOriginLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = cdpOriginLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = prev.then(() => current);
  cdpOriginLocks.set(key, tail);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (cdpOriginLocks.get(key) === tail) {
      cdpOriginLocks.delete(key);
    }
  }
}

function deriveDefaultCookiePath(rawCookieUrl: string): string {
  try {
    const pathname = new URL(rawCookieUrl).pathname;
    if (!pathname || !pathname.startsWith('/')) {
      return '/';
    }
    const lastSlash = pathname.lastIndexOf('/');
    if (lastSlash <= 0) {
      return '/';
    }
    return pathname.slice(0, lastSlash);
  } catch {
    return '/';
  }
}

function cookieIdentityKey(c: {
  name: string;
  domain?: string;
  path?: string;
  partitionKey?: unknown;
}): string {
  const dom = (c.domain ?? '').toLowerCase();
  const p = c.path || '/';
  const pk = c.partitionKey ? JSON.stringify(c.partitionKey) : '';
  return `${c.name}\u0000${dom}\u0000${p}\u0000${pk}`;
}

/**
 * Capture a live running web page via Chrome DevTools Protocol into a self-contained bundle.
 */
export async function captureLivePageBundle(
  input: CaptureLivePageInput,
): Promise<CapturedPageBundle> {
  const rawUrl = (input.url || '').trim();
  if (!rawUrl || (!rawUrl.startsWith('http://') && !rawUrl.startsWith('https://'))) {
    throw new Error('Capture URL must start with http:// or https://');
  }

  const targetOrigin = new URL(rawUrl).origin;
  if (input.cdpUrl?.trim()) {
    const resolvedCdpWsUrl = await resolveExternalCdpBrowserWsUrl(input.cdpUrl);
    // Serialize external CDP captures per Chrome browser instance (not per host alias or origin/port)
    // because HTTP cookies are shared across ports and loopback aliases in the same Chrome profile.
    const lockKey = deriveCdpBrowserLockKey(resolvedCdpWsUrl);
    return withCdpOriginLock(lockKey, () =>
      captureLivePageBundleInternal(input, rawUrl, targetOrigin, resolvedCdpWsUrl),
    );
  }
  return captureLivePageBundleInternal(input, rawUrl, targetOrigin, null);
}

async function captureLivePageBundleInternal(
  input: CaptureLivePageInput,
  rawUrl: string,
  targetOrigin: string,
  resolvedExternalCdpWsUrl: string | null,
): Promise<CapturedPageBundle> {
  const width = Math.max(320, Math.min(3840, Math.round(input.width ?? 1440)));
  const height = Math.max(400, Math.min(4000, Math.round(input.height ?? (width <= 480 ? 844 : 900))));
  const waitMs = Math.max(0, Math.min(15_000, Math.round(input.waitMs ?? 600)));

  let spawnedChrome: { proc: ChildProcess; browserWsUrl: string; userDataDir: string } | null = null;
  let browserClient: SimpleCdpClient | null = null;
  let pageClient: SimpleCdpClient | null = null;
  let createdTargetId: string | null = null;
  let lsScriptIdentifier: string | null = null;
  let offLsBinding: (() => void) | null = null;
  const originalLocalStorage = new Map<string, { existed: boolean; value: string | null }>();
  const savedCdpCookies = new Map<string, CdpCookieRecord>();
  const injectedCdpCookies: Array<{
    name: string;
    domain: string;
    path: string;
    partitionKey?: unknown;
  }> = [];

  try {
    let browserWsUrl: string;
    if (resolvedExternalCdpWsUrl) {
      browserWsUrl = resolvedExternalCdpWsUrl;
    } else {
      const chromePath = await findChromeExecutable();
      if (!chromePath) {
        throw new Error(
          'No Chromium/Chrome/Edge browser found for live page capture. Install Chrome or set ANTIELEMENT_CHROME_PATH.',
        );
      }
      spawnedChrome = await launchHeadlessChrome(chromePath);
      browserWsUrl = spawnedChrome.browserWsUrl;
    }

    browserClient = await SimpleCdpClient.connect(browserWsUrl);
    const created = await browserClient.send<{ targetId: string }>('Target.createTarget', {
      url: 'about:blank',
    });
    createdTargetId = created.targetId;

    const browserUrlObj = new URL(browserWsUrl);
    const pageWsUrl = `ws://${browserUrlObj.host}/devtools/page/${createdTargetId}`;
    pageClient = await SimpleCdpClient.connect(pageWsUrl);

    await pageClient.send('Page.enable');
    await pageClient.send('Runtime.enable');
    await pageClient.send('Network.enable');

    await pageClient.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: width <= 480,
    });

    const customHeaders =
      input.headers && Object.keys(input.headers).length > 0
        ? Object.entries(input.headers).filter(([k]) => k.trim().length > 0)
        : [];
    const customHeaderNamesLower = new Set(customHeaders.map(([k]) => k.toLowerCase()));

    if (input.cookies && input.cookies.length > 0) {
      let beforeCookiesByKey: Map<string, CdpCookieRecord> | null = null;
      if (input.cdpUrl) {
        let allCookiesResp: { cookies?: CdpCookieRecord[] };
        try {
          allCookiesResp = await pageClient.send<{ cookies?: CdpCookieRecord[] }>(
            'Storage.getCookies',
          );
        } catch {
          try {
            allCookiesResp = await pageClient.send<{ cookies?: CdpCookieRecord[] }>(
              'Network.getAllCookies',
            );
          } catch (err) {
            throw new Error(
              `Failed to snapshot existing browser cookies before injecting temporary cookies: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }
        beforeCookiesByKey = new Map<string, CdpCookieRecord>();
        for (const existing of allCookiesResp.cookies ?? []) {
          beforeCookiesByKey.set(cookieIdentityKey(existing), existing);
        }
      }
      for (const cookie of input.cookies as CaptureCookieInput[]) {
        const cookieUrl = cookie.url ?? rawUrl;
        const effectivePath = cookie.path ?? deriveDefaultCookiePath(cookieUrl);
        let effectiveDomain = cookie.domain?.trim() || '';
        if (!effectiveDomain) {
          try {
            effectiveDomain = new URL(cookieUrl).hostname;
          } catch {
            effectiveDomain = new URL(rawUrl).hostname;
          }
        }
        if (input.cdpUrl && beforeCookiesByKey) {
          const exactKey = cookieIdentityKey({
            name: cookie.name,
            domain: effectiveDomain,
            path: effectivePath,
          });
          const dotKey = effectiveDomain.startsWith('.')
            ? cookieIdentityKey({
                name: cookie.name,
                domain: effectiveDomain.slice(1),
                path: effectivePath,
              })
            : cookieIdentityKey({
                name: cookie.name,
                domain: `.${effectiveDomain}`,
                path: effectivePath,
              });
          const existingExact = beforeCookiesByKey.get(exactKey);
          if (existingExact && !savedCdpCookies.has(exactKey)) {
            savedCdpCookies.set(exactKey, existingExact);
          }
          const existingDot = cookie.domain ? beforeCookiesByKey.get(dotKey) : undefined;
          if (existingDot && !savedCdpCookies.has(dotKey)) {
            savedCdpCookies.set(dotKey, existingDot);
          }
        }
        await pageClient.send('Network.setCookie', {
          name: cookie.name,
          value: cookie.value,
          url: cookieUrl,
          ...(cookie.domain ? { domain: cookie.domain } : {}),
          path: effectivePath,
        });
        if (input.cdpUrl) {
          // Record the exact (name, domain, path) tuple so cleanup NEVER deletes same-name cookies on other paths
          const domainToDelete = cookie.domain
            ? cookie.domain.trim()
            : effectiveDomain;
          injectedCdpCookies.push({
            name: cookie.name,
            domain: domainToDelete,
            path: effectivePath,
          });
        }
      }
    }

    const injectedLocalStorageKeys =
      input.localStorage && Object.keys(input.localStorage).length > 0
        ? Object.keys(input.localStorage)
        : [];
    if (injectedLocalStorageKeys.length > 0) {
      const lsJson = JSON.stringify(input.localStorage);
      const originJson = JSON.stringify(targetOrigin);
      if (input.cdpUrl) {
        await pageClient.send('Runtime.addBinding', { name: '__aeCaptureOrigLs' });
        offLsBinding = pageClient.on('Runtime.bindingCalled', (params) => {
          if (params.name !== '__aeCaptureOrigLs' || typeof params.payload !== 'string') {
            return;
          }
          try {
            const parsed = JSON.parse(params.payload) as Record<
              string,
              { existed?: boolean; value?: string | null }
            >;
            for (const [k, snap] of Object.entries(parsed)) {
              if (!originalLocalStorage.has(k)) {
                originalLocalStorage.set(k, {
                  existed: Boolean(snap?.existed),
                  value: typeof snap?.value === 'string' ? snap.value : null,
                });
              }
            }
          } catch {
            // ignore malformed snapshot payload
          }
        });
      }
      const added = await pageClient.send<{ identifier?: string }>(
        'Page.addScriptToEvaluateOnNewDocument',
        {
          source: input.cdpUrl
            ? `try { if (window.location.origin === ${originJson}) { const entries = ${lsJson}; const snap = {}; for (const k of Object.keys(entries)) { const v = window.localStorage.getItem(k); snap[k] = { existed: v !== null, value: v }; } if (!window.__aeOrigLsBackup) { window.__aeOrigLsBackup = snap; } if (typeof window.__aeCaptureOrigLs === 'function') { window.__aeCaptureOrigLs(JSON.stringify(snap)); } for (const [k, v] of Object.entries(entries)) { window.localStorage.setItem(k, String(v)); } } } catch (_) {}`
            : `try { if (window.location.origin === ${originJson}) { const entries = ${lsJson}; for (const [k, v] of Object.entries(entries)) { window.localStorage.setItem(k, String(v)); } } } catch (_) {}`,
        },
      );
      lsScriptIdentifier = added.identifier ?? null;
    }

    // Optional CDP Fetch network interception: handles mockRoutes AND target-origin-scoped custom headers
    // (never leaks custom headers such as Authorization to third-party origins or cross-origin iframes).
    const mockRoutes = Array.isArray(input.mockRoutes) ? input.mockRoutes : [];
    let mockedRequestCount = 0;
    const mockedRequestUrls = new Set<string>();
    let offFetchPaused: (() => void) | null = null;
    let fetchEnabled = false;
    if (mockRoutes.length > 0 || customHeaders.length > 0) {
      await pageClient.send('Fetch.enable', {
        patterns: [{ urlPattern: '*' }],
      });
      fetchEnabled = true;
      offFetchPaused = pageClient.on('Fetch.requestPaused', (params) => {
        const requestId = String(params.requestId ?? '');
        const reqObj = (params.request ?? {}) as {
          url?: string;
          method?: string;
          headers?: Record<string, string>;
        };
        const reqUrl = String(reqObj.url ?? '');
        const reqMethod = String(reqObj.method ?? 'GET').toUpperCase();
        const reqOrigin = reqObj.headers?.Origin || reqObj.headers?.origin || '*';
        const matched =
          mockRoutes.length > 0 ? findMatchingMockRoute(mockRoutes, reqUrl, reqMethod) : null;

        if (!matched) {
          let isSameTargetOrigin = false;
          if (customHeaders.length > 0) {
            try {
              isSameTargetOrigin = new URL(reqUrl).origin === targetOrigin;
            } catch {
              isSameTargetOrigin = false;
            }
          }
          if (isSameTargetOrigin && customHeaders.length > 0) {
            const existingHeaders = Object.entries(reqObj.headers ?? {}).filter(
              ([k]) => !customHeaderNamesLower.has(k.toLowerCase()),
            );
            const mergedHeaders = [
              ...existingHeaders.map(([name, value]) => ({ name, value: String(value) })),
              ...customHeaders.map(([name, value]) => ({ name, value: String(value) })),
            ];
            void pageClient
              ?.send('Fetch.continueRequest', { requestId, headers: mergedHeaders })
              .catch(() => {});
          } else {
            void pageClient?.send('Fetch.continueRequest', { requestId }).catch(() => {});
          }
          return;
        }

        if (reqMethod === 'OPTIONS') {
          void pageClient
            ?.send('Fetch.fulfillRequest', {
              requestId,
              responseCode: 204,
              responseHeaders: [
                { name: 'Access-Control-Allow-Origin', value: reqOrigin },
                { name: 'Access-Control-Allow-Methods', value: 'GET,POST,PUT,PATCH,DELETE,OPTIONS' },
                {
                  name: 'Access-Control-Allow-Headers',
                  value:
                    reqObj.headers?.['Access-Control-Request-Headers'] ||
                    reqObj.headers?.['access-control-request-headers'] ||
                    'Authorization, Content-Type, X-Requested-With',
                },
                { name: 'Access-Control-Allow-Credentials', value: 'true' },
              ],
              body: '',
            })
            .catch(() => {});
          return;
        }

        mockedRequestCount += 1;
        mockedRequestUrls.add(`${reqMethod} ${reqUrl}`);
        const isStringBody = typeof matched.body === 'string';
        const bodyText = isStringBody
          ? (matched.body as string)
          : JSON.stringify(matched.body ?? null);
        const contentType =
          matched.contentType ||
          (isStringBody ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8');
        const headersMap: Record<string, string> = {
          'Content-Type': contentType,
          'Access-Control-Allow-Origin': reqOrigin,
          'Access-Control-Allow-Credentials': 'true',
          ...(matched.headers ?? {}),
        };
        const responseHeaders = Object.entries(headersMap).map(([name, value]) => ({
          name,
          value: String(value),
        }));

        void pageClient
          ?.send('Fetch.fulfillRequest', {
            requestId,
            responseCode: matched.status ?? 200,
            responseHeaders,
            body: Buffer.from(bodyText, 'utf8').toString('base64'),
          })
          .catch(() => {});
      });
    }

    // Track in-flight network requests, unmocked XHR/Fetch API calls, failed calls, and runtime page errors
    let inFlight = 0;
    let idleTimer: NodeJS.Timeout | null = null;
    let resolveIdle: (() => void) | null = null;
    const reqInfoById = new Map<
      string,
      { url: string; method: string; resourceType: string }
    >();
    const unmockedApiByKey = new Map<
      string,
      { method: string; url: string; status?: number; reason?: string }
    >();
    const failedRequests: Array<{ method: string; url: string; reason: string }> = [];
    const pageErrors: string[] = [];

    const recordUnmockedApi = (
      method: string,
      url: string,
      update?: { status?: number; reason?: string },
    ) => {
      if (method === 'OPTIONS') return;
      const key = `${method} ${url}`;
      if (mockedRequestUrls.has(key)) return;
      if (!unmockedApiByKey.has(key) && unmockedApiByKey.size >= 30) return;
      const prev = unmockedApiByKey.get(key) ?? { method, url };
      unmockedApiByKey.set(key, {
        ...prev,
        ...(update?.status !== undefined ? { status: update.status } : {}),
        ...(update?.reason !== undefined ? { reason: update.reason } : {}),
      });
    };

    const bumpIdle = () => {
      if (idleTimer) clearTimeout(idleTimer);
      if (inFlight <= 0 && resolveIdle) {
        idleTimer = setTimeout(() => {
          resolveIdle?.();
        }, 350);
      }
    };

    const offReq = pageClient.on('Network.requestWillBeSent', (params) => {
      inFlight += 1;
      const reqId = String(params.requestId ?? '');
      const reqObj = (params.request ?? {}) as { url?: string; method?: string };
      const resourceType = String(params.type ?? '');
      if (reqId && reqObj.url) {
        const method = String(reqObj.method ?? 'GET').toUpperCase();
        const url = String(reqObj.url);
        reqInfoById.set(reqId, { url, method, resourceType });
        if (resourceType === 'XHR' || resourceType === 'Fetch') {
          recordUnmockedApi(method, url);
        }
      }
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
    });

    const offResp = pageClient.on('Network.responseReceived', (params) => {
      const resp = (params.response ?? {}) as { status?: number; url?: string };
      const reqId = String(params.requestId ?? '');
      const info = reqInfoById.get(reqId);
      const resourceType = String(params.type ?? info?.resourceType ?? '');
      const method = info?.method ?? 'GET';
      const url = String(resp.url ?? info?.url ?? '');
      if (resourceType === 'XHR' || resourceType === 'Fetch') {
        recordUnmockedApi(method, url, {
          ...(typeof resp.status === 'number' ? { status: resp.status } : {}),
          ...(typeof resp.status === 'number' && resp.status >= 400
            ? { reason: `HTTP ${resp.status}` }
            : {}),
        });
      }
      if (typeof resp.status === 'number' && resp.status >= 400 && failedRequests.length < 30) {
        failedRequests.push({
          method,
          url,
          reason: `HTTP ${resp.status}`,
        });
      }
    });

    const offDone = pageClient.on('Network.loadingFinished', () => {
      inFlight = Math.max(0, inFlight - 1);
      bumpIdle();
    });

    const offFail = pageClient.on('Network.loadingFailed', (params) => {
      inFlight = Math.max(0, inFlight - 1);
      const reqId = String(params.requestId ?? '');
      const info = reqInfoById.get(reqId);
      if (info && !params.canceled) {
        const reason = String(params.errorText || 'NetworkError');
        if (info.resourceType === 'XHR' || info.resourceType === 'Fetch') {
          recordUnmockedApi(info.method, info.url, { reason });
        }
        if (failedRequests.length < 30) {
          failedRequests.push({
            method: info.method,
            url: info.url,
            reason,
          });
        }
      }
      bumpIdle();
    });

    const offExc = pageClient.on('Runtime.exceptionThrown', (params) => {
      const details = (params.exceptionDetails ?? {}) as {
        text?: string;
        exception?: { description?: string };
      };
      const msg = details.exception?.description || details.text;
      if (msg && pageErrors.length < 15) {
        pageErrors.push(String(msg).slice(0, 300));
      }
    });

    const loadEventPromise = new Promise<void>((resolve) => {
      const offLoad = pageClient!.on('Page.loadEventFired', () => {
        offLoad();
        resolve();
      });
      setTimeout(() => {
        offLoad();
        resolve();
      }, 15_000);
    });

    const navResult = await pageClient.send<{ errorText?: string }>('Page.navigate', {
      url: rawUrl,
    });
    if (navResult.errorText) {
      throw new Error(`Navigation to "${rawUrl}" failed: ${navResult.errorText}`);
    }

    await loadEventPromise;

    // Wait for brief network idle (bounded to 4s)
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolveIdle = null;
        if (idleTimer) clearTimeout(idleTimer);
        clearTimeout(hardTimer);
        resolve();
      };
      resolveIdle = done;
      const hardTimer = setTimeout(done, 4000);
      bumpIdle();
    });

    // Optional waitForSelector — keep Fetch mock interception & network diagnostics active
    // so lazy-mounted components and secondary queries are still fulfilled cleanly!
    // If waitForSelector times out, do NOT throw before checking whether the page hit an auth wall.
    let waitForSelectorTimedOut = false;
    if (input.waitForSelector?.trim()) {
      const selJson = JSON.stringify(input.waitForSelector.trim());
      const waitSelResult = await pageClient.send<{
        result?: { value?: boolean };
        exceptionDetails?: { text?: string };
      }>('Runtime.evaluate', {
        expression: `(async () => {
          const sel = ${selJson};
          const deadline = Date.now() + 10000;
          while (Date.now() < deadline) {
            if (document.querySelector(sel)) return true;
            await new Promise(r => setTimeout(r, 120));
          }
          return Boolean(document.querySelector(sel));
        })()`,
        awaitPromise: true,
        returnByValue: true,
      });
      if (!waitSelResult.result?.value) {
        waitForSelectorTimedOut = true;
      }
    }

    // Wait for web fonts & animations/charts to settle (Fetch interception still active)
    await pageClient.send('Runtime.evaluate', {
      expression: `(async () => {
        if (document.fonts && document.fonts.ready) {
          await Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 2000))]);
        }
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        if (${waitMs} > 0) {
          await new Promise(r => setTimeout(r, ${waitMs}));
        }
      })()`,
      awaitPromise: true,
      returnByValue: true,
    });

    // Disable Fetch interception cleanly right before snapshotting DOM
    offReq();
    offResp();
    offDone();
    offFail();
    offExc();
    if (fetchEnabled) {
      await pageClient.send('Fetch.disable').catch(() => {});
      fetchEnabled = false;
    }
    offFetchPaused?.();

    const evalResp = await pageClient.send<{
      result?: { value?: RawCapturedPagePayload };
      exceptionDetails?: { text?: string; exception?: { description?: string } };
    }>('Runtime.evaluate', {
      expression: buildCaptureBrowserScript({
        selector: input.selector,
        excludeSelectors: input.excludeSelectors,
      }),
      awaitPromise: true,
      returnByValue: true,
    });

    if (evalResp.exceptionDetails) {
      const detail =
        evalResp.exceptionDetails.exception?.description ||
        evalResp.exceptionDetails.text ||
        'Unknown evaluation error';
      throw new Error(`Capture script failed on "${rawUrl}": ${detail}`);
    }

    const payload = evalResp.result?.value;
    if (!payload || typeof payload.rootHtml !== 'string') {
      throw new Error(`Capture script returned an empty payload for "${rawUrl}".`);
    }

    const isAuthRedirect =
      input.allowAuthPage !== true && detectAuthWall(rawUrl, payload).isAuthWall;

    if (payload.selectorNotFound && !isAuthRedirect) {
      throw new Error(`Capture selector "${input.selector}" matched no elements on the page.`);
    }

    if (waitForSelectorTimedOut && !isAuthRedirect) {
      throw new Error(
        `waitForSelector "${input.waitForSelector}" did not appear on "${rawUrl}" within 10s.`,
      );
    }

    const warnings = [...(payload.warnings || [])];
    const assetBudget = { bytes: MAX_TOTAL_INLINE_BYTES };
    const inlinedRootHtml = redactPasswordInputsInHtml(
      await inlineImagesInHtml(payload.rootHtml, assetBudget, warnings),
    );
    const inlinedCss = sanitizeCapturedCssForCanvas(
      await inlineCssAssets(payload.capturedCss, payload.externalStylesheetUrls || [], assetBudget, warnings),
    );

    const unmockedApiRequests = Array.from(unmockedApiByKey.values()).filter(
      (entry) => !mockedRequestUrls.has(`${entry.method} ${entry.url}`),
    );
    const hasDiagnostics =
      failedRequests.length > 0 || unmockedApiRequests.length > 0 || pageErrors.length > 0;

    return {
      payload,
      inlinedCss,
      inlinedRootHtml,
      warnings,
      mockedRequestCount,
      ...(hasDiagnostics
        ? {
            networkDiagnostics: {
              failedRequests,
              ...(unmockedApiRequests.length > 0 ? { unmockedApiRequests } : {}),
              pageErrors,
            },
          }
        : {}),
    };
  } finally {
    // When attached to a user's persistent Chrome via cdpUrl, ALWAYS restore mutated localStorage
    // and cookies before closing the temporary tab (on success, error, or cross-origin redirect).
    if (input.cdpUrl && pageClient) {
      try {
        if (lsScriptIdentifier) {
          await pageClient
            .send('Page.removeScriptToEvaluateOnNewDocument', {
              identifier: lsScriptIdentifier,
            })
            .catch(() => {});
        }
        offLsBinding?.();
        if (
          input.localStorage &&
          Object.keys(input.localStorage).length > 0
        ) {
          if (originalLocalStorage.size === 0) {
            // Fallback: read in-page backup if binding delivery raced with an early error
            const backupResp = await pageClient
              .send<{
                result?: {
                  value?: Record<string, { existed?: boolean; value?: string | null }>;
                };
              }>('Runtime.evaluate', {
                expression: `(() => { try { return window.location.origin === ${JSON.stringify(targetOrigin)} ? (window.__aeOrigLsBackup || null) : null; } catch (_) { return null; } })()`,
                returnByValue: true,
              })
              .catch(() => ({ result: undefined }));
            const backup = backupResp.result?.value;
            if (backup && typeof backup === 'object') {
              for (const [k, snap] of Object.entries(backup)) {
                originalLocalStorage.set(k, {
                  existed: Boolean(snap?.existed),
                  value: typeof snap?.value === 'string' ? snap.value : null,
                });
              }
            }
          }
          if (originalLocalStorage.size > 0) {
            const restoreEntries = Array.from(originalLocalStorage.entries()).map(([k, snap]) => ({
              key: k,
              existed: snap.existed,
              value: snap.value,
            }));
            const restoreExpr = `(() => {
              try {
                if (window.location.origin !== ${JSON.stringify(targetOrigin)}) return false;
                for (const item of ${JSON.stringify(restoreEntries)}) {
                  if (item.existed && item.value !== null) {
                    window.localStorage.setItem(item.key, item.value);
                  } else {
                    window.localStorage.removeItem(item.key);
                  }
                }
                return true;
              } catch (_) {
                return false;
              }
            })()`;
            const directRestore = await pageClient
              .send<{ result?: { value?: boolean } }>('Runtime.evaluate', {
                expression: restoreExpr,
                returnByValue: true,
              })
              .catch(() => ({ result: { value: false } }));

            if (!directRestore.result?.value) {
              // Page redirected cross-origin or failed to render: fulfill a synthetic same-origin
              // blank document locally via CDP Fetch (zero requests to the target server) so we can
              // still restore the user's exact pre-existing localStorage on targetOrigin.
              const syntheticUrl = `${targetOrigin}/__ae_restore_ls`;
              let offRestoreFetch: (() => void) | null = null;
              try {
                await pageClient.send('Fetch.enable', {
                  patterns: [{ urlPattern: `${syntheticUrl}*` }],
                });
                offRestoreFetch = pageClient.on('Fetch.requestPaused', (params) => {
                  const reqId = String(params.requestId ?? '');
                  void pageClient
                    ?.send('Fetch.fulfillRequest', {
                      requestId: reqId,
                      responseCode: 200,
                      responseHeaders: [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }],
                      body: Buffer.from('<!doctype html><html><body></body></html>', 'utf8').toString('base64'),
                    })
                    .catch(() => {});
                });
                const restoreLoadPromise = new Promise<void>((resolve) => {
                  const offLoad = pageClient!.on('Page.loadEventFired', () => {
                    offLoad();
                    resolve();
                  });
                  setTimeout(() => {
                    offLoad();
                    resolve();
                  }, 3000);
                });
                await pageClient.send('Page.navigate', { url: syntheticUrl });
                await restoreLoadPromise;
                await pageClient.send('Runtime.evaluate', {
                  expression: restoreExpr,
                  returnByValue: true,
                });
              } catch {
                // ignore restore fallback errors
              } finally {
                offRestoreFetch?.();
                await pageClient.send('Fetch.disable').catch(() => {});
              }
            }
          }
        }
        if (injectedCdpCookies.length > 0) {
          for (const injected of injectedCdpCookies) {
            await pageClient
              .send('Network.deleteCookies', {
                name: injected.name,
                domain: injected.domain,
                path: injected.path,
                ...(injected.partitionKey ? { partitionKey: injected.partitionKey } : {}),
              })
              .catch(() => {});
          }
          for (const orig of savedCdpCookies.values()) {
            await pageClient
              .send('Network.setCookie', {
                name: orig.name,
                value: orig.value,
                ...(orig.domain ? { domain: orig.domain } : { url: rawUrl }),
                path: orig.path || '/',
                ...(typeof orig.secure === 'boolean' ? { secure: orig.secure } : {}),
                ...(typeof orig.httpOnly === 'boolean' ? { httpOnly: orig.httpOnly } : {}),
                ...(orig.sameSite ? { sameSite: orig.sameSite } : {}),
                ...(typeof orig.expires === 'number' && orig.expires > 0
                  ? { expires: orig.expires }
                  : {}),
                ...(orig.partitionKey ? { partitionKey: orig.partitionKey } : {}),
              })
              .catch(() => {});
          }
        }
      } catch {
        // ignore cleanup errors on persistent CDP session
      }
    }
    pageClient?.close();
    if (browserClient && createdTargetId) {
      await browserClient
        .send('Target.closeTarget', { targetId: createdTargetId })
        .catch(() => {});
    }
    browserClient?.close();
    if (spawnedChrome) {
      try {
        spawnedChrome.proc.kill('SIGTERM');
      } catch {
        // ignore
      }
      setTimeout(() => {
        try {
          spawnedChrome?.proc.kill('SIGKILL');
        } catch {
          // ignore
        }
      }, 1000).unref?.();
      await fs.rm(spawnedChrome.userDataDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

/**
 * Assemble a complete, self-contained single-layer Antielement Design Artifact HTML
 * from a captured live page bundle, with optional side-by-side editable Proposal frame.
 */
export function buildCapturedArtifactHtml(options: {
  bundle: CapturedPageBundle;
  artifactTitle: string;
  baselineFrameId: string;
  baselineFrameTitle: string;
  baselineFrameNote: string;
  createProposalFrame: boolean;
  proposalFrameId: string;
  proposalFrameTitle: string;
  proposalFrameNote: string;
  width: number;
  height: number;
}): string {
  const { payload, inlinedCss, inlinedRootHtml } = options.bundle;
  const frameClasses = [payload.htmlClass, payload.bodyClass]
    .map((s) => s.trim())
    .filter(Boolean)
    .join(' ');
  const combinedInlineStyle = [
    payload.htmlStyle,
    payload.bodyStyle,
    `background-color: ${payload.bodyComputed.backgroundColor}`,
    `color: ${payload.bodyComputed.color}`,
    `font-family: ${payload.bodyComputed.fontFamily}`,
    `font-size: ${payload.bodyComputed.fontSize}`,
    `line-height: ${payload.bodyComputed.lineHeight}`,
  ]
    .map((s) => s.trim().replace(/;+$/, ''))
    .filter(Boolean)
    .join('; ');

  const effectiveHeight = Math.max(
    options.height,
    Math.min(8000, Math.round(payload.scrollHeight || options.height)),
  );

  const renderFrame = (
    frameId: string,
    title: string,
    note: string,
    role: 'baseline' | 'proposal',
  ) => {
    const classAttr = frameClasses ? ` class="${escapeHtmlAttr(frameClasses)}"` : '';
    return `<section data-ae-frame="${escapeHtmlAttr(frameId)}" data-title="${escapeHtmlAttr(title)}" data-note="${escapeHtmlAttr(note)}" data-width="${options.width}" data-height="${effectiveHeight}" data-ae-captured="1" data-ae-capture-role="${role}" data-ae-captured-url="${escapeHtmlAttr(payload.finalUrl)}"${classAttr} style="${escapeHtmlAttr(combinedInlineStyle)}">\n${inlinedRootHtml}\n</section>`;
  };

  const framesHtml = options.createProposalFrame
    ? [
        renderFrame(
          options.baselineFrameId,
          options.baselineFrameTitle,
          options.baselineFrameNote,
          'baseline',
        ),
        renderFrame(
          options.proposalFrameId,
          options.proposalFrameTitle,
          options.proposalFrameNote,
          'proposal',
        ),
      ].join('\n\n')
    : renderFrame(
        options.baselineFrameId,
        options.baselineFrameTitle,
        options.baselineFrameNote,
        'baseline',
      );

  const containmentCss = `
/* Antielement captured-frame containment */
[data-ae-frame][data-ae-captured="1"] {
  position: relative;
  width: 100%;
  min-height: 100%;
  container: ae-artboard / inline-size;
  transform: translateZ(0);
  isolation: isolate;
  overflow-x: clip;
}
[data-ae-frame][data-ae-captured="1"] [data-ae-was-fixed="1"] {
  position: absolute !important;
}
[data-ae-frame][data-ae-captured="1"] [data-ae-scroll-expand="1"] {
  height: auto !important;
  max-height: none !important;
  overflow-y: visible !important;
}
`.trim();

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="ae-tailwind" content="workspace" />
  <title>${escapeHtmlAttr(options.artifactTitle)}</title>
  <style id="ae-captured-css" data-ae-captured-css="1">
${inlinedCss}
  </style>
  <style id="ae-captured-containment" data-ae-captured-containment="1">
${containmentCss}
  </style>
</head>
<body>
${framesHtml}
<script>
  const TWEAK_DEFAULTS = /*EDITMODE-BEGIN*/{
    "accentColor": "#339CFF",
    "density": 1
  }/*EDITMODE-END*/;
  const tweakState = Object.assign({}, TWEAK_DEFAULTS);
  function applyTweaks() {
    document.documentElement.style.setProperty('--ae-tweak-accent', String(tweakState.accentColor || '#339CFF'));
    document.documentElement.style.setProperty('--ae-tweak-density', String(tweakState.density ?? 1));
  }
  window.addEventListener('message', (event) => {
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === '__activate_edit_mode' || msg.type === '__deactivate_edit_mode') {
      // Handled by studio host
    }
  });
  window.addEventListener('antielement:tweaks', (event) => {
    Object.assign(tweakState, event.detail || {});
    applyTweaks();
  });
  window.parent.postMessage({ type: '__edit_mode_available' }, '*');
  applyTweaks();
</script>
</body>
</html>
`;
}

function globMatchUrl(pattern: string, url: string): boolean {
  const cleanPattern = pattern.trim();
  if (!cleanPattern) return false;
  if (!cleanPattern.includes('*')) {
    return url.includes(cleanPattern);
  }
  const escaped = cleanPattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`, 'i').test(url);
}

export function findMatchingMockRoute(
  routes: CaptureMockRouteInput[],
  url: string,
  method: string,
): CaptureMockRouteInput | null {
  const upperMethod = method.toUpperCase();
  for (const route of routes) {
    if (!globMatchUrl(route.urlPattern, url)) continue;
    if (upperMethod === 'OPTIONS') {
      return route;
    }
    if (route.method && route.method.trim().toUpperCase() !== upperMethod) {
      continue;
    }
    return route;
  }
  return null;
}

const AUTH_PATH_SEGMENT_RE = /(?:^|\/)(?:login|log-in|signin|sign-in|auth|sso|oauth)(?:\/|$)/i;

/**
 * Detect whether capturing a target URL landed on a login/authentication gate instead of the intended page.
 */
export function detectAuthWall(
  requestedUrl: string,
  payload: Pick<RawCapturedPagePayload, 'finalUrl' | 'hasPasswordForm' | 'rootHtml'>,
): { isAuthWall: boolean; reason?: string } {
  let reqPath = '';
  let finalPath = '';
  try {
    reqPath = new URL(requestedUrl).pathname;
  } catch {
    reqPath = requestedUrl;
  }
  try {
    finalPath = new URL(payload.finalUrl).pathname;
  } catch {
    finalPath = payload.finalUrl;
  }

  // If the caller explicitly asked to capture a login/auth page, allow it.
  if (AUTH_PATH_SEGMENT_RE.test(reqPath)) {
    return { isAuthWall: false };
  }

  if (AUTH_PATH_SEGMENT_RE.test(finalPath)) {
    return {
      isAuthWall: true,
      reason: `Redirected from "${reqPath || '/'}" to authentication route "${finalPath}".`,
    };
  }

  if (payload.hasPasswordForm && payload.rootHtml.length < 40_000) {
    return {
      isAuthWall: true,
      reason: 'Rendered page appears to be a password login gate.',
    };
  }

  return { isAuthWall: false };
}

/**
 * Normalize and inline assets for a raw snapshot pushed directly from an already-logged-in browser tab.
 */
export async function processCapturedSnapshot(
  snapshot: CaptureSnapshotPayload,
): Promise<CapturedPageBundle> {
  if (!snapshot || typeof snapshot.rootHtml !== 'string') {
    throw new Error('Snapshot payload must include rootHtml.');
  }

  const normalized: RawCapturedPagePayload = {
    pageTitle: snapshot.pageTitle || 'Captured Page',
    finalUrl: snapshot.finalUrl || 'http://localhost/',
    viewportWidth: snapshot.viewportWidth || 1440,
    viewportHeight: snapshot.viewportHeight || 900,
    scrollHeight: snapshot.scrollHeight || snapshot.viewportHeight || 900,
    htmlClass: snapshot.htmlClass || '',
    htmlStyle: snapshot.htmlStyle || '',
    bodyClass: snapshot.bodyClass || '',
    bodyStyle: snapshot.bodyStyle || '',
    bodyComputed: snapshot.bodyComputed || {
      backgroundColor: '#ffffff',
      color: '#111827',
      fontFamily: 'system-ui, sans-serif',
      fontSize: '14px',
      lineHeight: '1.5',
    },
    capturedCss: snapshot.capturedCss || '',
    externalStylesheetUrls: Array.isArray(snapshot.externalStylesheetUrls)
      ? snapshot.externalStylesheetUrls
      : [],
    rootHtml: snapshot.rootHtml,
    dcIdCount: snapshot.dcIdCount ?? 0,
    sourceMappedCount: snapshot.sourceMappedCount ?? 0,
    warnings: Array.isArray(snapshot.warnings) ? [...snapshot.warnings] : [],
    hasPasswordForm: Boolean(snapshot.hasPasswordForm),
  };

  const warnings = [...normalized.warnings];
  const assetBudget = { bytes: MAX_TOTAL_INLINE_BYTES };
  const inlinedRootHtml = redactPasswordInputsInHtml(
    await inlineImagesInHtml(normalized.rootHtml, assetBudget, warnings),
  );
  const inlinedCss = sanitizeCapturedCssForCanvas(
    await inlineCssAssets(
      normalized.capturedCss,
      normalized.externalStylesheetUrls,
      assetBudget,
      warnings,
    ),
  );

  return {
    payload: normalized,
    inlinedCss,
    inlinedRootHtml,
    warnings,
    mockedRequestCount: 0,
  };
}

/**
 * Standalone browser script served at GET /capture-client.js on the local loopback Daemon.
 * Lets developers capture any already-logged-in browser tab (Chrome/Arc/Edge/Antigravity preview)
 * directly to the local Daemon over 127.0.0.1 without passing large DOM through LLM tokens
 * or touching browser cookies/Keychain.
 */
export function buildStandaloneCaptureClientScript(daemonBaseUrl: string): string {
  const captureExpr = buildCaptureBrowserScript({});
  const baseJson = JSON.stringify(daemonBaseUrl.replace(/\/$/, ''));
  return `/* Antielement Design Local Capture Client (loopback-only) */
(function () {
  var DAEMON_BASE = ${baseJson};
  async function capturePageSnapshot() {
    return await ${captureExpr};
  }
  async function captureToStudio(opts) {
    if (!opts || !opts.projectId || !opts.artifactId) {
      throw new Error('captureToStudio requires { projectId, artifactId }');
    }
    var snapshot = await capturePageSnapshot();
    var endpoint = DAEMON_BASE + '/api/projects/' + encodeURIComponent(opts.projectId) +
      '/artifacts/' + encodeURIComponent(opts.artifactId) + '/capture-snapshot';
    var res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        snapshot: snapshot,
        title: opts.title,
        frameId: opts.frameId,
        frameTitle: opts.frameTitle,
        createProposalFrame: opts.createProposalFrame,
        proposalFrameId: opts.proposalFrameId,
        lockBaseline: opts.lockBaseline,
        width: opts.width,
        height: opts.height,
        compileTailwind: opts.compileTailwind,
        openInStudio: opts.openInStudio !== false,
        onConflict: opts.onConflict || 'unique',
      }),
    });
    var data = await res.json().catch(function () { return {}; });
    if (!res.ok) {
      throw new Error(data.error || ('Capture upload failed (HTTP ' + res.status + ')'));
    }
    return data;
  }
  window.__aeCapturePageSnapshot = capturePageSnapshot;
  window.__aeCaptureToStudio = captureToStudio;
  window.__antielementCapture = captureToStudio;
})();
`;
}

/**
 * Interactive Shadow-DOM floating capture picker served at GET /capture-picker.js.
 * Triggered by the user's one-click bookmarklet on any local http://localhost page:
 * lists projects from the local loopback Daemon, captures the live DOM/CSS in-place
 * (excluding itself via data-ae-ignore="1"), and uploads straight to 127.0.0.1.
 */
export function buildCapturePickerScript(daemonBaseUrl: string): string {
  const captureExpr = buildCaptureBrowserScript({});
  const baseJson = JSON.stringify(daemonBaseUrl.replace(/\/$/, ''));
  return `/* Antielement Design One-Click Bookmarklet Picker (loopback-only) */
(function () {
  var EXISTING_ID = 'ae-capture-picker-host';
  var existing = document.getElementById(EXISTING_ID);
  if (existing) {
    existing.remove();
    return;
  }

  var DEFAULT_BASE = ${baseJson};
  var FALLBACK_PORTS = [];
  for (var fp = 47821; fp <= 47841; fp++) FALLBACK_PORTS.push(fp);

  function toSlug(raw, fallback) {
    var s = String(raw || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48);
    return s || fallback;
  }

  async function resolveDaemonBase() {
    var candidates = [DEFAULT_BASE];
    for (var i = 0; i < FALLBACK_PORTS.length; i++) {
      var u = 'http://127.0.0.1:' + FALLBACK_PORTS[i];
      if (candidates.indexOf(u) === -1) candidates.push(u);
    }
    for (var j = 0; j < candidates.length; j++) {
      try {
        var r = await fetch(candidates[j] + '/healthz', { cache: 'no-store' });
        if (r.ok) {
          var d = await r.json();
          if (d && d.ok === true && d.service === 'antielement-daemon') return candidates[j];
        }
      } catch (_e) {}
    }
    return null;
  }

  var host = document.createElement('div');
  host.id = EXISTING_ID;
  host.setAttribute('data-ae-ignore', '1');
  host.style.cssText = 'position:fixed;top:16px;right:16px;z-index:2147483647;';
  var shadow = host.attachShadow({ mode: 'open' });

  var defaultSlug = toSlug(window.location.pathname.split('/').filter(Boolean).pop() || document.title, 'live-capture');
  var defaultTitle = (document.title || window.location.pathname || 'Captured Page').trim().slice(0, 80);

  shadow.innerHTML =
    '<style>' +
    '*{box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif;}' +
    '.card{width:336px;background:#fff;color:#111827;border:1px solid rgba(17,24,39,0.12);border-radius:14px;box-shadow:0 16px 40px rgba(0,0,0,0.16);overflow:hidden;}' +
    '.head{display:flex;align-items:center;justify-content:space-between;padding:12px 14px;border-bottom:1px solid rgba(17,24,39,0.08);background:#fafafa;}' +
    '.title{font-size:13px;font-weight:600;display:flex;align-items:center;gap:6px;}' +
    '.dot{width:8px;height:8px;border-radius:999px;background:#10b981;}' +
    '.close{border:none;background:transparent;color:#6b7280;font-size:16px;line-height:1;cursor:pointer;padding:2px 6px;border-radius:6px;}' +
    '.close:hover{background:#f3f4f6;color:#111827;}' +
    '.body{padding:12px 14px;display:flex;flex-direction:column;gap:10px;}' +
    'label{display:flex;flex-direction:column;gap:4px;font-size:11.5px;color:#4b5563;font-weight:500;}' +
    'select,input[type=text]{width:100%;height:32px;padding:0 10px;border:1px solid #d1d5db;border-radius:8px;font-size:12.5px;color:#111827;background:#fff;outline:none;}' +
    'select:focus,input[type=text]:focus{border-color:#111827;}' +
    '.row{display:flex;align-items:center;gap:8px;font-size:12px;color:#374151;cursor:pointer;user-select:none;}' +
    '.btn{width:100%;height:34px;border:none;border-radius:9px;background:#111827;color:#fff;font-size:12.5px;font-weight:600;cursor:pointer;}' +
    '.btn:hover{background:#1f2937;}' +
    '.btn:disabled{opacity:0.55;cursor:not-allowed;}' +
    '.msg{font-size:11.5px;line-height:1.45;padding:7px 9px;border-radius:8px;display:none;}' +
    '.msg.ok{display:block;background:#ecfdf5;color:#065f46;border:1px solid #a7f3d0;}' +
    '.msg.err{display:block;background:#fef2f2;color:#991b1b;border:1px solid #fecaca;}' +
    '.foot{font-size:10.5px;color:#6b7280;line-height:1.4;border-top:1px solid rgba(17,24,39,0.06);padding:8px 14px;background:#fafafa;}' +
    '</style>' +
    '<div class="card">' +
      '<div class="head"><div class="title"><span class="dot" id="ae-dot"></span>Antielement Capture</div><button class="close" id="ae-close" type="button" title="Close">×</button></div>' +
      '<div class="body">' +
        '<label>Project<select id="ae-project"><option value="">Connecting to local Daemon…</option></select></label>' +
        '<label>Artifact ID<input id="ae-artifact" type="text" /></label>' +
        '<label>Title<input id="ae-title" type="text" /></label>' +
        '<label class="row"><input id="ae-proposal" type="checkbox" checked /><span>Lock baseline + clone editable proposal</span></label>' +
        '<button class="btn" id="ae-go" type="button" disabled>Capture to Canvas</button>' +
        '<div class="msg" id="ae-msg"></div>' +
      '</div>' +
      '<div class="foot">Loopback-only (127.0.0.1). Runs only when clicked; never reads system cookies or Keychain.</div>' +
    '</div>';

  document.documentElement.appendChild(host);

  var projSel = shadow.getElementById('ae-project');
  var artInput = shadow.getElementById('ae-artifact');
  var titleInput = shadow.getElementById('ae-title');
  var propCheck = shadow.getElementById('ae-proposal');
  var goBtn = shadow.getElementById('ae-go');
  var msgBox = shadow.getElementById('ae-msg');
  var dotEl = shadow.getElementById('ae-dot');
  var closeBtn = shadow.getElementById('ae-close');

  artInput.value = defaultSlug;
  titleInput.value = defaultTitle;

  function showMsg(kind, text) {
    msgBox.className = 'msg ' + kind;
    msgBox.textContent = text;
  }

  function cleanup() {
    window.removeEventListener('keydown', onKey);
    host.remove();
  }
  function onKey(e) {
    if (e.key === 'Escape') cleanup();
  }
  closeBtn.addEventListener('click', cleanup);
  window.addEventListener('keydown', onKey);

  var activeBase = null;
  var busy = false;

  (async function init() {
    activeBase = await resolveDaemonBase();
    if (!activeBase) {
      dotEl.style.background = '#ef4444';
      projSel.innerHTML = '<option value="">Daemon offline</option>';
      showMsg('err', 'Antielement Design Daemon is not running. Open the desktop app first.');
      return;
    }
    try {
      var res = await fetch(activeBase + '/api/projects', { cache: 'no-store' });
      var data = await res.json();
      var list = Array.isArray(data.projects) ? data.projects : [];
      projSel.innerHTML = '';
      if (list.length === 0) {
        projSel.innerHTML = '<option value="">No projects yet (create one in Antielement)</option>';
        showMsg('err', 'Create a project in Antielement Design first.');
        return;
      }
      var lastPid = '';
      try { lastPid = sessionStorage.getItem('__ae_last_project') || ''; } catch (_e) {}
      list.forEach(function (p) {
        var opt = document.createElement('option');
        opt.value = p.id;
        opt.textContent = p.name + ' (' + p.id + ')';
        if (p.id === lastPid) opt.selected = true;
        projSel.appendChild(opt);
      });
      goBtn.disabled = false;
    } catch (err) {
      dotEl.style.background = '#ef4444';
      showMsg('err', 'Failed to load projects: ' + (err && err.message ? err.message : String(err)));
    }
  })();

  goBtn.addEventListener('click', async function () {
    if (busy || !activeBase) return;
    var projectId = projSel.value;
    var artifactId = toSlug(artInput.value, 'live-capture');
    if (!projectId) {
      showMsg('err', 'Select a target project.');
      return;
    }
    busy = true;
    goBtn.disabled = true;
    goBtn.textContent = 'Capturing…';
    msgBox.className = 'msg';
    try {
      try { sessionStorage.setItem('__ae_last_project', projectId); } catch (_e) {}
      var snapshot = await ${captureExpr};
      var endpoint = activeBase + '/api/projects/' + encodeURIComponent(projectId) +
        '/artifacts/' + encodeURIComponent(artifactId) + '/capture-snapshot';
      var res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          snapshot: snapshot,
          title: titleInput.value.trim() || defaultTitle,
          createProposalFrame: Boolean(propCheck.checked),
          lockBaseline: Boolean(propCheck.checked),
          openInStudio: true,
          onConflict: 'unique',
        }),
      });
      var data = await res.json().catch(function () { return {}; });
      if (!res.ok) {
        throw new Error(data.error || ('HTTP ' + res.status));
      }
      var savedId = data.artifactId || artifactId;
      showMsg('ok', 'Captured to ' + projectId + ' / ' + savedId + (data.tailwindCompiled ? ' (Tailwind compiled)' : '') + '. Opened in Antielement Design.');
      goBtn.textContent = 'Captured ✓';
      setTimeout(cleanup, 1800);
    } catch (err) {
      showMsg('err', err && err.message ? err.message : String(err));
      goBtn.disabled = false;
      goBtn.textContent = 'Capture to Canvas';
      busy = false;
    }
  });
})();
`;
}
