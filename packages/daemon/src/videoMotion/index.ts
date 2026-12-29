import {
  getVideoMotionArtifactApiPrefix,
  VIDEO_MOTION_GLOBAL_API_PREFIX,
  type MotionCommentTarget,
  type MotionCompositionOutline,
  type ResolvedMotionCommentAnchor,
} from '@antielement/shared';

export { VIDEO_MOTION_GLOBAL_API_PREFIX, getVideoMotionArtifactApiPrefix };

export const VIDEO_MOTION_RUNTIME_SCRIPT_ROUTE =
  `${VIDEO_MOTION_GLOBAL_API_PREFIX}/runtime/hyperframe.runtime.iife.js` as const;

/**
 * Resolves a spatiotemporal Motion comment anchor against the current composition outline
 * into one of the three canonical states (`resolved-live`, `element-missing`, `scene-orphaned`)
 * defined in Plan Section 4.4.
 */
export function resolveMotionCommentAnchor(
  commentId: string,
  target: MotionCommentTarget,
  compositions: readonly MotionCompositionOutline[],
  rootSceneStartsSec?: ReadonlyMap<string, number>,
): ResolvedMotionCommentAnchor {
  const composition = compositions.find(
    (c) =>
      c.compositionId === target.compositionId ||
      (target.compositionSrc && c.filePath === target.compositionSrc),
  );

  const durationDelta =
    target.createdGlobalEndTimeSec !== undefined
      ? Math.max(0, target.createdGlobalEndTimeSec - target.createdGlobalTimeSec)
      : undefined;

  if (!composition) {
    return {
      commentId,
      status: 'scene-orphaned',
      target,
      effectiveGlobalTimeSec: target.createdGlobalTimeSec,
      ...(durationDelta !== undefined
        ? { effectiveGlobalEndTimeSec: target.createdGlobalTimeSec + durationDelta }
        : {}),
      resolvedLabel: target.targetLabelSnapshot || target.compositionId,
    };
  }

  const sceneBaseSec = rootSceneStartsSec?.get(composition.compositionId) ?? 0;
  const matchedClip = target.hfId
    ? composition.clips.find((clip) => clip.hfId === target.hfId || clip.clipId === target.clipId)
    : target.clipId
      ? composition.clips.find((clip) => clip.clipId === target.clipId)
      : null;

  if (target.hfId && !matchedClip) {
    const effectiveTime = Number((sceneBaseSec + target.localOffsetSec).toFixed(3));
    return {
      commentId,
      status: 'element-missing',
      target,
      effectiveGlobalTimeSec: effectiveTime,
      ...(durationDelta !== undefined
        ? { effectiveGlobalEndTimeSec: Number((effectiveTime + durationDelta).toFixed(3)) }
        : {}),
      currentClipStartSec: sceneBaseSec,
      resolvedLabel: target.targetLabelSnapshot || target.hfId,
    };
  }

  const clipStartSec = sceneBaseSec + (matchedClip ? matchedClip.startSec : 0);
  const effectiveTime = Number((clipStartSec + target.localOffsetSec).toFixed(3));
  return {
    commentId,
    status: 'resolved-live',
    target,
    effectiveGlobalTimeSec: effectiveTime,
    ...(durationDelta !== undefined
      ? { effectiveGlobalEndTimeSec: Number((effectiveTime + durationDelta).toFixed(3)) }
      : {}),
    currentClipStartSec: clipStartSec,
    resolvedLabel: matchedClip?.label || target.targetLabelSnapshot || composition.compositionId,
  };
}
