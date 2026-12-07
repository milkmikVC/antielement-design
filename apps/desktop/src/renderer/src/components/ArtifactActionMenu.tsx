import React, { useEffect, useRef, useState } from 'react';
import { Icon } from '@iconify/react';
import type { ArtifactMeta, ProjectManifest } from '@antielement/shared';
import { sanitizeErrorForUser } from '../lib/errorSanitizer';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';

export interface ArtifactActionEntry {
  project: ProjectManifest;
  artifact: ArtifactMeta;
}

interface ArtifactActionMenuProps {
  project: ProjectManifest;
  artifact: ArtifactMeta;
  projects: ProjectManifest[];
  busy?: boolean;
  variant?: 'card' | 'row';
  onTogglePin: () => Promise<void> | void;
  onToggleLock: () => Promise<void> | void;
  onOpenRename: () => void;
  onDuplicate: () => Promise<void> | void;
  onCopyId: () => Promise<void> | void;
  onMoveToProject: (targetProjectId: string) => Promise<void> | void;
  onOpenDelete: () => void;
}

export const ArtifactActionMenu: React.FC<ArtifactActionMenuProps> = ({
  project,
  artifact,
  projects,
  busy = false,
  variant = 'card',
  onTogglePin,
  onToggleLock,
  onOpenRename,
  onDuplicate,
  onCopyId,
  onMoveToProject,
  onOpenDelete,
}) => {
  const [open, setOpen] = useState(false);
  const [menuView, setMenuView] = useState<'main' | 'move'>('main');

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (!nextOpen) {
      setMenuView('main');
    }
  };

  useEffect(() => {
    if (!open || menuView !== 'main') {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) {
        return;
      }
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || target?.isContentEditable) {
        return;
      }
      const key = e.key.toLowerCase();
      if (key === 'p') {
        e.preventDefault();
        setOpen(false);
        void onTogglePin();
      } else if (key === 'l') {
        e.preventDefault();
        setOpen(false);
        void onToggleLock();
      } else if (key === 'r' && !artifact.locked) {
        e.preventDefault();
        setOpen(false);
        onOpenRename();
      } else if (key === 'c') {
        e.preventDefault();
        setOpen(false);
        void onCopyId();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, menuView, artifact.locked, onTogglePin, onToggleLock, onOpenRename, onCopyId]);

  const itemClass =
    'flex w-full cursor-pointer items-center justify-between rounded-[10px] px-2.5 py-2 text-[13.5px] font-normal text-foreground transition-colors hover:bg-black/[0.055] disabled:pointer-events-none disabled:opacity-45';

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="Artifact actions"
          title="More actions"
          onClick={(e) => e.stopPropagation()}
          className={
            variant === 'card'
              ? `inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-[10px] border border-border-strong bg-surface/95 text-foreground shadow-xs backdrop-blur-xs transition-all hover:bg-surface ${
                  open
                    ? 'opacity-100 ring-1 ring-black/[0.06]'
                    : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
                }`
              : `inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-[9px] border transition-colors ${
                  open
                    ? 'border-border-strong bg-surface text-foreground shadow-2xs'
                    : 'border-transparent text-muted-foreground hover:border-border hover:bg-surface hover:text-foreground'
                }`
          }
        >
          <Icon icon="lucide:ellipsis" className="h-4 w-4" />
        </button>
      </PopoverTrigger>

      <PopoverContent
        align="end"
        sideOffset={6}
        onClick={(e) => e.stopPropagation()}
        className="w-[224px] rounded-[16px] border-border-strong bg-surface/98 p-1.5 shadow-[var(--ae-shadow-pop)]"
      >
          {menuView === 'main' ? (
            <div role="menu" aria-label="Artifact options" className="space-y-0.5">
              <button
                type="button"
                role="menuitem"
                disabled={busy}
                onClick={() => {
                  handleOpenChange(false);
                  void onTogglePin();
                }}
                className={itemClass}
              >
                <span className="flex items-center gap-2.5">
                  <Icon
                    icon={artifact.pinned ? 'lucide:pin-off' : 'lucide:pin'}
                    className="h-4 w-4 shrink-0 text-foreground"
                  />
                  <span>{artifact.pinned ? 'Unpin' : 'Pin'}</span>
                </span>
                <span className="text-[12px] font-medium text-subtle-foreground">P</span>
              </button>

              <button
                type="button"
                role="menuitem"
                disabled={busy}
                onClick={() => {
                  handleOpenChange(false);
                  void onToggleLock();
                }}
                className={itemClass}
              >
                <span className="flex items-center gap-2.5">
                  <Icon
                    icon={artifact.locked ? 'lucide:lock-open' : 'lucide:lock'}
                    className={`h-4 w-4 shrink-0 ${artifact.locked ? 'text-amber-600' : 'text-foreground'}`}
                  />
                  <span>{artifact.locked ? 'Unlock' : 'Lock'}</span>
                </span>
                <span className="text-[12px] font-medium text-subtle-foreground">L</span>
              </button>

              <button
                type="button"
                role="menuitem"
                disabled={busy || Boolean(artifact.locked)}
                title={artifact.locked ? 'Unlock artifact first' : undefined}
                onClick={() => {
                  handleOpenChange(false);
                  onOpenRename();
                }}
                className={itemClass}
              >
                <span className="flex items-center gap-2.5">
                  <Icon icon="lucide:pencil" className="h-4 w-4 shrink-0 text-foreground" />
                  <span>Rename</span>
                </span>
                <span className="text-[12px] font-medium text-subtle-foreground">R</span>
              </button>

              <button
                type="button"
                role="menuitem"
                disabled={busy}
                onClick={() => {
                  handleOpenChange(false);
                  void onDuplicate();
                }}
                className={itemClass}
              >
                <span className="flex items-center gap-2.5">
                  <Icon icon="lucide:copy" className="h-4 w-4 shrink-0 text-foreground" />
                  <span>Duplicate</span>
                </span>
              </button>

              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  handleOpenChange(false);
                  void onCopyId();
                }}
                className={itemClass}
              >
                <span className="flex items-center gap-2.5">
                  <Icon icon="lucide:link-2" className="h-4 w-4 shrink-0 text-foreground" />
                  <span>Copy ID</span>
                </span>
                <span className="text-[12px] font-medium text-subtle-foreground">C</span>
              </button>

              <button
                type="button"
                role="menuitem"
                disabled={busy}
                onClick={() => setMenuView('move')}
                className={itemClass}
              >
                <span className="flex items-center gap-2.5">
                  <Icon icon="lucide:forward" className="h-4 w-4 shrink-0 text-foreground" />
                  <span>Move to</span>
                </span>
                <Icon icon="heroicons:chevron-right" className="h-3.5 w-3.5 text-subtle-foreground" />
              </button>

              <div className="my-1.5 h-px bg-border" />

              <button
                type="button"
                role="menuitem"
                disabled={busy || Boolean(artifact.locked)}
                title={artifact.locked ? 'Unlock artifact first' : undefined}
                onClick={() => {
                  handleOpenChange(false);
                  onOpenDelete();
                }}
                className="flex w-full cursor-pointer items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-[13.5px] font-normal text-danger transition-colors hover:bg-danger-soft disabled:pointer-events-none disabled:opacity-45"
              >
                <Icon icon="lucide:trash-2" className="h-4 w-4 shrink-0" />
                <span>Delete</span>
              </button>
            </div>
          ) : (
            <div className="space-y-1">
              <button
                type="button"
                onClick={() => setMenuView('main')}
                className="flex w-full cursor-pointer items-center gap-1.5 rounded-[10px] border-b border-border/80 px-2 py-1.5 text-[12.5px] font-medium text-muted-foreground transition-colors hover:bg-black/[0.045] hover:text-foreground"
              >
                <Icon icon="heroicons:chevron-left" className="h-3.5 w-3.5" />
                <span>Move to project</span>
              </button>

              <div className="max-h-56 space-y-0.5 overflow-y-auto pt-0.5">
                {projects.map((targetProject) => {
                  const isCurrent = targetProject.id === project.id;
                  return (
                    <button
                      key={targetProject.id}
                      type="button"
                      disabled={isCurrent || busy}
                      onClick={() => {
                        handleOpenChange(false);
                        void onMoveToProject(targetProject.id);
                      }}
                      className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[10px] px-2.5 py-2 text-left text-[13px] text-foreground transition-colors hover:bg-black/[0.055] disabled:cursor-default disabled:opacity-55 disabled:hover:bg-transparent"
                    >
                      <span className="truncate">{targetProject.name}</span>
                      {isCurrent ? (
                        <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-muted-foreground">
                          <Icon icon="heroicons:check" className="h-3.5 w-3.5" />
                          Current
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>

              {projects.length <= 1 ? (
                <div className="px-2.5 py-1.5 text-[11.5px] text-muted-foreground">
                  Create another project to move this artifact.
                </div>
              ) : null}
            </div>
          )}
        </PopoverContent>
      </Popover>
  );
};

interface RenameArtifactDialogProps {
  entry: ArtifactActionEntry | null;
  onClose: () => void;
  onRename: (projectId: string, artifact: ArtifactMeta, nextTitle: string) => Promise<void>;
}

export const RenameArtifactDialog: React.FC<RenameArtifactDialogProps> = ({
  entry,
  onClose,
  onRename,
}) => {
  const [title, setTitle] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!entry) {
      return;
    }
    setTitle(entry.artifact.title);
    setError(null);
    setSubmitting(false);
    const frame = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [entry]);

  useEffect(() => {
    if (!entry) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [entry, submitting, onClose]);

  if (!entry) {
    return null;
  }

  const trimmed = title.trim();
  const unchanged = trimmed === entry.artifact.title;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || !trimmed || unchanged) {
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onRename(entry.project.id, entry.artifact, trimmed);
      onClose();
    } catch (err) {
      console.error('Failed to rename artifact:', err);
      setError(sanitizeErrorForUser(err, 'rename-artifact').message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="ae-rename-artifact-title"
      onClick={() => {
        if (!submitting) {
          onClose();
        }
      }}
      className="ae-fade-in fixed inset-0 z-50 flex items-center justify-center bg-black/25 p-4 backdrop-blur-xs"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="ae-dialog-in w-full max-w-[400px] rounded-2xl border border-border-strong bg-surface p-5 text-foreground shadow-[0_24px_64px_rgba(17,19,24,0.18)]"
      >
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2
            id="ae-rename-artifact-title"
            className="text-[15px] font-semibold tracking-[-0.02em] text-foreground"
          >
            Rename Artifact
          </h2>
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 rounded-lg text-muted-foreground"
            disabled={submitting}
            onClick={onClose}
            aria-label="Close rename dialog"
          >
            <Icon icon="heroicons:x-mark" className="h-4 w-4" />
          </Button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3">
          <div>
            <label className="mb-1.5 block text-[12px] font-medium text-muted-foreground">
              Title in {entry.project.name}
            </label>
            <Input
              ref={inputRef}
              value={title}
              disabled={submitting}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Artifact title..."
            />
          </div>

          {error ? (
            <div className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-[12px] text-danger">
              {error}
            </div>
          ) : null}

          <div className="flex items-center justify-end gap-2 pt-1">
            <Button variant="ghost" disabled={submitting} onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={submitting || !trimmed || unchanged}
              className="bg-[#14161b] text-white hover:bg-[#232730]"
            >
              {submitting ? 'Saving...' : 'Save'}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
};

interface DeleteArtifactDialogProps {
  entry: ArtifactActionEntry | null;
  onClose: () => void;
  onDelete: (projectId: string, artifact: ArtifactMeta) => Promise<void>;
}

export const DeleteArtifactDialog: React.FC<DeleteArtifactDialogProps> = ({
  entry,
  onClose,
  onDelete,
}) => {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!entry) {
      return;
    }
    setError(null);
    setSubmitting(false);
  }, [entry]);

  useEffect(() => {
    if (!entry) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [entry, submitting, onClose]);

  if (!entry) {
    return null;
  }

  const handleConfirm = async () => {
    if (submitting) {
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onDelete(entry.project.id, entry.artifact);
      onClose();
    } catch (err) {
      console.error('Failed to delete artifact:', err);
      setError(sanitizeErrorForUser(err, 'delete-artifact').message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="ae-delete-artifact-title"
      aria-describedby="ae-delete-artifact-desc"
      onClick={() => {
        if (!submitting) {
          onClose();
        }
      }}
      className="ae-fade-in fixed inset-0 z-50 flex items-center justify-center bg-black/25 p-4 backdrop-blur-xs"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="ae-dialog-in w-full max-w-[420px] rounded-2xl border border-border-strong bg-surface p-5 text-foreground shadow-[0_24px_64px_rgba(17,19,24,0.18)]"
      >
        <div className="flex items-start gap-3">
          <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-danger/20 bg-danger-soft text-danger">
            <Icon icon="lucide:trash-2" className="h-4.5 w-4.5" />
          </div>
          <div className="min-w-0 flex-1">
            <h2
              id="ae-delete-artifact-title"
              className="text-[15px] font-semibold tracking-[-0.02em] text-foreground"
            >
              Delete "{entry.artifact.title}"?
            </h2>
            <p
              id="ae-delete-artifact-desc"
              className="mt-1 text-[13px] leading-relaxed text-muted-foreground"
            >
              This permanently removes the artifact HTML and its canvas comments from{' '}
              <span className="font-medium text-foreground">{entry.project.name}</span>. This action cannot be undone.
            </p>
          </div>
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 shrink-0 rounded-lg text-muted-foreground"
            disabled={submitting}
            onClick={onClose}
            aria-label="Close delete dialog"
          >
            <Icon icon="heroicons:x-mark" className="h-4 w-4" />
          </Button>
        </div>

        {error ? (
          <div className="mt-3 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-[12px] text-danger">
            {error}
          </div>
        ) : null}

        <div className="mt-5 flex items-center justify-end gap-2">
          <Button variant="ghost" disabled={submitting} onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" disabled={submitting} onClick={() => void handleConfirm()}>
            {submitting ? 'Deleting...' : 'Delete'}
          </Button>
        </div>
      </div>
    </div>
  );
};
