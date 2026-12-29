import React, { useState } from 'react';
import { Icon } from '@iconify/react';
import type { AgentActivityState, ArtifactMeta, ProjectManifest } from '@antielement/shared';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '../components/ui/popover';
import { useI18n } from '../i18n';
import { ARTIFACT_KIND_VISUALS } from '../workbenches/registry';
import {
  EXTENDED_ARTIFACT_KINDS,
  type ExtendedArtifactKind,
  type PolymorphicArtifactMeta,
} from '../workbenches/types';
import { ArtifactCoverCard } from './ArtifactCoverCard';
import {
  formatCompactWorkspacePath,
  getDefaultStarterTitle,
  getNewArtifactPlaceholder,
  getProjectLinkedWorkspaces,
  type HomeArtifactEntry,
  type HomeLayoutView,
  type ProjectGroupSection,
} from './homeGrouping';

export interface ProjectSectionProps {
  section: ProjectGroupSection;
  projects: ProjectManifest[];
  layoutView: HomeLayoutView;
  daemonBaseUrl?: string;
  daemonSessionToken?: string;
  fontFaceCss: string;
  agentActivity?: AgentActivityState | null;
  busyAction: boolean;
  trustedWorkspaces?: string[];
  deniedWorkspaces?: string[];
  onOpenEntry: (entry: HomeArtifactEntry) => void;
  onCreateInProject: (
    projectId: string,
    kind: ExtendedArtifactKind,
    title?: string,
  ) => Promise<void>;
  onTogglePin: (projectId: string, artifact: ArtifactMeta) => Promise<void>;
  onToggleLock: (projectId: string, artifact: ArtifactMeta) => Promise<void>;
  onToggleArchive: (project: ProjectManifest, artifact: ArtifactMeta) => Promise<void>;
  onOpenRename: (entry: HomeArtifactEntry) => void;
  onDuplicate: (project: ProjectManifest, artifact: ArtifactMeta) => Promise<void>;
  onCopyId: (project: ProjectManifest, artifact: ArtifactMeta) => Promise<void>;
  onUpdateProjectWorkspaces: (
    project: ProjectManifest,
    nextPaths: string[],
    action: 'add' | 'remove',
  ) => Promise<void>;
  onToggleWorkspaceTrust?: (workspacePath: string, trusted: boolean) => Promise<void>;
  onMoveToProject: (
    project: ProjectManifest,
    artifact: ArtifactMeta,
    targetProjectId: string,
  ) => Promise<void>;
  onOpenDelete: (entry: HomeArtifactEntry) => void;
}

export const ProjectSection: React.FC<ProjectSectionProps> = ({
  section,
  projects,
  layoutView,
  daemonBaseUrl,
  daemonSessionToken,
  fontFaceCss,
  agentActivity,
  busyAction,
  trustedWorkspaces,
  deniedWorkspaces,
  onOpenEntry,
  onCreateInProject,
  onTogglePin,
  onToggleLock,
  onToggleArchive,
  onOpenRename,
  onDuplicate,
  onCopyId,
  onUpdateProjectWorkspaces,
  onToggleWorkspaceTrust,
  onMoveToProject,
  onOpenDelete,
}) => {
  const { t } = useI18n();
  const { project, entries } = section;
  const [collapsed, setCollapsed] = useState(false);
  const [newPopoverOpen, setNewPopoverOpen] = useState(false);
  const [selectedKind, setSelectedKind] = useState<ExtendedArtifactKind>('design');
  const [draftTitle, setDraftTitle] = useState('');
  const [linkingRepo, setLinkingRepo] = useState(false);

  const workspaces = getProjectLinkedWorkspaces(project);
  const primaryWorkspace = workspaces[0];

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busyAction) return;
    const title = draftTitle.trim() || getDefaultStarterTitle(selectedKind, t);
    await onCreateInProject(project.id, selectedKind, title);
    setDraftTitle('');
    setNewPopoverOpen(false);
  };

  const handleQuickCreateKind = async (kind: ExtendedArtifactKind) => {
    if (busyAction) return;
    await onCreateInProject(project.id, kind, getDefaultStarterTitle(kind, t));
  };

  const handlePickRepo = async () => {
    const picker = window.antielement?.pickWorkspaceDir;
    if (!picker || linkingRepo) return;
    setLinkingRepo(true);
    try {
      const picked = await picker(primaryWorkspace?.path ?? project.gitRepoRoot);
      if (!picked.canceled && picked.path) {
        await onUpdateProjectWorkspaces(
          project,
          [...workspaces.map((w) => w.path), picked.path],
          'add',
        );
      }
    } finally {
      setLinkingRepo(false);
    }
  };

  return (
    <section className="mb-8 last:mb-0">
      {/* Collapsible Project Header */}
      <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2.5 border-b border-border/80 pb-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            type="button"
            onClick={() => setCollapsed((v) => !v)}
            aria-expanded={!collapsed}
            aria-label={t('home.projectCollapseAria', { project: project.name })}
            className="inline-flex min-w-0 cursor-pointer items-center gap-2 rounded-lg px-1.5 py-1 text-left transition-colors hover:bg-black/[0.04]"
          >
            <Icon
              icon={collapsed ? 'heroicons:chevron-right' : 'heroicons:chevron-down'}
              className="h-4 w-4 shrink-0 text-muted-foreground"
            />
            <span className="truncate text-[16px] font-semibold tracking-[-0.015em] text-foreground">
              {project.name}
            </span>
            <span className="rounded-full bg-black/[0.055] px-2 py-0.5 text-[11.5px] font-medium tabular-nums text-muted-foreground">
              {entries.length}
            </span>
          </button>

          {/* Linked Git Workspace Badge */}
          {primaryWorkspace ? (
            <span
              title={workspaces.map((w) => w.path).join('\n')}
              className="inline-flex max-w-[260px] items-center gap-1.5 rounded-full border border-border bg-surface-elevated px-2.5 py-0.5 font-mono text-[11px] text-muted-foreground"
            >
              <Icon icon="lucide:folder-open" className="h-3 w-3 shrink-0 text-subtle-foreground" />
              <span className="truncate">{formatCompactWorkspacePath(primaryWorkspace.path)}</span>
              {workspaces.length > 1 ? (
                <span className="rounded bg-black/[0.06] px-1 text-[10px]">
                  +{workspaces.length - 1}
                </span>
              ) : null}
            </span>
          ) : window.antielement?.pickWorkspaceDir ? (
            <button
              type="button"
              disabled={linkingRepo}
              onClick={() => void handlePickRepo()}
              className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-dashed border-border-strong px-2.5 py-0.5 text-[11.5px] text-muted-foreground transition-colors hover:border-foreground/35 hover:text-foreground disabled:opacity-50"
            >
              <Icon icon="lucide:folder-open" className="h-3 w-3" />
              <span>{t('home.projectLinkRepo')}</span>
            </button>
          ) : null}
        </div>

        {/* Per-Project + New Artifact Popover (targets THIS project.id directly!) */}
        <Popover open={newPopoverOpen} onOpenChange={setNewPopoverOpen}>
          <PopoverTrigger asChild>
            <Button
              variant="default"
              size="xs"
              className="h-7.5 rounded-[9px] border-border-strong bg-surface px-2.5 text-[12px] font-medium shadow-2xs hover:bg-surface-elevated"
            >
              <Icon icon="heroicons:plus" className="h-3.5 w-3.5" />
              <span>{t('home.projectNewButton')}</span>
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-[312px] space-y-3 rounded-2xl p-3">
            <div className="text-[12.5px] font-semibold text-foreground">
              {t('home.projectNewTitle', { project: project.name })}
            </div>

            <div className="grid grid-cols-3 gap-1.5">
              {EXTENDED_ARTIFACT_KINDS.map((kind) => {
                const visual = ARTIFACT_KIND_VISUALS[kind];
                const isSelected = selectedKind === kind;
                return (
                  <button
                    key={kind}
                    type="button"
                    onClick={() => setSelectedKind(kind)}
                    className={`flex cursor-pointer flex-col items-center gap-1 rounded-xl border px-2 py-2 text-[11.5px] font-medium transition-all ${
                      isSelected
                        ? 'border-foreground bg-surface-elevated font-semibold text-foreground shadow-2xs'
                        : 'border-border bg-surface text-muted-foreground hover:border-border-strong hover:text-foreground'
                    }`}
                  >
                    <Icon icon={visual.icon} className={`h-4 w-4 ${visual.iconColorClass}`} />
                    <span className="truncate">{t(visual.labelKey)}</span>
                  </button>
                );
              })}
            </div>

            <form onSubmit={(e) => void handleCreateSubmit(e)} className="space-y-2.5">
              <Input
                autoFocus
                value={draftTitle}
                onChange={(e) => setDraftTitle(e.target.value)}
                placeholder={getNewArtifactPlaceholder(selectedKind, t)}
              />
              <div className="flex justify-end gap-1.5">
                <Button variant="ghost" size="xs" onClick={() => setNewPopoverOpen(false)}>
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

      {/* Section Body */}
      {!collapsed ? (
        entries.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-border-strong bg-surface-elevated/45 p-6 text-center">
            <div className="text-[13.5px] font-semibold text-foreground">
              {t('home.projectEmptyTitle', { project: project.name })}
            </div>
            <p className="mx-auto mt-1 max-w-[520px] text-[12px] text-muted-foreground">
              {t('home.projectEmptyDesc')}
            </p>
            <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
              {EXTENDED_ARTIFACT_KINDS.map((kind) => {
                const visual = ARTIFACT_KIND_VISUALS[kind];
                return (
                  <button
                    key={kind}
                    type="button"
                    disabled={busyAction}
                    onClick={() => void handleQuickCreateKind(kind)}
                    className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[9px] border border-border-strong bg-surface px-3 text-[12px] font-medium text-foreground shadow-2xs transition-colors hover:bg-surface-elevated disabled:opacity-50"
                  >
                    <Icon icon={visual.icon} className={`h-3.5 w-3.5 ${visual.iconColorClass}`} />
                    <span>+ {t(visual.labelKey)}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : layoutView === 'grid' ? (
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {entries.map((entry) => {
              const artMeta = entry.artifact as ArtifactMeta;
              return (
                <ArtifactCoverCard
                  key={`${project.id}/${entry.artifact.id}`}
                  variant="grid"
                  showProjectName={false}
                  project={project}
                  artifact={entry.artifact as PolymorphicArtifactMeta}
                  projects={projects}
                  daemonBaseUrl={daemonBaseUrl}
                  daemonSessionToken={daemonSessionToken}
                  fontFaceCss={fontFaceCss}
                  agentActivity={agentActivity}
                  busyAction={busyAction}
                  trustedWorkspaces={trustedWorkspaces}
                  deniedWorkspaces={deniedWorkspaces}
                  onOpen={() => onOpenEntry(entry)}
                  onTogglePin={() => onTogglePin(project.id, artMeta)}
                  onToggleLock={() => onToggleLock(project.id, artMeta)}
                  onToggleArchive={() => onToggleArchive(project, artMeta)}
                  onOpenRename={() => onOpenRename(entry)}
                  onDuplicate={() => onDuplicate(project, artMeta)}
                  onCopyId={() => onCopyId(project, artMeta)}
                  onUpdateProjectWorkspaces={(paths, action) =>
                    onUpdateProjectWorkspaces(project, paths, action)
                  }
                  onToggleWorkspaceTrust={onToggleWorkspaceTrust}
                  onMoveToProject={(targetId) => onMoveToProject(project, artMeta, targetId)}
                  onOpenDelete={() => onOpenDelete(entry)}
                />
              );
            })}
          </div>
        ) : (
          <div>
            <div className="grid grid-cols-[2.2fr_1.1fr_0.9fr_0.7fr_104px] border-b border-border px-3 pb-2 text-[11.5px] font-medium tracking-wide text-subtle-foreground">
              <span>{t('home.tableColArtifact')}</span>
              <span>{t('home.tableColProject')}</span>
              <span>{t('home.tableColType')}</span>
              <span>{t('home.tableColUpdated')}</span>
              <span className="text-right">{t('home.tableColAction')}</span>
            </div>
            {entries.map((entry) => {
              const artMeta = entry.artifact as ArtifactMeta;
              return (
                <ArtifactCoverCard
                  key={`${project.id}/${entry.artifact.id}`}
                  variant="list"
                  project={project}
                  artifact={entry.artifact as PolymorphicArtifactMeta}
                  projects={projects}
                  daemonBaseUrl={daemonBaseUrl}
                  daemonSessionToken={daemonSessionToken}
                  fontFaceCss={fontFaceCss}
                  agentActivity={agentActivity}
                  busyAction={busyAction}
                  trustedWorkspaces={trustedWorkspaces}
                  deniedWorkspaces={deniedWorkspaces}
                  onOpen={() => onOpenEntry(entry)}
                  onTogglePin={() => onTogglePin(project.id, artMeta)}
                  onToggleLock={() => onToggleLock(project.id, artMeta)}
                  onToggleArchive={() => onToggleArchive(project, artMeta)}
                  onOpenRename={() => onOpenRename(entry)}
                  onDuplicate={() => onDuplicate(project, artMeta)}
                  onCopyId={() => onCopyId(project, artMeta)}
                  onUpdateProjectWorkspaces={(paths, action) =>
                    onUpdateProjectWorkspaces(project, paths, action)
                  }
                  onToggleWorkspaceTrust={onToggleWorkspaceTrust}
                  onMoveToProject={(targetId) => onMoveToProject(project, artMeta, targetId)}
                  onOpenDelete={() => onOpenDelete(entry)}
                />
              );
            })}
          </div>
        )
      ) : null}
    </section>
  );
};
