import { isLogoVariantLocked } from '@antielement/shared';
import React, { useRef, useState } from 'react';
import { Icon } from '@iconify/react';
import type { CommentItem } from '@antielement/shared';
import { Button } from '../../components/ui/button';
import { Slider } from '../../components/ui/slider';
import { Textarea } from '../../components/ui/textarea';
import {
  copyTextToClipboard,
  countOpenItemComments,
  getItemComments,
} from '../sharedWorkbenchTypes';
import { useWorkbenchText, type WorkbenchMessageKey } from '../workbenchMessages';
import {
  LOGO_COLORWAYS,
  LOGO_LOCKUPS,
  makeLogoCellKey,
  type LogoColorwayKind,
  type LogoLockupKind,
  type NormalizedLogoCandidate,
  type NormalizedLogoCell,
} from './logoHelpers';

interface LogoMatrixAndInspectorProps {
  cells: Record<string, NormalizedLogoCell>;
  candidates: NormalizedLogoCandidate[];
  selectedCellKey: string;
  showClearspace: boolean;
  clearspaceRatio: number;
  lockedItems: Set<string>;
  comments: CommentItem[];
  highlightedCommentId?: string | null;
  locked: boolean;
  busy: boolean;
  onSelectCell: (cellKey: string) => void;
  onUploadCellSvg: (
    lockup: LogoLockupKind,
    colorway: LogoColorwayKind,
    file: File,
  ) => Promise<void>;
  onSelectCandidate: (candidate: NormalizedLogoCandidate) => Promise<void>;
  onChangeClearspaceRatio: (ratio: number) => Promise<void>;
  onToggleCellLock: (cellKey: string) => Promise<void>;
  onAddCellComment: (
    cell: NormalizedLogoCell,
    label: string,
    body: string,
  ) => Promise<void>;
  onOpenCommentsDrawer?: () => void;
  onNotify?: (message: string) => void;
}

function getColorwaySurfaceClass(colorway: LogoColorwayKind): string {
  if (colorway === 'mono-light') {
    return 'bg-[#12141a] text-[#f4f6fa] border-white/10';
  }
  if (colorway === 'mono-dark') {
    return 'bg-[#f4f5f7] text-[#111318] border-black/[0.08]';
  }
  return 'bg-white text-[#111318] border-black/[0.08]';
}

const ClearspaceSafeZoneFrame: React.FC<{
  showClearspace: boolean;
  ratio: number;
  children: React.ReactNode;
}> = ({ showClearspace, ratio, children }) => {
  const padPct = Math.min(32, Math.max(8, Math.round(ratio * 56)));
  return (
    <div className="relative flex h-full w-full items-center justify-center overflow-hidden">
      {showClearspace ? (
        <>
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-2 rounded border border-dashed border-accent/35"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute border border-accent/55 bg-accent/[0.03]"
            style={{
              top: `${padPct}%`,
              right: `${padPct}%`,
              bottom: `${padPct}%`,
              left: `${padPct}%`,
            }}
          >
            <span className="absolute -top-3.5 left-0 font-mono text-[9px] text-accent">
              {ratio.toFixed(2)}x
            </span>
          </div>
        </>
      ) : null}
      <div className="z-10 flex max-h-[68%] max-w-[76%] items-center justify-center">
        {children}
      </div>
    </div>
  );
};

export const LogoMatrixAndInspector: React.FC<LogoMatrixAndInspectorProps> = ({
  cells,
  candidates,
  selectedCellKey,
  showClearspace,
  clearspaceRatio,
  lockedItems,
  comments,
  highlightedCommentId,
  locked,
  busy,
  onSelectCell,
  onUploadCellSvg,
  onSelectCandidate,
  onChangeClearspaceRatio,
  onToggleCellLock,
  onAddCellComment,
  onOpenCommentsDrawer,
  onNotify,
}) => {
  const { wt } = useWorkbenchText();
  const cellFileInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadTarget, setUploadTarget] = useState<{
    lockup: LogoLockupKind;
    colorway: LogoColorwayKind;
  } | null>(null);
  const [dragOverCellKey, setDragOverCellKey] = useState<string | null>(null);
  const [commentDraft, setCommentDraft] = useState('');
  const [submittingComment, setSubmittingComment] = useState(false);

  const selectedCell =
    cells[selectedCellKey] ??
    cells[makeLogoCellKey('mark', 'full')]!;

  const lockupLabel = (l: LogoLockupKind) =>
    wt(`wb.logo.lockup.${l}` as WorkbenchMessageKey);
  const colorwayLabel = (c: LogoColorwayKind) =>
    wt(`wb.logo.colorway.${c}` as WorkbenchMessageKey);

  const selectedLabel = `${lockupLabel(selectedCell.lockup)} · ${colorwayLabel(selectedCell.colorway)}`;
  const isSelectedLocked = isLogoVariantLocked(selectedCell.lockup, selectedCell.colorway, lockedItems);
  const selectedComments = getItemComments(comments, 'logo-variant', selectedCell.key);

  const triggerCellPicker = (lockup: LogoLockupKind, colorway: LogoColorwayKind) => {
    if (locked || busy || isLogoVariantLocked(lockup, colorway, lockedItems)) return;
    setUploadTarget({ lockup, colorway });
    cellFileInputRef.current?.click();
  };

  return (
    <div className="space-y-4">
      <input
        ref={cellFileInputRef}
        type="file"
        accept=".svg,image/svg+xml"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file && uploadTarget) {
            void onUploadCellSvg(uploadTarget.lockup, uploadTarget.colorway, file);
          }
          e.target.value = '';
        }}
      />

      {/* Pending Candidates Strip */}
      {candidates.length > 0 ? (
        <section className="rounded-2xl border border-accent/35 bg-surface p-4">
          <div className="mb-3 flex items-center gap-2">
            <Icon icon="lucide:sparkles" className="h-4 w-4 text-accent" />
            <span className="text-[13px] font-semibold text-foreground">
              {wt('wb.logo.candidatesTitle', { count: candidates.length })}
            </span>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {candidates.map((cand) => {
              const targetKey = makeLogoCellKey(cand.lockup, cand.colorway);
              const isTargetLocked = isLogoVariantLocked(cand.lockup, cand.colorway, lockedItems);
              return (
                <div
                  key={cand.versionId}
                  className="flex flex-col justify-between rounded-xl border border-border bg-surface-elevated/50 p-3"
                >
                  <div className="mb-2 flex items-center justify-between text-[11px]">
                    <span className="font-medium text-foreground">
                      {lockupLabel(cand.lockup)}
                    </span>
                    <span className="rounded bg-surface px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                      {cand.colorway}
                    </span>
                  </div>
                  <div
                    className={`my-1 flex h-24 items-center justify-center rounded-lg border p-3 ${getColorwaySurfaceClass(cand.colorway)}`}
                  >
                    <span
                      className="inline-flex h-full w-full items-center justify-center [&>svg]:max-h-full [&>svg]:max-w-full"
                      dangerouslySetInnerHTML={{ __html: cand.svg }}
                    />
                  </div>
                  <Button
                    variant="primary"
                    size="xs"
                    className="mt-2 w-full"
                    disabled={locked || busy || isTargetLocked}
                    onClick={() => void onSelectCandidate(cand)}
                  >
                    <Icon icon="heroicons:check" className="h-3.5 w-3.5" />
                    {wt('wb.logo.selectCandidate')}
                  </Button>
                </div>
              );
            })}
          </div>
        </section>
      ) : null}

      {/* Matrix + Right-hand Inspector */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[1fr_336px]">
        <section className="rounded-2xl border border-border bg-surface p-4">
          <div className="mb-3 flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-foreground">
              <Icon icon="lucide:layout-grid" className="h-4 w-4 text-accent" />
              {wt('wb.logo.matrixTitle')}
            </span>
          </div>

          <div className="overflow-x-auto">
            <div className="min-w-[580px] space-y-2.5">
              {/* Column Headers */}
              <div className="grid grid-cols-[150px_1fr_1fr_1fr] gap-2.5 px-1 text-[11.5px] font-semibold text-muted-foreground">
                <div />
                {LOGO_COLORWAYS.map((cw) => (
                  <div key={cw} className="text-center">
                    {colorwayLabel(cw)}
                  </div>
                ))}
              </div>

              {/* 5 Lockup Rows */}
              {LOGO_LOCKUPS.map((lockup) => (
                <div
                  key={lockup}
                  className="grid grid-cols-[150px_1fr_1fr_1fr] items-stretch gap-2.5"
                >
                  <div className="flex flex-col justify-center rounded-xl border border-border bg-surface-elevated/50 px-3 py-2">
                    <span className="text-[12.5px] font-semibold text-foreground">
                      {lockupLabel(lockup)}
                    </span>
                    <span className="font-mono text-[10.5px] uppercase text-muted-foreground">
                      {lockup}
                    </span>
                  </div>

                  {LOGO_COLORWAYS.map((colorway) => {
                    const key = makeLogoCellKey(lockup, colorway);
                    const cell = cells[key]!;
                    const isSelected = selectedCell.key === key;
                    const isCellLocked = isLogoVariantLocked(lockup, colorway, lockedItems);
                    const openComments = countOpenItemComments(comments, 'logo-variant', key);
                    const isDragOver = dragOverCellKey === key;

                    return (
                      <div
                        key={key}
                        role="button"
                        tabIndex={0}
                        onClick={() => {
                          onSelectCell(key);
                          if (!cell.svg && !locked && !isCellLocked) {
                            triggerCellPicker(lockup, colorway);
                          }
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            onSelectCell(key);
                          }
                        }}
                        onDragOver={(e) => {
                          if (locked || isCellLocked) return;
                          e.preventDefault();
                          e.stopPropagation();
                          setDragOverCellKey(key);
                        }}
                        onDragLeave={() => {
                          if (dragOverCellKey === key) setDragOverCellKey(null);
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setDragOverCellKey(null);
                          if (locked || isCellLocked) return;
                          const file = e.dataTransfer.files?.[0];
                          if (file) {
                            onSelectCell(key);
                            void onUploadCellSvg(lockup, colorway, file);
                          }
                        }}
                        className={`relative flex h-28 cursor-pointer items-center justify-center rounded-xl border p-2 transition-all ${getColorwaySurfaceClass(colorway)} ${
                          isDragOver
                            ? 'ring-2 ring-accent ring-offset-2'
                            : isSelected
                              ? 'ring-2 ring-accent'
                              : 'hover:border-accent/55'
                        }`}
                      >
                        <div className="absolute top-1.5 right-1.5 z-20 flex items-center gap-1">
                          {isCellLocked ? (
                            <span className="inline-flex h-4.5 w-4.5 items-center justify-center rounded-full bg-black/25 text-white">
                              <Icon icon="lucide:lock" className="h-2.5 w-2.5" />
                            </span>
                          ) : null}
                          {openComments > 0 ? (
                            <span className="inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-accent px-1 font-mono text-[9.5px] font-bold text-white">
                              {openComments}
                            </span>
                          ) : null}
                        </div>

                        {cell.svg ? (
                          <ClearspaceSafeZoneFrame
                            showClearspace={showClearspace}
                            ratio={clearspaceRatio}
                          >
                            <span
                              className={`inline-flex items-center justify-center [&>svg]:max-h-16 [&>svg]:max-w-full ${
                                lockup === 'favicon' ? '[&>svg]:h-6 [&>svg]:w-6' : ''
                              }`}
                              dangerouslySetInnerHTML={{ __html: cell.svg }}
                            />
                          </ClearspaceSafeZoneFrame>
                        ) : (
                          <div className="flex flex-col items-center gap-1 text-center opacity-50">
                            <Icon icon="heroicons:arrow-up-tray" className="h-4 w-4" />
                            <span className="text-[10.5px]">{wt('wb.logo.dropCellHint')}</span>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Right-hand Lockup Variant Inspector */}
        <aside className="flex flex-col rounded-2xl border border-border bg-surface p-4">
          <div className="flex items-center justify-between gap-2 border-b border-border pb-3">
            <div className="min-w-0">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                {wt('wb.logo.inspectorTitle')}
              </div>
              <div className="truncate text-[13px] font-semibold text-foreground">
                {selectedLabel}
              </div>
            </div>

            <Button
              variant={isSelectedLocked ? 'active' : 'outline'}
              size="xs"
              disabled={locked || busy}
              onClick={() => void onToggleCellLock(selectedCell.key)}
            >
              <Icon
                icon={isSelectedLocked ? 'lucide:lock' : 'lucide:lock-open'}
                className="h-3.5 w-3.5"
              />
            </Button>
          </div>

          <div
            className={`my-3.5 flex h-44 items-center justify-center rounded-xl border p-3 ${getColorwaySurfaceClass(selectedCell.colorway)}`}
          >
            {selectedCell.svg ? (
              <ClearspaceSafeZoneFrame showClearspace={showClearspace} ratio={clearspaceRatio}>
                <span
                  className="inline-flex items-center justify-center [&>svg]:max-h-24 [&>svg]:max-w-full"
                  dangerouslySetInnerHTML={{ __html: selectedCell.svg }}
                />
              </ClearspaceSafeZoneFrame>
            ) : (
              <span className="text-[12px] opacity-55">{wt('wb.logo.dropCellHint')}</span>
            )}
          </div>

          <div className="mb-3 flex flex-wrap items-center gap-2">
            <Button
              variant="default"
              size="xs"
              disabled={locked || busy || isSelectedLocked}
              onClick={() => triggerCellPicker(selectedCell.lockup, selectedCell.colorway)}
            >
              <Icon icon="heroicons:arrow-up-tray" className="h-3.5 w-3.5" />
              {selectedCell.svg ? wt('wb.logo.replaceSvg') : wt('wb.logo.uploadSvg')}
            </Button>

            {selectedCell.svg ? (
              <Button
                variant="outline"
                size="xs"
                onClick={() => {
                  void copyTextToClipboard(selectedCell.svg).then((ok) => {
                    if (ok) {
                      onNotify?.(wt('wb.common.copied', { label: selectedCell.key }));
                    }
                  });
                }}
              >
                <Icon icon="lucide:copy" className="h-3.5 w-3.5" />
                {wt('wb.icon.copySvg')}
              </Button>
            ) : null}
          </div>

          <div className="mb-3 space-y-1.5 rounded-xl border border-border bg-surface-elevated/50 p-2.5">
            <div className="flex items-center justify-between text-[11.5px]">
              <span className="text-muted-foreground">{wt('wb.logo.clearspaceSlider')}</span>
              <span className="font-mono font-medium text-foreground">
                {clearspaceRatio.toFixed(2)}x
              </span>
            </div>
            <Slider
              min={0.1}
              max={0.5}
              step={0.05}
              disabled={locked || busy}
              value={[clearspaceRatio]}
              onValueChange={(vals) => {
                if (vals[0] !== undefined) {
                  void onChangeClearspaceRatio(Number(vals[0].toFixed(2)));
                }
              }}
            />
          </div>

          {/* Pinpoint Variant Comments */}
          <div className="space-y-2.5 border-t border-border pt-3">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-foreground">
                <Icon icon="lucide:message-circle" className="h-3.5 w-3.5 text-accent" />
                {wt('wb.common.comments')}
              </span>
              {onOpenCommentsDrawer && selectedComments.length > 0 ? (
                <button
                  type="button"
                  onClick={onOpenCommentsDrawer}
                  className="cursor-pointer text-[11.5px] font-medium text-accent hover:underline"
                >
                  {wt('wb.common.openDrawer')} ({selectedComments.length})
                </button>
              ) : null}
            </div>

            {selectedComments.length === 0 ? (
              <p className="text-[11.5px] text-muted-foreground">{wt('wb.common.noComments')}</p>
            ) : (
              <div className="max-h-32 space-y-1.5 overflow-y-auto">
                {selectedComments.map((c) => (
                  <div
                    key={c.id}
                    className={`rounded-lg border p-2 text-[12px] ${
                      c.id === highlightedCommentId
                        ? 'border-accent bg-accent-soft'
                        : 'border-border bg-surface-elevated/60'
                    }`}
                  >
                    {c.body}
                  </div>
                ))}
              </div>
            )}

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const text = commentDraft.trim();
                if (!text || submittingComment) return;
                setSubmittingComment(true);
                try {
                  await onAddCellComment(selectedCell, selectedLabel, text);
                  setCommentDraft('');
                } finally {
                  setSubmittingComment(false);
                }
              }}
              className="space-y-2"
            >
              <Textarea
                rows={2}
                value={commentDraft}
                onChange={(e) => setCommentDraft(e.target.value)}
                placeholder={wt('wb.common.commentPlaceholder')}
                disabled={busy || submittingComment}
              />
              <Button
                type="submit"
                variant="default"
                size="xs"
                className="w-full"
                disabled={!commentDraft.trim() || busy || submittingComment}
              >
                <Icon icon="lucide:message-circle-more" className="h-3.5 w-3.5" />
                {wt('wb.common.addComment')}
              </Button>
            </form>
          </div>
        </aside>
      </div>
    </div>
  );
};
