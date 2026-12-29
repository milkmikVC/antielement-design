import React, { useMemo, useRef, useState } from 'react';
import { Icon } from '@iconify/react';
import type { MotionClipOutline, MotionLocks, MotionPatchOp } from '@antielement/shared';
import { Button } from '../../components/ui/button';
import { FloatingDismissLayer } from '../../components/ui/floating-layer';
import { Popover, PopoverContent, PopoverTrigger } from '../../components/ui/popover';
import { useI18n } from '../../i18n';
import { MotionCaptionRail } from './MotionCaptionRail';
import {
  classifyClipEditabilityUi,
  clampMotionTime,
  formatMotionTimecode,
  resolveTimingEditIntent,
} from './motionModelHelpers';
import type {
  MotionCaptionSegmentItem,
  MotionPendingSplitPrompt,
  MotionResolvedPinView,
  MotionTimelineLane,
} from './motionTypes';

export interface MotionTimelineProps {
  lanes: readonly MotionTimelineLane[];
  captionSegments: readonly MotionCaptionSegmentItem[];
  pins: readonly MotionResolvedPinView[];
  waveformsBySrc: Readonly<Record<string, readonly number[]>>;
  durationSec: number;
  fps: number;
  currentTimeSec: number;
  selectedHfId: string | null;
  motionLocks: MotionLocks;
  artifactLocked: boolean;
  busy: boolean;
  onSeek: (timeSec: number) => void;
  onSelectClip: (clip: MotionClipOutline) => void;
  onToggleTrackLock: (trackIndex: number) => Promise<void>;
  onApplyTimingPatch: (
    patch: MotionPatchOp,
    inversePatch?: MotionPatchOp,
    label?: string,
  ) => Promise<void>;
  onSendTimingNoteToAgent: (clip: MotionClipOutline, noteBody: string) => Promise<void>;
  onImportCaptionsFile: (file: File) => Promise<void>;
  onUpdateCaptionSegment: (segmentId: string, nextText: string) => Promise<void>;
}

interface ActiveClipDrag {
  clip: MotionClipOutline;
  mode: 'move' | 'trim-start' | 'trim-end';
  startClientX: number;
  trackWidthPx: number;
  previewStartSec: number;
  previewDurationSec: number;
}

export const MotionTimeline: React.FC<MotionTimelineProps> = ({
  lanes,
  captionSegments,
  pins,
  waveformsBySrc,
  durationSec,
  fps,
  currentTimeSec,
  selectedHfId,
  motionLocks,
  artifactLocked,
  busy,
  onSeek,
  onSelectClip,
  onToggleTrackLock,
  onApplyTimingPatch,
  onSendTimingNoteToAgent,
  onImportCaptionsFile,
  onUpdateCaptionSegment,
}) => {
  const { t } = useI18n();
  const rulerTrackRef = useRef<HTMLDivElement | null>(null);
  const [scrubbingRuler, setScrubbingRuler] = useState(false);
  const [activeDrag, setActiveDrag] = useState<ActiveClipDrag | null>(null);
  const [splitPrompt, setSplitPrompt] = useState<MotionPendingSplitPrompt | null>(null);
  const [openScriptClipId, setOpenScriptClipId] = useState<string | null>(null);

  const safeDuration = Math.max(0.5, durationSec || 6);
  const playheadPct = Math.max(0, Math.min(100, (currentTimeSec / safeDuration) * 100));

  const rulerTicks = useMemo(() => {
    const step = safeDuration <= 8 ? 1 : safeDuration <= 24 ? 2 : 5;
    const ticks: number[] = [];
    for (let sec = 0; sec <= safeDuration + 0.001; sec += step) {
      ticks.push(Math.round(sec * 100) / 100);
    }
    return ticks;
  }, [safeDuration]);

  const seekFromRulerClientX = (clientX: number) => {
    const rect = rulerTrackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    onSeek(clampMotionTime(ratio * safeDuration, safeDuration));
  };

  const laneLabel = (kind: MotionTimelineLane['kind']): string => {
    switch (kind) {
      case 'scenes':
        return t('motion.laneScenes');
      case 'video':
        return t('motion.laneVideo');
      case 'overlays':
        return t('motion.laneOverlays');
      case 'audio':
        return t('motion.laneAudio');
    }
  };

  const handleClipPointerDown = (
    e: React.PointerEvent<HTMLElement>,
    clip: MotionClipOutline,
    mode: ActiveClipDrag['mode'],
  ) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    onSelectClip(clip);

    const ui = classifyClipEditabilityUi(clip, motionLocks, artifactLocked);
    if (!ui.canDragTiming || busy) return;

    const laneEl = e.currentTarget.closest('[data-timeline-lane-track="1"]');
    const trackWidthPx = laneEl?.getBoundingClientRect().width ?? 600;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic event environments without pointer capture.
    }
    setActiveDrag({
      clip,
      mode,
      startClientX: e.clientX,
      trackWidthPx: Math.max(80, trackWidthPx),
      previewStartSec: clip.startSec,
      previewDurationSec: clip.durationSec,
    });
  };

  const handleClipPointerMove = (e: React.PointerEvent<HTMLElement>) => {
    if (!activeDrag) return;
    const deltaSec =
      ((e.clientX - activeDrag.startClientX) / activeDrag.trackWidthPx) * safeDuration;

    let nextStart = activeDrag.clip.startSec;
    let nextDur = activeDrag.clip.durationSec;

    if (activeDrag.mode === 'move') {
      nextStart = Math.max(0, Math.min(safeDuration - 0.1, activeDrag.clip.startSec + deltaSec));
    } else if (activeDrag.mode === 'trim-start') {
      const endSec = activeDrag.clip.startSec + activeDrag.clip.durationSec;
      nextStart = Math.max(0, Math.min(endSec - 0.1, activeDrag.clip.startSec + deltaSec));
      nextDur = Math.max(0.1, endSec - nextStart);
    } else {
      nextDur = Math.max(0.1, activeDrag.clip.durationSec + deltaSec);
    }

    setActiveDrag({
      ...activeDrag,
      previewStartSec: Math.round(nextStart * 1000) / 1000,
      previewDurationSec: Math.round(nextDur * 1000) / 1000,
    });
  };

  const handleClipPointerUp = async (e: React.PointerEvent<HTMLElement>) => {
    if (!activeDrag) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore if not captured.
    }
    const finished = activeDrag;
    setActiveDrag(null);

    const changed =
      Math.abs(finished.previewStartSec - finished.clip.startSec) >= 0.015 ||
      Math.abs(finished.previewDurationSec - finished.clip.durationSec) >= 0.015;
    if (!changed) return;

    const outcome = resolveTimingEditIntent({
      clip: finished.clip,
      nextStartSec: finished.previewStartSec,
      nextDurationSec: finished.previewDurationSec,
      locks: motionLocks,
      artifactLocked,
      anchorX: e.clientX,
      anchorY: e.clientY,
    });

    if (outcome.kind === 'apply-direct') {
      await onApplyTimingPatch(
        outcome.patch,
        outcome.inversePatch,
        `Retime ${finished.clip.label}`,
      );
    } else if (outcome.kind === 'prompt-split') {
      setSplitPrompt(outcome.prompt);
    }
  };

  return (
    <div className="flex h-60 shrink-0 flex-col border-t border-border bg-surface select-none">
      {/* Ruler + Spatiotemporal Comment Pins */}
      <div className="flex h-8 shrink-0 items-stretch border-b border-border bg-surface-elevated">
        <div className="flex w-44 shrink-0 items-center justify-between border-r border-border px-2.5 text-[11px] font-semibold text-muted-foreground">
          <span>{t('motion.timelineTitle')}</span>
          <span className="font-mono">{fps}fps</span>
        </div>

        <div
          ref={rulerTrackRef}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            try {
              e.currentTarget.setPointerCapture(e.pointerId);
            } catch {
              // Ignore in tests.
            }
            setScrubbingRuler(true);
            seekFromRulerClientX(e.clientX);
          }}
          onPointerMove={(e) => {
            if (scrubbingRuler) seekFromRulerClientX(e.clientX);
          }}
          onPointerUp={(e) => {
            if (!scrubbingRuler) return;
            try {
              e.currentTarget.releasePointerCapture(e.pointerId);
            } catch {
              // Ignore in tests.
            }
            setScrubbingRuler(false);
          }}
          className="relative min-w-0 flex-1 cursor-ew-resize overflow-hidden"
        >
          {rulerTicks.map((tickSec) => {
            const pct = Math.min(100, (tickSec / safeDuration) * 100);
            return (
              <div
                key={tickSec}
                style={{ left: `${pct}%` }}
                className="pointer-events-none absolute top-0 bottom-0 border-l border-border-strong/50 pl-1 pt-0.5 font-mono text-[10px] text-muted-foreground"
              >
                {tickSec}s
              </div>
            );
          })}

          {/* Spatiotemporal Comment Pins (resolved-live / element-missing / scene-orphaned) */}
          {pins.map((pin) => {
            const leftPct = Math.max(0.5, Math.min(99.5, (pin.pinTimeSec / safeDuration) * 100));
            const pinClass =
              pin.resolutionStatus === 'resolved-live'
                ? 'border-violet-500 bg-violet-600 text-white'
                : pin.resolutionStatus === 'element-missing'
                  ? 'border-amber-500 bg-amber-500 text-amber-950'
                  : 'border-dashed border-muted-foreground bg-surface text-muted-foreground';
            const titleText =
              pin.resolutionStatus === 'resolved-live'
                ? `${t('motion.pinLive', { time: formatMotionTimecode(pin.pinTimeSec, fps) })} — ${pin.body}`
                : pin.resolutionStatus === 'element-missing'
                  ? `${t('motion.pinMissingElement', { label: pin.displayLabel })} — ${pin.body}`
                  : `${t('motion.pinSceneOrphaned', { time: formatMotionTimecode(pin.pinTimeSec, fps) })} — ${pin.body}`;

            return (
              <button
                key={pin.commentId}
                type="button"
                data-motion-pin-status={pin.resolutionStatus}
                style={{ left: `${leftPct}%` }}
                title={titleText}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onSeek(pin.pinTimeSec);
                }}
                className={`absolute bottom-0.5 z-20 inline-flex h-4.5 -translate-x-1/2 cursor-pointer items-center gap-1 rounded-full border px-1.5 text-[10px] font-semibold shadow-xs ${pinClass}`}
              >
                <Icon
                  icon={
                    pin.resolutionStatus === 'element-missing'
                      ? 'heroicons:exclamation-triangle'
                      : 'lucide:pin'
                  }
                  className="h-2.5 w-2.5 shrink-0"
                />
                {pin.resolutionStatus === 'element-missing' ? (
                  <span className="max-w-20 truncate">{pin.displayLabel}</span>
                ) : Math.abs(pin.driftSec) >= 0.05 ? (
                  <span className="font-mono">
                    {pin.driftSec > 0 ? `+${pin.driftSec}s` : `${pin.driftSec}s`}
                  </span>
                ) : null}
              </button>
            );
          })}

          {/* Playhead Head */}
          <div
            style={{ left: `${playheadPct}%` }}
            className="pointer-events-none absolute top-0 bottom-0 z-30 w-0.5 -translate-x-1/2 bg-accent"
          />
        </div>
      </div>

      {/* Multi-Track Lanes + Caption Rail */}
      <div className="ae-scroll-y relative min-h-0 flex-1">
        {lanes.map((lane) => (
          <div
            key={lane.id}
            className="flex min-h-10 items-stretch border-b border-border/70"
          >
            <div className="flex w-44 shrink-0 items-center justify-between gap-1.5 border-r border-border px-2.5 py-1 text-[11.5px]">
              <span className="truncate font-medium text-foreground">{laneLabel(lane.kind)}</span>
              <button
                type="button"
                disabled={artifactLocked || busy}
                onClick={() => void onToggleTrackLock(lane.trackIndex)}
                title={t('motion.lockTrack', { track: lane.trackIndex })}
                className={`inline-flex h-5.5 w-5.5 cursor-pointer items-center justify-center rounded-md transition-colors disabled:opacity-45 ${
                  lane.locked
                    ? 'bg-amber-500/15 text-amber-700'
                    : 'text-muted-foreground hover:bg-surface-hover hover:text-foreground'
                }`}
              >
                <Icon
                  icon={lane.locked ? 'lucide:lock' : 'lucide:lock-open'}
                  className="h-3 w-3"
                />
              </button>
            </div>

            <div
              data-timeline-lane-track="1"
              className="relative min-w-0 flex-1 overflow-hidden px-1 py-1"
            >
              {/* Playhead Line */}
              <div
                style={{ left: `${playheadPct}%` }}
                className="pointer-events-none absolute top-0 bottom-0 z-20 w-px bg-accent/80"
              />

              <div className="relative h-8 w-full">
                {lane.clips.map((clip) => {
                  const isDragging = activeDrag?.clip.clipId === clip.clipId;
                  const startSec = isDragging ? activeDrag.previewStartSec : clip.startSec;
                  const durSec = isDragging ? activeDrag.previewDurationSec : clip.durationSec;
                  const leftPct = Math.max(0, Math.min(99, (startSec / safeDuration) * 100));
                  const widthPct = Math.max(
                    3,
                    Math.min(100 - leftPct, (durSec / safeDuration) * 100),
                  );
                  const ui = classifyClipEditabilityUi(clip, motionLocks, artifactLocked);
                  const isSelected = selectedHfId === clip.hfId;
                  const peaks = clip.mediaSrc ? waveformsBySrc[clip.mediaSrc] : undefined;

                  return (
                    <div
                      key={clip.clipId}
                      data-clip-hf-id={clip.hfId}
                      data-clip-editability={ui.tier}
                      style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                      onPointerDown={(e) => handleClipPointerDown(e, clip, 'move')}
                      onPointerMove={handleClipPointerMove}
                      onPointerUp={(e) => void handleClipPointerUp(e)}
                      className={`group absolute top-0.5 flex h-7 items-center justify-between gap-1 overflow-hidden rounded-md border px-2 text-[11px] transition-shadow ${
                        isSelected
                          ? 'z-10 border-accent bg-accent-soft text-foreground ring-1 ring-accent/50'
                          : lane.kind === 'audio'
                            ? 'border-emerald-500/35 bg-emerald-500/10 text-foreground'
                            : lane.kind === 'scenes'
                              ? 'border-indigo-500/35 bg-indigo-500/10 text-foreground'
                              : 'border-border-strong bg-surface-elevated text-foreground'
                      } ${ui.canDragTiming ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'}`}
                    >
                      {/* Left Trim Handle (disabled on Level C script-bound or locked clips!) */}
                      {ui.canDragTiming ? (
                        <span
                          onPointerDown={(e) => handleClipPointerDown(e, clip, 'trim-start')}
                          className="absolute top-0 bottom-0 left-0 w-1.5 cursor-ew-resize bg-foreground/10 opacity-0 transition-opacity group-hover:opacity-100"
                        />
                      ) : null}

                      {/* Audio Waveform Bars */}
                      {peaks && peaks.length > 0 ? (
                        <div
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-x-1 bottom-0.5 flex h-4 items-end gap-px opacity-35"
                        >
                          {peaks.slice(0, 64).map((p, idx) => (
                            <span
                              key={idx}
                              style={{ height: `${Math.max(12, Math.round(p * 100))}%` }}
                              className="flex-1 rounded-t-xs bg-emerald-600"
                            />
                          ))}
                        </div>
                      ) : null}

                      <span className="relative z-10 truncate font-medium">{clip.label}</span>

                      <div className="relative z-10 flex shrink-0 items-center gap-1">
                        {ui.isLocked ? (
                          <Icon icon="lucide:lock" className="h-3 w-3 text-amber-600" />
                        ) : null}
                        {ui.tier === 'splittable' ? (
                          <span className="rounded bg-amber-500/20 px-1 py-0.2 text-[9.5px] font-semibold text-amber-800">
                            {t('motion.tierSplittable')}
                          </span>
                        ) : null}
                        {ui.tier === 'script-bound' ? (
                          <Popover
                            open={openScriptClipId === clip.clipId}
                            onOpenChange={(open) =>
                              setOpenScriptClipId(open ? clip.clipId : null)
                            }
                          >
                            <PopoverTrigger asChild>
                              <button
                                type="button"
                                onPointerDown={(e) => e.stopPropagation()}
                                onClick={(e) => e.stopPropagation()}
                                className="inline-flex cursor-pointer items-center gap-0.5 rounded bg-slate-500/20 px-1.5 py-0.2 font-mono text-[9.5px] font-semibold text-foreground"
                              >
                                <Icon icon="lucide:code-xml" className="h-2.5 w-2.5" />
                                {t('motion.tierScript')}
                              </button>
                            </PopoverTrigger>
                            <PopoverContent align="end" className="w-72 space-y-2.5 p-3">
                              <p className="text-[11.5px] leading-relaxed text-muted-foreground">
                                {clip.editabilityReason || t('motion.scriptBoundDesc')}
                              </p>
                              <Button
                                variant="primary"
                                size="xs"
                                className="w-full"
                                onClick={() => {
                                  setOpenScriptClipId(null);
                                  void onSendTimingNoteToAgent(
                                    clip,
                                    `Please adjust the script-driven timing for "${clip.label}" (${clip.hfId}) starting around ${clip.startSec.toFixed(2)}s.`,
                                  );
                                }}
                              >
                                <Icon icon="lucide:sparkles" className="h-3.5 w-3.5" />
                                {t('motion.askAgentTiming')}
                              </Button>
                            </PopoverContent>
                          </Popover>
                        ) : null}
                      </div>

                      {/* Right Trim Handle */}
                      {ui.canDragTiming ? (
                        <span
                          onPointerDown={(e) => handleClipPointerDown(e, clip, 'trim-end')}
                          className="absolute top-0 right-0 bottom-0 w-1.5 cursor-ew-resize bg-foreground/10 opacity-0 transition-opacity group-hover:opacity-100"
                        />
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        ))}

        {/* Dedicated Caption Rail */}
        <MotionCaptionRail
          segments={captionSegments}
          durationSec={safeDuration}
          fps={fps}
          currentTimeSec={currentTimeSec}
          locked={artifactLocked}
          busy={busy}
          onSeek={onSeek}
          onImportCaptionsFile={onImportCaptionsFile}
          onUpdateSegmentText={onUpdateCaptionSegment}
        />
      </div>

      {/* Level B Shared Tween Honest Split Prompt (FloatingDismissLayer) */}
      {splitPrompt ? (
        <FloatingDismissLayer
          onDismiss={() => setSplitPrompt(null)}
          style={{
            left: Math.min(
              typeof window !== 'undefined' ? window.innerWidth - 360 : 320,
              Math.max(16, splitPrompt.anchorX - 160),
            ),
            top: Math.max(64, splitPrompt.anchorY - 170),
          }}
          className="fixed w-84 rounded-xl border border-border-strong bg-surface p-3.5 text-foreground shadow-[var(--ae-shadow-pop)]"
        >
          <div className="flex items-start gap-2">
            <Icon
              icon="heroicons:exclamation-triangle"
              className="mt-0.5 h-4 w-4 shrink-0 text-amber-600"
            />
            <div className="min-w-0 flex-1">
              <div className="text-[12.5px] font-semibold text-foreground">
                {t('motion.splitPromptTitle')}
              </div>
              <p className="mt-1 text-[11.5px] leading-relaxed text-muted-foreground">
                {t('motion.splitPromptDesc', {
                  label: splitPrompt.clip.label,
                  tweens: splitPrompt.animationsLeftBehind.join(', '),
                })}
              </p>
            </div>
          </div>
          <div className="mt-3 flex flex-col gap-1.5">
            <Button
              variant="primary"
              size="xs"
              disabled={busy}
              onClick={() => {
                const pending = splitPrompt;
                setSplitPrompt(null);
                void onApplyTimingPatch(
                  pending.splitPatch,
                  undefined,
                  `Split & retime ${pending.clip.label}`,
                );
              }}
            >
              <Icon icon="lucide:sparkles" className="h-3.5 w-3.5" />
              {t('motion.splitAndMove')}
            </Button>
            <Button
              variant="default"
              size="xs"
              disabled={busy}
              onClick={() => {
                const pending = splitPrompt;
                setSplitPrompt(null);
                void onSendTimingNoteToAgent(pending.clip, pending.agentNoteDraft);
              }}
            >
              <Icon icon="lucide:message-circle-more" className="h-3.5 w-3.5" />
              {t('motion.sendTimingNote')}
            </Button>
          </div>
        </FloatingDismissLayer>
      ) : null}
    </div>
  );
};
