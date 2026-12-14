import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import {
  compileFontFromGrid,
  prepareFontGrid,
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

function slugifyFontName(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || 'custom-font';
}

function summarizeCharset(mode: 'latin' | 'cjk', chars: string[]): string {
  if (mode === 'cjk') {
    return `${chars.length} CJK`;
  }
  const joined = chars.join('');
  if (joined.startsWith('ABCDEFGHIJKLMNOPQRSTUVWXYZ')) {
    return chars.length > 26 ? `A–Z (${chars.length})` : 'A–Z';
  }
  if (joined.startsWith('abcdefghijklmnopqrstuvwxyz')) {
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

/**
 * Compiles a generated grid image (PNG/JPEG) into `.ttf` + `.woff2` + `LICENSE-OFL-DERIVED.txt`
 * inside the forge job directory and optionally injects the `.woff2` into the workspace immediately.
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

  const outImgExt = inferImageExt(gridImageBuffer, imagePathInput);
  const savedOutputImgPath = path.join(jobDir, `grid_output${outImgExt}`);
  await writeAtomic(savedOutputImgPath, gridImageBuffer);

  let compiled;
  try {
    compiled = await compileFontFromGrid({
      familyName,
      styleName: input.styleName,
      gridSpec,
      gridImageBuffer,
      mapLowercaseToUppercase: input.mapLowercaseToUppercase,
      synthesizePunctuation: input.synthesizePunctuation,
      generatedByHost: opts?.host,
      styleSummary: input.styleSummary,
    });
  } catch (err) {
    throw new StoreError(400, err instanceof Error ? err.message : String(err));
  }

  const slug = slugifyFontName(familyName);
  const ttfFileName = `${slug}.ttf`;
  const woff2FileName = `${slug}.woff2`;
  const licenseFileName = 'LICENSE-OFL-DERIVED.txt';
  const ttfPath = path.join(jobDir, ttfFileName);
  const woff2Path = path.join(jobDir, woff2FileName);
  const licensePath = path.join(jobDir, licenseFileName);
  const reportPath = path.join(jobDir, 'compile_report.json');

  const charsetSummary = summarizeCharset(gridSpec.mode, compiled.coveredChars);
  const now = new Date().toISOString();

  await Promise.all([
    writeAtomic(ttfPath, compiled.ttfBuffer),
    writeAtomic(woff2Path, compiled.woff2Buffer),
    writeAtomic(licensePath, compiled.licenseText),
    writeAtomic(
      reportPath,
      JSON.stringify(
        {
          jobId,
          familyName: compiled.familyName,
          styleName: compiled.styleName,
          ttfFile: ttfFileName,
          woff2File: woff2FileName,
          licenseFile: licenseFileName,
          ttfBytes: compiled.ttfBuffer.byteLength,
          woff2Bytes: compiled.woff2Buffer.byteLength,
          coveredChars: compiled.coveredChars,
          charsetSummary,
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
      familyName: compiled.familyName,
      styleName: compiled.styleName,
      ttfPath,
      woff2Path,
      licensePath,
      ttfBytes: compiled.ttfBuffer.byteLength,
      woff2Bytes: compiled.woff2Buffer.byteLength,
      coveredChars: compiled.coveredChars,
      charsetSummary,
      alignmentMethod: compiled.alignment.method,
      maxLineDriftPx: compiled.alignment.maxLineDriftPx,
      warnings: compiled.warnings,
      autoInjected: false,
      updatedAt: now,
    };
  }

  const forgeMeta: WorkspaceFontForgeMeta = {
    jobId,
    mode: gridSpec.mode,
    coveredChars: compiled.coveredChars,
    charsetSummary,
    skeletonFamily: gridSpec.skeleton.fontFamily,
    licenseStatus: gridSpec.skeleton.licenseAudit.status,
    ...(opts?.host ? { generatedByHost: opts.host } : {}),
    ttfFile: ttfFileName,
    licenseFile: licenseFileName,
    ...(input.styleSummary?.trim() ? { styleSummary: input.styleSummary.trim() } : {}),
  };

  const scope: 'project' | 'artifact' = input.scope === 'artifact' ? 'artifact' : 'project';
  const injectRes = await injectWorkspaceFonts(
    projectId,
    {
      scope,
      ...(input.artifactId ? { artifactId: input.artifactId } : {}),
      fonts: [
        {
          ...(input.fontId?.trim() ? { id: input.fontId.trim() } : {}),
          family: compiled.familyName,
          label: input.label?.trim() || `AI · ${charsetSummary}`,
          fallback: input.fallback ?? (gridSpec.mode === 'cjk' ? 'serif' : 'serif'),
          note:
            input.note?.trim() ||
            `Custom AI font (${charsetSummary}, base: ${gridSpec.skeleton.fontFamily})`,
          sourcePath: woff2Path,
          file: woff2FileName,
          forge: forgeMeta,
        },
      ],
    },
    homeDir,
  );

  return {
    projectId,
    jobId,
    familyName: compiled.familyName,
    styleName: compiled.styleName,
    ttfPath,
    woff2Path,
    licensePath,
    ttfBytes: compiled.ttfBuffer.byteLength,
    woff2Bytes: compiled.woff2Buffer.byteLength,
    coveredChars: compiled.coveredChars,
    charsetSummary,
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
 * Packages a workspace font (including `.ttf`, `.woff2`, and `LICENSE-OFL-DERIVED.txt` when
 * forged via `@antielement/font-forge`) into a ready-to-download ZIP archive.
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

  const slug = slugifyFontName(entry.family);
  const files: Record<string, Uint8Array> = {};

  // Always include the active injected workspace font binary (typically .woff2)
  const primary = await readWorkspaceFontBinary(
    projectId,
    entry.scope,
    entry.file,
    entry.artifactId ?? opts?.artifactId,
    homeDir,
  );
  files[entry.file] = new Uint8Array(primary.buffer);

  // When created by Font Forge, also bundle companion .ttf + LICENSE-OFL-DERIVED.txt
  let hasTtf = entry.file.toLowerCase().endsWith('.ttf');
  let hasLicense = false;
  if (entry.forge?.jobId) {
    try {
      const jobDir = getFontForgeJobDir(projectId, entry.forge.jobId, homeDir);
      if (entry.forge.ttfFile && path.posix.basename(entry.forge.ttfFile) === entry.forge.ttfFile) {
        const ttfBuf = await fs.readFile(path.join(jobDir, entry.forge.ttfFile)).catch(() => null);
        if (ttfBuf) {
          files[entry.forge.ttfFile] = new Uint8Array(ttfBuf);
          hasTtf = true;
        }
      }
      if (
        entry.forge.licenseFile &&
        path.posix.basename(entry.forge.licenseFile) === entry.forge.licenseFile
      ) {
        const licBuf = await fs.readFile(path.join(jobDir, entry.forge.licenseFile)).catch(() => null);
        if (licBuf) {
          files[entry.forge.licenseFile] = new Uint8Array(licBuf);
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
    `Scope: ${entry.scope}`,
    ...(entry.forge
      ? [
          `Mode: ${entry.forge.mode}`,
          `Coverage (${entry.forge.coveredChars.length}): ${entry.forge.coveredChars.join(' ')}`,
          `Skeleton Base: ${entry.forge.skeletonFamily} (${entry.forge.licenseStatus})`,
        ]
      : []),
    '',
    'CSS @font-face usage:',
    `@font-face {`,
    `  font-family: ${JSON.stringify(entry.family)};`,
    `  src: url('./${entry.file}') format('${entry.file.endsWith('.ttf') ? 'truetype' : entry.file.endsWith('.otf') ? 'opentype' : 'woff2'}');`,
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
