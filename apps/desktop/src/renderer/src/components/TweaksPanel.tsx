import React, { useEffect, useMemo, useState } from 'react';
import { Icon } from '@iconify/react';
import {
  areTweakValuesEqual, computeEffectiveTweaks, type ArtifactTweakState, type TweakConflictItem,
  type TweakFieldControlKind, type TweakFieldOption, type TweakFieldSchema, type TweakSchemaMap,
} from '@antielement/shared';
import { useI18n } from '../i18n';
import { cn } from '../lib/utils';
import { Button } from './ui/button';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import { Slider } from './ui/slider';
import { Switch } from './ui/switch';

export type TweakSaveState = 'idle' | 'saving' | 'saved' | 'error';
export type TweakConflictChoice = 'keep-local' | 'accept-remote';

export interface TweaksPanelFieldSchema extends Omit<TweakFieldSchema, 'kind'> {
  kind?: TweakFieldControlKind;
  control?: TweakFieldControlKind;
}

export type TweaksPanelSchemaMap = Record<string, TweaksPanelFieldSchema>;

export interface TweaksPanelProps {
  tweakState: ArtifactTweakState | null;
  schema?: TweaksPanelSchemaMap | TweakSchemaMap | null;
  locked?: boolean;
  saveState?: TweakSaveState;
  saveError?: string | null;
  conflicts?: TweakConflictItem[];
  onSetTweaks: (edits: Record<string, unknown>) => void;
  onResetTweaks: (keys?: string[]) => void;
  onResolveConflict: (key: string, choice: TweakConflictChoice) => void;
  onDismissDeletedConflict: (key: string) => void;
  onReplay?: () => void;
  onRetrySave?: () => void;
  onClose?: () => void;
  embedded?: boolean;
  className?: string;
}

export interface InferredNumberRange { min: number; max: number; step: number; unit?: string; }

export interface TweakFieldDescriptor {
  key: string; label: string; description?: string; group?: string;
  control: 'boolean' | 'color' | 'segmented' | 'select' | 'number' | 'text';
  range?: InferredNumberRange; options?: TweakFieldOption[]; unit?: string;
}

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const FUNC_COLOR_RE = /^(?:rgba?|hsla?|oklch|oklab)\(\s*[^)]+\)$/i;

export function isCssColorString(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const s = value.trim();
  return HEX_COLOR_RE.test(s) || FUNC_COLOR_RE.test(s);
}

export function toHexColorInputValue(raw: string): string {
  const s = raw.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toLowerCase();
  if (/^#[0-9a-fA-F]{8}$/.test(s)) return s.slice(0, 7).toLowerCase();
  if (/^#[0-9a-fA-F]{3,4}$/.test(s)) return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`.toLowerCase();
  const rgb = s.match(/^rgba?\(\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*[, ]\s*(\d{1,3})/i);
  if (rgb) {
    const h = (n: string) => Math.min(255, Math.max(0, Number(n))).toString(16).padStart(2, '0');
    return `#${h(rgb[1]!)}${h(rgb[2]!)}${h(rgb[3]!)}`;
  }
  return '#111318';
}

export function humanizeTweakKey(key: string): string {
  const s = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim();
  return s ? s.replace(/\b[a-z]/g, (c) => c.toUpperCase()) : key;
}

function ceilNiceNumber(n: number): number {
  if (!Number.isFinite(n) || n <= 0) return 10;
  const exp = Math.pow(10, Math.floor(Math.log10(n)));
  const f = n / exp;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * exp;
}

export function roundToStep(value: number, step: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(step) || step <= 0) return value;
  const s = String(step);
  const dot = s.indexOf('.');
  return Number(value.toFixed(dot === -1 ? 0 : Math.min(6, s.length - dot - 1)));
}

export function inferNumberRange(
  key: string,
  currentValue: number,
  defaultValue?: unknown,
  fieldSchema?: TweaksPanelFieldSchema,
): InferredNumberRange {
  const defNum = typeof defaultValue === 'number' && Number.isFinite(defaultValue) ? defaultValue : currentValue;
  const peak = Math.max(currentValue, defNum);
  const low = Math.min(currentValue, defNum);
  const bothInt = Number.isInteger(currentValue) && Number.isInteger(defNum);

  let h: InferredNumberRange;
  if (/(?:duration|delay)/i.test(key)) {
    h = { min: Math.min(0, low), max: peak <= 1500 ? 1500 : ceilNiceNumber(peak), step: 10, unit: 'ms' };
  } else if (/(?:speed|scale|intensity|bounce|damping)/i.test(key)) {
    h = { min: Math.min(0, low), max: peak <= 2 ? 2 : ceilNiceNumber(peak), step: 0.05 };
  } else if (/(?:radius|gap|padding)/i.test(key)) {
    h = { min: Math.min(0, low), max: peak <= 48 ? 48 : ceilNiceNumber(peak), step: 1, unit: 'px' };
  } else if (low < 0) {
    const span = Math.max(10, ceilNiceNumber(Math.max(Math.abs(low), Math.abs(peak)) * 2));
    h = { min: -span, max: span, step: bothInt ? 1 : 0.05 };
  } else if (peak === 0) {
    h = { min: 0, max: 100, step: 1 };
  } else if (!bothInt && peak <= 1) {
    h = { min: 0, max: 1, step: 0.01 };
  } else if (!bothInt) {
    const max = Math.max(2, ceilNiceNumber(peak * 2));
    h = { min: 0, max, step: max <= 10 ? 0.05 : 0.1 };
  } else {
    h = { min: 0, max: Math.max(10, ceilNiceNumber(peak * 2)), step: 1 };
  }

  const unit = fieldSchema?.unit !== undefined ? (fieldSchema.unit || undefined) : h.unit;
  return {
    min: typeof fieldSchema?.min === 'number' ? fieldSchema.min : h.min,
    max: typeof fieldSchema?.max === 'number' ? fieldSchema.max : h.max,
    step: typeof fieldSchema?.step === 'number' && fieldSchema.step > 0 ? fieldSchema.step : h.step,
    ...(unit ? { unit } : {}),
  };
}

export function inferTweakFieldDescriptor(
  key: string,
  value: unknown,
  defaultValue?: unknown,
  fieldSchema?: TweaksPanelFieldSchema,
): TweakFieldDescriptor {
  const label = fieldSchema?.label?.trim() || humanizeTweakKey(key);
  const explicit = fieldSchema?.control ?? fieldSchema?.kind;
  const sample = value !== undefined ? value : defaultValue;
  const options = Array.isArray(fieldSchema?.options) ? fieldSchema.options : undefined;
  const base = { key, label, description: fieldSchema?.description, group: fieldSchema?.group };

  if (options && options.length > 0) {
    const seg = options.length <= 3 && options.every((o) => String(o.label).trim().length <= 12);
    return { ...base, control: seg ? 'segmented' : 'select', options, unit: fieldSchema?.unit };
  }
  if (explicit === 'boolean' || (explicit === undefined && typeof sample === 'boolean')) {
    return { ...base, control: 'boolean' };
  }
  if (explicit === 'color' || (explicit === undefined && isCssColorString(sample))) {
    return { ...base, control: 'color' };
  }
  if (explicit === 'number' || explicit === 'range' || (explicit === undefined && typeof sample === 'number' && Number.isFinite(sample))) {
    const range = inferNumberRange(key, typeof value === 'number' && Number.isFinite(value) ? value : 0, defaultValue, fieldSchema);
    return { ...base, control: 'number', range, unit: range.unit };
  }
  return { ...base, control: 'text', unit: fieldSchema?.unit };
}

export function formatTweakDisplayValue(value: unknown, unit?: string): string {
  if (value === undefined || value === null) return '—';
  if (typeof value === 'number') return `${value}${unit ?? ''}`;
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'string') return value;
  try { return JSON.stringify(value); } catch { return String(value); }
}

const TweakDraftInput: React.FC<{
  value: string; unit?: string; numeric?: boolean; className?: string;
  disabled?: boolean; ariaLabel: string; onCommit: (raw: string) => boolean;
}> = ({ value, unit, numeric, className, disabled, ariaLabel, onCommit }) => {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => {
    if (!onCommit(draft.trim())) setDraft(value);
  };
  return (
    <div className={cn('flex h-8 items-center rounded-lg border border-border bg-surface px-2 focus-within:border-accent', className)}>
      <input
        type="text" inputMode={numeric ? 'decimal' : undefined} aria-label={ariaLabel} disabled={disabled}
        value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={commit}
        onKeyDown={(e) => { if (e.key === 'Enter') { commit(); e.currentTarget.blur(); } }}
        className={cn('w-full min-w-0 bg-transparent font-mono text-[12px] text-foreground outline-none disabled:cursor-not-allowed', numeric && 'text-right tabular-nums')}
      />
      {unit ? <span className="ml-1 shrink-0 text-[10.5px] text-subtle-foreground">{unit}</span> : null}
    </div>
  );
};

const TweakPopoverSelect: React.FC<{
  value: unknown; options: TweakFieldOption[]; disabled?: boolean;
  placeholder: string; ariaLabel: string; onSelect: (next: string | number) => void;
}> = ({ value, options, disabled, placeholder, ariaLabel, onSelect }) => {
  const [open, setOpen] = useState(false);
  const current = options.find((opt) => areTweakValuesEqual(opt.value, value));
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button" disabled={disabled} aria-label={ariaLabel}
          className="flex h-8 w-full cursor-pointer items-center justify-between gap-2 rounded-lg border border-border bg-surface px-2.5 text-[12px] text-foreground transition-colors hover:border-border-strong disabled:cursor-not-allowed disabled:opacity-50"
        >
          <span className="truncate">{current ? current.label : String(value ?? placeholder)}</span>
          <Icon icon="heroicons:chevron-down" className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-56 p-1.5">
        <div className="ae-scroll-y max-h-56 space-y-0.5">
          {options.map((opt) => {
            const active = areTweakValuesEqual(opt.value, value);
            return (
              <button
                key={String(opt.value)} type="button" onClick={() => { onSelect(opt.value); setOpen(false); }}
                className={cn('flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] transition-colors', active ? 'bg-accent-soft font-medium text-accent' : 'text-foreground hover:bg-surface-hover')}
              >
                <span className="truncate">{opt.label}</span>
                {active ? <Icon icon="heroicons:check" className="h-3.5 w-3.5 shrink-0" /> : null}
              </button>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
};

export const TweaksPanel: React.FC<TweaksPanelProps> = ({
  tweakState, schema, locked = false, saveState = 'idle', saveError = null, conflicts = [],
  onSetTweaks, onResetTweaks, onResolveConflict, onDismissDeletedConflict,
  onReplay, onRetrySave, onClose, embedded = false, className,
}) => {
  const { t } = useI18n();
  const effectiveSchema = (schema ?? tweakState?.schema ?? null) as TweaksPanelSchemaMap | null;
  const designDefaults = tweakState?.designDefaults ?? {};
  const userOverrides = tweakState?.userOverrides ?? {};
  const effectiveValues = useMemo(
    () => tweakState?.effectiveValues ?? computeEffectiveTweaks(designDefaults, userOverrides),
    [tweakState, designDefaults, userOverrides],
  );

  const overriddenKeys = useMemo(
    () => Object.keys(userOverrides).filter(
      (k) => userOverrides[k] !== undefined &&
        (!Object.prototype.hasOwnProperty.call(designDefaults, k) || !areTweakValuesEqual(userOverrides[k], designDefaults[k])),
    ),
    [userOverrides, designDefaults],
  );
  const overriddenSet = useMemo(() => new Set(overriddenKeys), [overriddenKeys]);
  const deletedConflicts = useMemo(() => conflicts.filter((c) => c.deleted), [conflicts]);
  const activeConflictByKey = useMemo(() => {
    const map = new Map<string, TweakConflictItem>();
    for (const item of conflicts) if (!item.deleted) map.set(item.key, item);
    return map;
  }, [conflicts]);

  const orderedKeys = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    const add = (k: string) => { if (!seen.has(k)) { seen.add(k); list.push(k); } };
    for (const k of Object.keys(designDefaults)) if (designDefaults[k] !== undefined) add(k);
    for (const k of Object.keys(effectiveValues)) if (effectiveValues[k] !== undefined) add(k);
    for (const k of activeConflictByKey.keys()) add(k);
    return list;
  }, [designDefaults, effectiveValues, activeConflictByKey]);

  const groupedDescriptors = useMemo(() => {
    const descriptors = orderedKeys.map((k) =>
      inferTweakFieldDescriptor(k, effectiveValues[k], designDefaults[k], effectiveSchema?.[k]),
    );
    if (!descriptors.some((d) => Boolean(d.group?.trim()))) {
      return [{ group: null as string | null, items: descriptors }];
    }
    const groups: Array<{ group: string | null; items: TweakFieldDescriptor[] }> = [];
    const indexByName = new Map<string, number>();
    for (const desc of descriptors) {
      const name = desc.group?.trim() || t('tweaks.defaultGroup');
      const idx = indexByName.get(name);
      if (idx === undefined) {
        indexByName.set(name, groups.length);
        groups.push({ group: name, items: [desc] });
      } else {
        groups[idx]!.items.push(desc);
      }
    }
    return groups;
  }, [orderedKeys, effectiveValues, designDefaults, effectiveSchema, t]);

  const ShellTag = embedded ? 'div' : 'aside';
  const shellClasses = embedded
    ? cn('flex min-h-0 flex-1 flex-col overflow-hidden', className)
    : cn(
        'ae-glass ae-drawer-in absolute top-3.5 right-3.5 bottom-3.5 z-25 flex w-[328px] max-w-[calc(100vw-28px)] flex-col overflow-hidden rounded-[16px] border border-border-strong shadow-[var(--ae-shadow-float)]',
        className,
      );

  return (
    <ShellTag aria-label={t('tweaks.asideAria')} onPointerDown={embedded ? undefined : (e) => e.stopPropagation()} className={shellClasses}>
      <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="text-[14.5px] font-semibold tracking-[-0.015em] text-foreground">{t('tweaks.title')}</span>
          {overriddenKeys.length > 0 ? (
            <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[10.5px] font-semibold text-accent">
              {t('tweaks.modifiedCount', { count: overriddenKeys.length })}
            </span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {onReplay ? (
            <Button variant="ghost" size="xs" onClick={onReplay} title={t('tweaks.replayTooltip')} aria-label={t('canvas.replayAria')}>
              <Icon icon="heroicons:arrow-path" className="h-3.5 w-3.5" />
              <span>{t('tweaks.replay')}</span>
            </Button>
          ) : null}
          <Button variant="ghost" size="xs" disabled={locked || overriddenKeys.length === 0} onClick={() => onResetTweaks()} title={t('tweaks.resetAllTooltip')}>
            {t('tweaks.resetAll')}
          </Button>
          {onClose ? (
            <Button variant="ghost" size="icon" onClick={onClose} aria-label={t('tweaks.closeAria')}>
              <Icon icon="heroicons:x-mark" className="h-4 w-4" />
            </Button>
          ) : null}
        </div>
      </div>

      {locked ? (
        <div className="flex items-center gap-1.5 border-b border-amber-500/25 bg-amber-500/[0.08] px-4 py-2 text-[12px] font-medium text-amber-800">
          <Icon icon="lucide:lock" className="h-3.5 w-3.5 shrink-0 text-amber-600" />
          <span>{t('tweaks.lockedBanner')}</span>
        </div>
      ) : null}

      {orderedKeys.length === 0 && deletedConflicts.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
          <Icon icon="heroicons:swatch" className="mb-2 h-6 w-6 text-subtle-foreground" />
          <div className="text-[13px] font-medium text-foreground">{t('tweaks.emptyTitle')}</div>
          <p className="mt-1 text-[12px] text-muted-foreground">{t('tweaks.emptyDesc')}</p>
        </div>
      ) : (
        <div className="ae-scroll-y min-h-0 flex-1 space-y-4 py-3.5 pr-2.5 pl-4">
          {deletedConflicts.map((c) => (
            <div key={`deleted-${c.key}`} data-conflict-key={c.key} data-conflict-kind="deleted" className="flex items-start justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/[0.08] p-2.5 text-[12px]">
              <div className="min-w-0 space-y-0.5">
                <div className="font-semibold text-foreground">{t('tweaks.conflictDeletedTitle', { key: c.key })}</div>
                <div className="text-[11.5px] text-muted-foreground">{t('tweaks.conflictDeletedDesc', { value: formatTweakDisplayValue(c.localValue) })}</div>
              </div>
              <Button variant="ghost" size="xs" onClick={() => onDismissDeletedConflict(c.key)} aria-label={t('tweaks.dismissConflictAria', { key: c.key })}>
                {t('tweaks.dismissConflict')}
              </Button>
            </div>
          ))}

          {groupedDescriptors.map(({ group, items }, groupIdx) => (
            <section key={group ?? '__default'} className={cn('space-y-3', groupIdx > 0 && 'border-t border-border pt-3.5')}>
              {group ? <div className="text-[12px] font-semibold text-foreground">{group}</div> : null}

              {items.map(({ key, label, control, range, options, unit }) => {
                const rawVal = effectiveValues[key];
                const isOverridden = overriddenSet.has(key);
                const formattedDefault = formatTweakDisplayValue(designDefaults[key], unit);
                const conflict = activeConflictByKey.get(key);
                const numVal = typeof rawVal === 'number' && Number.isFinite(rawVal) ? rawVal : 0;
                const strVal = typeof rawVal === 'string' ? rawVal : rawVal == null ? '' : formatTweakDisplayValue(rawVal);

                return (
                  <div key={key} data-tweak-key={key} className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        {isOverridden ? (
                          <span data-testid={`tweak-override-dot-${key}`} title={t('tweaks.overriddenBadge', { value: formattedDefault })} className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
                        ) : null}
                        <span className="truncate text-[12px] font-medium text-foreground">{label}</span>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        {control === 'boolean' ? (
                          <Switch checked={Boolean(rawVal)} disabled={locked} aria-label={label} onCheckedChange={(checked) => onSetTweaks({ [key]: checked })} />
                        ) : null}
                        {isOverridden ? (
                          <button
                            type="button"
                            disabled={locked}
                            onClick={() => onResetTweaks([key])}
                            title={t('tweaks.resetFieldTitle', { value: formattedDefault })}
                            aria-label={t('tweaks.resetFieldAria', { label, value: formattedDefault })}
                            className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-1.5 text-[11px] font-medium text-accent transition-colors hover:bg-accent-soft disabled:cursor-not-allowed disabled:opacity-45"
                          >
                            <Icon icon="lucide:undo-2" className="h-3 w-3" />
                            <span>{t('common.reset')}</span>
                          </button>
                        ) : null}
                      </div>
                    </div>

                    {control === 'number' && range ? (
                      <div className="flex items-center gap-2.5">
                        <Slider
                          disabled={locked} aria-label={label} value={[Math.min(range.max, Math.max(range.min, numVal))]}
                          min={range.min} max={range.max} step={range.step}
                          onValueChange={(vals) => onSetTweaks({ [key]: roundToStep(vals[0] ?? range.min, range.step) })}
                        />
                        <TweakDraftInput
                          numeric className="w-20 shrink-0" value={String(numVal)} unit={unit} disabled={locked} ariaLabel={label}
                          onCommit={(raw) => {
                            const parsed = Number(raw);
                            if (!Number.isFinite(parsed)) return false;
                            const next = roundToStep(parsed, range.step);
                            if (next !== numVal) onSetTweaks({ [key]: next });
                            return next !== numVal;
                          }}
                        />
                      </div>
                    ) : null}

                    {control === 'color' ? (
                      <div className="flex items-center gap-1.5">
                        <input
                          type="color" disabled={locked} aria-label={label}
                          value={toHexColorInputValue(typeof rawVal === 'string' ? rawVal : '')}
                          onChange={(e) => onSetTweaks({ [key]: e.target.value })}
                          className="h-8 w-8 shrink-0 cursor-pointer rounded-lg border border-border bg-transparent p-0.5 disabled:cursor-not-allowed"
                        />
                        <div className="min-w-0 flex-1">
                          <TweakDraftInput
                            value={strVal} disabled={locked} ariaLabel={label}
                            onCommit={(next) => { if (!next || next === strVal) return false; onSetTweaks({ [key]: next }); return true; }}
                          />
                        </div>
                      </div>
                    ) : null}

                    {control === 'segmented' && options ? (
                      <div className="flex items-center rounded-lg border border-border bg-surface p-0.5">
                        {options.map((opt) => {
                          const active = areTweakValuesEqual(opt.value, rawVal);
                          return (
                            <button
                              key={String(opt.value)} type="button" disabled={locked} onClick={() => onSetTweaks({ [key]: opt.value })}
                              className={cn('inline-flex h-6.5 flex-1 cursor-pointer items-center justify-center rounded-md px-2 text-[11.5px] font-medium transition-colors disabled:cursor-not-allowed', active ? 'bg-accent-soft text-accent' : 'text-muted-foreground hover:text-foreground')}
                            >
                              <span className="truncate">{opt.label}</span>
                            </button>
                          );
                        })}
                      </div>
                    ) : null}

                    {control === 'select' && options ? (
                      <TweakPopoverSelect
                        value={rawVal} options={options} disabled={locked}
                        placeholder={t('tweaks.selectPlaceholder')} ariaLabel={label}
                        onSelect={(next) => onSetTweaks({ [key]: next })}
                      />
                    ) : null}

                    {control === 'text' ? (
                      <TweakDraftInput
                        value={strVal} unit={unit} disabled={locked} ariaLabel={label}
                        onCommit={(next) => { if (next === strVal) return false; onSetTweaks({ [key]: next }); return true; }}
                      />
                    ) : null}

                    {conflict ? (
                      <div data-conflict-key={conflict.key} data-conflict-kind="concurrent" className="mt-1.5 space-y-2 rounded-xl border border-danger/35 bg-danger-soft p-2.5 text-[11.5px]">
                        <div className="space-y-0.5">
                          <div className="font-semibold text-danger">{t('tweaks.conflictTitle', { key: conflict.key })}</div>
                          <div className="text-muted-foreground">{t('tweaks.conflictDesc')}</div>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Button variant="primary" size="xs" disabled={locked} onClick={() => onResolveConflict(conflict.key, 'keep-local')}>
                            {t('tweaks.conflictKeepMine', { value: formatTweakDisplayValue(conflict.localValue, unit) })}
                          </Button>
                          <Button variant="default" size="xs" disabled={locked} onClick={() => onResolveConflict(conflict.key, 'accept-remote')}>
                            {t('tweaks.conflictUseLatest', { value: formatTweakDisplayValue(conflict.remoteEffectiveValue, unit) })}
                          </Button>
                        </div>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </section>
          ))}
        </div>
      )}

      <div className="flex items-center justify-between border-t border-border bg-surface-elevated/70 px-4 py-2 text-[11.5px]">
        {saveState === 'saving' ? (
          <span className="flex items-center gap-1.5 text-muted-foreground">
            <span className="inline-grid animate-spin text-accent" aria-hidden="true">
              <Icon icon="heroicons:arrow-path" className="h-3.5 w-3.5" />
            </span>
            <span>{t('tweaks.savingChanges')}</span>
          </span>
        ) : saveState === 'error' ? (
          <div className="flex w-full items-center justify-between gap-2 text-danger">
            <span className="truncate">{saveError || t('tweaks.failedToSave')}</span>
            {onRetrySave ? <Button variant="ghost" size="xs" onClick={onRetrySave}>{t('common.retry')}</Button> : null}
          </div>
        ) : saveState === 'saved' ? (
          <span className="flex items-center gap-1.5 text-success">
            <Icon icon="heroicons:check-circle" className="h-3.5 w-3.5" />
            <span>{t('tweaks.savedToArtifact')}</span>
          </span>
        ) : (
          <span className="text-subtle-foreground">{t('tweaks.autoSaveHint')}</span>
        )}
      </div>
    </ShellTag>
  );
};
