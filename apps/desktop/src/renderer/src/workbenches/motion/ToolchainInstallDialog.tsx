import React, { useEffect } from 'react';
import { Icon } from '@iconify/react';
import type { MotionToolchainStatus } from '@antielement/shared';
import { Button } from '../../components/ui/button';
import { useI18n } from '../../i18n';
import { formatMotionBytes } from './motionModelHelpers';

export interface ToolchainInstallDialogProps {
  open: boolean;
  status: MotionToolchainStatus | null;
  installing: boolean;
  error: string | null;
  onClose: () => void;
  onInstall: () => Promise<void>;
}

export const ToolchainInstallDialog: React.FC<ToolchainInstallDialogProps> = ({
  open,
  status,
  installing,
  error,
  onClose,
  onInstall,
}) => {
  const { t } = useI18n();

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !installing) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, installing, onClose]);

  if (!open) {
    return null;
  }

  const isBusy =
    installing || status?.state === 'downloading' || status?.state === 'verifying';
  const progressPct =
    typeof status?.downloadProgressRatio === 'number'
      ? Math.max(2, Math.min(100, Math.round(status.downloadProgressRatio * 100)))
      : isBusy
        ? 35
        : 0;

  const components = [
    {
      id: 'ffmpeg',
      label: 'Managed FFmpeg (H.264 / VP9 Alpha / ProRes 4444)',
      info: status?.ffmpeg,
    },
    {
      id: 'ffprobe',
      label: 'Managed FFprobe (Stream & Audio Inspector)',
      info: status?.ffprobe,
    },
    {
      id: 'browser',
      label: 'Managed Headless Browser (Deterministic Frame Capture)',
      info: status?.headlessBrowser,
    },
  ];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('motion.toolchainDialogTitle')}
      onClick={() => {
        if (!isBusy) {
          onClose();
        }
      }}
      className="ae-fade-in ae-no-drag fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4 backdrop-blur-xs"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="ae-dialog-in w-full max-w-[480px] rounded-2xl border border-border-strong bg-surface p-5 text-foreground shadow-[0_24px_64px_rgba(17,19,24,0.22)]"
      >
        <div className="mb-3.5 flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <div className="mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-violet-500/25 bg-violet-500/10 text-violet-600">
              <Icon icon="lucide:film" className="h-4.5 w-4.5" />
            </div>
            <div>
              <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-foreground">
                {t('motion.toolchainDialogTitle')}
              </h2>
              <p className="mt-1 text-[12px] leading-relaxed text-muted-foreground">
                {t('motion.toolchainDialogSubtitle')}
              </p>
            </div>
          </div>
          <Button
            variant="ghost"
            size="icon"
            disabled={isBusy}
            onClick={onClose}
            aria-label={t('common.close')}
          >
            <Icon icon="heroicons:x-mark" className="h-4 w-4" />
          </Button>
        </div>

        <div className="space-y-2 rounded-xl border border-border bg-surface-elevated p-3">
          {components.map((comp) => {
            const installed = Boolean(comp.info?.installed);
            return (
              <div
                key={comp.id}
                className="flex items-center justify-between gap-2 text-[12px]"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <Icon
                    icon={installed ? 'heroicons:check-circle-solid' : 'lucide:circle-dashed'}
                    className={
                      installed
                        ? 'h-4 w-4 shrink-0 text-emerald-600'
                        : 'h-4 w-4 shrink-0 text-muted-foreground'
                    }
                  />
                  <span className="truncate font-medium text-foreground">{comp.label}</span>
                </div>
                <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                  {installed
                    ? comp.info?.version || 'Ready'
                    : comp.info?.sizeBytes
                      ? formatMotionBytes(comp.info.sizeBytes)
                      : 'On-demand'}
                </span>
              </div>
            );
          })}
        </div>

        {status?.toolchainsDir ? (
          <div className="mt-2.5 truncate rounded-lg border border-border bg-background/60 px-2.5 py-1.5 font-mono text-[11px] text-muted-foreground">
            {status.toolchainsDir}
          </div>
        ) : null}

        {isBusy ? (
          <div className="mt-3.5 space-y-1.5">
            <div className="flex items-center justify-between text-[11.5px] text-muted-foreground">
              <span>{t('motion.toolchainInstalling')}</span>
              <span className="font-mono">{progressPct}%</span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-surface-elevated">
              <div
                className="h-full rounded-full bg-accent transition-all duration-200"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          </div>
        ) : null}

        {error || status?.error ? (
          <div className="mt-3 flex items-start gap-2 rounded-xl border border-danger/30 bg-danger-soft px-3 py-2 text-[12px] text-danger">
            <Icon icon="heroicons:exclamation-triangle" className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="min-w-0 flex-1 break-words">{error || status?.error}</span>
          </div>
        ) : null}

        <p className="mt-3 text-[11px] leading-relaxed text-muted-foreground">
          {t('motion.toolchainLicenseNote')}
        </p>

        <div className="mt-4 flex items-center justify-end gap-2">
          <Button variant="ghost" size="sm" disabled={isBusy} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          {status?.tierBReady ? (
            <Button variant="primary" size="sm" onClick={onClose}>
              <Icon icon="heroicons:check" className="h-3.5 w-3.5" />
              {t('motion.toolchainReady')}
            </Button>
          ) : (
            <Button
              variant="primary"
              size="sm"
              disabled={isBusy}
              onClick={() => void onInstall()}
            >
              <Icon icon="heroicons:arrow-down-tray" className="h-3.5 w-3.5" />
              {isBusy ? t('motion.toolchainInstalling') : t('motion.toolchainInstallBtn')}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
};
