import fsSync from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { resolveHyperframesRuntimeSource } from './engineDriver.js';
import {
  sendMotionPreviewRejection,
  type MotionPreviewCorsMode,
} from './previewAuth.js';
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
  '.zip': 'application/zip',
};

const ALLOWED_ROOT_PREVIEW_FILES = new Set<string>(['index.html', 'hyperframes.json']);

const ALLOWED_COMPOSITIONS_EXTENSIONS = new Set<string>([
  '.html',
  '.htm',
  '.css',
  '.js',
  '.mjs',
  '.svg',
  '.json',
]);

const ALLOWED_ASSETS_EXTENSIONS = new Set<string>([
  '.mp4',
  '.webm',
  '.mov',
  '.wav',
  '.mp3',
  '.m4a',
  '.aac',
  '.ogg',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.svg',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.css',
  '.js',
  '.mjs',
  '.json',
  '.vtt',
  '.srt',
]);

const ALLOWED_RENDERS_EXTENSIONS = new Set<string>([
  '.mp4',
  '.webm',
  '.mov',
  '.gif',
  '.zip',
]);

const EXPLICITLY_FORBIDDEN_PREVIEW_FILENAMES = new Set<string>([
  'comments.json',
  'locks.json',
  'motion.vibit.json',
  'brief.md',
  'script.md',
  'storyboard.md',
]);

/**
 * Deny-by-default Motion preview relative-path allowlist:
 * - Root: `index.html`, `hyperframes.json` ONLY.
 * - Subdirectories: `compositions/**`, `assets/**`, `renders/**` with strict extension sets.
 * - Explicitly denies `comments.json`, `locks.json`, `motion.vibit.json`, `.render-snapshots/**`,
 *   `releases/**`, `BRIEF.md`/`SCRIPT.md`/`STORYBOARD.md`, `*-artifact.json`, `design-system/**`,
 *   traversal segments, and any hidden/dotfile segment.
 */
export function isAllowedMotionPreviewRelPath(
  rawRelPath: string,
): { allowed: true; segments: string[] } | { allowed: false } {
  if (!rawRelPath || rawRelPath.includes('\0')) {
    return { allowed: false };
  }
  const slashNorm = rawRelPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!slashNorm || slashNorm.endsWith('/')) {
    return { allowed: false };
  }
  const rawSegments = slashNorm.split('/');
  if (rawSegments.length === 0) {
    return { allowed: false };
  }

  for (const seg of rawSegments) {
    if (
      !seg ||
      seg === '.' ||
      seg === '..' ||
      seg.startsWith('.') ||
      seg === MOTION_RENDER_SNAPSHOTS_DIRNAME
    ) {
      return { allowed: false };
    }
  }

  const fileName = rawSegments[rawSegments.length - 1]!;
  const lowerFileName = fileName.toLowerCase();
  if (
    EXPLICITLY_FORBIDDEN_PREVIEW_FILENAMES.has(lowerFileName) ||
    lowerFileName.endsWith('-artifact.json')
  ) {
    return { allowed: false };
  }

  if (rawSegments.length === 1) {
    if (ALLOWED_ROOT_PREVIEW_FILES.has(fileName)) {
      return { allowed: true, segments: rawSegments };
    }
    return { allowed: false };
  }

  const topDir = rawSegments[0]!;
  const ext = path.posix.extname(lowerFileName);
  if (!ext) {
    return { allowed: false };
  }

  if (topDir === 'compositions' && ALLOWED_COMPOSITIONS_EXTENSIONS.has(ext)) {
    return { allowed: true, segments: rawSegments };
  }
  if (topDir === 'assets' && ALLOWED_ASSETS_EXTENSIONS.has(ext)) {
    return { allowed: true, segments: rawSegments };
  }
  if (topDir === 'renders' && ALLOWED_RENDERS_EXTENSIONS.has(ext)) {
    return { allowed: true, segments: rawSegments };
  }

  return { allowed: false };
}

export function setMotionPreviewCorsHeaders(
  res: http.ServerResponse,
  allowOrigin = '*',
): void {
  // Sealed preview iframes (sandbox="allow-scripts", no allow-same-origin) execute under
  // opaque Origin: null and require CORS + exposed Range headers for media scrubbing
  // ONLY after capability-token or Desktop session authentication succeeds.
  res.setHeader('Access-Control-Allow-Origin', allowOrigin);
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

function applyAuthorizedPreviewCors(
  res: http.ServerResponse,
  corsMode: MotionPreviewCorsMode,
  allowOrigin?: string,
): void {
  if (corsMode === 'wildcard') {
    setMotionPreviewCorsHeaders(res, '*');
  } else if (corsMode === 'reflect-origin' && allowOrigin) {
    setMotionPreviewCorsHeaders(res, allowOrigin);
  }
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
 * Path-traversal-safe, deny-by-default static file & RFC 9110 `206 Partial Content`
 * byte-range streamer for authorized Motion preview requests.
 */
export function serveMotionArtifactPreviewFile(params: {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  artifactDir: string;
  rawRelPath: string;
  corsMode?: MotionPreviewCorsMode;
  allowOrigin?: string;
}): void {
  const {
    req,
    res,
    artifactDir,
    rawRelPath,
    corsMode = 'none',
    allowOrigin,
  } = params;
  const method = (req.method ?? 'GET').toUpperCase();

  const allowCheck = isAllowedMotionPreviewRelPath(rawRelPath);
  if (!allowCheck.allowed) {
    sendMotionPreviewRejection(
      res,
      403,
      'Forbidden: file path is not permitted on motion preview.',
      method,
    );
    return;
  }
  const { segments } = allowCheck;

  if (method === 'OPTIONS') {
    applyAuthorizedPreviewCors(res, corsMode, allowOrigin);
    res.writeHead(204, {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end();
    return;
  }

  let realBaseDir: string;
  try {
    realBaseDir = fsSync.realpathSync(artifactDir);
  } catch {
    applyAuthorizedPreviewCors(res, corsMode, allowOrigin);
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(method === 'HEAD' ? undefined : 'Not found');
    return;
  }

  const candidate = path.resolve(realBaseDir, ...segments);
  if (candidate !== realBaseDir && !candidate.startsWith(realBaseDir + path.sep)) {
    sendMotionPreviewRejection(res, 403, 'Forbidden', method);
    return;
  }

  if (!fsSync.existsSync(candidate)) {
    applyAuthorizedPreviewCors(res, corsMode, allowOrigin);
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(method === 'HEAD' ? undefined : 'Not found');
    return;
  }

  let realCandidate: string;
  try {
    realCandidate = fsSync.realpathSync(candidate);
  } catch {
    applyAuthorizedPreviewCors(res, corsMode, allowOrigin);
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(method === 'HEAD' ? undefined : 'Not found');
    return;
  }
  if (realCandidate !== realBaseDir && !realCandidate.startsWith(realBaseDir + path.sep)) {
    sendMotionPreviewRejection(res, 403, 'Forbidden', method);
    return;
  }

  // Re-validate realpath-resolved relative path to defeat intra-artifact symlinks to forbidden files
  const resolvedRelPath = path.relative(realBaseDir, realCandidate).split(path.sep).join('/');
  if (!isAllowedMotionPreviewRelPath(resolvedRelPath).allowed) {
    sendMotionPreviewRejection(res, 403, 'Forbidden', method);
    return;
  }

  const stat = fsSync.statSync(realCandidate);
  if (!stat.isFile()) {
    applyAuthorizedPreviewCors(res, corsMode, allowOrigin);
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(method === 'HEAD' ? undefined : 'Not found');
    return;
  }

  applyAuthorizedPreviewCors(res, corsMode, allowOrigin);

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
