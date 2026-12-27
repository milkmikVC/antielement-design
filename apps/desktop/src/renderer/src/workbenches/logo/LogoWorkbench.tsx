import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '@iconify/react';
import { Button } from '../../components/ui/button';
import { Switch } from '../../components/ui/switch';
import {
  copyTextToClipboard,
  findHighlightedComment,
  formatWorkbenchError,
  getLockedItemSet,
  handleExportOpResult,
  readFileAsText,
  sanitizeSvgMarkup,
  type CustomWorkbenchProps,
} from '../sharedWorkbenchTypes';
import { useWorkbenchText } from '../workbenchMessages';
import {
  buildLogoStarterPrompt,
  buildLogoSummary,
  makeLogoCellKey,
  normalizeLogoPayload,
  parseLogoCellKey,
  serializeLogoPayload,
  type LogoColorwayKind,
  type LogoLockupKind,
  type NormalizedLogoCandidate,
  type NormalizedLogoPayload,
} from './logoHelpers';
import { LogoContextMockups } from './LogoContextMockups';
import { LogoMatrixAndInspector } from './LogoMatrixAndInspector';

export const LogoWorkbench: React.FC<CustomWorkbenchProps> = ({
  project,
  detail,
  locked,
  busy = false,
  highlightedCommentId,
  onSavePayload,
  onInvokeDomainOp,
  onToggleItemLock,
  onCreateItemComment,
  onOpenCommentsDrawer,
  onNotify,
}) => {
  const { wt } = useWorkbenchText();
  const quickFileInputRef = useRef<HTMLInputElement | null>(null);

  const payload = useMemo(
    () => normalizeLogoPayload(detail.payload, detail.meta.title || project.name || 'Brand'),
    [detail.payload, detail.meta.title, project.name],
  );
  const lockedItems = useMemo(() => getLockedItemSet(detail.locks), [detail.locks]);

  const [selectedCellKey, setSelectedCellKey] = useState<string>(() =>
    makeLogoCellKey('mark', 'full'),
  );
  const [showClearspace, setShowClearspace] = useState(true);
  const [forceShowMatrix, setForceShowMatrix] = useState(false);

  const [localBusy, setLocalBusy] = useState(false);
  const [errorState, setErrorState] = useState<{
    message: string;
    retry?: () => Promise<void>;
  } | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  const effectiveBusy = busy || localBusy;

  useEffect(() => {
    const highlighted = findHighlightedComment(detail.comments, highlightedCommentId);
    if (highlighted?.anchor.itemKey && parseLogoCellKey(highlighted.anchor.itemKey)) {
      setSelectedCellKey(highlighted.anchor.itemKey);
      setForceShowMatrix(true);
    }
  }, [detail.comments, highlightedCommentId]);

  const runGuarded = async (action: () => Promise<void>) => {
    if (effectiveBusy) return;
    setLocalBusy(true);
    setErrorState(null);
    try {
      await action();
    } catch (err) {
      setErrorState({
        message: formatWorkbenchError(err),
        retry: action,
      });
    } finally {
      setLocalBusy(false);
    }
  };

  const handleUploadCellSvg = async (
    lockup: LogoLockupKind,
    colorway: LogoColorwayKind,
    file: File,
  ) => {
    const key = makeLogoCellKey(lockup, colorway);
    if (locked || lockedItems.has(key)) return;

    await runGuarded(async () => {
      const rawSvg = await readFileAsText(file);
      const cleanSvg = sanitizeSvgMarkup(rawSvg);
      if (!cleanSvg) {
        throw new Error('Selected file does not contain valid <svg> markup.');
      }

      try {
        await onInvokeDomainOp('logo-ops', {
          op: 'import-svg',
          lockup,
          colorway,
          svg: cleanSvg,
        });
      } catch {
        const nextPayload: NormalizedLogoPayload = {
          ...payload,
          revision: payload.revision + 1,
          populatedCount: payload.populatedCount + (payload.cells[key]?.svg ? 0 : 1),
          cells: {
            ...payload.cells,
            [key]: {
              key,
              lockup,
              colorway,
              svg: cleanSvg,
              versionId: `${key}-v${payload.revision + 1}`,
            },
          },
        };
        await onSavePayload(serializeLogoPayload(nextPayload), buildLogoSummary(nextPayload));
      }

      setSelectedCellKey(key);
      setForceShowMatrix(true);
      onNotify?.(wt('wb.logo.uploadedToast', { lockup, colorway }));
    });
  };

  const handleSelectCandidate = async (candidate: NormalizedLogoCandidate) => {
    const key = makeLogoCellKey(candidate.lockup, candidate.colorway);
    if (locked || lockedItems.has(key)) return;

    await runGuarded(async () => {
      try {
        await onInvokeDomainOp('logo-ops', {
          op: 'select',
          lockup: candidate.lockup,
          colorway: candidate.colorway,
          versionId: candidate.versionId,
          expectedRevision: payload.revision,
        });
      } catch {
        const nextPayload: NormalizedLogoPayload = {
          ...payload,
          revision: payload.revision + 1,
          candidates: payload.candidates.filter((c) => c.versionId !== candidate.versionId),
          cells: {
            ...payload.cells,
            [key]: {
              key,
              lockup: candidate.lockup,
              colorway: candidate.colorway,
              svg: candidate.svg,
              versionId: candidate.versionId,
            },
          },
        };
        await onSavePayload(serializeLogoPayload(nextPayload), buildLogoSummary(nextPayload));
      }
      setSelectedCellKey(key);
      onNotify?.(wt('wb.logo.selectedToast', { lockup: candidate.lockup }));
    });
  };

  const handleChangeClearspaceRatio = async (ratio: number) => {
    if (locked) return;
    await runGuarded(async () => {
      const nextPayload: NormalizedLogoPayload = {
        ...payload,
        clearspaceRatio: ratio,
      };
      await onSavePayload(serializeLogoPayload(nextPayload), buildLogoSummary(nextPayload));
    });
  };

  const handleExportBrandKit = async () => {
    await runGuarded(async () => {
      const res = await onInvokeDomainOp('logo-ops', {
        op: 'export-brand-kit',
        expectedRevision: payload.revision,
      });
      const outcome = handleExportOpResult(res, `${detail.meta.id}-brand-kit.zip`);
      if (outcome.savedPath) {
        onNotify?.(wt('wb.common.exportedTo', { path: outcome.savedPath }));
      } else {
        onNotify?.(wt('wb.common.exportReady'));
      }
    });
  };

  const handleCopyPrompt = async () => {
    const prompt = buildLogoStarterPrompt(
      project.name,
      project.id,
      detail.meta.id,
      payload.brandName,
    );
    const ok = await copyTextToClipboard(prompt);
    if (ok) {
      setCopiedPrompt(true);
      onNotify?.(wt('wb.common.copiedPrompt'));
      window.setTimeout(() => setCopiedPrompt(false), 2000);
    }
  };

  const isEmpty = payload.populatedCount === 0 && payload.candidates.length === 0;
  const activeTarget = parseLogoCellKey(selectedCellKey) ?? {
    lockup: 'mark' as const,
    colorway: 'full' as const,
  };

  return (
    <div
      className="relative flex h-full min-h-0 w-full flex-col bg-background text-foreground"
      onDragOver={(e) => {
        if (locked) return;
        e.preventDefault();
        setDragActive(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        setDragActive(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragActive(false);
        if (locked) return;
        const file = e.dataTransfer.files?.[0];
        if (file) {
          void handleUploadCellSvg(activeTarget.lockup, activeTarget.colorway, file);
        }
      }}
    >
      <input
        ref={quickFileInputRef}
        type="file"
        accept=".svg,image/svg+xml"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) {
            void handleUploadCellSvg(activeTarget.lockup, activeTarget.colorway, file);
          }
          e.target.value = '';
        }}
      />

      {dragActive && !locked ? (
        <div className="pointer-events-none absolute inset-3 z-30 flex items-center justify-center rounded-2xl border-2 border-dashed border-accent bg-accent-soft/80 backdrop-blur-xs">
          <div className="flex items-center gap-2 rounded-xl bg-surface px-4 py-2.5 text-[13.5px] font-semibold text-accent shadow-md">
            <Icon icon="heroicons:arrow-up-tray" className="h-4.5 w-4.5" />
            {wt('wb.common.dropActive')}
          </div>
        </div>
      ) : null}

      {locked ? (
        <div className="flex items-center gap-2 border-b border-border bg-surface-elevated px-4 py-2 text-[12px] text-muted-foreground">
          <Icon icon="lucide:lock" className="h-3.5 w-3.5 text-accent" />
          <span>{wt('wb.common.lockedBanner')}</span>
        </div>
      ) : null}

      {errorState ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-danger/30 bg-danger-soft px-4 py-2 text-[12.5px] text-danger">
          <div className="flex items-center gap-2">
            <Icon icon="heroicons:exclamation-triangle" className="h-4 w-4 shrink-0" />
            <span>{errorState.message}</span>
          </div>
          <div className="flex items-center gap-1.5">
            {errorState.retry ? (
              <Button
                variant="danger"
                size="xs"
                disabled={effectiveBusy}
                onClick={() => void runGuarded(errorState.retry!)}
              >
                <Icon icon="heroicons:arrow-path" className="h-3.5 w-3.5" />
                {wt('wb.common.retry')}
              </Button>
            ) : null}
            <Button variant="ghost" size="xs" onClick={() => setErrorState(null)}>
              {wt('wb.common.dismiss')}
            </Button>
          </div>
        </div>
      ) : null}

      {/* Top Studio Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-border bg-surface/90 px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="text-[14px] font-semibold tracking-tight text-foreground">
            {payload.brandName}
          </span>
          <span className="rounded-md border border-border bg-surface-elevated px-2 py-0.5 font-mono text-[11px] text-muted-foreground">
            {payload.populatedCount}/15 · {wt('wb.common.revision', { rev: payload.revision })}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-surface px-2.5 text-[11.5px] font-medium text-muted-foreground">
            <Icon icon="lucide:scan" className="h-3.5 w-3.5 text-accent" />
            <span>
              {wt('wb.logo.clearspaceGrid', { ratio: payload.clearspaceRatio.toFixed(2) })}
            </span>
            <Switch checked={showClearspace} onCheckedChange={setShowClearspace} />
          </label>

          <Button variant="ghost" size="sm" onClick={() => void handleCopyPrompt()}>
            <Icon
              icon={copiedPrompt ? 'heroicons:check' : 'lucide:sparkles'}
              className="h-3.5 w-3.5 text-accent"
            />
            {copiedPrompt ? wt('wb.common.copiedPrompt') : wt('wb.common.copyPrompt')}
          </Button>

          <Button
            variant="default"
            size="sm"
            disabled={locked || effectiveBusy}
            onClick={() => quickFileInputRef.current?.click()}
          >
            <Icon icon="heroicons:arrow-up-tray" className="h-3.5 w-3.5" />
            {wt('wb.logo.uploadSvg')}
          </Button>

          <Button
            variant="default"
            size="sm"
            disabled={effectiveBusy || payload.populatedCount === 0}
            onClick={() => void handleExportBrandKit()}
          >
            <Icon icon="heroicons:arrow-down-tray" className="h-3.5 w-3.5" />
            {wt('wb.logo.exportBrandKit')}
          </Button>
        </div>
      </div>

      {/* Main Content */}
      <div className="ae-scroll-y min-h-0 flex-1 space-y-4 p-5">
        {isEmpty && !forceShowMatrix ? (
          <div className="mx-auto my-8 flex max-w-lg flex-col items-center rounded-2xl border border-dashed border-border-strong bg-surface p-8 text-center">
            <div className="mb-3 inline-flex h-12 w-12 items-center justify-center rounded-2xl border border-border bg-surface-elevated text-accent">
              <Icon icon="heroicons:cube" className="h-6 w-6" />
            </div>
            <h3 className="text-[15px] font-semibold text-foreground">
              {wt('wb.logo.emptyTitle')}
            </h3>
            <p className="mt-1.5 text-[13px] leading-relaxed text-muted-foreground">
              {wt('wb.logo.emptyDesc')}
            </p>
            <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
              <Button
                variant="primary"
                size="sm"
                disabled={locked || effectiveBusy}
                onClick={() => quickFileInputRef.current?.click()}
              >
                <Icon icon="heroicons:arrow-up-tray" className="h-4 w-4" />
                {wt('wb.logo.uploadSvg')}
              </Button>
              <Button
                variant="default"
                size="sm"
                onClick={() => setForceShowMatrix(true)}
              >
                <Icon icon="lucide:layout-grid" className="h-4 w-4" />
                {wt('wb.logo.openMatrix')}
              </Button>
              <Button variant="outline" size="sm" onClick={() => void handleCopyPrompt()}>
                <Icon
                  icon={copiedPrompt ? 'heroicons:check' : 'lucide:sparkles'}
                  className="h-4 w-4 text-accent"
                />
                {copiedPrompt ? wt('wb.common.copiedPrompt') : wt('wb.common.copyPrompt')}
              </Button>
            </div>
          </div>
        ) : (
          <>
            <LogoContextMockups payload={payload} />

            <LogoMatrixAndInspector
              cells={payload.cells}
              candidates={payload.candidates}
              selectedCellKey={selectedCellKey}
              showClearspace={showClearspace}
              clearspaceRatio={payload.clearspaceRatio}
              lockedItems={lockedItems}
              comments={detail.comments}
              highlightedCommentId={highlightedCommentId}
              locked={locked}
              busy={effectiveBusy}
              onSelectCell={setSelectedCellKey}
              onUploadCellSvg={handleUploadCellSvg}
              onSelectCandidate={handleSelectCandidate}
              onChangeClearspaceRatio={handleChangeClearspaceRatio}
              onToggleCellLock={async (cellKey) => {
                await runGuarded(() => onToggleItemLock(cellKey));
              }}
              onAddCellComment={async (cell, label, text) => {
                await onCreateItemComment(
                  {
                    kind: 'logo-variant',
                    itemKey: cell.key,
                    variantKey: cell.colorway,
                    label,
                    xRatio: 0.5,
                    yRatio: 0.5,
                  },
                  text,
                );
              }}
              onOpenCommentsDrawer={onOpenCommentsDrawer}
              onNotify={onNotify}
            />
          </>
        )}
      </div>
    </div>
  );
};
