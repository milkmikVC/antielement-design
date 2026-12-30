import {
  AE_CANVAS_BRIDGE_SCRIPT_ID,
  buildAeCanvasBridgeScript,
  extractDeclaredMotionLibs,
  isVendorMotionLibId,
  needsAeCanvasBridge,
  type VendorMotionLibId,
  type VendorScriptEndpointId,
} from '@antielement/shared';

const scriptCache = new Map<string, string>();
const inFlightRequests = new Map<string, Promise<string | null>>();

function normalizeBaseUrl(baseUrl: string): string {
  return (baseUrl || '').trim().replace(/\/+$/, '');
}

function escapeInlineScriptBody(code: string): string {
  return code.replace(/<\/script/gi, '<\\/script');
}

export function peekCachedVendorScript(
  baseUrl: string,
  libId: VendorScriptEndpointId | string,
): string | undefined {
  const cleanBase = normalizeBaseUrl(baseUrl);
  return cleanBase && libId ? scriptCache.get(`${cleanBase}|${libId}`) : undefined;
}

export function invalidateVendorScriptCache(libId?: VendorScriptEndpointId | string): void {
  if (!libId) {
    scriptCache.clear();
    inFlightRequests.clear();
    return;
  }
  const suffix = `|${libId}`;
  for (const key of [...scriptCache.keys()]) {
    if (key.endsWith(suffix)) scriptCache.delete(key);
  }
  for (const key of [...inFlightRequests.keys()]) {
    if (key.endsWith(suffix)) inFlightRequests.delete(key);
  }
}

export async function fetchVendorScript(
  baseUrl: string,
  libId: VendorScriptEndpointId,
  sessionToken?: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<string | null> {
  const cleanBase = normalizeBaseUrl(baseUrl);
  if (!cleanBase || !libId) return null;

  const cacheKey = `${cleanBase}|${libId}`;
  const cached = scriptCache.get(cacheKey);
  if (cached !== undefined) return cached;

  const existing = inFlightRequests.get(cacheKey);
  if (existing) return existing;

  const url = `${cleanBase}/api/vendor-libs/${encodeURIComponent(libId)}/script`;
  const trimmedToken = sessionToken?.trim();
  const init: RequestInit = trimmedToken ? { headers: { 'X-Antielement-Token': trimmedToken } } : {};

  const request = (async (): Promise<string | null> => {
    const response = await fetchImpl(url, init);
    if (response.status === 404) return null;
    if (!response.ok) {
      throw new Error(`Failed to fetch vendor script "${libId}" (HTTP ${response.status}).`);
    }
    const scriptText = await response.text();
    scriptCache.set(cacheKey, scriptText);
    return scriptText;
  })();

  inFlightRequests.set(cacheKey, request);
  try {
    return await request;
  } finally {
    if (inFlightRequests.get(cacheKey) === request) inFlightRequests.delete(cacheKey);
  }
}

function extractAllDeclaredMotionLibs(html: string): VendorMotionLibId[] {
  if (!html) return [];
  const libs = extractDeclaredMotionLibs(html);
  const seen = new Set<VendorMotionLibId>(libs);
  if (html.includes('ae-iframe-frame')) {
    const frameRe =
      /<script\b[^>]*class=["'][^"']*\bae-iframe-frame\b[^"']*["'][^>]*>([\s\S]*?)<\/script>/gi;
    let match: RegExpExecArray | null;
    while ((match = frameRe.exec(html)) !== null) {
      try {
        const parsed = JSON.parse(match[1] ?? '') as { html?: string };
        if (typeof parsed.html === 'string' && parsed.html) {
          for (const id of extractDeclaredMotionLibs(parsed.html)) {
            if (!seen.has(id)) {
              seen.add(id);
              libs.push(id);
            }
          }
        }
      } catch {
        // Ignore malformed bundle frame JSON.
      }
    }
  }
  return libs;
}

export async function resolveVendorScriptsForHtml(
  baseUrl: string,
  html: string,
  sessionToken?: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<Record<string, string>> {
  const cleanBase = normalizeBaseUrl(baseUrl);
  const declared = extractAllDeclaredMotionLibs(html);
  if (!cleanBase || declared.length === 0) return {};

  const entries = await Promise.all(
    declared.map(async (libId): Promise<[VendorMotionLibId, string | null]> => {
      try {
        return [libId, await fetchVendorScript(cleanBase, libId, sessionToken, fetchImpl)];
      } catch {
        return [libId, null];
      }
    }),
  );

  const resolved: Record<string, string> = {};
  for (const [libId, body] of entries) {
    if (typeof body === 'string' && body.length > 0) resolved[libId] = body;
  }
  return resolved;
}

function injectTagAtDocumentTop(html: string, tagHtml: string): string {
  const headMatch = /<head\b[^>]*>/i.exec(html) ?? /<html\b[^>]*>/i.exec(html);
  if (headMatch) {
    const idx = headMatch.index + headMatch[0].length;
    return `${html.slice(0, idx)}${tagHtml}${html.slice(idx)}`;
  }
  const firstScript = /<script\b/i.exec(html);
  return firstScript
    ? `${html.slice(0, firstScript.index)}${tagHtml}${html.slice(firstScript.index)}`
    : `${tagHtml}${html}`;
}

export function inlineVendorScriptsForStandaloneHtml(
  html: string,
  vendorScriptsMap?: Record<string, string> | null,
): string {
  if (!html) return html;
  const scripts = vendorScriptsMap ?? {};
  const bridgeRaw = scripts[AE_CANVAS_BRIDGE_SCRIPT_ID] || buildAeCanvasBridgeScript();
  const bridgeInline = `<script data-ae-canvas-bridge="1">${escapeInlineScriptBody(bridgeRaw)}</script>`;

  let hadBridgeTag = false;
  let out = html.replace(/<script\b[^>]*\bdata-ae-canvas-bridge\b[^>]*>[\s\S]*?<\/script>/gi, () => {
    hadBridgeTag = true;
    return bridgeInline;
  });
  if (!hadBridgeTag && needsAeCanvasBridge(out)) {
    out = injectTagAtDocumentTop(out, bridgeInline);
  }

  const libTagRe =
    /<script\b([^>]*)\bdata-ae-lib\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))([^>]*)>[\s\S]*?<\/script>/gi;
  out = out.replace(libTagRe, (full, _before, q1, q2, q3) => {
    const rawId = String(q1 ?? q2 ?? q3 ?? '').trim().toLowerCase();
    const libBody = isVendorMotionLibId(rawId) ? scripts[rawId] : undefined;
    return typeof libBody === 'string' && libBody.length > 0
      ? `<script data-ae-lib="${rawId}">${escapeInlineScriptBody(libBody)}</script>`
      : full;
  });

  if (out.includes('ae-iframe-frame')) {
    const frameRe =
      /(<script\b[^>]*class=["'][^"']*\bae-iframe-frame\b[^"']*["'][^>]*>)([\s\S]*?)(<\/script>)/gi;
    out = out.replace(frameRe, (full, openTag, jsonBody, closeTag) => {
      try {
        const parsed = JSON.parse(String(jsonBody)) as { html?: string } & Record<string, unknown>;
        if (typeof parsed.html !== 'string' || !parsed.html) return full;
        const nextInner = inlineVendorScriptsForStandaloneHtml(parsed.html, scripts);
        return nextInner === parsed.html
          ? full
          : `${openTag}${JSON.stringify({ ...parsed, html: nextInner }).replace(/</g, '\\u003c')}${closeTag}`;
      } catch {
        return full;
      }
    });
  }
  return out;
}
