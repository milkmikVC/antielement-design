import React, { useEffect, useState } from 'react';
import { useI18n } from '../i18n';
import type { ComputedElementStyles } from '../lib/styleOverrides';
import { Slider } from './ui/slider';

export const DraftInput: React.FC<{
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
      {suffix ? (
        <span className="ml-1 shrink-0 text-[11px] text-subtle-foreground">{suffix}</span>
      ) : null}
    </div>
  );
};

export interface PropertiesAppearanceSectionsProps {
  styles: ComputedElementStyles;
  onApplyStyle: (patch: Record<string, string | null>) => void;
}

export const PropertiesAppearanceSections: React.FC<PropertiesAppearanceSectionsProps> = ({
  styles,
  onApplyStyle,
}) => {
  const { t } = useI18n();
  const opacityPct = Math.round(Math.min(1, Math.max(0, Number(styles.opacity) || 1)) * 100);
  const radiusNum = Math.round(parseFloat(styles.borderRadius) || 0);
  const borderWidthNum = Math.round(parseFloat(styles.borderWidth) || 0);

  return (
    <>
      {/* Size Section */}
      <section className="space-y-2.5 border-t border-border pt-3.5">
        <div className="text-[12px] font-semibold text-foreground">
          {t('properties.sectionSize')}
        </div>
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
        <div className="text-[12px] font-semibold text-foreground">
          {t('properties.sectionLayout')}
        </div>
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
        <div className="text-[12px] font-semibold text-foreground">
          {t('properties.sectionAppearance')}
        </div>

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
                  borderStyle: 'solid',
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
    </>
  );
};
