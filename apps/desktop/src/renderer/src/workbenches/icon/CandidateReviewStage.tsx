import { isIconLocked } from '@antielement/shared';
import React, { useMemo, useState } from 'react';
import { Icon } from '@iconify/react';
import { Button } from '../../components/ui/button';
import { useWorkbenchText } from '../workbenchMessages';
import {
  CANDIDATE_COMPARE_SIZES,
  type IconSurfaceMode,
  type NormalizedIconCandidate,
  type NormalizedIconEntry,
  type NormalizedIconVersion,
} from './iconHelpers';

interface CandidateReviewStageProps {
  candidates: NormalizedIconCandidate[];
  iconsByName: Map<string, NormalizedIconEntry>;
  lockedItems: Set<string>;
  locked: boolean;
  busy: boolean;
  primaryColor: string;
  accentColor: string;
  surfaceMode: IconSurfaceMode;
  onApproveChanges: (changes: Array<{ name: string; versionId: string }>) => Promise<void>;
  onRollbackIcon: (name: string, previousVersionId: string) => Promise<void>;
}

export const IconPreviewGraphic: React.FC<{
  svg: string;
  isRasterDataUri?: boolean;
  size: number;
  primaryColor: string;
  accentColor: string;
  showKeylineGrid?: boolean;
}> = ({
  svg,
  isRasterDataUri = false,
  size,
  primaryColor,
  accentColor,
  showKeylineGrid = false,
}) => {
  const styleVars = useMemo(
    () =>
      ({
        width: `${size}px`,
        height: `${size}px`,
        color: primaryColor,
        '--icon-accent': accentColor,
      }) as React.CSSProperties,
    [size, primaryColor, accentColor],
  );

  return (
    <div
      className="relative inline-flex shrink-0 items-center justify-center"
      style={{ width: `${size}px`, height: `${size}px` }}
    >
      {showKeylineGrid ? (
        <svg
          viewBox="0 0 24 24"
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full text-accent/35"
        >
          <rect x="0.25" y="0.25" width="23.5" height="23.5" fill="none" stroke="currentColor" strokeWidth="0.35" />
          <rect x="3" y="3" width="18" height="18" rx="1.5" fill="none" stroke="currentColor" strokeWidth="0.35" />
          <rect x="4" y="2" width="16" height="20" rx="1.5" fill="none" stroke="currentColor" strokeWidth="0.3" strokeDasharray="1 1" />
          <rect x="2" y="4" width="20" height="16" rx="1.5" fill="none" stroke="currentColor" strokeWidth="0.3" strokeDasharray="1 1" />
          <circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" strokeWidth="0.35" />
          <line x1="0" y1="12" x2="24" y2="12" stroke="currentColor" strokeWidth="0.25" />
          <line x1="12" y1="0" x2="12" y2="24" stroke="currentColor" strokeWidth="0.25" />
          <line x1="0" y1="0" x2="24" y2="24" stroke="currentColor" strokeWidth="0.2" />
          <line x1="24" y1="0" x2="0" y2="24" stroke="currentColor" strokeWidth="0.2" />
        </svg>
      ) : null}
      {isRasterDataUri ? (
        <img
          src={svg}
          alt=""
          className="h-full w-full object-contain"
          draggable={false}
        />
      ) : (
        <span
          style={styleVars}
          className="inline-flex items-center justify-center [&>svg]:h-full [&>svg]:w-full"
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      )}
    </div>
  );
};

export function getIconSurfaceClass(mode: IconSurfaceMode): string {
  if (mode === 'dark') {
    return 'bg-[#12141a] text-[#f3f5f8] border-white/10';
  }
  if (mode === 'checkerboard') {
    return 'bg-[linear-gradient(45deg,rgba(128,128,128,0.12)_25%,transparent_25%,transparent_75%,rgba(128,128,128,0.12)_75%),linear-gradient(45deg,rgba(128,128,128,0.12)_25%,transparent_25%,transparent_75%,rgba(128,128,128,0.12)_75%)] bg-[length:12px_12px] [background-position:0_0,6px_6px] border-border';
  }
  return 'bg-white text-[#111318] border-black/[0.07]';
}

const MultiScaleOptionCard: React.FC<{
  title: string;
  version: NormalizedIconVersion | null;
  emptyLabel: string;
  selected?: boolean;
  selectable?: boolean;
  surfaceMode: IconSurfaceMode;
  primaryColor: string;
  accentColor: string;
  onSelect?: () => void;
}> = ({
  title,
  version,
  emptyLabel,
  selected = false,
  selectable = false,
  surfaceMode,
  primaryColor,
  accentColor,
  onSelect,
}) => {
  const surfaceClass = getIconSurfaceClass(surfaceMode);
  const effectiveColor =
    surfaceMode === 'dark' && primaryColor.toLowerCase() === '#111318'
      ? '#f3f5f8'
      : primaryColor;

  return (
    <div
      onClick={selectable && version ? onSelect : undefined}
      role={selectable && version ? 'button' : undefined}
      tabIndex={selectable && version ? 0 : undefined}
      onKeyDown={(e) => {
        if (selectable && version && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          onSelect?.();
        }
      }}
      className={`flex flex-col rounded-xl border p-2.5 transition-colors ${
        selectable && version ? 'cursor-pointer' : ''
      } ${
        selected
          ? 'border-accent bg-accent-soft/65 shadow-[0_0_0_1px_var(--ae-accent)]'
          : 'border-border bg-surface hover:border-border-strong'
      }`}
    >
      <div className="mb-2 flex items-center justify-between gap-1.5">
        <span className="truncate text-[11.5px] font-medium text-muted-foreground">
          {title}
        </span>
        {selected ? (
          <Icon icon="heroicons:check-circle-solid" className="h-4 w-4 shrink-0 text-accent" />
        ) : null}
      </div>

      {version && version.svg ? (
        <div
          className={`flex min-h-[68px] items-end justify-around gap-2 rounded-lg border px-2.5 py-2 ${surfaceClass}`}
        >
          {CANDIDATE_COMPARE_SIZES.map((px) => (
            <div key={px} className="flex flex-col items-center gap-1">
              <IconPreviewGraphic
                svg={version.svg}
                isRasterDataUri={version.isRasterDataUri}
                size={px}
                primaryColor={effectiveColor}
                accentColor={accentColor}
              />
              <span className="font-mono text-[9.5px] opacity-55">{px}</span>
            </div>
          ))}
        </div>
      ) : (
        <div className="flex min-h-[68px] items-center justify-center rounded-lg border border-dashed border-border text-[11.5px] text-subtle-foreground">
          {emptyLabel}
        </div>
      )}
    </div>
  );
};

export const CandidateReviewStage: React.FC<CandidateReviewStageProps> = ({
  candidates,
  iconsByName,
  lockedItems,
  locked,
  busy,
  primaryColor,
  accentColor,
  surfaceMode,
  onApproveChanges,
  onRollbackIcon,
}) => {
  const { wt } = useWorkbenchText();
  const [collapsed, setCollapsed] = useState(false);
  const [selectedVariantByIcon, setSelectedVariantByIcon] = useState<Record<string, 'primary' | 'heavier'>>({});

  if (candidates.length === 0) {
    return null;
  }

  const resolveChosenVersion = (cand: NormalizedIconCandidate): NormalizedIconVersion => {
    const choice = selectedVariantByIcon[cand.name] ?? 'primary';
    if (choice === 'heavier' && cand.heavierOption) {
      return cand.heavierOption;
    }
    return cand.primaryOption;
  };

  const approvableCandidates = candidates.filter((c) => !isIconLocked(c.name, lockedItems));

  return (
    <section className="mb-4 overflow-hidden rounded-2xl border border-accent/35 bg-surface shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-accent-soft/45 px-4 py-2.5">
        <div className="flex items-center gap-2.5">
          <span className="inline-flex h-6 w-6 items-center justify-center rounded-lg bg-accent text-accent-foreground">
            <Icon icon="lucide:sparkles" className="h-3.5 w-3.5" />
          </span>
          <div>
            <div className="text-[13px] font-semibold text-foreground">
              {wt('wb.icon.candidatesTitle', { count: candidates.length })}
            </div>
            <div className="text-[11.5px] text-muted-foreground">
              {wt('wb.icon.candidatesDesc')}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="primary"
            size="xs"
            disabled={locked || busy || approvableCandidates.length === 0}
            onClick={() => {
              const changes = approvableCandidates.map((cand) => ({
                name: cand.name,
                versionId: resolveChosenVersion(cand).versionId,
              }));
              void onApproveChanges(changes);
            }}
          >
            <Icon icon="heroicons:check" className="h-3.5 w-3.5" />
            {wt('wb.icon.approveAll')}
          </Button>
          <Button
            variant="ghost"
            size="xs"
            onClick={() => setCollapsed((prev) => !prev)}
          >
            <Icon
              icon={collapsed ? 'heroicons:chevron-down' : 'heroicons:chevron-up'}
              className="h-4 w-4"
            />
          </Button>
        </div>
      </div>

      {!collapsed ? (
        <div className="divide-y divide-border">
          {candidates.map((cand) => {
            const isItemLocked = isIconLocked(cand.name, lockedItems);
            const activeChoice =
              selectedVariantByIcon[cand.name] === 'heavier' && cand.heavierOption
                ? 'heavier'
                : 'primary';
            const chosenVersion = resolveChosenVersion(cand);
            const existingEntry = iconsByName.get(cand.name);
            const previousVersionId = existingEntry?.previousVersionId ?? null;

            return (
              <div key={cand.name} className="p-3.5">
                <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[12.5px] font-semibold text-foreground">
                      {cand.name}
                    </span>
                    <span className="rounded-md bg-surface-elevated px-1.5 py-0.5 text-[10.5px] font-medium uppercase text-muted-foreground">
                      {cand.style}
                    </span>
                    {isItemLocked ? (
                      <span className="inline-flex items-center gap-1 rounded-md bg-accent-soft px-1.5 py-0.5 text-[10.5px] font-medium text-accent">
                        <Icon icon="lucide:lock" className="h-3 w-3" />
                        {wt('wb.common.lockedBadge')}
                      </span>
                    ) : null}
                  </div>

                  <div className="flex items-center gap-1.5">
                    {previousVersionId ? (
                      <Button
                        variant="outline"
                        size="xs"
                        disabled={locked || busy || isItemLocked}
                        onClick={() => void onRollbackIcon(cand.name, previousVersionId)}
                      >
                        <Icon icon="heroicons:arrow-uturn-left" className="h-3.5 w-3.5" />
                        {wt('wb.icon.rollback')}
                      </Button>
                    ) : null}
                    <Button
                      variant="primary"
                      size="xs"
                      disabled={locked || busy || isItemLocked}
                      onClick={() =>
                        void onApproveChanges([
                          { name: cand.name, versionId: chosenVersion.versionId },
                        ])
                      }
                    >
                      <Icon icon="heroicons:check" className="h-3.5 w-3.5" />
                      {wt('wb.icon.approveOne')}
                    </Button>
                  </div>
                </div>

                <div
                  className={`grid gap-2.5 ${
                    cand.heavierOption ? 'grid-cols-1 md:grid-cols-3' : 'grid-cols-1 md:grid-cols-2'
                  }`}
                >
                  <MultiScaleOptionCard
                    title={wt('wb.icon.colCurrent')}
                    version={cand.currentVersion}
                    emptyLabel={wt('wb.icon.noneBaseline')}
                    surfaceMode={surfaceMode}
                    primaryColor={primaryColor}
                    accentColor={accentColor}
                  />
                  <MultiScaleOptionCard
                    title={wt('wb.icon.colCandidate')}
                    version={cand.primaryOption}
                    emptyLabel="—"
                    selectable
                    selected={activeChoice === 'primary'}
                    surfaceMode={surfaceMode}
                    primaryColor={primaryColor}
                    accentColor={accentColor}
                    onSelect={() =>
                      setSelectedVariantByIcon((prev) => ({ ...prev, [cand.name]: 'primary' }))
                    }
                  />
                  {cand.heavierOption ? (
                    <MultiScaleOptionCard
                      title={wt('wb.icon.colHeavier', {
                        width: (cand.heavierOption.addedWidth ?? 0.35).toFixed(2),
                      })}
                      version={cand.heavierOption}
                      emptyLabel="—"
                      selectable
                      selected={activeChoice === 'heavier'}
                      surfaceMode={surfaceMode}
                      primaryColor={primaryColor}
                      accentColor={accentColor}
                      onSelect={() =>
                        setSelectedVariantByIcon((prev) => ({ ...prev, [cand.name]: 'heavier' }))
                      }
                    />
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      ) : null}
    </section>
  );
};
