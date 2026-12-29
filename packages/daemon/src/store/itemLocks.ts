import { isDeepStrictEqual } from 'node:util';
import {
  buildLockedGlyphChecker, isIconLocked, isLogoVariantLocked, itemLockKeys,
  isRampLocked, isSemanticLocked, normalizePaletteArtifactPayload, type TypedArtifactKind,
} from '@antielement/shared';
import { StoreError } from './shared.js';

type Data = Record<string, unknown>;
function record(value: unknown): Data {
  return value && typeof value === 'object' ? value as Data : {};
}

// Compare both sides of a replacement, including removals and implicit changes
// such as regenerated semantic colors. Ignore unrelated payload fields.
function lockedValues(kind: TypedArtifactKind, raw: Data, items: string[]) {
  const result = new Map<string, unknown>();
  const keys = itemLockKeys(items);
  switch (kind) {
    case 'icon':
      for (const [key, entry] of Object.entries(record(raw.icons))) {
        const name = Array.isArray(raw.icons) ? String(record(entry).name) : key;
        if (!isIconLocked(name, items)) continue;
        result.set(name, entry);
        const { current, history } = record(entry);
        for (const version of [current, ...(Array.isArray(history) ? history : [])]) {
          if (typeof version === 'string' && raw.versions) {
            const data = Array.isArray(raw.versions)
              ? raw.versions.find(v => record(v).versionId === version || record(v).id === version)
              : record(raw.versions)[version];
            result.set(name + '/' + version, data);
          }
        }
      }
      break;
    case 'logo':
      for (const field of ['variants', 'lockups', 'cells']) {
        for (const [id, row] of Object.entries(record(raw[field]))) {
          if (field === 'cells' || Array.isArray(raw[field])) {
            const [shape, color] = id.split(/[:/]/);
            if (isLogoVariantLocked(String(record(row).lockup ?? shape),
              String(record(row).colorway ?? color), items)) result.set(field + '.' + id, row);
          } else if (typeof row === 'string') {
            if (isLogoVariantLocked(id, 'full', items)) result.set(field + '.' + id, row);
          } else {
            for (const [color, cell] of Object.entries(record(row))) {
              if (isLogoVariantLocked(id, color, items)) result.set(field + '.' + id + ':' + color, cell);
            }
          }
        }
      }
      break;
    case 'palette': {
      const palette = normalizePaletteArtifactPayload(raw);
      for (const ramp of palette.ramps) {
        if (isRampLocked(keys, ramp.id)) result.set('ramp:' + ramp.id, ramp);
        for (const { step, hex } of ramp.swatches) {
          if (isRampLocked(keys, ramp.id, step)) result.set(ramp.id + '.' + step, hex);
        }
      }
      for (const theme of ['light', 'dark'] as const) {
        for (const [token, value] of Object.entries(palette.semantic[theme])) {
          if (isSemanticLocked(keys, theme, token)) result.set('semantic.' + theme + '.' + token, value);
        }
      }
      for (const [key, value] of Object.entries(palette.customTokens ?? {})) {
        if (keys.has(key.toLowerCase())) result.set('custom.' + key, value);
      }
      break;
    }
    case 'font':
      for (const [id, value] of Object.entries(record(raw.styles))) {
        const style = record(value);
        const name = String(style.styleName ?? id);
        const { isStyleLocked, isCharLocked } = buildLockedGlyphChecker(items, name);
        if (isStyleLocked || !Array.isArray(style.coveredChars) || style.coveredChars.some(isCharLocked)) {
          result.set(name, style);
        }
      }
      break;
  }
  return result;
}

export function assertLockedItemsPreserved(
  kind: TypedArtifactKind, previous: Data, next: Data, items: string[],
): void {
  const before = lockedValues(kind, previous, items);
  const after = lockedValues(kind, next, items);
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    if (!isDeepStrictEqual(before.get(key), after.get(key))) {
      throw new StoreError(423, 'Locked ' + kind + ' item cannot be changed: ' + key, 'ITEM_LOCKED');
    }
  }
}
