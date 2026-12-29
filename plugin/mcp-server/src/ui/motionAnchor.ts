import type {
  AiHostId,
  CommentAnchor,
  CommentItem,
  MotionAnchorResolutionStatus,
  MotionCommentTarget,
  ResolvedMotionCommentAnchor,
} from '@antielement/shared';

export type HostSlashCommandName = 'design-comments' | 'design-system' | 'motion-video';

export interface CommentWithMotionResolution extends CommentItem {
  resolvedMotionAnchor?: ResolvedMotionCommentAnchor;
}

export function getHostCommandToken(
  clientHost: AiHostId | string | undefined,
  command: HostSlashCommandName,
): string {
  const prefix = clientHost === 'codex' ? '$' : '/';
  return `${prefix}${command}`;
}

export function formatMotionTimecode(timeSec: number): string {
  const clamped = Number.isFinite(timeSec) ? Math.max(0, timeSec) : 0;
  const totalTenths = Math.round(clamped * 10);
  const minutes = Math.floor(totalTenths / 600);
  const remTenths = totalTenths % 600;
  const seconds = Math.floor(remTenths / 10);
  const tenths = remTenths % 10;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${tenths}`;
}

export interface NormalizedMotionAnchorInfo {
  status: MotionAnchorResolutionStatus;
  effectiveGlobalTimeSec: number;
  effectiveGlobalEndTimeSec?: number;
  createdGlobalTimeSec: number;
  drifted: boolean;
  driftDeltaSec: number;
  compositionId: string;
  compositionSrc?: string;
  clipId?: string;
  hfId?: string;
  localOffsetSec: number;
  targetLabelSnapshot?: string;
}

export function normalizeMotionAnchorInfo(
  target: MotionCommentTarget,
  resolution?: Partial<ResolvedMotionCommentAnchor> | null,
): NormalizedMotionAnchorInfo {
  const status: MotionAnchorResolutionStatus = resolution?.status ?? 'resolved-live';
  const createdGlobalTimeSec = Number.isFinite(target.createdGlobalTimeSec)
    ? target.createdGlobalTimeSec
    : 0;
  const effectiveGlobalTimeSec =
    typeof resolution?.effectiveGlobalTimeSec === 'number' &&
    Number.isFinite(resolution.effectiveGlobalTimeSec)
      ? resolution.effectiveGlobalTimeSec
      : createdGlobalTimeSec;
  const effectiveGlobalEndTimeSec =
    typeof resolution?.effectiveGlobalEndTimeSec === 'number' &&
    Number.isFinite(resolution.effectiveGlobalEndTimeSec)
      ? resolution.effectiveGlobalEndTimeSec
      : target.createdGlobalEndTimeSec;
  const driftDeltaSec = effectiveGlobalTimeSec - createdGlobalTimeSec;
  const drifted = Math.abs(driftDeltaSec) > 1e-4;
  const targetLabelSnapshot =
    target.targetLabelSnapshot ??
    (typeof resolution?.resolvedLabel === 'string' && resolution.resolvedLabel.trim().length > 0
      ? resolution.resolvedLabel
      : undefined);

  return {
    status,
    effectiveGlobalTimeSec,
    ...(effectiveGlobalEndTimeSec !== undefined ? { effectiveGlobalEndTimeSec } : {}),
    createdGlobalTimeSec,
    drifted,
    driftDeltaSec,
    compositionId: target.compositionId,
    ...(target.compositionSrc ? { compositionSrc: target.compositionSrc } : {}),
    ...(target.clipId ? { clipId: target.clipId } : {}),
    ...(target.hfId ? { hfId: target.hfId } : {}),
    localOffsetSec: Number.isFinite(target.localOffsetSec) ? target.localOffsetSec : 0,
    ...(targetLabelSnapshot ? { targetLabelSnapshot } : {}),
  };
}

function formatSignedDriftSec(deltaSec: number): string {
  const sign = deltaSec > 0 ? '+' : '';
  const roundedTenths = Math.round(deltaSec * 10) / 10;
  if (Math.abs(deltaSec - roundedTenths) < 1e-3) {
    return `${sign}${deltaSec.toFixed(1)}s`;
  }
  return `${sign}${deltaSec.toFixed(2)}s`;
}

export function formatMotionSpatiotemporalAnchor(
  target: MotionCommentTarget,
  resolution?: Partial<ResolvedMotionCommentAnchor> | null,
): string {
  const info = normalizeMotionAnchorInfo(target, resolution);
  const parts: string[] = [`[${formatMotionTimecode(info.effectiveGlobalTimeSec)}]`];

  if (info.drifted) {
    parts.push(
      `(drifted ${formatSignedDriftSec(info.driftDeltaSec)} from ${formatMotionTimecode(info.createdGlobalTimeSec)})`,
    );
  }
  if (
    info.effectiveGlobalEndTimeSec !== undefined &&
    info.effectiveGlobalEndTimeSec > info.effectiveGlobalTimeSec + 1e-4
  ) {
    parts.push(`end="${formatMotionTimecode(info.effectiveGlobalEndTimeSec)}"`);
  }

  parts.push(`[${info.status}]`);
  parts.push(`compositionId="${info.compositionId}"`);
  if (info.compositionSrc) {
    parts.push(`compositionSrc="${info.compositionSrc}"`);
  }
  if (info.hfId) {
    parts.push(`hfId="${info.hfId}"`);
  } else if (info.clipId) {
    parts.push(`clipId="${info.clipId}"`);
  }
  parts.push(`localOffset=${Number(info.localOffsetSec.toFixed(2))}s`);
  if (info.targetLabelSnapshot) {
    parts.push(`target="${info.targetLabelSnapshot}"`);
  }

  return parts.join(' ');
}

export function isMotionCommentAnchor(anchor?: CommentAnchor | null): anchor is CommentAnchor & {
  motion: MotionCommentTarget;
} {
  return Boolean(anchor && anchor.motion && typeof anchor.motion.compositionId === 'string');
}

export function formatMotionCommentLine(
  comment: CommentWithMotionResolution,
  explicitResolution?: Partial<ResolvedMotionCommentAnchor> | null,
): string | null {
  const resolution = explicitResolution ?? comment.resolvedMotionAnchor;
  const target = comment.anchor?.motion ?? resolution?.target;
  if (!target) {
    return null;
  }
  return `- ${formatMotionSpatiotemporalAnchor(target, resolution)}: ${comment.body}`;
}
