import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '@iconify/react';
import type { ArtifactDetail } from '@antielement/shared';
import { formatStorageBytes } from '../components/ArtifactActionMenu';
import { ThumbnailSkeleton } from '../components/ui/skeleton';
import { useI18n } from '../i18n';
import { getBuiltinCdnStylesheetUrlsForSources } from '../lib/builtinFontsRuntime';
import { buildThumbnailHtml, type ThumbnailPreviewPayload } from '../lib/singleCanvasRuntime';
import { resolveVendorScriptsForHtml } from '../lib/vendorScriptCache';
import type { PolymorphicArtifactMeta } from '../workbenches/types';

const MAX_THUMBNAIL_IMAGE_CACHE = 48;
const MAX_IFRAME_HTML_CACHE = 16;
const MAX_CONCURRENT_THUMB_FETCHES = 3;

interface CachedThumbnailImage {
  dataUrl: string;
  width: number;
  height: number;
}

class LruCache<K, V> {
  private readonly map = new Map<K, V>();
  private readonly maxEntries: number;
  constructor(maxEntries: number) {
    this.maxEntries = maxEntries;
  }
  get(key: K): V | undefined {
    const val = this.map.get(key);
    if (val === undefined) return undefined;
    this.map.delete(key);
    this.map.set(key, val);
    return val;
  }
  set(key: K, value: V): void {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.maxEntries) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey === undefined) break;
      this.map.delete(oldestKey);
    }
  }
  clear(): void {
    this.map.clear();
  }
}

const thumbnailImageCache = new LruCache<string, CachedThumbnailImage>(MAX_THUMBNAIL_IMAGE_CACHE);
const iframeHtmlCache = new LruCache<string, ThumbnailPreviewPayload>(MAX_IFRAME_HTML_CACHE);

export function clearHomeThumbnailMemoryCaches(): void {
  thumbnailImageCache.clear();
  iframeHtmlCache.clear();
}

let activeThumbFetches = 0;
const thumbFetchQueue: Array<() => void> = [];

async function withThumbFetchSlot<T>(signal: AbortSignal, fn: () => Promise<T>): Promise<T> {
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  if (activeThumbFetches >= MAX_CONCURRENT_THUMB_FETCHES) {
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        const idx = thumbFetchQueue.indexOf(grant);
        if (idx >= 0) thumbFetchQueue.splice(idx, 1);
        reject(new DOMException('Aborted', 'AbortError'));
      };
      const grant = () => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      };
      signal.addEventListener('abort', onAbort, { once: true });
      thumbFetchQueue.push(grant);
    });
  }
  activeThumbFetches += 1;
  try {
    return await fn();
  } finally {
    activeThumbFetches = Math.max(0, activeThumbFetches - 1);
    const next = thumbFetchQueue.shift();
    if (next) next();
  }
}

export const ArchivedArtifactPreview: React.FC<{
  artifact: PolymorphicArtifactMeta;
  compact?: boolean;
}> = ({ artifact, compact = false }) => {
  const { t } = useI18n();
  const compressed = artifact.archiveCompressedBytes;
  const original = artifact.archiveOriginalBytes;
  const savedPercent =
    typeof compressed === 'number' &&
    typeof original === 'number' &&
    original > 0 &&
    compressed < original
      ? Math.round(((original - compressed) / original) * 100)
      : null;

  if (compact) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-black/[0.035] text-muted-foreground">
        <Icon icon="lucide:archive" className="h-3.5 w-3.5" />
      </div>
    );
  }
  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-black/[0.025] px-4 text-center">
      <div className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-border-strong bg-surface/90 text-muted-foreground shadow-2xs">
        <Icon icon="lucide:archive" className="h-5 w-5" />
      </div>
      <div className="space-y-0.5">
        <div className="text-[12.5px] font-medium text-foreground/80">
          {t('home.archivedStorageLabel')}
        </div>
        {typeof compressed === 'number' ? (
          <div className="flex items-center justify-center gap-1.5 text-[11.5px] tabular-nums text-muted-foreground">
            <span>{formatStorageBytes(compressed)}</span>
            {savedPercent !== null && savedPercent > 0 ? (
              <span className="rounded-full bg-black/[0.055] px-1.5 py-0.5 text-[10.5px] font-medium text-foreground/75">
                {t('home.archivedSavedBadge', { percent: savedPercent })}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
};

export const HtmlCanvasThumbnail: React.FC<{
  projectId: string;
  artifact: PolymorphicArtifactMeta;
  daemonBaseUrl?: string;
  daemonSessionToken?: string;
  fontFaceCss: string;
  compact?: boolean;
}> = ({
  projectId,
  artifact,
  daemonBaseUrl,
  daemonSessionToken,
  fontFaceCss,
  compact = false,
}) => {
  const { t } = useI18n();
  const cacheKey = `${projectId}/${artifact.id}@${artifact.updatedAt}`;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [inView, setInView] = useState(false);
  const [boxSize, setBoxSize] = useState({
    width: compact ? 64 : 380,
    height: compact ? 40 : 238,
  });
  const [imageThumb, setImageThumb] = useState<CachedThumbnailImage | null>(
    () => thumbnailImageCache.get(cacheKey) ?? null,
  );
  const [iframePayload, setIframePayload] = useState<ThumbnailPreviewPayload | null>(
    () => iframeHtmlCache.get(cacheKey) ?? null,
  );
  const [fetchError, setFetchError] = useState(false);
  const [visualLoaded, setVisualLoaded] = useState(() =>
    Boolean(thumbnailImageCache.get(cacheKey)),
  );

  useEffect(() => {
    const cachedImg = thumbnailImageCache.get(cacheKey) ?? null;
    setImageThumb(cachedImg);
    setIframePayload(iframeHtmlCache.get(cacheKey) ?? null);
    setFetchError(false);
    setVisualLoaded(Boolean(cachedImg));
  }, [cacheKey]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setBoxSize({ width: rect.width, height: rect.height });
      }
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => setInView(entries.some((e) => e.isIntersecting)),
      { rootMargin: '260px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!inView || !daemonBaseUrl) return;
    const cachedImg = thumbnailImageCache.get(cacheKey);
    if (cachedImg) {
      setImageThumb(cachedImg);
      setVisualLoaded(true);
      return;
    }

    const controller = new AbortController();
    setFetchError(false);
    const thumbBridge =
      window.antielement?.getCachedThumbnail && window.antielement?.renderThumbnail
        ? {
            getCachedThumbnail: window.antielement.getCachedThumbnail,
            renderThumbnail: window.antielement.renderThumbnail,
          }
        : null;

    const load = async () => {
      if (thumbBridge) {
        const disk = await thumbBridge.getCachedThumbnail({
          projectId,
          artifactId: artifact.id,
          updatedAt: artifact.updatedAt,
        });
        if (controller.signal.aborted) return;
        if (disk.ok && disk.hit && disk.dataUrl && disk.width && disk.height) {
          const entry = { dataUrl: disk.dataUrl, width: disk.width, height: disk.height };
          thumbnailImageCache.set(cacheKey, entry);
          setImageThumb(entry);
          return;
        }
      } else {
        const cachedIframe = iframeHtmlCache.get(cacheKey);
        if (cachedIframe) {
          setIframePayload(cachedIframe);
          return;
        }
      }

      const detail = await withThumbFetchSlot(controller.signal, async () => {
        const res = await fetch(
          `${daemonBaseUrl}/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifact.id)}`,
          {
            signal: controller.signal,
            ...(daemonSessionToken
              ? { headers: { 'X-Antielement-Token': daemonSessionToken } }
              : {}),
          },
        );
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()) as ArtifactDetail;
      });
      if (controller.signal.aborted) return;
      if (!detail.html || !detail.html.trim()) {
        setFetchError(true);
        return;
      }

      const vendorScripts = await resolveVendorScriptsForHtml(
        daemonBaseUrl,
        detail.html,
        daemonSessionToken,
      );
      if (controller.signal.aborted) return;

      const built = buildThumbnailHtml(detail.html, fontFaceCss, {
        stylesheetUrls: getBuiltinCdnStylesheetUrlsForSources([detail.html]),
        vendorScripts,
      });

      if (thumbBridge) {
        const rendered = await thumbBridge.renderThumbnail({
          projectId,
          artifactId: artifact.id,
          updatedAt: artifact.updatedAt,
          html: built.html,
          width: built.width,
          height: built.height,
        });
        if (controller.signal.aborted) return;
        if (rendered.ok && rendered.dataUrl && rendered.width && rendered.height) {
          const entry = {
            dataUrl: rendered.dataUrl,
            width: rendered.width,
            height: rendered.height,
          };
          thumbnailImageCache.set(cacheKey, entry);
          setImageThumb(entry);
          return;
        }
      }
      iframeHtmlCache.set(cacheKey, built);
      setIframePayload(built);
    };

    void load().catch((err) => {
      if (!controller.signal.aborted && (err as Error).name !== 'AbortError') {
        setFetchError(true);
      }
    });
    return () => controller.abort();
  }, [
    inView,
    daemonBaseUrl,
    daemonSessionToken,
    projectId,
    artifact.id,
    artifact.updatedAt,
    cacheKey,
    fontFaceCss,
  ]);

  const iframeMetrics = useMemo(() => {
    if (!iframePayload) return null;
    const boxW = Math.max(1, boxSize.width);
    const boxH = Math.max(1, boxSize.height);
    if (iframePayload.width < 600) {
      const scale = Math.min(
        (boxW * 0.88) / iframePayload.width,
        (boxH * 0.92) / iframePayload.height,
      );
      return {
        scale,
        frameW: iframePayload.width,
        frameH: iframePayload.height,
        left: (boxW - iframePayload.width * scale) / 2,
        top: (boxH - iframePayload.height * scale) / 2,
        isMobile: true,
      };
    }
    const scale = boxW / iframePayload.width;
    return {
      scale,
      frameW: iframePayload.width,
      frameH: Math.max(iframePayload.height, Math.ceil(boxH / scale)),
      left: 0,
      top: 0,
      isMobile: false,
    };
  }, [iframePayload, boxSize]);

  const isDs = artifact.kind === 'design-system';

  return (
    <div ref={containerRef} className="relative h-full w-full overflow-hidden">
      {fetchError || !daemonBaseUrl ? (
        compact ? (
          <div className="flex h-full w-full items-center justify-center bg-surface-elevated text-subtle-foreground">
            <Icon
              icon={isDs ? 'heroicons:swatch' : 'heroicons:rectangle-stack'}
              className="h-3.5 w-3.5"
            />
          </div>
        ) : (
          <div className="flex h-full w-full flex-col justify-between p-3 text-left">
            <div className="flex items-center justify-between text-[10px] font-medium text-muted-foreground">
              <span>{isDs ? t('common.designSystemBadge') : t('common.canvasBadge')}</span>
              <Icon
                icon={isDs ? 'heroicons:swatch' : 'heroicons:rectangle-stack'}
                className="h-3.5 w-3.5 text-subtle-foreground"
              />
            </div>
            <div className="truncate text-[12px] font-semibold text-foreground">
              {artifact.title}
            </div>
          </div>
        )
      ) : (
        <>
          <div
            className={`pointer-events-none absolute inset-0 transition-opacity duration-200 ${
              visualLoaded ? 'opacity-0' : 'opacity-100'
            }`}
          >
            <ThumbnailSkeleton compact={compact} />
          </div>
          {imageThumb ? (
            <img
              src={imageThumb.dataUrl}
              alt=""
              draggable={false}
              onLoad={() => setVisualLoaded(true)}
              onError={() => {
                setImageThumb(null);
                setFetchError(true);
              }}
              className={`pointer-events-none block h-full w-full object-cover object-top select-none transition-opacity duration-200 ${
                visualLoaded ? 'opacity-100' : 'opacity-0'
              }`}
            />
          ) : inView && iframePayload && iframeMetrics ? (
            <div
              className={`pointer-events-none absolute overflow-hidden bg-white transition-opacity duration-200 ${
                visualLoaded ? 'opacity-100' : 'opacity-0'
              } ${iframeMetrics.isMobile ? 'rounded-[6px] border border-black/[0.08] shadow-md' : ''}`}
              style={{
                left: `${iframeMetrics.left}px`,
                top: `${iframeMetrics.top}px`,
                width: `${iframeMetrics.frameW}px`,
                height: `${iframeMetrics.frameH}px`,
                transform: `scale(${iframeMetrics.scale})`,
                transformOrigin: 'top left',
              }}
            >
              <iframe
                title={`thumb-${projectId}-${artifact.id}`}
                srcDoc={iframePayload.html}
                sandbox="allow-scripts"
                tabIndex={-1}
                loading="lazy"
                onLoad={() => setVisualLoaded(true)}
                className="pointer-events-none block h-full w-full border-0 bg-white"
              />
            </div>
          ) : null}
        </>
      )}
    </div>
  );
};
