import type { CommentAnchor } from '@antielement/shared';

export type ElementKind = 'text' | 'text-box' | 'box';

export interface ComputedElementStyles {
  fontFamily: string;
  fontWeight: string;
  fontSize: string;
  lineHeight: string;
  letterSpacing: string;
  color: string;
  textAlign: string;
  fontStyle: string;
  textDecoration: string;
  backgroundColor: string;
  borderWidth: string;
  borderColor: string;
  borderRadius: string;
  padding: string;
  margin: string;
  width: string;
  height: string;
  opacity: string;
  display: string;
  gap: string;
  transform?: string;
  borderStyle?: string;
}

export interface SelectionScreenRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface SelectedElementInfo {
  frameId: string;
  selector: string;
  dcId?: string;
  tagName: string;
  elementKind: ElementKind;
  text: string;
  label: string;
  anchor: CommentAnchor;
  rect: SelectionScreenRect;
  styles: ComputedElementStyles;
  hasOverrides?: boolean;
  isLocked?: boolean;
}

export const OVERRIDE_STYLE_MARKER = 'data-ae-overrides="1"';

const OVERRIDE_STYLE_BLOCK_RE =
  /<style\b[^>]*\bdata-ae-overrides=["']1["'][^>]*>([\s\S]*?)<\/style>/i;

export function rgbToHex(input: string): string {
  const raw = (input ?? '').trim();
  if (!raw || raw === 'transparent') {
    return 'transparent';
  }
  if (raw.startsWith('#')) {
    if (raw.length === 4) {
      const r = raw[1]!;
      const g = raw[2]!;
      const b = raw[3]!;
      return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
    }
    return raw.slice(0, 7).toLowerCase();
  }
  const match = raw.match(
    /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/i,
  );
  if (!match) {
    return raw;
  }
  if (match[4] !== undefined && Number(match[4]) === 0) {
    return 'transparent';
  }
  const toHex = (val: string) =>
    Math.min(255, Math.max(0, Math.round(Number(val))))
      .toString(16)
      .padStart(2, '0');
  return `#${toHex(match[1]!)}${toHex(match[2]!)}${toHex(match[3]!)}`;
}

export function camelToKebabCss(prop: string): string {
  return prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
}

export function parseOverrideRules(cssText: string): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = ruleRe.exec(cssText)) !== null) {
    const selector = (m[1] ?? '').trim();
    const body = m[2] ?? '';
    if (!selector) {
      continue;
    }
    const decls: Record<string, string> = out[selector] ? { ...out[selector] } : {};
    for (const part of body.split(';')) {
      const colonIdx = part.indexOf(':');
      if (colonIdx === -1) {
        continue;
      }
      const prop = part.slice(0, colonIdx).trim().toLowerCase();
      const val = part
        .slice(colonIdx + 1)
        .replace(/\s*!important\s*$/i, '')
        .trim();
      if (prop && val) {
        decls[prop] = val;
      }
    }
    if (Object.keys(decls).length > 0) {
      out[selector] = decls;
    }
  }
  return out;
}

export function serializeOverrideRules(rules: Record<string, Record<string, string>>): string {
  const blocks: string[] = [];
  for (const [selector, decls] of Object.entries(rules)) {
    const entries = Object.entries(decls).filter(([, v]) => v.trim().length > 0);
    if (entries.length === 0) {
      continue;
    }
    const body = entries.map(([k, v]) => `  ${k}: ${v} !important;`).join('\n');
    blocks.push(`${selector} {\n${body}\n}`);
  }
  if (blocks.length === 0) {
    return '';
  }
  return `<style id="ae-style-overrides" ${OVERRIDE_STYLE_MARKER}>\n${blocks.join('\n')}\n</style>`;
}

function upsertOverrideStyleTagInDoc(
  docHtml: string,
  cssSelector: string,
  patch: Record<string, string | null>,
  reset = false,
): string {
  const existingMatch = docHtml.match(OVERRIDE_STYLE_BLOCK_RE);
  const rules = existingMatch?.[1] ? parseOverrideRules(existingMatch[1]) : {};

  if (reset) {
    delete rules[cssSelector];
  } else {
    const nextDecls: Record<string, string> = { ...(rules[cssSelector] ?? {}) };
    for (const [rawKey, rawVal] of Object.entries(patch)) {
      const prop = camelToKebabCss(rawKey).toLowerCase();
      if (rawVal === null || rawVal.trim() === '') {
        delete nextDecls[prop];
      } else {
        nextDecls[prop] = rawVal.trim();
      }
    }
    if (Object.keys(nextDecls).length === 0) {
      delete rules[cssSelector];
    } else {
      rules[cssSelector] = nextDecls;
    }
  }

  const nextTag = serializeOverrideRules(rules);
  if (existingMatch) {
    return docHtml.replace(OVERRIDE_STYLE_BLOCK_RE, nextTag);
  }
  if (!nextTag) {
    return docHtml;
  }

  const headClose = docHtml.lastIndexOf('</head>');
  if (headClose !== -1) {
    return docHtml.slice(0, headClose) + nextTag + '\n' + docHtml.slice(headClose);
  }
  const bodyOpen = docHtml.search(/<body\b[^>]*>/i);
  if (bodyOpen !== -1) {
    return docHtml.slice(0, bodyOpen) + nextTag + '\n' + docHtml.slice(bodyOpen);
  }
  return nextTag + '\n' + docHtml;
}

function extractFrameAttr(attrs: string, name: string): string | null {
  const re = new RegExp(`\\b${name}=(["'])([\\s\\S]*?)\\1`, 'i');
  const m = attrs.match(re);
  if (!m?.[2]) {
    return null;
  }
  return m[2].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&amp;/g, '&');
}

export function upsertStyleOverrideInArtifactHtml(
  html: string,
  frameId: string,
  selector: string,
  patch: Record<string, string | null>,
  options?: { reset?: boolean },
): string {
  const reset = Boolean(options?.reset);

  if (html.includes('class="ae-iframe-frame"')) {
    const frameRe =
      /(<script\b[^>]*class=["'][^"']*\bae-iframe-frame\b[^"']*["'][^>]*>)([\s\S]*?)(<\/script>)/gi;
    let m: RegExpExecArray | null;
    while ((m = frameRe.exec(html)) !== null) {
      const openTag = m[1] ?? '';
      const body = m[2] ?? '';
      const closeTag = m[3] ?? '';
      const fid = extractFrameAttr(openTag, 'data-ae-frame');
      if (fid !== frameId) {
        continue;
      }
      try {
        const parsed = JSON.parse(body) as { html?: string };
        if (typeof parsed.html !== 'string') {
          return html;
        }
        const cssTarget = selector === 'frame' ? 'body' : selector;
        const updatedInner = upsertOverrideStyleTagInDoc(parsed.html, cssTarget, patch, reset);
        const encoded = JSON.stringify({ ...parsed, html: updatedInner }).replace(/</g, '\\u003c');
        return (
          html.slice(0, m.index) +
          openTag +
          encoded +
          closeTag +
          html.slice(m.index + m[0].length)
        );
      } catch {
        return html;
      }
    }
    return html;
  }

  const safeFrameId = frameId.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const scopedSelector =
    selector === 'frame'
      ? `[data-ae-frame="${safeFrameId}"]`
      : `[data-ae-frame="${safeFrameId}"] ${selector}`;
  return upsertOverrideStyleTagInDoc(html, scopedSelector, patch, reset);
}

export function parseTransformFlipState(transform?: string): { flipX: boolean; flipY: boolean } {
  const raw = (transform ?? '').trim().toLowerCase();
  if (!raw || raw === 'none') {
    return { flipX: false, flipY: false };
  }

  let flipX = false;
  let flipY = false;

  const scaleMatch = raw.match(/\bscale\(\s*([^,)]+)\s*(?:,\s*([^)]+)\s*)?\)/);
  if (scaleMatch) {
    const sx = Number(scaleMatch[1]);
    const sy = scaleMatch[2] !== undefined ? Number(scaleMatch[2]) : sx;
    if (Number.isFinite(sx) && sx < 0) flipX = !flipX;
    if (Number.isFinite(sy) && sy < 0) flipY = !flipY;
  }

  const scaleXMatch = raw.match(/\bscalex\(\s*([^)]+)\s*\)/);
  if (scaleXMatch) {
    const sx = Number(scaleXMatch[1]);
    if (Number.isFinite(sx) && sx < 0) flipX = !flipX;
  }

  const scaleYMatch = raw.match(/\bscaley\(\s*([^)]+)\s*\)/);
  if (scaleYMatch) {
    const sy = Number(scaleYMatch[1]);
    if (Number.isFinite(sy) && sy < 0) flipY = !flipY;
  }

  const matrixMatch = raw.match(/\bmatrix\(\s*([^)]+)\s*\)/);
  if (matrixMatch?.[1]) {
    const parts = matrixMatch[1].split(',').map((p) => Number(p.trim()));
    if (parts.length >= 4) {
      if (Number.isFinite(parts[0]) && parts[0]! < 0) flipX = !flipX;
      if (Number.isFinite(parts[3]) && parts[3]! < 0) flipY = !flipY;
    }
  }

  const matrix3dMatch = raw.match(/\bmatrix3d\(\s*([^)]+)\s*\)/);
  if (matrix3dMatch?.[1]) {
    const parts = matrix3dMatch[1].split(',').map((p) => Number(p.trim()));
    if (parts.length >= 6) {
      if (Number.isFinite(parts[0]) && parts[0]! < 0) flipX = !flipX;
      if (Number.isFinite(parts[5]) && parts[5]! < 0) flipY = !flipY;
    }
  }

  return { flipX, flipY };
}

export function computeToggleFlipPatch(
  transform: string | undefined,
  axis: 'horizontal' | 'vertical',
): Record<string, string | null> {
  const curr = parseTransformFlipState(transform);
  const nextX = axis === 'horizontal' ? !curr.flipX : curr.flipX;
  const nextY = axis === 'vertical' ? !curr.flipY : curr.flipY;

  if (!nextX && !nextY) {
    return { transform: null };
  }
  if (nextX && nextY) {
    return { transform: 'scale(-1, -1)' };
  }
  if (nextX) {
    return { transform: 'scaleX(-1)' };
  }
  return { transform: 'scaleY(-1)' };
}

export function computeSwapFillAndStrokePatch(
  styles: ComputedElementStyles,
): Record<string, string | null> {
  const currentFill = rgbToHex(styles.backgroundColor || 'transparent') || 'transparent';
  const borderWidthNum = parseFloat(styles.borderWidth || '0');
  const currentStroke =
    Number.isFinite(borderWidthNum) && borderWidthNum > 0
      ? rgbToHex(styles.borderColor || 'transparent') || 'transparent'
      : 'transparent';

  const nextFill = currentStroke || 'transparent';
  const nextStroke = currentFill || 'transparent';

  const patch: Record<string, string | null> = {
    backgroundColor: nextFill,
    borderColor: nextStroke,
  };

  if (nextStroke === 'transparent') {
    patch.borderWidth = '0px';
  } else {
    if (!Number.isFinite(borderWidthNum) || borderWidthNum <= 0) {
      patch.borderWidth = '1px';
    }
    if (!styles.borderStyle || styles.borderStyle === 'none') {
      patch.borderStyle = 'solid';
    }
  }

  return patch;
}

const COPYABLE_STYLE_KEYS: Array<keyof ComputedElementStyles> = [
  'backgroundColor',
  'color',
  'borderColor',
  'borderWidth',
  'borderRadius',
  'opacity',
  'padding',
  'fontFamily',
  'fontSize',
  'fontWeight',
  'lineHeight',
  'letterSpacing',
  'textAlign',
  'gap',
];

export function extractCopyableStyleProperties(
  styles: ComputedElementStyles,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of COPYABLE_STYLE_KEYS) {
    const val = styles[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      out[key] = val.trim();
    }
  }
  return out;
}
