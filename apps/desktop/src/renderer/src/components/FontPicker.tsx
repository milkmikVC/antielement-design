import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '@iconify/react';
import {
  BUILTIN_CURATED_FONTS,
  getBuiltinFontByFamily,
  type WorkspaceFontEntry,
} from '@antielement/shared';
import { useI18n } from '../i18n';
import { activateAllBuiltinCdnFonts } from '../lib/builtinFontsRuntime';
import { extractPrimaryFontName, formatFontFamilyCss } from '../lib/workspaceFonts';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';

export interface ExtraFontOption {
  key: string;
  family: string;
  cssValue: string;
  badge?: string;
  label?: string;
}

interface FontOptionItem {
  key: string;
  family: string;
  cssValue: string;
  group: 'project' | 'builtin' | 'system';
  badge?: string;
  label?: string;
  note?: string;
  sampleText?: string;
  searchKeywords?: string[];
  scope?: WorkspaceFontEntry['scope'];
  workspaceEntry?: WorkspaceFontEntry;
  exportEntry?: WorkspaceFontEntry;
  exportStyleCount?: number;
}

interface FontPickerProps {
  value: string;
  workspaceFonts: WorkspaceFontEntry[];
  pageFonts: string[];
  systemFonts: string[];
  extraFonts?: ExtraFontOption[];
  loading?: boolean;
  side?: 'left' | 'right' | 'top' | 'bottom';
  align?: 'start' | 'center' | 'end';
  triggerClassName?: string;
  ariaLabel?: string;
  onOpenChange?: (open: boolean) => void;
  onSelectFont: (cssFontFamily: string) => void;
  onPreviewFont?: (cssFontFamily: string | null) => void;
  onExportWorkspaceFont?: (font: WorkspaceFontEntry) => Promise<void> | void;
  onRemoveWorkspaceFont?: (font: WorkspaceFontEntry) => Promise<void> | void;
}

const SYSTEM_UNFILTERED_CAP = 80;
const PREFERRED_SYSTEM_FONTS = [
  'PingFang SC',
  'Hiragino Sans GB',
  'Songti SC',
  'Kaiti SC',
  'Heiti SC',
  'Helvetica Neue',
  'Avenir Next',
  'Georgia',
  'Baskerville',
  'Menlo',
  'SF Mono',
  'Times New Roman',
  'Arial',
];

export const FontPicker: React.FC<FontPickerProps> = ({
  value,
  workspaceFonts,
  pageFonts,
  systemFonts,
  extraFonts,
  loading = false,
  side = 'left',
  align = 'end',
  triggerClassName,
  ariaLabel,
  onOpenChange,
  onSelectFont,
  onPreviewFont,
  onExportWorkspaceFont,
  onRemoveWorkspaceFont,
}) => {
  const { locale, t } = useI18n();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState<number>(-1);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [exportingId, setExportingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const committedOnCloseRef = useRef(false);

  const activePrimaryName = useMemo(() => extractPrimaryFontName(value), [value]);

  const { projectOptions, builtinOptions, systemOptions, totalSystemCount } = useMemo(() => {
    const q = query.trim().toLowerCase();
    const seenLower = new Set<string>();
    const projAll: FontOptionItem[] = [];
    const projByLower = new Map<string, FontOptionItem>();

    const matchesFilter = (item: {
      family: string;
      badge?: string;
      label?: string;
      note?: string;
      searchKeywords?: string[];
    }) =>
      !q ||
      item.family.toLowerCase().includes(q) ||
      Boolean(item.badge && item.badge.toLowerCase().includes(q)) ||
      Boolean(item.label && item.label.toLowerCase().includes(q)) ||
      Boolean(item.note && item.note.toLowerCase().includes(q)) ||
      Boolean(item.searchKeywords?.some((kw) => kw.toLowerCase().includes(q)));

    const resolveBuiltinLabel = (displayName: string, family: string): string | undefined => {
      if (displayName === family) return undefined;
      if (displayName.toLowerCase().startsWith(family.toLowerCase())) {
        const suffix = displayName.slice(family.length).trim();
        return suffix || undefined;
      }
      return displayName;
    };

    for (const ef of extraFonts ?? []) {
      const fam = ef.family.trim();
      if (!fam) continue;
      const lower = fam.toLowerCase();
      if (seenLower.has(lower)) continue;
      seenLower.add(lower);
      const builtin = getBuiltinFontByFamily(fam);
      const item: FontOptionItem = {
        key: `ds:${ef.key}`,
        family: fam,
        cssValue: ef.cssValue,
        group: 'project',
        badge: ef.badge,
        label: ef.label ?? (builtin ? resolveBuiltinLabel(builtin.displayName[locale], fam) : undefined),
        sampleText: builtin?.sampleText,
        searchKeywords: builtin
          ? [builtin.displayName.en, builtin.displayName['zh-CN'], ...builtin.aliases]
          : undefined,
      };
      projByLower.set(lower, item);
      projAll.push(item);
    }

    for (const wf of workspaceFonts) {
      const fam = wf.family.trim();
      if (!fam) continue;
      const lower = fam.toLowerCase();
      const existing = projByLower.get(lower);
      if (existing) {
        if (!existing.workspaceEntry && wf.scope !== 'design-system') {
          existing.workspaceEntry = wf;
        }
        if (wf.kind === 'file') {
          if (!existing.exportEntry) {
            existing.exportEntry = wf;
          }
          existing.exportStyleCount = (existing.exportStyleCount ?? 0) + 1;
        }
        if (!existing.note && wf.note) existing.note = wf.note;
        if (!existing.label && wf.label) existing.label = wf.label;
        continue;
      }
      seenLower.add(lower);
      const builtin = getBuiltinFontByFamily(fam);
      const forgeSample = wf.forge
        ? wf.forge.mode === 'cjk'
          ? wf.forge.coveredChars.slice(0, 2).join('')
          : 'Aa'
        : undefined;
      const forgeBadge = wf.forge
        ? t('fontPicker.forgeBadge', { summary: wf.forge.charsetSummary })
        : undefined;
      const item: FontOptionItem = {
        key: `ws:${wf.id}`,
        family: fam,
        cssValue: formatFontFamilyCss(fam, wf.fallback ?? 'sans-serif'),
        group: 'project',
        badge: forgeBadge,
        label: wf.forge
          ? undefined
          : (wf.label ?? (builtin ? resolveBuiltinLabel(builtin.displayName[locale], fam) : undefined)),
        note: wf.note,
        sampleText: forgeSample ?? builtin?.sampleText,
        searchKeywords: wf.forge
          ? ['ai', 'custom', 'forge', wf.forge.skeletonFamily, wf.forge.charsetSummary]
          : builtin
            ? [builtin.displayName.en, builtin.displayName['zh-CN'], ...builtin.aliases]
            : undefined,
        scope: wf.scope,
        workspaceEntry: wf,
        exportEntry: wf.kind === 'file' ? wf : undefined,
        exportStyleCount: wf.kind === 'file' ? 1 : 0,
      };
      projByLower.set(lower, item);
      projAll.push(item);
    }

    for (const rawFam of pageFonts) {
      const fam = rawFam.trim();
      if (!fam) continue;
      const lower = fam.toLowerCase();
      if (seenLower.has(lower)) continue;
      seenLower.add(lower);
      const builtin = getBuiltinFontByFamily(fam);
      const item: FontOptionItem = {
        key: `page:${lower}`,
        family: fam,
        cssValue: formatFontFamilyCss(fam, builtin?.fallback ?? 'sans-serif'),
        group: 'project',
        label: builtin ? resolveBuiltinLabel(builtin.displayName[locale], fam) : undefined,
        sampleText: builtin?.sampleText,
        searchKeywords: builtin
          ? [builtin.displayName.en, builtin.displayName['zh-CN'], ...builtin.aliases]
          : undefined,
      };
      projByLower.set(lower, item);
      projAll.push(item);
    }

    const projFiltered = projAll.filter(matchesFilter);

    // Curated built-in EN + ZH fonts (prioritize current UI language first)
    const orderedBuiltins = [...BUILTIN_CURATED_FONTS].sort((a, b) => {
      const preferZh = locale === 'zh-CN';
      const aRank = preferZh ? (a.language === 'zh' ? 0 : 1) : a.language === 'en' ? 0 : 1;
      const bRank = preferZh ? (b.language === 'zh' ? 0 : 1) : b.language === 'en' ? 0 : 1;
      return aRank - bRank;
    });

    const builtinAll: FontOptionItem[] = [];
    for (const bf of orderedBuiltins) {
      const lower = bf.family.toLowerCase();
      if (seenLower.has(lower)) continue;
      seenLower.add(lower);
      builtinAll.push({
        key: `builtin:${bf.id}`,
        family: bf.family,
        cssValue: formatFontFamilyCss(bf.family, bf.fallback),
        group: 'builtin',
        badge: bf.language === 'zh' ? t('fontPicker.langZh') : t('fontPicker.langEn'),
        label: resolveBuiltinLabel(bf.displayName[locale], bf.family),
        note: bf.note[locale],
        sampleText: bf.sampleText,
        searchKeywords: [bf.displayName.en, bf.displayName['zh-CN'], ...bf.aliases],
      });
    }
    const builtinFiltered = builtinAll.filter(matchesFilter);

    // Build ordered system fonts: system-ui + installed preferred common fonts + remaining A-Z
    const systemExactByLower = new Map<string, string>();
    for (const rawFam of systemFonts) {
      const fam = rawFam.trim();
      if (!fam) continue;
      const lower = fam.toLowerCase();
      if (!systemExactByLower.has(lower)) {
        systemExactByLower.set(lower, fam);
      }
    }

    const orderedSystemNames: string[] = ['system-ui'];
    for (const pref of PREFERRED_SYSTEM_FONTS) {
      const installed = systemExactByLower.get(pref.toLowerCase());
      if (installed) {
        orderedSystemNames.push(installed);
      }
    }
    for (const rawFam of systemFonts) {
      const fam = rawFam.trim();
      if (fam) orderedSystemNames.push(fam);
    }

    const sysMatches: FontOptionItem[] = [];
    let totalSys = 0;
    for (const fam of orderedSystemNames) {
      const lower = fam.toLowerCase();
      if (seenLower.has(lower)) continue;
      seenLower.add(lower);
      totalSys += 1;
      if (q && !lower.includes(q)) continue;
      sysMatches.push({
        key: `sys:${lower}`,
        family: fam,
        cssValue: formatFontFamilyCss(fam, 'sans-serif'),
        group: 'system',
      });
    }

    const cappedSys = q ? sysMatches : sysMatches.slice(0, SYSTEM_UNFILTERED_CAP);
    return {
      projectOptions: projFiltered,
      builtinOptions: builtinFiltered,
      systemOptions: cappedSys,
      totalSystemCount: totalSys,
    };
  }, [extraFonts, workspaceFonts, pageFonts, systemFonts, query, locale, t]);

  const flatOptions = useMemo(
    () => [...projectOptions, ...builtinOptions, ...systemOptions],
    [projectOptions, builtinOptions, systemOptions],
  );

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    onOpenChange?.(nextOpen);
    if (nextOpen) {
      activateAllBuiltinCdnFonts();
      committedOnCloseRef.current = false;
      setQuery('');
      setActiveIndex(-1);
      setActionError(null);
      requestAnimationFrame(() => {
        searchInputRef.current?.focus({ preventScroll: true });
      });
    } else if (!committedOnCloseRef.current) {
      onPreviewFont?.(null);
    }
  };

  useEffect(() => {
    return () => {
      onPreviewFont?.(null);
    };
  }, [onPreviewFont]);

  const commitOption = (opt: FontOptionItem) => {
    committedOnCloseRef.current = true;
    onPreviewFont?.(null);
    onSelectFont(opt.cssValue);
    setOpen(false);
  };

  const handleRemove = async (e: React.MouseEvent, entry: WorkspaceFontEntry) => {
    e.preventDefault();
    e.stopPropagation();
    if (!onRemoveWorkspaceFont || removingId) return;
    setRemovingId(entry.id);
    setActionError(null);
    try {
      await onRemoveWorkspaceFont(entry);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t('fontPicker.removeError'));
    } finally {
      setRemovingId(null);
    }
  };

  const handleExport = async (e: React.MouseEvent, entry: WorkspaceFontEntry) => {
    e.preventDefault();
    e.stopPropagation();
    if (!onExportWorkspaceFont || exportingId) return;
    setExportingId(entry.id);
    setActionError(null);
    try {
      await onExportWorkspaceFont(entry);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t('fontPicker.exportError'));
    } finally {
      setExportingId(null);
    }
  };

  const scopeBadgeLabel = (scope?: WorkspaceFontEntry['scope']) => {
    if (scope === 'artifact') return t('fontPicker.scopeArtifact');
    if (scope === 'design-system') return t('fontPicker.scopeDesignSystem');
    return t('fontPicker.scopeProject');
  };

  const renderRow = (opt: FontOptionItem, globalIdx: number) => {
    const isSelected = activePrimaryName.toLowerCase() === opt.family.toLowerCase();
    const isHighlighted = globalIdx === activeIndex;
    const isForged = Boolean(opt.workspaceEntry?.forge || opt.exportEntry?.forge);
    const exportTarget =
      opt.exportEntry ?? (opt.workspaceEntry?.kind === 'file' ? opt.workspaceEntry : undefined);
    const exportStyleCount = opt.exportStyleCount ?? (exportTarget ? 1 : 0);
    const canExport = Boolean(onExportWorkspaceFont && exportTarget);
    const canDelete =
      Boolean(onRemoveWorkspaceFont) &&
      opt.workspaceEntry &&
      opt.workspaceEntry.scope !== 'design-system';

    return (
      <div
        key={opt.key}
        role="option"
        aria-selected={isSelected}
        onMouseEnter={() => {
          setActiveIndex(globalIdx);
          onPreviewFont?.(opt.cssValue);
        }}
        onClick={() => commitOption(opt)}
        className={`group flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-[12px] transition-colors ${
          isHighlighted
            ? 'bg-surface-hover text-foreground'
            : isSelected
              ? 'bg-[#e8f0fe]/70 text-[#1a73e8]'
              : 'text-foreground hover:bg-surface-hover'
        }`}
      >
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span
              className="truncate font-medium"
              style={{ fontFamily: opt.cssValue }}
            >
              {opt.family}
            </span>
            {opt.badge || opt.scope ? (
              <span
                className={`shrink-0 rounded px-1 py-0.2 text-[9.5px] font-medium ${
                  isForged
                    ? 'bg-[#e8f0fe] text-[#1a73e8]'
                    : 'bg-surface-elevated text-muted-foreground'
                }`}
              >
                {opt.badge ?? scopeBadgeLabel(opt.scope)}
              </span>
            ) : null}
            {opt.label ? (
              <span className="truncate text-[10.5px] text-subtle-foreground">{opt.label}</span>
            ) : null}
          </div>
          {opt.note ? (
            <div className="truncate text-[10.5px] text-subtle-foreground">{opt.note}</div>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <span
            className="text-[12px] text-muted-foreground"
            style={{ fontFamily: opt.cssValue }}
          >
            {opt.sampleText ?? t('fontPicker.samplePreview')}
          </span>
          {canExport && exportTarget ? (
            <button
              type="button"
              disabled={exportingId === exportTarget.id}
              onClick={(e) => void handleExport(e, exportTarget)}
              aria-label={t('fontPicker.exportAria', { family: opt.family })}
              title={
                exportStyleCount > 1
                  ? t('fontPicker.exportFamilyTitle', { count: exportStyleCount })
                  : t('fontPicker.exportTitle')
              }
              className="inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded text-subtle-foreground opacity-0 transition-opacity hover:bg-surface-elevated hover:text-foreground group-hover:opacity-100 disabled:opacity-40"
            >
              <Icon
                icon={
                  exportingId === exportTarget.id
                    ? 'heroicons:arrow-path'
                    : 'heroicons:arrow-down-tray'
                }
                className={`h-3 w-3 ${exportingId === exportTarget.id ? 'animate-spin' : ''}`}
              />
            </button>
          ) : null}
          {canDelete && opt.workspaceEntry ? (
            <button
              type="button"
              disabled={removingId === opt.workspaceEntry.id}
              onClick={(e) => void handleRemove(e, opt.workspaceEntry!)}
              aria-label={t('fontPicker.removeAria', { family: opt.family })}
              title={t('fontPicker.removeTitle')}
              className="inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded text-subtle-foreground opacity-0 transition-opacity hover:bg-danger/10 hover:text-danger group-hover:opacity-100 disabled:opacity-40"
            >
              <Icon icon="heroicons:x-mark" className="h-3 w-3" />
            </button>
          ) : isSelected ? (
            <Icon icon="heroicons:check" className="h-3.5 w-3.5 text-[#1a73e8]" />
          ) : (
            <span className="w-3.5" />
          )}
        </div>
      </div>
    );
  };

  let runningIdx = 0;

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={ariaLabel ?? t('fontPicker.triggerAria')}
          className={
            triggerClassName ??
            'flex h-8 w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-lg border border-border bg-surface px-2.5 text-left text-[12px] text-foreground outline-none transition-colors hover:border-border-strong focus:border-accent'
          }
        >
          <span
            className="truncate font-medium"
            style={{ fontFamily: formatFontFamilyCss(activePrimaryName || 'sans-serif') }}
          >
            {activePrimaryName || 'sans-serif'}
          </span>
          <Icon icon="heroicons:chevron-down" className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>

      <PopoverContent
        align={align}
        side={side}
        sideOffset={8}
        className="w-[300px] p-0 overflow-hidden"
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            if (flatOptions.length === 0) return;
            const next = (activeIndex + 1) % flatOptions.length;
            setActiveIndex(next);
            const opt = flatOptions[next];
            if (opt) onPreviewFont?.(opt.cssValue);
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            if (flatOptions.length === 0) return;
            const next = activeIndex <= 0 ? flatOptions.length - 1 : activeIndex - 1;
            setActiveIndex(next);
            const opt = flatOptions[next];
            if (opt) onPreviewFont?.(opt.cssValue);
          } else if (e.key === 'Enter' && activeIndex >= 0 && flatOptions[activeIndex]) {
            e.preventDefault();
            commitOption(flatOptions[activeIndex]!);
          }
        }}
      >
        <div className="border-b border-border p-2">
          <div className="flex h-8 items-center gap-1.5 rounded-lg border border-border bg-surface px-2 focus-within:border-accent">
            <Icon icon="heroicons:magnifying-glass" className="h-3.5 w-3.5 shrink-0 text-subtle-foreground" />
            <input
              ref={searchInputRef}
              type="text"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActiveIndex(-1);
              }}
              placeholder={t('fontPicker.searchPlaceholder')}
              className="w-full min-w-0 bg-transparent text-[12px] text-foreground outline-none placeholder:text-subtle-foreground"
            />
            {query ? (
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  searchInputRef.current?.focus();
                }}
                className="inline-flex h-4 w-4 cursor-pointer items-center justify-center rounded text-subtle-foreground hover:text-foreground"
              >
                <Icon icon="heroicons:x-mark" className="h-3 w-3" />
              </button>
            ) : null}
          </div>
        </div>

        {actionError ? (
          <div className="border-b border-danger/20 bg-danger/10 px-3 py-1.5 text-[11px] text-danger">
            {actionError}
          </div>
        ) : null}

        <div
          role="listbox"
          onMouseLeave={() => {
            setActiveIndex(-1);
            onPreviewFont?.(null);
          }}
          className="ae-scroll-y max-h-[320px] space-y-2 py-1.5 pr-0.5 pl-1.5"
        >
          {loading && flatOptions.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-6 text-[12px] text-muted-foreground">
              <Icon icon="heroicons:arrow-path" className="h-3.5 w-3.5 animate-spin" />
              <span>{t('fontPicker.loading')}</span>
            </div>
          ) : flatOptions.length === 0 ? (
            <div className="py-6 text-center text-[12px] text-muted-foreground">
              {t('fontPicker.emptySearch')}
            </div>
          ) : (
            <>
              {projectOptions.length > 0 || !query.trim() ? (
                <div>
                  <div className="px-2 py-1 text-[10.5px] font-semibold uppercase tracking-wider text-subtle-foreground">
                    {t('fontPicker.groupProject')}
                  </div>
                  {projectOptions.length > 0 ? (
                    projectOptions.map((opt) => renderRow(opt, runningIdx++))
                  ) : (
                    <div className="rounded-lg bg-surface-elevated/60 px-2.5 py-2 text-[11px] leading-relaxed text-muted-foreground">
                      {t('fontPicker.mcpHint')}
                    </div>
                  )}
                </div>
              ) : null}

              {builtinOptions.length > 0 ? (
                <div>
                  <div className="px-2 py-1 text-[10.5px] font-semibold uppercase tracking-wider text-subtle-foreground">
                    {t('fontPicker.groupBuiltin')}
                  </div>
                  {builtinOptions.map((opt) => renderRow(opt, runningIdx++))}
                </div>
              ) : null}

              {systemOptions.length > 0 ? (
                <div>
                  <div className="px-2 py-1 text-[10.5px] font-semibold uppercase tracking-wider text-subtle-foreground">
                    {t('fontPicker.groupSystem')}
                  </div>
                  {systemOptions.map((opt) => renderRow(opt, runningIdx++))}
                  {!query.trim() && totalSystemCount > systemOptions.length ? (
                    <div className="px-2 py-1.5 text-center text-[10.5px] text-subtle-foreground">
                      {t('fontPicker.systemCountHint', {
                        shown: systemOptions.length,
                        total: totalSystemCount,
                      })}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
};
