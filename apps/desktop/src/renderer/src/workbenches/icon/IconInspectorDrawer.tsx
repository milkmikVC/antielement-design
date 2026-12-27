import React, { useState } from 'react';
import { Icon } from '@iconify/react';
import type { CommentItem } from '@antielement/shared';
import { Button } from '../../components/ui/button';
import { Textarea } from '../../components/ui/textarea';
import { Tooltip, TooltipContent, TooltipTrigger } from '../../components/ui/tooltip';
import {
  copyTextToClipboard,
  getItemComments,
} from '../sharedWorkbenchTypes';
import { useWorkbenchText } from '../workbenchMessages';
import {
  CANDIDATE_COMPARE_SIZES,
  type IconSurfaceMode,
  type NormalizedIconEntry,
} from './iconHelpers';
import { getIconSurfaceClass, IconPreviewGraphic } from './CandidateReviewStage';

interface IconInspectorDrawerProps {
  icon: NormalizedIconEntry;
  isItemLocked: boolean;
  locked: boolean;
  busy: boolean;
  primaryColor: string;
  accentColor: string;
  surfaceMode: IconSurfaceMode;
  showKeylineGrid: boolean;
  comments: CommentItem[];
  highlightedCommentId?: string | null;
  onToggleLock: (iconName: string) => Promise<void>;
  onRestoreVersion: (iconName: string, versionId: string) => Promise<void>;
  onAddComment: (iconName: string, text: string) => Promise<void>;
  onOpenCommentsDrawer?: () => void;
  onNotify?: (message: string) => void;
}

export const IconInspectorDrawer: React.FC<IconInspectorDrawerProps> = ({
  icon,
  isItemLocked,
  locked,
  busy,
  primaryColor,
  accentColor,
  surfaceMode,
  showKeylineGrid,
  comments,
  highlightedCommentId,
  onToggleLock,
  onRestoreVersion,
  onAddComment,
  onOpenCommentsDrawer,
  onNotify,
}) => {
  const { wt } = useWorkbenchText();
  const [commentDraft, setCommentDraft] = useState('');
  const [submittingComment, setSubmittingComment] = useState(false);
  const [showRawSvg, setShowRawSvg] = useState(false);

  const itemComments = getItemComments(comments, 'icon', icon.name);
  const surfaceClass = getIconSurfaceClass(surfaceMode);
  const effectiveColor =
    surfaceMode === 'dark' && primaryColor.toLowerCase() === '#111318'
      ? '#f3f5f8'
      : primaryColor;

  const handleCopySvg = async () => {
    const ok = await copyTextToClipboard(icon.currentSvg);
    if (ok) {
      onNotify?.(wt('wb.common.copied', { label: icon.name }));
    }
  };

  const handleSubmitComment = async (e: React.FormEvent) => {
    e.preventDefault();
    const body = commentDraft.trim();
    if (!body || submittingComment) return;
    setSubmittingComment(true);
    try {
      await onAddComment(icon.name, body);
      setCommentDraft('');
    } finally {
      setSubmittingComment(false);
    }
  };

  return (
    <aside className="flex w-full shrink-0 flex-col border-t border-border bg-surface lg:w-[336px] lg:border-t-0 lg:border-l">
      <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
        <div className="min-w-0">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            {wt('wb.icon.inspectorTitle')}
          </div>
          <div className="truncate font-mono text-[13.5px] font-semibold text-foreground">
            {icon.name}
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant={isItemLocked ? 'active' : 'outline'}
                size="xs"
                disabled={locked || busy}
                onClick={() => void onToggleLock(icon.name)}
                aria-label={isItemLocked ? wt('wb.common.unlockItem') : wt('wb.common.lockItem')}
              >
                <Icon
                  icon={isItemLocked ? 'lucide:lock' : 'lucide:lock-open'}
                  className="h-3.5 w-3.5"
                />
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              {isItemLocked ? wt('wb.common.unlockItem') : wt('wb.common.lockItem')}
            </TooltipContent>
          </Tooltip>

          <Button variant="outline" size="xs" onClick={() => void handleCopySvg()}>
            <Icon icon="lucide:copy" className="h-3.5 w-3.5" />
            {wt('wb.icon.copySvg')}
          </Button>
        </div>
      </div>

      <div className="ae-scroll-y min-h-0 flex-1 space-y-4 p-4">
        <div className={`flex flex-col items-center rounded-2xl border p-5 ${surfaceClass}`}>
          <IconPreviewGraphic
            svg={icon.currentSvg}
            isRasterDataUri={icon.isRasterDataUri}
            size={96}
            primaryColor={effectiveColor}
            accentColor={accentColor}
            showKeylineGrid={showKeylineGrid}
          />
          <div className="mt-4 flex w-full items-end justify-around border-t border-current/10 pt-3">
            {CANDIDATE_COMPARE_SIZES.map((px) => (
              <div key={px} className="flex flex-col items-center gap-1">
                <IconPreviewGraphic
                  svg={icon.currentSvg}
                  isRasterDataUri={icon.isRasterDataUri}
                  size={px}
                  primaryColor={effectiveColor}
                  accentColor={accentColor}
                />
                <span className="font-mono text-[10px] opacity-60">{px}px</span>
              </div>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
          <span className="rounded-md border border-border bg-surface-elevated px-2 py-0.5 font-medium uppercase text-foreground">
            {icon.style}
          </span>
          {icon.weight !== undefined ? (
            <span className="rounded-md border border-border bg-surface-elevated px-2 py-0.5 font-mono text-muted-foreground">
              {wt('wb.icon.strokeWeight', { weight: icon.weight.toFixed(2) })}
            </span>
          ) : null}
          {icon.previousVersionId ? (
            <Button
              variant="ghost"
              size="xs"
              disabled={locked || busy || isItemLocked}
              onClick={() => void onRestoreVersion(icon.name, icon.previousVersionId!)}
              className="ml-auto h-6 px-2 text-[11.5px]"
            >
              <Icon icon="heroicons:arrow-uturn-left" className="h-3.5 w-3.5" />
              {wt('wb.icon.rollback')}
            </Button>
          ) : null}
        </div>

        <div className="rounded-xl border border-border bg-surface-elevated/60">
          <button
            type="button"
            onClick={() => setShowRawSvg((prev) => !prev)}
            className="flex w-full cursor-pointer items-center justify-between px-3 py-2 text-left text-[12px] font-medium text-foreground"
          >
            <span className="inline-flex items-center gap-1.5">
              <Icon icon="lucide:code-xml" className="h-3.5 w-3.5 text-muted-foreground" />
              {wt('wb.icon.rawSvg')}
            </span>
            <Icon
              icon={showRawSvg ? 'heroicons:chevron-up' : 'heroicons:chevron-down'}
              className="h-3.5 w-3.5 text-muted-foreground"
            />
          </button>
          {showRawSvg ? (
            <pre className="max-h-40 overflow-auto border-t border-border bg-background/80 p-2.5 font-mono text-[11px] leading-relaxed text-muted-foreground">
              {icon.currentSvg}
            </pre>
          ) : null}
        </div>

        {icon.history.length > 0 ? (
          <div className="space-y-2">
            <div className="text-[12px] font-semibold text-foreground">
              {wt('wb.icon.historyTitle', { count: icon.history.length })}
            </div>
            <div className="space-y-1.5">
              {icon.history.map((ver, idx) => {
                const isActive =
                  ver.versionId === icon.currentVersionId ||
                  (!icon.currentVersionId && idx === icon.history.length - 1);
                return (
                  <div
                    key={ver.versionId}
                    className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-[11.5px] ${
                      isActive
                        ? 'border-accent/40 bg-accent-soft/50'
                        : 'border-border bg-surface'
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      {ver.svg ? (
                        <IconPreviewGraphic
                          svg={ver.svg}
                          isRasterDataUri={ver.isRasterDataUri}
                          size={18}
                          primaryColor={primaryColor}
                          accentColor={accentColor}
                        />
                      ) : null}
                      <span className="truncate font-mono text-[11px] text-foreground">
                        {ver.versionId.slice(0, 12)}
                      </span>
                    </div>
                    {isActive ? (
                      <span className="rounded bg-accent/15 px-1.5 py-0.5 text-[10.5px] font-medium text-accent">
                        {wt('wb.icon.currentTag')}
                      </span>
                    ) : (
                      <Button
                        variant="ghost"
                        size="xs"
                        disabled={locked || busy || isItemLocked}
                        onClick={() => void onRestoreVersion(icon.name, ver.versionId)}
                        className="h-6 px-2 text-[11px]"
                      >
                        {wt('wb.icon.useVersion')}
                      </Button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}

        <div className="space-y-2.5 border-t border-border pt-3">
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-foreground">
              <Icon icon="lucide:message-circle" className="h-3.5 w-3.5 text-accent" />
              {wt('wb.common.comments')}
              {itemComments.length > 0 ? (
                <span className="rounded-full bg-surface-elevated px-1.5 py-0.2 font-mono text-[10.5px] text-muted-foreground">
                  {itemComments.length}
                </span>
              ) : null}
            </span>
            {onOpenCommentsDrawer && itemComments.length > 0 ? (
              <button
                type="button"
                onClick={onOpenCommentsDrawer}
                className="cursor-pointer text-[11.5px] font-medium text-accent hover:underline"
              >
                {wt('wb.common.openDrawer')}
              </button>
            ) : null}
          </div>

          {itemComments.length === 0 ? (
            <p className="text-[11.5px] text-muted-foreground">{wt('wb.common.noComments')}</p>
          ) : (
            <div className="space-y-1.5">
              {itemComments.map((comment) => {
                const highlighted = comment.id === highlightedCommentId;
                return (
                  <div
                    key={comment.id}
                    className={`rounded-lg border p-2.5 text-[12px] ${
                      highlighted
                        ? 'border-accent bg-accent-soft'
                        : 'border-border bg-surface-elevated/65'
                    } ${comment.status === 'resolved' ? 'opacity-60' : ''}`}
                  >
                    <p className="whitespace-pre-wrap text-foreground">{comment.body}</p>
                  </div>
                );
              })}
            </div>
          )}

          <form onSubmit={handleSubmitComment} className="space-y-2">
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
      </div>
    </aside>
  );
};
