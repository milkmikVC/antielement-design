import { execFile } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import {
  computeFileSha256,
  ManagedToolchainManager,
  type MotionToolchainManifest,
  ToolchainIntegrityError,
  validateMacOsBrowserBundle,
} from './index.js';

const execFileAsync = promisify(execFile);

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

/**
 * Builds a self-contained mock toolchain bundle directory with executable shell scripts
 * for `ffmpeg` (advertising all 5 required encoders + libvpx-vp9 decoder), `ffprobe`,
 * and a valid macOS `.app` bundle (`MockChrome.app/Contents/MacOS/MockChrome` + `Info.plist`).
 */
async function createMockToolchainStagingBundle(stagingRoot: string, versionTag = '7.1-mock') {
  await fs.mkdir(stagingRoot, { recursive: true });

  const ffmpegScript = [
    '#!/bin/sh',
    'if [ "$1" = "-version" ]; then',
    `  echo "ffmpeg version ${versionTag} Copyright (c) 2000-2026 the FFmpeg developers"`,
    '  exit 0',
    'fi',
    'if [ "$2" = "-encoders" ]; then',
    '  echo " V....D libx264              libx264 H.264"',
    '  echo " V....D libvpx-vp9           libvpx VP9"',
    '  echo " VFS... prores_ks            Apple ProRes"',
    '  echo " V....D h264_videotoolbox    VideoToolbox H.264"',
    '  echo " A....D aac                  AAC"',
    '  echo " A....D pcm_s24le            PCM signed 24-bit little-endian"',
    '  exit 0',
    'fi',
    'if [ "$2" = "-decoders" ]; then',
    '  echo " V..... libvpx-vp9           libvpx VP9"',
    '  exit 0',
    'fi',
    'if [ "$2" = "-buildconf" ]; then',
    '  echo "  configuration: --enable-gpl --enable-libx264 --enable-libvpx"',
    '  exit 0',
    'fi',
    'exit 0',
    '',
  ].join('\n');

  const ffprobeScript = [
    '#!/bin/sh',
    `echo "ffprobe version ${versionTag}"`,
    'exit 0',
    '',
  ].join('\n');

  const ffmpegPath = path.join(stagingRoot, 'ffmpeg');
  const ffprobePath = path.join(stagingRoot, 'ffprobe');
  await fs.writeFile(ffmpegPath, ffmpegScript, { mode: 0o755 });
  await fs.writeFile(ffprobePath, ffprobeScript, { mode: 0o755 });

  let chromeRelPath: string;
  if (process.platform === 'darwin') {
    const appDir = path.join(stagingRoot, 'MockChrome.app');
    const macOsDir = path.join(appDir, 'Contents', 'MacOS');
    await fs.mkdir(macOsDir, { recursive: true });
    await fs.writeFile(
      path.join(appDir, 'Contents', 'Info.plist'),
      [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<plist version="1.0"><dict>',
        '<key>CFBundleIdentifier</key><string>org.vibit.mockchrome</string>',
        '<key>CFBundleShortVersionString</key><string>156.0.8078.129</string>',
        '</dict></plist>',
      ].join('\n'),
      'utf8',
    );
    const chromeBin = path.join(macOsDir, 'MockChrome');
    await fs.writeFile(chromeBin, '#!/bin/sh\necho "Google Chrome 156.0.8078.129"\n', {
      mode: 0o755,
    });
    chromeRelPath = 'MockChrome.app/Contents/MacOS/MockChrome';
  } else {
    const chromeBin = path.join(stagingRoot, 'chrome-headless-shell');
    await fs.writeFile(chromeBin, '#!/bin/sh\necho "HeadlessChrome/156.0.8078.129"\n', {
      mode: 0o755,
    });
    chromeRelPath = 'chrome-headless-shell';
  }

  return {
    ffmpegPath,
    ffprobePath,
    chromePath: path.join(stagingRoot, chromeRelPath),
    chromeRelPath,
  };
}

async function packTarGz(sourceDir: string, archivePath: string): Promise<string> {
  await execFileAsync('tar', ['-czf', archivePath, '-C', sourceDir, '.']);
  return computeFileSha256(archivePath);
}

describe('ManagedToolchainManager', () => {
  it('rejects tampered SHA-256 downloads & deletes temporary files without extracting', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vibit-tc-tamper-'));
    tempDirs.push(root);

    const bundleSrc = path.join(root, 'bundle-src');
    const archivePath = path.join(root, 'toolchain.tar.gz');
    const bundle = await createMockToolchainStagingBundle(bundleSrc);
    const realSha256 = await packTarGz(bundleSrc, archivePath);

    // Flip the first hex character of the expected SHA-256
    const wrongFirst = realSha256[0] === 'a' ? 'b' : 'a';
    const wrongSha256 = `${wrongFirst}${realSha256.slice(1)}`;

    const platformKey = `${process.platform}-${process.arch}`;
    const manifest: MotionToolchainManifest = {
      schemaVersion: 1,
      version: '9.9.9-test',
      releasedAt: '2026-12-29T00:00:00.000Z',
      platforms: {
        [platformKey]: {
          url: 'https://releases.vibit.test/motion-toolchain.tar.gz',
          sha256: wrongSha256,
          archiveType: 'tar.gz',
          ffmpegRelPath: 'ffmpeg',
          ffprobeRelPath: 'ffprobe',
          chromeRelPath: bundle.chromeRelPath,
          ffmpegSourceArchiveUrl: 'https://ffmpeg.org/releases/ffmpeg-7.1.tar.xz',
          chromiumNoticeUrl: 'https://chromium.googlesource.com/chromium/src/+/main/LICENSE',
        },
      },
    };

    const archiveBytes = await fs.readFile(archivePath);
    const homeDir = path.join(root, 'vibit-home');
    const manager = new ManagedToolchainManager({
      homeDir,
      manifest,
      env: { PATH: '' },
      allowSystemFallback: false,
      fetchImpl: async () =>
        new Response(archiveBytes, {
          status: 200,
          headers: { 'content-length': String(archiveBytes.byteLength) },
        }),
    });

    await expect(manager.ensureInstalled()).rejects.toThrow(ToolchainIntegrityError);

    // Ensure zero temporary download or staging files survived inside toolchains/motion
    const toolchainsDir = manager.getToolchainsDir();
    const leftoverEntries = fsSync.existsSync(toolchainsDir)
      ? await fs.readdir(toolchainsDir)
      : [];
    expect(leftoverEntries).toEqual([]);

    // Also verify installFromArchive with deleteArchiveOnMismatch deletes the tampered temp copy
    const tempCopy = path.join(root, 'tampered-copy.tar.gz');
    await fs.copyFile(archivePath, tempCopy);
    await expect(
      manager.installFromArchive(tempCopy, {
        expectedSha256: wrongSha256,
        deleteArchiveOnMismatch: true,
      }),
    ).rejects.toThrow(ToolchainIntegrityError);
    expect(fsSync.existsSync(tempCopy)).toBe(false);
  });

  it('installs verified toolchain archive, persists LICENSES/, enforces resolution priority, and detects post-install tamper', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vibit-tc-install-'));
    tempDirs.push(root);

    const managedSrc = path.join(root, 'managed-src');
    const envSrc = path.join(root, 'env-src');
    const managedBundle = await createMockToolchainStagingBundle(managedSrc, '7.1-managed');
    const envBundle = await createMockToolchainStagingBundle(envSrc, '6.0-env');

    const archivePath = path.join(root, 'valid-toolchain.tar.gz');
    const validSha256 = await packTarGz(managedSrc, archivePath);
    const archiveBytes = await fs.readFile(archivePath);

    const platformKey = `${process.platform}-${process.arch}`;
    const manifest: MotionToolchainManifest = {
      schemaVersion: 1,
      version: '2026.12.9',
      releasedAt: '2026-12-29T00:00:00.000Z',
      platforms: {
        [platformKey]: {
          url: 'https://releases.vibit.test/valid-toolchain.tar.gz',
          sha256: validSha256,
          archiveType: 'tar.gz',
          ffmpegRelPath: 'ffmpeg',
          ffprobeRelPath: 'ffprobe',
          chromeRelPath: managedBundle.chromeRelPath,
          ffmpegSourceArchiveUrl: 'https://ffmpeg.org/releases/ffmpeg-7.1.tar.xz',
          chromiumNoticeUrl: 'https://chromium.googlesource.com/chromium/src/+/main/LICENSE',
        },
      },
    };

    const homeDir = path.join(root, 'vibit-home');

    // Step 1: Before managed install, explicit VIBIT_*_PATH env binaries resolve at priority (2)
    const envManager = new ManagedToolchainManager({
      homeDir,
      manifest,
      env: {
        PATH: '',
        VIBIT_FFMPEG_PATH: envBundle.ffmpegPath,
        VIBIT_FFPROBE_PATH: envBundle.ffprobePath,
        VIBIT_CHROME_PATH: envBundle.chromePath,
      },
      allowSystemFallback: false,
    });

    const envResolved = await envManager.resolveToolchainBinaries();
    expect(envResolved.tierBReady).toBe(true);
    expect(envResolved.sources).toEqual({
      ffmpeg: 'env',
      ffprobe: 'env',
      headlessBrowser: 'env',
    });

    // Step 2: Stream-download & install managed toolchain with progress callback
    const progressValues: number[] = [];
    const isolatedManager = new ManagedToolchainManager({
      homeDir,
      manifest,
      env: {
        PATH: '',
        VIBIT_FFMPEG_PATH: envBundle.ffmpegPath,
        VIBIT_FFPROBE_PATH: envBundle.ffprobePath,
        VIBIT_CHROME_PATH: envBundle.chromePath,
      },
      allowSystemFallback: false,
      fetchImpl: async () =>
        new Response(archiveBytes, {
          status: 200,
          headers: { 'content-length': String(archiveBytes.byteLength) },
        }),
    });

    const installedStatus = await isolatedManager.ensureInstalled({
      forceManaged: true,
      onProgress: (r) => progressValues.push(r),
    });

    expect(installedStatus.tierBReady).toBe(true);
    expect(installedStatus.state).toBe('ready');
    expect(installedStatus.ffmpeg.version).toBe('7.1-managed');
    expect(installedStatus.ffmpeg.sha256).toHaveLength(64);
    expect(installedStatus.ffmpeg.licenseFile).toBeTruthy();
    expect(progressValues.at(-1)).toBe(1);

    // Managed installation (1) MUST take precedence over explicit VIBIT_*_PATH env (2)
    const postInstallResolved = await isolatedManager.resolveToolchainBinaries();
    expect(postInstallResolved.sources).toEqual({
      ffmpeg: 'managed',
      ffprobe: 'managed',
      headlessBrowser: 'managed',
    });

    // Verify persisted LICENSES/ files in both version folder and toolchains/motion/LICENSES
    const rootLicensesDir = path.join(isolatedManager.getToolchainsDir(), 'LICENSES');
    for (const fileName of [
      'FFMPEG-LICENSE.txt',
      'ffmpeg-buildconf.txt',
      'CHROMIUM-LICENSE.txt',
      'SOURCES.json',
    ]) {
      expect(fsSync.existsSync(path.join(rootLicensesDir, fileName))).toBe(true);
    }

    const doctorReport = await isolatedManager.doctor();
    expect(doctorReport.ok).toBe(true);
    expect(doctorReport.companionVerification.ok).toBe(true);
    expect(doctorReport.runtimeIife.available).toBe(true);

    // Step 3: Tamper with installed managed ffmpeg binary on disk -> receipt SHA-256 check must fail!
    await fs.appendFile(installedStatus.ffmpeg.executablePath!, '\n# tampered\n', 'utf8');
    const noFallbackManager = new ManagedToolchainManager({
      homeDir,
      manifest,
      env: { PATH: '' },
      allowSystemFallback: false,
    });
    const tamperedStatus = await noFallbackManager.getStatus();
    expect(tamperedStatus.tierBReady).toBe(false);
    expect(tamperedStatus.state).toBe('error');
    expect(tamperedStatus.error).toContain('SHA-256 receipt mismatch');
  });

  it('enforces macOS .app bundle preservation and rejects bare Mach-O symlinks outside .app', async () => {
    if (process.platform !== 'darwin') {
      return;
    }
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vibit-macos-bundle-'));
    tempDirs.push(root);

    const bundle = await createMockToolchainStagingBundle(path.join(root, 'real-bundle'));

    // Directory-level .app bundle passes
    const validCheck = await validateMacOsBrowserBundle(bundle.chromePath, 'darwin');
    expect(validCheck.ok).toBe(true);
    expect(validCheck.versionFromPlist).toBe('156.0.8078.129');

    // Directory symlink of the entire .app bundle also passes
    const symlinkedAppDir = path.join(root, 'SymlinkedChrome.app');
    await fs.symlink(path.join(root, 'real-bundle', 'MockChrome.app'), symlinkedAppDir);
    const symlinkAppCheck = await validateMacOsBrowserBundle(
      path.join(symlinkedAppDir, 'Contents', 'MacOS', 'MockChrome'),
      'darwin',
    );
    expect(symlinkAppCheck.ok).toBe(true);

    // Bare file symlink outside .app pointing to Contents/MacOS/MockChrome MUST fail closed!
    const bareMachOSymlink = path.join(root, 'bare-chrome-link');
    await fs.symlink(bundle.chromePath, bareMachOSymlink);
    const bareCheck = await validateMacOsBrowserBundle(bareMachOSymlink, 'darwin');
    expect(bareCheck.ok).toBe(false);
    expect(bareCheck.error).toContain('Seatbelt');
  });
});
