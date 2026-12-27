import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '@iconify/react';
import { Button } from '../../components/ui/button';
import {
  copyTextToClipboard,
  findHighlightedComment,
  formatWorkbenchError,
  getItemComments,
  getLockedItemSet,
  handleExportOpResult,
  isRecord,
  readFileAsText,
  triggerBrowserDownload,
  type CustomWorkbenchProps,
} from '../sharedWorkbenchTypes';
import { useWorkbenchText } from '../workbenchMessages';
import { generateClientColorRamp } from './paletteColorMath';
import {
  buildPaletteStarterPrompt,
  buildPaletteSummary,
  createStarterPalettePayload,
  exportPaletteAsCssVariables,
  exportPaletteAsTailwindV4Theme,
  normalizePalettePayload,
  parseImportedPaletteText,
  serializePalettePayload,
  type NormalizedPalettePayload,
  type PaletteRampRole,
  type SemanticTokenKey,
} from './paletteHelpers';
import { ColorRampEditor } from './ColorRampEditor';
import { PaletteStudioToolbar, SwatchInspectorBar } from './PaletteStudioToolbar';
import { SemanticContrastAndPreview } from './SemanticContrastAndPreview';

export const PaletteWorkbench: React.FC<CustomWorkbenchProps> = ({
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
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const payload = useMemo(() => normalizePalettePayload(detail.payload), [detail.payload]);
  const lockedItems = useMemo(() => getLockedItemSet(detail.locks), [detail.locks]);

  const [colorFormat, setColorFormat] = useState<'hex' | 'oklch'>('hex');
  const [selectedSwatch, setSelectedSwatch] = useState<{
    itemKey: string;
    label: string;
    hex: string;
  } | null>(null);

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
    if (highlighted?.anchor.itemKey) {
      const key = highlighted.anchor.itemKey;
      setSelectedSwatch({
        itemKey: key,
        label: highlighted.anchor.label || key,
        hex: '#c86446',
      });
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

  const commitNormalizedPayload = async (next: NormalizedPalettePayload) => {
    const serialized = serializePalettePayload(next);
    await onSavePayload(serialized, buildPaletteSummary(next));
  };

  const handleCreateStarter = async () => {
    if (locked) return;
    await runGuarded(async () => {
      const starterRaw = createStarterPalettePayload('#c86446');
      const normalized = normalizePalettePayload(starterRaw);
      await onSavePayload(starterRaw, buildPaletteSummary(normalized));
    });
  };

  const handleRegenerateRamp = async (rampId: string, seedHex: string) => {
    if (locked || lockedItems.has(`ramp:${rampId}`)) return;
    await runGuarded(async () => {
      let swatches: Record<string, string> | null = null;
      try {
        const res = await onInvokeDomainOp('palette-ops', {
          op: 'generate-ramp',
          rampId,
          seed: seedHex,
        });
        if (isRecord(res) && isRecord(res.swatches)) {
          const parsed: Record<string, string> = {};
          for (const [k, v] of Object.entries(res.swatches)) {
            if (typeof v === 'string') parsed[k] = v;
          }
          if (Object.keys(parsed).length > 0) {
            swatches = parsed;
          }
        } else if (isRecord(res) && (Array.isArray(res.ramps) || isRecord(res.payload))) {
          const rampObj = payload.ramps.find((r) => r.id === rampId);
          onNotify?.(wt('wb.palette.rampGeneratedToast', { name: rampObj?.name ?? rampId }));
          return;
        }
      } catch {
        // Fall back to deterministic client OKLCH generator
      }

      const nextSwatches = swatches ?? generateClientColorRamp(seedHex);
      const nextRamps = payload.ramps.map((r) =>
        r.id === rampId ? { ...r, seed: seedHex, swatches: nextSwatches } : r,
      );
      const nextPayload: NormalizedPalettePayload = {
        ...payload,
        ramps: nextRamps,
        hasExplicitContent: true,
      };
      await commitNormalizedPayload(nextPayload);
      const rampObj = nextRamps.find((r) => r.id === rampId);
      onNotify?.(wt('wb.palette.rampGeneratedToast', { name: rampObj?.name ?? rampId }));
    });
  };

  const handleAddRamp = async (name: string, role: PaletteRampRole, seedHex: string) => {
    if (locked) return;
    await runGuarded(async () => {
      const baseSlug =
        name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '') || 'ramp';
      const id = payload.ramps.some((r) => r.id === baseSlug)
        ? `${baseSlug}-${payload.ramps.length + 1}`
        : baseSlug;
      const nextSwatches = generateClientColorRamp(seedHex);
      const nextPayload: NormalizedPalettePayload = {
        ...payload,
        ramps: [
          ...payload.ramps,
          {
            id,
            name,
            role,
            seed: seedHex,
            swatches: nextSwatches,
          },
        ],
        hasExplicitContent: true,
      };
      await commitNormalizedPayload(nextPayload);
      onNotify?.(wt('wb.palette.rampGeneratedToast', { name }));
    });
  };

  const handleUpdateSemanticToken = async (
    theme: 'light' | 'dark',
    tokenKey: SemanticTokenKey,
    hex: string,
  ) => {
    if (locked || lockedItems.has(`semantic.${theme}.${tokenKey}`)) return;
    await runGuarded(async () => {
      const nextPayload: NormalizedPalettePayload = {
        ...payload,
        semanticTokens: {
          ...payload.semanticTokens,
          [theme]: {
            ...payload.semanticTokens[theme],
            [tokenKey]: hex,
          },
        },
        hasExplicitContent: true,
      };
      await commitNormalizedPayload(nextPayload);
    });
  };

  const handleImportTokenFiles = async (fileList: FileList | File[]) => {
    if (locked) return;
    const files = Array.from(fileList).filter(
      (f) =>
        /\.(css|json|txt)$/i.test(f.name) ||
        f.type.includes('json') ||
        f.type.includes('css'),
    );
    const target = files[0] ?? Array.from(fileList)[0];
    if (!target) return;

    await runGuarded(async () => {
      const text = await readFileAsText(target);
      try {
        await onInvokeDomainOp('palette-ops', {
          op: 'import-tokens',
          fileName: target.name,
          content: text,
        });
      } catch {
        const parsedRaw = parseImportedPaletteText(text, payload);
        const normalized = normalizePalettePayload(parsedRaw);
        await onSavePayload(parsedRaw, buildPaletteSummary(normalized));
      }
      onNotify?.(wt('wb.palette.importedToast'));
    });
  };

  const handleCopyCssVars = async () => {
    const ok = await copyTextToClipboard(exportPaletteAsCssVariables(payload));
    if (ok) {
      onNotify?.(wt('wb.common.copied', { label: ':root CSS' }));
    }
  };

  const handleCopyTailwindTheme = async () => {
    const ok = await copyTextToClipboard(exportPaletteAsTailwindV4Theme(payload));
    if (ok) {
      onNotify?.(wt('wb.common.copied', { label: 'Tailwind v4 @theme' }));
    }
  };

  const handleExportZip = async () => {
    await runGuarded(async () => {
      try {
        const res = await onInvokeDomainOp('palette-ops', { op: 'export' });
        const outcome = handleExportOpResult(res, `${detail.meta.id}-tokens.zip`);
        if (outcome.savedPath) {
          onNotify?.(wt('wb.common.exportedTo', { path: outcome.savedPath }));
          return;
        }
        if (outcome.downloaded) {
          onNotify?.(wt('wb.common.exportReady'));
          return;
        }
      } catch {
        // Fallback direct CSS download
      }
      triggerBrowserDownload(
        `${detail.meta.id}-tokens.css`,
        exportPaletteAsCssVariables(payload),
        'text/css;charset=utf-8',
      );
      onNotify?.(wt('wb.common.exportReady'));
    });
  };

  const handleCopyPrompt = async () => {
    const prompt = buildPaletteStarterPrompt(project.name, project.id, detail.meta.id);
    const ok = await copyTextToClipboard(prompt);
    if (ok) {
      setCopiedPrompt(true);
      onNotify?.(wt('wb.common.copiedPrompt'));
      window.setTimeout(() => setCopiedPrompt(false), 2000);
    }
  };

  const selectedComments = selectedSwatch
    ? getItemComments(detail.comments, 'swatch', selectedSwatch.itemKey)
    : [];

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
          void handleImportTokenFiles(e.dataTransfer.files);
        }
      }}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept=".css,.json,text/css,application/json"
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) {
            void handleImportTokenFiles(e.target.files);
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

      <PaletteStudioToolbar
        artifactId={detail.meta.id}
        payload={payload}
        colorFormat={colorFormat}
        copiedPrompt={copiedPrompt}
        locked={locked}
        busy={effectiveBusy}
        onChangeColorFormat={setColorFormat}
        onCopyPrompt={() => void handleCopyPrompt()}
        onClickImport={() => fileInputRef.current?.click()}
        onCopyCssVars={() => void handleCopyCssVars()}
        onCopyTailwindTheme={() => void handleCopyTailwindTheme()}
        onExportZip={() => void handleExportZip()}
      />

      <div className="ae-scroll-y min-h-0 flex-1 space-y-4 p-5">
        {!payload.hasExplicitContent ? (
          <div className="mx-auto my-8 flex max-w-lg flex-col items-center rounded-2xl border border-dashed border-border-strong bg-surface p-8 text-center">
            <div className="mb-3 inline-flex h-12 w-12 items-center justify-center rounded-2xl border border-border bg-surface-elevated text-accent">
              <Icon icon="heroicons:swatch" className="h-6 w-6" />
            </div>
            <h3 className="text-[15px] font-semibold text-foreground">
              {wt('wb.palette.emptyTitle')}
            </h3>
            <p className="mt-1.5 text-[13px] leading-relaxed text-muted-foreground">
              {wt('wb.palette.emptyDesc')}
            </p>
            <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
              <Button
                variant="primary"
                size="sm"
                disabled={locked || effectiveBusy}
                onClick={() => void handleCreateStarter()}
              >
                <Icon icon="heroicons:swatch" className="h-4 w-4" />
                {wt('wb.palette.createStarter')}
              </Button>
              <Button
                variant="default"
                size="sm"
                disabled={locked || effectiveBusy}
                onClick={() => fileInputRef.current?.click()}
              >
                <Icon icon="heroicons:arrow-up-tray" className="h-4 w-4" />
                {wt('wb.palette.importTokens')}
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
            <ColorRampEditor
              ramps={payload.ramps}
              colorFormat={colorFormat}
              selectedSwatchKey={selectedSwatch?.itemKey ?? null}
              lockedItems={lockedItems}
              comments={detail.comments}
              locked={locked}
              busy={effectiveBusy}
              onSelectSwatch={(itemKey, label, hex) => setSelectedSwatch({ itemKey, label, hex })}
              onRegenerateRamp={handleRegenerateRamp}
              onAddRamp={handleAddRamp}
              onToggleRampLock={async (rampLockKey) => {
                await runGuarded(() => onToggleItemLock(rampLockKey));
              }}
              onNotify={onNotify}
            />

            {selectedSwatch ? (
              <SwatchInspectorBar
                swatch={selectedSwatch}
                isLocked={lockedItems.has(selectedSwatch.itemKey)}
                comments={selectedComments}
                highlightedCommentId={highlightedCommentId}
                locked={locked}
                busy={effectiveBusy}
                onToggleLock={() => runGuarded(() => onToggleItemLock(selectedSwatch.itemKey))}
                onAddComment={(text) =>
                  runGuarded(async () => {
                    await onCreateItemComment(
                      {
                        kind: 'swatch',
                        itemKey: selectedSwatch.itemKey,
                        label: selectedSwatch.label,
                        xRatio: 0.5,
                        yRatio: 0.5,
                      },
                      text,
                    );
                  })
                }
                onOpenCommentsDrawer={onOpenCommentsDrawer}
              />
            ) : null}

            <SemanticContrastAndPreview
              ramps={payload.ramps}
              semanticTokens={payload.semanticTokens}
              selectedSwatchKey={selectedSwatch?.itemKey ?? null}
              lockedItems={lockedItems}
              locked={locked}
              busy={effectiveBusy}
              onSelectToken={(itemKey, label, hex) => setSelectedSwatch({ itemKey, label, hex })}
              onUpdateSemanticToken={handleUpdateSemanticToken}
            />
          </>
        )}
      </div>
    </div>
  );
};
