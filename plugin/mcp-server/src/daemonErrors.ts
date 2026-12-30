import type { DaemonInfo } from '@antielement/shared';

export class DaemonUnavailableError extends Error {
  readonly daemonInfo?: DaemonInfo;

  constructor(message: string, daemonInfo?: DaemonInfo) {
    super(message);
    this.name = 'DaemonUnavailableError';
    this.daemonInfo = daemonInfo;
  }
}

export class DaemonHttpError extends Error {
  readonly statusCode: number;
  readonly code?: string;
  readonly payload?: Record<string, unknown>;

  constructor(
    statusCode: number,
    message: string,
    options?: { code?: string; payload?: Record<string, unknown> },
  ) {
    super(message);
    this.name = 'DaemonHttpError';
    this.statusCode = statusCode;
    if (options?.code) {
      this.code = options.code;
    }
    if (options?.payload) {
      this.payload = options.payload;
    }
  }
}

export async function readDaemonHttpError(response: Response, pathName: string): Promise<DaemonHttpError> {
  let message = `Daemon ${pathName} returned HTTP ${response.status}.`;
  let code: string | undefined;
  let payload: Record<string, unknown> | undefined;
  try {
    const body = (await response.json()) as Record<string, unknown>;
    if (body && typeof body === 'object') {
      payload = body;
      if (typeof body.error === 'string' && body.error) {
        message = body.error;
      } else if (typeof body.message === 'string' && body.message) {
        message = body.message;
      }
      if (typeof body.code === 'string' && body.code) {
        code = body.code;
      }
    }
  } catch {
    // Ignore non-JSON error payloads.
  }
  return new DaemonHttpError(response.status, message, { code, payload });
}

function extractErrorCode(error: unknown): string | null {
  if (!error || typeof error !== 'object') {
    return null;
  }
  const direct = (error as { code?: unknown }).code;
  if (typeof direct === 'string' && direct) {
    return direct;
  }
  const cause = (error as { cause?: unknown }).cause;
  if (cause && typeof cause === 'object') {
    const nested = extractErrorCode(cause);
    if (nested) {
      return nested;
    }
  }
  return null;
}

/**
 * Returns true only when the fetch failure definitively occurred BEFORE the TCP connection
 * reached the Daemon (so the server could never have executed the request).
 */
export function isPreConnectFailure(error: unknown): boolean {
  const code = extractErrorCode(error);
  return (
    code === 'ECONNREFUSED' ||
    code === 'ENOTFOUND' ||
    code === 'EHOSTUNREACH' ||
    code === 'EAI_AGAIN'
  );
}
