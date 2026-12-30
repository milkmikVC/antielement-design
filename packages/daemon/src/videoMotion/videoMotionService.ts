export {
  buildMotionSummary,
  enrichCommentsWithMotionAnchors,
  ensureMotionArtifactStarterIfEmpty,
  ensureStarterInitializedUnderLock,
  getMotionArtifactState,
  inspectMotionArtifact,
  updateMotionArtifactLocks,
  type EnrichedMotionCommentItem,
  type MotionArtifactStateResponse,
} from './motionReadAndStarter.js';
export {
  patchMotionArtifact,
  upsertMotionArtifact,
  type PatchMotionArtifactInput,
  type UpsertMotionArtifactInput,
} from './motionWriteOps.js';
export { executeMotionMediaOperation } from './motionMediaController.js';
