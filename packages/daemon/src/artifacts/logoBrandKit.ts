import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import { renderGridPng } from '@antielement/font-forge';
import { StoreError, writeFileAtomic } from '../store.js';
import { sha256Hex } from './artifactStorage.js';
import {
  LOGO_COLORWAYS,
  LOGO_LOCKUPS,
  type ArtifactSummary,
  type LogoArtifactPayload,
  type LogoColorway,
  type LogoLockup,
  type LogoVersionMeta,
} from './contractTypes.js';

export const LOGO_UUID_RE = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export async function renderLogoSheetTemplate(options: {
  mode: 'single' | '2x2';
  lockup: LogoLockup;
  size?: number;
}): Promise<Buffer> {
  const size = options.size ?? 1024;
  const pad = Math.round(size * 0.04);
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">`,
    `<rect width="${size}" height="${size}" fill="#FFFFFF"/>`,
    `<rect x="${pad}" y="${pad}" width="${size - pad * 2}" height="${size - pad * 2}" fill="none" stroke="#E2E5EA" stroke-width="2"/>`,
  ];

  if (options.mode === '2x2') {
    const half = size / 2;
    parts.push(
      `<line x1="${half}" y1="${pad}" x2="${half}" y2="${size - pad}" stroke="#E2E5EA" stroke-width="2"/>`,
      `<line x1="${pad}" y1="${half}" x2="${size - pad}" y2="${half}" stroke="#E2E5EA" stroke-width="2"/>`,
    );
  } else if (options.lockup === 'wordmark' || options.lockup === 'horizontal') {
    const bandH = Math.round(size * 0.34);
    const bandY = Math.round((size - bandH) / 2);
    parts.push(
      `<rect x="${pad * 2}" y="${bandY}" width="${size - pad * 4}" height="${bandH}" fill="none" stroke="#F3C0CC" stroke-dasharray="8 6" stroke-width="2"/>`,
    );
  }
  parts.push('</svg>');
  return renderGridPng(parts.join(''));
}

export function buildLogoGenerationPrompt(params: {
  brandName?: string;
  lockup: LogoLockup;
  mode: 'single' | '2x2';
  brief?: string;
  palette?: string[];
}): string {
  const lockupDesc: Record<LogoLockup, string> = {
    mark: 'iconic geometric brand symbol / logomark (no text)',
    wordmark: 'custom typographic wordmark lettering only (no separate symbol)',
    horizontal:
      'balanced horizontal lockup combining left logomark symbol and right brand wordmark',
    stacked: 'centered vertical stacked lockup with logomark symbol above brand wordmark',
    favicon: 'ultra-bold simplified minimal mark optimized for 16×16px legibility',
  };
  const colorsHint =
    params.palette && params.palette.length > 0
      ? `Use ONLY 1 to ${Math.min(4, params.palette.length)} flat solid colors from [${params.palette.slice(0, 4).join(', ')}] on a pure #FFFFFF white background.`
      : 'Use 1 to 3 flat solid colors (e.g. crisp charcoal #111827 plus one signature accent) on a pure #FFFFFF white background.';

  return [
    params.mode === '2x2'
      ? `Create 4 distinct high-craft ${lockupDesc[params.lockup]} concepts, one centered cleanly inside each quadrant of this 2×2 sheet.`
      : `Create 1 high-craft ${lockupDesc[params.lockup]} centered cleanly inside this 1024×1024 frame.`,
    params.brandName ? `Brand Name: "${params.brandName}"` : '',
    params.brief?.trim() ? `Creative Direction: ${params.brief.trim()}` : '',
    'Strict vectorization requirements:',
    `- ${colorsHint}`,
    '- 100% flat solid fills ONLY: NO gradients, NO drop shadows, NO 3D bevels, NO textures, NO mockups.',
    '- Keep crisp geometric edges and open negative-space counters so cubic Bezier vector extraction stays razor-sharp.',
  ]
    .filter(Boolean)
    .join('\n');
}

export function deriveLogoColorwaySvg(svg: string, colorway: LogoColorway): string {
  if (colorway === 'full') return svg;
  const targetHex = colorway === 'mono-light' ? '#ffffff' : '#111827';
  return svg
    .replace(/\bfill="(?!none\b)[^"]*"/gi, `fill="${targetHex}"`)
    .replace(/\bstroke="(?!none\b)[^"]*"/gi, `stroke="${targetHex}"`);
}

export async function renderSvgAtPixelSize(
  svg: string,
  widthPx: number,
  heightPx = widthPx,
): Promise<Buffer> {
  let normalized = svg;
  if (!/\bviewBox\s*=/i.test(normalized)) {
    const wMatch = /\bwidth="([\d.]+)"/i.exec(normalized);
    const hMatch = /\bheight="([\d.]+)"/i.exec(normalized);
    const vw = wMatch ? Number(wMatch[1]) || 512 : 512;
    const vh = hMatch ? Number(hMatch[1]) || 512 : 512;
    normalized = normalized.replace(/^<svg\b/i, `<svg viewBox="0 0 ${vw} ${vh}"`);
  }
  const strippedRootSizing = normalized.replace(/^<svg\b([^>]*)>/i, (_full, attrs: string) => {
    const cleaned = attrs
      .replace(/\s+\bwidth\s*=\s*(?:"[^"]*"|'[^']*')/gi, '')
      .replace(/\s+\bheight\s*=\s*(?:"[^"]*"|'[^']*')/gi, '');
    return `<svg${cleaned} width="${widthPx}" height="${heightPx}">`;
  });
  return renderGridPng(strippedRootSizing);
}

/**
 * Packs multiple RGBA PNG buffers (e.g. 16×16 and 32×32) into a valid binary `.ico` container
 * following the standard Windows ICONDIR + ICONDIRENTRY specification.
 */
export function buildMultiSizeIco(
  entries: ReadonlyArray<{ width: number; height: number; png: Buffer }>,
): Buffer {
  if (entries.length === 0) {
    throw new StoreError(400, 'At least one PNG image is required to build favicon.ico.');
  }
  const count = entries.length;
  const headerSize = 6 + count * 16;
  const totalBytes = headerSize + entries.reduce((sum, e) => sum + e.png.byteLength, 0);
  const out = Buffer.alloc(totalBytes);

  out.writeUInt16LE(0, 0); // Reserved
  out.writeUInt16LE(1, 2); // Type 1 = ICO
  out.writeUInt16LE(count, 4); // Image count

  let dataOffset = headerSize;
  for (let i = 0; i < count; i += 1) {
    const item = entries[i]!;
    const entryOffset = 6 + i * 16;
    out.writeUInt8(item.width >= 256 ? 0 : item.width, entryOffset);
    out.writeUInt8(item.height >= 256 ? 0 : item.height, entryOffset + 1);
    out.writeUInt8(0, entryOffset + 2);
    out.writeUInt8(0, entryOffset + 3);
    out.writeUInt16LE(1, entryOffset + 4);
    out.writeUInt16LE(32, entryOffset + 6);
    out.writeUInt32LE(item.png.byteLength, entryOffset + 8);
    out.writeUInt32LE(dataOffset, entryOffset + 12);
    item.png.copy(out, dataOffset);
    dataOffset += item.png.byteLength;
  }

  return out;
}

export function buildLogoArtifactSummary(payload: LogoArtifactPayload): ArtifactSummary {
  const lockupsSet = new Set<string>();
  const colorwaysSet = new Set<string>();
  let primarySvg: string | undefined;

  for (const lockup of LOGO_LOCKUPS) {
    const row = payload.variants[lockup];
    if (!row) continue;
    for (const cw of LOGO_COLORWAYS) {
      const cell = row[cw];
      if (cell?.current && cell.svg) {
        lockupsSet.add(lockup);
        colorwaysSet.add(cw);
        if (!primarySvg) primarySvg = cell.svg;
      }
    }
  }

  primarySvg =
    payload.variants.mark?.full?.svg ??
    payload.variants.horizontal?.full?.svg ??
    primarySvg;

  return {
    kind: 'logo',
    lockups: [...lockupsSet],
    colorways: [...colorwaysSet],
    ...(primarySvg ? { primarySvg } : {}),
    revision: payload.revision,
  };
}

export async function saveLogoVersion(
  artifactDir: string,
  meta: Omit<LogoVersionMeta, 'digest'>,
  svg: string,
): Promise<LogoVersionMeta> {
  const base = path.join(artifactDir, 'versions', meta.versionId);
  const svgBytes = Buffer.from(svg, 'utf8');
  const fullMeta: LogoVersionMeta = { ...meta, digest: sha256Hex(svgBytes) };
  await writeFileAtomic(`${base}.svg`, svgBytes);
  await writeFileAtomic(`${base}.json`, JSON.stringify(fullMeta, null, 2) + '\n');
  return fullMeta;
}

export async function loadLogoVersion(
  artifactDir: string,
  versionId: string,
): Promise<{ meta: LogoVersionMeta; svg: string }> {
  if (typeof versionId !== 'string' || !LOGO_UUID_RE.test(versionId)) {
    throw new StoreError(400, 'Invalid logo versionId.');
  }
  const base = path.join(artifactDir, 'versions', versionId);
  let meta: LogoVersionMeta;
  try {
    meta = JSON.parse(await fs.readFile(`${base}.json`, 'utf8')) as LogoVersionMeta;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new StoreError(404, `Logo version "${versionId}" not found.`);
    }
    throw err;
  }
  const bytes = await fs.readFile(`${base}.svg`);
  if (sha256Hex(bytes) !== meta.digest) {
    throw new StoreError(409, `Logo version "${versionId}" failed integrity check on disk.`);
  }
  return { meta, svg: bytes.toString('utf8') };
}

export async function exportLogoBrandKitZip(
  artifactId: string,
  artifactDir: string,
  payload: LogoArtifactPayload,
  defaultBrandName?: string,
): Promise<{
  zipPath: string;
  fileName: string;
  zipBuffer: Buffer;
  zipBase64: string;
  revision: number;
  files: string[];
}> {
  const zipFiles: Record<string, Uint8Array> = {};
  const exportedSvgs: string[] = [];

  for (const lockup of LOGO_LOCKUPS) {
    const row = payload.variants[lockup];
    if (!row) continue;
    for (const cw of LOGO_COLORWAYS) {
      const svg = row[cw]?.svg;
      if (svg) {
        const rel = `svg/${lockup}-${cw}.svg`;
        zipFiles[rel] = strToU8(svg);
        exportedSvgs.push(rel);
      }
    }
  }
  if (exportedSvgs.length === 0) {
    throw new StoreError(400, 'Logo artifact has no approved lockups to export.');
  }

  const iconSourceSvg =
    payload.variants.favicon?.full?.svg ??
    payload.variants.mark?.full?.svg ??
    payload.variants.stacked?.full?.svg ??
    Object.values(payload.variants)
      .flatMap((row) => (row ? Object.values(row) : []))
      .find((c) => Boolean(c?.svg))!.svg!;

  zipFiles['favicon.svg'] = strToU8(iconSourceSvg);

  const [png16, png32, png180, png512] = await Promise.all([
    renderSvgAtPixelSize(iconSourceSvg, 16),
    renderSvgAtPixelSize(iconSourceSvg, 32),
    renderSvgAtPixelSize(iconSourceSvg, 180),
    renderSvgAtPixelSize(iconSourceSvg, 512),
  ]);

  const icoBuffer = buildMultiSizeIco([
    { width: 16, height: 16, png: png16 },
    { width: 32, height: 32, png: png32 },
  ]);

  zipFiles['favicon.ico'] = new Uint8Array(icoBuffer);
  zipFiles['apple-touch-icon.png'] = new Uint8Array(png180);
  zipFiles['icon-512.png'] = new Uint8Array(png512);
  zipFiles['brand-kit.json'] = strToU8(
    JSON.stringify(
      {
        brandName: payload.brandName ?? defaultBrandName ?? artifactId,
        revision: payload.revision,
        clearspaceRatio: payload.clearspaceRatio,
        files: [
          ...exportedSvgs,
          'favicon.svg',
          'favicon.ico',
          'apple-touch-icon.png',
          'icon-512.png',
        ],
      },
      null,
      2,
    ) + '\n',
  );

  const zipBytes = Buffer.from(zipSync(zipFiles));
  const fileName = `${artifactId}-brand-kit-r${payload.revision}.zip`;
  const zipPath = path.join(artifactDir, 'exports', `${randomUUID()}.zip`);
  await writeFileAtomic(zipPath, zipBytes);

  return {
    zipPath,
    fileName,
    zipBuffer: zipBytes,
    zipBase64: zipBytes.toString('base64'),
    revision: payload.revision,
    files: Object.keys(zipFiles),
  };
}
