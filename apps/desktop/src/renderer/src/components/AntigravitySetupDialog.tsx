import React, { useEffect, useMemo, useState } from 'react';
import { Icon } from '@iconify/react';
import type { AntigravityIntegrationStatus } from '@antielement/shared';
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

const QUICK_PROMPTS: QuickPromptRow[] = [
  {
    id: 'layout',
    title: 'Create a layout',
    preview: 'Explore 2 contrasting 1440px layout directions in Antielement Design.',
    prompt:
      'Call get_daemon_status and list_projects from the Antielement Design studio MCP first to verify the desktop app is connected. Match or create a design project, then use design-options to generate 2 contrasting 1440px layout directions inside one canvas artifact.',
  },
  {
    id: 'design-system',
    title: 'Extract design system',
    preview: 'Extract a DESIGN.md design system from this codebase and save it to Antielement Design.',
    prompt:
      'Call get_daemon_status to verify Antielement Design is connected, then scan the current codebase styling tokens and components to extract and save a dual-layer DESIGN.md contract via upsert_design_system.',
  },
  {
    id: 'comments',
    title: 'Resolve comments',
    preview: '/design-comments Inspect and resolve all open comments on the active Artifact.',
    prompt: '/design-comments Inspect and resolve all open comments on the currently active Artifact.',
  },
];

function buildManualSetupPrompt(state: 'not-installed' | 'disabled'): string {
  const pluginDir = '~/.gemini/config/plugins/antielement-design';

  if (state === 'disabled') {
    return [
      'Help me inspect and re-enable the Antielement Design plugin in Antigravity:',
      `1. Verify that ${pluginDir}/plugin.json and ${pluginDir}/mcp-server/dist/index.mjs exist.`,
      '2. Give me the clickable management link [Antielement Design](customization://antielement-design) so I can enable it from Customizations (do not edit ~/.gemini/config/config.json directly).',
      '3. Once enabled, instruct me to restart Antigravity (or start a new conversation) so the studio MCP server loads, then run get_daemon_status to confirm the desktop connection.',
    ].join('\n');
  }

  return [
    'Help me verify and connect the Antielement Design plugin for Antigravity (macOS):',
    `1. Check if ${pluginDir} is installed (containing plugin.json, mcp_config.json, bin/start-mcp.sh, and mcp-server/dist/index.mjs). If missing, copy the bundled plugin directory from "/Applications/Antielement Design.app/Contents/Resources/plugin" to "${pluginDir}" (or "~/Applications/Antielement Design.app/Contents/Resources/plugin"). Never hand-edit ~/.gemini/config/config.json.`,
    `2. Verify "bash ${pluginDir}/bin/start-mcp.sh" can start cleanly via stdio.`,
    '3. Once installed, clearly instruct me to restart Antigravity so the new plugin and studio MCP tools load.',
    '4. After restarting, call get_daemon_status to confirm the desktop app is connected.',
  ].join('\n');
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
  const state = status?.state ?? 'not-installed';
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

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

  const manualPrompt = useMemo(
    () => buildManualSetupPrompt(state === 'disabled' ? 'disabled' : 'not-installed'),
    [state],
  );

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
          label: 'Connected',
        }
      : state === 'needs-restart'
        ? {
            dot: 'bg-amber-500',
            pill: 'border-amber-500/25 bg-amber-500/10 text-amber-700',
            label: 'Restart needed',
          }
        : state === 'disabled'
          ? {
              dot: 'bg-amber-500',
              pill: 'border-amber-500/25 bg-amber-500/10 text-amber-700',
              label: 'Disabled',
            }
          : {
              dot: 'bg-accent',
              pill: 'border-accent/25 bg-accent/10 text-accent',
              label: 'Not installed',
            };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="ae-agy-dialog-title"
      onClick={onClose}
      className="ae-fade-in fixed inset-0 z-50 flex items-center justify-center bg-black/25 p-4 backdrop-blur-xs"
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
              {state === 'connected' ? 'Antigravity' : 'Connect Antigravity'}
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
            aria-label="Close Antigravity dialog"
          >
            <Icon icon="heroicons:x-mark" className="h-4 w-4" />
          </Button>
        </div>

        {/* Body by state */}
        <div className="mt-3.5">
          {state === 'not-installed' ? (
            <div className="space-y-3">
              <p className="text-[12.5px] leading-relaxed text-muted-foreground">
                Connect Antielement Design to Antigravity in 2 quick steps.
              </p>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-3 rounded-xl border border-border-strong bg-surface-elevated px-3.5 py-3">
                  <div className="min-w-0">
                    <div className="text-[13px] font-semibold text-foreground">
                      1. Install the Antigravity plugin
                    </div>
                    <div className="mt-0.5 text-[11.5px] text-muted-foreground">
                      Adds the studio MCP server and design skills.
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
                      <span>{installing ? 'Installing...' : 'Install Plugin'}</span>
                    </Button>
                  ) : null}
                </div>

                <div className="rounded-xl border border-border bg-background/50 px-3.5 py-2.5">
                  <div className="text-[12.5px] font-medium text-foreground/80">
                    2. Restart Antigravity
                  </div>
                  <div className="mt-0.5 text-[11.5px] text-muted-foreground">
                    Restart Antigravity so it loads the studio tools.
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
                      ? 'Copied setup prompt — paste it into Antigravity'
                      : 'Need manual setup? Copy agent prompt'}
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
                    1. Turn on Antielement Design
                  </div>
                  <div className="mt-0.5 text-[11.5px] text-muted-foreground">
                    Enable it in Antigravity → Plugins Manager.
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
                  <span>{copiedKey === 'disabled-help' ? 'Copied' : 'Copy help prompt'}</span>
                </Button>
              </div>

              <div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-background/50 px-3.5 py-3">
                <div className="min-w-0">
                  <div className="text-[13px] font-semibold text-foreground">
                    2. Restart Antigravity, then check again
                  </div>
                  <div className="mt-0.5 text-[11.5px] text-muted-foreground">
                    Reload Antigravity so the studio MCP bridge activates.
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
                  <span>{checking ? 'Checking...' : 'Re-check'}</span>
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
                    Plugin installed
                    {status?.pluginInstalledVersion ? ` (v${status.pluginInstalledVersion})` : ''}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-3 rounded-xl border border-border-strong bg-surface-elevated px-3.5 py-3">
                  <div className="min-w-0">
                    <div className="text-[13px] font-semibold text-foreground">
                      2. Restart Antigravity
                    </div>
                    <div className="mt-0.5 text-[11.5px] text-muted-foreground">
                      Restart Antigravity (or open a new chat) to connect.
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
                    <span>{checking ? 'Checking...' : 'Re-check'}</span>
                  </Button>
                </div>
              </div>

              <div className="border-t border-border pt-3">
                <button
                  type="button"
                  onClick={() => void copyText('test-prompt', QUICK_PROMPTS[0]!.prompt)}
                  className="group flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl border border-border bg-background/60 px-3.5 py-2.5 text-left transition-colors hover:border-border-strong hover:bg-surface-elevated"
                >
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-semibold text-foreground">
                      Send a test prompt
                    </div>
                    <div className="mt-0.5 truncate text-[11.5px] text-muted-foreground">
                      {QUICK_PROMPTS[0]!.preview}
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
                    <span>{copiedKey === 'test-prompt' ? 'Copied' : 'Copy'}</span>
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
                    Plugin v{status.pluginInstalledVersion} → v{status.pluginBundledVersion} available
                  </span>
                  <Button
                    type="button"
                    variant="default"
                    size="sm"
                    disabled={installing || checking}
                    className="h-7 shrink-0 px-2.5 text-[11.5px]"
                    onClick={() => void onInstallPlugin()}
                  >
                    {installing ? 'Updating...' : 'Update'}
                  </Button>
                </div>
              ) : status?.pluginAutoSyncedVersion ? (
                <div className="flex items-center gap-2 rounded-xl border border-border bg-background/60 px-3 py-2 text-[11.5px] text-muted-foreground">
                  <Icon icon="heroicons:information-circle" className="h-4 w-4 shrink-0 text-foreground/70" />
                  <span>
                    Plugin updated to v{status.pluginAutoSyncedVersion}. Restart Antigravity if tools seem outdated.
                  </span>
                </div>
              ) : null}

              <p className="text-[12.5px] text-muted-foreground">
                Click any prompt to copy, then paste it into Antigravity:
              </p>

              <div className="space-y-2">
                {QUICK_PROMPTS.map((item) => {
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
                        <span>{isCopied ? 'Copied' : 'Copy'}</span>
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
                  ? 'Updating...'
                  : status.pluginOutdated
                    ? 'Update plugin'
                    : 'Reinstall plugin'}
              </Button>
            ) : null}

            {(state === 'connected' || state === 'not-installed') ? (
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
                <span>{checking ? 'Checking...' : 'Re-check'}</span>
              </Button>
            ) : null}
          </div>

          <Button type="button" variant="default" size="sm" onClick={onClose}>
            {state === 'connected' ? 'Done' : 'Close'}
          </Button>
        </div>
      </div>
    </div>
  );
};
