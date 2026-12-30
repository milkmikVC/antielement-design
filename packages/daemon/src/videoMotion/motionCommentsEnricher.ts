import fsSync from 'node:fs';
import {
  getArtifactDir,
  type CommentItem,
  type MotionCompositionOutline,
  type ResolvedMotionCommentAnchor,
} from '@antielement/shared';
import path from 'node:path';
import { readManifestOrThrow } from '../store/shared.js';
import { parseMotionProjectOutline } from './outlineParser.js';
import {
  createDefaultMotionVibitMeta,
  readMotionLocksForArtifact,
  readMotionVibitMeta,
} from './storageAndLocks.js';

export type EnrichedMotionCommentItem = CommentItem & {
  resolvedMotionAnchor?: ResolvedMotionCommentAnchor;
};

export async function enrichCommentsWithMotionAnchors(params: {
  projectId: string;
  artifactId: string;
  comments: CommentItem[];
  homeDir?: string;
  resolveAnchorFn: (
    commentId: string,
    target: NonNullable<CommentItem['anchor']['motion']>,
    compositions: readonly MotionCompositionOutline[],
    rootSceneStartsSec?: ReadonlyMap<string, number>,
  ) => ResolvedMotionCommentAnchor;
}): Promise<{
  comments: EnrichedMotionCommentItem[];
  resolvedComments?: ResolvedMotionCommentAnchor[];
}> {
  const manifest = await readManifestOrThrow(params.projectId, params.homeDir).catch(() => null);
  const meta = manifest?.artifacts.find((a) => a.id === params.artifactId);
  if (!manifest || !meta || meta.kind !== 'motion' || meta.archived) {
    return { comments: params.comments };
  }
  const artifactDir = getArtifactDir(params.projectId, params.artifactId, params.homeDir);
  if (!fsSync.existsSync(path.join(artifactDir, 'index.html'))) {
    return { comments: params.comments, resolvedComments: [] };
  }
  const motionMeta = (await readMotionVibitMeta(artifactDir)) ?? createDefaultMotionVibitMeta();
  const { motionLocks } = await readMotionLocksForArtifact(
    params.projectId,
    params.artifactId,
    manifest,
    meta,
    params.homeDir,
  );
  const parsedOutline = await parseMotionProjectOutline({
    artifactDir,
    motionMeta,
    motionLocks,
  });
  const activeComps = parsedOutline.outline.filter(
    (c) => c.isRoot || parsedOutline.activeCompositionIds.has(c.compositionId),
  );
  const resolvedComments: ResolvedMotionCommentAnchor[] = [];
  const enriched: EnrichedMotionCommentItem[] = params.comments.map((item) => {
    if (!item.anchor.motion) {
      return item;
    }
    const resolved = params.resolveAnchorFn(
      item.id,
      item.anchor.motion,
      activeComps,
      parsedOutline.rootSceneStartsSec,
    );
    resolvedComments.push(resolved);
    return {
      ...item,
      resolvedMotionAnchor: resolved,
    };
  });
  return { comments: enriched, resolvedComments };
}
