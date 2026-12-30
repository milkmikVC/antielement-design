import React, { useState } from 'react';
import { Icon } from '@iconify/react';
import { Button } from '../../components/ui/button';
import { FloatingDismissLayer } from '../../components/ui/floating-layer';
import { Popover, PopoverContent, PopoverTrigger } from '../../components/ui/popover';
import { useI18n } from '../../i18n';
import { formatMotionTimecode, stepFrameTime } from './motionModelHelpers';
import {
  MOTION_ASPECT_PRESETS,
  MOTION_SPEED_OPTIONS,
  type MotionAspectPresetOption,
} from './motionTypes';

export interface InlineStageEditorState {
  hfId: string;
  compositionId?: string;
  text: string;
  clientX: number;
  clientY: number;
}

export interface StageNoteComposerState {
  xRatio: number;
  yRatio: number;
  hfId?: string;
  compositionId?: string;
  timeSec: number;
  body: string;
  clientX: number;
  clientY: number;
}

export interface MotionStageTransportBarProps {
  isPlaying: boolean;
  currentTimeSec: number;
  safeDuration: number;
  fps: number;
  safeWidth: number;
  safeHeight: number;
  playbackRate: number;
  muted: boolean;
  volume: number;
  checkerboard: boolean;
  showSafeArea: boolean;
  addNoteMode: boolean;
  locked: boolean;
  busy: boolean;
  inlineEditor: InlineStageEditorState | null;
  noteComposer: StageNoteComposerState | null;
  onTogglePlayPause: () => void;
  onSeekTo: (timeSec: number) => void;
  onChangePlaybackRate: (rate: number) => void;
  onToggleMute: () => void;
  onChangeVolume: (vol: number) => void;
  onToggleCheckerboard: () => void;
  onToggleSafeArea: () => void;
  onToggleAddNoteMode: (next: boolean) => void;
  onSelectAspectPreset?: (preset: MotionAspectPresetOption) => Promise<void>;
  onChangeInlineEditor: (next: InlineStageEditorState | null) => void;
  onCommitInlineText: (hfId: string, text: string, compositionId?: string) => Promise<void>;
  onChangeNoteComposer: (next: StageNoteComposerState | null) => void;
  onSubmitStageNote: (draft: StageNoteComposerState) => void;
}

export const MotionStageTransportBar: React.FC<MotionStageTransportBarProps> = ({
  isPlaying,
  currentTimeSec,
  safeDuration,
  fps,
  safeWidth,
  safeHeight,
  playbackRate,
  muted,
  volume,
  checkerboard,
  showSafeArea,
  addNoteMode,
  locked,
  busy,
  inlineEditor,
  noteComposer,
  onTogglePlayPause,
  onSeekTo,
  onChangePlaybackRate,
  onToggleMute,
  onChangeVolume,
  onToggleCheckerboard,
  onToggleSafeArea,
  onToggleAddNoteMode,
  onSelectAspectPreset,
  onChangeInlineEditor,
  onCommitInlineText,
  onChangeNoteComposer,
  onSubmitStageNote,
}) => {
  const { t } = useI18n();
  const [speedOpen, setSpeedOpen] = useState(false);
  const [aspectOpen, setAspectOpen] = useState(false);

  return (
    <>
      {inlineEditor ? (
        <FloatingDismissLayer
          onDismiss={() => onChangeInlineEditor(null)}
          style={{
            left: Math.min(
              typeof window !== 'undefined' ? window.innerWidth - 320 : 400,
              Math.max(16, inlineEditor.clientX - 140),
            ),
            top: Math.max(56, inlineEditor.clientY - 40),
          }}
          className="fixed w-72 rounded-xl border border-border-strong bg-surface p-3 text-foreground shadow-[var(--ae-shadow-pop)]"
        >
          <div className="mb-2 text-[11.5px] font-semibold text-foreground">
            {t('motion.stageInlineEditTitle', {
              time: formatMotionTimecode(currentTimeSec, fps),
            })}
          </div>
          <textarea
            rows={2}
            value={inlineEditor.text}
            onChange={(e) => onChangeInlineEditor({ ...inlineEditor, text: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                const target = inlineEditor;
                onChangeInlineEditor(null);
                void onCommitInlineText(target.hfId, target.text, target.compositionId);
              }
            }}
            className="w-full rounded-lg border border-border-strong bg-background px-2.5 py-1.5 text-[12.5px] text-foreground outline-none focus:border-accent"
          />
          <div className="mt-2 flex items-center justify-end gap-1.5">
            <Button variant="ghost" size="xs" onClick={() => onChangeInlineEditor(null)}>
              {t('common.cancel')}
            </Button>
            <Button
              variant="primary"
              size="xs"
              onClick={() => {
                const target = inlineEditor;
                onChangeInlineEditor(null);
                void onCommitInlineText(target.hfId, target.text, target.compositionId);
              }}
            >
              {t('motion.stageSaveText')}
            </Button>
          </div>
        </FloatingDismissLayer>
      ) : null}

      {noteComposer ? (
        <FloatingDismissLayer
          onDismiss={() => onChangeNoteComposer(null)}
          style={{
            left: Math.min(
              typeof window !== 'undefined' ? window.innerWidth - 336 : 400,
              Math.max(16, noteComposer.clientX - 150),
            ),
            top: Math.max(56, noteComposer.clientY - 24),
          }}
          className="fixed w-80 rounded-xl border border-border-strong bg-surface p-3 text-foreground shadow-[var(--ae-shadow-pop)]"
        >
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="text-[12px] font-semibold text-foreground">
              {t('motion.stageNoteComposerTitle', {
                time: formatMotionTimecode(noteComposer.timeSec, fps),
              })}
            </span>
            {noteComposer.hfId ? (
              <span className="rounded bg-violet-500/12 px-1.5 py-0.5 font-mono text-[10.5px] text-violet-700">
                #{noteComposer.hfId}
              </span>
            ) : null}
          </div>
          <textarea
            rows={3}
            placeholder={t('motion.stageNotePlaceholder')}
            value={noteComposer.body}
            onChange={(e) => onChangeNoteComposer({ ...noteComposer, body: e.target.value })}
            className="w-full rounded-lg border border-border-strong bg-background px-2.5 py-1.5 text-[12px] text-foreground outline-none focus:border-accent"
          />
          <div className="mt-2 flex items-center justify-end gap-1.5">
            <Button variant="ghost" size="xs" onClick={() => onChangeNoteComposer(null)}>
              {t('common.cancel')}
            </Button>
            <Button
              variant="primary"
              size="xs"
              disabled={!noteComposer.body.trim()}
              onClick={() => onSubmitStageNote(noteComposer)}
            >
              {t('motion.stagePinNote')}
            </Button>
          </div>
        </FloatingDismissLayer>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-surface px-3 py-1.5 text-[12px]">
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="xs" title={t('motion.stageToStart')} onClick={() => onSeekTo(0)}>
            |&lt;
          </Button>
          <Button
            variant="ghost"
            size="xs"
            title={t('motion.stageStepBack10')}
            onClick={() => onSeekTo(stepFrameTime(currentTimeSec, -10, fps, safeDuration))}
          >
            -10f
          </Button>
          <Button
            variant="ghost"
            size="xs"
            title={t('motion.stageStepBack1')}
            onClick={() => onSeekTo(stepFrameTime(currentTimeSec, -1, fps, safeDuration))}
          >
            -1f
          </Button>
          <Button
            variant="primary"
            size="xs"
            title={isPlaying ? t('motion.stagePause') : t('motion.stagePlay')}
            onClick={onTogglePlayPause}
          >
            {isPlaying ? (
              <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 fill-current" aria-hidden="true">
                <rect x="3" y="2.5" width="3.5" height="11" rx="0.8" />
                <rect x="9.5" y="2.5" width="3.5" height="11" rx="0.8" />
              </svg>
            ) : (
              <Icon icon="lucide:play" className="h-3.5 w-3.5" />
            )}
          </Button>
          <Button
            variant="ghost"
            size="xs"
            title={t('motion.stageStepFwd1')}
            onClick={() => onSeekTo(stepFrameTime(currentTimeSec, 1, fps, safeDuration))}
          >
            +1f
          </Button>
          <Button
            variant="ghost"
            size="xs"
            title={t('motion.stageStepFwd10')}
            onClick={() => onSeekTo(stepFrameTime(currentTimeSec, 10, fps, safeDuration))}
          >
            +10f
          </Button>
          <Button
            variant="ghost"
            size="xs"
            title={t('motion.stageToEnd')}
            onClick={() => onSeekTo(safeDuration)}
          >
            &gt;|
          </Button>
          <span className="ml-1.5 rounded-md border border-border bg-surface-elevated px-2 py-0.5 font-mono text-[11px] text-foreground">
            {formatMotionTimecode(currentTimeSec, fps)} / {formatMotionTimecode(safeDuration, fps)}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Popover open={speedOpen} onOpenChange={setSpeedOpen}>
            <PopoverTrigger asChild>
              <Button variant="default" size="xs">
                {t('motion.stageSpeed', { rate: playbackRate })}
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-36 p-1.5">
              {MOTION_SPEED_OPTIONS.map((rate) => (
                <button
                  key={rate}
                  type="button"
                  onClick={() => {
                    onChangePlaybackRate(rate);
                    setSpeedOpen(false);
                  }}
                  className={`flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-1.5 text-[12px] ${
                    playbackRate === rate
                      ? 'bg-accent-soft font-semibold text-accent'
                      : 'text-foreground hover:bg-surface-hover'
                  }`}
                >
                  <span>{rate}x</span>
                  {playbackRate === rate ? <Icon icon="heroicons:check" className="h-3.5 w-3.5" /> : null}
                </button>
              ))}
            </PopoverContent>
          </Popover>

          <Button
            variant={muted ? 'active' : 'ghost'}
            size="xs"
            title={muted ? t('motion.stageUnmute') : t('motion.stageMute')}
            onClick={onToggleMute}
          >
            <svg viewBox="0 0 20 20" className="h-3.5 w-3.5 fill-current" aria-hidden="true">
              <path d="M3 7.5v5h3.2L10.5 16V4L6.2 7.5H3z" />
              {muted ? (
                <path d="M13.5 7.5l4 5m0-5l-4 5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              ) : (
                <path d="M13.5 6.5a5 5 0 010 7" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
              )}
            </svg>
          </Button>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            aria-label="Volume"
            value={muted ? 0 : volume}
            onChange={(e) => onChangeVolume(Number(e.target.value))}
            className="w-16 cursor-pointer accent-[var(--color-accent)]"
          />

          <Popover open={aspectOpen} onOpenChange={setAspectOpen}>
            <PopoverTrigger asChild>
              <Button variant="default" size="xs">
                <Icon icon="lucide:scan" className="h-3 w-3" />
                {t('motion.stageAspect', { width: safeWidth, height: safeHeight })}
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-48 p-1.5">
              {MOTION_ASPECT_PRESETS.map((preset) => {
                const active = preset.width === safeWidth && preset.height === safeHeight;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    disabled={locked || busy || !onSelectAspectPreset}
                    onClick={() => {
                      setAspectOpen(false);
                      void onSelectAspectPreset?.(preset);
                    }}
                    className={`flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-1.5 text-[12px] disabled:opacity-50 ${
                      active ? 'bg-accent-soft font-semibold text-accent' : 'text-foreground hover:bg-surface-hover'
                    }`}
                  >
                    <span>{preset.label}</span>
                    {active ? <Icon icon="heroicons:check" className="h-3.5 w-3.5" /> : null}
                  </button>
                );
              })}
            </PopoverContent>
          </Popover>

          <Button variant={checkerboard ? 'active' : 'ghost'} size="xs" onClick={onToggleCheckerboard} title={t('motion.stageCheckerboard')}>
            <Icon icon="lucide:layout-grid" className="h-3.5 w-3.5" />
          </Button>
          <Button variant={showSafeArea ? 'active' : 'ghost'} size="xs" onClick={onToggleSafeArea} title={t('motion.stageSafeArea')}>
            9:16
          </Button>
          <Button variant={addNoteMode ? 'active' : 'default'} size="xs" onClick={() => onToggleAddNoteMode(!addNoteMode)}>
            <Icon icon="lucide:pin" className="h-3.5 w-3.5" />
            {t('motion.stageAddNoteMode')}
          </Button>
        </div>
      </div>
    </>
  );
};
