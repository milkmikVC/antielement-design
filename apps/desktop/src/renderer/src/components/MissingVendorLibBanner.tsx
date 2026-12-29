import React, { useMemo, useRef, useState } from 'react';
import { Icon } from '@iconify/react';
import {
  VENDOR_LIB_CATALOG,
  type DownloadableVendorLibId,
  type VendorLibStatus,
  type VendorMotionLibId,
} from '@antielement/shared';
import { useI18n } from '../i18n';
import { cn } from '../lib/utils';
import { Button } from './ui/button';

export interface MissingVendorLibBannerProps {
  missingLibs: VendorLibStatus[];
  onInstallLib: (libId: DownloadableVendorLibId) => Promise<unknown>;
  onDismiss?: (libId: VendorMotionLibId) => void;
  installingLibIds?: Iterable<string>;
  installErrors?: Readonly<Record<string, string | null | undefined>>;
  className?: string;
}

export function formatApproxBytes(approxBytes: number): string {
  if (!Number.isFinite(approxBytes) || approxBytes <= 0) {
    return '~0 KB';
  }
  if (approxBytes < 1024) {
    return `~${Math.max(1, Math.round(approxBytes))} B`;
  }
  if (approxBytes < 1024 * 1024) {
    return `~${Math.round(approxBytes / 1024)} KB`;
  }
  const mb = (approxBytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, '');
  return `~${mb} MB`;
}

export const MissingVendorLibBanner: React.FC<MissingVendorLibBannerProps> = ({
  missingLibs,
  onInstallLib,
  onDismiss,
  installingLibIds,
  installErrors,
  className,
}) => {
  const { t } = useI18n();
  const [localInstalling, setLocalInstalling] = useState<Record<string, boolean>>({});
  const [localErrors, setLocalErrors] = useState<Record<string, string>>({});
  const [dismissedIds, setDismissedIds] = useState<Record<string, boolean>>({});
  const inFlightRef = useRef<Set<string>>(new Set());

  const controlledInstallingSet = useMemo(
    () => new Set<string>(installingLibIds ? Array.from(installingLibIds) : []),
    [installingLibIds],
  );

  const visibleLibs = useMemo(
    () =>
      missingLibs.filter(
        (lib) => !lib.installed && lib.tier === 'downloadable' && !dismissedIds[lib.id],
      ),
    [missingLibs, dismissedIds],
  );

  if (visibleLibs.length === 0) {
    return null;
  }

  const handleInstall = async (libId: DownloadableVendorLibId) => {
    if (inFlightRef.current.has(libId) || controlledInstallingSet.has(libId)) {
      return;
    }
    inFlightRef.current.add(libId);
    setLocalErrors((prev) => {
      if (!(libId in prev)) return prev;
      const next = { ...prev };
      delete next[libId];
      return next;
    });
    setLocalInstalling((prev) => ({ ...prev, [libId]: true }));

    try {
      await onInstallLib(libId);
    } catch (err) {
      const reason =
        err instanceof Error && err.message.trim()
          ? err.message.trim()
          : t('vendorLib.errorFallback');
      setLocalErrors((prev) => ({ ...prev, [libId]: reason }));
    } finally {
      inFlightRef.current.delete(libId);
      setLocalInstalling((prev) => ({ ...prev, [libId]: false }));
    }
  };

  const handleDismiss = (libId: VendorMotionLibId) => {
    setDismissedIds((prev) => ({ ...prev, [libId]: true }));
    onDismiss?.(libId);
  };

  return (
    <div
      role="region"
      aria-label={t('vendorLib.bannerAria')}
      onPointerDown={(e) => e.stopPropagation()}
      className={cn(
        'pointer-events-auto absolute top-3.5 left-1/2 z-25 flex w-[460px] max-w-[calc(100%-28px)] -translate-x-1/2 flex-col gap-2',
        className,
      )}
    >
      {visibleLibs.map((lib) => {
        const catalogEntry = VENDOR_LIB_CATALOG[lib.id];
        const displayName = lib.name || catalogEntry?.name || lib.id;
        const approxSize = formatApproxBytes(lib.approxBytes || catalogEntry?.approxBytes || 0);
        const isDownloading = Boolean(
          controlledInstallingSet.has(lib.id) || localInstalling[lib.id],
        );
        const controlledErr = installErrors?.[lib.id];
        const errorMessage =
          !isDownloading && controlledErr !== undefined
            ? controlledErr
            : !isDownloading
              ? (localErrors[lib.id] ?? null)
              : null;
        const stateKind = isDownloading ? 'downloading' : errorMessage ? 'error' : 'prompt';
        const purposeText =
          lib.id === 'three'
            ? t('vendorLib.purposeThree')
            : t('vendorLib.purposeGeneric', { version: lib.version });

        return (
          <div
            key={lib.id}
            data-vendor-lib={lib.id}
            data-banner-state={stateKind}
            className="ae-glass ae-toast-in flex items-start justify-between gap-3 rounded-[14px] border border-border-strong px-3.5 py-2.5 shadow-[var(--ae-shadow-float)]"
          >
            <div className="flex min-w-0 flex-1 items-start gap-2.5">
              <div
                className={cn(
                  'mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-lg',
                  errorMessage
                    ? 'bg-danger-soft text-danger'
                    : 'bg-accent-soft text-accent',
                )}
              >
                {isDownloading ? (
                  <span className="inline-grid animate-spin" aria-hidden="true">
                    <Icon icon="heroicons:arrow-path" className="h-4 w-4" />
                  </span>
                ) : errorMessage ? (
                  <Icon icon="heroicons:exclamation-triangle" className="h-4 w-4" />
                ) : (
                  <Icon icon="heroicons:cube" className="h-4 w-4" />
                )}
              </div>

              <div className="min-w-0 flex-1 space-y-0.5">
                {isDownloading ? (
                  <>
                    <div className="text-[12.5px] font-semibold text-foreground">
                      {t('vendorLib.downloading', { name: displayName })}
                    </div>
                    <div className="text-[11.5px] text-muted-foreground">
                      {t('vendorLib.downloadingHint')}
                    </div>
                  </>
                ) : errorMessage ? (
                  <>
                    <div className="text-[12.5px] font-semibold text-danger">
                      {t('vendorLib.errorTitle', { name: displayName })}
                    </div>
                    <div className="break-words text-[11.5px] text-muted-foreground">
                      {errorMessage}
                    </div>
                  </>
                ) : (
                  <>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[12.5px] font-semibold text-foreground">
                        {t('vendorLib.title', { name: displayName, size: approxSize })}
                      </span>
                      <span className="rounded bg-surface-elevated px-1.5 py-0.2 font-mono text-[10px] text-muted-foreground">
                        v{lib.version} · {lib.license}
                      </span>
                    </div>
                    <div className="text-[11.5px] text-muted-foreground">{purposeText}</div>
                    <div className="text-[11px] text-subtle-foreground">
                      {t('vendorLib.offlineCacheHint')}
                    </div>
                  </>
                )}
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1 pt-0.5">
              {errorMessage ? (
                <Button
                  variant="primary"
                  size="xs"
                  onClick={() => void handleInstall(lib.id as DownloadableVendorLibId)}
                >
                  {t('vendorLib.retry')}
                </Button>
              ) : (
                <Button
                  variant="primary"
                  size="xs"
                  disabled={isDownloading}
                  aria-busy={isDownloading}
                  onClick={() => void handleInstall(lib.id as DownloadableVendorLibId)}
                >
                  {isDownloading
                    ? t('vendorLib.downloading', { name: displayName })
                    : t('vendorLib.downloadAndEnable')}
                </Button>
              )}

              {!isDownloading ? (
                <button
                  type="button"
                  onClick={() => handleDismiss(lib.id)}
                  aria-label={t('vendorLib.dismissAria', { name: displayName })}
                  className="inline-grid h-7 w-7 cursor-pointer place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-surface-hover hover:text-foreground"
                >
                  <Icon icon="heroicons:x-mark" className="h-3.5 w-3.5" />
                </button>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
};
