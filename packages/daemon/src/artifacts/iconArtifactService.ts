import { isIconLocked } from '@antielement/shared';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { getArtifactDir } from '@antielement/shared';
import {
  builtinIcon,
  builtinOutlineWeight,
  compileIconGrid,
  gridPrompt,
  median,
  renderTemplate,
  type IconStyle,
} from '@antielement/icon-forge';
import { iconPreview, type IconPreviewRow } from '../iconPreview.js';
import { StoreError, withProjectLock, writeFileAtomic } from '../store.js';
import {
  loadOrInitDomainArtifactMeta,
  readDomainPayloadOrDefault,
  readExtendedArtifactLocks,
  sanitizeAndValidateSvg,
  saveDomainPayloadAndMeta,
  sha256Hex,
} from './artifactStorage.js';
import { syncManagedSlotsInCanvasHtml } from './canvasSlotSync.js';
import type {
  ExtendedArtifactLocks,
  IconCandidateRecord,
  IconVersionMeta,
} from './contractTypes.js';
import {
  assertExpectedIconRevision,
  buildIconArtifactSummary,
  createDefaultIconPayload,
  exportIconArtifactZip,
  iconCheck,
  ICON_UUID_RE,
  importLegacyProjectIconsToArtifact,
  loadIconVersion,
  matchCanvasIconSlot,
  normalizeIconKey,
  readIconJsonFile,
  resolveIconCellDrawing,
  validateIconUuid,
  VALID_ICON_STYLES,
  type IconJobCell,
  type IconJobSpec,
} from './iconArtifactHelpers.js';

export { buildIconArtifactSummary, importLegacyProjectIconsToArtifact, normalizeIconKey };

type Body = Record<string, unknown>;

export async function handleIconArtifactOp(
  projectId: string,
  artifactId: string,
  op: string,
  body: Body = {},
  homeDir?: string,
) {
  const resolvedOp = (op || (typeof body.op === 'string' ? body.op : '')).trim();
  if (resolvedOp === 'import-legacy') {
    return importLegacyProjectIconsToArtifact(projectId, artifactId, homeDir);
  }

  return withProjectLock(projectId, homeDir, async () => {
    const isReadOrSyncOnly =
      resolvedOp === 'history' || resolvedOp === 'export' || resolvedOp === 'sync-canvas' || resolvedOp === 'list';
    const manifestCtx = await loadOrInitDomainArtifactMeta(projectId, artifactId, 'icon', {
      homeDir,
      defaultTitle: typeof body.title === 'string' ? body.title : undefined,
      requireUnlocked: !isReadOrSyncOnly,
      createIfMissing: !isReadOrSyncOnly,
    });
    const artifactDir = getArtifactDir(projectId, artifactId, homeDir);
    const payload = await readDomainPayloadOrDefault(
      projectId,
      artifactId,
      'icon',
      createDefaultIconPayload,
      homeDir,
    );

    switch (resolvedOp) {
      case 'prepare': {
        const style = ((body.style as IconStyle | undefined) ?? payload.style ?? 'outline') as IconStyle;
        iconCheck(VALID_ICON_STYLES.has(style), 'Invalid icon style.');
        const inputs = body.cells;
        iconCheck(
          Array.isArray(inputs) && inputs.length > 0 && inputs.length <= (style === 'clay' ? 9 : 16),
          `Provide 1–${style === 'clay' ? 9 : 16} icon cells.`,
        );
        iconCheck(
          body.brief === undefined || (typeof body.brief === 'string' && body.brief.length <= 2000),
          'Invalid style brief.',
        );

        const cells: IconJobCell[] = [];
        const drawings: (string | undefined)[] = [];
        const weights: number[] = [];
        const builtinWeights: number[] = [];

        for (const item of inputs) {
          iconCheck(item && typeof item === 'object', 'Invalid icon cell.');
          const rawCell = item as Record<string, unknown>;
          const name = normalizeIconKey(rawCell.name);
          const source = rawCell.source !== undefined ? normalizeIconKey(rawCell.source) : undefined;
          const versionId = rawCell.versionId !== undefined ? String(rawCell.versionId) : undefined;
          if (versionId !== undefined) validateIconUuid(versionId, 'cell versionId');
          iconCheck(!source || !versionId, 'Specify at most one of source or versionId per cell.');
          const reference = rawCell.reference as boolean | undefined;
          iconCheck(
            reference === undefined || typeof reference === 'boolean',
            'Invalid reference flag.',
          );
          const brief = rawCell.brief as string | undefined;
          iconCheck(
            brief === undefined || (typeof brief === 'string' && brief.length <= 400),
            'Invalid cell brief.',
          );

          const effectiveVersionId =
            versionId ?? (source ? undefined : (payload.icons[name]?.current ?? undefined));
          const loaded = effectiveVersionId
            ? await loadIconVersion(artifactDir, name, effectiveVersionId)
            : undefined;
          const original = loaded?.content ?? builtinIcon(source ?? name);
          iconCheck(
            original || (!reference && !source && name.startsWith('custom:') && brief?.trim()),
            `Unknown skeleton for "${name}". Use a built-in lucide:/heroicons: source or provide a brief for custom:name.`,
          );

          if (loaded && reference && loaded.meta.style === style && loaded.meta.weight) {
            weights.push(loaded.meta.weight);
          } else if (reference && original && style === 'outline') {
            const w = builtinOutlineWeight(original);
            if (w) builtinWeights.push(w);
          }

          cells.push({ name, source, brief, reference, versionId: effectiveVersionId });
          drawings.push(original);
        }

        iconCheck(cells.some((c) => !c.reference), 'At least one editable cell is required.');

        const jobId = randomUUID();
        const jobFolder = path.join(artifactDir, 'jobs', jobId);
        const gridPath = path.join(jobFolder, 'grid.png');
        const referenceWeight = median(weights.length > 0 ? weights : builtinWeights);
        const prompt = gridPrompt(
          style,
          cells,
          (body.brief as string | undefined) ?? '',
          referenceWeight,
        );
        const job: IconJobSpec = {
          style,
          cells,
          prompt,
          revision: payload.revision,
          referenceWeight,
        };
        const pngBuffer = await renderTemplate(style, drawings);
        await writeFileAtomic(gridPath, pngBuffer);
        await writeFileAtomic(path.join(jobFolder, 'job.json'), JSON.stringify(job, null, 2) + '\n');

        if (manifestCtx.isNew || (Object.keys(payload.icons).length === 0 && payload.style !== style)) {
          payload.style = style;
          const summary = buildIconArtifactSummary(payload);
          await saveDomainPayloadAndMeta(manifestCtx, payload, summary, homeDir);
        }

        return {
          jobId,
          gridPath,
          gridBase64: pngBuffer.toString('base64'),
          prompt,
          style,
          revision: payload.revision,
          referenceWeight,
        };
      }

      case 'compile': {
        const { jobId } = body;
        validateIconUuid(jobId, 'icon jobId');
        let bytes: Buffer;
        if (typeof body.imageBase64 === 'string' && body.imageBase64.trim()) {
          const cleanB64 = body.imageBase64.replace(/^data:[^;]+;base64,/, '').trim();
          iconCheck(cleanB64.length <= 24 * 1024 * 1024, 'Grid image exceeds size limit.');
          bytes = Buffer.from(cleanB64, 'base64');
        } else if (typeof body.imagePath === 'string' && body.imagePath.trim()) {
          bytes = await fs.readFile(path.resolve(body.imagePath.trim()));
        } else {
          throw new StoreError(400, 'Expected imageBase64 or imagePath for icon grid compilation.');
        }

        const jobFolder = path.join(artifactDir, 'jobs', jobId);
        const job = await readIconJsonFile<IconJobSpec>(
          path.join(jobFolder, 'job.json'),
          `Icon forge job "${jobId}" not found in artifact "${artifactId}".`,
        );

        let compiled;
        try {
          compiled = compileIconGrid(bytes, job.style, job.cells, job.referenceWeight);
        } catch (err) {
          throw new StoreError(
            400,
            err instanceof Error ? err.message : 'Could not compile icon grid.',
          );
        }

        const batchDir = path.join(jobFolder, randomUUID());
        const rows: IconPreviewRow[] = [];
        const newCandidates: IconCandidateRecord[] = [];
        const compiledNames = new Set<string>();

        for (const icon of compiled.icons) {
          const cell = job.cells[icon.index]!;
          const { name } = cell;
          compiledNames.add(name);
          rows.push({
            name,
            previous: await resolveIconCellDrawing(artifactDir, cell),
            content: icon.content,
            adjusted: icon.adjusted?.content,
          });

          for (const variant of [
            { content: icon.content, addedWidth: 0 },
            ...(icon.adjusted ? [icon.adjusted] : []),
          ]) {
            const versionId = randomUUID();
            const base = path.join(artifactDir, 'versions', versionId);
            const isPng = job.style === 'clay';
            const filePath = `${base}${isPng ? '.png' : '.svg'}`;
            const rawData = isPng
              ? Buffer.from(variant.content.split(',')[1]!, 'base64')
              : Buffer.from(variant.content, 'utf8');
            const meta: IconVersionMeta = {
              name,
              versionId,
              jobId,
              style: job.style,
              createdAt: new Date().toISOString(),
              digest: sha256Hex(rawData),
              source: 'forge',
              ...(icon.weight
                ? { weight: Number((icon.weight + variant.addedWidth).toFixed(3)) }
                : {}),
              ...(variant.addedWidth ? { addedWidth: variant.addedWidth } : {}),
            };
            await writeFileAtomic(filePath, rawData);
            await writeFileAtomic(`${base}.json`, JSON.stringify(meta, null, 2) + '\n');
            newCandidates.push({
              ...meta,
              content: variant.content,
              option: rows.length,
              cell: icon.index + 1,
            });
          }
        }

        const previewPath = path.join(batchDir, 'preview.html');
        const previewPng = path.join(batchDir, 'preview.png');
        const preview = await iconPreview(rows);
        await writeFileAtomic(previewPath, preview.html);
        await writeFileAtomic(previewPng, preview.png);

        payload.candidates = [
          ...payload.candidates.filter((c) => !compiledNames.has(c.name)),
          ...newCandidates,
        ];
        payload.style = job.style;

        const summary = buildIconArtifactSummary(payload);
        await saveDomainPayloadAndMeta(manifestCtx, payload, summary, homeDir);

        const output = {
          jobId,
          revision: payload.revision,
          previewPath,
          previewPng,
          versions: newCandidates,
          pendingCandidates: payload.candidates.length,
          warnings: compiled.warnings,
          driftPx: compiled.driftPx,
          referenceWeight: job.referenceWeight,
          summary,
        };
        await writeFileAtomic(
          path.join(batchDir, 'candidates.json'),
          JSON.stringify(output, null, 2) + '\n',
        );
        return output;
      }

      case 'select': {
        iconCheck(
          typeof body.expectedRevision === 'number',
          'expectedRevision (number) is required for icon selection.',
        );
        assertExpectedIconRevision(payload, body.expectedRevision);
        const changes = body.changes;
        iconCheck(
          Array.isArray(changes) && changes.length > 0 && changes.length <= 100,
          'Select 1–100 icons.',
        );

        const locks = await readExtendedArtifactLocks(projectId, artifactId, homeDir);
        const normalizedChanges: Array<{ name: string; versionId: string | null }> = [];
        const seen = new Set<string>();

        for (const item of changes) {
          iconCheck(item && typeof item === 'object', 'Invalid icon selection entry.');
          const raw = item as { name?: unknown; versionId?: unknown };
          const name = normalizeIconKey(raw.name);
          iconCheck(!seen.has(name), `Duplicate selection entry for "${name}".`);
          seen.add(name);
          if (isIconLocked(name, locks.items)) {
            throw new StoreError(
              423,
              `Icon "${name}" is locked in this artifact and cannot be modified.`,
              'ITEM_LOCKED',
            );
          }
          const versionId = raw.versionId === null ? null : String(raw.versionId ?? '');
          if (versionId !== null) validateIconUuid(versionId, 'versionId');
          normalizedChanges.push({ name, versionId });
        }

        const loadedByChange = new Map<
          string,
          { content: string; style: IconStyle; weight?: number } | null
        >();
        for (const { name, versionId } of normalizedChanges) {
          if (versionId === null) {
            iconCheck(
              builtinIcon(name),
              `Icon "${name}" has no built-in fallback. Choose a valid versionId.`,
            );
            loadedByChange.set(name, null);
          } else {
            const loaded = await loadIconVersion(artifactDir, name, versionId);
            loadedByChange.set(name, {
              content: loaded.content,
              style: loaded.meta.style,
              weight: loaded.meta.weight,
            });
          }
        }

        const now = new Date().toISOString();
        for (const { name, versionId } of normalizedChanges) {
          const entry = (payload.icons[name] ??= { current: null, history: [] });
          if (versionId && !entry.history.includes(versionId)) entry.history.push(versionId);
          if (entry.current !== versionId) entry.previous = entry.current;
          entry.current = versionId;
          const loaded = loadedByChange.get(name);
          if (loaded) {
            entry.svg = loaded.content;
            entry.style = loaded.style;
            if (loaded.weight !== undefined) entry.weight = loaded.weight;
            payload.style = loaded.style;
          } else {
            delete entry.svg;
            delete entry.weight;
          }
          entry.updatedAt = now;
        }

        payload.candidates = payload.candidates.filter((c) => !seen.has(c.name));
        payload.revision += 1;

        const summary = buildIconArtifactSummary(payload);
        await saveDomainPayloadAndMeta(manifestCtx, payload, summary, homeDir);
        return { revision: payload.revision, changed: [...seen], summary, payload };
      }

      case 'import-svgs': {
        if (body.expectedRevision !== undefined) {
          assertExpectedIconRevision(payload, body.expectedRevision);
        }
        const rawIcons = body.icons;
        iconCheck(
          Array.isArray(rawIcons) && rawIcons.length > 0 && rawIcons.length <= 200,
          'Provide 1–200 SVGs in icons[].',
        );
        const style: IconStyle =
          typeof body.style === 'string' && VALID_ICON_STYLES.has(body.style as IconStyle)
            ? (body.style as IconStyle)
            : payload.style || 'outline';

        const locks = await readExtendedArtifactLocks(projectId, artifactId, homeDir);
        const prepared: Array<{ name: string; svg: string }> = [];
        const seen = new Set<string>();

        for (const item of rawIcons) {
          iconCheck(item && typeof item === 'object', 'Invalid icon import item.');
          const raw = item as { name?: unknown; svg?: unknown };
          const name = normalizeIconKey(raw.name);
          iconCheck(!seen.has(name), `Duplicate icon "${name}" in import batch.`);
          seen.add(name);
          if (isIconLocked(name, locks.items)) {
            throw new StoreError(
              423,
              `Icon "${name}" is locked in this artifact and cannot be overwritten.`,
              'ITEM_LOCKED',
            );
          }
          prepared.push({ name, svg: sanitizeAndValidateSvg(raw.svg, `Icon "${name}"`) });
        }

        const now = new Date().toISOString();
        const imported: string[] = [];
        for (const { name, svg } of prepared) {
          const versionId = randomUUID();
          const base = path.join(artifactDir, 'versions', versionId);
          const svgBytes = Buffer.from(svg, 'utf8');
          const meta: IconVersionMeta = {
            name,
            versionId,
            style,
            createdAt: now,
            digest: sha256Hex(svgBytes),
            source: 'import',
          };
          await writeFileAtomic(`${base}.svg`, svgBytes);
          await writeFileAtomic(`${base}.json`, JSON.stringify(meta, null, 2) + '\n');

          const entry = (payload.icons[name] ??= { current: null, history: [] });
          if (entry.current !== versionId) entry.previous = entry.current;
          entry.current = versionId;
          entry.history.push(versionId);
          entry.svg = svg;
          entry.style = style;
          entry.updatedAt = now;
          imported.push(name);
        }

        payload.candidates = payload.candidates.filter((c) => !seen.has(c.name));
        payload.revision += 1;

        const summary = buildIconArtifactSummary(payload);
        await saveDomainPayloadAndMeta(manifestCtx, payload, summary, homeDir);
        return { revision: payload.revision, imported, summary, payload };
      }

      case 'sync-canvas': {
        iconCheck(typeof body.targetHtml === 'string', 'targetHtml (string) is required.');
        const alias = typeof body.alias === 'string' ? body.alias.trim().replace(/^@/, '') : '';
        iconCheck(alias.length > 0, 'alias is required for sync-canvas.');
        if (body.expectedRevision !== undefined) {
          assertExpectedIconRevision(payload, body.expectedRevision);
        }

        let filterSet: Set<string> | null = null;
        if (body.names !== undefined) {
          iconCheck(
            Array.isArray(body.names) && body.names.length > 0,
            'names must be a non-empty array when provided.',
          );
          filterSet = new Set(body.names.map((n) => normalizeIconKey(n)));
        }

        const matchedNames = new Set<string>();
        const { html, updatedCount } = syncManagedSlotsInCanvasHtml({
          targetHtml: body.targetHtml,
          attrName: 'data-ae-icon',
          generatedTagValue: 'icon',
          allowedTags: new Set(['span', 'i']),
          locks: body.locks as ExtendedArtifactLocks | undefined,
          resolveSlot: (attrVal, el) => {
            const explicitSlotAlias = el.attrs['data-ae-icon-alias']?.trim().replace(/^@/, '');
            const rendered = matchCanvasIconSlot(
              attrVal,
              alias,
              payload,
              filterSet,
              explicitSlotAlias,
            );
            if (rendered !== null && filterSet) {
              const rawTarget = attrVal.startsWith('@')
                ? attrVal.slice(attrVal.indexOf('/') + 1)
                : attrVal;
              matchedNames.add(normalizeIconKey(rawTarget));
            }
            return rendered;
          },
        });

        if (filterSet) {
          for (const reqName of filterSet) {
            if (!matchedNames.has(reqName)) {
              throw new StoreError(
                400,
                `No matching icon slot found for "${reqName}" (alias @${alias}).`,
              );
            }
          }
        }

        return { html, updatedCount, syncedRevision: payload.revision };
      }

      case 'export':
        return exportIconArtifactZip(artifactId, artifactDir, payload, body);

      case 'history': {
        const name = normalizeIconKey(body.name);
        const entry = payload.icons[name];
        if (!entry) throw new StoreError(404, 'No such icon: ' + name);
        const versions = [];
        for (const id of new Set(entry.history)) {
          if (!ICON_UUID_RE.test(id)) continue;
          const { meta, content } = await loadIconVersion(artifactDir, name, id);
          versions.push({ ...meta, content });
        }
        return { name, revision: payload.revision, versions };
      }

      case 'list':
        return {
          revision: payload.revision,
          style: payload.style,
          icons: payload.icons,
          candidates: payload.candidates,
          summary: buildIconArtifactSummary(payload),
        };

      default:
        throw new StoreError(404, `Unknown icon artifact operation "${resolvedOp}".`);
    }
  });
}
