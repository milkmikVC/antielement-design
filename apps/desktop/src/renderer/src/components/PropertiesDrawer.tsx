import React, { useEffect, useState } from 'react';
import { Icon } from '@iconify/react';
import type { WorkspaceFontEntry } from '@antielement/shared';
import { useI18n } from '../i18n';
import type { SelectedElementInfo } from '../lib/styleOverrides';
import { FontPicker } from './FontPicker';
import { Button } from './ui/button';
import { Slider } from './ui/slider';

export type SaveState = 'idle' | 'saving' | 'saved' | 'error';

interface PropertiesDrawerProps {
  selection: SelectedElementInfo | null;
  artifactLocked?: boolean;
  saveState: SaveState;
  saveError: string | null;
  workspaceFonts: WorkspaceFontEntry[];
  pageFonts: string[];
  systemFonts: string[];
  fontsLoading?: boolean;
  onApplyStyle: (patch: Record<string, string | null>) => void;
  onPreviewStyle?: (patch: Record<string, string> | null) => void;
  onExportWorkspaceFont?: (font: WorkspaceFontEntry) => Promise<void> | void;
  onRemoveWorkspaceFont?: (font: WorkspaceFontEntry) => Promise<void> | void;
  onResetElement: () => void;
  onToggleLock?: () => void;
  onRetrySave: () => void;
  onClose: () => void;
}

const DraftInput: React.FC<{
  value: string;
  suffix?: string;
  placeholder?: string;
  onCommit: (next: string) => void;
}> = ({ value, suffix, placeholder, onCommit }) => {
  const [draft, setDraft] = useState(value);
  useEffect(() => {
    setDraft(value);
  }, [value]);

  const commit = () => {
    const trimmed = draft.trim();
    if (trimmed !== value) {
      onCommit(trimmed);
    }
  };

  return (
    <div className="flex h-8 items-center rounded-lg border border-border bg-surface px-2 focus-within:border-accent">
      <input
        type="text"
        value={draft}
        placeholder={placeholder}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            commit();
            e.currentTarget.blur();
          }
        }}
        className="w-full min-w-0 bg-transparent font-mono text-[12px] text-foreground outline-none"
      />
      {suffix ? <span className="ml-1 shrink-0 text-[11px] text-subtle-foreground">{suffix}</span> : null}
    </div>
  );
};

export const PropertiesDrawer: React.FC<PropertiesDrawerProps> = ({
  selection,
  artifactLocked = false,
  saveState,
  saveError,
  workspaceFonts,
  pageFonts,
  systemFonts,
  fontsLoading = false,
  onApplyStyle,
  onPreviewStyle,
  onExportWorkspaceFont,
  onRemoveWorkspaceFont,
  onResetElement,
  onToggleLock,
  onRetrySave,
  onClose,
}) => {
  const { t } = useI18n();
  const fontWeights = [
    { label: t('properties.weightLight'), value: '300' },
    { label: t('properties.weightRegular'), value: '400' },
    { label: t('properties.weightMedium'), value: '500' },
    { label: t('properties.weightSemibold'), value: '600' },
    { label: t('properties.weightBold'), value: '700' },
    { label: t('properties.weightExtraBold'), value: '800' },
  ];

  if (!selection) {
    return (
      <aside
        aria-label={t('properties.asideAria')}
        className="ae-glass ae-drawer-in absolute top-3.5 right-3.5 bottom-3.5 z-25 flex w-[328px] max-w-[calc(100vw-28px)] flex-col overflow-hidden rounded-[16px] border border-border-strong shadow-[var(--ae-shadow-float)]"
      >
        <div className="flex items-center justify-between border-b border-border px-4 py-3.5">
          <span className="text-[14.5px] font-semibold tracking-[-0.015em] text-foreground">
            {t('properties.title')}
          </span>
          <Button variant="ghost" size="icon" onClick={onClose} aria-label={t('properties.closeAria')}>
            <Icon icon="heroicons:x-mark" className="h-4 w-4" />
          </Button>
        </div>
        <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
          <Icon icon="lucide:mouse-pointer-2" className="mb-2 h-6 w-6 text-subtle-foreground" />
          <div className="text-[13px] font-medium text-foreground">{t('properties.emptyTitle')}</div>
          <p className="mt-1 text-[12px] text-muted-foreground">
            {t('properties.emptyDesc')}
          </p>
        </div>
      </aside>
    );
  }

  const { styles, elementKind, tagName, text } = selection;
  const showTextFirst = elementKind === 'text' || elementKind === 'text-box';
  const isBold = Number(styles.fontWeight) >= 600 || styles.fontWeight === 'bold';
  const isItalic = styles.fontStyle === 'italic';
  const isUnderline = styles.textDecoration.includes('underline');
  const opacityPct = Math.round(Math.min(1, Math.max(0, Number(styles.opacity) || 1)) * 100);
  const radiusNum = Math.round(parseFloat(styles.borderRadius) || 0);
  const borderWidthNum = Math.round(parseFloat(styles.borderWidth) || 0);

  const elementSubtitle =
    text && showTextFirst
      ? `${tagName} "${text}"`
      : selection.dcId
        ? `${tagName} #${selection.dcId}`
        : `${tagName} · ${selection.frameId}`;

  const isElementLocked = Boolean(selection.isLocked || artifactLocked);

  return (
    <aside
      aria-label={t('properties.asideAria')}
      onPointerDown={(e) => e.stopPropagation()}
      className="ae-glass ae-drawer-in absolute top-3.5 right-3.5 bottom-3.5 z-25 flex w-[328px] max-w-[calc(100vw-28px)] flex-col overflow-hidden rounded-[16px] border border-border-strong shadow-[var(--ae-shadow-float)]"
    >
      <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-[14.5px] font-semibold tracking-[-0.015em] text-foreground">
              {t('properties.title')}
            </span>
            <span className="rounded bg-surface-elevated px-1.5 py-0.5 text-[10.5px] font-medium text-muted-foreground">
              {elementKind === 'text'
                ? t('properties.kindText')
                : elementKind === 'text-box'
                  ? t('properties.kindTextBox')
                  : t('properties.kindBox')}
            </span>
          </div>
          <div className="mt-0.5 truncate text-[11.5px] text-muted-foreground">
            {elementSubtitle}
          </div>
        </div>
        <div className="flex items-center gap-1">
          {!isElementLocked && selection.hasOverrides ? (
            <Button
              variant="ghost"
              size="xs"
              onClick={onResetElement}
              title={t('properties.resetTitle')}
            >
              {t('common.reset')}
            </Button>
          ) : null}
          {onToggleLock && !artifactLocked ? (
            <Button
              variant="ghost"
              size="icon"
              onClick={onToggleLock}
              title={isElementLocked ? t('properties.unlockElement') : t('properties.lockElement')}
              aria-label={isElementLocked ? t('properties.unlockElement') : t('properties.lockElement')}
              className={isElementLocked ? 'text-amber-600' : undefined}
            >
              <Icon
                icon={isElementLocked ? 'lucide:lock' : 'lucide:lock-open'}
                className="h-3.5 w-3.5"
              />
            </Button>
          ) : null}
          <Button variant="ghost" size="icon" onClick={onClose} aria-label={t('properties.closeAria')}>
            <Icon icon="heroicons:x-mark" className="h-4 w-4" />
          </Button>
        </div>
      </div>

      {isElementLocked ? (
        <div className="flex items-center justify-between gap-2 border-b border-amber-500/25 bg-amber-500/[0.08] px-4 py-2 text-[12px]">
          <span className="flex items-center gap-1.5 font-medium text-amber-800">
            <Icon icon="lucide:lock" className="h-3.5 w-3.5 shrink-0 text-amber-600" />
            <span>
              {artifactLocked
                ? t('properties.artifactLockedBanner')
                : t('properties.elementLockedBanner')}
            </span>
          </span>
          {onToggleLock && !artifactLocked ? (
            <button
              type="button"
              onClick={onToggleLock}
              className="cursor-pointer rounded-md bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-800 hover:bg-amber-500/25"
            >
              {t('common.unlock')}
            </button>
          ) : null}
        </div>
      ) : null}

      <div
        className={`ae-scroll-y min-h-0 flex-1 space-y-4 py-3.5 pr-2.5 pl-4 ${
          isElementLocked ? 'pointer-events-none opacity-50 select-none' : ''
        }`}
      >
        {/* Text Section */}
        {showTextFirst ? (
          <section className="space-y-2.5">
            <div className="text-[12px] font-semibold text-foreground">{t('properties.sectionText')}</div>

            <div className="grid grid-cols-[72px_1fr] items-center gap-2">
              <span className="text-[12px] text-muted-foreground">{t('properties.font')}</span>
              <FontPicker
                value={styles.fontFamily}
                workspaceFonts={workspaceFonts}
                pageFonts={pageFonts}
                systemFonts={systemFonts}
                loading={fontsLoading}
                onSelectFont={(cssFontFamily) => onApplyStyle({ fontFamily: cssFontFamily })}
                onPreviewFont={(cssFontFamily) =>
                  onPreviewStyle?.(cssFontFamily ? { fontFamily: cssFontFamily } : null)
                }
                onExportWorkspaceFont={onExportWorkspaceFont}
                onRemoveWorkspaceFont={onRemoveWorkspaceFont}
              />
            </div>

            <div className="grid grid-cols-[72px_1fr] items-center gap-2">
              <span className="text-[12px] text-muted-foreground">{t('properties.weight')}</span>
              <select
                value={styles.fontWeight}
                onChange={(e) => onApplyStyle({ fontWeight: e.target.value })}
                className="h-8 rounded-lg border border-border bg-surface px-2 text-[12px] text-foreground outline-none focus:border-accent"
              >
                {fontWeights.map((w) => (
                  <option key={w.value} value={w.value}>
                    {w.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-[72px_1fr] items-center gap-2">
              <span className="text-[12px] text-muted-foreground">{t('properties.size')}</span>
              <DraftInput
                value={String(Math.round(parseFloat(styles.fontSize) || 14))}
                suffix="px"
                onCommit={(v) => {
                  const n = parseFloat(v);
                  if (Number.isFinite(n) && n > 0) onApplyStyle({ fontSize: `${n}px` });
                }}
              />
            </div>

            <div className="grid grid-cols-[72px_1fr_1fr] items-center gap-2">
              <span className="text-[12px] text-muted-foreground">{t('properties.spacing')}</span>
              <DraftInput
                value={styles.lineHeight}
                suffix="lh"
                onCommit={(v) => {
                  if (v) onApplyStyle({ lineHeight: v });
                }}
              />
              <DraftInput
                value={styles.letterSpacing.replace(/em$/, '')}
                suffix="em"
                onCommit={(v) => {
                  if (v) onApplyStyle({ letterSpacing: /[a-z]/i.test(v) ? v : `${v}em` });
                }}
              />
            </div>

            <div className="grid grid-cols-[72px_1fr] items-center gap-2">
              <span className="text-[12px] text-muted-foreground">{t('properties.color')}</span>
              <div className="flex items-center gap-1.5">
                <input
                  type="color"
                  value={styles.color.startsWith('#') ? styles.color.slice(0, 7) : '#111318'}
                  onChange={(e) => onApplyStyle({ color: e.target.value })}
                  className="h-8 w-8 shrink-0 cursor-pointer rounded-lg border border-border bg-transparent p-0.5"
                />
                <div className="min-w-0 flex-1">
                  <DraftInput
                    value={styles.color}
                    onCommit={(v) => {
                      if (v) onApplyStyle({ color: v });
                    }}
                  />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-[72px_1fr] items-center gap-2">
              <span className="text-[12px] text-muted-foreground">{t('properties.align')}</span>
              <div className="flex items-center justify-between gap-1">
                <div className="flex flex-1 items-center rounded-lg border border-border bg-surface p-0.5">
                  {(['left', 'center', 'right', 'justify'] as const).map((al) => (
                    <button
                      key={al}
                      type="button"
                      onClick={() => onApplyStyle({ textAlign: al })}
                      className={`inline-flex h-6.5 flex-1 cursor-pointer items-center justify-center rounded-md ${
                        styles.textAlign === al
                          ? 'bg-[#e8f0fe] text-[#1a73e8]'
                          : 'text-muted-foreground hover:text-foreground'
                      }`}
                      aria-label={t('properties.alignAria', { align: t(`align.${al}`) })}
                    >
                      <Icon icon={`lucide:align-${al}`} className="h-3.5 w-3.5" />
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-0.5">
                  <button
                    type="button"
                    onClick={() => onApplyStyle({ fontWeight: isBold ? '400' : '700' })}
                    className={`h-7 w-7 cursor-pointer rounded-md border text-[12px] font-bold ${
                      isBold
                        ? 'border-[#1a73e8]/30 bg-[#e8f0fe] text-[#1a73e8]'
                        : 'border-border bg-surface text-foreground'
                    }`}
                  >
                    B
                  </button>
                  <button
                    type="button"
                    onClick={() => onApplyStyle({ fontStyle: isItalic ? 'normal' : 'italic' })}
                    className={`h-7 w-7 cursor-pointer rounded-md border font-serif text-[12px] italic ${
                      isItalic
                        ? 'border-[#1a73e8]/30 bg-[#e8f0fe] text-[#1a73e8]'
                        : 'border-border bg-surface text-foreground'
                    }`}
                  >
                    I
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onApplyStyle({ textDecoration: isUnderline ? 'none' : 'underline' })
                    }
                    className={`h-7 w-7 cursor-pointer rounded-md border text-[12px] underline ${
                      isUnderline
                        ? 'border-[#1a73e8]/30 bg-[#e8f0fe] text-[#1a73e8]'
                        : 'border-border bg-surface text-foreground'
                    }`}
                  >
                    U
                  </button>
                </div>
              </div>
            </div>
          </section>
        ) : null}

        {/* Size Section */}
        <section className="space-y-2.5 border-t border-border pt-3.5">
          <div className="text-[12px] font-semibold text-foreground">{t('properties.sectionSize')}</div>
          <div className="grid grid-cols-[72px_1fr_1fr] items-center gap-2">
            <span className="text-[12px] text-muted-foreground">{t('properties.wh')}</span>
            <DraftInput
              value={styles.width.replace(/px$/, '')}
              suffix="w"
              onCommit={(v) => {
                if (!v || v === 'auto') onApplyStyle({ width: 'auto' });
                else onApplyStyle({ width: /[a-z%]/i.test(v) ? v : `${v}px` });
              }}
            />
            <DraftInput
              value={styles.height.replace(/px$/, '')}
              suffix="h"
              onCommit={(v) => {
                if (!v || v === 'auto') onApplyStyle({ height: 'auto' });
                else onApplyStyle({ height: /[a-z%]/i.test(v) ? v : `${v}px` });
              }}
            />
          </div>
        </section>

        {/* Layout Section */}
        <section className="space-y-2.5 border-t border-border pt-3.5">
          <div className="text-[12px] font-semibold text-foreground">{t('properties.sectionLayout')}</div>
          <div className="grid grid-cols-[72px_1fr] items-center gap-2">
            <span className="text-[12px] text-muted-foreground">{t('properties.padding')}</span>
            <DraftInput
              value={styles.padding}
              onCommit={(v) => {
                if (v) onApplyStyle({ padding: /[a-z%]/i.test(v) ? v : `${v}px` });
              }}
            />
          </div>
          <div className="grid grid-cols-[72px_1fr] items-center gap-2">
            <span className="text-[12px] text-muted-foreground">{t('properties.margin')}</span>
            <DraftInput
              value={styles.margin}
              onCommit={(v) => {
                if (v) onApplyStyle({ margin: /[a-z%]/i.test(v) ? v : `${v}px` });
              }}
            />
          </div>
          <div className="grid grid-cols-[72px_1fr] items-center gap-2">
            <span className="text-[12px] text-muted-foreground">{t('properties.gap')}</span>
            <DraftInput
              value={styles.gap}
              onCommit={(v) => {
                if (v) onApplyStyle({ gap: /[a-z%]/i.test(v) ? v : `${v}px` });
              }}
            />
          </div>
        </section>

        {/* Appearance Section */}
        <section className="space-y-2.5 border-t border-border pt-3.5">
          <div className="text-[12px] font-semibold text-foreground">{t('properties.sectionAppearance')}</div>

          <div className="grid grid-cols-[72px_1fr] items-center gap-2">
            <span className="text-[12px] text-muted-foreground">{t('properties.fill')}</span>
            <div className="flex items-center gap-1.5">
              <input
                type="color"
                value={
                  styles.backgroundColor.startsWith('#')
                    ? styles.backgroundColor.slice(0, 7)
                    : '#ffffff'
                }
                onChange={(e) => onApplyStyle({ backgroundColor: e.target.value })}
                className="h-8 w-8 shrink-0 cursor-pointer rounded-lg border border-border bg-transparent p-0.5"
              />
              <div className="min-w-0 flex-1">
                <DraftInput
                  value={styles.backgroundColor}
                  onCommit={(v) => {
                    if (v) onApplyStyle({ backgroundColor: v });
                  }}
                />
              </div>
              <button
                type="button"
                onClick={() => onApplyStyle({ backgroundColor: 'transparent' })}
                title={t('properties.transparentFillTitle')}
                className="h-8 cursor-pointer rounded-lg border border-border px-2 text-[11px] text-muted-foreground hover:bg-surface-hover hover:text-foreground"
              >
                {t('common.none')}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-[72px_1fr] items-center gap-2">
            <span className="text-[12px] text-muted-foreground">{t('properties.border')}</span>
            <div className="flex items-center gap-1.5">
              <input
                type="color"
                value={
                  styles.borderColor.startsWith('#') ? styles.borderColor.slice(0, 7) : '#d4d6dc'
                }
                onChange={(e) =>
                  onApplyStyle({
                    borderColor: e.target.value,
                    borderStyle: borderWidthNum > 0 ? 'solid' : 'solid',
                    borderWidth: borderWidthNum > 0 ? `${borderWidthNum}px` : '1px',
                  })
                }
                className="h-8 w-8 shrink-0 cursor-pointer rounded-lg border border-border bg-transparent p-0.5"
              />
              <div className="w-18">
                <DraftInput
                  value={String(borderWidthNum)}
                  suffix="px"
                  onCommit={(v) => {
                    const n = parseFloat(v);
                    if (Number.isFinite(n) && n >= 0) {
                      onApplyStyle({
                        borderWidth: `${n}px`,
                        borderStyle: n > 0 ? 'solid' : 'none',
                      });
                    }
                  }}
                />
              </div>
              <div className="min-w-0 flex-1">
                <DraftInput
                  value={styles.borderColor}
                  onCommit={(v) => {
                    if (v) onApplyStyle({ borderColor: v });
                  }}
                />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-[72px_1fr] items-center gap-2">
            <span className="text-[12px] text-muted-foreground">{t('properties.radius')}</span>
            <div className="flex items-center gap-2">
              <Slider
                value={[Math.min(32, radiusNum)]}
                min={0}
                max={32}
                step={1}
                onValueChange={(vals) => onApplyStyle({ borderRadius: `${vals[0] ?? 0}px` })}
              />
              <div className="w-16 shrink-0">
                <DraftInput
                  value={String(radiusNum)}
                  suffix="px"
                  onCommit={(v) => {
                    const n = parseFloat(v);
                    if (Number.isFinite(n) && n >= 0) onApplyStyle({ borderRadius: `${n}px` });
                  }}
                />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-[72px_1fr] items-center gap-2">
            <span className="text-[12px] text-muted-foreground">{t('properties.opacity')}</span>
            <div className="flex items-center gap-2">
              <Slider
                value={[opacityPct]}
                min={0}
                max={100}
                step={1}
                onValueChange={(vals) =>
                  onApplyStyle({ opacity: String(((vals[0] ?? 100) / 100).toFixed(2)) })
                }
              />
              <span className="w-10 text-right font-mono text-[11.5px] tabular-nums text-muted-foreground">
                {opacityPct}%
              </span>
            </div>
          </div>
        </section>
      </div>

      {/* Persistence Footer */}
      <div className="flex items-center justify-between border-t border-border bg-surface-elevated/70 px-4 py-2 text-[11.5px]">
        {saveState === 'saving' ? (
          <span className="flex items-center gap-1.5 text-muted-foreground">
            <Icon icon="heroicons:arrow-path" className="h-3.5 w-3.5 animate-spin text-accent" />
            <span>{t('properties.savingChanges')}</span>
          </span>
        ) : saveState === 'error' ? (
          <div className="flex w-full items-center justify-between gap-2 text-danger">
            <span className="truncate">{saveError || t('properties.failedToSave')}</span>
            <Button variant="ghost" size="xs" onClick={onRetrySave}>
              {t('common.retry')}
            </Button>
          </div>
        ) : saveState === 'saved' ? (
          <span className="flex items-center gap-1.5 text-success">
            <Icon icon="heroicons:check-circle" className="h-3.5 w-3.5" />
            <span>{t('properties.savedToArtifact')}</span>
          </span>
        ) : (
          <span className="text-subtle-foreground">{t('properties.autoSaveHint')}</span>
        )}
      </div>
    </aside>
  );
};
