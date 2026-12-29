import { isSemanticLocked, itemLockKeys } from '@antielement/shared';
import React, { useMemo, useState } from 'react';
import { Icon } from '@iconify/react';
import { Input } from '../../components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '../../components/ui/popover';
import { useWorkbenchText } from '../workbenchMessages';
import { normalizeHex, RAMP_STEPS } from './paletteColorMath';
import {
  evaluateSemanticContrastPairs,
  SEMANTIC_TOKEN_KEYS,
  type NormalizedPaletteRamp,
  type SemanticTokenKey,
  type SemanticTokenSet,
} from './paletteHelpers';

interface SemanticContrastAndPreviewProps {
  ramps: NormalizedPaletteRamp[];
  semanticTokens: SemanticTokenSet;
  selectedSwatchKey: string | null;
  lockedItems: Set<string>;
  locked: boolean;
  busy: boolean;
  onSelectToken: (itemKey: string, label: string, hex: string) => void;
  onUpdateSemanticToken: (
    theme: 'light' | 'dark',
    tokenKey: SemanticTokenKey,
    hex: string,
  ) => Promise<void>;
}

const SemanticTokenRow: React.FC<{
  theme: 'light' | 'dark';
  tokenKey: SemanticTokenKey;
  hex: string;
  ramps: NormalizedPaletteRamp[];
  selected: boolean;
  disabled: boolean;
  onSelect: () => void;
  onChange: (nextHex: string) => void;
}> = ({ theme, tokenKey, hex, ramps, selected, disabled, onSelect, onChange }) => {
  const [draft, setDraft] = useState(hex);

  return (
    <div
      onClick={onSelect}
      className={`flex cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 transition-colors ${
        selected
          ? 'border-accent bg-accent-soft/45'
          : 'border-border bg-surface hover:border-border-strong'
      }`}
    >
      <div className="flex min-w-0 items-center gap-2">
        <Popover>
          <PopoverTrigger asChild>
            <button
              type="button"
              disabled={disabled}
              onClick={(e) => {
                e.stopPropagation();
                setDraft(hex);
              }}
              className="h-6 w-6 shrink-0 cursor-pointer rounded-md border border-black/15 shadow-2xs disabled:cursor-not-allowed"
              style={{ backgroundColor: hex }}
              aria-label={`${theme} ${tokenKey}`}
            />
          </PopoverTrigger>
          <PopoverContent
            align="start"
            className="w-64 space-y-2.5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="font-mono text-[11.5px] font-semibold text-foreground">
              {theme}.{tokenKey}
            </div>
            {ramps.length > 0 ? (
              <div className="max-h-36 space-y-1.5 overflow-y-auto">
                {ramps.map((r) => (
                  <div key={r.id}>
                    <div className="mb-0.5 text-[10px] text-muted-foreground">{r.name}</div>
                    <div className="grid grid-cols-11 gap-0.5">
                      {RAMP_STEPS.map((st) => {
                        const c = r.swatches[String(st)] ?? r.seed;
                        return (
                          <button
                            key={st}
                            type="button"
                            onClick={() => {
                              setDraft(c);
                              onChange(c);
                            }}
                            className="h-4 w-full cursor-pointer rounded-xs border border-black/10"
                            style={{ backgroundColor: c }}
                            title={`${r.name} ${st}: ${c}`}
                          />
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            ) : null}
            <div className="flex items-center gap-2 pt-1">
              <input
                type="color"
                value={normalizeHex(draft) ?? hex}
                onChange={(e) => {
                  setDraft(e.target.value);
                  onChange(e.target.value);
                }}
                className="h-8 w-9 cursor-pointer rounded border border-border bg-transparent p-0.5"
              />
              <Input
                value={draft}
                onChange={(e) => {
                  setDraft(e.target.value);
                  const clean = normalizeHex(e.target.value);
                  if (clean) onChange(clean);
                }}
                className="h-8 font-mono text-[12px]"
              />
            </div>
          </PopoverContent>
        </Popover>

        <span className="truncate font-mono text-[12px] font-medium text-foreground">
          {tokenKey}
        </span>
      </div>

      <span className="font-mono text-[11px] text-muted-foreground">{hex}</span>
    </div>
  );
};

const LiveMiniUiSpecimenCard: React.FC<{
  title: string;
  tokens: Record<SemanticTokenKey, string>;
}> = ({ title, tokens }) => (
  <div
    className="flex flex-col justify-between rounded-xl border p-4 transition-colors"
    style={{
      backgroundColor: tokens.background,
      borderColor: tokens.border,
      color: tokens.foreground,
    }}
  >
    <div className="mb-3 flex items-center justify-between">
      <span className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: tokens.muted }}>
        {title}
      </span>
      <span
        className="rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
        style={{
          backgroundColor: `${tokens.success}22`,
          color: tokens.success,
        }}
      >
        ● Live Tokens
      </span>
    </div>

    <div
      className="space-y-3 rounded-xl border p-3.5 shadow-2xs"
      style={{
        backgroundColor: tokens.surface,
        borderColor: tokens.border,
      }}
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="text-[13.5px] font-semibold" style={{ color: tokens.foreground }}>
            Revenue Velocity
          </div>
          <div className="text-[11.5px]" style={{ color: tokens.muted }}>
            Perceptual contrast & surface hierarchy
          </div>
        </div>
        <span className="font-mono text-[15px] font-bold" style={{ color: tokens.accent }}>
          +28.4%
        </span>
      </div>

      <div
        className="flex items-center justify-between rounded-lg border px-2.5 py-1.5 text-[11.5px]"
        style={{
          backgroundColor: tokens.background,
          borderColor: tokens.border,
          color: tokens.muted,
        }}
      >
        <span>design-tokens@vibit.studio</span>
        <span className="font-mono text-[10.5px]" style={{ color: tokens.foreground }}>
          Verified
        </span>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
        <div className="flex items-center gap-1.5 text-[10.5px] font-medium">
          <span
            className="rounded-md px-1.5 py-0.5"
            style={{ backgroundColor: `${tokens.warning}24`, color: tokens.warning }}
          >
            Pending 2
          </span>
          <span
            className="rounded-md px-1.5 py-0.5"
            style={{ backgroundColor: `${tokens.danger}22`, color: tokens.danger }}
          >
            Alert 1
          </span>
        </div>

        <span
          className="inline-flex items-center rounded-lg px-2.5 py-1 text-[11.5px] font-semibold text-white"
          style={{ backgroundColor: tokens.accent }}
        >
          Deploy Theme
        </span>
      </div>
    </div>
  </div>
);

export const SemanticContrastAndPreview: React.FC<SemanticContrastAndPreviewProps> = ({
  ramps,
  semanticTokens,
  selectedSwatchKey,
  lockedItems,
  locked,
  busy,
  onSelectToken,
  onUpdateSemanticToken,
}) => {
  const { wt } = useWorkbenchText();
  const [auditTheme, setAuditTheme] = useState<'light' | 'dark'>('light');

  const lightPairs = useMemo(
    () => evaluateSemanticContrastPairs(semanticTokens.light),
    [semanticTokens.light],
  );
  const darkPairs = useMemo(
    () => evaluateSemanticContrastPairs(semanticTokens.dark),
    [semanticTokens.dark],
  );

  const activePairs = auditTheme === 'light' ? lightPairs : darkPairs;
  const lowCount =
    lightPairs.filter((p) => p.lowContrast).length +
    darkPairs.filter((p) => p.lowContrast).length;

  return (
    <div className="space-y-4">
      {/* Side-by-side Light / Dark Semantic Token Mapper & Contrast Matrix */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <section className="rounded-2xl border border-border bg-surface p-4">
          <div className="mb-3 flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-foreground">
              <Icon icon="lucide:pipette" className="h-4 w-4 text-accent" />
              {wt('wb.palette.semanticTitle')}
            </span>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <div className="text-[11.5px] font-semibold text-muted-foreground">
                {wt('wb.palette.themeLight')}
              </div>
              {SEMANTIC_TOKEN_KEYS.map((key) => {
                const itemKey = `semantic.light.${key}`;
                const hex = semanticTokens.light[key];
                return (
                  <SemanticTokenRow
                    key={itemKey}
                    theme="light"
                    tokenKey={key}
                    hex={hex}
                    ramps={ramps}
                    selected={selectedSwatchKey === itemKey}
                    disabled={locked || busy || isSemanticLocked(itemLockKeys(lockedItems), 'light', key)}
                    onSelect={() => onSelectToken(itemKey, `Light · ${key}`, hex)}
                    onChange={(nextHex) => void onUpdateSemanticToken('light', key, nextHex)}
                  />
                );
              })}
            </div>

            <div className="space-y-1.5">
              <div className="text-[11.5px] font-semibold text-muted-foreground">
                {wt('wb.palette.themeDark')}
              </div>
              {SEMANTIC_TOKEN_KEYS.map((key) => {
                const itemKey = `semantic.dark.${key}`;
                const hex = semanticTokens.dark[key];
                return (
                  <SemanticTokenRow
                    key={itemKey}
                    theme="dark"
                    tokenKey={key}
                    hex={hex}
                    ramps={ramps}
                    selected={selectedSwatchKey === itemKey}
                    disabled={locked || busy || isSemanticLocked(itemLockKeys(lockedItems), 'dark', key)}
                    onSelect={() => onSelectToken(itemKey, `Dark · ${key}`, hex)}
                    onChange={(nextHex) => void onUpdateSemanticToken('dark', key, nextHex)}
                  />
                );
              })}
            </div>
          </div>
        </section>

        {/* WCAG AA/AAA & APCA Lc Contrast Matrix */}
        <section className="rounded-2xl border border-border bg-surface p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="text-[13px] font-semibold text-foreground">
                {wt('wb.palette.contrastTitle')}
              </span>
              <span
                className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                  lowCount > 0
                    ? 'bg-danger-soft text-danger'
                    : 'bg-success-soft text-success'
                }`}
              >
                {lowCount > 0
                  ? wt('wb.palette.lowContrastCount', { count: lowCount })
                  : wt('wb.palette.allContrastPass')}
              </span>
            </div>

            <div className="inline-flex items-center rounded-lg border border-border bg-surface-elevated p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setAuditTheme('light')}
                className={`cursor-pointer rounded-md px-2 py-1 font-medium ${
                  auditTheme === 'light'
                    ? 'bg-surface text-foreground shadow-2xs'
                    : 'text-muted-foreground'
                }`}
              >
                {wt('wb.palette.themeLight')}
              </button>
              <button
                type="button"
                onClick={() => setAuditTheme('dark')}
                className={`cursor-pointer rounded-md px-2 py-1 font-medium ${
                  auditTheme === 'dark'
                    ? 'bg-surface text-foreground shadow-2xs'
                    : 'text-muted-foreground'
                }`}
              >
                {wt('wb.palette.themeDark')}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {activePairs.map((pair) => (
              <div
                key={pair.id}
                className={`flex items-center justify-between gap-2.5 rounded-xl border p-2.5 ${
                  pair.lowContrast
                    ? 'border-danger/45 bg-danger-soft/40'
                    : 'border-border bg-surface-elevated/45'
                }`}
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <span
                    className="inline-flex h-9 w-11 shrink-0 items-center justify-center rounded-lg border border-black/10 font-semibold text-[13px]"
                    style={{
                      backgroundColor: pair.bgHex,
                      color: pair.fgHex,
                    }}
                  >
                    Aa
                  </span>
                  <div className="min-w-0">
                    <div className="truncate font-mono text-[11.5px] font-medium text-foreground">
                      {pair.fgKey} / {pair.bgKey}
                    </div>
                    <div className="font-mono text-[10.5px] text-muted-foreground">
                      {pair.wcag.ratio}:1 · Lc {pair.apca.lc > 0 ? `+${pair.apca.lc}` : pair.apca.lc}
                    </div>
                  </div>
                </div>

                <span
                  className={`shrink-0 rounded-md px-1.5 py-0.5 font-mono text-[10.5px] font-semibold ${
                    pair.lowContrast
                      ? 'bg-danger/15 text-danger'
                      : 'bg-success/15 text-success'
                  }`}
                >
                  {pair.lowContrast ? 'LOW' : pair.wcag.level}
                </span>
              </div>
            ))}
          </div>
        </section>
      </div>

      {/* Live Mini UI Preview */}
      <section className="rounded-2xl border border-border bg-surface p-4">
        <div className="mb-3 flex items-center justify-between">
          <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-foreground">
            <Icon icon="lucide:layout-grid" className="h-4 w-4 text-accent" />
            {wt('wb.palette.previewTitle')}
          </span>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <LiveMiniUiSpecimenCard
            title={wt('wb.palette.themeLight')}
            tokens={semanticTokens.light}
          />
          <LiveMiniUiSpecimenCard
            title={wt('wb.palette.themeDark')}
            tokens={semanticTokens.dark}
          />
        </div>
      </section>
    </div>
  );
};
