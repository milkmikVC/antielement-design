import { readTypedArtifactPayload } from '../store/payloadStore.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  buildWorkspaceFontFaceRule,
  getArtifactDir,
  inferCssFontFormat,
} from '@antielement/shared';
import { resolveEffectiveArtifactRefs } from '../store/refsValidator.js';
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
  type LinkedAssetsBundle,
  type OutdatedLinkedRef,
  type PaletteArtifactPayload,
  type ResolvedLinkedFontAsset,
} from './contractTypes.js';
import { createDefaultFontPayload } from './fontArtifactHelpers.js';
import { normalizePaletteArtifactPayload } from './paletteEngine.js';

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

export function resolveEffectiveArtifactRefsForBundle(
  manifest: ExtendedProjectManifest,
  targetMeta: ExtendedArtifactMeta,
): { resolvedRefs: ArtifactRef[]; tagged: TaggedResolvedRef[] } {
  const { refs } = resolveEffectiveArtifactRefs(manifest, targetMeta);
  const tagged = refs.map<TaggedResolvedRef>(({ source, viaDesignSystemId: _, ...ref }) => ({
    ref, origin: source === 'direct' ? 'direct' : 'transitive',
  }));
  return { resolvedRefs: tagged.map(t => t.ref), tagged };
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
    const { light: lightMap, dark: darkMap } = payload.semantic;
    for (const key of SEMANTIC_TOKEN_KEYS) {
      const lv = lightMap[key];
      const dv = darkMap[key];
      rootDecls.set(`--color-${key}`, lv);
      rootDecls.set(`--ae-color-${key}`, lv);
      rootDecls.set(`--ae-palette-${alias}-${key}`, lv);
      darkDecls.set(`--color-${key}`, dv);
      darkDecls.set(`--ae-color-${key}`, dv);
      darkDecls.set(`--ae-palette-${alias}-${key}`, dv);
    }
    for (const ramp of payload.ramps) {
      for (const { step, hex } of ramp.swatches) {
        rootDecls.set('--color-' + ramp.id + '-' + step, hex);
        rootDecls.set('--ae-palette-' + alias + '-' + ramp.id + '-' + step, hex);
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
    const payload = normalizePaletteArtifactPayload(
      await readTypedArtifactPayload(projectId, ref.artifactId, 'palette', options.homeDir),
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

    const payload = await readTypedArtifactPayload(projectId, ref.artifactId, ref.kind, options.homeDir);
    const currentRevision = typeof payload?.revision === 'number' ? payload.revision : 0;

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
