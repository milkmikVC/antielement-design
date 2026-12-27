import type {
  ArtifactDetail,
  ArtifactLocks,
  CommentAnchor as BaseCommentAnchor,
  CommentItem,
  ProjectManifest,
} from '@antielement/shared';

export type ExtendedArtifactKind =
  | 'design'
  | 'design-system'
  | 'icon'
  | 'font'
  | 'palette'
  | 'logo';

export type WorkbenchDomain = 'icon-ops' | 'font-ops' | 'palette-ops' | 'logo-ops';

export type WorkbenchCommentKind =
  | 'element'
  | 'glyph'
  | 'icon'
  | 'swatch'
  | 'logo-variant';

export interface ExtendedCommentAnchor extends BaseCommentAnchor {
  kind?: WorkbenchCommentKind | string;
  itemKey?: string;
  variantKey?: string;
  label?: string;
}

export interface ArtifactRef {
  artifactId: string;
  kind: ExtendedArtifactKind;
  alias: string;
  lastSyncedRevision?: number;
}

export type ArtifactSummary =
  | {
      kind: 'icon';
      style: string;
      count: number;
      revision: number;
      pendingCandidates?: number;
      previewSvgs?: string[];
    }
  | {
      kind: 'font';
      family: string;
      styles: string[];
      glyphCount: number;
      sampleText?: string;
    }
  | {
      kind: 'palette';
      primaryColors: string[];
      tokenCount: number;
      hasDarkTheme?: boolean;
    }
  | {
      kind: 'logo';
      lockups: string[];
      colorways: string[];
      primarySvg?: string;
      revision: number;
    };

export type ExtendedArtifactLocks = ArtifactLocks & {
  items?: string[];
};

export interface ExtendedCommentItem extends Omit<CommentItem, 'anchor'> {
  anchor: ExtendedCommentAnchor;
}

export interface CustomWorkbenchProps {
  project: ProjectManifest;
  detail: ArtifactDetail & { payload?: Record<string, unknown> | null };
  daemonBaseUrl?: string;
  daemonSessionToken?: string;
  locked: boolean;
  busy?: boolean;
  highlightedCommentId?: string | null;
  onSavePayload: (payload: Record<string, unknown>, summary?: ArtifactSummary) => Promise<void>;
  onInvokeDomainOp: <T = unknown>(
    domain: 'icon-ops' | 'font-ops' | 'palette-ops' | 'logo-ops',
    body: Record<string, unknown>,
  ) => Promise<T>;
  onToggleItemLock: (itemKey: string) => Promise<void>;
  onCreateItemComment: (
    anchor: BaseCommentAnchor & {
      kind?: string;
      itemKey?: string;
      variantKey?: string;
      label?: string;
    },
    body: string,
  ) => Promise<void>;
  onOpenCommentsDrawer?: () => void;
  onNotify?: (message: string) => void;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function getLockedItemSet(locks: ArtifactLocks | undefined | null): Set<string> {
  if (!locks) {
    return new Set();
  }
  const items = (locks as ExtendedArtifactLocks).items;
  if (!Array.isArray(items)) {
    return new Set();
  }
  return new Set(items.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0));
}

export function getItemComments(
  comments: CommentItem[] | undefined | null,
  kind: WorkbenchCommentKind,
  itemKey: string,
  variantKey?: string,
): ExtendedCommentItem[] {
  if (!Array.isArray(comments) || !itemKey) {
    return [];
  }
  return (comments as ExtendedCommentItem[]).filter((comment) => {
    const anchor = comment.anchor;
    if (!anchor) return false;
    if (anchor.kind && anchor.kind !== kind) return false;
    if (anchor.itemKey !== itemKey) return false;
    if (variantKey && anchor.variantKey && anchor.variantKey !== variantKey) {
      return false;
    }
    return true;
  });
}

export function countOpenItemComments(
  comments: CommentItem[] | undefined | null,
  kind: WorkbenchCommentKind,
  itemKey: string,
  variantKey?: string,
): number {
  return getItemComments(comments, kind, itemKey, variantKey).filter(
    (comment) => comment.status === 'open',
  ).length;
}

export function findHighlightedComment(
  comments: CommentItem[] | undefined | null,
  highlightedCommentId?: string | null,
): ExtendedCommentItem | null {
  if (!highlightedCommentId || !Array.isArray(comments)) {
    return null;
  }
  const found = (comments as ExtendedCommentItem[]).find((c) => c.id === highlightedCommentId);
  return found ?? null;
}

/**
 * Sanitizes untrusted or user-uploaded `<svg>` markup before rendering inline previews.
 * Removes executable elements (`<script>`, `<foreignObject>`, `<iframe>`), inline event
 * attributes (`onload`, `onclick`, etc.), and `javascript:` URI values while preserving
 * vector geometry, `currentColor`, and CSS custom properties like `var(--icon-accent)`.
 */
export function sanitizeSvgMarkup(rawSvg: string): string {
  const trimmed = (rawSvg || '').trim();
  if (!trimmed) {
    return '';
  }
  if (/^data:image\/(?:png|jpeg|webp|svg\+xml);base64,/i.test(trimmed)) {
    return trimmed;
  }
  const svgStart = trimmed.search(/<svg[\s>]/i);
  if (svgStart === -1) {
    return '';
  }
  let cleaned = trimmed.slice(svgStart);
  cleaned = cleaned
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<script[^>]*\/\s*>/gi, '')
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s(?:href|xlink:href)\s*=\s*(?:"\s*javascript:[^"]*"|'\s*javascript:[^']*')/gi, '');

  const svgEndMatch = /<\/svg\s*>/i.exec(cleaned);
  if (svgEndMatch) {
    cleaned = cleaned.slice(0, svgEndMatch.index + svgEndMatch[0].length);
  }
  return cleaned.trim();
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
    if (typeof document !== 'undefined') {
      const el = document.createElement('textarea');
      el.value = text;
      el.style.position = 'fixed';
      el.style.opacity = '0';
      document.body.appendChild(el);
      el.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(el);
      return ok;
    }
  } catch {
    // Ignore clipboard permission errors in restricted contexts.
  }
  return false;
}

export function decodeBase64ToBytes(base64: string): Uint8Array {
  const clean = base64.replace(/^data:[^;]+;base64,/, '').trim();
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function triggerBrowserDownload(
  filename: string,
  content: Blob | Uint8Array | string,
  mimeType = 'application/octet-stream',
): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') {
    return;
  }
  const blob =
    content instanceof Blob
      ? content
      : content instanceof Uint8Array
        ? new Blob([new Uint8Array(content)], { type: mimeType })
        : new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function handleExportOpResult(
  result: unknown,
  fallbackFilename: string,
): { downloaded: boolean; savedPath?: string } {
  if (!isRecord(result)) {
    return { downloaded: false };
  }
  const filename =
    (typeof result.fileName === 'string' && result.fileName.trim()) ||
    (typeof result.filename === 'string' && result.filename.trim()) ||
    fallbackFilename;

  const base64Payload =
    (typeof result.zipBase64 === 'string' && result.zipBase64.trim()) ||
    (typeof result.base64 === 'string' && result.base64.trim()) ||
    (typeof result.dataBase64 === 'string' && result.dataBase64.trim()) ||
    '';

  if (base64Payload) {
    const mime =
      (typeof result.mimeType === 'string' && result.mimeType.trim()) || 'application/zip';
    triggerBrowserDownload(filename, decodeBase64ToBytes(base64Payload), mime);
    return { downloaded: true };
  }

  if (typeof result.content === 'string' && result.content.length > 0) {
    const mime =
      (typeof result.mimeType === 'string' && result.mimeType.trim()) || 'text/plain;charset=utf-8';
    triggerBrowserDownload(filename, result.content, mime);
    return { downloaded: true };
  }

  const savedPath =
    (typeof result.zipPath === 'string' && result.zipPath.trim()) ||
    (typeof result.filePath === 'string' && result.filePath.trim()) ||
    undefined;

  return { downloaded: false, ...(savedPath ? { savedPath } : {}) };
}

export async function readFileAsText(file: File): Promise<string> {
  return file.text();
}

export async function readFileAsBase64(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += 0x8000) {
    chunks.push(String.fromCharCode(...Array.from(bytes.subarray(i, i + 0x8000))));
  }
  return btoa(chunks.join(''));
}

export function formatWorkbenchError(err: unknown): string {
  if (err instanceof Error && err.message.trim()) {
    return err.message.trim();
  }
  if (typeof err === 'string' && err.trim()) {
    return err.trim();
  }
  return 'Operation failed';
}
