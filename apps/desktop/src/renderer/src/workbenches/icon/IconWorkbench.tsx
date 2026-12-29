import { isIconLocked } from '@antielement/shared';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '@iconify/react';
import { Button } from '../../components/ui/button';
import {
  copyTextToClipboard,
  countOpenItemComments,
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
  buildIconStarterPrompt,
  parseVersionObject,
  type NormalizedIconVersion,
  deriveIconNameFromFilename,
  normalizeIconPayload,
  type IconPreviewSize,
  type IconStyleKind,
  type IconSurfaceMode,
} from './iconHelpers';
import {
  CandidateReviewStage,
  getIconSurfaceClass,
  IconPreviewGraphic,
} from './CandidateReviewStage';
import { IconInspectorDrawer } from './IconInspectorDrawer';
import { IconStudioToolbar } from './IconStudioToolbar';

export const IconWorkbench: React.FC<CustomWorkbenchProps> = ({
  project,
  detail,
  locked,
  busy = false,
  highlightedCommentId,
  onInvokeDomainOp,
  onToggleItemLock,
  onCreateItemComment,
  onOpenCommentsDrawer,
  onNotify,
}) => {
  const { wt } = useWorkbenchText();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const payload = useMemo(() => normalizeIconPayload(detail.payload), [detail.payload]);
  const lockedItems = useMemo(() => getLockedItemSet(detail.locks), [detail.locks]);
  const iconsByName = useMemo(
    () => new Map(payload.icons.map((item) => [item.name, item])),
    [payload.icons],
  );

  const [search, setSearch] = useState('');
  const [styleFilter, setStyleFilter] = useState<IconStyleKind | 'all'>('all');
  const [previewSize, setPreviewSize] = useState<IconPreviewSize>(32);
  const [primaryColor, setPrimaryColor] = useState('#111318');
  const [accentColor, setAccentColor] = useState('#c86446');
  const [surfaceMode, setSurfaceMode] = useState<IconSurfaceMode>('light');
  const [showKeylineGrid, setShowKeylineGrid] = useState(false);
  const [selectedIconName, setSelectedIconName] = useState<string | null>(null);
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
    if (highlighted?.anchor.itemKey && iconsByName.has(highlighted.anchor.itemKey)) {
      setSelectedIconName(highlighted.anchor.itemKey);
    }
  }, [detail.comments, highlightedCommentId, iconsByName]);

  const filteredIcons = useMemo(() => {
    const query = search.trim().toLowerCase();
    return payload.icons.filter((item) => {
      if (styleFilter !== 'all' && item.style !== styleFilter) {
        return false;
      }
      if (query && !item.name.toLowerCase().includes(query)) {
        return false;
      }
      return true;
    });
  }, [payload.icons, search, styleFilter]);

  const activeIcon = useMemo(() => {
    if (selectedIconName && iconsByName.has(selectedIconName)) {
      return iconsByName.get(selectedIconName) ?? null;
    }
    return filteredIcons[0] ?? payload.icons[0] ?? null;
  }, [selectedIconName, iconsByName, filteredIcons, payload.icons]);

  const [previews, setPreviews] = useState<Map<string, NormalizedIconVersion>>(new Map());
  useEffect(() => {
    if (!activeIcon?.history.some(v => !v.svg)) return;
    let cancelled = false;
    void onInvokeDomainOp<{ versions: unknown[] }>('icon-ops', {
      op: 'history', name: activeIcon.name,
    }).then(({ versions }) => {
      if (cancelled) return;
      const byId = new Map<string, NormalizedIconVersion>();
      for (const raw of versions) {
        const version = parseVersionObject(raw, activeIcon.name, activeIcon.style, '');
        if (version) byId.set(version.versionId, version);
      }
      setPreviews(byId);
    }).catch(err => {
      if (!cancelled) setErrorState({ message: formatWorkbenchError(err) });
    });
    return () => { cancelled = true; };
  }, [activeIcon, onInvokeDomainOp]);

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

  const handleImportSvgFiles = async (fileList: FileList | File[]) => {
    if (locked) return;
    const svgFiles = Array.from(fileList).filter(
      (f) => f.name.toLowerCase().endsWith('.svg') || f.type === 'image/svg+xml',
    );
    if (svgFiles.length === 0) return;

    await runGuarded(async () => {
      const imported: Array<{ name: string; svg: string }> = [];
      for (const file of svgFiles) {
        const rawText = await readFileAsText(file);
        const clean = sanitizeSvgMarkup(rawText);
        if (clean) {
          imported.push({
            name: deriveIconNameFromFilename(file.name),
            svg: clean,
          });
        }
      }
      if (imported.length === 0) {
        throw new Error('No valid <svg> vector files found.');
      }

      await onInvokeDomainOp('icon-ops', {
        op: 'import-svgs',
        icons: imported,
      });

      if (imported[0]) {
        setSelectedIconName(imported[0].name);
      }
      onNotify?.(wt('wb.icon.importedCount', { count: imported.length }));
    });
  };

  const handleApproveChanges = async (changes: Array<{ name: string; versionId: string }>) => {
    if (locked || changes.length === 0) return;
    await runGuarded(async () => {
      await onInvokeDomainOp('icon-ops', {
        op: 'select',
        expectedRevision: payload.revision,
        changes,
      });
      onNotify?.(wt('wb.icon.approvedToast', { count: changes.length }));
    });
  };

  const handleRestoreVersion = async (iconName: string, versionId: string) => {
    if (locked || isIconLocked(iconName, lockedItems)) return;
    await runGuarded(async () => {
      await onInvokeDomainOp('icon-ops', {
        op: 'select',
        expectedRevision: payload.revision,
        changes: [{ name: iconName, versionId }],
      });
      onNotify?.(wt('wb.icon.rolledBackToast', { name: iconName }));
    });
  };

  const handleExportZip = async () => {
    await runGuarded(async () => {
      const res = await onInvokeDomainOp('icon-ops', {
        op: 'export',
        expectedRevision: payload.revision,
      });
      const outcome = handleExportOpResult(res, `${detail.meta.id}-icons.zip`);
      if (outcome.savedPath) {
        onNotify?.(wt('wb.common.exportedTo', { path: outcome.savedPath }));
      } else {
        onNotify?.(wt('wb.common.exportReady'));
      }
    });
  };

  const handleCopyPrompt = async () => {
    const prompt = buildIconStarterPrompt(
      project.name,
      project.id,
      detail.meta.id,
      styleFilter === 'all' ? payload.style : styleFilter,
    );
    const ok = await copyTextToClipboard(prompt);
    if (ok) {
      setCopiedPrompt(true);
      onNotify?.(wt('wb.common.copiedPrompt'));
      window.setTimeout(() => setCopiedPrompt(false), 2000);
    }
  };

  const surfaceClass = getIconSurfaceClass(surfaceMode);
  const effectivePrimaryColor =
    surfaceMode === 'dark' && primaryColor.toLowerCase() === '#111318'
      ? '#f3f5f8'
      : primaryColor;
  const isEmpty = payload.icons.length === 0 && payload.candidates.length === 0;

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
        if (e.dataTransfer.files?.length) {
          void handleImportSvgFiles(e.dataTransfer.files);
        }
      }}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept=".svg,image/svg+xml"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) {
            void handleImportSvgFiles(e.target.files);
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

      <IconStudioToolbar
        search={search}
        styleFilter={styleFilter}
        revision={payload.revision}
        previewSize={previewSize}
        primaryColor={primaryColor}
        accentColor={accentColor}
        surfaceMode={surfaceMode}
        showKeylineGrid={showKeylineGrid}
        hasIcons={payload.icons.length > 0}
        locked={locked}
        busy={effectiveBusy}
        onChangeSearch={setSearch}
        onChangeStyleFilter={setStyleFilter}
        onChangePreviewSize={setPreviewSize}
        onChangePrimaryColor={setPrimaryColor}
        onChangeAccentColor={setAccentColor}
        onChangeSurfaceMode={setSurfaceMode}
        onChangeKeylineGrid={setShowKeylineGrid}
        onClickUpload={() => fileInputRef.current?.click()}
        onClickExport={() => void handleExportZip()}
      />

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <div className="ae-scroll-y min-h-0 flex-1 p-5">
          <CandidateReviewStage
            candidates={payload.candidates}
            iconsByName={iconsByName}
            lockedItems={lockedItems}
            locked={locked}
            busy={effectiveBusy}
            primaryColor={primaryColor}
            accentColor={accentColor}
            surfaceMode={surfaceMode}
            onApproveChanges={handleApproveChanges}
            onRollbackIcon={handleRestoreVersion}
          />

          {isEmpty ? (
            <div className="mx-auto my-8 flex max-w-lg flex-col items-center rounded-2xl border border-dashed border-border-strong bg-surface p-8 text-center">
              <div className="mb-3 inline-flex h-12 w-12 items-center justify-center rounded-2xl border border-border bg-surface-elevated text-accent">
                <Icon icon="heroicons:squares-2x2" className="h-6 w-6" />
              </div>
              <h3 className="text-[15px] font-semibold text-foreground">
                {wt('wb.icon.emptyTitle')}
              </h3>
              <p className="mt-1.5 text-[13px] leading-relaxed text-muted-foreground">
                {wt('wb.icon.emptyDesc')}
              </p>
              <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                <Button
                  variant="primary"
                  size="sm"
                  disabled={locked || effectiveBusy}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Icon icon="heroicons:arrow-up-tray" className="h-4 w-4" />
                  {wt('wb.icon.uploadSvgs')}
                </Button>
                <Button variant="default" size="sm" onClick={() => void handleCopyPrompt()}>
                  <Icon
                    icon={copiedPrompt ? 'heroicons:check' : 'lucide:sparkles'}
                    className="h-4 w-4 text-accent"
                  />
                  {copiedPrompt ? wt('wb.common.copiedPrompt') : wt('wb.common.copyPrompt')}
                </Button>
              </div>
            </div>
          ) : filteredIcons.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-border p-10 text-center text-[13px] text-muted-foreground">
              {wt('wb.icon.noMatch')}
            </div>
          ) : (
            <div
              className="grid gap-3"
              style={{
                gridTemplateColumns: `repeat(auto-fill, minmax(${Math.max(118, previewSize + 68)}px, 1fr))`,
              }}
            >
              {filteredIcons.map((item) => {
                const isSelected = activeIcon?.name === item.name;
                const isItemLocked = isIconLocked(item.name, lockedItems);
                const openComments = countOpenItemComments(detail.comments, 'icon', item.name);

                return (
                  <button
                    key={item.name}
                    type="button"
                    onClick={() => setSelectedIconName(item.name)}
                    className={`group relative flex cursor-pointer flex-col items-center rounded-xl border p-3 text-center transition-all ${
                      isSelected
                        ? 'border-accent bg-accent-soft/40 shadow-[0_0_0_1px_var(--ae-accent)]'
                        : 'border-border bg-surface hover:border-border-strong'
                    }`}
                  >
                    <div className="absolute top-2 right-2 flex items-center gap-1">
                      {isItemLocked ? (
                        <span className="inline-flex h-4.5 w-4.5 items-center justify-center rounded-full bg-surface-elevated text-accent">
                          <Icon icon="lucide:lock" className="h-2.5 w-2.5" />
                        </span>
                      ) : null}
                      {openComments > 0 ? (
                        <span className="inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-accent px-1 font-mono text-[10px] font-bold text-white">
                          {openComments}
                        </span>
                      ) : null}
                    </div>

                    <div
                      className={`flex min-h-[76px] w-full items-center justify-center rounded-lg border p-3 ${surfaceClass}`}
                    >
                      <IconPreviewGraphic
                        svg={item.currentSvg}
                        isRasterDataUri={item.isRasterDataUri}
                        size={previewSize}
                        primaryColor={effectivePrimaryColor}
                        accentColor={accentColor}
                        showKeylineGrid={showKeylineGrid}
                      />
                    </div>

                    <span className="mt-2 w-full truncate font-mono text-[11.5px] font-medium text-foreground">
                      {item.name}
                    </span>
                    <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
                      {item.style}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {activeIcon ? (
          <IconInspectorDrawer
            icon={{ ...activeIcon, history: activeIcon.history.map(v => previews.get(v.versionId) ?? v) }}
            isItemLocked={isIconLocked(activeIcon.name, lockedItems)}
            locked={locked}
            busy={effectiveBusy}
            primaryColor={primaryColor}
            accentColor={accentColor}
            surfaceMode={surfaceMode}
            showKeylineGrid={showKeylineGrid}
            comments={detail.comments}
            highlightedCommentId={highlightedCommentId}
            onToggleLock={async (name) => {
              await runGuarded(() => onToggleItemLock(name));
            }}
            onRestoreVersion={handleRestoreVersion}
            onAddComment={async (name, text) => {
              await onCreateItemComment(
                {
                  kind: 'icon',
                  itemKey: name,
                  label: name,
                  xRatio: 0.5,
                  yRatio: 0.5,
                },
                text,
              );
            }}
            onOpenCommentsDrawer={onOpenCommentsDrawer}
            onNotify={onNotify}
          />
        ) : null}
      </div>
    </div>
  );
};
