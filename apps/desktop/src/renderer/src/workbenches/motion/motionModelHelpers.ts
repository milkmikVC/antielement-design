import type {
  CommentAnchor, CommentItem, MotionAnchorResolutionStatus, MotionClipOutline,
  MotionCommentTarget, MotionCompositionOutline, MotionLocks, MotionPatchOp, ResolvedMotionCommentAnchor,
} from '@antielement/shared';
import type { MotionClipEditabilityUi, MotionPendingSplitPrompt, MotionResolvedPinView } from './motionTypes';

export {
  buildMotionTimelineLanes, deriveThreeVersionRenderModel, parseCaptionsToStudioSegments,
  popMotionRedo, popMotionUndo, pushMotionUndoEntry,
} from './motionStudioAdapters';

export function clampMotionTime(sec: number, durationSec: number): number {
  const safeDuration = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0;
  if (!Number.isFinite(sec) || sec <= 0) return 0;
  return Math.min(safeDuration, Math.round(sec * 1000) / 1000);
}

export function stepFrameTime(currentTimeSec: number, deltaFrames: number, fps: number, durationSec: number): number {
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30;
  return clampMotionTime((Math.round(currentTimeSec * safeFps) + deltaFrames) / safeFps, durationSec);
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

export interface MotionSelectedTarget {
  compositionId: string;
  hfId: string;
  previewSelectId?: string;
}

export interface ResolvedMotionStageTarget {
  clip: MotionClipOutline;
  owningCompositionId: string;
  owningFilePath: string;
  sceneStartSec: number;
  previewSelectId: string;
}

export function isMotionElementLocked(
  compositionId: string,
  hfId: string,
  trackIndex: number,
  locks: MotionLocks,
  artifactLocked = false,
  compositionFilePath?: string,
): boolean {
  if (artifactLocked || locks.artifact) return true;
  if (locks.compositions.includes(compositionId)) return true;
  if (compositionFilePath && locks.compositions.includes(compositionFilePath)) return true;
  if (locks.tracks.includes(trackIndex)) return true;
  return locks.elements.includes(`${compositionId}:${hfId}`) || locks.elements.includes(hfId);
}

export function classifyClipEditabilityUi(
  clip: MotionClipOutline,
  locks: MotionLocks,
  artifactLocked = false,
  compositionFilePath?: string,
): MotionClipEditabilityUi {
  const isLocked = Boolean(
    clip.locked || isMotionElementLocked(clip.compositionId, clip.hfId, clip.trackIndex, locks, artifactLocked, compositionFilePath),
  );
  const leftBehind = clip.animationsLeftBehind ?? [];
  if (clip.editability === 'script-bound') {
    return { tier: 'script-bound', canDragTiming: false, requiresSplitPrompt: false, canEditText: !isLocked && typeof clip.textContent === 'string', isLocked, reason: clip.editabilityReason, animationsLeftBehind: leftBehind };
  }
  if (clip.editability === 'splittable' || leftBehind.length > 0) {
    return { tier: 'splittable', canDragTiming: !isLocked, requiresSplitPrompt: true, canEditText: !isLocked, isLocked, reason: clip.editabilityReason, animationsLeftBehind: leftBehind };
  }
  return { tier: 'direct', canDragTiming: !isLocked, requiresSplitPrompt: false, canEditText: !isLocked, isLocked, reason: clip.editabilityReason, animationsLeftBehind: [] };
}

export type TimingDragResolution =
  | { kind: 'apply-direct'; patch: MotionPatchOp; inversePatch: MotionPatchOp }
  | { kind: 'prompt-split'; prompt: MotionPendingSplitPrompt }
  | { kind: 'blocked'; reason: 'locked' | 'script-bound'; agentNoteDraft: string };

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

  if (ui.isLocked) return { kind: 'blocked', reason: 'locked', agentNoteDraft: noteDraft };
  if (ui.tier === 'script-bound') return { kind: 'blocked', reason: 'script-bound', agentNoteDraft: noteDraft };
  if (ui.requiresSplitPrompt) {
    return {
      kind: 'prompt-split',
      prompt: {
        clip,
        nextStartSec,
        nextDurationSec,
        animationsLeftBehind: ui.animationsLeftBehind.length > 0 ? ui.animationsLeftBehind : [clip.hfId],
        splitPatch: { op: 'set-timing', compositionId: clip.compositionId, hfId: clip.hfId, startSec: nextStartSec, durationSec: nextDurationSec, splitSharedTween: true },
        agentNoteDraft: noteDraft,
        anchorX: params.anchorX ?? 320,
        anchorY: params.anchorY ?? 320,
      },
    };
  }
  return {
    kind: 'apply-direct',
    patch: { op: 'set-timing', compositionId: clip.compositionId, hfId: clip.hfId, startSec: nextStartSec, durationSec: nextDurationSec },
    inversePatch: { op: 'set-timing', compositionId: clip.compositionId, hfId: clip.hfId, startSec: clip.startSec, durationSec: clip.durationSec },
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

/** Resolves spatiotemporal motion comment pins (`resolved-live` / `element-missing` / `scene-orphaned`). */
export function resolveMotionCommentPins(params: {
  comments: readonly CommentItem[];
  resolvedComments: readonly ResolvedMotionCommentAnchor[];
  outline: readonly MotionCompositionOutline[];
}): MotionResolvedPinView[] {
  const byId = new Map(params.resolvedComments.map((rc) => [rc.commentId, rc]));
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
      displayLabel = daemonResolved.resolvedLabel || target.targetLabelSnapshot || target.hfId || target.compositionId;
    } else {
      const targetComp = compMap.get(target.compositionId);
      const rootSceneClip = rootComp?.clips.find(
        (cl) =>
          cl.clipId === target.clipId ||
          (target.compositionSrc && cl.subCompositionSrc === target.compositionSrc) ||
          (targetComp?.filePath && cl.subCompositionSrc === targetComp.filePath) ||
          cl.hfId === target.compositionId,
      );
      const sceneAlive = Boolean(targetComp) && (targetComp?.isRoot || !rootComp || Boolean(rootSceneClip) || compMap.has(target.compositionId));

      if (!sceneAlive) {
        resolutionStatus = 'scene-orphaned';
        effectiveGlobalTimeSec = target.createdGlobalTimeSec;
        displayLabel = target.targetLabelSnapshot || target.compositionId;
      } else {
        const sceneStart = targetComp?.isRoot ? 0 : (rootSceneClip?.startSec ?? 0);
        const elementClip = target.hfId
          ? targetComp?.clips.find((cl) => cl.hfId === target.hfId)
          : target.clipId ? targetComp?.clips.find((cl) => cl.clipId === target.clipId) : undefined;
        effectiveGlobalTimeSec = Math.round((sceneStart + (elementClip?.startSec ?? 0) + target.localOffsetSec) * 1000) / 1000;
        if (target.hfId && !elementClip) {
          resolutionStatus = 'element-missing';
          displayLabel = target.targetLabelSnapshot || target.hfId;
        } else {
          resolutionStatus = 'resolved-live';
          displayLabel = elementClip?.label || target.targetLabelSnapshot || target.hfId || targetComp?.title || target.compositionId;
        }
      }
    }

    const pinTimeSec = resolutionStatus === 'scene-orphaned' ? target.createdGlobalTimeSec : effectiveGlobalTimeSec;
    const badgeTone = resolutionStatus === 'resolved-live' ? 'live' : resolutionStatus === 'element-missing' ? 'warning' : 'orphan';

    pins.push({
      commentId: comment.id, body: comment.body, commentStatus: comment.status,
      resolutionStatus, pinTimeSec, createdGlobalTimeSec: target.createdGlobalTimeSec,
      effectiveGlobalTimeSec,
      driftSec: Math.round((effectiveGlobalTimeSec - target.createdGlobalTimeSec) * 1000) / 1000,
      compositionId: target.compositionId,
      ...(target.clipId ? { clipId: target.clipId } : {}),
      ...(target.hfId ? { hfId: target.hfId } : {}),
      displayLabel, badgeTone,
    });
  }
  return pins.sort((a, b) => a.pinTimeSec - b.pinTimeSec);
}

export function buildSpatiotemporalCommentAnchor(params: {
  xRatio: number; yRatio: number; compositionId: string; compositionSrc?: string;
  clip?: MotionClipOutline | null; hfId?: string; currentTimeSec: number;
  sceneStartSec?: number; targetLabelSnapshot?: string;
}): CommentAnchor {
  const sceneStart = params.sceneStartSec ?? 0;
  const globalTime = Math.max(0, Math.round(params.currentTimeSec * 1000) / 1000);
  const localOffsetSec = Math.max(0, Math.round((globalTime - (sceneStart + (params.clip?.startSec ?? 0))) * 1000) / 1000);
  const resolvedHfId = params.hfId ?? params.clip?.hfId;
  const labelSnapshot = params.targetLabelSnapshot ?? params.clip?.label ?? resolvedHfId ?? params.compositionId;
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

function matchClipInComp(comp: MotionCompositionOutline, targetId: string): MotionClipOutline | undefined {
  return (
    comp.clips.find((c) => c.hfId === targetId) ??
    comp.clips.find((c) => c.clipId === targetId) ??
    comp.clips.find((c) => c.hfId.endsWith(`/${targetId}`))
  );
}

function findChildCompForMount(outline: readonly MotionCompositionOutline[], mountClip: MotionClipOutline) {
  return outline.find(
    (c) =>
      (Boolean(mountClip.subCompositionSrc) && c.filePath === mountClip.subCompositionSrc) ||
      c.compositionId === mountClip.hfId ||
      c.compositionId === mountClip.clipId,
  );
}

export function findClipAcrossOutline(params: {
  outline: readonly MotionCompositionOutline[];
  hfId: string;
  compositionId?: string | null;
  activeCompositionId?: string | null;
  currentTimeSec?: number;
}): { clip: MotionClipOutline; owningComposition: MotionCompositionOutline; sceneStartSec: number } | null {
  const cleanId = params.hfId.trim();
  if (!cleanId || params.outline.length === 0) return null;
  const toEntry = (clip: MotionClipOutline, comp: MotionCompositionOutline) => ({
    clip,
    owningComposition: comp,
    sceneStartSec: resolveCompositionSceneStartSec(params.outline, comp.compositionId, comp.filePath),
  });

  if (params.compositionId) {
    const comp = params.outline.find((c) => c.compositionId === params.compositionId || c.filePath === params.compositionId);
    if (!comp) return null;
    const leaf = cleanId.includes('/') ? cleanId.slice(cleanId.lastIndexOf('/') + 1) : cleanId;
    const clip = matchClipInComp(comp, cleanId) ?? matchClipInComp(comp, leaf);
    return clip ? toEntry(clip, comp) : null;
  }

  if (cleanId.includes('/')) {
    const resolved = resolveStageTargetAcrossOutline({
      rawHitId: cleanId,
      activeCompositionId: params.activeCompositionId ?? 'root',
      outline: params.outline,
      currentTimeSec: params.currentTimeSec,
    });
    const owningComp = resolved ? params.outline.find((c) => c.compositionId === resolved.owningCompositionId) : undefined;
    return resolved && owningComp ? { clip: resolved.clip, owningComposition: owningComp, sceneStartSec: resolved.sceneStartSec } : null;
  }

  const matches: Array<{ clip: MotionClipOutline; comp: MotionCompositionOutline }> = [];
  for (const comp of params.outline) {
    const clip = matchClipInComp(comp, cleanId);
    if (clip) matches.push({ clip, comp });
  }
  if (matches.length === 0) return null;
  if (matches.length === 1) return toEntry(matches[0]!.clip, matches[0]!.comp);

  if (params.activeCompositionId) {
    const inActive = matches.find((m) => m.comp.compositionId === params.activeCompositionId);
    if (inActive) return toEntry(inActive.clip, inActive.comp);
  }
  if (params.currentTimeSec !== undefined) {
    const t = params.currentTimeSec;
    const activeAtTime = matches.filter((m) => {
      const start = resolveCompositionSceneStartSec(params.outline, m.comp.compositionId, m.comp.filePath);
      return t >= start - 1e-6 && t <= start + m.comp.durationSec + 1e-6;
    });
    if (activeAtTime.length === 1) return toEntry(activeAtTime[0]!.clip, activeAtTime[0]!.comp);
  }
  return null;
}

export function resolveStageTargetAcrossOutline(params: {
  rawHitId: string;
  activeCompositionId: string;
  outline: readonly MotionCompositionOutline[];
  currentTimeSec?: number;
}): ResolvedMotionStageTarget | null {
  const raw = params.rawHitId.trim();
  if (!raw || params.outline.length === 0) return null;

  const rootComp = params.outline.find((c) => c.isRoot) ?? params.outline[0]!;
  const activeComp = params.outline.find((c) => c.compositionId === params.activeCompositionId) ?? rootComp;
  const toTarget = (clip: MotionClipOutline, comp: MotionCompositionOutline, mountStartSec?: number): ResolvedMotionStageTarget => ({
    clip,
    owningCompositionId: comp.compositionId,
    owningFilePath: comp.filePath,
    sceneStartSec: mountStartSec ?? resolveCompositionSceneStartSec(params.outline, comp.compositionId, comp.filePath),
    previewSelectId: raw,
  });

  const directActive = activeComp.clips.find((c) => c.hfId === raw || (!raw.includes('/') && c.clipId === raw));
  if (directActive) return toTarget(directActive, activeComp);

  const slashIdx = raw.indexOf('/');
  const mountHosts = activeComp === rootComp ? [activeComp] : [activeComp, rootComp];
  if (slashIdx > 0) {
    const prefix = raw.slice(0, slashIdx);
    const rest = raw.slice(slashIdx + 1);
    const leaf = raw.slice(raw.lastIndexOf('/') + 1);

    for (const hostComp of mountHosts) {
      const mountClip = hostComp.clips.find(
        (c) => (c.hfId === prefix || c.clipId === prefix) && Boolean(c.subCompositionSrc || findChildCompForMount(params.outline, c)),
      );
      const childComp = mountClip ? findChildCompForMount(params.outline, mountClip) : undefined;
      if (!mountClip || !childComp) continue;
      if (rest.includes('/')) {
        const nested = resolveStageTargetAcrossOutline({ rawHitId: rest, activeCompositionId: childComp.compositionId, outline: params.outline, currentTimeSec: params.currentTimeSec });
        if (nested) return { ...nested, previewSelectId: raw };
      }
      const clip = matchClipInComp(childComp, rest) ?? matchClipInComp(childComp, leaf);
      if (clip) return toTarget(clip, childComp, mountClip.startSec);
    }

    const byComp = params.outline.find((c) => c.compositionId === prefix || c.filePath === prefix || c.filePath.endsWith(`/${prefix}.html`));
    if (byComp) {
      const clip = matchClipInComp(byComp, rest) ?? matchClipInComp(byComp, leaf);
      if (clip) return toTarget(clip, byComp);
    }
    const fallback = findClipAcrossOutline({ outline: params.outline, hfId: leaf, activeCompositionId: activeComp.compositionId, currentTimeSec: params.currentTimeSec });
    return fallback ? toTarget(fallback.clip, fallback.owningComposition, fallback.sceneStartSec) : null;
  }

  let best: { clip: MotionClipOutline; comp: MotionCompositionOutline; mountStartSec: number; score: number } | null = null;
  for (const host of mountHosts) {
    for (const mc of host.clips) {
      if (!mc.subCompositionSrc) continue;
      const childComp = findChildCompForMount(params.outline, mc);
      const clip = childComp ? matchClipInComp(childComp, raw) : undefined;
      if (!childComp || !clip) continue;
      let score = 1;
      if (params.currentTimeSec !== undefined) {
        const t = params.currentTimeSec;
        const inMount = t >= mc.startSec - 1e-6 && t <= mc.endSec + 1e-6;
        const inClip = t - mc.startSec >= clip.startSec - 1e-6 && t - mc.startSec <= clip.endSec + 1e-6;
        score = inMount && inClip ? 3 : inMount ? 2 : 1;
      }
      if (!best || score > best.score) best = { clip, comp: childComp, mountStartSec: mc.startSec, score };
    }
  }
  if (best) return toTarget(best.clip, best.comp, best.mountStartSec);

  for (const comp of params.outline) {
    if (comp === activeComp) continue;
    const clip = matchClipInComp(comp, raw);
    if (clip) return toTarget(clip, comp);
  }
  return null;
}

export function isStageTargetLocked(params: {
  clip: MotionClipOutline;
  owningCompositionId: string;
  owningFilePath?: string;
  outline?: readonly MotionCompositionOutline[];
  locks?: MotionLocks;
  artifactLocked?: boolean;
}): boolean {
  if (params.artifactLocked || params.clip.locked) return true;
  const owningComp = params.outline?.find((c) => c.compositionId === params.owningCompositionId);
  if (owningComp?.locked || !params.locks) return Boolean(owningComp?.locked);
  const { clip, owningCompositionId, locks } = params;
  return (
    isMotionElementLocked(owningCompositionId, clip.hfId, clip.trackIndex, locks, params.artifactLocked, params.owningFilePath ?? owningComp?.filePath) ||
    (Boolean(clip.clipId) && (locks.elements.includes(`${owningCompositionId}:${clip.clipId}`) || locks.elements.includes(clip.clipId)))
  );
}

export function syncOutlineWithMotionLocks(outline: readonly MotionCompositionOutline[], locks: MotionLocks): MotionCompositionOutline[] {
  return outline.map((comp) => {
    const compLocked = Boolean(locks.artifact) || locks.compositions.includes(comp.compositionId) || locks.compositions.includes(comp.filePath);
    return {
      ...comp,
      locked: compLocked,
      clips: comp.clips.map((clip) => ({
        ...clip,
        locked:
          compLocked ||
          isMotionElementLocked(comp.compositionId, clip.hfId, clip.trackIndex, locks, false, comp.filePath) ||
          locks.elements.includes(`${comp.compositionId}:${clip.clipId}`) ||
          locks.elements.includes(clip.clipId),
      })),
    };
  });
}

function readAttrFromTag(tag: string, attrName: string): string | null {
  const m = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(tag);
  return m ? (m[1] ?? m[2] ?? null) : null;
}

export function readElementInlineStyleValue(html: string | undefined, hfId: string, cssProperty: string, clipId?: string): string | null {
  if (!html || !hfId) return null;
  const kebabProp = cssProperty.replace(/([a-z0-9])([A-Z])/g, '$1-$2').trim().toLowerCase();
  const tagRe = /<[a-zA-Z][a-zA-Z0-9-]*\b(?:[^>"']|"[^"]*"|'[^']*')*>/g;
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(html)) !== null) {
    const tag = match[0];
    const dataHf = readAttrFromTag(tag, 'data-hf-id');
    const domId = readAttrFromTag(tag, 'id');
    if (dataHf !== hfId && (!clipId || dataHf !== clipId) && domId !== hfId && (!clipId || domId !== clipId)) continue;
    const styleAttr = readAttrFromTag(tag, 'style');
    if (!styleAttr) return null;
    for (const decl of styleAttr.split(';')) {
      const idx = decl.indexOf(':');
      if (idx > 0 && decl.slice(0, idx).trim().toLowerCase() === kebabProp) {
        return decl.slice(idx + 1).trim() || null;
      }
    }
    return null;
  }
  return null;
}

export function resolveCompositionHtmlFromState(
  state: { html?: string; preparedPreviewHtml?: string } | null | undefined,
  owningCompositionId: string,
  activeCompositionId?: string | null,
): string | undefined {
  if (!state) return undefined;
  const htmlMap = (state as { compositionHtmlMap?: Record<string, string> }).compositionHtmlMap;
  if (htmlMap && typeof htmlMap[owningCompositionId] === 'string') return htmlMap[owningCompositionId];
  if (owningCompositionId === (activeCompositionId ?? 'root') && state.html) return state.html;
  return state.preparedPreviewHtml;
}

function resolveExplicitOrStageTarget(params: {
  rawTargetId: string;
  explicitCompositionId?: string;
  activeCompositionId: string;
  outline: readonly MotionCompositionOutline[];
  currentTimeSec?: number;
}): { owningCompositionId: string; hfId: string; clip?: MotionClipOutline } {
  if (params.explicitCompositionId) {
    const byComp = findClipAcrossOutline({
      outline: params.outline,
      compositionId: params.explicitCompositionId,
      hfId: params.rawTargetId,
      activeCompositionId: params.activeCompositionId,
      currentTimeSec: params.currentTimeSec,
    });
    if (byComp) return { owningCompositionId: byComp.owningComposition.compositionId, hfId: byComp.clip.hfId, clip: byComp.clip };
  }
  const r = resolveStageTargetAcrossOutline({
    rawHitId: params.rawTargetId,
    activeCompositionId: params.activeCompositionId,
    outline: params.outline,
    currentTimeSec: params.currentTimeSec,
  });
  if (r) return { owningCompositionId: r.owningCompositionId, hfId: r.clip.hfId, clip: r.clip };
  const leaf = params.rawTargetId.includes('/') ? params.rawTargetId.slice(params.rawTargetId.lastIndexOf('/') + 1) : params.rawTargetId;
  return { owningCompositionId: params.explicitCompositionId ?? params.activeCompositionId, hfId: leaf };
}

export function buildStageMovePatchPair(params: {
  rawTargetId: string;
  explicitCompositionId?: string;
  dx: number;
  dy: number;
  activeCompositionId: string;
  outline: readonly MotionCompositionOutline[];
  currentTimeSec?: number;
  previousHtml?: string;
}): { forwardPatch: MotionPatchOp; inversePatch: MotionPatchOp; owningCompositionId: string; hfId: string } {
  const target = resolveExplicitOrStageTarget(params);
  const prevTranslate = readElementInlineStyleValue(params.previousHtml, target.hfId, 'translate', target.clip?.clipId);
  const pxMatch = prevTranslate ? /^\s*(-?\d+(?:\.\d+)?)px(?:\s+(-?\d+(?:\.\d+)?)px)?\s*$/i.exec(prevTranslate) : null;
  const baseX = pxMatch ? Number(pxMatch[1]) || 0 : 0;
  const baseY = pxMatch && pxMatch[2] !== undefined ? Number(pxMatch[2]) || 0 : 0;
  const nextTranslate = `${Math.round(baseX + params.dx)}px ${Math.round(baseY + params.dy)}px`;
  return {
    owningCompositionId: target.owningCompositionId,
    hfId: target.hfId,
    forwardPatch: { op: 'set-style', compositionId: target.owningCompositionId, hfId: target.hfId, styles: { translate: nextTranslate } },
    inversePatch: { op: 'set-style', compositionId: target.owningCompositionId, hfId: target.hfId, styles: { translate: prevTranslate } },
  };
}

export function buildStageTextPatchPair(params: {
  rawTargetId: string;
  explicitCompositionId?: string;
  nextText: string;
  activeCompositionId: string;
  outline: readonly MotionCompositionOutline[];
  currentTimeSec?: number;
}): { forwardPatch: MotionPatchOp; inversePatch: MotionPatchOp; owningCompositionId: string; hfId: string; previousText: string } {
  const target = resolveExplicitOrStageTarget(params);
  const previousText = target.clip?.textContent ?? target.clip?.label ?? '';
  return {
    owningCompositionId: target.owningCompositionId,
    hfId: target.hfId,
    previousText,
    forwardPatch: { op: 'set-text', compositionId: target.owningCompositionId, hfId: target.hfId, text: params.nextText },
    inversePatch: { op: 'set-text', compositionId: target.owningCompositionId, hfId: target.hfId, text: previousText },
  };
}

export function buildStageNoteCommentAnchor(params: {
  xRatio: number;
  yRatio: number;
  hfId?: string;
  explicitCompositionId?: string;
  timeSec: number;
  activeCompositionId: string;
  outline: readonly MotionCompositionOutline[];
}): CommentAnchor {
  const resolved = params.hfId
    ? resolveExplicitOrStageTarget({
        rawTargetId: params.hfId,
        explicitCompositionId: params.explicitCompositionId,
        activeCompositionId: params.activeCompositionId,
        outline: params.outline,
        currentTimeSec: params.timeSec,
      })
    : { owningCompositionId: params.explicitCompositionId ?? params.activeCompositionId, hfId: undefined, clip: undefined };
  const targetComp = params.outline.find((c) => c.compositionId === resolved.owningCompositionId);
  const compositionSrc = targetComp && !targetComp.isRoot ? targetComp.filePath : undefined;
  const sceneStartSec = resolveCompositionSceneStartSec(params.outline, resolved.owningCompositionId, compositionSrc);
  return buildSpatiotemporalCommentAnchor({
    xRatio: params.xRatio,
    yRatio: params.yRatio,
    compositionId: resolved.owningCompositionId,
    ...(compositionSrc ? { compositionSrc } : {}),
    clip: resolved.clip,
    hfId: resolved.hfId,
    currentTimeSec: params.timeSec,
    sceneStartSec,
  });
}
