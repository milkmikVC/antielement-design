import React, { useMemo, useState } from 'react';
import { Icon } from '@iconify/react';
import type { ProjectManifest } from '@antielement/shared';
import { Button } from '../components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '../components/ui/popover';
import { useI18n } from '../i18n';
import { ARTIFACT_KIND_VISUALS } from '../workbenches/registry';
import {
  ALLOWED_REF_LIMITS,
  EXTENDED_ARTIFACT_KINDS,
  normalizeArtifactKind,
  type ArtifactRef,
  type ExtendedArtifactKind,
  type OutdatedArtifactRef,
  type PolymorphicArtifactMeta,
} from '../workbenches/types';

export interface LinkedArtifactsPopoverProps {
  project: ProjectManifest;
  artifact: PolymorphicArtifactMeta;
  outdatedRefs?: OutdatedArtifactRef[];
  locked: boolean;
  busy?: boolean;
  syncing?: boolean;
  onUpdateRefs: (nextRefs: ArtifactRef[]) => Promise<void>;
  onSyncRef?: (outdated: OutdatedArtifactRef) => Promise<void>;
  onSyncAllRefs?: (outdatedList: OutdatedArtifactRef[]) => Promise<void>;
  onOpenArtifactTab: (projectId: string, artifactId: string) => void;
}

export function normalizeEffectiveArtifactRefs(
  artifact: PolymorphicArtifactMeta,
): ArtifactRef[] {
  const explicit = Array.isArray(artifact.refs) ? [...artifact.refs] : [];
  if (
    artifact.designSystemId &&
    !explicit.some((r) => r.kind === 'design-system')
  ) {
    explicit.unshift({
      artifactId: artifact.designSystemId,
      kind: 'design-system',
      alias: artifact.designSystemId,
    });
  }
  return explicit;
}

export function generateUniqueRefAlias(
  targetId: string,
  existingRefs: ArtifactRef[],
): string {
  const cleanBase =
    targetId
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'asset';
  const taken = new Set(existingRefs.map((r) => r.alias.toLowerCase()));
  if (!taken.has(cleanBase)) {
    return cleanBase;
  }
  let suffix = 2;
  while (taken.has(`${cleanBase}-${suffix}`)) {
    suffix += 1;
  }
  return `${cleanBase}-${suffix}`;
}

export function toggleArtifactReference(
  currentRefs: ArtifactRef[],
  sourceKind: ExtendedArtifactKind,
  target: PolymorphicArtifactMeta,
): ArtifactRef[] {
  const targetKind = normalizeArtifactKind(target.kind);
  const maxAllowed = ALLOWED_REF_LIMITS[sourceKind][targetKind] ?? 0;
  if (maxAllowed <= 0) {
    return currentRefs;
  }

  const alreadyBound = currentRefs.some((r) => r.artifactId === target.id);
  if (alreadyBound) {
    return currentRefs.filter((r) => r.artifactId !== target.id);
  }

  const baseRefs =
    maxAllowed === 1
      ? currentRefs.filter((r) => r.kind !== targetKind)
      : [...currentRefs];

  const revision =
    target.summary && 'revision' in target.summary ? target.summary.revision : undefined;

  const nextRef: ArtifactRef = {
    artifactId: target.id,
    kind: targetKind,
    alias: generateUniqueRefAlias(target.id, baseRefs),
    ...(typeof revision === 'number' ? { lastSyncedRevision: revision } : {}),
  };

  return [...baseRefs, nextRef];
}

export const LinkedArtifactsPopover: React.FC<LinkedArtifactsPopoverProps> = ({
  project,
  artifact,
  outdatedRefs = [],
  locked,
  busy = false,
  syncing = false,
  onUpdateRefs,
  onSyncRef,
  onSyncAllRefs,
  onOpenArtifactTab,
}) => {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  const sourceKind = normalizeArtifactKind(artifact.kind);
  const allowedLimits = ALLOWED_REF_LIMITS[sourceKind];
  const allowedTargetKinds = useMemo(
    () =>
      EXTENDED_ARTIFACT_KINDS.filter((kind) => (allowedLimits[kind] ?? 0) > 0),
    [allowedLimits],
  );

  const currentRefs = useMemo(() => normalizeEffectiveArtifactRefs(artifact), [artifact]);

  const projectArtifacts = useMemo(
    () => (project.artifacts as PolymorphicArtifactMeta[]).filter((a) => !a.archived),
    [project.artifacts],
  );

  const artifactById = useMemo(
    () => new Map<string, PolymorphicArtifactMeta>(projectArtifacts.map((a) => [a.id, a])),
    [projectArtifacts],
  );

  const inboundReferencingArtifacts = useMemo(() => {
    return projectArtifacts.filter((candidate) => {
      if (candidate.id === artifact.id) return false;
      const refs = normalizeEffectiveArtifactRefs(candidate);
      return refs.some((r) => r.artifactId === artifact.id);
    });
  }, [projectArtifacts, artifact.id]);

  const availableByKind = useMemo(() => {
    return allowedTargetKinds
      .map((kind) => ({
        kind,
        limit: allowedLimits[kind] ?? 0,
        items: projectArtifacts.filter(
          (candidate) =>
            candidate.id !== artifact.id && normalizeArtifactKind(candidate.kind) === kind,
        ),
      }))
      .filter((group) => group.items.length > 0);
  }, [allowedTargetKinds, allowedLimits, projectArtifacts, artifact.id]);

  const outdatedById = useMemo(
    () => new Map<string, OutdatedArtifactRef>(outdatedRefs.map((o) => [o.artifactId, o])),
    [outdatedRefs],
  );

  const handleToggleTarget = async (target: PolymorphicArtifactMeta) => {
    if (locked || busy || saving || syncing) {
      return;
    }
    const nextRefs = toggleArtifactReference(currentRefs, sourceKind, target);
    setSaving(true);
    try {
      await onUpdateRefs(nextRefs);
    } finally {
      setSaving(false);
    }
  };

  const handleUnlinkRef = async (targetArtifactId: string) => {
    if (locked || busy || saving || syncing) {
      return;
    }
    const nextRefs = currentRefs.filter((r) => r.artifactId !== targetArtifactId);
    setSaving(true);
    try {
      await onUpdateRefs(nextRefs);
    } finally {
      setSaving(false);
    }
  };

  const hasOutdated = outdatedRefs.length > 0;
  const totalBadgeCount = currentRefs.length || inboundReferencingArtifacts.length;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t('refs.buttonAria')}
          className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[10px] border px-2.5 text-[12.5px] font-medium transition-colors ${
            hasOutdated
              ? 'border-amber-500/40 bg-amber-500/[0.09] text-amber-800 hover:bg-amber-500/[0.14]'
              : currentRefs.length > 0
                ? 'border-border-strong bg-surface text-foreground shadow-2xs hover:bg-surface-elevated'
                : 'border-border bg-surface/70 text-muted-foreground hover:border-border-strong hover:bg-surface hover:text-foreground'
          }`}
        >
          <Icon
            icon={hasOutdated ? 'heroicons:arrow-path' : 'lucide:link-2'}
            className={`h-3.5 w-3.5 shrink-0 ${hasOutdated ? 'text-amber-600' : ''}`}
          />
          <span>{t('refs.buttonLabel')}</span>
          {totalBadgeCount > 0 ? (
            <span
              className={`rounded-full px-1.5 py-0.25 text-[10.5px] font-semibold tabular-nums ${
                hasOutdated
                  ? 'bg-amber-500/20 text-amber-900'
                  : 'bg-black/[0.06] text-foreground/80'
              }`}
            >
              {currentRefs.length > 0 ? currentRefs.length : inboundReferencingArtifacts.length}
            </span>
          ) : null}
        </button>
      </PopoverTrigger>

      <PopoverContent align="start" className="w-[356px] space-y-3 rounded-2xl p-3.5">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="text-[13.5px] font-semibold text-foreground">
              {t('refs.popoverTitle')}
            </div>
            <div className="mt-0.5 text-[11.5px] text-muted-foreground">
              {t('refs.popoverSubtitle')}
            </div>
          </div>
          {locked ? (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-amber-500/12 px-2 py-0.5 text-[10.5px] font-medium text-amber-700">
              <Icon icon="lucide:lock" className="h-3 w-3" />
              <span>{t('common.locked')}</span>
            </span>
          ) : null}
        </div>

        {/* Upstream Outdated Icon / Logo Sync Banner */}
        {hasOutdated ? (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-500/35 bg-amber-500/[0.08] px-3 py-2">
            <div className="flex min-w-0 items-center gap-2 text-[12px] font-medium text-amber-900">
              <Icon icon="heroicons:arrow-path" className="h-4 w-4 shrink-0 text-amber-600" />
              <span className="truncate">
                {t('refs.outdatedBanner', { count: outdatedRefs.length })}
              </span>
            </div>
            {onSyncAllRefs && !locked ? (
              <Button
                variant="primary"
                size="xs"
                disabled={syncing || saving || busy}
                onClick={() => void onSyncAllRefs(outdatedRefs)}
                className="h-6.5 shrink-0 bg-[#14161b] px-2.5 text-[11px] text-white hover:bg-[#232730]"
              >
                {syncing ? t('refs.syncing') : t('refs.syncAll')}
              </Button>
            ) : null}
          </div>
        ) : null}

        {allowedTargetKinds.length === 0 ? (
          <div className="rounded-xl border border-border bg-surface-elevated px-3 py-2.5 text-[12px] text-muted-foreground">
            {t('refs.leafTierNotice', {
              kind: t(ARTIFACT_KIND_VISUALS[sourceKind].labelKey),
            })}
          </div>
        ) : (
          <>
            {/* Active Outbound Refs */}
            <div>
              <div className="mb-1.5 px-0.5 text-[10.5px] font-semibold uppercase tracking-wider text-subtle-foreground">
                {t('refs.currentSection', { count: currentRefs.length })}
              </div>
              {currentRefs.length === 0 ? (
                <div className="rounded-xl border border-dashed border-border-strong px-3 py-2.5 text-[12px] text-muted-foreground">
                  {t('refs.noActiveRefs')}
                </div>
              ) : (
                <div className="ae-scroll-y max-h-40 space-y-1">
                  {currentRefs.map((ref) => {
                    const target = artifactById.get(ref.artifactId);
                    const visual = ARTIFACT_KIND_VISUALS[normalizeArtifactKind(ref.kind)];
                    const outdated = outdatedById.get(ref.artifactId);
                    const displayTitle =
                      target?.title ?? t('refs.missingTarget', { id: ref.artifactId });

                    return (
                      <div
                        key={ref.artifactId}
                        className="flex items-center justify-between gap-1.5 rounded-xl border border-border bg-surface-elevated/75 px-2.5 py-1.5"
                      >
                        <button
                          type="button"
                          disabled={!target}
                          aria-label={t('refs.openLinkedAria', { title: displayTitle })}
                          onClick={() => {
                            if (target) {
                              setOpen(false);
                              onOpenArtifactTab(project.id, target.id);
                            }
                          }}
                          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left disabled:cursor-default"
                        >
                          <Icon
                            icon={visual.icon}
                            className={`h-3.5 w-3.5 shrink-0 ${visual.iconColorClass}`}
                          />
                          <span className="truncate text-[12.5px] font-medium text-foreground hover:underline">
                            {displayTitle}
                          </span>
                          <span className="shrink-0 rounded bg-black/[0.055] px-1.5 py-0.25 font-mono text-[10.5px] text-muted-foreground">
                            @{ref.alias}
                          </span>
                        </button>

                        <div className="flex shrink-0 items-center gap-1">
                          {outdated && onSyncRef && !locked ? (
                            <button
                              type="button"
                              disabled={syncing || saving || busy}
                              onClick={() => void onSyncRef(outdated)}
                              title={t('refs.updateBadge', { rev: outdated.currentRevision })}
                              className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/15 px-2 text-[11px] font-medium text-amber-900 transition-colors hover:bg-amber-500/25 disabled:opacity-45"
                            >
                              <Icon icon="heroicons:arrow-path" className="h-3 w-3" />
                              <span>{t('refs.syncNow')}</span>
                            </button>
                          ) : null}

                          {!locked ? (
                            <button
                              type="button"
                              disabled={saving || syncing || busy}
                              aria-label={t('refs.unlinkAria', { title: displayTitle })}
                              onClick={() => void handleUnlinkRef(ref.artifactId)}
                              className="inline-grid h-6 w-6 cursor-pointer place-items-center rounded-md text-muted-foreground transition-colors hover:bg-black/[0.07] hover:text-foreground disabled:opacity-45"
                            >
                              <Icon icon="heroicons:x-mark" className="h-3.5 w-3.5" />
                            </button>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Available Lower-Tier Artifacts in Project */}
            <div className="border-t border-border pt-2.5">
              <div className="mb-1.5 px-0.5 text-[10.5px] font-semibold uppercase tracking-wider text-subtle-foreground">
                {t('refs.availableSection', { project: project.name })}
              </div>
              {availableByKind.length === 0 ? (
                <div className="px-1 py-1.5 text-[12px] text-muted-foreground">
                  {t('refs.noAvailableTargets')}
                </div>
              ) : (
                <div className="ae-scroll-y max-h-48 space-y-2">
                  {availableByKind.map((group) => {
                    const visual = ARTIFACT_KIND_VISUALS[group.kind];
                    return (
                      <div key={group.kind} className="space-y-1">
                        <div className="flex items-center justify-between px-1 text-[11px] font-medium text-muted-foreground">
                          <span className="inline-flex items-center gap-1.5">
                            <Icon
                              icon={visual.icon}
                              className={`h-3 w-3 ${visual.iconColorClass}`}
                            />
                            <span>{t(visual.labelKey)}</span>
                          </span>
                          <span className="text-[10px] text-subtle-foreground">
                            {group.limit === 1
                              ? t('refs.singleSlotHint')
                              : t('refs.multiSlotHint')}
                          </span>
                        </div>
                        <div className="space-y-0.5">
                          {group.items.map((candidate) => {
                            const isBound = currentRefs.some(
                              (r) => r.artifactId === candidate.id,
                            );
                            return (
                              <button
                                key={candidate.id}
                                type="button"
                                disabled={locked || saving || syncing || busy}
                                onClick={() => void handleToggleTarget(candidate)}
                                className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] transition-colors disabled:cursor-default disabled:opacity-55 ${
                                  isBound
                                    ? 'bg-accent-soft font-medium text-accent'
                                    : 'text-foreground hover:bg-surface-hover'
                                }`}
                              >
                                <span className="truncate">{candidate.title}</span>
                                {isBound ? (
                                  <Icon
                                    icon="heroicons:check"
                                    className="h-3.5 w-3.5 shrink-0 text-accent"
                                  />
                                ) : (
                                  <Icon
                                    icon="heroicons:plus"
                                    className="h-3.5 w-3.5 shrink-0 text-subtle-foreground"
                                  />
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </>
        )}

        {/* Inbound Reverse-Reference Visibility */}
        {inboundReferencingArtifacts.length > 0 ? (
          <div className="border-t border-border pt-2.5">
            <div className="mb-1.5 px-0.5 text-[10.5px] font-semibold uppercase tracking-wider text-subtle-foreground">
              {t('refs.referencedBySection', { count: inboundReferencingArtifacts.length })}
            </div>
            <div className="ae-scroll-y max-h-28 space-y-0.5">
              {inboundReferencingArtifacts.map((consumer) => {
                const visual = ARTIFACT_KIND_VISUALS[normalizeArtifactKind(consumer.kind)];
                return (
                  <button
                    key={consumer.id}
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      onOpenArtifactTab(project.id, consumer.id);
                    }}
                    className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1 text-left text-[12px] text-muted-foreground transition-colors hover:bg-surface-hover hover:text-foreground"
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <Icon icon={visual.icon} className={`h-3.5 w-3.5 shrink-0 ${visual.iconColorClass}`} />
                      <span className="truncate">{consumer.title}</span>
                    </span>
                    <Icon icon="heroicons:chevron-right" className="h-3 w-3 shrink-0" />
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
};
