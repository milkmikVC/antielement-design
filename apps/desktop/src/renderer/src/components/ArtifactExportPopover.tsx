import React, { useState } from 'react';
import { Icon } from '@iconify/react';
import type { ExportFormat, ExportProgressEvent } from '@antielement/shared';
import { useI18n } from '../i18n';
import { Button } from './ui/button';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';

interface ArtifactExportPopoverProps {
  artifactTitle: string;
  totalFrames: number;
  exporting: boolean;
  progress: ExportProgressEvent | null;
  onExport: (format: ExportFormat) => Promise<void>;
}

export const ArtifactExportPopover: React.FC<ArtifactExportPopoverProps> = ({
  artifactTitle,
  totalFrames,
  exporting,
  progress,
  onExport,
}) => {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [showMore, setShowMore] = useState(false);

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) {
      setShowMore(false);
    }
  };

  const runExport = async (format: ExportFormat) => {
    await onExport(format);
    setOpen(false);
    setShowMore(false);
  };

  const isMulti = totalFrames > 1;
  const pdfFormat: ExportFormat = isMulti ? 'all-pdf' : 'frame-pdf';
  const pngFormat: ExportFormat = isMulti ? 'all-png-zip-2x' : 'frame-png-2x';

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          title={t('export.triggerTitle')}
          className="h-8.5 w-8.5 rounded-[10px]"
          aria-label={t('export.triggerAria')}
        >
          <Icon icon="heroicons:arrow-down-tray" className="h-[18px] w-[18px]" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[372px] rounded-2xl p-4">
        <div className="mb-3 flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="truncate text-[15px] font-semibold tracking-[-0.02em] text-foreground">
              {artifactTitle}
            </h3>
            <p className="mt-0.5 text-[12.5px] text-muted-foreground">
              {t('export.subtitle')}
            </p>
          </div>
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 shrink-0 rounded-lg"
            onClick={() => handleOpenChange(false)}
            aria-label={t('export.closeAria')}
          >
            <Icon icon="heroicons:x-mark" className="h-4 w-4" />
          </Button>
        </div>

        {exporting ? (
          <div className="mb-3 flex items-center gap-2 rounded-xl border border-border bg-surface-elevated px-3 py-2 text-[12px] text-foreground">
            <Icon icon="heroicons:arrow-path" className="h-4 w-4 animate-spin text-accent" />
            <span className="truncate">
              {progress && progress.total > 1
                ? t('export.progressItem', {
                    current: progress.current,
                    total: progress.total,
                    label: progress.label,
                  })
                : t('export.rendering')}
            </span>
          </div>
        ) : null}

        {!showMore ? (
          <div className="space-y-1.5">
            <button
              type="button"
              disabled={exporting}
              onClick={() => void runExport('artifact-html')}
              className="group flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl border border-border bg-surface px-3 py-2.5 text-left transition-colors hover:border-border-strong hover:bg-surface-elevated disabled:cursor-not-allowed disabled:opacity-55"
            >
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] border border-border bg-surface-elevated text-foreground">
                  <Icon icon="lucide:code-2" className="h-4.5 w-4.5" />
                </div>
                <div className="min-w-0">
                  <div className="text-[13.5px] font-semibold text-foreground">HTML</div>
                  <div className="truncate text-[12px] text-muted-foreground">
                    {t('export.htmlDesc')}
                  </div>
                </div>
              </div>
              <Icon
                icon="heroicons:arrow-down-tray"
                className="h-4 w-4 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground"
              />
            </button>

            <button
              type="button"
              disabled={exporting}
              onClick={() => void runExport(pdfFormat)}
              className="group flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl border border-border bg-surface px-3 py-2.5 text-left transition-colors hover:border-border-strong hover:bg-surface-elevated disabled:cursor-not-allowed disabled:opacity-55"
            >
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] border border-red-500/20 bg-red-500/10 text-[10px] font-bold tracking-tight text-red-600">
                  PDF
                </div>
                <div className="min-w-0">
                  <div className="text-[13.5px] font-semibold text-foreground">PDF</div>
                  <div className="truncate text-[12px] text-muted-foreground">
                    {isMulti
                      ? t('export.pdfAllDesc', { count: totalFrames })
                      : t('export.pdfSingleDesc')}
                  </div>
                </div>
              </div>
              <Icon
                icon="heroicons:arrow-down-tray"
                className="h-4 w-4 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground"
              />
            </button>

            <button
              type="button"
              disabled={exporting}
              onClick={() => void runExport(pngFormat)}
              className="group flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl border border-border bg-surface px-3 py-2.5 text-left transition-colors hover:border-border-strong hover:bg-surface-elevated disabled:cursor-not-allowed disabled:opacity-55"
            >
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] border border-border bg-surface-elevated text-foreground">
                  <Icon icon="lucide:image" className="h-4.5 w-4.5" />
                </div>
                <div className="min-w-0">
                  <div className="text-[13.5px] font-semibold text-foreground">PNG</div>
                  <div className="truncate text-[12px] text-muted-foreground">
                    {isMulti
                      ? t('export.pngAllDesc', { count: totalFrames })
                      : t('export.pngSingleDesc')}
                  </div>
                </div>
              </div>
              <Icon
                icon="heroicons:arrow-down-tray"
                className="h-4 w-4 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground"
              />
            </button>

            <button
              type="button"
              onClick={() => setShowMore(true)}
              className="group flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl border border-transparent px-3 py-2.5 text-left transition-colors hover:border-border hover:bg-surface-elevated"
            >
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] border border-border bg-surface-elevated text-foreground">
                  <Icon icon="lucide:layout-grid" className="h-4.5 w-4.5" />
                </div>
                <div className="min-w-0">
                  <div className="text-[13.5px] font-semibold text-foreground">
                    {t('export.moreTitle')}
                  </div>
                  <div className="truncate text-[12px] text-muted-foreground">
                    {t('export.moreDesc')}
                  </div>
                </div>
              </div>
              <Icon
                icon="heroicons:chevron-right"
                className="h-4 w-4 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground"
              />
            </button>
          </div>
        ) : (
          <div className="space-y-1.5">
            <button
              type="button"
              onClick={() => setShowMore(false)}
              className="mb-1 inline-flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-[12px] font-medium text-muted-foreground hover:bg-surface-hover hover:text-foreground"
            >
              <Icon icon="heroicons:chevron-left" className="h-3.5 w-3.5" />
              <span>{t('common.back')}</span>
            </button>

            <button
              type="button"
              disabled={exporting}
              onClick={() => void runExport(isMulti ? 'all-png-zip-1x' : 'frame-png-1x')}
              className="flex w-full cursor-pointer items-center justify-between rounded-xl border border-border px-3 py-2.5 text-left hover:border-border-strong hover:bg-surface-elevated disabled:opacity-55"
            >
              <div>
                <div className="text-[13px] font-semibold text-foreground">
                  {isMulti ? t('export.allPng1xTitle') : t('export.png1xTitle')}
                </div>
                <div className="text-[11.5px] text-muted-foreground">
                  {isMulti
                    ? t('export.allPng1xDesc', { count: totalFrames })
                    : t('export.png1xDesc')}
                </div>
              </div>
              <Icon icon="heroicons:arrow-down-tray" className="h-4 w-4 text-muted-foreground" />
            </button>

            <button
              type="button"
              disabled={exporting}
              onClick={() => void runExport(isMulti ? 'all-png-zip-2x' : 'frame-png-2x')}
              className="flex w-full cursor-pointer items-center justify-between rounded-xl border border-border px-3 py-2.5 text-left hover:border-border-strong hover:bg-surface-elevated disabled:opacity-55"
            >
              <div>
                <div className="text-[13px] font-semibold text-foreground">
                  {isMulti ? t('export.allPng2xTitle') : t('export.png2xTitle')}
                </div>
                <div className="text-[11.5px] text-muted-foreground">
                  {isMulti
                    ? t('export.allPng2xDesc', { count: totalFrames })
                    : t('export.png2xDesc')}
                </div>
              </div>
              <Icon icon="heroicons:arrow-down-tray" className="h-4 w-4 text-muted-foreground" />
            </button>

            <button
              type="button"
              disabled={exporting}
              onClick={() => void runExport('artifact-zip')}
              className="flex w-full cursor-pointer items-center justify-between rounded-xl border border-border px-3 py-2.5 text-left hover:border-border-strong hover:bg-surface-elevated disabled:opacity-55"
            >
              <div>
                <div className="text-[13px] font-semibold text-foreground">
                  {t('export.archiveTitle')}
                </div>
                <div className="text-[11.5px] text-muted-foreground">
                  {t('export.archiveDesc')}
                </div>
              </div>
              <Icon icon="heroicons:arrow-down-tray" className="h-4 w-4 text-muted-foreground" />
            </button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
};
