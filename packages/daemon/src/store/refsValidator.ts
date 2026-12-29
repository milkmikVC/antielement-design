import {
  ARTIFACT_KIND_TIER, ALLOWED_REF_LIMITS, directArtifactRefs,
  isArtifactKind, isHtmlArtifactKind, isTypedArtifactKind,
  type ArtifactKind,
  type ArtifactMeta,
  type ArtifactRef,
  type HtmlArtifactKind,
  type ProjectManifest,
  type TypedArtifactKind,
} from '@antielement/shared';
import {
  StoreError,
  assertArtifactNotArchived,
  assertSafeIdOrThrow,
  isDesignSystemArtifactLocked,
  readManifestOrThrow,
  withProjectLock,
  writeManifest,
} from './shared.js';

export {
  ALL_ARTIFACT_KINDS, HTML_ARTIFACT_KINDS, TYPED_ARTIFACT_KINDS,
  isArtifactKind, isHtmlArtifactKind, isTypedArtifactKind,
} from '@antielement/shared';

export function assertHtmlArtifactKind(
  kind: ArtifactKind | undefined,
  artifactId: string,
  operation = 'HTML canvas write',
): HtmlArtifactKind {
  const effectiveKind = kind ?? 'design';
  if (!isHtmlArtifactKind(effectiveKind)) {
    throw new StoreError(
      400,
      `Artifact "${artifactId}" has kind "${effectiveKind}" and does not support ${operation}.`,
      'UNSUPPORTED_ARTIFACT_KIND',
    );
  }
  return effectiveKind;
}

export function assertTypedArtifactKind(
  kind: unknown,
  artifactId: string,
  operation = 'typed payload write',
): TypedArtifactKind {
  if (!isTypedArtifactKind(kind)) {
    throw new StoreError(
      400,
      `Artifact "${artifactId}" has kind "${String(kind ?? 'design')}" which does not support ${operation} (expected icon, font, palette, or logo).`,
      'UNSUPPORTED_ARTIFACT_KIND',
    );
  }
  return kind;
}

/**
 * Validates outbound `refs` for `sourceMeta` against strict O(1) Tier rules, target existence,
 * non-archived target status, and per-artifact `alias` uniqueness.
 * Throws `StoreError(400, ..., 'INVALID_ARTIFACT_REFERENCE')` on any violation.
 */
export function validateArtifactRefs(
  manifest: ProjectManifest,
  sourceMeta: Pick<ArtifactMeta, 'id' | 'kind'>,
  rawRefs: unknown,
): ArtifactRef[] {
  if (!Array.isArray(rawRefs)) {
    throw new StoreError(
      400,
      'Artifact refs must be an array.',
      'INVALID_ARTIFACT_REFERENCE',
    );
  }

  const sourceKind: ArtifactKind = sourceMeta.kind ?? 'design';
  if (!isArtifactKind(sourceKind)) {
    throw new StoreError(
      400,
      `Invalid source artifact kind "${String(sourceKind)}".`,
      'INVALID_ARTIFACT_REFERENCE',
    );
  }

  const sourceTier = ARTIFACT_KIND_TIER[sourceKind];
  const allowedLimits = ALLOWED_REF_LIMITS[sourceKind];
  const counts: Record<ArtifactKind, number> = {
    palette: 0,
    font: 0,
    icon: 0,
    logo: 0,
    'design-system': 0,
    design: 0,
    motion: 0,
  };
  const seenAliases = new Set<string>();
  const seenTargetIds = new Set<string>();
  const normalized: ArtifactRef[] = [];

  for (const rawItem of rawRefs) {
    if (!rawItem || typeof rawItem !== 'object') {
      throw new StoreError(
        400,
        'Each artifact reference must be an object with artifactId, kind, and alias.',
        'INVALID_ARTIFACT_REFERENCE',
      );
    }

    const item = rawItem as Record<string, unknown>;
    const targetId = typeof item.artifactId === 'string' ? item.artifactId.trim() : '';
    const alias = typeof item.alias === 'string' ? item.alias.trim() : '';
    const declaredKind = item.kind;

    if (!targetId) {
      throw new StoreError(
        400,
        'Artifact reference is missing a non-empty artifactId.',
        'INVALID_ARTIFACT_REFERENCE',
      );
    }
    if (targetId === sourceMeta.id) {
      throw new StoreError(
        400,
        `Artifact "${sourceMeta.id}" cannot reference itself.`,
        'INVALID_ARTIFACT_REFERENCE',
      );
    }
    if (!alias) {
      throw new StoreError(
        400,
        `Artifact reference to "${targetId}" requires a non-empty alias.`,
        'INVALID_ARTIFACT_REFERENCE',
      );
    }
    if (seenAliases.has(alias)) {
      throw new StoreError(
        400,
        `Duplicate reference alias "${alias}" on artifact "${sourceMeta.id}". Aliases must be unique per artifact.`,
        'INVALID_ARTIFACT_REFERENCE',
      );
    }
    if (seenTargetIds.has(targetId)) {
      throw new StoreError(
        400,
        `Duplicate reference to target artifact "${targetId}" on "${sourceMeta.id}".`,
        'INVALID_ARTIFACT_REFERENCE',
      );
    }

    const target = manifest.artifacts.find((a) => a.id === targetId);
    if (!target) {
      throw new StoreError(
        400,
        `Referenced artifact "${targetId}" does not exist in project "${manifest.id}".`,
        'INVALID_ARTIFACT_REFERENCE',
      );
    }
    if (target.archived) {
      throw new StoreError(
        400,
        `Referenced artifact "${targetId}" is archived and cannot be linked.`,
        'INVALID_ARTIFACT_REFERENCE',
      );
    }

    const actualTargetKind: ArtifactKind = target.kind ?? 'design';
    if (!isArtifactKind(declaredKind) || declaredKind !== actualTargetKind) {
      throw new StoreError(
        400,
        `Reference to "${targetId}" declared kind "${String(declaredKind)}", but target artifact has kind "${actualTargetKind}".`,
        'INVALID_ARTIFACT_REFERENCE',
      );
    }

    const targetTier = ARTIFACT_KIND_TIER[actualTargetKind];
    if (!(sourceTier > targetTier)) {
      throw new StoreError(
        400,
        `Tier violation: "${sourceKind}" (tier ${sourceTier}) cannot reference "${actualTargetKind}" (tier ${targetTier}).`,
        'INVALID_ARTIFACT_REFERENCE',
      );
    }

    const maxAllowed = allowedLimits[actualTargetKind] ?? 0;
    if (maxAllowed <= 0) {
      throw new StoreError(
        400,
        `Artifact kind "${sourceKind}" is not allowed to reference "${actualTargetKind}" artifacts.`,
        'INVALID_ARTIFACT_REFERENCE',
      );
    }

    const nextCount = counts[actualTargetKind] + 1;
    if (nextCount > maxAllowed) {
      throw new StoreError(
        400,
        `Artifact kind "${sourceKind}" can reference at most ${maxAllowed} "${actualTargetKind}" artifact(s).`,
        'INVALID_ARTIFACT_REFERENCE',
      );
    }

    let lastSyncedRevision: number | undefined;
    if (item.lastSyncedRevision !== undefined) {
      if (
        typeof item.lastSyncedRevision !== 'number' ||
        !Number.isFinite(item.lastSyncedRevision) ||
        item.lastSyncedRevision < 0
      ) {
        throw new StoreError(
          400,
          `Invalid lastSyncedRevision on reference "${alias}" -> "${targetId}".`,
          'INVALID_ARTIFACT_REFERENCE',
        );
      }
      lastSyncedRevision = item.lastSyncedRevision;
    }

    counts[actualTargetKind] = nextCount;
    seenAliases.add(alias);
    seenTargetIds.add(targetId);
    normalized.push({
      artifactId: targetId,
      kind: actualTargetKind,
      alias,
      ...(lastSyncedRevision !== undefined ? { lastSyncedRevision } : {}),
    });
  }

  return normalized;
}

/**
 * Synchronizes legacy `designSystemId` input on `design` artifacts with `meta.refs`
 * so legacy callers and Protocol v5 `refs[]` never diverge.
 */
export function applyDesignSystemIdInputToMeta(
  manifest: ProjectManifest,
  meta: ArtifactMeta,
  designSystemIdInput: string | null | undefined,
): void {
  if (designSystemIdInput === undefined) {
    return;
  }
  const kind = meta.kind ?? 'design';
  const trimmed =
    designSystemIdInput === null ? '' : designSystemIdInput.trim();
  const otherRefs = (meta.refs ?? []).filter((r) => r.kind !== 'design-system');

  if (trimmed && kind !== 'design') {
    throw new StoreError(400, 'Only design canvases can link a design system.', 'INVALID_ARTIFACT_REFERENCE');
  }
  if (!trimmed) {
    delete meta.designSystemId;
    delete meta.inheritedSync;
    if (otherRefs.length > 0) {
      meta.refs = otherRefs;
    } else {
      delete meta.refs;
    }
    return;
  }

  meta.designSystemId = trimmed;
  const bound = meta.refs?.find(r => r.kind === 'design-system' && r.artifactId === trimmed);
  if (!bound) {
    meta.refs = otherRefs;
    delete meta.inheritedSync;
  }
  meta.refs = validateArtifactRefs(manifest, meta, directArtifactRefs(meta));
}

export interface ResolvedEffectiveRef extends ArtifactRef {
  source: 'direct' | 'design-system';
  viaDesignSystemId?: string;
}

export interface EffectiveArtifactRefsResolution {
  /** Effective references ordered strictly `Direct Ref > Transitive Design-System Ref`. */
  refs: ResolvedEffectiveRef[];
  directRefs: ResolvedEffectiveRef[];
  transitiveRefs: ResolvedEffectiveRef[];
  designSystemRef: ResolvedEffectiveRef | null;
  palette: ResolvedEffectiveRef | null;
  palettes: ResolvedEffectiveRef[];
  logo: ResolvedEffectiveRef | null;
  logos: ResolvedEffectiveRef[];
  fonts: ResolvedEffectiveRef[];
  icons: ResolvedEffectiveRef[];
  /** Default fallback layer when neither direct nor transitive DS refs cover an asset capability. */
  fallback: 'builtin';
}

/**
 * Resolves effective references for an artifact using `Direct Ref > Transitive Design-System Ref > Built-in` precedence.
 * - Direct refs always come first and shadow any transitive Design System ref with the same `alias` or `artifactId`.
 * - A direct `palette` ref overrides the transitive Design System `palette` ref for semantic token resolution.
 */
export function resolveEffectiveArtifactRefs(
  manifest: ProjectManifest,
  artifactMeta: ArtifactMeta,
): EffectiveArtifactRefsResolution {
  const byId = new Map<string, ArtifactMeta>(manifest.artifacts.map((a) => [a.id, a]));
  const rawDirect = directArtifactRefs(artifactMeta);
  const directRefs: ResolvedEffectiveRef[] = [];
  const directAliases = new Set<string>();
  const directTargetIds = new Set<string>();

  for (const ref of rawDirect) {
    const target = byId.get(ref.artifactId);
    if (!target || target.archived) {
      continue;
    }
    const actualKind = target.kind ?? 'design';
    const resolved: ResolvedEffectiveRef = {
      ...ref,
      kind: actualKind,
      source: 'direct',
    };
    directRefs.push(resolved);
    directAliases.add(resolved.alias);
    directTargetIds.add(resolved.artifactId);
  }

  const designSystemRef = directRefs.find((r) => r.kind === 'design-system') ?? null;
  const hasDirectPalette = directRefs.some((r) => r.kind === 'palette');
  const transitiveRefs: ResolvedEffectiveRef[] = [];

  if (designSystemRef) {
    const dsMeta = byId.get(designSystemRef.artifactId);
    if (dsMeta && !dsMeta.archived && Array.isArray(dsMeta.refs)) {
      for (const dsChildRef of dsMeta.refs) {
        const target = byId.get(dsChildRef.artifactId);
        if (!target || target.archived) {
          continue;
        }
        const childKind = target.kind ?? 'design';
        if (ARTIFACT_KIND_TIER[childKind] >= ARTIFACT_KIND_TIER['design-system']) {
          continue;
        }
        if (directTargetIds.has(dsChildRef.artifactId) || directAliases.has(dsChildRef.alias)) {
          continue;
        }
        if (childKind === 'palette' && hasDirectPalette) {
          continue;
        }
        // The system's HTML and each consumer have independent inline snapshots.
        const applied = artifactMeta.inheritedSync?.find(r =>
          r.artifactId === dsChildRef.artifactId && r.alias === dsChildRef.alias && r.kind === childKind);
        transitiveRefs.push({
          artifactId: dsChildRef.artifactId,
          alias: dsChildRef.alias,
          ...(applied ? { lastSyncedRevision: applied.lastSyncedRevision } : {}),
          kind: childKind,
          source: 'design-system',
          viaDesignSystemId: dsMeta.id,
        });
      }
    }
  }

  const refs = [...directRefs, ...transitiveRefs];
  const palettes = refs.filter((r) => r.kind === 'palette');
  const logos = refs.filter((r) => r.kind === 'logo');
  const fonts = refs.filter((r) => r.kind === 'font');
  const icons = refs.filter((r) => r.kind === 'icon');

  return {
    refs,
    directRefs,
    transitiveRefs,
    designSystemRef,
    palette: palettes[0] ?? null,
    palettes,
    logo: logos[0] ?? null,
    logos,
    fonts,
    icons,
    fallback: 'builtin',
  };
}

/** Called under the same project lock as the HTML write. Never advance the parent system. */
export function applySnapshotSync(
  manifest: ProjectManifest, meta: ArtifactMeta, updates: ArtifactRef[],
): void {
  if (!Array.isArray(updates)) throw new StoreError(400, 'syncedRefs must be an array.');
  const effective = resolveEffectiveArtifactRefs(manifest, meta);
  const inherited = new Map(effective.transitiveRefs
    .filter(r => r.lastSyncedRevision !== undefined)
    .map(r => [r.artifactId, r.lastSyncedRevision!]));
  for (const update of updates) {
    const match = effective.refs.find(r => r.artifactId === update?.artifactId &&
      r.alias === update.alias && r.kind === update.kind);
    if (!match || (match.kind !== 'icon' && match.kind !== 'logo')) {
      throw new StoreError(409, 'The linked assets changed during sync.', 'VERSION_CONFLICT');
    }
    const revision = update.lastSyncedRevision;
    if (revision === undefined || !Number.isSafeInteger(revision) || revision < 0) {
      throw new StoreError(400, 'Missing or invalid snapshot revision.');
    }
    if (match.source === 'direct') {
      meta.refs = meta.refs?.map(r => r.artifactId === match.artifactId
        ? { ...r, lastSyncedRevision: revision } : r);
    } else {
      inherited.set(match.artifactId, revision);
    }
  }
  meta.inheritedSync = effective.transitiveRefs
    .filter(r => inherited.has(r.artifactId))
    .map(({ artifactId, alias, kind }) => ({
      artifactId, alias, kind, lastSyncedRevision: inherited.get(artifactId)!,
    }));
  if (!meta.inheritedSync.length) delete meta.inheritedSync;
}

export async function updateArtifactRefs(
  projectId: string,
  artifactId: string,
  rawRefs: unknown,
  homeDir?: string,
): Promise<{
  meta: ArtifactMeta;
  refs: ArtifactRef[];
  effectiveRefs: EffectiveArtifactRefsResolution;
  manifest: ProjectManifest;
}> {
  assertSafeIdOrThrow(artifactId, 'artifactId');

  return withProjectLock(projectId, homeDir, async () => {
    const manifest = await readManifestOrThrow(projectId, homeDir);
    const index = manifest.artifacts.findIndex((a) => a.id === artifactId);
    if (index < 0) {
      throw new StoreError(404, `Artifact "${artifactId}" not found in project "${projectId}".`);
    }
    const existing = manifest.artifacts[index]!;
    assertArtifactNotArchived(existing, 'update references');
    if (isDesignSystemArtifactLocked(manifest, existing)) {
      throw new StoreError(
        423,
        `Artifact "${artifactId}" is locked. Unlock it before modifying references.`,
      );
    }

    const validatedRefs = validateArtifactRefs(manifest, existing, rawRefs);
    const now = new Date().toISOString();
    const updated: ArtifactMeta = {
      ...existing,
      updatedAt: now,
    };

    if (validatedRefs.length > 0) {
      updated.refs = validatedRefs;
    } else {
      delete updated.refs;
    }

    if ((updated.kind ?? 'design') === 'design') {
      const dsRef = validatedRefs.find((r) => r.kind === 'design-system');
      if (dsRef?.artifactId !== existing.designSystemId) delete updated.inheritedSync;
      if (dsRef) {
        updated.designSystemId = dsRef.artifactId;
      } else {
        delete updated.designSystemId;
      }
    }

    manifest.artifacts[index] = updated;
    manifest.updatedAt = now;
    await writeManifest(manifest, homeDir);

    const effectiveRefs = resolveEffectiveArtifactRefs(manifest, updated);
    return {
      meta: updated,
      refs: validatedRefs,
      effectiveRefs,
      manifest,
    };
  });
}
