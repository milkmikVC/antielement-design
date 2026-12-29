import React, { useState } from 'react';
import { Icon } from '@iconify/react';
import type { MotionCompositionOutline, MotionToolchainStatus } from '@antielement/shared';
import { Button } from '../../components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '../../components/ui/popover';
import { useI18n } from '../../i18n';
import type { MotionUndoStackState } from './motionTypes';

export interface MotionHeaderBarProps {
  compositions: readonly MotionCompositionOutline[];
  activeComposition: MotionCompositionOutline | null;
  activeCompId: string;
  widthVal: number;
  heightVal: number;
  fpsVal: number;
  revision: number;
  undoStack: MotionUndoStackState;
  toolchainStatus: MotionToolchainStatus | null;
  drawerTab: 'inspector' | 'notes' | 'render';
  pinCount: number;
  copiedPrompt: boolean;
  effectiveLocked: boolean;
  effectiveBusy: boolean;
  onSelectComposition: (compId: string) => void;
  onUndo: () => void;
  onRedo: () => void;
  onTriggerMediaImport: () => void;
  onOpenToolchainDialog: () => void;
  onCopyPrompt: () => void;
  onSelectDrawerTab: (tab: 'inspector' | 'notes' | 'render') => void;
}

export const MotionHeaderBar: React.FC<MotionHeaderBarProps> = ({
  compositions,
  activeComposition,
  activeCompId,
  widthVal,
  heightVal,
  fpsVal,
  revision,
  undoStack,
  toolchainStatus,
  drawerTab,
  pinCount,
  copiedPrompt,
  effectiveLocked,
  effectiveBusy,
  onSelectComposition,
  onUndo,
  onRedo,
  onTriggerMediaImport,
  onOpenToolchainDialog,
  onCopyPrompt,
  onSelectDrawerTab,
}) => {
  const { t } = useI18n();
  const [compMenuOpen, setCompMenuOpen] = useState(false);

  const compOptions =
    compositions.length > 0
      ? compositions
      : [{ compositionId: 'root', isRoot: true, title: t('motion.rootComposition') }];

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface px-3.5 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <Popover open={compMenuOpen} onOpenChange={setCompMenuOpen}>
          <PopoverTrigger asChild>
            <Button variant="default" size="xs">
              <Icon icon="lucide:film" className="h-3.5 w-3.5 text-violet-600" />
              <span>
                {activeComposition?.isRoot
                  ? t('motion.rootComposition')
                  : activeComposition?.title || activeCompId}
              </span>
              <Icon icon="heroicons:chevron-down" className="h-3 w-3" />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-56 p-1.5">
            {compOptions.map((comp) => (
              <button
                key={comp.compositionId}
                type="button"
                onClick={() => {
                  setCompMenuOpen(false);
                  onSelectComposition(comp.compositionId);
                }}
                className={`flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-1.5 text-[12px] ${
                  comp.compositionId === activeCompId
                    ? 'bg-accent-soft font-semibold text-accent'
                    : 'text-foreground hover:bg-surface-hover'
                }`}
              >
                <span className="truncate">
                  {comp.isRoot ? t('motion.rootComposition') : comp.title || comp.compositionId}
                </span>
                {comp.compositionId === activeCompId ? (
                  <Icon icon="heroicons:check" className="h-3.5 w-3.5" />
                ) : null}
              </button>
            ))}
          </PopoverContent>
        </Popover>

        <span className="rounded-md border border-border bg-surface-elevated px-2 py-0.5 font-mono text-[11px] text-muted-foreground">
          {widthVal}×{heightVal} · {fpsVal}fps · rev #{revision}
        </span>

        <Button
          variant="ghost"
          size="xs"
          disabled={effectiveLocked || effectiveBusy || undoStack.past.length === 0}
          title={t('motion.undo')}
          onClick={onUndo}
        >
          <Icon icon="lucide:undo-2" className="h-3.5 w-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="xs"
          disabled={effectiveLocked || effectiveBusy || undoStack.future.length === 0}
          title={t('motion.redo')}
          onClick={onRedo}
        >
          <Icon icon="lucide:redo-2" className="h-3.5 w-3.5" />
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          variant="default"
          size="xs"
          disabled={effectiveLocked || effectiveBusy}
          onClick={onTriggerMediaImport}
        >
          <Icon icon="heroicons:arrow-up-tray" className="h-3.5 w-3.5" />
          {t('motion.importMedia')}
        </Button>

        <Button
          variant={toolchainStatus?.tierBReady ? 'ghost' : 'default'}
          size="xs"
          onClick={onOpenToolchainDialog}
        >
          <Icon
            icon={
              toolchainStatus?.tierBReady
                ? 'heroicons:check-circle-solid'
                : 'heroicons:arrow-down-tray'
            }
            className={
              toolchainStatus?.tierBReady ? 'h-3.5 w-3.5 text-emerald-600' : 'h-3.5 w-3.5'
            }
          />
          {toolchainStatus?.tierBReady
            ? t('motion.toolchainReady')
            : t('motion.toolchainMissing')}
        </Button>

        <Button variant="ghost" size="xs" onClick={onCopyPrompt}>
          <Icon
            icon={copiedPrompt ? 'heroicons:check' : 'lucide:sparkles'}
            className="h-3.5 w-3.5 text-accent"
          />
          {copiedPrompt ? t('motion.copiedPrompt') : t('motion.copyPrompt')}
        </Button>

        <div className="ml-1 inline-flex rounded-lg border border-border bg-surface-elevated p-0.5">
          {(['inspector', 'notes', 'render'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => onSelectDrawerTab(tab)}
              className={`cursor-pointer rounded-md px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                drawerTab === tab
                  ? 'bg-surface text-foreground shadow-2xs'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {tab === 'inspector'
                ? t('motion.tabInspector')
                : tab === 'notes'
                  ? `${t('motion.tabNotes')}${pinCount > 0 ? ` (${pinCount})` : ''}`
                  : t('motion.tabRender')}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
