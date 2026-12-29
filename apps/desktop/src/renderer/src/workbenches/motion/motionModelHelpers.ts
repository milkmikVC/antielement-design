import type {
  CommentAnchor,
  CommentItem,
  MotionAnchorResolutionStatus,
  MotionClipOutline,
  MotionCommentTarget,
  MotionCompositionOutline,
  MotionLocks,
  MotionPatchOp,
  ResolvedMotionCommentAnchor,
} from '@antielement/shared';
import type {
  MotionClipEditabilityUi,
  MotionPendingSplitPrompt,
  MotionResolvedPinView,
} from './motionTypes';

export {
  buildMotionTimelineLanes,
  deriveThreeVersionRenderModel,
  parseCaptionsToStudioSegments,
  popMotionRedo,
  popMotionUndo,
  pushMotionUndoEntry,
} from './motionStudioAdapters';

export function clampMotionTime(sec: number, durationSec: number): number {
  const safeDuration = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0;
  if (!Number.isFinite(sec) || sec <= 0) return 0;
  return Math.min(safeDuration, Math.round(sec * 1000) / 1000);
}

export function stepFrameTime(
  currentTimeSec: number,
  deltaFrames: number,
  fps: number,
  durationSec: number,
): number {
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30;
  const currentFrame = Math.round(currentTimeSec * safeFps);
  const nextFrame = currentFrame + deltaFrames;
  return clampMotionTime(nextFrame / safeFps, durationSec);
}

export function formatMotionTimecode(sec: number, fps = 30): string {
  const safe = Number.isFinite(sec) && sec > 0 ? sec : 0;
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30;
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const frames = Math.floor((safe - Math.floor(safe)) * safeFps);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(frames).padStart(2, '0')}`;
}

export function formatMotionBytes(bytes?: number): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function isMotionElementLocked(
  compositionId: string,
  hfId: string,
  trackIndex: number,
  locks: MotionLocks,
  artifactLocked = false,
): boolean {
  if (artifactLocked || locks.artifact) return true;
  if (locks.compositions.includes(compositionId)) return true;
  if (locks.tracks.includes(trackIndex)) return true;
  return (
    locks.elements.includes(`${compositionId}:${hfId}`) ||
    locks.elements.includes(hfId)
  );
}

export function classifyClipEditabilityUi(
  clip: MotionClipOutline,
  locks: MotionLocks,
  artifactLocked = false,
): MotionClipEditabilityUi {
  const isLocked = Boolean(
    clip.locked ||
      isMotionElementLocked(
        clip.compositionId,
        clip.hfId,
        clip.trackIndex,
        locks,
        artifactLocked,
      ),
  );
  const leftBehind = clip.animationsLeftBehind ?? [];

  if (clip.editability === 'script-bound') {
    return {
      tier: 'script-bound',
      canDragTiming: false,
      requiresSplitPrompt: false,
      canEditText: !isLocked && typeof clip.textContent === 'string',
      isLocked,
      reason: clip.editabilityReason,
      animationsLeftBehind: leftBehind,
    };
  }

  if (clip.editability === 'splittable' || leftBehind.length > 0) {
    return {
      tier: 'splittable',
      canDragTiming: !isLocked,
      requiresSplitPrompt: true,
      canEditText: !isLocked,
      isLocked,
      reason: clip.editabilityReason,
      animationsLeftBehind: leftBehind,
    };
  }

  return {
    tier: 'direct',
    canDragTiming: !isLocked,
    requiresSplitPrompt: false,
    canEditText: !isLocked,
    isLocked,
    reason: clip.editabilityReason,
    animationsLeftBehind: [],
  };
}

export type TimingDragResolution =
  | {
      kind: 'apply-direct';
      patch: MotionPatchOp;
      inversePatch: MotionPatchOp;
    }
  | {
      kind: 'prompt-split';
      prompt: MotionPendingSplitPrompt;
    }
  | {
      kind: 'blocked';
      reason: 'locked' | 'script-bound';
      agentNoteDraft: string;
    };

export function resolveTimingEditIntent(params: {
  clip: MotionClipOutline;
  nextStartSec: number;
  nextDurationSec: number;
  locks: MotionLocks;
  artifactLocked?: boolean;
  anchorX?: number;
  anchorY?: number;
}): TimingDragResolution {
  const { clip } = params;
  const nextStartSec = Math.max(0, Math.round(params.nextStartSec * 1000) / 1000);
  const nextDurationSec = Math.max(0.1, Math.round(params.nextDurationSec * 1000) / 1000);
  const ui = classifyClipEditabilityUi(clip, params.locks, params.artifactLocked);
  const noteDraft = `Adjust timing of "${clip.label}" (${clip.hfId}) in ${clip.compositionId} from ${clip.startSec.toFixed(2)}s (${clip.durationSec.toFixed(2)}s) to ${nextStartSec.toFixed(2)}s (${nextDurationSec.toFixed(2)}s).`;

  if (ui.isLocked) {
    return { kind: 'blocked', reason: 'locked', agentNoteDraft: noteDraft };
  }
  if (ui.tier === 'script-bound') {
    return { kind: 'blocked', reason: 'script-bound', agentNoteDraft: noteDraft };
  }
  if (ui.requiresSplitPrompt) {
    return {
      kind: 'prompt-split',
      prompt: {
        clip,
        nextStartSec,
        nextDurationSec,
        animationsLeftBehind:
          ui.animationsLeftBehind.length > 0 ? ui.animationsLeftBehind : [clip.hfId],
        splitPatch: {
          op: 'set-timing',
          compositionId: clip.compositionId,
          hfId: clip.hfId,
          startSec: nextStartSec,
          durationSec: nextDurationSec,
          splitSharedTween: true,
        },
        agentNoteDraft: noteDraft,
        anchorX: params.anchorX ?? 320,
        anchorY: params.anchorY ?? 320,
      },
    };
  }

  return {
    kind: 'apply-direct',
    patch: {
      op: 'set-timing',
      compositionId: clip.compositionId,
      hfId: clip.hfId,
      startSec: nextStartSec,
      durationSec: nextDurationSec,
    },
    inversePatch: {
      op: 'set-timing',
      compositionId: clip.compositionId,
      hfId: clip.hfId,
      startSec: clip.startSec,
      durationSec: clip.durationSec,
    },
  };
}

export function resolveCompositionSceneStartSec(
  outline: readonly MotionCompositionOutline[],
  compositionId: string,
  compositionSrc?: string,
  clipId?: string,
): number {
  const targetComp = outline.find((c) => c.compositionId === compositionId);
  if (targetComp?.isRoot) return 0;
  const rootComp = outline.find((c) => c.isRoot) ?? outline[0];
  if (!rootComp || rootComp.compositionId === compositionId) return 0;

  const rootSceneClip = rootComp.clips.find(
    (cl) =>
      (clipId && cl.clipId === clipId) ||
      (compositionSrc && cl.subCompositionSrc === compositionSrc) ||
      (targetComp?.filePath && cl.subCompositionSrc === targetComp.filePath) ||
      cl.hfId === compositionId ||
      cl.clipId === compositionId,
  );
  return rootSceneClip?.startSec ?? 0;
}

/**
 * Resolves spatiotemporal motion comment pins across all 3 states
 * (`resolved-live`, `element-missing`, `scene-orphaned`), preferring Daemon's
 * `resolvedComments` and providing identical client-side fallback against `outline`
 * (`effectiveGlobalTimeSec = sceneBaseSec + (matchedClip?.startSec ?? 0) + localOffsetSec`).
 */
export function resolveMotionCommentPins(params: {
  comments: readonly CommentItem[];
  resolvedComments: readonly ResolvedMotionCommentAnchor[];
  outline: readonly MotionCompositionOutline[];
}): MotionResolvedPinView[] {
  const byId = new Map<string, ResolvedMotionCommentAnchor>();
  for (const rc of params.resolvedComments) {
    byId.set(rc.commentId, rc);
  }

  const rootComp = params.outline.find((c) => c.isRoot) ?? params.outline[0];
  const compMap = new Map(params.outline.map((c) => [c.compositionId, c]));

  const pins: MotionResolvedPinView[] = [];
  for (const comment of params.comments) {
    if (comment.anchor?.kind !== 'motion' && !comment.anchor?.motion) continue;
    const target: MotionCommentTarget = comment.anchor.motion ?? {
      compositionId: rootComp?.compositionId ?? 'root',
      createdGlobalTimeSec: 0,
      localOffsetSec: 0,
      targetLabelSnapshot: comment.anchor.label,
    };

    const daemonResolved = byId.get(comment.id);
    let resolutionStatus: MotionAnchorResolutionStatus;
    let effectiveGlobalTimeSec: number;
    let displayLabel: string;

    if (daemonResolved) {
      resolutionStatus = daemonResolved.status;
      effectiveGlobalTimeSec = daemonResolved.effectiveGlobalTimeSec;
      displayLabel =
        daemonResolved.resolvedLabel ||
        target.targetLabelSnapshot ||
        target.hfId ||
        target.compositionId;
    } else {
      const targetComp = compMap.get(target.compositionId);
      const rootSceneClip = rootComp?.clips.find(
        (cl) =>
          cl.clipId === target.clipId ||
          (target.compositionSrc && cl.subCompositionSrc === target.compositionSrc) ||
          (targetComp?.filePath && cl.subCompositionSrc === targetComp.filePath) ||
          cl.hfId === target.compositionId,
      );
      const sceneAlive =
        Boolean(targetComp) &&
        (targetComp?.isRoot || !rootComp || Boolean(rootSceneClip) || compMap.has(target.compositionId));

      if (!sceneAlive) {
        resolutionStatus = 'scene-orphaned';
        effectiveGlobalTimeSec = target.createdGlobalTimeSec;
        displayLabel = target.targetLabelSnapshot || target.compositionId;
      } else {
        const sceneStart = targetComp?.isRoot ? 0 : (rootSceneClip?.startSec ?? 0);
        const elementClip = target.hfId
          ? targetComp?.clips.find((cl) => cl.hfId === target.hfId)
          : target.clipId
            ? targetComp?.clips.find((cl) => cl.clipId === target.clipId)
            : undefined;
        const clipStartSec = sceneStart + (elementClip ? elementClip.startSec : 0);
        effectiveGlobalTimeSec = Math.round((clipStartSec + target.localOffsetSec) * 1000) / 1000;
        if (target.hfId && !elementClip) {
          resolutionStatus = 'element-missing';
          displayLabel = target.targetLabelSnapshot || target.hfId;
        } else {
          resolutionStatus = 'resolved-live';
          displayLabel =
            elementClip?.label ||
            target.targetLabelSnapshot ||
            target.hfId ||
            targetComp?.title ||
            target.compositionId;
        }
      }
    }

    const pinTimeSec =
      resolutionStatus === 'scene-orphaned'
        ? target.createdGlobalTimeSec
        : effectiveGlobalTimeSec;
    const badgeTone =
      resolutionStatus === 'resolved-live'
        ? 'live'
        : resolutionStatus === 'element-missing'
          ? 'warning'
          : 'orphan';

    pins.push({
      commentId: comment.id,
      body: comment.body,
      commentStatus: comment.status,
      resolutionStatus,
      pinTimeSec,
      createdGlobalTimeSec: target.createdGlobalTimeSec,
      effectiveGlobalTimeSec,
      driftSec: Math.round((effectiveGlobalTimeSec - target.createdGlobalTimeSec) * 1000) / 1000,
      compositionId: target.compositionId,
      ...(target.clipId ? { clipId: target.clipId } : {}),
      ...(target.hfId ? { hfId: target.hfId } : {}),
      displayLabel,
      badgeTone,
    });
  }

  return pins.sort((a, b) => a.pinTimeSec - b.pinTimeSec);
}

export function buildSpatiotemporalCommentAnchor(params: {
  xRatio: number;
  yRatio: number;
  compositionId: string;
  compositionSrc?: string;
  clip?: MotionClipOutline | null;
  hfId?: string;
  currentTimeSec: number;
  sceneStartSec?: number;
  targetLabelSnapshot?: string;
}): CommentAnchor {
  const sceneStart = params.sceneStartSec ?? 0;
  const globalTime = Math.max(0, Math.round(params.currentTimeSec * 1000) / 1000);
  const anchorBaseSec = sceneStart + (params.clip ? params.clip.startSec : 0);
  const localOffsetSec = Math.max(0, Math.round((globalTime - anchorBaseSec) * 1000) / 1000);
  const resolvedHfId = params.hfId ?? params.clip?.hfId;
  const labelSnapshot =
    params.targetLabelSnapshot ??
    params.clip?.label ??
    resolvedHfId ??
    params.compositionId;

  return {
    kind: 'motion',
    xRatio: Math.max(0, Math.min(1, params.xRatio)),
    yRatio: Math.max(0, Math.min(1, params.yRatio)),
    label: labelSnapshot,
    ...(resolvedHfId ? { itemKey: `${params.compositionId}:${resolvedHfId}` } : {}),
    motion: {
      compositionId: params.compositionId,
      ...(params.compositionSrc ? { compositionSrc: params.compositionSrc } : {}),
      ...(params.clip?.clipId ? { clipId: params.clip.clipId } : {}),
      ...(resolvedHfId ? { hfId: resolvedHfId } : {}),
      ...(params.clip ? { trackIndex: params.clip.trackIndex } : {}),
      createdGlobalTimeSec: globalTime,
      localOffsetSec,
      targetLabelSnapshot: labelSnapshot,
    },
  };
}
