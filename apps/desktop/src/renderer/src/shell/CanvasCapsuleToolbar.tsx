import React, { useState } from 'react';
import { Icon } from '@iconify/react';
import type {
  CanvasFrameInfo,
  CanvasToolMode,
  CanvasViewMode,
  SingleFitMode,
} from '../components/ArtifactViewport';
import { Popover, PopoverContent, PopoverTrigger } from '../components/ui/popover';
import { Tooltip, TooltipContent, TooltipTrigger } from '../components/ui/tooltip';
import { useI18n } from '../i18n';
import { getShortcutLabel } from '../lib/platform';
import type { PolymorphicArtifactDetail } from '../workbenches/types';

export interface CanvasCapsuleToolbarProps {
  artifactDetail: PolymorphicArtifactDetail | null;
  isDesignSystem: boolean;
  isArtifactLocked: boolean;
  frames: CanvasFrameInfo[];
  focusedFrameId: string | null;
  activeFrameLabel: string;
  canvasViewMode: CanvasViewMode;
  singleFitMode: SingleFitMode;
  playingFrameId: string | null;
  toolMode: CanvasToolMode;
  onSelectToolMode: (mode: CanvasToolMode) => void;
  zoom: number;
  historyCounts: { undo: number; redo: number };
  onHistoryAction: (action: 'undo' | 'redo') => void;
  onSendCanvasCommand: (cmd: Record<string, unknown>) => void;
}

export const CanvasCapsuleToolbar: React.FC<CanvasCapsuleToolbarProps> = ({
  artifactDetail,
  isDesignSystem,
  isArtifactLocked,
  frames,
  focusedFrameId,
  activeFrameLabel,
  canvasViewMode,
  singleFitMode,
  playingFrameId,
  toolMode,
  onSelectToolMode,
  zoom,
  historyCounts,
  onHistoryAction,
  onSendCanvasCommand,
}) => {
  const { t } = useI18n();
  const [frameMenuOpen, setFrameMenuOpen] = useState(false);
  const [zoomMenuOpen, setZoomMenuOpen] = useState(false);

  return (
    <div className="inline-flex h-[34px] items-center gap-1.5 rounded-full border border-border bg-surface pr-2.5 pl-3 shadow-[0_2px_6px_rgba(17,19,24,0.045),0_8px_20px_rgba(17,19,24,0.05)]">
      {frames.length > 0 ? (
        <Popover open={frameMenuOpen} onOpenChange={setFrameMenuOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              className="inline-flex h-7 max-w-[160px] cursor-pointer items-center gap-1 rounded-lg px-1.5 text-[12.5px] font-medium text-foreground hover:bg-black/[0.045]"
            >
              <span className="truncate">{activeFrameLabel}</span>
              <Icon
                icon="heroicons:chevron-down"
                className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
              />
            </button>
          </PopoverTrigger>
          <PopoverContent align="center" className="w-64 rounded-2xl p-1.5">
            <button
              type="button"
              onClick={() => {
                onSendCanvasCommand({ cmd: 'set-view-mode', viewMode: 'overview' });
                setFrameMenuOpen(false);
              }}
              className={`flex w-full cursor-pointer items-center justify-between rounded-lg px-3 py-2 text-[13.5px] ${
                canvasViewMode === 'overview' && !focusedFrameId
                  ? 'bg-[#e8f0fe] font-medium text-[#1a73e8]'
                  : 'hover:bg-surface-hover'
              }`}
            >
              <span>{t('canvas.allFramesOverview')}</span>
              <span className="text-[12px] tabular-nums opacity-75">{frames.length}</span>
            </button>
            <div className="my-1 h-px bg-border" />
            {frames.map((frame) => {
              const frameLocked = Boolean(artifactDetail?.locks?.frames.includes(frame.id));
              return (
                <button
                  key={frame.id}
                  type="button"
                  onClick={() => {
                    onSendCanvasCommand({ cmd: 'select-frame', frameId: frame.id });
                    setFrameMenuOpen(false);
                  }}
                  className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-[13.5px] ${
                    focusedFrameId === frame.id
                      ? 'bg-[#e8f0fe] font-medium text-[#1a73e8]'
                      : 'hover:bg-surface-hover'
                  }`}
                >
                  <span className="truncate">{frame.title}</span>
                  {frameLocked ? (
                    <Icon icon="lucide:lock" className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                  ) : null}
                </button>
              );
            })}
          </PopoverContent>
        </Popover>
      ) : null}

      <div className="inline-flex items-center rounded-[8px] bg-black/[0.05] p-0.5">
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={() => onSendCanvasCommand({ cmd: 'set-view-mode', viewMode: 'overview' })}
              className={`inline-grid h-6 w-6.5 cursor-pointer place-items-center rounded-[6px] ${
                canvasViewMode === 'overview'
                  ? 'bg-surface text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
              aria-label={t('canvas.canvasOverviewAria')}
            >
              <Icon icon="heroicons:squares-2x2" className="h-3.5 w-3.5" />
            </button>
          </TooltipTrigger>
          <TooltipContent>{t('canvas.canvasOverviewTooltip')}</TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={() => onSendCanvasCommand({ cmd: 'set-view-mode', viewMode: 'single' })}
              className={`inline-grid h-6 w-6.5 cursor-pointer place-items-center rounded-[6px] ${
                canvasViewMode === 'single'
                  ? 'bg-surface text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
              aria-label={t('canvas.singlePageAria')}
            >
              <Icon icon="heroicons:stop" className="h-3.5 w-3.5" />
            </button>
          </TooltipTrigger>
          <TooltipContent>{t('canvas.singlePageTooltip')}</TooltipContent>
        </Tooltip>
      </div>

      <div className="mx-0.5 h-3.5 w-px bg-border" />

      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            onClick={() => onSelectToolMode('interact')}
            className={`inline-grid h-6.5 w-6.5 cursor-pointer place-items-center rounded-[8px] transition-colors ${
              toolMode === 'interact'
                ? 'bg-[#e8f0fe] text-[#1a73e8]'
                : 'text-foreground hover:bg-black/[0.055]'
            }`}
            aria-label={t('canvas.browseToolAria')}
          >
            <Icon icon="lucide:mouse-pointer-2" className="h-3.5 w-3.5" />
          </button>
        </TooltipTrigger>
        <TooltipContent>{t('canvas.selectTooltip')}</TooltipContent>
      </Tooltip>

      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            onClick={() => onSelectToolMode('hand')}
            className={`inline-grid h-6.5 w-6.5 cursor-pointer place-items-center rounded-[8px] transition-colors ${
              toolMode === 'hand'
                ? 'bg-[#e8f0fe] text-[#1a73e8]'
                : 'text-foreground hover:bg-black/[0.055]'
            }`}
            aria-label={t('canvas.handToolAria')}
          >
            <Icon icon="lucide:hand" className="h-3.5 w-3.5" />
          </button>
        </TooltipTrigger>
        <TooltipContent>{t('canvas.panTooltip')}</TooltipContent>
      </Tooltip>

      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            onClick={() => onSelectToolMode('comment')}
            className={`inline-grid h-6.5 w-6.5 cursor-pointer place-items-center rounded-[8px] transition-colors ${
              toolMode === 'comment'
                ? 'bg-[#e8f0fe] text-[#1a73e8]'
                : 'text-foreground hover:bg-black/[0.055]'
            }`}
            aria-label={t('canvas.commentToolAria')}
          >
            <Icon icon="lucide:message-circle" className="h-3.5 w-3.5" />
          </button>
        </TooltipTrigger>
        <TooltipContent>{t('canvas.addCommentTooltip')}</TooltipContent>
      </Tooltip>

      {!isDesignSystem ? (
        <>
          <div className="mx-0.5 h-3.5 w-px bg-border" />
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                disabled={historyCounts.undo === 0 || isArtifactLocked}
                onClick={() => onHistoryAction('undo')}
                className={`inline-grid h-6.5 w-6.5 place-items-center rounded-[8px] transition-colors ${
                  historyCounts.undo === 0 || isArtifactLocked
                    ? 'cursor-default text-subtle-foreground/45'
                    : 'cursor-pointer text-foreground hover:bg-black/[0.055]'
                }`}
                aria-label={t('canvas.undoAria')}
              >
                <Icon icon="lucide:undo-2" className="h-3.5 w-3.5" />
              </button>
            </TooltipTrigger>
            <TooltipContent>
              {t('canvas.undoTooltip', { shortcut: getShortcutLabel('undo') })}
            </TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                disabled={historyCounts.redo === 0 || isArtifactLocked}
                onClick={() => onHistoryAction('redo')}
                className={`inline-grid h-6.5 w-6.5 place-items-center rounded-[8px] transition-colors ${
                  historyCounts.redo === 0 || isArtifactLocked
                    ? 'cursor-default text-subtle-foreground/45'
                    : 'cursor-pointer text-foreground hover:bg-black/[0.055]'
                }`}
                aria-label={t('canvas.redoAria')}
              >
                <Icon icon="lucide:redo-2" className="h-3.5 w-3.5" />
              </button>
            </TooltipTrigger>
            <TooltipContent>
              {t('canvas.redoTooltip', { shortcut: getShortcutLabel('redo') })}
            </TooltipContent>
          </Tooltip>
        </>
      ) : null}

      <div className="mx-0.5 h-3.5 w-px bg-border" />

      {canvasViewMode === 'single' ? (
        <>
          <div className="inline-flex items-center rounded-[8px] bg-black/[0.05] p-0.5">
            <button
              type="button"
              onClick={() => onSendCanvasCommand({ cmd: 'set-single-fit', fitMode: 'fill' })}
              className={`h-5.5 cursor-pointer rounded-[6px] px-2 text-[11.5px] font-medium transition-all ${
                singleFitMode === 'fill'
                  ? 'bg-surface text-[#1a73e8] shadow-xs ring-1 ring-[#1a73e8]/35'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {t('canvas.fill')}
            </button>
            <button
              type="button"
              onClick={() => onSendCanvasCommand({ cmd: 'set-single-fit', fitMode: 'fit' })}
              className={`h-5.5 cursor-pointer rounded-[6px] px-2 text-[11.5px] font-medium transition-all ${
                singleFitMode === 'fit'
                  ? 'bg-surface text-[#1a73e8] shadow-xs ring-1 ring-[#1a73e8]/35'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {t('canvas.fit')}
            </button>
          </div>

          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={() => onSendCanvasCommand({ cmd: 'toggle-play' })}
                className={`inline-grid h-6.5 w-6.5 cursor-pointer place-items-center rounded-[8px] transition-colors ${
                  playingFrameId
                    ? 'bg-[#e8f0fe] text-[#1a73e8]'
                    : 'text-foreground hover:bg-black/[0.055]'
                }`}
                aria-label={
                  playingFrameId ? t('canvas.exitPlayAria') : t('canvas.playPrototypeAria')
                }
              >
                <Icon
                  icon={playingFrameId ? 'lucide:square' : 'lucide:play'}
                  className="h-3.5 w-3.5"
                />
              </button>
            </TooltipTrigger>
            <TooltipContent>
              {playingFrameId ? t('canvas.exitPlayTooltip') : t('canvas.playPrototypeTooltip')}
            </TooltipContent>
          </Tooltip>

          <div className="mx-0.5 h-3.5 w-px bg-border" />
        </>
      ) : null}

      <Popover open={zoomMenuOpen} onOpenChange={setZoomMenuOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            className="inline-flex h-6.5 cursor-pointer items-center gap-1 rounded-lg px-1.5 text-[12px] font-medium tabular-nums text-muted-foreground hover:bg-black/[0.045] hover:text-foreground"
          >
            <span>{Math.round(zoom * 100)}%</span>
            <Icon icon="heroicons:chevron-down" className="h-3 w-3" />
          </button>
        </PopoverTrigger>
        <PopoverContent align="center" className="w-44 rounded-xl p-1.5">
          <button
            type="button"
            onClick={() => {
              onSendCanvasCommand({ cmd: 'zoom-in' });
              setZoomMenuOpen(false);
            }}
            className="flex w-full cursor-pointer items-center justify-between rounded-lg px-3 py-2 text-[13.5px] hover:bg-surface-hover"
          >
            <span>{t('canvas.zoomIn')}</span>
            <span className="text-[12px] text-subtle-foreground">+</span>
          </button>
          <button
            type="button"
            onClick={() => {
              onSendCanvasCommand({ cmd: 'zoom-out' });
              setZoomMenuOpen(false);
            }}
            className="flex w-full cursor-pointer items-center justify-between rounded-lg px-3 py-2 text-[13.5px] hover:bg-surface-hover"
          >
            <span>{t('canvas.zoomOut')}</span>
            <span className="text-[12px] text-subtle-foreground">−</span>
          </button>
          {canvasViewMode === 'single' ? (
            <>
              <button
                type="button"
                onClick={() => {
                  onSendCanvasCommand({ cmd: 'set-single-fit', fitMode: 'fill' });
                  setZoomMenuOpen(false);
                }}
                className="flex w-full cursor-pointer items-center justify-between rounded-lg px-3 py-2 text-[13.5px] hover:bg-surface-hover"
              >
                <span>{t('canvas.fillViewport')}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onSendCanvasCommand({ cmd: 'set-single-fit', fitMode: 'fit' });
                  setZoomMenuOpen(false);
                }}
                className="flex w-full cursor-pointer items-center justify-between rounded-lg px-3 py-2 text-[13.5px] hover:bg-surface-hover"
              >
                <span>{t('canvas.fitArtboard')}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onSendCanvasCommand({ cmd: 'zoom-actual' });
                  setZoomMenuOpen(false);
                }}
                className="flex w-full cursor-pointer items-center justify-between rounded-lg px-3 py-2 text-[13.5px] hover:bg-surface-hover"
              >
                <span>100%</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => {
                  onSendCanvasCommand({ cmd: 'set-view-mode', viewMode: 'overview' });
                  setZoomMenuOpen(false);
                }}
                className="flex w-full cursor-pointer items-center justify-between rounded-lg px-3 py-2 text-[13.5px] hover:bg-surface-hover"
              >
                <span>{t('canvas.fitAll')}</span>
                <span className="text-[12px] text-subtle-foreground">0</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onSendCanvasCommand({ cmd: 'set-view-mode', viewMode: 'single' });
                  setZoomMenuOpen(false);
                }}
                className="flex w-full cursor-pointer items-center justify-between rounded-lg px-3 py-2 text-[13.5px] hover:bg-surface-hover"
              >
                <span>{t('canvas.singlePage')}</span>
                <span className="text-[12px] text-subtle-foreground">1</span>
              </button>
            </>
          )}
        </PopoverContent>
      </Popover>
    </div>
  );
};
