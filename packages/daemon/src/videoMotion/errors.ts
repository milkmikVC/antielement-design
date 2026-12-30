import type { MotionToolchainStatus } from '@antielement/shared';
import { StoreError } from '../store/shared.js';

export interface MotionUserPatchSummary {
  revision: number;
  at: string;
  author: 'user' | 'agent';
  op: string;
  summary: string;
}

/**
 * Rich HTTP/domain error for Motion routes preserving structured error codes and payload details
 * (such as `409 VERSION_CONFLICT` with `currentRevision` & `recentUserPatches`,
 * `409 SHARED_TWEEN_SPLIT_REQUIRED` with `animationsLeftBehind`, `428 RUNTIME_NOT_INSTALLED`
 * with `toolchainStatus`, `409 RENDER_IN_PROGRESS`, and `423` lock details).
 */
export class MotionServiceError extends StoreError {
  readonly httpStatusCode: number;
  readonly details?: Record<string, unknown>;

  constructor(
    statusCode: number,
    message: string,
    code?: string,
    details?: Record<string, unknown>,
  ) {
    const baseStatus: 400 | 404 | 409 | 423 =
      statusCode === 404 || statusCode === 409 || statusCode === 423 ? statusCode : 400;
    super(baseStatus, message, code);
    this.name = 'MotionServiceError';
    this.httpStatusCode = statusCode;
    (this as unknown as { statusCode: number }).statusCode = statusCode;
    this.details = details;
  }
}

export function createRevisionRequiredError(params: {
  artifactId: string;
  currentRevision: number;
  recentUserPatches: MotionUserPatchSummary[];
}): MotionServiceError {
  return new MotionServiceError(
    409,
    `Motion artifact "${params.artifactId}" already exists at revision ${params.currentRevision}. Agent updates must include expectedRevision (call get_motion_artifact first to read currentRevision and preserve user edits).`,
    'REVISION_REQUIRED',
    {
      currentRevision: params.currentRevision,
      recentUserPatches: params.recentUserPatches,
    },
  );
}

export function createVersionConflictError(params: {
  artifactId: string;
  expectedRevision: number;
  currentRevision: number;
  recentUserPatches: MotionUserPatchSummary[];
}): MotionServiceError {
  return new MotionServiceError(
    409,
    `Motion artifact "${params.artifactId}" revision conflict: expected revision ${params.expectedRevision}, current revision is ${params.currentRevision}.`,
    'VERSION_CONFLICT',
    {
      expectedRevision: params.expectedRevision,
      currentRevision: params.currentRevision,
      recentUserPatches: params.recentUserPatches,
    },
  );
}

export function createSharedTweenSplitRequiredError(params: {
  compositionId: string;
  hfId: string;
  animationsLeftBehind: string[];
}): MotionServiceError {
  return new MotionServiceError(
    409,
    `Element "${params.hfId}" in "${params.compositionId}" shares a multi-selector GSAP tween (${params.animationsLeftBehind.join(', ')}). Pass splitSharedTween: true or run split-animations first to avoid HTML/script timing desync.`,
    'SHARED_TWEEN_SPLIT_REQUIRED',
    {
      compositionId: params.compositionId,
      hfId: params.hfId,
      animationsLeftBehind: params.animationsLeftBehind,
    },
  );
}

export function createScriptBoundTimingError(params: {
  compositionId: string;
  hfId: string;
  reason?: string;
  animationsLeftBehind?: string[];
}): MotionServiceError {
  return new MotionServiceError(
    409,
    params.reason ||
      `Element "${params.hfId}" in "${params.compositionId}" is bound to imperative/dynamic script timing (Level C) and cannot be retimed directly.`,
    'SCRIPT_BOUND_TIMING',
    {
      compositionId: params.compositionId,
      hfId: params.hfId,
      ...(params.animationsLeftBehind ? { animationsLeftBehind: params.animationsLeftBehind } : {}),
    },
  );
}

export function createRuntimeNotInstalledError(
  toolchainStatus: MotionToolchainStatus,
): MotionServiceError {
  return new MotionServiceError(
    428,
    'Motion render runtime not installed',
    'RUNTIME_NOT_INSTALLED',
    { toolchainStatus },
  );
}

export function createRenderInProgressError(artifactId: string, action: string): MotionServiceError {
  return new MotionServiceError(
    409,
    `Cannot ${action} Motion artifact "${artifactId}" while a render job is active. Cancel or wait for the active render first.`,
    'RENDER_IN_PROGRESS',
  );
}

export function createMotionLockedError(
  scope: 'artifact' | 'composition' | 'element' | 'track',
  target: string,
): MotionServiceError {
  const codeMap = {
    artifact: 'ARTIFACT_LOCKED',
    composition: 'COMPOSITION_LOCKED',
    element: 'ELEMENT_LOCKED',
    track: 'TRACK_LOCKED',
  } as const;
  return new MotionServiceError(
    423,
    `Motion ${scope} "${target}" is locked. Unlock it in vibit before editing.`,
    codeMap[scope],
    { lockedScope: scope, lockedTarget: target },
  );
}
