import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseGsapScriptAcornForWrite } from '@hyperframes/core/gsap-parser-acorn';
import { lintProject } from '@hyperframes/lint';
import { stampHfIdsInPlace } from '@hyperframes/parsers';
import { openComposition } from '@hyperframes/sdk';
import type {
  MotionCompositionOutline,
  MotionInspectResult,
  MotionLintIssue,
  MotionLocks,
  MotionPatchOp,
} from '@antielement/shared';
import { normalizeSafeRelPath, StoreError, writeFileAtomic } from '../store/shared.js';
import {
  classifyElementEditability,
  splitSharedMultiSelectorTween,
} from './editabilityAndAst.js';
import type { MotionEngineDriver } from './engineDriver.js';
import {
  createScriptBoundTimingError,
  createSharedTweenSplitRequiredError,
} from './errors.js';
import {
  assertCompositionUnlocked,
  assertElementAndTrackUnlocked,
  assertLockedElementsPreservedInCompositionHtml,
} from './storageAndLocks.js';

const REMOTE_ASSET_URL_RE =
  /\b(?:src|href)\s*=\s*["'](https?:\/\/[^"']+)["']|url\(\s*["']?(https?:\/\/[^"')]+)["']?\s*\)/gi;

export async function scanUnlocalizedRemoteUrls(
  artifactDir: string,
  files: readonly string[],
): Promise<MotionLintIssue[]> {
  const issues: MotionLintIssue[] = [];
  for (const relPath of files) {
    const ext = path.posix.extname(relPath).toLowerCase();
    if (ext !== '.html' && ext !== '.css' && ext !== '.js' && ext !== '.mjs') {
      continue;
    }
    const content = await fs
      .readFile(path.join(artifactDir, ...relPath.split('/')), 'utf8')
      .catch(() => '');
    if (!content) continue;
    REMOTE_ASSET_URL_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = REMOTE_ASSET_URL_RE.exec(content)) !== null) {
      const remoteUrl = match[1] || match[2] || '';
      if (!remoteUrl) continue;
      issues.push({
        code: 'UNLOCALIZED_REMOTE_URL',
        severity: 'warning',
        message: `Unlocalized remote resource "${remoteUrl}" in "${relPath}". Localize under assets/ for deterministic offline rendering.`,
        filePath: relPath,
      });
    }
  }
  return issues;
}

/**
 * Runs fast static `@hyperframes/lint` (normalizing `fs.realpathSync(artifactDir)` first per
 * Stage 0.5 symlink finding!), unlocalized remote URL scanning, Level A/B/C editability audit,
 * and optional headless `visualSweep` via `MotionEngineDriver`.
 */
export async function runMotionInspect(params: {
  artifactDir: string;
  revision: number;
  outline: readonly MotionCompositionOutline[];
  projectFiles: readonly string[];
  driver: MotionEngineDriver;
  visualSweep?: boolean;
  sampleCount?: number;
  timestamps?: number[];
}): Promise<MotionInspectResult> {
  const realDir = fsSync.realpathSync(params.artifactDir);
  const entryPath = path.join(realDir, 'index.html');
  const issues: MotionLintIssue[] = [];

  if (fsSync.existsSync(entryPath)) {
    try {
      const lintRes = await lintProject(realDir, entryPath, { host: 'cli' });
      for (const fileEntry of lintRes.results) {
        const relFile = path.isAbsolute(fileEntry.file)
          ? path.relative(realDir, fileEntry.file).replace(/\\/g, '/')
          : fileEntry.file.replace(/\\/g, '/');
        for (const finding of fileEntry.result.findings) {
          issues.push({
            code: finding.code,
            severity: finding.severity,
            message: finding.message,
            filePath: relFile,
            ...(finding.elementId ? { hfId: finding.elementId } : {}),
          });
        }
      }
    } catch (err) {
      issues.push({
        code: 'HYPERFRAMES_LINT_EXCEPTION',
        severity: 'error',
        message: err instanceof Error ? err.message : String(err),
        filePath: 'index.html',
      });
    }
  } else {
    issues.push({
      code: 'MISSING_ROOT_INDEX_HTML',
      severity: 'error',
      message: 'Root entry file "index.html" is missing from Motion artifact directory.',
      filePath: 'index.html',
    });
  }

  const remoteIssues = await scanUnlocalizedRemoteUrls(realDir, params.projectFiles);
  issues.push(...remoteIssues);

  let directCount = 0;
  let splittableCount = 0;
  let scriptBoundCount = 0;

  for (const comp of params.outline) {
    for (const clip of comp.clips) {
      if (clip.editability === 'direct') {
        directCount += 1;
      } else if (clip.editability === 'splittable') {
        splittableCount += 1;
        issues.push({
          code: 'SHARED_MULTI_SELECTOR_TWEEN',
          severity: 'warning',
          message: `Clip "${clip.label}" (${clip.hfId}) in "${comp.compositionId}" shares multi-selector tween(s) [${(clip.animationsLeftBehind ?? []).join(', ')}]. Split into standalone tweens for Level A direct timeline dragging.`,
          filePath: comp.filePath,
          compositionId: comp.compositionId,
          hfId: clip.hfId,
        });
      } else {
        scriptBoundCount += 1;
      }
    }
  }

  let visualSweepResult: MotionInspectResult['visualSweep'];
  if (params.visualSweep) {
    const engineInspect = await params.driver.inspectProject({
      projectDir: realDir,
      visualSweep: true,
      sampleCount: params.sampleCount,
      timestamps: params.timestamps,
    });
    for (const extraIssue of engineInspect.issues ?? []) {
      const duplicate = issues.some(
        (existing) =>
          existing.code === extraIssue.code &&
          existing.filePath === extraIssue.filePath &&
          existing.message === extraIssue.message,
      );
      if (!duplicate) {
        issues.push(extraIssue);
      }
    }
    visualSweepResult = engineInspect.visualSweep;
  }

  const hasError = issues.some((i) => i.severity === 'error');
  return {
    ok: !hasError,
    revision: params.revision,
    issues,
    editabilitySummary: {
      directCount,
      splittableCount,
      scriptBoundCount,
    },
    ...(visualSweepResult ? { visualSweep: visualSweepResult } : {}),
  };
}

function findCompositionForPatch(
  outline: readonly MotionCompositionOutline[],
  compositionIdOrPath: string,
): MotionCompositionOutline {
  const clean = compositionIdOrPath.trim();
  const match = outline.find(
    (c) => c.compositionId === clean || c.filePath === clean,
  );
  if (!match) {
    throw new StoreError(
      404,
      `Motion composition "${clean}" was not found in artifact.`,
      'COMPOSITION_NOT_FOUND',
    );
  }
  return match;
}

function extractPrimaryScript(html: string): string {
  const regex = /<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
  const blocks: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = regex.exec(html)) !== null) {
    if (match[1]?.trim()) blocks.push(match[1]);
  }
  return blocks.find((b) => b.includes('gsap.timeline')) ?? blocks.join('\n');
}

function resolveTargetElementInComp(
  comp: Awaited<ReturnType<typeof openComposition>>,
  hfId: string,
) {
  const direct = comp.getElement(hfId);
  if (direct) return direct;
  const byDomId = comp
    .getElements()
    .find((el) => el.attributes.id === hfId || el.id === hfId || el.scopedId.endsWith(`/${hfId}`));
  return byDomId ?? null;
}

export async function applyMotionPatchOperations(params: {
  artifactDir: string;
  patches: readonly MotionPatchOp[];
  outline: readonly MotionCompositionOutline[];
  motionLocks: MotionLocks;
}): Promise<{ touchedFiles: string[]; patchSummaries: Array<{ op: string; summary: string }> }> {
  const { artifactDir, patches, outline, motionLocks } = params;
  if (!Array.isArray(patches) || patches.length === 0) {
    throw new StoreError(400, 'Motion PATCH request requires a non-empty "patches" array.');
  }

  // Cache in-flight HTML per composition file so multiple patches in one request compose cleanly
  const htmlCache = new Map<string, string>();
  const readCompHtml = async (relPath: string): Promise<string> => {
    const cached = htmlCache.get(relPath);
    if (cached !== undefined) return cached;
    const disk = await fs.readFile(path.join(artifactDir, ...relPath.split('/')), 'utf8');
    htmlCache.set(relPath, disk);
    return disk;
  };

  const patchSummaries: Array<{ op: string; summary: string }> = [];

  for (const patch of patches) {
    if (!patch || typeof patch !== 'object' || typeof patch.op !== 'string') {
      throw new StoreError(400, 'Each motion patch must include a valid "op" string.');
    }

    if (patch.op === 'replace-composition-file') {
      const safeRel = normalizeSafeRelPath(patch.filePath, 'Composition file path');
      if (
        safeRel !== 'index.html' &&
        !(safeRel.startsWith('compositions/') && safeRel.endsWith('.html'))
      ) {
        throw new StoreError(
          400,
          `replace-composition-file target "${safeRel}" must be index.html or compositions/*.html.`,
        );
      }
      if (typeof patch.html !== 'string' || !patch.html.trim()) {
        throw new StoreError(400, 'replace-composition-file requires non-empty "html".');
      }
      const existingComp = outline.find((c) => c.filePath === safeRel);
      const compId = existingComp?.compositionId ?? path.posix.basename(safeRel, '.html');
      assertCompositionUnlocked(compId, safeRel, motionLocks);

      const stamped = stampHfIdsInPlace(patch.html);
      if (existingComp) {
        const prevHtml = await readCompHtml(safeRel);
        await assertLockedElementsPreservedInCompositionHtml({
          compositionId: compId,
          previousHtml: prevHtml,
          nextHtml: stamped,
          motionLocks,
        });
      }
      htmlCache.set(safeRel, stamped);
      patchSummaries.push({
        op: patch.op,
        summary: `Replaced composition file ${safeRel}`,
      });
      continue;
    }

    const compOutline = findCompositionForPatch(outline, patch.compositionId);
    assertCompositionUnlocked(compOutline.compositionId, compOutline.filePath, motionLocks);

    const currentHtml = await readCompHtml(compOutline.filePath);
    const comp = await openComposition(currentHtml, { history: false });
    try {
      const targetEl = resolveTargetElementInComp(comp, patch.hfId);
      if (!targetEl) {
        throw new StoreError(
          404,
          `Element "${patch.hfId}" was not found in composition "${compOutline.compositionId}".`,
          'ELEMENT_NOT_FOUND',
        );
      }
      const targetId = targetEl.scopedId;
      assertElementAndTrackUnlocked(
        compOutline.compositionId,
        targetEl.id,
        targetEl.trackIndex,
        motionLocks,
      );
      if (targetId !== targetEl.id) {
        assertElementAndTrackUnlocked(
          compOutline.compositionId,
          targetId,
          targetEl.trackIndex,
          motionLocks,
        );
      }

      if (patch.op === 'set-text') {
        if (typeof patch.text !== 'string') {
          throw new StoreError(400, 'set-text requires string "text".');
        }
        comp.setText(targetId, patch.text);
        patchSummaries.push({
          op: patch.op,
          summary: `Updated text on ${patch.hfId} in ${compOutline.compositionId}`,
        });
      } else if (patch.op === 'split-animations') {
        const rawScript = extractPrimaryScript(comp.serialize());
        const parsedForWrite = rawScript ? parseGsapScriptAcornForWrite(rawScript) : null;
        const classification = classifyElementEditability({
          comp,
          parsedForWrite,
          rawScript,
          el: targetEl,
        });
        if (classification.editability === 'script-bound') {
          throw createScriptBoundTimingError({
            compositionId: compOutline.compositionId,
            hfId: patch.hfId,
            reason: classification.editabilityReason,
            animationsLeftBehind: classification.animationsLeftBehind,
          });
        }
        for (const animId of classification.animationsLeftBehind ?? []) {
          splitSharedMultiSelectorTween(comp, animId);
        }
        patchSummaries.push({
          op: patch.op,
          summary: `Split shared animations for ${patch.hfId} in ${compOutline.compositionId}`,
        });
      } else if (patch.op === 'set-timing') {
        if (patch.trackIndex !== undefined) {
          assertElementAndTrackUnlocked(
            compOutline.compositionId,
            targetEl.id,
            patch.trackIndex,
            motionLocks,
          );
        }
        const rawScript = extractPrimaryScript(comp.serialize());
        const parsedForWrite = rawScript ? parseGsapScriptAcornForWrite(rawScript) : null;
        const classification = classifyElementEditability({
          comp,
          parsedForWrite,
          rawScript,
          el: targetEl,
        });

        if (classification.editability === 'script-bound') {
          throw createScriptBoundTimingError({
            compositionId: compOutline.compositionId,
            hfId: patch.hfId,
            reason: classification.editabilityReason,
            animationsLeftBehind: classification.animationsLeftBehind,
          });
        }

        if (
          classification.editability === 'splittable' &&
          (classification.animationsLeftBehind?.length ?? 0) > 0
        ) {
          if (patch.splitSharedTween !== true) {
            throw createSharedTweenSplitRequiredError({
              compositionId: compOutline.compositionId,
              hfId: patch.hfId,
              animationsLeftBehind: classification.animationsLeftBehind!,
            });
          }
          for (const animId of classification.animationsLeftBehind!) {
            splitSharedMultiSelectorTween(comp, animId);
          }
        }

        comp.setTiming(targetId, {
          ...(patch.startSec !== undefined ? { start: patch.startSec } : {}),
          ...(patch.durationSec !== undefined ? { duration: patch.durationSec } : {}),
          ...(patch.trackIndex !== undefined ? { trackIndex: patch.trackIndex } : {}),
        });
        patchSummaries.push({
          op: patch.op,
          summary: `Retimed ${patch.hfId} in ${compOutline.compositionId} (start=${patch.startSec ?? targetEl.start ?? 0}s, duration=${patch.durationSec ?? targetEl.duration ?? 'unchanged'})`,
        });
      } else if (patch.op === 'replace-media') {
        if (typeof patch.mediaSrc !== 'string' || !patch.mediaSrc.trim()) {
          throw new StoreError(400, 'replace-media requires non-empty "mediaSrc".');
        }
        if (/^https?:\/\//i.test(patch.mediaSrc.trim()) || patch.mediaSrc.includes('\0')) {
          throw new StoreError(
            400,
            'replace-media "mediaSrc" must be a local project-relative asset path.',
          );
        }
        comp.setAttribute(targetId, 'src', patch.mediaSrc.trim());
        if (patch.trimStartSec !== undefined) {
          comp.setAttribute(targetId, 'data-media-start', String(patch.trimStartSec));
        }
        if (patch.durationSec !== undefined) {
          comp.setTiming(targetId, { duration: patch.durationSec });
        }
        patchSummaries.push({
          op: patch.op,
          summary: `Replaced media on ${patch.hfId} in ${compOutline.compositionId} -> ${patch.mediaSrc.trim()}`,
        });
      } else if (patch.op === 'set-audio') {
        if (patch.volume !== undefined) {
          if (typeof patch.volume !== 'number' || !Number.isFinite(patch.volume) || patch.volume < 0) {
            throw new StoreError(400, 'set-audio "volume" must be a non-negative number.');
          }
          comp.setAttribute(targetId, 'data-volume', String(patch.volume));
        }
        if (patch.muted !== undefined) {
          comp.setAttribute(targetId, 'muted', patch.muted ? '' : null);
          comp.setAttribute(targetId, 'data-muted', patch.muted ? 'true' : null);
        }
        if (patch.fadeInSec !== undefined) {
          comp.setAttribute(targetId, 'data-fade-in', String(patch.fadeInSec));
        }
        if (patch.fadeOutSec !== undefined) {
          comp.setAttribute(targetId, 'data-fade-out', String(patch.fadeOutSec));
        }
        patchSummaries.push({
          op: patch.op,
          summary: `Updated audio settings on ${patch.hfId} in ${compOutline.compositionId}`,
        });
      } else if (patch.op === 'set-style') {
        if (!patch.styles || typeof patch.styles !== 'object' || Array.isArray(patch.styles)) {
          throw new StoreError(400, 'set-style requires a "styles" record.');
        }
        comp.setStyle(targetId, patch.styles);
        patchSummaries.push({
          op: patch.op,
          summary: `Updated styles on ${patch.hfId} in ${compOutline.compositionId}`,
        });
      } else {
        throw new StoreError(400, `Unsupported Motion patch op "${String((patch as { op?: unknown }).op)}".`);
      }

      htmlCache.set(compOutline.filePath, stampHfIdsInPlace(comp.serialize()));
    } finally {
      comp.dispose();
    }
  }

  const touchedFiles = Array.from(htmlCache.keys()).sort();
  for (const relPath of touchedFiles) {
    await writeFileAtomic(
      path.join(artifactDir, ...relPath.split('/')),
      htmlCache.get(relPath)!,
    );
  }

  return { touchedFiles, patchSummaries };
}
