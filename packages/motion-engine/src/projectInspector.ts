import fs from 'node:fs/promises';
import path from 'node:path';
import type { MotionInspectResult, MotionLintIssue, MotionVibitMeta } from '@antielement/shared';
import { parseHTMLContent } from '@hyperframes/core/compiler';
import { lintProject } from '@hyperframes/lint';
import {
  editabilityForProvenance,
  parseGsapScript,
  timingMismatches,
} from '@hyperframes/parsers';
import { ManagedToolchainManager } from './toolchainManager.js';
import { runHeadlessVisualSweep } from './visualSweepRunner.js';

export interface MotionProjectInspectInput {
  projectDir: string;
  entryFile?: string;
  visualSweep?: boolean;
  sampleCount?: number;
  at?: number[];
  timestamps?: number[];
  chromePath?: string;
  homeDir?: string;
  signal?: AbortSignal;
}

const IGNORED_SCAN_DIRS = new Set([
  '.git',
  'node_modules',
  '.render-snapshots',
  'renders',
  'releases',
]);

const INERT_XML_NAMESPACES = new Set([
  'http://www.w3.org/2000/svg',
  'http://www.w3.org/1999/xhtml',
  'http://www.w3.org/1999/xlink',
  'http://www.w3.org/XML/1998/namespace',
]);

function toPosixRelative(rootDir: string, targetPath: string): string {
  return path.relative(rootDir, targetPath).split(path.sep).join('/');
}

async function collectProjectSourceFiles(
  rootDir: string,
  extensions: ReadonlySet<string>,
): Promise<string[]> {
  const results: string[] = [];
  const walk = async (dir: string) => {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (IGNORED_SCAN_DIRS.has(entry.name) || entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile() && extensions.has(path.extname(entry.name).toLowerCase())) {
        results.push(full);
      }
    }
  };
  await walk(rootDir);
  results.sort();
  return results;
}

function stripCommentsForUrlScan(content: string, ext: string): string {
  if (ext === '.html' || ext === '.htm') {
    return content.replace(/<!--[\s\S]*?-->/g, '');
  }
  if (ext === '.css' || ext === '.js' || ext === '.mjs') {
    return content.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  }
  return content;
}

/**
 * Scans `.html`, `.css`, and `.js` source files inside `realProjectDir` for unlocalized
 * remote `http://` or `https://` script, stylesheet, font, image, or media URLs that
 * would violate offline `sandbox="allow-scripts"` preview or hermetic Tier B rendering.
 */
export async function scanUnlocalizedRemoteUrls(
  realProjectDir: string,
): Promise<MotionLintIssue[]> {
  const files = await collectProjectSourceFiles(
    realProjectDir,
    new Set(['.html', '.htm', '.css', '.js', '.mjs']),
  );
  const issues: MotionLintIssue[] = [];

  const attrUrlPattern =
    /\b(?:src|href|poster|data-src)\s*=\s*["'](https?:\/\/[^"'\s>]+)["']/gi;
  const cssUrlPattern = /\burl\(\s*["']?(https?:\/\/[^"')\s]+)["']?\s*\)/gi;
  const cssImportPattern = /@import\s+["'](https?:\/\/[^"'\s]+)["']/gi;

  for (const absFile of files) {
    const ext = path.extname(absFile).toLowerCase();
    const raw = await fs.readFile(absFile, 'utf8').catch(() => '');
    const cleaned = stripCommentsForUrlScan(raw, ext);
    const relPath = toPosixRelative(realProjectDir, absFile);
    const foundUrls = new Set<string>();

    for (const pattern of [attrUrlPattern, cssUrlPattern, cssImportPattern]) {
      pattern.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(cleaned)) !== null) {
        const url = match[1]?.trim();
        if (!url || INERT_XML_NAMESPACES.has(url)) continue;
        const prefix = cleaned.slice(Math.max(0, match.index - 24), match.index);
        if (/<a\b[^>]*$/i.test(prefix)) continue;
        foundUrls.add(url);
      }
    }

    for (const url of foundUrls) {
      issues.push({
        code: 'unlocalized_remote_asset',
        severity: 'warning',
        message: `Unlocalized remote URL "${url}" detected in ${relPath}; localize into assets/ for offline preview and hermetic rendering.`,
        filePath: relPath,
      });
    }
  }

  return issues;
}

function unwrapSubCompositionTemplate(html: string): string {
  const match = html.match(/^\s*<template\b[^>]*>([\s\S]*)<\/template>\s*$/i);
  return match?.[1] ? `<!DOCTYPE html><html><body>${match[1]}</body></html>` : html;
}

async function analyzeEditabilityAndCoupling(realProjectDir: string): Promise<{
  summary: MotionInspectResult['editabilitySummary'];
  issues: MotionLintIssue[];
}> {
  const htmlFiles = await collectProjectSourceFiles(realProjectDir, new Set(['.html', '.htm']));
  let directCount = 0;
  let splittableCount = 0;
  let scriptBoundCount = 0;
  const issues: MotionLintIssue[] = [];

  for (const absFile of htmlFiles) {
    const relPath = toPosixRelative(realProjectDir, absFile);
    const rawHtml = await fs.readFile(absFile, 'utf8').catch(() => '');
    if (!rawHtml.trim()) continue;
    const html = unwrapSubCompositionTemplate(rawHtml);

    try {
      const doc = parseHTMLContent(html);
      const mismatchReport = timingMismatches(html);
      const unresolvedSelectors = new Set(mismatchReport.unresolved.map((u) => u.selector));
      const scriptText = Array.from(doc.querySelectorAll('script'))
        .map((s) => s.textContent ?? '')
        .join('\n');
      const gsap = scriptText.trim() ? parseGsapScript(scriptText) : null;
      const animations = gsap?.animations ?? [];
      const compIdMatch = html.match(/data-composition-id=["']([^"']+)["']/);
      const compositionId = compIdMatch?.[1];

      const timedNodes = Array.from(doc.querySelectorAll('[data-start]')).filter(
        (node) => !node.hasAttribute('data-composition-id') || node.hasAttribute('data-composition-src'),
      );

      for (const node of timedNodes) {
        const elId = node.getAttribute('id') ?? node.getAttribute('data-hf-id');
        if (!elId) {
          directCount += 1;
          continue;
        }
        const hfId = node.getAttribute('data-hf-id') ?? elId;
        const selectorsForNode = new Set([
          `#${elId}`,
          `#${hfId}`,
          `[data-hf-id="${hfId}"]`,
        ]);
        const matchingAnims = animations.filter((anim) => {
          const parts = anim.targetSelector
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
          return parts.some((part) => selectorsForNode.has(part));
        });

        const hasUnresolved =
          [...selectorsForNode].some((sel) => unresolvedSelectors.has(sel)) ||
          matchingAnims.some(
            (a) =>
              Boolean(a.durationUnresolved) ||
              typeof a.position === 'string' ||
              editabilityForProvenance(a.provenance) !== 'direct',
          );

        const sharedTween = matchingAnims.find((a) => a.targetSelector.includes(','));

        if (hasUnresolved) {
          scriptBoundCount += 1;
        } else if (sharedTween) {
          splittableCount += 1;
          issues.push({
            code: 'shared_multi_selector_tween',
            severity: 'warning',
            message: `Element "${hfId}" shares multi-selector tween "${sharedTween.targetSelector}" (Level B splittable); split into standalone tweens for Level A timeline dragging.`,
            filePath: relPath,
            compositionId,
            hfId,
          });
        } else {
          directCount += 1;
        }
      }
    } catch {
      // Syntax issues in malformed HTML are reported by `lintProject`
    }
  }

  return {
    summary: { directCount, splittableCount, scriptBoundCount },
    issues,
  };
}

/**
 * Runs static `@hyperframes/lint` (`lintProject`), unlocalized `http(s)://` asset scanning,
 * Level A/B/C editability coupling analysis, and optional headless browser `visualSweep`
 * overflow detection.
 *
 * CRITICAL (Stage 0.5 Finding #8): Always resolves `fs.realpath(options.projectDir)` before
 * invoking `lintProject` so symlinked paths (macOS `/var -> /private/var` or
 * `~/.antielement-design -> ~/.vibit`) never trigger false outside-project errors.
 */
export async function inspectProject(
  options: MotionProjectInspectInput,
): Promise<MotionInspectResult> {
  const realDir = await fs.realpath(options.projectDir);
  const entryFile = options.entryFile ?? 'index.html';
  const absEntryPath = path.join(realDir, entryFile);

  let revision = 1;
  try {
    const metaRaw = await fs.readFile(path.join(realDir, 'motion.vibit.json'), 'utf8');
    const meta = JSON.parse(metaRaw) as Partial<MotionVibitMeta>;
    if (typeof meta.revision === 'number') revision = meta.revision;
  } catch {
    // Standalone HyperFrames folder without vibit sidecar defaults to revision 1
  }

  const [projectLint, remoteUrlIssues, editability] = await Promise.all([
    lintProject(realDir, absEntryPath, undefined, {
      includeMounted: true,
      includeUnmounted: true,
    }),
    scanUnlocalizedRemoteUrls(realDir),
    analyzeEditabilityAndCoupling(realDir),
  ]);

  const issues: MotionLintIssue[] = [];
  for (const fileResult of projectLint.results) {
    const relPath = toPosixRelative(realDir, fileResult.file);
    for (const finding of fileResult.result.findings) {
      issues.push({
        code: finding.code,
        severity: finding.severity,
        message: finding.fixHint ? `${finding.message} (${finding.fixHint})` : finding.message,
        filePath: finding.file
          ? toPosixRelative(realDir, path.resolve(realDir, finding.file))
          : relPath,
        ...(finding.elementId ? { hfId: finding.elementId } : {}),
      });
    }
  }

  issues.push(...remoteUrlIssues, ...editability.issues);

  let visualSweep: MotionInspectResult['visualSweep'];
  if (options.visualSweep) {
    let chromePath = options.chromePath;
    if (!chromePath) {
      const toolchain = new ManagedToolchainManager({ homeDir: options.homeDir });
      const resolved = await toolchain.resolveToolchainBinaries();
      chromePath = resolved.chromePath;
    }

    if (chromePath) {
      visualSweep = await runHeadlessVisualSweep({
        realProjectDir: realDir,
        entryFile,
        chromePath,
        sampleCount: options.sampleCount,
        at: options.at ?? options.timestamps,
        signal: options.signal,
      });
      for (const overflow of visualSweep.overflowDetections) {
        issues.push({
          code: 'visual_layout_overflow',
          severity: 'warning',
          message: overflow.detail,
          compositionId: overflow.compositionId,
          hfId: overflow.hfId,
          timeSec: overflow.timeSec,
        });
      }
    } else {
      visualSweep = { sampledTimesSec: [], overflowDetections: [] };
      issues.push({
        code: 'visual_sweep_skipped_no_browser',
        severity: 'info',
        message: 'Headless browser is not installed; skipped visualSweep layout check.',
      });
    }
  }

  return {
    ok: !issues.some((issue) => issue.severity === 'error'),
    revision,
    issues,
    editabilitySummary: editability.summary,
    ...(visualSweep ? { visualSweep } : {}),
  };
}
