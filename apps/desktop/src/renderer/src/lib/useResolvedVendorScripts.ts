import { useEffect, useMemo, useState } from 'react';
import {
  extractDeclaredMotionLibs,
  type VendorMotionLibId,
} from '@antielement/shared';
import {
  peekCachedVendorScript,
  resolveVendorScriptsForHtml,
} from './vendorScriptCache';

const EMPTY_VENDOR_SCRIPTS: Record<string, string> = Object.freeze({});

export function extractAllMotionLibsFromHtml(html: string): VendorMotionLibId[] {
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
        // Ignore malformed bundle JSON.
      }
    }
  }
  return libs;
}

function readSyncCachedScripts(
  baseUrl: string | undefined,
  declaredLibs: readonly VendorMotionLibId[],
): { scripts: Record<string, string>; allHit: boolean } {
  if (!baseUrl || declaredLibs.length === 0) {
    return { scripts: EMPTY_VENDOR_SCRIPTS, allHit: true };
  }
  const out: Record<string, string> = {};
  let allHit = true;
  for (const libId of declaredLibs) {
    const cached = peekCachedVendorScript(baseUrl, libId);
    if (typeof cached === 'string' && cached.length > 0) {
      out[libId] = cached;
    } else {
      allHit = false;
    }
  }
  return {
    scripts: Object.keys(out).length > 0 ? out : EMPTY_VENDOR_SCRIPTS,
    allHit,
  };
}

export interface UseResolvedVendorScriptsOptions {
  daemonBaseUrl?: string;
  daemonSessionToken?: string;
  html: string;
  enabled?: boolean;
  refreshNonce?: number;
}

export function useResolvedVendorScripts({
  daemonBaseUrl,
  daemonSessionToken,
  html,
  enabled = true,
  refreshNonce = 0,
}: UseResolvedVendorScriptsOptions): {
  vendorScripts: Record<string, string>;
  vendorScriptsReady: boolean;
} {
  const declaredLibs = useMemo(
    () => (enabled && html ? extractAllMotionLibsFromHtml(html) : []),
    [enabled, html],
  );
  const declaredKey = declaredLibs.join(',');
  const syncLookup = useMemo(
    () => readSyncCachedScripts(daemonBaseUrl, declaredLibs),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [daemonBaseUrl, declaredKey, refreshNonce],
  );

  const needsAsyncFetch = Boolean(
    enabled && daemonBaseUrl && declaredLibs.length > 0 && !syncLookup.allHit,
  );

  const [asyncState, setAsyncState] = useState<{
    key: string;
    scripts: Record<string, string>;
  } | null>(null);

  const requestKey = `${daemonBaseUrl ?? ''}|${declaredKey}|${refreshNonce}`;

  useEffect(() => {
    if (!needsAsyncFetch || !daemonBaseUrl) {
      return;
    }
    let cancelled = false;
    void resolveVendorScriptsForHtml(daemonBaseUrl, html, daemonSessionToken)
      .then((resolved) => {
        if (cancelled) return;
        setAsyncState({
          key: requestKey,
          scripts: Object.keys(resolved).length > 0 ? resolved : EMPTY_VENDOR_SCRIPTS,
        });
      })
      .catch(() => {
        if (cancelled) return;
        setAsyncState({ key: requestKey, scripts: EMPTY_VENDOR_SCRIPTS });
      });
    return () => {
      cancelled = true;
    };
  }, [needsAsyncFetch, daemonBaseUrl, daemonSessionToken, html, requestKey]);

  if (!enabled || !daemonBaseUrl || declaredLibs.length === 0) {
    return { vendorScripts: EMPTY_VENDOR_SCRIPTS, vendorScriptsReady: true };
  }
  if (syncLookup.allHit) {
    return { vendorScripts: syncLookup.scripts, vendorScriptsReady: true };
  }
  if (asyncState && asyncState.key === requestKey) {
    return { vendorScripts: asyncState.scripts, vendorScriptsReady: true };
  }
  return { vendorScripts: syncLookup.scripts, vendorScriptsReady: false };
}
