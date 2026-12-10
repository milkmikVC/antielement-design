import type { StyleOverrideRule } from './types.js';

export const OVERRIDE_STYLE_MARKER = 'data-ae-overrides="1"';

const OVERRIDE_STYLE_BLOCK_RE =
  /<style\b[^>]*\bdata-ae-overrides=["']1["'][^>]*>([\s\S]*?)<\/style>/i;

const IFRAME_FRAME_RE =
  /(<script\b[^>]*class=["'][^"']*\bae-iframe-frame\b[^"']*["'][^>]*>)([\s\S]*?)(<\/script>)/gi;

function extractAttrValue(attrs: string, name: string): string | null {
  const re = new RegExp(`\\b${name}=(["'])([\\s\\S]*?)\\1`, 'i');
  const m = attrs.match(re);
  if (!m?.[2]) {
    return null;
  }
  return m[2].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&amp;/g, '&');
}

export function parseStyleOverrideCss(cssText: string): Record<string, Record<string, string>> {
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

export function serializeStyleOverrideCss(rules: Record<string, Record<string, string>>): string {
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

function parseScopedSelector(
  cssSelector: string,
  fallbackFrameId: string | null,
): { frameId: string | null; selector: string } {
  const scopedMatch = cssSelector.match(/^\[data-ae-frame="((?:\\.|[^"\\])*)"\](?:\s+([\s\S]+))?$/);
  if (scopedMatch) {
    const frameId = (scopedMatch[1] ?? '').replace(/\\(.)/g, '$1');
    const inner = (scopedMatch[2] ?? '').trim();
    return {
      frameId: frameId || fallbackFrameId,
      selector: inner || 'frame',
    };
  }
  if (fallbackFrameId !== null) {
    return {
      frameId: fallbackFrameId,
      selector: cssSelector === 'body' ? 'frame' : cssSelector,
    };
  }
  return { frameId: null, selector: cssSelector };
}

function extractRulesFromDoc(docHtml: string, fallbackFrameId: string | null): StyleOverrideRule[] {
  const match = docHtml.match(OVERRIDE_STYLE_BLOCK_RE);
  if (!match?.[1]) {
    return [];
  }
  const parsed = parseStyleOverrideCss(match[1]);
  const rules: StyleOverrideRule[] = [];
  for (const [cssSelector, properties] of Object.entries(parsed)) {
    if (Object.keys(properties).length === 0) {
      continue;
    }
    const { frameId, selector } = parseScopedSelector(cssSelector, fallbackFrameId);
    rules.push({ frameId, selector, cssSelector, properties });
  }
  return rules;
}

function injectStyleTagIntoDoc(docHtml: string, styleTag: string): string {
  if (!styleTag) {
    return docHtml;
  }
  const headClose = docHtml.lastIndexOf('</head>');
  if (headClose !== -1) {
    return `${docHtml.slice(0, headClose)}${styleTag}\n${docHtml.slice(headClose)}`;
  }
  const bodyOpen = docHtml.search(/<body\b[^>]*>/i);
  if (bodyOpen !== -1) {
    return `${docHtml.slice(0, bodyOpen)}${styleTag}\n${docHtml.slice(bodyOpen)}`;
  }
  return `${styleTag}\n${docHtml}`;
}

/**
 * Extracts all user manual style overrides (`<style data-ae-overrides="1">`) from a native
 * or `.ae-iframe-frame` bundle HTML artifact.
 */
export function extractStyleOverridesFromHtml(html: string): StyleOverrideRule[] {
  if (!html) {
    return [];
  }
  if (html.includes('ae-iframe-frame')) {
    const results: StyleOverrideRule[] = [];
    const re = new RegExp(IFRAME_FRAME_RE.source, 'gi');
    let m: RegExpExecArray | null;
    while ((m = re.exec(html)) !== null) {
      const openTag = m[1] ?? '';
      const body = m[2] ?? '';
      const frameId = extractAttrValue(openTag, 'data-ae-frame');
      try {
        const parsed = JSON.parse(body) as { html?: string };
        if (typeof parsed.html === 'string') {
          results.push(...extractRulesFromDoc(parsed.html, frameId));
        }
      } catch {
        // Ignore malformed JSON frame payloads.
      }
    }
    // Also capture any outer-level overrides if present.
    results.push(...extractRulesFromDoc(html, null));
    return results;
  }

  return extractRulesFromDoc(html, null);
}

/**
 * Preserves existing `<style data-ae-overrides="1">` user manual edits from `oldHtml`
 * when `nextHtml` omits the override tag (e.g., when an Agent regenerates HTML without
 * copying the override block). If `nextHtml` already includes a `data-ae-overrides="1"`
 * block, `nextHtml`'s explicit block is respected as-is.
 */
export function preserveStyleOverridesInHtml(
  oldHtml: string,
  nextHtml: string,
  options?: { targetFrameId?: string },
): { html: string; preservedCount: number } {
  if (!oldHtml || !nextHtml) {
    return { html: nextHtml, preservedCount: 0 };
  }

  if (oldHtml.includes('ae-iframe-frame') && nextHtml.includes('ae-iframe-frame')) {
    const oldTagsByFrame = new Map<string, { tag: string; count: number }>();
    const oldRe = new RegExp(IFRAME_FRAME_RE.source, 'gi');
    let om: RegExpExecArray | null;
    while ((om = oldRe.exec(oldHtml)) !== null) {
      const fid = extractAttrValue(om[1] ?? '', 'data-ae-frame');
      if (!fid) continue;
      if (options?.targetFrameId && fid !== options.targetFrameId) continue;
      try {
        const parsed = JSON.parse(om[2] ?? '') as { html?: string };
        if (typeof parsed.html !== 'string') continue;
        const styleMatch = parsed.html.match(OVERRIDE_STYLE_BLOCK_RE);
        if (styleMatch?.[0] && styleMatch[1]) {
          const count = Object.keys(parseStyleOverrideCss(styleMatch[1])).length;
          if (count > 0) {
            oldTagsByFrame.set(fid, { tag: styleMatch[0], count });
          }
        }
      } catch {
        // Ignore malformed frame JSON.
      }
    }

    if (oldTagsByFrame.size === 0) {
      return { html: nextHtml, preservedCount: 0 };
    }

    let preservedCount = 0;
    const nextRe = new RegExp(IFRAME_FRAME_RE.source, 'gi');
    const updated = nextHtml.replace(nextRe, (full, openTag: string, body: string, closeTag: string) => {
      const fid = extractAttrValue(openTag, 'data-ae-frame');
      if (!fid) return full;
      const oldEntry = oldTagsByFrame.get(fid);
      if (!oldEntry) return full;
      try {
        const parsed = JSON.parse(body) as { html?: string };
        if (typeof parsed.html !== 'string' || OVERRIDE_STYLE_BLOCK_RE.test(parsed.html)) {
          return full;
        }
        const mergedInner = injectStyleTagIntoDoc(parsed.html, oldEntry.tag);
        const encoded = JSON.stringify({ ...parsed, html: mergedInner }).replace(/</g, '\\u003c');
        preservedCount += oldEntry.count;
        return `${openTag}${encoded}${closeTag}`;
      } catch {
        return full;
      }
    });

    return { html: updated, preservedCount };
  }

  // Native HTML artifact
  if (OVERRIDE_STYLE_BLOCK_RE.test(nextHtml)) {
    return { html: nextHtml, preservedCount: 0 };
  }
  const oldMatch = oldHtml.match(OVERRIDE_STYLE_BLOCK_RE);
  if (!oldMatch?.[0] || !oldMatch[1]) {
    return { html: nextHtml, preservedCount: 0 };
  }
  const oldRules = parseStyleOverrideCss(oldMatch[1]);
  const ruleCount = Object.keys(oldRules).length;
  if (ruleCount === 0) {
    return { html: nextHtml, preservedCount: 0 };
  }
  const cleanTag = serializeStyleOverrideCss(oldRules);
  return {
    html: injectStyleTagIntoDoc(nextHtml, cleanTag),
    preservedCount: ruleCount,
  };
}
