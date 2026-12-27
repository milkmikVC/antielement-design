import React, { useMemo } from 'react';
import { Icon } from '@iconify/react';
import type {
  AgentActivityState,
  AiHostIntegrationStatus,
  AiHostsIntegrationStatus,
  AppUpdateState,
  ProjectManifest,
} from '@antielement/shared';
import { APP_VERSION } from '@antielement/shared/version';
import { LanguageSwitcher } from '../components/LanguageSwitcher';
import { VibitBrand } from '../components/VibitBrand';
import { Tooltip, TooltipContent, TooltipTrigger } from '../components/ui/tooltip';
import { useI18n } from '../i18n';
import { formatShortcut, getShortcutLabel, getTitlebarPaddingClass } from '../lib/platform';
import { ARTIFACT_KIND_VISUALS } from '../workbenches/registry';
import {
  HOME_TAB_KEY,
  type ActiveTabSelection,
  type StudioTabDescriptor,
  type TabKey,
} from './useTabManager';

export interface StudioTabBarProps {
  projects: ProjectManifest[];
  tabs: StudioTabDescriptor[];
  activeTab: ActiveTabSelection;
  dirtyTabKeys: ReadonlySet<TabKey>;
  wsConnected: boolean;
  daemonPort?: number;
  hostsStatus: AiHostsIntegrationStatus | null;
  agentActivity: AgentActivityState | null;
  updateState: AppUpdateState | null;
  onSelectHome: () => void;
  onSelectTab: (key: TabKey) => void;
  onCloseTab: (key: TabKey) => void;
  onOpenHostsGuide: () => void;
  onOpenChangelog: () => void;
}

export const StudioTabBar: React.FC<StudioTabBarProps> = ({
  projects,
  tabs,
  activeTab,
  dirtyTabKeys,
  wsConnected,
  daemonPort,
  hostsStatus,
  agentActivity,
  updateState,
  onSelectHome,
  onSelectTab,
  onCloseTab,
  onOpenHostsGuide,
  onOpenChangelog,
}) => {
  const { t } = useI18n();

  const projectNamesById = useMemo(
    () => new Map<string, string>(projects.map((p) => [p.id, p.name])),
    [projects],
  );

  const spansMultipleProjects = useMemo(() => {
    const projectIds = new Set(tabs.map((tab) => tab.projectId));
    return projectIds.size > 1;
  }, [tabs]);

  const activeArtifactTotal = useMemo(() => {
    let count = 0;
    for (const p of projects) {
      for (const a of p.artifacts) {
        if (!a.archived) count += 1;
      }
    }
    return count;
  }, [projects]);

  const agyStatus = hostsStatus?.antigravity ?? null;
  const codexStatus = hostsStatus?.codex ?? null;
  const agyState = agyStatus?.state ?? 'not-installed';
  const codexState = codexStatus?.state ?? 'not-installed';
  const agyActive = agyState === 'connected';
  const codexActive = codexState === 'connected' || codexState === 'configured';
  const anyHostReady = agyActive || codexActive;
  const anyOutdated = Boolean(
    (agyStatus?.pluginInstalled && agyStatus.pluginOutdated) ||
      (codexStatus?.pluginInstalled && codexStatus.pluginOutdated),
  );

  const hostDotColor = (s: AiHostIntegrationStatus | null): string => {
    const st = s?.state ?? 'not-installed';
    if (st === 'connected' || st === 'configured') {
      return s?.pluginOutdated ? 'bg-amber-500' : 'bg-success';
    }
    if (st === 'needs-restart' || st === 'disabled') {
      return 'bg-amber-500';
    }
    return 'bg-accent';
  };

  const formatHostStateSummary = (s: AiHostIntegrationStatus | null): string => {
    const st = s?.state ?? 'not-installed';
    if (st === 'connected') {
      const base = t('home.hostStateConnected', {
        port: daemonPort ?? t('home.agyConnectedPortLive'),
      });
      return s?.pluginOutdated && s.pluginBundledVersion
        ? `${base} (${t('home.hostUpdateAvailable', { version: s.pluginBundledVersion })})`
        : base;
    }
    if (st === 'configured') {
      const base = t('home.hostStateReady');
      return s?.pluginOutdated && s.pluginBundledVersion
        ? `${base} (${t('home.hostUpdateAvailable', { version: s.pluginBundledVersion })})`
        : base;
    }
    if (st === 'needs-restart') return t('home.hostStateNeedsRestart');
    if (st === 'disabled') return t('home.hostStateDisabled');
    return t('home.hostStateNotInstalled');
  };

  const hostsPillLabel =
    agyActive && codexActive
      ? t('home.aiHosts')
      : agyActive
        ? t('home.antigravity')
        : codexActive
          ? t('home.codex')
          : agyState !== 'not-installed' && codexState === 'not-installed'
            ? t('home.antigravity')
            : codexState !== 'not-installed' && agyState === 'not-installed'
              ? t('home.codex')
              : t('home.connectAi');

  const hostsSummaryDotClass = anyHostReady
    ? anyOutdated
      ? 'bg-amber-500'
      : 'bg-success'
    : agyState === 'needs-restart' || agyState === 'disabled' || codexState === 'disabled'
      ? 'bg-amber-500'
      : 'bg-accent';

  const hostsTitle = t('home.hostsTooltip', {
    antigravity: formatHostStateSummary(agyStatus),
    codex: formatHostStateSummary(codexStatus),
  });

  const hasUpdateBadge =
    updateState?.status === 'available' || updateState?.status === 'ready-to-install';
  const isHomeActive = activeTab === HOME_TAB_KEY;
  const closeShortcut = formatShortcut('⌘W');

  return (
    <header
      className={`ae-drag-region flex h-[42px] shrink-0 items-center justify-between gap-2.5 select-none ${getTitlebarPaddingClass('pr-5')}`}
    >
      {/* Left: Brand Wordmark + Pinned Home Tab + Scrollable Open Artifact Tabs */}
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        <button
          type="button"
          onClick={onSelectHome}
          className="ae-no-drag flex shrink-0 cursor-pointer items-center py-0.5 pr-1 transition-opacity hover:opacity-75"
          title={t('tabs.homeTooltip', { shortcut: getShortcutLabel('backToHome') })}
        >
          <VibitBrand />
        </button>

        <div className="h-3.5 w-px shrink-0 bg-border" />

        {/* Leftmost Pinned Home Tab */}
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={onSelectHome}
              aria-current={isHomeActive ? 'page' : undefined}
              className={`ae-no-drag inline-flex h-[30px] shrink-0 cursor-pointer items-center gap-1.5 rounded-[9px] border px-2.5 text-[12.5px] font-medium transition-all ${
                isHomeActive
                  ? 'border-border-strong bg-surface font-semibold text-foreground shadow-2xs'
                  : 'border-transparent text-muted-foreground hover:bg-black/[0.045] hover:text-foreground'
              }`}
            >
              <svg
                viewBox="0 0 16 16"
                fill="none"
                aria-hidden="true"
                className="h-3.5 w-3.5 shrink-0"
              >
                <path
                  d="M2.5 7.1L8 2.6l5.5 4.5v5.65a.75.75 0 0 1-.75.75h-3.1v-3.6h-3.3v3.6h-3.1a.75.75 0 0 1-.75-.75V7.1Z"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  strokeLinejoin="round"
                />
              </svg>
              <span>{t('tabs.homeTab')}</span>
              <span className="rounded-full bg-black/[0.05] px-1.5 py-0.25 text-[10.5px] font-medium tabular-nums text-subtle-foreground">
                {activeArtifactTotal}
              </span>
            </button>
          </TooltipTrigger>
          <TooltipContent>
            {t('tabs.homeTooltip', { shortcut: getShortcutLabel('backToHome') })}
          </TooltipContent>
        </Tooltip>

        {/* Scrollable Open Artifact Tabs Strip */}
        {tabs.length > 0 ? (
          <div
            role="tablist"
            aria-label={t('home.artifacts')}
            className="ae-no-drag flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {tabs.map((tab) => {
              const isActive = activeTab === tab.key;
              const isDirty = dirtyTabKeys.has(tab.key);
              const visual = ARTIFACT_KIND_VISUALS[tab.kind];
              const projectName = projectNamesById.get(tab.projectId);
              const isTabAgentWorking = Boolean(
                agentActivity &&
                  (agentActivity.phase === 'working' || agentActivity.phase === 'applying') &&
                  agentActivity.projectId === tab.projectId &&
                  (!agentActivity.artifactId || agentActivity.artifactId === tab.artifactId),
              );

              return (
                <div
                  key={tab.key}
                  role="tab"
                  tabIndex={0}
                  aria-selected={isActive}
                  onClick={() => onSelectTab(tab.key)}
                  onMouseDown={(e) => {
                    // Prevent middle-click autoscroll cursor so AuxClick closes cleanly.
                    if (e.button === 1) {
                      e.preventDefault();
                    }
                  }}
                  onAuxClick={(e) => {
                    if (e.button === 1) {
                      e.preventDefault();
                      e.stopPropagation();
                      onCloseTab(tab.key);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelectTab(tab.key);
                    }
                  }}
                  title={
                    projectName ? `${projectName} / ${tab.title}` : tab.title
                  }
                  className={`ae-no-drag group relative inline-flex h-[30px] max-w-[228px] min-w-[104px] shrink-0 cursor-pointer items-center gap-1.5 rounded-[9px] border pr-1.5 pl-2.5 text-[12.5px] transition-all ${
                    isActive
                      ? 'border-border-strong bg-surface font-semibold text-foreground shadow-2xs'
                      : 'border-transparent bg-black/[0.025] font-medium text-muted-foreground hover:border-border hover:bg-surface/75 hover:text-foreground'
                  }`}
                >
                  <Icon
                    icon={visual.icon}
                    className={`h-3.5 w-3.5 shrink-0 ${
                      isActive ? visual.iconColorClass : 'text-muted-foreground group-hover:text-foreground'
                    }`}
                  />

                  <span className="min-w-0 flex-1 truncate">{tab.title}</span>

                  {spansMultipleProjects && projectName ? (
                    <span className="max-w-[68px] shrink-0 truncate rounded bg-black/[0.05] px-1.5 py-0.25 text-[10px] font-normal text-muted-foreground">
                      {projectName}
                    </span>
                  ) : null}

                  {isTabAgentWorking ? (
                    <span
                      title={t('tabs.agentWorkingTooltip')}
                      className="relative inline-flex h-2 w-2 shrink-0"
                    >
                      <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-accent opacity-75" />
                      <span className="relative inline-flex h-2 w-2 rounded-full bg-accent" />
                    </span>
                  ) : null}

                  {isDirty ? (
                    <span
                      title={t('tabs.unsavedBadge')}
                      aria-label={t('tabs.unsavedBadge')}
                      className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent"
                    />
                  ) : null}

                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        aria-label={t('tabs.closeTabAria', { title: tab.title })}
                        onClick={(e) => {
                          e.stopPropagation();
                          onCloseTab(tab.key);
                        }}
                        className={`inline-grid h-5 w-5 shrink-0 cursor-pointer place-items-center rounded-[6px] text-muted-foreground transition-colors hover:bg-black/[0.08] hover:text-foreground ${
                          isActive
                            ? 'opacity-80 hover:opacity-100'
                            : 'opacity-0 group-hover:opacity-80 focus-visible:opacity-100'
                        }`}
                      >
                        <Icon icon="heroicons:x-mark" className="h-3.5 w-3.5" />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent>
                      {t('tabs.closeTabTooltip', { shortcut: closeShortcut })}
                    </TooltipContent>
                  </Tooltip>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="flex-1" />
        )}
      </div>

      {/* Right: Daemon Live Dot + AI Hosts Pill + App Version/Update Badge + Language Switcher */}
      <div className="ae-no-drag flex shrink-0 items-center gap-1.5">
        <span
          title={
            daemonPort
              ? t('canvas.daemonStatus', {
                  status: wsConnected ? t('canvas.daemonLive') : t('canvas.daemonReconnecting'),
                  port: daemonPort,
                })
              : t('canvas.daemonDisconnected')
          }
          className={`mr-0.5 h-2 w-2 shrink-0 rounded-full ${
            wsConnected ? 'bg-success' : 'bg-accent'
          }`}
        />

        <button
          type="button"
          title={hostsTitle}
          onClick={onOpenHostsGuide}
          className="inline-flex h-[28px] cursor-pointer items-center gap-1.5 rounded-[8px] border border-border bg-surface px-2.5 text-[12px] font-medium text-foreground shadow-2xs transition-colors hover:border-border-strong hover:bg-surface-elevated"
        >
          {agyActive && codexActive ? (
            <span className="inline-flex items-center gap-1" aria-hidden="true">
              <span className={`h-1.5 w-1.5 rounded-full ${hostDotColor(agyStatus)}`} />
              <span className={`h-1.5 w-1.5 rounded-full ${hostDotColor(codexStatus)}`} />
            </span>
          ) : (
            <span className={`h-1.5 w-1.5 rounded-full ${hostsSummaryDotClass}`} />
          )}
          <span>{hostsPillLabel}</span>
        </button>

        <button
          type="button"
          onClick={onOpenChangelog}
          title={
            hasUpdateBadge && updateState?.release
              ? t('home.updateAvailableTooltip', { version: updateState.release.version })
              : t('home.releaseNotesTooltip')
          }
          aria-label={t('home.releaseNotesAria')}
          className={`inline-flex h-[28px] cursor-pointer items-center gap-1 rounded-[8px] border px-2 text-[11.5px] font-medium tabular-nums transition-colors ${
            hasUpdateBadge
              ? 'border-accent/35 bg-accent/10 text-accent hover:border-accent/55'
              : 'border-border bg-surface text-muted-foreground hover:border-border-strong hover:text-foreground'
          }`}
        >
          <span>v{APP_VERSION}</span>
          {hasUpdateBadge ? (
            <>
              <span className="h-1.5 w-1.5 rounded-full bg-accent" />
              <span>
                {updateState?.status === 'ready-to-install'
                  ? t('home.updateBadgeRestart')
                  : t('home.updateBadgeUpdate')}
              </span>
            </>
          ) : null}
        </button>

        <LanguageSwitcher variant="icon" />
      </div>
    </header>
  );
};
