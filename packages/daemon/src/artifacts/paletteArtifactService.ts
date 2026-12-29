import { buildPaletteArtifactSummary } from '@antielement/shared';
import { readTypedArtifactPayload } from '../store/payloadStore.js';
import crypto from 'node:crypto';
import path from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import { getArtifactDir } from '@antielement/shared';
import { StoreError, withProjectLock, writeFileAtomic } from '../store.js';
import {
  loadOrInitDomainArtifactMeta,
  saveDomainPayloadAndMeta,
} from './artifactStorage.js';
import {
  DEFAULT_COLOR_RAMP_STEPS,
  type OklchColor,
  type PaletteColorRamp,
} from './contractTypes.js';
import {
  computeApcaContrast,
  computeWcagContrast,
  createDefaultPalettePayload,
  deriveSemanticThemesFromRamps,
  exportPaletteTailwindV4Css,
  exportPaletteTokensCss,
  exportPaletteTokensJson,
  generateColorRamp,
  normalizeColorToHex,
  normalizePaletteArtifactPayload,
  parsePaletteTokensInput,
} from './paletteEngine.js';

type Body = Record<string, unknown>;

function slugifyRampId(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36);
  return cleaned || 'brand';
}

export { buildPaletteArtifactSummary };

export async function handlePaletteArtifactOp(
  projectId: string,
  artifactId: string,
  op: string,
  body: Body = {},
  homeDir?: string,
) {
  const resolvedOp = (op || (typeof body.op === 'string' ? body.op : '')).trim();

  return withProjectLock(projectId, homeDir, async () => {
    const isReadOnly =
      resolvedOp === 'export' || resolvedOp === 'contrast' || resolvedOp === 'get';
    const manifestCtx = await loadOrInitDomainArtifactMeta(projectId, artifactId, 'palette', {
      homeDir,
      defaultTitle: typeof body.title === 'string' ? body.title : undefined,
      requireUnlocked: !isReadOnly,
      createIfMissing: !isReadOnly,
    });
    const artifactDir = getArtifactDir(projectId, artifactId, homeDir);
    const payload = normalizePaletteArtifactPayload(
      await readTypedArtifactPayload(projectId, artifactId, 'palette', homeDir),
    );

    switch (resolvedOp) {
      case 'generate-ramp': {
        const seedInput = body.seed as string | OklchColor | undefined;
        if (!seedInput) {
          throw new StoreError(400, 'seed (hex or OKLCH) is required for generate-ramp.');
        }
        const rawName = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : 'Primary';
        const rampId = slugifyRampId(
          typeof body.id === 'string' && body.id.trim() ? body.id : rawName,
        );
        const role =
          body.role === 'primary' ||
          body.role === 'secondary' ||
          body.role === 'neutral' ||
          body.role === 'semantic' ||
          body.role === 'custom'
            ? body.role
            : rampId === 'primary'
              ? 'primary'
              : rampId === 'neutral'
                ? 'neutral'
                : 'custom';

        const steps =
          Array.isArray(body.steps) && body.steps.length > 0
            ? body.steps
                .filter((n): n is number => typeof n === 'number' && Number.isFinite(n))
                .map((n) => Math.max(0, Math.min(1000, Math.round(n))))
            : [...DEFAULT_COLOR_RAMP_STEPS];

        const swatches = generateColorRamp(seedInput, steps);
        const seedHex = normalizeColorToHex(seedInput);
        const nextRamp: PaletteColorRamp = {
          id: rampId,
          name: rawName,
          role,
          seed: seedHex,
          swatches,
        };

        const existingIdx = payload.ramps.findIndex((r) => r.id === rampId);
        if (existingIdx >= 0) {
          payload.ramps[existingIdx] = nextRamp;
        } else {
          payload.ramps.push(nextRamp);
        }

        if (body.updateSemantic !== false && (role === 'primary' || role === 'neutral')) {
          payload.semantic = deriveSemanticThemesFromRamps(payload.ramps);
        }
        payload.revision += 1;

        const summary = buildPaletteArtifactSummary(payload);
        await saveDomainPayloadAndMeta(manifestCtx, payload, summary, homeDir);
        return {
          ramp: nextRamp,
          revision: payload.revision,
          summary,
          payload,
        };
      }

      case 'import-tokens': {
        if (body.source === undefined) {
          throw new StoreError(400, 'source (CSS variables string or JSON tokens) is required.');
        }
        const merge = body.merge !== false;
        const base = merge ? payload : { ...createDefaultPalettePayload(), ramps: [] };
        const parsed = parsePaletteTokensInput(body.source, base);

        payload.ramps = parsed.ramps;
        payload.semantic = parsed.semantic;
        if (Object.keys(parsed.customTokens).length > 0) {
          payload.customTokens = parsed.customTokens;
        } else {
          delete payload.customTokens;
        }
        payload.revision += 1;

        const summary = buildPaletteArtifactSummary(payload);
        await saveDomainPayloadAndMeta(manifestCtx, payload, summary, homeDir);
        return {
          revision: payload.revision,
          summary,
          payload,
        };
      }

      case 'contrast': {
        const fg = typeof body.fg === 'string' ? body.fg : payload.semantic.light.foreground;
        const bg = typeof body.bg === 'string' ? body.bg : payload.semantic.light.background;
        return {
          wcag: computeWcagContrast(fg, bg),
          apca: computeApcaContrast(fg, bg),
        };
      }

      case 'export': {
        const tokensCss = exportPaletteTokensCss(payload);
        const tailwindCss = exportPaletteTailwindV4Css(payload);
        const tokensJson = exportPaletteTokensJson(payload);

        if (body.format === 'zip') {
          const zipFiles: Record<string, Uint8Array> = {
            'tokens.css': strToU8(tokensCss),
            'tailwind-theme.css': strToU8(tailwindCss),
            'tokens.json': strToU8(tokensJson),
          };
          const zipBytes = Buffer.from(zipSync(zipFiles));
          const zipPath = path.join(artifactDir, 'exports', `${crypto.randomUUID()}.zip`);
          await writeFileAtomic(zipPath, zipBytes);
          return {
            tokensCss,
            tailwindCss,
            tokensJson,
            zipPath,
            fileName: `${artifactId}-palette-tokens.zip`,
            zipBuffer: zipBytes,
            zipBase64: zipBytes.toString('base64'),
          };
        }

        return {
          tokensCss,
          tailwindCss,
          tokensJson,
        };
      }

      case 'get':
        return {
          payload,
          summary: buildPaletteArtifactSummary(payload),
        };

      default:
        throw new StoreError(404, `Unknown palette artifact operation "${resolvedOp}".`);
    }
  });
}
