import React, { useEffect } from 'react';
import { Icon } from '@iconify/react';
import { APP_VERSION, CHANGELOG_ENTRIES, type ChangelogEntry } from '@antielement/shared/version';
import { useI18n } from '../i18n';
import { Button } from './ui/button';

interface ChangelogDialogProps {
  open: boolean;
  onClose: () => void;
}

function getCategoryBadgeClass(category: string): string {
  const normalized = category.trim().toLowerCase();
  if (normalized === 'added') {
    return 'border-emerald-500/20 bg-emerald-500/10 text-emerald-700';
  }
  if (normalized === 'changed') {
    return 'border-[#1a73e8]/20 bg-[#e8f0fe] text-[#1a73e8]';
  }
  if (normalized === 'fixed') {
    return 'border-amber-500/25 bg-amber-500/10 text-amber-800';
  }
  return 'border-border bg-black/[0.04] text-muted-foreground';
}

const ReleaseEntryBlock: React.FC<{ entry: ChangelogEntry }> = ({ entry }) => {
  const { t } = useI18n();
  const isCurrent = entry.version === APP_VERSION;

  const translateCategory = (category: string): string => {
    const normalized = category.trim().toLowerCase();
    if (normalized === 'added') return t('changelog.catAdded');
    if (normalized === 'changed') return t('changelog.catChanged');
    if (normalized === 'fixed') return t('changelog.catFixed');
    return category;
  };

  return (
    <section className="rounded-xl border border-border bg-background/60 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="text-[14px] font-semibold tracking-[-0.015em] text-foreground tabular-nums">
            v{entry.version}
          </h3>
          {isCurrent ? (
            <span className="inline-flex items-center rounded-full border border-accent/25 bg-accent/10 px-2 py-0.5 text-[10.5px] font-semibold text-accent">
              {t('changelog.currentBadge')}
            </span>
          ) : null}
        </div>
        {entry.date ? (
          <span className="text-[11.5px] font-medium text-muted-foreground tabular-nums">
            {entry.date}
          </span>
        ) : null}
      </div>

      {entry.summary ? (
        <p className="mt-2 text-[12.5px] leading-relaxed text-muted-foreground">{entry.summary}</p>
      ) : null}

      {entry.sections.length > 0 ? (
        <div className="mt-3 space-y-3">
          {entry.sections.map((section) => (
            <div key={`${entry.version}-${section.category}`}>
              <span
                className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-[10.5px] font-semibold tracking-[0.01em] ${getCategoryBadgeClass(
                  section.category,
                )}`}
              >
                {translateCategory(section.category)}
              </span>
              <ul className="mt-1.5 space-y-1.5 pl-4 text-[12.5px] leading-relaxed text-foreground/90">
                {section.items.map((item, idx) => (
                  <li key={idx} className="list-disc marker:text-subtle-foreground">
                    {item}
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

/** Modal displaying versioned release notes parsed from root CHANGELOG.md. */
export const ChangelogDialog: React.FC<ChangelogDialogProps> = ({ open, onClose }) => {
  const { t } = useI18n();

  useEffect(() => {
    if (!open) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) {
    return null;
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="ae-changelog-title"
      onClick={onClose}
      className="ae-fade-in fixed inset-0 z-50 flex items-center justify-center bg-black/25 p-4 backdrop-blur-xs"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="ae-dialog-in flex w-full max-w-[560px] flex-col overflow-hidden rounded-2xl border border-border-strong bg-surface text-foreground shadow-[0_24px_64px_rgba(17,19,24,0.18)]"
      >
        <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
          <div className="flex items-start gap-3">
            <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-border bg-background text-foreground">
              <Icon icon="heroicons:sparkles" className="h-4.5 w-4.5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2
                  id="ae-changelog-title"
                  className="text-[15px] font-semibold tracking-[-0.02em] text-foreground"
                >
                  {t('changelog.title')}
                </h2>
                <span className="inline-flex items-center rounded-full border border-border bg-background px-2 py-0.5 text-[11px] font-medium tabular-nums text-muted-foreground">
                  v{APP_VERSION}
                </span>
              </div>
              <p className="mt-0.5 text-[12.5px] text-muted-foreground">
                {t('changelog.subtitle')}
              </p>
            </div>
          </div>

          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 shrink-0 rounded-lg text-muted-foreground"
            onClick={onClose}
            aria-label={t('changelog.closeAria')}
          >
            <Icon icon="heroicons:x-mark" className="h-4 w-4" />
          </Button>
        </div>

        <div className="max-h-[60vh] overflow-y-auto px-5 py-4">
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
            <div className="space-y-3.5">
              {CHANGELOG_ENTRIES.map((entry) => (
                <ReleaseEntryBlock key={`${entry.version}-${entry.date ?? 'nodate'}`} entry={entry} />
              ))}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-border px-5 py-3.5">
          <span className="text-[12px] font-medium tabular-nums text-muted-foreground">
            {t('changelog.footerBrand', { version: APP_VERSION })}
          </span>
          <Button variant="primary" onClick={onClose}>
            {t('common.close')}
          </Button>
        </div>
      </div>
    </div>
  );
};
