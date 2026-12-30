import type http from 'node:http';
import type { DaemonWsEvent, VendorMotionLibId } from '@antielement/shared';
import { getVendorLibScript, installVendorLib, listVendorLibs } from './vendorLibs.js';

export interface VendorLibRouteOptions {
  /** Optional injectable fetch implementation for Tier 2 vendor library installer (used in offline tests). */
  vendorFetchImpl?: typeof fetch;
  /** Optional SHA-256 override map for Tier 2 vendor library offline test fixtures. */
  vendorSha256Overrides?: Partial<Record<VendorMotionLibId, string>>;
}

interface VendorRouteContext {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  method: string;
  pathname: string;
  homeDir?: string;
  options: VendorLibRouteOptions;
  decodeSegment: (segment: string) => string;
  readJsonBody: (req: http.IncomingMessage) => Promise<Record<string, unknown>>;
  sendJson: (res: http.ServerResponse, status: number, body: unknown) => void;
  setCorsHeaders: (res: http.ServerResponse) => void;
  broadcast: (event: DaemonWsEvent) => void;
}

export async function tryHandleVendorLibRoute({
  req, res, method, pathname, homeDir, options,
  decodeSegment, readJsonBody, sendJson, setCorsHeaders, broadcast,
}: VendorRouteContext): Promise<boolean> {
  if (pathname === '/api/vendor-libs' && method === 'GET') {
    const vendorLibs = await listVendorLibs(homeDir, options.vendorSha256Overrides);
    sendJson(res, 200, { vendorLibs, libs: vendorLibs });
    return true;
  }

  if (pathname.startsWith('/api/vendor-libs/')) {
    const vParts = pathname.split('/').filter(Boolean);
    // GET /api/vendor-libs/:libId/script
    if (vParts.length === 4 && vParts[2] && vParts[3] === 'script' && method === 'GET') {
      const libId = decodeSegment(vParts[2]);
      const payload = await getVendorLibScript(libId, homeDir, options.vendorSha256Overrides);
      const rawIfNoneMatch = req.headers['if-none-match'];
      const ifNoneMatch = Array.isArray(rawIfNoneMatch) ? rawIfNoneMatch[0] : rawIfNoneMatch;
      if (ifNoneMatch && ifNoneMatch.trim() === payload.etag) {
        setCorsHeaders(res);
        res.writeHead(304, {
          ETag: payload.etag,
          'Cache-Control': 'public, max-age=3600, must-revalidate',
        });
        res.end();
        return true;
      }
      setCorsHeaders(res);
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Content-Length': payload.byteLength,
        ETag: payload.etag,
        'Cache-Control': 'public, max-age=3600, must-revalidate',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(payload.script);
      return true;
    }

    // POST /api/vendor-libs/:libId/install
    if (vParts.length === 4 && vParts[2] && vParts[3] === 'install' && method === 'POST') {
      const libId = decodeSegment(vParts[2]);
      const body = await readJsonBody(req);
      const projectIdParam =
        typeof body.projectId === 'string' && body.projectId.trim()
          ? body.projectId.trim()
          : undefined;
      const artifactIdParam =
        typeof body.artifactId === 'string' && body.artifactId.trim()
          ? body.artifactId.trim()
          : undefined;
      const installed = await installVendorLib(libId, {
        projectId: projectIdParam,
        artifactId: artifactIdParam,
        homeDir,
        fetchImpl: options.vendorFetchImpl,
        expectedSha256Override: options.vendorSha256Overrides?.[libId as VendorMotionLibId],
      });
      broadcast({
        type: 'vendorLibs.updated',
        libId: installed.lib.id,
        installed: installed.lib.installed,
        updatedAt: installed.updatedAt,
      });
      if (projectIdParam) {
        for (const backfilledId of installed.backfilledArtifacts) {
          broadcast({
            type: 'artifact.updated',
            projectId: projectIdParam,
            artifactId: backfilledId,
            updatedAt: installed.updatedAt,
          });
        }
      }
      sendJson(res, 200, {
        ...installed.lib,
        ok: true,
        lib: installed.lib,
        vendorLib: installed.lib,
        alreadyInstalled: installed.alreadyInstalled,
        backfilledArtifacts: installed.backfilledArtifacts,
        updatedAt: installed.updatedAt,
      });
      return true;
    }
  }
  return false;
}
