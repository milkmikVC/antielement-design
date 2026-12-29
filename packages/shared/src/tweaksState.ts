export type EffectiveTweaks = Record<string, unknown>;
export type TweakPatchOp = 'set' | 'reset';
export type TweakFieldControlKind = 'number' | 'range' | 'boolean' | 'color' | 'select' | 'text';

export interface TweakFieldOption {
  label: string;
  value: string | number;
}

export interface TweakFieldSchema {
  kind: TweakFieldControlKind;
  label?: string;
  description?: string;
  group?: string;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  options?: TweakFieldOption[];
}

export type TweakSchemaMap = Record<string, TweakFieldSchema>;

export interface TweakLayerState {
  schemaVersion: 1;
  designDefaults: Record<string, unknown>;
  userOverrides: Record<string, unknown>;
  updatedAt: string;
}

export interface ArtifactTweakState extends TweakLayerState {
  effectiveValues: EffectiveTweaks;
  schema?: TweakSchemaMap;
}

export interface TweakConflictItem {
  key: string;
  localValue: unknown;
  remoteEffectiveValue: unknown;
  remoteDesignDefault: unknown;
  deleted: boolean;
}

export interface ReconcileAgentTweakUpdateInput {
  prevState?: TweakLayerState | null;
  prevEffectiveInHtml?: Record<string, unknown> | null;
  incomingHtmlEditMode: Record<string, unknown> | null;
  explicitDesignDefaults?: Record<string, unknown> | null;
  preserveUserTweaks?: boolean;
  now?: string;
}

export interface ReconcileAgentTweakUpdateResult {
  state: TweakLayerState | null;
  effectiveValues: EffectiveTweaks | null;
}

export interface EvaluateTweakPatchConflictInput {
  baseState?: Pick<TweakLayerState, 'designDefaults' | 'userOverrides'> | null;
  baseUpdatedAt?: string | null;
  currentState: TweakLayerState;
  currentUpdatedAt?: string;
  op?: TweakPatchOp;
  edits?: Record<string, unknown>;
  keys?: string[];
}

export interface EvaluateTweakPatchConflictResult {
  canAutoMerge: boolean;
  conflicts: TweakConflictItem[];
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined;
}

function cloneTweakValue<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => cloneTweakValue(item)) as unknown as T;
  if (isPlainRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) out[k] = cloneTweakValue(v);
    }
    return out as unknown as T;
  }
  return value;
}

function cloneRecord(record?: Record<string, unknown> | null): Record<string, unknown> {
  return isPlainRecord(record) ? cloneTweakValue(record) : {};
}

export function areTweakValuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number' && Number.isNaN(a) && Number.isNaN(b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, idx) => areTweakValuesEqual(item, b[idx]));
  }
  if (isPlainRecord(a) && isPlainRecord(b)) {
    const aKeys = Object.keys(a).filter((k) => a[k] !== undefined);
    const bKeys = Object.keys(b).filter((k) => b[k] !== undefined);
    return aKeys.length === bKeys.length && aKeys.every((k) => hasOwn(b, k) && areTweakValuesEqual(a[k], b[k]));
  }
  return false;
}

export function computeEffectiveTweaks(
  designDefaults: Record<string, unknown>,
  userOverrides?: Record<string, unknown> | null,
): EffectiveTweaks {
  const effective = cloneRecord(designDefaults);
  if (isPlainRecord(userOverrides)) {
    for (const [key, value] of Object.entries(userOverrides)) {
      if (value !== undefined) effective[key] = cloneTweakValue(value);
    }
  }
  return effective;
}

export function createTweakLayerState(
  designDefaults: Record<string, unknown>,
  userOverrides?: Record<string, unknown> | null,
  now = new Date().toISOString(),
): TweakLayerState {
  const cleanDefaults = cloneRecord(designDefaults);
  const cleanOverrides: Record<string, unknown> = {};
  if (isPlainRecord(userOverrides)) {
    for (const [key, value] of Object.entries(userOverrides)) {
      if (value === undefined) continue;
      if (hasOwn(cleanDefaults, key) && areTweakValuesEqual(cleanDefaults[key], value)) continue;
      cleanOverrides[key] = cloneTweakValue(value);
    }
  }
  return { schemaVersion: 1, designDefaults: cleanDefaults, userOverrides: cleanOverrides, updatedAt: now };
}

export function toArtifactTweakState(state: TweakLayerState, schema?: TweakSchemaMap): ArtifactTweakState {
  const designDefaults = cloneRecord(state.designDefaults);
  const userOverrides = cloneRecord(state.userOverrides);
  return {
    schemaVersion: 1,
    designDefaults,
    userOverrides,
    effectiveValues: computeEffectiveTweaks(designDefaults, userOverrides),
    ...(schema ? { schema } : {}),
    updatedAt: state.updatedAt,
  };
}

export function applyUserTweakSet(
  state: TweakLayerState,
  edits: Record<string, unknown>,
  now = new Date().toISOString(),
): TweakLayerState {
  const designDefaults = cloneRecord(state.designDefaults);
  const userOverrides = cloneRecord(state.userOverrides);
  if (isPlainRecord(edits)) {
    for (const [key, value] of Object.entries(edits)) {
      if (value === undefined) continue;
      if (hasOwn(designDefaults, key) && areTweakValuesEqual(designDefaults[key], value)) {
        delete userOverrides[key];
      } else {
        userOverrides[key] = cloneTweakValue(value);
      }
    }
  }
  return { schemaVersion: 1, designDefaults, userOverrides, updatedAt: now };
}

export function applyUserTweakReset(
  state: TweakLayerState,
  keys?: readonly string[],
  now = new Date().toISOString(),
): TweakLayerState {
  const designDefaults = cloneRecord(state.designDefaults);
  const userOverrides = !keys || keys.length === 0 ? {} : cloneRecord(state.userOverrides);
  if (keys && keys.length > 0) {
    for (const key of keys) delete userOverrides[key];
  }
  return { schemaVersion: 1, designDefaults, userOverrides, updatedAt: now };
}

export function reconcileAgentTweakUpdate(
  input: ReconcileAgentTweakUpdateInput & { incomingHtmlEditMode: Record<string, unknown> },
): { state: TweakLayerState; effectiveValues: EffectiveTweaks };
export function reconcileAgentTweakUpdate(
  input: ReconcileAgentTweakUpdateInput,
): ReconcileAgentTweakUpdateResult;
export function reconcileAgentTweakUpdate(
  input: ReconcileAgentTweakUpdateInput,
): ReconcileAgentTweakUpdateResult {
  const {
    prevState,
    prevEffectiveInHtml,
    incomingHtmlEditMode,
    explicitDesignDefaults,
    preserveUserTweaks = true,
    now = new Date().toISOString(),
  } = input;

  if (!isPlainRecord(incomingHtmlEditMode) && !isPlainRecord(explicitDesignDefaults)) {
    return { state: null, effectiveValues: null };
  }

  const prevDesign = prevState ? cloneRecord(prevState.designDefaults) : cloneRecord(prevEffectiveInHtml);
  const prevOverrides = prevState ? cloneRecord(prevState.userOverrides) : {};
  const prevEffective = isPlainRecord(prevEffectiveInHtml)
    ? cloneRecord(prevEffectiveInHtml)
    : computeEffectiveTweaks(prevDesign, prevOverrides);

  const survivingSource = isPlainRecord(incomingHtmlEditMode) ? incomingHtmlEditMode : explicitDesignDefaults!;
  const nextDesignDefaults: Record<string, unknown> = {};
  const nextUserOverrides: Record<string, unknown> = {};

  for (const [key, rawIncoming] of Object.entries(survivingSource)) {
    if (rawIncoming === undefined) continue;
    const hasExplicit = isPlainRecord(explicitDesignDefaults) && hasOwn(explicitDesignDefaults, key);
    const hadOverride = hasOwn(prevOverrides, key);
    const hadPrevDesign = hasOwn(prevDesign, key);
    const hadPrevEffective = hasOwn(prevEffective, key);

    if (hasExplicit) {
      nextDesignDefaults[key] = cloneTweakValue(explicitDesignDefaults[key]);
    } else if (preserveUserTweaks && hadOverride && hadPrevEffective && areTweakValuesEqual(rawIncoming, prevEffective[key])) {
      nextDesignDefaults[key] = hadPrevDesign ? cloneTweakValue(prevDesign[key]) : cloneTweakValue(rawIncoming);
    } else {
      nextDesignDefaults[key] = cloneTweakValue(rawIncoming);
    }

    if (preserveUserTweaks && hadOverride && !areTweakValuesEqual(prevOverrides[key], nextDesignDefaults[key])) {
      nextUserOverrides[key] = cloneTweakValue(prevOverrides[key]);
    }
  }

  const state: TweakLayerState = {
    schemaVersion: 1,
    designDefaults: nextDesignDefaults,
    userOverrides: nextUserOverrides,
    updatedAt: now,
  };
  return { state, effectiveValues: computeEffectiveTweaks(nextDesignDefaults, nextUserOverrides) };
}

export function evaluateTweakPatchConflict(
  input: EvaluateTweakPatchConflictInput,
): EvaluateTweakPatchConflictResult {
  const {
    baseState,
    baseUpdatedAt,
    currentState,
    currentUpdatedAt = currentState.updatedAt,
    op = 'set',
    edits,
    keys,
  } = input;

  if (!baseState && (!baseUpdatedAt || baseUpdatedAt === currentUpdatedAt)) {
    return { canAutoMerge: true, conflicts: [] };
  }

  const touchedKeys =
    op === 'reset'
      ? keys && keys.length > 0
        ? Array.from(new Set(keys))
        : Array.from(new Set([...Object.keys(baseState?.userOverrides ?? {}), ...Object.keys(currentState.userOverrides)]))
      : Object.keys(edits ?? {}).filter((k) => edits?.[k] !== undefined);

  const remoteEffective = computeEffectiveTweaks(currentState.designDefaults, currentState.userOverrides);
  const conflicts: TweakConflictItem[] = [];

  for (const key of touchedKeys) {
    const localValue =
      op === 'reset'
        ? baseState && hasOwn(baseState.designDefaults, key)
          ? cloneTweakValue(baseState.designDefaults[key])
          : cloneTweakValue(currentState.designDefaults[key])
        : cloneTweakValue(edits?.[key]);

    const existsOnDisk = hasOwn(currentState.designDefaults, key);
    if (!existsOnDisk) {
      conflicts.push({ key, localValue, remoteEffectiveValue: undefined, remoteDesignDefault: undefined, deleted: true });
      continue;
    }

    const designChanged =
      !baseState ||
      hasOwn(baseState.designDefaults, key) !== existsOnDisk ||
      !areTweakValuesEqual(baseState.designDefaults[key], currentState.designDefaults[key]);
    const overrideChanged =
      !baseState ||
      hasOwn(baseState.userOverrides, key) !== hasOwn(currentState.userOverrides, key) ||
      !areTweakValuesEqual(baseState.userOverrides[key], currentState.userOverrides[key]);

    if (designChanged || overrideChanged) {
      conflicts.push({
        key,
        localValue,
        remoteEffectiveValue: cloneTweakValue(remoteEffective[key]),
        remoteDesignDefault: cloneTweakValue(currentState.designDefaults[key]),
        deleted: false,
      });
    }
  }

  return { canAutoMerge: conflicts.length === 0, conflicts };
}
