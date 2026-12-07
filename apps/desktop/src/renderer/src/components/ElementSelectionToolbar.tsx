import React, { useEffect, useState } from 'react';
import { Icon } from '@iconify/react';
import { useI18n } from '../i18n';
import type { SelectedElementInfo } from '../lib/styleOverrides';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import { Slider } from './ui/slider';

interface ElementSelectionToolbarProps {
  selection: SelectedElementInfo;
  stageWidth: number;
  stageHeight: number;
  propertiesOpen: boolean;
  onApplyStyle: (patch: Record<string, string | null>) => void;
  onComment: () => void;
  onToggleProperties: () => void;
  onToggleLock: () => void;
}

const FONT_SIZE_PRESETS = [11, 12, 13, 14, 15, 16, 18, 19, 20, 24, 28, 32, 40];
const COLOR_SWATCHES = [
  '#111318',
  '#1a1916',
  '#4b5563',
  '#6b7280',
  '#ffffff',
  '#f5f5f5',
  '#2563eb',
  '#c86446',
  '#2f4c86',
  '#2b6a61',
  '#7a2940',
  '#94581c',
];
const RADIUS_PRESETS = [0, 4, 6, 8, 10, 12, 16, 24, 999];
const PADDING_PRESETS = ['0px', '4px', '8px', '12px', '16px', '20px', '24px'];

function parsePxNumber(val: string, fallback = 0): number {
  const n = parseFloat(val);
  return Number.isFinite(n) ? Math.round(n * 10) / 10 : fallback;
}

const SwatchButton: React.FC<{
  color: string;
  title: string;
  clearLabel: string;
  allowTransparent?: boolean;
  onChange: (nextColor: string) => void;
}> = ({ color, title, clearLabel, allowTransparent = false, onChange }) => {
  const normalized = color && color !== 'transparent' ? color : '#ffffff';
  const [hexDraft, setHexDraft] = useState(color || 'transparent');

  useEffect(() => {
    setHexDraft(color || 'transparent');
  }, [color]);

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          title={title}
          className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-[7px] border border-border-strong bg-surface transition-transform hover:scale-105"
        >
          {color === 'transparent' ? (
            <span
              className="h-4.5 w-4.5 rounded-[5px] border border-black/15"
              style={{
                backgroundImage:
                  'linear-gradient(45deg, rgba(17,19,24,0.12) 25%, transparent 25%, transparent 75%, rgba(17,19,24,0.12) 75%), linear-gradient(45deg, rgba(17,19,24,0.12) 25%, transparent 25%, transparent 75%, rgba(17,19,24,0.12) 75%)',
                backgroundSize: '6px 6px',
                backgroundPosition: '0 0, 3px 3px',
              }}
            />
          ) : (
            <span
              className="h-4.5 w-4.5 rounded-[5px] border border-black/15"
              style={{ backgroundColor: normalized }}
            />
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent align="center" className="w-[224px] rounded-xl p-3">
        <div className="mb-2 flex items-center justify-between text-[11.5px] font-medium text-muted-foreground">
          <span>{title}</span>
          {allowTransparent ? (
            <button
              type="button"
              onClick={() => onChange('transparent')}
              className="cursor-pointer rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-surface-hover hover:text-foreground"
            >
              {clearLabel}
            </button>
          ) : null}
        </div>
        <div className="grid grid-cols-6 gap-1.5">
          {COLOR_SWATCHES.map((swatch) => (
            <button
              key={swatch}
              type="button"
              onClick={() => onChange(swatch)}
              className={`h-6 w-6 cursor-pointer rounded-[6px] border transition-transform hover:scale-105 ${
                color.toLowerCase() === swatch ? 'ring-2 ring-[#2563eb] ring-offset-1' : 'border-black/15'
              }`}
              style={{ backgroundColor: swatch }}
              aria-label={swatch}
            />
          ))}
        </div>
        <div className="mt-2.5 flex items-center gap-1.5">
          <input
            type="color"
            value={normalized.startsWith('#') ? normalized.slice(0, 7) : '#111318'}
            onChange={(e) => onChange(e.target.value)}
            className="h-7 w-8 cursor-pointer rounded border border-border bg-transparent p-0.5"
          />
          <input
            type="text"
            value={hexDraft}
            onChange={(e) => setHexDraft(e.target.value)}
            onBlur={() => {
              const trimmed = hexDraft.trim();
              if (trimmed) onChange(trimmed);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                const trimmed = hexDraft.trim();
                if (trimmed) onChange(trimmed);
              }
            }}
            className="h-7 min-w-0 flex-1 rounded-md border border-border bg-surface px-2 font-mono text-[11.5px] text-foreground outline-none focus:border-accent"
          />
        </div>
      </PopoverContent>
    </Popover>
  );
};

export const ElementSelectionToolbar: React.FC<ElementSelectionToolbarProps> = ({
  selection,
  stageWidth,
  stageHeight,
  propertiesOpen,
  onApplyStyle,
  onComment,
  onToggleProperties,
  onToggleLock,
}) => {
  const { t } = useI18n();
  const { elementKind, styles, rect } = selection;
  const isLocked = Boolean(selection.isLocked);
  const showText = elementKind === 'text' || elementKind === 'text-box';
  const showBox = elementKind === 'box' || elementKind === 'text-box';

  const fontSizeNum = Math.round(parsePxNumber(styles.fontSize, 14));
  const isBold = Number(styles.fontWeight) >= 600 || styles.fontWeight === 'bold';
  const isItalic = styles.fontStyle === 'italic';
  const isUnderline = styles.textDecoration.includes('underline');
  const radiusNum = Math.round(parsePxNumber(styles.borderRadius, 0));
  const borderWidthNum = Math.round(parsePxNumber(styles.borderWidth, 0));

  const [sizeDraft, setSizeDraft] = useState(String(fontSizeNum));
  useEffect(() => {
    setSizeDraft(String(fontSizeNum));
  }, [fontSizeNum]);

  // Estimate toolbar width to clamp cleanly within viewport bounds.
  const estWidth = isLocked
    ? 176
    : elementKind === 'text-box'
      ? 400
      : elementKind === 'text'
        ? 360
        : 280;
  const centerX = rect.left + rect.width / 2;
  const left = Math.max(12, Math.min(Math.max(12, stageWidth - estWidth - 12), centerX - estWidth / 2));
  const aboveTop = rect.top - 48;
  const belowTop = Math.min(Math.max(12, stageHeight - 50), rect.top + rect.height + 12);
  const top = aboveTop >= 12 ? aboveTop : belowTop;

  if (isLocked) {
    return (
      <div
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        style={{ left: `${left}px`, top: `${top}px` }}
        className="ae-glass ae-pop-in ae-toolbar-shadow absolute z-30 flex h-[38px] items-center gap-1.5 rounded-full border border-amber-500/35 bg-surface/95 px-2.5 text-foreground shadow-[0_8px_28px_rgba(17,19,24,0.13)] backdrop-blur-md"
      >
        <Icon icon="lucide:lock" className="h-3.5 w-3.5 text-amber-600" />
        <span className="text-[12px] font-medium text-foreground">{t('common.locked')}</span>
        <div className="mx-0.5 h-3.5 w-px bg-border" />
        <button
          type="button"
          onClick={onToggleLock}
          className="inline-flex h-6.5 cursor-pointer items-center gap-1 rounded-full bg-amber-500/12 px-2.5 text-[11.5px] font-semibold text-amber-700 transition-colors hover:bg-amber-500/20"
        >
          <Icon icon="lucide:lock-open" className="h-3 w-3" />
          <span>{t('common.unlock')}</span>
        </button>
      </div>
    );
  }

  const alignIcon =
    styles.textAlign === 'center'
      ? 'lucide:align-center'
      : styles.textAlign === 'right'
        ? 'lucide:align-right'
        : styles.textAlign === 'justify'
          ? 'lucide:align-justify'
          : 'lucide:align-left';

  return (
    <div
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      style={{ left: `${left}px`, top: `${top}px` }}
      className="ae-glass ae-pop-in ae-toolbar-shadow absolute z-30 flex h-[38px] items-center gap-0.5 rounded-full border border-border-strong bg-surface/95 px-2 text-foreground shadow-[0_8px_28px_rgba(17,19,24,0.13)] backdrop-blur-md"
    >
      {showText ? (
        <>
          {/* Font size dropdown */}
          <Popover>
            <PopoverTrigger asChild>
              <button
                type="button"
                title={t('selection.fontSizeTitle')}
                className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full border border-border bg-surface-elevated px-2.5 text-[12px] font-medium tabular-nums text-foreground hover:bg-surface-hover"
              >
                <span className="text-[11px] text-muted-foreground">TT</span>
                <span>{fontSizeNum}</span>
                <Icon icon="heroicons:chevron-down" className="h-3 w-3 text-muted-foreground" />
              </button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-[152px] rounded-xl p-1.5">
              <div className="mb-1 flex items-center gap-1 px-1">
                <input
                  type="number"
                  min={8}
                  max={160}
                  value={sizeDraft}
                  onChange={(e) => setSizeDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      const n = Number(sizeDraft);
                      if (Number.isFinite(n) && n >= 6) {
                        onApplyStyle({ fontSize: `${n}px` });
                      }
                    }
                  }}
                  className="h-7 w-full rounded-md border border-border bg-surface px-2 text-[12px] tabular-nums outline-none focus:border-accent"
                />
                <span className="text-[11px] text-muted-foreground">px</span>
              </div>
              <div className="grid max-h-[180px] grid-cols-3 gap-0.5 overflow-y-auto pt-1">
                {FONT_SIZE_PRESETS.map((sz) => (
                  <button
                    key={sz}
                    type="button"
                    onClick={() => onApplyStyle({ fontSize: `${sz}px` })}
                    className={`cursor-pointer rounded-md py-1 text-[11.5px] tabular-nums ${
                      sz === fontSizeNum
                        ? 'bg-[#e8f0fe] font-semibold text-[#1a73e8]'
                        : 'text-foreground hover:bg-surface-hover'
                    }`}
                  >
                    {sz}
                  </button>
                ))}
              </div>
            </PopoverContent>
          </Popover>

          <div className="ml-0.5">
            <SwatchButton
              color={styles.color}
              title={t('selection.textColorTitle')}
              clearLabel={t('common.clear')}
              onChange={(nextColor) => onApplyStyle({ color: nextColor })}
            />
          </div>
        </>
      ) : null}

      {elementKind === 'text' ? (
        <>
          <div className="mx-1 h-4 w-px bg-border" />
          <button
            type="button"
            title={t('selection.boldTitle')}
            onClick={() => onApplyStyle({ fontWeight: isBold ? '400' : '700' })}
            className={`inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-[7px] text-[13px] font-bold transition-colors ${
              isBold
                ? 'bg-[#e8f0fe] text-[#1a73e8]'
                : 'text-foreground hover:bg-surface-hover'
            }`}
          >
            B
          </button>
          <button
            type="button"
            title={t('selection.italicTitle')}
            onClick={() => onApplyStyle({ fontStyle: isItalic ? 'normal' : 'italic' })}
            className={`inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-[7px] font-serif text-[13px] italic transition-colors ${
              isItalic
                ? 'bg-[#e8f0fe] text-[#1a73e8]'
                : 'text-foreground hover:bg-surface-hover'
            }`}
          >
            I
          </button>
          <button
            type="button"
            title={t('selection.underlineTitle')}
            onClick={() =>
              onApplyStyle({ textDecoration: isUnderline ? 'none' : 'underline' })
            }
            className={`inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-[7px] text-[13px] underline transition-colors ${
              isUnderline
                ? 'bg-[#e8f0fe] text-[#1a73e8]'
                : 'text-foreground hover:bg-surface-hover'
            }`}
          >
            U
          </button>

          <Popover>
            <PopoverTrigger asChild>
              <button
                type="button"
                title={t('selection.textAlignTitle')}
                className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-[7px] text-foreground hover:bg-surface-hover"
              >
                <Icon icon={alignIcon} className="h-3.5 w-3.5" />
              </button>
            </PopoverTrigger>
            <PopoverContent align="center" className="flex w-auto gap-1 rounded-xl p-1">
              {(['left', 'center', 'right', 'justify'] as const).map((al) => (
                <button
                  key={al}
                  type="button"
                  onClick={() => onApplyStyle({ textAlign: al })}
                  className={`inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg ${
                    styles.textAlign === al
                      ? 'bg-[#e8f0fe] text-[#1a73e8]'
                      : 'text-foreground hover:bg-surface-hover'
                  }`}
                  aria-label={t('selection.alignAria', { align: t(`align.${al}`) })}
                >
                  <Icon icon={`lucide:align-${al}`} className="h-3.5 w-3.5" />
                </button>
              ))}
            </PopoverContent>
          </Popover>
        </>
      ) : null}

      {showBox ? (
        <>
          {showText ? <div className="mx-1 h-4 w-px bg-border" /> : null}
          <SwatchButton
            color={styles.backgroundColor}
            title={t('selection.fillColorTitle')}
            clearLabel={t('common.clear')}
            allowTransparent
            onChange={(nextBg) => onApplyStyle({ backgroundColor: nextBg })}
          />

          {/* Border popover */}
          <Popover>
            <PopoverTrigger asChild>
              <button
                type="button"
                title={t('selection.borderTitle')}
                className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-[7px] text-foreground hover:bg-surface-hover"
              >
                <Icon icon="lucide:square" className="h-3.5 w-3.5" />
              </button>
            </PopoverTrigger>
            <PopoverContent align="center" className="w-[210px] rounded-xl p-3">
              <div className="mb-2 flex items-center justify-between text-[11.5px] font-medium text-muted-foreground">
                <span>{t('selection.borderWidth')}</span>
                <span className="tabular-nums text-foreground">{borderWidthNum}px</span>
              </div>
              <Slider
                value={[Math.min(12, borderWidthNum)]}
                min={0}
                max={12}
                step={1}
                onValueChange={(vals) => {
                  const w = vals[0] ?? 0;
                  onApplyStyle({
                    borderWidth: `${w}px`,
                    borderStyle: w > 0 ? 'solid' : 'none',
                    borderColor:
                      w > 0 && styles.borderColor === 'transparent'
                        ? '#d4d6dc'
                        : styles.borderColor,
                  });
                }}
              />
              <div className="mt-2.5 flex items-center justify-between">
                <span className="text-[11.5px] text-muted-foreground">{t('selection.borderColor')}</span>
                <SwatchButton
                  color={styles.borderColor}
                  title={t('selection.borderColorTitle')}
                  clearLabel={t('common.clear')}
                  allowTransparent
                  onChange={(nextBc) =>
                    onApplyStyle({
                      borderColor: nextBc,
                      borderStyle: borderWidthNum > 0 ? 'solid' : 'none',
                    })
                  }
                />
              </div>
            </PopoverContent>
          </Popover>

          {/* Corner radius popover */}
          <Popover>
            <PopoverTrigger asChild>
              <button
                type="button"
                title={t('selection.cornerRadiusTitle', { radius: radiusNum })}
                className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-[7px] text-foreground hover:bg-surface-hover"
              >
                <Icon icon="lucide:square-round-corner" className="h-3.5 w-3.5" />
              </button>
            </PopoverTrigger>
            <PopoverContent align="center" className="w-[208px] rounded-xl p-3">
              <div className="mb-2 flex items-center justify-between text-[11.5px] font-medium text-muted-foreground">
                <span>{t('selection.cornerRadius')}</span>
                <span className="tabular-nums text-foreground">{radiusNum}px</span>
              </div>
              <Slider
                value={[Math.min(32, radiusNum)]}
                min={0}
                max={32}
                step={1}
                onValueChange={(vals) => onApplyStyle({ borderRadius: `${vals[0] ?? 0}px` })}
              />
              <div className="mt-2.5 flex flex-wrap gap-1">
                {RADIUS_PRESETS.map((rad) => (
                  <button
                    key={rad}
                    type="button"
                    onClick={() => onApplyStyle({ borderRadius: `${rad}px` })}
                    className={`cursor-pointer rounded-md border px-1.5 py-0.5 text-[11px] tabular-nums ${
                      radiusNum === rad
                        ? 'border-[#1a73e8]/35 bg-[#e8f0fe] text-[#1a73e8]'
                        : 'border-border bg-surface hover:bg-surface-hover'
                    }`}
                  >
                    {rad === 999 ? t('selection.radiusFull') : rad}
                  </button>
                ))}
              </div>
            </PopoverContent>
          </Popover>

          {/* Padding popover */}
          <Popover>
            <PopoverTrigger asChild>
              <button
                type="button"
                title={t('selection.paddingTitle', { padding: styles.padding })}
                className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-[7px] text-foreground hover:bg-surface-hover"
              >
                <Icon icon="lucide:scan" className="h-3.5 w-3.5" />
              </button>
            </PopoverTrigger>
            <PopoverContent align="center" className="w-[196px] rounded-xl p-3">
              <div className="mb-2 text-[11.5px] font-medium text-muted-foreground">
                {t('selection.padding')}
              </div>
              <div className="flex flex-wrap gap-1">
                {PADDING_PRESETS.map((pad) => (
                  <button
                    key={pad}
                    type="button"
                    onClick={() => onApplyStyle({ padding: pad })}
                    className={`cursor-pointer rounded-md border px-2 py-0.5 text-[11px] tabular-nums ${
                      styles.padding === pad
                        ? 'border-[#1a73e8]/35 bg-[#e8f0fe] text-[#1a73e8]'
                        : 'border-border bg-surface hover:bg-surface-hover'
                    }`}
                  >
                    {pad}
                  </button>
                ))}
              </div>
            </PopoverContent>
          </Popover>
        </>
      ) : null}

      <div className="mx-1 h-4 w-px bg-border" />

      <button
        type="button"
        title={t('selection.addCommentTitle')}
        onClick={onComment}
        className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-[7px] text-foreground hover:bg-surface-hover"
        aria-label={t('selection.addCommentAria')}
      >
        <Icon icon="lucide:message-circle" className="h-3.5 w-3.5" />
      </button>

      <button
        type="button"
        title={t('selection.lockElementTitle')}
        onClick={onToggleLock}
        className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-[7px] text-foreground hover:bg-surface-hover"
        aria-label={t('selection.lockElementAria')}
      >
        <Icon icon="lucide:lock-open" className="h-3.5 w-3.5" />
      </button>

      <button
        type="button"
        title={t('selection.propertiesTitle')}
        onClick={onToggleProperties}
        className={`inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-[7px] transition-colors ${
          propertiesOpen
            ? 'bg-[#e8f0fe] text-[#1a73e8]'
            : 'text-foreground hover:bg-surface-hover'
        }`}
        aria-label={t('selection.propertiesAria')}
      >
        <Icon icon="lucide:ellipsis" className="h-4 w-4" />
      </button>
    </div>
  );
};
