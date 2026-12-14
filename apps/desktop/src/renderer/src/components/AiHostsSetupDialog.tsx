import React, { useEffect, useMemo, useState } from 'react';
import { Icon } from '@iconify/react';
import type {
  AiHostConnectionState,
  AiHostId,
  AiHostIntegrationStatus,
  AiHostsIntegrationStatus,
  DaemonDiagnostics,
} from '@antielement/shared';
import { useI18n } from '../i18n';
import { isWindowsPlatform } from '../lib/platform';
import { Button } from './ui/button';

interface AiHostsSetupDialogProps {
  open: boolean;
  hosts: AiHostsIntegrationStatus | null;
  diagnostics: DaemonDiagnostics | null;
  checking: boolean;
  installingHost: AiHostId | null;
  uninstallingHost: AiHostId | null;
  restartingDaemon: boolean;
  checkError: string | null;
  installNotice: string | null;
  onRecheck: () => Promise<void>;
  onInstallPlugin: (host: AiHostId) => Promise<void>;
  onUninstallPlugin: (host: AiHostId) => Promise<void>;
  onRestartDaemon: () => Promise<void>;
  onClose: () => void;
}

interface QuickPromptRow {
  id: string;
  title: string;
  preview: string;
  prompt: string;
}

function getStatusDotClass(status: AiHostIntegrationStatus | null | undefined): string {
  const state: AiHostConnectionState = status?.state ?? 'not-installed';
  if (state === 'connected') {
    return status?.pluginOutdated ? 'bg-amber-500' : 'bg-success';
  }
  if (state === 'configured') {
    return status?.pluginOutdated ? 'bg-amber-500' : 'bg-success';
  }
  if (state === 'needs-restart' || state === 'disabled') {
    return 'bg-amber-500';
  }
  return 'bg-accent';
}

export const AiHostsSetupDialog: React.FC<AiHostsSetupDialogProps> = ({
  open,
  hosts,
  diagnostics,
  checking,
  installingHost,
  uninstallingHost,
  restartingDaemon,
  checkError,
  installNotice,
  onRecheck,
  onInstallPlugin,
  onUninstallPlugin,
  onRestartDaemon,
  onClose,
}) => {
  const { t } = useI18n();
  const [activeHost, setActiveHost] = useState<AiHostId>('antigravity');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [preparingCodexManual, setPreparingCodexManual] = useState(false);
  const [codexManualError, setCodexManualError] = useState<string | null>(null);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);

  const agyStatus = hosts?.antigravity ?? null;
  const codexStatus = hosts?.codex ?? null;
  const status = activeHost === 'codex' ? codexStatus : agyStatus;
  const state: AiHostConnectionState = status?.state ?? 'not-installed';

  const isInstallingCurrent = installingHost === activeHost;
  const isUninstallingCurrent = uninstallingHost === activeHost;
  const isBusy =
    checking || installingHost !== null || uninstallingHost !== null || restartingDaemon;

  useEffect(() => {
    if (!open) {
      return;
    }
    setCopiedKey(null);
    setPreparingCodexManual(false);
    setCodexManualError(null);
    setDiagnosticsOpen(Boolean(diagnostics?.protocolOutdated || diagnostics?.ownership === 'disconnected'));
    // Default to Codex tab when only Codex is installed/connected.
    if (
      hosts &&
      !hosts.antigravity.pluginInstalled &&
      (hosts.codex.pluginInstalled || hosts.codex.cliPath)
    ) {
      setActiveHost('codex');
    }
  }, [open]);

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

  const antigravityPrompts = useMemo<QuickPromptRow[]>(
    () => [
      {
        id: 'agy-layout',
        title: t('setup.presetExploreTitle'),
        preview: t('setup.presetExplorePreview'),
        prompt: t('setup.presetExplorePrompt'),
      },
      {
        id: 'agy-design-system',
        title: t('setup.presetDsTitle'),
        preview: t('setup.presetDsPreview'),
        prompt: t('setup.presetDsPrompt'),
      },
      {
        id: 'agy-comments',
        title: t('setup.presetCommentsTitle'),
        preview: t('setup.presetCommentsPreview'),
        prompt: t('setup.presetCommentsPrompt'),
      },
    ],
    [t],
  );

  const codexPrompts = useMemo<QuickPromptRow[]>(
    () => [
      {
        id: 'codex-layout',
        title: t('setup.presetExploreTitle'),
        preview: t('setup.codexPresetExplorePreview'),
        prompt: t('setup.codexPresetExplorePrompt'),
      },
      {
        id: 'codex-design-system',
        title: t('setup.presetDsTitle'),
        preview: t('setup.codexPresetDsPreview'),
        prompt: t('setup.codexPresetDsPrompt'),
      },
      {
        id: 'codex-comments',
        title: t('setup.presetCommentsTitle'),
        preview: t('setup.codexPresetCommentsPreview'),
        prompt: t('setup.codexPresetCommentsPrompt'),
      },
    ],
    [t],
  );

  const quickPrompts = activeHost === 'codex' ? codexPrompts : antigravityPrompts;

  const antigravityManualPrompt = useMemo(() => {
    const isWin = isWindowsPlatform();
    const pluginDir =
      agyStatus?.pluginInstallPath ??
      (isWin
        ? '%USERPROFILE%\\.gemini\\config\\plugins\\antielement-design'
        : '~/.gemini/config/plugins/antielement-design');
    if (agyStatus?.state === 'disabled') {
      return t('setup.disabledPrompt', { pluginDir });
    }
    return isWin
      ? t('setup.installPromptWin', { pluginDir })
      : t('setup.installPrompt', { pluginDir });
  }, [agyStatus?.pluginInstallPath, agyStatus?.state, t]);

  const codexManualCliCommand = useMemo(() => {
    const isWin = isWindowsPlatform();
    const marketplacePath =
      codexStatus?.marketplacePath ??
      (isWin
        ? '%USERPROFILE%\\.antielement-design\\codex-marketplace'
        : '~/.antielement-design/codex-marketplace');
    const pluginId = codexStatus?.pluginId ?? 'antielement-design@antielement-design';
    return `codex plugin marketplace add "${marketplacePath}" && codex plugin add ${pluginId}`;
  }, [codexStatus?.marketplacePath, codexStatus?.pluginId]);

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

  const handleCopyCodexManualCli = async () => {
    if (preparingCodexManual) {
      return;
    }
    setCodexManualError(null);
    if (!window.antielement?.prepareCodexMarketplace) {
      await copyText('codex-manual-cli', codexManualCliCommand);
      return;
    }
    setPreparingCodexManual(true);
    try {
      const prepared = await window.antielement.prepareCodexMarketplace();
      if (!prepared?.ok || !prepared.marketplacePath) {
        setCodexManualError(t('setup.codexManualCliError'));
        return;
      }
      const pluginId =
        prepared.pluginId || codexStatus?.pluginId || 'antielement-design@antielement-design';
      const cmd = `codex plugin marketplace add "${prepared.marketplacePath}" && codex plugin add ${pluginId}`;
      await copyText('codex-manual-cli', cmd);
    } catch {
      setCodexManualError(t('setup.codexManualCliError'));
    } finally {
      setPreparingCodexManual(false);
    }
  };

  const badgeMeta =
    state === 'connected'
      ? {
          dot: 'bg-success',
          pill: 'border-success/25 bg-success/10 text-success',
          label: t('setup.badgeConnected'),
        }
      : state === 'configured'
        ? {
            dot: 'bg-success',
            pill: 'border-success/25 bg-success/10 text-success',
            label: t('setup.badgeReady'),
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

  const renderQuickPromptsList = (hintText: string) => (
    <>
      <p className="text-[12.5px] text-muted-foreground">{hintText}</p>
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
                <div className="text-[13px] font-semibold text-foreground">{item.title}</div>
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
    </>
  );

  const renderVersionBanners = () => {
    if (status?.pluginOutdated && status.pluginSourcePath) {
      return (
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
            disabled={isBusy}
            className="h-7 shrink-0 px-2.5 text-[11.5px]"
            onClick={() => void onInstallPlugin(activeHost)}
          >
            {isInstallingCurrent ? t('setup.updating') : t('setup.updateShort')}
          </Button>
        </div>
      );
    }
    if (status?.pluginAutoSyncedVersion) {
      return (
        <div className="flex items-center gap-2 rounded-xl border border-border bg-background/60 px-3 py-2 text-[11.5px] text-muted-foreground">
          <Icon
            icon="heroicons:information-circle"
            className="h-4 w-4 shrink-0 text-foreground/70"
          />
          <span>
            {activeHost === 'codex'
              ? t('setup.codexAutoSyncedNotice', { version: status.pluginAutoSyncedVersion })
              : t('setup.autoSyncedNotice', { version: status.pluginAutoSyncedVersion })}
          </span>
        </div>
      );
    }
    return null;
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="ae-hosts-dialog-title"
      onClick={onClose}
      className="ae-fade-in ae-no-drag fixed inset-0 z-50 flex items-center justify-center bg-black/25 p-4 backdrop-blur-xs"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="ae-dialog-in w-full max-w-[468px] rounded-2xl border border-border-strong bg-surface p-5 text-foreground shadow-[0_24px_64px_rgba(17,19,24,0.18)]"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <h2
              id="ae-hosts-dialog-title"
              className="text-[15.5px] font-semibold tracking-[-0.02em] text-foreground"
            >
              {t('setup.dialogTitle')}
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

        {/* Equal-Peer Host Switcher */}
        <div
          role="tablist"
          aria-label={t('setup.dialogTitle')}
          className="mt-3 grid grid-cols-2 gap-1 rounded-xl border border-border bg-background/70 p-1"
        >
          {(
            [
              { id: 'antigravity', label: t('setup.tabAntigravity'), hostStatus: agyStatus },
              { id: 'codex', label: t('setup.tabCodex'), hostStatus: codexStatus },
            ] as const
          ).map((tab) => {
            const selected = activeHost === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => {
                  setActiveHost(tab.id);
                  setCopiedKey(null);
                }}
                className={`flex h-8.5 cursor-pointer items-center justify-center gap-2 rounded-lg px-3 text-[12.5px] font-medium transition-colors ${
                  selected
                    ? 'bg-surface text-foreground shadow-xs ring-1 ring-border'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <span className={`h-2 w-2 shrink-0 rounded-full ${getStatusDotClass(tab.hostStatus)}`} />
                <span className="truncate">{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* Body by active host + state */}
        <div className="mt-3.5">
          {activeHost === 'antigravity' ? (
            <>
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
                          disabled={isBusy}
                          className="h-8 shrink-0 rounded-[9px] bg-[#14161b] px-3 text-[12px] text-white hover:bg-[#232730]"
                          onClick={() => void onInstallPlugin('antigravity')}
                        >
                          <Icon
                            icon={
                              isInstallingCurrent
                                ? 'heroicons:arrow-path'
                                : 'heroicons:arrow-down-tray'
                            }
                            className={`h-3.5 w-3.5 ${isInstallingCurrent ? 'animate-spin' : ''}`}
                          />
                          <span>
                            {isInstallingCurrent ? t('setup.installing') : t('setup.installPlugin')}
                          </span>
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
                      onClick={() => void copyText('manual-setup', antigravityManualPrompt)}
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
                      onClick={() => void copyText('disabled-help', antigravityManualPrompt)}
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
                        {copiedKey === 'disabled-help'
                          ? t('common.copied')
                          : t('setup.copyHelpPrompt')}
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
                      disabled={isBusy}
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
                        {status?.pluginInstalledVersion
                          ? ` (v${status.pluginInstalledVersion})`
                          : ''}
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
                        disabled={isBusy}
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
                      onClick={() => void copyText('test-prompt', antigravityPrompts[0]!.prompt)}
                      className="group flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl border border-border bg-background/60 px-3.5 py-2.5 text-left transition-colors hover:border-border-strong hover:bg-surface-elevated"
                    >
                      <div className="min-w-0">
                        <div className="text-[12.5px] font-semibold text-foreground">
                          {t('setup.sendTestPrompt')}
                        </div>
                        <div className="mt-0.5 truncate text-[11.5px] text-muted-foreground">
                          {antigravityPrompts[0]!.preview}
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
                        <span>
                          {copiedKey === 'test-prompt' ? t('common.copied') : t('common.copy')}
                        </span>
                      </span>
                    </button>
                  </div>
                </div>
              ) : null}

              {state === 'connected' ? (
                <div className="space-y-3">
                  {renderVersionBanners()}
                  {renderQuickPromptsList(t('setup.quickPromptsHint'))}
                </div>
              ) : null}
            </>
          ) : (
            /* ChatGPT (Codex) Plugin Tab */
            <>
              {state === 'not-installed' ? (
                <div className="space-y-3">
                  <p className="text-[12.5px] leading-relaxed text-muted-foreground">
                    {t('setup.codexNotInstalledSubtitle')}
                  </p>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-3 rounded-xl border border-border-strong bg-surface-elevated px-3.5 py-3">
                      <div className="min-w-0">
                        <div className="text-[13px] font-semibold text-foreground">
                          {t('setup.codexInstallStep1Title')}
                        </div>
                        <div className="mt-0.5 text-[11.5px] text-muted-foreground">
                          {t('setup.codexInstallStep1Desc')}
                        </div>
                      </div>
                      {status?.pluginSourcePath ? (
                        <Button
                          type="button"
                          variant="primary"
                          size="sm"
                          disabled={isBusy}
                          className="h-8 shrink-0 rounded-[9px] bg-[#14161b] px-3 text-[12px] text-white hover:bg-[#232730]"
                          onClick={() => void onInstallPlugin('codex')}
                        >
                          <Icon
                            icon={
                              isInstallingCurrent
                                ? 'heroicons:arrow-path'
                                : 'heroicons:arrow-down-tray'
                            }
                            className={`h-3.5 w-3.5 ${isInstallingCurrent ? 'animate-spin' : ''}`}
                          />
                          <span>
                            {isInstallingCurrent ? t('setup.installing') : t('setup.installPlugin')}
                          </span>
                        </Button>
                      ) : null}
                    </div>

                    <div className="rounded-xl border border-border bg-background/50 px-3.5 py-2.5">
                      <div className="text-[12.5px] font-medium text-foreground/80">
                        {t('setup.codexInstallStep2Title')}
                      </div>
                      <div className="mt-0.5 text-[11.5px] text-muted-foreground">
                        {t('setup.codexInstallStep2Desc')}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-0.5">
                    <span className="inline-flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
                      <Icon
                        icon={
                          codexStatus?.cliPath
                            ? 'heroicons:check-circle'
                            : 'heroicons:information-circle'
                        }
                        className={`h-3.5 w-3.5 shrink-0 ${
                          codexStatus?.cliPath ? 'text-success' : 'text-amber-600'
                        }`}
                      />
                      <span>
                        {codexStatus?.cliPath
                          ? t('setup.codexCliDetected')
                          : t('setup.codexCliMissingHint')}
                      </span>
                    </span>
                  </div>

                  <div className="space-y-1.5 pt-0.5">
                    <button
                      type="button"
                      disabled={preparingCodexManual}
                      onClick={() => void handleCopyCodexManualCli()}
                      className="inline-flex cursor-pointer items-center gap-1.5 text-[11.5px] font-medium text-muted-foreground transition-colors hover:text-foreground disabled:cursor-wait disabled:opacity-60"
                    >
                      <Icon
                        icon={
                          preparingCodexManual
                            ? 'heroicons:arrow-path'
                            : copiedKey === 'codex-manual-cli'
                              ? 'heroicons:check'
                              : 'heroicons:clipboard-document'
                        }
                        className={`h-3.5 w-3.5 ${
                          preparingCodexManual
                            ? 'animate-spin'
                            : copiedKey === 'codex-manual-cli'
                              ? 'text-success'
                              : ''
                        }`}
                      />
                      <span>
                        {preparingCodexManual
                          ? t('setup.codexManualCliPreparing')
                          : copiedKey === 'codex-manual-cli'
                            ? t('setup.codexManualCliCopied')
                            : t('setup.codexManualCliLink')}
                      </span>
                    </button>
                    {codexManualError ? (
                      <div className="text-[11px] text-destructive">{codexManualError}</div>
                    ) : null}
                  </div>
                </div>
              ) : null}

              {state === 'disabled' ? (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-3 rounded-xl border border-border-strong bg-surface-elevated px-3.5 py-3">
                    <div className="min-w-0">
                      <div className="text-[13px] font-semibold text-foreground">
                        {t('setup.codexDisabledStep1Title')}
                      </div>
                      <div className="mt-0.5 text-[11.5px] text-muted-foreground">
                        {t('setup.codexDisabledStep1Desc')}
                      </div>
                    </div>
                    {status?.pluginSourcePath ? (
                      <Button
                        type="button"
                        variant="default"
                        size="sm"
                        disabled={isBusy}
                        className="h-8 shrink-0"
                        onClick={() => void onInstallPlugin('codex')}
                      >
                        <span>
                          {isInstallingCurrent ? t('setup.updating') : t('setup.reinstallPlugin')}
                        </span>
                      </Button>
                    ) : null}
                  </div>

                  <div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-background/50 px-3.5 py-3">
                    <div className="min-w-0">
                      <div className="text-[13px] font-semibold text-foreground">
                        {t('setup.codexDisabledStep2Title')}
                      </div>
                      <div className="mt-0.5 text-[11.5px] text-muted-foreground">
                        {t('setup.codexDisabledStep2Desc')}
                      </div>
                    </div>
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      disabled={isBusy}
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

              {state === 'configured' || state === 'connected' ? (
                <div className="space-y-3">
                  {renderVersionBanners()}

                  <div className="flex items-start gap-2.5 rounded-xl border border-border bg-background/60 px-3.5 py-2.5 text-[12px] leading-relaxed text-muted-foreground">
                    <Icon
                      icon="heroicons:check-circle"
                      className="mt-0.5 h-4 w-4 shrink-0 text-success"
                    />
                    <div className="min-w-0">
                      <div className="font-medium text-foreground">
                        {t('setup.pluginInstalledLabel')}
                        {status?.pluginInstalledVersion
                          ? ` (v${status.pluginInstalledVersion})`
                          : ''}
                      </div>
                      <p className="mt-0.5 text-[11.5px] text-muted-foreground">
                        {state === 'connected'
                          ? t('setup.codexConnectedBanner')
                          : t('setup.codexReadyBanner')}
                      </p>
                    </div>
                  </div>

                  {renderQuickPromptsList(t('setup.codexQuickPromptsHint'))}
                </div>
              ) : null}
            </>
          )}
        </div>

        {/* Local Service & Process Diagnostics (collapsible, auto-opens on legacy/offline) */}
        {diagnostics ? (
          <div className="mt-3.5 border-t border-border pt-3">
            {diagnostics.protocolOutdated ? (
              <div className="mb-2.5 flex items-start justify-between gap-2.5 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11.5px] text-amber-800">
                <div className="flex items-start gap-2">
                  <Icon
                    icon="heroicons:exclamation-triangle"
                    className="mt-0.5 h-4 w-4 shrink-0 text-amber-600"
                  />
                  <span>
                    {t('setup.diagnosticsLegacyBanner', {
                      version: diagnostics.version ?? '?',
                      protocol: diagnostics.protocolVersion ?? 1,
                      expected: diagnostics.expectedProtocolVersion,
                    })}
                  </span>
                </div>
                <Button
                  type="button"
                  variant="default"
                  size="sm"
                  disabled={isBusy}
                  className="h-7 shrink-0 px-2.5 text-[11px]"
                  onClick={() => void onRestartDaemon()}
                >
                  {restartingDaemon ? t('setup.restartingDaemon') : t('setup.restartDaemon')}
                </Button>
              </div>
            ) : null}

            <button
              type="button"
              aria-expanded={diagnosticsOpen}
              onClick={() => setDiagnosticsOpen((prev) => !prev)}
              className="flex w-full cursor-pointer items-center justify-between gap-2 text-[11.5px] font-medium text-muted-foreground transition-colors hover:text-foreground"
            >
              <span className="inline-flex items-center gap-1.5">
                <Icon
                  icon={diagnosticsOpen ? 'heroicons:chevron-down' : 'heroicons:chevron-right'}
                  className="h-3.5 w-3.5 shrink-0"
                />
                <span>{t('setup.diagnosticsToggle')}</span>
              </span>
              <span className="font-mono text-[11px] tabular-nums text-subtle-foreground">
                {diagnostics.port ? `:${diagnostics.port}` : t('setup.diagnosticsOwnershipOffline')}
                {diagnostics.activeMcpClients.length > 0
                  ? ` · ${diagnostics.activeMcpClients.length} MCP`
                  : ''}
              </span>
            </button>

            {diagnosticsOpen ? (
              <div className="mt-2.5 space-y-2 rounded-xl border border-border bg-background/60 p-3 text-[11.5px]">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 font-medium text-foreground">
                      <span>{t('setup.diagnosticsDaemonLabel')}</span>
                      <span className="rounded-md border border-border bg-surface px-1.5 py-0.5 text-[10.5px] font-medium text-muted-foreground">
                        {diagnostics.ownership === 'owned'
                          ? t('setup.diagnosticsOwnershipOwned')
                          : diagnostics.ownership === 'shared'
                            ? t('setup.diagnosticsOwnershipShared')
                            : diagnostics.ownership === 'legacy'
                              ? t('setup.diagnosticsOwnershipLegacy')
                              : t('setup.diagnosticsOwnershipOffline')}
                      </span>
                    </div>
                    <div className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                      {diagnostics.pid ? `PID ${diagnostics.pid}` : '—'}
                      {diagnostics.port ? ` · :${diagnostics.port}` : ''}
                      {diagnostics.version ? ` · v${diagnostics.version}` : ''}
                      {diagnostics.protocolVersion !== null
                        ? ` · ${t('setup.diagnosticsProtocolLabel', {
                            protocol: diagnostics.protocolVersion,
                          })}`
                        : ''}
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="default"
                    size="sm"
                    disabled={isBusy}
                    className="h-7 shrink-0 px-2.5 text-[11px]"
                    onClick={() => void onRestartDaemon()}
                  >
                    <Icon
                      icon="heroicons:arrow-path"
                      className={`h-3 w-3 ${restartingDaemon ? 'animate-spin' : ''}`}
                    />
                    <span>
                      {restartingDaemon ? t('setup.restartingDaemon') : t('setup.restartDaemon')}
                    </span>
                  </Button>
                </div>

                <div className="border-t border-border pt-2">
                  <div className="text-[11px] font-medium text-muted-foreground">
                    {t('setup.diagnosticsActiveClients', {
                      count: diagnostics.activeMcpClients.length,
                    })}
                  </div>
                  {diagnostics.activeMcpClients.length === 0 ? (
                    <div className="mt-1 text-[11px] text-subtle-foreground">
                      {t('setup.diagnosticsNoClients')}
                    </div>
                  ) : (
                    <div className="mt-1.5 space-y-1">
                      {diagnostics.activeMcpClients.map((entry) => (
                        <div
                          key={`${entry.host}:${entry.instanceId}`}
                          className="flex items-center justify-between gap-2 rounded-lg border border-border/80 bg-surface px-2.5 py-1.5 font-mono text-[11px]"
                        >
                          <span className="inline-flex items-center gap-1.5 font-sans font-medium text-foreground">
                            <span className="h-1.5 w-1.5 rounded-full bg-success" />
                            {entry.host === 'codex'
                              ? t('agent.hostCodex')
                              : t('agent.hostAntigravity')}
                          </span>
                          <span className="truncate text-muted-foreground">
                            {entry.pid ? `PID ${entry.pid}` : entry.instanceId.slice(0, 8)}
                            {entry.version ? ` · v${entry.version}` : ''}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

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
                disabled={isBusy}
                className="h-7 px-2 text-[11.5px] text-muted-foreground"
                onClick={() => void onInstallPlugin(activeHost)}
              >
                {isInstallingCurrent
                  ? t('setup.updating')
                  : status.pluginOutdated
                    ? t('setup.updatePlugin')
                    : t('setup.reinstallPlugin')}
              </Button>
            ) : null}

            {activeHost === 'codex' && state !== 'not-installed' && codexStatus?.cliPath ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={isBusy}
                className="h-7 px-2 text-[11.5px] text-muted-foreground hover:text-danger"
                onClick={() => void onUninstallPlugin('codex')}
              >
                {isUninstallingCurrent ? t('setup.uninstalling') : t('setup.uninstallPlugin')}
              </Button>
            ) : null}

            {state === 'connected' || state === 'configured' || state === 'not-installed' ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={isBusy}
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
            {state === 'connected' || state === 'configured' ? t('setup.done') : t('common.close')}
          </Button>
        </div>
      </div>
    </div>
  );
};
