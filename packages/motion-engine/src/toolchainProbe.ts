import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const REQUIRED_FFMPEG_ENCODERS = [
  'libx264',
  'libvpx-vp9',
  'prores_ks',
  'aac',
  'pcm_s24le',
] as const;

export const REQUIRED_FFMPEG_DECODERS = ['libvpx-vp9'] as const;

const KNOWN_HARDWARE_ENCODERS = [
  'h264_videotoolbox',
  'hevc_videotoolbox',
  'prores_videotoolbox',
  'h264_nvenc',
  'hevc_nvenc',
  'h264_qsv',
  'h264_amf',
  'h264_vaapi',
] as const;

export interface FfmpegProbeDetails {
  ok: boolean;
  executablePath: string;
  version?: string;
  sizeBytes?: number;
  encoders: Set<string>;
  decoders: Set<string>;
  missingRequiredCodecs: string[];
  hardwareAcceleration: string[];
  buildconfText?: string;
  error?: string;
}

export interface BinaryProbeDetails {
  ok: boolean;
  executablePath: string;
  version?: string;
  sizeBytes?: number;
  appBundlePath?: string;
  error?: string;
}

export async function computeFileSha256(filePath: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fsSync.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

export async function verifyExecutableFile(
  filePath: string,
  platform: NodeJS.Platform = process.platform,
): Promise<{ ok: boolean; sizeBytes?: number; error?: string }> {
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) return { ok: false, error: `Not a regular file: ${filePath}` };
    if (platform !== 'win32') await fs.access(filePath, fsSync.constants.X_OK);
    return { ok: true, sizeBytes: stat.size };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Validates macOS headless browser placement (Stage 0.5 Finding #6):
 * - Rejects bare Mach-O symlinks outside `.app/Contents/MacOS/` that crash under Seatbelt.
 * - Allows full `.app/Contents/MacOS/<Browser>` bundles (with valid `Contents/Info.plist`).
 * - Allows standalone Google Chrome for Testing `chrome-headless-shell` binaries (verified
 *   empirically on darwin-arm64 with `@hyperframes/producer` without Seatbelt `.app` traps).
 */
export async function validateMacOsBrowserBundle(
  executablePath: string,
  platform: NodeJS.Platform = process.platform,
): Promise<{ ok: boolean; appBundlePath?: string; versionFromPlist?: string; error?: string }> {
  if (platform !== 'darwin') return { ok: true };

  const normalized = path.resolve(executablePath);
  const appMarker = `.app${path.sep}Contents${path.sep}MacOS${path.sep}`;
  const markerIndex = normalized.indexOf(appMarker);

  try {
    const lstat = await fs.lstat(normalized);
    if (markerIndex === -1) {
      if (lstat.isSymbolicLink()) {
        const realTarget = await fs.realpath(normalized).catch(() => '');
        if (realTarget.includes(appMarker)) {
          return {
            ok: false,
            error: `Bare Mach-O symlink outside macOS .app bundle is forbidden by Seatbelt: ${normalized} -> ${realTarget}. Symlink or extract the entire .app bundle directory instead.`,
          };
        }
      }
      const realResolved = lstat.isSymbolicLink()
        ? await fs.realpath(normalized).catch(() => normalized)
        : normalized;
      if (
        path.basename(normalized).toLowerCase() === 'chrome-headless-shell' &&
        path.basename(realResolved).toLowerCase() === 'chrome-headless-shell'
      ) {
        return { ok: true };
      }
      return {
        ok: false,
        error: `macOS browser executable must reside inside a valid .app/Contents/MacOS/ bundle (or be standalone chrome-headless-shell): ${normalized}`,
      };
    }

    const appBundlePath = normalized.slice(0, markerIndex + 4);
    const infoPlistPath = path.join(appBundlePath, 'Contents', 'Info.plist');
    const plistText = await fs.readFile(infoPlistPath, 'utf8').catch(() => null);
    if (!plistText) {
      return {
        ok: false,
        appBundlePath,
        error: `Invalid macOS .app bundle (missing Contents/Info.plist): ${appBundlePath}`,
      };
    }
    const versionMatch = plistText.match(
      /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/,
    );
    return { ok: true, appBundlePath, versionFromPlist: versionMatch?.[1]?.trim() };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

function parseCodecNames(output: string): Set<string> {
  const codecs = new Set<string>();
  const linePattern = /^\s*[VASD.][A-Z.]{5}\s+([a-zA-Z0-9_-]+)(?:\s|$)/;
  for (const line of output.split(/\r?\n/)) {
    const match = linePattern.exec(line);
    if (match?.[1]) codecs.add(match[1]);
  }
  return codecs;
}

function parseFirstLineVersion(output: string): string | undefined {
  const first = output.split(/\r?\n/).find((l) => l.trim().length > 0)?.trim();
  if (!first) return undefined;
  const ffMatch = first.match(/^ff(?:mpeg|probe)\s+version\s+([^\s]+)/i);
  return ffMatch?.[1] ?? first.slice(0, 120);
}

export async function probeFfmpegBinary(
  executablePath: string,
  options: { verifyCodecs?: boolean; platform?: NodeJS.Platform } = {},
): Promise<FfmpegProbeDetails> {
  const resolved = path.resolve(executablePath);
  const platform = options.platform ?? process.platform;
  const verifyCodecs = options.verifyCodecs !== false;
  const execCheck = await verifyExecutableFile(resolved, platform);
  if (!execCheck.ok) {
    return {
      ok: false,
      executablePath: resolved,
      encoders: new Set(),
      decoders: new Set(),
      missingRequiredCodecs: [...REQUIRED_FFMPEG_ENCODERS],
      hardwareAcceleration: [],
      error: execCheck.error,
    };
  }

  try {
    const [versionRes, encodersRes, decodersRes, buildconfRes] = await Promise.all([
      execFileAsync(resolved, ['-version'], { timeout: 10_000, maxBuffer: 4 * 1024 * 1024 }),
      execFileAsync(resolved, ['-hide_banner', '-encoders'], { timeout: 10_000, maxBuffer: 8 * 1024 * 1024 }),
      execFileAsync(resolved, ['-hide_banner', '-decoders'], { timeout: 10_000, maxBuffer: 8 * 1024 * 1024 }),
      execFileAsync(resolved, ['-hide_banner', '-buildconf'], { timeout: 10_000, maxBuffer: 4 * 1024 * 1024 }).catch(
        () => ({ stdout: '' }),
      ),
    ]);

    const encoders = parseCodecNames(encodersRes.stdout);
    const decoders = parseCodecNames(decodersRes.stdout);
    const missingRequiredCodecs: string[] = [];

    if (verifyCodecs) {
      for (const enc of REQUIRED_FFMPEG_ENCODERS) {
        if (!encoders.has(enc)) missingRequiredCodecs.push(enc);
      }
      for (const dec of REQUIRED_FFMPEG_DECODERS) {
        if (!decoders.has(dec)) missingRequiredCodecs.push(`decoder:${dec}`);
      }
    }

    return {
      ok: missingRequiredCodecs.length === 0,
      executablePath: resolved,
      version: parseFirstLineVersion(versionRes.stdout),
      sizeBytes: execCheck.sizeBytes,
      encoders,
      decoders,
      missingRequiredCodecs,
      hardwareAcceleration: KNOWN_HARDWARE_ENCODERS.filter((enc) => encoders.has(enc)),
      buildconfText: `${versionRes.stdout.trim()}\n\n${buildconfRes.stdout.trim()}`.trim(),
      ...(missingRequiredCodecs.length > 0
        ? { error: `FFmpeg at ${resolved} is missing required codecs: ${missingRequiredCodecs.join(', ')}` }
        : {}),
    };
  } catch (err) {
    return {
      ok: false,
      executablePath: resolved,
      sizeBytes: execCheck.sizeBytes,
      encoders: new Set(),
      decoders: new Set(),
      missingRequiredCodecs: [...REQUIRED_FFMPEG_ENCODERS],
      hardwareAcceleration: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function probeFfprobeBinary(
  executablePath: string,
  options: { platform?: NodeJS.Platform } = {},
): Promise<BinaryProbeDetails> {
  const resolved = path.resolve(executablePath);
  const execCheck = await verifyExecutableFile(resolved, options.platform ?? process.platform);
  if (!execCheck.ok) return { ok: false, executablePath: resolved, error: execCheck.error };

  try {
    const versionRes = await execFileAsync(resolved, ['-version'], {
      timeout: 10_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    return {
      ok: true,
      executablePath: resolved,
      version: parseFirstLineVersion(versionRes.stdout),
      sizeBytes: execCheck.sizeBytes,
    };
  } catch (err) {
    return {
      ok: false,
      executablePath: resolved,
      sizeBytes: execCheck.sizeBytes,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function probeBrowserBinary(
  executablePath: string,
  options: { platform?: NodeJS.Platform } = {},
): Promise<BinaryProbeDetails> {
  const resolved = path.resolve(executablePath);
  const platform = options.platform ?? process.platform;
  const bundleCheck = await validateMacOsBrowserBundle(resolved, platform);
  if (!bundleCheck.ok) {
    return { ok: false, executablePath: resolved, appBundlePath: bundleCheck.appBundlePath, error: bundleCheck.error };
  }
  const execCheck = await verifyExecutableFile(resolved, platform);
  if (!execCheck.ok) {
    return { ok: false, executablePath: resolved, appBundlePath: bundleCheck.appBundlePath, error: execCheck.error };
  }
  if (bundleCheck.versionFromPlist || platform === 'win32') {
    return {
      ok: true,
      executablePath: resolved,
      version: bundleCheck.versionFromPlist,
      sizeBytes: execCheck.sizeBytes,
      appBundlePath: bundleCheck.appBundlePath,
    };
  }
  try {
    const versionRes = await execFileAsync(resolved, ['--version'], { timeout: 8_000, maxBuffer: 1024 * 1024 });
    const firstLine = versionRes.stdout.split(/\r?\n/).find((l) => l.trim().length > 0)?.trim();
    return {
      ok: true,
      executablePath: resolved,
      version: firstLine,
      sizeBytes: execCheck.sizeBytes,
      appBundlePath: bundleCheck.appBundlePath,
    };
  } catch (err) {
    return {
      ok: false,
      executablePath: resolved,
      sizeBytes: execCheck.sizeBytes,
      appBundlePath: bundleCheck.appBundlePath,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function discoverSystemCliCandidates(
  binaryBaseName: 'ffmpeg' | 'ffprobe',
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const exeName = platform === 'win32' ? `${binaryBaseName}.exe` : binaryBaseName;
  const pathDirs = (env.PATH ?? '').split(path.delimiter).map((p) => p.trim()).filter(Boolean);
  const commonDirs = platform === 'win32' ? [] : ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'];
  const seen = new Set<string>();
  const candidates: string[] = [];
  for (const dir of [...pathDirs, ...commonDirs]) {
    const full = path.resolve(dir, exeName);
    if (!seen.has(full) && fsSync.existsSync(full)) {
      seen.add(full);
      candidates.push(full);
    }
  }
  return candidates;
}

export function discoverSystemBrowserCandidates(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const rawCandidates: string[] = [];
  if (platform === 'darwin') {
    for (const root of ['/Applications', path.join(os.homedir(), 'Applications')]) {
      rawCandidates.push(
        path.join(root, 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
        path.join(root, 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome'),
        path.join(root, 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
        path.join(root, 'Microsoft Edge.app', 'Contents', 'MacOS', 'Microsoft Edge'),
      );
    }
  } else if (platform === 'win32') {
    for (const root of [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter((v): v is string => Boolean(v?.trim()))) {
      rawCandidates.push(
        path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(root, 'Chromium', 'Application', 'chrome.exe'),
        path.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      );
    }
  } else {
    const pathDirs = (env.PATH ?? '').split(path.delimiter).filter(Boolean);
    for (const dir of [...pathDirs, '/usr/bin', '/usr/local/bin']) {
      for (const name of ['chrome-headless-shell', 'google-chrome-stable', 'google-chrome', 'chromium-browser', 'chromium']) {
        rawCandidates.push(path.join(dir, name));
      }
    }
  }
  const seen = new Set<string>();
  return rawCandidates
    .map((c) => path.resolve(c))
    .filter((resolved) => {
      if (seen.has(resolved) || !fsSync.existsSync(resolved)) return false;
      seen.add(resolved);
      return true;
    });
}
