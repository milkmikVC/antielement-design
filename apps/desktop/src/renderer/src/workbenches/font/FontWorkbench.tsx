import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '@iconify/react';
import { Button } from '../../components/ui/button';
import {
  copyTextToClipboard,
  findHighlightedComment,
  formatWorkbenchError,
  getLockedItemSet,
  handleExportOpResult,
  readFileAsBase64,
  type CustomWorkbenchProps,
} from '../sharedWorkbenchTypes';
import { useWorkbenchText } from '../workbenchMessages';
import {
  buildFontStarterPrompt,
  buildFontSummary,
  detectTabForGlyph,
  normalizeFontPayload,
  type GlyphCategoryTab,
} from './fontHelpers';
import { FontProvenanceToolbar, useDynamicFontFace } from './FontProvenanceToolbar';
import { TypeSpecimenStage } from './TypeSpecimenStage';
import { GlyphMatrixAndInspector } from './GlyphMatrixAndInspector';

const FONT_EXT_RE = /\.(woff2|woff|ttf|otf)$/i;

export const FontWorkbench: React.FC<CustomWorkbenchProps> = ({
  project,
  detail,
  daemonBaseUrl,
  daemonSessionToken,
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

  const payload = useMemo(
    () => normalizeFontPayload(detail.payload, detail.meta.title || 'Custom Font'),
    [detail.payload, detail.meta.title],
  );
  const lockedItems = useMemo(() => getLockedItemSet(detail.locks), [detail.locks]);

  const [selectedStyleId, setSelectedStyleId] = useState<string | null>(null);
  const [sampleText, setSampleText] = useState(payload.sampleText);
  const [fontSize, setFontSize] = useState(payload.fontSize);
  const [lineHeight, setLineHeight] = useState(payload.lineHeight);
  const [letterSpacing, setLetterSpacing] = useState(payload.letterSpacing);
  const [specimenDirty, setSpecimenDirty] = useState(false);
  const [darkPreview, setDarkPreview] = useState(false);

  const [activeTab, setActiveTab] = useState<GlyphCategoryTab>('upper');
  const [selectedChar, setSelectedChar] = useState('A');

  const [localBusy, setLocalBusy] = useState(false);
  const [errorState, setErrorState] = useState<{
    message: string;
    retry?: () => Promise<void>;
  } | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  const effectiveBusy = busy || localBusy;

  const previewFontStack = useDynamicFontFace(
    payload,
    project.id,
    detail.meta.id,
    daemonBaseUrl,
    daemonSessionToken,
  );

  useEffect(() => {
    setSampleText(payload.sampleText);
    setFontSize(payload.fontSize);
    setLineHeight(payload.lineHeight);
    setLetterSpacing(payload.letterSpacing);
    setSpecimenDirty(false);
  }, [
    detail.meta.id,
    payload.sampleText,
    payload.fontSize,
    payload.lineHeight,
    payload.letterSpacing,
  ]);

  useEffect(() => {
    const highlighted = findHighlightedComment(detail.comments, highlightedCommentId);
    if (highlighted?.anchor.itemKey && highlighted.anchor.itemKey.length > 0) {
      const ch = Array.from(highlighted.anchor.itemKey)[0];
      if (ch) {
        setSelectedChar(ch);
        setActiveTab(detectTabForGlyph(ch));
      }
      if (highlighted.anchor.variantKey) {
        const matchedStyle = payload.styles.find(
          (s) => s.styleName.toLowerCase() === highlighted.anchor.variantKey!.toLowerCase(),
        );
        if (matchedStyle) {
          setSelectedStyleId(matchedStyle.id);
        }
      }
    }
  }, [detail.comments, highlightedCommentId, payload.styles]);

  const activeStyle = useMemo(() => {
    if (selectedStyleId) {
      const found = payload.styles.find((s) => s.id === selectedStyleId);
      if (found) return found;
    }
    return payload.styles[0] ?? null;
  }, [payload.styles, selectedStyleId]);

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

  const handleImportFontFiles = async (fileList: FileList | File[]) => {
    if (locked) return;
    const validFiles = Array.from(fileList).filter((f) => FONT_EXT_RE.test(f.name));
    if (validFiles.length === 0) return;

    await runGuarded(async () => {
      for (const file of validFiles) {
        const contentBase64 = await readFileAsBase64(file);
        try {
          await onInvokeDomainOp('font-ops', {
            op: 'import-file',
            fileName: file.name,
            contentBase64,
          });
        } catch {
          const stem = file.name.replace(FONT_EXT_RE, '').trim() || 'Regular';
          const ext = (file.name.split('.').pop() || 'woff2').toLowerCase();
          const mime =
            ext === 'woff2'
              ? 'font/woff2'
              : ext === 'woff'
                ? 'font/woff'
                : ext === 'otf'
                  ? 'font/otf'
                  : 'font/ttf';
          const nextStyles = [
            ...payload.styles.map((s) => ({
              id: s.id,
              styleName: s.styleName,
              weight: s.weight,
              cssStyle: s.cssStyle,
              coveredChars: s.coveredChars,
              ...(s.woff2File ? { woff2File: s.woff2File } : {}),
              ...(s.ttfFile ? { ttfFile: s.ttfFile } : {}),
              ...(s.dataUri ? { dataUri: s.dataUri } : {}),
            })),
            {
              id: `imported-${Date.now()}`,
              styleName: stem,
              weight: /bold/i.test(stem) ? 700 : 400,
              cssStyle: /italic/i.test(stem) ? ('italic' as const) : ('normal' as const),
              woff2File: file.name,
              dataUri: `data:${mime};base64,${contentBase64}`,
              coveredChars: Array.from(
                'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!?.,:;-()',
              ),
            },
          ];
          const nextRaw: Record<string, unknown> = {
            ...payload.raw,
            family: payload.family,
            styles: nextStyles,
          };
          const normalized = normalizeFontPayload(nextRaw, payload.family);
          await onSavePayload(nextRaw, buildFontSummary(normalized));
        }
        onNotify?.(wt('wb.font.importedToast', { name: file.name }));
      }
    });
  };

  const handleSaveSpecimen = async () => {
    if (locked) return;
    await runGuarded(async () => {
      const specimenPatch = {
        sampleText,
        waterfallSizes: payload.waterfallSizes,
        fontSize,
        lineHeight,
        letterSpacing,
      };
      try {
        await onInvokeDomainOp('font-ops', {
          op: 'update-specimen',
          ...specimenPatch,
        });
      } catch {
        const nextRaw: Record<string, unknown> = {
          ...payload.raw,
          family: payload.family,
          specimen: specimenPatch,
        };
        const normalized = normalizeFontPayload(nextRaw, payload.family);
        await onSavePayload(nextRaw, buildFontSummary(normalized));
      }
      setSpecimenDirty(false);
      onNotify?.(wt('wb.font.savedSpecimen'));
    });
  };

  const handleExportPack = async () => {
    await runGuarded(async () => {
      const res = await onInvokeDomainOp('font-ops', { op: 'export' });
      const outcome = handleExportOpResult(res, `${detail.meta.id}-font-pack.zip`);
      if (outcome.savedPath) {
        onNotify?.(wt('wb.common.exportedTo', { path: outcome.savedPath }));
      } else {
        onNotify?.(wt('wb.common.exportReady'));
      }
    });
  };

  const handleCopyPrompt = async () => {
    const prompt = buildFontStarterPrompt(
      project.name,
      project.id,
      detail.meta.id,
      payload.family,
    );
    const ok = await copyTextToClipboard(prompt);
    if (ok) {
      setCopiedPrompt(true);
      onNotify?.(wt('wb.common.copiedPrompt'));
      window.setTimeout(() => setCopiedPrompt(false), 2000);
    }
  };

  const isEmpty = payload.styles.length === 0;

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
          void handleImportFontFiles(e.dataTransfer.files);
        }
      }}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept=".woff2,.woff,.ttf,.otf,font/woff2,font/ttf,font/otf"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) {
            void handleImportFontFiles(e.target.files);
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

      <FontProvenanceToolbar
        family={payload.family}
        licenseAudit={payload.licenseAudit}
        copiedPrompt={copiedPrompt}
        isEmpty={isEmpty}
        locked={locked}
        busy={effectiveBusy}
        onCopyPrompt={() => void handleCopyPrompt()}
        onImportFont={() => fileInputRef.current?.click()}
        onExportPack={() => void handleExportPack()}
      />

      <div className="ae-scroll-y min-h-0 flex-1 space-y-5 p-5">
        {isEmpty ? (
          <div className="mx-auto my-8 flex max-w-lg flex-col items-center rounded-2xl border border-dashed border-border-strong bg-surface p-8 text-center">
            <div className="mb-3 inline-flex h-12 w-12 items-center justify-center rounded-2xl border border-border bg-surface-elevated text-accent">
              <Icon icon="lucide:a-large-small" className="h-6 w-6" />
            </div>
            <h3 className="text-[15px] font-semibold text-foreground">
              {wt('wb.font.emptyTitle')}
            </h3>
            <p className="mt-1.5 text-[13px] leading-relaxed text-muted-foreground">
              {wt('wb.font.emptyDesc')}
            </p>
            <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
              <Button
                variant="primary"
                size="sm"
                disabled={locked || effectiveBusy}
                onClick={() => fileInputRef.current?.click()}
              >
                <Icon icon="heroicons:arrow-up-tray" className="h-4 w-4" />
                {wt('wb.font.importFont')}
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
        ) : (
          <>
            <TypeSpecimenStage
              family={payload.family}
              previewFontStack={previewFontStack}
              styles={payload.styles}
              activeStyle={activeStyle}
              sampleText={sampleText}
              waterfallSizes={payload.waterfallSizes}
              fontSize={fontSize}
              lineHeight={lineHeight}
              letterSpacing={letterSpacing}
              darkPreview={darkPreview}
              specimenDirty={specimenDirty}
              locked={locked}
              busy={effectiveBusy}
              onSelectStyle={setSelectedStyleId}
              onChangeSampleText={(next) => {
                setSampleText(next);
                setSpecimenDirty(true);
              }}
              onChangeFontSize={(next) => {
                setFontSize(next);
                setSpecimenDirty(true);
              }}
              onChangeLineHeight={(next) => {
                setLineHeight(next);
                setSpecimenDirty(true);
              }}
              onChangeLetterSpacing={(next) => {
                setLetterSpacing(next);
                setSpecimenDirty(true);
              }}
              onToggleDarkPreview={setDarkPreview}
              onSaveSpecimen={handleSaveSpecimen}
            />

            <GlyphMatrixAndInspector
              previewFontStack={previewFontStack}
              activeStyle={activeStyle}
              activeTab={activeTab}
              selectedChar={selectedChar}
              lockedItems={lockedItems}
              locked={locked}
              busy={effectiveBusy}
              comments={detail.comments}
              highlightedCommentId={highlightedCommentId}
              onChangeTab={setActiveTab}
              onSelectChar={setSelectedChar}
              onToggleGlyphLock={async (ch) => {
                await runGuarded(() => onToggleItemLock(ch));
              }}
              onAddGlyphComment={async (ch, styleName, text) => {
                await onCreateItemComment(
                  {
                    kind: 'glyph',
                    itemKey: ch,
                    variantKey: styleName,
                    label: ch,
                    xRatio: 0.5,
                    yRatio: 0.5,
                  },
                  text,
                );
              }}
              onOpenCommentsDrawer={onOpenCommentsDrawer}
            />
          </>
        )}
      </div>
    </div>
  );
};
