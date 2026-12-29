import {
  AE_CANVAS_BRIDGE_FILENAME,
  VENDOR_LIB_CATALOG,
  extractDeclaredMotionLibs,
  isVendorMotionLibId,
  needsAeCanvasBridge,
} from '@antielement/shared';

function maskHtmlCommentsOutsideScripts(html: string): {
  masked: string;
  restore: (input: string) => string;
} {
  if (!html.includes('<!--')) {
    return { masked: html, restore: (s) => s };
  }
  const scripts: string[] = [];
  const comments: string[] = [];
  const scriptMasked = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, (block) => {
    const idx = scripts.push(block) - 1;
    return `__AE_VENDOR_SCRIPT_${idx}__`;
  });
  const commentMasked = scriptMasked.replace(/<!--[\s\S]*?-->/g, (comment) => {
    const idx = comments.push(comment) - 1;
    return `__AE_VENDOR_COMMENT_${idx}__`;
  });
  const unmaskedScripts = commentMasked.replace(
    /__AE_VENDOR_SCRIPT_(\d+)__/g,
    (_m, i) => scripts[Number(i)] ?? '',
  );
  return {
    masked: unmaskedScripts,
    restore: (input: string) =>
      input.replace(/__AE_VENDOR_COMMENT_(\d+)__/g, (_m, i) => comments[Number(i)] ?? ''),
  };
}

const BRIDGE_SCRIPT_TAG = `<script data-ae-canvas-bridge="1" src="./_vendor/${AE_CANVAS_BRIDGE_FILENAME}"></script>`;

/**
 * Normalizes `<script data-ae-lib="<id>">` tags to `./_vendor/<id>.js` and ensures
 * `<script data-ae-canvas-bridge="1" src="./_vendor/ae-canvas.js"></script>` is present
 * in `<head>` whenever `needsAeCanvasBridge(html)` is true (even when zero `data-ae-lib` tags exist).
 */
export function normalizeArtifactMotionHtml(html: string): string {
  if (!html) {
    return html;
  }
  const wantsBridge = needsAeCanvasBridge(html);
  const declaredLibs = extractDeclaredMotionLibs(html);
  if (!wantsBridge && declaredLibs.length === 0) {
    return html;
  }

  const { masked, restore } = maskHtmlCommentsOutsideScripts(html);

  // 1. Normalize declared `<script ... data-ae-lib="<id>" ...>...</script>` tags.
  let out = masked.replace(/<script\b([^>]*)>[\s\S]*?<\/script>/gi, (fullMatch, attrs: string) => {
    const libMatch = attrs.match(/\bdata-ae-lib\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i);
    if (!libMatch) {
      return fullMatch;
    }
    const rawId = (libMatch[1] ?? libMatch[2] ?? libMatch[3] ?? '').trim().toLowerCase();
    if (!isVendorMotionLibId(rawId)) {
      return fullMatch;
    }
    const entry = VENDOR_LIB_CATALOG[rawId];
    return `<script data-ae-lib="${entry.id}" src="./_vendor/${entry.fileName}"></script>`;
  });

  if (!wantsBridge) {
    return restore(out);
  }

  // 2. Remove any existing `data-ae-canvas-bridge` script tags so we place exactly one normalized
  // bridge tag in `<head>` ahead of all `data-ae-lib` and author scripts.
  out = out.replace(
    /[ \t]*<script\b[^>]*\bdata-ae-canvas-bridge\b[^>]*>[\s\S]*?<\/script>\r?\n?/gi,
    '',
  );

  const headOpenRe = /<head\b[^>]*>/i;
  const headMatch = headOpenRe.exec(out);
  if (headMatch) {
    const afterHeadIdx = headMatch.index + headMatch[0].length;
    const headCloseMatch = /<\/head>/i.exec(out.slice(afterHeadIdx));
    const headEndIdx = headCloseMatch ? afterHeadIdx + headCloseMatch.index : out.length;
    const headInner = out.slice(afterHeadIdx, headEndIdx);

    const staticFlagRe = /<script\b[^>]*\bdata-ae-static-flag\b[^>]*>[\s\S]*?<\/script>/i;
    const staticMatch = staticFlagRe.exec(headInner);
    if (staticMatch) {
      const insertAt = afterHeadIdx + staticMatch.index + staticMatch[0].length;
      out = `${out.slice(0, insertAt)}\n  ${BRIDGE_SCRIPT_TAG}${out.slice(insertAt)}`;
    } else {
      const firstScriptMatch = /<script\b/i.exec(headInner);
      if (firstScriptMatch) {
        const insertAt = afterHeadIdx + firstScriptMatch.index;
        out = `${out.slice(0, insertAt)}${BRIDGE_SCRIPT_TAG}\n  ${out.slice(insertAt)}`;
      } else {
        out = `${out.slice(0, afterHeadIdx)}\n  ${BRIDGE_SCRIPT_TAG}${out.slice(afterHeadIdx)}`;
      }
    }
    return restore(out);
  }

  const htmlOpenMatch = /<html\b[^>]*>/i.exec(out);
  if (htmlOpenMatch) {
    const insertAt = htmlOpenMatch.index + htmlOpenMatch[0].length;
    out = `${out.slice(0, insertAt)}\n<head>\n  ${BRIDGE_SCRIPT_TAG}\n</head>${out.slice(insertAt)}`;
    return restore(out);
  }

  const doctypeMatch = /^(\s*<!doctype[^>]*>\s*)/i.exec(out);
  if (doctypeMatch) {
    const insertAt = doctypeMatch[0].length;
    out = `${out.slice(0, insertAt)}<head>\n  ${BRIDGE_SCRIPT_TAG}\n</head>\n${out.slice(insertAt)}`;
    return restore(out);
  }

  return restore(`${BRIDGE_SCRIPT_TAG}\n${out}`);
}
