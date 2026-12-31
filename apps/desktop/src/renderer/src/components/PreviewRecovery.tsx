import { Icon } from '@iconify/react';
import { useI18n } from '../i18n';
import { Button } from './ui/button';

interface PreviewRecoveryProps {
  status: 'unresponsive' | 'stopped';
  onWait: () => void;
  onStop: () => void;
  onReload: () => void;
}

export function PreviewRecovery({ status, onWait, onStop, onReload }: PreviewRecoveryProps) {
  const { t } = useI18n();
  const stopped = status === 'stopped';

  return (
    <div
      data-preview-recovery={status}
      className="ae-no-drag absolute inset-0 z-50 flex overflow-auto bg-background/90 p-4"
    >
      <div className="m-auto w-full max-w-[456px] rounded-2xl border border-border bg-surface p-5 text-foreground shadow-[var(--ae-shadow-float)]">
        <div role="status">
          <h2 className="flex items-center gap-2 text-[15px] font-semibold">
            <Icon
              icon={stopped ? 'lucide:square' : 'heroicons:exclamation-triangle'}
              className="h-4.5 w-4.5 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
            {stopped ? t('canvas.previewStopped') : t('canvas.previewUnresponsive')}
          </h2>
          <p className="mt-2 text-[13px] leading-relaxed text-muted-foreground">
            {stopped ? t('canvas.previewStoppedHint') : t('canvas.previewUnresponsiveHint')}
          </p>
        </div>
        <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
          {!stopped && (
            <>
              <Button size="sm" variant="ghost" className="mr-auto" onClick={onWait}>
                {t('canvas.keepWaiting')}
              </Button>
              <Button size="sm" onClick={onStop}>
                {t('canvas.stopPreview')}
              </Button>
            </>
          )}
          <Button size="sm" variant="primary" onClick={onReload}>
            <Icon icon="heroicons:arrow-path" className="h-4 w-4" aria-hidden="true" />
            {t('canvas.reloadCanvas')}
          </Button>
        </div>
      </div>
    </div>
  );
}
