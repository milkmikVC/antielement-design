import React, { useEffect, useRef, useState } from 'react';
import { Icon } from '@iconify/react';
import type { WorkspaceFontEntry } from '@antielement/shared';
import { useI18n } from '../i18n';
import type { SelectedElementInfo } from '../lib/styleOverrides';
import { FontPicker } from './FontPicker';
import {
  DraftInput,
  PropertiesAppearanceSections,
} from './PropertiesAppearanceSections';
import { TweaksPanel, type TweaksPanelProps } from './TweaksPanel';
import { Button } from './ui/button';
import { Tabs, TabsList, TabsTrigger } from './ui/tabs';

export type SaveState = 'idle' | 'saving' | 'saved' | 'error';
export type PropertiesDrawerTab = 'element' | 'tweaks';

export type PropertiesDrawerTweaksConfig = Omit<
  TweaksPanelProps,
  'onClose' | 'embedded' | 'className'
>;

interface PropertiesDrawerProps {
  selection: SelectedElementInfo | null;
  artifactLocked?: boolean;
  saveState: SaveState;
  saveError: string | null;
  workspaceFonts: WorkspaceFontEntry[];
  pageFonts: string[];
  systemFonts: string[];
  fontsLoading?: boolean;
  tweaks?: PropertiesDrawerTweaksConfig | null;
  preferredTab?: PropertiesDrawerTab;
  preferredTabSeq?: number;
  onApplyStyle: (patch: Record<string, string | null>) => void;
  onPreviewStyle?: (patch: Record<string, string> | null) => void;
  onExportWorkspaceFont?: (font: WorkspaceFontEntry) => Promise<void> | void;
  onRemoveWorkspaceFont?: (font: WorkspaceFontEntry) => Promise<void> | void;
  onResetElement: () => void;
  onToggleLock?: () => void;
  onRetrySave: () => void;
  onClose: () => void;
}

export const PropertiesDrawer: React.FC<PropertiesDrawerProps> = ({
  selection,
  artifactLocked = false,
  saveState,
  saveError,
  workspaceFonts,
  pageFonts,
  systemFonts,
  fontsLoading = false,
  tweaks = null,
  preferredTab,
  preferredTabSeq = 0,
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
  const hasTweaks = Boolean(
    tweaks &&
      ((tweaks.tweakState &&
        (Object.keys(tweaks.tweakState.designDefaults).length > 0 ||
          Object.keys(tweaks.tweakState.effectiveValues).length > 0)) ||
        (tweaks.conflicts && tweaks.conflicts.length > 0)),
  );
  const overriddenCount = tweaks?.tweakState
    ? Object.keys(tweaks.tweakState.userOverrides).length
    : 0;

  const [activeTab, setActiveTab] = useState<PropertiesDrawerTab>(() =>
    preferredTab === 'tweaks' && hasTweaks ? 'tweaks' : 'element',
  );
  const lastSelectionKeyRef = useRef<string | null>(
    selection ? `${selection.frameId}::${selection.selector}` : null,
  );

  useEffect(() => {
    if (preferredTab === 'tweaks' && hasTweaks) {
      setActiveTab('tweaks');
    } else if (preferredTab === 'element' && selection) {
      setActiveTab('element');
    }
  }, [preferredTab, preferredTabSeq, hasTweaks, selection]);

  useEffect(() => {
    const nextKey = selection ? `${selection.frameId}::${selection.selector}` : null;
    if (nextKey && nextKey !== lastSelectionKeyRef.current) {
      setActiveTab('element');
    }
    lastSelectionKeyRef.current = nextKey;
  }, [selection]);

  const fontWeights = [
    { label: t('properties.weightLight'), value: '300' },
    { label: t('properties.weightRegular'), value: '400' },
    { label: t('properties.weightMedium'), value: '500' },
    { label: t('properties.weightSemibold'), value: '600' },
    { label: t('properties.weightBold'), value: '700' },
    { label: t('properties.weightExtraBold'), value: '800' },
  ];

  if (!selection) {
    if (hasTweaks && tweaks) {
      return <TweaksPanel {...tweaks} locked={tweaks.locked ?? artifactLocked} onClose={onClose} />;
    }
    return (
      <aside
        aria-label={t('properties.asideAria')}
        className="ae-glass ae-drawer-in absolute top-3.5 right-3.5 bottom-3.5 z-25 flex w-[328px] max-w-[calc(100vw-28px)] flex-col overflow-hidden rounded-[16px] border border-border-strong shadow-[var(--ae-shadow-float)]"
      >
        <div className="flex items-center justify-between border-b border-border px-4 py-3.5">
          <span className="text-[14.5px] font-semibold tracking-[-0.015em] text-foreground">
            {t('properties.title')}
          </span>
          <Button
            variant="ghost"
            size="icon"
            onClick={onClose}
            aria-label={t('properties.closeAria')}
          >
            <Icon icon="heroicons:x-mark" className="h-4 w-4" />
          </Button>
        </div>
        <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
          <Icon icon="lucide:mouse-pointer-2" className="mb-2 h-6 w-6 text-subtle-foreground" />
          <div className="text-[13px] font-medium text-foreground">
            {t('properties.emptyTitle')}
          </div>
          <p className="mt-1 text-[12px] text-muted-foreground">{t('properties.emptyDesc')}</p>
        </div>
      </aside>
    );
  }

  const resolvedTab: PropertiesDrawerTab = hasTweaks && activeTab === 'tweaks' ? 'tweaks' : 'element';
  const { styles, elementKind, tagName, text } = selection;
  const showTextFirst = elementKind === 'text' || elementKind === 'text-box';
  const isBold = Number(styles.fontWeight) >= 600 || styles.fontWeight === 'bold';
  const isItalic = styles.fontStyle === 'italic';
  const isUnderline = styles.textDecoration.includes('underline');

  const elementSubtitle =
    text && showTextFirst
      ? `${tagName} "${text}"`
      : selection.dcId
        ? `${tagName} #${selection.dcId}`
        : `${tagName} · ${selection.frameId}`;

  const isElementLocked = Boolean(selection.isLocked || artifactLocked);

  return (
    <aside
      aria-label={resolvedTab === 'tweaks' ? t('tweaks.asideAria') : t('properties.asideAria')}
      onPointerDown={(e) => e.stopPropagation()}
      className="ae-glass ae-drawer-in absolute top-3.5 right-3.5 bottom-3.5 z-25 flex w-[328px] max-w-[calc(100vw-28px)] flex-col overflow-hidden rounded-[16px] border border-border-strong shadow-[var(--ae-shadow-float)]"
    >
      {hasTweaks ? (
        <Tabs
          value={resolvedTab}
          onValueChange={(v) => setActiveTab(v === 'tweaks' ? 'tweaks' : 'element')}
          className="shrink-0"
        >
          <div className="flex items-center justify-between border-b border-border pr-2 pl-2">
            <TabsList className="flex-1 border-b-0">
              <TabsTrigger value="element" className="py-2.5 text-[12.5px]">
                <span>{t('tweaks.tabElement')}</span>
              </TabsTrigger>
              <TabsTrigger value="tweaks" className="py-2.5 text-[12.5px]">
                <span>{t('tweaks.tabTweaks')}</span>
                {overriddenCount > 0 ? (
                  <span className="rounded-full bg-accent-soft px-1.5 py-0.25 text-[10px] font-semibold text-accent">
                    {overriddenCount}
                  </span>
                ) : null}
              </TabsTrigger>
            </TabsList>
            <Button
              variant="ghost"
              size="icon"
              onClick={onClose}
              aria-label={t('properties.closeAria')}
            >
              <Icon icon="heroicons:x-mark" className="h-4 w-4" />
            </Button>
          </div>
        </Tabs>
      ) : null}

      {resolvedTab === 'tweaks' && tweaks ? (
        <TweaksPanel {...tweaks} locked={tweaks.locked ?? artifactLocked} embedded />
      ) : (
        <>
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
                  title={
                    isElementLocked ? t('properties.unlockElement') : t('properties.lockElement')
                  }
                  aria-label={
                    isElementLocked ? t('properties.unlockElement') : t('properties.lockElement')
                  }
                  className={isElementLocked ? 'text-amber-600' : undefined}
                >
                  <Icon
                    icon={isElementLocked ? 'lucide:lock' : 'lucide:lock-open'}
                    className="h-3.5 w-3.5"
                  />
                </Button>
              ) : null}
              {!hasTweaks ? (
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={onClose}
                  aria-label={t('properties.closeAria')}
                >
                  <Icon icon="heroicons:x-mark" className="h-4 w-4" />
                </Button>
              ) : null}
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
            {showTextFirst ? (
              <section className="space-y-2.5">
                <div className="text-[12px] font-semibold text-foreground">
                  {t('properties.sectionText')}
                </div>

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
                  <span className="text-[12px] text-muted-foreground">
                    {t('properties.weight')}
                  </span>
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
                  <span className="text-[12px] text-muted-foreground">
                    {t('properties.spacing')}
                  </span>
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
                        onClick={() =>
                          onApplyStyle({ fontStyle: isItalic ? 'normal' : 'italic' })
                        }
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

            <PropertiesAppearanceSections styles={styles} onApplyStyle={onApplyStyle} />
          </div>

          <div className="flex items-center justify-between border-t border-border bg-surface-elevated/70 px-4 py-2 text-[11.5px]">
            {saveState === 'saving' ? (
              <span className="flex items-center gap-1.5 text-muted-foreground">
                <Icon
                  icon="heroicons:arrow-path"
                  className="h-3.5 w-3.5 animate-spin text-accent"
                />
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
        </>
      )}
    </aside>
  );
};
