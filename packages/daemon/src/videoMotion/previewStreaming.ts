import fsSync from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { resolveHyperframesRuntimeSource } from './engineDriver.js';
import { MOTION_RENDER_SNAPSHOTS_DIRNAME } from './storageAndLocks.js';

const PREVIEW_MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.vtt': 'text/vtt; charset=utf-8',
  '.srt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

export function setMotionPreviewCorsHeaders(res: http.ServerResponse): void {
  // Sealed preview iframes (sandbox="allow-scripts", no allow-same-origin) execute under
  // opaque Origin: null and require wildcard CORS + exposed Range headers for media scrubbing.
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Range, Content-Type, X-Antielement-Token',
  );
  res.setHeader(
    'Access-Control-Expose-Headers',
    'Accept-Ranges, Content-Range, Content-Length',
  );
}

/**
 * Serves `GET /api/video-motion/runtime/hyperframe.runtime.iife.js` for
 * `SealedIframePreviewAdapter`'s `runtimeUrl`.
 */
export function serveHyperframesRuntimeScript(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): void {
  setMotionPreviewCorsHeaders(res);
  const method = (req.method ?? 'GET').toUpperCase();
  const source = resolveHyperframesRuntimeSource();

  if (source.kind === 'file') {
    const stat = fsSync.statSync(source.filePath);
    res.writeHead(200, {
      'Content-Type': 'application/javascript; charset=utf-8',
      'Content-Length': stat.size,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    if (method === 'HEAD') {
      res.end();
      return;
    }
    fsSync.createReadStream(source.filePath).pipe(res);
    return;
  }

  const buf = Buffer.from(source.content, 'utf8');
  res.writeHead(200, {
    'Content-Type': 'application/javascript; charset=utf-8',
    'Content-Length': buf.byteLength,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  if (method === 'HEAD') {
    res.end();
    return;
  }
  res.end(buf);
}

/**
 * Path-traversal-safe static file & RFC 9110 `206 Partial Content` byte-range streamer
 * for `GET /api/projects/:projectId/artifacts/:artifactId/video-motion/preview/*`.
 */
export function serveMotionArtifactPreviewFile(params: {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  artifactDir: string;
  rawRelPath: string;
}): void {
  const { req, res, artifactDir, rawRelPath } = params;
  setMotionPreviewCorsHeaders(res);
  const method = (req.method ?? 'GET').toUpperCase();

  if (!rawRelPath || rawRelPath.includes('\0')) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }

  // Reject pre-normalized traversal attempts explicitly with 403
  const slashNorm = rawRelPath.replace(/\\/g, '/');
  const segments = slashNorm.split('/').filter(Boolean);
  if (
    segments.length === 0 ||
    segments.includes('..') ||
    segments[0] === MOTION_RENDER_SNAPSHOTS_DIRNAME
  ) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  let realBaseDir: string;
  try {
    realBaseDir = fsSync.realpathSync(artifactDir);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }

  const candidate = path.resolve(realBaseDir, ...segments);
  if (candidate !== realBaseDir && !candidate.startsWith(realBaseDir + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  if (!fsSync.existsSync(candidate)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }

  let realCandidate: string;
  try {
    realCandidate = fsSync.realpathSync(candidate);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  if (realCandidate !== realBaseDir && !realCandidate.startsWith(realBaseDir + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  const stat = fsSync.statSync(realCandidate);
  if (!stat.isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }

  const total = stat.size;
  const ext = path.extname(realCandidate).toLowerCase();
  const contentType = PREVIEW_MIME_TYPES[ext] ?? 'application/octet-stream';
  const rangeHeader = req.headers.range;

  if (typeof rangeHeader === 'string' && /^bytes=/i.test(rangeHeader)) {
    const spec = rangeHeader.replace(/^bytes=/i, '').split(',')[0]!.trim();
    const match = /^(\d*)-(\d*)$/.exec(spec);
    let start = 0;
    let end = Math.max(0, total - 1);
    let valid = Boolean(match) && (match![1] !== '' || match![2] !== '') && total > 0;

    if (valid && match) {
      if (match[1] === '') {
        const suffix = Number(match[2]);
        if (!Number.isFinite(suffix) || suffix <= 0) {
          valid = false;
        } else {
          start = Math.max(0, total - suffix);
          end = total - 1;
        }
      } else {
        start = Number(match[1]);
        end = match[2] === '' ? total - 1 : Math.min(total - 1, Number(match[2]));
        if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= total) {
          valid = false;
        }
      }
    }

    if (!valid) {
      res.writeHead(416, {
        'Content-Range': `bytes */${total}`,
        'Accept-Ranges': 'bytes',
      });
      res.end();
      return;
    }

    const chunkSize = end - start + 1;
    res.writeHead(206, {
      'Content-Type': contentType,
      'Accept-Ranges': 'bytes',
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Content-Length': chunkSize,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    if (method === 'HEAD') {
      res.end();
      return;
    }
    fsSync.createReadStream(realCandidate, { start, end }).pipe(res);
    return;
  }

  res.writeHead(200, {
    'Content-Type': contentType,
    'Accept-Ranges': 'bytes',
    'Content-Length': total,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  if (method === 'HEAD') {
    res.end();
    return;
  }
  fsSync.createReadStream(realCandidate).pipe(res);
}
