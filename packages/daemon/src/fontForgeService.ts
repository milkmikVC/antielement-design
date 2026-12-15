import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import {
  compileFontFromGrid,
  inferStyleMetrics,
  prepareFontGrid,
  type CompiledGlyphRecord,
  type GlyphSourceMeta,
  type GridSpec,
} from '@antielement/font-forge';
import {
  assertSafeId,
  buildWorkspaceFontFaceRule,
  getFontForgeJobDir,
  getGlobalHomeDir,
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
  readWorkspaceFontsManifestRaw,
  StoreError,
} from './store.js';

const fontForgeLocks = new Map<string, Promise<unknown>>();

/**
 * Per-project FIFO serialization lock for Font Forge read-merge-compile-inject sequences.
 * Prevents concurrent multi-batch merges from reading the same base glyph revision and overwriting each other.
 */
async function withFontForgeLock<T>(
  projectId: string,
  homeDir: string | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  const lockKey = `${path.resolve(getGlobalHomeDir(homeDir))}::${projectId}`;
  const prev = fontForgeLocks.get(lockKey) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(
    () => gate,
    () => gate,
  );
  fontForgeLocks.set(lockKey, chained);
  await prev.catch(() => {});
  try {
    return await fn();
  } finally {
    release();
    if (fontForgeLocks.get(lockKey) === chained) {
      fontForgeLocks.delete(lockKey);
    }
  }
}

/**
 * Generates an ASCII-safe, collision-free file stem that uniquely distinguishes
 * non-ASCII / Chinese font names (e.g. "晨雾" vs "山海"), punctuation variants
 * (e.g. "Demo_Sans" vs "Demo Sans"), and style variants.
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
  const isSimplePart = (value: string): boolean =>
    value.length === 0 || (value.length <= 44 && /^[a-z0-9]+(?: [a-z0-9]+)*$/i.test(value));
  const needsHash = !ascii || !isSimplePart(famTrim) || !isSimplePart(styleTrim) || combined.length > 44;
  if (needsHash) {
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

function resolveExistingStyleName(entry: WorkspaceFontEntry): string {
  if (entry.forge?.styleName?.trim()) {
    return entry.forge.styleName.trim();
  }
  const parsedWeight = entry.weight ? Number.parseInt(entry.weight, 10) : Number.NaN;
  const isItalic = entry.style === 'italic';
  if (Number.isFinite(parsedWeight)) {
    const base = inferStyleMetrics(undefined, parsedWeight).resolvedStyleName;
    if (!isItalic) return base;
    return base === 'Regular' ? 'Italic' : `${base} Italic`;
  }
  return isItalic ? 'Italic' : 'Regular';
}

function hydrateLegacyGlyphSources(
  glyphs: CompiledGlyphRecord[],
  forgeMeta: WorkspaceFontForgeMeta,
): CompiledGlyphRecord[] {
  const fallbackSource: GlyphSourceMeta = forgeMeta.skeletonSources?.[0]
    ? {
        fontFamily: forgeMeta.skeletonSources[0].fontFamily,
        fullName: forgeMeta.skeletonSources[0].fullName,
        licenseStatus: forgeMeta.skeletonSources[0].licenseStatus,
        detectedLicense: forgeMeta.skeletonSources[0].detectedLicense ?? null,
        copyright: forgeMeta.skeletonSources[0].copyright ?? null,
        licenseURL: forgeMeta.skeletonSources[0].licenseURL ?? null,
      }
    : {
        fontFamily: forgeMeta.skeletonFamily,
        fullName: forgeMeta.skeletonFamily,
        licenseStatus: forgeMeta.licenseStatus,
        detectedLicense: null,
        copyright: null,
        licenseURL: null,
      };
  return glyphs.map((g) => (g.source ? g : { ...g, source: fallbackSource }));
}

function aggregateLicenseStatus(
  sources: GlyphSourceMeta[],
  fallback: 'open-source' | 'commercial-risk' | 'unknown',
): 'open-source' | 'commercial-risk' | 'unknown' {
  if (sources.length === 0) return fallback;
  if (sources.some((s) => s.licenseStatus === 'commercial-risk')) return 'commercial-risk';
  if (sources.some((s) => s.licenseStatus === 'unknown')) return 'unknown';
  return 'open-source';
}

async function loadSavedForgeGlyphsStrict(
  projectId: string,
  entry: WorkspaceFontEntry,
  homeDir?: string,
): Promise<CompiledGlyphRecord[]> {
  const forge = entry.forge;
  const hint = `Restore the historical glyph archive or pass mergeMode: "replace" to intentionally replace the entire font.`;
  if (!forge?.jobId || !forge?.glyphsFile) {
    throw new StoreError(
      409,
      `Cannot merge into existing font "${entry.family}" (id "${entry.id}") because its historical glyph archive reference is missing. ${hint}`,
    );
  }
  if (path.posix.basename(forge.glyphsFile) !== forge.glyphsFile) {
    throw new StoreError(
      409,
      `Cannot merge into existing font "${entry.family}" (id "${entry.id}") because its glyph archive path "${forge.glyphsFile}" is invalid. ${hint}`,
    );
  }
  const prevJobDir = getFontForgeJobDir(projectId, forge.jobId, homeDir);
  const absPath = path.join(prevJobDir, forge.glyphsFile);
  let raw: string;
  try {
    raw = await fs.readFile(absPath, 'utf8');
  } catch (err) {
    throw new StoreError(
      409,
      `Cannot merge into existing font "${entry.family}" (id "${entry.id}") because historical glyph archive "${forge.glyphsFile}" in job "${forge.jobId}" is missing or unreadable (${err instanceof Error ? err.message : String(err)}). ${hint}`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new StoreError(
      409,
      `Cannot merge into existing font "${entry.family}" (id "${entry.id}") because historical glyph archive "${forge.glyphsFile}" is corrupted JSON (${err instanceof Error ? err.message : String(err)}). ${hint}`,
    );
  }
  if (
    !Array.isArray(parsed) ||
    parsed.length === 0 ||
    !parsed.every(
      (item) =>
        item &&
        typeof item === 'object' &&
        typeof (item as CompiledGlyphRecord).char === 'string' &&
        typeof (item as CompiledGlyphRecord).d === 'string' &&
        typeof (item as CompiledGlyphRecord).advanceWidth === 'number',
    )
  ) {
    throw new StoreError(
      409,
      `Cannot merge into existing font "${entry.family}" (id "${entry.id}") because historical glyph archive "${forge.glyphsFile}" is empty or malformed. ${hint}`,
    );
  }
  const records = parsed as CompiledGlyphRecord[];
  const validChars = new Set<string>();
  for (const item of records) {
    if (!item.synthesized && item.d.trim().length > 0) {
      validChars.add(item.char);
    }
  }
  const missingDeclared = (forge.coveredChars ?? []).filter((ch) => !validChars.has(ch));
  if (missingDeclared.length > 0) {
    throw new StoreError(
      409,
      `Cannot merge into existing font "${entry.family}" (id "${entry.id}") because historical glyph archive "${forge.glyphsFile}" is incomplete (missing valid outlines for: ${missingDeclared.slice(0, 12).join(', ')}). ${hint}`,
    );
  }
  return records;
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

  // Serialize read-merge-compile-inject per project so concurrent multi-batch compiles never race
  return withFontForgeLock(projectId, homeDir, async () => {
    const scope: 'project' | 'artifact' = input.scope === 'artifact' ? 'artifact' : 'project';
    const mergeMode = input.mergeMode ?? 'auto';
    const explicitFontId = input.fontId?.trim() || undefined;
    let baseGlyphs: CompiledGlyphRecord[] | undefined;
    let mergedWithPrevious = false;
    let matchedExistingId: string | undefined;

    // Read the raw manifest directly (never dropping entries whose display .woff2 was temporarily moved,
    // and never silently swallowing manifest read/parse errors).
    const scopeEntries = await readWorkspaceFontsManifestRaw(
      projectId,
      scope,
      input.artifactId,
      homeDir,
    );

    const existingById = explicitFontId
      ? scopeEntries.find((f) => f.id === explicitFontId)
      : undefined;

    // Inherit styleName & weightClass from the targeted fontId when the caller omits both
    const hasExplicitStyleName = Boolean(input.styleName?.trim());
    const hasExplicitWeight =
      typeof input.weightClass === 'number' && Number.isFinite(input.weightClass);
    let effectiveStyleInput = input.styleName?.trim() || undefined;
    let effectiveWeightInput = hasExplicitWeight ? input.weightClass : undefined;
    if (existingById && !hasExplicitStyleName && !hasExplicitWeight) {
      effectiveStyleInput = resolveExistingStyleName(existingById);
      const parsedExistingWeight = existingById.weight
        ? Number.parseInt(existingById.weight, 10)
        : Number.NaN;
      if (Number.isFinite(parsedExistingWeight)) {
        effectiveWeightInput = parsedExistingWeight;
      }
    }
    const styleMetrics = inferStyleMetrics(effectiveStyleInput, effectiveWeightInput);
    const styleName = styleMetrics.resolvedStyleName;

    const existing = explicitFontId
      ? existingById
      : scopeEntries.find(
          (f) =>
            Boolean(f.forge) &&
            f.family.toLowerCase() === familyName.toLowerCase() &&
            resolveExistingStyleName(f).toLowerCase() === styleName.toLowerCase() &&
            (f.weight ?? '400') === String(styleMetrics.weightClass) &&
            (f.style ?? 'normal') === styleMetrics.cssStyle,
        );

    if (existing) {
      matchedExistingId = existing.id;
    } else if (mergeMode === 'merge') {
      const targetDesc = explicitFontId
        ? `fontId "${explicitFontId}"`
        : `${familyName} (${styleName}, weight ${styleMetrics.weightClass})`;
      throw new StoreError(
        404,
        `Cannot merge because target workspace font ${targetDesc} was not found in ${scope} scope. Create it first with mergeMode: "auto" or "replace".`,
      );
    }

    if (mergeMode !== 'replace' && existing) {
      if (!existing.forge) {
        if (mergeMode === 'merge') {
          throw new StoreError(
            409,
            `Cannot merge into workspace font "${existing.family}" (id "${existing.id}") because it was not created by Font Forge. Pass mergeMode: "replace" to replace it.`,
          );
        }
      } else {
        const gridCharSet = new Set(gridSpec.chars);
        // Preserve glyphs outside the current batch automatically (including retries/refinements of a single batch)
        const existingHasOtherBatchChars = existing.forge.coveredChars.some(
          (ch) => !gridCharSet.has(ch),
        );
        const shouldMerge =
          mergeMode === 'merge' || (mergeMode === 'auto' && existingHasOtherBatchChars);
        if (shouldMerge) {
          const prevGlyphs = await loadSavedForgeGlyphsStrict(projectId, existing, homeDir);
          baseGlyphs = hydrateLegacyGlyphSources(prevGlyphs, existing.forge);
          mergedWithPrevious = true;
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
    const activeSources = compiled.activeSources;
    const skeletonFamilyLabel =
      activeSources.length > 0
        ? Array.from(new Set(activeSources.map((s) => s.fontFamily))).join(' + ')
        : gridSpec.skeleton.fontFamily;
    const aggregatedLicenseStatus = aggregateLicenseStatus(
      activeSources,
      gridSpec.skeleton.licenseAudit.status,
    );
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
            skeletonFamily: skeletonFamilyLabel,
            licenseStatus: aggregatedLicenseStatus,
            skeletonSources: activeSources,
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
      styleName: compiled.styleName,
      coveredChars: compiled.coveredChars,
      charsetSummary,
      skeletonFamily: skeletonFamilyLabel,
      licenseStatus: aggregatedLicenseStatus,
      skeletonSources: activeSources,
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
              `Custom AI font (${charsetSummary}, base: ${skeletonFamilyLabel})`,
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
  });
}

function allocUniqueZipName(usedNames: Set<string>, stem: string, ext: string): string {
  let candidate = `${stem}${ext}`;
  let idx = 2;
  while (usedNames.has(candidate.toLowerCase())) {
    candidate = `${stem}-${idx}${ext}`;
    idx += 1;
  }
  usedNames.add(candidate.toLowerCase());
  return candidate;
}

/**
 * Packages a workspace font (or all file-based styles of its family when `includeFamilyStyles` is true,
 * including `.ttf`, `.woff2`, and `LICENSE-OFL-DERIVED.txt` from the exact pinned compile revision when
 * forged via `@antielement/font-forge`) into a ZIP archive.
 */
export async function buildWorkspaceFontExportZip(
  projectId: string,
  fontId: string,
  opts?: { scope?: WorkspaceFontScope; artifactId?: string; includeFamilyStyles?: boolean },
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

  let entriesToExport: WorkspaceFontEntry[] = [entry];
  if (opts?.includeFamilyStyles) {
    const siblings = listed.fonts.filter(
      (f) =>
        f.kind === 'file' &&
        Boolean(f.file) &&
        f.family.toLowerCase() === entry.family.toLowerCase() &&
        !(f.id === entry.id && f.scope === entry.scope),
    );
    siblings.sort((a, b) => {
      const wa = Number.parseInt(a.weight ?? '400', 10) || 400;
      const wb = Number.parseInt(b.weight ?? '400', 10) || 400;
      if (wa !== wb) return wa - wb;
      const sa = (a.style ?? 'normal').localeCompare(b.style ?? 'normal');
      if (sa !== 0) return sa;
      return resolveExistingStyleName(a).localeCompare(resolveExistingStyleName(b));
    });
    entriesToExport = [entry, ...siblings];
  }

  const isMultiStyle = entriesToExport.length > 1;
  const files: Record<string, Uint8Array> = {};
  const usedNames = new Set<string>(['readme.txt', 'license-ofl-derived.txt']);
  const licenseSections: Array<{ label: string; text: string }> = [];
  const styleReadmes: Array<{
    item: WorkspaceFontEntry;
    styleLabel: string;
    primaryZipName: string;
    primaryExt: string;
    hasTtf: boolean;
  }> = [];

  for (const item of entriesToExport) {
    const styleLabel = item.forge
      ? resolveExistingStyleName(item)
      : [
          item.weight && item.weight !== '400' ? `w${item.weight}` : '',
          item.style && item.style !== 'normal' ? item.style : '',
        ]
          .filter(Boolean)
          .join('-') || 'Regular';

    const itemSlug = slugifyFontName(
      item.family,
      styleLabel.toLowerCase() === 'regular' ? (isMultiStyle ? 'Regular' : undefined) : styleLabel,
    );

    const primary = await readWorkspaceFontBinary(
      projectId,
      item.scope,
      item.file!,
      item.artifactId ?? opts?.artifactId,
      homeDir,
    );
    const primaryExt = path.posix.extname(item.file!).toLowerCase() || '.woff2';
    const primaryZipName = item.forge
      ? allocUniqueZipName(usedNames, itemSlug, primaryExt)
      : allocUniqueZipName(
          usedNames,
          path.posix.basename(item.file!, path.posix.extname(item.file!)),
          primaryExt,
        );
    files[primaryZipName] = new Uint8Array(primary.buffer);

    let hasTtf = primaryExt === '.ttf';
    if (item.forge?.jobId) {
      try {
        const jobDir = getFontForgeJobDir(projectId, item.forge.jobId, homeDir);
        if (item.forge.ttfFile && path.posix.basename(item.forge.ttfFile) === item.forge.ttfFile) {
          const ttfBuf = await fs.readFile(path.join(jobDir, item.forge.ttfFile)).catch(() => null);
          if (ttfBuf) {
            const ttfStem = path.posix.basename(primaryZipName, path.posix.extname(primaryZipName));
            const ttfZipName = allocUniqueZipName(usedNames, ttfStem, '.ttf');
            files[ttfZipName] = new Uint8Array(ttfBuf);
            hasTtf = true;
          }
        }
        if (
          item.forge.licenseFile &&
          path.posix.basename(item.forge.licenseFile) === item.forge.licenseFile
        ) {
          const licBuf = await fs
            .readFile(path.join(jobDir, item.forge.licenseFile), 'utf8')
            .catch(() => null);
          if (licBuf) {
            licenseSections.push({
              label: `${item.family} ${styleLabel} (weight ${item.weight ?? '400'}, ${item.style ?? 'normal'})`,
              text: licBuf.trim(),
            });
          }
        }
      } catch {
        // Fall back to primary workspace binary only if forge directory was pruned
      }
    }

    styleReadmes.push({ item, styleLabel, primaryZipName, primaryExt, hasTtf });
  }

  let hasLicense = false;
  if (licenseSections.length === 1) {
    files['LICENSE-OFL-DERIVED.txt'] = strToU8(`${licenseSections[0]!.text}\n`);
    hasLicense = true;
  } else if (licenseSections.length > 1) {
    const uniqueTexts = Array.from(new Set(licenseSections.map((s) => s.text)));
    const combinedLicense =
      uniqueTexts.length === 1
        ? `${uniqueTexts[0]!}\n`
        : licenseSections
            .map((s) => `=== ${s.label} ===\n\n${s.text}`)
            .join('\n\n' + '-'.repeat(60) + '\n\n') + '\n';
    files['LICENSE-OFL-DERIVED.txt'] = strToU8(combinedLicense);
    hasLicense = true;
  }

  const anyTtf = styleReadmes.some((s) => s.hasTtf);
  const readmeLines: string[] = [
    `${entry.family} — Antielement Design Font Package`,
    '=================================================',
    '',
    `Family: ${entry.family}`,
    ...(isMultiStyle ? [`Included Styles: ${styleReadmes.length}`] : []),
  ];

  for (const s of styleReadmes) {
    const { item } = s;
    if (isMultiStyle) {
      readmeLines.push('', `--- Style: ${s.styleLabel} (${s.primaryZipName}) ---`);
    }
    if (item.weight) readmeLines.push(`Weight: ${item.weight}`);
    if (item.style) readmeLines.push(`Style: ${item.style}`);
    if (item.unicodeRange) readmeLines.push(`Unicode Range: ${item.unicodeRange}`);
    readmeLines.push(`Scope: ${item.scope}`);
    if (item.forge) {
      readmeLines.push(`Mode: ${item.forge.mode}`);
      if (item.forge.revision) readmeLines.push(`Revision: ${item.forge.revision}`);
      readmeLines.push(`Coverage (${item.forge.coveredChars.length}): ${item.forge.coveredChars.join(' ')}`);
      if (item.forge.skeletonSources && item.forge.skeletonSources.length > 1) {
        readmeLines.push(
          `Skeleton Bases: ${item.forge.skeletonSources.map((src) => `${src.fullName} (${src.licenseStatus})`).join(' + ')}`,
        );
      } else {
        readmeLines.push(`Skeleton Base: ${item.forge.skeletonFamily} (${item.forge.licenseStatus})`);
      }
    }
  }

  readmeLines.push('', 'CSS @font-face usage:');
  for (const s of styleReadmes) {
    const { item, primaryZipName } = s;
    readmeLines.push(
      buildWorkspaceFontFaceRule({ ...item, file: primaryZipName }, `./${primaryZipName}`),
    );
  }

  readmeLines.push(
    '',
    ...(anyTtf ? ['Installable desktop TTF is included in this archive.'] : []),
    ...(hasLicense ? ['See LICENSE-OFL-DERIVED.txt for open-source skeleton provenance.'] : []),
    '',
  );
  files['README.txt'] = strToU8(readmeLines.join('\n'));

  const zipSlug = isMultiStyle
    ? `${slugifyFontName(entry.family)}-family`
    : slugifyFontName(
        entry.family,
        entry.forge
          ? resolveExistingStyleName(entry)
          : entry.weight && entry.weight !== '400'
            ? `w${entry.weight}`
            : undefined,
      );
  const zipBuffer = Buffer.from(zipSync(files, { level: 6 }));
  return {
    zipBuffer,
    fileName: `${zipSlug}-font-pack.zip`,
    entry,
  };
}
