import crypto from 'node:crypto';
import path from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import { getArtifactDir } from '@antielement/shared';
import { StoreError, withProjectLock, writeFileAtomic } from '../store.js';
import {
  loadOrInitDomainArtifactMeta,
  readDomainPayloadOrDefault,
  readExtendedArtifactLocks,
  saveDomainPayloadAndMeta,
} from './artifactStorage.js';
import {
  DEFAULT_COLOR_RAMP_STEPS,
  SEMANTIC_TOKEN_KEYS,
  type ArtifactSummary,
  type OklchColor,
  type PaletteArtifactPayload,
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

export function buildPaletteArtifactSummary(rawPayload: PaletteArtifactPayload): ArtifactSummary {
  const payload = normalizePaletteArtifactPayload(rawPayload);
  const primaryColors: string[] = [];
  for (const ramp of payload.ramps) {
    const mid =
      ramp.swatches.find((s) => s.step === 500) ??
      ramp.swatches.find((s) => s.step === 600) ??
      ramp.swatches[Math.floor(ramp.swatches.length / 2)];
    if (mid && !primaryColors.includes(mid.hex) && primaryColors.length < 6) {
      primaryColors.push(mid.hex);
    }
  }
  if (primaryColors.length < 4 && payload.semantic?.light?.accent) {
    if (!primaryColors.includes(payload.semantic.light.accent)) {
      primaryColors.unshift(payload.semantic.light.accent);
    }
  }

  const rampSwatchCount = payload.ramps.reduce((sum, r) => sum + r.swatches.length, 0);
  const customCount = Object.keys(payload.customTokens ?? {}).length;
  const hasDarkTheme = Boolean(
    payload.semantic?.dark &&
      payload.semantic.dark.background !== payload.semantic.light.background,
  );

  return {
    kind: 'palette',
    primaryColors: primaryColors.slice(0, 6),
    tokenCount: rampSwatchCount + SEMANTIC_TOKEN_KEYS.length * 2 + customCount,
    hasDarkTheme,
  };
}

function assertPaletteItemsUnlocked(
  lockedItems: string[] | undefined,
  candidateKeys: string[],
): void {
  if (!lockedItems || lockedItems.length === 0) return;
  const lockedSet = new Set(lockedItems.map((s) => s.trim().toLowerCase()));
  for (const key of candidateKeys) {
    if (lockedSet.has(key.toLowerCase())) {
      throw new StoreError(
        423,
        `Palette item "${key}" is locked and cannot be overwritten.`,
        'ITEM_LOCKED',
      );
    }
  }
}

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
      requireUnlocked: !isReadOnly,
      createIfMissing: !isReadOnly,
    });
    const artifactDir = getArtifactDir(projectId, artifactId, homeDir);
    const rawFilePath = path.join(artifactDir, 'palette-artifact.json');
    const rawDiskPayload = await import('node:fs/promises')
      .then((m) => m.readFile(rawFilePath, 'utf8'))
      .then((txt) => JSON.parse(txt) as unknown)
      .catch((err) => {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw err;
      });
    const payload =
      rawDiskPayload && typeof rawDiskPayload === 'object' && Object.keys(rawDiskPayload).length > 0
        ? normalizePaletteArtifactPayload(rawDiskPayload)
        : await readDomainPayloadOrDefault(
            projectId,
            artifactId,
            'palette',
            () => createDefaultPalettePayload(),
            homeDir,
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

        const locks = await readExtendedArtifactLocks(projectId, artifactId, homeDir);
        assertPaletteItemsUnlocked(locks.items, [
          rampId,
          `ramp:${rampId}`,
          ...steps.map((s) => `${rampId}.${s}`),
          ...steps.map((s) => `${rampId}-${s}`),
          ...steps.map((s) => `${rampId}:${s}`),
        ]);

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
          assertPaletteItemsUnlocked(locks.items, [
            'semantic',
            'accent',
            'light:accent',
            'dark:accent',
            'semantic.light.accent',
            'semantic.dark.accent',
          ]);
          payload.semantic = deriveSemanticThemesFromRamps(payload.ramps);
        }
        payload.revision += 1;

        const summary = buildPaletteArtifactSummary(payload);
        await saveDomainPayloadAndMeta(
          projectId,
          artifactId,
          'palette',
          payload,
          summary,
          manifestCtx,
          homeDir,
        );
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
        const base = merge ? payload : createDefaultPalettePayload();
        const parsed = parsePaletteTokensInput(body.source, base);

        const locks = await readExtendedArtifactLocks(projectId, artifactId, homeDir);
        if (locks.items && locks.items.length > 0) {
          const touchedKeys: string[] = [];
          for (const key of SEMANTIC_TOKEN_KEYS) {
            if (parsed.semantic.light[key] !== payload.semantic.light[key]) {
              touchedKeys.push(key, `light:${key}`, `semantic.light.${key}`);
            }
            if (parsed.semantic.dark[key] !== payload.semantic.dark[key]) {
              touchedKeys.push(key, `dark:${key}`, `semantic.dark.${key}`);
            }
          }
          for (const r of parsed.ramps) {
            const oldR = payload.ramps.find((x) => x.id === r.id);
            if (!oldR || JSON.stringify(oldR.swatches) !== JSON.stringify(r.swatches)) {
              touchedKeys.push(r.id, `ramp:${r.id}`);
              for (const sw of r.swatches) {
                const oldHex = oldR?.swatches.find((o) => o.step === sw.step)?.hex;
                if (!oldR || oldHex !== sw.hex) {
                  touchedKeys.push(
                    `${r.id}.${sw.step}`,
                    `${r.id}-${sw.step}`,
                    `${r.id}:${sw.step}`,
                  );
                }
              }
            }
          }
          assertPaletteItemsUnlocked(locks.items, touchedKeys);
        }

        payload.ramps = parsed.ramps;
        payload.semantic = parsed.semantic;
        if (Object.keys(parsed.customTokens).length > 0) {
          payload.customTokens = parsed.customTokens;
        }
        payload.revision += 1;

        const summary = buildPaletteArtifactSummary(payload);
        await saveDomainPayloadAndMeta(
          projectId,
          artifactId,
          'palette',
          payload,
          summary,
          manifestCtx,
          homeDir,
        );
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
