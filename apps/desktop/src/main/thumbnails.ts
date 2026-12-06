import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { BrowserWindow } from 'electron';
import {
  getThumbnailCacheDir,
  type ThumbnailLookupRequest,
  type ThumbnailRenderRequest,
  type ThumbnailResult,
} from '@antielement/shared';

const MAX_CACHE_FILES = 120;
const WORKER_IDLE_MS = 15_000;

let workerWin: BrowserWindow | null = null;
let workerIdleTimer: NodeJS.Timeout | null = null;
let workerQueue: Promise<void> = Promise.resolve();
const inFlightRenders = new Map<string, Promise<ThumbnailResult>>();

function sanitizeSegment(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) || 'item';
}

function getArtifactPrefix(projectId: string, artifactId: string): string {
  return `${sanitizeSegment(projectId)}__${sanitizeSegment(artifactId)}__`;
}

function getVersionPrefix(projectId: string, artifactId: string, updatedAt: string): string {
  const hash = crypto.createHash('sha256').update(updatedAt || '').digest('hex').slice(0, 12);
  return `${getArtifactPrefix(projectId, artifactId)}${hash}`;
}

function parseDimensionsFromFilename(filename: string): { width: number; height: number } | null {
  const match = filename.match(/_(\d+)x(\d+)\.jpg$/);
  if (!match) {
    return null;
  }
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return null;
  }
  return { width, height };
}

function clearIdleTimer(): void {
  if (workerIdleTimer) {
    clearTimeout(workerIdleTimer);
    workerIdleTimer = null;
  }
}

function scheduleIdleDestroy(): void {
  clearIdleTimer();
  workerIdleTimer = setTimeout(() => {
    workerIdleTimer = null;
    destroyWorkerWindow();
  }, WORKER_IDLE_MS);
  workerIdleTimer.unref?.();
}

function destroyWorkerWindow(): void {
  clearIdleTimer();
  const win = workerWin;
  workerWin = null;
  if (!win || win.isDestroyed()) {
    return;
  }
  win.destroy();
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
    new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 1500)),
  ]);
  if (settled === 'timeout' && !win.isDestroyed()) {
    try {
      win.webContents.stop();
    } catch {
      // Ignore stop errors if already idle.
    }
  }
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

function ensureWorkerWindow(): BrowserWindow {
  clearIdleTimer();
  if (workerWin && !workerWin.isDestroyed()) {
    return workerWin;
  }

  const win = new BrowserWindow({
    show: false,
    width: 1440,
    height: 900,
    useContentSize: true,
    backgroundColor: '#ffffff',
    webPreferences: {
      offscreen: true,
      backgroundThrottling: false,
      partition: 'antielement-thumb',
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.webContents.setFrameRate(60);

  win.on('closed', () => {
    if (workerWin === win) {
      workerWin = null;
    }
  });

  workerWin = win;
  return win;
}

async function waitForThumbnailReady(win: BrowserWindow): Promise<void> {
  await withTimeout(
    win.webContents.executeJavaScript(`
      (async function () {
        try {
          if (document.fonts && document.fonts.ready) {
            await Promise.race([
              document.fonts.ready,
              new Promise(function (r) { setTimeout(r, 600); })
            ]);
          }
        } catch (e) {}

        var hasDc = Boolean(document.querySelector('x-dc'));
        if (hasDc && !document.getElementById('dc-root')) {
          var deadline = Date.now() + 1000;
          while (Date.now() < deadline && !document.getElementById('dc-root')) {
            await new Promise(function (r) { setTimeout(r, 40); });
          }
        }

        var imgs = Array.prototype.slice.call(document.images || []);
        await Promise.all(imgs.map(function (img) {
          if (img.complete) return Promise.resolve();
          return new Promise(function (resolve) {
            var timer = setTimeout(resolve, 700);
            img.addEventListener('load', function () { clearTimeout(timer); resolve(); }, { once: true });
            img.addEventListener('error', function () { clearTimeout(timer); resolve(); }, { once: true });
          });
        }));

        await Promise.race([
          new Promise(function (r) {
            requestAnimationFrame(function () {
              requestAnimationFrame(function () { setTimeout(r, 30); });
            });
          }),
          new Promise(function (r) { setTimeout(r, 180); })
        ]);
      })();
    `),
    5000,
    'thumbnail ready',
  );
}

async function pruneOldAndExcessCache(
  cacheDir: string,
  artPrefix: string,
  keepFilename: string,
): Promise<void> {
  try {
    const entries = await fs.readdir(cacheDir, { withFileTypes: true });
    const jpgEntries: Array<{ name: string; mtimeMs: number }> = [];

    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.jpg')) {
        continue;
      }
      if (entry.name.startsWith(artPrefix) && entry.name !== keepFilename) {
        await fs.rm(path.join(cacheDir, entry.name), { force: true }).catch(() => {});
        continue;
      }
      const stat = await fs.stat(path.join(cacheDir, entry.name)).catch(() => null);
      if (stat) {
        jpgEntries.push({ name: entry.name, mtimeMs: stat.mtimeMs });
      }
    }

    if (jpgEntries.length > MAX_CACHE_FILES) {
      jpgEntries.sort((a, b) => b.mtimeMs - a.mtimeMs);
      const stale = jpgEntries.slice(MAX_CACHE_FILES);
      await Promise.all(
        stale.map((item) => fs.rm(path.join(cacheDir, item.name), { force: true }).catch(() => {})),
      );
    }
  } catch {
    // Best-effort cache pruning.
  }
}

export async function getCachedThumbnail(req: ThumbnailLookupRequest): Promise<ThumbnailResult> {
  try {
    const cacheDir = getThumbnailCacheDir();
    const versionPrefix = getVersionPrefix(req.projectId, req.artifactId, req.updatedAt);
    let entries: string[];
    try {
      entries = await fs.readdir(cacheDir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { ok: true, hit: false };
      }
      throw error;
    }

    const match = entries.find(
      (name) => name.startsWith(`${versionPrefix}_`) && name.endsWith('.jpg'),
    );
    if (!match) {
      return { ok: true, hit: false };
    }

    const dims = parseDimensionsFromFilename(match);
    if (!dims) {
      return { ok: true, hit: false };
    }

    const buf = await fs.readFile(path.join(cacheDir, match));
    return {
      ok: true,
      hit: true,
      dataUrl: `data:image/jpeg;base64,${buf.toString('base64')}`,
      width: dims.width,
      height: dims.height,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to read cached thumbnail.',
    };
  }
}

function enqueueRenderTask<T>(task: () => Promise<T>): Promise<T> {
  const next = workerQueue.then(task, task);
  workerQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

export async function renderArtifactThumbnail(req: ThumbnailRenderRequest): Promise<ThumbnailResult> {
  const versionPrefix = getVersionPrefix(req.projectId, req.artifactId, req.updatedAt);
  const existingInFlight = inFlightRenders.get(versionPrefix);
  if (existingInFlight) {
    return existingInFlight;
  }

  const run = (async (): Promise<ThumbnailResult> => {
    const cached = await getCachedThumbnail(req);
    if (cached.ok && cached.hit && cached.dataUrl) {
      return cached;
    }

    return enqueueRenderTask(async (): Promise<ThumbnailResult> => {
      const rechecked = await getCachedThumbnail(req);
      if (rechecked.ok && rechecked.hit && rechecked.dataUrl) {
        return rechecked;
      }

      const isMobile = req.width < 600;
      const captureWidth = isMobile
        ? Math.max(240, Math.round(req.width))
        : Math.min(1920, Math.max(320, Math.round(req.width)));
      const captureHeight = isMobile
        ? Math.max(320, Math.round(req.height))
        : Math.round((captureWidth * 10) / 16);

      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'antielement-thumb-'));
      const tmpHtmlPath = path.join(tmpDir, 'thumb.html');

      try {
        await fs.writeFile(tmpHtmlPath, req.html, 'utf8');
        const win = ensureWorkerWindow();

        win.webContents.setZoomFactor(1);
        win.setContentSize(captureWidth, captureHeight);

        await loadLocalFileBounded(win, tmpHtmlPath);
        await waitForThumbnailReady(win);
        await waitForPaint(win, 450);

        const image = await withTimeout(win.webContents.capturePage(), 10_000, 'capturePage');
        const targetW = isMobile ? Math.min(480, captureWidth) : Math.min(720, captureWidth);
        const targetH = Math.max(1, Math.round(captureHeight * (targetW / captureWidth)));
        const size = image.getSize();
        const resized =
          size.width !== targetW || size.height !== targetH
            ? image.resize({ width: targetW, height: targetH, quality: 'good' })
            : image;
        const jpegBuf = resized.toJPEG(82);

        const cacheDir = getThumbnailCacheDir();
        await fs.mkdir(cacheDir, { recursive: true });

        const filename = `${versionPrefix}_${captureWidth}x${captureHeight}.jpg`;
        const finalPath = path.join(cacheDir, filename);
        const tempWritePath = `${finalPath}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`;
        await fs.writeFile(tempWritePath, jpegBuf);
        await fs.rename(tempWritePath, finalPath);

        void pruneOldAndExcessCache(
          cacheDir,
          getArtifactPrefix(req.projectId, req.artifactId),
          filename,
        );

        scheduleIdleDestroy();
        return {
          ok: true,
          hit: true,
          dataUrl: `data:image/jpeg;base64,${jpegBuf.toString('base64')}`,
          width: captureWidth,
          height: captureHeight,
        };
      } catch (err) {
        destroyWorkerWindow();
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'Thumbnail render failed.',
        };
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
      }
    });
  })();

  inFlightRenders.set(versionPrefix, run);
  try {
    return await run;
  } finally {
    if (inFlightRenders.get(versionPrefix) === run) {
      inFlightRenders.delete(versionPrefix);
    }
  }
}

export function disposeThumbnailWorker(): void {
  destroyWorkerWindow();
}
