import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { stampHfIdsInPlace } from '@hyperframes/parsers';
import { openComposition } from '@hyperframes/sdk';
import type { MotionLocks, MotionVibitMeta } from '@antielement/shared';
import { writeFileAtomic } from '../store/shared.js';
import type { ParsedCaptionCue } from './mediaAndReleases.js';
import { assertCompositionUnlocked, isCompositionLocked } from './storageAndLocks.js';

export const MANAGED_CAPTIONS_ATTR = 'data-vibit-managed-captions';
export const MANAGED_CAPTION_INNER_ATTR = 'data-vibit-caption-inner';
export const MANAGED_CAPTIONS_COMPOSITION_ID = 'vibit-captions';
export const MANAGED_CAPTIONS_REL_PATH = 'compositions/vibit-captions.html';
export const MANAGED_CAPTIONS_MOUNT_ID = 'clip-vibit-captions';

export type CaptionRenderMode = 'managed-overlay' | 'custom-preserved' | 'managed-cleared';

export interface CaptionsRenderOutcome {
  captionRenderMode: CaptionRenderMode;
  captionCompositionPath?: string;
  mountedClipId?: string;
  mountTrackIndex?: number;
  customReason?: string;
}

export interface PreparedCaptionCue {
  id: string;
  startSec: number;
  durationSec: number;
  endSec: number;
  trackIndex: number;
  renderText: string;
}

export function isManagedCaptionsComposition(compositionId: string, filePath: string): boolean {
  return (
    compositionId === MANAGED_CAPTIONS_COMPOSITION_ID || filePath === MANAGED_CAPTIONS_REL_PATH
  );
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function stripInlineCaptionMarkup(rawText: string): string {
  return rawText
    .replace(/<\d{1,2}:\d{2}(?::\d{2})?[.,]\d{3}>/g, '')
    .replace(
      /<\/?(?:b|i|u|ruby|rt|c(?:\.[^\s>]+)*|v(?:\.[^\s>]+)*(?:\s+[^>]+)?|lang(?:\s+[^>]+)?)>/gi,
      '',
    )
    .replace(/\r\n?/g, '\n')
    .trim();
}

const CUSTOM_CAPTION_ID_PATTERNS = [
  /(?:^|[^a-z0-9])captions?(?:$|[^a-z0-9])/i,
  /(?:^|[^a-z0-9])subtitles(?:$|[^a-z0-9])/i,
  /(?:^|[^a-z0-9])subtitle[-_](?:overlay|track|layer|rail|cues?|container|pill|band|bar|box)(?:$|[^a-z0-9])/i,
  /(?:^|[^a-z0-9])(?:video|closed|cc)[-_]subtitles?(?:$|[^a-z0-9])/i,
];

/** Matches closed-caption identifiers without false-matching hero sub-headings (`class="subtitle"`). */
export function isCustomCaptionIdentifier(value: string): boolean {
  const trimmed = value.trim();
  return Boolean(trimmed) && CUSTOM_CAPTION_ID_PATTERNS.some((re) => re.test(trimmed));
}

async function discoverProjectHtmlFiles(artifactDir: string): Promise<string[]> {
  const files = fsSync.existsSync(path.join(artifactDir, 'index.html')) ? ['index.html'] : [];
  async function walk(curAbs: string, relPrefix: string): Promise<void> {
    const entries = await fs.readdir(curAbs, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'components') continue;
      const nextAbs = path.join(curAbs, entry.name);
      const nextRel = `${relPrefix}/${entry.name}`;
      if (entry.isDirectory()) await walk(nextAbs, nextRel);
      else if (entry.isFile() && entry.name.endsWith('.html')) files.push(nextRel);
    }
  }
  await walk(path.join(artifactDir, 'compositions'), 'compositions');
  return files;
}

function readTagAttr(attrsRaw: string, attrName: string): string | undefined {
  const m = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>"']+))`, 'i').exec(
    attrsRaw,
  );
  return m ? (m[1] ?? m[2] ?? m[3] ?? '') : undefined;
}

/**
 * Inspects `index.html` and `compositions/*.html` (excluding Vibit's managed
 * `compositions/vibit-captions.html` and `[data-vibit-managed-captions="1"]` nodes)
 * to preserve custom user/Agent caption implementations without double-rendering.
 */
export async function detectCustomCaptionImplementation(
  artifactDir: string,
): Promise<{ hasCustomCaptions: boolean; reason?: string }> {
  for (const relPath of await discoverProjectHtmlFiles(artifactDir)) {
    const html = await fs.readFile(path.join(artifactDir, ...relPath.split('/')), 'utf8').catch(() => '');
    if (!html) continue;

    if (relPath === MANAGED_CAPTIONS_REL_PATH) {
      if (html.includes(MANAGED_CAPTIONS_ATTR)) continue;
      return { hasCustomCaptions: true, reason: `custom-vibit-captions-override:${relPath}` };
    }
    if (relPath.startsWith('compositions/') && isCustomCaptionIdentifier(path.posix.basename(relPath, '.html'))) {
      return { hasCustomCaptions: true, reason: `custom-composition-file:${relPath}` };
    }

    const scriptRe = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
    let scriptMatch: RegExpExecArray | null;
    while ((scriptMatch = scriptRe.exec(html)) !== null) {
      const scriptBody = scriptMatch[1] ?? '';
      if (/transcript\.json/i.test(scriptBody) || /__timelines\s*\[\s*["']captions["']\s*\]/i.test(scriptBody)) {
        return { hasCustomCaptions: true, reason: `script-transcript-renderer:${relPath}` };
      }
    }

    const strippedMarkup = html
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');

    const tagRe = /<([a-zA-Z][a-zA-Z0-9-]*)\b([^>]*)>/g;
    let tagMatch: RegExpExecArray | null;
    while ((tagMatch = tagRe.exec(strippedMarkup)) !== null) {
      const attrs = tagMatch[2] ?? '';
      if (!attrs) continue;
      if (attrs.includes(MANAGED_CAPTIONS_ATTR) || attrs.includes(MANAGED_CAPTION_INNER_ATTR)) {
        continue;
      }
      if (/\bdata-(?:hf-)?(?:captions?|subtitles?)\b/i.test(attrs)) {
        return { hasCustomCaptions: true, reason: `data-captions-attr:${relPath}` };
      }
      const candidates = [
        readTagAttr(attrs, 'id'),
        readTagAttr(attrs, 'class'),
        readTagAttr(attrs, 'data-composition-id'),
      ];
      if (candidates.some((v) => Boolean(v && isCustomCaptionIdentifier(v)))) {
        return { hasCustomCaptions: true, reason: `custom-caption-element:${relPath}` };
      }
    }
  }
  return { hasCustomCaptions: false };
}

/**
 * Assigns deterministic, non-overlapping HyperFrames `data-track-index` values (`0, 1, ...`)
 * so sequential cues share track `0` while time-overlapping cues never collide on the same track.
 */
export function assignNonOverlappingCueTracks(
  cues: readonly ParsedCaptionCue[],
): PreparedCaptionCue[] {
  const normalized = cues
    .map((cue, origIdx) => {
      const renderText = stripInlineCaptionMarkup(cue.text);
      const startSec = Math.max(0, Number(cue.startSec.toFixed(3)));
      const rawEnd = Number.isFinite(cue.endSec) ? cue.endSec : startSec + 1;
      const durationSec = Math.max(0.05, Number((Math.max(startSec, rawEnd) - startSec).toFixed(3)));
      const endSec = Number((startSec + durationSec).toFixed(3));
      return {
        id: cue.id || `cue-${origIdx + 1}`,
        origIdx,
        startSec,
        durationSec,
        endSec,
        renderText,
      };
    })
    .filter((cue) => cue.renderText.length > 0)
    .sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec || a.origIdx - b.origIdx);

  const trackEndTimes: number[] = [];
  return normalized.map((cue) => {
    let assignedTrack = -1;
    for (let t = 0; t < trackEndTimes.length; t += 1) {
      if (trackEndTimes[t]! <= cue.startSec) {
        assignedTrack = t;
        trackEndTimes[t] = cue.endSec;
        break;
      }
    }
    if (assignedTrack === -1) {
      trackEndTimes.push(cue.endSec);
      assignedTrack = trackEndTimes.length - 1;
    }
    return {
      id: cue.id,
      startSec: cue.startSec,
      durationSec: cue.durationSec,
      endSec: cue.endSec,
      trackIndex: assignedTrack,
      renderText: cue.renderText,
    };
  });
}

export function buildManagedCaptionsCompositionHtml(params: {
  cues: readonly ParsedCaptionCue[];
  rootDurationSec: number;
  width: number;
  height: number;
}): string {
  const width = Math.max(64, Math.round(params.width || 1920));
  const height = Math.max(64, Math.round(params.height || 1080));
  const rootDuration = Number(Math.max(0.1, params.rootDurationSec || 6).toFixed(3));
  const fontSizePx = Math.max(14, Math.round(Math.min(width, height) * 0.04));
  const trackStepPx = Math.round(fontSizePx * 2.15);
  const preparedCues = assignNonOverlappingCueTracks(params.cues);

  const cueDivs = preparedCues
    .map((cue, idx) => {
      const trackStyle =
        cue.trackIndex > 0 ? ` style="--vibit-caption-track:${cue.trackIndex};"` : '';
      return `    <div id="vibit-cue-${idx}" data-hf-id="vibit-cue-${idx}" class="clip vibit-caption-cue" data-start="${cue.startSec}" data-duration="${cue.durationSec}" data-track-index="${cue.trackIndex}"${trackStyle}><span id="vibit-cue-pill-${idx}" data-hf-id="vibit-cue-pill-${idx}" class="vibit-caption-pill" ${MANAGED_CAPTION_INNER_ATTR}="1">${escapeHtml(cue.renderText)}</span></div>`;
    })
    .join('\n');

  const rawHtml = `<template id="vibit-captions-template">
  <div id="vibit-captions-root" data-hf-id="vibit-captions-root" ${MANAGED_CAPTIONS_ATTR}="1" data-composition-id="${MANAGED_CAPTIONS_COMPOSITION_ID}" data-start="0" data-duration="${rootDuration}" data-width="${width}" data-height="${height}">
${cueDivs}
    <style>
      [data-composition-id="${MANAGED_CAPTIONS_COMPOSITION_ID}"] {
        position: relative; width: 100%; height: 100%; overflow: hidden;
        background: transparent; pointer-events: none;
        font-family: var(--ae-font-primary, system-ui, -apple-system, sans-serif);
      }
      [data-composition-id="${MANAGED_CAPTIONS_COMPOSITION_ID}"] .vibit-caption-cue {
        position: absolute; inset: 0; display: flex;
        align-items: flex-end; justify-content: center;
        padding: 0 8% calc(var(--vibit-caption-bottom, 6.5%) + var(--vibit-caption-track, 0) * ${trackStepPx}px);
        box-sizing: border-box; pointer-events: none;
      }
      [data-composition-id="${MANAGED_CAPTIONS_COMPOSITION_ID}"] .vibit-caption-pill {
        display: inline-block; max-width: 100%;
        background: var(--vibit-caption-bg, rgba(10, 12, 18, 0.82));
        color: var(--vibit-caption-fg, #ffffff);
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 14px; padding: 14px 28px;
        font-size: var(--vibit-caption-font-size, ${fontSizePx}px);
        font-weight: 600; line-height: 1.35; text-align: center;
        box-shadow: 0 10px 28px rgba(0, 0, 0, 0.45); white-space: pre-line;
      }
    </style>
    <script>
      window.__timelines = window.__timelines || {};
      window.__timelines["${MANAGED_CAPTIONS_COMPOSITION_ID}"] = {
        duration: function () { return ${rootDuration}; }, seek: function () {}, pause: function () {}
      };
    </script>
  </div>
</template>
`;

  return stampHfIdsInPlace(rawHtml);
}

function readRootAttrsFromHtml(
  html: string,
  fallback: Pick<MotionVibitMeta, 'width' | 'height' | 'durationSec'>,
): { compositionId: string; width: number; height: number; durationSec: number } {
  const compTagMatch = /<[a-zA-Z0-9-]+\b[^>]*\bdata-composition-id=["']([^"']+)["'][^>]*>/i.exec(
    html,
  );
  const tag = compTagMatch?.[0] ?? '';
  const compositionId = compTagMatch?.[1]?.trim() || 'root';
  const readNum = (attr: string): number | undefined => {
    const m = new RegExp(`\\b${attr}=["']([0-9.]+)["']`, 'i').exec(tag);
    if (!m) return undefined;
    const n = Number(m[1]);
    return Number.isFinite(n) && n > 0 ? n : undefined;
  };
  return {
    compositionId,
    width: Math.round(readNum('data-width') ?? fallback.width ?? 1920),
    height: Math.round(readNum('data-height') ?? fallback.height ?? 1080),
    durationSec: Number((readNum('data-duration') ?? fallback.durationSec ?? 6).toFixed(3)),
  };
}

function buildManagedMountMarkup(params: {
  rootDuration: number;
  width: number;
  height: number;
  trackIndex: number;
}): string {
  return `<div id="${MANAGED_CAPTIONS_MOUNT_ID}" data-hf-id="${MANAGED_CAPTIONS_MOUNT_ID}" ${MANAGED_CAPTIONS_ATTR}="1" data-composition-id="${MANAGED_CAPTIONS_COMPOSITION_ID}" data-composition-src="${MANAGED_CAPTIONS_REL_PATH}" data-start="0" data-duration="${params.rootDuration}" data-track-index="${params.trackIndex}" data-width="${params.width}" data-height="${params.height}" style="position:absolute;inset:0;z-index:50;pointer-events:none;"></div>`;
}

function pickRootCaptionMountTrack(params: {
  comp: Awaited<ReturnType<typeof openComposition>>;
  rootScopedId: string;
  managedMountScopedIds: ReadonlySet<string>;
  preferredExistingTrack: number | null;
  lockedTracks: readonly number[];
}): number {
  const usedTracks = new Set<number>();
  for (const el of params.comp.getElements()) {
    if (el.scopedId === params.rootScopedId || params.managedMountScopedIds.has(el.scopedId)) {
      continue;
    }
    const isTimedOrMount =
      el.trackIndex !== null ||
      el.start !== null ||
      el.duration !== null ||
      Boolean(el.attributes['data-composition-src']) ||
      el.tag === 'video' ||
      el.tag === 'audio';
    if (isTimedOrMount) {
      usedTracks.add(el.trackIndex ?? 0);
    }
  }

  if (
    params.preferredExistingTrack !== null &&
    !usedTracks.has(params.preferredExistingTrack) &&
    !params.lockedTracks.includes(params.preferredExistingTrack)
  ) {
    return params.preferredExistingTrack;
  }

  let candidate = usedTracks.size > 0 ? Math.max(...usedTracks) + 1 : 0;
  while (usedTracks.has(candidate) || params.lockedTracks.includes(candidate)) {
    candidate += 1;
  }
  return candidate;
}

function mountMatchesTarget(
  attrs: Record<string, string>,
  target: { rootDuration: number; width: number; height: number; trackIndex: number },
): boolean {
  return (
    attrs[MANAGED_CAPTIONS_ATTR] === '1' &&
    attrs['data-composition-id'] === MANAGED_CAPTIONS_COMPOSITION_ID &&
    attrs['data-composition-src'] === MANAGED_CAPTIONS_REL_PATH &&
    Number(attrs['data-start']) === 0 &&
    Number(attrs['data-duration']) === target.rootDuration &&
    Number(attrs['data-width']) === target.width &&
    Number(attrs['data-height']) === target.height &&
    Number(attrs['data-track-index']) === target.trackIndex
  );
}

function findManagedCaptionMounts(
  comp: Awaited<ReturnType<typeof openComposition>>,
  rootScopedId: string,
) {
  return comp.getElements().filter(
    (el) =>
      el.scopedId !== rootScopedId &&
      (el.attributes[MANAGED_CAPTIONS_ATTR] === '1' ||
        el.attributes.id === MANAGED_CAPTIONS_MOUNT_ID ||
        el.id === MANAGED_CAPTIONS_MOUNT_ID),
  );
}

async function ensureManagedMountInIndex(params: {
  indexAbs: string;
  indexHtml: string;
  rootInfo: { compositionId: string; width: number; height: number; durationSec: number };
  motionLocks: MotionLocks;
  onlyIfAlreadyMounted?: boolean;
  enforceUnlockOnWrite?: boolean;
}): Promise<{ mounted: boolean; trackIndex?: number }> {
  const comp = await openComposition(params.indexHtml, { history: false });
  try {
    const rootEl = comp.getRootElements()[0];
    if (!rootEl) return { mounted: false };

    const existingMounts = findManagedCaptionMounts(comp, rootEl.scopedId);
    if (params.onlyIfAlreadyMounted && existingMounts.length === 0) {
      return { mounted: false };
    }

    const mountIds = new Set(existingMounts.map((m) => m.scopedId));
    const preferredTrack = existingMounts.length === 1 ? existingMounts[0]!.trackIndex : null;
    const trackIndex = pickRootCaptionMountTrack({
      comp,
      rootScopedId: rootEl.scopedId,
      managedMountScopedIds: mountIds,
      preferredExistingTrack: preferredTrack,
      lockedTracks: params.motionLocks.tracks,
    });

    const needsWrite =
      existingMounts.length !== 1 ||
      !mountMatchesTarget(existingMounts[0]!.attributes, {
        rootDuration: params.rootInfo.durationSec,
        width: params.rootInfo.width,
        height: params.rootInfo.height,
        trackIndex,
      });

    if (needsWrite) {
      if (params.enforceUnlockOnWrite) {
        assertCompositionUnlocked(params.rootInfo.compositionId, 'index.html', params.motionLocks);
      }
      for (const m of existingMounts) {
        comp.removeElement(m.scopedId);
      }
      const updatedRoot = comp.getRootElements()[0]!;
      comp.addElement(
        updatedRoot.scopedId,
        updatedRoot.children.length,
        buildManagedMountMarkup({
          rootDuration: params.rootInfo.durationSec,
          width: params.rootInfo.width,
          height: params.rootInfo.height,
          trackIndex,
        }),
      );
      await writeFileAtomic(params.indexAbs, stampHfIdsInPlace(comp.serialize()));
    }

    return { mounted: true, trackIndex };
  } finally {
    comp.dispose();
  }
}

export async function applyCaptionsToMotionProject(params: {
  artifactDir: string;
  cues: readonly ParsedCaptionCue[];
  motionMeta: Pick<MotionVibitMeta, 'width' | 'height' | 'durationSec'>;
  motionLocks: MotionLocks;
  forceManagedOverlay?: boolean;
}): Promise<CaptionsRenderOutcome> {
  if (params.forceManagedOverlay !== true) {
    const customCheck = await detectCustomCaptionImplementation(params.artifactDir);
    if (customCheck.hasCustomCaptions) {
      return { captionRenderMode: 'custom-preserved', customReason: customCheck.reason };
    }
  }

  const indexAbs = path.join(params.artifactDir, 'index.html');
  const captionsCompAbs = path.join(params.artifactDir, ...MANAGED_CAPTIONS_REL_PATH.split('/'));
  if (!fsSync.existsSync(indexAbs)) {
    return { captionRenderMode: 'managed-cleared' };
  }

  const indexHtml = await fs.readFile(indexAbs, 'utf8');
  const rootInfo = readRootAttrsFromHtml(indexHtml, params.motionMeta);
  const preparedCues = assignNonOverlappingCueTracks(params.cues);

  if (preparedCues.length === 0) {
    const comp = await openComposition(indexHtml, { history: false });
    try {
      const rootEl = comp.getRootElements()[0];
      const existingMounts = rootEl ? findManagedCaptionMounts(comp, rootEl.scopedId) : [];
      if (existingMounts.length > 0) {
        assertCompositionUnlocked(rootInfo.compositionId, 'index.html', params.motionLocks);
        for (const m of existingMounts) comp.removeElement(m.scopedId);
        await writeFileAtomic(indexAbs, stampHfIdsInPlace(comp.serialize()));
      }
    } finally {
      comp.dispose();
    }
    if (fsSync.existsSync(captionsCompAbs)) {
      const prevSub = await fs.readFile(captionsCompAbs, 'utf8').catch(() => '');
      if (!prevSub || prevSub.includes(MANAGED_CAPTIONS_ATTR)) {
        assertCompositionUnlocked(
          MANAGED_CAPTIONS_COMPOSITION_ID,
          MANAGED_CAPTIONS_REL_PATH,
          params.motionLocks,
        );
        await fs.rm(captionsCompAbs, { force: true });
      }
    }
    return { captionRenderMode: 'managed-cleared' };
  }

  assertCompositionUnlocked(
    MANAGED_CAPTIONS_COMPOSITION_ID,
    MANAGED_CAPTIONS_REL_PATH,
    params.motionLocks,
  );
  await writeFileAtomic(
    captionsCompAbs,
    buildManagedCaptionsCompositionHtml({
      cues: params.cues,
      rootDurationSec: rootInfo.durationSec,
      width: rootInfo.width,
      height: rootInfo.height,
    }),
  );

  const mountRes = await ensureManagedMountInIndex({
    indexAbs,
    indexHtml,
    rootInfo,
    motionLocks: params.motionLocks,
    enforceUnlockOnWrite: true,
  });
  if (!mountRes.mounted) {
    return { captionRenderMode: 'managed-cleared' };
  }

  return {
    captionRenderMode: 'managed-overlay',
    captionCompositionPath: MANAGED_CAPTIONS_REL_PATH,
    mountedClipId: MANAGED_CAPTIONS_MOUNT_ID,
    mountTrackIndex: mountRes.trackIndex,
  };
}

/**
 * Keeps `#clip-vibit-captions` and `compositions/vibit-captions.html` synced whenever
 * `index.html`'s root duration or dimensions change (no-op fast path when unchanged or absent).
 */
export async function syncManagedCaptionsWithRootIfNeeded(params: {
  artifactDir: string;
  motionMeta: Pick<MotionVibitMeta, 'width' | 'height' | 'durationSec'>;
  motionLocks: MotionLocks;
}): Promise<void> {
  if (params.motionLocks.artifact) return;
  const indexAbs = path.join(params.artifactDir, 'index.html');
  if (!fsSync.existsSync(indexAbs)) return;
  const indexHtml = await fs.readFile(indexAbs, 'utf8').catch(() => '');
  if (!indexHtml || !indexHtml.includes(MANAGED_CAPTIONS_ATTR)) return;

  const rootInfo = readRootAttrsFromHtml(indexHtml, params.motionMeta);
  if (
    isCompositionLocked(rootInfo.compositionId, 'index.html', params.motionLocks) ||
    isCompositionLocked(
      MANAGED_CAPTIONS_COMPOSITION_ID,
      MANAGED_CAPTIONS_REL_PATH,
      params.motionLocks,
    )
  ) {
    return;
  }

  const mountRes = await ensureManagedMountInIndex({
    indexAbs,
    indexHtml,
    rootInfo,
    motionLocks: params.motionLocks,
    onlyIfAlreadyMounted: true,
  });
  if (!mountRes.mounted) return;

  const captionsCompAbs = path.join(params.artifactDir, ...MANAGED_CAPTIONS_REL_PATH.split('/'));
  const captionsHtml = await fs.readFile(captionsCompAbs, 'utf8').catch(() => '');
  if (!captionsHtml || !captionsHtml.includes(MANAGED_CAPTIONS_ATTR)) return;

  const subAttrs = readRootAttrsFromHtml(captionsHtml, rootInfo);
  if (
    subAttrs.width === rootInfo.width &&
    subAttrs.height === rootInfo.height &&
    subAttrs.durationSec === rootInfo.durationSec
  ) {
    return;
  }

  const transcriptAbs = path.join(params.artifactDir, 'assets', 'captions', 'transcript.json');
  const rawTranscript = await fs.readFile(transcriptAbs, 'utf8').catch(() => '');
  if (!rawTranscript) return;
  try {
    const parsed = JSON.parse(rawTranscript) as { cues?: ParsedCaptionCue[] };
    if (Array.isArray(parsed.cues) && parsed.cues.length > 0) {
      await writeFileAtomic(
        captionsCompAbs,
        buildManagedCaptionsCompositionHtml({
          cues: parsed.cues,
          rootDurationSec: rootInfo.durationSec,
          width: rootInfo.width,
          height: rootInfo.height,
        }),
      );
    }
  } catch {
    // Keep existing composition intact if transcript JSON was externally malformed
  }
}
