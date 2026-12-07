import React, { useState } from 'react';
import { Icon } from '@iconify/react';
import type { CommentItem } from '@antielement/shared';
import { useI18n } from '../i18n';
import { Button } from './ui/button';

interface NotesDrawerProps {
  projectId: string;
  artifactId: string;
  artifactTitle: string;
  comments: CommentItem[];
  highlightedCommentId: string | null;
  onClose: () => void;
  onSelectComment: (comment: CommentItem) => void;
  onToggleCommentStatus: (comment: CommentItem) => Promise<void>;
  onDeleteComment: (commentId: string) => Promise<void>;
}

export const NotesDrawer: React.FC<NotesDrawerProps> = ({
  projectId,
  artifactId,
  artifactTitle,
  comments,
  highlightedCommentId,
  onClose,
  onSelectComment,
  onToggleCommentStatus,
  onDeleteComment,
}) => {
  const { t } = useI18n();
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [busyCommentId, setBusyCommentId] = useState<string | null>(null);

  const openCount = comments.filter((c) => c.status === 'open').length;

  const handleCopyCommentsForAgy = async () => {
    const targetComments = comments.filter((c) => c.status === 'open');
    const source = targetComments.length > 0 ? targetComments : comments;
    if (source.length === 0) {
      return;
    }
    const lines = source.map((c, idx) => {
      const target = c.anchor.dcId
        ? `#${c.anchor.dcId}`
        : c.anchor.selector || `${Math.round(c.anchor.xRatio * 100)}%,${Math.round(c.anchor.yRatio * 100)}%`;
      const frame = c.anchor.frameId || 'canvas';
      return `${idx + 1}. [${frame} · ${target}] ${c.body}`;
    });
    const promptText = [
      t('notes.copyPromptHeader', { projectId, artifactId }),
      '',
      ...lines,
      '',
      t('notes.copyPromptFooter'),
    ].join('\n');

    try {
      await navigator.clipboard.writeText(promptText);
      setCopiedPrompt(true);
      window.setTimeout(() => setCopiedPrompt(false), 1800);
    } catch {
      // Ignore clipboard failure in headless contexts.
    }
  };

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
            <span className="rounded-md bg-surface-elevated px-2 py-0.5 text-[11.5px] font-medium tabular-nums text-muted-foreground">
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
          className="h-8 w-8 rounded-lg"
          onClick={onClose}
          aria-label={t('notes.closeAria')}
        >
          <Icon icon="heroicons:x-mark" className="h-4.5 w-4.5" />
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {comments.length > 0 ? (
          <div className="mb-3 flex items-center justify-between gap-2 rounded-xl border border-border bg-surface p-3">
            <span className="text-[12.5px] text-muted-foreground">
              {t('notes.syncedSummary', {
                count: comments.length,
                unit:
                  comments.length === 1
                    ? t('notes.commentSingular')
                    : t('notes.commentPlural'),
              })}
            </span>
            <Button
              variant="primary"
              size="xs"
              disabled={comments.length === 0}
              onClick={() => void handleCopyCommentsForAgy()}
            >
              {copiedPrompt ? (
                <>
                  <Icon icon="heroicons:check" className="h-3.5 w-3.5" />
                  {t('common.copied')}
                </>
              ) : (
                <>
                  <Icon icon="heroicons:paper-airplane" className="h-3.5 w-3.5" />
                  {t('notes.copyForAgy')}
                </>
              )}
            </Button>
          </div>
        ) : null}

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
        ) : (
          <div className="space-y-3">
            {comments.map((comment, idx) => {
              const isActive = comment.id === highlightedCommentId;
              const isResolved = comment.status === 'resolved';
              const anchorTag = `${comment.anchor.frameId || 'canvas'}${
                comment.anchor.dcId ? ` · #${comment.anchor.dcId}` : ''
              }`;

              return (
                <div
                  key={comment.id}
                  onClick={() => onSelectComment(comment)}
                  className={`cursor-pointer rounded-xl border p-3.5 transition-colors ${
                    isActive
                      ? 'border-accent/60 bg-accent-soft'
                      : 'border-border bg-surface hover:border-border-strong'
                  } ${isResolved ? 'opacity-65' : ''}`}
                >
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-accent px-1 font-mono text-[11px] font-bold text-white">
                        {idx + 1}
                      </span>
                      <span className="truncate font-mono text-[12px] text-accent">
                        {anchorTag}
                      </span>
                    </div>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                        isResolved
                          ? 'bg-surface-hover text-muted-foreground'
                          : 'bg-accent-soft text-accent'
                      }`}
                    >
                      {isResolved ? t('notes.statusResolved') : t('notes.statusOpen')}
                    </span>
                  </div>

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
