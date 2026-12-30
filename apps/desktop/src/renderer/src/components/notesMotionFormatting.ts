import type {
  CommentItem,
  MotionAnchorResolutionStatus,
  MotionCommentTarget,
  ResolvedMotionCommentAnchor,
} from '@antielement/shared';

export interface CommentItemWithMotionResolution extends CommentItem {
  resolvedMotionAnchor?: ResolvedMotionCommentAnchor;
}

export interface MotionNoteDisplayDescriptor {
  status: MotionAnchorResolutionStatus;
  timecodeLabel: string;
  createdTimecodeLabel: string;
  driftDeltaSec: number;
  hasDrifted: boolean;
  driftLabel: string | null;
  compositionId: string;
  compositionSrc?: string;
  hfId?: string;
  clipId?: string;
  localOffsetSec: number;
  targetLabelSnapshot?: string;
  badgeTargetText: string;
}

export function formatNotesMotionTimecode(timeSec: number): string {
  const clamped = Number.isFinite(timeSec) ? Math.max(0, timeSec) : 0;
  const totalTenths = Math.round(clamped * 10);
  const minutes = Math.floor(totalTenths / 600);
  const remTenths = totalTenths % 600;
  const seconds = Math.floor(remTenths / 10);
  const tenths = remTenths % 10;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${tenths}`;
}

function formatSignedDrift(deltaSec: number): string {
  const sign = deltaSec > 0 ? '+' : '';
  const roundedTenths = Math.round(deltaSec * 10) / 10;
  if (Math.abs(deltaSec - roundedTenths) < 1e-3) {
    return `${sign}${deltaSec.toFixed(1)}s`;
  }
  return `${sign}${deltaSec.toFixed(2)}s`;
}

export function extractMotionNoteDisplay(
  rawComment: CommentItem,
): MotionNoteDisplayDescriptor | null {
  const comment = rawComment as CommentItemWithMotionResolution;
  const resolution = comment.resolvedMotionAnchor;
  const target: MotionCommentTarget | undefined =
    comment.anchor.motion ?? resolution?.target;
  if (!target) {
    return null;
  }

  const status: MotionAnchorResolutionStatus = resolution?.status ?? 'resolved-live';
  const createdSec = Number.isFinite(target.createdGlobalTimeSec)
    ? target.createdGlobalTimeSec
    : 0;
  const effectiveSec =
    typeof resolution?.effectiveGlobalTimeSec === 'number' &&
    Number.isFinite(resolution.effectiveGlobalTimeSec)
      ? resolution.effectiveGlobalTimeSec
      : createdSec;
  const effectiveEndSec =
    typeof resolution?.effectiveGlobalEndTimeSec === 'number' &&
    Number.isFinite(resolution.effectiveGlobalEndTimeSec)
      ? resolution.effectiveGlobalEndTimeSec
      : target.createdGlobalEndTimeSec;

  const startTc = formatNotesMotionTimecode(effectiveSec);
  const timecodeLabel =
    effectiveEndSec !== undefined && effectiveEndSec > effectiveSec + 1e-4
      ? `[${startTc}–${formatNotesMotionTimecode(effectiveEndSec)}]`
      : `[${startTc}]`;
  const createdTimecodeLabel = formatNotesMotionTimecode(createdSec);

  const driftDeltaSec = effectiveSec - createdSec;
  const hasDrifted = Math.abs(driftDeltaSec) > 1e-4;
  const driftLabel = hasDrifted
    ? `${formatSignedDrift(driftDeltaSec)} from ${createdTimecodeLabel}`
    : null;

  const targetLabelSnapshot =
    target.targetLabelSnapshot ||
    (typeof resolution?.resolvedLabel === 'string' && resolution.resolvedLabel.trim()
      ? resolution.resolvedLabel.trim()
      : undefined);

  const targetRef = target.hfId
    ? `#${target.hfId}`
    : target.clipId
      ? target.clipId
      : targetLabelSnapshot ?? 'frame';

  return {
    status,
    timecodeLabel,
    createdTimecodeLabel,
    driftDeltaSec,
    hasDrifted,
    driftLabel,
    compositionId: target.compositionId,
    ...(target.compositionSrc ? { compositionSrc: target.compositionSrc } : {}),
    ...(target.hfId ? { hfId: target.hfId } : {}),
    ...(target.clipId ? { clipId: target.clipId } : {}),
    localOffsetSec: Number.isFinite(target.localOffsetSec) ? target.localOffsetSec : 0,
    ...(targetLabelSnapshot ? { targetLabelSnapshot } : {}),
    badgeTargetText: `${target.compositionId} · ${targetRef}`,
  };
}

export function formatMotionAnchorForAiPrompt(rawComment: CommentItem): string | null {
  const info = extractMotionNoteDisplay(rawComment);
  if (!info) {
    return null;
  }
  const parts: string[] = [
    'anchorKind="motion"',
    info.timecodeLabel,
  ];
  if (info.driftLabel) {
    parts.push(`(drifted ${info.driftLabel})`);
  }
  parts.push(`[${info.status}]`);
  parts.push(`compositionId=${JSON.stringify(info.compositionId)}`);
  if (info.compositionSrc) {
    parts.push(`compositionSrc=${JSON.stringify(info.compositionSrc)}`);
  }
  if (info.hfId) {
    parts.push(`hfId=${JSON.stringify(info.hfId)}`);
  } else if (info.clipId) {
    parts.push(`clipId=${JSON.stringify(info.clipId)}`);
  }
  parts.push(`localOffset=${Number(info.localOffsetSec.toFixed(2))}s`);
  if (info.targetLabelSnapshot) {
    parts.push(`target=${JSON.stringify(info.targetLabelSnapshot)}`);
  }
  return parts.join(' ');
}
