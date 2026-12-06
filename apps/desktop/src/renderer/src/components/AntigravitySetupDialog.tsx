import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '@iconify/react';
import type { AntigravityIntegrationStatus } from '@antielement/shared';
import { Button } from './ui/button';
import { Textarea } from './ui/textarea';

interface AntigravitySetupDialogProps {
  open: boolean;
  status: AntigravityIntegrationStatus | null;
  daemonPort?: number;
  wsConnected: boolean;
  checking: boolean;
  installing: boolean;
  checkError: string | null;
  installNotice: string | null;
  onRecheck: () => Promise<void>;
  onInstallPlugin: () => Promise<void>;
  onClose: () => void;
}

type PromptTab = 'setup' | 'starter';

interface StarterPromptPreset {
  id: string;
  label: string;
  description: string;
  prompt: string;
}

const STARTER_PRESETS: StarterPromptPreset[] = [
  {
    id: 'explore',
    label: 'Explore Directions',
    description: 'Verify Studio connection & create 2 layout options',
    prompt:
      'Call get_daemon_status and list_projects from the Antielement Design studio MCP first to verify the desktop app is connected. Match or create a design project, then use design-options to generate 2 contrasting 1440px layout directions inside one canvas artifact.',
  },
  {
    id: 'design-system',
    label: 'Extract DESIGN.md',
    description: 'Scan codebase tokens & components into DESIGN.md',
    prompt:
      'Call get_daemon_status to verify Antielement Design is connected, then scan the current codebase styling tokens and components to extract and save a dual-layer DESIGN.md contract via upsert_design_system.',
  },
  {
    id: 'comments',
    label: '/design-comments',
    description: 'Inspect and resolve open comments on active Artifact',
    prompt: '/design-comments Inspect and resolve all open comments on the currently active Artifact.',
  },
];

function buildSetupPrompt(status: AntigravityIntegrationStatus | null): string {
  const pluginDir = '~/.gemini/config/plugins/antielement-design';

  if (status?.state === 'disabled') {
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
  daemonPort,
  wsConnected,
  checking,
  installing,
  checkError,
  installNotice,
  onRecheck,
  onInstallPlugin,
  onClose,
}) => {
  const state = status?.state ?? 'not-installed';
  const [tab, setTab] = useState<PromptTab>(
    state === 'not-installed' || state === 'disabled' ? 'setup' : 'starter',
  );
  const [selectedStarterId, setSelectedStarterId] = useState<string>(STARTER_PRESETS[0]!.id);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    setTab(state === 'not-installed' || state === 'disabled' ? 'setup' : 'starter');
    setCopiedKey(null);
  }, [open, state]);

  const setupPrompt = useMemo(() => buildSetupPrompt(status), [status]);
  const activeStarter =
    STARTER_PRESETS.find((item) => item.id === selectedStarterId) ?? STARTER_PRESETS[0]!;
  const displayedPrompt = tab === 'setup' ? setupPrompt : activeStarter.prompt;

  if (!open) {
    return null;
  }

  const handleCopyPrompt = async () => {
    const key = tab === 'setup' ? 'setup' : activeStarter.id;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(displayedPrompt);
      } else if (textareaRef.current) {
        textareaRef.current.focus();
        textareaRef.current.select();
        document.execCommand('copy');
      }
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 2000);
    } catch {
      if (textareaRef.current) {
        textareaRef.current.focus();
        textareaRef.current.select();
      }
    }
  };

  const isCopied = copiedKey === (tab === 'setup' ? 'setup' : activeStarter.id);

  const badgeMeta =
    state === 'connected'
      ? {
          dot: 'bg-success',
          pill: 'border-success/25 bg-success/10 text-success',
          label: 'Connected to Antigravity',
        }
      : state === 'needs-restart'
        ? {
            dot: 'bg-amber-500',
            pill: 'border-amber-500/25 bg-amber-500/10 text-amber-700',
            label: 'Plugin Ready · Waiting for Antigravity',
          }
        : state === 'disabled'
          ? {
              dot: 'bg-accent',
              pill: 'border-accent/25 bg-accent/10 text-accent',
              label: 'Plugin Disabled',
            }
          : {
              dot: 'bg-accent',
              pill: 'border-accent/25 bg-accent/10 text-accent',
              label: 'Plugin Not Installed',
            };

  return (
    <div className="ae-fade-in fixed inset-0 z-50 flex items-center justify-center bg-black/25 p-4 backdrop-blur-xs">
      <div className="ae-dialog-in w-full max-w-[560px] rounded-2xl border border-border-strong bg-surface p-5 shadow-[0_24px_64px_rgba(17,19,24,0.18)]">
        <div className="mb-4 flex items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-[15.5px] font-semibold tracking-[-0.02em] text-foreground">
                Start from Antigravity
              </h2>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium ${badgeMeta.pill}`}
              >
                <span className={`h-1.5 w-1.5 rounded-full ${badgeMeta.dot}`} />
                {badgeMeta.label}
              </span>
            </div>
            <p className="mt-1 text-[12.5px] leading-relaxed text-muted-foreground">
              Antielement Design uses Antigravity as its AI brain. Copy a prompt below and send it to your agent to connect or start designing.
            </p>
          </div>
          <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close guide">
            <Icon icon="heroicons:x-mark" className="h-4 w-4" />
          </Button>
        </div>

        {/* 3-Step Readiness Strip */}
        <div className="mb-4 grid grid-cols-3 gap-2">
          <div className="rounded-xl border border-border bg-surface-elevated px-3 py-2">
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
              <span
                className={`h-2 w-2 rounded-full ${wsConnected ? 'bg-success' : 'bg-accent'}`}
              />
              <span>1. Local Daemon</span>
            </div>
            <div className="mt-1 truncate text-[12.5px] font-semibold text-foreground">
              {daemonPort ? `Running :${daemonPort}` : 'Starting...'}
            </div>
          </div>

          <div className="rounded-xl border border-border bg-surface-elevated px-3 py-2">
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
              <span
                className={`h-2 w-2 rounded-full ${
                  status?.pluginInstalled && !status?.pluginDisabled ? 'bg-success' : 'bg-accent'
                }`}
              />
              <span>2. AGY Plugin</span>
            </div>
            <div className="mt-1 truncate text-[12.5px] font-semibold text-foreground">
              {!status?.pluginInstalled
                ? 'Not Installed'
                : status.pluginDisabled
                  ? 'Disabled'
                  : 'Installed'}
            </div>
          </div>

          <div className="rounded-xl border border-border bg-surface-elevated px-3 py-2">
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
              <span
                className={`h-2 w-2 rounded-full ${
                  status?.mcpConnected
                    ? 'bg-success'
                    : status?.pluginInstalled
                      ? 'bg-amber-500'
                      : 'bg-subtle-foreground/40'
                }`}
              />
              <span>3. MCP Bridge</span>
            </div>
            <div className="mt-1 truncate text-[12.5px] font-semibold text-foreground">
              {status?.mcpConnected
                ? 'Connected'
                : status?.pluginInstalled
                  ? 'Restart / Say Hi'
                  : 'Waiting'}
            </div>
          </div>
        </div>

        {/* Restart / Connection Hint */}
        {state !== 'connected' ? (
          <div className="mb-3.5 flex items-start gap-2.5 rounded-xl border border-border-strong bg-surface-elevated px-3.5 py-2.5 text-[12px] leading-relaxed text-foreground">
            <Icon
              icon={
                state === 'needs-restart'
                  ? 'heroicons:arrow-path'
                  : 'heroicons:information-circle'
              }
              className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground"
            />
            <div>
              {state === 'needs-restart' ? (
                <span>
                  The plugin is ready, but no MCP request has arrived yet. If you just installed or enabled it,{' '}
                  <strong className="font-semibold">restart Antigravity</strong> (or start a new chat) and send any starter prompt below.
                </span>
              ) : (
                <span>
                  Click <strong className="font-semibold">Install Plugin</strong> below (or send the Setup Prompt to your Antigravity Agent), then{' '}
                  <strong className="font-semibold">restart Antigravity</strong> and click{' '}
                  <strong className="font-semibold">Re-check Status</strong> to verify the connection.
                </span>
              )}
            </div>
          </div>
        ) : null}

        {/* Mode Switcher Tabs */}
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="inline-flex items-center gap-1 rounded-[10px] border border-border bg-black/[0.04] p-0.5">
            <button
              type="button"
              onClick={() => setTab('setup')}
              className={`cursor-pointer rounded-[8px] px-3 py-1 text-[12px] font-medium transition-colors ${
                tab === 'setup'
                  ? 'bg-surface text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              Setup Prompt
            </button>
            <button
              type="button"
              onClick={() => setTab('starter')}
              className={`cursor-pointer rounded-[8px] px-3 py-1 text-[12px] font-medium transition-colors ${
                tab === 'starter'
                  ? 'bg-surface text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              Starter Prompts
            </button>
          </div>

          <Button
            type="button"
            variant="primary"
            size="sm"
            className="h-8 rounded-[9px] bg-[#14161b] px-3 text-[12px] text-white hover:bg-[#232730]"
            onClick={() => void handleCopyPrompt()}
          >
            <Icon
              icon={isCopied ? 'heroicons:check' : 'heroicons:clipboard-document'}
              className="h-3.5 w-3.5"
            />
            <span>{isCopied ? 'Copied' : 'Copy Prompt'}</span>
          </Button>
        </div>

        {/* Starter Preset Chips */}
        {tab === 'starter' ? (
          <div className="mb-2.5 grid grid-cols-3 gap-1.5">
            {STARTER_PRESETS.map((preset) => {
              const active = preset.id === activeStarter.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => setSelectedStarterId(preset.id)}
                  className={`cursor-pointer rounded-xl border px-2.5 py-2 text-left transition-colors ${
                    active
                      ? 'border-foreground/30 bg-surface-elevated shadow-2xs'
                      : 'border-border bg-surface hover:border-border-strong'
                  }`}
                >
                  <div className="truncate text-[12px] font-semibold text-foreground">
                    {preset.label}
                  </div>
                  <div className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-muted-foreground">
                    {preset.description}
                  </div>
                </button>
              );
            })}
          </div>
        ) : null}

        {/* Copyable Prompt Preview */}
        <Textarea
          ref={textareaRef}
          readOnly
          rows={tab === 'setup' ? 7 : 4}
          value={displayedPrompt}
          onFocus={(e) => e.currentTarget.select()}
          className="font-mono text-[11.5px] leading-relaxed text-foreground selection:bg-black/10"
        />

        {installNotice ? (
          <div className="mt-2.5 flex items-center gap-2 rounded-lg border border-success/30 bg-success-soft px-3 py-2 text-[12px] text-success">
            <Icon icon="heroicons:check-circle" className="h-4 w-4 shrink-0" />
            <span>{installNotice}</span>
          </div>
        ) : null}

        {checkError ? (
          <div className="mt-2.5 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-[12px] text-danger">
            {checkError}
          </div>
        ) : null}

        <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {status?.pluginSourcePath ? (
              <Button
                type="button"
                variant={state === 'not-installed' ? 'primary' : 'default'}
                disabled={installing || checking}
                onClick={() => void onInstallPlugin()}
              >
                <Icon
                  icon={installing ? 'heroicons:arrow-path' : 'heroicons:arrow-down-tray'}
                  className={`h-3.5 w-3.5 ${installing ? 'animate-spin' : ''}`}
                />
                <span>
                  {installing
                    ? 'Installing...'
                    : state === 'not-installed'
                      ? 'Install Plugin'
                      : 'Update Plugin'}
                </span>
              </Button>
            ) : null}

            <Button
              type="button"
              variant="default"
              disabled={checking || installing}
              onClick={() => void onRecheck()}
            >
              <Icon
                icon="heroicons:arrow-path"
                className={`h-3.5 w-3.5 ${checking ? 'animate-spin' : ''}`}
              />
              <span>{checking ? 'Checking...' : 'Re-check Status'}</span>
            </Button>
          </div>

          <Button type="button" variant="ghost" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    </div>
  );
};
