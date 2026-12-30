import crypto from 'node:crypto';
import type http from 'node:http';
import { getVideoMotionArtifactApiPrefix } from '@antielement/shared';
import {
  assertSafeIdOrThrow,
  readManifestOrThrow,
  StoreError,
} from '../store/shared.js';

export const DEFAULT_MOTION_PREVIEW_TOKEN_TTL_MS = 30 * 60 * 1000;

export type MotionPreviewTokenVerification =
  | { valid: true; expiresAtMs: number }
  | {
      valid: false;
      reason: 'missing_token' | 'malformed_token' | 'invalid_signature' | 'expired_token';
    };

export interface MotionPreviewTokenSigner {
  readonly ttlMs: number;
  mintToken(params: {
    projectId: string;
    artifactId: string;
    nowMs?: number;
    ttlMs?: number;
  }): { token: string; expiresAtMs: number };
  verifyToken(
    token: string | null | undefined,
    params: {
      projectId: string;
      artifactId: string;
      nowMs?: number;
    },
  ): MotionPreviewTokenVerification;
}

const TOKEN_FORMAT_RE = /^v1\.(\d{1,16})\.([A-Za-z0-9_-]{43})$/;

function buildCanonicalSigningInput(
  projectId: string,
  artifactId: string,
  expiresAtMs: number,
): string {
  return `v1\0${projectId.length}:${projectId}\0${artifactId.length}:${artifactId}\0${expiresAtMs}`;
}

export function createMotionPreviewTokenSigner(options?: {
  secret?: Buffer;
  ttlMs?: number;
  now?: () => number;
}): MotionPreviewTokenSigner {
  const secret = options?.secret ?? crypto.randomBytes(32);
  if (secret.byteLength < 32) {
    throw new Error('Motion preview HMAC secret must be at least 32 bytes.');
  }
  const defaultTtlMs = Math.max(1, options?.ttlMs ?? DEFAULT_MOTION_PREVIEW_TOKEN_TTL_MS);
  const nowFn = options?.now ?? (() => Date.now());

  const computeMacBase64Url = (
    projectId: string,
    artifactId: string,
    expiresAtMs: number,
  ): string =>
    crypto
      .createHmac('sha256', secret)
      .update(buildCanonicalSigningInput(projectId, artifactId, expiresAtMs), 'utf8')
      .digest('base64url');

  return {
    ttlMs: defaultTtlMs,
    mintToken(params) {
      const nowMs = params.nowMs ?? nowFn();
      const ttlMs = params.ttlMs ?? defaultTtlMs;
      const expiresAtMs = Math.round(nowMs + ttlMs);
      const sig = computeMacBase64Url(params.projectId, params.artifactId, expiresAtMs);
      return {
        token: `v1.${expiresAtMs}.${sig}`,
        expiresAtMs,
      };
    },
    verifyToken(token, params) {
      if (typeof token !== 'string' || token.trim().length === 0) {
        return { valid: false, reason: 'missing_token' };
      }
      const match = TOKEN_FORMAT_RE.exec(token.trim());
      if (!match) {
        return { valid: false, reason: 'malformed_token' };
      }
      const expiresAtMs = Number(match[1]);
      if (!Number.isSafeInteger(expiresAtMs) || expiresAtMs <= 0) {
        return { valid: false, reason: 'malformed_token' };
      }
      const suppliedSig = Buffer.from(match[2]!, 'utf8');
      const expectedSig = Buffer.from(
        computeMacBase64Url(params.projectId, params.artifactId, expiresAtMs),
        'utf8',
      );
      if (
        suppliedSig.byteLength !== expectedSig.byteLength ||
        !crypto.timingSafeEqual(suppliedSig, expectedSig)
      ) {
        return { valid: false, reason: 'invalid_signature' };
      }
      const nowMs = params.nowMs ?? nowFn();
      if (nowMs >= expiresAtMs) {
        return { valid: false, reason: 'expired_token' };
      }
      return { valid: true, expiresAtMs };
    },
  };
}

let defaultProcessPreviewSigner: MotionPreviewTokenSigner | null = null;

export function getDefaultMotionPreviewTokenSigner(): MotionPreviewTokenSigner {
  if (!defaultProcessPreviewSigner) {
    defaultProcessPreviewSigner = createMotionPreviewTokenSigner();
  }
  return defaultProcessPreviewSigner;
}

export function buildSignedMotionPreviewBaseUrl(params: {
  baseUrl: string;
  projectId: string;
  artifactId: string;
  previewToken: string;
}): string {
  const cleanBase = params.baseUrl.replace(/\/+$/, '');
  const prefix = getVideoMotionArtifactApiPrefix(params.projectId, params.artifactId);
  return `${cleanBase}${prefix}/preview-s/${encodeURIComponent(params.previewToken)}/`;
}

export function isMotionArtifactPreviewPathname(pathname: string): boolean {
  const parts = pathname.split('/').filter(Boolean);
  return (
    parts.length >= 7 &&
    parts[0] === 'api' &&
    parts[1] === 'projects' &&
    parts[3] === 'artifacts' &&
    parts[5] === 'video-motion' &&
    (parts[6] === 'preview' || parts[6] === 'preview-s')
  );
}

export type MotionPreviewCorsMode = 'wildcard' | 'reflect-origin' | 'none';

export type MotionPreviewAuthDecision =
  | {
      allowed: true;
      corsMode: MotionPreviewCorsMode;
      allowOrigin?: string;
    }
  | {
      allowed: false;
      statusCode: 401 | 403 | 405;
      message: string;
    };

export function authorizeMotionPreviewRequest(params: {
  method: string;
  variant: 'preview' | 'preview-s';
  pathToken?: string;
  url: URL;
  reqHeaders: http.IncomingHttpHeaders;
  rawOrigin?: string;
  hasValidSessionToken: boolean;
  isTrustedStudioOrigin: boolean;
  projectId: string;
  artifactId: string;
  signer: MotionPreviewTokenSigner;
}): MotionPreviewAuthDecision {
  const method = params.method.toUpperCase();
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
    return {
      allowed: false,
      statusCode: 405,
      message: 'Method not allowed on motion preview endpoint.',
    };
  }

  if (params.variant === 'preview-s') {
    if (!params.pathToken || !params.pathToken.trim()) {
      return {
        allowed: false,
        statusCode: 401,
        message: 'Missing motion preview capability token.',
      };
    }
    const verified = params.signer.verifyToken(params.pathToken, {
      projectId: params.projectId,
      artifactId: params.artifactId,
    });
    if (!verified.valid) {
      return {
        allowed: false,
        statusCode: 403,
        message:
          verified.reason === 'expired_token'
            ? 'Motion preview capability token has expired.'
            : 'Invalid motion preview capability token.',
      };
    }
    return { allowed: true, corsMode: 'wildcard' };
  }

  // variant === 'preview'
  if (params.url.searchParams.has('token')) {
    const queryToken = params.url.searchParams.get('token') ?? '';
    const verified = params.signer.verifyToken(queryToken, {
      projectId: params.projectId,
      artifactId: params.artifactId,
    });
    if (!verified.valid) {
      return {
        allowed: false,
        statusCode: 403,
        message:
          verified.reason === 'expired_token'
            ? 'Motion preview capability token has expired.'
            : 'Invalid motion preview capability token.',
      };
    }
    return { allowed: true, corsMode: 'wildcard' };
  }

  const trimmedOrigin = params.rawOrigin?.trim() ?? '';

  if (method === 'OPTIONS') {
    const rawReqHeaders = params.reqHeaders['access-control-request-headers'];
    const reqHeadersStr = Array.isArray(rawReqHeaders)
      ? rawReqHeaders.join(',')
      : rawReqHeaders ?? '';
    const requestsSessionToken = reqHeadersStr
      .toLowerCase()
      .split(',')
      .map((h) => h.trim())
      .includes('x-antielement-token');
    if (
      requestsSessionToken &&
      (params.isTrustedStudioOrigin || trimmedOrigin === 'null')
    ) {
      return trimmedOrigin
        ? { allowed: true, corsMode: 'reflect-origin', allowOrigin: trimmedOrigin }
        : { allowed: true, corsMode: 'none' };
    }
    return {
      allowed: false,
      statusCode: 403,
      message: 'Unauthorized cross-origin motion preview preflight.',
    };
  }

  if (params.hasValidSessionToken) {
    return trimmedOrigin
      ? { allowed: true, corsMode: 'reflect-origin', allowOrigin: trimmedOrigin }
      : { allowed: true, corsMode: 'none' };
  }

  if (!trimmedOrigin) {
    return { allowed: true, corsMode: 'none' };
  }

  return {
    allowed: false,
    statusCode: 401,
    message: 'Motion preview requires a valid capability token or Desktop session token.',
  };
}

export async function assertMotionPreviewArtifactKindAllowed(params: {
  projectId: string;
  artifactId: string;
  homeDir?: string;
}): Promise<void> {
  assertSafeIdOrThrow(params.projectId, 'projectId');
  assertSafeIdOrThrow(params.artifactId, 'artifactId');
  const manifest = await readManifestOrThrow(params.projectId, params.homeDir);
  const meta = manifest.artifacts.find((a) => a.id === params.artifactId);
  if (!meta) {
    throw new StoreError(
      404,
      `Artifact "${params.artifactId}" not found in project "${params.projectId}".`,
    );
  }
  if (meta.archived === true) {
    throw new StoreError(
      403 as 400,
      `Motion artifact "${params.artifactId}" is archived and cannot be previewed.`,
      'ARTIFACT_ARCHIVED',
    );
  }
  if (meta.kind !== 'motion') {
    throw new StoreError(
      403 as 400,
      `Artifact "${params.artifactId}" has kind "${String(meta.kind ?? 'design')}" (only kind="motion" is accessible via motion preview).`,
      'FORBIDDEN_ARTIFACT_KIND',
    );
  }
}

export function sendMotionPreviewRejection(
  res: http.ServerResponse,
  statusCode: number,
  message: string,
  method = 'GET',
): void {
  res.removeHeader('Access-Control-Allow-Origin');
  res.removeHeader('Access-Control-Allow-Methods');
  res.removeHeader('Access-Control-Allow-Headers');
  res.removeHeader('Access-Control-Expose-Headers');
  const upper = method.toUpperCase();
  if (upper === 'HEAD' || upper === 'OPTIONS') {
    res.writeHead(statusCode, {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end();
    return;
  }
  const payload = JSON.stringify({ error: message });
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(payload);
}
