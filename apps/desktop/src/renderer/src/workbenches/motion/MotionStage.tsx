import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from '@iconify/react';
import type { HyperframesPlayer } from '@hyperframes/player';
import {
  createSealedIframePreviewAdapter,
  type EditOp,
  type SealedPreviewAdapter,
} from '@hyperframes/sdk';
import type { MotionClipOutline } from '@antielement/shared';
import { useI18n } from '../../i18n';
import {
  MotionStageTransportBar,
  type InlineStageEditorState,
  type StageNoteComposerState,
} from './MotionStageTransportBar';
import { clampMotionTime, formatMotionTimecode, stepFrameTime } from './motionModelHelpers';
import type { MotionAspectPresetOption } from './motionTypes';

let hyperframesPlayerImportPromise: Promise<void> | null = null;

async function ensureHyperframesPlayerRegistered(): Promise<void> {
  if (typeof window === 'undefined' || typeof customElements === 'undefined') return;
  if (customElements.get('hyperframes-player')) return;
  if (!hyperframesPlayerImportPromise) {
    hyperframesPlayerImportPromise = import('@hyperframes/player').then(() => undefined);
  }
  await hyperframesPlayerImportPromise;
}

function waitForPlayerReadyAndPainted(player: HyperframesPlayer, timeoutMs = 8000): Promise<void> {
  return new Promise((resolve) => {
    let readySeen = Boolean(player.ready);
    let paintedSeen = Boolean(player.painted);
    if (readySeen && paintedSeen) {
      resolve();
      return;
    }
    const finish = () => {
      clearTimeout(timer);
      player.removeEventListener('ready', onReady);
      player.removeEventListener('painted', onPainted);
      resolve();
    };
    const onReady = () => {
      readySeen = true;
      if (readySeen && paintedSeen) finish();
    };
    const onPainted = () => {
      paintedSeen = true;
      if (readySeen && paintedSeen) finish();
    };
    const timer = setTimeout(finish, timeoutMs);
    player.addEventListener('ready', onReady);
    player.addEventListener('painted', onPainted);
  });
}

export interface MotionStageProps {
  preparedPreviewHtml: string;
  runtimeUrl: string;
  compositionId: string;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  currentTimeSec: number;
  selectedClip: MotionClipOutline | null;
  clips: readonly MotionClipOutline[];
  locked: boolean;
  busy: boolean;
  addNoteMode: boolean;
  onToggleAddNoteMode: (next: boolean) => void;
  onTimeChange: (timeSec: number) => void;
  onPlayingChange?: (playing: boolean) => void;
  onSelectHfId: (hfId: string | null) => void;
  onCommitMoveElement: (hfId: string, dx: number, dy: number) => Promise<void>;
  onCommitInlineText: (hfId: string, nextText: string) => Promise<void>;
  onCreateStageNote: (params: {
    xRatio: number;
    yRatio: number;
    hfId?: string;
    timeSec: number;
    body: string;
  }) => Promise<void>;
  onSelectAspectPreset?: (preset: MotionAspectPresetOption) => Promise<void>;
}

export const MotionStage: React.FC<MotionStageProps> = ({
  preparedPreviewHtml,
  runtimeUrl,
  width,
  height,
  fps,
  durationSec,
  currentTimeSec,
  selectedClip,
  clips,
  locked,
  busy,
  addNoteMode,
  onToggleAddNoteMode,
  onTimeChange,
  onPlayingChange,
  onSelectHfId,
  onCommitMoveElement,
  onCommitInlineText,
  onCreateStageNote,
  onSelectAspectPreset,
}) => {
  const { t } = useI18n();
  const stageMountRef = useRef<HTMLDivElement | null>(null);
  const frameBoxRef = useRef<HTMLDivElement | null>(null);
  const playerRef = useRef<HyperframesPlayer | null>(null);
  const adapterRef = useRef<SealedPreviewAdapter | null>(null);

  const currentTimeRef = useRef(currentTimeSec);
  currentTimeRef.current = currentTimeSec;
  const selectedHfIdRef = useRef<string | null>(selectedClip?.hfId ?? null);
  selectedHfIdRef.current = selectedClip?.hfId ?? null;
  const moveCallbackRef = useRef(onCommitMoveElement);
  moveCallbackRef.current = onCommitMoveElement;

  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [checkerboard, setCheckerboard] = useState(false);
  const [showSafeArea, setShowSafeArea] = useState(height > width);

  const [dragTarget, setDragTarget] = useState<{
    hfId: string;
    startCompX: number;
    startCompY: number;
    moved: boolean;
  } | null>(null);
  const [inlineEditor, setInlineEditor] = useState<InlineStageEditorState | null>(null);
  const [noteComposer, setNoteComposer] = useState<StageNoteComposerState | null>(null);

  const safeWidth = Math.max(160, width || 1920);
  const safeHeight = Math.max(160, height || 1080);
  const safeDuration = Math.max(0.5, durationSec || 6);

  const seekTo = useCallback(
    (targetSec: number) => {
      const clamped = clampMotionTime(targetSec, safeDuration);
      try {
        playerRef.current?.seek(clamped);
      } catch {
        // Player still initializing.
      }
      onTimeChange(clamped);
    },
    [onTimeChange, safeDuration],
  );

  const togglePlayPause = useCallback(() => {
    const player = playerRef.current;
    if (!player) {
      setIsPlaying((prev) => !prev);
      return;
    }
    if (player.paused) {
      player.play();
      setIsPlaying(true);
      onPlayingChange?.(true);
    } else {
      player.pause();
      setIsPlaying(false);
      onPlayingChange?.(false);
    }
  }, [onPlayingChange]);

  useEffect(() => {
    const host = stageMountRef.current;
    if (!host || typeof window === 'undefined' || !runtimeUrl) return;
    let cancelled = false;

    void (async () => {
      await ensureHyperframesPlayerRegistered();
      if (cancelled || !stageMountRef.current) return;

      host.innerHTML = '';
      const player = document.createElement('hyperframes-player') as HyperframesPlayer;
      player.setAttribute('sandbox-origin', 'opaque');
      player.setAttribute('disable-click-to-play', '');
      player.setAttribute('disable-fullscreen', '');
      player.style.width = '100%';
      player.style.height = '100%';
      player.style.display = 'block';
      // CRITICAL: Never set `src` on <hyperframes-player> — SealedIframePreviewAdapter owns navigation!
      host.appendChild(player);

      const adapter = createSealedIframePreviewAdapter(player.iframeElement, {
        runtimeUrl,
        dispatch: (op: EditOp) => {
          if (op.type === 'moveElement') {
            const targetId = Array.isArray(op.target) ? op.target[0] : op.target;
            if (targetId && (op.x !== 0 || op.y !== 0)) {
              void moveCallbackRef.current(targetId, op.x, op.y);
            }
          }
        },
      });

      player.addEventListener('timeupdate', () => {
        if (!cancelled) onTimeChange(player.currentTime);
      });
      player.addEventListener('play', () => {
        if (!cancelled) {
          setIsPlaying(true);
          onPlayingChange?.(true);
        }
      });
      const onStop = () => {
        if (!cancelled) {
          setIsPlaying(false);
          onPlayingChange?.(false);
        }
      };
      player.addEventListener('pause', onStop);
      player.addEventListener('ended', onStop);

      playerRef.current = player;
      adapterRef.current = adapter;

      if (preparedPreviewHtml) {
        const savedTime = currentTimeRef.current;
        const settled = waitForPlayerReadyAndPainted(player);
        await adapter.load(preparedPreviewHtml).catch(() => {});
        await settled;
        if (!cancelled) {
          player.pause();
          player.seek(savedTime);
          if (selectedHfIdRef.current) adapter.select([selectedHfIdRef.current]);
        }
      }
    })();

    return () => {
      cancelled = true;
      adapterRef.current?.dispose();
      adapterRef.current = null;
      playerRef.current = null;
    };
  }, [runtimeUrl]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const player = playerRef.current;
    const adapter = adapterRef.current;
    if (!player || !adapter || !preparedPreviewHtml) return;
    let cancelled = false;

    void (async () => {
      const savedTime = Number.isFinite(player.currentTime)
        ? player.currentTime
        : currentTimeRef.current;
      const wasPlaying = !player.paused;
      const settled = waitForPlayerReadyAndPainted(player);
      await adapter.load(preparedPreviewHtml).catch(() => {});
      await settled;
      if (cancelled) return;
      player.seek(clampMotionTime(savedTime, player.duration || safeDuration));
      if (selectedHfIdRef.current) adapter.select([selectedHfIdRef.current]);
      if (wasPlaying) player.play();
      else player.pause();
    })();

    return () => {
      cancelled = true;
    };
  }, [preparedPreviewHtml, safeDuration]);

  useEffect(() => {
    const player = playerRef.current;
    if (!player || !player.paused) return;
    if (Math.abs(player.currentTime - currentTimeSec) > 0.015) {
      try {
        player.seek(currentTimeSec);
      } catch {
        // Ignore pre-ready seek.
      }
    }
  }, [currentTimeSec]);

  useEffect(() => {
    adapterRef.current?.select(selectedClip?.hfId ? [selectedClip.hfId] : []);
  }, [selectedClip?.hfId]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const active = document.activeElement as HTMLElement | null;
      if (
        active &&
        (active.tagName === 'INPUT' ||
          active.tagName === 'TEXTAREA' ||
          active.tagName === 'SELECT' ||
          active.isContentEditable)
      ) {
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        togglePlayPause();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        playerRef.current?.pause();
        seekTo(stepFrameTime(currentTimeRef.current, e.shiftKey ? -10 : -1, fps, safeDuration));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        playerRef.current?.pause();
        seekTo(stepFrameTime(currentTimeRef.current, e.shiftKey ? 10 : 1, fps, safeDuration));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [fps, safeDuration, seekTo, togglePlayPause]);

  const toCompositionPoint = (clientX: number, clientY: number) => {
    const rect = frameBoxRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) {
      return { compX: 0, compY: 0, xRatio: 0.5, yRatio: 0.5 };
    }
    const xRatio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const yRatio = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    return {
      compX: Math.round(xRatio * safeWidth),
      compY: Math.round(yRatio * safeHeight),
      xRatio,
      yRatio,
    };
  };

  const normalizePickedHfId = (rawId: string): string => {
    const slashIdx = rawId.lastIndexOf('/');
    return slashIdx >= 0 ? rawId.slice(slashIdx + 1) : rawId;
  };

  const handleStagePointerDown = async (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if (playerRef.current && !playerRef.current.paused) {
      playerRef.current.pause();
      setIsPlaying(false);
    }

    const pt = toCompositionPoint(e.clientX, e.clientY);
    const hit = await adapterRef.current?.pickAt(pt.compX, pt.compY).catch(() => null);
    const hitHfId = hit?.id ? normalizePickedHfId(hit.id) : undefined;

    if (addNoteMode) {
      if (hitHfId) onSelectHfId(hitHfId);
      setNoteComposer({
        xRatio: pt.xRatio,
        yRatio: pt.yRatio,
        ...(hitHfId ? { hfId: hitHfId } : {}),
        timeSec: currentTimeRef.current,
        body: '',
        clientX: e.clientX,
        clientY: e.clientY,
      });
      return;
    }

    if (!hitHfId) {
      onSelectHfId(null);
      return;
    }

    onSelectHfId(hitHfId);
    const matchedClip = clips.find((c) => c.hfId === hitHfId);
    if (!locked && !busy && !matchedClip?.locked && hit) {
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Ignore in synthetic tests.
      }
      setDragTarget({
        hfId: hit.id,
        startCompX: pt.compX,
        startCompY: pt.compY,
        moved: false,
      });
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[#101217]">
      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-4">
        <div
          ref={frameBoxRef}
          style={{
            aspectRatio: `${safeWidth} / ${safeHeight}`,
            ...(checkerboard
              ? {
                  backgroundImage:
                    'linear-gradient(45deg, #22262f 25%, transparent 25%), linear-gradient(-45deg, #22262f 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #22262f 75%), linear-gradient(-45deg, transparent 75%, #22262f 75%)',
                  backgroundSize: '20px 20px',
                  backgroundPosition: '0 0, 0 10px, 10px -10px, -10px 0',
                  backgroundColor: '#171a21',
                }
              : { backgroundColor: '#090b0f' }),
          }}
          className="relative max-h-full max-w-full w-full overflow-hidden rounded-xl border border-white/12 shadow-[0_20px_50px_rgba(0,0,0,0.45)]"
        >
          <div ref={stageMountRef} className="h-full w-full" data-motion-sealed-stage="1">
            {React.createElement('hyperframes-player', {
              'sandbox-origin': 'opaque',
              'disable-click-to-play': '',
              'disable-fullscreen': '',
              className: 'block h-full w-full',
            })}
          </div>

          {showSafeArea ? (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <div
                style={{ aspectRatio: '9 / 16' }}
                className="h-full max-w-full border border-dashed border-amber-400/65 bg-amber-400/[0.02]"
              />
            </div>
          ) : null}

          {!isPlaying || addNoteMode ? (
            <div
              onPointerDown={(e) => void handleStagePointerDown(e)}
              onPointerMove={(e) => {
                if (!dragTarget || locked) return;
                const pt = toCompositionPoint(e.clientX, e.clientY);
                const dx = pt.compX - dragTarget.startCompX;
                const dy = pt.compY - dragTarget.startCompY;
                if (!dragTarget.moved && Math.hypot(dx, dy) < 3) return;
                if (!dragTarget.moved) setDragTarget({ ...dragTarget, moved: true });
                adapterRef.current?.applyDraft(dragTarget.hfId, { dx, dy });
              }}
              onPointerUp={(e) => {
                if (!dragTarget) return;
                try {
                  e.currentTarget.releasePointerCapture(e.pointerId);
                } catch {
                  // Ignore.
                }
                const completed = dragTarget;
                setDragTarget(null);
                if (completed.moved) {
                  void adapterRef.current?.commitPreview().catch(() => {
                    adapterRef.current?.cancelPreview();
                  });
                }
              }}
              onDoubleClick={async (e) => {
                if (locked || busy || addNoteMode) return;
                const pt = toCompositionPoint(e.clientX, e.clientY);
                const hit = await adapterRef.current?.pickAt(pt.compX, pt.compY).catch(() => null);
                const hfId = hit?.id ? normalizePickedHfId(hit.id) : selectedClip?.hfId;
                if (!hfId) return;
                const clip = clips.find((c) => c.hfId === hfId) ?? selectedClip;
                if (clip?.locked) return;
                setInlineEditor({
                  hfId,
                  text: clip?.textContent ?? clip?.label ?? '',
                  clientX: e.clientX,
                  clientY: e.clientY,
                });
              }}
              className={`absolute inset-0 z-10 ${
                addNoteMode ? 'cursor-crosshair bg-violet-500/[0.04]' : 'cursor-default'
              }`}
            />
          ) : null}

          {addNoteMode ? (
            <div className="pointer-events-none absolute top-2.5 left-2.5 z-20 inline-flex items-center gap-1.5 rounded-full border border-violet-400/40 bg-violet-950/85 px-2.5 py-1 text-[11px] font-medium text-violet-100 backdrop-blur-xs">
              <Icon icon="lucide:pin" className="h-3 w-3" />
              <span>
                {t('motion.stageAddNoteActive', {
                  time: formatMotionTimecode(currentTimeSec, fps),
                })}
              </span>
            </div>
          ) : null}
        </div>
      </div>

      <MotionStageTransportBar
        isPlaying={isPlaying}
        currentTimeSec={currentTimeSec}
        safeDuration={safeDuration}
        fps={fps}
        safeWidth={safeWidth}
        safeHeight={safeHeight}
        playbackRate={playbackRate}
        muted={muted}
        volume={volume}
        checkerboard={checkerboard}
        showSafeArea={showSafeArea}
        addNoteMode={addNoteMode}
        locked={locked}
        busy={busy}
        inlineEditor={inlineEditor}
        noteComposer={noteComposer}
        onTogglePlayPause={togglePlayPause}
        onSeekTo={seekTo}
        onChangePlaybackRate={(rate) => {
          setPlaybackRate(rate);
          if (playerRef.current) playerRef.current.playbackRate = rate;
        }}
        onToggleMute={() => {
          const next = !muted;
          setMuted(next);
          if (playerRef.current) playerRef.current.muted = next;
        }}
        onChangeVolume={(nextVol) => {
          setVolume(nextVol);
          setMuted(nextVol === 0);
          if (playerRef.current) {
            playerRef.current.volume = nextVol;
            playerRef.current.muted = nextVol === 0;
          }
        }}
        onToggleCheckerboard={() => setCheckerboard((v) => !v)}
        onToggleSafeArea={() => setShowSafeArea((v) => !v)}
        onToggleAddNoteMode={onToggleAddNoteMode}
        onSelectAspectPreset={onSelectAspectPreset}
        onChangeInlineEditor={setInlineEditor}
        onCommitInlineText={onCommitInlineText}
        onChangeNoteComposer={setNoteComposer}
        onSubmitStageNote={(draft) => {
          setNoteComposer(null);
          onToggleAddNoteMode(false);
          void onCreateStageNote({
            xRatio: draft.xRatio,
            yRatio: draft.yRatio,
            ...(draft.hfId ? { hfId: draft.hfId } : {}),
            timeSec: draft.timeSec,
            body: draft.body.trim(),
          });
        }}
      />
    </div>
  );
};
