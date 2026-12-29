import React from 'react';
import { Icon } from '@iconify/react';
import { Button } from '../components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '../components/ui/popover';
import { Switch } from '../components/ui/switch';
import { useI18n, type DesktopMessageKey } from '../i18n';
import { ARTIFACT_KIND_VISUALS } from '../workbenches/registry';
import {
  HOME_TYPE_FILTER_ORDER,
  type HomeGroupMode,
  type HomeLayoutView,
  type HomeSortBy,
  type HomeTypeFilter,
} from './homeGrouping';

export interface TypeFilterBarProps {
  typeFilter: HomeTypeFilter;
  typeCounts: Record<HomeTypeFilter, number>;
  searchQuery: string;
  sortBy: HomeSortBy;
  pinnedOnly: boolean;
  showArchived: boolean;
  archivedTotalCount: number;
  groupMode: HomeGroupMode;
  layoutView: HomeLayoutView;
  onTypeFilterChange: (next: HomeTypeFilter) => void;
  onSearchQueryChange: (next: string) => void;
  onSortByChange: (next: HomeSortBy) => void;
  onPinnedOnlyChange: (next: boolean) => void;
  onShowArchivedChange: (next: boolean) => void;
  onGroupModeChange: (next: HomeGroupMode) => void;
  onLayoutViewChange: (next: HomeLayoutView) => void;
}

const FILTER_LABEL_KEYS: Record<HomeTypeFilter, DesktopMessageKey> = {
  any: 'home.typeAll',
  design: 'home.typeDesign',
  'design-system': 'home.typeDesignSystem',
  icon: 'home.typeIcon',
  font: 'home.typeFont',
  palette: 'home.typePalette',
  logo: 'home.typeLogo',
  motion: 'home.typeMotion',
};

export const TypeFilterBar: React.FC<TypeFilterBarProps> = ({
  typeFilter,
  typeCounts,
  searchQuery,
  sortBy,
  pinnedOnly,
  showArchived,
  archivedTotalCount,
  groupMode,
  layoutView,
  onTypeFilterChange,
  onSearchQueryChange,
  onSortByChange,
  onPinnedOnlyChange,
  onShowArchivedChange,
  onGroupModeChange,
  onLayoutViewChange,
}) => {
  const { t } = useI18n();
  const extraFilterCount = (pinnedOnly ? 1 : 0) + (showArchived ? 1 : 0);

  return (
    <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
      {/* First-level Horizontal Type Pill Tabs */}
      <div
        role="tablist"
        aria-label={t('home.type')}
        className="flex max-w-full items-center gap-1 overflow-x-auto rounded-[12px] border border-border bg-black/[0.035] p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {HOME_TYPE_FILTER_ORDER.map((item) => {
          const isActive = typeFilter === item;
          const count = typeCounts[item] ?? 0;
          const visual = item === 'any' ? null : ARTIFACT_KIND_VISUALS[item];

          return (
            <button
              key={item}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => onTypeFilterChange(item)}
              className={`inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-[9px] px-2.5 text-[12.5px] font-medium transition-all ${
                isActive
                  ? 'bg-surface font-semibold text-foreground shadow-xs'
                  : 'text-muted-foreground hover:bg-surface/60 hover:text-foreground'
              }`}
            >
              {visual ? (
                <Icon
                  icon={visual.icon}
                  className={`h-3.5 w-3.5 shrink-0 ${
                    isActive ? visual.iconColorClass : 'text-muted-foreground'
                  }`}
                />
              ) : null}
              <span>{t(FILTER_LABEL_KEYS[item])}</span>
              <span
                className={`rounded-full px-1.5 py-0.25 text-[10.5px] tabular-nums ${
                  isActive
                    ? 'bg-black/[0.06] font-semibold text-foreground'
                    : 'bg-black/[0.04] text-subtle-foreground'
                }`}
              >
                {count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Right Controls: Search + Filter Popover + Grouped/Flat Toggle + Grid/List Toggle */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex h-9 items-center gap-1.5 rounded-[10px] border border-border bg-surface-elevated px-2.5 transition-colors focus-within:border-border-strong focus-within:bg-surface">
          <Icon
            icon="heroicons:magnifying-glass"
            className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
          />
          <input
            value={searchQuery}
            onChange={(e) => onSearchQueryChange(e.target.value)}
            placeholder={t('home.filterPlaceholder')}
            aria-label={t('home.searchArtifactsAria')}
            className="h-full w-36 bg-transparent text-[13px] text-foreground placeholder:text-subtle-foreground focus:w-44 focus:outline-none sm:w-44"
          />
          {searchQuery ? (
            <button
              type="button"
              onClick={() => onSearchQueryChange('')}
              className="cursor-pointer text-muted-foreground hover:text-foreground"
              aria-label={t('home.clearSearchAria')}
            >
              <Icon icon="heroicons:x-mark" className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>

        {/* Sort / Pinned / Archived Popover */}
        <Popover>
          <PopoverTrigger asChild>
            <Button
              variant={extraFilterCount > 0 ? 'active' : 'ghost'}
              size="icon"
              className="relative h-9 w-9 rounded-[10px] border border-border bg-surface"
              aria-label={t('home.filterAndSortAria')}
            >
              <Icon icon="lucide:list-filter" className="h-4 w-4" />
              {extraFilterCount > 0 ? (
                <span className="absolute top-1.5 right-1.5 h-1.5 w-1.5 rounded-full bg-accent" />
              ) : null}
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-[272px] rounded-[18px] p-2">
            <button
              type="button"
              onClick={() => onSortByChange(sortBy === 'updated' ? 'name' : 'updated')}
              className="flex w-full cursor-pointer items-center justify-between rounded-lg border-b border-border/80 px-3 py-3 text-[13.5px] hover:bg-black/[0.035]"
            >
              <span>{t('home.sortBy')}</span>
              <span className="flex items-center gap-1 text-[13px] text-muted-foreground">
                {sortBy === 'updated' ? t('home.sortUpdated') : t('home.sortName')}
                <Icon icon="heroicons:chevron-right" className="h-4 w-4" />
              </span>
            </button>

            <div className="flex items-center justify-between border-b border-border/80 px-3 py-3 text-[13.5px]">
              <span>{t('home.pinned')}</span>
              <Switch checked={pinnedOnly} onCheckedChange={onPinnedOnlyChange} />
            </div>

            <div className="flex items-center justify-between px-3 py-3 text-[13.5px]">
              <span className="flex items-center gap-1.5">
                <span>{t('home.showArchived')}</span>
                {archivedTotalCount > 0 ? (
                  <span className="rounded-full bg-black/[0.06] px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-muted-foreground">
                    {archivedTotalCount}
                  </span>
                ) : null}
              </span>
              <Switch checked={showArchived} onCheckedChange={onShowArchivedChange} />
            </div>
          </PopoverContent>
        </Popover>

        {/* Grouped by Project vs All Flat Segmented Toggle */}
        <div className="flex items-center gap-0.5 rounded-[10px] border border-border bg-black/[0.04] p-[3px]">
          <button
            type="button"
            onClick={() => onGroupModeChange('project')}
            title={t('home.groupByProjectTooltip')}
            className={`inline-flex h-7.5 cursor-pointer items-center gap-1.5 rounded-[7px] px-2.5 text-[12px] font-medium transition-all ${
              groupMode === 'project'
                ? 'bg-surface text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <Icon icon="heroicons:folder" className="h-3.5 w-3.5" />
            <span>{t('home.groupByProject')}</span>
          </button>
          <button
            type="button"
            onClick={() => onGroupModeChange('flat')}
            title={t('home.groupFlatTooltip')}
            className={`inline-flex h-7.5 cursor-pointer items-center gap-1.5 rounded-[7px] px-2.5 text-[12px] font-medium transition-all ${
              groupMode === 'flat'
                ? 'bg-surface text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <Icon icon="lucide:layout-grid" className="h-3.5 w-3.5" />
            <span>{t('home.groupFlat')}</span>
          </button>
        </div>

        {/* Grid / List View Segmented Toggle */}
        <div className="flex items-center gap-0.5 rounded-[10px] border border-border bg-black/[0.04] p-[3px]">
          <button
            type="button"
            onClick={() => onLayoutViewChange('grid')}
            title={t('home.gridView')}
            aria-label={t('home.gridView')}
            className={`inline-grid h-7.5 w-8 cursor-pointer place-items-center rounded-[7px] transition-all ${
              layoutView === 'grid'
                ? 'bg-surface text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <Icon icon="heroicons:squares-2x2" className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => onLayoutViewChange('list')}
            title={t('home.listView')}
            aria-label={t('home.listView')}
            className={`inline-grid h-7.5 w-8 cursor-pointer place-items-center rounded-[7px] transition-all ${
              layoutView === 'list'
                ? 'bg-surface text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <Icon icon="heroicons:list-bullet" className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
};
