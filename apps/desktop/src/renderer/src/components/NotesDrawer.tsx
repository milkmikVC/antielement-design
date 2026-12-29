import React, { useMemo, useState } from 'react';
import { Icon } from '@iconify/react';
import type { ArtifactKind, CommentItem } from '@antielement/shared';
import { useI18n } from '../i18n';
import {
  extractMotionNoteDisplay,
  formatMotionAnchorForAiPrompt,
} from './notesMotionFormatting';
import { Button } from './ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip';

interface NotesDrawerProps {
  projectId: string;
  projectName: string;
  artifactId: string;
  artifactTitle: string;
  artifactKind?: ArtifactKind;
  comments: CommentItem[];
  showOpen: boolean;
  showResolved: boolean;
  highlightedCommentId: string | null;
  onClose: () => void;
  onToggleShowOpen: () => void;
  onToggleShowResolved: () => void;
  onSelectComment: (comment: CommentItem) => void;
  onToggleCommentStatus: (comment: CommentItem) => Promise<void>;
  onDeleteComment: (commentId: string) => Promise<void>;
}

function formatCommentAnchorForPrompt(c: CommentItem): string {
  const motionPrompt = formatMotionAnchorForAiPrompt(c);
  if (motionPrompt) {
    return motionPrompt;
  }
  const parts: string[] = [];
  if (c.anchor.kind && c.anchor.kind !== 'element') {
    parts.push(`anchorKind="${c.anchor.kind}"`);
  }
  if (c.anchor.itemKey) {
    parts.push(`itemKey=${JSON.stringify(c.anchor.itemKey)}`);
  }
  if (c.anchor.variantKey) {
    parts.push(`variantKey=${JSON.stringify(c.anchor.variantKey)}`);
  }
  if (c.anchor.label && c.anchor.label !== c.anchor.itemKey) {
    parts.push(`label=${JSON.stringify(c.anchor.label)}`);
  }
  if (c.anchor.frameId) parts.push(`frame="${c.anchor.frameId}"`);
  if (c.anchor.dcId) parts.push(`data-dc-id="${c.anchor.dcId}"`);
  else if (c.anchor.selector) parts.push(c.anchor.selector);
  else if (!c.anchor.itemKey) {
    parts.push(`${Math.round(c.anchor.xRatio * 100)}%,${Math.round(c.anchor.yRatio * 100)}%`);
  }
  return parts.join(' ');
}

function formatCommentAnchorBadge(c: CommentItem): string {
  const motionDisplay = extractMotionNoteDisplay(c);
  if (motionDisplay) {
    return `${motionDisplay.timecodeLabel} ${motionDisplay.badgeTargetText}`;
  }
  const { kind, itemKey, variantKey, label, frameId, dcId } = c.anchor;
  if ((kind && kind !== 'element') || itemKey) {
    const kindPrefix = kind === 'logo-variant' ? 'logo' : (kind ?? 'item');
    const targetName = label || itemKey || 'item';
    const variantSuffix =
      variantKey && !targetName.includes(variantKey) ? ` (${variantKey})` : '';
    return `${kindPrefix} · ${targetName}${variantSuffix}`;
  }
  return `${frameId || 'canvas'}${dcId ? ` · #${dcId}` : ''}`;
}

export const NotesDrawer: React.FC<NotesDrawerProps> = ({
  projectId,
  projectName,
  artifactId,
  artifactTitle,
  artifactKind,
  comments,
  showOpen,
  showResolved,
  highlightedCommentId,
  onClose,
  onToggleShowOpen,
  onToggleShowResolved,
  onSelectComment,
  onToggleCommentStatus,
  onDeleteComment,
}) => {
  const { t } = useI18n();
  const [busyCommentId, setBusyCommentId] = useState<string | null>(null);
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  const openComments = useMemo(
    () => comments.filter((c) => c.status === 'open'),
    [comments],
  );
  const openCount = openComments.length;
  const resolvedCount = comments.length - openCount;

  const handleCopyPromptForAi = async () => {
    if (openComments.length === 0) {
      return;
    }
    const lines = openComments.map(
      (c, idx) =>
        `${idx + 1}. [project="${projectId}" artifact="${artifactId}" ${formatCommentAnchorForPrompt(c)} commentId="${c.id}"]: ${c.body}`,
    );
    const isMotionPrompt =
      artifactKind === 'motion' || openComments.some((c) => Boolean(c.anchor.motion));
    const header = t(
      isMotionPrompt ? 'notes.copyMotionPromptHeader' : 'notes.copyPromptHeader',
      {
        projectName,
        projectId,
        artifactId,
      },
    );
    const prompt = `${header}\n\n${lines.join('\n')}`;

    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(prompt);
      } else {
        const el = document.createElement('textarea');
        el.value = prompt;
        el.style.position = 'fixed';
        el.style.opacity = '0';
        document.body.appendChild(el);
        el.select();
        document.execCommand('copy');
        document.body.removeChild(el);
      }
      setCopiedPrompt(true);
      window.setTimeout(() => setCopiedPrompt(false), 2200);
    } catch {
      // Clipboard unavailable.
    }
  };

  const visibleComments = useMemo(
    () =>
      comments
        .map((comment, idx) => ({ comment, displayIndex: idx + 1 }))
        .filter(({ comment }) => (comment.status === 'resolved' ? showResolved : showOpen)),
    [comments, showOpen, showResolved],
  );

  return (
    <aside
      aria-label={t('notes.asideAria')}
      className="ae-glass ae-drawer-in absolute top-3.5 right-3.5 bottom-3.5 z-25 flex w-[368px] max-w-[calc(100vw-28px)] flex-col overflow-hidden rounded-[16px] border border-border-strong shadow-[var(--ae-shadow-float)]"
    >
      <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3.5">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-[14.5px] font-semibold tracking-[-0.015em] text-foreground">
              {t('notes.title')}
            </span>
            <span className="shrink-0 whitespace-nowrap rounded-md bg-surface-elevated px-2 py-0.5 text-[11.5px] font-medium tabular-nums text-muted-foreground">
              {t('notes.openCount', { count: openCount })}
            </span>
          </div>
          <div className="mt-0.5 truncate text-[12px] text-muted-foreground">
            {artifactTitle || t('notes.fallbackSubtitle')}
          </div>
        </div>
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8 shrink-0 rounded-lg"
          onClick={onClose}
          aria-label={t('notes.closeAria')}
        >
          <Icon icon="heroicons:x-mark" className="h-4.5 w-4.5" />
        </Button>
      </div>

      {comments.length > 0 ? (
        <div
          role="group"
          aria-label={t('notes.visibilityGroupAria')}
          className="grid shrink-0 grid-cols-2 gap-2 border-b border-border px-4 py-2.5"
        >
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-pressed={showOpen}
                onClick={onToggleShowOpen}
                className={`flex h-8 min-w-0 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-[12px] font-medium transition-colors select-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
                  showOpen
                    ? 'border-accent/40 bg-accent-soft text-accent'
                    : 'border-border bg-surface text-muted-foreground hover:border-border-strong hover:text-foreground'
                }`}
              >
                <Icon
                  icon={showOpen ? 'lucide:eye' : 'lucide:eye-off'}
                  className="h-3.5 w-3.5 shrink-0"
                />
                <span className="truncate whitespace-nowrap">{t('notes.statusOpen')}</span>
                <span
                  className={`ml-auto shrink-0 rounded px-1.5 py-0.5 font-mono text-[10.5px] leading-none tabular-nums ${
                    showOpen
                      ? 'bg-accent/15 text-accent'
                      : 'bg-surface-elevated text-muted-foreground'
                  }`}
                >
                  {openCount}
                </span>
              </button>
            </TooltipTrigger>
            <TooltipContent>
              {showOpen ? t('notes.hideOpenTooltip') : t('notes.showOpenTooltip')}
            </TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-pressed={showResolved}
                onClick={onToggleShowResolved}
                className={`flex h-8 min-w-0 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-[12px] font-medium transition-colors select-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
                  showResolved
                    ? 'border-border-strong bg-surface-hover text-foreground'
                    : 'border-border bg-surface text-muted-foreground hover:border-border-strong hover:text-foreground'
                }`}
              >
                <Icon
                  icon={showResolved ? 'lucide:eye' : 'lucide:eye-off'}
                  className="h-3.5 w-3.5 shrink-0"
                />
                <span className="truncate whitespace-nowrap">{t('notes.statusResolved')}</span>
                <span
                  className={`ml-auto shrink-0 rounded px-1.5 py-0.5 font-mono text-[10.5px] leading-none tabular-nums ${
                    showResolved
                      ? 'bg-foreground/10 text-foreground'
                      : 'bg-surface-elevated text-muted-foreground'
                  }`}
                >
                  {resolvedCount}
                </span>
              </button>
            </TooltipTrigger>
            <TooltipContent>
              {showResolved ? t('notes.hideResolvedTooltip') : t('notes.showResolvedTooltip')}
            </TooltipContent>
          </Tooltip>
        </div>
      ) : null}

      {openCount > 0 ? (
        <div className="shrink-0 border-b border-border px-4 py-2.5">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="default"
                size="sm"
                onClick={() => void handleCopyPromptForAi()}
                className={`h-8 w-full justify-center rounded-lg text-[12px] font-medium ${
                  copiedPrompt
                    ? 'border-success/35 bg-success/10 text-success hover:bg-success/15'
                    : 'border-border-strong bg-surface hover:bg-surface-elevated'
                }`}
              >
                <Icon
                  icon={copiedPrompt ? 'heroicons:check' : 'heroicons:clipboard-document'}
                  className="h-3.5 w-3.5 shrink-0"
                />
                <span className="truncate">
                  {copiedPrompt ? t('notes.copiedForAi') : t('notes.copyForAi')}
                </span>
              </Button>
            </TooltipTrigger>
            <TooltipContent>{t('notes.copyForAiTooltip')}</TooltipContent>
          </Tooltip>
        </div>
      ) : null}

      <div className="ae-scroll-y min-h-0 flex-1 py-3.5 pr-2.5 pl-4">
        {comments.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border-strong p-5 text-center">
            <div className="mx-auto mb-2.5 inline-flex h-9 w-9 items-center justify-center rounded-xl border border-border bg-surface text-muted-foreground">
              <Icon icon="lucide:message-circle" className="h-4.5 w-4.5" />
            </div>
            <p className="text-[13.5px] font-medium text-foreground">{t('notes.emptyTitle')}</p>
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-muted-foreground">
              {t('notes.emptyDescBefore')}
              <span className="font-medium text-foreground">{t('notes.emptyDescTool')}</span>
              {t('notes.emptyDescAfter')}
            </p>
          </div>
        ) : visibleComments.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border-strong p-5 text-center">
            {showOpen && !showResolved && openCount === 0 && resolvedCount > 0 ? (
              <>
                <div className="mx-auto mb-2.5 inline-flex h-9 w-9 items-center justify-center rounded-xl border border-border bg-surface text-muted-foreground">
                  <Icon icon="lucide:circle-check-big" className="h-5 w-5" />
                </div>
                <p className="text-[13.5px] font-medium text-foreground">
                  {t('notes.allResolvedTitle')}
                </p>
                <p className="mt-1.5 text-[12.5px] leading-relaxed text-muted-foreground">
                  {t('notes.allResolvedDesc', { count: resolvedCount })}
                </p>
                <div className="mt-3 flex justify-center">
                  <Button variant="outline" size="xs" onClick={onToggleShowResolved}>
                    <Icon icon="lucide:eye" className="h-3.5 w-3.5" />
                    {t('notes.showResolvedBtn')}
                  </Button>
                </div>
              </>
            ) : !showOpen && showResolved && resolvedCount === 0 && openCount > 0 ? (
              <>
                <div className="mx-auto mb-2.5 inline-flex h-9 w-9 items-center justify-center rounded-xl border border-border bg-surface text-muted-foreground">
                  <Icon icon="lucide:eye-off" className="h-4.5 w-4.5" />
                </div>
                <p className="text-[13.5px] font-medium text-foreground">
                  {t('notes.noResolvedTitle')}
                </p>
                <p className="mt-1.5 text-[12.5px] leading-relaxed text-muted-foreground">
                  {t('notes.openHiddenDesc', { count: openCount })}
                </p>
                <div className="mt-3 flex justify-center">
                  <Button variant="outline" size="xs" onClick={onToggleShowOpen}>
                    <Icon icon="lucide:eye" className="h-3.5 w-3.5" />
                    {t('notes.showOpenBtn')}
                  </Button>
                </div>
              </>
            ) : (
              <>
                <div className="mx-auto mb-2.5 inline-flex h-9 w-9 items-center justify-center rounded-xl border border-border bg-surface text-muted-foreground">
                  <Icon icon="lucide:eye-off" className="h-4.5 w-4.5" />
                </div>
                <p className="text-[13.5px] font-medium text-foreground">
                  {t('notes.allHiddenTitle')}
                </p>
                <p className="mt-1.5 text-[12.5px] leading-relaxed text-muted-foreground">
                  {t('notes.allHiddenDesc', { openCount, resolvedCount })}
                </p>
                <div className="mt-3 flex flex-wrap justify-center gap-2">
                  {openCount > 0 ? (
                    <Button variant="outline" size="xs" onClick={onToggleShowOpen}>
                      <Icon icon="lucide:eye" className="h-3.5 w-3.5" />
                      {t('notes.showOpenBtn')}
                    </Button>
                  ) : null}
                  {resolvedCount > 0 ? (
                    <Button variant="outline" size="xs" onClick={onToggleShowResolved}>
                      <Icon icon="lucide:eye" className="h-3.5 w-3.5" />
                      {t('notes.showResolvedBtn')}
                    </Button>
                  ) : null}
                </div>
              </>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            {visibleComments.map(({ comment, displayIndex }) => {
              const isActive = comment.id === highlightedCommentId;
              const isResolved = comment.status === 'resolved';
              const anchorTag = formatCommentAnchorBadge(comment);
              const motionInfo = extractMotionNoteDisplay(comment);

              return (
                <div
                  key={comment.id}
                  onClick={() => onSelectComment(comment)}
                  className={`cursor-pointer rounded-xl border p-3.5 transition-colors ${
                    isActive
                      ? 'border-accent/60 bg-accent-soft'
                      : 'border-border bg-surface hover:border-border-strong'
                  } ${isResolved ? 'opacity-75' : ''}`}
                >
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      <span
                        className={`inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1 font-mono text-[11px] font-bold text-white ${
                          isResolved ? 'bg-muted-foreground/70' : 'bg-accent'
                        }`}
                      >
                        {displayIndex}
                      </span>
                      <span
                        className={`truncate font-mono text-[12px] ${
                          isResolved ? 'text-muted-foreground' : 'text-accent'
                        }`}
                        title={anchorTag}
                      >
                        {anchorTag}
                      </span>
                    </div>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <span
                          aria-label={
                            isResolved ? t('notes.statusResolved') : t('notes.statusOpen')
                          }
                          className={`inline-flex h-5 w-5 shrink-0 items-center justify-center ${
                            isResolved ? 'text-success' : 'text-accent'
                          }`}
                        >
                          <Icon
                            icon={
                              isResolved ? 'lucide:circle-check-big' : 'lucide:circle-dashed'
                            }
                            className="h-5 w-5 [&_g]:stroke-[2.25] [&_path]:stroke-[2.25]"
                          />
                        </span>
                      </TooltipTrigger>
                      <TooltipContent>
                        {isResolved ? t('notes.statusResolved') : t('notes.statusOpen')}
                      </TooltipContent>
                    </Tooltip>
                  </div>

                  {motionInfo ? (
                    <div className="mb-2 flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span
                        className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10.5px] font-semibold ${
                          motionInfo.status === 'resolved-live'
                            ? 'border-violet-500/35 bg-violet-500/10 text-violet-700'
                            : motionInfo.status === 'element-missing'
                              ? 'border-amber-500/40 bg-amber-500/12 text-amber-800'
                              : 'border-dashed border-border-strong bg-surface-elevated text-muted-foreground'
                        }`}
                      >
                        {motionInfo.status}
                      </span>
                      {motionInfo.driftLabel ? (
                        <span className="rounded bg-surface-elevated px-1.5 py-0.5 font-mono text-[10.5px] text-muted-foreground">
                          {t('notes.motionDriftedBadge', { drift: motionInfo.driftLabel })}
                        </span>
                      ) : null}
                      {motionInfo.status === 'element-missing' &&
                      motionInfo.targetLabelSnapshot ? (
                        <span className="w-full truncate text-[11px] text-amber-800">
                          {t('motion.pinMissingElement', {
                            label: motionInfo.targetLabelSnapshot,
                          })}
                        </span>
                      ) : motionInfo.status === 'scene-orphaned' ? (
                        <span className="w-full truncate text-[11px] text-muted-foreground">
                          {t('motion.pinSceneOrphaned', {
                            time: motionInfo.createdTimecodeLabel,
                          })}
                        </span>
                      ) : null}
                    </div>
                  ) : null}

                  <p className="whitespace-pre-wrap text-[13px] leading-relaxed text-foreground">
                    {comment.body}
                  </p>

                  <div
                    className="mt-3 flex items-center justify-end gap-1.5"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <Button
                      variant="ghost"
                      size="xs"
                      disabled={busyCommentId === comment.id}
                      onClick={async () => {
                        setBusyCommentId(comment.id);
                        try {
                          await onToggleCommentStatus(comment);
                        } finally {
                          setBusyCommentId(null);
                        }
                      }}
                    >
                      {isResolved ? (
                        <>
                          <Icon icon="heroicons:arrow-uturn-left" className="h-3.5 w-3.5" />
                          {t('notes.reopen')}
                        </>
                      ) : (
                        <>
                          <Icon icon="heroicons:check-circle" className="h-3.5 w-3.5" />
                          {t('notes.resolve')}
                        </>
                      )}
                    </Button>
                    <Button
                      variant="ghost"
                      size="xs"
                      className="text-muted-foreground hover:text-danger"
                      disabled={busyCommentId === comment.id}
                      onClick={async () => {
                        setBusyCommentId(comment.id);
                        try {
                          await onDeleteComment(comment.id);
                        } finally {
                          setBusyCommentId(null);
                        }
                      }}
                      aria-label={t('notes.deleteCommentAria')}
                    >
                      <Icon icon="heroicons:trash" className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
};
