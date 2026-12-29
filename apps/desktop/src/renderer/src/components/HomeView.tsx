import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '@iconify/react';
import type {
  AgentActivityState,
  AiHostsIntegrationStatus,
  AppUpdateState,
  ArchiveArtifactResult,
  ArtifactMeta,
  ProjectManifest,
} from '@antielement/shared';
import { ArtifactCoverCard } from '../home/ArtifactCoverCard';
import { ProjectSection } from '../home/ProjectSection';
import { TypeFilterBar } from '../home/TypeFilterBar';
import {
  computeTypeFilterCounts,
  filterAndSortHomeEntries,
  groupHomeEntriesByProject,
  type HomeArtifactEntry,
  type HomeGroupMode,
  type HomeLayoutView,
  type HomeSortBy,
  type HomeTypeFilter,
} from '../home/homeGrouping';
import { useI18n } from '../i18n';
import { buildBundledBuiltinFontFaceCss } from '../lib/builtinFontsRuntime';
import { getTitlebarPaddingClass } from '../lib/platform';
import type { ExtendedArtifactKind } from '../workbenches/types';
import {
  DeleteArtifactDialog,
  formatStorageBytes,
  RenameArtifactDialog,
  RestoreArtifactDialog,
  type ArtifactActionEntry,
} from './ArtifactActionMenu';
import { VibitBrand } from './VibitBrand';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';

export type { HomeArtifactEntry, HomeGroupMode, HomeLayoutView, HomeSortBy, HomeTypeFilter };

export interface HomeViewProps {
  projects: ProjectManifest[];
  wsConnected: boolean;
  daemonPort?: number;
  daemonBaseUrl?: string;
  daemonSessionToken?: string;
  trustedWorkspaces?: string[];
  deniedWorkspaces?: string[];
  hostsStatus: AiHostsIntegrationStatus | null;
  agentActivity?: AgentActivityState | null;
  updateState?: AppUpdateState | null;
  busyAction: boolean;
  /** When true, StudioTabBar already renders Row 1 window chrome above HomeView. */
  embeddedInShell?: boolean;
  onOpenArtifact: (projectId: string, artifactId: string) => void;
  onTogglePin: (projectId: string, artifact: ArtifactMeta) => Promise<void>;
  onToggleLock: (projectId: string, artifact: ArtifactMeta) => Promise<void>;
  onArchiveArtifact: (projectId: string, artifact: ArtifactMeta) => Promise<ArchiveArtifactResult>;
  onUnarchiveArtifact: (
    projectId: string,
    artifact: ArtifactMeta,
    options?: { openAfterRestore?: boolean; suppressErrorDialog?: boolean },
  ) => Promise<void>;
  onRenameArtifact: (projectId: string, artifact: ArtifactMeta, nextTitle: string) => Promise<void>;
  onDuplicateArtifact: (projectId: string, artifact: ArtifactMeta) => Promise<void>;
  onMoveArtifact: (
    sourceProjectId: string,
    artifact: ArtifactMeta,
    targetProjectId: string,
  ) => Promise<void>;
  onDeleteArtifact: (projectId: string, artifact: ArtifactMeta) => Promise<void>;
  onCreateProject: (name: string) => Promise<void>;
  onUpdateProjectWorkspaces: (projectId: string, workspacePaths: string[]) => Promise<boolean>;
  onToggleWorkspaceTrust?: (workspacePath: string, trusted: boolean) => Promise<void>;
  onCreateStarterArtifact: (
    projectId: string,
    kind: ExtendedArtifactKind,
    title?: string,
  ) => Promise<void>;
  onOpenImport: (droppedFile?: File) => void;
  onOpenCapture: () => void;
  onOpenHostsGuide: () => void;
  onOpenChangelog: () => void;
}

export const HomeView: React.FC<HomeViewProps> = ({
  projects,
  daemonBaseUrl,
  daemonSessionToken,
  trustedWorkspaces = [],
  deniedWorkspaces = [],
  hostsStatus,
  agentActivity = null,
  busyAction,
  embeddedInShell = false,
  onOpenArtifact,
  onTogglePin,
  onToggleLock,
  onArchiveArtifact,
  onUnarchiveArtifact,
  onRenameArtifact,
  onDuplicateArtifact,
  onMoveArtifact,
  onDeleteArtifact,
  onCreateProject,
  onUpdateProjectWorkspaces,
  onToggleWorkspaceTrust,
  onCreateStarterArtifact,
  onOpenImport,
  onOpenCapture,
  onOpenHostsGuide,
}) => {
  const { t } = useI18n();
  const fontFaceCss = useMemo(() => buildBundledBuiltinFontFaceCss(), []);
  const [layoutView, setLayoutView] = useState<HomeLayoutView>('grid');
  const [groupMode, setGroupMode] = useState<HomeGroupMode>('project');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<HomeSortBy>('updated');
  const [typeFilter, setTypeFilter] = useState<HomeTypeFilter>('any');
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [showArchived, setShowArchived] = useState(false);

  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const [dragActive, setDragActive] = useState(false);
  const [renameTarget, setRenameTarget] = useState<ArtifactActionEntry | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ArtifactActionEntry | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<ArtifactActionEntry | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const showToast = (message: string) => {
    setToastMessage(message);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastMessage(null);
      toastTimerRef.current = null;
    }, 2200);
  };

  const { totalEntriesCount, activeEntriesCount, archivedEntriesCount } = useMemo(() => {
    let total = 0;
    let active = 0;
    for (const p of projects) {
      for (const a of p.artifacts) {
        total += 1;
        if (!a.archived) active += 1;
      }
    }
    return {
      totalEntriesCount: total,
      activeEntriesCount: active,
      archivedEntriesCount: total - active,
    };
  }, [projects]);

  const typeCounts = useMemo(
    () =>
      computeTypeFilterCounts(projects, {
        searchQuery,
        pinnedOnly,
        showArchived,
      }),
    [projects, searchQuery, pinnedOnly, showArchived],
  );

  const filterState = useMemo(
    () => ({
      typeFilter,
      searchQuery,
      sortBy,
      pinnedOnly,
      showArchived,
    }),
    [typeFilter, searchQuery, sortBy, pinnedOnly, showArchived],
  );

  const flatEntries = useMemo(
    () => filterAndSortHomeEntries(projects, filterState),
    [projects, filterState],
  );

  const projectSections = useMemo(
    () => groupHomeEntriesByProject(projects, filterState),
    [projects, filterState],
  );

  const handleCopyArtifactId = async (project: ProjectManifest, artifact: ArtifactMeta) => {
    const value = `${project.id}/${artifact.id}`;
    try {
      await navigator.clipboard?.writeText(value);
      showToast(t('home.toastCopied', { value }));
    } catch {
      showToast(t('home.toastId', { value }));
    }
  };

  const handleToggleArchiveEntry = async (project: ProjectManifest, artifact: ArtifactMeta) => {
    try {
      if (artifact.archived) {
        await onUnarchiveArtifact(project.id, artifact, { openAfterRestore: false });
        showToast(t('home.toastUnarchived', { title: artifact.title }));
        return;
      }
      const res = await onArchiveArtifact(project.id, artifact);
      const compressed = formatStorageBytes(res.compressedBytes);
      const savedPercent =
        res.originalBytes > 0 && res.savedBytes > 0
          ? Math.round((res.savedBytes / res.originalBytes) * 100)
          : 0;
      showToast(
        savedPercent > 0
          ? t('home.toastArchivedSaved', {
              title: artifact.title,
              compressed,
              percent: savedPercent,
            })
          : t('home.toastArchived', {
              title: artifact.title,
              compressed,
            }),
      );
    } catch {
      // ErrorDialog surfaced by App.tsx.
    }
  };

  const handleOpenEntry = (entry: HomeArtifactEntry) => {
    if (entry.artifact.archived) {
      setRestoreTarget({
        project: entry.project,
        artifact: entry.artifact as ArtifactMeta,
      });
    } else {
      onOpenArtifact(entry.project.id, entry.artifact.id);
    }
  };

  const handleCreateProjectSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busyAction) return;
    await onCreateProject(newProjectName.trim() || t('home.defaultProjectTitle'));
    setNewProjectName('');
    setNewProjectOpen(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragActive(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      onOpenImport(file);
    }
  };

  const anyHostReady =
    hostsStatus?.antigravity.state === 'connected' ||
    hostsStatus?.codex.state === 'connected' ||
    hostsStatus?.codex.state === 'configured';

  const actionButtons = (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        variant="default"
        size="default"
        className="h-8.5 rounded-[10px] bg-surface px-3 text-[13px] shadow-2xs"
        onClick={onOpenCapture}
      >
        <Icon icon="lucide:scan" className="h-4 w-4" />
        <span>{t('home.capture')}</span>
      </Button>
      <Button
        variant="default"
        size="default"
        className="h-8.5 rounded-[10px] bg-surface px-3 text-[13px] shadow-2xs"
        onClick={() => onOpenImport()}
      >
        <Icon icon="heroicons:arrow-up-tray" className="h-4 w-4" />
        <span>{t('home.import')}</span>
      </Button>

      <Popover open={newProjectOpen} onOpenChange={setNewProjectOpen}>
        <PopoverTrigger asChild>
          <Button
            variant="primary"
            size="default"
            className="h-8.5 rounded-[10px] bg-[#14161b] px-3.5 text-[13px] text-white shadow-2xs hover:bg-[#232730] hover:brightness-100"
          >
            <Icon icon="heroicons:folder-plus" className="h-4 w-4" />
            <span>{t('home.newProject')}</span>
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-72 rounded-2xl p-3">
          <form onSubmit={(e) => void handleCreateProjectSubmit(e)} className="space-y-2.5">
            <div className="text-[12.5px] font-semibold text-foreground">
              {t('home.newProject')}
            </div>
            <Input
              autoFocus
              value={newProjectName}
              onChange={(e) => setNewProjectName(e.target.value)}
              placeholder={t('home.newProjectPlaceholder')}
            />
            <div className="flex justify-end gap-1.5">
              <Button variant="ghost" size="xs" onClick={() => setNewProjectOpen(false)}>
                {t('common.cancel')}
              </Button>
              <Button
                type="submit"
                variant="primary"
                size="xs"
                disabled={busyAction}
                className="bg-[#14161b] text-white hover:bg-[#232730]"
              >
                {busyAction ? t('common.creating') : t('common.create')}
              </Button>
            </div>
          </form>
        </PopoverContent>
      </Popover>
    </div>
  );

  const hasMatchingSections =
    groupMode === 'project' ? projectSections.length > 0 : flatEntries.length > 0;

  return (
    <div
      className={
        embeddedInShell
          ? 'flex min-h-0 flex-1 flex-col overflow-hidden text-foreground'
          : 'ae-view-in flex h-screen w-screen flex-col overflow-hidden bg-background text-foreground'
      }
      onDragOver={(e) => {
        e.preventDefault();
        setDragActive(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) {
          return;
        }
        setDragActive(false);
      }}
      onDrop={handleDrop}
    >
      {!embeddedInShell ? (
        <header
          className={`ae-drag-region flex h-[54px] shrink-0 items-center justify-between gap-4 ${getTitlebarPaddingClass('pr-5')}`}
        >
          <div className="flex items-center gap-3">
            <VibitBrand />
          </div>
          {actionButtons}
        </header>
      ) : null}

      <main className="ae-window-stage relative flex min-h-0 flex-1 flex-col overflow-hidden bg-surface">
        {dragActive ? (
          <div className="absolute inset-2.5 z-40 flex flex-col items-center justify-center rounded-[8px] border-2 border-dashed border-accent bg-surface/95 backdrop-blur-sm">
            <Icon icon="heroicons:arrow-up-tray" className="mb-2 h-6 w-6 text-accent" />
            <div className="text-[14px] font-semibold">{t('home.dropTitle')}</div>
            <div className="mt-1 text-[12px] text-muted-foreground">{t('home.dropSubtitle')}</div>
          </div>
        ) : null}

        <div className="ae-scroll-y-centered min-h-0 flex-1 px-8 py-6">
          <div className="mx-auto max-w-[1320px]">
            {/* Stage Header Row: Title + Summary Counts | Capture + Import + New Project */}
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-baseline gap-3">
                <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-foreground">
                  {t('home.artifacts')}
                </h1>
                <span className="text-[13.5px] tabular-nums text-muted-foreground">
                  {t('home.countSummary', {
                    projectCount: projects.length,
                    projectUnit:
                      projects.length === 1
                        ? t('home.projectSingular')
                        : t('home.projectPlural'),
                    artifactCount: flatEntries.length,
                    artifactUnit:
                      flatEntries.length === 1
                        ? t('home.artifactSingular')
                        : t('home.artifactPlural'),
                  })}
                </span>
              </div>
              {embeddedInShell ? actionButtons : null}
            </div>

            {/* First-level Horizontal TypeFilterBar */}
            <TypeFilterBar
              typeFilter={typeFilter}
              typeCounts={typeCounts}
              searchQuery={searchQuery}
              sortBy={sortBy}
              pinnedOnly={pinnedOnly}
              showArchived={showArchived}
              archivedTotalCount={archivedEntriesCount}
              groupMode={groupMode}
              layoutView={layoutView}
              onTypeFilterChange={setTypeFilter}
              onSearchQueryChange={setSearchQuery}
              onSortByChange={setSortBy}
              onPinnedOnlyChange={setPinnedOnly}
              onShowArchivedChange={setShowArchived}
              onGroupModeChange={setGroupMode}
              onLayoutViewChange={setLayoutView}
            />

            {/* Main Content */}
            {projects.length === 0 ? (
              <div className="mx-auto mt-14 max-w-[440px] rounded-2xl border border-border bg-surface-elevated p-6 text-center shadow-xs">
                <div className="mx-auto mb-3 inline-flex h-9 w-9 items-center justify-center rounded-xl border border-border bg-surface text-accent">
                  <Icon icon="heroicons:folder-plus" className="h-4.5 w-4.5" />
                </div>
                <h2 className="text-[15px] font-semibold tracking-[-0.015em]">
                  {t('home.emptyWorkspaceTitle')}
                </h2>
                <p className="mt-1.5 text-[12.5px] text-muted-foreground">
                  {t('home.emptyWorkspaceDesc')}
                </p>
                <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                  <Button variant="default" onClick={onOpenHostsGuide}>
                    <span
                      className={`h-2 w-2 rounded-full ${
                        anyHostReady ? 'bg-success' : 'bg-accent'
                      }`}
                    />
                    {t('home.connectAi')}
                  </Button>
                  <Button variant="default" onClick={() => onOpenImport()}>
                    <Icon icon="heroicons:arrow-up-tray" className="h-4 w-4" />
                    {t('home.importHtmlZip')}
                  </Button>
                  <Button
                    variant="primary"
                    disabled={busyAction}
                    className="bg-[#14161b] text-white hover:bg-[#232730]"
                    onClick={() => void onCreateProject(t('home.starterProjectName'))}
                  >
                    <Icon icon="heroicons:plus" className="h-4 w-4" />
                    {busyAction ? t('common.creating') : t('home.newProject')}
                  </Button>
                </div>
              </div>
            ) : !hasMatchingSections ? (
              <div className="mx-auto mt-12 max-w-[420px] rounded-2xl border border-dashed border-border-strong p-6 text-center">
                {activeEntriesCount === 0 && archivedEntriesCount > 0 && !showArchived ? (
                  <>
                    <div className="mx-auto mb-2.5 inline-flex h-9 w-9 items-center justify-center rounded-xl border border-border bg-surface-elevated text-muted-foreground">
                      <Icon icon="lucide:archive" className="h-4.5 w-4.5" />
                    </div>
                    <p className="text-[13.5px] font-semibold text-foreground">
                      {t('home.allArchivedTitle')}
                    </p>
                    <p className="mt-1 text-[12px] text-muted-foreground">
                      {t('home.allArchivedDesc', { count: archivedEntriesCount })}
                    </p>
                    <div className="mt-4 flex justify-center gap-2">
                      <Button variant="default" onClick={() => setShowArchived(true)}>
                        <Icon icon="lucide:archive" className="h-3.5 w-3.5" />
                        {t('home.showArchivedAction')}
                      </Button>
                    </div>
                  </>
                ) : (
                  <>
                    <p className="text-[13.5px] font-semibold text-foreground">
                      {t('home.noMatchingTitle')}
                    </p>
                    <p className="mt-1 text-[12px] text-muted-foreground">
                      {totalEntriesCount === 0
                        ? t('home.noMatchingEmptyDesc')
                        : t('home.noMatchingFilterDesc')}
                    </p>
                    <div className="mt-4 flex justify-center gap-2">
                      {totalEntriesCount > 0 ? (
                        <Button
                          variant="outline"
                          onClick={() => {
                            setTypeFilter('any');
                            setPinnedOnly(false);
                            setSearchQuery('');
                          }}
                        >
                          {t('home.resetFilters')}
                        </Button>
                      ) : (
                        <Button
                          variant="outline"
                          onClick={() => {
                            setGroupMode('project');
                            setTypeFilter('any');
                          }}
                        >
                          {t('home.groupByProject')}
                        </Button>
                      )}
                    </div>
                  </>
                )}
              </div>
            ) : groupMode === 'project' ? (
              <div>
                {projectSections.map((section) => (
                  <ProjectSection
                    key={section.project.id}
                    section={section}
                    projects={projects}
                    layoutView={layoutView}
                    daemonBaseUrl={daemonBaseUrl}
                    daemonSessionToken={daemonSessionToken}
                    fontFaceCss={fontFaceCss}
                    agentActivity={agentActivity}
                    busyAction={busyAction}
                    trustedWorkspaces={trustedWorkspaces}
                    deniedWorkspaces={deniedWorkspaces}
                    onOpenEntry={handleOpenEntry}
                    onCreateInProject={onCreateStarterArtifact}
                    onTogglePin={onTogglePin}
                    onToggleLock={onToggleLock}
                    onToggleArchive={handleToggleArchiveEntry}
                    onOpenRename={(entry) =>
                      setRenameTarget({
                        project: entry.project,
                        artifact: entry.artifact as ArtifactMeta,
                      })
                    }
                    onDuplicate={async (proj, art) => {
                      await onDuplicateArtifact(proj.id, art);
                      showToast(t('home.toastDuplicated', { title: art.title }));
                    }}
                    onCopyId={handleCopyArtifactId}
                    onUpdateProjectWorkspaces={async (proj, nextPaths, action) => {
                      const ok = await onUpdateProjectWorkspaces(proj.id, nextPaths);
                      if (ok) {
                        showToast(
                          action === 'add'
                            ? t('actionMenu.repoToastAdded', { name: proj.name })
                            : t('actionMenu.repoToastRemoved', { name: proj.name }),
                        );
                      }
                    }}
                    onToggleWorkspaceTrust={onToggleWorkspaceTrust}
                    onMoveToProject={async (proj, art, targetId) => {
                      const targetName =
                        projects.find((p) => p.id === targetId)?.name ?? targetId;
                      await onMoveArtifact(proj.id, art, targetId);
                      showToast(t('home.toastMovedTo', { target: targetName }));
                    }}
                    onOpenDelete={(entry) =>
                      setDeleteTarget({
                        project: entry.project,
                        artifact: entry.artifact as ArtifactMeta,
                      })
                    }
                  />
                ))}
              </div>
            ) : layoutView === 'grid' ? (
              <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
                {flatEntries.map((entry) => {
                  const artMeta = entry.artifact as ArtifactMeta;
                  return (
                    <ArtifactCoverCard
                      key={`${entry.project.id}/${entry.artifact.id}`}
                      variant="grid"
                      showProjectName
                      project={entry.project}
                      artifact={entry.artifact}
                      projects={projects}
                      daemonBaseUrl={daemonBaseUrl}
                      daemonSessionToken={daemonSessionToken}
                      fontFaceCss={fontFaceCss}
                      agentActivity={agentActivity}
                      busyAction={busyAction}
                      trustedWorkspaces={trustedWorkspaces}
                      deniedWorkspaces={deniedWorkspaces}
                      onOpen={() => handleOpenEntry(entry)}
                      onTogglePin={() => onTogglePin(entry.project.id, artMeta)}
                      onToggleLock={() => onToggleLock(entry.project.id, artMeta)}
                      onToggleArchive={() => handleToggleArchiveEntry(entry.project, artMeta)}
                      onOpenRename={() =>
                        setRenameTarget({ project: entry.project, artifact: artMeta })
                      }
                      onDuplicate={async () => {
                        await onDuplicateArtifact(entry.project.id, artMeta);
                        showToast(t('home.toastDuplicated', { title: artMeta.title }));
                      }}
                      onCopyId={() => handleCopyArtifactId(entry.project, artMeta)}
                      onUpdateProjectWorkspaces={async (nextPaths, action) => {
                        const ok = await onUpdateProjectWorkspaces(entry.project.id, nextPaths);
                        if (ok) {
                          showToast(
                            action === 'add'
                              ? t('actionMenu.repoToastAdded', { name: entry.project.name })
                              : t('actionMenu.repoToastRemoved', { name: entry.project.name }),
                          );
                        }
                      }}
                      onToggleWorkspaceTrust={onToggleWorkspaceTrust}
                      onMoveToProject={async (targetId) => {
                        const targetName =
                          projects.find((p) => p.id === targetId)?.name ?? targetId;
                        await onMoveArtifact(entry.project.id, artMeta, targetId);
                        showToast(t('home.toastMovedTo', { target: targetName }));
                      }}
                      onOpenDelete={() =>
                        setDeleteTarget({ project: entry.project, artifact: artMeta })
                      }
                    />
                  );
                })}
              </div>
            ) : (
              <div>
                <div className="grid grid-cols-[2.2fr_1.1fr_0.9fr_0.7fr_104px] border-b border-border px-3 pb-2.5 text-[12px] font-medium tracking-wide text-subtle-foreground">
                  <span>{t('home.tableColArtifact')}</span>
                  <span>{t('home.tableColProject')}</span>
                  <span>{t('home.tableColType')}</span>
                  <span>{t('home.tableColUpdated')}</span>
                  <span className="text-right">{t('home.tableColAction')}</span>
                </div>
                {flatEntries.map((entry) => {
                  const artMeta = entry.artifact as ArtifactMeta;
                  return (
                    <ArtifactCoverCard
                      key={`${entry.project.id}/${entry.artifact.id}`}
                      variant="list"
                      project={entry.project}
                      artifact={entry.artifact}
                      projects={projects}
                      daemonBaseUrl={daemonBaseUrl}
                      daemonSessionToken={daemonSessionToken}
                      fontFaceCss={fontFaceCss}
                      agentActivity={agentActivity}
                      busyAction={busyAction}
                      trustedWorkspaces={trustedWorkspaces}
                      deniedWorkspaces={deniedWorkspaces}
                      onOpen={() => handleOpenEntry(entry)}
                      onTogglePin={() => onTogglePin(entry.project.id, artMeta)}
                      onToggleLock={() => onToggleLock(entry.project.id, artMeta)}
                      onToggleArchive={() => handleToggleArchiveEntry(entry.project, artMeta)}
                      onOpenRename={() =>
                        setRenameTarget({ project: entry.project, artifact: artMeta })
                      }
                      onDuplicate={async () => {
                        await onDuplicateArtifact(entry.project.id, artMeta);
                        showToast(t('home.toastDuplicated', { title: artMeta.title }));
                      }}
                      onCopyId={() => handleCopyArtifactId(entry.project, artMeta)}
                      onUpdateProjectWorkspaces={async (nextPaths, action) => {
                        const ok = await onUpdateProjectWorkspaces(entry.project.id, nextPaths);
                        if (ok) {
                          showToast(
                            action === 'add'
                              ? t('actionMenu.repoToastAdded', { name: entry.project.name })
                              : t('actionMenu.repoToastRemoved', { name: entry.project.name }),
                          );
                        }
                      }}
                      onToggleWorkspaceTrust={onToggleWorkspaceTrust}
                      onMoveToProject={async (targetId) => {
                        const targetName =
                          projects.find((p) => p.id === targetId)?.name ?? targetId;
                        await onMoveArtifact(entry.project.id, artMeta, targetId);
                        showToast(t('home.toastMovedTo', { target: targetName }));
                      }}
                      onOpenDelete={() =>
                        setDeleteTarget({ project: entry.project, artifact: artMeta })
                      }
                    />
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </main>

      <RenameArtifactDialog
        entry={renameTarget}
        onClose={() => setRenameTarget(null)}
        onRename={onRenameArtifact}
      />

      <DeleteArtifactDialog
        entry={deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onDelete={onDeleteArtifact}
      />

      <RestoreArtifactDialog
        entry={restoreTarget}
        onClose={() => setRestoreTarget(null)}
        onRestore={async (projectId, artifact, openAfterRestore) => {
          await onUnarchiveArtifact(projectId, artifact, {
            openAfterRestore,
            suppressErrorDialog: true,
          });
          if (!openAfterRestore) {
            showToast(t('home.toastUnarchived', { title: artifact.title }));
          }
        }}
      />

      {toastMessage ? (
        <div
          role="status"
          aria-live="polite"
          className="ae-toast-in pointer-events-none fixed bottom-6 left-1/2 z-50 -translate-x-1/2 rounded-full border border-border-strong bg-[#14161b] px-3.5 py-1.5 text-[12.5px] font-medium text-white shadow-[var(--ae-shadow-pop)]"
        >
          {toastMessage}
        </div>
      ) : null}
    </div>
  );
};
