import React, { useEffect, useMemo, useState } from 'react';
import { Icon } from '@iconify/react';
import {
  areTweakValuesEqual,
  computeEffectiveTweaks,
  type ArtifactTweakState,
  type TweakConflictItem,
  type TweakFieldOption,
  type TweakSchemaMap,
} from '@antielement/shared';
import { useI18n } from '../i18n';
import { cn } from '../lib/utils';
import { Button } from './ui/button';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import { Slider } from './ui/slider';
import { Switch } from './ui/switch';
import {
  formatTweakDisplayValue,
  inferTweakFieldDescriptor,
  roundToStep,
  toHexColorInputValue,
  type TweakFieldDescriptor,
  type TweaksPanelSchemaMap,
} from './tweaksFieldInference';

export * from './tweaksFieldInference';

export type TweakSaveState = 'idle' | 'saving' | 'saved' | 'error';
export type TweakConflictChoice = 'keep-local' | 'accept-remote';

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
  onDismissIncompatibleOverride?: (key: string) => void;
  onReplay?: () => void;
  onRetrySave?: () => void;
  onClose?: () => void;
  embedded?: boolean;
  className?: string;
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
  onSetTweaks, onResetTweaks, onResolveConflict, onDismissDeletedConflict, onDismissIncompatibleOverride,
  onReplay, onRetrySave, onClose, embedded = false, className,
}) => {
  const { t } = useI18n();
  const effectiveSchema = (schema ?? tweakState?.schema ?? null) as TweaksPanelSchemaMap | null;
  const designDefaults = tweakState?.designDefaults ?? {};
  const userOverrides = tweakState?.userOverrides ?? {};
  const incompatibleOverrides = tweakState?.incompatibleOverrides ?? {};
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
                const hasIncompatible =
                  Object.prototype.hasOwnProperty.call(incompatibleOverrides, key) &&
                  incompatibleOverrides[key] !== undefined;
                const incompatibleValue = hasIncompatible ? incompatibleOverrides[key] : undefined;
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

                    {hasIncompatible ? (
                      <div
                        data-incompatible-key={key}
                        data-testid={`tweak-incompatible-hint-${key}`}
                        className="mt-1.5 flex items-start justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/[0.08] p-2.5 text-[11.5px]"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="font-semibold text-foreground">{t('tweaks.incompatibleTypeTitle')}</div>
                          <div className="text-muted-foreground">
                            {t('tweaks.incompatibleTypeDesc', {
                              defaultValue: formattedDefault,
                              previousValue: formatTweakDisplayValue(incompatibleValue),
                            })}
                          </div>
                        </div>
                        <Button
                          variant="ghost"
                          size="xs"
                          disabled={locked}
                          onClick={() =>
                            onDismissIncompatibleOverride
                              ? onDismissIncompatibleOverride(key)
                              : onResetTweaks([key])
                          }
                          aria-label={t('tweaks.dismissIncompatibleAria', { key })}
                        >
                          {t('tweaks.dismissConflict')}
                        </Button>
                      </div>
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
