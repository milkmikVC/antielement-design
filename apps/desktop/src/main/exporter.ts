import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { BrowserWindow, ClipboardItem, app, clipboard, dialog, nativeImage, screen } from 'electron';
import { strToU8, zip, type AsyncZipOptions } from 'fflate';
import { PDFDocument } from 'pdf-lib';
import {
  getArtifactCommentsPath,
  getProjectDesignSystemPath,
  normalizeLocale,
  type CopyPngToClipboardRequest,
  type CopyPngToClipboardResult,
  type ExportArtifactRequest,
  type ExportArtifactResult,
  type ExportFormat,
  type ExportFrameEntry,
  type ExportProgressEvent,
  type SupportedLocale,
} from '@antielement/shared';

function slugifyFilename(input: string): string {
  return (
    input
      .trim()
      .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '-')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-+|-+$/g, '') || 'export'
  );
}

const EXPORTER_LABELS: Record<
  SupportedLocale,
  {
    dialogTitle: string;
    pngFilter: string;
    pdfFilter: string;
    htmlFilter: string;
    zipFilter: string;
  }
> = {
  en: {
    dialogTitle: 'Export Artifact',
    pngFilter: 'PNG Image',
    pdfFilter: 'PDF Document',
    htmlFilter: 'HTML Web Page',
    zipFilter: 'ZIP Archive',
  },
  'zh-CN': {
    dialogTitle: '导出设计稿',
    pngFilter: 'PNG 图片',
    pdfFilter: 'PDF 文档',
    htmlFilter: 'HTML 网页',
    zipFilter: 'ZIP 压缩包',
  },
};

function getSaveDialogOptions(
  request: ExportArtifactRequest,
  locale: SupportedLocale,
): {
  defaultFilename: string;
  filters: Array<{ name: string; extensions: string[] }>;
} {
  const labels = EXPORTER_LABELS[locale] ?? EXPORTER_LABELS.en;
  const artifactSlug = slugifyFilename(request.artifactTitle || request.artifactId || 'artifact');
  const targetFrame =
    request.frames.find((f) => f.id === request.targetFrameId) ?? request.frames[0];
  const frameSlug = slugifyFilename(targetFrame?.title || targetFrame?.id || artifactSlug);

  switch (request.format) {
    case 'frame-png-1x':
      return {
        defaultFilename: `${frameSlug}.png`,
        filters: [{ name: labels.pngFilter, extensions: ['png'] }],
      };
    case 'frame-png-2x':
      return {
        defaultFilename: `${frameSlug}@2x.png`,
        filters: [{ name: labels.pngFilter, extensions: ['png'] }],
      };
    case 'frame-pdf':
      return {
        defaultFilename: `${frameSlug}.pdf`,
        filters: [{ name: labels.pdfFilter, extensions: ['pdf'] }],
      };
    case 'frame-html':
      return {
        defaultFilename: `${frameSlug}.html`,
        filters: [{ name: labels.htmlFilter, extensions: ['html'] }],
      };
    case 'all-pdf':
      return {
        defaultFilename: `${artifactSlug}-artboards.pdf`,
        filters: [{ name: labels.pdfFilter, extensions: ['pdf'] }],
      };
    case 'all-png-zip-1x':
    case 'all-png-zip-2x':
      return {
        defaultFilename: `${artifactSlug}-artboards-png.zip`,
        filters: [{ name: labels.zipFilter, extensions: ['zip'] }],
      };
    case 'artifact-html':
      return {
        defaultFilename: `${artifactSlug}.html`,
        filters: [{ name: labels.htmlFilter, extensions: ['html'] }],
      };
    case 'artifact-zip':
      return {
        defaultFilename: `${artifactSlug}-project.zip`,
        filters: [{ name: labels.zipFilter, extensions: ['zip'] }],
      };
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out after ${ms}ms during ${label}`));
    }, ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

async function loadLocalFileBounded(win: BrowserWindow, filePath: string): Promise<void> {
  const domReadyPromise = new Promise<void>((resolve) => {
    const onReady = () => {
      cleanup();
      resolve();
    };
    const onFail = () => {
      cleanup();
      resolve();
    };
    const cleanup = () => {
      win.webContents.removeListener('dom-ready', onReady);
      win.webContents.removeListener('did-fail-load', onFail);
    };
    win.webContents.once('dom-ready', onReady);
    win.webContents.once('did-fail-load', onFail);
  });

  const finishLoadPromise = new Promise<'loaded'>((resolve) => {
    const onFinish = () => {
      win.webContents.removeListener('did-fail-load', onFail);
      resolve('loaded');
    };
    const onFail = () => {
      win.webContents.removeListener('did-finish-load', onFinish);
      resolve('loaded');
    };
    win.webContents.once('did-finish-load', onFinish);
    win.webContents.once('did-fail-load', onFail);
  });

  void win.loadFile(filePath).catch(() => {});
  await withTimeout(domReadyPromise, 6000, 'dom-ready');

  const settled = await Promise.race([
    finishLoadPromise,
    new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 1800)),
  ]);
  if (settled === 'timeout' && !win.isDestroyed()) {
    try {
      win.webContents.stop();
    } catch {
      // Ignore stop errors if already idle.
    }
  }
}

async function waitForPageReadyAndMeasure(
  win: BrowserWindow,
  fallbackHeight: number,
): Promise<number> {
  const measured = (await withTimeout(
    win.webContents.executeJavaScript(`
    (async function () {
      try {
        if (document.fonts && document.fonts.ready) {
          await Promise.race([
            document.fonts.ready,
            new Promise(function (r) { setTimeout(r, 1000); })
          ]);
        }
      } catch (e) {}

      // Wait for React/dc-runtime to replace <x-dc> with #dc-root if applicable.
      var hasDc = Boolean(document.querySelector('x-dc'));
      if (hasDc && !document.getElementById('dc-root')) {
        var deadline = Date.now() + 1800;
        while (Date.now() < deadline && !document.getElementById('dc-root')) {
          await new Promise(function (r) { setTimeout(r, 40); });
        }
      }

      // Wait for all <img> elements to decode or settle briefly.
      var imgs = Array.prototype.slice.call(document.images || []);
      await Promise.all(imgs.map(function (img) {
        if (img.complete) return Promise.resolve();
        return new Promise(function (resolve) {
          var timer = setTimeout(resolve, 1000);
          img.addEventListener('load', function () { clearTimeout(timer); resolve(); }, { once: true });
          img.addEventListener('error', function () { clearTimeout(timer); resolve(); }, { once: true });
        });
      }));

      // Bound rAF settle against a short timer in case offscreen ticks throttle.
      await Promise.race([
        new Promise(function (r) {
          requestAnimationFrame(function () {
            requestAnimationFrame(function () { setTimeout(r, 40); });
          });
        }),
        new Promise(function (r) { setTimeout(r, 180); })
      ]);

      var h = Math.max(
        ${Math.max(100, Math.round(fallbackHeight))},
        document.documentElement ? document.documentElement.scrollHeight : 0,
        document.body ? document.body.scrollHeight : 0
      );
      return Math.min(12000, Math.max(100, Math.ceil(h)));
    })();
  `),
    15_000,
    'page layout measure',
  )) as number;
  return Number.isFinite(measured) ? measured : fallbackHeight;
}

async function waitForPaint(win: BrowserWindow, timeoutMs = 450): Promise<void> {
  if (win.isDestroyed()) {
    return;
  }
  await new Promise<void>((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!win.isDestroyed()) {
        win.webContents.removeListener('paint', done);
      }
      resolve();
    };
    const timer = setTimeout(done, timeoutMs);
    win.webContents.once('paint', done);
    try {
      win.webContents.invalidate();
    } catch {
      done();
    }
  });
}

async function renderSingleFrameOffscreen(
  win: BrowserWindow,
  tmpDir: string,
  frame: ExportFrameEntry,
  index: number,
  mode: 'png' | 'pdf',
  scale: number,
  displayScale: number,
  clipRect?: CopyPngToClipboardRequest['clipRect'],
): Promise<Buffer> {
  const tmpFile = path.join(tmpDir, `frame-${index}.html`);
  await fs.writeFile(tmpFile, frame.html, 'utf8');

  const width = Math.min(2560, Math.max(240, Math.round(frame.width || 1440)));
  const initHeight = Math.max(320, Math.round(frame.height || 900));
  win.webContents.setZoomFactor(1);
  win.setContentSize(width, initHeight);

  await loadLocalFileBounded(win, tmpFile);
  const fullHeight = await waitForPageReadyAndMeasure(win, initHeight);

  win.setContentSize(width, fullHeight);
  await waitForPaint(win, 450);

  if (mode === 'png') {
    const zoomApplied = scale === 2 && displayScale < 2 ? 2 : 1;
    if (zoomApplied === 2) {
      win.webContents.setZoomFactor(2);
      win.setContentSize(width * 2, fullHeight * 2);
      await waitForPaint(win, 450);
    }

    if (clipRect && clipRect.width > 0 && clipRect.height > 0) {
      const clampedX = Math.max(0, Math.min(width - 1, Math.floor(clipRect.x)));
      const clampedY = Math.max(0, Math.min(fullHeight - 1, Math.floor(clipRect.y)));
      const clampedW = Math.max(1, Math.min(width - clampedX, Math.ceil(clipRect.width)));
      const clampedH = Math.max(1, Math.min(fullHeight - clampedY, Math.ceil(clipRect.height)));
      const captureRect = {
        x: Math.round(clampedX * zoomApplied),
        y: Math.round(clampedY * zoomApplied),
        width: Math.max(1, Math.round(clampedW * zoomApplied)),
        height: Math.max(1, Math.round(clampedH * zoomApplied)),
      };
      const image = await withTimeout(
        win.webContents.capturePage(captureRect),
        15_000,
        'capturePage',
      );
      const targetW = Math.max(1, Math.round(clampedW * scale));
      const targetH = Math.max(1, Math.round(clampedH * scale));
      const size = image.getSize();
      const finalImage =
        size.width !== targetW || size.height !== targetH
          ? image.resize({ width: targetW, height: targetH, quality: 'best' })
          : image;
      return finalImage.toPNG();
    }

    const targetW = width * scale;
    const targetH = fullHeight * scale;
    const image = await withTimeout(win.webContents.capturePage(), 15_000, 'capturePage');
    const size = image.getSize();
    const finalImage =
      size.width !== targetW || size.height !== targetH
        ? image.resize({ width: targetW, height: targetH, quality: 'best' })
        : image;
    return finalImage.toPNG();
  }

  return withTimeout(
    win.webContents.printToPDF({
      printBackground: true,
      preferCSSPageSize: false,
      margins: { top: 0, bottom: 0, left: 0, right: 0 },
      pageSize: {
        width: width / 96,
        height: fullHeight / 96,
      },
    }),
    20_000,
    'printToPDF',
  );
}

async function renderFramesOffscreen(
  frames: ExportFrameEntry[],
  mode: 'png' | 'pdf',
  scale: number,
  onProgress?: (ev: ExportProgressEvent) => void,
): Promise<Buffer[]> {
  if (frames.length === 0) {
    return [];
  }

  const workerCount = Math.min(3, frames.length);
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'antielement-export-'));
  const windows: BrowserWindow[] = [];
  const outputs = new Array<Buffer>(frames.length);
  const displayScale = screen.getPrimaryDisplay().scaleFactor || 1;
  let nextIndex = 0;
  let completed = 0;

  try {
    const runWorker = async () => {
      const win = new BrowserWindow({
        show: false,
        width: 1440,
        height: 900,
        useContentSize: true,
        backgroundColor: '#ffffff',
        webPreferences: {
          offscreen: true,
          backgroundThrottling: false,
          partition: 'antielement-export',
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
        },
      });
      win.webContents.setFrameRate(60);
      windows.push(win);

      while (true) {
        const idx = nextIndex;
        nextIndex += 1;
        if (idx >= frames.length) {
          break;
        }
        const frame = frames[idx]!;
        outputs[idx] = await renderSingleFrameOffscreen(
          win,
          tmpDir,
          frame,
          idx,
          mode,
          scale,
          displayScale,
        );
        completed += 1;
        onProgress?.({
          current: completed,
          total: frames.length,
          label: frame.title || frame.id,
        });
      }
    };

    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
    return outputs;
  } finally {
    for (const win of windows) {
      if (!win.isDestroyed()) {
        win.destroy();
      }
    }
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

function zipAsync(
  entries: Record<string, Uint8Array>,
  opts: AsyncZipOptions,
): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    zip(entries, opts, (err, data) => {
      if (err) {
        reject(err);
      } else {
        resolve(data);
      }
    });
  });
}

async function mergePdfBuffers(pdfBuffers: Buffer[]): Promise<Buffer> {
  if (pdfBuffers.length === 1) {
    return pdfBuffers[0]!;
  }
  const merged = await PDFDocument.create();
  for (const buf of pdfBuffers) {
    const doc = await PDFDocument.load(buf);
    const copied = await merged.copyPages(doc, doc.getPageIndices());
    for (const page of copied) {
      merged.addPage(page);
    }
  }
  const bytes = await merged.save();
  return Buffer.from(bytes);
}

async function readOptionalText(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, 'utf8');
  } catch {
    return null;
  }
}

function getScaleForFormat(format: ExportFormat): number {
  return format === 'frame-png-2x' || format === 'all-png-zip-2x' ? 2 : 1;
}

export async function exportArtifactNative(
  request: ExportArtifactRequest,
  ownerWindow: BrowserWindow | null,
  onProgress?: (ev: ExportProgressEvent) => void,
): Promise<ExportArtifactResult> {
  try {
    const locale = normalizeLocale(request.locale ?? app.getLocale());
    const { defaultFilename, filters } = getSaveDialogOptions(request, locale);
    const defaultPath = path.join(os.homedir(), 'Downloads', defaultFilename);

    const dialogOpts: Electron.SaveDialogOptions = {
      title: EXPORTER_LABELS[locale].dialogTitle,
      defaultPath,
      filters,
      showsTagField: false,
    };

    const saveRes = ownerWindow
      ? await dialog.showSaveDialog(ownerWindow, dialogOpts)
      : await dialog.showSaveDialog(dialogOpts);

    if (saveRes.canceled || !saveRes.filePath) {
      return { ok: false, canceled: true };
    }

    const destPath = saveRes.filePath;
    const targetFrame =
      request.frames.find((f) => f.id === request.targetFrameId) ?? request.frames[0];

    if (request.format === 'artifact-html') {
      await fs.writeFile(destPath, request.rawHtml, 'utf8');
      return { ok: true, filePath: destPath };
    }

    if (request.format === 'frame-html') {
      const content = targetFrame?.html ?? request.rawHtml;
      await fs.writeFile(destPath, content, 'utf8');
      return { ok: true, filePath: destPath };
    }

    if (request.format === 'artifact-zip') {
      const entries: Record<string, Uint8Array> = {
        'index.html': strToU8(request.rawHtml),
      };
      if (request.projectId) {
        try {
          const ds = await readOptionalText(getProjectDesignSystemPath(request.projectId));
          if (ds) {
            entries['DESIGN.md'] = strToU8(ds);
          }
          if (request.artifactId) {
            const comments = await readOptionalText(
              getArtifactCommentsPath(request.projectId, request.artifactId),
            );
            if (comments) {
              entries['comments.json'] = strToU8(comments);
            }
          }
        } catch {
          // Ignore non-standard IDs or missing optional metadata.
        }
      }
      request.frames.forEach((frame, idx) => {
        const prefix = String(idx + 1).padStart(2, '0');
        const name = slugifyFilename(frame.title || frame.id);
        entries[`artboards/${prefix}-${name}.html`] = strToU8(frame.html);
      });
      const zipped = await zipAsync(entries, { level: 6 });
      await fs.writeFile(destPath, zipped);
      return { ok: true, filePath: destPath };
    }

    if (request.format === 'frame-png-1x' || request.format === 'frame-png-2x') {
      if (!targetFrame) {
        return { ok: false, error: 'No target artboard available to export.' };
      }
      const [pngBuf] = await renderFramesOffscreen(
        [targetFrame],
        'png',
        getScaleForFormat(request.format),
        onProgress,
      );
      await fs.writeFile(destPath, pngBuf!);
      return { ok: true, filePath: destPath };
    }

    if (request.format === 'frame-pdf') {
      if (!targetFrame) {
        return { ok: false, error: 'No target artboard available to export.' };
      }
      const [pdfBuf] = await renderFramesOffscreen([targetFrame], 'pdf', 1, onProgress);
      await fs.writeFile(destPath, pdfBuf!);
      return { ok: true, filePath: destPath };
    }

    if (request.frames.length === 0) {
      return { ok: false, error: 'No artboards available to export.' };
    }

    if (request.format === 'all-pdf') {
      const pdfBuffers = await renderFramesOffscreen(request.frames, 'pdf', 1, onProgress);
      const merged = await mergePdfBuffers(pdfBuffers);
      await fs.writeFile(destPath, merged);
      return { ok: true, filePath: destPath };
    }

    if (request.format === 'all-png-zip-1x' || request.format === 'all-png-zip-2x') {
      const scale = getScaleForFormat(request.format);
      const pngBuffers = await renderFramesOffscreen(request.frames, 'png', scale, onProgress);
      const zipEntries: Record<string, Uint8Array> = {};
      request.frames.forEach((frame, idx) => {
        const prefix = String(idx + 1).padStart(2, '0');
        const name = slugifyFilename(frame.title || frame.id);
        const suffix = scale === 2 ? '@2x' : '';
        zipEntries[`${prefix}-${name}${suffix}.png`] = pngBuffers[idx]!;
      });
      const zipped = await zipAsync(zipEntries, { level: 0 });
      await fs.writeFile(destPath, zipped);
      return { ok: true, filePath: destPath };
    }

    return { ok: false, error: `Unsupported export format: ${String(request.format)}` };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Export failed.',
    };
  }
}

/**
 * Renders a frame (or an element sub-rectangle within it) offscreen to PNG
 * and writes the resulting image directly to the OS clipboard.
 */
export async function copyFramePngToClipboard(
  request: CopyPngToClipboardRequest,
): Promise<CopyPngToClipboardResult> {
  const scale = request.scale === 1 ? 1 : 2;
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'antielement-copy-png-'));
  let win: BrowserWindow | null = null;

  try {
    const displayScale = screen.getPrimaryDisplay().scaleFactor || 1;
    win = new BrowserWindow({
      show: false,
      width: 1440,
      height: 900,
      useContentSize: true,
      backgroundColor: '#ffffff',
      webPreferences: {
        offscreen: true,
        backgroundThrottling: false,
        partition: 'antielement-export',
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    win.webContents.setFrameRate(60);

    const pngBuf = await renderSingleFrameOffscreen(
      win,
      tmpDir,
      request.frame,
      0,
      'png',
      scale,
      displayScale,
      request.clipRect,
    );
    const img = nativeImage.createFromBuffer(pngBuf);
    if (img.isEmpty()) {
      return { ok: false, error: 'Captured PNG image was empty.' };
    }
    await clipboard.write([
      new ClipboardItem({ 'image/png': new Blob([new Uint8Array(pngBuf)], { type: 'image/png' }) }),
    ]);
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to copy PNG to clipboard.',
    };
  } finally {
    if (win && !win.isDestroyed()) {
      win.destroy();
    }
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}
