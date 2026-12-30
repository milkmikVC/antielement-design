import {
  ALL_ARTIFACT_KINDS,
  CUSTOM_WORKBENCH_ARTIFACT_KINDS,
  HTML_ARTIFACT_KINDS,
  MOTION_ARTIFACT_KINDS,
  TYPED_ARTIFACT_KINDS,
  type ArtifactKind,
  type ArtifactMeta,
  type ArtifactRef,
  type CustomWorkbenchArtifactKind,
  type HtmlArtifactKind,
  type MotionArtifactKind,
  type ProjectManifest,
  type TypedArtifactKind,
} from './types.js';
import type { MotionLocks } from './videoMotionTypes.js';

export function isArtifactKind(value: unknown): value is ArtifactKind {
  return typeof value === 'string' && (ALL_ARTIFACT_KINDS as readonly string[]).includes(value);
}

export function isHtmlArtifactKind(value: unknown): value is HtmlArtifactKind {
  return typeof value === 'string' && (HTML_ARTIFACT_KINDS as readonly string[]).includes(value);
}

export function isTypedArtifactKind(value: unknown): value is TypedArtifactKind {
  return typeof value === 'string' && (TYPED_ARTIFACT_KINDS as readonly string[]).includes(value);
}

export function isMotionArtifactKind(value: unknown): value is MotionArtifactKind {
  return typeof value === 'string' && (MOTION_ARTIFACT_KINDS as readonly string[]).includes(value);
}

export function isCustomWorkbenchArtifactKind(
  value: unknown,
): value is CustomWorkbenchArtifactKind {
  return (
    typeof value === 'string' &&
    (CUSTOM_WORKBENCH_ARTIFACT_KINDS as readonly string[]).includes(value)
  );
}

export const ALLOWED_REF_LIMITS: Record<
  ArtifactKind,
  Partial<Record<ArtifactKind, number>>
> = {
  palette: {},
  font: {},
  icon: {
    palette: 1,
  },
  logo: {
    palette: 1,
    font: 1,
  },
  'design-system': {
    palette: 1,
    font: Number.POSITIVE_INFINITY,
    icon: Number.POSITIVE_INFINITY,
    logo: 1,
  },
  design: {
    'design-system': 1,
    palette: Number.POSITIVE_INFINITY,
    font: Number.POSITIVE_INFINITY,
    icon: Number.POSITIVE_INFINITY,
    logo: Number.POSITIVE_INFINITY,
  },
  motion: {
    'design-system': 1,
    palette: Number.POSITIVE_INFINITY,
    font: Number.POSITIVE_INFINITY,
    icon: Number.POSITIVE_INFINITY,
    logo: Number.POSITIVE_INFINITY,
  },
};

export function directArtifactRefs(meta: ArtifactMeta): ArtifactRef[] {
  const refs = Array.isArray(meta.refs) ? meta.refs : [];
  const id = meta.designSystemId?.trim();
  if (!id || (meta.kind ?? 'design') !== 'design' || refs.some(r => r.kind === 'design-system')) {
    return refs;
  }
  const aliases = new Set(refs.map(r => r.alias));
  let alias = 'design-system';
  if (aliases.has(alias)) alias = id;
  for (let n = 2; aliases.has(alias); n++) alias = id + '-' + n;
  return [...refs, { kind: 'design-system', artifactId: id, alias }];
}

export interface OutdatedLinkedRef {
  artifactId: string;
  kind: 'icon' | 'logo';
  alias: string;
  title?: string;
  currentRevision: number;
  lastSyncedRevision?: number;
}

export interface ResolvedLinkedFontAsset {
  artifactId: string;
  alias: string;
  family: string;
  styleName: string;
  weight: number;
  cssStyle: 'normal' | 'italic';
  fileName: string;
  format: 'woff2' | 'woff' | 'opentype' | 'truetype';
  mimeType: string;
  liveUrl: string;
  dataUri?: string;
}

export interface LinkedAssetsBundle {
  projectId: string;
  artifactId: string;
  resolvedRefs: ArtifactRef[];
  paletteCss: string;
  paletteStyleTag: string;
  liveFontCss: string;
  liveFontStyleTag: string;
  offlineFontCss: string;
  offlineCombinedStyleHtml: string;
  fonts: ResolvedLinkedFontAsset[];
  outdatedRefs: OutdatedLinkedRef[];
}

/**
 * Returns true ONLY when the project-root Design System (`DESIGN.md` / `projects/<id>/design-system/`)
 * is locked: either via explicit `manifest.designSystemLocked`, or because the designated
 * `manifest.primaryDesignSystemId` artifact is locked.
 * Locking a non-primary Design System artifact NEVER locks the project root or sibling artifacts.
 */
export function isProjectDesignSystemLocked(manifest: ProjectManifest): boolean {
  if (manifest.designSystemLocked) {
    return true;
  }
  if (manifest.primaryDesignSystemId) {
    const primary = manifest.artifacts.find(
      (a) => a.id === manifest.primaryDesignSystemId && a.kind === 'design-system',
    );
    return Boolean(primary?.locked);
  }
  return false;
}

/**
 * Returns true when a specific artifact is locked (either directly via `meta.locked`, or for
 * the primary/legacy unbound Design System artifact when explicit project-level `designSystemLocked` is set).
 */
export function isDesignSystemArtifactLocked(
  manifest: ProjectManifest,
  meta: ArtifactMeta,
): boolean {
  if (meta.locked) {
    return true;
  }
  if (meta.kind === 'design-system' && manifest.designSystemLocked) {
    if (!manifest.primaryDesignSystemId || manifest.primaryDesignSystemId === meta.id) {
      return true;
    }
  }
  return false;
}

// The daemon enforces these locks. The workbench uses the same keys for controls.
export function itemLockKeys(items?: Iterable<string>): Set<string> {
  return new Set(Array.from(items ?? [], s => s.trim().toLowerCase()));
}

export function isIconLocked(name: string, items?: Iterable<string>): boolean {
  const set = itemLockKeys(items);
  const lower = name.toLowerCase();
  const bare = lower.includes(':') ? lower.split(':')[1]! : lower;
  return set.has(lower) || set.has(bare) || set.has('custom:' + bare);
}

export function isLogoVariantLocked(lockup: string, colorway: string, items?: Iterable<string>): boolean {
  const set = itemLockKeys(items);
  const key = lockup.toLowerCase();
  const color = colorway.toLowerCase();
  return set.has(key) || set.has(key + ':' + color) || set.has(key + '/' + color);
}

export function isRampLocked(keys: ReadonlySet<string>, ramp: string, step?: number): boolean {
  const id = ramp.toLowerCase();
  return keys.has(id) || keys.has('ramp:' + id) ||
    (step !== undefined && ['.', '-', ':'].some(separator => keys.has(id + separator + step)));
}

export function isSemanticLocked(keys: ReadonlySet<string>, theme: string, token: string): boolean {
  const key = token.toLowerCase();
  return keys.has('semantic') || keys.has(key) || keys.has(theme + ':' + key)
    || keys.has('semantic.' + theme + '.' + key);
}

export function buildLockedGlyphChecker(
  lockedItems: string[] | undefined,
  styleName: string,
): {
  isStyleLocked: boolean;
  isCharLocked: (ch: string) => boolean;
} {
  const items = lockedItems ?? [];
  const exactSet = new Set(items);
  const lowerStyle = styleName.trim().toLowerCase();
  const isStyleLocked = items.some((item) => item.toLowerCase() === `style:${lowerStyle}`);

  const scopedChars = new Set<string>();
  for (const item of items) {
    const colonIdx = item.indexOf(':');
    if (colonIdx > 0) {
      const prefix = item.slice(0, colonIdx).trim().toLowerCase();
      const ch = item.slice(colonIdx + 1);
      if (prefix === lowerStyle && ch) {
        scopedChars.add(ch);
      }
    }
  }

  return {
    isStyleLocked,
    isCharLocked: (ch: string) => exactSet.has(ch) || scopedChars.has(ch),
  };
}

export const LOGO_LOCKUPS = ['mark', 'wordmark', 'horizontal', 'stacked', 'favicon'] as const;
export type LogoLockup = (typeof LOGO_LOCKUPS)[number];

export const LOGO_COLORWAYS = ['full', 'mono-dark', 'mono-light'] as const;
export type LogoColorway = (typeof LOGO_COLORWAYS)[number];

export const ICON_STYLES = ['outline', 'solid', 'chunky', 'duotone', 'clay'] as const;
export const DEFAULT_WATERFALL_SIZES = [72, 48, 32, 24, 18, 14] as const;

export function isMotionCompositionLocked(
  compositionIdOrPath: string,
  locks?: MotionLocks | null,
): boolean {
  if (!locks) return false;
  if (locks.artifact) return true;
  const target = compositionIdOrPath.trim().toLowerCase();
  return locks.compositions.some((c) => c.trim().toLowerCase() === target);
}

export function isMotionTrackLocked(trackIndex: number, locks?: MotionLocks | null): boolean {
  if (!locks) return false;
  if (locks.artifact) return true;
  return locks.tracks.includes(trackIndex);
}

export function isMotionElementLocked(
  compositionId: string,
  hfId: string,
  locks?: MotionLocks | null,
): boolean {
  if (!locks) return false;
  if (isMotionCompositionLocked(compositionId, locks)) return true;
  const scoped = `${compositionId.trim().toLowerCase()}:${hfId.trim().toLowerCase()}`;
  const bare = hfId.trim().toLowerCase();
  return locks.elements.some((el) => {
    const norm = el.trim().toLowerCase();
    return norm === scoped || norm === bare;
  });
}
