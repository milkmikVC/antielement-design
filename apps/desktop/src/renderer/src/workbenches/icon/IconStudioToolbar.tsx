import React from 'react';
import { Icon } from '@iconify/react';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '../../components/ui/popover';
import { Switch } from '../../components/ui/switch';
import { useWorkbenchText } from '../workbenchMessages';
import {
  ICON_PREVIEW_SIZES,
  ICON_STYLES,
  type IconPreviewSize,
  type IconStyleKind,
  type IconSurfaceMode,
} from './iconHelpers';

const PRESET_ICON_COLORS = [
  '#111318',
  '#3c404b',
  '#c86446',
  '#2563eb',
  '#0f766e',
  '#7c3aed',
  '#dc2626',
  '#f3f5f8',
];

const ColorPickerPopover: React.FC<{
  label: string;
  color: string;
  onChange: (next: string) => void;
}> = ({ label, color, onChange }) => (
  <Popover>
    <PopoverTrigger asChild>
      <button
        type="button"
        className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-surface px-2.5 text-[12px] font-medium text-foreground transition-colors hover:border-border-strong"
      >
        <span
          className="h-3.5 w-3.5 rounded-full border border-black/15"
          style={{ backgroundColor: color }}
        />
        <span>{label}</span>
      </button>
    </PopoverTrigger>
    <PopoverContent align="start" className="w-60 space-y-2.5">
      <div className="text-[12px] font-semibold text-foreground">{label}</div>
      <div className="flex flex-wrap gap-1.5">
        {PRESET_ICON_COLORS.map((preset) => (
          <button
            key={preset}
            type="button"
            onClick={() => onChange(preset)}
            className={`h-6 w-6 cursor-pointer rounded-full border transition-transform hover:scale-110 ${
              color.toLowerCase() === preset.toLowerCase()
                ? 'border-accent ring-2 ring-accent/35'
                : 'border-black/15'
            }`}
            style={{ backgroundColor: preset }}
            aria-label={preset}
          />
        ))}
      </div>
      <div className="flex items-center gap-2 pt-1">
        <input
          type="color"
          value={/^#[0-9a-f]{6}$/i.test(color) ? color : '#111318'}
          onChange={(e) => onChange(e.target.value)}
          className="h-8 w-9 cursor-pointer rounded border border-border bg-transparent p-0.5"
        />
        <Input
          value={color}
          onChange={(e) => onChange(e.target.value)}
          className="h-8 font-mono text-[12px]"
        />
      </div>
    </PopoverContent>
  </Popover>
);

interface IconStudioToolbarProps {
  search: string;
  styleFilter: IconStyleKind | 'all';
  revision: number;
  previewSize: IconPreviewSize;
  primaryColor: string;
  accentColor: string;
  surfaceMode: IconSurfaceMode;
  showKeylineGrid: boolean;
  hasIcons: boolean;
  locked: boolean;
  busy: boolean;
  onChangeSearch: (next: string) => void;
  onChangeStyleFilter: (next: IconStyleKind | 'all') => void;
  onChangePreviewSize: (next: IconPreviewSize) => void;
  onChangePrimaryColor: (next: string) => void;
  onChangeAccentColor: (next: string) => void;
  onChangeSurfaceMode: (next: IconSurfaceMode) => void;
  onChangeKeylineGrid: (next: boolean) => void;
  onClickUpload: () => void;
  onClickExport: () => void;
}

export const IconStudioToolbar: React.FC<IconStudioToolbarProps> = ({
  search,
  styleFilter,
  revision,
  previewSize,
  primaryColor,
  accentColor,
  surfaceMode,
  showKeylineGrid,
  hasIcons,
  locked,
  busy,
  onChangeSearch,
  onChangeStyleFilter,
  onChangePreviewSize,
  onChangePrimaryColor,
  onChangeAccentColor,
  onChangeSurfaceMode,
  onChangeKeylineGrid,
  onClickUpload,
  onClickExport,
}) => {
  const { wt } = useWorkbenchText();

  return (
    <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-border bg-surface/90 px-4 py-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-52">
          <Icon
            icon="heroicons:magnifying-glass"
            className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            value={search}
            onChange={(e) => onChangeSearch(e.target.value)}
            placeholder={wt('wb.icon.searchPlaceholder')}
            className="h-8 pl-8 text-[12px]"
          />
        </div>

        <div className="inline-flex items-center rounded-lg border border-border bg-surface-elevated p-0.5 text-[11.5px]">
          <button
            type="button"
            onClick={() => onChangeStyleFilter('all')}
            className={`cursor-pointer rounded-md px-2 py-1 font-medium transition-colors ${
              styleFilter === 'all'
                ? 'bg-surface text-foreground shadow-2xs'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            {wt('wb.icon.allStyles')}
          </button>
          {ICON_STYLES.map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => onChangeStyleFilter(st)}
              className={`cursor-pointer rounded-md px-2 py-1 font-medium capitalize transition-colors ${
                styleFilter === st
                  ? 'bg-surface text-foreground shadow-2xs'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {st}
            </button>
          ))}
        </div>

        <span className="rounded-md border border-border bg-surface-elevated px-2 py-1 font-mono text-[11px] text-muted-foreground">
          {wt('wb.common.revision', { rev: revision })}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex items-center rounded-lg border border-border bg-surface-elevated p-0.5 font-mono text-[11px]">
          {ICON_PREVIEW_SIZES.map((sz) => (
            <button
              key={sz}
              type="button"
              onClick={() => onChangePreviewSize(sz)}
              className={`cursor-pointer rounded-md px-1.5 py-1 transition-colors ${
                previewSize === sz
                  ? 'bg-surface font-semibold text-foreground shadow-2xs'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {sz}
            </button>
          ))}
        </div>

        <ColorPickerPopover
          label={wt('wb.icon.primaryColor')}
          color={primaryColor}
          onChange={onChangePrimaryColor}
        />
        <ColorPickerPopover
          label={wt('wb.icon.accentColor')}
          color={accentColor}
          onChange={onChangeAccentColor}
        />

        <div className="inline-flex items-center rounded-lg border border-border bg-surface-elevated p-0.5 text-[11.5px]">
          {(['light', 'dark', 'checkerboard'] as const).map((mode) => {
            const labelKey =
              mode === 'light'
                ? 'wb.icon.surfaceLight'
                : mode === 'dark'
                  ? 'wb.icon.surfaceDark'
                  : 'wb.icon.surfaceChecker';
            return (
              <button
                key={mode}
                type="button"
                onClick={() => onChangeSurfaceMode(mode)}
                className={`cursor-pointer rounded-md px-2 py-1 font-medium transition-colors ${
                  surfaceMode === mode
                    ? 'bg-surface text-foreground shadow-2xs'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {wt(labelKey)}
              </button>
            );
          })}
        </div>

        <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-surface px-2.5 text-[11.5px] font-medium text-muted-foreground">
          <Icon icon="lucide:scan" className="h-3.5 w-3.5 text-accent" />
          <span>{wt('wb.icon.keylineGrid')}</span>
          <Switch checked={showKeylineGrid} onCheckedChange={onChangeKeylineGrid} />
        </label>

        <Button
          variant="default"
          size="sm"
          disabled={locked || busy}
          onClick={onClickUpload}
        >
          <Icon icon="heroicons:arrow-up-tray" className="h-3.5 w-3.5" />
          {wt('wb.icon.uploadSvgs')}
        </Button>

        <Button
          variant="default"
          size="sm"
          disabled={busy || !hasIcons}
          onClick={onClickExport}
        >
          <Icon icon="heroicons:arrow-down-tray" className="h-3.5 w-3.5" />
          {wt('wb.common.exportZip')}
        </Button>
      </div>
    </div>
  );
};
