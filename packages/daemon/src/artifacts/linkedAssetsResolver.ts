import fs from 'node:fs/promises';
import path from 'node:path';
import {
  buildWorkspaceFontFaceRule,
  getArtifactDir,
  inferCssFontFormat,
} from '@antielement/shared';
import { StoreError } from '../store.js';
import {
  assertSafeIdOrBadRequest,
  readDomainPayloadOrDefault,
  readExtendedManifestOrThrow,
} from './artifactStorage.js';
import {
  SEMANTIC_TOKEN_KEYS,
  type ArtifactRef,
  type ExtendedArtifactMeta,
  type ExtendedProjectManifest,
  type FontArtifactPayload,
  type IconArtifactPayload,
  type LinkedAssetsBundle,
  type LogoArtifactPayload,
  type OutdatedLinkedRef,
  type PaletteArtifactPayload,
  type ResolvedLinkedFontAsset,
} from './contractTypes.js';
import { createDefaultFontPayload } from './fontArtifactHelpers.js';
import { createDefaultIconPayload } from './iconArtifactHelpers.js';
import { createDefaultPalettePayload } from './paletteEngine.js';

export interface ResolveLinkedAssetsOptions {
  homeDir?: string;
  /** Base URL for live `@font-face` HTTP endpoints (e.g. `http://127.0.0.1:47821`). Defaults to `""` (root-relative). */
  daemonBaseUrl?: string;
  /** Whether to populate base64 data-URI `@font-face` rules for offline HTML/ZIP export (defaults to `true`). */
  inlineBase64?: boolean;
  /** Optional pre-resolved `refs` override; otherwise resolved via `Direct > Transitive DS` from manifest. */
  refs?: ArtifactRef[];
}

interface TaggedResolvedRef {
  ref: ArtifactRef;
  origin: 'direct' | 'transitive';
}

function normalizeDirectRefs(meta: ExtendedArtifactMeta): ArtifactRef[] {
  const direct = Array.isArray(meta.refs) ? [...meta.refs] : [];
  if (
    meta.designSystemId &&
    !direct.some((r) => r.kind === 'design-system' && r.artifactId === meta.designSystemId)
  ) {
    direct.push({
      artifactId: meta.designSystemId,
      kind: 'design-system',
      alias: 'ds',
    });
  }
  return direct;
}

/**
 * Resolves effective outbound references for an artifact following `Direct > Transitive DS` precedence.
 * Direct references come first in `resolvedRefs` and supersede any transitive DS reference with
 * the same `artifactId` or `(kind, alias)`.
 */
export function resolveEffectiveArtifactRefsForBundle(
  manifest: ExtendedProjectManifest,
  targetMeta: ExtendedArtifactMeta,
): { resolvedRefs: ArtifactRef[]; tagged: TaggedResolvedRef[] } {
  const byId = new Map<string, ExtendedArtifactMeta>();
  for (const a of manifest.artifacts) {
    if (!a.archived) byId.set(a.id, a);
  }

  const directRefs = normalizeDirectRefs(targetMeta).filter((r) => byId.has(r.artifactId));
  const seenIds = new Set<string>();
  const seenKindAliases = new Set<string>();
  const tagged: TaggedResolvedRef[] = [];

  for (const ref of directRefs) {
    const ka = `${ref.kind}::${ref.alias}`;
    if (seenIds.has(ref.artifactId) || seenKindAliases.has(ka)) continue;
    seenIds.add(ref.artifactId);
    seenKindAliases.add(ka);
    tagged.push({ ref, origin: 'direct' });
  }

  const dsRef = directRefs.find((r) => r.kind === 'design-system');
  if (dsRef) {
    const dsMeta = byId.get(dsRef.artifactId);
    if (dsMeta && Array.isArray(dsMeta.refs)) {
      for (const transRef of dsMeta.refs) {
        if (transRef.kind === 'design-system' || transRef.kind === 'design') continue;
        if (!byId.has(transRef.artifactId)) continue;
        const ka = `${transRef.kind}::${transRef.alias}`;
        if (seenIds.has(transRef.artifactId) || seenKindAliases.has(ka)) continue;
        seenIds.add(transRef.artifactId);
        seenKindAliases.add(ka);
        tagged.push({ ref: transRef, origin: 'transitive' });
      }
    }
  }

  return {
    resolvedRefs: tagged.map((t) => t.ref),
    tagged,
  };
}

function buildMergedPalettesCss(
  orderedPalettes: Array<{ alias: string; payload: PaletteArtifactPayload }>,
): string {
  if (orderedPalettes.length === 0) return '';
  const rootDecls = new Map<string, string>();
  const darkDecls = new Map<string, string>();

  // Ordered from lowest precedence (transitive DS) to highest precedence (direct ref),
  // so direct palette variables cleanly override transitive DS variables.
  for (const { alias, payload } of orderedPalettes) {
    const rawPayload = payload as unknown as Record<string, unknown>;
    const semanticSrc = (
      rawPayload.semanticTokens && typeof rawPayload.semanticTokens === 'object'
        ? rawPayload.semanticTokens
        : payload.semantic
    ) as PaletteArtifactPayload['semantic'] | undefined;
    const lightMap = semanticSrc?.light ?? payload.semantic.light;
    const darkMap = semanticSrc?.dark ?? payload.semantic.dark;

    for (const key of SEMANTIC_TOKEN_KEYS) {
      const lv = lightMap[key] ?? payload.semantic.light[key];
      const dv = darkMap[key] ?? payload.semantic.dark[key];
      rootDecls.set(`--color-${key}`, lv);
      rootDecls.set(`--ae-color-${key}`, lv);
      rootDecls.set(`--ae-palette-${alias}-${key}`, lv);
      darkDecls.set(`--color-${key}`, dv);
      darkDecls.set(`--ae-color-${key}`, dv);
      darkDecls.set(`--ae-palette-${alias}-${key}`, dv);
    }
    const rampsList = Array.isArray(payload.ramps) ? payload.ramps : [];
    for (const ramp of rampsList) {
      const rawRamp = ramp as unknown as {
        id: string;
        swatches?: unknown;
        steps?: unknown;
      };
      const rawSwatches = rawRamp.swatches ?? rawRamp.steps;
      if (Array.isArray(rawSwatches)) {
        for (const sw of rawSwatches) {
          if (sw && typeof sw === 'object' && 'step' in sw && 'hex' in sw) {
            const step = String((sw as { step: unknown }).step);
            const hex = String((sw as { hex: unknown }).hex);
            rootDecls.set(`--color-${ramp.id}-${step}`, hex);
            rootDecls.set(`--ae-palette-${alias}-${ramp.id}-${step}`, hex);
          }
        }
      } else if (rawSwatches && typeof rawSwatches === 'object') {
        for (const [step, val] of Object.entries(rawSwatches as Record<string, unknown>)) {
          const hex =
            typeof val === 'string'
              ? val
              : val && typeof val === 'object' && 'hex' in val
                ? String((val as { hex: unknown }).hex)
                : '';
          if (hex) {
            rootDecls.set(`--color-${ramp.id}-${step}`, hex);
            rootDecls.set(`--ae-palette-${alias}-${ramp.id}-${step}`, hex);
          }
        }
      }
    }
    for (const [customKey, val] of Object.entries(payload.customTokens ?? {})) {
      rootDecls.set(`--color-${customKey}`, val.light);
      if (val.dark) darkDecls.set(`--color-${customKey}`, val.dark);
    }
  }

  const lines: string[] = [':root {'];
  for (const [prop, val] of rootDecls.entries()) {
    lines.push(`  ${prop}: ${val};`);
  }
  lines.push('}', '[data-theme="dark"] {');
  for (const [prop, val] of darkDecls.entries()) {
    lines.push(`  ${prop}: ${val};`);
  }
  lines.push('}');
  return lines.join('\n');
}

function inferFontMimeType(fileName: string, explicitMime?: string): string {
  if (explicitMime && explicitMime.startsWith('font/')) return explicitMime;
  const fmt = inferCssFontFormat(fileName);
  if (fmt === 'woff2') return 'font/woff2';
  if (fmt === 'woff') return 'font/woff';
  if (fmt === 'opentype') return 'font/otf';
  return 'font/ttf';
}

export async function resolveLinkedAssetsBundle(
  projectId: string,
  artifactId: string,
  options: ResolveLinkedAssetsOptions = {},
): Promise<LinkedAssetsBundle> {
  assertSafeIdOrBadRequest(artifactId, 'artifactId');
  const manifest = await readExtendedManifestOrThrow(projectId, options.homeDir);
  const targetMeta = manifest.artifacts.find((a) => a.id === artifactId);
  if (!targetMeta) {
    throw new StoreError(404, `Artifact "${artifactId}" not found in project "${projectId}".`);
  }

  const metaById = new Map<string, ExtendedArtifactMeta>();
  for (const a of manifest.artifacts) {
    if (!a.archived) metaById.set(a.id, a);
  }

  const { resolvedRefs, tagged } = options.refs
    ? {
        resolvedRefs: options.refs,
        tagged: options.refs.map((ref) => ({ ref, origin: 'direct' as const })),
      }
    : resolveEffectiveArtifactRefsForBundle(manifest, targetMeta);

  // 1. Palettes: emit transitive first, direct second so direct overrides transitive in CSS
  const transitivePalettes = tagged.filter(
    (t) => t.ref.kind === 'palette' && t.origin === 'transitive',
  );
  const directPalettes = tagged.filter((t) => t.ref.kind === 'palette' && t.origin === 'direct');
  const cascadePaletteRefs = [...transitivePalettes, ...directPalettes];

  const loadedPalettes: Array<{ alias: string; payload: PaletteArtifactPayload }> = [];
  for (const { ref } of cascadePaletteRefs) {
    if (!metaById.has(ref.artifactId)) continue;
    const payload = await readDomainPayloadOrDefault(
      projectId,
      ref.artifactId,
      'palette',
      () => createDefaultPalettePayload(),
      options.homeDir,
    );
    loadedPalettes.push({ alias: ref.alias, payload });
  }

  const paletteCss = buildMergedPalettesCss(loadedPalettes);
  const paletteStyleTag = paletteCss
    ? `<style id="ae-linked-palettes" data-ae-linked-palettes="1">\n${paletteCss}\n</style>`
    : '';

  // 2. Fonts: Direct > Transitive priority; build live HTTP URLs + base64 offline data URIs
  const basePrefix = (options.daemonBaseUrl ?? '').replace(/\/+$/, '');
  const inlineBase64 = options.inlineBase64 !== false;
  const fontRefs = tagged.filter((t) => t.ref.kind === 'font');
  const seenFontFaces = new Set<string>();
  const fonts: ResolvedLinkedFontAsset[] = [];
  const liveRules: string[] = [];
  const offlineRules: string[] = [];
  const fontAliasVars: string[] = [];

  for (const { ref } of fontRefs) {
    const fontMeta = metaById.get(ref.artifactId);
    if (!fontMeta) continue;
    const payload: FontArtifactPayload = await readDomainPayloadOrDefault(
      projectId,
      ref.artifactId,
      'font',
      () => createDefaultFontPayload(fontMeta.title),
      options.homeDir,
    );
    fontAliasVars.push(
      `  --ae-font-${ref.alias}: ${JSON.stringify(payload.family)}, ${payload.fallback ?? 'sans-serif'};`,
    );

    const filesDir = path.join(
      getArtifactDir(projectId, ref.artifactId, options.homeDir),
      'files',
    );
    for (const st of payload.styles) {
      const fileName = st.woff2File ?? st.ttfFile ?? st.sourceFile;
      if (!fileName) continue;
      const faceKey = `${payload.family.toLowerCase()}::${st.weight}::${st.cssStyle}`;
      if (seenFontFaces.has(faceKey)) continue;
      seenFontFaces.add(faceKey);

      const format = inferCssFontFormat(fileName);
      const mimeType = inferFontMimeType(fileName, st.mimeType);
      const liveUrl = `${basePrefix}/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(ref.artifactId)}/files/${encodeURIComponent(fileName)}?v=${encodeURIComponent(st.revision)}`;

      liveRules.push(
        buildWorkspaceFontFaceRule(
          {
            family: payload.family,
            file: fileName,
            mimeType,
            weight: String(st.weight),
            style: st.cssStyle,
          },
          liveUrl,
        ),
      );

      let dataUri: string | undefined;
      if (inlineBase64) {
        const bytes = await fs.readFile(path.join(filesDir, fileName)).catch(() => null);
        if (bytes) {
          dataUri = `data:${mimeType};base64,${bytes.toString('base64')}`;
          offlineRules.push(
            buildWorkspaceFontFaceRule(
              {
                family: payload.family,
                file: fileName,
                mimeType,
                weight: String(st.weight),
                style: st.cssStyle,
              },
              dataUri,
            ),
          );
        }
      }

      fonts.push({
        artifactId: ref.artifactId,
        alias: ref.alias,
        family: payload.family,
        styleName: st.styleName,
        weight: st.weight,
        cssStyle: st.cssStyle,
        fileName,
        format,
        mimeType,
        liveUrl,
        ...(dataUri ? { dataUri } : {}),
      });
    }
  }

  const fontVarBlock =
    fontAliasVars.length > 0 ? `:root {\n${fontAliasVars.join('\n')}\n}` : '';
  const liveFontCss = [...liveRules, fontVarBlock].filter(Boolean).join('\n\n');
  const offlineFontCss = [...offlineRules, fontVarBlock].filter(Boolean).join('\n\n');

  const liveFontStyleTag = liveFontCss
    ? `<style id="ae-linked-fonts" data-ae-linked-fonts="1">\n${liveFontCss}\n</style>`
    : '';
  const offlineFontStyleTag = offlineFontCss
    ? `<style id="ae-linked-fonts" data-ae-linked-fonts="1">\n${offlineFontCss}\n</style>`
    : '';
  const offlineCombinedStyleHtml = [paletteStyleTag, offlineFontStyleTag]
    .filter(Boolean)
    .join('\n');

  // 3. Outdated icon / logo snapshot check
  const outdatedRefs: OutdatedLinkedRef[] = [];
  for (const { ref } of tagged) {
    if (ref.kind !== 'icon' && ref.kind !== 'logo') continue;
    const upstreamMeta = metaById.get(ref.artifactId);
    if (!upstreamMeta) continue;

    let currentRevision = 0;
    if (ref.kind === 'icon') {
      const iconPayload = await readDomainPayloadOrDefault<IconArtifactPayload>(
        projectId,
        ref.artifactId,
        'icon',
        createDefaultIconPayload,
        options.homeDir,
      );
      currentRevision = iconPayload.revision ?? 0;
    } else {
      const logoPayload = await readDomainPayloadOrDefault<LogoArtifactPayload>(
        projectId,
        ref.artifactId,
        'logo',
        () => ({
          schemaVersion: 1,
          revision: 0,
          clearspaceRatio: 0.25,
          variants: {},
          candidates: [],
        }),
        options.homeDir,
      );
      currentRevision = logoPayload.revision ?? 0;
    }

    if (
      currentRevision > 0 &&
      (ref.lastSyncedRevision === undefined || ref.lastSyncedRevision < currentRevision)
    ) {
      outdatedRefs.push({
        artifactId: ref.artifactId,
        kind: ref.kind,
        alias: ref.alias,
        ...(upstreamMeta.title ? { title: upstreamMeta.title } : {}),
        currentRevision,
        ...(ref.lastSyncedRevision !== undefined
          ? { lastSyncedRevision: ref.lastSyncedRevision }
          : {}),
      });
    }
  }

  return {
    projectId,
    artifactId,
    resolvedRefs,
    paletteCss,
    paletteStyleTag,
    liveFontCss,
    liveFontStyleTag,
    offlineFontCss,
    offlineCombinedStyleHtml,
    fonts,
    outdatedRefs,
  };
}

/**
 * Injects or updates `#ae-linked-palettes` and `#ae-linked-fonts` `<style>` blocks inside
 * an HTML document (`mode: 'live'` for runtime preview, `mode: 'offline'` for static HTML/ZIP export).
 */
export function injectLinkedAssetsIntoHtml(
  html: string,
  bundle: LinkedAssetsBundle,
  mode: 'live' | 'offline' = 'offline',
): string {
  const cleaned = html
    .replace(/<style\b[^>]*\bid=["']ae-linked-palettes["'][^>]*>[\s\S]*?<\/style\s*>\s*/gi, '')
    .replace(/<style\b[^>]*\bid=["']ae-linked-fonts["'][^>]*>[\s\S]*?<\/style\s*>\s*/gi, '');

  const injection =
    mode === 'offline'
      ? bundle.offlineCombinedStyleHtml
      : [bundle.paletteStyleTag, bundle.liveFontStyleTag].filter(Boolean).join('\n');

  if (!injection) return cleaned;

  const headCloseIdx = cleaned.search(/<\/head\s*>/i);
  if (headCloseIdx !== -1) {
    return `${cleaned.slice(0, headCloseIdx)}${injection}\n${cleaned.slice(headCloseIdx)}`;
  }
  return `${injection}\n${cleaned}`;
}
