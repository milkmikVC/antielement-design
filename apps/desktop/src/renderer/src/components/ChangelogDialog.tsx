import React, { useEffect } from 'react';
import { Icon } from '@iconify/react';
import type { AppUpdateState } from '@antielement/shared';
import { APP_VERSION, CHANGELOG_ENTRIES, type ChangelogEntry } from '@antielement/shared/version';
import { useI18n } from '../i18n';
import { Button } from './ui/button';

interface ChangelogDialogProps {
  open: boolean;
  onClose: () => void;
  updateState?: AppUpdateState | null;
  onCheckUpdates?: () => Promise<void>;
  onDownloadUpdate?: () => Promise<void>;
  onCancelDownload?: () => Promise<void>;
  onInstallUpdate?: () => Promise<void>;
  onOpenReleasePage?: () => Promise<void>;
}

function formatMegabytes(bytes: number | null): string {
  if (!bytes || bytes <= 0) {
    return '0 MB';
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function summarizeReleaseNotes(notes: string): string {
  const cleaned = notes
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/^#{1,6}\s+/, '').trim())
    .filter((line) => line.length > 0)
    .slice(0, 4)
    .join('\n');
  if (cleaned.length <= 280) {
    return cleaned;
  }
  return `${cleaned.slice(0, 277).trimEnd()}...`;
}

function renderInlineMarkdown(text: string): React.ReactNode {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  if (parts.length === 1) {
    return text;
  }
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} className="font-medium text-foreground">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code
          key={idx}
          className="rounded bg-foreground/[0.06] px-1 py-0.5 font-mono text-[0.9em] text-foreground"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

const ReleaseEntryBlock: React.FC<{ entry: ChangelogEntry }> = ({ entry }) => {
  const { t, locale } = useI18n();
  const isCurrent = entry.version === APP_VERSION;
  const localized = entry.locales?.[locale] ?? entry.locales?.en;
  const summary = localized?.summary ?? entry.summary;
  const sections = localized?.sections ?? entry.sections;

  const translateCategory = (category: string): string => {
    const normalized = category.trim().toLowerCase();
    if (normalized === 'added' || normalized === '新增') return t('changelog.catAdded');
    if (normalized === 'changed' || normalized === '变更' || normalized === '优化' || normalized === '改进') {
      return t('changelog.catChanged');
    }
    if (normalized === 'fixed' || normalized === '修复') return t('changelog.catFixed');
    return category;
  };

  return (
    <section className="py-5 first:pt-1 last:pb-1">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="text-[15px] font-semibold tracking-[-0.02em] text-foreground tabular-nums">
            v{entry.version}
          </h3>
          {isCurrent ? (
            <span className="inline-flex items-center rounded-full border border-accent/20 bg-accent/10 px-2 py-0.5 text-[10.5px] font-medium text-accent">
              {t('changelog.currentBadge')}
            </span>
          ) : null}
        </div>
        {entry.date ? (
          <span className="text-[12px] font-medium text-subtle-foreground tabular-nums">
            {entry.date}
          </span>
        ) : null}
      </div>

      {summary ? (
        <p className="mt-2 text-[13px] leading-relaxed text-muted-foreground">
          {renderInlineMarkdown(summary)}
        </p>
      ) : null}

      {sections.length > 0 ? (
        <div className="mt-3.5 space-y-3">
          {sections.map((section) => (
            <div key={`${entry.version}-${section.category}`}>
              <h4 className="text-[11.5px] font-semibold text-foreground/70">
                {translateCategory(section.category)}
              </h4>
              <ul className="mt-1.5 space-y-1.5 pl-4 text-[13px] leading-[1.6] text-foreground/90">
                {section.items.map((item, idx) => (
                  <li key={idx} className="list-disc marker:text-subtle-foreground">
                    {renderInlineMarkdown(item)}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
};

interface UpdateStatusBannerProps {
  updateState: AppUpdateState;
  onCheckUpdates?: () => Promise<void>;
  onDownloadUpdate?: () => Promise<void>;
  onCancelDownload?: () => Promise<void>;
  onInstallUpdate?: () => Promise<void>;
  onOpenReleasePage?: () => Promise<void>;
}

const UpdateStatusBanner: React.FC<UpdateStatusBannerProps> = ({
  updateState,
  onCheckUpdates,
  onDownloadUpdate,
  onCancelDownload,
  onInstallUpdate,
  onOpenReleasePage,
}) => {
  const { t } = useI18n();
  const { status, release, capability, capabilityReason, downloadedBytes, totalBytes, progressPercent } =
    updateState;

  if (status === 'checking') {
    return (
      <div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-surface-elevated/70 px-3.5 py-2.5">
        <div className="flex items-center gap-2 text-[12.5px] text-muted-foreground">
          <Icon icon="heroicons:arrow-path" className="h-3.5 w-3.5 animate-spin text-foreground/70" />
          <span>{t('changelog.checkingUpdates')}</span>
        </div>
        <Button variant="default" size="sm" disabled className="h-7 px-2.5 text-[11.5px]">
          {t('changelog.checkingShort')}
        </Button>
      </div>
    );
  }

  if (status === 'available' && release) {
    const summary = summarizeReleaseNotes(release.notes);
    const packageSize = release.packageSize ?? release.zipSize;
    return (
      <div className="rounded-xl border border-accent/25 bg-accent/[0.04] p-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="h-2 w-2 rounded-full bg-accent" />
            <span className="text-[13px] font-semibold text-foreground tabular-nums">
              {t('changelog.versionAvailable', { version: release.version })}
            </span>
            {packageSize ? (
              <span className="text-[11px] text-muted-foreground tabular-nums">
                ({formatMegabytes(packageSize)})
              </span>
            ) : null}
          </div>
          {onOpenReleasePage ? (
            <button
              type="button"
              onClick={() => void onOpenReleasePage()}
              className="cursor-pointer text-[11.5px] font-medium text-muted-foreground transition-colors hover:text-foreground"
            >
              {t('changelog.viewOnGithub')}
            </button>
          ) : null}
        </div>

        {summary ? (
          <p className="mt-2 whitespace-pre-line text-[12px] leading-relaxed text-muted-foreground">
            {summary}
          </p>
        ) : null}

        {capability !== 'auto-replace' && capabilityReason ? (
          <p className="mt-2 text-[11.5px] text-muted-foreground">{capabilityReason}</p>
        ) : null}

        <div className="mt-3 flex items-center gap-2">
          {capability === 'auto-replace' && onDownloadUpdate ? (
            <Button
              variant="primary"
              size="sm"
              className="h-8 rounded-[9px] bg-[#14161b] px-3 text-[12px] text-white hover:bg-[#232730]"
              onClick={() => void onDownloadUpdate()}
            >
              <Icon icon="heroicons:arrow-down-tray" className="h-3.5 w-3.5" />
              <span>{t('changelog.downloadUpdate')}</span>
            </Button>
          ) : onOpenReleasePage ? (
            <Button
              variant="primary"
              size="sm"
              className="h-8 rounded-[9px] bg-[#14161b] px-3 text-[12px] text-white hover:bg-[#232730]"
              onClick={() => void onOpenReleasePage()}
            >
              <Icon icon="heroicons:arrow-down-tray" className="h-3.5 w-3.5" />
              <span>{t('changelog.downloadOnGithub')}</span>
            </Button>
          ) : null}
        </div>
      </div>
    );
  }

  if (status === 'downloading' || status === 'verifying') {
    const isVerifying = status === 'verifying';
    const pct = progressPercent ?? 0;
    return (
      <div className="rounded-xl border border-border-strong bg-surface-elevated p-3.5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-[12.5px] font-medium text-foreground">
            <Icon
              icon="heroicons:arrow-path"
              className={`h-3.5 w-3.5 ${isVerifying ? 'animate-spin' : ''}`}
            />
            <span>
              {isVerifying
                ? t('changelog.verifyingVersion', { version: release?.version ?? '' })
                : t('changelog.downloadingVersion', { version: release?.version ?? '' })}
            </span>
          </div>
          <span className="text-[11.5px] font-medium text-muted-foreground tabular-nums">
            {totalBytes
              ? `${formatMegabytes(downloadedBytes)} / ${formatMegabytes(totalBytes)}${
                  progressPercent !== null ? ` · ${pct}%` : ''
                }`
              : formatMegabytes(downloadedBytes)}
          </span>
        </div>

        <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-foreground/[0.08]">
          <div
            className={`h-full rounded-full bg-accent transition-all duration-150 ${
              isVerifying ? 'animate-pulse' : ''
            }`}
            style={{ width: `${isVerifying ? 100 : Math.max(4, pct)}%` }}
          />
        </div>

        <div className="mt-2.5 flex justify-end">
          <Button
            variant="ghost"
            size="sm"
            disabled={isVerifying}
            className="h-7 px-2.5 text-[11.5px]"
            onClick={() => void onCancelDownload?.()}
          >
            {t('common.cancel')}
          </Button>
        </div>
      </div>
    );
  }

  if (status === 'ready-to-install' && release) {
    return (
      <div className="flex items-center justify-between gap-3 rounded-xl border border-success/25 bg-success/[0.06] p-3.5">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-[13px] font-semibold text-foreground">
            <Icon icon="heroicons:check-circle" className="h-4 w-4 shrink-0 text-success" />
            <span>{t('changelog.readyToInstall', { version: release.version })}</span>
          </div>
          <p className="mt-0.5 text-[11.5px] text-muted-foreground">
            {t('changelog.readyToInstallDesc')}
          </p>
        </div>
        {onInstallUpdate ? (
          <Button
            variant="primary"
            size="sm"
            className="h-8 shrink-0 rounded-[9px] bg-[#14161b] px-3 text-[12px] text-white hover:bg-[#232730]"
            onClick={() => void onInstallUpdate()}
          >
            {t('changelog.restartAndUpdate')}
          </Button>
        ) : null}
      </div>
    );
  }

  if (status === 'installing') {
    return (
      <div className="flex items-center gap-2.5 rounded-xl border border-border-strong bg-surface-elevated px-3.5 py-3 text-[12.5px] font-medium text-foreground">
        <Icon icon="heroicons:arrow-path" className="h-4 w-4 animate-spin" />
        <span>{t('changelog.installingUpdate')}</span>
      </div>
    );
  }

  if (status === 'error') {
    const handleRetry = () => {
      if (release && capability === 'auto-replace') {
        if (updateState.downloadedFilePath) {
          void onInstallUpdate?.();
        } else {
          void onDownloadUpdate?.();
        }
        return;
      }
      void onCheckUpdates?.();
    };

    return (
      <div className="rounded-xl border border-danger/25 bg-danger/[0.05] p-3.5">
        <div className="flex items-start gap-2 text-[12px] text-danger">
          <Icon icon="heroicons:exclamation-triangle" className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            {updateState.error && /rate limit/i.test(updateState.error)
              ? t('changelog.updateRateLimited')
              : (updateState.error ?? t('changelog.updateErrorFallback'))}
          </span>
        </div>
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          {updateState.canRetry ? (
            <Button variant="default" size="sm" className="h-7 px-2.5 text-[11.5px]" onClick={handleRetry}>
              {t('common.retry')}
            </Button>
          ) : null}
          {onOpenReleasePage ? (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2.5 text-[11.5px] text-foreground"
              onClick={() => void onOpenReleasePage()}
            >
              {t('changelog.openGithubReleases')}
            </Button>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-surface-elevated/70 px-3.5 py-2.5">
      <div className="flex items-center gap-2 text-[12.5px] text-muted-foreground">
        {status === 'up-to-date' ? (
          <>
            <Icon icon="heroicons:check-circle" className="h-4 w-4 shrink-0 text-success" />
            <span className="font-medium text-foreground">{t('changelog.upToDate')}</span>
            <span className="text-[11.5px] tabular-nums">(v{APP_VERSION})</span>
          </>
        ) : (
          <span>{t('changelog.currentVersionLabel', { version: APP_VERSION })}</span>
        )}
      </div>
      {onCheckUpdates ? (
        <Button
          variant="default"
          size="sm"
          className="h-7 px-2.5 text-[11.5px]"
          onClick={() => void onCheckUpdates()}
        >
          <Icon icon="heroicons:arrow-path" className="h-3.5 w-3.5" />
          <span>{t('changelog.checkForUpdates')}</span>
        </Button>
      ) : null}
    </div>
  );
};

/** Modal displaying in-app update controls and versioned release notes parsed from root CHANGELOG.md. */
export const ChangelogDialog: React.FC<ChangelogDialogProps> = ({
  open,
  onClose,
  updateState,
  onCheckUpdates,
  onDownloadUpdate,
  onCancelDownload,
  onInstallUpdate,
  onOpenReleasePage,
}) => {
  const { t } = useI18n();
  const isInstalling = updateState?.status === 'installing';

  useEffect(() => {
    if (!open) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isInstalling) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose, isInstalling]);

  if (!open) {
    return null;
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="ae-changelog-title"
      onClick={() => {
        if (!isInstalling) {
          onClose();
        }
      }}
      className="ae-fade-in ae-no-drag fixed inset-0 z-50 flex items-center justify-center bg-black/25 p-4 backdrop-blur-xs"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="ae-dialog-in flex w-full max-w-[540px] flex-col overflow-hidden rounded-2xl border border-border-strong bg-surface text-foreground shadow-[0_24px_64px_rgba(17,19,24,0.18)]"
      >
        <div className="flex items-start justify-between gap-3 px-6 pt-5 pb-4">
          <div className="flex items-center gap-3">
            <Icon icon="lucide:circle-fading-arrow-up" className="h-[26px] w-[26px] shrink-0 text-accent" />
            <div>
              <h2
                id="ae-changelog-title"
                className="text-[15px] font-semibold tracking-[-0.02em] text-foreground"
              >
                {t('changelog.title')}
              </h2>
              <p className="mt-0.5 text-[12px] text-muted-foreground">
                {t('changelog.subtitle')}
              </p>
            </div>
          </div>

          <Button
            variant="ghost"
            size="icon"
            disabled={isInstalling}
            className="h-7 w-7 shrink-0 rounded-lg text-muted-foreground"
            onClick={onClose}
            aria-label={t('changelog.closeAria')}
          >
            <Icon icon="heroicons:x-mark" className="h-4 w-4" />
          </Button>
        </div>

        {updateState ? (
          <div className="px-6 pb-3">
            <UpdateStatusBanner
              updateState={updateState}
              onCheckUpdates={onCheckUpdates}
              onDownloadUpdate={onDownloadUpdate}
              onCancelDownload={onCancelDownload}
              onInstallUpdate={onInstallUpdate}
              onOpenReleasePage={onOpenReleasePage}
            />
          </div>
        ) : null}

        <div className="ae-scroll-y max-h-[55vh] py-2 pr-[18px] pl-6">
          {CHANGELOG_ENTRIES.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border bg-background/40 px-6 py-10 text-center">
              <Icon icon="heroicons:document-text" className="h-7 w-7 text-subtle-foreground" />
              <p className="mt-2.5 text-[13px] font-medium text-foreground">
                {t('changelog.emptyTitle')}
              </p>
              <p className="mt-1 text-[12px] text-muted-foreground">
                {t('changelog.emptyDesc')}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-border">
              {CHANGELOG_ENTRIES.map((entry) => (
                <ReleaseEntryBlock key={`${entry.version}-${entry.date ?? 'nodate'}`} entry={entry} />
              ))}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-border px-6 py-3">
          <span className="text-[12px] font-medium tabular-nums text-subtle-foreground">
            {t('changelog.footerBrand', { version: APP_VERSION })}
          </span>
          <Button
            variant="default"
            size="sm"
            className="h-8 px-3.5 text-[12.5px]"
            disabled={isInstalling}
            onClick={onClose}
          >
            {t('common.close')}
          </Button>
        </div>
      </div>
    </div>
  );
};
