import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  buildWorkspaceFontFaceRule,
  getArtifactDir,
  getProjectDesignSystemPath,
  type ArtifactKind,
  type MotionBrandAssetDigest,
  type MotionLocks,
  type MotionVibitMeta,
  type OutdatedLinkedRef,
} from '@antielement/shared';
import type {
  IconArtifactPayload,
  LogoArtifactPayload,
} from '../artifacts/contractTypes.js';
import { resolveLinkedAssetsBundle } from '../artifacts/linkedAssetsResolver.js';
import { readTypedArtifactPayload } from '../store/payloadStore.js';
import { readManifestOrThrow, writeFileAtomic } from '../store/shared.js';

export interface MotionOutdatedBrandRef {
  artifactId: string;
  kind: ArtifactKind | string;
  alias: string;
  previousRevision: number;
  currentRevision: number;
}

export interface MotionBrandSnapshotInspection {
  brandOutdated: boolean;
  hasUpstreamBrand: boolean;
  currentDigest: string;
  syncedDigest?: string;
  designSystemId?: string;
  changedItems: string[];
  outdatedRefs: OutdatedLinkedRef[];
  outdatedBrandRefs: MotionOutdatedBrandRef[];
  refsSnapshot: NonNullable<MotionBrandAssetDigest['refs']>;
}

export interface MaterializeBrandAssetsResult extends MotionBrandSnapshotInspection {
  previewOnly: boolean;
  writtenFiles: string[];
  skippedLockedItems: string[];
  brandSnapshot?: MotionBrandAssetDigest;
}

function sha256Short(input: Buffer | string): string {
  return crypto.createHash('sha256').update(input).digest('hex').slice(0, 8);
}

function slugifySegment(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'asset';
}

async function writeImmutableBinaryIfMissing(absPath: string, content: Buffer | string): Promise<boolean> {
  await fs.mkdir(path.dirname(absPath), { recursive: true });
  try {
    await fs.writeFile(absPath, content, { flag: 'wx' });
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
      return false;
    }
    throw err;
  }
}

function extractDesignMdCustomProperties(designMd: string): Record<string, string> {
  const tokens: Record<string, string> = {};
  if (!designMd.trim()) {
    return tokens;
  }
  const cssVarRegex = /(--[a-zA-Z0-9_-]+)\s*:\s*([^;\n`]+)[;\n`]/g;
  let match: RegExpExecArray | null;
  while ((match = cssVarRegex.exec(designMd)) !== null) {
    const key = match[1]!.trim();
    const val = match[2]!.trim();
    if (key && val && !tokens[key]) {
      tokens[key] = val;
    }
  }
  return tokens;
}

interface ResolvedUpstreamBrandData {
  hasUpstreamBrand: boolean;
  currentDigest: string;
  designSystemId?: string;
  paletteCss: string;
  designMdTokens: Record<string, string>;
  designMdDigest: string;
  fontItems: Array<{
    artifactId: string;
    alias: string;
    family: string;
    weight: number;
    cssStyle: 'normal' | 'italic';
    mimeType: string;
    srcPath: string;
    destFileName: string;
  }>;
  iconItems: Array<{
    artifactId: string;
    alias: string;
    iconName: string;
    svg: string;
    destFileName: string;
  }>;
  logoItems: Array<{
    artifactId: string;
    alias: string;
    variantKey: string;
    svg: string;
    destFileName: string;
  }>;
  refsSnapshot: NonNullable<MotionBrandAssetDigest['refs']>;
  outdatedRefs: OutdatedLinkedRef[];
}

async function collectUpstreamBrandData(
  projectId: string,
  artifactId: string,
  homeDir?: string,
): Promise<ResolvedUpstreamBrandData> {
  const manifest = await readManifestOrThrow(projectId, homeDir);
  const targetMeta = manifest.artifacts.find((a) => a.id === artifactId);
  const bundle = await resolveLinkedAssetsBundle(projectId, artifactId, {
    homeDir,
    inlineBase64: false,
  });

  const designMd = await fs
    .readFile(getProjectDesignSystemPath(projectId, homeDir), 'utf8')
    .catch(() => '');
  const designMdTokens = extractDesignMdCustomProperties(designMd);
  const designMdDigest = designMd.trim() ? sha256Short(designMd) : '';

  const dsRef = bundle.resolvedRefs.find((r) => r.kind === 'design-system');
  const fontItems: ResolvedUpstreamBrandData['fontItems'] = [];
  for (const font of bundle.fonts) {
    const srcPath = path.join(
      getArtifactDir(projectId, font.artifactId, homeDir),
      'files',
      font.fileName,
    );
    const bytes = await fs.readFile(srcPath).catch(() => null);
    if (!bytes) continue;
    const ext = path.extname(font.fileName) || '.woff2';
    const stem = slugifySegment(path.basename(font.fileName, ext));
    const hash8 = sha256Short(bytes);
    fontItems.push({
      artifactId: font.artifactId,
      alias: font.alias,
      family: font.family,
      weight: font.weight,
      cssStyle: font.cssStyle,
      mimeType: font.mimeType,
      srcPath,
      destFileName: `${stem}-${hash8}${ext}`,
    });
  }

  const iconItems: ResolvedUpstreamBrandData['iconItems'] = [];
  const logoItems: ResolvedUpstreamBrandData['logoItems'] = [];
  const refsSnapshot: NonNullable<MotionBrandAssetDigest['refs']> = [];

  for (const ref of bundle.resolvedRefs) {
    let revision: number | undefined = ref.lastSyncedRevision;
    if (ref.kind === 'icon') {
      const payload = (await readTypedArtifactPayload(
        projectId,
        ref.artifactId,
        'icon',
        homeDir,
      )) as unknown as IconArtifactPayload | null;
      if (payload) {
        revision = payload.revision;
        for (const [iconName, entry] of Object.entries(payload.icons ?? {})) {
          if (typeof entry?.svg === 'string' && entry.svg.trim().startsWith('<svg')) {
            const hash8 = sha256Short(entry.svg);
            iconItems.push({
              artifactId: ref.artifactId,
              alias: ref.alias,
              iconName,
              svg: entry.svg,
              destFileName: `${slugifySegment(ref.alias)}-${slugifySegment(iconName)}-${hash8}.svg`,
            });
          }
        }
      }
    } else if (ref.kind === 'logo') {
      const payload = (await readTypedArtifactPayload(
        projectId,
        ref.artifactId,
        'logo',
        homeDir,
      )) as unknown as LogoArtifactPayload | null;
      if (payload) {
        revision = payload.revision;
        for (const [lockup, byColorway] of Object.entries(payload.variants ?? {})) {
          for (const [colorway, cell] of Object.entries(byColorway ?? {})) {
            if (typeof cell?.svg === 'string' && cell.svg.trim().startsWith('<svg')) {
              const hash8 = sha256Short(cell.svg);
              const variantKey = `${lockup}-${colorway}`;
              logoItems.push({
                artifactId: ref.artifactId,
                alias: ref.alias,
                variantKey,
                svg: cell.svg,
                destFileName: `${slugifySegment(ref.alias)}-${slugifySegment(variantKey)}-${hash8}.svg`,
              });
            }
          }
        }
      }
    } else if (ref.kind === 'palette' || ref.kind === 'font') {
      const payload = await readTypedArtifactPayload(projectId, ref.artifactId, ref.kind, homeDir);
      if (typeof payload?.revision === 'number') {
        revision = payload.revision;
      }
    }
    refsSnapshot.push({
      artifactId: ref.artifactId,
      kind: ref.kind,
      alias: ref.alias,
      ...(revision !== undefined ? { revision } : {}),
    });
  }

  const hasUpstreamBrand =
    bundle.resolvedRefs.length > 0 ||
    Boolean(designMd.trim()) ||
    Boolean(targetMeta?.designSystemId);

  const digestPayload = JSON.stringify({
    designSystemId: dsRef?.artifactId ?? targetMeta?.designSystemId ?? null,
    designMdDigest,
    paletteCss: bundle.paletteCss,
    fonts: fontItems.map((f) => f.destFileName).sort(),
    icons: iconItems.map((i) => i.destFileName).sort(),
    logos: logoItems.map((l) => l.destFileName).sort(),
    refs: refsSnapshot,
  });
  const currentDigest = crypto.createHash('sha256').update(digestPayload).digest('hex').slice(0, 16);

  return {
    hasUpstreamBrand,
    currentDigest,
    ...(dsRef?.artifactId ? { designSystemId: dsRef.artifactId } : {}),
    paletteCss: bundle.paletteCss,
    designMdTokens,
    designMdDigest,
    fontItems,
    iconItems,
    logoItems,
    refsSnapshot,
    outdatedRefs: bundle.outdatedRefs,
  };
}

export async function inspectMotionBrandStatus(params: {
  projectId: string;
  artifactId: string;
  motionMeta: Pick<MotionVibitMeta, 'brandSnapshot'>;
  homeDir?: string;
}): Promise<MotionBrandSnapshotInspection> {
  const upstream = await collectUpstreamBrandData(
    params.projectId,
    params.artifactId,
    params.homeDir,
  );
  const syncedDigest = params.motionMeta.brandSnapshot?.digest;
  const syncedRefs = params.motionMeta.brandSnapshot?.refs ?? [];
  const outdatedBrandRefs: MotionOutdatedBrandRef[] = upstream.outdatedRefs.map((r) => ({
    artifactId: r.artifactId,
    kind: r.kind,
    alias: r.alias,
    previousRevision: r.lastSyncedRevision ?? 0,
    currentRevision: r.currentRevision,
  }));

  for (const curRef of upstream.refsSnapshot) {
    if (outdatedBrandRefs.some((o) => o.artifactId === curRef.artifactId && o.alias === curRef.alias)) {
      continue;
    }
    const prevRef = syncedRefs.find(
      (r) => r.artifactId === curRef.artifactId && r.alias === curRef.alias,
    );
    if (
      prevRef &&
      typeof curRef.revision === 'number' &&
      typeof prevRef.revision === 'number' &&
      curRef.revision !== prevRef.revision
    ) {
      outdatedBrandRefs.push({
        artifactId: curRef.artifactId,
        kind: curRef.kind,
        alias: curRef.alias,
        previousRevision: prevRef.revision,
        currentRevision: curRef.revision,
      });
    } else if (
      syncedDigest &&
      syncedDigest !== upstream.currentDigest &&
      (curRef.kind === 'palette' || curRef.kind === 'font' || curRef.kind === 'design-system')
    ) {
      const prevRev = prevRef?.revision ?? 1;
      const curRev =
        typeof curRef.revision === 'number' && curRef.revision > prevRev
          ? curRef.revision
          : prevRev + 1;
      outdatedBrandRefs.push({
        artifactId: curRef.artifactId,
        kind: curRef.kind,
        alias: curRef.alias,
        previousRevision: prevRev,
        currentRevision: curRev,
      });
    }
  }

  const changedItems: string[] = [];

  if (upstream.hasUpstreamBrand && syncedDigest !== upstream.currentDigest) {
    if (!syncedDigest) {
      changedItems.push('initial-brand-materialization');
    } else {
      changedItems.push('brand-digest-changed');
    }
    for (const ref of outdatedBrandRefs) {
      changedItems.push(`${ref.kind}:${ref.alias}@rev${ref.currentRevision}`);
    }
  }

  const brandOutdated = Boolean(
    upstream.hasUpstreamBrand &&
      ((syncedDigest && syncedDigest !== upstream.currentDigest) ||
        outdatedBrandRefs.length > 0),
  );

  return {
    brandOutdated,
    hasUpstreamBrand: upstream.hasUpstreamBrand,
    currentDigest: upstream.currentDigest,
    ...(syncedDigest ? { syncedDigest } : {}),
    ...(upstream.designSystemId ? { designSystemId: upstream.designSystemId } : {}),
    changedItems,
    outdatedRefs: upstream.outdatedRefs,
    outdatedBrandRefs,
    refsSnapshot: upstream.refsSnapshot,
  };
}

export async function materializeMotionBrandAssets(params: {
  projectId: string;
  artifactId: string;
  artifactDir: string;
  motionMeta: Pick<MotionVibitMeta, 'brandSnapshot'>;
  motionLocks: MotionLocks;
  previewOnly?: boolean;
  homeDir?: string;
}): Promise<MaterializeBrandAssetsResult> {
  const upstream = await collectUpstreamBrandData(
    params.projectId,
    params.artifactId,
    params.homeDir,
  );
  const status = await inspectMotionBrandStatus(params);
  const previewOnly = params.previewOnly === true;
  const writtenFiles: string[] = [];
  const skippedLockedItems: string[] = [];

  if (params.motionLocks.artifact) {
    skippedLockedItems.push('artifact');
  }

  if (previewOnly || params.motionLocks.artifact) {
    return {
      ...status,
      previewOnly,
      writtenFiles,
      skippedLockedItems,
    };
  }

  const brandDir = path.join(params.artifactDir, 'assets', 'brand');
  await fs.mkdir(brandDir, { recursive: true });

  const fontFaceRules: string[] = [];
  const fontVars = new Map<string, string>();
  for (const font of upstream.fontItems) {
    const destRel = `assets/brand/fonts/${font.destFileName}`;
    const destAbs = path.join(params.artifactDir, ...destRel.split('/'));
    if (!fsSync.existsSync(destAbs)) {
      await fs.mkdir(path.dirname(destAbs), { recursive: true });
      try {
        await fs.copyFile(font.srcPath, destAbs, fsSync.constants.COPYFILE_FICLONE);
      } catch {
        await fs.copyFile(font.srcPath, destAbs);
      }
      writtenFiles.push(destRel);
    }
    fontFaceRules.push(
      buildWorkspaceFontFaceRule(
        {
          family: font.family,
          file: font.destFileName,
          mimeType: font.mimeType,
          weight: String(font.weight),
          style: font.cssStyle,
        },
        `./fonts/${font.destFileName}`,
      ),
    );
    if (!fontVars.has(font.alias)) {
      fontVars.set(font.alias, `  --ae-font-${font.alias}: ${JSON.stringify(font.family)}, sans-serif;`);
    }
  }

  for (const icon of upstream.iconItems) {
    if (params.motionLocks.elements.includes(`brand:icon:${icon.iconName}`)) {
      skippedLockedItems.push(`icon:${icon.iconName}`);
      continue;
    }
    const destRel = `assets/brand/icons/${icon.destFileName}`;
    const created = await writeImmutableBinaryIfMissing(
      path.join(params.artifactDir, ...destRel.split('/')),
      Buffer.from(icon.svg, 'utf8'),
    );
    if (created) writtenFiles.push(destRel);
  }

  for (const logo of upstream.logoItems) {
    if (params.motionLocks.elements.includes(`brand:logo:${logo.variantKey}`)) {
      skippedLockedItems.push(`logo:${logo.variantKey}`);
      continue;
    }
    const destRel = `assets/brand/logos/${logo.destFileName}`;
    const created = await writeImmutableBinaryIfMissing(
      path.join(params.artifactDir, ...destRel.split('/')),
      Buffer.from(logo.svg, 'utf8'),
    );
    if (created) writtenFiles.push(destRel);
  }

  const designTokenLines = Object.entries(upstream.designMdTokens).map(
    ([k, v]) => `  ${k}: ${v};`,
  );
  const defaultTokensBlock =
    !upstream.paletteCss && designTokenLines.length === 0
      ? `:root {\n  --color-background: #0c0d10;\n  --color-foreground: #f5f6f8;\n  --color-primary: #e07a5f;\n}`
      : '';
  const extraRootVars = [...fontVars.values(), ...designTokenLines];
  const extraRootBlock =
    extraRootVars.length > 0 ? `:root {\n${extraRootVars.join('\n')}\n}` : '';

  const cssSections = [
    `/* vibit materialized brand snapshot (${upstream.currentDigest}) */`,
    ...fontFaceRules,
    upstream.paletteCss,
    extraRootBlock,
    defaultTokensBlock,
  ].filter(Boolean);

  const tokensRel = 'assets/brand/brand-tokens.css';
  await writeFileAtomic(
    path.join(params.artifactDir, ...tokensRel.split('/')),
    cssSections.join('\n\n') + '\n',
  );
  writtenFiles.push(tokensRel);

  const brandSnapshot: MotionBrandAssetDigest = {
    syncedAt: new Date().toISOString(),
    digest: upstream.currentDigest,
    ...(upstream.designSystemId ? { designSystemId: upstream.designSystemId } : {}),
    ...(upstream.refsSnapshot.length > 0 ? { refs: upstream.refsSnapshot } : {}),
  };

  return {
    ...status,
    brandOutdated: false,
    syncedDigest: brandSnapshot.digest,
    previewOnly: false,
    writtenFiles,
    skippedLockedItems,
    brandSnapshot,
  };
}
