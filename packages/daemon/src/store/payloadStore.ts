import { assertLockedItemsPreserved } from './itemLocks.js';
import fs from 'node:fs/promises';
import {
  getArtifactCommentsPath,
  getArtifactDir,
  getArtifactPayloadPath,
  type ArtifactMeta,
  type ProjectManifest,
  type TypedArtifactKind,
  type UpsertArtifactPayloadInput,
} from '@antielement/shared';
import {
  assertTypedArtifactKind,
  isTypedArtifactKind,
  validateArtifactRefs,
} from './refsValidator.js';
import {
  StoreError,
  assertArtifactWritable,
  assertArtifactIdAvailable,
  readArtifactLocks,
  assertSafeIdOrThrow,
  readManifestOrThrow,
  withProjectLock,
  writeArtifactComments,
  writeFileAtomic,
  writeManifest,
} from './shared.js';

export async function readTypedArtifactPayload(
  projectId: string,
  artifactId: string,
  kind: TypedArtifactKind,
  homeDir?: string,
): Promise<Record<string, unknown> | null> {
  const payloadPath = getArtifactPayloadPath(projectId, artifactId, kind, homeDir);
  try {
    const raw = await fs.readFile(payloadPath, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    throw error;
  }
}

export async function upsertArtifactPayload(
  projectId: string,
  artifactId: string,
  input: UpsertArtifactPayloadInput,
  homeDir?: string,
): Promise<{
  meta: ArtifactMeta;
  payload: Record<string, unknown>;
  manifest: ProjectManifest;
}> {
  assertSafeIdOrThrow(artifactId, 'artifactId');
  if (
    !input ||
    typeof input !== 'object' ||
    typeof input.payload !== 'object' ||
    input.payload === null ||
    Array.isArray(input.payload)
  ) {
    throw new StoreError(400, 'Typed artifact payload must be a JSON object.');
  }

  return withProjectLock(projectId, homeDir, async () => {
    const manifest = await readManifestOrThrow(projectId, homeDir);
    const existing = manifest.artifacts.find(a => a.id === artifactId);

    if (!existing) assertArtifactIdAvailable(manifest, artifactId);
    if (existing) assertArtifactWritable(manifest, existing, input.expectedUpdatedAt);

    let targetKind: TypedArtifactKind;
    if (existing) {
      targetKind = assertTypedArtifactKind(existing.kind, artifactId, 'PUT /payload');
      if (input.kind !== undefined && input.kind !== targetKind) {
        throw new StoreError(
          400,
          `Cannot change artifact "${artifactId}" kind from "${targetKind}" to "${String(input.kind)}".`,
          'UNSUPPORTED_ARTIFACT_KIND',
        );
      }
    } else {
      if (!isTypedArtifactKind(input.kind)) {
        throw new StoreError(
          400,
          'Creating a typed payload artifact requires kind to be one of: icon, font, palette, logo.',
          'UNSUPPORTED_ARTIFACT_KIND',
        );
      }
      targetKind = input.kind;
    }

    if (input.summary !== undefined && input.summary !== null) {
      if (
        typeof input.summary !== 'object' ||
        Array.isArray(input.summary) ||
        input.summary.kind !== targetKind
      ) {
        throw new StoreError(
          400,
          `Artifact summary kind "${String((input.summary as { kind?: unknown })?.kind)}" does not match artifact kind "${targetKind}".`,
        );
      }
    }

    const validatedRefs =
      input.refs !== undefined
        ? validateArtifactRefs(manifest, { id: artifactId, kind: targetKind }, input.refs)
        : existing?.refs;

    const now = new Date().toISOString();
    const nextPinned = input.pinned !== undefined ? input.pinned : existing?.pinned;
    const meta: ArtifactMeta = {
      ...(existing ?? {}),
      id: artifactId,
      title:
        input.title !== undefined
          ? input.title.trim() || existing?.title || artifactId
          : existing?.title || artifactId,
      kind: targetKind,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    if (nextPinned) {
      meta.pinned = true;
    } else {
      delete meta.pinned;
    }

    if (input.description !== undefined) {
      if (input.description.trim()) {
        meta.description = input.description.trim();
      } else {
        delete meta.description;
      }
    }

    if (validatedRefs && validatedRefs.length > 0) {
      meta.refs = validatedRefs;
    } else if (input.refs !== undefined) {
      delete meta.refs;
    }

    if (input.summary !== undefined) {
      if (input.summary === null) {
        delete meta.summary;
      } else {
        meta.summary = input.summary;
      }
    }

    await commitTypedPayload(manifest, meta, input.payload, homeDir);
    return {
      meta,
      payload: input.payload,
      manifest,
    };
  });
}

/** Single persistence boundary for PUT /payload and domain edits. Caller holds the project lock. */
export async function commitTypedPayload(
  manifest: ProjectManifest, meta: ArtifactMeta, payload: object, homeDir?: string,
  mode: 'replace' | 'verified-font-merge' = 'replace',
): Promise<void> {
  const projectId = manifest.id;
  const artifactId = meta.id;
  const existingIndex = manifest.artifacts.findIndex(a => a.id === artifactId);
  const targetKind = assertTypedArtifactKind(meta.kind, artifactId);
  const { items } = await readArtifactLocks(projectId, artifactId, homeDir);
  // Only the font compiler can preserve individual outlines inside a changed binary.
  if (items?.length && !(targetKind === 'font' && mode === 'verified-font-merge')) {
    const previous = await readTypedArtifactPayload(projectId, artifactId, targetKind, homeDir);
    assertLockedItemsPreserved(targetKind, previous ?? {}, payload as Record<string, unknown>, items);
  }

  const artifactDir = getArtifactDir(projectId, artifactId, homeDir);
  await fs.mkdir(artifactDir, { recursive: true });
  await writeFileAtomic(
    getArtifactPayloadPath(projectId, artifactId, targetKind, homeDir),
    JSON.stringify(payload, null, 2) + '\n',
  );

  const commentsPath = getArtifactCommentsPath(projectId, artifactId, homeDir);
  try {
    await fs.access(commentsPath);
  } catch {
    await writeArtifactComments(projectId, artifactId, [], homeDir);
  }

  if (existingIndex >= 0) {
    manifest.artifacts[existingIndex] = meta;
  } else {
    manifest.artifacts.push(meta);
  }
  manifest.updatedAt = meta.updatedAt;
  await writeManifest(manifest, homeDir);
}
