import React, { useEffect, useMemo, useState } from 'react';
import { Icon } from '@iconify/react';
import type { AntigravityIntegrationStatus } from '@antielement/shared';
import { useI18n } from '../i18n';
import { isWindowsPlatform } from '../lib/platform';
import { Button } from './ui/button';

interface AntigravitySetupDialogProps {
  open: boolean;
  status: AntigravityIntegrationStatus | null;
  checking: boolean;
  installing: boolean;
  checkError: string | null;
  installNotice: string | null;
  onRecheck: () => Promise<void>;
  onInstallPlugin: () => Promise<void>;
  onClose: () => void;
}

interface QuickPromptRow {
  id: string;
  title: string;
  preview: string;
  prompt: string;
}

export const AntigravitySetupDialog: React.FC<AntigravitySetupDialogProps> = ({
  open,
  status,
  checking,
  installing,
  checkError,
  installNotice,
  onRecheck,
  onInstallPlugin,
  onClose,
}) => {
  const { t } = useI18n();
  const state = status?.state ?? 'not-installed';
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const quickPrompts = useMemo<QuickPromptRow[]>(
    () => [
      {
        id: 'layout',
        title: t('setup.presetExploreTitle'),
        preview: t('setup.presetExplorePreview'),
        prompt: t('setup.presetExplorePrompt'),
      },
      {
        id: 'design-system',
        title: t('setup.presetDsTitle'),
        preview: t('setup.presetDsPreview'),
        prompt: t('setup.presetDsPrompt'),
      },
      {
        id: 'comments',
        title: t('setup.presetCommentsTitle'),
        preview: t('setup.presetCommentsPreview'),
        prompt: t('setup.presetCommentsPrompt'),
      },
    ],
    [t],
  );

  useEffect(() => {
    if (!open) {
      return;
    }
    setCopiedKey(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const manualPrompt = useMemo(() => {
    const isWin = isWindowsPlatform();
    const pluginDir =
      status?.pluginInstallPath ??
      (isWin
        ? '%USERPROFILE%\\.gemini\\config\\plugins\\antielement-design'
        : '~/.gemini/config/plugins/antielement-design');
    if (state === 'disabled') {
      return t('setup.disabledPrompt', { pluginDir });
    }
    return isWin
      ? t('setup.installPromptWin', { pluginDir })
      : t('setup.installPrompt', { pluginDir });
  }, [state, status?.pluginInstallPath, t]);

  if (!open) {
    return null;
  }

  const copyText = async (key: string, text: string) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const el = document.createElement('textarea');
        el.value = text;
        el.style.position = 'fixed';
        el.style.opacity = '0';
        document.body.appendChild(el);
        el.select();
        document.execCommand('copy');
        document.body.removeChild(el);
      }
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 2000);
    } catch {
      // Clipboard blocked or unavailable.
    }
  };

  const badgeMeta =
    state === 'connected'
      ? {
          dot: 'bg-success',
          pill: 'border-success/25 bg-success/10 text-success',
          label: t('setup.badgeConnected'),
        }
      : state === 'needs-restart'
        ? {
            dot: 'bg-amber-500',
            pill: 'border-amber-500/25 bg-amber-500/10 text-amber-700',
            label: t('setup.badgeNeedsRestart'),
          }
        : state === 'disabled'
          ? {
              dot: 'bg-amber-500',
              pill: 'border-amber-500/25 bg-amber-500/10 text-amber-700',
              label: t('setup.badgeDisabled'),
            }
          : {
              dot: 'bg-accent',
              pill: 'border-accent/25 bg-accent/10 text-accent',
              label: t('setup.badgeNotInstalled'),
            };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="ae-agy-dialog-title"
      onClick={onClose}
      className="ae-fade-in ae-no-drag fixed inset-0 z-50 flex items-center justify-center bg-black/25 p-4 backdrop-blur-xs"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="ae-dialog-in w-full max-w-[440px] rounded-2xl border border-border-strong bg-surface p-5 text-foreground shadow-[0_24px_64px_rgba(17,19,24,0.18)]"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <h2
              id="ae-agy-dialog-title"
              className="text-[15.5px] font-semibold tracking-[-0.02em] text-foreground"
            >
              {state === 'connected' ? t('setup.titleConnected') : t('setup.titleConnect')}
            </h2>
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium ${badgeMeta.pill}`}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${badgeMeta.dot}`} />
              {badgeMeta.label}
            </span>
          </div>
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 shrink-0 rounded-lg text-muted-foreground"
            onClick={onClose}
            aria-label={t('setup.closeAria')}
          >
            <Icon icon="heroicons:x-mark" className="h-4 w-4" />
          </Button>
        </div>

        {/* Body by state */}
        <div className="mt-3.5">
          {state === 'not-installed' ? (
            <div className="space-y-3">
              <p className="text-[12.5px] leading-relaxed text-muted-foreground">
                {t('setup.notInstalledSubtitle')}
              </p>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-3 rounded-xl border border-border-strong bg-surface-elevated px-3.5 py-3">
                  <div className="min-w-0">
                    <div className="text-[13px] font-semibold text-foreground">
                      {t('setup.installStep1Title')}
                    </div>
                    <div className="mt-0.5 text-[11.5px] text-muted-foreground">
                      {t('setup.installStep1Desc')}
                    </div>
                  </div>
                  {status?.pluginSourcePath ? (
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      disabled={installing || checking}
                      className="h-8 shrink-0 rounded-[9px] bg-[#14161b] px-3 text-[12px] text-white hover:bg-[#232730]"
                      onClick={() => void onInstallPlugin()}
                    >
                      <Icon
                        icon={installing ? 'heroicons:arrow-path' : 'heroicons:arrow-down-tray'}
                        className={`h-3.5 w-3.5 ${installing ? 'animate-spin' : ''}`}
                      />
                      <span>{installing ? t('setup.installing') : t('setup.installPlugin')}</span>
                    </Button>
                  ) : null}
                </div>

                <div className="rounded-xl border border-border bg-background/50 px-3.5 py-2.5">
                  <div className="text-[12.5px] font-medium text-foreground/80">
                    {t('setup.installStep2Title')}
                  </div>
                  <div className="mt-0.5 text-[11.5px] text-muted-foreground">
                    {t('setup.installStep2Desc')}
                  </div>
                </div>
              </div>

              <div className="pt-0.5">
                <button
                  type="button"
                  onClick={() => void copyText('manual-setup', manualPrompt)}
                  className="inline-flex cursor-pointer items-center gap-1.5 text-[11.5px] font-medium text-muted-foreground transition-colors hover:text-foreground"
                >
                  <Icon
                    icon={
                      copiedKey === 'manual-setup'
                        ? 'heroicons:check'
                        : 'heroicons:clipboard-document'
                    }
                    className={`h-3.5 w-3.5 ${copiedKey === 'manual-setup' ? 'text-success' : ''}`}
                  />
                  <span>
                    {copiedKey === 'manual-setup'
                      ? t('setup.manualSetupCopied')
                      : t('setup.manualSetupLink')}
                  </span>
                </button>
              </div>
            </div>
          ) : null}

          {state === 'disabled' ? (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-3 rounded-xl border border-border-strong bg-surface-elevated px-3.5 py-3">
                <div className="min-w-0">
                  <div className="text-[13px] font-semibold text-foreground">
                    {t('setup.disabledStep1Title')}
                  </div>
                  <div className="mt-0.5 text-[11.5px] text-muted-foreground">
                    {t('setup.disabledStep1Desc')}
                  </div>
                </div>
                <Button
                  type="button"
                  variant="default"
                  size="sm"
                  className="h-8 shrink-0"
                  onClick={() => void copyText('disabled-help', manualPrompt)}
                >
                  <Icon
                    icon={
                      copiedKey === 'disabled-help'
                        ? 'heroicons:check'
                        : 'heroicons:clipboard-document'
                    }
                    className={`h-3.5 w-3.5 ${copiedKey === 'disabled-help' ? 'text-success' : ''}`}
                  />
                  <span>
                    {copiedKey === 'disabled-help' ? t('common.copied') : t('setup.copyHelpPrompt')}
                  </span>
                </Button>
              </div>

              <div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-background/50 px-3.5 py-3">
                <div className="min-w-0">
                  <div className="text-[13px] font-semibold text-foreground">
                    {t('setup.disabledStep2Title')}
                  </div>
                  <div className="mt-0.5 text-[11.5px] text-muted-foreground">
                    {t('setup.disabledStep2Desc')}
                  </div>
                </div>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  disabled={checking || installing}
                  className="h-8 shrink-0 rounded-[9px] bg-[#14161b] px-3 text-[12px] text-white hover:bg-[#232730]"
                  onClick={() => void onRecheck()}
                >
                  <Icon
                    icon="heroicons:arrow-path"
                    className={`h-3.5 w-3.5 ${checking ? 'animate-spin' : ''}`}
                  />
                  <span>{checking ? t('setup.checking') : t('setup.recheck')}</span>
                </Button>
              </div>
            </div>
          ) : null}

          {state === 'needs-restart' ? (
            <div className="space-y-3">
              <div className="space-y-2">
                <div className="flex items-center gap-2.5 rounded-xl border border-border bg-background/50 px-3.5 py-2.5 text-[12.5px] text-muted-foreground">
                  <Icon icon="heroicons:check-circle" className="h-4 w-4 shrink-0 text-success" />
                  <span>
                    {t('setup.pluginInstalledLabel')}
                    {status?.pluginInstalledVersion ? ` (v${status.pluginInstalledVersion})` : ''}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-3 rounded-xl border border-border-strong bg-surface-elevated px-3.5 py-3">
                  <div className="min-w-0">
                    <div className="text-[13px] font-semibold text-foreground">
                      {t('setup.restartStep2Title')}
                    </div>
                    <div className="mt-0.5 text-[11.5px] text-muted-foreground">
                      {t('setup.restartStep2Desc')}
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    disabled={checking || installing}
                    className="h-8 shrink-0 rounded-[9px] bg-[#14161b] px-3 text-[12px] text-white hover:bg-[#232730]"
                    onClick={() => void onRecheck()}
                  >
                    <Icon
                      icon="heroicons:arrow-path"
                      className={`h-3.5 w-3.5 ${checking ? 'animate-spin' : ''}`}
                    />
                    <span>{checking ? t('setup.checking') : t('setup.recheck')}</span>
                  </Button>
                </div>
              </div>

              <div className="border-t border-border pt-3">
                <button
                  type="button"
                  onClick={() => void copyText('test-prompt', quickPrompts[0]!.prompt)}
                  className="group flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl border border-border bg-background/60 px-3.5 py-2.5 text-left transition-colors hover:border-border-strong hover:bg-surface-elevated"
                >
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-semibold text-foreground">
                      {t('setup.sendTestPrompt')}
                    </div>
                    <div className="mt-0.5 truncate text-[11.5px] text-muted-foreground">
                      {quickPrompts[0]!.preview}
                    </div>
                  </div>
                  <span
                    className={`inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                      copiedKey === 'test-prompt'
                        ? 'border-success/30 bg-success/10 text-success'
                        : 'border-border bg-surface text-muted-foreground group-hover:text-foreground'
                    }`}
                  >
                    <Icon
                      icon={
                        copiedKey === 'test-prompt'
                          ? 'heroicons:check'
                          : 'heroicons:clipboard-document'
                      }
                      className="h-3 w-3"
                    />
                    <span>{copiedKey === 'test-prompt' ? t('common.copied') : t('common.copy')}</span>
                  </span>
                </button>
              </div>
            </div>
          ) : null}

          {state === 'connected' ? (
            <div className="space-y-3">
              {status?.pluginOutdated && status.pluginSourcePath ? (
                <div className="flex items-center justify-between gap-2.5 rounded-xl border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-800">
                  <span className="truncate">
                    {t('setup.outdatedNotice', {
                      installed: status.pluginInstalledVersion ?? '',
                      bundled: status.pluginBundledVersion ?? '',
                    })}
                  </span>
                  <Button
                    type="button"
                    variant="default"
                    size="sm"
                    disabled={installing || checking}
                    className="h-7 shrink-0 px-2.5 text-[11.5px]"
                    onClick={() => void onInstallPlugin()}
                  >
                    {installing ? t('setup.updating') : t('setup.updateShort')}
                  </Button>
                </div>
              ) : status?.pluginAutoSyncedVersion ? (
                <div className="flex items-center gap-2 rounded-xl border border-border bg-background/60 px-3 py-2 text-[11.5px] text-muted-foreground">
                  <Icon
                    icon="heroicons:information-circle"
                    className="h-4 w-4 shrink-0 text-foreground/70"
                  />
                  <span>
                    {t('setup.autoSyncedNotice', { version: status.pluginAutoSyncedVersion })}
                  </span>
                </div>
              ) : null}

              <p className="text-[12.5px] text-muted-foreground">
                {t('setup.quickPromptsHint')}
              </p>

              <div className="space-y-2">
                {quickPrompts.map((item) => {
                  const isCopied = copiedKey === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => void copyText(item.id, item.prompt)}
                      className="group flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl border border-border bg-background/60 px-3.5 py-2.5 text-left transition-colors hover:border-border-strong hover:bg-surface-elevated"
                    >
                      <div className="min-w-0">
                        <div className="text-[13px] font-semibold text-foreground">
                          {item.title}
                        </div>
                        <div className="mt-0.5 truncate text-[11.5px] text-muted-foreground">
                          {item.preview}
                        </div>
                      </div>
                      <span
                        className={`inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                          isCopied
                            ? 'border-success/30 bg-success/10 text-success'
                            : 'border-border bg-surface text-muted-foreground group-hover:text-foreground'
                        }`}
                      >
                        <Icon
                          icon={isCopied ? 'heroicons:check' : 'heroicons:clipboard-document'}
                          className="h-3 w-3"
                        />
                        <span>{isCopied ? t('common.copied') : t('common.copy')}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>

        {/* Notices / Errors */}
        {installNotice ? (
          <div className="mt-3 flex items-center gap-2 rounded-lg border border-success/30 bg-success-soft px-3 py-2 text-[12px] text-success">
            <Icon icon="heroicons:check-circle" className="h-4 w-4 shrink-0" />
            <span>{installNotice}</span>
          </div>
        ) : null}

        {checkError ? (
          <div className="mt-3 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-[12px] text-danger">
            {checkError}
          </div>
        ) : null}

        {/* Minimal Footer */}
        <div className="mt-4 flex items-center justify-between gap-2 border-t border-border pt-3.5">
          <div className="flex items-center gap-1.5">
            {state !== 'not-installed' && status?.pluginSourcePath ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={installing || checking}
                className="h-7 px-2 text-[11.5px] text-muted-foreground"
                onClick={() => void onInstallPlugin()}
              >
                {installing
                  ? t('setup.updating')
                  : status.pluginOutdated
                    ? t('setup.updatePlugin')
                    : t('setup.reinstallPlugin')}
              </Button>
            ) : null}

            {state === 'connected' || state === 'not-installed' ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={checking || installing}
                className="h-7 px-2 text-[11.5px] text-muted-foreground"
                onClick={() => void onRecheck()}
              >
                <Icon
                  icon="heroicons:arrow-path"
                  className={`h-3.5 w-3.5 ${checking ? 'animate-spin' : ''}`}
                />
                <span>{checking ? t('setup.checking') : t('setup.recheck')}</span>
              </Button>
            ) : null}
          </div>

          <Button type="button" variant="default" size="sm" onClick={onClose}>
            {state === 'connected' ? t('setup.done') : t('common.close')}
          </Button>
        </div>
      </div>
    </div>
  );
};
