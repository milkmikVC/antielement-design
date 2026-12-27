import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { getArtifactDir } from '@antielement/shared';
import { StoreError, withProjectLock, writeFileAtomic } from '../store.js';
import {
  loadOrInitDomainArtifactMeta,
  readDomainPayloadOrDefault,
  readExtendedArtifactLocks,
  sanitizeAndValidateSvg,
  saveDomainPayloadAndMeta,
} from './artifactStorage.js';
import { syncManagedSlotsInCanvasHtml } from './canvasSlotSync.js';
import {
  LOGO_COLORWAYS,
  LOGO_LOCKUPS,
  type ExtendedArtifactLocks,
  type LogoArtifactPayload,
  type LogoCandidateVersion,
  type LogoColorway,
  type LogoLockup,
  type LogoVersionMeta,
} from './contractTypes.js';
import {
  buildLogoArtifactSummary,
  exportLogoBrandKitZip,
  loadLogoVersion,
  LOGO_UUID_RE,
  saveLogoVersion,
} from './logoBrandKit.js';
import {
  buildLogoGenerationPrompt,
  compileLogoSheet,
  deriveLogoColorwaySvg,
  renderLogoSheetTemplate,
} from './logoEngine.js';

export { buildLogoArtifactSummary };

type Body = Record<string, unknown>;

interface LogoJobSpec {
  jobId: string;
  lockup: LogoLockup;
  colorway: LogoColorway;
  mode: 'single' | '2x2';
  brandName?: string;
  brief?: string;
  palette?: string[];
  prompt: string;
  revision: number;
}

function check(ok: unknown, message: string, status: 400 | 404 | 409 | 423 = 400): asserts ok {
  if (!ok) throw new StoreError(status, message);
}

function parseLockup(raw: unknown, fallback?: LogoLockup): LogoLockup {
  const val = (typeof raw === 'string' ? raw.trim().toLowerCase() : '') || fallback || '';
  if ((LOGO_LOCKUPS as readonly string[]).includes(val)) return val as LogoLockup;
  throw new StoreError(
    400,
    `Invalid logo lockup "${String(raw)}". Expected one of: ${LOGO_LOCKUPS.join(', ')}.`,
  );
}

function parseColorway(raw: unknown, fallback: LogoColorway = 'full'): LogoColorway {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const val = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if ((LOGO_COLORWAYS as readonly string[]).includes(val)) return val as LogoColorway;
  throw new StoreError(
    400,
    `Invalid logo colorway "${String(raw)}". Expected one of: ${LOGO_COLORWAYS.join(', ')}.`,
  );
}

function createDefaultLogoPayload(brandName?: string): LogoArtifactPayload {
  return {
    schemaVersion: 1,
    ...(brandName ? { brandName } : {}),
    revision: 0,
    clearspaceRatio: 0.25,
    variants: {},
    candidates: [],
  };
}

function assertExpectedLogoRevision(payload: LogoArtifactPayload, expected: unknown): void {
  if (expected !== undefined && expected !== payload.revision) {
    throw new StoreError(
      409,
      `Logo artifact revision mismatch (expected ${String(expected)}, current ${payload.revision}).`,
      'VERSION_CONFLICT',
    );
  }
}

function isLogoVariantLocked(
  lockup: LogoLockup,
  colorway: LogoColorway,
  lockedItems?: string[],
): boolean {
  if (!lockedItems || lockedItems.length === 0) return false;
  const set = new Set(lockedItems.map((s) => s.trim().toLowerCase()));
  return set.has(lockup) || set.has(`${lockup}:${colorway}`) || set.has(`${lockup}/${colorway}`);
}

function inlineLogoSvg(svg: string, lockup: LogoLockup, colorway: LogoColorway): string {
  const attrs = `data-ae-generated="logo" data-ae-logo-lockup="${lockup}" data-ae-logo-colorway="${colorway}" aria-hidden="true" style="height:100%;width:auto;display:block"`;
  return svg.replace(/^<svg\b/i, `<svg ${attrs}`);
}

function extractViewBox(svg: string): string {
  return /\bviewBox="([^"]+)"/i.exec(svg)?.[1] ?? '0 0 512 512';
}

function normalizeLogoPayloadVariants(payload: LogoArtifactPayload): LogoArtifactPayload {
  const raw = payload as unknown as Record<string, unknown>;
  const variants: LogoArtifactPayload['variants'] =
    payload.variants && typeof payload.variants === 'object' && !Array.isArray(payload.variants)
      ? { ...payload.variants }
      : {};

  const rawLockups = raw.lockups;
  if (rawLockups && typeof rawLockups === 'object' && !Array.isArray(rawLockups)) {
    for (const [lKey, lVal] of Object.entries(rawLockups as Record<string, unknown>)) {
      if (!(LOGO_LOCKUPS as readonly string[]).includes(lKey.toLowerCase())) continue;
      const lockup = lKey.toLowerCase() as LogoLockup;
      const row = (variants[lockup] = { ...(variants[lockup] ?? {}) });
      if (typeof lVal === 'string' && lVal.trim() && !row.full?.svg) {
        const clean = sanitizeAndValidateSvg(lVal, `Logo (${lockup}/full)`);
        row.full = { current: `${lockup}:full-inline`, history: [], svg: clean };
      } else if (lVal && typeof lVal === 'object' && !Array.isArray(lVal)) {
        for (const [cKey, cVal] of Object.entries(lVal as Record<string, unknown>)) {
          if (!(LOGO_COLORWAYS as readonly string[]).includes(cKey.toLowerCase())) continue;
          const cw = cKey.toLowerCase() as LogoColorway;
          if (row[cw]?.svg) continue;
          const svgRaw =
            typeof cVal === 'string'
              ? cVal
              : cVal && typeof cVal === 'object' && typeof (cVal as { svg?: unknown }).svg === 'string'
                ? (cVal as { svg: string }).svg
                : '';
          if (svgRaw.trim()) {
            const clean = sanitizeAndValidateSvg(svgRaw, `Logo (${lockup}/${cw})`);
            const verId =
              cVal && typeof cVal === 'object' && typeof (cVal as { versionId?: unknown }).versionId === 'string'
                ? (cVal as { versionId: string }).versionId
                : `${lockup}:${cw}-inline`;
            row[cw] = { current: verId, history: [verId], svg: clean };
          }
        }
      }
    }
  }
  payload.variants = variants;
  if (!Array.isArray(payload.candidates)) {
    payload.candidates = [];
  }
  return payload;
}

export async function handleLogoArtifactOp(
  projectId: string,
  artifactId: string,
  op: string,
  body: Body = {},
  homeDir?: string,
) {
  const resolvedOp = (op || (typeof body.op === 'string' ? body.op : '')).trim();

  return withProjectLock(projectId, homeDir, async () => {
    const isReadOrSyncOnly =
      resolvedOp === 'export-brand-kit' ||
      resolvedOp === 'export' ||
      resolvedOp === 'sync-canvas' ||
      resolvedOp === 'get';
    const manifestCtx = await loadOrInitDomainArtifactMeta(projectId, artifactId, 'logo', {
      homeDir,
      requireUnlocked: !isReadOrSyncOnly,
      createIfMissing: !isReadOrSyncOnly,
    });
    const artifactDir = getArtifactDir(projectId, artifactId, homeDir);
    const payload = normalizeLogoPayloadVariants(
      await readDomainPayloadOrDefault(
        projectId,
        artifactId,
        'logo',
        () => createDefaultLogoPayload(manifestCtx.meta.title),
        homeDir,
      ),
    );

    switch (resolvedOp) {
      case 'prepare': {
        const lockup = parseLockup(body.lockup, 'mark');
        const colorway = parseColorway(body.colorway, 'full');
        const mode: 'single' | '2x2' = body.mode === '2x2' ? '2x2' : 'single';
        const brandName =
          (typeof body.brandName === 'string' ? body.brandName.trim() : '') || payload.brandName;
        const brief = typeof body.brief === 'string' ? body.brief.slice(0, 2000) : undefined;
        const palette = Array.isArray(body.palette)
          ? body.palette.filter((c): c is string => typeof c === 'string').slice(0, 4)
          : undefined;

        const jobId = randomUUID();
        const jobDir = path.join(artifactDir, 'jobs', jobId);
        const templatePath = path.join(jobDir, 'template.png');
        const templatePng = await renderLogoSheetTemplate({ mode, lockup });
        const prompt = buildLogoGenerationPrompt({ brandName, lockup, mode, brief, palette });
        const job: LogoJobSpec = {
          jobId,
          lockup,
          colorway,
          mode,
          ...(brandName ? { brandName } : {}),
          ...(brief ? { brief } : {}),
          ...(palette ? { palette } : {}),
          prompt,
          revision: payload.revision,
        };

        await Promise.all([
          writeFileAtomic(templatePath, templatePng),
          writeFileAtomic(path.join(jobDir, 'job.json'), JSON.stringify(job, null, 2) + '\n'),
        ]);

        return {
          jobId,
          lockup,
          colorway,
          mode,
          templatePath,
          templateBase64: templatePng.toString('base64'),
          prompt,
          revision: payload.revision,
        };
      }

      case 'compile': {
        let job: LogoJobSpec | null = null;
        if (typeof body.jobId === 'string' && body.jobId.trim()) {
          check(LOGO_UUID_RE.test(body.jobId.trim()), 'Invalid logo jobId.');
          try {
            job = JSON.parse(
              await fs.readFile(
                path.join(artifactDir, 'jobs', body.jobId.trim(), 'job.json'),
                'utf8',
              ),
            ) as LogoJobSpec;
          } catch (err) {
            if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
              throw new StoreError(404, `Logo forge job "${body.jobId}" not found.`);
            }
            throw err;
          }
        }

        const lockup = parseLockup(body.lockup, job?.lockup ?? 'mark');
        const colorway = parseColorway(body.colorway, job?.colorway ?? 'full');
        const mode: 'single' | '2x2' =
          body.mode === '2x2'
            ? '2x2'
            : body.mode === 'single'
              ? 'single'
              : (job?.mode ?? 'single');

        let imageBytes: Buffer;
        if (typeof body.imageBase64 === 'string' && body.imageBase64.trim()) {
          const cleanB64 = body.imageBase64.replace(/^data:[^;]+;base64,/, '').trim();
          imageBytes = Buffer.from(cleanB64, 'base64');
        } else if (typeof body.imagePath === 'string' && body.imagePath.trim()) {
          imageBytes = await fs.readFile(path.resolve(body.imagePath.trim()));
        } else {
          throw new StoreError(400, 'Provide imageBase64 or imagePath to compile logo.');
        }

        const maxColors =
          typeof body.maxColors === 'number' && Number.isFinite(body.maxColors)
            ? Math.max(1, Math.min(4, Math.round(body.maxColors)))
            : 4;
        const targetPalette = Array.isArray(body.palette)
          ? body.palette.filter((c): c is string => typeof c === 'string')
          : job?.palette;

        const compiled = compileLogoSheet(imageBytes, {
          mode,
          lockup,
          maxColors,
          targetPalette,
        });

        const now = new Date().toISOString();
        const savedCandidates: LogoCandidateVersion[] = [];
        for (const item of compiled.candidates) {
          const versionId = randomUUID();
          const finalSvg =
            colorway === 'full' ? item.svg : deriveLogoColorwaySvg(item.svg, colorway);
          const meta = await saveLogoVersion(
            artifactDir,
            {
              versionId,
              ...(job ? { jobId: job.jobId } : {}),
              lockup,
              colorway,
              palette: item.palette,
              viewBox: item.viewBox,
              optionIndex: item.optionIndex,
              createdAt: now,
              source: 'forge',
            },
            finalSvg,
          );
          savedCandidates.push({ ...meta, svg: finalSvg });
        }

        payload.candidates = [
          ...payload.candidates.filter((c) => !(c.lockup === lockup && c.colorway === colorway)),
          ...savedCandidates,
        ];

        const summary = buildLogoArtifactSummary(payload);
        await saveDomainPayloadAndMeta(
          projectId,
          artifactId,
          'logo',
          payload,
          summary,
          manifestCtx,
          homeDir,
        );

        return {
          ...(job ? { jobId: job.jobId } : {}),
          lockup,
          colorway,
          candidates: savedCandidates,
          warnings: compiled.warnings,
          revision: payload.revision,
          summary,
        };
      }

      case 'select': {
        if (body.expectedRevision !== undefined) {
          assertExpectedLogoRevision(payload, body.expectedRevision);
        }
        const rawSelections = Array.isArray(body.selections)
          ? body.selections
          : body.versionId
            ? [{ lockup: body.lockup, colorway: body.colorway, versionId: body.versionId }]
            : [];
        check(
          rawSelections.length > 0 && rawSelections.length <= 15,
          'Provide 1–15 logo selections.',
        );

        const locks = await readExtendedArtifactLocks(projectId, artifactId, homeDir);
        const now = new Date().toISOString();
        const selectedKeys: string[] = [];

        const validated: Array<{
          lockup: LogoLockup;
          colorway: LogoColorway;
          versionId: string;
          svg: string;
          meta: LogoVersionMeta;
        }> = [];

        for (const raw of rawSelections) {
          check(raw && typeof raw === 'object', 'Invalid selection entry.');
          const entry = raw as Record<string, unknown>;
          const loaded = await loadLogoVersion(artifactDir, String(entry.versionId ?? ''));
          const lockup = parseLockup(entry.lockup, loaded.meta.lockup);
          const colorway = parseColorway(entry.colorway, loaded.meta.colorway);
          if (isLogoVariantLocked(lockup, colorway, locks.items)) {
            throw new StoreError(
              423,
              `Logo variant "${lockup}:${colorway}" is locked and cannot be modified.`,
              'ITEM_LOCKED',
            );
          }
          validated.push({
            lockup,
            colorway,
            versionId: loaded.meta.versionId,
            svg: loaded.svg,
            meta: loaded.meta,
          });
        }

        for (const item of validated) {
          const row = (payload.variants[item.lockup] ??= {});
          const cell = (row[item.colorway] ??= { current: null, history: [] });
          if (cell.current !== item.versionId) cell.previous = cell.current;
          cell.current = item.versionId;
          if (!cell.history.includes(item.versionId)) cell.history.push(item.versionId);
          cell.svg = item.svg;
          cell.palette = item.meta.palette;
          cell.viewBox = item.meta.viewBox;
          cell.updatedAt = now;
          selectedKeys.push(`${item.lockup}:${item.colorway}`);

          if (body.autoDeriveMono === true && item.colorway === 'full') {
            for (const monoCw of ['mono-dark', 'mono-light'] as const) {
              if (isLogoVariantLocked(item.lockup, monoCw, locks.items)) continue;
              const derivedSvg = deriveLogoColorwaySvg(item.svg, monoCw);
              const derivedId = randomUUID();
              const derivedMeta = await saveLogoVersion(
                artifactDir,
                {
                  versionId: derivedId,
                  lockup: item.lockup,
                  colorway: monoCw,
                  palette: [monoCw === 'mono-light' ? '#ffffff' : '#111827'],
                  viewBox: item.meta.viewBox,
                  createdAt: now,
                  source: 'derived',
                },
                derivedSvg,
              );
              const monoCell = (row[monoCw] ??= { current: null, history: [] });
              monoCell.previous = monoCell.current;
              monoCell.current = derivedId;
              monoCell.history.push(derivedId);
              monoCell.svg = derivedSvg;
              monoCell.palette = derivedMeta.palette;
              monoCell.viewBox = derivedMeta.viewBox;
              monoCell.updatedAt = now;
            }
          }
        }

        if (typeof body.clearspaceRatio === 'number' && Number.isFinite(body.clearspaceRatio)) {
          payload.clearspaceRatio = Math.max(0.05, Math.min(1, body.clearspaceRatio));
        }

        const resolvedPairs = new Set(validated.map((v) => `${v.lockup}:${v.colorway}`));
        payload.candidates = payload.candidates.filter(
          (c) => !resolvedPairs.has(`${c.lockup}:${c.colorway}`),
        );
        payload.revision += 1;

        const summary = buildLogoArtifactSummary(payload);
        await saveDomainPayloadAndMeta(
          projectId,
          artifactId,
          'logo',
          payload,
          summary,
          manifestCtx,
          homeDir,
        );
        return { revision: payload.revision, selected: selectedKeys, summary, payload };
      }

      case 'import-svg': {
        if (body.expectedRevision !== undefined) {
          assertExpectedLogoRevision(payload, body.expectedRevision);
        }
        const lockup = parseLockup(body.lockup, 'mark');
        const colorway = parseColorway(body.colorway, 'full');
        const svg = sanitizeAndValidateSvg(body.svg, `Logo (${lockup}/${colorway})`);

        const locks = await readExtendedArtifactLocks(projectId, artifactId, homeDir);
        if (isLogoVariantLocked(lockup, colorway, locks.items)) {
          throw new StoreError(
            423,
            `Logo variant "${lockup}:${colorway}" is locked and cannot be overwritten.`,
            'ITEM_LOCKED',
          );
        }

        const now = new Date().toISOString();
        const versionId = randomUUID();
        const viewBox = extractViewBox(svg);
        await saveLogoVersion(
          artifactDir,
          { versionId, lockup, colorway, palette: [], viewBox, createdAt: now, source: 'import' },
          svg,
        );

        const row = (payload.variants[lockup] ??= {});
        const cell = (row[colorway] ??= { current: null, history: [] });
        cell.previous = cell.current;
        cell.current = versionId;
        cell.history.push(versionId);
        cell.svg = svg;
        cell.viewBox = viewBox;
        cell.updatedAt = now;

        if (typeof body.clearspaceRatio === 'number' && Number.isFinite(body.clearspaceRatio)) {
          payload.clearspaceRatio = Math.max(0.05, Math.min(1, body.clearspaceRatio));
        }
        payload.revision += 1;

        const summary = buildLogoArtifactSummary(payload);
        await saveDomainPayloadAndMeta(
          projectId,
          artifactId,
          'logo',
          payload,
          summary,
          manifestCtx,
          homeDir,
        );
        return { revision: payload.revision, versionId, lockup, colorway, summary, payload };
      }

      case 'sync-canvas': {
        check(typeof body.targetHtml === 'string', 'targetHtml (string) is required.');
        const alias = typeof body.alias === 'string' ? body.alias.trim().replace(/^@/, '') : '';
        check(alias.length > 0, 'alias is required for logo sync-canvas.');
        if (body.expectedRevision !== undefined) {
          assertExpectedLogoRevision(payload, body.expectedRevision);
        }

        const filterLockups = Array.isArray(body.lockups)
          ? new Set(body.lockups.map((l) => parseLockup(l)))
          : null;

        const { html, updatedCount } = syncManagedSlotsInCanvasHtml({
          targetHtml: body.targetHtml,
          attrName: 'data-ae-logo',
          generatedTagValue: 'logo',
          allowedTags: new Set(['span', 'div', 'i']),
          locks: body.locks as ExtendedArtifactLocks | undefined,
          resolveSlot: (attrVal, el) => {
            let spec: string;
            let explicitAlias = false;
            if (attrVal.startsWith('@')) {
              const slashIdx = attrVal.indexOf('/');
              if (slashIdx <= 1) return null;
              if (attrVal.slice(1, slashIdx).trim() !== alias) return null;
              spec = attrVal.slice(slashIdx + 1).trim();
              explicitAlias = true;
            } else {
              const slotAlias = el.attrs['data-ae-logo-alias']?.trim().replace(/^@/, '');
              if (slotAlias && slotAlias !== alias) return null;
              spec = attrVal.trim();
            }

            const [rawLockup, rawCw] = spec.split(':');
            if (!(LOGO_LOCKUPS as readonly string[]).includes((rawLockup ?? '').toLowerCase())) {
              if (explicitAlias) {
                throw new StoreError(400, `Invalid logo lockup "${spec}" in data-ae-logo.`);
              }
              return null;
            }
            const lockup = (rawLockup ?? '').toLowerCase() as LogoLockup;
            if (filterLockups && !filterLockups.has(lockup)) return null;
            const colorway = parseColorway(rawCw ?? el.attrs['data-ae-colorway'], 'full');

            const cellSvg =
              payload.variants[lockup]?.[colorway]?.svg ??
              (payload.variants[lockup]?.full?.svg
                ? deriveLogoColorwaySvg(payload.variants[lockup]!.full!.svg!, colorway)
                : undefined);

            if (!cellSvg) {
              if (explicitAlias || filterLockups) {
                throw new StoreError(
                  400,
                  `No approved "${lockup}" (${colorway}) variant in logo artifact @${alias}.`,
                );
              }
              return null;
            }
            return inlineLogoSvg(cellSvg, lockup, colorway);
          },
        });

        return { html, updatedCount, syncedRevision: payload.revision };
      }

      case 'export-brand-kit':
      case 'export':
        return exportLogoBrandKitZip(artifactId, artifactDir, payload, manifestCtx.meta.title);

      case 'get':
        return { payload, summary: buildLogoArtifactSummary(payload) };

      default:
        throw new StoreError(404, `Unknown logo artifact operation "${resolvedOp}".`);
    }
  });
}
