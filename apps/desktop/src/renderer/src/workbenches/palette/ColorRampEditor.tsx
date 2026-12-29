import { isRampLocked as isRampItemLocked, itemLockKeys } from '@antielement/shared';
import React, { useState } from 'react';
import { Icon } from '@iconify/react';
import type { CommentItem } from '@antielement/shared';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '../../components/ui/popover';
import {
  copyTextToClipboard,
  countOpenItemComments,
} from '../sharedWorkbenchTypes';
import { useWorkbenchText } from '../workbenchMessages';
import {
  formatOklchCss,
  normalizeHex,
  pickReadableTextOn,
  RAMP_STEPS,
} from './paletteColorMath';
import type { NormalizedPaletteRamp, PaletteRampRole } from './paletteHelpers';

interface ColorRampEditorProps {
  ramps: NormalizedPaletteRamp[];
  colorFormat: 'hex' | 'oklch';
  selectedSwatchKey: string | null;
  lockedItems: Set<string>;
  comments: CommentItem[];
  locked: boolean;
  busy: boolean;
  onSelectSwatch: (itemKey: string, label: string, hex: string) => void;
  onRegenerateRamp: (rampId: string, seedHex: string) => Promise<void>;
  onAddRamp: (name: string, role: PaletteRampRole, seedHex: string) => Promise<void>;
  onToggleRampLock: (rampLockKey: string) => Promise<void>;
  onNotify?: (message: string) => void;
}

export const ColorRampEditor: React.FC<ColorRampEditorProps> = ({
  ramps,
  colorFormat,
  selectedSwatchKey,
  lockedItems,
  comments,
  locked,
  busy,
  onSelectSwatch,
  onRegenerateRamp,
  onAddRamp,
  onToggleRampLock,
  onNotify,
}) => {
  const { wt } = useWorkbenchText();
  const [seedDraftByRamp, setSeedDraftByRamp] = useState<Record<string, string>>({});
  const [newRampName, setNewRampName] = useState('Semantic Accent');
  const [newRampRole, setNewRampRole] = useState<PaletteRampRole>('secondary');
  const [newRampSeed, setNewRampSeed] = useState('#0f766e');

  return (
    <section className="space-y-3.5 rounded-2xl border border-border bg-surface p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-foreground">
          <Icon icon="heroicons:swatch" className="h-4 w-4 text-accent" />
          {wt('wb.palette.rampsTitle')}
        </span>

        <Popover>
          <PopoverTrigger asChild>
            <Button variant="outline" size="xs" disabled={locked || busy}>
              <Icon icon="heroicons:plus" className="h-3.5 w-3.5" />
              {wt('wb.palette.addRamp')}
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-72 space-y-2.5">
            <div className="text-[12px] font-semibold text-foreground">
              {wt('wb.palette.addRamp')}
            </div>
            <Input
              value={newRampName}
              onChange={(e) => setNewRampName(e.target.value)}
              className="h-8 text-[12px]"
            />
            <div className="grid grid-cols-4 gap-1 text-[11px]">
              {(['primary', 'secondary', 'neutral', 'semantic'] as const).map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setNewRampRole(r)}
                  className={`cursor-pointer rounded-md border px-1.5 py-1 capitalize ${
                    newRampRole === r
                      ? 'border-accent bg-accent-soft text-accent'
                      : 'border-border bg-surface text-muted-foreground'
                  }`}
                >
                  {r}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2">
              <input
                type="color"
                value={normalizeHex(newRampSeed) ?? '#0f766e'}
                onChange={(e) => setNewRampSeed(e.target.value)}
                className="h-8 w-10 cursor-pointer rounded border border-border bg-transparent p-0.5"
              />
              <Input
                value={newRampSeed}
                onChange={(e) => setNewRampSeed(e.target.value)}
                className="h-8 font-mono text-[12px]"
              />
            </div>
            <Button
              variant="primary"
              size="xs"
              className="w-full"
              disabled={!newRampName.trim() || !normalizeHex(newRampSeed) || locked || busy}
              onClick={() => {
                const clean = normalizeHex(newRampSeed);
                if (clean && newRampName.trim()) {
                  void onAddRamp(newRampName.trim(), newRampRole, clean);
                }
              }}
            >
              {wt('wb.palette.regenerateRamp')}
            </Button>
          </PopoverContent>
        </Popover>
      </div>

      <div className="space-y-4">
        {ramps.map((ramp) => {
          const rampLockKey = `ramp:${ramp.id}`;
          const keys = itemLockKeys(lockedItems);
          const isRampLocked = isRampItemLocked(keys, ramp.id);
          const seedDraft = seedDraftByRamp[ramp.id] ?? ramp.seed;

          return (
            <div
              key={ramp.id}
              className="rounded-xl border border-border bg-surface-elevated/45 p-3"
            >
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-[13px] font-semibold text-foreground">{ramp.name}</span>
                  <span className="rounded-md border border-border bg-surface px-1.5 py-0.5 text-[10.5px] font-medium uppercase text-muted-foreground">
                    {ramp.role}
                  </span>
                </div>

                <div className="flex items-center gap-1.5">
                  <Popover>
                    <PopoverTrigger asChild>
                      <button
                        type="button"
                        disabled={locked || busy || isRampLocked}
                        className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-surface px-2 font-mono text-[11.5px] text-foreground transition-colors hover:border-border-strong disabled:cursor-not-allowed disabled:opacity-45"
                      >
                        <span
                          className="h-3.5 w-3.5 rounded-full border border-black/15"
                          style={{ backgroundColor: ramp.seed }}
                        />
                        <span>{wt('wb.palette.seedLabel')}: {ramp.seed}</span>
                        <Icon icon="lucide:pipette" className="h-3 w-3 text-muted-foreground" />
                      </button>
                    </PopoverTrigger>
                    <PopoverContent align="end" className="w-64 space-y-2.5">
                      <div className="text-[12px] font-semibold text-foreground">
                        {ramp.name} · {wt('wb.palette.seedLabel')}
                      </div>
                      <div className="flex items-center gap-2">
                        <input
                          type="color"
                          value={normalizeHex(seedDraft) ?? ramp.seed}
                          onChange={(e) =>
                            setSeedDraftByRamp((prev) => ({
                              ...prev,
                              [ramp.id]: e.target.value,
                            }))
                          }
                          className="h-8 w-10 cursor-pointer rounded border border-border bg-transparent p-0.5"
                        />
                        <Input
                          value={seedDraft}
                          onChange={(e) =>
                            setSeedDraftByRamp((prev) => ({
                              ...prev,
                              [ramp.id]: e.target.value,
                            }))
                          }
                          className="h-8 font-mono text-[12px]"
                        />
                      </div>
                      <Button
                        variant="primary"
                        size="xs"
                        className="w-full"
                        disabled={!normalizeHex(seedDraft) || locked || busy || isRampLocked}
                        onClick={() => {
                          const clean = normalizeHex(seedDraft);
                          if (clean) {
                            void onRegenerateRamp(ramp.id, clean);
                          }
                        }}
                      >
                        <Icon icon="lucide:sparkles" className="h-3.5 w-3.5" />
                        {wt('wb.palette.regenerateRamp')}
                      </Button>
                    </PopoverContent>
                  </Popover>

                  <Button
                    variant={isRampLocked ? 'active' : 'ghost'}
                    size="xs"
                    disabled={locked || busy}
                    onClick={() => void onToggleRampLock(rampLockKey)}
                    aria-label={isRampLocked ? wt('wb.common.unlockItem') : wt('wb.common.lockItem')}
                  >
                    <Icon
                      icon={isRampLocked ? 'lucide:lock' : 'lucide:lock-open'}
                      className="h-3.5 w-3.5"
                    />
                  </Button>
                </div>
              </div>

              {/* 50–950 Swatch Strip */}
              <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-6 lg:grid-cols-11">
                {RAMP_STEPS.map((step) => {
                  const hex = ramp.swatches[String(step)] ?? ramp.seed;
                  const itemKey = `${ramp.id}.${step}`;
                  const label = `${ramp.name} ${step}`;
                  const isSelected = selectedSwatchKey === itemKey;
                  const textColor = pickReadableTextOn(hex);
                  const displayVal = colorFormat === 'oklch' ? formatOklchCss(hex) : hex;
                  const openComments = countOpenItemComments(comments, 'swatch', itemKey);
                  const isSwatchLocked = isRampItemLocked(keys, ramp.id, step);

                  return (
                    <button
                      key={step}
                      type="button"
                      onClick={() => {
                        onSelectSwatch(itemKey, label, hex);
                        void copyTextToClipboard(displayVal).then((ok) => {
                          if (ok) {
                            onNotify?.(wt('wb.common.copied', { label: `${label} (${displayVal})` }));
                          }
                        });
                      }}
                      className={`group relative flex h-20 cursor-pointer flex-col justify-between rounded-lg p-2 text-left transition-transform hover:-translate-y-0.5 ${
                        isSelected ? 'ring-2 ring-accent ring-offset-2 ring-offset-surface' : ''
                      }`}
                      style={{ backgroundColor: hex, color: textColor }}
                      title={`${label}: ${displayVal}`}
                    >
                      <div className="flex w-full items-center justify-between">
                        <span className="font-mono text-[10.5px] font-bold">{step}</span>
                        <span className="flex items-center gap-0.5">
                          {isSwatchLocked ? (
                            <Icon icon="lucide:lock" className="h-2.5 w-2.5" />
                          ) : null}
                          {openComments > 0 ? (
                            <span className="inline-flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-black/45 px-1 font-mono text-[9px] font-bold text-white">
                              {openComments}
                            </span>
                          ) : null}
                        </span>
                      </div>

                      <span className="w-full truncate font-mono text-[9.5px] opacity-85">
                        {colorFormat === 'oklch' ? formatOklchCss(hex).replace('oklch(', '').replace(')', '') : hex}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
};
