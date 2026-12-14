import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import {
  compileFontFromGrid,
  inferStyleMetrics,
  prepareFontGrid,
  type CompiledGlyphRecord,
  type GridSpec,
} from '@antielement/font-forge';
import {
  assertSafeId,
  getFontForgeJobDir,
  type AiHostId,
  type CompileFontFromGridRequest,
  type CompileFontFromGridResult,
  type PrepareFontGridRequest,
  type PrepareFontGridResult,
  type WorkspaceFontEntry,
  type WorkspaceFontForgeMeta,
  type WorkspaceFontScope,
} from '@antielement/shared';
import {
  getProjectManifest,
  injectWorkspaceFonts,
  listWorkspaceFonts,
  readWorkspaceFontBinary,
  StoreError,
} from './store.js';

/**
 * Generates an ASCII-safe, collision-free file stem that uniquely distinguishes
 * non-ASCII / Chinese font names (e.g. "晨雾" vs "山海") and style variants.
 */
function slugifyFontName(familyName: string, styleName?: string): string {
  const famTrim = familyName.trim();
  const styleTrim = styleName?.trim() ?? '';
  const combined =
    styleTrim && styleTrim.toLowerCase() !== 'regular' ? `${famTrim}-${styleTrim}` : famTrim;
  const ascii = combined
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 44);
  const hasNonAscii = /[^\x20-\x7e]/.test(combined);
  if (!ascii || hasNonAscii) {
    const hash = crypto
      .createHash('sha256')
      .update(`${famTrim.toLowerCase()}\0${styleTrim.toLowerCase() || 'regular'}`)
      .digest('hex')
      .slice(0, 8);
    return ascii ? `${ascii}-${hash}` : `font-${hash}`;
  }
  return ascii;
}

function summarizeCharset(
  mode: 'latin' | 'cjk',
  chars: string[],
  hasMixedCjkAndLatin = false,
): string {
  if (hasMixedCjkAndLatin) {
    return `${chars.length} glyphs`;
  }
  if (mode === 'cjk') {
    return `${chars.length} CJK`;
  }
  const set = new Set(chars);
  const hasUpper = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].every((c) => set.has(c));
  const hasLower = [...'abcdefghijklmnopqrstuvwxyz'].every((c) => set.has(c));
  if (hasUpper && hasLower) {
    return `A–z (${chars.length})`;
  }
  if (hasUpper) {
    return chars.length > 26 ? `A–Z (${chars.length})` : 'A–Z';
  }
  if (hasLower) {
    return chars.length > 26 ? `a–z (${chars.length})` : 'a–z';
  }
  return `${chars.length} glyphs`;
}

function inferImageExt(buf: Buffer, fallbackPath?: string): string {
  if (buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return '.png';
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xd8) {
    return '.jpg';
  }
  const ext = fallbackPath ? path.extname(fallbackPath).toLowerCase() : '';
  return ext === '.png' ? '.png' : '.jpg';
}

async function writeAtomic(filePath: string, data: Buffer | string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  await fs.writeFile(tmp, data);
  await fs.rename(tmp, filePath);
}

/**
 * Prepares an aligned cyan/pink glyph skeleton grid PNG + GridSpec + copyright-safe prompt template
 * under `~/.antielement-design/projects/<projectId>/fonts/_forge/<jobId>/`.
 */
export async function prepareProjectFontGrid(
  projectId: string,
  input: PrepareFontGridRequest,
  homeDir?: string,
): Promise<PrepareFontGridResult> {
  await getProjectManifest(projectId, homeDir);

  const rawJobId = input?.jobId?.trim();
  const jobId =
    rawJobId ||
    `forge_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
  try {
    assertSafeId(jobId, 'jobId');
  } catch (err) {
    throw new StoreError(400, err instanceof Error ? err.message : 'Invalid jobId');
  }

  let prepared;
  try {
    prepared = await prepareFontGrid({
      skeletonPreset: input.skeletonPreset,
      fontPath: input.fontPath?.trim() || undefined,
      ttcIndex: input.ttcIndex,
      weight: input.weight,
      charsetPreset: input.charsetPreset,
      customText: input.customText,
      mode: input.mode,
      styleBrief: input.styleBrief,
      allowCommercialRisk: input.allowCommercialRisk,
    });
  } catch (err) {
    throw new StoreError(400, err instanceof Error ? err.message : String(err));
  }

  const jobDir = getFontForgeJobDir(projectId, jobId, homeDir);
  const gridInputPath = path.join(jobDir, 'grid_input.png');
  const gridSpecPath = path.join(jobDir, 'grid_spec.json');
  const promptPath = path.join(jobDir, 'prompt.txt');

  await fs.mkdir(jobDir, { recursive: true });
  await Promise.all([
    writeAtomic(gridInputPath, prepared.pngBuffer),
    writeAtomic(gridSpecPath, JSON.stringify(prepared.gridSpec, null, 2) + '\n'),
    writeAtomic(promptPath, prepared.promptTemplate + '\n'),
  ]);

  return {
    projectId,
    jobId,
    mode: prepared.gridSpec.mode,
    aspectRatio: prepared.gridSpec.geometry.aspectRatio,
    chars: prepared.gridSpec.chars,
    gridInputPath,
    gridSpecPath,
    promptPath,
    promptTemplate: prepared.promptTemplate,
    missingSkeletonChars: prepared.missingSkeletonChars,
    licenseAudit: prepared.gridSpec.skeleton.licenseAudit,
    createdAt: new Date().toISOString(),
  };
}

async function loadSavedForgeGlyphs(
  projectId: string,
  entry: WorkspaceFontEntry,
  homeDir?: string,
): Promise<CompiledGlyphRecord[] | null> {
  if (!entry.forge?.jobId || !entry.forge?.glyphsFile) {
    return null;
  }
  if (path.posix.basename(entry.forge.glyphsFile) !== entry.forge.glyphsFile) {
    return null;
  }
  try {
    const prevJobDir = getFontForgeJobDir(projectId, entry.forge.jobId, homeDir);
    const raw = await fs.readFile(path.join(prevJobDir, entry.forge.glyphsFile), 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as CompiledGlyphRecord[]) : null;
  } catch {
    return null;
  }
}

/**
 * Compiles a generated grid image (PNG/JPEG) into immutable revisioned `.ttf` + `.woff2` +
 * `LICENSE-OFL-DERIVED.txt` + `glyphs.json` inside the forge job directory.
 * Supports automatic multi-batch merging (e.g. `latin-upper` then `latin-lower`, or CJK 16 + 16)
 * and hot-reloading workspace injection with content-hashed filenames & URLs.
 */
export async function compileProjectFontFromGrid(
  projectId: string,
  input: CompileFontFromGridRequest,
  opts?: { host?: AiHostId; homeDir?: string },
): Promise<CompileFontFromGridResult> {
  const homeDir = opts?.homeDir;
  await getProjectManifest(projectId, homeDir);

  const jobId = input?.jobId?.trim();
  if (!jobId) {
    throw new StoreError(400, 'jobId is required.');
  }
  try {
    assertSafeId(jobId, 'jobId');
  } catch (err) {
    throw new StoreError(400, err instanceof Error ? err.message : 'Invalid jobId');
  }

  const familyName = input?.familyName?.trim();
  if (!familyName) {
    throw new StoreError(400, 'familyName is required.');
  }
  const styleName = (input.styleName ?? 'Regular').trim() || 'Regular';
  const styleMetrics = inferStyleMetrics(styleName, input.weightClass);

  const jobDir = getFontForgeJobDir(projectId, jobId, homeDir);
  const gridSpecPath = path.join(jobDir, 'grid_spec.json');
  let gridSpec: GridSpec;
  try {
    const raw = await fs.readFile(gridSpecPath, 'utf8');
    gridSpec = JSON.parse(raw) as GridSpec;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new StoreError(
        404,
        `Font forge job "${jobId}" not found in project "${projectId}". Run prepare_font_grid first.`,
      );
    }
    throw new StoreError(400, `Failed to read grid_spec.json for job "${jobId}".`);
  }

  let gridImageBuffer: Buffer;
  const imagePathInput = input.gridImagePath?.trim();
  if (input.gridImageBase64?.trim()) {
    const cleanB64 = input.gridImageBase64.replace(/^data:[^;]+;base64,/, '').trim();
    gridImageBuffer = Buffer.from(cleanB64, 'base64');
  } else if (imagePathInput) {
    try {
      gridImageBuffer = await fs.readFile(path.resolve(imagePathInput));
    } catch (err) {
      throw new StoreError(
        400,
        `Cannot read gridImagePath "${imagePathInput}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  } else {
    throw new StoreError(400, 'Either gridImagePath or gridImageBase64 is required.');
  }

  // Determine whether an existing forged font in the target scope should be merged with this batch
  const scope: 'project' | 'artifact' = input.scope === 'artifact' ? 'artifact' : 'project';
  const mergeMode = input.mergeMode ?? 'auto';
  const explicitFontId = input.fontId?.trim() || undefined;
  let baseGlyphs: CompiledGlyphRecord[] | undefined;
  let mergedWithPrevious = false;
  let matchedExistingId: string | undefined;

  if (mergeMode !== 'replace') {
    const listed = await listWorkspaceFonts(projectId, input.artifactId, homeDir).catch(() => null);
    const candidates = (listed?.fonts ?? []).filter(
      (f) => f.scope === scope && Boolean(f.forge?.glyphsFile),
    );
    const existing = explicitFontId
      ? candidates.find((f) => f.id === explicitFontId)
      : candidates.find(
          (f) =>
            f.family.toLowerCase() === familyName.toLowerCase() &&
            (f.weight ?? '400') === String(styleMetrics.weightClass) &&
            (f.style ?? 'normal') === styleMetrics.cssStyle,
        );

    if (existing?.forge) {
      const existingSet = new Set(existing.forge.coveredChars);
      const introducesNewChars = gridSpec.chars.some((ch) => !existingSet.has(ch));
      const shouldMerge =
        mergeMode === 'merge' ||
        (mergeMode === 'auto' && existing.forge.jobId !== jobId && introducesNewChars);
      if (shouldMerge) {
        const prevGlyphs = await loadSavedForgeGlyphs(projectId, existing, homeDir);
        if (prevGlyphs && prevGlyphs.length > 0) {
          baseGlyphs = prevGlyphs;
          mergedWithPrevious = true;
          matchedExistingId = existing.id;
        }
      }
    }
  }

  let compiled;
  try {
    compiled = await compileFontFromGrid({
      familyName,
      styleName,
      weightClass: input.weightClass,
      gridSpec,
      gridImageBuffer,
      baseGlyphs,
      mapLowercaseToUppercase: input.mapLowercaseToUppercase,
      synthesizePunctuation: input.synthesizePunctuation,
      generatedByHost: opts?.host,
      styleSummary: input.styleSummary,
    });
  } catch (err) {
    throw new StoreError(400, err instanceof Error ? err.message : String(err));
  }

  // Immutable content-addressed revision so draft/parallel compiles never mutate an already-injected export pack
  const slug = slugifyFontName(familyName, compiled.styleName);
  const revision = crypto
    .createHash('sha256')
    .update(compiled.ttfBuffer)
    .update(compiled.licenseText)
    .digest('hex')
    .slice(0, 8);

  const outImgExt = inferImageExt(gridImageBuffer, imagePathInput);
  const savedOutputImgPath = path.join(jobDir, `grid_output-${revision}${outImgExt}`);
  const ttfFileName = `${slug}-${revision}.ttf`;
  const woff2FileName = `${slug}-${revision}.woff2`;
  const licenseFileName = `LICENSE-${slug}-${revision}.txt`;
  const glyphsFileName = `glyphs-${slug}-${revision}.json`;
  const reportFileName = `compile_report-${slug}-${revision}.json`;

  const ttfPath = path.join(jobDir, ttfFileName);
  const woff2Path = path.join(jobDir, woff2FileName);
  const licensePath = path.join(jobDir, licenseFileName);
  const glyphsPath = path.join(jobDir, glyphsFileName);
  const reportPath = path.join(jobDir, reportFileName);

  const hasCjk = compiled.compiledGlyphs.some((g) => g.mode === 'cjk');
  const hasLatin = compiled.compiledGlyphs.some((g) => g.mode === 'latin');
  const effectiveMode: 'latin' | 'cjk' = hasCjk && !hasLatin ? 'cjk' : gridSpec.mode;
  const charsetSummary = summarizeCharset(effectiveMode, compiled.coveredChars, hasCjk && hasLatin);
  const now = new Date().toISOString();

  await Promise.all([
    writeAtomic(savedOutputImgPath, gridImageBuffer),
    writeAtomic(ttfPath, compiled.ttfBuffer),
    writeAtomic(woff2Path, compiled.woff2Buffer),
    writeAtomic(licensePath, compiled.licenseText),
    writeAtomic(glyphsPath, JSON.stringify(compiled.compiledGlyphs) + '\n'),
    writeAtomic(
      reportPath,
      JSON.stringify(
        {
          jobId,
          revision,
          familyName: compiled.familyName,
          styleName: compiled.styleName,
          postscriptName: compiled.postscriptName,
          weightClass: compiled.weightClass,
          cssStyle: compiled.cssStyle,
          ttfFile: ttfFileName,
          woff2File: woff2FileName,
          licenseFile: licenseFileName,
          glyphsFile: glyphsFileName,
          ttfBytes: compiled.ttfBuffer.byteLength,
          woff2Bytes: compiled.woff2Buffer.byteLength,
          coveredChars: compiled.coveredChars,
          missingChars: compiled.missingChars,
          charsetSummary,
          mergedWithPrevious,
          alignment: compiled.alignment,
          warnings: compiled.warnings,
          generatedByHost: opts?.host,
          updatedAt: now,
        },
        null,
        2,
      ) + '\n',
    ),
  ]);

  const autoInject = input.autoInject !== false;
  if (!autoInject) {
    return {
      projectId,
      jobId,
      revision,
      familyName: compiled.familyName,
      styleName: compiled.styleName,
      postscriptName: compiled.postscriptName,
      weightClass: compiled.weightClass,
      cssStyle: compiled.cssStyle,
      ttfPath,
      woff2Path,
      licensePath,
      ttfBytes: compiled.ttfBuffer.byteLength,
      woff2Bytes: compiled.woff2Buffer.byteLength,
      coveredChars: compiled.coveredChars,
      missingChars: compiled.missingChars,
      charsetSummary,
      mergedWithPrevious,
      alignmentMethod: compiled.alignment.method,
      maxLineDriftPx: compiled.alignment.maxLineDriftPx,
      warnings: compiled.warnings,
      autoInjected: false,
      updatedAt: now,
    };
  }

  const forgeMeta: WorkspaceFontForgeMeta = {
    jobId,
    revision,
    mode: effectiveMode,
    coveredChars: compiled.coveredChars,
    charsetSummary,
    skeletonFamily: gridSpec.skeleton.fontFamily,
    licenseStatus: gridSpec.skeleton.licenseAudit.status,
    ...(opts?.host ? { generatedByHost: opts.host } : {}),
    ttfFile: ttfFileName,
    licenseFile: licenseFileName,
    glyphsFile: glyphsFileName,
    ...(input.styleSummary?.trim() ? { styleSummary: input.styleSummary.trim() } : {}),
  };

  const targetFontId = explicitFontId ?? matchedExistingId;
  const injectRes = await injectWorkspaceFonts(
    projectId,
    {
      scope,
      ...(input.artifactId ? { artifactId: input.artifactId } : {}),
      fonts: [
        {
          ...(targetFontId ? { id: targetFontId } : {}),
          family: compiled.familyName,
          label: input.label?.trim() || `AI · ${charsetSummary}`,
          fallback: input.fallback ?? 'serif',
          note:
            input.note?.trim() ||
            `Custom AI font (${charsetSummary}, base: ${gridSpec.skeleton.fontFamily})`,
          sourcePath: woff2Path,
          file: woff2FileName,
          weight: String(compiled.weightClass),
          style: compiled.cssStyle,
          forge: forgeMeta,
        },
      ],
    },
    homeDir,
  );

  return {
    projectId,
    jobId,
    revision,
    familyName: compiled.familyName,
    styleName: compiled.styleName,
    postscriptName: compiled.postscriptName,
    weightClass: compiled.weightClass,
    cssStyle: compiled.cssStyle,
    ttfPath,
    woff2Path,
    licensePath,
    ttfBytes: compiled.ttfBuffer.byteLength,
    woff2Bytes: compiled.woff2Buffer.byteLength,
    coveredChars: compiled.coveredChars,
    missingChars: compiled.missingChars,
    charsetSummary,
    mergedWithPrevious,
    alignmentMethod: compiled.alignment.method,
    maxLineDriftPx: compiled.alignment.maxLineDriftPx,
    warnings: compiled.warnings,
    autoInjected: true,
    scope: injectRes.scope,
    ...(injectRes.artifactId ? { artifactId: injectRes.artifactId } : {}),
    injected: injectRes.injected,
    fonts: injectRes.fonts,
    updatedAt: injectRes.updatedAt,
  };
}

/**
 * Packages a workspace font (including `.ttf`, `.woff2`, and `LICENSE-OFL-DERIVED.txt` from the
 * exact pinned compile revision when forged via `@antielement/font-forge`) into a ZIP archive.
 */
export async function buildWorkspaceFontExportZip(
  projectId: string,
  fontId: string,
  opts?: { scope?: WorkspaceFontScope; artifactId?: string },
  homeDir?: string,
): Promise<{ zipBuffer: Buffer; fileName: string; entry: WorkspaceFontEntry }> {
  const listed = await listWorkspaceFonts(projectId, opts?.artifactId, homeDir);
  const entry = listed.fonts.find(
    (f) => f.id === fontId && (!opts?.scope || f.scope === opts.scope),
  );
  if (!entry) {
    throw new StoreError(404, `Workspace font "${fontId}" not found in project "${projectId}".`);
  }
  if (entry.kind !== 'file' || !entry.file) {
    throw new StoreError(
      400,
      `Workspace font "${entry.family}" is an external CSS URL font and has no local binary to export.`,
    );
  }

  const slug = slugifyFontName(entry.family, entry.weight && entry.weight !== '400' ? `w${entry.weight}` : undefined);
  const files: Record<string, Uint8Array> = {};

  // Always include the active injected workspace font binary (clean name inside ZIP)
  const primary = await readWorkspaceFontBinary(
    projectId,
    entry.scope,
    entry.file,
    entry.artifactId ?? opts?.artifactId,
    homeDir,
  );
  const primaryExt = path.posix.extname(entry.file).toLowerCase() || '.woff2';
  const primaryZipName = entry.forge ? `${slug}${primaryExt}` : entry.file;
  files[primaryZipName] = new Uint8Array(primary.buffer);

  // When created by Font Forge, bundle the exact pinned revision's .ttf + LICENSE-OFL-DERIVED.txt
  let hasTtf = primaryExt === '.ttf';
  let hasLicense = false;
  if (entry.forge?.jobId) {
    try {
      const jobDir = getFontForgeJobDir(projectId, entry.forge.jobId, homeDir);
      if (entry.forge.ttfFile && path.posix.basename(entry.forge.ttfFile) === entry.forge.ttfFile) {
        const ttfBuf = await fs.readFile(path.join(jobDir, entry.forge.ttfFile)).catch(() => null);
        if (ttfBuf) {
          files[`${slug}.ttf`] = new Uint8Array(ttfBuf);
          hasTtf = true;
        }
      }
      if (
        entry.forge.licenseFile &&
        path.posix.basename(entry.forge.licenseFile) === entry.forge.licenseFile
      ) {
        const licBuf = await fs.readFile(path.join(jobDir, entry.forge.licenseFile)).catch(() => null);
        if (licBuf) {
          files['LICENSE-OFL-DERIVED.txt'] = new Uint8Array(licBuf);
          hasLicense = true;
        }
      }
    } catch {
      // Fall back to primary workspace binary only if forge directory was pruned
    }
  }

  const readmeLines = [
    `${entry.family} — Antielement Design Font Package`,
    '=================================================',
    '',
    `Family: ${entry.family}`,
    ...(entry.weight ? [`Weight: ${entry.weight}`] : []),
    ...(entry.style ? [`Style: ${entry.style}`] : []),
    `Scope: ${entry.scope}`,
    ...(entry.forge
      ? [
          `Mode: ${entry.forge.mode}`,
          ...(entry.forge.revision ? [`Revision: ${entry.forge.revision}`] : []),
          `Coverage (${entry.forge.coveredChars.length}): ${entry.forge.coveredChars.join(' ')}`,
          `Skeleton Base: ${entry.forge.skeletonFamily} (${entry.forge.licenseStatus})`,
        ]
      : []),
    '',
    'CSS @font-face usage:',
    `@font-face {`,
    `  font-family: ${JSON.stringify(entry.family)};`,
    `  src: url('./${primaryZipName}') format('${primaryExt === '.ttf' ? 'truetype' : primaryExt === '.otf' ? 'opentype' : 'woff2'}');`,
    ...(entry.weight ? [`  font-weight: ${entry.weight};`] : []),
    ...(entry.style ? [`  font-style: ${entry.style};`] : []),
    `  font-display: swap;`,
    `}`,
    '',
    ...(hasTtf ? ['Installable desktop TTF is included in this archive.'] : []),
    ...(hasLicense ? ['See LICENSE-OFL-DERIVED.txt for open-source skeleton provenance.'] : []),
    '',
  ];
  files['README.txt'] = strToU8(readmeLines.join('\n'));

  const zipBuffer = Buffer.from(zipSync(files, { level: 6 }));
  return {
    zipBuffer,
    fileName: `${slug}-font-pack.zip`,
    entry,
  };
}
