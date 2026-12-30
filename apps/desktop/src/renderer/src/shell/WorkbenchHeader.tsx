import React, { useState } from 'react';
import { Icon } from '@iconify/react';
import type {
  ExportFormat,
  ExportProgressEvent,
  ProjectManifest,
} from '@antielement/shared';
import { ArtifactExportPopover } from '../components/ArtifactExportPopover';
import type {
  CanvasFrameInfo,
  CanvasToolMode,
  CanvasViewMode,
  SingleFitMode,
} from '../components/ArtifactViewport';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '../components/ui/popover';
import { Tooltip, TooltipContent, TooltipTrigger } from '../components/ui/tooltip';
import { useI18n } from '../i18n';
import { ARTIFACT_KIND_VISUALS, formatArtifactSummaryLine } from '../workbenches/registry';
import {
  isHtmlCanvasKind,
  normalizeArtifactKind,
  type ArtifactRef,
  type OutdatedArtifactRef,
  type PolymorphicArtifactDetail,
  type PolymorphicArtifactMeta,
} from '../workbenches/types';
import { CanvasCapsuleToolbar } from './CanvasCapsuleToolbar';
import { LinkedArtifactsPopover } from './LinkedArtifactsPopover';

export interface WorkbenchHeaderProps {
  projects: ProjectManifest[];
  currentProject: ProjectManifest | null;
  currentArtifactMeta: PolymorphicArtifactMeta | null;
  artifactDetail: PolymorphicArtifactDetail | null;
  outdatedRefs?: OutdatedArtifactRef[];
  syncingRefs?: boolean;
  busyAction: boolean;
  isArtifactLocked: boolean;
  dsSidebarOpen: boolean;
  onToggleDsSidebar: () => void;
  onOpenArtifactTab: (projectId: string, artifactId: string) => void;
  onCreateProject: (name: string) => Promise<void>;
  onUpdateArtifactRefs: (nextRefs: ArtifactRef[]) => Promise<void>;
  onSyncOutdatedRef: (outdated: OutdatedArtifactRef) => Promise<void>;
  onSyncAllOutdatedRefs: (outdatedList: OutdatedArtifactRef[]) => Promise<void>;
  onToggleArtifactLock: () => void;
  frames: CanvasFrameInfo[];
  focusedFrameId: string | null;
  activeFrameLabel: string;
  canvasViewMode: CanvasViewMode;
  singleFitMode: SingleFitMode;
  playingFrameId: string | null;
  toolMode: CanvasToolMode;
  onSelectToolMode: (mode: CanvasToolMode) => void;
  zoom: number;
  historyCounts: { undo: number; redo: number };
  onHistoryAction: (action: 'undo' | 'redo') => void;
  onSendCanvasCommand: (cmd: Record<string, unknown>) => void;
  exporting: boolean;
  exportProgress: ExportProgressEvent | null;
  onExportCanvas: (format: ExportFormat) => Promise<void>;
  onExportCustomWorkbench?: () => Promise<void>;
  propertiesOpen?: boolean;
  hasTweaks?: boolean;
  overriddenTweaksCount?: number;
  hasTweakConflicts?: boolean;
  onToggleTweaks?: () => void;
  notesOpen: boolean;
  openCommentsCount: number;
  showOpenComments: boolean;
  onToggleNotes: () => void;
}

export const WorkbenchHeader: React.FC<WorkbenchHeaderProps> = ({
  projects,
  currentProject,
  currentArtifactMeta,
  artifactDetail,
  outdatedRefs = [],
  syncingRefs = false,
  busyAction,
  isArtifactLocked,
  dsSidebarOpen,
  onToggleDsSidebar,
  onOpenArtifactTab,
  onCreateProject,
  onUpdateArtifactRefs,
  onSyncOutdatedRef,
  onSyncAllOutdatedRefs,
  onToggleArtifactLock,
  frames,
  focusedFrameId,
  activeFrameLabel,
  canvasViewMode,
  singleFitMode,
  playingFrameId,
  toolMode,
  onSelectToolMode,
  zoom,
  historyCounts,
  onHistoryAction,
  onSendCanvasCommand,
  exporting,
  exportProgress,
  onExportCanvas,
  onExportCustomWorkbench,
  propertiesOpen = false,
  hasTweaks = false,
  overriddenTweaksCount = 0,
  hasTweakConflicts = false,
  onToggleTweaks,
  notesOpen,
  openCommentsCount,
  showOpenComments,
  onToggleNotes,
}) => {
  const { t } = useI18n();
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [switcherProjectId, setSwitcherProjectId] = useState<string | null>(null);
  const [newProjectName, setNewProjectName] = useState('');

  const effectiveMeta = artifactDetail?.meta ?? currentArtifactMeta;
  const activeKind = normalizeArtifactKind(effectiveMeta?.kind);
  const isDesignSystem = activeKind === 'design-system';
  const isHtmlCanvas = isHtmlCanvasKind(activeKind);
  const visual = ARTIFACT_KIND_VISUALS[activeKind];
  const summarySubtitle = formatArtifactSummaryLine(effectiveMeta?.summary);

  const browsedProject =
    projects.find((p) => p.id === (switcherProjectId ?? currentProject?.id)) ?? currentProject;

  return (
    <div className="flex h-[44px] shrink-0 items-center justify-between gap-3 px-4 pb-1.5">
      <div className="flex min-w-0 items-center gap-2">
        {isDesignSystem ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant={dsSidebarOpen ? 'active' : 'default'}
                size="icon"
                className="h-8 w-8 rounded-[10px] bg-surface shadow-2xs"
                onClick={onToggleDsSidebar}
                aria-label={t('canvas.toggleDsSidebarAria')}
              >
                <Icon icon="lucide:panel-left" className="h-4 w-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              {dsSidebarOpen ? t('canvas.hideDsSidebar') : t('canvas.showDsSidebar')}
            </TooltipContent>
          </Tooltip>
        ) : null}

        <Popover
          open={switcherOpen}
          onOpenChange={(next) => {
            setSwitcherOpen(next);
            if (next) setSwitcherProjectId(currentProject?.id ?? null);
          }}
        >
          <PopoverTrigger asChild>
            <Button
              variant="ghost"
              size="default"
              className="h-8 max-w-[320px] gap-1.5 rounded-[10px] px-2.5 text-[13px] text-foreground"
            >
              <span className="truncate font-normal text-muted-foreground">
                {currentProject?.name ?? t('canvas.projectFallback')}
              </span>
              <span className="text-subtle-foreground">/</span>
              <span className="truncate font-semibold">
                {effectiveMeta?.title ?? t('canvas.selectArtifactFallback')}
              </span>
              <Icon
                icon="heroicons:chevron-down"
                className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
              />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-[336px] space-y-3 rounded-2xl p-3">
            <div>
              <div className="mb-1.5 px-1 text-[10.5px] font-semibold uppercase tracking-wider text-subtle-foreground">
                {t('canvas.projectsLabel')}
              </div>
              <div className="ae-scroll-y max-h-32 space-y-1">
                {projects.map((proj) => (
                  <button
                    key={proj.id}
                    type="button"
                    onClick={() => setSwitcherProjectId(proj.id)}
                    className={`flex w-full cursor-pointer items-center justify-between rounded-lg px-2 py-1.5 text-left text-[12px] ${
                      proj.id === browsedProject?.id
                        ? 'bg-accent-soft font-medium text-accent'
                        : 'hover:bg-surface-hover'
                    }`}
                  >
                    <span className="truncate">{proj.name}</span>
                    <span className="font-mono text-[11px] text-muted-foreground">
                      {proj.artifacts.filter((a) => !a.archived).length}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            {browsedProject ? (
              <div className="border-t border-border pt-2.5">
                <div className="mb-1.5 px-1 text-[10.5px] font-semibold uppercase tracking-wider text-subtle-foreground">
                  {t('canvas.artifactsLabel')}
                </div>
                <div className="ae-scroll-y max-h-40 space-y-1">
                  {browsedProject.artifacts
                    .filter((art) => !art.archived)
                    .map((art) => {
                      const artKind = normalizeArtifactKind((art as PolymorphicArtifactMeta).kind);
                      const artVisual = ARTIFACT_KIND_VISUALS[artKind];
                      const isCurrent =
                        browsedProject.id === currentProject?.id && art.id === effectiveMeta?.id;
                      return (
                        <button
                          key={art.id}
                          type="button"
                          onClick={() => {
                            onOpenArtifactTab(browsedProject.id, art.id);
                            setSwitcherOpen(false);
                          }}
                          className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-[12px] ${
                            isCurrent
                              ? 'bg-surface-hover font-medium text-foreground'
                              : 'text-muted-foreground hover:bg-surface-hover hover:text-foreground'
                          }`}
                        >
                          <span className="flex min-w-0 items-center gap-1.5">
                            <Icon
                              icon={artVisual.icon}
                              className={`h-3.5 w-3.5 shrink-0 ${artVisual.iconColorClass}`}
                            />
                            <span className="truncate">{art.title}</span>
                          </span>
                          <span className="shrink-0 rounded bg-black/[0.045] px-1.5 py-0.5 text-[10px] text-muted-foreground">
                            {t(artVisual.labelKey)}
                          </span>
                        </button>
                      );
                    })}
                </div>
              </div>
            ) : null}

            <form
              className="border-t border-border pt-2.5"
              onSubmit={(e) => {
                e.preventDefault();
                if (newProjectName.trim()) {
                  void onCreateProject(newProjectName).then(() => {
                    setNewProjectName('');
                    setSwitcherOpen(false);
                  });
                }
              }}
            >
              <div className="flex items-center gap-1.5">
                <Input
                  value={newProjectName}
                  onChange={(e) => setNewProjectName(e.target.value)}
                  placeholder={t('canvas.newProjectPlaceholder')}
                  className="h-7 text-[11.5px]"
                />
                <Button
                  type="submit"
                  variant="primary"
                  size="xs"
                  disabled={busyAction || !newProjectName.trim()}
                  className="h-7 bg-[#14161b] text-white"
                >
                  <Icon icon="heroicons:plus" className="h-3.5 w-3.5" />
                </Button>
              </div>
            </form>
          </PopoverContent>
        </Popover>

        {currentProject && effectiveMeta ? (
          <LinkedArtifactsPopover
            project={currentProject}
            artifact={effectiveMeta}
            outdatedRefs={outdatedRefs}
            locked={isArtifactLocked}
            busy={busyAction}
            syncing={syncingRefs}
            onUpdateRefs={onUpdateArtifactRefs}
            onSyncRef={onSyncOutdatedRef}
            onSyncAllRefs={onSyncAllOutdatedRefs}
            onOpenArtifactTab={onOpenArtifactTab}
          />
        ) : null}

        {currentProject && effectiveMeta ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className={
                  isArtifactLocked
                    ? 'h-8 w-8 rounded-[10px] text-amber-600 hover:bg-amber-500/[0.1] hover:text-amber-700'
                    : 'h-8 w-8 rounded-[10px]'
                }
                onClick={onToggleArtifactLock}
                aria-label={
                  isArtifactLocked ? t('canvas.unlockArtifactAria') : t('canvas.lockArtifactAria')
                }
              >
                <Icon
                  icon={isArtifactLocked ? 'lucide:lock' : 'lucide:lock-open'}
                  className="h-4 w-4"
                />
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              {isArtifactLocked
                ? t(isDesignSystem ? 'canvas.unlockDsTooltip' : 'canvas.unlockArtifactTooltip')
                : t(isDesignSystem ? 'canvas.lockDsTooltip' : 'canvas.lockArtifactTooltip')}
            </TooltipContent>
          </Tooltip>
        ) : null}
      </div>

      {isHtmlCanvas ? (
        <CanvasCapsuleToolbar
          artifactDetail={artifactDetail}
          isDesignSystem={isDesignSystem}
          isArtifactLocked={isArtifactLocked}
          frames={frames}
          focusedFrameId={focusedFrameId}
          activeFrameLabel={activeFrameLabel}
          canvasViewMode={canvasViewMode}
          singleFitMode={singleFitMode}
          playingFrameId={playingFrameId}
          toolMode={toolMode}
          onSelectToolMode={onSelectToolMode}
          zoom={zoom}
          historyCounts={historyCounts}
          onHistoryAction={onHistoryAction}
          onSendCanvasCommand={onSendCanvasCommand}
        />
      ) : (
        <div className="inline-flex h-[32px] items-center gap-2 rounded-full border border-border bg-surface px-3.5 text-[12.5px] shadow-2xs">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.25 text-[11px] font-semibold ${visual.badgeClass}`}
          >
            <Icon icon={visual.icon} className="h-3 w-3" />
            <span>{t(visual.labelKey)}</span>
          </span>
          {summarySubtitle ? (
            <span className="max-w-[320px] truncate text-[12px] text-muted-foreground">
              {summarySubtitle}
            </span>
          ) : null}
        </div>
      )}

      <div className="flex shrink-0 items-center gap-2">
        {artifactDetail && isHtmlCanvas ? (
          <ArtifactExportPopover
            artifactTitle={artifactDetail.meta.title}
            totalFrames={Math.max(1, frames.length)}
            exporting={exporting}
            progress={exportProgress}
            onExport={onExportCanvas}
          />
        ) : artifactDetail && onExportCustomWorkbench ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="default"
                size="icon"
                disabled={exporting || busyAction}
                onClick={() => void onExportCustomWorkbench()}
                aria-label={t('tabs.exportWorkbench')}
                className="h-8 w-8 rounded-[10px] bg-surface shadow-2xs"
              >
                <Icon icon="heroicons:arrow-down-tray" className="h-4 w-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{t('tabs.exportWorkbench')}</TooltipContent>
          </Tooltip>
        ) : null}

        {artifactDetail && isHtmlCanvas && onToggleTweaks ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant={propertiesOpen ? 'active' : 'default'}
                size="icon"
                className="relative h-8 w-8 rounded-[10px] bg-surface shadow-2xs"
                onClick={onToggleTweaks}
                aria-label={hasTweaks ? t('tweaks.asideAria') : t('properties.asideAria')}
              >
                <Icon icon="lucide:sliders-horizontal" className="h-[16px] w-[16px]" />
                {hasTweakConflicts ? (
                  <span className="absolute -top-1 -right-1 h-2.5 w-2.5 rounded-full border border-background bg-danger" />
                ) : overriddenTweaksCount > 0 ? (
                  <span className="absolute -top-1.5 -right-1.5 inline-grid h-4 min-w-4 place-items-center rounded-full border border-background bg-accent px-1 text-[10px] font-bold text-white">
                    {overriddenTweaksCount}
                  </span>
                ) : hasTweaks ? (
                  <span className="absolute -top-1 -right-1 h-2 w-2 rounded-full border border-background bg-accent" />
                ) : null}
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              {hasTweaks ? t('tweaks.title') : t('properties.title')}
            </TooltipContent>
          </Tooltip>
        ) : null}

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant={notesOpen ? 'active' : 'default'}
              size="icon"
              className="relative h-8 w-8 rounded-[10px] bg-surface shadow-2xs"
              onClick={onToggleNotes}
              aria-label={t('canvas.toggleCommentsAria')}
            >
              <Icon icon="lucide:message-circle-more" className="h-[17px] w-[17px]" />
              {openCommentsCount > 0 ? (
                <span
                  className={`absolute -top-1.5 -right-1.5 inline-grid h-4 min-w-4 place-items-center rounded-full border border-background px-1 text-[10px] font-bold text-white transition-colors ${
                    showOpenComments ? 'bg-accent' : 'bg-muted-foreground/75'
                  }`}
                >
                  {openCommentsCount}
                </span>
              ) : null}
            </Button>
          </TooltipTrigger>
          <TooltipContent>{t('canvas.commentsTooltip')}</TooltipContent>
        </Tooltip>
      </div>
    </div>
  );
};
