import fsSync from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type { MotionInspectResult } from '@antielement/shared';
import { bundleToSingleHtml } from '@hyperframes/core/compiler';
import { acquireBrowser, buildChromeArgs, resolveConfig } from '@hyperframes/engine';
import { renderedCompositionSize } from '@hyperframes/parsers';

function getMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  const map: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.woff2': 'font/woff2',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.mov': 'video/quicktime',
    '.wav': 'audio/wav',
    '.mp3': 'audio/mpeg',
    '.m4a': 'audio/mp4',
  };
  return map[ext] ?? 'application/octet-stream';
}

async function startInspectAssetServer(
  realProjectDir: string,
  bundledHtml: string,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    const pathname = decodeURIComponent(reqUrl.pathname);

    res.setHeader('Access-Control-Allow-Origin', '*');
    if (pathname === '/__vibit_inspect__.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(bundledHtml);
      return;
    }

    const rel = pathname.replace(/^\/+/, '');
    const resolved = path.resolve(realProjectDir, rel);
    if (resolved !== realProjectDir && !resolved.startsWith(`${realProjectDir}${path.sep}`)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    if (!fsSync.existsSync(resolved) || !fsSync.statSync(resolved).isFile()) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }

    const stat = fsSync.statSync(resolved);
    const mime = getMimeType(resolved);
    const rangeHeader = req.headers.range;
    if (rangeHeader && rangeHeader.startsWith('bytes=')) {
      const [startStr, endStr] = rangeHeader.slice('bytes='.length).split('-');
      const start = Number(startStr);
      const end = endStr ? Number(endStr) : stat.size - 1;
      if (
        Number.isInteger(start) &&
        Number.isInteger(end) &&
        start >= 0 &&
        start <= end &&
        end < stat.size
      ) {
        res.writeHead(206, {
          'Content-Type': mime,
          'Accept-Ranges': 'bytes',
          'Content-Range': `bytes ${start}-${end}/${stat.size}`,
          'Content-Length': String(end - start + 1),
        });
        fsSync.createReadStream(resolved, { start, end }).pipe(res);
        return;
      }
    }

    res.writeHead(200, {
      'Content-Type': mime,
      'Accept-Ranges': 'bytes',
      'Content-Length': String(stat.size),
    });
    fsSync.createReadStream(resolved).pipe(res);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}/__vibit_inspect__.html`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

/**
 * Launches an isolated headless browser session (`enableBrowserPool: false`) against
 * the bundled composition and checks visible DOM elements for text/container clipping
 * and off-canvas layout overflow across sampled timestamps.
 */
export async function runHeadlessVisualSweep(options: {
  realProjectDir: string;
  entryFile: string;
  chromePath: string;
  sampleCount?: number;
  at?: number[];
  signal?: AbortSignal;
}): Promise<NonNullable<MotionInspectResult['visualSweep']>> {
  const bundledHtml = await bundleToSingleHtml(options.realProjectDir, {
    entryFile: options.entryFile,
    inlineAssets: false,
    runtime: 'inline',
    stampHfIds: true,
  });
  const { width, height } = renderedCompositionSize(bundledHtml);
  const server = await startInspectAssetServer(options.realProjectDir, bundledHtml);

  const engineCfg = resolveConfig({
    chromePath: options.chromePath,
    enableBrowserPool: false,
    forceScreenshot: true,
  });
  const chromeArgs = buildChromeArgs({ width, height, captureMode: 'screenshot' }, engineCfg);
  const lease = await acquireBrowser(chromeArgs, {
    chromePath: options.chromePath,
    enableBrowserPool: false,
    forceScreenshot: true,
    signal: options.signal,
  });

  try {
    const page = await lease.browser.newPage();
    await page.setViewport({ width, height, deviceScaleFactor: 1 });
    await page.goto(server.url, { waitUntil: 'load', timeout: 30_000 });
    await page.waitForFunction('Boolean(window.__hf)', { timeout: 15_000 });

    const durationSec = (await page.evaluate(
      `Number((window.__hf && window.__hf.duration) || 5)`,
    )) as number;
    const safeDuration = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 5;

    const count = Math.max(1, options.sampleCount ?? 5);
    const sampledTimesSec: number[] =
      options.at && options.at.length > 0
        ? options.at.filter((t) => Number.isFinite(t) && t >= 0 && t <= safeDuration)
        : Array.from({ length: count }, (_unused: unknown, idx: number) => {
            const frac = (idx + 0.5) / count;
            return Math.round(frac * safeDuration * 1000) / 1000;
          });

    const overflowDetections: NonNullable<MotionInspectResult['visualSweep']>['overflowDetections'] =
      [];

    for (const timeSec of sampledTimesSec) {
      options.signal?.throwIfAborted();
      const detectionsAtTime = (await page.evaluate(
        `(async (t, stageW, stageH) => {
          if (window.__hf && typeof window.__hf.seek === 'function') {
            await window.__hf.seek(t);
          }
          await new Promise((r) => requestAnimationFrame(() => r()));
          const root = document.querySelector('[data-composition-id]') || document.body;
          const rootCompId = root.getAttribute('data-composition-id') || 'root';
          const rootRect = root.getBoundingClientRect();
          const boundW = rootRect.width > 0 ? rootRect.width : stageW;
          const boundH = rootRect.height > 0 ? rootRect.height : stageH;
          const findings = [];
          const nodes = root.querySelectorAll('*');
          for (const el of nodes) {
            const style = window.getComputedStyle(el);
            if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) <= 0.05) {
              continue;
            }
            const rect = el.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) continue;
            const hfId = el.getAttribute('data-hf-id') || el.id || undefined;
            const ownerComp = el.closest('[data-composition-id]');
            const compId = (ownerComp && ownerComp.getAttribute('data-composition-id')) || rootCompId;

            const clipsX = ['hidden', 'clip', 'scroll', 'auto'].includes(style.overflowX);
            const clipsY = ['hidden', 'clip', 'scroll', 'auto'].includes(style.overflowY);
            if ((clipsX && el.scrollWidth > el.clientWidth + 2) || (clipsY && el.scrollHeight > el.clientHeight + 2)) {
              findings.push({
                compositionId: compId,
                hfId,
                detail: \`Content clipped inside <\${el.tagName.toLowerCase()}> (scroll=\${el.scrollWidth}x\${el.scrollHeight}, box=\${el.clientWidth}x\${el.clientHeight})\`,
              });
              continue;
            }

            const hasDirectText = Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent && n.textContent.trim().length > 0);
            if (hasDirectText) {
              const relLeft = rect.left - rootRect.left;
              const relTop = rect.top - rootRect.top;
              const relRight = rect.right - rootRect.left;
              const relBottom = rect.bottom - rootRect.top;
              if (relLeft < -2 || relTop < -2 || relRight > boundW + 2 || relBottom > boundH + 2) {
                findings.push({
                  compositionId: compId,
                  hfId,
                  detail: \`Text element extends outside \${boundW}x\${boundH} canvas bounds (rect=[\${Math.round(relLeft)},\${Math.round(relTop)},\${Math.round(relRight)},\${Math.round(relBottom)}])\`,
                });
              }
            }
          }
          return findings;
        })(${JSON.stringify(timeSec)}, ${JSON.stringify(width)}, ${JSON.stringify(height)})`,
      )) as Array<{ compositionId: string; hfId?: string; detail: string }>;

      for (const d of detectionsAtTime) {
        overflowDetections.push({
          timeSec,
          compositionId: d.compositionId,
          ...(d.hfId ? { hfId: d.hfId } : {}),
          detail: d.detail,
        });
      }
    }

    await page.close().catch(() => {});
    return { sampledTimesSec, overflowDetections };
  } finally {
    await lease.release().catch(() => {
      lease.forceRelease();
    });
    await server.close();
  }
}
