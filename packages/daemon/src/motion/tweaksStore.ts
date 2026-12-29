import fs from 'node:fs/promises';
import {
  StoreError,
  applyUserTweakDismissIncompatible,
  applyUserTweakReset,
  applyUserTweakSet,
  areTweakValuesEqual,
  computeEffectiveTweaks,
  createTweakLayerState,
  evaluateTweakPatchConflict,
  extractEditModeDefaults,
  getArtifactTweaksPath,
  reconcileAgentTweakUpdate,
  replaceEditModeDefaults,
  toArtifactTweakState,
  type ArtifactTweakState,
  type PatchEditModeInput,
  type PatchEditModeResult,
  type TweakConflictErrorPayload,
  type TweakConflictItem,
  type TweakLayerState,
  type TweakPatchOp,
} from '@antielement/shared';
import { writeFileAtomic } from '../store/shared.js';

export class TweakConflictError extends StoreError {
  readonly conflicts: TweakConflictItem[];
  readonly tweakState: ArtifactTweakState;
  readonly updatedAt: string;
  readonly appliedKeys: string[];
  readonly partialHtml?: string;
  readonly payload: TweakConflictErrorPayload;

  constructor(payload: TweakConflictErrorPayload, partialHtml?: string) {
    super(409, payload.error, 'TWEAK_CONFLICT');
    this.name = 'TweakConflictError';
    this.conflicts = payload.conflicts;
    this.tweakState = payload.tweakState;
    this.updatedAt = payload.updatedAt;
    this.appliedKeys = payload.appliedKeys ? [...payload.appliedKeys] : [];
    if (partialHtml !== undefined) {
      this.partialHtml = partialHtml;
    }
    this.payload = payload;
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOwnDefined(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined;
}

export function safeExtractEditModeDefaults(html: string): Record<string, unknown> | null {
  try {
    return extractEditModeDefaults(html);
  } catch {
    return null;
  }
}

function parseStoredTweakLayerState(
  raw: unknown,
  fallbackUpdatedAt: string,
): TweakLayerState | null {
  if (!isPlainRecord(raw)) {
    return null;
  }
  if (!isPlainRecord(raw.designDefaults)) {
    return null;
  }
  const userOverrides = isPlainRecord(raw.userOverrides) ? raw.userOverrides : {};
  const incompatibleOverrides = isPlainRecord(raw.incompatibleOverrides)
    ? raw.incompatibleOverrides
    : undefined;
  const updatedAt =
    typeof raw.updatedAt === 'string' && raw.updatedAt.trim().length > 0
      ? raw.updatedAt.trim()
      : fallbackUpdatedAt;
  return createTweakLayerState(raw.designDefaults, userOverrides, updatedAt, incompatibleOverrides);
}

export async function readStoredTweakLayerState(
  projectId: string,
  artifactId: string,
  fallbackUpdatedAt: string,
  homeDir?: string,
): Promise<TweakLayerState | null> {
  const tweaksPath = getArtifactTweaksPath(projectId, artifactId, homeDir);
  try {
    const rawText = await fs.readFile(tweaksPath, 'utf8');
    return parseStoredTweakLayerState(JSON.parse(rawText), fallbackUpdatedAt);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    return null;
  }
}

export async function writeStoredTweakLayerState(
  projectId: string,
  artifactId: string,
  state: TweakLayerState,
  homeDir?: string,
): Promise<void> {
  const tweaksPath = getArtifactTweaksPath(projectId, artifactId, homeDir);
  await writeFileAtomic(tweaksPath, JSON.stringify(state, null, 2) + '\n');
}

export async function removeStoredTweakLayerState(
  projectId: string,
  artifactId: string,
  homeDir?: string,
): Promise<void> {
  const tweaksPath = getArtifactTweaksPath(projectId, artifactId, homeDir);
  await fs.rm(tweaksPath, { force: true }).catch(() => {});
}

/**
 * Reads `artifacts/<id>/tweaks.json` if present, or seamlessly migrates a legacy HTML artifact
 * whose `index.html` contains an `/*EDITMODE-BEGIN* /.../*EDITMODE-END* /` block into a 3-layer
 * `ArtifactTweakState` (`designDefaults = extractEditModeDefaults(html)`, `userOverrides = {}`).
 */
export async function readArtifactTweakState(
  projectId: string,
  artifactId: string,
  html: string,
  fallbackUpdatedAt: string,
  homeDir?: string,
): Promise<ArtifactTweakState | null> {
  const htmlDefaults = safeExtractEditModeDefaults(html);
  if (!htmlDefaults) {
    return null;
  }
  const stored = await readStoredTweakLayerState(projectId, artifactId, fallbackUpdatedAt, homeDir);
  if (stored) {
    return toArtifactTweakState(stored);
  }
  const migrated = createTweakLayerState(htmlDefaults, {}, fallbackUpdatedAt);
  return toArtifactTweakState(migrated);
}

function haveIdenticalKeyOrderAndValues(
  a: Record<string, unknown>,
  b: Record<string, unknown>,
): boolean {
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  return (
    aKeys.length === bKeys.length &&
    aKeys.every((key, idx) => key === bKeys[idx]) &&
    areTweakValuesEqual(a, b)
  );
}

/**
 * Reconciles 3-layer `tweaks.json` state during an Agent / Design-System HTML write (`upsertArtifact`,
 * `upsertDesignSystemPackage`, `patchDesignSystemToken`), ensuring `index.html` always holds
 * `effectiveValues` while `tweaks.json` holds `{ designDefaults, userOverrides }`.
 */
export async function reconcileArtifactTweaksOnHtmlWrite(options: {
  projectId: string;
  artifactId: string;
  prevHtml?: string;
  nextHtml: string;
  explicitDesignDefaults?: Record<string, unknown>;
  preserveEditModeTweaks?: boolean;
  now: string;
  homeDir?: string;
}): Promise<{
  html: string;
  tweakLayerState: TweakLayerState | null;
  tweakState: ArtifactTweakState | null;
  editModeDefaults: Record<string, unknown> | null;
}> {
  const incomingHtmlEditMode = safeExtractEditModeDefaults(options.nextHtml);
  if (!incomingHtmlEditMode) {
    return {
      html: options.nextHtml,
      tweakLayerState: null,
      tweakState: null,
      editModeDefaults: null,
    };
  }

  const prevState = await readStoredTweakLayerState(
    options.projectId,
    options.artifactId,
    options.now,
    options.homeDir,
  );
  const prevEffectiveInHtml = options.prevHtml
    ? safeExtractEditModeDefaults(options.prevHtml)
    : null;

  const reconciled = reconcileAgentTweakUpdate({
    prevState,
    prevEffectiveInHtml,
    incomingHtmlEditMode,
    explicitDesignDefaults: options.explicitDesignDefaults ?? null,
    preserveUserTweaks: options.preserveEditModeTweaks !== false,
    now: options.now,
  });

  if (!reconciled.state || !reconciled.effectiveValues) {
    return {
      html: options.nextHtml,
      tweakLayerState: null,
      tweakState: null,
      editModeDefaults: incomingHtmlEditMode,
    };
  }

  const nextHtml = haveIdenticalKeyOrderAndValues(
    incomingHtmlEditMode,
    reconciled.effectiveValues,
  )
    ? options.nextHtml
    : replaceEditModeDefaults(options.nextHtml, reconciled.effectiveValues).html;
  const tweakState = toArtifactTweakState(reconciled.state);
  return {
    html: nextHtml,
    tweakLayerState: reconciled.state,
    tweakState,
    editModeDefaults: tweakState.effectiveValues,
  };
}

/**
 * Ensures `tweaks.json` exists and `index.html` `EDITMODE` matches `effectiveValues` during
 * frame-only patches (`patchArtifactFrame`), migrating legacy artifacts cleanly.
 */
export async function syncArtifactTweaksOnFramePatch(options: {
  projectId: string;
  artifactId: string;
  html: string;
  now: string;
  homeDir?: string;
}): Promise<{
  html: string;
  tweakLayerState: TweakLayerState | null;
  tweakState: ArtifactTweakState | null;
  editModeDefaults: Record<string, unknown> | null;
}> {
  const htmlDefaults = safeExtractEditModeDefaults(options.html);
  if (!htmlDefaults) {
    return {
      html: options.html,
      tweakLayerState: null,
      tweakState: null,
      editModeDefaults: null,
    };
  }

  const existingState = await readStoredTweakLayerState(
    options.projectId,
    options.artifactId,
    options.now,
    options.homeDir,
  );
  const layerState = existingState ?? createTweakLayerState(htmlDefaults, {}, options.now);
  const effectiveValues = computeEffectiveTweaks(
    layerState.designDefaults,
    layerState.userOverrides,
  );
  const nextHtml = haveIdenticalKeyOrderAndValues(htmlDefaults, effectiveValues)
    ? options.html
    : replaceEditModeDefaults(options.html, effectiveValues).html;
  const tweakState = toArtifactTweakState(layerState);
  return {
    html: nextHtml,
    tweakLayerState: layerState,
    tweakState,
    editModeDefaults: tweakState.effectiveValues,
  };
}

const STRUCTURED_PATCH_KEYS = new Set([
  'op',
  'edits',
  'keys',
  'baseUpdatedAt',
  'baseDesignDefaults',
  'baseUserOverrides',
]);

export function normalizePatchEditModeInput(
  rawInput: PatchEditModeInput | Record<string, unknown>,
): PatchEditModeInput & { op: TweakPatchOp } {
  if (!isPlainRecord(rawInput)) {
    throw new StoreError(400, 'Edits payload must be a plain object.');
  }

  const rawRecord = rawInput as Record<string, unknown>;
  const hasExplicitPatchEnvelope =
    rawRecord.op === 'set' ||
    rawRecord.op === 'reset' ||
    rawRecord.op === 'reset-all' ||
    rawRecord.op === 'dismiss-incompatible' ||
    'edits' in rawRecord ||
    'baseUpdatedAt' in rawRecord ||
    'baseDesignDefaults' in rawRecord ||
    'baseUserOverrides' in rawRecord ||
    ('keys' in rawRecord &&
      Array.isArray(rawRecord.keys) &&
      Object.keys(rawRecord).every((k) => STRUCTURED_PATCH_KEYS.has(k)));

  if (!hasExplicitPatchEnvelope) {
    return { op: 'set', edits: rawRecord };
  }

  const rawOp = rawRecord.op;
  if (
    rawOp !== undefined &&
    rawOp !== 'set' &&
    rawOp !== 'reset' &&
    rawOp !== 'reset-all' &&
    rawOp !== 'dismiss-incompatible'
  ) {
    throw new StoreError(
      400,
      `Invalid editmode patch op "${String(rawOp)}": expected "set", "reset", or "dismiss-incompatible".`,
    );
  }
  const op: TweakPatchOp =
    rawOp === 'dismiss-incompatible'
      ? 'dismiss-incompatible'
      : rawOp === 'reset' || rawOp === 'reset-all'
        ? 'reset'
        : 'set';
  const normalizedKeys =
    rawOp === 'reset-all'
      ? undefined
      : Array.isArray(rawRecord.keys)
        ? (rawRecord.keys as string[])
        : undefined;

  if (op === 'set') {
    if (!isPlainRecord(rawRecord.edits)) {
      throw new StoreError(400, 'Edits payload must be a plain object when op is "set".');
    }
  } else if (rawRecord.keys !== undefined) {
    if (!Array.isArray(rawRecord.keys) || !rawRecord.keys.every((k) => typeof k === 'string')) {
      throw new StoreError(400, `"keys" must be an array of strings when op is "${op}".`);
    }
  }

  if (
    rawRecord.baseDesignDefaults !== undefined &&
    rawRecord.baseDesignDefaults !== null &&
    !isPlainRecord(rawRecord.baseDesignDefaults)
  ) {
    throw new StoreError(400, '"baseDesignDefaults" must be a plain object.');
  }
  if (
    rawRecord.baseUserOverrides !== undefined &&
    rawRecord.baseUserOverrides !== null &&
    !isPlainRecord(rawRecord.baseUserOverrides)
  ) {
    throw new StoreError(400, '"baseUserOverrides" must be a plain object.');
  }

  return {
    op,
    ...(isPlainRecord(rawRecord.edits) ? { edits: rawRecord.edits } : {}),
    ...(normalizedKeys ? { keys: normalizedKeys } : {}),
    ...(typeof rawRecord.baseUpdatedAt === 'string' && rawRecord.baseUpdatedAt.trim()
      ? { baseUpdatedAt: rawRecord.baseUpdatedAt.trim() }
      : {}),
    ...(isPlainRecord(rawRecord.baseDesignDefaults)
      ? { baseDesignDefaults: rawRecord.baseDesignDefaults }
      : {}),
    ...(isPlainRecord(rawRecord.baseUserOverrides)
      ? { baseUserOverrides: rawRecord.baseUserOverrides }
      : {}),
  };
}

export async function applyArtifactEditModePatch(options: {
  projectId: string;
  artifactId: string;
  html: string;
  metaUpdatedAt: string;
  rawInput: PatchEditModeInput | Record<string, unknown>;
  now: string;
  homeDir?: string;
}): Promise<{
  html: string;
  tweakLayerState: TweakLayerState;
  result: PatchEditModeResult;
}> {
  const input = normalizePatchEditModeInput(options.rawInput);

  let htmlDefaults: Record<string, unknown> | null;
  try {
    htmlDefaults = extractEditModeDefaults(options.html);
  } catch (err) {
    throw new StoreError(400, err instanceof Error ? err.message : 'Invalid EDITMODE block.');
  }
  if (!htmlDefaults) {
    throw new StoreError(
      400,
      'Cannot patch EDITMODE block: EDITMODE-BEGIN/END markers not found.',
    );
  }

  const stored = await readStoredTweakLayerState(
    options.projectId,
    options.artifactId,
    options.metaUpdatedAt,
    options.homeDir,
  );
  const currentState = stored ?? createTweakLayerState(htmlDefaults, {}, options.metaUpdatedAt);

  const hasBaseState = Boolean(input.baseDesignDefaults || input.baseUserOverrides);
  const baseState = hasBaseState
    ? {
        designDefaults: input.baseDesignDefaults ?? {},
        userOverrides: input.baseUserOverrides ?? {},
      }
    : null;

  const hasVersionMismatch = Boolean(
    input.baseUpdatedAt && input.baseUpdatedAt !== options.metaUpdatedAt,
  );
  const hasBaseDivergence = Boolean(
    baseState &&
      (!areTweakValuesEqual(baseState.designDefaults, currentState.designDefaults) ||
        !areTweakValuesEqual(baseState.userOverrides, currentState.userOverrides)),
  );

  // Run field-level 3-way conflict check whenever disk updatedAt or base layer state diverged.
  if (input.op !== 'dismiss-incompatible' && (hasVersionMismatch || (!input.baseUpdatedAt && hasBaseState) || hasBaseDivergence)) {
    const conflictEval = evaluateTweakPatchConflict({
      baseState,
      baseUpdatedAt: input.baseUpdatedAt ?? null,
      currentState,
      currentUpdatedAt: options.metaUpdatedAt,
      op: input.op,
      edits: input.edits,
      keys: input.keys,
    });

    if (!conflictEval.canAutoMerge) {
      const conflictKeySet = new Set(conflictEval.conflicts.map((c) => c.key));
      let partialCandidate: TweakLayerState | null = null;
      let appliedKeys: string[] = [];

      if (input.op === 'set') {
        const safeEdits: Record<string, unknown> = {};
        for (const [key, val] of Object.entries(input.edits ?? {})) {
          if (val !== undefined && !conflictKeySet.has(key) && hasOwnDefined(currentState.designDefaults, key)) {
            safeEdits[key] = val;
            appliedKeys.push(key);
          }
        }
        if (appliedKeys.length > 0) {
          partialCandidate = applyUserTweakSet(currentState, safeEdits, options.now);
        }
      } else if (input.op === 'reset') {
        const targetKeys =
          input.keys && input.keys.length > 0
            ? Array.from(new Set(input.keys))
            : Array.from(
                new Set([
                  ...Object.keys(baseState?.userOverrides ?? {}),
                  ...Object.keys(currentState.userOverrides),
                  ...Object.keys(currentState.incompatibleOverrides ?? {}),
                ]),
              );
        const safeResetKeys = targetKeys.filter(
          (key) => !conflictKeySet.has(key) && hasOwnDefined(currentState.designDefaults, key),
        );
        if (safeResetKeys.length > 0) {
          appliedKeys = safeResetKeys;
          partialCandidate = applyUserTweakReset(currentState, safeResetKeys, options.now);
        }
      }

      const conflictKeys = conflictEval.conflicts.map((c) => c.key).join(', ');
      if (partialCandidate) {
        const candidateTweakState = toArtifactTweakState(partialCandidate);
        const stateChanged =
          !areTweakValuesEqual(currentState.userOverrides, partialCandidate.userOverrides) ||
          !areTweakValuesEqual(
            currentState.incompatibleOverrides ?? {},
            partialCandidate.incompatibleOverrides ?? {},
          ) ||
          !areTweakValuesEqual(htmlDefaults, candidateTweakState.effectiveValues);

        if (stateChanged) {
          let partialHtml: string;
          try {
            partialHtml = replaceEditModeDefaults(options.html, candidateTweakState.effectiveValues).html;
          } catch (err) {
            throw new StoreError(400, err instanceof Error ? err.message : 'Invalid EDITMODE patch.');
          }
          await writeStoredTweakLayerState(
            options.projectId,
            options.artifactId,
            partialCandidate,
            options.homeDir,
          );
          throw new TweakConflictError(
            {
              code: 'TWEAK_CONFLICT',
              error: `Concurrent modification conflict on tweak parameter(s): ${conflictKeys}.`,
              conflicts: conflictEval.conflicts,
              tweakState: candidateTweakState,
              updatedAt: options.now,
              appliedKeys,
            },
            partialHtml,
          );
        }
      }

      const currentTweakState = toArtifactTweakState(currentState);
      throw new TweakConflictError({
        code: 'TWEAK_CONFLICT',
        error: `Concurrent modification conflict on tweak parameter(s): ${conflictKeys}.`,
        conflicts: conflictEval.conflicts,
        tweakState: currentTweakState,
        updatedAt: options.metaUpdatedAt,
      });
    }
  }

  const nextLayerState =
    input.op === 'dismiss-incompatible'
      ? applyUserTweakDismissIncompatible(currentState, input.keys, options.now)
      : input.op === 'reset'
        ? applyUserTweakReset(currentState, input.keys, options.now)
        : applyUserTweakSet(currentState, input.edits ?? {}, options.now);

  const nextTweakState = toArtifactTweakState(nextLayerState);
  let replacedHtml: string;
  try {
    replacedHtml = replaceEditModeDefaults(options.html, nextTweakState.effectiveValues).html;
  } catch (err) {
    throw new StoreError(400, err instanceof Error ? err.message : 'Invalid EDITMODE patch.');
  }

  await writeStoredTweakLayerState(
    options.projectId,
    options.artifactId,
    nextLayerState,
    options.homeDir,
  );

  return {
    html: replacedHtml,
    tweakLayerState: nextLayerState,
    result: {
      merged: nextTweakState.effectiveValues,
      tweakState: nextTweakState,
      updatedAt: options.now,
    },
  };
}
