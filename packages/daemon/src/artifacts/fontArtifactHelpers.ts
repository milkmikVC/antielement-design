import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import { buildWorkspaceFontFaceRule, inferCssFontFormat } from '@antielement/shared';
import {
  auditFontLicense,
  decodeImageBuffer,
  detectGridLayout,
  encodePngBuffer,
  inferStyleMetrics,
  loadFontkitFace,
  type CompiledGlyphRecord,
  type GridSpec,
} from '@antielement/font-forge';
import { StoreError, writeFileAtomic } from '../store.js';
import { sha256Hex } from './artifactStorage.js';
import type {
  ArtifactSummary,
  ExtendedArtifactLocks,
  FontArtifactPayload,
  FontStyleEntry,
} from './contractTypes.js';

export const DEFAULT_WATERFALL_SIZES = [72, 48, 32, 24, 18, 14];
export const DEFAULT_SAMPLE_TEXT = 'Sphinx of black quartz, judge my vow. 0123456789';
const MAX_STORED_COVERED_CHARS = 2048;

export function fontCheck(
  ok: unknown,
  message: string,
  status: 400 | 404 | 409 | 423 = 400,
): asserts ok {
  if (!ok) throw new StoreError(status, message);
}

export function createDefaultFontPayload(defaultFamily = 'Custom Display'): FontArtifactPayload {
  return {
    schemaVersion: 1,
    family: defaultFamily,
    fallback: 'sans-serif',
    specimen: {
      sampleText: DEFAULT_SAMPLE_TEXT,
      waterfallSizes: [...DEFAULT_WATERFALL_SIZES],
      letterSpacing: 0,
      lineHeight: 1.2,
    },
    styles: [],
  };
}

export function slugifyFontStem(familyName: string, styleName?: string): string {
  const fam = familyName.trim();
  const st = styleName?.trim() ?? '';
  const combined = st && st.toLowerCase() !== 'regular' ? `${fam}-${st}` : fam;
  const ascii = combined
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  const hash = sha256Hex(`${fam.toLowerCase()}\0${st.toLowerCase() || 'regular'}`).slice(0, 8);
  return ascii ? `${ascii}-${hash}` : `font-${hash}`;
}

export function inferMimeAndExt(
  buf: Buffer,
  fileNameHint?: string,
): { ext: string; mimeType: string } {
  if (buf.length >= 4) {
    const tag = buf.subarray(0, 4).toString('ascii');
    if (tag === 'wOF2') return { ext: '.woff2', mimeType: 'font/woff2' };
    if (tag === 'wOFF') return { ext: '.woff', mimeType: 'font/woff' };
    if (tag === 'OTTO') return { ext: '.otf', mimeType: 'font/otf' };
    if (
      (buf[0] === 0x00 && buf[1] === 0x01 && buf[2] === 0x00 && buf[3] === 0x00) ||
      tag === 'true'
    ) {
      return { ext: '.ttf', mimeType: 'font/ttf' };
    }
  }
  const hintExt = fileNameHint ? path.extname(fileNameHint).toLowerCase() : '';
  if (hintExt === '.woff2') return { ext: '.woff2', mimeType: 'font/woff2' };
  if (hintExt === '.woff') return { ext: '.woff', mimeType: 'font/woff' };
  if (hintExt === '.otf') return { ext: '.otf', mimeType: 'font/otf' };
  return { ext: '.ttf', mimeType: 'font/ttf' };
}

export function buildFontArtifactSummary(payload: FontArtifactPayload): ArtifactSummary {
  const uniqueChars = new Set<string>();
  let maxGlyphCount = 0;
  for (const st of payload.styles) {
    for (const ch of st.coveredChars) uniqueChars.add(ch);
    if (st.totalGlyphCount && st.totalGlyphCount > maxGlyphCount) {
      maxGlyphCount = st.totalGlyphCount;
    }
  }
  return {
    kind: 'font',
    family: payload.family,
    styles: payload.styles.map((s) => s.styleName),
    glyphCount: Math.max(uniqueChars.size, maxGlyphCount),
    ...(payload.specimen.sampleText ? { sampleText: payload.specimen.sampleText } : {}),
  };
}

export function buildLockedGlyphChecker(
  lockedItems: string[] | undefined,
  styleName: string,
): {
  isStyleLocked: boolean;
  isCharLocked: (ch: string) => boolean;
} {
  const items = lockedItems ?? [];
  const exactSet = new Set(items);
  const lowerStyle = styleName.trim().toLowerCase();
  const isStyleLocked = items.some((item) => item.toLowerCase() === `style:${lowerStyle}`);

  const scopedChars = new Set<string>();
  for (const item of items) {
    const colonIdx = item.indexOf(':');
    if (colonIdx > 0) {
      const prefix = item.slice(0, colonIdx).trim().toLowerCase();
      const ch = item.slice(colonIdx + 1);
      if (prefix === lowerStyle && ch) {
        scopedChars.add(ch);
      }
    }
  }

  return {
    isStyleLocked,
    isCharLocked: (ch: string) => exactSet.has(ch) || scopedChars.has(ch),
  };
}

/**
 * Masks out the interior pixels of locked character cells in a font grid image while keeping
 * outer pale-cyan / pale-pink guide lines intact, so `compileFontFromGrid` preserves the
 * locked base glyph outlines in `.ttf`, `.woff2`, and `glyphs.json`.
 */
export function maskLockedCellsInGridImage(
  gridImageBuffer: Buffer,
  gridSpec: GridSpec,
  lockedCellIndices: Set<number>,
): Buffer {
  const decoded = decodeImageBuffer(gridImageBuffer);
  const layout = detectGridLayout(decoded, gridSpec);
  const rgba = new Uint8Array(decoded.data);
  const inset = gridSpec.mode === 'cjk' ? 7 : 6;

  for (const idx of lockedCellIndices) {
    const row = Math.floor(idx / gridSpec.geometry.cols);
    const col = idx % gridSpec.geometry.cols;
    const x0 = Math.max(0, (layout.verticalLines[col] ?? 0) + inset);
    const y0 = Math.max(0, (layout.horizontalLines[row] ?? 0) + inset);
    const x1 = Math.min(decoded.width, (layout.verticalLines[col + 1] ?? decoded.width) - inset);
    const y1 = Math.min(
      decoded.height,
      (layout.horizontalLines[row + 1] ?? decoded.height) - inset,
    );

    for (let y = y0; y < y1; y += 1) {
      const rowOffset = y * decoded.width;
      for (let x = x0; x < x1; x += 1) {
        const p = (rowOffset + x) * 4;
        rgba[p] = 255;
        rgba[p + 1] = 255;
        rgba[p + 2] = 255;
        rgba[p + 3] = 255;
      }
    }
  }

  return encodePngBuffer({ width: decoded.width, height: decoded.height, data: rgba });
}

export async function loadStyleGlyphArchive(
  artifactDir: string,
  styleEntry: FontStyleEntry,
): Promise<CompiledGlyphRecord[]> {
  if (
    !styleEntry.glyphsFile ||
    path.posix.basename(styleEntry.glyphsFile) !== styleEntry.glyphsFile
  ) {
    throw new StoreError(
      409,
      `Style "${styleEntry.styleName}" has no forge glyph archive to merge into. Use mergeMode: "replace" if unlocked.`,
    );
  }
  const glyphsPath = path.join(artifactDir, 'files', styleEntry.glyphsFile);
  let raw: string;
  try {
    raw = await fs.readFile(glyphsPath, 'utf8');
  } catch {
    throw new StoreError(
      409,
      `Glyph archive "${styleEntry.glyphsFile}" for style "${styleEntry.styleName}" is missing on disk.`,
    );
  }
  const parsed = JSON.parse(raw) as unknown;
  fontCheck(
    Array.isArray(parsed) && parsed.length > 0,
    'Saved glyph archive is empty or malformed.',
    409,
  );
  return parsed as CompiledGlyphRecord[];
}

export async function importFontBinaryToPayload(params: {
  artifactDir: string;
  payload: FontArtifactPayload;
  locks: ExtendedArtifactLocks;
  body: Record<string, unknown>;
}): Promise<{ style: FontStyleEntry; licenseAudit: ReturnType<typeof auditFontLicense> }> {
  const { artifactDir, payload, locks, body } = params;
  let fontBytes: Buffer;
  let fileNameHint: string | undefined =
    typeof body.fileName === 'string' ? body.fileName.trim() : undefined;

  if (typeof body.fileBase64 === 'string' && body.fileBase64.trim()) {
    const cleanB64 = body.fileBase64.replace(/^data:[^;]+;base64,/, '').trim();
    fontBytes = Buffer.from(cleanB64, 'base64');
  } else if (typeof body.filePath === 'string' && body.filePath.trim()) {
    const resolvedPath = path.resolve(body.filePath.trim());
    fileNameHint ??= path.basename(resolvedPath);
    fontBytes = await fs.readFile(resolvedPath);
  } else {
    throw new StoreError(400, 'Provide fileBase64 or filePath to import a font file.');
  }

  let face;
  try {
    face = loadFontkitFace(fontBytes, {
      ttcIndex: typeof body.ttcIndex === 'number' ? body.ttcIndex : undefined,
    });
  } catch (err) {
    throw new StoreError(
      400,
      `Unsupported or corrupted font binary: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const licenseAudit = auditFontLicense(face);
  if (licenseAudit.status === 'commercial-risk' && body.allowCommercialRisk !== true) {
    throw new StoreError(
      400,
      `Commercial-risk font "${licenseAudit.fullName}": ${licenseAudit.warnings.join(' ')} Pass allowCommercialRisk: true if licensed.`,
    );
  }

  const familyName =
    (typeof body.familyName === 'string' ? body.familyName.trim() : '') ||
    face.familyName ||
    payload.family ||
    'Imported Font';
  const rawStyle =
    (typeof body.styleName === 'string' ? body.styleName.trim() : '') ||
    face.subfamilyName ||
    'Regular';
  const styleMetrics = inferStyleMetrics(
    rawStyle,
    typeof body.weight === 'number' ? body.weight : undefined,
  );
  const cssStyle =
    body.cssStyle === 'italic' || body.cssStyle === 'normal'
      ? body.cssStyle
      : styleMetrics.cssStyle;

  const existingIndex = payload.styles.findIndex(
    (s) =>
      s.styleName.toLowerCase() === styleMetrics.resolvedStyleName.toLowerCase() &&
      s.weight === styleMetrics.weightClass &&
      s.cssStyle === cssStyle,
  );
  const existingStyle = existingIndex >= 0 ? payload.styles[existingIndex] : undefined;

  const { isStyleLocked, isCharLocked } = buildLockedGlyphChecker(
    locks.items,
    styleMetrics.resolvedStyleName,
  );
  if (
    isStyleLocked ||
    (existingStyle && existingStyle.coveredChars.some((ch) => isCharLocked(ch)))
  ) {
    throw new StoreError(
      423,
      `Cannot overwrite font style "${styleMetrics.resolvedStyleName}" because it or its glyphs are locked.`,
      'ITEM_LOCKED',
    );
  }

  const rawCodePoints = Array.isArray(face.characterSet) ? face.characterSet : [];
  const coveredChars: string[] = [];
  let printableCount = 0;
  for (const cp of rawCodePoints) {
    if (typeof cp === 'number' && cp >= 0x21 && cp <= 0x10ffff) {
      printableCount += 1;
      if (coveredChars.length < MAX_STORED_COVERED_CHARS) {
        coveredChars.push(String.fromCodePoint(cp));
      }
    }
  }

  const { ext, mimeType } = inferMimeAndExt(fontBytes, fileNameHint);
  const revision = sha256Hex(fontBytes).slice(0, 8);
  const slug = slugifyFontStem(familyName, styleMetrics.resolvedStyleName);
  const storedFileName = `${slug}-${revision}${ext}`;
  await writeFileAtomic(path.join(artifactDir, 'files', storedFileName), fontBytes);

  const now = new Date().toISOString();
  const entry: FontStyleEntry = {
    id: existingStyle?.id ?? `style_${crypto.randomUUID().slice(0, 8)}`,
    styleName: styleMetrics.resolvedStyleName,
    weight: styleMetrics.weightClass,
    cssStyle,
    ...(ext === '.woff2' ? { woff2File: storedFileName } : {}),
    ...(ext === '.ttf' ? { ttfFile: storedFileName } : {}),
    sourceFile: storedFileName,
    mimeType,
    coveredChars,
    totalGlyphCount: printableCount,
    revision,
    licenseStatus: licenseAudit.status,
    detectedLicense: licenseAudit.detectedLicense,
    licenseAudit,
    warnings: licenseAudit.warnings,
    updatedAt: now,
  };

  payload.family = familyName;
  if (existingIndex >= 0) {
    payload.styles[existingIndex] = entry;
  } else {
    payload.styles.push(entry);
  }

  return { style: entry, licenseAudit };
}

export async function exportFontPackZip(
  artifactDir: string,
  payload: FontArtifactPayload,
): Promise<{
  zipPath: string;
  fileName: string;
  zipBuffer: Buffer;
  zipBase64: string;
  files: string[];
}> {
  fontCheck(
    payload.styles.length > 0,
    'Font artifact has no compiled or imported styles to export.',
  );
  const filesDir = path.join(artifactDir, 'files');
  const zipFiles: Record<string, Uint8Array> = {};
  const cssRules: string[] = [];
  const licenseBlocks: string[] = [];
  const readmeLines: string[] = [
    `${payload.family} — Font Pack`,
    '='.repeat(payload.family.length + 12),
    '',
    'Included Styles:',
  ];

  for (const st of payload.styles) {
    const primaryFile = st.woff2File ?? st.ttfFile ?? st.sourceFile;
    fontCheck(primaryFile, `Style "${st.styleName}" has no associated font binary.`);

    if (st.woff2File) {
      zipFiles[st.woff2File] = new Uint8Array(
        await fs.readFile(path.join(filesDir, st.woff2File)),
      );
    }
    if (st.ttfFile) {
      zipFiles[st.ttfFile] = new Uint8Array(await fs.readFile(path.join(filesDir, st.ttfFile)));
    }
    if (st.sourceFile && st.sourceFile !== st.woff2File && st.sourceFile !== st.ttfFile) {
      zipFiles[st.sourceFile] = new Uint8Array(
        await fs.readFile(path.join(filesDir, st.sourceFile)),
      );
    }

    cssRules.push(
      buildWorkspaceFontFaceRule(
        {
          family: payload.family,
          file: primaryFile,
          mimeType: st.mimeType ?? inferCssFontFormat(primaryFile),
          weight: String(st.weight),
          style: st.cssStyle,
        },
        `./${primaryFile}`,
      ),
    );

    readmeLines.push(
      `- ${st.styleName} (weight ${st.weight}, ${st.cssStyle}) — ${primaryFile}${st.ttfFile && st.ttfFile !== primaryFile ? `, ${st.ttfFile}` : ''}`,
    );

    if (st.licenseFile) {
      const licText = await fs
        .readFile(path.join(filesDir, st.licenseFile), 'utf8')
        .catch(() => null);
      if (licText) licenseBlocks.push(licText.trim());
    } else if (st.licenseAudit) {
      licenseBlocks.push(
        [
          `${payload.family} (${st.styleName})`,
          `License Status: ${st.licenseAudit.status}`,
          ...(st.licenseAudit.detectedLicense
            ? [`Detected License: ${st.licenseAudit.detectedLicense}`]
            : []),
          ...(st.licenseAudit.copyright ? [`Copyright: ${st.licenseAudit.copyright}`] : []),
        ].join('\n'),
      );
    }
  }

  readmeLines.push(
    '',
    'Usage:',
    '  @import "./font.css";',
    `  font-family: ${JSON.stringify(payload.family)}, ${payload.fallback ?? 'sans-serif'};`,
    '',
  );

  zipFiles['font.css'] = strToU8(cssRules.join('\n\n') + '\n');
  zipFiles['LICENSE-OFL-DERIVED.txt'] = strToU8(
    (licenseBlocks.length > 0
      ? licenseBlocks.join('\n\n----------------------------------------\n\n')
      : `${payload.family} — Exported from vibit Font Workbench.`) + '\n',
  );
  zipFiles['README.txt'] = strToU8(readmeLines.join('\n'));

  const zipBytes = Buffer.from(zipSync(zipFiles));
  const fileName = `${slugifyFontStem(payload.family)}-pack.zip`;
  const zipPath = path.join(artifactDir, 'exports', `${crypto.randomUUID()}.zip`);
  await writeFileAtomic(zipPath, zipBytes);

  return {
    zipPath,
    fileName,
    zipBuffer: zipBytes,
    zipBase64: zipBytes.toString('base64'),
    files: Object.keys(zipFiles),
  };
}
