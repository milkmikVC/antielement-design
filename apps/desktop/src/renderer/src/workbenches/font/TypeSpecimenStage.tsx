import React from 'react';
import { Icon } from '@iconify/react';
import { Button } from '../../components/ui/button';
import { Slider } from '../../components/ui/slider';
import { useWorkbenchText } from '../workbenchMessages';
import type { NormalizedFontStyle } from './fontHelpers';

interface TypeSpecimenStageProps {
  family: string;
  previewFontStack: string;
  styles: NormalizedFontStyle[];
  activeStyle: NormalizedFontStyle | null;
  sampleText: string;
  waterfallSizes: number[];
  fontSize: number;
  lineHeight: number;
  letterSpacing: number;
  darkPreview: boolean;
  specimenDirty: boolean;
  locked: boolean;
  busy: boolean;
  onSelectStyle: (styleId: string) => void;
  onChangeSampleText: (next: string) => void;
  onChangeFontSize: (next: number) => void;
  onChangeLineHeight: (next: number) => void;
  onChangeLetterSpacing: (next: number) => void;
  onToggleDarkPreview: (dark: boolean) => void;
  onSaveSpecimen: () => Promise<void>;
}

export const TypeSpecimenStage: React.FC<TypeSpecimenStageProps> = ({
  family,
  previewFontStack,
  styles,
  activeStyle,
  sampleText,
  waterfallSizes,
  fontSize,
  lineHeight,
  letterSpacing,
  darkPreview,
  specimenDirty,
  locked,
  busy,
  onSelectStyle,
  onChangeSampleText,
  onChangeFontSize,
  onChangeLineHeight,
  onChangeLetterSpacing,
  onToggleDarkPreview,
  onSaveSpecimen,
}) => {
  const { wt } = useWorkbenchText();
  const activeWeight = activeStyle?.weight ?? 400;
  const activeCssStyle = activeStyle?.cssStyle ?? 'normal';
  const waterfallLine = (sampleText.split('\n')[0] || family).trim() || family;

  const cardSurfaceClass = darkPreview
    ? 'bg-[#101217] text-[#f4f6fa] border-white/10'
    : 'bg-white text-[#111318] border-border';

  return (
    <section className="overflow-hidden rounded-2xl border border-border bg-surface">
      {/* Specimen Controls Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-surface-elevated/60 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-foreground">
            <Icon icon="lucide:type" className="h-4 w-4 text-accent" />
            {wt('wb.font.specimenTitle')}
          </span>

          {styles.length > 0 ? (
            <div className="inline-flex flex-wrap items-center rounded-lg border border-border bg-surface p-0.5 text-[11.5px]">
              {styles.map((st) => {
                const isSelected = activeStyle?.id === st.id;
                return (
                  <button
                    key={st.id}
                    type="button"
                    onClick={() => onSelectStyle(st.id)}
                    className={`cursor-pointer rounded-md px-2.5 py-1 font-medium transition-colors ${
                      isSelected
                        ? 'bg-accent text-accent-foreground'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {st.styleName}
                    <span className="ml-1 font-mono text-[10px] opacity-75">{st.weight}</span>
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex w-32 items-center gap-2">
            <span className="shrink-0 text-[11px] text-muted-foreground">
              {wt('wb.font.sizeLabel')}
            </span>
            <Slider
              min={18}
              max={108}
              step={1}
              value={[fontSize]}
              onValueChange={(vals) => {
                if (vals[0] !== undefined) onChangeFontSize(vals[0]);
              }}
            />
            <span className="w-8 shrink-0 text-right font-mono text-[11px] text-foreground">
              {fontSize}
            </span>
          </div>

          <div className="flex w-32 items-center gap-2">
            <span className="shrink-0 text-[11px] text-muted-foreground">
              {wt('wb.font.lineHeightLabel')}
            </span>
            <Slider
              min={0.95}
              max={2}
              step={0.05}
              value={[lineHeight]}
              onValueChange={(vals) => {
                if (vals[0] !== undefined) onChangeLineHeight(Number(vals[0].toFixed(2)));
              }}
            />
            <span className="w-8 shrink-0 text-right font-mono text-[11px] text-foreground">
              {lineHeight.toFixed(2)}
            </span>
          </div>

          <div className="flex w-36 items-center gap-2">
            <span className="shrink-0 text-[11px] text-muted-foreground">
              {wt('wb.font.trackingLabel')}
            </span>
            <Slider
              min={-0.06}
              max={0.2}
              step={0.005}
              value={[letterSpacing]}
              onValueChange={(vals) => {
                if (vals[0] !== undefined) onChangeLetterSpacing(Number(vals[0].toFixed(3)));
              }}
            />
            <span className="w-11 shrink-0 text-right font-mono text-[11px] text-foreground">
              {letterSpacing >= 0 ? `+${letterSpacing.toFixed(2)}` : letterSpacing.toFixed(2)}
            </span>
          </div>

          <div className="inline-flex items-center rounded-lg border border-border bg-surface p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => onToggleDarkPreview(false)}
              className={`cursor-pointer rounded-md px-2 py-1 font-medium ${
                !darkPreview
                  ? 'bg-surface-elevated text-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {wt('wb.icon.surfaceLight')}
            </button>
            <button
              type="button"
              onClick={() => onToggleDarkPreview(true)}
              className={`cursor-pointer rounded-md px-2 py-1 font-medium ${
                darkPreview
                  ? 'bg-surface-elevated text-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {wt('wb.icon.surfaceDark')}
            </button>
          </div>

          {specimenDirty && !locked ? (
            <Button
              variant="primary"
              size="xs"
              disabled={busy}
              onClick={() => void onSaveSpecimen()}
            >
              <Icon icon="heroicons:check" className="h-3.5 w-3.5" />
              {wt('wb.font.saveSpecimen')}
            </Button>
          ) : null}
        </div>
      </div>

      {/* Specimen Canvas Card */}
      <div className="p-4">
        <div className={`rounded-xl border p-5 transition-colors ${cardSurfaceClass}`}>
          <textarea
            value={sampleText}
            onChange={(e) => onChangeSampleText(e.target.value)}
            rows={2}
            placeholder={wt('wb.font.specimenPlaceholder')}
            aria-label={wt('wb.font.specimenTitle')}
            className="w-full resize-y border-0 bg-transparent p-0 outline-none placeholder:opacity-40"
            style={{
              fontFamily: previewFontStack,
              fontWeight: activeWeight,
              fontStyle: activeCssStyle,
              fontSize: `${fontSize}px`,
              lineHeight,
              letterSpacing: `${letterSpacing}em`,
            }}
          />

          <div className="mt-5 border-t border-current/10 pt-4">
            <div className="mb-3 flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider opacity-55">
              <span>{wt('wb.font.waterfallTitle')}</span>
              <span className="font-mono">
                {family} · {activeStyle?.styleName ?? 'Regular'} ({activeWeight})
              </span>
            </div>

            <div className="space-y-3">
              {waterfallSizes.map((px) => (
                <div key={px} className="flex items-baseline gap-3 overflow-hidden">
                  <span className="w-11 shrink-0 font-mono text-[11px] tabular-nums opacity-50">
                    {px}px
                  </span>
                  <div
                    className="min-w-0 flex-1 truncate"
                    style={{
                      fontFamily: previewFontStack,
                      fontWeight: activeWeight,
                      fontStyle: activeCssStyle,
                      fontSize: `${px}px`,
                      lineHeight: Math.max(1.1, lineHeight),
                      letterSpacing: `${letterSpacing}em`,
                    }}
                  >
                    {waterfallLine}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
