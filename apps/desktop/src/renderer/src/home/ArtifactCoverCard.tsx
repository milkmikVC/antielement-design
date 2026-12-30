import React from 'react';
import { Icon } from '@iconify/react';
import type { AgentActivityState, ArtifactMeta, ProjectManifest } from '@antielement/shared';
import { ArtifactActionMenu } from '../components/ArtifactActionMenu';
import { useI18n } from '../i18n';
import { ARTIFACT_KIND_VISUALS } from '../workbenches/registry';
import {
  isCustomWorkbenchKind,
  normalizeArtifactKind,
  type CustomWorkbenchKind,
  type PolymorphicArtifactMeta,
} from '../workbenches/types';
import { ArchivedArtifactPreview, HtmlCanvasThumbnail } from './HtmlCanvasThumbnail';
import { formatRelativeTime } from './homeGrouping';

function svgToSafeDataUri(rawSvg?: string): string | null {
  if (!rawSvg || typeof rawSvg !== 'string') return null;
  const trimmed = rawSvg.trim();
  if (!trimmed.startsWith('<svg')) return null;
  const withXmlns = trimmed.includes('xmlns=')
    ? trimmed
    : trimmed.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
  return `data:image/svg+xml;utf8,${encodeURIComponent(withXmlns)}`;
}

const NativeSummaryCover: React.FC<{
  kind: CustomWorkbenchKind;
  artifact: PolymorphicArtifactMeta;
  compact?: boolean;
}> = ({ kind, artifact, compact = false }) => {
  const { t } = useI18n();
  const visual = ARTIFACT_KIND_VISUALS[kind];
  const summary = artifact.summary;

  if (compact) {
    if (kind === 'palette' && summary?.kind === 'palette' && summary.primaryColors.length > 0) {
      return (
        <div className="flex h-full w-full">
          {summary.primaryColors.slice(0, 5).map((hex, i) => (
            <div key={`${hex}-${i}`} className="h-full flex-1" style={{ backgroundColor: hex }} />
          ))}
        </div>
      );
    }
    if (kind === 'font') {
      return (
        <div className="flex h-full w-full items-center justify-center bg-surface text-[15px] font-semibold tracking-tight text-foreground">
          Aa
        </div>
      );
    }
    return (
      <div className="flex h-full w-full items-center justify-center bg-surface-elevated">
        <Icon icon={visual.icon} className={`h-4 w-4 ${visual.iconColorClass}`} />
      </div>
    );
  }

  if (kind === 'icon') {
    const iconSummary = summary?.kind === 'icon' ? summary : null;
    const svgs = (iconSummary?.previewSvgs ?? []).slice(0, 8);
    const cells = Array.from({ length: 8 }, (_, idx) => svgToSafeDataUri(svgs[idx]));
    return (
      <div className="flex h-full w-full flex-col justify-between bg-gradient-to-b from-white to-[#f8f9fb] p-3.5">
        <div className="grid flex-1 grid-cols-4 grid-rows-2 gap-2">
          {cells.map((uri, idx) => (
            <div
              key={idx}
              className="flex items-center justify-center rounded-lg border border-black/[0.06] bg-white/90 p-2 shadow-2xs"
            >
              {uri ? (
                <img
                  src={uri}
                  alt=""
                  draggable={false}
                  className="h-5 w-5 object-contain select-none"
                />
              ) : (
                <span className="h-3.5 w-3.5 rounded-[4px] border border-dashed border-black/[0.14]" />
              )}
            </div>
          ))}
        </div>
        <div className="mt-2.5 flex items-center justify-between text-[11px] text-muted-foreground">
          <span className="font-medium capitalize text-foreground/80">
            {iconSummary?.style || 'outline'}
          </span>
          <div className="flex items-center gap-1.5 tabular-nums">
            {iconSummary?.pendingCandidates ? (
              <span className="rounded-full bg-amber-500/15 px-1.5 py-0.25 text-[10px] font-medium text-amber-800">
                {t('home.coverCandidatesBadge', { count: iconSummary.pendingCandidates })}
              </span>
            ) : null}
            <span>{t('home.coverIconsCount', { count: iconSummary?.count ?? 0 })}</span>
          </div>
        </div>
      </div>
    );
  }

  if (kind === 'font') {
    const fontSummary = summary?.kind === 'font' ? summary : null;
    return (
      <div className="flex h-full w-full flex-col justify-between bg-gradient-to-br from-white via-[#fafbfd] to-[#f2f4f8] p-4 text-left">
        <div className="flex items-start justify-between">
          <div className="border-y border-dashed border-indigo-500/20 py-0.5 text-[42px] leading-none font-semibold tracking-[-0.03em] text-foreground">
            Aa <span className="text-[32px] font-normal text-foreground/80">永</span>
          </div>
          <span className="rounded-md border border-black/[0.07] bg-white px-2 py-0.5 font-mono text-[10px] text-muted-foreground">
            WOFF2 / TTF
          </span>
        </div>
        <div className="space-y-1.5">
          <div className="truncate text-[12.5px] text-foreground/80">
            {fontSummary?.sampleText || 'The quick brown fox · 0123456789'}
          </div>
          <div className="flex items-center justify-between text-[11px] text-muted-foreground">
            <span className="max-w-[140px] truncate font-medium text-foreground/80">
              {fontSummary?.family || artifact.title}
            </span>
            <span className="tabular-nums">
              {t('home.coverFontMeta', {
                styles: fontSummary?.styles.length ?? 0,
                glyphs: fontSummary?.glyphCount ?? 0,
              })}
            </span>
          </div>
        </div>
      </div>
    );
  }

  if (kind === 'palette') {
    const palSummary = summary?.kind === 'palette' ? summary : null;
    const colors =
      palSummary && palSummary.primaryColors.length > 0
        ? palSummary.primaryColors.slice(0, 6)
        : ['#14161b', '#49505e', '#8e95a3', '#d0d4dc', '#eceef2'];
    const isEmpty = !palSummary || palSummary.primaryColors.length === 0;
    return (
      <div className="flex h-full w-full flex-col justify-between bg-white p-3.5">
        <div
          className={`flex flex-1 overflow-hidden rounded-lg border border-black/[0.08] shadow-2xs ${
            isEmpty ? 'opacity-45' : ''
          }`}
        >
          {colors.map((hex, idx) => (
            <div
              key={`${hex}-${idx}`}
              className="flex flex-1 items-end p-1.5"
              style={{ backgroundColor: hex }}
            >
              <span className="hidden truncate rounded bg-black/35 px-1 py-0.25 font-mono text-[9px] text-white backdrop-blur-2xs sm:inline-block">
                {hex}
              </span>
            </div>
          ))}
        </div>
        <div className="mt-2.5 flex items-center justify-between text-[11px] text-muted-foreground">
          <span className="font-medium text-foreground/80">
            {palSummary?.hasDarkTheme ? t('home.coverPaletteDark') : t('home.coverPaletteLight')}
          </span>
          <span className="tabular-nums">
            {t('home.coverPaletteTokens', { count: palSummary?.tokenCount ?? 0 })}
          </span>
        </div>
      </div>
    );
  }

  if (kind === 'motion') {
    const motionSummary = summary?.kind === 'motion' ? summary : null;
    const width = motionSummary?.width ?? 1920;
    const height = motionSummary?.height ?? 1080;
    const fps = motionSummary?.fps ?? 30;
    const durationSec = motionSummary?.durationSec ?? 0;
    const sceneCount = motionSummary?.sceneCount ?? 1;
    return (
      <div className="flex h-full w-full flex-col justify-between bg-gradient-to-br from-[#161524] via-[#1d1c2f] to-[#272443] p-3.5 text-white">
        <div className="flex items-center justify-between text-[10px] font-mono text-white/75">
          <span className="rounded bg-white/10 px-1.5 py-0.5">
            {width}×{height} · {fps}fps
          </span>
          <span>{durationSec}s</span>
        </div>
        <div className="flex flex-1 items-center justify-center">
          <div className="flex h-11 w-11 items-center justify-center rounded-full border border-white/20 bg-white/10">
            <Icon icon="lucide:film" className="h-5 w-5 text-violet-200" />
          </div>
        </div>
        <div className="flex items-center justify-between text-[11px] text-white/75">
          <span className="font-mono text-[10.5px]">rev {motionSummary?.revision ?? 0}</span>
          <span className="tabular-nums">
            {sceneCount} scene{sceneCount === 1 ? '' : 's'}
          </span>
        </div>
      </div>
    );
  }

  const logoSummary = summary?.kind === 'logo' ? summary : null;
  const primaryUri = svgToSafeDataUri(logoSummary?.primarySvg);
  return (
    <div className="flex h-full w-full flex-col justify-between bg-gradient-to-b from-white to-[#f7f9fa] p-3.5">
      <div className="relative flex flex-1 items-center justify-center rounded-lg border border-dashed border-emerald-600/25 bg-white/85 p-3">
        {primaryUri ? (
          <img
            src={primaryUri}
            alt=""
            draggable={false}
            className="max-h-20 max-w-[78%] object-contain select-none"
          />
        ) : (
          <div className="flex items-center gap-2 text-muted-foreground/70">
            <Icon icon="lucide:circle-dot" className="h-6 w-6 text-emerald-600/75" />
            <span className="text-[12px] font-semibold tracking-tight text-foreground/70">
              {artifact.title}
            </span>
          </div>
        )}
      </div>
      <div className="mt-2.5 flex items-center justify-between text-[11px] text-muted-foreground">
        <span className="font-mono text-[10.5px] text-foreground/75">
          rev {logoSummary?.revision ?? 0}
        </span>
        <span className="tabular-nums">
          {t('home.coverLogoMeta', {
            lockups: logoSummary?.lockups.length ?? 0,
            colorways: logoSummary?.colorways.length ?? 0,
          })}
        </span>
      </div>
    </div>
  );
};

export interface ArtifactCoverCardProps {
  variant: 'grid' | 'list';
  showProjectName?: boolean;
  project: ProjectManifest;
  artifact: PolymorphicArtifactMeta;
  projects: ProjectManifest[];
  daemonBaseUrl?: string;
  daemonSessionToken?: string;
  fontFaceCss: string;
  agentActivity?: AgentActivityState | null;
  busyAction: boolean;
  trustedWorkspaces?: string[];
  deniedWorkspaces?: string[];
  onOpen: () => void;
  onTogglePin: () => Promise<void>;
  onToggleLock: () => Promise<void>;
  onToggleArchive: () => Promise<void>;
  onOpenRename: () => void;
  onDuplicate: () => Promise<void>;
  onCopyId: () => Promise<void>;
  onUpdateProjectWorkspaces: (nextPaths: string[], action: 'add' | 'remove') => Promise<void>;
  onToggleWorkspaceTrust?: (workspacePath: string, trusted: boolean) => Promise<void>;
  onMoveToProject: (targetProjectId: string) => Promise<void>;
  onOpenDelete: () => void;
}

export const ArtifactCoverCard: React.FC<ArtifactCoverCardProps> = ({
  variant,
  showProjectName = true,
  project,
  artifact,
  projects,
  daemonBaseUrl,
  daemonSessionToken,
  fontFaceCss,
  agentActivity,
  busyAction,
  trustedWorkspaces,
  deniedWorkspaces,
  onOpen,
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
  const kind = normalizeArtifactKind(artifact.kind);
  const visual = ARTIFACT_KIND_VISUALS[kind];
  const isArchived = Boolean(artifact.archived);
  const isCardAgentWorking = Boolean(
    !isArchived &&
      agentActivity &&
      (agentActivity.phase === 'working' || agentActivity.phase === 'applying') &&
      agentActivity.projectId === project.id &&
      (!agentActivity.artifactId || agentActivity.artifactId === artifact.id),
  );

  const renderPreview = (compact: boolean) => {
    if (isArchived) return <ArchivedArtifactPreview artifact={artifact} compact={compact} />;
    if (isCustomWorkbenchKind(kind)) {
      return <NativeSummaryCover kind={kind} artifact={artifact} compact={compact} />;
    }
    return (
      <HtmlCanvasThumbnail
        projectId={project.id}
        artifact={artifact}
        daemonBaseUrl={daemonBaseUrl}
        daemonSessionToken={daemonSessionToken}
        fontFaceCss={fontFaceCss}
        compact={compact}
      />
    );
  };

  if (variant === 'list') {
    return (
      <div
        onClick={onOpen}
        className={`group grid h-[64px] cursor-pointer grid-cols-[2.2fr_1.1fr_0.9fr_0.7fr_104px] items-center rounded-[10px] border-b border-black/[0.055] px-3 transition-colors last:border-b-0 hover:bg-surface-elevated ${
          isArchived ? 'opacity-85' : ''
        }`}
      >
        <div className="flex min-w-0 items-center gap-3.5 pr-3">
          <div className="h-10 w-16 shrink-0 overflow-hidden rounded-[8px] border border-border bg-surface-elevated">
            {renderPreview(true)}
          </div>
          <span
            className={`truncate text-[14px] font-semibold tracking-[-0.02em] ${
              isArchived ? 'text-muted-foreground' : 'text-foreground'
            }`}
          >
            {artifact.title}
          </span>
          {artifact.locked ? (
            <span title={t('common.locked')}>
              <Icon icon="lucide:lock" className="h-3.5 w-3.5 shrink-0 text-amber-600" />
            </span>
          ) : null}
          {artifact.pinned ? (
            <Icon icon="lucide:pin" className="h-3.5 w-3.5 shrink-0 text-accent" />
          ) : null}
        </div>

        <span className="truncate text-[13px] text-muted-foreground">{project.name}</span>

        <div>
          <span
            className={`inline-flex items-center gap-1 rounded-[6px] border px-2 py-0.5 text-[11px] font-medium ${visual.badgeClass}`}
          >
            <Icon icon={visual.icon} className="h-3 w-3" />
            <span>{t(visual.labelKey)}</span>
          </span>
        </div>

        <span className="text-[13px] tabular-nums text-muted-foreground">
          {formatRelativeTime(artifact.updatedAt, t)}
        </span>

        <div className="flex items-center justify-end gap-1.5">
          <span className="text-[12.5px] font-medium text-accent opacity-0 transition-opacity group-hover:opacity-100">
            {isArchived ? t('home.restoreArrow') : t('home.openArrow')}
          </span>
          <ArtifactActionMenu
            variant="row"
            project={project}
            artifact={artifact as ArtifactMeta}
            projects={projects}
            busy={busyAction}
            onTogglePin={onTogglePin}
            onToggleLock={onToggleLock}
            onToggleArchive={onToggleArchive}
            onOpenRename={onOpenRename}
            onDuplicate={onDuplicate}
            onCopyId={onCopyId}
            onUpdateProjectWorkspaces={onUpdateProjectWorkspaces}
            trustedWorkspaces={trustedWorkspaces}
            deniedWorkspaces={deniedWorkspaces}
            onToggleWorkspaceTrust={onToggleWorkspaceTrust}
            onMoveToProject={onMoveToProject}
            onOpenDelete={onOpenDelete}
          />
        </div>
      </div>
    );
  }

  return (
    <div
      onClick={onOpen}
      className={`group cursor-pointer rounded-[14px] border p-3 shadow-[0_1px_2px_rgba(17,19,24,0.025),0_6px_18px_rgba(17,19,24,0.04)] transition-all duration-150 hover:-translate-y-0.5 hover:border-border-strong hover:shadow-[0_12px_26px_rgba(17,19,24,0.075)] ${
        isArchived
          ? 'border-dashed border-border-strong/80 bg-surface-elevated/60'
          : isCardAgentWorking
            ? 'border-accent/55 bg-surface ring-2 ring-accent/15'
            : 'border-border bg-surface'
      }`}
    >
      <div
        className="relative aspect-[16/10] overflow-hidden rounded-[9px] border border-black/[0.06] bg-surface-elevated"
        style={{
          backgroundImage: 'radial-gradient(rgba(17, 19, 24, 0.09) 1px, transparent 1px)',
          backgroundSize: '14px 14px',
        }}
      >
        {renderPreview(false)}
        {isCardAgentWorking ? (
          <div className="ae-glass pointer-events-none absolute top-2.5 left-2.5 z-10 inline-flex items-center gap-1.5 rounded-full border border-accent/35 px-2.5 py-1 text-[11px] font-medium text-foreground shadow-sm">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />
            <span>{t('agent.homeWorkingBadge')}</span>
          </div>
        ) : null}
        <div className="absolute top-2.5 right-2.5 z-10">
          <ArtifactActionMenu
            variant="card"
            project={project}
            artifact={artifact as ArtifactMeta}
            projects={projects}
            busy={busyAction}
            onTogglePin={onTogglePin}
            onToggleLock={onToggleLock}
            onToggleArchive={onToggleArchive}
            onOpenRename={onOpenRename}
            onDuplicate={onDuplicate}
            onCopyId={onCopyId}
            onUpdateProjectWorkspaces={onUpdateProjectWorkspaces}
            trustedWorkspaces={trustedWorkspaces}
            deniedWorkspaces={deniedWorkspaces}
            onToggleWorkspaceTrust={onToggleWorkspaceTrust}
            onMoveToProject={onMoveToProject}
            onOpenDelete={onOpenDelete}
          />
        </div>
      </div>

      <div className="flex items-end justify-between gap-2 px-1 pt-3 pb-0.5">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span
              className={`truncate text-[14.5px] font-semibold tracking-[-0.02em] ${
                isArchived ? 'text-muted-foreground' : 'text-foreground'
              }`}
            >
              {artifact.title}
            </span>
            {artifact.locked ? (
              <span title={t('common.locked')}>
                <Icon icon="lucide:lock" className="h-3.5 w-3.5 shrink-0 text-amber-600" />
              </span>
            ) : null}
            {artifact.pinned ? (
              <Icon icon="lucide:pin" className="h-3.5 w-3.5 shrink-0 text-accent" />
            ) : null}
          </div>
          <div className="mt-0.5 flex items-center gap-1.5 text-[12.5px] text-muted-foreground">
            {showProjectName ? (
              <>
                <span className="truncate">{project.name}</span>
                <span>·</span>
              </>
            ) : null}
            <span className="shrink-0">{formatRelativeTime(artifact.updatedAt, t)}</span>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {isArchived ? (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-[6px] border border-border-strong bg-surface px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
              <Icon icon="lucide:archive" className="h-3 w-3" />
              <span>{t('common.archived')}</span>
            </span>
          ) : null}
          {kind !== 'design' ? (
            <span
              className={`inline-flex shrink-0 items-center gap-1 rounded-[6px] border px-2 py-0.5 text-[11px] font-medium ${visual.badgeClass}`}
            >
              <Icon icon={visual.icon} className="h-3 w-3" />
              <span>{t(visual.labelKey)}</span>
            </span>
          ) : null}
        </div>
      </div>
    </div>
  );
};
