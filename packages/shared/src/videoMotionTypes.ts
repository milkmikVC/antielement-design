export const VIDEO_MOTION_GLOBAL_API_PREFIX = '/api/video-motion' as const;

export function getVideoMotionArtifactApiPrefix(projectId: string, artifactId: string): string {
  return `/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}/video-motion`;
}

export interface MotionArtifactSummary {
  kind: 'motion';
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  sceneCount: number;
  trackCount?: number;
  revision: number;
  aspectPreset?: string;
  hasAudio?: boolean;
  hasCaptions?: boolean;
  latestRenderPath?: string;
  releaseCount?: number;
}

/**
 * Three-tier editability classification (Plan Section 4.2):
 * - `'direct'` (Level A): atomic HTML `data-*` + standalone GSAP/WAAPI tween sync with zero `animationsLeftBehind`;
 * - `'splittable'` (Level B): multi-selector shared tween that SDK `splitAnimations` can split before retiming;
 * - `'script-bound'` (Level C): dynamic/loop/imperative script timing where timeline drag handles are disabled in favor of Agent notes.
 */
export type MotionEditabilityLevel = 'direct' | 'splittable' | 'script-bound';

export interface MotionClipOutline {
  clipId: string;
  hfId: string;
  compositionId: string;
  label: string;
  tagName?: string;
  trackIndex: number;
  startSec: number;
  durationSec: number;
  endSec: number;
  mediaSrc?: string;
  subCompositionSrc?: string;
  textContent?: string;
  locked?: boolean;
  editability: MotionEditabilityLevel;
  editabilityReason?: string;
  animationsLeftBehind?: string[];
}

export interface MotionCompositionOutline {
  compositionId: string;
  filePath: string;
  isRoot: boolean;
  title?: string;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  locked?: boolean;
  trackCount: number;
  clips: MotionClipOutline[];
}

export type MotionPatchOp =
  | {
      op: 'set-text';
      compositionId: string;
      hfId: string;
      text: string;
    }
  | {
      op: 'set-timing';
      compositionId: string;
      hfId: string;
      startSec?: number;
      durationSec?: number;
      trackIndex?: number;
      splitSharedTween?: boolean;
    }
  | {
      op: 'split-animations';
      compositionId: string;
      hfId: string;
    }
  | {
      op: 'replace-media';
      compositionId: string;
      hfId: string;
      mediaSrc: string;
      trimStartSec?: number;
      durationSec?: number;
    }
  | {
      op: 'set-audio';
      compositionId: string;
      hfId: string;
      volume?: number;
      muted?: boolean;
      fadeInSec?: number;
      fadeOutSec?: number;
    }
  | {
      op: 'set-style';
      compositionId: string;
      hfId: string;
      styles: Record<string, string | null>;
    }
  | {
      op: 'replace-composition-file';
      filePath: string;
      html: string;
    };

export type MotionAnchorResolutionStatus =
  | 'resolved-live'
  | 'element-missing'
  | 'scene-orphaned';

export interface MotionCommentTarget {
  compositionId: string;
  compositionSrc?: string;
  clipId?: string;
  hfId?: string;
  trackIndex?: number;
  createdGlobalTimeSec: number;
  createdGlobalEndTimeSec?: number;
  localOffsetSec: number;
  targetLabelSnapshot?: string;
}

export interface ResolvedMotionCommentAnchor {
  commentId: string;
  status: MotionAnchorResolutionStatus;
  target: MotionCommentTarget;
  effectiveGlobalTimeSec: number;
  effectiveGlobalEndTimeSec?: number;
  currentClipStartSec?: number;
  resolvedLabel: string;
}

export interface MotionLocks {
  artifact?: boolean;
  /** Locked sub-composition IDs or relative file paths (e.g. `scene-01-intro` or `compositions/scene-01.html`). */
  compositions: string[];
  /** Locked element keys (`compositionId:hfId` or `hfId`). */
  elements: string[];
  /** Locked timeline track indices. */
  tracks: number[];
}

export type MotionRenderFormat =
  | 'mp4'
  | 'webm-alpha'
  | 'mov-prores4444'
  | 'gif'
  | 'png-sequence';

export type MotionRenderQuality = 'draft' | 'standard' | 'high';

export type MotionRenderJobStatus =
  | 'queued'
  | 'preparing-snapshot'
  | 'rendering'
  | 'muxing'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface MotionRenderJob {
  jobId: string;
  projectId: string;
  artifactId: string;
  revision: number;
  compositionId?: string;
  format: MotionRenderFormat;
  quality: MotionRenderQuality;
  fps: number;
  width: number;
  height: number;
  audioCodec?: 'aac' | 'pcm_s24le' | 'none';
  pinReleaseOnComplete?: boolean;
  releaseLabel?: string;
  status: MotionRenderJobStatus;
  progressRatio: number;
  renderedFrames?: number;
  totalFrames?: number;
  outputRelPath?: string;
  outputBytes?: number;
  releaseId?: string;
  error?: string;
  createdAt: string;
  startedAt?: string;
  updatedAt: string;
  completedAt?: string;
}

export interface MotionReleaseSnapshot {
  releaseId: string;
  label: string;
  note?: string;
  revision: number;
  sourceRenderJobId?: string;
  renderFilePath?: string;
  format?: MotionRenderFormat;
  brandSnapshotDigest?: string;
  createdAt: string;
  sizeBytes?: number;
}

export type MotionToolchainInstallState =
  | 'not-installed'
  | 'downloading'
  | 'verifying'
  | 'ready'
  | 'error';

export interface MotionToolchainComponentInfo {
  installed: boolean;
  executablePath?: string;
  version?: string;
  sha256?: string;
  sizeBytes?: number;
  licenseFile?: string;
}

export interface MotionToolchainStatus {
  tierAReady: boolean;
  tierBReady: boolean;
  state: MotionToolchainInstallState;
  toolchainsDir: string;
  motionEngineDir?: string;
  companionFilesVerified?: boolean;
  ffmpeg: MotionToolchainComponentInfo;
  ffprobe: MotionToolchainComponentInfo;
  headlessBrowser: MotionToolchainComponentInfo;
  hardwareAcceleration?: string[];
  downloadProgressRatio?: number;
  error?: string;
  checkedAt: string;
}

export interface MotionBrandAssetDigest {
  syncedAt: string;
  digest: string;
  designSystemId?: string;
  refs?: Array<{
    artifactId: string;
    kind: string;
    alias: string;
    revision?: number;
  }>;
}

export interface MotionVibitMeta {
  schemaVersion: 1;
  revision: number;
  rootCompositionId: string;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  aspectPreset?: string;
  brandSnapshot?: MotionBrandAssetDigest;
  renders: MotionRenderJob[];
  releases: MotionReleaseSnapshot[];
  createdAt: string;
  updatedAt: string;
}

export interface MotionLintIssue {
  code: string;
  severity: 'error' | 'warning' | 'info';
  message: string;
  filePath?: string;
  compositionId?: string;
  hfId?: string;
  timeSec?: number;
}

export interface MotionInspectResult {
  ok: boolean;
  revision: number;
  issues: MotionLintIssue[];
  editabilitySummary: {
    directCount: number;
    splittableCount: number;
    scriptBoundCount: number;
  };
  visualSweep?: {
    sampledTimesSec: number[];
    overflowDetections: Array<{
      timeSec: number;
      compositionId: string;
      hfId?: string;
      detail: string;
    }>;
  };
}
