import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  bundleToSingleHtml,
  injectTagsAtHeadStart,
  stripEmbeddedRuntimeScripts,
} from '@hyperframes/core/compiler';
import { parseGsapScriptAcornForWrite } from '@hyperframes/core/gsap-parser-acorn';
import { openComposition } from '@hyperframes/sdk';
import type {
  MotionClipOutline,
  MotionCompositionOutline,
  MotionLocks,
  MotionVibitMeta,
} from '@antielement/shared';
import {
  isManagedCaptionsComposition,
  MANAGED_CAPTION_INNER_ATTR,
  syncManagedCaptionsWithRootIfNeeded,
} from './captionsRenderer.js';
import {
  classifyElementEditability,
  extractPrimaryGsapScript,
} from './editabilityAndAst.js';
import {
  isCompositionLocked,
  isElementLocked,
  isTrackLocked,
} from './storageAndLocks.js';

export interface ParsedMotionProjectOutline {
  outline: MotionCompositionOutline[];
  rootSceneStartsSec: Map<string, number>;
  activeCompositionIds: Set<string>;
  rootCompositionId: string;
  width: number;
  height: number;
  durationSec: number;
  sceneCount: number;
  trackCount: number;
  hasAudio: boolean;
  hasCaptions: boolean;
}

function readRootCompositionAttrs(html: string): {
  compositionId: string;
  title?: string;
  width?: number;
  height?: number;
  durationSec?: number;
} {
  const titleMatch = /<title>([\s\S]*?)<\/title>/i.exec(html);
  const compTagMatch = /<[a-zA-Z0-9-]+\b[^>]*\bdata-composition-id=["']([^"']+)["'][^>]*>/i.exec(
    html,
  );
  const tag = compTagMatch?.[0] ?? '';
  const compositionId = compTagMatch?.[1]?.trim() || 'root';
  const readNum = (attr: string): number | undefined => {
    const m = new RegExp(`\\b${attr}=["']([0-9.]+)["']`, 'i').exec(tag);
    if (!m) return undefined;
    const n = Number(m[1]);
    return Number.isFinite(n) ? n : undefined;
  };
  return {
    compositionId,
    ...(titleMatch?.[1]?.trim() ? { title: titleMatch[1].trim() } : {}),
    width: readNum('data-width'),
    height: readNum('data-height'),
    durationSec: readNum('data-duration'),
  };
}

async function discoverCompositionFiles(artifactDir: string): Promise<string[]> {
  const files: string[] = [];
  const indexAbs = path.join(artifactDir, 'index.html');
  if (fsSync.existsSync(indexAbs)) {
    files.push('index.html');
  }
  const compsDir = path.join(artifactDir, 'compositions');
  async function walk(curAbs: string, relPrefix: string): Promise<void> {
    const entries = await fs.readdir(curAbs, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'components') {
        continue;
      }
      const nextAbs = path.join(curAbs, entry.name);
      const nextRel = `${relPrefix}/${entry.name}`;
      if (entry.isDirectory()) {
        await walk(nextAbs, nextRel);
      } else if (entry.isFile() && entry.name.endsWith('.html')) {
        files.push(nextRel);
      }
    }
  }
  await walk(compsDir, 'compositions');
  return files;
}

function normalizeCompositionAssetRef(baseFileRel: string, rawRef: string): string {
  const baseDir = path.posix.dirname(baseFileRel);
  return path.posix.normalize(path.posix.join(baseDir === '.' ? '' : baseDir, rawRef));
}

export async function parseMotionProjectOutline(params: {
  artifactDir: string;
  motionMeta: Pick<MotionVibitMeta, 'width' | 'height' | 'fps' | 'durationSec'>;
  motionLocks: MotionLocks;
}): Promise<ParsedMotionProjectOutline> {
  const { artifactDir, motionMeta, motionLocks } = params;
  await syncManagedCaptionsWithRootIfNeeded({
    artifactDir,
    motionMeta,
    motionLocks,
  });
  const compFiles = await discoverCompositionFiles(artifactDir);
  const outline: MotionCompositionOutline[] = [];
  const subCompMountsByPath = new Map<string, number>();
  const subCompMountsById = new Map<string, number>();
  let hasAudio = false;

  for (const relPath of compFiles) {
    const isRoot = relPath === 'index.html';
    const html = await fs.readFile(path.join(artifactDir, ...relPath.split('/')), 'utf8');
    const rootAttrs = readRootCompositionAttrs(html);
    const compositionId = isRoot
      ? rootAttrs.compositionId || 'root'
      : rootAttrs.compositionId !== 'root'
        ? rootAttrs.compositionId
        : path.posix.basename(relPath, '.html');
    const comp = await openComposition(html, { history: false });
    try {
      const rawScript = extractPrimaryGsapScript(html);
      const parsedForWrite = rawScript ? parseGsapScriptAcornForWrite(rawScript) : null;
      const timings = comp.getElementTimings();
      const compDuration = rootAttrs.durationSec ?? motionMeta.durationSec ?? 6;
      const compWidth = rootAttrs.width ?? motionMeta.width ?? 1920;
      const compHeight = rootAttrs.height ?? motionMeta.height ?? 1080;
      const compLocked =
        Boolean(motionLocks.artifact) ||
        isCompositionLocked(compositionId, relPath, motionLocks);

      const clips: MotionClipOutline[] = [];
      const trackIndices = new Set<number>();

      for (const el of comp.getElements()) {
        if (el.attributes[MANAGED_CAPTION_INNER_ATTR] === '1') {
          continue;
        }
        if (
          el.attributes['data-composition-id'] === compositionId &&
          !el.attributes['data-composition-src']
        ) {
          continue;
        }
        const hasTimingAttr =
          el.start !== null ||
          el.duration !== null ||
          el.trackIndex !== null ||
          el.animationIds.length > 0 ||
          Boolean(el.attributes['data-composition-src']) ||
          el.tag === 'video' ||
          el.tag === 'audio';
        const isPrimaryEditableNode =
          hasTimingAttr ||
          Boolean(el.text && el.text.trim().length > 0) ||
          el.tag === 'img' ||
          el.tag === 'svg' ||
          el.tag === 'canvas';
        if (!isPrimaryEditableNode) {
          continue;
        }

        if (el.tag === 'audio') {
          hasAudio = true;
        }

        const timingSnap = timings[el.scopedId];
        const startSec = el.start ?? timingSnap?.enterAt ?? 0;
        const durationSec =
          el.duration ??
          (timingSnap
            ? Math.max(0.1, timingSnap.exitAt - timingSnap.enterAt)
            : Math.max(0.1, compDuration - startSec));
        const endSec = Number((startSec + durationSec).toFixed(4));
        const trackIndex = el.trackIndex ?? 0;
        trackIndices.add(trackIndex);

        const rawSubCompSrc = el.attributes['data-composition-src'];
        const subCompositionSrc = rawSubCompSrc
          ? normalizeCompositionAssetRef(relPath, rawSubCompSrc)
          : undefined;
        if (isRoot && subCompositionSrc) {
          subCompMountsByPath.set(subCompositionSrc, startSec);
        }
        if (isRoot && el.attributes['data-composition-id'] && rawSubCompSrc) {
          subCompMountsById.set(el.attributes['data-composition-id'], startSec);
        }

        const rawMediaSrc = el.attributes.src;
        const mediaSrc =
          rawMediaSrc && (el.tag === 'video' || el.tag === 'audio' || el.tag === 'img')
            ? normalizeCompositionAssetRef(relPath, rawMediaSrc)
            : undefined;

        const editCheck = classifyElementEditability({
          comp,
          parsedForWrite,
          rawScript,
          el,
        });
        const locked =
          compLocked ||
          isElementLocked(compositionId, el.id, motionLocks) ||
          isElementLocked(compositionId, el.scopedId, motionLocks) ||
          isTrackLocked(trackIndex, motionLocks);

        const label =
          el.attributes['data-label'] ||
          (el.text ? el.text.trim().slice(0, 48) : '') ||
          el.attributes.id ||
          rawSubCompSrc ||
          rawMediaSrc ||
          `${el.tag}#${el.id}`;

        clips.push({
          clipId: el.attributes.id || el.id,
          hfId: el.scopedId,
          compositionId,
          label,
          tagName: el.tag,
          trackIndex,
          startSec,
          durationSec,
          endSec,
          ...(mediaSrc ? { mediaSrc } : {}),
          ...(subCompositionSrc ? { subCompositionSrc } : {}),
          ...(el.text !== null ? { textContent: el.text } : {}),
          ...(locked ? { locked: true } : {}),
          editability: editCheck.editability,
          ...(editCheck.editabilityReason ? { editabilityReason: editCheck.editabilityReason } : {}),
          ...(editCheck.animationsLeftBehind
            ? { animationsLeftBehind: editCheck.animationsLeftBehind }
            : {}),
        });
      }

      outline.push({
        compositionId,
        filePath: relPath,
        isRoot,
        ...(rootAttrs.title ? { title: rootAttrs.title } : {}),
        width: compWidth,
        height: compHeight,
        fps: motionMeta.fps,
        durationSec: compDuration,
        ...(compLocked ? { locked: true } : {}),
        trackCount: Math.max(trackIndices.size, clips.length > 0 ? 1 : 0),
        clips,
      });
    } finally {
      comp.dispose();
    }
  }

  const rootSceneStartsSec = new Map<string, number>();
  const activeCompositionIds = new Set<string>();
  const rootOutline = outline.find((c) => c.isRoot) ?? outline[0];
  const hasRootSubCompMounts =
    subCompMountsByPath.size > 0 || subCompMountsById.size > 0;

  for (const compOutline of outline) {
    if (compOutline.isRoot) {
      rootSceneStartsSec.set(compOutline.compositionId, 0);
      activeCompositionIds.add(compOutline.compositionId);
      continue;
    }
    const mountedStart =
      subCompMountsByPath.get(compOutline.filePath) ??
      subCompMountsById.get(compOutline.compositionId);
    if (mountedStart !== undefined) {
      rootSceneStartsSec.set(compOutline.compositionId, mountedStart);
      activeCompositionIds.add(compOutline.compositionId);
    } else if (!hasRootSubCompMounts && !rootOutline) {
      rootSceneStartsSec.set(compOutline.compositionId, 0);
      activeCompositionIds.add(compOutline.compositionId);
    }
  }

  const hasCaptions =
    fsSync.existsSync(path.join(artifactDir, 'assets', 'captions', 'transcript.json')) ||
    outline.some(
      (c) =>
        c.compositionId.includes('caption') ||
        c.filePath.includes('caption'),
    );

  const subScenes = outline.filter(
    (c) =>
      !c.isRoot &&
      activeCompositionIds.has(c.compositionId) &&
      !isManagedCaptionsComposition(c.compositionId, c.filePath),
  );
  const sceneCount = subScenes.length > 0 ? subScenes.length : outline.length > 0 ? 1 : 0;
  const maxTrackCount = outline.reduce((acc, c) => Math.max(acc, c.trackCount), 0);

  return {
    outline,
    rootSceneStartsSec,
    activeCompositionIds,
    rootCompositionId: rootOutline?.compositionId ?? 'root',
    width: rootOutline?.width ?? motionMeta.width,
    height: rootOutline?.height ?? motionMeta.height,
    durationSec: rootOutline?.durationSec ?? motionMeta.durationSec,
    sceneCount,
    trackCount: maxTrackCount,
    hasAudio,
    hasCaptions,
  };
}

/**
 * Stage 0.5 verified Sealed Preview HTML Compiler:
 * Bundles multi-scene HyperFrames project -> strips embedded runtime scripts (so
 * `SealedIframePreviewAdapter.load()` injects `runtimeUrl` + `documentSecret` cleanly) ->
 * injects `<base href="http://127.0.0.1:<port>/api/.../video-motion/preview/">`.
 */
export async function buildMotionPreparedPreviewHtml(
  artifactDir: string,
  previewBaseUrl: string,
): Promise<string> {
  const realDir = fsSync.realpathSync(artifactDir);
  const normalizedBase = previewBaseUrl.endsWith('/') ? previewBaseUrl : `${previewBaseUrl}/`;
  try {
    const bundled = await bundleToSingleHtml(realDir, {
      inlineAssets: false,
      runtime: 'placeholder',
      stampHfIds: true,
      sceneParts: true,
    });
    const stripped = stripEmbeddedRuntimeScripts(bundled);
    return injectTagsAtHeadStart(stripped, `<base href="${normalizedBase}">`);
  } catch {
    const fallbackIndex = await fs
      .readFile(path.join(realDir, 'index.html'), 'utf8')
      .catch(() => '<!doctype html><html><head></head><body></body></html>');
    const stripped = stripEmbeddedRuntimeScripts(fallbackIndex);
    return injectTagsAtHeadStart(stripped, `<base href="${normalizedBase}">`);
  }
}
