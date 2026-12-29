import { buildLockedGlyphChecker } from '@antielement/shared';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { getArtifactDir } from '@antielement/shared';
import {
  compileFontFromGrid,
  inferStyleMetrics,
  prepareFontGrid,
  type BuiltinSkeletonId,
  type CharsetPreset,
  type CompiledGlyphRecord,
  type FontGridMode,
  type GridSpec,
} from '@antielement/font-forge';
import { StoreError, withProjectLock, writeFileAtomic } from '../store.js';
import {
  assertSafeIdOrBadRequest,
  loadOrInitDomainArtifactMeta,
  readDomainPayloadOrDefault,
  readExtendedArtifactLocks,
  saveDomainPayloadAndMeta,
  sha256Hex,
} from './artifactStorage.js';
import type { FontSpecimenConfig, FontStyleEntry } from './contractTypes.js';
import {
  buildFontArtifactSummary,
  createDefaultFontPayload,
  exportFontPackZip,
  importFontBinaryToPayload,
  loadStyleGlyphArchive,
  maskLockedCellsInGridImage,
  slugifyFontStem,
} from './fontArtifactHelpers.js';

export { buildFontArtifactSummary };

type Body = Record<string, unknown>;

export async function handleFontArtifactOp(
  projectId: string,
  artifactId: string,
  op: string,
  body: Body = {},
  homeDir?: string,
) {
  const resolvedOp = (op || (typeof body.op === 'string' ? body.op : '')).trim();

  return withProjectLock(projectId, homeDir, async () => {
    const isReadOnly = resolvedOp === 'export' || resolvedOp === 'get';
    const manifestCtx = await loadOrInitDomainArtifactMeta(projectId, artifactId, 'font', {
      homeDir,
      defaultTitle: typeof body.title === 'string' ? body.title : undefined,
      requireUnlocked: !isReadOnly,
      createIfMissing: !isReadOnly,
    });
    const artifactDir = getArtifactDir(projectId, artifactId, homeDir);
    const payload = await readDomainPayloadOrDefault(
      projectId,
      artifactId,
      'font',
      () => createDefaultFontPayload(manifestCtx.meta.title || 'Custom Display'),
      homeDir,
    );

    switch (resolvedOp) {
      case 'prepare': {
        const rawJobId = typeof body.jobId === 'string' ? body.jobId.trim() : '';
        const jobId =
          rawJobId || `forge_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
        assertSafeIdOrBadRequest(jobId, 'jobId');

        let fontBuffer: Uint8Array | undefined;
        if (typeof body.fontBase64 === 'string' && body.fontBase64.trim()) {
          const cleanB64 = body.fontBase64.replace(/^data:[^;]+;base64,/, '').trim();
          fontBuffer = Buffer.from(cleanB64, 'base64');
        }

        let prepared;
        try {
          prepared = await prepareFontGrid({
            skeletonPreset: body.skeletonPreset as BuiltinSkeletonId | undefined,
            fontPath:
              typeof body.fontPath === 'string' ? body.fontPath.trim() || undefined : undefined,
            fontBuffer,
            ttcIndex: typeof body.ttcIndex === 'number' ? body.ttcIndex : undefined,
            weight: typeof body.weight === 'number' ? body.weight : undefined,
            charsetPreset: body.charsetPreset as CharsetPreset | undefined,
            customText: typeof body.customText === 'string' ? body.customText : undefined,
            mode: body.mode as FontGridMode | undefined,
            styleBrief: typeof body.styleBrief === 'string' ? body.styleBrief : undefined,
            allowCommercialRisk: body.allowCommercialRisk === true,
          });
        } catch (err) {
          throw new StoreError(400, err instanceof Error ? err.message : String(err));
        }

        const jobDir = path.join(artifactDir, 'jobs', jobId);
        const gridInputPath = path.join(jobDir, 'grid_input.png');
        const gridSpecPath = path.join(jobDir, 'grid_spec.json');
        const promptPath = path.join(jobDir, 'prompt.txt');

        await Promise.all([
          writeFileAtomic(gridInputPath, prepared.pngBuffer),
          writeFileAtomic(gridSpecPath, JSON.stringify(prepared.gridSpec, null, 2) + '\n'),
          writeFileAtomic(promptPath, prepared.promptTemplate + '\n'),
        ]);

        if (manifestCtx.isNew) {
          await saveDomainPayloadAndMeta(manifestCtx, payload, buildFontArtifactSummary(payload), homeDir);
        }
        return {
          projectId,
          artifactId,
          jobId,
          mode: prepared.gridSpec.mode,
          aspectRatio: prepared.gridSpec.geometry.aspectRatio,
          chars: prepared.gridSpec.chars,
          gridInputPath,
          gridImageBase64: prepared.pngBuffer.toString('base64'),
          gridSpecPath,
          promptPath,
          promptTemplate: prepared.promptTemplate,
          missingSkeletonChars: prepared.missingSkeletonChars,
          licenseAudit: prepared.gridSpec.skeleton.licenseAudit,
          createdAt: new Date().toISOString(),
        };
      }

      case 'compile': {
        const jobId = typeof body.jobId === 'string' ? body.jobId.trim() : '';
        assertSafeIdOrBadRequest(jobId, 'jobId');

        const familyName =
          (typeof body.familyName === 'string' ? body.familyName.trim() : '') ||
          payload.family ||
          manifestCtx.meta.title ||
          'Custom Display';

        const jobDir = path.join(artifactDir, 'jobs', jobId);
        let gridSpec: GridSpec;
        try {
          gridSpec = JSON.parse(
            await fs.readFile(path.join(jobDir, 'grid_spec.json'), 'utf8'),
          ) as GridSpec;
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
            throw new StoreError(
              404,
              `Font forge job "${jobId}" not found in artifact "${artifactId}".`,
            );
          }
          throw new StoreError(400, `Failed to read grid_spec.json for job "${jobId}".`);
        }

        let gridImageBuffer: Buffer;
        if (typeof body.gridImageBase64 === 'string' && body.gridImageBase64.trim()) {
          const cleanB64 = body.gridImageBase64.replace(/^data:[^;]+;base64,/, '').trim();
          gridImageBuffer = Buffer.from(cleanB64, 'base64');
        } else if (typeof body.gridImagePath === 'string' && body.gridImagePath.trim()) {
          gridImageBuffer = await fs.readFile(path.resolve(body.gridImagePath.trim()));
        } else {
          throw new StoreError(400, 'Either gridImageBase64 or gridImagePath is required.');
        }

        const explicitStyleId = typeof body.styleId === 'string' ? body.styleId.trim() : undefined;
        const byId = explicitStyleId ? payload.styles.find(s => s.id === explicitStyleId) : undefined;
        if (explicitStyleId && !byId) {
          throw new StoreError(404, `Font style "${explicitStyleId}" does not exist.`);
        }
        const requestedName = typeof body.styleName === 'string' ? body.styleName.trim() : '';
        const styleMetrics = inferStyleMetrics(
          requestedName || byId?.styleName,
          typeof body.weightClass === 'number'
            ? body.weightClass
            : typeof body.weight === 'number'
              ? body.weight
              : byId?.weight,
        );
        const matchesStyle = (s: FontStyleEntry) =>
          s.styleName.toLowerCase() === styleMetrics.resolvedStyleName.toLowerCase() &&
          s.weight === styleMetrics.weightClass &&
          s.cssStyle === styleMetrics.cssStyle;
        if (byId && !matchesStyle(byId)) {
          throw new StoreError(409, 'The requested metrics do not match the selected font style.', 'VERSION_CONFLICT');
        }
        const existingStyle = byId ?? payload.styles.find(matchesStyle);
        const styleName = existingStyle?.styleName ?? styleMetrics.resolvedStyleName;
        const mergeMode =
          body.mergeMode === 'replace' || body.mergeMode === 'merge' ? body.mergeMode : 'auto';

        const locks = await readExtendedArtifactLocks(projectId, artifactId, homeDir);
        const { isStyleLocked, isCharLocked } = buildLockedGlyphChecker(locks.items, styleName);
        if (isStyleLocked) {
          throw new StoreError(
            423,
            `Font style "${styleName}" is locked and cannot be recompiled.`,
            'ITEM_LOCKED',
          );
        }

        const existingLockedChars = (existingStyle?.coveredChars ?? []).filter(isCharLocked);

        if (mergeMode === 'replace') {
          const targetedLocked = Array.from(
            new Set([...existingLockedChars, ...gridSpec.chars.filter(isCharLocked)]),
          );
          if (targetedLocked.length > 0) {
            throw new StoreError(
              423,
              `Cannot replace font style "${styleName}" because glyph(s) [${targetedLocked.join(', ')}] are locked.`,
              'ITEM_LOCKED',
            );
          }
        } else if (mergeMode === 'merge' && !existingStyle) {
          throw new StoreError(
            404,
            `Cannot merge into font style "${styleName}" because it does not exist yet.`,
          );
        }

        let baseGlyphs: CompiledGlyphRecord[] | undefined;
        let effectiveGridImage = gridImageBuffer;
        const preservedLockedChars: string[] = [];

        if (mergeMode !== 'replace' && existingStyle) {
          const gridCharSet = new Set(gridSpec.chars);
          const hasOutsideChars = existingStyle.coveredChars.some((ch) => !gridCharSet.has(ch));
          const shouldMerge =
            mergeMode === 'merge' || hasOutsideChars || existingLockedChars.length > 0;

          if (shouldMerge) {
            if (!existingStyle.glyphsFile && existingLockedChars.length > 0) {
              throw new StoreError(
                423,
                `Style "${styleName}" is an imported binary font with locked glyphs [${existingLockedChars.join(', ')}] and cannot be overwritten.`,
                'ITEM_LOCKED',
              );
            }
            if (existingStyle.glyphsFile || mergeMode === 'merge') {
              baseGlyphs = await loadStyleGlyphArchive(artifactDir, existingStyle);
            }
          }

          if (baseGlyphs && existingLockedChars.length > 0) {
            const baseCharSet = new Set(
              baseGlyphs.filter((g) => !g.synthesized && g.d.trim().length > 0).map((g) => g.char),
            );
            const lockedIndices = new Set<number>();
            gridSpec.chars.forEach((ch, idx) => {
              if (isCharLocked(ch) && baseCharSet.has(ch)) {
                lockedIndices.add(idx);
                preservedLockedChars.push(ch);
              }
            });
            if (lockedIndices.size === gridSpec.chars.length) {
              throw new StoreError(
                423,
                `All characters in this grid [${preservedLockedChars.join(', ')}] are locked.`,
                'ITEM_LOCKED',
              );
            }
            if (lockedIndices.size > 0) {
              effectiveGridImage = maskLockedCellsInGridImage(
                gridImageBuffer,
                gridSpec,
                lockedIndices,
              );
            }
          }
        }

        let compiled;
        try {
          compiled = await compileFontFromGrid({
            familyName,
            styleName,
            weightClass: styleMetrics.weightClass,
            gridSpec,
            gridImageBuffer: effectiveGridImage,
            baseGlyphs,
            mapLowercaseToUppercase:
              typeof body.mapLowercaseToUppercase === 'boolean'
                ? body.mapLowercaseToUppercase
                : undefined,
            synthesizePunctuation:
              typeof body.synthesizePunctuation === 'boolean'
                ? body.synthesizePunctuation
                : undefined,
            styleSummary: typeof body.styleSummary === 'string' ? body.styleSummary : undefined,
          });
        } catch (err) {
          throw new StoreError(400, err instanceof Error ? err.message : String(err));
        }

        const preservedSet = new Set(preservedLockedChars);
        const filteredWarnings = compiled.warnings.filter(
          (w) =>
            !Array.from(preservedSet).some((ch) =>
              w.includes(`Glyph "${ch}" produced 0 contours`),
            ),
        );
        if (preservedLockedChars.length > 0) {
          filteredWarnings.push(
            `Preserved locked glyph(s) from base revision: ${preservedLockedChars.join(', ')}.`,
          );
        }

        const slug = slugifyFontStem(compiled.familyName, compiled.styleName);
        const revision = sha256Hex(
          Buffer.concat([compiled.ttfBuffer, Buffer.from(compiled.licenseText, 'utf8')]),
        ).slice(0, 8);

        const filesDir = path.join(artifactDir, 'files');
        const woff2File = `${slug}-${revision}.woff2`;
        const ttfFile = `${slug}-${revision}.ttf`;
        const glyphsFile = `glyphs-${slug}-${revision}.json`;
        const licenseFile = `LICENSE-${slug}-${revision}.txt`;
        const reportPath = path.join(jobDir, `compile_report-${slug}-${revision}.json`);

        const now = new Date().toISOString();
        const skeletonFamily =
          compiled.activeSources.length > 0
            ? Array.from(new Set(compiled.activeSources.map((s) => s.fontFamily))).join(' + ')
            : gridSpec.skeleton.fontFamily;

        await Promise.all([
          writeFileAtomic(path.join(filesDir, woff2File), compiled.woff2Buffer),
          writeFileAtomic(path.join(filesDir, ttfFile), compiled.ttfBuffer),
          writeFileAtomic(
            path.join(filesDir, glyphsFile),
            JSON.stringify(compiled.compiledGlyphs) + '\n',
          ),
          writeFileAtomic(path.join(filesDir, licenseFile), compiled.licenseText),
          writeFileAtomic(
            reportPath,
            JSON.stringify(
              {
                jobId,
                revision,
                familyName: compiled.familyName,
                styleName: compiled.styleName,
                weightClass: compiled.weightClass,
                cssStyle: compiled.cssStyle,
                coveredChars: compiled.coveredChars,
                preservedLockedChars,
                warnings: filteredWarnings,
                updatedAt: now,
              },
              null,
              2,
            ) + '\n',
          ),
        ]);

        const nextEntry: FontStyleEntry = {
          id: existingStyle?.id ?? `style_${crypto.randomUUID().slice(0, 8)}`,
          styleName: compiled.styleName,
          weight: compiled.weightClass,
          cssStyle: compiled.cssStyle,
          woff2File,
          ttfFile,
          mimeType: 'font/woff2',
          glyphsFile,
          licenseFile,
          coveredChars: compiled.coveredChars,
          totalGlyphCount: compiled.coveredChars.length,
          forgeJobId: jobId,
          revision,
          skeletonFamily,
          licenseStatus: gridSpec.skeleton.licenseAudit.status,
          detectedLicense: gridSpec.skeleton.licenseAudit.detectedLicense,
          licenseAudit: gridSpec.skeleton.licenseAudit,
          warnings: filteredWarnings,
          updatedAt: now,
        };

        payload.family = compiled.familyName;
        if (existingStyle) {
          payload.styles[payload.styles.indexOf(existingStyle)] = nextEntry;
        } else {
          payload.styles.push(nextEntry);
        }

        const summary = buildFontArtifactSummary(payload);
        await saveDomainPayloadAndMeta(manifestCtx, payload, summary, homeDir, 'verified-font-merge');

        return {
          projectId,
          artifactId,
          jobId,
          revision,
          style: nextEntry,
          preservedLockedChars,
          warnings: filteredWarnings,
          summary,
          payload,
        };
      }

      case 'import-file': {
        const locks = await readExtendedArtifactLocks(projectId, artifactId, homeDir);
        const { style, licenseAudit } = await importFontBinaryToPayload({
          artifactDir,
          payload,
          locks,
          body,
        });
        const summary = buildFontArtifactSummary(payload);
        await saveDomainPayloadAndMeta(manifestCtx, payload, summary, homeDir);
        return { style, licenseAudit, summary, payload };
      }

      case 'update-specimen': {
        if (typeof body.family === 'string' && body.family.trim()) {
          payload.family = body.family.trim();
        }
        if (
          body.fallback === 'sans-serif' ||
          body.fallback === 'serif' ||
          body.fallback === 'monospace'
        ) {
          payload.fallback = body.fallback;
        }

        const patch = (
          body.specimen && typeof body.specimen === 'object' ? body.specimen : body
        ) as Partial<FontSpecimenConfig>;

        if (typeof patch.fontSize === 'number' && Number.isFinite(patch.fontSize)) {
          payload.specimen.fontSize = Math.max(18, Math.min(108, Math.round(patch.fontSize)));
        }
        if (typeof patch.sampleText === 'string') {
          payload.specimen.sampleText = patch.sampleText.slice(0, 1000);
        }
        if (Array.isArray(patch.waterfallSizes) && patch.waterfallSizes.length > 0) {
          const validSizes = patch.waterfallSizes
            .filter((n): n is number => typeof n === 'number' && Number.isFinite(n))
            .map((n) => Math.max(8, Math.min(240, Math.round(n))));
          if (validSizes.length > 0) payload.specimen.waterfallSizes = validSizes.slice(0, 12);
        }
        if (typeof patch.letterSpacing === 'number' && Number.isFinite(patch.letterSpacing)) {
          payload.specimen.letterSpacing = Math.max(-0.5, Math.min(2, patch.letterSpacing));
        }
        if (typeof patch.lineHeight === 'number' && Number.isFinite(patch.lineHeight)) {
          payload.specimen.lineHeight = Math.max(0.7, Math.min(3, patch.lineHeight));
        }

        const summary = buildFontArtifactSummary(payload);
        await saveDomainPayloadAndMeta(manifestCtx, payload, summary, homeDir);
        return { specimen: payload.specimen, summary, payload };
      }

      case 'export':
        return exportFontPackZip(artifactDir, payload);

      case 'get':
        return { payload, summary: buildFontArtifactSummary(payload) };

      default:
        throw new StoreError(404, `Unknown font artifact operation "${resolvedOp}".`);
    }
  });
}
