import { randomUUID, createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import { getProjectDir } from '@antielement/shared';
import {
  builtinIcon,
  builtinOutlineWeight,
  compileIconGrid,
  gridPrompt,
  iconName,
  median,
  notices,
  renderTemplate,
  type IconStyle,
} from '@antielement/icon-forge';
import {
  getArtifact,
  getProjectManifest,
  isProjectDesignSystemLocked,
  StoreError,
  upsertArtifact,
  withProjectLock,
  writeFileAtomic,
} from './store.js';
import { iconSlots, inlineIcon } from './iconBindings.js';
import { iconPreview, type IconPreviewRow } from './iconPreview.js';

interface Cell {
  name: string;
  source?: string;
  brief?: string;
  reference?: boolean;
  versionId?: string;
}
interface Job {
  style: IconStyle;
  cells: Cell[];
  prompt: string;
  revision: number;
  referenceWeight: number;
}
interface Version {
  name: string;
  versionId: string;
  jobId: string;
  style: IconStyle;
  createdAt: string;
  digest: string;
  weight?: number;
  addedWidth?: number;
}
interface Catalog {
  revision: number;
  icons: Record<string, { current: string | null; previous?: string | null; history: string[] }>;
}
type Body = Record<string, unknown>;
const idPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex');

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new StoreError(400, message);
}

function validateName(name: unknown): asserts name is string {
  check(
    typeof name === 'string' && iconName.test(name),
    'Use lucide:name, heroicons:name or custom:name.',
  );
}

function validateId(id: unknown): asserts id is string {
  check(typeof id === 'string' && idPattern.test(id), 'Invalid icon job or version ID.');
}

async function read<T>(file: string): Promise<T> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      throw new StoreError(404, 'Icon job or version not found in this project.');
    throw error;
  }
}

async function catalog(dir: string): Promise<Catalog> {
  try {
    return await read<Catalog>(path.join(dir, 'manifest.json'));
  } catch (error) {
    if (error instanceof StoreError && error.statusCode === 404) return { revision: 0, icons: {} };
    throw error;
  }
}

function checkRevision(state: Catalog, expected: unknown) {
  if (expected !== state.revision) {
    throw new StoreError(
      409,
      'Icon library changed. List icons and review the latest versions first.',
      'VERSION_CONFLICT',
    );
  }
}

async function loadVersion(dir: string, name: string, id: string) {
  validateId(id);
  const base = path.join(dir, 'versions', id);
  const meta = await read<Version>(base + '.json');
  check(
    meta.name === name && meta.versionId === id,
    'This icon version belongs to a different icon.',
  );
  const png = meta.style === 'clay';
  const filePath = base + (png ? '.png' : '.svg');
  const bytes = await fs.readFile(filePath);
  if (digest(bytes) !== meta.digest)
    throw new StoreError(409, 'Icon version has been modified on disk.');
  const content = png
    ? 'data:image/png;base64,' + bytes.toString('base64')
    : bytes.toString('utf8');
  return { meta, filePath, content };
}

async function drawing(dir: string, cell: Cell) {
  if (cell.versionId) return (await loadVersion(dir, cell.name, cell.versionId)).content;
  return builtinIcon(cell.source ?? cell.name);
}

async function prepare(dir: string, state: Catalog, body: Body) {
  const style = body.style as IconStyle;
  check(['outline', 'solid', 'chunky', 'duotone', 'clay'].includes(style), 'Invalid icon style.');
  const inputs = body.cells;
  check(
    Array.isArray(inputs) && inputs.length && inputs.length <= (style === 'clay' ? 9 : 16),
    'Invalid number of icon cells.',
  );
  check(
    body.brief === undefined || (typeof body.brief === 'string' && body.brief.length <= 2000),
    'Invalid style brief.',
  );
  const cells: Cell[] = [];
  const drawings: (string | undefined)[] = [];
  const weights: number[] = [];
  const builtinWeights: number[] = [];
  for (const item of inputs) {
    check(item && typeof item === 'object', 'Invalid icon cell.');
    const { name, source, brief, reference, versionId } = item as Cell;
    validateName(name);
    if (source !== undefined) validateName(source);
    if (versionId !== undefined) validateId(versionId);
    check(!source || !versionId, 'Specify one reference per cell.');
    check(reference === undefined || typeof reference === 'boolean', 'Invalid reference flag.');
    check(
      brief === undefined || (typeof brief === 'string' && brief.length <= 400),
      'Invalid cell brief.',
    );
    const id = versionId ?? (source ? undefined : (state.icons[name]?.current ?? undefined));
    const cell = { name, source, brief, reference, versionId: id };
    const version = id ? await loadVersion(dir, name, id) : undefined;
    const original = version?.content ?? builtinIcon(source ?? name);
    check(
      original || (!reference && !source && name.startsWith('custom:') && brief?.trim()),
      `Unknown skeleton for ${name}. Use a supported source or describe a custom: concept.`,
    );
    if (version && reference) {
      const { meta } = version;
      if (meta.style === style && meta.weight) weights.push(meta.weight);
    } else if (reference && original && style === 'outline') {
      const width = builtinOutlineWeight(original);
      if (width) builtinWeights.push(width);
    }
    cells.push(cell);
    drawings.push(original);
  }
  check(
    cells.some((c) => !c.reference),
    'At least one editable cell is required.',
  );
  const jobId = randomUUID();
  const folder = path.join(dir, 'jobs', jobId);
  const gridPath = path.join(folder, 'grid.png');
  const referenceWeight = median(weights.length ? weights : builtinWeights);
  const prompt = gridPrompt(style, cells, (body.brief as string | undefined) ?? '', referenceWeight);
  const job: Job = {
    style,
    cells,
    prompt,
    revision: state.revision,
    referenceWeight,
  };
  await writeFileAtomic(gridPath, await renderTemplate(style, drawings));
  await writeFileAtomic(path.join(folder, 'job.json'), JSON.stringify(job, null, 2));
  return {
    jobId,
    gridPath,
    prompt,
    revision: state.revision,
    referenceWeight: job.referenceWeight,
  };
}

async function compile(dir: string, body: Body) {
  const { jobId, imageBase64 } = body;
  validateId(jobId);
  check(
    typeof imageBase64 === 'string' &&
      imageBase64.length > 0 &&
      imageBase64.length <= 24 * 1024 * 1024,
    'Expected PNG or JPEG grid.',
  );
  const folder = path.join(dir, 'jobs', jobId);
  const job = await read<Job>(path.join(folder, 'job.json'));
  const bytes = Buffer.from(imageBase64, 'base64');
  let result;
  try {
    result = compileIconGrid(bytes, job.style, job.cells, job.referenceWeight);
  } catch (error) {
    throw new StoreError(
      400,
      error instanceof Error ? error.message : 'Could not compile this grid.',
    );
  }
  const batch = path.join(folder, randomUUID());
  const rows: IconPreviewRow[] = [];
  const versions = [];
  for (const icon of result.icons) {
    const cell = job.cells[icon.index]!;
    const { name } = cell;
    rows.push({
      name,
      previous: await drawing(dir, cell),
      content: icon.content,
      adjusted: icon.adjusted?.content,
    });
    for (const variant of [
      { content: icon.content, addedWidth: 0 },
      ...(icon.adjusted ? [icon.adjusted] : []),
    ]) {
      const versionId = randomUUID();
      const base = path.join(dir, 'versions', versionId);
      const png = job.style === 'clay';
      const filePath = base + (png ? '.png' : '.svg');
      const data = png
        ? Buffer.from(variant.content.split(',')[1]!, 'base64')
        : Buffer.from(variant.content);
      const meta: Version = {
        name,
        versionId,
        jobId,
        style: job.style,
        createdAt: new Date().toISOString(),
        digest: digest(data),
        ...(icon.weight ? { weight: icon.weight + variant.addedWidth } : {}),
        ...(variant.addedWidth ? { addedWidth: variant.addedWidth } : {}),
      };
      await writeFileAtomic(filePath, data);
      await writeFileAtomic(base + '.json', JSON.stringify(meta));
      versions.push({ ...meta, option: rows.length, cell: icon.index + 1, filePath });
    }
  }
  const previewPath = path.join(batch, 'preview.html');
  const previewPng = path.join(batch, 'preview.png');
  const preview = await iconPreview(rows);
  await writeFileAtomic(previewPath, preview.html);
  await writeFileAtomic(previewPng, preview.png);
  const output = {
    jobId,
    revision: job.revision,
    previewPath,
    previewPng,
    versions,
    warnings: result.warnings,
    driftPx: result.driftPx,
    referenceWeight: job.referenceWeight,
  };
  await writeFileAtomic(path.join(batch, 'candidates.json'), JSON.stringify(output, null, 2));
  return output;
}

async function select(dir: string, state: Catalog, body: Body) {
  checkRevision(state, body.expectedRevision);
  const changes = body.changes;
  check(Array.isArray(changes) && changes.length && changes.length <= 100, 'Select 1–100 icons.');
  const selected = new Set<string>();
  for (const change of changes) {
    check(change && typeof change === 'object', 'Invalid change.');
    const { name, versionId } = change;
    validateName(name);
    check(!selected.has(name), 'Select only one version per icon.');
    selected.add(name);
    if (versionId === null)
      check(builtinIcon(name), 'This icon has no built-in fallback. Select a previous version.');
    else await loadVersion(dir, name, versionId);
    const entry = (state.icons[name] ??= { current: null, history: [] });
    if (versionId && !entry.history.includes(versionId)) entry.history.push(versionId);
    if (entry.current !== versionId) entry.previous = entry.current;
    entry.current = versionId;
  }
  state.revision++;
  await writeFileAtomic(path.join(dir, 'manifest.json'), JSON.stringify(state, null, 2));
  return { revision: state.revision, changed: [...selected] };
}

export async function resolveIcons(
  projectId: string,
  html: string,
  homeDir?: string,
  sync?: { names: string[]; expectedRevision: number },
) {
  const slots = iconSlots(html);
  if (!sync && !slots.some((s) => s.empty)) return html;
  const dir = path.join(getProjectDir(projectId, homeDir), 'icons');
  const state = await catalog(dir);
  if (sync) {
    checkRevision(state, sync.expectedRevision);
    for (const name of sync.names) {
      validateName(name);
      check(
        slots.some((s) => s.name === name),
        `No icon slot for ${name} in this artifact.`,
      );
    }
  }
  const replacements = new Map<string, string>();
  const parts: string[] = [];
  let offset = 0;
  for (const slot of slots) {
    if (sync ? !sync.names.includes(slot.name) : !slot.empty) continue;
    check(slot.empty || slot.managed, `Refusing to overwrite unmanaged content in ${slot.name}.`);
    if (!replacements.has(slot.name)) {
      const content = await drawing(dir, {
        name: slot.name,
        versionId: state.icons[slot.name]?.current ?? undefined,
      });
      check(content, `No approved or built-in icon found for ${slot.name}.`);
      replacements.set(slot.name, inlineIcon(content));
    }
    parts.push(html.slice(offset, slot.start), replacements.get(slot.name)!);
    offset = slot.end;
  }
  parts.push(html.slice(offset));
  return parts.join('');
}

async function exportIcons(dir: string, state: Catalog, body: Body) {
  checkRevision(state, body.expectedRevision);
  const names = body.names ?? Object.keys(state.icons).filter((name) => state.icons[name]?.current);
  check(
    Array.isArray(names) && names.length && names.length <= 500,
    'Select 1–500 approved icons.',
  );
  const files: Record<string, Uint8Array> = {};
  const index: Record<string, string> = {};
  for (const name of new Set(names)) {
    validateName(name);
    const id = state.icons[name]?.current;
    check(id, `No approved version for ${name}.`);
    const { content, meta } = await loadVersion(dir, name, id);
    const png = meta.style === 'clay';
    const file = name.replace(':', '-') + (png ? '.png' : '.svg');
    files[file] = png ? Buffer.from(content.split(',')[1]!, 'base64') : strToU8(content);
    index[name] = file;
  }
  files['icons.json'] = strToU8(JSON.stringify(index, null, 2));
  for (const [name, text] of Object.entries(notices)) files['licenses/' + name] = strToU8(text);
  const zipPath = path.join(dir, 'exports', randomUUID() + '.zip');
  await writeFileAtomic(zipPath, Buffer.from(zipSync(files)));
  return { zipPath, revision: state.revision, files: index };
}

export async function iconOperation(
  projectId: string,
  operation: string,
  body: Body,
  homeDir?: string,
) {
  return withProjectLock(projectId, homeDir, async () => {
    await getProjectManifest(projectId, homeDir);
    const dir = path.join(getProjectDir(projectId, homeDir), 'icons');
    const state = await catalog(dir);
    switch (operation) {
      case 'prepare':
        return prepare(dir, state, body);
      case 'compile':
        return compile(dir, body);
      case 'select':
        return select(dir, state, body);
      case 'export':
        return exportIcons(dir, state, body);
      case 'list': {
        const icons = [];
        for (const [name, entry] of Object.entries(state.icons)) {
          const current = entry.current ? await loadVersion(dir, name, entry.current) : undefined;
          icons.push({
            name,
            ...entry,
            filePath: current?.filePath,
            weight: current?.meta.weight,
            style: current?.meta.style,
          });
        }
        if (body.artifactId === undefined) return { revision: state.revision, icons };
        check(typeof body.artifactId === 'string', 'Invalid artifact ID.');
        const detail = await getArtifact(projectId, body.artifactId, homeDir);
        const slots = iconSlots(detail.html).map(({ name, managed, empty }) => ({
          name,
          managed,
          empty,
        }));
        return { revision: state.revision, icons, slots, updatedAt: detail.meta.updatedAt };
      }
      default:
        throw new StoreError(404, 'Unknown icon operation.');
    }
  });
}

export async function applyArtifactIcons(projectId: string, body: Body, homeDir?: string) {
  const { artifactId, names, expectedRevision, expectedUpdatedAt } = body;
  check(
    typeof artifactId === 'string' &&
      typeof expectedUpdatedAt === 'string' &&
      expectedUpdatedAt.trim(),
    'Specify the current artifact and updatedAt.',
  );
  check(
    Array.isArray(names) &&
      names.length > 0 &&
      names.length <= 100 &&
      typeof expectedRevision === 'number',
    'Specify name(s) and revision.',
  );
  const { html } = await getArtifact(projectId, artifactId, homeDir);
  return upsertArtifact(
    projectId,
    artifactId,
    { html, expectedUpdatedAt, preserveStyleOverrides: true },
    homeDir,
    async (source, existing) => {
      check(existing, 'Artifact no longer exists.');
      if (
        existing.kind === 'design-system' &&
        isProjectDesignSystemLocked(await getProjectManifest(projectId, homeDir))
      ) {
        throw new StoreError(423, 'Design System is locked.');
      }
      return resolveIcons(projectId, source, homeDir, { names, expectedRevision });
    },
  );
}
